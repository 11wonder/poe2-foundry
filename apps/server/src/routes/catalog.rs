//! Health, config, catalog, search, detail, hover, and slug-map routes.

use std::collections::HashMap;

use axum::extract::{Path, Query, State};
use axum::Json;
use p2f_core::catalog::{
    get_hover_data, get_skill_detail, get_slug_map, get_unique_detail, list_metadata,
    query_catalog, search_anoints, search_atlas_passives, search_bases, search_bosses,
    search_catalysts, search_constants, search_crafting, search_keywords, search_mods,
    search_monster_mods, search_quest_rewards, search_skills, search_socketables, search_spectres,
    search_uniques, search_vaal_enchants, search_waystones, AnointQuery, AtlasQuery, BaseQuery,
    BossQuery, ConstantsQuery, CraftingQuery, ModQuery, MonsterModQuery, MonsterStatsQuery,
    QuestRewardQuery, SkillQuery, SocketableQuery, SpectreQuery, UniqueQuery, VaalEnchantQuery,
    WaystoneQuery,
};
use p2f_core::model::{CatalogKind, Lang};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::error::{AppError, AppResult};
use crate::state::AppState;

#[derive(Debug, Deserialize, Default)]
pub struct LangQuery {
    pub lang: Option<String>,
    pub q: Option<String>,
    pub limit: Option<usize>,
    pub category: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
pub struct SlugMapQuery {
    pub kind: Option<String>,
    pub lang: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
pub struct HoverQuery {
    pub lang: Option<String>,
    pub q: Option<String>,
    #[serde(rename = "type")]
    pub entity_type: Option<String>,
    pub id: Option<String>,
    pub level: Option<u32>,
}

pub fn parse_lang(raw: Option<&str>) -> Lang {
    raw.and_then(|s| s.parse::<Lang>().ok()).unwrap_or(Lang::Zh)
}

pub fn parse_lang_from_query_or_body(query: Option<&str>, body: &Value) -> Lang {
    if let Some(s) = body.get("lang").and_then(Value::as_str) {
        if let Ok(l) = s.parse::<Lang>() {
            return l;
        }
    }
    parse_lang(query)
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

/// `GET /api/v1/health` (always public, bypasses optional Bearer auth).
pub async fn health(State(state): State<AppState>) -> Json<Value> {
    Json(json!({
        "status": "ok",
        "service": "p2f-server",
        "version": env!("CARGO_PKG_VERSION"),
        "data_version": state.pack.data_version(),
        "schema_version": state.pack.schema_version(),
        "stateless": true,
    }))
}

/// `GET /api/v1/config?lang=...`
pub async fn config(
    State(state): State<AppState>,
    Query(q): Query<LangQuery>,
) -> AppResult<Json<Value>> {
    let lang = parse_lang(q.lang.as_deref());
    let empty_tags = HashMap::new();
    let metadata = list_metadata(&state.pack, lang, &empty_tags)?;
    let langs: Vec<&str> = [Lang::Zh, Lang::En, Lang::Tw]
        .into_iter()
        .filter(|l| state.pack.has_lang(*l))
        .map(Lang::as_str)
        .collect();
    let has_media = state.media_dir.as_ref().is_some_and(|p| p.is_dir());
    Ok(Json(json!({
        "version": env!("CARGO_PKG_VERSION"),
        "data_version": state.pack.data_version(),
        "schema_version": state.pack.schema_version(),
        "lang": lang.as_str(),
        "available_langs": langs,
        "auth_required": state.api_token.is_some(),
        "operator_llm_configured": state.operator_llm.is_some(),
        "pack_assets_enabled": has_media,
        "pack_assets_prefix": "/pack-assets/",
        "stateless": true,
        "metadata": metadata,
    })))
}

/// `GET /api/v1/catalog/{kind}?lang=...`
pub async fn get_catalog(
    State(state): State<AppState>,
    Path(kind_raw): Path<String>,
    Query(q): Query<LangQuery>,
) -> AppResult<Json<Value>> {
    let lang = parse_lang(q.lang.as_deref());
    let normalized = kind_raw.trim().to_ascii_lowercase();

    if normalized == "emotions" || normalized == "emotion" {
        let items: Vec<Value> = state.pack.with_conn(Some(lang), |conn| {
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
        })?;
        return Ok(Json(json!({
            "kind": "emotions",
            "lang": lang.as_str(),
            "count": items.len(),
            "items": items,
        })));
    }

    let kind = parse_catalog_kind(&normalized)
        .ok_or_else(|| AppError::NotFound(format!("unknown catalog kind: {kind_raw}")))?;

    let mut params = serde_json::Map::new();
    if let Some(kw) = q.q.filter(|s| !s.trim().is_empty()) {
        params.insert("keywords".to_string(), json!([kw]));
        params.insert("query".to_string(), json!(kw));
    }
    if let Some(limit) = q.limit {
        params.insert("limit".to_string(), json!(limit));
    }
    if let Some(cat) = q.category.filter(|s| !s.trim().is_empty()) {
        params.insert("category".to_string(), json!(cat));
    }

    let empty_tags = HashMap::new();
    let result = query_catalog(&state.pack, kind, lang, &Value::Object(params), &empty_tags)?;
    Ok(Json(result))
}

/// `POST /api/v1/search/{kind}`
pub async fn search_catalog(
    State(state): State<AppState>,
    Path(kind_raw): Path<String>,
    Query(q): Query<LangQuery>,
    Json(body): Json<Value>,
) -> AppResult<Json<Value>> {
    let lang = parse_lang_from_query_or_body(q.lang.as_deref(), &body);
    let kind = parse_catalog_kind(&kind_raw)
        .ok_or_else(|| AppError::NotFound(format!("unknown search kind: {kind_raw}")))?;

    let user_tags: HashMap<String, Vec<String>> = body
        .get("user_tags")
        .or_else(|| body.get("userTags"))
        .and_then(|v| serde_json::from_value(v.clone()).ok())
        .unwrap_or_default();

    let result = match kind {
        CatalogKind::Mods => {
            let mut mq: ModQuery = serde_json::from_value(body.clone())
                .map_err(|e| AppError::BadRequest(format!("invalid mod query: {e}")))?;
            if mq.keywords.is_empty() {
                if let Some(s) = body.get("q").or_else(|| body.get("query")).and_then(Value::as_str) {
                    mq.keywords = s.split_whitespace().map(str::to_string).collect();
                }
            }
            search_mods(&state.pack, lang, &mq)?
        }
        CatalogKind::Uniques => {
            let mut uq: UniqueQuery = serde_json::from_value(body.clone())
                .map_err(|e| AppError::BadRequest(format!("invalid unique query: {e}")))?;
            if uq.keywords.is_empty() {
                if let Some(s) = body.get("q").or_else(|| body.get("query")).and_then(Value::as_str) {
                    uq.keywords = s.split_whitespace().map(str::to_string).collect();
                }
            }
            search_uniques(&state.pack, lang, &uq, &user_tags)?
        }
        CatalogKind::Bases => {
            let mut bq: BaseQuery = serde_json::from_value(body.clone())
                .map_err(|e| AppError::BadRequest(format!("invalid base query: {e}")))?;
            if bq.keywords.is_empty() {
                if let Some(s) = body.get("q").or_else(|| body.get("query")).and_then(Value::as_str) {
                    bq.keywords = s.split_whitespace().map(str::to_string).collect();
                }
            }
            search_bases(&state.pack, lang, &bq)?
        }
        CatalogKind::Skills => {
            let mut sq: SkillQuery = serde_json::from_value(body.clone())
                .map_err(|e| AppError::BadRequest(format!("invalid skill query: {e}")))?;
            if sq.keywords.is_empty() {
                if let Some(s) = body.get("q").or_else(|| body.get("query")).and_then(Value::as_str) {
                    sq.keywords = s.split_whitespace().map(str::to_string).collect();
                }
            }
            search_skills(&state.pack, lang, &sq)?
        }
        CatalogKind::VaalEnchants => {
            let vq: VaalEnchantQuery = serde_json::from_value(body)
                .map_err(|e| AppError::BadRequest(format!("invalid vaal query: {e}")))?;
            search_vaal_enchants(&state.pack, lang, &vq)?
        }
        CatalogKind::MonsterMods => {
            let mq: MonsterModQuery = serde_json::from_value(body)
                .map_err(|e| AppError::BadRequest(format!("invalid monster_mod query: {e}")))?;
            search_monster_mods(&state.pack, lang, &mq)?
        }
        CatalogKind::Anoints => {
            let aq: AnointQuery = serde_json::from_value(body)
                .map_err(|e| AppError::BadRequest(format!("invalid anoint query: {e}")))?;
            search_anoints(&state.pack, lang, &aq)?
        }
        CatalogKind::Bosses => {
            let bq: BossQuery = serde_json::from_value(body)
                .map_err(|e| AppError::BadRequest(format!("invalid boss query: {e}")))?;
            search_bosses(&state.pack, lang, &bq)?
        }
        CatalogKind::Crafting => {
            let cq: CraftingQuery = serde_json::from_value(body)
                .map_err(|e| AppError::BadRequest(format!("invalid crafting query: {e}")))?;
            search_crafting(&state.pack, lang, &cq)?
        }
        CatalogKind::Constants => {
            let cq: ConstantsQuery = serde_json::from_value(body)
                .map_err(|e| AppError::BadRequest(format!("invalid constants query: {e}")))?;
            search_constants(&state.pack, lang, &cq)?
        }
        CatalogKind::Keywords => {
            let query = body
                .get("query")
                .or_else(|| body.get("q"))
                .and_then(Value::as_str)
                .unwrap_or("");
            let limit = body.get("limit").and_then(Value::as_u64).unwrap_or(30) as usize;
            search_keywords(&state.pack, lang, query, limit)?
        }
        CatalogKind::Socketables => {
            let sq: SocketableQuery = serde_json::from_value(body)
                .map_err(|e| AppError::BadRequest(format!("invalid socketable query: {e}")))?;
            search_socketables(&state.pack, lang, &sq)?
        }
        CatalogKind::AtlasTree => {
            let aq: AtlasQuery = serde_json::from_value(body)
                .map_err(|e| AppError::BadRequest(format!("invalid atlas query: {e}")))?;
            search_atlas_passives(&state.pack, lang, &aq)?
        }
        CatalogKind::MonsterStats => {
            let mq: MonsterStatsQuery = serde_json::from_value(body)
                .map_err(|e| AppError::BadRequest(format!("invalid monster_stats query: {e}")))?;
            p2f_core::catalog::get_monster_stats(&state.pack, lang, &mq)?
        }
        CatalogKind::Spectres => {
            let sq: SpectreQuery = serde_json::from_value(body)
                .map_err(|e| AppError::BadRequest(format!("invalid spectre query: {e}")))?;
            search_spectres(&state.pack, lang, &sq)?
        }
        CatalogKind::Catalysts => {
            let kws: Vec<String> = body
                .get("keywords")
                .and_then(|v| serde_json::from_value(v.clone()).ok())
                .unwrap_or_default();
            let limit = body.get("limit").and_then(Value::as_u64).unwrap_or(40) as usize;
            search_catalysts(&state.pack, lang, &kws, limit)?
        }
        CatalogKind::QuestRewards => {
            let qq: QuestRewardQuery = serde_json::from_value(body)
                .map_err(|e| AppError::BadRequest(format!("invalid quest_rewards query: {e}")))?;
            search_quest_rewards(&state.pack, lang, &qq)?
        }
        CatalogKind::Waystones => {
            let wq: WaystoneQuery = serde_json::from_value(body)
                .map_err(|e| AppError::BadRequest(format!("invalid waystones query: {e}")))?;
            search_waystones(&state.pack, lang, &wq)?
        }
        CatalogKind::Ascendancies => {
            query_catalog(&state.pack, kind, lang, &body, &user_tags)?
        }
    };

    Ok(Json(result))
}

/// `GET /api/v1/unique/{slug}?lang=...`
pub async fn get_unique(
    State(state): State<AppState>,
    Path(slug): Path<String>,
    Query(q): Query<LangQuery>,
) -> AppResult<Json<Value>> {
    let lang = parse_lang(q.lang.as_deref());
    let empty_tags = HashMap::new();
    let detail = get_unique_detail(&state.pack, lang, &slug, &empty_tags)?
        .ok_or_else(|| AppError::NotFound(format!("unique not found: {slug}")))?;
    Ok(Json(detail))
}

/// `GET /api/v1/skill/{slug}?lang=...`
pub async fn get_skill(
    State(state): State<AppState>,
    Path(slug): Path<String>,
    Query(q): Query<LangQuery>,
) -> AppResult<Json<Value>> {
    let lang = parse_lang(q.lang.as_deref());
    let detail = get_skill_detail(&state.pack, lang, &slug)?
        .ok_or_else(|| AppError::NotFound(format!("skill not found: {slug}")))?;
    Ok(Json(detail))
}

/// `GET /api/v1/hover/keywords?lang=...`
pub async fn hover_keywords(
    State(state): State<AppState>,
    Query(q): Query<HoverQuery>,
) -> AppResult<Json<Value>> {
    let lang = parse_lang(q.lang.as_deref());
    if let (Some(et), Some(id)) = (q.entity_type.as_deref(), q.id.as_deref()) {
        let data = get_hover_data(&state.pack, lang, et, id, q.level)?
            .ok_or_else(|| AppError::NotFound(format!("hover entity not found: {et}/{id}")))?;
        return Ok(Json(data));
    }
    let query = q.q.as_deref().unwrap_or("");
    let res = search_keywords(&state.pack, lang, query, 500)?;
    Ok(Json(res))
}

/// `GET /api/v1/slug-map?kind=...&lang=...`
pub async fn slug_map(
    State(state): State<AppState>,
    Query(q): Query<SlugMapQuery>,
) -> AppResult<Json<Value>> {
    let lang = q.lang.as_deref().and_then(|s| s.parse::<Lang>().ok());
    if let Some(kind) = q.kind.as_deref().filter(|s| !s.trim().is_empty()) {
        return Ok(Json(get_slug_map(&state.pack, kind, lang)?));
    }
    let kinds = ["unique", "skill", "base", "passive", "ascendancy"];
    let mut out = serde_json::Map::new();
    for k in kinds {
        let entry = get_slug_map(&state.pack, k, lang)?;
        out.insert(k.to_string(), entry);
    }
    Ok(Json(Value::Object(out)))
}
