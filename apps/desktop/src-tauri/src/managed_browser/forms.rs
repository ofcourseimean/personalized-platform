use std::collections::{BTreeMap, BTreeSet};

use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, State, WebviewWindow};

use super::{execute, main_only, policy, ManagedBrowserRuntime};

const MAX_FILE_BYTES: usize = 4 * 1024 * 1024;
const MAX_FILE_BASE64: usize = MAX_FILE_BYTES.div_ceil(3) * 4;
pub(super) const MAX_FORM_COMMAND: usize = MAX_FILE_BASE64 + 128 * 1024;
const ARGUMENT: &str = "BROWSER_ARGUMENT:";
const RESULT: &str = "BROWSER_RESULT:";

#[derive(Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case", rename_all_fields = "camelCase", deny_unknown_fields)]
pub(crate) enum FormRequest {
    Preview { origin: String, tab_id: u64, observation_id: String },
    Commit {
        origin: String,
        tab_id: u64,
        preview_id: String,
        confirmed: bool,
        values: BTreeMap<String, String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        file: Option<FormFile>,
    },
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct FormFile {
    field_id: String,
    name: String,
    base64: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct FormPreview {
    preview_id: String,
    origin: String,
    destination: String,
    submit_label: String,
    fields: Vec<FormField>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct FormField {
    id: String,
    label: String,
    kind: String,
    required: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    options: Option<Vec<String>>,
}

fn valid_ref(value: &str) -> bool {
    value.len() == 36 && value.bytes().enumerate().all(|(offset, byte)| {
        if [8, 13, 18, 23].contains(&offset) { byte == b'-' } else { byte.is_ascii_hexdigit() }
    })
}

fn label(value: &str) -> bool {
    !value.trim().is_empty() && value.chars().count() <= 100 && !value.chars().any(char::is_control)
}

fn field_id(value: &str) -> bool {
    value.strip_prefix("field-").and_then(|suffix| suffix.parse::<u8>().ok())
        .is_some_and(|index| (1..=12).contains(&index) && value == format!("field-{index}"))
}

fn validate_file(file: &FormFile) -> Result<(), String> {
    if !field_id(&file.field_id) || file.base64.is_empty() || file.base64.len() > MAX_FILE_BASE64
        || !file.name.starts_with(char::is_alphanumeric) || file.name.chars().count() > 96
        || !file.name.chars().all(|ch| ch.is_alphanumeric() || " ._()-".contains(ch)) {
        return Err(ARGUMENT.into());
    }
    let bytes = STANDARD.decode(&file.base64).map_err(|_| ARGUMENT)?;
    if bytes.is_empty() || bytes.len() > MAX_FILE_BYTES { return Err(ARGUMENT.into()); }
    let (_, extension) = file.name.rsplit_once('.').ok_or(ARGUMENT)?;
    let valid = match extension.to_ascii_lowercase().as_str() {
        "pdf" => bytes.starts_with(b"%PDF-") && bytes[bytes.len().saturating_sub(2048)..].windows(5).any(|window| window == b"%%EOF"),
        "txt" => std::str::from_utf8(&bytes).is_ok_and(|value| {
            !value.chars().any(|ch| ch.is_control() && !matches!(ch, '\t' | '\n' | '\r'))
        }),
        "docx" | "xlsx" | "pptx" => bytes.starts_with(b"PK\x03\x04"),
        _ => false,
    };
    valid.then_some(()).ok_or_else(|| ARGUMENT.into())
}

impl FormRequest {
    fn scope(&self) -> (&str, u64) {
        match self {
            Self::Preview { origin, tab_id, .. } | Self::Commit { origin, tab_id, .. } => (origin, *tab_id),
        }
    }

    fn check(&self, config: &policy::Config) -> Result<(), String> {
        let (origin, tab_id) = self.scope();
        if !config.enabled { return Err("BROWSER_DISABLED:".into()); }
        if crate::browser_protocol::policy::origin(origin)? != origin
            || !config.sites.iter().any(|site| site == origin) || !config.interactions.iter().any(|site| site == origin) {
            return Err("BROWSER_SITE_PERMISSION:".into());
        }
        if !(1..=9_007_199_254_740_991).contains(&tab_id) { return Err(ARGUMENT.into()); }
        match self {
            Self::Preview { observation_id, .. } => {
                if !valid_ref(observation_id) { return Err(ARGUMENT.into()); }
            }
            Self::Commit { preview_id, confirmed, values, file, .. } => {
                if !confirmed || !valid_ref(preview_id) || values.len() > 12
                    || values.values().map(|value| value.len()).sum::<usize>() > 16_384
                    || values.iter().any(|(key, value)| !field_id(key) || value.chars().count() > 2_000
                        || value.chars().any(|ch| ch.is_control() && !matches!(ch, '\t' | '\n' | '\r'))) {
                    return Err(ARGUMENT.into());
                }
                if let Some(file) = file { validate_file(file)?; }
            }
        }
        Ok(())
    }

    fn validate(&self, output: Value) -> Result<Value, String> {
        match self {
            Self::Preview { origin, .. } => {
                let result: FormPreview = serde_json::from_value(output).map_err(|_| RESULT)?;
                if result.origin != *origin || !valid_ref(&result.preview_id) || !label(&result.submit_label)
                    || result.fields.is_empty() || result.fields.len() > 12
                    || policy::entry(&result.destination, origin).is_err()
                    || result.fields.iter().filter(|field| field.kind == "file").count() > 1 {
                    return Err(RESULT.into());
                }
                let mut fields = BTreeSet::new();
                for field in &result.fields {
                    if !field_id(&field.id) || !label(&field.label) || !fields.insert(&field.id)
                        || !["text", "textarea", "date", "number", "select", "file", "email", "time"].contains(&field.kind.as_str())
                        || (field.kind == "select") != field.options.is_some()
                        || field.options.as_ref().is_some_and(|options| options.is_empty() || options.len() > 20
                            || options.iter().any(|option| !label(option)) || options.iter().collect::<BTreeSet<_>>().len() != options.len()) {
                        return Err(RESULT.into());
                    }
                }
                serde_json::to_value(result).map_err(|_| RESULT.into())
            }
            Self::Commit { .. } => match output.get("status").and_then(Value::as_str) {
                Some("verified") => Ok(json!({"status":"verified","evidence":"站点返回了成功标记和业务回执编号。"})),
                Some("submitted") => Ok(json!({"status":"submitted","evidence":"已收到站点对本次提交的响应，业务结果待核对。"})),
                Some("uncertain") => Ok(uncertain()),
                _ => Err(RESULT.into()),
            },
        }
    }
}

fn uncertain() -> Value {
    json!({"status":"uncertain","evidence":"请求可能已送达，站点结果待核对。"})
}

#[tauri::command]
pub async fn managed_browser_form(app: AppHandle, window: WebviewWindow, runtime: State<'_, ManagedBrowserRuntime>,
    request: FormRequest, expected_epoch: u64) -> Result<Value, String> {
    main_only(&window)?;
    {
        let config = runtime.inner.config.lock().map_err(|_| "BROWSER_STATE:")?;
        request.check(&config)?;
    }
    let runtime = runtime.inner.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let output = match execute(&app, &runtime, expected_epoch, json!({"kind":"form","request":request})) {
            Err(error) if matches!(&request, FormRequest::Commit { .. }) && error == "BROWSER_FORM_UNKNOWN:" => return Ok(uncertain()),
            other => other?,
        };
        let receipt = request.validate(output);
        if matches!(&request, FormRequest::Commit { .. }) && receipt.is_err() { return Ok(uncertain()); }
        receipt
    }).await.map_err(|_| "BROWSER_RUNTIME:".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    const ORIGIN: &str = "https://example.com";
    const ID: &str = "afafafaf-afaf-afaf-afaf-afafafafafaf";

    fn preview() -> Value {
        json!({"kind":"preview","origin":ORIGIN,"tabId":1,"observationId":ID})
    }

    fn commit() -> Value {
        json!({"kind":"commit","origin":ORIGIN,"tabId":1,"previewId":ID,"confirmed":true,"values":{"field-1":"虚构资料"}})
    }

    fn authorized() -> policy::Config {
        policy::Config::new(true, vec![ORIGIN.into()], vec![ORIGIN.into()]).unwrap()
    }

    #[test]
    fn form_commands_require_exact_shape_origin_permission_and_confirmation() {
        let request = serde_json::from_value::<FormRequest>(preview()).unwrap();
        assert!(request.check(&authorized()).is_ok());
        assert!(request.check(&policy::Config::new(true, vec![ORIGIN.into()], vec![]).unwrap()).is_err());
        let mut unexpected = preview();
        unexpected["destination"] = json!("https://example.net/submit");
        assert!(serde_json::from_value::<FormRequest>(unexpected).is_err());
        let mut commit = commit();
        commit["confirmed"] = json!(false);
        assert!(serde_json::from_value::<FormRequest>(commit).unwrap().check(&authorized()).is_err());
    }

    #[test]
    fn file_upload_validates_document_and_name_without_accessing_a_path() {
        let mut command = commit();
        command["file"] = json!({"fieldId":"field-2","name":"资料.txt","base64":STANDARD.encode("虚构资料")});
        assert!(serde_json::from_value::<FormRequest>(command.clone()).unwrap().check(&authorized()).is_ok());
        command["file"]["name"] = json!("../资料.txt");
        assert!(serde_json::from_value::<FormRequest>(command.clone()).unwrap().check(&authorized()).is_err());
        command["file"]["name"] = json!("资料.pdf");
        assert!(serde_json::from_value::<FormRequest>(command).unwrap().check(&authorized()).is_err());
    }

    #[test]
    fn result_validates_destination_and_returns_only_static_evidence() {
        let request = serde_json::from_value::<FormRequest>(preview()).unwrap();
        let mut output = json!({"origin":ORIGIN,"previewId":ID,"destination":format!("{ORIGIN}/submit"),"submitLabel":"提交",
            "fields":[{"id":"field-1","label":"内容","kind":"textarea","required":true}]});
        assert!(request.validate(output.clone()).is_ok());
        output["destination"] = json!("https://example.net/submit");
        assert!(request.validate(output).is_err());
        let request = serde_json::from_value::<FormRequest>(commit()).unwrap();
        let output = request.validate(json!({"status":"verified","evidence":"PRIVATE-RESPONSE"})).unwrap();
        assert_eq!(output["status"], "verified");
        assert!(!output.to_string().contains("PRIVATE-RESPONSE"));
    }
}
