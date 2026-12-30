//! Passive skill tree graph model, DataPack loader, node resolver,
//! and multi-target shared-trunk Steiner BFS shortest path solver.

use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};

use serde::{Deserialize, Serialize};

#[cfg(feature = "datapack")]
use crate::datapack::DataPack;
#[cfg(feature = "datapack")]
use crate::model::Lang;
#[cfg(feature = "datapack")]
use crate::{CoreError, Result};

/// Localized class-specific override variant for a shared starting-area passive node.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ClassVariant {
    #[serde(default)]
    pub class_key: String,
    #[serde(default)]
    pub class_name: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub node_type: String,
    #[serde(default)]
    pub stats: Vec<String>,
}

/// Canonical passive tree node loaded from `core.sqlite` + optional `lang-*.sqlite`.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PassiveNode {
    pub id: String,
    #[serde(default)]
    pub ninja_id: Option<String>,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub node_type: String,
    #[serde(default)]
    pub ascendancy: String,
    #[serde(default)]
    pub x: Option<f64>,
    #[serde(default)]
    pub y: Option<f64>,
    #[serde(default)]
    pub group: String,
    #[serde(default)]
    pub orbit: i64,
    #[serde(default)]
    pub orbit_index: i64,
    #[serde(default)]
    pub icon: String,
    #[serde(default)]
    pub icon_index: i64,
    #[serde(default)]
    pub is_notable: bool,
    #[serde(default)]
    pub is_keystone: bool,
    #[serde(default)]
    pub is_jewel_socket: bool,
    #[serde(default)]
    pub is_blighted: bool,
    #[serde(default)]
    pub is_dnt: bool,
    #[serde(default)]
    pub neighbors: Vec<String>,
    #[serde(default)]
    pub stats: Vec<String>,
    #[serde(default)]
    pub flavour_text: Vec<String>,
    #[serde(default)]
    pub class_variants: Vec<ClassVariant>,
    #[serde(default)]
    pub choices: Option<serde_json::Value>,
    #[serde(default)]
    pub alias: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PassiveEdge {
    pub source: String,
    pub target: String,
    pub orbit: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PassiveGroup {
    pub id: String,
    pub x: f64,
    pub y: f64,
}

/// Full passive skill tree graph in memory (pure, stateless value).
#[derive(Debug, Clone, Default)]
pub struct PassiveGraph {
    pub nodes: HashMap<String, PassiveNode>,
    /// Deterministic ordered list of valid (non-DNT) node IDs matching `passive_valid_list` order.
    pub valid_ids: Vec<String>,
    pub edges: Vec<PassiveEdge>,
    pub groups: HashMap<String, PassiveGroup>,
    pub class_starts: BTreeMap<String, String>,
    pub ascendancy_starts: BTreeMap<String, String>,
    pub class_groups: serde_json::Value,
    pub class_options: serde_json::Value,
    pub points: serde_json::Value,
    pub constants: serde_json::Value,
    pub meta: serde_json::Value,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PathNode {
    pub id: String,
    pub name: String,
    pub node_type: String,
    pub stats: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PathLeg {
    pub from: String,
    pub to: String,
    pub to_id: String,
    pub added_points: usize,
    pub path: Vec<PathNode>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PathPassedNode {
    pub id: String,
    pub name: String,
    pub node_type: String,
}

/// Result of `shortest_passive_path` matching upstream `agent_demo.py`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum ShortestPathResult {
    Ok {
        start: String,
        start_node_id: String,
        start_node_name: String,
        targets: Vec<String>,
        total_points_required: usize,
        allocated_node_count: usize,
        notables_and_keystones_passed: Vec<PathPassedNode>,
        legs: Vec<PathLeg>,
    },
    Err {
        error: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        available_classes: Option<Vec<String>>,
    },
}

#[inline]
fn node_type_priority(nt: &str) -> i32 {
    match nt {
        "基石天赋" | "基石天賦" | "Keystone" => 5,
        "核心天赋" | "核心天賦" | "Notable" => 4,
        "职业起点" | "職業起點" | "Class Start" => 3,
        "珠宝插槽" | "珠寶插槽" | "Jewel Socket" => 2,
        "小天赋" | "小天賦" | "Small" => 2,
        "专精" | "專精" | "Mastery" => 1,
        "升华天赋" | "昇華天賦" | "Ascendancy" => 0,
        "升华起点" | "昇華起點" | "Ascendancy Start" => 0,
        _ => 0,
    }
}

#[inline]
fn is_blocked_transit_type(nt: &str) -> bool {
    matches!(
        nt,
        "昇華天賦"
            | "昇華起點"
            | "專精"
            | "職業起點"
            | "升华天赋"
            | "升华起点"
            | "专精"
            | "职业起点"
            | "Ascendancy"
            | "Ascendancy Start"
            | "Mastery"
            | "Class Start"
    )
}

#[inline]
pub(crate) fn is_class_start_type(nt: &str) -> bool {
    matches!(nt, "职业起点" | "職業起點" | "Class Start")
}

#[inline]
pub(crate) fn is_asc_start_type(nt: &str) -> bool {
    matches!(nt, "升华起点" | "昇華起點" | "Ascendancy Start")
}

#[inline]
pub(crate) fn is_notable_or_keystone_or_socket(nt: &str) -> bool {
    matches!(
        nt,
        "基石天賦"
            | "核心天賦"
            | "珠寶插槽"
            | "基石天赋"
            | "核心天赋"
            | "珠宝插槽"
            | "Keystone"
            | "Notable"
            | "Jewel Socket"
    )
}

impl PassiveGraph {
    /// Resolve a passive node reference (ID, class name, exact name, class variant, or fuzzy substring).
    pub fn resolve_node(&self, reference: &str) -> Option<String> {
        let r = reference.trim();
        if r.is_empty() {
            return None;
        }
        if self.nodes.contains_key(r) {
            return Some(r.to_string());
        }
        if let Some(cid) = self.class_starts.get(r) {
            return Some(cid.clone());
        }

        // Exact name match prioritized by node type (main tree before ascendancy)
        let mut exact: Vec<&PassiveNode> = self
            .valid_ids
            .iter()
            .filter_map(|id| self.nodes.get(id))
            .filter(|n| n.name == r)
            .collect();
        if !exact.is_empty() {
            exact.sort_by(|a, b| node_type_priority(&b.node_type).cmp(&node_type_priority(&a.node_type)));
            return Some(exact[0].id.clone());
        }

        // Class-specific override exact match
        let r_low = r.to_lowercase();
        for id in &self.valid_ids {
            let Some(n) = self.nodes.get(id) else {
                continue;
            };
            for cv in &n.class_variants {
                if cv.name == r || cv.name.to_lowercase() == r_low {
                    return Some(n.id.clone());
                }
            }
        }

        // Fuzzy substring match (prioritized by node type, then shorter name)
        let mut fuzzy: Vec<&PassiveNode> = self
            .valid_ids
            .iter()
            .filter_map(|id| self.nodes.get(id))
            .filter(|n| n.name.contains(r))
            .collect();
        if !fuzzy.is_empty() {
            fuzzy.sort_by(|a, b| {
                node_type_priority(&b.node_type)
                    .cmp(&node_type_priority(&a.node_type))
                    .then_with(|| a.name.chars().count().cmp(&b.name.chars().count()))
            });
            return Some(fuzzy[0].id.clone());
        }

        // Class-specific override fuzzy match
        for id in &self.valid_ids {
            let Some(n) = self.nodes.get(id) else {
                continue;
            };
            for cv in &n.class_variants {
                if cv.name.to_lowercase().contains(&r_low) {
                    return Some(n.id.clone());
                }
            }
        }

        None
    }

    fn bfs_from_set(&self, sources: &[String], goal_set: &HashSet<String>) -> Option<Vec<String>> {
        let mut q = VecDeque::with_capacity(sources.len());
        let mut parent: HashMap<String, Option<String>> = HashMap::new();
        for s in sources {
            if !parent.contains_key(s) {
                parent.insert(s.clone(), None);
                q.push_back(s.clone());
            }
        }

        while let Some(cur) = q.pop_front() {
            if goal_set.contains(&cur) {
                let mut path = Vec::new();
                let mut step = Some(cur);
                while let Some(node) = step {
                    let prev = parent.get(&node).cloned().flatten();
                    path.push(node);
                    step = prev;
                }
                path.reverse();
                return Some(path);
            }
            let Some(cur_node) = self.nodes.get(&cur) else {
                continue;
            };
            for nb in &cur_node.neighbors {
                if parent.contains_key(nb) {
                    continue;
                }
                let Some(nb_node) = self.nodes.get(nb) else {
                    continue;
                };
                if !goal_set.contains(nb) && is_blocked_transit_type(&nb_node.node_type) {
                    continue;
                }
                parent.insert(nb.clone(), Some(cur.clone()));
                q.push_back(nb.clone());
            }
        }
        None
    }

    /// Compute the shortest multi-target Steiner-like BFS path sharing trunk nodes.
    pub fn shortest_passive_path(&self, start: &str, targets: &[&str]) -> ShortestPathResult {
        if self.nodes.is_empty() {
            return ShortestPathResult::Err {
                error: "未加载天赋树图结构数据".to_string(),
                available_classes: None,
            };
        }

        let Some(start_id) = self.resolve_node(start) else {
            let classes: Vec<String> = self.class_starts.keys().take(20).cloned().collect();
            return ShortestPathResult::Err {
                error: format!("未找到起点 '{start}'"),
                available_classes: Some(classes),
            };
        };

        let mut target_ids: Vec<String> = Vec::new();
        let mut unresolved: Vec<String> = Vec::new();
        for &t in targets {
            if let Some(tid) = self.resolve_node(t) {
                if !target_ids.contains(&tid) {
                    target_ids.push(tid);
                }
            } else {
                unresolved.push(t.to_string());
            }
        }

        if !unresolved.is_empty() {
            let list_repr = unresolved
                .iter()
                .map(|s| format!("'{s}'"))
                .collect::<Vec<_>>()
                .join(", ");
            return ShortestPathResult::Err {
                error: format!("以下目标天赋未找到：[{list_repr}]，请先用 search_passives 查准确名称或 ID"),
                available_classes: None,
            };
        }
        if target_ids.is_empty() {
            return ShortestPathResult::Err {
                error: "请至少提供一个目标天赋".to_string(),
                available_classes: None,
            };
        }

        let mut allocated_order: Vec<String> = vec![start_id.clone()];
        let mut allocated: HashSet<String> = HashSet::new();
        allocated.insert(start_id.clone());

        let mut remaining: HashSet<String> = target_ids.iter().cloned().collect();
        remaining.remove(&start_id);

        let mut legs: Vec<PathLeg> = Vec::new();
        while !remaining.is_empty() {
            let Some(path) = self.bfs_from_set(&allocated_order, &remaining) else {
                let names = remaining
                    .iter()
                    .map(|id| {
                        let nm = self
                            .nodes
                            .get(id)
                            .map(|n| n.name.as_str())
                            .unwrap_or(id.as_str());
                        format!("'{nm}'")
                    })
                    .collect::<Vec<_>>()
                    .join(", ");
                return ShortestPathResult::Err {
                    error: format!(
                        "无法在主天赋树上连通以下目标：[{names}]（可能是升华专属节点或未连通节点）"
                    ),
                    available_classes: None,
                };
            };

            let reached = path.last().unwrap().clone();
            remaining.remove(&reached);
            let mut added_points = 0usize;
            for nid in &path {
                if allocated.insert(nid.clone()) {
                    allocated_order.push(nid.clone());
                    added_points += 1;
                }
            }

            let from_node = &self.nodes[&path[0]];
            let to_node = &self.nodes[&reached];
            let path_nodes: Vec<PathNode> = path
                .iter()
                .map(|nid| {
                    let nd = &self.nodes[nid];
                    PathNode {
                        id: nid.clone(),
                        name: nd.name.clone(),
                        node_type: nd.node_type.clone(),
                        stats: nd.stats.clone(),
                    }
                })
                .collect();

            legs.push(PathLeg {
                from: if from_node.name.is_empty() {
                    path[0].clone()
                } else {
                    from_node.name.clone()
                },
                to: if to_node.name.is_empty() {
                    reached.clone()
                } else {
                    to_node.name.clone()
                },
                to_id: reached,
                added_points,
                path: path_nodes,
            });
        }

        let start_node = &self.nodes[&start_id];
        let start_is_class = is_class_start_type(&start_node.node_type);
        let total_points_required = allocated.len() - if start_is_class { 1 } else { 0 };

        let mut notables_and_keystones_passed: Vec<PathPassedNode> = allocated_order
            .iter()
            .filter_map(|nid| {
                let nd = self.nodes.get(nid)?;
                if is_notable_or_keystone_or_socket(&nd.node_type) {
                    Some(PathPassedNode {
                        id: nid.clone(),
                        name: nd.name.clone(),
                        node_type: nd.node_type.clone(),
                    })
                } else {
                    None
                }
            })
            .collect();
        notables_and_keystones_passed.sort_by(|a, b| a.id.cmp(&b.id));

        let target_names: Vec<String> = target_ids
            .iter()
            .map(|tid| self.nodes[tid].name.clone())
            .collect();

        ShortestPathResult::Ok {
            start: start.to_string(),
            start_node_id: start_id,
            start_node_name: start_node.name.clone(),
            targets: target_names,
            total_points_required,
            allocated_node_count: allocated.len(),
            notables_and_keystones_passed,
            legs,
        }
    }
}

/// Load the passive skill tree graph lazily cached on `DataPack` (zero-copy `Arc`).
#[cfg(feature = "datapack")]
pub fn load_passive_graph_cached(
    pack: &DataPack,
    lang: Lang,
) -> Result<std::sync::Arc<PassiveGraph>> {
    pack.get_or_try_init_passive_graph(lang, || load_passive_graph_uncached(pack, lang))
}

/// Load the passive skill tree graph from `core.sqlite` overlaid with `lang-<lang>.sqlite`.
/// Backed by `DataPack`'s lazy per-language cache.
#[cfg(feature = "datapack")]
pub fn load_passive_graph(pack: &DataPack, lang: Lang) -> Result<PassiveGraph> {
    Ok((*load_passive_graph_cached(pack, lang)?).clone())
}

#[cfg(feature = "datapack")]
fn load_passive_graph_uncached(pack: &DataPack, lang: Lang) -> Result<PassiveGraph> {
    let mut graph = PassiveGraph::default();

    pack.with_conn(Some(lang), |conn| {
        // 1. Load core passive_nodes
        {
            let mut stmt = conn.prepare_cached(
                "SELECT id, ninja_id, name, node_type, ascendancy, x, y, group_id, orbit, orbit_index,
                        icon, icon_index, is_notable, is_keystone, is_jewel_socket, is_blighted, is_dnt,
                        neighbors_json, stats_json, flavour_text_json
                 FROM passive_nodes",
            )?;
            let mut rows = stmt.query([])?;
            while let Some(row) = rows.next()? {
                let id: String = row.get(0)?;
                let neighbors_raw: String = row.get(17)?;
                let stats_raw: String = row.get(18)?;
                let flavour_raw: String = row.get(19)?;
                let node = PassiveNode {
                    id: id.clone(),
                    ninja_id: row.get(1)?,
                    name: row.get(2)?,
                    node_type: row.get::<_, Option<String>>(3)?.unwrap_or_default(),
                    ascendancy: row.get::<_, Option<String>>(4)?.unwrap_or_default(),
                    x: row.get(5)?,
                    y: row.get(6)?,
                    group: row.get::<_, Option<String>>(7)?.unwrap_or_default(),
                    orbit: row.get::<_, Option<i64>>(8)?.unwrap_or(0),
                    orbit_index: row.get::<_, Option<i64>>(9)?.unwrap_or(0),
                    icon: row.get::<_, Option<String>>(10)?.unwrap_or_default(),
                    icon_index: row.get::<_, Option<i64>>(11)?.unwrap_or(-1),
                    is_notable: row.get::<_, i64>(12)? != 0,
                    is_keystone: row.get::<_, i64>(13)? != 0,
                    is_jewel_socket: row.get::<_, i64>(14)? != 0,
                    is_blighted: row.get::<_, i64>(15)? != 0,
                    is_dnt: row.get::<_, i64>(16)? != 0,
                    neighbors: serde_json::from_str(&neighbors_raw).unwrap_or_default(),
                    stats: serde_json::from_str(&stats_raw).unwrap_or_default(),
                    flavour_text: serde_json::from_str(&flavour_raw).unwrap_or_default(),
                    class_variants: Vec::new(),
                    choices: None,
                    alias: None,
                };
                graph.nodes.insert(id, node);
            }
        }

        // 2. Overlay localized passive records from lang.i18n_records
        {
            let mut stmt = conn.prepare_cached(
                "SELECT entity_id, payload_json FROM lang.i18n_records WHERE entity_type = 'passive'",
            )?;
            let mut rows = stmt.query([])?;
            while let Some(row) = rows.next()? {
                let id: String = row.get(0)?;
                let raw: String = row.get(1)?;
                let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) else {
                    continue;
                };
                let entry = graph.nodes.entry(id.clone()).or_insert_with(|| PassiveNode {
                    id: id.clone(),
                    ..Default::default()
                });
                if let Some(s) = val.get("name").and_then(|v| v.as_str()) {
                    entry.name = s.to_string();
                }
                if let Some(s) = val.get("node_type").and_then(|v| v.as_str()) {
                    entry.node_type = s.to_string();
                }
                if let Some(s) = val.get("ascendancy").and_then(|v| v.as_str()) {
                    entry.ascendancy = s.to_string();
                }
                if let Some(arr) = val.get("stats").and_then(|v| v.as_array()) {
                    entry.stats = arr
                        .iter()
                        .filter_map(|x| x.as_str().map(|s| s.to_string()))
                        .collect();
                }
                if let Some(arr) = val.get("flavour_text").and_then(|v| v.as_array()) {
                    entry.flavour_text = arr
                        .iter()
                        .filter_map(|x| x.as_str().map(|s| s.to_string()))
                        .collect();
                }
                if let Some(arr) = val.get("neighbors").and_then(|v| v.as_array()) {
                    entry.neighbors = arr
                        .iter()
                        .filter_map(|x| x.as_str().map(|s| s.to_string()))
                        .collect();
                }
                if let Some(cv) = val.get("class_variants") {
                    if let Ok(parsed) = serde_json::from_value::<Vec<ClassVariant>>(cv.clone()) {
                        entry.class_variants = parsed;
                    }
                }
                if let Some(ch) = val.get("choices") {
                    entry.choices = Some(ch.clone());
                }
                if let Some(al) = val.get("alias").and_then(|v| v.as_str()) {
                    entry.alias = Some(al.to_string());
                }
                if let Some(b) = val.get("is_notable").and_then(|v| v.as_bool()) {
                    entry.is_notable = b;
                }
                if let Some(b) = val.get("is_keystone").and_then(|v| v.as_bool()) {
                    entry.is_keystone = b;
                }
                if let Some(b) = val.get("is_jewel_socket").and_then(|v| v.as_bool()) {
                    entry.is_jewel_socket = b;
                }
                if let Some(b) = val.get("is_blighted").and_then(|v| v.as_bool()) {
                    entry.is_blighted = b;
                }
                if let Some(b) = val.get("is_dnt").and_then(|v| v.as_bool()) {
                    entry.is_dnt = b;
                }
                graph.valid_ids.push(id);
            }
        }

        // 3. Load passive_edges
        {
            let mut stmt =
                conn.prepare_cached("SELECT source, target, orbit FROM passive_edges")?;
            let mut rows = stmt.query([])?;
            while let Some(row) = rows.next()? {
                graph.edges.push(PassiveEdge {
                    source: row.get(0)?,
                    target: row.get(1)?,
                    orbit: row.get(2)?,
                });
            }
        }

        // 4. Load passive_groups
        {
            let mut stmt = conn.prepare_cached("SELECT id, x, y FROM passive_groups")?;
            let mut rows = stmt.query([])?;
            while let Some(row) = rows.next()? {
                let id: String = row.get(0)?;
                graph.groups.insert(
                    id.clone(),
                    PassiveGroup {
                        id,
                        x: row.get(1)?,
                        y: row.get(2)?,
                    },
                );
            }
        }

        // 5. Load core passive_meta
        {
            let mut stmt = conn.prepare_cached("SELECT key, value_json FROM passive_meta")?;
            let mut rows = stmt.query([])?;
            while let Some(row) = rows.next()? {
                let key: String = row.get(0)?;
                let raw: String = row.get(1)?;
                let val: serde_json::Value = serde_json::from_str(&raw)
                    .map_err(|e| CoreError::DataPack(format!("passive_meta.{key}: {e}")))?;
                match key.as_str() {
                    "class_starts" => {
                        if let Ok(m) = serde_json::from_value(val) {
                            graph.class_starts = m;
                        }
                    }
                    "ascendancy_starts" => {
                        if let Ok(m) = serde_json::from_value(val) {
                            graph.ascendancy_starts = m;
                        }
                    }
                    "class_groups" => graph.class_groups = val,
                    "class_options" => graph.class_options = val,
                    "points" => graph.points = val,
                    "constants" => graph.constants = val,
                    "meta" => graph.meta = val,
                    _ => {}
                }
            }
        }

        // 6. Overlay localized passive_meta from lang.i18n_records if present
        {
            let mut stmt = conn.prepare_cached(
                "SELECT payload_json FROM lang.i18n_records WHERE entity_type = 'passive_meta' LIMIT 1",
            )?;
            let mut rows = stmt.query([])?;
            if let Some(row) = rows.next()? {
                let raw: String = row.get(0)?;
                if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
                    if let Some(cg) = val.get("class_groups") {
                        graph.class_groups = cg.clone();
                    }
                    if let Some(co) = val.get("class_options") {
                        graph.class_options = co.clone();
                    }
                    if let Some(asc) = val.get("ascendancy_starts") {
                        if let Ok(m) = serde_json::from_value(asc.clone()) {
                            graph.ascendancy_starts = m;
                        }
                    }
                    if let Some(m) = val.get("meta") {
                        graph.meta = m.clone();
                    }
                }
            }
        }

        Ok(())
    })?;

    Ok(graph)
}
