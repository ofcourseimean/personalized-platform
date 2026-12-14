use super::{Frames, VisionRequest, contract::Screenshot};
use serde_json::{Value, json};

const ORIGIN: &str = "https://example.org";
const TICKET: &str = "12345678-0aab-4777-bbbb-aaaaaaaaaaaa";
const OBS: &str = "abcdef00-1111-2222-3333-abcdef123456";
const PNG: &str =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
fn frame() -> Value {
    json!({"ticket":TICKET,"observationId":OBS,"width":1,"height":1,"mime":"image/png","imageBase64":PNG,
        "candidates":[{"id":1,"role":"link","name":"本地样本","x":0.2,"y":0.45,"width":0.2,"height":0.1}],
        "masked":1,"changed":false})
}
fn capture() -> Value {
    json!({"kind":"visual_capture","origin":ORIGIN,"tabId":4,"observationId":OBS})
}
fn action() -> Value {
    json!({"kind":"workflow","request":{"kind":"visual_act","action":"click","targetId":1,
    "origin":ORIGIN,"tabId":4,"observationId":OBS,"ticket":TICKET,"confirmed":true}})
}
fn request() -> Value {
    json!({"mode":"ocr","origin":ORIGIN,"tabId":4,"observationId":OBS,"ticket":TICKET,"confirmed":true})
}

#[test]
fn verifies_png_and_candidate_geometry() {
    let mut data = frame();
    assert!(Screenshot::parse(&data, OBS).is_ok());
    data["structure"] = json!([{"role":"button","depth":2}]);
    assert!(Screenshot::parse(&data, OBS).is_ok());
    data["structure"][0]["role"] = json!("private-page-text");
    assert!(Screenshot::parse(&data, OBS).is_err());
    data = frame();
    assert!(Screenshot::parse(&data, TICKET).is_err());
    data["candidates"][0]["width"] = json!(0.9);
    assert!(Screenshot::parse(&data, OBS).is_err());
    data = frame();
    data["imageBase64"] = json!("aGk=");
    assert!(Screenshot::parse(&data, OBS).is_err());
    data = frame();
    data["height"] = json!(2);
    assert!(Screenshot::parse(&data, OBS).is_err());
}

#[test]
fn a_frame_is_bound_to_page_and_epoch_and_consumed_on_gesture() {
    let store = Frames::default();
    let mut req: VisionRequest = serde_json::from_value(request()).unwrap();
    store.remember(&capture(), &frame(), 42).unwrap();
    assert!(store.access(&req, 43, true).is_err());
    req.tab_id = 6;
    assert!(store.access(&req, 42, true).is_err());
    req.tab_id = 4;
    assert!(store.access(&req, 42, true).is_ok());
    assert!(store.access(&req, 42, true).is_err());
    req.mode = super::contract::Mode::Model;
    assert!(store.access(&req, 42, true).is_ok());
    assert!(store.access(&req, 42, true).is_err());
    assert!(store.before(&action(), 42).is_ok());
    assert!(store.before(&action(), 42).is_err());
    assert!(store.access(&req, 42, false).is_err());
    store.remember(&capture(), &frame(), 42).unwrap();
    store.before(&json!({"kind":"request"}), 42).unwrap();
    assert!(store.access(&req, 42, false).is_err());
}

#[test]
fn forbids_unreviewed_model_requests_arbitrary_images_and_ocr_exfiltration() {
    let valid =
        |v: Value| serde_json::from_value::<VisionRequest>(v).is_ok_and(|r| r.check().is_ok());
    assert!(valid(request()));
    let mut payload = request();
    payload["imageBase64"] = json!(PNG);
    assert!(!valid(payload));
    let mut payload = request();
    payload["model"] = json!("test-model");
    payload["goal"] = json!("寻找下一页");
    payload["endpoint"] = json!("http://localhost:10000/v1/chat/completions");
    assert!(!valid(payload.clone()));
    payload["mode"] = json!("model");
    assert!(valid(payload.clone()));
    payload["confirmed"] = json!(false);
    assert!(!valid(payload));
}

#[cfg(windows)]
#[test]
#[ignore = "requires a locally installed Windows OCR language"]
fn windows_ocr_reads_synthetic_text_without_disk_or_network() {
    // 218x82 monochrome PNG with the synthetic letters HELLO, no user data.
    let sample = "iVBORw0KGgoAAAANSUhEUgAAANoAAABSCAAAAAAXlZWyAAAAk0lEQVR42u3WSw6AIAwFwN7/0pq4NTyJ+AvOW5JCGRaktUybQkNDQ0NDQ0NDQ0NDQ0NDQztJqy15vWLyOT29WpX7LmhoaGjfpI1fe6Qm7UVDQ0NDQ0NDQ3uD1jP6PjMeo6Ghofn80dDQ0NDQ0NDQ/kC7aoTONa3K+BxoaGhot9BmCBoaGhoaGhoaGhoaGhoaGtphVuH7NArvweWqAAAAAElFTkSuQmCC";
    let value = super::ocr::read(sample, 218, 82).unwrap();
    let lines = value["lines"].as_array().unwrap();
    assert!(
        lines.iter().any(|line| line["text"]
            .as_str()
            .unwrap()
            .replace(' ', "")
            .to_uppercase()
            == "HELLO"),
        "{value}"
    );
    assert!(lines[0]["width"].as_f64().unwrap() > 0.0);
}

#[test]
fn loopback_model_reads_only_one_image_and_returns_two_drag_targets() {
    use super::model::{Endpoint, identify};
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::TcpListener;
    use std::time::{Duration, Instant};
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!(
        "http://{}/v1/chat/completions",
        listener.local_addr().unwrap()
    );
    let server = std::thread::spawn(move || {
        listener.set_nonblocking(true).unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        let mut stream = loop {
            if let Ok((socket, _)) = listener.accept() {
                break socket;
            }
            assert!(Instant::now() < deadline);
            std::thread::sleep(Duration::from_millis(10));
        };
        stream.set_nonblocking(false).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        let mut input = BufReader::new(&stream);
        let mut length = 0;
        loop {
            let mut line = String::new();
            assert!(input.read_line(&mut line).unwrap() > 0);
            if line == "\r\n" {
                break;
            }
            if let Some(len) = line.to_lowercase().strip_prefix("content-length:") {
                length = len.trim().parse::<usize>().unwrap();
            }
        }
        assert!((1..8192).contains(&length));
        let mut bytes = vec![0; length];
        input.read_exact(&mut bytes).unwrap();
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(body["messages"].as_array().unwrap().len(), 2);
        let content = &body["messages"][1]["content"];
        assert_eq!(content.as_array().unwrap().len(), 2);
        assert_eq!(content[0]["text"], "将 A 拖到 B");
        assert_eq!(
            content[1]["image_url"]["url"],
            format!("data:image/png;base64,{PNG}")
        );
        let report = json!({"targets":[{"x":0.1,"y":0.45,"label":"A"},{"x":0.8,"y":0.3,"label":"B"}],"evidence":"两个标签"});
        let answer = json!({"choices":[{"message":{"content":report.to_string()}}]}).to_string();
        write!(stream,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{}",answer.len(),answer).unwrap();
    });
    let response = tauri::async_runtime::block_on(identify(
        Endpoint::new(&url).unwrap(),
        "test-model",
        "将 A 拖到 B",
        PNG,
        None,
        || Ok(()),
    ))
    .unwrap();
    server.join().unwrap();
    assert_eq!(response["targets"][0]["label"], "A");
    assert_eq!(response["targets"][1]["label"], "B");
}
