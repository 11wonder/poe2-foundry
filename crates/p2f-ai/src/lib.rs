//! Stateless AI orchestration for PoE2 Foundry.
//!
//! Receives an explicit run context per request (language, limits, custom logic,
//! provider configuration, attached builds, live tree, cancellation token).

pub mod context;
pub mod orchestrator;
pub mod protocols;
pub mod ssrf;
pub mod tools;
pub mod types;
pub mod vision;

pub use p2f_core;

pub use context::{
    build_expert_prompt, build_synthesizer_prompt, build_system_prompt, clip_tool_result,
    context_budget, estimate_messages_tokens, estimate_tokens, prepare_messages,
    shrink_messages_to_budget, trim_messages_to_context,
};
pub use orchestrator::{expert_label, expert_tools, local_route_query, run_multi, run_single};
pub use protocols::{call_llm, call_llm_streaming, list_models, LlmResponse};
pub use ssrf::{build_http_client, is_blocked_ip, normalize_api_base, validate_url, SsrfPolicy};
pub use tools::{
    dispatch_tool, dispatch_tool_with_draft, summarize_tool_result, tool_definitions,
    tool_definitions_for_lang, tools_for_anthropic, tools_for_openai, tools_for_responses,
};
pub use types::{
    AgentMode, AgentRunContext, AiError, AttachedBuild, CancelToken, ChatContentPart, ChatMessage,
    ChatStreamEvent, LlmProtocol, ProviderConfig, RouteDecision, RuntimeSettings, SkillRef,
    ToolCallRef, ToolOutcome, ToolSpec, SIWC_SENTINEL,
};
pub use vision::{
    build_anthropic_messages, build_openai_chat, build_openai_responses, extract_text,
    parse_vision_images, validate_vision_request, VisionRequest, MAX_IMAGE_BYTES,
    MAX_TOTAL_IMAGE_BYTES, MAX_VISION_IMAGES,
};
