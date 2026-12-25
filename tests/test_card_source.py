"""Official PoB card source retention stays outside model and list projections."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import build_diagnosis as bd


class Database:
    lang = "en"
    uniques = []
    bases = []
    skills = []
    passive_nodes = {}
    passive_class_options = []
    passive_ascendancy_starts = {}


class CardSourceTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.store = Path(temp.name) / "local_builds.json"
        self.code = (Path(__file__).resolve().parents[1] / "examples" / "ritualist-94.txt").read_text(encoding="utf-8").strip()
        self.db = Database()

    def test_official_code_round_trip_stays_out_of_prompt_and_list(self):
        with patch.object(bd, "SAVED_BUILDS_PATH", self.store):
            result = bd.import_build_for_diagnosis(self.code, self.db)
            build_id = result["id"]
            self.assertEqual(result["source_pob_code"], self.code)
            self.assertNotIn("source_pob_code", result["snapshot"])
            self.assertNotIn(self.code, result["prompt"])

            saved = bd.get_saved_build(build_id, self.db)
            self.assertEqual(saved["source_pob_code"], self.code)
            updated = bd.update_build_note(build_id, "checked")
            self.assertNotIn("source_pob_code", updated)
            self.assertEqual(bd.get_saved_build(build_id, self.db)["source_pob_code"], self.code)

            summary = bd.list_saved_builds(self.db)[0]
            self.assertNotIn("source_pob_code", summary)
            self.assertNotIn(self.code, json.dumps(summary))
            full_prompt = bd.format_full_build_for_llm(saved, self.db, lang="en")
            self.assertNotIn(self.code, full_prompt)
            messages = bd.inject_builds_into_messages(
                [{"role": "user", "content": "diagnose", "build_ids": [build_id]}],
                db=self.db,
                lang="en",
            )
            self.assertNotIn(self.code, json.dumps(messages))

    def test_pobbin_uses_actual_compact_code_returned_by_fetch(self):
        with patch.object(bd, "SAVED_BUILDS_PATH", self.store), \
             patch.object(bd, "fetch_pobbin_code", return_value="\n" + self.code[:100] + "\n" + self.code[100:] + "\n"):
            result = bd.import_build_for_diagnosis("https://pobb.in/synthetic", self.db)
            self.assertEqual(result["source_pob_code"], self.code)
            self.assertEqual(bd.get_saved_build(result["id"], self.db)["source_pob_code"], self.code)

    def test_wegame_and_legacy_records_do_not_fabricate_source(self):
        snapshot = {
            "source": "wegame",
            "source_label": "WeGame Share",
            "character": {"name": "Synthetic", "level": 90},
            "stats": {}, "items": [], "skills": [], "passives_summary": {}, "tree_build": {},
        }
        with patch.object(bd, "SAVED_BUILDS_PATH", self.store), \
             patch.object(bd, "fetch_wegame_build", return_value=snapshot):
            result = bd.import_build_for_diagnosis(
                "https://www.wegame.com.cn/helper/poe2/#/share/synthetic", self.db
            )
            self.assertNotIn("source_pob_code", result)
            self.assertNotIn("source_pob_code", bd.get_saved_build(result["id"], self.db))

            bd._write_saved_store([{
                "id": "legacy", "note": "", "updated_at": 1, "snapshot": snapshot,
                "checks": [], "prompt": "",
            }])
            self.assertNotIn("source_pob_code", bd.get_saved_build("legacy", self.db))
            self.assertNotIn("source_pob_code", bd.update_build_note("legacy", "old card"))


if __name__ == "__main__":
    unittest.main()
