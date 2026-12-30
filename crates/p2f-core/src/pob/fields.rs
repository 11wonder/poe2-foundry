//! Pure lossless PoB2 build-card field access and COW edits over `XmlElement`.
//!
//! Mirrors upstream `pob_card_fields.py`. Item definitions are shared in PoB files,
//! so editing an item referenced by more than one XML element (across active/inactive
//! `ItemSet`s, Squire set, AND `Tree/Spec/Sockets/Socket`) first clones that
//! definition and moves only the selected slot to the clone.

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use regex::Regex;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::pob::xml_dom::{XmlElement, XmlNode};
use crate::{CoreError, Result};

/// PoE2's ordinary equipment slots in canonical order.
pub const STANDARD_SLOTS: &[&str] = &[
    "Weapon 1",
    "Weapon 2",
    "Helmet",
    "Body Armour",
    "Gloves",
    "Boots",
    "Amulet",
    "Ring 1",
    "Ring 2",
    "Belt",
    "Weapon 1 Swap",
    "Weapon 2 Swap",
    "Weapon 1 Set 3",
    "Weapon 2 Set 3",
    "Flask 1",
    "Flask 2",
    "Charm 1",
    "Charm 2",
    "Charm 3",
];

pub const SQUIRE_SKILLS: &[&str] = &[
    "召唤侍从",
    "召喚侍從",
    "Summon Squire",
    "SquireCompanionPlayer",
];

const THUNDERGOD_NAMES: &[&str] = &[
    "Thundergod's Wrath",
    "Thundergods Wrath",
    "雷霆神祇之怒",
    "雷霆神祗之怒",
];

fn rarity_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)^Rarity:\s*(NORMAL|MAGIC|RARE|UNIQUE)\s*$").unwrap())
}

fn is_ascii_digits(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit())
}

fn has_bad_xml_chars(s: &str) -> bool {
    s.chars().any(|ch| {
        let c = ch as u32;
        (c < 0x20 && !matches!(ch, '\t' | '\n' | '\r')) || (0xD800..=0xDFFF).contains(&c)
    })
}

fn bilingual_err(message: &str) -> CoreError {
    let translations: &[(&str, &str)] = &[
        ("Invalid integer attribute", "整数属性无效"),
        ("Attribute out of range", "属性超出范围"),
        ("Invalid boolean attribute", "布尔属性无效"),
        ("Expected exactly one", "元素数量必须恰好为一个"),
        ("Expected at most one", "元素数量最多只能有一个"),
        ("is missing its id", "缺少 id"),
        ("Duplicate ItemSet id", "ItemSet 的 id 重复"),
        ("Duplicate SkillSet id", "SkillSet 的 id 重复"),
        ("Duplicate Item id", "Item 的 id 重复"),
        ("Slot is missing", "槽位缺少名称"),
        ("Duplicate slot", "当前物品套组的槽位重复"),
        ("Slot references a missing Item", "槽位引用了不存在的物品"),
        ("Gem is missing its name", "宝石缺少名称"),
        ("PathOfBuilding root", "根元素无效"),
        ("Character level", "角色等级无效"),
        ("Item text must be a string", "物品文本必须是字符串"),
        ("invalid XML characters", "物品文本包含无效的 XML 字符"),
        (
            "must start with a PoB2 Rarity line",
            "物品文本必须以 PoB2 的 Rarity 行开头",
        ),
        ("Item text is incomplete", "物品文本不完整"),
        ("more than one Rarity line", "物品文本包含多个 Rarity 行"),
        ("Operation must be an object", "操作必须是对象"),
        ("Unsupported operation kind", "不支持的操作类型"),
        ("Invalid fields for operation", "操作字段无效"),
        ("Unknown or invalid slot name", "槽位名称未知或无效"),
        ("Item definition must contain text only", "物品定义只能包含文本"),
        (
            "Items element is required for item edits",
            "编辑物品需要 Items 元素",
        ),
        (
            "Skills element is required for gem edits",
            "编辑宝石需要 Skills 元素",
        ),
        ("Skill group index out of range", "技能组索引超出范围"),
        ("Gem index out of range", "宝石索引超出范围"),
        ("Gem level must be a positive integer", "宝石等级必须是正整数"),
        (
            "Gem quality must be a non-negative integer",
            "宝石品质必须是非负整数",
        ),
        ("Gem enabled must be a boolean", "宝石启用状态必须是布尔值"),
        ("Active ItemSet does not exist", "当前物品套组不存在"),
        ("Active SkillSet does not exist", "当前技能套组不存在"),
    ];
    let mut chinese = "输入或 XML 结构无效".to_string();
    for (en, zh) in translations {
        if let Some(rest) = message.strip_prefix(en) {
            chinese = format!("{zh}：{rest}");
            break;
        }
    }
    CoreError::InvalidInput(format!("{message} / {chinese}"))
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct SlotField {
    pub name: String,
    pub item: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct GemField {
    pub index: usize,
    pub name: String,
    pub role: String,
    pub level: u32,
    pub quality: u32,
    pub enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct SkillGroupField {
    pub index: usize,
    pub label: String,
    pub enabled: bool,
    pub protected: bool,
    pub primary: bool,
    pub gems: Vec<GemField>,
    pub display: Vec<usize>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct BuildFields {
    pub level: u32,
    pub slots: Vec<SlotField>,
    pub groups: Vec<SkillGroupField>,
}

/// Verified attributes returned by a gem catalog resolver.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedGemAttrs {
    pub gem_id: String,
    pub name_spec: String,
    pub skill_id: String,
}

/// A single gem value edit used in `apply` and `apply_gem_batch`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct GemEdit {
    pub group: usize,
    pub gem: usize,
    pub level: i64,
    pub quality: i64,
    pub enabled: bool,
}

/// Low-level field mutation operation matching `pob_card_fields.apply`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum FieldOp {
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
}

/// Skill-group mutation operation matching `pob_card_fields.apply_skill_group`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SkillGroupOp {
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
}

pub(crate) fn integer_attr(
    el: &XmlElement,
    name: &str,
    default: i64,
    minimum: i64,
    maximum: Option<i64>,
) -> Result<i64> {
    let Some(raw) = el.get_attr(name) else {
        return Ok(default);
    };
    if !is_ascii_digits(raw) {
        return Err(bilingual_err(&format!("Invalid integer attribute: {name}")));
    }
    let val = raw
        .parse::<i64>()
        .map_err(|_| bilingual_err(&format!("Invalid integer attribute: {name}")))?;
    if val < minimum || maximum.is_some_and(|m| val > m) {
        return Err(bilingual_err(&format!("Attribute out of range: {name}")));
    }
    Ok(val)
}

pub(crate) fn boolean_attr(el: &XmlElement, name: &str, default: bool) -> Result<bool> {
    let Some(raw) = el.get_attr(name) else {
        return Ok(default);
    };
    match raw.trim().to_ascii_lowercase().as_str() {
        "true" | "1" => Ok(true),
        "false" | "0" => Ok(false),
        _ => Err(bilingual_err(&format!("Invalid boolean attribute: {name}"))),
    }
}

fn one_child<'a>(parent: &'a XmlElement, name: &str) -> Result<&'a XmlElement> {
    let children = parent.children_by_tag(name);
    if children.len() != 1 {
        return Err(bilingual_err(&format!(
            "Expected exactly one <{name}> element"
        )));
    }
    Ok(children[0])
}

fn optional_child<'a>(parent: &'a XmlElement, name: &str) -> Result<Option<&'a XmlElement>> {
    let children = parent.children_by_tag(name);
    if children.len() > 1 {
        return Err(bilingual_err(&format!(
            "Expected at most one <{name}> element"
        )));
    }
    Ok(children.into_iter().next())
}

fn find_active_set_node_index(
    parent: &XmlElement,
    set_name: &str,
    active_name: &str,
) -> Result<Option<usize>> {
    let mut seen_ids: HashSet<String> = HashSet::new();
    let mut target_idx: Option<usize> = None;
    let mut found_any = false;
    let active_id = parent
        .get_attr(active_name)
        .filter(|s| !s.is_empty())
        .unwrap_or("1");
    for (idx, node) in parent.children.iter().enumerate() {
        if let XmlNode::Element(el) = node {
            if el.tag == set_name {
                found_any = true;
                let set_id = el.get_attr("id").filter(|s| !s.is_empty()).ok_or_else(|| {
                    bilingual_err(&format!("{set_name} is missing its id"))
                })?;
                if !seen_ids.insert(set_id.to_string()) {
                    return Err(bilingual_err(&format!(
                        "Duplicate {set_name} id: {set_id}"
                    )));
                }
                if set_id == active_id {
                    target_idx = Some(idx);
                }
            }
        }
    }
    if !found_any {
        return Ok(None);
    }
    target_idx
        .map(Some)
        .ok_or_else(|| bilingual_err(&format!("Active {set_name} does not exist: {active_id}")))
}

fn set_or_parent<'a>(
    parent: &'a XmlElement,
    set_name: &str,
    active_name: &str,
) -> Result<&'a XmlElement> {
    if let Some(idx) = find_active_set_node_index(parent, set_name, active_name)? {
        match &parent.children[idx] {
            XmlNode::Element(el) => Ok(el),
            _ => unreachable!(),
        }
    } else {
        Ok(parent)
    }
}

fn set_or_parent_mut<'a>(
    parent: &'a mut XmlElement,
    set_name: &str,
    active_name: &str,
) -> Result<&'a mut XmlElement> {
    if let Some(idx) = find_active_set_node_index(parent, set_name, active_name)? {
        match &mut parent.children[idx] {
            XmlNode::Element(el) => Ok(el),
            _ => unreachable!(),
        }
    } else {
        Ok(parent)
    }
}

fn item_definitions_map(items: &XmlElement) -> Result<HashMap<String, String>> {
    let mut defs = HashMap::new();
    for item in items.children_by_tag("Item") {
        let id = item
            .get_attr("id")
            .filter(|s| !s.is_empty())
            .ok_or_else(|| bilingual_err("Item is missing its id"))?;
        if defs.contains_key(id) {
            return Err(bilingual_err(&format!("Duplicate Item id: {id}")));
        }
        defs.insert(id.to_string(), item.text());
    }
    Ok(defs)
}

fn validate_item_defs(items: &XmlElement) -> Result<()> {
    let mut seen = HashSet::new();
    for item in items.children_by_tag("Item") {
        let id = item
            .get_attr("id")
            .filter(|s| !s.is_empty())
            .ok_or_else(|| bilingual_err("Item is missing its id"))?;
        if !seen.insert(id.to_string()) {
            return Err(bilingual_err(&format!("Duplicate Item id: {id}")));
        }
    }
    Ok(())
}

fn slot_map(item_set: &XmlElement) -> Result<(HashMap<String, usize>, Vec<String>)> {
    let mut slots: HashMap<String, usize> = HashMap::new();
    let mut extra: Vec<String> = Vec::new();
    for (idx, node) in item_set.children.iter().enumerate() {
        if let XmlNode::Element(el) = node {
            if el.tag == "Slot" {
                let name = el
                    .get_attr("name")
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| bilingual_err("Slot is missing its name"))?;
                if slots.contains_key(name) {
                    return Err(bilingual_err(&format!(
                        "Duplicate slot in active item set: {name}"
                    )));
                }
                slots.insert(name.to_string(), idx);
                if !STANDARD_SLOTS.contains(&name) {
                    extra.push(name.to_string());
                }
            }
        }
    }
    let mut names: Vec<String> = STANDARD_SLOTS.iter().map(|s| (*s).to_string()).collect();
    names.extend(extra);
    Ok((slots, names))
}

fn item_text_for_slot(slot: &XmlElement, defs: &HashMap<String, String>) -> Result<String> {
    let item_id = slot
        .get_attr("itemId")
        .filter(|s| !s.is_empty())
        .unwrap_or("0");
    if item_id == "0" {
        return Ok(String::new());
    }
    defs.get(item_id)
        .cloned()
        .ok_or_else(|| bilingual_err(&format!("Slot references a missing Item: {item_id}")))
}

/// Return item definitions not referenced by any element's `itemId` attribute
/// anywhere in the build (active/inactive `ItemSet`, Squire set, or tree `Socket`).
pub fn spares(root: &XmlElement) -> Result<Vec<(String, XmlElement)>> {
    let Some(items) = optional_child(root, "Items")? else {
        return Ok(Vec::new());
    };
    validate_item_defs(items)?;
    let mut used: HashSet<String> = HashSet::new();
    root.visit_elements(&mut |el| {
        if let Some(id) = el.get_attr("itemId") {
            used.insert(id.to_string());
        }
    });
    let mut out = Vec::new();
    for item in items.children_by_tag("Item") {
        let id = item
            .get_attr("id")
            .filter(|s| !s.is_empty())
            .ok_or_else(|| bilingual_err("Item is missing its id"))?;
        if id != "0" && !used.contains(id) {
            out.push((id.to_string(), item.clone()));
        }
    }
    Ok(out)
}

/// Move a spare item ID into `slot_name` in the active `ItemSet`.
pub fn re_equip(root: &mut XmlElement, slot_name: &str, item_id: &str) -> Result<()> {
    let spare_ids: HashSet<String> = spares(root)?.into_iter().map(|(k, _)| k).collect();
    if !spare_ids.contains(item_id) {
        return Err(CoreError::InvalidInput(
            "That item is not in spare gear / 该物品不在备用装备里".to_string(),
        ));
    }
    let items_idx = root
        .find_child_node_index("Items", 0)
        .ok_or_else(|| bilingual_err("Expected exactly one <Items> element"))?;
    let items = match &mut root.children[items_idx] {
        XmlNode::Element(el) => el,
        _ => unreachable!(),
    };
    let item_set = set_or_parent_mut(items, "ItemSet", "activeItemSet")?;
    let (slots, names) = slot_map(item_set)?;
    if !names.iter().any(|n| n == slot_name) {
        return Err(bilingual_err("Unknown or invalid slot name"));
    }
    if let Some(&slot_idx) = slots.get(slot_name) {
        if let XmlNode::Element(el) = &mut item_set.children[slot_idx] {
            el.set_attr("itemId", item_id);
        }
    } else {
        let mut slot = XmlElement::new("Slot");
        slot.set_attr("name", slot_name);
        slot.set_attr("itemId", item_id);
        item_set.append_element(slot);
    }
    Ok(())
}

pub fn gem_name(gem: &XmlElement) -> Result<String> {
    gem.get_attr("nameSpec")
        .filter(|s| !s.is_empty())
        .or_else(|| gem.get_attr("skillId").filter(|s| !s.is_empty()))
        .or_else(|| gem.get_attr("gemId").filter(|s| !s.is_empty()))
        .map(str::to_string)
        .ok_or_else(|| bilingual_err("Gem is missing its name"))
}

pub fn gem_is_support(gem: &XmlElement) -> bool {
    gem.get_attr("gemId").unwrap_or("").contains("Support")
        || gem.get_attr("skillId").unwrap_or("").contains("Support")
        || gem.get_attr("nameSpec").unwrap_or("").ends_with("Support")
}

/// Active `<Skill>` elements excluding `removed="true"` tombstones.
pub fn skill_groups(skill_set: &XmlElement) -> Vec<&XmlElement> {
    skill_set
        .children_by_tag("Skill")
        .into_iter()
        .filter(|g| g.get_attr("removed") != Some("true"))
        .collect()
}

fn active_skill_group_node_indices(skill_set: &XmlElement) -> Vec<usize> {
    skill_set
        .children
        .iter()
        .enumerate()
        .filter_map(|(idx, node)| match node {
            XmlNode::Element(el)
                if el.tag == "Skill" && el.get_attr("removed") != Some("true") =>
            {
                Some(idx)
            }
            _ => None,
        })
        .collect()
}

/// Extract the 1-based main skill group number from `<Build>`.
pub fn main_group_number(build: Option<&XmlElement>) -> usize {
    if let Some(b) = build {
        for key in ["mainSkillIndex", "mainSocketGroup"] {
            if let Some(raw) = b.get_attr(key) {
                if !raw.is_empty() && raw.len() <= 8 && is_ascii_digits(raw) {
                    if let Ok(n) = raw.parse::<usize>() {
                        if n >= 1 {
                            return n;
                        }
                    }
                }
            }
        }
    }
    1
}

/// Returns true for generated (item/node source) and Summon Squire skill groups.
pub fn is_protected_group(group: &XmlElement) -> bool {
    if !group.get_attr("source").unwrap_or("").trim().is_empty()
        || !group.get_attr("sourceItem").unwrap_or("").trim().is_empty()
        || !group.get_attr("sourceNode").unwrap_or("").trim().is_empty()
    {
        return true;
    }
    group.children_by_tag("Gem").iter().any(|gem| {
        let name = gem.get_attr("nameSpec").unwrap_or("");
        let skill_id = gem.get_attr("skillId").unwrap_or("");
        let gem_id = gem.get_attr("gemId").unwrap_or("");
        SQUIRE_SKILLS.contains(&name)
            || skill_id.contains("SquireCompanion")
            || gem_id.ends_with("/SkillGemSummonSquire")
    })
}

fn has_socketed_actives(
    group: &XmlElement,
    main: &XmlElement,
    multiple: bool,
    is_granted_name: Option<&dyn Fn(&str) -> bool>,
) -> bool {
    let source = group
        .get_attr("source")
        .unwrap_or("")
        .split(':')
        .next()
        .unwrap_or("")
        .trim()
        .to_lowercase();
    let name = main.get_attr("nameSpec").unwrap_or("").replace('’', "'");
    if source == "item"
        || !group.get_attr("sourceItem").unwrap_or("").trim().is_empty()
        || SQUIRE_SKILLS.contains(&name.as_str())
        || main.get_attr("skillId") == Some("SquireCompanionPlayer")
        || THUNDERGOD_NAMES.contains(&name.as_str())
        || main
            .get_attr("skillId")
            .unwrap_or("")
            .to_lowercase()
            .contains("thundergod")
    {
        return true;
    }
    if multiple && source.is_empty() && group.get_attr("sourceNode").unwrap_or("").is_empty() {
        if let Some(check) = is_granted_name {
            return check(&name);
        }
    }
    false
}

/// Return original XML gem positions to display for both the card and editor.
pub fn displayed_gems(
    group: &XmlElement,
    is_enabled: impl Fn(&XmlElement) -> bool,
    is_granted_name: Option<&dyn Fn(&str) -> bool>,
) -> (Vec<usize>, bool) {
    let gems = group.children_by_tag("Gem");
    let indices: Vec<usize> = gems
        .iter()
        .enumerate()
        .filter(|(_, g)| is_enabled(g))
        .map(|(i, _)| i)
        .collect();
    if indices.is_empty() {
        return (Vec::new(), false);
    }
    let active: Vec<usize> = indices
        .iter()
        .copied()
        .filter(|&i| !gem_is_support(gems[i]))
        .collect();
    let first = active.first().copied().unwrap_or(indices[0]);
    let linked = has_socketed_actives(group, gems[first], active.len() > 1, is_granted_name);
    let mut out = Vec::with_capacity(indices.len());
    out.push(first);
    for &i in &indices {
        if i != first && (linked || gem_is_support(gems[i])) {
            out.push(i);
        }
    }
    (out, linked)
}

fn display_gem_indices(
    group: &XmlElement,
    is_granted_name: Option<&dyn Fn(&str) -> bool>,
) -> Result<Vec<usize>> {
    if !boolean_attr(group, "enabled", true)? {
        return Ok(Vec::new());
    }
    let (pos, _) = displayed_gems(
        group,
        |gem| boolean_attr(gem, "enabled", true).unwrap_or(true),
        is_granted_name,
    );
    Ok(pos)
}

/// Return character level, active equipment slots, and active skill groups.
pub fn fields(root: &XmlElement) -> Result<BuildFields> {
    fields_with_granted(root, None)
}

/// Same as `fields`, with an optional granted-skill name predicate for multi-active groups.
pub fn fields_with_granted(
    root: &XmlElement,
    is_granted_name: Option<&dyn Fn(&str) -> bool>,
) -> Result<BuildFields> {
    if root.tag != "PathOfBuilding" && root.tag != "PathOfBuilding2" {
        return Err(bilingual_err(
            "Expected a PathOfBuilding or PathOfBuilding2 root",
        ));
    }
    let build = one_child(root, "Build")?;
    let level = integer_attr(build, "level", 1, 1, None)?;
    if level > 100 {
        return Err(bilingual_err("Character level must be between 1 and 100"));
    }

    let slots = if let Some(items) = optional_child(root, "Items")? {
        let item_set = set_or_parent(items, "ItemSet", "activeItemSet")?;
        let defs = item_definitions_map(items)?;
        let (slot_indices, slot_names) = slot_map(item_set)?;
        let mut out = Vec::with_capacity(slot_names.len());
        for name in slot_names {
            let item = if let Some(&idx) = slot_indices.get(&name) {
                match &item_set.children[idx] {
                    XmlNode::Element(el) => item_text_for_slot(el, &defs)?,
                    _ => String::new(),
                }
            } else {
                String::new()
            };
            out.push(SlotField { name, item });
        }
        out
    } else {
        STANDARD_SLOTS
            .iter()
            .map(|&name| SlotField {
                name: name.to_string(),
                item: String::new(),
            })
            .collect()
    };

    let main_num = main_group_number(Some(build));
    let mut groups = Vec::new();
    if let Some(skills) = optional_child(root, "Skills")? {
        let skill_set = set_or_parent(skills, "SkillSet", "activeSkillSet")?;
        for (group_index, group) in skill_groups(skill_set).into_iter().enumerate() {
            let mut gems = Vec::new();
            for (gem_index, gem) in group.children_by_tag("Gem").into_iter().enumerate() {
                gems.push(GemField {
                    index: gem_index,
                    name: gem_name(gem)?,
                    role: if gem_is_support(gem) {
                        "support"
                    } else {
                        "active"
                    }
                    .to_string(),
                    level: integer_attr(gem, "level", 20, 1, Some(100))? as u32,
                    quality: integer_attr(gem, "quality", 0, 0, Some(100))? as u32,
                    enabled: boolean_attr(gem, "enabled", true)?,
                });
            }
            groups.push(SkillGroupField {
                index: group_index,
                label: group.get_attr("label").unwrap_or("").to_string(),
                enabled: boolean_attr(group, "enabled", true)?,
                protected: is_protected_group(group),
                primary: main_num == group_index + 1,
                gems,
                display: display_gem_indices(group, is_granted_name)?,
            });
        }
    }

    Ok(BuildFields {
        level: level as u32,
        slots,
        groups,
    })
}

fn new_item_id(items: &XmlElement, root: &XmlElement) -> String {
    let mut used: HashSet<String> = HashSet::new();
    for item in items.children_by_tag("Item") {
        if let Some(id) = item.get_attr("id") {
            used.insert(id.to_string());
        }
    }
    root.visit_elements(&mut |el| {
        if let Some(id) = el.get_attr("itemId") {
            used.insert(id.to_string());
        }
    });
    let max_num = used
        .iter()
        .filter(|id| is_ascii_digits(id))
        .filter_map(|id| id.parse::<u64>().ok())
        .max()
        .unwrap_or(0);
    let mut candidate = max_num + 1;
    while used.contains(&candidate.to_string()) {
        candidate += 1;
    }
    candidate.to_string()
}

fn validate_item_text(item: &str) -> Result<String> {
    if item.trim().is_empty() {
        return Ok(String::new());
    }
    if has_bad_xml_chars(item) {
        return Err(bilingual_err("Item text contains invalid XML characters"));
    }
    let text = item.trim();
    let mut lines = text.lines();
    let first = lines.next().unwrap_or("");
    if !rarity_re().is_match(first.trim()) {
        return Err(bilingual_err("Item text must start with a PoB2 Rarity line"));
    }
    let rest: Vec<&str> = lines.collect();
    if !rest.iter().any(|l| !l.trim().is_empty()) {
        return Err(bilingual_err("Item text is incomplete"));
    }
    if rest.iter().any(|l| rarity_re().is_match(l.trim())) {
        return Err(bilingual_err("Item text contains more than one Rarity line"));
    }
    Ok(text.to_string())
}

fn validate_gem_values(level: i64, quality: i64, enabled: bool) -> Result<[(&'static str, String); 3]> {
    if !(1..=100).contains(&level) {
        return Err(bilingual_err("Gem level must be a positive integer"));
    }
    if !(0..=100).contains(&quality) {
        return Err(bilingual_err("Gem quality must be a non-negative integer"));
    }
    Ok([
        ("level", level.to_string()),
        ("quality", quality.to_string()),
        ("enabled", if enabled { "true" } else { "false" }.to_string()),
    ])
}

fn set_primary(build: &mut XmlElement, index_1based: usize) {
    build.set_attr("mainSocketGroup", index_1based.to_string());
    build.remove_attr("mainSkillIndex");
}

fn sync_calcs_skill_number(root: &mut XmlElement, index_1based: usize) {
    let val = index_1based.to_string();
    for node in &mut root.children {
        if let XmlNode::Element(calcs) = node {
            if calcs.tag == "Calcs" {
                for cnode in &mut calcs.children {
                    if let XmlNode::Element(input) = cnode {
                        if input.tag == "Input" && input.get_attr("name") == Some("skill_number") {
                            input.set_attr("number", val.clone());
                        }
                    }
                }
            }
        }
    }
}

fn protected_error() -> CoreError {
    CoreError::InvalidInput(
        "Generated and Squire skill groups are read-only / 生成型和侍从技能组只读".to_string(),
    )
}

/// Apply a single low-level field edit to `root` in place (atomic via validation before mutation).
pub fn apply(root: &mut XmlElement, op: &FieldOp) -> Result<()> {
    if root.tag != "PathOfBuilding" && root.tag != "PathOfBuilding2" {
        return Err(bilingual_err("Expected a PathOfBuilding root"));
    }
    match op {
        FieldOp::Level { level } => {
            if !(1..=100).contains(level) {
                return Err(bilingual_err(
                    "Character level must be an integer between 1 and 100",
                ));
            }
            let _ = one_child(root, "Build")?;
            let build_idx = root.find_child_node_index("Build", 0).unwrap();
            if let XmlNode::Element(build) = &mut root.children[build_idx] {
                build.set_attr("level", level.to_string());
            }
            Ok(())
        }
        FieldOp::Item { slot, item } | FieldOp::ReplaceItem { slot, item } => {
            let is_replace = matches!(op, FieldOp::ReplaceItem { .. });
            let text = validate_item_text(item)?;

            // Read-only validation & refcount across the ENTIRE tree (incl. Tree/Spec/Sockets/Socket).
            let items = optional_child(root, "Items")?
                .ok_or_else(|| bilingual_err("Items element is required for item edits"))?;
            let item_set = set_or_parent(items, "ItemSet", "activeItemSet")?;
            let defs = item_definitions_map(items)?;
            let (slot_indices, slot_names) = slot_map(item_set)?;
            if slot.is_empty() || !slot_names.iter().any(|n| n == slot) {
                return Err(bilingual_err("Unknown or invalid slot name"));
            }

            let existing_slot_idx = slot_indices.get(slot).copied();
            let old_id = if let Some(sidx) = existing_slot_idx {
                if let XmlNode::Element(sel) = &item_set.children[sidx] {
                    if item_text_for_slot(sel, &defs)?.trim() == text {
                        return Ok(());
                    }
                    sel.get_attr("itemId")
                        .filter(|s| !s.is_empty())
                        .unwrap_or("0")
                        .to_string()
                } else {
                    "0".to_string()
                }
            } else {
                if text.is_empty() {
                    return Ok(());
                }
                "0".to_string()
            };

            let references: usize = if old_id != "0" {
                let mut count = 0usize;
                root.visit_elements(&mut |el| {
                    if el.get_attr("itemId") == Some(old_id.as_str()) {
                        count += 1;
                    }
                });
                count
            } else {
                0
            };

            if !is_replace && !text.is_empty() && old_id != "0" {
                let old_item = items
                    .children_by_tag("Item")
                    .into_iter()
                    .find(|it| it.get_attr("id") == Some(old_id.as_str()))
                    .ok_or_else(|| bilingual_err(&format!("Slot references a missing Item: {old_id}")))?;
                if old_item
                    .child_elements()
                    .iter()
                    .any(|c| c.tag != "ModRange")
                {
                    return Err(bilingual_err("Item definition must contain text only"));
                }
            }

            let allocated_id = if !text.is_empty()
                && (is_replace || old_id == "0" || references > 1)
            {
                Some(new_item_id(items, root))
            } else {
                None
            };

            // Now mutate.
            let items_idx = root.find_child_node_index("Items", 0).unwrap();
            let items_mut = match &mut root.children[items_idx] {
                XmlNode::Element(el) => el,
                _ => unreachable!(),
            };

            let active_set_idx =
                find_active_set_node_index(items_mut, "ItemSet", "activeItemSet")?;

            // Helper to ensure slot exists and set its itemId.
            let set_slot_item_id = |items_el: &mut XmlElement, new_item_id: &str| {
                let target_set = if let Some(idx) = active_set_idx {
                    match &mut items_el.children[idx] {
                        XmlNode::Element(el) => el,
                        _ => unreachable!(),
                    }
                } else {
                    items_el
                };
                if let Some(sidx) = existing_slot_idx {
                    if let XmlNode::Element(sel) = &mut target_set.children[sidx] {
                        sel.set_attr("itemId", new_item_id);
                    }
                } else {
                    let mut sel = XmlElement::new("Slot");
                    sel.set_attr("name", slot.as_str());
                    sel.set_attr("itemId", new_item_id);
                    target_set.append_element(sel);
                }
            };

            if text.is_empty() {
                set_slot_item_id(items_mut, "0");
                return Ok(());
            }

            if is_replace {
                let new_id = allocated_id.unwrap();
                let mut new_item = XmlElement::new("Item");
                new_item.set_attr("id", new_id.clone());
                new_item.replace_with_text(text);
                items_mut.append_element(new_item);
                set_slot_item_id(items_mut, &new_id);
                return Ok(());
            }

            if old_id != "0" && references > 1 {
                let new_id = allocated_id.unwrap();
                let mut cloned = items_mut
                    .children_by_tag("Item")
                    .into_iter()
                    .find(|it| it.get_attr("id") == Some(old_id.as_str()))
                    .unwrap()
                    .clone();
                cloned.set_attr("id", new_id.clone());
                cloned.remove_children_by_tag("ModRange");
                cloned.replace_with_text(text);
                items_mut.append_element(cloned);
                set_slot_item_id(items_mut, &new_id);
            } else if old_id == "0" {
                let new_id = allocated_id.unwrap();
                let mut new_item = XmlElement::new("Item");
                new_item.set_attr("id", new_id.clone());
                new_item.replace_with_text(text);
                items_mut.append_element(new_item);
                set_slot_item_id(items_mut, &new_id);
            } else {
                // Sole reference: edit in place and drop stale <ModRange>.
                if let Some(item_el) = items_mut
                    .children
                    .iter_mut()
                    .find_map(|node| match node {
                        XmlNode::Element(el)
                            if el.tag == "Item" && el.get_attr("id") == Some(old_id.as_str()) =>
                        {
                            Some(el)
                        }
                        _ => None,
                    })
                {
                    item_el.remove_children_by_tag("ModRange");
                    item_el.replace_with_text(text);
                }
            }
            Ok(())
        }
        FieldOp::Gem {
            group,
            gem,
            level,
            quality,
            enabled,
        } => {
            let vals = validate_gem_values(*level, *quality, *enabled)?;
            let _ = optional_child(root, "Skills")?
                .ok_or_else(|| bilingual_err("Skills element is required for gem edits"))?;
            let skills_idx = root.find_child_node_index("Skills", 0).unwrap();
            let skills_mut = match &mut root.children[skills_idx] {
                XmlNode::Element(el) => el,
                _ => unreachable!(),
            };
            let active = set_or_parent_mut(skills_mut, "SkillSet", "activeSkillSet")?;
            let g_indices = active_skill_group_node_indices(active);
            let &g_node_idx = g_indices
                .get(*group)
                .ok_or_else(|| bilingual_err("Skill group index out of range"))?;
            let group_el = match &mut active.children[g_node_idx] {
                XmlNode::Element(el) => el,
                _ => unreachable!(),
            };
            let gem_node_idx = group_el
                .find_child_node_index("Gem", *gem)
                .ok_or_else(|| bilingual_err("Gem index out of range"))?;
            if is_protected_group(group_el) {
                return Err(protected_error());
            }
            let gem_el = match &mut group_el.children[gem_node_idx] {
                XmlNode::Element(el) => el,
                _ => unreachable!(),
            };
            let _ = gem_name(gem_el)?;
            for (k, v) in vals {
                gem_el.set_attr(k, v);
            }
            Ok(())
        }
    }
}

/// Apply 1..=128 gem edits atomically via a cloned root. Rejects duplicate `(group, gem)` pairs.
pub fn apply_gem_batch(root: &mut XmlElement, changes: &[GemEdit]) -> Result<()> {
    if root.tag != "PathOfBuilding" && root.tag != "PathOfBuilding2" {
        return Err(bilingual_err("Expected a PathOfBuilding root"));
    }
    if changes.is_empty() || changes.len() > 128 {
        return Err(bilingual_err("Invalid fields for operation: gem_values"));
    }
    let mut trial = root.clone();
    let mut seen: HashSet<(usize, usize)> = HashSet::new();
    for change in changes {
        let key = (change.group, change.gem);
        if !seen.insert(key) {
            return Err(bilingual_err("Duplicate gem edit in batch"));
        }
        apply(
            &mut trial,
            &FieldOp::Gem {
                group: change.group,
                gem: change.gem,
                level: change.level,
                quality: change.quality,
                enabled: change.enabled,
            },
        )?;
    }
    *root = trial;
    Ok(())
}

/// Mutate the active PoB skill set using a trusted gem resolver callback.
pub fn apply_skill_group(
    root: &mut XmlElement,
    op: &SkillGroupOp,
    resolve: impl Fn(&str, &str) -> Result<ResolvedGemAttrs>,
) -> Result<()> {
    if root.tag != "PathOfBuilding" && root.tag != "PathOfBuilding2" {
        return Err(bilingual_err("Expected a PathOfBuilding root"));
    }
    let _ = one_child(root, "Build")?;
    let _ = optional_child(root, "Skills")?;

    let build_gem = |id: &str, role: &str, level: i64, quality: i64, enabled: bool| -> Result<XmlElement> {
        let vals = validate_gem_values(level, quality, enabled)?;
        let attrs = resolve(id, role)?;
        let mut gem = XmlElement::new("Gem");
        gem.set_attr("gemId", attrs.gem_id);
        gem.set_attr("nameSpec", attrs.name_spec);
        gem.set_attr("skillId", attrs.skill_id);
        for (k, v) in vals {
            gem.set_attr(k, v);
        }
        Ok(gem)
    };

    // Clone for atomicity on any error partway through.
    let mut trial = root.clone();

    match op {
        SkillGroupOp::AddGroup {
            id,
            level,
            quality,
            enabled,
        } => {
            let gem = build_gem(id, "active", *level, *quality, *enabled)?;
            let mut new_group = XmlElement::with_attrs(
                "Skill",
                vec![
                    ("enabled".to_string(), "true".to_string()),
                    ("mainActiveSkill".to_string(), "1".to_string()),
                    ("set1".to_string(), "true".to_string()),
                    ("set2".to_string(), "true".to_string()),
                    ("set3".to_string(), "true".to_string()),
                ],
            );
            new_group.append_element(gem);

            if trial.find_child_node_index("Skills", 0).is_none() {
                let mut skills = XmlElement::with_attrs(
                    "Skills",
                    vec![("activeSkillSet".to_string(), "1".to_string())],
                );
                let mut ss = XmlElement::with_attrs(
                    "SkillSet",
                    vec![("id".to_string(), "1".to_string())],
                );
                ss.append_element(new_group);
                skills.append_element(ss);
                trial.append_element(skills);
                let build_idx = trial.find_child_node_index("Build", 0).unwrap();
                if let XmlNode::Element(build) = &mut trial.children[build_idx] {
                    set_primary(build, 1);
                }
            } else {
                let skills_idx = trial.find_child_node_index("Skills", 0).unwrap();
                let had_groups = {
                    let skills_mut = match &mut trial.children[skills_idx] {
                        XmlNode::Element(el) => el,
                        _ => unreachable!(),
                    };
                    let active = set_or_parent_mut(skills_mut, "SkillSet", "activeSkillSet")?;
                    let g_indices = active_skill_group_node_indices(active);
                    if let Some(&last_idx) = g_indices.last() {
                        // Insert right after the last non-removed group (i.e., before tombstones).
                        active.insert_element(last_idx + 1, new_group);
                        true
                    } else {
                        active.insert_element(0, new_group);
                        false
                    }
                };
                if !had_groups {
                    let build_idx = trial.find_child_node_index("Build", 0).unwrap();
                    if let XmlNode::Element(build) = &mut trial.children[build_idx] {
                        set_primary(build, 1);
                    }
                }
            }
        }
        SkillGroupOp::ReplaceGem {
            group,
            gem,
            id,
            level,
            quality,
            enabled,
        } => {
            let skills_idx = trial
                .find_child_node_index("Skills", 0)
                .ok_or_else(|| bilingual_err("Skill group index out of range"))?;
            let skills_mut = match &mut trial.children[skills_idx] {
                XmlNode::Element(el) => el,
                _ => unreachable!(),
            };
            let active = set_or_parent_mut(skills_mut, "SkillSet", "activeSkillSet")?;
            let g_indices = active_skill_group_node_indices(active);
            let &g_node_idx = g_indices
                .get(*group)
                .ok_or_else(|| bilingual_err("Skill group index out of range"))?;
            let group_el = match &mut active.children[g_node_idx] {
                XmlNode::Element(el) => el,
                _ => unreachable!(),
            };
            let old_idx = group_el
                .find_child_node_index("Gem", *gem)
                .ok_or_else(|| bilingual_err("Gem index out of range"))?;
            if is_protected_group(group_el) {
                return Err(protected_error());
            }
            let old_is_support = match &group_el.children[old_idx] {
                XmlNode::Element(el) => gem_is_support(el),
                _ => unreachable!(),
            };
            let new_gem = build_gem(
                id,
                if old_is_support { "support" } else { "active" },
                *level,
                *quality,
                *enabled,
            )?;
            // Preserve surrounding whitespace text nodes (old.tail is the next sibling Text node).
            group_el.children[old_idx] = XmlNode::Element(new_gem);
            if !old_is_support {
                group_el.set_attr("mainActiveSkill", "1");
                group_el.set_attr("mainActiveSkillCalcs", "1");
            }
        }
        SkillGroupOp::PrimaryGroup { group } => {
            let skills_idx = trial
                .find_child_node_index("Skills", 0)
                .ok_or_else(|| bilingual_err("Skill group index out of range"))?;
            let group_count_ok = {
                let skills_el = match &trial.children[skills_idx] {
                    XmlNode::Element(el) => el,
                    _ => unreachable!(),
                };
                let active = set_or_parent(skills_el, "SkillSet", "activeSkillSet")?;
                let groups = skill_groups(active);
                let g = groups
                    .get(*group)
                    .ok_or_else(|| bilingual_err("Skill group index out of range"))?;
                g.children_by_tag("Gem").iter().any(|gem| !gem_is_support(gem))
            };
            if !group_count_ok {
                return Err(CoreError::InvalidInput(
                    "Choose a group with an active gem / 请选择包含主动宝石的技能组".to_string(),
                ));
            }
            let index_1 = *group + 1;
            let build_idx = trial.find_child_node_index("Build", 0).unwrap();
            if let XmlNode::Element(build) = &mut trial.children[build_idx] {
                set_primary(build, index_1);
            }
            sync_calcs_skill_number(&mut trial, index_1);
        }
        SkillGroupOp::RemoveGroup { group } => {
            let skills_idx = trial
                .find_child_node_index("Skills", 0)
                .ok_or_else(|| bilingual_err("Skill group index out of range"))?;
            let index_1 = *group + 1;
            let (total_groups, g_node_idx, protected) = {
                let skills_el = match &trial.children[skills_idx] {
                    XmlNode::Element(el) => el,
                    _ => unreachable!(),
                };
                let active = set_or_parent(skills_el, "SkillSet", "activeSkillSet")?;
                let g_indices = active_skill_group_node_indices(active);
                let &g_node_idx = g_indices
                    .get(*group)
                    .ok_or_else(|| bilingual_err("Skill group index out of range"))?;
                let prot = match &active.children[g_node_idx] {
                    XmlNode::Element(el) => is_protected_group(el),
                    _ => false,
                };
                (g_indices.len(), g_node_idx, prot)
            };
            if protected {
                return Err(protected_error());
            }
            let build_idx = trial.find_child_node_index("Build", 0).unwrap();
            let old_main = match &trial.children[build_idx] {
                XmlNode::Element(b) => main_group_number(Some(b)),
                _ => 1,
            };
            let new_main = {
                let mut n = if old_main == index_1 {
                    1
                } else if old_main > index_1 {
                    old_main - 1
                } else {
                    old_main
                };
                let remaining = total_groups.saturating_sub(1);
                if n > remaining {
                    n = remaining;
                }
                n.max(1)
            };
            if let XmlNode::Element(build) = &mut trial.children[build_idx] {
                set_primary(build, new_main);
            }
            sync_calcs_skill_number(&mut trial, new_main);
            let skills_mut = match &mut trial.children[skills_idx] {
                XmlNode::Element(el) => el,
                _ => unreachable!(),
            };
            let active = set_or_parent_mut(skills_mut, "SkillSet", "activeSkillSet")?;
            active.children.remove(g_node_idx);
        }
        SkillGroupOp::AddSupport {
            group,
            id,
            level,
            quality,
            enabled,
        } => {
            let skills_idx = trial
                .find_child_node_index("Skills", 0)
                .ok_or_else(|| bilingual_err("Skill group index out of range"))?;
            let new_gem = build_gem(id, "support", *level, *quality, *enabled)?;
            let skills_mut = match &mut trial.children[skills_idx] {
                XmlNode::Element(el) => el,
                _ => unreachable!(),
            };
            let active = set_or_parent_mut(skills_mut, "SkillSet", "activeSkillSet")?;
            let g_indices = active_skill_group_node_indices(active);
            let &g_node_idx = g_indices
                .get(*group)
                .ok_or_else(|| bilingual_err("Skill group index out of range"))?;
            let group_el = match &mut active.children[g_node_idx] {
                XmlNode::Element(el) => el,
                _ => unreachable!(),
            };
            if is_protected_group(group_el) {
                return Err(protected_error());
            }
            group_el.append_element(new_gem);
        }
        SkillGroupOp::RemoveSupport { group, gem } => {
            let skills_idx = trial
                .find_child_node_index("Skills", 0)
                .ok_or_else(|| bilingual_err("Skill group index out of range"))?;
            let skills_mut = match &mut trial.children[skills_idx] {
                XmlNode::Element(el) => el,
                _ => unreachable!(),
            };
            let active = set_or_parent_mut(skills_mut, "SkillSet", "activeSkillSet")?;
            let g_indices = active_skill_group_node_indices(active);
            let &g_node_idx = g_indices
                .get(*group)
                .ok_or_else(|| bilingual_err("Skill group index out of range"))?;
            let group_el = match &mut active.children[g_node_idx] {
                XmlNode::Element(el) => el,
                _ => unreachable!(),
            };
            if is_protected_group(group_el) {
                return Err(protected_error());
            }
            let gem_node_idx = group_el
                .find_child_node_index("Gem", *gem)
                .ok_or_else(|| bilingual_err("Gem index out of range"))?;
            let is_sup = match &group_el.children[gem_node_idx] {
                XmlNode::Element(el) => gem_is_support(el),
                _ => false,
            };
            if !is_sup {
                return Err(CoreError::InvalidInput(
                    "Only support gems can be removed here / 此处只能移除辅助宝石".to_string(),
                ));
            }
            group_el.children.remove(gem_node_idx);
        }
    }

    *root = trial;
    Ok(())
}
