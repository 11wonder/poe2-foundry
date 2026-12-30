//! Unified Desktop/CLI SQLite user store (`p2f.db`, WAL mode, `PRAGMA user_version = 1`).

use std::collections::BTreeMap;
use std::path::Path;
use std::sync::Mutex;

use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::error::{unix_now_secs, AdapterError, Result};

/// Schema version stored in `PRAGMA user_version`.
pub const USER_STORE_SCHEMA_VERSION: u32 = 1;

/// Maximum retained undo steps per build record.
pub const MAX_BUILD_REVISIONS: usize = 20;

/// Stored AI provider profile record.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ProviderRecord {
    pub id: String,
    pub profile_json: Value,
    pub updated_at: i64,
}

/// Stored passive tree plan record.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TreePlanRecord {
    pub id: String,
    pub is_active: bool,
    pub name: String,
    pub data_json: Value,
    pub updated_at: i64,
}

/// Stored build card record.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BuildRecord {
    pub id: String,
    pub note: String,
    pub source_kind: String,
    pub source_label: String,
    pub source_key: String,
    pub pob_original: Option<String>,
    pub pob_current: Option<String>,
    pub squire_text: Option<String>,
    pub compact_snapshot_json: Option<Value>,
    pub revision: i64,
    pub updated_at: i64,
}

/// Undo/redo revision entry for a build's PoB code.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BuildRevision {
    pub build_id: String,
    pub seq: i64,
    /// Either `"undo"` or `"redo"`.
    pub direction: String,
    pub pob_code: String,
    pub created_at: i64,
}

/// Stored conversation metadata row.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ConversationRecord {
    pub id: String,
    pub title: String,
    pub updated_at: i64,
    pub meta_json: Value,
}

/// Stored conversation message row.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MessageRecord {
    pub id: String,
    pub conv_id: String,
    pub seq: i64,
    pub payload_json: Value,
}

/// Full conversation with ordered messages.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ConversationWithMessages {
    pub conversation: ConversationRecord,
    pub messages: Vec<MessageRecord>,
}

/// Complete serializable snapshot of a `UserStore` for backup/export/import.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct UserStoreSnapshot {
    pub meta: BTreeMap<String, String>,
    pub prefs: BTreeMap<String, Value>,
    pub ai_providers: Vec<ProviderRecord>,
    pub custom_logic: BTreeMap<String, String>,
    pub unique_tags: BTreeMap<String, Vec<String>>,
    pub tree_plans: Vec<TreePlanRecord>,
    pub builds: Vec<BuildRecord>,
    pub build_revisions: Vec<BuildRevision>,
    pub conversations: Vec<ConversationWithMessages>,
}

const SCHEMA_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS prefs (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_providers (
    id TEXT PRIMARY KEY,
    profile_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS custom_logic (
    lang TEXT PRIMARY KEY,
    content TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS unique_tags (
    slug TEXT PRIMARY KEY,
    tags_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tree_plans (
    id TEXT PRIMARY KEY,
    is_active INTEGER NOT NULL DEFAULT 0,
    name TEXT NOT NULL,
    data_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS builds (
    id TEXT PRIMARY KEY,
    note TEXT NOT NULL DEFAULT '',
    source_kind TEXT NOT NULL DEFAULT 'manual',
    source_label TEXT NOT NULL DEFAULT '',
    source_key TEXT NOT NULL DEFAULT '',
    pob_original TEXT,
    pob_current TEXT,
    squire_text TEXT,
    compact_snapshot_json TEXT,
    revision INTEGER NOT NULL DEFAULT 1,
    updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_builds_updated_at ON builds(updated_at DESC);

CREATE TABLE IF NOT EXISTS build_revisions (
    build_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    direction TEXT NOT NULL,
    pob_code TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (build_id, seq),
    FOREIGN KEY (build_id) REFERENCES builds(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_build_revisions_lookup
    ON build_revisions(build_id, direction, seq DESC);

CREATE TABLE IF NOT EXISTS conversations (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    meta_json TEXT NOT NULL DEFAULT '{}'
);

CREATE INDEX IF NOT EXISTS idx_conversations_updated_at ON conversations(updated_at DESC);

CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    conv_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    payload_json TEXT NOT NULL,
    FOREIGN KEY (conv_id) REFERENCES conversations(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_messages_conv_seq ON messages(conv_id, seq ASC);
"#;

/// Thread-safe handle to the unified PoE2 Foundry user SQLite database (`p2f.db`).
pub struct UserStore {
    conn: Mutex<Connection>,
}

impl UserStore {
    /// Open (or create and migrate) a WAL-mode user SQLite database at `db_path`.
    pub fn open(db_path: &Path) -> Result<Self> {
        if let Some(parent) = db_path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent)?;
            }
        }
        let conn = Connection::open(db_path)?;
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA foreign_keys = ON;
             PRAGMA busy_timeout = 5000;",
        )?;
        Self::init_schema(&conn)?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    /// Open an isolated in-memory user store for tests.
    pub fn open_in_memory() -> Result<Self> {
        let conn = Connection::open_in_memory()?;
        conn.execute_batch("PRAGMA foreign_keys = ON;")?;
        Self::init_schema(&conn)?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    fn init_schema(conn: &Connection) -> Result<()> {
        let version: u32 = conn.query_row("PRAGMA user_version", [], |row| row.get(0))?;
        if version > USER_STORE_SCHEMA_VERSION {
            return Err(AdapterError::Validation(format!(
                "unsupported user store schema version {version} (supported: {USER_STORE_SCHEMA_VERSION})"
            )));
        }
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch(SCHEMA_SQL)?;
        tx.execute_batch(&format!(
            "PRAGMA user_version = {USER_STORE_SCHEMA_VERSION};"
        ))?;
        tx.commit()?;
        Ok(())
    }

    fn lock(&self) -> Result<std::sync::MutexGuard<'_, Connection>> {
        self.conn
            .lock()
            .map_err(|_| AdapterError::Validation("user store mutex poisoned".to_string()))
    }

    pub fn schema_version(&self) -> Result<u32> {
        let conn = self.lock()?;
        Ok(conn.query_row("PRAGMA user_version", [], |row| row.get(0))?)
    }

    // -----------------------------------------------------------------------
    // Meta
    // -----------------------------------------------------------------------
    pub fn get_meta(&self, key: &str) -> Result<Option<String>> {
        let conn = self.lock()?;
        Ok(conn
            .query_row("SELECT value FROM meta WHERE key = ?1", [key], |r| r.get(0))
            .optional()?)
    }

    pub fn set_meta(&self, key: &str, value: &str) -> Result<()> {
        let conn = self.lock()?;
        conn.execute(
            "INSERT INTO meta (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )?;
        Ok(())
    }

    // -----------------------------------------------------------------------
    // Prefs
    // -----------------------------------------------------------------------
    pub fn get_pref(&self, key: &str) -> Result<Option<Value>> {
        let conn = self.lock()?;
        let raw: Option<String> = conn
            .query_row("SELECT value_json FROM prefs WHERE key = ?1", [key], |r| {
                r.get(0)
            })
            .optional()?;
        match raw {
            Some(s) => Ok(Some(serde_json::from_str(&s)?)),
            None => Ok(None),
        }
    }

    pub fn set_pref(&self, key: &str, value: &Value) -> Result<()> {
        let now = unix_now_secs() as i64;
        let encoded = serde_json::to_string(value)?;
        let conn = self.lock()?;
        conn.execute(
            "INSERT INTO prefs (key, value_json, updated_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
            params![key, encoded, now],
        )?;
        Ok(())
    }

    pub fn get_all_prefs(&self) -> Result<BTreeMap<String, Value>> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare("SELECT key, value_json FROM prefs ORDER BY key ASC")?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
        let mut out = BTreeMap::new();
        for row in rows {
            let (k, raw) = row?;
            out.insert(k, serde_json::from_str(&raw)?);
        }
        Ok(out)
    }

    pub fn get_all_prefs_json(&self) -> Result<Value> {
        let mut map = Map::new();
        for (k, v) in self.get_all_prefs()? {
            map.insert(k, v);
        }
        Ok(Value::Object(map))
    }

    pub fn set_prefs_batch(&self, prefs: &BTreeMap<String, Value>) -> Result<()> {
        let now = unix_now_secs() as i64;
        let mut conn = self.lock()?;
        let tx = conn.transaction()?;
        for (k, v) in prefs {
            let encoded = serde_json::to_string(v)?;
            tx.execute(
                "INSERT INTO prefs (key, value_json, updated_at) VALUES (?1, ?2, ?3)
                 ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
                params![k, encoded, now],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    // -----------------------------------------------------------------------
    // AI Providers
    // -----------------------------------------------------------------------
    pub fn list_providers(&self) -> Result<Vec<ProviderRecord>> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare(
            "SELECT id, profile_json, updated_at FROM ai_providers ORDER BY id ASC",
        )?;
        let rows = stmt.query_map([], |r| {
            let id: String = r.get(0)?;
            let raw: String = r.get(1)?;
            let updated_at: i64 = r.get(2)?;
            Ok((id, raw, updated_at))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (id, raw, updated_at) = row?;
            out.push(ProviderRecord {
                id,
                profile_json: serde_json::from_str(&raw)?,
                updated_at,
            });
        }
        Ok(out)
    }

    pub fn get_provider(&self, id: &str) -> Result<Option<ProviderRecord>> {
        let conn = self.lock()?;
        let row: Option<(String, String, i64)> = conn
            .query_row(
                "SELECT id, profile_json, updated_at FROM ai_providers WHERE id = ?1",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        match row {
            Some((id, raw, updated_at)) => Ok(Some(ProviderRecord {
                id,
                profile_json: serde_json::from_str(&raw)?,
                updated_at,
            })),
            None => Ok(None),
        }
    }

    pub fn upsert_provider(&self, provider: &ProviderRecord) -> Result<()> {
        let encoded = serde_json::to_string(&provider.profile_json)?;
        let conn = self.lock()?;
        conn.execute(
            "INSERT INTO ai_providers (id, profile_json, updated_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(id) DO UPDATE SET profile_json = excluded.profile_json, updated_at = excluded.updated_at",
            params![provider.id, encoded, provider.updated_at],
        )?;
        Ok(())
    }

    pub fn delete_provider(&self, id: &str) -> Result<bool> {
        let conn = self.lock()?;
        Ok(conn.execute("DELETE FROM ai_providers WHERE id = ?1", [id])? > 0)
    }

    // -----------------------------------------------------------------------
    // Custom Logic
    // -----------------------------------------------------------------------
    pub fn get_custom_logic(&self, lang: &str) -> Result<Option<String>> {
        let conn = self.lock()?;
        Ok(conn
            .query_row(
                "SELECT content FROM custom_logic WHERE lang = ?1",
                [lang],
                |r| r.get(0),
            )
            .optional()?)
    }

    pub fn set_custom_logic(&self, lang: &str, content: &str) -> Result<()> {
        let now = unix_now_secs() as i64;
        let conn = self.lock()?;
        conn.execute(
            "INSERT INTO custom_logic (lang, content, updated_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(lang) DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at",
            params![lang, content, now],
        )?;
        Ok(())
    }

    pub fn list_custom_logic(&self) -> Result<BTreeMap<String, String>> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare("SELECT lang, content FROM custom_logic ORDER BY lang ASC")?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
        let mut out = BTreeMap::new();
        for row in rows {
            let (lang, content) = row?;
            out.insert(lang, content);
        }
        Ok(out)
    }

    // -----------------------------------------------------------------------
    // Unique Tags
    // -----------------------------------------------------------------------
    pub fn get_unique_tags(&self) -> Result<BTreeMap<String, Vec<String>>> {
        let conn = self.lock()?;
        let mut stmt =
            conn.prepare("SELECT slug, tags_json FROM unique_tags ORDER BY slug ASC")?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
        let mut out = BTreeMap::new();
        for row in rows {
            let (slug, raw) = row?;
            let tags: Vec<String> = serde_json::from_str(&raw)?;
            out.insert(slug, tags);
        }
        Ok(out)
    }

    pub fn set_unique_tags(&self, tags: &BTreeMap<String, Vec<String>>) -> Result<()> {
        let mut conn = self.lock()?;
        let tx = conn.transaction()?;
        tx.execute("DELETE FROM unique_tags", [])?;
        for (slug, list) in tags {
            let encoded = serde_json::to_string(list)?;
            tx.execute(
                "INSERT INTO unique_tags (slug, tags_json) VALUES (?1, ?2)",
                params![slug, encoded],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn merge_unique_tags_union(&self, incoming: &BTreeMap<String, Vec<String>>) -> Result<()> {
        let mut conn = self.lock()?;
        let tx = conn.transaction()?;
        for (slug, new_tags) in incoming {
            let existing_raw: Option<String> = tx
                .query_row(
                    "SELECT tags_json FROM unique_tags WHERE slug = ?1",
                    [slug],
                    |r| r.get(0),
                )
                .optional()?;
            let mut merged: Vec<String> = match existing_raw {
                Some(raw) => serde_json::from_str(&raw)?,
                None => Vec::new(),
            };
            for tag in new_tags {
                if !merged.iter().any(|t| t == tag) {
                    merged.push(tag.clone());
                }
            }
            let encoded = serde_json::to_string(&merged)?;
            tx.execute(
                "INSERT INTO unique_tags (slug, tags_json) VALUES (?1, ?2)
                 ON CONFLICT(slug) DO UPDATE SET tags_json = excluded.tags_json",
                params![slug, encoded],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn set_unique_tag_entry(&self, slug: &str, tags: &[String]) -> Result<()> {
        let encoded = serde_json::to_string(tags)?;
        let conn = self.lock()?;
        conn.execute(
            "INSERT INTO unique_tags (slug, tags_json) VALUES (?1, ?2)
             ON CONFLICT(slug) DO UPDATE SET tags_json = excluded.tags_json",
            params![slug, encoded],
        )?;
        Ok(())
    }

    pub fn delete_unique_tag_entry(&self, slug: &str) -> Result<bool> {
        let conn = self.lock()?;
        Ok(conn.execute("DELETE FROM unique_tags WHERE slug = ?1", [slug])? > 0)
    }

    // -----------------------------------------------------------------------
    // Tree Plans
    // -----------------------------------------------------------------------
    pub fn list_tree_plans(&self) -> Result<Vec<TreePlanRecord>> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare(
            "SELECT id, is_active, name, data_json, updated_at FROM tree_plans ORDER BY updated_at DESC, id ASC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, i64>(1)? != 0,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, i64>(4)?,
            ))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (id, is_active, name, raw, updated_at) = row?;
            out.push(TreePlanRecord {
                id,
                is_active,
                name,
                data_json: serde_json::from_str(&raw)?,
                updated_at,
            });
        }
        Ok(out)
    }

    pub fn get_tree_plan(&self, id: &str) -> Result<Option<TreePlanRecord>> {
        let conn = self.lock()?;
        let row: Option<(String, i64, String, String, i64)> = conn
            .query_row(
                "SELECT id, is_active, name, data_json, updated_at FROM tree_plans WHERE id = ?1",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )
            .optional()?;
        match row {
            Some((id, active, name, raw, updated_at)) => Ok(Some(TreePlanRecord {
                id,
                is_active: active != 0,
                name,
                data_json: serde_json::from_str(&raw)?,
                updated_at,
            })),
            None => Ok(None),
        }
    }

    pub fn save_tree_plan(&self, plan: &TreePlanRecord) -> Result<()> {
        let encoded = serde_json::to_string(&plan.data_json)?;
        let mut conn = self.lock()?;
        let tx = conn.transaction()?;
        if plan.is_active {
            tx.execute("UPDATE tree_plans SET is_active = 0 WHERE id != ?1", [&plan.id])?;
        }
        tx.execute(
            "INSERT INTO tree_plans (id, is_active, name, data_json, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(id) DO UPDATE SET
               is_active = excluded.is_active,
               name = excluded.name,
               data_json = excluded.data_json,
               updated_at = excluded.updated_at",
            params![
                plan.id,
                if plan.is_active { 1i64 } else { 0i64 },
                plan.name,
                encoded,
                plan.updated_at
            ],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn set_active_tree_plan(&self, id: &str) -> Result<()> {
        let mut conn = self.lock()?;
        let tx = conn.transaction()?;
        let exists: Option<String> = tx
            .query_row("SELECT id FROM tree_plans WHERE id = ?1", [id], |r| r.get(0))
            .optional()?;
        if exists.is_none() {
            return Err(AdapterError::NotFound(format!("tree_plan '{id}'")));
        }
        tx.execute("UPDATE tree_plans SET is_active = 0", [])?;
        tx.execute("UPDATE tree_plans SET is_active = 1 WHERE id = ?1", [id])?;
        tx.commit()?;
        Ok(())
    }

    pub fn delete_tree_plan(&self, id: &str) -> Result<bool> {
        let conn = self.lock()?;
        Ok(conn.execute("DELETE FROM tree_plans WHERE id = ?1", [id])? > 0)
    }

    // -----------------------------------------------------------------------
    // Builds + 20-step Undo/Redo + Optimistic Locking
    // -----------------------------------------------------------------------
    fn row_to_build(r: &rusqlite::Row<'_>) -> rusqlite::Result<BuildRecord> {
        let snap_raw: Option<String> = r.get(8)?;
        let compact_snapshot_json = snap_raw.and_then(|s| serde_json::from_str(&s).ok());
        Ok(BuildRecord {
            id: r.get(0)?,
            note: r.get(1)?,
            source_kind: r.get(2)?,
            source_label: r.get(3)?,
            source_key: r.get(4)?,
            pob_original: r.get(5)?,
            pob_current: r.get(6)?,
            squire_text: r.get(7)?,
            compact_snapshot_json,
            revision: r.get(9)?,
            updated_at: r.get(10)?,
        })
    }

    pub fn list_builds(&self) -> Result<Vec<BuildRecord>> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare(
            "SELECT id, note, source_kind, source_label, source_key,
                    pob_original, pob_current, squire_text, compact_snapshot_json,
                    revision, updated_at
             FROM builds
             ORDER BY updated_at DESC, id ASC",
        )?;
        let rows = stmt.query_map([], Self::row_to_build)?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn get_build(&self, id: &str) -> Result<Option<BuildRecord>> {
        let conn = self.lock()?;
        Ok(conn
            .query_row(
                "SELECT id, note, source_kind, source_label, source_key,
                        pob_original, pob_current, squire_text, compact_snapshot_json,
                        revision, updated_at
                 FROM builds WHERE id = ?1",
                [id],
                Self::row_to_build,
            )
            .optional()?)
    }

    /// Save a build card with optional optimistic concurrency check (`expected_revision`).
    ///
    /// - When inserting a new build, initializes `revision = 1`.
    /// - When updating an existing build, verifies `expected_revision` (if provided) matches the
    ///   stored revision, returning `AdapterError::Conflict` on mismatch.
    /// - When `pob_current` changes from a previous non-empty value, pushes the old value onto
    ///   the `"undo"` stack, clears `"redo"`, and trims `"undo"` to `MAX_BUILD_REVISIONS`.
    pub fn save_build(
        &self,
        build: &BuildRecord,
        expected_revision: Option<i64>,
    ) -> Result<BuildRecord> {
        let mut conn = self.lock()?;
        let tx = conn.transaction()?;

        let existing: Option<(i64, Option<String>)> = tx
            .query_row(
                "SELECT revision, pob_current FROM builds WHERE id = ?1",
                [&build.id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;

        let snap_encoded = build
            .compact_snapshot_json
            .as_ref()
            .map(serde_json::to_string)
            .transpose()?;
        let now = if build.updated_at > 0 {
            build.updated_at
        } else {
            unix_now_secs() as i64
        };

        let next_revision = match existing {
            None => {
                if let Some(exp) = expected_revision {
                    if exp != 0 {
                        return Err(AdapterError::Conflict {
                            entity: "build".to_string(),
                            id: build.id.clone(),
                            expected: exp,
                            actual: 0,
                        });
                    }
                }
                tx.execute(
                    "INSERT INTO builds (
                        id, note, source_kind, source_label, source_key,
                        pob_original, pob_current, squire_text, compact_snapshot_json,
                        revision, updated_at
                    ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,1,?10)",
                    params![
                        build.id,
                        build.note,
                        build.source_kind,
                        build.source_label,
                        build.source_key,
                        build.pob_original,
                        build.pob_current,
                        build.squire_text,
                        snap_encoded,
                        now
                    ],
                )?;
                1
            }
            Some((actual_rev, old_pob)) => {
                if let Some(exp) = expected_revision {
                    if exp != actual_rev {
                        return Err(AdapterError::Conflict {
                            entity: "build".to_string(),
                            id: build.id.clone(),
                            expected: exp,
                            actual: actual_rev,
                        });
                    }
                }
                if let (Some(prev), Some(next)) = (&old_pob, &build.pob_current) {
                    if prev != next {
                        Self::push_revision_tx(&tx, &build.id, "undo", prev, now)?;
                        tx.execute(
                            "DELETE FROM build_revisions WHERE build_id = ?1 AND direction = 'redo'",
                            [&build.id],
                        )?;
                        Self::trim_revisions_tx(&tx, &build.id, "undo")?;
                    }
                }
                let new_rev = actual_rev + 1;
                tx.execute(
                    "UPDATE builds SET
                        note = ?2,
                        source_kind = ?3,
                        source_label = ?4,
                        source_key = ?5,
                        pob_original = ?6,
                        pob_current = ?7,
                        squire_text = ?8,
                        compact_snapshot_json = ?9,
                        revision = ?10,
                        updated_at = ?11
                     WHERE id = ?1",
                    params![
                        build.id,
                        build.note,
                        build.source_kind,
                        build.source_label,
                        build.source_key,
                        build.pob_original,
                        build.pob_current,
                        build.squire_text,
                        snap_encoded,
                        new_rev,
                        now
                    ],
                )?;
                new_rev
            }
        };

        tx.commit()?;
        let mut out = build.clone();
        out.revision = next_revision;
        out.updated_at = now;
        Ok(out)
    }

    /// Update only a build's current PoB code, recording an undo entry and checking revision lock.
    pub fn update_build_pob(
        &self,
        id: &str,
        new_pob: &str,
        expected_revision: Option<i64>,
    ) -> Result<BuildRecord> {
        let mut conn = self.lock()?;
        let tx = conn.transaction()?;
        let row: Option<(i64, Option<String>)> = tx
            .query_row(
                "SELECT revision, pob_current FROM builds WHERE id = ?1",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let Some((actual_rev, old_pob)) = row else {
            return Err(AdapterError::NotFound(format!("build '{id}'")));
        };
        if let Some(exp) = expected_revision {
            if exp != actual_rev {
                return Err(AdapterError::Conflict {
                    entity: "build".to_string(),
                    id: id.to_string(),
                    expected: exp,
                    actual: actual_rev,
                });
            }
        }
        let now = unix_now_secs() as i64;
        if let Some(prev) = old_pob {
            if prev != new_pob {
                Self::push_revision_tx(&tx, id, "undo", &prev, now)?;
                tx.execute(
                    "DELETE FROM build_revisions WHERE build_id = ?1 AND direction = 'redo'",
                    [id],
                )?;
                Self::trim_revisions_tx(&tx, id, "undo")?;
            }
        }
        let new_rev = actual_rev + 1;
        tx.execute(
            "UPDATE builds SET pob_current = ?2, revision = ?3, updated_at = ?4 WHERE id = ?1",
            params![id, new_pob, new_rev, now],
        )?;
        let updated = tx.query_row(
            "SELECT id, note, source_kind, source_label, source_key,
                    pob_original, pob_current, squire_text, compact_snapshot_json,
                    revision, updated_at
             FROM builds WHERE id = ?1",
            [id],
            Self::row_to_build,
        )?;
        tx.commit()?;
        Ok(updated)
    }

    /// Undo the most recent PoB edit for a build.
    pub fn undo_build_pob(
        &self,
        id: &str,
        expected_revision: Option<i64>,
    ) -> Result<BuildRecord> {
        self.step_build_revision(id, "undo", "redo", expected_revision)
    }

    /// Redo the most recently undone PoB edit for a build.
    pub fn redo_build_pob(
        &self,
        id: &str,
        expected_revision: Option<i64>,
    ) -> Result<BuildRecord> {
        self.step_build_revision(id, "redo", "undo", expected_revision)
    }

    fn step_build_revision(
        &self,
        id: &str,
        pop_dir: &str,
        push_dir: &str,
        expected_revision: Option<i64>,
    ) -> Result<BuildRecord> {
        let mut conn = self.lock()?;
        let tx = conn.transaction()?;

        let row: Option<(i64, Option<String>)> = tx
            .query_row(
                "SELECT revision, pob_current FROM builds WHERE id = ?1",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let Some((actual_rev, current_pob)) = row else {
            return Err(AdapterError::NotFound(format!("build '{id}'")));
        };
        if let Some(exp) = expected_revision {
            if exp != actual_rev {
                return Err(AdapterError::Conflict {
                    entity: "build".to_string(),
                    id: id.to_string(),
                    expected: exp,
                    actual: actual_rev,
                });
            }
        }

        let target: Option<(i64, String)> = tx
            .query_row(
                "SELECT seq, pob_code FROM build_revisions
                 WHERE build_id = ?1 AND direction = ?2
                 ORDER BY seq DESC LIMIT 1",
                params![id, pop_dir],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let Some((seq, target_pob)) = target else {
            return Err(AdapterError::NotFound(format!(
                "no '{pop_dir}' revision available for build '{id}'"
            )));
        };

        let now = unix_now_secs() as i64;
        tx.execute(
            "DELETE FROM build_revisions WHERE build_id = ?1 AND seq = ?2",
            params![id, seq],
        )?;
        if let Some(cur) = current_pob {
            Self::push_revision_tx(&tx, id, push_dir, &cur, now)?;
            Self::trim_revisions_tx(&tx, id, push_dir)?;
        }
        let new_rev = actual_rev + 1;
        tx.execute(
            "UPDATE builds SET pob_current = ?2, revision = ?3, updated_at = ?4 WHERE id = ?1",
            params![id, target_pob, new_rev, now],
        )?;
        let updated = tx.query_row(
            "SELECT id, note, source_kind, source_label, source_key,
                    pob_original, pob_current, squire_text, compact_snapshot_json,
                    revision, updated_at
             FROM builds WHERE id = ?1",
            [id],
            Self::row_to_build,
        )?;
        tx.commit()?;
        Ok(updated)
    }

    /// Restore a specific revision sequence entry as `pob_current`, pushing the prior code onto undo.
    pub fn restore_build_revision(
        &self,
        id: &str,
        seq: i64,
        expected_revision: Option<i64>,
    ) -> Result<BuildRecord> {
        let mut conn = self.lock()?;
        let tx = conn.transaction()?;

        let row: Option<(i64, Option<String>)> = tx
            .query_row(
                "SELECT revision, pob_current FROM builds WHERE id = ?1",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let Some((actual_rev, current_pob)) = row else {
            return Err(AdapterError::NotFound(format!("build '{id}'")));
        };
        if let Some(exp) = expected_revision {
            if exp != actual_rev {
                return Err(AdapterError::Conflict {
                    entity: "build".to_string(),
                    id: id.to_string(),
                    expected: exp,
                    actual: actual_rev,
                });
            }
        }
        let target_pob: Option<String> = tx
            .query_row(
                "SELECT pob_code FROM build_revisions WHERE build_id = ?1 AND seq = ?2",
                params![id, seq],
                |r| r.get(0),
            )
            .optional()?;
        let Some(target_pob) = target_pob else {
            return Err(AdapterError::NotFound(format!(
                "revision {seq} not found for build '{id}'"
            )));
        };

        let now = unix_now_secs() as i64;
        if let Some(cur) = current_pob {
            if cur != target_pob {
                Self::push_revision_tx(&tx, id, "undo", &cur, now)?;
                tx.execute(
                    "DELETE FROM build_revisions WHERE build_id = ?1 AND direction = 'redo'",
                    [id],
                )?;
                Self::trim_revisions_tx(&tx, id, "undo")?;
            }
        }
        let new_rev = actual_rev + 1;
        tx.execute(
            "UPDATE builds SET pob_current = ?2, revision = ?3, updated_at = ?4 WHERE id = ?1",
            params![id, target_pob, new_rev, now],
        )?;
        let updated = tx.query_row(
            "SELECT id, note, source_kind, source_label, source_key,
                    pob_original, pob_current, squire_text, compact_snapshot_json,
                    revision, updated_at
             FROM builds WHERE id = ?1",
            [id],
            Self::row_to_build,
        )?;
        tx.commit()?;
        Ok(updated)
    }

    pub fn list_build_revisions(&self, build_id: &str) -> Result<Vec<BuildRevision>> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare(
            "SELECT build_id, seq, direction, pob_code, created_at
             FROM build_revisions
             WHERE build_id = ?1
             ORDER BY seq ASC",
        )?;
        let rows = stmt.query_map([build_id], |r| {
            Ok(BuildRevision {
                build_id: r.get(0)?,
                seq: r.get(1)?,
                direction: r.get(2)?,
                pob_code: r.get(3)?,
                created_at: r.get(4)?,
            })
        })?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn delete_build(&self, id: &str) -> Result<bool> {
        let conn = self.lock()?;
        Ok(conn.execute("DELETE FROM builds WHERE id = ?1", [id])? > 0)
    }

    fn push_revision_tx(
        tx: &Transaction<'_>,
        build_id: &str,
        direction: &str,
        pob_code: &str,
        created_at: i64,
    ) -> Result<i64> {
        let next_seq: i64 = tx.query_row(
            "SELECT COALESCE(MAX(seq), 0) + 1 FROM build_revisions WHERE build_id = ?1",
            [build_id],
            |r| r.get(0),
        )?;
        tx.execute(
            "INSERT INTO build_revisions (build_id, seq, direction, pob_code, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![build_id, next_seq, direction, pob_code, created_at],
        )?;
        Ok(next_seq)
    }

    fn trim_revisions_tx(tx: &Transaction<'_>, build_id: &str, direction: &str) -> Result<()> {
        let count: i64 = tx.query_row(
            "SELECT COUNT(*) FROM build_revisions WHERE build_id = ?1 AND direction = ?2",
            params![build_id, direction],
            |r| r.get(0),
        )?;
        if count > MAX_BUILD_REVISIONS as i64 {
            let excess = count - MAX_BUILD_REVISIONS as i64;
            tx.execute(
                "DELETE FROM build_revisions
                 WHERE build_id = ?1 AND direction = ?2 AND seq IN (
                     SELECT seq FROM build_revisions
                     WHERE build_id = ?1 AND direction = ?2
                     ORDER BY seq ASC LIMIT ?3
                 )",
                params![build_id, direction, excess],
            )?;
        }
        Ok(())
    }

    // -----------------------------------------------------------------------
    // Conversations & Messages
    // -----------------------------------------------------------------------
    pub fn list_conversations(&self) -> Result<Vec<ConversationRecord>> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare(
            "SELECT id, title, updated_at, meta_json
             FROM conversations
             ORDER BY updated_at DESC, id ASC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, String>(3)?,
            ))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (id, title, updated_at, raw) = row?;
            out.push(ConversationRecord {
                id,
                title,
                updated_at,
                meta_json: serde_json::from_str(&raw)?,
            });
        }
        Ok(out)
    }

    pub fn get_conversation(&self, id: &str) -> Result<Option<ConversationWithMessages>> {
        let conn = self.lock()?;
        let conv_row: Option<(String, String, i64, String)> = conn
            .query_row(
                "SELECT id, title, updated_at, meta_json FROM conversations WHERE id = ?1",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()?;
        let Some((id, title, updated_at, meta_raw)) = conv_row else {
            return Ok(None);
        };
        let mut stmt = conn.prepare(
            "SELECT id, conv_id, seq, payload_json
             FROM messages WHERE conv_id = ?1 ORDER BY seq ASC",
        )?;
        let rows = stmt.query_map([&id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, String>(3)?,
            ))
        })?;
        let mut messages = Vec::new();
        for row in rows {
            let (mid, conv_id, seq, raw) = row?;
            messages.push(MessageRecord {
                id: mid,
                conv_id,
                seq,
                payload_json: serde_json::from_str(&raw)?,
            });
        }
        Ok(Some(ConversationWithMessages {
            conversation: ConversationRecord {
                id,
                title,
                updated_at,
                meta_json: serde_json::from_str(&meta_raw)?,
            },
            messages,
        }))
    }

    pub fn save_conversation(&self, item: &ConversationWithMessages) -> Result<()> {
        let meta_encoded = serde_json::to_string(&item.conversation.meta_json)?;
        let mut conn = self.lock()?;
        let tx = conn.transaction()?;
        tx.execute(
            "INSERT INTO conversations (id, title, updated_at, meta_json)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(id) DO UPDATE SET
               title = excluded.title,
               updated_at = excluded.updated_at,
               meta_json = excluded.meta_json",
            params![
                item.conversation.id,
                item.conversation.title,
                item.conversation.updated_at,
                meta_encoded
            ],
        )?;
        tx.execute(
            "DELETE FROM messages WHERE conv_id = ?1",
            [&item.conversation.id],
        )?;
        for (idx, msg) in item.messages.iter().enumerate() {
            let seq = if msg.seq > 0 {
                msg.seq
            } else {
                (idx + 1) as i64
            };
            let payload_encoded = serde_json::to_string(&msg.payload_json)?;
            tx.execute(
                "INSERT INTO messages (id, conv_id, seq, payload_json) VALUES (?1, ?2, ?3, ?4)",
                params![msg.id, item.conversation.id, seq, payload_encoded],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn append_message(&self, msg: &MessageRecord) -> Result<i64> {
        let payload_encoded = serde_json::to_string(&msg.payload_json)?;
        let now = unix_now_secs() as i64;
        let mut conn = self.lock()?;
        let tx = conn.transaction()?;
        let next_seq: i64 = tx.query_row(
            "SELECT COALESCE(MAX(seq), 0) + 1 FROM messages WHERE conv_id = ?1",
            [&msg.conv_id],
            |r| r.get(0),
        )?;
        let seq = if msg.seq > 0 { msg.seq } else { next_seq };
        tx.execute(
            "INSERT INTO messages (id, conv_id, seq, payload_json) VALUES (?1, ?2, ?3, ?4)",
            params![msg.id, msg.conv_id, seq, payload_encoded],
        )?;
        tx.execute(
            "UPDATE conversations SET updated_at = ?2 WHERE id = ?1",
            params![msg.conv_id, now],
        )?;
        tx.commit()?;
        Ok(seq)
    }

    pub fn delete_conversation(&self, id: &str) -> Result<bool> {
        let conn = self.lock()?;
        Ok(conn.execute("DELETE FROM conversations WHERE id = ?1", [id])? > 0)
    }

    pub fn clear_conversations(&self) -> Result<()> {
        let mut conn = self.lock()?;
        let tx = conn.transaction()?;
        tx.execute("DELETE FROM messages", [])?;
        tx.execute("DELETE FROM conversations", [])?;
        tx.commit()?;
        Ok(())
    }

    // -----------------------------------------------------------------------
    // Snapshot Export / Import
    // -----------------------------------------------------------------------
    pub fn export_snapshot(&self) -> Result<UserStoreSnapshot> {
        let conn = self.lock()?;

        let mut meta = BTreeMap::new();
        {
            let mut stmt = conn.prepare("SELECT key, value FROM meta ORDER BY key ASC")?;
            let rows =
                stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
            for row in rows {
                let (k, v) = row?;
                meta.insert(k, v);
            }
        }

        let mut prefs = BTreeMap::new();
        {
            let mut stmt = conn.prepare("SELECT key, value_json FROM prefs ORDER BY key ASC")?;
            let rows =
                stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
            for row in rows {
                let (k, raw) = row?;
                prefs.insert(k, serde_json::from_str(&raw)?);
            }
        }

        let mut ai_providers = Vec::new();
        {
            let mut stmt = conn.prepare(
                "SELECT id, profile_json, updated_at FROM ai_providers ORDER BY id ASC",
            )?;
            let rows = stmt.query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, i64>(2)?,
                ))
            })?;
            for row in rows {
                let (id, raw, updated_at) = row?;
                ai_providers.push(ProviderRecord {
                    id,
                    profile_json: serde_json::from_str(&raw)?,
                    updated_at,
                });
            }
        }

        let mut custom_logic = BTreeMap::new();
        {
            let mut stmt =
                conn.prepare("SELECT lang, content FROM custom_logic ORDER BY lang ASC")?;
            let rows =
                stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
            for row in rows {
                let (k, v) = row?;
                custom_logic.insert(k, v);
            }
        }

        let mut unique_tags = BTreeMap::new();
        {
            let mut stmt =
                conn.prepare("SELECT slug, tags_json FROM unique_tags ORDER BY slug ASC")?;
            let rows =
                stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
            for row in rows {
                let (slug, raw) = row?;
                unique_tags.insert(slug, serde_json::from_str(&raw)?);
            }
        }

        let mut tree_plans = Vec::new();
        {
            let mut stmt = conn.prepare(
                "SELECT id, is_active, name, data_json, updated_at FROM tree_plans ORDER BY updated_at DESC, id ASC",
            )?;
            let rows = stmt.query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)? != 0,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, i64>(4)?,
                ))
            })?;
            for row in rows {
                let (id, is_active, name, raw, updated_at) = row?;
                tree_plans.push(TreePlanRecord {
                    id,
                    is_active,
                    name,
                    data_json: serde_json::from_str(&raw)?,
                    updated_at,
                });
            }
        }

        let mut builds = Vec::new();
        {
            let mut stmt = conn.prepare(
                "SELECT id, note, source_kind, source_label, source_key,
                        pob_original, pob_current, squire_text, compact_snapshot_json,
                        revision, updated_at
                 FROM builds ORDER BY updated_at DESC, id ASC",
            )?;
            let rows = stmt.query_map([], Self::row_to_build)?;
            for r in rows {
                builds.push(r?);
            }
        }

        let mut build_revisions = Vec::new();
        {
            let mut stmt = conn.prepare(
                "SELECT build_id, seq, direction, pob_code, created_at
                 FROM build_revisions ORDER BY build_id ASC, seq ASC",
            )?;
            let rows = stmt.query_map([], |r| {
                Ok(BuildRevision {
                    build_id: r.get(0)?,
                    seq: r.get(1)?,
                    direction: r.get(2)?,
                    pob_code: r.get(3)?,
                    created_at: r.get(4)?,
                })
            })?;
            for r in rows {
                build_revisions.push(r?);
            }
        }

        let mut conversations = Vec::new();
        {
            let mut conv_stmt = conn.prepare(
                "SELECT id, title, updated_at, meta_json FROM conversations ORDER BY updated_at DESC, id ASC",
            )?;
            let conv_rows: Vec<(String, String, i64, String)> = conv_stmt
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?
                .collect::<rusqlite::Result<Vec<_>>>()?;

            let mut msg_stmt = conn.prepare(
                "SELECT id, conv_id, seq, payload_json FROM messages WHERE conv_id = ?1 ORDER BY seq ASC",
            )?;
            for (cid, title, updated_at, meta_raw) in conv_rows {
                let msg_rows = msg_stmt.query_map([&cid], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, i64>(2)?,
                        r.get::<_, String>(3)?,
                    ))
                })?;
                let mut messages = Vec::new();
                for mr in msg_rows {
                    let (mid, conv_id, seq, raw) = mr?;
                    messages.push(MessageRecord {
                        id: mid,
                        conv_id,
                        seq,
                        payload_json: serde_json::from_str(&raw)?,
                    });
                }
                conversations.push(ConversationWithMessages {
                    conversation: ConversationRecord {
                        id: cid,
                        title,
                        updated_at,
                        meta_json: serde_json::from_str(&meta_raw)?,
                    },
                    messages,
                });
            }
        }

        Ok(UserStoreSnapshot {
            meta,
            prefs,
            ai_providers,
            custom_logic,
            unique_tags,
            tree_plans,
            builds,
            build_revisions,
            conversations,
        })
    }

    /// Replace all user data inside a single transaction from a `UserStoreSnapshot`.
    pub fn import_snapshot(&self, snapshot: &UserStoreSnapshot) -> Result<()> {
        let now = unix_now_secs() as i64;
        let mut conn = self.lock()?;
        let tx = conn.transaction()?;

        for table in [
            "messages",
            "conversations",
            "build_revisions",
            "builds",
            "tree_plans",
            "unique_tags",
            "custom_logic",
            "ai_providers",
            "prefs",
            "meta",
        ] {
            tx.execute(&format!("DELETE FROM {table}"), [])?;
        }

        for (k, v) in &snapshot.meta {
            tx.execute("INSERT INTO meta (key, value) VALUES (?1, ?2)", params![k, v])?;
        }
        for (k, v) in &snapshot.prefs {
            let enc = serde_json::to_string(v)?;
            tx.execute(
                "INSERT INTO prefs (key, value_json, updated_at) VALUES (?1, ?2, ?3)",
                params![k, enc, now],
            )?;
        }
        for p in &snapshot.ai_providers {
            let enc = serde_json::to_string(&p.profile_json)?;
            tx.execute(
                "INSERT INTO ai_providers (id, profile_json, updated_at) VALUES (?1, ?2, ?3)",
                params![p.id, enc, p.updated_at],
            )?;
        }
        for (lang, content) in &snapshot.custom_logic {
            tx.execute(
                "INSERT INTO custom_logic (lang, content, updated_at) VALUES (?1, ?2, ?3)",
                params![lang, content, now],
            )?;
        }
        for (slug, tags) in &snapshot.unique_tags {
            let enc = serde_json::to_string(tags)?;
            tx.execute(
                "INSERT INTO unique_tags (slug, tags_json) VALUES (?1, ?2)",
                params![slug, enc],
            )?;
        }
        for t in &snapshot.tree_plans {
            let enc = serde_json::to_string(&t.data_json)?;
            tx.execute(
                "INSERT INTO tree_plans (id, is_active, name, data_json, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![t.id, if t.is_active { 1i64 } else { 0i64 }, t.name, enc, t.updated_at],
            )?;
        }
        for b in &snapshot.builds {
            let snap_enc = b
                .compact_snapshot_json
                .as_ref()
                .map(serde_json::to_string)
                .transpose()?;
            tx.execute(
                "INSERT INTO builds (
                    id, note, source_kind, source_label, source_key,
                    pob_original, pob_current, squire_text, compact_snapshot_json,
                    revision, updated_at
                ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)",
                params![
                    b.id,
                    b.note,
                    b.source_kind,
                    b.source_label,
                    b.source_key,
                    b.pob_original,
                    b.pob_current,
                    b.squire_text,
                    snap_enc,
                    b.revision.max(1),
                    b.updated_at
                ],
            )?;
        }
        for r in &snapshot.build_revisions {
            tx.execute(
                "INSERT INTO build_revisions (build_id, seq, direction, pob_code, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![r.build_id, r.seq, r.direction, r.pob_code, r.created_at],
            )?;
        }
        for c in &snapshot.conversations {
            let meta_enc = serde_json::to_string(&c.conversation.meta_json)?;
            tx.execute(
                "INSERT INTO conversations (id, title, updated_at, meta_json) VALUES (?1, ?2, ?3, ?4)",
                params![c.conversation.id, c.conversation.title, c.conversation.updated_at, meta_enc],
            )?;
            for (idx, m) in c.messages.iter().enumerate() {
                let seq = if m.seq > 0 { m.seq } else { (idx + 1) as i64 };
                let pay_enc = serde_json::to_string(&m.payload_json)?;
                tx.execute(
                    "INSERT INTO messages (id, conv_id, seq, payload_json) VALUES (?1, ?2, ?3, ?4)",
                    params![m.id, c.conversation.id, seq, pay_enc],
                )?;
            }
        }

        tx.commit()?;
        Ok(())
    }
}
