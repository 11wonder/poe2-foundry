//! Build normalization, deterministic diagnosis precheck, passive stat aggregation,
//! and Squire (`侍从`) helpers (mirrors upstream `build_diagnosis.py`).

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::LazyLock;

use regex::Regex;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[cfg(feature = "datapack")]
use crate::datapack::DataPack;
use crate::model::{BuildSnapshot, CheckResult, CheckSeverity, Lang};
#[cfg(feature = "datapack")]
use crate::mods::affix_match::translate_mod_en_to_zh;
#[cfg(feature = "datapack")]
use crate::Result;

/// Canonical equipment slot sort order matching upstream `build_diagnosis.py::SLOT_ORDER`.
pub const SLOT_ORDER: &[&str] = &[
    "Weapon",
    "Offhand",
    "Weapon2",
    "Offhand2",
    "Weapon3",
    "Offhand3",
    "Helm",
    "BodyArmour",
    "Gloves",
    "Boots",
    "Amulet",
    "Ring",
    "Ring2",
    "Ring3",
    "Belt",
    "Flask",
];

/// Localized slot label helper.
pub fn slot_label(slot: &str, lang: Lang) -> &str {
    if lang == Lang::En {
        match slot {
            "Weapon" => "Main Hand",
            "Offhand" => "Off Hand",
            "Weapon2" => "Main Hand II",
            "Offhand2" => "Off Hand II",
            "Weapon3" => "Main Hand III",
            "Offhand3" => "Off Hand III",
            "Helm" => "Helmet",
            "BodyArmour" => "Body Armour",
            "Gloves" => "Gloves",
            "Boots" => "Boots",
            "Amulet" => "Amulet",
            "Ring" => "Ring 1",
            "Ring2" => "Ring 2",
            "Ring3" => "Ring 3",
            "Belt" => "Belt",
            "Flask" => "Flask / Charm",
            other => other,
        }
    } else {
        match slot {
            "Weapon" => "主手",
            "Offhand" => "副手",
            "Weapon2" => "主手 II",
            "Offhand2" => "副手 II",
            "Weapon3" => "主手 III",
            "Offhand3" => "副手 III",
            "Helm" => "头盔",
            "BodyArmour" => "胸甲",
            "Gloves" => "手套",
            "Boots" => "鞋子",
            "Amulet" => "项链",
            "Ring" => "戒指 1",
            "Ring2" => "戒指 2",
            "Ring3" => "戒指 3",
            "Belt" => "腰带",
            "Flask" => "药剂/咒符",
            other => other,
        }
    }
}

/// Ascendancy display aliases `(en_lower, zh, en)` matching upstream `ASCENDANCY_ALIASES`.
pub const ASCENDANCY_ALIASES: &[(&str, &str, &str)] = &[
    ("titan", "泰坦", "Titan"),
    ("warbringer", "战争使者", "Warbringer"),
    ("smith of kitava", "奇塔弗铁匠", "Smith of Kitava"),
    ("chronomancer", "时空术士", "Chronomancer"),
    ("stormweaver", "风暴编织者", "Stormweaver"),
    ("infernalist", "狱火师", "Infernalist"),
    ("blood mage", "血法师", "Blood Mage"),
    ("lich", "巫妖", "Lich"),
    ("abyssal lich", "深渊巫妖", "Abyssal Lich"),
    ("deadeye", "锐眼", "Deadeye"),
    ("pathfinder", "追猎者", "Pathfinder"),
    ("invoker", "祈求者", "Invoker"),
    ("acolyte of chayula", "夏乌拉侍僧", "Acolyte of Chayula"),
    ("witchhunter", "猎巫人", "Witchhunter"),
    ("gemling legionnaire", "古灵使徒", "Gemling Legionnaire"),
    ("tactician", "战术家", "Tactician"),
    ("amazon", "亚马逊", "Amazon"),
    ("ritualist", "仪式行者", "Ritualist"),
    ("oracle", "先知", "Oracle"),
    ("shaman", "萨满", "Shaman"),
    ("master at arms", "武器大师", "Master at Arms"),
    ("infiltrator", "渗透者", "Infiltrator"),
    ("knight", "断罪骁骑", "Knight"),
    ("assassin", "刺客", "Assassin"),
    ("spirit walker", "魂灵行者", "Spirit Walker"),
    ("martial artist", "武圣", "Martial Artist"),
    ("disciple of varashta", "瓦拉什塔门徒", "Disciple of Varashta"),
];

/// Skill names identifying a Knight's Squire (`侍从`) companion.
pub const SQUIRE_SKILLS: &[&str] = &[
    "召唤侍从",
    "召喚侍從",
    "Summon Squire",
    "SquireCompanionPlayer",
];

static NUM_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"-?\d+(?:\.\d+)?").expect("valid num regex"));
static ANOINT_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?:配置|Allocates)\s+([^\n，,]+)").expect("valid anoint regex"));
#[cfg(feature = "datapack")]
static CJK_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[\u4e00-\u9fff]").expect("valid cjk regex"));

/// Lightweight passive node projection used by pure diagnosis & formatting functions.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
pub struct PassiveNodeLite {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub node_type: String,
    #[serde(default)]
    pub ascendancy: String,
    #[serde(default)]
    pub stats: Vec<String>,
    #[serde(default)]
    pub is_notable: bool,
    #[serde(default)]
    pub is_keystone: bool,
    #[serde(default)]
    pub is_jewel_socket: bool,
    #[serde(default)]
    pub x: Option<f64>,
    #[serde(default)]
    pub y: Option<f64>,
    #[serde(default)]
    pub is_blighted: bool,
    #[serde(default)]
    pub is_dnt: bool,
    #[serde(default)]
    pub neighbors: Vec<String>,
}

pub(crate) fn safe_i64(val: Option<&serde_json::Value>) -> i64 {
    let Some(v) = val else {
        return 0;
    };
    match v {
        serde_json::Value::Number(n) => n
            .as_i64()
            .or_else(|| n.as_f64().map(|f| f as i64))
            .unwrap_or(0),
        serde_json::Value::String(s) => s
            .replace(',', "")
            .trim()
            .parse::<f64>()
            .map(|f| f as i64)
            .unwrap_or(0),
        _ => 0,
    }
}

pub(crate) fn stats_unavailable(snapshot: &serde_json::Value) -> bool {
    if snapshot
        .get("stats_stale")
        .and_then(|v| v.as_bool())
        .unwrap_or(false)
        || snapshot
            .get("stats_missing")
            .and_then(|v| v.as_bool())
            .unwrap_or(false)
    {
        return true;
    }
    snapshot
        .get("unavailable_fields")
        .and_then(|v| v.as_array())
        .map(|arr| arr.iter().any(|x| x.as_str() == Some("stats")))
        .unwrap_or(false)
}

/// Return `true` when the build snapshot belongs to a Knight / carries a Squire skill.
pub fn has_squire(snapshot: &serde_json::Value) -> bool {
    if let Some(ch) = snapshot.get("character").and_then(|v| v.as_object()) {
        for key in ["ascendancy_raw", "ascendancy", "ascendancy_en"] {
            if let Some(val) = ch.get(key).and_then(|v| v.as_str()) {
                let low = val.to_lowercase();
                if matches!(low.as_str(), "knight" | "骑士" | "断罪骁骑") {
                    return true;
                }
            }
        }
    }
    if let Some(skills) = snapshot.get("skills").and_then(|v| v.as_array()) {
        for sk in skills {
            if let Some(name) = sk.get("name").and_then(|v| v.as_str()) {
                if SQUIRE_SKILLS.contains(&name) {
                    return true;
                }
            }
        }
    }
    false
}

/// Look up `(zh, en)` ascendancy names from `ASCENDANCY_ALIASES`.
pub fn lookup_ascendancy_alias(raw: &str) -> Option<(&'static str, &'static str)> {
    let low = raw.trim().to_lowercase();
    ASCENDANCY_ALIASES
        .iter()
        .find(|(k, _, _)| *k == low)
        .map(|(_, zh, en)| (*zh, *en))
}

#[cfg(feature = "datapack")]
fn is_unique_rarity(rarity: &str) -> bool {
    rarity.to_lowercase().contains("unique")
}

/// Pure build normalization (without SQLite): resolves ascendancy aliases, localizes
/// auto-generated character names, and detects amulet anoints.
pub fn normalize_build_value(snapshot: &serde_json::Value, lang: Lang) -> serde_json::Value {
    let mut out = snapshot.clone();
    let is_en = lang == Lang::En;

    if let Some(ch) = out.get_mut("character").and_then(|v| v.as_object_mut()) {
        let asc_raw = ch
            .get("ascendancy_raw")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        if let Some((zh, en)) = lookup_ascendancy_alias(&asc_raw) {
            ch.insert(
                "ascendancy".to_string(),
                serde_json::Value::String(if is_en { en } else { zh }.to_string()),
            );
            ch.insert("ascendancy_en".to_string(), serde_json::json!(en));
            ch.insert("ascendancy_zh".to_string(), serde_json::json!(zh));
            if !is_en {
                if let Some(name) = ch.get("name").and_then(|v| v.as_str()) {
                    if name.starts_with(en) {
                        ch.insert(
                            "name".to_string(),
                            serde_json::Value::String(name.replacen(en, zh, 1)),
                        );
                    }
                }
            }
        } else {
            ch.insert("ascendancy".to_string(), serde_json::json!(asc_raw));
            ch.insert("ascendancy_en".to_string(), serde_json::json!(asc_raw));
            ch.insert("ascendancy_zh".to_string(), serde_json::json!(asc_raw));
        }
    }

    let mut anoint_names: Vec<String> = Vec::new();
    if let Some(items) = out.get("items").and_then(|v| v.as_array()) {
        for item in items {
            if item.get("slot").and_then(|v| v.as_str()) != Some("Amulet") {
                continue;
            }
            for field in ["enchants", "implicits", "explicits"] {
                if let Some(mods) = item.get(field).and_then(|v| v.as_array()) {
                    for m in mods.iter().filter_map(|v| v.as_str()) {
                        if let Some(caps) = ANOINT_RE.captures(m) {
                            let nm = caps[1].trim();
                            if !nm.is_empty() && !anoint_names.iter().any(|x| x == nm) {
                                anoint_names.push(nm.to_string());
                            }
                        }
                    }
                }
            }
        }
    }

    if !anoint_names.is_empty() {
        let joined = anoint_names.join(" / ");
        if let Some(obj) = out.as_object_mut() {
            let ps = obj
                .entry("passives_summary")
                .or_insert_with(|| serde_json::json!({}));
            if let Some(ps_obj) = ps.as_object_mut() {
                ps_obj.insert("anoint".to_string(), serde_json::json!(joined));
            }
        }
    }
    out
}

/// Deterministic zero-hallucination precheck matching upstream `build_diagnosis.py::precheck_build`.
pub fn precheck_build(snapshot: &serde_json::Value, lang: Lang) -> Vec<CheckResult> {
    if stats_unavailable(snapshot) {
        return Vec::new();
    }
    let is_en = lang == Lang::En;
    let mut checks = Vec::new();
    let stats = snapshot.get("stats");
    let ch = snapshot.get("character");
    let level = safe_i64(ch.and_then(|c| c.get("level")));
    let ps = snapshot.get("passives_summary");

    // 1. Elemental Resistances
    let mut low_ele = Vec::new();
    for (key, zh_lbl, en_lbl) in [
        ("fire_res", "火焰抗性", "Fire Res"),
        ("cold_res", "冰霜抗性", "Cold Res"),
        ("lightning_res", "闪电抗性", "Lightning Res"),
    ] {
        let val = safe_i64(stats.and_then(|s| s.get(key)));
        if val < 75 {
            low_ele.push(format!("{} {val}%", if is_en { en_lbl } else { zh_lbl }));
        }
    }
    let fire = safe_i64(stats.and_then(|s| s.get("fire_res")));
    let cold = safe_i64(stats.and_then(|s| s.get("cold_res")));
    let light = safe_i64(stats.and_then(|s| s.get("lightning_res")));
    if !low_ele.is_empty() {
        checks.push(CheckResult {
            code: "elemental_res".to_string(),
            severity: CheckSeverity::Error,
            category: Some(if is_en { "Resistances" } else { "元素抗性" }.to_string()),
            title: if is_en {
                format!("Uncapped Elemental Res: {}", low_ele.join(", "))
            } else {
                format!("元素抗性未满 75%：{}", low_ele.join("、"))
            },
            detail: String::new(),
            data: None,
        });
    } else {
        checks.push(CheckResult {
            code: "elemental_res".to_string(),
            severity: CheckSeverity::Ok,
            category: Some(if is_en { "Resistances" } else { "元素抗性" }.to_string()),
            title: if is_en {
                format!("Elemental Res capped ({fire}/{cold}/{light}%)")
            } else {
                format!("三元素抗性已达标（火 {fire}% / 冰 {cold}% / 电 {light}%）")
            },
            detail: String::new(),
            data: None,
        });
    }

    // 2. Chaos Resistance
    let chaos = safe_i64(stats.and_then(|s| s.get("chaos_res")));
    if chaos < 0 {
        checks.push(CheckResult {
            code: "chaos_res".to_string(),
            severity: CheckSeverity::Error,
            category: Some(if is_en { "Chaos Res" } else { "混沌抗性" }.to_string()),
            title: if is_en {
                format!("Negative Chaos Res ({chaos}%)")
            } else {
                format!("混沌抗性为负（{chaos}%）")
            },
            detail: String::new(),
            data: None,
        });
    } else if chaos < 50 {
        checks.push(CheckResult {
            code: "chaos_res".to_string(),
            severity: CheckSeverity::Warn,
            category: Some(if is_en { "Chaos Res" } else { "混沌抗性" }.to_string()),
            title: if is_en {
                format!("Low Chaos Res ({chaos}%)")
            } else {
                format!("混沌抗性偏低（{chaos}%）")
            },
            detail: String::new(),
            data: None,
        });
    } else {
        checks.push(CheckResult {
            code: "chaos_res".to_string(),
            severity: CheckSeverity::Ok,
            category: Some(if is_en { "Chaos Res" } else { "混沌抗性" }.to_string()),
            title: if is_en {
                format!("Chaos Res healthy ({chaos}%)")
            } else {
                format!("混沌抗性良好（{chaos}%）")
            },
            detail: String::new(),
            data: None,
        });
    }

    // 3. Defense Pool (Life + Energy Shield)
    let life = safe_i64(stats.and_then(|s| s.get("life")));
    let es = safe_i64(stats.and_then(|s| s.get("energy_shield")));
    let pool = life + es;
    if level >= 80 && pool > 0 && pool < 2800 {
        checks.push(CheckResult {
            code: "defense_pool".to_string(),
            severity: CheckSeverity::Error,
            category: Some(if is_en { "Defense Pool" } else { "有效血池" }.to_string()),
            title: if is_en {
                format!("Low Life+ES pool ({pool}) at Lv.{level}")
            } else {
                format!("Lv.{level} 血+盾总量偏低（{pool}）")
            },
            detail: String::new(),
            data: None,
        });
    } else if level >= 80 && pool >= 2800 {
        checks.push(CheckResult {
            code: "defense_pool".to_string(),
            severity: CheckSeverity::Ok,
            category: Some(if is_en { "Defense Pool" } else { "有效血池" }.to_string()),
            title: if is_en {
                format!("Life {life} + ES {es} (Total {pool})")
            } else {
                format!("生命 {life} + 护盾 {es}（总池 {pool}）")
            },
            detail: String::new(),
            data: None,
        });
    }

    // 4. Amulet Anoint
    let has_amulet = snapshot
        .get("items")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .any(|it| it.get("slot").and_then(|s| s.as_str()) == Some("Amulet"))
        })
        .unwrap_or(false);
    let anoint = ps
        .and_then(|p| p.get("anoint"))
        .and_then(|v| v.as_str())
        .unwrap_or("");
    if has_amulet && anoint.is_empty() {
        checks.push(CheckResult {
            code: "amulet_anoint".to_string(),
            severity: CheckSeverity::Warn,
            category: Some(if is_en { "Anoint" } else { "项链涂油" }.to_string()),
            title: if is_en {
                "No Anoint detected on Amulet".to_string()
            } else {
                "项链未检测到涂油天赋".to_string()
            },
            detail: String::new(),
            data: None,
        });
    } else if !anoint.is_empty() {
        checks.push(CheckResult {
            code: "amulet_anoint".to_string(),
            severity: CheckSeverity::Ok,
            category: Some(if is_en { "Anoint" } else { "项链涂油" }.to_string()),
            title: if is_en {
                format!("Amulet Anoint: {anoint}")
            } else {
                format!("项链已涂油：{anoint}")
            },
            detail: String::new(),
            data: None,
        });
    }

    // 5. Ascendancy points
    let asc_cnt = safe_i64(ps.and_then(|p| p.get("ascendancy_allocated")));
    if level >= 75 && asc_cnt > 0 && asc_cnt < 8 {
        checks.push(CheckResult {
            code: "ascendancy_points".to_string(),
            severity: CheckSeverity::Warn,
            category: Some(if is_en { "Ascendancy" } else { "升华点数" }.to_string()),
            title: if is_en {
                format!("Only {asc_cnt}/8 Ascendancy nodes allocated")
            } else {
                format!("升华仅点出 {asc_cnt}/8 点")
            },
            detail: String::new(),
            data: None,
        });
    }

    checks
}

/// Run `precheck_build` on a canonical `BuildSnapshot` DTO.
pub fn precheck_snapshot(snapshot: &BuildSnapshot, lang: Lang) -> Vec<CheckResult> {
    let val = serde_json::json!({
        "character": {
            "name": snapshot.character_name,
            "ascendancy": snapshot.ascendancy,
            "level": snapshot.level,
        },
        "stats": snapshot.stats,
        "stats_stale": snapshot.stats_stale,
        "items": snapshot.items.iter().map(|it| serde_json::json!({
            "slot": it.slot,
            "name": it.name,
            "base_type": it.base_type,
            "rarity": it.rarity,
            "explicits": it.mods,
        })).collect::<Vec<_>>(),
        "passives_summary": {
            "anoint": snapshot.tree_build.as_ref().and_then(|t| t.anoint.as_deref()).unwrap_or(""),
            "ascendancy_allocated": snapshot.tree_build.as_ref().map(|t| t.ascendancy_passives.len()).unwrap_or(0),
        }
    });
    precheck_build(&val, lang)
}

fn fmt_agg_num(v: f64) -> String {
    let r = (v * 100.0).round_ties_even() / 100.0;
    if r == r.trunc() {
        format!("{}", r as i64)
    } else {
        let s = format!("{r}");
        s
    }
}

/// Sum numeric stats across all allocated passive nodes (mirrors `_aggregate_passive_stats`).
pub fn aggregate_passive_stats(
    passive_hashes: &[String],
    nodes: &HashMap<String, PassiveNodeLite>,
) -> Vec<String> {
    let mut agg: BTreeMap<String, (Vec<f64>, usize)> = BTreeMap::new();
    let mut seen: HashSet<&str> = HashSet::new();

    for h in passive_hashes {
        let sid = h.as_str();
        if !seen.insert(sid) {
            continue;
        }
        let Some(node) = nodes.get(sid) else {
            continue;
        };
        for line in &node.stats {
            let s = line.trim();
            if s.is_empty() {
                continue;
            }
            let nums: Vec<f64> = NUM_RE
                .find_iter(s)
                .filter_map(|m| m.as_str().parse::<f64>().ok())
                .collect();
            let tpl = NUM_RE.replace_all(s, "#").into_owned();
            let needs_fallback = if let Some((sums, _)) = agg.get(&tpl) {
                sums.len() != nums.len()
            } else {
                false
            };
            if needs_fallback {
                let entry = agg.entry(s.to_string()).or_insert_with(|| (Vec::new(), 0));
                entry.1 += 1;
            } else {
                let entry = agg
                    .entry(tpl)
                    .or_insert_with(|| (vec![0.0; nums.len()], 0));
                for (acc, v) in entry.0.iter_mut().zip(nums.iter()) {
                    *acc += *v;
                }
                entry.1 += 1;
            }
        }
    }

    let mut entries: Vec<(String, Vec<f64>, usize)> = agg
        .into_iter()
        .map(|(tpl, (sums, cnt))| (tpl, sums, cnt))
        .collect();
    entries.sort_by(|a, b| b.2.cmp(&a.2).then_with(|| a.0.cmp(&b.0)));

    entries
        .into_iter()
        .map(|(tpl, sums, cnt)| {
            let text = if sums.is_empty() {
                tpl
            } else {
                let mut rebuilt = String::new();
                let mut parts = tpl.split('#');
                if let Some(first) = parts.next() {
                    rebuilt.push_str(first);
                }
                for (i, part) in parts.enumerate() {
                    if let Some(v) = sums.get(i) {
                        rebuilt.push_str(&fmt_agg_num(*v));
                    } else {
                        rebuilt.push('#');
                    }
                    rebuilt.push_str(part);
                }
                rebuilt
            };
            if cnt > 1 {
                format!("{text} (×{cnt})")
            } else {
                text
            }
        })
        .collect()
}

/// Lazily cached read-only lookup tables used by `normalize_build` (unique, base, ascendancy avatar).
#[cfg(feature = "datapack")]
pub(crate) struct DiagnosisMetaCache {
    pub uniques_by_key: HashMap<String, (String, String, String)>,
    pub bases_by_key: HashMap<String, (String, String)>,
    pub ascendancies: Vec<(String, String, String, String, String)>,
}

/// Load `passive_nodes` from a compiled `DataPack` and run `aggregate_passive_stats`.
#[cfg(feature = "datapack")]
pub fn aggregate_passive_stats_from_pack(
    pack: &DataPack,
    passive_hashes: &[String],
    lang: Lang,
) -> Result<Vec<String>> {
    let nodes = load_passive_nodes_map_cached(pack, lang)?;
    Ok(aggregate_passive_stats(passive_hashes, &nodes))
}

#[cfg(feature = "datapack")]
pub(crate) fn load_passive_nodes_map_cached(
    pack: &DataPack,
    lang: Lang,
) -> Result<std::sync::Arc<HashMap<String, PassiveNodeLite>>> {
    pack.get_or_try_init_diagnosis_passive_nodes(lang, || load_passive_nodes_map_uncached(pack, lang))
}

#[cfg(feature = "datapack")]
#[allow(dead_code)]
pub(crate) fn load_passive_nodes_map(
    pack: &DataPack,
    lang: Lang,
) -> Result<HashMap<String, PassiveNodeLite>> {
    Ok((*load_passive_nodes_map_cached(pack, lang)?).clone())
}

#[cfg(feature = "datapack")]
fn load_passive_nodes_map_uncached(
    pack: &DataPack,
    lang: Lang,
) -> Result<HashMap<String, PassiveNodeLite>> {
    pack.with_conn(Some(lang), |conn| {
        let mut stmt = conn.prepare_cached(
            "SELECT p.id, p.name, p.node_type, p.ascendancy, p.x, p.y, \
                    p.is_notable, p.is_keystone, p.is_jewel_socket, p.is_blighted, p.is_dnt, \
                    p.neighbors_json, p.stats_json, i.payload_json \
             FROM passive_nodes p \
             LEFT JOIN lang.i18n_records i ON i.entity_type = 'passive' AND i.entity_id = p.id",
        )?;
        let mut map = HashMap::new();
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let id: String = row.get(0)?;
            let i18n_json: Option<String> = row.get(13)?;
            let i18n_val: Option<serde_json::Value> = i18n_json
                .as_deref()
                .and_then(|s| serde_json::from_str(s).ok());
            let name = i18n_val
                .as_ref()
                .and_then(|v| v.get("name").and_then(|x| x.as_str()))
                .map(str::to_string)
                .unwrap_or_else(|| row.get::<_, String>(1).unwrap_or_default());
            let node_type = i18n_val
                .as_ref()
                .and_then(|v| v.get("node_type").and_then(|x| x.as_str()))
                .map(str::to_string)
                .unwrap_or_else(|| row.get::<_, Option<String>>(2).ok().flatten().unwrap_or_default());
            let ascendancy = i18n_val
                .as_ref()
                .and_then(|v| v.get("ascendancy").and_then(|x| x.as_str()))
                .map(str::to_string)
                .unwrap_or_else(|| row.get::<_, Option<String>>(3).ok().flatten().unwrap_or_default());
            let stats: Vec<String> = i18n_val
                .as_ref()
                .and_then(|v| v.get("stats").and_then(|x| x.as_array()))
                .map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect())
                .unwrap_or_else(|| {
                    row.get::<_, String>(12)
                        .ok()
                        .and_then(|s| serde_json::from_str(&s).ok())
                        .unwrap_or_default()
                });
            let neighbors: Vec<String> = row
                .get::<_, String>(11)
                .ok()
                .and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or_default();
            map.insert(
                id.clone(),
                PassiveNodeLite {
                    id,
                    name,
                    node_type,
                    ascendancy,
                    stats,
                    is_notable: row.get::<_, i64>(6)? != 0,
                    is_keystone: row.get::<_, i64>(7)? != 0,
                    is_jewel_socket: row.get::<_, i64>(8)? != 0,
                    x: row.get(4)?,
                    y: row.get(5)?,
                    is_blighted: row.get::<_, i64>(9)? != 0,
                    is_dnt: row.get::<_, i64>(10)? != 0,
                    neighbors,
                },
            );
        }
        Ok(map)
    })
}

/// Align and normalize a raw build snapshot against a compiled read-only `DataPack`.
#[cfg(feature = "datapack")]
pub fn normalize_build(
    pack: &DataPack,
    snapshot: &serde_json::Value,
    lang: Lang,
) -> Result<serde_json::Value> {
    let mut out = normalize_build_value(snapshot, lang);
    let is_en = lang == Lang::En;

    // 1. Align equipment and jewel bases, uniques, and translations
    let mut anoint_names: Vec<String> = Vec::new();
    let player_items_len = out
        .get("items")
        .and_then(|v| v.as_array())
        .map(|a| a.len())
        .unwrap_or(0);

    for list_key in ["items", "squire_items", "jewels"] {
        let Some(items) = out.get_mut(list_key).and_then(|v| v.as_array_mut()) else {
            continue;
        };
        for (index, item) in items.iter_mut().enumerate() {
            let Some(obj) = item.as_object_mut() else {
                continue;
            };
            let rarity = obj
                .get("rarity")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let raw_name = obj
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            let raw_bt = obj
                .get("base_type")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();

            if is_unique_rarity(&rarity) && !raw_name.is_empty() {
                if let Some((slug, db_name, image_key)) = lookup_unique_meta(pack, &raw_name, lang)? {
                    obj.insert("db_slug".to_string(), serde_json::json!(slug));
                    obj.insert("db_name".to_string(), serde_json::json!(db_name));
                    if !obj.contains_key("asset_key") && !image_key.is_empty() {
                        obj.insert("asset_key".to_string(), serde_json::json!(image_key));
                    }
                }
            }

            if !raw_bt.is_empty() {
                if let Some((zh_bt, image_key)) = lookup_base_meta(pack, &raw_bt, lang)? {
                    if !is_en && zh_bt != raw_bt {
                        obj.insert("base_type_en".to_string(), serde_json::json!(raw_bt));
                        obj.insert("base_type".to_string(), serde_json::json!(zh_bt));
                    }
                    if !obj.contains_key("asset_key") && !image_key.is_empty() {
                        obj.insert("asset_key".to_string(), serde_json::json!(image_key));
                    }
                }
            }

            if !is_en && !is_unique_rarity(&rarity) {
                if let Some(bt) = obj.get("base_type").and_then(|v| v.as_str()).map(str::to_string) {
                    if !bt.is_empty() && !raw_name.is_empty() && !CJK_RE.is_match(&raw_name) {
                        obj.insert("db_name".to_string(), serde_json::json!(bt));
                    }
                }
            }

            if !is_en {
                let fields: &[&str] = if list_key == "jewels" {
                    &["mods"]
                } else {
                    &[
                        "implicits",
                        "enchants",
                        "desecrated",
                        "explicits",
                        "rune_mods",
                        "granted_skills",
                    ]
                };
                for field in fields {
                    let translated: Option<Vec<serde_json::Value>> = obj
                        .get(*field)
                        .and_then(|v| v.as_array())
                        .map(|arr| {
                            let mut out_arr = Vec::with_capacity(arr.len());
                            for m in arr {
                                if let Some(s) = m.as_str() {
                                    let t = translate_mod_en_to_zh(pack, lang, s)
                                        .unwrap_or_else(|_| s.to_string());
                                    out_arr.push(serde_json::Value::String(t));
                                } else {
                                    out_arr.push(m.clone());
                                }
                            }
                            out_arr
                        });
                    if let Some(t) = translated {
                        obj.insert((*field).to_string(), serde_json::Value::Array(t));
                    }
                }
            }

            if list_key == "items"
                && index < player_items_len
                && obj.get("slot").and_then(|v| v.as_str()) == Some("Amulet")
            {
                for field in ["enchants", "implicits", "explicits"] {
                    if let Some(mods) = obj.get(field).and_then(|v| v.as_array()) {
                        for m in mods.iter().filter_map(|v| v.as_str()) {
                            if let Some(caps) = ANOINT_RE.captures(m) {
                                let nm = caps[1].trim();
                                if !nm.is_empty() && !anoint_names.iter().any(|x| x == nm) {
                                    anoint_names.push(nm.to_string());
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // 2. Align passive tree hashes & Weapon Sets 1/2/3
    let pnodes = load_passive_nodes_map_cached(pack, lang)?;
    let class_options_arc = pack.get_or_try_init_json_cache("passive_meta:class_options", || {
        Ok(pack
            .read_core_kv("passive_meta", "class_options")?
            .unwrap_or_else(|| serde_json::Value::Array(Vec::new())))
    })?;
    let class_options = class_options_arc.as_array().map(Vec::as_slice).unwrap_or(&[]);
    let asc_starts_arc = pack.get_or_try_init_json_cache("passive_meta:ascendancy_starts", || {
        Ok(pack
            .read_core_kv("passive_meta", "ascendancy_starts")?
            .unwrap_or_else(|| serde_json::Value::Object(Default::default())))
    })?;
    let asc_starts: HashMap<&str, &str> = asc_starts_arc
        .as_object()
        .map(|m| {
            m.iter()
                .filter_map(|(k, v)| v.as_str().map(|s| (k.as_str(), s)))
                .collect()
        })
        .unwrap_or_default();

    let ws_set = |key: &str| -> HashSet<String> {
        out.get(key)
            .and_then(|v| v.as_array())
            .map(|a| {
                a.iter()
                    .map(|x| {
                        x.as_str()
                            .map(str::to_string)
                            .unwrap_or_else(|| x.to_string())
                    })
                    .collect()
            })
            .unwrap_or_default()
    };
    let ws1 = ws_set("weapon_set_1_hashes");
    let ws2 = ws_set("weapon_set_2_hashes");
    let ws3 = ws_set("weapon_set_3_hashes");

    let passive_hashes: Vec<String> = out
        .get("passive_hashes")
        .and_then(|v| v.as_array())
        .map(|a| {
            a.iter()
                .map(|x| {
                    x.as_str()
                        .map(str::to_string)
                        .unwrap_or_else(|| x.to_string())
                })
                .collect()
        })
        .unwrap_or_default();

    let mut keystones = Vec::new();
    let mut jewel_sockets = Vec::new();
    let mut notables = Vec::new();
    let mut set1_notables = Vec::new();
    let mut set2_notables = Vec::new();
    let mut set3_notables = Vec::new();
    let mut asc_nodes = Vec::new();
    let mut main_passives = Vec::new();
    let mut asc_passives = Vec::new();
    let mut detected_asc_key = String::new();
    let mut detected_class_start = String::new();

    for sid in &passive_hashes {
        let Some(node) = pnodes.get(sid) else {
            continue;
        };
        let ntype = node.node_type.as_str();
        let is_asc_start = matches!(ntype, "升华起点" | "Ascendancy Start");
        if !node.ascendancy.is_empty() {
            asc_passives.push(sid.clone());
            if detected_asc_key.is_empty() {
                detected_asc_key = node.ascendancy.clone();
            }
            if !is_asc_start {
                asc_nodes.push(serde_json::json!({
                    "id": sid,
                    "name": node.name,
                    "type": node.node_type,
                    "is_notable": node.is_notable,
                    "stats": node.stats,
                }));
            }
        } else {
            main_passives.push(sid.clone());
            if node.is_keystone || ntype.eq_ignore_ascii_case("keystone") || ntype == "关键天赋" {
                keystones.push(serde_json::json!({
                    "id": sid,
                    "name": node.name,
                    "stats": node.stats,
                }));
            } else if node.is_jewel_socket || matches!(ntype, "珠宝插槽" | "Jewel Socket") {
                jewel_sockets.push(serde_json::json!({
                    "id": sid,
                    "name": if node.name.is_empty() { "珠宝插槽" } else { &node.name },
                    "stats": node.stats,
                }));
            } else if node.is_notable || ntype.eq_ignore_ascii_case("notable") || ntype == "核心天赋" {
                let entry = serde_json::json!({
                    "id": sid,
                    "name": node.name,
                    "stats": node.stats,
                });
                let mut in_ws = false;
                if ws1.contains(sid) {
                    set1_notables.push(entry.clone());
                    in_ws = true;
                }
                if ws2.contains(sid) {
                    set2_notables.push(entry.clone());
                    in_ws = true;
                }
                if ws3.contains(sid) {
                    set3_notables.push(entry.clone());
                    in_ws = true;
                }
                if !in_ws {
                    notables.push(entry);
                }
            }
        }
    }

    let char_asc = out
        .get("character")
        .and_then(|c| c.get("ascendancy"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let char_asc_en = out
        .get("character")
        .and_then(|c| c.get("ascendancy_en"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let char_asc_zh = out
        .get("character")
        .and_then(|c| c.get("ascendancy_zh"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let char_asc_raw = out
        .get("character")
        .and_then(|c| c.get("ascendancy_raw"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    let asc_targets: Vec<String> = [
        detected_asc_key.as_str(),
        char_asc.as_str(),
        char_asc_en.as_str(),
        char_asc_zh.as_str(),
    ]
    .into_iter()
    .filter(|s| !s.is_empty())
    .map(|s| s.to_lowercase())
    .collect();

    let mut asc_start_id = asc_starts
        .get(detected_asc_key.as_str())
        .copied()
        .unwrap_or("")
        .to_string();
    let mut class_key = String::new();
    for opt in class_options {
        let Some(ascs) = opt.get("ascendancies").and_then(|v| v.as_array()) else {
            continue;
        };
        let mut matched = false;
        for a in ascs {
            let a_name = a
                .get("name")
                .and_then(|v| v.as_str())
                .or_else(|| a.as_str())
                .unwrap_or("");
            let a_low = a_name.to_lowercase();
            if asc_targets.iter().any(|t| t == &a_low || a_low.contains(t)) {
                detected_class_start = opt
                    .get("start")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                class_key = opt
                    .get("key")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                detected_asc_key = a_name.to_string();
                asc_start_id = a
                    .get("start")
                    .and_then(|v| v.as_str())
                    .or_else(|| asc_starts.get(a_name).copied())
                    .unwrap_or("")
                    .to_string();
                matched = true;
                break;
            }
        }
        if matched {
            break;
        }
    }

    let avatar = resolve_ascendancy_avatar(
        pack,
        lang,
        &[&char_asc_raw, &char_asc_en, &char_asc_zh, &detected_asc_key],
    )?;

    let mut ws1_sorted: Vec<String> = ws1.into_iter().collect();
    ws1_sorted.sort();
    let mut ws2_sorted: Vec<String> = ws2.into_iter().collect();
    ws2_sorted.sort();
    let mut ws3_sorted: Vec<String> = ws3.into_iter().collect();
    ws3_sorted.sort();

    let anoint_str = anoint_names.join(" / ");
    if let Some(ch) = out.get_mut("character").and_then(|v| v.as_object_mut()) {
        ch.insert("avatar".to_string(), serde_json::json!(avatar));
    }
    if let Some(obj) = out.as_object_mut() {
        obj.insert(
            "passives_summary".to_string(),
            serde_json::json!({
                "total_allocated": main_passives.len(),
                "ascendancy_allocated": asc_nodes.len(),
                "weapon_set_1_count": ws1_sorted.len(),
                "weapon_set_2_count": ws2_sorted.len(),
                "weapon_set_3_count": ws3_sorted.len(),
                "keystones": keystones,
                "jewel_sockets": jewel_sockets,
                "notables": notables,
                "set1_notables": set1_notables,
                "set2_notables": set2_notables,
                "set3_notables": set3_notables,
                "ascendancy_nodes": asc_nodes,
                "anoint": anoint_str,
            }),
        );
        obj.insert(
            "tree_build".to_string(),
            serde_json::json!({
                "app": "poe2-foundry",
                "kind": "passive-build",
                "version": 1,
                "class": class_key,
                "class_key": class_key,
                "class_start": detected_class_start,
                "ascendancy": detected_asc_key,
                "ascendancy_start": asc_start_id,
                "passives": main_passives,
                "ascendancy_passives": asc_passives,
                "weapon_set_1": ws1_sorted,
                "weapon_set_2": ws2_sorted,
                "weapon_set_3": ws3_sorted,
                "anoint": "",
            }),
        );
    }
    Ok(out)
}

#[cfg(feature = "datapack")]
pub(crate) fn load_diagnosis_meta_cached(
    pack: &DataPack,
    lang: Lang,
) -> Result<std::sync::Arc<DiagnosisMetaCache>> {
    pack.get_or_try_init_diagnosis_meta(lang, || load_diagnosis_meta_uncached(pack, lang))
}

#[cfg(feature = "datapack")]
fn load_diagnosis_meta_uncached(pack: &DataPack, lang: Lang) -> Result<DiagnosisMetaCache> {
    let mut uniques_by_key: HashMap<String, (String, String, String)> = HashMap::new();
    let mut bases_by_key: HashMap<String, (String, String)> = HashMap::new();
    let mut ascendancies: Vec<(String, String, String, String, String)> = Vec::new();

    pack.with_conn(Some(lang), |conn| {
        {
            let mut stmt = conn.prepare_cached(
                "SELECT u.slug, coalesce(u.name,''), coalesce(u.english_name,''), coalesce(u.image_key,''), i.payload_json \
                 FROM uniques_core u \
                 LEFT JOIN lang.i18n_records i ON i.entity_type = 'unique' AND i.entity_id = u.slug",
            )?;
            let mut rows = stmt.query([])?;
            while let Some(row) = rows.next()? {
                let slug: String = row.get(0)?;
                let name_zh: String = row.get(1)?;
                let name_en: String = row.get(2)?;
                let image_key: String = row.get(3)?;
                let payload_json: Option<String> = row.get(4)?;
                let display = if lang == Lang::En {
                    if !name_en.is_empty() {
                        name_en.clone()
                    } else {
                        name_zh.clone()
                    }
                } else {
                    payload_json
                        .as_deref()
                        .and_then(|s| serde_json::from_str::<serde_json::Value>(s).ok())
                        .and_then(|v| v.get("name").and_then(|x| x.as_str()).map(str::to_string))
                        .unwrap_or_else(|| name_zh.clone())
                };
                let entry = (slug.clone(), display, image_key);
                for k in [slug.to_lowercase(), name_zh.to_lowercase(), name_en.to_lowercase()] {
                    if !k.is_empty() {
                        uniques_by_key.entry(k).or_insert_with(|| entry.clone());
                    }
                }
            }
        }
        {
            let mut stmt = conn.prepare_cached(
                "SELECT b.slug, coalesce(b.name,''), coalesce(b.name_en,''), coalesce(b.image_key,''), i.payload_json \
                 FROM bases_core b \
                 LEFT JOIN lang.i18n_records i ON i.entity_type = 'base' AND i.entity_id = b.slug",
            )?;
            let mut rows = stmt.query([])?;
            while let Some(row) = rows.next()? {
                let slug: String = row.get(0)?;
                let name_zh: String = row.get(1)?;
                let name_en: String = row.get(2)?;
                let image_key: String = row.get(3)?;
                let payload_json: Option<String> = row.get(4)?;
                let display = payload_json
                    .as_deref()
                    .and_then(|s| serde_json::from_str::<serde_json::Value>(s).ok())
                    .and_then(|v| v.get("name").and_then(|x| x.as_str()).map(str::to_string))
                    .unwrap_or_else(|| name_zh.clone());
                let entry = (display, image_key);
                for k in [slug.to_lowercase(), name_zh.to_lowercase(), name_en.to_lowercase()] {
                    if !k.is_empty() {
                        bases_by_key.entry(k).or_insert_with(|| entry.clone());
                    }
                }
            }
        }
        {
            let mut stmt = conn.prepare_cached(
                "SELECT slug, coalesce(name,''), coalesce(english_name,''), coalesce(tree_name,''), coalesce(icon_key,'') \
                 FROM ascendancies_core",
            )?;
            let mut rows = stmt.query([])?;
            while let Some(row) = rows.next()? {
                let slug: String = row.get(0)?;
                let name: String = row.get(1)?;
                let en: String = row.get(2)?;
                let tree_name: String = row.get(3)?;
                let icon_key: String = row.get(4)?;
                ascendancies.push((
                    slug.to_lowercase(),
                    name.to_lowercase(),
                    en.to_lowercase(),
                    tree_name.to_lowercase(),
                    icon_key,
                ));
            }
        }
        Ok(())
    })?;

    Ok(DiagnosisMetaCache {
        uniques_by_key,
        bases_by_key,
        ascendancies,
    })
}

#[cfg(feature = "datapack")]
fn lookup_unique_meta(
    pack: &DataPack,
    raw_name: &str,
    lang: Lang,
) -> Result<Option<(String, String, String)>> {
    let low = raw_name.trim().to_lowercase();
    if low.is_empty() {
        return Ok(None);
    }
    let cache = load_diagnosis_meta_cached(pack, lang)?;
    Ok(cache.uniques_by_key.get(&low).cloned())
}

#[cfg(feature = "datapack")]
fn lookup_base_meta(
    pack: &DataPack,
    raw_bt: &str,
    lang: Lang,
) -> Result<Option<(String, String)>> {
    let low = raw_bt.trim().to_lowercase();
    if low.is_empty() {
        return Ok(None);
    }
    let cache = load_diagnosis_meta_cached(pack, lang)?;
    Ok(cache.bases_by_key.get(&low).cloned())
}

#[cfg(feature = "datapack")]
fn resolve_ascendancy_avatar(pack: &DataPack, lang: Lang, candidates: &[&str]) -> Result<String> {
    let lows: Vec<String> = candidates
        .iter()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty())
        .collect();
    if lows.is_empty() {
        return Ok(String::new());
    }
    let cache = load_diagnosis_meta_cached(pack, lang)?;
    for (slug, name, en, tree_name, icon_key) in &cache.ascendancies {
        let fields = [slug.as_str(), name.as_str(), en.as_str(), tree_name.as_str()];
        if lows
            .iter()
            .any(|cand| fields.iter().any(|f| !f.is_empty() && (cand == f || f.contains(cand))))
        {
            let fname = icon_key
                .rsplit('/')
                .next()
                .filter(|s| !s.is_empty())
                .unwrap_or("");
            if !fname.is_empty() {
                return Ok(format!("/ascendancy-images/{fname}"));
            }
            return Ok(format!("/ascendancy-images/{slug}.webp"));
        }
    }
    Ok(String::new())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn golden_path() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../tools/parity/goldens/diagnosis_precheck.json")
    }

    #[test]
    fn parity_precheck_zh_and_en_goldens() {
        let raw = std::fs::read_to_string(golden_path()).expect("read diagnosis_precheck.json");
        let golden: serde_json::Value = serde_json::from_str(&raw).expect("parse golden");

        let snap_zh = serde_json::json!({
            "character": { "level": 94, "ascendancy_raw": "Ritualist" },
            "stats": {
                "fire_res": 75,
                "cold_res": 51,
                "lightning_res": 51,
                "chaos_res": 22,
                "life": 1500,
                "energy_shield": 464,
            },
            "items": [{ "slot": "Amulet" }],
            "passives_summary": {
                "anoint": "时间之流 / 持久恩惠 / 奇术发生器 / 杰作",
                "ascendancy_allocated": 8,
            },
        });
        let checks_zh = precheck_build(&snap_zh, Lang::Zh);
        let exp_zh = golden["precheck_zh"].as_array().unwrap();
        assert_eq!(checks_zh.len(), exp_zh.len());
        for (act, exp) in checks_zh.iter().zip(exp_zh.iter()) {
            assert_eq!(act.category.as_deref(), exp["category"].as_str());
            assert_eq!(act.title, exp["title"].as_str().unwrap());
            assert_eq!(act.detail, exp["detail"].as_str().unwrap());
            let sev = serde_json::to_value(act.severity).unwrap();
            assert_eq!(sev, exp["severity"]);
        }

        let snap_en = serde_json::json!({
            "character": { "level": 94, "ascendancy_raw": "Ritualist" },
            "stats": {
                "fire_res": 75,
                "cold_res": 51,
                "lightning_res": 51,
                "chaos_res": 22,
                "life": 1500,
                "energy_shield": 464,
            },
            "items": [{ "slot": "Amulet" }],
            "passives_summary": {
                "anoint": "Flow of Time / Lasting Boons / Thaumaturgic Generator / Magnum Opus",
                "ascendancy_allocated": 8,
            },
        });
        let checks_en = precheck_build(&snap_en, Lang::En);
        let exp_en = golden["precheck_en"].as_array().unwrap();
        assert_eq!(checks_en.len(), exp_en.len());
        for (act, exp) in checks_en.iter().zip(exp_en.iter()) {
            assert_eq!(act.category.as_deref(), exp["category"].as_str());
            assert_eq!(act.title, exp["title"].as_str().unwrap());
            assert_eq!(act.detail, exp["detail"].as_str().unwrap());
            let sev = serde_json::to_value(act.severity).unwrap();
            assert_eq!(sev, exp["severity"]);
        }
    }

    #[test]
    fn stats_stale_returns_empty_checks() {
        let snap = serde_json::json!({
            "stats_stale": true,
            "stats": { "fire_res": 0, "cold_res": 0, "lightning_res": 0 },
        });
        assert!(precheck_build(&snap, Lang::Zh).is_empty());
    }

    #[test]
    fn squire_detection() {
        let knight = serde_json::json!({ "character": { "ascendancy_raw": "Knight" } });
        assert!(has_squire(&knight));
        let skill_sq = serde_json::json!({ "skills": [{ "name": "召唤侍从" }] });
        assert!(has_squire(&skill_sq));
        let normal = serde_json::json!({ "character": { "ascendancy_raw": "Ritualist" } });
        assert!(!has_squire(&normal));
    }

    #[cfg(feature = "datapack")]
    #[test]
    fn parity_normalize_and_aggregate_passive_stats_goldens() {
        let pack_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../dist/packs/1.0.1");
        let pack = DataPack::open(pack_dir).expect("open datapack");
        let diag_golden: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(golden_path()).unwrap()).unwrap();
        let pob_golden_path =
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../tools/parity/goldens/pob_roundtrip.json");
        let pob_golden: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(pob_golden_path).unwrap()).unwrap();

        let tp = &pob_golden["ritualist_94"]["tree_plan"];
        let mut all_hashes: Vec<String> = Vec::new();
        for k in ["passives", "ascendancy_passives", "weapon_set_1", "weapon_set_2", "weapon_set_3"] {
            if let Some(arr) = tp.get(k).and_then(|v| v.as_array()) {
                for x in arr {
                    if let Some(s) = x.as_str() {
                        if !all_hashes.iter().any(|e| e == s) {
                            all_hashes.push(s.to_string());
                        }
                    }
                }
            }
        }
        // Include class_start and ascendancy_start if present
        for k in ["class_start", "ascendancy_start"] {
            if let Some(s) = tp.get(k).and_then(|v| v.as_str()) {
                if !s.is_empty() && !all_hashes.iter().any(|e| e == s) {
                    all_hashes.push(s.to_string());
                }
            }
        }

        let agg = aggregate_passive_stats_from_pack(&pack, &all_hashes, Lang::Zh).unwrap();
        let exp_agg: Vec<String> = diag_golden["aggregate_passive_stats"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap().to_string())
            .collect();
        assert_eq!(agg, exp_agg, "aggregate_passive_stats mismatch");

        let raw_snap = serde_json::json!({
            "source": "pob",
            "character": {
                "name": "Ritualist Lv.94",
                "level": 94,
                "ascendancy_raw": "Ritualist",
                "account": "",
                "league": "",
            },
            "passive_hashes": all_hashes,
            "weapon_set_1_hashes": tp["weapon_set_1"],
            "weapon_set_2_hashes": tp["weapon_set_2"],
            "weapon_set_3_hashes": tp["weapon_set_3"],
        });
        let norm_zh = normalize_build(&pack, &raw_snap, Lang::Zh).unwrap();
        assert_eq!(
            norm_zh["character"],
            diag_golden["normalize_zh_summary"]["character"]
        );
        let norm_en = normalize_build(&pack, &raw_snap, Lang::En).unwrap();
        assert_eq!(
            norm_en["character"],
            diag_golden["normalize_en_summary"]["character"]
        );
    }
}
