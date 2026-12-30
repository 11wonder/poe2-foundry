//! Integration tests for the `p2f` CLI binary and stdio MCP server.

use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::thread;
use std::time::{SystemTime, UNIX_EPOCH};

use p2f_adapters::backup::read_bundle_verified;
use serde_json::{json, Value};

fn bin_path() -> &'static str {
    env!("CARGO_BIN_EXE_p2f")
}

fn repo_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
}

fn pack_dir() -> PathBuf {
    repo_root().join("dist").join("packs").join("1.0.1")
}

fn ritualist_path() -> PathBuf {
    repo_root().join("examples").join("ritualist-94.txt")
}

fn unique_temp_dir(label: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("system clock")
        .as_nanos();
    let dir = std::env::temp_dir().join(format!(
        "p2f_cli_test_{label}_{}_{nanos}",
        std::process::id()
    ));
    fs::create_dir_all(&dir).expect("create temp dir");
    dir
}

fn run_p2f(args: &[&str]) -> (std::process::Output, Value) {
    let out = Command::new(bin_path())
        .args(args)
        .output()
        .expect("spawn p2f binary");
    let stdout = String::from_utf8_lossy(&out.stdout);
    let parsed: Value = serde_json::from_str(&stdout).unwrap_or_else(|e| {
        panic!(
            "stdout is not valid JSON ({e}).\nstatus: {:?}\nstdout:\n{stdout}\nstderr:\n{}",
            out.status,
            String::from_utf8_lossy(&out.stderr)
        )
    });
    (out, parsed)
}

#[test]
fn offline_commands_against_datapack_1_0_1() {
    let tmp = unique_temp_dir("offline");
    let pack = pack_dir();
    let data_dir = tmp.join("data");
    let data_s = data_dir.to_string_lossy().into_owned();
    let pack_s = pack.to_string_lossy().into_owned();

    // 1. pack status
    let (out, val) = run_p2f(&[
        "--data-dir",
        &data_s,
        "--pack-dir",
        &pack_s,
        "pack",
        "status",
    ]);
    assert!(out.status.success(), "pack status failed: {val}");
    assert_eq!(val["data_version"], "1.0.1");
    assert!(val["langs"].as_array().unwrap().len() >= 3);

    // 2. pack verify
    let (out, val) = run_p2f(&[
        "--data-dir",
        &data_s,
        "--pack-dir",
        &pack_s,
        "pack",
        "verify",
    ]);
    assert!(out.status.success(), "pack verify failed: {val}");
    assert_eq!(val["ok"], true);
    assert_eq!(val["integrity_checks"]["core.sqlite"], "ok");
    assert_eq!(val["integrity_checks"]["lang-zh.sqlite"], "ok");

    // 3. query mods --q 生命 --limit 5
    let (out, val) = run_p2f(&[
        "--data-dir",
        &data_s,
        "--pack-dir",
        &pack_s,
        "--lang",
        "zh",
        "query",
        "mods",
        "--q",
        "生命",
        "--limit",
        "5",
    ]);
    assert!(out.status.success(), "query mods failed: {val}");
    assert!(val["matched_raw_rows"].as_u64().unwrap_or(0) > 0);
    let items = val["items"].as_array().expect("items array");
    assert!(!items.is_empty());
    assert!(items.len() <= 5);

    // 4. timeless inspect (known seed 17814 in socket 38615, jewel 7 -> breakU16 19668)
    let (out, val) = run_p2f(&[
        "--data-dir",
        &data_s,
        "--pack-dir",
        &pack_s,
        "timeless",
        "inspect",
        "--jewel",
        "7",
        "--seed",
        "17814",
        "--socket",
        "38615",
    ]);
    assert!(out.status.success(), "timeless inspect failed: {val}");
    assert_eq!(val["breakU16"], 19668);
    assert!(val["notables"].as_array().unwrap().len() > 0);

    // 5. tree path (Warrior -> Giant's Blood = 16 points)
    let (out, val) = run_p2f(&[
        "--data-dir",
        &data_s,
        "--pack-dir",
        &pack_s,
        "tree",
        "path",
        "--class",
        "Warrior",
        "--targets",
        "Giant's Blood",
    ]);
    assert!(out.status.success(), "tree path failed: {val}");
    assert_eq!(val["total_points_required"], 16);

    // 6. pob inspect @examples/ritualist-94.txt
    let at_rit = format!("@{}", ritualist_path().to_string_lossy());
    let (out, val) = run_p2f(&["pob", "inspect", &at_rit]);
    assert!(out.status.success(), "pob inspect failed: {val}");
    assert!(val["level"].as_u64().unwrap_or(0) >= 90);
    assert!(!val["items"].as_array().unwrap().is_empty());

    // 7. pob diagnose @examples/ritualist-94.txt
    let (out, val) = run_p2f(&["--lang", "zh", "pob", "diagnose", &at_rit]);
    assert!(out.status.success(), "pob diagnose failed: {val}");
    assert!(!val["checks"].as_array().unwrap().is_empty());
    assert!(val["summary"].is_object());

    // 8. --out <file> writes JSON cleanly without polluting stdout
    let out_file = tmp.join("mods.json");
    let out_file_s = out_file.to_string_lossy().into_owned();
    let raw_out = Command::new(bin_path())
        .args([
            "--data-dir",
            &data_s,
            "--pack-dir",
            &pack_s,
            "--out",
            &out_file_s,
            "query",
            "keywords",
            "--q",
            "暴击",
            "--limit",
            "3",
        ])
        .output()
        .expect("run --out");
    assert!(raw_out.status.success());
    assert!(raw_out.stdout.is_empty(), "expected empty stdout with --out");
    let file_json: Value =
        serde_json::from_str(&fs::read_to_string(&out_file).expect("read --out file"))
            .expect("valid JSON in --out file");
    assert!(file_json.is_object());

    // 9. Stdin '-' expansion for pob edit op
    let mut child = Command::new(bin_path())
        .args([
            "--data-dir",
            &data_s,
            "--pack-dir",
            &pack_s,
            "pob",
            "edit",
            "--in",
            &at_rit,
            "--op",
            "-",
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn pob edit");
    child
        .stdin
        .as_mut()
        .unwrap()
        .write_all(br#"{"kind":"level","level":95}"#)
        .expect("write op stdin");
    let edit_out = child.wait_with_output().expect("wait pob edit");
    assert!(edit_out.status.success());
    let edit_val: Value = serde_json::from_slice(&edit_out.stdout).expect("edit JSON");
    assert_eq!(edit_val["changed"], true);
    assert_eq!(edit_val["state"]["level"], 95);

    let _ = fs::remove_dir_all(&tmp);
}

#[test]
fn remote_server_mode_sends_bearer_token_and_passes_json_through() {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind mock HTTP server");
    let addr = listener.local_addr().expect("mock addr");

    let server_thread = thread::spawn(move || {
        let (mut stream, _) = listener.accept().expect("accept client");
        let mut req_bytes = Vec::new();
        let mut buf = [0u8; 4096];
        loop {
            let n = stream.read(&mut buf).expect("read request");
            if n == 0 {
                break;
            }
            req_bytes.extend_from_slice(&buf[..n]);
            let text = String::from_utf8_lossy(&req_bytes);
            if let Some((head, rest)) = text.split_once("\r\n\r\n") {
                let content_len = head
                    .lines()
                    .find_map(|l| {
                        let low = l.to_ascii_lowercase();
                        low.strip_prefix("content-length:")
                            .and_then(|v| v.trim().parse::<usize>().ok())
                    })
                    .unwrap_or(0);
                if rest.len() >= content_len {
                    break;
                }
            }
        }
        let req = String::from_utf8_lossy(&req_bytes).into_owned();

        let body = json!({
            "mocked": true,
            "items": [{"text": "remote-mod-hit"}],
        })
        .to_string();
        let resp = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            body.len(),
            body
        );
        stream.write_all(resp.as_bytes()).expect("write response");
        req
    });

    let server_url = format!("http://{addr}");
    let (out, val) = run_p2f(&[
        "--server",
        &server_url,
        "--token",
        "test-token-123",
        "--lang",
        "en",
        "query",
        "mods",
        "--q",
        "life",
        "--limit",
        "5",
    ]);
    let captured_req = server_thread.join().expect("join mock server");
    assert!(out.status.success(), "remote query failed: {val}");
    assert_eq!(val["mocked"], true);
    assert_eq!(val["items"][0]["text"], "remote-mod-hit");

    let first_line = captured_req.lines().next().unwrap_or("");
    assert!(
        first_line.starts_with("POST /api/v1/search/mods?"),
        "unexpected request line: {first_line}"
    );
    assert!(first_line.contains("lang=en"), "missing lang query param: {first_line}");

    let req_lower = captured_req.to_ascii_lowercase();
    assert!(
        req_lower.contains("authorization: bearer test-token-123"),
        "missing Authorization bearer header in:\n{captured_req}"
    );
    let body_part = captured_req
        .split_once("\r\n\r\n")
        .map(|(_, b)| b)
        .unwrap_or("");
    let body_json: Value = serde_json::from_str(body_part).unwrap_or_else(|e| {
        panic!("mock server received invalid JSON body ({e}): {body_part:?}")
    });
    assert_eq!(body_json["lang"], "en");
    assert_eq!(body_json["q"], "life");
    assert_eq!(body_json["limit"], 5);
    assert_eq!(body_json["keywords"], json!(["life"]));
}

#[test]
fn mcp_stdio_roundtrip_exposes_28_tools_and_resources() {
    let tmp = unique_temp_dir("mcp");
    let data_dir = tmp.join("data");
    let pack = pack_dir();

    let mut child = Command::new(bin_path())
        .args([
            "--data-dir",
            &data_dir.to_string_lossy(),
            "--pack-dir",
            &pack.to_string_lossy(),
            "mcp",
            "--lang",
            "zh",
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn p2f mcp");

    let mut stdin = child.stdin.take().expect("mcp stdin");
    let mut reader = BufReader::new(child.stdout.take().expect("mcp stdout"));

    let mut send = |msg: Value| {
        let line = format!("{}\n", serde_json::to_string(&msg).unwrap());
        stdin.write_all(line.as_bytes()).expect("write mcp line");
        stdin.flush().expect("flush mcp stdin");
    };
    let mut recv = || -> Value {
        let mut line = String::new();
        let n = reader.read_line(&mut line).expect("read mcp line");
        assert!(n > 0, "unexpected EOF from p2f mcp stdout");
        serde_json::from_str(line.trim()).unwrap_or_else(|e| {
            panic!("MCP stdout frame is not valid JSON-RPC ({e}): {line:?}")
        })
    };

    // 1. initialize
    send(json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": "2024-11-05",
            "capabilities": {},
            "clientInfo": { "name": "test", "version": "0.1" }
        }
    }));
    let init = recv();
    assert_eq!(init["id"], 1);
    assert_eq!(init["result"]["serverInfo"]["name"], "p2f");
    assert_eq!(init["result"]["protocolVersion"], "2024-11-05");

    // 2. notifications/initialized (must produce NO response frame)
    send(json!({
        "jsonrpc": "2.0",
        "method": "notifications/initialized"
    }));

    // 3. ping (proves notification emitted nothing)
    send(json!({ "jsonrpc": "2.0", "id": 2, "method": "ping" }));
    let ping = recv();
    assert_eq!(ping["id"], 2);
    assert_eq!(ping["result"], json!({}));

    // 4. tools/list -> exactly 28 tools, edit_planner_tree readOnlyHint: false, others true
    send(json!({ "jsonrpc": "2.0", "id": 3, "method": "tools/list" }));
    let tools_resp = recv();
    assert_eq!(tools_resp["id"], 3);
    let tools = tools_resp["result"]["tools"]
        .as_array()
        .expect("tools array");
    assert_eq!(tools.len(), 28, "expected exactly 28 MCP tools");

    let mut saw_edit_planner = false;
    for t in tools {
        let name = t["name"].as_str().unwrap();
        let ro = t["annotations"]["readOnlyHint"]
            .as_bool()
            .expect("annotations.readOnlyHint bool");
        if name == "edit_planner_tree" {
            assert!(!ro, "edit_planner_tree must have readOnlyHint: false");
            saw_edit_planner = true;
        } else {
            assert!(ro, "tool '{name}' must have readOnlyHint: true");
        }
    }
    assert!(saw_edit_planner, "edit_planner_tree missing from tools/list");

    // 5. tools/call search_mods
    send(json!({
        "jsonrpc": "2.0",
        "id": 4,
        "method": "tools/call",
        "params": {
            "name": "search_mods",
            "arguments": { "keywords": ["生命"], "limit": 3 }
        }
    }));
    let call_resp = recv();
    assert_eq!(call_resp["id"], 4);
    assert_eq!(call_resp["result"]["isError"], false);
    let text = call_resp["result"]["content"][0]["text"]
        .as_str()
        .expect("tool content text");
    let mod_payload: Value = serde_json::from_str(text).expect("tool JSON result");
    assert!(mod_payload["matched_raw_rows"].as_u64().unwrap_or(0) > 0);

    // 6. resources/read p2f://stats
    send(json!({
        "jsonrpc": "2.0",
        "id": 5,
        "method": "resources/read",
        "params": { "uri": "p2f://stats" }
    }));
    let stats_resp = recv();
    assert_eq!(stats_resp["id"], 5);
    let stats_text = stats_resp["result"]["contents"][0]["text"]
        .as_str()
        .expect("stats text");
    let stats_json: Value = serde_json::from_str(stats_text).expect("stats JSON");
    assert_eq!(stats_json["data_version"], "1.0.1");
    assert_eq!(stats_json["lang"], "zh");

    // 7. resources/read p2f://custom-logic
    send(json!({
        "jsonrpc": "2.0",
        "id": 6,
        "method": "resources/read",
        "params": { "uri": "p2f://custom-logic" }
    }));
    let logic_resp = recv();
    assert_eq!(logic_resp["id"], 6);
    let logic_text = logic_resp["result"]["contents"][0]["text"]
        .as_str()
        .expect("custom logic text");
    assert!(!logic_text.trim().is_empty(), "custom-logic resource should not be empty");

    drop(stdin);
    let exit = child.wait().expect("wait mcp exit");
    assert!(exit.success(), "mcp server exited with {exit}");

    let _ = fs::remove_dir_all(&tmp);
}

#[test]
fn import_legacy_creates_verified_p2f_zip() {
    let tmp = unique_temp_dir("legacy");
    let userdata = tmp.join("userdata");
    fs::create_dir_all(&userdata).expect("create userdata");

    fs::write(
        userdata.join("custom_logic.md"),
        "# Legacy Custom Logic\nTest rule.",
    )
    .expect("write custom_logic.md");
    fs::write(
        userdata.join("unique_tags.json"),
        r#"{"tabula-rasa":["leveling","starter"]}"#,
    )
    .expect("write unique_tags.json");
    fs::write(
        userdata.join("runtime_settings.json"),
        r#"{"lang":"zh","api_key":"should-be-stripped","context_window":32000}"#,
    )
    .expect("write runtime_settings.json");

    let out_zip = tmp.join("migrated.p2f.zip");
    let (out, val) = run_p2f(&[
        "import-legacy",
        "--userdata",
        &userdata.to_string_lossy(),
        "--out",
        &out_zip.to_string_lossy(),
    ]);
    assert!(out.status.success(), "import-legacy failed: {val}");
    assert!(out_zip.is_file(), "output zip missing");
    assert_eq!(val["unique_tags_imported"], 1);
    assert_eq!(val["settings_imported"], true);

    let verified = read_bundle_verified(&out_zip).expect("verify generated .p2f.zip");
    assert_eq!(verified.manifest.format, "poe2-foundry-bundle");
    assert_eq!(verified.manifest.schema_version, 1);
    assert!(verified.custom_logic.contains_key("zh"));
    assert_eq!(
        verified.unique_tags.get("tabula-rasa"),
        Some(&vec!["leveling".to_string(), "starter".to_string()])
    );
    let settings = verified.settings.expect("settings present");
    assert!(!settings.contains_key("api_key"));

    // Round-trip via `p2f backup import --dry-run`, `backup import`, and `backup export --out`.
    let data_dir = tmp.join("data");
    let data_s = data_dir.to_string_lossy().into_owned();
    let zip_s = out_zip.to_string_lossy().into_owned();
    let (out, preview) = run_p2f(&[
        "--data-dir",
        &data_s,
        "backup",
        "import",
        &zip_s,
        "--dry-run",
    ]);
    assert!(out.status.success(), "backup import --dry-run failed: {preview}");
    assert_eq!(preview["manifest"]["format"], "poe2-foundry-bundle");

    let (out, report) = run_p2f(&[
        "--data-dir",
        &data_s,
        "backup",
        "import",
        &zip_s,
        "--conflict",
        "overwrite",
    ]);
    assert!(out.status.success(), "backup import failed: {report}");
    assert_eq!(report["unique_tags_updated"], 1);
    assert_eq!(report["custom_logic_imported"], 1);

    let reexport_zip = tmp.join("reexport.p2f.zip");
    let reexport_s = reexport_zip.to_string_lossy().into_owned();
    let (out, exp_val) = run_p2f(&[
        "--data-dir",
        &data_s,
        "backup",
        "export",
        "--out",
        &reexport_s,
    ]);
    assert!(out.status.success(), "backup export failed: {exp_val}");
    assert_eq!(exp_val["ok"], true);
    assert!(reexport_zip.is_file());
    let re_verified = read_bundle_verified(&reexport_zip).expect("verify re-exported zip");
    assert_eq!(re_verified.manifest.format, "poe2-foundry-bundle");
    assert!(re_verified.custom_logic.contains_key("zh"));

    let _ = fs::remove_dir_all(&tmp);
}
