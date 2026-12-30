//! Multi-protocol outbound LLM client supporting streaming SSE and tool calling.
//!
//! Supported protocols:
//! - OpenAI `/chat/completions` (SSE + non-streaming + retry without unsupported params + Responses fallback)
//! - OpenAI `/responses` (Responses-only models & ChatGPT SIWC OAuth + SSE + non-streaming)
//! - Anthropic `/v1/messages` (tool use + SSE + non-streaming)
//!
//! API keys are never logged in tracing events or error messages.

use std::collections::BTreeMap;
use std::time::Duration;

use reqwest::Client;
use serde_json::{json, Value};

use crate::ssrf::{build_http_client, normalize_api_base, validate_url, SsrfPolicy};
use crate::types::{
    AiError, CancelToken, ChatMessage, LlmProtocol, ProviderConfig, RuntimeSettings, ToolCallRef,
    SIWC_SENTINEL,
};

const DEFAULT_USER_AGENT: &str = "PoE2-Foundry/2.0";

/// Normalized response from any LLM protocol adapter.
#[derive(Debug, Clone, Default)]
pub struct LlmResponse {
    pub content: String,
    pub reasoning: String,
    pub tool_calls: Vec<ToolCallRef>,
    pub finish_reason: Option<String>,
}

fn needs_responses_fallback(err_body: &str) -> bool {
    let bl = err_body.to_ascii_lowercase();
    bl.contains("reasoning_effort")
        || bl.contains("/v1/responses")
        || bl.contains("responses api")
        || bl.contains("only supported in v1/responses")
}

fn apply_extra_headers(
    mut rb: reqwest::RequestBuilder,
    extra: &BTreeMap<String, String>,
) -> reqwest::RequestBuilder {
    for (k, v) in extra {
        rb = rb.header(k.as_str(), v.as_str());
    }
    rb
}

/// Convert canonical `ChatMessage`s to OpenAI `/chat/completions` wire messages.
fn to_openai_chat_messages(messages: &[ChatMessage]) -> Vec<Value> {
    messages
        .iter()
        .map(|m| {
            let mut obj = serde_json::Map::new();
            obj.insert("role".into(), json!(m.role));
            if !m.parts.is_empty() {
                let parts: Vec<Value> = m
                    .parts
                    .iter()
                    .map(|p| match p {
                        crate::types::ChatContentPart::Text { text } => {
                            json!({"type": "text", "text": text})
                        }
                        crate::types::ChatContentPart::ImageUrl { url } => {
                            json!({"type": "image_url", "image_url": {"url": url, "detail": "auto"}})
                        }
                    })
                    .collect();
                obj.insert("content".into(), Value::Array(parts));
            } else {
                obj.insert("content".into(), json!(m.content));
            }
            if !m.tool_calls.is_empty() {
                let tcs: Vec<Value> = m
                    .tool_calls
                    .iter()
                    .map(|tc| {
                        json!({
                            "id": tc.id,
                            "type": "function",
                            "function": {
                                "name": tc.name,
                                "arguments": if tc.arguments.is_empty() { "{}" } else { &tc.arguments }
                            }
                        })
                    })
                    .collect();
                obj.insert("tool_calls".into(), Value::Array(tcs));
            }
            if let Some(id) = &m.tool_call_id {
                obj.insert("tool_call_id".into(), json!(id));
            }
            if let Some(name) = &m.name {
                obj.insert("name".into(), json!(name));
            }
            Value::Object(obj)
        })
        .collect()
}

/// Convert canonical `ChatMessage`s to OpenAI `/responses` `(instructions, input)` pair.
fn to_responses_input(messages: &[ChatMessage]) -> (String, Vec<Value>) {
    let mut instructions = Vec::new();
    let mut input = Vec::new();
    for m in messages {
        match m.role.as_str() {
            "system" => {
                let t = m.text_content();
                if !t.is_empty() {
                    instructions.push(t);
                }
            }
            "user" => {
                if !m.parts.is_empty() {
                    let parts: Vec<Value> = m
                        .parts
                        .iter()
                        .map(|p| match p {
                            crate::types::ChatContentPart::Text { text } => {
                                json!({"type": "input_text", "text": text})
                            }
                            crate::types::ChatContentPart::ImageUrl { url } => {
                                json!({"type": "input_image", "image_url": url, "detail": "auto"})
                            }
                        })
                        .collect();
                    input.push(json!({"role": "user", "content": parts}));
                } else {
                    input.push(json!({"role": "user", "content": m.content}));
                }
            }
            "assistant" => {
                if !m.content.is_empty() {
                    input.push(json!({"role": "assistant", "content": m.content}));
                }
                for tc in &m.tool_calls {
                    input.push(json!({
                        "type": "function_call",
                        "call_id": tc.id,
                        "name": tc.name,
                        "arguments": if tc.arguments.is_empty() { "{}" } else { &tc.arguments }
                    }));
                }
            }
            "tool" => {
                input.push(json!({
                    "type": "function_call_output",
                    "call_id": m.tool_call_id.as_deref().unwrap_or(""),
                    "output": m.content
                }));
            }
            _ => {
                input.push(json!({"role": m.role, "content": m.content}));
            }
        }
    }
    (instructions.join("\n\n"), input)
}

/// Convert canonical `ChatMessage`s to Anthropic `/v1/messages` `(system, messages)`.
fn to_anthropic_messages(messages: &[ChatMessage]) -> (String, Vec<Value>) {
    let mut system_parts = Vec::new();
    let mut out: Vec<Value> = Vec::new();
    let mut pending_tool_results: Vec<Value> = Vec::new();

    let flush_tools = |pending: &mut Vec<Value>, out: &mut Vec<Value>| {
        if !pending.is_empty() {
            out.push(json!({"role": "user", "content": std::mem::take(pending)}));
        }
    };

    for m in messages {
        match m.role.as_str() {
            "system" => {
                let t = m.text_content();
                if !t.is_empty() {
                    system_parts.push(t);
                }
            }
            "tool" => {
                pending_tool_results.push(json!({
                    "type": "tool_result",
                    "tool_use_id": m.tool_call_id.as_deref().unwrap_or(""),
                    "content": m.content
                }));
            }
            "user" => {
                flush_tools(&mut pending_tool_results, &mut out);
                if !m.parts.is_empty() {
                    let parts: Vec<Value> = m
                        .parts
                        .iter()
                        .filter_map(|p| match p {
                            crate::types::ChatContentPart::Text { text } => {
                                Some(json!({"type": "text", "text": text}))
                            }
                            crate::types::ChatContentPart::ImageUrl { url } => {
                                let (hdr, data) = url.split_once(',')?;
                                let media_type = hdr
                                    .strip_prefix("data:")
                                    .and_then(|s| s.strip_suffix(";base64"))?;
                                Some(json!({
                                    "type": "image",
                                    "source": {
                                        "type": "base64",
                                        "media_type": media_type,
                                        "data": data
                                    }
                                }))
                            }
                        })
                        .collect();
                    out.push(json!({"role": "user", "content": parts}));
                } else {
                    out.push(json!({"role": "user", "content": m.content}));
                }
            }
            "assistant" => {
                flush_tools(&mut pending_tool_results, &mut out);
                let mut blocks = Vec::new();
                if !m.content.is_empty() {
                    blocks.push(json!({"type": "text", "text": m.content}));
                }
                for tc in &m.tool_calls {
                    let input_val: Value =
                        serde_json::from_str(&tc.arguments).unwrap_or_else(|_| json!({}));
                    blocks.push(json!({
                        "type": "tool_use",
                        "id": tc.id,
                        "name": tc.name,
                        "input": input_val
                    }));
                }
                if blocks.is_empty() {
                    blocks.push(json!({"type": "text", "text": ""}));
                }
                out.push(json!({"role": "assistant", "content": blocks}));
            }
            _ => {}
        }
    }
    flush_tools(&mut pending_tool_results, &mut out);
    (system_parts.join("\n\n"), out)
}

/// Convert OpenAI-style tool list to OpenAI `/responses` tool format.
fn chat_tools_to_responses(tools: &[Value]) -> Vec<Value> {
    tools
        .iter()
        .filter_map(|t| {
            if let Some(fn_obj) = t.get("function").and_then(Value::as_object) {
                Some(json!({
                    "type": "function",
                    "name": fn_obj.get("name").cloned().unwrap_or(json!("")),
                    "description": fn_obj.get("description").cloned().unwrap_or(json!("")),
                    "parameters": fn_obj.get("parameters").cloned().unwrap_or_else(|| json!({"type": "object", "properties": {}}))
                }))
            } else if t.get("name").is_some() {
                Some(t.clone())
            } else {
                None
            }
        })
        .collect()
}

/// Convert OpenAI-style tool list to Anthropic `/v1/messages` tool format.
fn chat_tools_to_anthropic(tools: &[Value]) -> Vec<Value> {
    tools
        .iter()
        .filter_map(|t| {
            if let Some(fn_obj) = t.get("function").and_then(Value::as_object) {
                Some(json!({
                    "name": fn_obj.get("name").cloned().unwrap_or(json!("")),
                    "description": fn_obj.get("description").cloned().unwrap_or(json!("")),
                    "input_schema": fn_obj.get("parameters").cloned().unwrap_or_else(|| json!({"type": "object", "properties": {}}))
                }))
            } else if t.get("input_schema").is_some() {
                Some(t.clone())
            } else {
                None
            }
        })
        .collect()
}

/// Stream raw lines from an HTTP response using `resp.chunk().await`, avoiding `futures-util`.
async fn read_sse_lines(
    mut resp: reqwest::Response,
    cancel: &CancelToken,
    mut on_line: impl FnMut(&str) -> Result<(), AiError>,
) -> Result<(), AiError> {
    let mut byte_buf: Vec<u8> = Vec::new();
    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| AiError::Network(e.to_string()))?
    {
        if cancel.is_cancelled() {
            return Err(AiError::Cancelled);
        }
        byte_buf.extend_from_slice(&chunk);
        while let Some(pos) = byte_buf.iter().position(|&b| b == b'\n') {
            let line_bytes: Vec<u8> = byte_buf.drain(..=pos).collect();
            let line = String::from_utf8_lossy(&line_bytes);
            let trimmed = line.trim_end_matches(['\r', '\n']);
            on_line(trimmed)?;
        }
    }
    if !byte_buf.is_empty() {
        let line = String::from_utf8_lossy(&byte_buf);
        let trimmed = line.trim_end_matches(['\r', '\n']);
        on_line(trimmed)?;
    }
    // Final blank line flush for SSE blocks without trailing newline.
    on_line("")?;
    Ok(())
}

/// Send a chat turn using the configured protocol, streaming text deltas via `on_token`.
#[allow(clippy::too_many_arguments)]
pub async fn call_llm_streaming(
    provider: &ProviderConfig,
    model_override: Option<&str>,
    messages: &[ChatMessage],
    tools: Option<&[Value]>,
    tool_choice: &str,
    settings: &RuntimeSettings,
    ssrf: &SsrfPolicy,
    cancel: &CancelToken,
    on_token: &mut (dyn FnMut(&str) + Send),
) -> Result<LlmResponse, AiError> {
    if cancel.is_cancelled() {
        return Err(AiError::Cancelled);
    }
    let timeout = Duration::from_secs(settings.request_timeout_sec.max(5));
    let client = build_http_client(ssrf, timeout)?;
    let model = model_override
        .filter(|m| !m.trim().is_empty())
        .unwrap_or(&provider.model);

    if provider.api_key == SIWC_SENTINEL {
        return call_openai_responses(
            &client,
            provider,
            model,
            messages,
            tools,
            tool_choice,
            settings,
            ssrf,
            cancel,
            true,
            on_token,
        )
        .await;
    }

    match provider.protocol {
        LlmProtocol::OpenAiChat => {
            call_openai_chat(
                &client,
                provider,
                model,
                messages,
                tools,
                tool_choice,
                settings,
                ssrf,
                cancel,
                true,
                on_token,
            )
            .await
        }
        LlmProtocol::OpenAiResponses => {
            call_openai_responses(
                &client,
                provider,
                model,
                messages,
                tools,
                tool_choice,
                settings,
                ssrf,
                cancel,
                true,
                on_token,
            )
            .await
        }
        LlmProtocol::AnthropicMessages => {
            call_anthropic_messages(
                &client,
                provider,
                model,
                messages,
                tools,
                tool_choice,
                settings,
                ssrf,
                cancel,
                true,
                on_token,
            )
            .await
        }
    }
}

/// Convenience non-streaming call (discards token callbacks).
pub async fn call_llm(
    provider: &ProviderConfig,
    model_override: Option<&str>,
    messages: &[ChatMessage],
    tools: Option<&[Value]>,
    tool_choice: &str,
    settings: &RuntimeSettings,
    ssrf: &SsrfPolicy,
    cancel: &CancelToken,
) -> Result<LlmResponse, AiError> {
    let mut noop = |_delta: &str| {};
    call_llm_streaming(
        provider,
        model_override,
        messages,
        tools,
        tool_choice,
        settings,
        ssrf,
        cancel,
        &mut noop,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
async fn call_openai_chat(
    client: &Client,
    provider: &ProviderConfig,
    model: &str,
    messages: &[ChatMessage],
    tools: Option<&[Value]>,
    tool_choice: &str,
    settings: &RuntimeSettings,
    ssrf: &SsrfPolicy,
    cancel: &CancelToken,
    stream: bool,
    on_token: &mut (dyn FnMut(&str) + Send),
) -> Result<LlmResponse, AiError> {
    let base = normalize_api_base(&provider.base_url);
    let url = format!("{base}/chat/completions");
    let validated = validate_url(&url, ssrf)?;

    let mut payload = json!({
        "model": model,
        "messages": to_openai_chat_messages(messages),
        "temperature": settings.temperature,
        "stream": stream,
    });
    if let Some(t) = tools.filter(|t| !t.is_empty()) {
        payload["tools"] = Value::Array(t.to_vec());
        payload["tool_choice"] = json!(tool_choice);
    }
    if settings.max_output_tokens > 0 {
        payload["max_tokens"] = json!(settings.max_output_tokens);
    }

    let send_once = |body: &Value| {
        let rb = client
            .post(validated.clone())
            .header("user-agent", DEFAULT_USER_AGENT)
            .header("content-type", "application/json")
            .header("authorization", format!("Bearer {}", provider.api_key))
            .json(body);
        apply_extra_headers(rb, &provider.extra_headers).send()
    };

    let mut resp = send_once(&payload).await.map_err(|e| {
        if e.is_timeout() {
            AiError::Timeout(settings.request_timeout_sec)
        } else {
            AiError::Network(e.to_string())
        }
    })?;

    if resp.status().as_u16() == 400 {
        let err_body = resp.text().await.unwrap_or_default();
        if needs_responses_fallback(&err_body) {
            tracing::debug!("chat/completions returned 400 hinting responses API; falling back");
            return call_openai_responses(
                client,
                provider,
                model,
                messages,
                tools,
                tool_choice,
                settings,
                ssrf,
                cancel,
                stream,
                on_token,
            )
            .await;
        }
        let low = err_body.to_ascii_lowercase();
        let mut retry_payload = payload.clone();
        let mut retried = false;
        if low.contains("temperature") && retry_payload.get("temperature").is_some() {
            retry_payload.as_object_mut().unwrap().remove("temperature");
            retried = true;
        }
        if low.contains("max_completion_tokens") {
            if let Some(mt) = retry_payload.as_object_mut().unwrap().remove("max_tokens") {
                retry_payload["max_completion_tokens"] = mt;
                retried = true;
            }
        } else if low.contains("max_tokens") && retry_payload.get("max_tokens").is_some() {
            retry_payload.as_object_mut().unwrap().remove("max_tokens");
            retried = true;
        }
        if retried {
            resp = send_once(&retry_payload).await.map_err(|e| {
                if e.is_timeout() {
                    AiError::Timeout(settings.request_timeout_sec)
                } else {
                    AiError::Network(e.to_string())
                }
            })?;
            if resp.status().as_u16() == 400 {
                let err_body2 = resp.text().await.unwrap_or_default();
                if needs_responses_fallback(&err_body2) {
                    return call_openai_responses(
                        client,
                        provider,
                        model,
                        messages,
                        tools,
                        tool_choice,
                        settings,
                        ssrf,
                        cancel,
                        stream,
                        on_token,
                    )
                    .await;
                }
                return Err(AiError::Http {
                    status: 400,
                    body: err_body2,
                });
            }
        } else {
            return Err(AiError::Http {
                status: 400,
                body: err_body,
            });
        }
    }

    if !resp.status().is_success() {
        let status = resp.status().as_u16();
        let body = resp.text().await.unwrap_or_default();
        return Err(AiError::Http { status, body });
    }

    let ctype = resp
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();

    if ctype.contains("text/event-stream") {
        let mut out = LlmResponse::default();
        let mut tool_acc: BTreeMap<usize, (String, String, String)> = BTreeMap::new();
        read_sse_lines(resp, cancel, |line| {
            let Some(data) = line.strip_prefix("data:") else {
                return Ok(());
            };
            let payload_str = data.trim();
            if payload_str.is_empty() || payload_str == "[DONE]" {
                return Ok(());
            }
            let Ok(obj) = serde_json::from_str::<Value>(payload_str) else {
                return Ok(());
            };
            if let Some(err) = obj.get("error") {
                return Err(AiError::Protocol(format!("stream error: {err}")));
            }
            let Some(choice) = obj
                .get("choices")
                .and_then(Value::as_array)
                .and_then(|a| a.first())
            else {
                return Ok(());
            };
            if let Some(fr) = choice.get("finish_reason").and_then(Value::as_str) {
                out.finish_reason = Some(fr.to_string());
            }
            let Some(delta) = choice.get("delta") else {
                return Ok(());
            };
            if let Some(text) = delta.get("content").and_then(Value::as_str) {
                if !text.is_empty() {
                    out.content.push_str(text);
                    on_token(text);
                }
            }
            if let Some(rtext) = delta.get("reasoning_content").and_then(Value::as_str) {
                out.reasoning.push_str(rtext);
            }
            if let Some(tcs) = delta.get("tool_calls").and_then(Value::as_array) {
                for tc in tcs {
                    let idx = tc.get("index").and_then(Value::as_u64).unwrap_or(0) as usize;
                    let entry = tool_acc.entry(idx).or_default();
                    if let Some(id) = tc.get("id").and_then(Value::as_str) {
                        if !id.is_empty() {
                            entry.0 = id.to_string();
                        }
                    }
                    if let Some(f) = tc.get("function") {
                        if let Some(name) = f.get("name").and_then(Value::as_str) {
                            entry.1.push_str(name);
                        }
                        if let Some(args) = f.get("arguments").and_then(Value::as_str) {
                            entry.2.push_str(args);
                        }
                    }
                }
            }
            Ok(())
        })
        .await?;

        out.tool_calls = tool_acc
            .into_iter()
            .map(|(idx, (id, name, arguments))| ToolCallRef {
                id: if id.is_empty() {
                    format!("call_{idx}")
                } else {
                    id
                },
                name,
                arguments: if arguments.is_empty() {
                    "{}".into()
                } else {
                    arguments
                },
            })
            .collect();
        Ok(out)
    } else {
        let obj: Value = resp
            .json()
            .await
            .map_err(|e| AiError::Protocol(format!("invalid chat completions JSON: {e}")))?;
        parse_openai_chat_json(&obj, on_token)
    }
}

fn parse_openai_chat_json(
    obj: &Value,
    on_token: &mut (dyn FnMut(&str) + Send),
) -> Result<LlmResponse, AiError> {
    if let Some(err) = obj.get("error") {
        return Err(AiError::Protocol(format!("chat completions error: {err}")));
    }
    let choice = obj
        .get("choices")
        .and_then(Value::as_array)
        .and_then(|a| a.first())
        .ok_or_else(|| AiError::Protocol("missing choices in chat completions response".into()))?;
    let msg = choice.get("message").unwrap_or(&Value::Null);
    let content = msg
        .get("content")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let reasoning = msg
        .get("reasoning_content")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if !content.is_empty() {
        on_token(&content);
    }
    let tool_calls = msg
        .get("tool_calls")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .enumerate()
                .map(|(i, tc)| {
                    let f = tc.get("function").unwrap_or(&Value::Null);
                    ToolCallRef {
                        id: tc
                            .get("id")
                            .and_then(Value::as_str)
                            .map(str::to_string)
                            .unwrap_or_else(|| format!("call_{i}")),
                        name: f
                            .get("name")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string(),
                        arguments: f
                            .get("arguments")
                            .and_then(Value::as_str)
                            .unwrap_or("{}")
                            .to_string(),
                    }
                })
                .collect()
        })
        .unwrap_or_default();
    Ok(LlmResponse {
        content,
        reasoning,
        tool_calls,
        finish_reason: choice
            .get("finish_reason")
            .and_then(Value::as_str)
            .map(str::to_string),
    })
}

#[allow(clippy::too_many_arguments)]
async fn call_openai_responses(
    client: &Client,
    provider: &ProviderConfig,
    model: &str,
    messages: &[ChatMessage],
    tools: Option<&[Value]>,
    tool_choice: &str,
    settings: &RuntimeSettings,
    ssrf: &SsrfPolicy,
    cancel: &CancelToken,
    stream: bool,
    on_token: &mut (dyn FnMut(&str) + Send),
) -> Result<LlmResponse, AiError> {
    let base = normalize_api_base(&provider.base_url);
    let url = format!("{base}/responses");
    let validated = validate_url(&url, ssrf)?;

    let (instructions, input) = to_responses_input(messages);
    let mut payload = json!({
        "model": model,
        "input": input,
        "store": false,
        "stream": stream,
    });
    if !instructions.is_empty() {
        payload["instructions"] = json!(instructions);
    }
    if let Some(t) = tools.filter(|t| !t.is_empty()) {
        payload["tools"] = Value::Array(chat_tools_to_responses(t));
        if !tool_choice.is_empty() {
            payload["tool_choice"] = json!(tool_choice);
        }
    }
    if settings.max_output_tokens > 0 {
        payload["max_output_tokens"] = json!(settings.max_output_tokens);
    }
    // Omit temperature when falling back from Chat Completions or using SIWC.
    if provider.protocol == LlmProtocol::OpenAiResponses && provider.api_key != SIWC_SENTINEL {
        payload["temperature"] = json!(settings.temperature);
    }

    let send_once = |body: &Value| {
        let rb = client
            .post(validated.clone())
            .header("user-agent", DEFAULT_USER_AGENT)
            .header("content-type", "application/json")
            .header("authorization", format!("Bearer {}", provider.api_key))
            .json(body);
        apply_extra_headers(rb, &provider.extra_headers).send()
    };

    let mut resp = send_once(&payload).await.map_err(|e| {
        if e.is_timeout() {
            AiError::Timeout(settings.request_timeout_sec)
        } else {
            AiError::Network(e.to_string())
        }
    })?;

    if resp.status().as_u16() == 400 && payload.get("temperature").is_some() {
        let err_body = resp.text().await.unwrap_or_default();
        if err_body.to_ascii_lowercase().contains("temperature") {
            let mut retry_payload = payload.clone();
            retry_payload.as_object_mut().unwrap().remove("temperature");
            resp = send_once(&retry_payload).await.map_err(|e| {
                if e.is_timeout() {
                    AiError::Timeout(settings.request_timeout_sec)
                } else {
                    AiError::Network(e.to_string())
                }
            })?;
        } else {
            return Err(AiError::Http {
                status: 400,
                body: err_body,
            });
        }
    }

    if !resp.status().is_success() {
        let status = resp.status().as_u16();
        let body = resp.text().await.unwrap_or_default();
        return Err(AiError::Http { status, body });
    }

    let ctype = resp
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();

    if ctype.contains("text/event-stream") {
        let mut cur_event = String::new();
        let mut data_lines: Vec<String> = Vec::new();
        let mut out = LlmResponse::default();
        let mut done_items: Vec<Value> = Vec::new();
        let mut completed_resp: Option<Value> = None;

        read_sse_lines(resp, cancel, |line| {
            if line.is_empty() {
                if !data_lines.is_empty() {
                    let raw = data_lines.join("\n");
                    let ev = std::mem::take(&mut cur_event);
                    data_lines.clear();
                    let raw_trim = raw.trim();
                    if raw_trim.is_empty() || raw_trim == "[DONE]" {
                        return Ok(());
                    }
                    let Ok(obj) = serde_json::from_str::<Value>(raw_trim) else {
                        return Ok(());
                    };
                    let ev_type = obj.get("type").and_then(Value::as_str).unwrap_or(&ev);
                    match ev_type {
                        "response.failed" | "error" => {
                            let err = obj
                                .get("error")
                                .or_else(|| obj.get("response").and_then(|r| r.get("error")))
                                .unwrap_or(&obj);
                            return Err(AiError::Protocol(format!("responses API error: {err}")));
                        }
                        "response.output_text.delta" => {
                            if let Some(d) = obj.get("delta").and_then(Value::as_str) {
                                out.content.push_str(d);
                                on_token(d);
                            }
                        }
                        "response.output_item.done" => {
                            if let Some(item) = obj.get("item") {
                                done_items.push(item.clone());
                            }
                        }
                        "response.completed" => {
                            if let Some(r) = obj.get("response") {
                                completed_resp = Some(r.clone());
                            }
                        }
                        _ => {}
                    }
                }
                return Ok(());
            }
            if line.starts_with(':') {
                return Ok(());
            }
            if let Some(ev) = line.strip_prefix("event:") {
                cur_event = ev.trim().to_string();
            } else if let Some(data) = line.strip_prefix("data:") {
                data_lines.push(data.trim_start().to_string());
            }
            Ok(())
        })
        .await?;

        if let Some(comp) = completed_resp {
            let parsed = parse_responses_json(&comp);
            if out.content.is_empty() && !parsed.content.is_empty() {
                on_token(&parsed.content);
                out.content = parsed.content;
            }
            out.tool_calls = parsed.tool_calls;
            out.finish_reason = parsed.finish_reason;
        } else if !done_items.is_empty() {
            let synth = json!({"output": done_items});
            let parsed = parse_responses_json(&synth);
            if out.content.is_empty() && !parsed.content.is_empty() {
                on_token(&parsed.content);
                out.content = parsed.content;
            }
            out.tool_calls = parsed.tool_calls;
        }
        Ok(out)
    } else {
        let obj: Value = resp
            .json()
            .await
            .map_err(|e| AiError::Protocol(format!("invalid responses JSON: {e}")))?;
        if let Some(err) = obj.get("error").filter(|v| !v.is_null()) {
            return Err(AiError::Protocol(format!("responses API error: {err}")));
        }
        let parsed = parse_responses_json(&obj);
        if !parsed.content.is_empty() {
            on_token(&parsed.content);
        }
        Ok(parsed)
    }
}

fn parse_responses_json(obj: &Value) -> LlmResponse {
    let mut text_parts = Vec::new();
    let mut tool_calls = Vec::new();
    if let Some(items) = obj.get("output").and_then(Value::as_array) {
        for (i, item) in items.iter().enumerate() {
            match item.get("type").and_then(Value::as_str).unwrap_or("") {
                "message" => {
                    if let Some(content) = item.get("content").and_then(Value::as_array) {
                        for p in content {
                            let pt = p.get("type").and_then(Value::as_str).unwrap_or("");
                            if matches!(pt, "output_text" | "text") {
                                if let Some(t) = p.get("text").and_then(Value::as_str) {
                                    text_parts.push(t);
                                }
                            }
                        }
                    }
                }
                "function_call" => {
                    tool_calls.push(ToolCallRef {
                        id: item
                            .get("call_id")
                            .or_else(|| item.get("id"))
                            .and_then(Value::as_str)
                            .map(str::to_string)
                            .unwrap_or_else(|| format!("call_{i}")),
                        name: item
                            .get("name")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string(),
                        arguments: item
                            .get("arguments")
                            .and_then(Value::as_str)
                            .unwrap_or("{}")
                            .to_string(),
                    });
                }
                _ => {}
            }
        }
    }
    let content = if text_parts.is_empty() {
        obj.get("output_text")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string()
    } else {
        text_parts.join("")
    };
    LlmResponse {
        content,
        reasoning: String::new(),
        tool_calls,
        finish_reason: obj
            .get("status")
            .and_then(Value::as_str)
            .map(str::to_string),
    }
}

#[allow(clippy::too_many_arguments)]
async fn call_anthropic_messages(
    client: &Client,
    provider: &ProviderConfig,
    model: &str,
    messages: &[ChatMessage],
    tools: Option<&[Value]>,
    tool_choice: &str,
    settings: &RuntimeSettings,
    ssrf: &SsrfPolicy,
    cancel: &CancelToken,
    stream: bool,
    on_token: &mut (dyn FnMut(&str) + Send),
) -> Result<LlmResponse, AiError> {
    let base = normalize_api_base(&provider.base_url);
    let url = format!("{base}/messages");
    let validated = validate_url(&url, ssrf)?;

    let (system, anth_msgs) = to_anthropic_messages(messages);
    let max_tokens = if settings.max_output_tokens > 0 {
        settings.max_output_tokens
    } else {
        4096
    };
    let mut payload = json!({
        "model": model,
        "max_tokens": max_tokens,
        "messages": anth_msgs,
        "stream": stream,
    });
    if !system.is_empty() {
        payload["system"] = json!(system);
    }
    if let Some(t) = tools.filter(|t| !t.is_empty()) {
        payload["tools"] = Value::Array(chat_tools_to_anthropic(t));
        match tool_choice {
            "required" => payload["tool_choice"] = json!({"type": "any"}),
            "auto" => payload["tool_choice"] = json!({"type": "auto"}),
            _ => {}
        }
    }

    let rb = client
        .post(validated)
        .header("user-agent", DEFAULT_USER_AGENT)
        .header("content-type", "application/json")
        .header("anthropic-version", "2023-06-01")
        .header("x-api-key", provider.api_key.as_str())
        .json(&payload);
    let resp = apply_extra_headers(rb, &provider.extra_headers)
        .send()
        .await
        .map_err(|e| {
            if e.is_timeout() {
                AiError::Timeout(settings.request_timeout_sec)
            } else {
                AiError::Network(e.to_string())
            }
        })?;

    if !resp.status().is_success() {
        let status = resp.status().as_u16();
        let body = resp.text().await.unwrap_or_default();
        return Err(AiError::Http { status, body });
    }

    let ctype = resp
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();

    if ctype.contains("text/event-stream") {
        let mut out = LlmResponse::default();
        let mut tool_blocks: BTreeMap<usize, (String, String, String)> = BTreeMap::new();
        read_sse_lines(resp, cancel, |line| {
            let Some(data) = line.strip_prefix("data:") else {
                return Ok(());
            };
            let raw = data.trim();
            if raw.is_empty() {
                return Ok(());
            }
            let Ok(obj) = serde_json::from_str::<Value>(raw) else {
                return Ok(());
            };
            match obj.get("type").and_then(Value::as_str).unwrap_or("") {
                "error" => {
                    return Err(AiError::Protocol(format!(
                        "anthropic stream error: {}",
                        obj.get("error").unwrap_or(&obj)
                    )));
                }
                "content_block_start" => {
                    let idx = obj.get("index").and_then(Value::as_u64).unwrap_or(0) as usize;
                    if let Some(cb) = obj.get("content_block") {
                        if cb.get("type").and_then(Value::as_str) == Some("tool_use") {
                            let id = cb
                                .get("id")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_string();
                            let name = cb
                                .get("name")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_string();
                            tool_blocks.insert(idx, (id, name, String::new()));
                        }
                    }
                }
                "content_block_delta" => {
                    let idx = obj.get("index").and_then(Value::as_u64).unwrap_or(0) as usize;
                    if let Some(delta) = obj.get("delta") {
                        match delta.get("type").and_then(Value::as_str).unwrap_or("") {
                            "text_delta" => {
                                if let Some(t) = delta.get("text").and_then(Value::as_str) {
                                    out.content.push_str(t);
                                    on_token(t);
                                }
                            }
                            "input_json_delta" => {
                                if let Some(pj) = delta.get("partial_json").and_then(Value::as_str)
                                {
                                    if let Some(entry) = tool_blocks.get_mut(&idx) {
                                        entry.2.push_str(pj);
                                    }
                                }
                            }
                            _ => {}
                        }
                    }
                }
                "message_delta" => {
                    if let Some(sr) = obj
                        .get("delta")
                        .and_then(|d| d.get("stop_reason"))
                        .and_then(Value::as_str)
                    {
                        out.finish_reason = Some(sr.to_string());
                    }
                }
                _ => {}
            }
            Ok(())
        })
        .await?;

        out.tool_calls = tool_blocks
            .into_iter()
            .map(|(idx, (id, name, arguments))| ToolCallRef {
                id: if id.is_empty() {
                    format!("toolu_{idx}")
                } else {
                    id
                },
                name,
                arguments: if arguments.is_empty() {
                    "{}".into()
                } else {
                    arguments
                },
            })
            .collect();
        Ok(out)
    } else {
        let obj: Value = resp
            .json()
            .await
            .map_err(|e| AiError::Protocol(format!("invalid anthropic JSON: {e}")))?;
        let mut out = LlmResponse::default();
        if let Some(blocks) = obj.get("content").and_then(Value::as_array) {
            for (i, b) in blocks.iter().enumerate() {
                match b.get("type").and_then(Value::as_str).unwrap_or("") {
                    "text" => {
                        if let Some(t) = b.get("text").and_then(Value::as_str) {
                            out.content.push_str(t);
                        }
                    }
                    "tool_use" => {
                        out.tool_calls.push(ToolCallRef {
                            id: b
                                .get("id")
                                .and_then(Value::as_str)
                                .map(str::to_string)
                                .unwrap_or_else(|| format!("toolu_{i}")),
                            name: b
                                .get("name")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_string(),
                            arguments: b
                                .get("input")
                                .map(|v| v.to_string())
                                .unwrap_or_else(|| "{}".into()),
                        });
                    }
                    _ => {}
                }
            }
        }
        if !out.content.is_empty() {
            on_token(&out.content);
        }
        out.finish_reason = obj
            .get("stop_reason")
            .and_then(Value::as_str)
            .map(str::to_string);
        Ok(out)
    }
}

/// Fetch available model IDs from the configured provider via SSRF-guarded `GET /models`.
pub async fn list_models(
    provider: &ProviderConfig,
    ssrf: &SsrfPolicy,
) -> Result<Vec<String>, AiError> {
    let base = normalize_api_base(&provider.base_url);
    let url = format!("{base}/models");
    let validated = validate_url(&url, ssrf)?;
    let client = build_http_client(ssrf, Duration::from_secs(20))?;

    let mut rb = client
        .get(validated)
        .header("user-agent", DEFAULT_USER_AGENT);
    rb = match provider.protocol {
        LlmProtocol::AnthropicMessages => rb
            .header("anthropic-version", "2023-06-01")
            .header("x-api-key", provider.api_key.as_str()),
        LlmProtocol::OpenAiChat | LlmProtocol::OpenAiResponses => {
            rb.header("authorization", format!("Bearer {}", provider.api_key))
        }
    };
    let resp = apply_extra_headers(rb, &provider.extra_headers)
        .send()
        .await
        .map_err(|e| {
            if e.is_timeout() {
                AiError::Timeout(20)
            } else {
                AiError::Network(e.to_string())
            }
        })?;

    if !resp.status().is_success() {
        let status = resp.status().as_u16();
        let body = resp.text().await.unwrap_or_default();
        return Err(AiError::Http { status, body });
    }

    let obj: Value = resp
        .json()
        .await
        .map_err(|e| AiError::Protocol(format!("invalid /models response JSON: {e}")))?;

    let mut ids = Vec::new();
    if let Some(arr) = obj.get("data").and_then(Value::as_array) {
        for item in arr {
            if let Some(id) = item.get("id").and_then(Value::as_str) {
                if !id.is_empty() && !ids.iter().any(|x| x == id) {
                    ids.push(id.to_string());
                }
            }
        }
    } else if let Some(arr) = obj.as_array() {
        for item in arr {
            if let Some(id) = item
                .as_str()
                .or_else(|| item.get("id").and_then(Value::as_str))
            {
                if !id.is_empty() && !ids.iter().any(|x| x == id) {
                    ids.push(id.to_string());
                }
            }
        }
    }
    ids.sort();
    Ok(ids)
}
