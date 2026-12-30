//! Exact modifier roll probability calculation (mirrors upstream `agent_demo.py::calc_mod_probability`).

use std::collections::BTreeSet;
use std::sync::LazyLock;

use regex::Regex;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::model::Lang;
#[cfg(feature = "datapack")]
use crate::datapack::DataPack;
#[cfg(feature = "datapack")]
use crate::Result;

const SLANG_EXACT: &[(&str, &str)] = &[
    ("切", "消减预兆"),
    ("瓦", "腐化"),
    ("mom", "心灵升华"),
    ("eb", "异能魔力"),
    ("es", "能量护盾"),
];

const SLANG_SUBSTR: &[(&str, &str)] = &[
    ("削切预兆", "消减预兆"),
    ("削切", "消减预兆"),
    ("尿布头", "靛蓝之冠"),
    ("大血甲", "冈姆的壮志"),
    ("球杖", "阿多尼娅的自我"),
    ("银叉", "符文猎手的呼唤"),
    ("寡妇弓", "遗孀之雹"),
    ("小鸟弓", "骤雨之弦"),
    ("帝王杖", "暗影的重负"),
    ("女王杖", "阿兹里的统治"),
    ("狼杖", "森林灵像"),
    ("黑鸡爪", "幻梦者之掌"),
    ("鸡爪", "神圣之火"),
    ("大脸手", "毁面者"),
    ("中毒手", "毒疫之指"),
    ("女王手", "阿兹里的捷思"),
    ("智手", "智行之手"),
    ("偷盾手", "精华收割器"),
    ("雷弹项链", "暴风之语"),
    ("百属", "均衡之符"),
    ("卡戒", "卡兰德之触"),
    ("火花项链", "烈火繁花"),
    ("冰花项链", "黄昏花瓣"),
    ("狼头", "极地之眼"),
    ("极地之嗥", "极地之眼"),
    ("極地之嗥", "极地之眼"),
    ("盛怒手", "死神铰链"),
    ("扑杀手", "恐惧之翼"),
    ("药水衣", "幻梦曲"),
    ("华服", "无生之辱"),
    ("女王衣", "阿兹里的威权"),
    ("精魂法器", "明光丝缕"),
    ("打宝箭袋", "卡迪罗的赌局"),
    ("独创", "奇思妙想"),
    ("分叉矛", "纠缠之舌"),
    ("神巅矛", "天选之人"),
    ("女王矛", "阿兹里的蔑视"),
    ("撲殺", "终结"),
    ("扑杀", "终结"),
    ("爆伤", "暴击伤害"),
];

static SLANG_SUBSTR_RE: LazyLock<Regex> = LazyLock::new(|| {
    let mut keys: Vec<&str> = SLANG_SUBSTR.iter().map(|(k, _)| *k).collect();
    keys.sort_by_key(|k| std::cmp::Reverse(k.chars().count()));
    let pattern = keys
        .into_iter()
        .map(regex::escape)
        .collect::<Vec<_>>()
        .join("|");
    Regex::new(&format!("(?i){pattern}")).expect("valid slang regex")
});

/// Normalize a single player query term (slang/alias normalization enabled only for `Lang::Zh`).
pub fn normalize_query_text(text: &str, lang: Lang) -> String {
    let s = text.trim();
    if s.is_empty() {
        return String::new();
    }
    if lang != Lang::Zh {
        return s.to_string();
    }
    let low = s.to_lowercase();
    for (k, v) in SLANG_EXACT {
        if low == *k {
            return (*v).to_string();
        }
    }
    SLANG_SUBSTR_RE
        .replace_all(s, |caps: &regex::Captures<'_>| {
            let hit = caps[0].to_lowercase();
            SLANG_SUBSTR
                .iter()
                .find(|(k, _)| k.to_lowercase() == hit)
                .map(|(_, v)| *v)
                .unwrap_or("")
                .to_string()
        })
        .into_owned()
}

/// Normalize a list of keywords with `normalize_query_text`.
pub fn normalize_keywords(keywords: &[String], lang: Lang) -> Vec<String> {
    keywords
        .iter()
        .map(|kw| normalize_query_text(kw, lang))
        .filter(|s| !s.is_empty())
        .collect()
}

/// Round to `decimals` places using IEEE round-half-to-even (matching Python `round()`).
pub(crate) fn round_half_even(value: f64, decimals: u32) -> f64 {
    let factor = 10_f64.powi(decimals as i32);
    (value * factor).round_ties_even() / factor
}

/// Input parameters for `calc_mod_probability`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct ModProbabilityInput {
    pub category: String,
    pub item_level: i64,
    #[serde(default)]
    pub affix_type: Option<String>,
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub target_keywords: Vec<String>,
    #[serde(default)]
    pub existing_families: Vec<String>,
}

/// A single rollable modifier row used by `calc_mod_probability_from_rows`.
#[derive(Debug, Clone, PartialEq)]
pub struct ModProbabilityRow {
    pub category: String,
    pub category_slug: String,
    pub source: String,
    pub source_key: String,
    pub affix_type: String,
    pub name: String,
    pub level: Option<i64>,
    pub weight: i64,
    pub mod_family: Vec<String>,
    pub text: String,
}

/// Individual matching target modifier in the probability breakdown.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
pub struct ModProbabilityTarget {
    pub source: String,
    pub name: String,
    pub level: Option<i64>,
    pub text: String,
    pub mod_family: Vec<String>,
    pub weight: i64,
    pub probability_pct: f64,
}

/// Result of `calc_mod_probability` matching upstream JSON shape.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
pub struct ModProbabilityResult {
    #[serde(default)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub category: Option<String>,
    #[serde(default)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub item_level: Option<i64>,
    #[serde(default)]
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub sources_used: Vec<String>,
    #[serde(default)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub affix_type: Option<String>,
    #[serde(default)]
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub excluded_families: Vec<String>,
    #[serde(default)]
    pub pool_mod_count: usize,
    #[serde(default)]
    pub total_weight: i64,
    #[serde(default)]
    pub target_mod_count: usize,
    #[serde(default)]
    pub target_weight: i64,
    #[serde(default)]
    pub combined_probability_pct: f64,
    #[serde(default)]
    pub targets: Vec<ModProbabilityTarget>,
    #[serde(default)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    #[serde(default)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default)]
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub suggestions: Vec<String>,
}

fn normalize_affix_type(affix_type: Option<&str>, lang: Lang) -> String {
    let mut at = match affix_type {
        Some(raw) if !raw.trim().is_empty() => raw.trim().to_string(),
        _ => return if lang == Lang::En { "Prefix" } else if lang == Lang::Tw { "前綴" } else { "前缀" }.to_string(),
    };
    if lang == Lang::En {
        at = match at.as_str() {
            "前缀" | "前綴" => "Prefix".to_string(),
            "后缀" | "後綴" => "Suffix".to_string(),
            _ => at,
        };
    } else {
        at = match at.to_lowercase().as_str() {
            "prefix" => "前缀".to_string(),
            "suffix" => "后缀".to_string(),
            _ => at,
        };
    }
    if lang == Lang::Tw {
        at = match at.as_str() {
            "前缀" => "前綴".to_string(),
            "后缀" => "後綴".to_string(),
            _ => at,
        };
    }
    at
}

fn normalize_source(source: Option<&str>, lang: Lang) -> String {
    let mut src = match source {
        Some(raw) if !raw.trim().is_empty() => raw.trim().to_string(),
        _ => return if lang == Lang::En { "Base" } else if lang == Lang::Tw { "基礎" } else { "基础" }.to_string(),
    };
    if lang == Lang::Tw {
        src = match src.as_str() {
            "基础" => "基礎".to_string(),
            "渎灵词缀" => "褻瀆詞綴".to_string(),
            _ => src,
        };
    }
    src
}

fn is_desecrated_pool(src_low: &str) -> bool {
    matches!(
        src_low,
        "褻瀆詞綴"
            | "異界的"
            | "渎灵词缀"
            | "异界的"
            | "desecrated"
            | "otherworldly"
            | "breach_otherworldly"
    )
}

/// Pure probability calculation over pre-loaded modifier rows (WASM-safe).
pub fn calc_mod_probability_from_rows(
    rows: &[ModProbabilityRow],
    lang: Lang,
    input: &ModProbabilityInput,
) -> ModProbabilityResult {
    let affix_type = normalize_affix_type(input.affix_type.as_deref(), lang);
    let source = normalize_source(input.source.as_deref(), lang);

    // Collect distinct categories in stable order.
    let mut categories: BTreeSet<&str> = BTreeSet::new();
    for r in rows {
        if !r.category.is_empty() {
            categories.insert(r.category.as_str());
        }
    }

    let cat_low = input.category.trim().to_lowercase();
    let mut resolved_cat: Option<String> = categories
        .iter()
        .find(|c| c.to_lowercase() == cat_low)
        .map(|c| (*c).to_string());

    if resolved_cat.is_none() {
        resolved_cat = rows
            .iter()
            .find(|r| r.category_slug.to_lowercase() == cat_low)
            .map(|r| r.category.clone());
    }

    let Some(category) = resolved_cat else {
        let suggestions: Vec<String> = categories
            .iter()
            .filter(|c| c.to_lowercase().contains(&cat_low))
            .take(10)
            .map(|c| (*c).to_string())
            .collect();
        let error = if lang == Lang::En {
            format!("Category not found: '{}'", input.category)
        } else {
            format!("未找到精确分类 '{}'", input.category)
        };
        return ModProbabilityResult {
            category: None,
            item_level: None,
            sources_used: Vec::new(),
            affix_type: None,
            excluded_families: Vec::new(),
            pool_mod_count: 0,
            total_weight: 0,
            target_mod_count: 0,
            target_weight: 0,
            combined_probability_pct: 0.0,
            targets: Vec::new(),
            message: None,
            error: Some(error),
            suggestions,
        };
    };

    let src_low = source.trim().to_lowercase();
    let desecrated_pool = is_desecrated_pool(&src_low);
    let affix_low = affix_type.to_lowercase();
    let existing: BTreeSet<String> = input.existing_families.iter().cloned().collect();

    let mut pool: Vec<&ModProbabilityRow> = Vec::new();
    for m in rows {
        if m.category != category {
            continue;
        }
        if desecrated_pool {
            let is_des = m.source_key == "desecrated"
                || m.source_key == "breach_otherworldly"
                || m.source == "渎灵词缀"
                || m.source == "异界的"
                || m.source == "褻瀆詞綴"
                || m.source == "異界的";
            if !is_des {
                continue;
            }
        } else {
            let direct_match =
                m.source.to_lowercase() == src_low || m.source_key.to_lowercase() == src_low;
            let base_alias = matches!(src_low.as_str(), "base" | "normal" | "基础" | "基礎")
                && m.source_key == "normal";
            if !direct_match && !base_alias {
                continue;
            }
        }
        if m.affix_type.to_lowercase() != affix_low {
            continue;
        }
        if let Some(lv) = m.level {
            if lv > input.item_level {
                continue;
            }
        }
        if !existing.is_empty() && m.mod_family.iter().any(|f| existing.contains(f)) {
            continue;
        }
        if m.weight <= 0 {
            continue;
        }
        pool.push(m);
    }

    let mut sources_set: BTreeSet<String> = pool.iter().map(|m| m.source.clone()).collect();
    if sources_set.is_empty() {
        sources_set.insert(source.clone());
    }
    let sources_used: Vec<String> = sources_set.into_iter().collect();
    let total_weight: i64 = pool.iter().map(|m| m.weight).sum();

    if total_weight == 0 {
        let message = if lang == Lang::En {
            "No rollable modifiers match these conditions (total weight = 0)"
        } else {
            "该条件下没有可随机生成的词缀（权重总和为 0）"
        };
        return ModProbabilityResult {
            category: Some(category),
            item_level: Some(input.item_level),
            sources_used,
            affix_type: Some(affix_type),
            excluded_families: Vec::new(),
            pool_mod_count: 0,
            total_weight: 0,
            target_mod_count: 0,
            target_weight: 0,
            combined_probability_pct: 0.0,
            targets: Vec::new(),
            message: Some(message.to_string()),
            error: None,
            suggestions: Vec::new(),
        };
    }

    let targets: Vec<&ModProbabilityRow> = if input.target_keywords.is_empty() {
        pool.clone()
    } else {
        let tkws: Vec<String> = normalize_keywords(&input.target_keywords, lang)
            .into_iter()
            .map(|kw| kw.to_lowercase())
            .collect();
        pool.iter()
            .copied()
            .filter(|m| {
                let hay = format!("{} {} {}", m.text, m.name, m.mod_family.join(" ")).to_lowercase();
                tkws.iter().all(|kw| hay.contains(kw.as_str()))
            })
            .collect()
    };

    let target_weight: i64 = targets.iter().map(|m| m.weight).sum();
    let total_f = total_weight as f64;
    let combined_probability_pct = round_half_even((target_weight as f64) / total_f * 100.0, 4);

    let target_items: Vec<ModProbabilityTarget> = targets
        .iter()
        .take(30)
        .map(|m| ModProbabilityTarget {
            source: m.source.clone(),
            name: if m.name.is_empty() {
                "-".to_string()
            } else {
                m.name.clone()
            },
            level: m.level,
            text: m.text.clone(),
            mod_family: m.mod_family.clone(),
            weight: m.weight,
            probability_pct: round_half_even((m.weight as f64) / total_f * 100.0, 4),
        })
        .collect();

    ModProbabilityResult {
        category: Some(category),
        item_level: Some(input.item_level),
        sources_used,
        affix_type: Some(affix_type),
        excluded_families: existing.into_iter().collect(),
        pool_mod_count: pool.len(),
        total_weight,
        target_mod_count: targets.len(),
        target_weight,
        combined_probability_pct,
        targets: target_items,
        message: None,
        error: None,
        suggestions: Vec::new(),
    }
}

/// Calculate exact roll probability against a compiled read-only `DataPack`.
#[cfg(feature = "datapack")]
pub fn calc_mod_probability(
    pack: &DataPack,
    lang: Lang,
    input: &ModProbabilityInput,
) -> Result<ModProbabilityResult> {
    let rows = pack.with_conn(Some(lang), |conn| {
        let mut stmt = conn.prepare_cached(
            "SELECT c.category_slug, c.source_key, c.level, c.weight, c.mod_family_json, i.payload_json \
             FROM mods_core c \
             JOIN lang.i18n_records i ON i.entity_type = 'mod' AND i.entity_id = CAST(c.id AS TEXT) \
             ORDER BY c.id",
        )?;
        let iter = stmt.query_map([], |row| {
            let category_slug: String = row.get::<_, Option<String>>(0)?.unwrap_or_default();
            let source_key: String = row.get::<_, Option<String>>(1)?.unwrap_or_default();
            let level: Option<i64> = row.get(2)?;
            let weight: i64 = row.get::<_, Option<i64>>(3)?.unwrap_or(0);
            let mod_family_json: String = row.get(4)?;
            let payload_json: String = row.get(5)?;
            Ok((category_slug, source_key, level, weight, mod_family_json, payload_json))
        })?;
        let mut out = Vec::new();
        for item in iter {
            let (category_slug, source_key, level, weight, mod_family_json, payload_json) = item?;
            let payload: serde_json::Value =
                serde_json::from_str(&payload_json).unwrap_or(serde_json::Value::Null);
            let mod_family: Vec<String> = serde_json::from_str(&mod_family_json).unwrap_or_default();
            out.push(ModProbabilityRow {
                category: payload
                    .get("category")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
                category_slug,
                source: payload
                    .get("source")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
                source_key,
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
                weight,
                mod_family,
                text: payload
                    .get("text")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
            });
        }
        Ok(out)
    })?;
    Ok(calc_mod_probability_from_rows(&rows, lang, input))
}

#[cfg(all(test, feature = "datapack"))]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn pack_dir() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../dist/packs/1.0.1")
    }

    fn golden_path() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../tools/parity/goldens/catalog_queries.json")
    }

    #[test]
    fn parity_calc_mod_probability_goldens() {
        let pack = DataPack::open(pack_dir()).expect("open datapack");
        let raw = std::fs::read_to_string(golden_path()).expect("read catalog_queries.json");
        let golden: serde_json::Value = serde_json::from_str(&raw).expect("parse golden");
        let cases = golden["calc_mod_probability"].as_array().expect("cases");
        assert_eq!(cases.len(), 3);

        for (idx, case) in cases.iter().enumerate() {
            let inp = &case["input"];
            let expected = &case["result"];
            let lang = if inp["affix_type"].as_str() == Some("Prefix") {
                Lang::En
            } else {
                Lang::Zh
            };
            let input = ModProbabilityInput {
                category: inp["category"].as_str().unwrap().to_string(),
                item_level: inp["item_level"].as_i64().unwrap(),
                affix_type: inp["affix_type"].as_str().map(str::to_string),
                source: inp["source"].as_str().map(str::to_string),
                target_keywords: inp["target_keywords"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|v| v.as_str().unwrap().to_string())
                    .collect(),
                existing_families: Vec::new(),
            };
            let actual = calc_mod_probability(&pack, lang, &input).expect("calc prob");
            assert_eq!(
                actual.category.as_deref(),
                expected["category"].as_str(),
                "case {idx} category"
            );
            assert_eq!(
                actual.pool_mod_count,
                expected["pool_mod_count"].as_u64().unwrap() as usize,
                "case {idx} pool_mod_count"
            );
            assert_eq!(
                actual.total_weight,
                expected["total_weight"].as_i64().unwrap(),
                "case {idx} total_weight"
            );
            assert_eq!(
                actual.target_mod_count,
                expected["target_mod_count"].as_u64().unwrap() as usize,
                "case {idx} target_mod_count"
            );
            assert_eq!(
                actual.target_weight,
                expected["target_weight"].as_i64().unwrap(),
                "case {idx} target_weight"
            );
            assert_eq!(
                actual.combined_probability_pct,
                expected["combined_probability_pct"].as_f64().unwrap(),
                "case {idx} combined_probability_pct"
            );
            assert_eq!(
                actual.sources_used,
                expected["sources_used"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|v| v.as_str().unwrap().to_string())
                    .collect::<Vec<_>>(),
                "case {idx} sources_used"
            );
            let exp_targets = expected["targets"].as_array().unwrap();
            assert_eq!(actual.targets.len(), exp_targets.len(), "case {idx} targets len");
            for (ti, exp_t) in exp_targets.iter().enumerate() {
                let act_t = &actual.targets[ti];
                assert_eq!(act_t.name, exp_t["name"].as_str().unwrap(), "case {idx} target {ti} name");
                assert_eq!(act_t.text, exp_t["text"].as_str().unwrap(), "case {idx} target {ti} text");
                assert_eq!(act_t.weight, exp_t["weight"].as_i64().unwrap(), "case {idx} target {ti} weight");
                assert_eq!(
                    act_t.probability_pct,
                    exp_t["probability_pct"].as_f64().unwrap(),
                    "case {idx} target {ti} pct"
                );
            }
        }
    }

    #[test]
    fn desecrated_otherworldly_shared_pool_and_family_exclusion() {
        let pack = DataPack::open(pack_dir()).expect("open datapack");
        let input = ModProbabilityInput {
            category: "Rings".to_string(),
            item_level: 82,
            affix_type: Some("Suffix".to_string()),
            source: Some("Desecrated".to_string()),
            target_keywords: Vec::new(),
            existing_families: Vec::new(),
        };
        let res = calc_mod_probability(&pack, Lang::En, &input).expect("calc desecrated");
        assert!(res.total_weight > 0);
        assert!(res.sources_used.len() >= 2 || res.sources_used.iter().any(|s| s.contains("Desecrated")));

        let excluded = ModProbabilityInput {
            category: "Rings".to_string(),
            item_level: 80,
            affix_type: Some("Prefix".to_string()),
            source: Some("Base".to_string()),
            target_keywords: vec!["maximum Life".to_string()],
            existing_families: vec!["IncreasedLife".to_string()],
        };
        let res_ex = calc_mod_probability(&pack, Lang::En, &excluded).expect("calc excluded");
        assert_eq!(res_ex.target_mod_count, 0);
        assert_eq!(res_ex.combined_probability_pct, 0.0);
        assert_eq!(res_ex.excluded_families, vec!["IncreasedLife".to_string()]);
    }
}
