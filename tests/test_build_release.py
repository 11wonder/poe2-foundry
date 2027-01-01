"""Regression tests for slim release packaging, draft exclusion, and raw_tree-free Ninja import."""
from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import build_diagnosis as bd
import build_release
import ninja_build_import as nbi
import web_ui


class ReleaseSlimmingAndAscendancyTests(unittest.TestCase):
    def test_release_excludes_bloat_and_drafts_while_keeping_runtime_essentials(self):
        files = set(build_release.collect_release_files())
        # Must include core runtime files & compact ninja crosswalk
        for must in (
            "web_ui.py",
            "web_ui.html",
            "agent_demo.py",
            "timeless_jewel.py",
            "output/md/00_词缀数据说明.md",
            "output/passive_tree/poe2_passive_graph.json",
            "output/passive_tree/ninja_passive_ids.json",
            "output/timeless/poe2_timeless_meta.json",
            "output/tw/aliases.json",
            "output/tw/tools.json",
            "assets/p2f-icon.png",
            "assets/p2f-icon.ico",
            "assets/p2f-icon-embossed.jpg",
        ):
            self.assertIn(must, files, must)

        # Must exclude non-runtime bloat, scrapers, tests, raw trees, and drafts
        for rel in files:
            self.assertFalse(rel.startswith("assets/screenshots/"), rel)
            self.assertFalse(rel.startswith("assets/cover-"), rel)
            self.assertFalse(rel.startswith("tests/"), rel)
            self.assertFalse(rel.startswith("scrape_"), rel)
            self.assertFalse(rel.startswith("output/passive_tree/raw_"), rel)
            self.assertFalse(rel.startswith("output/passive_tree/tm_"), rel)
            self.assertFalse(rel.endswith(".docx"), rel)
            self.assertNotIn("HANDOFF", rel)

    def test_ninja_passive_reference_works_without_raw_tree_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "passive_tree").mkdir(parents=True)
            (root / "passive_tree/poe2_passive_graph.json").write_text(
                json.dumps({
                    "meta": {"data_version": "1.0", "generated_at": "2027-01-01"},
                    "nodes": {"49153": {"name": "Comradery(同舟共济)"}},
                    "class_groups": [],
                }),
                encoding="utf-8",
            )
            (root / "passive_tree/ninja_passive_ids.json").write_text(
                json.dumps({"49153": "comradery_internal_id"}),
                encoding="utf-8",
            )
            nbi._passive_reference.cache_clear()
            try:
                with patch.object(nbi, "DATA_DIR", root):
                    ref = nbi._passive_reference()
                    self.assertEqual(ref["errors"], [])
                    self.assertEqual(ref["by_ninja_id"]["comradery_internal_id"], {"49153"})
            finally:
                nbi._passive_reference.cache_clear()

    def test_trilingual_ascendancy_localization_on_bd_cards(self):
        rec = {
            "snapshot": {
                "source": "pob",
                "character": {"name": "Knight 94", "ascendancy_raw": "Knight"},
            }
        }
        zh_card = bd.localize_build_record(rec, web_ui.get_db("zh"))
        tw_card = bd.localize_build_record(rec, web_ui.get_db("tw"))
        en_card = bd.localize_build_record(rec, web_ui.get_db("en"))
        self.assertEqual(zh_card["snapshot"]["character"]["ascendancy"], "骑士")
        self.assertEqual(tw_card["snapshot"]["character"]["ascendancy"], "斷罪驍騎")
        self.assertEqual(en_card["snapshot"]["character"]["ascendancy"], "Knight")
        self.assertTrue(bd.has_squire(tw_card["snapshot"]))

        legacy_rec = {
            "snapshot": {
                "source": "pob",
                "character": {"name": "仪式行者 94", "ascendancy_raw": "仪式行者", "ascendancy_zh": "仪式行者"},
            }
        }
        zh_legacy = bd.localize_build_record(legacy_rec, web_ui.get_db("zh"))
        tw_legacy = bd.localize_build_record(legacy_rec, web_ui.get_db("tw"))
        self.assertEqual(zh_legacy["snapshot"]["character"]["ascendancy"], "仪祭师")
        self.assertEqual(tw_legacy["snapshot"]["character"]["ascendancy"], "儀式行者")


if __name__ == "__main__":
    unittest.main()
