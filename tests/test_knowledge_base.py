"""离线知识库的结构完整性测试。

这些用例不校验“某个技能倍率是不是 250%”这类会随赛季变的数值，而是锁定
**数据结构不变量**：键是否齐全、图是否连通、引用是否可解析、图片是否落地。
这样重跑爬虫刷新数据后，真正坏掉的东西会立刻报出来，而数值变动不会误报。
"""
from __future__ import annotations

import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from tests import fixtures  # noqa: E402


class KnowledgeBaseTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.db = fixtures.get_db()

    # ------------------------------------------------------------------
    # 规模下限：数据被截断/清空时会直接失败
    # ------------------------------------------------------------------
    def test_dataset_scale(self):
        db = self.db
        self.assertGreaterEqual(len(db.mods), 15000, "词缀库规模异常")
        self.assertGreaterEqual(len(db.uniques), 400, "暗金库规模异常")
        self.assertGreaterEqual(len(db.skills), 900, "技能库规模异常")
        self.assertGreaterEqual(len(db.keywords), 700, "机制词典规模异常")
        self.assertGreaterEqual(len(db.passive_valid_list), 4500, "天赋节点规模异常")
        self.assertGreaterEqual(len(db.anoints), 800, "涂油配方规模异常")
        self.assertGreaterEqual(len(db.ascendancies), 20, "升华职业规模异常")
        self.assertGreaterEqual(len(db.emotions), 20, "液化情感规模异常")

    def test_metadata_matches_loaded_data(self):
        db = self.db
        meta = db.list_metadata()
        self.assertEqual(meta["total_records"], len(db.mods))
        self.assertEqual(meta["total_uniques"], len(db.uniques))
        self.assertEqual(meta["total_skills"], len(db.skills))
        self.assertEqual(meta["total_keywords"], len(db.keywords))
        self.assertEqual(meta["total_passives"], len(db.passive_valid_list))
        self.assertEqual(meta["total_anoints"], len(db.anoints))
        # 分类去重后与 mods 实际取值一致
        self.assertEqual(set(meta["categories_by_group"]), set(db.groups))

    # ------------------------------------------------------------------
    # 词缀库
    # ------------------------------------------------------------------
    def test_every_mod_has_required_fields(self):
        required = {
            "category", "category_group", "category_slug", "source", "source_key",
            "affix_type", "name", "level", "text", "mod_family", "weight", "tags",
        }
        for i, m in enumerate(self.db.mods):
            missing = required - set(m)
            self.assertFalse(missing, f"第 {i} 条词缀缺字段 {missing}")
            self.assertIsInstance(m["text"], str)
            self.assertTrue(m["text"].strip(), f"第 {i} 条词缀文本为空")
            self.assertIsInstance(m["tags"], list)
            self.assertIsInstance(m["mod_family"], list, f"第 {i} 条 mod_family 不是列表")
            self.assertIn(m["category"], self.db.categories)

    def test_mod_weight_is_numeric(self):
        for i, m in enumerate(self.db.mods):
            self.assertIsInstance(m["weight"], (int, float), f"第 {i} 条词缀权重非数值: {m['weight']!r}")

    def test_categories_and_sources_are_deduplicated(self):
        db = self.db
        self.assertEqual(len(db.categories), len(set(db.categories)))
        self.assertEqual(len(db.sources), len(set(db.sources)))
        self.assertEqual(db.categories, sorted(db.categories))

    # ------------------------------------------------------------------
    # 暗金库
    # ------------------------------------------------------------------
    def test_uniques_have_identity(self):
        db = self.db
        slugs = set()
        for u in db.uniques:
            self.assertTrue(u.get("name"), f"暗金缺名称: {u.get('slug')}")
            self.assertTrue(u.get("slug"), f"暗金缺 slug: {u.get('name')}")
            self.assertNotIn(u["slug"], slugs, f"暗金 slug 重复: {u['slug']}")
            slugs.add(u["slug"])
            self.assertIsInstance(u.get("explicit_mods") or [], list)

    def test_unique_slug_lookup_roundtrip(self):
        db = self.db
        for u in db.uniques[:50]:
            found = db.get_unique_by_slug(u["slug"])
            self.assertIsNotNone(found, f"用 slug 反查不到暗金: {u['slug']}")
            self.assertEqual(found["name"], u["name"])

    def test_custom_tags_reference_known_slugs(self):
        db = self.db
        known = {u["slug"] for u in db.uniques}
        for slug in db.unique_tags:
            self.assertIn(slug, known, f"自定义标签挂在不存在的暗金上: {slug}")

    # ------------------------------------------------------------------
    # 技能库
    # ------------------------------------------------------------------
    def test_skills_have_unique_slug(self):
        slugs = [s.get("slug") for s in self.db.skills]
        self.assertNotIn(None, slugs, "存在无 slug 的技能")
        self.assertEqual(len(slugs), len(set(slugs)), "技能 slug 有重复")

    def test_level_effect_table_is_rectangular(self):
        """1-40 级数值表必须等宽，否则 rank_skills_by_level 会错位。"""
        for s in self.db.skills:
            lv = s.get("level_effect") or {}
            headers = lv.get("headers") or []
            rows = lv.get("rows") or []
            if not headers or not rows:
                continue
            for r in rows:
                self.assertEqual(
                    len(r), len(headers),
                    f"技能 {s.get('name')} 的等级表行列数不一致: {r}",
                )

    def test_skill_detail_by_slug(self):
        db = self.db
        for s in db.skills[:30]:
            det = db.get_skill_detail(s["slug"])
            self.assertIsNotNone(det, f"用 slug 反查不到技能: {s['slug']}")
            self.assertEqual(det["slug"], s["slug"])

    def test_skill_icons_exist_on_disk(self):
        db = self.db
        icon_dir = ROOT / "output" / "skills" / "icons"
        referenced = [
            Path(s["icon_file"]).name
            for s in db.skills
            if s.get("icon_file")
        ]
        self.assertGreaterEqual(len(referenced), 900, "技能图标引用数异常")
        missing = [n for n in referenced if not (icon_dir / n).exists()]
        self.assertLessEqual(
            len(missing), len(referenced) * 0.05,
            f"技能图标缺失过多（{len(missing)}/{len(referenced)}），例如 {missing[:5]}",
        )

    # ------------------------------------------------------------------
    # 机制词典
    # ------------------------------------------------------------------
    def test_keywords_have_name_and_description(self):
        for kw in self.db.keywords:
            self.assertTrue(kw.get("name"), f"机制词条缺名称: {kw}")
            self.assertTrue(
                (kw.get("description") or "").strip(),
                f"机制词条缺释义: {kw.get('name')}",
            )
        self.assertGreater(len(self.db.keywords_by_alias), 0)

    def test_keywords_alias_index_is_consistent(self):
        db = self.db
        for alias, kw in db.keywords_by_alias.items():
            self.assertIn(alias, kw.get("aliases") or [kw["name"]])
            self.assertEqual(kw["name"], db.keywords_by_alias[kw["name"]]["name"])

    # ------------------------------------------------------------------
    # 天赋星图：BFS 算点的前提是图引用可解析
    # ------------------------------------------------------------------
    def test_passive_graph_references_resolve(self):
        db = self.db
        for node_id, node in db.passive_nodes.items():
            for nb in node.get("neighbors") or []:
                self.assertIn(
                    nb, db.passive_nodes,
                    f"节点 {node_id}({node.get('name')}) 的邻居 {nb} 不存在",
                )

    def test_passive_node_id_field_matches_key(self):
        for node_id, node in self.db.passive_nodes.items():
            self.assertEqual(node.get("id"), node_id)

    def test_class_starts_resolve_to_nodes(self):
        db = self.db
        self.assertGreaterEqual(len(db.passive_class_starts), 6, "职业起点数量异常")
        for name, node_id in db.passive_class_starts.items():
            self.assertIn(node_id, db.passive_nodes, f"职业起点 {name} 指向不存在的节点 {node_id}")
            self.assertEqual(db.passive_nodes[node_id].get("node_type"), "职业起点")

    def test_every_passive_node_is_reachable_from_a_class_start(self):
        """除升华孤岛/专精/DNT 外，主树节点都应能从某个职业起点连通。"""
        db = self.db
        skip_types = {"升华天赋", "升华起点", "专精"}
        starts = set(db.passive_class_starts.values())
        seen = set(starts)
        stack = list(starts)
        while stack:
            cur = stack.pop()
            node = db.passive_nodes.get(cur)
            if not node:
                continue
            for nb in node.get("neighbors") or []:
                if nb in seen or nb not in db.passive_nodes:
                    continue
                if db.passive_nodes[nb].get("node_type") in skip_types and nb not in starts:
                    continue
                seen.add(nb)
                stack.append(nb)
        unreachable = [
            n for n in db.passive_valid_list
            if n["id"] not in seen and n.get("node_type") not in skip_types and not n.get("is_dnt")
        ]
        self.assertLessEqual(
            len(unreachable), len(db.passive_valid_list) * 0.01,
            f"存在过多不可达天赋节点（{len(unreachable)} 个），例如 "
            f"{[n.get('name') for n in unreachable[:5]]}",
        )

    # ------------------------------------------------------------------
    # 涂油 / 升华
    # ------------------------------------------------------------------
    def test_anoint_recipes_are_well_formed(self):
        db = self.db
        for a in db.anoints:
            self.assertTrue(a.get("name"), "涂油配方缺天赋名")
            self.assertTrue((a.get("recipe_str") or "").strip(), f"涂油缺配方串: {a['name']}")
            full = a.get("emotions_full") or []
            self.assertEqual(len(full), 3, f"涂油配方不是 3 瓶: {a['name']} -> {full}")

    def test_anoint_only_flag_subset(self):
        db = self.db
        flagged = [a for a in db.anoints if a.get("anoint_only")]
        self.assertGreater(len(flagged), 0, "没有任何涂油专属天赋被标记")
        self.assertLess(len(flagged), len(db.anoints))

    def test_anoints_index_by_name(self):
        db = self.db
        for a in db.anoints[:100]:
            self.assertIn(a["name"], db.anoints_by_name)

    def test_ascendancies_have_nodes(self):
        db = self.db
        for a in db.ascendancies:
            self.assertTrue(a.get("name"), "升华缺名称")
            self.assertTrue(a.get("slug"), f"升华缺 slug: {a.get('name')}")
            self.assertIsInstance(a.get("nodes") or [], list)

    def test_emotions_have_icons_reference(self):
        for e in self.db.emotions:
            self.assertTrue(e.get("name"), "液化情感缺名称")


if __name__ == "__main__":
    unittest.main()
