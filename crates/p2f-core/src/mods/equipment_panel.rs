//! Local equipment panel builder (mirrors upstream `equipment_panel.py`).
//! Imported totals always win over base/estimated values.

use std::collections::{BTreeMap, HashMap};
use std::sync::LazyLock;

use regex::Regex;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[cfg(feature = "datapack")]
use crate::datapack::DataPack;
use crate::model::Lang;
#[cfg(feature = "datapack")]
use crate::Result;

/// Canonical ordered `(en_label, zh_label)` pairs matching `equipment_panel.py::LABELS`.
pub const LABELS: &[(&str, &str)] = &[
    ("Quality", "品质"),
    ("Armour", "护甲"),
    ("Evasion", "闪避值"),
    ("Energy Shield", "能量护盾"),
    ("Ward", "结界"),
    ("Block Chance", "格挡几率"),
    ("Physical Damage", "物理伤害"),
    ("Elemental Damage", "元素伤害"),
    ("Fire Damage", "火焰伤害"),
    ("Cold Damage", "冰霜伤害"),
    ("Lightning Damage", "闪电伤害"),
    ("Chaos Damage", "混沌伤害"),
    ("Critical Hit Chance", "暴击率"),
    ("Attacks per Second", "每秒攻击次数"),
    ("Weapon Range", "武器范围"),
    ("Spirit", "精魂"),
    ("Level", "等级"),
    ("Str", "力量"),
    ("Dex", "敏捷"),
    ("Int", "智慧"),
];

const REQ_FIELDS: &[&str] = &["Level", "Str", "Dex", "Int"];

static LABEL_KEYS: LazyLock<HashMap<String, &'static str>> = LazyLock::new(|| {
    let mut map = HashMap::new();
    for (en, zh) in LABELS {
        map.insert(en.to_lowercase(), *en);
        map.insert(zh.to_lowercase(), *en);
    }
    for (alias, canon) in [
        ("levelreq", "Level"),
        ("evasion rating", "Evasion"),
        ("critical strike chance", "Critical Hit Chance"),
        ("strengthreq", "Str"),
        ("dexterityreq", "Dex"),
        ("intelligencereq", "Int"),
        ("intelligence", "Int"),
        ("dexterity", "Dex"),
        ("strength", "Str"),
        ("闪避", "Evasion"),
        ("能量護盾", "Energy Shield"),
        ("暴击几率", "Critical Hit Chance"),
        ("等級", "Level"),
        ("品質", "Quality"),
        ("護甲", "Armour"),
        ("es", "Energy Shield"),
    ] {
        map.insert(alias.to_lowercase(), canon);
    }
    map
});

static AUGMENTED_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)\s*\((?:augmented|已增强|已增幅)\)$").expect("regex"));
static QUALITY_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[+-]?\d{1,3}%?$").expect("regex"));
static STAT_VAL_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[\d+%., —–\-]+$").expect("regex"));
static REQ_PART_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^\s*(?:([\w]+)\s*:?\s*(\d+)|(\d+)\s*([^\d\s]+))\s*$").expect("regex")
});
static BONDED_PREFIX_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^(?:Bonded|羁绊|绑定)[:：]").expect("regex"));

/// Single displayed stat or requirement entry in an equipment panel.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
pub struct PanelStat {
    pub label: String,
    pub origin: String,
    #[ts(type = "string | number")]
    pub value: serde_json::Value,
}

/// Local equipment panel projection matching `equipment_panel.py::panel`.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize, TS)]
pub struct EquipmentPanel {
    pub category: String,
    pub requirements: Vec<PanelStat>,
    pub stats: Vec<PanelStat>,
}

/// Base/unique metadata needed to build an `EquipmentPanel` without SQLite.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct BasePanelInfo {
    pub slug: String,
    pub name: String,
    pub name_en: String,
    pub category: String,
    pub unique: bool,
    pub properties: Vec<String>,
    pub level: Option<i64>,
    pub str_req: Option<i64>,
    pub dex_req: Option<i64>,
    pub int_req: Option<i64>,
}

fn label_zh(key: &str) -> &'static str {
    LABELS
        .iter()
        .find(|(en, _)| *en == key)
        .map(|(_, zh)| *zh)
        .unwrap_or("")
}

fn is_req(field: &str) -> bool {
    REQ_FIELDS.contains(&field)
}

fn add_stat(dst: &mut BTreeMap<String, serde_json::Value>, key: &str, raw_value: &str) {
    let Some(&field) = LABEL_KEYS.get(&key.trim().to_lowercase()) else {
        return;
    };
    let value = AUGMENTED_RE.replace(raw_value.trim(), "").trim().to_string();
    if is_req(field) {
        if !value.is_empty() && value.chars().all(|c| c.is_ascii_digit()) {
            if let Ok(n) = value.parse::<i64>() {
                if n > 0 && n <= 9999 {
                    dst.insert(field.to_string(), serde_json::json!(n));
                }
            }
        }
    } else if field == "Quality" {
        if QUALITY_RE.is_match(&value) {
            if let Ok(n) = value.trim_end_matches('%').parse::<i64>() {
                dst.insert(field.to_string(), serde_json::json!(n));
            }
        }
    } else if STAT_VAL_RE.is_match(&value) && value.chars().count() <= 65 {
        dst.insert(field.to_string(), serde_json::Value::String(value));
    }
}

/// Parse imported PoB property lines, preserving exact displayed strings.
pub fn pob_stats(lines: &[String]) -> BTreeMap<String, serde_json::Value> {
    let mut result = BTreeMap::new();
    for line in lines {
        let normalized = line.replace('：', ":");
        let Some((key, value)) = normalized.split_once(':') else {
            continue;
        };
        let key_trimmed = key.trim();
        if key_trimmed == "Implicits" {
            break;
        }
        if matches!(key_trimmed, "Requires" | "Requirements" | "需求") {
            for part in value.split([',', '，']) {
                if let Some(caps) = REQ_PART_RE.captures(part) {
                    let k = caps
                        .get(1)
                        .or_else(|| caps.get(4))
                        .map(|m| m.as_str())
                        .unwrap_or("");
                    let v = caps
                        .get(2)
                        .or_else(|| caps.get(3))
                        .map(|m| m.as_str())
                        .unwrap_or("");
                    add_stat(&mut result, k, v);
                }
            }
        } else {
            add_stat(&mut result, key_trimmed, value);
        }
    }
    result
}

/// Parse WeGame `properties` / `requirements`; never infer a missing defence total.
pub fn wegame_stats(eq: &serde_json::Value) -> BTreeMap<String, serde_json::Value> {
    let mut result = BTreeMap::new();
    for section in ["properties", "requirements"] {
        let Some(rows) = eq.get(section).and_then(|v| v.as_array()) else {
            continue;
        };
        for row in rows {
            let Some(obj) = row.as_object() else {
                continue;
            };
            let values: Vec<String> = obj
                .get("values")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v.as_array().and_then(|inner| inner.first()))
                        .map(|v| match v {
                            serde_json::Value::String(s) => s.clone(),
                            other => other.to_string(),
                        })
                        .collect()
                })
                .unwrap_or_default();
            if !values.is_empty() {
                let name = obj.get("name").and_then(|v| v.as_str()).unwrap_or("");
                add_stat(&mut result, name, &values.join(", "));
            }
        }
    }
    result
}

/// Estimate only simple local Armour/Evasion/Energy Shield; return `None` rather than false precision.
pub fn estimate_local_defence(
    field: &str,
    base: i64,
    item: &serde_json::Value,
    quality: i64,
) -> Option<i64> {
    let slot = item.get("slot").and_then(|v| v.as_str()).unwrap_or("");
    if !matches!(
        slot,
        "Helm" | "BodyArmour" | "Gloves" | "Boots" | "Offhand" | "Offhand2"
    ) {
        return None;
    }
    let zh = label_zh(field);
    if zh.is_empty() {
        return None;
    }
    let en = if field == "Evasion" {
        "Evasion Rating"
    } else {
        field
    };
    let flat_re = Regex::new(&format!(
        r"(?i)^\+(\d+)\s*(?:{}(?:上限)?|最大{}|to (?:maximum )?{})$",
        regex::escape(zh),
        regex::escape(zh),
        regex::escape(en)
    ))
    .ok()?;
    let inc_re = Regex::new(&format!(
        r"(?i)^(?:(?:该装备的)?{}提高\s*(\d+)%|(\d+)% increased {})$",
        regex::escape(zh),
        regex::escape(en)
    ))
    .ok()?;

    let field_low = field.to_lowercase();
    let mut flat: i64 = 0;
    let mut increased: i64 = 0;
    for group in ["implicits", "explicits", "enchants", "desecrated", "rune_mods"] {
        let Some(lines) = item.get(group).and_then(|v| v.as_array()) else {
            continue;
        };
        for line_val in lines {
            let Some(line) = line_val.as_str() else {
                continue;
            };
            if BONDED_PREFIX_RE.is_match(line) {
                continue;
            }
            if !line.contains(zh) && !line.to_lowercase().contains(&field_low) {
                continue;
            }
            if let Some(caps) = flat_re.captures(line) {
                flat += caps[1].parse::<i64>().ok()?;
                continue;
            }
            if let Some(caps) = inc_re.captures(line) {
                let n = caps
                    .get(1)
                    .or_else(|| caps.get(2))
                    .map(|m| m.as_str())
                    .unwrap_or("0");
                increased += n.parse::<i64>().ok()?;
                continue;
            }
            return None;
        }
    }
    Some(((base + flat) * (100 + increased) * (100 + quality) + 5000) / 10000)
}

pub(crate) fn is_unique_rarity(rarity: &str) -> bool {
    matches!(
        rarity.trim().to_lowercase().as_str(),
        "unique" | "暗金" | "传奇" | "傳奇"
    )
}

fn slot_to_en_category(slot: &str) -> String {
    match slot {
        "Helm" => "Helmet",
        "Gloves" => "Gloves",
        "BodyArmour" => "Body Armour",
        "Boots" => "Boots",
        "Amulet" => "Amulet",
        "Ring" | "Ring2" | "Ring3" => "Ring",
        "Belt" => "Belt",
        "Weapon" => "Main hand",
        "Weapon2" => "Main hand II",
        "Offhand" => "Off hand",
        "Offhand2" => "Off hand II",
        other => other,
    }
    .to_string()
}

/// Build an `EquipmentPanel` purely from an item JSON object and resolved base metadata.
pub fn build_panel_from_base(
    item: &serde_json::Value,
    base: Option<&BasePanelInfo>,
    lang: Lang,
) -> EquipmentPanel {
    let english = lang == Lang::En;
    let unique = item
        .get("rarity")
        .and_then(|v| v.as_str())
        .map(is_unique_rarity)
        .unwrap_or(false);
    let raw = item.get("panel_values").and_then(|v| v.as_object());

    let mut props = BTreeMap::new();
    if let Some(b) = base {
        for entry in &b.properties {
            if let Some((name, value)) = entry.split_once(':') {
                add_stat(&mut props, name, value);
            }
        }
    }

    let mut stats = Vec::new();
    for (en_key, zh_label) in LABELS {
        if is_req(en_key) {
            continue;
        }
        let mut value = raw
            .and_then(|m| m.get(*en_key))
            .filter(|v| !v.is_null())
            .cloned();
        let mut origin = "item";
        if *en_key == "Quality" {
            if let Some(q) = value.as_ref().and_then(|v| v.as_i64()) {
                value = Some(serde_json::Value::String(format!("{q:+}") + "%"));
            }
        }
        if value.is_none() {
            if let Some(prop_val) = props.get(*en_key) {
                value = Some(prop_val.clone());
                origin = "base";
                if matches!(*en_key, "Armour" | "Evasion" | "Energy Shield") && !unique {
                    if let (Some(q), Some(base_str)) = (
                        raw.and_then(|m| m.get("Quality")).and_then(|v| v.as_i64()),
                        prop_val.as_str(),
                    ) {
                        if base_str.chars().all(|c| c.is_ascii_digit()) {
                            if let Ok(base_num) = base_str.parse::<i64>() {
                                if let Some(total) =
                                    estimate_local_defence(en_key, base_num, item, q)
                                {
                                    value = Some(serde_json::json!(total));
                                    origin = "estimate";
                                }
                            }
                        }
                    }
                }
            }
        }
        if let Some(v) = value {
            stats.push(PanelStat {
                label: if english {
                    (*en_key).to_string()
                } else {
                    (*zh_label).to_string()
                },
                origin: origin.to_string(),
                value: v,
            });
        }
    }

    let mut requirements = Vec::new();
    for (en_key, zh_label) in LABELS {
        if !is_req(en_key) {
            continue;
        }
        let raw_val = raw
            .and_then(|m| m.get(*en_key))
            .filter(|v| !v.is_null() && v.as_i64() != Some(0));
        // Mirror upstream `equipment_panel.py`: base requirements use Level/Str/Dex/Int keys only
        // (left empty when catalog rows omit those keys, matching affixes_panel.json golden).
        let base_val = base.and_then(|b| match *en_key {
            "Level" => b.level,
            "Str" => b.str_req,
            "Dex" => b.dex_req,
            "Int" => b.int_req,
            _ => None,
        });
        let final_val = raw_val
            .cloned()
            .or_else(|| base_val.filter(|&v| v > 0).map(|v| serde_json::json!(v)));
        if let Some(v) = final_val {
            let origin = if raw.and_then(|m| m.get(*en_key)).is_some() {
                "item"
            } else {
                "base"
            };
            requirements.push(PanelStat {
                label: if english {
                    (*en_key).to_string()
                } else {
                    (*zh_label).to_string()
                },
                origin: origin.to_string(),
                value: v,
            });
        }
    }

    let category = if english {
        slot_to_en_category(item.get("slot").and_then(|v| v.as_str()).unwrap_or(""))
    } else {
        base.map(|b| b.category.clone()).unwrap_or_default()
    };

    EquipmentPanel {
        category,
        requirements,
        stats,
    }
}

#[cfg(feature = "datapack")]
fn lookup_base_info(
    pack: &DataPack,
    unique: bool,
    keys: &[&str],
) -> Result<Option<BasePanelInfo>> {
    let lower_keys: Vec<String> = keys
        .iter()
        .map(|k| k.trim().to_lowercase())
        .filter(|k| !k.is_empty())
        .collect();
    if lower_keys.is_empty() {
        return Ok(None);
    }

    pack.with_conn(None, |conn| {
        if unique {
            for k in &lower_keys {
                let mut stmt = conn.prepare_cached(
                    "SELECT slug, name, english_name, base_type, item_class, payload_json \
                     FROM uniques_core \
                     WHERE lower(slug) = ?1 OR lower(coalesce(name,'')) = ?1 OR lower(coalesce(english_name,'')) = ?1 \
                     LIMIT 1",
                )?;
                let mut rows = stmt.query([k])?;
                if let Some(row) = rows.next()? {
                    let slug: String = row.get(0)?;
                    let name: String = row.get::<_, Option<String>>(1)?.unwrap_or_default();
                    let name_en: String = row.get::<_, Option<String>>(2)?.unwrap_or_default();
                    let base_type: String = row.get::<_, Option<String>>(3)?.unwrap_or_default();
                    let item_class: String = row.get::<_, Option<String>>(4)?.unwrap_or_default();
                    // Join matching base_core for properties/category.
                    let base_match = query_base_core(conn, &[base_type.to_lowercase()])?;
                    let (category, properties) = if let Some(bm) = base_match {
                        (bm.category, bm.properties)
                    } else {
                        (item_class, Vec::new())
                    };
                    return Ok(Some(BasePanelInfo {
                        slug,
                        name,
                        name_en,
                        category,
                        unique: true,
                        properties,
                        level: None,
                        str_req: None,
                        dex_req: None,
                        int_req: None,
                    }));
                }
            }
            return Ok(None);
        }
        query_base_core(conn, &lower_keys)
    })
}

#[cfg(feature = "datapack")]
fn query_base_core(
    conn: &rusqlite::Connection,
    lower_keys: &[String],
) -> Result<Option<BasePanelInfo>> {
    for k in lower_keys {
        let mut stmt = conn.prepare_cached(
            "SELECT slug, name, name_en, category, payload_json \
             FROM bases_core \
             WHERE lower(slug) = ?1 OR lower(coalesce(name,'')) = ?1 OR lower(coalesce(name_en,'')) = ?1 \
             LIMIT 1",
        )?;
        let mut rows = stmt.query([k])?;
        if let Some(row) = rows.next()? {
            let slug: String = row.get(0)?;
            let name: String = row.get::<_, Option<String>>(1)?.unwrap_or_default();
            let name_en: String = row.get::<_, Option<String>>(2)?.unwrap_or_default();
            let category: String = row.get::<_, Option<String>>(3)?.unwrap_or_default();
            let payload_json: String = row.get(4)?;
            let payload: serde_json::Value =
                serde_json::from_str(&payload_json).unwrap_or(serde_json::Value::Null);
            let properties: Vec<String> = payload
                .get("properties")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v.as_str().map(str::to_string))
                        .collect()
                })
                .unwrap_or_default();
            return Ok(Some(BasePanelInfo {
                slug,
                name,
                name_en,
                category,
                unique: false,
                properties,
                level: None,
                str_req: None,
                dex_req: None,
                int_req: None,
            }));
        }
    }
    Ok(None)
}

/// Build the local equipment panel for an item using a compiled read-only `DataPack`.
#[cfg(feature = "datapack")]
pub fn equipment_panel(
    pack: &DataPack,
    item: &serde_json::Value,
    lang: Lang,
) -> Result<EquipmentPanel> {
    let unique = item
        .get("rarity")
        .and_then(|v| v.as_str())
        .map(is_unique_rarity)
        .unwrap_or(false);

    let keys: Vec<&str> = ["db_slug", "name", "base_type_en", "base_type", "base"]
        .into_iter()
        .filter_map(|k| item.get(k).and_then(|v| v.as_str()))
        .filter(|s| !s.is_empty())
        .collect();

    let mut base = lookup_base_info(pack, unique, &keys)?;
    if unique && base.is_none() {
        let fallback_keys: Vec<&str> = ["base_type_en", "base_type", "base"]
            .into_iter()
            .filter_map(|k| item.get(k).and_then(|v| v.as_str()))
            .filter(|s| !s.is_empty())
            .collect();
        base = lookup_base_info(pack, false, &fallback_keys)?;
    }

    Ok(build_panel_from_base(item, base.as_ref(), lang))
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
    fn parity_equipment_panel_golden() {
        let pack = DataPack::open(pack_dir()).expect("open datapack");
        let raw = std::fs::read_to_string(golden_path()).expect("read affixes_panel.json");
        let golden: serde_json::Value = serde_json::from_str(&raw).expect("parse golden");

        let item = serde_json::json!({
            "slot": "Boots",
            "name": "Thunderstep",
            "base": "Studded Boots",
            "rarity": "UNIQUE",
            "ilvl": 82,
            "quality": 20,
            "implicit_mods": ["+20% Movement Speed"],
            "explicit_mods": ["Grants Skill: Level 8 Thunderous Leap", "+30% to Lightning Resistance"],
        });

        for (lang, key) in [(Lang::Zh, "zh"), (Lang::En, "en")] {
            let actual = serde_json::to_value(equipment_panel(&pack, &item, lang).unwrap()).unwrap();
            assert_eq!(actual, golden["equipment_panel"][key], "panel mismatch for {key}");
        }
    }

    #[test]
    fn pob_and_wegame_stats_and_estimate() {
        let lines = vec![
            "Quality: +20%".to_string(),
            "Armour: 420 (augmented)".to_string(),
            "Requires: Level 65, 112 Str".to_string(),
            "Implicits: 1".to_string(),
            "Evasion: 999".to_string(),
        ];
        let parsed = pob_stats(&lines);
        assert_eq!(parsed["Quality"], serde_json::json!(20));
        assert_eq!(parsed["Armour"], serde_json::json!("420"));
        assert_eq!(parsed["Level"], serde_json::json!(65));
        assert_eq!(parsed["Str"], serde_json::json!(112));
        assert!(!parsed.contains_key("Evasion"));

        let item = serde_json::json!({
            "slot": "Boots",
            "explicits": ["+50 to Evasion Rating", "100% increased Evasion Rating"]
        });
        // ((100 + 50) * (100 + 100) * (100 + 20) + 5000) / 10000 = (150 * 200 * 120 + 5000) / 10000 = 360
        assert_eq!(estimate_local_defence("Evasion", 100, &item, 20), Some(360));
    }
}
