use super::policy::Config;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;

const ORIGIN: &str = "https://learn.tsinghua.edu.cn";
const INVALID: &str = "BROWSER_RESULT:";

pub fn authorize(config: &Config) -> Result<(), String> {
    if !config.enabled || !config.sites.iter().any(|s| s == ORIGIN) {
        return Err("BROWSER_SITE_PERMISSION:".into());
    }
    Ok(())
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Snapshot {
    account_key: String,
    courses: usize,
    failed: usize,
    rows: Vec<Row>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Row {
    term_id: String,
    course_id: String,
    assignment_id: String,
    subject: String,
    title: String,
    status: String,
    date: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    time: Option<String>,
}

fn identifier(value: &str) -> bool {
    (1..=96).contains(&value.len())
        && value.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
}

fn label(value: &str, max: usize) -> bool {
    !value.trim().is_empty() && value.chars().count() <= max && !value.chars().any(char::is_control)
}

pub fn validate(data: Value) -> Result<Value, String> {
    let snapshot: Snapshot = serde_json::from_value(data).map_err(|_| INVALID)?;
    if snapshot.account_key.len() != 64 || !snapshot.account_key.bytes().all(|b| b.is_ascii_hexdigit())
        || !(1..=128).contains(&snapshot.courses) || snapshot.failed >= snapshot.courses
        || snapshot.rows.len() > 1500
    {
        return Err(INVALID.into());
    }
    let mut ids = HashSet::new();
    let mut courses = HashSet::new();
    for row in &snapshot.rows {
        if !identifier(&row.term_id) || !identifier(&row.course_id) || !identifier(&row.assignment_id)
            || row.term_id != snapshot.rows[0].term_id || !label(&row.subject, 100) || !label(&row.title, 200)
            || !matches!(row.status.as_str(), "pending" | "submitted" | "ignored")
            || !(row.date.len() == 10 || row.date.is_empty() && row.status != "pending")
            || row.time.as_ref().is_some_and(|s| s.len() != 5 || row.date.is_empty())
            || !ids.insert((&row.course_id, &row.assignment_id))
        {
            return Err(INVALID.into());
        }
        courses.insert(&row.course_id);
    }
    if courses.len() > snapshot.courses - snapshot.failed {
        return Err(INVALID.into());
    }
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis();
    Ok(json!({"verified":true,"privateBrowser":true,"untrusted":true,"origin":ORIGIN,"fetchedAtEpochMs":now,"data":snapshot}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_only_authorized_bounded_student_lists() {
        assert!(authorize(&Config::new(true, vec![ORIGIN.into()], vec![]).unwrap()).is_ok());
        for (enabled, site) in [(false, ORIGIN), (true, "https://learn.tsinghua.edu.cn.example.com")] {
            assert!(authorize(&Config::new(enabled, vec![site.into()], vec![]).unwrap()).is_err());
        }
        let sample = json!({"accountKey":"c".repeat(64),"courses":2,"failed":1,"rows":[
            {"termId":"t","courseId":"c","assignmentId":"a","subject":"s","title":"h","date":"2026-12-23","status":"pending"}
        ]});
        assert_eq!(validate(sample.clone()).unwrap()["data"], sample);
        for (key, value) in [("status", "maybe"), ("date", ""), ("privateBody", "x")] {
            let mut invalid = sample.clone();
            invalid["rows"][0][key] = json!(value);
            assert!(validate(invalid).is_err());
        }
        let mut duplicate = sample.clone();
        duplicate["rows"].as_array_mut().unwrap().push(sample["rows"][0].clone());
        assert!(validate(duplicate).is_err());
        let mut failed = sample;
        failed["failed"] = json!(2);
        assert!(validate(failed).is_err());
    }
}
