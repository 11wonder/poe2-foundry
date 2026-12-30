//! Pure request/response builders and SSRF-guarded parser for one-pass vision OCR.
//!
//! Mirrors upstream `vision_protocols.py` and delegates normalization + local modifier
//! matching to `p2f_core::mods::vision_match`.

use std::time::Duration;

use p2f_core::datapack::DataPack;
use p2f_core::model::Lang;
use p2f_core::mods::vision_match::{
    match_vision_affixes, normalize_vision_result, VisionStructuredResult,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::ssrf::{build_http_client, normalize_api_base, validate_url, SsrfPolicy};
use crate::types::{AiError, LlmProtocol, ProviderConfig};

pub const MAX_VISION_IMAGES: usize = 3;
pub const MAX_IMAGE_BYTES: usize = 5 * 1024 * 1024; // 5 MiB per image
pub const MAX_TOTAL_IMAGE_BYTES: usize = 12 * 1024 * 1024; // 12 MiB total

const DEFAULT_USER_AGENT: &str = "PoE2-Foundry/2.0";

/// Validated one-pass vision OCR request.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VisionRequest {
    pub prompt: String,
    pub image_urls: Vec<String>,
    pub model: String,
    #[serde(default)]
    pub max_tokens: Option<u32>,
    #[serde(default)]
    pub temperature: Option<f64>,
}

/// Compute decoded byte length of a base64 payload without allocating or pulling a base64 crate.
fn estimate_base64_decoded_bytes(encoded: &str) -> Result<usize, AiError> {
    let mut non_ws = 0usize;
    let mut padding = 0usize;
    for b in encoded.bytes() {
        if b.is_ascii_whitespace() {
            continue;
        }
        if b == b'=' {
            padding += 1;
        } else if b.is_ascii_alphanumeric() || b == b'+' || b == b'/' {
            if padding > 0 {
                return Err(AiError::InvalidInput(
                    "invalid base64 data URL padding".to_string(),
                ));
            }
        } else {
            return Err(AiError::InvalidInput(
                "invalid base64 character in vision image data URL".to_string(),
            ));
        }
        non_ws += 1;
    }
    if non_ws == 0 || padding > 2 {
        return Err(AiError::InvalidInput(
            "empty or malformed base64 image data".to_string(),
        ));
    }
    let groups = (non_ws + 3) / 4;
    Ok((groups * 3).saturating_sub(padding))
}

/// Parse a `data:image/<subtype>;base64,<payload>` URL into `(media_type, base64_data)`.
fn parse_image_data_url(url: &str) -> Result<(&str, &str), AiError> {
    if !url.starts_with("data:image/") {
        return Err(AiError::InvalidInput(
            "vision images must be data:image/*;base64,... URLs".to_string(),
        ));
    }
    let Some((header, encoded)) = url.split_once(',') else {
        return Err(AiError::InvalidInput(
            "vision image data URL missing comma separator".to_string(),
        ));
    };
    let Some(media_type) = header
        .strip_prefix("data:")
        .and_then(|s| s.strip_suffix(";base64"))
    else {
        return Err(AiError::InvalidInput(
            "vision image data URL must be base64-encoded".to_string(),
        ));
    };
    if media_type.is_empty() || !media_type.starts_with("image/") {
        return Err(AiError::InvalidInput(
            "vision image media_type must start with image/".to_string(),
        ));
    }
    Ok((media_type, encoded))
}

/// Validate count, data-URL format, per-image byte cap (5 MiB), and total byte cap (12 MiB).
pub fn validate_vision_request(request: &VisionRequest) -> Result<(), AiError> {
    if request.prompt.trim().is_empty() {
        return Err(AiError::InvalidInput(
            "vision prompt cannot be empty".to_string(),
        ));
    }
    if request.model.trim().is_empty() {
        return Err(AiError::InvalidInput(
            "vision model cannot be empty".to_string(),
        ));
    }
    if request.image_urls.is_empty() || request.image_urls.len() > MAX_VISION_IMAGES {
        return Err(AiError::InvalidInput(format!(
            "vision requests require 1-{MAX_VISION_IMAGES} images"
        )));
    }
    let mut total = 0usize;
    for (idx, url) in request.image_urls.iter().enumerate() {
        let (_, encoded) = parse_image_data_url(url)?;
        let decoded_len = estimate_base64_decoded_bytes(encoded)?;
        if decoded_len > MAX_IMAGE_BYTES {
            return Err(AiError::InvalidInput(format!(
                "vision image #{} exceeds {MAX_IMAGE_BYTES} bytes limit ({decoded_len} bytes)",
                idx + 1
            )));
        }
        total = total.saturating_add(decoded_len);
        if total > MAX_TOTAL_IMAGE_BYTES {
            return Err(AiError::InvalidInput(format!(
                "total vision images size exceeds {MAX_TOTAL_IMAGE_BYTES} bytes limit ({total} bytes)"
            )));
        }
    }
    Ok(())
}

/// Build an OpenAI `/chat/completions` vision payload.
pub fn build_openai_chat(request: &VisionRequest) -> Result<Value, AiError> {
    validate_vision_request(request)?;
    let mut content = vec![json!({ "type": "text", "text": request.prompt })];
    for url in &request.image_urls {
        content.push(json!({
            "type": "image_url",
            "image_url": { "url": url, "detail": "auto" }
        }));
    }
    let mut payload = json!({
        "model": request.model,
        "messages": [{ "role": "user", "content": content }]
    });
    if let Some(mt) = request.max_tokens.filter(|&v| v > 0) {
        payload["max_tokens"] = json!(mt);
    }
    if let Some(temp) = request.temperature {
        payload["temperature"] = json!(temp);
    }
    Ok(payload)
}

/// Build an OpenAI `/responses` vision payload.
pub fn build_openai_responses(request: &VisionRequest) -> Result<Value, AiError> {
    validate_vision_request(request)?;
    let mut content = vec![json!({ "type": "input_text", "text": request.prompt })];
    for url in &request.image_urls {
        content.push(json!({
            "type": "input_image",
            "image_url": url,
            "detail": "auto"
        }));
    }
    let mut payload = json!({
        "model": request.model,
        "input": [{ "role": "user", "content": content }],
        "store": false
    });
    if let Some(mt) = request.max_tokens.filter(|&v| v > 0) {
        payload["max_output_tokens"] = json!(mt);
    }
    if let Some(temp) = request.temperature {
        payload["temperature"] = json!(temp);
    }
    Ok(payload)
}

/// Build an Anthropic `/v1/messages` vision payload and required headers.
pub fn build_anthropic_messages(
    request: &VisionRequest,
    system: Option<&str>,
) -> Result<(Value, Vec<(String, String)>), AiError> {
    validate_vision_request(request)?;
    let mut content = vec![json!({ "type": "text", "text": request.prompt })];
    for url in &request.image_urls {
        let (media_type, encoded) = parse_image_data_url(url)?;
        content.push(json!({
            "type": "image",
            "source": {
                "type": "base64",
                "media_type": media_type,
                "data": encoded
            }
        }));
    }
    let mut payload = json!({
        "model": request.model,
        "max_tokens": request.max_tokens.filter(|&v| v > 0).unwrap_or(2048),
        "messages": [{ "role": "user", "content": content }]
    });
    if let Some(sys) = system.filter(|s| !s.is_empty()) {
        payload["system"] = json!(sys);
    }
    if let Some(temp) = request.temperature {
        payload["temperature"] = json!(temp);
    }
    let headers = vec![
        ("anthropic-version".to_string(), "2023-06-01".to_string()),
        ("content-type".to_string(), "application/json".to_string()),
    ];
    Ok((payload, headers))
}

/// Normalize successful vision API response shapes across all 3 protocols into plain text.
pub fn extract_text(protocol: LlmProtocol, response: &Value) -> Result<String, AiError> {
    match protocol {
        LlmProtocol::OpenAiChat => {
            let content = response
                .get("choices")
                .and_then(|v| v.as_array())
                .and_then(|a| a.first())
                .and_then(|c| c.get("message"))
                .and_then(|m| m.get("content"));
            match content {
                Some(Value::String(s)) => Ok(s.clone()),
                Some(Value::Array(parts)) => {
                    let mut out = String::new();
                    for p in parts {
                        if let Some(t) = p.get("text").and_then(|v| v.as_str()) {
                            out.push_str(t);
                        }
                    }
                    Ok(out)
                }
                _ => Ok(String::new()),
            }
        }
        LlmProtocol::OpenAiResponses => {
            if let Some(s) = response.get("output_text").and_then(|v| v.as_str()) {
                return Ok(s.to_string());
            }
            let mut parts = Vec::new();
            if let Some(items) = response.get("output").and_then(|v| v.as_array()) {
                for item in items {
                    if let Some(content) = item.get("content").and_then(|v| v.as_array()) {
                        for p in content {
                            if let Some(t) = p.get("text").and_then(|v| v.as_str()) {
                                parts.push(t);
                            }
                        }
                    }
                }
            }
            Ok(parts.join("\n"))
        }
        LlmProtocol::AnthropicMessages => {
            let mut parts = Vec::new();
            if let Some(content) = response.get("content").and_then(|v| v.as_array()) {
                for p in content {
                    if p.get("type").and_then(|v| v.as_str()) == Some("text") {
                        if let Some(t) = p.get("text").and_then(|v| v.as_str()) {
                            parts.push(t);
                        }
                    }
                }
            }
            Ok(parts.join("\n"))
        }
    }
}

/// Send a single non-streaming SSRF-guarded vision request, normalize OCR JSON, and attach
/// local modifier candidates from `pack`.
pub async fn parse_vision_images(
    req: &VisionRequest,
    provider: &ProviderConfig,
    lang: Lang,
    pack: &DataPack,
    ssrf: &SsrfPolicy,
    timeout: Duration,
) -> Result<VisionStructuredResult, AiError> {
    let base = normalize_api_base(&provider.base_url);
    let (url, body, mut headers) = match provider.protocol {
        LlmProtocol::OpenAiChat => (
            format!("{base}/chat/completions"),
            build_openai_chat(req)?,
            vec![
                ("content-type".to_string(), "application/json".to_string()),
                (
                    "authorization".to_string(),
                    format!("Bearer {}", provider.api_key),
                ),
            ],
        ),
        LlmProtocol::OpenAiResponses => (
            format!("{base}/responses"),
            build_openai_responses(req)?,
            vec![
                ("content-type".to_string(), "application/json".to_string()),
                (
                    "authorization".to_string(),
                    format!("Bearer {}", provider.api_key),
                ),
            ],
        ),
        LlmProtocol::AnthropicMessages => {
            let (payload, mut h) = build_anthropic_messages(req, None)?;
            h.push(("x-api-key".to_string(), provider.api_key.clone()));
            (format!("{base}/messages"), payload, h)
        }
    };
    headers.push(("user-agent".to_string(), DEFAULT_USER_AGENT.to_string()));

    let validated = validate_url(&url, ssrf)?;
    let client = build_http_client(ssrf, timeout)?;
    let mut rb = client.post(validated).json(&body);
    for (k, v) in headers {
        rb = rb.header(k, v);
    }
    for (k, v) in &provider.extra_headers {
        rb = rb.header(k, v);
    }

    let resp = rb
        .send()
        .await
        .map_err(|e| {
            if e.is_timeout() {
                AiError::Timeout(timeout.as_secs())
            } else {
                AiError::Network(e.to_string())
            }
        })?;
    let status = resp.status();
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| AiError::Network(e.to_string()))?;
    if bytes.len() > 2 * 1024 * 1024 {
        return Err(AiError::Protocol(
            "vision response exceeded 2 MiB safety cap".to_string(),
        ));
    }
    if !status.is_success() {
        let body_text = String::from_utf8_lossy(&bytes).into_owned();
        return Err(AiError::Http {
            status: status.as_u16(),
            body: body_text,
        });
    }

    let json_resp: Value = serde_json::from_slice(&bytes)
        .map_err(|e| AiError::Protocol(format!("invalid vision JSON response: {e}")))?;
    let raw_text = extract_text(provider.protocol, &json_resp)?;
    let mut structured = normalize_vision_result(&raw_text);
    match_vision_affixes(pack, &mut structured, lang)?;
    Ok(structured)
}

#[cfg(test)]
mod tests {
    use super::*;

    const TINY_PNG_DATA_URL: &str = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

    #[test]
    fn enforces_image_count_and_size_caps() {
        let too_many = VisionRequest {
            prompt: "parse".into(),
            image_urls: vec![
                TINY_PNG_DATA_URL.into(),
                TINY_PNG_DATA_URL.into(),
                TINY_PNG_DATA_URL.into(),
                TINY_PNG_DATA_URL.into(),
            ],
            model: "gpt-4o".into(),
            max_tokens: None,
            temperature: None,
        };
        assert!(validate_vision_request(&too_many).is_err());

        // 5 MiB + 1 byte -> base64 length ~ (5*1024*1024 + 1) / 3 * 4
        let oversized_b64 = "A".repeat((MAX_IMAGE_BYTES + 3) / 3 * 4);
        let oversized = VisionRequest {
            prompt: "parse".into(),
            image_urls: vec![format!("data:image/png;base64,{oversized_b64}")],
            model: "gpt-4o".into(),
            max_tokens: None,
            temperature: None,
        };
        assert!(validate_vision_request(&oversized).is_err());

        // 3 images each 4.5 MiB -> each <= 5 MiB, total = 13.5 MiB > 12 MiB
        let four_half = "A".repeat((4 * 1024 * 1024 + 512 * 1024) / 3 * 4);
        let too_heavy = VisionRequest {
            prompt: "parse".into(),
            image_urls: vec![
                format!("data:image/png;base64,{four_half}"),
                format!("data:image/png;base64,{four_half}"),
                format!("data:image/png;base64,{four_half}"),
            ],
            model: "gpt-4o".into(),
            max_tokens: None,
            temperature: None,
        };
        assert!(validate_vision_request(&too_heavy).is_err());

        // Bad scheme rejected
        let bad_url = VisionRequest {
            prompt: "parse".into(),
            image_urls: vec!["https://example.com/item.png".into()],
            model: "gpt-4o".into(),
            max_tokens: None,
            temperature: None,
        };
        assert!(validate_vision_request(&bad_url).is_err());
    }

    #[test]
    fn builds_all_three_protocol_payloads_and_extracts_text() {
        let req = VisionRequest {
            prompt: "extract affixes".into(),
            image_urls: vec![TINY_PNG_DATA_URL.into()],
            model: "test-model".into(),
            max_tokens: Some(1024),
            temperature: Some(0.0),
        };

        let chat = build_openai_chat(&req).expect("openai chat");
        assert_eq!(chat["messages"][0]["content"][1]["type"], "image_url");

        let resp = build_openai_responses(&req).expect("openai responses");
        assert_eq!(resp["input"][0]["content"][1]["type"], "input_image");
        assert_eq!(resp["max_output_tokens"], 1024);

        let (anth, headers) = build_anthropic_messages(&req, Some("sys")).expect("anthropic");
        assert_eq!(anth["system"], "sys");
        assert_eq!(anth["messages"][0]["content"][1]["source"]["media_type"], "image/png");
        assert!(headers.iter().any(|(k, v)| k == "anthropic-version" && v == "2023-06-01"));

        assert_eq!(
            extract_text(
                LlmProtocol::OpenAiChat,
                &json!({"choices":[{"message":{"content":"ok"}}]})
            )
            .unwrap(),
            "ok"
        );
        assert_eq!(
            extract_text(
                LlmProtocol::OpenAiResponses,
                &json!({"output_text":"resp-ok"})
            )
            .unwrap(),
            "resp-ok"
        );
        assert_eq!(
            extract_text(
                LlmProtocol::AnthropicMessages,
                &json!({"content":[{"type":"text","text":"anth-ok"}]})
            )
            .unwrap(),
            "anth-ok"
        );
    }
}
