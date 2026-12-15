use base64::{engine::general_purpose::STANDARD, Engine as _};
use reqwest::Url;
use std::{
    collections::HashMap,
    env,
    fs::{self, File},
    io::{Read, Seek, SeekFrom, Write},
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::Command,
    sync::Mutex,
};
use tauri::{Manager, State, WebviewWindow};

use crate::computer::{self, ComputerPolicy, ComputerRuntime};

const MAX_FILE_BYTES: u64 = 64 * 1024 * 1024;
const MAX_STAGE_CHUNK_BYTES: usize = 300 * 1024;

#[derive(Default)]
pub struct DeviceLinkRuntime {
    staged: Mutex<HashMap<String, StagedFile>>,
}

struct StagedFile {
    name: String,
    temp_path: PathBuf,
    size: u64,
}

#[derive(Clone, serde::Deserialize)]
#[serde(rename_all = "PascalCase")]
struct StartApp {
    name: String,
    #[serde(rename = "AppID")]
    app_id: String,
}

fn app_aliases() -> &'static [(&'static str, &'static str)] {
    &[
        ("微信", "wechat"),
        ("wechat", "微信"),
        ("企业微信", "wecom"),
        ("qq", "tencent qq"),
        ("qq音乐", "qqmusic"),
        ("qqmusic", "qq音乐"),
        ("网易云", "网易云音乐"),
        ("网易云音乐", "netease cloud music"),
        ("记事本", "notepad"),
        ("notepad", "记事本"),
        ("计算器", "calculator"),
        ("calculator", "计算器"),
        ("画图", "paint"),
        ("paint", "画图"),
        ("终端", "windows terminal"),
        ("terminal", "终端"),
        ("edge", "microsoft edge"),
        ("浏览器", "microsoft edge"),
        ("设置", "settings"),
        ("settings", "设置"),
        ("资源管理器", "file explorer"),
        ("截图", "snipping tool"),
    ]
}

fn valid_app_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 512 && id.chars().all(|ch| ch.is_alphanumeric() || ".!_{}-".contains(ch))
}

fn resolve_start_app(name: &str, apps: Vec<StartApp>) -> Result<String, String> {
    let query = name.trim().to_lowercase();
    if query.is_empty() || query.len() > 400 || query.chars().any(char::is_control) {
        return Err("请填写开始菜单里显示的应用名称。".into());
    }
    let valid: Vec<StartApp> = apps.into_iter().filter(|app| valid_app_id(&app.app_id)).collect();

    // 1. Exact case-insensitive match.
    let exact: Vec<&StartApp> = valid.iter().filter(|app| app.name.trim().to_lowercase() == query).collect();
    if let Some(first) = exact.first() {
        if exact.iter().any(|item| item.app_id != first.app_id) {
            return Err("开始菜单里有同名应用，请说明更完整的名称。".into());
        }
        return Ok(first.app_id.clone());
    }

    // 2. Common CN/EN alias match.
    let mut terms = vec![query.as_str()];
    for (left, right) in app_aliases() {
        if *left == query {
            terms.push(*right);
        }
    }
    let mut alias_matches: Vec<&StartApp> = Vec::new();
    for term in &terms {
        for app in &valid {
            if app.name.trim().to_lowercase() == *term && !alias_matches.iter().any(|m| m.app_id == app.app_id) {
                alias_matches.push(app);
            }
        }
    }
    if alias_matches.len() == 1 {
        return Ok(alias_matches[0].app_id.clone());
    }

    // 3. Unique substring match across query and aliases.
    let mut sub_matches: Vec<&StartApp> = Vec::new();
    for app in &valid {
        let lower = app.name.trim().to_lowercase();
        if terms.iter().any(|term| lower.contains(term)) && !sub_matches.iter().any(|m| m.app_id == app.app_id) {
            sub_matches.push(app);
        }
    }
    match sub_matches.len() {
        0 => Err(format!("开始菜单里没有找到「{}」，请核对应用名称。", name.trim())),
        1 => Ok(sub_matches[0].app_id.clone()),
        _ => {
            let names: Vec<String> = sub_matches.into_iter().take(6).map(|app| app.name.clone()).collect();
            Err(format!("找到多个可能的应用：{}。请指定更精确的名称。", names.join("、")))
        }
    }
}

fn system_executable(system: &Path, relative: &str) -> PathBuf {
    system.join("System32").join(relative)
}

fn check_main_and_idle(window: &WebviewWindow, trusted_remote: Option<bool>) -> Result<(), String> {
    if window.label() != "main" {
        return Err("只能在主窗口确认联动操作。".into());
    }
    if trusted_remote != Some(true) && !window.is_focused().unwrap_or(false) {
        return Err("请在目标电脑的一隅主窗口确认。".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn device_link_open_app(window: WebviewWindow, name: String, trusted_remote: Option<bool>) -> Result<(), String> {
    check_main_and_idle(&window, trusted_remote)?;
    tauri::async_runtime::spawn_blocking(move || {
        let system = PathBuf::from(env::var_os("SystemRoot").ok_or("系统目录不可用。")?);
        let output = Command::new(system_executable(&system, "WindowsPowerShell/v1.0/powershell.exe"))
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "[Console]::OutputEncoding = [Text.Encoding]::UTF8; ConvertTo-Json -InputObject @(Get-StartApps | Select-Object Name,AppID) -Compress",
            ])
            .creation_flags(0x0800_0000)
            .output()
            .map_err(|_| "无法读取 Windows 开始菜单。")?;
        if !output.status.success() || output.stdout.len() > 2_000_000 {
            return Err("无法读取 Windows 开始菜单。".into());
        }
        let apps = serde_json::from_slice(&output.stdout).map_err(|_| "开始菜单数据无效。")?;
        let id = resolve_start_app(&name, apps)?;
        let runtime = window.state::<ComputerRuntime>();
        let _gate = runtime.desktop_operation.lock().map_err(|_| "当前电脑正在处理另一个操作。")?;
        if runtime
            .takeover
            .lock()
            .map_err(|_| "当前电脑正在接管。")?
            .as_ref()
            .is_some_and(|session| session.expires > std::time::Instant::now())
        {
            return Err("请先结束当前电脑接管。".into());
        }
        if trusted_remote != Some(true) && !window.is_focused().unwrap_or(false) {
            return Err("一隅主窗口已离开前台，请重新确认。".into());
        }
        Command::new(system.join("explorer.exe"))
            .arg(format!("shell:AppsFolder\\{id}"))
            .spawn()
            .map_err(|_| "Windows 未能接收应用打开请求。")?;
        Ok(())
    })
    .await
    .map_err(|_| "启动任务已中断。")?
}

fn validated_remote_url(raw: &str) -> Result<Url, String> {
    let url = Url::parse(raw.trim()).map_err(|_| "链接格式无效。")?;
    let host = url.host_str().unwrap_or("").to_ascii_lowercase();
    if raw.len() > 2048
        || raw.chars().any(|c| c.is_control() || c.is_whitespace())
        || url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
        || !host.contains('.')
        || host.ends_with('.')
        || host.parse::<std::net::IpAddr>().is_ok()
        || host.contains(':')
        || [".local", ".localhost", ".internal", ".test", ".invalid"].iter().any(|suffix| host.ends_with(suffix))
    {
        return Err("仅允许安全的 HTTPS 公网链接。".into());
    }
    for (key, _) in url.query_pairs() {
        let key = key.to_ascii_lowercase();
        if ["token", "secret", "password", "passwd", "authorization", "api_key", "apikey", "access_key", "session", "cookie", "signature", "credential"]
            .iter()
            .any(|name| key.contains(name))
        {
            return Err("链接包含敏感参数，未自动打开。".into());
        }
    }
    Ok(url)
}

#[tauri::command]
pub fn device_link_open_url(window: WebviewWindow, runtime: State<'_, ComputerRuntime>, url: String, trusted_remote: Option<bool>) -> Result<(), String> {
    check_main_and_idle(&window, trusted_remote)?;
    let parsed = validated_remote_url(&url)?;
    let _gate = runtime.desktop_operation.lock().map_err(|_| "当前电脑正在处理另一个操作。")?;
    if runtime
        .takeover
        .lock()
        .map_err(|_| "当前电脑正在接管。")?
        .as_ref()
        .is_some_and(|session| session.expires > std::time::Instant::now())
    {
        return Err("请先结束当前电脑接管。".into());
    }
    computer::open_public_url(parsed.as_str())
}

fn default_receive_dir_path() -> Result<PathBuf, String> {
    let base = env::var_os("USERPROFILE")
        .map(PathBuf::from)
        .or_else(|| env::var_os("HOME").map(PathBuf::from))
        .ok_or("无法定位用户下载目录。")?;
    Ok(base.join("Downloads").join("一隅接收"))
}

fn resolve_receive_dir(directory: Option<String>) -> Result<PathBuf, String> {
    let candidate = match directory.as_deref().map(str::trim).filter(|v| !v.is_empty()) {
        Some(custom) => {
            let p = PathBuf::from(custom);
            if !p.is_absolute() {
                return Err("接收目录必须是绝对路径。".into());
            }
            p
        }
        None => default_receive_dir_path()?,
    };
    fs::create_dir_all(&candidate).map_err(|_| "无法创建接收目录。")?;
    candidate.canonicalize().map_err(|_| "无法解析接收目录。".to_string())
}

fn valid_file_name(value: &str) -> Result<String, String> {
    let trimmed = value.trim();
    if trimmed.is_empty()
        || trimmed.len() > 160
        || trimmed != value
        || trimmed == "."
        || trimmed == ".."
        || trimmed.ends_with('.')
        || trimmed.chars().any(|c| c.is_control() || "\\/:*?\"<>|".contains(c))
    {
        return Err("文件名不安全，已拒绝写入。".into());
    }
    let stem = trimmed.split('.').next().unwrap_or("").to_ascii_lowercase();
    if matches!(stem.as_str(), "con" | "nul" | "prn" | "aux" | "com1" | "com2" | "com3" | "com4" | "com5" | "com6" | "com7" | "com8" | "com9" | "lpt1" | "lpt2" | "lpt3" | "lpt4" | "lpt5" | "lpt6" | "lpt7" | "lpt8" | "lpt9") {
        return Err("文件名属于系统保留名称，已拒绝写入。".into());
    }
    Ok(trimmed.to_owned())
}

fn unique_destination(dir: &Path, name: &str) -> Result<PathBuf, String> {
    let direct = dir.join(name);
    if !direct.exists() {
        return Ok(direct);
    }
    let path = Path::new(name);
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or(name);
    let ext = path.extension().and_then(|s| s.to_str());
    for index in 1..=999 {
        let candidate_name = match ext {
            Some(ext) => format!("{stem} ({index}).{ext}"),
            None => format!("{stem} ({index})"),
        };
        let candidate = dir.join(candidate_name);
        if !candidate.exists() {
            return Ok(candidate);
        }
    }
    Err("同名文件过多，请先整理接收目录。".into())
}

fn valid_transfer_id(id: &str) -> Result<(), String> {
    if id.len() == 36 && id.chars().all(|c| c.is_ascii_hexdigit() || c == '-') {
        Ok(())
    } else {
        Err("传输标识无效。".into())
    }
}

#[tauri::command]
pub fn device_link_default_receive_dir(window: WebviewWindow) -> Result<String, String> {
    if window.label() != "main" {
        return Err("仅限主窗口访问。".into());
    }
    Ok(default_receive_dir_path()?.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn device_link_stage_file(
    window: WebviewWindow,
    runtime: State<'_, DeviceLinkRuntime>,
    id: String,
    name: String,
    chunk_b64: String,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("仅限主窗口写入接收文件。".into());
    }
    valid_transfer_id(&id)?;
    let safe_name = valid_file_name(&name)?;
    let bytes = STANDARD.decode(chunk_b64.as_bytes()).map_err(|_| "文件分片编码无效。")?;
    if bytes.len() > MAX_STAGE_CHUNK_BYTES {
        return Err("文件分片超出限制。".into());
    }
    let mut staged = runtime.staged.lock().map_err(|_| "文件暂存忙。")?;
    let entry = if let Some(existing) = staged.get_mut(&id) {
        if existing.name != safe_name {
            return Err("接收文件名与传输不一致。".into());
        }
        existing
    } else {
        let dir = env::temp_dir().join("yiyu-link-stage");
        fs::create_dir_all(&dir).map_err(|_| "无法准备暂存目录。")?;
        let temp_path = dir.join(format!("{id}.part"));
        let _ = fs::remove_file(&temp_path);
        staged.insert(
            id.clone(),
            StagedFile { name: safe_name, temp_path, size: 0 },
        );
        staged.get_mut(&id).unwrap()
    };
    if entry.size + bytes.len() as u64 > MAX_FILE_BYTES {
        return Err("文件超过 64 MiB 接收上限。".into());
    }
    let mut file = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&entry.temp_path)
        .map_err(|_| "无法写入本地暂存文件。")?;
    file.write_all(&bytes).map_err(|_| "写入本地暂存文件失败。")?;
    entry.size += bytes.len() as u64;
    Ok(())
}

#[tauri::command]
pub fn device_link_commit_file(
    window: WebviewWindow,
    runtime: State<'_, DeviceLinkRuntime>,
    id: String,
    directory: Option<String>,
) -> Result<String, String> {
    if window.label() != "main" {
        return Err("仅限主窗口保存接收文件。".into());
    }
    valid_transfer_id(&id)?;
    let entry = runtime
        .staged
        .lock()
        .map_err(|_| "文件暂存忙。")?
        .remove(&id)
        .ok_or("未找到待保存的暂存文件。")?;
    let dir = resolve_receive_dir(directory)?;
    let dest = unique_destination(&dir, &entry.name)?;
    if fs::rename(&entry.temp_path, &dest).is_err() {
        fs::copy(&entry.temp_path, &dest).map_err(|_| "无法将文件保存到接收目录。")?;
        let _ = fs::remove_file(&entry.temp_path);
    }
    #[cfg(windows)]
    {
        let zone = format!("{}:Zone.Identifier", dest.to_string_lossy());
        let _ = fs::write(zone, "[ZoneTransfer]\r\nZoneId=3\r\n");
    }
    Ok(computer::display_local_path(&dest))
}

#[tauri::command]
pub fn device_link_discard_file(
    window: WebviewWindow,
    runtime: State<'_, DeviceLinkRuntime>,
    id: String,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("仅限主窗口操作。".into());
    }
    valid_transfer_id(&id)?;
    if let Some(entry) = runtime.staged.lock().map_err(|_| "文件暂存忙。")?.remove(&id) {
        let _ = fs::remove_file(&entry.temp_path);
    }
    Ok(())
}

#[tauri::command]
pub fn device_link_open_saved_file(
    window: WebviewWindow,
    path: String,
    directory: Option<String>,
    reveal_in_folder: bool,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("仅限主窗口打开文件。".into());
    }
    let dir = resolve_receive_dir(directory)?;
    let canonical = Path::new(path.trim()).canonicalize().map_err(|_| "文件不存在或已被移动。")?;
    if !canonical.starts_with(&dir) {
        return Err("仅允许打开接收目录内的文件。".into());
    }
    let display = computer::display_local_path(&canonical);
    let system = PathBuf::from(env::var_os("SystemRoot").ok_or("系统目录不可用。")?);
    let mut cmd = Command::new(system.join("explorer.exe"));
    if reveal_in_folder {
        cmd.arg(format!("/select,{display}"));
    } else {
        cmd.arg(&display);
    }
    cmd.spawn().map_err(|_| "Windows 未能打开目标文件。")?;
    Ok(())
}

#[tauri::command]
pub fn device_link_read_file_chunk(
    window: WebviewWindow,
    path: String,
    offset: u64,
    length: usize,
    policy: ComputerPolicy,
    selection: Option<computer::trusted_search::SelectedFile>,
) -> Result<serde_json::Value, String> {
    if window.label() != "main" {
        return Err("仅限主窗口读取文件。".into());
    }
    if !policy.enabled {
        return Err("电脑文件授权已关闭。".into());
    }
    if length == 0 || length > MAX_STAGE_CHUNK_BYTES {
        return Err("分片读取长度无效。".into());
    }
    let target = match &selection {
        Some(selected) => computer::trusted_search::verify(&policy, &path, selected)?,
        None => computer::guard_file_read(&policy, &path)?,
    };
    let meta = fs::metadata(&target).map_err(|_| "无法读取文件信息。")?;
    if !meta.is_file() || meta.len() > MAX_FILE_BYTES {
        return Err("仅支持读取不超过 64 MiB 的普通文件。".into());
    }
    let total = meta.len();
    if offset >= total {
        return Ok(serde_json::json!({ "size": total, "dataB64": "" }));
    }
    let mut file = File::open(&target).map_err(|_| "无法打开目标文件。")?;
    if let Some(selected) = selection {
        selected.check(&file.metadata().map_err(|_| "无法核对所选文件。")?)?;
    }
    file.seek(SeekFrom::Start(offset)).map_err(|_| "文件定位失败。")?;
    let to_read = (total - offset).min(length as u64) as usize;
    let mut buf = vec![0u8; to_read];
    file.read_exact(&mut buf).map_err(|_| "读取文件失败。")?;
    Ok(serde_json::json!({
        "size": total,
        "dataB64": STANDARD.encode(&buf),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn app(name: &str, id: &str) -> StartApp {
        StartApp { name: name.into(), app_id: id.into() }
    }

    #[test]
    fn resolves_exact_alias_and_unique_substring_start_menu_entries() {
        let apps = vec![
            app("记事本", "Microsoft.WindowsNotepad_8wekyb3d8bbwe!App"),
            app("Microsoft Edge", "MSEdge"),
            app("QQ音乐", "Tencent.QQMusic!App"),
            app("微信", "Tencent.WeChat!App"),
        ];
        assert_eq!(resolve_start_app("  notepad ", apps.clone()).unwrap(), "Microsoft.WindowsNotepad_8wekyb3d8bbwe!App");
        assert_eq!(resolve_start_app("WeChat", apps.clone()).unwrap(), "Tencent.WeChat!App");
        assert_eq!(resolve_start_app("Edge", apps.clone()).unwrap(), "MSEdge");
        assert!(resolve_start_app("腾讯", vec![app("腾讯会议", "a"), app("腾讯视频", "b")]).is_err());
        assert!(resolve_start_app("记事本", vec![app("记事本", "\" /c whoami")]).is_err());
    }

    #[test]
    fn rejects_unsafe_file_names_and_builds_unique_destinations() {
        assert!(valid_file_name("报告.pdf").is_ok());
        assert!(valid_file_name("../a.txt").is_err());
        assert!(valid_file_name("CON.txt").is_err());
        assert!(valid_file_name("a\\b.txt").is_err());

        let dir = env::temp_dir().join(format!("yiyu-link-dest-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("notes.txt"), "1").unwrap();
        let next = unique_destination(&dir, "notes.txt").unwrap();
        assert_eq!(next.file_name().unwrap().to_string_lossy(), "notes (1).txt");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn validates_remote_https_urls() {
        assert!(validated_remote_url("https://example.com/docs").is_ok());
        assert!(validated_remote_url("http://example.com").is_err());
        assert!(validated_remote_url("https://127.0.0.1/a").is_err());
        assert!(validated_remote_url("https://example.com/?token=123").is_err());
    }
}
