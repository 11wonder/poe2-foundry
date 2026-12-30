//! Read-only compiled DataPack loader (`core.sqlite` + optional `ATTACH lang-<l>.sqlite`).
//!
//! Only available when the `datapack` feature is enabled (disabled for `wasm32-unknown-unknown`).

#[cfg(feature = "datapack")]
use std::collections::HashMap;
#[cfg(feature = "datapack")]
use std::hash::Hash;
#[cfg(feature = "datapack")]
use std::path::{Path, PathBuf};
#[cfg(feature = "datapack")]
use std::sync::{Arc, Mutex, OnceLock, RwLock};

#[cfg(feature = "datapack")]
use rusqlite::{Connection, OpenFlags};

#[cfg(feature = "datapack")]
use crate::diagnosis::{DiagnosisMetaCache, PassiveNodeLite};
#[cfg(feature = "datapack")]
use crate::model::Lang;
#[cfg(feature = "datapack")]
use crate::pob::editor::PobGemCatalog;
#[cfg(feature = "datapack")]
use crate::pob::item_builder::ItemCatalog;
#[cfg(feature = "datapack")]
use crate::pob::item_values::ItemTranslator;
#[cfg(feature = "datapack")]
use crate::pob::tree_write::TreeWriteRef;
#[cfg(feature = "datapack")]
use crate::timeless::{CompiledPool, OrigNodeInfo, TimelessMeta, TradeConfig};
#[cfg(feature = "datapack")]
use crate::tree::PassiveGraph;
#[cfg(feature = "datapack")]
use crate::{CoreError, Result};

#[cfg(feature = "datapack")]
struct LazySlot<T> {
    value: OnceLock<Arc<T>>,
    init_lock: Mutex<()>,
}

#[cfg(feature = "datapack")]
impl<T> Default for LazySlot<T> {
    fn default() -> Self {
        Self {
            value: OnceLock::new(),
            init_lock: Mutex::new(()),
        }
    }
}

#[cfg(feature = "datapack")]
impl<T> LazySlot<T> {
    fn get_or_try_init<F>(&self, init: F) -> Result<Arc<T>>
    where
        F: FnOnce() -> Result<T>,
    {
        if let Some(cached) = self.value.get() {
            return Ok(Arc::clone(cached));
        }
        let _guard = self
            .init_lock
            .lock()
            .map_err(|_| CoreError::DataPack("datapack lazy cache mutex poisoned".to_string()))?;
        if let Some(cached) = self.value.get() {
            return Ok(Arc::clone(cached));
        }
        let val = Arc::new(init()?);
        let _ = self.value.set(Arc::clone(&val));
        Ok(val)
    }

    #[cfg(test)]
    fn is_initialized(&self) -> bool {
        self.value.get().is_some()
    }
}

#[cfg(feature = "datapack")]
struct LazyMap<K, V> {
    map: RwLock<HashMap<K, Arc<V>>>,
}

#[cfg(feature = "datapack")]
impl<K, V> Default for LazyMap<K, V> {
    fn default() -> Self {
        Self {
            map: RwLock::new(HashMap::new()),
        }
    }
}

#[cfg(feature = "datapack")]
impl<K, V> LazyMap<K, V>
where
    K: Eq + Hash + Clone,
{
    /// Double-checked locking without holding any lock across `init()`, so
    /// nested cache lookups never deadlock and `Err` results are never cached.
    fn get_or_try_init<F>(&self, key: K, init: F) -> Result<Arc<V>>
    where
        F: FnOnce() -> Result<V>,
    {
        {
            let guard = self
                .map
                .read()
                .map_err(|_| CoreError::DataPack("datapack cache rwlock poisoned".to_string()))?;
            if let Some(cached) = guard.get(&key) {
                return Ok(Arc::clone(cached));
            }
        }
        let built = Arc::new(init()?);
        let mut guard = self
            .map
            .write()
            .map_err(|_| CoreError::DataPack("datapack cache rwlock poisoned".to_string()))?;
        let entry = guard.entry(key).or_insert_with(|| Arc::clone(&built));
        Ok(Arc::clone(entry))
    }

    #[cfg(test)]
    fn len(&self) -> usize {
        self.map.read().map(|g| g.len()).unwrap_or(0)
    }
}

#[cfg(feature = "datapack")]
#[derive(Default)]
struct DataPackCaches {
    json: LazyMap<String, serde_json::Value>,
    passive_graphs: LazyMap<Lang, PassiveGraph>,
    passive_graph_payloads: LazyMap<Lang, serde_json::Value>,
    passive_atlas: LazySlot<serde_json::Value>,
    timeless_meta: LazySlot<TimelessMeta>,
    timeless_pools: LazySlot<HashMap<u32, CompiledPool>>,
    timeless_orig_nodes: LazyMap<Lang, HashMap<u32, OrigNodeInfo>>,
    trade_config: LazySlot<TradeConfig>,
    timeless_ui_payloads: LazyMap<Lang, serde_json::Value>,
    pob_item_catalog: LazySlot<ItemCatalog>,
    pob_translators: LazyMap<Lang, ItemTranslator>,
    pob_tree_write_ref: LazySlot<TreeWriteRef>,
    pob_gem_catalog: LazySlot<PobGemCatalog>,
    diagnosis_passive_nodes: LazyMap<Lang, HashMap<String, PassiveNodeLite>>,
    diagnosis_meta: LazyMap<Lang, DiagnosisMetaCache>,
}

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
    caches: DataPackCaches,
}

#[cfg(feature = "datapack")]
impl DataPack {
    /// Open a compiled DataPack directory in strictly read-only mode.
    ///
    /// Performs zero eager cache population; all derived caches initialize lazily on first use.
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
            caches: DataPackCaches::default(),
        })
    }

    /// Lazily compute and cache a read-only JSON payload under `key`.
    ///
    /// Uses double-checked locking without holding locks across `init()`.
    /// Errors returned by `init` are never cached.
    pub fn get_or_try_init_json_cache<F>(&self, key: &str, init: F) -> Result<Arc<serde_json::Value>>
    where
        F: FnOnce() -> Result<serde_json::Value>,
    {
        {
            let guard = self
                .caches
                .json
                .map
                .read()
                .map_err(|_| CoreError::DataPack("datapack json cache rwlock poisoned".to_string()))?;
            if let Some(cached) = guard.get(key) {
                return Ok(Arc::clone(cached));
            }
        }
        let built = Arc::new(init()?);
        let mut guard = self
            .caches
            .json
            .map
            .write()
            .map_err(|_| CoreError::DataPack("datapack json cache rwlock poisoned".to_string()))?;
        let entry = guard
            .entry(key.to_string())
            .or_insert_with(|| Arc::clone(&built));
        Ok(Arc::clone(entry))
    }

    pub(crate) fn get_or_try_init_passive_graph<F>(
        &self,
        lang: Lang,
        init: F,
    ) -> Result<Arc<PassiveGraph>>
    where
        F: FnOnce() -> Result<PassiveGraph>,
    {
        self.caches.passive_graphs.get_or_try_init(lang, init)
    }

    pub(crate) fn get_or_try_init_passive_graph_payload<F>(
        &self,
        lang: Lang,
        init: F,
    ) -> Result<Arc<serde_json::Value>>
    where
        F: FnOnce() -> Result<serde_json::Value>,
    {
        self.caches.passive_graph_payloads.get_or_try_init(lang, init)
    }

    pub(crate) fn get_or_try_init_passive_atlas<F>(&self, init: F) -> Result<Arc<serde_json::Value>>
    where
        F: FnOnce() -> Result<serde_json::Value>,
    {
        self.caches.passive_atlas.get_or_try_init(init)
    }

    pub(crate) fn get_or_try_init_timeless_meta<F>(&self, init: F) -> Result<Arc<TimelessMeta>>
    where
        F: FnOnce() -> Result<TimelessMeta>,
    {
        self.caches.timeless_meta.get_or_try_init(init)
    }

    pub(crate) fn get_or_try_init_timeless_pools<F>(
        &self,
        init: F,
    ) -> Result<Arc<HashMap<u32, CompiledPool>>>
    where
        F: FnOnce() -> Result<HashMap<u32, CompiledPool>>,
    {
        self.caches.timeless_pools.get_or_try_init(init)
    }

    pub(crate) fn get_or_try_init_timeless_orig_nodes<F>(
        &self,
        lang: Lang,
        init: F,
    ) -> Result<Arc<HashMap<u32, OrigNodeInfo>>>
    where
        F: FnOnce() -> Result<HashMap<u32, OrigNodeInfo>>,
    {
        self.caches.timeless_orig_nodes.get_or_try_init(lang, init)
    }

    pub(crate) fn get_or_try_init_trade_config<F>(&self, init: F) -> Result<Arc<TradeConfig>>
    where
        F: FnOnce() -> Result<TradeConfig>,
    {
        self.caches.trade_config.get_or_try_init(init)
    }

    pub(crate) fn get_or_try_init_timeless_ui_payload<F>(
        &self,
        lang: Lang,
        init: F,
    ) -> Result<Arc<serde_json::Value>>
    where
        F: FnOnce() -> Result<serde_json::Value>,
    {
        self.caches.timeless_ui_payloads.get_or_try_init(lang, init)
    }

    pub(crate) fn get_or_try_init_pob_item_catalog<F>(&self, init: F) -> Result<Arc<ItemCatalog>>
    where
        F: FnOnce() -> Result<ItemCatalog>,
    {
        self.caches.pob_item_catalog.get_or_try_init(init)
    }

    pub(crate) fn get_or_try_init_pob_translator<F>(
        &self,
        lang: Lang,
        init: F,
    ) -> Result<Arc<ItemTranslator>>
    where
        F: FnOnce() -> Result<ItemTranslator>,
    {
        self.caches.pob_translators.get_or_try_init(lang, init)
    }

    pub(crate) fn get_or_try_init_pob_tree_write_ref<F>(&self, init: F) -> Result<Arc<TreeWriteRef>>
    where
        F: FnOnce() -> Result<TreeWriteRef>,
    {
        self.caches.pob_tree_write_ref.get_or_try_init(init)
    }

    pub(crate) fn get_or_try_init_pob_gem_catalog<F>(&self, init: F) -> Result<Arc<PobGemCatalog>>
    where
        F: FnOnce() -> Result<PobGemCatalog>,
    {
        self.caches.pob_gem_catalog.get_or_try_init(init)
    }

    pub(crate) fn get_or_try_init_diagnosis_passive_nodes<F>(
        &self,
        lang: Lang,
        init: F,
    ) -> Result<Arc<HashMap<String, PassiveNodeLite>>>
    where
        F: FnOnce() -> Result<HashMap<String, PassiveNodeLite>>,
    {
        self.caches.diagnosis_passive_nodes.get_or_try_init(lang, init)
    }

    pub(crate) fn get_or_try_init_diagnosis_meta<F>(
        &self,
        lang: Lang,
        init: F,
    ) -> Result<Arc<DiagnosisMetaCache>>
    where
        F: FnOnce() -> Result<DiagnosisMetaCache>,
    {
        self.caches.diagnosis_meta.get_or_try_init(lang, init)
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

#[cfg(all(test, feature = "datapack"))]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::thread;

    fn open_pack() -> DataPack {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("..");
        DataPack::open(root.join("dist").join("packs").join("1.0.1"))
            .expect("open compiled datapack 1.0.1")
    }

    #[test]
    fn open_performs_zero_eager_cache_population() {
        let pack = open_pack();
        assert_eq!(pack.caches.json.len(), 0);
        assert_eq!(pack.caches.passive_graphs.len(), 0);
        assert_eq!(pack.caches.passive_graph_payloads.len(), 0);
        assert!(!pack.caches.passive_atlas.is_initialized());
        assert!(!pack.caches.timeless_meta.is_initialized());
        assert!(!pack.caches.timeless_pools.is_initialized());
        assert_eq!(pack.caches.timeless_orig_nodes.len(), 0);
        assert!(!pack.caches.trade_config.is_initialized());
        assert_eq!(pack.caches.timeless_ui_payloads.len(), 0);
        assert!(!pack.caches.pob_item_catalog.is_initialized());
        assert_eq!(pack.caches.pob_translators.len(), 0);
        assert!(!pack.caches.pob_tree_write_ref.is_initialized());
        assert!(!pack.caches.pob_gem_catalog.is_initialized());
        assert_eq!(pack.caches.diagnosis_passive_nodes.len(), 0);
        assert_eq!(pack.caches.diagnosis_meta.len(), 0);
    }

    #[test]
    fn json_cache_hits_nested_errors_and_thread_safety() {
        let pack = Arc::new(open_pack());
        let calls = Arc::new(AtomicUsize::new(0));

        // Errors are never cached.
        let err = pack.get_or_try_init_json_cache("flaky", || Err(CoreError::NotFound("boom".into())));
        assert!(err.is_err());
        assert_eq!(pack.caches.json.len(), 0);

        let ok = pack
            .get_or_try_init_json_cache("flaky", || Ok(serde_json::json!({"ok": true})))
            .expect("second call succeeds");
        let ok2 = pack
            .get_or_try_init_json_cache("flaky", || panic!("should hit cache"))
            .expect("cache hit");
        assert!(Arc::ptr_eq(&ok, &ok2));
        assert_eq!(ok["ok"], true);

        // Nested call inside init must not deadlock.
        let outer = pack
            .get_or_try_init_json_cache("outer", || {
                let inner = pack.get_or_try_init_json_cache("inner", || Ok(serde_json::json!(42)))?;
                Ok(serde_json::json!({ "inner": *inner }))
            })
            .expect("nested init succeeds");
        assert_eq!(outer["inner"], 42);

        // Concurrent hits converge to a single canonical Arc.
        let mut handles = Vec::new();
        for _ in 0..8 {
            let p = Arc::clone(&pack);
            let c = Arc::clone(&calls);
            handles.push(thread::spawn(move || {
                p.get_or_try_init_json_cache("shared", || {
                    c.fetch_add(1, Ordering::Relaxed);
                    Ok(serde_json::json!({"v": 7}))
                })
                .expect("shared cache")
            }));
        }
        let results: Vec<Arc<serde_json::Value>> = handles.into_iter().map(|h| h.join().unwrap()).collect();
        for r in &results[1..] {
            assert!(Arc::ptr_eq(&results[0], r));
        }
        assert!(calls.load(Ordering::Relaxed) >= 1);
    }

    #[test]
    fn typed_lazy_caches_return_same_arc_on_hit() {
        let pack = open_pack();

        let g1 = crate::tree::load_passive_graph_cached(&pack, Lang::Zh).unwrap();
        let g2 = crate::tree::load_passive_graph_cached(&pack, Lang::Zh).unwrap();
        assert!(Arc::ptr_eq(&g1, &g2));

        let pg1 = crate::tree::get_passive_graph_cached(&pack, Lang::Zh).unwrap();
        let pg2 = crate::tree::get_passive_graph_cached(&pack, Lang::Zh).unwrap();
        assert!(Arc::ptr_eq(&pg1, &pg2));

        let pa1 = crate::tree::get_passive_atlas_cached(&pack, Lang::Zh).unwrap();
        let pa2 = crate::tree::get_passive_atlas_cached(&pack, Lang::Zh).unwrap();
        assert!(Arc::ptr_eq(&pa1, &pa2));

        let tm1 = crate::timeless::load_timeless_meta_cached(&pack).unwrap();
        let tm2 = crate::timeless::load_timeless_meta_cached(&pack).unwrap();
        assert!(Arc::ptr_eq(&tm1, &tm2));

        let tp1 = crate::timeless::load_timeless_pools_cached(&pack).unwrap();
        let tp2 = crate::timeless::load_timeless_pools_cached(&pack).unwrap();
        assert!(Arc::ptr_eq(&tp1, &tp2));

        let on1 = crate::timeless::load_orig_nodes_cached(&pack, Lang::Zh).unwrap();
        let on2 = crate::timeless::load_orig_nodes_cached(&pack, Lang::Zh).unwrap();
        assert!(Arc::ptr_eq(&on1, &on2));

        let tc1 = crate::timeless::load_trade_config_cached(&pack).unwrap();
        let tc2 = crate::timeless::load_trade_config_cached(&pack).unwrap();
        assert!(Arc::ptr_eq(&tc1, &tc2));

        let ui1 = crate::timeless::get_ui_payload_cached(&pack, Lang::Zh).unwrap();
        let ui2 = crate::timeless::get_ui_payload_cached(&pack, Lang::Zh).unwrap();
        assert!(Arc::ptr_eq(&ui1, &ui2));

        let ic1 = crate::pob::load_item_catalog_cached(&pack).unwrap();
        let ic2 = crate::pob::load_item_catalog_cached(&pack).unwrap();
        assert!(Arc::ptr_eq(&ic1, &ic2));

        let tr1 = crate::pob::load_translator_cached(&pack, Lang::Zh).unwrap();
        let tr2 = crate::pob::load_translator_cached(&pack, Lang::Zh).unwrap();
        assert!(Arc::ptr_eq(&tr1, &tr2));

        let tw1 = crate::pob::load_tree_write_ref_cached(&pack).unwrap();
        let tw2 = crate::pob::load_tree_write_ref_cached(&pack).unwrap();
        assert!(Arc::ptr_eq(&tw1, &tw2));

        let gc1 = crate::pob::load_pob_gem_catalog_cached(&pack).unwrap();
        let gc2 = crate::pob::load_pob_gem_catalog_cached(&pack).unwrap();
        assert!(Arc::ptr_eq(&gc1, &gc2));

        let dp1 = crate::diagnosis::load_passive_nodes_map_cached(&pack, Lang::Zh).unwrap();
        let dp2 = crate::diagnosis::load_passive_nodes_map_cached(&pack, Lang::Zh).unwrap();
        assert!(Arc::ptr_eq(&dp1, &dp2));

        let dm1 = crate::diagnosis::load_diagnosis_meta_cached(&pack, Lang::Zh).unwrap();
        let dm2 = crate::diagnosis::load_diagnosis_meta_cached(&pack, Lang::Zh).unwrap();
        assert!(Arc::ptr_eq(&dm1, &dm2));
    }
}
