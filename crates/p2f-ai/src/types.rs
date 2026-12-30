//! Shared domain types for `p2f-ai`.

use std::collections::BTreeMap;
use std::collections::HashMap;
use std::fmt;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use p2f_core::model::{Lang, TreePlan};
use p2f_core::tree::planner::PlannerEditOutcome;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// Sentinel API key signaling ChatGPT Sign-In (SIWC) OAuth Responses flow.
pub const SIWC_SENTINEL: &str = "__chatgpt_oauth__";

/// Error type returned by `p2f-ai` operations.
#[derive(Debug, thiserror::Error)]
pub enum AiError {
    #[error("invalid input: {0}")]
    InvalidInput(String),
    #[error("blocked outbound URL: {0}")]
    SsrfBlocked(String),
    #[error("provider HTTP {status}: {body}")]
    Http { status: u16, body: String },
    #[error("network error: {0}")]
    Network(String),
    #[error("timeout after {0}s")]
    Timeout(u64),
    #[error("protocol error: {0}")]
    Protocol(String),
    #[error("cancelled")]
    Cancelled,
    #[error("datapack/core error: {0}")]
    Core(#[from] p2f_core::CoreError),
    #[error("serialization error: {0}")]
    Serde(#[from] serde_json::Error),
}

/// Supported outbound LLM wire protocols.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
pub enum LlmProtocol {
    #[default]
    #[serde(alias = "openai", alias = "openai_chat")]
    OpenAiChat,
    #[serde(alias = "responses", alias = "openai_responses")]
    OpenAiResponses,
    #[serde(alias = "anthropic", alias = "anthropic_messages")]
    AnthropicMessages,
}

impl LlmProtocol {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::OpenAiChat => "openai-chat",
            Self::OpenAiResponses => "openai-responses",
            Self::AnthropicMessages => "anthropic-messages",
        }
    }
}

/// Orchestration execution mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum AgentMode {
    #[default]
    Single,
    Multi,
}

/// Runtime settings matching upstream `runtime_settings.json` (19 fields).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(default)]
pub struct RuntimeSettings {
    pub lang: Lang,
    pub context_window: usize,
    pub max_output_tokens: u32,
    pub request_timeout_sec: u64,
    pub temperature: f64,
    pub require_tool_first: bool,
    pub single_max_steps: usize,
    pub expert_max_steps: usize,
    pub limit_mods: usize,
    pub limit_uniques: usize,
    pub limit_bases: usize,
    pub limit_skills: usize,
    pub limit_passives: usize,
    pub limit_anoints: usize,
    pub limit_keywords: usize,
    pub limit_mech_uniques: usize,
    pub limit_mech_mods: usize,
    pub limit_mech_skills: usize,
    pub limit_rank_top_n: usize,
}

impl Default for RuntimeSettings {
    fn default() -> Self {
        Self {
            lang: Lang::Zh,
            context_window: 64_000,
            max_output_tokens: 0,
            request_timeout_sec: 120,
            temperature: 0.0,
            require_tool_first: true,
            single_max_steps: 12,
            expert_max_steps: 6,
            limit_mods: 80,
            limit_uniques: 40,
            limit_bases: 35,
            limit_skills: 30,
            limit_passives: 30,
            limit_anoints: 30,
            limit_keywords: 15,
            limit_mech_uniques: 35,
            limit_mech_mods: 40,
            limit_mech_skills: 40,
            limit_rank_top_n: 20,
        }
    }
}

impl RuntimeSettings {
    /// Reset all runtime settings back to upstream defaults.
    pub fn reset(&mut self) {
        *self = Self::default();
    }
}

/// Outbound LLM provider configuration.
///
/// Implements a custom `Debug` that redacts `api_key` and sensitive header values.
#[derive(Clone, Serialize, Deserialize, TS)]
pub struct ProviderConfig {
    #[serde(default)]
    pub protocol: LlmProtocol,
    pub base_url: String,
    #[serde(default)]
    pub api_key: String,
    pub model: String,
    #[serde(default)]
    pub fast_model: String,
    #[serde(default)]
    pub extra_headers: BTreeMap<String, String>,
}

impl fmt::Debug for ProviderConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let redacted_key = if self.api_key.is_empty() {
            ""
        } else {
            "<redacted>"
        };
        let redacted_headers: BTreeMap<&str, &str> = self
            .extra_headers
            .keys()
            .map(|k| (k.as_str(), "<redacted>"))
            .collect();
        f.debug_struct("ProviderConfig")
            .field("protocol", &self.protocol)
            .field("base_url", &self.base_url)
            .field("api_key", &redacted_key)
            .field("model", &self.model)
            .field("fast_model", &self.fast_model)
            .field("extra_headers", &redacted_headers)
            .finish()
    }
}

/// Cooperative cancellation handle shared across orchestrator tasks.
#[derive(Clone, Debug, Default)]
pub struct CancelToken {
    flag: Arc<AtomicBool>,
}

impl CancelToken {
    pub fn new() -> Self {
        Self {
            flag: Arc::new(AtomicBool::new(false)),
        }
    }

    pub fn cancel(&self) {
        self.flag.store(true, Ordering::SeqCst);
    }

    pub fn is_cancelled(&self) -> bool {
        self.flag.load(Ordering::SeqCst)
    }
}

/// Attached build dossier injected into the system prompt.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AttachedBuild {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub name: String,
    pub snapshot: serde_json::Value,
    #[serde(default)]
    pub affinity_lines_by_jewel: Option<HashMap<String, Vec<String>>>,
}

/// One tool call issued by an assistant turn.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct ToolCallRef {
    pub id: String,
    pub name: String,
    pub arguments: String,
}

/// A single content part in a multimodal chat message.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ChatContentPart {
    Text { text: String },
    ImageUrl { url: String },
}

/// Canonical chat message passed through context budgeting and protocol adapters.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChatMessage {
    pub role: String,
    #[serde(default)]
    pub content: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub parts: Vec<ChatContentPart>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tool_calls: Vec<ToolCallRef>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_call_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
}

impl ChatMessage {
    pub fn system(content: impl Into<String>) -> Self {
        Self {
            role: "system".to_string(),
            content: content.into(),
            parts: Vec::new(),
            tool_calls: Vec::new(),
            tool_call_id: None,
            name: None,
        }
    }

    pub fn user(content: impl Into<String>) -> Self {
        Self {
            role: "user".to_string(),
            content: content.into(),
            parts: Vec::new(),
            tool_calls: Vec::new(),
            tool_call_id: None,
            name: None,
        }
    }

    pub fn user_with_images(text: impl Into<String>, image_urls: Vec<String>) -> Self {
        let text = text.into();
        let mut parts = vec![ChatContentPart::Text { text: text.clone() }];
        for url in image_urls {
            parts.push(ChatContentPart::ImageUrl { url });
        }
        Self {
            role: "user".to_string(),
            content: text,
            parts,
            tool_calls: Vec::new(),
            tool_call_id: None,
            name: None,
        }
    }

    pub fn assistant(content: impl Into<String>, tool_calls: Vec<ToolCallRef>) -> Self {
        Self {
            role: "assistant".to_string(),
            content: content.into(),
            parts: Vec::new(),
            tool_calls,
            tool_call_id: None,
            name: None,
        }
    }

    pub fn tool(
        tool_call_id: impl Into<String>,
        name: impl Into<String>,
        content: impl Into<String>,
    ) -> Self {
        Self {
            role: "tool".to_string(),
            content: content.into(),
            parts: Vec::new(),
            tool_calls: Vec::new(),
            tool_call_id: Some(tool_call_id.into()),
            name: Some(name.into()),
        }
    }

    /// Plain text view of the message (joining any text parts when multimodal).
    pub fn text_content(&self) -> String {
        if !self.parts.is_empty() {
            let joined = self
                .parts
                .iter()
                .filter_map(|p| match p {
                    ChatContentPart::Text { text } => Some(text.as_str()),
                    ChatContentPart::ImageUrl { .. } => None,
                })
                .collect::<Vec<_>>()
                .join("\n");
            if !joined.is_empty() {
                return joined;
            }
        }
        self.content.clone()
    }

    /// Return any embedded image data URLs.
    pub fn image_urls(&self) -> Vec<&str> {
        self.parts
            .iter()
            .filter_map(|p| match p {
                ChatContentPart::ImageUrl { url } => Some(url.as_str()),
                ChatContentPart::Text { .. } => None,
            })
            .collect()
    }

    /// Count of embedded image parts.
    pub fn image_count(&self) -> usize {
        self.parts
            .iter()
            .filter(|p| matches!(p, ChatContentPart::ImageUrl { .. }))
            .count()
    }
}

/// Stateless per-request context passed to tool dispatch, prompt builders, and orchestrators.
#[derive(Debug, Clone)]
pub struct AgentRunContext {
    pub lang: Lang,
    pub settings: RuntimeSettings,
    pub provider: ProviderConfig,
    pub mode: AgentMode,
    pub concise: bool,
    pub custom_logic: String,
    pub attached_builds: Vec<AttachedBuild>,
    pub live_tree: Option<TreePlan>,
    pub user_tags: HashMap<String, Vec<String>>,
    pub cancel_token: CancelToken,
}

impl AgentRunContext {
    pub fn new(provider: ProviderConfig) -> Self {
        Self {
            lang: Lang::Zh,
            settings: RuntimeSettings::default(),
            provider,
            mode: AgentMode::Single,
            concise: true,
            custom_logic: String::new(),
            attached_builds: Vec::new(),
            live_tree: None,
            user_tags: HashMap::new(),
            cancel_token: CancelToken::new(),
        }
    }
}

/// Tool schema definition exposed by the 28-tool registry.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
pub struct ToolSpec {
    pub name: String,
    pub description: String,
    #[ts(type = "unknown")]
    pub parameters: serde_json::Value,
    pub read_only: bool,
}

/// Compact skill reference harvested from tool outputs for UI Atlas linking.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct SkillRef {
    pub slug: String,
    pub name: String,
    #[serde(default)]
    pub category: String,
}

/// Result returned by `dispatch_tool`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToolOutcome {
    pub result: serde_json::Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tree_proposal: Option<PlannerEditOutcome>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub skill_refs: Vec<SkillRef>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub passive_path: Option<serde_json::Value>,
}

/// Deterministic query routing decision produced by `local_route_query`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct RouteDecision {
    pub route: String,
    pub experts: Vec<String>,
    pub reason: String,
}

/// Typed streaming event emitted by `run_single` and `run_multi`.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ChatStreamEvent {
    Status {
        message: String,
    },
    Route {
        decision: RouteDecision,
    },
    ToolCall {
        #[serde(skip_serializing_if = "Option::is_none")]
        specialist: Option<String>,
        call_id: String,
        name: String,
        #[ts(type = "unknown")]
        args: serde_json::Value,
    },
    ToolResult {
        #[serde(skip_serializing_if = "Option::is_none")]
        specialist: Option<String>,
        call_id: String,
        name: String,
        #[ts(type = "unknown")]
        summary: serde_json::Value,
    },
    SpecialistStart {
        expert: String,
        label: String,
    },
    SpecialistDone {
        expert: String,
        label: String,
        tool_count: usize,
        summary: String,
    },
    Token {
        delta: String,
    },
    TreeProposal {
        #[ts(type = "unknown")]
        proposal: serde_json::Value,
    },
    Done {
        reply: String,
        tool_count: usize,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        skill_refs: Vec<SkillRef>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(type = "unknown | null")]
        passive_path: Option<serde_json::Value>,
    },
    Error {
        message: String,
    },
    Cancelled,
}
