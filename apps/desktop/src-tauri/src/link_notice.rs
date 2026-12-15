// Single, click-through surface for the main window's authorized device notifications.
use serde::Serialize;
use std::{sync::Mutex, time::Instant};
use tauri::{
    AppHandle, Manager, PhysicalPosition, PhysicalSize, State, WebviewWindow, ipc::Channel,
};

const LABEL: &str = "link-notice";

#[derive(Clone, Serialize)]
pub struct Notice {
    id: u32,
    source: String,
    title: String,
    body: String,
}

#[derive(Default)]
struct Delivery {
    id: u32,
    channel: Option<Channel<Notice>>,
    // The main window can reconnect before the overlay's script has loaded.
    pending: Option<(Instant, Notice)>,
}

#[derive(Default)]
pub struct NoticeState(Mutex<Delivery>);

fn layout(
    left: i32,
    top: i32,
    available: u32,
    scale: f64,
) -> (PhysicalPosition<i32>, PhysicalSize<u32>) {
    let width = ((440.0 * scale).round() as u32).min(available);
    let height = (114.0 * scale).round() as u32;
    let x = left + ((available - width) / 2) as i32;
    (
        PhysicalPosition::new(x, top),
        PhysicalSize::new(width, height),
    )
}

fn present(window: &WebviewWindow, delivery: &mut Delivery, notice: Notice) -> Result<(), String> {
    let Some(channel) = &delivery.channel else {
        delivery.pending = Some((Instant::now(), notice));
        return Ok(());
    };
    let app = window.app_handle();
    let monitor = app
        .cursor_position()
        .ok()
        .and_then(|p| app.monitor_from_point(p.x, p.y).ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten())
        .ok_or("NOTICE_MONITOR")?;
    let area = monitor.work_area();
    let (pos, size) = layout(
        area.position.x,
        area.position.y,
        area.size.width,
        monitor.scale_factor(),
    );
    window
        .set_ignore_cursor_events(true)
        .map_err(|_| "NOTICE_MOUSE")?;
    window.set_position(pos).map_err(|_| "NOTICE_POSITION")?;
    window.set_size(size).map_err(|_| "NOTICE_SIZE")?;
    if channel.send(notice).is_err() {
        delivery.channel = None;
        let _ = window.hide();
        return Err("NOTICE_CHANNEL".into());
    }
    window.show().map_err(|_| "NOTICE_SHOW".into())
}

// Called only after computer_execute verifies the main window and notification policy.
pub fn publish(app: &AppHandle, source: &str, title: &str, body: &str) -> Result<(), String> {
    let window = app.get_webview_window(LABEL).ok_or("NOTICE_WINDOW")?;
    let state = app.state::<NoticeState>();
    let mut delivery = state.0.lock().map_err(|_| "NOTICE_LOCK")?;
    delivery.id = delivery.id.wrapping_add(1);
    let notice = Notice {
        id: delivery.id,
        source: source.chars().take(24).collect(),
        title: title.chars().take(80).collect(),
        body: body.chars().take(200).collect(),
    };
    present(&window, &mut delivery, notice)
}

#[tauri::command]
pub fn link_notice_subscribe(
    window: WebviewWindow,
    state: State<'_, NoticeState>,
    on_notice: Channel<Notice>,
) -> Result<(), String> {
    if window.label() != LABEL {
        return Err("NOTICE_DENIED".into());
    }
    let mut delivery = state.0.lock().map_err(|_| "NOTICE_LOCK")?;
    delivery.channel = Some(on_notice);
    if let Some((_, notice)) = delivery
        .pending
        .take()
        .filter(|(at, _)| at.elapsed().as_secs() < 6)
    {
        present(&window, &mut delivery, notice)?;
    }
    Ok(())
}

#[tauri::command]
pub fn link_notice_hide(
    window: WebviewWindow,
    state: State<'_, NoticeState>,
    id: u32,
) -> Result<(), String> {
    if window.label() != LABEL {
        return Err("NOTICE_DENIED".into());
    }
    let delivery = state.0.lock().map_err(|_| "NOTICE_LOCK")?;
    if delivery.id == id {
        window.hide().map_err(|_| "NOTICE_HIDE")?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn top_center_uses_physical_work_area_including_negative_coordinates() {
        let (pos, size) = layout(-2560, -240, 2560, 1.5);
        assert_eq!(
            (pos.x, pos.y, size.width, size.height),
            (-1610, -240, 660, 171)
        );
        let (pos, size) = layout(100, 60, 390, 1.25);
        assert_eq!((pos.x, pos.y, size.width), (100, 60, 390));
    }
}
