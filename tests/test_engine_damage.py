"""Real PoB2 regressions for skill-linked and minion damage attribution."""
import unittest

import pob_adapter
from tools.install_pob2 import FIXTURE


def skill_xml(name):
    return FIXTURE.replace(
        "<Skills/>",
        f'<Skills><Skill enabled="true"><Gem nameSpec="{name}" level="10" '
        'quality="0" enabled="true"/></Skill></Skills>',
    )


def multi_skill_xml(names, main_active=1):
    gems = "".join(
        f'<Gem nameSpec="{name}" level="10" quality="0" enabled="true"/>'
        for name in names
    )
    return FIXTURE.replace(
        '<Build level="10"', '<Build mainSocketGroup="1" level="10"'
    ).replace(
        "<Skills/>",
        f'<Skills><Skill enabled="true" mainActiveSkill="{main_active}">'
        f"{gems}</Skill></Skills>",
    )


@unittest.skipUnless(pob_adapter.status()["available"], "local PoB2 v0.26.0 bridge is unavailable")
class EngineDamageTests(unittest.TestCase):
    def calculate(self, name):
        result = pob_adapter.compare({"buildXml": skill_xml(name), "verify": True})
        self.assertTrue(result["verification"]["roundTrip"])
        return result["baseline"]

    def test_missing_skill_does_not_fall_back_to_unarmed_damage(self):
        baseline = self.calculate("NotARealSkill")
        self.assertIs(baseline["skillLinked"], False)
        self.assertNotIn("CombinedDPS", baseline["stats"])

    def test_fireball_has_positive_player_damage(self):
        baseline = self.calculate("Fireball")
        self.assertIs(baseline["skillLinked"], True)
        self.assertGreater(baseline["stats"]["CombinedDPS"], 0)

    def test_swap_set_is_reported_with_normalized_weapon_slot(self):
        items = '''<Item id="1">\nRarity: NORMAL\nWithered Wand\n</Item>
          <Item id="2">\nRarity: NORMAL\nWithered Wand\n</Item>
          <ItemSet id="1" weaponSet="2"><Slot name="Weapon 1" itemId="1"/>
          <Slot name="Weapon 1 Swap" itemId="2"/></ItemSet>'''
        xml = skill_xml('Fireball').replace('<ItemSet id="1"/>', items)
        result = pob_adapter.compare({'buildXml':xml,'verify':True})
        self.assertTrue(result['verification']['roundTrip'])
        self.assertEqual(result['baseline']['weaponSet'],2)
        self.assertEqual(result['baseline']['equipped']['Weapon 1'],'2')

    def test_skeletal_sniper_damage_belongs_to_minion(self):
        baseline = self.calculate("Skeletal Sniper")
        self.assertIs(baseline["skillLinked"], True)
        self.assertEqual(baseline["stats"]["CombinedDPS"], 0)
        self.assertGreater(baseline["minion"]["combinedDPS"], 0)

    def test_two_missing_skills_are_not_the_same_skill(self):
        result = pob_adapter.compare({
            "buildXml": skill_xml("NotARealSkill"),
            "candidateXml": skill_xml("AlsoNotARealSkill"),
        })
        self.assertIs(result["sameSkill"], False)

    def assert_effects(self, baseline, expected):
        self.assertEqual(
            [(row["index"], row["name"], row["id"]) for row in baseline["effects"]["1"]],
            expected,
        )

    def test_dual_active_skill_effects_and_selected_index(self):
        names = ["Fireball", "Spark"]
        expected = [(1, "Fireball", "FireballPlayer"), (2, "Spark", "SparkPlayer")]
        result = pob_adapter.compare({
            "buildXml": multi_skill_xml(names, main_active=1),
            "candidateXml": multi_skill_xml(names, main_active=2),
        })
        self.assertEqual(result["baseline"]["skill"], "Fireball")
        self.assertEqual(result["baseline"]["activeEffectIndex"], 1)
        self.assertEqual(result["candidate"]["skill"], "Spark")
        self.assertEqual(result["candidate"]["activeEffectIndex"], 2)
        self.assert_effects(result["baseline"], expected)
        self.assertIs(result["sameSkill"], False)

    def test_trigger_group_effects_and_selected_index(self):
        names = ["Cast on Critical", "Fireball"]
        expected = [
            (1, "Cast on Critical", "MetaCastOnCritPlayer"),
            (2, "Fireball", "FireballPlayer"),
        ]
        result = pob_adapter.compare({
            "buildXml": multi_skill_xml(names, main_active=1),
            "candidateXml": multi_skill_xml(names, main_active=2),
        })
        self.assertEqual(result["baseline"]["skill"], "Cast on Critical")
        self.assertEqual(result["baseline"]["activeEffectIndex"], 1)
        self.assertEqual(result["candidate"]["skill"], "Fireball")
        self.assertEqual(result["candidate"]["activeEffectIndex"], 2)
        self.assert_effects(result["baseline"], expected)
        self.assertIs(result["sameSkill"], False)

    def test_out_of_range_effect_falls_back_without_round_trip_match(self):
        result = pob_adapter.compare({
            "buildXml": multi_skill_xml(["Fireball", "Spark"], main_active=99),
            "verify": True,
        })
        self.assertEqual(result["baseline"]["activeEffectIndex"], 2)
        self.assertIs(result["verification"]["roundTrip"], False)
        self.assertIs(result["verification"]["requestedEffectMatched"], False)


if __name__ == "__main__":
    unittest.main()
