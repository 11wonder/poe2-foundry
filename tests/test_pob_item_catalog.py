"""Standard-library tests for the native editor's read-only item catalog."""
from __future__ import annotations

import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import pob_item_catalog as catalog  # noqa: E402


def base(slug="Test_Ring", name="测试戒指", english="Test Ring", **changes):
    row = {
        "slug": slug, "name": name, "name_en": english,
        "category": "戒指", "category_slug": "Rings", "group": "戒指",
        "image_file": "output/bases/images/test.webp",
        "requirements": "需求： 等级 10", "req_level": 10,
        "req_str": None, "req_dex": None, "req_int": None,
        "properties": ["抗性: 5"], "implicits": ["固有：+(5—8) 敏捷"],
        "explicits": [],
    }
    row.update(changes)
    return row


def unique(slug="Test_Unique", **changes):
    row = {
        "slug": slug, "name": "测试暗金", "base_type": "测试戒指",
        "item_class": "戒指", "image_file": "images/unique.webp",
        "requirements": "需求： 等级 20", "implicit_mods": ["暗金固有"],
        "explicit_mods": ["+(10—20) 力量", "local secret hidden"],
    }
    row.update(changes)
    return row


def mod(level=1, side="后缀", text="+(5—8) 敏捷", family="Dexterity", **changes):
    row = {
        "category": "戒指", "category_slug": "Rings", "source": "基础",
        "source_key": "normal", "affix_type": side, "level": level,
        "text": text, "mod_family": [family], "weight": 1000,
    }
    row.update(changes)
    return row


class CatalogTests(unittest.TestCase):
    def setUp(self):
        catalog._catalog.cache_clear()
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.out = Path(self.temp.name)
        for directory in ("bases/images", "uniques/images", "en/bases", "en/uniques"):
            (self.out / directory).mkdir(parents=True, exist_ok=True)
        (self.out / "bases/images/test.webp").write_bytes(b"image")
        (self.out / "uniques/images/unique.webp").write_bytes(b"image")
        patcher = mock.patch.object(catalog, "_OUTPUT_DIR", self.out)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.addCleanup(catalog._catalog.cache_clear)

    def write(self, relative, rows):
        path = self.out / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("".join(json.dumps(row, ensure_ascii=False) + "\n" for row in rows),
                        encoding="utf-8")

    def fixtures(self, missing_english=False, english_unique=True):
        zh = base()
        en = dict(zh, name="Test Ring", group="Ring", category="Ring",
                  properties=["5% Resistance"], implicits=["+(5—8) to Dexterity"])
        uz = unique()
        ue = dict(uz, name="Test Unique", base_type="Test Ring",
                  requirements="Requires: Level 20",
                  implicit_mods=["Unique implicit"], explicit_mods=["+(10—20) Strength"])
        mz = mod()
        me = dict(mz, source="Base", affix_type="Suffix", text="+(5—8) to Dexterity")
        self.write("bases/poe2_bases.jsonl", [zh])
        self.write("en/bases/poe2_bases.jsonl", [] if missing_english else [en])
        self.write("uniques/poe2_uniques.jsonl", [uz])
        self.write("en/uniques/poe2_uniques.jsonl", [ue] if english_unique else [])
        self.write("poe2_mods.jsonl", [mz, mod(source="精华")])
        self.write("en/poe2_mods.jsonl", [me] if not missing_english else [])

    def test_bilingual_search_projection_and_pagination(self):
        self.fixtures()
        zh = catalog.search("Ring 1", "固有")
        self.assertEqual(zh["more"], False)
        self.assertEqual([row["id"] for row in zh["items"]], ["Test_Unique", "Test_Ring"])
        self.assertEqual(zh["items"][0]["rarity"], "unique")
        self.assertEqual(zh["items"][0]["base"], "测试戒指")
        self.assertNotIn("secret", "\n".join(zh["items"][0]["description"]))
        en = catalog.search("Ring 3", "test", lang="en")
        self.assertEqual([row["id"] for row in en["items"]], ["Test_Unique", "Test_Ring"])
        self.assertEqual(en["items"][0]["name"], "Test Unique")
        self.assertEqual(en["items"][0]["requirements"], "Requires: Level 20")
        self.assertEqual(en["items"][1]["icon"], "/base-images/test.webp")
        self.assertEqual(set(en), {"items", "more"})
        self.assertEqual(set(en["items"][0]), {
            "id", "name", "base", "rarity", "icon", "description", "requirements"})
        for row in en["items"]:
            self.assertFalse(any(key in row for key in ("en", "slug", "url", "modCategory")))

    def test_missing_english_omits_rows_instead_of_inventing_text(self):
        self.fixtures(missing_english=True)
        self.assertEqual([row["id"] for row in catalog.search("Ring", "test", lang="en")["items"]],
                         ["Test_Unique"])
        self.assertEqual(catalog.search("Ring", "test", rarity="base", lang="zh")["items"][0]["id"],
                         "Test_Ring")
        self.assertEqual(catalog.modifiers("Ring", "Test_Ring", lang="en")["items"], [])

    def test_modifier_filter_side_level_and_no_unique_mods(self):
        self.fixtures()
        result = catalog.modifiers("Ring 2", {"id": "Test_Ring"}, "Dexterity", lang="en")
        self.assertEqual(result, {"items": [{
            "id": result["items"][0]["id"], "text": "+(5—8) to Dexterity",
            "side": "suffix", "level": 1,
        }], "more": False})
        self.assertTrue(result["items"][0]["id"].startswith("m_"))
        self.assertEqual(catalog.modifiers("Ring", "Test_Unique")["items"], [])
        with self.assertRaises(ValueError):
            catalog.modifiers("Amulet", "Test_Ring")

    def test_slot_normalization_and_weapon_groups(self):
        self.fixtures()
        for slot in ("Ring", "Ring 1", "Ring 2", "Ring3"):
            self.assertEqual({row["id"] for row in catalog.search(slot, "")["items"]},
                             {"Test_Ring", "Test_Unique"})
        self.assertEqual(catalog.search("Ring", "")["items"], catalog.search("Ring 2", "")["items"])
        for slot in ("", None, "Ring;drop"):
            with self.assertRaises(ValueError) as error:
                catalog.search(slot, "")
            self.assertNotIn("drop", str(error.exception))

    def test_weapon_swap_slots_use_group_not_category(self):
        self.fixtures()
        weapons = [
            base("One_Hand", "测试单手剑", "Test One Hand", category="单手剑",
                 group="单手武器", category_slug="One_Hand_Swords"),
            base("Two_Hand", "测试双手剑", "Test Two Hand", category="双手剑",
                 group="双手武器", category_slug="Two_Hand_Swords"),
            base("Shield", "测试盾牌", "Test Shield", category="盾牌",
                 group="副手", category_slug="Shields"),
        ]
        self.write("bases/poe2_bases.jsonl", weapons)
        self.write("en/bases/poe2_bases.jsonl", [
            dict(row, name=row["name_en"], category=row["category_slug"], group=row["group"])
            for row in weapons
        ])
        catalog._catalog.cache_clear()
        self.assertEqual({row["id"] for row in catalog.search("Weapon 1 Swap", "")["items"]},
                         {"One_Hand", "Two_Hand"})
        self.assertEqual({row["id"] for row in catalog.search("Weapon 2 Swap", "")["items"]},
                         {"One_Hand", "Shield"})
        with self.assertRaises(ValueError):
            catalog.make_item("Weapon 1", "Shield", 82, 50)

    def test_make_item_rolls_native_ranges_and_omits_hidden_lines(self):
        self.fixtures()
        mod_id = catalog.modifiers("Ring", "Test_Ring")["items"][0]["id"]
        text = catalog.make_item("Ring 1", "Test_Ring", 82, 25, [mod_id])
        self.assertEqual(text.splitlines(), [
            "Rarity: RARE", "Foundry Draft", "Test Ring", "Item Level: 82",
            "Implicits: 1", "+6 to Dexterity", "+6 to Dexterity",
        ])
        unique_text = catalog.make_item("Ring", "Test_Unique", 40, 0, [])
        self.assertIn("Rarity: UNIQUE\nTest Unique\nTest Ring", unique_text)
        self.assertNotIn("local", unique_text)
        normal = catalog.make_item("Ring", "Test_Ring", 10, 100)
        self.assertIn("Rarity: NORMAL", normal)
        self.assertNotIn("Foundry Draft", normal)

    def test_make_item_validates_all_affix_constraints_and_inputs(self):
        self.fixtures()
        item = "Test_Ring"
        mod_id = catalog.modifiers("Ring", item)["items"][0]["id"]
        bad_calls = [
            ("Ring", item, 0, 50, []), ("Ring", item, 101, 50, []),
            ("Ring", item, True, 50, []), ("Ring", item, 82.0, 50, []),
            ("Ring", item, 82, -1, []), ("Ring", item, 82, 101, []),
            ("Ring", item, 82, True, []),
            ("Ring", item, 82, 50, [1]), ("Ring", item, 82, 50, ["missing"]),
            ("Ring", "Test_Unique", 82, 50, [mod_id]),
            ("Amulet", item, 82, 50, []),
        ]
        for args in bad_calls:
            with self.subTest(args=args), self.assertRaises(ValueError) as error:
                catalog.make_item(*args)
            self.assertNotIn("Test_Ring", str(error.exception))
            self.assertNotIn("Traceback", str(error.exception))
        self.assertEqual(catalog.make_item("Ring", item, 82, 50, None).splitlines()[0],
                         "Rarity: NORMAL")
        with self.assertRaises(ValueError):
            catalog.make_item("Ring", item, 0, 50, [mod_id])

    def test_family_exclusion_and_three_affixes_per_side(self):
        self.fixtures()
        second = mod(level=2, text="+(6—9) 敏捷")
        other = mod(level=1, side="前缀", text="+(1—2) 力量", family="Strength")
        self.write("poe2_mods.jsonl", [mod(), second, other])
        self.write("en/poe2_mods.jsonl", [
            dict(mod(), source="Base", affix_type="Suffix", text="+(5—8) to Dexterity"),
            dict(second, source="Base", affix_type="Suffix", text="+(6—9) to Dexterity"),
            dict(other, source="Base", affix_type="Prefix", text="+(1—2) Strength"),
        ])
        catalog._catalog.cache_clear()
        ids = [row["id"] for row in catalog.modifiers("Ring", "Test_Ring")["items"]]
        suffixes = [row["id"] for row in catalog.modifiers("Ring", "Test_Ring")["items"]
                    if row["side"] == "suffix"]
        with self.assertRaisesRegex(ValueError, "同族"):
            catalog.make_item("Ring", "Test_Ring", 82, 50, suffixes[:2])
        # Four prefixes cannot be produced by three families in this fixture, so
        # validate the side limit directly using distinct same-side fixtures.
        prefixes = [mod(level=i, side="前缀", text=f"+{i} 力量", family=f"Family{i}")
                    for i in range(1, 5)]
        self.write("poe2_mods.jsonl", prefixes)
        self.write("en/poe2_mods.jsonl", [dict(row, source="Base", affix_type="Prefix",
                                               text=f"+{i} Strength")
                                           for i, row in enumerate(prefixes, 1)])
        catalog._catalog.cache_clear()
        ids = [row["id"] for row in catalog.modifiers("Ring", "Test_Ring")["items"]]
        with self.assertRaisesRegex(ValueError, "三条"):
            catalog.make_item("Ring", "Test_Ring", 82, 50, ids[:4])
        with self.assertRaisesRegex(ValueError, "等级"):
            catalog.make_item("Ring", "Test_Ring", 1, 50, [ids[1]])

    def test_invalid_api_arguments_are_safe(self):
        self.fixtures()
        for args in [("Ring", None), ("Ring", 3), ("Ring", "", "magic"),
                     ("Ring", "", "all", -1), ("Ring", "", "all", True),
                     ("Ring", "", "all", 0, "fr")]:
            with self.subTest(args=args), self.assertRaises(ValueError):
                catalog.search(*args)
        self.assertEqual(catalog.search("Ring", "", offset=999)["items"], [])
        self.assertFalse(catalog.search("Ring", "", offset=999)["more"])
        self.assertEqual(catalog.search("Coin", "", lang="en"), {"items": [], "more": False})


class TrackedDataTests(unittest.TestCase):
    def test_real_catalog_has_no_source_metadata_or_network_routes(self):
        result = catalog.search("Body Armour", "", rarity="base", lang="en")
        self.assertTrue(result["items"])
        self.assertTrue(result["more"])
        for item in result["items"]:
            self.assertIn(item["rarity"], ("base", "unique"))
            self.assertFalse(item["icon"].startswith("http"))
            for line in item["description"]:
                self.assertNotRegex(line, r"(?i)^(?:https?://|source:|unique id:|local .*hidden)")
        chosen = next(item for item in result["items"] if item["rarity"] == "base")
        mods = catalog.modifiers("Body Armour", chosen["id"], lang="en")
        self.assertTrue(mods["items"])
        generated = catalog.make_item("Body Armour", chosen["id"], 82, 50,
                                      [mods["items"][0]["id"]])
        self.assertIn("Item Level: 82", generated)
        self.assertNotIn("descriptionEn", generated)


if __name__ == "__main__":
    unittest.main()
