//! Pure stateless PoB2 card editor (`execute_edit`).
//!
//! Zero SQLite user-store, zero undo stack coupling. Takes a PoB2 export code,
//! an `EditOp`, a read-only `DataPack`, and a `Lang`, and returns
//! `{ new_code, state, diff, snapshot, changed }`.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::OnceLock;

use regex::Regex;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::datapack::DataPack;
use crate::model::{BuildSnapshot, DiffEntry, Lang, TreePlan};
use crate::pob::codec::{decode_pob_code, encode_pob_document};
use crate::pob::fields::{
    apply, apply_gem_batch, apply_skill_group, fields, re_equip, spares, FieldOp, GemEdit,
    ResolvedGemAttrs, SkillGroupField, SkillGroupOp,
};
use crate::pob::item_builder::load_item_catalog_cached;
use crate::pob::item_values::{edit_item, load_translator_cached, ValueChange};
use crate::pob::parser::{parse_pob_item_text, parse_pob_xml_detailed};
use crate::pob::tree_write::apply_tree_with_pack;
use crate::pob::xml_dom::{XmlDocument, XmlElement};
use crate::{CoreError, Result};

fn tag_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\{[^}]*\}").unwrap())
}

fn hidden_item_header_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)^(?:Unique ID|Source|Rarity):").unwrap())
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct SlotView {
    pub name: String,
    pub filled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct BuildFieldsView {
    pub level: u32,
    pub slots: Vec<SlotView>,
    pub groups: Vec<SkillGroupField>,
}

/// Pure stateless edit command mirroring upstream `pob_card_edit._apply_command`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum EditOp {
    Level {
        level: i64,
    },
    Item {
        slot: String,
        item: String,
    },
    ReplaceItem {
        slot: String,
        item: String,
    },
    Gem {
        group: usize,
        gem: usize,
        level: i64,
        quality: i64,
        enabled: bool,
    },
    GemValues {
        changes: Vec<GemEdit>,
    },
    ReplaceGem {
        group: usize,
        gem: usize,
        id: String,
        level: i64,
        quality: i64,
        enabled: bool,
    },
    AddSupport {
        group: usize,
        id: String,
        level: i64,
        quality: i64,
        enabled: bool,
    },
    RemoveSupport {
        group: usize,
        gem: usize,
    },
    AddGroup {
        id: String,
        level: i64,
        quality: i64,
        enabled: bool,
    },
    RemoveGroup {
        group: usize,
    },
    PrimaryGroup {
        group: usize,
    },
    Equip {
        slot: String,
        item: String,
        ilvl: i64,
        roll: i64,
        #[serde(default)]
        mods: Vec<String>,
    },
    Unequip {
        slot: String,
    },
    ItemValues {
        slot: String,
        #[serde(default)]
        quality: Option<i32>,
        changes: Vec<ValueChange>,
    },
    EquipSpare {
        slot: String,
        item: String,
    },
    Tree {
        plan: TreePlan,
    },
    Batch {
        ops: Vec<EditOp>,
    },
}

/// Output of a pure stateless PoB2 edit.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
pub struct EditOutcome {
    pub new_code: String,
    pub state: BuildFieldsView,
    pub diff: Vec<DiffEntry>,
    pub snapshot: BuildSnapshot,
    pub changed: bool,
}

/// Cached read-only index of PoB2 gem IDs, granted effect IDs, and nameSpec overrides.
#[derive(Debug, Clone)]
pub struct PobGemEntry {
    pub slug: String,
    pub name: String,
    pub english_name: String,
    pub is_support: bool,
    pub pob_gem_id: String,
    pub pob_granted_effect_id: String,
    pub name_lower: String,
    pub english_lower: String,
    pub slug_lower: String,
}

#[derive(Debug, Clone)]
pub struct PobGemCatalog {
    pub overrides: HashMap<String, String>,
    pub entries: Vec<PobGemEntry>,
    pub by_gem_id: HashMap<String, usize>,
}

/// Load the read-only PoB2 gem ID catalog lazily cached on `DataPack`.
pub fn load_pob_gem_catalog_cached(pack: &DataPack) -> Result<std::sync::Arc<PobGemCatalog>> {
    pack.get_or_try_init_pob_gem_catalog(|| load_pob_gem_catalog_uncached(pack))
}

fn load_pob_gem_catalog_uncached(pack: &DataPack) -> Result<PobGemCatalog> {
    let overrides: HashMap<String, String> = pack
        .with_conn(None, |conn| {
            let raw: Option<String> = conn
                .query_row(
                    "SELECT value FROM meta WHERE key = 'pob_gem_name_spec_overrides'",
                    [],
                    |r| r.get(0),
                )
                .ok();
            Ok(raw
                .and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or_default())
        })
        .unwrap_or_default();

    let mut entries = Vec::new();
    let mut by_gem_id = HashMap::new();
    pack.with_conn(None, |conn| {
        let mut stmt = conn.prepare_cached(
            "SELECT slug, name, english_name, category, pob_gem_id, pob_granted_effect_id \
             FROM skills_core WHERE pob_gem_id IS NOT NULL AND pob_granted_effect_id IS NOT NULL",
        )?;
        let iter = stmt.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Option<String>>(1)?.unwrap_or_default(),
                row.get::<_, Option<String>>(2)?.unwrap_or_default(),
                row.get::<_, Option<String>>(3)?.unwrap_or_default(),
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
            ))
        })?;
        for r in iter {
            let (slug, name, english_name, category, pob_gem_id, pob_granted_effect_id) = r?;
            let is_support = category.contains("辅助")
                || category.contains("輔助")
                || category.to_lowercase().contains("support");
            let idx = entries.len();
            by_gem_id.entry(pob_gem_id.clone()).or_insert(idx);
            entries.push(PobGemEntry {
                name_lower: name.to_lowercase(),
                english_lower: english_name.to_lowercase(),
                slug_lower: slug.to_lowercase(),
                slug,
                name,
                english_name,
                is_support,
                pob_gem_id,
                pob_granted_effect_id,
            });
        }
        Ok(())
    })?;

    Ok(PobGemCatalog {
        overrides,
        entries,
        by_gem_id,
    })
}

/// Resolve a gem by PoB `gameId`, slug, English name, or localized name via cached `PobGemCatalog`.
pub fn resolve_gem(pack: &DataPack, _lang: Lang, key: &str, role: &str) -> Result<ResolvedGemAttrs> {
    if role != "active" && role != "support" {
        return Err(CoreError::InvalidInput(
            "Invalid gem role; expected 'active' or 'support'. / 宝石类型无效；仅支持 active 或 support。"
                .to_string(),
        ));
    }
    let trimmed = key.trim();
    if trimmed.is_empty() {
        return Err(CoreError::InvalidInput(
            "Gem ID must be non-empty text. / 宝石 ID 必须是非空文字。".to_string(),
        ));
    }

    let catalog = load_pob_gem_catalog_cached(pack)?;
    let want_support = role == "support";

    // Exact pob_gem_id lookup first.
    if let Some(&idx) = catalog.by_gem_id.get(trimmed) {
        let entry = &catalog.entries[idx];
        if entry.is_support != want_support {
            return Err(CoreError::InvalidInput(
                "Gem does not exist or is incompatible with the requested role. / 宝石不存在或与所选角色不兼容。"
                    .to_string(),
            ));
        }
        let name_spec = catalog
            .overrides
            .get(&entry.slug)
            .cloned()
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| entry.english_name.clone());
        return Ok(ResolvedGemAttrs {
            gem_id: entry.pob_gem_id.clone(),
            name_spec,
            skill_id: entry.pob_granted_effect_id.clone(),
        });
    }

    // Fallback: unique match by localized name, English name, or slug (case-insensitive).
    let folded = trimmed.to_lowercase();
    let matches: Vec<&PobGemEntry> = catalog
        .entries
        .iter()
        .filter(|e| e.is_support == want_support)
        .filter(|e| {
            e.name_lower == folded || e.english_lower == folded || e.slug_lower == folded
        })
        .collect();
    if matches.len() == 1 {
        let entry = matches[0];
        let name_spec = catalog
            .overrides
            .get(&entry.slug)
            .cloned()
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| entry.english_name.clone());
        return Ok(ResolvedGemAttrs {
            gem_id: entry.pob_gem_id.clone(),
            name_spec,
            skill_id: entry.pob_granted_effect_id.clone(),
        });
    }

    Err(CoreError::InvalidInput(
        "Gem does not exist or is incompatible with the requested role. / 宝石不存在或与所选角色不兼容。"
            .to_string(),
    ))
}

fn slot_item_text(root: &XmlElement, slot_name: &str) -> Result<String> {
    let st = fields(root)?;
    st.slots
        .into_iter()
        .find(|s| s.name == slot_name)
        .map(|s| s.item)
        .ok_or_else(|| CoreError::InvalidInput("Unknown equipment slot / 装备栏位无效".to_string()))
}

fn apply_command(root: &mut XmlElement, op: &EditOp, pack: &DataPack, lang: Lang) -> Result<()> {
    match op {
        EditOp::Level { level } => apply(root, &FieldOp::Level { level: *level }),
        EditOp::Item { slot, item } => apply(
            root,
            &FieldOp::Item {
                slot: slot.clone(),
                item: item.clone(),
            },
        ),
        EditOp::ReplaceItem { slot, item } => apply(
            root,
            &FieldOp::ReplaceItem {
                slot: slot.clone(),
                item: item.clone(),
            },
        ),
        EditOp::Gem {
            group,
            gem,
            level,
            quality,
            enabled,
        } => apply(
            root,
            &FieldOp::Gem {
                group: *group,
                gem: *gem,
                level: *level,
                quality: *quality,
                enabled: *enabled,
            },
        ),
        EditOp::GemValues { changes } => apply_gem_batch(root, changes),
        EditOp::ReplaceGem {
            group,
            gem,
            id,
            level,
            quality,
            enabled,
        } => apply_skill_group(
            root,
            &SkillGroupOp::ReplaceGem {
                group: *group,
                gem: *gem,
                id: id.clone(),
                level: *level,
                quality: *quality,
                enabled: *enabled,
            },
            |k, r| resolve_gem(pack, lang, k, r),
        ),
        EditOp::AddSupport {
            group,
            id,
            level,
            quality,
            enabled,
        } => apply_skill_group(
            root,
            &SkillGroupOp::AddSupport {
                group: *group,
                id: id.clone(),
                level: *level,
                quality: *quality,
                enabled: *enabled,
            },
            |k, r| resolve_gem(pack, lang, k, r),
        ),
        EditOp::RemoveSupport { group, gem } => apply_skill_group(
            root,
            &SkillGroupOp::RemoveSupport {
                group: *group,
                gem: *gem,
            },
            |k, r| resolve_gem(pack, lang, k, r),
        ),
        EditOp::AddGroup {
            id,
            level,
            quality,
            enabled,
        } => apply_skill_group(
            root,
            &SkillGroupOp::AddGroup {
                id: id.clone(),
                level: *level,
                quality: *quality,
                enabled: *enabled,
            },
            |k, r| resolve_gem(pack, lang, k, r),
        ),
        EditOp::RemoveGroup { group } => apply_skill_group(
            root,
            &SkillGroupOp::RemoveGroup { group: *group },
            |k, r| resolve_gem(pack, lang, k, r),
        ),
        EditOp::PrimaryGroup { group } => apply_skill_group(
            root,
            &SkillGroupOp::PrimaryGroup { group: *group },
            |k, r| resolve_gem(pack, lang, k, r),
        ),
        EditOp::Unequip { slot } => apply(
            root,
            &FieldOp::Item {
                slot: slot.clone(),
                item: String::new(),
            },
        ),
        EditOp::Equip {
            slot,
            item,
            ilvl,
            roll,
            mods,
        } => {
            let catalog = load_item_catalog_cached(pack)?;
            let text = catalog.make_item(slot, item, *ilvl, *roll, mods)?;
            apply(
                root,
                &FieldOp::ReplaceItem {
                    slot: slot.clone(),
                    item: text,
                },
            )
        }
        EditOp::EquipSpare { slot, item } => {
            let catalog = load_item_catalog_cached(pack)?;
            let spare_map = spares(root)?;
            let Some((_, el)) = spare_map.iter().find(|(id, _)| id == item) else {
                return Err(CoreError::InvalidInput(
                    "Spare item is unavailable for this slot / 此栏位不能装备该备用物品"
                        .to_string(),
                ));
            };
            let parsed = parse_pob_item_text(&el.text());
            if !catalog.spare_fits(slot, &parsed) {
                return Err(CoreError::InvalidInput(
                    "Spare item is unavailable for this slot / 此栏位不能装备该备用物品"
                        .to_string(),
                ));
            }
            re_equip(root, slot, item)
        }
        EditOp::ItemValues {
            slot,
            quality,
            changes,
        } => {
            let raw = slot_item_text(root, slot)?;
            if raw.trim().is_empty() {
                return Err(CoreError::InvalidInput(
                    "Nothing is equipped in this slot / 该栏位未装备物品".to_string(),
                ));
            }
            let tr = load_translator_cached(pack, lang)?;
            let updated = edit_item(&raw, *quality, changes, Some(&tr))?;
            apply(
                root,
                &FieldOp::Item {
                    slot: slot.clone(),
                    item: updated,
                },
            )
        }
        EditOp::Tree { plan } => {
            apply_tree_with_pack(root, plan, pack)?;
            Ok(())
        }
        EditOp::Batch { ops } => {
            if ops.is_empty() || ops.len() > 20 {
                return Err(CoreError::InvalidInput(
                    "Expected 1–20 commands / 每批需要 1 至 20 个操作".to_string(),
                ));
            }
            let mut trial = root.clone();
            for sub in ops {
                apply_command(&mut trial, sub, pack, lang)?;
            }
            *root = trial;
            Ok(())
        }
    }
}

fn view_map(root: &XmlElement) -> Result<(Vec<String>, BTreeMap<String, String>)> {
    let st = fields(root)?;
    let mut order = Vec::new();
    let mut map = BTreeMap::new();
    let mut push = |k: String, v: String| {
        if !map.contains_key(&k) {
            order.push(k.clone());
        }
        map.insert(k, v);
    };

    push("等级 / Level".to_string(), st.level.to_string());
    for slot in &st.slots {
        let lines: Vec<String> = slot
            .item
            .trim()
            .lines()
            .filter(|l| !hidden_item_header_re().is_match(l))
            .map(|l| tag_re().replace_all(l, "").into_owned())
            .collect();
        push(slot.name.clone(), lines.join("\n"));
    }
    for group in &st.groups {
        let key = format!("技能组 / Group {}", group.index + 1);
        let gems: Vec<String> = group
            .gems
            .iter()
            .map(|g| {
                let suffix = if g.enabled { "" } else { " (关闭 / off)" };
                format!("{} Lv.{} Q{}{suffix}", g.name, g.level, g.quality)
            })
            .collect();
        let prefix = if group.primary { "★ " } else { "" };
        push(key, format!("{prefix}{}", gems.join(" · ")));
    }
    if let Some(tree) = root.child("Tree") {
        for (n, spec) in tree.children_by_tag("Spec").into_iter().enumerate() {
            let num = n + 1;
            spec.visit_elements(&mut |el| {
                if std::ptr::eq(el, spec) || el.get_attr("nodes").is_some() {
                    let key = format!(
                        "天赋 / Tree {num} {} {}",
                        el.tag,
                        el.get_attr("weaponSet").unwrap_or("")
                    );
                    let entry = map.entry(key.clone()).or_insert_with(|| {
                        order.push(key);
                        String::new()
                    });
                    entry.push_str(el.get_attr("nodes").unwrap_or(""));
                    entry.push(' ');
                }
                if el.tag == "AttributeOverride" {
                    for attr in ["str", "dex", "int"] {
                        let key = format!("天赋 / Tree {num} {attr}");
                        let val = el
                            .get_attr(&format!("{attr}Nodes"))
                            .unwrap_or("")
                            .to_string();
                        if !map.contains_key(&key) {
                            order.push(key.clone());
                        }
                        map.insert(key, val);
                    }
                }
            });
        }
    }
    Ok((order, map))
}

fn diff_views(
    old_order: &[String],
    old_map: &BTreeMap<String, String>,
    new_order: &[String],
    new_map: &BTreeMap<String, String>,
) -> Vec<DiffEntry> {
    let mut keys = Vec::new();
    let mut seen = BTreeSet::new();
    for k in old_order.iter().chain(new_order.iter()) {
        if seen.insert(k.clone()) {
            keys.push(k.clone());
        }
    }
    let mut changes = Vec::new();
    for key in keys {
        let left = old_map.get(&key).map(String::as_str).unwrap_or("");
        let right = new_map.get(&key).map(String::as_str).unwrap_or("");
        if left == right {
            continue;
        }
        if key.starts_with("天赋 / Tree") {
            let a: BTreeSet<&str> = left
                .split(|c: char| c == ',' || c.is_whitespace())
                .filter(|s| !s.is_empty())
                .collect();
            let b: BTreeSet<&str> = right
                .split(|c: char| c == ',' || c.is_whitespace())
                .filter(|s| !s.is_empty())
                .collect();
            let removed: Vec<&str> = a.difference(&b).copied().collect();
            let added: Vec<&str> = b.difference(&a).copied().collect();
            if removed.is_empty() && added.is_empty() {
                continue;
            }
            changes.push(DiffEntry {
                path: key,
                action: "update".to_string(),
                before: Some(removed.join(", ")),
                after: Some(added.join(", ")),
            });
        } else {
            changes.push(DiffEntry {
                path: key,
                action: "update".to_string(),
                before: Some(left.to_string()),
                after: Some(right.to_string()),
            });
        }
    }
    changes
}

fn state_view(root: &XmlElement) -> Result<BuildFieldsView> {
    let st = fields(root)?;
    Ok(BuildFieldsView {
        level: st.level,
        slots: st
            .slots
            .into_iter()
            .map(|s| SlotView {
                name: s.name,
                filled: !s.item.trim().is_empty(),
            })
            .collect(),
        groups: st.groups,
    })
}

/// Execute a pure, stateless PoB2 edit without mutating any disk store or undo stack.
pub fn execute_edit(
    pob_code: &str,
    op: EditOp,
    pack: &DataPack,
    lang: Lang,
) -> Result<EditOutcome> {
    let xml = decode_pob_code(pob_code)?;
    let mut doc = XmlDocument::parse(&xml)?;
    if (doc.root.tag != "PathOfBuilding" && doc.root.tag != "PathOfBuilding2")
        || doc.root.child("Build").is_none()
    {
        return Err(CoreError::InvalidInput(
            "Expected a PoB2 build / 需要有效的 PoB2 构筑".to_string(),
        ));
    }

    let (old_order, old_map) = view_map(&doc.root)?;
    let before_xml = doc.root.to_xml();
    let old_details = parse_pob_xml_detailed(&xml, "PoB2", "")?;

    let mut trial = doc.root.clone();
    apply_command(&mut trial, &op, pack, lang)?;
    let after_xml = trial.to_xml();
    let changed = after_xml != before_xml;

    let (new_order, new_map) = view_map(&trial)?;
    let diff = diff_views(&old_order, &old_map, &new_order, &new_map);

    doc.root = trial;
    let new_code = if changed {
        encode_pob_document(&doc)?
    } else {
        pob_code.chars().filter(|c| !c.is_whitespace()).collect()
    };

    let state = state_view(&doc.root)?;
    let new_xml = if changed {
        doc.to_xml()
    } else {
        xml
    };
    let mut snapshot = parse_pob_xml_detailed(&new_xml, "PoB2", "")?.snapshot;
    if snapshot.squire_text.is_none() {
        snapshot.squire_text = old_details.snapshot.squire_text;
    }
    if changed {
        snapshot.stats.clear();
        snapshot.stats_stale = true;
    }

    Ok(EditOutcome {
        new_code,
        state,
        diff,
        snapshot,
        changed,
    })
}

/// Preview the diff of an edit without re-encoding or rebuilding the snapshot.
pub fn preview_edit(
    pob_code: &str,
    op: EditOp,
    pack: &DataPack,
    lang: Lang,
) -> Result<(Vec<DiffEntry>, bool)> {
    let xml = decode_pob_code(pob_code)?;
    let doc = XmlDocument::parse(&xml)?;
    if (doc.root.tag != "PathOfBuilding" && doc.root.tag != "PathOfBuilding2")
        || doc.root.child("Build").is_none()
    {
        return Err(CoreError::InvalidInput(
            "Expected a PoB2 build / 需要有效的 PoB2 构筑".to_string(),
        ));
    }
    let (old_order, old_map) = view_map(&doc.root)?;
    let before_xml = doc.root.to_xml();
    let mut trial = doc.root.clone();
    apply_command(&mut trial, &op, pack, lang)?;
    let after_xml = trial.to_xml();
    let (new_order, new_map) = view_map(&trial)?;
    Ok((
        diff_views(&old_order, &old_map, &new_order, &new_map),
        after_xml != before_xml,
    ))
}
