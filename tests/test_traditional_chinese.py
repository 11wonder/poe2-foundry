"""Traditional Chinese offline catalog, UI transport, and edit compatibility."""

import json
from unittest.mock import patch

import agent_demo as agent
import data_health
import mcp_server
import pob_gem_catalog
import pob_item_catalog
from tests.server_harness import HttpServerTestCase


class TraditionalChineseTests(HttpServerTestCase):
    def test_language_and_settings(self):
        from pathlib import Path
        from tempfile import TemporaryDirectory

        for name in ("tw", "zh-TW", "zh_Hant", "zh-Hant-TW"):
            self.assertEqual(agent.normalize_lang(name), "tw")
        with (
            TemporaryDirectory() as tmp,
            patch.object(agent, "SETTINGS_PATH", Path(tmp) / "settings.json"),
        ):
            agent.save_runtime_settings({"lang": "zh-TW"})
            self.assertEqual(agent.load_runtime_settings()["lang"], "tw")
        self.assertIn("繁體中文", agent.build_system_prompt(lang="tw"))

    def test_catalog_and_tree(self):
        db = self.web_ui.get_db("tw")
        self.assertEqual(db.lang, "tw")
        self.assertEqual(data_health.run_checks(db), [])
        self.assertEqual(
            set(db.passive_nodes), set(self.web_ui.get_db("zh").passive_nodes)
        )
        self.assertNotEqual(
            db.passive_nodes["25092"]["name"],
            self.web_ui.get_db("en").passive_nodes["25092"]["name"],
        )
        path = agent.get_data_paths("tw")["ascendancies"]
        names = {
            r["slug"]: r["name"] for r in map(json.loads, path.read_text().splitlines())
        }
        self.assertEqual(names["Warbringer"], "戰爭使者")
        self.assertNotEqual(names["Lich"], names["Abyssal_Lich"])

    def test_three_way_search(self):
        names = agent.catalog_aliases()["skills"]["Leap_Slam"]
        self.assertEqual(names["tw"], "躍擊")
        for lang in names:
            db = self.web_ui.get_db(lang)
            for term in names.values():
                found = db.search_skills([term])["items"]
                self.assertIn("Leap_Slam", [r["slug"] for r in found], (lang, term))
        db = self.web_ui.get_db("tw")
        self.assertTrue(db.search_uniques(["Winter's Bite"])["items"])
        self.assertTrue(db.search_bases(["Crude Claw"])["items"])

    def test_web_and_filters(self):
        status, _, cfg = self.get_json("/api/config?lang=zh-TW")
        self.assertEqual((status, cfg["lang"]), (200, "tw"))
        self.assertIn("tw", cfg["available_langs"])
        status, headers, body = self.request(
            "/api/search_skills",
            "POST",
            {
                "keywords": "Leap Slam",
                "lang": "tw",
                "category": "技能寶石",
                "gem_color": "力量(紅)",
            },
        )
        self.assertEqual(status, 200)
        self.assertEqual(
            json.loads(self.decode(headers, body))["items"][0]["name"], "躍擊"
        )
        self.assertEqual(
            self.get_json("/api/slug_map")[2]["skills"]["Leap_Slam"]["tw"], "躍擊"
        )

    def test_mcp(self):
        server = mcp_server.P2FMcpServer(db=self.web_ui.get_db("tw"))
        result = server.handle_request(
            {
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": {
                    "name": "search_skills",
                    "arguments": {"keywords": ["Leap Slam"], "limit": 1},
                },
            }
        )
        self.assertIn("躍擊", result["result"]["content"][0]["text"])

    def test_mods_and_vision(self):
        db = self.web_ui.get_db("tw")
        outcome = db.calc_mod_probability("Claws", 80, target_keywords=["物理傷害"])
        self.assertEqual(outcome["affix_type"], "前綴")
        self.assertGreater(outcome["target_mod_count"], 0)
        parsed = {
            "images": [{"image_type": "equipment", "affixes": [{"text": "+5點敏捷"}]}]
        }
        matched = self.web_ui.match_vision_affixes(parsed, "tw")
        self.assertTrue(matched["images"][0]["affixes"][0]["local_candidates"])

    def test_edit_ids(self):
        db = self.web_ui.get_db("tw")
        self.assertEqual(
            pob_gem_catalog.search(db, "躍擊", "active")["items"][0]["name"], "躍擊"
        )
        ring = pob_item_catalog.search("Ring", "Death Rush", lang="tw")["items"][0]
        self.assertEqual(ring["id"], "Death_Rush")
        self.assertEqual(
            ring["name"], agent.catalog_aliases()["uniques"][ring["id"]]["tw"]
        )
