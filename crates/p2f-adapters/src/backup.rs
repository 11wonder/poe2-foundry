//! `.p2f.zip` backup archive codec matching `@p2f/backup-ts` schema v1.
//!
//! - Format: `"poe2-foundry-bundle"`, `schema_version: 1`
//! - Per-file SHA-256 checksums inside `manifest.json`
//! - Optional `secrets.enc.json` using PBKDF2-HMAC-SHA256 (600,000 iters) + AES-256-GCM
//! - NEVER exports or imports OAuth tokens
//! - Rejects zip-slip, symlinks, duplicate entries, and >100 MiB zip bombs
//! - Supports 2-phase `preview_import` (dry-run) and `apply_import`

use std::collections::{BTreeMap, HashSet};
use std::fs::File;
use std::io::{Read, Write};
use std::path::Path;

use aes_gcm::aead::rand_core::RngCore;
use aes_gcm::aead::{Aead, KeyInit, OsRng};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::engine::general_purpose::STANDARD as BASE64_STD;
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

use crate::error::{format_rfc3339_utc, random_uuid_v4, unix_now_secs, AdapterError, Result};
use crate::secrets::{atomic_write_file, is_oauth_secret_key, zeroize_bytes, SecretsStore};
use crate::user_store::{
    BuildRecord, ConversationWithMessages, ProviderRecord, TreePlanRecord, UserStore,
};

/// Bundle format constant matching `@p2f/backup-ts`.
pub const BUNDLE_FORMAT: &str = "poe2-foundry-bundle";

/// Bundle schema version matching `@p2f/backup-ts`.
pub const BUNDLE_SCHEMA_VERSION: u32 = 1;

/// Maximum total uncompressed size accepted when reading a bundle (100 MiB).
pub const MAX_BUNDLE_UNCOMPRESSED_BYTES: u64 = 100 * 1024 * 1024;

/// Maximum number of ZIP entries accepted when reading a bundle.
pub const MAX_BUNDLE_ENTRIES: usize = 10_000;

/// Default PBKDF2-HMAC-SHA256 iteration count for `secrets.enc.json`.
pub const PBKDF2_ITERATIONS: u32 = 600_000;

/// Canonical bundle file paths matching `@p2f/backup-ts`.
pub mod bundle_paths {
    pub const MANIFEST: &str = "manifest.json";
    pub const SETTINGS: &str = "settings.json";
    pub const PROVIDERS: &str = "providers.json";
    pub const UNIQUE_TAGS: &str = "unique_tags.json";
    pub const SECRETS_ENC: &str = "secrets.enc.json";
    pub const CUSTOM_LOGIC_PREFIX: &str = "custom_logic/";
    pub const TREES_PREFIX: &str = "trees/";
    pub const BUILDS_PREFIX: &str = "builds/";
    pub const CONVERSATIONS_PREFIX: &str = "conversations/";
}

/// Counts stored inside `manifest.json`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct BundleCounts {
    pub builds: usize,
    pub trees: usize,
    pub conversations: usize,
    pub unique_tags: usize,
    pub has_custom_logic: bool,
    pub has_settings: bool,
}

/// Bundle manifest matching `@p2f/backup-ts` `BackupManifest`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BundleManifest {
    pub format: String,
    pub schema_version: u32,
    pub created_at: String,
    pub source_app: String,
    pub app_version: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data_version: Option<String>,
    pub encrypted: bool,
    pub counts: BundleCounts,
    #[serde(default)]
    pub checksums: BTreeMap<String, String>,
}

/// Encrypted secrets payload stored in `secrets.enc.json`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EncryptedSecretsEnvelope {
    pub format: String,
    pub schema_version: u32,
    pub kdf: String,
    pub iterations: u32,
    pub cipher: String,
    pub salt_b64: String,
    pub nonce_b64: String,
    pub ciphertext_b64: String,
}

/// Conflict resolution mode matching `@p2f/backup-ts`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConflictMode {
    Skip,
    Overwrite,
    KeepBoth,
    MergeUnion,
}

/// Per-entity conflict resolution policy matching `@p2f/backup-ts` `ConflictPolicy`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ConflictPolicy {
    pub builds: ConflictMode,
    pub trees: ConflictMode,
    pub conversations: ConflictMode,
    pub settings: ConflictMode,
    #[serde(rename = "uniqueTags")]
    pub unique_tags: ConflictMode,
    #[serde(rename = "customLogic")]
    pub custom_logic: ConflictMode,
}

impl Default for ConflictPolicy {
    fn default() -> Self {
        Self {
            builds: ConflictMode::KeepBoth,
            trees: ConflictMode::KeepBoth,
            conversations: ConflictMode::KeepBoth,
            settings: ConflictMode::Overwrite,
            unique_tags: ConflictMode::MergeUnion,
            custom_logic: ConflictMode::KeepBoth,
        }
    }
}

/// Full in-memory representation of a `.p2f.zip` bundle.
#[derive(Debug, Clone, Default)]
pub struct BundleData {
    pub source_app: String,
    pub app_version: String,
    pub data_version: Option<String>,
    pub settings: Option<BTreeMap<String, Value>>,
    pub providers: Vec<ProviderRecord>,
    pub unique_tags: BTreeMap<String, Vec<String>>,
    pub custom_logic: BTreeMap<String, String>,
    pub trees: Vec<TreePlanRecord>,
    pub builds: Vec<BuildRecord>,
    pub conversations: Vec<ConversationWithMessages>,
    /// Optional non-OAuth secrets to encrypt into `secrets.enc.json`.
    pub secrets: Option<BTreeMap<String, String>>,
}

/// Options for exporting a `UserStore` into `.p2f.zip`.
#[derive(Debug, Clone)]
pub struct ExportOptions {
    pub source_app: String,
    pub app_version: String,
    pub data_version: Option<String>,
    pub include_secrets: bool,
    pub secrets_passphrase: Option<String>,
    pub pbkdf2_iterations: u32,
}

impl Default for ExportOptions {
    fn default() -> Self {
        Self {
            source_app: "desktop".to_string(),
            app_version: env!("CARGO_PKG_VERSION").to_string(),
            data_version: None,
            include_secrets: false,
            secrets_passphrase: None,
            pbkdf2_iterations: PBKDF2_ITERATIONS,
        }
    }
}

/// Dry-run preview produced by phase 1 (`preview_import`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImportPreview {
    pub manifest: BundleManifest,
    pub has_encrypted_secrets: bool,
    pub conflicting_build_ids: Vec<String>,
    pub conflicting_tree_ids: Vec<String>,
    pub conflicting_conversation_ids: Vec<String>,
    pub conflicting_custom_logic_langs: Vec<String>,
    pub has_settings_conflict: bool,
    pub has_unique_tags_conflict: bool,
    pub provider_count: usize,
}

/// Summary returned by phase 2 (`apply_import`).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ImportReport {
    pub builds_imported: usize,
    pub builds_skipped: usize,
    pub trees_imported: usize,
    pub trees_skipped: usize,
    pub conversations_imported: usize,
    pub conversations_skipped: usize,
    pub providers_imported: usize,
    pub custom_logic_imported: usize,
    pub custom_logic_skipped: usize,
    pub settings_imported: bool,
    pub unique_tags_updated: usize,
    pub secrets_imported: usize,
    pub secrets_oauth_filtered: usize,
}

/// Parsed and checksum-verified bundle contents (with `secrets.enc.json` kept encrypted until needed).
pub struct VerifiedBundle {
    pub manifest: BundleManifest,
    pub settings: Option<BTreeMap<String, Value>>,
    pub providers: Vec<ProviderRecord>,
    pub unique_tags: BTreeMap<String, Vec<String>>,
    pub custom_logic: BTreeMap<String, String>,
    pub trees: Vec<TreePlanRecord>,
    pub builds: Vec<BuildRecord>,
    pub conversations: Vec<ConversationWithMessages>,
    pub encrypted_secrets: Option<EncryptedSecretsEnvelope>,
}

/// Export a `UserStore` (and optional non-OAuth secrets from `SecretsStore`) into a `.p2f.zip`.
pub fn export_bundle(
    store: &UserStore,
    secrets_store: Option<&dyn SecretsStore>,
    out_path: &Path,
    opts: &ExportOptions,
) -> Result<BundleManifest> {
    let snap = store.export_snapshot()?;
    let secrets = if opts.include_secrets {
        let Some(pass) = opts.secrets_passphrase.as_deref().filter(|s| !s.is_empty()) else {
            return Err(AdapterError::Validation(
                "secrets_passphrase is required when include_secrets is true".to_string(),
            ));
        };
        let _ = pass;
        let mut map = BTreeMap::new();
        if let Some(ss) = secrets_store {
            for key in ss.list_keys()? {
                // CRITICAL: NEVER export OAuth tokens in backup archives.
                if is_oauth_secret_key(&key) {
                    continue;
                }
                if let Some(val) = ss.get(&key)? {
                    map.insert(key, val);
                }
            }
        }
        Some(map)
    } else {
        None
    };

    let data = BundleData {
        source_app: opts.source_app.clone(),
        app_version: opts.app_version.clone(),
        data_version: opts.data_version.clone(),
        settings: (!snap.prefs.is_empty()).then_some(snap.prefs),
        providers: snap.ai_providers,
        unique_tags: snap.unique_tags,
        custom_logic: snap.custom_logic,
        trees: snap.tree_plans,
        builds: snap.builds,
        conversations: snap.conversations,
        secrets,
    };

    export_bundle_from_data(
        &data,
        out_path,
        opts.secrets_passphrase.as_deref(),
        Some(opts.pbkdf2_iterations),
    )
}

/// Export a `BundleData` payload into a validated `.p2f.zip` archive.
pub fn export_bundle_from_data(
    data: &BundleData,
    out_path: &Path,
    secrets_passphrase: Option<&str>,
    pbkdf2_iterations: Option<u32>,
) -> Result<BundleManifest> {
    let mut files: BTreeMap<String, Vec<u8>> = BTreeMap::new();

    if let Some(settings) = &data.settings {
        let mut obj = Map::new();
        for (k, v) in settings {
            obj.insert(k.clone(), v.clone());
        }
        files.insert(
            bundle_paths::SETTINGS.to_string(),
            serde_json::to_vec_pretty(&Value::Object(obj))?,
        );
    }

    if !data.providers.is_empty() {
        files.insert(
            bundle_paths::PROVIDERS.to_string(),
            serde_json::to_vec_pretty(&data.providers)?,
        );
    }

    if !data.unique_tags.is_empty() {
        files.insert(
            bundle_paths::UNIQUE_TAGS.to_string(),
            serde_json::to_vec_pretty(&data.unique_tags)?,
        );
    }

    for (lang, content) in &data.custom_logic {
        let safe_lang = safe_segment(lang);
        files.insert(
            format!("{}{safe_lang}.md", bundle_paths::CUSTOM_LOGIC_PREFIX),
            content.as_bytes().to_vec(),
        );
    }

    let mut used_paths = HashSet::new();
    for tree in &data.trees {
        let seg = unique_safe_segment(&tree.id, bundle_paths::TREES_PREFIX, "json", &mut used_paths);
        files.insert(seg, serde_json::to_vec_pretty(tree)?);
    }
    for build in &data.builds {
        let seg = unique_safe_segment(&build.id, bundle_paths::BUILDS_PREFIX, "json", &mut used_paths);
        files.insert(seg, serde_json::to_vec_pretty(build)?);
    }
    for conv in &data.conversations {
        let seg = unique_safe_segment(
            &conv.conversation.id,
            bundle_paths::CONVERSATIONS_PREFIX,
            "json",
            &mut used_paths,
        );
        files.insert(seg, serde_json::to_vec_pretty(conv)?);
    }

    let mut encrypted = false;
    if let Some(secrets_map) = &data.secrets {
        let Some(pass) = secrets_passphrase.filter(|s| !s.is_empty()) else {
            return Err(AdapterError::Validation(
                "passphrase is required to encrypt secrets.enc.json".to_string(),
            ));
        };
        let filtered: BTreeMap<String, String> = secrets_map
            .iter()
            .filter(|(k, _)| !is_oauth_secret_key(k))
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();
        let iters = pbkdf2_iterations.unwrap_or(PBKDF2_ITERATIONS).max(1);
        let env = encrypt_secrets_envelope(&filtered, pass, iters)?;
        files.insert(
            bundle_paths::SECRETS_ENC.to_string(),
            serde_json::to_vec_pretty(&env)?,
        );
        encrypted = true;
    }

    let mut checksums = BTreeMap::new();
    for (path, bytes) in &files {
        validate_zip_entry_path(path)?;
        checksums.insert(path.clone(), sha256_hex(bytes));
    }

    let manifest = BundleManifest {
        format: BUNDLE_FORMAT.to_string(),
        schema_version: BUNDLE_SCHEMA_VERSION,
        created_at: format_rfc3339_utc(unix_now_secs()),
        source_app: if data.source_app.is_empty() {
            "desktop".to_string()
        } else {
            data.source_app.clone()
        },
        app_version: if data.app_version.is_empty() {
            env!("CARGO_PKG_VERSION").to_string()
        } else {
            data.app_version.clone()
        },
        data_version: data.data_version.clone(),
        encrypted,
        counts: BundleCounts {
            builds: data.builds.len(),
            trees: data.trees.len(),
            conversations: data.conversations.len(),
            unique_tags: data.unique_tags.len(),
            has_custom_logic: !data.custom_logic.is_empty(),
            has_settings: data.settings.is_some(),
        },
        checksums,
    };

    let manifest_bytes = serde_json::to_vec_pretty(&manifest)?;

    // Build archive in memory/temp file and rename atomically.
    let mut cursor = std::io::Cursor::new(Vec::<u8>::new());
    {
        let mut writer = ZipWriter::new(&mut cursor);
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        writer
            .start_file(bundle_paths::MANIFEST, options)
            .map_err(|e| AdapterError::Backup(e.to_string()))?;
        writer.write_all(&manifest_bytes)?;
        for (path, bytes) in &files {
            writer
                .start_file(path, options)
                .map_err(|e| AdapterError::Backup(e.to_string()))?;
            writer.write_all(bytes)?;
        }
        writer
            .finish()
            .map_err(|e| AdapterError::Backup(e.to_string()))?;
    }

    atomic_write_file(out_path, cursor.get_ref())?;
    Ok(manifest)
}

/// Read, security-validate, and checksum-verify a `.p2f.zip` archive.
pub fn read_bundle_verified(zip_path: &Path) -> Result<VerifiedBundle> {
    let file = File::open(zip_path)?;
    let mut archive =
        ZipArchive::new(file).map_err(|e| AdapterError::Backup(format!("invalid zip: {e}")))?;

    if archive.len() > MAX_BUNDLE_ENTRIES {
        return Err(AdapterError::Backup(format!(
            "archive contains too many entries ({} > {MAX_BUNDLE_ENTRIES})",
            archive.len()
        )));
    }

    let mut seen_lower = HashSet::new();
    let mut declared_total: u64 = 0;
    let mut actual_total: u64 = 0;
    let mut entries: BTreeMap<String, Vec<u8>> = BTreeMap::new();

    for i in 0..archive.len() {
        let entry = archive
            .by_index(i)
            .map_err(|e| AdapterError::Backup(e.to_string()))?;
        let raw_name = entry.name().to_string();

        if entry.is_dir() {
            continue;
        }
        if entry.is_symlink() || is_unix_symlink_mode(entry.unix_mode()) {
            return Err(AdapterError::Backup(format!(
                "symlink entry rejected: '{raw_name}'"
            )));
        }

        validate_zip_entry_path(&raw_name)?;
        if !seen_lower.insert(raw_name.to_ascii_lowercase()) {
            return Err(AdapterError::Backup(format!(
                "duplicate zip entry rejected: '{raw_name}'"
            )));
        }

        declared_total = declared_total.saturating_add(entry.size());
        if declared_total > MAX_BUNDLE_UNCOMPRESSED_BYTES {
            return Err(AdapterError::Backup(format!(
                "archive uncompressed size exceeds {MAX_BUNDLE_UNCOMPRESSED_BYTES} bytes"
            )));
        }

        let remaining = MAX_BUNDLE_UNCOMPRESSED_BYTES.saturating_sub(actual_total);
        let mut buf = Vec::new();
        entry
            .take(remaining.saturating_add(1))
            .read_to_end(&mut buf)?;
        actual_total = actual_total.saturating_add(buf.len() as u64);
        if actual_total > MAX_BUNDLE_UNCOMPRESSED_BYTES {
            return Err(AdapterError::Backup(format!(
                "archive actual uncompressed bytes exceed {MAX_BUNDLE_UNCOMPRESSED_BYTES} bytes"
            )));
        }
        entries.insert(raw_name, buf);
    }

    let manifest_bytes = entries
        .remove(bundle_paths::MANIFEST)
        .ok_or_else(|| AdapterError::Backup("missing manifest.json".to_string()))?;
    let manifest: BundleManifest = serde_json::from_slice(&manifest_bytes)
        .map_err(|e| AdapterError::Backup(format!("invalid manifest.json: {e}")))?;

    if manifest.format != BUNDLE_FORMAT {
        return Err(AdapterError::Backup(format!(
            "unsupported bundle format '{}'",
            manifest.format
        )));
    }
    if manifest.schema_version != BUNDLE_SCHEMA_VERSION {
        return Err(AdapterError::Backup(format!(
            "unsupported bundle schema_version {} (expected {BUNDLE_SCHEMA_VERSION})",
            manifest.schema_version
        )));
    }

    // Verify per-file SHA-256 checksums and reject unlisted files.
    for (path, expected_hash) in &manifest.checksums {
        let data = entries.get(path).ok_or_else(|| {
            AdapterError::Backup(format!("manifest references missing file '{path}'"))
        })?;
        let actual_hash = sha256_hex(data);
        if !actual_hash.eq_ignore_ascii_case(expected_hash) {
            return Err(AdapterError::Backup(format!(
                "checksum mismatch for '{path}': expected {expected_hash}, actual {actual_hash}"
            )));
        }
    }
    for path in entries.keys() {
        if !manifest.checksums.contains_key(path) {
            return Err(AdapterError::Backup(format!(
                "archive contains unlisted file '{path}' missing from manifest checksums"
            )));
        }
    }

    let mut settings = None;
    if let Some(bytes) = entries.remove(bundle_paths::SETTINGS) {
        let val: Value = serde_json::from_slice(&bytes)?;
        if let Value::Object(map) = val {
            let mut bm = BTreeMap::new();
            for (k, v) in map {
                bm.insert(k, v);
            }
            settings = Some(bm);
        }
    }

    let providers: Vec<ProviderRecord> = match entries.remove(bundle_paths::PROVIDERS) {
        Some(bytes) => serde_json::from_slice(&bytes)?,
        None => Vec::new(),
    };

    let unique_tags: BTreeMap<String, Vec<String>> = match entries.remove(bundle_paths::UNIQUE_TAGS) {
        Some(bytes) => serde_json::from_slice(&bytes)?,
        None => BTreeMap::new(),
    };

    let encrypted_secrets: Option<EncryptedSecretsEnvelope> =
        match entries.remove(bundle_paths::SECRETS_ENC) {
            Some(bytes) => Some(serde_json::from_slice(&bytes)?),
            None => None,
        };

    let mut custom_logic = BTreeMap::new();
    let mut trees = Vec::new();
    let mut builds = Vec::new();
    let mut conversations = Vec::new();

    for (path, bytes) in entries {
        if let Some(rest) = path.strip_prefix(bundle_paths::CUSTOM_LOGIC_PREFIX) {
            if let Some(lang) = rest.strip_suffix(".md") {
                custom_logic.insert(lang.to_string(), String::from_utf8_lossy(&bytes).into_owned());
            }
        } else if path.starts_with(bundle_paths::TREES_PREFIX) && path.ends_with(".json") {
            let rec: TreePlanRecord = serde_json::from_slice(&bytes)?;
            trees.push(rec);
        } else if path.starts_with(bundle_paths::BUILDS_PREFIX) && path.ends_with(".json") {
            let rec: BuildRecord = serde_json::from_slice(&bytes)?;
            builds.push(rec);
        } else if path.starts_with(bundle_paths::CONVERSATIONS_PREFIX) && path.ends_with(".json") {
            let rec: ConversationWithMessages = serde_json::from_slice(&bytes)?;
            conversations.push(rec);
        }
    }

    Ok(VerifiedBundle {
        manifest,
        settings,
        providers,
        unique_tags,
        custom_logic,
        trees,
        builds,
        conversations,
        encrypted_secrets,
    })
}

/// Phase 1: Dry-run import preview detecting conflicts without modifying the store.
pub fn preview_import(zip_path: &Path, store: &UserStore) -> Result<ImportPreview> {
    let bundle = read_bundle_verified(zip_path)?;
    let existing = store.export_snapshot()?;

    let existing_builds: HashSet<&str> = existing.builds.iter().map(|b| b.id.as_str()).collect();
    let existing_trees: HashSet<&str> = existing.tree_plans.iter().map(|t| t.id.as_str()).collect();
    let existing_convs: HashSet<&str> = existing
        .conversations
        .iter()
        .map(|c| c.conversation.id.as_str())
        .collect();

    let conflicting_build_ids = bundle
        .builds
        .iter()
        .filter(|b| existing_builds.contains(b.id.as_str()))
        .map(|b| b.id.clone())
        .collect();
    let conflicting_tree_ids = bundle
        .trees
        .iter()
        .filter(|t| existing_trees.contains(t.id.as_str()))
        .map(|t| t.id.clone())
        .collect();
    let conflicting_conversation_ids = bundle
        .conversations
        .iter()
        .filter(|c| existing_convs.contains(c.conversation.id.as_str()))
        .map(|c| c.conversation.id.clone())
        .collect();
    let conflicting_custom_logic_langs = bundle
        .custom_logic
        .keys()
        .filter(|lang| existing.custom_logic.contains_key(*lang))
        .cloned()
        .collect();

    Ok(ImportPreview {
        has_encrypted_secrets: bundle.encrypted_secrets.is_some(),
        has_settings_conflict: bundle.settings.is_some() && !existing.prefs.is_empty(),
        has_unique_tags_conflict: !bundle.unique_tags.is_empty() && !existing.unique_tags.is_empty(),
        provider_count: bundle.providers.len(),
        manifest: bundle.manifest,
        conflicting_build_ids,
        conflicting_tree_ids,
        conflicting_conversation_ids,
        conflicting_custom_logic_langs,
    })
}

/// Phase 2: Apply a verified `.p2f.zip` import using `policy` and optional secrets passphrase.
pub fn apply_import(
    zip_path: &Path,
    store: &UserStore,
    secrets_store: Option<&dyn SecretsStore>,
    policy: &ConflictPolicy,
    passphrase: Option<&str>,
) -> Result<ImportReport> {
    let bundle = read_bundle_verified(zip_path)?;
    let mut report = ImportReport::default();

    // Settings
    if let Some(settings) = &bundle.settings {
        let has_existing = !store.get_all_prefs()?.is_empty();
        if !has_existing || policy.settings != ConflictMode::Skip {
            store.set_prefs_batch(settings)?;
            report.settings_imported = true;
        }
    }

    // Providers
    for provider in &bundle.providers {
        store.upsert_provider(provider)?;
        report.providers_imported += 1;
    }

    // Unique tags
    if !bundle.unique_tags.is_empty() {
        match policy.unique_tags {
            ConflictMode::Skip => {}
            ConflictMode::Overwrite => {
                store.set_unique_tags(&bundle.unique_tags)?;
                report.unique_tags_updated = bundle.unique_tags.len();
            }
            ConflictMode::MergeUnion | ConflictMode::KeepBoth => {
                store.merge_unique_tags_union(&bundle.unique_tags)?;
                report.unique_tags_updated = bundle.unique_tags.len();
            }
        }
    }

    // Custom logic
    for (lang, content) in &bundle.custom_logic {
        let exists = store.get_custom_logic(lang)?.is_some();
        if !exists {
            store.set_custom_logic(lang, content)?;
            report.custom_logic_imported += 1;
        } else {
            match policy.custom_logic {
                ConflictMode::Skip => {
                    report.custom_logic_skipped += 1;
                }
                ConflictMode::Overwrite | ConflictMode::MergeUnion => {
                    store.set_custom_logic(lang, content)?;
                    report.custom_logic_imported += 1;
                }
                ConflictMode::KeepBoth => {
                    let alt_lang = format!("{lang}-imported-{}", &random_uuid_v4()[..8]);
                    store.set_custom_logic(&alt_lang, content)?;
                    report.custom_logic_imported += 1;
                }
            }
        }
    }

    // Trees
    for tree in &bundle.trees {
        let exists = store.get_tree_plan(&tree.id)?.is_some();
        if !exists {
            store.save_tree_plan(tree)?;
            report.trees_imported += 1;
        } else {
            match policy.trees {
                ConflictMode::Skip => report.trees_skipped += 1,
                ConflictMode::Overwrite | ConflictMode::MergeUnion => {
                    store.save_tree_plan(tree)?;
                    report.trees_imported += 1;
                }
                ConflictMode::KeepBoth => {
                    let mut copy = tree.clone();
                    copy.id = format!("{}-copy-{}", tree.id, &random_uuid_v4()[..8]);
                    copy.is_active = false;
                    copy.name = format!("{} (imported)", tree.name);
                    store.save_tree_plan(&copy)?;
                    report.trees_imported += 1;
                }
            }
        }
    }

    // Builds
    for build in &bundle.builds {
        let exists = store.get_build(&build.id)?.is_some();
        if !exists {
            store.save_build(build, None)?;
            report.builds_imported += 1;
        } else {
            match policy.builds {
                ConflictMode::Skip => report.builds_skipped += 1,
                ConflictMode::Overwrite | ConflictMode::MergeUnion => {
                    store.save_build(build, None)?;
                    report.builds_imported += 1;
                }
                ConflictMode::KeepBoth => {
                    let mut copy = build.clone();
                    copy.id = format!("{}-copy-{}", build.id, &random_uuid_v4()[..8]);
                    copy.revision = 1;
                    store.save_build(&copy, None)?;
                    report.builds_imported += 1;
                }
            }
        }
    }

    // Conversations
    for conv in &bundle.conversations {
        let exists = store.get_conversation(&conv.conversation.id)?.is_some();
        if !exists {
            store.save_conversation(conv)?;
            report.conversations_imported += 1;
        } else {
            match policy.conversations {
                ConflictMode::Skip => report.conversations_skipped += 1,
                ConflictMode::Overwrite | ConflictMode::MergeUnion => {
                    store.save_conversation(conv)?;
                    report.conversations_imported += 1;
                }
                ConflictMode::KeepBoth => {
                    let mut copy = conv.clone();
                    let new_id = format!("{}-copy-{}", conv.conversation.id, &random_uuid_v4()[..8]);
                    copy.conversation.id = new_id.clone();
                    copy.conversation.title = format!("{} (imported)", conv.conversation.title);
                    for m in &mut copy.messages {
                        m.conv_id = new_id.clone();
                        m.id = format!("{}-{}", m.id, &random_uuid_v4()[..8]);
                    }
                    store.save_conversation(&copy)?;
                    report.conversations_imported += 1;
                }
            }
        }
    }

    // Optional encrypted secrets (strictly skipping any OAuth keys).
    if let (Some(env), Some(ss)) = (&bundle.encrypted_secrets, secrets_store) {
        let pass = passphrase.filter(|s| !s.is_empty()).ok_or_else(|| {
            AdapterError::Validation(
                "passphrase is required to decrypt secrets.enc.json".to_string(),
            )
        })?;
        let secrets = decrypt_secrets_envelope(env, pass)?;
        for (k, v) in secrets {
            if is_oauth_secret_key(&k) {
                report.secrets_oauth_filtered += 1;
                continue;
            }
            ss.set(&k, &v)?;
            report.secrets_imported += 1;
        }
    }

    Ok(report)
}

/// Encrypt a secret map using PBKDF2-HMAC-SHA256 + AES-256-GCM.
pub fn encrypt_secrets_envelope(
    secrets: &BTreeMap<String, String>,
    passphrase: &str,
    iterations: u32,
) -> Result<EncryptedSecretsEnvelope> {
    let mut salt = [0u8; 16];
    let mut nonce = [0u8; 12];
    OsRng.fill_bytes(&mut salt);
    OsRng.fill_bytes(&mut nonce);

    let mut key = [0u8; 32];
    pbkdf2::pbkdf2_hmac::<Sha256>(passphrase.as_bytes(), &salt, iterations, &mut key);
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|e| AdapterError::Crypto(e.to_string()))?;
    let mut plaintext = serde_json::to_vec(secrets)?;
    let ciphertext = cipher
        .encrypt(Nonce::from_slice(&nonce), plaintext.as_slice())
        .map_err(|e| AdapterError::Crypto(e.to_string()))?;
    zeroize_bytes(&mut plaintext);
    zeroize_bytes(&mut key);

    Ok(EncryptedSecretsEnvelope {
        format: "p2f-secrets-envelope".to_string(),
        schema_version: 1,
        kdf: "pbkdf2-hmac-sha256".to_string(),
        iterations,
        cipher: "aes-256-gcm".to_string(),
        salt_b64: BASE64_STD.encode(salt),
        nonce_b64: BASE64_STD.encode(nonce),
        ciphertext_b64: BASE64_STD.encode(ciphertext),
    })
}

/// Decrypt an `EncryptedSecretsEnvelope` using PBKDF2-HMAC-SHA256 + AES-256-GCM.
pub fn decrypt_secrets_envelope(
    env: &EncryptedSecretsEnvelope,
    passphrase: &str,
) -> Result<BTreeMap<String, String>> {
    if env.format != "p2f-secrets-envelope" || env.schema_version != 1 {
        return Err(AdapterError::Crypto(format!(
            "unsupported secrets envelope '{}' v{}",
            env.format, env.schema_version
        )));
    }
    if env.kdf != "pbkdf2-hmac-sha256" || env.cipher != "aes-256-gcm" {
        return Err(AdapterError::Crypto(format!(
            "unsupported secrets envelope algorithms kdf={} cipher={}",
            env.kdf, env.cipher
        )));
    }
    if env.iterations == 0 {
        return Err(AdapterError::Crypto("PBKDF2 iterations must be > 0".to_string()));
    }
    let salt = BASE64_STD
        .decode(&env.salt_b64)
        .map_err(|e| AdapterError::Crypto(format!("invalid salt: {e}")))?;
    let nonce = BASE64_STD
        .decode(&env.nonce_b64)
        .map_err(|e| AdapterError::Crypto(format!("invalid nonce: {e}")))?;
    if nonce.len() != 12 {
        return Err(AdapterError::Crypto("AES-GCM nonce must be 12 bytes".to_string()));
    }
    let ciphertext = BASE64_STD
        .decode(&env.ciphertext_b64)
        .map_err(|e| AdapterError::Crypto(format!("invalid ciphertext: {e}")))?;

    let mut key = [0u8; 32];
    pbkdf2::pbkdf2_hmac::<Sha256>(passphrase.as_bytes(), &salt, env.iterations, &mut key);
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|e| AdapterError::Crypto(e.to_string()))?;
    let mut plaintext = cipher
        .decrypt(Nonce::from_slice(&nonce), ciphertext.as_slice())
        .map_err(|_| AdapterError::Crypto("wrong backup passphrase or corrupted secrets".to_string()))?;
    zeroize_bytes(&mut key);

    let decoded: BTreeMap<String, String> = serde_json::from_slice(&plaintext)
        .map_err(|e| AdapterError::Crypto(format!("invalid decrypted secrets JSON: {e}")))?;
    zeroize_bytes(&mut plaintext);
    Ok(decoded)
}

/// Validate a ZIP entry path against zip-slip, backslashes, drive letters, and reserved names.
pub fn validate_zip_entry_path(name: &str) -> Result<()> {
    if name.is_empty()
        || name.starts_with('/')
        || name.starts_with('\\')
        || name.contains('\\')
        || name.contains('\0')
        || name.contains(':')
    {
        return Err(AdapterError::Backup(format!(
            "unsafe zip entry path rejected: '{name}'"
        )));
    }
    for part in name.split('/') {
        if part.is_empty()
            || part == "."
            || part == ".."
            || part.ends_with(' ')
            || part.ends_with('.')
        {
            return Err(AdapterError::Backup(format!(
                "unsafe zip entry path component '{part}' in '{name}'"
            )));
        }
        let upper = part
            .split('.')
            .next()
            .unwrap_or(part)
            .to_ascii_uppercase();
        if matches!(
            upper.as_str(),
            "CON"
                | "PRN"
                | "AUX"
                | "NUL"
                | "COM1"
                | "COM2"
                | "COM3"
                | "COM4"
                | "COM5"
                | "COM6"
                | "COM7"
                | "COM8"
                | "COM9"
                | "LPT1"
                | "LPT2"
                | "LPT3"
                | "LPT4"
                | "LPT5"
                | "LPT6"
                | "LPT7"
                | "LPT8"
                | "LPT9"
        ) {
            return Err(AdapterError::Backup(format!(
                "Windows reserved filename '{part}' rejected in '{name}'"
            )));
        }
    }
    Ok(())
}

fn is_unix_symlink_mode(mode: Option<u32>) -> bool {
    const S_IFMT: u32 = 0o170_000;
    const S_IFLNK: u32 = 0o120_000;
    mode.is_some_and(|m| (m & S_IFMT) == S_IFLNK)
}

fn safe_segment(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    if cleaned.is_empty() {
        "item".to_string()
    } else {
        cleaned
    }
}

fn unique_safe_segment(
    raw_id: &str,
    prefix: &str,
    ext: &str,
    used: &mut HashSet<String>,
) -> String {
    let base = safe_segment(raw_id);
    let candidate = format!("{prefix}{base}.{ext}");
    if used.insert(candidate.to_ascii_lowercase()) {
        return candidate;
    }
    let hash = &sha256_hex(raw_id.as_bytes())[..10];
    let alt = format!("{prefix}{base}_{hash}.{ext}");
    used.insert(alt.to_ascii_lowercase());
    alt
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut h = Sha256::new();
    h.update(bytes);
    hex::encode(h.finalize())
}
