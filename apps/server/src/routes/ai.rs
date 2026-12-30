//! Stateless AI routes: vision OCR parse, provider model listing, SSE chat stream, and cancel.
//!
//! Security invariants:
//! - Strict SSRF validation (`allow_loopback: false`, optional `ALLOWED_LLM_HOSTS` allowlist)
//!   executes synchronously BEFORE any outbound call or SSE stream opens.
//! - BYOK API keys from request bodies/headers are NEVER logged or persisted.
//! - Client disconnects drop the SSE body, immediately firing `CancelToken::cancel()`.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use axum::extract::State;
use axum::response::Response;
use axum::Json;
use p2f_ai::{
    list_models, normalize_api_base, parse_vision_images, run_multi, run_single, validate_url,
    AgentMode, AgentRunContext, AttachedBuild, ChatMessage, ChatStreamEvent, LlmProtocol,
    RuntimeSettings, VisionRequest,
};
use p2f_core::model::TreePlan;
use serde_json::{json, Value};
use tokio::sync::mpsc;

use crate::error::{AppError, AppResult};
use crate::routes::catalog::parse_lang;
use crate::sse::{encode_sse_done, encode_sse_frame, sse_response};
use crate::state::AppState;

fn parse_protocol(raw: Option<&str>) -> Option<LlmProtocol> {
    match raw?.trim().to_ascii_lowercase().as_str() {
        "openai-chat" | "openai" | "openai_chat" => Some(LlmProtocol::OpenAiChat),
        "openai-responses" | "responses" | "openai_responses" => Some(LlmProtocol::OpenAiResponses),
        "anthropic-messages" | "anthropic" | "anthropic_messages" => {
            Some(LlmProtocol::AnthropicMessages)
        }
        _ => None,
    }
}

fn parse_runtime_settings(val: Option<&Value>, lang: p2f_core::model::Lang) -> RuntimeSettings {
    let mut settings = RuntimeSettings::default();
    if let Some(v) = val {
        if let Ok(parsed) = serde_json::from_value::<RuntimeSettings>(v.clone()) {
            settings = parsed;
        }
    }
    settings.lang = lang;
    settings
}

/// `POST /api/v1/providers/models`
pub async fn providers_models(
    State(state): State<AppState>,
    Json(body): Json<Value>,
) -> AppResult<Json<Value>> {
    let prov_obj = body.get("provider");
    let base_url = body
        .get("baseUrl")
        .or_else(|| body.get("base_url"))
        .or_else(|| prov_obj.and_then(|p| p.get("base_url").or_else(|| p.get("baseUrl"))))
        .and_then(Value::as_str);
    let protocol = body
        .get("protocol")
        .or_else(|| prov_obj.and_then(|p| p.get("protocol")))
        .and_then(Value::as_str)
        .and_then(|s| parse_protocol(Some(s)));
    let api_key = body
        .get("apiKey")
        .or_else(|| body.get("api_key"))
        .and_then(Value::as_str);

    let provider = state.resolve_provider(protocol, base_url, api_key, None, None)?;
    let ssrf = state.ai_ssrf_policy();

    // Validate outbound target URL before hitting the network.
    let models_url = format!("{}/models", normalize_api_base(&provider.base_url));
    validate_url(&models_url, &ssrf)?;

    let ids = list_models(&provider, &ssrf).await?;
    Ok(Json(json!({
        "models": ids,
    })))
}

/// `POST /api/v1/vision/parse`
pub async fn vision_parse(
    State(state): State<AppState>,
    Json(body): Json<Value>,
) -> AppResult<Json<Value>> {
    let lang = parse_lang(body.get("lang").and_then(Value::as_str));
    let prov_obj = body.get("provider");
    let settings_val = body.get("settings");
    let settings = parse_runtime_settings(settings_val, lang);

    let vision_base = settings_val
        .and_then(|s| s.get("vision"))
        .and_then(|v| v.get("base_url").or_else(|| v.get("baseUrl")))
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty());
    let vision_model = settings_val
        .and_then(|s| s.get("vision"))
        .and_then(|v| v.get("model"))
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty());
    let vision_proto = settings_val
        .and_then(|s| s.get("vision"))
        .and_then(|v| v.get("protocol"))
        .and_then(Value::as_str)
        .and_then(|s| parse_protocol(Some(s)));

    let base_url = body
        .get("baseUrl")
        .or_else(|| body.get("base_url"))
        .and_then(Value::as_str)
        .or(vision_base)
        .or_else(|| {
            prov_obj
                .and_then(|p| p.get("base_url").or_else(|| p.get("baseUrl")))
                .and_then(Value::as_str)
        });
    let protocol = body
        .get("protocol")
        .and_then(Value::as_str)
        .and_then(|s| parse_protocol(Some(s)))
        .or(vision_proto)
        .or_else(|| prov_obj.and_then(|p| p.get("protocol")).and_then(Value::as_str).and_then(|s| parse_protocol(Some(s))));
    let api_key = body
        .get("visionApiKey")
        .or_else(|| body.get("vision_api_key"))
        .or_else(|| body.get("apiKey"))
        .or_else(|| body.get("api_key"))
        .and_then(Value::as_str);
    let model = body
        .get("model")
        .and_then(Value::as_str)
        .or(vision_model)
        .or_else(|| prov_obj.and_then(|p| p.get("default_model").or_else(|| p.get("model"))).and_then(Value::as_str));

    let provider = state.resolve_provider(protocol, base_url, api_key, model, None)?;
    let ssrf = state.ai_ssrf_policy();

    // Validate outbound target URL before processing/sending image payload.
    let endpoint_path = match provider.protocol {
        LlmProtocol::OpenAiChat => "chat/completions",
        LlmProtocol::OpenAiResponses => "responses",
        LlmProtocol::AnthropicMessages => "messages",
    };
    let target_url = format!("{}/{endpoint_path}", normalize_api_base(&provider.base_url));
    validate_url(&target_url, &ssrf)?;

    let mut image_urls: Vec<String> = body
        .get("image_urls")
        .or_else(|| body.get("imageUrls"))
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();

    if image_urls.is_empty() {
        if let Some(images) = body.get("images").and_then(Value::as_array) {
            for img in images {
                if let Some(u) = img
                    .get("dataUrl")
                    .or_else(|| img.get("data_url"))
                    .or_else(|| img.get("url"))
                    .and_then(Value::as_str)
                {
                    image_urls.push(u.to_string());
                }
            }
        }
    }

    let prompt = body
        .get("prompt")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Extract all item affixes and properties as structured JSON.")
        .to_string();

    let req = VisionRequest {
        prompt,
        image_urls,
        model: provider.model.clone(),
        max_tokens: body
            .get("max_tokens")
            .or_else(|| body.get("maxTokens"))
            .and_then(Value::as_u64)
            .map(|n| n as u32),
        temperature: body.get("temperature").and_then(Value::as_f64),
    };

    let timeout_secs = settings.request_timeout_sec.clamp(5, 300);
    let result = parse_vision_images(
        &req,
        &provider,
        lang,
        &state.pack,
        &ssrf,
        Duration::from_secs(timeout_secs),
    )
    .await?;
    Ok(Json(
        serde_json::to_value(result).map_err(|e| AppError::Internal(e.to_string()))?,
    ))
}

/// `POST /api/v1/chat/stream`
pub async fn chat_stream(
    State(state): State<AppState>,
    Json(body): Json<Value>,
) -> AppResult<Response> {
    let request_id = body
        .get("requestId")
        .or_else(|| body.get("request_id"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();

    let lang = parse_lang(body.get("lang").and_then(Value::as_str));
    let mode = match body
        .get("mode")
        .and_then(Value::as_str)
        .unwrap_or("single")
        .trim()
        .to_ascii_lowercase()
        .as_str()
    {
        "multi" => AgentMode::Multi,
        _ => AgentMode::Single,
    };
    let concise = body.get("concise").and_then(Value::as_bool).unwrap_or(true);

    let settings_val = body.get("settings");
    let settings = parse_runtime_settings(settings_val, lang);

    let prov_obj = body.get("provider");
    let base_url = body
        .get("baseUrl")
        .or_else(|| body.get("base_url"))
        .and_then(Value::as_str)
        .or_else(|| {
            prov_obj
                .and_then(|p| p.get("base_url").or_else(|| p.get("baseUrl")))
                .and_then(Value::as_str)
        });
    let protocol = body
        .get("protocol")
        .and_then(Value::as_str)
        .and_then(|s| parse_protocol(Some(s)))
        .or_else(|| prov_obj.and_then(|p| p.get("protocol")).and_then(Value::as_str).and_then(|s| parse_protocol(Some(s))));
    let api_key = body
        .get("apiKey")
        .or_else(|| body.get("api_key"))
        .and_then(Value::as_str);
    let model = body
        .get("model")
        .and_then(Value::as_str)
        .or_else(|| settings_val.and_then(|s| s.get("model")).and_then(Value::as_str))
        .or_else(|| prov_obj.and_then(|p| p.get("default_model").or_else(|| p.get("model"))).and_then(Value::as_str));
    let fast_model = settings_val
        .and_then(|s| s.get("fast_model").or_else(|| s.get("fastModel")))
        .and_then(Value::as_str)
        .or_else(|| prov_obj.and_then(|p| p.get("fast_model")).and_then(Value::as_str));

    let provider = state.resolve_provider(protocol, base_url, api_key, model, fast_model)?;
    let ssrf = state.ai_ssrf_policy();

    // Reject SSRF targets synchronously BEFORE opening the SSE stream.
    let endpoint_path = match provider.protocol {
        LlmProtocol::OpenAiChat => "chat/completions",
        LlmProtocol::OpenAiResponses => "responses",
        LlmProtocol::AnthropicMessages => "messages",
    };
    let target_url = format!("{}/{endpoint_path}", normalize_api_base(&provider.base_url));
    validate_url(&target_url, &ssrf)?;

    let messages_raw = body
        .get("messages")
        .and_then(Value::as_array)
        .ok_or_else(|| AppError::BadRequest("missing 'messages' array".to_string()))?;

    let mut messages = Vec::with_capacity(messages_raw.len());
    for m in messages_raw {
        let parsed: ChatMessage = serde_json::from_value(m.clone())
            .map_err(|e| AppError::BadRequest(format!("invalid message: {e}")))?;
        messages.push(parsed);
    }
    if messages.is_empty() {
        return Err(AppError::BadRequest(
            "'messages' array cannot be empty".to_string(),
        ));
    }

    let custom_logic = body
        .get("customLogic")
        .or_else(|| body.get("custom_logic"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();

    let user_tags: HashMap<String, Vec<String>> = body
        .get("uniqueTags")
        .or_else(|| body.get("unique_tags"))
        .or_else(|| body.get("user_tags"))
        .and_then(|v| serde_json::from_value(v.clone()).ok())
        .unwrap_or_default();

    let live_tree: Option<TreePlan> = body
        .get("liveTree")
        .or_else(|| body.get("live_tree"))
        .filter(|v| !v.is_null())
        .and_then(|v| serde_json::from_value(v.clone()).ok());

    let attached_builds: Vec<AttachedBuild> = body
        .get("attachedBuilds")
        .or_else(|| body.get("attached_builds"))
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|b| {
                    if let Ok(ab) = serde_json::from_value::<AttachedBuild>(b.clone()) {
                        return Some(ab);
                    }
                    let id = b.get("id").and_then(Value::as_str).unwrap_or("").to_string();
                    let name = b
                        .get("name")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    let snapshot = b.get("snapshot")?.clone();
                    Some(AttachedBuild {
                        id,
                        name,
                        snapshot,
                        affinity_lines_by_jewel: None,
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    let cancel_token = state.register_chat(&request_id);
    let ctx = AgentRunContext {
        lang,
        settings,
        provider,
        mode,
        concise,
        custom_logic,
        attached_builds,
        live_tree,
        user_tags,
        cancel_token: cancel_token.clone(),
    };

    let (ev_tx, mut ev_rx) = mpsc::channel::<ChatStreamEvent>(64);
    let (sse_tx, sse_rx) = mpsc::channel::<axum::body::Bytes>(64);

    let pack = Arc::clone(&state.pack);
    let run_handle = tokio::spawn(async move {
        match ctx.mode {
            AgentMode::Single => run_single(messages, pack, ctx, ssrf, ev_tx).await,
            AgentMode::Multi => run_multi(messages, pack, ctx, ssrf, ev_tx).await,
        }
    });

    let req_id_for_fwd = request_id.clone();
    let state_for_fwd = state.clone();
    tokio::spawn(async move {
        while let Some(ev) = ev_rx.recv().await {
            let mut val = serde_json::to_value(&ev).unwrap_or_else(|_| json!({}));
            if !req_id_for_fwd.is_empty() {
                if let Some(obj) = val.as_object_mut() {
                    obj.insert("requestId".to_string(), json!(req_id_for_fwd));
                }
            }
            let frame = encode_sse_frame(None, &val);
            if sse_tx.send(frame).await.is_err() {
                // Client disconnected — stop forwarding; CancelOnDrop cancels the run.
                break;
            }
        }
        let _ = sse_tx.send(encode_sse_done()).await;
        state_for_fwd.finish_chat(&req_id_for_fwd);
        drop(run_handle);
    });

    let req_id_drop = request_id;
    let state_drop = state.clone();
    Ok(sse_response(sse_rx, cancel_token, move || {
        state_drop.finish_chat(&req_id_drop);
    }))
}

/// `POST /api/v1/chat/cancel`
pub async fn chat_cancel(
    State(state): State<AppState>,
    Json(body): Json<Value>,
) -> Json<Value> {
    let request_id = body
        .get("requestId")
        .or_else(|| body.get("request_id"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    let cancelled = if request_id.is_empty() {
        false
    } else {
        state.cancel_chat(request_id)
    };
    Json(json!({
        "requestId": request_id,
        "cancelled": cancelled,
    }))
}
