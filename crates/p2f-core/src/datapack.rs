//! Read-only compiled DataPack loader (`core.sqlite` + optional `ATTACH lang-<l>.sqlite`).
//!
//! Only available when the `datapack` feature is enabled (disabled for `wasm32-unknown-unknown`).

#[cfg(feature = "datapack")]
use std::collections::HashMap;
#[cfg(feature = "datapack")]
use std::path::{Path, PathBuf};
#[cfg(feature = "datapack")]
use std::sync::Mutex;

#[cfg(feature = "datapack")]
use rusqlite::{Connection, OpenFlags};

#[cfg(feature = "datapack")]
use crate::model::Lang;
#[cfg(feature = "datapack")]
use crate::{CoreError, Result};

#[cfg(feature = "datapack")]
impl From<rusqlite::Error> for CoreError {
    fn from(err: rusqlite::Error) -> Self {
        CoreError::DataPack(err.to_string())
    }
}

/// Thread-safe, strictly read-only handle to a compiled PoE2 Foundry DataPack directory.
///
/// Expected directory layout:
/// - `core.sqlite`
/// - `lang-zh.sqlite`, `lang-en.sqlite`, `lang-tw.sqlite`
/// - `media-manifest.json`
#[cfg(feature = "datapack")]
pub struct DataPack {
    pack_dir: PathBuf,
    data_version: String,
    schema_version: u32,
    conns: Mutex<HashMap<Option<Lang>, Connection>>,
}

#[cfg(feature = "datapack")]
impl DataPack {
    /// Open a compiled DataPack directory in strictly read-only mode.
    pub fn open(pack_dir: impl AsRef<Path>) -> Result<Self> {
        let pack_dir = pack_dir.as_ref().to_path_buf();
        let core_path = pack_dir.join("core.sqlite");
        if !core_path.is_file() {
            return Err(CoreError::DataPack(format!(
                "missing core.sqlite in {}",
                pack_dir.display()
            )));
        }

        let conn = Self::open_conn_for(&pack_dir, None)?;
        let data_version: String = conn
            .query_row(
                "SELECT value FROM meta WHERE key IN ('data_version', 'pack_version') ORDER BY CASE key WHEN 'data_version' THEN 0 ELSE 1 END LIMIT 1",
                [],
                |row| row.get(0),
            )
            .unwrap_or_else(|_| "unknown".to_string());
        let schema_version: u32 = conn
            .query_row(
                "SELECT value FROM meta WHERE key = 'schema_version'",
                [],
                |row| row.get::<_, String>(0),
            )
            .ok()
            .and_then(|s| s.parse::<u32>().ok())
            .unwrap_or(1);

        let mut conns = HashMap::new();
        conns.insert(None, conn);

        Ok(Self {
            pack_dir,
            data_version,
            schema_version,
            conns: Mutex::new(conns),
        })
    }

    fn open_conn_for(pack_dir: &Path, lang: Option<Lang>) -> Result<Connection> {
        let core_path = pack_dir.join("core.sqlite");
        let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
        let conn = Connection::open_with_flags(&core_path, flags)?;
        conn.execute_batch(
            "PRAGMA query_only = ON;
             PRAGMA mmap_size = 67108864;
             PRAGMA cache_size = -16000;",
        )?;
        if let Some(l) = lang {
            let lang_path = pack_dir.join(format!("lang-{}.sqlite", l.as_str()));
            if !lang_path.is_file() {
                return Err(CoreError::DataPack(format!(
                    "missing lang-{}.sqlite in {}",
                    l.as_str(),
                    pack_dir.display()
                )));
            }
            let escaped = lang_path.to_string_lossy().replace('\'', "''");
            conn.execute_batch(&format!("ATTACH DATABASE '{escaped}' AS lang;"))?;
        }
        Ok(conn)
    }

    /// Borrow the cached read-only connection for `core.sqlite` (and optional `lang` attached as schema `lang`).
    pub fn with_conn<R>(
        &self,
        lang: Option<Lang>,
        f: impl FnOnce(&Connection) -> Result<R>,
    ) -> Result<R> {
        let mut guard = self
            .conns
            .lock()
            .map_err(|_| CoreError::DataPack("datapack connection mutex poisoned".to_string()))?;
        if !guard.contains_key(&lang) {
            let conn = Self::open_conn_for(&self.pack_dir, lang)?;
            guard.insert(lang, conn);
        }
        let conn = guard
            .get(&lang)
            .ok_or_else(|| CoreError::DataPack("failed to acquire cached connection".to_string()))?;
        f(conn)
    }

    /// Open an independent read-only connection (safe for parallel `rayon` work).
    pub fn open_readonly_conn(&self, lang: Option<Lang>) -> Result<Connection> {
        Self::open_conn_for(&self.pack_dir, lang)
    }

    pub fn pack_dir(&self) -> &Path {
        &self.pack_dir
    }

    pub fn data_version(&self) -> &str {
        &self.data_version
    }

    pub fn schema_version(&self) -> u32 {
        self.schema_version
    }

    /// Read a markdown/text document from `lang.docs`.
    pub fn get_doc(&self, lang: Lang, key: &str) -> Result<Option<String>> {
        self.with_conn(Some(lang), |conn| {
            let mut stmt = conn.prepare_cached("SELECT content FROM lang.docs WHERE key = ?1")?;
            let mut rows = stmt.query([key])?;
            if let Some(row) = rows.next()? {
                Ok(Some(row.get::<_, String>(0)?))
            } else {
                Ok(None)
            }
        })
    }

    /// Read a JSON value from a `(key, value_json)` metadata table in `core.sqlite`.
    /// Only allowlisted table names are permitted.
    pub fn read_core_kv(&self, table: &str, key: &str) -> Result<Option<serde_json::Value>> {
        let sql = match table {
            "passive_meta" => "SELECT value_json FROM passive_meta WHERE key = ?1",
            "timeless_meta" => "SELECT value_json FROM timeless_meta WHERE key = ?1",
            "trade_config" => "SELECT value_json FROM trade_config WHERE key = ?1",
            other => {
                return Err(CoreError::InvalidInput(format!(
                    "unsupported core kv table: {other}"
                )));
            }
        };
        self.with_conn(None, |conn| {
            let mut stmt = conn.prepare_cached(sql)?;
            let mut rows = stmt.query([key])?;
            if let Some(row) = rows.next()? {
                let raw: String = row.get(0)?;
                let parsed: serde_json::Value =
                    serde_json::from_str(&raw).map_err(|e| CoreError::DataPack(e.to_string()))?;
                Ok(Some(parsed))
            } else {
                Ok(None)
            }
        })
    }

    /// Check whether a language pack SQLite file is available on disk.
    pub fn has_lang(&self, lang: Lang) -> bool {
        self.pack_dir
            .join(format!("lang-{}.sqlite", lang.as_str()))
            .is_file()
    }
}
