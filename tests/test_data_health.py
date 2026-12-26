"""数据自检器自身的测试。

重点不是「现在的数据没问题」（那由 test_knowledge_base 保证），而是
**注入一种坏数据，检查器必须报出对应的 error**——否则自检就是个摆设。
"""
from __future__ import annotations

import contextlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import data_health  # noqa: E402


def make_mod(**overrides):
    mod = {
        "category": "戒指",
        "category_group": "饰品",
        "category_slug": "Rings",
        "source": "基础",
        "source_key": "normal",
        "affix_type": "前缀",
        "name": "+生命",
        "level": 1,
        "text": "+(5—8) 生命上限",
        "mod_family": ["Life"],
        "tags": ["生命"],
        "weight": 1000,
    }
    mod.update(overrides)
    return mod


def make_node(node_id, node_type="小天赋", neighbors=None, name="小点", stats=None):
    return {
        "id": node_id,
        "name": name,
        "node_type": node_type,
        "neighbors": list(neighbors or []),
        "stats": stats or [],
    }


class FakeDB:
    """只带 run_checks 需要的那几个属性的最小替身。"""

    def __init__(self, **overrides):
        self.mods = [make_mod()]
        self.categories = ["戒指"]
        self.groups = ["饰品"]
        self.sources = ["基础"]
        self.uniques = [{"name": "测试暗金", "slug": "test_unique", "explicit_mods": []}]
        self.unique_tags = {}
        self.skills = [{
            "slug": "test_skill",
            "name": "测试技能",
            "icon_file": "",
            "level_effect": {"headers": ["等级", "伤害"], "rows": [["1", "10"]]},
        }]
        self.keywords = [{"name": "生命", "description": "生命值", "aliases": ["生命", "HP"]}]
        self.keywords_by_alias = {
            "生命": self.keywords[0],
            "HP": self.keywords[0],
        }
        start = make_node("1", node_type="职业起点", neighbors=["2"], name="游侠")
        self.passive_nodes = {
            "1": start,
            "2": make_node("2", neighbors=["1"], name="闪避"),
        }
        self.passive_class_starts = {"游侠": "1"}
        self.passive_valid_list = list(self.passive_nodes.values())
        self.anoints = [{
            "name": "测试涂油",
            "recipe_str": "稀溶液A + 稀溶液B + 稀溶液C",
            "emotions_full": ["稀溶液A", "稀溶液B", "稀溶液C"],
            "emotions_short": ["A", "B", "C"],
        }]
        self.anoints_by_name = {a["name"]: a for a in self.anoints}
        self.ascendancies = [{"name": "测试升华", "slug": "test_asc", "node_count": 1, "nodes": [{"stats": ["测试"]}]}]
        self.emotions = [{"name": "稀溶液A"}]
        self.spectres = [{"slug": "Vaal_Guard", "name": "瓦尔军卫", "spectre_spirit": "50", "spectre_spirit_min": 50, "tame_spirit": ""}]
        self.__dict__.update(overrides)


def codes(issues):
    return {i.code for i in issues}


def errors(issues):
    return [i for i in issues if i.level == data_health.ERROR]


class CheckerTests(unittest.TestCase):
    def test_clean_minimal_db_has_no_errors(self):
        issues = data_health.run_checks(FakeDB())
        self.assertEqual(errors(issues), [], "\n".join(str(i) for i in errors(issues)))
        # 规模不足只应该是 warn，不该把自检判死
        self.assertTrue(all(i.level == data_health.WARN for i in issues))

    # ------------------------------------------------------------------
    # 词缀
    # ------------------------------------------------------------------
    def test_missing_mod_field(self):
        broken = make_mod()
        del broken["weight"]
        issues = data_health.check_mods(FakeDB(mods=[broken]))
        self.assertIn("mod.required_fields", codes(issues))
        self.assertTrue(errors(issues))

    def test_empty_mod_text(self):
        issues = data_health.check_mods(FakeDB(mods=[make_mod(text="   ")]))
        self.assertIn("mod.empty_text", codes(issues))

    def test_weight_not_numeric(self):
        issues = data_health.check_mods(FakeDB(mods=[make_mod(weight="很多")]))
        self.assertIn("mod.weight_not_numeric", codes(issues))

    def test_unknown_category(self):
        issues = data_health.check_mods(FakeDB(mods=[make_mod(category="不存在的分类")]))
        self.assertIn("mod.category_unknown", codes(issues))

    # ------------------------------------------------------------------
    # 暗金
    # ------------------------------------------------------------------
    def test_duplicate_unique_slug(self):
        db = FakeDB(uniques=[
            {"name": "A", "slug": "same"},
            {"name": "B", "slug": "same"},
        ])
        self.assertIn("unique.duplicate_slug", codes(data_health.check_uniques(db)))

    def test_unique_missing_identity(self):
        db = FakeDB(uniques=[{"name": "", "slug": "x"}, {"name": "只有名字"}])
        self.assertIn("unique.missing_identity", codes(data_health.check_uniques(db)))

    def test_orphan_custom_tag(self):
        db = FakeDB(unique_tags={"not_a_slug": ["伤害"]})
        self.assertIn("unique.tag_orphan", codes(data_health.check_uniques(db)))

    # ------------------------------------------------------------------
    # 技能
    # ------------------------------------------------------------------
    def test_ragged_level_table(self):
        db = FakeDB(skills=[{
            "slug": "s1",
            "name": "坏表",
            "level_effect": {"headers": ["等级", "伤害", "魔力"], "rows": [["1", "10"]]},
        }])
        self.assertIn("skill.level_table_ragged", codes(data_health.check_skills(db)))

    def test_duplicate_skill_slug(self):
        db = FakeDB(skills=[{"slug": "dup"}, {"slug": "dup"}])
        self.assertIn("skill.duplicate_slug", codes(data_health.check_skills(db)))

    # ------------------------------------------------------------------
    # 机制词典
    # ------------------------------------------------------------------
    def test_keyword_incomplete(self):
        db = FakeDB(keywords=[{"name": "只有名字"}], keywords_by_alias={"只有名字": {"name": "只有名字"}})
        self.assertIn("keyword.incomplete", codes(data_health.check_keywords(db)))

    def test_alias_index_inconsistent(self):
        db = FakeDB(keywords_by_alias={"鬼别名": {"name": "生命", "aliases": ["生命"]}})
        self.assertIn("keyword.alias_index_inconsistent", codes(data_health.check_keywords(db)))

    def test_alias_index_empty(self):
        db = FakeDB(keywords_by_alias={})
        self.assertIn("keyword.alias_index_empty", codes(data_health.check_keywords(db)))

    # ------------------------------------------------------------------
    # 天赋树
    # ------------------------------------------------------------------
    def test_dangling_neighbor(self):
        db = FakeDB(passive_nodes={
            "1": make_node("1", node_type="职业起点", neighbors=["2"], name="游侠"),
            "2": make_node("2", neighbors=["1", "999"], name="闪避"),  # 999 不存在
        })
        db.passive_valid_list = list(db.passive_nodes.values())
        issues = data_health.check_passive_tree(db)
        self.assertIn("passive.dangling_neighbor", codes(issues))
        self.assertTrue(errors(issues))

    def test_node_id_mismatch(self):
        db = FakeDB(passive_nodes={
            "1": make_node("1", node_type="职业起点", neighbors=["2"], name="游侠"),
            "2": make_node("wrong_id", neighbors=["1"]),
        }, passive_valid_list=[])
        self.assertIn("passive.node_id_mismatch", codes(data_health.check_passive_tree(db)))

    def test_class_start_invalid(self):
        db = FakeDB(passive_class_starts={"游侠": "nope"})
        self.assertIn("passive.class_start_invalid", codes(data_health.check_passive_tree(db)))

    def test_missing_class_starts(self):
        db = FakeDB(passive_class_starts={})
        self.assertIn("passive.class_start_missing", codes(data_health.check_passive_tree(db)))

    def test_unreachable_is_error_above_tolerance(self):
        nodes = {
            "1": make_node("1", node_type="职业起点", neighbors=["2"], name="游侠"),
            "2": make_node("2", neighbors=["1"], name="连着的点"),
        }
        for i in range(30):
            nodes[str(100 + i)] = make_node(str(100 + i), name=f"孤岛{i}")
        db = FakeDB(passive_nodes=nodes, passive_valid_list=list(nodes.values()))
        issues = data_health.check_passive_tree(db)
        self.assertIn("passive.unreachable", codes(issues))
        self.assertTrue(
            any(i.code == "passive.unreachable" and i.level == data_health.ERROR for i in issues)
        )

    def test_few_unreachable_is_only_warn(self):
        """1 个孤点混在 120 个正常节点里，占比低于 1%，只该报警告。"""
        nodes = {"1": make_node("1", node_type="职业起点", neighbors=["2"], name="游侠")}
        previous = "1"
        for i in range(2, 122):
            nodes[str(i)] = make_node(str(i), neighbors=[previous], name=f"点{i}")
            nodes[previous]["neighbors"].append(str(i))
            previous = str(i)
        nodes["999"] = make_node("999", name="孤点")

        db = FakeDB(passive_nodes=nodes, passive_valid_list=list(nodes.values()))
        issues = data_health.check_passive_tree(db)
        unreachable = [i for i in issues if i.code == "passive.unreachable"]
        self.assertTrue(unreachable, "孤立节点没有被发现")
        self.assertEqual(unreachable[0].level, data_health.WARN)

    # ------------------------------------------------------------------
    # 涂油 / 升华 / 情感
    # ------------------------------------------------------------------
    def test_anoint_bad_recipe(self):
        db = FakeDB(anoints=[
            {"name": "两瓶", "recipe_str": "A + B", "emotions_full": ["A", "B"]},
            {"name": "空配方", "recipe_str": "", "emotions_full": ["A", "B", "C"]},
        ])
        db.anoints_by_name = {a["name"]: a for a in db.anoints}
        self.assertIn("anoint.bad_recipe", codes(data_health.check_anoints(db)))

    def test_ascendancy_incomplete(self):
        db = FakeDB(ascendancies=[{"name": "只有名字"}])
        self.assertIn("ascendancy.incomplete", codes(data_health.check_ascendancies(db)))

    def test_empty_ascendancy_and_missing_choice_effects(self):
        for nodes in ([], [{"stats": []}]):
            db = FakeDB(ascendancies=[dict(name="a", slug="a", node_count=len(nodes), nodes=nodes)])
            self.assertIn("ascendancy.incomplete", codes(data_health.check_ascendancies(db)))

    def test_emotion_incomplete(self):
        db = FakeDB(emotions=[{"name": ""}])
        self.assertIn("emotion.incomplete", codes(data_health.check_emotions(db)))

    def test_spectre_all_missing_spirit_is_error(self):
        db = FakeDB(spectres=[{"slug": "Hatchling", "name": "幼雏", "spectre_spirit": "", "tame_spirit": "9.3%"}])
        self.assertIn("spectre.no_spirit_data", codes(data_health.check_spectres(db)))

    def test_spectre_duplicate_slug(self):
        db = FakeDB(spectres=[
            {"slug": "Dup", "name": "A", "spectre_spirit": "50", "spectre_spirit_min": 50},
            {"slug": "Dup", "name": "B", "spectre_spirit": "50", "spectre_spirit_min": 50},
        ])
        self.assertIn("spectre.duplicate_slug", codes(data_health.check_spectres(db)))

    # ------------------------------------------------------------------
    # 资源落地
    # ------------------------------------------------------------------
    def test_missing_icons_are_error_when_widespread(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "output" / "skills" / "icons").mkdir(parents=True)
            db = FakeDB(skills=[{"slug": "s1", "name": "技能", "icon_file": "missing.webp"}])
            issues = data_health.check_assets(db, root)
        self.assertIn("asset.skill_icon_missing", codes(issues))
        self.assertEqual(issues[0].level, data_health.ERROR)

    def test_missing_icons_are_warn_when_rare(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            icon_dir = root / "output" / "skills" / "icons"
            icon_dir.mkdir(parents=True)
            skills = []
            for i in range(40):
                name = f"ok{i}.webp"
                (icon_dir / name).write_bytes(b"x")
                skills.append({"slug": f"s{i}", "name": f"技能{i}", "icon_file": name})
            skills.append({"slug": "bad", "name": "缺图", "icon_file": "missing.webp"})
            issues = data_health.check_assets(FakeDB(skills=skills), root)
        self.assertEqual(len(issues), 1)
        self.assertEqual(issues[0].level, data_health.WARN)

    def test_assets_skipped_without_root(self):
        self.assertEqual(data_health.check_assets(FakeDB(), None), [])


class CliTests(unittest.TestCase):
    def run_cli(self, argv, db):
        out = io.StringIO()
        with mock.patch.object(data_health, "load_database", return_value=db), \
                contextlib.redirect_stdout(out):
            code = data_health.main(argv)
        return code, out.getvalue()

    def test_exit_zero_when_clean(self):
        code, output = self.run_cli(["--quiet"], FakeDB())
        self.assertEqual(code, 0)
        self.assertIn("通过", output)

    def test_exit_one_when_error(self):
        broken = make_mod()
        del broken["weight"]
        code, output = self.run_cli(["--quiet"], FakeDB(mods=[broken]))
        self.assertEqual(code, 1)
        self.assertIn("未通过", output)

    def test_exit_two_when_data_unreadable(self):
        stderr = io.StringIO()
        with mock.patch.object(data_health, "load_database", side_effect=FileNotFoundError("缺文件")), \
                contextlib.redirect_stderr(stderr):
            code = data_health.main([])
        self.assertEqual(code, 2)
        self.assertIn("无法加载离线库", stderr.getvalue())

    def test_json_output_is_machine_readable(self):
        code, output = self.run_cli(["--json"], FakeDB())
        payload = json.loads(output)
        self.assertEqual(code, 0)
        self.assertTrue(payload["ok"])
        self.assertIsInstance(payload["issues"], list)

    def test_report_lists_errors_before_warnings(self):
        mods = [make_mod(weight="x")]
        db = FakeDB(mods=mods)
        issues = data_health.run_checks(db)
        report = data_health.format_report(db, issues)
        self.assertIn("个 error", report)
        first_error = report.find("[error]")
        first_warn = report.find("[warn]")
        self.assertGreaterEqual(first_error, 0)
        if first_warn >= 0:
            self.assertLess(first_error, first_warn, "report 应把 error 排在 warn 前面")


if __name__ == "__main__":
    unittest.main()
