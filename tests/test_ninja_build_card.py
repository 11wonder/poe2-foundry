"""Offline tests for the read-only poe.ninja .build card importer."""

import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import build_diagnosis as bd
import ninja_build_import as ninja


PUBLIC_DATA_DIR = Path(__file__).resolve().parents[1] / "output"
SKILL_ROWS = [
    {"slug": "Fireball", "name": "火球术", "english_name": "Fireball", "category": "Skill Gem"},
    {"slug": "Unleash", "name": "解放", "english_name": "Unleash", "category": "Skill Gem"},
    {"slug": "SupportGemUnleash", "name": "解放辅助", "english_name": "Unleash", "category": "Support Gem"},
    {"slug": "Skeletal_Warrior", "name": "骷髅战士", "english_name": "Skeletal Warrior", "category": "Skill Gem"},
    {"slug": "Skeletal_Warrior_Variant", "name": "骷髅战士变体", "english_name": "Skeletal Warrior", "category": "Skill Gem"},
    {"slug": "Skeletal_Sniper", "name": "骷髅狙击手", "english_name": "Skeletal Sniper", "category": "Skill Gem"},
    {"slug": "Fire_Penetration_II", "name": "火焰穿透 II", "english_name": "Fire Penetration II", "category": "Support Gem"},
    {"slug": "Fire_Attunement", "name": "火焰协调", "english_name": "Fire Attunement", "category": "Support Gem"},
    {"slug": "Artillery_Ballista", "name": "火炮弩炮", "english_name": "Artillery Ballista", "category": "Skill Gem"},
]


def graph_fixture():
    return {
        "meta": {"data_version": "1.0", "generated_at": "2026-12-25 09:27"},
        "nodes": {
            "10": {"name": "Node A", "node_type": "核心天赋", "is_notable": True, "stats": ["+10% 伤害"]},
            "11": {"name": "Node B", "node_type": "小天赋", "stats": ["+10 生命"]},
            "20": {"name": "Ascendancy Start", "node_type": "升华起点", "ascendancy": "Infernalist(狱火师)", "is_ascendancy_start": True},
            "21": {"name": "Ascendancy Notable", "node_type": "升华天赋", "ascendancy": "Infernalist(狱火师)", "is_notable": True},
        },
        "class_groups": [{
            "start": "1",
            "names": ["Witch(女巫)"],
            "ascendancies": [{"id": "Witch1", "name": "Infernalist(狱火师)", "start": "20"}],
        }],
        "ascendancy_starts": {"Infernalist(狱火师)": "20"},
    }


def raw_tree_fixture():
    return {"nodes": {
        "10": {"id": "NinjaNodeA"},
        "20": {"id": "AscendancyWitch1Start"},
        "21": {"id": "AscendancyWitch1Notable"},
    }}


class TestNinjaBuildImport(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        (self.root / "skills").mkdir()
        (self.root / "passive_tree").mkdir()
        (self.root / "skills" / "poe2_skills.jsonl").write_text(
            "".join(json.dumps(row, ensure_ascii=False) + "\n" for row in SKILL_ROWS),
            encoding="utf-8",
        )
        (self.root / "passive_tree" / "poe2_passive_graph.json").write_text(
            json.dumps(graph_fixture(), ensure_ascii=False), encoding="utf-8"
        )
        (self.root / "passive_tree" / "raw_tree_tw_1.0.json").write_text(
            json.dumps(raw_tree_fixture(), ensure_ascii=False), encoding="utf-8"
        )
        self.data_patch = patch.object(ninja, "DATA_DIR", self.root)
        self.data_patch.start()
        ninja._skill_reference.cache_clear()
        ninja._passive_reference.cache_clear()

    def tearDown(self):
        ninja._skill_reference.cache_clear()
        ninja._passive_reference.cache_clear()
        self.data_patch.stop()
        self.temp.cleanup()

    def sample(self):
        return {
            "name": "Only provided data",
            "author": "poe.ninja",
            "ascendancy": "Witch1",
            "level": 90,
            "passives": [
                {"id": "NinjaNodeA", "weapon_sets": [1, 2]},
                {"id": "10", "weapon_sets": [3]},
                {"id": "AscendancyWitch1Notable", "weapon_sets": [1]},
                {"id": "UnknownPassive"},
                {"id": "QuestFlagRewardPassiveTattoo1_", "weapon_sets": [1]},
            ],
            "skills": [
                {
                    "id": "Metadata/Items/Gems/SkillGemFireball",
                    "level": 20,
                    "quality": 20,
                    "support_skills": [
                        {"id": "Metadata/Items/Gems/SupportGemUnleash", "level": 20},
                        {"id": "Metadata/Items/Gems/SupportGemFirePenetrationTwo", "level": 20},
                    ],
                },
                {"id": "Metadata/Items/Gems/SkillGemSkeletalWarrior"},
                {"id": "Metadata/Items/Gems/SkillGemDefinitelyMissing"},
            ],
        }

    def test_snapshot_preserves_only_ninja_data_and_all_weapon_sets(self):
        snapshot = ninja.parse_ninja_build(json.dumps(self.sample(), ensure_ascii=False))
        self.assertEqual(snapshot["source"], "ninja_build")
        self.assertEqual(snapshot["source_label"], "poe.ninja .build")
        self.assertTrue(snapshot["source_key"].startswith("ninja:"))
        self.assertEqual(len(snapshot["source_digest"]), 64)
        self.assertEqual(snapshot["character"]["name"], "Only provided data")
        self.assertEqual(snapshot["character"]["level"], 90)
        self.assertEqual(snapshot["character"]["ascendancy_raw"], "Infernalist")
        self.assertEqual(snapshot["ninja_ascendancy"], "Witch1")
        self.assertEqual(snapshot["items"], [])
        self.assertEqual(snapshot["jewels"], [])
        self.assertEqual(snapshot["stats"], {})
        self.assertNotIn("active_weapon_set", snapshot)
        self.assertIn("stats", snapshot["unavailable_fields"])

        # The stable Ninja ID and its numeric graph ID resolve to one node; set
        # memberships are unioned without inventing a default/active set.
        self.assertEqual(snapshot["passive_hashes"], ["10", "21", "UnknownPassive"])
        self.assertEqual(snapshot["weapon_set_1_hashes"], ["10", "21"])
        self.assertEqual(snapshot["weapon_set_2_hashes"], ["10"])
        self.assertEqual(snapshot["weapon_set_3_hashes"], ["10"])
        self.assertEqual(len(snapshot["ninja_passives"]), 5)
        quest = snapshot["ninja_passives"][-1]
        self.assertEqual(quest["mapping_status"], "quest_reward")
        self.assertEqual(quest["weapon_sets"], [1])
        self.assertNotIn(quest["id"], snapshot["passive_hashes"])

    def test_skill_and_support_ids_require_unique_current_matches(self):
        snapshot = ninja.parse_ninja_build(json.dumps(self.sample(), ensure_ascii=False))
        fireball, ambiguous, missing = snapshot["skills"]
        self.assertEqual(fireball["name"], "Fireball")
        self.assertEqual(fireball["mapping_status"], "mapped")
        self.assertEqual(fireball["catalog_slug"], "Fireball")
        self.assertEqual(fireball["level"], 20)
        self.assertEqual(fireball["quality"], 20)
        self.assertEqual([row["name"] for row in fireball["supports"]], ["Unleash", "Fire Penetration II"])
        self.assertTrue(all(row["mapping_status"] == "mapped" for row in fireball["supports"]))
        self.assertEqual(ambiguous["name"], "Metadata/Items/Gems/SkillGemSkeletalWarrior")
        self.assertEqual(ambiguous["mapping_status"], "ambiguous")
        self.assertEqual(missing["name"], "Metadata/Items/Gems/SkillGemDefinitelyMissing")
        self.assertEqual(missing["mapping_status"], "unmapped")
        warning_ids = {row["id"] for row in snapshot["import_warnings"] if row["code"].endswith("_skill")}
        self.assertEqual(warning_ids, {ambiguous["id"], missing["id"]})
        self.assertIn("UnknownPassive", {row["id"] for row in snapshot["import_warnings"] if row["code"].endswith("_passive")})
        self.assertEqual(snapshot["import_summary"]["skill_and_support_gems"], 5)
        self.assertEqual(snapshot["import_summary"]["mapped_skill_and_support_gems"], 3)

    def test_bom_and_newline_style_do_not_change_content_digest(self):
        text = json.dumps(self.sample(), ensure_ascii=False, indent=2)
        first = ninja.parse_ninja_build("\ufeff" + text + "\r\n")
        second = ninja.parse_ninja_build(text.replace("\n", "\r\n") + "\r\n")
        self.assertEqual(first["source_key"], second["source_key"])
        changed = dict(self.sample(), extra="different content")
        third = ninja.parse_ninja_build(json.dumps(changed, ensure_ascii=False))
        self.assertNotEqual(first["source_key"], third["source_key"])

    def test_verified_legacy_id_alias_still_requires_current_catalog_row(self):
        snapshot = ninja.parse_ninja_build(json.dumps({
            "skills": [{
                "id": "Metadata/Items/Gems/SkillGemRipwireBallista",
                "support_skills": [{"id": "Metadata/Items/Gems/SupportGemFireInfusion"}],
            }],
            "passives": [],
        }))
        self.assertEqual(snapshot["skills"][0]["name"], "Artillery Ballista")
        self.assertEqual(snapshot["skills"][0]["mapping_status"], "mapped")
        self.assertEqual(snapshot["skills"][0]["supports"][0]["name"], "Fire Attunement")
        self.assertEqual(snapshot["skills"][0]["supports"][0]["mapping_status"], "mapped")

        # The old public index called this Fire Penetration II, but the current
        # catalogue has no such row: the alias must not resurrect a missing gem.
        (self.root / "skills" / "poe2_skills.jsonl").write_text(
            "".join(json.dumps(row) + "\n" for row in SKILL_ROWS if row["slug"] != "Fire_Penetration_II"),
            encoding="utf-8",
        )
        ninja._skill_reference.cache_clear()
        support_snapshot = ninja.parse_ninja_build(json.dumps({
            "skills": [{"id": "Metadata/Items/Gems/SkillGemFireball", "support_skills": [
                {"id": "Metadata/Items/Gems/SupportGemFirePenetrationTwo"}
            ]}],
            "passives": [],
        }))
        self.assertEqual(support_snapshot["skills"][0]["supports"][0]["mapping_status"], "unmapped")

    def test_ambiguous_passive_crosswalk_is_not_guessed(self):
        raw = raw_tree_fixture()
        raw["nodes"]["11"] = {"id": "NinjaNodeA"}
        (self.root / "passive_tree" / "raw_tree_tw_1.0.json").write_text(json.dumps(raw), encoding="utf-8")
        ninja._passive_reference.cache_clear()
        snapshot = ninja.parse_ninja_build(json.dumps({
            "passives": [{"id": "NinjaNodeA"}], "skills": []
        }, ensure_ascii=False))
        record = snapshot["ninja_passives"][0]
        self.assertEqual(record["mapping_status"], "ambiguous")
        self.assertNotIn("node_id", record)
        self.assertEqual(snapshot["passive_hashes"], ["NinjaNodeA"])
        self.assertEqual(snapshot["import_warnings"][0]["code"], "ambiguous_passive")

    def test_missing_public_reference_degrades_without_losing_ids(self):
        with tempfile.TemporaryDirectory() as empty:
            with patch.object(ninja, "DATA_DIR", Path(empty)):
                ninja._skill_reference.cache_clear()
                ninja._passive_reference.cache_clear()
                snapshot = ninja.parse_ninja_build(json.dumps(self.sample(), ensure_ascii=False))
        self.assertEqual(snapshot["skills"][0]["name"], "Metadata/Items/Gems/SkillGemFireball")
        self.assertEqual(snapshot["skills"][0]["mapping_status"], "reference_unavailable")
        self.assertEqual(snapshot["ninja_passives"][0]["id"], "NinjaNodeA")
        self.assertIn("local_skill_reference_unavailable", {row["code"] for row in snapshot["import_warnings"]})
        self.assertIn("local_passive_reference_incomplete", {row["code"] for row in snapshot["import_warnings"]})

    def test_invalid_documents_raise_value_error(self):
        invalid = [
            "", "{", "null", "[]", "{}",
            '{"passives":null,"skills":[]}',
            '{"passives":["12345"]}',
            '{"passives":[{"id":""}]}',
            '{"passives":[{"id":"x","weapon_sets":[0]}]}',
            '{"passives":[{"id":"x","weapon_sets":[4]}]}',
            '{"passives":[{"id":"x","weapon_sets":[true]}]}',
            '{"skills":[{"id":"x","level":1.5}]}',
            '{"skills":[{"id":"x","quality":true}]}',
            '{"skills":[{"id":"x","support_skills":[false]}]}',
            '{"skills":[{"id":"x","support_skills":[{"id":"y","support_skills":[]}]}]}',
            '{"name":"a","n\\u0061me":"b","skills":[]}',
            '{"skills":[],"number":NaN}',
            '{"skills":[],"number":1e999}',
            '{"skills":[],"deep":' + "[" * 170 + "0" + "]" * 170 + "}",
        ]
        for raw in invalid:
            with self.subTest(raw=raw[:80]):
                with self.assertRaises(ValueError):
                    ninja.parse_ninja_build(raw)
        with self.assertRaises(ValueError):
            ninja.parse_ninja_build(None)  # type: ignore[arg-type]

    def test_current_public_data_normalizes_without_pob_or_network(self):
        # Integration uses only this checkout's bundled public data, never the
        # sample player .build file elsewhere in the workspace.
        with patch.object(ninja, "DATA_DIR", PUBLIC_DATA_DIR):
            ninja._skill_reference.cache_clear()
            ninja._passive_reference.cache_clear()
            snapshot = ninja.parse_ninja_build(json.dumps({
                "name": "Catalog integration",
                "ascendancy": "Infernalist",
                "passives": [{"id": "AscendancyWitch1Start__"}, {"id": "AscendancyWitch1Notable1", "weapon_sets": [2]}],
                "skills": [{
                    "id": "Metadata/Items/Gems/SkillGemFireball",
                    "level": 20,
                    "support_skills": [{"id": "Metadata/Items/Gems/SupportGemElementalPenetration", "level": 20}],
                }],
            }))
        self.assertEqual(snapshot["skills"][0]["name"], "Fireball")
        self.assertEqual(snapshot["skills"][0]["supports"][0]["name"], "Elemental Penetration")
        self.assertEqual(snapshot["ninja_passives"][0]["mapping_status"], "mapped")
        self.assertTrue(snapshot["local_reference"]["passive_tree_version"])

        graph = json.loads((PUBLIC_DATA_DIR / ninja._GRAPH_FILE).read_text(encoding="utf-8"))
        wanted = {"Fireball", "Elemental Penetration"}
        skill_rows = []
        with (PUBLIC_DATA_DIR / "en" / "skills" / "poe2_skills.jsonl").open(encoding="utf-8") as handle:
            for line in handle:
                row = json.loads(line)
                if row.get("english_name") in wanted:
                    skill_rows.append(row)
        db = SimpleNamespace(
            lang="en",
            skills=skill_rows,
            uniques=[],
            bases=[],
            ascendancies=[],
            passive_nodes=graph["nodes"],
            passive_class_options=graph.get("class_options", []),
            passive_ascendancy_starts=graph["ascendancy_starts"],
        )
        normalized = bd.normalize_with_db(snapshot, db)
        self.assertEqual(normalized["source"], "ninja_build")
        self.assertEqual(normalized["skills"][0]["db_name"], "Fireball")
        self.assertEqual(normalized["skills"][0]["supports"][0]["db_name"], "Elemental Penetration")
        notable_id = normalized["ninja_passives"][1]["node_id"]
        self.assertIn(notable_id, normalized["tree_build"]["ascendancy_passives"])
        self.assertIn(notable_id, normalized["tree_build"]["weapon_set_2"])
        self.assertEqual(normalized["passives_summary"]["weapon_set_2_count"], 1)

    def test_partial_import_does_not_turn_unknown_stats_into_zeros(self):
        db = SimpleNamespace(lang='en', skills=[], uniques=[], bases=[], ascendancies=[])
        raw = '{"name":"Partial build","passives":[],"skills":[]}'
        record = bd.import_build_for_diagnosis(raw, db, save=False)
        summary = bd._summarize_build_record(record)
        self.assertIn('stats', summary['unavailable_fields'])
        self.assertEqual(record['snapshot']['stats'], {})
        self.assertEqual(record['checks'], [])
        for lang in ('zh', 'en'):
            outputs = (bd.format_diagnosis_prompt(record['snapshot'], [], lang=lang),
                       bd.format_full_build_for_llm(record, db, lang=lang))
            for output in outputs:
                self.assertIn('unavailable' if lang == 'en' else '暂无角色面板', output)
                self.assertNotRegex(output, r'Life 0|生命\s+0|STR 0|力量\s+0')


if __name__ == "__main__":
    unittest.main()
