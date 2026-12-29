"""Shared, read-only catalog indexes. Exact identifiers outrank localized aliases."""
from functools import lru_cache
from pathlib import Path
from typing import Any, Dict, List
from urllib.parse import unquote
import re
from equipment_data import records

KINDS = ("uniques", "bases", "skills")
MOD_KEYS = ("category_slug", "source_key", "mod_family", "level")


def gem_role(row):
    category = (row.get("category") or "").strip()
    if category in ("辅助宝石", "輔助寶石", "Support Gem"):
        return "support"
    if category in ("技能寶石", "精魂/增益寶石", "技能宝石", "精神/增益宝石", "Skill Gem", "Spirit/Buff Gem"):
        return "active"
    return "unknown"


def same_modifier(left, right):
    return all(left.get(k) == right.get(k) for k in MOD_KEYS)


def key(value):
    return " ".join(str(value or "").replace("’", "'").casefold().split())


def names(row):
    for field in ("name", "english_name", "en_name", "name_en"):
        if row.get(field):
            yield key(row[field])


@lru_cache(maxsize=1)
def bilingual_aliases():
    aliases = {}
    for kind in KINDS:
        by_slug = aliases[kind] = {}
        for prefix in ("", "en/", "tw/"):
            try:
                for row in records(f"{prefix}{kind}/poe2_{kind}.jsonl"):
                    if row.get("slug"):
                        by_slug.setdefault(row["slug"], set()).update(names(row))
            except (OSError, ValueError):
                # A partial offline installation can still use its loaded language.
                continue
    return aliases


class Catalog:
    def __init__(self, kind, rows):
        self.by_slug = {}
        self.aliases = {}
        self.role_aliases = {}
        shared = bilingual_aliases()[kind]
        for row in rows:
            if not isinstance(row, dict):
                continue
            slug = row.get("slug")
            if slug:
                self.by_slug[slug] = row
            candidates = set(names(row))
            if slug:
                candidates.update(shared.get(slug, ()))
                candidates.update((key(slug), key(unquote(slug).replace("_", " "))))
            for alias in candidates:
                if not alias:
                    continue
                if kind == "skills":
                    role = gem_role(row)
                    if role in ("active", "support"):
                        identity = (alias, role)
                        prior = self.role_aliases.setdefault(identity, row)
                        if prior is not row and (not prior or not slug or prior.get("slug") != slug):
                            self.role_aliases[identity] = None
                old = self.aliases.setdefault(alias, row)
                if old is not row and (not slug or not old or old.get("slug") != slug):
                    self.aliases[alias] = None
        if kind == "skills":
            for alias, row in list(self.aliases.items()):
                if alias.endswith(" support"):
                    self.aliases.setdefault(alias[:-8].strip(), row)

    def resolve(self, name, slug=None):
        if slug and slug in self.by_slug:
            return self.by_slug[slug]
        alias = key(name)
        if alias in self.aliases:
            return self.aliases[alias]
        if alias.endswith(" support"):
            return self.aliases.get(alias[:-8].strip())
        return None


@lru_cache(maxsize=1)
def _unique_by_base():
    result = {}
    for prefix in ("", "en/", "tw/"):
        try:
            for row in records(prefix + "uniques/poe2_uniques.jsonl"):
                identity = (key(row.get("name")), key(row.get("base_type")))
                slug = row.get("slug")
                if all(identity) and slug and result.setdefault(identity, slug) != slug:
                    result[identity] = None
        except (OSError, ValueError):
            continue
    return result


@lru_cache(maxsize=1)
def _pob_skills():
    """Only use unambiguous identifiers from the bundled PoB evidence."""
    from pob_gem_catalog import _evidence
    index = {}
    try:
        for slug, row in _evidence().items():
            for field in ("id", "skillId"):
                value = row.get(field)
                if value and index.setdefault(value, slug) != slug:
                    index[value] = None
    except (OSError, ValueError):
        return {}
    return index


class GameData:
    def __init__(self, db):
        for kind in KINDS:
            setattr(self, kind, Catalog(kind, getattr(db, kind, None) or ()))
        self.skill_headers = {}
        for slug, row in self.skills.by_slug.items():
            for value in (row.get("level_effect") or {}).get("headers") or ():
                if isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9_]+Player", value):
                    if self.skill_headers.setdefault(value, slug) != slug:
                        self.skill_headers[value] = None
        self.passives = getattr(db, "passive_nodes", None) or {}
        self.class_options = getattr(db, "passive_class_options", None) or []
        self.ascendancy_starts = getattr(db, "passive_ascendancy_starts", None) or {}

        # PoB magic flask names include prefixes and suffixes. Restrict
        # partial matches to flask slots and known consumable bases.
        self.flask_aliases = []
        for alias, row in self.bases.aliases.items():
            if not alias or not row or row.get("category_slug") not in ("Life_Flasks", "Mana_Flasks", "Charms"):
                continue
            pattern = re.escape(alias)
            if alias.isascii():
                pattern = r"(?<![a-z0-9])" + pattern + r"(?![a-z0-9])"
            self.flask_aliases.append((re.compile(pattern), row))

    def flask_image(self, item):
        if item.get("slot") != "Flask" or item.get("db_slug"):
            return
        if item.get("icon") and not item["icon"].startswith(("http:", "https:")):
            return
        for field in ("base_type", "base_type_en", "name"):
            text = key(item.get(field))
            matches = {row["slug"]: row for pattern, row in self.flask_aliases
                       if row.get("slug") and pattern.search(text)}
            if len(matches) == 1:
                row = next(iter(matches.values()))
                if row.get("image_file"):
                    item["icon"] = base_icon(row)
                return

    def identify_unique(self, item):
        row = self.uniques.resolve(item.get("name"), item.get("db_slug"))
        if not row and item.get("base_type"):
            name = key(item.get("name"))
            for base in (item.get("base_type"), item.get("base_type_en")):
                slug = _unique_by_base().get((name, key(base)))
                row = self.uniques.by_slug.get(slug)
                if row:
                    break
        if row:
            item["db_slug"] = row.get("slug") or ""
            item["db_name"] = row.get("name") or item.get("name") or ""
            item["icon"] = unique_icon(row) or item.get("icon", "")
        return row

    def skill(self, gem):
        name = gem.get("name")
        match = self.skills.resolve(name, gem.get("db_slug") or gem.get("catalog_slug"))
        if match is not None:
            return match
        # A trigger and its support may share both English and localized names.
        # Never guess between multiple candidates of the same role.
        role = gem.get("role")
        if not role and isinstance(gem.get("is_support"), bool):
            role = "support" if gem["is_support"] else "active"
        match = self.skills.role_aliases.get((key(name), role))
        if match:
            return match
        for value in (gem.get("gem_id"), gem.get("skill_id"), name):
            if not value or not isinstance(value, str):
                continue
            slug = (self.skill_headers.get(value) or _pob_skills().get(value))
            candidate = self.skills.by_slug.get(slug)
            if candidate and role in (None, "unknown", gem_role(candidate)):
                return candidate
        return None


def registry(db):
    # Test fixtures and third-party database adapters need not implement caching.
    return getattr(db, "game_data", None) or GameData(db)


def unique_icon(row):
    image = row.get("image_file")
    return f"/unique-images/{Path(image).name}" if image else row.get("image_url") or ""


def base_icon(row):
    image = row.get("image_file")
    return f"/base-images/{Path(image).name}" if image else row.get("image_url") or ""


def skill_icon(row):
    image = row.get("icon_file")
    return f"/skill-icons/{Path(image).name}" if image else row.get("icon_url") or ""


def norm_tags(raw_tags: Any) -> List[str]:
    if isinstance(raw_tags, list):
        return [str(x).strip() for x in raw_tags if str(x).strip()]
    if isinstance(raw_tags, str):
        return [x.strip() for x in re.split(r"[,，·|]", raw_tags) if x.strip()]
    return []


def gem_hover(rec: Dict[str, Any], gem_level: int) -> Dict[str, Any]:
    le = rec.get("level_effect")
    lv_headers: List[str] = []
    lv_row: List[str] = []
    if isinstance(le, dict) and le.get("headers") and le.get("rows"):
        lv_headers = list(le["headers"])
        target = str(gem_level) if gem_level else ""
        chosen = None
        for row in le["rows"]:
            if row and str(row[0]).strip() == target:
                chosen = row
                break
        if chosen is None and le["rows"]:
            chosen = le["rows"][-1]
        if chosen:
            lv_row = [str(x) for x in chosen]
    return {
        "en": rec.get("english_name") or "",
        "category": rec.get("category") or rec.get("type_line") or "",
        "color": rec.get("gem_color") or "",
        "tags": norm_tags(rec.get("tags")),
        "properties": list(rec.get("properties") or []),
        "requirements": rec.get("requirements") or "",
        "description": rec.get("description") or "",
        "explicit_mods": list(rec.get("explicit_mods") or []),
        "quality_mods": list(rec.get("quality_mods") or []),
        "lv_headers": lv_headers,
        "lv_row": lv_row,
    }
