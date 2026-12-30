//! Passive tree frontend payload (`get_passive_graph`) and sprite atlas loader (`get_passive_atlas`).

#[cfg(feature = "datapack")]
use std::collections::{BTreeMap, BTreeSet, HashMap};
#[cfg(feature = "datapack")]
use std::sync::Arc;

#[cfg(feature = "datapack")]
use crate::datapack::DataPack;
#[cfg(feature = "datapack")]
use crate::model::Lang;
#[cfg(feature = "datapack")]
use crate::{CoreError, Result};

#[cfg(feature = "datapack")]
use super::graph::load_passive_graph_cached;

/// Load the passive tree sprite atlas metadata lazily cached on `DataPack` (zero-copy `Arc`).
#[cfg(feature = "datapack")]
pub fn get_passive_atlas_cached(pack: &DataPack, _lang: Lang) -> Result<Arc<serde_json::Value>> {
    pack.get_or_try_init_passive_atlas(|| {
        pack.read_core_kv("passive_meta", "sprite_atlas")?
            .ok_or_else(|| CoreError::NotFound("passive_meta.sprite_atlas not found".to_string()))
    })
}

/// Load the passive tree sprite atlas metadata from `core.sqlite::passive_meta`.
#[cfg(feature = "datapack")]
pub fn get_passive_atlas(pack: &DataPack, lang: Lang) -> Result<serde_json::Value> {
    Ok((*get_passive_atlas_cached(pack, lang)?).clone())
}

#[cfg(feature = "datapack")]
fn is_skip_type(nt: &str) -> bool {
    matches!(nt, "专精" | "專精" | "Mastery")
}

#[cfg(feature = "datapack")]
fn load_anoint_recipes(pack: &DataPack, lang: Lang) -> Result<HashMap<String, String>> {
    let mut map = HashMap::new();
    pack.with_conn(Some(lang), |conn| {
        let mut stmt = conn.prepare_cached(
            "SELECT payload_json FROM lang.i18n_records WHERE entity_type = 'anoint'",
        )?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let raw: String = row.get(0)?;
            let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) else {
                continue;
            };
            let Some(recipe) = val.get("recipe_str").and_then(|v| v.as_str()) else {
                continue;
            };
            if recipe.is_empty() {
                continue;
            }
            if let Some(name) = val.get("name").and_then(|v| v.as_str()) {
                if !name.is_empty() {
                    map.insert(name.to_string(), recipe.to_string());
                }
            }
            if let Some(en_name) = val.get("english_name").and_then(|v| v.as_str()) {
                if !en_name.is_empty() {
                    map.entry(en_name.to_string())
                        .or_insert_with(|| recipe.to_string());
                }
            }
        }
        Ok(())
    })?;
    Ok(map)
}

/// Build (and lazily cache on `DataPack`) the compact frontend passive tree payload.
#[cfg(feature = "datapack")]
pub fn get_passive_graph_cached(pack: &DataPack, lang: Lang) -> Result<Arc<serde_json::Value>> {
    pack.get_or_try_init_passive_graph_payload(lang, || build_passive_graph_payload(pack, lang))
}

/// Build the compact frontend passive tree payload matching upstream `web_ui.py::get_passive_payload`.
/// Backed by `DataPack`'s lazy per-language cache.
#[cfg(feature = "datapack")]
pub fn get_passive_graph(pack: &DataPack, lang: Lang) -> Result<serde_json::Value> {
    Ok((*get_passive_graph_cached(pack, lang)?).clone())
}

#[cfg(feature = "datapack")]
fn build_passive_graph_payload(pack: &DataPack, lang: Lang) -> Result<serde_json::Value> {
    let graph = load_passive_graph_cached(pack, lang)?;
    let empty_atlas = serde_json::json!({});
    let atlas_arc = get_passive_atlas_cached(pack, lang).ok();
    let atlas = atlas_arc.as_deref().unwrap_or(&empty_atlas);
    let anoints_by_name = load_anoint_recipes(pack, lang).unwrap_or_default();

    let default_type = if lang == Lang::En { "Small" } else { "小天赋" };
    let mut nodes_out: BTreeMap<String, serde_json::Value> = BTreeMap::new();

    for (nid, n) in &graph.nodes {
        if n.is_dnt || is_skip_type(&n.node_type) {
            continue;
        }
        let x = n.x.unwrap_or(0.0);
        let y = n.y.unwrap_or(0.0);
        if x == 0.0 && y == 0.0 && n.neighbors.is_empty() {
            continue;
        }

        let mut item = serde_json::Map::new();
        item.insert("id".to_string(), serde_json::json!(nid));
        item.insert("n".to_string(), serde_json::json!(n.name));
        item.insert(
            "t".to_string(),
            serde_json::json!(if n.node_type.is_empty() {
                default_type
            } else {
                &n.node_type
            }),
        );
        item.insert("s".to_string(), serde_json::json!(n.stats));
        item.insert("x".to_string(), serde_json::json!(x));
        item.insert("y".to_string(), serde_json::json!(y));
        item.insert("i".to_string(), serde_json::json!(n.icon_index));
        item.insert("g".to_string(), serde_json::json!(n.group));
        item.insert("o".to_string(), serde_json::json!(n.orbit));
        item.insert("oi".to_string(), serde_json::json!(n.orbit_index));

        if !n.ascendancy.is_empty() {
            item.insert("asc".to_string(), serde_json::json!(n.ascendancy));
            if let Some(ch) = &n.choices {
                item.insert("choices".to_string(), ch.clone());
            }
            if let Some(al) = &n.alias {
                item.insert("alias".to_string(), serde_json::json!(al));
            }
        }
        if n.is_notable {
            item.insert("nb".to_string(), serde_json::json!(1));
        }
        if n.is_keystone {
            item.insert("kb".to_string(), serde_json::json!(1));
        }
        if n.is_jewel_socket {
            item.insert("jb".to_string(), serde_json::json!(1));
        }
        if n.is_blighted {
            item.insert("bl".to_string(), serde_json::json!(1));
        }
        if !n.flavour_text.is_empty() {
            item.insert("f".to_string(), serde_json::json!(n.flavour_text));
        }

        let recipe = anoints_by_name.get(&n.name).or_else(|| {
            if let Some(open) = n.name.rfind('(') {
                if n.name.ends_with(')') && open < n.name.len() - 1 {
                    let inner = n.name[open + 1..n.name.len() - 1].trim();
                    return anoints_by_name.get(inner);
                }
            }
            None
        });
        if let Some(r) = recipe {
            item.insert("a".to_string(), serde_json::json!(r));
        }

        nodes_out.insert(nid.clone(), serde_json::Value::Object(item));
    }

    let mut seen_edges: BTreeSet<(String, String)> = BTreeSet::new();
    let mut edges_out: Vec<serde_json::Value> = Vec::new();
    let mut degree: HashMap<String, usize> = nodes_out.keys().map(|k| (k.clone(), 0)).collect();

    for nid in nodes_out.keys() {
        let Some(n) = graph.nodes.get(nid) else {
            continue;
        };
        for nb in &n.neighbors {
            if !nodes_out.contains_key(nb) {
                continue;
            }
            let pair = if nid < nb {
                (nid.clone(), nb.clone())
            } else {
                (nb.clone(), nid.clone())
            };
            if seen_edges.insert(pair.clone()) {
                *degree.entry(pair.0.clone()).or_insert(0) += 1;
                *degree.entry(pair.1.clone()).or_insert(0) += 1;
                edges_out.push(serde_json::json!([pair.0, pair.1]));
            }
        }
    }

    for (nid, deg) in degree {
        if deg != 0 {
            continue;
        }
        let is_blighted = nodes_out
            .get(&nid)
            .and_then(|v| v.get("bl"))
            .is_some();
        if is_blighted {
            if let Some(serde_json::Value::Object(obj)) = nodes_out.get_mut(&nid) {
                obj.insert("sp".to_string(), serde_json::json!(1));
            }
        } else {
            nodes_out.remove(&nid);
        }
    }

    let mut group_centers = serde_json::Map::new();
    for (gid, grp) in &graph.groups {
        group_centers.insert(gid.clone(), serde_json::json!([grp.x, grp.y]));
    }

    let icon_count = atlas
        .get("icons")
        .and_then(|v| v.as_array())
        .map(|a| a.len())
        .unwrap_or(0);

    Ok(serde_json::json!({
        "nodes": nodes_out,
        "edges": edges_out,
        "meta": graph.meta,
        "class_starts": graph.class_starts,
        "class_groups": graph.class_groups,
        "class_options": graph.class_options,
        "ascendancy_starts": graph.ascendancy_starts,
        "points": graph.points,
        "constants": graph.constants,
        "group_centers": group_centers,
        "atlas": {
            "version": atlas.get("version").and_then(|v| v.as_str()).unwrap_or(""),
            "images": atlas.get("images").cloned().unwrap_or_else(|| serde_json::json!({})),
            "icon_count": icon_count,
        },
    }))
}
