"""天赋树抓取脚本的纯逻辑测试：版本探测与 URL 拼装（不联网、不写文件）。"""
from __future__ import annotations

import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import scrape_poe2db_tree as scraper  # noqa: E402


class TreeScraperTests(unittest.TestCase):
    def test_parse_version_from_poe2db_script(self):
        js = 'const cfg={version:"3.30",poe2version:"1.0",poe2prev:"https://x/0.5/data_us.json"};'
        self.assertEqual(scraper.parse_version_from_js(js), "1.0")

    def test_parse_version_tolerates_spaces_and_missing(self):
        self.assertEqual(scraper.parse_version_from_js('poe2version : "0.5"'), "0.5")
        self.assertEqual(scraper.parse_version_from_js("var a = 1;"), "")

    def test_urls_follow_detected_version(self):
        data_url = scraper.tree_data_url("1.0")
        asset_url = scraper.asset_base_url("1.0")
        self.assertIn("/passive-skill-tree/1.0/", data_url)
        self.assertTrue(data_url.endswith("data_cn.json"))
        self.assertIn("/passive-skill-tree/1.0/assets", asset_url)
        # 兜底版本同样要能拼出合法地址，断网时脚本仍可跑旧缓存
        self.assertIn(scraper.DEFAULT_VERSION, scraper.tree_data_url(scraper.DEFAULT_VERSION))

    def test_ggg_url_and_bilingual_formatting(self):
        url = scraper.ggg_raw_url("1.0.0", "data.json")
        self.assertIn("grindinggear/poe2-skilltree-export/1.0.0/data.json", url)
        self.assertEqual(scraper._format_bilingual("Heat of the Forge", "锻炉的热浪"), "Heat of the Forge(锻炉的热浪)")
        self.assertEqual(scraper._format_bilingual("Heat of the Forge", ""), "Heat of the Forge")

    def test_clean_stat_strips_ggg_markup(self):
        self.assertEqual(
            scraper.clean_stat("Grants Skill: <underline>{Fire Spell on Hit}"),
            "Grants Skill: Fire Spell on Hit",
        )
        self.assertEqual(
            scraper.clean_stat("20% increased [Fire] Damage with [Spell|Spells]"),
            "20% increased Fire Damage with Spells",
        )

    def test_translate_stat_line_preserves_numbers(self):
        tpl_map = {
            "{}% increased Fire Damage": "火焰伤害提高 {}%",
            "{} to Maximum Darkness": "+{} 最大黑暗值",
        }
        cn1, ok1 = scraper.translate_stat_line("15% increased Fire Damage", tpl_map)
        self.assertTrue(ok1)
        self.assertEqual(cn1, "火焰伤害提高 15%")
        cn2, ok2 = scraper.translate_stat_line("+25 to Maximum Darkness", tpl_map)
        self.assertTrue(ok2)
        self.assertEqual(cn2, "+25 最大黑暗值")

    def test_build_atlas_from_ggg_sprites(self):
        skills = {
            "frames": {
                "normalActive:Art/A.png": {"frame": {"x": 1, "y": 2, "w": 34, "h": 34}},
                "notableActive:Art/A.png": {"frame": {"x": 10, "y": 20, "w": 49, "h": 49}},
            }
        }
        frames = {
            "frames": {
                "frame:NotableFrameAllocated": {"frame": {"x": 5, "y": 6, "w": 50, "h": 50}},
            }
        }
        atlas = scraper.build_atlas_from_ggg(skills, frames, "1.0.0")
        self.assertEqual(atlas["version"], "1.0.0")
        self.assertEqual(atlas["index"]["Art/A.png"], 0)
        self.assertEqual(atlas["icons"][0]["n"], [1, 2, 34, 34])
        self.assertEqual(atlas["icons"][0]["t"], [10, 20, 49, 49])
        self.assertEqual(atlas["frames"]["NotableFrameAllocated"], [5, 6, 50, 50])


if __name__ == "__main__":
    unittest.main()
