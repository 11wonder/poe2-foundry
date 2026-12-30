//! Differential parity tests for `pob_roundtrip.json` (5/5), `item_values.json` (8/8),
//! and `ninja_import.json` (5/5).

use p2f_core::model::{Lang, TreePlan};
use p2f_core::ninja::parse_ninja_build;
use p2f_core::pob::{
    apply, apply_gem_batch, apply_skill_group, apply_tree_with_pack, decode_pob_code, edit_item,
    execute_edit, fields, load_translator, project_item, EditOp, FieldOp, GemEdit, SkillGroupOp,
    ValueChange, XmlDocument, XmlElement, XmlNode,
};
use p2f_parity::{load_golden, open_pack, repo_root};

#[test]
fn pob_roundtrip_all_5_sections() {
    let pack = open_pack();
    let golden = load_golden("pob_roundtrip.json");

    // 1. ritualist_94 real PoB2 code round-trip, fields, tree write-back, and stateless edit
    let r_gold = &golden["ritualist_94"];
    let code_path = repo_root().join(r_gold["source_file"].as_str().unwrap());
    let code = std::fs::read_to_string(&code_path)
        .unwrap_or_else(|e| panic!("read {}: {e}", code_path.display()));
    let xml = decode_pob_code(&code).expect("decode ritualist-94");
    assert_eq!(xml.len(), r_gold["xml_bytes"].as_u64().unwrap() as usize);
    assert!(code.trim().starts_with(r_gold["code_prefix"].as_str().unwrap()));

    let doc = XmlDocument::parse(&xml).expect("parse ritualist-94 XML");
    let got_fields = fields(&doc.root).expect("extract fields");
    assert_eq!(
        serde_json::to_value(&got_fields).unwrap(),
        r_gold["fields"],
        "ritualist_94 fields mismatch"
    );

    let plan: TreePlan = serde_json::from_value(r_gold["tree_plan"].clone()).unwrap();
    let mut tree_root = doc.root.clone();
    let summary = apply_tree_with_pack(&mut tree_root, &plan, &pack)
        .expect("ritualist_94 apply_tree_with_pack");
    assert_eq!(
        summary.nodes,
        r_gold["tree_writeback_nodes_count"].as_u64().unwrap() as usize
    );
    let spec = tree_root.child("Tree").unwrap().children_by_tag("Spec")[0];
    assert!(spec.child("URL").is_none(), "stale <URL> must be removed");
    let ws1_actual: Vec<&str> = spec
        .child("WeaponSet1")
        .and_then(|e| e.get_attr("nodes"))
        .unwrap_or("")
        .split(',')
        .filter(|s| !s.is_empty())
        .collect();
    let ws2_actual: Vec<&str> = spec
        .child("WeaponSet2")
        .and_then(|e| e.get_attr("nodes"))
        .unwrap_or("")
        .split(',')
        .filter(|s| !s.is_empty())
        .collect();
    let ws1_want: Vec<&str> = r_gold["tree_writeback_ws1"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap())
        .collect();
    let ws2_want: Vec<&str> = r_gold["tree_writeback_ws2"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap())
        .collect();
    assert_eq!(ws1_actual, ws1_want, "tree_writeback_ws1");
    assert_eq!(ws2_actual, ws2_want, "tree_writeback_ws2");

    let outcome = execute_edit(&code, EditOp::Level { level: 95 }, &pack, Lang::Zh)
        .expect("execute_edit level bump");
    assert!(outcome.changed);
    assert_eq!(outcome.state.level, 95);
    assert!(outcome.snapshot.stats_stale);
    assert!(outcome.snapshot.stats.is_empty());
    assert!(!outcome.diff.is_empty());
    assert!(decode_pob_code(&outcome.new_code).unwrap().contains("p2fStale=\"true\""));

    // 2. cow_shared_item + lossless comment preservation
    let cow = &golden["cow_shared_item"];
    let input_xml = cow["input_xml"].as_str().unwrap();
    let mut cow_root = XmlElement::parse(input_xml).expect("parse cow input_xml");
    let orig_item_1 = cow_root
        .child("Items")
        .unwrap()
        .children_by_tag("Item")[0]
        .to_xml();
    let op: FieldOp = serde_json::from_value(cow["op"].clone()).unwrap();
    apply(&mut cow_root, &op).expect("apply cow op");
    let after_item_1 = cow_root
        .child("Items")
        .unwrap()
        .children_by_tag("Item")[0]
        .to_xml();
    assert_eq!(
        orig_item_1 == after_item_1,
        cow["original_item_1_preserved"].as_bool().unwrap()
    );
    assert_eq!(
        cow_root.child("Items").unwrap().children_by_tag("Item").len(),
        cow["item_count_after"].as_u64().unwrap() as usize
    );
    let active_is = cow_root
        .child("Items")
        .unwrap()
        .children_by_tag("ItemSet")
        .into_iter()
        .find(|s| s.get_attr("id") == Some("2"))
        .unwrap();
    let ring1_id = active_is
        .children_by_tag("Slot")
        .into_iter()
        .find(|s| s.get_attr("name") == Some("Ring 1"))
        .unwrap()
        .get_attr("itemId")
        .unwrap();
    let weapon1_id = active_is
        .children_by_tag("Slot")
        .into_iter()
        .find(|s| s.get_attr("name") == Some("Weapon 1"))
        .unwrap()
        .get_attr("itemId")
        .unwrap();
    assert_eq!(ring1_id, cow["ring_1_item_id_after"].as_str().unwrap());
    assert_eq!(weapon1_id, cow["weapon_1_item_id_after"].as_str().unwrap());

    // 3. gem_batch_edit
    let gb = &golden["gem_batch_edit"];
    let mut gem_root = XmlElement::parse(input_xml).unwrap();
    let changes: Vec<GemEdit> = serde_json::from_value(gb["changes"].clone()).unwrap();
    apply_gem_batch(&mut gem_root, &changes).expect("apply_gem_batch");
    let gem_el = gem_root
        .child("Skills")
        .unwrap()
        .child("SkillSet")
        .unwrap()
        .children_by_tag("Skill")[0]
        .children_by_tag("Gem")[0];
    for (k, v) in gb["gem_attrs_after"].as_object().unwrap() {
        assert_eq!(gem_el.get_attr(k), v.as_str(), "gem attr {k}");
    }

    // 4. skill_group_and_squire_guard
    let sg = &golden["skill_group_and_squire_guard"];
    let mut sg_root = XmlElement::parse(input_xml).unwrap();
    apply_skill_group(&mut sg_root, &SkillGroupOp::PrimaryGroup { group: 0 }, |_, _| {
        unreachable!()
    })
    .expect("PrimaryGroup");
    assert_eq!(
        sg_root.child("Build").unwrap().get_attr("mainSocketGroup"),
        sg["primary_group_main_socket_group"].as_str()
    );
    let sq_err = apply_skill_group(&mut sg_root, &SkillGroupOp::RemoveGroup { group: 1 }, |_, _| {
        unreachable!()
    })
    .expect_err("Squire group must be read-only");
    let want_sq = sg["squire_remove_error"].as_str().unwrap();
    let core_msg = want_sq.strip_prefix("ValueError: ").unwrap_or(want_sq);
    assert!(
        sq_err.to_string().contains(core_msg),
        "unexpected squire error: {sq_err}"
    );

    // 5. comment_preservation_note: top-level comment survives parse -> COW -> serialize
    assert!(golden["comment_preservation_note"].as_str().is_some());
    assert!(cow_root
        .children
        .iter()
        .any(|n| matches!(n, XmlNode::Comment(c) if c.contains("top comment"))));
    let serialized = cow_root.to_xml();
    assert!(serialized.contains("<!-- top comment -->"));
}

#[test]
fn item_values_all_8_entries() {
    let pack = open_pack();
    let tr = load_translator(&pack, Lang::Zh).expect("load_translator");
    let golden = load_golden("item_values.json");

    let projections = golden["projections"].as_object().expect("projections");
    assert_eq!(projections.len(), 4);
    for (name, entry) in projections {
        let raw = entry["raw"].as_str().unwrap();
        let actual = project_item(raw, &tr, Lang::Zh)
            .unwrap_or_else(|e| panic!("projection {name} failed: {e}"));
        assert_eq!(
            serde_json::to_value(&actual).unwrap(),
            entry["projected"],
            "projection mismatch: {name}"
        );
    }

    let edits = golden["edits"].as_array().expect("edits");
    assert_eq!(edits.len(), 4);
    for entry in edits {
        let case = entry["case"].as_str().unwrap();
        match case {
            "sign_lock_reject_flip" => {
                let neg_raw = projections["negative_sign_lock"]["raw"].as_str().unwrap();
                let changes = vec![ValueChange {
                    id: 0,
                    values: entry["attempted_values"].as_array().unwrap().clone(),
                }];
                let err = edit_item(neg_raw, None, &changes, Some(&tr))
                    .expect_err("sign_lock_reject_flip must error");
                assert!(
                    err.to_string().contains("field value must keep its original sign"),
                    "unexpected sign_lock error: {err}"
                );
            }
            "direct_quality_and_str_edit" => {
                let raw = entry["raw"].as_str().unwrap();
                let proj = project_item(raw, &tr, Lang::Zh).expect("project direct edit");
                assert_eq!(serde_json::to_value(&proj).unwrap(), entry["projected"]);
                let q = entry["quality"].as_i64().map(|v| v as i32);
                let out = edit_item(raw, q, &[], Some(&tr)).expect("edit quality");
                assert!(out.contains("Quality: +20%\n"), "got: {out}");
            }
            _ => {
                let raw = entry["raw"].as_str().unwrap();
                let q = entry["quality"].as_i64().map(|v| v as i32);
                let changes: Vec<ValueChange> =
                    serde_json::from_value(entry["changes"].clone()).unwrap();
                let actual = edit_item(raw, q, &changes, Some(&tr))
                    .unwrap_or_else(|e| panic!("edit {case} failed: {e}"));
                assert_eq!(actual, entry["result"].as_str().unwrap(), "edit mismatch: {case}");
                if let Some(has_crlf) = entry["has_crlf"].as_bool() {
                    assert_eq!(actual.contains("\r\n"), has_crlf, "CRLF check: {case}");
                }
            }
        }
    }
}

#[test]
fn ninja_import_all_5_cases() {
    let pack = open_pack();
    let golden = load_golden("ninja_import.json");
    let cases = golden["cases"].as_array().expect("cases");
    assert_eq!(cases.len(), 5);

    for case in cases {
        let name = case["case"].as_str().unwrap();
        let input = case["input"].as_str().unwrap();
        let actual = parse_ninja_build(input, &pack, Lang::Zh);

        if let Some(err_str) = case["error"].as_str() {
            let err = actual.expect_err(&format!("case {name} must fail"));
            let msg = err.to_string();
            let core_msg = err_str.strip_prefix("ValueError: ").unwrap_or(err_str);
            match name {
                "empty_object" => assert!(msg.contains("缺少 passives 或 skills"), "{name}: {msg}"),
                "invalid_json" => assert!(msg.contains("Ninja JSON 格式无效"), "{name}: {msg}"),
                "duplicate_key" => assert!(msg.contains("发现重复字段 level"), "{name}: {msg}"),
                "non_finite_nan" => assert!(msg.contains("JSON 不支持非有限数字 NaN"), "{name}: {msg}"),
                _ => assert!(msg.contains(core_msg), "{name}: {msg} vs {core_msg}"),
            }
        } else {
            let outcome = actual.unwrap_or_else(|e| panic!("case {name} failed: {e}"));
            let mut actual_json = serde_json::to_value(&outcome).unwrap();
            actual_json.as_object_mut().unwrap().remove("snapshot");
            assert_eq!(actual_json, case["result"], "ninja_import mismatch: {name}");
            assert_eq!(outcome.snapshot.source, "ninja_build");
            assert_eq!(outcome.snapshot.level, 92);
            assert_eq!(outcome.snapshot.ascendancy, "Infernalist");
        }
    }
}
