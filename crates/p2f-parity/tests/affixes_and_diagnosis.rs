//! Differential parity tests for `affixes_panel.json` (4/4) and
//! `diagnosis_precheck.json` (8 checks + 55 passive stat lines + normalize summaries).

use p2f_core::diagnosis::{
    aggregate_passive_stats_from_pack, normalize_build, precheck_build,
};
use p2f_core::model::Lang;
use p2f_core::mods::{
    decorate_build_record, equipment_panel, expand_pale_sovereign_affinities,
    resolve_granted_skill,
};
use p2f_core::pob::{decode_pob_code, parser::parse_pob_xml_detailed};
use p2f_parity::{load_golden, open_pack, repo_root};
use serde_json::{json, Value};

#[test]
fn affixes_panel_all_4_sections() {
    let pack = open_pack();
    let golden = load_golden("affixes_panel.json");

    // 1. granted_skill (4 entries)
    assert!(
        resolve_granted_skill(&pack, "Grants Skill: Level 8 Thunderous Leap", Lang::Zh)
            .unwrap()
            .is_none()
    );
    assert!(
        resolve_granted_skill(&pack, "Grants Skill: Level 8 Thunderous Leap", Lang::En)
            .unwrap()
            .is_none()
    );
    let fb_zh = serde_json::to_value(
        resolve_granted_skill(&pack, "Grants Skill: Level 18 Fireball", Lang::Zh).unwrap(),
    )
    .unwrap();
    assert_eq!(fb_zh, golden["granted_skill"]["fireball_18_zh"]);
    let fb_en = serde_json::to_value(
        resolve_granted_skill(&pack, "Grants Skill: Level 18 Fireball", Lang::En).unwrap(),
    )
    .unwrap();
    assert_eq!(fb_en, golden["granted_skill"]["fireball_18_en"]);

    // 2. equipment_panel (zh & en)
    let item = json!({
        "slot": "Boots",
        "name": "Thunderstep",
        "base": "Studded Boots",
        "rarity": "UNIQUE",
        "ilvl": 82,
        "quality": 20,
        "implicit_mods": ["+20% Movement Speed"],
        "explicit_mods": ["Grants Skill: Level 8 Thunderous Leap", "+30% to Lightning Resistance"],
    });
    for (lang, key) in [(Lang::Zh, "zh"), (Lang::En, "en")] {
        let got = serde_json::to_value(equipment_panel(&pack, &item, lang).unwrap()).unwrap();
        assert_eq!(got, golden["equipment_panel"][key], "equipment_panel.{key}");
    }

    // 3. pale_sovereign_affinity (zh & en)
    let jewel = json!({
        "name": "Pale Sovereign's Demand",
        "base": "Ruby",
        "rarity": "UNIQUE",
        "explicit_mods": ["Allocates Beef", "Small Passive Skills grant +10% Fire Damage"],
    });
    for (lang, key) in [(Lang::Zh, "zh"), (Lang::En, "en")] {
        let got = serde_json::to_value(
            expand_pale_sovereign_affinities(&pack, &jewel, lang).unwrap(),
        )
        .unwrap();
        assert_eq!(
            got, golden["pale_sovereign_affinity"][key],
            "pale_sovereign_affinity.{key}"
        );
    }

    // 4. decorate (zh & en)
    let sample_record = json!({
        "id": "fixture-affix-1",
        "source": "pob",
        "snapshot": {
            "items": [{
                "slot": "Boots",
                "name": "Thunderstep",
                "base": "Studded Boots",
                "rarity": "UNIQUE",
                "ilvl": 82,
                "quality": 20,
                "implicit_mods": ["+20% Movement Speed"],
                "explicit_mods": ["Grants Skill: Level 8 Thunderous Leap", "+30% to Lightning Resistance"],
                "raw": "Rarity: UNIQUE\nThunderstep\nStudded Boots\nItem Level: 82\nQuality: +20%\nImplicits: 1\n+20% Movement Speed\nGrants Skill: Level 8 Thunderous Leap\n+30% to Lightning Resistance\n",
            }],
            "jewels": [jewel],
        }
    });
    for (lang, key) in [(Lang::Zh, "zh"), (Lang::En, "en")] {
        let got = decorate_build_record(&pack, &sample_record, lang).unwrap();
        assert_eq!(got, golden["decorate"][key], "decorate.{key}");
    }
}

fn assert_checks_match(got: &[p2f_core::model::CheckResult], want: &[Value], label: &str) {
    assert_eq!(got.len(), want.len(), "{label}: check count mismatch");
    for (i, (a, e)) in got.iter().zip(want.iter()).enumerate() {
        assert_eq!(a.category.as_deref(), e["category"].as_str(), "{label}[{i}] category");
        assert_eq!(a.title, e["title"].as_str().unwrap(), "{label}[{i}] title");
        assert_eq!(a.detail, e["detail"].as_str().unwrap(), "{label}[{i}] detail");
        assert_eq!(
            serde_json::to_value(a.severity).unwrap(),
            e["severity"],
            "{label}[{i}] severity"
        );
    }
}

#[test]
fn diagnosis_precheck_all_8_checks_55_stats_and_normalize_summaries() {
    let pack = open_pack();
    let golden = load_golden("diagnosis_precheck.json");
    let pob_golden = load_golden("pob_roundtrip.json");

    // End-to-end parse of examples/ritualist-94.txt
    let source = golden["source"].as_str().unwrap();
    let code = std::fs::read_to_string(repo_root().join(source))
        .unwrap_or_else(|e| panic!("read {source}: {e}"));
    let xml = decode_pob_code(&code).expect("decode ritualist-94 PoB code");
    let details =
        parse_pob_xml_detailed(&xml, "pob", "ritualist-94").expect("parse ritualist-94 XML");
    let parsed_json = serde_json::to_value(&details.snapshot).unwrap();
    let jewels_json = serde_json::to_value(&details.jewels).unwrap();

    // Verify passive stat aggregation (55 lines)
    let tp = &pob_golden["ritualist_94"]["tree_plan"];
    let mut all_hashes: Vec<String> = Vec::new();
    for k in [
        "passives",
        "ascendancy_passives",
        "weapon_set_1",
        "weapon_set_2",
        "weapon_set_3",
    ] {
        if let Some(arr) = tp.get(k).and_then(|v| v.as_array()) {
            for x in arr {
                if let Some(s) = x.as_str() {
                    if !all_hashes.iter().any(|e| e == s) {
                        all_hashes.push(s.to_string());
                    }
                }
            }
        }
    }
    for k in ["class_start", "ascendancy_start"] {
        if let Some(s) = tp.get(k).and_then(|v| v.as_str()) {
            if !s.is_empty() && !all_hashes.iter().any(|e| e == s) {
                all_hashes.push(s.to_string());
            }
        }
    }

    let got_agg = aggregate_passive_stats_from_pack(&pack, &all_hashes, Lang::Zh)
        .expect("aggregate_passive_stats_from_pack");
    let want_agg: Vec<String> = golden["aggregate_passive_stats"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap().to_string())
        .collect();
    assert_eq!(want_agg.len(), 55);
    assert_eq!(got_agg, want_agg, "aggregate_passive_stats mismatch");

    // Verify normalize_zh_summary / normalize_en_summary using canonical fixture shape
    let raw_snap = json!({
        "source": "pob",
        "character": {
            "name": "Ritualist Lv.94",
            "level": 94,
            "ascendancy_raw": "Ritualist",
            "account": "",
            "league": "",
        },
        "passive_hashes": all_hashes,
        "weapon_set_1_hashes": tp["weapon_set_1"],
        "weapon_set_2_hashes": tp["weapon_set_2"],
        "weapon_set_3_hashes": tp["weapon_set_3"],
        "items": parsed_json["items"],
        "jewels": jewels_json,
        "skills": parsed_json["skills"],
    });
    let norm_zh = normalize_build(&pack, &raw_snap, Lang::Zh).expect("normalize_build zh");
    assert_eq!(
        norm_zh["character"], golden["normalize_zh_summary"]["character"],
        "normalize_zh_summary.character"
    );
    let norm_en = normalize_build(&pack, &raw_snap, Lang::En).expect("normalize_build en");
    assert_eq!(
        norm_en["character"], golden["normalize_en_summary"]["character"],
        "normalize_en_summary.character"
    );

    // Also verify item/jewel/skill/passive counts from parsed ritualist-94!
    assert_eq!(
        norm_zh["items"].as_array().map(|a| a.len()),
        Some(golden["normalize_zh_summary"]["items_count"].as_u64().unwrap() as usize),
        "normalize_zh_summary.items_count"
    );
    assert_eq!(
        norm_zh["jewels"].as_array().map(|a| a.len()),
        Some(golden["normalize_zh_summary"]["jewels_count"].as_u64().unwrap() as usize),
        "normalize_zh_summary.jewels_count"
    );
    assert_eq!(
        norm_zh["skills"].as_array().map(|a| a.len()),
        Some(golden["normalize_zh_summary"]["skills_count"].as_u64().unwrap() as usize),
        "normalize_zh_summary.skills_count"
    );
    assert_eq!(
        norm_en["items"].as_array().map(|a| a.len()),
        Some(golden["normalize_en_summary"]["items_count"].as_u64().unwrap() as usize),
        "normalize_en_summary.items_count"
    );
    assert_eq!(
        norm_en["jewels"].as_array().map(|a| a.len()),
        Some(golden["normalize_en_summary"]["jewels_count"].as_u64().unwrap() as usize),
        "normalize_en_summary.jewels_count"
    );
    assert_eq!(
        norm_en["skills"].as_array().map(|a| a.len()),
        Some(golden["normalize_en_summary"]["skills_count"].as_u64().unwrap() as usize),
        "normalize_en_summary.skills_count"
    );
    assert_eq!(
        norm_zh["passive_hashes"].as_array().map(|a| a.len()),
        Some(golden["normalize_zh_summary"]["passive_count"].as_u64().unwrap() as usize),
        "normalize_zh_summary.passive_count"
    );
    // 134 main-tree nodes + 8 ascendancy nodes + 1 ascendancy start = 143 total hashes
    assert_eq!(norm_zh["passives_summary"]["total_allocated"].as_u64(), Some(134));
    assert_eq!(norm_zh["passives_summary"]["ascendancy_allocated"].as_u64(), Some(8));

    // Verify all 8 precheck checks (zh 4 + en 4)
    let snap_zh = json!({
        "character": { "level": 94, "ascendancy_raw": "Ritualist" },
        "stats": {
            "fire_res": 75,
            "cold_res": 51,
            "lightning_res": 51,
            "chaos_res": 22,
            "life": 1500,
            "energy_shield": 464,
        },
        "items": [{ "slot": "Amulet" }],
        "passives_summary": {
            "anoint": "时间之流 / 持久恩惠 / 奇术发生器 / 杰作",
            "ascendancy_allocated": 8,
        },
    });
    assert_checks_match(
        &precheck_build(&snap_zh, Lang::Zh),
        golden["precheck_zh"].as_array().unwrap(),
        "precheck_zh",
    );

    let snap_en = json!({
        "character": { "level": 94, "ascendancy_raw": "Ritualist" },
        "stats": {
            "fire_res": 75,
            "cold_res": 51,
            "lightning_res": 51,
            "chaos_res": 22,
            "life": 1500,
            "energy_shield": 464,
        },
        "items": [{ "slot": "Amulet" }],
        "passives_summary": {
            "anoint": "Flow of Time / Lasting Boons / Thaumaturgic Generator / Magnum Opus",
            "ascendancy_allocated": 8,
        },
    });
    assert_checks_match(
        &precheck_build(&snap_en, Lang::En),
        golden["precheck_en"].as_array().unwrap(),
        "precheck_en",
    );
}
