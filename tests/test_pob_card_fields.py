"""Independent, offline tests for the PoB2 build-card field functions."""
from __future__ import annotations

import copy
import re
import sys
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from pob_card_fields import apply, apply_gem_batch, apply_skill_group, fields


def build_xml() -> ET.Element:
    return ET.fromstring("""
<PathOfBuilding2>
  <Build level="87" className="Warrior" customBuild="keep"/>
  <Tree activeSpec="7"><Spec customTree="keep"><Unknown attr="keep"/><Sockets><Socket itemId="1" nodeId="123"/></Sockets></Spec></Tree>
  <Items activeItemSet="2" customItems="keep">
    <Item id="1" customItem="keep">Rarity: RARE
Shared Ring
Iron Ring
+10 to maximum Life</Item>
    <Item id="2">Rarity: NORMAL
Squire Sword
Sword</Item>
    <Item id="3">Rarity: NORMAL
Helmet
Leather Cap</Item>
    <Item id="8">Rarity: NORMAL
Inactive Sword
Sword</Item>
    <ItemSet id="1" title="Inactive player">
      <Slot name="Weapon 1" itemId="8" customSlot="keep"/>
    </ItemSet>
    <ItemSet id="2" title="Active player">
      <Slot name="Weapon 1" itemId="1"/>
      <Slot name="Ring 1" itemId="1"/>
      <Slot name="Helmet" itemId="3"/>
      <Slot name="Jewel 7" itemId="1" socket="unknown-keep"/>
      <Unknown activeSet="keep"/>
    </ItemSet>
    <ItemSet id="3" title="Squire">
      <Slot name="Weapon 1" itemId="2"/>
      <Unknown squire="keep"/>
    </ItemSet>
  </Items>
  <Skills activeSkillSet="2" customSkills="keep">
    <SkillSet id="1" title="Inactive skills">
      <Skill enabled="true"><Gem nameSpec="Wrong Skill" level="1"/></Skill>
    </SkillSet>
    <SkillSet id="2" title="Active skills">
      <Skill enabled="false" label="Disabled group" mainActiveSkill="1" customGroup="keep">
        <Gem nameSpec="Spark" gemId="Spark" level="10" quality="0" enabled="false"/>
        <Gem nameSpec="Added Lightning Damage" skillId="SupportOne" level="8" quality="4" enabled="true"/>
      </Skill>
      <Skill enabled="true" label="First main" mainActiveSkill="1">
        <Gem nameSpec="Fireball" gemId="Fireball" level="20" quality="10" enabled="true" customGem="keep"/>
        <Gem nameSpec="Added Fire Damage" skillId="SupportTwo" level="19" quality="6" enabled="true"/>
      </Skill>
      <Skill enabled="true" label="Second main" mainActiveSkill="1">
        <Gem skillId="IceShard" level="18" quality="2" enabled="true"/>
      </Skill>
      <Skill enabled="false" label="Empty disabled"/>
      <Unknown skillSubtree="keep"/>
    </SkillSet>
  </Skills>
</PathOfBuilding2>
""")


class PobCardFieldsTests(unittest.TestCase):
    def test_shared_mod_ranges_are_only_invalidated_on_the_edited_copy(self):
        root = build_xml()
        original = root.find("Items/Item[@id='1']")
        ET.SubElement(original, 'ModRange', id='1', range='0.5')
        before = ET.tostring(original)
        apply(root, {'kind': 'item', 'slot': 'Ring 1', 'item': original.text})
        self.assertEqual(len(root.findall('Items/Item')), 4)
        apply(root, {'kind': 'item', 'slot': 'Ring 1', 'item': 'Rarity: NORMAL\nGold Ring'})
        self.assertEqual(ET.tostring(original), before)
        self.assertEqual(root.findall('Items/Item')[-1].findall('ModRange'), [])

    def test_fields_active_sets_standard_slots_and_raw_group_indices(self):
        root = build_xml()
        before = ET.tostring(root)
        result = fields(root)
        self.assertEqual(before, ET.tostring(root), "fields must be read-only")
        self.assertEqual(result["level"], 87)
        slot_map = {slot["name"]: slot["item"] for slot in result["slots"]}
        for name in ("Weapon 1 Swap", "Weapon 2 Swap", "Weapon 1 Set 3",
                     "Weapon 2 Set 3", "Flask 1", "Flask 2", "Charm 1",
                     "Charm 2", "Charm 3", "Ring 2", "Belt"):
            self.assertEqual(slot_map[name], "", name)
        for absent in ("Flask 3", "Flask 4", "Flask 5"):
            self.assertNotIn(absent, slot_map)
        self.assertIn("Shared Ring", slot_map["Weapon 1"])
        self.assertIn("Shared Ring", slot_map["Ring 1"])
        self.assertIn("Leather Cap", slot_map["Helmet"])
        self.assertIn("Shared Ring", slot_map["Jewel 7"])
        self.assertEqual(len(slot_map), len(result["slots"]))
        self.assertEqual([g["index"] for g in result["groups"]], [0, 1, 2, 3])
        self.assertEqual([g["enabled"] for g in result["groups"]],
                         [False, True, True, False])
        self.assertEqual(result["groups"][1]["label"], "First main")
        self.assertEqual([g["name"] for g in result["groups"][1]["gems"]],
                         ["Fireball", "Added Fire Damage"])
        self.assertEqual(result["groups"][2]["gems"][0]["name"], "IceShard")
        self.assertEqual(result["groups"][0]["gems"][1]["index"], 1)
        self.assertFalse(result["groups"][0]["gems"][0]["enabled"])
        self.assertEqual([g["display"] for g in result["groups"]],
                         [[], [0, 1], [0], []])

    def test_level_only_changes_level(self):
        root = build_xml()
        items, skills, tree = root.find("Items"), root.find("Skills"), root.find("Tree")
        apply(root, {"kind": "level", "level": 100})
        self.assertEqual(fields(root)["level"], 100)
        self.assertEqual(root.find("Build").get("customBuild"), "keep")
        self.assertIs(root.find("Items"), items)
        self.assertIs(root.find("Skills"), skills)
        self.assertIs(root.find("Tree"), tree)

    def test_shared_item_edit_clones_and_preserves_other_set_and_slot(self):
        for slot_name in ("Weapon 1", "Ring 1"):
            with self.subTest(slot=slot_name):
                root = build_xml()
                old_item = root.find("Items/Item[@id='1']")
                inactive_before = ET.tostring(root.find("Items/ItemSet[@id='1']"))
                squire_before = ET.tostring(root.find("Items/ItemSet[@id='3']"))
                old_text = old_item.text
                other_name = "Ring 1" if slot_name == "Weapon 1" else "Weapon 1"
                apply(root, {"kind": "item", "slot": slot_name,
                             "item": "Rarity: RARE\nReplacement\nIron Ring\n+20 to Strength"})
                target = root.find("Items/ItemSet[@id='2']/Slot[@name='%s']" % slot_name)
                other = root.find("Items/ItemSet[@id='2']/Slot[@name='%s']" % other_name)
                self.assertNotEqual(target.get("itemId"), "1")
                self.assertEqual(other.get("itemId"), "1")
                self.assertEqual(old_item.text, old_text)
                self.assertEqual(len(root.findall("Items/Item")), 5)
                clone = root.find("Items/Item[@id='%s']" % target.get("itemId"))
                self.assertIn("Replacement", clone.text)
                self.assertEqual(clone.get("customItem"), "keep")
                self.assertEqual(ET.tostring(root.find("Items/ItemSet[@id='1']")), inactive_before)
                self.assertEqual(ET.tostring(root.find("Items/ItemSet[@id='3']")), squire_before)
                self.assertEqual(root.find("Items/ItemSet[@id='3']/Slot").get("itemId"), "2")
                result_slots = {slot["name"]: slot["item"] for slot in fields(root)["slots"]}
                self.assertIn("Replacement", result_slots[slot_name])

    def test_unique_item_edit_reuses_id_and_preserves_unknown_attributes(self):
        root = build_xml()
        item = root.find("Items/Item[@id='3']")
        item.set("customUnique", "keep")
        apply(root, {"kind": "item", "slot": "Helmet",
                     "item": "Rarity: MAGIC\nNew Cap\nLeather Cap\n+15 to Evasion"})
        self.assertIs(root.find("Items/Item[@id='3']"), item)
        self.assertEqual(item.get("customUnique"), "keep")
        self.assertIn("+15 to Evasion", item.text)
        self.assertEqual(len(root.findall("Items/Item")), 4)

    def test_unequip_keeps_shared_definition_and_other_set(self):
        root = build_xml()
        item_before = ET.tostring(root.find("Items/Item[@id='1']"))
        squire_before = ET.tostring(root.find("Items/ItemSet[@id='3']"))
        apply(root, {"kind": "item", "slot": "Ring 1", "item": "  \n"})
        self.assertEqual(root.find("Items/ItemSet[@id='2']/Slot[@name='Ring 1']").get("itemId"), "0")
        self.assertEqual(root.find("Items/ItemSet[@id='2']/Slot[@name='Weapon 1']").get("itemId"), "1")
        self.assertEqual(ET.tostring(root.find("Items/Item[@id='1']")), item_before)
        self.assertEqual(ET.tostring(root.find("Items/ItemSet[@id='3']")), squire_before)

    def test_equip_standard_empty_slot_allocates_unused_id(self):
        root = build_xml()
        apply(root, {"kind": "item", "slot": "Charm 3",
                     "item": "Rarity: MAGIC\nLife Flask\nSmall Life Flask"})
        slot = root.find("Items/ItemSet[@id='2']/Slot[@name='Charm 3']")
        self.assertIsNotNone(slot)
        item_id = slot.get("itemId")
        self.assertEqual(item_id, "9")
        self.assertEqual(len(root.findall("Items/Item[@id='9']")), 1)
        slot_map = {slot["name"]: slot["item"] for slot in fields(root)["slots"]}
        self.assertIn("Life Flask", slot_map["Charm 3"])

    def test_gem_edit_disabled_group_and_second_active_group_use_raw_indices(self):
        root = build_xml()
        first_main_before = ET.tostring(root.find("Skills/SkillSet[@id='2']/Skill[2]"))
        inactive_set_before = ET.tostring(root.find("Skills/SkillSet[@id='1']"))
        apply(root, {"kind": "gem", "group": 0, "gem": 1,
                     "level": 12, "quality": 9, "enabled": False})
        gem = root.find("Skills/SkillSet[@id='2']/Skill[1]/Gem[2]")
        self.assertEqual((gem.get("level"), gem.get("quality"), gem.get("enabled")),
                         ("12", "9", "false"))
        self.assertEqual(ET.tostring(root.find("Skills/SkillSet[@id='2']/Skill[2]")), first_main_before)
        self.assertEqual(ET.tostring(root.find("Skills/SkillSet[@id='1']")), inactive_set_before)
        apply(root, {"kind": "gem", "group": 2, "gem": 0,
                     "level": 20, "quality": 20, "enabled": False})
        gem = fields(root)["groups"][2]["gems"][0]
        self.assertEqual((gem["level"], gem["quality"], gem["enabled"]), (20, 20, False))
        self.assertEqual(fields(root)["groups"][1]["gems"][0]["level"], 20)

    def test_skill_catalog_mutations_touch_only_active_set_and_remap_calcs(self):
        root = build_xml()
        root.find('Build').set('mainSkillIndex', '2')
        calcs=ET.SubElement(root, 'Calcs')
        input_node=ET.SubElement(calcs, 'Input', {'name':'skill_number','number':'3'})
        source=ET.tostring(root.find("Items/ItemSet[@id='3']"))
        resolve=lambda key, role: ({'gemId':'VerifiedA','nameSpec':'Alt Active','skillId':'SkillA'}
                                   if role=='active' else
                                   {'gemId':'VerifiedS','nameSpec':'Added Fire I','skillId':'SkillS'})
        apply_skill_group(root, {'kind':'primary_group','group':1}, resolve)
        self.assertEqual(root.find('Build').get('mainSocketGroup'),'2')
        self.assertIsNone(root.find('Build').get('mainSkillIndex'))
        self.assertEqual(input_node.get('number'),'2')
        apply_skill_group(root, {'kind':'add_support','group':1,'id':'s','level':18,'quality':2,'enabled':True}, resolve)
        self.assertEqual(fields(root)['groups'][1]['gems'][-1]['name'],'Added Fire I')
        apply_skill_group(root, {'kind':'replace_gem','group':1,'gem':0,'id':'a','level':20,'quality':0,'enabled':True}, resolve)
        self.assertEqual(fields(root)['groups'][1]['gems'][0]['name'],'Alt Active')
        apply_skill_group(root, {'kind':'remove_group','group':1}, resolve)
        self.assertEqual(root.find('Build').get('mainSocketGroup'),'1')
        self.assertEqual(input_node.get('number'),'1')
        self.assertEqual(ET.tostring(root.find("Items/ItemSet[@id='3']")),source)

    def test_gem_change_batch_is_atomic_when_later_entry_is_invalid(self):
        root=build_xml();before=ET.tostring(root)
        operations=[{'kind':'gem','group':1,'gem':0,'level':23,'quality':2,'enabled':True},
                    {'kind':'gem','group':99,'gem':0,'level':20,'quality':0,'enabled':True}]
        with self.assertRaises(ValueError):
            apply_gem_batch(root,operations)
        self.assertEqual(ET.tostring(root),before)

    def test_main_group_remaps_when_an_earlier_group_is_deleted(self):
        root=build_xml();build=root.find('Build');build.set('mainSocketGroup','3')
        cs=ET.SubElement(root,'Calcs');calc=ET.SubElement(cs,'Input',{'name':'skill_number','number':'2'})
        resolve=lambda *_:{'gemId':'x','nameSpec':'X','skillId':'X'}
        apply_skill_group(root,{'kind':'remove_group','group':0},resolve)
        self.assertEqual(build.get('mainSocketGroup'),'2')
        self.assertEqual(calc.get('number'),'2')
        self.assertEqual([g['index'] for g in fields(root)['groups']],[0,1,2])

    def test_disabled_and_protected_groups_keep_raw_identity_when_selected_main(self):
        root=build_xml();build=root.find('Build');build.set('mainSkillIndex','2')
        protected=copy.deepcopy(root.find("Skills/SkillSet[@id='2']/Skill[@enabled='false']"))
        apply_skill_group(root,{'kind':'primary_group','group':0},lambda *_:{})
        self.assertEqual(build.get('mainSocketGroup'),'1')
        self.assertIsNone(build.get('mainSkillIndex'))
        current=root.find("Skills/SkillSet[@id='2']/Skill[@enabled='false']")
        self.assertEqual(ET.tostring(protected),ET.tostring(current))

    def test_unknown_attributes_and_unedited_subtrees_survive(self):
        root = build_xml()
        tree_before = ET.tostring(root.find("Tree"))
        unknown_item_set = ET.tostring(root.find("Items/ItemSet[@id='2']/Unknown"))
        unknown_skill_set = ET.tostring(root.find("Skills/SkillSet[@id='2']/Unknown"))
        apply(root, {"kind": "gem", "group": 1, "gem": 0,
                     "level": 21, "quality": 12, "enabled": True})
        gem = root.find("Skills/SkillSet[@id='2']/Skill[2]/Gem")
        self.assertEqual(gem.get("customGem"), "keep")
        self.assertEqual(root.find("Skills").get("customSkills"), "keep")
        self.assertEqual(ET.tostring(root.find("Tree")), tree_before)
        self.assertEqual(ET.tostring(root.find("Items/ItemSet[@id='2']/Unknown")), unknown_item_set)
        self.assertEqual(ET.tostring(root.find("Skills/SkillSet[@id='2']/Unknown")), unknown_skill_set)

    def test_display_indices_match_parse_card_selection_rules(self):
        root = ET.fromstring("""
<PathOfBuilding2><Build level="90"/><Items/><Skills>
  <Skill><Gem nameSpec="Main" gemId="Main"/>
    <Gem nameSpec="Hidden Active" gemId="OtherActive"/>
    <Gem nameSpec="Disabled Support" skillId="SupportOff" enabled="false"/>
    <Gem nameSpec="Shown Support" skillId="SupportOn"/></Skill>
  <Skill><Gem nameSpec="First Active" gemId="First"/>
    <Gem nameSpec="Second Active" gemId="Second"/>
    <Gem nameSpec="Support" skillId="Support"/></Skill>
  <Skill><Gem nameSpec="Only Support A" skillId="SupportA"/>
    <Gem nameSpec="Only Support B" skillId="SupportB"/></Skill>
  <Skill><Gem nameSpec="Summon Squire" gemId="Squire"/>
    <Gem nameSpec="Squire Active" gemId="SquireActive"/>
    <Gem nameSpec="Squire Support" skillId="SquireSupport"/></Skill>
  <Skill enabled="false"><Gem nameSpec="Disabled Group"/></Skill>
  <Skill><Gem nameSpec="Disabled Gem" enabled="false"/></Skill>
</Skills></PathOfBuilding2>
""")
        groups = fields(root)["groups"]
        self.assertEqual([group["display"] for group in groups],
                         [[0, 3], [0, 2], [0, 1], [0, 1, 2], [], []])

    def test_flat_items_and_skills_are_read_and_edited_in_parent(self):
        root = ET.fromstring("""
<PathOfBuilding2><Build level="42"/>
  <Tree><Spec><Sockets><Socket itemId="1" nodeId="99"/></Sockets></Spec></Tree>
  <Items><Item id="1" customItem="keep">Rarity: RARE
Shared Jewel
Sapphire Ring</Item><Slot name="Jewel 7" itemId="1"/></Items>
  <Skills><Skill enabled="true"><Gem nameSpec="Spark" level="20"/></Skill></Skills>
</PathOfBuilding2>
""")
        result = fields(root)
        self.assertIn("Shared Jewel", {s["name"]: s["item"] for s in result["slots"]}["Jewel 7"])
        self.assertEqual(result["groups"][0]["display"], [0])
        socket_before = ET.tostring(root.find("Tree/Spec/Sockets/Socket"))
        apply(root, {"kind": "item", "slot": "Jewel 7",
                     "item": "Rarity: RARE\nReplacement Jewel\nSapphire Ring\n+10 to Intelligence"})
        self.assertEqual(root.find("Items/Slot[@name='Jewel 7']").get("itemId"), "2")
        self.assertIn("Shared Jewel", root.find("Items/Item[@id='1']").text)
        self.assertEqual(root.find("Items/Item[@id='2']").get("customItem"), "keep")
        self.assertEqual(ET.tostring(root.find("Tree/Spec/Sockets/Socket")), socket_before)
        apply(root, {"kind": "gem", "group": 0, "gem": 0,
                     "level": 100, "quality": 100, "enabled": False})
        self.assertEqual(fields(root)["groups"][0]["display"], [])
        self.assertEqual(fields(root)["groups"][0]["gems"][0]["level"], 100)

    def test_missing_items_or_skills_still_returns_browsable_card(self):
        root = ET.fromstring("<PathOfBuilding2><Build level='20'/></PathOfBuilding2>")
        result = fields(root)
        self.assertEqual(result["level"], 20)
        self.assertEqual(result["groups"], [])
        self.assertEqual([slot["name"] for slot in result["slots"]][-5:],
                         ["Flask 1", "Flask 2", "Charm 1", "Charm 2", "Charm 3"])
        self.assertTrue(all(slot["item"] == "" for slot in result["slots"]))
        apply(root, {"kind": "level", "level": 21})
        before = ET.tostring(root)
        with self.assertRaises(ValueError):
            apply(root, {"kind": "item", "slot": "Helmet", "item": "Rarity: NORMAL\nCap"})
        self.assertEqual(ET.tostring(root), before)
        with self.assertRaises(ValueError):
            apply(root, {"kind": "gem", "group": 0, "gem": 0,
                         "level": 20, "quality": 0, "enabled": True})
        self.assertEqual(ET.tostring(root), before)

    def test_existing_nonstandard_flask_slots_are_preserved(self):
        root = build_xml()
        ET.SubElement(root.find("Items/ItemSet[@id='2']"), "Slot",
                      {"name": "Flask 5", "itemId": "0"})
        slot_names = [slot["name"] for slot in fields(root)["slots"]]
        self.assertIn("Flask 5", slot_names)
        self.assertNotIn("Flask 3", slot_names)
        self.assertNotIn("Flask 4", slot_names)

    def test_new_item_id_does_not_bind_dangling_tree_socket(self):
        root = build_xml()
        ET.SubElement(root.find("Tree/Spec/Sockets"), "Socket",
                      {"itemId": "9", "nodeId": "dangling"})
        apply(root, {"kind": "item", "slot": "Charm 1",
                     "item": "Rarity: MAGIC\nCharm\nCharm"})
        self.assertEqual(root.find("Items/ItemSet[@id='2']/Slot[@name='Charm 1']").get("itemId"), "10")
        self.assertEqual(root.find("Tree/Spec/Sockets/Socket[@nodeId='dangling']").get("itemId"), "9")
        self.assertIsNone(root.find("Items/Item[@id='9']"))

    def test_gem_level_and_quality_accept_100_and_reject_101(self):
        root = build_xml()
        apply(root, {"kind": "gem", "group": 1, "gem": 0,
                     "level": 100, "quality": 100, "enabled": True})
        gem = fields(root)["groups"][1]["gems"][0]
        self.assertEqual((gem["level"], gem["quality"]), (100, 100))
        for attribute in ("level", "quality"):
            with self.subTest(attribute=attribute):
                root = build_xml()
                root.find("Skills/SkillSet[@id='2']/Skill[2]/Gem").set(attribute, "101")
                with self.assertRaises(ValueError):
                    fields(root)
        for operation in (
            {"kind": "gem", "group": 1, "gem": 0, "level": 101, "quality": 0, "enabled": True},
            {"kind": "gem", "group": 1, "gem": 0, "level": 20, "quality": 101, "enabled": True},
        ):
            root = build_xml()
            before = ET.tostring(root)
            with self.assertRaises(ValueError):
                apply(root, operation)
            self.assertEqual(ET.tostring(root), before)

    def test_invalid_operations_are_bilingual_and_atomic(self):
        operations = [
            None,
            {"kind": "unknown"},
            {"kind": "level", "level": True},
            {"kind": "level", "level": 0},
            {"kind": "level", "level": 101},
            {"kind": "level", "level": 50, "extra": 1},
            {"kind": "item", "slot": "weapon 1", "item": "Rarity: NORMAL\nSword"},
            {"kind": "item", "slot": "Weapon 1", "item": 3},
            {"kind": "item", "slot": "Weapon 1", "item": "not an item"},
            {"kind": "item", "slot": "Weapon 1", "item": "Rarity: NORMAL"},
            {"kind": "item", "slot": "Weapon 1", "item": "Rarity: NORMAL\nA\nRarity: RARE\nB"},
            {"kind": "item", "slot": "Weapon 1", "item": "Rarity: NORMAL\nBad\x00Item"},
            {"kind": "gem", "group": True, "gem": 0, "level": 20, "quality": 0, "enabled": True},
            {"kind": "gem", "group": 99, "gem": 0, "level": 20, "quality": 0, "enabled": True},
            {"kind": "gem", "group": 1, "gem": 99, "level": 20, "quality": 0, "enabled": True},
            {"kind": "gem", "group": 1, "gem": 0, "level": 0, "quality": 0, "enabled": True},
            {"kind": "gem", "group": 1, "gem": 0, "level": 101, "quality": 0, "enabled": True},
            {"kind": "gem", "group": 1, "gem": 0, "level": 20, "quality": -1, "enabled": True},
            {"kind": "gem", "group": 1, "gem": 0, "level": 20, "quality": 101, "enabled": True},
            {"kind": "gem", "group": 1, "gem": 0, "level": 20, "quality": 0, "enabled": 1},
        ]
        for operation in operations:
            with self.subTest(operation=operation):
                root = build_xml()
                before = ET.tostring(root)
                with self.assertRaises(ValueError) as caught:
                    apply(root, operation)
                english, chinese = str(caught.exception).split(" / ", 1)
                self.assertTrue(english)
                self.assertRegex(chinese, r"[\u4e00-\u9fff]")
                self.assertEqual(ET.tostring(root), before)

    def test_malformed_or_ambiguous_documents_are_rejected(self):
        malformed = [
            lambda r: setattr(r, "tag", "NotPoB"),
            lambda r: r.find("Items").set("activeItemSet", "99"),
            lambda r: r.find("Skills").set("activeSkillSet", "99"),
            lambda r: r.find("Items").append(ET.Element("ItemSet", {"id": "2"})),
            lambda r: r.find("Skills").append(ET.Element("SkillSet", {"id": "2"})),
            lambda r: r.find("Items/ItemSet[@id='2']").append(ET.Element("Slot", {"name": "Weapon 1", "itemId": "0"})),
            lambda r: r.find("Items/ItemSet[@id='2']/Slot").set("itemId", "404"),
            lambda r: r.find("Build").set("level", "101"),
            lambda r: r.find("Build").set("level", "1.5"),
            lambda r: r.find("Skills/SkillSet[@id='2']/Skill").set("enabled", "maybe"),
            lambda r: r.find("Skills/SkillSet[@id='2']/Skill/Gem").set("level", "-1"),
            lambda r: (
                r.find("Skills/SkillSet[@id='2']/Skill/Gem").attrib.pop("nameSpec"),
                r.find("Skills/SkillSet[@id='2']/Skill/Gem").attrib.pop("gemId"),
            ),
        ]
        for index, mutate in enumerate(malformed):
            with self.subTest(case=index):
                root = build_xml()
                mutate(root)
                before = ET.tostring(root)
                with self.assertRaises(ValueError) as caught:
                    fields(root)
                self.assertRegex(str(caught.exception), r"[\u4e00-\u9fff]")
                self.assertEqual(ET.tostring(root), before)

    def test_item_with_unknown_child_is_rejected_before_clone_mutation(self):
        root = build_xml()
        root.find("Items/Item[@id='1']").append(ET.Element("Unknown"))
        before = ET.tostring(root)
        with self.assertRaises(ValueError):
            apply(root, {"kind": "item", "slot": "Weapon 1",
                         "item": "Rarity: NORMAL\nSword"})
        self.assertEqual(ET.tostring(root), before)

    def test_dangling_item_reference_rejected_during_apply(self):
        root = build_xml()
        root.find("Items/ItemSet[@id='2']/Slot").set("itemId", "404")
        before = ET.tostring(root)
        with self.assertRaises(ValueError):
            apply(root, {"kind": "item", "slot": "Weapon 1",
                         "item": "Rarity: NORMAL\nSword"})
        self.assertEqual(ET.tostring(root), before)

    def test_invalid_root_apply_is_value_error(self):
        with self.assertRaises(ValueError):
            apply(ET.Element("Wrong"), {"kind": "level", "level": 50})


if __name__ == "__main__":
    unittest.main()
