"""Resolve equipment-granted skill lines against the bundled bilingual data."""
from __future__ import annotations

from functools import lru_cache
from game_data import Catalog, gem_hover, skill_icon
import re

from equipment_data import records

_LINE = re.compile(
    r"^\s*(?:(?:获得技能|獲得技能|Grants?\s+Skill)\s*[：:]?\s*)?"
    r"(?:(?:等级|等級|Level)\s*(\d+)\s*)?(.+?)\s*$", re.I)
_SHORT_ALIASES = {"收割": "Reap"}


@lru_cache(maxsize=3)
def _index(lang):
    prefix = lang + "/" if lang in ("en", "tw") else ""
    return Catalog("skills", records(prefix + "skills/poe2_skills.jsonl"))


@lru_cache(maxsize=1)
def _granted_names():
    names = set()
    for path in ("uniques/poe2_uniques.jsonl", "en/uniques/poe2_uniques.jsonl"):
        for item in records(path):
            for skill in item.get("granted_skills") or ():
                name = skill.get("name")
                if name:
                    names.add(name.strip().replace("’", "'").casefold())
    return names


def is_granted_name(name):
    """Fallback for multi-active imports missing PoB's Item source marker."""
    try:
        return bool(name) and name.strip().replace("’", "'").casefold() in _granted_names()
    except (OSError, ValueError):
        # The optional name lookup must not block XML import.
        return False


def _has_level(record, level):
    effect = record.get("level_effect") or {}
    return any(row and str(row[0]).strip() == str(level) for row in effect.get("rows") or [])


def resolve(line, lang="zh"):
    """Return localized exact-level skill data, or None rather than a wrong row."""
    if not isinstance(line, str):
        return None
    match = _LINE.match(line)
    if not match or not match.group(1) or not match.group(2):
        return None
    level = int(match.group(1))
    name = match.group(2).strip()
    index = _index(lang)
    record = index.resolve(name) or index.by_slug.get(_SHORT_ALIASES.get(name))
    if record is None or not _has_level(record, level):
        return None
    return {
        "name": (record.get("english_name") or record.get("name")) if lang == "en" else record.get("name"),
        "level": level,
        "icon": skill_icon(record),
        "hover": gem_hover(record, level),
    }
