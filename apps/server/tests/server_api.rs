//! End-to-end integration tests for `p2f-server`.
//!
//! Spawns the real Axum router on an ephemeral loopback port and verifies:
//! - health & config
//! - catalog/search (including 1–2 char CJK `生命`)
//! - passive/path & planner/edit-preview
//! - timeless/inspect & timeless/trade-url
//! - build/parse-decorate (`examples/ritualist-94.txt`)
//! - pob/editor/inspect & pob/editor/edit
//! - optional Bearer auth (`401` missing/wrong, `200` valid, `/api/v1/health` public)
//! - SSRF rejection on `/api/v1/providers/models` and `/api/v1/chat/stream`
//! - concurrent multi-request statelessness smoke test

use std::net::SocketAddr;
use std::path::PathBuf;
use std::time::Duration;

use p2f_adapters::p2f_core::datapack::DataPack;
use p2f_server::{build_router, AppState, ServerConfig};
use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

fn repo_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("..")
}

fn test_config(api_token: Option<&str>, allowed_llm_hosts: Option<Vec<String>>) -> ServerConfig {
    ServerConfig {
        host: "127.0.0.1".to_string(),
        port: 0,
        pack_dir: repo_root().join("dist").join("packs").join("1.0.1"),
        media_dir: None,
        web_dir: None,
        api_token: api_token.map(str::to_string),
        allowed_llm_hosts,
        operator_llm: None,
    }
}

async fn spawn_server(
    api_token: Option<&str>,
    allowed_llm_hosts: Option<Vec<String>>,
) -> (SocketAddr, tokio::task::JoinHandle<()>) {
    let cfg = test_config(api_token, allowed_llm_hosts);
    let pack = DataPack::open(&cfg.pack_dir).expect("open compiled datapack 1.0.1");
    let state = AppState::new(pack, &cfg);
    let app = build_router(state);

    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind ephemeral port");
    let addr = listener.local_addr().expect("local_addr");
    let handle = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    (addr, handle)
}

/// Minimal raw HTTP/1.1 client over `tokio::net::TcpStream` (zero extra dev-dependencies).
async fn http_request(
    addr: SocketAddr,
    method: &str,
    path: &str,
    headers: &[(&str, &str)],
    body: Option<&str>,
) -> (u16, String) {
    let mut stream = tokio::net::TcpStream::connect(addr)
        .await
        .expect("connect to test server");

    let payload = body.unwrap_or("");
    let mut req = format!(
        "{method} {path} HTTP/1.1\r\nHost: {addr}\r\nConnection: close\r\n"
    );
    if body.is_some() {
        req.push_str("Content-Type: application/json\r\n");
        req.push_str(&format!("Content-Length: {}\r\n", payload.len()));
    }
    for (k, v) in headers {
        req.push_str(&format!("{k}: {v}\r\n"));
    }
    req.push_str("\r\n");
    stream.write_all(req.as_bytes()).await.expect("write headers");
    if !payload.is_empty() {
        stream.write_all(payload.as_bytes()).await.expect("write body");
    }

    let mut raw = Vec::new();
    tokio::time::timeout(Duration::from_secs(30), stream.read_to_end(&mut raw))
        .await
        .expect("read timeout")
        .expect("read response");

    let text = String::from_utf8_lossy(&raw).into_owned();
    let (head, resp_body) = text.split_once("\r\n\r\n").unwrap_or((&text, ""));
    let status_line = head.lines().next().unwrap_or("");
    let status: u16 = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse().ok())
        .unwrap_or(0);

    // Handle chunked transfer encoding if Axum emits it.
    let is_chunked = head
        .lines()
        .any(|l| l.to_ascii_lowercase().starts_with("transfer-encoding:") && l.to_ascii_lowercase().contains("chunked"));
    let decoded_body = if is_chunked {
        decode_chunked(resp_body)
    } else {
        resp_body.to_string()
    };

    (status, decoded_body)
}

fn decode_chunked(input: &str) -> String {
    let mut out = String::new();
    let mut rest = input;
    loop {
        let Some((len_line, after_len)) = rest.split_once("\r\n") else {
            break;
        };
        let len_hex = len_line.split(';').next().unwrap_or("").trim();
        let Ok(len) = usize::from_str_radix(len_hex, 16) else {
            break;
        };
        if len == 0 {
            break;
        }
        if after_len.len() < len {
            out.push_str(after_len);
            break;
        }
        out.push_str(&after_len[..len]);
        rest = after_len[len..].strip_prefix("\r\n").unwrap_or(&after_len[len..]);
    }
    out
}

async fn get_json(addr: SocketAddr, path: &str, headers: &[(&str, &str)]) -> (u16, Value) {
    let (status, body) = http_request(addr, "GET", path, headers, None).await;
    let val = serde_json::from_str(&body)
        .unwrap_or_else(|e| panic!("invalid JSON for GET {path} (status {status}): {e}\n{body}"));
    (status, val)
}

async fn post_json(
    addr: SocketAddr,
    path: &str,
    payload: &Value,
    headers: &[(&str, &str)],
) -> (u16, Value) {
    let raw = serde_json::to_string(payload).unwrap();
    let (status, body) = http_request(addr, "POST", path, headers, Some(&raw)).await;
    let val = serde_json::from_str(&body)
        .unwrap_or_else(|e| panic!("invalid JSON for POST {path} (status {status}): {e}\n{body}"));
    (status, val)
}

#[tokio::test]
async fn server_core_routes_end_to_end() {
    let (addr, handle) = spawn_server(None, None).await;

    // 1. Health
    let (status, health) = get_json(addr, "/api/v1/health", &[]).await;
    assert_eq!(status, 200);
    assert_eq!(health["status"], "ok");
    assert_eq!(health["data_version"], "1.0.1");
    assert_eq!(health["stateless"], true);

    // 2. Config
    let (status, cfg) = get_json(addr, "/api/v1/config?lang=zh", &[]).await;
    assert_eq!(status, 200);
    assert_eq!(cfg["data_version"], "1.0.1");
    assert_eq!(cfg["auth_required"], false);
    assert!(cfg["available_langs"].as_array().unwrap().len() >= 1);

    // 3. Catalog + Search (including 1-2 char CJK `生命`)
    let (status, uniques) = get_json(addr, "/api/v1/catalog/uniques?lang=zh&limit=5", &[]).await;
    assert_eq!(status, 200);
    assert!(!uniques["items"].as_array().unwrap().is_empty());

    let (status, mods) = post_json(
        addr,
        "/api/v1/search/mods?lang=zh",
        &json!({ "keywords": ["生命"], "limit": 10 }),
        &[],
    )
    .await;
    assert_eq!(status, 200);
    let mod_items = mods["items"].as_array().unwrap();
    assert!(!mod_items.is_empty(), "expected hits for 2-char CJK 生命");

    // 4. Hover keywords + slug map
    let (status, hover) = get_json(addr, "/api/v1/hover/keywords?lang=zh&q=护甲", &[]).await;
    assert_eq!(status, 200);
    assert!(hover.get("items").is_some());

    let (status, smap) = get_json(addr, "/api/v1/slug-map?kind=unique&lang=zh", &[]).await;
    assert_eq!(status, 200);
    assert!(smap["count"].as_u64().unwrap() > 0);

    // 5. Passive path
    let (status, path_res) = post_json(
        addr,
        "/api/v1/passive/path?lang=zh",
        &json!({
            "start": "Warrior",
            "targets": ["Giant's Blood"]
        }),
        &[],
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(path_res["total_points_required"], 16);

    // 6. Planner edit preview
    let (status, graph) = get_json(addr, "/api/v1/passive/graph?lang=zh", &[]).await;
    assert_eq!(status, 200);
    let warrior_start = graph["class_starts"]["Warrior"].as_str().unwrap().to_string();

    let (status, preview) = post_json(
        addr,
        "/api/v1/planner/edit-preview",
        &json!({
            "lang": "zh",
            "currentTree": {
                "name": "Warrior Test",
                "class_key": "Warrior",
                "class_start": warrior_start
            },
            "ops": [
                { "add_targets": ["Giant's Blood"] }
            ]
        }),
        &[],
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(preview["ok"], true);
    assert_eq!(preview["diff"]["points_after"], 16);

    // 7. Timeless inspect + trade URL
    let (status, tm_meta) = get_json(addr, "/api/v1/timeless/meta?lang=zh", &[]).await;
    assert_eq!(status, 200);
    assert_eq!(tm_meta["sockets"].as_array().unwrap().len(), 60);

    let (status, inspect) = post_json(
        addr,
        "/api/v1/timeless/inspect",
        &json!({
            "jewelType": 7,
            "seed": 17814,
            "socketId": 38615,
            "override1": "AbyssJewelHistoricOverrideNotable_T_T_1",
            "override2": "AbyssJewelHistoricOverrideNotable_T_T_2",
            "lang": "en"
        }),
        &[],
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(inspect["breakU16"], 19668);

    let (status, trade) = post_json(
        addr,
        "/api/v1/timeless/trade-url",
        &json!({
            "jewelType": 7,
            "seeds": [17814],
            "server": "intl"
        }),
        &[],
    )
    .await;
    assert_eq!(status, 200);
    assert!(trade["url"].as_str().unwrap().starts_with("https://"));

    // 8. build/parse-decorate with examples/ritualist-94.txt
    let pob_code = std::fs::read_to_string(repo_root().join("examples").join("ritualist-94.txt"))
        .expect("read examples/ritualist-94.txt");
    let (status, decorated) = post_json(
        addr,
        "/api/v1/build/parse-decorate",
        &json!({
            "lang": "zh",
            "pobXml": pob_code
        }),
        &[],
    )
    .await;
    assert_eq!(status, 200);
    assert!(decorated["snapshot"]["items"].as_array().unwrap().len() > 0);
    assert!(decorated["checks"].as_array().is_some());

    // 9. pob/editor/inspect & pob/editor/edit
    let (status, ed_inspect) = post_json(
        addr,
        "/api/v1/pob/editor/inspect",
        &json!({
            "lang": "zh",
            "code": pob_code
        }),
        &[],
    )
    .await;
    assert_eq!(status, 200);
    let orig_level = ed_inspect["state"]["level"].as_u64().unwrap();
    assert_eq!(orig_level, 94);

    let (status, ed_edit) = post_json(
        addr,
        "/api/v1/pob/editor/edit",
        &json!({
            "lang": "zh",
            "code": pob_code,
            "op": { "kind": "level", "level": 95 }
        }),
        &[],
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(ed_edit["changed"], true);
    assert_eq!(ed_edit["state"]["level"], 95);
    assert!(!ed_edit["new_code"].as_str().unwrap().is_empty());

    handle.abort();
}

#[tokio::test]
async fn bearer_auth_middleware_enforces_token_except_health() {
    let secret = "test-secret-token-12345";
    let (addr, handle) = spawn_server(Some(secret), None).await;

    // Health stays public even without Authorization header.
    let (status, health) = get_json(addr, "/api/v1/health", &[]).await;
    assert_eq!(status, 200);
    assert_eq!(health["status"], "ok");

    // Protected route rejects missing token.
    let (status, _) = get_json(addr, "/api/v1/config?lang=zh", &[]).await;
    assert_eq!(status, 401);

    // Protected route rejects wrong token.
    let (status, _) = get_json(
        addr,
        "/api/v1/config?lang=zh",
        &[("Authorization", "Bearer wrong-token")],
    )
    .await;
    assert_eq!(status, 401);

    // Protected route allows valid token.
    let auth_header = format!("Bearer {secret}");
    let (status, cfg) = get_json(
        addr,
        "/api/v1/config?lang=zh",
        &[("Authorization", &auth_header)],
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(cfg["auth_required"], true);

    handle.abort();
}

#[tokio::test]
async fn ssrf_rejection_on_models_and_chat_stream() {
    let (addr, handle) = spawn_server(None, None).await;

    let blocked_urls = [
        "http://127.0.0.1:9999",
        "https://169.254.169.254/latest/meta-data",
        "https://10.0.0.1",
    ];

    for bad in blocked_urls {
        let (status, body) = post_json(
            addr,
            "/api/v1/providers/models",
            &json!({
                "baseUrl": bad,
                "protocol": "openai-chat",
                "apiKey": "sk-never-sent"
            }),
            &[],
        )
        .await;
        assert_eq!(
            status, 403,
            "expected 403 SSRF block on /providers/models for {bad}, got {status}: {body}"
        );

        let (status, body) = post_json(
            addr,
            "/api/v1/chat/stream",
            &json!({
                "requestId": "ssrf-test",
                "lang": "zh",
                "mode": "single",
                "provider": {
                    "base_url": bad,
                    "protocol": "openai-chat",
                    "default_model": "gpt-4o"
                },
                "apiKey": "sk-never-sent",
                "messages": [{ "role": "user", "content": "hi" }]
            }),
            &[],
        )
        .await;
        assert_eq!(
            status, 403,
            "expected 403 SSRF block on /chat/stream for {bad}, got {status}: {body}"
        );
    }

    handle.abort();
}

#[tokio::test]
async fn concurrent_stateless_requests_succeed_cleanly() {
    let (addr, handle) = spawn_server(None, None).await;

    let mut set = tokio::task::JoinSet::new();
    for i in 0..8usize {
        set.spawn(async move {
            let lang = if i % 2 == 0 { "zh" } else { "en" };
            let (st1, _) = get_json(addr, &format!("/api/v1/health"), &[]).await;
            assert_eq!(st1, 200);
            let kw = if lang == "zh" { "生命" } else { "Life" };
            let (st2, res) = post_json(
                addr,
                &format!("/api/v1/search/mods?lang={lang}"),
                &json!({ "keywords": [kw], "limit": 5 }),
                &[],
            )
            .await;
            assert_eq!(st2, 200);
            assert!(!res["items"].as_array().unwrap().is_empty());
        });
    }
    while let Some(res) = set.join_next().await {
        res.expect("concurrent task panicked");
    }

    handle.abort();
}
