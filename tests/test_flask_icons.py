import unittest
from pathlib import Path

import build_diagnosis as bd
from game_data import registry, base_icon
from web_ui import get_db


class FlaskIconTests(unittest.TestCase):
    def test_all_bases_in_both_languages(self):
        for lang in ("zh", "en"):
            db = get_db(lang)
            catalog = registry(db)
            rows = [r for r in db.bases if r.get("category_slug") in
                    ("Life_Flasks", "Mana_Flasks", "Charms")]
            self.assertGreaterEqual(len(rows), 30)
            for row in rows:
                name = row.get("name_en") or row["name"]
                item = dict(slot="Flask", rarity="Magic", base_type=f"Sapping {name} of the Ample")
                card = {"snapshot":{"items":[item]}}
                shown = bd.localize_build_record(card, db)["snapshot"]["items"][0]
                self.assertEqual(shown.get("icon"), base_icon(row), name)
                self.assertNotIn("icon", item)
                self.assertTrue((Path(bd.BASE_DIR)/"output/bases/images"/Path(shown["icon"]).name).is_file())

    def test_fallback_and_wrong_slot(self):
        data = registry(get_db("zh"))
        for slot, name in [("Flask","Thawing Charmextra"),("Boots","Thawing Charm"),
                           ("Flask","Stone Charm and Silver Charm")]:
            item = dict(slot=slot,base_type=name)
            data.flask_image(item)
            self.assertNotIn("icon",item)
        item = dict(slot="Flask",base_type="实验者的融冰咒符",icon="https://example.invalid/a")
        data.flask_image(item)
        self.assertIn("ThawingCharm",item["icon"])
