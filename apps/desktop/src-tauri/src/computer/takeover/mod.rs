mod policy;
mod target;
mod uia;
mod visual;
#[cfg(test)] mod tests;
#[cfg(test)] mod probe;

use serde::Deserialize;
use serde_json::{json, Value};
use std::{collections::HashMap, sync::atomic::Ordering, time::{Duration, Instant}};
use super::{types::{ComputerActionRequest, ComputerPolicy, ComputerRuntime}, policy::authorize};
const MAX_ACTIONS: u32 = 12;

#[derive(Debug, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", rename_all_fields = "camelCase", deny_unknown_fields)]
pub enum Request {
    Begin { window_id: String, mode: String },
    Observe { session_id: String },
    Visual { session_id: String, revision: u32 },
    Act { session_id: String, revision: u32, element_id: String, operation: String, #[serde(default)] text: String },
    End { session_id: String },
}

pub struct Session {
    pub id: String, pub window_id: String, pub mode: String, pub expires: Instant,
    pub generation: u64, revision: u32, actions: u32, controls: Vec<uia::Control>,
    policy: ComputerPolicy, owner_created: u64,
    owned_at_start: Vec<String>, owned_at_dispatch: Option<Vec<String>>, observed_window: Option<String>, dialogs: Vec<String>,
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
    authorize(policy, &req("screen_capture", "source", format!("window:{title}")), confirmed)?;
    if write { authorize(policy, &req("input_click", "title", title.into()), confirmed)?; }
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
    if let Request::Begin { window_id, mode } = request {
        if !confirmed { return Err("TAKEOVER_START_CONFIRMATION_REQUIRED".into()); }
        if !matches!(mode.as_str(), "read" | "control") { return Err("TAKEOVER_MODE_INVALID".into()); }
        if slot.as_ref().is_some_and(|session| session.expires > Instant::now()) { return Err("TAKEOVER_BUSY:已有接管任务，请先停止".into()); }
        let (hwnd, info, owner_created) = target::resolve(&window_id)?;
        check_policy(policy, &info.title, mode == "control", true)?;
        let owned_at_start = target::owned_windows(hwnd, info.process_id)?;
        let id = format!("{:?}", windows::core::GUID::new().map_err(|_| "TAKEOVER_ID_FAILED")?);
        let generation = runtime.takeover_generation.fetch_add(1, Ordering::SeqCst) + 1;
        *slot = Some(Session { id: id.clone(), window_id, mode, expires: Instant::now() + Duration::from_secs(180), generation, revision: 0, actions: 0, controls: Vec::new(), policy: policy.clone(), owner_created, owned_at_start, owned_at_dispatch: None, observed_window: None, dialogs: vec![] });
        return Ok(json!({ "sessionId": id, "windowTitle": info.title, "maxActions": MAX_ACTIONS, "expiresInSeconds": 180 }));
    }
    let session_id = match &request { Request::Observe { session_id } | Request::Visual { session_id, .. } | Request::Act { session_id, .. } => session_id, _ => unreachable!() };
    let session = slot.as_mut().filter(|session| session.id == *session_id).ok_or("TAKEOVER_SESSION_INVALID")?;
    if session.expires <= Instant::now() || session.generation != runtime.takeover_generation.load(Ordering::SeqCst) { return Err("TAKEOVER_SESSION_EXPIRED:请重新确认接管".into()); }
    if session.policy != *policy { return Err("TAKEOVER_POLICY_CHANGED:权限变更后必须重新确认".into()); }
    if let Request::Act { revision, operation, text, .. } = &request {
        if session.mode != "control" { return Err("TAKEOVER_READ_ONLY_SESSION".into()); }
        if session.actions >= MAX_ACTIONS { return Err("TAKEOVER_ACTION_LIMIT".into()); }
        if *revision != session.revision { return Err("TAKEOVER_STALE_OBSERVATION".into()); }
        if !matches!(operation.as_str(), "fill" | "invoke" | "select" | "expand" | "collapse" | "scroll_down" | "scroll_up")
            || (operation != "fill" && !text.is_empty()) { return Err("TAKEOVER_OPERATION_INVALID".into()); }
        policy::validate_text(text)?;
    }
    let (root, info, owner_created) = target::resolve(&session.window_id)?;
    if owner_created != session.owner_created { return Err("TAKEOVER_TARGET_LOST".into()); }
    let owned = target::owned_windows(root, info.process_id)?;
    let active_id = next_window(&session.window_id, &session.dialogs, &session.owned_at_start, session.owned_at_dispatch.as_deref(), &owned)?;
    if matches!(request, Request::Act { .. }) && session.observed_window.as_ref() != Some(&active_id) {
        return Err("TAKEOVER_WINDOW_CHANGED_BEFORE_ACTION".into());
    }
    check_policy(policy, &info.title, matches!(request, Request::Act { .. }), true)?;
    let dialog = active_id != session.window_id;
    let (hwnd, info) = if dialog {
        let (hwnd, child, created) = target::resolve(&active_id)?;
        if child.process_id != info.process_id || created != session.owner_created { return Err("TAKEOVER_TARGET_LOST".into()); }
        (hwnd, child)
    } else { (root, info) };
    check_policy(policy, &info.title, matches!(request, Request::Act { .. }), true)?;
    if let Request::Visual { revision, .. } = &request {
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
            session.dialogs.retain(|id| owned.contains(id));
            if dialog && !session.dialogs.contains(&active_id) {
                session.dialogs.push(active_id.clone());
                session.owned_at_dispatch = None;
            }
            session.observed_window = Some(active_id);
            Ok(json!({ "revision": session.revision, "windowTitle": info.title, "windowKind": if dialog { "owned_dialog" } else { "primary" }, "controls": session.controls, "truncated": snapshot.truncated }))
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
            if operation == "fill" && !policy::auto_fill(&actual.name, &actual.automation_id) && !confirmed { return Err("TAKEOVER_ACTION_CONFIRMATION_REQUIRED:普通输入框的用途需你确认".into()); }
            match operation.as_str() {
                "select" if expected.selected != actual.selected || actual.selected.is_none() => return Err("TAKEOVER_ELEMENT_CHANGED".into()),
                "select" if actual.control_type != 50019 && !confirmed => return Err("TAKEOVER_ACTION_CONFIRMATION_REQUIRED:请确认要选择的项目".into()),
                "expand" | "collapse" if expected.expanded != actual.expanded || actual.expanded.is_none() => return Err("TAKEOVER_ELEMENT_CHANGED".into()),
                "scroll_down" | "scroll_up" if !expected.can_scroll || !actual.can_scroll => return Err("TAKEOVER_OPERATION_UNSUPPORTED".into()),
                _ => {}
            }
            policy::validate_text(&text)?;
            // Consume before dispatch: a timeout or partial effect must never replay this observation.
            session.owned_at_dispatch = Some(owned);
            session.actions += 1; session.controls.clear(); session.revision += 1;
            if session.expires <= Instant::now() || session.generation != runtime.takeover_generation.load(Ordering::SeqCst) { return Err("TAKEOVER_STOPPED".into()); }
            let verified = uia::act(element, &operation, &text)?;
            Ok(json!({ "dispatched": true, "verified": verified, "needsObservation": true, "actionsUsed": session.actions }))
        }
        _ => unreachable!(),
    }
}
