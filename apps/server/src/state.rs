//! Shared immutable/stateless server state.
//!
//! Zero user disk writes occur anywhere in `AppState`. In-memory maps hold only
//! cooperative `CancelToken` handles for active SSE streams and a bounded read-only
//! cache for public build fetches (`pobb.in` / WeGame).

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;

use axum::body::Bytes;
use p2f_adapters::{FetchCache, SsrfPolicy as AdapterSsrfPolicy};
use p2f_ai::{CancelToken, LlmProtocol, ProviderConfig, SsrfPolicy as AiSsrfPolicy};
use p2f_core::datapack::DataPack;

use crate::config::{OperatorLlmConfig, ServerConfig};
use crate::error::{AppError, AppResult};

/// Shared cloneable Axum state handle.
#[derive(Clone)]
pub struct AppState {
    pub pack: Arc<DataPack>,
    pub media_dir: Option<PathBuf>,
    pub web_dir: Option<PathBuf>,
    pub api_token: Option<Arc<str>>,
    pub allowed_llm_hosts: Option<Vec<String>>,
    pub operator_llm: Option<Arc<OperatorLlmConfig>>,
    pub fetch_cache: Arc<FetchCache>,
    pub active_chats: Arc<Mutex<HashMap<String, CancelToken>>>,
    pub json_bytes_cache: Arc<RwLock<HashMap<String, Bytes>>>,
}

impl AppState {
    pub fn from_config(config: &ServerConfig) -> AppResult<Self> {
        let pack = DataPack::open(&config.pack_dir).map_err(|e| {
            AppError::Internal(format!(
                "failed to open DataPack at {}: {e}",
                config.pack_dir.display()
            ))
        })?;
        Ok(Self::new(pack, config))
    }

    pub fn new(pack: DataPack, config: &ServerConfig) -> Self {
        let media_dir = config.media_dir.clone().or_else(|| {
            let bundled = config.pack_dir.join("media");
            if bundled.is_dir() {
                Some(bundled)
            } else {
                None
            }
        });
        Self {
            pack: Arc::new(pack),
            media_dir,
            web_dir: config.web_dir.clone(),
            api_token: config.api_token.as_deref().map(Arc::from),
            allowed_llm_hosts: config.allowed_llm_hosts.clone(),
            operator_llm: config.operator_llm.clone().map(Arc::new),
            fetch_cache: Arc::new(FetchCache::new(128, Duration::from_secs(300))),
            active_chats: Arc::new(Mutex::new(HashMap::new())),
            json_bytes_cache: Arc::new(RwLock::new(HashMap::new())),
        }
    }

    /// Lazily compute and cache pre-serialized JSON response bytes (zero-copy `Bytes::clone()` on hit).
    /// Errors from `init` are never cached, and no lock is held across `init()`.
    pub fn get_or_cache_json_bytes<F>(&self, key: &str, init: F) -> AppResult<Bytes>
    where
        F: FnOnce() -> AppResult<Vec<u8>>,
    {
        if let Ok(guard) = self.json_bytes_cache.read() {
            if let Some(cached) = guard.get(key) {
                return Ok(cached.clone());
            }
        }
        let bytes = Bytes::from(init()?);
        if let Ok(mut guard) = self.json_bytes_cache.write() {
            let entry = guard
                .entry(key.to_string())
                .or_insert_with(|| bytes.clone());
            return Ok(entry.clone());
        }
        Ok(bytes)
    }

    /// Same as `get_or_cache_json_bytes`, running cold-miss serialization on Tokio's blocking pool.
    pub async fn get_or_cache_json_bytes_blocking<F>(
        &self,
        key: String,
        init: F,
    ) -> AppResult<Bytes>
    where
        F: FnOnce() -> AppResult<Vec<u8>> + Send + 'static,
    {
        if let Ok(guard) = self.json_bytes_cache.read() {
            if let Some(cached) = guard.get(&key) {
                return Ok(cached.clone());
            }
        }
        let raw = tokio::task::spawn_blocking(init)
            .await
            .map_err(|e| AppError::Internal(format!("json cache task failed: {e}")))??;
        let bytes = Bytes::from(raw);
        if let Ok(mut guard) = self.json_bytes_cache.write() {
            let entry = guard.entry(key).or_insert_with(|| bytes.clone());
            return Ok(entry.clone());
        }
        Ok(bytes)
    }

    /// Strict outbound SSRF policy for AI/LLM requests (loopback & private IPs always blocked).
    pub fn ai_ssrf_policy(&self) -> AiSsrfPolicy {
        AiSsrfPolicy {
            allow_loopback: false,
            allowed_hosts: self.allowed_llm_hosts.clone(),
        }
    }

    /// Strict outbound SSRF policy for public build fetchers (`pobb.in`, `wegame.com.cn`).
    pub fn adapter_ssrf_policy(&self) -> AdapterSsrfPolicy {
        AdapterSsrfPolicy {
            allow_loopback: false,
            https_only: true,
            ..AdapterSsrfPolicy::default()
        }
    }

    /// Resolve outbound LLM credentials using BYOK values first, falling back to
    /// optional operator env vars (`OPENAI_API_KEY` / `OPENAI_BASE_URL` / `OPENAI_MODEL`).
    /// Never logs or persists any API key.
    pub fn resolve_provider(
        &self,
        protocol: Option<LlmProtocol>,
        base_url: Option<&str>,
        api_key: Option<&str>,
        model: Option<&str>,
        fast_model: Option<&str>,
    ) -> AppResult<ProviderConfig> {
        let op = self.operator_llm.as_deref();

        let resolved_base = base_url
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or_else(|| op.map(|o| o.base_url.as_str()))
            .unwrap_or("https://api.openai.com/v1")
            .to_string();

        let resolved_key = api_key
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or_else(|| op.map(|o| o.api_key.as_str()))
            .unwrap_or("")
            .to_string();

        let resolved_model = model
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or_else(|| op.map(|o| o.model.as_str()).filter(|s| !s.is_empty()))
            .unwrap_or("")
            .to_string();

        let resolved_protocol = protocol
            .or_else(|| op.map(|o| o.protocol))
            .unwrap_or(LlmProtocol::OpenAiChat);

        Ok(ProviderConfig {
            protocol: resolved_protocol,
            base_url: resolved_base,
            api_key: resolved_key,
            model: resolved_model,
            fast_model: fast_model.unwrap_or("").trim().to_string(),
            extra_headers: Default::default(),
        })
    }

    pub fn register_chat(&self, request_id: &str) -> CancelToken {
        let token = CancelToken::new();
        if !request_id.trim().is_empty() {
            if let Ok(mut map) = self.active_chats.lock() {
                if let Some(prev) = map.insert(request_id.to_string(), token.clone()) {
                    prev.cancel();
                }
            }
        }
        token
    }

    pub fn cancel_chat(&self, request_id: &str) -> bool {
        if let Ok(mut map) = self.active_chats.lock() {
            if let Some(tok) = map.remove(request_id) {
                tok.cancel();
                return true;
            }
        }
        false
    }

    pub fn finish_chat(&self, request_id: &str) {
        if !request_id.trim().is_empty() {
            if let Ok(mut map) = self.active_chats.lock() {
                map.remove(request_id);
            }
        }
    }
}
