//! Write a confirmed `TreePlan` back into the active PoB2 `<Spec>` losslessly.
//!
//! Mirrors upstream `pob_card_tree.py`:
//! - removes stale `<URL>`;
//! - preserves canonical child order (`URL`, `WeaponSet1..3`, `Sockets`, `Overrides`);
//! - rejects jewel socket removal (occupied or empty);
//! - enforces `treeVersion` matching the DataPack's `passive_meta.meta.data_version`;
//! - validates atomically on a cloned DOM before committing.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::OnceLock;

use regex::Regex;
use serde::{Deserialize, Serialize};

use crate::model::TreePlan;
use crate::pob::xml_dom::{XmlElement, XmlNode};
use crate::{CoreError, Result};

const ATTRS: &[&str] = &["str", "dex", "int"];

fn attr_node_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)^Attribute\b|\(能力\)|任何能力值\+5|\+5 to any Attribute").unwrap()
    })
}

fn is_ascii_digits(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit())
}

fn fail(reason: impl std::fmt::Display) -> CoreError {
    CoreError::InvalidInput(format!("Unsafe tree write-back: {reason}"))
}

fn normalize_version(v: &str) -> String {
    v.trim()
        .replace('-', "_")
        .replace('.', "_")
        .trim_start_matches('v')
        .to_string()
}

fn dedupe_ids(values: &[String], field: &str) -> Result<Vec<String>> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for v in values {
        if !is_ascii_digits(v) {
            return Err(fail(format!(
                "invalid node id in {field} / {field} 含无效节点 ID"
            )));
        }
        if seen.insert(v.clone()) {
            out.push(v.clone());
        }
    }
    Ok(out)
}

fn parse_csv_ids(raw: Option<&str>, field: &str) -> Result<Vec<String>> {
    let Some(s) = raw else {
        return Ok(Vec::new());
    };
    let parts: Vec<String> = s
        .split(',')
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .map(str::to_string)
        .collect();
    dedupe_ids(&parts, field)
}

fn sorted_numeric(ids: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut vec: Vec<String> = ids.into_iter().collect();
    vec.sort_by_key(|s| s.parse::<u64>().unwrap_or(0));
    vec
}

/// Minimal passive-node metadata needed for safe PoB2 tree write-back.
#[derive(Debug, Clone)]
pub struct TreeWriteNode {
    pub name: String,
    pub node_type: String,
    pub ascendancy: String,
    pub is_dnt: bool,
    pub stats: Vec<String>,
}

/// Passive tree metadata reference used by `apply_tree` (pure, zero SQLite coupling).
#[derive(Debug, Clone)]
pub struct TreeWriteRef {
    pub data_version: String,
    pub nodes: HashMap<String, TreeWriteNode>,
    pub class_starts: HashMap<String, String>,
    pub ascendancy_starts: HashMap<String, String>,
}

impl TreeWriteRef {
    fn is_attr_node(&self, node_id: &str) -> bool {
        let Some(node) = self.nodes.get(node_id) else {
            return false;
        };
        if !node.ascendancy.is_empty() {
            return false;
        }
        let mut combined = node.name.clone();
        for s in &node.stats {
            combined.push(' ');
            combined.push_str(s);
        }
        attr_node_re().is_match(&combined)
    }

    fn verify_identity(
        &self,
        value: &str,
        starts: &HashMap<String, String>,
        expected_start: &str,
        field: &str,
    ) -> Result<()> {
        let value = value.trim();
        let expected = starts.get(value).map(String::as_str).or_else(|| {
            let folded = value.to_lowercase();
            starts.iter().find_map(|(name, start)| {
                let n_low = name.to_lowercase();
                let before = name.split('(').next().unwrap_or("").to_lowercase();
                let after = name
                    .rsplit('(')
                    .next()
                    .unwrap_or("")
                    .trim_end_matches(')')
                    .to_lowercase();
                if folded == n_low || folded == before || folded == after {
                    Some(start.as_str())
                } else {
                    None
                }
            })
        });
        if expected != Some(expected_start) {
            return Err(fail(format!(
                "{field} does not match the current build / {field} 与当前构筑不一致"
            )));
        }
        Ok(())
    }
}

/// Deterministic summary returned by `apply_tree`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TreeWriteSummary {
    pub active_spec: usize,
    pub tree_version: String,
    pub nodes: usize,
    pub weapon_sets: BTreeMap<String, usize>,
    pub attr_choices: usize,
}

fn set_weapon_set(spec: &mut XmlElement, number: usize, nodes: &[String]) {
    let tag = format!("WeaponSet{number}");
    let pos = spec.find_child_node_index(&tag, 0);
    let idx = if let Some(p) = pos {
        p
    } else {
        // Keep canonical PoB ordering: URL, WeaponSet1..3, Sockets, Overrides.
        let mut insert_at = spec.children.len();
        let later: Vec<String> = ((number + 1)..=3).map(|n| format!("WeaponSet{n}")).collect();
        for (i, child) in spec.children.iter().enumerate() {
            if let XmlNode::Element(el) = child {
                if el.tag == "Sockets"
                    || el.tag == "Overrides"
                    || later.iter().any(|l| l == &el.tag)
                {
                    insert_at = i;
                    break;
                }
            }
        }
        spec.insert_element(insert_at, XmlElement::new(tag));
        insert_at
    };
    if let XmlNode::Element(el) = &mut spec.children[idx] {
        el.remove_attr("nodes");
        if !nodes.is_empty() {
            el.set_attr("nodes", nodes.join(","));
        }
    }
}

/// Apply `plan` to `root`'s active `<Spec>` atomically.
pub fn apply_tree(
    root: &mut XmlElement,
    plan: &TreePlan,
    tree_ref: &TreeWriteRef,
) -> Result<TreeWriteSummary> {
    if root.tag != "PathOfBuilding2" {
        return Err(fail("expected PathOfBuilding2 root / 需要 PathOfBuilding2 根元素"));
    }
    let tree_el = root
        .child("Tree")
        .ok_or_else(|| fail("missing Tree / 缺少 Tree"))?;
    let active_spec: usize = tree_el
        .get_attr("activeSpec")
        .unwrap_or("")
        .parse()
        .map_err(|_| fail("invalid activeSpec / activeSpec 无效"))?;
    let specs = tree_el.children_by_tag("Spec");
    if active_spec < 1 || active_spec > specs.len() {
        return Err(fail("invalid activeSpec / activeSpec 无效"));
    }
    let spec = specs[active_spec - 1];

    let meta_version = normalize_version(&tree_ref.data_version);
    if meta_version.is_empty()
        || normalize_version(spec.get_attr("treeVersion").unwrap_or("")) != meta_version
    {
        return Err(fail(
            "tree version differs from the local database / 天赋树版本与本地数据库不一致",
        ));
    }
    if !plan.jewel_radii.is_empty() {
        return Err(fail("jewel radii cannot be written back / 珠宝半径无法写回"));
    }
    if plan.anoint.as_deref().is_some_and(|s| !s.is_empty()) {
        return Err(fail("anoints cannot be written back / 涂油无法写回"));
    }

    let class_start = plan.class_start.as_str();
    let asc_start = plan.ascendancy_start.as_str();
    if !is_ascii_digits(class_start) || !is_ascii_digits(asc_start) {
        return Err(fail(
            "missing class or ascendancy start / 缺少职业或升华起点",
        ));
    }
    tree_ref.verify_identity(&plan.class, &tree_ref.class_starts, class_start, "class")?;
    tree_ref.verify_identity(
        &plan.ascendancy,
        &tree_ref.ascendancy_starts,
        asc_start,
        "ascendancy",
    )?;
    let build = root
        .child("Build")
        .ok_or_else(|| fail("missing Build / 缺少 Build"))?;
    tree_ref.verify_identity(
        build.get_attr("className").unwrap_or(""),
        &tree_ref.class_starts,
        class_start,
        "current class",
    )?;
    tree_ref.verify_identity(
        build.get_attr("ascendClassName").unwrap_or(""),
        &tree_ref.ascendancy_starts,
        asc_start,
        "current ascendancy",
    )?;

    let class_node = tree_ref.nodes.get(class_start).ok_or_else(|| {
        fail("unknown class start / 未知职业起点")
    })?;
    if class_node.node_type != "职业起点" && class_node.node_type != "Class Start" {
        return Err(fail("unknown class start / 未知职业起点"));
    }
    let asc_node = tree_ref
        .nodes
        .get(asc_start)
        .filter(|n| !n.ascendancy.is_empty())
        .ok_or_else(|| fail("unknown ascendancy start / 未知升华起点"))?;

    let mut current_all: HashSet<String> = parse_csv_ids(spec.get_attr("nodes"), "nodes")?
        .into_iter()
        .collect();
    for number in 1..=3 {
        let tag = format!("WeaponSet{number}");
        if let Some(ws) = spec.child(&tag) {
            for nid in parse_csv_ids(ws.get_attr("nodes"), &tag)? {
                current_all.insert(nid);
            }
        }
    }
    if current_all.iter().any(|nid| !tree_ref.nodes.contains_key(nid)) {
        return Err(fail(
            "unknown node in current Spec / 当前 Spec 含未知节点",
        ));
    }
    if !current_all.contains(class_start) || !current_all.contains(asc_start) {
        return Err(fail(
            "class/ascendancy differs from the current build / 职业或升华与当前构筑不一致",
        ));
    }

    let main_ids = dedupe_ids(&plan.passives, "passives")?;
    let asc_ids = dedupe_ids(&plan.ascendancy_passives, "ascendancy_passives")?;
    let ws_ids = [
        dedupe_ids(&plan.weapon_set_1, "weapon_set_1")?,
        dedupe_ids(&plan.weapon_set_2, "weapon_set_2")?,
        dedupe_ids(&plan.weapon_set_3, "weapon_set_3")?,
    ];

    for group in [main_ids.as_slice(), asc_ids.as_slice(), ws_ids[0].as_slice(), ws_ids[1].as_slice(), ws_ids[2].as_slice()] {
        for nid in group {
            let Some(node) = tree_ref.nodes.get(nid) else {
                return Err(fail(format!(
                    "unknown or unsupported node {nid} / 未知或不支持的节点 {nid}"
                )));
            };
            if node.is_dnt || node.node_type == "专精" || node.node_type == "Mastery" {
                return Err(fail(format!(
                    "unknown or unsupported node {nid} / 未知或不支持的节点 {nid}"
                )));
            }
        }
    }

    for nid in &main_ids {
        if !tree_ref.nodes[nid].ascendancy.is_empty() {
            return Err(fail("ascendancy node in passives / 升华节点出现在主干中"));
        }
    }
    for nid in &asc_ids {
        let node = &tree_ref.nodes[nid];
        if node.ascendancy.is_empty() {
            return Err(fail(
                "non-ascendancy node in ascendancy list / 升华列表含非升华节点",
            ));
        }
        if node.ascendancy != asc_node.ascendancy {
            return Err(fail("cross-ascendancy nodes / 跨升华节点"));
        }
    }

    let ws_sets: [HashSet<String>; 3] = [
        ws_ids[0].iter().cloned().collect(),
        ws_ids[1].iter().cloned().collect(),
        ws_ids[2].iter().cloned().collect(),
    ];
    for i in 0..3 {
        for j in (i + 1)..3 {
            if ws_sets[i].intersection(&ws_sets[j]).next().is_some() {
                return Err(fail(
                    "node repeated across weapon sets / 节点跨武器套重复",
                ));
            }
        }
        for nid in &ws_ids[i] {
            if !tree_ref.nodes[nid].ascendancy.is_empty() {
                return Err(fail("ascendancy node in weapon set / 武器套含升华节点"));
            }
        }
    }

    let mut new_all: HashSet<String> = HashSet::new();
    for nid in &main_ids {
        new_all.insert(nid.clone());
    }
    for nid in &asc_ids {
        new_all.insert(nid.clone());
    }
    new_all.insert(class_start.to_string());
    new_all.insert(asc_start.to_string());
    for ws in &ws_sets {
        for nid in ws {
            new_all.insert(nid.clone());
        }
    }

    for (nid, attr) in &plan.attr_choices {
        if !new_all.contains(nid) || !ATTRS.contains(&attr.as_str()) || !tree_ref.is_attr_node(nid)
        {
            return Err(fail("invalid attribute choice / 无效属性选择"));
        }
    }

    // Jewel socket protection (occupied AND empty sockets).
    if let Some(sockets) = spec.child("Sockets") {
        for sock in sockets.children_by_tag("Socket") {
            let nid = sock.get_attr("nodeId").unwrap_or("");
            if !is_ascii_digits(nid) {
                return Err(fail("invalid socket node / 珠宝插槽节点无效"));
            }
            let item_id = sock.get_attr("itemId").unwrap_or("0");
            if item_id != "0" && !item_id.is_empty() && !new_all.contains(nid) {
                return Err(fail(
                    "removing an occupied jewel socket / 将移除已插珠宝的插槽",
                ));
            }
            if !new_all.contains(nid) {
                return Err(fail("removing a jewel socket / 将移除珠宝插槽"));
            }
        }
    }

    // Existing AttributeOverride validation & merge.
    let mut old_attr: HashMap<String, String> = HashMap::new();
    if let Some(overrides) = spec.child("Overrides") {
        let ao_list = overrides.children_by_tag("AttributeOverride");
        if ao_list.len() > 1 {
            return Err(fail(
                "ambiguous attribute overrides / 多个属性覆盖组，无法安全写回",
            ));
        }
        for child in ao_list {
            for &attr in ATTRS {
                for nid in parse_csv_ids(child.get_attr(&format!("{attr}Nodes")), "AttributeOverride")? {
                    if let Some(prev) = old_attr.get(&nid) {
                        if prev != attr {
                            return Err(fail(
                                "conflicting AttributeOverride / AttributeOverride 属性冲突",
                            ));
                        }
                    } else {
                        old_attr.insert(nid, attr.to_string());
                    }
                }
            }
        }
        for nid in old_attr.keys() {
            if !current_all.contains(nid) || !tree_ref.is_attr_node(nid) {
                return Err(fail(
                    "invalid existing AttributeOverride / 现有 AttributeOverride 无效",
                ));
            }
        }
    }

    let mut effective_choices: BTreeMap<String, String> = old_attr
        .into_iter()
        .filter(|(nid, _)| new_all.contains(nid))
        .collect();
    for (nid, attr) in &plan.attr_choices {
        effective_choices.insert(nid.clone(), attr.clone());
    }

    let spec_nodes = sorted_numeric(new_all);
    let weapon_sets: [Vec<String>; 3] = [
        sorted_numeric(ws_sets[0].clone()),
        sorted_numeric(ws_sets[1].clone()),
        sorted_numeric(ws_sets[2].clone()),
    ];

    // Commit mutations on the target spec.
    let tree_idx = root.find_child_node_index("Tree", 0).unwrap();
    let tree_mut = match &mut root.children[tree_idx] {
        XmlNode::Element(el) => el,
        _ => unreachable!(),
    };
    let spec_node_idx = tree_mut.find_child_node_index("Spec", active_spec - 1).unwrap();
    let spec_mut = match &mut tree_mut.children[spec_node_idx] {
        XmlNode::Element(el) => el,
        _ => unreachable!(),
    };

    // Remove stale <URL>.
    spec_mut.remove_first_child("URL");
    spec_mut.set_attr("nodes", spec_nodes.join(","));
    for number in 1..=3 {
        set_weapon_set(spec_mut, number, &weapon_sets[number - 1]);
    }

    let had_overrides = spec_mut.find_child_node_index("Overrides", 0).is_some();
    for &attr in ATTRS {
        let selected: Vec<String> = sorted_numeric(
            effective_choices
                .iter()
                .filter(|(_, v)| v.as_str() == attr)
                .map(|(k, _)| k.clone()),
        );
        if selected.is_empty() && !had_overrides && spec_mut.find_child_node_index("Overrides", 0).is_none() {
            continue;
        }
        let ov_idx = match spec_mut.find_child_node_index("Overrides", 0) {
            Some(i) => i,
            None => {
                spec_mut.append_element(XmlElement::new("Overrides"));
                spec_mut.children.len() - 1
            }
        };
        let ov_mut = match &mut spec_mut.children[ov_idx] {
            XmlNode::Element(el) => el,
            _ => unreachable!(),
        };
        let ao_idx = match ov_mut.find_child_node_index("AttributeOverride", 0) {
            Some(i) => i,
            None => {
                ov_mut.append_element(XmlElement::new("AttributeOverride"));
                ov_mut.children.len() - 1
            }
        };
        let ao_mut = match &mut ov_mut.children[ao_idx] {
            XmlNode::Element(el) => el,
            _ => unreachable!(),
        };
        let attr_name = format!("{attr}Nodes");
        ao_mut.remove_attr(&attr_name);
        if !selected.is_empty() {
            ao_mut.set_attr(attr_name, selected.join(","));
        }
    }

    if let Some(ov_idx) = spec_mut.find_child_node_index("Overrides", 0) {
        let remove_ov = {
            let ov_mut = match &mut spec_mut.children[ov_idx] {
                XmlNode::Element(el) => el,
                _ => unreachable!(),
            };
            if let Some(ao_idx) = ov_mut.find_child_node_index("AttributeOverride", 0) {
                let empty_attrs = match &ov_mut.children[ao_idx] {
                    XmlNode::Element(el) => el.attrs.is_empty(),
                    _ => false,
                };
                if empty_attrs {
                    ov_mut.children.remove(ao_idx);
                }
            }
            ov_mut.child_elements().is_empty()
        };
        if remove_ov {
            spec_mut.children.remove(ov_idx);
        }
    }

    let mut ws_counts = BTreeMap::new();
    for number in 1..=3 {
        ws_counts.insert(number.to_string(), weapon_sets[number - 1].len());
    }

    Ok(TreeWriteSummary {
        active_spec,
        tree_version: meta_version,
        nodes: spec_nodes.len(),
        weapon_sets: ws_counts,
        attr_choices: effective_choices.len(),
    })
}

/// Load `TreeWriteRef` lazily cached on `DataPack` (zero-copy `Arc`).
#[cfg(feature = "datapack")]
pub fn load_tree_write_ref_cached(
    pack: &crate::datapack::DataPack,
) -> Result<std::sync::Arc<TreeWriteRef>> {
    pack.get_or_try_init_pob_tree_write_ref(|| load_tree_write_ref_uncached(pack))
}

/// Load `TreeWriteRef` directly from `core.sqlite` (backed by lazy `DataPack` cache).
#[cfg(feature = "datapack")]
pub fn load_tree_write_ref(pack: &crate::datapack::DataPack) -> Result<TreeWriteRef> {
    Ok((*load_tree_write_ref_cached(pack)?).clone())
}

#[cfg(feature = "datapack")]
fn load_tree_write_ref_uncached(pack: &crate::datapack::DataPack) -> Result<TreeWriteRef> {
    let meta = pack
        .read_core_kv("passive_meta", "meta")?
        .ok_or_else(|| CoreError::DataPack("missing passive_meta.meta".to_string()))?;
    let data_version = meta
        .get("data_version")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    let class_starts_val = pack
        .read_core_kv("passive_meta", "class_starts")?
        .unwrap_or_else(|| serde_json::Value::Object(Default::default()));
    let class_starts: HashMap<String, String> = serde_json::from_value(class_starts_val)
        .map_err(|e| CoreError::DataPack(format!("invalid class_starts: {e}")))?;

    let asc_starts_val = pack
        .read_core_kv("passive_meta", "ascendancy_starts")?
        .unwrap_or_else(|| serde_json::Value::Object(Default::default()));
    let ascendancy_starts: HashMap<String, String> = serde_json::from_value(asc_starts_val)
        .map_err(|e| CoreError::DataPack(format!("invalid ascendancy_starts: {e}")))?;

    let nodes = pack.with_conn(None, |conn| {
        let mut stmt = conn.prepare_cached(
            "SELECT id, name, node_type, ascendancy, is_dnt, stats_json FROM passive_nodes",
        )?;
        let mut map = HashMap::new();
        let rows = stmt.query_map([], |row| {
            let id: String = row.get(0)?;
            let name: String = row.get(1)?;
            let node_type: Option<String> = row.get(2)?;
            let ascendancy: Option<String> = row.get(3)?;
            let is_dnt: i64 = row.get(4)?;
            let stats_json: String = row.get(5)?;
            Ok((id, name, node_type, ascendancy, is_dnt, stats_json))
        })?;
        for r in rows {
            let (id, name, node_type, ascendancy, is_dnt, stats_json) = r?;
            let stats: Vec<String> = serde_json::from_str(&stats_json).unwrap_or_default();
            map.insert(
                id,
                TreeWriteNode {
                    name,
                    node_type: node_type.unwrap_or_default(),
                    ascendancy: ascendancy.unwrap_or_default(),
                    is_dnt: is_dnt != 0,
                    stats,
                },
            );
        }
        Ok(map)
    })?;

    Ok(TreeWriteRef {
        data_version,
        nodes,
        class_starts,
        ascendancy_starts,
    })
}

/// Apply `plan` to `root`'s active `<Spec>` using lazily cached metadata from `pack`.
#[cfg(feature = "datapack")]
pub fn apply_tree_with_pack(
    root: &mut XmlElement,
    plan: &TreePlan,
    pack: &crate::datapack::DataPack,
) -> Result<TreeWriteSummary> {
    let tree_ref = load_tree_write_ref_cached(pack)?;
    apply_tree(root, plan, &tree_ref)
}
