//! Explicit opt-in integration probe; never discovers or interacts with user windows.
use super::uia;
use std::{sync::mpsc, thread, time::Duration};
use windows::{core::w, Win32::{Foundation::{HWND, LPARAM, WPARAM}, System::Threading::GetCurrentThreadId, UI::WindowsAndMessaging::*}};

struct Fixture { thread_id: u32, thread: Option<thread::JoinHandle<()>>, hwnd: HWND }
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = unsafe { PostThreadMessageW(self.thread_id, WM_QUIT, WPARAM(0), LPARAM(0)) };
        if let Some(thread) = self.thread.take() { let _ = thread.join(); }
    }
}
fn fixture() -> Fixture {
    let (sender, receiver) = mpsc::sync_channel(1);
    let thread = thread::spawn(move || unsafe {
        let parent = CreateWindowExW(WS_EX_NOACTIVATE, w!("STATIC"), w!("一隅 UIA 隔离测试（虚构内容）"), WS_OVERLAPPEDWINDOW | WS_VISIBLE, 50, 50, 420, 220, None, None, None, None).unwrap();
        CreateWindowExW(WINDOW_EX_STYLE(0), w!("EDIT"), w!(""), WS_CHILD | WS_VISIBLE | WS_BORDER | WINDOW_STYLE(ES_AUTOHSCROLL as u32), 20, 20, 250, 30, Some(parent), None, None, None).unwrap();
        CreateWindowExW(WINDOW_EX_STYLE(0), w!("EDIT"), w!("do-not-export-secret"), WS_CHILD | WS_VISIBLE | WS_BORDER | WINDOW_STYLE(ES_PASSWORD as u32), 20, 60, 250, 30, Some(parent), None, None, None).unwrap();
        CreateWindowExW(WINDOW_EX_STYLE(0), w!("BUTTON"), w!("Search"), WS_CHILD | WS_VISIBLE, 20, 100, 100, 30, Some(parent), None, None, None).unwrap();
        sender.send((parent.0 as usize, GetCurrentThreadId())).unwrap();
        let mut message = MSG::default();
        while GetMessageW(&mut message, None, 0, 0).0 > 0 { let _ = TranslateMessage(&message); DispatchMessageW(&message); }
        let _ = DestroyWindow(parent);
    });
    let (handle, thread_id) = receiver.recv_timeout(Duration::from_secs(5)).unwrap();
    Fixture { thread_id, thread: Some(thread), hwnd: HWND(handle as *mut _) }
}

#[test]
#[ignore = "显式隔离原生探针，仅创建虚构窗口，不枚举用户桌面"]
fn isolated_native_uia_observe_fill_invoke_and_password_redaction() {
    let fixture = fixture(); let automation = uia::Automation::new().unwrap();
    let snapshot = uia::walk(&automation, fixture.hwnd).unwrap();
    assert!(!snapshot.truncated);
    let edits: Vec<_> = snapshot.controls.iter().filter(|(control, _)| control.control_type == 50004).collect();
    assert_eq!(edits.len(), 1, "password edit must be excluded");
    assert!(edits[0].0.can_fill);
    assert!(uia::act(&edits[0].1, "fill", "Synthetic search term").unwrap());
    let button = snapshot.controls.iter().find(|(control, _)| control.name == "Search" && control.can_invoke).unwrap();
    assert!(!uia::act(&button.1, "invoke", "").unwrap(), "dispatch is not completion evidence");
    let after = uia::walk(&automation, fixture.hwnd).unwrap();
    let safe = serde_json::to_string(&after.controls.iter().map(|(control, _)| control).collect::<Vec<_>>()).unwrap();
    assert!(!safe.contains("do-not-export-secret"));
    assert!(after.controls.iter().any(|(control, _)| control.runtime_id == edits[0].0.runtime_id));
}

#[test]
#[ignore = "显式隔离原生探针，只检查当前测试进程创建的窗口"]
fn isolated_native_dialog_belongs_to_exact_owner() {
    let a = fixture();
    let b = fixture();
    let child = unsafe {
        CreateWindowExW(WS_EX_NOACTIVATE, w!("STATIC"), w!("一隅虚构筛选对话框"),
            WS_POPUP | WS_CAPTION | WS_VISIBLE, 20, 20, 220, 140, Some(a.hwnd), None, None, None).unwrap()
    };
    let peer = unsafe {
        CreateWindowExW(WS_EX_NOACTIVATE, w!("STATIC"), w!("一隅无关虚构弹窗"),
            WS_POPUP | WS_CAPTION | WS_VISIBLE, 35, 35, 220, 140, Some(b.hwnd), None, None, None).unwrap()
    };
    let pid = std::process::id();
    let owned = super::target::owned_windows(a.hwnd, pid).unwrap();
    assert!(owned.contains(&format!("{:x}:{pid}", child.0 as usize)));
    assert!(!owned.contains(&format!("{:x}:{pid}", peer.0 as usize)));
    let _ = unsafe { DestroyWindow(child) };
    let _ = unsafe { DestroyWindow(peer) };
}

#[test]
#[ignore = "显式隔离原生探针，预览虚构窗口"]
fn isolated_native_visual_preview_reads_fixture_surface() {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let fixture = fixture();
    let preview = super::visual::read(fixture.hwnd).unwrap();
    let image = STANDARD.decode(preview.strip_prefix("data:image/bmp;base64,").unwrap()).unwrap();
    assert_eq!(&image[..2], b"BM");
    assert!(image.len() > 54);
    let width = i32::from_le_bytes(image[18..22].try_into().unwrap());
    let height = i32::from_le_bytes(image[22..26].try_into().unwrap());
    assert!(width > 100 && height < -100);
}

// The child process provides its own synthetic GUI and exits when its pipe is closed.
#[test]
#[ignore = "child process of the exact-window test"]
fn isolated_child_window_host() {
    use std::io::Write;
    if std::env::var_os("YIYU_SWITCH_FIXTURE_CHILD").is_none() { return; }
    let fixture = fixture();
    println!("YIYU_FIXTURE_WINDOW={:x}:{}", fixture.hwnd.0 as usize, std::process::id());
    std::io::stdout().flush().unwrap();
    let _ = std::io::stdin().read_line(&mut String::new());
}

struct ChildWindow { child: std::process::Child, id: String }
impl ChildWindow {
    fn start() -> Self {
        use std::{io::{BufRead, BufReader}, process::{Command, Stdio}};
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args(["--ignored", "--exact", "computer::takeover::probe::isolated_child_window_host", "--nocapture"])
            .env("YIYU_SWITCH_FIXTURE_CHILD", "1")
            .stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
        // Ownership of the process is established before reading its handshake.
        let mut window = Self { id: String::new(), child };
        let stdout = window.child.stdout.take().unwrap();
        let (tx, rx) = mpsc::sync_channel(1);
        thread::spawn(move || {
            let mut stdout = BufReader::new(stdout);
            let mut line = String::new();
            while stdout.read_line(&mut line).is_ok_and(|count| count > 0) {
                if let Some(id) = line.trim().strip_prefix("YIYU_FIXTURE_WINDOW=") {
                    let _ = tx.send(id.to_string());
                    // Keep the pipe open for the libtest trailer until the child exits.
                    let _ = std::io::copy(&mut stdout, &mut std::io::sink());
                    break;
                }
                line.clear();
            }
        });
        window.id = rx.recv_timeout(Duration::from_secs(8)).unwrap();
        window
    }
}
impl Drop for ChildWindow {
    fn drop(&mut self) {
        self.child.stdin.take();
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[test]
#[ignore = "isolated Windows probe with two separate temporary app processes"]
fn isolated_switch_between_processes_without_screen_capability() {
    use super::{execute, Request, ComputerPolicy, ComputerRuntime};
    use serde_json::json;

    let first = ChildWindow::start();
    let second = ChildWindow::start();
    assert_ne!(first.child.id(), second.child.id());
    let policy: ComputerPolicy = serde_json::from_value(json!({
        "enabled":true,"profile":"ask","ffmpegPath":"","recordingDirectory":"",
        "grants":[{"capability":"screen_capture","targetKind":"global","target":"*","mode":"deny"}]
    })).unwrap();
    let runtime = ComputerRuntime::default();
    let begin = execute(&runtime, &policy, Request::Begin {
        window_id: first.id.clone(), additional_window_ids: vec![second.id.clone()], mode:"control".into(), foreground:false,
    }, true).unwrap();
    let id = begin["sessionId"].as_str().unwrap().to_string();
    let observe = || execute(&runtime, &policy, Request::Observe { session_id: id.clone() }, false).unwrap();
    let switch = |revision, window_index| execute(&runtime, &policy, Request::Switch { session_id:id.clone(), revision, window_index }, false);
    let fill = |snapshot: &serde_json::Value, text: &str| {
        let control = snapshot["controls"].as_array().unwrap().iter().find(|control|
            control["controlType"] == 50004 && control["canFill"] == true).unwrap();
        assert_eq!(execute(&runtime, &policy, Request::Act {
            session_id: id.clone(), revision: snapshot["revision"].as_u64().unwrap() as u32,
            element_id: control["id"].as_str().unwrap().into(), operation: "fill".into(), text: text.into(),
        }, true).unwrap()["verified"], true);
    };
    fill(&observe(), "Synthetic first app search");
    let one = observe();
    let first_revision = one["revision"].as_u64().unwrap() as u32;
    assert_eq!(one["windowIndex"], 0);
    assert!(one["controls"].as_array().unwrap().len() > 1);
    assert!(execute(&runtime, &policy, Request::Visual { session_id:id.clone(), revision:first_revision }, false)
        .unwrap_err().contains("COMPUTER_PERMISSION_DENIED"));
    assert_eq!(switch(first_revision, 1).unwrap(), json!({"windowIndex":1,"foreground":false}));
    let two = observe();
    assert_eq!(two["windowIndex"], 1);
    assert!(two["controls"].as_array().unwrap().len() > 1);
    assert!(switch(first_revision, 0).unwrap_err().contains("STALE_OBSERVATION"));
    fill(&two, "Synthetic second app search");
    assert_eq!(switch(observe()["revision"].as_u64().unwrap() as u32, 0).unwrap()["windowIndex"], 0);
    drop(first);
    let missing = observe();
    assert!(missing["windowUnavailable"].as_bool().unwrap());
    assert_eq!(switch(missing["revision"].as_u64().unwrap() as u32, 1).unwrap()["windowIndex"], 1);
    assert_eq!(observe()["windowIndex"], 1);
}
