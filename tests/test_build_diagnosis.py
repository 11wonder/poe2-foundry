"""Unit tests for build_diagnosis.py (offline, zero network calls)."""

import base64
import unittest
import zlib

import build_diagnosis as bd


SAMPLE_POB_XML = """<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding>
  <Build level="92" className="Warrior" ascendClassName="Titan" characterName="TestTitan">
    <PlayerStat stat="Life" value="3400"/>
    <PlayerStat stat="EnergyShield" value="200"/>
    <PlayerStat stat="Mana" value="450"/>
    <PlayerStat stat="Spirit" value="100"/>
    <PlayerStat stat="FireResist" value="75"/>
    <PlayerStat stat="ColdResist" value="62"/>
    <PlayerStat stat="LightningResist" value="75"/>
    <PlayerStat stat="ChaosResist" value="-10"/>
    <PlayerStat stat="Armour" value="12000"/>
    <PlayerStat stat="TotalDPS" value="250000"/>
    <PlayerStat stat="TotalEHP" value="28000"/>
  </Build>
  <Items activeItemSet="1">
    <Item id="1">
Rarity: UNIQUE
Thunderstep
Studded Boots
Item Level: 82
Implicits: 1
+20% Movement Speed
Grants Skill: Level 8 Thunderous Leap
    </Item>
    <Item id="2">
Rarity: RARE
Test Amulet
Amber Amulet
Item Level: 80
Implicits: 1
+25 to Strength
{enchant}Allocates Relentless
+80 to maximum Life
    </Item>
    <ItemSet id="1">
      <Slot name="Boots" itemId="1"/>
      <Slot name="Amulet" itemId="2"/>
    </ItemSet>
  </Items>
  <Skills activeSkillSet="1">
    <SkillSet id="1">
      <Skill enabled="true">
        <Gem nameSpec="Rolling Slam" level="20" quality="20" enabled="true"/>
        <Gem nameSpec="Brutality Support" gemId="SupportGemBrutality" level="20" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Tree activeSpec="1">
    <Spec nodes="47175,12345"/>
  </Tree>
</PathOfBuilding>
"""


def _encode_pob(xml_str: str) -> str:
    return base64.urlsafe_b64encode(zlib.compress(xml_str.encode("utf-8"))).decode("ascii")


class TestBuildDiagnosis(unittest.TestCase):
    def test_detect_wegame_share_url(self):
        url = "https://www.wegame.com.cn/helper/poe2/#/share/L4nFQl5AhKg_Rlx04ft8yCkK-BsxjblUImxuw-mwHaT5120FY00x-T6VW26cPHKO"
        d = bd.detect_source(url)
        self.assertEqual(d["kind"], "wegame")
        self.assertEqual(d["share_code"], "L4nFQl5AhKg_Rlx04ft8yCkK-BsxjblUImxuw-mwHaT5120FY00x-T6VW26cPHKO")

    def test_detect_poe_ninja_builds_character_url(self):
        url = (
            "https://poe.ninja/zh-tw/poe2/builds/conquerorsofwraeclast/character/"
            "God_Snowman-5987/%E4%B8%8A%E6%B5%B7%E8%AD%9A%E8%A9%A0%E9%BA%9F"
            "#i=0&search=items%3DThunderstep%252CHeadhunter%26class%3DTitan"
        )
        d = bd.detect_source(url)
        self.assertEqual(d["kind"], "poe_ninja_character")
        self.assertEqual(d["subtype"], "builds")
        self.assertEqual(d["league"], "conquerorsofwraeclast")
        self.assertEqual(d["account"], "God_Snowman-5987")
        self.assertEqual(d["character"], "上海譚詠麟")

    def test_detect_poe_ninja_profile_character_url(self):
        url = (
            "https://poe.ninja/zh-tw/poe2/profile/wonderofyou-9586/"
            "conquerorsofwraeclast/character/%E6%99%AE%E6%8B%89%E9%A1%BF%E6%A1%91%E5%85%8B%E6%96%AF%E4%B8%B6"
        )
        d = bd.detect_source(url)
        self.assertEqual(d["kind"], "poe_ninja_character")
        self.assertEqual(d["subtype"], "profile")
        self.assertEqual(d["account"], "wonderofyou-9586")
        self.assertEqual(d["league"], "conquerorsofwraeclast")
        self.assertEqual(d["character"], "普拉顿桑克斯丶")

    def test_detect_pobbin_and_pob_code(self):
        d = bd.detect_source("https://pobb.in/AbCd1234")
        self.assertEqual(d["kind"], "pobbin")
        self.assertEqual(d["code_id"], "AbCd1234")

        code = _encode_pob(SAMPLE_POB_XML)
        d2 = bd.detect_source(code)
        self.assertEqual(d2["kind"], "pob_code")

    def test_parse_pob_and_precheck(self):
        code = _encode_pob(SAMPLE_POB_XML)
        snap = bd.parse_pob_code(code)
        self.assertEqual(snap["character"]["name"], "TestTitan")
        self.assertEqual(snap["character"]["level"], 92)
        self.assertEqual(snap["stats"]["cold_res"], 62)
        self.assertEqual(snap["stats"]["chaos_res"], -10)
        self.assertEqual(len(snap["items"]), 2)
        self.assertEqual(len(snap["skills"]), 1)
        self.assertEqual(snap["skills"][0]["name"], "Rolling Slam")
        self.assertEqual(snap["skills"][0]["supports"][0]["name"], "Brutality Support")

        # Run precheck
        snap["passives_summary"] = {"total_allocated": 100, "ascendancy_allocated": 6, "anoint": "Relentless"}
        checks = bd.precheck_build(snap, lang="zh")
        severities = {c["category"]: c["severity"] for c in checks}
        self.assertEqual(severities["元素抗性"], "error")
        self.assertEqual(severities["混沌抗性"], "error")
        self.assertEqual(severities["升华点数"], "warn")
        self.assertEqual(severities["项链涂油"], "ok")

        prompt = bd.format_diagnosis_prompt(snap, checks, goal="防暴毙", lang="zh")
        self.assertIn("TestTitan", prompt)
        self.assertIn("Rolling Slam", prompt)
        self.assertIn("冰 62%", prompt)

    def test_clean_wegame_text(self):
        raw = "[Attack|攻击]附加 21 - 33 基础[Fire|火焰]伤害"
        self.assertEqual(bd.clean_wegame_text(raw), "攻击附加 21 - 33 基础火焰伤害")

    def test_parse_weapon_sets_1_2_3(self):
        xml_ws3 = """<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding>
  <Build level="95" className="Duelist" ascendClassName="Master at Arms" characterName="MasterTest"/>
  <Items activeItemSet="1"><ItemSet id="1"/></Items>
  <Skills activeSkillSet="1"><SkillSet id="1"/></Skills>
  <Tree activeSpec="1">
    <Spec nodes="1001,1002">
      <WeaponSet1 nodes="2001,2002"/>
      <WeaponSet2 nodes="3001"/>
      <WeaponSet3 nodes="4001,4002,4003"/>
    </Spec>
  </Tree>
</PathOfBuilding>
"""
        snap = bd.parse_pob_code(_encode_pob(xml_ws3))
        self.assertEqual(snap["weapon_set_1_hashes"], ["2001", "2002"])
        self.assertEqual(snap["weapon_set_2_hashes"], ["3001"])
        self.assertEqual(snap["weapon_set_3_hashes"], ["4001", "4002", "4003"])
        self.assertIn("4003", snap["passive_hashes"])

    def test_full_llm_formatter_and_multi_build_injection(self):
        snap_a = bd.parse_pob_code(_encode_pob(SAMPLE_POB_XML))
        snap_a["passives_summary"] = {
            "total_allocated": 2,
            "ascendancy_allocated": 0,
            "weapon_set_1_count": 0,
            "weapon_set_2_count": 0,
            "weapon_set_3_count": 0,
            "keystones": [],
            "jewel_sockets": [],
            "notables": [{"id": "12345", "name": "核心A", "stats": ["+20% 最大生命"]}],
            "set1_notables": [],
            "set2_notables": [],
            "set3_notables": [],
            "ascendancy_nodes": [],
            "anoint": "Relentless",
        }
        fake_db = type("FakeDB", (), {
            "passive_nodes": {
                "47175": {"stats": ["+10 力量", "+5% 最大生命"]},
                "12345": {"stats": ["+15 力量", "+20% 最大生命"]},
            }
        })()
        full_txt = bd.format_full_build_for_llm({"snapshot": snap_a}, db=fake_db, lang="zh", index=1)
        self.assertIn("[导入角色 #1] TestTitan", full_txt)
        full_with_note = bd.format_full_build_for_llm({"snapshot": snap_a, "note": "榜一双锤"}, db=fake_db, lang="zh", index=1)
        self.assertIn("[导入角色 #1] 备注:榜一双锤（原名:TestTitan", full_with_note)
        self.assertIn("+80 to maximum Life", full_txt)
        self.assertIn("Grants Skill: Level 8 Thunderous Leap", full_txt)
        self.assertIn("+25 力量 (×2)", full_txt)
        self.assertIn("+25% 最大生命 (×2)", full_txt)

        # Test multi-turn injection & deduplication with monkeypatched get_saved_build
        orig_get = bd.get_saved_build
        try:
            store = {
                "bid_a": {"id": "bid_a", "snapshot": snap_a},
                "bid_b": {"id": "bid_b", "snapshot": {**snap_a, "character": {**snap_a["character"], "name": "BuildB"}}},
            }
            bd.get_saved_build = lambda bid, db=None: store.get(bid)
            msgs = [
                {"role": "user", "content": "对比两个BD", "build_ids": ["bid_a", "bid_b"]},
                {"role": "assistant", "content": "好的"},
                {"role": "user", "content": "再看A的鞋子", "build_ids": ["bid_a"]},
            ]
            out = bd.inject_builds_into_messages(msgs, db=fake_db, lang="zh")
            self.assertEqual(len(out), 3)
            self.assertNotIn("build_ids", out[0])
            self.assertNotIn("build_ids", out[2])
            self.assertIn("[导入角色 #1] TestTitan", out[0]["content"])
            self.assertIn("[导入角色 #2] BuildB", out[0]["content"])
            self.assertIn("前文已提供的角色：TestTitan", out[2]["content"])
        finally:
            bd.get_saved_build = orig_get

    def test_planner_tree_sync_formatter_and_tool(self):
        import json
        import tempfile
        from pathlib import Path
        from agent_demo import dispatch_tool, get_tools
        from multi_agent import EXPERT_META

        self.assertIn("get_planner_tree", EXPERT_META["passive"]["tools"])
        self.assertTrue(any(t["function"]["name"] == "get_planner_tree" for t in get_tools("zh")))
        self.assertTrue(any(t["function"]["name"] == "get_planner_tree" for t in get_tools("en")))

        fake_db = type("FakeDB", (), {
            "lang": "zh",
            "passive_nodes": {
                "100": {"id": "100", "name": "Jewel Socket(珠宝插槽)", "node_type": "珠宝插槽", "is_jewel_socket": True, "stats": [], "x": 0.0, "y": 0.0},
                "200": {"id": "200", "name": "Ring Notable(环形大点)", "node_type": "核心天赋", "is_notable": True, "stats": ["+20% 攻击速度"], "x": 750.0, "y": 0.0},
                "201": {"id": "201", "name": "Avail Notable(圈内可选大点)", "node_type": "核心天赋", "is_notable": True, "stats": ["+30% 暴击伤害"], "x": 0.0, "y": 760.0},
                "300": {"id": "300", "name": "Attribute(能力)", "node_type": "小天赋", "stats": ["任何能力值+5"], "x": 100.0, "y": 0.0},
                "400": {"id": "400", "name": "Iron Reflexes(霸体)", "node_type": "基石天赋", "is_keystone": True, "stats": ["所有闪避转化为护甲"], "x": 2000.0, "y": 0.0},
                "500": {"id": "500", "name": "WS3 Notable(三号武器大点)", "node_type": "核心天赋", "is_notable": True, "stats": ["+25% 武器伤害"], "x": 3000.0, "y": 0.0},
            },
        })()

        sample_tree = {
            "name": "测试方案A",
            "class": "Duelist(决斗者)",
            "class_key": "Duelist",
            "class_start": "1",
            "ascendancy": "Master at Arms(武器大师)",
            "passives": ["100", "200", "300", "400"],
            "ascendancy_passives": [],
            "weapon_set_1": [],
            "weapon_set_2": [],
            "weapon_set_3": ["500"],
            "attr_choices": {"300": "dex"},
            "jewel_radii": {"100": {"size": "ring_medium", "color": "#56CCF2", "enabled": True}},
            "anoint": "",
        }

        orig_path = bd.PLANNER_TREE_STATE_PATH
        orig_mem = bd._LIVE_PLANNER_TREE
        try:
            with tempfile.TemporaryDirectory() as td:
                bd.PLANNER_TREE_STATE_PATH = Path(td) / "planner_tree_state.json"
                bd._LIVE_PLANNER_TREE = None
                bd.save_live_planner_tree(sample_tree)

                # Option C: dispatch_tool("get_planner_tree")
                raw_res = dispatch_tool(fake_db, "get_planner_tree", {})
                res = json.loads(raw_res)
                self.assertTrue(res["has_tree"])
                self.assertEqual(res["points_spent"], 5)  # 4 shared + 1 ws3
                self.assertEqual(res["active_jewel_radii"], 1)
                md = res["summary_markdown"]
                self.assertIn("测试方案A", md)
                self.assertIn("受控蜕变·中环", md)
                self.assertIn("Ring Notable(环形大点)", md)
                self.assertIn("Avail Notable(圈内可选大点)", md)
                self.assertIn("WS3 Notable(三号武器大点)", md)
                self.assertIn("敏捷 +5", md)

                # Option A: inject_trees_into_messages + dedup
                msgs = [
                    {"role": "user", "content": "优化天赋", "attached_trees": [sample_tree]},
                    {"role": "assistant", "content": "建议如下"},
                    {"role": "user", "content": "再看看珠宝圈", "attached_trees": [sample_tree]},
                ]
                injected = bd.inject_trees_into_messages(msgs, db=fake_db, lang="zh")
                self.assertNotIn("attached_trees", injected[0])
                self.assertIn("[导入天赋方案 #1] 测试方案A", injected[0]["content"])
                self.assertIn("前文已提供的天赋方案：测试方案A", injected[2]["content"])
        finally:
            bd.PLANNER_TREE_STATE_PATH = orig_path
            bd._LIVE_PLANNER_TREE = orig_mem

    def test_edit_planner_tree_graph_operations(self):
        import json
        import tempfile
        from pathlib import Path
        from agent_demo import dispatch_tool, get_tools
        from multi_agent import EXPERT_META

        self.assertIn("edit_planner_tree", EXPERT_META["passive"]["tools"])
        self.assertTrue(any(t["function"]["name"] == "edit_planner_tree" for t in get_tools("zh")))
        self.assertTrue(any(t["function"]["name"] == "edit_planner_tree" for t in get_tools("en")))

        # Build a tiny connected graph:
        # Start(1) -- s1(2) -- s2(3) -- OldNotable(4)
        #    \-- s3(5) -- NewNotable(6)
        #    \-- Jewel(7, x=0,y=0)    RemoteNotable(8, x=750,y=0, disconnected!)
        fake_db = type("FakeDB", (), {
            "lang": "zh",
            "passive_nodes": {
                "1": {"id": "1", "name": "Start", "node_type": "职业起点", "stats": [], "neighbors": ["2", "5", "7"], "x": 0.0, "y": 0.0},
                "2": {"id": "2", "name": "Attribute(能力)", "node_type": "小天赋", "stats": ["任何能力值+5"], "neighbors": ["1", "3"], "x": 50.0, "y": 0.0},
                "3": {"id": "3", "name": "SmallA", "node_type": "小天赋", "stats": ["+5% 伤害"], "neighbors": ["2", "4"], "x": 100.0, "y": 0.0},
                "4": {"id": "4", "name": "OldNotable(旧大点)", "node_type": "核心天赋", "is_notable": True, "stats": ["+15% 伤害"], "neighbors": ["3"], "x": 150.0, "y": 0.0},
                "5": {"id": "5", "name": "Attribute(能力)", "node_type": "小天赋", "stats": ["任何能力值+5"], "neighbors": ["1", "6"], "x": 0.0, "y": 50.0},
                "6": {"id": "6", "name": "NewNotable(新大点)", "node_type": "核心天赋", "is_notable": True, "stats": ["+30% 暴击"], "neighbors": ["5"], "x": 0.0, "y": 100.0},
                "7": {"id": "7", "name": "Jewel Socket(珠宝插槽)", "node_type": "珠宝插槽", "is_jewel_socket": True, "stats": [], "neighbors": ["1"], "x": 0.0, "y": 0.0},
                "8": {"id": "8", "name": "RemoteNotable(隔空大点)", "node_type": "核心天赋", "is_notable": True, "stats": ["+20% 攻速"], "neighbors": [], "x": 750.0, "y": 0.0},
            },
        })()

        initial_tree = {
            "name": "原始构筑",
            "class": "Warrior",
            "class_key": "Warrior",
            "class_start": "1",
            "ascendancy": "",
            "passives": ["2", "3", "4", "7"],
            "ascendancy_passives": [],
            "weapon_set_1": [],
            "weapon_set_2": [],
            "weapon_set_3": [],
            "attr_choices": {},
            "jewel_radii": {},
            "anoint": "",
        }

        orig_path = bd.PLANNER_TREE_STATE_PATH
        orig_mem = bd._LIVE_PLANNER_TREE
        try:
            with tempfile.TemporaryDirectory() as td:
                bd.PLANNER_TREE_STATE_PATH = Path(td) / "planner_tree_state.json"
                bd._LIVE_PLANNER_TREE = None
                bd.save_live_planner_tree(initial_tree)

                # 1. Remove OldNotable (should auto-trim dead-end smalls 2 & 3!) + add NewNotable (adds 5 & 6) + set default_attr='str'
                res1 = json.loads(dispatch_tool(fake_db, "edit_planner_tree", {
                    "remove_targets": ["旧大点"],
                    "add_targets": ["新大点"],
                    "default_attr": "str",
                }))
                self.assertTrue(res1["ok"])
                self.assertEqual(res1["points_before"], 4)
                self.assertEqual(res1["points_after"], 3)  # 7, 5, 6
                self.assertEqual(set(res1["updated_tree"]["passives"]), {"5", "6", "7"})
                self.assertEqual(res1["updated_tree"]["attr_choices"].get("5"), "str")

                # 2. Place Controlled Metamorphosis ring_medium on Jewel #7 and remotely allocate disconnected node #8!
                res2 = json.loads(dispatch_tool(fake_db, "edit_planner_tree", {
                    "set_jewels": [{"node": "7", "size": "ring_medium"}],
                    "add_targets": ["隔空大点"],
                }))
                self.assertTrue(res2["ok"])
                self.assertEqual(set(res2["updated_tree"]["passives"]), {"5", "6", "7", "8"})
                self.assertEqual(res2["updated_tree"]["jewel_radii"]["7"]["size"], "ring_medium")

                # 3. Remove jewel ring -> remote-only node #8 must be auto-pruned!
                res3 = json.loads(dispatch_tool(fake_db, "edit_planner_tree", {
                    "remove_jewels": ["7"],
                }))
                self.assertTrue(res3["ok"])
                self.assertEqual(set(res3["updated_tree"]["passives"]), {"5", "6", "7"})
        finally:
            bd.PLANNER_TREE_STATE_PATH = orig_path
            bd._LIVE_PLANNER_TREE = orig_mem


if __name__ == "__main__":
    unittest.main()
