// Never derive a credential or a request URL from an arbitrary saved address.
use crate::repositories::SecretRepository;
use serde_json::{Value, json};
use std::time::Duration;

struct Request {
    endpoint: &'static str,
    secret: &'static str,
    body: Value,
}

fn prepare(
    provider: &str,
    endpoint: &str,
    model: &str,
    messages: Value,
    tools: Value,
    stream: bool,
) -> Result<Request, String> {
    let (url, secret) = match (provider, endpoint) {
        (
            "deepseek",
            "https://api.deepseek.com"
            | "https://api.deepseek.com/"
            | "https://api.deepseek.com/v1"
            | "https://api.deepseek.com/chat/completions"
            | "https://api.deepseek.com/v1/chat/completions",
        ) => (
            "https://api.deepseek.com/chat/completions",
            "companion-provider",
        ),
        ("openai", "https://api.openai.com/v1" | "https://api.openai.com/v1/chat/completions") => (
            "https://api.openai.com/v1/chat/completions",
            "companion-openai",
        ),
        _ => return Err("MODEL_ENDPOINT_DENIED:请重新选择对话服务的官方地址".into()),
    };
    let model = model.trim();
    if model.is_empty()
        || model.len() > 160
        || !model
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._:-".contains(&b))
    {
        return Err("MODEL_INVALID:请检查模型 ID".into());
    }
    if !(1..=80).contains(&messages.as_array().map_or(0, Vec::len)) {
        return Err("MODEL_MESSAGES_INVALID:消息数量无效".into());
    }
    if !tools.is_array() || messages.to_string().len() > 256_000 || tools.to_string().len() > 64_000
    {
        return Err("MODEL_PAYLOAD_TOO_LARGE:模型请求过大或工具格式错误".into());
    }
    let mut body = json!({"model":model,"messages":messages,"stream":stream});
    if provider == "deepseek" {
        body["thinking"] = json!({"type":"disabled"});
    } else {
        body["store"] = json!(false);
    }
    if tools.as_array().is_some_and(|items| !items.is_empty()) {
        body["tools"] = tools;
        if provider == "openai" {
            // The companion dispatches and validates one tool per turn.
            body["parallel_tool_calls"] = json!(false);
        }
    }
    Ok(Request {
        endpoint: url,
        secret,
        body,
    })
}

pub(crate) async fn send(
    app: &tauri::AppHandle,
    provider: &str,
    endpoint: &str,
    model: &str,
    messages: Value,
    tools: Value,
    stream: bool,
) -> Result<reqwest::Response, String> {
    let request = prepare(provider, endpoint, model, messages, tools, stream)?;
    let key = SecretRepository::from_app(app)?
        .load(request.secret)?
        .ok_or("MODEL_KEY_MISSING:请在模型服务中保存当前提供方的 API Key")?;
    let response = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(if stream { 90 } else { 60 }))
        .build()
        .map_err(|_| "MODEL_CLIENT_ERROR:无法创建模型客户端")?
        .post(request.endpoint)
        .bearer_auth(key)
        .header(
            reqwest::header::ACCEPT,
            if stream {
                "text/event-stream"
            } else {
                "application/json"
            },
        )
        .json(&request.body)
        .send()
        .await
        .map_err(|_| "MODEL_NETWORK_ERROR:无法连接模型服务，请检查网络")?;
    if !response.status().is_success() {
        // An upstream error can echo part of the key or user prompt.
        let status = response.status().as_u16();
        let explanation = match status {
            401 => "API Key 无效或已过期",
            402 | 429 => "请检查 API 余额、额度和请求频率",
            403 => "请检查服务所在地、项目或模型权限",
            400 | 404 | 422 => "请检查模型 ID、访问权限及对话和工具调用支持",
            _ => "模型服务暂时不可用",
        };
        return Err(format!("MODEL_HTTP_ERROR:{status}:{explanation}"));
    }
    Ok(response)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn request(
        provider: &str,
        endpoint: &str,
        stream: bool,
        tools: Value,
    ) -> Result<Request, String> {
        prepare(
            provider,
            endpoint,
            "model",
            json!([{"role":"user","content":"test"}]),
            tools,
            stream,
        )
    }
    #[test]
    fn isolates_providers_and_payloads() {
        let openai = "https://api.openai.com/v1";
        let deepseek = "https://api.deepseek.com";
        for stream in [true, false] {
            let ai = request("openai", openai, stream, json!([{"type":"function"}])).unwrap();
            assert_eq!(ai.secret, "companion-openai");
            assert_eq!(ai.endpoint, "https://api.openai.com/v1/chat/completions");
            assert_eq!(ai.body["stream"], stream);
            assert_eq!(ai.body["parallel_tool_calls"], false);
            assert_eq!(ai.body["store"], false);
            assert!(ai.body.get("thinking").is_none());
            let ds = request("deepseek", deepseek, stream, json!([])).unwrap();
            assert_eq!(ds.secret, "companion-provider");
            assert_eq!(ds.body["thinking"]["type"], "disabled");
            assert!(ds.body.get("store").is_none());
        }
        assert!(request("deepseek", openai, true, json!([])).is_err());
        for address in [
            deepseek,
            "https://api.openai.com.evil.invalid/v1",
            "https://api.openai.com:9443/v1",
            "https://api.openai.com/v1?x=1",
        ] {
            assert!(request("openai", address, true, json!([])).is_err());
        }
    }
}
