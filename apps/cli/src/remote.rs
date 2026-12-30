//! Remote `p2f-server` HTTP client for `--server` mode.

use std::time::Duration;

use p2f_core::model::Lang;
use reqwest::header::{AUTHORIZATION, HeaderMap, HeaderValue};
use serde_json::{json, Value};

use crate::io_util::split_keywords;

/// Query a remote `p2f-server` instance.
///
/// - `metadata` calls `GET {server}/api/v1/config?lang={lang}`.
/// - All catalog kinds call `POST {server}/api/v1/search/{kind}` with a JSON body
///   containing `lang`, `keywords`, `q`/`query`, `limit`, and `category` (matching `p2f-server`).
pub async fn remote_search(
    server_url: &str,
    token: Option<&str>,
    kind: &str,
    lang: Lang,
    q: Option<&str>,
    limit: Option<usize>,
    cat: Option<&str>,
) -> Result<Value, String> {
    let base = server_url.trim().trim_end_matches('/');
    if base.is_empty() {
        return Err("server URL must not be empty".to_string());
    }
    if !(base.starts_with("http://") || base.starts_with("https://")) {
        return Err(format!(
            "unsupported server URL scheme (expected http:// or https://): '{base}'"
        ));
    }

    let mut headers = HeaderMap::new();
    if let Some(tok) = token.map(str::trim).filter(|s| !s.is_empty()) {
        let value = HeaderValue::from_str(&format!("Bearer {tok}"))
            .map_err(|e| format!("invalid API token header value: {e}"))?;
        headers.insert(AUTHORIZATION, value);
    }

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .default_headers(headers)
        .build()
        .map_err(|e| format!("failed to build HTTP client: {e}"))?;

    let (endpoint, resp) = if kind == "metadata" {
        let endpoint = format!("{base}/api/v1/config");
        let resp = client
            .get(&endpoint)
            .query(&[("lang", lang.as_str())])
            .send()
            .await
            .map_err(|e| format!("remote request to '{endpoint}' failed: {e}"))?;
        (endpoint, resp)
    } else {
        let endpoint = format!("{base}/api/v1/search/{kind}");
        let mut body = serde_json::Map::new();
        body.insert("lang".to_string(), json!(lang.as_str()));
        if let Some(text) = q.map(str::trim).filter(|s| !s.is_empty()) {
            body.insert("q".to_string(), json!(text));
            body.insert("query".to_string(), json!(text));
            body.insert("keywords".to_string(), json!(split_keywords(text)));
        }
        if let Some(lim) = limit {
            body.insert("limit".to_string(), json!(lim));
        }
        if let Some(c) = cat.map(str::trim).filter(|s| !s.is_empty()) {
            body.insert("category".to_string(), json!(c));
        }

        let resp = client
            .post(&endpoint)
            .query(&[("lang", lang.as_str())])
            .json(&Value::Object(body))
            .send()
            .await
            .map_err(|e| format!("remote request to '{endpoint}' failed: {e}"))?;
        (endpoint, resp)
    };

    let status = resp.status();
    let body = resp
        .text()
        .await
        .map_err(|e| format!("failed to read response body from '{endpoint}': {e}"))?;

    if !status.is_success() {
        return Err(format!("remote server returned HTTP {status}: {body}"));
    }

    serde_json::from_str::<Value>(&body)
        .map_err(|e| format!("remote server returned invalid JSON: {e}"))
}
