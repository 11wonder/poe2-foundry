//! Stateless build import, parse+decorate, diagnose, and lossless PoB2 editor routes.
//!
//! Zero user disk writes anywhere. All public URL fetches (`pobb.in`, `wegame.com.cn`)
//! go through strict SSRF host allowlists via `p2f_adapters::fetchers`.

use axum::extract::{Query, State};
use axum::Json;
use p2f_adapters::{fetch_pobbin, fetch_wegame};
use p2f_core::catalog::{search_pob_gems, GemRole};
use p2f_core::diagnosis::{normalize_build, precheck_build};
use p2f_core::model::{CheckSeverity, TreePlan};
use p2f_core::mods::decorate_build_record;
use p2f_core::ninja::parse_ninja_build;
use p2f_core::pob::codec::{decode_pob_code, encode_pob_xml};
use p2f_core::pob::editor::{execute_edit, preview_edit, EditOp};
use p2f_core::pob::fields::{fields, spares};
use p2f_core::pob::item_builder::{list_modifiers, search_items, spare_fits};
use p2f_core::pob::item_values::project_item_with_pack;
use p2f_core::pob::parser::{parse_pob_item_text, parse_pob_xml_detailed};
use p2f_core::pob::tree_write::apply_tree_with_pack;
use p2f_core::pob::xml_dom::XmlDocument;
use serde_json::{json, Value};

use crate::error::{AppError, AppResult};
use crate::routes::catalog::{parse_lang_from_query_or_body, LangQuery};
use crate::state::AppState;

fn extract_raw_pob_string<'a>(body: &'a Value) -> Option<&'a str> {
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

/// Accept either a PoB export code or raw PoB XML and return `(code, xml)`.
fn resolve_code_and_xml(raw: &str) -> AppResult<(String, String)> {
    if looks_like_xml(raw) {
        let code = encode_pob_xml(raw)?;
        Ok((code, raw.to_string()))
    } else {
        let compact: String = raw.chars().filter(|c| !c.is_whitespace()).collect();
        let xml = decode_pob_code(&compact)?;
        Ok((compact, xml))
    }
}

fn parse_edit_op(body: &Value) -> AppResult<EditOp> {
    let op_val = body.get("op").unwrap_or(body);
    serde_json::from_value(op_val.clone())
        .map_err(|e| AppError::BadRequest(format!("invalid PoB edit op: {e}")))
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

/// `POST /api/v1/build/import`
pub async fn build_import(
    State(state): State<AppState>,
    Query(q): Query<LangQuery>,
    Json(body): Json<Value>,
) -> AppResult<Json<Value>> {
    let lang = parse_lang_from_query_or_body(q.lang.as_deref(), &body);
    let input = body
        .get("input")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::BadRequest("missing 'input'".to_string()))?;

    let hint = body
        .get("sourceHint")
        .or_else(|| body.get("source_hint"))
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
            let code = fetch_pobbin(input, Some(&state.fetch_cache), &ssrf).await?;
            let (norm_code, xml) = resolve_code_and_xml(&code)?;
            let parsed = parse_pob_xml_detailed(&xml, "pobb.in", "pobbin")?;
            let tp = parsed.snapshot.tree_build.clone();
            let snap = serde_json::to_value(&parsed.snapshot)
                .map_err(|e| AppError::Internal(e.to_string()))?;
            ("pobbin", Some(norm_code), Some(xml), snap, tp)
        }
        "wegame" => {
            let fetched = fetch_wegame(input, Some(&state.fetch_cache), &ssrf).await?;
            ("wegame", None, None, fetched.snapshot, None)
        }
        "ninja" => {
            let outcome = parse_ninja_build(input, &state.pack, lang)?;
            for w in &outcome.import_warnings {
                warnings.push(format!("{:?}", w));
            }
            let tp = outcome.snapshot.tree_build.clone();
            let snap = serde_json::to_value(&outcome.snapshot)
                .map_err(|e| AppError::Internal(e.to_string()))?;
            ("ninja", None, None, snap, tp)
        }
        "xml" => {
            let (norm_code, xml) = resolve_code_and_xml(input)?;
            let parsed = parse_pob_xml_detailed(&xml, "PoB2 XML", "xml")?;
            let tp = parsed.snapshot.tree_build.clone();
            let snap = serde_json::to_value(&parsed.snapshot)
                .map_err(|e| AppError::Internal(e.to_string()))?;
            ("xml", Some(norm_code), Some(xml), snap, tp)
        }
        "pob" => {
            let (norm_code, xml) = resolve_code_and_xml(input)?;
            let parsed = parse_pob_xml_detailed(&xml, "PoB2", "pob")?;
            let tp = parsed.snapshot.tree_build.clone();
            let snap = serde_json::to_value(&parsed.snapshot)
                .map_err(|e| AppError::Internal(e.to_string()))?;
            ("pob", Some(norm_code), Some(xml), snap, tp)
        }
        other => {
            return Err(AppError::BadRequest(format!(
                "unsupported sourceHint: {other}"
            )));
        }
    };

    let normalized = normalize_build(&state.pack, &raw_snapshot, lang)?;
    let checks = precheck_build(&normalized, lang);
    let summary = summarize_checks(&checks);

    Ok(Json(json!({
        "source": source,
        "snapshot": normalized,
        "checks": checks,
        "summary": summary,
        "tree_plan": tree_plan,
        "pob_code": pob_code,
        "pob_xml": pob_xml,
        "warnings": warnings,
    })))
}

/// `POST /api/v1/build/parse-decorate`
pub async fn build_parse_decorate(
    State(state): State<AppState>,
    Query(q): Query<LangQuery>,
    Json(body): Json<Value>,
) -> AppResult<Json<Value>> {
    let lang = parse_lang_from_query_or_body(q.lang.as_deref(), &body);
    let (raw_snapshot, tree_plan, pob_code) = if let Some(raw) = extract_raw_pob_string(&body) {
        let (code, xml) = resolve_code_and_xml(raw)?;
        let parsed = parse_pob_xml_detailed(&xml, "PoB2", "pob")?;
        let tp = parsed.snapshot.tree_build.clone();
        let snap = serde_json::to_value(&parsed.snapshot)
            .map_err(|e| AppError::Internal(e.to_string()))?;
        (snap, tp, Some(code))
    } else if let Some(snap) = body.get("snapshot") {
        (snap.clone(), None, None)
    } else {
        return Err(AppError::BadRequest(
            "expected 'pobXml', 'code', or 'snapshot'".to_string(),
        ));
    };

    let normalized = normalize_build(&state.pack, &raw_snapshot, lang)?;
    let checks = precheck_build(&normalized, lang);
    let record = json!({
        "snapshot": normalized,
        "pob_code": pob_code,
    });
    let decorated = decorate_build_record(&state.pack, &record, lang)?;
    let decorated_snapshot = decorated
        .get("snapshot")
        .cloned()
        .unwrap_or_else(|| json!({}));

    Ok(Json(json!({
        "snapshot": decorated_snapshot,
        "checks": checks,
        "summary": summarize_checks(&checks),
        "tree_plan": tree_plan,
        "pob_code": pob_code,
    })))
}

/// `POST /api/v1/build/diagnose`
pub async fn build_diagnose(
    State(state): State<AppState>,
    Query(q): Query<LangQuery>,
    Json(body): Json<Value>,
) -> AppResult<Json<Value>> {
    let lang = parse_lang_from_query_or_body(q.lang.as_deref(), &body);
    let raw_snapshot = if let Some(raw) = extract_raw_pob_string(&body) {
        let (_, xml) = resolve_code_and_xml(raw)?;
        let parsed = parse_pob_xml_detailed(&xml, "PoB2", "pob")?;
        serde_json::to_value(&parsed.snapshot).map_err(|e| AppError::Internal(e.to_string()))?
    } else if let Some(snap) = body.get("snapshot") {
        snap.clone()
    } else {
        return Err(AppError::BadRequest(
            "expected 'pobXml', 'code', or 'snapshot'".to_string(),
        ));
    };

    let normalized = normalize_build(&state.pack, &raw_snapshot, lang)?;
    let checks = precheck_build(&normalized, lang);
    let summary = summarize_checks(&checks);
    Ok(Json(json!({
        "snapshot": normalized,
        "checks": checks,
        "summary": summary,
    })))
}

/// `POST /api/v1/pob/editor/inspect`
pub async fn pob_inspect(
    State(state): State<AppState>,
    Query(q): Query<LangQuery>,
    Json(body): Json<Value>,
) -> AppResult<Json<Value>> {
    let lang = parse_lang_from_query_or_body(q.lang.as_deref(), &body);
    let raw = extract_raw_pob_string(&body)
        .ok_or_else(|| AppError::BadRequest("missing 'code' / 'pobXml'".to_string()))?;
    let (code, xml) = resolve_code_and_xml(raw)?;
    let doc = XmlDocument::parse(&xml)?;
    let st = fields(&doc.root)?;
    let spare_list = spares(&doc.root)?;
    let parsed = parse_pob_xml_detailed(&xml, "PoB2", "pob")?;
    let raw_snap =
        serde_json::to_value(&parsed.snapshot).map_err(|e| AppError::Internal(e.to_string()))?;
    let normalized = normalize_build(&state.pack, &raw_snap, lang)?;

    let spare_json: Vec<Value> = spare_list
        .into_iter()
        .map(|(id, el)| {
            let text = el.direct_text();
            let parsed_item = parse_pob_item_text(&text);
            json!({
                "id": id,
                "name": parsed_item.name,
                "base_type": parsed_item.base_type,
                "rarity": parsed_item.rarity,
                "raw_text": text,
            })
        })
        .collect();

    Ok(Json(json!({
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
    })))
}

/// `POST /api/v1/pob/editor/preview`
pub async fn pob_preview(
    State(state): State<AppState>,
    Query(q): Query<LangQuery>,
    Json(body): Json<Value>,
) -> AppResult<Json<Value>> {
    let lang = parse_lang_from_query_or_body(q.lang.as_deref(), &body);
    let raw = extract_raw_pob_string(&body)
        .ok_or_else(|| AppError::BadRequest("missing 'code' / 'pobXml'".to_string()))?;
    let (code, _) = resolve_code_and_xml(raw)?;
    let op = parse_edit_op(&body)?;
    let (diff, changed) = preview_edit(&code, op, &state.pack, lang)?;
    Ok(Json(json!({
        "diff": diff,
        "changed": changed,
    })))
}

/// `POST /api/v1/pob/editor/edit`
pub async fn pob_edit(
    State(state): State<AppState>,
    Query(q): Query<LangQuery>,
    Json(body): Json<Value>,
) -> AppResult<Json<Value>> {
    let lang = parse_lang_from_query_or_body(q.lang.as_deref(), &body);
    let raw = extract_raw_pob_string(&body)
        .ok_or_else(|| AppError::BadRequest("missing 'code' / 'pobXml'".to_string()))?;
    let (code, _) = resolve_code_and_xml(raw)?;
    let op = parse_edit_op(&body)?;
    let outcome = execute_edit(&code, op, &state.pack, lang)?;
    Ok(Json(
        serde_json::to_value(outcome).map_err(|e| AppError::Internal(e.to_string()))?,
    ))
}

/// `POST /api/v1/pob/editor/export`
pub async fn pob_export(Json(body): Json<Value>) -> AppResult<Json<Value>> {
    let raw = extract_raw_pob_string(&body)
        .ok_or_else(|| AppError::BadRequest("missing 'code' / 'pobXml'".to_string()))?;
    let (code, xml) = resolve_code_and_xml(raw)?;
    Ok(Json(json!({
        "code": code,
        "xml": xml,
    })))
}

/// `POST /api/v1/pob/editor/apply-tree`
pub async fn pob_apply_tree(
    State(state): State<AppState>,
    Query(q): Query<LangQuery>,
    Json(body): Json<Value>,
) -> AppResult<Json<Value>> {
    let lang = parse_lang_from_query_or_body(q.lang.as_deref(), &body);
    let raw = extract_raw_pob_string(&body)
        .ok_or_else(|| AppError::BadRequest("missing 'code' / 'pobXml'".to_string()))?;
    let (code, xml) = resolve_code_and_xml(raw)?;
    let plan_val = body
        .get("plan")
        .or_else(|| body.get("tree"))
        .or_else(|| body.get("treePlan"))
        .ok_or_else(|| AppError::BadRequest("missing 'plan' / 'tree'".to_string()))?;
    let plan: TreePlan = serde_json::from_value(plan_val.clone())
        .map_err(|e| AppError::BadRequest(format!("invalid TreePlan: {e}")))?;

    let mut doc = XmlDocument::parse(&xml)?;
    let summary = apply_tree_with_pack(&mut doc.root, &plan, &state.pack)?;
    let outcome = execute_edit(&code, EditOp::Tree { plan }, &state.pack, lang)?;
    Ok(Json(json!({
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
    })))
}

/// `POST /api/v1/pob/editor/gear`
pub async fn pob_gear(
    State(state): State<AppState>,
    Query(q): Query<LangQuery>,
    Json(body): Json<Value>,
) -> AppResult<Json<Value>> {
    let lang = parse_lang_from_query_or_body(q.lang.as_deref(), &body);
    let raw = extract_raw_pob_string(&body)
        .ok_or_else(|| AppError::BadRequest("missing 'code' / 'pobXml'".to_string()))?;
    let (_, xml) = resolve_code_and_xml(raw)?;
    let doc = XmlDocument::parse(&xml)?;
    let st = fields(&doc.root)?;
    let slot_filter = body
        .get("slot")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let spare_list = spares(&doc.root)?;

    if let Some(target_slot) = slot_filter {
        let slot_entry = st
            .slots
            .iter()
            .find(|s| s.name == target_slot)
            .ok_or_else(|| AppError::NotFound(format!("slot not found: {target_slot}")))?;
        let item_by_id: std::collections::HashMap<String, String> = spare_list
            .iter()
            .map(|(id, el)| (id.clone(), el.direct_text()))
            .collect();
        let projected = if slot_entry.item.trim().is_empty() {
            None
        } else if let Some(item_text) = item_by_id.get(slot_entry.item.trim()) {
            Some(project_item_with_pack(item_text, &state.pack, lang)?)
        } else {
            None
        };
        let mut compatible_spares = Vec::new();
        for (id, el) in &spare_list {
            let text = el.direct_text();
            let parsed_item = parse_pob_item_text(&text);
            if spare_fits(&state.pack, target_slot, &parsed_item).unwrap_or(false) {
                compatible_spares.push(json!({
                    "id": id,
                    "name": parsed_item.name,
                    "base_type": parsed_item.base_type,
                    "rarity": parsed_item.rarity,
                }));
            }
        }
        return Ok(Json(json!({
            "slot": target_slot,
            "item_id": slot_entry.item,
            "projected": projected,
            "compatible_spares": compatible_spares,
        })));
    }

    Ok(Json(json!({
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
    })))
}

/// `POST /api/v1/pob/editor/gear-search`
pub async fn pob_gear_search(
    State(state): State<AppState>,
    Query(q): Query<LangQuery>,
    Json(body): Json<Value>,
) -> AppResult<Json<Value>> {
    let lang = parse_lang_from_query_or_body(q.lang.as_deref(), &body);
    let slot = body
        .get("slot")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::BadRequest("missing 'slot'".to_string()))?;
    let query = body
        .get("query")
        .or_else(|| body.get("q"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let rarity = body.get("rarity").and_then(Value::as_str).unwrap_or("");
    let offset = body.get("offset").and_then(Value::as_u64).unwrap_or(0) as usize;
    let page = search_items(&state.pack, slot, query, rarity, offset, lang)?;
    Ok(Json(
        serde_json::to_value(page).map_err(|e| AppError::Internal(e.to_string()))?,
    ))
}

/// `POST /api/v1/pob/editor/gear-mods`
pub async fn pob_gear_mods(
    State(state): State<AppState>,
    Query(q): Query<LangQuery>,
    Json(body): Json<Value>,
) -> AppResult<Json<Value>> {
    let lang = parse_lang_from_query_or_body(q.lang.as_deref(), &body);
    let slot = body
        .get("slot")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::BadRequest("missing 'slot'".to_string()))?;
    let item_id = body
        .get("itemId")
        .or_else(|| body.get("item_id"))
        .or_else(|| body.get("item"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::BadRequest("missing 'item_id'".to_string()))?;
    let query = body
        .get("query")
        .or_else(|| body.get("q"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let offset = body.get("offset").and_then(Value::as_u64).unwrap_or(0) as usize;
    let page = list_modifiers(&state.pack, slot, item_id, query, offset, lang)?;
    Ok(Json(
        serde_json::to_value(page).map_err(|e| AppError::Internal(e.to_string()))?,
    ))
}

/// `POST /api/v1/pob/editor/gem-search`
pub async fn pob_gem_search(
    State(state): State<AppState>,
    Query(q): Query<LangQuery>,
    Json(body): Json<Value>,
) -> AppResult<Json<Value>> {
    let lang = parse_lang_from_query_or_body(q.lang.as_deref(), &body);
    let query = body
        .get("query")
        .or_else(|| body.get("q"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let role_str = body
        .get("role")
        .and_then(Value::as_str)
        .unwrap_or("active")
        .trim()
        .to_ascii_lowercase();
    let role = match role_str.as_str() {
        "support" => GemRole::Support,
        "active" => GemRole::Active,
        other => {
            return Err(AppError::BadRequest(format!(
                "invalid gem role '{other}'; expected 'active' or 'support'"
            )));
        }
    };
    let offset = body.get("offset").and_then(Value::as_u64).unwrap_or(0) as usize;
    let page = search_pob_gems(&state.pack, lang, query, role, offset)?;
    Ok(Json(
        serde_json::to_value(page).map_err(|e| AppError::Internal(e.to_string()))?,
    ))
}
