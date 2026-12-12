mod policy;
mod target;
mod uia;
mod visual;
#[cfg(test)] mod tests;
#[cfg(test)] mod probe;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::HashMap, sync::atomic::Ordering, time::{Duration, Instant}};
use super::{types::{ComputerActionRequest, ComputerPolicy, ComputerRuntime}, policy::authorize};
const MAX_ACTIONS: u32 = 12;
const MAX_WINDOWS: usize = 5;

#[derive(Debug, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", rename_all_fields = "camelCase", deny_unknown_fields)]
pub enum Request {
    Begin { window_id: String, mode: String, #[serde(default)] additional_window_ids: Vec<String>, #[serde(default)] foreground: bool },
    Switch { session_id: String, revision: u32, window_index: usize },
    Suspend { session_id: String },
    Observe { session_id: String },
    Visual { session_id: String, revision: u32 },
    Act { session_id: String, revision: u32, element_id: String, operation: String, #[serde(default)] text: String },
    End { session_id: String },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WindowSummary<'a> { index: usize, title: &'a str }

struct WindowLease {
    id: String,
    title: String,
    owner_created: u64,
    owned_at_start: Vec<String>,
    owned_at_dispatch: Option<Vec<String>>,
    dialogs: Vec<String>,
}

pub struct Session {
    pub id: String, pub expires: Instant,
    pub generation: u64,
    mode: String, foreground: bool, active: usize, windows: Vec<WindowLease>,
    revision: u32, actions: u32, controls: Vec<uia::Control>,
    policy: ComputerPolicy, observed_window: Option<String>,
}

impl Session {
    fn invalidate_observation(&mut self) {
        self.revision += 1;
        self.controls.clear();
        self.observed_window = None;
    }

    fn summary(&self) -> Vec<WindowSummary<'_>> {
        self.windows.iter().enumerate().map(|(index, window)| WindowSummary { index, title: &window.title }).collect()
    }
}

fn next_window(root: &str, dialogs: &[String], starting: &[String], before: Option<&[String]>, owned: &[String]) -> Result<String, String> {
    let additions: Vec<_> = before.into_iter().flat_map(|before| owned.iter().filter(|id| !starting.contains(id) && !before.contains(id))).collect();
    match additions.as_slice() {
        [dialog] => Ok((*dialog).clone()),
        [] => Ok(dialogs.iter().rev().find(|id| owned.contains(id)).map_or(root, String::as_str).to_owned()),
        _ => Err("TAKEOVER_DIALOG_AMBIGUOUS:同时打开了多个新窗口".into()),
    }
}

fn check_policy(policy: &ComputerPolicy, title: &str, write: bool, confirmed: bool) -> Result<(), String> {
    let req = |action: &str, key: &str, value: String| ComputerActionRequest { action: action.into(), params: HashMap::from([(key.into(), json!(value))]) };
    authorize(policy, &req("window_focus", "title", title.into()), confirmed)?;
    if write { authorize(policy, &req("input_click", "title", title.into()), confirmed)?; }
    Ok(())
}

fn authorize_preview(policy: &ComputerPolicy, title: &str) -> Result<(), String> {
    authorize(policy, &ComputerActionRequest {
        action: "screen_capture".into(),
        params: HashMap::from([("source".into(), json!(format!("window:{title}")))]),
    }, true)
}

fn lease(id: String, policy: &ComputerPolicy, control: bool) -> Result<WindowLease, String> {
    let (hwnd, info, owner_created) = target::resolve(&id)?;
    check_policy(policy, &info.title, control, true)?;
    Ok(WindowLease {
        id, title: info.title, owner_created, owned_at_start: target::owned_windows(hwnd, info.process_id)?,
        owned_at_dispatch: None, dialogs: vec![],
    })
}

fn resolve_root(window: &WindowLease) -> Result<(windows::Win32::Foundation::HWND, super::windows::WindowInfo), String> {
    let (hwnd, info, owner_created) = target::resolve(&window.id)?;
    if owner_created != window.owner_created { return Err("TAKEOVER_TARGET_LOST".into()); }
    Ok((hwnd, info))
}

fn check_live(runtime: &ComputerRuntime, session: &Session) -> Result<(), String> {
    if session.expires <= Instant::now() || session.generation != runtime.takeover_generation.load(Ordering::SeqCst) {
        return Err("TAKEOVER_SESSION_EXPIRED:请重新确认接管".into());
    }
    Ok(())
}

pub fn execute(runtime: &ComputerRuntime, policy: &ComputerPolicy, request: Request, confirmed: bool) -> Result<Value, String> {
    if let Request::End { ref session_id } = request {
        let mut slot = runtime.takeover.lock().map_err(|_| "TAKEOVER_BUSY")?;
        if slot.as_ref().is_some_and(|session| session.id == *session_id) {
            runtime.takeover_generation.fetch_add(1, Ordering::SeqCst); *slot = None;
        }
        return Ok(json!({ "ended": true }));
    }
    if !policy.enabled { return Err("COMPUTER_PERMISSION_DISABLED".into()); }
    let _desktop = runtime.desktop_operation.lock().map_err(|_| "TAKEOVER_BUSY")?;
    let mut slot = runtime.takeover.lock().map_err(|_| "TAKEOVER_BUSY")?;
    if let Request::Begin { window_id, mode, additional_window_ids, foreground } = request {
        if !confirmed { return Err("TAKEOVER_START_CONFIRMATION_REQUIRED".into()); }
        if !matches!(mode.as_str(), "read" | "control") || (foreground && mode != "control") { return Err("TAKEOVER_MODE_INVALID".into()); }
        if slot.as_ref().is_some_and(|session| session.expires > Instant::now()) { return Err("TAKEOVER_BUSY:已有接管任务，请先停止".into()); }
        if additional_window_ids.len() >= MAX_WINDOWS { return Err("TAKEOVER_WINDOW_LIMIT".into()); }
        let mut ids = vec![window_id];
        for id in additional_window_ids {
            if ids.contains(&id) { return Err("TAKEOVER_WINDOW_DUPLICATE".into()); }
            ids.push(id);
        }
        let windows = ids.into_iter().map(|id| lease(id, policy, mode == "control")).collect::<Result<Vec<_>, _>>()?;
        let title = windows[0].title.clone();
        let id = format!("{:?}", windows::core::GUID::new().map_err(|_| "TAKEOVER_ID_FAILED")?);
        let generation = runtime.takeover_generation.fetch_add(1, Ordering::SeqCst) + 1;
        *slot = Some(Session {
            id: id.clone(), mode, foreground, active: 0, windows, expires: Instant::now() + Duration::from_secs(180),
            generation, revision: 0, actions: 0, controls: Vec::new(), policy: policy.clone(), observed_window: None,
        });
        return Ok(json!({ "sessionId": id, "windowTitle": title, "maxActions": MAX_ACTIONS, "expiresInSeconds": 180 }));
    }
    let session_id = match &request {
        Request::Observe { session_id } | Request::Visual { session_id, .. } | Request::Act { session_id, .. }
        | Request::Switch { session_id, .. } | Request::Suspend { session_id } => session_id,
        _ => unreachable!(),
    };
    let session = slot.as_mut().filter(|session| session.id == *session_id).ok_or("TAKEOVER_SESSION_INVALID")?;
    check_live(runtime, session)?;
    if session.policy != *policy { return Err("TAKEOVER_POLICY_CHANGED:权限变更后必须重新确认".into()); }
    if matches!(request, Request::Suspend { .. }) {
        session.invalidate_observation();
        return Ok(json!({"suspended": true}));
    }
    if let Request::Switch { revision, window_index, .. } = request {
        if session.actions >= MAX_ACTIONS { return Err("TAKEOVER_ACTION_LIMIT".into()); }
        if revision != session.revision || session.observed_window.is_none() { return Err("TAKEOVER_STALE_OBSERVATION".into()); }
        let target = session.windows.get(window_index).filter(|_| window_index != session.active)
            .ok_or("TAKEOVER_WINDOW_OUT_OF_SCOPE")?;
        let (root, info) = resolve_root(target)?;
        check_policy(policy, &info.title, session.mode == "control", true)?;
        // An explicitly selected frontmost switch follows the still-owned active dialog.
        let focus = if session.foreground {
            let owned = target::owned_windows(root, info.process_id)?;
            let active = next_window(&target.id, &target.dialogs, &target.owned_at_start, target.owned_at_dispatch.as_deref(), &owned)?;
            if active == target.id { Some(root) } else {
                let (hwnd, dialog, created) = target::resolve(&active)?;
                if created != target.owner_created || dialog.process_id != info.process_id { return Err("TAKEOVER_TARGET_LOST".into()); }
                check_policy(policy, &dialog.title, true, true)?;
                Some(hwnd)
            }
        } else { None };
        session.invalidate_observation();
        session.actions += 1;
        check_live(runtime, session)?;
        if let Some(hwnd) = focus { super::windows::focus_exact(hwnd)?; }
        session.active = window_index;
        return Ok(json!({"windowIndex": window_index, "foreground": focus.is_some()}));
    }

    if let Request::Act { revision, operation, text, .. } = &request {
        if session.mode != "control" { return Err("TAKEOVER_READ_ONLY_SESSION".into()); }
        if session.actions >= MAX_ACTIONS { return Err("TAKEOVER_ACTION_LIMIT".into()); }
        if *revision != session.revision { return Err("TAKEOVER_STALE_OBSERVATION".into()); }
        if !matches!(operation.as_str(), "fill" | "invoke" | "select" | "expand" | "collapse" | "scroll_down" | "scroll_up")
            || (operation != "fill" && !text.is_empty()) { return Err("TAKEOVER_OPERATION_INVALID".into()); }
        if operation == "fill" && session.windows.len() > 1 && !confirmed {
            return Err("TAKEOVER_ACTION_CONFIRMATION_REQUIRED:请核对多窗口任务中的填写内容和控件".into());
        }
        policy::validate_text(text)?;
    }
    let window = &session.windows[session.active];
    let (root, info) = match resolve_root(window) {
        Ok(root) => root,
        Err(error) if error.starts_with("TAKEOVER_TARGET_LOST") && session.windows.len() > 1 && matches!(request, Request::Observe { .. }) => {
            let id = window.id.clone();
            let title = window.title.clone();
            session.invalidate_observation();
            session.observed_window = Some(id);
            return Ok(json!({
                "revision": session.revision, "windowIndex": session.active, "windows": session.summary(),
                "windowTitle": title, "windowKind": "primary", "windowUnavailable": true, "controls": [], "truncated": false,
            }));
        }
        Err(error) => return Err(error),
    };
    let owned = target::owned_windows(root, info.process_id)?;
    let active_id = next_window(&window.id, &window.dialogs, &window.owned_at_start, window.owned_at_dispatch.as_deref(), &owned)?;

    if matches!(request, Request::Act { .. }) && session.observed_window.as_ref() != Some(&active_id) {
        return Err("TAKEOVER_WINDOW_CHANGED_BEFORE_ACTION".into());
    }
    check_policy(policy, &info.title, matches!(request, Request::Act { .. }), true)?;
    if matches!(request, Request::Visual { .. }) { authorize_preview(policy, &info.title)?; }
    let dialog = active_id != window.id;
    let (hwnd, info) = if dialog {
        let (hwnd, child, created) = target::resolve(&active_id)?;
        if child.process_id != info.process_id || created != window.owner_created { return Err("TAKEOVER_TARGET_LOST".into()); }
        (hwnd, child)
    } else { (root, info) };
    check_policy(policy, &info.title, matches!(request, Request::Act { .. }), true)?;
    if let Request::Visual { revision, .. } = &request {
        if dialog { authorize_preview(policy, &info.title)?; }
        if *revision != session.revision || session.observed_window.as_ref() != Some(&active_id) {
            return Err("TAKEOVER_STALE_OBSERVATION".into());
        }
        let image = visual::read(hwnd)?;
        if session.expires <= Instant::now() || session.generation != runtime.takeover_generation.load(Ordering::SeqCst) {
            return Err("TAKEOVER_STOPPED".into());
        }
        return Ok(json!({"revision":revision,"image":image}));
    }
    // The apartment must outlive any returned live element references.
    let automation = uia::Automation::new();
    let snapshot = match &automation {
        Ok(client) => uia::walk(client, hwnd),
        Err(reason) => Err(reason.clone()),
    };
    let snapshot = match snapshot {
        Ok(snapshot) => snapshot,
        Err(_) if matches!(request, Request::Observe { .. }) => uia::Snapshot { controls: vec![], truncated: true },
        Err(reason) => return Err(reason),
    };
    let current = snapshot.controls;
    if session.expires <= Instant::now() || session.generation != runtime.takeover_generation.load(Ordering::SeqCst) { return Err("TAKEOVER_STOPPED".into()); }
    match request {
        Request::Observe { .. } => {
            session.revision += 1; session.controls = current.into_iter().map(|(control, _)| control).collect();
            let window = &mut session.windows[session.active];
            window.dialogs.retain(|id| owned.contains(id));
            if dialog && !window.dialogs.contains(&active_id) {
                window.dialogs.push(active_id.clone());
                window.owned_at_dispatch = None;
            }
            session.observed_window = Some(active_id);
            Ok(json!({ "revision": session.revision, "windowIndex": session.active, "windows":session.summary(), "windowTitle": info.title, "windowKind": if dialog { "owned_dialog" } else { "primary" }, "controls": session.controls, "truncated": snapshot.truncated }))
        }
        Request::Act { revision, element_id, operation, text, .. } => {
            if session.mode != "control" { return Err("TAKEOVER_READ_ONLY_SESSION".into()); }
            if session.actions >= MAX_ACTIONS { return Err("TAKEOVER_ACTION_LIMIT".into()); }
            if revision != session.revision { return Err("TAKEOVER_STALE_OBSERVATION".into()); }
            let expected = session.controls.iter().find(|control| control.id == element_id).ok_or("TAKEOVER_ELEMENT_NOT_OBSERVED")?;
            let (actual, element) = current.iter().find(|(control, _)| control.runtime_id == expected.runtime_id).ok_or("TAKEOVER_ELEMENT_CHANGED")?;
            if actual.name != expected.name || actual.control_type != expected.control_type || actual.automation_id != expected.automation_id { return Err("TAKEOVER_ELEMENT_CHANGED".into()) }
            if policy::forbidden(&actual.name) || policy::forbidden(&actual.automation_id) { return Err("TAKEOVER_CONSEQUENTIAL_ACTION_DENIED:此控件可能涉及提交、删除或敏感操作，请手动处理".into()); }
            if operation == "fill" && (!actual.can_fill || actual.control_type != 50004) { return Err("TAKEOVER_FILL_UNSUPPORTED".into()); }
            if operation == "invoke" && !actual.can_invoke { return Err("TAKEOVER_INVOKE_UNSUPPORTED".into()); }
            if operation == "invoke" && !policy::auto_invoke(&actual.name) && !confirmed { return Err("TAKEOVER_ACTION_CONFIRMATION_REQUIRED:请确认这个按钮的实际作用".into()); }
            if operation == "fill" && (dialog || !policy::auto_fill(&actual.name, &actual.automation_id)) && !confirmed {
                return Err("TAKEOVER_ACTION_CONFIRMATION_REQUIRED:请核对填写内容和当前窗口".into());
            }
            match operation.as_str() {
                "select" if expected.selected != actual.selected || actual.selected.is_none() => return Err("TAKEOVER_ELEMENT_CHANGED".into()),
                "select" if actual.control_type != 50019 && !confirmed => return Err("TAKEOVER_ACTION_CONFIRMATION_REQUIRED:请确认要选择的项目".into()),
                "expand" | "collapse" if expected.expanded != actual.expanded || actual.expanded.is_none() => return Err("TAKEOVER_ELEMENT_CHANGED".into()),
                "scroll_down" | "scroll_up" if !expected.can_scroll || !actual.can_scroll => return Err("TAKEOVER_OPERATION_UNSUPPORTED".into()),
                _ => {}
            }
            policy::validate_text(&text)?;
            // Consume before dispatch: a timeout or partial effect must never replay this observation.
            session.windows[session.active].owned_at_dispatch = Some(owned);
            session.actions += 1; session.invalidate_observation();
            if session.expires <= Instant::now() || session.generation != runtime.takeover_generation.load(Ordering::SeqCst) { return Err("TAKEOVER_STOPPED".into()); }
            let verified = uia::act(element, &operation, &text)?;
            Ok(json!({ "dispatched": true, "verified": verified, "needsObservation": true, "actionsUsed": session.actions }))
        }
        _ => unreachable!(),
    }
}
