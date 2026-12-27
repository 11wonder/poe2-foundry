import json
import tempfile
import unittest
from pathlib import Path
from data_health import check_catalog


class CatalogAuditTests(unittest.TestCase):
    def test_locations_and_broken_records(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            def put(path, *rows):
                target = root / "output" / path
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_text("\n".join(map(json.dumps, rows)), encoding="utf8")
            put("bases/poe2_bases.jsonl", {"slug":"a","name":"A"}, {"slug":"b","name":"A"})
            put("skills/poe2_skills.jsonl", {"slug":"Fire","icon_file":"missing.png",
                "level_effect":{"rows":[["1"],["1"]]}})
            put("poe2_mods.jsonl", {"category_slug":"Boots", "text":"+2 Mana"})
            put("passive_tree/poe2_passive_graph.json", {"nodes":{"1":{}},
                "edges":[{"source":"1","target":"2"}]})
            put("ascendancies/poe2_ascendancies.jsonl", {"slug":"A","start":{"id":"42"}})
            issues = check_catalog(root)
            codes = {i.code for i in issues}
            self.assertTrue({"base.ambiguous","id.unpaired","asset.missing","mod.unpaired",
                             "gem.level","graph.edge","asc.coordinate"} <= codes)
            self.assertIn("poe2_skills.jsonl:1 Fire", next(i.message for i in issues if i.code=="gem.level"))
            self.assertFalse(any(i.code=="asset.missing" for i in check_catalog(root, assets=False)))
