//! PoE2 Foundry Tauri 2 desktop library entrypoint.

pub mod commands_ai;
pub mod commands_core;
pub mod commands_desktop;
pub mod commands_store;
pub mod state;

use std::fs;

use tauri::http::{header, Response, StatusCode};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::Manager;

use crate::state::{content_type_for_path, parse_cli_data_dir, resolve_pack_media_path, DesktopState};

fn build_pack_response(status: StatusCode, content_type: &str, cache: Option<&str>, body: Vec<u8>) -> Response<Vec<u8>> {
    let mut builder = Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, content_type);
    if let Some(cc) = cache {
        builder = builder.header(header::CACHE_CONTROL, cc);
    }
    builder.body(body).unwrap_or_else(|_| {
        Response::builder()
            .status(StatusCode::INTERNAL_SERVER_ERROR)
            .body(Vec::new())
            .expect("static response")
    })
}

/// Serve a `p2f-pack://` request strictly from `<pack_dir>/media/<key>`.
pub fn handle_pack_protocol_request(state: &DesktopState, uri_path: &str) -> Response<Vec<u8>> {
    let Some(media_root) = state.media_root() else {
        return build_pack_response(
            StatusCode::NOT_FOUND,
            "text/plain; charset=utf-8",
            None,
            b"DataPack media directory not available".to_vec(),
        );
    };

    let key = uri_path.trim_start_matches('/');
    let resolved = match resolve_pack_media_path(&media_root, key) {
        Ok(p) => p,
        Err(msg) => {
            let status = if msg.contains("not found") {
                StatusCode::NOT_FOUND
            } else {
                StatusCode::FORBIDDEN
            };
            return build_pack_response(
                status,
                "text/plain; charset=utf-8",
                None,
                msg.into_bytes(),
            );
        }
    };

    match fs::read(&resolved) {
        Ok(bytes) => build_pack_response(
            StatusCode::OK,
            content_type_for_path(&resolved),
            Some("public, max-age=31536000, immutable"),
            bytes,
        ),
        Err(err) => build_pack_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            "text/plain; charset=utf-8",
            None,
            format!("failed to read pack asset: {err}").into_bytes(),
        ),
    }
}

fn setup_tray(app: &tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let show_item = MenuItem::with_id(app, "show", "Show", true, None::<&str>)?;
    let hide_item = MenuItem::with_id(app, "hide", "Hide", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show_item, &hide_item, &quit_item])?;

    let mut builder = TrayIconBuilder::new()
        .menu(&menu)
        .tooltip("PoE2 Foundry")
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.show();
                    let _ = w.set_focus();
                }
            }
            "hide" => {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.hide();
                }
            }
            "quit" => {
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let app = tray.app_handle();
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.show();
                    let _ = w.set_focus();
                }
            }
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    builder.build(app)?;
    Ok(())
}

pub fn run() {
    let _ = tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info")),
        )
        .try_init();

    let cli_data_dir = parse_cli_data_dir();
    let desktop_state = match DesktopState::initialize(cli_data_dir.as_deref()) {
        Ok(s) => s,
        Err(err) => {
            eprintln!("PoE2 Foundry failed to initialize: {err}");
            std::process::exit(1);
        }
    };

    tauri::Builder::default()
        .manage(desktop_state)
        .register_uri_scheme_protocol("p2f-pack", |ctx, request| {
            let state = ctx.app_handle().state::<DesktopState>();
            handle_pack_protocol_request(&state, request.uri().path())
        })
        .setup(|app| {
            if let Err(err) = setup_tray(app) {
                tracing::warn!("Failed to initialize system tray: {err}");
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            // Core catalog / compute / planner / timeless / build / PoB2 editor
            commands_core::p2f_get_config,
            commands_core::p2f_get_stats,
            commands_core::p2f_get_slug_map,
            commands_core::p2f_get_hover_keywords,
            commands_core::p2f_get_catalog,
            commands_core::p2f_search_catalog,
            commands_core::p2f_get_unique_detail,
            commands_core::p2f_get_skill_detail,
            commands_core::p2f_calc_mod_probability,
            commands_core::p2f_search_mechanism,
            commands_core::p2f_rank_skills,
            commands_core::p2f_shortest_passive_path,
            commands_core::p2f_get_passive_graph,
            commands_core::p2f_get_passive_atlas,
            commands_core::p2f_preview_planner_edit,
            commands_core::p2f_get_timeless_meta,
            commands_core::p2f_inspect_timeless,
            commands_core::p2f_sweep_timeless,
            commands_core::p2f_build_timeless_trade_url,
            commands_core::p2f_import_build,
            commands_core::p2f_parse_decorate_build,
            commands_core::p2f_diagnose_build,
            commands_core::p2f_pob_editor_action,
            // AI streaming, vision, models
            commands_ai::p2f_chat_stream,
            commands_ai::p2f_chat_stream_invoke,
            commands_ai::p2f_cancel_chat,
            commands_ai::p2f_analyze_vision,
            commands_ai::p2f_fetch_models,
            // Unified SQLite UserStore & SecretsStore
            commands_store::p2f_store_list_builds,
            commands_store::p2f_store_get_build,
            commands_store::p2f_store_save_build,
            commands_store::p2f_store_delete_build,
            commands_store::p2f_store_list_trees,
            commands_store::p2f_store_get_tree,
            commands_store::p2f_store_save_tree,
            commands_store::p2f_store_delete_tree,
            commands_store::p2f_store_list_convs,
            commands_store::p2f_store_get_conv,
            commands_store::p2f_store_save_conv,
            commands_store::p2f_store_delete_conv,
            commands_store::p2f_store_prune_convs,
            commands_store::p2f_store_clear_convs,
            commands_store::p2f_store_get_prefs,
            commands_store::p2f_store_save_prefs,
            commands_store::p2f_store_get_custom_logic,
            commands_store::p2f_store_save_custom_logic,
            commands_store::p2f_store_get_unique_tags,
            commands_store::p2f_store_save_unique_tags,
            commands_store::p2f_store_get_providers,
            commands_store::p2f_store_save_providers,
            commands_store::p2f_store_get_secrets,
            commands_store::p2f_store_save_secrets,
            commands_store::p2f_store_quota,
            // Desktop capabilities (packs, updater, OAuth PKCE, legacy import, tray)
            commands_desktop::p2f_get_data_dir,
            commands_desktop::p2f_packs_active_version,
            commands_desktop::p2f_packs_check_update,
            commands_desktop::p2f_packs_install_update,
            commands_desktop::p2f_updater_check,
            commands_desktop::p2f_updater_install_and_restart,
            commands_desktop::p2f_oauth_chatgpt_status,
            commands_desktop::p2f_oauth_chatgpt_start,
            commands_desktop::p2f_oauth_chatgpt_logout,
            commands_desktop::p2f_import_legacy_dir,
            commands_desktop::p2f_tray_toggle,
        ])
        .run(tauri::generate_context!())
        .expect("error while running PoE2 Foundry desktop application");
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    use crate::state::{
        is_safe_relative_path, resolve_pack_media_path, DesktopState, SingleInstanceGuard,
    };

    fn make_temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("p2f_desktop_test_{label}_{nanos}_{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn path_guard_rejects_unsafe_relative_paths() {
        assert!(is_safe_relative_path("items/ring.webp"));
        assert!(is_safe_relative_path("icon.png"));
        assert!(!is_safe_relative_path(""));
        assert!(!is_safe_relative_path("../secret.txt"));
        assert!(!is_safe_relative_path("items/../../secret.txt"));
        assert!(!is_safe_relative_path("/etc/passwd"));
        assert!(!is_safe_relative_path("items\\ring.webp"));
        assert!(!is_safe_relative_path("C:/Windows/System32/cmd.exe"));
        assert!(!is_safe_relative_path("items/ring.webp\0.png"));
    }

    #[test]
    fn pack_media_protocol_blocks_traversal_and_serves_valid_asset() {
        let root = make_temp_dir("media");
        let media = root.join("media");
        let items = media.join("items");
        fs::create_dir_all(&items).unwrap();
        let asset = items.join("ring.webp");
        fs::write(&asset, b"WEBP_OK").unwrap();
        fs::write(root.join("secret.txt"), b"NOPE").unwrap();

        let ok = resolve_pack_media_path(&media, "items/ring.webp").unwrap();
        assert_eq!(ok, fs::canonicalize(&asset).unwrap());

        for bad in [
            "../secret.txt",
            "%2e%2e/secret.txt",
            "items/../../secret.txt",
            "items/%2e%2e/%2e%2e/secret.txt",
            "items\\..\\..\\secret.txt",
            "C:/secret.txt",
        ] {
            assert!(
                resolve_pack_media_path(&media, bad).is_err(),
                "expected traversal rejection for '{bad}'"
            );
        }

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn single_instance_lock_blocks_duplicate_same_dir_and_allows_distinct_dir() {
        let dir_a = make_temp_dir("lock_a");
        let dir_b = make_temp_dir("lock_b");

        let guard_a = SingleInstanceGuard::acquire(&dir_a).expect("first lock on dir_a succeeds");
        assert!(guard_a.lock_path().is_file());
        assert_eq!(guard_a.scope_hash().len(), 64);

        // Second lock on identical data dir must fail.
        assert!(
            SingleInstanceGuard::acquire(&dir_a).is_err(),
            "duplicate lock on same data dir must fail"
        );

        // Independent data dir can run concurrently.
        let guard_b = SingleInstanceGuard::acquire(&dir_b).expect("lock on dir_b succeeds");
        assert_ne!(guard_a.scope_hash(), guard_b.scope_hash());

        // Dropping releases lock cleanly.
        drop(guard_a);
        let reacquired = SingleInstanceGuard::acquire(&dir_a);
        assert!(reacquired.is_ok(), "lock should be acquirable after drop");

        drop(reacquired);
        drop(guard_b);
        let _ = fs::remove_dir_all(&dir_a);
        let _ = fs::remove_dir_all(&dir_b);
    }

    #[test]
    fn desktop_state_initializes_store_and_handles_missing_pack_gracefully() {
        let dir = make_temp_dir("state");
        let state = DesktopState::for_test(dir.clone(), None).expect("state initializes");
        assert!(state.require_pack().is_err());
        assert_eq!(state.data_dir.path, dir);
        assert!(state.db_path().is_file());

        // Verify handle_pack_protocol_request returns 404 gracefully when no media dir exists.
        let resp = handle_pack_protocol_request(&state, "/items/ring.webp");
        assert_eq!(resp.status(), StatusCode::NOT_FOUND);

        // Verify Desktop AI SSRF policy permits loopback (Ollama)
        assert!(state.ai_ssrf_policy().allow_loopback);
        assert!(!state.adapter_ssrf_policy().allow_loopback);

        drop(state);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn real_datapack_media_serves_encoded_and_legacy_paths_and_blocks_traversal() {
        let pack_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("..")
            .join("..")
            .join("dist")
            .join("packs")
            .join("1.0.1");
        if !pack_dir.join("media").is_dir() {
            panic!("expected materialized media directory at {}", pack_dir.join("media").display());
        }
        let dir = make_temp_dir("real_media");
        let state = DesktopState::for_test(dir.clone(), Some(pack_dir)).expect("open real pack");

        let cases = [
            ("/unique%2FWinters_Bite.webp", "image/webp"),
            ("/unique/Winters_Bite.webp", "image/webp"),
            ("/unique-images/Winters_Bite.webp", "image/webp"),
            ("/unique-images%2FWinters_Bite.webp", "image/webp"),
            ("/pack-assets/unique/Winters_Bite.webp", "image/webp"),
            ("/skill%2FLeap_Slam.webp", "image/webp"),
            ("/skill-icons/Leap_Slam.webp", "image/webp"),
            ("/base-images/Amulets_Basetypes_AmberAmulet.webp", "image/webp"),
            ("/crafting-images/Currency_Abyss_AncientClavicle.webp", "image/webp"),
            ("/emotion-images/Ancient_Concentrated_Liquid_Fear.webp", "image/webp"),
            ("/ascendancy-images/Abyssal_Lich_art.webp", "image/webp"),
            ("/passive-assets/skills.webp", "image/webp"),
            ("/passive-assets/frame.webp", "image/webp"),
            ("/assets/header-double-unique-left.webp", "image/webp"),
            ("/assets/fontin-smallcaps-webfont.woff", "font/woff"),
        ];
        for (uri_path, expected_ct) in cases {
            let resp = handle_pack_protocol_request(&state, uri_path);
            assert_eq!(
                resp.status(),
                StatusCode::OK,
                "expected 200 for '{uri_path}', got {} ({})",
                resp.status(),
                String::from_utf8_lossy(resp.body())
            );
            assert_eq!(
                resp.headers()
                    .get(header::CONTENT_TYPE)
                    .and_then(|v| v.to_str().ok()),
                Some(expected_ct),
                "unexpected content-type for '{uri_path}'"
            );
            assert!(!resp.body().is_empty(), "empty body for '{uri_path}'");
        }

        for bad in ["/../core.sqlite", "/%2e%2e/core.sqlite", "/unique-images/../../core.sqlite"] {
            let resp = handle_pack_protocol_request(&state, bad);
            assert_eq!(resp.status(), StatusCode::FORBIDDEN, "expected 403 for '{bad}'");
        }

        drop(state);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn portable_vault_survives_directory_move() {
        let base = make_temp_dir("portable_move");
        let dir_a = base.join("portable_a");
        let dir_b = base.join("portable_renamed_drive");
        fs::create_dir_all(&dir_a).unwrap();

        let (store_a, backend_a) = crate::state::init_secrets_store(&dir_a, true);
        assert_eq!(backend_a, "portable_vault");
        assert!(dir_a.join(p2f_adapters::PORTABLE_KEY_FILE).is_file());
        store_a.set("openai", "sk-portable-move-test").unwrap();
        drop(store_a);

        fs::rename(&dir_a, &dir_b).unwrap();

        let (store_b, backend_b) = crate::state::init_secrets_store(&dir_b, true);
        assert_eq!(backend_b, "portable_vault");
        assert_eq!(
            store_b.get("openai").unwrap().as_deref(),
            Some("sk-portable-move-test")
        );

        drop(store_b);
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn portable_vault_migrates_legacy_path_key_and_survives_move() {
        use p2f_adapters::SecretsStore;

        let base = make_temp_dir("portable_legacy_migrate");
        let dir_a = base.join("old_path");
        let dir_b = base.join("new_path");
        fs::create_dir_all(&dir_a).unwrap();

        let vault_path = dir_a.join(p2f_adapters::PortableVaultStore::FILE_NAME);
        let legacy_pass = format!("p2f-portable:{}", p2f_adapters::canonical_scope_hash(&dir_a));
        let legacy = p2f_adapters::PortableVaultStore::open_or_create(&vault_path, &legacy_pass)
            .expect("create legacy vault");
        legacy.set("anthropic", "sk-legacy-migrated").unwrap();
        drop(legacy);

        assert!(!dir_a.join(p2f_adapters::PORTABLE_KEY_FILE).is_file());

        // First open triggers in-place migration to .vault.key.
        let (migrated, backend) = crate::state::init_secrets_store(&dir_a, true);
        assert_eq!(backend, "portable_vault");
        assert!(dir_a.join(p2f_adapters::PORTABLE_KEY_FILE).is_file());
        assert_eq!(
            migrated.get("anthropic").unwrap().as_deref(),
            Some("sk-legacy-migrated")
        );
        drop(migrated);

        // Renaming/moving the directory after migration must still decrypt cleanly.
        fs::rename(&dir_a, &dir_b).unwrap();
        let (reopened, backend_b) = crate::state::init_secrets_store(&dir_b, true);
        assert_eq!(backend_b, "portable_vault");
        assert_eq!(
            reopened.get("anthropic").unwrap().as_deref(),
            Some("sk-legacy-migrated")
        );

        drop(reopened);
        let _ = fs::remove_dir_all(&base);
    }
}
