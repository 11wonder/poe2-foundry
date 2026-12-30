//! Stateless compute routes: mod probability, mechanism discovery, skill ranking,
//! passive tree shortest path/graph/atlas, planner edit preview, and Timeless Jewel engine.

use std::collections::HashMap;
use std::sync::Arc;

use axum::extract::{Query, State};
use axum::Json;
use p2f_core::catalog::{rank_skills_by_level, search_mechanism, MechanismQuery, RankSkillsQuery};
use p2f_core::model::TreePlan;
use p2f_core::mods::{calc_mod_probability, ModProbabilityInput};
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

use crate::error::{AppError, AppResult};
use crate::routes::catalog::{parse_lang, parse_lang_from_query_or_body, LangQuery};
use crate::state::AppState;

/// `POST /api/v1/calc/mod-probability`
pub async fn calc_probability(
    State(state): State<AppState>,
    Query(q): Query<LangQuery>,
    Json(body): Json<Value>,
) -> AppResult<Json<Value>> {
    let lang = parse_lang_from_query_or_body(q.lang.as_deref(), &body);
    let input: ModProbabilityInput = serde_json::from_value(body)
        .map_err(|e| AppError::BadRequest(format!("invalid mod probability input: {e}")))?;
    let res = calc_mod_probability(&state.pack, lang, &input)?;
    Ok(Json(serde_json::to_value(res).unwrap_or_else(|_| json!({}))))
}

/// `POST /api/v1/search/mechanism`
pub async fn mechanism(
    State(state): State<AppState>,
    Query(q): Query<LangQuery>,
    Json(body): Json<Value>,
) -> AppResult<Json<Value>> {
    let lang = parse_lang_from_query_or_body(q.lang.as_deref(), &body);
    let user_tags: HashMap<String, Vec<String>> = body
        .get("user_tags")
        .or_else(|| body.get("userTags"))
        .and_then(|v| serde_json::from_value(v.clone()).ok())
        .unwrap_or_default();
    let mq: MechanismQuery = serde_json::from_value(body)
        .map_err(|e| AppError::BadRequest(format!("invalid mechanism query: {e}")))?;
    let res = search_mechanism(&state.pack, lang, &mq, &user_tags)?;
    Ok(Json(res))
}

/// `POST /api/v1/skills/rank`
pub async fn skills_rank(
    State(state): State<AppState>,
    Query(q): Query<LangQuery>,
    Json(body): Json<Value>,
) -> AppResult<Json<Value>> {
    let lang = parse_lang_from_query_or_body(q.lang.as_deref(), &body);
    let rq: RankSkillsQuery = serde_json::from_value(body)
        .map_err(|e| AppError::BadRequest(format!("invalid rank skills query: {e}")))?;
    let res = rank_skills_by_level(&state.pack, lang, &rq)?;
    Ok(Json(res))
}

/// `POST /api/v1/passive/path`
pub async fn passive_path(
    State(state): State<AppState>,
    Query(q): Query<LangQuery>,
    Json(body): Json<Value>,
) -> AppResult<Json<Value>> {
    let lang = parse_lang_from_query_or_body(q.lang.as_deref(), &body);
    let start = body
        .get("start")
        .or_else(|| body.get("class_name"))
        .or_else(|| body.get("className"))
        .or_else(|| body.get("class"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::BadRequest("missing 'start' class or node id".to_string()))?;

    let targets: Vec<String> = body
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
        return Err(AppError::BadRequest(
            "missing non-empty 'targets' array".to_string(),
        ));
    }

    let graph = load_passive_graph(&state.pack, lang)?;
    let target_refs: Vec<&str> = targets.iter().map(String::as_str).collect();
    let res = graph.shortest_passive_path(start, &target_refs);
    Ok(Json(serde_json::to_value(res).unwrap_or_else(|_| json!({}))))
}

/// `GET /api/v1/passive/graph?lang=...`
pub async fn passive_graph(
    State(state): State<AppState>,
    Query(q): Query<LangQuery>,
) -> AppResult<Json<Value>> {
    let lang = parse_lang(q.lang.as_deref());
    let pack = Arc::clone(&state.pack);
    let payload = tokio::task::spawn_blocking(move || get_passive_graph(&pack, lang))
        .await
        .map_err(|e| AppError::Internal(format!("passive graph task failed: {e}")))??;
    Ok(Json(payload))
}

/// `GET /api/v1/passive/atlas?lang=...`
pub async fn passive_atlas(
    State(state): State<AppState>,
    Query(q): Query<LangQuery>,
) -> AppResult<Json<Value>> {
    let lang = parse_lang(q.lang.as_deref());
    let payload = get_passive_atlas(&state.pack, lang)?;
    Ok(Json(payload))
}

/// `POST /api/v1/planner/edit-preview`
pub async fn planner_edit_preview(
    State(state): State<AppState>,
    Query(q): Query<LangQuery>,
    Json(body): Json<Value>,
) -> AppResult<Json<Value>> {
    let lang = parse_lang_from_query_or_body(q.lang.as_deref(), &body);
    let tree_val = body
        .get("currentTree")
        .or_else(|| body.get("current_tree"))
        .or_else(|| body.get("tree"))
        .ok_or_else(|| AppError::BadRequest("missing 'currentTree' / 'tree'".to_string()))?;

    let mut current: TreePlan = serde_json::from_value(tree_val.clone())
        .map_err(|e| AppError::BadRequest(format!("invalid TreePlan: {e}")))?;

    let cmds: Vec<PlannerEditCmd> = if let Some(ops) = body.get("ops").and_then(Value::as_array) {
        let mut parsed = Vec::with_capacity(ops.len());
        for op in ops {
            let cmd: PlannerEditCmd = serde_json::from_value(op.clone())
                .map_err(|e| AppError::BadRequest(format!("invalid planner op: {e}")))?;
            parsed.push(cmd);
        }
        parsed
    } else if let Some(op) = body.get("op") {
        let cmd: PlannerEditCmd = serde_json::from_value(op.clone())
            .map_err(|e| AppError::BadRequest(format!("invalid planner op: {e}")))?;
        vec![cmd]
    } else {
        let cmd: PlannerEditCmd = serde_json::from_value(body.clone())
            .map_err(|e| AppError::BadRequest(format!("invalid planner command: {e}")))?;
        vec![cmd]
    };

    let graph = load_passive_graph(&state.pack, lang)?;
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
        return Ok(Json(json!({
            "ok": true,
            "updated_tree": current,
            "updatedTree": current,
            "diff": {
                "added_count": 0,
                "removed_count": 0,
                "points_delta": 0,
                "warnings": [],
                "message": "no operations provided",
            }
        })));
    };

    Ok(Json(json!({
        "ok": outcome.ok,
        "error": outcome.error,
        "updated_tree": outcome.updated_tree,
        "updatedTree": outcome.updated_tree,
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
    })))
}

/// `GET /api/v1/timeless/meta?lang=...`
pub async fn timeless_meta(
    State(state): State<AppState>,
    Query(q): Query<LangQuery>,
) -> AppResult<Json<Value>> {
    let lang = parse_lang(q.lang.as_deref());
    let payload = get_ui_payload(&state.pack, lang)?;
    Ok(Json(payload))
}

/// `POST /api/v1/timeless/inspect`
pub async fn timeless_inspect(
    State(state): State<AppState>,
    Query(q): Query<LangQuery>,
    Json(mut body): Json<Value>,
) -> AppResult<Json<Value>> {
    if body.get("lang").is_none() {
        let lang = parse_lang(q.lang.as_deref());
        if let Some(obj) = body.as_object_mut() {
            obj.insert("lang".to_string(), json!(lang.as_str()));
        }
    }
    let req: InspectRequest = serde_json::from_value(body)
        .map_err(|e| AppError::BadRequest(format!("invalid timeless inspect request: {e}")))?;
    let meta = load_timeless_meta(&state.pack)?;
    let orig_nodes = load_orig_nodes(&state.pack, req.lang)?;
    let res = inspect_seed(&meta, &req, Some(&orig_nodes))?;
    Ok(Json(serde_json::to_value(res).unwrap_or_else(|_| json!({}))))
}

/// `POST /api/v1/timeless/sweep`
pub async fn timeless_sweep(
    State(state): State<AppState>,
    Json(req): Json<SweepRequest>,
) -> AppResult<Json<Value>> {
    let pack = Arc::clone(&state.pack);
    let res = tokio::task::spawn_blocking(move || {
        let meta = load_timeless_meta(&pack)?;
        sweep_seeds(&meta, &req, None, None)
    })
    .await
    .map_err(|e| AppError::Internal(format!("timeless sweep task failed: {e}")))??;
    Ok(Json(serde_json::to_value(res).unwrap_or_else(|_| json!({}))))
}

/// `POST /api/v1/timeless/trade-url`
pub async fn timeless_trade_url(
    State(state): State<AppState>,
    Json(req): Json<TradeUrlRequest>,
) -> AppResult<Json<Value>> {
    let meta = load_timeless_meta(&state.pack)?;
    let trade_cfg = load_trade_config(&state.pack)?;
    let url = build_trade_url(&meta, &trade_cfg, &req)?;
    let batches = build_trade_batches(&meta, &trade_cfg, &req)?;
    let urls: Vec<String> = batches.iter().map(|b| b.url.clone()).collect();
    Ok(Json(json!({
        "url": url,
        "urls": urls,
        "batches": batches,
    })))
}
