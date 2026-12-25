"""辅助宝石上下游引用必须指向同一语言的有效卡片。"""
import json
from pathlib import Path
import unittest

from skill_links import clean_skill_links, SUPPORT_CATEGORIES
from scrape_poe2db_gem_details import parse_detail_page
from scrape_poe2db_en import parse_gem_detail_en

OUTPUT = Path(__file__).resolve().parents[1] / "output"


class SkillLinksTests(unittest.TestCase):
    def test_shared_page_removed_targets_and_empty_tiers(self):
        active = dict(slug="Crater", name="陨坑", category="技能宝石")
        support = dict(slug="SupportGemCrater", name="陨坑", category="辅助宝石",
                       page_slug="Crater", supported_gems=["Gone", "Jump", "Jump"])
        jump = dict(slug="Jump", name="跳跃", category="技能宝石",
                    supported_by=["Bleed_I", "Crater", "SupportGemCrater", "Jump"],
                    recommended_supports=[
                        dict(tier="1", gems=[dict(slug="Bloodlust")]),
                        dict(tier="2", gems=[dict(slug="Crater", name="旧名"), dict(slug="Jump")]),
                    ])
        for _ in range(2):
            clean_skill_links([active, support, jump])
            self.assertEqual(support["supported_gems"], ["Jump"])
            self.assertEqual(jump["supported_by"], ["SupportGemCrater"])
            self.assertEqual(jump["recommended_supports"], [
                dict(tier="2", gems=[dict(slug="SupportGemCrater", name="陨坑")])
            ])

    def test_active_type_in_current_detail_markup(self):
        raw = ('<div class="name">Type</div>\n<div class="value">Hit, Area</div>'
               '<div id="SupportedBy" class="tab-pane fade"></div>')
        for parse in (parse_detail_page, parse_gem_detail_en):
            self.assertEqual(parse(raw)["active_types"], "Hit, Area")

    def test_shipped_catalogues_before_runtime_filtering(self):
        for root in (OUTPUT, OUTPUT / "en"):
            with (root / "skills/poe2_skills.jsonl").open(encoding="utf-8") as f:
                skills = {s["slug"]: s for s in map(json.loads, f)}
            supports = {k for k, s in skills.items() if s["category"] in SUPPORT_CATEGORIES}
            active = skills.keys() - supports
            self.assertTrue({"Toxic_Residue", "Scattered_Fragments"} <= supports)
            self.assertIn("Toxic_Residue", skills["Gas_Arrow"]["supported_by"])
            self.assertIn("Gas_Arrow", skills["Toxic_Residue"]["supported_gems"])
            self.assertNotIn("Bloodlust", skills["Cyclone"]["supported_by"])
            self.assertIn("SupportGemUnleash", supports)
            self.assertIn("Unleash", active)
            for slug, gem in skills.items():
                self.assertTrue((OUTPUT / "skills" / gem["icon_file"]).is_file(), slug)
                for field, targets in (("supported_by", supports), ("supported_gems", active)):
                    refs = gem.get(field, [])
                    self.assertEqual(len(refs), len(set(refs)), slug)
                    self.assertFalse(set(refs) - targets, slug)
                for tier in gem.get("recommended_supports", []):
                    self.assertTrue(tier["gems"], slug)
                    for ref in tier["gems"]:
                        self.assertIn(ref["slug"], supports, slug)
                        self.assertEqual(ref["name"], skills[ref["slug"]]["name"])
