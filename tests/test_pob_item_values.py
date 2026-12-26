"""Offline tests for the server-side PoB2 numeric item-value adapter."""
from __future__ import annotations

import json
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import pob_item_values as values


# From tests/test_build_diagnosis.py's official-style PoB2 sample item.
THUNDERSTEP = """Rarity: UNIQUE
Thunderstep
Studded Boots
Item Level: 82
Implicits: 1
+20% Movement Speed
Grants Skill: Level 8 Thunderous Leap
"""

RARE = """Rarity: RARE
Doom Bangle
Gold Amulet
Item Level: 80
Quality: +18%
Sockets: B G
Implicits: 1
+25 to Strength
{enchant}Allocates Relentless
{range:0.5}(50-100) to maximum Life
Adds 10 to 20 Fire Damage
{rune}{desecrated}Bonded: +12% Chaos Resistance
Corrupted
Rune: Desert Rune
Unique ID : secret-uid-123
"""


def db():
    return SimpleNamespace(
        bases=[{"name_en": "Gold Amulet", "name": "黄金护符"}],
        uniques=[
            {"name_en": "Thunderstep", "name": "雷霆步"},
            {"name_en": "Doom Bangle", "name": "毁灭臂环"},
        ],
        mods=[
            {"text": "+25 力量"},
            {"text": "+50 最大生命"},
            {"text": "附加 10 到 20 火焰伤害"},
            {"text": "+12% 混沌抗性"},
        ],
    )


TRANSLATOR = {
    "mods": {
        "+#% movement speed": "+#% 移动速度",
        "+# to strength": "+# 力量",
        "# to maximum life": "+# 最大生命",
        "adds # to # fire damage": "附加 # 到 # 火焰伤害",
        "+#% chaos resistance": "+#% 混沌抗性",
    },
    "mods_zh_en": {},
    "anoints": {"Relentless": "无情"},
    "anoints_zh_en": {},
    "skills": {"Thunderous Leap": "雷霆跃击"},
    "skills_zh_en": {},
}


class TestPoBItemValues(unittest.TestCase):
    def setUp(self):
        self.translator = patch("pob_item_values.bd._get_en_zh_translator", return_value=TRANSLATOR)
        self.translator.start()
        self.addCleanup(self.translator.stop)

    def test_project_contract_and_no_raw_metadata_leak(self):
        result = values.project(RARE, db())
        self.assertEqual(set(result), {
            "name", "base", "rarity", "ilvl", "quality", "sockets_total",
            "socketed_runes", "corrupted", "mods",
        })
        self.assertEqual(result["name"], "毁灭臂环")
        self.assertEqual(result["base"], "黄金护符")
        self.assertEqual(result["rarity"], "Rare")
        self.assertEqual(result["ilvl"], 80)
        self.assertEqual(result["quality"], 18)
        self.assertEqual(result["sockets_total"], 2)
        self.assertEqual(result["socketed_runes"], ["Desert Rune"])
        self.assertTrue(result["corrupted"])
        self.assertEqual([m["field"] for m in result["mods"]], [
            "implicits", "enchants", "explicits", "explicits", "rune_mods",
        ])
        self.assertEqual([m["id"] for m in result["mods"]], list(range(5)))
        self.assertEqual(result["mods"][0]["text"], "+25 力量")
        self.assertEqual(result["mods"][0]["fields"], [
            {"value": 25, "min": 25, "max": 25, "step": 0},
        ])
        self.assertEqual(result["mods"][1]["fields"], [])
        self.assertEqual(result["mods"][2]["fields"], [
            {"value": 75, "min": 50, "max": 100, "step": 1},
        ])
        encoded = json.dumps(result, ensure_ascii=False)
        for forbidden in ("{range", "{rune", "{enchant", "secret-uid", "Unique ID", THUNDERSTEP):
            self.assertNotIn(forbidden, encoded)

    def test_fixed_value_direct_write_preserves_other_lines(self):
        edited = values.edit(RARE, None, [{"id": 0, "values": [40]}], db())
        self.assertIn("+40 to Strength\n", edited)
        self.assertNotIn("+25 to Strength", edited)
        for line in RARE.splitlines():
            if line != "+25 to Strength":
                self.assertIn(line, edited.splitlines())
        projected = values.project(edited, db())
        self.assertEqual(projected["mods"][0]["fields"][0]["value"], 40)
        self.assertEqual(projected["mods"][0]["fields"][0]["step"], 0)

    def test_three_argument_edit_contract(self):
        edited = values.edit(THUNDERSTEP, None, [{"id": 0, "values": [30]}])
        self.assertIn("+30% Movement Speed", edited)

    def test_decimal_range_and_negative_direct_values(self):
        raw = """Rarity: NORMAL
Gold Ring
Implicits: 0
{range:0.5}(1.5-2.5) to maximum Life
-10% reduced Movement Speed
(10-20) to maximum Life
"""
        projected = values.project(raw, db())
        self.assertEqual(projected["mods"][0]["fields"], [
            {"value": 2, "min": 1.5, "max": 2.5, "step": 0.1},
        ])
        self.assertEqual(projected["mods"][1]["fields"][0]["value"], -10)
        self.assertEqual(projected["mods"][2]["fields"], [])
        edited = values.edit(raw, None, [
            {"id": 0, "values": [2.2]},
            {"id": 1, "values": [-15]},
        ], db())
        self.assertIn("{range:0.7}(1.5-2.5)", edited)
        self.assertIn("-15% reduced Movement Speed", edited)
        with self.assertRaises(ValueError):
            values.edit(raw, None, [{"id": 1, "values": [5]}], db())

    def test_range_value_updates_only_its_ratio(self):
        edited = values.edit(RARE, None, [{"id": 2, "values": [80]}], db())
        self.assertIn("{range:0.6}(50-100) to maximum Life", edited)
        self.assertEqual(values.project(edited, db())["mods"][2]["fields"][0]["value"], 80)
        self.assertIn("Adds 10 to 20 Fire Damage", edited)
        self.assertIn("{rune}{desecrated}Bonded: +12% Chaos Resistance", edited)

    def test_multiple_fixed_values_are_indexed_independently(self):
        edited = values.edit(RARE, None, [{"id": 3, "values": [10, 30]}], db())
        self.assertIn("Adds 10 to 30 Fire Damage", edited)
        projected = values.project(edited, db())
        self.assertEqual([f["value"] for f in projected["mods"][3]["fields"]], [10, 30])

    def test_multiple_ranges_and_tags_map_in_order(self):
        raw = """Rarity: RARE
Test Ring
Gold Ring
Implicits: 0
{range:0.25,0.75}Adds (10-20) to (30-40) Fire Damage
"""
        projected = values.project(raw, db())
        self.assertEqual([f["value"] for f in projected["mods"][0]["fields"]], [12, 38])
        edited = values.edit(raw, None, [{"id": 0, "values": [15, 35]}], db())
        projected = values.project(edited, db())
        self.assertEqual([f["value"] for f in projected["mods"][0]["fields"]], [15, 35])
        self.assertIn("(10-20) to (30-40)", edited)

    def test_prose_and_skill_levels_are_read_only(self):
        raw = """Rarity: UNIQUE
Thunderstep
Studded Boots
Item Level: 82
Implicits: 1
+20% Movement Speed
Grants Skill: Level 8 Thunderous Leap
Deals 999 Damage every 5 Seconds
{range:0.5}(10-20) to maximum Life and also 30
"""
        projected = values.project(raw, db())
        self.assertEqual(projected["name"], "雷霆步")
        self.assertEqual(projected["base"], "Studded Boots")
        self.assertEqual(projected["mods"][0]["fields"][0]["value"], 20)
        for mod in projected["mods"][1:]:
            self.assertEqual(mod["fields"], [])
        with self.assertRaises(ValueError):
            values.edit(raw, None, [{"id": 1, "values": [10]}], db())

    def test_official_sample_single_numeric_mod_needs_no_catalog_entry(self):
        empty = dict(TRANSLATOR, mods={})
        with patch("pob_item_values.bd._get_en_zh_translator", return_value=empty):
            projected = values.project(THUNDERSTEP, None)
        self.assertEqual(projected["mods"][0]["fields"], [
            {"value": 20, "min": 20, "max": 20, "step": 0},
        ])
        self.assertEqual(projected["mods"][1]["fields"], [])

    def test_mismatched_range_tag_is_read_only(self):
        raw = """Rarity: NORMAL
Gold Ring
Implicits: 0
{range:0.5,0.75}(10-20) to maximum Life
"""
        self.assertEqual(values.project(raw, db())["mods"][0]["fields"], [])

    def test_quality_none_is_lossless_and_quality_is_inserted_or_replaced(self):
        self.assertEqual(values.edit(THUNDERSTEP, None, [], db()), THUNDERSTEP)
        crlf = THUNDERSTEP.replace("\n", "\r\n")
        self.assertEqual(values.edit(crlf, None, [], db()), crlf)
        inserted = values.edit(THUNDERSTEP, 20, [], db())
        self.assertIn("Item Level: 82\nQuality: +20%\n", inserted)
        replaced = values.edit(RARE, 0, [], db())
        self.assertIn("Quality: +0%", replaced)
        self.assertNotIn("Quality: +18%", replaced)

    def test_strict_validation_is_atomic(self):
        invalid_changes = [
            "not-a-list",
            [{"id": True, "values": [1]}],
            [{"id": -1, "values": [1]}],
            [{"id": 999, "values": [1]}],
            [{"id": 0, "values": []}],
            [{"id": 0, "values": [1, 2]}],
            [{"id": 1, "values": []}],
            [{"id": 0, "values": [True]}],
            [{"id": 0, "values": [float("nan")]}],
            [{"id": 0, "values": [float("inf")]}],
            [{"id": 0, "values": [-1]}],
            [{"id": 2, "values": [101]}],
            [{"id": 0, "values": [1], "extra": 1}],
            [{"id": 0, "values": [1]}, {"id": 0, "values": [2]}],
        ]
        for changes in invalid_changes:
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                values.edit(RARE, None, changes, db())
        for quality in (True, -1, 101, 1.5, "20"):
            with self.subTest(quality=quality), self.assertRaises(ValueError):
                values.edit(RARE, quality, [], db())

    def test_invalid_raw_is_rejected(self):
        for raw in (None, "", "Gold Ring", "Rarity: RARE\n", "Rarity: RARE\n" + "x" * 70000):
            with self.subTest(raw=repr(raw)[:30]), self.assertRaises(ValueError):
                values.project(raw, db())


if __name__ == "__main__":
    unittest.main()
