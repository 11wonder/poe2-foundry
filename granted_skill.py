"""Resolve equipment-granted skill lines against the bundled bilingual data."""
from __future__ import annotations

import json
import re
from functools import lru_cache
from pathlib import Path

ROOT = Path(__file__).resolve().parent
SKILL_FILES = {
    "zh": ROOT / "output" / "skills" / "poe2_skills.jsonl",
    "en": ROOT / "output" / "en" / "skills" / "poe2_skills.jsonl",
}
_LINE = re.compile(
    r"^\s*(?:(?:获得技能|獲得技能|Grants?\s+Skill)\s*[：:]?\s*)?"
    r"(?:(?:等级|等級|Level)\s*(\d+)\s*)?(.+?)\s*$",
    re.I,
)
_SHORT_ALIASES = {"收割": "Reap"}


def _records(path: Path):
    with path.open(encoding="utf-8") as handle:
        for line in handle:
            if line.strip():
                yield json.loads(line)


@lru_cache(maxsize=1)
def _index():
    skills = {}
    for lang, path in SKILL_FILES.items():
        for rec in _records(path):
            skills.setdefault(rec["slug"], {})[lang] = rec
    aliases = {}
    for slug, translations in skills.items():
        for rec in translations.values():
            for field in ("name", "english_name"):
                name = rec.get(field)
                if isinstance(name, str) and name.strip():
                    aliases.setdefault(name.strip().casefold(), set()).add(slug)
    return skills, aliases


def _has_level(rec, level: int) -> bool:
    effect = rec.get("level_effect") or {}
    return any(
        row and str(row[0]).strip() == str(level)
        for row in effect.get("rows") or []
    )


def resolve(line, lang="zh"):
    """Return a localized granted-skill record with an exact-level hover, or None."""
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
    translations = skills[slug]
    rec = translations.get("en" if lang == "en" else "zh")
    if rec is None or not _has_level(rec, level):
        return None
    from build_diagnosis import _build_gem_hover_from_rec

    icon_file = rec.get("icon_file") or ""
    return {
        "name": (rec.get("english_name") or rec.get("name")) if lang == "en" else rec.get("name"),
        "level": level,
        "icon": f"/skill-icons/{Path(icon_file).name}" if icon_file else "",
        "hover": _build_gem_hover_from_rec(rec, level),
    }
