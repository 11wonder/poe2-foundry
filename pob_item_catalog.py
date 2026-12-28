"""Read-only bilingual equipment catalog for the native PoB2 item editor.

Only the tracked JSONL catalog files are read.  This module does not import the
runtime, inspect builds, access the network, or expose source-row metadata in
public projections.  Domain/pairing rules are the small data-only subset of
PR13's build_catalog.py; no generated catalog or JavaScript assets are copied.
"""
from __future__ import annotations

from collections import defaultdict, deque
from functools import lru_cache
import hashlib
import json
from pathlib import Path
import re

_OUTPUT_DIR = Path(__file__).resolve().parent / "output"
_PAGE_SIZE = 50
_ATTRIBUTE_BASES = {"护甲", "头盔", "手套", "鞋子"}
_SLOT_TYPES = {
    "Body Armour": {"护甲"}, "Helmet": {"头盔"}, "Gloves": {"手套"},
    "Boots": {"鞋子"}, "Belt": {"腰带"}, "Ring": {"戒指"},
    "Amulet": {"项链"}, "Charm": {"咒符"},
    "Flask": {"生命药剂", "魔力药剂"}, "Jewel": {"珠宝"},
    # v0.3.1 has no coin base rows; accept the native slot without inventing any.
    "Coin": set(),
}
_SIDE_ZH = {"前缀": "prefix", "后缀": "suffix"}
_SIDE_EN = {"Prefix": "prefix", "Suffix": "suffix"}
_INTERNAL_LINE = re.compile(
    r"^(?:local .*hidden|unique id:|source:|https?://|[-=]{3,})", re.I)


def _string(value: object) -> str:
    return value.strip() if isinstance(value, str) else ""


def _strings(value: object) -> list[str]:
    if not isinstance(value, list):
        return []
    return [text for entry in value
            if isinstance(entry, str) and (text := _string(entry))]


def _read_jsonl(relative: str) -> list[dict]:
    path = _OUTPUT_DIR / relative
    if not path.is_file():
        return []
    rows = []
    try:
        with path.open(encoding="utf-8") as source:
            for line in source:
                if not line.strip():
                    continue
                row = json.loads(line)
                if not isinstance(row, dict):
                    raise ValueError
                rows.append(row)
    except (OSError, UnicodeError, ValueError) as exc:
        raise ValueError("物品数据无效。") from exc
    return rows


def _visible_lines(lines: list[str]) -> list[str]:
    return [line for line in lines if not _INTERNAL_LINE.match(line)]


def _pair_bases(zh_rows: list[dict], en_rows: list[dict]) -> list[dict | None]:
    """Slug + English name + class prevents Energy Blade slug collisions."""
    index = defaultdict(deque)
    for row in en_rows:
        key = (_string(row.get("slug")), _string(row.get("name_en")),
               _string(row.get("category_slug")))
        index[key].append(row)
    paired = []
    for row in zh_rows:
        key = (_string(row.get("slug")), _string(row.get("name_en")),
               _string(row.get("category_slug")))
        bucket = index[key]
        paired.append(bucket.popleft() if bucket else None)
    return paired


def _pair_uniques(zh_rows: list[dict], en_rows: list[dict]) -> list[dict | None]:
    index = defaultdict(list)
    for row in en_rows:
        index[_string(row.get("slug"))].append(row)
    paired = []
    for row in zh_rows:
        matches = index[_string(row.get("slug"))]
        paired.append(matches.pop(0) if len(matches) == 1 else None)
    return paired


def _mod_category(row: dict, valid: set[str]) -> str:
    category = _string(row.get("category"))
    if category in _ATTRIBUTE_BASES:
        attributes = [name for name in ("str", "dex", "int")
                      if isinstance(row.get(f"req_{name}"), (int, float))
                      and not isinstance(row.get(f"req_{name}"), bool)
                      and row[f"req_{name}"] > 0]
        suffix = f"({'_'.join(attributes)})" if attributes else ""
        category += suffix
    return category if category in valid else ""


def _unique_base(zh_row: dict, en_row: dict | None,
                 zh_index: dict[str, dict], en_index: dict[str, dict]):
    english = _string((en_row or {}).get("base_type"))
    zh_base = zh_index.get(english)
    en_base = en_index.get(english)
    if (zh_base is None or en_base is None
            or _string(zh_base.get("category_slug"))
            != _string(en_base.get("category_slug"))):
        return None, None
    return zh_base, en_base


def _icon(filename: object, kind: str) -> str:
    name = Path(_string(filename)).name
    if not name:
        return ""
    directory = _OUTPUT_DIR / kind / "images"
    return f"/{kind[:-1]}-images/{name}" if (directory / name).is_file() else ""


def _mod_key(row: dict, numbers: bool) -> tuple:
    side = {"前綴": "Prefix", "後綴": "Suffix", "前缀": "Prefix", "后缀": "Suffix"}.get(
        _string(row.get("affix_type")), _string(row.get("affix_type")))
    numeric = tuple(re.findall(r"\d+(?:\.\d+)?", _string(row.get("text")))) if numbers else ()
    return (_string(row.get("category_slug")), _string(row.get("source_key")),
            side, row.get("level"), tuple(_strings(row.get("mod_family"))),
            row.get("weight"), numeric)


def _mod_id(row: dict) -> str:
    side = _SIDE_ZH.get(_string(row.get("affix_type")),
                        _SIDE_EN.get(_string(row.get("affix_type")), ""))
    payload = json.dumps([
        _string(row.get("category_slug")), _string(row.get("source_key")),
        side, row.get("level"), _strings(row.get("mod_family")),
        row.get("weight"), _string(row.get("text")),
    ], ensure_ascii=False, separators=(",", ":"))
    return "m_" + hashlib.sha256(payload.encode("utf-8")).hexdigest()[:16]


def _mods(zh_rows: list[dict], en_rows: list[dict]) -> list[dict]:
    english = [row for row in en_rows
               if _string(row.get("source")) == "Base"
               and _string(row.get("source_key")) == "normal"]
    unmatched = zh_rows
    paired = []
    # The second pass handles known source rows with omitted English numbers.
    for include_numbers in (True, False):
        index = defaultdict(deque)
        for row in english:
            index[_mod_key(row, include_numbers)].append(row)
        remaining = []
        for row in unmatched:
            bucket = index[_mod_key(row, include_numbers)]
            if bucket:
                paired.append((row, bucket.popleft()))
            else:
                remaining.append(row)
        unmatched = remaining
        english = [row for bucket in index.values() for row in bucket]
    result = []
    for zh, en in [(row, {}) for row in unmatched] + paired:
        side = _SIDE_ZH.get(_string(zh.get("affix_type")),
                            _SIDE_EN.get(_string(zh.get("affix_type")), ""))
        level = zh.get("level")
        result.append({
            "id": _mod_id(zh), "text": _string(zh.get("text")),
            "en": _string(en.get("text")), "side": side,
            "level": level if isinstance(level, int) and not isinstance(level, bool) else 0,
            "category": _string(zh.get("category")),
            "families": _strings(zh.get("mod_family")),
        })
    return result


def _item_id(kind: str, slug: str, category_slug: str, used: set[str]) -> str:
    candidate = slug
    if candidate in used:
        candidate = f"{slug}~{category_slug}" if category_slug else f"{slug}~{kind}"
    suffix = 2
    base = candidate
    while candidate in used:
        candidate = f"{base}~{suffix}"
        suffix += 1
    used.add(candidate)
    return candidate


@lru_cache(maxsize=1)
def _catalog() -> dict:
    zh_bases = _read_jsonl("bases/poe2_bases.jsonl")
    en_bases = _read_jsonl("en/bases/poe2_bases.jsonl")
    zh_uniques = _read_jsonl("uniques/poe2_uniques.jsonl")
    en_uniques = _read_jsonl("en/uniques/poe2_uniques.jsonl")
    zh_mods = _read_jsonl("poe2_mods.jsonl")
    en_mods = _read_jsonl("en/poe2_mods.jsonl")
    normal = [row for row in zh_mods
              if _string(row.get("source")) == "基础"
              and _string(row.get("source_key")) == "normal"]
    valid_categories = {_string(row.get("category")) for row in normal}

    en_base_names = {_string(row.get("name_en")): row for row in en_bases
                     if _string(row.get("name_en"))}
    zh_base_names = {}
    ambiguous = set()
    for row, english in zip(zh_bases, _pair_bases(zh_bases, en_bases)):
        name = _string((english or {}).get("name_en"))
        if name in zh_base_names:
            ambiguous.add(name)
        elif name:
            zh_base_names[name] = row
    for name in ambiguous:
        zh_base_names.pop(name, None)

    items = []
    used = set()
    for zh, en in zip(zh_bases, _pair_bases(zh_bases, en_bases)):
        en = en or {}
        english = _string(en.get("name_en")) or _string(zh.get("name_en"))
        properties, properties_en = _strings(zh.get("properties")), _strings(en.get("properties"))
        implicit, implicit_en = _strings(zh.get("implicits")), _strings(en.get("implicits"))
        explicit, explicit_en = _strings(zh.get("explicits")), _strings(en.get("explicits"))
        items.append({
            "id": _item_id("base", _string(zh.get("slug")),
                           _string(zh.get("category_slug")), used),
            "name": _string(zh.get("name")), "en": english,
            "base": _string(zh.get("name")), "baseEn": english,
            "category": _string(zh.get("category")),
            "group": _string(zh.get("group")), "unique": False,
            "icon": _icon(zh.get("image_file"), "bases"),
            "requirements": _string(zh.get("requirements")),
            "requirementsEn": _string(en.get("requirements")),
            "implicitEn": _visible_lines(implicit_en),
            "explicitEn": _visible_lines(explicit_en),
            "description": _visible_lines(properties + implicit + explicit),
            "descriptionEn": _visible_lines(properties_en + implicit_en + explicit_en),
            "englishComplete": bool(english and (not explicit or explicit_en)
                                    and (not implicit or implicit_en)
                                    and (not properties or properties_en)),
            "modCategory": _mod_category(zh, valid_categories),
        })
    for zh, en in zip(zh_uniques, _pair_uniques(zh_uniques, en_uniques)):
        en = en or {}
        zh_base, en_base = _unique_base(zh, en, zh_base_names, en_base_names)
        english = _string(en.get("name"))
        explicit, explicit_en = _strings(zh.get("explicit_mods")), _strings(en.get("explicit_mods"))
        implicit, implicit_en = _strings(zh.get("implicit_mods")), _strings(en.get("implicit_mods"))
        properties, properties_en = _strings((zh_base or {}).get("properties")), _strings((en_base or {}).get("properties"))
        items.append({
            "id": _item_id("unique", _string(zh.get("slug")), "", used),
            "name": _string(zh.get("name")), "en": english,
            "base": _string(zh.get("base_type")),
            "baseEn": _string(en.get("base_type")),
            "category": _string((zh_base or {}).get("category") or zh.get("item_class")),
            "group": _string((zh_base or {}).get("group")), "unique": True,
            "icon": _icon(zh.get("image_file"), "uniques"),
            "requirements": _string(zh.get("requirements")),
            "requirementsEn": _string(en.get("requirements")),
            "implicitEn": _visible_lines(implicit_en),
            "explicitEn": _visible_lines(explicit_en),
            "description": _visible_lines(properties + implicit + explicit),
            "descriptionEn": _visible_lines(properties_en + implicit_en + explicit_en),
            "englishComplete": bool(english and _string(en.get("base_type"))
                                    and (not explicit or explicit_en)
                                    and (not implicit or implicit_en)
                                    and (not properties or properties_en)),
            "modCategory": _mod_category(zh_base, valid_categories) if zh_base else "",
        })
    return {"items": items, "mods": _mods(normal, en_mods)}


def _slot_key(slot: object) -> str:
    if not isinstance(slot, str) or not slot.strip():
        raise ValueError("装备栏位无效。")
    slot = slot.strip()
    if slot.startswith("socket:"):
        return "Jewel"
    key = re.sub(r" (?:Swap|Set 3)$", "", slot)
    key = re.sub(r"^(Ring|Charm|Flask)\s*\d+$", r"\1", key)
    if key in _SLOT_TYPES or key in ("Weapon 1", "Weapon 2"):
        return key
    raise ValueError("装备栏位无效。")


def _fits(slot: str, item: dict) -> bool:
    if slot == "Weapon 1":
        return item["group"] in ("单手武器", "双手武器")
    if slot == "Weapon 2":
        return item["group"] in ("单手武器", "副手")
    return item["category"] in _SLOT_TYPES[slot]


@lru_cache(maxsize=1)
def _bases_by_name():
    return {item['baseEn'].casefold(): item for item in _catalog()['items']
            if not item['unique'] and item['baseEn']}


def spare_fits(slot, item):
    """Match a saved item's actual base; don't offer it in an unrelated slot."""
    base = _bases_by_name().get((item.get('base_type') or '').casefold())
    try:
        key = _slot_key(slot)
    except ValueError:
        return False
    return bool(base and _fits(key, base))


def _page_args(query: object, rarity: object, offset: object, lang: object):
    if not isinstance(query, str):
        raise ValueError("搜索条件无效。")
    if rarity is None:
        rarity = "all"
    if rarity not in ("all", "base", "unique"):
        raise ValueError("品质条件无效。")
    if not isinstance(offset, int) or isinstance(offset, bool) or offset < 0:
        raise ValueError("分页位置无效。")
    if lang not in ("zh", "en", "tw"):
        raise ValueError("语言无效。")
    return query.strip().casefold(), rarity, offset, lang


@lru_cache(maxsize=1)
def _tw_display():
    # Preserve the original IDs for edits and exports. Only project display fields.
    items = {}
    for kind in ("bases", "uniques"):
        for row in _read_jsonl(f"tw/{kind}/poe2_{kind}.jsonl"):
            keys = ("properties", "implicit_mods", "explicit_mods") if kind == "uniques" else ("properties", "implicits", "explicits")
            items[(kind == "uniques", row["slug"])] = {
                "name": row["name"], "base": row.get("base_type") or row["name"],
                "description": _visible_lines([line for k in keys for line in _strings(row.get(k))]),
                "requirements": _string(row.get("requirements")),
            }
    # Match affixes by family, category, tier, side, weight and numeric ranges.
    by_key = defaultdict(set)
    for row in _read_jsonl("tw/poe2_mods.jsonl"):
        if row.get("source_key") == "normal":
            by_key[_mod_key(row, True)].add(row["text"])
    mods = {}
    for row in _read_jsonl("poe2_mods.jsonl"):
        texts = by_key.get(_mod_key(row, True))
        if texts and len(texts) == 1:
            mods[_mod_id(row)] = next(iter(texts))
    return items, mods


def search(slot, query, rarity="all", offset=0, lang="zh") -> dict:
    """Search selectable items.  English rows without complete source data are omitted."""
    slot = _slot_key(slot)
    query, rarity, offset, lang = _page_args(query, rarity, offset, lang)
    matches = []
    for item in _catalog()["items"]:
        if not _fits(slot, item) or (rarity != "all" and item["unique"] != (rarity == "unique")):
            continue
        if lang == "en" and not item["englishComplete"]:
            continue
        names = (item["name"], item["en"], item["base"], item["baseEn"])
        if lang == "tw":
            display = _tw_display()[0].get((item["unique"], item["id"].split("~")[0]))
            if display:
                item = {**item, **display}
                names += (item["name"], item["base"])
        description = item["description"] if lang != "en" else item["descriptionEn"]
        if query and not any(query in value.casefold() for value in names + tuple(description)):
            continue
        matches.append(item)
    matches.sort(key=lambda item: (not item["unique"], item["name"].casefold(), item["id"]))
    page = matches[offset:offset + _PAGE_SIZE]
    rows = [{
        "id": item["id"], "name": item["name"] if lang != "en" else item["en"],
        "base": item["base"] if lang != "en" else item["baseEn"],
        "rarity": "unique" if item["unique"] else "base",
        "icon": item["icon"],
        "description": item["description"] if lang != "en" else item["descriptionEn"],
        "requirements": item["requirements"] if lang != "en" else item["requirementsEn"],
    } for item in page]
    return {"items": rows, "more": offset + len(page) < len(matches)}


def _resolve_item(slot: str, item: object) -> dict:
    item_id = item.get("id") if isinstance(item, dict) else item
    if not isinstance(item_id, str) or not item_id:
        raise ValueError("物品无效。")
    for candidate in _catalog()["items"]:
        if candidate["id"] == item_id:
            if not _fits(slot, candidate):
                raise ValueError("物品不适合该装备栏位。")
            return candidate
    raise ValueError("物品不存在。")


def modifiers(slot, item, query="", offset=0, lang="zh") -> dict:
    """List compatible ordinary affixes; uniques never expose crafting mods."""
    slot = _slot_key(slot)
    chosen = _resolve_item(slot, item)
    query, _, offset, lang = _page_args(query, None, offset, lang)
    matches = []
    if not chosen["unique"] and chosen["modCategory"]:
        for mod in _catalog()["mods"]:
            if mod["category"] != chosen["modCategory"] or mod["side"] not in ("prefix", "suffix"):
                continue
            if lang == "en" and not mod["en"]:
                continue
            text = mod["text"] if lang == "zh" else mod["en"]
            if lang == "tw":
                text = _tw_display()[1].get(mod["id"], mod["text"])
            if not query or query in text.casefold():
                matches.append((mod, text))
    matches.sort(key=lambda pair: (pair[0]["level"], pair[0]["side"], pair[1].casefold(), pair[0]["id"]))
    page = matches[offset:offset + _PAGE_SIZE]
    return {"items": [{"id": mod["id"], "text": text, "side": mod["side"], "level": mod["level"]}
                      for mod, text in page],
            "more": offset + len(page) < len(matches)}


def _roll(text: str, ratio: int) -> str:
    def replace(match: re.Match) -> str:
        low, high = float(match.group(1)), float(match.group(2))
        low_decimals = len(match.group(1).partition(".")[2])
        high_decimals = len(match.group(2).partition(".")[2])
        return f"{low + (high - low) * ratio / 100:.{max(low_decimals, high_decimals)}f}"
    return re.sub(r"\((-?\d+(?:\.\d+)?)[—–](-?\d+(?:\.\d+)?)\)", replace, text)


def make_item(slot, item, ilvl, roll, mods=None) -> str:
    """Return native PoB2 text.  This internal-only API never supplies UI errors."""
    slot = _slot_key(slot)
    chosen = _resolve_item(slot, item)
    if not isinstance(ilvl, int) or isinstance(ilvl, bool) or not 1 <= ilvl <= 100:
        raise ValueError("物品等级应为 1–100。")
    if not isinstance(roll, int) or isinstance(roll, bool) or not 0 <= roll <= 100:
        raise ValueError("词缀取值无效。")
    if mods is None:
        mods = []
    if not isinstance(mods, list) or any(not isinstance(mod, str) for mod in mods):
        raise ValueError("词缀无效。")
    if chosen["unique"] and mods:
        raise ValueError("暗金不能添加普通前后缀。")
    if not chosen["englishComplete"]:
        raise ValueError("This item cannot be equipped from the local atlas / 本地图鉴数据不完整，无法装备此物品")
    index = {mod["id"]: mod for mod in _catalog()["mods"]}
    selected = []
    seen_families = set()
    counts = {"prefix": 0, "suffix": 0}
    for mod_id in mods:
        mod = index.get(mod_id)
        if (mod is None or not mod["en"] or mod["category"] != chosen["modCategory"]
                or mod["level"] > ilvl):
            raise ValueError("词缀不存在、类别不符或物品等级不足。")
        counts[mod["side"]] += 1
        if counts[mod["side"]] > 3:
            raise ValueError("同类词缀不能超过三条。")
        families = set(mod["families"])
        if seen_families & families:
            raise ValueError("同族词缀互斥。")
        seen_families.update(families)
        selected.append(mod)
    implicits, explicit = chosen["implicitEn"], chosen["explicitEn"]
    rarity = "UNIQUE" if chosen["unique"] else ("RARE" if selected else "NORMAL")
    lines = [f"Rarity: {rarity}"]
    if chosen["unique"]:
        lines.append(chosen["en"])
    elif selected:
        lines.append("Foundry Draft")
    lines.extend([chosen["baseEn"], f"Item Level: {ilvl}", f"Implicits: {len(implicits)}"])
    lines.extend(_roll(line, roll) for line in implicits + explicit)
    lines.extend(_roll(mod["en"], roll) for mod in selected)
    return "\n".join(lines)
