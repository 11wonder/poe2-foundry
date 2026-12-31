//! Secrets storage abstraction: OS Credential Manager (`keyring`) and
//! portable Argon2id + AES-256-GCM vault (`<data_dir>/vault.enc`).

use std::collections::BTreeMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use aes_gcm::aead::rand_core::RngCore;
use aes_gcm::aead::{Aead, KeyInit, OsRng};
use aes_gcm::{Aes256Gcm, Nonce};
use argon2::{Algorithm, Argon2, Params, Version};
use base64::engine::general_purpose::STANDARD as BASE64_STD;
use base64::Engine;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::error::{AdapterError, Result};

/// Canonical secret key storing ChatGPT SIWC OAuth state (never exported in backups).
pub const OAUTH_STATE_KEY: &str = "oauth:chatgpt_siwc";

/// Canonical secret key storing Vision API key.
pub const VISION_API_KEY: &str = "api_key:vision";

/// Key prefix used for provider API keys.
pub const PROVIDER_API_KEY_PREFIX: &str = "api_key:provider:";

/// Internal keyring index entry listing stored key names for `KeyringSecretsStore::list_keys`.
const KEYRING_INDEX_KEY: &str = "__p2f_key_index__";

/// Default Argon2id parameters (OWASP-recommended interactive minimum).
pub const DEFAULT_ARGON2_M_COST_KIB: u32 = 65_536;
pub const DEFAULT_ARGON2_T_COST: u32 = 3;
pub const DEFAULT_ARGON2_P_COST: u32 = 1;

/// Build the canonical secret key name for a provider ID.
pub fn provider_api_key_name(provider_id: &str) -> String {
    format!("{PROVIDER_API_KEY_PREFIX}{}", provider_id.trim())
}

/// Returns `true` if `key` holds OAuth credentials that MUST NEVER be exported or imported via backups.
pub fn is_oauth_secret_key(key: &str) -> bool {
    let lc = key.trim().to_ascii_lowercase();
    lc.starts_with("oauth:")
        || lc.starts_with("oauth_")
        || lc.contains("chatgpt_oauth")
        || lc.contains("refresh_token")
        || lc.contains("access_token")
        || lc.contains("id_token")
}

/// Compute a stable SHA-256 hex scope identifier for a data directory path.
pub fn canonical_scope_hash(data_dir: &Path) -> String {
    let canonical = fs::canonicalize(data_dir).unwrap_or_else(|_| data_dir.to_path_buf());
    let mut normalized = canonical.to_string_lossy().replace('\\', "/");
    if cfg!(windows) {
        normalized = normalized.to_ascii_lowercase();
    }
    let mut hasher = Sha256::new();
    hasher.update(normalized.as_bytes());
    hex::encode(hasher.finalize())
}

/// Trait implemented by credential storage backends.
pub trait SecretsStore: Send + Sync {
    fn get(&self, key: &str) -> Result<Option<String>>;
    fn set(&self, key: &str, value: &str) -> Result<()>;
    fn delete(&self, key: &str) -> Result<()>;
    fn list_keys(&self) -> Result<Vec<String>>;
}

/// OS Credential Manager backend via `keyring`, scoped by canonical data-dir SHA-256.
pub struct KeyringSecretsStore {
    service: String,
    index_lock: Mutex<()>,
}

impl KeyringSecretsStore {
    /// Create a keyring store scoped to `data_dir`.
    pub fn for_data_dir(data_dir: &Path) -> Self {
        let hash = canonical_scope_hash(data_dir);
        Self {
            service: format!("poe2-foundry:{}", &hash[..16]),
            index_lock: Mutex::new(()),
        }
    }

    pub fn service_name(&self) -> &str {
        &self.service
    }

    fn entry(&self, key: &str) -> Result<keyring::Entry> {
        keyring::Entry::new(&self.service, key).map_err(|e| AdapterError::Secret(e.to_string()))
    }

    fn read_index(&self) -> Result<Vec<String>> {
        let entry = self.entry(KEYRING_INDEX_KEY)?;
        match entry.get_password() {
            Ok(raw) => serde_json::from_str(&raw).map_err(AdapterError::Json),
            Err(keyring::Error::NoEntry) => Ok(Vec::new()),
            Err(e) => Err(AdapterError::Secret(e.to_string())),
        }
    }

    fn write_index(&self, keys: &[String]) -> Result<()> {
        let entry = self.entry(KEYRING_INDEX_KEY)?;
        let encoded = serde_json::to_string(keys)?;
        entry
            .set_password(&encoded)
            .map_err(|e| AdapterError::Secret(e.to_string()))
    }
}

impl SecretsStore for KeyringSecretsStore {
    fn get(&self, key: &str) -> Result<Option<String>> {
        let entry = self.entry(key)?;
        match entry.get_password() {
            Ok(val) => Ok(Some(val)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(AdapterError::Secret(e.to_string())),
        }
    }

    fn set(&self, key: &str, value: &str) -> Result<()> {
        if key == KEYRING_INDEX_KEY {
            return Err(AdapterError::Validation("reserved secret key".to_string()));
        }
        let _guard = self
            .index_lock
            .lock()
            .map_err(|_| AdapterError::Secret("keyring mutex poisoned".to_string()))?;
        let entry = self.entry(key)?;
        entry
            .set_password(value)
            .map_err(|e| AdapterError::Secret(e.to_string()))?;
        let mut keys = self.read_index()?;
        if !keys.iter().any(|k| k == key) {
            keys.push(key.to_string());
            keys.sort();
            self.write_index(&keys)?;
        }
        Ok(())
    }

    fn delete(&self, key: &str) -> Result<()> {
        let _guard = self
            .index_lock
            .lock()
            .map_err(|_| AdapterError::Secret("keyring mutex poisoned".to_string()))?;
        let entry = self.entry(key)?;
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => {}
            Err(e) => return Err(AdapterError::Secret(e.to_string())),
        }
        let mut keys = self.read_index()?;
        let before = keys.len();
        keys.retain(|k| k != key);
        if keys.len() != before {
            self.write_index(&keys)?;
        }
        Ok(())
    }

    fn list_keys(&self) -> Result<Vec<String>> {
        let _guard = self
            .index_lock
            .lock()
            .map_err(|_| AdapterError::Secret("keyring mutex poisoned".to_string()))?;
        self.read_index()
    }
}

/// Argon2id KDF parameters stored alongside encrypted vault ciphertext.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct VaultKdfParams {
    pub m_cost_kib: u32,
    pub t_cost: u32,
    pub p_cost: u32,
}

impl Default for VaultKdfParams {
    fn default() -> Self {
        Self {
            m_cost_kib: DEFAULT_ARGON2_M_COST_KIB,
            t_cost: DEFAULT_ARGON2_T_COST,
            p_cost: DEFAULT_ARGON2_P_COST,
        }
    }
}

#[derive(Debug, Serialize, Deserialize)]
struct VaultEnvelope {
    format: String,
    schema_version: u32,
    kdf: String,
    m_cost_kib: u32,
    t_cost: u32,
    p_cost: u32,
    cipher: String,
    salt_b64: String,
    nonce_b64: String,
    ciphertext_b64: String,
}

struct VaultInner {
    entries: BTreeMap<String, String>,
    derived_key: [u8; 32],
    salt: [u8; 16],
    kdf_params: VaultKdfParams,
}

impl Drop for VaultInner {
    fn drop(&mut self) {
        zeroize_bytes(&mut self.derived_key);
        zeroize_bytes(&mut self.salt);
    }
}

/// Default filename storing the path-independent random portable vault key.
pub const PORTABLE_KEY_FILE: &str = ".vault.key";

/// Load an existing path-independent portable key from `<data_dir>/.vault.key`,
/// or generate and atomically persist a new 32-byte CSPRNG hex key.
pub fn load_or_create_portable_key(data_dir: &Path) -> Result<String> {
    let key_path = data_dir.join(PORTABLE_KEY_FILE);
    if key_path.is_file() {
        let raw = fs::read_to_string(&key_path)?;
        let trimmed = raw.trim();
        if trimmed.len() < 32 {
            return Err(AdapterError::Crypto(format!(
                "invalid portable vault key file '{}'",
                key_path.display()
            )));
        }
        return Ok(trimmed.to_string());
    }

    let mut bytes = [0u8; 32];
    OsRng.fill_bytes(&mut bytes);
    let key_hex = hex::encode(bytes);
    zeroize_bytes(&mut bytes);
    atomic_write_file(&key_path, key_hex.as_bytes())?;

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&key_path, fs::Permissions::from_mode(0o600));
    }

    Ok(key_hex)
}

/// Portable encrypted secret vault stored at `<data_dir>/vault.enc`.
/// Encrypted with Argon2id key derivation and AES-256-GCM authenticated encryption.
pub struct PortableVaultStore {
    path: PathBuf,
    inner: Mutex<VaultInner>,
}

impl PortableVaultStore {
    /// Default vault filename inside a data directory.
    pub const FILE_NAME: &'static str = "vault.enc";

    /// Open an existing vault or create a new one with default OWASP Argon2id parameters.
    pub fn open_or_create(path: impl Into<PathBuf>, passphrase: &str) -> Result<Self> {
        Self::open_or_create_with_params(path, passphrase, VaultKdfParams::default())
    }

    /// Open an existing vault or create a new one with explicit Argon2id parameters.
    pub fn open_or_create_with_params(
        path: impl Into<PathBuf>,
        passphrase: &str,
        kdf_params: VaultKdfParams,
    ) -> Result<Self> {
        let path = path.into();
        if path.is_file() {
            return Self::unlock(path, passphrase);
        }
        if passphrase.is_empty() {
            return Err(AdapterError::Validation(
                "vault passphrase must not be empty".to_string(),
            ));
        }
        let mut salt = [0u8; 16];
        OsRng.fill_bytes(&mut salt);
        let derived_key = derive_argon2id_key(passphrase.as_bytes(), &salt, kdf_params)?;
        let store = Self {
            path,
            inner: Mutex::new(VaultInner {
                entries: BTreeMap::new(),
                derived_key,
                salt,
                kdf_params,
            }),
        };
        store.persist()?;
        Ok(store)
    }

    /// Unlock an existing encrypted vault file.
    pub fn unlock(path: impl Into<PathBuf>, passphrase: &str) -> Result<Self> {
        let path = path.into();
        let raw = fs::read(&path)?;
        let env: VaultEnvelope = serde_json::from_slice(&raw)
            .map_err(|e| AdapterError::Crypto(format!("invalid vault envelope: {e}")))?;
        if env.format != "p2f-vault" || env.schema_version != 1 {
            return Err(AdapterError::Crypto(format!(
                "unsupported vault format '{}' v{}",
                env.format, env.schema_version
            )));
        }
        if env.kdf != "argon2id" || env.cipher != "aes-256-gcm" {
            return Err(AdapterError::Crypto(format!(
                "unsupported vault algorithms kdf={} cipher={}",
                env.kdf, env.cipher
            )));
        }
        let salt_vec = BASE64_STD
            .decode(&env.salt_b64)
            .map_err(|e| AdapterError::Crypto(format!("invalid vault salt: {e}")))?;
        let salt: [u8; 16] = salt_vec
            .try_into()
            .map_err(|_| AdapterError::Crypto("vault salt must be 16 bytes".to_string()))?;
        let nonce_vec = BASE64_STD
            .decode(&env.nonce_b64)
            .map_err(|e| AdapterError::Crypto(format!("invalid vault nonce: {e}")))?;
        if nonce_vec.len() != 12 {
            return Err(AdapterError::Crypto(
                "vault nonce must be 12 bytes".to_string(),
            ));
        }
        let ciphertext = BASE64_STD
            .decode(&env.ciphertext_b64)
            .map_err(|e| AdapterError::Crypto(format!("invalid vault ciphertext: {e}")))?;

        let kdf_params = VaultKdfParams {
            m_cost_kib: env.m_cost_kib,
            t_cost: env.t_cost,
            p_cost: env.p_cost,
        };
        let derived_key = derive_argon2id_key(passphrase.as_bytes(), &salt, kdf_params)?;
        let cipher = Aes256Gcm::new_from_slice(&derived_key)
            .map_err(|e| AdapterError::Crypto(e.to_string()))?;
        let mut plaintext = cipher
            .decrypt(Nonce::from_slice(&nonce_vec), ciphertext.as_slice())
            .map_err(|_| {
                AdapterError::Crypto(
                    "failed to decrypt vault (wrong passphrase or corrupted file)".to_string(),
                )
            })?;
        let entries: BTreeMap<String, String> = serde_json::from_slice(&plaintext)
            .map_err(|e| AdapterError::Crypto(format!("invalid vault payload: {e}")))?;
        zeroize_bytes(&mut plaintext);

        Ok(Self {
            path,
            inner: Mutex::new(VaultInner {
                entries,
                derived_key,
                salt,
                kdf_params,
            }),
        })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Re-encrypt all stored entries under a new passphrase with a fresh random salt
    /// and atomically replace the vault file on disk.
    pub fn rekey(&self, new_passphrase: &str) -> Result<()> {
        if new_passphrase.is_empty() {
            return Err(AdapterError::Validation(
                "vault passphrase must not be empty".to_string(),
            ));
        }
        let mut inner = self
            .inner
            .lock()
            .map_err(|_| AdapterError::Secret("vault mutex poisoned".to_string()))?;
        let mut new_salt = [0u8; 16];
        OsRng.fill_bytes(&mut new_salt);
        let new_key = derive_argon2id_key(new_passphrase.as_bytes(), &new_salt, inner.kdf_params)?;
        let mut old_key = inner.derived_key;
        let mut old_salt = inner.salt;
        inner.derived_key = new_key;
        inner.salt = new_salt;
        let res = self.persist_locked(&inner);
        if res.is_err() {
            inner.derived_key = old_key;
            inner.salt = old_salt;
        }
        zeroize_bytes(&mut old_key);
        zeroize_bytes(&mut old_salt);
        res
    }

    fn persist_locked(&self, inner: &VaultInner) -> Result<()> {
        let mut plaintext = serde_json::to_vec(&inner.entries)?;
        let mut nonce_bytes = [0u8; 12];
        OsRng.fill_bytes(&mut nonce_bytes);
        let cipher = Aes256Gcm::new_from_slice(&inner.derived_key)
            .map_err(|e| AdapterError::Crypto(e.to_string()))?;
        let ciphertext = cipher
            .encrypt(Nonce::from_slice(&nonce_bytes), plaintext.as_slice())
            .map_err(|e| AdapterError::Crypto(e.to_string()))?;
        zeroize_bytes(&mut plaintext);

        let envelope = VaultEnvelope {
            format: "p2f-vault".to_string(),
            schema_version: 1,
            kdf: "argon2id".to_string(),
            m_cost_kib: inner.kdf_params.m_cost_kib,
            t_cost: inner.kdf_params.t_cost,
            p_cost: inner.kdf_params.p_cost,
            cipher: "aes-256-gcm".to_string(),
            salt_b64: BASE64_STD.encode(inner.salt),
            nonce_b64: BASE64_STD.encode(nonce_bytes),
            ciphertext_b64: BASE64_STD.encode(ciphertext),
        };
        let encoded = serde_json::to_vec_pretty(&envelope)?;
        atomic_write_file(&self.path, &encoded)
    }

    fn persist(&self) -> Result<()> {
        let inner = self
            .inner
            .lock()
            .map_err(|_| AdapterError::Secret("vault mutex poisoned".to_string()))?;
        self.persist_locked(&inner)
    }
}

impl SecretsStore for PortableVaultStore {
    fn get(&self, key: &str) -> Result<Option<String>> {
        let inner = self
            .inner
            .lock()
            .map_err(|_| AdapterError::Secret("vault mutex poisoned".to_string()))?;
        Ok(inner.entries.get(key).cloned())
    }

    fn set(&self, key: &str, value: &str) -> Result<()> {
        let mut inner = self
            .inner
            .lock()
            .map_err(|_| AdapterError::Secret("vault mutex poisoned".to_string()))?;
        inner.entries.insert(key.to_string(), value.to_string());
        self.persist_locked(&inner)
    }

    fn delete(&self, key: &str) -> Result<()> {
        let mut inner = self
            .inner
            .lock()
            .map_err(|_| AdapterError::Secret("vault mutex poisoned".to_string()))?;
        if inner.entries.remove(key).is_some() {
            self.persist_locked(&inner)?;
        }
        Ok(())
    }

    fn list_keys(&self) -> Result<Vec<String>> {
        let inner = self
            .inner
            .lock()
            .map_err(|_| AdapterError::Secret("vault mutex poisoned".to_string()))?;
        Ok(inner.entries.keys().cloned().collect())
    }
}

/// In-memory `SecretsStore` implementation for testing.
#[derive(Default)]
pub struct MemorySecretsStore {
    entries: Mutex<BTreeMap<String, String>>,
}

impl MemorySecretsStore {
    pub fn new() -> Self {
        Self::default()
    }
}

impl SecretsStore for MemorySecretsStore {
    fn get(&self, key: &str) -> Result<Option<String>> {
        let guard = self
            .entries
            .lock()
            .map_err(|_| AdapterError::Secret("memory store poisoned".to_string()))?;
        Ok(guard.get(key).cloned())
    }

    fn set(&self, key: &str, value: &str) -> Result<()> {
        let mut guard = self
            .entries
            .lock()
            .map_err(|_| AdapterError::Secret("memory store poisoned".to_string()))?;
        guard.insert(key.to_string(), value.to_string());
        Ok(())
    }

    fn delete(&self, key: &str) -> Result<()> {
        let mut guard = self
            .entries
            .lock()
            .map_err(|_| AdapterError::Secret("memory store poisoned".to_string()))?;
        guard.remove(key);
        Ok(())
    }

    fn list_keys(&self) -> Result<Vec<String>> {
        let guard = self
            .entries
            .lock()
            .map_err(|_| AdapterError::Secret("memory store poisoned".to_string()))?;
        Ok(guard.keys().cloned().collect())
    }
}

fn derive_argon2id_key(passphrase: &[u8], salt: &[u8; 16], p: VaultKdfParams) -> Result<[u8; 32]> {
    let params = Params::new(p.m_cost_kib, p.t_cost, p.p_cost, Some(32))
        .map_err(|e| AdapterError::Crypto(format!("invalid argon2 params: {e}")))?;
    let argon2 = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
    let mut key = [0u8; 32];
    argon2
        .hash_password_into(passphrase, salt, &mut key)
        .map_err(|e| AdapterError::Crypto(format!("argon2id derivation failed: {e}")))?;
    Ok(key)
}

pub(crate) fn zeroize_bytes(buf: &mut [u8]) {
    for b in buf.iter_mut() {
        unsafe {
            std::ptr::write_volatile(b, 0);
        }
    }
}

/// Atomically write bytes to `path` via a sibling temp file, fsync, and rename.
pub(crate) fn atomic_write_file(path: &Path, data: &[u8]) -> Result<()> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)?;
        }
    }
    let tmp_name = format!(
        ".{}.tmp-{}",
        path.file_name().and_then(|s| s.to_str()).unwrap_or("file"),
        crate::error::random_uuid_v4()
    );
    let tmp_path = path.with_file_name(tmp_name);
    let write_result = (|| -> Result<()> {
        let mut f = fs::File::create(&tmp_path)?;
        f.write_all(data)?;
        f.sync_all()?;
        drop(f);
        fs::rename(&tmp_path, path)?;
        Ok(())
    })();
    if write_result.is_err() {
        let _ = fs::remove_file(&tmp_path);
    }
    write_result
}
