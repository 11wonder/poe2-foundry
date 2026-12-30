//! Stateless passive tree planner editor (BFS add, remove, dead-end pruning,
//! anchor reconnection, weapon sets I–III, attribute choices, jewel radius remote alloc)
//! and numeric passive stat aggregator.

use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};

use regex::Regex;
use serde::{Deserialize, Serialize};

#[cfg(feature = "datapack")]
use crate::Result;
#[cfg(feature = "datapack")]
use crate::datapack::DataPack;
use crate::model::{JewelRadiusConfig, Lang, TreePlan};

use super::graph::{PassiveGraph, PassiveNode, is_asc_start_type, is_class_start_type};

/// Radius geometry & remote-allocation metadata for planner jewels.
#[derive(Debug, Clone, Copy)]
pub struct JewelRadiusSpec {
    pub key: &'static str,
    pub r: f64,
    pub inner: f64,
    pub remote: bool,
}

pub const PLANNER_JEWEL_RADII: &[JewelRadiusSpec] = &[
    JewelRadiusSpec { key: "small",            r: 700.0,  inner: 0.0,    remote: false },
    JewelRadiusSpec { key: "medium",           r: 805.0,  inner: 0.0,    remote: false },
    JewelRadiusSpec { key: "large",            r: 910.0,  inner: 0.0,    remote: false },
    JewelRadiusSpec { key: "veryLarge",        r: 1050.0, inner: 0.0,    remote: false },
    JewelRadiusSpec { key: "ring_tiny",        r: 665.0,  inner: 455.0,  remote: true  },
    JewelRadiusSpec { key: "ring_small",       r: 770.0,  inner: 560.0,  remote: true  },
    JewelRadiusSpec { key: "ring_medium",      r: 875.0,  inner: 665.0,  remote: true  },
    JewelRadiusSpec { key: "ring_mediumLarge", r: 980.0,  inner: 770.0,  remote: true  },
    JewelRadiusSpec { key: "ring_large",       r: 1085.0, inner: 875.0,  remote: true  },
    JewelRadiusSpec { key: "ring_veryLarge",   r: 1190.0, inner: 980.0,  remote: true  },
    JewelRadiusSpec { key: "ring_massive",     r: 1365.0, inner: 1155.0, remote: true  },
    JewelRadiusSpec { key: "ring_huge",        r: 1470.0, inner: 1260.0, remote: true  },
    JewelRadiusSpec { key: "fromNothing",      r: 700.0,  inner: 0.0,    remote: true  },
];

pub fn jewel_radius_spec(size_key: &str) -> Option<&'static JewelRadiusSpec> {
    PLANNER_JEWEL_RADII.iter().find(|s| s.key == size_key)
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct JewelRadiusCmd {
    pub node: String,
    #[serde(default = "default_medium")]
    pub size: String,
    #[serde(default)]
    pub color: Option<String>,
}

fn default_medium() -> String {
    "medium".to_string()
}

fn default_pool() -> String {
    "main".to_string()
}

fn default_true() -> bool {
    true
}

/// Stateless command accepted by `apply_planner_edit`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlannerEditCmd {
    #[serde(default)]
    pub add_targets: Vec<String>,
    #[serde(default)]
    pub remove_targets: Vec<String>,
    #[serde(default = "default_pool")]
    pub pool: String,
    #[serde(default = "default_true")]
    pub trim_dead_ends: bool,
    #[serde(default = "default_true")]
    pub reconnect_detached: bool,
    #[serde(default)]
    pub set_jewels: Vec<JewelRadiusCmd>,
    #[serde(default)]
    pub remove_jewels: Vec<String>,
    #[serde(default)]
    pub set_anoint: Option<String>,
    #[serde(default)]
    pub default_attr: Option<String>,
    #[serde(default)]
    pub plan_name: Option<String>,
}

impl Default for PlannerEditCmd {
    fn default() -> Self {
        Self {
            add_targets: Vec::new(),
            remove_targets: Vec::new(),
            pool: default_pool(),
            trim_dead_ends: true,
            reconnect_detached: true,
            set_jewels: Vec::new(),
            remove_jewels: Vec::new(),
            set_anoint: None,
            default_attr: None,
            plan_name: None,
        }
    }
}

/// Outcome returned by `apply_planner_edit` matching upstream `edit_live_planner_tree`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlannerEditOutcome {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub points_before: usize,
    pub points_after: usize,
    pub points_delta: isize,
    pub asc_before: usize,
    pub asc_after: usize,
    pub added_count: usize,
    pub removed_count: usize,
    pub added_notables_keystones: Vec<String>,
    pub removed_notables_keystones: Vec<String>,
    pub warnings: Vec<String>,
    pub updated_tree: TreePlan,
    pub message: String,
}

#[inline]
fn is_special(nd: &PassiveNode) -> bool {
    nd.is_blighted || nd.is_dnt
}

#[inline]
fn is_anchor(nd: &PassiveNode) -> bool {
    nd.is_notable
        || nd.is_keystone
        || nd.is_jewel_socket
        || matches!(
            nd.node_type.as_str(),
            "核心天赋" | "基石天赋" | "珠宝插槽" | "核心天賦" | "基石天賦" | "珠寶插槽" | "Notable" | "Keystone" | "Jewel Socket"
        )
}

#[inline]
fn can_enter(
    nd: &PassiveNode,
    pool: &str,
    class_start: &str,
    asc_name: &str,
    asc_start: &str,
) -> bool {
    if is_special(nd) {
        return false;
    }
    if pool == "asc" {
        return !nd.ascendancy.is_empty()
            && (asc_name.is_empty() || nd.ascendancy == asc_name)
            && (!is_asc_start_type(&nd.node_type) || nd.id == asc_start);
    }
    if !nd.ascendancy.is_empty() {
        return false;
    }
    if is_class_start_type(&nd.node_type) && nd.id != class_start {
        return false;
    }
    true
}

fn is_remote_allocatable(
    nid: &str,
    nodes: &HashMap<String, PassiveNode>,
    jewel_radii: &BTreeMap<String, JewelRadiusConfig>,
) -> bool {
    let Some(nd) = nodes.get(nid) else {
        return false;
    };
    if !nd.ascendancy.is_empty()
        || is_special(nd)
        || is_class_start_type(&nd.node_type)
        || is_asc_start_type(&nd.node_type)
    {
        return false;
    }
    let (Some(nx), Some(ny)) = (nd.x, nd.y) else {
        return false;
    };
    for (cid, jcfg) in jewel_radii {
        if !jcfg.enabled || cid == nid {
            continue;
        }
        let Some(spec) = jewel_radius_spec(&jcfg.size) else {
            continue;
        };
        if !spec.remote {
            continue;
        }
        let Some(cn) = nodes.get(cid) else {
            continue;
        };
        let (Some(cx), Some(cy)) = (cn.x, cn.y) else {
            continue;
        };
        let d = (nx - cx).hypot(ny - cy);
        if spec.inner <= d && d <= spec.r {
            return true;
        }
    }
    false
}

fn connected_set(
    start_id: &str,
    alloc_set: &HashSet<String>,
    nodes: &HashMap<String, PassiveNode>,
    pool: &str,
    class_start: &str,
    asc_name: &str,
    asc_start: &str,
) -> HashSet<String> {
    let mut reach = HashSet::new();
    if start_id.is_empty() || !alloc_set.contains(start_id) || !nodes.contains_key(start_id) {
        return reach;
    }
    reach.insert(start_id.to_string());
    let mut stack = vec![start_id.to_string()];
    while let Some(cur) = stack.pop() {
        let Some(cur_nd) = nodes.get(&cur) else {
            continue;
        };
        for nb in &cur_nd.neighbors {
            if !alloc_set.contains(nb) || reach.contains(nb) {
                continue;
            }
            let Some(nd) = nodes.get(nb) else {
                continue;
            };
            if !can_enter(nd, pool, class_start, asc_name, asc_start) {
                continue;
            }
            reach.insert(nb.clone());
            stack.push(nb.clone());
        }
    }
    reach
}

fn bfs_path(
    seeds: &HashSet<String>,
    target_id: &str,
    nodes: &HashMap<String, PassiveNode>,
    pool: &str,
    class_start: &str,
    asc_name: &str,
    asc_start: &str,
    blocked: Option<&HashSet<String>>,
) -> Option<Vec<String>> {
    if seeds.contains(target_id) {
        return Some(vec![target_id.to_string()]);
    }
    if blocked.is_some_and(|b| b.contains(target_id)) {
        return None;
    }
    let tnd = nodes.get(target_id)?;
    if !can_enter(tnd, pool, class_start, asc_name, asc_start) {
        return None;
    }

    let mut sorted_seeds: Vec<&String> = seeds.iter().collect();
    sorted_seeds.sort();

    let mut prev: HashMap<String, Option<String>> = HashMap::new();
    let mut q = VecDeque::new();
    for s in sorted_seeds {
        if nodes.contains_key(s) {
            prev.insert(s.clone(), None);
            q.push_back(s.clone());
        }
    }

    while let Some(cur) = q.pop_front() {
        let Some(cur_nd) = nodes.get(&cur) else {
            continue;
        };
        for nb in &cur_nd.neighbors {
            if prev.contains_key(nb) || blocked.is_some_and(|b| b.contains(nb)) {
                continue;
            }
            let Some(nd) = nodes.get(nb) else {
                continue;
            };
            if !can_enter(nd, pool, class_start, asc_name, asc_start) {
                continue;
            }
            prev.insert(nb.clone(), Some(cur.clone()));
            if nb == target_id {
                let mut path = Vec::new();
                let mut step = Some(nb.clone());
                while let Some(node) = step {
                    let p = prev.get(&node).cloned().flatten();
                    path.push(node);
                    step = p;
                }
                path.reverse();
                return Some(path);
            }
            q.push_back(nb.clone());
        }
    }
    None
}

fn is_attr_travel_node(node: &PassiveNode) -> bool {
    let low_name = node.name.to_lowercase();
    if low_name.starts_with("attribute") || node.name.contains("(能力)") {
        return true;
    }
    node.stats.iter().any(|s| {
        s.contains("任何能力值+5")
            || s.to_lowercase().contains("+5 to any attribute")
            || s.contains("(能力)")
    })
}

fn split_bilingual_parts(name: &str) -> Vec<String> {
    let trimmed = name.trim();
    let mut parts = vec![trimmed.to_lowercase()];
    if let (Some(open), Some(close)) = (trimmed.find('('), trimmed.rfind(')')) {
        if close == trimmed.len() - 1 && open > 0 && open < close {
            parts.push(trimmed[..open].trim().to_lowercase());
            parts.push(trimmed[open + 1..close].trim().to_lowercase());
        }
    }
    parts
}

fn resolve_planner_target(
    token: &str,
    nodes: &HashMap<String, PassiveNode>,
    pool: &str,
    asc_name: &str,
    prefer_allocated: Option<&HashSet<String>>,
    ref_points: &[(f64, f64)],
) -> Option<String> {
    let mut raw = token.trim();
    if raw.is_empty() {
        return None;
    }
    if let Some(stripped) = raw.strip_prefix('#') {
        raw = stripped.trim();
    }
    if nodes.contains_key(raw) {
        return Some(raw.to_string());
    }
    let low = raw.to_lowercase();

    let mut candidates: Vec<(i32, f64, String)> = Vec::new();
    for (nid, nd) in nodes {
        if is_special(nd) {
            continue;
        }
        let is_asc = !nd.ascendancy.is_empty();
        if pool == "asc" {
            if !is_asc || (!asc_name.is_empty() && nd.ascendancy != asc_name) {
                continue;
            }
        } else if is_asc {
            continue;
        }
        let parts = split_bilingual_parts(&nd.name);
        let match_tier = if parts.iter().any(|p| p == &low) {
            0
        } else if parts.iter().any(|p| !p.is_empty() && p.contains(&low)) {
            1
        } else {
            continue;
        };

        let in_alloc_bonus = match prefer_allocated {
            Some(pa) if !pa.is_empty() && !pa.contains(nid) => 10,
            _ => 0,
        };
        let anchor_bonus = if is_anchor(nd) { 0 } else { 3 };
        let dist = match (ref_points.is_empty(), nd.x, nd.y) {
            (false, Some(nx), Some(ny)) => ref_points
                .iter()
                .map(|&(rx, ry)| (nx - rx).hypot(ny - ry))
                .fold(f64::INFINITY, f64::min),
            _ => 1e9,
        };
        let rank_key = match_tier * 100 + in_alloc_bonus + anchor_bonus;
        candidates.push((rank_key, dist, nid.clone()));
    }

    candidates.sort_by(|a, b| {
        a.0.cmp(&b.0)
            .then_with(|| a.1.partial_cmp(&b.1).unwrap_or(std::cmp::Ordering::Equal))
            .then_with(|| a.2.cmp(&b.2))
    });
    candidates.into_iter().next().map(|c| c.2)
}

fn ref_points(
    nodes: &HashMap<String, PassiveNode>,
    shared: &HashSet<String>,
    ws1: &HashSet<String>,
    ws2: &HashSet<String>,
    ws3: &HashSet<String>,
) -> Vec<(f64, f64)> {
    let mut pts = Vec::new();
    for nid in shared.iter().chain(ws1).chain(ws2).chain(ws3) {
        if let Some(nd) = nodes.get(nid) {
            if let (Some(x), Some(y)) = (nd.x, nd.y) {
                pts.push((x, y));
            }
        }
    }
    pts
}

fn dedup_clean_vec(items: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for x in items {
        let s = x.trim().to_string();
        if !s.is_empty() && seen.insert(s.clone()) {
            out.push(s);
        }
    }
    out
}

/// Apply a planner edit command purely against an in-memory `PassiveGraph`.
pub fn apply_planner_edit_with_graph(
    tree_plan: &TreePlan,
    cmd: &PlannerEditCmd,
    graph: &PassiveGraph,
    lang: Lang,
) -> PlannerEditOutcome {
    let is_en = lang == Lang::En;
    let nodes = &graph.nodes;

    if tree_plan.class_start.is_empty() || !nodes.contains_key(&tree_plan.class_start) {
        let err = if is_en {
            "No active Passive Tree found on the right panel. Ask the player to open the Passive Tree tab first."
        } else {
            "未读取到右侧天赋规划器的有效状态，请先在右侧打开天赋树标签页。"
        };
        return PlannerEditOutcome {
            ok: false,
            error: Some(err.to_string()),
            points_before: 0,
            points_after: 0,
            points_delta: 0,
            asc_before: 0,
            asc_after: 0,
            added_count: 0,
            removed_count: 0,
            added_notables_keystones: Vec::new(),
            removed_notables_keystones: Vec::new(),
            warnings: Vec::new(),
            updated_tree: tree_plan.clone(),
            message: err.to_string(),
        };
    }

    let pool_norm = match cmd.pool.trim().to_ascii_lowercase().as_str() {
        "set1" => "set1",
        "set2" => "set2",
        "set3" => "set3",
        "asc" => "asc",
        _ => "main",
    };

    let class_start = tree_plan.class_start.clone();
    let asc_name = tree_plan.ascendancy.clone();
    let asc_start = if !tree_plan.ascendancy_start.is_empty() {
        tree_plan.ascendancy_start.clone()
    } else if !asc_name.is_empty() {
        graph
            .ascendancy_starts
            .get(&asc_name)
            .cloned()
            .unwrap_or_default()
    } else {
        String::new()
    };

    let mut shared: HashSet<String> = dedup_clean_vec(tree_plan.passives.clone())
        .into_iter()
        .collect();
    shared.insert(class_start.clone());
    let mut ws1: HashSet<String> = dedup_clean_vec(tree_plan.weapon_set_1.clone())
        .into_iter()
        .collect();
    let mut ws2: HashSet<String> = dedup_clean_vec(tree_plan.weapon_set_2.clone())
        .into_iter()
        .collect();
    let mut ws3: HashSet<String> = dedup_clean_vec(tree_plan.weapon_set_3.clone())
        .into_iter()
        .collect();
    let mut asc_set: HashSet<String> = dedup_clean_vec(tree_plan.ascendancy_passives.clone())
        .into_iter()
        .collect();
    if !asc_start.is_empty() {
        asc_set.insert(asc_start.clone());
    }

    let mut jewel_radii: BTreeMap<String, JewelRadiusConfig> = BTreeMap::new();
    for (jid, jcfg) in &tree_plan.jewel_radii {
        if !jcfg.enabled {
            continue;
        }
        let sz = if jewel_radius_spec(&jcfg.size).is_some() {
            jcfg.size.clone()
        } else {
            "medium".to_string()
        };
        jewel_radii.insert(
            jid.trim().to_string(),
            JewelRadiusConfig {
                size: sz,
                color: Some(
                    jcfg.color
                        .clone()
                        .unwrap_or_else(|| "#8ce06c".to_string()),
                ),
                enabled: true,
            },
        );
    }

    let mut attr_choices: BTreeMap<String, String> = BTreeMap::new();
    for (nid, ak) in &tree_plan.attr_choices {
        let low = ak.trim().to_ascii_lowercase();
        if matches!(low.as_str(), "str" | "dex" | "int") {
            attr_choices.insert(nid.trim().to_string(), low);
        }
    }

    let mut anoint_id = tree_plan
        .anoint
        .as_deref()
        .unwrap_or("")
        .trim()
        .to_string();

    let ws_max_before = ws1.len().max(ws2.len()).max(ws3.len());
    let points_before = (shared.len() - usize::from(shared.contains(&class_start))) + ws_max_before;
    let asc_before = asc_set.len()
        - usize::from(!asc_start.is_empty() && asc_set.contains(&asc_start));

    let mut before_all_main: HashSet<String> = shared
        .iter()
        .chain(&ws1)
        .chain(&ws2)
        .chain(&ws3)
        .cloned()
        .collect();
    before_all_main.remove(&class_start);
    let mut before_asc = asc_set.clone();
    if !asc_start.is_empty() {
        before_asc.remove(&asc_start);
    }

    let mut warnings = Vec::new();
    let mut updated_name = tree_plan.name.trim().to_string();
    if let Some(pn) = &cmd.plan_name {
        if !pn.trim().is_empty() {
            updated_name = pn.trim().to_string();
        }
    }

    // 1. Remove / set jewels first so remote-allocation rules apply immediately
    for jtok in &cmd.remove_jewels {
        let active_jewels: HashSet<String> = jewel_radii.keys().cloned().collect();
        if let Some(jid) =
            resolve_planner_target(jtok, nodes, "main", &asc_name, Some(&active_jewels), &[])
        {
            if jewel_radii.remove(&jid).is_none() {
                warnings.push(format!("Jewel/keystone not active: {jtok}"));
            }
        } else {
            warnings.push(format!("Jewel/keystone not active: {jtok}"));
        }
    }

    for jspec in &cmd.set_jewels {
        let size_key = jspec.size.trim();
        if jewel_radius_spec(size_key).is_none() {
            warnings.push(format!("Unknown jewel radius size: {size_key}"));
            continue;
        }
        let alloc_main: HashSet<String> = shared
            .iter()
            .chain(&ws1)
            .chain(&ws2)
            .chain(&ws3)
            .cloned()
            .collect();
        let rpts = ref_points(nodes, &shared, &ws1, &ws2, &ws3);
        let Some(jid) = resolve_planner_target(
            &jspec.node,
            nodes,
            "main",
            &asc_name,
            Some(&alloc_main),
            &rpts,
        ) else {
            warnings.push(format!("Jewel/keystone node not found: {}", jspec.node));
            continue;
        };
        let default_color = if size_key == "fromNothing" {
            "#e5b968"
        } else {
            "#8ce06c"
        };
        let color = jspec
            .color
            .as_deref()
            .filter(|c| !c.trim().is_empty())
            .unwrap_or(default_color)
            .to_string();
        jewel_radii.insert(
            jid,
            JewelRadiusConfig {
                size: size_key.to_string(),
                color: Some(color),
                enabled: true,
            },
        );
    }

    // 2. Resolve & apply remove_targets
    let mut explicit_removed: HashSet<String> = HashSet::new();
    let mut dead_end_candidates: Vec<String> = Vec::new();
    let pre_anchors_main: HashSet<String> = shared
        .iter()
        .filter(|nid| *nid != &class_start && nodes.get(*nid).is_some_and(is_anchor))
        .cloned()
        .collect();

    for tok in &cmd.remove_targets {
        if pool_norm == "asc" {
            let Some(rid) =
                resolve_planner_target(tok, nodes, "asc", &asc_name, Some(&asc_set), &[])
            else {
                warnings.push(format!("Cannot remove ascendancy node: {tok}"));
                continue;
            };
            if rid == asc_start {
                warnings.push(format!("Cannot remove ascendancy node: {tok}"));
                continue;
            }
            if asc_set.remove(&rid) {
                explicit_removed.insert(rid);
            }
        } else {
            let cur_alloc: HashSet<String> = match pool_norm {
                "set1" => shared.iter().chain(&ws1).cloned().collect(),
                "set2" => shared.iter().chain(&ws2).cloned().collect(),
                "set3" => shared.iter().chain(&ws3).cloned().collect(),
                _ => shared
                    .iter()
                    .chain(&ws1)
                    .chain(&ws2)
                    .chain(&ws3)
                    .cloned()
                    .collect(),
            };
            let Some(rid) =
                resolve_planner_target(tok, nodes, "main", &asc_name, Some(&cur_alloc), &[])
            else {
                warnings.push(format!("Cannot remove node: {tok}"));
                continue;
            };
            if rid == class_start {
                warnings.push(format!("Cannot remove node: {tok}"));
                continue;
            }
            let mut removed_any = false;
            match pool_norm {
                "main" => {
                    removed_any |= shared.remove(&rid);
                    removed_any |= ws1.remove(&rid);
                    removed_any |= ws2.remove(&rid);
                    removed_any |= ws3.remove(&rid);
                }
                "set1" => {
                    if ws1.remove(&rid) || shared.remove(&rid) {
                        removed_any = true;
                    }
                }
                "set2" => {
                    if ws2.remove(&rid) || shared.remove(&rid) {
                        removed_any = true;
                    }
                }
                "set3" => {
                    if ws3.remove(&rid) || shared.remove(&rid) {
                        removed_any = true;
                    }
                }
                _ => {}
            }
            if removed_any {
                if let Some(nd) = nodes.get(&rid) {
                    for nb in &nd.neighbors {
                        dead_end_candidates.push(nb.clone());
                    }
                }
                explicit_removed.insert(rid);
            } else {
                warnings.push(format!("Node was not allocated: {tok}"));
            }
        }
    }

    // 3. Prune orphans and optionally reconnect detached anchors
    if pool_norm == "asc" {
        if !asc_start.is_empty() {
            let reach_asc =
                connected_set(&asc_start, &asc_set, nodes, "asc", &class_start, &asc_name, &asc_start);
            asc_set.retain(|id| reach_asc.contains(id));
        }
    } else {
        let reach_main =
            connected_set(&class_start, &shared, nodes, "main", &class_start, &asc_name, &asc_start);
        let mut detached_anchors: Vec<String> = pre_anchors_main
            .iter()
            .filter(|nid| {
                !explicit_removed.contains(*nid)
                    && shared.contains(*nid)
                    && !reach_main.contains(*nid)
                    && !is_remote_allocatable(nid, nodes, &jewel_radii)
            })
            .cloned()
            .collect();
        detached_anchors.sort();

        let mut surviving: HashSet<String> = shared
            .iter()
            .filter(|nid| {
                *nid == &class_start
                    || reach_main.contains(*nid)
                    || is_remote_allocatable(nid, nodes, &jewel_radii)
            })
            .cloned()
            .collect();

        if cmd.reconnect_detached && !detached_anchors.is_empty() {
            for anc_id in detached_anchors {
                let seeds_now = connected_set(
                    &class_start,
                    &surviving,
                    nodes,
                    "main",
                    &class_start,
                    &asc_name,
                    &asc_start,
                );
                if let Some(path) = bfs_path(
                    &seeds_now,
                    &anc_id,
                    nodes,
                    "main",
                    &class_start,
                    &asc_name,
                    &asc_start,
                    Some(&explicit_removed),
                ) {
                    surviving.extend(path);
                }
            }
        }
        shared = surviving;

        if cmd.trim_dead_ends && !dead_end_candidates.is_empty() {
            let rpts = ref_points(nodes, &shared, &ws1, &ws2, &ws3);
            let mut protected: HashSet<String> = HashSet::new();
            for tok in &cmd.add_targets {
                if let Some(aid) =
                    resolve_planner_target(tok, nodes, "main", &asc_name, None, &rpts)
                {
                    protected.insert(aid);
                }
            }
            let mut queue_trim = dead_end_candidates;
            while let Some(cid) = queue_trim.pop() {
                if cid == class_start
                    || protected.contains(&cid)
                    || !shared.contains(&cid)
                    || jewel_radii.contains_key(&cid)
                {
                    continue;
                }
                let Some(nd) = nodes.get(&cid) else {
                    continue;
                };
                if is_anchor(nd) {
                    continue;
                }
                let alloc_nbs: Vec<String> = nd
                    .neighbors
                    .iter()
                    .filter(|nb| {
                        shared.contains(*nb)
                            || ws1.contains(*nb)
                            || ws2.contains(*nb)
                            || ws3.contains(*nb)
                    })
                    .cloned()
                    .collect();
                if alloc_nbs.len() <= 1 {
                    shared.remove(&cid);
                    queue_trim.extend(alloc_nbs);
                }
            }
        }

        // Prune weapon sets against (shared | ws)
        for ws_s in [&mut ws1, &mut ws2, &mut ws3] {
            ws_s.retain(|id| !shared.contains(id));
            if ws_s.is_empty() {
                continue;
            }
            let union_ws: HashSet<String> = shared.iter().chain(ws_s.iter()).cloned().collect();
            let reach_ws = connected_set(
                &class_start,
                &union_ws,
                nodes,
                "main",
                &class_start,
                &asc_name,
                &asc_start,
            );
            ws_s.retain(|nid| reach_ws.contains(nid) || is_remote_allocatable(nid, nodes, &jewel_radii));
        }
    }

    // 4. Apply add_targets via BFS shortest path or remote jewel allocation
    let mut newly_added_ids: Vec<String> = Vec::new();
    for tok in &cmd.add_targets {
        if pool_norm == "asc" {
            let Some(aid) = resolve_planner_target(tok, nodes, "asc", &asc_name, None, &[]) else {
                warnings.push(format!("Ascendancy node not found: {tok}"));
                continue;
            };
            if asc_start.is_empty() {
                warnings.push(format!("Ascendancy node not found: {tok}"));
                continue;
            }
            if asc_set.contains(&aid) {
                continue;
            }
            let Some(path) =
                bfs_path(&asc_set, &aid, nodes, "asc", &class_start, &asc_name, &asc_start, None)
            else {
                warnings.push(format!("Ascendancy node unreachable: {tok}"));
                continue;
            };
            for pid in path {
                if asc_set.insert(pid.clone()) {
                    newly_added_ids.push(pid);
                }
            }
        } else {
            let rpts = ref_points(nodes, &shared, &ws1, &ws2, &ws3);
            let Some(aid) = resolve_planner_target(tok, nodes, "main", &asc_name, None, &rpts) else {
                warnings.push(format!("Passive node not found: {tok}"));
                continue;
            };
            let base_union: HashSet<String> = match pool_norm {
                "set1" => shared.iter().chain(&ws1).cloned().collect(),
                "set2" => shared.iter().chain(&ws2).cloned().collect(),
                "set3" => shared.iter().chain(&ws3).cloned().collect(),
                _ => shared.clone(),
            };
            if base_union.contains(&aid) {
                continue;
            }
            let path = if is_remote_allocatable(&aid, nodes, &jewel_radii) {
                Some(vec![aid.clone()])
            } else {
                let seeds_now = connected_set(
                    &class_start,
                    &base_union,
                    nodes,
                    "main",
                    &class_start,
                    &asc_name,
                    &asc_start,
                );
                bfs_path(
                    &seeds_now,
                    &aid,
                    nodes,
                    "main",
                    &class_start,
                    &asc_name,
                    &asc_start,
                    None,
                )
            };
            let Some(path) = path else {
                warnings.push(format!("Passive node unreachable: {tok}"));
                continue;
            };
            for pid in path {
                if !base_union.contains(&pid) {
                    match pool_norm {
                        "set1" => {
                            ws1.insert(pid.clone());
                        }
                        "set2" => {
                            ws2.insert(pid.clone());
                        }
                        "set3" => {
                            ws3.insert(pid.clone());
                        }
                        _ => {
                            shared.insert(pid.clone());
                            ws1.remove(&pid);
                            ws2.remove(&pid);
                            ws3.remove(&pid);
                        }
                    }
                    newly_added_ids.push(pid);
                }
            }
        }
    }

    // 5. Apply anoint
    if let Some(sa) = &cmd.set_anoint {
        let trimmed = sa.trim();
        if trimmed.is_empty() {
            anoint_id.clear();
        } else if let Some(aid) = resolve_planner_target(trimmed, nodes, "main", &asc_name, None, &[])
        {
            anoint_id = aid;
        } else {
            warnings.push(format!("Anoint notable not found: {trimmed}"));
        }
    }

    // 6. Apply default_attr & prune removed attr choices
    let mut all_main_after: HashSet<String> = shared
        .iter()
        .chain(&ws1)
        .chain(&ws2)
        .chain(&ws3)
        .cloned()
        .collect();
    all_main_after.remove(&class_start);

    if let Some(da) = &cmd.default_attr {
        let dak = da.trim().to_ascii_lowercase();
        if matches!(dak.as_str(), "str" | "dex" | "int") {
            for nid in &newly_added_ids {
                if nodes.get(nid).is_some_and(is_attr_travel_node) {
                    attr_choices.insert(nid.clone(), dak.clone());
                }
            }
        }
    }
    attr_choices.retain(|nid, _| all_main_after.contains(nid));

    let mut passives_out: Vec<String> = shared
        .into_iter()
        .filter(|id| id != &class_start)
        .collect();
    passives_out.sort();
    let mut ws1_out: Vec<String> = ws1.into_iter().collect();
    ws1_out.sort();
    let mut ws2_out: Vec<String> = ws2.into_iter().collect();
    ws2_out.sort();
    let mut ws3_out: Vec<String> = ws3.into_iter().collect();
    ws3_out.sort();
    let mut asc_out: Vec<String> = asc_set
        .into_iter()
        .filter(|id| asc_start.is_empty() || id != &asc_start)
        .collect();
    asc_out.sort();

    let updated_tree = TreePlan {
        name: updated_name,
        class: tree_plan.class.clone(),
        class_key: tree_plan.class_key.clone(),
        class_start,
        ascendancy: asc_name,
        ascendancy_start: asc_start,
        passives: passives_out,
        ascendancy_passives: asc_out,
        weapon_set_1: ws1_out,
        weapon_set_2: ws2_out,
        weapon_set_3: ws3_out,
        attr_choices,
        jewel_radii,
        anoint: if anoint_id.is_empty() {
            None
        } else {
            Some(anoint_id)
        },
    };

    let after_all_main: HashSet<String> = updated_tree
        .passives
        .iter()
        .chain(&updated_tree.weapon_set_1)
        .chain(&updated_tree.weapon_set_2)
        .chain(&updated_tree.weapon_set_3)
        .cloned()
        .collect();
    let after_asc: HashSet<String> = updated_tree
        .ascendancy_passives
        .iter()
        .cloned()
        .collect();

    let points_after = updated_tree.passives.len()
        + updated_tree
            .weapon_set_1
            .len()
            .max(updated_tree.weapon_set_2.len())
            .max(updated_tree.weapon_set_3.len());
    let asc_after = updated_tree.ascendancy_passives.len();
    let points_delta = points_after as isize - points_before as isize;

    let mut added_set: Vec<String> = after_all_main
        .difference(&before_all_main)
        .chain(after_asc.difference(&before_asc))
        .cloned()
        .collect();
    added_set.sort();
    let mut removed_set: Vec<String> = before_all_main
        .difference(&after_all_main)
        .chain(before_asc.difference(&after_asc))
        .cloned()
        .collect();
    removed_set.sort();

    let fmt_node = |nid: &str| {
        let nm = nodes
            .get(nid)
            .map(|n| n.name.as_str())
            .filter(|s| !s.is_empty())
            .unwrap_or(nid);
        format!("{nm} (#{nid})")
    };

    let added_anchors: Vec<String> = added_set
        .iter()
        .filter(|nid| nodes.get(*nid).is_some_and(is_anchor))
        .map(|nid| fmt_node(nid))
        .collect();
    let removed_anchors: Vec<String> = removed_set
        .iter()
        .filter(|nid| nodes.get(*nid).is_some_and(is_anchor))
        .map(|nid| fmt_node(nid))
        .collect();

    let message = if is_en {
        format!(
            "Updated right-panel passive tree: {points_before} -> {points_after} pts ({points_delta:+}), +{} / -{} nodes.",
            added_set.len(),
            removed_set.len()
        )
    } else {
        format!(
            "已直接更新右侧天赋树：{points_before} 点 → {points_after} 点（{points_delta:+} 点），新增 {} 节点 / 移除 {} 节点。",
            added_set.len(),
            removed_set.len()
        )
    };

    PlannerEditOutcome {
        ok: true,
        error: None,
        points_before,
        points_after,
        points_delta,
        asc_before,
        asc_after,
        added_count: added_set.len(),
        removed_count: removed_set.len(),
        added_notables_keystones: added_anchors,
        removed_notables_keystones: removed_anchors,
        warnings,
        updated_tree,
        message,
    }
}

/// Stateless planner edit entrypoint loading the passive graph from `DataPack`.
#[cfg(feature = "datapack")]
pub fn apply_planner_edit(
    tree_plan: &TreePlan,
    cmd: &PlannerEditCmd,
    pack: &DataPack,
    lang: Lang,
) -> Result<PlannerEditOutcome> {
    let graph = super::graph::load_passive_graph_cached(pack, lang)?;
    Ok(apply_planner_edit_with_graph(tree_plan, cmd, &graph, lang))
}

fn fmt_stat_num(v: f64) -> String {
    let r = (v * 100.0).round() / 100.0;
    if (r - r.trunc()).abs() < 1e-9 {
        format!("{}", r as i64)
    } else {
        format!("{r}")
    }
}

/// Sum numeric stats across all allocated passive nodes (exact port of upstream `_aggregate_passive_stats`).
pub fn aggregate_passive_stats(
    passive_hashes: &[String],
    nodes: &HashMap<String, PassiveNode>,
) -> Vec<String> {
    let num_re = Regex::new(r"-?\d+(?:\.\d+)?").expect("valid numeric regex");
    let mut agg: HashMap<String, (Vec<f64>, usize)> = HashMap::new();
    let mut seen: HashSet<&str> = HashSet::new();

    for h in passive_hashes {
        let sid = h.as_str();
        if !seen.insert(sid) {
            continue;
        }
        let Some(node) = nodes.get(sid) else {
            continue;
        };
        for raw in &node.stats {
            let s = raw.trim();
            if s.is_empty() {
                continue;
            }
            let nums: Vec<f64> = num_re
                .find_iter(s)
                .filter_map(|m| m.as_str().parse::<f64>().ok())
                .collect();
            let tpl = num_re.replace_all(s, "#").into_owned();
            let entry = agg
                .entry(tpl.clone())
                .or_insert_with(|| (vec![0.0; nums.len()], 0));
            if entry.0.len() == nums.len() {
                for (sum, val) in entry.0.iter_mut().zip(nums.iter()) {
                    *sum += *val;
                }
                entry.1 += 1;
            } else {
                let fallback = agg.entry(s.to_string()).or_insert_with(|| (Vec::new(), 0));
                fallback.1 += 1;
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
                for (idx, part) in parts.enumerate() {
                    if let Some(&v) = sums.get(idx) {
                        rebuilt.push_str(&fmt_stat_num(v));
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
