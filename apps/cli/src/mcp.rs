//! Clean JSON-RPC 2.0 stdio MCP server exposing all 28 `p2f-ai` tools and lang-aware resources.
//!
//! Strict invariant: stdout carries ONLY newline-delimited JSON-RPC 2.0 frames.
//! All logs and diagnostics must go exclusively to stderr.

use std::collections::BTreeMap;
use std::io::{self, BufRead, Write};

use p2f_adapters::user_store::UserStore;
use p2f_ai::tools::{dispatch_tool, tool_definitions_for_lang};
use p2f_ai::types::{AgentRunContext, LlmProtocol, ProviderConfig};
use p2f_core::catalog::query::list_metadata;
use p2f_core::datapack::DataPack;
use p2f_core::model::Lang;
use serde_json::{json, Value};

use crate::commands::GlobalCtx;

const DEFAULT_PROTOCOL_VERSION: &str = "2024-11-05";
const RESOURCE_STATS_URI: &str = "p2f://stats";
const RESOURCE_CUSTOM_LOGIC_URI: &str = "p2f://custom-logic";

pub fn run_mcp_stdio(ctx: &GlobalCtx, lang_override: Option<Lang>) -> Result<(), String> {
    let lang = lang_override.unwrap_or(ctx.lang);
    let pack = ctx.open_pack()?;
    let user_tags = ctx.load_user_tags_if_present();

    let mut run_ctx = AgentRunContext::new(ProviderConfig {
        protocol: LlmProtocol::OpenAiChat,
        base_url: String::new(),
        api_key: String::new(),
        model: String::new(),
        fast_model: String::new(),
        extra_headers: BTreeMap::new(),
    });
    run_ctx.lang = lang;
    run_ctx.user_tags = user_tags;
    run_ctx.custom_logic = load_custom_logic_text(ctx, &pack, lang);

    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut out = io::BufWriter::new(stdout.lock());

    for line_res in stdin.lock().lines() {
        let line = line_res.map_err(|e| format!("failed to read stdin: {e}"))?;
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }

        let req: Value = match serde_json::from_str(trimmed) {
            Ok(v) => v,
            Err(err) => {
                let frame = json!({
                    "jsonrpc": "2.0",
                    "id": Value::Null,
                    "error": {
                        "code": -32700,
                        "message": format!("Parse error: {err}")
                    }
                });
                write_frame(&mut out, &frame)?;
                continue;
            }
        };

        let id = req.get("id").cloned();
        let method = req.get("method").and_then(Value::as_str).unwrap_or("");
        let params = req.get("params").cloned().unwrap_or_else(|| json!({}));

        // Notifications have no `id` (or explicit notification methods); emit no response.
        if id.is_none() || method == "notifications/initialized" || method.starts_with("notifications/") {
            continue;
        }
        let req_id = id.unwrap_or(Value::Null);

        let response = match handle_request(method, &params, ctx, &pack, &run_ctx) {
            Ok(result) => json!({
                "jsonrpc": "2.0",
                "id": req_id,
                "result": result,
            }),
            Err((code, message)) => json!({
                "jsonrpc": "2.0",
                "id": req_id,
                "error": {
                    "code": code,
                    "message": message,
                }
            }),
        };

        write_frame(&mut out, &response)?;
    }

    Ok(())
}

fn write_frame(out: &mut impl Write, frame: &Value) -> Result<(), String> {
    let encoded = serde_json::to_string(frame)
        .map_err(|e| format!("failed to serialize MCP frame: {e}"))?;
    out.write_all(encoded.as_bytes())
        .and_then(|_| out.write_all(b"\n"))
        .and_then(|_| out.flush())
        .map_err(|e| format!("failed to write MCP frame to stdout: {e}"))
}

fn load_custom_logic_text(ctx: &GlobalCtx, pack: &DataPack, lang: Lang) -> String {
    let db_path = ctx.user_db_path();
    if db_path.is_file() {
        if let Ok(store) = UserStore::open(&db_path) {
            if let Ok(Some(text)) = store.get_custom_logic(lang.as_str()) {
                if !text.trim().is_empty() {
                    return text;
                }
            }
        }
    }
    pack.get_doc(lang, "default_custom_logic")
        .ok()
        .flatten()
        .unwrap_or_default()
}

fn handle_request(
    method: &str,
    params: &Value,
    ctx: &GlobalCtx,
    pack: &DataPack,
    run_ctx: &AgentRunContext,
) -> Result<Value, (i64, String)> {
    match method {
        "initialize" => {
            let client_version = params
                .get("protocolVersion")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .unwrap_or(DEFAULT_PROTOCOL_VERSION);
            Ok(json!({
                "protocolVersion": client_version,
                "capabilities": {
                    "tools": { "listChanged": false },
                    "resources": { "subscribe": false, "listChanged": false }
                },
                "serverInfo": {
                    "name": "p2f",
                    "version": env!("CARGO_PKG_VERSION"),
                },
                "instructions": "PoE2 Foundry offline read-only database, calculator, and passive tree MCP server. All 28 tools run locally against the compiled DataPack; edit_planner_tree is strictly in-memory (readOnlyHint: false)."
            }))
        }
        "ping" => Ok(json!({})),
        "tools/list" => {
            let tools: Vec<Value> = tool_definitions_for_lang(run_ctx.lang)
                .into_iter()
                .map(|spec| {
                    json!({
                        "name": spec.name,
                        "description": spec.description,
                        "inputSchema": spec.parameters,
                        "annotations": {
                            "readOnlyHint": spec.read_only
                        }
                    })
                })
                .collect();
            Ok(json!({ "tools": tools }))
        }
        "tools/call" => {
            let name = params
                .get("name")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| (-32602, "tools/call requires a non-empty 'name'".to_string()))?;
            let args = params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));

            match dispatch_tool(name, &args, pack, run_ctx) {
                Ok(outcome) => {
                    let text = serde_json::to_string_pretty(&outcome.result)
                        .unwrap_or_else(|_| outcome.result.to_string());
                    Ok(json!({
                        "content": [{
                            "type": "text",
                            "text": text,
                        }],
                        "isError": false,
                    }))
                }
                Err(err) => Ok(json!({
                    "content": [{
                        "type": "text",
                        "text": format!("error: {err}"),
                    }],
                    "isError": true,
                })),
            }
        }
        "resources/list" => Ok(json!({
            "resources": [
                {
                    "uri": RESOURCE_STATS_URI,
                    "name": "DataPack Stats",
                    "description": "Compiled PoE2 DataPack metadata, version, available languages, and entity counts.",
                    "mimeType": "application/json"
                },
                {
                    "uri": RESOURCE_CUSTOM_LOGIC_URI,
                    "name": "Custom Logic Guide",
                    "description": "Language-aware PoE2 reasoning guide (user override from user.db if present, otherwise DataPack default_custom_logic).",
                    "mimeType": "text/markdown"
                }
            ]
        })),
        "resources/read" => {
            let uri = params
                .get("uri")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| (-32602, "resources/read requires a non-empty 'uri'".to_string()))?;

            match uri {
                RESOURCE_STATS_URI => {
                    let langs: Vec<&'static str> = [Lang::Zh, Lang::En, Lang::Tw]
                        .into_iter()
                        .filter(|l| pack.has_lang(*l))
                        .map(Lang::as_str)
                        .collect();
                    let metadata = list_metadata(pack, run_ctx.lang, &run_ctx.user_tags)
                        .map_err(|e| (-32603, format!("failed to read metadata: {e}")))?;
                    let stats = json!({
                        "pack_dir": pack.pack_dir().display().to_string(),
                        "data_version": pack.data_version(),
                        "schema_version": pack.schema_version(),
                        "lang": run_ctx.lang.as_str(),
                        "langs": langs,
                        "counts": metadata.get("counts").cloned().unwrap_or_else(|| json!({})),
                        "metadata": metadata,
                    });
                    let text = serde_json::to_string_pretty(&stats)
                        .map_err(|e| (-32603, e.to_string()))?;
                    Ok(json!({
                        "contents": [{
                            "uri": RESOURCE_STATS_URI,
                            "mimeType": "application/json",
                            "text": text,
                        }]
                    }))
                }
                RESOURCE_CUSTOM_LOGIC_URI => {
                    let text = load_custom_logic_text(ctx, pack, run_ctx.lang);
                    Ok(json!({
                        "contents": [{
                            "uri": RESOURCE_CUSTOM_LOGIC_URI,
                            "mimeType": "text/markdown",
                            "text": text,
                        }]
                    }))
                }
                other => Err((-32002, format!("resource not found: {other}"))),
            }
        }
        other => Err((-32601, format!("method not found: {other}"))),
    }
}
