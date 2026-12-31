//! Side-effecting adapters around `p2f-core`: SSRF-safe HTTP fetchers, path resolution,
//! SQLite user store, OS/portable secret vaults, ChatGPT SIWC OAuth PKCE, `.p2f.zip` backups,
//! legacy 0.4.x importer, and signed DataPack manager.

pub use p2f_core;

pub mod backup;
pub mod error;
pub mod fetchers;
pub mod import_legacy;
pub mod oauth;
pub mod packs;
pub mod paths;
pub mod secrets;
pub mod ssrf;
pub mod user_store;

pub use backup::{
    apply_import, decrypt_secrets_envelope, encrypt_secrets_envelope, export_bundle,
    export_bundle_from_data, preview_import, read_bundle_verified, validate_zip_entry_path,
    BundleCounts, BundleData, BundleManifest, ConflictMode, ConflictPolicy,
    EncryptedSecretsEnvelope, ExportOptions, ImportPreview, ImportReport, VerifiedBundle,
    BUNDLE_FORMAT, BUNDLE_SCHEMA_VERSION, MAX_BUNDLE_ENTRIES, MAX_BUNDLE_UNCOMPRESSED_BYTES,
    PBKDF2_ITERATIONS,
};
pub use error::{AdapterError, Result};
pub use fetchers::{
    build_wegame_snapshot, clean_wegame_text, fetch_pobbin, fetch_wegame, parse_pobbin_id,
    parse_wegame_share_code, FetchCache, WeGameFetchResult, DEFAULT_CACHE_MAX_ENTRIES,
    DEFAULT_CACHE_TTL, WEGAME_API_BASE, WEGAME_ENDPOINTS,
};
pub use import_legacy::{import_legacy, LegacyImportReport};
pub use oauth::{
    build_authorization_request, compute_s256_challenge, decode_jwt_claims,
    exchange_code_for_tokens, extract_account_info, generate_pkce_pair, generate_random_token,
    get_oauth_status, get_valid_access_token, load_oauth_state, revoke_and_logout,
    save_oauth_state, AuthorizationRequest, CallbackListener, CallbackResult, OAuthAccountInfo,
    OAuthState, OAuthStatus, PkcePair, AGENT_NAME_HINT, AUTHORIZE_URL, CALLBACK_PATH,
    DYNAMIC_CLIENT_ID, MODELS_URL, OAUTH_SCOPES, OPENAI_API_BASE, RESPONSES_URL, REVOKE_URL,
    SIWC_SENTINEL, TOKEN_URL,
};
pub use packs::{
    build_pack_manifest, sign_pack_manifest, verify_pack_dir, ActivePackPointer, PackManager,
    PackManifest, PackManifestFile, SignedPackManifest, ACTIVE_POINTER_FILE,
    PACK_MANIFEST_FORMAT, PACK_MANIFEST_SCHEMA_VERSION, SIGNED_MANIFEST_FILE,
};
pub use paths::{
    default_write_probe, resolve_data_dir, resolve_data_dir_with_env, resolve_data_dir_with_probe,
    AppMode, DataDirSource, ResolvedDataDir,
};
pub use secrets::{
    canonical_scope_hash, is_oauth_secret_key, load_or_create_portable_key, provider_api_key_name,
    KeyringSecretsStore, MemorySecretsStore, PortableVaultStore, SecretsStore, VaultKdfParams,
    DEFAULT_ARGON2_M_COST_KIB, DEFAULT_ARGON2_P_COST, DEFAULT_ARGON2_T_COST, OAUTH_STATE_KEY,
    PORTABLE_KEY_FILE, PROVIDER_API_KEY_PREFIX, VISION_API_KEY,
};
pub use ssrf::{
    is_blocked_ip, read_limited_bytes, SsrfPolicy, SsrfResolver, DEFAULT_MAX_RESPONSE_BYTES,
    DEFAULT_USER_AGENT,
};
pub use user_store::{
    BuildRecord, BuildRevision, ConversationRecord, ConversationWithMessages, MessageRecord,
    ProviderRecord, TreePlanRecord, UserStore, UserStoreSnapshot, MAX_BUILD_REVISIONS,
    USER_STORE_SCHEMA_VERSION,
};

#[cfg(test)]
mod tests;
