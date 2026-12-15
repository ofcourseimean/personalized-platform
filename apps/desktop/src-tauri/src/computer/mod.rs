mod files;
pub(crate) mod trusted_search;
mod policy;
mod processes;
mod recording;
mod types;
mod windows;
pub(crate) mod takeover;
pub(crate) mod reply_links;

use clipboard_win::{get_clipboard_string, set_clipboard_string};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager, State, WebviewWindow};
use tauri_plugin_notification::NotificationExt;

pub use types::ComputerRuntime;
pub(crate) use types::ComputerPolicy;
use types::ComputerActionRequest;

pub(crate) fn attachment_destination(policy: &ComputerPolicy, path: &str) -> Result<std::path::PathBuf, String> {
    if !policy.enabled { return Err("FILE_SCOPE_DENIED".into()); }
    let directory = files::guard(policy, "file_write", path, false)?;
    let grant = policy.grants.iter().rev().find(|grant|
        self::policy::grant_matches(grant, "file_write", &directory.to_string_lossy()));
    if !directory.is_dir() || grant.is_none_or(|grant| grant.target_kind != "directory" || grant.mode != "allow") {
        return Err("FILE_SCOPE_DENIED".into());
    }
    Ok(directory)
}

pub(crate) fn display_local_path(path: &std::path::Path) -> String {
    files::display_path(path)
}

pub(crate) fn attachment_output_allowed(policy: &ComputerPolicy, path: &std::path::Path) -> bool {
    files::guard(policy, "file_write", &path.to_string_lossy(), false).is_ok()
}

pub(crate) fn guard_file_read(policy: &ComputerPolicy, path: &str) -> Result<std::path::PathBuf, String> {
    files::guard(policy, "file_read", path, false)
}

pub(crate) fn open_public_url(url: &str) -> Result<(), String> {
    windows::open_target(url).map(|_| ())
}

fn require_main(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == "main" {
        Ok(())
    } else {
        Err("WINDOW_CAPABILITY_DENIED:电脑能力只能由主窗口的 Agent Runtime 调用".into())
    }
}

fn string<'a>(request: &'a ComputerActionRequest, key: &str) -> Result<&'a str, String> {
    request.params.get(key).and_then(Value::as_str).map(str::trim).filter(|value| !value.is_empty())
        .ok_or_else(|| format!("COMPUTER_ARGUMENT_INVALID:{key}"))
}

fn optional_string<'a>(request: &'a ComputerActionRequest, key: &str) -> Option<&'a str> {
    request.params.get(key).and_then(Value::as_str).map(str::trim).filter(|value| !value.is_empty())
}

fn integer(request: &ComputerActionRequest, key: &str, default: i64) -> i64 {
    request.params.get(key).and_then(Value::as_i64).unwrap_or(default)
}

fn boolean(request: &ComputerActionRequest, key: &str, default: bool) -> bool {
    request.params.get(key).and_then(Value::as_bool).unwrap_or(default)
}

fn strings(request: &ComputerActionRequest, key: &str) -> Result<Vec<String>, String> {
    request.params.get(key).and_then(Value::as_array).map(|items| {
        items.iter().map(|item| item.as_str().map(str::to_string).ok_or_else(|| format!("COMPUTER_ARGUMENT_INVALID:{key}"))).collect()
    }).unwrap_or_else(|| Ok(Vec::new()))
}

fn bytes(request: &ComputerActionRequest, key: &str) -> Result<Vec<u8>, String> {
    request.params.get(key).and_then(Value::as_array).ok_or_else(|| format!("COMPUTER_ARGUMENT_INVALID:{key}"))?
        .iter().map(|item| item.as_u64().filter(|value| *value <= 255).map(|value| value as u8).ok_or_else(|| format!("COMPUTER_ARGUMENT_INVALID:{key}"))).collect()
}

fn narration_segments(request: &ComputerActionRequest) -> Result<Vec<(String, u64)>, String> {
    request.params.get("segments").and_then(Value::as_array).ok_or_else(|| "COMPUTER_ARGUMENT_INVALID:segments".to_string())?
        .iter().map(|item| {
            let record = item.as_object().ok_or_else(|| "COMPUTER_ARGUMENT_INVALID:segments".to_string())?;
            let path = record.get("path").and_then(Value::as_str).map(str::to_string).ok_or_else(|| "COMPUTER_ARGUMENT_INVALID:segments.path".to_string())?;
            let start = record.get("startMs").and_then(Value::as_u64).ok_or_else(|| "COMPUTER_ARGUMENT_INVALID:segments.startMs".to_string())?;
            Ok((path, start))
        }).collect()
}

fn execute(
    app: &AppHandle,
    runtime: &ComputerRuntime,
    request: &ComputerActionRequest,
    policy: &ComputerPolicy,
    confirmed: bool,
) -> Result<Value, String> {
    policy::authorize(policy, request, confirmed)?;
    // The existing chat tools must not race a scoped takeover with global input or Shell.
    let _desktop = runtime.desktop_operation.lock().map_err(|_| "COMPUTER_BUSY")?;
    let active = runtime.takeover.lock().map_err(|_| "COMPUTER_BUSY")?
        .as_ref().is_some_and(|session| session.expires > std::time::Instant::now());
    if active && !matches!(request.action.as_str(), "app_list" | "window_list" | "screen_list_sources" | "screen_record_status" | "process_list" | "notify") {
        return Err("TAKEOVER_BUSY:请先暂停或停止接管，再使用其他电脑工具".into());
    }
    runtime.cancelled.store(false, std::sync::atomic::Ordering::SeqCst);
    match request.action.as_str() {
        "app_list" | "window_list" => serde_json::to_value(windows::list_windows().map_err(|error| error.to_string())?).map_err(|error| error.to_string()),
        "app_open" => {
            let raw = string(request, "target")?;
            let folder = boolean(request, "directory", false);
            let target = if folder {
                let directory = files::guard(policy, "file_read", raw, false)?;
                if !directory.is_dir() { return Err("FILE_LIST_NOT_DIRECTORY:目标不是目录".into()) }
                let target = files::display_path(&directory);
                let mut canonical_request = request.clone();
                canonical_request.params.insert("target".into(), json!(target));
                policy::authorize(policy, &canonical_request, confirmed)?;
                windows::open_target(&target)?
            } else {
                windows::open_target(raw)?
            };
            Ok(json!({ "opened": true, "target": target, "status": "submitted_to_default_handler" }))
        }
        "window_focus" => {
            windows::focus_window(string(request, "title")?)?;
            Ok(json!({ "focused": true }))
        }
        "window_close" => {
            windows::close_window(string(request, "title")?)?;
            Ok(json!({ "closed": true }))
        }
        "window_move" => {
            windows::move_window(
                string(request, "title")?,
                integer(request, "x", 0) as i32,
                integer(request, "y", 0) as i32,
                integer(request, "width", 800) as i32,
                integer(request, "height", 600) as i32,
            )?;
            Ok(json!({ "moved": true }))
        }
        "clipboard_read" => get_clipboard_string().map(|text| json!({ "text": text })).map_err(|error| format!("CLIPBOARD_READ:{error}")),
        "clipboard_write" => {
            set_clipboard_string(string(request, "text")?).map_err(|error| format!("CLIPBOARD_WRITE:{error}"))?;
            Ok(json!({ "written": true }))
        }
        "input_click" => {
            windows::click(integer(request, "x", 0) as i32, integer(request, "y", 0) as i32, optional_string(request, "button").unwrap_or("left"))?;
            Ok(json!({ "clicked": true }))
        }
        "input_type_text" => {
            windows::type_text(string(request, "text")?)?;
            Ok(json!({ "typed": true }))
        }
        "input_hotkey" => {
            windows::hotkey(&strings(request, "keys")?)?;
            Ok(json!({ "sent": true }))
        }
        "screen_list_sources" => {
            let windows = windows::list_windows()?;
            Ok(json!({ "sources": [{ "id": "desktop", "label": "整个桌面", "kind": "display" }], "windows": windows }))
        }
        "screen_capture" => recording::capture(policy, string(request, "source")?, optional_string(request, "outputPath"), confirmed),
        "screen_record_start" => recording::start(
            runtime,
            policy,
            string(request, "source")?,
            optional_string(request, "outputPath"),
            integer(request, "fps", 30).clamp(5, 60) as u32,
            optional_string(request, "audioDevice"),
            confirmed,
        ),
        "screen_record_stop" => recording::stop(runtime, string(request, "recordingId")?),
        "screen_record_status" => {
            let (recordings, _) = runtime.statuses();
            Ok(json!({ "recordings": recordings }))
        }
        "media_narration_save" => recording::save_narration(policy, &bytes(request, "bytes")?),
        "media_narration_compose" => recording::compose_narration(
            policy, string(request, "sourcePath")?, &narration_segments(request)?),
        "media_narration_cleanup" => recording::cleanup_narration(policy, &strings(request, "paths")?),
        "file_list" => serde_json::to_value(files::list(policy, string(request, "path")?, boolean(request, "recursive", false), confirmed)?).map_err(|error| error.to_string()),
        "file_search" => {
            let directories_only = boolean(request, "directoriesOnly", false);
            serde_json::to_value(files::scan(
                policy, string(request, "path")?, string(request, "query")?, directories_only, confirmed && !directories_only,
            )?).map_err(|error| error.to_string())
        }
        "file_count" => {
            if request.params.get("extensions").is_some_and(|value| !value.is_array())
                || request.params.get("prefix").is_some_and(|value| !value.is_boolean()) {
                return Err("COMPUTER_ARGUMENT_INVALID:文件计数参数无效".into());
            }
            let extensions = strings(request, "extensions")?;
            serde_json::to_value(files::count(policy, string(request, "path")?, string(request, "query")?, boolean(request, "prefix", false), &extensions, false)?).map_err(|error| error.to_string())
        }
        "file_read_text" => Ok(json!({ "content": files::read_text(policy, string(request, "path")?, confirmed)? })),
        "file_write_text" => {
            files::write_text(policy, string(request, "path")?, string(request, "content")?, confirmed)?;
            Ok(json!({ "written": true }))
        }
        "file_copy" => Ok(json!({ "bytes": files::copy(policy, string(request, "source")?, string(request, "destination")?, confirmed)? })),
        "file_move" => {
            files::move_file(policy, string(request, "source")?, string(request, "destination")?, confirmed)?;
            Ok(json!({ "moved": true }))
        }
        "file_delete" => {
            files::delete(policy, string(request, "path")?, confirmed)?;
            Ok(json!({ "deleted": true }))
        }
        "process_list" => {
            processes::prune(runtime);
            let (_, processes) = runtime.statuses();
            Ok(json!({ "processes": processes }))
        }
        "process_run" => processes::run(
            runtime,
            string(request, "program")?,
            &strings(request, "args")?,
            optional_string(request, "cwd"),
            integer(request, "timeoutMs", 30_000).clamp(1_000, 600_000) as u64,
            boolean(request, "detached", false),
        ),
        "process_stop" => {
            processes::stop(runtime, string(request, "processId")?)?;
            Ok(json!({ "stopped": true }))
        }
        "shell_run" => processes::shell(
            runtime,
            string(request, "command")?,
            optional_string(request, "cwd"),
            integer(request, "timeoutMs", 30_000).clamp(1_000, 600_000) as u64,
        ),
        "notify" => {
            if let Some(source) = optional_string(request, "linkSource") {
                crate::link_notice::publish(app, source, string(request, "title")?, optional_string(request, "body").unwrap_or(""))?;
                return Ok(json!({ "shown": true }));
            }
            app.notification().builder().title(string(request, "title")?).body(string(request, "body")?).show()
                .map_err(|error| format!("NOTIFICATION:{error}"))?;
            Ok(json!({ "shown": true }))
        }
        _ => Err(format!("COMPUTER_ACTION_UNKNOWN:{}", request.action)),
    }
}

#[tauri::command]
pub async fn computer_takeover(window: WebviewWindow, app: AppHandle, request: takeover::Request, policy: ComputerPolicy, confirmed: bool) -> Result<Value, String> {
    require_main(&window)?;
    let watchdog_app = app.clone(); let begin = matches!(&request, takeover::Request::Begin { .. });
    let result = tauri::async_runtime::spawn_blocking(move || takeover::execute(&app.state::<ComputerRuntime>(), &policy, request, confirmed))
        .await.map_err(|_| "TAKEOVER_WORKER_FAILED".to_string())?
        ?;
    if begin {
        if let Some(id) = result.get("sessionId").and_then(Value::as_str).map(str::to_string) {
            // One short-lived watchdog per active lease; clear observed text even if the renderer disappears.
            std::thread::spawn(move || loop {
                std::thread::sleep(std::time::Duration::from_secs(1));
                let runtime = watchdog_app.state::<ComputerRuntime>();
                let Ok(mut slot) = runtime.takeover.lock() else { return; };
                let Some(session) = slot.as_ref().filter(|session| session.id == id) else { return; };
                if session.expires <= std::time::Instant::now() {
                    runtime.takeover_generation.fetch_add(1, std::sync::atomic::Ordering::SeqCst); *slot = None; return;
                }
            });
        }
    }
    Ok(result)
}

#[tauri::command]
pub fn computer_execute(
    window: WebviewWindow,
    app: AppHandle,
    runtime: State<'_, ComputerRuntime>,
    request: ComputerActionRequest,
    policy: ComputerPolicy,
    confirmed: bool,
) -> Result<Value, String> {
    require_main(&window)?;
    execute(&app, &runtime, &request, &policy, confirmed)
}

#[tauri::command]
pub fn computer_status(window: WebviewWindow, runtime: State<'_, ComputerRuntime>) -> Result<Value, String> {
    require_main(&window)?;
    processes::prune(&runtime);
    let (recordings, processes) = runtime.statuses();
    Ok(json!({ "recordings": recordings, "processes": processes, "active": runtime.is_active() }))
}

#[tauri::command]
pub fn computer_emergency_stop(window: WebviewWindow, app: AppHandle, runtime: State<'_, ComputerRuntime>) -> Result<Value, String> {
    require_main(&window)?;
    crate::managed_browser::cancel_all(&app.state::<crate::managed_browser::ManagedBrowserRuntime>());
    Ok(json!({ "stopped": runtime.stop_all() }))
}

#[tauri::command]
pub fn computer_detect_ffmpeg(window: WebviewWindow) -> Result<Option<String>, String> {
    require_main(&window)?;
    Ok(recording::detect_ffmpeg(None).map(|path| path.to_string_lossy().into_owned()))
}

pub fn emergency_stop(runtime: &ComputerRuntime) -> usize {
    runtime.stop_all()
}
