// No arbitrary selectors, scripts, credentials, page text or caller-provided
// submission URL cross this boundary. Commits consume a short-lived worker ticket.
use super::{execute, main_only, policy::Config, ManagedBrowserRuntime};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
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

fn uuid(value: &str) -> bool {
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
        if !data.is_object() || data.to_string().len() > 100_000 {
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
