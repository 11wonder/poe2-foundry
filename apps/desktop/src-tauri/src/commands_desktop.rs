//! Desktop-only commands: data directory inspection, DataPack lifecycle, app updater stubs,
//! ChatGPT SIWC OAuth PKCE flow (ephemeral `127.0.0.1:0` callback only), legacy 0.4.x import,
//! and system tray visibility toggle.

use std::path::PathBuf;
use std::time::Duration;

use p2f_adapters::{
    build_authorization_request, exchange_code_for_tokens, get_oauth_status, import_legacy,
    revoke_and_logout, CallbackListener, REVOKE_URL, TOKEN_URL,
};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager, State};

use crate::state::DesktopState;

fn open_system_browser(url: &str) -> Result<(), String> {
    if !url.starts_with("https://") {
        return Err("refusing to open non-HTTPS authorization URL".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("rundll32")
            .args(["url.dll,FileProtocolHandler", url])
            .spawn()
            .map_err(|e| format!("failed to launch system browser: {e}"))?;
        return Ok(());
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = url;
        Err("automatic browser launch is only implemented for Windows desktop".to_string())
    }
}

#[tauri::command]
pub fn p2f_get_data_dir(state: State<'_, DesktopState>) -> Result<String, String> {
    Ok(state.data_dir.path.to_string_lossy().to_string())
}

#[tauri::command]
pub fn p2f_packs_active_version(state: State<'_, DesktopState>) -> Result<Option<String>, String> {
    Ok(state.active_pack_version())
}

#[tauri::command]
pub fn p2f_packs_check_update(state: State<'_, DesktopState>) -> Result<Value, String> {
    let active = state.active_pack_version();
    Ok(json!({
        "available": false,
        "version": active,
        "notes": "Signed DataPack feed check is disabled when offline or unconfigured.",
    }))
}

#[tauri::command]
pub fn p2f_packs_install_update(
    state: State<'_, DesktopState>,
    version: String,
) -> Result<(), String> {
    let _manager = state.configured_pack_manager()?;
    Err(format!(
        "No staged DataPack bundle available locally to install version '{version}'."
    ))
}

#[tauri::command]
pub fn p2f_updater_check() -> Result<Value, String> {
    Ok(json!({
        "available": false,
        "version": env!("CARGO_PKG_VERSION"),
        "notes": "Automatic updater feed is not configured in this build.",
    }))
}

#[tauri::command]
pub fn p2f_updater_install_and_restart() -> Result<(), String> {
    Err("Automatic updater is not configured in this build.".to_string())
}

#[tauri::command]
pub fn p2f_oauth_chatgpt_status(state: State<'_, DesktopState>) -> Result<Value, String> {
    let status = get_oauth_status(state.secrets.as_ref()).map_err(|e| e.to_string())?;
    serde_json::to_value(status).map_err(|e| e.to_string())
}

/// Start Desktop-only Sign in with ChatGPT OAuth2 + PKCE flow.
/// Binds an ephemeral `127.0.0.1:0` loopback listener strictly for the duration of the callback.
#[tauri::command]
pub async fn p2f_oauth_chatgpt_start(state: State<'_, DesktopState>) -> Result<Value, String> {
    let listener = CallbackListener::bind()
        .await
        .map_err(|e| format!("failed to bind ephemeral OAuth loopback listener: {e}"))?;
    let redirect_uri = listener.redirect_uri().to_string();
    let auth_req = build_authorization_request(&redirect_uri, state.secrets.as_ref())
        .map_err(|e| format!("failed to prepare OAuth request: {e}"))?;

    open_system_browser(&auth_req.auth_url)?;

    let callback = listener
        .wait_for_callback(&auth_req.state, Duration::from_secs(180))
        .await
        .map_err(|e| format!("OAuth callback failed: {e}"))?;

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| format!("failed to build OAuth HTTP client: {e}"))?;

    let _oauth_state = exchange_code_for_tokens(
        &client,
        TOKEN_URL,
        &auth_req,
        &callback,
        state.secrets.as_ref(),
    )
    .await
    .map_err(|e| format!("OAuth token exchange failed: {e}"))?;

    let status = get_oauth_status(state.secrets.as_ref()).map_err(|e| e.to_string())?;
    serde_json::to_value(status).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn p2f_oauth_chatgpt_logout(state: State<'_, DesktopState>) -> Result<(), String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| format!("failed to build OAuth HTTP client: {e}"))?;
    revoke_and_logout(&client, REVOKE_URL, state.secrets.as_ref())
        .await
        .map_err(|e| e.to_string())
}

/// Import a legacy 0.4.x `userdata/` directory into a checksum-verified `.p2f.zip` bundle
/// inside `<data_dir>/backups/` (or caller-provided `output_zip`).
#[tauri::command]
pub fn p2f_import_legacy_dir(
    state: State<'_, DesktopState>,
    source_dir: String,
    browser_export_json: Option<String>,
    output_zip: Option<String>,
) -> Result<Value, String> {
    let src = PathBuf::from(source_dir.trim());
    if !src.is_dir() {
        return Err(format!("legacy directory not found: '{}'", src.display()));
    }
    let out = match output_zip.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
        Some(p) => PathBuf::from(p),
        None => {
            let backups = state.data_dir.path.join("backups");
            std::fs::create_dir_all(&backups).map_err(|e| e.to_string())?;
            let ts = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0);
            backups.join(format!("legacy-import-{ts}.p2f.zip"))
        }
    };
    let browser_path = browser_export_json
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);

    let report = import_legacy(&src, browser_path.as_deref(), &out).map_err(|e| e.to_string())?;
    serde_json::to_value(report).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn p2f_tray_toggle(app: AppHandle) -> Result<(), String> {
    let Some(window) = app.get_webview_window("main") else {
        return Err("main window not found".to_string());
    };
    let visible = window.is_visible().unwrap_or(true);
    if visible {
        window.hide().map_err(|e| e.to_string())?;
    } else {
        window.show().map_err(|e| e.to_string())?;
        let _ = window.set_focus();
    }
    Ok(())
}
