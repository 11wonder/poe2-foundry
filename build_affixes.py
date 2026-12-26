"""Read-only equipment tooltip projection. Never persist inferred tiers or history."""
from collections import defaultdict
from functools import lru_cache
from pathlib import Path
import re
import unicodedata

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
        if any(zh.get(key) != en.get(key) for key in ("category_slug", "source_key", "mod_family", "level")):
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


def details(item, english=False):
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
