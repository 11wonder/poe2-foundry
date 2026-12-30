//! Hybrid CJK substring + FTS5 trigram catalog queries over compiled DataPacks.
//!
//! Search strategy:
//! - For keywords with `chars().count() >= 3`: FTS5 `trigram` prefilter (`lang.i18n_fts`)
//!   combined with exact substring verification (`INSTR(r.search_text_lower, ?)` + exact
//!   per-field haystack check).
//! - For keywords with `chars().count() < 3` (e.g. 1–2 char CJK like `生命`, `暴击`, `毒`):
//!   `INSTR(r.search_text_lower, ?) > 0` so zero hits are missed.
//!
//! Every function is stateless and strictly read-only. User overlays such as `user_tags` are
//! passed explicitly per call and never mutate the `DataPack`.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::sync::LazyLock;

use regex::Regex;
use rusqlite::types::Value as SqlValue;
use rusqlite::{params_from_iter, Connection};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use crate::catalog::resolver::{
    ascendancy_asset_web_path, base_icon_web_path, crafting_icon_web_path, emotion_icon_web_path,
    gem_hover, normalize_slug_kind, skill_icon_web_path, unique_icon_web_path,
};
use crate::catalog::skill_links::{skill_tags_of, SKILL_TAG_ORDER};
use crate::catalog::slang::{normalize_keywords, normalize_query_text};
use crate::datapack::DataPack;
use crate::model::{CatalogKind, Lang};
use crate::{CoreError, Result};

const SOCKETABLE_SOURCE_KEYS: &[&str] = &[
    "socketable",
    "bonded",
    "Rune",
    "UniqueRune",
    "SoulCore",
    "Idol",
    "AbyssalEye",
    "CongealedMist",
];

const SOCKETABLE_FILTER_KEYS: &[&str] = &[
    "socketable",
    "Rune",
    "UniqueRune",
    "SoulCore",
    "Idol",
    "AbyssalEye",
    "CongealedMist",
];

static NUMBER_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\d+(?:\.\d+)?").expect("valid number regex"));
static TAG_SEP_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[,，\s]+").expect("valid tag separator regex"));

// ---------------------------------------------------------------------------
// Hybrid SQLite helpers
// ---------------------------------------------------------------------------

/// Escape a keyword for SQLite FTS5 trigram phrase matching.
fn fts_phrase(keyword: &str) -> String {
    let escaped = keyword.replace('"', "\"\"");
    format!("\"{escaped}\"")
}

/// Returns true if a keyword can safely use the FTS5 trigram index (`>= 3` Unicode chars).
fn can_use_fts_trigram(keyword: &str) -> bool {
    keyword.chars().count() >= 3
}

/// Fetch `(entity_id, payload_json)` rows in original insertion order (`ORDER BY r.rowid`),
/// using FTS5 trigram prefiltering for keywords `>= 3` chars and `INSTR(search_text_lower, ?)`
/// for shorter keywords (`1–2` char CJK).
fn hybrid_fetch_records(
    conn: &Connection,
    entity_type: &str,
    keywords_lower: &[String],
) -> Result<Vec<(String, String)>> {
    if keywords_lower.is_empty() {
        let mut stmt = conn.prepare_cached(
            "SELECT entity_id, payload_json FROM lang.i18n_records WHERE entity_type = ?1 ORDER BY rowid",
        )?;
        let rows = stmt.query_map([entity_type], |r| Ok((r.get(0)?, r.get(1)?)))?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        return Ok(out);
    }

    let mut fts_kws: Vec<&str> = Vec::new();
    let mut short_kws: Vec<&str> = Vec::new();
    for kw in keywords_lower {
        if can_use_fts_trigram(kw) {
            fts_kws.push(kw.as_str());
        } else {
            short_kws.push(kw.as_str());
        }
    }

    let mut sql = String::from(
        "SELECT r.entity_id, r.payload_json FROM lang.i18n_records r WHERE r.entity_type = ?1",
    );
    let mut params: Vec<SqlValue> = vec![SqlValue::Text(entity_type.to_string())];
    let mut p_idx = 2usize;

    for kw in &fts_kws {
        sql.push_str(&format!(
            " AND EXISTS (SELECT 1 FROM lang.i18n_fts f WHERE f.entity_type = ?1 AND f.entity_id = r.entity_id AND f.search_text MATCH ?{p_idx})"
        ));
        params.push(SqlValue::Text(fts_phrase(kw)));
        p_idx += 1;
        // Exact substring verification guards against any FTS tokenization edge cases.
        sql.push_str(&format!(" AND INSTR(r.search_text_lower, ?{p_idx}) > 0"));
        params.push(SqlValue::Text((*kw).to_string()));
        p_idx += 1;
    }

    for kw in &short_kws {
        sql.push_str(&format!(" AND INSTR(r.search_text_lower, ?{p_idx}) > 0"));
        params.push(SqlValue::Text((*kw).to_string()));
        p_idx += 1;
    }

    sql.push_str(" ORDER BY r.rowid");

    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params_from_iter(params), |r| Ok((r.get(0)?, r.get(1)?)))?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

/// Faster variant for large tables (like `mod` with 24k rows): intersects FTS5 `MATCH` queries
/// first using `entity_id IN (...)` so SQLite drives the plan from the trigram inverted index.
fn hybrid_fetch_records_indexed(
    conn: &Connection,
    entity_type: &str,
    keywords_lower: &[String],
) -> Result<Vec<(String, String)>> {
    let fts_kws: Vec<&str> = keywords_lower
        .iter()
        .filter(|k| can_use_fts_trigram(k))
        .map(String::as_str)
        .collect();
    if fts_kws.is_empty() {
        return hybrid_fetch_records(conn, entity_type, keywords_lower);
    }

    let short_kws: Vec<&str> = keywords_lower
        .iter()
        .filter(|k| !can_use_fts_trigram(k))
        .map(String::as_str)
        .collect();

    // Build intersection of FTS5 entity_ids (each branch uses the trigram index directly).
    let mut sql = String::from(
        "SELECT r.entity_id, r.payload_json FROM lang.i18n_records r WHERE r.entity_type = ?1 AND r.entity_id IN (",
    );
    let mut params: Vec<SqlValue> = vec![SqlValue::Text(entity_type.to_string())];
    let mut p_idx = 2usize;

    for (i, kw) in fts_kws.iter().enumerate() {
        if i > 0 {
            sql.push_str(" INTERSECT ");
        }
        sql.push_str(&format!(
            "SELECT entity_id FROM lang.i18n_fts WHERE entity_type = ?1 AND search_text MATCH ?{p_idx}"
        ));
        params.push(SqlValue::Text(fts_phrase(kw)));
        p_idx += 1;
    }
    sql.push(')');

    for kw in fts_kws.iter().chain(short_kws.iter()) {
        sql.push_str(&format!(" AND INSTR(r.search_text_lower, ?{p_idx}) > 0"));
        params.push(SqlValue::Text((*kw).to_string()));
        p_idx += 1;
    }
    sql.push_str(" ORDER BY r.rowid");

    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params_from_iter(params), |r| Ok((r.get(0)?, r.get(1)?)))?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

/// Fetch all cross-language lowercase aliases for a `slug_map` kind, keyed by `slug`.
fn load_slug_aliases_map(pack: &DataPack, kind: &str) -> Result<HashMap<String, Vec<String>>> {
    let skind = normalize_slug_kind(kind);
    pack.with_conn(None, |conn| {
        let mut stmt =
            conn.prepare_cached("SELECT slug, alias_lower FROM slug_map WHERE kind = ?1")?;
        let mut rows = stmt.query([skind])?;
        let mut map: HashMap<String, Vec<String>> = HashMap::new();
        while let Some(r) = rows.next()? {
            let slug: String = r.get(0)?;
            let alias: String = r.get(1)?;
            map.entry(slug).or_default().push(alias);
        }
        Ok(map)
    })
}

fn parse_json(raw: &str) -> Result<Value> {
    serde_json::from_str(raw).map_err(|e| CoreError::DataPack(e.to_string()))
}

fn s_field<'a>(obj: &'a Value, key: &str) -> &'a str {
    obj.get(key).and_then(|v| v.as_str()).unwrap_or("")
}

fn str_vec(obj: &Value, key: &str) -> Vec<String> {
    obj.get(key)
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .map(|x| match x {
                    Value::String(s) => s.clone(),
                    Value::Null => String::new(),
                    other => other.to_string(),
                })
                .collect()
        })
        .unwrap_or_default()
}

fn join_arr(obj: &Value, key: &str) -> String {
    obj.get(key)
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|x| x.as_str())
                .collect::<Vec<_>>()
                .join(" ")
        })
        .unwrap_or_default()
}

fn max_number(text: &str) -> f64 {
    NUMBER_RE
        .find_iter(text)
        .filter_map(|m| m.as_str().parse::<f64>().ok())
        .fold(0.0_f64, f64::max)
}

fn parse_stat_num(val: &str) -> f64 {
    let nums: Vec<f64> = NUMBER_RE
        .find_iter(val)
        .filter_map(|m| m.as_str().parse::<f64>().ok())
        .collect();
    if nums.is_empty() {
        return 0.0;
    }
    if val.contains('-') || val.contains('—') {
        nums.iter().sum::<f64>() / nums.len() as f64
    } else {
        nums[0]
    }
}

fn round1(v: f64) -> f64 {
    (v * 10.0).round() / 10.0
}

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

/// Format a unique item record matching `ModDatabase.format_unique_item`.
fn format_unique_item(
    u: &Value,
    skill_icons: &HashMap<String, String>,
    user_tags: &HashMap<String, Vec<String>>,
) -> Value {
    let slug = s_field(u, "slug");
    let img_web = unique_icon_web_path(u);
    let img_web_path = if u
        .get("image_file")
        .and_then(|v| v.as_str())
        .is_some_and(|s| !s.is_empty())
    {
        img_web
    } else {
        String::new()
    };

    let mut granted: Vec<Value> = Vec::new();
    if let Some(arr) = u.get("granted_skills").and_then(|v| v.as_array()) {
        for sk in arr {
            let sk_slug = s_field(sk, "slug");
            let Some(skill_icon) = skill_icons.get(sk_slug) else {
                continue;
            };
            let icon_web_path = if !skill_icon.is_empty() {
                skill_icon.clone()
            } else {
                let fallback = s_field(sk, "icon_file");
                if fallback.is_empty() {
                    String::new()
                } else {
                    skill_icon_web_path(&json!({ "icon_file": fallback }))
                }
            };
            granted.push(json!({
                "slug": sk_slug,
                "name": s_field(sk, "name"),
                "icon_web_path": icon_web_path,
            }));
        }
    }

    let custom_tags = user_tags.get(slug).cloned().unwrap_or_default();

    json!({
        "slug": slug,
        "tab": u.get("tab").cloned().unwrap_or(Value::Null),
        "name": u.get("name").cloned().unwrap_or(Value::Null),
        "english_name": s_field(u, "english_name"),
        "base_type": u.get("base_type").cloned().unwrap_or(Value::Null),
        "item_class": u.get("item_class").cloned().unwrap_or(Value::Null),
        "requirements": u.get("requirements").cloned().unwrap_or(Value::Null),
        "properties": u.get("properties").cloned().unwrap_or_else(|| json!([])),
        "detailed_properties": u.get("detailed_properties").cloned().unwrap_or_else(|| json!([])),
        "implicit_mods": u.get("implicit_mods").cloned().unwrap_or_else(|| json!([])),
        "explicit_mods": u.get("explicit_mods").cloned().unwrap_or_else(|| json!([])),
        "cultivated_mods": u.get("cultivated_mods").cloned().unwrap_or_else(|| json!([])),
        "affinity_mods": u.get("affinity_mods").cloned().unwrap_or_else(|| json!([])),
        "exclusive_mods": u.get("exclusive_mods").cloned().unwrap_or_else(|| json!([])),
        "flavour_text": s_field(u, "flavour_text"),
        "granted_skills": granted,
        "keywords_used": u.get("keywords_used").cloned().unwrap_or_else(|| json!([])),
        "custom_tags": custom_tags,
        "corrupted": u.get("corrupted").and_then(|v| v.as_bool()).unwrap_or(false),
        "url": u.get("url").cloned().unwrap_or(Value::Null),
        "image_web_path": img_web_path,
    })
}

fn load_skill_icon_map(pack: &DataPack, lang: Lang) -> Result<HashMap<String, String>> {
    pack.with_conn(Some(lang), |conn| {
        let mut stmt = conn.prepare_cached(
            "SELECT entity_id, payload_json FROM lang.i18n_records WHERE entity_type = 'skill'",
        )?;
        let mut rows = stmt.query([])?;
        let mut map = HashMap::new();
        while let Some(r) = rows.next()? {
            let slug: String = r.get(0)?;
            let raw: String = r.get(1)?;
            let v: Value = parse_json(&raw)?;
            let ic = s_field(&v, "icon_file");
            let web = if ic.is_empty() {
                String::new()
            } else {
                skill_icon_web_path(&json!({ "icon_file": ic }))
            };
            map.insert(slug, web);
        }
        Ok(map)
    })
}

fn all_custom_unique_tags(user_tags: &HashMap<String, Vec<String>>) -> Vec<String> {
    let mut set = BTreeSet::new();
    for tags in user_tags.values() {
        for t in tags {
            if !t.is_empty() {
                set.insert(t.clone());
            }
        }
    }
    set.into_iter().collect()
}

// ---------------------------------------------------------------------------
// Tolerant serde deserialization helpers
// ---------------------------------------------------------------------------

/// Deserialize a `Vec<String>` from:
/// - a JSON array of strings (dropping `null` and empty/whitespace-only entries),
/// - a JSON string (`""` / whitespace -> `vec![]`, `"foo bar"` -> `vec!["foo", "bar"]`),
/// - or JSON `null` (`vec![]`).
fn deserialize_string_or_vec<'de, D>(deserializer: D) -> std::result::Result<Vec<String>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    use serde::de::{SeqAccess, Visitor};
    use std::fmt;

    struct StringOrVecVisitor;

    impl<'de> Visitor<'de> for StringOrVecVisitor {
        type Value = Vec<String>;

        fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
            formatter.write_str("a string, a sequence of strings, or null")
        }

        fn visit_unit<E>(self) -> std::result::Result<Self::Value, E>
        where
            E: serde::de::Error,
        {
            Ok(Vec::new())
        }

        fn visit_none<E>(self) -> std::result::Result<Self::Value, E>
        where
            E: serde::de::Error,
        {
            Ok(Vec::new())
        }

        fn visit_some<D>(self, deserializer: D) -> std::result::Result<Self::Value, D::Error>
        where
            D: serde::Deserializer<'de>,
        {
            deserializer.deserialize_any(self)
        }

        fn visit_str<E>(self, value: &str) -> std::result::Result<Self::Value, E>
        where
            E: serde::de::Error,
        {
            Ok(value.split_whitespace().map(str::to_string).collect())
        }

        fn visit_string<E>(self, value: String) -> std::result::Result<Self::Value, E>
        where
            E: serde::de::Error,
        {
            self.visit_str(&value)
        }

        fn visit_seq<A>(self, mut seq: A) -> std::result::Result<Self::Value, A::Error>
        where
            A: SeqAccess<'de>,
        {
            let mut out = Vec::new();
            while let Some(item) = seq.next_element::<Option<String>>()? {
                if let Some(s) = item {
                    let trimmed = s.trim();
                    if !trimmed.is_empty() {
                        out.push(trimmed.to_string());
                    }
                }
            }
            Ok(out)
        }
    }

    deserializer.deserialize_any(StringOrVecVisitor)
}

/// Deserialize an `Option<String>` where `null`, `""`, or whitespace-only becomes `None`.
fn deserialize_empty_as_none<'de, D>(
    deserializer: D,
) -> std::result::Result<Option<String>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let opt = Option::<String>::deserialize(deserializer)?;
    Ok(opt.and_then(|s| {
        let trimmed = s.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        }
    }))
}

/// Deserialize an `Option<i64>` from a JSON integer, a numeric string, `""`/whitespace, or `null`.
fn deserialize_empty_or_i64<'de, D>(deserializer: D) -> std::result::Result<Option<i64>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    use serde::de::Visitor;
    use std::fmt;

    struct EmptyOrI64Visitor;

    impl<'de> Visitor<'de> for EmptyOrI64Visitor {
        type Value = Option<i64>;

        fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
            formatter.write_str("an integer, a numeric string, an empty string, or null")
        }

        fn visit_unit<E>(self) -> std::result::Result<Self::Value, E> {
            Ok(None)
        }

        fn visit_none<E>(self) -> std::result::Result<Self::Value, E> {
            Ok(None)
        }

        fn visit_some<D>(self, deserializer: D) -> std::result::Result<Self::Value, D::Error>
        where
            D: serde::Deserializer<'de>,
        {
            deserializer.deserialize_any(self)
        }

        fn visit_i64<E>(self, value: i64) -> std::result::Result<Self::Value, E> {
            Ok(Some(value))
        }

        fn visit_u64<E>(self, value: u64) -> std::result::Result<Self::Value, E>
        where
            E: serde::de::Error,
        {
            i64::try_from(value).map(Some).map_err(E::custom)
        }

        fn visit_f64<E>(self, value: f64) -> std::result::Result<Self::Value, E>
        where
            E: serde::de::Error,
        {
            if value.is_finite()
                && value.fract() == 0.0
                && value >= i64::MIN as f64
                && value <= i64::MAX as f64
            {
                Ok(Some(value as i64))
            } else {
                Err(E::custom(format!("invalid integer value: {value}")))
            }
        }

        fn visit_str<E>(self, value: &str) -> std::result::Result<Self::Value, E>
        where
            E: serde::de::Error,
        {
            let trimmed = value.trim();
            if trimmed.is_empty() {
                Ok(None)
            } else {
                trimmed.parse::<i64>().map(Some).map_err(E::custom)
            }
        }

        fn visit_string<E>(self, value: String) -> std::result::Result<Self::Value, E>
        where
            E: serde::de::Error,
        {
            self.visit_str(&value)
        }
    }

    deserializer.deserialize_any(EmptyOrI64Visitor)
}

/// Deserialize an `Option<f64>` from a JSON number, a numeric string, `""`/whitespace, or `null`.
fn deserialize_empty_or_f64<'de, D>(deserializer: D) -> std::result::Result<Option<f64>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    use serde::de::Visitor;
    use std::fmt;

    struct EmptyOrF64Visitor;

    impl<'de> Visitor<'de> for EmptyOrF64Visitor {
        type Value = Option<f64>;

        fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
            formatter.write_str("a number, a numeric string, an empty string, or null")
        }

        fn visit_unit<E>(self) -> std::result::Result<Self::Value, E> {
            Ok(None)
        }

        fn visit_none<E>(self) -> std::result::Result<Self::Value, E> {
            Ok(None)
        }

        fn visit_some<D>(self, deserializer: D) -> std::result::Result<Self::Value, D::Error>
        where
            D: serde::Deserializer<'de>,
        {
            deserializer.deserialize_any(self)
        }

        fn visit_i64<E>(self, value: i64) -> std::result::Result<Self::Value, E> {
            Ok(Some(value as f64))
        }

        fn visit_u64<E>(self, value: u64) -> std::result::Result<Self::Value, E> {
            Ok(Some(value as f64))
        }

        fn visit_f64<E>(self, value: f64) -> std::result::Result<Self::Value, E>
        where
            E: serde::de::Error,
        {
            if value.is_finite() {
                Ok(Some(value))
            } else {
                Err(E::custom(format!("non-finite number: {value}")))
            }
        }

        fn visit_str<E>(self, value: &str) -> std::result::Result<Self::Value, E>
        where
            E: serde::de::Error,
        {
            let trimmed = value.trim();
            if trimmed.is_empty() {
                Ok(None)
            } else {
                let parsed: f64 = trimmed.parse().map_err(E::custom)?;
                if parsed.is_finite() {
                    Ok(Some(parsed))
                } else {
                    Err(E::custom(format!("non-finite number: {trimmed}")))
                }
            }
        }

        fn visit_string<E>(self, value: String) -> std::result::Result<Self::Value, E>
        where
            E: serde::de::Error,
        {
            self.visit_str(&value)
        }
    }

    deserializer.deserialize_any(EmptyOrF64Visitor)
}

/// Normalize a raw JSON catalog query object before deserializing into a typed `*Query` struct:
/// if `keywords` is absent, `null`, `""`, or empty/blank elements, promotes `q` or `query` into
/// `keywords` without triggering serde duplicate-field errors.
pub fn normalize_catalog_query_json(mut value: Value) -> Value {
    if let Some(obj) = value.as_object_mut() {
        let keywords_empty = match obj.get("keywords") {
            None | Some(Value::Null) => true,
            Some(Value::String(s)) => s.trim().is_empty(),
            Some(Value::Array(a)) => a.iter().all(|item| match item {
                Value::Null => true,
                Value::String(s) => s.trim().is_empty(),
                _ => false,
            }),
            _ => false,
        };
        if keywords_empty {
            let fallback = obj
                .get("q")
                .or_else(|| obj.get("query"))
                .cloned()
                .filter(|v| !v.is_null());
            if let Some(fb) = fallback {
                obj.insert("keywords".to_string(), fb);
            }
        }
    }
    value
}

// ---------------------------------------------------------------------------
// Query parameter structs
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ModQuery {
    #[serde(default, deserialize_with = "deserialize_string_or_vec")]
    pub keywords: Vec<String>,
    #[serde(
        default,
        alias = "excludeKeywords",
        deserialize_with = "deserialize_string_or_vec"
    )]
    pub exclude_keywords: Vec<String>,
    #[serde(default, deserialize_with = "deserialize_empty_as_none")]
    pub category: Option<String>,
    #[serde(
        default,
        alias = "categoryGroup",
        deserialize_with = "deserialize_empty_as_none"
    )]
    pub category_group: Option<String>,
    #[serde(default, deserialize_with = "deserialize_empty_as_none")]
    pub source: Option<String>,
    #[serde(
        default,
        alias = "affixType",
        deserialize_with = "deserialize_empty_as_none"
    )]
    pub affix_type: Option<String>,
    #[serde(default, deserialize_with = "deserialize_empty_as_none")]
    pub tag: Option<String>,
    #[serde(
        default,
        alias = "modFamily",
        deserialize_with = "deserialize_empty_as_none"
    )]
    pub mod_family: Option<String>,
    #[serde(
        default,
        alias = "maxIlvl",
        deserialize_with = "deserialize_empty_or_i64"
    )]
    pub max_ilvl: Option<i64>,
    #[serde(
        default,
        alias = "minNumber",
        deserialize_with = "deserialize_empty_or_f64"
    )]
    pub min_number: Option<f64>,
    #[serde(default = "default_mod_limit")]
    pub limit: usize,
}
fn default_mod_limit() -> usize {
    80
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct UniqueQuery {
    #[serde(default, deserialize_with = "deserialize_string_or_vec")]
    pub keywords: Vec<String>,
    #[serde(
        default,
        alias = "excludeKeywords",
        deserialize_with = "deserialize_string_or_vec"
    )]
    pub exclude_keywords: Vec<String>,
    #[serde(
        default,
        alias = "itemClass",
        deserialize_with = "deserialize_empty_as_none"
    )]
    pub item_class: Option<String>,
    #[serde(default, deserialize_with = "deserialize_empty_as_none")]
    pub tab: Option<String>,
    #[serde(
        default,
        alias = "customTag",
        deserialize_with = "deserialize_empty_as_none"
    )]
    pub custom_tag: Option<String>,
    #[serde(default, alias = "onlyCultivated")]
    pub only_cultivated: bool,
    #[serde(default, alias = "sameLineOnly")]
    pub same_line_only: bool,
    #[serde(default = "default_unique_limit")]
    pub limit: usize,
}
fn default_unique_limit() -> usize {
    40
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct BaseQuery {
    #[serde(default, deserialize_with = "deserialize_string_or_vec")]
    pub keywords: Vec<String>,
    #[serde(default, deserialize_with = "deserialize_empty_as_none")]
    pub group: Option<String>,
    #[serde(default, deserialize_with = "deserialize_empty_as_none")]
    pub category: Option<String>,
    #[serde(
        default,
        alias = "minReqLevel",
        deserialize_with = "deserialize_empty_or_i64"
    )]
    pub min_req_level: Option<i64>,
    #[serde(
        default,
        alias = "maxReqLevel",
        deserialize_with = "deserialize_empty_or_i64"
    )]
    pub max_req_level: Option<i64>,
    #[serde(default, alias = "hasImplicit")]
    pub has_implicit: bool,
    #[serde(default = "default_base_sort", alias = "sortBy")]
    pub sort_by: String,
    #[serde(default = "default_base_limit")]
    pub limit: usize,
}
fn default_base_sort() -> String {
    "req_level".to_string()
}
fn default_base_limit() -> usize {
    35
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SkillQuery {
    #[serde(default, deserialize_with = "deserialize_string_or_vec")]
    pub keywords: Vec<String>,
    #[serde(default, deserialize_with = "deserialize_empty_as_none")]
    pub category: Option<String>,
    #[serde(
        default,
        alias = "gemColor",
        deserialize_with = "deserialize_empty_as_none"
    )]
    pub gem_color: Option<String>,
    #[serde(default, deserialize_with = "deserialize_string_or_vec")]
    pub tags: Vec<String>,
    #[serde(default = "default_skill_limit")]
    pub limit: usize,
    #[serde(default)]
    pub compact: bool,
}
fn default_skill_limit() -> usize {
    30
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct VaalEnchantQuery {
    #[serde(default, deserialize_with = "deserialize_empty_as_none")]
    pub category: Option<String>,
    #[serde(default, deserialize_with = "deserialize_empty_as_none")]
    pub group: Option<String>,
    #[serde(default, deserialize_with = "deserialize_string_or_vec")]
    pub keywords: Vec<String>,
    #[serde(default = "default_vaal_limit")]
    pub limit: usize,
}
fn default_vaal_limit() -> usize {
    60
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct MonsterModQuery {
    #[serde(default, deserialize_with = "deserialize_string_or_vec")]
    pub keywords: Vec<String>,
    #[serde(
        default,
        alias = "modType",
        deserialize_with = "deserialize_empty_as_none"
    )]
    pub mod_type: Option<String>,
    #[serde(
        default,
        alias = "minLevel",
        deserialize_with = "deserialize_empty_or_i64"
    )]
    pub min_level: Option<i64>,
    #[serde(
        default,
        alias = "maxLevel",
        deserialize_with = "deserialize_empty_or_i64"
    )]
    pub max_level: Option<i64>,
    #[serde(default = "default_vaal_limit")]
    pub limit: usize,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct AnointQuery {
    #[serde(default, deserialize_with = "deserialize_string_or_vec")]
    pub keywords: Vec<String>,
    #[serde(default, deserialize_with = "deserialize_string_or_vec")]
    pub emotions: Vec<String>,
    #[serde(default, alias = "anointOnly")]
    pub anoint_only: bool,
    #[serde(default, alias = "includeEmotionItems")]
    pub include_emotion_items: bool,
    #[serde(default = "default_skill_limit")]
    pub limit: usize,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct BossQuery {
    #[serde(default, deserialize_with = "deserialize_string_or_vec")]
    pub keywords: Vec<String>,
    #[serde(default, deserialize_with = "deserialize_empty_as_none")]
    pub category: Option<String>,
    #[serde(default = "default_skill_limit")]
    pub limit: usize,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct CraftingQuery {
    #[serde(default, deserialize_with = "deserialize_string_or_vec")]
    pub keywords: Vec<String>,
    #[serde(default, deserialize_with = "deserialize_empty_as_none")]
    pub category: Option<String>,
    #[serde(default = "default_unique_limit")]
    pub limit: usize,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ConstantsQuery {
    #[serde(default, deserialize_with = "deserialize_string_or_vec")]
    pub keywords: Vec<String>,
    #[serde(default, deserialize_with = "deserialize_empty_as_none")]
    pub category: Option<String>,
    #[serde(default = "default_unique_limit")]
    pub limit: usize,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SocketableQuery {
    #[serde(default, deserialize_with = "deserialize_string_or_vec")]
    pub keywords: Vec<String>,
    #[serde(default, deserialize_with = "deserialize_empty_as_none")]
    pub slot: Option<String>,
    #[serde(default, alias = "onlyBonded")]
    pub only_bonded: bool,
    #[serde(default = "default_unique_limit")]
    pub limit: usize,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct AtlasQuery {
    #[serde(default, deserialize_with = "deserialize_string_or_vec")]
    pub keywords: Vec<String>,
    #[serde(
        default,
        alias = "nodeType",
        deserialize_with = "deserialize_empty_as_none"
    )]
    pub node_type: Option<String>,
    #[serde(default = "default_unique_limit")]
    pub limit: usize,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct MonsterStatsQuery {
    #[serde(default, deserialize_with = "deserialize_empty_or_i64")]
    pub level: Option<i64>,
    #[serde(
        default,
        alias = "minLevel",
        deserialize_with = "deserialize_empty_or_i64"
    )]
    pub min_level: Option<i64>,
    #[serde(
        default,
        alias = "maxLevel",
        deserialize_with = "deserialize_empty_or_i64"
    )]
    pub max_level: Option<i64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SpectreQuery {
    #[serde(default, deserialize_with = "deserialize_string_or_vec")]
    pub keywords: Vec<String>,
    #[serde(default, alias = "onlySpectre")]
    pub only_spectre: bool,
    #[serde(default, alias = "onlyTame")]
    pub only_tame: bool,
    #[serde(default, deserialize_with = "deserialize_empty_as_none")]
    pub category: Option<String>,
    #[serde(
        default,
        alias = "maxSpirit",
        deserialize_with = "deserialize_empty_or_i64"
    )]
    pub max_spirit: Option<i64>,
    #[serde(
        default,
        alias = "minSpirit",
        deserialize_with = "deserialize_empty_or_i64"
    )]
    pub min_spirit: Option<i64>,
    #[serde(default, deserialize_with = "deserialize_empty_as_none")]
    pub area: Option<String>,
    #[serde(default = "default_spectre_limit")]
    pub limit: usize,
}
fn default_spectre_limit() -> usize {
    50
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct CatalystQuery {
    #[serde(default, deserialize_with = "deserialize_string_or_vec")]
    pub keywords: Vec<String>,
    #[serde(default = "default_unique_limit")]
    pub limit: usize,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct QuestRewardQuery {
    #[serde(default, deserialize_with = "deserialize_string_or_vec")]
    pub keywords: Vec<String>,
    #[serde(default, deserialize_with = "deserialize_empty_as_none")]
    pub category: Option<String>,
    #[serde(default, deserialize_with = "deserialize_empty_as_none")]
    pub act: Option<String>,
    #[serde(default = "default_unique_limit")]
    pub limit: usize,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct WaystoneQuery {
    #[serde(default, deserialize_with = "deserialize_string_or_vec")]
    pub keywords: Vec<String>,
    #[serde(default, deserialize_with = "deserialize_empty_as_none")]
    pub section: Option<String>,
    #[serde(
        default,
        alias = "affixType",
        deserialize_with = "deserialize_empty_as_none"
    )]
    pub affix_type: Option<String>,
    #[serde(default = "default_unique_limit")]
    pub limit: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RankSkillsQuery {
    #[serde(default = "default_gem_level")]
    pub level: u32,
    #[serde(default = "default_rank_metric")]
    pub metric: String,
    #[serde(
        default,
        alias = "tagFilter",
        deserialize_with = "deserialize_empty_as_none"
    )]
    pub tag_filter: Option<String>,
    #[serde(default = "default_rank_top_n", alias = "topN")]
    pub top_n: usize,
}
impl Default for RankSkillsQuery {
    fn default() -> Self {
        Self {
            level: 20,
            metric: "attack_multiplier".to_string(),
            tag_filter: None,
            top_n: 20,
        }
    }
}
fn default_gem_level() -> u32 {
    20
}
fn default_rank_metric() -> String {
    "attack_multiplier".to_string()
}
fn default_rank_top_n() -> usize {
    20
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MechanismQuery {
    #[serde(alias = "coreStat")]
    pub core_stat: String,
    #[serde(default, deserialize_with = "deserialize_empty_as_none")]
    pub goal: Option<String>,
    #[serde(default = "default_scope")]
    pub scope: String,
    #[serde(default = "default_mech_uniques", alias = "limitUniques")]
    pub limit_uniques: usize,
    #[serde(default = "default_mech_mods", alias = "limitMods")]
    pub limit_mods: usize,
    #[serde(default = "default_mech_skills", alias = "limitSkills")]
    pub limit_skills: usize,
}
fn default_scope() -> String {
    "all".to_string()
}
fn default_mech_uniques() -> usize {
    35
}
fn default_mech_mods() -> usize {
    40
}
fn default_mech_skills() -> usize {
    40
}

// ---------------------------------------------------------------------------
// 1. Metadata
// ---------------------------------------------------------------------------

/// Aggregate dataset counts and filter facets matching `ModDatabase.list_metadata`.
pub fn list_metadata(
    pack: &DataPack,
    lang: Lang,
    user_tags: &HashMap<String, Vec<String>>,
) -> Result<Value> {
    let cache_key = format!("catalog:metadata:{}", lang.as_str());
    let base = pack.get_or_try_init_json_cache(&cache_key, || compute_metadata(pack, lang))?;
    if user_tags.is_empty() {
        return Ok((*base).clone());
    }
    let mut out = (*base).clone();
    if let Some(obj) = out.as_object_mut() {
        obj.insert(
            "unique_custom_tags".to_string(),
            json!(all_custom_unique_tags(user_tags)),
        );
    }
    Ok(out)
}

fn compute_metadata(pack: &DataPack, lang: Lang) -> Result<Value> {
    let mut by_group: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    let mut sources: BTreeSet<String> = BTreeSet::new();
    let mut unique_tabs: BTreeSet<String> = BTreeSet::new();
    let mut unique_classes: BTreeSet<String> = BTreeSet::new();
    let mut base_groups: BTreeSet<String> = BTreeSet::new();
    let mut base_categories: BTreeSet<String> = BTreeSet::new();
    let mut vaal_categories: BTreeSet<String> = BTreeSet::new();
    let mut crafting_categories: BTreeSet<String> = BTreeSet::new();
    let mut monster_mod_types: BTreeSet<String> = BTreeSet::new();
    let mut boss_categories: BTreeSet<String> = BTreeSet::new();
    let mut entity_counts: BTreeMap<String, usize> = BTreeMap::new();

    pack.with_conn(Some(lang), |conn| {
        {
            let mut stmt = conn.prepare_cached(
                "SELECT entity_type, COUNT(*) FROM lang.i18n_records GROUP BY entity_type",
            )?;
            let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?;
            for r in rows {
                let (et, cnt) = r?;
                entity_counts.insert(et, cnt.max(0) as usize);
            }
        }
        {
            let mut stmt = conn.prepare_cached(
                "SELECT payload_json FROM lang.i18n_records WHERE entity_type = 'mod'",
            )?;
            let mut rows = stmt.query([])?;
            while let Some(r) = rows.next()? {
                let v = parse_json(&r.get::<_, String>(0)?)?;
                let grp = s_field(&v, "category_group").to_string();
                let cat = s_field(&v, "category").to_string();
                let src = s_field(&v, "source").to_string();
                if !grp.is_empty() && !cat.is_empty() {
                    by_group.entry(grp).or_default().insert(cat);
                }
                if !src.is_empty() {
                    sources.insert(src);
                }
            }
        }
        for (et, f1, f2, set1, mut set2) in [
            (
                "unique",
                "tab",
                Some("item_class"),
                &mut unique_tabs,
                Some(&mut unique_classes),
            ),
            (
                "base",
                "group",
                Some("category"),
                &mut base_groups,
                Some(&mut base_categories),
            ),
            ("vaal_enchant", "category", None, &mut vaal_categories, None),
            ("crafting", "category", None, &mut crafting_categories, None),
            ("monster_mod", "mod_type", None, &mut monster_mod_types, None),
            ("boss", "category", None, &mut boss_categories, None),
        ] {
            let mut stmt = conn.prepare_cached(
                "SELECT payload_json FROM lang.i18n_records WHERE entity_type = ?1",
            )?;
            let mut rows = stmt.query([et])?;
            while let Some(r) = rows.next()? {
                let v = parse_json(&r.get::<_, String>(0)?)?;
                let v1 = s_field(&v, f1);
                if !v1.is_empty() {
                    set1.insert(v1.to_string());
                }
                if let (Some(k2), Some(s2)) = (f2, set2.as_deref_mut()) {
                    let v2 = s_field(&v, k2);
                    if !v2.is_empty() {
                        s2.insert(v2.to_string());
                    }
                }
            }
        }
        Ok(())
    })?;

    let socketables_count: usize = pack.with_conn(None, |conn| {
        let c: i64 = conn.query_row("SELECT COUNT(*) FROM socketables_core", [], |r| r.get(0))?;
        Ok(c.max(0) as usize)
    })?;

    let cats_by_group: Map<String, Value> = by_group
        .into_iter()
        .map(|(k, v)| (k, json!(v.into_iter().collect::<Vec<_>>())))
        .collect();

    let count = |k: &str| entity_counts.get(k).copied().unwrap_or(0);

    Ok(json!({
        "total_records": count("mod"),
        "categories_by_group": cats_by_group,
        "sources": sources.into_iter().collect::<Vec<_>>(),
        "total_uniques": count("unique"),
        "unique_tabs": unique_tabs.into_iter().collect::<Vec<_>>(),
        "unique_classes": unique_classes.into_iter().collect::<Vec<_>>(),
        "unique_custom_tags": Vec::<String>::new(),
        "total_skills": count("skill"),
        "total_keywords": count("keyword"),
        "total_passives": count("passive"),
        "total_ascendancies": count("ascendancy"),
        "total_anoints": count("anoint"),
        "total_bases": count("base"),
        "base_groups": base_groups.into_iter().collect::<Vec<_>>(),
        "base_categories": base_categories.into_iter().collect::<Vec<_>>(),
        "total_vaal_enchants": count("vaal_enchant"),
        "vaal_categories": vaal_categories.into_iter().collect::<Vec<_>>(),
        "total_crafting": count("crafting"),
        "crafting_categories": crafting_categories.into_iter().collect::<Vec<_>>(),
        "total_monster_mods": count("monster_mod"),
        "monster_mod_types": monster_mod_types.into_iter().collect::<Vec<_>>(),
        "total_bosses": count("boss"),
        "boss_categories": boss_categories.into_iter().collect::<Vec<_>>(),
        "total_socketables": socketables_count,
        "total_atlas_passives": count("atlas"),
        "total_monster_stats": count("monster_stat"),
        "total_spectres": count("spectre"),
        "total_catalysts": count("catalyst"),
        "total_quest_rewards": count("quest"),
        "total_waystones": count("waystone"),
        "total_game_constants": count("constant"),
    }))
}

// ---------------------------------------------------------------------------
// 2. Mods search
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct ModGroupKey {
    source: String,
    affix_type: String,
    name: String,
    level_is_int: bool,
    level_int: i64,
    level_json: String,
    text: String,
    weight_key: String,
    mod_family: String,
}

/// Hybrid mod search with grouping by `(source, affix_type, name, level, text, weight, mod_family)`.
pub fn search_mods(pack: &DataPack, lang: Lang, q: &ModQuery) -> Result<Value> {
    let norm_kws: Vec<String> = normalize_keywords(&q.keywords, lang)
        .into_iter()
        .map(|k| k.to_lowercase())
        .collect();
    let excl_kws: Vec<String> = q
        .exclude_keywords
        .iter()
        .filter(|s| !s.is_empty())
        .map(|s| s.to_lowercase())
        .collect();
    let cat_low = q
        .category
        .as_deref()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty());
    let grp_low = q
        .category_group
        .as_deref()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty());
    let src_low = q
        .source
        .as_deref()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty());
    let at_low = q
        .affix_type
        .as_deref()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty());
    let tag_low = q
        .tag
        .as_deref()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty());
    let fam_low = q
        .mod_family
        .as_deref()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty());

    let raw_rows = pack.with_conn(Some(lang), |conn| {
        hybrid_fetch_records_indexed(conn, "mod", &norm_kws)
    })?;

    let mut matched_raw_rows = 0usize;
    let mut group_idx: HashMap<ModGroupKey, usize> = HashMap::new();
    let mut entries: Vec<(ModGroupKey, Value, Value, BTreeSet<String>)> = Vec::new();

    for (_, payload_raw) in raw_rows {
        let m = parse_json(&payload_raw)?;
        let text = s_field(&m, "text");
        let text_low = text.to_lowercase();
        let name = s_field(&m, "name");
        let mod_family_vec = str_vec(&m, "mod_family");
        let tags_vec = str_vec(&m, "tags");

        if !norm_kws.is_empty() {
            let searchable = format!(
                "{text} {name} {} {}",
                mod_family_vec.join(" "),
                tags_vec.join(" ")
            )
            .to_lowercase();
            if !norm_kws.iter().all(|kw| searchable.contains(kw)) {
                continue;
            }
        }
        if !excl_kws.is_empty() && excl_kws.iter().any(|kw| text_low.contains(kw)) {
            continue;
        }
        let category = s_field(&m, "category");
        let category_slug = s_field(&m, "category_slug");
        if let Some(ref c) = cat_low {
            if !category.to_lowercase().contains(c) && category_slug.to_lowercase() != *c {
                continue;
            }
        }
        let category_group = s_field(&m, "category_group");
        if let Some(ref g) = grp_low {
            if category_group.to_lowercase() != *g {
                continue;
            }
        }
        let source = s_field(&m, "source");
        let source_key = s_field(&m, "source_key");
        if let Some(ref s) = src_low {
            if !source.to_lowercase().contains(s) && source_key.to_lowercase() != *s {
                continue;
            }
        }
        let affix_type = s_field(&m, "affix_type");
        if let Some(ref a) = at_low {
            if a == "增幅器" || a == "socketable" {
                if !SOCKETABLE_FILTER_KEYS.contains(&source_key) {
                    continue;
                }
            } else if affix_type.to_lowercase() != *a {
                continue;
            }
        }
        if let Some(ref t) = tag_low {
            if !tags_vec.iter().any(|x| x.to_lowercase() == *t) {
                continue;
            }
        }
        if let Some(ref f) = fam_low {
            if !mod_family_vec.iter().any(|x| x.to_lowercase().contains(f)) {
                continue;
            }
        }
        let level_val = m.get("level").cloned().unwrap_or(Value::Null);
        let level_int_opt = level_val.as_i64();
        if let Some(max_ilvl) = q.max_ilvl {
            if let Some(lv) = level_int_opt {
                if lv > max_ilvl {
                    continue;
                }
            }
        }
        if let Some(min_num) = q.min_number {
            if max_number(text) < min_num {
                continue;
            }
        }

        matched_raw_rows += 1;

        let weight_val = m.get("weight").cloned().unwrap_or(json!(0));
        let weight_key = weight_val.to_string();
        let display_name = if name.is_empty() { "-" } else { name };
        let key = ModGroupKey {
            source: source.to_string(),
            affix_type: affix_type.to_string(),
            name: display_name.to_string(),
            level_is_int: level_int_opt.is_some(),
            level_int: level_int_opt.unwrap_or(0),
            level_json: level_val.to_string(),
            text: text.to_string(),
            weight_key,
            mod_family: mod_family_vec.join("/"),
        };

        if let Some(&idx) = group_idx.get(&key) {
            entries[idx].3.insert(category.to_string());
        } else {
            let mut cats = BTreeSet::new();
            cats.insert(category.to_string());
            let idx = entries.len();
            group_idx.insert(key.clone(), idx);
            entries.push((key, level_val, weight_val, cats));
        }
    }

    // Stable sort matching Python `sorted(grouped.items(), key=lambda x: (source, affix_type, level_int, text))`.
    entries.sort_by(|a, b| {
        a.0.source
            .cmp(&b.0.source)
            .then_with(|| a.0.affix_type.cmp(&b.0.affix_type))
            .then_with(|| a.0.level_int.cmp(&b.0.level_int))
            .then_with(|| a.0.text.cmp(&b.0.text))
    });

    let grouped_count = entries.len();
    let truncated = grouped_count > q.limit;
    let items: Vec<Value> = entries
        .into_iter()
        .take(q.limit)
        .map(|(k, lv, w, cats)| {
            json!({
                "source": k.source,
                "affix_type": k.affix_type,
                "name": k.name,
                "level": lv,
                "text": k.text,
                "weight": w,
                "mod_family": k.mod_family,
                "categories": cats.into_iter().collect::<Vec<_>>(),
            })
        })
        .collect();

    Ok(json!({
        "matched_raw_rows": matched_raw_rows,
        "grouped_count": grouped_count,
        "truncated": truncated,
        "items": items,
    }))
}

// ---------------------------------------------------------------------------
// 3. Uniques search & detail
// ---------------------------------------------------------------------------

/// Search unique items with optional per-call `user_tags` overlay.
/// Same-line multi-keyword hits rank ahead of cross-line hits, preserving source order on ties.
pub fn search_uniques(
    pack: &DataPack,
    lang: Lang,
    q: &UniqueQuery,
    user_tags: &HashMap<String, Vec<String>>,
) -> Result<Value> {
    let kws_lower: Vec<String> = normalize_keywords(&q.keywords, lang)
        .into_iter()
        .map(|k| k.to_lowercase())
        .collect();
    let ex_lower: Vec<String> = q
        .exclude_keywords
        .iter()
        .filter(|s| !s.is_empty())
        .map(|s| s.to_lowercase())
        .collect();

    let slug_aliases = load_slug_aliases_map(pack, "unique")?;
    let skill_icons = load_skill_icon_map(pack, lang)?;

    let (unique_rows, card_titles): (Vec<(String, String)>, HashMap<String, Vec<String>>) = pack
        .with_conn(Some(lang), |conn| {
            let mut u_stmt = conn.prepare_cached(
                "SELECT entity_id, payload_json FROM lang.i18n_records WHERE entity_type = 'unique' ORDER BY rowid",
            )?;
            let u_rows = u_stmt
                .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
                .collect::<rusqlite::Result<Vec<_>>>()?;

            let mut c_stmt = conn.prepare_cached(
                "SELECT entity_id, payload_json FROM lang.i18n_records WHERE entity_type = 'unique_card'",
            )?;
            let mut c_rows = c_stmt.query([])?;
            let mut cards: HashMap<String, Vec<String>> = HashMap::new();
            while let Some(r) = c_rows.next()? {
                let eid: String = r.get(0)?;
                let raw: String = r.get(1)?;
                if let Ok(v) = serde_json::from_str::<Value>(&raw) {
                    let titles = str_vec(&v, "title");
                    if !titles.is_empty() {
                        cards.insert(eid, titles);
                    }
                }
            }
            Ok((u_rows, cards))
        })?;

    let mut matched: Vec<(usize, Value)> = Vec::new();
    for (slug, payload_raw) in unique_rows {
        let u = parse_json(&payload_raw)?;
        let u_tags = user_tags.get(&slug).cloned().unwrap_or_default();

        if let Some(ref tab) = q.tab {
            if !tab.is_empty() && s_field(&u, "tab") != tab {
                continue;
            }
        }
        if let Some(ref cls) = q.item_class {
            if !cls.is_empty()
                && !s_field(&u, "item_class").contains(cls)
                && !s_field(&u, "base_type").contains(cls)
            {
                continue;
            }
        }
        if let Some(ref ct) = q.custom_tag {
            if !ct.is_empty() && !u_tags.iter().any(|t| t == ct) {
                continue;
            }
        }
        if q.only_cultivated
            && !u
                .get("cultivated_mods")
                .and_then(|v| v.as_array())
                .is_some_and(|a| !a.is_empty())
        {
            continue;
        }

        let alias_str = slug_aliases
            .get(&slug)
            .map(|v| v.join(" "))
            .unwrap_or_default();
        let mut lines: Vec<String> = vec![
            s_field(&u, "name").to_string(),
            s_field(&u, "base_type").to_string(),
            s_field(&u, "item_class").to_string(),
            alias_str,
        ];
        lines.extend(u_tags.iter().cloned());
        for field in [
            "properties",
            "implicit_mods",
            "explicit_mods",
            "cultivated_mods",
            "affinity_mods",
            "exclusive_mods",
        ] {
            lines.extend(str_vec(&u, field));
        }
        if let Some(titles) = card_titles.get(&slug) {
            for t in titles {
                if !lines.iter().any(|x| x == t) {
                    lines.push(t.clone());
                }
            }
        }

        let blob = lines.join(" ").to_lowercase();
        if !kws_lower.is_empty() && !kws_lower.iter().all(|kw| blob.contains(kw)) {
            continue;
        }
        if !ex_lower.is_empty() && ex_lower.iter().any(|kw| blob.contains(kw)) {
            continue;
        }

        let mut same_line_hits = 0usize;
        if !kws_lower.is_empty() {
            for ln in &lines {
                let ln_l = ln.to_lowercase();
                if kws_lower.iter().all(|kw| ln_l.contains(kw)) {
                    same_line_hits += 1;
                }
            }
        }
        if q.same_line_only && !kws_lower.is_empty() && same_line_hits == 0 {
            continue;
        }

        matched.push((same_line_hits, format_unique_item(&u, &skill_icons, user_tags)));
    }

    // Stable sort descending by same_line_hits.
    matched.sort_by(|a, b| b.0.cmp(&a.0));
    let matched_count = matched.len();
    let same_line_matched_count = matched.iter().filter(|(s, _)| *s > 0).count();
    let truncated = matched_count > q.limit;
    let items: Vec<Value> = matched.into_iter().take(q.limit).map(|(_, v)| v).collect();

    Ok(json!({
        "matched_count": matched_count,
        "same_line_matched_count": same_line_matched_count,
        "truncated": truncated,
        "items": items,
    }))
}

/// Fetch full formatted detail for a single unique item by slug.
pub fn get_unique_detail(
    pack: &DataPack,
    lang: Lang,
    slug: &str,
    user_tags: &HashMap<String, Vec<String>>,
) -> Result<Option<Value>> {
    let (raw_opt, card_opt): (Option<String>, Option<String>) =
        pack.with_conn(Some(lang), |conn| {
            let mut stmt = conn.prepare_cached(
                "SELECT payload_json FROM lang.i18n_records WHERE entity_type = 'unique' AND entity_id = ?1",
            )?;
            let mut rows = stmt.query([slug])?;
            let Some(r) = rows.next()? else {
                return Ok((None, None));
            };
            let raw = r.get::<_, String>(0)?;
            let mut card_stmt = conn.prepare_cached(
                "SELECT payload_json FROM lang.i18n_records WHERE entity_type = 'unique_card' AND entity_id = ?1",
            )?;
            let mut card_rows = card_stmt.query([slug])?;
            let card_raw = if let Some(cr) = card_rows.next()? {
                Some(cr.get::<_, String>(0)?)
            } else {
                None
            };
            Ok((Some(raw), card_raw))
        })?;
    let Some(raw) = raw_opt else {
        return Ok(None);
    };
    let u = parse_json(&raw)?;
    let card_val = match card_opt {
        Some(card_raw) => parse_json(&card_raw)?,
        None => Value::Null,
    };
    let skill_icons = load_skill_icon_map(pack, lang)?;
    let mut out = format_unique_item(&u, &skill_icons, user_tags);
    if let Some(obj) = out.as_object_mut() {
        obj.insert("card".to_string(), card_val);
    }
    Ok(Some(out))
}

// ---------------------------------------------------------------------------
// 4. Bases search
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Default)]
struct BaseMetrics {
    phys_dps: f64,
    aps: f64,
    crit: f64,
    armour: f64,
    evasion: f64,
    es: f64,
    ward: f64,
    block: f64,
    spirit: f64,
}

fn parse_base_metrics(b: &Value) -> BaseMetrics {
    let stats = b.get("stats").and_then(|v| v.as_object());
    let get_num = |keys: &[&str]| -> f64 {
        let Some(st) = stats else {
            return 0.0;
        };
        for k in keys {
            if let Some(val) = st.get(*k) {
                let s = match val {
                    Value::String(s) => s.as_str(),
                    other => {
                        return parse_stat_num(&other.to_string());
                    }
                };
                if !s.is_empty() {
                    return parse_stat_num(s);
                }
            }
        }
        0.0
    };
    let phys = get_num(&["物理伤害", "Physical Damage"]);
    let aps = get_num(&["每秒攻击次数", "Attacks per Second"]);
    let crit = get_num(&["暴击率", "Critical Hit Chance"]);
    let armour = get_num(&["护甲", "Armour"]);
    let evasion = get_num(&["闪避值", "Evasion Rating", "Evasion"]);
    let es = get_num(&["能量护盾", "Energy Shield"]);
    let ward = get_num(&["符文结界", "Ward"]);
    let block = get_num(&["格挡几率", "Chance to Block"]);
    let spirit = get_num(&["精魂", "Spirit"]);
    let phys_dps = if phys > 0.0 && aps > 0.0 {
        round1(phys * aps)
    } else {
        0.0
    };
    BaseMetrics {
        phys_dps,
        aps,
        crit,
        armour,
        evasion,
        es,
        ward,
        block,
        spirit,
    }
}

/// Search equipment base types with filtering and metric sorting.
pub fn search_bases(pack: &DataPack, lang: Lang, q: &BaseQuery) -> Result<Value> {
    let kws: Vec<String> = normalize_keywords(&q.keywords, lang)
        .into_iter()
        .map(|k| k.to_lowercase())
        .collect();
    let g_filter = q.group.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let c_filter = q
        .category
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let slug_aliases = if !kws.is_empty() {
        load_slug_aliases_map(pack, "base")?
    } else {
        HashMap::new()
    };

    // Fetch all base rows when searching with aliases (only 1,851 rows, < 5ms).
    let raw_rows = pack.with_conn(Some(lang), |conn| {
        if kws.is_empty() {
            hybrid_fetch_records(conn, "base", &[])
        } else {
            let mut stmt = conn.prepare_cached(
                "SELECT entity_id, payload_json FROM lang.i18n_records WHERE entity_type = 'base' ORDER BY rowid",
            )?;
            let rows = stmt
                .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(rows)
        }
    })?;

    let mut matched: Vec<(Value, BaseMetrics, i64)> = Vec::new();
    for (slug, payload_raw) in raw_rows {
        let mut b = parse_json(&payload_raw)?;
        let img_web = base_icon_web_path(&b);
        if !img_web.is_empty() {
            if let Some(obj) = b.as_object_mut() {
                obj.entry("image_web_path".to_string())
                    .or_insert_with(|| Value::String(img_web));
            }
        }
        if let Some(gf) = g_filter {
            if s_field(&b, "group") != gf {
                continue;
            }
        }
        if let Some(cf) = c_filter {
            let cf_low = cf.to_lowercase();
            if s_field(&b, "category") != cf
                && !s_field(&b, "category_slug").to_lowercase().contains(&cf_low)
            {
                continue;
            }
        }
        let lv_opt = b.get("req_level").and_then(|v| v.as_i64());
        if let Some(min_lv) = q.min_req_level {
            if lv_opt.is_none_or(|lv| lv < min_lv) {
                continue;
            }
        }
        if let Some(max_lv) = q.max_req_level {
            if lv_opt.is_some_and(|lv| lv > max_lv) {
                continue;
            }
        }
        if q.has_implicit {
            let has_imp = b
                .get("implicits")
                .and_then(|v| v.as_array())
                .is_some_and(|a| !a.is_empty());
            let has_gs = b
                .get("granted_skills")
                .and_then(|v| v.as_array())
                .is_some_and(|a| !a.is_empty());
            if !has_imp && !has_gs {
                continue;
            }
        }
        if !kws.is_empty() {
            let alias_str = slug_aliases
                .get(&slug)
                .map(|v| v.join(" "))
                .unwrap_or_default();
            let hay = [
                s_field(&b, "name").to_string(),
                s_field(&b, "name_en").to_string(),
                alias_str,
                s_field(&b, "group").to_string(),
                s_field(&b, "category").to_string(),
                s_field(&b, "requirements").to_string(),
                join_arr(&b, "properties"),
                join_arr(&b, "implicits"),
                join_arr(&b, "explicits"),
                join_arr(&b, "descriptions"),
                join_arr(&b, "granted_skills"),
            ]
            .join(" ")
            .to_lowercase();
            if !kws.iter().all(|kw| hay.contains(kw)) {
                continue;
            }
        }
        let metrics = parse_base_metrics(&b);
        matched.push((b, metrics, lv_opt.unwrap_or(0)));
    }

    let sb = q.sort_by.trim().to_lowercase();
    match sb.as_str() {
        "phys_dps" | "armour" | "evasion" | "es" | "ward" | "crit" | "aps" | "block"
        | "spirit" => {
            let metric_of = |m: &BaseMetrics| match sb.as_str() {
                "phys_dps" => m.phys_dps,
                "armour" => m.armour,
                "evasion" => m.evasion,
                "es" => m.es,
                "ward" => m.ward,
                "crit" => m.crit,
                "aps" => m.aps,
                "block" => m.block,
                "spirit" => m.spirit,
                _ => 0.0,
            };
            matched.sort_by(|a, b| {
                metric_of(&b.1)
                    .partial_cmp(&metric_of(&a.1))
                    .unwrap_or(std::cmp::Ordering::Equal)
                    .then_with(|| b.2.cmp(&a.2))
            });
        }
        "req_level_asc" => {
            matched.sort_by(|a, b| {
                let la = a.0.get("req_level").and_then(|v| v.as_i64()).unwrap_or(999);
                let lb = b.0.get("req_level").and_then(|v| v.as_i64()).unwrap_or(999);
                la.cmp(&lb)
                    .then_with(|| s_field(&a.0, "name").cmp(s_field(&b.0, "name")))
            });
        }
        _ => {
            matched.sort_by(|a, b| {
                b.2.cmp(&a.2).then_with(|| {
                    b.1.phys_dps
                        .partial_cmp(&a.1.phys_dps)
                        .unwrap_or(std::cmp::Ordering::Equal)
                })
            });
        }
    }

    let matched_count = matched.len();
    let truncated = matched_count > q.limit;
    let items: Vec<Value> = matched
        .into_iter()
        .take(q.limit)
        .map(|(mut b, m, _)| {
            if let Some(obj) = b.as_object_mut() {
                obj.insert("phys_dps".to_string(), json!(m.phys_dps));
            }
            b
        })
        .collect();

    Ok(json!({
        "matched_count": matched_count,
        "truncated": truncated,
        "items": items,
    }))
}

// ---------------------------------------------------------------------------
// 5. Skills search, detail & tag facets
// ---------------------------------------------------------------------------

fn skill_list_item(s: &Value) -> Value {
    let raw_desc = s_field(s, "description")
        .split('\n')
        .next()
        .unwrap_or("")
        .trim();
    let desc = if raw_desc.chars().count() > 96 {
        let prefix: String = raw_desc.chars().take(94).collect();
        format!("{prefix}…")
    } else {
        raw_desc.to_string()
    };
    let explicit_mods: Vec<Value> = s
        .get("explicit_mods")
        .and_then(|v| v.as_array())
        .map(|a| a.iter().take(3).cloned().collect())
        .unwrap_or_default();
    let ic = s_field(s, "icon_file");
    let icon_web_path = if ic.is_empty() {
        String::new()
    } else {
        skill_icon_web_path(&json!({ "icon_file": ic }))
    };
    json!({
        "slug": s_field(s, "slug"),
        "name": s_field(s, "name"),
        "english_name": s_field(s, "english_name"),
        "category": s_field(s, "category"),
        "gem_color": s_field(s, "gem_color"),
        "type_line": s_field(s, "type_line"),
        "tags": s_field(s, "tags"),
        "description": desc,
        "explicit_mods": explicit_mods,
        "secondary_quality_mods": s.get("secondary_quality_mods").cloned().unwrap_or_else(|| json!([])),
        "icon_web_path": icon_web_path,
    })
}

fn skill_full_item(mut s: Value) -> Value {
    let ic = s_field(&s, "icon_file").to_string();
    let icon_web_path = if ic.is_empty() {
        String::new()
    } else {
        skill_icon_web_path(&json!({ "icon_file": ic }))
    };
    if let Some(obj) = s.as_object_mut() {
        obj.insert("icon_web_path".to_string(), Value::String(icon_web_path));
    }
    s
}

/// Search skill/spirit/support gems with cross-language alias support and optional compact output.
pub fn search_skills(pack: &DataPack, lang: Lang, q: &SkillQuery) -> Result<Value> {
    let kws: Vec<String> = normalize_keywords(&q.keywords, lang)
        .into_iter()
        .map(|k| k.to_lowercase())
        .collect();
    let tag_list: Vec<String> = q
        .tags
        .iter()
        .flat_map(|t| TAG_SEP_RE.split(t))
        .filter(|t| !t.is_empty())
        .map(str::to_string)
        .collect();
    let cat_filter = q.category.as_deref().filter(|s| !s.is_empty());
    let color_filter = q.gem_color.as_deref().filter(|s| !s.is_empty());

    let slug_aliases = if !kws.is_empty() {
        load_slug_aliases_map(pack, "skill")?
    } else {
        HashMap::new()
    };

    let raw_rows = pack.with_conn(Some(lang), |conn| {
        let mut stmt = conn.prepare_cached(
            "SELECT entity_id, payload_json FROM lang.i18n_records WHERE entity_type = 'skill' ORDER BY rowid",
        )?;
        let rows = stmt
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    })?;
    let total = raw_rows.len();

    let mut matched: Vec<Value> = Vec::new();
    for (slug, payload_raw) in raw_rows {
        let s = parse_json(&payload_raw)?;
        if let Some(cf) = cat_filter {
            if s_field(&s, "category") != cf {
                continue;
            }
        }
        if let Some(gc) = color_filter {
            if !s_field(&s, "gem_color").contains(gc) {
                continue;
            }
        }
        if !tag_list.is_empty() {
            let have = skill_tags_of(&s);
            if !tag_list.iter().all(|t| have.contains(t)) {
                continue;
            }
        }
        if !kws.is_empty() {
            let alias_str = slug_aliases
                .get(&slug)
                .map(|v| v.join(" "))
                .unwrap_or_default();
            let blob = [
                s_field(&s, "name").to_string(),
                s_field(&s, "english_name").to_string(),
                alias_str,
                s_field(&s, "category").to_string(),
                s_field(&s, "gem_color").to_string(),
                s_field(&s, "type_line").to_string(),
                s_field(&s, "tags").to_string(),
                s_field(&s, "description").to_string(),
                join_arr(&s, "properties"),
                join_arr(&s, "explicit_mods"),
                join_arr(&s, "quality_mods"),
                join_arr(&s, "secondary_quality_mods"),
                s_field(&s, "drop_source").to_string(),
                join_arr(&s, "from_sources"),
            ]
            .join(" ")
            .to_lowercase();
            if !kws.iter().all(|kw| blob.contains(kw)) {
                continue;
            }
        }
        matched.push(if q.compact {
            skill_list_item(&s)
        } else {
            skill_full_item(s)
        });
    }

    let matched_count = matched.len();
    let truncated = q.limit > 0 && matched_count > q.limit;
    let items = if q.limit > 0 {
        matched.into_iter().take(q.limit).collect()
    } else {
        matched
    };

    Ok(json!({
        "matched_count": matched_count,
        "total": total,
        "truncated": truncated,
        "items": items,
    }))
}

/// Fetch full skill detail including expanded `supported_by_items` and `supported_gems_items`.
pub fn get_skill_detail(pack: &DataPack, lang: Lang, slug: &str) -> Result<Option<Value>> {
    let by_slug: HashMap<String, Value> = pack.with_conn(Some(lang), |conn| {
        let mut stmt = conn.prepare_cached(
            "SELECT entity_id, payload_json FROM lang.i18n_records WHERE entity_type = 'skill'",
        )?;
        let mut rows = stmt.query([])?;
        let mut map = HashMap::new();
        while let Some(r) = rows.next()? {
            let id: String = r.get(0)?;
            let raw: String = r.get(1)?;
            map.insert(id, parse_json(&raw)?);
        }
        Ok(map)
    })?;

    let Some(s) = by_slug.get(slug) else {
        return Ok(None);
    };
    let mut item = skill_full_item(s.clone());
    let resolve_list = |field: &str| -> Vec<Value> {
        str_vec(s, field)
            .into_iter()
            .filter_map(|sl| {
                let ref_s = by_slug.get(&sl)?;
                let desc_line = s_field(ref_s, "description")
                    .split('\n')
                    .next()
                    .unwrap_or("")
                    .chars()
                    .take(90)
                    .collect::<String>();
                let ic = s_field(ref_s, "icon_file");
                let icon_web_path = if ic.is_empty() {
                    String::new()
                } else {
                    skill_icon_web_path(&json!({ "icon_file": ic }))
                };
                Some(json!({
                    "slug": sl,
                    "name": ref_s.get("name").and_then(|v| v.as_str()).unwrap_or(&sl),
                    "gem_color": s_field(ref_s, "gem_color"),
                    "category": s_field(ref_s, "category"),
                    "description": desc_line,
                    "icon_web_path": icon_web_path,
                }))
            })
            .collect()
    };
    if let Some(obj) = item.as_object_mut() {
        obj.insert(
            "supported_by_items".to_string(),
            Value::Array(resolve_list("supported_by")),
        );
        obj.insert(
            "supported_gems_items".to_string(),
            Value::Array(resolve_list("supported_gems")),
        );
    }
    Ok(Some(item))
}

/// Return sorted skill tag facets (`{ tag, count }`) matching `ModDatabase._build_skill_tag_index`.
pub fn list_skill_tag_facets(pack: &DataPack, lang: Lang) -> Result<Vec<Value>> {
    let mut counts: HashMap<String, usize> = HashMap::new();
    pack.with_conn(Some(lang), |conn| {
        let mut stmt = conn.prepare_cached(
            "SELECT payload_json FROM lang.i18n_records WHERE entity_type = 'skill'",
        )?;
        let mut rows = stmt.query([])?;
        while let Some(r) = rows.next()? {
            let v = parse_json(&r.get::<_, String>(0)?)?;
            for t in skill_tags_of(&v) {
                *counts.entry(t).or_default() += 1;
            }
        }
        Ok(())
    })?;

    let order: HashMap<&str, usize> = SKILL_TAG_ORDER
        .iter()
        .enumerate()
        .map(|(i, t)| (*t, i))
        .collect();
    let default_ord = SKILL_TAG_ORDER.len();
    let mut items: Vec<(String, usize)> = counts.into_iter().collect();
    items.sort_by(|a, b| {
        b.1.cmp(&a.1)
            .then_with(|| {
                order
                    .get(a.0.as_str())
                    .copied()
                    .unwrap_or(default_ord)
                    .cmp(&order.get(b.0.as_str()).copied().unwrap_or(default_ord))
            })
            .then_with(|| a.0.cmp(&b.0))
    });
    Ok(items
        .into_iter()
        .map(|(t, c)| json!({ "tag": t, "count": c }))
        .collect())
}

// ---------------------------------------------------------------------------
// 6. Remaining 14 catalog queries
// ---------------------------------------------------------------------------

pub fn search_vaal_enchants(pack: &DataPack, lang: Lang, q: &VaalEnchantQuery) -> Result<Value> {
    let kws: Vec<String> = normalize_keywords(&q.keywords, lang)
        .into_iter()
        .map(|k| k.to_lowercase())
        .collect();
    let c_filter = q
        .category
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let g_filter = q.group.as_deref().map(str::trim).filter(|s| !s.is_empty());

    let raw_rows = pack.with_conn(Some(lang), |conn| {
        hybrid_fetch_records_indexed(conn, "vaal_enchant", &kws)
    })?;

    let mut matched = Vec::new();
    for (_, raw) in raw_rows {
        let v = parse_json(&raw)?;
        if let Some(gf) = g_filter {
            if s_field(&v, "group") != gf {
                continue;
            }
        }
        if let Some(cf) = c_filter {
            let cf_low = cf.to_lowercase();
            let cat_low = s_field(&v, "category").to_lowercase();
            let slug_low = s_field(&v, "category_slug").to_lowercase();
            if cf_low != cat_low && !cat_low.contains(&cf_low) && !slug_low.contains(&cf_low) {
                continue;
            }
        }
        if !kws.is_empty() {
            let hay = [
                s_field(&v, "group").to_string(),
                s_field(&v, "category").to_string(),
                s_field(&v, "text").to_string(),
                join_arr(&v, "tags"),
            ]
            .join(" ")
            .to_lowercase();
            if !kws.iter().all(|kw| hay.contains(kw)) {
                continue;
            }
        }
        matched.push(v);
    }
    let matched_count = matched.len();
    let truncated = matched_count > q.limit;
    Ok(json!({
        "matched_count": matched_count,
        "truncated": truncated,
        "note": "同部位底子无论普通/魔法/稀有/暗金品质，瓦尔宝珠腐化出附魔时均从对应部位池抽取。",
        "items": matched.into_iter().take(q.limit).collect::<Vec<_>>(),
    }))
}

pub fn search_monster_mods(pack: &DataPack, lang: Lang, q: &MonsterModQuery) -> Result<Value> {
    let kws: Vec<String> = normalize_keywords(&q.keywords, lang)
        .into_iter()
        .map(|k| k.to_lowercase())
        .collect();
    let t_filter = q
        .mod_type
        .as_deref()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty());

    let (all_types, raw_rows) = pack.with_conn(Some(lang), |conn| {
        let mut types = BTreeSet::new();
        {
            let mut stmt = conn.prepare_cached(
                "SELECT payload_json FROM lang.i18n_records WHERE entity_type = 'monster_mod'",
            )?;
            let mut rows = stmt.query([])?;
            while let Some(r) = rows.next()? {
                let v = parse_json(&r.get::<_, String>(0)?)?;
                let mt = s_field(&v, "mod_type");
                if !mt.is_empty() {
                    types.insert(mt.to_string());
                }
            }
        }
        let rows = hybrid_fetch_records_indexed(conn, "monster_mod", &kws)?;
        Ok((types.into_iter().collect::<Vec<_>>(), rows))
    })?;

    let mut matched = Vec::new();
    for (_, raw) in raw_rows {
        let m = parse_json(&raw)?;
        if let Some(ref tf) = t_filter {
            if !s_field(&m, "mod_type").to_lowercase().contains(tf) {
                continue;
            }
        }
        let lvl = m.get("level").and_then(|v| v.as_i64()).unwrap_or(0);
        if q.min_level.is_some_and(|mn| lvl < mn) || q.max_level.is_some_and(|mx| lvl > mx) {
            continue;
        }
        if !kws.is_empty() {
            let hay = [
                s_field(&m, "mod_type"),
                s_field(&m, "name"),
                s_field(&m, "text"),
            ]
            .join(" ")
            .to_lowercase();
            if !kws.iter().all(|kw| hay.contains(kw)) {
                continue;
            }
        }
        matched.push(m);
    }
    let matched_count = matched.len();
    Ok(json!({
        "matched_count": matched_count,
        "truncated": matched_count > q.limit,
        "types": all_types,
        "items": matched.into_iter().take(q.limit).collect::<Vec<_>>(),
    }))
}

pub fn search_anoints(pack: &DataPack, lang: Lang, q: &AnointQuery) -> Result<Value> {
    let kws: Vec<String> = normalize_keywords(&q.keywords, lang)
        .into_iter()
        .map(|k| k.to_lowercase())
        .collect();
    let emos: Vec<String> = q
        .emotions
        .iter()
        .filter(|e| !e.is_empty())
        .map(|e| e.to_lowercase())
        .collect();

    let (raw_rows, emotion_items) = pack.with_conn(Some(lang), |conn| {
        let rows = hybrid_fetch_records_indexed(conn, "anoint", &kws)?;
        let em = if q.include_emotion_items {
            let mut stmt = conn.prepare_cached(
                "SELECT payload_json FROM lang.i18n_records WHERE entity_type = 'emotion' ORDER BY rowid",
            )?;
            let v: Vec<Value> = stmt
                .query_map([], |r| r.get::<_, String>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?
                .into_iter()
                .map(|s| {
                    let mut val = parse_json(&s)?;
                    let icon = emotion_icon_web_path(&val);
                    if !icon.is_empty() {
                        if let Some(obj) = val.as_object_mut() {
                            obj.entry("icon_web_path".to_string())
                                .or_insert_with(|| Value::String(icon));
                        }
                    }
                    Ok(val)
                })
                .collect::<Result<Vec<_>>>()?;
            Some(v)
        } else {
            None
        };
        Ok((rows, em))
    })?;

    let mut matched = Vec::new();
    for (_, raw) in raw_rows {
        let a = parse_json(&raw)?;
        if q.anoint_only && !a.get("anoint_only").and_then(|v| v.as_bool()).unwrap_or(false) {
            continue;
        }
        if !emos.is_empty() {
            let full_list: Vec<String> = str_vec(&a, "emotions_full")
                .into_iter()
                .map(|s| s.to_lowercase())
                .collect();
            let short_list: Vec<String> = str_vec(&a, "emotions_short")
                .into_iter()
                .map(|s| s.to_lowercase())
                .collect();
            let mut used = vec![false; full_list.len()];
            let mut ok = true;
            for want in &emos {
                let mut found = false;
                for idx in 0..full_list.len() {
                    if !used[idx]
                        && (full_list[idx].contains(want)
                            || short_list
                                .get(idx)
                                .is_some_and(|sh| sh.contains(want)))
                    {
                        used[idx] = true;
                        found = true;
                        break;
                    }
                }
                if !found {
                    ok = false;
                    break;
                }
            }
            if !ok {
                continue;
            }
        }
        if !kws.is_empty() {
            let blob = [
                s_field(&a, "name").to_string(),
                s_field(&a, "english_name").to_string(),
                s_field(&a, "recipe_str").to_string(),
                join_arr(&a, "stats"),
            ]
            .join(" ")
            .to_lowercase();
            if !kws.iter().all(|kw| blob.contains(kw)) {
                continue;
            }
        }
        matched.push(a);
    }
    let matched_count = matched.len();
    let mut out = json!({
        "matched_count": matched_count,
        "truncated": matched_count > q.limit,
        "items": matched.into_iter().take(q.limit).collect::<Vec<_>>(),
    });
    if let Some(em) = emotion_items {
        if let Some(obj) = out.as_object_mut() {
            obj.insert("emotion_items".to_string(), Value::Array(em));
        }
    }
    Ok(out)
}

fn asc_node_search_text(node: &Value) -> String {
    let mut terms: Vec<String> = Vec::new();
    for k in ["name", "english_name", "alias", "warband"] {
        let s = s_field(node, k);
        if !s.is_empty() {
            terms.push(s.to_string());
        }
    }
    terms.extend(str_vec(node, "stats"));
    if let Some(choices) = node.get("choices").and_then(|v| v.as_array()) {
        for ch in choices {
            for k in ["skill", "english_name", "alias", "description"] {
                let s = s_field(ch, k);
                if !s.is_empty() {
                    terms.push(s.to_string());
                }
            }
            terms.extend(str_vec(ch, "stats"));
        }
    }
    terms.join(" ").to_lowercase()
}

fn canonical_pack_asset_path(raw: String, legacy_prefix: &str, canonical_prefix: &str) -> String {
    if let Some(rest) = raw.strip_prefix(legacy_prefix) {
        format!("{canonical_prefix}{rest}")
    } else {
        raw
    }
}

fn load_enriched_ascendancies(pack: &DataPack, lang: Lang) -> Result<Vec<Value>> {
    pack.with_conn(Some(lang), |conn| {
        let mut stmt = conn.prepare_cached(
            "SELECT payload_json FROM lang.i18n_records WHERE entity_type = 'ascendancy' ORDER BY rowid",
        )?;
        let raw_list = stmt
            .query_map([], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        raw_list
            .into_iter()
            .map(|s| {
                let mut val = parse_json(&s)?;
                let art = canonical_pack_asset_path(
                    ascendancy_asset_web_path(&val, "art_file"),
                    "/ascendancy-images/",
                    "/pack-assets/ascendancy/",
                );
                let icon = canonical_pack_asset_path(
                    ascendancy_asset_web_path(&val, "icon_file"),
                    "/ascendancy-images/",
                    "/pack-assets/ascendancy/",
                );
                let base_icon = canonical_pack_asset_path(
                    ascendancy_asset_web_path(&val, "base_icon_file"),
                    "/ascendancy-images/",
                    "/pack-assets/ascendancy/",
                );
                if let Some(obj) = val.as_object_mut() {
                    for (key, path) in [
                        ("art_web_path", art),
                        ("icon_web_path", icon),
                        ("base_icon_web_path", base_icon),
                    ] {
                        if !path.is_empty()
                            && !obj
                                .get(key)
                                .and_then(Value::as_str)
                                .is_some_and(|existing| !existing.is_empty())
                        {
                            obj.insert(key.to_string(), Value::String(path));
                        }
                    }
                    let has_node_count = obj
                        .get("node_count")
                        .and_then(Value::as_u64)
                        .is_some_and(|n| n > 0);
                    if !has_node_count {
                        let computed = obj
                            .get("nodes")
                            .and_then(Value::as_array)
                            .map(|arr| {
                                arr.iter()
                                    .filter(|n| {
                                        !n.get("placeholder")
                                            .and_then(Value::as_bool)
                                            .unwrap_or(false)
                                    })
                                    .count()
                            })
                            .unwrap_or(0);
                        obj.insert("node_count".to_string(), json!(computed));
                    }
                }
                Ok(val)
            })
            .collect()
    })
}

/// Return full ascendancy records enriched with canonical `/pack-assets/ascendancy/*` paths
/// and non-placeholder `node_count` for UI views (HTTP catalog & Tauri desktop).
pub fn list_ascendancies_full(pack: &DataPack, lang: Lang) -> Result<Value> {
    let rows = load_enriched_ascendancies(pack, lang)?;
    Ok(json!({
        "total": rows.len(),
        "items": rows,
    }))
}

/// Return all liquid emotion records enriched with canonical `/pack-assets/emotion/*` `icon_web_path`.
pub fn list_emotions(pack: &DataPack, lang: Lang) -> Result<Vec<Value>> {
    pack.with_conn(Some(lang), |conn| {
        let mut stmt = conn.prepare_cached(
            "SELECT payload_json FROM lang.i18n_records WHERE entity_type = 'emotion' ORDER BY rowid",
        )?;
        let raw_list = stmt
            .query_map([], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        raw_list
            .into_iter()
            .map(|s| {
                let mut val = parse_json(&s)?;
                let icon = canonical_pack_asset_path(
                    emotion_icon_web_path(&val),
                    "/emotion-images/",
                    "/pack-assets/emotion/",
                );
                if !icon.is_empty() {
                    if let Some(obj) = val.as_object_mut() {
                        if !obj
                            .get("icon_web_path")
                            .and_then(Value::as_str)
                            .is_some_and(|existing| !existing.is_empty())
                        {
                            obj.insert("icon_web_path".to_string(), Value::String(icon));
                        }
                    }
                }
                Ok(val)
            })
            .collect()
    })
}

pub fn get_ascendancy(pack: &DataPack, lang: Lang, name: Option<&str>) -> Result<Value> {
    let rows = load_enriched_ascendancies(pack, lang)?;

    let Some(query) = name.map(str::trim).filter(|s| !s.is_empty()) else {
        let items: Vec<Value> = rows
            .iter()
            .map(|a| {
                json!({
                    "name": s_field(a, "name"),
                    "slug": s_field(a, "slug"),
                    "base_class": s_field(a, "base_class"),
                    "english_name": s_field(a, "english_name"),
                    "node_count": a.get("node_count").cloned().unwrap_or(json!(0)),
                    "art_web_path": s_field(a, "art_web_path"),
                    "icon_web_path": s_field(a, "icon_web_path"),
                    "base_icon_web_path": s_field(a, "base_icon_web_path"),
                })
            })
            .collect();
        return Ok(json!({
            "total": rows.len(),
            "items": items,
        }));
    };

    let q = query.to_lowercase();
    let mut hits: Vec<Value> = rows
        .iter()
        .filter(|a| {
            s_field(a, "name").to_lowercase().contains(&q)
                || s_field(a, "english_name").to_lowercase().contains(&q)
                || s_field(a, "base_class").to_lowercase().contains(&q)
                || s_field(a, "tree_name").to_lowercase().contains(&q)
                || s_field(a, "slug").to_lowercase() == q
        })
        .cloned()
        .collect();

    if hits.is_empty() {
        for a in &rows {
            let matching_nodes: Vec<Value> = a
                .get("nodes")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter(|n| asc_node_search_text(n).contains(&q))
                        .cloned()
                        .collect()
                })
                .unwrap_or_default();
            if !matching_nodes.is_empty() {
                let mut cloned = a.clone();
                if let Some(obj) = cloned.as_object_mut() {
                    obj.insert(
                        "matched_nodes".to_string(),
                        json!(matching_nodes.len()),
                    );
                    obj.insert("nodes".to_string(), Value::Array(matching_nodes));
                }
                hits.push(cloned);
            }
        }
    }

    if hits.is_empty() {
        let available: Vec<&str> = rows.iter().map(|a| s_field(a, "name")).collect();
        return Ok(json!({
            "error": format!("未找到升华或职业 '{query}'"),
            "available": available,
        }));
    }
    Ok(json!({
        "matched_count": hits.len(),
        "items": hits,
    }))
}

pub fn search_bosses(pack: &DataPack, lang: Lang, q: &BossQuery) -> Result<Value> {
    let kws: Vec<String> = normalize_keywords(&q.keywords, lang)
        .into_iter()
        .map(|k| k.to_lowercase())
        .collect();
    let c_filter = q
        .category
        .as_deref()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty());

    let rows: Vec<Value> = pack.with_conn(Some(lang), |conn| {
        let mut stmt = conn.prepare_cached(
            "SELECT payload_json FROM lang.i18n_records WHERE entity_type = 'boss' ORDER BY rowid",
        )?;
        let raw_list = stmt
            .query_map([], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        raw_list.into_iter().map(|s| parse_json(&s)).collect()
    })?;

    let categories: BTreeSet<String> = rows
        .iter()
        .map(|b| s_field(b, "category").to_string())
        .filter(|s| !s.is_empty())
        .collect();

    let mut matched = Vec::new();
    for b in rows {
        if let Some(ref cf) = c_filter {
            if !s_field(&b, "category").to_lowercase().contains(cf) {
                continue;
            }
        }
        if !kws.is_empty() {
            let drops = b
                .get("drops")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .map(|d| {
                            format!(
                                "{} {} {}",
                                s_field(d, "name"),
                                s_field(d, "base_type"),
                                s_field(d, "item_class")
                            )
                        })
                        .collect::<Vec<_>>()
                        .join(" ")
                })
                .unwrap_or_default();
            let hay = [
                s_field(&b, "name").to_string(),
                s_field(&b, "english_name").to_string(),
                s_field(&b, "category").to_string(),
                drops,
            ]
            .join(" ")
            .to_lowercase();
            if !kws.iter().all(|kw| hay.contains(kw)) {
                continue;
            }
        }
        matched.push(b);
    }
    let matched_count = matched.len();
    Ok(json!({
        "matched_count": matched_count,
        "truncated": matched_count > q.limit,
        "categories": categories.into_iter().collect::<Vec<_>>(),
        "items": matched.into_iter().take(q.limit).collect::<Vec<_>>(),
    }))
}

pub fn search_crafting(pack: &DataPack, lang: Lang, q: &CraftingQuery) -> Result<Value> {
    let kws: Vec<String> = normalize_keywords(&q.keywords, lang)
        .into_iter()
        .map(|k| k.to_lowercase())
        .collect();
    let c_filter = q
        .category
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let raw_rows = pack.with_conn(Some(lang), |conn| {
        hybrid_fetch_records(conn, "crafting", &kws)
    })?;

    let mut matched = Vec::new();
    for (_, raw) in raw_rows {
        let mut c = parse_json(&raw)?;
        let icon = crafting_icon_web_path(&c);
        if !icon.is_empty() {
            if let Some(obj) = c.as_object_mut() {
                obj.entry("icon_web_path".to_string())
                    .or_insert_with(|| Value::String(icon));
            }
        }
        if let Some(cf) = c_filter {
            if s_field(&c, "category") != cf {
                continue;
            }
        }
        if !kws.is_empty() {
            let hay = [
                s_field(&c, "name").to_string(),
                s_field(&c, "name_en").to_string(),
                s_field(&c, "category").to_string(),
                s_field(&c, "restriction").to_string(),
                s_field(&c, "summary_effect").to_string(),
                join_arr(&c, "explicit_mods"),
                s_field(&c, "description").to_string(),
            ]
            .join(" ")
            .to_lowercase();
            if !kws.iter().all(|kw| hay.contains(kw)) {
                continue;
            }
        }
        matched.push(c);
    }
    let matched_count = matched.len();
    Ok(json!({
        "matched_count": matched_count,
        "truncated": matched_count > q.limit,
        "items": matched.into_iter().take(q.limit).collect::<Vec<_>>(),
    }))
}

pub fn search_constants(pack: &DataPack, lang: Lang, q: &ConstantsQuery) -> Result<Value> {
    let kws: Vec<String> = normalize_keywords(&q.keywords, lang)
        .into_iter()
        .map(|k| k.to_lowercase())
        .collect();
    let c_filter = q
        .category
        .as_deref()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty());

    let raw_rows = pack.with_conn(Some(lang), |conn| {
        hybrid_fetch_records_indexed(conn, "constant", &kws)
    })?;

    let mut matched = Vec::new();
    for (_, raw) in raw_rows {
        let c = parse_json(&raw)?;
        if let Some(ref cf) = c_filter {
            if !s_field(&c, "category").to_lowercase().contains(cf) {
                continue;
            }
        }
        if !kws.is_empty() {
            let val_s = match c.get("value") {
                Some(Value::String(s)) => s.clone(),
                Some(Value::Null) | None => String::new(),
                Some(other) => other.to_string(),
            };
            let hay = [
                s_field(&c, "category").to_string(),
                s_field(&c, "group").to_string(),
                s_field(&c, "code").to_string(),
                val_s,
            ]
            .join(" ")
            .to_lowercase();
            if !kws.iter().all(|kw| hay.contains(kw)) {
                continue;
            }
        }
        matched.push(c);
    }
    let matched_count = matched.len();
    Ok(json!({
        "matched_count": matched_count,
        "truncated": matched_count > q.limit,
        "items": matched.into_iter().take(q.limit).collect::<Vec<_>>(),
    }))
}

pub fn search_keywords(pack: &DataPack, lang: Lang, query: &str, limit: usize) -> Result<Value> {
    let q = normalize_query_text(query, lang).to_lowercase();
    let rows: Vec<Value> = pack.with_conn(Some(lang), |conn| {
        let kws = if q.is_empty() { vec![] } else { vec![q.clone()] };
        hybrid_fetch_records_indexed(conn, "keyword", &kws)?
            .into_iter()
            .map(|(_, s)| parse_json(&s))
            .collect()
    })?;

    let mut exact = Vec::new();
    let mut partial = Vec::new();
    for kw in rows {
        let raw_aliases = str_vec(&kw, "aliases");
        let name = s_field(&kw, "name");
        let aliases: Vec<String> = if raw_aliases.is_empty() {
            vec![name.to_lowercase()]
        } else {
            raw_aliases.into_iter().map(|a| a.to_lowercase()).collect()
        };
        if aliases.iter().any(|a| a == &q) || name.to_lowercase() == q {
            exact.push(kw);
        } else if aliases.join(" ").contains(&q)
            || s_field(&kw, "description").to_lowercase().contains(&q)
        {
            partial.push(kw);
        }
    }
    let matched_count = exact.len() + partial.len();
    let items: Vec<Value> = exact.into_iter().chain(partial).take(limit).collect();
    Ok(json!({
        "matched_count": matched_count,
        "items": items,
    }))
}

pub fn search_socketables(pack: &DataPack, lang: Lang, q: &SocketableQuery) -> Result<Value> {
    let kws: Vec<String> = normalize_keywords(&q.keywords, lang)
        .into_iter()
        .map(|k| k.to_lowercase())
        .collect();
    let s_filter = q
        .slot
        .as_deref()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty());

    // Build language-specific socketables index from mods (matching ModDatabase._build_socketables_index).
    let mut by_name: BTreeMap<String, (Vec<Value>, Vec<Value>, HashSet<(String, String)>, HashSet<(String, String)>)> =
        BTreeMap::new();

    pack.with_conn(Some(lang), |conn| {
        let mut stmt = conn.prepare_cached(
            "SELECT payload_json FROM lang.i18n_records WHERE entity_type = 'mod'",
        )?;
        let mut rows = stmt.query([])?;
        while let Some(r) = rows.next()? {
            let m = parse_json(&r.get::<_, String>(0)?)?;
            let sk = s_field(&m, "source_key");
            if !SOCKETABLE_SOURCE_KEYS.contains(&sk) {
                continue;
            }
            let name = s_field(&m, "name").trim();
            if name.is_empty() {
                continue;
            }
            let cat = s_field(&m, "category");
            let grp = s_field(&m, "category_group");
            let txt = s_field(&m, "text");
            let key = (grp.to_string(), txt.to_string());
            let entry = by_name.entry(name.to_string()).or_default();
            let (list, seen) = if sk != "bonded" {
                (&mut entry.0, &mut entry.2)
            } else {
                (&mut entry.1, &mut entry.3)
            };
            if seen.insert(key) {
                list.push(json!({
                    "group": grp,
                    "categories": [cat],
                    "text": txt,
                }));
            } else if let Some(existing) = list.iter_mut().find(|e| {
                s_field(e, "group") == grp && s_field(e, "text") == txt
            }) {
                if let Some(cats) = existing.get_mut("categories").and_then(|v| v.as_array_mut()) {
                    if !cats.iter().any(|c| c.as_str() == Some(cat)) {
                        cats.push(Value::String(cat.to_string()));
                    }
                }
            }
        }
        Ok(())
    })?;

    let mut matched = Vec::new();
    for (name, (effs, bonds, _, _)) in by_name {
        if q.only_bonded && bonds.is_empty() {
            continue;
        }
        let eff_text = |list: &[Value]| -> String {
            list.iter()
                .map(|e| {
                    format!(
                        "{} {} {}",
                        s_field(e, "group"),
                        join_arr(e, "categories"),
                        s_field(e, "text")
                    )
                })
                .collect::<Vec<_>>()
                .join(" ")
        };
        if let Some(ref sf) = s_filter {
            let all_slots = effs
                .iter()
                .chain(bonds.iter())
                .map(|e| format!("{} {}", s_field(e, "group"), join_arr(e, "categories")))
                .collect::<Vec<_>>()
                .join(" ")
                .to_lowercase();
            if !all_slots.contains(sf) {
                continue;
            }
        }
        if !kws.is_empty() {
            let hay = format!("{} {} {}", name, eff_text(&effs), eff_text(&bonds)).to_lowercase();
            if !kws.iter().all(|kw| hay.contains(kw)) {
                continue;
            }
        }
        matched.push(json!({
            "name": name,
            "effects": effs,
            "bonded_effects": bonds,
        }));
    }

    let matched_count = matched.len();
    Ok(json!({
        "matched_count": matched_count,
        "truncated": matched_count > q.limit,
        "items": matched.into_iter().take(q.limit).collect::<Vec<_>>(),
    }))
}

pub fn search_atlas_passives(pack: &DataPack, lang: Lang, q: &AtlasQuery) -> Result<Value> {
    let kws: Vec<String> = normalize_keywords(&q.keywords, lang)
        .into_iter()
        .map(|k| k.to_lowercase())
        .collect();
    let nt = q
        .node_type
        .as_deref()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty());

    let raw_rows = pack.with_conn(Some(lang), |conn| {
        hybrid_fetch_records(conn, "atlas", &kws)
    })?;

    let mut matched = Vec::new();
    for (_, raw) in raw_rows {
        let n = parse_json(&raw)?;
        if let Some(ref f) = nt {
            if !s_field(&n, "node_type").to_lowercase().contains(f) {
                continue;
            }
        }
        if !kws.is_empty() {
            let hay = [
                s_field(&n, "name").to_string(),
                s_field(&n, "node_type").to_string(),
                join_arr(&n, "stats"),
            ]
            .join(" ")
            .to_lowercase();
            if !kws.iter().all(|kw| hay.contains(kw)) {
                continue;
            }
        }
        matched.push(n);
    }
    let matched_count = matched.len();
    Ok(json!({
        "matched_count": matched_count,
        "truncated": matched_count > q.limit,
        "items": matched.into_iter().take(q.limit).collect::<Vec<_>>(),
    }))
}

pub fn get_monster_stats(pack: &DataPack, lang: Lang, q: &MonsterStatsQuery) -> Result<Value> {
    let rows: Vec<Value> = pack.with_conn(Some(lang), |conn| {
        let mut stmt = conn.prepare_cached(
            "SELECT payload_json FROM lang.i18n_records WHERE entity_type = 'monster_stat' ORDER BY rowid",
        )?;
        let raw_list = stmt
            .query_map([], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        raw_list.into_iter().map(|s| parse_json(&s)).collect()
    })?;
    let items: Vec<Value> = rows
        .into_iter()
        .filter(|row| {
            let lv = row.get("level").and_then(|v| v.as_i64()).unwrap_or(0);
            if q.level.is_some_and(|want| lv != want) {
                return false;
            }
            if q.min_level.is_some_and(|mn| lv < mn) {
                return false;
            }
            if q.max_level.is_some_and(|mx| lv > mx) {
                return false;
            }
            true
        })
        .collect();
    Ok(json!({
        "matched_count": items.len(),
        "items": items,
    }))
}

pub fn search_spectres(pack: &DataPack, lang: Lang, q: &SpectreQuery) -> Result<Value> {
    let kws: Vec<String> = normalize_keywords(&q.keywords, lang)
        .into_iter()
        .map(|k| k.to_lowercase())
        .collect();
    let cat_q = q
        .category
        .as_deref()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty());
    let area_q = q
        .area
        .as_deref()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty());

    let raw_rows = pack.with_conn(Some(lang), |conn| {
        hybrid_fetch_records_indexed(conn, "spectre", &kws)
    })?;

    let mut matched = Vec::new();
    for (_, raw) in raw_rows {
        let s = parse_json(&raw)?;
        let sp_min = s.get("spectre_spirit_min").and_then(|v| v.as_i64());
        let sp_max = s.get("spectre_spirit_max").and_then(|v| v.as_i64());
        if q.only_spectre && s_field(&s, "spectre_spirit").is_empty() {
            continue;
        }
        if q.only_tame && s_field(&s, "tame_spirit").is_empty() {
            continue;
        }
        if let Some(mx) = q.max_spirit {
            if sp_min.is_none_or(|v| v > mx) {
                continue;
            }
        }
        if let Some(mn) = q.min_spirit {
            if sp_max.is_none_or(|v| v < mn) {
                continue;
            }
        }
        if let Some(ref cq) = cat_q {
            if !s_field(&s, "category").to_lowercase().contains(cq) {
                continue;
            }
        }
        if let Some(ref aq) = area_q {
            if !join_arr(&s, "areas").to_lowercase().contains(aq) {
                continue;
            }
        }
        if !kws.is_empty() {
            let hay = [
                s_field(&s, "name").to_string(),
                s_field(&s, "name_en").to_string(),
                s_field(&s, "name_zh").to_string(),
                s_field(&s, "slug").to_string(),
                s_field(&s, "category").to_string(),
                s_field(&s, "spectre_spirit").to_string(),
                s_field(&s, "tame_spirit").to_string(),
                join_arr(&s, "areas"),
                join_arr(&s, "skills"),
            ]
            .join(" ")
            .to_lowercase();
            if !kws.iter().all(|kw| hay.contains(kw)) {
                continue;
            }
        }
        matched.push(s);
    }
    let matched_count = matched.len();
    Ok(json!({
        "matched_count": matched_count,
        "truncated": matched_count > q.limit,
        "items": matched.into_iter().take(q.limit).collect::<Vec<_>>(),
    }))
}

pub fn search_catalysts(
    pack: &DataPack,
    lang: Lang,
    keywords: &[String],
    limit: usize,
) -> Result<Value> {
    let kws: Vec<String> = normalize_keywords(keywords, lang)
        .into_iter()
        .map(|k| k.to_lowercase())
        .collect();
    let raw_rows = pack.with_conn(Some(lang), |conn| {
        hybrid_fetch_records(conn, "catalyst", &kws)
    })?;
    let mut matched = Vec::new();
    for (_, raw) in raw_rows {
        let c = parse_json(&raw)?;
        if !kws.is_empty() {
            let hay = [
                s_field(&c, "name"),
                s_field(&c, "target_tag"),
                s_field(&c, "description"),
            ]
            .join(" ")
            .to_lowercase();
            if !kws.iter().all(|kw| hay.contains(kw)) {
                continue;
            }
        }
        matched.push(c);
    }
    let matched_count = matched.len();
    Ok(json!({
        "matched_count": matched_count,
        "truncated": matched_count > limit,
        "items": matched.into_iter().take(limit).collect::<Vec<_>>(),
    }))
}

pub fn search_quest_rewards(pack: &DataPack, lang: Lang, q: &QuestRewardQuery) -> Result<Value> {
    let kws: Vec<String> = normalize_keywords(&q.keywords, lang)
        .into_iter()
        .map(|k| k.to_lowercase())
        .collect();
    let cat_f = q
        .category
        .as_deref()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty());
    let act_f = q
        .act
        .as_deref()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty());

    let raw_rows = pack.with_conn(Some(lang), |conn| {
        hybrid_fetch_records(conn, "quest", &kws)
    })?;

    let mut matched = Vec::new();
    for (_, raw) in raw_rows {
        let qr = parse_json(&raw)?;
        if let Some(ref cf) = cat_f {
            if !s_field(&qr, "category").to_lowercase().contains(cf) {
                continue;
            }
        }
        if let Some(ref af) = act_f {
            if !s_field(&qr, "act").to_lowercase().contains(af) {
                continue;
            }
        }
        if !kws.is_empty() {
            let hay = [
                s_field(&qr, "name").to_string(),
                s_field(&qr, "category").to_string(),
                s_field(&qr, "act").to_string(),
                join_arr(&qr, "rewards"),
                s_field(&qr, "location").to_string(),
            ]
            .join(" ")
            .to_lowercase();
            if !kws.iter().all(|kw| hay.contains(kw)) {
                continue;
            }
        }
        matched.push(qr);
    }
    let matched_count = matched.len();
    Ok(json!({
        "matched_count": matched_count,
        "truncated": matched_count > q.limit,
        "items": matched.into_iter().take(q.limit).collect::<Vec<_>>(),
    }))
}

pub fn search_waystones(pack: &DataPack, lang: Lang, q: &WaystoneQuery) -> Result<Value> {
    let kws: Vec<String> = normalize_keywords(&q.keywords, lang)
        .into_iter()
        .map(|k| k.to_lowercase())
        .collect();
    let sec_f = q
        .section
        .as_deref()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty());
    let af_f = q
        .affix_type
        .as_deref()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty());

    let raw_rows = pack.with_conn(Some(lang), |conn| {
        hybrid_fetch_records(conn, "waystone", &kws)
    })?;

    let mut matched = Vec::new();
    for (_, raw) in raw_rows {
        let w = parse_json(&raw)?;
        if let Some(ref sf) = sec_f {
            if !s_field(&w, "section").to_lowercase().contains(sf) {
                continue;
            }
        }
        if let Some(ref af) = af_f {
            if !s_field(&w, "affix_type").to_lowercase().contains(af) {
                continue;
            }
        }
        if !kws.is_empty() {
            let lv_s = match w.get("level") {
                Some(Value::String(s)) => s.clone(),
                Some(Value::Null) | None => String::new(),
                Some(other) => other.to_string(),
            };
            let hay = [
                s_field(&w, "section").to_string(),
                s_field(&w, "name").to_string(),
                s_field(&w, "affix_type").to_string(),
                lv_s,
                s_field(&w, "text").to_string(),
            ]
            .join(" ")
            .to_lowercase();
            if !kws.iter().all(|kw| hay.contains(kw)) {
                continue;
            }
        }
        matched.push(w);
    }
    let matched_count = matched.len();
    Ok(json!({
        "matched_count": matched_count,
        "truncated": matched_count > q.limit,
        "items": matched.into_iter().take(q.limit).collect::<Vec<_>>(),
    }))
}

// ---------------------------------------------------------------------------
// 7. slug_map & hover_data & generic CatalogKind dispatch
// ---------------------------------------------------------------------------

/// Export the `slug_map` table for a given `kind` (and optional `lang`) as JSON entries.
/// Lazily cached per `(kind, lang)` on the `DataPack`.
pub fn get_slug_map(pack: &DataPack, kind: &str, lang: Option<Lang>) -> Result<Value> {
    let skind = normalize_slug_kind(kind);
    let lang_key = lang.map(Lang::as_str).unwrap_or("all");
    let cache_key = format!("catalog:slug_map:{skind}:{lang_key}");
    let cached = pack.get_or_try_init_json_cache(&cache_key, || {
        let entries: Vec<Value> = pack.with_conn(None, |conn| {
            let mut out = Vec::new();
            if let Some(l) = lang {
                let mut stmt = conn.prepare_cached(
                    "SELECT lang, alias_lower, slug FROM slug_map WHERE kind = ?1 AND lang = ?2 ORDER BY alias_lower, slug",
                )?;
                let mut rows = stmt.query([skind, l.as_str()])?;
                while let Some(r) = rows.next()? {
                    out.push(json!({
                        "lang": r.get::<_, String>(0)?,
                        "alias": r.get::<_, String>(1)?,
                        "slug": r.get::<_, String>(2)?,
                    }));
                }
            } else {
                let mut stmt = conn.prepare_cached(
                    "SELECT lang, alias_lower, slug FROM slug_map WHERE kind = ?1 ORDER BY lang, alias_lower, slug",
                )?;
                let mut rows = stmt.query([skind])?;
                while let Some(r) = rows.next()? {
                    out.push(json!({
                        "lang": r.get::<_, String>(0)?,
                        "alias": r.get::<_, String>(1)?,
                        "slug": r.get::<_, String>(2)?,
                    }));
                }
            }
            Ok(out)
        })?;
        Ok(json!({
            "kind": skind,
            "count": entries.len(),
            "items": entries,
        }))
    })?;
    Ok((*cached).clone())
}

/// Fetch tooltip hover payload for an entity (`skill`, `unique`, `unique_card`, `base`,
/// `keyword`, `anoint`, `passive`, etc.).
/// Lazily cached on the `DataPack` when no per-request `gem_level` filter is provided; missing
/// entities are not cached to avoid unbounded growth.
pub fn get_hover_data(
    pack: &DataPack,
    lang: Lang,
    entity_type: &str,
    id_or_slug: &str,
    gem_level: Option<u32>,
) -> Result<Option<Value>> {
    let et = normalize_slug_kind(entity_type);
    if gem_level.is_none() {
        let cache_key = format!("catalog:hover:{}:{et}:{id_or_slug}", lang.as_str());
        return match pack.get_or_try_init_json_cache(&cache_key, || {
            compute_hover_data(pack, lang, et, id_or_slug, None)?
                .ok_or_else(|| CoreError::NotFound(String::new()))
        }) {
            Ok(cached) => Ok(Some((*cached).clone())),
            Err(CoreError::NotFound(_)) => Ok(None),
            Err(e) => Err(e),
        };
    }
    compute_hover_data(pack, lang, et, id_or_slug, gem_level)
}

fn compute_hover_data(
    pack: &DataPack,
    lang: Lang,
    et: &str,
    id_or_slug: &str,
    gem_level: Option<u32>,
) -> Result<Option<Value>> {
    let raw_opt: Option<String> = pack.with_conn(Some(lang), |conn| {
        let mut stmt = conn.prepare_cached(
            "SELECT payload_json FROM lang.i18n_records WHERE entity_type = ?1 AND entity_id = ?2",
        )?;
        let mut rows = stmt.query([et, id_or_slug])?;
        if let Some(r) = rows.next()? {
            Ok(Some(r.get::<_, String>(0)?))
        } else {
            Ok(None)
        }
    })?;
    let Some(raw) = raw_opt else {
        return Ok(None);
    };
    let rec = parse_json(&raw)?;
    match et {
        "skill" => Ok(Some(json!({
            "entity_type": "skill",
            "slug": s_field(&rec, "slug"),
            "name": s_field(&rec, "name"),
            "icon": skill_icon_web_path(&rec),
            "hover": gem_hover(&rec, gem_level.unwrap_or(0)),
        }))),
        "unique" => {
            let card: Option<Value> = pack.with_conn(Some(lang), |conn| {
                let mut stmt = conn.prepare_cached(
                    "SELECT payload_json FROM lang.i18n_records WHERE entity_type = 'unique_card' AND entity_id = ?1",
                )?;
                let mut rows = stmt.query([id_or_slug])?;
                if let Some(r) = rows.next()? {
                    Ok(Some(parse_json(&r.get::<_, String>(0)?)?))
                } else {
                    Ok(None)
                }
            })?;
            Ok(Some(json!({
                "entity_type": "unique",
                "slug": s_field(&rec, "slug"),
                "name": s_field(&rec, "name"),
                "icon": unique_icon_web_path(&rec),
                "data": rec,
                "card": card,
            })))
        }
        "base" => Ok(Some(json!({
            "entity_type": "base",
            "slug": s_field(&rec, "slug"),
            "name": s_field(&rec, "name"),
            "icon": base_icon_web_path(&rec),
            "data": rec,
        }))),
        _ => Ok(Some(json!({
            "entity_type": et,
            "id": id_or_slug,
            "data": rec,
        }))),
    }
}

/// Uniform dispatcher across all 19 `CatalogKind` datasets.
pub fn query_catalog(
    pack: &DataPack,
    kind: CatalogKind,
    lang: Lang,
    params: &Value,
    user_tags: &HashMap<String, Vec<String>>,
) -> Result<Value> {
    let parse_p = |val: &Value| -> Result<serde_json::Value> {
        if val.is_null() {
            Ok(json!({}))
        } else {
            Ok(normalize_catalog_query_json(val.clone()))
        }
    };
    let p = parse_p(params)?;
    match kind {
        CatalogKind::Mods => {
            let q: ModQuery = serde_json::from_value(p).map_err(|e| CoreError::InvalidInput(e.to_string()))?;
            search_mods(pack, lang, &q)
        }
        CatalogKind::Uniques => {
            let q: UniqueQuery = serde_json::from_value(p).map_err(|e| CoreError::InvalidInput(e.to_string()))?;
            search_uniques(pack, lang, &q, user_tags)
        }
        CatalogKind::Bases => {
            let q: BaseQuery = serde_json::from_value(p).map_err(|e| CoreError::InvalidInput(e.to_string()))?;
            search_bases(pack, lang, &q)
        }
        CatalogKind::Skills => {
            let q: SkillQuery = serde_json::from_value(p).map_err(|e| CoreError::InvalidInput(e.to_string()))?;
            search_skills(pack, lang, &q)
        }
        CatalogKind::VaalEnchants => {
            let q: VaalEnchantQuery = serde_json::from_value(p).map_err(|e| CoreError::InvalidInput(e.to_string()))?;
            search_vaal_enchants(pack, lang, &q)
        }
        CatalogKind::MonsterMods => {
            let q: MonsterModQuery = serde_json::from_value(p).map_err(|e| CoreError::InvalidInput(e.to_string()))?;
            search_monster_mods(pack, lang, &q)
        }
        CatalogKind::Anoints => {
            let q: AnointQuery = serde_json::from_value(p).map_err(|e| CoreError::InvalidInput(e.to_string()))?;
            search_anoints(pack, lang, &q)
        }
        CatalogKind::Ascendancies => {
            let name = p.get("name").and_then(|v| v.as_str());
            get_ascendancy(pack, lang, name)
        }
        CatalogKind::Bosses => {
            let q: BossQuery = serde_json::from_value(p).map_err(|e| CoreError::InvalidInput(e.to_string()))?;
            search_bosses(pack, lang, &q)
        }
        CatalogKind::Crafting => {
            let q: CraftingQuery = serde_json::from_value(p).map_err(|e| CoreError::InvalidInput(e.to_string()))?;
            search_crafting(pack, lang, &q)
        }
        CatalogKind::Constants => {
            let q: ConstantsQuery = serde_json::from_value(p).map_err(|e| CoreError::InvalidInput(e.to_string()))?;
            search_constants(pack, lang, &q)
        }
        CatalogKind::Keywords => {
            let kw_fallback = p.get("keywords").and_then(|v| match v {
                Value::String(s) => Some(s.clone()),
                Value::Array(a) => Some(
                    a.iter()
                        .filter_map(Value::as_str)
                        .collect::<Vec<_>>()
                        .join(" "),
                ),
                _ => None,
            });
            let query = p
                .get("query")
                .or_else(|| p.get("q"))
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty())
                .or(kw_fallback.as_deref())
                .unwrap_or("");
            let limit = p.get("limit").and_then(|v| v.as_u64()).unwrap_or(15) as usize;
            search_keywords(pack, lang, query, limit)
        }
        CatalogKind::Socketables => {
            let q: SocketableQuery = serde_json::from_value(p).map_err(|e| CoreError::InvalidInput(e.to_string()))?;
            search_socketables(pack, lang, &q)
        }
        CatalogKind::AtlasTree => {
            let q: AtlasQuery = serde_json::from_value(p).map_err(|e| CoreError::InvalidInput(e.to_string()))?;
            search_atlas_passives(pack, lang, &q)
        }
        CatalogKind::MonsterStats => {
            let q: MonsterStatsQuery = serde_json::from_value(p).map_err(|e| CoreError::InvalidInput(e.to_string()))?;
            get_monster_stats(pack, lang, &q)
        }
        CatalogKind::Spectres => {
            let q: SpectreQuery = serde_json::from_value(p).map_err(|e| CoreError::InvalidInput(e.to_string()))?;
            search_spectres(pack, lang, &q)
        }
        CatalogKind::Catalysts => {
            let q: CatalystQuery = serde_json::from_value(p).map_err(|e| CoreError::InvalidInput(e.to_string()))?;
            search_catalysts(pack, lang, &q.keywords, q.limit)
        }
        CatalogKind::QuestRewards => {
            let q: QuestRewardQuery = serde_json::from_value(p).map_err(|e| CoreError::InvalidInput(e.to_string()))?;
            search_quest_rewards(pack, lang, &q)
        }
        CatalogKind::Waystones => {
            let q: WaystoneQuery = serde_json::from_value(p).map_err(|e| CoreError::InvalidInput(e.to_string()))?;
            search_waystones(pack, lang, &q)
        }
    }
}

// ---------------------------------------------------------------------------
// 8. rank_skills_by_level (1–40 tables)
// ---------------------------------------------------------------------------

/// Scan all gems' 1–40 `level_effect` tables and rank by `attack_multiplier`, `spell_damage`,
/// or `mana` at the requested level.
pub fn rank_skills_by_level(pack: &DataPack, lang: Lang, q: &RankSkillsQuery) -> Result<Value> {
    const SKIP_COLS: &[&str] = &[
        "等级",
        "Requires 等级",
        "力量",
        "敏捷",
        "智慧",
        "魔力",
        "Level",
        "Requires Level",
        "Str",
        "Dex",
        "Int",
        "Mana",
        "Cost",
    ];
    let lv_str = q.level.to_string();
    let tf_low = q
        .tag_filter
        .as_deref()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty());

    let skills: Vec<Value> = pack.with_conn(Some(lang), |conn| {
        let mut stmt = conn.prepare_cached(
            "SELECT payload_json FROM lang.i18n_records WHERE entity_type = 'skill' ORDER BY rowid",
        )?;
        let raw_list = stmt
            .query_map([], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        raw_list.into_iter().map(|s| parse_json(&s)).collect()
    })?;

    let scanned_gems = skills.len();
    let mut ranked: Vec<(f64, Value)> = Vec::new();

    for g in skills {
        if let Some(ref tf) = tf_low {
            let blob = [
                s_field(&g, "type_line").to_string(),
                s_field(&g, "tags").to_string(),
                join_arr(&g, "active_types"),
                s_field(&g, "category").to_string(),
            ]
            .join(" ")
            .to_lowercase();
            if !blob.contains(tf) {
                continue;
            }
        }
        let Some(le) = g.get("level_effect").and_then(|v| v.as_object()) else {
            continue;
        };
        let (Some(headers), Some(rows)) = (
            le.get("headers").and_then(|v| v.as_array()),
            le.get("rows").and_then(|v| v.as_array()),
        ) else {
            continue;
        };
        let Some(target_row) = rows.iter().find_map(|r| {
            let arr = r.as_array()?;
            let first = arr.first()?.as_str().unwrap_or("");
            if first.trim() == lv_str {
                Some(arr)
            } else {
                None
            }
        }) else {
            continue;
        };

        let mut best_score = 0.0_f64;
        let mut best_col = String::new();
        let mut best_val = String::new();
        let mut all_cols: Map<String, Value> = Map::new();

        for (h_val, c_val) in headers.iter().skip(1).zip(target_row.iter().skip(1)) {
            let h = h_val.as_str().unwrap_or("");
            let val = c_val.as_str().unwrap_or("");
            if val.is_empty() {
                continue;
            }
            all_cols.insert(h.to_string(), Value::String(val.to_string()));
            match q.metric.as_str() {
                "mana" => {
                    if matches!(h, "魔力" | "Mana" | "Cost") {
                        let mx = max_number(val);
                        if mx > 0.0 {
                            best_score = mx;
                            best_col = h.to_string();
                            best_val = val.to_string();
                        }
                    }
                }
                "attack_multiplier" => {
                    if SKIP_COLS.contains(&h) || !val.contains('%') {
                        continue;
                    }
                    let mx = max_number(val);
                    if mx > best_score {
                        best_score = mx;
                        best_col = h.to_string();
                        best_val = val.to_string();
                    }
                }
                "spell_damage" => {
                    if SKIP_COLS.contains(&h) || val.contains('%') {
                        continue;
                    }
                    if !h.contains("伤害") && !h.to_lowercase().contains("damage") {
                        continue;
                    }
                    let cleaned = val.replace(',', " ");
                    let nums: Vec<f64> = NUMBER_RE
                        .find_iter(&cleaned)
                        .filter_map(|m| m.as_str().parse::<f64>().ok())
                        .collect();
                    if !nums.is_empty() {
                        let avg = nums.iter().sum::<f64>() / nums.len() as f64;
                        if avg > best_score {
                            best_score = avg;
                            best_col = h.to_string();
                            best_val = val.to_string();
                        }
                    }
                }
                _ => {}
            }
        }

        if best_score > 0.0 {
            ranked.push((
                best_score,
                json!({
                    "name": g.get("name").cloned().unwrap_or(Value::Null),
                    "slug": g.get("slug").cloned().unwrap_or(Value::Null),
                    "category": g.get("category").cloned().unwrap_or(Value::Null),
                    "type_line": g.get("type_line").cloned().unwrap_or(Value::Null),
                    "tags": g.get("tags").cloned().unwrap_or(Value::Null),
                    "level": q.level,
                    "metric_column": best_col,
                    "metric_value": best_val,
                    "score": round2(best_score),
                    "level_row": Value::Object(all_cols),
                }),
            ));
        }
    }

    ranked.sort_by(|a, b| {
        b.0.partial_cmp(&a.0)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    let matched_count = ranked.len();
    let top_items: Vec<Value> = ranked.into_iter().take(q.top_n).map(|(_, v)| v).collect();

    Ok(json!({
        "level": q.level,
        "metric": q.metric,
        "tag_filter": q.tag_filter,
        "scanned_gems": scanned_gems,
        "matched_count": matched_count,
        "top_items": top_items,
    }))
}

// ---------------------------------------------------------------------------
// 9. search_mechanism (cross-dataset stacking / conversion / cost search)
// ---------------------------------------------------------------------------

fn synonym_expand(lang: Lang, key: &str) -> Vec<String> {
    if lang == Lang::En {
        let low = key.to_lowercase();
        let list: &[&str] = match low.as_str() {
            "life" | "hp" => &["maximum life", "life"],
            "mana" => &["maximum mana", "mana"],
            "es" | "energy shield" => &["energy shield"],
            "crit" => &["critical hit chance", "critical damage", "critical"],
            "damage" => &["damage", "thorns", "ignite", "bleed", "poison"],
            "dps" => &["damage", "critical", "attack speed", "cast speed"],
            "leech" => &["life leech", "leech"],
            "thorns" => &["thorns"],
            "attack speed" => &["attack speed", "skill speed"],
            "cast speed" => &["cast speed", "skill speed"],
            _ => return vec![low],
        };
        list.iter().map(|s| (*s).to_string()).collect()
    } else {
        let list: &[&str] = match key {
            "生命" | "生命值" | "血量" => &["生命上限", "生命"],
            "魔力" | "蓝量" => &["魔力上限", "魔力"],
            "护盾" | "ES" => &["能量护盾"],
            "暴击" => &["暴击率", "暴击几率", "暴击伤害"],
            "暴击率" => &["暴击率", "暴击几率"],
            "输出" => &["伤害", "暴击", "荆棘", "点燃", "流血", "中毒", "腐化之血", "异常"],
            "伤害" => &["伤害", "荆棘", "点燃", "流血", "中毒", "腐化之血"],
            "吸血" => &["生命偷取"],
            "反伤" => &["荆棘"],
            "攻速" => &["攻击速度", "技能速度"],
            "施法速度" => &["施法速度", "技能速度"],
            _ => return vec![key.to_string()],
        };
        list.iter().map(|s| (*s).to_string()).collect()
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct MechModKey {
    mech_type: String,
    source: String,
    affix_type: String,
    name: String,
    level_int: i64,
    level_key: String,
    text: String,
    weight_key: String,
    mod_family: String,
}

/// Cross-dataset mechanism discovery (scaling / conversion / cost & sacrifice) across uniques,
/// mods, and skills. Matches upstream `ModDatabase.search_mechanism`.
pub fn search_mechanism(
    pack: &DataPack,
    lang: Lang,
    q: &MechanismQuery,
    user_tags: &HashMap<String, Vec<String>>,
) -> Result<Value> {
    let goal = q
        .goal
        .clone()
        .unwrap_or_else(|| if lang == Lang::En { "damage" } else { "伤害" }.to_string());
    let stat_key = normalize_query_text(&q.core_stat, lang);
    let goal_key = if goal.is_empty() {
        String::new()
    } else {
        normalize_query_text(&goal, lang)
    };
    let stat_terms = synonym_expand(lang, &stat_key);
    let goal_terms = if goal_key.is_empty() {
        Vec::new()
    } else {
        synonym_expand(lang, &goal_key)
    };

    let (mech_patterns, noise_phrases): (&[(&str, &[&str])], &[&str]) = if lang == Lang::En {
        (
            &[
                ("Scaling", &["per "]),
                ("Conversion/Extra", &["as extra", "converted", "added", "gain "]),
                ("Cost/Sacrifice", &["cost", "sacrifice"]),
            ],
            &[
                "life leech",
                "mana leech",
                "regenerated per second",
                "regenerate ",
                "life on kill",
                "life on hit",
                "recouped as life",
                "lose ",
            ],
        )
    } else {
        (
            &[
                ("缩放型", &["每"]),
                ("转化/附加型", &["相当于", "等同", "转化为", "附加", "造成"]),
                ("消耗/献祭型", &["消耗", "献祭"]),
            ],
            &[
                "生命偷取",
                "魔力偷取",
                "每秒再生",
                "每秒回复",
                "每击败",
                "每击中一名敌人获得",
                "吸纳为生命",
                "每秒失去",
            ],
        )
    };

    let mut out = json!({
        "core_stat": q.core_stat,
        "expanded_stat_terms": stat_terms,
        "goal": goal,
        "scope": q.scope,
    });
    let out_obj = out.as_object_mut().expect("object");

    // 1. Uniques & 2. Mods
    if matches!(q.scope.as_str(), "all" | "equipment") {
        let skill_icons = load_skill_icon_map(pack, lang)?;
        let uniques: Vec<Value> = pack.with_conn(Some(lang), |conn| {
            let mut stmt = conn.prepare_cached(
                "SELECT payload_json FROM lang.i18n_records WHERE entity_type = 'unique' ORDER BY rowid",
            )?;
            let raw_list = stmt
                .query_map([], |r| r.get::<_, String>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            raw_list.into_iter().map(|s| parse_json(&s)).collect()
        })?;

        let mut unique_hits: Vec<(i64, String, Value)> = Vec::new();
        for u in uniques {
            let mut mod_lines: Vec<String> = Vec::new();
            for field in [
                "implicit_mods",
                "explicit_mods",
                "cultivated_mods",
                "affinity_mods",
                "exclusive_mods",
            ] {
                mod_lines.extend(str_vec(&u, field));
            }
            let mut matched_types: Vec<String> = Vec::new();
            let mut matched_lines: Vec<String> = Vec::new();
            let mut has_goal = false;

            for ln in &mod_lines {
                let ln_cmp = if lang == Lang::En {
                    ln.to_lowercase()
                } else {
                    ln.clone()
                };
                if !stat_terms.iter().any(|st| ln_cmp.contains(st)) {
                    continue;
                }
                if noise_phrases.iter().any(|np| ln_cmp.contains(np)) {
                    continue;
                }
                for (mtype, mwords) in mech_patterns {
                    if mwords.iter().any(|mw| ln_cmp.contains(mw)) {
                        if !matched_types.iter().any(|x| x == mtype) {
                            matched_types.push((*mtype).to_string());
                        }
                        if !matched_lines.iter().any(|x| x == ln) {
                            matched_lines.push(ln.clone());
                        }
                        if goal_terms.is_empty() || goal_terms.iter().any(|gt| ln_cmp.contains(gt))
                        {
                            has_goal = true;
                        }
                    }
                }
            }
            if !matched_lines.is_empty() {
                let primary_hit = matched_lines.iter().any(|l| {
                    let cmp = if lang == Lang::En {
                        l.to_lowercase()
                    } else {
                        l.clone()
                    };
                    cmp.contains(&stat_terms[0])
                });
                let score = (if has_goal { 10 } else { 0 })
                    + (if primary_hit { 3 } else { 0 })
                    + matched_lines.len() as i64;
                let fmt = format_unique_item(&u, &skill_icons, user_tags);
                let name = s_field(&fmt, "name").to_string();
                unique_hits.push((
                    score,
                    name,
                    json!({
                        "name": fmt["name"],
                        "base_type": fmt["base_type"],
                        "item_class": fmt["item_class"],
                        "requirements": fmt["requirements"],
                        "mechanism_types": matched_types,
                        "matched_lines": matched_lines,
                        "explicit_mods": fmt["explicit_mods"],
                        "cultivated_mods": fmt["cultivated_mods"],
                    }),
                ));
            }
        }
        unique_hits.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
        out_obj.insert("unique_matched_count".to_string(), json!(unique_hits.len()));
        out_obj.insert(
            "uniques".to_string(),
            Value::Array(
                unique_hits
                    .into_iter()
                    .take(q.limit_uniques)
                    .map(|(_, _, v)| v)
                    .collect(),
            ),
        );

        // Mods
        let mods: Vec<Value> = pack.with_conn(Some(lang), |conn| {
            let mut stmt = conn.prepare_cached(
                "SELECT payload_json FROM lang.i18n_records WHERE entity_type = 'mod' ORDER BY rowid",
            )?;
            let raw_list = stmt
                .query_map([], |r| r.get::<_, String>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            raw_list.into_iter().map(|s| parse_json(&s)).collect()
        })?;
        let mut mod_grouped: HashMap<MechModKey, (Value, Value, BTreeSet<String>)> = HashMap::new();
        for m in mods {
            let txt = s_field(&m, "text");
            let txt_cmp = if lang == Lang::En {
                txt.to_lowercase()
            } else {
                txt.to_string()
            };
            if !stat_terms.iter().any(|st| txt_cmp.contains(st)) {
                continue;
            }
            if noise_phrases.iter().any(|np| txt_cmp.contains(np)) {
                continue;
            }
            let mut hit_type: Option<&str> = None;
            for (mtype, mwords) in mech_patterns {
                if mwords.iter().any(|mw| txt_cmp.contains(mw)) {
                    hit_type = Some(*mtype);
                    break;
                }
            }
            let Some(ht) = hit_type else {
                continue;
            };
            if !goal_terms.is_empty()
                && !goal_terms.iter().any(|gt| txt_cmp.contains(gt))
                && !matches!(ht, "消耗/献祭型" | "Cost/Sacrifice")
            {
                continue;
            }
            let raw_name = s_field(&m, "name");
            let lv_val = m.get("level").cloned().unwrap_or(Value::Null);
            let w_val = m.get("weight").cloned().unwrap_or(json!(0));
            let key = MechModKey {
                mech_type: ht.to_string(),
                source: s_field(&m, "source").to_string(),
                affix_type: s_field(&m, "affix_type").to_string(),
                name: if raw_name.is_empty() { "-" } else { raw_name }.to_string(),
                level_int: lv_val.as_i64().unwrap_or(0),
                level_key: lv_val.to_string(),
                text: txt.to_string(),
                weight_key: w_val.to_string(),
                mod_family: str_vec(&m, "mod_family").join("/"),
            };
            let entry = mod_grouped
                .entry(key)
                .or_insert_with(|| (lv_val, w_val, BTreeSet::new()));
            entry.2.insert(s_field(&m, "category").to_string());
        }

        let mut mod_entries: Vec<(MechModKey, Value, Value, BTreeSet<String>)> = mod_grouped
            .into_iter()
            .map(|(k, (lv, w, cats))| (k, lv, w, cats))
            .collect();
        mod_entries.sort_by(|a, b| {
            a.0.mech_type
                .cmp(&b.0.mech_type)
                .then_with(|| a.0.source.cmp(&b.0.source))
                .then_with(|| a.0.affix_type.cmp(&b.0.affix_type))
                .then_with(|| a.0.name.cmp(&b.0.name))
                .then_with(|| a.0.level_int.cmp(&b.0.level_int))
                .then_with(|| a.0.text.cmp(&b.0.text))
                .then_with(|| a.0.weight_key.cmp(&b.0.weight_key))
                .then_with(|| a.0.mod_family.cmp(&b.0.mod_family))
        });
        out_obj.insert("mod_matched_count".to_string(), json!(mod_entries.len()));
        out_obj.insert(
            "mods".to_string(),
            Value::Array(
                mod_entries
                    .into_iter()
                    .take(q.limit_mods)
                    .map(|(k, lv, w, cats)| {
                        json!({
                            "mechanism_type": k.mech_type,
                            "source": k.source,
                            "affix_type": k.affix_type,
                            "name": k.name,
                            "level": lv,
                            "text": k.text,
                            "weight": w,
                            "mod_family": k.mod_family,
                            "categories": cats.into_iter().collect::<Vec<_>>(),
                        })
                    })
                    .collect(),
            ),
        );
    }

    // 3. Skills
    if matches!(q.scope.as_str(), "all" | "skills") {
        let skills: Vec<Value> = pack.with_conn(Some(lang), |conn| {
            let mut stmt = conn.prepare_cached(
                "SELECT payload_json FROM lang.i18n_records WHERE entity_type = 'skill' ORDER BY rowid",
            )?;
            let raw_list = stmt
                .query_map([], |r| r.get::<_, String>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            raw_list.into_iter().map(|s| parse_json(&s)).collect()
        })?;
        let mut skill_hits: Vec<(i64, String, Value)> = Vec::new();
        for s in skills {
            let mut s_lines: Vec<String> = Vec::new();
            let desc = s_field(&s, "description");
            if !desc.is_empty() {
                s_lines.push(desc.to_string());
            }
            s_lines.extend(str_vec(&s, "explicit_mods"));
            s_lines.extend(str_vec(&s, "quality_mods"));

            let mut matched_types: Vec<String> = Vec::new();
            let mut matched_lines: Vec<String> = Vec::new();
            let mut has_goal = false;

            // Match upstream agent_demo.py exact line comparison.
            for ln in &s_lines {
                if !stat_terms.iter().any(|st| ln.contains(st)) {
                    continue;
                }
                if noise_phrases.iter().any(|np| ln.contains(np)) {
                    continue;
                }
                for (mtype, mwords) in mech_patterns {
                    if mwords.iter().any(|mw| ln.contains(mw)) {
                        if !matched_types.iter().any(|x| x == mtype) {
                            matched_types.push((*mtype).to_string());
                        }
                        if !matched_lines.iter().any(|x| x == ln) {
                            matched_lines.push(ln.clone());
                        }
                        if goal_terms.is_empty() || goal_terms.iter().any(|gt| ln.contains(gt)) {
                            has_goal = true;
                        }
                    }
                }
            }
            if !matched_lines.is_empty() {
                let is_true_scaling = matched_lines.iter().any(|l| {
                    (l.contains('每')
                        && ["附加", "提高", "获得", "总增", "造成"]
                            .iter()
                            .any(|w| l.contains(w)))
                        || ["相当于", "等同", "转化为"].iter().any(|w| l.contains(w))
                });
                let is_enemy_break = matched_lines
                    .iter()
                    .all(|l| (l.contains("破损") || l.contains("粉碎")) && !l.contains('每'));
                let score = (if is_true_scaling { 20 } else { 0 })
                    + (if has_goal { 10 } else { 0 })
                    + (if matched_lines.iter().any(|l| l.contains(&stat_terms[0])) {
                        3
                    } else {
                        0
                    })
                    - (if is_enemy_break { 8 } else { 0 })
                    + matched_lines.len() as i64;
                let name = s_field(&s, "name").to_string();
                skill_hits.push((
                    score,
                    name,
                    json!({
                        "slug": s.get("slug").cloned().unwrap_or(Value::Null),
                        "name": s.get("name").cloned().unwrap_or(Value::Null),
                        "category": s.get("category").cloned().unwrap_or(Value::Null),
                        "type_line": s.get("type_line").cloned().unwrap_or(Value::Null),
                        "tags": s.get("tags").cloned().unwrap_or(Value::Null),
                        "mechanism_types": matched_types,
                        "matched_lines": matched_lines,
                        "explicit_mods": s.get("explicit_mods").cloned().unwrap_or_else(|| json!([])),
                    }),
                ));
            }
        }
        skill_hits.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
        out_obj.insert("skill_matched_count".to_string(), json!(skill_hits.len()));
        out_obj.insert(
            "skills".to_string(),
            Value::Array(
                skill_hits
                    .into_iter()
                    .take(q.limit_skills)
                    .map(|(_, _, v)| v)
                    .collect(),
            ),
        );
    }

    Ok(out)
}

// ---------------------------------------------------------------------------
// Unit & Golden Parity Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::str::FromStr;

    fn repo_root() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("..")
    }

    fn test_pack() -> DataPack {
        DataPack::open(repo_root().join("dist").join("packs").join("1.0.1"))
            .expect("open compiled 1.0.1 datapack")
    }

    fn load_goldens() -> Value {
        let raw = std::fs::read_to_string(
            repo_root()
                .join("tools")
                .join("parity")
                .join("goldens")
                .join("catalog_queries.json"),
        )
        .expect("read catalog_queries.json");
        serde_json::from_str(&raw).expect("parse catalog_queries.json")
    }

    fn str_vec_from_val(v: Option<&Value>) -> Vec<String> {
        v.and_then(|x| x.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|i| i.as_str().map(str::to_string))
                    .collect()
            })
            .unwrap_or_default()
    }

    #[test]
    fn golden_mod_searches_match_exact() {
        let pack = test_pack();
        let goldens = load_goldens();
        for (idx, case) in goldens["mod_searches"].as_array().unwrap().iter().enumerate() {
            let lang = Lang::from_str(case["lang"].as_str().unwrap()).unwrap();
            let q = ModQuery {
                keywords: str_vec_from_val(case.get("keywords")),
                category: case.get("category").and_then(|v| v.as_str()).map(str::to_string),
                limit: case["limit"].as_u64().unwrap() as usize,
                ..Default::default()
            };
            let got = search_mods(&pack, lang, &q).unwrap();
            let want = &case["result"];
            assert_eq!(
                got["matched_raw_rows"], want["matched_raw_rows"],
                "mod_searches[{idx}] matched_raw_rows mismatch (lang={lang}, kw={:?}, cat={:?})",
                q.keywords, q.category
            );
            assert_eq!(
                got["grouped_count"], want["grouped_count"],
                "mod_searches[{idx}] grouped_count mismatch"
            );
            assert_eq!(
                got["truncated"], want["truncated"],
                "mod_searches[{idx}] truncated mismatch"
            );
            assert_eq!(
                got["items"], want["items"],
                "mod_searches[{idx}] items mismatch"
            );
        }
    }

    #[test]
    fn golden_anoints_bases_keywords_skills_spectres_uniques_vaal_match() {
        let pack = test_pack();
        let goldens = load_goldens();
        let empty_tags: HashMap<String, Vec<String>> = HashMap::new();

        for (idx, case) in goldens["anoints"].as_array().unwrap().iter().enumerate() {
            let inp = &case["input"];
            let lang = Lang::from_str(inp["lang"].as_str().unwrap()).unwrap();
            let q = AnointQuery {
                keywords: str_vec_from_val(inp.get("keywords")),
                limit: inp["limit"].as_u64().unwrap() as usize,
                ..Default::default()
            };
            let got = search_anoints(&pack, lang, &q).unwrap();
            let want = &case["result"];
            assert_eq!(got["matched_count"], want["matched_count"], "anoints[{idx}] count");
            assert_eq!(got["truncated"], want["truncated"], "anoints[{idx}] truncated");
            let got_slugs: Vec<&str> = got["items"].as_array().unwrap().iter().map(|x| s_field(x, "slug")).collect();
            let want_slugs: Vec<&str> = want["items"].as_array().unwrap().iter().map(|x| s_field(x, "slug")).collect();
            assert_eq!(got_slugs, want_slugs, "anoints[{idx}] slugs");
        }

        for (idx, case) in goldens["bases"].as_array().unwrap().iter().enumerate() {
            let inp = &case["input"];
            let lang = Lang::from_str(inp["lang"].as_str().unwrap()).unwrap();
            let q = BaseQuery {
                keywords: str_vec_from_val(inp.get("keywords")),
                limit: inp["limit"].as_u64().unwrap() as usize,
                ..Default::default()
            };
            let got = search_bases(&pack, lang, &q).unwrap();
            let want = &case["result"];
            assert_eq!(got["matched_count"], want["matched_count"], "bases[{idx}] count");
            assert_eq!(got["truncated"], want["truncated"], "bases[{idx}] truncated");
            let got_slugs: Vec<&str> = got["items"].as_array().unwrap().iter().map(|x| s_field(x, "slug")).collect();
            let want_slugs: Vec<&str> = want["items"].as_array().unwrap().iter().map(|x| s_field(x, "slug")).collect();
            assert_eq!(got_slugs, want_slugs, "bases[{idx}] slugs");
        }

        for (idx, case) in goldens["keywords"].as_array().unwrap().iter().enumerate() {
            let inp = &case["input"];
            let lang = Lang::from_str(inp["lang"].as_str().unwrap()).unwrap();
            let got = search_keywords(
                &pack,
                lang,
                inp["query"].as_str().unwrap(),
                inp["limit"].as_u64().unwrap() as usize,
            )
            .unwrap();
            let want = &case["result"];
            assert_eq!(got["matched_count"], want["matched_count"], "keywords[{idx}] count");
            let got_slugs: Vec<&str> = got["items"].as_array().unwrap().iter().map(|x| s_field(x, "slug")).collect();
            let want_slugs: Vec<&str> = want["items"].as_array().unwrap().iter().map(|x| s_field(x, "slug")).collect();
            assert_eq!(got_slugs, want_slugs, "keywords[{idx}] slugs");
        }

        for (idx, case) in goldens["skills"].as_array().unwrap().iter().enumerate() {
            let inp = &case["input"];
            let lang = Lang::from_str(inp["lang"].as_str().unwrap()).unwrap();
            let q = SkillQuery {
                keywords: str_vec_from_val(inp.get("keywords")),
                limit: inp["limit"].as_u64().unwrap() as usize,
                ..Default::default()
            };
            let got = search_skills(&pack, lang, &q).unwrap();
            let want = &case["result"];
            assert_eq!(got["matched_count"], want["matched_count"], "skills[{idx}] count");
            assert_eq!(got["total"], want["total"], "skills[{idx}] total");
            assert_eq!(got["truncated"], want["truncated"], "skills[{idx}] truncated");
            let got_slugs: Vec<&str> = got["items"].as_array().unwrap().iter().map(|x| s_field(x, "slug")).collect();
            let want_slugs: Vec<&str> = want["items"].as_array().unwrap().iter().map(|x| s_field(x, "slug")).collect();
            assert_eq!(got_slugs, want_slugs, "skills[{idx}] slugs");
        }

        for (idx, case) in goldens["spectres"].as_array().unwrap().iter().enumerate() {
            let inp = &case["input"];
            let lang = Lang::from_str(inp["lang"].as_str().unwrap()).unwrap();
            let q = SpectreQuery {
                keywords: str_vec_from_val(inp.get("keywords")),
                limit: inp["limit"].as_u64().unwrap() as usize,
                ..Default::default()
            };
            let got = search_spectres(&pack, lang, &q).unwrap();
            let want = &case["result"];
            assert_eq!(got["matched_count"], want["matched_count"], "spectres[{idx}] count");
            assert_eq!(got["truncated"], want["truncated"], "spectres[{idx}] truncated");
            let got_slugs: Vec<&str> = got["items"].as_array().unwrap().iter().map(|x| s_field(x, "slug")).collect();
            let want_slugs: Vec<&str> = want["items"].as_array().unwrap().iter().map(|x| s_field(x, "slug")).collect();
            assert_eq!(got_slugs, want_slugs, "spectres[{idx}] slugs");
        }

        for (idx, case) in goldens["uniques"].as_array().unwrap().iter().enumerate() {
            let inp = &case["input"];
            let lang = Lang::from_str(inp["lang"].as_str().unwrap()).unwrap();
            let q = UniqueQuery {
                keywords: str_vec_from_val(inp.get("keywords")),
                limit: inp["limit"].as_u64().unwrap() as usize,
                ..Default::default()
            };
            let got = search_uniques(&pack, lang, &q, &empty_tags).unwrap();
            let want = &case["result"];
            assert_eq!(got["matched_count"], want["matched_count"], "uniques[{idx}] count");
            assert_eq!(
                got["same_line_matched_count"], want["same_line_matched_count"],
                "uniques[{idx}] same_line_matched_count"
            );
            assert_eq!(got["truncated"], want["truncated"], "uniques[{idx}] truncated");
            let got_slugs: Vec<&str> = got["items"].as_array().unwrap().iter().map(|x| s_field(x, "slug")).collect();
            let want_slugs: Vec<&str> = want["items"].as_array().unwrap().iter().map(|x| s_field(x, "slug")).collect();
            assert_eq!(got_slugs, want_slugs, "uniques[{idx}] slugs");
        }

        for (idx, case) in goldens["vaal_enchants"].as_array().unwrap().iter().enumerate() {
            let inp = &case["input"];
            let lang = Lang::from_str(inp["lang"].as_str().unwrap()).unwrap();
            let q = VaalEnchantQuery {
                keywords: str_vec_from_val(inp.get("keywords")),
                limit: inp["limit"].as_u64().unwrap() as usize,
                ..Default::default()
            };
            let got = search_vaal_enchants(&pack, lang, &q).unwrap();
            let want = &case["result"];
            assert_eq!(got["matched_count"], want["matched_count"], "vaal_enchants[{idx}] count");
            assert_eq!(got["truncated"], want["truncated"], "vaal_enchants[{idx}] truncated");
            assert_eq!(got["items"], want["items"], "vaal_enchants[{idx}] items");
        }
    }

    #[test]
    fn golden_rank_skills_and_search_mechanism_match() {
        let pack = test_pack();
        let goldens = load_goldens();
        let empty_tags: HashMap<String, Vec<String>> = HashMap::new();

        for (idx, case) in goldens["rank_skills_by_level"]
            .as_array()
            .unwrap()
            .iter()
            .enumerate()
        {
            let inp = &case["input"];
            let lang = inp
                .get("lang")
                .and_then(|v| v.as_str())
                .map(|s| Lang::from_str(s).unwrap())
                .unwrap_or(Lang::Zh);
            let q = RankSkillsQuery {
                level: inp["level"].as_u64().unwrap() as u32,
                metric: inp["metric"].as_str().unwrap().to_string(),
                tag_filter: inp.get("tag_filter").and_then(|v| v.as_str()).map(str::to_string),
                top_n: inp["top_n"].as_u64().unwrap() as usize,
            };
            let got = rank_skills_by_level(&pack, lang, &q).unwrap();
            let want = &case["result"];
            assert_eq!(
                got["scanned_gems"], want["scanned_gems"],
                "rank_skills[{idx}] scanned_gems"
            );
            assert_eq!(
                got["matched_count"], want["matched_count"],
                "rank_skills[{idx}] matched_count"
            );
            assert_eq!(
                got["top_items"], want["top_items"],
                "rank_skills[{idx}] top_items"
            );
        }

        for (idx, case) in goldens["search_mechanism"]
            .as_array()
            .unwrap()
            .iter()
            .enumerate()
        {
            let inp = &case["input"];
            let lang = inp
                .get("lang")
                .and_then(|v| v.as_str())
                .map(|s| Lang::from_str(s).unwrap())
                .unwrap_or(Lang::Zh);
            let q = MechanismQuery {
                core_stat: inp["core_stat"].as_str().unwrap().to_string(),
                goal: inp.get("goal").and_then(|v| v.as_str()).map(str::to_string),
                scope: inp
                    .get("scope")
                    .and_then(|v| v.as_str())
                    .unwrap_or("all")
                    .to_string(),
                limit_uniques: inp["limit_uniques"].as_u64().unwrap() as usize,
                limit_mods: inp["limit_mods"].as_u64().unwrap() as usize,
                limit_skills: inp["limit_skills"].as_u64().unwrap() as usize,
            };
            let got = search_mechanism(&pack, lang, &q, &empty_tags).unwrap();
            let want = &case["result"];
            assert_eq!(got, *want, "search_mechanism[{idx}] mismatch");
        }
    }

    #[test]
    fn user_tags_overlay_metadata_detail_hover_and_remaining_catalogs() {
        let pack = test_pack();
        let mut tags = HashMap::new();
        tags.insert("Thunderstep".to_string(), vec!["开荒神器".to_string()]);

        let tagged = search_uniques(
            &pack,
            Lang::Zh,
            &UniqueQuery {
                custom_tag: Some("开荒神器".to_string()),
                limit: 40,
                ..Default::default()
            },
            &tags,
        )
        .unwrap();
        assert_eq!(tagged["matched_count"], 1);
        assert_eq!(tagged["items"][0]["slug"], "Thunderstep");

        // Without overlay the DataPack remains untouched.
        let untagged = search_uniques(
            &pack,
            Lang::Zh,
            &UniqueQuery {
                custom_tag: Some("开荒神器".to_string()),
                limit: 40,
                ..Default::default()
            },
            &HashMap::new(),
        )
        .unwrap();
        assert_eq!(untagged["matched_count"], 0);

        let meta = list_metadata(&pack, Lang::Zh, &tags).unwrap();
        assert_eq!(meta["total_records"], 24233);
        assert_eq!(meta["unique_custom_tags"], json!(["开荒神器"]));

        let uniq_detail = get_unique_detail(&pack, Lang::Zh, "Thunderstep", &tags)
            .unwrap()
            .expect("unique detail");
        assert_eq!(uniq_detail["custom_tags"], json!(["开荒神器"]));

        let sk_detail = get_skill_detail(&pack, Lang::Zh, "Fireball")
            .unwrap()
            .expect("skill detail");
        assert!(sk_detail["supported_by_items"].is_array());

        let facets = list_skill_tag_facets(&pack, Lang::Zh).unwrap();
        assert!(!facets.is_empty());

        let hover = get_hover_data(&pack, Lang::En, "skill", "Fireball", Some(10))
            .unwrap()
            .expect("skill hover");
        assert_eq!(hover["entity_type"], "skill");

        let sm = get_slug_map(&pack, "skills", Some(Lang::Zh)).unwrap();
        assert!(sm["count"].as_u64().unwrap() > 1000);

        // Smoke-check all remaining catalog endpoints via query_catalog.
        for (kind, params) in [
            (CatalogKind::MonsterMods, json!({"limit": 5})),
            (CatalogKind::Ascendancies, json!({})),
            (CatalogKind::Bosses, json!({"limit": 5})),
            (CatalogKind::Crafting, json!({"limit": 5})),
            (CatalogKind::Constants, json!({"limit": 5})),
            (CatalogKind::Socketables, json!({"limit": 5})),
            (CatalogKind::AtlasTree, json!({"limit": 5})),
            (CatalogKind::MonsterStats, json!({"level": 80})),
            (CatalogKind::Catalysts, json!({"limit": 5})),
            (CatalogKind::QuestRewards, json!({"limit": 5})),
            (CatalogKind::Waystones, json!({"limit": 5})),
        ] {
            let res = query_catalog(&pack, kind, Lang::Zh, &params, &tags).unwrap();
            assert!(
                res["items"].as_array().is_some_and(|a| !a.is_empty()),
                "catalog {kind:?} returned empty items"
            );
        }
    }

    #[test]
    fn tolerant_dto_deserializes_empty_strings_whitespace_null_and_aliases() {
        let pack = test_pack();
        let empty_tags: HashMap<String, Vec<String>> = HashMap::new();

        // Exact desktop bug reproduction payload from UniquesView.tsx.
        let unique_payload = json!({
            "lang": "zh",
            "keywords": "",
            "tab": "",
            "item_class": "",
            "custom_tag": "",
            "only_cultivated": false
        });
        let uq: UniqueQuery =
            serde_json::from_value(normalize_catalog_query_json(unique_payload.clone())).unwrap();
        assert!(uq.keywords.is_empty());
        assert!(uq.exclude_keywords.is_empty());
        assert_eq!(uq.tab, None);
        assert_eq!(uq.item_class, None);
        assert_eq!(uq.custom_tag, None);
        assert!(!uq.only_cultivated);

        let ures = search_uniques(&pack, Lang::Zh, &uq, &empty_tags).unwrap();
        assert!(
            ures["items"].as_array().is_some_and(|a| !a.is_empty()),
            "expected >0 uniques for empty-string query payload"
        );
        let ures_via_dispatch =
            query_catalog(&pack, CatalogKind::Uniques, Lang::Zh, &unique_payload, &empty_tags)
                .unwrap();
        assert_eq!(ures["matched_count"], ures_via_dispatch["matched_count"]);

        // Space-separated string, null, whitespace-only filters, and camelCase aliases.
        let uq_str: UniqueQuery = serde_json::from_value(json!({
            "keywords": "  生命   移动  ",
            "excludeKeywords": null,
            "itemClass": "   ",
            "tab": null,
            "customTag": "",
            "onlyCultivated": false,
            "sameLineOnly": true
        }))
        .unwrap();
        assert_eq!(uq_str.keywords, vec!["生命", "移动"]);
        assert!(uq_str.exclude_keywords.is_empty());
        assert_eq!(uq_str.item_class, None);
        assert_eq!(uq_str.tab, None);
        assert_eq!(uq_str.custom_tag, None);
        assert!(uq_str.same_line_only);

        // q / query promotion without duplicate-field errors.
        let uq_q: UniqueQuery = serde_json::from_value(normalize_catalog_query_json(json!({
            "keywords": "",
            "q": "火焰 抗性"
        })))
        .unwrap();
        assert_eq!(uq_q.keywords, vec!["火焰", "抗性"]);
        let uq_query: UniqueQuery = serde_json::from_value(normalize_catalog_query_json(json!({
            "keywords": ["", "  "],
            "query": "暴击"
        })))
        .unwrap();
        assert_eq!(uq_query.keywords, vec!["暴击"]);

        // ModQuery, BaseQuery, SkillQuery against real 1.0.1 pack with empty-string payloads.
        let mod_q: ModQuery = serde_json::from_value(normalize_catalog_query_json(json!({
            "lang": "zh",
            "keywords": "",
            "exclude_keywords": "",
            "category": "",
            "categoryGroup": "  ",
            "source": "",
            "affixType": "",
            "tag": null,
            "modFamily": "",
            "max_ilvl": "",
            "min_number": ""
        })))
        .unwrap();
        assert!(mod_q.keywords.is_empty());
        assert_eq!(mod_q.category, None);
        assert_eq!(mod_q.category_group, None);
        assert_eq!(mod_q.source, None);
        assert_eq!(mod_q.affix_type, None);
        assert_eq!(mod_q.max_ilvl, None);
        assert_eq!(mod_q.min_number, None);
        assert!(search_mods(&pack, Lang::Zh, &mod_q).unwrap()["items"]
            .as_array()
            .is_some_and(|a| !a.is_empty()));

        // Optional numeric fields accept numeric strings, whitespace/null as None, and reject garbage.
        let mod_num: ModQuery = serde_json::from_value(json!({
            "max_ilvl": " 82 ",
            "min_number": "12.5"
        }))
        .unwrap();
        assert_eq!(mod_num.max_ilvl, Some(82));
        assert_eq!(mod_num.min_number, Some(12.5));
        let mod_num_null: ModQuery = serde_json::from_value(json!({
            "max_ilvl": "   ",
            "min_number": null
        }))
        .unwrap();
        assert_eq!(mod_num_null.max_ilvl, None);
        assert_eq!(mod_num_null.min_number, None);
        let mod_num_json: ModQuery = serde_json::from_value(json!({
            "max_ilvl": 75,
            "min_number": 20
        }))
        .unwrap();
        assert_eq!(mod_num_json.max_ilvl, Some(75));
        assert_eq!(mod_num_json.min_number, Some(20.0));
        assert!(serde_json::from_value::<ModQuery>(json!({"min_number": "abc"})).is_err());
        assert!(serde_json::from_value::<ModQuery>(json!({"max_ilvl": "12.5"})).is_err());

        let base_q: BaseQuery = serde_json::from_value(normalize_catalog_query_json(json!({
            "lang": "zh",
            "keywords": "",
            "group": "",
            "category": "",
            "min_req_level": "",
            "max_req_level": "65",
            "hasImplicit": false,
            "sortBy": "req_level"
        })))
        .unwrap();
        assert!(base_q.keywords.is_empty());
        assert_eq!(base_q.group, None);
        assert_eq!(base_q.category, None);
        assert_eq!(base_q.min_req_level, None);
        assert_eq!(base_q.max_req_level, Some(65));
        assert!(search_bases(&pack, Lang::Zh, &base_q).unwrap()["items"]
            .as_array()
            .is_some_and(|a| !a.is_empty()));

        let skill_q: SkillQuery = serde_json::from_value(normalize_catalog_query_json(json!({
            "lang": "zh",
            "keywords": "",
            "category": "",
            "gemColor": "",
            "tags": ""
        })))
        .unwrap();
        assert!(skill_q.keywords.is_empty());
        assert!(skill_q.tags.is_empty());
        assert_eq!(skill_q.category, None);
        assert_eq!(skill_q.gem_color, None);
        assert!(search_skills(&pack, Lang::Zh, &skill_q).unwrap()["items"]
            .as_array()
            .is_some_and(|a| !a.is_empty()));

        // Remaining catalog query structs accept empty strings, whitespace, and nulls.
        let vaal_q: VaalEnchantQuery =
            serde_json::from_value(json!({"category": "", "group": " ", "keywords": ""})).unwrap();
        assert!(vaal_q.keywords.is_empty() && vaal_q.category.is_none() && vaal_q.group.is_none());

        let mmod_q: MonsterModQuery =
            serde_json::from_value(json!({"keywords": null, "modType": "", "minLevel": "", "maxLevel": "84"})).unwrap();
        assert!(mmod_q.keywords.is_empty() && mmod_q.mod_type.is_none());
        assert_eq!(mmod_q.min_level, None);
        assert_eq!(mmod_q.max_level, Some(84));

        let anoint_q: AnointQuery =
            serde_json::from_value(json!({"keywords": "", "emotions": " greed   envy "})).unwrap();
        assert!(anoint_q.keywords.is_empty());
        assert_eq!(anoint_q.emotions, vec!["greed", "envy"]);

        let boss_q: BossQuery = serde_json::from_value(json!({"keywords": "", "category": ""})).unwrap();
        assert!(boss_q.keywords.is_empty() && boss_q.category.is_none());

        let craft_q: CraftingQuery = serde_json::from_value(json!({"keywords": "", "category": ""})).unwrap();
        assert!(craft_q.keywords.is_empty() && craft_q.category.is_none());

        let const_q: ConstantsQuery = serde_json::from_value(json!({"keywords": "", "category": ""})).unwrap();
        assert!(const_q.keywords.is_empty() && const_q.category.is_none());

        let sock_q: SocketableQuery = serde_json::from_value(json!({"keywords": "", "slot": ""})).unwrap();
        assert!(sock_q.keywords.is_empty() && sock_q.slot.is_none());

        let atlas_q: AtlasQuery = serde_json::from_value(json!({"keywords": "", "nodeType": ""})).unwrap();
        assert!(atlas_q.keywords.is_empty() && atlas_q.node_type.is_none());

        let mstat_q: MonsterStatsQuery = serde_json::from_value(json!({"level": "", "minLevel": 1, "maxLevel": "10"})).unwrap();
        assert_eq!(mstat_q.level, None);
        assert_eq!(mstat_q.min_level, Some(1));
        assert_eq!(mstat_q.max_level, Some(10));

        let spec_q: SpectreQuery = serde_json::from_value(json!({"keywords": "", "category": "", "area": " ", "maxSpirit": "", "minSpirit": "30"})).unwrap();
        assert!(spec_q.keywords.is_empty() && spec_q.category.is_none() && spec_q.area.is_none());
        assert_eq!(spec_q.max_spirit, None);
        assert_eq!(spec_q.min_spirit, Some(30));

        let cat_q: CatalystQuery = serde_json::from_value(json!({"keywords": ""})).unwrap();
        assert!(cat_q.keywords.is_empty());

        let quest_q: QuestRewardQuery = serde_json::from_value(json!({"keywords": "", "category": "", "act": ""})).unwrap();
        assert!(quest_q.keywords.is_empty() && quest_q.category.is_none() && quest_q.act.is_none());

        let way_q: WaystoneQuery = serde_json::from_value(json!({"keywords": "", "section": "", "affixType": ""})).unwrap();
        assert!(way_q.keywords.is_empty() && way_q.section.is_none() && way_q.affix_type.is_none());

        let rank_q: RankSkillsQuery = serde_json::from_value(json!({"tagFilter": "", "topN": 10})).unwrap();
        assert_eq!(rank_q.tag_filter, None);
        assert_eq!(rank_q.top_n, 10);

        let mech_q: MechanismQuery = serde_json::from_value(json!({"coreStat": "生命", "goal": "", "limitUniques": 5})).unwrap();
        assert_eq!(mech_q.core_stat, "生命");
        assert_eq!(mech_q.goal, None);
        assert_eq!(mech_q.limit_uniques, 5);

        // Verify lazy JSON caches return identical values without corrupting overlays.
        let m1 = list_metadata(&pack, Lang::Zh, &empty_tags).unwrap();
        let m2 = list_metadata(&pack, Lang::Zh, &empty_tags).unwrap();
        assert_eq!(m1, m2);
        let mut custom = HashMap::new();
        custom.insert("Thunderstep".to_string(), vec!["t1".to_string()]);
        let m_tagged = list_metadata(&pack, Lang::Zh, &custom).unwrap();
        assert_eq!(m_tagged["unique_custom_tags"], json!(["t1"]));
        let m3 = list_metadata(&pack, Lang::Zh, &empty_tags).unwrap();
        assert_eq!(m3["unique_custom_tags"], json!([]));

        let sm1 = get_slug_map(&pack, "skills", Some(Lang::Zh)).unwrap();
        let sm2 = get_slug_map(&pack, "skills", Some(Lang::Zh)).unwrap();
        assert_eq!(sm1, sm2);

        let h1 = get_hover_data(&pack, Lang::En, "skill", "Fireball", None).unwrap();
        let h2 = get_hover_data(&pack, Lang::En, "skill", "Fireball", None).unwrap();
        assert_eq!(h1, h2);
        assert!(h1.is_some());
        assert!(get_hover_data(&pack, Lang::En, "skill", "__nonexistent_slug__", None)
            .unwrap()
            .is_none());
    }

    #[test]
    fn list_ascendancies_full_and_list_emotions_return_enriched_records() {
        let pack = test_pack();

        let asc = list_ascendancies_full(&pack, Lang::Zh).unwrap();
        let items = asc["items"].as_array().expect("ascendancies items array");
        assert_eq!(items.len(), 27, "expected 27 ascendancies");
        assert_eq!(asc["total"].as_u64(), Some(27));
        for item in items {
            let slug = s_field(item, "slug");
            let node_count = item["node_count"].as_u64().unwrap_or(0);
            assert!(node_count > 0, "ascendancy {slug} has node_count={node_count}");
            assert!(
                item["nodes"].as_array().is_some_and(|a| !a.is_empty()),
                "ascendancy {slug} missing nodes array"
            );
            let art = s_field(item, "art_web_path");
            assert!(
                art.starts_with("/pack-assets/ascendancy/"),
                "ascendancy {slug} unexpected art_web_path={art:?}"
            );
        }

        // get_ascendancy(pack, lang, None) remains compact (no nodes payload).
        let compact = get_ascendancy(&pack, Lang::Zh, None).unwrap();
        assert_eq!(compact["total"].as_u64(), Some(27));
        assert!(compact["items"][0].get("nodes").is_none());

        let emotions = list_emotions(&pack, Lang::Zh).unwrap();
        assert!(!emotions.is_empty(), "expected non-empty emotions list");
        for em in &emotions {
            let slug = s_field(em, "slug");
            let icon = s_field(em, "icon_web_path");
            assert!(
                !icon.is_empty() && icon.starts_with("/pack-assets/emotion/"),
                "emotion {slug} unexpected icon_web_path={icon:?}"
            );
        }
    }

    #[test]
    fn get_unique_detail_includes_unique_card_for_winters_bite() {
        let pack = test_pack();
        let val = get_unique_detail(&pack, Lang::Zh, "Winters_Bite", &HashMap::new())
            .unwrap()
            .expect("Winters_Bite detail");
        assert_eq!(val["card"]["title"], json!(["寒冬噬咬", "玻璃利片"]));
        let rows = val["card"]["rows"]
            .as_array()
            .expect("card.rows should be an array");
        assert!(!rows.is_empty(), "card.rows should be non-empty");
        assert!(
            rows.iter()
                .any(|r| r.get(0).and_then(Value::as_str) == Some("separator")),
            "expected a separator row in card.rows"
        );
        assert!(
            rows.iter()
                .any(|r| r.get(0).and_then(Value::as_str) == Some("FlavourText")),
            "expected a FlavourText row in card.rows"
        );
    }
}
