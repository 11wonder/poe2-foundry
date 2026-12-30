//! Differential parity tests for `timeless_seeds.json` (135/135) and `planner_edits.json` (4/4).

use std::collections::BTreeMap;

use p2f_core::model::{Lang, TreePlan};
use p2f_core::timeless::{
    build_trade_batches, build_trade_url, inspect_seed, load_timeless_meta, load_trade_config,
    InspectRequest, TradeUrlRequest,
};
use p2f_core::tree::{
    apply_planner_edit_with_graph, load_passive_graph, JewelRadiusCmd, PlannerEditCmd,
    PlannerEditOutcome,
};
use p2f_parity::{decode_gzip_trade_url, load_golden, open_pack};
use serde_json::Value;

#[test]
fn timeless_seeds_all_126_inspections_and_9_trade_url_sets() {
    let pack = open_pack();
    let meta = load_timeless_meta(&pack).expect("load_timeless_meta");
    let trade_cfg = load_trade_config(&pack).expect("load_trade_config");
    let golden = load_golden("timeless_seeds.json");

    let inspections = golden["inspections"].as_array().expect("inspections");
    assert_eq!(inspections.len(), 126);
    assert_eq!(golden["inspection_count"].as_u64(), Some(126));

    for (idx, item) in inspections.iter().enumerate() {
        let req = InspectRequest {
            jewel_type: item["jewel_type"].as_u64().unwrap() as u32,
            seed: item["seed"].as_u64().unwrap() as u32,
            socket_id: item["socket_id"].as_u64().unwrap() as u32,
            conqueror: item.get("conqueror").and_then(|v| v.as_str()).unwrap_or("").to_string(),
            override1: item.get("override1").and_then(|v| v.as_str()).unwrap_or("").to_string(),
            override2: item.get("override2").and_then(|v| v.as_str()).unwrap_or("").to_string(),
            lang: Lang::En,
        };
        let got = inspect_seed(&meta, &req, None)
            .unwrap_or_else(|e| panic!("inspect_seed failed at #{idx}: {e}"));

        assert_eq!(
            got.break_u16,
            item["break_u16"].as_u64().unwrap() as u16,
            "break_u16 mismatch at #{idx}"
        );
        let want_counts: BTreeMap<String, u32> =
            serde_json::from_value(item["counts"].clone()).unwrap();
        assert_eq!(got.counts, want_counts, "counts mismatch at #{idx}");

        let want_notables = item["notables"].as_array().unwrap();
        assert_eq!(
            got.notables.len(),
            want_notables.len(),
            "notables len mismatch at #{idx}"
        );
        for (gn, wn) in got.notables.iter().zip(want_notables.iter()) {
            assert_eq!(gn.node_id, wn["nodeId"].as_u64().unwrap() as u32, "nodeId at #{idx}");
            assert_eq!(gn.legion_id, wn["legionId"].as_str().unwrap(), "legionId at #{idx}");
            assert_eq!(
                gn.is_override,
                wn["isOverride"].as_bool().unwrap(),
                "isOverride at #{idx}"
            );
        }
    }

    let trade_urls = golden["trade_urls"].as_array().expect("trade_urls");
    assert_eq!(trade_urls.len(), 9);
    for (idx, item) in trade_urls.iter().enumerate() {
        let server = item["server"].as_str().unwrap();
        let jewel_type = item["jewel_type"].as_u64().unwrap() as u32;
        let conqueror = item["conqueror"].as_str().unwrap();
        let seeds: Vec<u32> = item["seeds"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_u64().unwrap() as u32)
            .collect();

        let single_got = build_trade_url(
            &meta,
            &trade_cfg,
            &TradeUrlRequest {
                jewel_type,
                seeds: vec![seeds[0]],
                conqueror: conqueror.to_string(),
                league: String::new(),
                buyout_only: true,
                server: server.to_string(),
                batch_size: 4,
            },
        )
        .expect("build_trade_url");
        let single_want = item["single"].as_str().unwrap();
        if server == "cn" {
            assert_eq!(single_got, single_want, "CN single url mismatch at #{idx}");
        } else {
            let (pg, jg) = decode_gzip_trade_url(&single_got);
            let (pw, jw) = decode_gzip_trade_url(single_want);
            assert_eq!(pg, pw, "gzip single prefix mismatch at #{idx}");
            assert_eq!(jg, jw, "gzip single payload mismatch at #{idx}");
        }

        let batches_got = build_trade_batches(
            &meta,
            &trade_cfg,
            &TradeUrlRequest {
                jewel_type,
                seeds,
                conqueror: conqueror.to_string(),
                league: String::new(),
                buyout_only: true,
                server: server.to_string(),
                batch_size: 4,
            },
        )
        .expect("build_trade_batches");
        let batches_want = item["batches"].as_array().unwrap();
        assert_eq!(batches_got.len(), batches_want.len(), "batches len at #{idx}");
        for (bg, bw) in batches_got.iter().zip(batches_want.iter()) {
            assert_eq!(bg.index, bw["index"].as_u64().unwrap() as usize);
            let bw_seeds: Vec<u32> = bw["seeds"]
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_u64().unwrap() as u32)
                .collect();
            assert_eq!(bg.seeds, bw_seeds);
            let bw_url = bw["url"].as_str().unwrap();
            if server == "cn" {
                assert_eq!(bg.url, bw_url, "CN batch url mismatch at #{idx}");
            } else {
                let (pg, jg) = decode_gzip_trade_url(&bg.url);
                let (pw, jw) = decode_gzip_trade_url(bw_url);
                assert_eq!(pg, pw, "gzip batch prefix mismatch at #{idx}");
                assert_eq!(jg, jw, "gzip batch payload mismatch at #{idx}");
            }
        }
    }
}

fn assert_planner_step(got: &PlannerEditOutcome, want: &Value, name: &str) {
    assert_eq!(got.ok, want["ok"].as_bool().unwrap(), "{name}: ok");
    assert_eq!(
        got.points_before,
        want["points_before"].as_u64().unwrap() as usize,
        "{name}: points_before"
    );
    assert_eq!(
        got.points_after,
        want["points_after"].as_u64().unwrap() as usize,
        "{name}: points_after"
    );
    assert_eq!(
        got.points_delta,
        want["points_delta"].as_i64().unwrap() as isize,
        "{name}: points_delta"
    );
    assert_eq!(
        got.added_count,
        want["added_count"].as_u64().unwrap() as usize,
        "{name}: added_count"
    );
    assert_eq!(
        got.removed_count,
        want["removed_count"].as_u64().unwrap() as usize,
        "{name}: removed_count"
    );
    assert_eq!(got.message, want["message"].as_str().unwrap(), "{name}: message");
    let want_warnings: Vec<String> = want["warnings"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap().to_string())
        .collect();
    assert_eq!(got.warnings, want_warnings, "{name}: warnings");

    let want_tree = &want["updated_tree"];
    assert_eq!(
        got.updated_tree.anoint.as_deref().unwrap_or(""),
        want_tree["anoint"].as_str().unwrap_or(""),
        "{name}: anoint"
    );
    assert_eq!(
        serde_json::to_value(&got.updated_tree.jewel_radii).unwrap(),
        want_tree["jewel_radii"],
        "{name}: jewel_radii"
    );
    assert_eq!(
        serde_json::to_value(&got.updated_tree.passives).unwrap(),
        want_tree["passives"],
        "{name}: passives"
    );
}

#[test]
fn planner_edits_all_4_steps() {
    let pack = open_pack();
    let graph = load_passive_graph(&pack, Lang::Zh).expect("load_passive_graph");
    let golden = load_golden("planner_edits.json");
    let steps = golden["steps"].as_array().expect("steps");
    assert_eq!(steps.len(), 4);

    let mut state = TreePlan {
        name: "Parity Planner".to_string(),
        class_key: "Huntress".to_string(),
        class_start: graph.class_starts["Huntress"].clone(),
        ..Default::default()
    };

    // 1. bfs_add_acrobatics
    let out1 = apply_planner_edit_with_graph(
        &state,
        &PlannerEditCmd {
            add_targets: vec!["Acrobatics".to_string()],
            ..Default::default()
        },
        &graph,
        Lang::Zh,
    );
    assert_planner_step(&out1, &steps[0]["result"], "bfs_add_acrobatics");
    state = out1.updated_tree;

    // 2. set_anoint
    let out2 = apply_planner_edit_with_graph(
        &state,
        &PlannerEditCmd {
            set_anoint: Some("Relentless".to_string()),
            ..Default::default()
        },
        &graph,
        Lang::Zh,
    );
    assert_planner_step(&out2, &steps[1]["result"], "set_anoint");
    state = out2.updated_tree;

    // 3. set_jewel_radius
    let sock_id = steps[2]["socket_id"].as_str().unwrap();
    let out3 = apply_planner_edit_with_graph(
        &state,
        &PlannerEditCmd {
            set_jewels: vec![JewelRadiusCmd {
                node: sock_id.to_string(),
                size: "ring_medium".to_string(),
                color: None,
            }],
            ..Default::default()
        },
        &graph,
        Lang::Zh,
    );
    assert_planner_step(&out3, &steps[2]["result"], "set_jewel_radius");
    state = out3.updated_tree;

    // 4. remove_trim_reconnect
    let out4 = apply_planner_edit_with_graph(
        &state,
        &PlannerEditCmd {
            remove_targets: vec!["Acrobatics".to_string()],
            trim_dead_ends: true,
            reconnect_detached: true,
            ..Default::default()
        },
        &graph,
        Lang::Zh,
    );
    assert_planner_step(&out4, &steps[3]["result"], "remove_trim_reconnect");
}
