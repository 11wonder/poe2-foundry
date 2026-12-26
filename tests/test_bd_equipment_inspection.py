"""Offline contract tests for read-only equipment details (no user files/network)."""
import base64
import copy
import unittest
import zlib
from unittest.mock import patch

import build_affixes
from build_affixes import decorate, details
from equipment_panel import panel, pob_stats, wegame_stats
from granted_skill import resolve

STAFF = """<PathOfBuilding2><Build level="94" className="Witch"/><Items activeItemSet="1"><Item id="1">
Rarity: RARE
Golem Call
Reaping Staff
Item Level: 79
LevelReq: 62
StrengthReq: 68
Rune: Perfect Iron Rune
Rune: Hedgewitch Assandra's Rune of Wisdom
Implicits: 3
Grants Skill: Level 18 Reap
{rune}60% increased Spell Damage
{rune}+1 to Level of all Spell Skills
{desecrated}Gain 54% of Damage as Extra Fire Damage
+26 to Intelligence
75% more Spell Damage
+4 to Level of all Spell Skills
85% increased Mana Regeneration Rate
Gain 16% of Elemental Damage as Extra Cold Damage
47% increased Cast Speed
</Item><Item id="2">
Rarity: RARE
Kraken Horn
Ancestral Tiara
Energy Shield: 497
Item Level: 82
LevelReq: 80
IntelligenceReq: 115
Quality: 20
Implicits: 0
32% increased Energy Shield
+25 to maximum Mana
+71 to maximum Energy Shield
{desecrated}98% increased Energy Shield
+32 to Intelligence
+36% to Fire Resistance
15% increased Rarity of Items found
</Item><ItemSet id="1"><Slot name="Weapon 1" itemId="1"/><Slot name="Helmet" itemId="2"/></ItemSet></Items></PathOfBuilding2>"""
STAFF_CODE = base64.urlsafe_b64encode(zlib.compress(STAFF.encode())).decode()


class StatParserTests(unittest.TestCase):
    def test_pob_properties_stop_before_implicits_and_support_both_requirement_orders(self):
        lines = ["StrengthReq: 68", "Energy Shield: 497 (augmented)", "Quality: 20",
                 "Requires: Level 62, 68 Str", "Implicits: 1", "Energy Shield: 999"]
        self.assertEqual(pob_stats(lines), {"Str": 68, "Energy Shield": "497", "Quality": 20, "Level": 62})
        self.assertEqual(pob_stats(["需求：62 等级, 115 智慧"]), {"Level": 62, "Int": 115})

    def test_standard_pob_requirement_keys_and_exact_values_override_base(self):
        # Standard PoB exports use separate *Req lines, not a combined Requires line.
        self.assertEqual(pob_stats(["StrengthReq: 68", "DexterityReq: 42", "IntelligenceReq: 115"]),
                         {"Str": 68, "Dex": 42, "Int": 115})
        item = {"slot": "Weapon", "base_type": "Reaping Staff", "rarity": "Rare",
                "panel_values": pob_stats(["LevelReq: 62", "StrengthReq: 68", "IntelligenceReq: 115"])}
        bases = {(False, "reaping staff"): {"Level": 1, "Str": 1, "Dex": 1, "Int": 1}}
        with patch("equipment_panel._bases", return_value=bases):
            self.assertEqual(panel(item, english=True)["requirements"], [
                {"label": "Level", "value": 62, "origin": "item"},
                {"label": "Str", "value": 68, "origin": "item"},
                {"label": "Dex", "value": 1, "origin": "base"},
                {"label": "Int", "value": 115, "origin": "item"},
            ])

    def test_wegame_exact_values_and_malformed_rows(self):
        raw = {"properties": [{"name": "品质", "values": [["+20%", 1]]},
                              {"name": "能量护盾", "values": [["497", 1]]}],
               "requirements": [{"name": "Level", "values": [["80", 1]]}], "ignored": None}
        self.assertEqual(wegame_stats(raw), {"Quality": 20, "Energy Shield": "497", "Level": 80})
        raw["properties"].extend([None, {"name": "品质", "values": []}, {"name": "品质", "values": [None]}])
        self.assertEqual(wegame_stats(raw)["Energy Shield"], "497")

    def test_imported_totals_win_and_simple_armour_estimate_is_labelled(self):
        item = {"slot": "Helm", "base_type": "Ancestral Tiara", "rarity": "Rare", "ilvl": 82,
                "panel_values": {"Quality": 20}, "explicits": ["32% increased Energy Shield", "+71 to maximum Energy Shield"]}
        stats = panel(item)["stats"]
        shield = next(row for row in stats if row["label"] == "能量护盾")
        self.assertEqual(shield, {"label": "能量护盾", "value": 285, "origin": "estimate"})
        item["panel_values"]["Energy Shield"] = "497"
        shield = next(row for row in panel(item)["stats"] if row["label"] == "能量护盾")
        self.assertEqual(shield, {"label": "能量护盾", "value": "497", "origin": "item"})

    def test_unknown_or_conditional_modifier_never_gets_false_estimate(self):
        item = {"slot": "Helm", "base_type": "Ancestral Tiara", "rarity": "Rare", "panel_values": {"Quality": 20},
                "explicits": ["32% increased Energy Shield", "+71 to maximum Energy Shield",
                              "10% increased Energy Shield if you have used a Life Flask recently"]}
        shield = next(row for row in panel(item)["stats"] if row["label"] == "能量护盾")
        self.assertEqual(shield["origin"], "base")


class DecorateContractTests(unittest.TestCase):
    def test_old_pob_card_rehydrates_all_item_collections_and_preserves_fields(self):
        from build_diagnosis import parse_pob_code
        snapshot = parse_pob_code(STAFF_CODE)
        # Simulate the parser's imported property projection independently of the
        # main-file integration; decorate only consumes the old snapshot contract.
        imported = copy.deepcopy(snapshot)
        imported["items"][0]["panel_values"] = {"Level": 62, "Str": 68}
        imported["items"][1]["panel_values"] = {"Level": 80, "Int": 115, "Quality": 20, "Energy Shield": "497"}
        for key in ("items", "squire_items", "jewels"):
            for item in snapshot[key]:
                item.pop("panel_values", None)
        snapshot["squire_items"].append({"slot": "Helm", "name": "Squire Helm", "base_type": "Ancestral Tiara",
                                         "ilvl": 80, "rarity": "Rare", "explicits": ["+10 to Intelligence"], "kept": 7})
        snapshot["jewels"].append({"socket": "Jewel 1", "name": "Ruby", "base_type": "Ruby", "rarity": "Rare",
                                   "mods": ["+10 to Intelligence"], "kept": "jewel"})
        before = copy.deepcopy(snapshot)
        with patch("build_diagnosis.parse_pob_code", return_value=imported):
            record = decorate({"source_pob_code": STAFF_CODE, "snapshot": snapshot, "kept": "record"}, "zh")
        weapon, helm = record["snapshot"]["items"]
        self.assertEqual(record["kept"], "record")
        self.assertEqual([row["value"] for row in weapon["panel"]["requirements"]], [62, 68])
        self.assertEqual(weapon["skill_details"][0]["level"], 18)
        self.assertEqual([row["value"] for row in helm["panel"]["requirements"]], [80, 115])
        self.assertEqual(helm["panel_values"]["Energy Shield"], "497")
        self.assertEqual(record["snapshot"]["squire_items"][0]["kept"], 7)
        self.assertEqual(record["snapshot"]["jewels"][0]["kept"], "jewel")
        for key in ("items", "squire_items", "jewels"):
            for old, new in zip(before[key], snapshot[key]):
                for field, value in old.items():
                    self.assertEqual(new[field], value)
                self.assertTrue({"panel", "skill_details", "affix_details"} <= new.keys())
                if key == "items":
                    self.assertIn("panel_values", new)

    def test_snapshot_shapes_and_missing_panel_values_are_safe(self):
        record = {"snapshot": {"items": [{"slot": "Weapon", "base_type": "Reaping Staff", "rarity": "Rare"}],
                               "squire_items": [{"slot": "Helm", "base_type": "Ancestral Tiara", "rarity": "Rare"}],
                               "jewels": [{"socket": "Jewel 1", "name": "Ruby", "base_type": "Ruby",
                                           "mods": ["+10 to Intelligence"]}]}}
        self.assertIs(decorate(record, "en"), record)
        for key in ("items", "squire_items", "jewels"):
            item = record["snapshot"][key][0]
            self.assertIn("panel", item)
            self.assertEqual(item["skill_details"], [])
            self.assertIsInstance(item["affix_details"], dict)
        self.assertNotIn("panel_values", record["snapshot"]["items"][0])

    def test_malformed_snapshot_does_not_abort_api_projection(self):
        record = {"snapshot": {"items": [None, "bad", {"slot": "Weapon", "base_type": "Reaping Staff",
                                                       "rarity": "Rare", "granted_skills": [None]}],
                               "squire_items": None, "jewels": []}}
        decorate(record, "en")
        self.assertEqual(record["snapshot"]["items"][2]["skill_details"], [None])
        malformed = {"snapshot": []}
        self.assertIs(decorate(malformed, "zh")["snapshot"], malformed["snapshot"])


class AffixAndSkillTests(unittest.TestCase):
    def test_exact_tiers_rolls_and_alloy_group_are_inferred_in_both_languages(self):
        from build_diagnosis import parse_pob_code
        item = parse_pob_code(STAFF_CODE)["items"][0]
        for lang in ("zh", "en"):
            with self.subTest(lang=lang):
                data = details(item, lang == "en")
                rows = data["explicits"]
                self.assertEqual([row and row["tier"] for row in rows], ["T3", "T3", "T1", "T2", "C", "C"])
                self.assertEqual([roll["pct"] for row in rows for roll in row["rolls"]], [50, 89, 71, 100, 100])
                self.assertEqual(rows[4]["group"], rows[5]["group"])
                self.assertEqual(rows[4]["sources"][0]["en"], "Transcendent Alloy")
                self.assertEqual(rows[0]["sources"][0]["en"], "Greater Essence of the Infinite")
                self.assertFalse(rows[0]["sources"][0]["confirmed"])
                self.assertTrue(rows[0]["sources"][0]["candidate"])
                self.assertTrue(rows[0]["inferred"])
                self.assertEqual(data["desecrated"][0]["tier"], "T2")
                self.assertEqual([row["tier"] for row in data["rune_mods"]], ["R", "R"])
                for row in data["rune_mods"]:
                    self.assertTrue(row["sources"][0]["confirmed"])
                for row in [*rows, *data["rune_mods"]]:
                    for source in row["sources"]:
                        self.assertTrue(source["name"] and source["effects"])

    def test_crafting_source_is_candidate_not_claimed_history(self):
        from build_diagnosis import parse_pob_code
        item = parse_pob_code(STAFF_CODE)["items"][0]
        data = details(item)
        essence = data["explicits"][0]["sources"][0]
        self.assertEqual(essence["type"], "essence")
        self.assertFalse(essence["confirmed"])
        self.assertTrue(essence["candidate"])
        self.assertNotIn("history", essence)
        self.assertNotIn("crafted", item)

    def test_unique_affixes_and_legacy_jewel_mods_are_not_falsely_identified(self):
        unique = {"slot": "Weapon", "base_type": "Reaping Staff", "name": "Winters Bite", "rarity": "Unique",
                  "explicits": ["75% more Spell Damage"]}
        self.assertNotIn("explicits", details(unique))
        jewel = {"base_type": "Ruby", "name": "Ruby", "rarity": "Rare", "mods": ["+10 to Intelligence"]}
        self.assertEqual(details(jewel), {})
        self.assertEqual(jewel["mods"], ["+10 to Intelligence"])

    def test_granted_skill_exact_level_both_languages_and_unknowns(self):
        for line in ("获得技能：等级 18 赤炼收割", "获得技能: 等级18 赤炼收割", "等级 18 收割"):
            result = resolve(line, "zh")
            self.assertEqual(result["name"], "赤炼收割")
            self.assertEqual(result["hover"]["lv_row"], ["18", "78", "137", "308, 462", "150"])
        result = resolve("Grants Skill: Level 18 Reap", "en")
        self.assertEqual(result["name"], "Reap")
        self.assertEqual(result["icon"], "/skill-icons/Reap.webp")
        self.assertEqual(result["hover"]["lv_row"][3:], ["308, 462", "150"])
        for line in ("获得技能：等级 99 赤炼收割", "获得技能：赤炼收割", "", None):
            self.assertIsNone(resolve(line, "zh"))


if __name__ == "__main__":
    unittest.main()
