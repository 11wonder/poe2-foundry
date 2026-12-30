use std::path::PathBuf;

use crate::model::Lang;
use crate::pob::codec::{decode_pob_code, encode_pob_code, MAX_POB_XML_BYTES};
use crate::pob::fields::{
    apply, apply_gem_batch, apply_skill_group, fields, FieldOp, GemEdit, ResolvedGemAttrs,
    SkillGroupOp,
};
use crate::pob::item_values::{edit_item, project_item, ItemTranslator, LineEnding, ValueChange};
use crate::pob::sha256::sha256_hex;
use crate::pob::xml_dom::{XmlDocument, XmlElement, XmlNode};

fn repo_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .parent()
        .unwrap()
        .to_path_buf()
}

fn upstream_root() -> PathBuf {
    PathBuf::from(
        r"C:\Users\grayd\.gemini\antigravity\brain\ca95a1eb-3deb-423f-8a53-c32002e3d3a6\scratch\poe2-foundry-upstream",
    )
}

#[test]
fn sha256_rfc_vector() {
    assert_eq!(
        sha256_hex(b"abc"),
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );
    assert_eq!(
        sha256_hex(b""),
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
    );
}

#[test]
fn xml_dom_preserves_comments_whitespace_and_attr_order() {
    let input = "<!-- prolog -->\n<PathOfBuilding2>\n  <!-- top comment -->\n  <Build b=\"2\" a=\"1\" custom=\"keep\"/>\n  <Items><![CDATA[raw <text>]]></Items>\n</PathOfBuilding2>\n<!-- epilog -->";
    let doc = XmlDocument::parse(input).unwrap();
    let rt = doc.to_xml();
    assert_eq!(rt, input);
    let build = doc.root.child("Build").unwrap();
    assert_eq!(
        build.attrs.iter().map(|(k, _)| k.as_str()).collect::<Vec<_>>(),
        vec!["b", "a", "custom"]
    );
    assert!(doc.root.children.iter().any(|n| matches!(n, XmlNode::Comment(c) if c == " top comment ")));
}

#[test]
fn codec_rejects_dtd_entity_control_chars_and_trailing_garbage() {
    use base64::engine::general_purpose::URL_SAFE;
    use base64::Engine;
    use flate2::write::ZlibEncoder;
    use flate2::Compression;
    use std::io::Write;

    let encode_raw = |s: &str, trailing: &[u8]| -> String {
        let mut enc = ZlibEncoder::new(Vec::new(), Compression::default());
        enc.write_all(s.as_bytes()).unwrap();
        let mut buf = enc.finish().unwrap();
        buf.extend_from_slice(trailing);
        URL_SAFE.encode(buf)
    };

    // Valid round-trip strips stale stats and sets p2fStale="true".
    let sample = "<PathOfBuilding2><Build level=\"80\"><PlayerStat stat=\"Life\" value=\"2500\"/><MinionStat stat=\"Life\" value=\"100\"/><FullDPSSkill stat=\"x\" value=\"1\"/><Buffs/></Build></PathOfBuilding2>";
    let root = XmlElement::parse(sample).unwrap();
    let encoded = encode_pob_code(&root).unwrap();
    let decoded = decode_pob_code(&encoded).unwrap();
    assert!(decoded.contains("p2fStale=\"true\""));
    assert!(!decoded.contains("PlayerStat"));
    assert!(!decoded.contains("MinionStat"));
    assert!(!decoded.contains("FullDPSSkill"));
    assert!(!decoded.contains("Buffs"));

    // Trailing garbage rejected.
    let trailing_code = encode_raw(sample, b"junk");
    assert!(decode_pob_code(&trailing_code).is_err());

    // DTD rejected.
    let dtd_code = encode_raw("<!DOCTYPE foo><PathOfBuilding2><Build/></PathOfBuilding2>", &[]);
    assert!(decode_pob_code(&dtd_code).is_err());

    // ENTITY rejected.
    let ent_code = encode_raw("<!ENTITY x \"y\"><PathOfBuilding2><Build/></PathOfBuilding2>", &[]);
    assert!(decode_pob_code(&ent_code).is_err());

    // Control char rejected.
    let ctrl_code = encode_raw("<PathOfBuilding2><Build level=\"80\"/>\x07</PathOfBuilding2>", &[]);
    assert!(decode_pob_code(&ctrl_code).is_err());

    // Verify bomb guard constant is 10 MiB.
    assert_eq!(MAX_POB_XML_BYTES, 10 * 1024 * 1024);
}

#[test]
fn add_group_inserts_before_tombstones_and_syncs_calcs() {
    let xml = r#"<PathOfBuilding2>
  <Build level="80" mainSocketGroup="2" mainSkillIndex="1"/>
  <Calcs><Input name="skill_number" number="2"/></Calcs>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true"><Gem nameSpec="Arc" gemId="Arc" level="10" quality="0" enabled="true"/></Skill>
      <Skill enabled="true"><Gem nameSpec="Spark" gemId="Spark" level="10" quality="0" enabled="true"/></Skill>
      <Skill enabled="true" removed="true"><Gem nameSpec="Old" gemId="Old" level="1" quality="0" enabled="false"/></Skill>
    </SkillSet>
  </Skills>
</PathOfBuilding2>"#;
    let mut root = XmlElement::parse(xml).unwrap();
    apply_skill_group(
        &mut root,
        &SkillGroupOp::AddGroup {
            id: "Metadata/Items/Gems/SkillGemFireball".to_string(),
            level: 20,
            quality: 20,
            enabled: true,
        },
        |_, _| {
            Ok(ResolvedGemAttrs {
                gem_id: "Metadata/Items/Gems/SkillGemFireball".to_string(),
                name_spec: "Fireball".to_string(),
                skill_id: "FireballPlayer".to_string(),
            })
        },
    )
    .unwrap();
    let ss = root.child("Skills").unwrap().child("SkillSet").unwrap();
    let all_skills = ss.children_by_tag("Skill");
    assert_eq!(all_skills.len(), 4);
    assert_eq!(all_skills[2].child("Gem").unwrap().get_attr("nameSpec"), Some("Fireball"));
    assert_eq!(all_skills[3].get_attr("removed"), Some("true"));

    // primary_group syncs Build/@mainSocketGroup AND Calcs/Input[@name="skill_number"].
    apply_skill_group(&mut root, &SkillGroupOp::PrimaryGroup { group: 2 }, |_, _| unreachable!()).unwrap();
    assert_eq!(root.child("Build").unwrap().get_attr("mainSocketGroup"), Some("3"));
    assert_eq!(root.child("Build").unwrap().get_attr("mainSkillIndex"), None);
    assert_eq!(
        root.child("Calcs").unwrap().child("Input").unwrap().get_attr("number"),
        Some("3")
    );

    // remove_group remaps mainSocketGroup and Calcs/Input.
    apply_skill_group(&mut root, &SkillGroupOp::RemoveGroup { group: 2 }, |_, _| unreachable!()).unwrap();
    assert_eq!(root.child("Build").unwrap().get_attr("mainSocketGroup"), Some("1"));
    assert_eq!(
        root.child("Calcs").unwrap().child("Input").unwrap().get_attr("number"),
        Some("1")
    );
}

#[test]
fn cow_triggers_when_shared_with_tree_jewel_socket() {
    let xml = r#"<PathOfBuilding2>
  <Build level="80"/>
  <Tree activeSpec="1"><Spec><Sockets><Socket nodeId="123" itemId="1"/></Sockets></Spec></Tree>
  <Items activeItemSet="1">
    <Item id="1">Rarity: RARE
Shared Jewel
Sapphire
Implicits: 0
+10 to Strength</Item>
    <ItemSet id="1">
      <Slot name="Ring 1" itemId="1"/>
    </ItemSet>
  </Items>
</PathOfBuilding2>"#;
    let mut root = XmlElement::parse(xml).unwrap();
    apply(
        &mut root,
        &FieldOp::Item {
            slot: "Ring 1".to_string(),
            item: "Rarity: NORMAL\nGold Ring\nGold Ring".to_string(),
        },
    )
    .unwrap();
    let items = root.child("Items").unwrap();
    assert_eq!(items.children_by_tag("Item").len(), 2);
    assert!(items.children_by_tag("Item")[0].text().contains("Shared Jewel"));
    let ring_id = items
        .child("ItemSet")
        .unwrap()
        .child("Slot")
        .unwrap()
        .get_attr("itemId");
    assert_eq!(ring_id, Some("2"));
    assert_eq!(
        root.child("Tree")
            .unwrap()
            .child("Spec")
            .unwrap()
            .child("Sockets")
            .unwrap()
            .child("Socket")
            .unwrap()
            .get_attr("itemId"),
        Some("1")
    );
}

#[test]
fn item_values_multi_ratio_error_and_line_endings() {
    let mut tr = ItemTranslator::default();
    tr.known_templates
        .insert("adds # to # fire damage".to_string());
    let raw = "Rarity: RARE\rTest\nIron Ring\r\nItem Level: 80\r\nImplicits: 0\r\n{range:0.5,0.5}Adds (1-2) to (5-6) Fire Damage\r\n";
    let p = project_item(raw, &tr, Lang::En).unwrap();
    assert_eq!(p.mods[0].fields.len(), 2);
    // Editing a multi-ratio range to an unrepresentable decimal triggers multi-ratio guard.
    let err = edit_item(
        "Rarity: RARE\rTest\nIron Ring\r\nItem Level: 80\r\nImplicits: 0\r\n{range:0.5,0.5}Adds (1-4) to (10-13) Fire Damage\r\n",
        None,
        &[ValueChange {
            id: 0,
            values: vec![serde_json::json!(2.3), serde_json::json!(11)],
        }],
        Some(&tr),
    );
    assert!(err.is_err());
    assert!(err.unwrap_err().to_string().contains("another value"));

    // Preserve exact mixed CR/LF/CRLF endings when unchanged.
    let edited = edit_item(raw, Some(20), &[], Some(&tr)).unwrap();
    assert!(edited.contains("Rarity: RARE\r"));
    assert!(edited.contains("Test\n"));
    assert!(edited.contains("Iron Ring\r\n"));
    assert!(edited.contains("Quality: +20%\r\n"));
    assert_eq!(LineEnding::CrLf.as_str(), "\r\n");
    assert_eq!(LineEnding::Cr.as_str(), "\r");
    assert_eq!(LineEnding::Lf.as_str(), "\n");
    assert_eq!(LineEnding::None.as_str(), "");
}

#[test]
fn gem_batch_is_atomic_on_error() {
    let xml = r#"<PathOfBuilding2>
  <Build level="80"/>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true">
        <Gem nameSpec="Fireball" gemId="Fireball" level="20" quality="0" enabled="true"/>
      </Skill>
      <Skill enabled="true" source="Item:1:Sword">
        <Gem nameSpec="Spark" gemId="Spark" level="10" quality="0" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
</PathOfBuilding2>"#;
    let mut root = XmlElement::parse(xml).unwrap();
    let res = apply_gem_batch(
        &mut root,
        &[
            GemEdit { group: 0, gem: 0, level: 21, quality: 20, enabled: true },
            GemEdit { group: 1, gem: 0, level: 11, quality: 0, enabled: true },
        ],
    );
    assert!(res.is_err());
    // Group 0 must remain untouched because batch is atomic!
    let fb = root
        .child("Skills")
        .unwrap()
        .child("SkillSet")
        .unwrap()
        .children_by_tag("Skill")[0]
        .child("Gem")
        .unwrap();
    assert_eq!(fb.get_attr("level"), Some("20"));
}

#[cfg(feature = "datapack")]
#[test]
fn golden_item_values_all_8_entries() {
    let pack = crate::datapack::DataPack::open(repo_root().join("dist/packs/1.0.1"))
        .expect("open DataPack 1.0.1");
    let tr = crate::pob::item_values::load_translator(&pack, Lang::Zh).unwrap();
    let golden_path = repo_root().join("tools/parity/goldens/item_values.json");
    let golden: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(&golden_path).unwrap()).unwrap();

    // 4 projections
    let projections = golden["projections"].as_object().unwrap();
    assert_eq!(projections.len(), 4);
    for (name, entry) in projections {
        let raw = entry["raw"].as_str().unwrap();
        let actual = project_item(raw, &tr, Lang::Zh)
            .unwrap_or_else(|e| panic!("projection {name} failed: {e}"));
        let actual_json = serde_json::to_value(&actual).unwrap();
        let expected_json = &entry["projected"];
        assert_eq!(
            &actual_json, expected_json,
            "item_values projection mismatch for {name}"
        );
    }

    // 4 edits
    let edits = golden["edits"].as_array().unwrap();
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
                    .expect_err("sign_lock_reject_flip must fail");
                assert!(
                    err.to_string().contains("field value must keep its original sign"),
                    "unexpected error: {err}"
                );
            }
            "direct_quality_and_str_edit" => {
                let raw = entry["raw"].as_str().unwrap();
                let proj = project_item(raw, &tr, Lang::Zh).unwrap();
                assert_eq!(serde_json::to_value(&proj).unwrap(), entry["projected"]);
                let q = entry["quality"].as_i64().map(|v| v as i32);
                let out = edit_item(raw, q, &[], Some(&tr)).unwrap();
                assert!(out.contains("Quality: +20%\n"));
            }
            _ => {
                let raw = entry["raw"].as_str().unwrap();
                let q = entry["quality"].as_i64().map(|v| v as i32);
                let changes: Vec<ValueChange> =
                    serde_json::from_value(entry["changes"].clone()).unwrap();
                let actual = edit_item(raw, q, &changes, Some(&tr))
                    .unwrap_or_else(|e| panic!("edit {case} failed: {e}"));
                let expected = entry["result"].as_str().unwrap();
                assert_eq!(actual, expected, "item_values edit mismatch for {case}");
                if let Some(has_crlf) = entry["has_crlf"].as_bool() {
                    assert_eq!(actual.contains("\r\n"), has_crlf);
                }
            }
        }
    }
}

#[cfg(feature = "datapack")]
#[test]
fn golden_pob_roundtrip_all_5_sections() {
    let pack = crate::datapack::DataPack::open(repo_root().join("dist/packs/1.0.1"))
        .expect("open DataPack 1.0.1");
    let golden_path = repo_root().join("tools/parity/goldens/pob_roundtrip.json");
    let golden: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(&golden_path).unwrap()).unwrap();

    // 1. ritualist_94 real PoB2 code round-trip + fields + tree write-back
    let r_gold = &golden["ritualist_94"];
    let code_path = upstream_root().join(r_gold["source_file"].as_str().unwrap());
    let code = std::fs::read_to_string(&code_path).unwrap();
    let xml = decode_pob_code(&code).unwrap();
    assert_eq!(xml.len(), r_gold["xml_bytes"].as_u64().unwrap() as usize);
    assert!(code.trim().starts_with(r_gold["code_prefix"].as_str().unwrap()));

    let doc = XmlDocument::parse(&xml).unwrap();
    let actual_fields = fields(&doc.root).unwrap();
    assert_eq!(
        serde_json::to_value(&actual_fields).unwrap(),
        r_gold["fields"],
        "ritualist_94 fields mismatch"
    );

    // Tree write-back round-trip on real ritualist-94
    let plan: crate::model::TreePlan =
        serde_json::from_value(r_gold["tree_plan"].clone()).unwrap();
    let mut tree_root = doc.root.clone();
    let summary = crate::pob::tree_write::apply_tree_with_pack(&mut tree_root, &plan, &pack)
        .expect("ritualist_94 apply_tree failed");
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
    let ws1_expected: Vec<&str> = r_gold["tree_writeback_ws1"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap())
        .collect();
    let ws2_expected: Vec<&str> = r_gold["tree_writeback_ws2"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap())
        .collect();
    assert_eq!(ws1_actual, ws1_expected);
    assert_eq!(ws2_actual, ws2_expected);

    // Stateless execute_edit round-trip on ritualist-94 (level bump).
    let outcome = crate::pob::editor::execute_edit(
        &code,
        crate::pob::editor::EditOp::Level { level: 95 },
        &pack,
        Lang::Zh,
    )
    .unwrap();
    assert!(outcome.changed);
    assert_eq!(outcome.state.level, 95);
    assert!(outcome.snapshot.stats_stale);
    assert!(outcome.snapshot.stats.is_empty());
    assert!(!outcome.diff.is_empty());
    let decoded_after = decode_pob_code(&outcome.new_code).unwrap();
    assert!(decoded_after.contains("p2fStale=\"true\""));

    // 2. cow_shared_item (including top-level comment preservation!)
    let cow = &golden["cow_shared_item"];
    let input_xml = cow["input_xml"].as_str().unwrap();
    let mut cow_root = XmlElement::parse(input_xml).unwrap();
    let orig_item_1 = cow_root
        .child("Items")
        .unwrap()
        .children_by_tag("Item")[0]
        .to_xml();
    let op: FieldOp = serde_json::from_value(cow["op"].clone()).unwrap();
    apply(&mut cow_root, &op).unwrap();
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
    // Comment preserved inside root!
    assert!(cow_root
        .children
        .iter()
        .any(|n| matches!(n, XmlNode::Comment(c) if c.contains("top comment"))));

    // 3. gem_batch_edit
    let gb = &golden["gem_batch_edit"];
    let mut gem_root = XmlElement::parse(input_xml).unwrap();
    let changes: Vec<GemEdit> = serde_json::from_value(gb["changes"].clone()).unwrap();
    apply_gem_batch(&mut gem_root, &changes).unwrap();
    let gem_el = gem_root
        .child("Skills")
        .unwrap()
        .child("SkillSet")
        .unwrap()
        .children_by_tag("Skill")[0]
        .children_by_tag("Gem")[0];
    let expected_attrs = gb["gem_attrs_after"].as_object().unwrap();
    for (k, v) in expected_attrs {
        assert_eq!(gem_el.get_attr(k), v.as_str(), "gem attr mismatch for {k}");
    }

    // 4. skill_group_and_squire_guard
    let sg = &golden["skill_group_and_squire_guard"];
    let mut sg_root = XmlElement::parse(input_xml).unwrap();
    apply_skill_group(&mut sg_root, &SkillGroupOp::PrimaryGroup { group: 0 }, |_, _| unreachable!()).unwrap();
    assert_eq!(
        sg_root.child("Build").unwrap().get_attr("mainSocketGroup"),
        sg["primary_group_main_socket_group"].as_str()
    );
    let sq_err = apply_skill_group(
        &mut sg_root,
        &SkillGroupOp::RemoveGroup { group: 1 },
        |_, _| unreachable!(),
    )
    .expect_err("Squire group must be read-only");
    let expected_sq_err = sg["squire_remove_error"].as_str().unwrap();
    let core_msg = expected_sq_err
        .strip_prefix("ValueError: ")
        .unwrap_or(expected_sq_err);
    assert_eq!(sq_err.to_string().contains(core_msg), true, "got: {sq_err}");

    // 5. comment_preservation_note verified via lossless DOM above
    assert!(golden["comment_preservation_note"].as_str().is_some());
}

#[cfg(feature = "datapack")]
#[test]
fn item_builder_search_and_make_item_smoke() {
    let pack = crate::datapack::DataPack::open(repo_root().join("dist/packs/1.0.1")).unwrap();
    let cat = crate::pob::item_builder::ItemCatalog::load(&pack).unwrap();
    let boots = cat.search("Boots", "Thunderstep", "unique", 0, Lang::Zh).unwrap();
    assert!(!boots.items.is_empty());
    let first = &boots.items[0];
    let text = cat.make_item("Boots", &first.id, 82, 50, &[]).unwrap();
    assert!(text.starts_with("Rarity: UNIQUE\n"));
    let parsed = crate::pob::parser::parse_pob_item_text(&text);
    assert!(cat.spare_fits("Boots", &parsed));
    assert!(!cat.spare_fits("Helmet", &parsed));
}
