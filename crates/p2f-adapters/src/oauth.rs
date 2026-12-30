//! Desktop-only Sign in with ChatGPT (SIWC) OAuth2 + PKCE helpers.
//!
//! All tokens and dynamic client registration metadata are persisted exclusively
//! in `SecretsStore` (`oauth:chatgpt_siwc`). Plaintext `chatgpt_oauth.json` is never written.

use std::time::Duration;

use aes_gcm::aead::rand_core::RngCore;
use aes_gcm::aead::OsRng;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use reqwest::Url;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

use crate::error::{random_uuid_v4, unix_now_secs, AdapterError, Result};
use crate::secrets::{SecretsStore, OAUTH_STATE_KEY};

/// Provider sentinel value matching upstream `chatgpt_oauth.py`.
pub const SIWC_SENTINEL: &str = "__chatgpt_oauth__";

/// Dynamic client registration sentinel.
pub const DYNAMIC_CLIENT_ID: &str = "dynamic_agent_client";

/// Human-readable agent name hint during dynamic registration.
pub const AGENT_NAME_HINT: &str = "PoE2 Foundry";

/// Official OpenAI SIWC OAuth endpoints & scopes.
pub const AUTHORIZE_URL: &str = "https://auth.openai.com/api/accounts/authorize";
pub const TOKEN_URL: &str = "https://auth.openai.com/api/accounts/oauth/token";
pub const REVOKE_URL: &str = "https://auth.openai.com/api/accounts/oauth/revoke";
pub const OPENAI_API_BASE: &str = "https://api.openai.com/v1";
pub const RESPONSES_URL: &str = "https://api.openai.com/v1/responses";
pub const MODELS_URL: &str = "https://api.openai.com/v1/models";
pub const OAUTH_SCOPES: &str =
    "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";

/// Callback path served by the ephemeral loopback listener.
pub const CALLBACK_PATH: &str = "/auth/callback";

/// PKCE S256 verifier/challenge pair.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PkcePair {
    pub verifier: String,
    pub challenge: String,
}

/// Generate a cryptographically random PKCE S256 pair.
pub fn generate_pkce_pair() -> PkcePair {
    let verifier = generate_random_token(64);
    let challenge = compute_s256_challenge(&verifier);
    PkcePair {
        verifier,
        challenge,
    }
}

/// Compute RFC 7636 S256 `code_challenge` from an ASCII `code_verifier`.
pub fn compute_s256_challenge(verifier: &str) -> String {
    let digest = Sha256::digest(verifier.as_bytes());
    URL_SAFE_NO_PAD.encode(digest)
}

/// Generate a URL-safe base64 random token of `num_bytes` entropy.
pub fn generate_random_token(num_bytes: usize) -> String {
    let mut buf = vec![0u8; num_bytes];
    OsRng.fill_bytes(&mut buf);
    URL_SAFE_NO_PAD.encode(buf)
}

/// Minimal account metadata extracted from JWT claims for UI display only.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct OAuthAccountInfo {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub email: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sub: Option<String>,
}

/// OAuth session state persisted encrypted inside `SecretsStore`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct OAuthState {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client_id: Option<String>,
    #[serde(default)]
    pub ext_agent_host_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub access_token: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refresh_token: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id_token: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account: Option<OAuthAccountInfo>,
}

/// Non-secret OAuth status returned to callers/UI.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OAuthStatus {
    pub logged_in: bool,
    pub account: Option<OAuthAccountInfo>,
    pub client_id: Option<String>,
    pub expires_at: Option<u64>,
}

/// Prepared authorization URL and ephemeral PKCE state.
#[derive(Debug, Clone)]
pub struct AuthorizationRequest {
    pub auth_url: String,
    pub redirect_uri: String,
    pub state: String,
    pub nonce: String,
    pub pkce: PkcePair,
    pub client_id: String,
    pub ext_agent_host_id: Option<String>,
}

/// Parsed loopback callback payload.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CallbackResult {
    pub code: String,
    pub state: String,
    pub issued_client_id: Option<String>,
}

/// Decode a JWT payload segment without signature verification (display metadata only).
pub fn decode_jwt_claims(token: &str) -> Option<Value> {
    let mut parts = token.split('.');
    let _header = parts.next()?;
    let payload = parts.next()?;
    let _sig = parts.next()?;
    let raw = URL_SAFE_NO_PAD.decode(payload.trim_end_matches('=')).ok()?;
    let val: Value = serde_json::from_slice(&raw).ok()?;
    val.is_object().then_some(val)
}

/// Extract displayable account fields from an `id_token` (or fallback `access_token`).
pub fn extract_account_info(id_token: Option<&str>, access_token: Option<&str>) -> Option<OAuthAccountInfo> {
    let claims = id_token
        .and_then(decode_jwt_claims)
        .or_else(|| access_token.and_then(decode_jwt_claims))?;
    let info = OAuthAccountInfo {
        email: claims.get("email").and_then(Value::as_str).map(str::to_string),
        name: claims.get("name").and_then(Value::as_str).map(str::to_string),
        sub: claims.get("sub").and_then(Value::as_str).map(str::to_string),
    };
    (info.email.is_some() || info.name.is_some() || info.sub.is_some()).then_some(info)
}

/// Load OAuth state from `SecretsStore`.
pub fn load_oauth_state(store: &dyn SecretsStore) -> Result<OAuthState> {
    match store.get(OAUTH_STATE_KEY)? {
        Some(raw) => serde_json::from_str(&raw).map_err(AdapterError::Json),
        None => Ok(OAuthState::default()),
    }
}

/// Persist OAuth state into `SecretsStore`.
pub fn save_oauth_state(store: &dyn SecretsStore, state: &OAuthState) -> Result<()> {
    let encoded = serde_json::to_string(state)?;
    store.set(OAUTH_STATE_KEY, &encoded)
}

/// Return non-secret login status from `SecretsStore`.
pub fn get_oauth_status(store: &dyn SecretsStore) -> Result<OAuthStatus> {
    let state = load_oauth_state(store)?;
    let now = unix_now_secs();
    let has_refresh = state
        .refresh_token
        .as_deref()
        .is_some_and(|s| !s.trim().is_empty());
    let has_valid_access = state
        .access_token
        .as_deref()
        .is_some_and(|s| !s.trim().is_empty())
        && state.expires_at.unwrap_or(0) > now;
    Ok(OAuthStatus {
        logged_in: has_refresh || has_valid_access,
        account: state.account,
        client_id: state.client_id,
        expires_at: state.expires_at,
    })
}

/// Build an SIWC authorization request using dynamic client registration on first login.
pub fn build_authorization_request(
    redirect_uri: &str,
    store: &dyn SecretsStore,
) -> Result<AuthorizationRequest> {
    let mut oauth = load_oauth_state(store)?;
    if oauth.ext_agent_host_id.trim().is_empty() {
        oauth.ext_agent_host_id = format!("urn:uuid:{}", random_uuid_v4());
        save_oauth_state(store, &oauth)?;
    }

    let pkce = generate_pkce_pair();
    let state = generate_random_token(32);
    let nonce = generate_random_token(32);

    let saved_client_id = oauth
        .client_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let mut url = Url::parse(AUTHORIZE_URL)
        .map_err(|e| AdapterError::OAuth(format!("invalid authorize URL: {e}")))?;

    let (effective_client_id, host_id_opt) = {
        let mut qp = url.query_pairs_mut();
        qp.append_pair("response_type", "code")
            .append_pair("redirect_uri", redirect_uri)
            .append_pair("scope", OAUTH_SCOPES)
            .append_pair("resource", OPENAI_API_BASE)
            .append_pair("state", &state)
            .append_pair("nonce", &nonce)
            .append_pair("code_challenge_method", "S256")
            .append_pair("code_challenge", &pkce.challenge);

        if let Some(cid) = saved_client_id {
            qp.append_pair("client_id", &cid);
            (cid, None)
        } else {
            qp.append_pair("client_id", DYNAMIC_CLIENT_ID)
                .append_pair("ext_agent_host_id", &oauth.ext_agent_host_id)
                .append_pair("agent_name_hint", AGENT_NAME_HINT);
            (
                DYNAMIC_CLIENT_ID.to_string(),
                Some(oauth.ext_agent_host_id.clone()),
            )
        }
    };

    Ok(AuthorizationRequest {
        auth_url: url.to_string(),
        redirect_uri: redirect_uri.to_string(),
        state,
        nonce,
        pkce,
        client_id: effective_client_id,
        ext_agent_host_id: host_id_opt,
    })
}

/// Ephemeral loopback OAuth callback listener bound strictly to `127.0.0.1:0`.
pub struct CallbackListener {
    listener: TcpListener,
    redirect_uri: String,
}

impl CallbackListener {
    /// Bind an ephemeral port on `127.0.0.1`.
    pub async fn bind() -> Result<Self> {
        let listener = TcpListener::bind("127.0.0.1:0").await?;
        let port = listener.local_addr()?.port();
        Ok(Self {
            listener,
            redirect_uri: format!("http://127.0.0.1:{port}{CALLBACK_PATH}"),
        })
    }

    pub fn redirect_uri(&self) -> &str {
        &self.redirect_uri
    }

    /// Wait for a single GET `/auth/callback` request up to `timeout`, validate `state`,
    /// send an HTML confirmation page, and immediately close the listener.
    pub async fn wait_for_callback(
        self,
        expected_state: &str,
        timeout: Duration,
    ) -> Result<CallbackResult> {
        let accepted = tokio::time::timeout(timeout, self.listener.accept())
            .await
            .map_err(|_| AdapterError::OAuth("OAuth callback timed out".to_string()))??;
        let (mut stream, _addr) = accepted;
        // Listener drops at the end of this function, closing the ephemeral port immediately.

        let mut buf = vec![0u8; 8192];
        let n = tokio::time::timeout(Duration::from_secs(5), stream.read(&mut buf))
            .await
            .map_err(|_| AdapterError::OAuth("OAuth callback read timed out".to_string()))??;
        let req_text = String::from_utf8_lossy(&buf[..n]);
        let first_line = req_text.lines().next().unwrap_or("");
        let mut parts = first_line.split_whitespace();
        let method = parts.next().unwrap_or("");
        let target = parts.next().unwrap_or("");

        if method != "GET" {
            let _ = write_http_response(&mut stream, 405, "Method Not Allowed", callback_html(false, "Method Not Allowed", "Only GET is accepted.")).await;
            return Err(AdapterError::OAuth(format!("unexpected callback method '{method}'")));
        }

        let parsed = Url::parse(&format!("http://127.0.0.1{target}"))
            .map_err(|e| AdapterError::OAuth(format!("malformed callback request target: {e}")))?;
        if parsed.path() != CALLBACK_PATH {
            let _ = write_http_response(&mut stream, 404, "Not Found", callback_html(false, "Not Found", "Unknown callback path.")).await;
            return Err(AdapterError::OAuth(format!(
                "unexpected callback path '{}'",
                parsed.path()
            )));
        }

        let mut error = None;
        let mut error_desc = None;
        let mut cb_state = None;
        let mut code = None;
        let mut issued_client_id = None;
        for (k, v) in parsed.query_pairs() {
            match k.as_ref() {
                "error" => error = Some(v.into_owned()),
                "error_description" => error_desc = Some(v.into_owned()),
                "state" => cb_state = Some(v.into_owned()),
                "code" => code = Some(v.into_owned()),
                "client_id" => {
                    let trimmed = v.trim();
                    if !trimmed.is_empty() {
                        issued_client_id = Some(trimmed.to_string());
                    }
                }
                _ => {}
            }
        }

        if let Some(err) = error {
            let msg = match error_desc {
                Some(desc) if !desc.trim().is_empty() => format!("{err}: {desc}"),
                _ => err,
            };
            let _ = write_http_response(&mut stream, 400, "Bad Request", callback_html(false, "Authorization Failed", &msg)).await;
            return Err(AdapterError::OAuth(msg));
        }

        let cb_state = cb_state.unwrap_or_default();
        if !constant_time_eq(cb_state.as_bytes(), expected_state.as_bytes()) {
            let msg = "OAuth state mismatch";
            let _ = write_http_response(&mut stream, 400, "Bad Request", callback_html(false, "State Mismatch", msg)).await;
            return Err(AdapterError::OAuth(msg.to_string()));
        }

        let code = code.filter(|c| !c.trim().is_empty()).ok_or_else(|| {
            AdapterError::OAuth("callback missing authorization code".to_string())
        })?;

        let _ = write_http_response(
            &mut stream,
            200,
            "OK",
            callback_html(
                true,
                "Sign-in Complete",
                "You can close this window and return to PoE2 Foundry.",
            ),
        )
        .await;

        Ok(CallbackResult {
            code,
            state: cb_state,
            issued_client_id,
        })
    }
}

async fn write_http_response(
    stream: &mut tokio::net::TcpStream,
    status: u16,
    reason: &str,
    body: String,
) -> std::io::Result<()> {
    let header = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(header.as_bytes()).await?;
    stream.write_all(body.as_bytes()).await?;
    stream.flush().await
}

fn callback_html(ok: bool, title: &str, detail: &str) -> String {
    let color = if ok { "#78B886" } else { "#E06C75" };
    let script = if ok {
        "<script>setTimeout(function(){try{window.close();}catch(e){}},1200);</script>"
    } else {
        ""
    };
    let esc_title = escape_html(title);
    let esc_detail = escape_html(detail);
    format!(
        "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><title>{esc_title}</title>\
         <style>body{{background:#121316;color:#ECEEF2;font-family:sans-serif;display:flex;align-items:center;\
         justify-content:center;min-height:100vh;margin:0;}}\
         .card{{background:#1B1D22;border:1px solid #2E323B;border-radius:12px;padding:28px 34px;max-width:440px;text-align:center;}}\
         h1{{color:{color};font-size:20px;margin:0 0 10px;}}p{{color:#A8AFBC;font-size:14px;line-height:1.6;margin:0;}}</style></head>\
         <body><div class=\"card\"><h1>{esc_title}</h1><p>{esc_detail}</p></div>{script}</body></html>"
    )
}

fn escape_html(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

/// Constant-time byte slice equality check.
pub fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

/// Exchange an authorization code for OAuth tokens and persist them inside `SecretsStore`.
pub async fn exchange_code_for_tokens(
    client: &reqwest::Client,
    token_url: &str,
    auth_req: &AuthorizationRequest,
    callback: &CallbackResult,
    store: &dyn SecretsStore,
) -> Result<OAuthState> {
    let effective_client_id = callback
        .issued_client_id
        .as_deref()
        .unwrap_or(&auth_req.client_id);

    let form = [
        ("grant_type", "authorization_code"),
        ("client_id", effective_client_id),
        ("code", callback.code.as_str()),
        ("code_verifier", auth_req.pkce.verifier.as_str()),
        ("redirect_uri", auth_req.redirect_uri.as_str()),
        ("resource", OPENAI_API_BASE),
    ];

    let resp = client
        .post(token_url)
        .header("Accept", "application/json")
        .form(&form)
        .send()
        .await?;
    let status = resp.status();
    let body_text = resp.text().await?;
    if !status.is_success() {
        return Err(AdapterError::OAuth(format!(
            "token exchange failed HTTP {status}: {body_text}"
        )));
    }
    let tok: Value = serde_json::from_str(&body_text)?;

    let mut state = load_oauth_state(store)?;
    if let Some(issued) = &callback.issued_client_id {
        state.client_id = Some(issued.clone());
    } else if effective_client_id != DYNAMIC_CLIENT_ID {
        state.client_id = Some(effective_client_id.to_string());
    }
    apply_token_response(&mut state, &tok, unix_now_secs())?;
    save_oauth_state(store, &state)?;
    Ok(state)
}

/// Return a valid access token, refreshing via `refresh_token` if expired or near expiry.
pub async fn get_valid_access_token(
    client: &reqwest::Client,
    token_url: &str,
    store: &dyn SecretsStore,
) -> Result<String> {
    let mut state = load_oauth_state(store)?;
    let now = unix_now_secs();
    if let Some(access) = state.access_token.as_deref().filter(|s| !s.is_empty()) {
        if state.expires_at.unwrap_or(0) > now.saturating_add(60) {
            return Ok(access.to_string());
        }
    }

    let refresh_token = state
        .refresh_token
        .clone()
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| AdapterError::OAuth("not signed in to ChatGPT".to_string()))?;
    let client_id = state
        .client_id
        .clone()
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| AdapterError::OAuth("missing dynamically registered client_id".to_string()))?;

    let form = [
        ("grant_type", "refresh_token"),
        ("refresh_token", refresh_token.as_str()),
        ("client_id", client_id.as_str()),
        ("resource", OPENAI_API_BASE),
    ];

    let resp = client
        .post(token_url)
        .header("Accept", "application/json")
        .form(&form)
        .send()
        .await?;
    let status = resp.status();
    let body_text = resp.text().await?;
    if !status.is_success() {
        return Err(AdapterError::OAuth(format!(
            "token refresh failed HTTP {status}: {body_text}"
        )));
    }
    let tok: Value = serde_json::from_str(&body_text)?;
    apply_token_response(&mut state, &tok, now)?;
    save_oauth_state(store, &state)?;
    state
        .access_token
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AdapterError::OAuth("token refresh returned empty access_token".to_string()))
}

fn apply_token_response(state: &mut OAuthState, tok: &Value, now: u64) -> Result<()> {
    let access = tok
        .get("access_token")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AdapterError::OAuth("OAuth response missing access_token".to_string()))?;
    state.access_token = Some(access.to_string());
    if let Some(rt) = tok.get("refresh_token").and_then(Value::as_str) {
        if !rt.trim().is_empty() {
            state.refresh_token = Some(rt.to_string());
        }
    }
    if let Some(id_tok) = tok.get("id_token").and_then(Value::as_str) {
        if !id_tok.trim().is_empty() {
            state.id_token = Some(id_tok.to_string());
        }
    }
    let expires_in = tok.get("expires_in").and_then(Value::as_u64).unwrap_or(3600);
    state.expires_at = Some(now.saturating_add(expires_in));
    state.account = extract_account_info(state.id_token.as_deref(), state.access_token.as_deref());
    Ok(())
}

/// Best-effort revoke refresh/access tokens and scrub token material from `SecretsStore`.
pub async fn revoke_and_logout(
    client: &reqwest::Client,
    revoke_url: &str,
    store: &dyn SecretsStore,
) -> Result<()> {
    let mut state = load_oauth_state(store)?;
    if let Some(client_id) = state.client_id.clone().filter(|s| !s.trim().is_empty()) {
        for token in [state.refresh_token.as_deref(), state.access_token.as_deref()]
            .into_iter()
            .flatten()
        {
            if !token.trim().is_empty() {
                let _ = client
                    .post(revoke_url)
                    .header("Accept", "application/json")
                    .form(&[("token", token), ("client_id", client_id.as_str())])
                    .send()
                    .await;
            }
        }
    }

    state.access_token = None;
    state.refresh_token = None;
    state.id_token = None;
    state.expires_at = None;
    state.account = None;
    save_oauth_state(store, &state)?;
    Ok(())
}
