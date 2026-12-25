"""Official 1.0.1 Ritualist example: decoding and real-engine round-trip checks."""
from __future__ import annotations

import base64
from pathlib import Path
import unittest
import zlib

import pob_adapter

ROOT = Path(__file__).resolve().parents[1]
EXAMPLE = ROOT / "examples" / "ritualist-94.txt"


def decode_example() -> str:
    """Decode the tracked PoB2 text export entirely in memory."""
    encoded = EXAMPLE.read_text(encoding="utf-8").strip()
    padded = encoded + "=" * (-len(encoded) % 4)
    return zlib.decompress(base64.urlsafe_b64decode(padded)).decode("utf-8")


class OfficialExampleDecodeTests(unittest.TestCase):
    def test_official_example_decodes_to_expected_build(self):
        xml = decode_example()
        self.assertGreater(len(xml), 40000)
        self.assertIn("<PathOfBuilding2", xml)
        self.assertIn('level="94"', xml)
        self.assertIn("Temporal Chains", xml)
        self.assertIn('mainSocketGroup="13"', xml)
        self.assertIn("Ritualist", xml)


@unittest.skipUnless(pob_adapter.status()["available"], "local PoB2 v0.26.0 bridge is unavailable")
class OfficialExampleEngineTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.result = pob_adapter.compare({"buildXml": decode_example(), "verify": True})

    def test_engine_and_character_identity(self):
        self.assertEqual(self.result["version"], "0.26.0")
        baseline = self.result["baseline"]
        self.assertEqual(baseline["level"], 94)
        self.assertEqual(baseline["classId"], 8)
        self.assertEqual(baseline["ascendClassId"], 3)
        self.assertEqual(baseline["treeVersion"], "1_0")

    def test_requested_skill_gems_and_passives_resolve(self):
        baseline = self.result["baseline"]
        self.assertEqual(baseline["group"], 13)
        self.assertEqual(baseline["skill"], "Temporal Chains")
        self.assertIs(baseline["skillLinked"], True)
        verification = self.result["verification"]
        self.assertIs(verification["requestedEffectMatched"], True)
        self.assertEqual(len(verification["allocated"]), 127)
        self.assertEqual(len(verification["gems"]), 29)
        self.assertEqual(
            verification["gems"]["13:1"],
            "Metadata/Items/Gems/SkillGemTemporalChains",
        )
        self.assertEqual(
            verification["gems"]["13:2"],
            "Metadata/Items/Gems/SupportGemHeightenedCurse",
        )

    def test_serialization_round_trip_has_no_stat_drift(self):
        verification = self.result["verification"]
        self.assertIs(verification["roundTrip"], True)
        self.assertEqual(verification["changedStats"], [])
        self.assertGreater(verification["reserializedBytes"], 40000)


if __name__ == "__main__":
    unittest.main()
