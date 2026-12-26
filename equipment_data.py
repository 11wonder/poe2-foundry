"""Minimal, offline equipment data joins for the read-only tooltip projection.

Only the tracked public JSONL datasets are read.  This module intentionally does
not import the build catalog/reference engines, execute Lua, or read user files.
"""
from collections import defaultdict, deque
from functools import lru_cache
import json
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parent
OUTPUT = ROOT / "output"


def records(relative):
    """Yield tracked JSONL records; no network, cache, or user data is consulted."""
    with (OUTPUT / relative).open(encoding="utf-8") as source:
        for line in source:
            if line.strip():
                yield json.loads(line)


def _pair(zh_rows, en_rows):
    """Pair translations only when slug, English name and class all agree."""
    pending = defaultdict(deque)
    for row in en_rows:
        key = (row.get("slug"), row.get("name_en"), row.get("category_slug"))
        pending[key].append(row)
    for row in zh_rows:
        key = (row.get("slug"), row.get("name_en"), row.get("category_slug"))
        yield row, pending[key].popleft() if pending[key] else {}


def _requirements(row):
    result = {}
    for field, source in (("reqLevel", "req_level"), ("reqStr", "req_str"),
                          ("reqDex", "req_dex"), ("reqInt", "req_int")):
        value = row.get(source)
        if isinstance(value, (int, float)) and not isinstance(value, bool) and value >= 0:
            result[field] = value
            continue
        # Unique rows often carry only labelled requirement text.
        label = {"reqLevel": "等级", "reqStr": "力量", "reqDex": "敏捷", "reqInt": "智慧"}[field]
        result[field] = None
        for clause in str(row.get("requirements") or "").split(","):
            match = re.search(rf"(?:{label}\s*[:：]?\s*(\d+)|(\d+)\s*{label})", clause)
            if match:
                result[field] = int(match[1] or match[2])
                break
    return result


def _mod_category(row, categories):
    category = row.get("category") or ""
    if category not in ("护甲", "头盔", "手套", "鞋子"):
        return category if category in categories else ""
    attrs = [name for name in ("str", "dex", "int")
             if isinstance(row.get("req_" + name), (int, float)) and row["req_" + name] > 0]
    suffix = "(" + "_".join(attrs) + ")" if attrs else ""
    candidate = category + suffix
    return candidate if candidate in categories else ""


@lru_cache(maxsize=1)
def catalog():
    """Return only the base/unique fields needed by panel and affix matching."""
    zh_bases = list(records("bases/poe2_bases.jsonl"))
    en_bases = list(records("en/bases/poe2_bases.jsonl"))
    zh_uniques = list(records("uniques/poe2_uniques.jsonl"))
    en_uniques = list(records("en/uniques/poe2_uniques.jsonl"))
    categories = {row.get("category") for row in records("poe2_mods.jsonl")
                  if row.get("source_key") == "normal"}
    base_by_en = {}
    ambiguous = set()
    for zh, en in _pair(zh_bases, en_bases):
        english = en.get("name_en") or zh.get("name_en")
        if not english:
            continue
        if english in base_by_en:
            ambiguous.add(english)
        else:
            base_by_en[english] = (zh, en)
    for english in ambiguous:
        base_by_en.pop(english, None)

    items = []
    for zh, en in _pair(zh_bases, en_bases):
        items.append({
            "slug": zh.get("slug") or "", "name": zh.get("name") or "",
            "en": en.get("name_en") or zh.get("name_en") or "", "base": zh.get("name") or "",
            "baseEn": en.get("name_en") or zh.get("name_en") or "",
            "category": zh.get("category") or "", "unique": False,
            "properties": zh.get("properties") or [],
            "modCategory": _mod_category(zh, categories), **_requirements(zh),
        })
    for zh, en in _pair(zh_uniques, en_uniques):
        english_base = en.get("base_type")
        base = base_by_en.get(english_base)
        zh_base, en_base = base if base else ({}, {})
        items.append({
            "slug": zh.get("slug") or "", "name": zh.get("name") or "",
            "en": en.get("name") or zh.get("english_name") or "",
            "base": zh.get("base_type") or "", "baseEn": en_base.get("name_en") or english_base or "",
            "category": zh_base.get("category") or zh.get("item_class") or "", "unique": True,
            "properties": zh_base.get("properties") or [],
            "modCategory": _mod_category(zh_base, categories), **_requirements(zh),
        })
    return {"items": items}


@lru_cache(maxsize=1)
def crafting_pictures():
    """Return local essence icon metadata when a tracked crafting row provides it."""
    pictures = {}
    for row in records("en/crafting/poe2_crafting.jsonl"):
        name = row.get("name_en") or row.get("name")
        if not name:
            continue
        image = Path(row.get("image_file") or "").name
        pictures[name] = {
            "icon": f"/crafting-images/{image}" if image and (OUTPUT / "crafting/images" / image).is_file() else "",
            "description": " · ".join(list(row.get("properties") or []) + [row.get("description") or ""]).strip(" ·"),
        }
    return pictures
