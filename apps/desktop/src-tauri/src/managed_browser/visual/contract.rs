use super::super::workflow::uuid;
use super::{ARGUMENT, RESULT};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashSet;

fn position(n: f64) -> bool {
    (0.0..=1.0).contains(&n)
}

fn bounds(x: f64, y: f64, width: f64, height: f64) -> bool {
    position(x)
        && position(y)
        && width > 0.0
        && height > 0.0
        && x + width <= 1.000001
        && y + height <= 1.000001
}

pub(super) fn valid_page(tab: u64, observation: &str) -> bool {
    (1..=9_007_199_254_740_991).contains(&tab) && uuid(observation)
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Clip {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Capture {
    pub origin: String,
    tab_id: u64,
    observation_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    clip: Option<Clip>,
}

impl Capture {
    pub fn valid(&self) -> bool {
        valid_page(self.tab_id, &self.observation_id)
            && self
                .clip
                .as_ref()
                .is_none_or(|c| bounds(c.x, c.y, c.width, c.height))
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Action {
    pub origin: String,
    tab_id: u64,
    observation_id: String,
    ticket: String,
    confirmed: bool,
    action: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    target_id: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    x: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    y: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    to_x: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    to_y: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    key: Option<String>,
}

impl Action {
    pub fn valid(&self) -> bool {
        if !self.confirmed || !uuid(&self.ticket) || !valid_page(self.tab_id, &self.observation_id)
        {
            return false;
        }
        let target = match (self.target_id, self.x, self.y) {
            (Some(id), None, None) => id > 0,
            (None, Some(x), Some(y)) => position(x) && position(y),
            _ => false,
        };
        let no_end = self.to_x.is_none() && self.to_y.is_none();
        match self.action.as_str() {
            "review" => {
                no_end && self.target_id.is_none() && self.x.is_none() && self.y.is_none() && self.key.is_none()
            }
            "hover" | "click" => target && no_end && self.key.is_none(),
            "drag" => {
                target
                    && self.key.is_none()
                    && self.to_x.is_some_and(position)
                    && self.to_y.is_some_and(position)
            }
            "key" => {
                no_end
                    && self.target_id.is_none()
                    && self.x.is_none()
                    && self.y.is_none()
                    && matches!(
                        self.key.as_deref(),
                        Some(
                            "Escape"
                                | "Tab"
                                | "ArrowLeft"
                                | "ArrowRight"
                                | "ArrowUp"
                                | "ArrowDown"
                                | "PageUp"
                                | "PageDown"
                        )
                    )
            }
            _ => false,
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Candidate {
    id: u32,
    role: String,
    name: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RoleNode {
    depth: u8,
    role: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Screenshot<'a> {
    pub ticket: &'a str,
    observation_id: &'a str,
    pub width: u32,
    pub height: u32,
    mime: &'a str,
    pub image_base64: &'a str,
    candidates: Vec<Candidate>,
    #[serde(default)]
    structure: Vec<RoleNode>,
    #[serde(rename = "masked")]
    _masked: u32,
    #[serde(rename = "changed")]
    _changed: bool,
}

impl<'a> Screenshot<'a> {
    pub(super) fn parse(data: &'a Value, observation: &str) -> Result<Self, String> {
        let shot = Self::deserialize(data).map_err(|_| RESULT)?;
        let mut ids = HashSet::new();
        if !uuid(shot.ticket)
            || shot.observation_id != observation
            || !(1..=4096).contains(&shot.width)
            || !(1..=4096).contains(&shot.height)
            || shot.mime != "image/png"
            || shot.image_base64.len() > 5_500_000
            || shot.structure.len() > 80
            || !shot.structure.iter().all(|item| {
                item.depth <= 20
                    && matches!(
                        item.role.as_str(),
                        "banner"
                            | "navigation"
                            | "main"
                            | "region"
                            | "heading"
                            | "dialog"
                            | "alert"
                            | "list"
                            | "listitem"
                            | "table"
                            | "row"
                            | "cell"
                            | "grid"
                            | "gridcell"
                            | "tab"
                            | "tabpanel"
                            | "button"
                            | "link"
                            | "menu"
                            | "menuitem"
                            | "tree"
                            | "treeitem"
                            | "combobox"
                            | "option"
                            | "checkbox"
                            | "radio"
                            | "slider"
                            | "img"
                            | "status"
                            | "progressbar"
                            | "toolbar"
                    )
            })
            || shot.candidates.len() > 100
            || !shot.candidates.iter().all(|c| {
                c.id > 0
                    && ids.insert(c.id)
                    && c.name.chars().count() <= 180
                    && c.role.chars().count() <= 64
                    && bounds(c.x, c.y, c.width, c.height)
            })
        {
            return Err(RESULT.into());
        }
        let bytes = STANDARD.decode(shot.image_base64).map_err(|_| RESULT)?;
        if !bytes.starts_with(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR")
            || bytes.get(16..20) != Some(shot.width.to_be_bytes().as_slice())
            || bytes.get(20..24) != Some(shot.height.to_be_bytes().as_slice())
            || !bytes.ends_with(b"\0\0\0\0IEND\xaeB\x60\x82")
        {
            return Err(RESULT.into());
        }
        Ok(shot)
    }
}

pub fn valid_action_result(request: &Action, data: &Value) -> bool {
    if !data.as_object().is_some_and(|v| v.len() == 2) || !data["changed"].is_boolean() {
        return false;
    }
    match (request.action.as_str(), data["actionStatus"].as_str()) {
        ("review", status) => status == Some("reviewed") && data["changed"] == false,
        ("click" | "drag", Some("moved")) => data["changed"] == true,
        (_, status) => status == Some("dispatched"),
    }
}

#[derive(Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(super) enum Mode {
    Ocr,
    Model,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct VisionRequest {
    pub(super) origin: String,
    pub(super) tab_id: u64,
    pub(super) observation_id: String,
    pub(super) ticket: String,
    pub(super) mode: Mode,
    confirmed: bool,
    goal: Option<String>,
    endpoint: Option<String>,
    model: Option<String>,
    #[serde(default)]
    pub(super) reuse_companion_key: bool,
}

pub(super) fn valid_model(model: &str) -> bool {
    (1..=120).contains(&model.len())
        && model
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"/_-.:".contains(&b))
}

impl VisionRequest {
    pub(super) fn check(&self) -> Result<Option<(&str, &str, &str)>, String> {
        if !self.confirmed || !uuid(&self.ticket) || !valid_page(self.tab_id, &self.observation_id)
        {
            return Err(ARGUMENT.into());
        }
        match (
            self.mode,
            self.goal.as_deref(),
            self.endpoint.as_deref(),
            self.model.as_deref(),
        ) {
            (Mode::Ocr, None, None, None) if !self.reuse_companion_key => Ok(None),
            (Mode::Model, Some(goal), Some(endpoint), Some(model))
                if !goal.trim().is_empty()
                    && goal.chars().count() <= 1000
                    && !goal.contains('\0')
                    && valid_model(model) =>
            {
                Ok(Some((endpoint, model, goal)))
            }
            _ => Err(ARGUMENT.into()),
        }
    }
}
