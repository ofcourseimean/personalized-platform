// No arbitrary selectors, scripts, credentials, page text or caller-provided
// submission URL cross this boundary. Commits consume a short-lived worker ticket.
use super::{ManagedBrowserRuntime, execute, main_only, policy::Config, visual};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, State, WebviewWindow};

const SEATS: &str = "https://seat.lib.tsinghua.edu.cn";

#[derive(Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Workflow {
    #[serde(rename = "visual_capture")]
    VisualCapture(visual::Capture),
    #[serde(rename = "visual_act")]
    VisualAct(visual::Action),
    Rows {
        origin: String,
        tab_id: u64,
        observation_id: String,
    },
    Seats {
        venue: u16,
        day: String,
        floor: Option<u8>,
        zone: Option<String>,
        seats: Vec<String>,
        preferences: Vec<String>,
        start: Option<String>,
        end: Option<String>,
    },
    Reserve {
        ticket: String,
        confirmed: bool,
    },
    Discard {
        ticket: String,
    },
}

pub(super) fn uuid(value: &str) -> bool {
    value.len() == 36
        && value.bytes().enumerate().all(|(i, b)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                b == b'-'
            } else {
                b.is_ascii_hexdigit()
            }
        })
}

impl Workflow {
    fn check(&self, config: &Config) -> Result<(), String> {
        let site = match self {
            Self::VisualCapture(request) => &request.origin,
            Self::VisualAct(request) => &request.origin,
            Self::Rows { origin, .. } => origin.as_str(),
            _ => SEATS,
        };
        if !config.enabled
            || !config.sites.iter().any(|s| s == site)
            || (!matches!(self, Self::Rows { .. })
                && !config.interactions.iter().any(|s| s == site))
        {
            return Err("BROWSER_SITE_PERMISSION:".into());
        }
        let valid = match self {
            Self::VisualCapture(request) => request.valid(),
            Self::VisualAct(request) => request.valid(),
            Self::Rows {
                tab_id,
                observation_id,
                ..
            } => (1..=9_007_199_254_740_991).contains(tab_id) && uuid(observation_id),
            Self::Seats {
                venue,
                day,
                floor,
                zone,
                seats,
                preferences,
                start,
                end,
            } => {
                matches!(*venue, 35 | 64 | 89 | 6 | 19 | 29)
                    && day.len() == 10
                    && day.bytes().all(|b| b.is_ascii_digit() || b == b'-')
                    && floor.is_none_or(|n| n <= 9)
                    && zone
                        .as_ref()
                        .is_none_or(|s| s.len() == 1 && s.bytes().all(|b| b.is_ascii_uppercase()))
                    && seats.len() <= 10
                    && seats.iter().all(|s| {
                        (2..=12).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_alphanumeric())
                    })
                    && preferences.len() <= 10
                    && preferences.iter().all(|s| {
                        matches!(
                            s.as_str(),
                            "inner"
                                | "outer"
                                | "window"
                                | "outlet"
                                | "quiet"
                                | "space"
                                | "screen"
                                | "away"
                        )
                    })
                    && [start, end].into_iter().all(|t| {
                        t.as_ref().is_none_or(|v| {
                            v.len() == 5 && v.bytes().all(|b| b.is_ascii_digit() || b == b':')
                        })
                    })
            }
            Self::Reserve { ticket, confirmed } => *confirmed && uuid(ticket),
            Self::Discard { ticket } => uuid(ticket),
        };
        if valid {
            Ok(())
        } else {
            Err("BROWSER_ARGUMENT:".into())
        }
    }
}

#[tauri::command]
pub async fn managed_browser_workflow(
    app: AppHandle,
    window: WebviewWindow,
    runtime: State<'_, ManagedBrowserRuntime>,
    request: Workflow,
    expected_epoch: u64,
) -> Result<Value, String> {
    main_only(&window)?;
    {
        let config = runtime.inner.config.lock().map_err(|_| "BROWSER_STATE:")?;
        request.check(&config)?;
    }
    let runtime = runtime.inner.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let data = execute(
            &app,
            &runtime,
            expected_epoch,
            json!({"kind":"workflow","request":request}),
        )?;
        if matches!(&request, Workflow::VisualAct(action) if !visual::valid_action_result(action, &data)) {
            return Err("BROWSER_ACTION_UNKNOWN:".into());
        }
        if !data.is_object()
            || (!matches!(request, Workflow::VisualCapture(_)) && data.to_string().len() > 100_000)
        {
            return Err("BROWSER_RESULT:".into());
        }
        Ok(data)
    })
    .await
    .map_err(|_| "BROWSER_RUNTIME:".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn visual_actions_require_site_interaction_bounds_and_a_single_target() {
        let origin = "https://example.org".to_owned();
        let mut config = Config::new(true, vec![origin.clone()], vec![]).unwrap();
        let allowed = |value: &Value, config: &Config| {
            serde_json::from_value::<Workflow>(value.clone()).is_ok_and(|v| {
                v.check(config).is_ok() && serde_json::to_value(v).unwrap() == *value
            })
        };
        let mut req = json!({"kind":"visual_capture","origin":origin,"tabId":4,
            "observationId":"abcdef00-1111-2222-3333-abcdef123456"});
        assert!(!allowed(&req, &config));
        config.interactions.push(origin);
        assert!(allowed(&req, &config));
        req["clip"] = json!({"x":0.2,"y":0.35,"width":0.4,"height":0.3});
        assert!(allowed(&req, &config));
        req["clip"]["width"] = json!(0.9);
        assert!(!allowed(&req, &config));
        req.as_object_mut().unwrap().remove("clip");
        req["kind"] = json!("visual_act");
        req["ticket"] = json!("11111111-1111-1111-1111-111111111111");
        req["action"] = json!("review");
        req["confirmed"] = json!(true);
        assert!(allowed(&req, &config));
        let Workflow::VisualAct(review) = serde_json::from_value(req.clone()).unwrap() else {
            panic!("expected visual review");
        };
        assert!(visual::valid_action_result(&review, &json!({"actionStatus":"reviewed","changed":false})));
        assert!(!visual::valid_action_result(&review, &json!({"actionStatus":"dispatched","changed":false})));
        req["targetId"] = json!(1);
        assert!(!allowed(&req, &config));
        req["action"] = json!("drag");
        req["targetId"] = json!(1);
        assert!(!allowed(&req, &config));
        req["toX"] = json!(0.5);
        req["toY"] = json!(0.2);
        assert!(allowed(&req, &config));
        req["x"] = json!(0.2);
        req["y"] = json!(0.3);
        assert!(!allowed(&req, &config));
        let mut key = json!({"kind":"visual_act","origin":req["origin"],"tabId":4,
            "observationId":req["observationId"],"ticket":req["ticket"],
            "action":"key","key":"Enter","confirmed":true});
        assert!(!allowed(&key, &config));
        key["key"] = json!("PageDown");
        assert!(allowed(&key, &config));
        key["confirmed"] = json!(false);
        assert!(!allowed(&key, &config));
    }
    #[test]
    fn scoped_single_purpose_requests() {
        let mut config = Config::new(true, vec![SEATS.into()], vec![]).unwrap();
        let mut req = json!({"kind":"reserve","ticket":"abcdef00-1111-2222-3333-abcdef123456","confirmed":true});
        let allowed = |value: &Value, config: &Config| {
            serde_json::from_value::<Workflow>(value.clone()).is_ok_and(|v| v.check(config).is_ok())
        };
        assert!(!allowed(&req, &config));
        config.interactions.push(SEATS.into());
        assert!(allowed(&req, &config));
        req["confirmed"] = json!(false);
        assert!(!allowed(&req, &config));
        req["confirmed"] = json!(true);
        req["url"] = json!("https://example.org");
        assert!(!allowed(&req, &config));
        assert!(!allowed(
            &json!({"kind":"rows","origin":"https://example.org","tabId":1,"observationId":req["ticket"]}),
            &config
        ));
    }
}
