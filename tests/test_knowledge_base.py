"""离线知识库的自检与查询索引测试。

结构与引用完整性已收敛到 `data_health.run_checks`（抓取收尾也用它），这里只断言
「零 error」，再补几条**查询索引**的用例——那是自检覆盖不到的对外行为。
"""
from __future__ import annotations

import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import data_health  # noqa: E402
from tests import fixtures  # noqa: E402


class KnowledgeBaseTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.db = fixtures.get_db()
        cls.issues = data_health.run_checks(cls.db, ROOT)

    def test_no_errors(self):
        errors = [i for i in self.issues if i.level == data_health.ERROR]
        self.assertEqual(
            errors, [],
            "离线库自检未通过：\n" + "\n".join(str(i) for i in errors),
        )

    def test_metadata_matches_loaded_data(self):
        db = self.db
        meta = db.list_metadata()
        self.assertEqual(meta["total_records"], len(db.mods))
        self.assertEqual(meta["total_uniques"], len(db.uniques))
        self.assertEqual(meta["total_skills"], len(db.skills))
        self.assertEqual(meta["total_keywords"], len(db.keywords))
        self.assertEqual(meta["total_passives"], len(db.passive_valid_list))
        self.assertEqual(meta["total_anoints"], len(db.anoints))
        self.assertEqual(set(meta["categories_by_group"]), set(db.groups))

    def test_categories_and_sources_are_deduplicated(self):
        db = self.db
        self.assertEqual(len(db.categories), len(set(db.categories)))
        self.assertEqual(len(db.sources), len(set(db.sources)))
        self.assertEqual(db.categories, sorted(db.categories))

    # ------------------------------------------------------------------
    # 对外查询索引（自检覆盖不到的行为）
    # ------------------------------------------------------------------
    def test_unique_slug_lookup_roundtrip(self):
        db = self.db
        for u in db.uniques[:50]:
            found = db.get_unique_by_slug(u["slug"])
            self.assertIsNotNone(found, f"用 slug 反查不到暗金: {u['slug']}")
            self.assertEqual(found["name"], u["name"])

    def test_skill_detail_by_slug(self):
        db = self.db
        for s in db.skills[:30]:
            det = db.get_skill_detail(s["slug"])
            self.assertIsNotNone(det, f"用 slug 反查不到技能: {s['slug']}")
            self.assertEqual(det["slug"], s["slug"])

    def test_keyword_alias_lookup(self):
        db = self.db
        for alias in list(db.keywords_by_alias)[:50]:
            kw = db.keywords_by_alias[alias]
            self.assertTrue(kw["description"], f"别名 {alias} 查到的词条没有释义")

    def test_anoints_index_by_name(self):
        db = self.db
        for a in db.anoints[:100]:
            self.assertIn(a["name"], db.anoints_by_name)
            self.assertEqual(db.anoints_by_name[a["name"]]["name"], a["name"])

    def test_class_start_resolution(self):
        db = self.db
        for name, node_id in db.passive_class_starts.items():
            self.assertIn(node_id, db.passive_nodes, f"职业起点 {name} 指向不存在的节点")
            self.assertEqual(db.passive_nodes[node_id].get("node_type"), "职业起点")


if __name__ == "__main__":
    unittest.main()
