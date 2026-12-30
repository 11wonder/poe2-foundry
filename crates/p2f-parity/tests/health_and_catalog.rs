//! DataPack health check and `catalog_queries.json` (33/33) differential parity tests.

use std::collections::HashMap;
use std::str::FromStr;

use p2f_core::catalog::{
    check_datapack_health, rank_skills_by_level, search_anoints, search_bases, search_keywords,
    search_mechanism, search_mods, search_skills, search_spectres, search_uniques,
    search_vaal_enchants, AnointQuery, BaseQuery, MechanismQuery, ModQuery, RankSkillsQuery,
    SkillQuery, SpectreQuery, UniqueQuery, VaalEnchantQuery,
};
use p2f_core::model::Lang;
use p2f_core::mods::{calc_mod_probability, ModProbabilityInput};
use p2f_core::tree::load_passive_graph;
use p2f_parity::{load_golden, open_pack};
use serde_json::Value;

fn str_vec(v: Option<&Value>) -> Vec<String> {
    v.and_then(|x| x.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|i| i.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default()
}

fn s_field<'a>(v: &'a Value, k: &str) -> &'a str {
    v.get(k).and_then(|x| x.as_str()).unwrap_or("")
}

#[test]
fn datapack_101_health_check_passes() {
    let pack = open_pack();
    assert_eq!(pack.data_version(), "1.0.1", "pack.data_version()");
    assert!(pack.has_lang(Lang::Zh), "missing zh lang pack");
    assert!(pack.has_lang(Lang::En), "missing en lang pack");
    assert!(pack.has_lang(Lang::Tw), "missing tw lang pack");

    let report = check_datapack_health(&pack).expect("check_datapack_health");
    assert!(report.ok, "health check failed: {:?}", report.issues);
    assert_eq!(report.data_version, "1.0.1");
    assert_eq!(report.lang_reports.len(), 3);
    assert!(
        report.ninja_id_coverage > 0.90,
        "unexpected ninja_id_coverage={}",
        report.ninja_id_coverage
    );
}

#[test]
fn catalog_queries_mod_searches_all_8() {
    let pack = open_pack();
    let golden = load_golden("catalog_queries.json");
    let cases = golden["mod_searches"].as_array().expect("mod_searches");
    assert_eq!(cases.len(), 8);

    for (idx, case) in cases.iter().enumerate() {
        let lang = Lang::from_str(case["lang"].as_str().unwrap()).unwrap();
        let q = ModQuery {
            keywords: str_vec(case.get("keywords")),
            category: case.get("category").and_then(|v| v.as_str()).map(str::to_string),
            limit: case["limit"].as_u64().unwrap() as usize,
            ..Default::default()
        };
        let got = search_mods(&pack, lang, &q).expect("search_mods");
        let want = &case["result"];
        assert_eq!(
            got["matched_raw_rows"], want["matched_raw_rows"],
            "mod_searches[{idx}] matched_raw_rows (lang={lang}, kw={:?}, cat={:?})",
            q.keywords, q.category
        );
        assert_eq!(
            got["grouped_count"], want["grouped_count"],
            "mod_searches[{idx}] grouped_count"
        );
        assert_eq!(
            got["truncated"], want["truncated"],
            "mod_searches[{idx}] truncated"
        );
        assert_eq!(got["items"], want["items"], "mod_searches[{idx}] items");
    }
}

#[test]
fn catalog_queries_entities_all_15() {
    let pack = open_pack();
    let golden = load_golden("catalog_queries.json");
    let empty_tags: HashMap<String, Vec<String>> = HashMap::new();

    // anoints (2)
    let anoints = golden["anoints"].as_array().unwrap();
    assert_eq!(anoints.len(), 2);
    for (idx, case) in anoints.iter().enumerate() {
        let inp = &case["input"];
        let lang = Lang::from_str(inp["lang"].as_str().unwrap()).unwrap();
        let q = AnointQuery {
            keywords: str_vec(inp.get("keywords")),
            limit: inp["limit"].as_u64().unwrap() as usize,
            ..Default::default()
        };
        let got = search_anoints(&pack, lang, &q).unwrap();
        let want = &case["result"];
        assert_eq!(got["matched_count"], want["matched_count"], "anoints[{idx}] count");
        assert_eq!(got["truncated"], want["truncated"], "anoints[{idx}] truncated");
        let got_slugs: Vec<&str> = got["items"].as_array().unwrap().iter().map(|x| s_field(x, "slug")).collect();
        let want_slugs: Vec<&str> = want["items"].as_array().unwrap().iter().map(|x| s_field(x, "slug")).collect();
        assert_eq!(got_slugs, want_slugs, "anoints[{idx}] slugs");
    }

    // bases (2)
    let bases = golden["bases"].as_array().unwrap();
    assert_eq!(bases.len(), 2);
    for (idx, case) in bases.iter().enumerate() {
        let inp = &case["input"];
        let lang = Lang::from_str(inp["lang"].as_str().unwrap()).unwrap();
        let q = BaseQuery {
            keywords: str_vec(inp.get("keywords")),
            limit: inp["limit"].as_u64().unwrap() as usize,
            ..Default::default()
        };
        let got = search_bases(&pack, lang, &q).unwrap();
        let want = &case["result"];
        assert_eq!(got["matched_count"], want["matched_count"], "bases[{idx}] count");
        assert_eq!(got["truncated"], want["truncated"], "bases[{idx}] truncated");
        let got_slugs: Vec<&str> = got["items"].as_array().unwrap().iter().map(|x| s_field(x, "slug")).collect();
        let want_slugs: Vec<&str> = want["items"].as_array().unwrap().iter().map(|x| s_field(x, "slug")).collect();
        assert_eq!(got_slugs, want_slugs, "bases[{idx}] slugs");
    }

    // keywords (2)
    let keywords = golden["keywords"].as_array().unwrap();
    assert_eq!(keywords.len(), 2);
    for (idx, case) in keywords.iter().enumerate() {
        let inp = &case["input"];
        let lang = Lang::from_str(inp["lang"].as_str().unwrap()).unwrap();
        let got = search_keywords(
            &pack,
            lang,
            inp["query"].as_str().unwrap(),
            inp["limit"].as_u64().unwrap() as usize,
        )
        .unwrap();
        let want = &case["result"];
        assert_eq!(got["matched_count"], want["matched_count"], "keywords[{idx}] count");
        let got_slugs: Vec<&str> = got["items"].as_array().unwrap().iter().map(|x| s_field(x, "slug")).collect();
        let want_slugs: Vec<&str> = want["items"].as_array().unwrap().iter().map(|x| s_field(x, "slug")).collect();
        assert_eq!(got_slugs, want_slugs, "keywords[{idx}] slugs");
    }

    // skills (3)
    let skills = golden["skills"].as_array().unwrap();
    assert_eq!(skills.len(), 3);
    for (idx, case) in skills.iter().enumerate() {
        let inp = &case["input"];
        let lang = Lang::from_str(inp["lang"].as_str().unwrap()).unwrap();
        let q = SkillQuery {
            keywords: str_vec(inp.get("keywords")),
            limit: inp["limit"].as_u64().unwrap() as usize,
            ..Default::default()
        };
        let got = search_skills(&pack, lang, &q).unwrap();
        let want = &case["result"];
        assert_eq!(got["matched_count"], want["matched_count"], "skills[{idx}] count");
        assert_eq!(got["total"], want["total"], "skills[{idx}] total");
        assert_eq!(got["truncated"], want["truncated"], "skills[{idx}] truncated");
        let got_slugs: Vec<&str> = got["items"].as_array().unwrap().iter().map(|x| s_field(x, "slug")).collect();
        let want_slugs: Vec<&str> = want["items"].as_array().unwrap().iter().map(|x| s_field(x, "slug")).collect();
        assert_eq!(got_slugs, want_slugs, "skills[{idx}] slugs");
    }

    // spectres (2)
    let spectres = golden["spectres"].as_array().unwrap();
    assert_eq!(spectres.len(), 2);
    for (idx, case) in spectres.iter().enumerate() {
        let inp = &case["input"];
        let lang = Lang::from_str(inp["lang"].as_str().unwrap()).unwrap();
        let q = SpectreQuery {
            keywords: str_vec(inp.get("keywords")),
            limit: inp["limit"].as_u64().unwrap() as usize,
            ..Default::default()
        };
        let got = search_spectres(&pack, lang, &q).unwrap();
        let want = &case["result"];
        assert_eq!(got["matched_count"], want["matched_count"], "spectres[{idx}] count");
        assert_eq!(got["truncated"], want["truncated"], "spectres[{idx}] truncated");
        let got_slugs: Vec<&str> = got["items"].as_array().unwrap().iter().map(|x| s_field(x, "slug")).collect();
        let want_slugs: Vec<&str> = want["items"].as_array().unwrap().iter().map(|x| s_field(x, "slug")).collect();
        assert_eq!(got_slugs, want_slugs, "spectres[{idx}] slugs");
    }

    // uniques (3)
    let uniques = golden["uniques"].as_array().unwrap();
    assert_eq!(uniques.len(), 3);
    for (idx, case) in uniques.iter().enumerate() {
        let inp = &case["input"];
        let lang = Lang::from_str(inp["lang"].as_str().unwrap()).unwrap();
        let q = UniqueQuery {
            keywords: str_vec(inp.get("keywords")),
            limit: inp["limit"].as_u64().unwrap() as usize,
            ..Default::default()
        };
        let got = search_uniques(&pack, lang, &q, &empty_tags).unwrap();
        let want = &case["result"];
        assert_eq!(got["matched_count"], want["matched_count"], "uniques[{idx}] count");
        assert_eq!(
            got["same_line_matched_count"], want["same_line_matched_count"],
            "uniques[{idx}] same_line_matched_count"
        );
        assert_eq!(got["truncated"], want["truncated"], "uniques[{idx}] truncated");
        let got_slugs: Vec<&str> = got["items"].as_array().unwrap().iter().map(|x| s_field(x, "slug")).collect();
        let want_slugs: Vec<&str> = want["items"].as_array().unwrap().iter().map(|x| s_field(x, "slug")).collect();
        assert_eq!(got_slugs, want_slugs, "uniques[{idx}] slugs");
    }

    // vaal_enchants (1)
    let vaal = golden["vaal_enchants"].as_array().unwrap();
    assert_eq!(vaal.len(), 1);
    for (idx, case) in vaal.iter().enumerate() {
        let inp = &case["input"];
        let lang = Lang::from_str(inp["lang"].as_str().unwrap()).unwrap();
        let q = VaalEnchantQuery {
            keywords: str_vec(inp.get("keywords")),
            limit: inp["limit"].as_u64().unwrap() as usize,
            ..Default::default()
        };
        let got = search_vaal_enchants(&pack, lang, &q).unwrap();
        let want = &case["result"];
        assert_eq!(got["matched_count"], want["matched_count"], "vaal_enchants[{idx}] count");
        assert_eq!(got["truncated"], want["truncated"], "vaal_enchants[{idx}] truncated");
        assert_eq!(got["items"], want["items"], "vaal_enchants[{idx}] items");
    }
}

#[test]
fn catalog_queries_rank_skills_and_search_mechanism_all_4() {
    let pack = open_pack();
    let golden = load_golden("catalog_queries.json");
    let empty_tags: HashMap<String, Vec<String>> = HashMap::new();

    let rank_cases = golden["rank_skills_by_level"].as_array().unwrap();
    assert_eq!(rank_cases.len(), 2);
    for (idx, case) in rank_cases.iter().enumerate() {
        let inp = &case["input"];
        let lang = inp
            .get("lang")
            .and_then(|v| v.as_str())
            .map(|s| Lang::from_str(s).unwrap())
            .unwrap_or(Lang::Zh);
        let q = RankSkillsQuery {
            level: inp["level"].as_u64().unwrap() as u32,
            metric: inp["metric"].as_str().unwrap().to_string(),
            tag_filter: inp.get("tag_filter").and_then(|v| v.as_str()).map(str::to_string),
            top_n: inp["top_n"].as_u64().unwrap() as usize,
        };
        let got = rank_skills_by_level(&pack, lang, &q).unwrap();
        let want = &case["result"];
        assert_eq!(got["scanned_gems"], want["scanned_gems"], "rank_skills[{idx}] scanned_gems");
        assert_eq!(got["matched_count"], want["matched_count"], "rank_skills[{idx}] matched_count");
        assert_eq!(got["top_items"], want["top_items"], "rank_skills[{idx}] top_items");
    }

    let mech_cases = golden["search_mechanism"].as_array().unwrap();
    assert_eq!(mech_cases.len(), 2);
    for (idx, case) in mech_cases.iter().enumerate() {
        let inp = &case["input"];
        let lang = inp
            .get("lang")
            .and_then(|v| v.as_str())
            .map(|s| Lang::from_str(s).unwrap())
            .unwrap_or(Lang::Zh);
        let q = MechanismQuery {
            core_stat: inp["core_stat"].as_str().unwrap().to_string(),
            goal: inp.get("goal").and_then(|v| v.as_str()).map(str::to_string),
            scope: inp
                .get("scope")
                .and_then(|v| v.as_str())
                .unwrap_or("all")
                .to_string(),
            limit_uniques: inp["limit_uniques"].as_u64().unwrap() as usize,
            limit_mods: inp["limit_mods"].as_u64().unwrap() as usize,
            limit_skills: inp["limit_skills"].as_u64().unwrap() as usize,
        };
        let got = search_mechanism(&pack, lang, &q, &empty_tags).unwrap();
        let want = &case["result"];
        assert_eq!(got, *want, "search_mechanism[{idx}] mismatch");
    }
}

#[test]
fn catalog_queries_calc_mod_probability_all_3() {
    let pack = open_pack();
    let golden = load_golden("catalog_queries.json");
    let cases = golden["calc_mod_probability"].as_array().unwrap();
    assert_eq!(cases.len(), 3);

    for (idx, case) in cases.iter().enumerate() {
        let inp = &case["input"];
        let want = &case["result"];
        let lang = if inp["affix_type"].as_str() == Some("Prefix") {
            Lang::En
        } else {
            Lang::Zh
        };
        let input = ModProbabilityInput {
            category: inp["category"].as_str().unwrap().to_string(),
            item_level: inp["item_level"].as_i64().unwrap(),
            affix_type: inp["affix_type"].as_str().map(str::to_string),
            source: inp["source"].as_str().map(str::to_string),
            target_keywords: str_vec(inp.get("target_keywords")),
            existing_families: Vec::new(),
        };
        let got = calc_mod_probability(&pack, lang, &input).expect("calc_mod_probability");
        assert_eq!(got.category.as_deref(), want["category"].as_str(), "prob[{idx}] category");
        assert_eq!(
            got.pool_mod_count,
            want["pool_mod_count"].as_u64().unwrap() as usize,
            "prob[{idx}] pool_mod_count"
        );
        assert_eq!(got.total_weight, want["total_weight"].as_i64().unwrap(), "prob[{idx}] total_weight");
        assert_eq!(
            got.target_mod_count,
            want["target_mod_count"].as_u64().unwrap() as usize,
            "prob[{idx}] target_mod_count"
        );
        assert_eq!(got.target_weight, want["target_weight"].as_i64().unwrap(), "prob[{idx}] target_weight");
        assert_eq!(
            got.combined_probability_pct,
            want["combined_probability_pct"].as_f64().unwrap(),
            "prob[{idx}] combined_probability_pct"
        );
        assert_eq!(got.sources_used, str_vec(want.get("sources_used")), "prob[{idx}] sources_used");
        assert_eq!(
            got.excluded_families,
            str_vec(want.get("excluded_families")),
            "prob[{idx}] excluded_families"
        );
        let want_targets = want["targets"].as_array().unwrap();
        assert_eq!(got.targets.len(), want_targets.len(), "prob[{idx}] targets len");
        for (ti, wt) in want_targets.iter().enumerate() {
            let gt = &got.targets[ti];
            assert_eq!(gt.name, wt["name"].as_str().unwrap(), "prob[{idx}].targets[{ti}] name");
            assert_eq!(gt.text, wt["text"].as_str().unwrap(), "prob[{idx}].targets[{ti}] text");
            assert_eq!(gt.weight, wt["weight"].as_i64().unwrap(), "prob[{idx}].targets[{ti}] weight");
            assert_eq!(
                gt.probability_pct,
                wt["probability_pct"].as_f64().unwrap(),
                "prob[{idx}].targets[{ti}] pct"
            );
        }
    }
}

#[test]
fn catalog_queries_shortest_passive_path_all_3() {
    let pack = open_pack();
    let graph = load_passive_graph(&pack, Lang::Zh).expect("load_passive_graph");
    let golden = load_golden("catalog_queries.json");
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
        let got_val = serde_json::to_value(graph.shortest_passive_path(start, &targets)).unwrap();
        let want = &case["result"];

        if want.get("error").is_some() {
            assert_eq!(got_val["error"], want["error"], "path[{idx}] error");
        } else {
            assert_eq!(got_val["start_node_id"], want["start_node_id"], "path[{idx}] start_node_id");
            assert_eq!(
                got_val["total_points_required"], want["total_points_required"],
                "path[{idx}] total_points_required"
            );
            assert_eq!(
                got_val["allocated_node_count"], want["allocated_node_count"],
                "path[{idx}] allocated_node_count"
            );
            assert_eq!(got_val["targets"], want["targets"], "path[{idx}] targets");
            let gl = got_val["legs"].as_array().unwrap();
            let wl = want["legs"].as_array().unwrap();
            assert_eq!(gl.len(), wl.len(), "path[{idx}] legs len");
            for (g, w) in gl.iter().zip(wl.iter()) {
                assert_eq!(g["to_id"], w["to_id"], "path[{idx}] leg to_id");
                assert_eq!(g["added_points"], w["added_points"], "path[{idx}] leg added_points");
                assert_eq!(g["path"], w["path"], "path[{idx}] leg path");
            }
            assert_eq!(
                got_val["notables_and_keystones_passed"], want["notables_and_keystones_passed"],
                "path[{idx}] notables_and_keystones_passed"
            );
        }
    }
}
