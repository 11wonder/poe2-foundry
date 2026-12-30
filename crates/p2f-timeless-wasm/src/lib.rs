//! WASM bindings for the bit-exact PoE2 Timeless Jewel engine (`p2f-core::timeless`).

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use wasm_bindgen::prelude::*;

use p2f_core::timeless::{
    InspectRequest, SweepRequest, TimelessMeta, TradeBatch, TradeConfig, TradeUrlRequest,
    build_trade_batches, build_trade_url, inspect_seed, sweep_seeds,
};

fn to_js_err(msg: impl ToString) -> JsValue {
    JsValue::from_str(&msg.to_string())
}

/// Version check confirming the WASM module loaded.
#[wasm_bindgen]
pub fn p2f_timeless_wasm_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

/// Inspect a single Timeless Jewel seed using JSON-encoded `TimelessMeta` and `InspectRequest`.
#[wasm_bindgen]
pub fn inspect_seed_json(meta_json: &str, req_json: &str) -> Result<String, JsValue> {
    let meta: TimelessMeta =
        serde_json::from_str(meta_json).map_err(|e| to_js_err(format!("meta_json: {e}")))?;
    let req: InspectRequest =
        serde_json::from_str(req_json).map_err(|e| to_js_err(format!("req_json: {e}")))?;
    let res = inspect_seed(&meta, &req, None).map_err(to_js_err)?;
    serde_json::to_string(&res).map_err(to_js_err)
}

/// Sweep a range of Timeless Jewel seeds sequentially in a browser Web Worker.
#[wasm_bindgen]
pub fn sweep_seeds_json(meta_json: &str, req_json: &str) -> Result<String, JsValue> {
    let meta: TimelessMeta =
        serde_json::from_str(meta_json).map_err(|e| to_js_err(format!("meta_json: {e}")))?;
    let req: SweepRequest =
        serde_json::from_str(req_json).map_err(|e| to_js_err(format!("req_json: {e}")))?;
    let res = sweep_seeds(&meta, &req, None, None).map_err(to_js_err)?;
    serde_json::to_string(&res).map_err(to_js_err)
}

#[derive(Debug, Deserialize)]
struct TradeCfgWasmBundle {
    #[serde(flatten)]
    trade_cfg: TradeConfig,
    #[serde(default)]
    meta: Option<TimelessMeta>,
    #[serde(rename = "jewelTypes", default)]
    jewel_types: Option<Vec<p2f_core::timeless::JewelTypeMeta>>,
    #[serde(default)]
    conquerors: Option<BTreeMap<String, Vec<p2f_core::timeless::ConquerorMeta>>>,
}

#[derive(Debug, Deserialize)]
struct TradeUrlWasmRequest {
    #[serde(flatten)]
    req: TradeUrlRequest,
    #[serde(default)]
    meta: Option<TimelessMeta>,
}

#[derive(Debug, Serialize)]
struct TradeUrlWasmResponse {
    url: String,
    batches: Vec<TradeBatch>,
}

fn default_timeless_meta_for_trade() -> TimelessMeta {
    serde_json::from_str(
        r#"{
            "version": "1.0.1",
            "jewelTypes": [
                {"id": 6, "slug": "Heroic_Tragedy", "name": {"zh": "英雄的悲歌", "tw": "英雄的悲歌", "en": "Heroic Tragedy"}, "seedMin": 100, "seedMax": 8000, "radius": 1200},
                {"id": 7, "slug": "Undying_Hate", "name": {"zh": "不朽之恨", "tw": "不朽之恨", "en": "Undying Hate"}, "seedMin": 79, "seedMax": 30977, "radius": 1200}
            ],
            "conquerors": {
                "6": [
                    {"key": "vorana", "name": {"zh": "沃拉娜", "tw": "沃拉娜", "en": "Vorana"}, "keystoneId": "kalguur_keystone_1", "tradeId": "explicit.stat_3418580811|21"},
                    {"key": "medved", "name": {"zh": "梅德韦德", "tw": "梅德韋德", "en": "Medved"}, "keystoneId": "kalguur_keystone_2", "tradeId": "explicit.stat_3418580811|22"},
                    {"key": "olroth", "name": {"zh": "奥尔罗斯", "tw": "奧爾羅斯", "en": "Olroth"}, "keystoneId": "kalguur_keystone_3", "tradeId": "explicit.stat_3418580811|23"}
                ],
                "7": [
                    {"key": "amanamu", "name": {"zh": "阿曼娜姆", "tw": "阿曼娜姆", "en": "Amanamu"}, "keystoneId": "abyss_keystone_1", "tradeId": "explicit.stat_3418580811|24"},
                    {"key": "kulemak", "name": {"zh": "库勒马克", "tw": "庫勒馬克", "en": "Kulemak"}, "keystoneId": "abyss_keystone_2", "tradeId": "explicit.stat_3418580811|25"},
                    {"key": "kurgal", "name": {"zh": "库尔加", "tw": "庫爾加", "en": "Kurgal"}, "keystoneId": "abyss_keystone_3", "tradeId": "explicit.stat_3418580811|26"},
                    {"key": "tecrod", "name": {"zh": "特克罗德", "tw": "特克羅德", "en": "Tecrod"}, "keystoneId": "abyss_keystone_4", "tradeId": "explicit.stat_3418580811|27"},
                    {"key": "ulaman", "name": {"zh": "乌拉曼", "tw": "烏拉曼", "en": "Ulaman"}, "keystoneId": "abyss_keystone_5", "tradeId": "explicit.stat_3418580811|28"}
                ]
            }
        }"#,
    )
    .expect("embedded trade meta json is valid")
}

/// Build single and batched official PoE2 Trade 2 URLs (CN query mode & INTL/TW gzip+base64).
///
/// `trade_cfg_json` accepts a `TradeConfig` JSON (optionally carrying `meta` or `jewelTypes`+`conquerors`),
/// and `req_json` accepts a `TradeUrlRequest` JSON (optionally carrying `meta`).
#[wasm_bindgen]
pub fn build_trade_url_json(trade_cfg_json: &str, req_json: &str) -> Result<String, JsValue> {
    let cfg_bundle: TradeCfgWasmBundle = serde_json::from_str(trade_cfg_json)
        .map_err(|e| to_js_err(format!("trade_cfg_json: {e}")))?;
    let req_wrap: TradeUrlWasmRequest =
        serde_json::from_str(req_json).map_err(|e| to_js_err(format!("req_json: {e}")))?;

    let meta = if let Some(m) = req_wrap.meta {
        m
    } else if let Some(m) = cfg_bundle.meta {
        m
    } else {
        let mut fallback = default_timeless_meta_for_trade();
        if let Some(jts) = cfg_bundle.jewel_types {
            fallback.jewel_types = jts;
        }
        if let Some(conqs) = cfg_bundle.conquerors {
            fallback.conquerors = conqs;
        }
        fallback
    };

    let url = build_trade_url(&meta, &cfg_bundle.trade_cfg, &req_wrap.req).map_err(to_js_err)?;
    let batches =
        build_trade_batches(&meta, &cfg_bundle.trade_cfg, &req_wrap.req).map_err(to_js_err)?;
    let resp = TradeUrlWasmResponse { url, batches };
    serde_json::to_string(&resp).map_err(to_js_err)
}
