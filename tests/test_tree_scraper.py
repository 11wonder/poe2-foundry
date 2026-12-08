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


if __name__ == "__main__":
    unittest.main()
