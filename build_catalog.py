"""Build the offline equipment catalog from the tracked PoE2 data files.

This module is deliberately data-only: it performs no network access, imports no
third-party packages, and never reads character builds or user configuration.
Both public functions return fresh-on-first-use, cached JSON-compatible objects.
Callers should treat those objects as read-only.
"""
from __future__ import annotations

from collections import defaultdict, deque
from functools import lru_cache
import json
from pathlib import Path
import re
from urllib.parse import quote

ROOT = Path(__file__).resolve().parent
OUTPUT_DIR = ROOT / "output"

# Armour pages in the source split their crafting mods by required attributes.
_MOD_CATEGORY_BASES = {"护甲", "头盔", "手套", "鞋子"}
_ATTRIBUTE_ORDER = ("str", "dex", "int")
_ITEM_FIELDS = (
    "slug", "name", "en", "base", "baseEn", "category", "group", "icon",
    "unique", "requirements", "implicit", "explicit", "implicitEn",
    "explicitEn", "properties", "modCategory", "reqLevel", "reqStr",
    "reqDex", "reqInt",
)


def _read_jsonl(path: Path) -> list[dict]:
    rows = []
    with path.open(encoding="utf-8") as source:
        for line_number, line in enumerate(source, 1):
            if not line.strip():
                continue
            try:
                row = json.loads(line)
            except json.JSONDecodeError as exc:
                raise ValueError(f"Invalid JSON in {path.name}:{line_number}") from exc
            if not isinstance(row, dict):
                raise ValueError(f"Expected an object in {path.name}:{line_number}")
            rows.append(row)
    return rows


def _string(value: object) -> str:
    return value.strip() if isinstance(value, str) else ""


def _number(value: object) -> int | float | None:
    # bool is an int subclass, but is never a valid equipment requirement.
    if (isinstance(value, bool) or not isinstance(value, (int, float))
            or value < 0):
        return None
    return value


def _requirements(row: dict, text: str) -> dict[str, int | float | None]:
    """Read numeric requirements without inventing missing values.

    Base rows expose req_* fields.  Uniques in the tracked data instead carry
    their own requirements text, so parse only explicit labelled numbers there.
    In particular, never borrow the base's requirements for a unique.
    """
    result = {}
    for output, source, label in (
        ("reqLevel", "req_level", "等级"),
        ("reqStr", "req_str", "力量"),
        ("reqDex", "req_dex", "敏捷"),
        ("reqInt", "req_int", "智慧"),
    ):
        value = _number(row.get(source))
        if value is None:
            # Attribute requirements use "17 敏捷"; level uses "等级 42".
            # Restrict matching to one comma-delimited clause so a number
            # belonging to another requirement can never be borrowed.
            for clause in text.split(","):
                match = re.search(
                    rf"(?:{label}\s*[:：]?\s*(\d+(?:\.\d+)?)|"
                    rf"(\d+(?:\.\d+)?)\s*{label})", clause)
                if match:
                    number = match.group(1) or match.group(2)
                    value = float(number) if "." in number else int(number)
                    break
        result[output] = value
    return result


def _strings(value: object) -> list[str]:
    if not isinstance(value, list):
        return []
    return [text for item in value if isinstance(item, str) and (text := _string(item))]


def _normalized_name(value: object) -> str:
    return re.sub(r"[^a-z0-9]", "", _string(value).lower())


def _icon(relative_file: object, kind: str) -> str:
    """Return an existing local route, never a CDN URL or a guessed path."""
    filename = Path(_string(relative_file)).name
    if not filename:
        return ""
    image_dir = OUTPUT_DIR / kind / "images"
    if not (image_dir / filename).is_file():
        return ""
    prefix = "unique-images" if kind == "uniques" else "base-images"
    return f"/{prefix}/{quote(filename)}"


def _pair_bases(zh_rows: list[dict], en_rows: list[dict]) -> list[dict | None]:
    """Pair base rows only when slug, English name and class all agree.

    The Chinese source has two different Energy Blade bases sharing one slug;
    its English source has only the one-handed row.  The three-part key keeps
    that known-good pair and leaves the other row's English fields empty.
    """
    index = defaultdict(deque)
    for row in en_rows:
        key = (_string(row.get("slug")), _string(row.get("name_en")),
               _string(row.get("category_slug")))
        index[key].append(row)
    paired = []
    for row in zh_rows:
        key = (_string(row.get("slug")), _string(row.get("name_en")),
               _string(row.get("category_slug")))
        paired.append(index[key].popleft() if index[key] else None)
    return paired


def _pair_uniques(zh_rows: list[dict], en_rows: list[dict]) -> list[dict | None]:
    index = {}
    for row in en_rows:
        index.setdefault(_string(row.get("slug")), []).append(row)
    paired = []
    for row in zh_rows:
        matches = index.get(_string(row.get("slug")), [])
        paired.append(matches.pop(0) if len(matches) == 1 else None)
    return paired


def _attribute_category(row: dict) -> str:
    attributes = [name for name in _ATTRIBUTE_ORDER
                  if isinstance(row.get(f"req_{name}"), (int, float))
                  and row[f"req_{name}"] > 0]
    if not attributes:
        return ""
    return f"({'_'.join(attributes)})"


def _mod_category(row: dict, valid_categories: set[str]) -> str:
    category = _string(row.get("category"))
    if category in _MOD_CATEGORY_BASES:
        suffix = _attribute_category(row)
        candidate = f"{category}{suffix}" if suffix else category
    else:
        candidate = category
    return candidate if candidate in valid_categories else ""


def _unique_base_match(zh_row: dict, en_row: dict | None,
                       zh_bases_by_en_name: dict[str, dict],
                       en_bases_by_en_name: dict[str, dict]) -> tuple[dict, dict] | tuple[None, None]:
    """Match a unique's base through the unambiguous English base name."""
    english_base = _string((en_row or {}).get("base_type"))
    zh_base = zh_bases_by_en_name.get(english_base)
    en_base = en_bases_by_en_name.get(english_base)
    if zh_base is None or en_base is None:
        return None, None
    # The bilingual base rows must themselves describe the same item class.
    if _string(zh_base.get("category_slug")) != _string(en_base.get("category_slug")):
        return None, None
    return zh_base, en_base


def _base_item(zh_row: dict, en_row: dict | None,
               mod_categories: set[str]) -> dict:
    en_row = en_row or {}
    name = _string(zh_row.get("name"))
    english = _string(en_row.get("name_en")) or _string(zh_row.get("name_en"))
    return {
        "slug": _string(zh_row.get("slug")),
        "name": name,
        "en": english,
        "base": name,
        "baseEn": english,
        "category": _string(zh_row.get("category")),
        "group": _string(zh_row.get("group")),
        "icon": _icon(zh_row.get("image_file"), "bases"),
        "unique": False,
        "requirements": _string(zh_row.get("requirements")),
        "implicit": _strings(zh_row.get("implicits")),
        "explicit": _strings(zh_row.get("explicits")),
        "implicitEn": _strings(en_row.get("implicits")),
        "explicitEn": _strings(en_row.get("explicits")),
        "properties": _strings(zh_row.get("properties")),
        "modCategory": _mod_category(zh_row, mod_categories),
        **_requirements(zh_row, _string(zh_row.get("requirements"))),
    }


def _unique_item(zh_row: dict, en_row: dict | None,
                 zh_base: dict | None, en_base: dict | None,
                 mod_categories: set[str]) -> dict:
    en_row = en_row or {}
    return {
        "slug": _string(zh_row.get("slug")),
        "name": _string(zh_row.get("name")),
        "en": _string(en_row.get("name")),
        "base": _string(zh_row.get("base_type")),
        "baseEn": _string(en_row.get("base_type")),
        "category": _string(zh_base.get("category") if zh_base else zh_row.get("item_class")),
        "group": _string(zh_base.get("group") if zh_base else ""),
        "icon": _icon(zh_row.get("image_file"), "uniques"),
        "unique": True,
        "requirements": _string(zh_row.get("requirements")),
        "implicit": _strings(zh_row.get("implicit_mods")),
        "explicit": _strings(zh_row.get("explicit_mods")),
        "implicitEn": _strings(en_row.get("implicit_mods")),
        "explicitEn": _strings(en_row.get("explicit_mods")),
        "properties": _strings(zh_base.get("properties") if zh_base else None),
        "modCategory": _mod_category(zh_base, mod_categories) if zh_base else "",
        **_requirements(zh_row, _string(zh_row.get("requirements"))),
    }


def _mod_key(row: dict, include_numbers: bool) -> tuple:
    affix = _string(row.get("affix_type"))
    side = {"前缀": "Prefix", "后缀": "Suffix"}.get(affix, affix)
    numbers = ()
    if include_numbers:
        numbers = tuple(re.findall(r"\d+(?:\.\d+)?", _string(row.get("text"))))
    return (
        _string(row.get("category_slug")), _string(row.get("source_key")),
        side, row.get("level"), tuple(_strings(row.get("mod_family"))),
        row.get("weight"), numbers,
    )


def _mod_side(row: dict) -> str:
    return {"前缀": "前缀", "Prefix": "前缀", "后缀": "后缀", "Suffix": "后缀"}.get(
        _string(row.get("affix_type")), "")


def _base_mods(zh_rows: list[dict], en_rows: list[dict]) -> list[dict]:
    """Pair Chinese/English rows without guessing from localized mod names.

    Numeric roll ranges help disambiguate duplicate signatures.  Eight gem
    rows have a Chinese leading level omitted in English, so a second pass
    without numeric tokens pairs only those still-unmatched rows.
    """
    english = [row for row in en_rows
               if _string(row.get("source")) == "Base"
               and _string(row.get("source_key")) == "normal"]
    for include_numbers in (True, False):
        index = defaultdict(deque)
        for row in english:
            index[_mod_key(row, include_numbers)].append(row)
        unmatched = []
        for row in zh_rows:
            matches = index[_mod_key(row, include_numbers)]
            if matches:
                yield _format_mod(row, matches.popleft())
            else:
                unmatched.append(row)
        zh_rows = unmatched
        english = [row for bucket in index.values() for row in bucket]
    # Missing English is valid; inventing a translation is not.
    for row in zh_rows:
        yield _format_mod(row, {})


def _format_mod(zh_row: dict, en_row: dict) -> dict:
    families = _strings(zh_row.get("mod_family"))
    return {
        "category": _string(zh_row.get("category")),
        "side": _mod_side(zh_row),
        "text": _string(zh_row.get("text")),
        "en": _string(en_row.get("text")),
        "level": zh_row.get("level") if isinstance(zh_row.get("level"), int) else 0,
        "family": families[0] if len(families) == 1 else " ".join(families),
        "families": families,
    }


def _skill_catalog() -> dict[str, dict]:
    """Index the source's explicit support links by gem slug.

    supported_by lists a skill's supporting gems; supported_gems lists a
    support gem's supported skills.  Recommendations are deliberately excluded:
    they are advice, not the source's support-compatibility relation.
    """
    path = OUTPUT_DIR / "skills" / "poe2_skills.jsonl"
    rows = _read_jsonl(path) if path.is_file() else []
    result = {}
    for row in rows:
        slug = _string(row.get("slug"))
        if not slug:
            continue
        result[slug] = {
            "support": _string(row.get("category")) == "辅助宝石",
            "supportedBy": _strings(row.get("supported_by")),
            "supports": _strings(row.get("supported_gems")),
            "requirements": _string(row.get("requirements")),
            "tags": [tag.strip() for part in _string(row.get("tags")).split(",")
                     if (tag := part.strip())],
        }
    return result


@lru_cache(maxsize=1)
def gear_catalog() -> dict:
    """Return all selectable bases/uniques and normal-source crafting mods."""
    zh_bases = _read_jsonl(OUTPUT_DIR / "bases" / "poe2_bases.jsonl")
    en_bases = _read_jsonl(OUTPUT_DIR / "en" / "bases" / "poe2_bases.jsonl")
    zh_uniques = _read_jsonl(OUTPUT_DIR / "uniques" / "poe2_uniques.jsonl")
    en_uniques = _read_jsonl(OUTPUT_DIR / "en" / "uniques" / "poe2_uniques.jsonl")
    zh_mods = _read_jsonl(OUTPUT_DIR / "poe2_mods.jsonl")
    en_mods = _read_jsonl(OUTPUT_DIR / "en" / "poe2_mods.jsonl")

    normal_mods = [row for row in zh_mods
                   if _string(row.get("source")) == "基础"
                   and _string(row.get("source_key")) == "normal"]
    mod_categories = {_string(row.get("category")) for row in normal_mods}
    paired_bases = _pair_bases(zh_bases, en_bases)
    paired_uniques = _pair_uniques(zh_uniques, en_uniques)

    # English names are unique in the base data and safely disambiguate the
    # twelve Chinese base names shared by two different items.
    en_bases_by_name = {_string(row.get("name_en")): row for row in en_bases
                        if _string(row.get("name_en"))}
    zh_bases_by_en_name = {}
    ambiguous = set()
    for row, en_row in zip(zh_bases, paired_bases):
        english = _string((en_row or {}).get("name_en"))
        if not english:
            continue
        if english in zh_bases_by_en_name:
            ambiguous.add(english)
        else:
            zh_bases_by_en_name[english] = row
    for english in ambiguous:
        zh_bases_by_en_name.pop(english, None)

    items = [_base_item(row, en_row, mod_categories)
             for row, en_row in zip(zh_bases, paired_bases)]
    for row, en_row in zip(zh_uniques, paired_uniques):
        zh_base, en_base = _unique_base_match(row, en_row, zh_bases_by_en_name,
                                              en_bases_by_name)
        items.append(_unique_item(row, en_row, zh_base, en_base, mod_categories))
    return {"items": items, "mods": list(_base_mods(normal_mods, en_mods)),
            "skills": _skill_catalog()}


@lru_cache(maxsize=1)
def item_index() -> dict:
    """Return the legacy editor's normalized-name -> [Chinese name, icon]."""
    catalog = gear_catalog()
    result = {"uniques": {}, "bases": {}}
    for item in catalog["items"]:
        group = "uniques" if item["unique"] else "bases"
        key = _normalized_name(item["en"])
        if key:
            result[group][key] = [item["name"], item["icon"]]
    return result


if __name__ == "__main__":
    catalog = gear_catalog()
    print(json.dumps({
        "items": len(catalog["items"]),
        "bases": sum(not item["unique"] for item in catalog["items"]),
        "uniques": sum(item["unique"] for item in catalog["items"]),
        "mods": len(catalog["mods"]),
        "skills": len(catalog["skills"]),
        "englishMods": sum(bool(mod["en"]) for mod in catalog["mods"]),
        "itemIndex": {key: len(value) for key, value in item_index().items()},
    }, ensure_ascii=False))
