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
        for slug, cn_name, old_name in (
            ("Belmunds_Bane", "贝尔蒙德之厄", "贝尔蒙德之灾"),
            ("Agnar", "阿格纳", "艾格纳"),
            ("Akos_Answer", "阿科的答案", "艾寇的答案"),
            ("The_Wanderer", "游荡者", "漂泊旅者"),
            ("The_Leviathan", "海怪", "利维坦"),
        ):
            rec = next(u for u in db.uniques if u["slug"] == slug)
            self.assertEqual(rec["name"], cn_name)
            for name in (cn_name, old_name):
                items = db.search_uniques([name])["items"]
                self.assertIn(slug, {item["slug"] for item in items}, (slug, name))
