"""Standard-library tests for the offline, verified PoB2 gem catalog."""
from __future__ import annotations

from copy import deepcopy
import json
from pathlib import Path
import re
import sys
from types import SimpleNamespace
import unittest

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import pob_gem_catalog as catalog  # noqa: E402


FIREBALL = "Metadata/Items/Gem/SkillGemFireball"
TEMPORAL_CHAINS = "Metadata/Items/Gems/SkillGemTemporalChains"
RAPID_CASTING = "Metadata/Items/Gems/SupportGemArcaneTempo"
SUMMON_SQUIRE = "Metadata/Items/Gems/SkillGemAscendancySquireCompanion"
LIGHTNING_BOLT = "Metadata/Items/Gems/SkillGemLightningBolt"


def read_jsonl(path: Path) -> list[dict]:
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines()
            if line.strip()]


def normalized(value: str) -> str:
    return re.sub(r"[^a-z0-9]", "", value.casefold())


class GemCatalogTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.zh_rows = read_jsonl(ROOT / "output/skills/poe2_skills.jsonl")
        cls.en_rows = read_jsonl(ROOT / "output/en/skills/poe2_skills.jsonl")
        cls.zh_by_slug = {row["slug"]: row for row in cls.zh_rows}
        cls.en_by_slug = {row["slug"]: row for row in cls.en_rows}

    def database(self, *slugs: str, lang: str = "zh"):
        by_slug = self.zh_by_slug if lang == "zh" else self.en_by_slug
        return SimpleNamespace(lang=lang, skills=[deepcopy(by_slug[slug]) for slug in slugs])

    def test_verified_subset_and_public_sample_keys(self):
        evidence = catalog._evidence()
        self.assertEqual(len(evidence), 957)
        self.assertEqual(catalog._asset()["counts"], {
            "total": 957, "active": 396, "support": 561,
            "nameSpecOverrides": 102,
        })
        role_counts = {"active": 0, "support": 0}
        for slug in evidence:
            role = "support" if self.zh_by_slug[slug]["category"] == "辅助宝石" else "active"
            role_counts[role] += 1
        self.assertEqual(role_counts, {"active": 396, "support": 561})
        self.assertEqual(evidence["Fireball"], {
            "slug": "Fireball", "id": FIREBALL,
            "skillId": "FireballPlayer", "nameSpec": "",
        })
        self.assertEqual(evidence["Temporal_Chains"]["id"], TEMPORAL_CHAINS)
        self.assertEqual(evidence["Temporal_Chains"]["skillId"], "TemporalChainsPlayer")
        self.assertEqual(evidence["Rapid_Casting_I"]["id"], RAPID_CASTING)
        self.assertEqual(evidence["Rapid_Casting_I"]["skillId"],
                         "SupportRapidCastingPlayer")
        self.assertEqual(evidence["Snipers_Mark"]["nameSpec"], "Sniper's Mark")

    def test_every_evidence_row_joins_both_official_catalogs_unambiguously(self):
        for slug, evidence in catalog._evidence().items():
            with self.subTest(slug=slug):
                self.assertEqual(evidence["slug"], slug)
                for by_slug in (self.zh_by_slug, self.en_by_slug):
                    self.assertIn(evidence["slug"], by_slug)
                    row = by_slug[evidence["slug"]]
                    if evidence["nameSpec"]:
                        self.assertEqual(normalized(row["english_name"]),
                                         normalized(evidence["nameSpec"]))
                self.assertEqual(normalized(self.zh_by_slug[slug]["english_name"]),
                                 normalized(self.en_by_slug[slug]["english_name"]))
                self.assertEqual(self.zh_by_slug[slug]["category"] == "辅助宝石",
                                 self.en_by_slug[slug]["category"] == "Support Gem")

    def test_excludes_squire_item_only_and_unsupported_rows(self):
        evidence = catalog._evidence_by_id()
        for gem_id in (SUMMON_SQUIRE, LIGHTNING_BOLT,
                       "Metadata/Items/Gems/SkillGemMoltenCrash",
                       "Metadata/Items/Gem/SupportGemBarbsTwo",
                       "Metadata/Items/Gems/SkillGemNotReal"):
            with self.subTest(gem_id=gem_id):
                self.assertNotIn(gem_id, evidence)

    def test_search_matches_chinese_english_description_and_role(self):
        db = self.database("Fireball", "Temporal_Chains", "Rapid_Casting_I",
                           "Summon_Squire", "Lightning_Bolt")
        fireball = catalog.search(db, "火球", "active")
        self.assertEqual([row["id"] for row in fireball["items"]], [FIREBALL])
        self.assertEqual(fireball["items"][0]["english_name"], "Fireball")
        self.assertEqual(fireball["items"][0]["icon"], "/skill-icons/Fireball.webp")
        self.assertIn("火焰", fireball["items"][0]["description"])
        self.assertEqual(catalog.search(db, "火焰", "active")["items"][0]["id"],
                         FIREBALL)
        self.assertFalse(fireball["more"])

        self.assertEqual(catalog.search(db, "fireball", "active")["items"][0]["id"],
                         FIREBALL)
        self.assertEqual(catalog.search(db, "Temporal Chains", "active")["items"][0]["id"],
                         TEMPORAL_CHAINS)
        supports = catalog.search(db, "Rapid Casting", "support")["items"]
        self.assertEqual([row["id"] for row in supports], [RAPID_CASTING])
        self.assertEqual(catalog.search(db, "Rapid Casting", "active")["items"], [])
        self.assertEqual(catalog.search(db, "Summon Squire", "active")["items"], [])
        self.assertEqual(catalog.search(db, "Lightning Bolt", "active")["items"], [])

    def test_english_database_localizes_name_and_description(self):
        db = self.database("Fireball", lang="en")
        item = catalog.search(db, "Fireball", "active")["items"][0]
        self.assertEqual(item["name"], "Fireball")
        self.assertEqual(item["english_name"], "Fireball")
        self.assertIn("Launch a large ball of Fire", item["description"])

    def test_pagination_is_stable_and_reports_more(self):
        db = SimpleNamespace(lang="zh", skills=self.zh_rows)
        first = catalog.search(db, "", "active")
        second = catalog.search(db, "", "active", offset=50)
        last = catalog.search(db, "", "active", offset=350)
        self.assertEqual(len(first["items"]), 50)
        self.assertTrue(first["more"])
        self.assertEqual(len(second["items"]), 50)
        self.assertTrue(second["more"])
        self.assertEqual(len(last["items"]), 46)
        self.assertFalse(last["more"])
        self.assertFalse({row["id"] for row in first["items"]}
                         & {row["id"] for row in second["items"]})

    def test_resolve_returns_only_verified_et_gem_attributes(self):
        db = self.database("Fireball", "Rapid_Casting_I", "Snipers_Mark")
        self.assertEqual(catalog.resolve(db, FIREBALL, "active"), {
            "gemId": FIREBALL, "nameSpec": "Fireball",
            "skillId": "FireballPlayer",
        })
        self.assertEqual(catalog.resolve(db, RAPID_CASTING, "support"), {
            "gemId": RAPID_CASTING, "nameSpec": "Rapid Casting I",
            "skillId": "SupportRapidCastingPlayer",
        })
        self.assertEqual(catalog.resolve(db, "Metadata/Items/Gems/SkillGemSnipersMark",
                                          "active"), {
            "gemId": "Metadata/Items/Gems/SkillGemSnipersMark",
            "nameSpec": "Sniper's Mark", "skillId": "SnipersMarkPlayer",
        })
        for attrs in (catalog.resolve(db, FIREBALL, "active"),
                      catalog.resolve(db, RAPID_CASTING, "support")):
            self.assertFalse({"qty", "enabled", "level", "quality"} & attrs.keys())

    def test_resolve_rejects_unknown_excluded_wrong_role_and_missing_skill(self):
        db = self.database("Fireball", "Rapid_Casting_I", "Summon_Squire",
                           "Lightning_Bolt")
        for gem_id, role in (
                ("Metadata/Items/Gems/SkillGemNotReal", "active"),
                (SUMMON_SQUIRE, "active"), (LIGHTNING_BOLT, "active"),
                (RAPID_CASTING, "active"), (FIREBALL, "support"), ("", "active")):
            with self.subTest(gem_id=gem_id, role=role):
                with self.assertRaises(ValueError):
                    catalog.resolve(db, gem_id, role)
        with self.assertRaises(ValueError):
            catalog.resolve(self.database("Rapid_Casting_I"), FIREBALL, "active")

    def test_validation_errors_are_bilingual(self):
        db = self.database("Fireball")
        calls = (
            lambda: catalog.search(object(), "", "active"),
            lambda: catalog.search(SimpleNamespace(lang="zh", skills={}), "", "active"),
            lambda: catalog.search(db, None, "active"),
            lambda: catalog.search(db, "", "all"),
            lambda: catalog.search(db, "", "active", offset=-1),
            lambda: catalog.search(db, "", "active", offset=True),
            lambda: catalog.resolve(db, None, "active"),
        )
        for call in calls:
            with self.subTest(call=call):
                with self.assertRaises(ValueError) as caught:
                    call()
                message = str(caught.exception)
                self.assertIn(" / ", message)
                self.assertTrue(re.search(r"[\u3400-\u9fff]", message))

    def test_search_and_resolve_do_not_mutate_database(self):
        db = self.database("Fireball", "Rapid_Casting_I")
        before = deepcopy(db.skills)
        catalog.search(db, "Fireball", "active")
        catalog.resolve(db, FIREBALL, "active")
        self.assertEqual(db.skills, before)


if __name__ == "__main__":
    unittest.main()
