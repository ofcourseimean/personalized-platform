use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};

#[derive(Default)]
pub struct ExitGuard {
    ready: AtomicBool,
    pending: AtomicBool,
}

// The main webview owns the editor buffer. Never destroy it while a write is pending.
pub fn request(app: &AppHandle) -> bool {
    let guard = app.state::<ExitGuard>();
    if !guard.ready.load(Ordering::SeqCst) { return false; }
    guard.pending.store(true, Ordering::SeqCst);
    if app.emit_to("main", "library:request-exit", ()).is_err() {
        guard.pending.store(false, Ordering::SeqCst);
        if let Some(main) = app.get_webview_window("main") { let _ = main.show(); }
    }
    true
}

#[tauri::command]
pub fn library_exit_state(window: WebviewWindow, guard: State<'_, ExitGuard>, action: String) -> Result<(),String> {
    if window.label() != "main" { return Err("MAIN_ONLY".into()); }
    match action.as_str() {
        "ready" => guard.ready.store(true, Ordering::SeqCst),
        "cancel" => guard.pending.store(false, Ordering::SeqCst),
        "saved" if guard.pending.swap(false, Ordering::SeqCst) => window.app_handle().exit(0),
        _ => return Err("EXIT_NOT_REQUESTED".into()),
    }
    Ok(())
}
