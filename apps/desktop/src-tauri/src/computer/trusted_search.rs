// Fixed-drive discovery returns matching metadata only. It does not grant
// file_read to the model or add a directory to the user's permission list.
use super::{ComputerPolicy, files, policy::grant_matches};
use ::windows::{
    Win32::{
        Storage::FileSystem::{GetDriveTypeW, GetLogicalDrives},
        System::WindowsProgramming::DRIVE_FIXED,
    },
    core::PCWSTR,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::VecDeque,
    fs::{self, Metadata},
    os::windows::fs::MetadataExt,
    path::{Component, Path, PathBuf},
    time::{Duration, Instant},
};

const MAX_HITS: usize = 64;
const MAX_ENTRIES: usize = 2_000_000;
const TIME_LIMIT: Duration = Duration::from_secs(15);
const CHANGED: &str = "文件或权限已变化，请重新查找。";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Hit {
    name: String,
    path: String,
    size: u64,
    modified: String,
    is_directory: bool,
}

#[derive(Serialize)]
pub struct Results {
    entries: Vec<Hit>,
    complete: bool,
}

#[derive(Deserialize)]
pub struct SelectedFile {
    path: String,
    size: u64,
    modified: String,
}

impl SelectedFile {
    pub fn check(&self, metadata: &Metadata) -> Result<(), String> {
        if ordinary(metadata)
            && metadata.is_file()
            && self.size == metadata.len()
            && self.modified == metadata.last_write_time().to_string()
        {
            Ok(())
        } else {
            Err(CHANGED.into())
        }
    }
}

fn trusted(policy: &ComputerPolicy) -> Result<(), String> {
    if !policy.enabled || policy.profile != "trusted_workstation" {
        return Err("当前权限模式不允许搜索固定盘。".into());
    }
    Ok(())
}

fn drives() -> Vec<PathBuf> {
    let mask = unsafe { GetLogicalDrives() };
    (0..26u8)
        .filter(|i| mask & (1u32 << i) != 0)
        .filter_map(|i| {
            let root = format!("{}:\\", (b'A' + i) as char);
            let wide: Vec<u16> = root.encode_utf16().chain([0]).collect();
            (unsafe { GetDriveTypeW(PCWSTR(wide.as_ptr())) } == DRIVE_FIXED)
                .then(|| PathBuf::from(root))
        })
        .collect()
}

fn ordinary(meta: &Metadata) -> bool {
    // Hidden, system, reparse point (including junctions), offline placeholder.
    meta.file_attributes() & (0x2 | 0x4 | 0x400 | 0x1000) == 0 && !meta.is_symlink()
}

fn excluded(name: &str, directory: bool) -> bool {
    if name.starts_with(['.', '$']) || name.starts_with("~$") || name.contains(':') {
        return true;
    }
    if directory {
        return matches!(
            name,
            "windows"
                | "windows.old"
                | "programdata"
                | "program files"
                | "program files (x86)"
                | "system volume information"
                | "recovery"
                | "perflogs"
                | "appdata"
                | "applications"
                | "windowsapps"
                | "credentials"
                | "user data"
                | "keychains"
                | "passwords"
                | "secrets"
                | "node_modules"
                | "winsxs"
                | "system32"
                | "syswow64"
                | "msocache"
                | "config.msi"
                | "wpsystem"
        );
    }
    matches!(
        name,
        "cookies"
            | "login data"
            | "local state"
            | "web data"
            | "key4.db"
            | "logins.json"
            | "credentials.json"
            | "credentials"
            | "secrets.json"
            | "ntuser.dat"
            | "config.sys"
            | "bootmgr"
    ) || name.starts_with("id_ecdsa")
        || name.starts_with("id_dsa")
        || matches!(
            name.rsplit('.').next(),
            Some(
                "pem"
                    | "key"
                    | "pfx"
                    | "p12"
                    | "kdbx"
                    | "keystore"
                    | "ppk"
                    | "jks"
                    | "sys"
                    | "dll"
                    | "lnk"
                    | "url"
                    | "exe"
                    | "msi"
                    | "vhd"
                    | "vhdx"
            )
        )
}

fn permitted(policy: &ComputerPolicy, path: &Path) -> bool {
    let value = path.to_string_lossy();
    !files::sensitive(path)
        && !policy
            .grants
            .iter()
            .any(|rule| rule.mode != "allow" && grant_matches(rule, "file_read", &value))
}

fn allowed_component(policy: &ComputerPolicy, path: &Path, meta: &Metadata) -> bool {
    let Some(name) = path.file_name().and_then(|v| v.to_str()) else {
        return false;
    };
    ordinary(meta) && !excluded(&name.to_lowercase(), meta.is_dir()) && permitted(policy, path)
}

// Never accept a caller-provided drive list or follow a redirected ancestor.
// Check again on every chunk so stale search results are not a durable grant.
pub fn verify(
    policy: &ComputerPolicy,
    path: &str,
    selected: &SelectedFile,
) -> Result<PathBuf, String> {
    trusted(policy)?;
    let target = Path::new(path);
    if path != selected.path || !target.is_absolute() {
        return Err(CHANGED.into());
    }
    let root = drives()
        .into_iter()
        .find(|d| target.starts_with(d))
        .ok_or(CHANGED)?;
    validate_components(policy, &root, target)?;
    let canonical = target.canonicalize().map_err(|_| CHANGED)?;
    if !files::display_path(&canonical).eq_ignore_ascii_case(path) {
        return Err(CHANGED.into());
    }
    selected.check(&fs::symlink_metadata(&canonical).map_err(|_| CHANGED)?)?;
    Ok(canonical)
}

fn validate_components(policy: &ComputerPolicy, root: &Path, path: &Path) -> Result<(), String> {
    if !permitted(policy, root) {
        return Err(CHANGED.into());
    }
    let mut current = root.to_owned();
    for component in path.strip_prefix(root).map_err(|_| CHANGED)?.components() {
        let Component::Normal(name) = component else {
            return Err(CHANGED.into());
        };
        current.push(name);
        let meta = fs::symlink_metadata(&current).map_err(|_| CHANGED)?;
        if !allowed_component(policy, &current, &meta) {
            return Err(CHANGED.into());
        }
    }
    Ok(())
}

fn scan(
    policy: &ComputerPolicy,
    roots: Vec<PathBuf>,
    query: &str,
    folder: Option<&str>,
    aliases: &[String],
) -> Result<Results, String> {
    trusted(policy)?;
    if roots.is_empty() {
        return Err("没有可搜索的本机固定盘。".into());
    }
    let valid = |s: &str| {
        !s.trim().is_empty()
            && s.len() <= 720
            && s != "."
            && s != ".."
            && !s.contains(['\\', '/', ':', '*', '?', '"', '<', '>', '|'])
            && !s.chars().any(char::is_control)
    };
    if !valid(query) || folder.is_some_and(|s| !valid(s)) {
        return Err("请提供文件名或目录名。".into());
    }
    let query = query.trim().to_lowercase();
    let folder = folder.map(|s| s.trim().to_lowercase());
    let mut pending = VecDeque::new();
    for root in roots {
        if permitted(policy, &root) {
            pending.push_back((root, folder.is_none()));
        }
    }
    let mut hits = Vec::new();
    let mut exact = Vec::new();
    let mut complete = true;
    let mut visited = 0;
    let deadline = Instant::now() + TIME_LIMIT;
    'scan: while let Some((directory, scoped)) = pending.pop_front() {
        if Instant::now() >= deadline {
            complete = false;
            break;
        }
        let children = match fs::read_dir(&directory) {
            Ok(iter) => iter,
            Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied => continue,
            Err(_) => {
                complete = false;
                continue;
            }
        };
        for child in children {
            visited += 1;
            if visited > MAX_ENTRIES || Instant::now() >= deadline {
                complete = false;
                break 'scan;
            }
            let Ok(child) = child else {
                complete = false;
                continue;
            };
            let Ok(meta) = child.metadata() else {
                complete = false;
                continue;
            };
            if !ordinary(&meta) {
                continue;
            }
            let Some(name) = child.file_name().to_str().map(str::to_owned) else {
                continue;
            };
            let lower = name.to_lowercase();
            if excluded(&lower, meta.is_dir()) {
                continue;
            }
            if meta.is_dir() {
                let path = child.path();
                if !permitted(policy, &path) {
                    continue;
                }
                let matched = scoped
                    || if aliases.is_empty() {
                        folder.as_ref() == Some(&lower)
                    } else {
                        aliases.iter().any(|alias| {
                            alias
                                .replace('/', "\\")
                                .trim_end_matches('\\')
                                .eq_ignore_ascii_case(&files::display_path(&path))
                        })
                    };
                if matched && folder.is_some() {
                    pending.push_front((path, true));
                } else {
                    pending.push_back((path, matched));
                }
            } else if scoped && meta.is_file() && lower.contains(&query) {
                let path = child.path();
                if !permitted(policy, &path) {
                    continue;
                }
                let is_exact = lower == query
                    || lower
                        .rsplit_once('.')
                        .is_some_and(|(stem, _)| stem == query);
                let list = if is_exact { &mut exact } else { &mut hits };
                if list.len() <= MAX_HITS {
                    list.push(Hit {
                        path: files::display_path(&path),
                        name,
                        is_directory: false,
                        size: meta.len(),
                        modified: meta.last_write_time().to_string(),
                    });
                }
            }
        }
    }
    let mut entries = if exact.is_empty() { hits } else { exact };
    complete &= entries.len() <= MAX_HITS;
    entries.truncate(MAX_HITS);
    entries.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(Results { entries, complete })
}

#[tauri::command]
pub async fn search_fixed_files(
    window: tauri::WebviewWindow,
    policy: ComputerPolicy,
    query: String,
    folder: Option<String>,
    aliases: Vec<String>,
) -> Result<Results, String> {
    super::require_main(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        scan(&policy, drives(), &query, folder.as_deref(), &aliases)
    })
    .await
    .map_err(|_| "本机搜索中断。".to_string())?
}

#[cfg(test)]
#[path = "trusted_search_tests.rs"]
mod tests;
