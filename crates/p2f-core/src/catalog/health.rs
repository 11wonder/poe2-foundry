//! Structural and referential integrity health checks for compiled DataPacks.
//!
//! Port of upstream `data_health.py` adapted to the read-only SQLite DataPack schema
//! (`core.sqlite` + present `lang-{zh,en,tw}.sqlite` packs).

use std::collections::{BTreeMap, HashSet};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::datapack::DataPack;
use crate::model::Lang;
use crate::Result;

const MIN_COUNTS: &[(&str, usize, &str)] = &[
    ("mods_core", 15_000, "装备词缀"),
    ("uniques_core", 400, "暗金装备"),
    ("skills_core", 900, "技能宝石"),
    ("keywords_core", 700, "机制词条"),
    ("passive_nodes", 4_500, "天赋节点"),
    ("anoints_core", 800, "涂油配方"),
    ("ascendancies_core", 20, "升华职业"),
    ("spectres_core", 700, "灵体/野兽"),
];

const CORE_TABLES: &[&str] = &[
    "anoints_core",
    "ascendancies_core",
    "atlas_tree_core",
    "bases_core",
    "bosses_core",
    "catalysts_core",
    "constants_core",
    "crafting_core",
    "keywords_core",
    "meta",
    "mod_templates",
    "mods_core",
    "monster_mods_core",
    "monster_stats_core",
    "passive_edges",
    "passive_groups",
    "passive_meta",
    "passive_nodes",
    "pob_gem_ids",
    "quest_rewards_core",
    "skills_core",
    "slug_map",
    "socketables_core",
    "spectres_core",
    "timeless_meta",
    "trade_config",
    "uniques_core",
    "vaal_enchants_core",
    "waystones_core",
];

const OFF_TREE_TYPES: &[&str] = &["升华天赋", "升华起点", "专精", "Ascendancy", "Ascendancy Start", "Mastery"];
const UNREACHABLE_TOLERANCE: f64 = 0.01;
const MIN_NINJA_ID_COVERAGE: f64 = 0.90;

/// Severity level for a DataPack health finding.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum HealthLevel {
    Error,
    Warn,
}

/// Single structural or referential finding from `check_datapack_health`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HealthIssue {
    pub code: String,
    pub level: HealthLevel,
    pub message: String,
}

/// Per-language SQLite pack statistics.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LangHealthReport {
    pub lang: Lang,
    pub record_count: usize,
    pub fts_count: usize,
    pub en_locale_template_count: usize,
    pub doc_count: usize,
    pub entity_counts: BTreeMap<String, usize>,
}

/// Full DataPack integrity report.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct HealthReport {
    pub ok: bool,
    pub data_version: String,
    pub schema_version: u32,
    pub core_counts: BTreeMap<String, usize>,
    pub passive_total: usize,
    pub passive_with_ninja_id: usize,
    pub ninja_id_coverage: f64,
    pub lang_reports: Vec<LangHealthReport>,
    pub issues: Vec<HealthIssue>,
}

fn err_issue(code: impl Into<String>, message: impl Into<String>) -> HealthIssue {
    HealthIssue {
        code: code.into(),
        level: HealthLevel::Error,
        message: message.into(),
    }
}

fn warn_issue(code: impl Into<String>, message: impl Into<String>) -> HealthIssue {
    HealthIssue {
        code: code.into(),
        level: HealthLevel::Warn,
        message: message.into(),
    }
}

/// Run structural, scale, graph, `ninja_id` coverage, and per-language integrity checks
/// on a compiled `DataPack`.
pub fn check_datapack_health(pack: &DataPack) -> Result<HealthReport> {
    let mut issues: Vec<HealthIssue> = Vec::new();
    let mut core_counts: BTreeMap<String, usize> = BTreeMap::new();
    let mut passive_total: usize = 0;
    let mut passive_with_ninja_id: usize = 0;

    pack.with_conn(None, |conn| {
        let mut present_tables: HashSet<String> = HashSet::new();
        {
            let mut stmt =
                conn.prepare("SELECT name FROM sqlite_master WHERE type = 'table'")?;
            let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
            for r in rows {
                present_tables.insert(r?);
            }
        }

        for &table in CORE_TABLES {
            if !present_tables.contains(table) {
                issues.push(err_issue(
                    "core.missing_table",
                    format!("core.sqlite is missing required table '{table}'"),
                ));
                continue;
            }
            let cnt: i64 =
                conn.query_row(&format!("SELECT COUNT(*) FROM \"{table}\""), [], |r| r.get(0))?;
            core_counts.insert(table.to_string(), cnt.max(0) as usize);
        }

        for &(table, min_count, label) in MIN_COUNTS {
            let actual = core_counts.get(table).copied().unwrap_or(0);
            if actual < min_count {
                issues.push(warn_issue(
                    format!("scale.{table}"),
                    format!("{label} ({table}) has only {actual} rows, below expected {min_count}"),
                ));
            }
        }

        // Check mods_core text completeness.
        if present_tables.contains("mods_core") {
            let empty_text: i64 = conn.query_row(
                "SELECT COUNT(*) FROM mods_core WHERE text IS NULL OR TRIM(text) = ''",
                [],
                |r| r.get(0),
            )?;
            if empty_text > 0 {
                issues.push(err_issue(
                    "mod.empty_text",
                    format!("mods_core has {empty_text} rows with empty text"),
                ));
            }
            let null_weight: i64 = conn.query_row(
                "SELECT COUNT(*) FROM mods_core WHERE weight IS NULL",
                [],
                |r| r.get(0),
            )?;
            if null_weight > 0 {
                issues.push(err_issue(
                    "mod.weight_null",
                    format!("mods_core has {null_weight} rows with NULL weight"),
                ));
            }
        }

        // Check uniques_core identity.
        if present_tables.contains("uniques_core") {
            let bad_uniques: i64 = conn.query_row(
                "SELECT COUNT(*) FROM uniques_core WHERE slug IS NULL OR TRIM(slug) = '' OR name IS NULL OR TRIM(name) = ''",
                [],
                |r| r.get(0),
            )?;
            if bad_uniques > 0 {
                issues.push(err_issue(
                    "unique.missing_identity",
                    format!("uniques_core has {bad_uniques} rows missing slug or name"),
                ));
            }
        }

        // Check skills_core identity.
        if present_tables.contains("skills_core") {
            let bad_skills: i64 = conn.query_row(
                "SELECT COUNT(*) FROM skills_core WHERE slug IS NULL OR TRIM(slug) = ''",
                [],
                |r| r.get(0),
            )?;
            if bad_skills > 0 {
                issues.push(err_issue(
                    "skill.missing_slug",
                    format!("skills_core has {bad_skills} rows missing slug"),
                ));
            }
        }

        // Check passive_nodes ninja_id coverage and graph integrity.
        if present_tables.contains("passive_nodes") && present_tables.contains("passive_edges") {
            let (tot, with_nid): (i64, i64) = conn.query_row(
                "SELECT COUNT(*), COUNT(CASE WHEN ninja_id IS NOT NULL AND TRIM(ninja_id) != '' THEN 1 END) FROM passive_nodes",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?;
            passive_total = tot.max(0) as usize;
            passive_with_ninja_id = with_nid.max(0) as usize;
            let coverage = if passive_total > 0 {
                passive_with_ninja_id as f64 / passive_total as f64
            } else {
                0.0
            };
            if coverage < MIN_NINJA_ID_COVERAGE {
                issues.push(warn_issue(
                    "passive.ninja_id_coverage",
                    format!(
                        "passive_nodes ninja_id coverage is {:.2}% ({passive_with_ninja_id}/{passive_total}), below {:.0}%",
                        coverage * 100.0,
                        MIN_NINJA_ID_COVERAGE * 100.0
                    ),
                ));
            }

            // Dangling edges check.
            let dangling_edges: i64 = conn.query_row(
                "SELECT COUNT(*) FROM passive_edges e
                 LEFT JOIN passive_nodes s ON s.id = e.source
                 LEFT JOIN passive_nodes t ON t.id = e.target
                 WHERE s.id IS NULL OR t.id IS NULL",
                [],
                |r| r.get(0),
            )?;
            if dangling_edges > 0 {
                issues.push(err_issue(
                    "passive.dangling_edge",
                    format!("passive_edges has {dangling_edges} edges pointing to missing nodes"),
                ));
            }

            // Class starts + reachability check.
            let starts_json: Option<String> = conn
                .query_row(
                    "SELECT value_json FROM passive_meta WHERE key = 'class_starts'",
                    [],
                    |r| r.get(0),
                )
                .ok();
            let mut node_types: BTreeMap<String, (String, String, bool, bool, bool, Vec<String>)> =
                BTreeMap::new();
            {
                let mut stmt = conn.prepare(
                    "SELECT id, COALESCE(name,''), COALESCE(node_type,''), is_dnt, is_blighted,
                            (stats_json != '[]' AND stats_json != ''), neighbors_json
                     FROM passive_nodes",
                )?;
                let mut rows = stmt.query([])?;
                while let Some(r) = rows.next()? {
                    let id: String = r.get(0)?;
                    let name: String = r.get(1)?;
                    let node_type: String = r.get(2)?;
                    let is_dnt: bool = r.get::<_, i64>(3)? != 0;
                    let is_blighted: bool = r.get::<_, i64>(4)? != 0;
                    let has_stats: bool = r.get::<_, i64>(5)? != 0;
                    let neighbors_raw: String = r.get(6)?;
                    let neighbors: Vec<String> =
                        serde_json::from_str(&neighbors_raw).unwrap_or_default();
                    node_types.insert(id, (name, node_type, is_dnt, is_blighted, has_stats, neighbors));
                }
            }

            let mut seed_ids: Vec<String> = Vec::new();
            if let Some(raw) = starts_json {
                if let Ok(Value::Object(map)) = serde_json::from_str::<Value>(&raw) {
                    for (cls, val) in map {
                        let sid = match val {
                            Value::String(s) => s,
                            Value::Number(n) => n.to_string(),
                            _ => continue,
                        };
                        if !node_types.contains_key(&sid) {
                            issues.push(err_issue(
                                "passive.class_start_invalid",
                                format!("class_starts[{cls}] points to missing node '{sid}'"),
                            ));
                        } else {
                            seed_ids.push(sid);
                        }
                    }
                }
            }
            if seed_ids.is_empty() {
                issues.push(warn_issue(
                    "passive.class_start_missing",
                    "passive_meta.class_starts is empty or missing",
                ));
            } else {
                let mut seen: HashSet<String> = seed_ids.iter().cloned().collect();
                let mut stack = seed_ids;
                while let Some(cur) = stack.pop() {
                    if let Some((_, _, _, _, _, neighbors)) = node_types.get(&cur) {
                        for nb in neighbors {
                            if seen.contains(nb) {
                                continue;
                            }
                            let Some((_, nt, _, _, _, _)) = node_types.get(nb) else {
                                continue;
                            };
                            if OFF_TREE_TYPES.contains(&nt.as_str()) {
                                continue;
                            }
                            seen.insert(nb.clone());
                            stack.push(nb.clone());
                        }
                    }
                }
                let unreachable_count = node_types
                    .iter()
                    .filter(|(id, (name, nt, is_dnt, is_blighted, has_stats, _))| {
                        !seen.contains(*id)
                            && !OFF_TREE_TYPES.contains(&nt.as_str())
                            && !*is_dnt
                            && !*is_blighted
                            && (!name.is_empty() || *has_stats)
                    })
                    .count();
                if unreachable_count > 0 {
                    let ratio = unreachable_count as f64 / passive_total.max(1) as f64;
                    let msg = format!(
                        "{unreachable_count} main-tree passive nodes unreachable from class starts ({:.2}%)",
                        ratio * 100.0
                    );
                    if ratio > UNREACHABLE_TOLERANCE {
                        issues.push(err_issue("passive.unreachable", msg));
                    } else {
                        issues.push(warn_issue("passive.unreachable", msg));
                    }
                }
            }
        }

        // Spectres spirit check.
        if present_tables.contains("spectres_core") {
            let with_spirit: i64 = conn.query_row(
                "SELECT COUNT(*) FROM spectres_core WHERE spectre_spirit_min IS NOT NULL AND spectre_spirit_min > 0",
                [],
                |r| r.get(0),
            )?;
            if with_spirit == 0 {
                issues.push(err_issue(
                    "spectre.no_spirit_data",
                    "spectres_core has no rows with positive spectre_spirit_min",
                ));
            }
        }

        Ok(())
    })?;

    // Check all present language packs.
    let mut lang_reports: Vec<LangHealthReport> = Vec::new();
    for lang in [Lang::Zh, Lang::En, Lang::Tw] {
        if !pack.has_lang(lang) {
            issues.push(warn_issue(
                format!("lang.{}.missing", lang.as_str()),
                format!("language pack lang-{}.sqlite is not present", lang.as_str()),
            ));
            continue;
        }
        let report = pack.with_conn(Some(lang), |conn| {
            let record_count: i64 =
                conn.query_row("SELECT COUNT(*) FROM lang.i18n_records", [], |r| r.get(0))?;
            let fts_count: i64 =
                conn.query_row("SELECT COUNT(*) FROM lang.i18n_fts", [], |r| r.get(0))?;
            let en_locale_template_count: i64 = conn.query_row(
                "SELECT COUNT(*) FROM lang.en_locale_templates",
                [],
                |r| r.get(0),
            )?;
            let doc_count: i64 =
                conn.query_row("SELECT COUNT(*) FROM lang.docs", [], |r| r.get(0))?;
            let mut entity_counts: BTreeMap<String, usize> = BTreeMap::new();
            {
                let mut stmt = conn.prepare(
                    "SELECT entity_type, COUNT(*) FROM lang.i18n_records GROUP BY entity_type ORDER BY entity_type",
                )?;
                let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?;
                for r in rows {
                    let (et, cnt) = r?;
                    entity_counts.insert(et, cnt.max(0) as usize);
                }
            }

            if record_count == 0 {
                issues.push(err_issue(
                    format!("lang.{}.empty", lang.as_str()),
                    format!("lang-{}.sqlite i18n_records is empty", lang.as_str()),
                ));
            }
            if fts_count == 0 {
                issues.push(err_issue(
                    format!("lang.{}.fts_empty", lang.as_str()),
                    format!("lang-{}.sqlite i18n_fts is empty", lang.as_str()),
                ));
            } else if record_count > fts_count + 10 {
                issues.push(warn_issue(
                    format!("lang.{}.fts_drift", lang.as_str()),
                    format!(
                        "lang-{}.sqlite i18n_records ({record_count}) exceeds i18n_fts ({fts_count}) by more than 10",
                        lang.as_str()
                    ),
                ));
            }

            // Check skills level_effect table rectangularity.
            let mut ragged_skills = 0usize;
            {
                let mut stmt = conn.prepare(
                    "SELECT payload_json FROM lang.i18n_records WHERE entity_type = 'skill'",
                )?;
                let mut rows = stmt.query([])?;
                while let Some(r) = rows.next()? {
                    let raw: String = r.get(0)?;
                    let Ok(v) = serde_json::from_str::<Value>(&raw) else {
                        continue;
                    };
                    let Some(le) = v.get("level_effect").and_then(|x| x.as_object()) else {
                        continue;
                    };
                    let Some(headers) = le.get("headers").and_then(|x| x.as_array()) else {
                        continue;
                    };
                    let Some(tbl_rows) = le.get("rows").and_then(|x| x.as_array()) else {
                        continue;
                    };
                    if headers.is_empty() || tbl_rows.is_empty() {
                        continue;
                    }
                    if tbl_rows
                        .iter()
                        .any(|row| row.as_array().is_some_and(|a| a.len() != headers.len()))
                    {
                        ragged_skills += 1;
                    }
                }
            }
            if ragged_skills > 0 {
                issues.push(err_issue(
                    format!("lang.{}.skill_level_table_ragged", lang.as_str()),
                    format!(
                        "lang-{}.sqlite has {ragged_skills} skills with ragged level_effect tables",
                        lang.as_str()
                    ),
                ));
            }

            // Check anoints have 3-emotion recipes.
            let mut bad_anoints = 0usize;
            {
                let mut stmt = conn.prepare(
                    "SELECT payload_json FROM lang.i18n_records WHERE entity_type = 'anoint'",
                )?;
                let mut rows = stmt.query([])?;
                while let Some(r) = rows.next()? {
                    let raw: String = r.get(0)?;
                    let Ok(v) = serde_json::from_str::<Value>(&raw) else {
                        continue;
                    };
                    let recipe_ok = v
                        .get("recipe_str")
                        .and_then(|x| x.as_str())
                        .is_some_and(|s| !s.trim().is_empty());
                    let emos_ok = v
                        .get("emotions_full")
                        .and_then(|x| x.as_array())
                        .is_some_and(|a| a.len() == 3);
                    if !recipe_ok || !emos_ok {
                        bad_anoints += 1;
                    }
                }
            }
            if bad_anoints > 0 {
                issues.push(err_issue(
                    format!("lang.{}.anoint_bad_recipe", lang.as_str()),
                    format!(
                        "lang-{}.sqlite has {bad_anoints} anoints without a standard 3-emotion recipe",
                        lang.as_str()
                    ),
                ));
            }

            // Check ascendancy completeness.
            let mut bad_asc = 0usize;
            {
                let mut stmt = conn.prepare(
                    "SELECT payload_json FROM lang.i18n_records WHERE entity_type = 'ascendancy'",
                )?;
                let mut rows = stmt.query([])?;
                while let Some(r) = rows.next()? {
                    let raw: String = r.get(0)?;
                    let Ok(v) = serde_json::from_str::<Value>(&raw) else {
                        continue;
                    };
                    let nodes = v.get("nodes").and_then(|x| x.as_array());
                    let node_count = v.get("node_count").and_then(|x| x.as_u64());
                    let ok = match (nodes, node_count) {
                        (Some(ns), Some(nc)) => !ns.is_empty() && ns.len() as u64 == nc,
                        _ => false,
                    };
                    if !ok {
                        bad_asc += 1;
                    }
                }
            }
            if bad_asc > 0 {
                issues.push(err_issue(
                    format!("lang.{}.ascendancy_incomplete", lang.as_str()),
                    format!(
                        "lang-{}.sqlite has {bad_asc} incomplete ascendancies",
                        lang.as_str()
                    ),
                ));
            }

            Ok(LangHealthReport {
                lang,
                record_count: record_count.max(0) as usize,
                fts_count: fts_count.max(0) as usize,
                en_locale_template_count: en_locale_template_count.max(0) as usize,
                doc_count: doc_count.max(0) as usize,
                entity_counts,
            })
        })?;
        lang_reports.push(report);
    }

    if lang_reports.is_empty() {
        issues.push(err_issue(
            "lang.none",
            "no lang-*.sqlite language packs found in DataPack",
        ));
    }

    // Errors first for readability.
    issues.sort_by_key(|i| match i.level {
        HealthLevel::Error => 0,
        HealthLevel::Warn => 1,
    });
    let ok = !issues.iter().any(|i| i.level == HealthLevel::Error);
    let ninja_id_coverage = if passive_total > 0 {
        passive_with_ninja_id as f64 / passive_total as f64
    } else {
        0.0
    };

    let data_version = if pack.data_version() != "unknown" {
        pack.data_version().to_string()
    } else {
        pack.with_conn(None, |conn| {
            let v: String = conn
                .query_row(
                    "SELECT value FROM meta WHERE key = 'pack_version'",
                    [],
                    |r| r.get(0),
                )
                .unwrap_or_else(|_| "unknown".to_string());
            Ok(v)
        })?
    };

    Ok(HealthReport {
        ok,
        data_version,
        schema_version: pack.schema_version(),
        core_counts,
        passive_total,
        passive_with_ninja_id,
        ninja_id_coverage,
        lang_reports,
        issues,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn datapack_101_health_check_passes() {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("..")
            .join("dist")
            .join("packs")
            .join("1.0.1");
        let pack = DataPack::open(dir).expect("open compiled 1.0.1 datapack");
        let report = check_datapack_health(&pack).expect("run health check");
        assert!(
            report.ok,
            "expected healthy datapack, got issues: {:?}",
            report.issues
        );
        assert_eq!(report.data_version, "1.0.1");
        assert_eq!(report.lang_reports.len(), 3);
        assert!(report.ninja_id_coverage > 0.95);
        assert!(report.core_counts["mods_core"] >= 15_000);
        assert!(report.core_counts["uniques_core"] >= 400);
        assert!(report.core_counts["skills_core"] >= 900);
    }
}
