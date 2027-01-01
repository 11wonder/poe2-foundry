"""Read-only importer for poe.ninja ``.build`` documents.

The importer intentionally supports only information actually present in the
Ninja schema: character metadata, passive allocations (including weapon-set
membership), active skill gems and their supports.  Ninja does not provide
equipment, jewels, character stats or an active weapon set in this format.

IDs are joined against the bundled, public P2F catalogues.  A join is accepted
only when it is unique; unknown or ambiguous IDs remain in the returned snapshot
and are reported in ``import_warnings`` rather than being discarded or guessed.
No network, player-data, PoB2 installation or third-party package is used.
"""

from __future__ import annotations

import hashlib
import json
import math
import re
from collections import defaultdict
from functools import lru_cache
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple


DATA_DIR = Path(__file__).resolve().parent / "output"
MAX_BUILD_BYTES = 10 * 1024 * 1024
MAX_JSON_DEPTH = 160
SOURCE_LABEL = "poe.ninja .build"

_SKILL_FILE = Path("skills") / "poe2_skills.jsonl"
_GRAPH_FILE = Path("passive_tree") / "poe2_passive_graph.json"
_NINJA_IDS_FILE = Path("passive_tree") / "ninja_passive_ids.json"
_RAW_TREE_FILE = Path("passive_tree") / "raw_tree_tw_1.0.json"
_SUPPORT_CATEGORIES = {"辅助宝石", "Support Gem"}

# Verified fallback names for Ninja IDs whose internal name differs from the
# current catalogue.  Derived from the existing public ninja-index (GGG gem
# data via PathOfBuilding-PoE2, P2F 0.2.1), keeping only IDs whose old public
# display name joins to exactly one current row of the same support/active type.
# The current catalogue remains authoritative; an alias is never used to invent
# a gem that is absent from it.
_VERIFIED_ID_ALIASES = {
    'SupportGemFireInfusion': 'Fire Attunement',
    'SupportGemMartialTempo': 'Rapid Attacks I',
    'SupportGemMartialTempoTwo': 'Rapid Attacks II',
    'SupportGemScattershot': 'Multishot I',
    'SupportGemScattershotTwo': 'Multishot II',
    'SupportGemAcceleration': 'Projectile Acceleration',
    'SupportGemAccelerationTwo': 'Phasing',
    'SupportGemColdInfusion': 'Cold Attunement',
    'SupportGemBullseye': 'Heightened Accuracy I',
    'SupportGemBullseyeTwo': 'Heightened Accuracy II',
    'SupportGemMagnifiedEffect': 'Magnified Area I',
    'SupportGemMagnifiedEffectTwo': 'Magnified Area II',
    'SupportGemLightningInfusion': 'Lightning Attunement',
    'SupportGemInspiration': 'Efficiency I',
    'SupportGemInspirationTwo': 'Efficiency II',
    'SupportGemBludgeon': 'Knockback',
    'SupportGemLifeThief': 'Life Leech I',
    'SupportGemLifeThiefTwo': 'Life Leech II',
    'SupportGemLifeThiefThree': 'Life Leech III',
    'SupportGemSoulThief': 'Mana Leech',
    'SupportGemChaosInfusion': 'Chaos Attunement',
    'SupportGemPierce': 'Pierce I',
    'SupportGemArcaneTempo': 'Rapid Casting I',
    'SupportGemArcaneTempoTwo': 'Rapid Casting II',
    'SupportGemArcaneTempoThree': 'Shifting Rapid Casting',
    'SkillGemVileDisruption': 'His Vile Intrusion',
    'SupportGemConcentratedEffect': 'Concentrated Area',
    'SupportGemBlind': 'Surprise Attack',
    'SupportGemBlindTwo': 'Blinding Potency',
    'SupportGemFirePenetration': 'Elemental Penetration',
    'SupportGemColdPenetration': 'Elemental Penetration',
    'SupportGemLightningPenetration': 'Elemental Penetration',
    'SupportGemChain': 'Chain I',
    'SupportGemDeceleration': 'Heavy Projectiles I',
    'SupportGemDecelerationTwo': 'Heavy Projectiles II',
    'SupportGemIceBite': 'Ice Bite I',
    'SupportGemGlaciation': 'Freeze',
    'SupportGemConduction': 'Shock',
    'SkillGemSpiralingConspiracy': 'Spiralling Conspiracy',
    'SupportGemBrutality': 'Brutality I',
    'SupportGemBrutalityThree': 'Pure Brutality',
    'SupportGemCloseCombat': 'Close Combat I',
    'SupportGemRage': 'Rage I',
    'SkillGemLeechBearer': 'Blood Reservoir',
    'SupportGemFeedingFrenzy': 'Feeding Frenzy I',
    'SupportGemMeatShield': 'Meat Shield I',
    'SupportGemInfernalLegion': 'Infernal Legion I',
    'SupportGemSecondWind': 'Second Wind I',
    'SkillGemSigilOfLife': 'Rite of Restoration',
    'SupportGemAtaluiBloodletting': 'Ataluis Bloodletting',
    'SupportGemBehead': 'Behead I',
    'SupportGemExecute': 'Execute I',
    'SupportGemOvercharge': 'Overamplification',
    'SupportGemJaggedGroundTwo': 'Tectonic Ground',
    'SupportGemFastForward': 'Compressed Duration I',
    'SupportGemFastForwardTwo': 'Compressed Duration II',
    'SupportGemFistOfWar': 'Fist of War I',
    'SupportGemPersistence': 'Prolonged Duration I',
    'SupportGemPersistenceTwo': 'Prolonged Duration II',
    'SkillGemRipwireBallista': 'Artillery Ballista',
    'SkillGemHyenaCackle': 'Cackling Companions',
    'SkillGemBearMaul': 'Maul',
    'SkillGemWolfPounce': 'Pounce',
    'SkillGemBearRampage': 'Rampage',
    'SupportGemIgnition': 'Ignite I',
    'SupportGemIgnitionTwo': 'Ignite II',
    'SupportGemIgnitionThree': 'Ignite III',
    'SupportGemSearingFlame': 'Searing Flame I',
    'SupportGemEternalFlame': 'Eternal Flame I',
    'SupportGemEternalFlameThree': 'Inferno',
    'SupportGemEnragedWarcry': 'Enraged Warcry I',
    'SkillGemArohonguiBloodMoon': 'Arohonguis Bloodmoon',
    'SkillGemCorpseCloud': 'Decompose',
    'SupportGemFortress': 'Fortress I',
    'SupportGemOverabundance': 'Overabundance I',
    'SupportGemBitingFrost': 'Biting Frost I',
    'SupportGemDeadlyHeralds': 'Deadly Herald',
    'SupportGemOverpower': 'Stun I',
    'SupportGemOverpowerTwo': 'Stun II',
    'SupportGemOverpowerThree': 'Relentless Stun',
    'SupportGemAmbush': 'Find Weakness',
    'SkillGemSkeletalWarriorWeaponSkill': 'Skeletal Warrior',
    'SupportGemComorbidity': 'Escalating Poison',
    'SupportGemProfusion': 'Charge Profusion I',
    'SupportGemProfusionTwo': 'Charge Profusion II',
    'SkillGemScatteringCalamity': 'His Scattering Calamity',
    'SupportGemDemolisher': 'Armour Demolisher I',
    'SupportGemDemolisherTwo': 'Armour Demolisher II',
    'SkillGemAscendancySupportingFire': 'Supporting Fire',
    'SupportGemCrescendo': 'Crescendo I',
    'SupportGemCrescendoThree': 'Ancestral Crescendo',
    'SupportGemDeadlyPoison': 'Deadly Poison I',
    'SupportGemDeepCuts': 'Deep Cuts I',
    'SupportGemCorruptingCry': 'Corrupting Cry I',
    'SupportGemCorruptingCryThree': 'Paquates Pact',
    'SupportGemWindowOfOpportunity': 'Window of Opportunity I',
    'SupportGemComboFinisher': 'Combo Finisher I',
    'SupportGemAilithLineage': 'Ailiths Chimes',
    'SupportGemEncumbrance': 'Slow Potency',
    'SupportGemPrecision': 'Precision I',
    'SupportGemClarity': 'Clarity I',
    'SupportGemVitality': 'Vitality I',
    'SupportGemHerbalism': 'Herbalism I',
    'SupportGemCannibalism': 'Cannibalism I',
    'SkillGemCorpsewadeCorpseCloud': 'Decompose',
    'SupportGemLongshot': 'Longshot I',
    'SupportGemPrimalArmament': 'Elemental Armament I',
    'SupportGemPrimalArmamentTwo': 'Elemental Armament II',
    'SupportGemPrimalArmamentThree': 'Elemental Confluence',
    'SupportGemIngenuity': 'Cooldown Recovery I',
    'SupportGemIngenuityTwo': 'Cooldown Recovery II',
    'SupportGemAftershock': 'Aftershock I',
    'SupportGemSlamAftershocks': 'Tectonic Slams',
    'SkillGemLightningSpellOnHit': 'Thundergods Wrath',
    'SkillGemAscendancyApocalypse': 'Apocalypse',
    'SupportGemMarkOfSiphoning': 'Mark of Siphoning I',
    'SupportGemThrillOfTheKill': 'Thrill of the Kill I',
    'SupportGemExplosiveGrowth': 'Accelerated Growth',
    'SupportGemExplosiveGrowthTwo': 'Malignant Growth',
    'SupportGemFanTheFlames': 'Fan The Flames I',
    'SupportGemDeadlyCurrent': 'Coursing Current',
    'SupportGemEmpoweredSparks': 'Charged Sparks',
    'SupportGemEmpoweredSparksTwo': 'Polar Sparks',
    'SupportGemNovaProjectilesTwo': 'Burst Nova',
    'SupportGemMinionMeleeSplash': 'Minion Splash I',
    'SupportGemMinionMeleeSplashTwo': 'Minion Splash II',
    'SkillGemByrnabasTornadoCold': 'Storm Caster',
    'SkillGemByrnabasTornadoLightning': 'Storm Caster',
    'SkillGemAncientGifts': 'Wildwoods Gifts',
    'SkillGemAzmerianSwarm': 'Azmerian Swarms',
    'SkillGemGlacialClash': 'Soaring Midnight',
    'SkillGemMidnightStar': 'Midnight Zenith',
    'SkillGemAscendancyVirtuousBarrier': 'Virtuous Barrier',
    'SkillGemBlueflameBracersFrostflame': 'Frostflame',
    'SkillGemVerisiumManifestation': 'Verisium Manifestations',
    'SkillGemUniqueAtziriHerald': 'Herald of the Royal Queen',
    'SupportOlrothsConviction': 'Olroths Conviction',
    'SkillGemEnduringLegacyReservation': 'Enduring Legacy',
    'SkillGemTriggeredThunderousImpact': 'Thunderous Impact',
    'SkillGemAscendancySquireCompanion': 'Summon Squire',
    'SkillGemArcticTombPlayer': 'Arctic Tomb',
    'SkillGemLiguriumSelfSacrificePlayer': 'Self Sacrifice',
    'SupportGemAdditionalRemnant': 'Abundant Remnants I',
    'SupportGemAdditionalRemnantTwo': 'Abundant Remnants II',
    'SupportGemImpendingDoomTwo': 'Imminent Doom',
    'SupportGemImpalingBlade': 'Impaling Blade I',
    'SupportGemBloodRage': 'Bloodthirst',
    'SupportGemDismember': 'Dismember I',
    'SupportGemGrowingStorms': 'Growing Storm',
    'SupportGemPuppetMaster': 'Puppet Master I',
    'SkillGemChayulaClone': 'Keeper of the Flame',
    'SupportGemFireAncestralBoost': 'Ancestral Inferno',
    'SkillGemChayulaCloneBodySwap': 'Dreamers Path',
    'SupportGemLineageViridisLead': 'Viridis Lead',
    'SkillGemTriggeredBloodMoonCrystal': 'Bloodmoon Crystals',
    'SupportGemGalvanisingBlades': 'Galvanising Blades I',
    'SkillGemAscendancyBloodstalker': 'Bloodstalker',
    'SkillGemSummonSpiritOfNgamahu': 'Spirit of Ngamahu',
    'SkillGemBloodHarvestReservation': 'Feasting Blade',
    'SkillGemEmpoweredMedallion': 'Empower Medallion',
    'SkillGemAscendancyScapegoat': 'Scapegoat',
    'SkillGemAscendancyDartTraps': 'Dart Traps',
    'SupportGemResilientShades': 'Resilient Shades I',
    'SkillGemMaligarosPerfection': 'Maligaros Extraction',
    'SkillGemAscendancyIntoTheShadows': 'Into The Shadows',
    'SkillGemWeaverTrap': 'Weavers Trap',
    'SupportGemSandCoated': 'Sand and Death',
}


def _normalized(value: str) -> str:
    return re.sub(r"[^a-z0-9]", "", value.casefold())


def _reject_constant(value: str) -> None:
    raise ValueError(f"JSON 不支持非有限数字 {value}")


def _finite_float(value: str) -> float:
    number = float(value)
    if not math.isfinite(number):
        raise ValueError("JSON 不支持非有限数字。")
    return number


def _unique_object(pairs: List[Tuple[str, Any]]) -> Dict[str, Any]:
    result: Dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"发现重复字段 {key}，请先消除歧义。")
        result[key] = value
    return result


def _validate_rows(value: Any, path: str, allow_supports: bool) -> None:
    if not isinstance(value, list):
        raise ValueError(f"{path} 应是数组。")
    for index, row in enumerate(value):
        row_path = f"{path}[{index}]"
        if not isinstance(row, dict):
            raise ValueError(f"{row_path} 应是对象。")
        game_id = row.get("id")
        if not isinstance(game_id, str) or not game_id.strip():
            raise ValueError(f"{row_path}.id 应为非空字符串。")
        if any(ord(char) < 32 for char in game_id):
            raise ValueError(f"{row_path}.id 含有控制字符。")
        for key in ("level", "quality"):
            if key not in row:
                continue
            number = row[key]
            if (isinstance(number, bool) or not isinstance(number, (int, float))
                    or not math.isfinite(number) or number < 0 or int(number) != number):
                raise ValueError(f"{row_path}.{key} 应为非负整数。")
        if "weapon_sets" in row:
            sets = row["weapon_sets"]
            if not isinstance(sets, list) or any(
                isinstance(item, bool) or not isinstance(item, int) or item not in (1, 2, 3)
                for item in sets
            ):
                raise ValueError(f"{row_path}.weapon_sets 应只包含武器组 1、2、3。")
        if "support_skills" in row:
            if not allow_supports:
                raise ValueError(f"{row_path} 不应再包含 support_skills。")
            _validate_rows(row["support_skills"], f"{row_path}.support_skills", False)


def _validate_document(data: Any) -> Dict[str, Any]:
    if not isinstance(data, dict):
        raise ValueError("不是 poe.ninja 构筑：顶层应是对象。")
    if "passives" not in data and "skills" not in data:
        raise ValueError("不是 poe.ninja 构筑：缺少 passives 或 skills。")
    for key in ("name", "author", "ascendancy", "class", "class_key", "league"):
        if key in data and not isinstance(data[key], str):
            raise ValueError(f"{key} 应是文字。")
    if "level" in data:
        level = data["level"]
        if (isinstance(level, bool) or not isinstance(level, (int, float))
                or not math.isfinite(level) or level < 0 or int(level) != level):
            raise ValueError("level 应为非负整数。")
    if "passives" in data:
        _validate_rows(data["passives"], "passives", False)
    if "skills" in data:
        _validate_rows(data["skills"], "skills", True)

    # Unknown fields are allowed, but bounded so malformed/deep documents do not
    # turn a validation error into a recursion failure in downstream JSON stores.
    pending = [(data, 0)]
    while pending:
        value, depth = pending.pop()
        if depth > MAX_JSON_DEPTH:
            raise ValueError(f"JSON 嵌套超过 {MAX_JSON_DEPTH} 层。")
        if isinstance(value, dict):
            pending.extend((item, depth + 1) for item in value.values())
        elif isinstance(value, list):
            pending.extend((item, depth + 1) for item in value)
    return data


def _parse_document(raw: str) -> Tuple[Dict[str, Any], str]:
    if not isinstance(raw, str):
        raise ValueError("Ninja 构筑内容应是 UTF-8 文本。")
    text = raw.removeprefix("\ufeff").replace("\r\n", "\n").replace("\r", "\n")
    try:
        size = len(text.encode("utf-8"))
    except UnicodeEncodeError as exc:
        raise ValueError("Ninja 构筑含有无效 Unicode 字符。") from exc
    if size > MAX_BUILD_BYTES:
        raise ValueError("Ninja 构筑文件不能超过 10 MB。")
    try:
        data = json.loads(
            text,
            object_pairs_hook=_unique_object,
            parse_constant=_reject_constant,
            parse_float=_finite_float,
        )
    except json.JSONDecodeError as exc:
        raise ValueError(f"Ninja JSON 格式无效：{exc.msg}（第 {exc.lineno} 行）。") from exc
    except RecursionError as exc:
        raise ValueError("Ninja JSON 嵌套过深。") from exc
    return _validate_document(data), text


@lru_cache(maxsize=1)
def _skill_reference() -> Dict[str, Any]:
    """Load current public skill names, indexed without inventing ID aliases."""
    path = DATA_DIR / _SKILL_FILE
    by_key: Dict[str, Dict[str, Dict[str, Any]]] = defaultdict(dict)
    count = 0
    try:
        with path.open("r", encoding="utf-8") as handle:
            for line_number, line in enumerate(handle, 1):
                if not line.strip():
                    continue
                try:
                    row = json.loads(line)
                except json.JSONDecodeError as exc:
                    raise ValueError(f"技能库第 {line_number} 行无效。") from exc
                if not isinstance(row, dict):
                    raise ValueError(f"技能库第 {line_number} 行不是对象。")
                slug = row.get("slug")
                english = row.get("english_name")
                if not isinstance(slug, str) or not slug or not isinstance(english, str) or not english:
                    continue
                count += 1
                for key in {_normalized(english), _normalized(slug)}:
                    if key:
                        by_key[key][slug] = row
    except (OSError, ValueError) as exc:
        return {"by_key": {}, "count": 0, "error": str(exc)}
    return {"by_key": dict(by_key), "count": count, "error": ""}


def _load_json(path: Path) -> Any:
    with path.open("r", encoding="utf-8") as handle:
        return json.load(handle)


@lru_cache(maxsize=1)
def _passive_reference() -> Dict[str, Any]:
    """Crosswalk Ninja's stable passive IDs to current poe2db graph node IDs."""
    errors: List[str] = []
    graph: Dict[str, Any] = {}
    raw_tree: Dict[str, Any] = {}
    try:
        graph = _load_json(DATA_DIR / _GRAPH_FILE)
        if not isinstance(graph, dict) or not isinstance(graph.get("nodes"), dict):
            raise ValueError("天赋图谱缺少 nodes 对象。")
    except (OSError, ValueError) as exc:
        errors.append(f"graph: {exc}")
        graph = {}
    nodes = graph.get("nodes") or {}
    by_ninja_id: Dict[str, set] = defaultdict(set)
    compact_ids_path = DATA_DIR / _NINJA_IDS_FILE
    raw_tree_path = DATA_DIR / _RAW_TREE_FILE
    if compact_ids_path.is_file() and not raw_tree_path.is_file():
        try:
            compact_map = _load_json(compact_ids_path)
            if not isinstance(compact_map, dict):
                raise ValueError("ninja_passive_ids 缺少映射对象。")
            for node_id, ninja_key in compact_map.items():
                if str(node_id) in nodes and isinstance(ninja_key, str) and ninja_key:
                    by_ninja_id[ninja_key].add(str(node_id))
        except (OSError, ValueError) as exc:
            errors.append(f"raw_tree: {exc}")
    else:
        try:
            raw_tree = _load_json(raw_tree_path)
            if not isinstance(raw_tree, dict) or not isinstance(raw_tree.get("nodes"), dict):
                raise ValueError("原始天赋树缺少 nodes 对象。")
        except (OSError, ValueError) as exc:
            if compact_ids_path.is_file():
                try:
                    compact_map = _load_json(compact_ids_path)
                    for node_id, ninja_key in (compact_map or {}).items():
                        if str(node_id) in nodes and isinstance(ninja_key, str) and ninja_key:
                            by_ninja_id[ninja_key].add(str(node_id))
                    raw_tree = {}
                except (OSError, ValueError):
                    errors.append(f"raw_tree: {exc}")
                    raw_tree = {}
            else:
                errors.append(f"raw_tree: {exc}")
                raw_tree = {}
        for node_id, row in (raw_tree.get("nodes") or {}).items():
            if (str(node_id) in nodes and isinstance(row, dict)
                    and isinstance(row.get("id"), str) and row["id"]):
                by_ninja_id[row["id"]].add(str(node_id))

    ascendancy_names: Dict[str, str] = {}
    for group in graph.get("class_groups") or []:
        if not isinstance(group, dict):
            continue
        for ascendancy in group.get("ascendancies") or []:
            if not isinstance(ascendancy, dict):
                continue
            internal_id = ascendancy.get("id")
            label = ascendancy.get("name")
            if isinstance(internal_id, str) and isinstance(label, str) and label:
                ascendancy_names[internal_id] = label.split("(", 1)[0].strip()

    meta = graph.get("meta") or {}
    return {
        "nodes": nodes,
        "by_ninja_id": dict(by_ninja_id),
        "ascendancy_names": ascendancy_names,
        "data_version": str(meta.get("data_version") or ""),
        "generated_at": str(meta.get("generated_at") or ""),
        "errors": errors,
    }


def _skill_keys(game_id: str) -> List[str]:
    if not game_id.startswith("Metadata/Items/"):
        return []
    tail = game_id.rsplit("/", 1)[-1]
    keys = {_normalized(tail)} if tail else set()
    alias = _VERIFIED_ID_ALIASES.get(tail) if game_id.startswith("Metadata/Items/Gems/") else None
    if alias:
        keys.add(_normalized(alias))
    for prefix in ("SupportGem", "SkillGem", "ItemGem", "GrantedSkill"):
        if tail.startswith(prefix):
            tail = tail[len(prefix):]
            break
    if tail:
        keys.add(_normalized(tail))
    # Current supports use I/II/III/IV while some Ninja IDs end in One/Two/... .
    tier = re.match(r"^(.*?)(One|Two|Three|Four)$", tail)
    if tier and tier.group(1):
        numeral = {"One": "i", "Two": "ii", "Three": "iii", "Four": "iv"}[tier.group(2)]
        keys.add(_normalized(tier.group(1)) + numeral)
    return sorted(key for key in keys if key)


def _is_support_row(row: Dict[str, Any]) -> bool:
    category = str(row.get("category") or "")
    return category in _SUPPORT_CATEGORIES


def _resolve_skill(game_id: str, support_context: bool, reference: Dict[str, Any]) -> Tuple[str, str, str, str]:
    """Return ``(display_name, status, reason, catalog_slug)`` without guessing."""
    if reference.get("error"):
        return game_id, "reference_unavailable", reference["error"], ""
    keys = _skill_keys(game_id)
    if not keys:
        return game_id, "unmapped", "unsupported_id_namespace", ""
    matches: Dict[str, Dict[str, Any]] = {}
    for key in keys:
        matches.update((reference.get("by_key") or {}).get(key, {}))
    if not matches:
        return game_id, "unmapped", "no_current_catalog_match", ""

    explicit_support = game_id.rsplit("/", 1)[-1].startswith("SupportGem")
    filtered = {
        slug: row for slug, row in matches.items()
        if _is_support_row(row) == (True if explicit_support else support_context)
    }
    # An explicit SupportGem ID is authoritative.  For IDs without that prefix,
    # only use the socket context when it actually removes ambiguity.
    choices = filtered if explicit_support or len(filtered) != len(matches) else matches
    if not choices:
        return game_id, "unmapped", "catalog_type_conflict", ""
    if len(choices) == 1:
        slug, row = next(iter(choices.items()))
        return str(row.get("english_name") or row.get("name") or game_id), "mapped", "", slug
    return game_id, "ambiguous", "multiple_current_catalog_matches", ""


def _skill_snapshot(row: Dict[str, Any], support_context: bool, reference: Dict[str, Any],
                    warnings: List[Dict[str, Any]]) -> Dict[str, Any]:
    game_id = row["id"]
    name, status, reason, catalog_slug = _resolve_skill(game_id, support_context, reference)
    result: Dict[str, Any] = {
        "id": game_id,
        "name": name,
        "mapping_status": status,
    }
    if status == "mapped":
        result["catalog_slug"] = catalog_slug
    else:
        result["mapping_reason"] = reason
        warnings.append({"code": f"{status}_skill", "id": game_id, "detail": reason})
    for key in ("level", "quality"):
        if key in row:
            result[key] = int(row[key])
    if "support_skills" in row:
        result["supports"] = [
            _skill_snapshot(support, True, reference, warnings)
            for support in row["support_skills"]
        ]
    return result


def _resolve_ascendancy(raw: str, reference: Dict[str, Any]) -> str:
    mapped = (reference.get("ascendancy_names") or {}).get(raw)
    return mapped or raw


def parse_ninja_build(raw: str) -> Dict[str, Any]:
    """Parse a Ninja ``.build`` string into a ``normalize_with_db`` snapshot.

    Malformed JSON/schema data raises ``ValueError``.  Valid documents with IDs
    absent from, or ambiguous against, the local public catalogues still import:
    their original IDs are retained and explicit warnings are returned.
    """
    data, text = _parse_document(raw)
    digest = hashlib.sha256(text.encode("utf-8")).hexdigest()
    skill_reference = _skill_reference() if data.get("skills") else {
        "by_key": {}, "count": 0, "error": ""
    }
    passive_reference = _passive_reference() if data.get("passives") else {
        "nodes": {}, "by_ninja_id": {}, "ascendancy_names": {},
        "data_version": "", "generated_at": "", "errors": [],
    }

    warnings: List[Dict[str, Any]] = []
    if data.get("skills") and skill_reference.get("error"):
        warnings.append({
            "code": "local_skill_reference_unavailable",
            "detail": skill_reference["error"],
        })
    if data.get("passives"):
        for error in passive_reference.get("errors") or []:
            warnings.append({"code": "local_passive_reference_incomplete", "detail": error})

    skills = [
        _skill_snapshot(row, False, skill_reference, warnings)
        for row in data.get("skills") or []
    ]
    skill_total = len(skills) + sum(len(skill.get("supports") or []) for skill in skills)
    skill_mapped = sum(
        1 for skill in [entry for group in skills for entry in [group] + (group.get("supports") or [])]
        if skill.get("mapping_status") == "mapped"
    )

    passive_records: List[Dict[str, Any]] = []
    passive_hashes: List[str] = []
    weapon_sets: Dict[int, set] = {1: set(), 2: set(), 3: set()}
    seen_passives = set()
    nodes = passive_reference.get("nodes") or {}
    for row in data.get("passives") or []:
        game_id = row["id"]
        record: Dict[str, Any] = {"id": game_id}
        node_id = ""
        if game_id.startswith("QuestFlagRewardPassive"):
            status, reason = "quest_reward", "not_a_passive_tree_node"
        elif game_id in nodes:
            node_id, status, reason = game_id, "mapped", ""
        else:
            candidates = (passive_reference.get("by_ninja_id") or {}).get(game_id) or set()
            if len(candidates) == 1:
                node_id, status, reason = next(iter(candidates)), "mapped", ""
            elif len(candidates) > 1:
                status, reason = "ambiguous", "multiple_current_tree_nodes"
            else:
                status, reason = "unmapped", "no_current_tree_match"
        record["mapping_status"] = status
        if node_id:
            record["node_id"] = node_id
            if node_id not in seen_passives:
                passive_hashes.append(node_id)
                seen_passives.add(node_id)
        elif status != "quest_reward":
            # Keep unknown IDs visible to callers even though normalize_with_db
            # cannot resolve them against its passive-node table.
            if game_id not in seen_passives:
                passive_hashes.append(game_id)
                seen_passives.add(game_id)
        if status not in ("mapped", "quest_reward"):
            record["mapping_reason"] = reason
            warnings.append({"code": f"{status}_passive", "id": game_id, "detail": reason})
        if "weapon_sets" in row:
            memberships = list(row["weapon_sets"])
            record["weapon_sets"] = memberships
            for membership in memberships:
                if node_id:
                    weapon_sets[membership].add(node_id)
        passive_records.append(record)

    raw_ascendancy = data.get("ascendancy") or ""
    character: Dict[str, Any] = {
        "name": data.get("name") or "",
        "account": "",
        "ascendancy_raw": _resolve_ascendancy(raw_ascendancy, passive_reference),
        "league": data.get("league") or "",
    }
    if data.get("author"):
        character["author"] = data["author"]
    if "level" in data:
        character["level"] = int(data["level"])
    class_raw = data.get("class_key") or data.get("class") or ""
    if class_raw:
        character["class_raw"] = class_raw

    local_reference: Dict[str, Any] = {
        "skill_records": skill_reference.get("count", 0),
    }
    if data.get("passives"):
        local_reference.update({
            "passive_tree_version": passive_reference.get("data_version") or "",
            "passive_tree_generated_at": passive_reference.get("generated_at") or "",
        })

    return {
        "source": "ninja_build",
        "source_label": SOURCE_LABEL,
        "source_key": f"ninja:{digest}",
        "source_digest": digest,
        "source_digest_algorithm": "sha256",
        "character": character,
        "ninja_ascendancy": raw_ascendancy,
        # Empty collections mean unavailable, not zero-valued character data.
        "items": [],
        "jewels": [],
        "stats": {},
        "skills": skills,
        "passive_hashes": passive_hashes,
        "weapon_set_1_hashes": sorted(weapon_sets[1]),
        "weapon_set_2_hashes": sorted(weapon_sets[2]),
        "weapon_set_3_hashes": sorted(weapon_sets[3]),
        "ninja_passives": passive_records,
        "unavailable_fields": ["items", "jewels", "stats", "active_weapon_set"],
        "local_reference": local_reference,
        "import_summary": {
            "passive_records": len(passive_records),
            "unique_passive_ids": len(seen_passives),
            "skill_groups": len(skills),
            "skill_and_support_gems": skill_total,
            "mapped_skill_and_support_gems": skill_mapped,
            "warning_count": len(warnings),
        },
        "import_warnings": warnings,
    }
