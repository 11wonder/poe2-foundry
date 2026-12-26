"""Resolve equipment-granted skill lines against the bundled bilingual data."""
from __future__ import annotations

from functools import lru_cache
from pathlib import Path
import re

from equipment_data import records

_LINE = re.compile(
    r"^\s*(?:(?:获得技能|獲得技能|Grants?\s+Skill)\s*[：:]?\s*)?"
    r"(?:(?:等级|等級|Level)\s*(\d+)\s*)?(.+?)\s*$", re.I)
_SHORT_ALIASES = {"收割": "Reap"}


@lru_cache(maxsize=1)
def _index():
    skills = {}
    for lang, relative in (("zh", "skills/poe2_skills.jsonl"), ("en", "en/skills/poe2_skills.jsonl")):
        for record in records(relative):
            skills.setdefault(record["slug"], {})[lang] = record
    aliases = {}
    for slug, translations in skills.items():
        for record in translations.values():
            for field in ("name", "english_name"):
                name = record.get(field)
                if isinstance(name, str) and name.strip():
                    aliases.setdefault(name.strip().casefold(), set()).add(slug)
    return skills, aliases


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
    skills, aliases = _index()
    matches = aliases.get(name.casefold()) or set()
    if not matches and name in _SHORT_ALIASES:
        matches = {_SHORT_ALIASES[name]}
    if len(matches) != 1:
        return None
    slug = next(iter(matches))
    record = skills[slug].get("en" if lang == "en" else "zh")
    if record is None or not _has_level(record, level):
        return None
    from build_diagnosis import _build_gem_hover_from_rec
    icon_file = record.get("icon_file") or ""
    return {
        "name": (record.get("english_name") or record.get("name")) if lang == "en" else record.get("name"),
        "level": level,
        "icon": f"/skill-icons/{Path(icon_file).name}" if icon_file else "",
        "hover": _build_gem_hover_from_rec(record, level),
    }
