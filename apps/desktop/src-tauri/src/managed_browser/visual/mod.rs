// Local, short-lived capture receipt. Neither OCR nor the model accepts pixel
// data from a webview. Only the latest masked frame can be inspected or acted on.
mod contract;
mod model;
#[cfg(windows)]
mod ocr;
pub(crate) mod probe;
#[cfg(test)]
mod tests;

use super::{ManagedBrowserRuntime, main_only};
use crate::repositories::SecretRepository;
pub use contract::{Action, Capture, VisionRequest, valid_action_result};
use contract::{Mode, Screenshot};
use serde_json::Value;
use std::{
    sync::{Arc, Mutex, atomic::Ordering},
    time::{Duration, Instant},
};
use tauri::{AppHandle, State, WebviewWindow};

const STALE: &str = "BROWSER_STALE:";
const ARGUMENT: &str = "BROWSER_ARGUMENT:";
const RESULT: &str = "BROWSER_RESULT:";
const STATE: &str = "BROWSER_STATE:";
const OCR: &str = "BROWSER_VISION_OCR:";
const KEY: &str = "BROWSER_VISION_KEY:";

struct Frame {
    epoch: u64,
    origin: String,
    tab_id: u64,
    observation_id: String,
    ticket: String,
    expires: Instant,
    image: Arc<str>,
    width: u32,
    height: u32,
    ocr_used: bool,
    model_used: bool,
}

impl Frame {
    fn matches(&self, epoch: u64, origin: &str, tab: u64, observation: &str, ticket: &str) -> bool {
        self.epoch == epoch
            && self.origin == origin
            && self.tab_id == tab
            && self.observation_id == observation
            && self.ticket == ticket
            && Instant::now() < self.expires
    }
}

#[derive(Default)]
struct Slot {
    frame: Option<Frame>,
    cleaning: bool,
}

#[derive(Default)]
pub(super) struct Frames(Arc<Mutex<Slot>>);
impl Frames {
    pub(super) fn clear(&self) {
        if let Ok(mut slot) = self.0.lock() {
            slot.frame = None;
        }
    }

    pub(super) fn before(&self, command: &Value, epoch: u64) -> Result<(), String> {
        let frame = self.0.lock().map_err(|_| STATE)?.frame.take();
        let request = &command["request"];
        if command["kind"] == "workflow" && request["kind"] == "visual_act" {
            if !frame.is_some_and(|f| {
                f.matches(
                    epoch,
                    request["origin"].as_str().unwrap_or_default(),
                    request["tabId"].as_u64().unwrap_or_default(),
                    request["observationId"].as_str().unwrap_or_default(),
                    request["ticket"].as_str().unwrap_or_default(),
                )
            }) {
                return Err(STALE.into());
            }
        }
        Ok(())
    }

    pub(super) fn remember(&self, request: &Value, data: &Value, epoch: u64) -> Result<(), String> {
        let observation_id = request["observationId"].as_str().ok_or(ARGUMENT)?;
        let shot = Screenshot::parse(data, observation_id)?;
        let mut slot = self.0.lock().map_err(|_| STATE)?;
        if !slot.cleaning {
            let weak = Arc::downgrade(&self.0);
            // A single timer wipes an idle frame even if there is no next command.
            std::thread::Builder::new()
                .spawn(move || {
                    while let Some(cache) = weak.upgrade() {
                        let delay = {
                            let Ok(mut state) = cache.lock() else { return };
                            let now = Instant::now();
                            match &state.frame {
                                Some(frame) if frame.expires > now => frame.expires - now,
                                _ => {
                                    state.frame = None;
                                    state.cleaning = false;
                                    return;
                                }
                            }
                        };
                        drop(cache);
                        std::thread::sleep(delay);
                    }
                })
                .map_err(|_| STATE)?;
            slot.cleaning = true;
        }
        slot.frame = Some(Frame {
            epoch,
            origin: request["origin"].as_str().ok_or(ARGUMENT)?.to_owned(),
            tab_id: request["tabId"].as_u64().ok_or(ARGUMENT)?,
            observation_id: observation_id.to_owned(),
            ticket: shot.ticket.to_owned(),
            expires: Instant::now() + Duration::from_secs(120),
            image: Arc::from(shot.image_base64),
            width: shot.width,
            height: shot.height,
            ocr_used: false,
            model_used: false,
        });
        Ok(())
    }

    fn access(
        &self,
        req: &VisionRequest,
        epoch: u64,
        consume: bool,
    ) -> Result<(Arc<str>, u32, u32), String> {
        let mut slot = self.0.lock().map_err(|_| STATE)?;
        let frame = slot.frame.as_mut().ok_or(STALE)?;
        if !frame.matches(
            epoch,
            &req.origin,
            req.tab_id,
            &req.observation_id,
            &req.ticket,
        ) {
            return Err(STALE.into());
        }
        if consume {
            let used = match req.mode {
                Mode::Ocr => &mut frame.ocr_used,
                Mode::Model => &mut frame.model_used,
            };
            if std::mem::replace(used, true) {
                return Err(STALE.into());
            }
        }
        Ok((Arc::clone(&frame.image), frame.width, frame.height))
    }
}

#[tauri::command]
pub fn managed_browser_vision_key(
    window: WebviewWindow,
    app: AppHandle,
    endpoint: String,
    action: String,
    key: Option<String>,
) -> Result<bool, String> {
    main_only(&window)?;
    let destination = model::Endpoint::new(&endpoint)?;
    let secrets = SecretRepository::from_app(&app).map_err(|_| KEY)?;
    match (action.as_str(), key) {
        ("has", None) => {}
        ("delete", None) => secrets.delete(&destination.key_id).map_err(|_| KEY)?,
        ("store", Some(value))
            if (1..=2048).contains(&value.len()) && value.bytes().all(|b| b.is_ascii_graphic()) =>
        {
            secrets
                .store(&destination.key_id, &value)
                .map_err(|_| KEY)?
        }
        _ => return Err(ARGUMENT.into()),
    }
    secrets
        .has(&destination.key_id)
        .map_err(|_| KEY.to_string())
}

#[tauri::command]
pub async fn managed_browser_vision(
    window: WebviewWindow,
    app: AppHandle,
    runtime: State<'_, ManagedBrowserRuntime>,
    expected_epoch: u64,
    request: VisionRequest,
) -> Result<Value, String> {
    main_only(&window)?;
    let prompt = request.check()?;
    {
        let config = runtime.inner.config.lock().map_err(|_| STATE)?;
        if !config.enabled
            || !config.sites.contains(&request.origin)
            || !config.interactions.contains(&request.origin)
        {
            return Err("BROWSER_SITE_PERMISSION:".into());
        }
    }
    let guard = |consume| {
        if expected_epoch != runtime.inner.epoch.load(Ordering::SeqCst) {
            return Err("BROWSER_CANCELLED:".into());
        }
        runtime
            .inner
            .visual
            .access(&request, expected_epoch, consume)
    };
    let output = if let Some((url, model, goal)) = prompt {
        let endpoint = model::Endpoint::new(url)?;
        let key = endpoint.load_key(&app, request.reuse_companion_key)?;
        let (image, _, _) = guard(true)?;
        model::identify(endpoint, model, goal, &image, key, || {
            guard(false).map(|_| ())
        })
        .await?
    } else {
        let (image, width, height) = guard(true)?;
        #[cfg(windows)]
        let lines = tauri::async_runtime::spawn_blocking(move || ocr::read(&image, width, height))
            .await
            .map_err(|_| OCR)?
            .map_err(|_| OCR)?;
        #[cfg(not(windows))]
        let lines: Value = {
            let _ = (image, width, height);
            Err::<Value, _>(OCR)?
        };
        lines
    };
    guard(false)?;
    Ok(output)
}
