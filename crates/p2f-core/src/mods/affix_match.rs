//! Bilingual EN<->ZH/TW affix template matching, tier/source badges, granted skill resolution,
//! and Pale Sovereign's Demand affinity expansion (mirrors upstream `build_affixes.py` & `granted_skill.py`).

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::LazyLock;

use regex::Regex;
use serde::{Deserialize, Serialize};
use ts_rs::TS;
use unicode_normalization::UnicodeNormalization;

#[cfg(feature = "datapack")]
use crate::datapack::DataPack;
#[cfg(feature = "datapack")]
use crate::model::Lang;
#[cfg(feature = "datapack")]
use crate::mods::equipment_panel::{equipment_panel, is_unique_rarity};
#[cfg(feature = "datapack")]
use crate::Result;

#[cfg(feature = "datapack")]
const SOCKET_SOURCES: &[&str] = &[
    "Rune",
    "UniqueRune",
    "SoulCore",
    "Idol",
    "AbyssalEye",
    "CongealedMist",
    "socketable",
];

#[cfg(feature = "datapack")]
const CRAFT_SOURCES: &[&str] = &["essence", "perfect_essence"];

static NUMBER_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\((\d+(?:\.\d+)?)\s*[—–−-]\s*(\d+(?:\.\d+)?)\)|(\d+(?:\.\d+)?)").expect("regex")
});
static BONDED_KEY_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(?:羁绊|绑定|bonded)\s*[:：]\s*").expect("regex"));
static BONDED_LINE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^(?:羁绊|绑定|Bonded)\s*[:：]").expect("regex"));
static VARIANT_PREFIX_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(力量|敏捷|智慧)\s+(\+.+)$").expect("regex"));
#[cfg(feature = "datapack")]
static AFFINITY_PREFIX_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^(?:Grants |获得|獲得)\s*").expect("regex"));
#[cfg(feature = "datapack")]
static GRANTED_SKILL_LINE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)^\s*(?:(?:获得技能|獲得技能|Grants?\s+Skill)\s*[：:]?\s*)?(?:(?:等级|等級|Level)\s*(\d+)\s*)?(.+?)\s*$",
    )
    .expect("regex")
});
#[cfg(feature = "datapack")]
static DIGITS_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\d+").expect("regex"));
#[cfg(feature = "datapack")]
static WHITESPACE_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s+").expect("regex"));

/// Paired names from `poe2db.tw/{us,cn}/Pale_Sovereigns_Demand` (upstream `_AFFINITY_ZH`).
const AFFINITY_ZH: &[(&str, &str)] = &[
    ("Lesser Molten Affinity", "低阶熔火亲和"),
    ("Lesser Glacial Affinity", "低阶冰川亲和"),
    ("Lesser Fulmination Affinity", "低阶雷鸣亲和"),
    ("Lesser Entropy Affinity", "低阶熵增亲和"),
    ("Lesser Impact Affinity", "低阶冲击亲和"),
    ("Lesser Leadership Affinity", "低阶统御亲和"),
    ("Lesser Vitae Affinity", "低阶生机亲和"),
    ("Lesser Anima Affinity", "低阶灵魄亲和"),
    ("Lesser Resilience Affinity", "低阶坚韧亲和"),
    ("Lesser Elusion Affinity", "低阶闪避亲和"),
    ("Lesser Aegis Affinity", "低阶护盾亲和"),
    ("Lesser Menace Affinity", "低阶威慑亲和"),
    ("Lesser Agility Affinity", "低阶灵巧亲和"),
    ("Lesser Influence Affinity", "低阶影响亲和"),
    ("Lesser Assault Affinity", "低阶强袭亲和"),
    ("Lesser Arcana Affinity", "低阶秘法亲和"),
    ("Lesser Defiance Affinity", "低阶抗争亲和"),
    ("Lesser Wasting Affinity", "低阶耗散亲和"),
    ("Lesser Bewitchment Affinity", "低阶蛊惑亲和"),
    ("Moderate Molten Affinity", "中阶熔火亲和"),
    ("Moderate Scorching Affinity", "中阶酷热亲和"),
    ("Moderate Infernal Affinity", "中阶狱炎亲和"),
    ("Moderate Glacial Affinity", "中阶冰川亲和"),
    ("Moderate Arctic Affinity", "中阶极地亲和"),
    ("Moderate Gelid Affinity", "中阶冰寒亲和"),
    ("Moderate Fulmination Affinity", "中阶雷鸣亲和"),
    ("Moderate Static Affinity", "中阶静电亲和"),
    ("Moderate Charged Affinity", "中阶充能亲和"),
    ("Moderate Entropy Affinity", "中阶熵增亲和"),
    ("Moderate Viscera Affinity", "中阶脏腑亲和"),
    ("Moderate Lancing Affinity", "中阶突刺亲和"),
    ("Moderate Subdual Affinity", "中阶压制亲和"),
    ("Moderate Crushing Affinity", "中阶碾压亲和"),
    ("Moderate Osteomancy Affinity", "中阶白骨法术亲和"),
    ("Moderate Root Affinity", "中阶根须亲和"),
    ("Moderate Leadership Affinity", "中阶统御亲和"),
    ("Moderate Horde Affinity", "中阶部族亲和"),
    ("Moderate Bond Affinity", "中阶羁绊亲和"),
    ("Moderate Adjuration Affinity", "中阶号令亲和"),
    ("Moderate Vitae Affinity", "中阶生机亲和"),
    ("Moderate Thirst Affinity", "中阶渴求亲和"),
    ("Moderate Hunger Affinity", "中阶饥饿亲和"),
    ("Moderate Sanguimancy Affinity", "中阶血咒亲和"),
    ("Moderate Anima Affinity", "中阶灵魄亲和"),
    ("Moderate Welling Affinity", "中阶涌流亲和"),
    ("Moderate Satiety Affinity", "中阶饱足亲和"),
    ("Moderate Resilience Affinity", "中阶坚韧亲和"),
    ("Moderate Elusion Affinity", "中阶闪避亲和"),
    ("Moderate Aegis Affinity", "中阶护盾亲和"),
    ("Moderate Initiative Affinity", "中阶先机亲和"),
    ("Moderate Marksman Affinity", "中阶神射亲和"),
    ("Moderate Reaper Affinity", "中阶收割亲和"),
    ("Moderate Skulking Affinity", "中阶匿踪亲和"),
    ("Moderate Agility Affinity", "中阶灵巧亲和"),
    ("Moderate Tumble Affinity", "中阶翻滚亲和"),
    ("Moderate Alacrity Affinity", "中阶迅捷亲和"),
    ("Moderate Influence Affinity", "中阶影响亲和"),
    ("Moderate Vigour Affinity", "中阶活力亲和"),
    ("Moderate Morale Affinity", "中阶士气亲和"),
    ("Moderate Enhancement Affinity", "中阶强化亲和"),
    ("Moderate Bastion Affinity", "中阶堡垒亲和"),
    ("Moderate Berserk Affinity", "中阶盛怒亲和"),
    ("Moderate Flow Affinity", "中阶流转亲和"),
    ("Moderate Boast Affinity", "中阶夸耀亲和"),
    ("Moderate Monument Affinity", "中阶丰碑亲和"),
    ("Moderate Siege Affinity", "中阶攻城亲和"),
    ("Moderate Slinger Affinity", "中阶投射亲和"),
    ("Moderate Idolatry Affinity", "中阶偶像崇拜亲和"),
    ("Moderate Principle Affinity", "中阶信条亲和"),
    ("Moderate Dispersion Affinity", "中阶弥散亲和"),
    ("Moderate Insulation Affinity", "中阶隔绝亲和"),
    ("Moderate Conduction Affinity", "中阶传导亲和"),
    ("Moderate Order Affinity", "中阶秩序亲和"),
    ("Moderate Virulence Affinity", "中阶毒力亲和"),
    ("Moderate Anemia Affinity", "中阶贫血亲和"),
    ("Moderate Bewitchment Affinity", "中阶蛊惑亲和"),
    ("Moderate Ruination Affinity", "中阶毁灭亲和"),
    ("Moderate Liturgy Affinity", "中阶圣礼亲和"),
    ("Greater Molten Affinity", "高阶熔火亲和"),
    ("Greater Glacial Affinity", "高阶冰川亲和"),
    ("Greater Fulmination Affinity", "高阶雷鸣亲和"),
    ("Greater Entropy Affinity", "高阶熵增亲和"),
    ("Greater Impact Affinity", "高阶冲击亲和"),
    ("Greater Leadership Affinity", "高阶统御亲和"),
    ("Greater Vitae Affinity", "高阶生机亲和"),
    ("Greater Anima Affinity", "高阶灵魄亲和"),
    ("Greater Resilience Affinity", "高阶坚韧亲和"),
    ("Greater Elusion Affinity", "高阶闪避亲和"),
    ("Greater Aegis Affinity", "高阶护盾亲和"),
    ("Greater Menace Affinity", "高阶威慑亲和"),
    ("Greater Agility Affinity", "高阶灵巧亲和"),
    ("Greater Influence Affinity", "高阶影响亲和"),
    ("Greater Assault Affinity", "高阶强袭亲和"),
    ("Greater Arcana Affinity", "高阶秘法亲和"),
    ("Greater Defiance Affinity", "高阶抗争亲和"),
    ("Greater Wasting Affinity", "高阶耗散亲和"),
    ("Greater Bewitchment Affinity", "高阶蛊惑亲和"),
];

/// Look up the Chinese name for an English Pale Sovereign affinity.
pub fn affinity_zh_name(en_name: &str) -> Option<&'static str> {
    AFFINITY_ZH
        .iter()
        .find(|(en, _)| *en == en_name)
        .map(|(_, zh)| *zh)
}

/// Normalize a modifier line into `(template_key, numeric_bounds)`.
///
/// Applies NFKC normalization, lowercasing, smart-apostrophe folding, bonded-prefix
/// stripping, `#` placeholder substitution for numbers/ranges, and whitespace removal.
pub fn pattern(text: &str) -> (String, Vec<(f64, f64)>) {
    let mut values = Vec::new();
    let norm: String = text.nfkc().collect::<String>().to_lowercase().replace('’', "'");
    let stripped = BONDED_KEY_RE.replace(&norm, "");
    let replaced = NUMBER_RE.replace_all(&stripped, |caps: &regex::Captures<'_>| {
        if let (Some(lo), Some(hi)) = (caps.get(1), caps.get(2)) {
            let l = lo.as_str().parse::<f64>().unwrap_or(0.0);
            let h = hi.as_str().parse::<f64>().unwrap_or(0.0);
            values.push((l, h));
        } else if let Some(single) = caps.get(3) {
            let v = single.as_str().parse::<f64>().unwrap_or(0.0);
            values.push((v, v));
        }
        "#"
    });
    let key: String = replaced.chars().filter(|c| !c.is_whitespace()).collect();
    (key, values)
}

/// Expand generic attribute placeholders into per-attribute template variants.
pub fn attribute_variants(line: &str) -> Vec<String> {
    for (options, sep_values) in [
        ("力量、敏捷或智慧", &["力量", "敏捷", "智慧"][..]),
        (
            "Strength, Dexterity or Intelligence",
            &["Strength", "Dexterity", "Intelligence"][..],
        ),
    ] {
        if line.contains(options) {
            return sep_values
                .iter()
                .map(|val| {
                    let v = line.replace(options, val);
                    VARIANT_PREFIX_RE.replace(&v, "$2 $1").into_owned()
                })
                .collect();
        }
    }
    vec![line.to_string()]
}

/// Compute roll percentile matching upstream Python `round(100 * (actual - low) / (high - low))`.
pub fn compute_roll_pct(actual: f64, low: f64, high: f64) -> i64 {
    if (high - low).abs() < f64::EPSILON {
        return 100;
    }
    (100.0 * (actual - low) / (high - low)).round_ties_even() as i64
}

/// Map a base item's category and attribute requirements to its `mods_core.category`.
pub fn mod_category_for_base(
    category: &str,
    req_str: Option<i64>,
    req_dex: Option<i64>,
    req_int: Option<i64>,
    valid_categories: &HashSet<String>,
) -> String {
    if !matches!(category, "护甲" | "头盔" | "手套" | "鞋子") {
        return if valid_categories.contains(category) {
            category.to_string()
        } else {
            String::new()
        };
    }
    let mut attrs = Vec::new();
    if req_str.unwrap_or(0) > 0 {
        attrs.push("str");
    }
    if req_dex.unwrap_or(0) > 0 {
        attrs.push("dex");
    }
    if req_int.unwrap_or(0) > 0 {
        attrs.push("int");
    }
    let candidate = if attrs.is_empty() {
        category.to_string()
    } else {
        format!("{category}({})", attrs.join("_"))
    };
    if valid_categories.contains(&candidate) {
        candidate
    } else {
        String::new()
    }
}

/// Rolled value percentile detail inside a matched affix.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
pub struct AffixRoll {
    pub value: f64,
    pub low: f64,
    pub high: f64,
    pub pct: i64,
}

/// Candidate crafting/socketable/desecrated bone source for a matched affix.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct AffixSourceCandidate {
    #[serde(rename = "type")]
    pub kind: String,
    pub name: String,
    #[serde(default)]
    pub en: String,
    #[serde(default)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub confirmed: Option<bool>,
    #[serde(default)]
    pub asset_key: String,
    #[serde(default)]
    pub effects: Vec<String>,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub level: Option<i64>,
    #[serde(default)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub category: Option<String>,
    pub candidate: bool,
}

/// Matched affix metadata including tier/source badge (`T1..Tn`, `R`, `V`, `C`, `D`, `A`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
pub struct AffixDetail {
    pub tier: String,
    #[serde(default)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub side: Option<String>,
    #[serde(default)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pattern: Option<String>,
    #[serde(default)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub level: Option<i64>,
    #[serde(default)]
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub rolls: Vec<AffixRoll>,
    #[serde(default)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group: Option<usize>,
    #[serde(default)]
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub sources: Vec<AffixSourceCandidate>,
    #[serde(default)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub inferred: Option<bool>,
    #[serde(default)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub affinity: Option<bool>,
}

/// Resolved exact-level granted skill tooltip detail.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
pub struct GrantedSkillDetail {
    pub name: String,
    pub level: u32,
    pub icon: String,
    #[ts(type = "Record<string, unknown>")]
    pub hover: serde_json::Value,
}

#[cfg(feature = "datapack")]
fn is_socket_source(src: &str) -> bool {
    SOCKET_SOURCES.contains(&src)
}

#[cfg(feature = "datapack")]
fn is_craft_source(src: &str) -> bool {
    CRAFT_SOURCES.contains(&src)
}

#[cfg(feature = "datapack")]
fn item_lines(item: &serde_json::Value, field: &str) -> Vec<String> {
    let mut val = item.get(field).and_then(|v| v.as_array());
    if field == "explicits" && val.map(|a| a.is_empty()).unwrap_or(true) {
        val = item.get("mods").and_then(|v| v.as_array());
    }
    val.map(|arr| {
        arr.iter()
            .filter_map(|v| v.as_str().map(str::to_string))
            .collect()
    })
    .unwrap_or_default()
}

#[cfg(feature = "datapack")]
fn norm_tags(raw: Option<&serde_json::Value>) -> Vec<String> {
    match raw {
        Some(serde_json::Value::Array(arr)) => arr
            .iter()
            .filter_map(|v| v.as_str().map(|s| s.trim().to_string()))
            .filter(|s| !s.is_empty())
            .collect(),
        Some(serde_json::Value::String(s)) => s
            .split([',', '，', '·', '|'])
            .map(|p| p.trim().to_string())
            .filter(|p| !p.is_empty())
            .collect(),
        _ => Vec::new(),
    }
}

/// In-memory template candidate row used by the pure matcher.
#[derive(Debug, Clone)]
pub struct TemplateRow {
    pub mod_id: i64,
    pub source_key: String,
    pub category_group: String,
    pub category: String,
    pub category_en: String,
    pub affix_type: String,
    pub affix_type_en: String,
    pub name: String,
    pub name_en: String,
    pub text: String,
    pub text_en: String,
    pub level: Option<i64>,
    pub tier: i64,
    pub part_index: usize,
    pub parts_total: usize,
    pub bounds: Vec<(f64, f64)>,
}

/// Pure multi-line affix matcher against a slice of candidate `TemplateRow`s (WASM-safe).
///
/// Handles single-line and multi-line alloy joins (requiring distinct item lines per part),
/// `normal` ilvl filtering, bonded prefix requirement, and roll bounds/percentile calculation.
pub fn match_lines_pure<'a>(
    lines: &[String],
    templates_by_key: &HashMap<String, Vec<&'a TemplateRow>>,
    allowed_sources: &HashSet<&str>,
    ilvl: i64,
) -> HashMap<usize, Vec<(&'a TemplateRow, Vec<AffixRoll>, Option<usize>)>> {
    // mod_id -> (row, part_index -> vec[(line_pos, rolls)])
    let mut by_mod: HashMap<i64, (&'a TemplateRow, HashMap<usize, Vec<(usize, Vec<AffixRoll>)>>)> =
        HashMap::new();

    for (pos, line) in lines.iter().enumerate() {
        let (key, values) = pattern(line);
        if key.is_empty() {
            continue;
        }
        let Some(cands) = templates_by_key.get(&key) else {
            continue;
        };
        for row in cands {
            if !allowed_sources.contains(row.source_key.as_str()) {
                continue;
            }
            if values.len() != row.bounds.len() {
                continue;
            }
            if row.source_key == "normal" && ilvl > 0 {
                if let Some(lv) = row.level {
                    if lv > ilvl {
                        continue;
                    }
                }
            }
            if row.source_key == "bonded" && !BONDED_LINE_RE.is_match(line) {
                continue;
            }
            let bounds_ok = values.iter().zip(row.bounds.iter()).all(|(&(actual, expected), &(low, high))| {
                let lo = low.min(high);
                let hi = low.max(high);
                (actual - expected).abs() < 1e-9 && actual >= lo - 1e-9 && actual <= hi + 1e-9
            });
            if !bounds_ok {
                continue;
            }
            let rolls: Vec<AffixRoll> = values
                .iter()
                .zip(row.bounds.iter())
                .filter(|(_, (low, high))| (high - low).abs() > 1e-9)
                .map(|(&(actual, _), &(low, high))| AffixRoll {
                    value: actual,
                    low,
                    high,
                    pct: compute_roll_pct(actual, low, high),
                })
                .collect();
            let entry = by_mod
                .entry(row.mod_id)
                .or_insert_with(|| (*row, HashMap::new()));
            entry.1.entry(row.part_index).or_default().push((pos, rolls));
        }
    }

    let mut found: HashMap<usize, Vec<(&'a TemplateRow, Vec<AffixRoll>, Option<usize>)>> =
        HashMap::new();
    for (row, choices) in by_mod.into_values() {
        if choices.len() != row.parts_total {
            continue;
        }
        if row.parts_total == 1 {
            if let Some(part0) = choices.get(&0) {
                for (pos, rolls) in part0 {
                    found.entry(*pos).or_default().push((row, rolls.clone(), None));
                }
            }
            continue;
        }
        let mut taken: BTreeMap<usize, Vec<AffixRoll>> = BTreeMap::new();
        let mut complete = true;
        for part_idx in 0..row.parts_total {
            let next_hit = choices
                .get(&part_idx)
                .and_then(|opts| opts.iter().find(|(pos, _)| !taken.contains_key(pos)));
            if let Some((pos, rolls)) = next_hit {
                taken.insert(*pos, rolls.clone());
            } else {
                complete = false;
                break;
            }
        }
        if complete {
            let group_pos = taken.keys().next().copied();
            for (pos, rolls) in taken {
                found.entry(pos).or_default().push((row, rolls, group_pos));
            }
        }
    }
    found
}

/// Look up a localized modifier template in `lang.en_locale_templates`.
#[cfg(feature = "datapack")]
pub fn lookup_locale_template(
    pack: &DataPack,
    lang: Lang,
    en_template: &str,
) -> Result<Option<String>> {
    pack.with_conn(Some(lang), |conn| {
        let mut stmt = conn.prepare_cached(
            "SELECT local_template FROM lang.en_locale_templates WHERE en_template = ?1 LIMIT 1",
        )?;
        let mut rows = stmt.query([en_template])?;
        if let Some(row) = rows.next()? {
            Ok(Some(row.get::<_, String>(0)?))
        } else {
            Ok(None)
        }
    })
}

/// Translate an English modifier line using `lang.en_locale_templates` with `#` substitution.
#[cfg(feature = "datapack")]
pub fn translate_mod_en_to_zh(pack: &DataPack, lang: Lang, line: &str) -> Result<String> {
    if lang == Lang::En {
        return Ok(line.to_string());
    }
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    let mut nums = Vec::new();
    let tpl = NUMBER_RE
        .replace_all(trimmed, |caps: &regex::Captures<'_>| {
            nums.push(caps[0].to_string());
            "#"
        })
        .into_owned();
    let norm_tpl = WHITESPACE_RE.replace_all(tpl.trim(), " ").into_owned();

    if let Some(local_tpl) = lookup_locale_template(pack, lang, &norm_tpl)? {
        let mut out = String::new();
        let mut parts = local_tpl.split('#');
        if let Some(first) = parts.next() {
            out.push_str(first);
        }
        for (i, rest) in parts.enumerate() {
            if let Some(n) = nums.get(i) {
                out.push_str(n);
            } else {
                out.push('#');
            }
            out.push_str(rest);
        }
        return Ok(out);
    }
    Ok(line.to_string())
}

#[cfg(feature = "datapack")]
fn resolve_mod_category(pack: &DataPack, item: &serde_json::Value) -> Result<Option<String>> {
    let keys: Vec<String> = ["base_type_en", "base_type", "base", "name"]
        .into_iter()
        .filter_map(|k| item.get(k).and_then(|v| v.as_str()))
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty())
        .collect();
    if keys.is_empty() {
        return Ok(None);
    }
    pack.with_conn(None, |conn| {
        let mut valid_cats: HashSet<String> = HashSet::new();
        {
            let mut stmt = conn.prepare_cached(
                "SELECT DISTINCT category FROM mods_core WHERE source_key = 'normal'",
            )?;
            let iter = stmt.query_map([], |row| row.get::<_, String>(0))?;
            for c in iter.flatten() {
                valid_cats.insert(c);
            }
        }
        for k in &keys {
            let mut stmt = conn.prepare_cached(
                "SELECT category, req_str, req_dex, req_int FROM bases_core \
                 WHERE lower(slug) = ?1 OR lower(coalesce(name,'')) = ?1 OR lower(coalesce(name_en,'')) = ?1 \
                 LIMIT 1",
            )?;
            let mut rows = stmt.query([k])?;
            if let Some(row) = rows.next()? {
                let category: String = row.get::<_, Option<String>>(0)?.unwrap_or_default();
                let req_str: Option<i64> = row.get(1)?;
                let req_dex: Option<i64> = row.get(2)?;
                let req_int: Option<i64> = row.get(3)?;
                let mc = mod_category_for_base(&category, req_str, req_dex, req_int, &valid_cats);
                if !mc.is_empty() {
                    return Ok(Some(mc));
                }
            }
        }
        Ok(None)
    })
}

#[cfg(feature = "datapack")]
fn load_templates_for_keys(
    pack: &DataPack,
    category: &str,
    keys: &[String],
) -> Result<Vec<TemplateRow>> {
    if keys.is_empty() {
        return Ok(Vec::new());
    }
    let key_set: HashSet<&str> = keys.iter().map(String::as_str).collect();
    // Collect matching mod_ids first, then fetch all parts for those mod_ids (required for multi-line alloys).
    pack.with_conn(Some(Lang::En), |conn| {
        let mut mod_ids: HashSet<i64> = HashSet::new();
        {
            let mut stmt = conn.prepare_cached(
                "SELECT DISTINCT mod_id, template_key FROM mod_templates WHERE category = ?1",
            )?;
            let mut rows = stmt.query([category])?;
            while let Some(row) = rows.next()? {
                let mid: i64 = row.get(0)?;
                let tkey: String = row.get(1)?;
                if key_set.contains(tkey.as_str()) {
                    mod_ids.insert(mid);
                }
            }
        }
        if mod_ids.is_empty() {
            return Ok(Vec::new());
        }

        let mut out = Vec::new();
        for mid in mod_ids {
            let mut stmt = conn.prepare_cached(
                "SELECT t.mod_id, t.source_key, m.category_group, m.category, \
                        m.affix_type, m.name, m.text, t.level, t.tier, \
                        t.part_index, t.parts_total, t.bounds_json, t.lang, \
                        ei.payload_json \
                 FROM mod_templates t \
                 JOIN mods_core m ON m.id = t.mod_id \
                 LEFT JOIN lang.i18n_records ei ON ei.entity_type = 'mod' AND ei.entity_id = CAST(t.mod_id AS TEXT) \
                 WHERE t.mod_id = ?1",
            )?;
            let mut rows = stmt.query([mid])?;
            while let Some(row) = rows.next()? {
                let bounds_json: String = row.get(11)?;
                let bounds: Vec<(f64, f64)> = serde_json::from_str::<Vec<Vec<f64>>>(&bounds_json)
                    .unwrap_or_default()
                    .into_iter()
                    .filter_map(|p| if p.len() >= 2 { Some((p[0], p[1])) } else { None })
                    .collect();
                let en_payload_json: Option<String> = row.get(13)?;
                let en_payload: serde_json::Value = en_payload_json
                    .as_deref()
                    .and_then(|s| serde_json::from_str(s).ok())
                    .unwrap_or(serde_json::Value::Null);
                let _lang_col: String = row.get(12)?;
                out.push(TemplateRow {
                    mod_id: row.get(0)?,
                    source_key: row.get::<_, Option<String>>(1)?.unwrap_or_default(),
                    category_group: row.get::<_, Option<String>>(2)?.unwrap_or_default(),
                    category: row.get::<_, Option<String>>(3)?.unwrap_or_default(),
                    category_en: en_payload
                        .get("category")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string(),
                    affix_type: row.get::<_, Option<String>>(4)?.unwrap_or_default(),
                    affix_type_en: en_payload
                        .get("affix_type")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string(),
                    name: row.get::<_, Option<String>>(5)?.unwrap_or_default(),
                    name_en: en_payload
                        .get("name")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string(),
                    text: row.get::<_, Option<String>>(6)?.unwrap_or_default(),
                    text_en: en_payload
                        .get("text")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string(),
                    level: row.get(7)?,
                    tier: row.get(8)?,
                    part_index: row.get::<_, i64>(9)? as usize,
                    parts_total: row.get::<_, i64>(10)? as usize,
                    bounds,
                });
            }
        }
        Ok(out)
    })
}

#[cfg(feature = "datapack")]
fn load_crafting_meta(pack: &DataPack) -> Result<HashMap<String, (String, String)>> {
    pack.with_conn(Some(Lang::En), |conn| {
        let mut stmt = conn.prepare_cached(
            "SELECT c.name_en, c.name, c.image_key, i.payload_json \
             FROM crafting_core c \
             LEFT JOIN lang.i18n_records i ON i.entity_type = 'crafting' AND i.entity_id = c.slug",
        )?;
        let mut out = HashMap::new();
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let name_en: String = row.get::<_, Option<String>>(0)?.unwrap_or_default();
            let name_zh: String = row.get::<_, Option<String>>(1)?.unwrap_or_default();
            let image_key: String = row.get::<_, Option<String>>(2)?.unwrap_or_default();
            let payload_json: Option<String> = row.get(3)?;
            let desc = payload_json
                .as_deref()
                .and_then(|s| serde_json::from_str::<serde_json::Value>(s).ok())
                .map(|v| {
                    let mut parts: Vec<String> = v
                        .get("properties")
                        .and_then(|p| p.as_array())
                        .map(|a| {
                            a.iter()
                                .filter_map(|x| x.as_str().map(str::to_string))
                                .collect()
                        })
                        .unwrap_or_default();
                    if let Some(d) = v.get("description").and_then(|x| x.as_str()) {
                        if !d.is_empty() {
                            parts.push(d.to_string());
                        }
                    }
                    parts.join(" · ").trim_matches(|c| c == ' ' || c == '·').to_string()
                })
                .unwrap_or_default();
            let key = if !name_en.is_empty() { name_en } else { name_zh };
            if !key.is_empty() {
                out.insert(key, (image_key, desc));
            }
        }
        Ok(out)
    })
}

#[cfg(feature = "datapack")]
fn load_desecrated_bones(
    pack: &DataPack,
    row: &TemplateRow,
    english: bool,
    ilvl: i64,
) -> Result<Vec<AffixSourceCandidate>> {
    let kind = if row.category_group.contains("武器") || row.category == "箭袋" {
        "Jawbone"
    } else if row.category_group == "饰品" {
        "Collarbone"
    } else if row.category_group == "珠宝" {
        "Cranium"
    } else {
        "Rib"
    };
    pack.with_conn(None, |conn| {
        let mut stmt = conn.prepare_cached(
            "SELECT slug, name, name_en, image_key, payload_json FROM crafting_core WHERE category = '亵渎'",
        )?;
        let mut out = Vec::new();
        let mut rows = stmt.query([])?;
        while let Some(r) = rows.next()? {
            let slug: String = r.get(0)?;
            if slug.split('_').next_back() != Some(kind) {
                continue;
            }
            let name_zh: String = r.get::<_, Option<String>>(1)?.unwrap_or_default();
            let name_en: String = r.get::<_, Option<String>>(2)?.unwrap_or_default();
            let image_key: String = r.get::<_, Option<String>>(3)?.unwrap_or_default();
            let payload_json: String = r.get(4)?;
            let payload: serde_json::Value =
                serde_json::from_str(&payload_json).unwrap_or(serde_json::Value::Null);

            let props: Vec<String> = payload
                .get("properties")
                .and_then(|v| v.as_array())
                .map(|a| {
                    a.iter()
                        .filter_map(|x| x.as_str().map(str::to_string))
                        .collect()
                })
                .unwrap_or_default();

            let mut min_level: Option<i64> = None;
            for prop in &props {
                if prop.contains("最低词缀等级") {
                    if let Some(m) = DIGITS_RE.find(prop) {
                        min_level = m.as_str().parse::<i64>().ok();
                        break;
                    }
                }
            }
            if let Some(min_lv) = min_level {
                if ilvl > 0 && ilvl < min_lv {
                    continue;
                }
            }

            let mut desc_parts = props;
            if let Some(d) = payload.get("description").and_then(|v| v.as_str()) {
                if !d.is_empty() {
                    desc_parts.push(d.to_string());
                }
            }
            let effects: Vec<String> = payload
                .get("explicit_mods")
                .and_then(|v| v.as_array())
                .map(|a| {
                    a.iter()
                        .filter_map(|x| x.as_str().map(str::to_string))
                        .collect()
                })
                .unwrap_or_default();

            out.push(AffixSourceCandidate {
                kind: "desecrated".to_string(),
                name: if english && !name_en.is_empty() {
                    name_en.clone()
                } else {
                    name_zh
                },
                en: name_en,
                confirmed: None,
                asset_key: image_key,
                effects,
                description: desc_parts
                    .join(" · ")
                    .trim_matches(|c| c == ' ' || c == '·')
                    .to_string(),
                level: None,
                category: payload
                    .get("restriction")
                    .and_then(|v| v.as_str())
                    .map(str::to_string),
                candidate: true,
            });
        }
        Ok(out)
    })
}

#[cfg(feature = "datapack")]
fn load_pale_sovereign_rows(pack: &DataPack) -> Result<Vec<String>> {
    pack.with_conn(None, |conn| {
        let mut stmt = conn.prepare_cached(
            "SELECT payload_json FROM uniques_core WHERE slug = 'Pale_Sovereigns_Demand' LIMIT 1",
        )?;
        let mut rows = stmt.query([])?;
        if let Some(row) = rows.next()? {
            let payload_json: String = row.get(0)?;
            let payload: serde_json::Value =
                serde_json::from_str(&payload_json).unwrap_or(serde_json::Value::Null);
            Ok(payload
                .get("affinity_mods")
                .and_then(|v| v.as_array())
                .map(|a| {
                    a.iter()
                        .filter_map(|x| x.as_str().map(str::to_string))
                        .collect()
                })
                .unwrap_or_default())
        } else {
            Ok(Vec::new())
        }
    })
}

#[cfg(feature = "datapack")]
fn load_affinity_map(pack: &DataPack) -> Result<HashMap<String, (String, String)>> {
    let mut map = HashMap::new();
    for row in load_pale_sovereign_rows(pack)? {
        let rest = row.split_once('】').map(|(_, r)| r).unwrap_or("");
        let en_name = rest.split_once(" [").map(|(n, _)| n).unwrap_or(rest).trim();
        let effects = row.split_once(" — ").map(|(_, e)| e).unwrap_or("").to_string();
        if let Some(zh_name) = affinity_zh_name(en_name) {
            map.insert(en_name.to_lowercase(), (en_name.to_string(), effects.clone()));
            map.insert(zh_name.to_lowercase(), (en_name.to_string(), effects));
        }
    }
    Ok(map)
}

/// Expand rolled Pale Sovereign's Demand (`苍白王谕`) affinity lines into full stage effects.
#[cfg(feature = "datapack")]
pub fn expand_pale_sovereign_affinities(
    pack: &DataPack,
    jewel: &serde_json::Value,
    lang: Lang,
) -> Result<Vec<String>> {
    let slug = jewel.get("db_slug").and_then(|v| v.as_str()).unwrap_or("").trim();
    let db_name = jewel.get("db_name").and_then(|v| v.as_str()).unwrap_or("").trim();
    let name = jewel.get("name").and_then(|v| v.as_str()).unwrap_or("").trim();
    let is_ps = slug == "Pale_Sovereigns_Demand"
        || matches!(db_name, "Pale Sovereign's Demand" | "苍白王谕" | "蒼白王諭")
        || matches!(name, "Pale Sovereign's Demand" | "苍白王谕" | "蒼白王諭");
    if !is_ps {
        return Ok(Vec::new());
    }
    let mods: Vec<&str> = jewel
        .get("mods")
        .and_then(|v| v.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|x| x.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .collect()
        })
        .unwrap_or_default();
    if mods.is_empty() {
        return Ok(Vec::new());
    }

    let is_en = lang == Lang::En;
    let mut lookup: HashMap<String, String> = HashMap::new();
    for row in load_pale_sovereign_rows(pack)? {
        if !row.contains('—') {
            continue;
        }
        let Some((tier_prefix, rest)) = row.split_once('】') else {
            continue;
        };
        let en_name = rest.split_once(" [").map(|(n, _)| n).unwrap_or(rest).trim();
        let zh_name = affinity_zh_name(en_name).unwrap_or("");
        let display_line = if !zh_name.is_empty() && !is_en {
            if let Some((_, tag_part)) = rest.split_once(" [") {
                format!("{tier_prefix}】{zh_name} ({en_name}) [{tag_part}")
            } else {
                row.clone()
            }
        } else {
            row.clone()
        };
        lookup.insert(en_name.to_lowercase(), display_line.clone());
        if !zh_name.is_empty() {
            lookup.insert(zh_name.to_lowercase(), display_line);
        }
    }

    let mut out = Vec::new();
    for raw_mod in mods {
        let key = AFFINITY_PREFIX_RE.replace(raw_mod, "").trim().to_lowercase();
        if let Some(hit) = lookup.get(&key) {
            out.push(hit.clone());
        }
    }
    Ok(out)
}

/// Match an equipment or jewel item's affix lines against `core.sqlite::mod_templates`.
#[cfg(feature = "datapack")]
pub fn match_item_affixes(
    pack: &DataPack,
    item: &serde_json::Value,
    lang: Lang,
) -> Result<BTreeMap<String, Vec<Option<AffixDetail>>>> {
    let english = lang == Lang::En;
    let slug = item.get("db_slug").and_then(|v| v.as_str()).unwrap_or("");
    let name = item.get("name").and_then(|v| v.as_str()).unwrap_or("");

    if slug == "Pale_Sovereigns_Demand"
        || matches!(name, "Pale Sovereign's Demand" | "苍白王谕" | "蒼白王諭")
    {
        let affinity_map = load_affinity_map(pack)?;
        let lines = item_lines(item, "explicits");
        let details: Vec<Option<AffixDetail>> = lines
            .into_iter()
            .map(|line| {
                let key = AFFINITY_PREFIX_RE
                    .replace(line.trim(), "")
                    .trim()
                    .to_lowercase();
                affinity_map.get(&key).map(|(en_name, effects)| AffixDetail {
                    tier: "A".to_string(),
                    name: Some(if english {
                        en_name.clone()
                    } else {
                        affinity_zh_name(en_name).unwrap_or(en_name).to_string()
                    }),
                    side: None,
                    pattern: Some(effects.clone()),
                    level: None,
                    rolls: Vec::new(),
                    group: None,
                    sources: Vec::new(),
                    inferred: None,
                    affinity: Some(true),
                })
            })
            .collect();
        let mut out = BTreeMap::new();
        out.insert("explicits".to_string(), details);
        return Ok(out);
    }

    let Some(category) = resolve_mod_category(pack, item)? else {
        return Ok(BTreeMap::new());
    };

    let socket_names: HashSet<String> = item
        .get("socketed_runes")
        .and_then(|v| v.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|x| x.as_str().map(|s| s.to_lowercase()))
                .collect()
        })
        .unwrap_or_default();
    let unique = item
        .get("rarity")
        .and_then(|v| v.as_str())
        .map(is_unique_rarity)
        .unwrap_or(false);
    let corrupted = item
        .get("corrupted")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let ilvl = item.get("ilvl").and_then(|v| v.as_i64()).unwrap_or(0);

    let crafting_meta = load_crafting_meta(pack)?;
    let mut out = BTreeMap::new();

    let groups: [(&str, Vec<&str>); 4] = [
        (
            "rune_mods",
            vec![
                "Rune",
                "UniqueRune",
                "SoulCore",
                "Idol",
                "AbyssalEye",
                "CongealedMist",
                "socketable",
                "bonded",
            ],
        ),
        ("desecrated", vec!["desecrated", "normal"]),
        ("explicits", vec!["normal", "essence", "perfect_essence"]),
        ("implicits", vec!["corrupted", "corruption_upgrade"]),
    ];

    for (field, allowed_vec) in groups {
        let lines = item_lines(item, field);
        if lines.is_empty()
            || (unique && field != "rune_mods")
            || (field == "implicits" && !corrupted)
        {
            continue;
        }
        let keys: Vec<String> = lines
            .iter()
            .map(|l| pattern(l).0)
            .filter(|k| !k.is_empty())
            .collect();
        let rows = load_templates_for_keys(pack, &category, &keys)?;

        let mut templates_by_key: HashMap<String, Vec<&TemplateRow>> = HashMap::new();
        for row in &rows {
            let text_parts: Vec<&str> = row.text.split(" / ").collect();
            let en_parts: Vec<&str> = row.text_en.split(" / ").collect();
            if let Some(p) = text_parts.get(row.part_index) {
                for variant in attribute_variants(p) {
                    let (k, _) = pattern(&variant);
                    if !k.is_empty() {
                        templates_by_key.entry(k).or_default().push(row);
                    }
                }
            }
            if en_parts.len() == text_parts.len() {
                if let Some(p) = en_parts.get(row.part_index) {
                    for variant in attribute_variants(p) {
                        let (k, _) = pattern(&variant);
                        if !k.is_empty() {
                            templates_by_key.entry(k).or_default().push(row);
                        }
                    }
                }
            }
        }

        let allowed_set: HashSet<&str> = allowed_vec.into_iter().collect();
        let matched = match_lines_pure(&lines, &templates_by_key, &allowed_set, ilvl);
        let mut field_results: Vec<Option<AffixDetail>> = vec![None; lines.len()];

        for (pos, mut options) in matched {
            let max_parts = options.iter().map(|(r, _, _)| r.parts_total).max().unwrap_or(1);
            options.retain(|(r, _, _)| r.parts_total == max_parts);
            options.sort_by_key(|(r, _, _)| r.source_key != "normal");
            let (best_row, best_rolls, best_group) = &options[0];
            let normal_tiers: HashSet<i64> = options
                .iter()
                .filter(|(r, _, _)| r.source_key == "normal")
                .map(|(r, _, _)| r.tier)
                .collect();
            let mut tier = if best_row.source_key == "normal" && normal_tiers.len() == 1 {
                format!("T{}", best_row.tier)
            } else {
                String::new()
            };
            if field == "rune_mods" {
                tier = "R".to_string();
            } else if field == "implicits" {
                tier = "V".to_string();
            } else if is_craft_source(&best_row.source_key) {
                tier = "C".to_string();
            } else if best_row.source_key == "desecrated" {
                tier = "D".to_string();
            }

            let mut choices: Vec<AffixSourceCandidate> = if field == "desecrated" {
                load_desecrated_bones(pack, best_row, english, ilvl)?
            } else {
                let mut seen: BTreeMap<String, AffixSourceCandidate> = BTreeMap::new();
                for (opt_row, _, _) in &options {
                    let sk = opt_row.source_key.as_str();
                    if is_craft_source(sk) || is_socket_source(sk) || sk == "bonded" {
                        let known = (is_socket_source(sk) || sk == "bonded")
                            && ((!opt_row.name_en.is_empty()
                                && socket_names.contains(&opt_row.name_en.to_lowercase()))
                                || (!opt_row.name.is_empty()
                                    && socket_names.contains(&opt_row.name.to_lowercase())));
                        let (asset_key, description) = crafting_meta
                            .get(&opt_row.name_en)
                            .cloned()
                            .unwrap_or_default();
                        let display_name = if english && !opt_row.name_en.is_empty() {
                            opt_row.name_en.clone()
                        } else {
                            opt_row.name.clone()
                        };
                        let effects_src = if english && !opt_row.text_en.is_empty() {
                            &opt_row.text_en
                        } else {
                            &opt_row.text
                        };
                        let cand = AffixSourceCandidate {
                            kind: opt_row.source_key.clone(),
                            name: display_name.clone(),
                            en: opt_row.name_en.clone(),
                            confirmed: Some(known),
                            asset_key,
                            effects: effects_src.split(" / ").map(str::to_string).collect(),
                            description,
                            level: opt_row.level,
                            category: Some(if english && !opt_row.category_en.is_empty() {
                                opt_row.category_en.clone()
                            } else {
                                opt_row.category.clone()
                            }),
                            candidate: true,
                        };
                        seen.insert(display_name, cand);
                    }
                }
                let mut list: Vec<AffixSourceCandidate> = seen.into_values().collect();
                if field == "rune_mods" && list.iter().any(|c| c.confirmed == Some(true)) {
                    list.retain(|c| c.confirmed == Some(true));
                }
                list
            };
            choices.truncate(6);

            let (label_name, label_side, label_pattern) = if english && !best_row.text_en.is_empty() {
                (
                    best_row.name_en.clone(),
                    best_row.affix_type_en.clone(),
                    best_row.text_en.clone(),
                )
            } else {
                (
                    best_row.name.clone(),
                    best_row.affix_type.clone(),
                    best_row.text.clone(),
                )
            };

            field_results[pos] = Some(AffixDetail {
                tier,
                name: Some(label_name),
                side: Some(label_side),
                pattern: Some(label_pattern),
                level: best_row.level,
                rolls: best_rolls.clone(),
                group: *best_group,
                sources: choices,
                inferred: Some(true),
                affinity: None,
            });
        }
        out.insert(field.to_string(), field_results);
    }
    Ok(out)
}

/// Resolve an equipment-granted skill line (e.g. `"Grants Skill: Level 18 Fireball"`).
/// Returns `Ok(None)` when the skill or exact level row does not exist in the DataPack.
#[cfg(feature = "datapack")]
pub fn resolve_granted_skill(
    pack: &DataPack,
    line: &str,
    lang: Lang,
) -> Result<Option<GrantedSkillDetail>> {
    let Some(caps) = GRANTED_SKILL_LINE_RE.captures(line) else {
        return Ok(None);
    };
    let (Some(lv_match), Some(name_match)) = (caps.get(1), caps.get(2)) else {
        return Ok(None);
    };
    let Ok(level) = lv_match.as_str().parse::<u32>() else {
        return Ok(None);
    };
    let mut query_name = name_match.as_str().trim();
    if query_name == "收割" {
        query_name = "Reap";
    }
    let query_low = query_name.to_lowercase();

    pack.with_conn(Some(lang), |conn| {
        let mut slug: Option<String> = None;
        {
            let mut stmt = conn.prepare_cached(
                "SELECT slug FROM slug_map \
                 WHERE kind = 'skill' AND alias_lower = ?1 \
                 ORDER BY CASE WHEN lang = ?2 THEN 0 ELSE 1 END \
                 LIMIT 1",
            )?;
            let mut rows = stmt.query([&query_low, &lang.as_str().to_string()])?;
            if let Some(row) = rows.next()? {
                slug = Some(row.get(0)?);
            }
        }
        if slug.is_none() {
            let mut stmt = conn.prepare_cached(
                "SELECT slug FROM skills_core \
                 WHERE lower(slug) = ?1 OR lower(coalesce(name,'')) = ?1 OR lower(coalesce(english_name,'')) = ?1 \
                 LIMIT 1",
            )?;
            let mut rows = stmt.query([&query_low])?;
            if let Some(row) = rows.next()? {
                slug = Some(row.get(0)?);
            }
        }
        let Some(skill_slug) = slug else {
            return Ok(None);
        };

        let mut stmt = conn.prepare_cached(
            "SELECT payload_json FROM lang.i18n_records WHERE entity_type = 'skill' AND entity_id = ?1 LIMIT 1",
        )?;
        let mut rows = stmt.query([&skill_slug])?;
        let Some(row) = rows.next()? else {
            return Ok(None);
        };
        let payload_json: String = row.get(0)?;
        let rec: serde_json::Value =
            serde_json::from_str(&payload_json).unwrap_or(serde_json::Value::Null);

        let target_lv = level.to_string();
        let le = rec.get("level_effect").and_then(|v| v.as_object());
        let chosen_row = le
            .and_then(|obj| obj.get("rows"))
            .and_then(|v| v.as_array())
            .and_then(|rows_arr| {
                rows_arr.iter().find(|r| {
                    r.as_array()
                        .and_then(|cols| cols.first())
                        .and_then(|c| c.as_str())
                        .map(|s| s.trim() == target_lv)
                        .unwrap_or(false)
                })
            });
        let Some(lv_row_val) = chosen_row else {
            return Ok(None);
        };
        let lv_headers: Vec<String> = le
            .and_then(|obj| obj.get("headers"))
            .and_then(|v| v.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|x| x.as_str().map(str::to_string))
                    .collect()
            })
            .unwrap_or_default();
        let lv_row: Vec<String> = lv_row_val
            .as_array()
            .map(|a| {
                a.iter()
                    .map(|x| x.as_str().map(str::to_string).unwrap_or_else(|| x.to_string()))
                    .collect()
            })
            .unwrap_or_default();

        let icon = rec
            .get("icon_file")
            .and_then(|v| v.as_str())
            .and_then(|p| p.rsplit('/').next())
            .map(|fname| format!("/skill-icons/{fname}"))
            .unwrap_or_else(|| {
                rec.get("icon_url")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string()
            });

        let name = if lang == Lang::En {
            rec.get("english_name")
                .or_else(|| rec.get("name"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string()
        } else {
            rec.get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string()
        };

        let hover = serde_json::json!({
            "en": rec.get("english_name").and_then(|v| v.as_str()).unwrap_or(""),
            "category": rec.get("category").or_else(|| rec.get("type_line")).and_then(|v| v.as_str()).unwrap_or(""),
            "color": rec.get("gem_color").and_then(|v| v.as_str()).unwrap_or(""),
            "tags": norm_tags(rec.get("tags")),
            "properties": rec.get("properties").cloned().unwrap_or_else(|| serde_json::json!([])),
            "requirements": rec.get("requirements").and_then(|v| v.as_str()).unwrap_or(""),
            "description": rec.get("description").and_then(|v| v.as_str()).unwrap_or(""),
            "explicit_mods": rec.get("explicit_mods").cloned().unwrap_or_else(|| serde_json::json!([])),
            "quality_mods": rec.get("quality_mods").cloned().unwrap_or_else(|| serde_json::json!([])),
            "lv_headers": lv_headers,
            "lv_row": lv_row,
        });

        Ok(Some(GrantedSkillDetail {
            name,
            level,
            icon,
            hover,
        }))
    })
}

/// Add response-only `panel`, `skill_details`, and `affix_details` to every item in a build record.
#[cfg(feature = "datapack")]
pub fn decorate_build_record(
    pack: &DataPack,
    record: &serde_json::Value,
    lang: Lang,
) -> Result<serde_json::Value> {
    let mut out = record.clone();
    let Some(snapshot) = out.get_mut("snapshot").and_then(|v| v.as_object_mut()) else {
        return Ok(out);
    };
    for key in ["items", "squire_items", "jewels"] {
        let Some(items) = snapshot.get_mut(key).and_then(|v| v.as_array_mut()) else {
            continue;
        };
        for item in items {
            if !item.is_object() {
                continue;
            }
            let panel_val = serde_json::to_value(equipment_panel(pack, item, lang)?)
                .unwrap_or(serde_json::Value::Null);
            let granted: Vec<String> = item
                .get("granted_skills")
                .and_then(|v| v.as_array())
                .map(|a| {
                    a.iter()
                        .filter_map(|x| x.as_str().map(str::to_string))
                        .collect()
                })
                .unwrap_or_default();
            let mut skill_details = Vec::with_capacity(granted.len());
            for g in &granted {
                let resolved = resolve_granted_skill(pack, g, lang)?;
                skill_details.push(serde_json::to_value(resolved).unwrap_or(serde_json::Value::Null));
            }
            let affix_val = match match_item_affixes(pack, item, lang) {
                Ok(m) => serde_json::to_value(m).unwrap_or_else(|_| serde_json::json!({})),
                Err(_) => serde_json::json!({}),
            };
            let obj = item.as_object_mut().expect("object");
            obj.insert("panel".to_string(), panel_val);
            obj.insert("skill_details".to_string(), serde_json::Value::Array(skill_details));
            obj.insert("affix_details".to_string(), affix_val);
        }
    }
    Ok(out)
}

#[cfg(all(test, feature = "datapack"))]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn pack_dir() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../dist/packs/1.0.1")
    }

    fn golden_path() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../tools/parity/goldens/affixes_panel.json")
    }

    #[test]
    fn pattern_normalization_and_variants() {
        let (k, vals) = pattern("Bonded: +(50—100) to maximum Life");
        assert_eq!(k, "+#tomaximumlife");
        assert_eq!(vals, vec![(50.0, 100.0)]);

        let vars = attribute_variants("+(10—20) Strength, Dexterity or Intelligence");
        assert_eq!(vars.len(), 3);
        assert!(vars[0].contains("Strength"));
        assert!(vars[2].contains("Intelligence"));
    }

    #[test]
    fn parity_granted_skill_and_decorate_goldens() {
        let pack = DataPack::open(pack_dir()).expect("open datapack");
        let raw = std::fs::read_to_string(golden_path()).expect("read affixes_panel.json");
        let golden: serde_json::Value = serde_json::from_str(&raw).expect("parse golden");

        assert!(resolve_granted_skill(&pack, "Grants Skill: Level 8 Thunderous Leap", Lang::Zh)
            .unwrap()
            .is_none());
        assert!(resolve_granted_skill(&pack, "Grants Skill: Level 8 Thunderous Leap", Lang::En)
            .unwrap()
            .is_none());

        let fb_zh = serde_json::to_value(
            resolve_granted_skill(&pack, "Grants Skill: Level 18 Fireball", Lang::Zh).unwrap(),
        )
        .unwrap();
        assert_eq!(fb_zh, golden["granted_skill"]["fireball_18_zh"]);

        let fb_en = serde_json::to_value(
            resolve_granted_skill(&pack, "Grants Skill: Level 18 Fireball", Lang::En).unwrap(),
        )
        .unwrap();
        assert_eq!(fb_en, golden["granted_skill"]["fireball_18_en"]);

        let sample_record = serde_json::json!({
            "id": "fixture-affix-1",
            "source": "pob",
            "snapshot": {
                "items": [{
                    "slot": "Boots",
                    "name": "Thunderstep",
                    "base": "Studded Boots",
                    "rarity": "UNIQUE",
                    "ilvl": 82,
                    "quality": 20,
                    "implicit_mods": ["+20% Movement Speed"],
                    "explicit_mods": ["Grants Skill: Level 8 Thunderous Leap", "+30% to Lightning Resistance"],
                    "raw": "Rarity: UNIQUE\nThunderstep\nStudded Boots\nItem Level: 82\nQuality: +20%\nImplicits: 1\n+20% Movement Speed\nGrants Skill: Level 8 Thunderous Leap\n+30% to Lightning Resistance\n",
                }],
                "jewels": [{
                    "name": "Pale Sovereign's Demand",
                    "base": "Ruby",
                    "rarity": "UNIQUE",
                    "explicit_mods": ["Allocates Beef", "Small Passive Skills grant +10% Fire Damage"],
                }],
            }
        });

        for (lang, key) in [(Lang::Zh, "zh"), (Lang::En, "en")] {
            let dec = decorate_build_record(&pack, &sample_record, lang).unwrap();
            assert_eq!(dec, golden["decorate"][key], "decorate mismatch for {key}");
        }
    }

    #[test]
    fn pale_sovereign_affinity_expansion() {
        let pack = DataPack::open(pack_dir()).expect("open datapack");
        let jewel_no_mods = serde_json::json!({
            "name": "Pale Sovereign's Demand",
            "base": "Ruby",
            "rarity": "UNIQUE",
            "explicit_mods": ["Allocates Beef", "Small Passive Skills grant +10% Fire Damage"],
        });
        assert!(expand_pale_sovereign_affinities(&pack, &jewel_no_mods, Lang::Zh)
            .unwrap()
            .is_empty());

        let jewel_with_affinity = serde_json::json!({
            "db_slug": "Pale_Sovereigns_Demand",
            "name": "Pale Sovereign's Demand",
            "mods": ["Grants Lesser Molten Affinity"],
        });
        let zh = expand_pale_sovereign_affinities(&pack, &jewel_with_affinity, Lang::Zh).unwrap();
        assert_eq!(zh.len(), 1);
        assert!(zh[0].contains("低阶熔火亲和"));
        let en = expand_pale_sovereign_affinities(&pack, &jewel_with_affinity, Lang::En).unwrap();
        assert_eq!(en.len(), 1);
        assert!(en[0].contains("Lesser Molten Affinity"));
    }

    #[test]
    fn match_item_affixes_ring_normal_tier_and_roll() {
        let pack = DataPack::open(pack_dir()).expect("open datapack");
        let ring = serde_json::json!({
            "slot": "Ring",
            "rarity": "Rare",
            "base_type": "Iron Ring",
            "ilvl": 82,
            "explicits": ["+(120—139) to maximum Life"],
        });
        // Also test concrete rolled value inside T1/highest tier range
        let ring_rolled = serde_json::json!({
            "slot": "Ring",
            "rarity": "Rare",
            "base_type": "Iron Ring",
            "ilvl": 82,
            "explicits": ["+130 to maximum Life"],
        });
        let _ = match_item_affixes(&pack, &ring, Lang::En).unwrap();
        let res = match_item_affixes(&pack, &ring_rolled, Lang::En).unwrap();
        let expl = res.get("explicits").expect("explicits present");
        let d = expl[0].as_ref().expect("matched life affix");
        assert!(d.tier.starts_with('T'), "expected tier badge, got {}", d.tier);
        assert_eq!(d.rolls.len(), 1);
        assert_eq!(d.rolls[0].value, 130.0);
    }

    #[test]
    fn locale_template_lookup_and_translation() {
        let pack = DataPack::open(pack_dir()).expect("open datapack");
        let tr = translate_mod_en_to_zh(&pack, Lang::Zh, "# Charm Slots").unwrap();
        assert!(!tr.is_empty());
        let tr_num = translate_mod_en_to_zh(&pack, Lang::Zh, "2 Charm Slots").unwrap();
        assert!(tr_num.contains('2'), "translated={tr_num}");
    }
}
