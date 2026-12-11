"""天赋树抓取脚本的纯逻辑测试：版本探测与 URL 拼装（不联网、不写文件）。"""
from __future__ import annotations

import sys
import json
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


class TranslationLayerTests(unittest.TestCase):
    """英中对照解记忆 + 校订表的纯逻辑测试（不联网）。"""

    def test_stat_pair_ok_requires_same_numbers(self):
        self.assertTrue(scraper.stat_pair_ok("10% increased Bleeding Duration", "流血持续时间提高 10%"))
        # 数值对不上：老实现就是靠这种硬配对把 A 的中文贴到 B 上
        self.assertFalse(scraper.stat_pair_ok("10% increased Bleeding Duration", "流血持续时间提高 15%"))
        # 占位符数量对不上
        self.assertFalse(scraper.stat_pair_ok("{}% increased Damage", "伤害提高 {}%（每 {} 点力量）"))

    def test_stat_pair_ok_rejects_polarity_flip(self):
        self.assertFalse(scraper.stat_pair_ok("{}% reduced Accuracy Rating", "命中值提高 {}%"))
        self.assertTrue(scraper.stat_pair_ok("{}% reduced Accuracy Rating", "命中值降低 {}%"))

    def test_numbers_kept_allows_chinese_measure_words(self):
        # 中文可以补「1 个 / 1 层」这类量词数字，但不能改掉英文的数
        self.assertTrue(scraper._numbers_kept("Grenade Skills Fire an additional Projectile", "榴弹技能发射 1 个额外投射物"))
        self.assertTrue(scraper._numbers_kept("15% increased Damage", "伤害提高 15%"))
        self.assertFalse(scraper._numbers_kept("15% increased Damage", "伤害提高 25%"))
        self.assertFalse(scraper._numbers_kept("Deal 10% more Damage for 8 seconds", "造成更多伤害 8%，持续 10 秒"))

    def test_build_translation_memory_resolves_and_rejects(self):
        en_nodes = {
            "1": {"name": "Fire Damage", "stats": ["10% increased Fire Damage"]},
            "2": {"name": "Ambiguous", "stats": ["5% increased Cold Damage", "5% increased Lightning Damage"]},
            "3": {"name": "Bleeding Out", "stats": ["Bleeding you inflict deals damage 10% faster"]},
        }
        cn_nodes = {
            "1": {"name": "火焰伤害", "stats": ["火焰伤害提高 10%"]},
            "2": {"name": "歧义", "stats": ["闪电伤害提高 5%", "冰霜伤害提高 5%"]},
            "3": {"name": "失血", "stats": ["你造成的流血伤害生效速度加快 10%"]},
        }
        memory = scraper.build_translation_memory(en_nodes, cn_nodes)
        self.assertEqual(memory["stats"].get("{}% increased Fire Damage"), "火焰伤害提高 {}%")
        self.assertEqual(memory["stats"].get("Bleeding you inflict deals damage {}% faster"), "你造成的流血伤害生效速度加快 {}%")
        self.assertEqual(memory["names"].get("Bleeding Out"), "失血")
        # 两条数值相同、无法区分谁对谁的节点不该被瞎配
        self.assertNotIn("{}% increased Cold Damage", memory["stats"])
        self.assertNotIn("{}% increased Lightning Damage", memory["stats"])

    def test_translator_prefers_curated_then_memory(self):
        memory = {"names": {"Bleeding Out": "失血"}, "stats": {"{}% increased Fire Damage": "火焰伤害提高 {}%"}}
        curated = {"names": {"Bleeding Out": "流血流尽"}, "stats": {"{}% increased Fire Damage": "火焰伤害提升 {}%"}}
        tr = scraper.PassiveTranslator(memory, curated, {})
        self.assertEqual(tr.name("Bleeding Out"), "流血流尽")
        self.assertEqual(tr.stat("25% increased Fire Damage"), "火焰伤害提升 25%")
        # 查不到就保留英文，并记进未翻译清单，绝不编中文
        self.assertEqual(tr.stat("99% increased Nothing"), "99% increased Nothing")
        self.assertIn("{}% increased Nothing", tr.untranslated_stats)

    def test_curated_table_matches_placeholders(self):
        path = ROOT / "output" / "passive_tree" / "poe2_tree_cn_curated.json"
        if not path.exists():
            self.skipTest("校订表尚未生成")
        data = json.loads(path.read_text(encoding="utf-8"))
        for en, cn in (data.get("stats") or {}).items():
            self.assertEqual(
                scraper._stat_to_template(en)[0].count("{}"),
                cn.count("{}"),
                f"占位符数量不一致：{en} → {cn}",
            )


if __name__ == "__main__":
    unittest.main()
