"""Offline tests for exact-level equipment-granted skill resolution."""
import unittest

import granted_skill
from build_diagnosis import _build_gem_hover_from_rec


class GrantedSkillResolveTests(unittest.TestCase):
    def test_reap_chinese_variants_use_exact_level_row(self):
        for line in ("获得技能：等级 18 赤炼收割", "获得技能: 等级18 赤炼收割", "等级 18 收割"):
            with self.subTest(line=line):
                result = granted_skill.resolve(line, "zh")
                self.assertEqual(result["name"], "赤炼收割")
                self.assertEqual(result["level"], 18)
                self.assertEqual(result["icon"], "/skill-icons/Reap.webp")
                self.assertEqual(result["hover"]["lv_row"][0], "18")
                self.assertEqual(result["hover"]["lv_row"][3:], ["308, 462", "150"])

    def test_reap_english_and_short_chinese_name(self):
        result = granted_skill.resolve("Grants Skill: Level 18 Reap", "en")
        self.assertEqual(result["name"], "Reap")
        self.assertEqual(result["icon"], "/skill-icons/Reap.webp")
        self.assertEqual(result["hover"]["lv_row"][0], "18")
        self.assertEqual(result["hover"]["lv_row"][3:], ["308, 462", "150"])

        short = granted_skill.resolve("等级 18 收割", "zh")
        self.assertEqual(short["name"], "赤炼收割")

    def test_hover_matches_build_diagnosis_and_not_last_row(self):
        result = granted_skill.resolve("获得技能：等级 18 赤炼收割", "zh")
        rec = next(r for r in granted_skill._records(granted_skill.SKILL_FILES["zh"]) if r["slug"] == "Reap")
        self.assertEqual(result["hover"], _build_gem_hover_from_rec(rec, 18))
        self.assertNotEqual(result["hover"]["lv_row"], rec["level_effect"]["rows"][-1])

    def test_unknown_name_level_and_malformed_lines_return_none(self):
        for line, lang in (
            ("获得技能：等级 18 不存在的技能", "zh"),
            ("Grants Skill: Level 99 Reap", "en"),
            ("获得技能：赤炼收割", "zh"),
            ("", "zh"),
            (None, "zh"),
        ):
            with self.subTest(line=line, lang=lang):
                self.assertIsNone(granted_skill.resolve(line, lang))

    def test_skill_index_is_cached(self):
        granted_skill.resolve("Grants Skill: Level 18 Reap", "en")
        before = granted_skill._index.cache_info()
        granted_skill.resolve("Grants Skill: Level 18 Reap", "en")
        after = granted_skill._index.cache_info()
        self.assertEqual(after.hits, before.hits + 1)


if __name__ == "__main__":
    unittest.main()
