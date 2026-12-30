//! End-to-end mock local-TCP HTTP tests for protocols, SSRF guards, list_models,
//! streaming SSE tool calling, and single/multi orchestrators.

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use p2f_ai::{
    call_llm_streaming, list_models, run_multi, run_single, AgentRunContext, AiError, CancelToken,
    ChatMessage, ChatStreamEvent, LlmProtocol, ProviderConfig, RuntimeSettings, SsrfPolicy,
};
use p2f_core::datapack::DataPack;
use p2f_core::model::Lang;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::mpsc;

fn test_pack() -> Arc<DataPack> {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../dist/packs/1.0.1");
    Arc::new(DataPack::open(dir).expect("open datapack 1.0.1"))
}

fn provider_for(port: u16, protocol: LlmProtocol) -> ProviderConfig {
    ProviderConfig {
        protocol,
        base_url: format!("http://127.0.0.1:{port}/v1"),
        api_key: "sk-super-secret-do-not-log".into(),
        model: "mock-model".into(),
        fast_model: String::new(),
        extra_headers: BTreeMap::new(),
    }
}

async fn read_http_request(socket: &mut tokio::net::TcpStream) -> (String, String) {
    let mut buf = Vec::with_capacity(4096);
    let mut tmp = [0u8; 4096];
    let mut header_end = None;
    let mut content_len = 0usize;

    loop {
        let n = socket.read(&mut tmp).await.expect("read request");
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&tmp[..n]);
        if header_end.is_none() {
            if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                header_end = Some(pos + 4);
                let hdr = String::from_utf8_lossy(&buf[..pos]);
                for line in hdr.lines() {
                    if let Some((k, v)) = line.split_once(':') {
                        if k.trim().eq_ignore_ascii_case("content-length") {
                            content_len = v.trim().parse().unwrap_or(0);
                        }
                    }
                }
            }
        }
        if let Some(end) = header_end {
            if buf.len() >= end + content_len {
                break;
            }
        }
    }
    let end = header_end.unwrap_or(buf.len());
    let req_line = String::from_utf8_lossy(&buf[..end]).into_owned();
    let body = String::from_utf8_lossy(&buf[end..]).into_owned();
    (req_line, body)
}

async fn spawn_server<F, Fut>(handler: F) -> (u16, tokio::task::JoinHandle<()>)
where
    F: Fn(usize, String, String) -> Fut + Send + Sync + 'static,
    Fut: std::future::Future<Output = (&'static str, &'static str, String)> + Send + 'static,
{
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let port = listener.local_addr().unwrap().port();
    let counter = Arc::new(AtomicUsize::new(0));
    let handler = Arc::new(handler);

    let handle = tokio::spawn(async move {
        loop {
            let Ok((mut sock, _)) = listener.accept().await else {
                break;
            };
            let idx = counter.fetch_add(1, Ordering::SeqCst);
            let h = Arc::clone(&handler);
            tokio::spawn(async move {
                let (req_hdr, req_body) = read_http_request(&mut sock).await;
                let (status, ctype, resp_body) = h(idx, req_hdr, req_body).await;
                let resp = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: {ctype}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{resp_body}",
                    resp_body.len()
                );
                let _ = sock.write_all(resp.as_bytes()).await;
                let _ = sock.shutdown().await;
            });
        }
    });
    (port, handle)
}

#[test]
fn provider_debug_redacts_api_key() {
    let mut cfg = provider_for(8080, LlmProtocol::OpenAiChat);
    cfg.extra_headers
        .insert("X-Custom-Secret".into(), "top-secret-header".into());
    let dbg = format!("{cfg:?}");
    assert!(!dbg.contains("sk-super-secret-do-not-log"));
    assert!(!dbg.contains("top-secret-header"));
    assert!(dbg.contains("<redacted>"));
}

#[tokio::test]
async fn strict_ssrf_blocks_loopback_http_requests() {
    let (port, handle) = spawn_server(|_, _, _| async {
        ("200 OK", "application/json", r#"{"data":[]}"#.to_string())
    })
    .await;

    let provider = provider_for(port, LlmProtocol::OpenAiChat);
    let err = list_models(&provider, &SsrfPolicy::strict())
        .await
        .expect_err("must block loopback");
    assert!(matches!(err, AiError::SsrfBlocked(_)));

    handle.abort();
}

#[tokio::test]
async fn list_models_works_for_openai_and_anthropic() {
    let (port, handle) = spawn_server(|_, hdr, _| async move {
        if hdr.to_ascii_lowercase().contains("x-api-key:") {
            (
                "200 OK",
                "application/json",
                r#"{"data":[{"id":"claude-sonnet-4"},{"id":"claude-haiku-4"}]}"#.to_string(),
            )
        } else {
            (
                "200 OK",
                "application/json",
                r#"{"data":[{"id":"gpt-5"},{"id":"gpt-4o-mini"}]}"#.to_string(),
            )
        }
    })
    .await;

    let ssrf = SsrfPolicy::allow_loopback_for_tests();
    let oai = list_models(&provider_for(port, LlmProtocol::OpenAiChat), &ssrf)
        .await
        .expect("openai models");
    assert_eq!(oai, vec!["gpt-4o-mini", "gpt-5"]);

    let anth = list_models(&provider_for(port, LlmProtocol::AnthropicMessages), &ssrf)
        .await
        .expect("anthropic models");
    assert_eq!(anth, vec!["claude-haiku-4", "claude-sonnet-4"]);

    handle.abort();
}

#[tokio::test]
async fn openai_chat_sse_streams_tokens_and_retries_without_temperature() {
    let (port, handle) = spawn_server(|idx, _, body| async move {
        if idx == 0 {
            assert!(body.contains("temperature"));
            assert!(body.contains("max_tokens"));
            (
                "400 Bad Request",
                "application/json",
                r#"{"error":{"message":"temperature is not supported; use max_completion_tokens"}}"#
                    .to_string(),
            )
        } else {
            assert!(!body.contains("temperature"));
            assert!(body.contains("max_completion_tokens"));
            let sse = concat!(
                "data: {\"choices\":[{\"delta\":{\"content\":\"Hello \"}}]}\n\n",
                "data: {\"choices\":[{\"delta\":{\"content\":\"PoE2!\"}}]}\n\n",
                "data: [DONE]\n\n"
            );
            ("200 OK", "text/event-stream", sse.to_string())
        }
    })
    .await;

    let mut settings = RuntimeSettings::default();
    settings.max_output_tokens = 256;
    let mut tokens = Vec::new();
    let resp = call_llm_streaming(
        &provider_for(port, LlmProtocol::OpenAiChat),
        None,
        &[ChatMessage::user("hi")],
        None,
        "auto",
        &settings,
        &SsrfPolicy::allow_loopback_for_tests(),
        &CancelToken::new(),
        &mut |d| tokens.push(d.to_string()),
    )
    .await
    .expect("streaming response");

    assert_eq!(resp.content, "Hello PoE2!");
    assert_eq!(tokens, vec!["Hello ", "PoE2!"]);

    handle.abort();
}

#[tokio::test]
async fn openai_chat_auto_falls_back_to_responses_sse() {
    let (port, handle) = spawn_server(|_, hdr, _| async move {
        if hdr.starts_with("POST /v1/chat/completions") {
            (
                "400 Bad Request",
                "application/json",
                r#"{"error":{"message":"This model is only supported in v1/responses"}}"#.to_string(),
            )
        } else {
            assert!(hdr.starts_with("POST /v1/responses"));
            let sse = concat!(
                "event: response.output_text.delta\n",
                "data: {\"type\":\"response.output_text.delta\",\"delta\":\"From \"}\n\n",
                "event: response.output_text.delta\n",
                "data: {\"type\":\"response.output_text.delta\",\"delta\":\"Responses!\"}\n\n",
                "event: response.completed\n",
                "data: {\"type\":\"response.completed\",\"response\":{\"status\":\"completed\",\"output\":[]}}\n\n"
            );
            ("200 OK", "text/event-stream", sse.to_string())
        }
    })
    .await;

    let mut tokens = Vec::new();
    let resp = call_llm_streaming(
        &provider_for(port, LlmProtocol::OpenAiChat),
        None,
        &[ChatMessage::user("hi")],
        None,
        "auto",
        &RuntimeSettings::default(),
        &SsrfPolicy::allow_loopback_for_tests(),
        &CancelToken::new(),
        &mut |d| tokens.push(d.to_string()),
    )
    .await
    .expect("responses fallback");

    assert_eq!(resp.content, "From Responses!");
    assert_eq!(tokens, vec!["From ", "Responses!"]);

    handle.abort();
}

#[tokio::test]
async fn anthropic_sse_streams_text_and_tool_use() {
    let (port, handle) = spawn_server(|_, hdr, _| async move {
        assert!(hdr.starts_with("POST /v1/messages"));
        let sse = concat!(
            "event: content_block_delta\n",
            "data: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"Checking \"}}\n\n",
            "event: content_block_start\n",
            "data: {\"type\":\"content_block_start\",\"index\":1,\"content_block\":{\"type\":\"tool_use\",\"id\":\"toolu_1\",\"name\":\"search_keywords\",\"input\":{}}}\n\n",
            "event: content_block_delta\n",
            "data: {\"type\":\"content_block_delta\",\"index\":1,\"delta\":{\"type\":\"input_json_delta\",\"partial_json\":\"{\\\"query\\\":\\\"Exposure\\\"}\"}}\n\n",
            "event: message_delta\n",
            "data: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"tool_use\"}}\n\n"
        );
        ("200 OK", "text/event-stream", sse.to_string())
    })
    .await;

    let mut tokens = Vec::new();
    let resp = call_llm_streaming(
        &provider_for(port, LlmProtocol::AnthropicMessages),
        None,
        &[ChatMessage::user("what is exposure")],
        None,
        "auto",
        &RuntimeSettings::default(),
        &SsrfPolicy::allow_loopback_for_tests(),
        &CancelToken::new(),
        &mut |d| tokens.push(d.to_string()),
    )
    .await
    .expect("anthropic stream");

    assert_eq!(resp.content, "Checking ");
    assert_eq!(resp.tool_calls.len(), 1);
    assert_eq!(resp.tool_calls[0].name, "search_keywords");
    assert_eq!(resp.tool_calls[0].arguments, r#"{"query":"Exposure"}"#);

    handle.abort();
}

#[tokio::test]
async fn run_single_executes_tool_loop_against_datapack() {
    let (port, handle) = spawn_server(|idx, _, body| async move {
        if idx == 0 {
            // Stream a tool call to search_keywords("Exposure")
            let sse = concat!(
                "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"call_1\",\"function\":{\"name\":\"search_keywords\",\"arguments\":\"{\\\"query\\\":\\\"\"}}]}}]}\n\n",
                "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"function\":{\"arguments\":\"Exposure\\\"}\"}}]}}]}\n\n",
                "data: [DONE]\n\n"
            );
            ("200 OK", "text/event-stream", sse.to_string())
        } else {
            assert!(body.contains("Exposure"));
            let sse = concat!(
                "data: {\"choices\":[{\"delta\":{\"content\":\"Verified from pack!\"}}]}\n\n",
                "data: [DONE]\n\n"
            );
            ("200 OK", "text/event-stream", sse.to_string())
        }
    })
    .await;

    let mut ctx = AgentRunContext::new(provider_for(port, LlmProtocol::OpenAiChat));
    ctx.lang = Lang::En;
    let (tx, mut rx) = mpsc::channel(64);
    run_single(
        vec![ChatMessage::user("Explain Exposure")],
        test_pack(),
        ctx,
        SsrfPolicy::allow_loopback_for_tests(),
        tx,
    )
    .await;

    let mut saw_tool_call = false;
    let mut saw_tool_result = false;
    let mut final_reply = String::new();
    let mut final_tool_count = 0usize;
    while let Some(ev) = rx.recv().await {
        match ev {
            ChatStreamEvent::ToolCall { name, .. } if name == "search_keywords" => {
                saw_tool_call = true
            }
            ChatStreamEvent::ToolResult { name, .. } if name == "search_keywords" => {
                saw_tool_result = true
            }
            ChatStreamEvent::Done {
                reply, tool_count, ..
            } => {
                final_reply = reply;
                final_tool_count = tool_count;
            }
            ChatStreamEvent::Error { message } => panic!("unexpected error event: {message}"),
            _ => {}
        }
    }
    assert!(saw_tool_call);
    assert!(saw_tool_result);
    assert_eq!(final_tool_count, 1);
    assert_eq!(final_reply, "Verified from pack!");

    handle.abort();
}

#[tokio::test]
async fn run_multi_spawns_four_specialists_and_synthesizes() {
    let (port, handle) = spawn_server(|_, _, body| async move {
        if body.contains("Lead Architect") {
            let sse = concat!(
                "data: {\"choices\":[{\"delta\":{\"content\":\"Synthesized build advice!\"}}]}\n\n",
                "data: [DONE]\n\n"
            );
            ("200 OK", "text/event-stream", sse.to_string())
        } else {
            let sse = concat!(
                "data: {\"choices\":[{\"delta\":{\"content\":\"Specialist report fact.\"}}]}\n\n",
                "data: [DONE]\n\n"
            );
            ("200 OK", "text/event-stream", sse.to_string())
        }
    })
    .await;

    let mut ctx = AgentRunContext::new(provider_for(port, LlmProtocol::OpenAiChat));
    ctx.lang = Lang::En;
    ctx.settings.require_tool_first = false;
    let (tx, mut rx) = mpsc::channel(128);
    run_multi(
        vec![ChatMessage::user("Full Spark build guide")],
        test_pack(),
        ctx,
        SsrfPolicy::allow_loopback_for_tests(),
        tx,
    )
    .await;

    let mut started = 0usize;
    let mut finished = 0usize;
    let mut done_reply = String::new();
    while let Some(ev) = rx.recv().await {
        match ev {
            ChatStreamEvent::SpecialistStart { .. } => started += 1,
            ChatStreamEvent::SpecialistDone { .. } => finished += 1,
            ChatStreamEvent::Done { reply, .. } => done_reply = reply,
            ChatStreamEvent::Error { message } => panic!("unexpected error: {message}"),
            _ => {}
        }
    }
    assert_eq!(started, 4);
    assert_eq!(finished, 4);
    assert_eq!(done_reply, "Synthesized build advice!");

    handle.abort();
}

#[tokio::test]
async fn run_single_honors_cancel_token() {
    let ctx = AgentRunContext::new(provider_for(9, LlmProtocol::OpenAiChat));
    ctx.cancel_token.cancel();
    let (tx, mut rx) = mpsc::channel(8);
    run_single(
        vec![ChatMessage::user("hello")],
        test_pack(),
        ctx,
        SsrfPolicy::allow_loopback_for_tests(),
        tx,
    )
    .await;
    let ev = rx.recv().await.expect("event");
    assert!(matches!(ev, ChatStreamEvent::Cancelled));
}
