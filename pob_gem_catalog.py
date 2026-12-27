"""Offline bilingual active/support gem catalog for the native PoB2 editor.

The caller supplies the existing read-only ``ModDatabase`` (or a compatible
``SimpleNamespace`` with ``skills`` and ``lang``).  Searchable localized rows
come from ``db.skills``; identifiers and ET-Gem attributes come from the
bundled, data-only ``assets/pob-gem-ids.json`` projection:

* one verified ``gameId`` and ``grantedEffectId`` per official catalog slug;
* exact PoB ``nameSpec`` overrides only where the official English spelling differs.

Evidence generation applied PoB's own selectable-gem filter: the granted effect
must exist and must not be ``fromItem``, ``fromTree`` or ``legacy``.  Summon
Squire is also excluded explicitly.  No Lua is executed and no engine, network,
user profile or third-party package is used at runtime.
"""
from __future__ import annotations

from functools import lru_cache
import hashlib
import json
from pathlib import Path


_PAGE_SIZE = 50
_ROLES = {"active", "support"}
_ASSET_FILE = Path(__file__).resolve().parent / "assets" / "pob-gem-ids.json"
_SOURCE_VERSION = "0.26.0"
_SOURCE_COMMIT = "3d6df1a6600976d50131baa5698e606f31e51db5"
_SOURCE_SHA256 = "d9c7d090de75bb19af9b77a2aaf2ad89e5de6c36653a6e8fac894710013b702b"

# Provenance/license: PathOfBuildingCommunity/PathOfBuilding-PoE2 is MIT,
# Copyright (c) 2016 David Gowor (see engines/pob2/LICENSE.md).  Its Gems.lua
# header additionally states "Gem data (c) Grinding Gear Games".  This module
# publishes only the minimal factual identifier projection below, not PoB's
# data tables or Lua source.  The digest covers canonical UTF-8 Gems.lua text
# (BOM removed, CRLF/CR normalized to LF), matching PR13's validation.
#
# The MIT notice from the upstream source is retained here:
# Permission is hereby granted, free of charge, to any person obtaining a copy
# of this software and associated documentation files (the "Software"), to deal
# in the Software without restriction, including without limitation the rights
# to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
# copies of the Software, and to permit persons to whom the Software is
# furnished to do so, subject to the following conditions:
# The above copyright notice and this permission notice shall be included in all
# copies or substantial portions of the Software.
# THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
# IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
# FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
# AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
# LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
# OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
# SOFTWARE.

# Asset schema: gems[officialSlug] = [gameId, grantedEffectId].  The pinned
# source has unique gameIds, so variantId is unnecessary.  nameSpecOverrides
# contains only exact PoB gem.name values that differ from official English;
# support names therefore never gain a synthetic "Support" suffix.
# Reproduction: parse the literal Gems.lua table without executing Lua; parse
# top-level fromItem/fromTree/legacy flags from Data/Skills/*.lua; normalize
# English names to [a-z0-9]; disambiguate duplicates by grantedEffectId in
# level_effect.headers; require a one-to-one official-slug join; drop missing
# effects, flagged effects and Summon Squire; sort slugs.


def _fail(english: str, chinese: str) -> None:
    raise ValueError(f"{english} / {chinese}")


@lru_cache(maxsize=1)
def _asset() -> dict:
    try:
        asset = json.loads(_ASSET_FILE.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError) as exc:
        raise ValueError(
            "宝石标识数据无效。 / Bundled gem identifier data is invalid.") from exc
    if not isinstance(asset, dict) or asset.get("schema") != 1:
        _fail("Unsupported gem identifier asset schema.",
              "不支持宝石标识资产格式。")
    source = asset.get("source")
    if (not isinstance(source, dict) or source.get("version") != _SOURCE_VERSION
            or source.get("commit") != _SOURCE_COMMIT
            or source.get("gemsSha256") != _SOURCE_SHA256):
        _fail("Gem identifier asset provenance does not match the pinned source.",
              "宝石标识资产来源与固定版本不一致。")
    gems, overrides = asset.get("gems"), asset.get("nameSpecOverrides")
    if not isinstance(gems, dict) or not isinstance(overrides, dict):
        _fail("Gem identifier asset is incomplete.", "宝石标识资产不完整。")
    projection = {"gems": gems, "nameSpecOverrides": overrides}
    encoded = json.dumps(projection, ensure_ascii=False, separators=(",", ":"),
                         sort_keys=True).encode("utf-8")
    if hashlib.sha256(encoded).hexdigest() != asset.get("projectionSha256"):
        _fail("Gem identifier asset checksum mismatch.", "宝石标识资产校验和不匹配。")
    seen_ids = set()
    for slug, pair in gems.items():
        if (not isinstance(slug, str) or not slug or not isinstance(pair, list)
                or len(pair) != 2 or not all(isinstance(value, str) and value for value in pair)
                or not pair[0].startswith("Metadata/Items/")):
            _fail("Gem identifier asset contains an invalid record.",
                  "宝石标识资产包含无效记录。")
        if pair[0] in seen_ids:
            _fail("Gem identifier asset contains a duplicate gameId.",
                  "宝石标识资产包含重复 gameId。")
        seen_ids.add(pair[0])
    if any(not isinstance(slug, str) or slug not in gems
           or not isinstance(name_spec, str) or not name_spec
           for slug, name_spec in overrides.items()):
        _fail("Gem identifier asset contains an invalid nameSpec override.",
              "宝石标识资产包含无效 nameSpec 覆盖。")
    counts = asset.get("counts")
    if (not isinstance(counts, dict) or counts.get("total") != len(gems)
            or counts.get("nameSpecOverrides") != len(overrides)):
        _fail("Gem identifier asset counts are inconsistent.",
              "宝石标识资产计数不一致。")
    return {"gems": gems, "nameSpecOverrides": overrides, "counts": counts}


def _text(value: object) -> str:
    return value.strip() if isinstance(value, str) else ""


def _role(value: object) -> str:
    if not isinstance(value, str) or value not in _ROLES:
        _fail("Invalid gem role; expected 'active' or 'support'.",
              "宝石类型无效；仅支持 active 或 support。")
    return value


def _page_args(query: object, role: object, offset: object) -> tuple[str, str, int]:
    role = _role(role)
    if not isinstance(query, str):
        _fail("Gem query must be text.", "宝石搜索词必须是文字。")
    if isinstance(offset, bool) or not isinstance(offset, int) or offset < 0:
        _fail("Gem offset must be a non-negative integer.",
              "宝石分页偏移必须是非负整数。")
    return query.strip(), role, offset


def _language(db: object) -> str:
    value = getattr(db, "lang", "zh")
    value = value.strip().lower() if isinstance(value, str) else "zh"
    return "en" if value.startswith("en") or value == "us" else "zh"


def _skill_index(db: object) -> dict[str, dict]:
    rows = getattr(db, "skills", None)
    if not isinstance(rows, (list, tuple)):
        _fail("Gem database must expose a skills list.",
              "宝石数据库必须包含 skills 列表。")
    result = {}
    for row in rows:
        if not isinstance(row, dict):
            _fail("Gem database skill rows must be objects.",
                  "宝石数据库技能数据必须是对象。")
        slug = _text(row.get("slug"))
        if not slug or slug in result:
            _fail("Gem database has invalid or duplicate skill slugs.",
                  "宝石数据库含无效或重复的技能 slug。")
        result[slug] = row
    return result


def _row_role(row: dict) -> str:
    category = _text(row.get("category"))
    if category in ("辅助宝石", "Support Gem"):
        return "support"
    if category in ("技能宝石", "精神/增益宝石", "Skill Gem", "Spirit/Buff Gem"):
        return "active"
    _fail("Gem database contains an unsupported skill category.",
          "宝石数据库包含不支持的技能分类。")


@lru_cache(maxsize=1)
def _evidence() -> dict[str, dict[str, str]]:
    asset = _asset()
    result = {}
    for slug, (gem_id, skill_id) in asset["gems"].items():
        result[slug] = {
            "slug": slug, "id": gem_id, "skillId": skill_id,
            "nameSpec": asset["nameSpecOverrides"].get(slug, ""),
        }
    if not result:
        _fail("Bundled gem evidence is empty.", "内置宝石证据为空。")
    return result


@lru_cache(maxsize=1)
def _evidence_by_id() -> dict[str, dict[str, str]]:
    return {row["id"]: row for row in _evidence().values()}


def _icon(row: dict) -> str:
    filename = Path(_text(row.get("icon_file"))).name
    return f"/skill-icons/{filename}" if filename else ""


def _catalog(db: object) -> tuple[dict, ...]:
    skills = _skill_index(db)
    lang = _language(db)
    result = []
    for evidence in _evidence().values():
        row = skills.get(evidence["slug"])
        if row is None:
            continue
        english_name = _text(row.get("english_name"))
        localized_name = _text(row.get("name"))
        if not localized_name or not english_name:
            _fail("Gem database skill data is missing a bilingual name.",
                  "宝石数据库技能数据缺少中英文名称。")
        role = _row_role(row)
        result.append({
            **evidence,
            "role": role,
            "nameSpec": evidence["nameSpec"] or english_name,
            "name": localized_name if lang == "zh" else english_name,
            "english_name": english_name,
            "icon": _icon(row),
            "description": _text(row.get("description")),
            "tags": _text(row.get("tags")),
        })
    return tuple(result)


def _matches(row: dict, query: str) -> bool:
    if not query:
        return True
    needle = query.casefold()
    return any(needle in value.casefold() for value in (
        row["name"], row["english_name"], row["description"], row["tags"]))


def search(db, query, role, offset=0) -> dict:
    """Search verified gems available in ``db.skills``.

    Matching is case-insensitive across Chinese/English names, descriptions and
    tags.  The stable page size is 50; ``more`` reports whether another page
    exists after ``offset``.
    """
    query, role, offset = _page_args(query, role, offset)
    matches = [row for row in _catalog(db)
               if row["role"] == role and _matches(row, query)]
    matches.sort(key=lambda row: (
        row["name"].casefold(), row["english_name"].casefold(), row["id"]))
    page = matches[offset:offset + _PAGE_SIZE]
    return {
        "items": [{
            "id": row["id"], "name": row["name"],
            "english_name": row["english_name"], "icon": row["icon"],
            "description": row["description"],
        } for row in page],
        "more": offset + len(page) < len(matches),
    }


def resolve(db, id, role) -> dict:
    """Return only verified ET ``Gem`` attributes; never qty/enabled state."""
    role = _role(role)
    if not isinstance(id, str) or not id:
        _fail("Gem ID must be non-empty text.", "宝石 ID 必须是非空文字。")
    evidence = _evidence_by_id().get(id)
    row = _skill_index(db).get(evidence["slug"]) if evidence else None
    if row is None or _row_role(row) != role:
        _fail("Gem does not exist or is incompatible with the requested role.",
              "宝石不存在或与所选角色不兼容。")
    return {
        "gemId": evidence["id"],
        "nameSpec": evidence["nameSpec"] or _text(row.get("english_name")),
        "skillId": evidence["skillId"],
    }
