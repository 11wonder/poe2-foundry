//! Entity slug resolution, bilingual alias lookup, PoB gem ID catalog, and equipment-granted
//! skill resolution backed by the read-only DataPack.

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::LazyLock;

use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::datapack::DataPack;
use crate::model::Lang;
use crate::{CoreError, Result};

const POB_GEM_PAGE_SIZE: usize = 50;

/// Role classification of a skill gem record.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum GemRole {
    Active,
    Support,
    Unknown,
}

impl GemRole {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Active => "active",
            Self::Support => "support",
            Self::Unknown => "unknown",
        }
    }
}

/// Classify a skill record into `active`, `support`, or `unknown` matching `game_data.py`.
pub fn gem_role(row: &Value) -> GemRole {
    let category = row
        .get("category")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    match category {
        "辅助宝石" | "輔助寶石" | "Support Gem" => GemRole::Support,
        "技能寶石" | "精魂/增益寶石" | "技能宝石" | "精神/增益宝石" | "Skill Gem"
        | "Spirit/Buff Gem" => GemRole::Active,
        _ => GemRole::Unknown,
    }
}

/// Normalize an identifier/name key identically to Python `game_data.key()`:
/// replace curly apostrophe, casefold/lowercase, collapse whitespace.
pub fn norm_key(value: &str) -> String {
    value
        .replace('’', "'")
        .to_lowercase()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

static TAG_SPLIT_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[,，·|]").expect("valid tag split regex"));

/// Normalize a raw `tags` field (array or delimited string) into clean tag strings.
pub fn norm_tags(raw: Option<&Value>) -> Vec<String> {
    match raw {
        Some(Value::Array(arr)) => arr
            .iter()
            .filter_map(|v| match v {
                Value::String(s) => {
                    let t = s.trim();
                    if t.is_empty() {
                        None
                    } else {
                        Some(t.to_string())
                    }
                }
                other => {
                    let s = other.to_string();
                    let t = s.trim();
                    if t.is_empty() {
                        None
                    } else {
                        Some(t.to_string())
                    }
                }
            })
            .collect(),
        Some(Value::String(s)) => TAG_SPLIT_RE
            .split(s)
            .map(str::trim)
            .filter(|t| !t.is_empty())
            .map(str::to_string)
            .collect(),
        _ => Vec::new(),
    }
}

fn file_basename(path: &str) -> &str {
    Path::new(path)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(path)
}

/// Web path for a unique item image (`/unique-images/<filename>` or fallback `image_url`).
pub fn unique_icon_web_path(row: &Value) -> String {
    if let Some(img) = row
        .get("image_file")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
    {
        return format!("/unique-images/{}", file_basename(img));
    }
    row.get("image_url")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string()
}

/// Web path for a base item image (`/base-images/<filename>` or fallback `image_url`).
pub fn base_icon_web_path(row: &Value) -> String {
    if let Some(img) = row
        .get("image_file")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
    {
        return format!("/base-images/{}", file_basename(img));
    }
    row.get("image_url")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string()
}

/// Web path for a skill gem icon (`/skill-icons/<filename>` or fallback `icon_url`).
pub fn skill_icon_web_path(row: &Value) -> String {
    if let Some(img) = row
        .get("icon_file")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
    {
        return format!("/skill-icons/{}", file_basename(img));
    }
    row.get("icon_url")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string()
}

/// Web path for a crafting currency/essence icon (`/crafting-images/<filename>` or fallback `image_url`).
pub fn crafting_icon_web_path(row: &Value) -> String {
    for key in ["image_file", "icon_file"] {
        if let Some(img) = row
            .get(key)
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
        {
            return format!("/crafting-images/{}", file_basename(img));
        }
    }
    row.get("image_url")
        .or_else(|| row.get("icon_url"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string()
}

/// Web path for a liquid emotion icon (`/emotion-images/<filename>` or fallback `icon_url`).
pub fn emotion_icon_web_path(row: &Value) -> String {
    for key in ["icon_file", "image_file"] {
        if let Some(img) = row
            .get(key)
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
        {
            return format!("/emotion-images/{}", file_basename(img));
        }
    }
    row.get("icon_url")
        .or_else(|| row.get("image_url"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string()
}

/// Web path for an ascendancy asset field (`/ascendancy-images/<filename>`).
pub fn ascendancy_asset_web_path(row: &Value, field: &str) -> String {
    if let Some(img) = row
        .get(field)
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
    {
        return format!("/ascendancy-images/{}", file_basename(img));
    }
    String::new()
}

/// Extract hover tooltip metadata for a skill gem at a specific level.
pub fn gem_hover(rec: &Value, gem_level: u32) -> Value {
    let mut lv_headers: Vec<Value> = Vec::new();
    let mut lv_row: Vec<Value> = Vec::new();

    if let Some(le) = rec.get("level_effect").and_then(|v| v.as_object()) {
        if let (Some(headers), Some(rows)) = (
            le.get("headers").and_then(|v| v.as_array()),
            le.get("rows").and_then(|v| v.as_array()),
        ) {
            if !headers.is_empty() && !rows.is_empty() {
                lv_headers = headers.clone();
                let target = if gem_level > 0 {
                    gem_level.to_string()
                } else {
                    String::new()
                };
                let chosen = rows
                    .iter()
                    .find(|r| {
                        r.as_array()
                            .and_then(|arr| arr.first())
                            .and_then(val_as_trimmed_str)
                            .is_some_and(|s| s == target)
                    })
                    .or_else(|| rows.last());
                if let Some(arr) = chosen.and_then(|v| v.as_array()) {
                    lv_row = arr
                        .iter()
                        .map(|v| Value::String(val_to_plain_string(v)))
                        .collect();
                }
            }
        }
    }

    let category = rec
        .get("category")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .or_else(|| rec.get("type_line").and_then(|v| v.as_str()))
        .unwrap_or("");

    json!({
        "en": rec.get("english_name").and_then(|v| v.as_str()).unwrap_or(""),
        "category": category,
        "color": rec.get("gem_color").and_then(|v| v.as_str()).unwrap_or(""),
        "tags": norm_tags(rec.get("tags")),
        "properties": rec.get("properties").cloned().unwrap_or_else(|| json!([])),
        "requirements": rec.get("requirements").and_then(|v| v.as_str()).unwrap_or(""),
        "description": rec.get("description").and_then(|v| v.as_str()).unwrap_or(""),
        "explicit_mods": rec.get("explicit_mods").cloned().unwrap_or_else(|| json!([])),
        "quality_mods": rec.get("quality_mods").cloned().unwrap_or_else(|| json!([])),
        "lv_headers": lv_headers,
        "lv_row": lv_row,
    })
}

fn val_as_trimmed_str(v: &Value) -> Option<String> {
    match v {
        Value::String(s) => Some(s.trim().to_string()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

fn val_to_plain_string(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

/// Normalize a catalog kind string to `slug_map.kind` singular naming.
pub fn normalize_slug_kind(kind: &str) -> &str {
    match kind {
        "uniques" => "unique",
        "bases" => "base",
        "skills" => "skill",
        "anoints" => "anoint",
        "ascendancies" => "ascendancy",
        "bosses" => "boss",
        "craftings" => "crafting",
        "keywords" => "keyword",
        "spectres" => "spectre",
        other => other,
    }
}

/// Lookup all candidate slugs matching `alias` in `core.slug_map` for a given `kind`
/// (optionally restricted to `lang`, falling back across all languages if omitted).
pub fn lookup_slugs(
    pack: &DataPack,
    kind: &str,
    lang: Option<Lang>,
    alias: &str,
) -> Result<Vec<String>> {
    let kind = normalize_slug_kind(kind);
    let alias_norm = norm_key(alias);
    if alias_norm.is_empty() {
        return Ok(Vec::new());
    }
    pack.with_conn(None, |conn| {
        let mut out = Vec::new();
        let mut seen = HashSet::new();
        if let Some(l) = lang {
            let mut stmt = conn.prepare_cached(
                "SELECT slug FROM slug_map WHERE kind = ?1 AND lang = ?2 AND alias_lower = ?3 ORDER BY slug",
            )?;
            let rows = stmt.query_map([kind, l.as_str(), alias_norm.as_str()], |r| r.get::<_, String>(0))?;
            for row in rows {
                let s = row?;
                if seen.insert(s.clone()) {
                    out.push(s);
                }
            }
        } else {
            let mut stmt = conn.prepare_cached(
                "SELECT slug FROM slug_map WHERE kind = ?1 AND alias_lower = ?2 ORDER BY slug",
            )?;
            let rows = stmt.query_map([kind, alias_norm.as_str()], |r| r.get::<_, String>(0))?;
            for row in rows {
                let s = row?;
                if seen.insert(s.clone()) {
                    out.push(s);
                }
            }
        }
        Ok(out)
    })
}

/// Resolve an entity's canonical slug from an explicit `slug` or localized/English `name`.
/// Matches `game_data.Catalog.resolve`: explicit slug wins, then unambiguous alias across
/// `lang` and all bilingual entries, with `" support"` suffix stripping for skills.
pub fn resolve_slug(
    pack: &DataPack,
    kind: &str,
    lang: Lang,
    name: &str,
    explicit_slug: Option<&str>,
) -> Result<Option<String>> {
    let skind = normalize_slug_kind(kind);
    if let Some(sl) = explicit_slug.filter(|s| !s.is_empty()) {
        let exists = pack.with_conn(Some(lang), |conn| {
            let mut stmt = conn.prepare_cached(
                "SELECT 1 FROM lang.i18n_records WHERE entity_type = ?1 AND entity_id = ?2 LIMIT 1",
            )?;
            let found = stmt.exists([skind, sl])?;
            Ok(found)
        })?;
        if exists {
            return Ok(Some(sl.to_string()));
        }
    }

    let alias = norm_key(name);
    if alias.is_empty() {
        return Ok(None);
    }

    let try_alias = |target: &str| -> Result<Option<String>> {
        let hits = lookup_slugs(pack, skind, None, target)?;
        if hits.len() == 1 {
            return Ok(Some(hits[0].clone()));
        }
        if hits.len() > 1 {
            // Try narrowing to the requested language.
            let lang_hits = lookup_slugs(pack, skind, Some(lang), target)?;
            if lang_hits.len() == 1 {
                return Ok(Some(lang_hits[0].clone()));
            }
        }
        Ok(None)
    };

    if let Some(sl) = try_alias(&alias)? {
        return Ok(Some(sl));
    }
    if skind == "skill" {
        if let Some(stripped) = alias.strip_suffix(" support") {
            let trimmed = stripped.trim();
            if !trimmed.is_empty() {
                if let Some(sl) = try_alias(trimmed)? {
                    return Ok(Some(sl));
                }
            }
        }
    }
    Ok(None)
}

/// Return all cross-language lowercase aliases registered for `(kind, slug)` in `slug_map`.
pub fn aliases_for_slug(pack: &DataPack, kind: &str, slug: &str) -> Result<Vec<String>> {
    let skind = normalize_slug_kind(kind);
    pack.with_conn(None, |conn| {
        let mut stmt = conn.prepare_cached(
            "SELECT DISTINCT alias_lower FROM slug_map WHERE kind = ?1 AND slug = ?2 ORDER BY alias_lower",
        )?;
        let rows = stmt.query_map([skind, slug], |r| r.get::<_, String>(0))?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    })
}

/// Load a `pob_gem_name_spec_overrides` map from `core.sqlite` `meta`.
fn load_pob_name_spec_overrides(pack: &DataPack) -> Result<HashMap<String, String>> {
    pack.with_conn(None, |conn| {
        let raw: Option<String> = conn
            .query_row(
                "SELECT value FROM meta WHERE key = 'pob_gem_name_spec_overrides'",
                [],
                |r| r.get(0),
            )
            .ok();
        let Some(s) = raw else {
            return Ok(HashMap::new());
        };
        let map: HashMap<String, String> =
            serde_json::from_str(&s).map_err(|e| CoreError::DataPack(e.to_string()))?;
        Ok(map)
    })
}

/// Row from `core.pob_gem_ids`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PobGemEntry {
    pub slug: String,
    pub gem_id: String,
    pub granted_effect_id: String,
    #[serde(default)]
    pub name_spec: String,
}

/// Item returned by `search_pob_gems`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PobGemListItem {
    pub id: String,
    pub name: String,
    pub english_name: String,
    pub icon: String,
    pub description: String,
}

/// Paginated response from `search_pob_gems`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PobGemSearchResult {
    pub items: Vec<PobGemListItem>,
    pub more: bool,
}

/// Resolved PoB2 `Gem` XML identifiers returned by `resolve_pob_gem`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PobGemResolveResult {
    pub gem_id: String,
    pub name_spec: String,
    pub skill_id: String,
}

/// Lookup a verified PoB gem record by official catalog slug.
pub fn lookup_pob_gem_by_slug(pack: &DataPack, slug: &str) -> Result<Option<PobGemEntry>> {
    let overrides = load_pob_name_spec_overrides(pack)?;
    pack.with_conn(None, |conn| {
        let mut stmt = conn.prepare_cached(
            "SELECT slug, gem_id, granted_effect_id FROM pob_gem_ids WHERE slug = ?1",
        )?;
        let mut rows = stmt.query([slug])?;
        if let Some(row) = rows.next()? {
            let s: String = row.get(0)?;
            let gem_id: String = row.get(1)?;
            let granted_effect_id: String = row.get(2)?;
            let name_spec = overrides.get(&s).cloned().unwrap_or_default();
            Ok(Some(PobGemEntry {
                slug: s,
                gem_id,
                granted_effect_id,
                name_spec,
            }))
        } else {
            Ok(None)
        }
    })
}

/// Resolve an unambiguous PoB `gem_id` or `granted_effect_id` back to its official catalog slug.
pub fn pob_skill_slug_by_id(pack: &DataPack, id_or_skill_id: &str) -> Result<Option<String>> {
    if id_or_skill_id.is_empty() {
        return Ok(None);
    }
    pack.with_conn(None, |conn| {
        let mut stmt = conn.prepare_cached(
            "SELECT DISTINCT slug FROM pob_gem_ids WHERE gem_id = ?1 OR granted_effect_id = ?1 LIMIT 2",
        )?;
        let rows = stmt.query_map([id_or_skill_id], |r| r.get::<_, String>(0))?;
        let mut hits = Vec::new();
        for r in rows {
            hits.push(r?);
        }
        if hits.len() == 1 {
            Ok(Some(hits.remove(0)))
        } else {
            Ok(None)
        }
    })
}

/// Search verified selectable PoB2 gems matching `query` and `role` (`active`/`support`),
/// returning pages of 50 items matching `pob_gem_catalog.search`.
pub fn search_pob_gems(
    pack: &DataPack,
    lang: Lang,
    query: &str,
    role: GemRole,
    offset: usize,
) -> Result<PobGemSearchResult> {
    if !matches!(role, GemRole::Active | GemRole::Support) {
        return Err(CoreError::InvalidInput(
            "Invalid gem role; expected 'active' or 'support'.".to_string(),
        ));
    }
    let needle = query.trim().to_lowercase();
    let entries: Vec<(String, String)> = pack.with_conn(None, |conn| {
        let mut stmt = conn.prepare_cached("SELECT slug, gem_id FROM pob_gem_ids")?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    })?;

    let id_by_slug: HashMap<String, String> = entries.into_iter().collect();

    let mut matches: Vec<(String, String, String, PobGemListItem)> = Vec::new();
    pack.with_conn(Some(lang), |conn| {
        let mut stmt = conn.prepare_cached(
            "SELECT entity_id, payload_json FROM lang.i18n_records WHERE entity_type = 'skill'",
        )?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let slug: String = row.get(0)?;
            let Some(gem_id) = id_by_slug.get(&slug) else {
                continue;
            };
            let payload_str: String = row.get(1)?;
            let payload: Value =
                serde_json::from_str(&payload_str).map_err(|e| CoreError::DataPack(e.to_string()))?;
            if gem_role(&payload) != role {
                continue;
            }
            let english_name = payload
                .get("english_name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            let localized_name = payload
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            let description = payload
                .get("description")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            let tags = payload
                .get("tags")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            let display_name = if lang == Lang::En {
                english_name
            } else {
                localized_name
            };
            if !needle.is_empty() {
                let hit = display_name.to_lowercase().contains(&needle)
                    || english_name.to_lowercase().contains(&needle)
                    || description.to_lowercase().contains(&needle)
                    || tags.to_lowercase().contains(&needle);
                if !hit {
                    continue;
                }
            }
            let icon = {
                let f = payload
                    .get("icon_file")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim();
                if f.is_empty() {
                    String::new()
                } else {
                    format!("/skill-icons/{}", file_basename(f))
                }
            };
            matches.push((
                display_name.to_lowercase(),
                english_name.to_lowercase(),
                gem_id.clone(),
                PobGemListItem {
                    id: gem_id.clone(),
                    name: display_name.to_string(),
                    english_name: english_name.to_string(),
                    icon,
                    description: description.to_string(),
                },
            ));
        }
        Ok(())
    })?;

    matches.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)).then_with(|| a.2.cmp(&b.2)));
    let total = matches.len();
    let items: Vec<PobGemListItem> = matches
        .into_iter()
        .skip(offset)
        .take(POB_GEM_PAGE_SIZE)
        .map(|(_, _, _, it)| it)
        .collect();
    let more = offset + items.len() < total;
    Ok(PobGemSearchResult { items, more })
}

/// Resolve verified PoB2 `Gem` attributes (`gemId`, `nameSpec`, `skillId`) for `gem_id` and `role`.
pub fn resolve_pob_gem(
    pack: &DataPack,
    lang: Lang,
    gem_id: &str,
    role: GemRole,
) -> Result<PobGemResolveResult> {
    if !matches!(role, GemRole::Active | GemRole::Support) {
        return Err(CoreError::InvalidInput(
            "Invalid gem role; expected 'active' or 'support'.".to_string(),
        ));
    }
    if gem_id.is_empty() {
        return Err(CoreError::InvalidInput(
            "Gem ID must be non-empty text.".to_string(),
        ));
    }
    let overrides = load_pob_name_spec_overrides(pack)?;
    let entry: Option<(String, String, String)> = pack.with_conn(None, |conn| {
        let mut stmt = conn.prepare_cached(
            "SELECT slug, gem_id, granted_effect_id FROM pob_gem_ids WHERE gem_id = ?1 LIMIT 1",
        )?;
        let mut rows = stmt.query([gem_id])?;
        if let Some(r) = rows.next()? {
            Ok(Some((r.get(0)?, r.get(1)?, r.get(2)?)))
        } else {
            Ok(None)
        }
    })?;
    let Some((slug, gid, skill_id)) = entry else {
        return Err(CoreError::NotFound(format!(
            "Gem does not exist: {gem_id}"
        )));
    };
    let payload_opt: Option<Value> = pack.with_conn(Some(lang), |conn| {
        let mut stmt = conn.prepare_cached(
            "SELECT payload_json FROM lang.i18n_records WHERE entity_type = 'skill' AND entity_id = ?1",
        )?;
        let mut rows = stmt.query([slug.as_str()])?;
        if let Some(r) = rows.next()? {
            let s: String = r.get(0)?;
            Ok(Some(
                serde_json::from_str(&s).map_err(|e| CoreError::DataPack(e.to_string()))?,
            ))
        } else {
            Ok(None)
        }
    })?;
    let Some(payload) = payload_opt else {
        return Err(CoreError::NotFound(format!(
            "Gem skill record missing for slug: {slug}"
        )));
    };
    if gem_role(&payload) != role {
        return Err(CoreError::InvalidInput(format!(
            "Gem {gem_id} is incompatible with requested role '{}'.",
            role.as_str()
        )));
    }
    let english_name = payload
        .get("english_name")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let name_spec = overrides
        .get(&slug)
        .cloned()
        .filter(|s| !s.is_empty())
        .unwrap_or(english_name);

    Ok(PobGemResolveResult {
        gem_id: gid,
        name_spec,
        skill_id,
    })
}

/// Equipment-granted skill line resolution (port of upstream `granted_skill.py`).
pub mod granted_skill {
    use super::*;

    static GRANTED_LINE_RE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"(?i)^\s*(?:(?:获得技能|獲得技能|Grants?\s+Skill)\s*[：:]?\s*)?(?:(?:等级|等級|Level)\s*(\d+)\s*)?(.+?)\s*$",
        )
        .expect("valid granted skill line regex")
    });

    fn short_alias(name: &str) -> Option<&'static str> {
        match name {
            "收割" => Some("Reap"),
            _ => None,
        }
    }

    fn has_level(record: &Value, level: u32) -> bool {
        let target = level.to_string();
        record
            .get("level_effect")
            .and_then(|v| v.get("rows"))
            .and_then(|v| v.as_array())
            .is_some_and(|rows| {
                rows.iter().any(|r| {
                    r.as_array()
                        .and_then(|arr| arr.first())
                        .and_then(val_as_trimmed_str)
                        .is_some_and(|s| s == target)
                })
            })
    }

    /// Resolve an equipment `Grants Skill: Level N <Name>` line to exact-level localized skill data.
    /// Returns `Ok(None)` if no matching skill exists or if the requested level row is missing.
    pub fn resolve(pack: &DataPack, line: &str, lang: Lang) -> Result<Option<Value>> {
        let Some(caps) = GRANTED_LINE_RE.captures(line) else {
            return Ok(None);
        };
        let (Some(lv_match), Some(name_match)) = (caps.get(1), caps.get(2)) else {
            return Ok(None);
        };
        let Ok(level) = lv_match.as_str().parse::<u32>() else {
            return Ok(None);
        };
        let name = name_match.as_str().trim();
        if name.is_empty() {
            return Ok(None);
        }
        let slug = resolve_slug(pack, "skill", lang, name, None)?
            .or_else(|| short_alias(name).map(str::to_string));
        let Some(slug) = slug else {
            return Ok(None);
        };
        let rec_opt: Option<Value> = pack.with_conn(Some(lang), |conn| {
            let mut stmt = conn.prepare_cached(
                "SELECT payload_json FROM lang.i18n_records WHERE entity_type = 'skill' AND entity_id = ?1",
            )?;
            let mut rows = stmt.query([slug.as_str()])?;
            if let Some(r) = rows.next()? {
                let s: String = r.get(0)?;
                Ok(Some(
                    serde_json::from_str(&s).map_err(|e| CoreError::DataPack(e.to_string()))?,
                ))
            } else {
                Ok(None)
            }
        })?;
        let Some(rec) = rec_opt else {
            return Ok(None);
        };
        if !has_level(&rec, level) {
            return Ok(None);
        }
        let display_name = if lang == Lang::En {
            rec.get("english_name")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .or_else(|| rec.get("name").and_then(|v| v.as_str()))
                .unwrap_or("")
        } else {
            rec.get("name").and_then(|v| v.as_str()).unwrap_or("")
        };
        Ok(Some(json!({
            "name": display_name,
            "level": level,
            "icon": skill_icon_web_path(&rec),
            "hover": gem_hover(&rec, level),
        })))
    }

    /// Return true if `name` matches any skill granted by a unique item in any installed language pack.
    pub fn is_granted_name(pack: &DataPack, name: &str) -> Result<bool> {
        let needle = norm_key(name);
        if needle.is_empty() {
            return Ok(false);
        }
        for lang in [Lang::Zh, Lang::En] {
            if !pack.has_lang(lang) {
                continue;
            }
            let found = pack.with_conn(Some(lang), |conn| {
                let mut stmt = conn.prepare_cached(
                    "SELECT payload_json FROM lang.i18n_records WHERE entity_type = 'unique'",
                )?;
                let mut rows = stmt.query([])?;
                while let Some(row) = rows.next()? {
                    let s: String = row.get(0)?;
                    let Ok(val) = serde_json::from_str::<Value>(&s) else {
                        continue;
                    };
                    if let Some(skills) = val.get("granted_skills").and_then(|v| v.as_array()) {
                        for sk in skills {
                            if let Some(n) = sk.get("name").and_then(|v| v.as_str()) {
                                if norm_key(n) == needle {
                                    return Ok(true);
                                }
                            }
                        }
                    }
                }
                Ok(false)
            })?;
            if found {
                return Ok(true);
            }
        }
        Ok(false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn test_pack() -> DataPack {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("..")
            .join("dist")
            .join("packs")
            .join("1.0.1");
        DataPack::open(dir).expect("open compiled 1.0.1 datapack")
    }

    #[test]
    fn resolver_handles_bilingual_slugs_and_pob_gem_ids() {
        let pack = test_pack();
        assert_eq!(
            resolve_slug(&pack, "skill", Lang::Zh, "火球", None).unwrap(),
            Some("Fireball".to_string())
        );
        assert_eq!(
            resolve_slug(&pack, "skill", Lang::En, "Fireball", None).unwrap(),
            Some("Fireball".to_string())
        );
        assert_eq!(
            resolve_slug(&pack, "unique", Lang::Zh, "雷鸣步伐", None).unwrap(),
            Some("Thunderstep".to_string())
        );
        assert_eq!(
            pob_skill_slug_by_id(&pack, "Metadata/Items/Gem/SkillGemArchmage").unwrap(),
            Some("Archmage".to_string())
        );
        assert_eq!(
            pob_skill_slug_by_id(&pack, "ArchmagePlayer").unwrap(),
            Some("Archmage".to_string())
        );

        let pob_search = search_pob_gems(&pack, Lang::En, "Archmage", GemRole::Active, 0).unwrap();
        assert!(!pob_search.items.is_empty());
        assert!(pob_search.items.iter().any(|it| it.english_name == "Archmage"));

        let resolved = resolve_pob_gem(
            &pack,
            Lang::En,
            "Metadata/Items/Gem/SkillGemArchmage",
            GemRole::Active,
        )
        .unwrap();
        assert_eq!(resolved.skill_id, "ArchmagePlayer");
        assert_eq!(resolved.name_spec, "Archmage");
    }

    #[test]
    fn granted_skill_resolves_bilingual_lines() {
        let pack = test_pack();
        let res = granted_skill::resolve(&pack, "Grants Skill: Level 10 Fireball", Lang::En)
            .unwrap()
            .expect("should resolve fireball level 10");
        assert_eq!(res["name"], "Fireball");
        assert_eq!(res["level"], 10);
        assert!(res["hover"]["lv_row"].as_array().is_some_and(|r| !r.is_empty()));

        assert!(granted_skill::resolve(&pack, "No level here", Lang::En)
            .unwrap()
            .is_none());
        let zh = granted_skill::resolve(&pack, "获得技能: 等级 12 收割", Lang::Zh).unwrap();
        assert!(zh.is_some());
    }
}
