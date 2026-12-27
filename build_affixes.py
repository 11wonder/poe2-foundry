"""Read-only equipment tooltip projection. Never persist inferred tiers or history."""
from collections import defaultdict
from functools import lru_cache
from pathlib import Path
import re
import unicodedata

from game_data import same_modifier
from equipment_data import catalog, crafting_pictures, records

ASSETS = Path(__file__).resolve().parent / "assets"
SOCKETS = {"Rune", "UniqueRune", "SoulCore", "Idol", "AbyssalEye", "CongealedMist", "socketable"}
CRAFTS = {"essence", "perfect_essence"}
NUMBER = re.compile(r"\((\d+(?:\.\d+)?)\s*[—–−-]\s*(\d+(?:\.\d+)?)\)|(\d+(?:\.\d+)?)")


def pattern(text):
    values = []

    def capture(match):
        values.append((float(match[1] or match[3]), float(match[2] or match[3])))
        return "#"

    text = unicodedata.normalize("NFKC", text).casefold().replace("’", "'")
    text = re.sub(r"^(?:羁绊|绑定|bonded)\s*:\s*", "", text)
    key = re.sub(r"\s+", "", NUMBER.sub(capture, text))
    return key, values


def _variants(line):
    for options in ("力量、敏捷或智慧", "Strength, Dexterity or Intelligence"):
        if options in line:
            variants = [line.replace(options, value) for value in re.split(r"、|或|, | or ", options)]
            return [re.sub(r"^(力量|敏捷|智慧)\s+(\+.+)$", r"\2 \1", text) for text in variants]
    return [line]


@lru_cache(maxsize=1)
def index():
    bases = {}
    for item in catalog()["items"]:
        if not item["unique"]:
            for key in ("en", "name", "slug"):
                if item[key]:
                    bases[item[key].casefold()] = item["modCategory"]
    pictures = crafting_pictures()
    bones = defaultdict(list)
    for row in records("crafting/poe2_crafting.jsonl"):
        if row.get("category") == "亵渎":
            bones[row.get("slug", "").split("_")[-1]].append(row)
    buckets = defaultdict(list)
    families = defaultdict(set)
    zh_rows = list(records("poe2_mods.jsonl"))
    en_rows = list(records("en/poe2_mods.jsonl"))
    for zh, en in zip(zh_rows, en_rows):
        if not same_modifier(zh, en):
            en = {}
        source = zh.get("source_key")
        category = zh.get("category")
        if source not in SOCKETS | CRAFTS | {"normal", "bonded", "desecrated", "corrupted", "corruption_upgrade"}:
            continue
        parts = str(zh.get("text") or "").split(" / ")
        other = str(en.get("text") or "").split(" / ")
        signature = tuple(pattern(part)[0] for part in parts)
        family = (category, zh.get("affix_type"), tuple(zh.get("mod_family") or []), source, signature)
        families[family].add(zh.get("level"))
        row = {"cn": zh, "en": en, "family": family, "parts": len(parts)}
        for lang, lines in (("cn", parts), ("en", other)):
            if len(lines) != len(parts):
                continue
            for number, line in enumerate(lines):
                for variant in _variants(line):
                    key, bounds = pattern(variant)
                    if key:
                        buckets[category, key].append((row, number, bounds, lang))
    for rows in buckets.values():
        for row, _, _, _ in rows:
            if "tier" not in row:
                row["tier"] = 1 + sum(level > row["cn"]["level"] for level in families[row["family"]] if level is not None)
    return bases, buckets, pictures, bones


def _effects(row, english):
    record = row["en"] if english and row["en"] else row["cn"]
    return str(record.get("text") or "").split(" / ")


def _source(row, english, socket_names):
    _, _, pictures, _ = index()
    zh, en = row["cn"], row["en"]
    kind = zh.get("source_key")
    name = en.get("name") or ""
    known = kind in SOCKETS | {"bonded"} and any(
        value and value.casefold() in socket_names for value in (name, zh.get("name")))
    picture = pictures.get(name, {})
    return {
        "name": name if english and name else zh.get("name") or "", "en": name, "type": kind,
        "confirmed": known, "icon": picture.get("icon", ""), "description": picture.get("description", ""),
        "effects": _effects(row, english), "level": zh.get("level"),
        "category": en.get("category") if english else zh.get("category"),
        "candidate": True,
    }


def _bones(row, english, ilvl):
    zh = row["cn"]
    group = zh.get("category_group") or ""
    kind = ("Jawbone" if "武器" in group or zh.get("category") == "箭袋" else
            "Collarbone" if group == "饰品" else "Cranium" if group == "珠宝" else "Rib")
    for bone in index()[3][kind]:
        levels = [int(match[0]) for prop in bone.get("properties") or []
                  for match in [re.search(r"\d+", prop)] if match and "最低词缀等级" in prop]
        if levels and ilvl and ilvl < levels[0]:
            continue
        filename = Path(bone.get('image_file') or '').name
        icon = f'/crafting-images/{filename}' if filename and (ASSETS.parent / 'output/crafting/images' / filename).is_file() else ''
        yield {
            "type": "desecrated", "name": bone.get("name_en") if english else bone.get("name"),
            "en": bone.get("name_en") or "", "icon": icon,
            "effects": bone.get("explicit_mods") or [],
            "description": " · ".join(list(bone.get("properties") or []) + [bone.get("description") or ""]).strip(" ·"),
            "category": bone.get("restriction"), "candidate": True,
        }


def _match(lines, category, allowed, ilvl):
    # Multi-line alloys require distinct matching lines from the same item/pool.
    by_row = {}
    for position, line in enumerate(lines):
        key, values = pattern(line)
        for row, number, bounds, _ in index()[1].get((category, key), ()):
            zh = row["cn"]
            source = zh.get("source_key")
            if source not in allowed or len(values) != len(bounds):
                continue
            if source == "normal" and ilvl and zh.get("level") is not None and zh["level"] > ilvl:
                continue
            if source == "bonded" and not re.match(r"^(羁绊|绑定|Bonded)\s*[:：]", line, re.I):
                continue
            if any(actual != expected or not min(low, high) <= actual <= max(low, high)
                   for (actual, expected), (low, high) in zip(values, bounds)):
                continue
            rolls = [{"value": actual, "low": low, "high": high,
                      "pct": round(100 * (actual - low) / (high - low))}
                     for (actual, _), (low, high) in zip(values, bounds) if low != high]
            choices = by_row.setdefault(id(row), (row, defaultdict(list)))[1]
            choices[number].append((position, rolls))
    found = defaultdict(list)
    for row, choices in by_row.values():
        if len(choices) != row["parts"]:
            continue
        if row["parts"] == 1:
            for position, rolls in choices[0]:
                found[position].append((row, rolls, None))
            continue
        taken = {}
        for number in range(row["parts"]):
            match = next(((position, rolls) for position, rolls in choices[number] if position not in taken), None)
            if not match:
                break
            taken[match[0]] = match[1]
        if len(taken) == row["parts"]:
            for position, rolls in taken.items():
                found[position].append((row, rolls, min(taken)))
    return found


def _lines(item, field):
    value = item.get(field)
    if field == "explicits" and not value:
        # Legacy jewel snapshots use a single `mods` array instead.
        value = item.get("mods")
    return [line for line in value or [] if isinstance(line, str)]


# Paired names from poe2db.tw/{us,cn}/Pale_Sovereigns_Demand.
_AFFINITY_ZH = {
    "Lesser Molten Affinity": "低阶熔火亲和",
    "Lesser Glacial Affinity": "低阶冰川亲和",
    "Lesser Fulmination Affinity": "低阶雷鸣亲和",
    "Lesser Entropy Affinity": "低阶熵增亲和",
    "Lesser Impact Affinity": "低阶冲击亲和",
    "Lesser Leadership Affinity": "低阶统御亲和",
    "Lesser Vitae Affinity": "低阶生机亲和",
    "Lesser Anima Affinity": "低阶灵魄亲和",
    "Lesser Resilience Affinity": "低阶坚韧亲和",
    "Lesser Elusion Affinity": "低阶闪避亲和",
    "Lesser Aegis Affinity": "低阶护盾亲和",
    "Lesser Menace Affinity": "低阶威慑亲和",
    "Lesser Agility Affinity": "低阶灵巧亲和",
    "Lesser Influence Affinity": "低阶影响亲和",
    "Lesser Assault Affinity": "低阶强袭亲和",
    "Lesser Arcana Affinity": "低阶秘法亲和",
    "Lesser Defiance Affinity": "低阶抗争亲和",
    "Lesser Wasting Affinity": "低阶耗散亲和",
    "Lesser Bewitchment Affinity": "低阶蛊惑亲和",
    "Moderate Molten Affinity": "中阶熔火亲和",
    "Moderate Scorching Affinity": "中阶酷热亲和",
    "Moderate Infernal Affinity": "中阶狱炎亲和",
    "Moderate Glacial Affinity": "中阶冰川亲和",
    "Moderate Arctic Affinity": "中阶极地亲和",
    "Moderate Gelid Affinity": "中阶冰寒亲和",
    "Moderate Fulmination Affinity": "中阶雷鸣亲和",
    "Moderate Static Affinity": "中阶静电亲和",
    "Moderate Charged Affinity": "中阶充能亲和",
    "Moderate Entropy Affinity": "中阶熵增亲和",
    "Moderate Viscera Affinity": "中阶脏腑亲和",
    "Moderate Lancing Affinity": "中阶突刺亲和",
    "Moderate Subdual Affinity": "中阶压制亲和",
    "Moderate Crushing Affinity": "中阶碾压亲和",
    "Moderate Osteomancy Affinity": "中阶白骨法术亲和",
    "Moderate Root Affinity": "中阶根须亲和",
    "Moderate Leadership Affinity": "中阶统御亲和",
    "Moderate Horde Affinity": "中阶部族亲和",
    "Moderate Bond Affinity": "中阶羁绊亲和",
    "Moderate Adjuration Affinity": "中阶号令亲和",
    "Moderate Vitae Affinity": "中阶生机亲和",
    "Moderate Thirst Affinity": "中阶渴求亲和",
    "Moderate Hunger Affinity": "中阶饥饿亲和",
    "Moderate Sanguimancy Affinity": "中阶血咒亲和",
    "Moderate Anima Affinity": "中阶灵魄亲和",
    "Moderate Welling Affinity": "中阶涌流亲和",
    "Moderate Satiety Affinity": "中阶饱足亲和",
    "Moderate Resilience Affinity": "中阶坚韧亲和",
    "Moderate Elusion Affinity": "中阶闪避亲和",
    "Moderate Aegis Affinity": "中阶护盾亲和",
    "Moderate Initiative Affinity": "中阶先机亲和",
    "Moderate Marksman Affinity": "中阶神射亲和",
    "Moderate Reaper Affinity": "中阶收割亲和",
    "Moderate Skulking Affinity": "中阶匿踪亲和",
    "Moderate Agility Affinity": "中阶灵巧亲和",
    "Moderate Tumble Affinity": "中阶翻滚亲和",
    "Moderate Alacrity Affinity": "中阶迅捷亲和",
    "Moderate Influence Affinity": "中阶影响亲和",
    "Moderate Vigour Affinity": "中阶活力亲和",
    "Moderate Morale Affinity": "中阶士气亲和",
    "Moderate Enhancement Affinity": "中阶强化亲和",
    "Moderate Bastion Affinity": "中阶堡垒亲和",
    "Moderate Berserk Affinity": "中阶盛怒亲和",
    "Moderate Flow Affinity": "中阶流转亲和",
    "Moderate Boast Affinity": "中阶夸耀亲和",
    "Moderate Monument Affinity": "中阶丰碑亲和",
    "Moderate Siege Affinity": "中阶攻城亲和",
    "Moderate Slinger Affinity": "中阶投射亲和",
    "Moderate Idolatry Affinity": "中阶偶像崇拜亲和",
    "Moderate Principle Affinity": "中阶信条亲和",
    "Moderate Dispersion Affinity": "中阶弥散亲和",
    "Moderate Insulation Affinity": "中阶隔绝亲和",
    "Moderate Conduction Affinity": "中阶传导亲和",
    "Moderate Order Affinity": "中阶秩序亲和",
    "Moderate Virulence Affinity": "中阶毒力亲和",
    "Moderate Anemia Affinity": "中阶贫血亲和",
    "Moderate Bewitchment Affinity": "中阶蛊惑亲和",
    "Moderate Ruination Affinity": "中阶毁灭亲和",
    "Moderate Liturgy Affinity": "中阶圣礼亲和",
    "Greater Molten Affinity": "高阶熔火亲和",
    "Greater Glacial Affinity": "高阶冰川亲和",
    "Greater Fulmination Affinity": "高阶雷鸣亲和",
    "Greater Entropy Affinity": "高阶熵增亲和",
    "Greater Impact Affinity": "高阶冲击亲和",
    "Greater Leadership Affinity": "高阶统御亲和",
    "Greater Vitae Affinity": "高阶生机亲和",
    "Greater Anima Affinity": "高阶灵魄亲和",
    "Greater Resilience Affinity": "高阶坚韧亲和",
    "Greater Elusion Affinity": "高阶闪避亲和",
    "Greater Aegis Affinity": "高阶护盾亲和",
    "Greater Menace Affinity": "高阶威慑亲和",
    "Greater Agility Affinity": "高阶灵巧亲和",
    "Greater Influence Affinity": "高阶影响亲和",
    "Greater Assault Affinity": "高阶强袭亲和",
    "Greater Arcana Affinity": "高阶秘法亲和",
    "Greater Defiance Affinity": "高阶抗争亲和",
    "Greater Wasting Affinity": "高阶耗散亲和",
    "Greater Bewitchment Affinity": "高阶蛊惑亲和",
}


@lru_cache(maxsize=1)
def _affinities():
    jewel = next((row for row in records("uniques/poe2_uniques.jsonl")
                  if row.get("slug") == "Pale_Sovereigns_Demand"), {})
    result = {}
    for row in jewel.get("affinity_mods", []):
        name = row.partition("】")[2].partition(" [")[0]
        if name in _AFFINITY_ZH:
            for alias in (name, _AFFINITY_ZH[name]):
                result[alias.casefold()] = (name, row.partition(" — ")[2])
    return result


def _affinity_detail(line, english):
    key = re.sub(r"^(?:Grants |获得|獲得)\s*", "", line.strip(), flags=re.I)
    match = _affinities().get(key.casefold())
    if not match:
        return None
    name, effects = match
    return {"name": name if english else _AFFINITY_ZH[name], "tier": "A",
            "pattern": effects, "affinity": True}


def details(item, english=False):
    if (item.get("db_slug") == "Pale_Sovereigns_Demand" or
            item.get("name") in ("Pale Sovereign's Demand", "苍白王谕", "蒼白王諭")):
        return {"explicits": [_affinity_detail(line, english)
                               for line in _lines(item, "explicits")]}

    bases = index()[0]
    category = next((bases[str(key).casefold()]
                     for key in (item.get("base_type_en"), item.get("base_type"), item.get("name"))
                     if key and str(key).casefold() in bases), None)
    if not category:
        return {}
    out = {}
    names = {value.casefold() for value in item.get("socketed_runes") or [] if isinstance(value, str)}
    unique = str(item.get("rarity") or "").lower() in ("unique", "暗金", "传奇", "傳奇")
    groups = (("rune_mods", SOCKETS | {"bonded"}), ("desecrated", {"desecrated", "normal"}),
              ("explicits", {"normal"} | CRAFTS), ("implicits", {"corrupted", "corruption_upgrade"}))
    for field, allowed in groups:
        lines = _lines(item, field)
        if not lines or (unique and field != "rune_mods") or (field == "implicits" and not item.get("corrupted")):
            continue
        result = [None] * len(lines)
        for position, options in _match(lines, category, allowed, int(item.get("ilvl") or 0)).items():
            best = max(option[0]["parts"] for option in options)
            options = [option for option in options if option[0]["parts"] == best]
            options.sort(key=lambda option: option[0]["cn"].get("source_key") != "normal")
            row, rolls, group = options[0]
            zh = row["cn"]
            source = zh.get("source_key")
            normal_tiers = {option[0]["tier"] for option in options if option[0]["cn"].get("source_key") == "normal"}
            tier = "T" + str(row["tier"]) if source == "normal" and len(normal_tiers) == 1 else ""
            if field == "rune_mods":
                tier = "R"
            elif field == "implicits":
                tier = "V"
            elif source in CRAFTS:
                tier = "C"
            elif source == "desecrated":
                tier = "D"
            sources = {}
            for option in options:
                if option[0]["cn"].get("source_key") in CRAFTS | SOCKETS | {"bonded"}:
                    candidate = _source(option[0], english, names)
                    sources[candidate["name"]] = candidate
            choices = list(sources.values())
            if field == "rune_mods" and any(candidate["confirmed"] for candidate in choices):
                choices = [candidate for candidate in choices if candidate["confirmed"]]
            if field == "desecrated":
                choices = list(_bones(row, english, int(item.get("ilvl") or 0)))
            label = row["en"] if english and row["en"] else zh
            result[position] = {
                "tier": tier, "rolls": rolls, "group": group, "sources": choices[:6], "level": zh.get("level"),
                "name": label.get("name"), "side": label.get("affix_type"), "pattern": label.get("text"),
                "inferred": True,
            }
        out[field] = result
    return out


def _rehydrate_pob(record):
    """Fill only missing panel_values from the card's own stored PoB source."""
    snapshot = record.get("snapshot") or {}
    if not record.get("source_pob_code"):
        return
    if not isinstance(snapshot, dict):
        return
    if all(isinstance(item, dict) and "panel_values" in item
           for key in ("items", "squire_items", "jewels") for item in snapshot.get(key) or []):
        return
    from build_diagnosis import parse_pob_code
    try:
        original = parse_pob_code(record["source_pob_code"])
    except (ValueError, KeyError, TypeError, AttributeError):
        return
    for key in ("items", "squire_items"):
        by_slot = {item.get("slot"): item for item in original.get(key) or []
                   if item.get("slot") != "Flask"}
        for item in snapshot.get(key) or []:
            raw = by_slot.get(item.get("slot"))
            if (raw and isinstance(raw.get("panel_values"), dict)
                    and raw.get("name") == item.get("name") and raw.get("ilvl") == item.get("ilvl")
                    and "panel_values" not in item):
                item["panel_values"] = dict(raw["panel_values"])
    original_jewels = original.get("jewels") or []
    for position, item in enumerate(snapshot.get("jewels") or []):
        raw = next((jewel for jewel in original_jewels
                    if jewel.get("socket") == item.get("socket") and jewel.get("name") == item.get("name")), None)
        if raw is None and position < len(original_jewels):
            raw = original_jewels[position]
        if raw and isinstance(raw.get("panel_values"), dict) and "panel_values" not in item:
            item["panel_values"] = dict(raw["panel_values"])


def decorate(record, lang):
    """Add response-only tooltip fields to every equipped/squire/jewel item."""
    from equipment_panel import panel
    from granted_skill import resolve
    _rehydrate_pob(record)
    snapshot = record.get("snapshot") or {}
    if not isinstance(snapshot, dict):
        return record
    for key in ("items", "squire_items", "jewels"):
        for item in snapshot.get(key) or []:
            if not isinstance(item, dict):
                continue
            item["panel"] = panel(item, lang == "en")
            granted = item.get("granted_skills") or []
            item["skill_details"] = [resolve(line, lang) if isinstance(line, str) else None for line in granted]
            try:
                item["affix_details"] = details(item, lang == "en")
            except (ValueError, TypeError, AttributeError, KeyError, IndexError):
                item["affix_details"] = {}
    return record
