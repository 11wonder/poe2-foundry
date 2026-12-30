//! Passive skill tree graph, multi-target shortest path BFS, planner edits, and atlas tree helpers.

pub mod atlas;
pub mod graph;
pub mod planner;

pub use graph::{
    ClassVariant, PassiveEdge, PassiveGraph, PassiveGroup, PassiveNode, PathLeg, PathNode,
    PathPassedNode, ShortestPathResult,
};
#[cfg(feature = "datapack")]
pub use graph::{load_passive_graph, load_passive_graph_cached};

pub use planner::{
    JewelRadiusCmd, JewelRadiusSpec, PLANNER_JEWEL_RADII, PlannerEditCmd, PlannerEditOutcome,
    aggregate_passive_stats, apply_planner_edit_with_graph, jewel_radius_spec,
};
#[cfg(feature = "datapack")]
pub use planner::apply_planner_edit;

#[cfg(feature = "datapack")]
pub use atlas::{
    get_passive_atlas, get_passive_atlas_cached, get_passive_graph, get_passive_graph_cached,
};

#[cfg(all(test, feature = "datapack"))]
mod tests {
    use super::*;
    use crate::datapack::DataPack;
    use crate::model::{Lang, TreePlan};
    use std::path::PathBuf;

    fn repo_root() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("..")
    }

    fn open_pack() -> DataPack {
        DataPack::open(repo_root().join("dist").join("packs").join("1.0.1"))
            .expect("open compiled datapack 1.0.1")
    }

    #[test]
    fn parity_shortest_passive_path_catalog_queries() {
        let pack = open_pack();
        let graph = load_passive_graph(&pack, Lang::Zh).expect("load passive graph");

        let golden_path = repo_root()
            .join("tools")
            .join("parity")
            .join("goldens")
            .join("catalog_queries.json");
        let raw = std::fs::read_to_string(&golden_path).expect("read catalog_queries.json");
        let golden: serde_json::Value = serde_json::from_str(&raw).expect("parse golden json");
        let cases = golden["shortest_passive_path"].as_array().unwrap();
        assert_eq!(cases.len(), 3);

        for (idx, case) in cases.iter().enumerate() {
            let start = case["input"]["start"].as_str().unwrap();
            let targets: Vec<&str> = case["input"]["targets"]
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_str().unwrap())
                .collect();
            let got = graph.shortest_passive_path(start, &targets);
            let got_val = serde_json::to_value(&got).unwrap();
            let exp_val = &case["result"];

            if exp_val.get("error").is_some() {
                assert_eq!(got_val["error"], exp_val["error"], "error mismatch at case #{idx}");
            } else {
                assert_eq!(
                    got_val["start_node_id"], exp_val["start_node_id"],
                    "start_node_id mismatch at case #{idx}"
                );
                assert_eq!(
                    got_val["total_points_required"], exp_val["total_points_required"],
                    "total_points_required mismatch at case #{idx}"
                );
                assert_eq!(
                    got_val["allocated_node_count"], exp_val["allocated_node_count"],
                    "allocated_node_count mismatch at case #{idx}"
                );
                assert_eq!(
                    got_val["targets"], exp_val["targets"],
                    "targets mismatch at case #{idx}"
                );
                let got_legs = got_val["legs"].as_array().unwrap();
                let exp_legs = exp_val["legs"].as_array().unwrap();
                assert_eq!(got_legs.len(), exp_legs.len(), "legs len mismatch at case #{idx}");
                for (gl, el) in got_legs.iter().zip(exp_legs.iter()) {
                    assert_eq!(gl["to_id"], el["to_id"], "leg to_id at #{idx}");
                    assert_eq!(gl["added_points"], el["added_points"], "leg added_points at #{idx}");
                    assert_eq!(gl["path"], el["path"], "leg path at #{idx}");
                }
                assert_eq!(
                    got_val["notables_and_keystones_passed"],
                    exp_val["notables_and_keystones_passed"],
                    "notables_and_keystones_passed mismatch at #{idx}"
                );
            }
        }
    }

    #[test]
    fn parity_planner_edits_all_4_steps() {
        let pack = open_pack();
        let graph = load_passive_graph(&pack, Lang::Zh).expect("load passive graph");

        let golden_path = repo_root()
            .join("tools")
            .join("parity")
            .join("goldens")
            .join("planner_edits.json");
        let raw = std::fs::read_to_string(&golden_path).expect("read planner_edits.json");
        let golden: serde_json::Value = serde_json::from_str(&raw).expect("parse golden json");
        let steps = golden["steps"].as_array().unwrap();
        assert_eq!(steps.len(), 4);

        let mut state = TreePlan {
            name: "Parity Planner".to_string(),
            class_key: "Huntress".to_string(),
            class_start: graph.class_starts["Huntress"].clone(),
            ..Default::default()
        };

        // Step 1: bfs_add_acrobatics
        let cmd1 = PlannerEditCmd {
            add_targets: vec!["Acrobatics".to_string()],
            ..Default::default()
        };
        let out1 = apply_planner_edit_with_graph(&state, &cmd1, &graph, Lang::Zh);
        assert_planner_step_matches(&out1, &steps[0]["result"], "bfs_add_acrobatics");
        state = out1.updated_tree;

        // Step 2: set_anoint
        let cmd2 = PlannerEditCmd {
            set_anoint: Some("Relentless".to_string()),
            ..Default::default()
        };
        let out2 = apply_planner_edit_with_graph(&state, &cmd2, &graph, Lang::Zh);
        assert_planner_step_matches(&out2, &steps[1]["result"], "set_anoint");
        state = out2.updated_tree;

        // Step 3: set_jewel_radius
        let sock_id = steps[2]["socket_id"].as_str().unwrap();
        let cmd3 = PlannerEditCmd {
            set_jewels: vec![JewelRadiusCmd {
                node: sock_id.to_string(),
                size: "ring_medium".to_string(),
                color: None,
            }],
            ..Default::default()
        };
        let out3 = apply_planner_edit_with_graph(&state, &cmd3, &graph, Lang::Zh);
        assert_planner_step_matches(&out3, &steps[2]["result"], "set_jewel_radius");
        state = out3.updated_tree;

        // Step 4: remove_trim_reconnect
        let cmd4 = PlannerEditCmd {
            remove_targets: vec!["Acrobatics".to_string()],
            trim_dead_ends: true,
            reconnect_detached: true,
            ..Default::default()
        };
        let out4 = apply_planner_edit_with_graph(&state, &cmd4, &graph, Lang::Zh);
        assert_planner_step_matches(&out4, &steps[3]["result"], "remove_trim_reconnect");
    }

    fn assert_planner_step_matches(
        got: &PlannerEditOutcome,
        exp: &serde_json::Value,
        step_name: &str,
    ) {
        assert_eq!(got.ok, exp["ok"].as_bool().unwrap(), "{step_name}: ok");
        assert_eq!(
            got.points_before,
            exp["points_before"].as_u64().unwrap() as usize,
            "{step_name}: points_before"
        );
        assert_eq!(
            got.points_after,
            exp["points_after"].as_u64().unwrap() as usize,
            "{step_name}: points_after"
        );
        assert_eq!(
            got.points_delta,
            exp["points_delta"].as_i64().unwrap() as isize,
            "{step_name}: points_delta"
        );
        assert_eq!(
            got.added_count,
            exp["added_count"].as_u64().unwrap() as usize,
            "{step_name}: added_count"
        );
        assert_eq!(
            got.removed_count,
            exp["removed_count"].as_u64().unwrap() as usize,
            "{step_name}: removed_count"
        );
        assert_eq!(
            got.message,
            exp["message"].as_str().unwrap(),
            "{step_name}: message"
        );
        let exp_warnings: Vec<String> = exp["warnings"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap().to_string())
            .collect();
        assert_eq!(got.warnings, exp_warnings, "{step_name}: warnings");

        let exp_tree = &exp["updated_tree"];
        let exp_anoint = exp_tree["anoint"].as_str().unwrap_or("");
        assert_eq!(
            got.updated_tree.anoint.as_deref().unwrap_or(""),
            exp_anoint,
            "{step_name}: anoint"
        );
        let got_jr = serde_json::to_value(&got.updated_tree.jewel_radii).unwrap();
        assert_eq!(got_jr, exp_tree["jewel_radii"], "{step_name}: jewel_radii");
    }

    #[test]
    fn planner_real_bfs_add_remove_and_aggregate_stats() {
        let pack = open_pack();
        let graph = load_passive_graph(&pack, Lang::Zh).expect("load passive graph");
        let start = graph.class_starts["Warrior"].clone();
        let initial = TreePlan {
            name: "Warrior Test".to_string(),
            class_key: "Warrior".to_string(),
            class_start: start,
            ..Default::default()
        };

        // Add Giant's Blood (16 points)
        let added = apply_planner_edit_with_graph(
            &initial,
            &PlannerEditCmd {
                add_targets: vec!["Giant's Blood".to_string()],
                ..Default::default()
            },
            &graph,
            Lang::Zh,
        );
        assert!(added.ok);
        assert_eq!(added.points_after, 16);
        assert!(added.updated_tree.passives.contains(&"32349".to_string()));

        // Aggregate stats on allocated nodes
        let agg = aggregate_passive_stats(&added.updated_tree.passives, &graph.nodes);
        assert!(
            agg.iter().any(|s| s.contains("任何能力值+70") && s.contains("(×14)")),
            "expected aggregated attribute nodes, got: {agg:?}"
        );

        // Remove Giant's Blood -> dead-end tail should trim back to 0
        let removed = apply_planner_edit_with_graph(
            &added.updated_tree,
            &PlannerEditCmd {
                remove_targets: vec!["Giant's Blood".to_string()],
                trim_dead_ends: true,
                reconnect_detached: true,
                ..Default::default()
            },
            &graph,
            Lang::Zh,
        );
        assert!(removed.ok);
        assert_eq!(removed.points_after, 0);
        assert!(removed.updated_tree.passives.is_empty());
    }

    #[test]
    fn atlas_and_passive_graph_payload_load() {
        let pack = open_pack();
        let atlas = get_passive_atlas(&pack, Lang::Zh).expect("get_passive_atlas");
        assert!(atlas["icons"].as_array().unwrap().len() > 100);

        let payload = get_passive_graph(&pack, Lang::Zh).expect("get_passive_graph");
        let node_count = payload["nodes"].as_object().unwrap().len();
        let edge_count = payload["edges"].as_array().unwrap().len();
        assert!(node_count > 4000, "unexpected node_count={node_count}");
        assert!(edge_count > 4000, "unexpected edge_count={edge_count}");
        assert_eq!(
            payload["atlas"]["icon_count"].as_u64().unwrap() as usize,
            atlas["icons"].as_array().unwrap().len()
        );
    }
}
