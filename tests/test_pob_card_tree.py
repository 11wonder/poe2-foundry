import base64
import copy
import sys
import unittest
import zlib
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from tests import fixtures
from pob_card_tree import apply_tree

get_db = fixtures.get_db


def official():
    encoded = (ROOT / "examples" / "ritualist-94.txt").read_text(encoding="utf-8").strip()
    raw = zlib.decompress(base64.urlsafe_b64decode(encoded + "=" * (-len(encoded) % 4)))
    return ET.fromstring(raw)


def spec_of(root):
    tree = root.find("Tree")
    return tree.findall("Spec")[int(tree.get("activeSpec")) - 1]


def allocated(spec):
    result = set((spec.get("nodes") or "").split(","))
    for number in (1, 2, 3):
        element = spec.find("WeaponSet%d" % number)
        if element is not None:
            result.update((element.get("nodes") or "").split(","))
    result.discard("")
    return result


def plan_from(root, db):
    spec = spec_of(root)
    ids = allocated(spec)
    choices = {}
    attr_override = spec.find("Overrides/AttributeOverride")
    if attr_override is not None:
        for attr in ("str", "dex", "int"):
            for node_id in (attr_override.get(attr + "Nodes") or "").split(","):
                if node_id:
                    choices[node_id] = attr
    weapons = {number: ([node_id for node_id in (spec.find("WeaponSet%d" % number).get("nodes") or "").split(",") if node_id]
                        if spec.find("WeaponSet%d" % number) is not None else []) for number in (1, 2, 3)}
    weapon_ids = {node_id for values in weapons.values() for node_id in values if node_id}
    class_start = db.passive_class_starts["Huntress"]
    ascendancy = db.passive_ascendancy_starts["Ritualist(仪式行者)"]
    return {
        "app": "poe2-foundry", "kind": "passive-build", "version": 1,
        "name": "Ritualist 94", "class": "Huntress(女猎人)",
        "class_key": "Huntress", "class_start": class_start,
        "ascendancy": "Ritualist(仪式行者)", "ascendancy_start": ascendancy,
        "passives": sorted((node_id for node_id in ids - weapon_ids - {ascendancy, class_start}
                            if not db.passive_nodes[node_id].get("ascendancy")), key=int),
        "ascendancy_passives": sorted((node_id for node_id in ids if db.passive_nodes[node_id].get("ascendancy")), key=int),
        "weapon_set_1": weapons[1], "weapon_set_2": weapons[2], "weapon_set_3": weapons[3],
        "attr_choices": choices, "jewel_radii": {}, "anoint": "",
    }


class ApplyTreeTests(unittest.TestCase):
    def assertUnsafe(self, root, plan, pattern):
        before = ET.tostring(root)
        with self.assertRaisesRegex(ValueError, pattern):
            apply_tree(root, plan, get_db())
        self.assertEqual(ET.tostring(root), before)

    def test_official_round_trip_preserves_specs_sockets_and_equipment(self):
        root = official()
        db = get_db()
        plan = plan_from(root, db)
        tree = root.find("Tree")
        other = copy.deepcopy(spec_of(root))
        other.set("nodes", other.get("nodes") + ",61409")
        other.set("treeVersion", "1_0")
        tree.append(other)
        tree.set("activeSpec", "2")
        before_other = ET.tostring(tree.findall("Spec")[0])
        before = {tag: ET.tostring(root.find(tag)) for tag in ("Build", "Items", "Skills", "Calcs", "Config", "Notes")}
        before_sockets = ET.tostring(spec_of(root).find("Sockets"))
        before_overrides = ET.tostring(spec_of(root).find("Overrides/VariantOverride"))
        summary = apply_tree(root, plan, db)
        self.assertEqual(summary, {"active_spec": 2, "tree_version": "1_0", "nodes": 143,
                                   "weapon_sets": {"1": 0, "2": 6, "3": 0}, "attr_choices": 47})
        self.assertEqual(ET.tostring(tree.findall("Spec")[0]), before_other)
        self.assertEqual({tag: ET.tostring(root.find(tag)) for tag in before}, before)
        self.assertEqual(ET.tostring(spec_of(root).find("Sockets")), before_sockets)
        self.assertEqual(ET.tostring(spec_of(root).find("Overrides/VariantOverride")), before_overrides)
        self.assertIsNone(spec_of(root).find("URL"))
        self.assertEqual(allocated(spec_of(root)), allocated(official().find("Tree/Spec")))

    def test_official_import_without_attr_choices_preserves_all_143_nodes(self):
        root = official()
        plan = plan_from(root, get_db())
        # Match normalizeImportedTreeObj -> applyTreeBuild: starts are not in lists,
        # WeaponSet2 is filtered out of passives, and imported codes may omit `at`.
        plan.pop("attr_choices")
        plan.pop("jewel_radii")
        plan.pop("anoint")
        before = spec_of(root).find("Overrides/AttributeOverride").attrib.copy()
        summary = apply_tree(root, plan, get_db())
        spec = spec_of(root)
        self.assertEqual(summary["nodes"], 143)
        self.assertEqual(summary["attr_choices"], 47)
        self.assertEqual(spec.find("Overrides/AttributeOverride").attrib, before)
        self.assertEqual(len(spec.get("nodes").split(",")), 143)
        self.assertIn(plan["class_start"], spec.get("nodes").split(","))
        self.assertIn(plan["ascendancy_start"], spec.get("nodes").split(","))
        self.assertTrue(set(plan["weapon_set_2"]).issubset(spec.get("nodes").split(",")))

    def test_real_official_import_tree_build_round_trip_keeps_everything(self):
        from build_diagnosis import import_build_for_diagnosis
        from web_ui import get_db as get_web_db

        root = official()
        db = get_web_db("zh")
        result = import_build_for_diagnosis(
            (ROOT / "examples" / "ritualist-94.txt").read_text(encoding="utf-8").strip(),
            db, save=False)
        plan = result["snapshot"]["tree_build"]
        spec = spec_of(root)
        before_nodes = set(spec.get("nodes").split(","))
        before_attrs = spec.find("Overrides/AttributeOverride").attrib.copy()
        before_sockets = ET.tostring(spec.find("Sockets"))
        self.assertNotIn("attr_choices", plan)
        summary = apply_tree(root, plan, db)
        self.assertEqual(summary["nodes"], 143)
        self.assertEqual(summary["attr_choices"], 47)
        self.assertEqual(set(spec.get("nodes").split(",")), before_nodes)
        self.assertEqual(spec.find("Overrides/AttributeOverride").attrib, before_attrs)
        self.assertEqual(ET.tostring(spec.find("Sockets")), before_sockets)

    def test_unknown_original_node_and_cross_weapon_duplicate_are_rejected(self):
        root = official()
        plan = plan_from(root, get_db())
        spec_of(root).find("WeaponSet2").set("nodes", "999999999")
        self.assertUnsafe(root, plan, "unknown node in current")
        root = official()
        plan = plan_from(root, get_db())
        plan["weapon_set_1"] = [plan["weapon_set_2"][0]]
        self.assertUnsafe(root, plan, "repeated across weapon sets")

    def test_all_three_weapon_sets_and_attributes_are_written(self):
        root = official()
        plan = plan_from(root, get_db())
        moved = plan["weapon_set_2"]
        plan["passives"] = [nid for nid in plan["passives"] if nid not in moved]
        plan["weapon_set_1"], plan["weapon_set_2"], plan["weapon_set_3"] = moved[:2], moved[2:4], moved[4:]
        apply_tree(root, plan, get_db())
        spec = spec_of(root)
        for number, expected in enumerate((moved[:2], moved[2:4], moved[4:]), 1):
            self.assertEqual(spec.find("WeaponSet%d" % number).get("nodes").split(","), expected)
        override = spec.find("Overrides/AttributeOverride")
        self.assertEqual(override.get("strNodes").split(",")[0], "1140")
        self.assertEqual(override.get("dexNodes").split(",")[0], "10909")
        self.assertEqual(override.get("intNodes").split(",")[0], "3446")

    def test_attribute_choices_replace_preserve_and_drop_with_nodes(self):
        root = official()
        plan = plan_from(root, get_db())
        plan["attr_choices"]["1140"] = "dex"
        apply_tree(root, plan, get_db())
        override = spec_of(root).find("Overrides/AttributeOverride")
        self.assertNotIn("1140", override.get("strNodes").split(","))
        self.assertIn("1140", override.get("dexNodes").split(","))
        # An imported planner commonly omits attr_choices entirely: preserve the rest.
        plan = plan_from(root, get_db())
        plan.pop("attr_choices")
        apply_tree(root, plan, get_db())
        override = spec_of(root).find("Overrides/AttributeOverride")
        self.assertIn("1140", override.get("dexNodes").split(","))
        self.assertIn("10909", override.get("dexNodes").split(","))
        # Removing the node itself removes its stale choice, not other choices.
        plan["passives"].remove("1140")
        apply_tree(root, plan, get_db())
        override = spec_of(root).find("Overrides/AttributeOverride")
        self.assertNotIn("1140", override.get("dexNodes").split(","))
        self.assertIn("10909", override.get("dexNodes").split(","))
        self.assertIsNotNone(spec_of(root).find("Overrides/VariantOverride"))

    def test_cross_ascendancy_and_invalid_plan_version_are_rejected(self):
        root = official()
        db = get_db()
        plan = plan_from(root, db)
        plan["ascendancy_passives"].append(db.passive_ascendancy_starts["Deadeye(锐眼)"])
        self.assertUnsafe(root, plan, "cross-ascendancy")
        plan = plan_from(root, db)
        plan["version"] = 2
        self.assertUnsafe(root, plan, "plan version")

    def test_unsafe_plans_fail_without_partial_mutation(self):
        changes = [
            lambda p: p.update(jewel_radii={"24912": {"enabled": True, "size": "small"}}),
            lambda p: p.update(anoint="7855"),
            lambda p: p["passives"].append("999999999"),
            lambda p: p.update({"class": "Witch", "class_start": "54447"}),
            lambda p: p.update(ascendancy="Deadeye", ascendancy_start="40721"),
            lambda p: p.update(attr_choices={"24912": "str"}),
            lambda p: p.update(attr_choices={"1140": "chaos"}),
        ]
        for change in changes:
            with self.subTest(change=changes.index(change)):
                root = official()
                plan = plan_from(root, get_db())
                change(plan)
                self.assertUnsafe(root, plan, "Unsafe tree write-back")

    def test_old_tree_unknown_active_spec_and_occupied_socket_removal_are_rejected(self):
        root = official()
        plan = plan_from(root, get_db())
        spec = spec_of(root)
        spec.set("treeVersion", "0_9")
        self.assertUnsafe(root, plan, "tree version")
        spec.set("treeVersion", "1_0")
        root.find("Tree").set("activeSpec", "99")
        self.assertUnsafe(root, plan, "activeSpec")
        root.find("Tree").set("activeSpec", "1")
        plan["passives"].remove("24912")
        self.assertUnsafe(root, plan, "socket")

    def test_missing_optional_weapon_sets_and_radii_are_accepted(self):
        root = official()
        plan = plan_from(root, get_db())
        for key in ("jewel_radii", "anoint", "weapon_set_1", "weapon_set_2", "weapon_set_3"):
            plan.pop(key)
        apply_tree(root, plan, get_db())
        self.assertTrue(all(not (spec_of(root).find("WeaponSet%d" % number).get("nodes") or "")
                            if spec_of(root).find("WeaponSet%d" % number) is not None else True
                            for number in (1, 2, 3)))


if __name__ == "__main__":
    unittest.main()
