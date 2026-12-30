//! Bit-exact PoE2 Timeless Jewel engine (TinyMT32, Heroic Tragedy & Undying Hate,
//! parallel/sequential seed sweep, Trade 2 URLs).
//!
//! Core computation is completely independent of `rusqlite` and `rayon` so this module
//! compiles cleanly with `--no-default-features --target wasm32-unknown-unknown`.

pub mod inspect;
pub mod sweep;
pub mod tinymt32;
pub mod trade_url;

/// Exact 2^32 upper bound used for modulo rejection sampling (never truncate to `u32`).
pub const UINT32_RANGE: u64 = 1u64 << 32;
pub const LIMIT_101: u64 = UINT32_RANGE - (UINT32_RANGE % 101);
pub const MAT1: u32 = 0x8F70_11EE;
pub const MAT2: u32 = 0xFC78_FF1F;
pub const TMAT: u32 = 0x3793_FDFF;

pub use inspect::{
    ConquerorMeta, InspectKeystoneRow, InspectNotableRow, InspectRequest, InspectResult,
    JewelTypeMeta, LocalizedStats, LocalizedText, OrigNodeInfo, PoolEntry, TimelessMeta,
    TimelessPassiveDef, TimelessPreset, TimelessSocketMeta, inspect_seed, inspect_seed_with_pool,
};
pub use sweep::{SweepHit, SweepRequest, SweepResult, sweep_seeds, sweep_seeds_with_pool};
pub use tinymt32::{
    CompiledPool, OverrideSocket, TinyMt32, compute_break_u16, place_overrides, roll_notable_id,
    roll_notable_idx,
};
pub use trade_url::{
    TradeBatch, TradeConfig, TradeServerConfig, TradeUrlRequest, build_trade_batches,
    build_trade_url, norm_trade_server, percent_encode_strict,
};

#[cfg(feature = "datapack")]
use std::collections::{BTreeMap, BTreeSet, HashMap};
#[cfg(feature = "datapack")]
use std::sync::Arc;

#[cfg(feature = "datapack")]
use crate::datapack::DataPack;
#[cfg(feature = "datapack")]
use crate::model::Lang;
#[cfg(feature = "datapack")]
use crate::{CoreError, Result};

/// Load `TimelessMeta` lazily cached on `DataPack` (zero-copy `Arc`).
#[cfg(feature = "datapack")]
pub fn load_timeless_meta_cached(pack: &DataPack) -> Result<Arc<TimelessMeta>> {
    pack.get_or_try_init_timeless_meta(|| load_timeless_meta_uncached(pack))
}

/// Load `TimelessMeta` from `core.sqlite::timeless_meta` (backed by lazy `DataPack` cache).
#[cfg(feature = "datapack")]
pub fn load_timeless_meta(pack: &DataPack) -> Result<TimelessMeta> {
    Ok((*load_timeless_meta_cached(pack)?).clone())
}

#[cfg(feature = "datapack")]
fn load_timeless_meta_uncached(pack: &DataPack) -> Result<TimelessMeta> {
    let mut map = serde_json::Map::new();
    pack.with_conn(None, |conn| {
        let mut stmt = conn.prepare_cached("SELECT key, value_json FROM timeless_meta")?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let key: String = row.get(0)?;
            let val_raw: String = row.get(1)?;
            let val: serde_json::Value = serde_json::from_str(&val_raw)
                .map_err(|e| CoreError::DataPack(format!("timeless_meta.{key}: {e}")))?;
            map.insert(key, val);
        }
        Ok(())
    })?;
    serde_json::from_value(serde_json::Value::Object(map))
        .map_err(|e| CoreError::DataPack(format!("deserialize TimelessMeta: {e}")))
}

/// Load all precompiled weighted notable pools keyed by jewel type ID (lazily cached on `DataPack`).
#[cfg(feature = "datapack")]
pub fn load_timeless_pools_cached(pack: &DataPack) -> Result<Arc<HashMap<u32, CompiledPool>>> {
    pack.get_or_try_init_timeless_pools(|| {
        let meta = load_timeless_meta_cached(pack)?;
        let mut pools = HashMap::new();
        for jt in &meta.jewel_types {
            if let Some(pool) = meta.compile_pool(jt.id) {
                pools.insert(jt.id, pool);
            }
        }
        Ok(pools)
    })
}

/// Load `TradeConfig` lazily cached on `DataPack` (zero-copy `Arc`).
#[cfg(feature = "datapack")]
pub fn load_trade_config_cached(pack: &DataPack) -> Result<Arc<TradeConfig>> {
    pack.get_or_try_init_trade_config(|| load_trade_config_uncached(pack))
}

/// Load `TradeConfig` from `core.sqlite::trade_config` (backed by lazy `DataPack` cache).
#[cfg(feature = "datapack")]
pub fn load_trade_config(pack: &DataPack) -> Result<TradeConfig> {
    Ok((*load_trade_config_cached(pack)?).clone())
}

#[cfg(feature = "datapack")]
fn load_trade_config_uncached(pack: &DataPack) -> Result<TradeConfig> {
    let mut map = serde_json::Map::new();
    pack.with_conn(None, |conn| {
        let mut stmt = conn.prepare_cached("SELECT key, value_json FROM trade_config")?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let key: String = row.get(0)?;
            let val_raw: String = row.get(1)?;
            let val: serde_json::Value = serde_json::from_str(&val_raw)
                .map_err(|e| CoreError::DataPack(format!("trade_config.{key}: {e}")))?;
            map.insert(key, val);
        }
        Ok(())
    })?;
    serde_json::from_value(serde_json::Value::Object(map))
        .map_err(|e| CoreError::DataPack(format!("deserialize TradeConfig: {e}")))
}

/// Load original passive node names & stats lazily cached per `Lang` on `DataPack`.
#[cfg(feature = "datapack")]
pub fn load_orig_nodes_cached(
    pack: &DataPack,
    lang: Lang,
) -> Result<Arc<HashMap<u32, OrigNodeInfo>>> {
    pack.get_or_try_init_timeless_orig_nodes(lang, || load_orig_nodes_uncached(pack, lang))
}

/// Load original passive node names & stats indexed by numeric node ID for enriching `inspect_seed`.
/// Backed by `DataPack`'s lazy per-language cache.
#[cfg(feature = "datapack")]
pub fn load_orig_nodes(pack: &DataPack, lang: Lang) -> Result<HashMap<u32, OrigNodeInfo>> {
    Ok((*load_orig_nodes_cached(pack, lang)?).clone())
}

#[cfg(feature = "datapack")]
fn load_orig_nodes_uncached(pack: &DataPack, lang: Lang) -> Result<HashMap<u32, OrigNodeInfo>> {
    let mut out = HashMap::new();
    pack.with_conn(Some(lang), |conn| {
        let mut stmt = conn.prepare_cached(
            "SELECT entity_id, payload_json FROM lang.i18n_records WHERE entity_type = 'passive'",
        )?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let id_str: String = row.get(0)?;
            let Ok(nid) = id_str.parse::<u32>() else {
                continue;
            };
            let raw: String = row.get(1)?;
            let val: serde_json::Value = match serde_json::from_str(&raw) {
                Ok(v) => v,
                Err(_) => continue,
            };
            let name = val
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let stats = val
                .get("stats")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|x| x.as_str().map(|s| s.to_string()))
                        .collect()
                })
                .unwrap_or_default();
            out.insert(nid, OrigNodeInfo { name, stats });
        }
        Ok(())
    })?;
    Ok(out)
}

/// Inspect a single Timeless Jewel seed using lazily cached `TimelessMeta`, `CompiledPool`, and `OrigNodeInfo`.
#[cfg(feature = "datapack")]
pub fn inspect_seed_cached(pack: &DataPack, req: &InspectRequest) -> Result<InspectResult> {
    let meta = load_timeless_meta_cached(pack)?;
    let pools = load_timeless_pools_cached(pack)?;
    let pool = pools
        .get(&req.jewel_type)
        .ok_or_else(|| CoreError::NotFound(format!("Missing pool for jewel type {}", req.jewel_type)))?;
    let orig_nodes = load_orig_nodes_cached(pack, req.lang)?;
    inspect_seed_with_pool(&meta, pool, req, Some(&orig_nodes))
}

/// Sweep Timeless Jewel seeds using lazily cached `TimelessMeta` and `CompiledPool`.
#[cfg(feature = "datapack")]
pub fn sweep_seeds_cached(
    pack: &DataPack,
    req: &SweepRequest,
    cancel: Option<&std::sync::atomic::AtomicBool>,
    progress: Option<&(dyn Fn(u32, u32) + Sync)>,
) -> Result<SweepResult> {
    let meta = load_timeless_meta_cached(pack)?;
    let pools = load_timeless_pools_cached(pack)?;
    let pool = pools
        .get(&req.jewel_type)
        .ok_or_else(|| CoreError::NotFound(format!("Missing pool for jewel type {}", req.jewel_type)))?;
    sweep_seeds_with_pool(&meta, pool, req, cancel, progress)
}

#[cfg(feature = "datapack")]
fn clean_node_name(raw: &str) -> String {
    let s = raw.trim();
    if let (Some(open), Some(close)) = (s.rfind('('), s.rfind(')')) {
        if close == s.len() - 1 && open < close {
            let inner = s[open + 1..close].trim();
            if inner.chars().any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c)) {
                return inner.to_string();
            }
        }
    }
    s.to_string()
}

#[cfg(feature = "datapack")]
fn is_attr_node(name: &str, stats: &[String]) -> bool {
    let low = name.to_ascii_lowercase();
    if matches!(
        low.as_str(),
        "attribute" | "strength" | "dexterity" | "intelligence" | "属性" | "屬性" | "力量" | "敏捷" | "智慧"
    ) {
        return true;
    }
    stats.iter().any(|s| {
        s.contains("Choose an Attribute")
            || s.contains("选择一项属性")
            || s.contains("選擇一項屬性")
            || s.contains("+5 to Strength")
            || s.contains("+5 to Dexterity")
            || s.contains("+5 to Intelligence")
    })
}

/// Build (and lazily cache on `DataPack`) the localized Timeless Jewel UI payload.
#[cfg(feature = "datapack")]
pub fn get_ui_payload_cached(pack: &DataPack, lang: Lang) -> Result<Arc<serde_json::Value>> {
    pack.get_or_try_init_timeless_ui_payload(lang, || build_ui_payload(pack, lang))
}

/// Build the localized Timeless Jewel UI payload (metadata + local socket subgraphs).
/// Backed by `DataPack`'s lazy per-language cache.
#[cfg(feature = "datapack")]
pub fn get_ui_payload(pack: &DataPack, lang: Lang) -> Result<serde_json::Value> {
    Ok((*get_ui_payload_cached(pack, lang)?).clone())
}

#[cfg(feature = "datapack")]
fn build_ui_payload(pack: &DataPack, lang: Lang) -> Result<serde_json::Value> {
    let meta = load_timeless_meta_cached(pack)?;
    let trade_cfg = load_trade_config_cached(pack)?;
    let graph = crate::tree::load_passive_graph_cached(pack, lang)?;

    let mut passives_loc = serde_json::Map::new();
    for (pid, pdef) in &meta.passives {
        let name = {
            let n = pdef.name.pick(lang);
            if n.is_empty() { pid.as_str() } else { n }
        };
        let name_en = if pdef.name.en.is_empty() {
            pid.as_str()
        } else {
            pdef.name.en.as_str()
        };
        passives_loc.insert(
            pid.clone(),
            serde_json::json!({
                "id": pid,
                "name": name,
                "nameEn": name_en,
                "stats": pdef.stats.pick(lang),
            }),
        );
    }

    let jewel_types: Vec<serde_json::Value> = meta
        .jewel_types
        .iter()
        .map(|j| {
            serde_json::json!({
                "id": j.id,
                "slug": j.slug,
                "name": j.name.pick(lang),
                "nameEn": j.name.en,
                "seedMin": j.seed_min,
                "seedMax": j.seed_max,
                "radius": j.radius,
            })
        })
        .collect();

    let mut conquerors = serde_json::Map::new();
    for (ver, clist) in &meta.conquerors {
        let arr: Vec<serde_json::Value> = clist
            .iter()
            .map(|c| {
                let ks = passives_loc.get(&c.keystone_id);
                serde_json::json!({
                    "key": c.key,
                    "name": c.name.pick(lang),
                    "nameEn": c.name.en,
                    "keystoneId": c.keystone_id,
                    "keystoneName": ks.and_then(|v| v.get("name")).and_then(|v| v.as_str()).unwrap_or(&c.keystone_id),
                    "keystoneStats": ks.and_then(|v| v.get("stats")).cloned().unwrap_or_else(|| serde_json::json!([])),
                    "tradeId": c.trade_id,
                })
            })
            .collect();
        conquerors.insert(ver.clone(), serde_json::Value::Array(arr));
    }

    let mut presets = serde_json::Map::new();
    for (ver, plist) in &meta.presets {
        let arr: Vec<serde_json::Value> = plist
            .iter()
            .map(|p| {
                serde_json::json!({
                    "id": p.id,
                    "label": p.label.pick(lang),
                    "ids": p.ids,
                    "minTotal": p.min_total,
                })
            })
            .collect();
        presets.insert(ver.clone(), serde_json::Value::Array(arr));
    }

    let small_nodes: Vec<_> = graph
        .nodes
        .values()
        .filter(|n| {
            matches!(n.node_type.as_str(), "小天赋" | "小天賦" | "Small")
                && n.x.is_some()
                && n.y.is_some()
        })
        .collect();

    let mut node_catalog: BTreeMap<String, serde_json::Value> = BTreeMap::new();
    let mut sockets_out = Vec::with_capacity(meta.sockets.len());

    for sock in &meta.sockets {
        let sx = sock.x;
        let sy = sock.y;
        let radius = 1200.0f64;

        let mut local_smalls = Vec::new();
        let mut local_id_set: BTreeSet<String> = BTreeSet::new();
        local_id_set.insert(sock.id.to_string());
        for &nid in &sock.notables {
            local_id_set.insert(nid.to_string());
        }
        for &kid in &sock.keystones {
            local_id_set.insert(kid.to_string());
        }

        for sm in &small_nodes {
            let (Some(mx), Some(my)) = (sm.x, sm.y) else {
                continue;
            };
            if (mx - sx).hypot(my - sy) <= radius {
                if let Ok(sm_id) = sm.id.parse::<u32>() {
                    let is_attr = is_attr_node(&sm.name, &sm.stats);
                    local_smalls.push(serde_json::json!({
                        "id": sm_id,
                        "x": (mx * 10.0).round() / 10.0,
                        "y": (my * 10.0).round() / 10.0,
                        "a": if is_attr { 1 } else { 0 },
                    }));
                    local_id_set.insert(sm.id.clone());
                }
            }
        }

        for nid in std::iter::once(sock.id)
            .chain(sock.notables.iter().copied())
            .chain(sock.keystones.iter().copied())
        {
            let nid_s = nid.to_string();
            if node_catalog.contains_key(&nid_s) {
                continue;
            }
            if let Some(nd) = graph.nodes.get(&nid_s) {
                let cleaned = clean_node_name(&nd.name);
                let name = if cleaned.is_empty() {
                    if nd.name.is_empty() {
                        format!("#{nid}")
                    } else {
                        nd.name.clone()
                    }
                } else {
                    cleaned
                };
                node_catalog.insert(
                    nid_s,
                    serde_json::json!({
                        "id": nid,
                        "name": name,
                        "stats": nd.stats,
                        "x": (nd.x.unwrap_or(0.0) * 10.0).round() / 10.0,
                        "y": (nd.y.unwrap_or(0.0) * 10.0).round() / 10.0,
                        "type": nd.node_type,
                    }),
                );
            }
        }

        let mut seen_edges: BTreeSet<(u32, u32)> = BTreeSet::new();
        let mut local_edges = Vec::new();
        for nid_s in &local_id_set {
            let Some(nd) = graph.nodes.get(nid_s) else {
                continue;
            };
            let Ok(a) = nid_s.parse::<u32>() else {
                continue;
            };
            for nb_s in &nd.neighbors {
                if !local_id_set.contains(nb_s) {
                    continue;
                }
                let Ok(b) = nb_s.parse::<u32>() else {
                    continue;
                };
                let edge = if a < b { (a, b) } else { (b, a) };
                if seen_edges.insert(edge) {
                    local_edges.push(serde_json::json!([edge.0, edge.1]));
                }
            }
        }

        let nearest_name = sock.nearest.pick(lang);
        let zone_name = sock.zone.pick(lang);
        let label = match lang {
            Lang::En => format!(
                "{nearest_name} ({}h · {zone_name} · {} notables · ≤{}T)",
                sock.clock,
                sock.notables.len(),
                sock.max_base_tribute
            ),
            Lang::Tw => format!(
                "{nearest_name} 附近（{}點 · {zone_name} · {} 大點 · 貢品≤{}）",
                sock.clock,
                sock.notables.len(),
                sock.max_base_tribute
            ),
            Lang::Zh => format!(
                "{nearest_name} 附近（{}点 · {zone_name} · {} 大点 · 贡品≤{}）",
                sock.clock,
                sock.notables.len(),
                sock.max_base_tribute
            ),
        };

        sockets_out.push(serde_json::json!({
            "id": sock.id,
            "slot": sock.slot,
            "x": sx,
            "y": sy,
            "clock": sock.clock,
            "zone": zone_name,
            "nearest": nearest_name,
            "label": label,
            "notables": sock.notables,
            "keystones": sock.keystones,
            "smalls": local_smalls,
            "edges": local_edges,
            "smallCount": sock.small_count,
            "attrCount": sock.attr_count,
            "maxBaseTribute": sock.max_base_tribute,
        }));
    }

    let mut trade_servers = Vec::new();
    for key in ["cn", "intl", "tw"] {
        if let Some(srv) = trade_cfg.servers.get(key) {
            trade_servers.push(serde_json::json!({
                "key": srv.key,
                "label": srv.label.pick(lang),
                "defaultLeague": srv.default_league,
                "leagues": srv.leagues,
            }));
        }
    }

    Ok(serde_json::json!({
        "version": meta.version,
        "lang": lang.as_str(),
        "leagues": trade_cfg.leagues,
        "tradeServers": trade_servers,
        "jewelTypes": jewel_types,
        "conquerors": conquerors,
        "pools": meta.pools,
        "overrides": meta.overrides,
        "overrideTargets": meta.override_targets,
        "overrideSockets": meta.override_sockets,
        "passives": passives_loc,
        "presets": presets,
        "sockets": sockets_out,
        "nodes": node_catalog,
    }))
}

#[cfg(all(test, feature = "datapack"))]
mod tests {
    use super::*;
    use base64::Engine as _;
    use base64::engine::general_purpose::URL_SAFE;
    use flate2::read::GzDecoder;
    use std::io::Read;
    use std::path::PathBuf;
    use std::sync::atomic::AtomicBool;

    fn repo_root() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("..")
    }

    fn open_pack() -> DataPack {
        DataPack::open(repo_root().join("dist").join("packs").join("1.0.1"))
            .expect("open compiled datapack 1.0.1")
    }

    fn decode_gzip_url_payload(url: &str) -> (String, String) {
        let (prefix, b64) = url.rsplit_once('/').expect("gzip url has path segment");
        let compressed = URL_SAFE.decode(b64).expect("valid url-safe base64");
        let mut decoder = GzDecoder::new(&compressed[..]);
        let mut out = String::new();
        decoder.read_to_string(&mut out).expect("valid gzip stream");
        (prefix.to_string(), out)
    }

    #[test]
    fn parity_timeless_seeds_all_135_entries() {
        let pack = open_pack();
        let meta = load_timeless_meta(&pack).expect("load timeless_meta");
        let trade_cfg = load_trade_config(&pack).expect("load trade_config");

        let golden_path = repo_root()
            .join("tools")
            .join("parity")
            .join("goldens")
            .join("timeless_seeds.json");
        let raw = std::fs::read_to_string(&golden_path).expect("read timeless_seeds.json");
        let golden: serde_json::Value = serde_json::from_str(&raw).expect("parse golden json");

        let inspections = golden["inspections"].as_array().expect("inspections array");
        assert_eq!(inspections.len(), 126, "expected 126 seed inspections");

        let mut matched_seeds = 0usize;
        for (idx, item) in inspections.iter().enumerate() {
            let jewel_type = item["jewel_type"].as_u64().unwrap() as u32;
            let seed = item["seed"].as_u64().unwrap() as u32;
            let socket_id = item["socket_id"].as_u64().unwrap() as u32;
            let override1 = item.get("override1").and_then(|v| v.as_str()).unwrap_or("");
            let override2 = item.get("override2").and_then(|v| v.as_str()).unwrap_or("");
            let conqueror = item.get("conqueror").and_then(|v| v.as_str()).unwrap_or("");

            let res = inspect_seed(
                &meta,
                &InspectRequest {
                    jewel_type,
                    seed,
                    socket_id,
                    conqueror: conqueror.to_string(),
                    override1: override1.to_string(),
                    override2: override2.to_string(),
                    lang: Lang::En,
                },
                None,
            )
            .unwrap_or_else(|e| panic!("inspect failed at #{idx}: {e}"));

            let exp_break = item["break_u16"].as_u64().unwrap() as u16;
            assert_eq!(res.break_u16, exp_break, "break_u16 mismatch at #{idx}");

            let exp_counts: BTreeMap<String, u32> = serde_json::from_value(item["counts"].clone()).unwrap();
            assert_eq!(res.counts, exp_counts, "counts mismatch at #{idx}");

            let exp_notables = item["notables"].as_array().unwrap();
            assert_eq!(res.notables.len(), exp_notables.len(), "notables len mismatch at #{idx}");
            for (got, exp) in res.notables.iter().zip(exp_notables.iter()) {
                assert_eq!(got.node_id, exp["nodeId"].as_u64().unwrap() as u32, "nodeId at #{idx}");
                assert_eq!(got.legion_id, exp["legionId"].as_str().unwrap(), "legionId at #{idx}");
                assert_eq!(got.is_override, exp["isOverride"].as_bool().unwrap(), "isOverride at #{idx}");
            }
            matched_seeds += 1;
        }
        assert_eq!(matched_seeds, 126);

        let trade_urls = golden["trade_urls"].as_array().expect("trade_urls array");
        assert_eq!(trade_urls.len(), 9, "expected 9 trade_url sets");

        let mut matched_trade = 0usize;
        for (idx, item) in trade_urls.iter().enumerate() {
            let server = item["server"].as_str().unwrap();
            let jewel_type = item["jewel_type"].as_u64().unwrap() as u32;
            let conqueror = item["conqueror"].as_str().unwrap();
            let seeds: Vec<u32> = item["seeds"]
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_u64().unwrap() as u32)
                .collect();

            let single_got = build_trade_url(
                &meta,
                &trade_cfg,
                &TradeUrlRequest {
                    jewel_type,
                    seeds: vec![seeds[0]],
                    conqueror: conqueror.to_string(),
                    league: String::new(),
                    buyout_only: true,
                    server: server.to_string(),
                    batch_size: 4,
                },
            )
            .expect("build_trade_url");
            let single_exp = item["single"].as_str().unwrap();
            if server == "cn" {
                assert_eq!(single_got, single_exp, "CN single url mismatch at #{idx}");
            } else {
                let (p_got, j_got) = decode_gzip_url_payload(&single_got);
                let (p_exp, j_exp) = decode_gzip_url_payload(single_exp);
                assert_eq!(p_got, p_exp, "gzip single prefix mismatch at #{idx}");
                assert_eq!(j_got, j_exp, "gzip single json mismatch at #{idx}");
            }

            let batches_got = build_trade_batches(
                &meta,
                &trade_cfg,
                &TradeUrlRequest {
                    jewel_type,
                    seeds: seeds.clone(),
                    conqueror: conqueror.to_string(),
                    league: String::new(),
                    buyout_only: true,
                    server: server.to_string(),
                    batch_size: 4,
                },
            )
            .expect("build_trade_batches");
            let batches_exp = item["batches"].as_array().unwrap();
            assert_eq!(batches_got.len(), batches_exp.len(), "batches len mismatch at #{idx}");
            for (bg, be) in batches_got.iter().zip(batches_exp.iter()) {
                assert_eq!(bg.index, be["index"].as_u64().unwrap() as usize);
                let be_seeds: Vec<u32> = be["seeds"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|v| v.as_u64().unwrap() as u32)
                    .collect();
                assert_eq!(bg.seeds, be_seeds);
                let be_url = be["url"].as_str().unwrap();
                if server == "cn" {
                    assert_eq!(bg.url, be_url, "CN batch url mismatch at #{idx}");
                } else {
                    let (p_got, j_got) = decode_gzip_url_payload(&bg.url);
                    let (p_exp, j_exp) = decode_gzip_url_payload(be_url);
                    assert_eq!(p_got, p_exp, "gzip batch prefix mismatch at #{idx}");
                    assert_eq!(j_got, j_exp, "gzip batch json mismatch at #{idx}");
                }
            }
            matched_trade += 1;
        }
        assert_eq!(matched_seeds + matched_trade, 135);
    }

    #[test]
    fn sweep_seeds_matches_inspect_and_respects_cancel() {
        let pack = open_pack();
        let meta = load_timeless_meta(&pack).expect("load timeless_meta");

        let req = SweepRequest {
            jewel_type: 7,
            socket_id: 38615,
            conqueror: String::new(),
            override1: "AbyssJewelHistoricOverrideNotable_T_T_1".to_string(),
            override2: "AbyssJewelHistoricOverrideNotable_T_T_2".to_string(),
            seed_start: Some(17810),
            seed_end: Some(17820),
            target_ids: vec![
                "abyss_notable_8".to_string(),
                "AbyssJewelHistoricOverrideNotable_T_T_1".to_string(),
            ],
            min_total: 4,
            per_id_min: BTreeMap::new(),
            max_results: 50,
        };
        let res = sweep_seeds(&meta, &req, None, None).expect("sweep_seeds");
        assert_eq!(res.scanned, 11);
        assert!(!res.cancelled);
        let hit_17814 = res
            .hits
            .iter()
            .find(|h| h.seed == 17814)
            .expect("seed 17814 should match");
        assert_eq!(hit_17814.break_u16, 19668);
        assert_eq!(hit_17814.counts.get("abyss_notable_8"), Some(&3));
        assert_eq!(
            hit_17814
                .counts
                .get("AbyssJewelHistoricOverrideNotable_T_T_1"),
            Some(&1)
        );
        assert_eq!(hit_17814.total_matched, 4);

        let cancel = AtomicBool::new(true);
        let cancelled_res = sweep_seeds(&meta, &req, Some(&cancel), None).expect("sweep cancelled");
        assert!(cancelled_res.cancelled);
    }

    #[test]
    fn ui_payload_loads_cleanly() {
        let pack = open_pack();
        let payload = get_ui_payload(&pack, Lang::Zh).expect("get_ui_payload");
        assert_eq!(payload["version"], "1.0.1");
        assert_eq!(payload["sockets"].as_array().unwrap().len(), 60);
        assert_eq!(payload["jewelTypes"].as_array().unwrap().len(), 2);
    }
}
