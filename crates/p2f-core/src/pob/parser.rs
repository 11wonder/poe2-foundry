//! PoB2 XML and raw item text parser -> canonical `BuildSnapshot` (preserving
//! Squire items/text and active passive `TreePlan`).

use std::collections::{BTreeMap, HashMap, HashSet};
use std::str::FromStr;
use std::sync::OnceLock;

use regex::Regex;
use rust_decimal::{Decimal, RoundingStrategy};

use crate::model::{BuildItem, BuildSnapshot, Gem, SkillGroup, TreePlan};
use crate::pob::codec::{decode_pob_code, validate_xml_security};
use crate::pob::fields::{
    displayed_gems, gem_is_support, main_group_number, skill_groups, SQUIRE_SKILLS,
};
use crate::pob::xml_dom::XmlElement;
use crate::{CoreError, Result};

fn range_tag_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\{range:([0-9.,]+)\}").unwrap())
}

fn any_tag_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\{[^}]+\}").unwrap())
}

fn paren_range_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\(\s*(-?\d+(?:\.\d+)?)\s*-\s*(-?\d+(?:\.\d+)?)\s*\)").unwrap())
}

fn socket_letter_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"[SRGBW]").unwrap())
}

fn pale_variant_sel_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^Selected Variant Group:\s*(\d+)\s*=\s*(\d+)$").unwrap())
}

fn pale_group_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\{group:(\d+)\}").unwrap())
}

fn pale_variant_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\{variant:([0-9,]+)\}").unwrap())
}

fn safe_int(raw: Option<&str>, default: i64) -> i64 {
    let Some(s) = raw else {
        return default;
    };
    s.trim().parse::<i64>().unwrap_or(default)
}

fn safe_float(raw: Option<&str>) -> f64 {
    let Some(s) = raw else {
        return 0.0;
    };
    s.trim().parse::<f64>().ok().filter(|v| v.is_finite()).unwrap_or(0.0)
}

pub(crate) fn normalize_rarity(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "unique" | "暗金" | "传奇" | "傳奇" => "Unique",
        "rare" | "稀有" => "Rare",
        "magic" | "魔法" => "Magic",
        "relic" | "遗珍" | "遺珍" => "Relic",
        _ => "Normal",
    }
    .to_string()
}

fn format_decimal_trimmed(d: Decimal, scale: u32) -> String {
    let rounded = d.round_dp_with_strategy(scale, RoundingStrategy::MidpointNearestEven);
    let mut s = rounded.to_string();
    if s.contains('.') {
        while s.ends_with('0') {
            s.pop();
        }
        if s.ends_with('.') {
            s.pop();
        }
    }
    if s.is_empty() || s == "-0" {
        "0".to_string()
    } else {
        s
    }
}

/// Apply PoB `{range:...}` ratios to `(min-max)` placeholders using exact `Decimal`
/// banker's rounding (`RoundingStrategy::MidpointNearestEven`).
pub fn resolve_pob_ranges(line: &str) -> String {
    let ratios: Vec<Decimal> = range_tag_re()
        .captures(line)
        .map(|cap| {
            cap[1]
                .split(',')
                .filter(|p| !p.trim().is_empty())
                .filter_map(|p| Decimal::from_str(p.trim()).ok())
                .collect()
        })
        .unwrap_or_default();
    let cleaned = any_tag_re().replace_all(line, "").trim().to_string();
    if ratios.is_empty() || !cleaned.contains('(') {
        return cleaned;
    }

    let mut idx = 0usize;
    paren_range_re()
        .replace_all(&cleaned, |caps: &regex::Captures<'_>| {
            let lo_s = &caps[1];
            let hi_s = &caps[2];
            let Ok(lo) = Decimal::from_str(lo_s) else {
                return caps[0].to_string();
            };
            let Ok(hi) = Decimal::from_str(hi_s) else {
                return caps[0].to_string();
            };
            let ratio = ratios[idx.min(ratios.len() - 1)];
            idx += 1;
            let val = lo + (hi - lo) * ratio;
            if !lo_s.contains('.') && !hi_s.contains('.') {
                format_decimal_trimmed(val, 0)
            } else {
                format_decimal_trimmed(val, 2)
            }
        })
        .into_owned()
}

/// Structured representation of a parsed raw PoB2 item text block.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct ParsedPobItem {
    pub rarity: String,
    pub name: String,
    pub base_type: String,
    pub ilvl: u32,
    pub quality: i32,
    pub sockets_total: u32,
    pub socketed_runes: Vec<String>,
    pub corrupted: bool,
    pub panel_values: BTreeMap<String, serde_json::Value>,
    pub implicits: Vec<String>,
    pub enchants: Vec<String>,
    pub desecrated: Vec<String>,
    pub explicits: Vec<String>,
    pub rune_mods: Vec<String>,
    pub granted_skills: Vec<String>,
}

const ITEM_HEADER_PREFIXES: &[&str] = &[
    "Item Level:",
    "Quality:",
    "Sockets:",
    "LevelReq:",
    "Implicits:",
    "Unique ID:",
    "Variant:",
    "Selected Variant:",
    "Armour:",
    "Evasion:",
    "Energy Shield:",
    "Radius:",
    "Limited to:",
    "Crafted:",
    "Prefix:",
    "Suffix:",
    "Rune:",
    "{",
];

/// Parse a raw PoB2 item text block.
pub fn parse_pob_item_text(raw_text: &str) -> ParsedPobItem {
    let lines: Vec<&str> = raw_text
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();
    let mut item = ParsedPobItem {
        rarity: "Normal".to_string(),
        ..Default::default()
    };

    let mut idx = 0usize;
    if idx < lines.len() && lines[idx].starts_with("Rarity:") {
        let rest = lines[idx].split_once(':').map(|(_, r)| r).unwrap_or("");
        item.rarity = normalize_rarity(rest);
        idx += 1;
    }
    if idx < lines.len() {
        let first = lines[idx];
        idx += 1;
        let next_is_meta = idx < lines.len()
            && ITEM_HEADER_PREFIXES
                .iter()
                .any(|p| lines[idx].starts_with(p));
        if idx < lines.len()
            && !next_is_meta
            && (item.rarity == "Rare" || item.rarity == "Unique")
        {
            item.name = first.to_string();
            item.base_type = lines[idx].to_string();
            idx += 1;
        } else {
            item.base_type = first.to_string();
        }
    }

    let tail = &lines[idx..];
    let pale = matches!(
        item.name.as_str(),
        "Pale Sovereign's Demand" | "苍白王谕" | "蒼白王諭"
    );
    let mut selected: HashMap<String, String> = HashMap::new();
    let mut variants: Vec<String> = Vec::new();
    if pale {
        for &line in tail {
            if let Some(cap) = pale_variant_sel_re().captures(line) {
                selected.insert(cap[1].to_string(), cap[2].to_string());
            }
            if let Some(rest) = line.strip_prefix("Variant:") {
                variants.push(rest.trim().to_string());
            }
        }
    }

    // Extract basic panel values before Implicits:
    for &line in tail {
        let normalized = line.replace('：', ":");
        let Some((k, v)) = normalized.split_once(':') else {
            continue;
        };
        let key = k.trim();
        if key == "Implicits" {
            break;
        }
        let val = v.trim();
        let canonical = match key.to_ascii_lowercase().as_str() {
            "quality" | "品质" | "品質" => Some("Quality"),
            "levelreq" | "level" | "等级" | "等級" => Some("Level"),
            "armour" | "护甲" | "護甲" => Some("Armour"),
            "evasion" | "evasion rating" | "闪避" | "闪避值" => Some("Evasion"),
            "energy shield" | "es" | "能量护盾" | "能量護盾" => Some("Energy Shield"),
            "ward" | "结界" => Some("Ward"),
            "block chance" | "格挡几率" => Some("Block Chance"),
            "spirit" | "精魂" => Some("Spirit"),
            _ => None,
        };
        if let Some(field) = canonical {
            let clean = val
                .trim_end_matches(" (augmented)")
                .trim_end_matches(" (已增强)")
                .trim();
            if field == "Quality" {
                let q = clean.trim_end_matches('%').parse::<i32>().unwrap_or(0);
                item.quality = q;
                item.panel_values.insert(field.to_string(), q.into());
            } else if field == "Level" {
                if let Ok(n) = clean.parse::<u32>() {
                    item.panel_values.insert(field.to_string(), n.into());
                }
            } else if !clean.is_empty() && clean.len() <= 65 {
                item.panel_values
                    .insert(field.to_string(), clean.to_string().into());
            }
        }
    }

    let mut implicit_count: usize = 0;
    let mut implicit_seen: usize = 0;
    let mut in_mods = false;

    for &line in tail {
        if let Some(rest) = line.strip_prefix("Item Level:") {
            item.ilvl = safe_int(Some(rest), 0).max(0) as u32;
            continue;
        }
        if let Some(rest) = line.strip_prefix("Sockets:") {
            item.sockets_total = socket_letter_re().find_iter(rest).count() as u32;
            continue;
        }
        if let Some(rest) = line.strip_prefix("Rune:") {
            let rn = rest.trim();
            if !rn.is_empty() {
                item.socketed_runes.push(rn.to_string());
            }
            continue;
        }
        if let Some(rest) = line.strip_prefix("Implicits:") {
            implicit_count = safe_int(Some(rest), 0).max(0) as usize;
            in_mods = true;
            continue;
        }
        if line == "Corrupted" || line == "已腐化" {
            item.corrupted = true;
            continue;
        }
        if pale && line.contains("{variant:") {
            let grp = pale_group_re().captures(line).map(|c| c[1].to_string());
            let var = pale_variant_re().captures(line).map(|c| c[1].to_string());
            match (grp, var) {
                (Some(g), Some(v)) => {
                    let sel = selected.get(&g).map(String::as_str).unwrap_or("");
                    if !v.split(',').any(|part| part == sel) {
                        continue;
                    }
                    in_mods = true;
                }
                _ => continue,
            }
        }
        if !in_mods {
            continue;
        }
        let is_rune = line.contains("{rune}");
        let is_desecrated = line.contains("{desecrated}");
        let is_enchant = line.contains("{enchant}")
            || line.starts_with("Allocates ")
            || line.starts_with("配置 ");
        let cleaned = resolve_pob_ranges(line);
        if cleaned.is_empty() {
            continue;
        }
        let in_implicit_zone = implicit_seen < implicit_count;
        if in_implicit_zone {
            implicit_seen += 1;
        }
        if cleaned.starts_with("Grants Skill:") || cleaned.starts_with("获得技能") {
            item.granted_skills.push(cleaned);
        } else if is_rune {
            item.rune_mods.push(cleaned);
        } else if is_enchant {
            item.enchants.push(cleaned);
        } else if in_implicit_zone {
            item.implicits.push(cleaned);
        } else if is_desecrated {
            item.desecrated.push(cleaned);
        } else {
            item.explicits.push(cleaned);
        }
    }

    if pale {
        for value in selected.values() {
            if value.len() <= 5 {
                if let Ok(idx1) = value.parse::<usize>() {
                    if idx1 >= 1 && idx1 <= variants.len() {
                        let affinity = &variants[idx1 - 1];
                        if affinity.ends_with(" Affinity") && affinity != "No Greater Affinity" {
                            if !item.explicits.iter().any(|l| l.contains(affinity)) {
                                item.explicits.push(format!("Grants {affinity}"));
                            }
                        }
                    }
                }
            }
        }
    }

    item
}

fn slot_map_pob(sname: &str) -> Option<&'static str> {
    match sname {
        "Weapon 1" => Some("Weapon"),
        "Weapon 2" => Some("Offhand"),
        "Weapon 1 Swap" => Some("Weapon2"),
        "Weapon 2 Swap" => Some("Offhand2"),
        "Weapon 1 Set 3" => Some("Weapon3"),
        "Weapon 2 Set 3" => Some("Offhand3"),
        "Helmet" => Some("Helm"),
        "Body Armour" => Some("BodyArmour"),
        "Gloves" => Some("Gloves"),
        "Boots" => Some("Boots"),
        "Amulet" => Some("Amulet"),
        "Ring 1" => Some("Ring"),
        "Ring 2" => Some("Ring2"),
        "Ring 3" => Some("Ring3"),
        "Belt" => Some("Belt"),
        _ => None,
    }
}

/// Detailed parsed build info returned alongside `BuildSnapshot` for callers needing
/// raw jewel/socket/squire details.
#[derive(Debug, Clone, PartialEq)]
pub struct PobBuildDetails {
    pub snapshot: BuildSnapshot,
    pub active_weapon_set: u8,
    pub stats_missing: bool,
    pub squire_items: Vec<BuildItem>,
    pub jewels: Vec<BuildItem>,
    pub passive_hashes: Vec<String>,
    pub weapon_set_1_hashes: Vec<String>,
    pub weapon_set_2_hashes: Vec<String>,
    pub weapon_set_3_hashes: Vec<String>,
}

/// Parse a PoB2 export code into a canonical `BuildSnapshot`.
pub fn parse_pob_code(code: &str, source_label: &str, source_key: &str) -> Result<BuildSnapshot> {
    let compact: String = code.chars().filter(|c| !c.is_whitespace()).collect();
    let xml = decode_pob_code(&compact)?;
    let key = if source_key.is_empty() {
        let digest = crate::pob::sha256::sha256_hex(compact.as_bytes());
        format!("pob:{}", &digest[..12])
    } else {
        source_key.to_string()
    };
    parse_pob_xml(&xml, source_label, &key)
}

/// Parse a PoB2 XML document into a canonical `BuildSnapshot`.
pub fn parse_pob_xml(
    xml_text: &str,
    source_label: &str,
    source_key: &str,
) -> Result<BuildSnapshot> {
    Ok(parse_pob_xml_detailed(xml_text, source_label, source_key)?.snapshot)
}

/// Parse a PoB2 XML document into `PobBuildDetails` + canonical `BuildSnapshot`.
pub fn parse_pob_xml_detailed(
    xml_text: &str,
    source_label: &str,
    source_key: &str,
) -> Result<PobBuildDetails> {
    validate_xml_security(xml_text)?;
    let root = XmlElement::parse(xml_text)?;
    let build_el = root
        .child("Build")
        .filter(|_| root.tag == "PathOfBuilding2" || root.tag == "PathOfBuilding")
        .ok_or_else(|| {
            CoreError::Codec(
                "Expected a PoB2 build document / 请选择有效的 PoB2 构筑文件".to_string(),
            )
        })?;

    let mut raw_stats: HashMap<String, f64> = HashMap::new();
    for ps in build_el.children_by_tag("PlayerStat") {
        if let Some(name) = ps.get_attr("stat").filter(|s| !s.is_empty()) {
            raw_stats.insert(name.to_string(), safe_float(ps.get_attr("value")));
        }
    }
    let stats_missing = raw_stats.is_empty();
    let stats_stale = stats_missing && build_el.get_attr("p2fStale") == Some("true");

    let char_level = safe_int(build_el.get_attr("level"), 0).max(0) as u32;
    let raw_asc = build_el.get_attr("ascendClassName").unwrap_or("");
    let ascendancy = if raw_asc.eq_ignore_ascii_case("none") {
        String::new()
    } else {
        raw_asc.to_string()
    };
    let class_name = build_el.get_attr("className").unwrap_or("").to_string();
    let char_name = build_el
        .get_attr("characterName")
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| {
            let label = if !ascendancy.is_empty() {
                &ascendancy
            } else if !class_name.is_empty() {
                &class_name
            } else {
                "PoB"
            };
            let lvl = if char_level > 0 {
                char_level.to_string()
            } else {
                "?".to_string()
            };
            format!("{label} Lv.{lvl}")
        });

    let items_el = root.child("Items");
    let active_item_set = items_el
        .and_then(|el| el.get_attr("activeItemSet"))
        .filter(|s| !s.is_empty())
        .unwrap_or("1");

    let mut raw_items_by_id: HashMap<String, String> = HashMap::new();
    let mut parsed_items_by_id: HashMap<String, ParsedPobItem> = HashMap::new();
    if let Some(ie) = items_el {
        for it in ie.children_by_tag("Item") {
            if let Some(iid) = it.get_attr("id").filter(|s| !s.is_empty()) {
                let raw = it.text();
                let parsed = parse_pob_item_text(&raw);
                raw_items_by_id.insert(iid.to_string(), raw);
                parsed_items_by_id.insert(iid.to_string(), parsed);
            }
        }
    }

    let make_build_item = |slot: String, item_id: &str, p: &ParsedPobItem, raw: &str| -> BuildItem {
        let mut mods = Vec::new();
        mods.extend(p.enchants.iter().cloned());
        mods.extend(p.implicits.iter().cloned());
        mods.extend(p.desecrated.iter().cloned());
        mods.extend(p.explicits.iter().cloned());
        BuildItem {
            slot,
            item_id: item_id.to_string(),
            name: p.name.clone(),
            base_type: p.base_type.clone(),
            rarity: p.rarity.clone(),
            raw_text: raw.to_string(),
            mods,
            slug: String::new(),
        }
    };

    let mut equipped: Vec<BuildItem> = Vec::new();
    let mut jewels: Vec<BuildItem> = Vec::new();
    let mut seen_jewel_ids: HashSet<String> = HashSet::new();
    let mut active_weapon_set: u8 = 1;

    if let Some(ie) = items_el {
        let target_parent = ie
            .children_by_tag("ItemSet")
            .into_iter()
            .find(|iset| iset.get_attr("id") == Some(active_item_set))
            .unwrap_or(ie);
        if let Some(ws) = target_parent.get_attr("weaponSet") {
            if ws == "2" || ws == "3" {
                active_weapon_set = ws.parse().unwrap_or(1);
            }
        }
        for sl in target_parent.children_by_tag("Slot") {
            let sname = sl.get_attr("name").unwrap_or("");
            let iid = sl.get_attr("itemId").filter(|s| !s.is_empty()).unwrap_or("0");
            if iid == "0" {
                continue;
            }
            let Some(p) = parsed_items_by_id.get(iid) else {
                continue;
            };
            let raw = raw_items_by_id.get(iid).map(String::as_str).unwrap_or("");
            if sname.starts_with("Jewel ") {
                seen_jewel_ids.insert(iid.to_string());
                jewels.push(make_build_item(sname.to_string(), iid, p, raw));
                continue;
            }
            let mapped = slot_map_pob(sname).or_else(|| {
                if sname.starts_with("Flask") || sname.starts_with("Charm") {
                    Some("Flask")
                } else {
                    None
                }
            });
            if let Some(ms) = mapped {
                equipped.push(make_build_item(ms.to_string(), iid, p, raw));
            }
        }
    }

    // Skills + Squire item set detection
    let mut skills: Vec<SkillGroup> = Vec::new();
    let mut squire_items: Vec<BuildItem> = Vec::new();
    let mut squire_text_lines: Vec<String> = Vec::new();
    let primary_index = main_group_number(Some(build_el)).saturating_sub(1);

    if let Some(skills_el) = root.child("Skills") {
        let active_ss_id = skills_el
            .get_attr("activeSkillSet")
            .filter(|s| !s.is_empty())
            .unwrap_or("1");
        let target_parent = skills_el
            .children_by_tag("SkillSet")
            .into_iter()
            .find(|ss| ss.get_attr("id") == Some(active_ss_id))
            .unwrap_or(skills_el);

        for (group_index, sk) in skill_groups(target_parent).into_iter().enumerate() {
            let group_enabled = !matches!(
                sk.get_attr("enabled")
                    .unwrap_or("true")
                    .trim()
                    .to_ascii_lowercase()
                    .as_str(),
                "false" | "0"
            );
            if !group_enabled {
                continue;
            }
            let (positions, _) = displayed_gems(
                sk,
                |gem| {
                    !matches!(
                        gem.get_attr("enabled")
                            .unwrap_or("true")
                            .trim()
                            .to_ascii_lowercase()
                            .as_str(),
                        "false" | "0"
                    )
                },
                None,
            );
            if positions.is_empty() {
                continue;
            }
            let gem_els = sk.children_by_tag("Gem");
            let main_g = gem_els[positions[0]];
            let is_squire = SQUIRE_SKILLS.contains(&main_g.get_attr("nameSpec").unwrap_or(""))
                || main_g.get_attr("skillId") == Some("SquireCompanionPlayer");
            if is_squire && squire_items.is_empty() {
                if let Some(ie) = items_el {
                    let ref_id = main_g
                        .get_attr("skillMinionItemSet")
                        .or_else(|| main_g.get_attr("skillMinionItemSetCalcs"));
                    let matches: Vec<&XmlElement> = ie
                        .children_by_tag("ItemSet")
                        .into_iter()
                        .filter(|g| g.get_attr("id") != Some(active_item_set))
                        .filter(|g| {
                            if let Some(r) = ref_id {
                                g.get_attr("id") == Some(r)
                            } else {
                                matches!(
                                    g.get_attr("title").unwrap_or("").trim().to_lowercase().as_str(),
                                    "squire" | "侍从" | "侍從"
                                )
                            }
                        })
                        .collect();
                    if matches.len() == 1 {
                        for sl in matches[0].children_by_tag("Slot") {
                            let sname = sl.get_attr("name").unwrap_or("");
                            let Some(key) = slot_map_pob(sname) else {
                                continue;
                            };
                            let iid = sl.get_attr("itemId").unwrap_or("0");
                            if let Some(p) = parsed_items_by_id.get(iid) {
                                let raw = raw_items_by_id.get(iid).map(String::as_str).unwrap_or("");
                                squire_items.push(make_build_item(key.to_string(), iid, p, raw));
                                squire_text_lines.push(format!("{key}: {}", raw.trim()));
                            }
                        }
                    }
                }
            }

            let gems: Vec<Gem> = positions
                .iter()
                .map(|&pos| {
                    let g = gem_els[pos];
                    let name_spec = g
                        .get_attr("nameSpec")
                        .filter(|s| !s.is_empty())
                        .or_else(|| g.get_attr("skillId").filter(|s| !s.is_empty()))
                        .unwrap_or("")
                        .to_string();
                    Gem {
                        name: name_spec.clone(),
                        name_en: name_spec,
                        skill_id: g.get_attr("skillId").unwrap_or("").to_string(),
                        gem_id: g.get_attr("gemId").unwrap_or("").to_string(),
                        level: safe_int(g.get_attr("level"), 0).max(0) as u32,
                        quality: safe_int(g.get_attr("quality"), 0).max(0) as u32,
                        enabled: true,
                        is_support: gem_is_support(g),
                        slug: String::new(),
                    }
                })
                .collect();

            skills.push(SkillGroup {
                label: sk.get_attr("label").unwrap_or("").to_string(),
                slot: sk
                    .get_attr("slot")
                    .and_then(slot_map_pob)
                    .unwrap_or("")
                    .to_string(),
                enabled: true,
                is_main: group_index == primary_index,
                read_only: crate::pob::fields::is_protected_group(sk),
                gems,
            });
        }
    }

    // Tree hashes, weapon sets, attribute overrides, and socketed jewels.
    let mut hashes: Vec<String> = Vec::new();
    let mut ws1_hashes: Vec<String> = Vec::new();
    let mut ws2_hashes: Vec<String> = Vec::new();
    let mut ws3_hashes: Vec<String> = Vec::new();
    let mut attr_choices: BTreeMap<String, String> = BTreeMap::new();

    if let Some(tree_el) = root.child("Tree") {
        let active_spec = safe_int(tree_el.get_attr("activeSpec"), 1);
        let specs = tree_el.children_by_tag("Spec");
        let spec = if active_spec >= 1 && (active_spec as usize) <= specs.len() {
            Some(specs[active_spec as usize - 1])
        } else {
            specs.first().copied()
        };
        if let Some(sp) = spec {
            for nid in sp.get_attr("nodes").unwrap_or("").split(',') {
                let nid = nid.trim();
                if !nid.is_empty() && nid.bytes().all(|b| b.is_ascii_digit()) {
                    hashes.push(nid.to_string());
                }
            }
            for (tag, target) in [
                ("WeaponSet1", &mut ws1_hashes),
                ("WeaponSet2", &mut ws2_hashes),
                ("WeaponSet3", &mut ws3_hashes),
            ] {
                if let Some(ws_el) = sp.child(tag) {
                    for nid in ws_el.get_attr("nodes").unwrap_or("").split(',') {
                        let nid = nid.trim();
                        if !nid.is_empty() && nid.bytes().all(|b| b.is_ascii_digit()) {
                            target.push(nid.to_string());
                            if !hashes.iter().any(|h| h == nid) {
                                hashes.push(nid.to_string());
                            }
                        }
                    }
                }
            }
            if let Some(overrides) = sp.child("Overrides") {
                for ao in overrides.children_by_tag("AttributeOverride") {
                    for attr in ["str", "dex", "int"] {
                        let key = format!("{attr}Nodes");
                        for nid in ao.get_attr(&key).unwrap_or("").split(',') {
                            let nid = nid.trim();
                            if !nid.is_empty() && nid.bytes().all(|b| b.is_ascii_digit()) {
                                attr_choices.insert(nid.to_string(), attr.to_string());
                            }
                        }
                    }
                }
            }
            if let Some(socks_el) = sp.child("Sockets") {
                for sock in socks_el.children_by_tag("Socket") {
                    let iid = sock
                        .get_attr("itemId")
                        .filter(|s| !s.is_empty())
                        .unwrap_or("0");
                    let nid = sock.get_attr("nodeId").unwrap_or("");
                    if iid == "0" || seen_jewel_ids.contains(iid) {
                        continue;
                    }
                    let Some(p) = parsed_items_by_id.get(iid) else {
                        continue;
                    };
                    seen_jewel_ids.insert(iid.to_string());
                    let raw = raw_items_by_id.get(iid).map(String::as_str).unwrap_or("");
                    let socket_label = if nid.is_empty() {
                        "珠宝槽".to_string()
                    } else {
                        format!("珠宝槽 #{nid}")
                    };
                    jewels.push(make_build_item(socket_label, iid, p, raw));
                }
            }
        }
    }

    if active_weapon_set == 1 {
        let has_main = equipped
            .iter()
            .any(|it| it.slot == "Weapon" || it.slot == "Offhand");
        if !has_main {
            for num in [2u8, 3u8] {
                let w = format!("Weapon{num}");
                let o = format!("Offhand{num}");
                if equipped.iter().any(|it| it.slot == w || it.slot == o) {
                    active_weapon_set = num;
                    break;
                }
            }
        }
    }

    let mut stats: BTreeMap<String, serde_json::Value> = BTreeMap::new();
    if !stats_missing {
        let get = |k: &str| raw_stats.get(k).copied().unwrap_or(0.0);
        let dps_val = raw_stats
            .get("FullDPS")
            .copied()
            .filter(|&v| v != 0.0)
            .or_else(|| raw_stats.get("CombinedDPS").copied().filter(|&v| v != 0.0))
            .or_else(|| raw_stats.get("TotalDPS").copied().filter(|&v| v != 0.0))
            .or_else(|| raw_stats.get("AverageDamage").copied().filter(|&v| v != 0.0))
            .unwrap_or(0.0);
        stats.insert("life".to_string(), (get("Life") as i64).into());
        stats.insert(
            "energy_shield".to_string(),
            (get("EnergyShield") as i64).into(),
        );
        stats.insert("mana".to_string(), (get("Mana") as i64).into());
        stats.insert("spirit".to_string(), (get("Spirit") as i64).into());
        stats.insert("strength".to_string(), (get("Str") as i64).into());
        stats.insert("dexterity".to_string(), (get("Dex") as i64).into());
        stats.insert("intelligence".to_string(), (get("Int") as i64).into());
        stats.insert("armour".to_string(), (get("Armour") as i64).into());
        stats.insert(
            "phys_reduction".to_string(),
            (get("PhysicalDamageReduction") as i64).into(),
        );
        stats.insert("evasion".to_string(), (get("Evasion") as i64).into());
        stats.insert(
            "evasion_chance".to_string(),
            (get("EvadeChance") as i64).into(),
        );
        let block = raw_stats
            .get("EffectiveBlockChance")
            .copied()
            .unwrap_or_else(|| get("BlockChance"));
        stats.insert("block_chance".to_string(), (block as i64).into());
        stats.insert("fire_res".to_string(), (get("FireResist") as i64).into());
        stats.insert("cold_res".to_string(), (get("ColdResist") as i64).into());
        stats.insert(
            "lightning_res".to_string(),
            (get("LightningResist") as i64).into(),
        );
        stats.insert("chaos_res".to_string(), (get("ChaosResist") as i64).into());
        let ms = raw_stats
            .get("EffectiveMovementSpeedMod")
            .copied()
            .unwrap_or(1.0);
        stats.insert("movement_speed".to_string(), ((ms * 100.0) as i64).into());
        stats.insert("dps".to_string(), (dps_val as i64).into());
        stats.insert("ehp".to_string(), (get("TotalEHP") as i64).into());
    }

    let resolved_key = if source_key.is_empty() {
        format!("pob-xml:{}", crate::pob::sha256::sha256_hex(xml_text.as_bytes()))
    } else {
        source_key.to_string()
    };
    let _ = resolved_key;

    let tree_build = if !hashes.is_empty() {
        Some(TreePlan {
            name: char_name.clone(),
            class: class_name.clone(),
            class_key: class_name.clone(),
            ascendancy: ascendancy.clone(),
            passives: hashes.clone(),
            weapon_set_1: ws1_hashes.clone(),
            weapon_set_2: ws2_hashes.clone(),
            weapon_set_3: ws3_hashes.clone(),
            attr_choices,
            ..Default::default()
        })
    } else {
        None
    };

    let squire_text = if !squire_text_lines.is_empty() {
        Some(squire_text_lines.join("\n\n"))
    } else {
        None
    };

    let snapshot = BuildSnapshot {
        source: "pob".to_string(),
        source_label: source_label.to_string(),
        character_name: char_name,
        class_name,
        ascendancy,
        level: char_level,
        stats,
        stats_stale,
        items: equipped,
        skills,
        tree_build,
        squire_text,
        warnings: Vec::new(),
    };

    Ok(PobBuildDetails {
        snapshot,
        active_weapon_set,
        stats_missing,
        squire_items,
        jewels,
        passive_hashes: hashes,
        weapon_set_1_hashes: ws1_hashes,
        weapon_set_2_hashes: ws2_hashes,
        weapon_set_3_hashes: ws3_hashes,
    })
}
