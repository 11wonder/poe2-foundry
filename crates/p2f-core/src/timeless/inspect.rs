//! Pure `inspect_seed` implementation and `TimelessMeta` data structures.

use std::collections::{BTreeMap, HashMap};

use serde::{Deserialize, Serialize};

use crate::model::Lang;
use crate::{CoreError, Result};

use super::tinymt32::{CompiledPool, OverrideSocket, compute_break_u16, place_overrides, roll_notable_id};

/// Localized text triplet (`zh` / `tw` / `en`).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct LocalizedText {
    #[serde(default)]
    pub zh: String,
    #[serde(default)]
    pub tw: String,
    #[serde(default)]
    pub en: String,
}

impl LocalizedText {
    pub fn pick(&self, lang: Lang) -> &str {
        match lang {
            Lang::Zh => {
                if !self.zh.is_empty() {
                    &self.zh
                } else {
                    &self.en
                }
            }
            Lang::Tw => {
                if !self.tw.is_empty() {
                    &self.tw
                } else {
                    &self.en
                }
            }
            Lang::En => {
                if !self.en.is_empty() {
                    &self.en
                } else {
                    &self.zh
                }
            }
        }
    }
}

/// Localized stat lines triplet (`zh` / `tw` / `en`).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct LocalizedStats {
    #[serde(default)]
    pub zh: Vec<String>,
    #[serde(default)]
    pub tw: Vec<String>,
    #[serde(default)]
    pub en: Vec<String>,
}

impl LocalizedStats {
    pub fn pick(&self, lang: Lang) -> &[String] {
        match lang {
            Lang::Zh => &self.zh,
            Lang::Tw => &self.tw,
            Lang::En => &self.en,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JewelTypeMeta {
    pub id: u32,
    #[serde(default)]
    pub slug: String,
    pub name: LocalizedText,
    #[serde(rename = "seedMin")]
    pub seed_min: u32,
    #[serde(rename = "seedMax")]
    pub seed_max: u32,
    #[serde(default = "default_radius")]
    pub radius: u32,
}

fn default_radius() -> u32 {
    1200
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConquerorMeta {
    pub key: String,
    pub name: LocalizedText,
    #[serde(rename = "keystoneId")]
    pub keystone_id: String,
    #[serde(rename = "tradeId")]
    pub trade_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PoolEntry {
    pub id: String,
    pub w: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TimelessSocketMeta {
    pub id: u32,
    pub slot: u32,
    #[serde(default)]
    pub x: f64,
    #[serde(default)]
    pub y: f64,
    #[serde(default)]
    pub clock: u32,
    #[serde(default)]
    pub zone: LocalizedText,
    #[serde(default)]
    pub nearest: LocalizedText,
    #[serde(default)]
    pub notables: Vec<u32>,
    #[serde(default)]
    pub keystones: Vec<u32>,
    #[serde(rename = "smallCount", default)]
    pub small_count: u32,
    #[serde(rename = "attrCount", default)]
    pub attr_count: u32,
    #[serde(rename = "maxBaseTribute", default)]
    pub max_base_tribute: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TimelessPassiveDef {
    pub id: String,
    #[serde(default)]
    pub name: LocalizedText,
    #[serde(default)]
    pub stats: LocalizedStats,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TimelessPreset {
    pub id: String,
    #[serde(default)]
    pub label: LocalizedText,
    #[serde(default)]
    pub ids: Vec<String>,
    #[serde(rename = "minTotal", default)]
    pub min_total: u32,
}

/// Complete offline metadata for PoE2 Timeless Jewels (Heroic Tragedy & Undying Hate).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TimelessMeta {
    #[serde(default = "default_version")]
    pub version: String,
    #[serde(rename = "jewelTypes")]
    pub jewel_types: Vec<JewelTypeMeta>,
    #[serde(default)]
    pub conquerors: BTreeMap<String, Vec<ConquerorMeta>>,
    #[serde(default)]
    pub pools: BTreeMap<String, Vec<PoolEntry>>,
    #[serde(default)]
    pub overrides: Vec<String>,
    #[serde(rename = "overrideTargets", default)]
    pub override_targets: BTreeMap<String, u64>,
    #[serde(rename = "overrideSockets", default)]
    pub override_sockets: BTreeMap<String, OverrideSocket>,
    #[serde(default)]
    pub passives: BTreeMap<String, TimelessPassiveDef>,
    #[serde(default)]
    pub presets: BTreeMap<String, Vec<TimelessPreset>>,
    #[serde(default)]
    pub sockets: Vec<TimelessSocketMeta>,
}

fn default_version() -> String {
    "1.0.1".to_string()
}

impl TimelessMeta {
    /// Look up jewel type metadata by numeric ID (`6` = Heroic Tragedy, `7` = Undying Hate).
    pub fn jewel_type(&self, jewel_type: u32) -> Option<&JewelTypeMeta> {
        self.jewel_types.iter().find(|j| j.id == jewel_type)
    }

    /// Look up socket metadata by passive socket node ID.
    pub fn socket(&self, socket_id: u32) -> Option<&TimelessSocketMeta> {
        self.sockets.iter().find(|s| s.id == socket_id)
    }

    /// Compile the weighted notable pool for a jewel type.
    pub fn compile_pool(&self, jewel_type: u32) -> Option<CompiledPool> {
        let key = jewel_type.to_string();
        let entries = self.pools.get(&key)?;
        let pairs: Vec<(String, u32)> = entries.iter().map(|e| (e.id.clone(), e.w)).collect();
        Some(CompiledPool::from_entries(&pairs))
    }

    /// Return conquerors for the given jewel type.
    pub fn conquerors_for(&self, jewel_type: u32) -> &[ConquerorMeta] {
        let key = jewel_type.to_string();
        self.conquerors.get(&key).map(|v| v.as_slice()).unwrap_or(&[])
    }
}

/// Optional original passive tree node name/stats for enriching `inspect_seed` output.
#[derive(Debug, Clone, Default)]
pub struct OrigNodeInfo {
    pub name: String,
    pub stats: Vec<String>,
}

/// Request payload for `inspect_seed`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InspectRequest {
    #[serde(alias = "jewelType")]
    pub jewel_type: u32,
    pub seed: u32,
    #[serde(alias = "socketId")]
    pub socket_id: u32,
    #[serde(default)]
    pub conqueror: String,
    #[serde(default)]
    pub override1: String,
    #[serde(default)]
    pub override2: String,
    #[serde(default)]
    pub lang: Lang,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InspectNotableRow {
    #[serde(rename = "nodeId")]
    pub node_id: u32,
    #[serde(rename = "origName")]
    pub orig_name: String,
    #[serde(rename = "origStats")]
    pub orig_stats: Vec<String>,
    #[serde(rename = "legionId")]
    pub legion_id: String,
    #[serde(rename = "legionName")]
    pub legion_name: String,
    #[serde(rename = "legionStats")]
    pub legion_stats: Vec<String>,
    #[serde(rename = "isOverride")]
    pub is_override: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InspectKeystoneRow {
    #[serde(rename = "nodeId")]
    pub node_id: u32,
    #[serde(rename = "origName")]
    pub orig_name: String,
    #[serde(rename = "origStats")]
    pub orig_stats: Vec<String>,
    #[serde(rename = "legionId")]
    pub legion_id: String,
    #[serde(rename = "legionName")]
    pub legion_name: String,
    #[serde(rename = "legionStats")]
    pub legion_stats: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InspectResult {
    #[serde(rename = "jewelType")]
    pub jewel_type: u32,
    pub seed: u32,
    #[serde(rename = "socketId")]
    pub socket_id: u32,
    pub slot: u32,
    #[serde(rename = "breakU16")]
    pub break_u16: u16,
    pub conqueror: String,
    #[serde(rename = "maxBaseTribute")]
    pub max_base_tribute: u32,
    pub counts: BTreeMap<String, u32>,
    pub notables: Vec<InspectNotableRow>,
    pub keystones: Vec<InspectKeystoneRow>,
}

/// Compute exact passive transformations for a given seed and socket (pure, no I/O).
pub fn inspect_seed(
    meta: &TimelessMeta,
    req: &InspectRequest,
    orig_nodes: Option<&HashMap<u32, OrigNodeInfo>>,
) -> Result<InspectResult> {
    let pool = meta
        .compile_pool(req.jewel_type)
        .ok_or_else(|| CoreError::NotFound(format!("Missing pool for jewel type {}", req.jewel_type)))?;
    inspect_seed_with_pool(meta, &pool, req, orig_nodes)
}

/// Compute exact passive transformations using a precompiled `CompiledPool` (pure, zero-allocation pool lookup).
pub fn inspect_seed_with_pool(
    meta: &TimelessMeta,
    pool: &CompiledPool,
    req: &InspectRequest,
    orig_nodes: Option<&HashMap<u32, OrigNodeInfo>>,
) -> Result<InspectResult> {
    let jinfo = meta
        .jewel_type(req.jewel_type)
        .ok_or_else(|| CoreError::InvalidInput(format!("Unsupported jewel type: {}", req.jewel_type)))?;
    if req.seed < jinfo.seed_min || req.seed > jinfo.seed_max {
        return Err(CoreError::InvalidInput(format!(
            "Seed {} out of range [{}, {}]",
            req.seed, jinfo.seed_min, jinfo.seed_max
        )));
    }
    let sock = meta
        .socket(req.socket_id)
        .ok_or_else(|| CoreError::InvalidInput(format!("Unknown jewel socket: {}", req.socket_id)))?;

    let brk = compute_break_u16(req.seed, req.jewel_type, sock.slot);

    let mut ov_map: BTreeMap<u32, &str> = BTreeMap::new();
    if req.jewel_type == 7 && !req.override1.is_empty() {
        let ov2_opt = if req.override2.is_empty() {
            None
        } else {
            Some(req.override2.as_str())
        };
        let (n1, n2) = place_overrides(
            req.socket_id,
            brk,
            &meta.override_sockets,
            &meta.override_targets,
            Some(req.override1.as_str()),
            ov2_opt,
        );
        if let Some(id1) = n1 {
            ov_map.insert(id1, req.override1.as_str());
        }
        if let (Some(id2), Some(ov2)) = (n2, ov2_opt) {
            ov_map.insert(id2, ov2);
        }
    }

    let conq_lower = req.conqueror.trim().to_ascii_lowercase();
    let conq_obj = if !conq_lower.is_empty() {
        meta.conquerors_for(req.jewel_type)
            .iter()
            .find(|c| c.key == conq_lower)
    } else {
        None
    };

    let mut counts: BTreeMap<String, u32> = BTreeMap::new();
    let mut rows = Vec::with_capacity(sock.notables.len());

    for &nid in &sock.notables {
        let (legion_id, is_override) = if let Some(&ov) = ov_map.get(&nid) {
            (ov.to_string(), true)
        } else if let Some(rolled) = roll_notable_id(nid, brk, pool) {
            (rolled.to_string(), false)
        } else {
            continue;
        };

        *counts.entry(legion_id.clone()).or_insert(0) += 1;

        let pdef = meta.passives.get(&legion_id);
        let legion_name = pdef
            .map(|p| {
                let n = p.name.pick(req.lang);
                if n.is_empty() { legion_id.as_str() } else { n }
            })
            .unwrap_or(legion_id.as_str())
            .to_string();
        let legion_stats = pdef
            .map(|p| p.stats.pick(req.lang).to_vec())
            .unwrap_or_default();

        let (orig_name, orig_stats) = orig_nodes
            .and_then(|m| m.get(&nid))
            .map(|o| {
                (
                    if o.name.is_empty() {
                        format!("#{nid}")
                    } else {
                        o.name.clone()
                    },
                    o.stats.clone(),
                )
            })
            .unwrap_or_else(|| (format!("#{nid}"), Vec::new()));

        rows.push(InspectNotableRow {
            node_id: nid,
            orig_name,
            orig_stats,
            legion_id,
            legion_name,
            legion_stats,
            is_override,
        });
    }

    let mut keystone_rows = Vec::new();
    if let Some(conq) = conq_obj {
        let ks_def = meta.passives.get(&conq.keystone_id);
        let ks_name = ks_def
            .map(|p| {
                let n = p.name.pick(req.lang);
                if n.is_empty() {
                    conq.keystone_id.as_str()
                } else {
                    n
                }
            })
            .unwrap_or(conq.keystone_id.as_str())
            .to_string();
        let ks_stats = ks_def
            .map(|p| p.stats.pick(req.lang).to_vec())
            .unwrap_or_default();

        for &kid in &sock.keystones {
            let (orig_name, orig_stats) = orig_nodes
                .and_then(|m| m.get(&kid))
                .map(|o| {
                    (
                        if o.name.is_empty() {
                            format!("#{kid}")
                        } else {
                            o.name.clone()
                        },
                        o.stats.clone(),
                    )
                })
                .unwrap_or_else(|| (format!("#{kid}"), Vec::new()));

            keystone_rows.push(InspectKeystoneRow {
                node_id: kid,
                orig_name,
                orig_stats,
                legion_id: conq.keystone_id.clone(),
                legion_name: ks_name.clone(),
                legion_stats: ks_stats.clone(),
            });
        }
    }

    Ok(InspectResult {
        jewel_type: req.jewel_type,
        seed: req.seed,
        socket_id: req.socket_id,
        slot: sock.slot,
        break_u16: brk,
        conqueror: conq_obj.map(|c| c.key.clone()).unwrap_or_default(),
        max_base_tribute: sock.max_base_tribute,
        counts,
        notables: rows,
        keystones: keystone_rows,
    })
}
