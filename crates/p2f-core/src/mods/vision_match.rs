//! Vision OCR normalization and local affix matching (mirrors upstream `web_ui.py`).
//! Never embeds hardcoded HTTP URLs; candidates carry abstract `asset_key` identifiers.

use std::sync::LazyLock;

use regex::Regex;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[cfg(feature = "datapack")]
use crate::datapack::DataPack;
#[cfg(feature = "datapack")]
use crate::model::Lang;
#[cfg(feature = "datapack")]
use crate::mods::affix_match::pattern;
#[cfg(feature = "datapack")]
use crate::Result;

const EN_STOPWORDS: &[&str] = &[
    "to", "of", "in", "on", "by", "the", "a", "an", "with", "and", "for", "per", "from", "at",
];
const VALID_IMAGE_TYPES: &[&str] = &[
    "equipment",
    "character_stats",
    "skills",
    "passive_tree",
    "inventory",
    "other",
    "unknown",
];
const VALID_CONFIDENCE: &[&str] = &["high", "medium", "low"];

static NUM_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[+\-]?\s*\d+(?:\.\d+)?\s*%?").expect("regex"));
static PUNCT_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[()\[\]{}（）【】,:;，。：；/+%–—~]+").expect("regex"));

/// Local database modifier candidate attached to a vision OCR affix row.
/// Uses an abstract `asset_key` instead of hardcoded HTTP URLs.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
pub struct VisionModCandidate {
    pub mod_id: i64,
    pub source: String,
    pub affix_type: String,
    pub name: String,
    pub level: Option<i64>,
    pub text: String,
    pub category: String,
    #[serde(default)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub asset_key: Option<String>,
    #[serde(default)]
    pub mod_family: Vec<String>,
}

/// Normalized OCR affix row returned by `normalize_vision_result`.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize, TS)]
pub struct VisionAffixRow {
    pub text: String,
    pub section: String,
    pub section_label: String,
    pub right_label: String,
    pub raw_marker: String,
    pub observed_color: String,
    pub source: String,
    #[serde(default)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tier: Option<String>,
    #[serde(default)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fixed_value: Option<bool>,
    pub confidence: String,
    #[serde(default)]
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub local_candidates: Vec<VisionModCandidate>,
}

/// Normalized per-image OCR block.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize, TS)]
pub struct VisionImage {
    pub index: usize,
    pub image_type: String,
    pub view_mode: String,
    pub text: String,
    pub affixes: Vec<VisionAffixRow>,
}

/// Normalized structured vision OCR response matching upstream `web_ui.py::normalize_vision_result`.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize, TS)]
pub struct VisionStructuredResult {
    pub view_mode: String,
    pub image_type: String,
    pub images: Vec<VisionImage>,
    pub text: String,
    pub affixes: Vec<VisionAffixRow>,
    #[ts(type = "unknown[]")]
    pub skills: Vec<serde_json::Value>,
    pub warnings: Vec<String>,
}

/// Strip rolled numbers and punctuation from an OCR affix line for template/keyword matching.
pub fn extract_affix_keywords(text: &str) -> Vec<String> {
    let cleaned = NUM_RE.replace_all(text, " ");
    let cleaned = PUNCT_RE.replace_all(&cleaned, " ");
    let mut tokens = Vec::new();
    for tok in cleaned.split_whitespace() {
        let low = tok.to_lowercase();
        if EN_STOPWORDS.contains(&low.as_str()) {
            continue;
        }
        if tok.len() == 1 && tok.is_ascii() {
            continue;
        }
        if !tokens.iter().any(|existing: &String| existing == tok) {
            tokens.push(tok.to_string());
        }
    }
    tokens
}

fn clean_row(item: &serde_json::Value) -> Option<VisionAffixRow> {
    let obj = item.as_object()?;
    let text = obj.get("text")?.as_str()?.to_string();
    let right_label = obj
        .get("right_label")
        .or_else(|| obj.get("tier"))
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("unknown")
        .to_string();
    let tier = if right_label.len() > 1
        && right_label.starts_with(['T', 't'])
        && right_label[1..].chars().all(|c| c.is_ascii_digit())
    {
        Some(right_label.clone())
    } else {
        None
    };
    let confidence = obj
        .get("confidence")
        .and_then(|v| v.as_str())
        .filter(|c| VALID_CONFIDENCE.contains(c))
        .unwrap_or("low")
        .to_string();
    let section = obj
        .get("section")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("unknown")
        .to_string();
    let section_label = obj
        .get("section_label")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("unknown")
        .to_string();

    Some(VisionAffixRow {
        text,
        section,
        section_label,
        right_label,
        raw_marker: obj
            .get("raw_marker")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        observed_color: obj
            .get("observed_color")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .unwrap_or("unknown")
            .to_string(),
        source: obj
            .get("source")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .unwrap_or("unknown")
            .to_string(),
        tier,
        fixed_value: obj.get("fixed_value").and_then(|v| v.as_bool()),
        confidence,
        local_candidates: Vec::new(),
    })
}

/// Parse and normalize raw LLM vision output (JSON or fenced markdown JSON) into a typed structure.
pub fn normalize_vision_result(raw: &str) -> VisionStructuredResult {
    let mut candidate = raw.trim();
    if candidate.starts_with("```") {
        candidate = candidate
            .split_once('\n')
            .map(|(_, rest)| rest)
            .unwrap_or(candidate);
        candidate = candidate
            .rsplit_once("```")
            .map(|(head, _)| head)
            .unwrap_or(candidate)
            .trim();
    }

    let Ok(data) = serde_json::from_str::<serde_json::Value>(candidate) else {
        return VisionStructuredResult {
            view_mode: "unknown".to_string(),
            image_type: "unknown".to_string(),
            images: Vec::new(),
            text: raw.trim().to_string(),
            affixes: Vec::new(),
            skills: Vec::new(),
            warnings: vec!["模型未返回结构化 JSON；T 阶和颜色未确认。".to_string()],
        };
    };
    let Some(obj) = data.as_object() else {
        return VisionStructuredResult {
            view_mode: "unknown".to_string(),
            image_type: "unknown".to_string(),
            images: Vec::new(),
            text: raw.trim().to_string(),
            affixes: Vec::new(),
            skills: Vec::new(),
            warnings: vec!["结构化结果不是对象。".to_string()],
        };
    };

    let raw_images: Vec<&serde_json::Value> = obj
        .get("images")
        .and_then(|v| v.as_array())
        .map(|arr| arr.iter().collect())
        .unwrap_or_else(|| vec![&data]);

    let mut images = Vec::new();
    let mut flat_affixes = Vec::new();
    for (idx, img_val) in raw_images.iter().enumerate() {
        let Some(img_obj) = img_val.as_object() else {
            continue;
        };
        let has_affixes = img_obj
            .get("affixes")
            .and_then(|v| v.as_array())
            .map(|a| !a.is_empty())
            .unwrap_or(false);
        let image_type = img_obj
            .get("image_type")
            .and_then(|v| v.as_str())
            .filter(|t| VALID_IMAGE_TYPES.contains(t))
            .unwrap_or(if has_affixes { "equipment" } else { "unknown" })
            .to_string();
        let view_mode = img_obj
            .get("view_mode")
            .and_then(|v| v.as_str())
            .filter(|m| matches!(*m, "compact" | "detailed"))
            .unwrap_or("unknown")
            .to_string();
        let affixes: Vec<VisionAffixRow> = if image_type == "equipment" {
            img_obj
                .get("affixes")
                .and_then(|v| v.as_array())
                .map(|arr| arr.iter().filter_map(clean_row).collect())
                .unwrap_or_default()
        } else {
            Vec::new()
        };
        let index = img_obj
            .get("index")
            .and_then(|v| v.as_u64())
            .map(|n| n as usize)
            .unwrap_or(idx);
        let text = img_obj
            .get("text")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        if image_type == "equipment" {
            flat_affixes.extend(affixes.clone());
        }
        images.push(VisionImage {
            index,
            image_type,
            view_mode,
            text,
            affixes,
        });
    }

    let text = obj
        .get("text")
        .and_then(|v| v.as_str())
        .map(str::to_string)
        .unwrap_or_else(|| {
            let joined = images
                .iter()
                .map(|im| im.text.as_str())
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
                .join("\n");
            if joined.is_empty() {
                raw.trim().to_string()
            } else {
                joined
            }
        });

    let skills = obj
        .get("skills")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let warnings = obj
        .get("warnings")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(str::to_string))
                .take(20)
                .collect()
        })
        .unwrap_or_default();

    VisionStructuredResult {
        view_mode: obj
            .get("view_mode")
            .and_then(|v| v.as_str())
            .unwrap_or("unknown")
            .to_string(),
        image_type: obj
            .get("image_type")
            .and_then(|v| v.as_str())
            .unwrap_or("unknown")
            .to_string(),
        images,
        text,
        affixes: flat_affixes,
        skills,
        warnings,
    }
}

#[cfg(feature = "datapack")]
fn query_vision_candidates_by_keywords(
    conn: &rusqlite::Connection,
    keywords: &[String],
    limit: usize,
) -> Result<Vec<VisionModCandidate>> {
    if keywords.is_empty() {
        return Ok(Vec::new());
    }
    let lower_kws: Vec<String> = keywords.iter().map(|k| k.to_lowercase()).collect();
    let mut stmt = conn.prepare_cached(
        "SELECT c.id, c.source_key, c.category_slug, c.level, c.mod_family_json, i.payload_json \
         FROM mods_core c \
         JOIN lang.i18n_records i ON i.entity_type = 'mod' AND i.entity_id = CAST(c.id AS TEXT) \
         WHERE i.search_text_lower LIKE ?1 \
         LIMIT 120",
    )?;
    let first_pat = format!("%{}%", lower_kws[0]);
    let mut rows = stmt.query([first_pat])?;
    let mut out = Vec::new();
    while let Some(row) = rows.next()? {
        let mod_id: i64 = row.get(0)?;
        let source_key: String = row.get::<_, Option<String>>(1)?.unwrap_or_default();
        let category_slug: String = row.get::<_, Option<String>>(2)?.unwrap_or_default();
        let level: Option<i64> = row.get(3)?;
        let mod_family_json: String = row.get(4)?;
        let payload_json: String = row.get(5)?;
        let payload: serde_json::Value =
            serde_json::from_str(&payload_json).unwrap_or(serde_json::Value::Null);
        let text = payload.get("text").and_then(|v| v.as_str()).unwrap_or("");
        let name = payload.get("name").and_then(|v| v.as_str()).unwrap_or("");
        let mod_family: Vec<String> = serde_json::from_str(&mod_family_json).unwrap_or_default();
        let hay = format!("{text} {name} {}", mod_family.join(" ")).to_lowercase();
        if !lower_kws.iter().all(|kw| hay.contains(kw.as_str())) {
            continue;
        }
        out.push(VisionModCandidate {
            mod_id,
            source: payload
                .get("source")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            affix_type: payload
                .get("affix_type")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            name: name.to_string(),
            level,
            text: text.to_string(),
            category: payload
                .get("category")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            asset_key: if category_slug.is_empty() {
                Some(format!("mod-source/{source_key}"))
            } else {
                Some(format!("mod/{category_slug}/{source_key}"))
            },
            mod_family,
        });
        if out.len() >= limit {
            break;
        }
    }
    Ok(out)
}

#[cfg(feature = "datapack")]
fn query_vision_candidates_by_template(
    conn: &rusqlite::Connection,
    template_key: &str,
    limit: usize,
) -> Result<Vec<VisionModCandidate>> {
    if template_key.is_empty() {
        return Ok(Vec::new());
    }
    let mut stmt = conn.prepare_cached(
        "SELECT DISTINCT c.id, c.source_key, c.category_slug, c.level, c.mod_family_json, i.payload_json \
         FROM mod_templates t \
         JOIN mods_core c ON c.id = t.mod_id \
         JOIN lang.i18n_records i ON i.entity_type = 'mod' AND i.entity_id = CAST(c.id AS TEXT) \
         WHERE t.template_key = ?1 \
         LIMIT ?2",
    )?;
    let mut rows = stmt.query(rusqlite::params![template_key, limit as i64])?;
    let mut out = Vec::new();
    while let Some(row) = rows.next()? {
        let mod_id: i64 = row.get(0)?;
        let source_key: String = row.get::<_, Option<String>>(1)?.unwrap_or_default();
        let category_slug: String = row.get::<_, Option<String>>(2)?.unwrap_or_default();
        let level: Option<i64> = row.get(3)?;
        let mod_family_json: String = row.get(4)?;
        let payload_json: String = row.get(5)?;
        let payload: serde_json::Value =
            serde_json::from_str(&payload_json).unwrap_or(serde_json::Value::Null);
        let mod_family: Vec<String> = serde_json::from_str(&mod_family_json).unwrap_or_default();
        out.push(VisionModCandidate {
            mod_id,
            source: payload
                .get("source")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            affix_type: payload
                .get("affix_type")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            name: payload
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            level,
            text: payload
                .get("text")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            category: payload
                .get("category")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            asset_key: if category_slug.is_empty() {
                Some(format!("mod-source/{source_key}"))
            } else {
                Some(format!("mod/{category_slug}/{source_key}"))
            },
            mod_family,
        });
    }
    Ok(out)
}

/// Attach local modifier candidates to equipment OCR rows without altering OCR evidence text.
#[cfg(feature = "datapack")]
pub fn match_vision_affixes(
    pack: &DataPack,
    structured: &mut VisionStructuredResult,
    lang: Lang,
) -> Result<()> {
    pack.with_conn(Some(lang), |conn| {
        let mut flat = Vec::new();
        for image in &mut structured.images {
            if image.image_type != "equipment" {
                continue;
            }
            for row in &mut image.affixes {
                let text = row.text.trim();
                if text.is_empty() {
                    continue;
                }
                let (tpl_key, _) = pattern(text);
                let mut candidates = query_vision_candidates_by_template(conn, &tpl_key, 5)?;
                if candidates.is_empty() {
                    let kws = extract_affix_keywords(text);
                    if !kws.is_empty() {
                        candidates = query_vision_candidates_by_keywords(conn, &kws, 5)?;
                        if candidates.is_empty() && kws.len() > 1 {
                            let mut by_len = kws.clone();
                            by_len.sort_by_key(|k| std::cmp::Reverse(k.chars().count()));
                            let top2: Vec<String> = by_len.into_iter().take(2).collect();
                            candidates = query_vision_candidates_by_keywords(conn, &top2, 5)?;
                        }
                        if candidates.is_empty() && kws.len() > 1 {
                            if let Some(longest) =
                                kws.iter().max_by_key(|k| k.chars().count()).cloned()
                            {
                                if longest.chars().count() >= 2 {
                                    candidates =
                                        query_vision_candidates_by_keywords(conn, &[longest], 5)?;
                                }
                            }
                        }
                    }
                }
                row.local_candidates = candidates;
                flat.push(row.clone());
            }
        }
        structured.affixes = flat;
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_fenced_json_and_invalid() {
        let raw = "```json\n{\"image_type\":\"equipment\",\"affixes\":[{\"text\":\"+115 to maximum Life\",\"right_label\":\"T1\",\"confidence\":\"high\"}]}\n```";
        let res = normalize_vision_result(raw);
        assert_eq!(res.images.len(), 1);
        assert_eq!(res.affixes.len(), 1);
        assert_eq!(res.affixes[0].tier.as_deref(), Some("T1"));
        assert_eq!(res.affixes[0].confidence, "high");

        let bad = normalize_vision_result("plain text without json");
        assert!(bad.affixes.is_empty());
        assert!(!bad.warnings.is_empty());
    }

    #[cfg(feature = "datapack")]
    #[test]
    fn match_vision_affixes_uses_abstract_asset_key() {
        let pack_dir =
            std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../dist/packs/1.0.1");
        let pack = DataPack::open(pack_dir).expect("open datapack");
        let raw = r#"{"image_type":"equipment","affixes":[{"text":"+120 to maximum Life","right_label":"T1"}]}"#;
        let mut res = normalize_vision_result(raw);
        match_vision_affixes(&pack, &mut res, Lang::En).expect("match vision");
        let cands = &res.affixes[0].local_candidates;
        assert!(!cands.is_empty());
        for c in cands {
            let key = c.asset_key.as_deref().unwrap_or("");
            assert!(!key.starts_with("http://") && !key.starts_with("https://"));
        }
    }
}
