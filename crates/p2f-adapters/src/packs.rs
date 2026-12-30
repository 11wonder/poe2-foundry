//! Signed DataPack manager: Ed25519 manifest verification, per-file SHA-256 checks,
//! atomic staging/swap/rollback via `active.json`, and seed-pack hydration.

use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};

use ed25519_dalek::{Signature, Signer, SigningKey, Verifier, VerifyingKey};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::error::{format_rfc3339_utc, random_uuid_v4, unix_now_secs, AdapterError, Result};
use crate::secrets::atomic_write_file;

/// Format identifier for signed DataPack manifests.
pub const PACK_MANIFEST_FORMAT: &str = "poe2-foundry-datapack";

/// Supported pack manifest schema version.
pub const PACK_MANIFEST_SCHEMA_VERSION: u32 = 1;

/// Filename of the atomic active-pack pointer in `<packs_root>`.
pub const ACTIVE_POINTER_FILE: &str = "active.json";

/// Filename of the signed manifest wrapper inside a pack directory.
pub const SIGNED_MANIFEST_FILE: &str = "manifest.signed.json";

/// Per-file integrity entry in a DataPack manifest.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PackManifestFile {
    pub path: String,
    pub sha256: String,
    pub size: u64,
}

/// Unsigned DataPack manifest payload.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PackManifest {
    pub format: String,
    pub schema_version: u32,
    pub pack_id: String,
    pub version: String,
    pub created_at: String,
    pub files: Vec<PackManifestFile>,
}

/// Signed envelope carrying the exact UTF-8 bytes that were Ed25519-signed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SignedPackManifest {
    pub manifest_json: String,
    pub signature_hex: String,
}

/// Atomic pointer stored at `<packs_root>/active.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ActivePackPointer {
    pub pack_id: String,
    pub version: String,
    pub path: String,
    pub activated_at: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub previous_pack_id: Option<String>,
}

/// Build a `PackManifest` by hashing all regular files in `pack_dir` (excluding `manifest.signed.json`).
pub fn build_pack_manifest(pack_dir: &Path, pack_id: &str, version: &str) -> Result<PackManifest> {
    if !pack_dir.is_dir() {
        return Err(AdapterError::Pack(format!(
            "pack directory '{}' does not exist",
            pack_dir.display()
        )));
    }
    validate_pack_id(pack_id)?;
    let mut files = Vec::new();
    collect_files_recursive(pack_dir, pack_dir, &mut files)?;
    files.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(PackManifest {
        format: PACK_MANIFEST_FORMAT.to_string(),
        schema_version: PACK_MANIFEST_SCHEMA_VERSION,
        pack_id: pack_id.to_string(),
        version: version.to_string(),
        created_at: format_rfc3339_utc(unix_now_secs()),
        files,
    })
}

fn collect_files_recursive(
    root: &Path,
    dir: &Path,
    out: &mut Vec<PackManifestFile>,
) -> Result<()> {
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let ft = entry.file_type()?;
        if ft.is_symlink() {
            return Err(AdapterError::Pack(format!(
                "symlinks are not permitted in DataPack: '{}'",
                entry.path().display()
            )));
        }
        let path = entry.path();
        if ft.is_dir() {
            collect_files_recursive(root, &path, out)?;
        } else if ft.is_file() {
            let rel = path
                .strip_prefix(root)
                .map_err(|e| AdapterError::Pack(e.to_string()))?
                .to_string_lossy()
                .replace('\\', "/");
            if rel == SIGNED_MANIFEST_FILE {
                continue;
            }
            validate_rel_pack_path(&rel)?;
            let (sha256, size) = sha256_file(&path)?;
            out.push(PackManifestFile {
                path: rel,
                sha256,
                size,
            });
        }
    }
    Ok(())
}

/// Sign a `PackManifest` with an Ed25519 `SigningKey`.
pub fn sign_pack_manifest(
    manifest: &PackManifest,
    signing_key: &SigningKey,
) -> Result<SignedPackManifest> {
    let manifest_json = serde_json::to_string(manifest)?;
    let sig: Signature = signing_key.sign(manifest_json.as_bytes());
    Ok(SignedPackManifest {
        manifest_json,
        signature_hex: hex::encode(sig.to_bytes()),
    })
}

/// Verify an Ed25519-signed manifest and validate every referenced file's SHA-256 and size.
pub fn verify_pack_dir(
    pack_dir: &Path,
    signed: &SignedPackManifest,
    verifying_key: &VerifyingKey,
) -> Result<PackManifest> {
    let sig_bytes = hex::decode(signed.signature_hex.trim())
        .map_err(|e| AdapterError::Pack(format!("invalid signature hex: {e}")))?;
    let sig_arr: [u8; 64] = sig_bytes
        .try_into()
        .map_err(|_| AdapterError::Pack("Ed25519 signature must be 64 bytes".to_string()))?;
    let sig = Signature::from_bytes(&sig_arr);
    verifying_key
        .verify(signed.manifest_json.as_bytes(), &sig)
        .map_err(|_| AdapterError::Pack("Ed25519 manifest signature verification failed".to_string()))?;

    let manifest: PackManifest = serde_json::from_str(&signed.manifest_json)
        .map_err(|e| AdapterError::Pack(format!("invalid manifest JSON: {e}")))?;
    if manifest.format != PACK_MANIFEST_FORMAT || manifest.schema_version != PACK_MANIFEST_SCHEMA_VERSION {
        return Err(AdapterError::Pack(format!(
            "unsupported pack manifest format '{}' v{}",
            manifest.format, manifest.schema_version
        )));
    }
    validate_pack_id(&manifest.pack_id)?;

    let mut seen = std::collections::HashSet::new();
    for entry in &manifest.files {
        validate_rel_pack_path(&entry.path)?;
        if !seen.insert(entry.path.to_ascii_lowercase()) {
            return Err(AdapterError::Pack(format!(
                "duplicate manifest file entry '{}'",
                entry.path
            )));
        }
        let target = pack_dir.join(&entry.path);
        let meta = fs::symlink_metadata(&target).map_err(|_| {
            AdapterError::Pack(format!("missing pack file '{}'", entry.path))
        })?;
        if meta.file_type().is_symlink() || !meta.is_file() {
            return Err(AdapterError::Pack(format!(
                "invalid pack file entry '{}' (not a regular file)",
                entry.path
            )));
        }
        let (actual_hash, actual_size) = sha256_file(&target)?;
        if actual_size != entry.size {
            return Err(AdapterError::Pack(format!(
                "size mismatch for '{}': expected {}, actual {}",
                entry.path, entry.size, actual_size
            )));
        }
        if !actual_hash.eq_ignore_ascii_case(&entry.sha256) {
            return Err(AdapterError::Pack(format!(
                "SHA-256 mismatch for '{}': expected {}, actual {}",
                entry.path, entry.sha256, actual_hash
            )));
        }
    }

    Ok(manifest)
}

/// Manages installed signed DataPacks under `<packs_root>`.
pub struct PackManager {
    packs_root: PathBuf,
    verifying_key: VerifyingKey,
}

impl PackManager {
    pub fn new(packs_root: impl Into<PathBuf>, verifying_key: VerifyingKey) -> Self {
        Self {
            packs_root: packs_root.into(),
            verifying_key,
        }
    }

    pub fn packs_root(&self) -> &Path {
        &self.packs_root
    }

    fn installed_dir(&self) -> PathBuf {
        self.packs_root.join("installed")
    }

    fn staging_dir(&self) -> PathBuf {
        self.packs_root.join("staging")
    }

    fn pointer_path(&self) -> PathBuf {
        self.packs_root.join(ACTIVE_POINTER_FILE)
    }

    /// Read the current `active.json` pointer, if present.
    pub fn active_pointer(&self) -> Result<Option<ActivePackPointer>> {
        let p = self.pointer_path();
        if !p.is_file() {
            return Ok(None);
        }
        let raw = fs::read(&p)?;
        let ptr: ActivePackPointer = serde_json::from_slice(&raw)
            .map_err(|e| AdapterError::Pack(format!("corrupt active.json: {e}")))?;
        Ok(Some(ptr))
    }

    /// Resolve the active pack directory on disk, if present and valid.
    pub fn active_pack_dir(&self) -> Result<Option<PathBuf>> {
        let Some(ptr) = self.active_pointer()? else {
            return Ok(None);
        };
        let path = self.packs_root.join(&ptr.path);
        Ok(path.is_dir().then_some(path))
    }

    /// Stage, verify (Ed25519 + SHA-256), atomically swap into `installed/`, and update `active.json`.
    pub fn stage_and_activate(
        &self,
        source_dir: &Path,
        signed: &SignedPackManifest,
    ) -> Result<ActivePackPointer> {
        if !source_dir.is_dir() {
            return Err(AdapterError::Pack(format!(
                "source pack directory '{}' does not exist",
                source_dir.display()
            )));
        }

        // Pre-verify signature and manifest metadata before copying.
        let sig_bytes = hex::decode(signed.signature_hex.trim())
            .map_err(|e| AdapterError::Pack(format!("invalid signature hex: {e}")))?;
        let sig_arr: [u8; 64] = sig_bytes
            .try_into()
            .map_err(|_| AdapterError::Pack("Ed25519 signature must be 64 bytes".to_string()))?;
        let sig = Signature::from_bytes(&sig_arr);
        self.verifying_key
            .verify(signed.manifest_json.as_bytes(), &sig)
            .map_err(|_| {
                AdapterError::Pack("Ed25519 manifest signature verification failed".to_string())
            })?;
        let preview_manifest: PackManifest = serde_json::from_str(&signed.manifest_json)?;
        validate_pack_id(&preview_manifest.pack_id)?;

        let stage_path = self
            .staging_dir()
            .join(format!("{}-{}", preview_manifest.pack_id, random_uuid_v4()));
        fs::create_dir_all(&stage_path)?;

        let res = (|| -> Result<ActivePackPointer> {
            copy_dir_no_symlinks(source_dir, &stage_path)?;
            let manifest = verify_pack_dir(&stage_path, signed, &self.verifying_key)?;
            let signed_bytes = serde_json::to_vec_pretty(signed)?;
            atomic_write_file(&stage_path.join(SIGNED_MANIFEST_FILE), &signed_bytes)?;

            let installed_root = self.installed_dir();
            fs::create_dir_all(&installed_root)?;
            let dest = installed_root.join(&manifest.pack_id);
            let backup_old = installed_root.join(format!(".{}.old-{}", manifest.pack_id, random_uuid_v4()));
            if dest.exists() {
                fs::rename(&dest, &backup_old)?;
            }
            if let Err(err) = fs::rename(&stage_path, &dest) {
                if backup_old.exists() {
                    let _ = fs::rename(&backup_old, &dest);
                }
                return Err(AdapterError::Io(err));
            }
            if backup_old.exists() {
                let _ = fs::remove_dir_all(&backup_old);
            }

            let prev = self.active_pointer()?.map(|p| p.pack_id);
            let pointer = ActivePackPointer {
                pack_id: manifest.pack_id.clone(),
                version: manifest.version,
                path: format!("installed/{}", manifest.pack_id),
                activated_at: unix_now_secs(),
                previous_pack_id: prev.filter(|id| id != &manifest.pack_id),
            };
            self.write_pointer(&pointer)?;
            Ok(pointer)
        })();

        if res.is_err() {
            let _ = fs::remove_dir_all(&stage_path);
        }
        res
    }

    /// Roll back `active.json` to `previous_pack_id` if that installed pack still exists.
    pub fn rollback(&self) -> Result<ActivePackPointer> {
        let current = self
            .active_pointer()?
            .ok_or_else(|| AdapterError::Pack("no active pack to roll back from".to_string()))?;
        let prev_id = current
            .previous_pack_id
            .ok_or_else(|| AdapterError::Pack("no previous_pack_id recorded".to_string()))?;
        validate_pack_id(&prev_id)?;
        let prev_dir = self.installed_dir().join(&prev_id);
        if !prev_dir.is_dir() {
            return Err(AdapterError::Pack(format!(
                "previous pack '{prev_id}' is missing from installed directory"
            )));
        }

        let prev_version = prev_dir
            .join(SIGNED_MANIFEST_FILE)
            .is_file()
            .then(|| {
                fs::read(prev_dir.join(SIGNED_MANIFEST_FILE))
                    .ok()
                    .and_then(|b| serde_json::from_slice::<SignedPackManifest>(&b).ok())
                    .and_then(|s| serde_json::from_str::<PackManifest>(&s.manifest_json).ok())
                    .map(|m| m.version)
            })
            .flatten()
            .unwrap_or_else(|| "unknown".to_string());

        let next = ActivePackPointer {
            pack_id: prev_id.clone(),
            version: prev_version,
            path: format!("installed/{prev_id}"),
            activated_at: unix_now_secs(),
            previous_pack_id: Some(current.pack_id),
        };
        self.write_pointer(&next)?;
        Ok(next)
    }

    /// Hydrate the bundled read-only seed DataPack into `<packs_root>/installed/` if no valid
    /// active pack exists yet.
    pub fn hydrate_seed_pack(
        &self,
        seed_dir: &Path,
        signed: Option<&SignedPackManifest>,
    ) -> Result<ActivePackPointer> {
        if let Some(ptr) = self.active_pointer()? {
            if self.packs_root.join(&ptr.path).is_dir() {
                return Ok(ptr);
            }
        }
        if !seed_dir.is_dir() {
            return Err(AdapterError::Pack(format!(
                "seed pack directory '{}' does not exist",
                seed_dir.display()
            )));
        }
        if let Some(sig) = signed {
            return self.stage_and_activate(seed_dir, sig);
        }

        let pack_id = "seed".to_string();
        let stage_path = self.staging_dir().join(format!("seed-{}", random_uuid_v4()));
        fs::create_dir_all(&stage_path)?;
        let res = (|| -> Result<ActivePackPointer> {
            copy_dir_no_symlinks(seed_dir, &stage_path)?;
            let installed_root = self.installed_dir();
            fs::create_dir_all(&installed_root)?;
            let dest = installed_root.join(&pack_id);
            if dest.exists() {
                fs::remove_dir_all(&dest)?;
            }
            fs::rename(&stage_path, &dest)?;
            let pointer = ActivePackPointer {
                pack_id: pack_id.clone(),
                version: "seed".to_string(),
                path: format!("installed/{pack_id}"),
                activated_at: unix_now_secs(),
                previous_pack_id: None,
            };
            self.write_pointer(&pointer)?;
            Ok(pointer)
        })();
        if res.is_err() {
            let _ = fs::remove_dir_all(&stage_path);
        }
        res
    }

    fn write_pointer(&self, pointer: &ActivePackPointer) -> Result<()> {
        let encoded = serde_json::to_vec_pretty(pointer)?;
        atomic_write_file(&self.pointer_path(), &encoded)
    }
}

fn validate_pack_id(pack_id: &str) -> Result<()> {
    if pack_id.is_empty()
        || pack_id.len() > 128
        || !pack_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.')
        || pack_id.contains("..")
    {
        return Err(AdapterError::Pack(format!("invalid pack_id '{pack_id}'")));
    }
    Ok(())
}

fn validate_rel_pack_path(rel: &str) -> Result<()> {
    if rel.is_empty() || rel.contains('\\') || rel.contains('\0') || rel.starts_with('/') {
        return Err(AdapterError::Pack(format!("invalid pack file path '{rel}'")));
    }
    for comp in Path::new(rel).components() {
        match comp {
            Component::Normal(_) => {}
            _ => {
                return Err(AdapterError::Pack(format!(
                    "unsafe pack file path '{rel}'"
                )));
            }
        }
    }
    Ok(())
}

fn copy_dir_no_symlinks(src: &Path, dst: &Path) -> Result<()> {
    fs::create_dir_all(dst)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let ft = entry.file_type()?;
        if ft.is_symlink() {
            return Err(AdapterError::Pack(format!(
                "symlinks are not permitted in DataPack: '{}'",
                entry.path().display()
            )));
        }
        let target = dst.join(entry.file_name());
        if ft.is_dir() {
            copy_dir_no_symlinks(&entry.path(), &target)?;
        } else if ft.is_file() {
            fs::copy(entry.path(), &target)?;
        }
    }
    Ok(())
}

fn sha256_file(path: &Path) -> Result<(String, u64)> {
    let mut f = fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    let mut total = 0u64;
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        total += n as u64;
    }
    Ok((hex::encode(hasher.finalize()), total))
}
