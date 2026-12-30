//! Read-only bilingual equipment & crafting modifier catalog for the PoB2 editor.
//!
//! Mirrors upstream `pob_item_catalog.py`, backed directly by the compiled DataPack.

use std::collections::{HashMap, HashSet, VecDeque};
use std::str::FromStr;
use std::sync::OnceLock;

use regex::Regex;
use rust_decimal::{Decimal, RoundingStrategy};
use serde::{Deserialize, Serialize};

use crate::datapack::DataPack;
use crate::model::Lang;
use crate::pob::parser::ParsedPobItem;
use crate::{CoreError, Result};

const PAGE_SIZE: usize = 50;
const ATTRIBUTE_BASES: &[&str] = &["护甲", "头盔", "手套", "鞋子"];

fn internal_line_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)^(?:local .*hidden|unique id:|source:|https?://|[-=]{3,})").unwrap()
    })
}

fn slot_suffix_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r" (?:Swap|Set 3)$").unwrap())
}

fn slot_num_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^(Ring|Charm|Flask)\s*\d+$").unwrap())
}

fn numeric_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\d+(?:\.\d+)?").unwrap())
}

fn roll_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\((-?\d+(?:\.\d+)?)[—–](-?\d+(?:\.\d+)?)\)").unwrap())
}

fn slot_types(slot: &str) -> Option<&'static [&'static str]> {
    match slot {
        "Body Armour" => Some(&["护甲"]),
        "Helmet" => Some(&["头盔"]),
        "Gloves" => Some(&["手套"]),
        "Boots" => Some(&["鞋子"]),
        "Belt" => Some(&["腰带"]),
        "Ring" => Some(&["戒指"]),
        "Amulet" => Some(&["项链"]),
        "Charm" => Some(&["咒符"]),
        "Flask" => Some(&["生命药剂", "魔力药剂"]),
        "Jewel" => Some(&["珠宝"]),
        "Coin" => Some(&[]),
        _ => None,
    }
}

fn slot_key(slot: &str) -> Result<String> {
    let trimmed = slot.trim();
    if trimmed.is_empty() {
        return Err(CoreError::InvalidInput("装备栏位无效。".to_string()));
    }
    if trimmed.starts_with("socket:") {
        return Ok("Jewel".to_string());
    }
    let key = slot_suffix_re().replace(trimmed, "");
    let key = slot_num_re().replace(&key, "$1").into_owned();
    if slot_types(&key).is_some() || key == "Weapon 1" || key == "Weapon 2" {
        Ok(key)
    } else {
        Err(CoreError::InvalidInput("装备栏位无效。".to_string()))
    }
}

fn visible_lines(lines: &[String]) -> Vec<String> {
    lines
        .iter()
        .filter(|l| !internal_line_re().is_match(l))
        .cloned()
        .collect()
}

fn get_str(v: &serde_json::Value, key: &str) -> String {
    v.get(key)
        .and_then(|x| x.as_str())
        .map(str::trim)
        .unwrap_or("")
        .to_string()
}

fn get_strings(v: &serde_json::Value, key: &str) -> Vec<String> {
    v.get(key)
        .and_then(|x| x.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|x| x.as_str().map(str::trim).filter(|s| !s.is_empty()))
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

fn mod_category(row: &serde_json::Value, valid: &HashSet<String>) -> String {
    let mut category = get_str(row, "category");
    if ATTRIBUTE_BASES.contains(&category.as_str()) {
        let mut attrs = Vec::new();
        for name in ["str", "dex", "int"] {
            let k = format!("req_{name}");
            if let Some(n) = row.get(&k).and_then(|x| x.as_f64()) {
                if n > 0.0 {
                    attrs.push(name);
                }
            }
        }
        if !attrs.is_empty() {
            category = format!("{category}({})", attrs.join("_"));
        }
    }
    if valid.contains(&category) {
        category
    } else {
        String::new()
    }
}

fn mod_id(row: &serde_json::Value) -> String {
    let side = match get_str(row, "affix_type").as_str() {
        "前缀" | "Prefix" => "prefix",
        "后缀" | "Suffix" => "suffix",
        _ => "",
    };
    let level = row.get("level").cloned().unwrap_or(serde_json::Value::Null);
    let weight = row.get("weight").cloned().unwrap_or(serde_json::Value::Null);
    let families = get_strings(row, "mod_family");
    let payload = serde_json::to_string(&serde_json::json!([
        get_str(row, "category_slug"),
        get_str(row, "source_key"),
        side,
        level,
        families,
        weight,
        get_str(row, "text"),
    ]))
    .unwrap_or_default();
    let hex = crate::pob::sha256::sha256_hex(payload.as_bytes());
    format!("m_{}", &hex[..16])
}

fn unique_item_id(kind: &str, slug: &str, category_slug: &str, used: &mut HashSet<String>) -> String {
    let mut candidate = slug.to_string();
    if used.contains(&candidate) {
        candidate = if !category_slug.is_empty() {
            format!("{slug}~{category_slug}")
        } else {
            format!("{slug}~{kind}")
        };
    }
    let base = candidate.clone();
    let mut suffix = 2u32;
    while used.contains(&candidate) {
        candidate = format!("{base}~{suffix}");
        suffix += 1;
    }
    used.insert(candidate.clone());
    candidate
}

#[derive(Debug, Clone)]
pub struct CatalogItem {
    pub id: String,
    pub name: String,
    pub en: String,
    pub base: String,
    pub base_en: String,
    pub category: String,
    pub group: String,
    pub unique: bool,
    pub icon: String,
    pub requirements: String,
    pub requirements_en: String,
    pub implicit_en: Vec<String>,
    pub explicit_en: Vec<String>,
    pub description: Vec<String>,
    pub description_en: Vec<String>,
    pub english_complete: bool,
    pub mod_category: String,
}

#[derive(Debug, Clone)]
pub struct CatalogMod {
    pub id: String,
    pub text: String,
    pub en: String,
    pub side: String,
    pub level: i64,
    pub category: String,
    pub families: Vec<String>,
}

/// Loaded read-only equipment & modifier catalog built from a `DataPack`.
#[derive(Debug, Clone)]
pub struct ItemCatalog {
    pub items: Vec<CatalogItem>,
    pub mods: Vec<CatalogMod>,
    bases_by_en: HashMap<String, usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ItemSearchEntry {
    pub id: String,
    pub name: String,
    pub base: String,
    pub rarity: String,
    pub icon: String,
    pub description: Vec<String>,
    pub requirements: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ItemSearchPage {
    pub items: Vec<ItemSearchEntry>,
    pub more: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModSearchEntry {
    pub id: String,
    pub text: String,
    pub side: String,
    pub level: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModSearchPage {
    pub items: Vec<ModSearchEntry>,
    pub more: bool,
}

fn fits_slot(slot: &str, item: &CatalogItem) -> bool {
    if slot == "Weapon 1" {
        return matches!(item.group.as_str(), "单手武器" | "双手武器");
    }
    if slot == "Weapon 2" {
        return matches!(item.group.as_str(), "单手武器" | "副手");
    }
    slot_types(slot).is_some_and(|allowed| allowed.contains(&item.category.as_str()))
}

fn roll_text(text: &str, ratio: i64) -> String {
    roll_re()
        .replace_all(text, |caps: &regex::Captures<'_>| {
            let lo_s = &caps[1];
            let hi_s = &caps[2];
            let (Ok(lo), Ok(hi)) = (Decimal::from_str(lo_s), Decimal::from_str(hi_s)) else {
                return caps[0].to_string();
            };
            let places = lo_s
                .split_once('.')
                .map(|(_, f)| f.len())
                .unwrap_or(0)
                .max(hi_s.split_once('.').map(|(_, f)| f.len()).unwrap_or(0)) as u32;
            let val = lo + (hi - lo) * Decimal::from(ratio) / Decimal::from(100);
            let rounded = val.round_dp_with_strategy(places, RoundingStrategy::MidpointNearestEven);
            format!("{rounded:.prec$}", prec = places as usize)
        })
        .into_owned()
}

fn load_lang_rows(pack: &DataPack, lang: Lang, entity_type: &str) -> Result<Vec<serde_json::Value>> {
    if !pack.has_lang(lang) {
        return Ok(Vec::new());
    }
    pack.with_conn(Some(lang), |conn| {
        let mut stmt = conn.prepare_cached(
            "SELECT payload_json FROM lang.i18n_records WHERE entity_type = ?1 ORDER BY rowid",
        )?;
        let rows = stmt.query_map([entity_type], |row| row.get::<_, String>(0))?;
        let mut out = Vec::new();
        for r in rows {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&r?) {
                out.push(v);
            }
        }
        Ok(out)
    })
}

impl ItemCatalog {
    /// Load the full equipment & modifier catalog from `pack`.
    pub fn load(pack: &DataPack) -> Result<Self> {
        let zh_bases = load_lang_rows(pack, Lang::Zh, "base")?;
        let en_bases = load_lang_rows(pack, Lang::En, "base")?;
        let zh_uniques = load_lang_rows(pack, Lang::Zh, "unique")?;
        let en_uniques = load_lang_rows(pack, Lang::En, "unique")?;
        let zh_mods = load_lang_rows(pack, Lang::Zh, "mod")?;
        let en_mods = load_lang_rows(pack, Lang::En, "mod")?;

        let normal_zh: Vec<&serde_json::Value> = zh_mods
            .iter()
            .filter(|r| get_str(r, "source") == "基础" && get_str(r, "source_key") == "normal")
            .collect();
        let valid_categories: HashSet<String> =
            normal_zh.iter().map(|r| get_str(r, "category")).collect();

        // Pair bases by (slug, name_en, category_slug).
        let mut en_base_idx: HashMap<(String, String, String), VecDeque<&serde_json::Value>> =
            HashMap::new();
        for row in &en_bases {
            let key = (
                get_str(row, "slug"),
                get_str(row, "name_en"),
                get_str(row, "category_slug"),
            );
            en_base_idx.entry(key).or_default().push_back(row);
        }
        let mut paired_bases: Vec<(&serde_json::Value, Option<&serde_json::Value>)> =
            Vec::with_capacity(zh_bases.len());
        let mut en_base_by_name: HashMap<String, &serde_json::Value> = HashMap::new();
        let mut zh_base_by_name: HashMap<String, &serde_json::Value> = HashMap::new();
        let mut ambiguous_names: HashSet<String> = HashSet::new();

        for row in &en_bases {
            let n = get_str(row, "name_en");
            if !n.is_empty() {
                en_base_by_name.insert(n, row);
            }
        }
        for row in &zh_bases {
            let key = (
                get_str(row, "slug"),
                get_str(row, "name_en"),
                get_str(row, "category_slug"),
            );
            let en = en_base_idx.get_mut(&key).and_then(VecDeque::pop_front);
            let en_name = en.map(|e| get_str(e, "name_en")).unwrap_or_default();
            if !en_name.is_empty() {
                if zh_base_by_name.contains_key(&en_name) {
                    ambiguous_names.insert(en_name);
                } else {
                    zh_base_by_name.insert(en_name, row);
                }
            }
            paired_bases.push((row, en));
        }
        for name in ambiguous_names {
            zh_base_by_name.remove(&name);
        }

        let mut items = Vec::new();
        let mut used = HashSet::new();
        let mut bases_by_en = HashMap::new();

        for (zh, en_opt) in paired_bases {
            let en = en_opt.unwrap_or(&serde_json::Value::Null);
            let english = {
                let s = get_str(en, "name_en");
                if s.is_empty() {
                    get_str(zh, "name_en")
                } else {
                    s
                }
            };
            let props = get_strings(zh, "properties");
            let props_en = get_strings(en, "properties");
            let imp = get_strings(zh, "implicits");
            let imp_en = get_strings(en, "implicits");
            let exp = get_strings(zh, "explicits");
            let exp_en = get_strings(en, "explicits");
            let mut desc = props.clone();
            desc.extend(imp.clone());
            desc.extend(exp.clone());
            let mut desc_en = props_en.clone();
            desc_en.extend(imp_en.clone());
            desc_en.extend(exp_en.clone());
            let id = unique_item_id(
                "base",
                &get_str(zh, "slug"),
                &get_str(zh, "category_slug"),
                &mut used,
            );
            let english_complete = !english.is_empty()
                && (exp.is_empty() || !exp_en.is_empty())
                && (imp.is_empty() || !imp_en.is_empty())
                && (props.is_empty() || !props_en.is_empty());
            if !english.is_empty() {
                bases_by_en.entry(english.to_lowercase()).or_insert(items.len());
            }
            items.push(CatalogItem {
                id,
                name: get_str(zh, "name"),
                en: english.clone(),
                base: get_str(zh, "name"),
                base_en: english,
                category: get_str(zh, "category"),
                group: get_str(zh, "group"),
                unique: false,
                icon: get_str(zh, "image_file"),
                requirements: get_str(zh, "requirements"),
                requirements_en: get_str(en, "requirements"),
                implicit_en: visible_lines(&imp_en),
                explicit_en: visible_lines(&exp_en),
                description: visible_lines(&desc),
                description_en: visible_lines(&desc_en),
                english_complete,
                mod_category: mod_category(zh, &valid_categories),
            });
        }

        // Pair uniques by unique slug match.
        let mut en_uniq_idx: HashMap<String, Vec<&serde_json::Value>> = HashMap::new();
        for row in &en_uniques {
            en_uniq_idx
                .entry(get_str(row, "slug"))
                .or_default()
                .push(row);
        }
        for zh in &zh_uniques {
            let slug = get_str(zh, "slug");
            let en = en_uniq_idx
                .get(&slug)
                .filter(|m| m.len() == 1)
                .map(|m| m[0])
                .unwrap_or(&serde_json::Value::Null);
            let en_base_name = get_str(en, "base_type");
            let (zh_base, en_base) = match (
                zh_base_by_name.get(&en_base_name).copied(),
                en_base_by_name.get(&en_base_name).copied(),
            ) {
                (Some(zb), Some(eb))
                    if get_str(zb, "category_slug") == get_str(eb, "category_slug") =>
                {
                    (Some(zb), Some(eb))
                }
                _ => (None, None),
            };
            let english = get_str(en, "name");
            let exp = get_strings(zh, "explicit_mods");
            let exp_en = get_strings(en, "explicit_mods");
            let imp = get_strings(zh, "implicit_mods");
            let imp_en = get_strings(en, "implicit_mods");
            let props = zh_base.map(|b| get_strings(b, "properties")).unwrap_or_default();
            let props_en = en_base.map(|b| get_strings(b, "properties")).unwrap_or_default();
            let mut desc = props.clone();
            desc.extend(imp.clone());
            desc.extend(exp.clone());
            let mut desc_en = props_en.clone();
            desc_en.extend(imp_en.clone());
            desc_en.extend(exp_en.clone());
            let id = unique_item_id("unique", &slug, "", &mut used);
            let english_complete = !english.is_empty()
                && !en_base_name.is_empty()
                && (exp.is_empty() || !exp_en.is_empty())
                && (imp.is_empty() || !imp_en.is_empty())
                && (props.is_empty() || !props_en.is_empty());
            items.push(CatalogItem {
                id,
                name: get_str(zh, "name"),
                en: english,
                base: get_str(zh, "base_type"),
                base_en: en_base_name,
                category: zh_base
                    .map(|b| get_str(b, "category"))
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| get_str(zh, "item_class")),
                group: zh_base.map(|b| get_str(b, "group")).unwrap_or_default(),
                unique: true,
                icon: get_str(zh, "image_file"),
                requirements: get_str(zh, "requirements"),
                requirements_en: get_str(en, "requirements"),
                implicit_en: visible_lines(&imp_en),
                explicit_en: visible_lines(&exp_en),
                description: visible_lines(&desc),
                description_en: visible_lines(&desc_en),
                english_complete,
                mod_category: zh_base
                    .map(|b| mod_category(b, &valid_categories))
                    .unwrap_or_default(),
            });
        }

        // Pair normal mods by exact key (with numbers, then without numbers).
        let mod_key = |row: &serde_json::Value, with_nums: bool| -> String {
            let side = match get_str(row, "affix_type").as_str() {
                "前綴" | "前缀" | "Prefix" => "Prefix",
                "後綴" | "后缀" | "Suffix" => "Suffix",
                other => other,
            }
            .to_string();
            let nums: Vec<String> = if with_nums {
                numeric_re()
                    .find_iter(&get_str(row, "text"))
                    .map(|m| m.as_str().to_string())
                    .collect()
            } else {
                Vec::new()
            };
            format!(
                "{}|{}|{}|{}|{:?}|{}|{:?}",
                get_str(row, "category_slug"),
                get_str(row, "source_key"),
                side,
                row.get("level").and_then(|v| v.as_i64()).unwrap_or(0),
                get_strings(row, "mod_family"),
                row.get("weight").and_then(|v| v.as_i64()).unwrap_or(0),
                nums
            )
        };

        let mut remaining_en: Vec<&serde_json::Value> = en_mods
            .iter()
            .filter(|r| get_str(r, "source") == "Base" && get_str(r, "source_key") == "normal")
            .collect();
        let mut unmatched_zh = normal_zh;
        let mut paired_mods: Vec<(&serde_json::Value, Option<&serde_json::Value>)> = Vec::new();
        for with_nums in [true, false] {
            let mut idx: HashMap<String, VecDeque<&serde_json::Value>> = HashMap::new();
            for row in remaining_en {
                idx.entry(mod_key(row, with_nums)).or_default().push_back(row);
            }
            let mut next_zh = Vec::new();
            for row in unmatched_zh {
                if let Some(en) = idx.get_mut(&mod_key(row, with_nums)).and_then(VecDeque::pop_front) {
                    paired_mods.push((row, Some(en)));
                } else {
                    next_zh.push(row);
                }
            }
            unmatched_zh = next_zh;
            remaining_en = idx.into_values().flatten().collect();
        }
        let mut mods = Vec::with_capacity(paired_mods.len() + unmatched_zh.len());
        for zh in unmatched_zh {
            paired_mods.push((zh, None));
        }
        for (zh, en_opt) in paired_mods {
            let side = match get_str(zh, "affix_type").as_str() {
                "前缀" | "Prefix" => "prefix",
                "后缀" | "Suffix" => "suffix",
                _ => "",
            }
            .to_string();
            mods.push(CatalogMod {
                id: mod_id(zh),
                text: get_str(zh, "text"),
                en: en_opt.map(|e| get_str(e, "text")).unwrap_or_default(),
                side,
                level: zh.get("level").and_then(|v| v.as_i64()).unwrap_or(0),
                category: get_str(zh, "category"),
                families: get_strings(zh, "mod_family"),
            });
        }

        Ok(Self {
            items,
            mods,
            bases_by_en,
        })
    }

    pub fn spare_fits(&self, slot: &str, item: &ParsedPobItem) -> bool {
        let Ok(key) = slot_key(slot) else {
            return false;
        };
        let Some(&idx) = self.bases_by_en.get(&item.base_type.to_lowercase()) else {
            return false;
        };
        fits_slot(&key, &self.items[idx])
    }

    fn resolve_item(&self, slot: &str, item_id: &str) -> Result<&CatalogItem> {
        if item_id.is_empty() {
            return Err(CoreError::InvalidInput("物品无效。".to_string()));
        }
        let item = self
            .items
            .iter()
            .find(|c| c.id == item_id)
            .ok_or_else(|| CoreError::InvalidInput("物品不存在。".to_string()))?;
        if !fits_slot(slot, item) {
            return Err(CoreError::InvalidInput("物品不适合该装备栏位。".to_string()));
        }
        Ok(item)
    }

    pub fn search(
        &self,
        slot: &str,
        query: &str,
        rarity: &str,
        offset: usize,
        lang: Lang,
    ) -> Result<ItemSearchPage> {
        let key = slot_key(slot)?;
        if !matches!(rarity, "all" | "base" | "unique") {
            return Err(CoreError::InvalidInput("品质条件无效。".to_string()));
        }
        let q = query.trim().to_lowercase();
        let mut matches: Vec<&CatalogItem> = self
            .items
            .iter()
            .filter(|it| fits_slot(&key, it))
            .filter(|it| rarity == "all" || it.unique == (rarity == "unique"))
            .filter(|it| lang != Lang::En || it.english_complete)
            .filter(|it| {
                if q.is_empty() {
                    return true;
                }
                let desc = if lang == Lang::En {
                    &it.description_en
                } else {
                    &it.description
                };
                [&it.name, &it.en, &it.base, &it.base_en]
                    .iter()
                    .any(|s| s.to_lowercase().contains(&q))
                    || desc.iter().any(|s| s.to_lowercase().contains(&q))
            })
            .collect();
        matches.sort_by(|a, b| {
            (!a.unique)
                .cmp(&(!b.unique))
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
                .then_with(|| a.id.cmp(&b.id))
        });
        let end = (offset + PAGE_SIZE).min(matches.len());
        let page = if offset < matches.len() {
            matches[offset..end]
                .iter()
                .map(|it| ItemSearchEntry {
                    id: it.id.clone(),
                    name: if lang == Lang::En {
                        it.en.clone()
                    } else {
                        it.name.clone()
                    },
                    base: if lang == Lang::En {
                        it.base_en.clone()
                    } else {
                        it.base.clone()
                    },
                    rarity: if it.unique { "unique" } else { "base" }.to_string(),
                    icon: it.icon.clone(),
                    description: if lang == Lang::En {
                        it.description_en.clone()
                    } else {
                        it.description.clone()
                    },
                    requirements: if lang == Lang::En {
                        it.requirements_en.clone()
                    } else {
                        it.requirements.clone()
                    },
                })
                .collect()
        } else {
            Vec::new()
        };
        Ok(ItemSearchPage {
            more: end < matches.len(),
            items: page,
        })
    }

    pub fn list_modifiers(
        &self,
        slot: &str,
        item_id: &str,
        query: &str,
        offset: usize,
        lang: Lang,
    ) -> Result<ModSearchPage> {
        let key = slot_key(slot)?;
        let chosen = self.resolve_item(&key, item_id)?;
        let q = query.trim().to_lowercase();
        let mut matches: Vec<(&CatalogMod, String)> = Vec::new();
        if !chosen.unique && !chosen.mod_category.is_empty() {
            for m in &self.mods {
                if m.category != chosen.mod_category
                    || (m.side != "prefix" && m.side != "suffix")
                {
                    continue;
                }
                if lang == Lang::En && m.en.is_empty() {
                    continue;
                }
                let text = if lang == Lang::Zh { &m.text } else { &m.en };
                if q.is_empty() || text.to_lowercase().contains(&q) {
                    matches.push((m, text.clone()));
                }
            }
        }
        matches.sort_by(|a, b| {
            a.0.level
                .cmp(&b.0.level)
                .then_with(|| a.0.side.cmp(&b.0.side))
                .then_with(|| a.1.to_lowercase().cmp(&b.1.to_lowercase()))
                .then_with(|| a.0.id.cmp(&b.0.id))
        });
        let end = (offset + PAGE_SIZE).min(matches.len());
        let items = if offset < matches.len() {
            matches[offset..end]
                .iter()
                .map(|(m, text)| ModSearchEntry {
                    id: m.id.clone(),
                    text: text.clone(),
                    side: m.side.clone(),
                    level: m.level,
                })
                .collect()
        } else {
            Vec::new()
        };
        Ok(ModSearchPage {
            more: end < matches.len(),
            items,
        })
    }

    pub fn make_item(
        &self,
        slot: &str,
        item_id: &str,
        ilvl: i64,
        roll: i64,
        mod_ids: &[String],
    ) -> Result<String> {
        let key = slot_key(slot)?;
        let chosen = self.resolve_item(&key, item_id)?;
        if !(1..=100).contains(&ilvl) {
            return Err(CoreError::InvalidInput("物品等级应为 1–100。".to_string()));
        }
        if !(0..=100).contains(&roll) {
            return Err(CoreError::InvalidInput("词缀取值无效。".to_string()));
        }
        if chosen.unique && !mod_ids.is_empty() {
            return Err(CoreError::InvalidInput("暗金不能添加普通前后缀。".to_string()));
        }
        if !chosen.english_complete {
            return Err(CoreError::InvalidInput(
                "This item cannot be equipped from the local atlas / 本地图鉴数据不完整，无法装备此物品"
                    .to_string(),
            ));
        }

        let index: HashMap<&str, &CatalogMod> =
            self.mods.iter().map(|m| (m.id.as_str(), m)).collect();
        let mut selected: Vec<&CatalogMod> = Vec::new();
        let mut seen_families: HashSet<&str> = HashSet::new();
        let mut prefix_count = 0usize;
        let mut suffix_count = 0usize;
        for mid in mod_ids {
            let Some(&m) = index.get(mid.as_str()) else {
                return Err(CoreError::InvalidInput(
                    "词缀不存在、类别不符或物品等级不足。".to_string(),
                ));
            };
            if m.en.is_empty() || m.category != chosen.mod_category || m.level > ilvl {
                return Err(CoreError::InvalidInput(
                    "词缀不存在、类别不符或物品等级不足。".to_string(),
                ));
            }
            match m.side.as_str() {
                "prefix" => prefix_count += 1,
                "suffix" => suffix_count += 1,
                _ => {}
            }
            if prefix_count > 3 || suffix_count > 3 {
                return Err(CoreError::InvalidInput("同类词缀不能超过三条。".to_string()));
            }
            if m.families.iter().any(|f| seen_families.contains(f.as_str())) {
                return Err(CoreError::InvalidInput("同族词缀互斥。".to_string()));
            }
            for f in &m.families {
                seen_families.insert(f.as_str());
            }
            selected.push(m);
        }

        let rarity = if chosen.unique {
            "UNIQUE"
        } else if !selected.is_empty() {
            "RARE"
        } else {
            "NORMAL"
        };
        let mut lines = vec![format!("Rarity: {rarity}")];
        if chosen.unique {
            lines.push(chosen.en.clone());
        } else if !selected.is_empty() {
            lines.push("Foundry Draft".to_string());
        }
        lines.push(chosen.base_en.clone());
        lines.push(format!("Item Level: {ilvl}"));
        lines.push(format!("Implicits: {}", chosen.implicit_en.len()));
        for l in chosen.implicit_en.iter().chain(chosen.explicit_en.iter()) {
            lines.push(roll_text(l, roll));
        }
        for m in selected {
            lines.push(roll_text(&m.en, roll));
        }
        Ok(lines.join("\n"))
    }
}

/// Load the equipment & modifier catalog lazily cached on `DataPack` (zero-copy `Arc`).
pub fn load_item_catalog_cached(pack: &DataPack) -> Result<std::sync::Arc<ItemCatalog>> {
    pack.get_or_try_init_pob_item_catalog(|| ItemCatalog::load(pack))
}

/// Check if a saved PoB item fits `slot` using the DataPack's base catalog.
pub fn spare_fits(pack: &DataPack, slot: &str, item: &ParsedPobItem) -> Result<bool> {
    Ok(load_item_catalog_cached(pack)?.spare_fits(slot, item))
}

/// Search selectable items from the DataPack.
pub fn search_items(
    pack: &DataPack,
    slot: &str,
    query: &str,
    rarity: &str,
    offset: usize,
    lang: Lang,
) -> Result<ItemSearchPage> {
    load_item_catalog_cached(pack)?.search(slot, query, rarity, offset, lang)
}

/// List compatible crafting modifiers for an item from the DataPack.
pub fn list_modifiers(
    pack: &DataPack,
    slot: &str,
    item_id: &str,
    query: &str,
    offset: usize,
    lang: Lang,
) -> Result<ModSearchPage> {
    load_item_catalog_cached(pack)?.list_modifiers(slot, item_id, query, offset, lang)
}

/// Construct native PoB2 item text for an item/mod combination from the DataPack.
pub fn make_item(
    pack: &DataPack,
    slot: &str,
    item_id: &str,
    ilvl: i64,
    roll: i64,
    mod_ids: &[String],
) -> Result<String> {
    load_item_catalog_cached(pack)?.make_item(slot, item_id, ilvl, roll, mod_ids)
}
