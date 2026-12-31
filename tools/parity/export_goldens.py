#!/usr/bin/env python3
"""Export deterministic differential golden fixtures from upstream Python PoE2 Foundry.

Runs against an upstream checkout (default: scratch v0.4.0 at commit 15b26f7)
and writes canonical JSON fixtures under `tools/parity/goldens/`.
"""
from __future__ import annotations

import argparse
import base64
import copy
import json
import os
import subprocess
import sys
import xml.etree.ElementTree as ET
import zlib
from pathlib import Path
from typing import Any

DEFAULT_UPSTREAM = os.environ.get("P2F_UPSTREAM_DIR") or None
DEFAULT_OUTPUT = Path(__file__).resolve().parent / "goldens"


def canonical_dump(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(payload, ensure_ascii=False, indent=2, sort_keys=True) + "\n"
    path.write_text(text, encoding="utf-8")


def git_short_sha(repo: Path) -> str:
    try:
        return subprocess.check_output(
            ["git", "-C", str(repo), "rev-parse", "--short", "HEAD"],
            text=True,
        ).strip()
    except Exception:
        return "15b26f7"


def xml_str(el: ET.Element) -> str:
    return ET.tostring(el, encoding="unicode")


def export_catalog_queries(ad: Any, db_zh: Any, db_en: Any, db_tw: Any) -> dict[str, Any]:
    ring_cat = next((c for c in db_zh.categories if "戒指" in c), db_zh.categories[0])
    ring_cat_en = next((c for c in db_en.categories if "Ring" in c), db_en.categories[0])
    ring_cat_tw = next((c for c in db_tw.categories if "戒指" in c), db_tw.categories[0])

    # 1-2 char CJK and regular mod searches across zh / en / tw
    mod_searches = [
        {"lang": "zh", "keywords": ["生命"], "category": ring_cat, "limit": 10,
         "result": db_zh.search_mods(keywords=["生命"], category=ring_cat, limit=10)},
        {"lang": "zh", "keywords": ["暴击"], "limit": 10,
         "result": db_zh.search_mods(keywords=["暴击"], limit=10)},
        {"lang": "zh", "keywords": ["毒"], "limit": 10,
         "result": db_zh.search_mods(keywords=["毒"], limit=10)},
        {"lang": "zh", "keywords": ["最大生命"], "category": ring_cat, "limit": 10,
         "result": db_zh.search_mods(keywords=["最大生命"], category=ring_cat, limit=10)},
        {"lang": "en", "keywords": ["Life"], "category": ring_cat_en, "limit": 10,
         "result": db_en.search_mods(keywords=["Life"], category=ring_cat_en, limit=10)},
        {"lang": "en", "keywords": ["Lightning"], "limit": 10,
         "result": db_en.search_mods(keywords=["Lightning"], limit=10)},
        {"lang": "tw", "keywords": ["生命"], "category": ring_cat_tw, "limit": 10,
         "result": db_tw.search_mods(keywords=["生命"], category=ring_cat_tw, limit=10)},
        {"lang": "tw", "keywords": ["暴擊"], "limit": 10,
         "result": db_tw.search_mods(keywords=["暴擊"], limit=10)},
    ]

    # Probability calculations
    prob_cases = [
        {"input": {"category": ring_cat, "target_keywords": ["生命"], "affix_type": "前缀", "item_level": 80, "source": "基础"},
         "result": db_zh.calc_mod_probability(category=ring_cat, target_keywords=["生命"], affix_type="前缀", item_level=80, source="基础")},
        {"input": {"category": ring_cat, "target_keywords": ["抗性"], "affix_type": "后缀", "item_level": 82, "source": "基础"},
         "result": db_zh.calc_mod_probability(category=ring_cat, target_keywords=["抗性"], affix_type="后缀", item_level=82, source="基础")},
        {"input": {"category": ring_cat_en, "target_keywords": ["maximum Life"], "affix_type": "Prefix", "item_level": 80, "source": "Normal"},
         "result": db_en.calc_mod_probability(category=ring_cat_en, target_keywords=["maximum Life"], affix_type="Prefix", item_level=80, source="Normal")},
    ]

    # Shortest passive paths
    start_name = "Huntress"
    start_id = db_zh.passive_class_starts[start_name]
    neighbors = [n for n in (db_zh.passive_nodes[start_id].get("neighbors") or []) if n in db_zh.passive_nodes]
    path_cases = [
        {"input": {"start": start_name, "targets": neighbors[:2]},
         "result": db_zh.shortest_passive_path(start_name, neighbors[:2])},
        {"input": {"start": "Warrior", "targets": ["Giant's Blood"]},
         "result": db_zh.shortest_passive_path("Warrior", ["Giant's Blood"])},
        {"input": {"start": "Ranger", "targets": ["Acrobatics", "Wind Dancer"]},
         "result": db_zh.shortest_passive_path("Ranger", ["Acrobatics", "Wind Dancer"])},
    ]

    # Rank skills by level
    rank_cases = [
        {"input": {"level": 20, "metric": "attack_multiplier", "tag_filter": "火焰", "top_n": 10},
         "result": db_zh.rank_skills_by_level(level=20, metric="attack_multiplier", tag_filter="火焰", top_n=10)},
        {"input": {"lang": "en", "level": 20, "metric": "attack_multiplier", "tag_filter": "Fire", "top_n": 10},
         "result": db_en.rank_skills_by_level(level=20, metric="attack_multiplier", tag_filter="Fire", top_n=10)},
    ]

    # Mechanism search
    mech_cases = [
        {"input": {"core_stat": "暴击", "scope": "all", "limit_uniques": 6, "limit_mods": 6, "limit_skills": 6},
         "result": db_zh.search_mechanism(core_stat="暴击", scope="all", limit_uniques=6, limit_mods=6, limit_skills=6)},
        {"input": {"lang": "en", "core_stat": "ignite", "scope": "all", "limit_uniques": 6, "limit_mods": 6, "limit_skills": 6},
         "result": db_en.search_mechanism(core_stat="ignite", scope="all", limit_uniques=6, limit_mods=6, limit_skills=6)},
    ]

    # Entity catalogs (uniques, bases, skills, anoints, vaal enchants, spectres, keywords)
    return {
        "mod_searches": mod_searches,
        "calc_mod_probability": prob_cases,
        "shortest_passive_path": path_cases,
        "rank_skills_by_level": rank_cases,
        "search_mechanism": mech_cases,
        "uniques": [
            {"input": {"lang": "zh", "keywords": ["生命"], "limit": 8},
             "result": db_zh.search_uniques(keywords=["生命"], limit=8)},
            {"input": {"lang": "en", "keywords": ["Thunderstep"], "limit": 5},
             "result": db_en.search_uniques(keywords=["Thunderstep"], limit=5)},
            {"input": {"lang": "tw", "keywords": ["生命"], "limit": 5},
             "result": db_tw.search_uniques(keywords=["生命"], limit=5)},
        ],
        "bases": [
            {"input": {"lang": "zh", "keywords": ["戒指"], "limit": 8},
             "result": db_zh.search_bases(keywords=["戒指"], limit=8)},
            {"input": {"lang": "en", "keywords": ["Amulet"], "limit": 8},
             "result": db_en.search_bases(keywords=["Amulet"], limit=8)},
        ],
        "skills": [
            {"input": {"lang": "zh", "keywords": ["火球"], "limit": 8},
             "result": db_zh.search_skills(keywords=["火球"], limit=8)},
            {"input": {"lang": "en", "keywords": ["Fireball"], "limit": 8},
             "result": db_en.search_skills(keywords=["Fireball"], limit=8)},
            {"input": {"lang": "tw", "keywords": ["火球"], "limit": 8},
             "result": db_tw.search_skills(keywords=["火球"], limit=8)},
        ],
        "anoints": [
            {"input": {"lang": "zh", "keywords": ["生命"], "limit": 8},
             "result": db_zh.search_anoints(keywords=["生命"], limit=8)},
            {"input": {"lang": "en", "keywords": ["Relentless"], "limit": 5},
             "result": db_en.search_anoints(keywords=["Relentless"], limit=5)},
        ],
        "vaal_enchants": [
            {"input": {"lang": "zh", "keywords": ["属性"], "limit": 8},
             "result": db_zh.search_vaal_enchants(keywords=["属性"], limit=8)},
        ],
        "spectres": [
            {"input": {"lang": "zh", "keywords": ["骷髅"], "limit": 8},
             "result": db_zh.search_spectres(keywords=["骷髅"], limit=8)},
            {"input": {"lang": "en", "keywords": ["Skeletal"], "limit": 8},
             "result": db_en.search_spectres(keywords=["Skeletal"], limit=8)},
        ],
        "keywords": [
            {"input": {"lang": "zh", "query": "法术", "limit": 8},
             "result": db_zh.search_keywords("法术", limit=8)},
            {"input": {"lang": "en", "query": "Spell", "limit": 8},
             "result": db_en.search_keywords("Spell", limit=8)},
        ],
    }


def export_pob_roundtrip(upstream: Path, pcf: Any, pct: Any, db_zh: Any) -> dict[str, Any]:
    # 1. Real PoB2 code from examples/ritualist-94.txt
    ritualist_code = (upstream / "examples" / "ritualist-94.txt").read_text(encoding="utf-8").strip()
    raw_bytes = zlib.decompress(base64.urlsafe_b64decode(ritualist_code + "=" * (-len(ritualist_code) % 4)))
    ritualist_xml = raw_bytes.decode("utf-8")
    r_root = ET.fromstring(ritualist_xml)
    r_fields = pcf.fields(r_root)

    # 2. Comment-preserving & shared Item COW + Squire read-only guard test XML
    sample_xml = """<PathOfBuilding2>
  <!-- top comment -->
  <Build level="87" className="Warrior" customBuild="keep"/>
  <Tree activeSpec="1"><Spec customTree="keep"><Sockets><Socket itemId="1" nodeId="123"/></Sockets></Spec></Tree>
  <Items activeItemSet="2" customItems="keep">
    <Item id="1" customItem="keep">Rarity: RARE
Shared Ring
Iron Ring
+10 to maximum Life
<ModRange id="1" range="0.5"/></Item>
    <Item id="2">Rarity: NORMAL
Squire Sword
Sword</Item>
    <Item id="3">Rarity: NORMAL
Helmet
Leather Cap</Item>
    <ItemSet id="2" title="Active player">
      <Slot name="Weapon 1" itemId="1"/>
      <Slot name="Ring 1" itemId="1"/>
      <Slot name="Helmet" itemId="3"/>
    </ItemSet>
    <ItemSet id="3" title="Squire">
      <Slot name="Weapon 1" itemId="2"/>
    </ItemSet>
  </Items>
  <Skills activeSkillSet="1" customSkills="keep">
    <SkillSet id="1" title="Active skills">
      <Skill enabled="true" label="First main" mainActiveSkill="1">
        <Gem nameSpec="Fireball" gemId="Fireball" level="20" quality="10" enabled="true" customGem="keep"/>
        <Gem nameSpec="Added Fire Damage" skillId="SupportTwo" level="19" quality="6" enabled="true"/>
      </Skill>
      <Skill enabled="false" label="Squire Skill" source="Item:2:Squire Sword">
        <Gem nameSpec="Spark" gemId="Spark" level="10" quality="0" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
</PathOfBuilding2>"""

    # Shared <Item> COW edit
    cow_root = ET.fromstring(sample_xml)
    orig_item_1 = xml_str(cow_root.find("Items/Item[@id='1']"))
    pcf.apply(cow_root, {"kind": "item", "slot": "Ring 1", "item": "Rarity: NORMAL\nGold Ring\nGold Ring"})
    cow_after_item_1 = xml_str(cow_root.find("Items/Item[@id='1']"))
    cow_item_count = len(cow_root.findall("Items/Item"))
    cow_ring_slot_id = cow_root.find("Items/ItemSet[@id='2']/Slot[@name='Ring 1']").get("itemId")
    cow_weapon_slot_id = cow_root.find("Items/ItemSet[@id='2']/Slot[@name='Weapon 1']").get("itemId")

    # Gem batch edit
    gem_root = ET.fromstring(sample_xml)
    pcf.apply_gem_batch(gem_root, [{"kind": "gem", "group": 0, "gem": 0, "level": 21, "quality": 20, "enabled": True}])
    gem_after = dict(gem_root.find("Skills/SkillSet[@id='1']/Skill[1]/Gem[1]").attrib)

    # Skill group edit + Squire read-only guard test
    sg_root = ET.fromstring(sample_xml)
    pcf.apply_skill_group(sg_root, {"kind": "primary_group", "group": 0}, lambda *a: None)
    sg_main = sg_root.find("Build").get("mainSocketGroup")
    squire_error = None
    try:
        pcf.apply_skill_group(sg_root, {"kind": "remove_group", "group": 1}, lambda *a: None)
    except Exception as exc:
        squire_error = f"{type(exc).__name__}: {exc}"

    # Tree write-back round-trip on real ritualist-94
    tree_root = ET.fromstring(ritualist_xml)
    tree_el = tree_root.find("Tree")
    spec = tree_el.findall("Spec")[int(tree_el.get("activeSpec")) - 1]
    ids = set((spec.get("nodes") or "").split(","))
    weapons: dict[int, list[str]] = {}
    for num in (1, 2, 3):
        we = spec.find(f"WeaponSet{num}")
        wids = [n for n in (we.get("nodes") or "").split(",") if n] if we is not None else []
        weapons[num] = wids
        ids.update(wids)
    ids.discard("")
    w_all = {n for vs in weapons.values() for n in vs}
    choices: dict[str, str] = {}
    ao = spec.find("Overrides/AttributeOverride")
    if ao is not None:
        for attr in ("str", "dex", "int"):
            for nid in (ao.get(attr + "Nodes") or "").split(","):
                if nid:
                    choices[nid] = attr
    class_start = db_zh.passive_class_starts["Huntress"]
    asc_start = db_zh.passive_ascendancy_starts["Ritualist(仪式行者)"]
    plan = {
        "app": "poe2-foundry",
        "kind": "passive-build",
        "version": 1,
        "name": "Ritualist 94",
        "class": "Huntress(女猎人)",
        "class_key": "Huntress",
        "class_start": class_start,
        "ascendancy": "Ritualist(仪式行者)",
        "ascendancy_start": asc_start,
        "passives": sorted((n for n in ids - w_all - {asc_start, class_start} if not db_zh.passive_nodes[n].get("ascendancy")), key=int),
        "ascendancy_passives": sorted((n for n in ids if db_zh.passive_nodes[n].get("ascendancy")), key=int),
        "weapon_set_1": weapons[1],
        "weapon_set_2": weapons[2],
        "weapon_set_3": weapons[3],
        "attr_choices": choices,
        "jewel_radii": {},
        "anoint": "",
    }
    pct.apply_tree(tree_root, plan, db_zh)
    rt_spec = tree_root.find("Tree").findall("Spec")[int(tree_root.find("Tree").get("activeSpec")) - 1]

    return {
        "ritualist_94": {
            "source_file": "examples/ritualist-94.txt",
            "xml_bytes": len(ritualist_xml.encode("utf-8")),
            "code_prefix": ritualist_code[:48],
            "fields": r_fields,
            "tree_plan": plan,
            "tree_writeback_nodes_count": len([n for n in (rt_spec.get("nodes") or "").split(",") if n]),
            "tree_writeback_ws1": [n for n in (rt_spec.find("WeaponSet1").get("nodes") or "").split(",") if n] if rt_spec.find("WeaponSet1") is not None else [],
            "tree_writeback_ws2": [n for n in (rt_spec.find("WeaponSet2").get("nodes") or "").split(",") if n] if rt_spec.find("WeaponSet2") is not None else [],
        },
        "cow_shared_item": {
            "input_xml": sample_xml,
            "op": {"kind": "item", "slot": "Ring 1", "item": "Rarity: NORMAL\nGold Ring\nGold Ring"},
            "original_item_1_preserved": orig_item_1 == cow_after_item_1,
            "item_count_after": cow_item_count,
            "ring_1_item_id_after": cow_ring_slot_id,
            "weapon_1_item_id_after": cow_weapon_slot_id,
        },
        "gem_batch_edit": {
            "changes": [{"kind": "gem", "group": 0, "gem": 0, "level": 21, "quality": 20, "enabled": True}],
            "gem_attrs_after": gem_after,
        },
        "skill_group_and_squire_guard": {
            "primary_group_main_socket_group": sg_main,
            "squire_remove_error": squire_error,
        },
        "comment_preservation_note": "Top-level XML comment preserved via lossless DOM in Rust; stdlib ET strips comments on parse.",
    }


def export_item_values(piv: Any, db_zh: Any) -> dict[str, Any]:
    cases_raw = {
        "thunderstep": (
            "Rarity: UNIQUE\nThunderstep\nStudded Boots\nItem Level: 82\n"
            "Implicits: 1\n+20% Movement Speed\nGrants Skill: Level 8 Thunderous Leap\n"
        ),
        "rare_range_and_meta": (
            "Rarity: RARE\nDoom Bangle\nGold Amulet\nItem Level: 80\nQuality: +18%\n"
            "Sockets: B G\nImplicits: 1\n+25 to Strength\n{enchant}Allocates Relentless\n"
            "{range:0.5}+(50-100) to maximum Life\nAdds 10 to 20 Fire Damage\n"
            "{rune}{desecrated}Bonded: +12% Chaos Resistance\nCorrupted\n"
            "Rune: Desert Rune\nUnique ID : secret-uid-123\n"
        ),
        "crlf_round_half_even": (
            "Rarity: RARE\r\nParity Ring\r\nIron Ring\r\nItem Level: 82\r\n"
            "Quality: +20%\r\nImplicits: 1\r\n{range:0.5}+(1-4) to maximum Life\r\n"
            "{range:0.5}(10-15)% increased Rarity of Items found\r\n"
            "{range:0.25}-(10-20) to Intelligence\r\n"
        ),
        "negative_sign_lock": (
            "Rarity: UNIQUE\nRisk Jewel\nSapphire\nItem Level: 75\nImplicits: 0\n"
            "{range:0.5}(-20--10)% to Fire Resistance\n"
            "reduced (15-25)% Mana Cost\n"
        ),
    }

    projections = {}
    for name, raw in cases_raw.items():
        projections[name] = {
            "raw": raw,
            "projected": piv.project(raw, db_zh),
        }

    edits = []
    # 1. Range ratio + quality edit on rare_range_and_meta
    p_rare = piv.project(cases_raw["rare_range_and_meta"], db_zh)
    editable_rare = next((m for m in p_rare["mods"] if m["fields"]), None)
    if editable_rare:
        vals = [f["max"] if f["max"] != f["min"] else f["value"] + 5 for f in editable_rare["fields"]]
        changes_1 = [{"id": editable_rare["id"], "values": vals}]
        edits.append({
            "case": "rare_quality_20_and_mod_edit",
            "raw": cases_raw["rare_range_and_meta"],
            "quality": 20,
            "changes": changes_1,
            "result": piv.edit(cases_raw["rare_range_and_meta"], 20, changes_1, db_zh),
        })

    # 2. CRLF preservation + ROUND_HALF_EVEN
    p_crlf = piv.project(cases_raw["crlf_round_half_even"], db_zh)
    editable_crlf = next((m for m in p_crlf["mods"] if m["fields"]), None)
    if editable_crlf:
        vals = [f["value"] if f["step"] == 0 else min(f["max"], f["value"] + f["step"]) for f in editable_crlf["fields"]]
        changes_2 = [{"id": editable_crlf["id"], "values": vals}]
        edited_crlf = piv.edit(cases_raw["crlf_round_half_even"], 20, changes_2, db_zh)
        edits.append({
            "case": "crlf_preserve_and_half_even",
            "raw": cases_raw["crlf_round_half_even"],
            "quality": 20,
            "changes": changes_2,
            "has_crlf": "\r\n" in edited_crlf,
            "result": edited_crlf,
        })
    else:
        edited_crlf = piv.edit(cases_raw["crlf_round_half_even"], 20, [], db_zh)
        edits.append({
            "case": "crlf_preserve_quality_only",
            "raw": cases_raw["crlf_round_half_even"],
            "quality": 20,
            "changes": [],
            "has_crlf": "\r\n" in edited_crlf,
            "result": edited_crlf,
        })

    # 3. Sign-lock negative roll error/behavior check
    p_neg = piv.project(cases_raw["negative_sign_lock"], db_zh)
    editable_neg = next((m for m in p_neg["mods"] if m["fields"]), None)
    if editable_neg:
        neg_vals = [5 for _ in editable_neg["fields"]]
        try:
            neg_res = piv.edit(cases_raw["negative_sign_lock"], None, [{"id": editable_neg["id"], "values": neg_vals}], db_zh)
            neg_err = None
        except Exception as exc:
            neg_res = None
            neg_err = f"{type(exc).__name__}: {exc}"
        edits.append({
            "case": "sign_lock_reject_flip",
            "fields": editable_neg["fields"],
            "attempted_values": neg_vals,
            "result": neg_res,
            "error": neg_err,
        })

    # 4. Also test with explicit {range:0.5} on a direct DB-matched affix template
    direct_range_raw = (
        "Rarity: RARE\nTest Ring\nIron Ring\nItem Level: 80\nQuality: +0%\n"
        "Implicits: 1\n+25 to Strength\n{range:0.5}(50-100) to maximum Life\n"
    )
    edits.append({
        "case": "direct_quality_and_str_edit",
        "raw": direct_range_raw,
        "quality": 20,
        "projected": piv.project(direct_range_raw, db_zh),
    })

    return {"projections": projections, "edits": edits}


def export_affixes_panel(ba: Any, ep: Any, gs: Any, bd: Any, db_zh: Any) -> dict[str, Any]:
    sample_item_pob = {
        "slot": "Boots",
        "name": "Thunderstep",
        "base": "Studded Boots",
        "rarity": "UNIQUE",
        "ilvl": 82,
        "quality": 20,
        "implicit_mods": ["+20% Movement Speed"],
        "explicit_mods": ["Grants Skill: Level 8 Thunderous Leap", "+30% to Lightning Resistance"],
        "raw": (
            "Rarity: UNIQUE\nThunderstep\nStudded Boots\nItem Level: 82\nQuality: +20%\n"
            "Implicits: 1\n+20% Movement Speed\nGrants Skill: Level 8 Thunderous Leap\n"
            "+30% to Lightning Resistance\n"
        ),
    }
    sample_record = {
        "id": "fixture-affix-1",
        "source": "pob",
        "snapshot": {
            "items": [sample_item_pob],
            "jewels": [
                {
                    "name": "Pale Sovereign's Demand",
                    "base": "Ruby",
                    "rarity": "UNIQUE",
                    "explicit_mods": ["Allocates Beef", "Small Passive Skills grant +10% Fire Damage"],
                }
            ],
        },
    }
    decorated_zh = ba.decorate(copy.deepcopy(sample_record), "zh")
    decorated_en = ba.decorate(copy.deepcopy(sample_record), "en")
    panel_zh = ep.panel(sample_item_pob, english=False)
    panel_en = ep.panel(sample_item_pob, english=True)
    granted_zh = gs.resolve("Grants Skill: Level 8 Thunderous Leap", "zh")
    granted_en = gs.resolve("Grants Skill: Level 8 Thunderous Leap", "en")
    granted_real_zh = gs.resolve("Grants Skill: Level 18 Fireball", "zh")
    granted_real_en = gs.resolve("Grants Skill: Level 18 Fireball", "en")
    pale_zh = bd._expand_pale_sovereign_affinities(sample_record["snapshot"]["jewels"][0], db_zh, is_en=False)
    pale_en = bd._expand_pale_sovereign_affinities(sample_record["snapshot"]["jewels"][0], db_zh, is_en=True)

    return {
        "decorate": {"zh": decorated_zh, "en": decorated_en},
        "equipment_panel": {"zh": panel_zh, "en": panel_en},
        "granted_skill": {
            "thunderous_leap_zh": granted_zh,
            "thunderous_leap_en": granted_en,
            "fireball_18_zh": granted_real_zh,
            "fireball_18_en": granted_real_en,
        },
        "pale_sovereign_affinity": {"zh": pale_zh, "en": pale_en},
    }


def export_ninja_import(ninja: Any) -> dict[str, Any]:
    valid_doc = {
        "name": "Parity Ninja Build",
        "author": "poe.ninja",
        "ascendancy": "Witch1",
        "level": 92,
        "passives": [
            {"id": "AscendancyWitch1Notable", "weapon_sets": [1]},
            {"id": "999999999", "weapon_sets": [1, 2]},
        ],
        "skills": [
            {
                "id": "SkillGemFireball",
                "level": 20,
                "quality": 20,
                "supports": [
                    {"id": "SupportGemFireInfusion", "level": 20, "quality": 0},
                    {"id": "SupportGemUnknownParity", "level": 1, "quality": 0},
                ],
            }
        ],
    }
    cases: list[dict[str, Any]] = []
    for name, raw in [
        ("valid_with_unknowns", json.dumps(valid_doc, ensure_ascii=False)),
        ("empty_object", "{}"),
        ("invalid_json", "{not valid json"),
        ("duplicate_key", '{"level": 1, "level": 2}'),
        ("non_finite_nan", '{"level": NaN}'),
    ]:
        try:
            res = ninja.parse_ninja_build(raw)
            err = None
        except Exception as exc:
            res = None
            err = f"{type(exc).__name__}: {exc}"
        cases.append({"case": name, "input": raw, "result": res, "error": err})
    return {"cases": cases}


def export_timeless_seeds(tj: Any) -> dict[str, Any]:
    meta = tj.load_meta()
    sockets = [s["id"] for s in meta["sockets"][:6]]
    for must_sid in (38615, 31683, 60735, 25809):
        if must_sid not in sockets:
            sockets.append(must_sid)

    # 120+ seed inspections across Undying Hate (7) & Heroic Tragedy (6)
    uh_known = [17814, 11604, 28156, 19350, 15456, 21775]
    uh_seeds = uh_known + [79 + i * 517 for i in range(60)]
    ht_seeds = [4050, 280, 100, 8000] + [150 + i * 131 for i in range(56)]

    inspections: list[dict[str, Any]] = []
    for idx, seed in enumerate(uh_seeds):
        sid = sockets[idx % len(sockets)]
        if idx < 6:
            sid = [38615, 38615, 38615, 31683, 60735, 31683][idx]
        ov1 = "AbyssJewelHistoricOverrideNotable_T_T_1" if idx % 5 == 0 else ""
        ov2 = "AbyssJewelHistoricOverrideNotable_T_T_2" if idx % 5 == 0 else ""
        res = tj.inspect_seed(7, seed, sid, override1=ov1, override2=ov2, lang="en")
        inspections.append({
            "jewel_type": 7,
            "seed": seed,
            "socket_id": sid,
            "override1": ov1,
            "override2": ov2,
            "break_u16": res["breakU16"],
            "counts": res["counts"],
            "notables": [
                {"nodeId": n["nodeId"], "legionId": n["legionId"], "isOverride": n["isOverride"]}
                for n in res["notables"]
            ],
        })

    for idx, seed in enumerate(ht_seeds):
        sid = sockets[idx % len(sockets)]
        conq = ("vorana", "medved", "olroth")[idx % 3]
        res = tj.inspect_seed(6, seed, sid, conqueror=conq, lang="en")
        inspections.append({
            "jewel_type": 6,
            "seed": seed,
            "socket_id": sid,
            "conqueror": conq,
            "break_u16": res["breakU16"],
            "counts": res["counts"],
            "notables": [
                {"nodeId": n["nodeId"], "legionId": n["legionId"], "isOverride": n["isOverride"]}
                for n in res["notables"]
            ],
        })

    # Trade URLs: CN / INTL / TW single & 4-seed batch
    trade_urls = []
    for server in ("cn", "intl", "tw"):
        for jtype, seeds, conq in [
            (7, [17814], "amanamu"),
            (7, [17814, 11604, 15456, 19350, 28156], "amanamu"),
            (6, [4050, 280, 100, 8000, 1234], "vorana"),
        ]:
            trade_urls.append({
                "server": server,
                "jewel_type": jtype,
                "seeds": seeds,
                "conqueror": conq,
                "single": tj.build_trade_url(jtype, [seeds[0]], conqueror=conq, server=server),
                "batches": tj.build_trade_batches(jtype, seeds, conqueror=conq, server=server, batch_size=4),
            })

    return {
        "inspection_count": len(inspections),
        "inspections": inspections,
        "trade_urls": trade_urls,
    }


def export_planner_edits(bd: Any, db_zh: Any, tmp_dir: Path) -> dict[str, Any]:
    # Isolate live planner tree writes to a temp file inside scratch/tmp
    orig_save = bd.save_live_planner_tree
    orig_load = bd.load_live_planner_tree
    state_holder: dict[str, Any] = {
        "class_key": "Huntress",
        "class_start": db_zh.passive_class_starts["Huntress"],
        "ascendancy": "",
        "ascendancy_start": "",
        "passives": [],
        "ascendancy_passives": [],
        "weapon_set_1": [],
        "weapon_set_2": [],
        "weapon_set_3": [],
        "attr_choices": {},
        "jewel_radii": {},
        "anoint": "",
        "name": "Parity Planner",
    }

    def fake_load() -> dict[str, Any]:
        return copy.deepcopy(state_holder)

    def fake_save(tree_data: dict[str, Any]) -> dict[str, Any]:
        state_holder.clear()
        state_holder.update(copy.deepcopy(tree_data))
        return copy.deepcopy(state_holder)

    bd.load_live_planner_tree = fake_load
    bd.save_live_planner_tree = fake_save
    try:
        steps: list[dict[str, Any]] = []
        # Step 1: BFS add target notable
        res1 = bd.edit_live_planner_tree(db_zh, add_targets=["Acrobatics"], lang="zh")
        steps.append({"step": "bfs_add_acrobatics", "result": res1, "state_after": copy.deepcopy(state_holder)})

        # Step 2: Set anoint
        res2 = bd.edit_live_planner_tree(db_zh, set_anoint="Relentless", lang="zh")
        steps.append({"step": "set_anoint", "result": res2, "state_after": copy.deepcopy(state_holder)})

        # Step 3: Set jewel radius & remote alloc (find first jewel socket)
        sock_id = next(nid for nid, n in db_zh.passive_nodes.items() if n.get("is_jewel_socket"))
        res3 = bd.edit_live_planner_tree(
            db_zh,
            set_jewels=[{"node": sock_id, "size": "ring_medium"}],
            lang="zh",
        )
        steps.append({"step": "set_jewel_radius", "socket_id": sock_id, "result": res3, "state_after": copy.deepcopy(state_holder)})

        # Step 4: Remove + trim dead ends + reconnect detached
        res4 = bd.edit_live_planner_tree(
            db_zh,
            remove_targets=["Acrobatics"],
            trim_dead_ends=True,
            reconnect_detached=True,
            lang="zh",
        )
        steps.append({"step": "remove_trim_reconnect", "result": res4, "state_after": copy.deepcopy(state_holder)})
    finally:
        bd.save_live_planner_tree = orig_save
        bd.load_live_planner_tree = orig_load

    return {"steps": steps}


def export_diagnosis_precheck(upstream: Path, bd: Any, db_zh: Any, db_en: Any) -> dict[str, Any]:
    code = (upstream / "examples" / "ritualist-94.txt").read_text(encoding="utf-8").strip()
    snap = bd.parse_pob_code(code)
    norm_zh = bd.normalize_with_db(copy.deepcopy(snap), db_zh)
    norm_en = bd.normalize_with_db(copy.deepcopy(snap), db_en)
    checks_zh = bd.precheck_build(norm_zh, lang="zh")
    checks_en = bd.precheck_build(norm_en, lang="en")
    p_hashes = norm_zh.get("passive_hashes") or []
    agg_stats = bd._aggregate_passive_stats(p_hashes, db_zh.passive_nodes)
    char_zh = norm_zh.get("character") or {}
    char_en = norm_en.get("character") or {}

    return {
        "source": "examples/ritualist-94.txt",
        "normalize_zh_summary": {
            "character": char_zh,
            "items_count": len(norm_zh.get("items") or []),
            "skills_count": len(norm_zh.get("skills") or []),
            "jewels_count": len(norm_zh.get("jewels") or []),
            "passive_count": len(p_hashes),
        },
        "normalize_en_summary": {
            "character": char_en,
            "items_count": len(norm_en.get("items") or []),
            "skills_count": len(norm_en.get("skills") or []),
            "jewels_count": len(norm_en.get("jewels") or []),
        },
        "precheck_zh": checks_zh,
        "precheck_en": checks_en,
        "aggregate_passive_stats": agg_stats,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Export deterministic parity golden JSON fixtures.")
    parser.add_argument(
        "--upstream",
        type=Path,
        default=Path(DEFAULT_UPSTREAM) if DEFAULT_UPSTREAM else None,
        help="Path to upstream Python checkout (or set P2F_UPSTREAM_DIR).",
    )
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    args = parser.parse_args()

    if args.upstream is None:
        parser.error("Provide --upstream <path-to-upstream-checkout> or set P2F_UPSTREAM_DIR.")
    upstream: Path = args.upstream.resolve()
    if not upstream.is_dir():
        parser.error(f"Upstream directory does not exist: {upstream}")
    out_dir: Path = args.output.resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    sys.path.insert(0, str(upstream))

    import agent_demo as ad
    import build_affixes as ba
    import build_diagnosis as bd
    import equipment_panel as ep
    import granted_skill as gs
    import ninja_build_import as ninja
    import pob_card_fields as pcf
    import pob_card_tree as pct
    import pob_item_values as piv
    import timeless_jewel as tj

    print(f"[export] Loading upstream ModDatabase (zh/en/tw) from {upstream} ...")
    db_zh = ad.ModDatabase(lang="zh")
    db_en = ad.ModDatabase(lang="en")
    db_tw = ad.ModDatabase(lang="tw")

    counts: dict[str, int] = {}

    catalog = export_catalog_queries(ad, db_zh, db_en, db_tw)
    canonical_dump(out_dir / "catalog_queries.json", catalog)
    counts["catalog_queries"] = sum(len(v) for v in catalog.values() if isinstance(v, list))
    print(f"[export] catalog_queries.json ({counts['catalog_queries']} cases)")

    pob_rt = export_pob_roundtrip(upstream, pcf, pct, db_zh)
    canonical_dump(out_dir / "pob_roundtrip.json", pob_rt)
    counts["pob_roundtrip"] = len(pob_rt)
    print(f"[export] pob_roundtrip.json ({counts['pob_roundtrip']} sections)")

    iv = export_item_values(piv, db_zh)
    canonical_dump(out_dir / "item_values.json", iv)
    counts["item_values"] = len(iv["projections"]) + len(iv["edits"])
    print(f"[export] item_values.json ({counts['item_values']} entries)")

    ap = export_affixes_panel(ba, ep, gs, bd, db_zh)
    canonical_dump(out_dir / "affixes_panel.json", ap)
    counts["affixes_panel"] = len(ap)
    print(f"[export] affixes_panel.json ({counts['affixes_panel']} sections)")

    ni = export_ninja_import(ninja)
    canonical_dump(out_dir / "ninja_import.json", ni)
    counts["ninja_import"] = len(ni["cases"])
    print(f"[export] ninja_import.json ({counts['ninja_import']} cases)")

    ts = export_timeless_seeds(tj)
    canonical_dump(out_dir / "timeless_seeds.json", ts)
    counts["timeless_seeds"] = ts["inspection_count"] + len(ts["trade_urls"])
    print(f"[export] timeless_seeds.json ({ts['inspection_count']} seeds + {len(ts['trade_urls'])} trade URL sets)")

    pe = export_planner_edits(bd, db_zh, out_dir)
    canonical_dump(out_dir / "planner_edits.json", pe)
    counts["planner_edits"] = len(pe["steps"])
    print(f"[export] planner_edits.json ({counts['planner_edits']} steps)")

    dp = export_diagnosis_precheck(upstream, bd, db_zh, db_en)
    canonical_dump(out_dir / "diagnosis_precheck.json", dp)
    counts["diagnosis_precheck"] = len(dp["precheck_zh"]) + len(dp["precheck_en"])
    print(f"[export] diagnosis_precheck.json ({counts['diagnosis_precheck']} check items)")

    sha = git_short_sha(upstream)
    manifest = {
        "upstream_sha": sha,
        "data_version": "1.0.1",
        "fixture_counts": counts,
        "files": sorted(p.name for p in out_dir.glob("*.json") if p.name != "manifest.json"),
    }
    canonical_dump(out_dir / "manifest.json", manifest)
    print(f"[export] manifest.json written (upstream_sha={sha})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
