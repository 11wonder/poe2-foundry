"""Offline atlas card coverage and compatibility with older translations."""
import unittest
import web_ui


class UniqueCardTests(unittest.TestCase):
    def test_card_coverage(self):
        for lang, name in (("zh", "寒冬噬咬"), ("tw", "寒冬嚙蝕"), ("en", "Winter's Bite")):
            with self.subTest(lang=lang):
                db = web_ui.get_db(lang)
                self.assertEqual(set(db.unique_cards), {u["slug"] for u in db.uniques})
                card = db.unique_cards["Winters_Bite"]
                self.assertEqual(card["title"][0], name)
                kinds = {kind for kind, parts in card["rows"]}
                self.assertTrue({"property", "requirements", "explicitMod", "FlavourText"} <= kinds)
                self.assertFalse(any(part[0] == "skill" for _, parts in card["rows"] for part in parts))

    def test_catalog_and_card_names_are_searchable(self):
        db = web_ui.get_db("zh")
        for name in ("贝尔蒙德之厄", "贝尔蒙德之灾"):
            items = db.search_uniques([name])["items"]
            self.assertIn("Belmunds_Bane", {item["slug"] for item in items})
