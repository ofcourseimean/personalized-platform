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
    NamedLive {
        name: String,
    },
    Rows {
        origin: String,
        tab_id: u64,
        observation_id: String,
    },
    SeatLoginCheck {
        venue: u16,
    },
    SeatLogin {
        venue: u16,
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
            Self::NamedLive { .. } => "https://live.bilibili.com",
            Self::Rows { origin, .. } => origin.as_str(),
            _ => SEATS,
        };
        if !config.enabled
            || !config.sites.iter().any(|s| s == site)
            || (!matches!(self, Self::Rows { .. } | Self::NamedLive { .. })
                && !config.interactions.iter().any(|s| s == site))
        {
            return Err("BROWSER_SITE_PERMISSION:".into());
        }
        let valid = match self {
            Self::NamedLive { name } => {
                (2..=40).contains(&name.chars().count())
                    && name.chars().all(|c| c.is_alphanumeric() || "_· -".contains(c))
                    && ["https://api.bilibili.com", "https://api.live.bilibili.com"]
                        .iter()
                        .all(|site| config.sites.iter().any(|s| s == site))
            }
            Self::VisualCapture(request) => request.valid(),
            Self::VisualAct(request) => request.valid(),
            Self::Rows {
                tab_id,
                observation_id,
                ..
            } => (1..=9_007_199_254_740_991).contains(tab_id) && uuid(observation_id),
            Self::SeatLogin { venue } | Self::SeatLoginCheck { venue } => {
                if !config.logins.iter().any(|s| s == SEATS)
                    || !config.identities.iter().any(|s| s == SEATS)
                {
                    return Err("BROWSER_SITE_PERMISSION:".into());
                }
                matches!(*venue, 35 | 64 | 89 | 6 | 19 | 29)
            }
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

// Never relay arbitrary page data, callback parameters or native exceptions.
fn valid_login_result(data: &Value) -> bool {
    data == &json!({"state":"verify"})
        || (data.as_object().is_some_and(|obj| obj.len() == 2)
            && data["state"] == "login"
            && matches!(data["reason"].as_str(), Some(
                "managed_login" | "managed_pending" | "managed_unfilled" |
                "library_entry" | "library_unknown" | "library_multiple" | "library_missing" |
                "library_conflict" | "library_destination" | "library_navigation" |
                "library_service" | "library_provider" | "library_challenge" | "library_form" |
                "library_control" | "library_policy" | "library_obscured" | "library_changed" |
                "library_budget" | "library_no_form" | "library_button_obscured"
            )))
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
        if matches!(request, Workflow::SeatLogin { .. }) && !valid_login_result(&data) {
            return Err("BROWSER_RESULT:".into());
        }
        if matches!(request, Workflow::SeatLoginCheck { .. })
            && data != json!({"state":"verified"})
            && data != json!({"state":"login","reason":"library_unknown"})
            && data != json!({"state":"login","reason":"library_required"})
        {
            return Err("BROWSER_RESULT:".into());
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
    fn library_login_needs_the_pair_and_accepts_only_scoped_receipts() {
        let sites = vec![SEATS.to_string()];
        let base = Config::new(true, sites.clone(), sites.clone()).unwrap();
        let login: Workflow = serde_json::from_value(json!({"kind":"seatLogin","venue":89})).unwrap();
        assert!(login.check(&base).is_err());
        let check: Workflow = serde_json::from_value(json!({"kind":"seatLoginCheck","venue":89})).unwrap();
        assert!(check.check(&base).is_err());
        let filled = base.with_logins(sites.clone()).unwrap();
        assert!(login.check(&filled).is_err());
        let allowed = filled.with_identities(sites).unwrap();
        assert!(login.check(&allowed).is_ok());
        assert!(check.check(&allowed).is_ok());
        assert!(Workflow::SeatLogin { venue: 900 }.check(&allowed).is_err());
        assert!(serde_json::from_value::<Workflow>(json!({"kind":"seatLogin","venue":89,"url":"x"})).is_err());
        assert!(valid_login_result(&json!({"state":"verify"})));
        assert!(valid_login_result(&json!({"state":"login","reason":"library_control"})));
        assert!(!valid_login_result(&json!({"state":"login","reason":"private"})));
        assert!(!valid_login_result(&json!({"state":"verify","url":"private"})));
    }
    #[test]
    fn named_live_requires_all_read_origins_and_no_extra_parameters() {
        let request = json!({"kind":"namedLive","name":"示例主播"});
        let query: Workflow = serde_json::from_value(request.clone()).unwrap();
        assert_eq!(serde_json::to_value(&query).unwrap(), request);
        let mut config = Config::new(true, vec!["https://live.bilibili.com".into()], vec![]).unwrap();
        assert!(query.check(&config).is_err());
        config.sites.push("https://api.bilibili.com".into());
        config.sites.push("https://api.live.bilibili.com".into());
        assert!(query.check(&config).is_ok());
        let mut injected = request;
        injected["url"] = json!("https://example.org");
        assert!(serde_json::from_value::<Workflow>(injected).is_err());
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
