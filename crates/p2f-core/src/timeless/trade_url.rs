//! Pure official PoE2 Trade 2 URL generator (CN query mode & INTL/TW gzip+base64 mode).

use std::collections::{BTreeMap, BTreeSet};
use std::io::Write;

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE;
use flate2::Compression;
use flate2::write::GzEncoder;
use serde::{Deserialize, Serialize};

use crate::{CoreError, Result};

use super::inspect::{LocalizedText, TimelessMeta};

/// Per-server Trade 2 configuration loaded from `core.sqlite::trade_config`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TradeServerConfig {
    pub key: String,
    #[serde(default)]
    pub label: LocalizedText,
    pub host: String,
    #[serde(rename = "defaultLeague")]
    pub default_league: String,
    #[serde(default)]
    pub leagues: Vec<String>,
    #[serde(rename = "jewelNames", default)]
    pub jewel_names: BTreeMap<String, String>,
    #[serde(rename = "urlMode")]
    pub url_mode: String,
}

/// Complete Trade 2 configuration across `cn`, `intl`, and `tw` realms.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TradeConfig {
    #[serde(rename = "defaultLeague", default)]
    pub default_league: String,
    #[serde(default)]
    pub leagues: Vec<String>,
    pub servers: BTreeMap<String, TradeServerConfig>,
}

/// Request payload for `build_trade_url` / `build_trade_batches`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TradeUrlRequest {
    #[serde(alias = "jewelType")]
    pub jewel_type: u32,
    pub seeds: Vec<u32>,
    #[serde(default)]
    pub conqueror: String,
    #[serde(default)]
    pub league: String,
    #[serde(alias = "buyoutOnly", default = "default_true")]
    pub buyout_only: bool,
    #[serde(default = "default_server")]
    pub server: String,
    #[serde(alias = "batchSize", default = "default_batch_size")]
    pub batch_size: usize,
}

fn default_true() -> bool {
    true
}

fn default_server() -> String {
    "intl".to_string()
}

fn default_batch_size() -> usize {
    4
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct TradeBatch {
    pub index: usize,
    pub seeds: Vec<u32>,
    pub url: String,
}

/// Normalize server alias to `"cn"`, `"tw"`, or `"intl"`.
pub fn norm_trade_server(server: &str) -> &'static str {
    match server.trim().to_ascii_lowercase().as_str() {
        "cn" | "zh" | "qq" | "tencent" | "wegame" => "cn",
        "tw" | "zh-tw" | "hk" => "tw",
        _ => "intl",
    }
}

/// RFC 3986 percent-encoding matching Python `urllib.parse.quote(s, safe='')`.
pub fn percent_encode_strict(input: &str) -> String {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    let mut out = String::with_capacity(input.len() * 3);
    for &b in input.as_bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push('%');
            out.push(HEX[(b >> 4) as usize] as char);
            out.push(HEX[(b & 0x0F) as usize] as char);
        }
    }
    out
}

#[derive(Serialize)]
struct TradeFilterValue {
    min: u32,
    max: u32,
}

#[derive(Serialize)]
struct TradeFilter {
    id: String,
    value: TradeFilterValue,
}

#[derive(Serialize)]
struct TradeCountValue {
    min: u32,
}

#[derive(Serialize)]
struct TradeStatGroup {
    #[serde(rename = "type")]
    stat_type: &'static str,
    value: TradeCountValue,
    filters: Vec<TradeFilter>,
}

#[derive(Serialize)]
struct TradeStatus {
    option: &'static str,
}

#[derive(Serialize)]
struct TradeQuery {
    name: String,
    stats: Vec<TradeStatGroup>,
    #[serde(rename = "type", skip_serializing_if = "Option::is_none")]
    item_type: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    status: Option<TradeStatus>,
}

#[derive(Serialize)]
struct TradeSort {
    price: &'static str,
}

#[derive(Serialize)]
struct TradeCnPayload {
    query: TradeQuery,
    sort: TradeSort,
}

/// Build a single official PoE2 Trade 2 URL (max 4 seeds per URL, sorted & deduplicated).
pub fn build_trade_url(
    meta: &TimelessMeta,
    trade_cfg: &TradeConfig,
    req: &TradeUrlRequest,
) -> Result<String> {
    let jinfo = meta
        .jewel_type(req.jewel_type)
        .ok_or_else(|| CoreError::InvalidInput(format!("Unsupported jewel type: {}", req.jewel_type)))?;

    let srv_key = norm_trade_server(&req.server);
    let srv = trade_cfg
        .servers
        .get(srv_key)
        .ok_or_else(|| CoreError::NotFound(format!("Missing trade server config: {srv_key}")))?;

    let conq_list = meta.conquerors_for(req.jewel_type);
    let cl = req.conqueror.trim().to_ascii_lowercase();
    let chosen: Vec<_> = if !cl.is_empty() {
        let filtered: Vec<_> = conq_list.iter().filter(|c| c.key == cl).collect();
        if filtered.is_empty() {
            conq_list.iter().collect()
        } else {
            filtered
        }
    } else {
        conq_list.iter().collect()
    };

    let clean_seeds: BTreeSet<u32> = req
        .seeds
        .iter()
        .copied()
        .filter(|&s| s >= jinfo.seed_min && s <= jinfo.seed_max)
        .collect();
    if clean_seeds.is_empty() {
        return Err(CoreError::InvalidInput("No valid seeds provided".to_string()));
    }

    let mut filters = Vec::new();
    for seed_val in clean_seeds.into_iter().take(4) {
        for c in &chosen {
            filters.push(TradeFilter {
                id: c.trade_id.clone(),
                value: TradeFilterValue {
                    min: seed_val,
                    max: seed_val,
                },
            });
        }
    }

    let jtype_key = req.jewel_type.to_string();
    let jewel_name = srv
        .jewel_names
        .get(&jtype_key)
        .cloned()
        .unwrap_or_else(|| jinfo.name.en.clone());

    let item_type = if srv_key == "intl" {
        Some("Timeless Jewel")
    } else {
        None
    };
    let status = if req.buyout_only {
        Some(TradeStatus { option: "securable" })
    } else if srv_key == "cn" {
        Some(TradeStatus { option: "online" })
    } else {
        None
    };

    let query = TradeQuery {
        name: jewel_name,
        stats: vec![TradeStatGroup {
            stat_type: "count",
            value: TradeCountValue { min: 1 },
            filters,
        }],
        item_type,
        status,
    };

    let chosen_league = {
        let trimmed = req.league.trim();
        if trimmed.is_empty() {
            srv.default_league.as_str()
        } else {
            trimmed
        }
    };
    let safe_league = percent_encode_strict(chosen_league);
    let host = srv.host.trim_end_matches('/');

    if srv.url_mode == "query" {
        let payload = TradeCnPayload {
            query,
            sort: TradeSort { price: "asc" },
        };
        let full_json =
            serde_json::to_string(&payload).map_err(|e| CoreError::Codec(e.to_string()))?;
        return Ok(format!(
            "{host}/trade2/search/poe2/{safe_league}?q={}",
            percent_encode_strict(&full_json)
        ));
    }

    let raw = serde_json::to_vec(&query).map_err(|e| CoreError::Codec(e.to_string()))?;
    let mut encoder = GzEncoder::new(Vec::new(), Compression::best());
    encoder
        .write_all(&raw)
        .map_err(|e| CoreError::Codec(e.to_string()))?;
    let compressed = encoder
        .finish()
        .map_err(|e| CoreError::Codec(e.to_string()))?;
    let encoded = URL_SAFE.encode(compressed);
    Ok(format!("{host}/trade2/search/poe2/{safe_league}/{encoded}"))
}

/// Split an ordered list of seeds into Trade 2 search URL batches (up to 4 seeds each).
pub fn build_trade_batches(
    meta: &TimelessMeta,
    trade_cfg: &TradeConfig,
    req: &TradeUrlRequest,
) -> Result<Vec<TradeBatch>> {
    let jinfo = meta
        .jewel_type(req.jewel_type)
        .ok_or_else(|| CoreError::InvalidInput(format!("Unsupported jewel type: {}", req.jewel_type)))?;

    let mut seen = BTreeSet::new();
    let mut ordered = Vec::new();
    for &s in &req.seeds {
        if s >= jinfo.seed_min && s <= jinfo.seed_max && seen.insert(s) {
            ordered.push(s);
        }
    }
    if ordered.is_empty() {
        return Ok(Vec::new());
    }

    let step = req.batch_size.clamp(1, 4);
    let mut batches = Vec::new();
    for chunk in ordered.chunks(step) {
        let sub_req = TradeUrlRequest {
            jewel_type: req.jewel_type,
            seeds: chunk.to_vec(),
            conqueror: req.conqueror.clone(),
            league: req.league.clone(),
            buyout_only: req.buyout_only,
            server: req.server.clone(),
            batch_size: step,
        };
        let url = build_trade_url(meta, trade_cfg, &sub_req)?;
        batches.push(TradeBatch {
            index: batches.len() + 1,
            seeds: chunk.to_vec(),
            url,
        });
    }
    Ok(batches)
}
