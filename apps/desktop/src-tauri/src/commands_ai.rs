//! AI chat streaming (Tauri 2 `Channel` + invoke fallback), cancellation, vision OCR,
//! and provider model listing with Desktop loopback-allowed SSRF policy.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use p2f_adapters::{
    get_valid_access_token, provider_api_key_name, TOKEN_URL, VISION_API_KEY,
};
use p2f_ai::{
    list_models, normalize_api_base, parse_vision_images, run_multi, run_single, validate_url,
    AgentMode, AgentRunContext, AttachedBuild, ChatMessage, ChatStreamEvent, LlmProtocol,
    ProviderConfig, RuntimeSettings, VisionRequest, SIWC_SENTINEL,
};
use p2f_core::model::{Lang, TreePlan};
use serde_json::{json, Value};
use tauri::ipc::Channel;
use tauri::State;
use tokio::sync::mpsc;

use crate::state::DesktopState;

fn parse_lang(raw: Option<&str>) -> Lang {
    raw.and_then(|s| s.parse::<Lang>().ok()).unwrap_or(Lang::Zh)
}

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

fn parse_runtime_settings(val: Option<&Value>, lang: Lang) -> RuntimeSettings {
    let mut settings = RuntimeSettings::default();
    if let Some(v) = val {
        if let Ok(parsed) = serde_json::from_value::<RuntimeSettings>(v.clone()) {
            settings = parsed;
        }
    }
    settings.lang = lang;
    settings
}

fn endpoint_path_for(protocol: LlmProtocol) -> &'static str {
    match protocol {
        LlmProtocol::OpenAiChat => "chat/completions",
        LlmProtocol::OpenAiResponses => "responses",
        LlmProtocol::AnthropicMessages => "messages",
    }
}

/// Resolve an API key from explicit payload value, stored secret vault, or SIWC OAuth session.
async fn resolve_effective_api_key(
    state: &DesktopState,
    explicit: Option<&str>,
    provider_id: Option<&str>,
    is_vision: bool,
) -> Result<String, String> {
    let mut candidate = explicit
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_default();

    if candidate.is_empty() {
        if is_vision {
            if let Ok(Some(v)) = state.secrets.get(VISION_API_KEY) {
                candidate = v;
            }
        }
        if candidate.is_empty() {
            if let Some(pid) = provider_id.map(str::trim).filter(|s| !s.is_empty()) {
                if let Ok(Some(v)) = state.secrets.get(&provider_api_key_name(pid)) {
                    candidate = v;
                }
            }
        }
    }

    if candidate == SIWC_SENTINEL {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(30))
            .build()
            .map_err(|e| format!("failed to construct OAuth HTTP client: {e}"))?;
        candidate = get_valid_access_token(&client, TOKEN_URL, state.secrets.as_ref())
            .await
            .map_err(|e| format!("ChatGPT OAuth token error: {e}"))?;
    }

    Ok(candidate)
}

async fn prepare_chat_run(
    state: &DesktopState,
    body: &Value,
) -> Result<(String, Vec<ChatMessage>, AgentRunContext, ProviderConfig), String> {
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
    let provider_id = prov_obj
        .and_then(|p| p.get("id"))
        .and_then(Value::as_str)
        .or_else(|| {
            settings_val
                .and_then(|s| s.get("provider_id"))
                .and_then(Value::as_str)
        });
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
        .or_else(|| {
            prov_obj
                .and_then(|p| p.get("protocol"))
                .and_then(Value::as_str)
                .and_then(|s| parse_protocol(Some(s)))
        });
    let explicit_key = body
        .get("apiKey")
        .or_else(|| body.get("api_key"))
        .and_then(Value::as_str);
    let model = body
        .get("model")
        .and_then(Value::as_str)
        .or_else(|| settings_val.and_then(|s| s.get("model")).and_then(Value::as_str))
        .or_else(|| {
            prov_obj
                .and_then(|p| p.get("default_model").or_else(|| p.get("model")))
                .and_then(Value::as_str)
        });
    let fast_model = settings_val
        .and_then(|s| s.get("fast_model").or_else(|| s.get("fastModel")))
        .and_then(Value::as_str)
        .or_else(|| prov_obj.and_then(|p| p.get("fast_model")).and_then(Value::as_str));

    let api_key = resolve_effective_api_key(state, explicit_key, provider_id, false).await?;
    let provider = state.resolve_provider(protocol, base_url, Some(&api_key), model, fast_model);
    let ssrf = state.ai_ssrf_policy();

    let target_url = format!(
        "{}/{}",
        normalize_api_base(&provider.base_url),
        endpoint_path_for(provider.protocol)
    );
    validate_url(&target_url, &ssrf).map_err(|e| e.to_string())?;

    let messages_raw = body
        .get("messages")
        .and_then(Value::as_array)
        .ok_or_else(|| "missing 'messages' array".to_string())?;
    let mut messages = Vec::with_capacity(messages_raw.len());
    for m in messages_raw {
        let parsed: ChatMessage =
            serde_json::from_value(m.clone()).map_err(|e| format!("invalid message: {e}"))?;
        messages.push(parsed);
    }
    if messages.is_empty() {
        return Err("'messages' array cannot be empty".to_string());
    }

    let custom_logic = body
        .get("customLogic")
        .or_else(|| body.get("custom_logic"))
        .and_then(Value::as_str)
        .map(str::to_string)
        .unwrap_or_else(|| {
            state
                .lock_store()
                .ok()
                .and_then(|s| s.get_custom_logic(lang.as_str()).ok().flatten())
                .unwrap_or_default()
        });

    let user_tags: HashMap<String, Vec<String>> = body
        .get("uniqueTags")
        .or_else(|| body.get("unique_tags"))
        .or_else(|| body.get("user_tags"))
        .and_then(|v| serde_json::from_value(v.clone()).ok())
        .unwrap_or_else(|| {
            state
                .lock_store()
                .ok()
                .and_then(|s| s.get_unique_tags().ok())
                .map(|m| m.into_iter().collect())
                .unwrap_or_default()
        });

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
        provider: provider.clone(),
        mode,
        concise,
        custom_logic,
        attached_builds,
        live_tree,
        user_tags,
        cancel_token,
    };

    Ok((request_id, messages, ctx, provider))
}

fn stamp_event(ev: &ChatStreamEvent, request_id: &str) -> Value {
    let mut val = serde_json::to_value(ev).unwrap_or_else(|_| json!({}));
    if !request_id.is_empty() {
        if let Some(obj) = val.as_object_mut() {
            obj.insert("requestId".to_string(), json!(request_id));
        }
    }
    val
}

/// Real-time streaming AI chat over Tauri 2 IPC `Channel`.
#[tauri::command]
pub async fn p2f_chat_stream(
    state: State<'_, DesktopState>,
    payload: Value,
    on_event: Channel<Value>,
) -> Result<(), String> {
    let pack = state.require_pack()?;
    let ssrf = state.ai_ssrf_policy();
    let (request_id, messages, ctx, _provider) = prepare_chat_run(&state, &payload).await?;

    let (ev_tx, mut ev_rx) = mpsc::channel::<ChatStreamEvent>(64);
    let mode = ctx.mode;
    let pack_for_task = Arc::clone(&pack);
    let run_handle = tokio::spawn(async move {
        match mode {
            AgentMode::Single => run_single(messages, pack_for_task, ctx, ssrf, ev_tx).await,
            AgentMode::Multi => run_multi(messages, pack_for_task, ctx, ssrf, ev_tx).await,
        }
    });

    while let Some(ev) = ev_rx.recv().await {
        let val = stamp_event(&ev, &request_id);
        if on_event.send(val).is_err() {
            state.cancel_chat(&request_id);
            break;
        }
    }

    let _ = run_handle.await;
    state.finish_chat(&request_id);
    Ok(())
}

/// Fallback buffered chat command for environments without Tauri 2 `Channel`.
#[tauri::command]
pub async fn p2f_chat_stream_invoke(
    state: State<'_, DesktopState>,
    payload: Value,
) -> Result<Vec<Value>, String> {
    let pack = state.require_pack()?;
    let ssrf = state.ai_ssrf_policy();
    let (request_id, messages, ctx, _provider) = prepare_chat_run(&state, &payload).await?;

    let (ev_tx, mut ev_rx) = mpsc::channel::<ChatStreamEvent>(128);
    let mode = ctx.mode;
    let pack_for_task = Arc::clone(&pack);
    let run_handle = tokio::spawn(async move {
        match mode {
            AgentMode::Single => run_single(messages, pack_for_task, ctx, ssrf, ev_tx).await,
            AgentMode::Multi => run_multi(messages, pack_for_task, ctx, ssrf, ev_tx).await,
        }
    });

    let mut events = Vec::new();
    while let Some(ev) = ev_rx.recv().await {
        events.push(stamp_event(&ev, &request_id));
    }
    let _ = run_handle.await;
    state.finish_chat(&request_id);
    Ok(events)
}

#[tauri::command]
pub fn p2f_cancel_chat(state: State<'_, DesktopState>, request_id: String) -> Result<(), String> {
    state.cancel_chat(request_id.trim());
    Ok(())
}

#[tauri::command]
pub async fn p2f_analyze_vision(
    state: State<'_, DesktopState>,
    payload: Value,
) -> Result<Value, String> {
    let pack = state.require_pack()?;
    let lang = parse_lang(payload.get("lang").and_then(Value::as_str));
    let prov_obj = payload.get("provider");
    let settings_val = payload.get("settings");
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

    let provider_id = prov_obj
        .and_then(|p| p.get("id"))
        .and_then(Value::as_str)
        .or_else(|| {
            settings_val
                .and_then(|s| s.get("provider_id"))
                .and_then(Value::as_str)
        });
    let base_url = payload
        .get("baseUrl")
        .or_else(|| payload.get("base_url"))
        .and_then(Value::as_str)
        .or(vision_base)
        .or_else(|| {
            prov_obj
                .and_then(|p| p.get("base_url").or_else(|| p.get("baseUrl")))
                .and_then(Value::as_str)
        });
    let protocol = payload
        .get("protocol")
        .and_then(Value::as_str)
        .and_then(|s| parse_protocol(Some(s)))
        .or(vision_proto)
        .or_else(|| {
            prov_obj
                .and_then(|p| p.get("protocol"))
                .and_then(Value::as_str)
                .and_then(|s| parse_protocol(Some(s)))
        });
    let explicit_key = payload
        .get("visionApiKey")
        .or_else(|| payload.get("vision_api_key"))
        .or_else(|| payload.get("apiKey"))
        .or_else(|| payload.get("api_key"))
        .and_then(Value::as_str);
    let model = payload
        .get("model")
        .and_then(Value::as_str)
        .or(vision_model)
        .or_else(|| {
            prov_obj
                .and_then(|p| p.get("default_model").or_else(|| p.get("model")))
                .and_then(Value::as_str)
        });

    let api_key = resolve_effective_api_key(&state, explicit_key, provider_id, true).await?;
    let provider = state.resolve_provider(protocol, base_url, Some(&api_key), model, None);
    let ssrf = state.ai_ssrf_policy();

    let target_url = format!(
        "{}/{}",
        normalize_api_base(&provider.base_url),
        endpoint_path_for(provider.protocol)
    );
    validate_url(&target_url, &ssrf).map_err(|e| e.to_string())?;

    let mut image_urls: Vec<String> = payload
        .get("image_urls")
        .or_else(|| payload.get("imageUrls"))
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();

    if image_urls.is_empty() {
        if let Some(images) = payload.get("images").and_then(Value::as_array) {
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

    let prompt = payload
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
        max_tokens: payload
            .get("max_tokens")
            .or_else(|| payload.get("maxTokens"))
            .and_then(Value::as_u64)
            .map(|n| n as u32),
        temperature: payload.get("temperature").and_then(Value::as_f64),
    };

    let timeout_secs = settings.request_timeout_sec.clamp(5, 300);
    let result = parse_vision_images(
        &req,
        &provider,
        lang,
        &pack,
        &ssrf,
        Duration::from_secs(timeout_secs),
    )
    .await
    .map_err(|e| e.to_string())?;
    serde_json::to_value(result).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn p2f_fetch_models(
    state: State<'_, DesktopState>,
    payload: Value,
) -> Result<Vec<String>, String> {
    let prov_obj = payload.get("provider");
    let provider_id = payload
        .get("providerId")
        .or_else(|| payload.get("provider_id"))
        .and_then(Value::as_str)
        .or_else(|| prov_obj.and_then(|p| p.get("id")).and_then(Value::as_str));
    let base_url = payload
        .get("baseUrl")
        .or_else(|| payload.get("base_url"))
        .or_else(|| {
            prov_obj.and_then(|p| p.get("base_url").or_else(|| p.get("baseUrl")))
        })
        .and_then(Value::as_str);
    let protocol = payload
        .get("protocol")
        .or_else(|| prov_obj.and_then(|p| p.get("protocol")))
        .and_then(Value::as_str)
        .and_then(|s| parse_protocol(Some(s)));
    let explicit_key = payload
        .get("apiKey")
        .or_else(|| payload.get("api_key"))
        .and_then(Value::as_str);

    let api_key = resolve_effective_api_key(&state, explicit_key, provider_id, false).await?;
    let provider = state.resolve_provider(protocol, base_url, Some(&api_key), None, None);
    let ssrf = state.ai_ssrf_policy();

    let models_url = format!("{}/models", normalize_api_base(&provider.base_url));
    validate_url(&models_url, &ssrf).map_err(|e| e.to_string())?;

    list_models(&provider, &ssrf)
        .await
        .map_err(|e| e.to_string())
}
