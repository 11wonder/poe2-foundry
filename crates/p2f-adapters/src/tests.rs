use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::Write;
use std::net::IpAddr;
use std::path::{Path, PathBuf};
use std::time::Duration;

use ed25519_dalek::SigningKey;
use reqwest::dns::Resolve;
use rusqlite::{params, Connection};
use serde_json::json;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

use crate::*;

struct TempDir {
    path: PathBuf,
}

impl TempDir {
    fn new(prefix: &str) -> Self {
        let dir = std::env::temp_dir().join(format!(
            "p2f-adapters-test-{prefix}-{}",
            crate::error::random_uuid_v4()
        ));
        fs::create_dir_all(&dir).expect("create temp dir");
        Self { path: dir }
    }

    fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

// ---------------------------------------------------------------------------
// 1. SSRF tests
// ---------------------------------------------------------------------------
#[test]
fn ssrf_blocks_all_non_public_ips_and_allows_public() {
    let blocked = [
        "127.0.0.1",
        "127.255.255.254",
        "10.0.0.1",
        "172.16.0.1",
        "172.31.255.254",
        "192.168.1.1",
        "169.254.169.254",
        "0.0.0.0",
        "100.64.0.1",
        "224.0.0.1",
        "240.0.0.1",
        "255.255.255.255",
        "198.18.0.1",
        "192.0.2.1",
        "::1",
        "::",
        "::ffff:127.0.0.1",
        "::ffff:169.254.169.254",
        "::ffff:10.1.2.3",
        "fc00::1",
        "fd12:3456:789a::1",
        "fe80::1",
        "ff02::1",
        "64:ff9b::192.0.2.1",
        "2001:db8::1",
    ];
    for s in blocked {
        let ip: IpAddr = s.parse().unwrap();
        assert!(is_blocked_ip(ip), "expected {ip} to be blocked");
    }

    let allowed = ["1.1.1.1", "8.8.8.8", "93.184.216.34", "2606:4700:4700::1111"];
    for s in allowed {
        let ip: IpAddr = s.parse().unwrap();
        assert!(!is_blocked_ip(ip), "expected {ip} to be allowed");
    }
}

#[test]
fn ssrf_policy_validates_scheme_userinfo_host_and_allowlist() {
    let policy = SsrfPolicy::with_allowlist(["pobb.in"]);
    assert!(policy.validate_url("https://pobb.in/abc123/raw").is_ok());
    assert!(policy.validate_url("http://pobb.in/abc123/raw").is_err());
    assert!(policy.validate_url("https://evil.example/x").is_err());
    assert!(policy
        .validate_url("https://user:pass@pobb.in/abc123/raw")
        .is_err());
    assert!(policy.validate_url("https://127.0.0.1/").is_err());
    assert!(policy
        .validate_url("https://metadata.google.internal/")
        .is_err());
    assert!(policy.narrowed_to(&["www.wegame.com.cn"]).is_err());
    assert!(policy.build_client().is_ok());

    let default_policy = SsrfPolicy::default();
    assert!(default_policy
        .validate_url("https://169.254.169.254/latest/meta-data/")
        .is_err());
    assert!(default_policy.validate_url("https://localhost/").is_err());
    assert!(default_policy.validate_url("https://[::1]/").is_err());
    assert!(default_policy.validate_url("https://foo.local/").is_err());
}

#[tokio::test]
async fn ssrf_resolver_blocks_disallowed_and_private_hosts() {
    let policy = SsrfPolicy::with_allowlist(["pobb.in"]);
    let resolver = policy.resolver();
    let disallowed: reqwest::dns::Name = "evil.example".parse().unwrap();
    assert!(resolver.resolve(disallowed).await.is_err());

    let default_resolver = SsrfPolicy::default().resolver();
    let loopback: reqwest::dns::Name = "127.0.0.1".parse().unwrap();
    assert!(default_resolver.resolve(loopback).await.is_err());
    let metadata: reqwest::dns::Name = "169.254.169.254".parse().unwrap();
    assert!(default_resolver.resolve(metadata).await.is_err());
}

// ---------------------------------------------------------------------------
// 2. Fetchers & cache tests
// ---------------------------------------------------------------------------
#[test]
fn fetch_cache_respects_capacity_and_ttl() {
    let cache = FetchCache::new(2, Duration::from_millis(60));
    cache.insert("k1", json!("v1"));
    cache.insert("k2", json!("v2"));
    assert_eq!(cache.len(), 2);
    cache.insert("k3", json!("v3"));
    assert_eq!(cache.len(), 2);
    assert!(cache.get("k1").is_none());
    assert_eq!(cache.get("k2"), Some(json!("v2")));
    assert_eq!(cache.get("k3"), Some(json!("v3")));

    std::thread::sleep(Duration::from_millis(80));
    assert!(cache.get("k2").is_none());
    assert!(cache.get("k3").is_none());
}

#[test]
fn fetcher_parsers_and_wegame_snapshot_builder() {
    assert_eq!(parse_pobbin_id("AbC_123-z").unwrap(), "AbC_123-z");
    assert_eq!(
        parse_pobbin_id("https://pobb.in/AbC_123/raw").unwrap(),
        "AbC_123"
    );
    assert!(parse_pobbin_id("https://evil.example/AbC_123").is_err());
    assert!(parse_pobbin_id("../../etc/passwd").is_err());

    assert_eq!(
        parse_wegame_share_code("https://www.wegame.com.cn/helper/poe2/#/share/XYZ_99").unwrap(),
        "XYZ_99"
    );
    assert_eq!(
        parse_wegame_share_code(r#"{"share_code":"ABC-123"}"#).unwrap(),
        "ABC-123"
    );
    assert!(parse_wegame_share_code("https://evil.example/helper/poe2/#/share/XYZ").is_err());

    assert_eq!(
        clean_wegame_text("增加 [Crit|暴击] 几率  20%"),
        "增加 暴击 几率 20%"
    );

    let mut raw = BTreeMap::new();
    raw.insert(
        "GetRoleInfo".to_string(),
        json!({"result": {"error_code": 0}, "role": {"name": "Hero", "level": 92, "class_name": "Deadeye"}}),
    );
    raw.insert(
        "GetPanelAttr".to_string(),
        json!({"life": 2400, "energy_shield": 500, "fire_resistance": 75}),
    );
    raw.insert(
        "GetEquipments".to_string(),
        json!({
            "equipments": [{
                "inventoryId": "Helm",
                "rarity": "Unique",
                "name": "Test Helm",
                "baseType": "Greathelm",
                "explicitMods": [{"description": "+[Life|生命] 80", "flags": {"desecrated": false}}]
            }]
        }),
    );
    raw.insert("GetSkillsDps".to_string(), json!({"skills_dps": [{"id": "1", "dps": 12345}]}));

    let snap = build_wegame_snapshot("XYZ_99", &raw).unwrap();
    assert_eq!(snap["source"], "wegame");
    assert_eq!(snap["character"]["level"], 92);
    assert_eq!(snap["stats"]["life"], 2400);
    assert_eq!(snap["stats"]["dps"], 12345);
    assert_eq!(snap["items"][0]["explicits"][0], "+生命 80");
}

// ---------------------------------------------------------------------------
// 3. Path resolution tests
// ---------------------------------------------------------------------------
#[test]
fn paths_precedence_and_readonly_fallback() {
    let cli_dir = Path::new("C:/override/cli");
    let env_dir = "C:/override/env";
    let exe_dir = Path::new("C:/Program Files/PoE2Foundry");
    let local_app = Path::new("C:/Users/Alice/AppData/Local");
    let home = Path::new("C:/Users/Alice");

    // 1. CLI flag wins over everything
    let r = resolve_data_dir_with_probe(
        AppMode::Desktop,
        Some(cli_dir),
        Some(env_dir),
        Some(exe_dir),
        Some(local_app),
        Some(home),
        |_| Ok(()),
    )
    .unwrap();
    assert_eq!(r.path, cli_dir);
    assert_eq!(r.source, DataDirSource::CliFlag);

    // 2. Env var wins over defaults
    let r = resolve_data_dir_with_probe(
        AppMode::Desktop,
        None,
        Some(env_dir),
        Some(exe_dir),
        Some(local_app),
        Some(home),
        |_| Ok(()),
    )
    .unwrap();
    assert_eq!(r.path, Path::new(env_dir));
    assert_eq!(r.source, DataDirSource::EnvVar);

    // 3. Desktop writable exe-relative dir
    let r = resolve_data_dir_with_probe(
        AppMode::Desktop,
        None,
        None,
        Some(exe_dir),
        Some(local_app),
        Some(home),
        |_| Ok(()),
    )
    .unwrap();
    assert_eq!(r.path, exe_dir.join("data"));
    assert_eq!(r.source, DataDirSource::ExeRelative);
    assert!(r.fallback_reason.is_none());

    // 4. Desktop read-only exe dir falls back to %LOCALAPPDATA%\PoE2Foundry\data
    let r = resolve_data_dir_with_probe(
        AppMode::Desktop,
        None,
        None,
        Some(exe_dir),
        Some(local_app),
        Some(home),
        |_| Err(std::io::Error::new(std::io::ErrorKind::PermissionDenied, "read-only")),
    )
    .unwrap();
    assert_eq!(r.path, local_app.join("PoE2Foundry").join("data"));
    assert_eq!(r.source, DataDirSource::LocalAppDataFallback);
    assert!(r.fallback_reason.as_deref().unwrap().contains("read-only"));

    // 5. CLI mode defaults to ~/.p2f
    let r = resolve_data_dir_with_probe(
        AppMode::Cli,
        None,
        None,
        Some(exe_dir),
        Some(local_app),
        Some(home),
        |_| Ok(()),
    )
    .unwrap();
    assert_eq!(r.path, home.join(".p2f"));
    assert_eq!(r.source, DataDirSource::HomeDefault);
}

// ---------------------------------------------------------------------------
// 4. UserStore tests
// ---------------------------------------------------------------------------
#[test]
fn user_store_crud_20_step_undo_conflict_and_snapshot() {
    let tmp = TempDir::new("user-store");
    let db_path = tmp.path().join("p2f.db");
    let store = UserStore::open(&db_path).unwrap();
    assert_eq!(store.schema_version().unwrap(), USER_STORE_SCHEMA_VERSION);

    // Meta, prefs, providers, custom logic, unique tags
    store.set_meta("install_id", "abc").unwrap();
    assert_eq!(store.get_meta("install_id").unwrap().as_deref(), Some("abc"));

    store.set_pref("lang", &json!("zh")).unwrap();
    assert_eq!(store.get_pref("lang").unwrap(), Some(json!("zh")));

    store
        .upsert_provider(&ProviderRecord {
            id: "openai".into(),
            profile_json: json!({"name": "OpenAI"}),
            updated_at: 100,
        })
        .unwrap();
    assert_eq!(store.list_providers().unwrap().len(), 1);

    store.set_custom_logic("zh", "# rule 1").unwrap();
    assert_eq!(
        store.get_custom_logic("zh").unwrap().as_deref(),
        Some("# rule 1")
    );

    store
        .set_unique_tag_entry("headhunter", &["t0".into()])
        .unwrap();
    let mut incoming_tags = BTreeMap::new();
    incoming_tags.insert("headhunter".into(), vec!["t0".into(), "boss".into()]);
    store.merge_unique_tags_union(&incoming_tags).unwrap();
    assert_eq!(
        store.get_unique_tags().unwrap()["headhunter"],
        vec!["t0".to_string(), "boss".to_string()]
    );

    // Tree plans single-active invariant
    store
        .save_tree_plan(&TreePlanRecord {
            id: "t1".into(),
            is_active: true,
            name: "Plan 1".into(),
            data_json: json!({"allocated": [1, 2]}),
            updated_at: 1,
        })
        .unwrap();
    store
        .save_tree_plan(&TreePlanRecord {
            id: "t2".into(),
            is_active: true,
            name: "Plan 2".into(),
            data_json: json!({"allocated": [3, 4]}),
            updated_at: 2,
        })
        .unwrap();
    assert!(!store.get_tree_plan("t1").unwrap().unwrap().is_active);
    assert!(store.get_tree_plan("t2").unwrap().unwrap().is_active);

    // Build optimistic lock + 20-step undo/redo/restore
    let created = store
        .save_build(
            &BuildRecord {
                id: "b1".into(),
                note: "main".into(),
                source_kind: "pob".into(),
                source_label: "PoB2".into(),
                source_key: "pob:b1".into(),
                pob_original: Some("pob-v0".into()),
                pob_current: Some("pob-v0".into()),
                squire_text: None,
                compact_snapshot_json: None,
                revision: 1,
                updated_at: 10,
            },
            None,
        )
        .unwrap();
    assert_eq!(created.revision, 1);

    // Conflict when expected_revision mismatches
    let conflict = store.update_build_pob("b1", "bad", Some(99)).unwrap_err();
    assert!(matches!(conflict, AdapterError::Conflict { expected: 99, actual: 1, .. }));

    // Push 25 updates -> undo stack trimmed to MAX_BUILD_REVISIONS (20)
    let mut rev = created.revision;
    for i in 1..=25 {
        let updated = store
            .update_build_pob("b1", &format!("pob-v{i}"), Some(rev))
            .unwrap();
        rev = updated.revision;
    }
    assert_eq!(rev, 26);
    let revs = store.list_build_revisions("b1").unwrap();
    assert_eq!(revs.len(), MAX_BUILD_REVISIONS);
    assert_eq!(revs.first().unwrap().pob_code, "pob-v5");
    assert_eq!(revs.last().unwrap().pob_code, "pob-v24");

    // Undo and redo
    let undone = store.undo_build_pob("b1", Some(rev)).unwrap();
    assert_eq!(undone.pob_current.as_deref(), Some("pob-v24"));
    let redone = store.redo_build_pob("b1", Some(undone.revision)).unwrap();
    assert_eq!(redone.pob_current.as_deref(), Some("pob-v25"));

    // Restore historical revision
    let first_seq = store.list_build_revisions("b1").unwrap()[0].seq;
    let restored = store
        .restore_build_revision("b1", first_seq, Some(redone.revision))
        .unwrap();
    assert_eq!(restored.pob_current.as_deref(), Some("pob-v5"));

    // Conversations & messages
    store
        .save_conversation(&ConversationWithMessages {
            conversation: ConversationRecord {
                id: "c1".into(),
                title: "Test Chat".into(),
                updated_at: 50,
                meta_json: json!({"pinned": true}),
            },
            messages: vec![MessageRecord {
                id: "m1".into(),
                conv_id: "c1".into(),
                seq: 1,
                payload_json: json!({"role": "user", "content": "hi"}),
            }],
        })
        .unwrap();
    let seq = store
        .append_message(&MessageRecord {
            id: "m2".into(),
            conv_id: "c1".into(),
            seq: 0,
            payload_json: json!({"role": "assistant", "content": "hello"}),
        })
        .unwrap();
    assert_eq!(seq, 2);

    // Snapshot export -> import into fresh store
    let snap = store.export_snapshot().unwrap();
    let fresh = UserStore::open_in_memory().unwrap();
    fresh.import_snapshot(&snap).unwrap();
    assert_eq!(fresh.get_build("b1").unwrap().unwrap().pob_current.as_deref(), Some("pob-v5"));
    assert_eq!(fresh.get_conversation("c1").unwrap().unwrap().messages.len(), 2);
}

// ---------------------------------------------------------------------------
// 5. Secrets & PortableVaultStore tests
// ---------------------------------------------------------------------------
#[test]
fn portable_vault_roundtrip_and_wrong_passphrase() {
    let tmp = TempDir::new("vault");
    let vault_path = tmp.path().join(PortableVaultStore::FILE_NAME);
    let fast_params = VaultKdfParams {
        m_cost_kib: 8_192,
        t_cost: 1,
        p_cost: 1,
    };

    let vault = PortableVaultStore::open_or_create_with_params(&vault_path, "s3cr3t!", fast_params)
        .unwrap();
    let key_name = provider_api_key_name("openai");
    vault.set(&key_name, "sk-test-12345").unwrap();
    vault.set(VISION_API_KEY, "sk-vision-99").unwrap();

    // Ensure file on disk does not contain plaintext secret.
    let raw = fs::read_to_string(&vault_path).unwrap();
    assert!(!raw.contains("sk-test-12345"));
    assert!(!raw.contains("sk-vision-99"));

    // Wrong passphrase must fail.
    assert!(PortableVaultStore::unlock(&vault_path, "wrong").is_err());

    // Re-unlock with correct passphrase.
    let reopened = PortableVaultStore::unlock(&vault_path, "s3cr3t!").unwrap();
    assert_eq!(
        reopened.get(&key_name).unwrap().as_deref(),
        Some("sk-test-12345")
    );
    assert_eq!(reopened.list_keys().unwrap().len(), 2);

    reopened.delete(VISION_API_KEY).unwrap();
    assert_eq!(reopened.get(VISION_API_KEY).unwrap(), None);

    assert!(is_oauth_secret_key(OAUTH_STATE_KEY));
    assert!(is_oauth_secret_key("chatgpt_oauth"));
    assert!(!is_oauth_secret_key(&key_name));
    assert_eq!(canonical_scope_hash(tmp.path()).len(), 64);
}

// ---------------------------------------------------------------------------
// 6. OAuth PKCE & CallbackListener tests
// ---------------------------------------------------------------------------
#[tokio::test]
async fn oauth_pkce_auth_request_and_loopback_callback() {
    let pkce = generate_pkce_pair();
    assert!(pkce.verifier.len() >= 43);
    assert_eq!(compute_s256_challenge(&pkce.verifier), pkce.challenge);

    let store = MemorySecretsStore::new();
    let req1 = build_authorization_request("http://127.0.0.1:4000/auth/callback", &store).unwrap();
    assert_eq!(req1.client_id, DYNAMIC_CLIENT_ID);
    assert!(req1.ext_agent_host_id.as_deref().unwrap().starts_with("urn:uuid:"));
    assert!(req1.auth_url.contains("code_challenge_method=S256"));
    assert!(req1.auth_url.contains("agent_name_hint=PoE2"));

    // Persist issued client_id -> second auth request reuses it without dynamic registration params.
    let mut state = load_oauth_state(&store).unwrap();
    state.client_id = Some("oaiapp_1234".into());
    save_oauth_state(&store, &state).unwrap();
    let req2 = build_authorization_request("http://127.0.0.1:4000/auth/callback", &store).unwrap();
    assert_eq!(req2.client_id, "oaiapp_1234");
    assert!(req2.ext_agent_host_id.is_none());

    // JWT display claims helper
    let payload_b64 = base64::Engine::encode(
        &base64::engine::general_purpose::URL_SAFE_NO_PAD,
        br#"{"email":"a@b.com","name":"Exile","sub":"u1"}"#,
    );
    let jwt = format!("hdr.{payload_b64}.sig");
    let acct = extract_account_info(Some(&jwt), None).unwrap();
    assert_eq!(acct.email.as_deref(), Some("a@b.com"));

    // End-to-end ephemeral loopback callback test
    let listener = CallbackListener::bind().await.unwrap();
    let redirect = listener.redirect_uri().to_string();
    let addr = redirect
        .trim_start_matches("http://")
        .split('/')
        .next()
        .unwrap()
        .to_string();

    let wait_task = tokio::spawn(async move {
        listener
            .wait_for_callback("expected-state", Duration::from_secs(5))
            .await
    });

    let mut client = TcpStream::connect(&addr).await.unwrap();
    client
        .write_all(
            b"GET /auth/callback?code=authcode99&state=expected-state&client_id=oaiapp_new HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n",
        )
        .await
        .unwrap();
    let mut resp = Vec::new();
    let _ = client.read_to_end(&mut resp).await;
    assert!(String::from_utf8_lossy(&resp).starts_with("HTTP/1.1 200 OK"));

    let cb = wait_task.await.unwrap().unwrap();
    assert_eq!(cb.code, "authcode99");
    assert_eq!(cb.issued_client_id.as_deref(), Some("oaiapp_new"));
}

// ---------------------------------------------------------------------------
// 7. Backup (.p2f.zip) tests
// ---------------------------------------------------------------------------
#[test]
fn backup_export_preview_apply_and_secrets_never_leak_oauth() {
    let tmp = TempDir::new("backup");
    let zip_path = tmp.path().join("backup.p2f.zip");

    let src = UserStore::open_in_memory().unwrap();
    src.set_pref("lang", &json!("en")).unwrap();
    src.set_custom_logic("zh", "logic-zh").unwrap();
    src.set_unique_tag_entry("mageblood", &["belt".into()]).unwrap();
    src.save_tree_plan(&TreePlanRecord {
        id: "tree1".into(),
        is_active: true,
        name: "Starter".into(),
        data_json: json!({"allocated": [10]}),
        updated_at: 1,
    })
    .unwrap();
    src.save_build(
        &BuildRecord {
            id: "b1".into(),
            note: "note".into(),
            source_kind: "pob".into(),
            source_label: "PoB2".into(),
            source_key: "pob:b1".into(),
            pob_original: Some("orig".into()),
            pob_current: Some("curr".into()),
            squire_text: None,
            compact_snapshot_json: None,
            revision: 1,
            updated_at: 1,
        },
        None,
    )
    .unwrap();
    src.save_conversation(&ConversationWithMessages {
        conversation: ConversationRecord {
            id: "conv1".into(),
            title: "Build Q&A".into(),
            updated_at: 1,
            meta_json: json!({}),
        },
        messages: vec![MessageRecord {
            id: "m1".into(),
            conv_id: "conv1".into(),
            seq: 1,
            payload_json: json!({"role": "user", "content": "dps?"}),
        }],
    })
    .unwrap();

    let src_secrets = MemorySecretsStore::new();
    src_secrets.set(&provider_api_key_name("openai"), "sk-real-key").unwrap();
    src_secrets.set(OAUTH_STATE_KEY, r#"{"refresh_token":"super-secret-oauth"}"#).unwrap();

    let manifest = export_bundle(
        &src,
        Some(&src_secrets),
        &zip_path,
        &ExportOptions {
            include_secrets: true,
            secrets_passphrase: Some("backup-pass".into()),
            // Use reduced iterations for unit test speed; production default is 600_000.
            pbkdf2_iterations: 1_000,
            ..ExportOptions::default()
        },
    )
    .unwrap();
    assert_eq!(manifest.format, BUNDLE_FORMAT);
    assert_eq!(manifest.schema_version, BUNDLE_SCHEMA_VERSION);
    assert!(manifest.encrypted);
    assert_eq!(manifest.counts.builds, 1);

    // Phase 1 dry-run preview into store with conflicting build & tag
    let dst = UserStore::open_in_memory().unwrap();
    dst.set_unique_tag_entry("mageblood", &["existing".into()]).unwrap();
    dst.save_build(
        &BuildRecord {
            id: "b1".into(),
            note: "existing".into(),
            source_kind: "pob".into(),
            source_label: "PoB2".into(),
            source_key: "pob:b1".into(),
            pob_original: None,
            pob_current: Some("old".into()),
            squire_text: None,
            compact_snapshot_json: None,
            revision: 1,
            updated_at: 1,
        },
        None,
    )
    .unwrap();

    let preview = preview_import(&zip_path, &dst).unwrap();
    assert!(preview.has_encrypted_secrets);
    assert_eq!(preview.conflicting_build_ids, vec!["b1".to_string()]);
    assert!(preview.has_unique_tags_conflict);

    // Phase 2 apply with keep_both + merge_union
    let dst_secrets = MemorySecretsStore::new();
    let policy = ConflictPolicy::default();
    let report = apply_import(&zip_path, &dst, Some(&dst_secrets), &policy, Some("backup-pass"))
        .unwrap();
    assert_eq!(report.builds_imported, 1);
    assert_eq!(dst.list_builds().unwrap().len(), 2);
    assert_eq!(
        dst.get_unique_tags().unwrap()["mageblood"],
        vec!["existing".to_string(), "belt".to_string()]
    );
    assert_eq!(
        dst_secrets.get(&provider_api_key_name("openai")).unwrap().as_deref(),
        Some("sk-real-key")
    );
    // OAuth token MUST NOT have been exported or imported.
    assert_eq!(dst_secrets.get(OAUTH_STATE_KEY).unwrap(), None);

    // Verify wrong passphrase rejected
    let dst2 = UserStore::open_in_memory().unwrap();
    let dst2_secrets = MemorySecretsStore::new();
    assert!(apply_import(&zip_path, &dst2, Some(&dst2_secrets), &policy, Some("wrong")).is_err());

    // Default PBKDF2 constant check
    assert_eq!(PBKDF2_ITERATIONS, 600_000);
}

#[test]
fn backup_rejects_zip_slip_symlink_and_tampered_checksum() {
    assert!(validate_zip_entry_path("../evil.json").is_err());
    assert!(validate_zip_entry_path("/abs/evil.json").is_err());
    assert!(validate_zip_entry_path("builds\\evil.json").is_err());
    assert!(validate_zip_entry_path("C:evil.json").is_err());
    assert!(validate_zip_entry_path("builds/CON.txt").is_err());
    assert!(validate_zip_entry_path("builds/ok.json").is_ok());

    let tmp = TempDir::new("backup-sec");

    // 1. Zip-slip entry inside real archive
    let slip_zip = tmp.path().join("slip.p2f.zip");
    {
        let mut zw = ZipWriter::new(File::create(&slip_zip).unwrap());
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        zw.start_file("../escape.txt", opts).unwrap();
        zw.write_all(b"boom").unwrap();
        zw.finish().unwrap();
    }
    assert!(read_bundle_verified(&slip_zip).is_err());

    // 2. Tampered file checksum mismatch
    let bad_hash_zip = tmp.path().join("badhash.p2f.zip");
    {
        let manifest = json!({
            "format": BUNDLE_FORMAT,
            "schema_version": 1,
            "created_at": "2026-01-01T00:00:00Z",
            "source_app": "desktop",
            "app_version": "2.0.0",
            "encrypted": false,
            "counts": {
                "builds": 0, "trees": 0, "conversations": 0,
                "unique_tags": 0, "has_custom_logic": false, "has_settings": true
            },
            "checksums": {
                "settings.json": "0000000000000000000000000000000000000000000000000000000000000000"
            }
        });
        let mut zw = ZipWriter::new(File::create(&bad_hash_zip).unwrap());
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        zw.start_file("manifest.json", opts).unwrap();
        zw.write_all(manifest.to_string().as_bytes()).unwrap();
        zw.start_file("settings.json", opts).unwrap();
        zw.write_all(b"{}").unwrap();
        zw.finish().unwrap();
    }
    assert!(read_bundle_verified(&bad_hash_zip).is_err());

    // 3. Symlink entry rejected
    let sym_zip = tmp.path().join("symlink.p2f.zip");
    {
        let mut zw = ZipWriter::new(File::create(&sym_zip).unwrap());
        let opts = SimpleFileOptions::default()
            .compression_method(CompressionMethod::Stored)
            .unix_permissions(0o120_777);
        zw.start_file("link.json", opts).unwrap();
        zw.write_all(b"/etc/passwd").unwrap();
        zw.finish().unwrap();
    }
    assert!(read_bundle_verified(&sym_zip).is_err());

    // 4. Zip bomb (>100 MiB uncompressed) rejected
    let bomb_zip = tmp.path().join("bomb.p2f.zip");
    {
        let manifest = json!({
            "format": BUNDLE_FORMAT,
            "schema_version": 1,
            "created_at": "2026-01-01T00:00:00Z",
            "source_app": "desktop",
            "app_version": "2.0.0",
            "encrypted": false,
            "counts": {
                "builds": 0, "trees": 0, "conversations": 0,
                "unique_tags": 0, "has_custom_logic": false, "has_settings": false
            },
            "checksums": {}
        });
        let mut zw = ZipWriter::new(File::create(&bomb_zip).unwrap());
        let opts = SimpleFileOptions::default()
            .compression_method(CompressionMethod::Deflated)
            .large_file(true);
        zw.start_file("manifest.json", opts).unwrap();
        zw.write_all(manifest.to_string().as_bytes()).unwrap();
        zw.start_file("custom_logic/zh.md", opts).unwrap();
        let chunk = vec![b'a'; 1024 * 1024];
        for _ in 0..101 {
            zw.write_all(&chunk).unwrap();
        }
        zw.finish().unwrap();
    }
    assert!(read_bundle_verified(&bomb_zip).is_err());
}

#[test]
fn backup_import_filters_injected_oauth_secret() {
    let tmp = TempDir::new("backup-oauth-filter");
    let zip_path = tmp.path().join("crafted.p2f.zip");

    let mut crafted = BTreeMap::new();
    crafted.insert(provider_api_key_name("openai"), "sk-ok".to_string());
    crafted.insert(OAUTH_STATE_KEY.to_string(), r#"{"refresh_token":"evil"}"#.to_string());
    let env = encrypt_secrets_envelope(&crafted, "pw", 1_000).unwrap();
    let env_bytes = serde_json::to_vec(&env).unwrap();

    let mut h = <sha2::Sha256 as sha2::Digest>::new();
    sha2::Digest::update(&mut h, &env_bytes);
    let env_hash = hex::encode(sha2::Digest::finalize(h));

    let manifest = json!({
        "format": BUNDLE_FORMAT,
        "schema_version": 1,
        "created_at": "2026-01-01T00:00:00Z",
        "source_app": "desktop",
        "app_version": "2.0.0",
        "encrypted": true,
        "counts": {
            "builds": 0, "trees": 0, "conversations": 0,
            "unique_tags": 0, "has_custom_logic": false, "has_settings": false
        },
        "checksums": {
            "secrets.enc.json": env_hash
        }
    });

    {
        let mut zw = ZipWriter::new(File::create(&zip_path).unwrap());
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        zw.start_file("manifest.json", opts).unwrap();
        zw.write_all(manifest.to_string().as_bytes()).unwrap();
        zw.start_file("secrets.enc.json", opts).unwrap();
        zw.write_all(&env_bytes).unwrap();
        zw.finish().unwrap();
    }

    let store = UserStore::open_in_memory().unwrap();
    let secrets = MemorySecretsStore::new();
    let report = apply_import(&zip_path, &store, Some(&secrets), &ConflictPolicy::default(), Some("pw")).unwrap();
    assert_eq!(report.secrets_imported, 1);
    assert_eq!(report.secrets_oauth_filtered, 1);
    assert_eq!(secrets.get(&provider_api_key_name("openai")).unwrap().as_deref(), Some("sk-ok"));
    assert_eq!(secrets.get(OAUTH_STATE_KEY).unwrap(), None);
}

#[tokio::test]
async fn oauth_callback_rejects_state_mismatch() {
    let listener = CallbackListener::bind().await.unwrap();
    let redirect = listener.redirect_uri().to_string();
    let addr = redirect
        .trim_start_matches("http://")
        .split('/')
        .next()
        .unwrap()
        .to_string();

    let wait_task = tokio::spawn(async move {
        listener
            .wait_for_callback("real-state", Duration::from_secs(5))
            .await
    });

    let mut client = TcpStream::connect(&addr).await.unwrap();
    client
        .write_all(b"GET /auth/callback?code=abc&state=wrong-state HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
        .await
        .unwrap();
    let mut resp = Vec::new();
    let _ = client.read_to_end(&mut resp).await;
    assert!(String::from_utf8_lossy(&resp).starts_with("HTTP/1.1 400"));
    assert!(wait_task.await.unwrap().is_err());
}

// ---------------------------------------------------------------------------
// 8. Legacy 0.4.x import tests
// ---------------------------------------------------------------------------
#[test]
fn import_legacy_converts_db_files_and_browser_dump() {
    let tmp = TempDir::new("legacy");
    let ud = tmp.path().join("userdata");
    fs::create_dir_all(&ud).unwrap();

    // Synthetic 0.4.x p2f.db (`cards` table)
    {
        let conn = Connection::open(ud.join("p2f.db")).unwrap();
        conn.execute(
            "CREATE TABLE cards(id TEXT PRIMARY KEY, updated INTEGER, summary TEXT, body TEXT)",
            [],
        )
        .unwrap();
        let pob_card = json!({
            "id": "card-pob",
            "note": "league starter",
            "squire_text": "squire note",
            "pob_code": "eNpTestPoB",
            "updated_at": 1700000001,
            "prompt": "stale prompt should be stripped",
            "checks": [{"code": "stale"}],
            "snapshot": {
                "source": "pob",
                "source_label": "PoB2",
                "prompt": "nested stale prompt",
                "checks": ["stale"]
            }
        });
        let wegame_card = json!({
            "id": "card-wg",
            "note": "wegame build",
            "updated_at": 1700000002,
            "snapshot": {
                "source": "wegame",
                "source_label": "WeGame 分享",
                "character": {"level": 90},
                "stats": {"life": 3000}
            }
        });
        conn.execute(
            "INSERT INTO cards VALUES(?1,?2,?3,?4)",
            params!["card-pob", 1700000001i64, "{}", pob_card.to_string()],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO cards VALUES(?1,?2,?3,?4)",
            params!["card-wg", 1700000002i64, "{}", wegame_card.to_string()],
        )
        .unwrap();
    }

    fs::write(
        ud.join("runtime_settings.json"),
        json!({"lang": "zh", "openai_api_key": "sk-must-not-export"}).to_string(),
    )
    .unwrap();
    fs::write(
        ud.join("planner_tree_state.json"),
        json!({"id": "plan-legacy", "name": "Crit Bow", "allocated": [1, 2, 3]}).to_string(),
    )
    .unwrap();
    fs::write(
        ud.join("unique_tags.json"),
        json!({"ingenuity": ["belt", "bis"]}).to_string(),
    )
    .unwrap();
    fs::write(ud.join("custom_logic.md"), "# 中文规则").unwrap();
    fs::write(ud.join("custom_logic.en.md"), "# English rules").unwrap();

    let browser_json = tmp.path().join("localStorage.json");
    fs::write(
        &browser_json,
        json!({
            "localStorage": {
                "conversations": serde_json::to_string(&json!([{
                    "id": "old-conv-1",
                    "title": "Old Chat",
                    "updatedAt": 1700000003,
                    "messages": [{"id": "om1", "role": "user", "content": "hello"}]
                }])).unwrap()
            }
        })
        .to_string(),
    )
    .unwrap();

    let out_zip = tmp.path().join("migrated.p2f.zip");
    let report = import_legacy(&ud, Some(&browser_json), &out_zip).unwrap();
    assert_eq!(report.builds_imported, 2);
    assert_eq!(report.builds_stripped_prompts, 1);
    assert_eq!(report.trees_imported, 1);
    assert_eq!(report.unique_tags_imported, 1);
    assert_eq!(report.conversations_imported, 1);
    assert!(report.settings_imported);
    assert!(report.custom_logic_langs.contains(&"zh".to_string()));
    assert!(report.custom_logic_langs.contains(&"en".to_string()));

    // Verify imported contents in fresh UserStore
    let verified = read_bundle_verified(&out_zip).unwrap();
    assert_eq!(verified.manifest.source_app, "migrate-v0");
    assert!(!verified
        .settings
        .as_ref()
        .unwrap()
        .contains_key("openai_api_key"));

    let pob = verified.builds.iter().find(|b| b.id == "card-pob").unwrap();
    assert_eq!(pob.note, "league starter");
    assert_eq!(pob.squire_text.as_deref(), Some("squire note"));
    assert_eq!(pob.pob_current.as_deref(), Some("eNpTestPoB"));
    let pob_snap = pob.compact_snapshot_json.as_ref().unwrap();
    assert!(pob_snap.get("prompt").is_none());
    assert!(pob_snap.get("checks").is_none());

    let wg = verified.builds.iter().find(|b| b.id == "card-wg").unwrap();
    assert_eq!(
        wg.compact_snapshot_json.as_ref().unwrap()["stats"]["life"],
        3000
    );
}

// ---------------------------------------------------------------------------
// 9. Signed DataPack manager tests
// ---------------------------------------------------------------------------
#[test]
fn packs_sign_verify_tamper_reject_swap_rollback_and_seed() {
    let tmp = TempDir::new("packs");
    let packs_root = tmp.path().join("packs");
    let seed_dir = tmp.path().join("seed_src");
    let v1_dir = tmp.path().join("v1_src");
    let v2_dir = tmp.path().join("v2_src");
    fs::create_dir_all(&seed_dir).unwrap();
    fs::create_dir_all(&v1_dir).unwrap();
    fs::create_dir_all(&v2_dir).unwrap();

    fs::write(seed_dir.join("core.sqlite"), b"seed-db").unwrap();
    fs::write(v1_dir.join("core.sqlite"), b"pack-v1-db").unwrap();
    fs::write(v2_dir.join("core.sqlite"), b"pack-v2-db").unwrap();

    let mut seed = [0u8; 32];
    seed[0] = 42;
    let signing_key = SigningKey::from_bytes(&seed);
    let verifying_key = signing_key.verifying_key();

    let mgr = PackManager::new(&packs_root, verifying_key);

    // Hydrate seed pack (idempotent on second call)
    let seed_ptr = mgr.hydrate_seed_pack(&seed_dir, None).unwrap();
    assert_eq!(seed_ptr.pack_id, "seed");
    let seed_ptr2 = mgr.hydrate_seed_pack(&seed_dir, None).unwrap();
    assert_eq!(seed_ptr2.pack_id, "seed");

    // Sign & activate pack A
    let m1 = build_pack_manifest(&v1_dir, "pack-2026-01", "1.0.0").unwrap();
    let s1 = sign_pack_manifest(&m1, &signing_key).unwrap();
    let p1 = mgr.stage_and_activate(&v1_dir, &s1).unwrap();
    assert_eq!(p1.pack_id, "pack-2026-01");
    assert_eq!(p1.previous_pack_id.as_deref(), Some("seed"));

    // Sign & activate pack B
    let m2 = build_pack_manifest(&v2_dir, "pack-2026-02", "1.1.0").unwrap();
    let s2 = sign_pack_manifest(&m2, &signing_key).unwrap();
    let p2 = mgr.stage_and_activate(&v2_dir, &s2).unwrap();
    assert_eq!(p2.pack_id, "pack-2026-02");
    assert_eq!(p2.previous_pack_id.as_deref(), Some("pack-2026-01"));

    // Tampered file rejected
    fs::write(v2_dir.join("core.sqlite"), b"TAMPERED!!").unwrap();
    assert!(verify_pack_dir(&v2_dir, &s2, &verifying_key).is_err());

    // Tampered signature rejected
    let mut bad_sig = s1.clone();
    bad_sig.signature_hex = "00".repeat(64);
    assert!(verify_pack_dir(&v1_dir, &bad_sig, &verifying_key).is_err());

    // Rollback switches active.json cleanly back to pack-2026-01
    let rolled = mgr.rollback().unwrap();
    assert_eq!(rolled.pack_id, "pack-2026-01");
    assert_eq!(
        mgr.active_pack_dir().unwrap().unwrap(),
        packs_root.join("installed").join("pack-2026-01")
    );
}
