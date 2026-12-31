//! Shared desktop application state, DataPack discovery, single-instance lock,
//! secrets backend selection, and strict `p2f-pack://` media path resolution.

use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use p2f_adapters::{
    canonical_scope_hash, load_or_create_portable_key, resolve_data_dir, AppMode, FetchCache,
    KeyringSecretsStore, MemorySecretsStore, PackManager, PortableVaultStore, ResolvedDataDir,
    SecretsStore, SsrfPolicy as AdapterSsrfPolicy, UserStore, ACTIVE_POINTER_FILE, PORTABLE_KEY_FILE,
};
#[cfg(test)]
use p2f_adapters::DataDirSource;
use p2f_ai::{CancelToken, LlmProtocol, ProviderConfig, SsrfPolicy as AiSsrfPolicy};
use p2f_core::datapack::DataPack;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

/// Marker file indicating portable mode (use Argon2id+AES-256-GCM `vault.enc`).
pub const PORTABLE_MODE_FILE: &str = "portable.mode";

/// Single-instance lock file stored inside `<data_dir>`.
pub const INSTANCE_LOCK_FILE: &str = ".instance.lock";

/// SQLite user store filename inside `<data_dir>`.
pub const USER_DB_FILE: &str = "p2f.db";

/// Compute deterministic SHA-256 hex digest of a canonical data directory path.
pub fn data_dir_lock_key(data_dir: &Path) -> String {
    let canonical = fs::canonicalize(data_dir).unwrap_or_else(|_| data_dir.to_path_buf());
    let mut normalized = canonical.to_string_lossy().replace('\\', "/");
    if cfg!(windows) {
        normalized = normalized.to_ascii_lowercase();
    }
    let mut hasher = Sha256::new();
    hasher.update(normalized.as_bytes());
    hex::encode(hasher.finalize())
}

/// Exclusive process lock keyed by `sha256(canonical_data_dir)` inside `<data_dir>\.instance.lock`.
///
/// Prevents two desktop instances from corrupting the same `p2f.db` or `vault.enc`,
/// while allowing separate instances pointing to distinct `--data-dir` locations.
pub struct SingleInstanceGuard {
    lock_path: PathBuf,
    scope_hash: String,
    _file: File,
}

impl SingleInstanceGuard {
    pub fn acquire(data_dir: &Path) -> Result<Self, String> {
        fs::create_dir_all(data_dir)
            .map_err(|e| format!("failed to create data dir '{}': {e}", data_dir.display()))?;
        let scope_hash = data_dir_lock_key(data_dir);
        let lock_path = data_dir.join(INSTANCE_LOCK_FILE);

        let mut file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(&lock_path)
            .map_err(|e| format!("failed to open lock file '{}': {e}", lock_path.display()))?;

        file.try_lock().map_err(|err| {
            format!(
                "another PoE2 Foundry instance is already using data directory '{}' (lock {}): {err}",
                data_dir.display(),
                &scope_hash[..12]
            )
        })?;

        let meta = serde_json::json!({
            "pid": std::process::id(),
            "scope_hash": scope_hash,
        });
        let _ = file.set_len(0);
        let _ = writeln!(file, "{meta}");
        let _ = file.flush();

        Ok(Self {
            lock_path,
            scope_hash,
            _file: file,
        })
    }

    pub fn lock_path(&self) -> &Path {
        &self.lock_path
    }

    pub fn scope_hash(&self) -> &str {
        &self.scope_hash
    }
}

/// Active pack metadata descriptor returned by `p2f_packs_active_version`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PackPointerSummary {
    pub version: String,
    pub path: PathBuf,
}

/// Shared Tauri-managed state for the PoE2 Foundry desktop application.
pub struct DesktopState {
    pub data_dir: ResolvedDataDir,
    pub portable_mode: bool,
    pub pack: Option<Arc<DataPack>>,
    pub pack_dir: Option<PathBuf>,
    pub pack_error: Option<String>,
    pub user_store: Mutex<UserStore>,
    pub secrets: Arc<dyn SecretsStore>,
    pub secrets_backend: String,
    pub fetch_cache: Arc<FetchCache>,
    pub active_chats: Arc<Mutex<HashMap<String, CancelToken>>>,
    pub instance_lock: Option<Arc<SingleInstanceGuard>>,
}

impl DesktopState {
    /// Initialize desktop state using CLI `--data-dir` (if provided) and environment rules.
    pub fn initialize(cli_data_dir: Option<&Path>) -> Result<Self, String> {
        let data_dir = resolve_data_dir(AppMode::Desktop, cli_data_dir)
            .map_err(|e| format!("failed to resolve desktop data dir: {e}"))?;
        Self::open_at(data_dir, true)
    }

    /// Open desktop state rooted at a specific `ResolvedDataDir`.
    pub fn open_at(data_dir: ResolvedDataDir, acquire_lock: bool) -> Result<Self, String> {
        fs::create_dir_all(&data_dir.path).map_err(|e| {
            format!(
                "failed to create data directory '{}': {e}",
                data_dir.path.display()
            )
        })?;

        let instance_lock = if acquire_lock {
            Some(Arc::new(SingleInstanceGuard::acquire(&data_dir.path)?))
        } else {
            None
        };

        let portable_mode = data_dir.path.join(PORTABLE_MODE_FILE).is_file();
        let db_path = data_dir.path.join(USER_DB_FILE);
        let user_store = UserStore::open(&db_path)
            .map_err(|e| format!("failed to open user store '{}': {e}", db_path.display()))?;

        let (secrets, secrets_backend) = init_secrets_store(&data_dir.path, portable_mode);
        let (pack, pack_dir, pack_error) = discover_and_open_pack(&data_dir.path);

        if let Some(ref err) = pack_error {
            tracing::warn!("DataPack unavailable: {err}");
        }

        Ok(Self {
            data_dir,
            portable_mode,
            pack,
            pack_dir,
            pack_error,
            user_store: Mutex::new(user_store),
            secrets,
            secrets_backend,
            fetch_cache: Arc::new(FetchCache::new(128, Duration::from_secs(300))),
            active_chats: Arc::new(Mutex::new(HashMap::new())),
            instance_lock,
        })
    }

    /// Create an isolated in-memory desktop state for unit tests.
    #[cfg(test)]
    pub fn for_test(data_dir: PathBuf, pack_dir: Option<PathBuf>) -> Result<Self, String> {
        fs::create_dir_all(&data_dir).map_err(|e| e.to_string())?;
        let portable_mode = data_dir.join(PORTABLE_MODE_FILE).is_file();
        let user_store = UserStore::open(&data_dir.join(USER_DB_FILE)).map_err(|e| e.to_string())?;
        let (pack, resolved_pack_dir, pack_error) = match pack_dir {
            Some(dir) => match DataPack::open(&dir) {
                Ok(p) => (Some(Arc::new(p)), Some(dir), None),
                Err(e) => (None, None, Some(e.to_string())),
            },
            None => (None, None, Some("no DataPack configured for test".to_string())),
        };
        Ok(Self {
            data_dir: ResolvedDataDir {
                path: data_dir,
                source: DataDirSource::CliFlag,
                fallback_reason: None,
            },
            portable_mode,
            pack,
            pack_dir: resolved_pack_dir,
            pack_error,
            user_store: Mutex::new(user_store),
            secrets: Arc::new(MemorySecretsStore::new()),
            secrets_backend: "memory".to_string(),
            fetch_cache: Arc::new(FetchCache::new(16, Duration::from_secs(60))),
            active_chats: Arc::new(Mutex::new(HashMap::new())),
            instance_lock: None,
        })
    }

    /// Borrow the loaded DataPack or return a descriptive actionable error.
    pub fn require_pack(&self) -> Result<Arc<DataPack>, String> {
        if let Some(ref pack) = self.pack {
            return Ok(Arc::clone(pack));
        }
        Err(self.pack_error.clone().unwrap_or_else(|| {
            format!(
                "No DataPack found under '{}'. Place a compiled pack in packs/<version>/ or reinstall.",
                self.data_dir.path.join("packs").display()
            )
        }))
    }

    /// Lock the SQLite user store.
    pub fn lock_store(&self) -> Result<std::sync::MutexGuard<'_, UserStore>, String> {
        self.user_store
            .lock()
            .map_err(|_| "user store mutex poisoned".to_string())
    }

    /// Desktop outbound SSRF policy: allows loopback so local Ollama / LM Studio works natively.
    pub fn ai_ssrf_policy(&self) -> AiSsrfPolicy {
        AiSsrfPolicy {
            allow_loopback: true,
            allowed_hosts: None,
        }
    }

    /// Strict outbound SSRF policy for public build importers (`pobb.in`, `wegame.com.cn`).
    pub fn adapter_ssrf_policy(&self) -> AdapterSsrfPolicy {
        AdapterSsrfPolicy {
            allow_loopback: false,
            https_only: true,
            ..AdapterSsrfPolicy::default()
        }
    }

    /// Active DataPack version string, if a pack is loaded.
    pub fn active_pack_version(&self) -> Option<String> {
        self.pack.as_ref().map(|p| p.data_version().to_string())
    }

    /// Resolve configured `PackManager` if an Ed25519 verifying key is supplied via env.
    pub fn configured_pack_manager(&self) -> Result<PackManager, String> {
        let pub_hex = std::env::var("P2F_DATAPACK_PUBLIC_KEY").map_err(|_| {
            "No DataPack signing public key configured (set P2F_DATAPACK_PUBLIC_KEY).".to_string()
        })?;
        let raw = hex::decode(pub_hex.trim())
            .map_err(|e| format!("invalid P2F_DATAPACK_PUBLIC_KEY hex: {e}"))?;
        let key_bytes: [u8; 32] = raw
            .try_into()
            .map_err(|_| "P2F_DATAPACK_PUBLIC_KEY must be 32 bytes (64 hex chars)".to_string())?;
        let verifying_key = ed25519_dalek::VerifyingKey::from_bytes(&key_bytes)
            .map_err(|e| format!("invalid Ed25519 public key: {e}"))?;
        Ok(PackManager::new(self.data_dir.path.join("packs"), verifying_key))
    }

    /// Build a `ProviderConfig` from optional request fields and stored secrets.
    pub fn resolve_provider(
        &self,
        protocol: Option<LlmProtocol>,
        base_url: Option<&str>,
        api_key: Option<&str>,
        model: Option<&str>,
        fast_model: Option<&str>,
    ) -> ProviderConfig {
        ProviderConfig {
            protocol: protocol.unwrap_or(LlmProtocol::OpenAiChat),
            base_url: base_url
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("https://api.openai.com/v1")
                .to_string(),
            api_key: api_key.unwrap_or("").trim().to_string(),
            model: model.unwrap_or("").trim().to_string(),
            fast_model: fast_model.unwrap_or("").trim().to_string(),
            extra_headers: Default::default(),
        }
    }

    pub fn register_chat(&self, request_id: &str) -> CancelToken {
        let token = CancelToken::new();
        if !request_id.trim().is_empty() {
            if let Ok(mut map) = self.active_chats.lock() {
                if let Some(prev) = map.insert(request_id.to_string(), token.clone()) {
                    prev.cancel();
                }
            }
        }
        token
    }

    pub fn cancel_chat(&self, request_id: &str) -> bool {
        if let Ok(mut map) = self.active_chats.lock() {
            if let Some(tok) = map.remove(request_id) {
                tok.cancel();
                return true;
            }
        }
        false
    }

    pub fn finish_chat(&self, request_id: &str) {
        if !request_id.trim().is_empty() {
            if let Ok(mut map) = self.active_chats.lock() {
                map.remove(request_id);
            }
        }
    }

    /// Root directory for `p2f-pack://` media serving (`<pack_dir>/media`).
    pub fn media_root(&self) -> Option<PathBuf> {
        let dir = self.pack_dir.as_ref()?.join("media");
        dir.is_dir().then_some(dir)
    }

    /// Canonical path to the user store SQLite file.
    pub fn db_path(&self) -> PathBuf {
        self.data_dir.path.join(USER_DB_FILE)
    }
}

/// Select `PortableVaultStore` when `portable.mode` exists, otherwise OS `KeyringSecretsStore`.
///
/// Portable vaults use a path-independent random key stored in `<data_dir>/.vault.key`
/// (unless `P2F_VAULT_PASSPHRASE` is set) so moving/renaming the portable directory or
/// changing drive letters preserves stored secrets. Legacy vaults previously keyed by
/// `canonical_scope_hash(data_dir)` are automatically migrated in place on first unlock.
pub(crate) fn init_secrets_store(data_dir: &Path, portable_mode: bool) -> (Arc<dyn SecretsStore>, String) {
    if portable_mode {
        let vault_path = data_dir.join(PortableVaultStore::FILE_NAME);
        if let Some(env_pass) = std::env::var("P2F_VAULT_PASSPHRASE")
            .ok()
            .filter(|s| !s.is_empty())
        {
            return match PortableVaultStore::open_or_create(&vault_path, &env_pass) {
                Ok(vault) => (Arc::new(vault), "portable_vault".to_string()),
                Err(err) => {
                    tracing::warn!(
                        "Failed to unlock portable vault '{}': {err}; falling back to ephemeral memory store",
                        vault_path.display()
                    );
                    (
                        Arc::new(MemorySecretsStore::new()),
                        "portable_vault_locked".to_string(),
                    )
                }
            };
        }

        let key_path = data_dir.join(PORTABLE_KEY_FILE);
        // Legacy migration: vault.enc exists without .vault.key -> unlock with old path hash and rekey.
        if !key_path.is_file() && vault_path.is_file() {
            let legacy_pass = format!("p2f-portable:{}", canonical_scope_hash(data_dir));
            match PortableVaultStore::unlock(&vault_path, &legacy_pass) {
                Ok(vault) => {
                    match load_or_create_portable_key(data_dir) {
                        Ok(new_key) => {
                            let new_pass = format!("p2f-portable-key:{new_key}");
                            if let Err(err) = vault.rekey(&new_pass) {
                                tracing::warn!(
                                    "Failed to rekey legacy portable vault '{}': {err}; removing incomplete key file",
                                    vault_path.display()
                                );
                                let _ = fs::remove_file(&key_path);
                            } else {
                                tracing::info!(
                                    "Migrated legacy portable vault '{}' to path-independent key '{}'",
                                    vault_path.display(),
                                    key_path.display()
                                );
                            }
                        }
                        Err(err) => {
                            tracing::warn!(
                                "Failed to generate portable key file '{}': {err}; continuing with legacy vault key",
                                key_path.display()
                            );
                        }
                    }
                    return (Arc::new(vault), "portable_vault".to_string());
                }
                Err(err) => {
                    tracing::warn!(
                        "Failed to unlock legacy portable vault '{}': {err}; falling back to ephemeral memory store",
                        vault_path.display()
                    );
                    return (
                        Arc::new(MemorySecretsStore::new()),
                        "portable_vault_locked".to_string(),
                    );
                }
            }
        }

        let key = match load_or_create_portable_key(data_dir) {
            Ok(k) => k,
            Err(err) => {
                tracing::warn!(
                    "Failed to load/create portable key '{}': {err}; falling back to ephemeral memory store",
                    key_path.display()
                );
                return (
                    Arc::new(MemorySecretsStore::new()),
                    "portable_vault_locked".to_string(),
                );
            }
        };
        let passphrase = format!("p2f-portable-key:{key}");
        return match PortableVaultStore::open_or_create(&vault_path, &passphrase) {
            Ok(vault) => (Arc::new(vault), "portable_vault".to_string()),
            Err(err) => {
                tracing::warn!(
                    "Failed to unlock portable vault '{}': {err}; falling back to ephemeral memory store",
                    vault_path.display()
                );
                (
                    Arc::new(MemorySecretsStore::new()),
                    "portable_vault_locked".to_string(),
                )
            }
        };
    }

    let keyring = KeyringSecretsStore::for_data_dir(data_dir);
    (Arc::new(keyring), "os_keyring".to_string())
}

/// Discover an active DataPack directory in precedence order:
/// 1. `<data_dir>/packs/active.json`
/// 2. `<data_dir>/packs/<version>/core.sqlite` (highest lexicographic dir name)
/// 3. `<exe_dir>/data/packs/...`
/// 4. Dev fallback: `<repo>/dist/packs/1.0.1` (or any pack dir under `<repo>/dist/packs/`)
pub fn discover_and_open_pack(data_dir: &Path) -> (Option<Arc<DataPack>>, Option<PathBuf>, Option<String>) {
    let mut candidates: Vec<PathBuf> = Vec::new();
    collect_pack_candidates(&data_dir.join("packs"), &mut candidates);

    if let Some(exe_dir) = std::env::current_exe().ok().and_then(|p| p.parent().map(Path::to_path_buf)) {
        collect_pack_candidates(&exe_dir.join("data").join("packs"), &mut candidates);
    }

    // Repo dev fallback relative to crate manifest directory.
    let repo_packs = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .join("..")
        .join("dist")
        .join("packs");
    let preferred_dev = repo_packs.join("1.0.1");
    if preferred_dev.join("core.sqlite").is_file() {
        candidates.push(preferred_dev);
    }
    collect_pack_candidates(&repo_packs, &mut candidates);

    let mut last_err: Option<String> = None;
    for dir in candidates {
        match DataPack::open(&dir) {
            Ok(pack) => {
                tracing::info!(
                    "Loaded DataPack v{} from {}",
                    pack.data_version(),
                    dir.display()
                );
                return (Some(Arc::new(pack)), Some(dir), None);
            }
            Err(err) => {
                last_err = Some(format!("failed to open DataPack '{}': {err}", dir.display()));
            }
        }
    }

    let msg = last_err.unwrap_or_else(|| {
        format!(
            "No DataPack found under '{}' (or dev fallback dist/packs/1.0.1).",
            data_dir.join("packs").display()
        )
    });
    (None, None, Some(msg))
}

fn collect_pack_candidates(packs_root: &Path, out: &mut Vec<PathBuf>) {
    if !packs_root.is_dir() {
        return;
    }

    // Check active.json pointer first.
    let pointer_path = packs_root.join(ACTIVE_POINTER_FILE);
    if pointer_path.is_file() {
        if let Ok(raw) = fs::read(&pointer_path) {
            if let Ok(val) = serde_json::from_slice::<serde_json::Value>(&raw) {
                if let Some(rel) = val.get("path").and_then(serde_json::Value::as_str) {
                    if is_safe_relative_path(rel) {
                        let candidate = packs_root.join(rel);
                        if candidate.join("core.sqlite").is_file() {
                            out.push(candidate);
                        }
                    }
                }
            }
        }
    }

    // Scan immediate version subdirectories (newest/highest name first).
    if let Ok(entries) = fs::read_dir(packs_root) {
        let mut subdirs: Vec<PathBuf> = entries
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.is_dir() && p.join("core.sqlite").is_file())
            .collect();
        subdirs.sort_by(|a, b| b.cmp(a));
        out.extend(subdirs);
    }

    // Also inspect `installed/<pack_id>` produced by PackManager.
    let installed = packs_root.join("installed");
    if installed.is_dir() {
        if let Ok(entries) = fs::read_dir(&installed) {
            let mut subdirs: Vec<PathBuf> = entries
                .flatten()
                .map(|e| e.path())
                .filter(|p| p.is_dir() && p.join("core.sqlite").is_file())
                .collect();
            subdirs.sort_by(|a, b| b.cmp(a));
            out.extend(subdirs);
        }
    }
}

/// Strictly validate a relative asset/pack path against traversal, absolute paths, and null bytes.
pub fn is_safe_relative_path(rel: &str) -> bool {
    if rel.is_empty() || rel.contains('\0') || rel.contains('\\') || rel.starts_with('/') {
        return false;
    }
    if rel.len() >= 2 && rel.as_bytes()[1] == b':' {
        return false;
    }
    let mut has_normal = false;
    for comp in Path::new(rel).components() {
        match comp {
            Component::Normal(_) => has_normal = true,
            _ => return false,
        }
    }
    has_normal
}

/// Decode minimal percent-encoding used in custom protocol URI paths.
pub fn percent_decode_path(raw: &str) -> Result<String, String> {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return Err("truncated percent escape in asset path".to_string());
            }
            let hi = (bytes[i + 1] as char)
                .to_digit(16)
                .ok_or_else(|| "invalid percent escape".to_string())?;
            let lo = (bytes[i + 2] as char)
                .to_digit(16)
                .ok_or_else(|| "invalid percent escape".to_string())?;
            out.push(((hi << 4) | lo) as u8);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|_| "invalid UTF-8 in asset path".to_string())
}

/// Normalize legacy web asset prefixes and optional `pack-assets/` wrapper into
/// canonical DataPack `media/<prefix>/<file>` relative keys.
pub fn normalize_pack_media_key(raw: &str) -> String {
    let mut key = raw.trim_start_matches('/').to_string();
    if let Some(rest) = key.strip_prefix("pack-assets/") {
        key = rest.to_string();
    }
    const PREFIX_MAP: &[(&str, &str)] = &[
        ("unique-images/", "unique/"),
        ("skill-icons/", "skill/"),
        ("base-images/", "base/"),
        ("crafting-images/", "crafting/"),
        ("emotion-images/", "emotion/"),
        ("liquid-emotions/", "emotion/"),
        ("ascendancy-images/", "ascendancy/"),
        ("passive-assets/", "passive/"),
    ];
    for (legacy, canonical) in PREFIX_MAP {
        if let Some(rest) = key.strip_prefix(legacy) {
            return format!("{canonical}{rest}");
        }
    }
    if key == "assets/fontin-smallcaps-webfont.woff" {
        return "font/fontin-smallcaps-webfont.woff".to_string();
    }
    if let Some(rest) = key.strip_prefix("assets/") {
        return format!("ui/{rest}");
    }
    key
}

/// Resolve a `p2f-pack://` asset request key strictly inside `media_root`.
/// Rejects path traversal (`..`), backslashes, drive letters, encoded traversal (`%2e%2e`),
/// absolute paths, and symlinks escaping `media_root`.
pub fn resolve_pack_media_path(media_root: &Path, raw_key: &str) -> Result<PathBuf, String> {
    let decoded = percent_decode_path(raw_key)?;
    let trimmed = decoded.trim_start_matches('/');
    if !is_safe_relative_path(trimmed) {
        return Err(format!("rejected unsafe pack asset path: '{raw_key}'"));
    }
    let normalized = normalize_pack_media_key(trimmed);
    if !is_safe_relative_path(&normalized) {
        return Err(format!("rejected unsafe pack asset path: '{raw_key}'"));
    }
    let root_canon = fs::canonicalize(media_root)
        .map_err(|e| format!("media root unavailable '{}': {e}", media_root.display()))?;
    let candidate = root_canon.join(&normalized);
    let meta = fs::symlink_metadata(&candidate)
        .map_err(|_| format!("pack asset not found: '{normalized}'"))?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err(format!("pack asset is not a regular file: '{normalized}'"));
    }
    let cand_canon = fs::canonicalize(&candidate)
        .map_err(|e| format!("failed to canonicalize asset path: {e}"))?;
    if !cand_canon.starts_with(&root_canon) {
        return Err(format!("pack asset escapes media root: '{normalized}'"));
    }
    Ok(cand_canon)
}

/// Infer MIME content type for static pack media assets.
pub fn content_type_for_path(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("webp") => "image/webp",
        Some("png") => "image/png",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("svg") => "image/svg+xml",
        Some("avif") => "image/avif",
        Some("ico") => "image/x-icon",
        Some("json") => "application/json",
        Some("woff") => "font/woff",
        Some("woff2") => "font/woff2",
        _ => "application/octet-stream",
    }
}

/// Parse `--data-dir <path>` or `--data-dir=<path>` from process CLI arguments.
pub fn parse_cli_data_dir() -> Option<PathBuf> {
    let args: Vec<String> = std::env::args().collect();
    let mut i = 1;
    while i < args.len() {
        if args[i] == "--data-dir" {
            return args.get(i + 1).map(PathBuf::from);
        }
        if let Some(rest) = args[i].strip_prefix("--data-dir=") {
            if !rest.is_empty() {
                return Some(PathBuf::from(rest));
            }
        }
        i += 1;
    }
    None
}
