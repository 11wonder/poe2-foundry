import hashlib
import io
import json
from pathlib import Path
import tempfile
import unittest
import urllib.error
from unittest.mock import patch
import xml.etree.ElementTree as ET

import build_affixes
import build_diagnosis as bd
import pob_card_fields
import updater


class ImportRegressionTests(unittest.TestCase):
    def test_mjolner_keeps_active_and_support_positions(self):
        xml = """<PathOfBuilding2><Build level="90"/><Items/><Skills>
        <Skill source="Item:1"><Gem nameSpec="Thundergod's Wrath"/>
        <Gem nameSpec="Disabled" enabled="false"/>
        <Gem nameSpec="Spark" level="19" quality="12"/>
        <Gem nameSpec="Arcane Tempo" skillId="SupportCastSpeed"/>
        <Gem nameSpec="Chain" skillId="SupportChain"/></Skill>
        </Skills></PathOfBuilding2>"""
        for name in ("Thundergod's Wrath", "雷霆神祇之怒"):
            source = xml.replace("Thundergod's Wrath", name)
            skill = bd.parse_pob_xml(source)["skills"][0]
            self.assertEqual([(g["name"], g["is_support"]) for g in skill["supports"]],
                             [("Spark", False), ("Arcane Tempo", True), ("Chain", True)])
            self.assertEqual(skill["supports"][0]["level"], 19)
            self.assertEqual(pob_card_fields.fields(ET.fromstring(source))["groups"][0]["display"], [0, 2, 3, 4])

    def test_every_unique_granted_skill_preserves_socket_order(self):
        from equipment_data import records
        for path in ("uniques/poe2_uniques.jsonl", "en/uniques/poe2_uniques.jsonl"):
            seen = set()
            for item in records(path):
                for grant in item.get("granted_skills") or []:
                    seen.add(item["slug"])
                    for attrs in ({"source": "Item:9:" + item["name"]}, {}):
                        with self.subTest(path=path, item=item["slug"], grant=grant["name"], attrs=attrs):
                            root = ET.fromstring('<PathOfBuilding2><Build level="90"/><Items/><Skills/></PathOfBuilding2>')
                            group = ET.SubElement(root.find("Skills"), "Skill", attrs)
                            ET.SubElement(group, "Gem", nameSpec=grant["name"])
                            ET.SubElement(group, "Gem", nameSpec="Disabled", enabled="false")
                            ET.SubElement(group, "Gem", nameSpec="Spark", level="19", quality="12")
                            ET.SubElement(group, "Gem", nameSpec="Chain", skillId="SupportChain")
                            ET.SubElement(group, "Gem", nameSpec="Arc")
                            ET.SubElement(group, "Gem", nameSpec="Tempo", gemId="SupportGemCastSpeed")
                            skill = bd.parse_pob_xml(ET.tostring(root, encoding="unicode"))["skills"][0]
                            self.assertEqual(skill["name"], grant["name"])
                            self.assertEqual([(g["name"], g["is_support"]) for g in skill["supports"]],
                                             [("Spark", False), ("Chain", True), ("Arc", False), ("Tempo", True)])
                            card = pob_card_fields.fields(root)["groups"][0]
                            self.assertEqual(card["display"], [0, 2, 3, 4, 5])
                            if attrs:
                                self.assertTrue(card["protected"])
            self.assertGreaterEqual(len(seen), 166)

    def test_unknown_item_skill_and_non_item_sources(self):
        for attrs, expected in [({"source": "Item"}, [0, 1, 2]), ({"sourceItem": "7"}, [0, 1, 2]),
                                ({"source": "Item:4:Unknown"}, [0, 1, 2]), ({"source": "Tree:4"}, [0, 2])]:
            root = ET.fromstring("""<PathOfBuilding2><Build level="90"/><Items/><Skills>
                <Skill><Gem nameSpec="Unknown"/><Gem nameSpec="Spark"/>
                <Gem nameSpec="Chain" skillId="SupportChain"/></Skill></Skills></PathOfBuilding2>""")
            root.find(".//Skill").attrib.update(attrs)
            self.assertEqual(pob_card_fields.fields(root)["groups"][0]["display"], expected)
            skill = bd.parse_pob_xml(ET.tostring(root, encoding="unicode"))["skills"][0]
            self.assertEqual(len(skill["supports"]), len(expected) - 1)

    def test_saved_unique_jewel_replaces_base_icon_without_mutating_save(self):
        import web_ui
        base = "/base-images/Jewels_DiamondJewel.webp"
        jewel = {"name": "Pale Sovereign's Demand", "rarity": "Unique", "icon": base}
        original = {"snapshot": {"jewels": [jewel, dict(jewel, rarity="Rare")]}}
        db = web_ui.get_db("zh")
        result = bd.localize_build_record(original, db)["snapshot"]["jewels"]
        self.assertEqual(result[0]["db_name"], "苍白王谕")
        self.assertEqual(result[0]["icon"], "/unique-images/Pale_Sovereigns_Demand.webp")
        self.assertEqual(result[1]["icon"], base)
        self.assertEqual(jewel["icon"], base)

    def test_selected_affinities(self):
        item = bd._parse_pob_item_text("""Rarity: UNIQUE
Pale Sovereign's Demand
Diamond
Selected Variant Group: 1=2
Selected Variant Group: 2=3
Selected Variant Group: 3=4
Variant: Lesser Molten Affinity
Variant: Lesser Agility Affinity
Variant: Moderate Alacrity Affinity
Variant: No Greater Affinity
Implicits: 0
{variant:1}{group:1}Grants Lesser Molten Affinity
{variant:2}{group:1}Grants Lesser Agility Affinity""")
        self.assertEqual(item["explicits"], ["Grants Lesser Agility Affinity", "Grants Moderate Alacrity Affinity"])
        self.assertEqual(build_affixes.details(item)["explicits"][0]["name"], "低阶灵巧亲和")

    def test_bilingual_affinities(self):
        self.assertEqual(len(build_affixes._affinities()), 194)
        jewel = {"name": "苍白王谕", "mods": ["获得 中阶迅捷亲和", "获得 高阶强袭亲和", "unknown"]}
        rows = build_affixes.details(jewel, True)["explicits"]
        self.assertEqual(rows[0]["name"], "Moderate Alacrity Affinity")
        self.assertTrue(rows[1]["pattern"])
        self.assertIsNone(rows[2])


class UpdateNetworkTests(unittest.TestCase):
    def test_public_retry_and_official_asset_fallback(self):
        class Response(io.BytesIO):
            headers = {}
        name = "PoE2-Foundry-v1.0.1-all-in-one.zip"
        asset = {"id": 42, "name": name, "size": 4,
                 "browser_download_url": f"https://github.com/{updater.GITHUB_REPO}/releases/download/v1.0.1/{name}",
                 "digest": "sha256:" + hashlib.sha256(b"good").hexdigest()}
        responses = [urllib.error.HTTPError("api", 401, "expired", {}, io.BytesIO()),
                     Response(json.dumps({"tag_name": "v1.0.1", "assets": [asset]}).encode()),
                     TimeoutError(), Response(b"good")]
        with patch.dict("os.environ", {"GITHUB_TOKEN": "expired"}), tempfile.TemporaryDirectory() as directory, \
                patch("urllib.request.urlopen", side_effect=responses) as fetch:
            info = updater._fetch_from_github_api("1.0.0", 1)
            dest = Path(directory) / "package.zip"
            updater._download_with_fallback(info, dest, lambda _: None)
            self.assertEqual(dest.read_bytes(), b"good")
            calls = [call.args[0] for call in fetch.call_args_list]
            self.assertTrue(calls[-1].full_url.endswith("/releases/assets/42"))
            self.assertFalse(any(req.has_header("Authorization") for req in calls[1:]))
