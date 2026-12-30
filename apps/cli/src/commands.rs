//! CLI command handlers backed by `p2f-core`, `p2f-adapters`, and optional remote HTTP mode.

use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

use ed25519_dalek::VerifyingKey;
use p2f_adapters::backup::{
    apply_import, export_bundle, preview_import, ConflictMode, ConflictPolicy, ExportOptions,
};
use p2f_adapters::fetchers::{fetch_pobbin, fetch_wegame};
use p2f_adapters::import_legacy::import_legacy;
use p2f_adapters::packs::{
    verify_pack_dir, ActivePackPointer, SignedPackManifest, ACTIVE_POINTER_FILE,
    SIGNED_MANIFEST_FILE,
};
use p2f_adapters::secrets::{KeyringSecretsStore, PortableVaultStore, SecretsStore};
use p2f_adapters::ssrf::SsrfPolicy;
use p2f_adapters::user_store::UserStore;
use p2f_core::catalog::query::{
    list_metadata, query_catalog, rank_skills_by_level, search_mechanism, MechanismQuery,
    RankSkillsQuery,
};
use p2f_core::datapack::DataPack;
use p2f_core::diagnosis::precheck_snapshot;
use p2f_core::model::{CatalogKind, CheckSeverity, Lang, TreePlan};
use p2f_core::mods::probability::{calc_mod_probability, ModProbabilityInput};
use p2f_core::ninja::parse_ninja_build;
use p2f_core::pob::editor::{execute_edit, EditOp};
use p2f_core::pob::parser::{parse_pob_code, parse_pob_xml};
use p2f_core::timeless::{
    build_trade_batches, build_trade_url, inspect_seed, load_orig_nodes, load_timeless_meta,
    load_trade_config, sweep_seeds, InspectRequest, SweepRequest, TradeUrlRequest,
};
use p2f_core::tree::graph::load_passive_graph;
use p2f_core::tree::planner::{apply_planner_edit_with_graph, PlannerEditCmd};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::io_util::{read_arg_input, read_json_arg, resolve_pack_dir, split_keywords};
use crate::remote::remote_search;

/// Shared global runtime context parsed from top-level CLI flags.
pub struct GlobalCtx {
    pub data_dir: PathBuf,
    pub pack_override: Option<PathBuf>,
    pub lang: Lang,
    pub server: Option<String>,
    pub token: Option<String>,
}

impl GlobalCtx {
    pub fn resolve_pack_path(&self) -> Result<PathBuf, String> {
        resolve_pack_dir(&self.data_dir, self.pack_override.as_deref())
    }

    pub fn open_pack(&self) -> Result<DataPack, String> {
        let dir = self.resolve_pack_path()?;
        DataPack::open(&dir).map_err(|e| format!("failed to open DataPack '{}': {e}", dir.display()))
    }

    /// Load user unique tags from `<data_dir>/user.db` only if the database already exists.
    pub fn load_user_tags_if_present(&self) -> HashMap<String, Vec<String>> {
        let db = self.data_dir.join("user.db");
        if !db.is_file() {
            return HashMap::new();
        }
        UserStore::open(&db)
            .ok()
            .and_then(|s| s.get_unique_tags().ok())
            .map(|m| m.into_iter().collect())
            .unwrap_or_default()
    }

    pub fn user_db_path(&self) -> PathBuf {
        self.data_dir.join("user.db")
    }
}

/// Normalize a user-supplied catalog kind alias to `(canonical_name, Option<CatalogKind>)`.
fn parse_catalog_kind(raw: &str) -> Result<(&'static str, Option<CatalogKind>), String> {
    let norm = raw.trim().to_ascii_lowercase().replace('-', "_");
    match norm.as_str() {
        "metadata" | "meta" => Ok(("metadata", None)),
        "mods" | "mod" => Ok(("mods", Some(CatalogKind::Mods))),
        "uniques" | "unique" => Ok(("uniques", Some(CatalogKind::Uniques))),
        "bases" | "base" => Ok(("bases", Some(CatalogKind::Bases))),
        "skills" | "skill" => Ok(("skills", Some(CatalogKind::Skills))),
        "vaal_enchants" | "vaal_enchant" => Ok(("vaal_enchants", Some(CatalogKind::VaalEnchants))),
        "monster_mods" | "monster_mod" => Ok(("monster_mods", Some(CatalogKind::MonsterMods))),
        "anoints" | "anoint" => Ok(("anoints", Some(CatalogKind::Anoints))),
        "ascendancies" | "ascendancy" => Ok(("ascendancies", Some(CatalogKind::Ascendancies))),
        "bosses" | "boss" => Ok(("bosses", Some(CatalogKind::Bosses))),
        "crafting" | "craft" => Ok(("crafting", Some(CatalogKind::Crafting))),
        "constants" | "constant" => Ok(("constants", Some(CatalogKind::Constants))),
        "keywords" | "keyword" => Ok(("keywords", Some(CatalogKind::Keywords))),
        "socketables" | "socketable" => Ok(("socketables", Some(CatalogKind::Socketables))),
        "atlas_tree" | "atlas" | "atlas_passives" => {
            Ok(("atlas_tree", Some(CatalogKind::AtlasTree)))
        }
        "monster_stats" | "monster_stat" => Ok(("monster_stats", Some(CatalogKind::MonsterStats))),
        "spectres" | "spectre" => Ok(("spectres", Some(CatalogKind::Spectres))),
        "catalysts" | "catalyst" => Ok(("catalysts", Some(CatalogKind::Catalysts))),
        "quest_rewards" | "quest_reward" => Ok(("quest_rewards", Some(CatalogKind::QuestRewards))),
        "waystones" | "waystone" => Ok(("waystones", Some(CatalogKind::Waystones))),
        other => Err(format!(
            "unsupported catalog kind '{other}'. Valid kinds: metadata, mods, uniques, bases, skills, vaal_enchants, monster_mods, anoints, ascendancies, bosses, crafting, constants, keywords, socketables, atlas_tree, monster_stats, spectres, catalysts, quest_rewards, waystones"
        )),
    }
}

pub async fn cmd_query(
    ctx: &GlobalCtx,
    kind_raw: &str,
    q: Option<&str>,
    limit: Option<usize>,
    cat: Option<&str>,
) -> Result<Value, String> {
    let (canonical, maybe_kind) = parse_catalog_kind(kind_raw)?;

    if let Some(server) = ctx.server.as_deref().filter(|s| !s.trim().is_empty()) {
        return remote_search(
            server,
            ctx.token.as_deref(),
            canonical,
            ctx.lang,
            q,
            limit,
            cat,
        )
        .await;
    }

    let pack = ctx.open_pack()?;
    let user_tags = ctx.load_user_tags_if_present();

    let Some(kind) = maybe_kind else {
        return list_metadata(&pack, ctx.lang, &user_tags).map_err(|e| e.to_string());
    };

    let params = build_query_params(kind, q, limit, cat);
    query_catalog(&pack, kind, ctx.lang, &params, &user_tags).map_err(|e| e.to_string())
}

fn build_query_params(
    kind: CatalogKind,
    q: Option<&str>,
    limit: Option<usize>,
    cat: Option<&str>,
) -> Value {
    let mut map = serde_json::Map::new();
    let q_trimmed = q.map(str::trim).filter(|s| !s.is_empty());
    let cat_trimmed = cat.map(str::trim).filter(|s| !s.is_empty());

    match kind {
        CatalogKind::Keywords => {
            if let Some(text) = q_trimmed {
                map.insert("query".to_string(), json!(text));
            }
            if let Some(lim) = limit {
                map.insert("limit".to_string(), json!(lim));
            }
        }
        CatalogKind::Ascendancies => {
            if let Some(text) = q_trimmed.or(cat_trimmed) {
                map.insert("name".to_string(), json!(text));
            }
        }
        CatalogKind::MonsterStats => {
            if let Some(text) = q_trimmed {
                if let Ok(lvl) = text.parse::<i64>() {
                    map.insert("level".to_string(), json!(lvl));
                }
            }
        }
        CatalogKind::Socketables => {
            if let Some(text) = q_trimmed {
                map.insert("keywords".to_string(), json!(split_keywords(text)));
            }
            if let Some(c) = cat_trimmed {
                map.insert("slot".to_string(), json!(c));
            }
            if let Some(lim) = limit {
                map.insert("limit".to_string(), json!(lim));
            }
        }
        CatalogKind::Uniques => {
            if let Some(text) = q_trimmed {
                map.insert("keywords".to_string(), json!(split_keywords(text)));
            }
            if let Some(c) = cat_trimmed {
                map.insert("item_class".to_string(), json!(c));
            }
            if let Some(lim) = limit {
                map.insert("limit".to_string(), json!(lim));
            }
        }
        CatalogKind::MonsterMods => {
            if let Some(text) = q_trimmed {
                map.insert("keywords".to_string(), json!(split_keywords(text)));
            }
            if let Some(c) = cat_trimmed {
                map.insert("mod_type".to_string(), json!(c));
            }
            if let Some(lim) = limit {
                map.insert("limit".to_string(), json!(lim));
            }
        }
        CatalogKind::AtlasTree => {
            if let Some(text) = q_trimmed {
                map.insert("keywords".to_string(), json!(split_keywords(text)));
            }
            if let Some(c) = cat_trimmed {
                map.insert("node_type".to_string(), json!(c));
            }
            if let Some(lim) = limit {
                map.insert("limit".to_string(), json!(lim));
            }
        }
        CatalogKind::Waystones => {
            if let Some(text) = q_trimmed {
                map.insert("keywords".to_string(), json!(split_keywords(text)));
            }
            if let Some(c) = cat_trimmed {
                map.insert("section".to_string(), json!(c));
            }
            if let Some(lim) = limit {
                map.insert("limit".to_string(), json!(lim));
            }
        }
        CatalogKind::Catalysts => {
            if let Some(text) = q_trimmed {
                map.insert("keywords".to_string(), json!(split_keywords(text)));
            }
            if let Some(lim) = limit {
                map.insert("limit".to_string(), json!(lim));
            }
        }
        _ => {
            if let Some(text) = q_trimmed {
                map.insert("keywords".to_string(), json!(split_keywords(text)));
            }
            if let Some(c) = cat_trimmed {
                map.insert("category".to_string(), json!(c));
            }
            if let Some(lim) = limit {
                map.insert("limit".to_string(), json!(lim));
            }
        }
    }

    Value::Object(map)
}

pub fn cmd_calc_prob(ctx: &GlobalCtx, args_raw: &str) -> Result<Value, String> {
    let val = read_json_arg(args_raw)?;
    let input: ModProbabilityInput = serde_json::from_value(val)
        .map_err(|e| format!("invalid calc prob args: {e}"))?;
    let pack = ctx.open_pack()?;
    let res = calc_mod_probability(&pack, ctx.lang, &input).map_err(|e| e.to_string())?;
    serde_json::to_value(res).map_err(|e| e.to_string())
}

pub fn cmd_calc_mechanism(
    ctx: &GlobalCtx,
    q: &str,
    goal: Option<&str>,
    scope: &str,
) -> Result<Value, String> {
    let pack = ctx.open_pack()?;
    let user_tags = ctx.load_user_tags_if_present();
    let req = MechanismQuery {
        core_stat: q.to_string(),
        goal: goal.map(str::to_string),
        scope: scope.to_string(),
        limit_uniques: 35,
        limit_mods: 40,
        limit_skills: 40,
    };
    search_mechanism(&pack, ctx.lang, &req, &user_tags).map_err(|e| e.to_string())
}

pub fn cmd_calc_rank_skills(
    ctx: &GlobalCtx,
    q: Option<&str>,
    level: u32,
    metric: &str,
    top_n: usize,
) -> Result<Value, String> {
    let pack = ctx.open_pack()?;
    let req = RankSkillsQuery {
        level,
        metric: metric.to_string(),
        tag_filter: q.map(str::trim).filter(|s| !s.is_empty()).map(str::to_string),
        top_n,
    };
    rank_skills_by_level(&pack, ctx.lang, &req).map_err(|e| e.to_string())
}

pub fn cmd_tree_path(
    ctx: &GlobalCtx,
    targets_csv: &str,
    class_opt: Option<&str>,
) -> Result<Value, String> {
    let targets: Vec<String> = targets_csv
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect();
    if targets.is_empty() {
        return Err("at least one target node is required in --targets".to_string());
    }

    let pack = ctx.open_pack()?;
    let graph = load_passive_graph(&pack, ctx.lang).map_err(|e| e.to_string())?;
    let start = class_opt
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Witch");
    let refs: Vec<&str> = targets.iter().map(String::as_str).collect();
    let res = graph.shortest_passive_path(start, &refs);
    serde_json::to_value(res).map_err(|e| e.to_string())
}

pub fn cmd_tree_edit(ctx: &GlobalCtx, in_raw: &str, op_raw: &str) -> Result<Value, String> {
    let tree_val = read_json_arg(in_raw)?;
    let plan: TreePlan = serde_json::from_value(tree_val)
        .map_err(|e| format!("invalid TreePlan JSON: {e}"))?;
    let op_val = read_json_arg(op_raw)?;
    let cmd: PlannerEditCmd = serde_json::from_value(op_val)
        .map_err(|e| format!("invalid PlannerEditCmd JSON: {e}"))?;
    let pack = ctx.open_pack()?;
    let graph = load_passive_graph(&pack, ctx.lang).map_err(|e| e.to_string())?;
    let outcome = apply_planner_edit_with_graph(&plan, &cmd, &graph, ctx.lang);
    serde_json::to_value(outcome).map_err(|e| e.to_string())
}

fn resolve_jewel_type_id(
    meta: &p2f_core::timeless::TimelessMeta,
    raw: &str,
) -> Result<u32, String> {
    let trimmed = raw.trim();
    if let Ok(id) = trimmed.parse::<u32>() {
        return Ok(id);
    }
    let low = trimmed.to_ascii_lowercase().replace('-', "_");
    for j in &meta.jewel_types {
        if j.slug.to_ascii_lowercase().replace('-', "_") == low
            || j.name.en.to_ascii_lowercase() == low
            || j.name.zh == trimmed
            || j.name.tw == trimmed
        {
            return Ok(j.id);
        }
    }
    match low.as_str() {
        "ht" | "heroic" | "heroic_tragedy" => {
            if let Some(j) = meta
                .jewel_types
                .iter()
                .find(|j| j.name.en.to_ascii_lowercase().contains("heroic"))
            {
                return Ok(j.id);
            }
        }
        "uh" | "undying" | "undying_hate" => {
            if let Some(j) = meta
                .jewel_types
                .iter()
                .find(|j| j.name.en.to_ascii_lowercase().contains("undying"))
            {
                return Ok(j.id);
            }
        }
        _ => {}
    }
    Err(format!("unknown timeless jewel identifier '{raw}'"))
}

pub fn cmd_timeless_inspect(
    ctx: &GlobalCtx,
    jewel: &str,
    seed: u32,
    socket: u32,
    conqueror: Option<&str>,
    override1: Option<&str>,
    override2: Option<&str>,
) -> Result<Value, String> {
    let pack = ctx.open_pack()?;
    let meta = load_timeless_meta(&pack).map_err(|e| e.to_string())?;
    let jewel_type = resolve_jewel_type_id(&meta, jewel)?;
    let orig_nodes = load_orig_nodes(&pack, ctx.lang).ok();
    let req = InspectRequest {
        jewel_type,
        seed,
        socket_id: socket,
        conqueror: conqueror.unwrap_or("").to_string(),
        override1: override1.unwrap_or("").to_string(),
        override2: override2.unwrap_or("").to_string(),
        lang: ctx.lang,
    };
    let res = inspect_seed(&meta, &req, orig_nodes.as_ref()).map_err(|e| e.to_string())?;
    serde_json::to_value(res).map_err(|e| e.to_string())
}

pub fn cmd_timeless_sweep(ctx: &GlobalCtx, req_raw: &str) -> Result<Value, String> {
    let val = read_json_arg(req_raw)?;
    let req: SweepRequest = serde_json::from_value(val)
        .map_err(|e| format!("invalid timeless sweep request: {e}"))?;
    let pack = ctx.open_pack()?;
    let meta = load_timeless_meta(&pack).map_err(|e| e.to_string())?;
    let res = sweep_seeds(&meta, &req, None, None).map_err(|e| e.to_string())?;
    serde_json::to_value(res).map_err(|e| e.to_string())
}

pub fn cmd_timeless_trade_url(ctx: &GlobalCtx, req_raw: &str) -> Result<Value, String> {
    let val = read_json_arg(req_raw)?;
    let req: TradeUrlRequest = serde_json::from_value(val)
        .map_err(|e| format!("invalid timeless trade-url request: {e}"))?;
    let pack = ctx.open_pack()?;
    let meta = load_timeless_meta(&pack).map_err(|e| e.to_string())?;
    let cfg = load_trade_config(&pack).map_err(|e| e.to_string())?;
    let url = build_trade_url(&meta, &cfg, &req).map_err(|e| e.to_string())?;
    let batches = build_trade_batches(&meta, &cfg, &req).map_err(|e| e.to_string())?;
    Ok(json!({
        "url": url,
        "batches": batches,
    }))
}

fn parse_pob_input_to_snapshot(raw: &str) -> Result<p2f_core::model::BuildSnapshot, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("empty PoB input".to_string());
    }
    if trimmed.starts_with('<') {
        parse_pob_xml(trimmed, "PoB2 XML", "cli").map_err(|e| e.to_string())
    } else {
        parse_pob_code(trimmed, "PoB2", "cli").map_err(|e| e.to_string())
    }
}

pub fn cmd_pob_inspect(input_raw: &str) -> Result<Value, String> {
    let text = read_arg_input(input_raw)?;
    let snap = parse_pob_input_to_snapshot(&text)?;
    serde_json::to_value(snap).map_err(|e| e.to_string())
}

pub fn cmd_pob_edit(ctx: &GlobalCtx, in_raw: &str, op_raw: &str) -> Result<Value, String> {
    let code_text = read_arg_input(in_raw)?;
    let code = code_text.trim();
    let op_val = read_json_arg(op_raw)?;
    let op: EditOp = serde_json::from_value(op_val)
        .map_err(|e| format!("invalid PoB EditOp JSON: {e}"))?;
    let pack = ctx.open_pack()?;
    let outcome = execute_edit(code, op, &pack, ctx.lang).map_err(|e| e.to_string())?;
    serde_json::to_value(outcome).map_err(|e| e.to_string())
}

pub fn cmd_pob_diagnose(ctx: &GlobalCtx, input_raw: &str) -> Result<Value, String> {
    let text = read_arg_input(input_raw)?;
    let snap = parse_pob_input_to_snapshot(&text)?;
    let checks = precheck_snapshot(&snap, ctx.lang);
    let mut ok = 0usize;
    let mut info = 0usize;
    let mut warn = 0usize;
    let mut error = 0usize;
    for c in &checks {
        match c.severity {
            CheckSeverity::Ok => ok += 1,
            CheckSeverity::Info => info += 1,
            CheckSeverity::Warn => warn += 1,
            CheckSeverity::Error => error += 1,
        }
    }
    Ok(json!({
        "character_name": snap.character_name,
        "class_name": snap.class_name,
        "ascendancy": snap.ascendancy,
        "level": snap.level,
        "stats_stale": snap.stats_stale,
        "checks": checks,
        "summary": {
            "ok": ok,
            "info": info,
            "warn": warn,
            "error": error,
        }
    }))
}

pub async fn cmd_pob_import(ctx: &GlobalCtx, input_raw: &str) -> Result<Value, String> {
    let text = read_arg_input(input_raw)?;
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Err("empty import input".to_string());
    }

    if trimmed.starts_with('{') {
        let pack = ctx.open_pack()?;
        let outcome = parse_ninja_build(trimmed, &pack, ctx.lang).map_err(|e| e.to_string())?;
        return serde_json::to_value(outcome).map_err(|e| e.to_string());
    }

    if trimmed.starts_with('<') {
        let snap = parse_pob_xml(trimmed, "PoB2 XML", "cli").map_err(|e| e.to_string())?;
        return serde_json::to_value(snap).map_err(|e| e.to_string());
    }

    let low = trimmed.to_ascii_lowercase();
    if low.contains("pobb.in") {
        let ssrf = SsrfPolicy::default();
        let code = fetch_pobbin(trimmed, None, &ssrf)
            .await
            .map_err(|e| e.to_string())?;
        let snap = parse_pob_code(&code, "pobb.in", trimmed).map_err(|e| e.to_string())?;
        return Ok(json!({
            "source": "pobbin",
            "pob_code": code,
            "snapshot": snap,
        }));
    }

    if low.contains("wegame.com.cn") || low.contains("share_code=") || low.contains("sharecode=") {
        let ssrf = SsrfPolicy::default();
        let res = fetch_wegame(trimmed, None, &ssrf)
            .await
            .map_err(|e| e.to_string())?;
        return serde_json::to_value(res).map_err(|e| e.to_string());
    }

    let snap = parse_pob_code(trimmed, "PoB2", "cli").map_err(|e| e.to_string())?;
    serde_json::to_value(snap).map_err(|e| e.to_string())
}

pub fn cmd_pack_status(ctx: &GlobalCtx) -> Result<Value, String> {
    let pointer_path = ctx.data_dir.join("packs").join(ACTIVE_POINTER_FILE);
    let active_pointer: Option<ActivePackPointer> = pointer_path
        .is_file()
        .then(|| fs::read(&pointer_path).ok())
        .flatten()
        .and_then(|b| serde_json::from_slice(&b).ok());

    let pack_dir = ctx.resolve_pack_path()?;
    let pack = DataPack::open(&pack_dir)
        .map_err(|e| format!("failed to open DataPack '{}': {e}", pack_dir.display()))?;
    let langs: Vec<&'static str> = [Lang::Zh, Lang::En, Lang::Tw]
        .into_iter()
        .filter(|l| pack.has_lang(*l))
        .map(Lang::as_str)
        .collect();
    let has_signed_manifest = pack_dir.join(SIGNED_MANIFEST_FILE).is_file();
    let metadata = list_metadata(&pack, ctx.lang, &HashMap::new()).ok();

    Ok(json!({
        "data_dir": ctx.data_dir.display().to_string(),
        "pack_dir": pack_dir.display().to_string(),
        "data_version": pack.data_version(),
        "schema_version": pack.schema_version(),
        "langs": langs,
        "has_signed_manifest": has_signed_manifest,
        "active_pointer": active_pointer,
        "counts": metadata.as_ref().and_then(|m| m.get("counts")).cloned(),
    }))
}

pub fn cmd_pack_verify(
    ctx: &GlobalCtx,
    dir_opt: Option<&Path>,
    pubkey_hex_opt: Option<&str>,
) -> Result<Value, String> {
    let pack_dir = match dir_opt {
        Some(d) => d.to_path_buf(),
        None => ctx.resolve_pack_path()?,
    };
    if !pack_dir.is_dir() {
        return Err(format!(
            "pack directory does not exist: '{}'",
            pack_dir.display()
        ));
    }

    let signed_path = pack_dir.join(SIGNED_MANIFEST_FILE);
    let mut signature_verified = false;
    let mut signed_pack_id: Option<String> = None;

    if signed_path.is_file() {
        if let Some(pk_hex) = pubkey_hex_opt
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let pk_bytes = hex::decode(pk_hex)
                .map_err(|e| format!("invalid Ed25519 verifying key hex: {e}"))?;
            let pk_arr: [u8; 32] = pk_bytes
                .try_into()
                .map_err(|_| "Ed25519 verifying key must be 32 bytes".to_string())?;
            let verifying_key = VerifyingKey::from_bytes(&pk_arr)
                .map_err(|e| format!("invalid Ed25519 verifying key: {e}"))?;
            let raw = fs::read(&signed_path)
                .map_err(|e| format!("failed to read '{}': {e}", signed_path.display()))?;
            let signed: SignedPackManifest = serde_json::from_slice(&raw)
                .map_err(|e| format!("invalid signed manifest JSON: {e}"))?;
            let manifest = verify_pack_dir(&pack_dir, &signed, &verifying_key)
                .map_err(|e| e.to_string())?;
            signature_verified = true;
            signed_pack_id = Some(manifest.pack_id);
        }
    }

    let pack = DataPack::open(&pack_dir)
        .map_err(|e| format!("failed to open DataPack '{}': {e}", pack_dir.display()))?;

    let core_check: String = pack
        .with_conn(None, |conn| {
            let res: String = conn.query_row("PRAGMA quick_check", [], |r| r.get(0))?;
            Ok(res)
        })
        .map_err(|e| e.to_string())?;
    if core_check != "ok" {
        return Err(format!("core.sqlite integrity check failed: {core_check}"));
    }

    let mut integrity_checks = BTreeMap::new();
    integrity_checks.insert("core.sqlite".to_string(), core_check);

    let mut langs = Vec::new();
    for lang in [Lang::Zh, Lang::En, Lang::Tw] {
        if pack.has_lang(lang) {
            let check: String = pack
                .with_conn(Some(lang), |conn| {
                    let res: String = conn.query_row("PRAGMA lang.quick_check", [], |r| r.get(0))?;
                    Ok(res)
                })
                .map_err(|e| e.to_string())?;
            let fname = format!("lang-{}.sqlite", lang.as_str());
            if check != "ok" {
                return Err(format!("{fname} integrity check failed: {check}"));
            }
            integrity_checks.insert(fname, check);
            langs.push(lang.as_str());
        }
    }

    let media_manifest = pack_dir.join("media-manifest.json");
    if media_manifest.is_file() {
        let raw = fs::read_to_string(&media_manifest)
            .map_err(|e| format!("failed to read media-manifest.json: {e}"))?;
        let _: Value = serde_json::from_str(&raw)
            .map_err(|e| format!("invalid media-manifest.json: {e}"))?;
    }

    let mut files = Vec::new();
    for entry in fs::read_dir(&pack_dir).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let ft = entry.file_type().map_err(|e| e.to_string())?;
        if ft.is_file() {
            let path = entry.path();
            let (sha256, size) = sha256_file(&path)?;
            files.push(json!({
                "name": entry.file_name().to_string_lossy(),
                "size": size,
                "sha256": sha256,
            }));
        }
    }
    files.sort_by(|a, b| {
        a.get("name")
            .and_then(Value::as_str)
            .cmp(&b.get("name").and_then(Value::as_str))
    });

    Ok(json!({
        "ok": true,
        "pack_dir": pack_dir.display().to_string(),
        "data_version": pack.data_version(),
        "schema_version": pack.schema_version(),
        "langs": langs,
        "has_signed_manifest": signed_path.is_file(),
        "signature_verified": signature_verified,
        "signed_pack_id": signed_pack_id,
        "integrity_checks": integrity_checks,
        "files": files,
    }))
}

fn sha256_file(path: &Path) -> Result<(String, u64), String> {
    let mut f = fs::File::open(path).map_err(|e| format!("open '{}': {e}", path.display()))?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    let mut total = 0u64;
    loop {
        let n = f
            .read(&mut buf)
            .map_err(|e| format!("read '{}': {e}", path.display()))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        total += n as u64;
    }
    Ok((hex::encode(hasher.finalize()), total))
}

fn open_secrets_store(
    data_dir: &Path,
    passphrase: Option<&str>,
) -> Result<Box<dyn SecretsStore>, String> {
    let vault_path = data_dir.join("vault.enc");
    if vault_path.is_file() {
        let pass = passphrase
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "vault.enc exists; supply passphrase via --passphrase-env".to_string())?;
        let store = PortableVaultStore::open_or_create(&vault_path, pass)
            .map_err(|e| e.to_string())?;
        return Ok(Box::new(store));
    }
    Ok(Box::new(KeyringSecretsStore::for_data_dir(data_dir)))
}

fn read_passphrase_from_env(var_name: Option<&str>) -> Result<Option<String>, String> {
    let Some(name) = var_name.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    let val = std::env::var(name)
        .map_err(|_| format!("environment variable '{name}' is not set"))?;
    if val.is_empty() {
        return Err(format!("environment variable '{name}' is empty"));
    }
    Ok(Some(val))
}

pub fn cmd_backup_export(
    ctx: &GlobalCtx,
    out_zip: &Path,
    include_secrets: bool,
    passphrase_env: Option<&str>,
) -> Result<Value, String> {
    fs::create_dir_all(&ctx.data_dir).map_err(|e| e.to_string())?;
    let store = UserStore::open(&ctx.user_db_path()).map_err(|e| e.to_string())?;
    let env_name = if include_secrets && passphrase_env.is_none() {
        Some("P2F_BACKUP_PASSPHRASE")
    } else {
        passphrase_env
    };
    let passphrase = read_passphrase_from_env(env_name)?;
    if include_secrets && passphrase.is_none() {
        return Err("--include-secrets requires a passphrase via --passphrase-env".to_string());
    }
    let data_version = ctx
        .open_pack()
        .ok()
        .map(|p| p.data_version().to_string());

    let secrets_box = if include_secrets {
        Some(open_secrets_store(&ctx.data_dir, passphrase.as_deref())?)
    } else {
        None
    };

    let opts = ExportOptions {
        source_app: "cli".to_string(),
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        data_version,
        include_secrets,
        secrets_passphrase: passphrase,
        ..ExportOptions::default()
    };

    let manifest = export_bundle(
        &store,
        secrets_box.as_deref(),
        out_zip,
        &opts,
    )
    .map_err(|e| e.to_string())?;

    Ok(json!({
        "ok": true,
        "output_zip": out_zip.display().to_string(),
        "manifest": manifest,
    }))
}

fn parse_conflict_mode(raw: &str) -> Result<ConflictMode, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "skip" => Ok(ConflictMode::Skip),
        "overwrite" => Ok(ConflictMode::Overwrite),
        "keep_both" | "keep-both" => Ok(ConflictMode::KeepBoth),
        "merge_union" | "merge-union" => Ok(ConflictMode::MergeUnion),
        other => Err(format!(
            "unsupported conflict mode '{other}' (expected skip|overwrite|keep_both|merge_union)"
        )),
    }
}

pub fn cmd_backup_import(
    ctx: &GlobalCtx,
    zip_path: &Path,
    dry_run: bool,
    conflict: &str,
    passphrase_env: Option<&str>,
) -> Result<Value, String> {
    let mode = parse_conflict_mode(conflict)?;
    fs::create_dir_all(&ctx.data_dir).map_err(|e| e.to_string())?;
    let store = UserStore::open(&ctx.user_db_path()).map_err(|e| e.to_string())?;

    if dry_run {
        let preview = preview_import(zip_path, &store).map_err(|e| e.to_string())?;
        return serde_json::to_value(preview).map_err(|e| e.to_string());
    }

    let passphrase = read_passphrase_from_env(passphrase_env)?;
    let secrets_box = passphrase
        .as_deref()
        .map(|p| open_secrets_store(&ctx.data_dir, Some(p)))
        .transpose()?;

    let item_mode = if matches!(mode, ConflictMode::MergeUnion) {
        ConflictMode::KeepBoth
    } else {
        mode
    };
    let policy = ConflictPolicy {
        builds: item_mode,
        trees: item_mode,
        conversations: item_mode,
        settings: if matches!(mode, ConflictMode::MergeUnion) {
            ConflictMode::Overwrite
        } else {
            mode
        },
        unique_tags: mode,
        custom_logic: item_mode,
    };

    let report = apply_import(
        zip_path,
        &store,
        secrets_box.as_deref(),
        &policy,
        passphrase.as_deref(),
    )
    .map_err(|e| e.to_string())?;

    serde_json::to_value(report).map_err(|e| e.to_string())
}

pub fn cmd_import_legacy(
    userdata: &Path,
    browser: Option<&Path>,
    out_zip: &Path,
) -> Result<Value, String> {
    let report = import_legacy(userdata, browser, out_zip).map_err(|e| e.to_string())?;
    serde_json::to_value(report).map_err(|e| e.to_string())
}
