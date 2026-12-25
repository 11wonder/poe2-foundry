"""Independent, standard-library-only tests for the offline gear catalog."""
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

import build_catalog  # noqa: E402


def base(slug="Test_Base", name="测试底材", english="Test Base", **overrides):
    row = {
        "slug": slug, "name": name, "name_en": english,
        "category": "护甲", "category_slug": "Body_Armours",
        "group": "护甲", "image_file": "output/bases/images/test.webp",
        "requirements": "需求： 等级 10", "req_level": 10,
        "req_str": None, "req_dex": None, "req_int": None,
        "properties": ["护甲: 20"], "implicits": [], "explicits": [],
    }
    row.update(overrides)
    return row


def unique(slug="Test_Unique", **overrides):
    row = {
        "slug": slug, "name": "测试暗金", "english_name": "Test Unique",
        "base_type": "测试底材", "item_class": "护甲",
        "image_file": "images/test.webp", "requirements": "需求： 等级 10",
        "properties": [], "implicit_mods": ["暗金固有"],
        "explicit_mods": ["暗金词缀"], "cultivated_mods": [],
    }
    row.update(overrides)
    return row


def mod(category="护(dex_int)", slug="Body_Armours_dex_int", **overrides):
    row = {
        "category": category, "category_slug": slug, "source": "基础",
        "source_key": "normal", "affix_type": "前缀", "name": "测试之",
        "level": 1, "text": "+(5—8) 敏捷", "mod_family": ["Dexterity"],
        "weight": 1000,
    }
    row.update(overrides)
    return row


class FixtureTests(unittest.TestCase):
    def setUp(self):
        build_catalog.gear_catalog.cache_clear()
        build_catalog.item_index.cache_clear()
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.out = Path(self.temp.name)
        (self.out / "bases" / "images").mkdir(parents=True)
        (self.out / "uniques" / "images").mkdir(parents=True)
        (self.out / "en" / "bases").mkdir(parents=True)
        (self.out / "en" / "uniques").mkdir(parents=True)
        (self.out / "bases" / "images" / "test.webp").write_bytes(b"test")
        (self.out / "uniques" / "images" / "test.webp").write_bytes(b"test")
        patcher = mock.patch.object(build_catalog, "OUTPUT_DIR", self.out)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.addCleanup(build_catalog.gear_catalog.cache_clear)
        self.addCleanup(build_catalog.item_index.cache_clear)

    def write(self, relative, rows):
        path = self.out / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("".join(json.dumps(row, ensure_ascii=False) + "\n"
                                for row in rows), encoding="utf-8")

    def test_types_bilingual_matching_and_mod_category(self):
        zh = base(req_int=8, req_dex=12, implicits=["中文固有"])
        en = dict(zh, name="Test Base", group="Body Armours", category="Body Armours",
                  properties=["Armour: 20"], implicits=["English implicit"])
        uz = unique()
        ue = dict(uz, name="Test Unique", base_type="Test Base",
                  implicit_mods=["English implicit"], explicit_mods=["English explicit"])
        mz = mod(category="护甲(dex_int)")
        me = dict(mz, source="Base", affix_type="Prefix", text="+(5—8) to Dexterity")
        self.write("bases/poe2_bases.jsonl", [zh])
        self.write("en/bases/poe2_bases.jsonl", [en])
        self.write("uniques/poe2_uniques.jsonl", [uz])
        self.write("en/uniques/poe2_uniques.jsonl", [ue])
        self.write("poe2_mods.jsonl", [mz, mod(category="戒指", slug="Rings", source="精华")])
        self.write("en/poe2_mods.jsonl", [me])

        catalog = build_catalog.gear_catalog()
        self.assertEqual(len(catalog["items"]), 2)
        base_item, unique_item = catalog["items"]
        self.assertEqual(tuple(base_item), build_catalog._ITEM_FIELDS)
        self.assertEqual(base_item["modCategory"], "护甲(dex_int)")
        self.assertEqual(base_item["implicitEn"], ["English implicit"])
        self.assertEqual(base_item["icon"], "/base-images/test.webp")
        self.assertIs(base_item["unique"], False)
        self.assertEqual(unique_item["base"], "测试底材")
        self.assertEqual(unique_item["baseEn"], "Test Base")
        self.assertEqual(unique_item["category"], "护甲")
        self.assertEqual(unique_item["properties"], ["护甲: 20"])
        self.assertEqual(unique_item["modCategory"], "护甲(dex_int)")
        self.assertEqual(unique_item["icon"], "/unique-images/test.webp")
        self.assertIs(unique_item["unique"], True)
        self.assertEqual(catalog["mods"], [{
            "category": "护甲(dex_int)", "side": "前缀", "text": "+(5—8) 敏捷",
            "en": "+(5—8) to Dexterity", "level": 1, "family": "Dexterity",
            "families": ["Dexterity"],
        }])
        self.assertEqual(catalog["skills"], {})
        self.assertEqual((base_item["reqLevel"], base_item["reqStr"],
                          base_item["reqDex"], base_item["reqInt"]), (10, None, 12, 8))
        self.assertEqual((unique_item["reqLevel"], unique_item["reqStr"],
                          unique_item["reqDex"], unique_item["reqInt"]),
                         (10, None, None, None))

    def test_unique_own_requirements_and_mod_families(self):
        zh = base(req_level=70, req_str=99, requirements="需求： 等级 70, 99 力量")
        uz = unique(requirements="需求： 等级 42, 17 敏捷, 23 智慧")
        mz = mod(mod_family=["Dexterity", "Attributes"])
        self.write("bases/poe2_bases.jsonl", [zh])
        self.write("en/bases/poe2_bases.jsonl", [dict(zh, name="Test Base")])
        self.write("uniques/poe2_uniques.jsonl", [uz])
        self.write("en/uniques/poe2_uniques.jsonl", [dict(uz, name="Test Unique",
                                                        base_type="Test Base")])
        self.write("poe2_mods.jsonl", [mz])
        self.write("en/poe2_mods.jsonl", [])
        catalog = build_catalog.gear_catalog()
        base_item, unique_item = catalog["items"]
        self.assertEqual([base_item[key] for key in
                          ("reqLevel", "reqStr", "reqDex", "reqInt")], [70, 99, None, None])
        self.assertEqual([unique_item[key] for key in
                          ("reqLevel", "reqStr", "reqDex", "reqInt")], [42, None, 17, 23])
        self.assertEqual(catalog["mods"][0]["families"], ["Dexterity", "Attributes"])
        self.assertEqual(catalog["mods"][0]["family"], "Dexterity Attributes")

    def test_missing_and_invalid_requirements_remain_null(self):
        row = base(requirements="", req_level=True, req_str="12", req_dex=None, req_int=-5)
        uz = unique(requirements="")
        self.write("bases/poe2_bases.jsonl", [row])
        self.write("en/bases/poe2_bases.jsonl", [dict(row, name="Test Base")])
        self.write("uniques/poe2_uniques.jsonl", [uz])
        self.write("en/uniques/poe2_uniques.jsonl", [dict(uz, name="Test Unique",
                                                        base_type="Test Base")])
        self.write("poe2_mods.jsonl", [])
        self.write("en/poe2_mods.jsonl", [])
        for item in build_catalog.gear_catalog()["items"]:
            self.assertEqual([item[key] for key in
                             ("reqLevel", "reqStr", "reqDex", "reqInt")],
                             [None, None, None, None])

    def test_skills_use_explicit_support_links_not_recommendations(self):
        self.write("bases/poe2_bases.jsonl", [])
        self.write("en/bases/poe2_bases.jsonl", [])
        self.write("uniques/poe2_uniques.jsonl", [])
        self.write("en/uniques/poe2_uniques.jsonl", [])
        self.write("poe2_mods.jsonl", [])
        self.write("en/poe2_mods.jsonl", [])
        active = {"slug": "Active", "category": "技能宝石",
                  "requirements": "需求： 等级 1", "tags": "近战, 攻击, AoE",
                  "supported_by": ["Support", "Support"],
                  "supported_gems": [],
                  "recommended_supports": [{"tier": "1", "gems": [
                      {"slug": "Recommended_Only", "name": "推荐"}]}]}
        support = {"slug": "Support", "category": "辅助宝石",
                   "requirements": "辅助宝石需求： +5 力量", "tags": "攻击, 近战",
                   "supported_by": [], "supported_gems": ["Active"]}
        empty = {"slug": "Empty", "category": "精神/增益宝石"}
        self.write("skills/poe2_skills.jsonl", [active, support, empty])
        skills = build_catalog.gear_catalog()["skills"]
        self.assertEqual(skills, {
            "Active": {"support": False, "supportedBy": ["Support", "Support"],
                       "supports": [], "requirements": "需求： 等级 1",
                       "tags": ["近战", "攻击", "AoE"]},
            "Support": {"support": True, "supportedBy": [], "supports": ["Active"],
                        "requirements": "辅助宝石需求： +5 力量",
                        "tags": ["攻击", "近战"]},
            "Empty": {"support": False, "supportedBy": [], "supports": [],
                      "requirements": "", "tags": []},
        })

    def test_duplicate_base_slug_never_borrows_other_class_english(self):
        one_hand = base(name_en="Energy Blade", category="单手剑",
                        category_slug="One_Hand_Swords", image_file="")
        two_hand = base(name_en="Energy Blade", category="双手剑",
                        category_slug="Two_Hand_Swords", image_file="missing.webp",
                        implicits=["仅中文"])
        english = dict(one_hand, name="Energy Blade", implicits=["One hand"])
        self.write("bases/poe2_bases.jsonl", [one_hand, two_hand])
        self.write("en/bases/poe2_bases.jsonl", [english])
        self.write("uniques/poe2_uniques.jsonl", [])
        self.write("en/uniques/poe2_uniques.jsonl", [])
        self.write("poe2_mods.jsonl", [])
        self.write("en/poe2_mods.jsonl", [])

        first, second = build_catalog.gear_catalog()["items"]
        self.assertEqual(first["implicitEn"], ["One hand"])
        self.assertEqual(second["implicitEn"], [])
        self.assertEqual(second["icon"], "")
        self.assertEqual(second["en"], "Energy Blade")

    def test_mod_numeric_fallback_and_unmatched_english_stay_empty(self):
        zh = mod(category="翡翠", slug="Emerald", text="+(8—12—18)% 冰冷伤害")
        en = dict(zh, source="Base", affix_type="Prefix", text="+(12—18)% increased Cold Damage")
        missing = mod(category="戒指", slug="Rings", text="+(10—20) 生命")
        essence = mod(category="戒指", slug="Rings", source="精华")
        self.write("bases/poe2_bases.jsonl", [])
        self.write("en/bases/poe2_bases.jsonl", [])
        self.write("uniques/poe2_uniques.jsonl", [])
        self.write("en/uniques/poe2_uniques.jsonl", [])
        self.write("poe2_mods.jsonl", [zh, missing, essence])
        self.write("en/poe2_mods.jsonl", [en])

        mods = build_catalog.gear_catalog()["mods"]
        self.assertEqual(len(mods), 2)
        self.assertEqual(mods[0]["en"], "+(12—18)% increased Cold Damage")
        self.assertEqual(mods[1]["en"], "")
        self.assertEqual(mods[0]["family"], "Dexterity")

    def test_unknown_defence_category_falls_back_to_base_category(self):
        row = base(category="护甲", req_str=None, req_dex=None, req_int=None)
        self.write("bases/poe2_bases.jsonl", [row])
        self.write("en/bases/poe2_bases.jsonl", [dict(row, name="Test Base")])
        self.write("uniques/poe2_uniques.jsonl", [])
        self.write("en/uniques/poe2_uniques.jsonl", [])
        self.write("poe2_mods.jsonl", [mod(category="护甲")])
        self.write("en/poe2_mods.jsonl", [])
        self.assertEqual(build_catalog.gear_catalog()["items"][0]["modCategory"], "护甲")

    def test_item_index_normalizes_names_and_preserves_legacy_shape(self):
        row = base(name="中文名称", name_en="Mjölner's Test-Base")
        urow = unique(name="中文暗金", english_name="Test's Unique!")
        self.write("bases/poe2_bases.jsonl", [row])
        self.write("en/bases/poe2_bases.jsonl", [dict(row, name="Mjölner's Test-Base")])
        self.write("uniques/poe2_uniques.jsonl", [urow])
        self.write("en/uniques/poe2_uniques.jsonl", [dict(urow, name="Test's Unique!")])
        self.write("poe2_mods.jsonl", [])
        self.write("en/poe2_mods.jsonl", [])

        index = build_catalog.item_index()
        self.assertEqual(index, {
            "uniques": {"testsunique": ["中文暗金", "/unique-images/test.webp"]},
            "bases": {"mjlnerstestbase": ["中文名称", "/base-images/test.webp"]},
        })
        self.assertIs(build_catalog.gear_catalog(), build_catalog.gear_catalog())
        self.assertIs(build_catalog.item_index(), build_catalog.item_index())


class TrackedDataTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        build_catalog.gear_catalog.cache_clear()
        build_catalog.item_index.cache_clear()
        cls.catalog = build_catalog.gear_catalog()
        cls.index = build_catalog.item_index()

    def test_tracked_data_counts_and_schema(self):
        self.assertEqual(len(self.catalog["items"]), 2368)
        self.assertEqual(len(self.catalog["mods"]), 9325)
        self.assertEqual(len(self.catalog["skills"]), 1122)
        self.assertEqual({key: len(value) for key, value in self.index.items()},
                         {"uniques": 516, "bases": 1851})
        for item in self.catalog["items"]:
            self.assertEqual(tuple(item), build_catalog._ITEM_FIELDS)
            self.assertIsInstance(item["unique"], bool)
            for field in ("slug", "name", "en", "base", "baseEn", "category",
                          "group", "icon", "requirements", "modCategory"):
                self.assertIsInstance(item[field], str, (item["slug"], field))
            for field in ("implicit", "explicit", "implicitEn", "explicitEn", "properties"):
                self.assertIsInstance(item[field], list)
                self.assertTrue(all(isinstance(text, str) for text in item[field]))
            for field in ("reqLevel", "reqStr", "reqDex", "reqInt"):
                self.assertTrue(item[field] is None or
                                (isinstance(item[field], (int, float)) and
                                 not isinstance(item[field], bool)))
            self.assertTrue(item["icon"].startswith(("/base-images/", "/unique-images/")))

    def test_tracked_skills_and_complete_mod_families(self):
        skills = self.catalog["skills"]
        self.assertIn("Leap_Slam", skills)
        self.assertIn("Fire_Attunement", skills["Leap_Slam"]["supportedBy"])
        self.assertIn("Energy_Retention", skills)
        self.assertIn("Trail_of_Caltrops", skills["Energy_Retention"]["supports"])
        self.assertTrue(skills["Energy_Retention"]["support"])
        self.assertFalse(skills["Leap_Slam"]["support"])
        for skill in skills.values():
            self.assertIsInstance(skill["support"], bool)
            self.assertIsInstance(skill["requirements"], str)
            self.assertIsInstance(skill["tags"], list)
            self.assertTrue(all(isinstance(tag, str) for tag in skill["tags"]))
            for field in ("supportedBy", "supports"):
                self.assertIsInstance(skill[field], list)
                self.assertTrue(all(isinstance(slug, str) for slug in skill[field]))
        for mod in self.catalog["mods"]:
            self.assertIsInstance(mod["families"], list)
            self.assertTrue(mod["families"])
            self.assertTrue(all(isinstance(family, str) for family in mod["families"]))

    def test_all_base_mods_have_english_and_valid_side_and_family(self):
        categories = {mod["category"] for mod in self.catalog["mods"]}
        self.assertEqual(sum(mod["side"] == "前缀" for mod in self.catalog["mods"]), 4032)
        self.assertEqual(sum(mod["side"] == "后缀" for mod in self.catalog["mods"]), 5293)
        self.assertTrue(all(mod["en"] for mod in self.catalog["mods"]))
        self.assertTrue(all(mod["family"] for mod in self.catalog["mods"]))
        self.assertTrue(all(mod["category"] in categories for mod in self.catalog["mods"]))
        self.assertTrue(all(not item["modCategory"] or item["modCategory"] in categories
                            for item in self.catalog["items"]))


if __name__ == "__main__":
    unittest.main()
