//! Core catalog, compute, passive tree, Timeless Jewel, build import, and PoB2 editor
//! Tauri IPC command handlers matching `apps/web/src/platform/tauriTransport.ts`.

use std::collections::HashMap;

use p2f_adapters::{fetch_pobbin, fetch_wegame};
use p2f_core::catalog::{
    get_skill_detail, get_slug_map, get_unique_detail, list_metadata, query_catalog,
    rank_skills_by_level, search_anoints, search_atlas_passives, search_bases, search_bosses,
    search_catalysts, search_constants, search_crafting, search_keywords, search_mechanism,
    search_mods, search_monster_mods, search_pob_gems, search_quest_rewards, search_skills,
    search_socketables, search_spectres, search_uniques, search_vaal_enchants, search_waystones,
    AnointQuery, AtlasQuery, BaseQuery, BossQuery, ConstantsQuery, CraftingQuery, GemRole,
    MechanismQuery, ModQuery, MonsterModQuery, MonsterStatsQuery, QuestRewardQuery,
    RankSkillsQuery, SkillQuery, SocketableQuery, SpectreQuery, UniqueQuery, VaalEnchantQuery,
    WaystoneQuery,
};
use p2f_core::diagnosis::{normalize_build, precheck_build};
use p2f_core::model::{CatalogKind, CheckSeverity, Lang, TreePlan};
use p2f_core::mods::{calc_mod_probability, decorate_build_record, ModProbabilityInput};
use p2f_core::ninja::parse_ninja_build;
use p2f_core::pob::codec::{decode_pob_code, encode_pob_xml};
use p2f_core::pob::editor::{execute_edit, preview_edit, EditOp};
use p2f_core::pob::fields::{fields, spares};
use p2f_core::pob::item_builder::{list_modifiers, search_items, spare_fits};
use p2f_core::pob::item_values::project_item_with_pack;
use p2f_core::pob::parser::{parse_pob_item_text, parse_pob_xml_detailed};
use p2f_core::pob::tree_write::apply_tree_with_pack;
use p2f_core::pob::xml_dom::XmlDocument;
use p2f_core::timeless::{
    build_trade_batches, build_trade_url, get_ui_payload, inspect_seed, load_orig_nodes,
    load_timeless_meta, load_trade_config, sweep_seeds, InspectRequest, SweepRequest,
    TradeUrlRequest,
};
use p2f_core::tree::{
    apply_planner_edit_with_graph, get_passive_atlas, get_passive_graph, load_passive_graph,
    PlannerEditCmd,
};
use serde_json::{json, Value};
use tauri::State;

use crate::state::DesktopState;

fn parse_lang(raw: Option<&str>) -> Lang {
    raw.and_then(|s| s.parse::<Lang>().ok()).unwrap_or(Lang::Zh)
}

fn parse_lang_from_body(body: &Value) -> Lang {
    body.get("lang")
        .and_then(Value::as_str)
        .and_then(|s| s.parse::<Lang>().ok())
        .unwrap_or(Lang::Zh)
}

fn parse_catalog_kind(raw: &str) -> Option<CatalogKind> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "mods" | "mod" => Some(CatalogKind::Mods),
        "uniques" | "unique" => Some(CatalogKind::Uniques),
        "bases" | "base" => Some(CatalogKind::Bases),
        "skills" | "skill" => Some(CatalogKind::Skills),
        "vaal_enchants" | "vaal" => Some(CatalogKind::VaalEnchants),
        "monster_mods" => Some(CatalogKind::MonsterMods),
        "anoints" | "anoint" => Some(CatalogKind::Anoints),
        "ascendancies" | "ascendancy" => Some(CatalogKind::Ascendancies),
        "bosses" | "boss" => Some(CatalogKind::Bosses),
        "crafting" => Some(CatalogKind::Crafting),
        "constants" | "game_constants" => Some(CatalogKind::Constants),
        "keywords" | "keyword" => Some(CatalogKind::Keywords),
        "socketables" | "socketable" => Some(CatalogKind::Socketables),
        "atlas_tree" | "atlas" => Some(CatalogKind::AtlasTree),
        "monster_stats" => Some(CatalogKind::MonsterStats),
        "spectres" | "spectre" => Some(CatalogKind::Spectres),
        "catalysts" | "catalyst" => Some(CatalogKind::Catalysts),
        "quest_rewards" => Some(CatalogKind::QuestRewards),
        "waystones" | "waystone" => Some(CatalogKind::Waystones),
        _ => None,
    }
}

fn extract_raw_pob_string(body: &Value) -> Option<&str> {
    body.get("code")
        .or_else(|| body.get("pobCode"))
        .or_else(|| body.get("pob_code"))
        .or_else(|| body.get("pobXml"))
        .or_else(|| body.get("pob_xml"))
        .or_else(|| body.get("xml"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

fn looks_like_xml(input: &str) -> bool {
    let t = input.trim_start_matches('\u{feff}').trim_start();
    t.starts_with('<') && (t.contains("<PathOfBuilding") || t.starts_with("<?xml"))
}

fn resolve_code_and_xml(raw: &str) -> Result<(String, String), String> {
    if looks_like_xml(raw) {
        let code = encode_pob_xml(raw).map_err(|e| e.to_string())?;
        Ok((code, raw.to_string()))
    } else {
        let compact: String = raw.chars().filter(|c| !c.is_whitespace()).collect();
        let xml = decode_pob_code(&compact).map_err(|e| e.to_string())?;
        Ok((compact, xml))
    }
}

fn summarize_checks(checks: &[p2f_core::model::CheckResult]) -> Value {
    let mut ok = 0usize;
    let mut info = 0usize;
    let mut warn = 0usize;
    let mut error = 0usize;
    for c in checks {
        match c.severity {
            CheckSeverity::Ok => ok += 1,
            CheckSeverity::Info => info += 1,
            CheckSeverity::Warn => warn += 1,
            CheckSeverity::Error => error += 1,
        }
    }
    json!({
        "total": checks.len(),
        "ok": ok,
        "info": info,
        "warn": warn,
        "error": error,
    })
}

fn load_user_tags(state: &DesktopState) -> HashMap<String, Vec<String>> {
    state
        .lock_store()
        .ok()
        .and_then(|s| s.get_unique_tags().ok())
        .map(|m| m.into_iter().collect())
        .unwrap_or_default()
}

fn now_millis() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[tauri::command]
pub fn p2f_get_config(state: State<'_, DesktopState>, lang: Option<String>) -> Result<Value, String> {
    let lang = parse_lang(lang.as_deref());
    let pack = state.require_pack()?;
    let tags = load_user_tags(&state);
    let metadata = list_metadata(&pack, lang, &tags).map_err(|e| e.to_string())?;
    let available_langs: Vec<&str> = [Lang::Zh, Lang::En, Lang::Tw]
        .into_iter()
        .filter(|l| pack.has_lang(*l))
        .map(Lang::as_str)
        .collect();
    Ok(json!({
        "version": env!("CARGO_PKG_VERSION"),
        "data_version": pack.data_version(),
        "schema_version": pack.schema_version(),
        "lang": lang.as_str(),
        "available_langs": available_langs,
        "auth_required": false,
        "desktop": true,
        "portable_mode": state.portable_mode,
        "secrets_backend": state.secrets_backend,
        "data_dir": state.data_dir.path.to_string_lossy(),
        "pack_assets_enabled": state.media_root().is_some(),
        "pack_assets_prefix": "p2f-pack://localhost/",
        "metadata": metadata,
    }))
}

#[tauri::command]
pub fn p2f_get_stats(state: State<'_, DesktopState>, lang: Option<String>) -> Result<Value, String> {
    let lang = parse_lang(lang.as_deref());
    let pack = state.require_pack()?;
    let tags = load_user_tags(&state);
    let meta = list_metadata(&pack, lang, &tags).map_err(|e| e.to_string())?;
    Ok(json!({
        "total_records": meta.get("total_records").or_else(|| meta.get("total_mods")).and_then(Value::as_u64).unwrap_or(0),
        "category_count": meta.get("category_count").and_then(Value::as_u64).unwrap_or(0),
        "base_count": meta.get("base_count").and_then(Value::as_u64).unwrap_or(0),
        "base_categories": meta.get("base_categories").cloned().unwrap_or_else(|| json!([])),
        "vaal_enchant_count": meta.get("vaal_enchant_count").and_then(Value::as_u64).unwrap_or(0),
        "crafting_count": meta.get("crafting_count").and_then(Value::as_u64).unwrap_or(0),
        "unique_count": meta.get("unique_count").and_then(Value::as_u64).unwrap_or(0),
        "skill_count": meta.get("skill_count").and_then(Value::as_u64).unwrap_or(0),
        "passive_count": meta.get("passive_count").and_then(Value::as_u64).unwrap_or(0),
        "data_version": pack.data_version(),
    }))
}

#[tauri::command]
pub fn p2f_get_slug_map(state: State<'_, DesktopState>) -> Result<Value, String> {
    let pack = state.require_pack()?;
    let kinds = ["unique", "skill", "base", "passive", "ascendancy"];
    let mut out = serde_json::Map::new();
    for k in kinds {
        let entry = get_slug_map(&pack, k, None).map_err(|e| e.to_string())?;
        out.insert(k.to_string(), entry);
    }
    Ok(Value::Object(out))
}

#[tauri::command]
pub fn p2f_get_hover_keywords(
    state: State<'_, DesktopState>,
    lang: Option<String>,
) -> Result<Value, String> {
    let lang = parse_lang(lang.as_deref());
    let pack = state.require_pack()?;
    search_keywords(&pack, lang, "", 500).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn p2f_get_catalog(
    state: State<'_, DesktopState>,
    kind: String,
    lang: Option<String>,
) -> Result<Value, String> {
    let lang = parse_lang(lang.as_deref());
    let pack = state.require_pack()?;
    let normalized = kind.trim().to_ascii_lowercase();

    if normalized == "emotions" || normalized == "emotion" {
        let items: Vec<Value> = pack
            .with_conn(Some(lang), |conn| {
                let mut stmt = conn.prepare_cached(
                    "SELECT payload_json FROM lang.i18n_records WHERE entity_type = 'emotion' ORDER BY rowid",
                )?;
                let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
                let mut out = Vec::new();
                for row in rows {
                    let raw = row?;
                    let parsed: Value = serde_json::from_str(&raw)
                        .map_err(|e| p2f_core::CoreError::DataPack(e.to_string()))?;
                    out.push(parsed);
                }
                Ok(out)
            })
            .map_err(|e| e.to_string())?;
        return Ok(Value::Array(items));
    }

    let ck = parse_catalog_kind(&normalized)
        .ok_or_else(|| format!("unknown catalog kind: {kind}"))?;
    let tags = load_user_tags(&state);
    let result = query_catalog(&pack, ck, lang, &json!({}), &tags).map_err(|e| e.to_string())?;
    if let Some(items) = result.get("items").cloned() {
        Ok(items)
    } else {
        Ok(result)
    }
}

#[tauri::command]
pub fn p2f_search_catalog(
    state: State<'_, DesktopState>,
    kind: String,
    lang: Option<String>,
    query: Value,
) -> Result<Value, String> {
    let lang = parse_lang(lang.as_deref());
    let pack = state.require_pack()?;
    let ck = parse_catalog_kind(&kind).ok_or_else(|| format!("unknown search kind: {kind}"))?;

    let mut user_tags = load_user_tags(&state);
    if let Some(overrides) = query
        .get("user_tags")
        .or_else(|| query.get("userTags"))
        .and_then(|v| serde_json::from_value::<HashMap<String, Vec<String>>>(v.clone()).ok())
    {
        user_tags.extend(overrides);
    }

    match ck {
        CatalogKind::Mods => {
            let mut mq: ModQuery =
                serde_json::from_value(query.clone()).map_err(|e| format!("invalid mod query: {e}"))?;
            if mq.keywords.is_empty() {
                if let Some(s) = query.get("q").or_else(|| query.get("query")).and_then(Value::as_str) {
                    mq.keywords = s.split_whitespace().map(str::to_string).collect();
                }
            }
            search_mods(&pack, lang, &mq).map_err(|e| e.to_string())
        }
        CatalogKind::Uniques => {
            let mut uq: UniqueQuery = serde_json::from_value(query.clone())
                .map_err(|e| format!("invalid unique query: {e}"))?;
            if uq.keywords.is_empty() {
                if let Some(s) = query.get("q").or_else(|| query.get("query")).and_then(Value::as_str) {
                    uq.keywords = s.split_whitespace().map(str::to_string).collect();
                }
            }
            search_uniques(&pack, lang, &uq, &user_tags).map_err(|e| e.to_string())
        }
        CatalogKind::Bases => {
            let mut bq: BaseQuery = serde_json::from_value(query.clone())
                .map_err(|e| format!("invalid base query: {e}"))?;
            if bq.keywords.is_empty() {
                if let Some(s) = query.get("q").or_else(|| query.get("query")).and_then(Value::as_str) {
                    bq.keywords = s.split_whitespace().map(str::to_string).collect();
                }
            }
            search_bases(&pack, lang, &bq).map_err(|e| e.to_string())
        }
        CatalogKind::Skills => {
            let mut sq: SkillQuery = serde_json::from_value(query.clone())
                .map_err(|e| format!("invalid skill query: {e}"))?;
            if sq.keywords.is_empty() {
                if let Some(s) = query.get("q").or_else(|| query.get("query")).and_then(Value::as_str) {
                    sq.keywords = s.split_whitespace().map(str::to_string).collect();
                }
            }
            search_skills(&pack, lang, &sq).map_err(|e| e.to_string())
        }
        CatalogKind::VaalEnchants => {
            let vq: VaalEnchantQuery =
                serde_json::from_value(query).map_err(|e| format!("invalid vaal query: {e}"))?;
            search_vaal_enchants(&pack, lang, &vq).map_err(|e| e.to_string())
        }
        CatalogKind::MonsterMods => {
            let mq: MonsterModQuery = serde_json::from_value(query)
                .map_err(|e| format!("invalid monster_mod query: {e}"))?;
            search_monster_mods(&pack, lang, &mq).map_err(|e| e.to_string())
        }
        CatalogKind::Anoints => {
            let aq: AnointQuery =
                serde_json::from_value(query).map_err(|e| format!("invalid anoint query: {e}"))?;
            search_anoints(&pack, lang, &aq).map_err(|e| e.to_string())
        }
        CatalogKind::Bosses => {
            let bq: BossQuery =
                serde_json::from_value(query).map_err(|e| format!("invalid boss query: {e}"))?;
            search_bosses(&pack, lang, &bq).map_err(|e| e.to_string())
        }
        CatalogKind::Crafting => {
            let cq: CraftingQuery = serde_json::from_value(query)
                .map_err(|e| format!("invalid crafting query: {e}"))?;
            search_crafting(&pack, lang, &cq).map_err(|e| e.to_string())
        }
        CatalogKind::Constants => {
            let cq: ConstantsQuery = serde_json::from_value(query)
                .map_err(|e| format!("invalid constants query: {e}"))?;
            search_constants(&pack, lang, &cq).map_err(|e| e.to_string())
        }
        CatalogKind::Keywords => {
            let q = query
                .get("query")
                .or_else(|| query.get("q"))
                .and_then(Value::as_str)
                .unwrap_or("");
            let limit = query.get("limit").and_then(Value::as_u64).unwrap_or(30) as usize;
            search_keywords(&pack, lang, q, limit).map_err(|e| e.to_string())
        }
        CatalogKind::Socketables => {
            let sq: SocketableQuery = serde_json::from_value(query)
                .map_err(|e| format!("invalid socketable query: {e}"))?;
            search_socketables(&pack, lang, &sq).map_err(|e| e.to_string())
        }
        CatalogKind::AtlasTree => {
            let aq: AtlasQuery =
                serde_json::from_value(query).map_err(|e| format!("invalid atlas query: {e}"))?;
            search_atlas_passives(&pack, lang, &aq).map_err(|e| e.to_string())
        }
        CatalogKind::MonsterStats => {
            let mq: MonsterStatsQuery = serde_json::from_value(query)
                .map_err(|e| format!("invalid monster_stats query: {e}"))?;
            p2f_core::catalog::get_monster_stats(&pack, lang, &mq).map_err(|e| e.to_string())
        }
        CatalogKind::Spectres => {
            let sq: SpectreQuery =
                serde_json::from_value(query).map_err(|e| format!("invalid spectre query: {e}"))?;
            search_spectres(&pack, lang, &sq).map_err(|e| e.to_string())
        }
        CatalogKind::Catalysts => {
            let kws: Vec<String> = query
                .get("keywords")
                .and_then(|v| serde_json::from_value(v.clone()).ok())
                .unwrap_or_default();
            let limit = query.get("limit").and_then(Value::as_u64).unwrap_or(40) as usize;
            search_catalysts(&pack, lang, &kws, limit).map_err(|e| e.to_string())
        }
        CatalogKind::QuestRewards => {
            let qq: QuestRewardQuery = serde_json::from_value(query)
                .map_err(|e| format!("invalid quest_rewards query: {e}"))?;
            search_quest_rewards(&pack, lang, &qq).map_err(|e| e.to_string())
        }
        CatalogKind::Waystones => {
            let wq: WaystoneQuery = serde_json::from_value(query)
                .map_err(|e| format!("invalid waystones query: {e}"))?;
            search_waystones(&pack, lang, &wq).map_err(|e| e.to_string())
        }
        CatalogKind::Ascendancies => {
            query_catalog(&pack, ck, lang, &query, &user_tags).map_err(|e| e.to_string())
        }
    }
}

#[tauri::command]
pub fn p2f_get_unique_detail(
    state: State<'_, DesktopState>,
    slug: String,
    lang: Option<String>,
) -> Result<Value, String> {
    let lang = parse_lang(lang.as_deref());
    let pack = state.require_pack()?;
    let tags = load_user_tags(&state);
    get_unique_detail(&pack, lang, &slug, &tags)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("unique not found: {slug}"))
}

#[tauri::command]
pub fn p2f_get_skill_detail(
    state: State<'_, DesktopState>,
    slug: String,
    lang: Option<String>,
) -> Result<Value, String> {
    let lang = parse_lang(lang.as_deref());
    let pack = state.require_pack()?;
    get_skill_detail(&pack, lang, &slug)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("skill not found: {slug}"))
}

#[tauri::command]
pub fn p2f_calc_mod_probability(
    state: State<'_, DesktopState>,
    payload: Value,
) -> Result<Value, String> {
    let lang = parse_lang_from_body(&payload);
    let pack = state.require_pack()?;
    let input: ModProbabilityInput = serde_json::from_value(payload)
        .map_err(|e| format!("invalid mod probability input: {e}"))?;
    let res = calc_mod_probability(&pack, lang, &input).map_err(|e| e.to_string())?;
    serde_json::to_value(res).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn p2f_search_mechanism(
    state: State<'_, DesktopState>,
    payload: Value,
) -> Result<Value, String> {
    let lang = parse_lang_from_body(&payload);
    let pack = state.require_pack()?;
    let mut tags = load_user_tags(&state);
    if let Some(overrides) = payload
        .get("user_tags")
        .or_else(|| payload.get("userTags"))
        .and_then(|v| serde_json::from_value::<HashMap<String, Vec<String>>>(v.clone()).ok())
    {
        tags.extend(overrides);
    }
    let mq: MechanismQuery =
        serde_json::from_value(payload).map_err(|e| format!("invalid mechanism query: {e}"))?;
    search_mechanism(&pack, lang, &mq, &tags).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn p2f_rank_skills(state: State<'_, DesktopState>, payload: Value) -> Result<Value, String> {
    let lang = parse_lang_from_body(&payload);
    let pack = state.require_pack()?;
    let rq: RankSkillsQuery =
        serde_json::from_value(payload).map_err(|e| format!("invalid rank skills query: {e}"))?;
    rank_skills_by_level(&pack, lang, &rq).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn p2f_shortest_passive_path(
    state: State<'_, DesktopState>,
    payload: Value,
) -> Result<Value, String> {
    let lang = parse_lang_from_body(&payload);
    let pack = state.require_pack()?;
    let start = payload
        .get("start")
        .or_else(|| payload.get("class_name"))
        .or_else(|| payload.get("className"))
        .or_else(|| payload.get("class"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "missing 'start' class or node id".to_string())?;
    let targets: Vec<String> = payload
        .get("targets")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|v| match v {
                    Value::String(s) => Some(s.trim().to_string()),
                    Value::Number(n) => Some(n.to_string()),
                    _ => None,
                })
                .filter(|s| !s.is_empty())
                .collect()
        })
        .unwrap_or_default();
    if targets.is_empty() {
        return Err("missing non-empty 'targets' array".to_string());
    }
    let graph = load_passive_graph(&pack, lang).map_err(|e| e.to_string())?;
    let refs: Vec<&str> = targets.iter().map(String::as_str).collect();
    let res = graph.shortest_passive_path(start, &refs);
    serde_json::to_value(res).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn p2f_get_passive_graph(
    state: State<'_, DesktopState>,
    lang: Option<String>,
) -> Result<Value, String> {
    let lang = parse_lang(lang.as_deref());
    let pack = state.require_pack()?;
    tokio::task::spawn_blocking(move || get_passive_graph(&pack, lang).map_err(|e| e.to_string()))
        .await
        .map_err(|e| format!("passive graph task failed: {e}"))?
}

#[tauri::command]
pub fn p2f_get_passive_atlas(
    state: State<'_, DesktopState>,
    lang: Option<String>,
) -> Result<Value, String> {
    let lang = parse_lang(lang.as_deref());
    let pack = state.require_pack()?;
    get_passive_atlas(&pack, lang).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn p2f_preview_planner_edit(
    state: State<'_, DesktopState>,
    payload: Value,
) -> Result<Value, String> {
    let lang = parse_lang_from_body(&payload);
    let pack = state.require_pack()?;
    let tree_val = payload
        .get("currentTree")
        .or_else(|| payload.get("current_tree"))
        .or_else(|| payload.get("tree"))
        .ok_or_else(|| "missing 'currentTree' / 'tree'".to_string())?;
    let mut current: TreePlan =
        serde_json::from_value(tree_val.clone()).map_err(|e| format!("invalid TreePlan: {e}"))?;

    let cmds: Vec<PlannerEditCmd> = if let Some(ops) = payload.get("ops").and_then(Value::as_array)
    {
        let mut parsed = Vec::with_capacity(ops.len());
        for op in ops {
            parsed.push(
                serde_json::from_value(op.clone())
                    .map_err(|e| format!("invalid planner op: {e}"))?,
            );
        }
        parsed
    } else if let Some(op) = payload.get("op") {
        vec![serde_json::from_value(op.clone()).map_err(|e| format!("invalid planner op: {e}"))?]
    } else {
        vec![serde_json::from_value(payload.clone())
            .map_err(|e| format!("invalid planner command: {e}"))?]
    };

    let graph = load_passive_graph(&pack, lang).map_err(|e| e.to_string())?;
    let mut last_outcome = None;
    let mut all_warnings = Vec::new();
    for cmd in &cmds {
        let outcome = apply_planner_edit_with_graph(&current, cmd, &graph, lang);
        all_warnings.extend(outcome.warnings.iter().cloned());
        if outcome.ok {
            current = outcome.updated_tree.clone();
        }
        last_outcome = Some(outcome);
    }

    let Some(outcome) = last_outcome else {
        return Ok(json!({
            "ok": true,
            "updatedTree": current,
            "updated_tree": current,
            "diff": {
                "added_count": 0,
                "removed_count": 0,
                "points_delta": 0,
                "warnings": [],
                "message": "no operations provided",
            }
        }));
    };

    Ok(json!({
        "ok": outcome.ok,
        "error": outcome.error,
        "updatedTree": outcome.updated_tree,
        "updated_tree": outcome.updated_tree,
        "diff": {
            "points_before": outcome.points_before,
            "points_after": outcome.points_after,
            "points_delta": outcome.points_delta,
            "asc_before": outcome.asc_before,
            "asc_after": outcome.asc_after,
            "added_count": outcome.added_count,
            "removed_count": outcome.removed_count,
            "added_notables_keystones": outcome.added_notables_keystones,
            "removed_notables_keystones": outcome.removed_notables_keystones,
            "warnings": all_warnings,
            "message": outcome.message,
        }
    }))
}

#[tauri::command]
pub fn p2f_get_timeless_meta(
    state: State<'_, DesktopState>,
    lang: Option<String>,
) -> Result<Value, String> {
    let lang = parse_lang(lang.as_deref());
    let pack = state.require_pack()?;
    get_ui_payload(&pack, lang).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn p2f_inspect_timeless(
    state: State<'_, DesktopState>,
    payload: Value,
) -> Result<Value, String> {
    let pack = state.require_pack()?;
    let req: InspectRequest = serde_json::from_value(payload)
        .map_err(|e| format!("invalid timeless inspect request: {e}"))?;
    let meta = load_timeless_meta(&pack).map_err(|e| e.to_string())?;
    let orig_nodes = load_orig_nodes(&pack, req.lang).map_err(|e| e.to_string())?;
    let res = inspect_seed(&meta, &req, Some(&orig_nodes)).map_err(|e| e.to_string())?;
    serde_json::to_value(res).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn p2f_sweep_timeless(
    state: State<'_, DesktopState>,
    payload: Value,
) -> Result<Value, String> {
    let pack = state.require_pack()?;
    let req: SweepRequest = serde_json::from_value(payload)
        .map_err(|e| format!("invalid timeless sweep request: {e}"))?;
    tokio::task::spawn_blocking(move || {
        let meta = load_timeless_meta(&pack).map_err(|e| e.to_string())?;
        let res = sweep_seeds(&meta, &req, None, None).map_err(|e| e.to_string())?;
        serde_json::to_value(res).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("timeless sweep task failed: {e}"))?
}

#[tauri::command]
pub fn p2f_build_timeless_trade_url(
    state: State<'_, DesktopState>,
    payload: Value,
) -> Result<Value, String> {
    let pack = state.require_pack()?;
    let req: TradeUrlRequest = serde_json::from_value(payload)
        .map_err(|e| format!("invalid timeless trade url request: {e}"))?;
    let meta = load_timeless_meta(&pack).map_err(|e| e.to_string())?;
    let trade_cfg = load_trade_config(&pack).map_err(|e| e.to_string())?;
    let url = build_trade_url(&meta, &trade_cfg, &req).map_err(|e| e.to_string())?;
    let batches = build_trade_batches(&meta, &trade_cfg, &req).map_err(|e| e.to_string())?;
    let urls: Vec<String> = batches.iter().map(|b| b.url.clone()).collect();
    Ok(json!({
        "url": url,
        "urls": urls,
        "batches": batches,
    }))
}

#[tauri::command]
pub async fn p2f_import_build(
    state: State<'_, DesktopState>,
    payload: Value,
) -> Result<Value, String> {
    let lang = parse_lang_from_body(&payload);
    let pack = state.require_pack()?;
    let input = payload
        .get("input")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "missing 'input'".to_string())?;

    let hint = payload
        .get("sourceHint")
        .or_else(|| payload.get("source_hint"))
        .and_then(Value::as_str)
        .unwrap_or("auto")
        .trim()
        .to_ascii_lowercase();

    let ssrf = state.adapter_ssrf_policy();
    let lower = input.to_ascii_lowercase();
    let detected = if hint != "auto" && !hint.is_empty() {
        hint.as_str()
    } else if lower.contains("pobb.in") {
        "pobbin"
    } else if lower.contains("wegame.com.cn") || lower.contains("share_code=") {
        "wegame"
    } else if input.trim_start().starts_with('{') {
        "ninja"
    } else if looks_like_xml(input) {
        "xml"
    } else {
        "pob"
    };

    let mut warnings: Vec<String> = Vec::new();
    let (source, pob_code, pob_xml, raw_snapshot, tree_plan) = match detected {
        "pobbin" => {
            let code = fetch_pobbin(input, Some(&state.fetch_cache), &ssrf)
                .await
                .map_err(|e| e.to_string())?;
            let (norm_code, xml) = resolve_code_and_xml(&code)?;
            let parsed = parse_pob_xml_detailed(&xml, "pobb.in", "pobbin")
                .map_err(|e| e.to_string())?;
            let tp = parsed.snapshot.tree_build.clone();
            let snap = serde_json::to_value(&parsed.snapshot).map_err(|e| e.to_string())?;
            ("pobbin", Some(norm_code), Some(xml), snap, tp)
        }
        "wegame" => {
            let fetched = fetch_wegame(input, Some(&state.fetch_cache), &ssrf)
                .await
                .map_err(|e| e.to_string())?;
            ("wegame", None, None, fetched.snapshot, None)
        }
        "ninja" => {
            let outcome = parse_ninja_build(input, &pack, lang).map_err(|e| e.to_string())?;
            for w in &outcome.import_warnings {
                warnings.push(format!("{w:?}"));
            }
            let tp = outcome.snapshot.tree_build.clone();
            let snap = serde_json::to_value(&outcome.snapshot).map_err(|e| e.to_string())?;
            ("ninja", None, None, snap, tp)
        }
        "xml" => {
            let (norm_code, xml) = resolve_code_and_xml(input)?;
            let parsed =
                parse_pob_xml_detailed(&xml, "PoB2 XML", "xml").map_err(|e| e.to_string())?;
            let tp = parsed.snapshot.tree_build.clone();
            let snap = serde_json::to_value(&parsed.snapshot).map_err(|e| e.to_string())?;
            ("xml", Some(norm_code), Some(xml), snap, tp)
        }
        "pob" => {
            let (norm_code, xml) = resolve_code_and_xml(input)?;
            let parsed =
                parse_pob_xml_detailed(&xml, "PoB2", "pob").map_err(|e| e.to_string())?;
            let tp = parsed.snapshot.tree_build.clone();
            let snap = serde_json::to_value(&parsed.snapshot).map_err(|e| e.to_string())?;
            ("pob", Some(norm_code), Some(xml), snap, tp)
        }
        other => return Err(format!("unsupported sourceHint: {other}")),
    };

    let normalized = normalize_build(&pack, &raw_snapshot, lang).map_err(|e| e.to_string())?;
    let checks = precheck_build(&normalized, lang);
    let summary = summarize_checks(&checks);
    let updated_at = now_millis();

    let name = normalized
        .get("character")
        .or_else(|| normalized.get("build_name"))
        .or_else(|| normalized.get("name"))
        .and_then(|v| v.as_str().or_else(|| v.get("name").and_then(Value::as_str)))
        .unwrap_or("Imported Build")
        .to_string();
    let class_name = normalized
        .get("class_name")
        .or_else(|| normalized.get("className"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let ascendancy_name = normalized
        .get("ascendancy_name")
        .or_else(|| normalized.get("ascendancyName"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let level = normalized
        .get("level")
        .and_then(Value::as_u64)
        .unwrap_or(1);

    let card = json!({
        "id": format!("build-{updated_at}"),
        "name": name,
        "className": class_name,
        "ascendancyName": ascendancy_name,
        "level": level,
        "source": source,
        "note": "",
        "updatedAt": updated_at,
        "hasPob": pob_code.is_some(),
        "revision": 1,
        "pobOriginal": pob_code,
        "pobCurrent": pob_code,
        "snapshot": normalized,
    });

    Ok(json!({
        "card": card,
        "source": source,
        "snapshot": normalized,
        "checks": checks,
        "summary": summary,
        "tree_plan": tree_plan,
        "pob_code": pob_code,
        "pob_xml": pob_xml,
        "warnings": warnings,
    }))
}

#[tauri::command]
pub fn p2f_parse_decorate_build(
    state: State<'_, DesktopState>,
    payload: Value,
) -> Result<Value, String> {
    let lang = parse_lang_from_body(&payload);
    let pack = state.require_pack()?;
    let (raw_snapshot, tree_plan, pob_code) = if let Some(raw) = extract_raw_pob_string(&payload) {
        let (code, xml) = resolve_code_and_xml(raw)?;
        let parsed = parse_pob_xml_detailed(&xml, "PoB2", "pob").map_err(|e| e.to_string())?;
        let tp = parsed.snapshot.tree_build.clone();
        let snap = serde_json::to_value(&parsed.snapshot).map_err(|e| e.to_string())?;
        (snap, tp, Some(code))
    } else if let Some(snap) = payload.get("snapshot") {
        (snap.clone(), None, None)
    } else {
        return Err("expected 'pobXml', 'code', or 'snapshot'".to_string());
    };

    let normalized = normalize_build(&pack, &raw_snapshot, lang).map_err(|e| e.to_string())?;
    let checks = precheck_build(&normalized, lang);
    let record = json!({
        "snapshot": normalized,
        "pob_code": pob_code,
    });
    let decorated = decorate_build_record(&pack, &record, lang).map_err(|e| e.to_string())?;
    let decorated_snapshot = decorated
        .get("snapshot")
        .cloned()
        .unwrap_or_else(|| json!({}));

    Ok(json!({
        "snapshot": decorated_snapshot,
        "checks": checks,
        "summary": summarize_checks(&checks),
        "tree_plan": tree_plan,
        "pob_code": pob_code,
    }))
}

#[tauri::command]
pub fn p2f_diagnose_build(
    state: State<'_, DesktopState>,
    payload: Value,
) -> Result<Value, String> {
    let lang = parse_lang_from_body(&payload);
    let pack = state.require_pack()?;
    let raw_snapshot = if let Some(raw) = extract_raw_pob_string(&payload) {
        let (_, xml) = resolve_code_and_xml(raw)?;
        let parsed = parse_pob_xml_detailed(&xml, "PoB2", "pob").map_err(|e| e.to_string())?;
        serde_json::to_value(&parsed.snapshot).map_err(|e| e.to_string())?
    } else if let Some(snap) = payload.get("snapshot") {
        snap.clone()
    } else {
        return Err("expected 'pobXml', 'code', or 'snapshot'".to_string());
    };

    let normalized = normalize_build(&pack, &raw_snapshot, lang).map_err(|e| e.to_string())?;
    let checks = precheck_build(&normalized, lang);
    let summary = summarize_checks(&checks);
    Ok(json!({
        "snapshot": normalized,
        "checks": checks,
        "summary": summary,
    }))
}

#[tauri::command]
pub fn p2f_pob_editor_action(
    state: State<'_, DesktopState>,
    action: String,
    payload: Value,
) -> Result<Value, String> {
    let lang = parse_lang_from_body(&payload);
    let pack = state.require_pack()?;

    match action.trim().to_ascii_lowercase().as_str() {
        "inspect" => {
            let raw = extract_raw_pob_string(&payload)
                .ok_or_else(|| "missing 'code' / 'pobXml'".to_string())?;
            let (code, xml) = resolve_code_and_xml(raw)?;
            let doc = XmlDocument::parse(&xml).map_err(|e| e.to_string())?;
            let st = fields(&doc.root).map_err(|e| e.to_string())?;
            let spare_list = spares(&doc.root).map_err(|e| e.to_string())?;
            let parsed = parse_pob_xml_detailed(&xml, "PoB2", "pob").map_err(|e| e.to_string())?;
            let raw_snap = serde_json::to_value(&parsed.snapshot).map_err(|e| e.to_string())?;
            let normalized = normalize_build(&pack, &raw_snap, lang).map_err(|e| e.to_string())?;

            let spare_json: Vec<Value> = spare_list
                .into_iter()
                .map(|(id, el)| {
                    let text = el.direct_text();
                    let p = parse_pob_item_text(&text);
                    json!({
                        "id": id,
                        "name": p.name,
                        "base_type": p.base_type,
                        "rarity": p.rarity,
                        "raw_text": text,
                    })
                })
                .collect();

            Ok(json!({
                "code": code,
                "state": {
                    "level": st.level,
                    "slots": st.slots.iter().map(|s| json!({
                        "name": s.name,
                        "filled": !s.item.trim().is_empty(),
                    })).collect::<Vec<_>>(),
                    "groups": st.groups,
                },
                "fields": st,
                "spares": spare_json,
                "snapshot": normalized,
                "tree_plan": parsed.snapshot.tree_build,
            }))
        }
        "preview" => {
            let raw = extract_raw_pob_string(&payload)
                .ok_or_else(|| "missing 'code' / 'pobXml'".to_string())?;
            let (code, _) = resolve_code_and_xml(raw)?;
            let op_val = payload.get("op").unwrap_or(&payload);
            let op: EditOp = serde_json::from_value(op_val.clone())
                .map_err(|e| format!("invalid PoB edit op: {e}"))?;
            let (diff, changed) = preview_edit(&code, op, &pack, lang).map_err(|e| e.to_string())?;
            Ok(json!({ "diff": diff, "changed": changed }))
        }
        "edit" => {
            let raw = extract_raw_pob_string(&payload)
                .ok_or_else(|| "missing 'code' / 'pobXml'".to_string())?;
            let (code, _) = resolve_code_and_xml(raw)?;
            let op_val = payload.get("op").unwrap_or(&payload);
            let op: EditOp = serde_json::from_value(op_val.clone())
                .map_err(|e| format!("invalid PoB edit op: {e}"))?;
            let outcome = execute_edit(&code, op, &pack, lang).map_err(|e| e.to_string())?;
            serde_json::to_value(outcome).map_err(|e| e.to_string())
        }
        "export" => {
            let raw = extract_raw_pob_string(&payload)
                .ok_or_else(|| "missing 'code' / 'pobXml'".to_string())?;
            let (code, xml) = resolve_code_and_xml(raw)?;
            Ok(json!({ "code": code, "xml": xml }))
        }
        "apply-tree" => {
            let raw = extract_raw_pob_string(&payload)
                .ok_or_else(|| "missing 'code' / 'pobXml'".to_string())?;
            let (code, xml) = resolve_code_and_xml(raw)?;
            let plan_val = payload
                .get("plan")
                .or_else(|| payload.get("tree"))
                .or_else(|| payload.get("treePlan"))
                .ok_or_else(|| "missing 'plan' / 'tree'".to_string())?;
            let plan: TreePlan = serde_json::from_value(plan_val.clone())
                .map_err(|e| format!("invalid TreePlan: {e}"))?;
            let mut doc = XmlDocument::parse(&xml).map_err(|e| e.to_string())?;
            let summary =
                apply_tree_with_pack(&mut doc.root, &plan, &pack).map_err(|e| e.to_string())?;
            let outcome =
                execute_edit(&code, EditOp::Tree { plan }, &pack, lang).map_err(|e| e.to_string())?;
            Ok(json!({
                "new_code": outcome.new_code,
                "state": outcome.state,
                "diff": outcome.diff,
                "snapshot": outcome.snapshot,
                "changed": outcome.changed,
                "summary": {
                    "active_spec": summary.active_spec,
                    "tree_version": summary.tree_version,
                    "nodes": summary.nodes,
                    "weapon_sets": summary.weapon_sets,
                    "attr_choices": summary.attr_choices,
                }
            }))
        }
        "gear" => {
            let raw = extract_raw_pob_string(&payload)
                .ok_or_else(|| "missing 'code' / 'pobXml'".to_string())?;
            let (_, xml) = resolve_code_and_xml(raw)?;
            let doc = XmlDocument::parse(&xml).map_err(|e| e.to_string())?;
            let st = fields(&doc.root).map_err(|e| e.to_string())?;
            let spare_list = spares(&doc.root).map_err(|e| e.to_string())?;
            let slot_filter = payload
                .get("slot")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());

            if let Some(target_slot) = slot_filter {
                let slot_entry = st
                    .slots
                    .iter()
                    .find(|s| s.name == target_slot)
                    .ok_or_else(|| format!("slot not found: {target_slot}"))?;
                let item_by_id: HashMap<String, String> = spare_list
                    .iter()
                    .map(|(id, el)| (id.clone(), el.direct_text()))
                    .collect();
                let projected = if slot_entry.item.trim().is_empty() {
                    None
                } else if let Some(item_text) = item_by_id.get(slot_entry.item.trim()) {
                    Some(
                        project_item_with_pack(item_text, &pack, lang)
                            .map_err(|e| e.to_string())?,
                    )
                } else {
                    None
                };
                let mut compatible_spares = Vec::new();
                for (id, el) in &spare_list {
                    let text = el.direct_text();
                    let p = parse_pob_item_text(&text);
                    if spare_fits(&pack, target_slot, &p).unwrap_or(false) {
                        compatible_spares.push(json!({
                            "id": id,
                            "name": p.name,
                            "base_type": p.base_type,
                            "rarity": p.rarity,
                        }));
                    }
                }
                return Ok(json!({
                    "slot": target_slot,
                    "item_id": slot_entry.item,
                    "projected": projected,
                    "compatible_spares": compatible_spares,
                }));
            }

            Ok(json!({
                "slots": st.slots,
                "spares": spare_list.into_iter().map(|(id, el)| {
                    let text = el.direct_text();
                    let p = parse_pob_item_text(&text);
                    json!({
                        "id": id,
                        "name": p.name,
                        "base_type": p.base_type,
                        "rarity": p.rarity,
                    })
                }).collect::<Vec<_>>(),
            }))
        }
        "gear-search" => {
            let slot = payload
                .get("slot")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "missing 'slot'".to_string())?;
            let query = payload
                .get("query")
                .or_else(|| payload.get("q"))
                .and_then(Value::as_str)
                .unwrap_or("");
            let rarity = payload.get("rarity").and_then(Value::as_str).unwrap_or("");
            let offset = payload.get("offset").and_then(Value::as_u64).unwrap_or(0) as usize;
            let page = search_items(&pack, slot, query, rarity, offset, lang)
                .map_err(|e| e.to_string())?;
            serde_json::to_value(page).map_err(|e| e.to_string())
        }
        "gear-mods" => {
            let slot = payload
                .get("slot")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "missing 'slot'".to_string())?;
            let item_id = payload
                .get("itemId")
                .or_else(|| payload.get("item_id"))
                .or_else(|| payload.get("item"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "missing 'item_id'".to_string())?;
            let query = payload
                .get("query")
                .or_else(|| payload.get("q"))
                .and_then(Value::as_str)
                .unwrap_or("");
            let offset = payload.get("offset").and_then(Value::as_u64).unwrap_or(0) as usize;
            let page = list_modifiers(&pack, slot, item_id, query, offset, lang)
                .map_err(|e| e.to_string())?;
            serde_json::to_value(page).map_err(|e| e.to_string())
        }
        "gem-search" => {
            let query = payload
                .get("query")
                .or_else(|| payload.get("q"))
                .and_then(Value::as_str)
                .unwrap_or("");
            let role_str = payload
                .get("role")
                .and_then(Value::as_str)
                .unwrap_or("active")
                .trim()
                .to_ascii_lowercase();
            let role = match role_str.as_str() {
                "support" => GemRole::Support,
                "active" => GemRole::Active,
                other => {
                    return Err(format!(
                        "invalid gem role '{other}'; expected 'active' or 'support'"
                    ));
                }
            };
            let offset = payload.get("offset").and_then(Value::as_u64).unwrap_or(0) as usize;
            let page =
                search_pob_gems(&pack, lang, query, role, offset).map_err(|e| e.to_string())?;
            serde_json::to_value(page).map_err(|e| e.to_string())
        }
        other => Err(format!("unsupported PoB editor action: '{other}'")),
    }
}
