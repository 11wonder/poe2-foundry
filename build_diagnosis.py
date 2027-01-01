"""Standalone PoE2 BD Card & Diagnosis importer, normalizer, local store, and pre-checker.

Zero third-party dependencies (Python 3.9+ stdlib only).
Supports:
  1. WeGame PoE2 share links (https://www.wegame.com.cn/helper/poe2/#/share/<code...>)
  2. PoB2 export codes & pobb.in links (https://pobb.in/<id>)
  3. poe.ninja character URLs (builds & profile formats — parsed cleanly with 1-step PoB paste guidance)
"""

from __future__ import annotations

import base64
import copy
import functools
import os
import card_store
from p2f_runtime import USERDATA, user_file
import hashlib
import json
import math
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
import zlib
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from build_model import Build, SkillGroup, pob_source
from game_data import (registry, same_modifier, base_icon, gem_hover, norm_tags,
                       skill_icon)

BASE_DIR = Path(__file__).resolve().parent
CACHE_DIR = BASE_DIR / "cache" / "builds"
SAVED_BUILDS_PATH = USERDATA / "p2f.db"
PLANNER_TREE_STATE_PATH = user_file("planner_tree_state.json")
CACHE_TTL_SEC = 600  # 10 minutes
HTTP_TIMEOUT_SEC = 15

WEGAME_API_BASE = "https://www.wegame.com.cn/api/v1/wegame.pallas.poe2.Profile"
WEGAME_HEADERS = {
    "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    "Content-Type": "application/json",
    "Origin": "https://www.wegame.com.cn",
    "Referer": "https://www.wegame.com.cn/helper/poe2/",
}
GENERIC_HEADERS = {
    "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    "Accept": "text/plain, application/json, */*",
}

SLOT_ORDER = [
    "Weapon", "Offhand", "Weapon2", "Offhand2", "Weapon3", "Offhand3",
    "Helm", "BodyArmour", "Gloves", "Boots",
    "Amulet", "Ring", "Ring2", "Ring3", "Belt",
    "Flask",
]
SLOT_LABELS_ZH = {
    "Weapon": "主手", "Offhand": "副手", "Weapon2": "主手 II", "Offhand2": "副手 II",
    "Weapon3": "主手 III", "Offhand3": "副手 III",
    "Helm": "头盔", "BodyArmour": "胸甲", "Gloves": "手套", "Boots": "鞋子",
    "Amulet": "项链", "Ring": "戒指 1", "Ring2": "戒指 2", "Ring3": "戒指 3", "Belt": "腰带",
    "Flask": "药剂/咒符",
}
SLOT_LABELS_EN = {
    "Weapon": "Main Hand", "Offhand": "Off Hand", "Weapon2": "Main Hand II", "Offhand2": "Off Hand II",
    "Weapon3": "Main Hand III", "Offhand3": "Off Hand III",
    "Helm": "Helmet", "BodyArmour": "Body Armour", "Gloves": "Gloves", "Boots": "Boots",
    "Amulet": "Amulet", "Ring": "Ring 1", "Ring2": "Ring 2", "Ring3": "Ring 3", "Belt": "Belt",
    "Flask": "Flask / Charm",
}

ASCENDANCY_ALIASES = {
    "titan": ("泰坦", "Titan"),
    "warbringer": ("战争使者", "Warbringer"),
    "smith of kitava": ("奇塔弗匠师", "Smith of Kitava"),
    "chronomancer": ("塑时术师", "Chronomancer"),
    "stormweaver": ("风暴编织者", "Stormweaver"),
    "infernalist": ("驱炎使", "Infernalist"),
    "blood mage": ("命源法师", "Blood Mage"),
    "lich": ("巫妖", "Lich"),
    "abyssal lich": ("深渊巫妖", "Abyssal Lich"),
    "deadeye": ("锐眼", "Deadeye"),
    "pathfinder": ("追猎者", "Pathfinder"),
    "invoker": ("祈求者", "Invoker"),
    "acolyte of chayula": ("夏乌拉追随者", "Acolyte of Chayula"),
    "witchhunter": ("猎巫人", "Witchhunter"),
    "gemling legionnaire": ("古灵使徒斗士", "Gemling Legionnaire"),
    "tactician": ("战术家", "Tactician"),
    "amazon": ("亚马逊", "Amazon"),
    "ritualist": ("仪祭师", "Ritualist"),
    "oracle": ("神谕者", "Oracle"),
    "shaman": ("萨满", "Shaman"),
    "master at arms": ("武器大师", "Master at Arms"),
    "infiltrator": ("潜行者", "Infiltrator"),
    "knight": ("骑士", "Knight"),
    "assassin": ("刺客", "Assassin"),
    "spirit walker": ("灵魂行者", "Spirit Walker"),
    "martial artist": ("武圣", "Martial Artist"),
    "disciple of varashta": ("瓦拉煞的门徒", "Disciple of Varashta"),
}

ASCENDANCY_TW_NAMES = {
    "Titan": "泰坦",
    "Warbringer": "戰爭使者",
    "Smith of Kitava": "奇塔弗工匠",
    "Chronomancer": "時空幻術師",
    "Stormweaver": "風暴編織者",
    "Infernalist": "獄火師",
    "Blood Mage": "血法師",
    "Lich": "巫妖",
    "Abyssal Lich": "深淵妖巫",
    "Deadeye": "銳眼",
    "Pathfinder": "追獵者",
    "Invoker": "祈靈者",
    "Acolyte of Chayula": "夏烏拉侍僧",
    "Witchhunter": "女巫獵人",
    "Gemling Legionnaire": "古靈軍團",
    "Tactician": "智勇軍師",
    "Amazon": "亞馬遜",
    "Ritualist": "儀式行者",
    "Oracle": "天啟先知",
    "Shaman": "狂徒薩滿",
    "Master at Arms": "萬兵之主",
    "Infiltrator": "潛伏者",
    "Knight": "斷罪驍騎",
    "Assassin": "刺客",
    "Spirit Walker": "魂靈行者",
    "Martial Artist": "武聖",
    "Disciple of Varashta": "瓦拉什塔門徒",
}

_ASCENDANCY_LEGACY_ALIASES = {
    "奇塔弗铁匠": "smith of kitava",
    "奇塔弗工匠": "smith of kitava",
    "时空术士": "chronomancer",
    "时空幻术师": "chronomancer",
    "狱火师": "infernalist",
    "血法师": "blood mage",
    "深渊妖巫": "abyssal lich",
    "祈灵者": "invoker",
    "夏乌拉侍僧": "acolyte of chayula",
    "女巫猎人": "witchhunter",
    "古灵使徒": "gemling legionnaire",
    "古灵军团": "gemling legionnaire",
    "智勇军师": "tactician",
    "仪式行者": "ritualist",
    "先知": "oracle",
    "天启先知": "oracle",
    "狂徒萨满": "shaman",
    "万兵之主": "master at arms",
    "渗透者": "infiltrator",
    "潜伏者": "infiltrator",
    "断罪骁骑": "knight",
    "魂灵行者": "spirit walker",
    "瓦拉什塔门徒": "disciple of varashta",
}


def _asc_key_norm(text: str) -> str:
    return re.sub(r"[\s_-]+", " ", (text or "").strip()).casefold()


def _build_ascendancy_lookup() -> Dict[str, Tuple[str, str, str]]:
    table: Dict[str, Tuple[str, str, str]] = {}
    for en_lower, (zh, en) in ASCENDANCY_ALIASES.items():
        tw = ASCENDANCY_TW_NAMES.get(en, zh)
        triple = (zh, en, tw)
        for token in (en_lower, en, en.replace(" ", "_"), zh, tw):
            table[_asc_key_norm(token)] = triple
            table[re.sub(r"\s+", "", _asc_key_norm(token))] = triple
    for alias, target in _ASCENDANCY_LEGACY_ALIASES.items():
        zh, en = ASCENDANCY_ALIASES[target]
        triple = (zh, en, ASCENDANCY_TW_NAMES.get(en, zh))
        table[_asc_key_norm(alias)] = triple
    return table


_ASCENDANCY_LOOKUP = _build_ascendancy_lookup()


def resolve_ascendancy_names(raw: str | None) -> Optional[Tuple[str, str, str]]:
    """Resolve any CN / TW / EN / legacy ascendancy label to (zh_cn, en, tw)."""
    val = (raw or "").strip()
    if not val:
        return None
    for part in [val, *(p for p in re.split(r"[()（）]", val) if p.strip())]:
        k = _asc_key_norm(part)
        hit = _ASCENDANCY_LOOKUP.get(k) or _ASCENDANCY_LOOKUP.get(re.sub(r"\s+", "", k))
        if hit:
            return hit
    return None


def _ascendancy_for_lang(triple: Tuple[str, str, str], lang: str) -> str:
    zh, en, tw = triple
    if lang == "en":
        return en
    if lang == "tw":
        return tw
    return zh

_WEGAME_TAG_RE = re.compile(r"\[([^|\]]+)\|([^\]]+)\]")
_WEGAME_SHARE_RE = re.compile(r"wegame\.com\.cn/helper/poe2/?#?/share/([A-Za-z0-9_\-]+)")
_POE_NINJA_BUILDS_CHAR_RE = re.compile(
    r"poe\.ninja/(?:[a-z]{2}(?:-[a-z]{2})?/)?poe2/builds/([^/?#]+)/character/([^/?#]+)/([^/?#]+)",
    re.I,
)
_POE_NINJA_PROFILE_CHAR_RE = re.compile(
    r"poe\.ninja/(?:[a-z]{2}(?:-[a-z]{2})?/)?poe2/profile/([^/?#]+)/([^/?#]+)/character/([^/?#]+)",
    re.I,
)
_POE_NINJA_BUILDS_LIST_RE = re.compile(
    r"poe\.ninja/(?:[a-z]{2}(?:-[a-z]{2})?/)?poe2/builds/([^/?#]+)(?:\?([^#]*))?",
    re.I,
)
_POBBIN_RE = re.compile(r"(?:https?://)?pobb\.in/([A-Za-z0-9_\-]+)", re.I)


def clean_wegame_text(text: str) -> str:
    """Strip WeGame `[Keyword|显示词]` markup and normalize whitespace."""
    if not text:
        return ""
    s = _WEGAME_TAG_RE.sub(r"\2", str(text))
    s = re.sub(r"\[([^\]]+)\]", r"\1", s)
    return re.sub(r"\s+", " ", s).strip()


def _safe_int(val: Any, default: int = 0) -> int:
    try:
        return int(float(str(val).replace(",", "").strip()))
    except (ValueError, TypeError):
        return default


def _safe_float(val: Any, default: float = 0.0) -> float:
    try:
        return float(str(val).replace(",", "").strip())
    except (ValueError, TypeError):
        return default


def _is_unique_rarity(rarity: str) -> bool:
    return "unique" in (rarity or "").lower()


def _normalize_rarity(rarity: str) -> str:
    low = (rarity or "").lower()
    if "unique" in low:
        return "Unique"
    if "rare" in low:
        return "Rare"
    if "magic" in low:
        return "Magic"
    return "Normal"


def detect_source(raw_input: str) -> Dict[str, Any]:
    """Identify the build input type and extract routing metadata."""
    text = (raw_input or "").strip().lstrip("\ufeff").strip()
    if not text:
        return {"kind": "empty"}
    # Route local documents before looking for share links in their contents.
    if text.startswith("<"):
        return {"kind": "pob_xml", "xml": text}
    if text.startswith(("{", "[")):
        return {"kind": "ninja_build", "document": text}

    m = _WEGAME_SHARE_RE.search(text)
    if m:
        return {"kind": "wegame", "share_code": m.group(1), "url": text}

    m = _POE_NINJA_BUILDS_CHAR_RE.search(text)
    if m:
        parsed = urllib.parse.urlparse(text)
        frag_params = urllib.parse.parse_qs(parsed.fragment)
        search_hint = urllib.parse.unquote((frag_params.get("search") or [""])[0])
        return {
            "kind": "poe_ninja_character",
            "subtype": "builds",
            "league": urllib.parse.unquote(m.group(1)),
            "account": urllib.parse.unquote(m.group(2)),
            "character": urllib.parse.unquote(m.group(3)),
            "search_hint": search_hint,
            "url": text,
        }

    m = _POE_NINJA_PROFILE_CHAR_RE.search(text)
    if m:
        return {
            "kind": "poe_ninja_character",
            "subtype": "profile",
            "account": urllib.parse.unquote(m.group(1)),
            "league": urllib.parse.unquote(m.group(2)),
            "character": urllib.parse.unquote(m.group(3)),
            "search_hint": "",
            "url": text,
        }

    m = _POE_NINJA_BUILDS_LIST_RE.search(text)
    if m:
        return {
            "kind": "poe_ninja_list",
            "league": urllib.parse.unquote(m.group(1)),
            "query": urllib.parse.unquote(m.group(2) or ""),
            "url": text,
        }

    m = _POBBIN_RE.search(text)
    if m:
        return {"kind": "pobbin", "code_id": m.group(1), "url": f"https://pobb.in/{m.group(1)}"}

    compact = re.sub(r"\s+", "", text)
    if len(compact) >= 60 and re.fullmatch(r"[A-Za-z0-9_\-+/=]+", compact):
        if _try_decode_pob_xml(compact) is not None:
            return {"kind": "pob_code", "code": compact}

    return {"kind": "unknown", "raw": text[:200]}


def _cache_path(key: str) -> Path:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    digest = hashlib.sha256(key.encode("utf-8")).hexdigest()[:20]
    return CACHE_DIR / f"{digest}.json"


def _read_cache(key: str) -> Optional[Dict[str, Any]]:
    path = _cache_path(key)
    if not path.exists():
        return None
    try:
        if time.time() - path.stat().st_mtime > CACHE_TTL_SEC:
            return None
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return None


def _write_cache(key: str, data: Dict[str, Any]) -> None:
    try:
        _cache_path(key).write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    except Exception:
        pass


# ==================== WeGame Fetcher ====================

def _wegame_post(endpoint: str, share_code: str) -> Dict[str, Any]:
    body = json.dumps({"share_code": share_code, "from_src": "poe2_helper"}).encode("utf-8")
    req = urllib.request.Request(
        f"{WEGAME_API_BASE}/{endpoint}",
        data=body,
        headers=WEGAME_HEADERS,
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=HTTP_TIMEOUT_SEC) as resp:
        return json.loads(resp.read().decode("utf-8", "replace"))


SQUIRE_SKILLS = {"召唤侍从", "召喚侍從", "Summon Squire", "SquireCompanionPlayer"}


def has_squire(snapshot: Dict[str, Any]) -> bool:
    char = snapshot.get("character") or {}
    return (any(str(char.get(k) or "").casefold() in {"knight", "骑士", "騎士", "断罪骁骑", "斷罪驍騎"}
                for k in ("ascendancy_raw", "ascendancy", "ascendancy_en"))
            or any(sk.get("name") in SQUIRE_SKILLS for sk in snapshot.get("skills") or []))


def fetch_wegame_build(share_code: str, use_cache: bool = True) -> Dict[str, Any]:
    """Fetch complete character snapshot from WeGame public share API."""
    cache_key = f"wegame-v2:{share_code}"
    if use_cache:
        cached = _read_cache(cache_key)
        if cached:
            return cached

    endpoints = [
        "GetRoleInfo",
        "GetPanelAttr",
        "GetEquipments",
        "GetSkills",
        "GetSkillsDps",
        "GetTalentTree",
        "GetJewels",
    ]
    raw: Dict[str, Dict[str, Any]] = {}
    with ThreadPoolExecutor(max_workers=len(endpoints)) as pool:
        futs = {ep: pool.submit(_wegame_post, ep, share_code) for ep in endpoints}
        for ep, fut in futs.items():
            try:
                raw[ep] = fut.result()
            except Exception as exc:
                raw[ep] = {"result": {"error_code": -1, "error_message": str(exc)}}

    role_resp = raw.get("GetRoleInfo") or {}
    err_code = (role_resp.get("result") or {}).get("error_code", -1)
    if err_code != 0 or not role_resp.get("role"):
        msg = (role_resp.get("result") or {}).get("error_message") or f"error_code={err_code}"
        raise ValueError(f"WeGame 分享链接拉取失败（{msg}），请确认分享链接未过期且角色已公开。")

    role = role_resp["role"]
    panel = raw.get("GetPanelAttr") or {}
    equipments_raw = (raw.get("GetEquipments") or {}).get("equipments") or []
    skills_raw = (raw.get("GetSkills") or {}).get("skills") or []
    skills_dps_raw = (raw.get("GetSkillsDps") or {}).get("skills_dps") or []
    talent_raw = (raw.get("GetTalentTree") or {}).get("talent_tree") or {}
    jewels_raw_str = (raw.get("GetJewels") or {}).get("jewel_data") or "[]"
    try:
        jewels_raw = json.loads(jewels_raw_str) if isinstance(jewels_raw_str, str) else jewels_raw_str
    except Exception:
        jewels_raw = []

    def _extract_mods(mod_list: Any) -> Tuple[List[str], List[str]]:
        regular: List[str] = []
        desecrated: List[str] = []
        if not isinstance(mod_list, list):
            return regular, desecrated
        for m in mod_list:
            flags = {}
            if isinstance(m, str):
                cleaned = clean_wegame_text(m)
            elif isinstance(m, dict):
                cleaned = clean_wegame_text(m.get("description") or m.get("text") or "")
                flags = m.get("flags") or {}
            else:
                cleaned = ""
            if not cleaned:
                continue
            if flags.get("desecrated"):
                desecrated.append(cleaned)
            else:
                regular.append(cleaned)
        return regular, desecrated

    items: List[Dict[str, Any]] = []
    squire_items = []
    squire_raw = raw["GetEquipments"].get("squire")
    if not isinstance(squire_raw, list):
        squire_raw = []
    for index, eq in enumerate(equipments_raw + squire_raw):
        if not isinstance(eq, dict):
            continue
        slot = eq.get("inventoryId") or "Unknown"
        rarity = _normalize_rarity(eq.get("frameTypeId") or eq.get("rarity") or "Normal")
        name = clean_wegame_text(eq.get("name") or "")
        base_type = clean_wegame_text(eq.get("baseType") or eq.get("typeLine") or "")
        implicits, _ = _extract_mods(eq.get("implicitMods"))
        enchants, _ = _extract_mods(eq.get("enchantMods"))
        explicits, desecrated = _extract_mods(eq.get("explicitMods"))
        rune_mods, _ = _extract_mods(eq.get("runeMods"))
        util_mods, _ = _extract_mods(eq.get("utilityMods"))
        if util_mods:
            implicits = util_mods + implicits
        granted = []
        for gs in eq.get("grantedSkills") or []:
            if isinstance(gs, dict) and gs.get("values"):
                granted.append(clean_wegame_text(str(gs["values"][0][0])))
        socketed = []
        for si in eq.get("socketedItems") or []:
            if isinstance(si, dict):
                sn = clean_wegame_text(si.get("baseType") or si.get("typeLine") or si.get("name") or "")
                if sn:
                    socketed.append(sn)
        sockets_total = len(eq.get("sockets") or [])
        subkind = ""
        if slot == "Flask":
            subkind = "charm" if ("咒符" in base_type or "Charm" in base_type) else "flask"
        from equipment_panel import wegame_stats
        destination = items if index < len(equipments_raw) else squire_items
        destination.append({
            "slot": slot,
            "subkind": subkind,
            "rarity": rarity,
            "name": name,
            "base_type": base_type,
            "ilvl": _safe_int(eq.get("ilvl")),
            "panel_values": wegame_stats(eq),
            "corrupted": bool(eq.get("corrupted")),
            "implicits": implicits,
            "enchants": enchants,
            "desecrated": desecrated,
            "explicits": explicits,
            "rune_mods": rune_mods,
            "granted_skills": granted,
            "socketed_runes": socketed,
            "sockets_total": sockets_total,
            "icon": eq.get("icon") or "",
        })

    def _slot_sort_key(item: Dict[str, Any]) -> Tuple[int, str]:
        s = item.get("slot", "")
        return (SLOT_ORDER.index(s) if s in SLOT_ORDER else 99, s)

    items.sort(key=_slot_sort_key)

    skills: List[Dict[str, Any]] = []
    for sk in skills_raw:
        if not isinstance(sk, dict):
            continue
        gem_name = clean_wegame_text(sk.get("baseType") or sk.get("typeLine") or sk.get("name") or "")
        if not gem_name:
            continue
        level = 0
        quality = 0
        for prop in sk.get("properties") or []:
            if not isinstance(prop, dict):
                continue
            pname = prop.get("name") or ""
            vals = prop.get("values") or []
            if vals and isinstance(vals[0], list) and vals[0]:
                v0 = str(vals[0][0])
                if pname in ("等级", "Level"):
                    level = _safe_int(re.sub(r"[^0-9]", "", v0))
                elif pname in ("品质", "Quality"):
                    quality = _safe_int(re.sub(r"[^0-9]", "", v0))
        supports: List[Dict[str, Any]] = []
        for sup in sk.get("socketedItems") or []:
            if not isinstance(sup, dict):
                continue
            sname = clean_wegame_text(sup.get("baseType") or sup.get("typeLine") or sup.get("name") or "")
            if sname:
                gem = {"name": sname, "icon": sup.get("icon") or ""}
                if isinstance(sup.get("support"), bool):
                    gem["is_support"] = sup["support"]
                supports.append(gem)
        gem_sockets = len(sk.get("gemSockets") or [])
        skills.append({
            "name": gem_name,
            "level": level,
            "quality": quality,
            "sockets_total": gem_sockets,
            "icon": sk.get("gemSkill") or sk.get("icon") or "",
            "supports": supports,
        })

    jewels: List[Dict[str, Any]] = []
    for jw in jewels_raw if isinstance(jewels_raw, list) else []:
        if not isinstance(jw, dict):
            continue
        jobj = jw.get("jewel") or {}
        if not isinstance(jobj, dict):
            continue
        mods: List[str] = []
        for md in jobj.get("mod_descriptions") or []:
            if isinstance(md, dict):
                for v in md.get("values") or []:
                    cleaned = clean_wegame_text(str(v))
                    if cleaned:
                        mods.append(cleaned)
        if not mods:
            normal, desecrated = _extract_mods(jobj.get("explicitMods"))
            mods = normal + desecrated
        rnum = jobj.get("rarity", 2)
        jrarity = "Unique" if rnum == 3 else ("Rare" if rnum == 2 else ("Magic" if rnum == 1 else "Normal"))
        jewels.append({
            "socket": jw.get("socket_name") or jw.get("socket_id") or "",
            "rarity": jrarity,
            "name": clean_wegame_text(jobj.get("display_name") or ""),
            "base_type": clean_wegame_text(jobj.get("name") or ""),
            "icon": jobj.get("icon") or "",
            "mods": mods,
        })

    hashes = [str(h) for h in (talent_raw.get("hashes") or [])]
    ws1_hashes: List[str] = []
    ws2_hashes: List[str] = []
    ws3_hashes: List[str] = []
    specs = talent_raw.get("specialisations") or {}
    if isinstance(specs, dict):
        for k, v in specs.items():
            if not isinstance(v, list):
                continue
            ks = str(k).lower()
            if ks in ("1", "set1", "weapon_set_1", "weaponset1"):
                ws1_hashes.extend(str(x) for x in v if str(x).isdigit())
            elif ks in ("2", "set2", "weapon_set_2", "weaponset2"):
                ws2_hashes.extend(str(x) for x in v if str(x).isdigit())
            elif ks in ("3", "set3", "weapon_set_3", "weaponset3"):
                ws3_hashes.extend(str(x) for x in v if str(x).isdigit())

    dps_entries = []
    for d in skills_dps_raw:
        if isinstance(d, dict) and _safe_int(d.get("dps")) > 0:
            dps_entries.append({"id": d.get("id", ""), "dps": _safe_int(d.get("dps"))})

    snapshot = {
        "source": "wegame",
        "squire_items": squire_items,
        "source_label": "WeGame 分享",
        "source_key": f"wegame:{share_code}",
        "share_code": share_code,
        "active_weapon_set": 1,
        "character": {
            "name": role.get("name") or "",
            "account": role.get("account_name") or "",
            "level": _safe_int(role.get("level")),
            "ascendancy_raw": role.get("class_name") or "",
            "league": role.get("phrase") or "",
        },
        "stats": {
            "life": _safe_int(panel.get("life")),
            "energy_shield": _safe_int(panel.get("energy_shield")),
            "mana": _safe_int(panel.get("mana")),
            "spirit": _safe_int(panel.get("spirit")),
            "strength": _safe_int(panel.get("strength")),
            "dexterity": _safe_int(panel.get("dexterity")),
            "intelligence": _safe_int(panel.get("intelligence")),
            "armour": _safe_int(panel.get("armour")),
            "phys_reduction": _safe_int(panel.get("estimated_physical_damage_reduction")),
            "evasion": _safe_int(panel.get("evasion_rating")),
            "evasion_chance": _safe_int(panel.get("estimated_evasion_chance")),
            "block_chance": _safe_int(panel.get("block_chance")),
            "fire_res": _safe_int(panel.get("fire_resistance")),
            "cold_res": _safe_int(panel.get("cold_resistance")),
            "lightning_res": _safe_int(panel.get("lightning_resistance")),
            "chaos_res": _safe_int(panel.get("chaos_resistance")),
            "movement_speed": _safe_int(panel.get("movement_velocity")),
            "dps": max((x["dps"] for x in dps_entries), default=0),
            "ehp": 0,
        },
        "items": items,
        "skills": skills,
        "jewels": jewels,
        "passive_hashes": hashes,
        "weapon_set_1_hashes": ws1_hashes,
        "weapon_set_2_hashes": ws2_hashes,
        "weapon_set_3_hashes": ws3_hashes,
    }
    if use_cache:
        _write_cache(cache_key, snapshot)
    return snapshot


# ==================== PoB2 / pobb.in Parser ====================

MAX_POB_XML_BYTES = 10 * 1024 * 1024


def _try_decode_pob_xml(code: str) -> Optional[str]:
    try:
        padded = code + "=" * ((4 - len(code) % 4) % 4)
        raw = base64.urlsafe_b64decode(padded.encode("ascii"))
        decoder = zlib.decompressobj()
        xml_bytes = decoder.decompress(raw, MAX_POB_XML_BYTES + 1)
        if not decoder.eof or decoder.unused_data or len(xml_bytes) > MAX_POB_XML_BYTES:
            return None
        xml_text = xml_bytes.decode("utf-8-sig")
        if "<PathOfBuilding" in xml_text:
            if re.search(r"<!\s*(?:DOCTYPE|ENTITY)\b", xml_text, re.I):
                return None
            return xml_text
    except Exception:
        return None
    return None


def fetch_pobbin_code(code_id: str) -> str:
    url = f"https://pobb.in/{code_id}/raw"
    req = urllib.request.Request(url, headers=GENERIC_HEADERS)
    with urllib.request.urlopen(req, timeout=HTTP_TIMEOUT_SEC) as resp:
        return resp.read().decode("utf-8", "replace").strip()


_NUM_OR_RANGE_RE = re.compile(r"\(\s*[-+]?\d+(?:\.\d+)?\s*[—–-]\s*[-+]?\d+(?:\.\d+)?\s*\)|[-+]?\d+(?:\.\d+)?")
_POB_RANGE_TAG_RE = re.compile(r"\{range:([0-9.,]+)\}")
_POB_PAREN_RANGE_RE = re.compile(r"\(\s*(-?\d+(?:\.\d+)?)\s*-\s*(-?\d+(?:\.\d+)?)\s*\)")

_EN_ZH_TRANS_CACHE: Optional[Dict[str, Any]] = None


def _norm_mod_template(text: str) -> str:
    """Normalize a mod line into a `#`-placeholder template for EN->ZH lookup."""
    s = re.sub(r"\s+", " ", (text or "").strip())
    # Collapse `6 - 10` / `6 to 10` / `(50—80)` / `25` to `#`
    s = re.sub(r"\(\s*-?\d+(?:\.\d+)?\s*[—–-]\s*-?\d+(?:\.\d+)?\s*\)", "#", s)
    s = re.sub(r"-?\d+(?:\.\d+)?", "#", s)
    s = re.sub(r"\s+", " ", s).strip().lower()
    return s


def _extract_mod_numbers(text: str) -> List[str]:
    return re.findall(r"\(\s*-?\d+(?:\.\d+)?\s*[—–-]\s*-?\d+(?:\.\d+)?\s*\)|-?\d+(?:\.\d+)?", text or "")


def _get_en_zh_translator(db: Any = None) -> Dict[str, Any]:
    """Build (once) a bidirectional offline EN<->ZH dictionary from P2F's own 1.0.1 bilingual files."""
    global _EN_ZH_TRANS_CACHE
    if _EN_ZH_TRANS_CACHE is not None:
        return _EN_ZH_TRANS_CACHE

    mod_map: Dict[str, str] = {}
    mod_zh_en: Dict[str, str] = {}
    anoint_map: Dict[str, str] = {}
    anoint_zh_en: Dict[str, str] = {}
    base_map: Dict[str, str] = {
        "ruby": "红玉",
        "emerald": "翠绿",
        "sapphire": "蓝玉",
        "diamond": "钻石",
        "time-lost ruby": "失时红玉",
        "time-lost emerald": "失时翠绿",
        "time-lost sapphire": "失时蓝玉",
        "time-lost diamond": "失时钻石",
    }
    base_zh_en: Dict[str, str] = {
        "红玉": "Ruby",
        "翠绿": "Emerald",
        "蓝玉": "Sapphire",
        "钻石": "Diamond",
        "失时红玉": "Time-Lost Ruby",
        "失时翠绿": "Time-Lost Emerald",
        "失时蓝玉": "Time-Lost Sapphire",
        "失时钻石": "Time-Lost Diamond",
    }

    def _register_pair(en_txt: str, zh_txt: str) -> None:
        if not en_txt or not zh_txt:
            return
        et = _norm_mod_template(en_txt)
        zt = _norm_mod_template(zh_txt)
        if not et or not zt:
            return
        if et.count("#") == zt.count("#"):
            zh_clean = re.sub(r"\(\s*-?\d+(?:\.\d+)?\s*[—–-]\s*-?\d+(?:\.\d+)?\s*\)", "#", zh_txt.strip())
            zh_clean = re.sub(r"-?\d+(?:\.\d+)?", "#", zh_clean)
            en_clean = re.sub(r"\(\s*-?\d+(?:\.\d+)?\s*[—–-]\s*-?\d+(?:\.\d+)?\s*\)", "#", en_txt.strip())
            en_clean = re.sub(r"-?\d+(?:\.\d+)?", "#", en_clean)
            if zh_clean.count("#") == et.count("#"):
                mod_map.setdefault(et, zh_clean)
            if en_clean.count("#") == zt.count("#"):
                mod_zh_en.setdefault(zt, en_clean)

    # Mageblood rolls are keywords, not the generic unique template.
    legacy_aliases = {"Mage's Legacy 继承": "法师遗产"}
    keywords = BASE_DIR / "output/keywords/poe2_keywords.jsonl"
    if keywords.exists():
        for line in keywords.read_text(encoding="utf-8").splitlines():
            if '"Legacy_of_' not in line:
                continue
            row = json.loads(line)
            slug, name = row.get("slug", ""), row.get("name", "")
            if slug.startswith("Legacy_of_") and name.endswith("遗产"):
                _register_pair(slug.replace("_", " "), name)
                legacy_aliases[name[:-2] + " 继承"] = name

    # 1. Bilingual uniques (516 1-to-1 by slug)
    zh_u_path = BASE_DIR / "output" / "uniques" / "poe2_uniques.jsonl"
    en_u_path = BASE_DIR / "output" / "en" / "uniques" / "poe2_uniques.jsonl"
    if zh_u_path.exists() and en_u_path.exists():
        try:
            zh_u = {
                obj["slug"]: obj
                for line in zh_u_path.read_text(encoding="utf-8").splitlines()
                if line.strip() and (obj := json.loads(line)).get("slug")
            }
            for line in en_u_path.read_text(encoding="utf-8").splitlines():
                if not line.strip():
                    continue
                eu = json.loads(line)
                zu = zh_u.get(eu.get("slug"))
                if not zu:
                    continue
                for field in ("implicit_mods", "explicit_mods", "cultivated_mods"):
                    el = eu.get(field) or []
                    zl = zu.get(field) or []
                    if len(el) == len(zl):
                        for e_line, z_line in zip(el, zl):
                            _register_pair(e_line, z_line)
        except Exception:
            pass

    # 2. Bilingual mods (24,233 index-aligned)
    zh_m_path = BASE_DIR / "output" / "poe2_mods.jsonl"
    en_m_path = BASE_DIR / "output" / "en" / "poe2_mods.jsonl"
    if zh_m_path.exists() and en_m_path.exists():
        try:
            zh_lines = [l for l in zh_m_path.read_text(encoding="utf-8").splitlines() if l.strip()]
            en_lines = [l for l in en_m_path.read_text(encoding="utf-8").splitlines() if l.strip()]
            if len(zh_lines) == len(en_lines):
                for zl, el in zip(zh_lines, en_lines):
                    zm = json.loads(zl)
                    em = json.loads(el)
                    if not same_modifier(zm, em):
                        continue
                    zt = (zm.get("text") or "").strip()
                    et = (em.get("text") or "").strip()
                    if not zt or not et:
                        continue
                    _register_pair(et, zt)
                    if " / " in et and " / " in zt:
                        ep = [x.strip() for x in et.split(" / ")]
                        zp = [x.strip() for x in zt.split(" / ")]
                        if len(ep) == len(zp):
                            for e_sub, z_sub in zip(ep, zp):
                                _register_pair(e_sub, z_sub)
        except Exception:
            pass

    # 3. Bases EN <-> ZH (read directly from ZH jsonl so language-agnostic)
    zh_b_path = BASE_DIR / "output" / "bases" / "poe2_bases.jsonl"
    if zh_b_path.exists():
        try:
            for line in zh_b_path.read_text(encoding="utf-8").splitlines():
                if not line.strip():
                    continue
                b = json.loads(line)
                en_n = (b.get("name_en") or "").strip()
                zh_n = (b.get("name") or "").strip()
                if en_n and zh_n:
                    base_map[en_n.lower()] = zh_n
                    base_zh_en[zh_n] = en_n
        except Exception:
            pass
    elif db is not None:
        for b in getattr(db, "bases", []) or []:
            en_n = (b.get("name_en") or "").strip()
            zh_n = (b.get("name") or "").strip()
            if en_n and zh_n:
                base_map[en_n.lower()] = zh_n
                if re.search(r"[\u4e00-\u9fff]", zh_n):
                    base_zh_en[zh_n] = en_n

    # 4. Anoints & Passive Notables EN <-> ZH
    zh_a_path = BASE_DIR / "output" / "liquid_emotions" / "poe2_anoints.jsonl"
    en_a_path = BASE_DIR / "output" / "en" / "liquid_emotions" / "poe2_anoints.jsonl"
    en_anoint_canonical: Dict[str, str] = {}
    if en_a_path.exists():
        try:
            for line in en_a_path.read_text(encoding="utf-8").splitlines():
                if not line.strip():
                    continue
                ea = json.loads(line)
                nm = (ea.get("name") or ea.get("english_name") or "").strip()
                if nm:
                    en_anoint_canonical[re.sub(r"[^a-z0-9]", "", nm.lower())] = nm
        except Exception:
            pass
    if zh_a_path.exists():
        try:
            for line in zh_a_path.read_text(encoding="utf-8").splitlines():
                if not line.strip():
                    continue
                a = json.loads(line)
                en_raw = (a.get("english_name") or "").strip()
                zh_n = (a.get("name") or "").strip()
                en_n = en_anoint_canonical.get(re.sub(r"[^a-z0-9]", "", en_raw.lower()), en_raw)
                if en_n and zh_n:
                    anoint_map[en_n.lower()] = zh_n
                    anoint_map[en_raw.lower()] = zh_n
                    anoint_zh_en[zh_n] = en_n
        except Exception:
            pass
    zh_p_path = BASE_DIR / "output" / "passive_tree" / "poe2_passives.jsonl"
    en_p_path = BASE_DIR / "output" / "en" / "passive_tree" / "poe2_passives.jsonl"
    if zh_p_path.exists() and en_p_path.exists():
        try:
            en_p_by_id = {}
            for line in en_p_path.read_text(encoding="utf-8").splitlines():
                if not line.strip():
                    continue
                ep = json.loads(line)
                pid = str(ep.get("id") or ep.get("hash") or "")
                if pid:
                    en_p_by_id[pid] = (ep.get("name") or "").strip()
            for line in zh_p_path.read_text(encoding="utf-8").splitlines():
                if not line.strip():
                    continue
                zp = json.loads(line)
                pid = str(zp.get("id") or zp.get("hash") or "")
                zn = (zp.get("name") or "").strip()
                en = en_p_by_id.get(pid, "")
                # Handle `English(中文)` or plain Chinese name
                m = re.match(r"^([A-Za-z0-9 '\-]+)\(([^)]+)\)$", zn)
                if m:
                    anoint_map.setdefault(m.group(1).strip().lower(), m.group(2).strip())
                    anoint_zh_en.setdefault(m.group(2).strip(), en or m.group(1).strip())
                elif zn and en:
                    anoint_map.setdefault(en.lower(), zn)
                    anoint_zh_en.setdefault(zn, en)
        except Exception:
            pass

    # 5. Skills EN <-> ZH (for Grants Skill lines)
    skill_map: Dict[str, str] = {}
    skill_zh_en: Dict[str, str] = {}
    zh_s_path = BASE_DIR / "output" / "skills" / "poe2_skills.jsonl"
    if zh_s_path.exists():
        try:
            for line in zh_s_path.read_text(encoding="utf-8").splitlines():
                if not line.strip():
                    continue
                s = json.loads(line)
                en_n = (s.get("english_name") or "").strip()
                zh_n = (s.get("name") or "").strip()
                if en_n and zh_n:
                    skill_map[en_n.lower()] = zh_n
                    skill_zh_en[zh_n] = en_n
        except Exception:
            pass

    _EN_ZH_TRANS_CACHE = {
        "mods": mod_map,
        "legacy_aliases": legacy_aliases,
        "mods_zh_en": mod_zh_en,
        "anoints": anoint_map,
        "anoints_zh_en": anoint_zh_en,
        "bases": base_map,
        "bases_zh_en": base_zh_en,
        "skills": skill_map,
        "skills_zh_en": skill_zh_en,
    }
    return _EN_ZH_TRANS_CACHE


def _translate_mod_zh_to_en(line: str, trans: Dict[str, Any]) -> str:
    """Translate a Chinese mod line back into English while preserving exact numeric values."""
    s = (line or "").strip()
    s = trans.get("legacy_aliases", {}).get(s, s)
    if not s or not re.search(r"[\u4e00-\u9fff]", s):
        return s

    if s.startswith("羁绊：") or s.startswith("羁绊:"):
        rest = re.split(r"[：:]", s, maxsplit=1)[1].strip()
        return "Bonded: " + _translate_mod_zh_to_en(rest, trans)

    m_al = re.match(r"^配置\s+(.+)$", s)
    if m_al:
        raw_n = m_al.group(1).strip()
        en_n = trans["anoints_zh_en"].get(raw_n)
        return f"Allocates {en_n}" if en_n else f"Allocates {raw_n}"

    m_gs = re.match(r"^获得技能[：:]?\s*等级\s*(\d+)\s+(.+)$", s)
    if m_gs:
        lvl, raw_sk = m_gs.group(1), m_gs.group(2).strip()
        en_sk = trans["skills_zh_en"].get(raw_sk) or raw_sk
        return f"Grants Skill: Level {lvl} {en_sk}"

    zt = _norm_mod_template(s)
    en_tpl = trans["mods_zh_en"].get(zt)
    if en_tpl:
        nums = _extract_mod_numbers(s)
        if len(nums) == en_tpl.count("#"):
            out = en_tpl
            for num in nums:
                out = out.replace("#", num, 1)
            return out
    return s


def _translate_mod_en_to_zh(line: str, trans: Dict[str, Any]) -> str:
    """Translate a single English PoB2 mod line into Chinese while preserving exact numeric values."""
    s = (line or "").strip()
    s = trans.get("legacy_aliases", {}).get(s, s)
    if not s or re.search(r"[\u4e00-\u9fff]", s):
        return s

    # Bonded: prefix (PoE2 runes)
    if s.lower().startswith("bonded:"):
        rest = s.split(":", 1)[1].strip()
        return "羁绊：" + _translate_mod_en_to_zh(rest, trans)

    # Allocates <Notable>
    m_al = re.match(r"^Allocates\s+(.+)$", s, re.I)
    if m_al:
        raw_n = m_al.group(1).strip()
        zh_n = trans["anoints"].get(raw_n.lower())
        return f"配置 {zh_n}" if zh_n else f"配置 {raw_n}"

    # Grants Skill: Level X <Skill>
    m_gs = re.match(r"^Grants Skill:\s*Level\s+(\d+)\s+(.+)$", s, re.I)
    if m_gs:
        lvl, raw_sk = m_gs.group(1), m_gs.group(2).strip()
        zh_sk = trans["skills"].get(raw_sk.lower()) or raw_sk
        return f"获得技能：等级 {lvl} {zh_sk}"

    # Exact template lookup with numeric substitution
    et = _norm_mod_template(s)
    zh_tpl = trans["mods"].get(et)
    if not zh_tpl:
        # Also try normalizing `Adds # to #` <-> `Adds # - #`
        alt = et.replace(" to ", " - ")
        zh_tpl = trans["mods"].get(alt)
    if zh_tpl:
        nums = _extract_mod_numbers(s)
        if len(nums) == zh_tpl.count("#"):
            out = zh_tpl
            for num in nums:
                out = out.replace("#", num, 1)
            return out
    return s


def _resolve_pob_ranges(line: str) -> str:
    """Apply PoB `{range:...}` ratios to `(min-max)` placeholders to recover exact rolled values."""
    m_r = _POB_RANGE_TAG_RE.search(line)
    ratios = [float(x) for x in m_r.group(1).split(",") if x.strip()] if m_r else []
    cleaned = re.sub(r"\{[^}]+\}", "", line).strip()
    if not ratios or "(" not in cleaned:
        return cleaned

    idx = 0

    def _repl(match: re.Match) -> str:
        nonlocal idx
        lo = float(match.group(1))
        hi = float(match.group(2))
        ratio = ratios[min(idx, len(ratios) - 1)]
        idx += 1
        val = lo + (hi - lo) * ratio
        if "." not in match.group(1) and "." not in match.group(2):
            return str(int(round(val)))
        return f"{val:.2f}".rstrip("0").rstrip(".")

    return _POB_PAREN_RANGE_RE.sub(_repl, cleaned)


def _parse_pob_item_text(raw_text: str) -> Dict[str, Any]:
    from equipment_panel import pob_stats

    lines = [ln.strip() for ln in (raw_text or "").splitlines() if ln.strip()]
    rarity = "Normal"
    name = ""
    base_type = ""
    ilvl = 0
    corrupted = False
    sockets_total = 0
    socketed_runes: List[str] = []
    implicits: List[str] = []
    explicits: List[str] = []
    desecrated: List[str] = []
    enchants: List[str] = []
    rune_mods: List[str] = []
    granted_skills: List[str] = []

    idx = 0
    if idx < len(lines) and lines[idx].startswith("Rarity:"):
        rarity = _normalize_rarity(lines[idx].split(":", 1)[1].strip())
        idx += 1
    if idx < len(lines):
        first = lines[idx]
        idx += 1
        if idx < len(lines) and not any(
            lines[idx].startswith(p)
            for p in (
                "Item Level:", "Quality:", "Sockets:", "LevelReq:", "Implicits:",
                "Unique ID:", "Variant:", "Selected Variant:", "Armour:", "Evasion:",
                "Energy Shield:", "Radius:", "Limited to:", "Crafted:", "Prefix:", "Suffix:", "Rune:", "{",
            )
        ) and rarity in ("Rare", "Unique"):
            name = first
            base_type = lines[idx]
            idx += 1
        else:
            base_type = first

    # PoB2 writes the entire variant pool, with one selected ID per group.
    pale = name in ("Pale Sovereign's Demand", "苍白王谕", "蒼白王諭")
    selected = {}
    if pale:
        for line in lines[idx:]:
            match = re.fullmatch(r"Selected Variant Group:\s*(\d+)\s*=\s*(\d+)", line)
            if match:
                selected[match[1]] = match[2]
        variants = [line.partition(":")[2].strip() for line in lines[idx:] if line.startswith("Variant:")]
    implicit_count = 0
    implicit_seen = 0
    in_mods = False
    for line in lines[idx:]:
        if line.startswith("Item Level:"):
            ilvl = _safe_int(line.split(":", 1)[1])
            continue
        if line.startswith("Sockets:"):
            sockets_total = len(re.findall(r"[SRGBW]", line.split(":", 1)[1]))
            continue
        if line.startswith("Rune:"):
            rn = line.split(":", 1)[1].strip()
            if rn:
                socketed_runes.append(rn)
            continue
        if line.startswith("Implicits:"):
            implicit_count = _safe_int(line.split(":", 1)[1])
            in_mods = True
            continue
        if line in ("Corrupted", "已腐化"):
            corrupted = True
            continue
        if pale and "{variant:" in line:
            group = re.search(r"\{group:(\d+)\}", line)
            variant = re.search(r"\{variant:([0-9,]+)\}", line)
            if not group or not variant or selected.get(group[1]) not in variant[1].split(","):
                continue
            in_mods = True
        if not in_mods:
            continue
        is_rune = "{rune}" in line
        is_desecrated = "{desecrated}" in line
        is_enchant = "{enchant}" in line or line.startswith("Allocates ") or line.startswith("配置 ")
        cleaned = _resolve_pob_ranges(line)
        if not cleaned:
            continue
        in_implicit_zone = implicit_seen < implicit_count
        if in_implicit_zone:
            implicit_seen += 1
        if cleaned.startswith("Grants Skill:") or cleaned.startswith("获得技能"):
            granted_skills.append(cleaned)
        elif is_rune:
            rune_mods.append(cleaned)
        elif is_enchant:
            enchants.append(cleaned)
        elif in_implicit_zone:
            implicits.append(cleaned)
        elif is_desecrated:
            desecrated.append(cleaned)
        else:
            explicits.append(cleaned)

    if pale:
        for value in selected.values():
            if len(value) <= 5 and 1 <= int(value) <= len(variants):
                affinity = variants[int(value) - 1]
                if affinity.endswith(" Affinity") and affinity != "No Greater Affinity":
                    if not any(affinity in line for line in explicits):
                        explicits.append("Grants " + affinity)

    return {
        "rarity": rarity,
        "name": name,
        "base_type": base_type,
        "ilvl": ilvl,
        "panel_values": pob_stats(lines[idx:]),
        "corrupted": corrupted,
        "implicits": implicits,
        "enchants": enchants,
        "desecrated": desecrated,
        "explicits": explicits,
        "rune_mods": rune_mods,
        "granted_skills": granted_skills,
        "socketed_runes": socketed_runes,
        "sockets_total": sockets_total,
        "icon": "",
    }


def parse_pob_code(code: str, source_label: str = "PoB2 导出码", source_key: str = "") -> Dict[str, Any]:
    """Parse a PoB2 base64+zlib export code into a standard CharacterSnapshot."""
    compact = re.sub(r"\s+", "", code)
    xml_text = _try_decode_pob_xml(compact)
    if not xml_text:
        raise ValueError("Invalid PoB2 export code / 无效的 PoB2 导出码")
    digest = hashlib.sha256(compact.encode("ascii")).hexdigest()[:12]
    return parse_pob_xml(xml_text, source_label, source_key or f"pob:{digest}")


def parse_pob_xml(xml_text: str, source_label: str = "PoB2 XML", source_key: str = "") -> Dict[str, Any]:
    """Read a PoB2 document without evaluating its contents or fetching links."""
    if len(xml_text.encode("utf-8")) > MAX_POB_XML_BYTES:
        raise ValueError("PoB2 XML exceeds 10 MiB / PoB2 XML 超过 10 MiB")
    if re.search(r"<!\s*(?:DOCTYPE|ENTITY)\b", xml_text, re.I):
        raise ValueError("DTD and entity declarations are not allowed / 不支持 DTD 和实体声明")
    try:
        root = ET.fromstring(xml_text)
    except ET.ParseError as exc:
        raise ValueError("Invalid PoB2 XML / 无效的 PoB2 XML") from exc
    build_el = root.find("Build")
    if root.tag not in ("PathOfBuilding2", "PathOfBuilding") or build_el is None:
        raise ValueError("Expected a PoB2 build document / 请选择有效的 PoB2 构筑文件")
    stats_map: Dict[str, float] = {}
    if build_el is not None:
        for ps in build_el.findall("PlayerStat"):
            stat_name = ps.attrib.get("stat") or ""
            if stat_name:
                stats_map[stat_name] = _safe_float(ps.attrib.get("value"))
    # A fresh PoB2 recalculation supplies PlayerStat again. If there are no
    # calculated stats, don't turn the absent panel into zeros on reimport.
    missing_stats = not stats_map
    stats_stale = missing_stats and build_el is not None and build_el.get('p2fStale') == 'true'

    char_level = _safe_int(build_el.attrib.get("level") if build_el is not None else 0)
    asc_name = (build_el.attrib.get("ascendClassName") if build_el is not None else "") or ""
    class_name = (build_el.attrib.get("className") if build_el is not None else "") or ""
    if asc_name.lower() == "none":
        asc_name = ""
    char_name = (build_el.attrib.get("characterName") if build_el is not None else "") or ""

    items_by_id: Dict[str, Dict[str, Any]] = {}
    items_el = root.find("Items")
    active_item_set = (items_el.attrib.get("activeItemSet") if items_el is not None else "1") or "1"
    if items_el is not None:
        for it in items_el.findall("Item"):
            iid = it.attrib.get("id") or ""
            if iid:
                items_by_id[iid] = _parse_pob_item_text(it.text or "")

    slot_map_pob = {
        "Weapon 1": "Weapon",
        "Weapon 2": "Offhand",
        "Weapon 1 Swap": "Weapon2",
        "Weapon 2 Swap": "Offhand2",
        "Weapon 1 Set 3": "Weapon3",
        "Weapon 2 Set 3": "Offhand3",
        "Helmet": "Helm",
        "Body Armour": "BodyArmour",
        "Gloves": "Gloves",
        "Boots": "Boots",
        "Amulet": "Amulet",
        "Ring 1": "Ring",
        "Ring 2": "Ring2",
        "Ring 3": "Ring3",
        "Belt": "Belt",
    }
    equipped: List[Dict[str, Any]] = []
    jewels: List[Dict[str, Any]] = []
    seen_jewel_ids = set()
    active_weapon_set = 1

    def _consume_slots(parent_el: ET.Element) -> None:
        nonlocal active_weapon_set
        if parent_el.get("weaponSet") in ("2", "3"):
            active_weapon_set = int(parent_el.get("weaponSet"))
        for sl in parent_el.findall("Slot"):
            sname = sl.attrib.get("name") or ""
            iid = sl.attrib.get("itemId") or "0"
            if iid == "0" or iid not in items_by_id:
                continue
            item_copy = dict(items_by_id[iid])
            if sname.startswith("Jewel "):
                seen_jewel_ids.add(iid)
                jewels.append({
                    "socket": sname,
                    "rarity": item_copy.get("rarity") or "Rare",
                    "name": item_copy.get("name") or "",
                    "base_type": item_copy.get("base_type") or "",
                    "ilvl": item_copy.get("ilvl", 0),
                    "panel_values": item_copy.get("panel_values") or {},
                    "icon": "",
                    "mods": item_copy.get("enchants", []) + item_copy.get("implicits", []) + item_copy.get("desecrated", []) + item_copy.get("explicits", []),
                })
                continue
            mapped_slot = slot_map_pob.get(sname)
            subkind = ""
            if not mapped_slot:
                if sname.startswith("Flask"):
                    mapped_slot = "Flask"
                    subkind = "flask"
                elif sname.startswith("Charm"):
                    mapped_slot = "Flask"
                    subkind = "charm"
            if mapped_slot:
                item_copy["slot"] = mapped_slot
                item_copy["subkind"] = subkind
                equipped.append(item_copy)

    if items_el is not None:
        item_set_el = None
        for iset in items_el.findall("ItemSet"):
            if iset.attrib.get("id") == active_item_set:
                item_set_el = iset
                break
        if item_set_el is not None:
            _consume_slots(item_set_el)
        else:
            _consume_slots(items_el)

    # Skills
    from pob_card_fields import _gem_is_support, displayed_gems, main_group_number, skill_groups
    squire_items = []
    skills: List[Dict[str, Any]] = []
    primary_index = main_group_number(build_el) - 1
    skills_el = root.find("Skills")
    if skills_el is not None:
        skill_sets = skills_el.findall("SkillSet")
        active_ss_id = skills_el.attrib.get("activeSkillSet") or "1"
        target_parent = skills_el
        for ss in skill_sets:
            if ss.attrib.get("id") == active_ss_id:
                target_parent = ss
                break
        for group_index, sk in enumerate(skill_groups(target_parent)):
            if sk.attrib.get("enabled", "true").lower() in ('false', '0'):
                continue
            positions, _ = displayed_gems(
                sk, lambda gem: gem.get("enabled", "true").strip().lower() not in ("false", "0"))
            if not positions:
                continue
            gems = sk.findall("Gem")
            main_g = gems[positions[0]]
            supports = [gems[i] for i in positions[1:]]
            is_squire = (main_g.get("nameSpec") in SQUIRE_SKILLS or main_g.get("skillId") == "SquireCompanionPlayer")
            if is_squire:
                if items_el is not None and not squire_items:
                    ref = main_g.get("skillMinionItemSet") or main_g.get("skillMinionItemSetCalcs")
                    sets = [group for group in items_el.findall("ItemSet") if group.get("id") != active_item_set]
                    matches = [group for group in sets if (group.get("id") == ref if ref else
                               group.get("title", "").strip().casefold() in {"squire", "侍从", "侍從"})]
                    if len(matches) == 1:
                        for slot in matches[0].findall("Slot"):
                            key = slot_map_pob.get(slot.get("name"))
                            item = items_by_id.get(slot.get("itemId"))
                            if key and item:
                                squire_items.append(dict(item, slot=key))
            skills.append({
                "group_index": group_index,
                "skill_source": pob_source(sk, is_squire),
                "source_slot": slot_map_pob.get(sk.get("slot"), ""),
                "source_type": sk.get("source", "").partition(":")[0],
                "skill_id": main_g.get("skillId", ""),
                "gem_id": main_g.get("gemId", ""),
                "unnamed": not (main_g.get("nameSpec") or "").strip(),
                "role": "support" if _gem_is_support(main_g) else "active",
                "gem_index": positions[0],
                "primary": group_index == primary_index,
                "name": main_g.attrib.get("nameSpec") or main_g.attrib.get("skillId") or "",
                "level": _safe_int(main_g.attrib.get("level")),
                "quality": _safe_int(main_g.attrib.get("quality")),
                "sockets_total": max(len(supports), 0),
                "icon": "",
                "supports": [
                    {
                        "skill_id": s.get("skillId", ""),
                        "gem_id": s.get("gemId", ""),
                        "name": s.attrib.get("nameSpec") or s.attrib.get("skillId") or "",
                        "level": _safe_int(s.attrib.get("level")),
                        "quality": _safe_int(s.attrib.get("quality")),
                        "is_support": _gem_is_support(s),
                        "gem_index": position,
                        "icon": "",
                    }
                    for position, s in zip(positions[1:], supports)
                ],
            })

    # Tree hashes + WeaponSet1/WeaponSet2/WeaponSet3 + socketed jewels in <Tree><Spec><Sockets>
    hashes: List[str] = []
    ws1_hashes: List[str] = []
    ws2_hashes: List[str] = []
    ws3_hashes: List[str] = []
    tree_el = root.find("Tree")
    if tree_el is not None:
        active_spec = _safe_int(tree_el.attrib.get("activeSpec"), 1)
        specs = tree_el.findall("Spec")
        spec = specs[active_spec - 1] if 0 < active_spec <= len(specs) else (specs[0] if specs else None)
        if spec is not None:
            nodes_str = spec.attrib.get("nodes") or ""
            hashes = [n.strip() for n in nodes_str.split(",") if n.strip().isdigit()]
            for tag_name, target in (("WeaponSet1", ws1_hashes), ("WeaponSet2", ws2_hashes), ("WeaponSet3", ws3_hashes)):
                ws_el = spec.find(tag_name)
                if ws_el is not None:
                    ws_str = ws_el.attrib.get("nodes") or ""
                    for nid in ws_str.split(","):
                        nid = nid.strip()
                        if nid.isdigit():
                            target.append(nid)
                            if nid not in hashes:
                                hashes.append(nid)
            socks_el = spec.find("Sockets")
            if socks_el is not None:
                for sock in socks_el.findall("Socket"):
                    iid = sock.attrib.get("itemId") or "0"
                    nid = sock.attrib.get("nodeId") or ""
                    if iid == "0" or iid not in items_by_id or iid in seen_jewel_ids:
                        continue
                    seen_jewel_ids.add(iid)
                    it = items_by_id[iid]
                    jewels.append({
                        "socket": f"珠宝槽 #{nid}" if nid else "珠宝槽",
                        "node_id": nid,
                        "rarity": it.get("rarity") or "Rare",
                        "name": it.get("name") or "",
                        "base_type": it.get("base_type") or "",
                        "ilvl": it.get("ilvl", 0),
                        "panel_values": it.get("panel_values") or {},
                        "icon": "",
                        "mods": it.get("enchants", []) + it.get("implicits", []) + it.get("desecrated", []) + it.get("explicits", []),
                    })

    if active_weapon_set == 1:
        slots = {it["slot"] for it in equipped}
        if not slots.intersection(("Weapon", "Offhand")):
            for number in (2, 3):
                if slots.intersection((f"Weapon{number}", f"Offhand{number}")):
                    active_weapon_set = number
                    break

    dps_val = int(
        stats_map.get("FullDPS")
        or stats_map.get("CombinedDPS")
        or stats_map.get("TotalDPS")
        or stats_map.get("AverageDamage")
        or 0
    )

    return {
        "source": "pob",
        "source_label": source_label,
        "source_key": source_key or "pob-xml:" + hashlib.sha256(xml_text.encode("utf-8")).hexdigest(),
        "active_weapon_set": active_weapon_set,
        "squire_items": squire_items,
        "character": {
            "name": char_name or f"{asc_name or class_name or 'PoB'} Lv.{char_level or '?'}",
            "account": "",
            "level": char_level,
            "ascendancy_raw": asc_name or class_name,
            "league": "",
        },
        "stats_stale": stats_stale,
        "stats_missing": missing_stats,
        "stats": {} if missing_stats else {
            "life": int(stats_map.get("Life", 0)),
            "energy_shield": int(stats_map.get("EnergyShield", 0)),
            "mana": int(stats_map.get("Mana", 0)),
            "spirit": int(stats_map.get("Spirit", 0)),
            "strength": int(stats_map.get("Str", 0)),
            "dexterity": int(stats_map.get("Dex", 0)),
            "intelligence": int(stats_map.get("Int", 0)),
            "armour": int(stats_map.get("Armour", 0)),
            "phys_reduction": int(stats_map.get("PhysicalDamageReduction", 0)),
            "evasion": int(stats_map.get("Evasion", 0)),
            "evasion_chance": int(stats_map.get("EvadeChance", 0)),
            "block_chance": int(stats_map.get("EffectiveBlockChance", stats_map.get("BlockChance", 0))),
            "fire_res": int(stats_map.get("FireResist", 0)),
            "cold_res": int(stats_map.get("ColdResist", 0)),
            "lightning_res": int(stats_map.get("LightningResist", 0)),
            "chaos_res": int(stats_map.get("ChaosResist", 0)),
            "movement_speed": int(stats_map.get("EffectiveMovementSpeedMod", 1.0) * 100),
            "dps": dps_val,
            "ehp": int(stats_map.get("TotalEHP", 0)),
        },
        "items": equipped,
        "skills": skills,
        "jewels": jewels,
        "passive_hashes": hashes,
        "weapon_set_1_hashes": ws1_hashes,
        "weapon_set_2_hashes": ws2_hashes,
        "weapon_set_3_hashes": ws3_hashes,
    }


# ==================== Local P2F DB Alignment ====================

# These four bundled icons are identical silhouette placeholders.
_PORTRAIT_ART = {"Master_at_Arms", "Knight", "Assassin", "Infiltrator"}


def _portrait_key(name: str) -> str:
    return re.sub(r"[\s_-]+", "", name).casefold()


def _resolve_ascendancy_avatar(db: Any, asc_candidates: List[str]) -> str:
    """Match full names, including the tree's English(Chinese) labels."""
    targets = {_portrait_key(part) for name in asc_candidates if name
               for part in re.split(r"[()（）]", name) if part.strip()}
    for name in asc_candidates:
        triple = resolve_ascendancy_names(name)
        if triple:
            targets.add(_portrait_key(triple[1]))
    rows = getattr(db, "ascendancies", []) or []
    for row in rows:
        names = [row.get(k) or "" for k in ("name", "english_name", "slug", "tree_name")]
        if not any(_portrait_key(part) in targets for name in names
                   for part in re.split(r"[()（）]", name) if part.strip()):
            continue
        icon = row.get("icon_file") or ""
        if Path(icon).stem in _PORTRAIT_ART and row.get("art_file"):
            icon = row["art_file"]
        if icon:
            return f"/ascendancy-images/{Path(icon).name}"
    for row in rows:
        if any(_portrait_key(row.get(k) or "") in targets
               for k in ("base_class", "base_class_en", "base_class_slug")):
            if row.get("base_icon_file"):
                return f"/ascendancy-images/{Path(row['base_icon_file']).name}"
    return ""


def _align_skill_groups(build, data, *, importing=False):
    """Use the same identity, icon and tooltip for fresh imports and saved cards."""
    for group in build.skill_groups:
        for gem in (group.main, *group.socketed_gems):
            row = gem.data
            main = gem is group.main
            match = data.skill(row)
            if match:
                row.update(db_name=match.get("name") or row.get("name", ""),
                           db_slug=match.get("slug") or "",
                           gem_color=match.get("gem_color") or "",
                           tags=norm_tags(match.get("tags"))[:6 if main else 5],
                           hover=gem_hover(match, _safe_int(gem.level)))
                row["icon"] = skill_icon(match) or row.get("icon", "")
                if main:
                    row["category"] = match.get("category") or ""
            elif importing:
                row.update(db_name=row.get("name", ""), db_slug="", gem_color="", tags=[], hover=None)
                if main:
                    row["category"] = ""
            if importing and main:
                row["supported_by"] = set(match.get("supported_by") or []) if match else None


def normalize_with_db(snapshot: Dict[str, Any], db: Any) -> Dict[str, Any]:
    """Align raw snapshot entities (items, jewels, skills, passives) against P2F's local ModDatabase."""
    data = registry(db)
    build = Build.read(snapshot, data)
    build.project()
    lang = getattr(db, "lang", "zh")
    is_en = lang == "en"
    trans = None if is_en else _get_en_zh_translator(db)

    # 1. Resolve Ascendancy display name, local avatar portrait & localize auto-generated PoB character name
    char = snapshot.get("character") or {}
    asc_raw = (char.get("ascendancy_raw") or "").strip()
    asc_triple = resolve_ascendancy_names(asc_raw)
    if asc_triple:
        asc_zh, asc_en, asc_tw = asc_triple
        char["ascendancy"] = _ascendancy_for_lang(asc_triple, lang)
        char["ascendancy_en"] = asc_en
        char["ascendancy_zh"] = asc_zh
        char["ascendancy_tw"] = asc_tw
    else:
        char["ascendancy"] = asc_raw
        char["ascendancy_en"] = asc_raw
        char["ascendancy_zh"] = asc_raw

    if not is_en and char.get("name") and asc_triple and char["name"].startswith(asc_triple[1]):
        char["name"] = char["name"].replace(asc_triple[1], char["ascendancy"], 1)

    # 2. Align gear & resolve local icons + translate EN PoB bases/mods into ZH + detect all anoints
    anoint_names: List[str] = []
    player_items = snapshot.get("items") or []
    for index, item in enumerate(build.all_equipment):
        if _is_unique_rarity(item.get("rarity", "")):
            data.identify_unique(item)
        else:
            data.flask_image(item)
        if not item.get("icon"):
            b = data.bases.resolve(item.get("base_type"))
            if b:
                local_img = base_icon(b)
                if local_img:
                    item["icon"] = local_img

        # Translate base_type & mods to Chinese when in ZH mode
        if trans:
            raw_bt = (item.get("base_type") or "").strip()
            zh_bt = trans["bases"].get(raw_bt.lower())
            if zh_bt and zh_bt != raw_bt:
                item["base_type_en"] = raw_bt
                item["base_type"] = zh_bt
            # For non-unique English-named items (Rare/Magic from PoB), show Chinese base_type cleanly
            if not _is_unique_rarity(item.get("rarity", "")) and item.get("base_type"):
                raw_nm = (item.get("name") or "").strip()
                if raw_nm and not re.search(r"[\u4e00-\u9fff]", raw_nm):
                    item["db_name"] = item["base_type"]
            for field in ("implicits", "enchants", "desecrated", "explicits", "rune_mods", "granted_skills"):
                if item.get(field):
                    item[field] = [_translate_mod_en_to_zh(m, trans) for m in item[field]]

        if index < len(player_items) and item.get("slot") == "Amulet":
            for mod in (item.get("enchants") or []) + (item.get("implicits") or []) + (item.get("explicits") or []):
                m = re.search(r"(?:配置|Allocates)\s+([^\n，,]+)", mod)
                if m:
                    an_nm = m.group(1).strip()
                    if an_nm and an_nm not in anoint_names:
                        anoint_names.append(an_nm)
    anoint_name = " / ".join(anoint_names)

    # 2b. Align jewels icons, unique slugs, base names & mods
    for jw in build.jewels:
        if _is_unique_rarity(jw.get("rarity", "")):
            data.identify_unique(jw)
        if not jw.get("icon"):
            b = data.bases.resolve(jw.get("base_type"))
            if b:
                local_img = base_icon(b)
                if local_img:
                    jw["icon"] = local_img
        if trans:
            raw_bt = (jw.get("base_type") or "").strip()
            zh_bt = trans["bases"].get(raw_bt.lower())
            if zh_bt:
                jw["base_type_en"] = raw_bt
                jw["base_type"] = zh_bt
            if not _is_unique_rarity(jw.get("rarity", "")) and jw.get("base_type"):
                raw_nm = (jw.get("name") or "").strip()
                if raw_nm and not re.search(r"[\u4e00-\u9fff]", raw_nm):
                    jw["db_name"] = jw["base_type"]
            if jw.get("mods"):
                jw["mods"] = [_translate_mod_en_to_zh(m, trans) for m in jw["mods"]]

    _align_skill_groups(build, data, importing=True)

    # 4. Align passive tree hashes (including Weapon Set 1 / 2 / 3) & build tree_build payload
    pnodes = data.passives
    ws1_set = set(str(x) for x in (snapshot.get("weapon_set_1_hashes") or []))
    ws2_set = set(str(x) for x in (snapshot.get("weapon_set_2_hashes") or []))
    ws3_set = set(str(x) for x in (snapshot.get("weapon_set_3_hashes") or []))
    keystones: List[Dict[str, Any]] = []
    jewel_sockets: List[Dict[str, Any]] = []
    notables: List[Dict[str, Any]] = []
    set1_notables: List[Dict[str, Any]] = []
    set2_notables: List[Dict[str, Any]] = []
    set3_notables: List[Dict[str, Any]] = []
    asc_nodes: List[Dict[str, Any]] = []
    main_passives: List[str] = []
    asc_passives: List[str] = []
    detected_asc_key = ""
    detected_class_start = ""

    for h in snapshot.get("passive_hashes") or []:
        sid = str(h)
        node = pnodes.get(sid)
        if not node:
            continue
        ntype = str(node.get("node_type") or node.get("type") or "")
        asc = node.get("ascendancy") or ""
        nname = node.get("name") or sid
        nstats = list(node.get("stats") or [])
        is_asc_start = ntype in ("升华起点", "Ascendancy Start") or bool(node.get("is_ascendancy_start"))
        if asc:
            asc_passives.append(sid)
            if not detected_asc_key:
                detected_asc_key = asc
            if not is_asc_start:
                asc_nodes.append({
                    "id": sid,
                    "name": nname,
                    "type": ntype,
                    "is_notable": bool(node.get("is_notable")),
                    "stats": nstats,
                })
        else:
            main_passives.append(sid)
            if node.get("is_keystone") or ntype.lower() == "keystone" or ntype == "关键天赋":
                keystones.append({"id": sid, "name": nname, "stats": nstats})
            elif node.get("is_jewel_socket") or ntype in ("珠宝插槽", "Jewel Socket"):
                jewel_sockets.append({"id": sid, "name": nname or "珠宝插槽", "stats": nstats})
            elif node.get("is_notable") or ntype.lower() == "notable" or ntype == "核心天赋":
                entry = {"id": sid, "name": nname, "stats": nstats}
                in_ws = False
                if sid in ws1_set:
                    set1_notables.append(entry)
                    in_ws = True
                if sid in ws2_set:
                    set2_notables.append(entry)
                    in_ws = True
                if sid in ws3_set:
                    set3_notables.append(entry)
                    in_ws = True
                if not in_ws:
                    notables.append(entry)

    asc_starts = data.ascendancy_starts
    asc_start_id = asc_starts.get(detected_asc_key, "") if detected_asc_key else ""
    class_key = ""
    asc_targets = {
        x.lower()
        for x in (detected_asc_key, char.get("ascendancy", ""), char.get("ascendancy_en", ""), char.get("ascendancy_zh", ""))
        if x
    }
    for opt in data.class_options:
        for a in opt.get("ascendancies") or []:
            a_name = a.get("name", "") if isinstance(a, dict) else str(a)
            a_low = a_name.lower()
            if any(t and (t == a_low or t in a_low) for t in asc_targets):
                detected_class_start = opt.get("start") or ""
                class_key = opt.get("key") or ""
                detected_asc_key = a_name
                asc_start_id = (a.get("start") if isinstance(a, dict) else "") or asc_starts.get(a_name, "")
                break
        if detected_class_start:
            break

    if not detected_class_start and main_passives:
        alloc_set = set(main_passives)
        for opt in data.class_options:
            st = opt.get("start") or ""
            st_node = pnodes.get(st)
            if st_node and (st in alloc_set or any(str(nb) in alloc_set for nb in (st_node.get("neighbors") or []))):
                detected_class_start = st
                class_key = opt.get("key") or ""
                break

    snapshot["passives_summary"] = {
        "total_allocated": len(main_passives),
        "ascendancy_allocated": len(asc_nodes),
        "weapon_set_1_count": len(ws1_set),
        "weapon_set_2_count": len(ws2_set),
        "weapon_set_3_count": len(ws3_set),
        "keystones": keystones,
        "jewel_sockets": jewel_sockets,
        "notables": notables,
        "set1_notables": set1_notables,
        "set2_notables": set2_notables,
        "set3_notables": set3_notables,
        "ascendancy_nodes": asc_nodes,
        "anoint": anoint_name,
    }
    char["avatar"] = _resolve_ascendancy_avatar(
        db, [asc_raw, char["ascendancy_en"], char["ascendancy_zh"], detected_asc_key]
    )
    snapshot["tree_build"] = {
        "app": "poe2-foundry",
        "kind": "passive-build",
        "version": 1,
        "class": class_key,
        "class_key": class_key,
        "class_start": detected_class_start,
        "ascendancy": detected_asc_key,
        "ascendancy_start": asc_start_id,
        "passives": main_passives,
        "ascendancy_passives": asc_passives,
        "weapon_set_1": sorted(ws1_set),
        "weapon_set_2": sorted(ws2_set),
        "weapon_set_3": sorted(ws3_set),
        "anoint": "",
    }
    return snapshot


# ==================== Deterministic Pre-check Engine ====================

def precheck_build(snapshot: Dict[str, Any], lang: str = "zh") -> List[Dict[str, str]]:
    """Run zero-hallucination deterministic health checks on a normalized snapshot."""
    if snapshot.get('stats_stale') or snapshot.get('stats_missing'):
        return []
    is_en = lang == "en"
    checks: List[Dict[str, str]] = []
    stats = snapshot.get("stats") or {}
    if "stats" in (snapshot.get("unavailable_fields") or []):
        return []
    char = snapshot.get("character") or {}
    level = _safe_int(char.get("level"))
    ps = snapshot.get("passives_summary") or {}

    low_ele = []
    for key, zh_lbl, en_lbl in (
        ("fire_res", "火焰抗性", "Fire Res"),
        ("cold_res", "冰霜抗性", "Cold Res"),
        ("lightning_res", "闪电抗性", "Lightning Res"),
    ):
        val = _safe_int(stats.get(key))
        if val < 75:
            low_ele.append(f"{en_lbl if is_en else zh_lbl} {val}%")
    if low_ele:
        checks.append({
            "severity": "error",
            "category": "Resistances" if is_en else "元素抗性",
            "title": ("Uncapped Elemental Res: " + ", ".join(low_ele)) if is_en else ("元素抗性未满 75%：" + "、".join(low_ele)),
            "detail": "",
        })
    else:
        checks.append({
            "severity": "ok",
            "category": "Resistances" if is_en else "元素抗性",
            "title": (
                f"Elemental Res capped ({stats.get('fire_res',0)}/{stats.get('cold_res',0)}/{stats.get('lightning_res',0)}%)"
                if is_en else f"三元素抗性已达标（火 {stats.get('fire_res',0)}% / 冰 {stats.get('cold_res',0)}% / 电 {stats.get('lightning_res',0)}%）"
            ),
            "detail": "",
        })

    chaos = _safe_int(stats.get("chaos_res"))
    if chaos < 0:
        checks.append({"severity": "error", "category": "Chaos Res" if is_en else "混沌抗性", "title": f"Negative Chaos Res ({chaos}%)" if is_en else f"混沌抗性为负（{chaos}%）", "detail": ""})
    elif chaos < 50:
        checks.append({"severity": "warn", "category": "Chaos Res" if is_en else "混沌抗性", "title": f"Low Chaos Res ({chaos}%)" if is_en else f"混沌抗性偏低（{chaos}%）", "detail": ""})
    else:
        checks.append({"severity": "ok", "category": "Chaos Res" if is_en else "混沌抗性", "title": f"Chaos Res healthy ({chaos}%)" if is_en else f"混沌抗性良好（{chaos}%）", "detail": ""})

    pool = _safe_int(stats.get("life")) + _safe_int(stats.get("energy_shield"))
    if level >= 80 and 0 < pool < 2800:
        checks.append({"severity": "error", "category": "Defense Pool" if is_en else "有效血池", "title": f"Low Life+ES pool ({pool}) at Lv.{level}" if is_en else f"Lv.{level} 血+盾总量偏低（{pool}）", "detail": ""})
    elif level >= 80 and pool >= 2800:
        checks.append({"severity": "ok", "category": "Defense Pool" if is_en else "有效血池", "title": f"Life {stats.get('life',0)} + ES {stats.get('energy_shield',0)} (Total {pool})" if is_en else f"生命 {stats.get('life',0)} + 护盾 {stats.get('energy_shield',0)}（总池 {pool}）", "detail": ""})

    has_amulet = any(it.get("slot") == "Amulet" for it in (snapshot.get("items") or []))
    if has_amulet and not ps.get("anoint"):
        checks.append({"severity": "warn", "category": "Anoint" if is_en else "项链涂油", "title": "No Anoint detected on Amulet" if is_en else "项链未检测到涂油天赋", "detail": ""})
    elif ps.get("anoint"):
        checks.append({"severity": "ok", "category": "Anoint" if is_en else "项链涂油", "title": (f"Amulet Anoint: {ps['anoint']}" if is_en else f"项链已涂油：{ps['anoint']}"), "detail": ""})

    asc_cnt = _safe_int(ps.get("ascendancy_allocated"))
    if level >= 75 and 0 < asc_cnt < 8:
        checks.append({"severity": "warn", "category": "Ascendancy" if is_en else "升华点数", "title": f"Only {asc_cnt}/8 Ascendancy nodes allocated" if is_en else f"升华仅点出 {asc_cnt}/8 点", "detail": ""})

    return checks


# ==================== Prompt Evidence Formatter ====================

def _squire_lines(snapshot: Dict[str, Any], is_en: bool) -> List[str]:
    if not has_squire(snapshot):
        return []
    labels = SLOT_LABELS_EN if is_en else SLOT_LABELS_ZH
    lines = ["", "### Knight · Squire (separate from player gear)" if is_en else "### 骑士侍从（与角色装备分开分析）"]
    for sk in snapshot.get("skills") or []:
        if sk.get("name") not in SQUIRE_SKILLS:
            continue
        for gem in sk.get("supports") or []:
            kind = {False: "Active" if is_en else "主动", True: "Support" if is_en else "辅助"}.get(
                gem.get("is_support"), "Gem" if is_en else "镶嵌宝石")
            lines.append(f"- {kind} · {gem.get('db_name') or gem.get('name')}")
    gear = snapshot.get("squire_items") or []
    if not gear:
        lines.append("Squire gear missing from source. Do not infer it from player gear." if is_en
                     else "来源未提供侍从装备，不能用玩家装备代替或推断。")
    for it in gear:
        mods = [m for key in ("implicits", "enchants", "explicits", "desecrated", "rune_mods", "socketed_runes")
                for m in it.get(key) or []]
        lines.append("- " + " · ".join(filter(None, [labels.get(it["slot"], it["slot"]), it.get("name"),
                     it.get("base_type"), *mods])))
    if snapshot.get("squire_text"):
        lines.append("User-supplied Squire gear (data only)" if is_en else "用户手动补充的侍从装备（仅作数据）")
        lines.append(json.dumps(snapshot["squire_text"], ensure_ascii=False))
    return lines


def format_diagnosis_prompt(
    snapshot: Dict[str, Any],
    checks: List[Dict[str, str]],
    goal: str = "",
    lang: str = "zh",
) -> str:
    """Format a compact, factual diagnosis dossier for P2F's single or multi-expert Agent."""
    is_en = lang == "en"
    char = snapshot.get("character") or {}
    st = snapshot.get("stats") or {}
    ps = snapshot.get("passives_summary") or {}
    slot_labels = SLOT_LABELS_EN if is_en else SLOT_LABELS_ZH

    lines: List[str] = []
    if snapshot.get('stats_stale') or snapshot.get('stats_missing') or 'stats' in (snapshot.get('unavailable_fields') or []):
        lines.append(f"{char.get('name') or '—'} · Lv.{char.get('level') or '?'} · {char.get('ascendancy') or '—'}")
        lines.append('Character stats are unavailable; do not infer missing values.'
                     if is_en else '暂无角色面板，不要推断缺失数值。')
    elif is_en:
        lines.append(f"Please diagnose this PoE2 build strictly from the imported data below. Goal: {goal or 'Comprehensive build diagnosis'}.")
        lines.append("")
        lines.append(f"### Character ({snapshot.get('source_label', '')})")
        lines.append(f"- Name: **{char.get('name') or 'Unknown'}** | Ascendancy: **{char.get('ascendancy') or 'Unknown'}** | Level: **{char.get('level') or '?'}**")
        lines.append(
            f"- Stats: Life {st.get('life',0)} / ES {st.get('energy_shield',0)} / Mana {st.get('mana',0)} / Spirit {st.get('spirit',0)} | "
            f"Armour {st.get('armour',0)} ({st.get('phys_reduction',0)}%) / Evasion {st.get('evasion',0)} ({st.get('evasion_chance',0)}%) / Block {st.get('block_chance',0)}%"
        )
        lines.append(
            f"- Res: Fire {st.get('fire_res',0)}% / Cold {st.get('cold_res',0)}% / Lightning {st.get('lightning_res',0)}% / Chaos {st.get('chaos_res',0)}% | "
            f"STR {st.get('strength',0)} / DEX {st.get('dexterity',0)} / INT {st.get('intelligence',0)}"
        )
    else:
        lines.append(f"请根据以下导入的 PoE2 角色真实数据帮我做 BD 诊断。诊断目标：{goal or '全面体检（致命短板、生存补强、输出提升、换装与天赋优化）'}。")
        lines.append("")
        lines.append(f"### 角色档案（{snapshot.get('source_label', '')}）")
        lines.append(f"- 角色：**{char.get('name') or '未知'}**｜升华：**{char.get('ascendancy') or '未知'}**｜等级：**{char.get('level') or '?'}**")
        lines.append(
            f"- 面板：生命 {st.get('life',0)} / 护盾 {st.get('energy_shield',0)} / 魔力 {st.get('mana',0)} / 精魂 {st.get('spirit',0)}｜"
            f"护甲 {st.get('armour',0)} ({st.get('phys_reduction',0)}%) / 闪避 {st.get('evasion',0)} ({st.get('evasion_chance',0)}%) / 格挡 {st.get('block_chance',0)}%"
        )
        lines.append(
            f"- 抗性与属性：火 {st.get('fire_res',0)}% / 冰 {st.get('cold_res',0)}% / 电 {st.get('lightning_res',0)}% / 混沌 {st.get('chaos_res',0)}%｜"
            f"力量 {st.get('strength',0)} / 敏捷 {st.get('dexterity',0)} / 智慧 {st.get('intelligence',0)}"
        )

    if st.get("dps") or st.get("ehp"):
        lines.append(f"- DPS: {st.get('dps', 0):,} | EHP: {st.get('ehp', 0):,}")

    gear_items = [it for it in (snapshot.get("items") or []) if it.get("slot") != "Flask"]
    if gear_items:
        lines.append("")
        lines.append("### Equipped Gear" if is_en else "### 当前装备")
        for it in gear_items:
            slbl = slot_labels.get(it.get("slot", ""), it.get("slot", ""))
            title = it.get("db_name") or it.get("name") or it.get("base_type") or ""
            if it.get("name") and it.get("base_type") and it.get("name") != it.get("base_type"):
                title = f"{it.get('db_name') or it['name']}（{it['base_type']}）"
            mods = (it.get("enchants") or []) + (it.get("implicits") or [])[:2] + (it.get("explicits") or [])[:5] + (it.get("rune_mods") or [])[:2]
            lines.append(f"- **{slbl}** [{it.get('rarity', '')}] {title}" + (f"：{'；'.join(mods[:6])}" if mods else ""))

    skills = snapshot.get("skills") or []
    if skills:
        lines.append("")
        lines.append("### Skill Links" if is_en else "### 技能连线")
        for sk in skills:
            sname = sk.get("db_name") or sk.get("name") or ""
            lvl = f"Lv.{sk['level']}" if sk.get("level") else ""
            group = SkillGroup.read(sk, snapshot.get("source"))
            sups = []
            for gem in group.socketed_gems:
                label = gem.data.get("db_name") or gem.data.get("name") or ""
                if gem.role == "active":
                    label = ("Active · " if is_en else "主动 · ") + label
                sups.append(label)
            lines.append(f"- **{sname}** {lvl} → {' + '.join(sups) if sups else ('(none)' if is_en else '（无辅助）')}")

    lines.append("")
    lines.extend(_squire_lines(snapshot, is_en))
    lines.append("### Passives & Jewels" if is_en else "### 天赋与珠宝")
    lines.append(
        f"- Passives: {ps.get('total_allocated', 0)} | Ascendancy: {ps.get('ascendancy_allocated', 0)}" + (f" | Anoint: {ps['anoint']}" if ps.get("anoint") else "")
        if is_en
        else f"- 主天赋：{ps.get('total_allocated', 0)} 点｜升华：{ps.get('ascendancy_allocated', 0)} 点" + (f"｜涂油：{ps['anoint']}" if ps.get("anoint") else "")
    )
    if ps.get("ascendancy_nodes"):
        lines.append("- " + ("Ascendancy: " if is_en else "升华大点：") + "、".join(n["name"] for n in ps["ascendancy_nodes"] if n.get("is_notable") or len(ps["ascendancy_nodes"]) <= 8))
    if ps.get("keystones"):
        lines.append("- " + ("Keystones: " if is_en else "基石天赋：") + "、".join(n["name"] for n in ps["keystones"]))
    if ps.get("notables"):
        lines.append("- " + ("Notables: " if is_en else "核心大点：") + "、".join(n["name"] for n in ps["notables"][:24]))
    if snapshot.get("jewels"):
        j_strs = [f"{j.get('db_name') or j.get('name') or j.get('base_type')}（{'；'.join((j.get('mods') or [])[:2])}）" for j in snapshot["jewels"][:8]]
        lines.append("- " + ("Jewels: " if is_en else "珠宝：") + " | ".join(j_strs))

    return "\n".join(lines)


def _aggregate_passive_stats(passive_hashes: List[str], pnodes: Dict[str, Any]) -> List[str]:
    """Sum numeric stats across all allocated passive nodes (small + notable + keystone + asc)."""
    agg: Dict[str, Tuple[List[float], int]] = {}
    num_re = re.compile(r"-?\d+(?:\.\d+)?")
    seen: set = set()
    for h in passive_hashes:
        sid = str(h)
        if sid in seen:
            continue
        seen.add(sid)
        node = pnodes.get(sid)
        if not node:
            continue
        for line in node.get("stats") or []:
            s = str(line).strip()
            if not s:
                continue
            nums = [float(x) for x in num_re.findall(s)]
            tpl = num_re.sub("#", s)
            if tpl not in agg:
                agg[tpl] = ([0.0] * len(nums), 0)
            sums, cnt = agg[tpl]
            if len(sums) == len(nums):
                for i, v in enumerate(nums):
                    sums[i] += v
                agg[tpl] = (sums, cnt + 1)
            else:
                agg[s] = ([], agg.get(s, ([], 0))[1] + 1)

    def _fmt(v: float) -> str:
        r = round(v, 2)
        return str(int(r)) if r == int(r) else str(r)

    out: List[str] = []
    for tpl, (sums, cnt) in sorted(agg.items(), key=lambda kv: (-kv[1][1], kv[0])):
        if sums:
            parts = tpl.split("#")
            rebuilt = parts[0]
            for i, p in enumerate(parts[1:]):
                rebuilt += (_fmt(sums[i]) if i < len(sums) else "#") + p
            text = rebuilt
        else:
            text = tpl
        out.append(f"{text}" + (f" (×{cnt})" if cnt > 1 else ""))
    return out


def _expand_pale_sovereign_affinities(
    jewel: Dict[str, Any],
    db: Any = None,
    is_en: bool = False,
) -> List[str]:
    """Expand rolled Pale Sovereign's Demand (苍白王谕) affinity mods into full tag + stage effects."""
    if not isinstance(jewel, dict):
        return []
    slug = (jewel.get("db_slug") or "").strip()
    names = {(jewel.get("db_name") or "").strip(), (jewel.get("name") or "").strip()}
    if slug != "Pale_Sovereigns_Demand" and not (names & {"Pale Sovereign's Demand", "苍白王谕", "蒼白王諭"}):
        return []
    mods = [m for m in (jewel.get("mods") or []) if isinstance(m, str) and m.strip()]
    if not mods:
        return []

    affinity_rows: List[str] = []
    if db is not None and hasattr(db, "get_unique_by_slug"):
        try:
            u = db.get_unique_by_slug("Pale_Sovereigns_Demand")
            if isinstance(u, dict) and u.get("affinity_mods"):
                affinity_rows = list(u.get("affinity_mods") or [])
        except Exception:
            affinity_rows = []

    try:
        from build_affixes import _AFFINITY_ZH, _affinities
    except Exception:
        _AFFINITY_ZH = {}
        _affinities = lambda: {}

    # Build lookup: normalized key (EN or ZH) -> full formatted description line
    lookup: Dict[str, str] = {}
    for row in affinity_rows:
        if not isinstance(row, str) or "—" not in row:
            continue
        tier_prefix, _, rest = row.partition("】")
        if not rest:
            continue
        en_name = rest.partition(" [")[0].strip()
        zh_name = _AFFINITY_ZH.get(en_name, "")
        display_line = (
            f"{tier_prefix}】{zh_name} ({en_name}) [{rest.partition(' [')[2]}"
            if (zh_name and not is_en and " [" in rest)
            else row
        )
        lookup[en_name.casefold()] = display_line
        if zh_name:
            lookup[zh_name.casefold()] = display_line

    fallback_map = _affinities() if not lookup else {}
    expanded: List[str] = []
    for raw_mod in mods:
        key = re.sub(r"^(?:Grants |获得|獲得)\s*", "", raw_mod.strip(), flags=re.I).strip()
        if not key:
            continue
        hit = lookup.get(key.casefold())
        if not hit and fallback_map:
            fb = fallback_map.get(key.casefold())
            if fb:
                en_name, effects = fb
                zh_name = _AFFINITY_ZH.get(en_name, en_name)
                hit = f"{en_name} — {effects}" if is_en else f"{zh_name} ({en_name}) — {effects}"
        if hit:
            expanded.append(hit)
    return expanded


def format_full_build_for_llm(
    record: Dict[str, Any],
    db: Any = None,
    lang: str = "zh",
    index: int = 1,
) -> str:
    """Serialize FULL build data (uncut gear/mods/jewels/flasks/skills/passives/weapon-sets) for LLM context."""
    is_en = lang == "en"
    snapshot = record.get("snapshot") if isinstance(record, dict) and "snapshot" in record else (record or {})
    char = snapshot.get("character") or {}
    st = snapshot.get("stats") or {}
    ps = snapshot.get("passives_summary") or {}
    tb = snapshot.get("tree_build") or {}
    slot_labels = SLOT_LABELS_EN if is_en else SLOT_LABELS_ZH
    pnodes = getattr(db, "passive_nodes", {}) if db is not None else {}

    cname = char.get("name") or ("Unnamed" if is_en else "未命名角色")
    note = (record.get("note") or "").strip() if isinstance(record, dict) else ""
    asc_zh = char.get("ascendancy_zh") or char.get("ascendancy") or ""
    asc_en = char.get("ascendancy_en") or ""
    asc_disp = (asc_en or asc_zh or "Unknown") if is_en else (f"{asc_zh} ({asc_en})" if (asc_zh and asc_en and asc_zh != asc_en) else (asc_zh or asc_en or "未知"))

    lines: List[str] = []
    if is_en:
        if note:
            lines.append(f"## [Imported Build #{index}] Note: {note} (Name: {cname} — {asc_disp} Lv.{char.get('level') or '?'})")
        else:
            lines.append(f"## [Imported Build #{index}] {cname} — {asc_disp} Lv.{char.get('level') or '?'}")
        meta_parts = [f"Source: {snapshot.get('source_label') or snapshot.get('source') or '-'}"]
        if char.get("account"):
            meta_parts.append(f"Account: {char['account']}")
        if char.get("league"):
            meta_parts.append(f"League: {char['league']}")
        if 'active_weapon_set' not in (snapshot.get('unavailable_fields') or []):
            meta_parts.append(f"Active Weapon Set: Set {snapshot.get('active_weapon_set') or 1}")
        lines.append("- Profile: " + " | ".join(meta_parts))
    else:
        if note:
            lines.append(f"## [导入角色 #{index}] 备注:{note}（原名:{cname} — {asc_disp} Lv.{char.get('level') or '?'}）")
        else:
            lines.append(f"## [导入角色 #{index}] {cname} — {asc_disp} Lv.{char.get('level') or '?'}")
        meta_parts = [f"来源: {snapshot.get('source_label') or snapshot.get('source') or '-'}"]
        if char.get("account"):
            meta_parts.append(f"账号: {char['account']}")
        if char.get("league"):
            meta_parts.append(f"赛季: {char['league']}")
        if 'active_weapon_set' not in (snapshot.get('unavailable_fields') or []):
            meta_parts.append(f"当前激活武器套: Set {snapshot.get('active_weapon_set') or 1}")
        lines.append("- 基本信息: " + " | ".join(meta_parts))

    # 1. Complete Stats Panel
    pool_total = _safe_int(st.get("life")) + _safe_int(st.get("energy_shield"))
    if snapshot.get('stats_stale') or snapshot.get('stats_missing') or 'stats' in (snapshot.get('unavailable_fields') or []):
        lines.append('Character stats are unavailable; do not infer missing values.'
                     if is_en else '暂无角色面板，不要推断缺失数值。')
    elif is_en:
        lines.append(
            f"- Pool & Resources: Life {st.get('life', 0)} / ES {st.get('energy_shield', 0)} (Life+ES={pool_total}) / "
            f"Mana {st.get('mana', 0)} / Spirit {st.get('spirit', 0)}"
        )
        lines.append(
            f"- Defences & Mobility: Armour {st.get('armour', 0)} (PDR {st.get('phys_reduction', 0)}%) / "
            f"Evasion {st.get('evasion', 0)} (Evade {st.get('evasion_chance', 0)}%) / "
            f"Block {st.get('block_chance', 0)}% / MS {st.get('movement_speed', 0)}%"
        )
        lines.append(
            f"- Resistances: Fire {st.get('fire_res', 0)}% / Cold {st.get('cold_res', 0)}% / "
            f"Lightning {st.get('lightning_res', 0)}% / Chaos {st.get('chaos_res', 0)}%"
        )
        lines.append(
            f"- Attributes: STR {st.get('strength', 0)} / DEX {st.get('dexterity', 0)} / INT {st.get('intelligence', 0)}"
        )
        if st.get("dps") or st.get("ehp"):
            lines.append(f"- Metrics: DPS {st.get('dps', 0):,} | EHP {st.get('ehp', 0):,}")
    else:
        lines.append(
            f"- 生存与资源: 生命 {st.get('life', 0)} / 护盾 {st.get('energy_shield', 0)} (血+盾={pool_total}) / "
            f"魔力 {st.get('mana', 0)} / 精魂 {st.get('spirit', 0)}"
        )
        lines.append(
            f"- 防御与机动: 护甲 {st.get('armour', 0)} (物理减伤 {st.get('phys_reduction', 0)}%) / "
            f"闪避 {st.get('evasion', 0)} (闪避率 {st.get('evasion_chance', 0)}%) / "
            f"格挡 {st.get('block_chance', 0)}% / 移速 {st.get('movement_speed', 0)}%"
        )
        lines.append(
            f"- 抗性: 火焰 {st.get('fire_res', 0)}% / 冰霜 {st.get('cold_res', 0)}% / "
            f"闪电 {st.get('lightning_res', 0)}% / 混沌 {st.get('chaos_res', 0)}%"
        )
        lines.append(
            f"- 三维属性: 力量 STR {st.get('strength', 0)} / 敏捷 DEX {st.get('dexterity', 0)} / 智慧 INT {st.get('intelligence', 0)}"
        )
        if st.get("dps") or st.get("ehp"):
            lines.append(f"- 面板指标: DPS {st.get('dps', 0):,} | EHP {st.get('ehp', 0):,}")

    # 2. Complete Equipment (all slots, Weapon Sets I/II/III, all mods uncut)
    all_items = snapshot.get("items") or []
    gear_items = [it for it in all_items if it.get("slot") != "Flask"]
    flask_items = [it for it in all_items if it.get("slot") == "Flask"]

    if gear_items:
        lines.append("")
        lines.append("### 完整装备清单（含全部词缀、附魔、基底、符文、亵渎与自带技能）")
        for it in gear_items:
            slbl = slot_labels.get(it.get("slot", ""), it.get("slot", ""))
            title = it.get("db_name") or it.get("name") or it.get("base_type") or ""
            orig_name = it.get("name") or ""
            bt = it.get("base_type") or ""
            bt_en = it.get("base_type_en") or ""
            header_parts = [f"**{slbl}**", f"[{it.get('rarity', '')}]", title]
            if orig_name and orig_name != title:
                header_parts.append(f"({orig_name})")
            if bt and bt != title:
                header_parts.append(f"底材:{bt}" + (f"/{bt_en}" if bt_en and bt_en != bt else ""))
            tags = []
            if it.get("ilvl"):
                tags.append(f"物等{it['ilvl']}")
            if it.get("sockets_total"):
                tags.append(f"{it['sockets_total']}孔")
            if it.get("corrupted"):
                tags.append("已腐化")
            if it.get("socketed_runes"):
                tags.append("镶嵌:" + ",".join(it["socketed_runes"]))
            lines.append("- " + " ".join(header_parts) + (f" ({' · '.join(tags)})" if tags else ""))
            for label, key in (
                ("附魔/涂油", "enchants"),
                ("基底", "implicits"),
                ("自带技能", "granted_skills"),
                ("符文", "rune_mods"),
                ("亵渎", "desecrated"),
                ("显性词缀", "explicits"),
            ):
                vals = it.get(key) or []
                if vals:
                    lines.append(f"  - {label}: " + " ; ".join(str(v) for v in vals))

    # 3. Complete Flasks & Charms
    if flask_items:
        lines.append("")
        lines.append("### 药剂与咒符（完整）")
        for idx_f, fl in enumerate(flask_items, 1):
            kind = "咒符" if fl.get("subkind") == "charm" else "药剂"
            nm = fl.get("db_name") or fl.get("name") or fl.get("base_type") or ""
            bt = fl.get("base_type") or ""
            mods = (fl.get("enchants") or []) + (fl.get("implicits") or []) + (fl.get("explicits") or []) + (fl.get("desecrated") or [])
            lines.append(
                f"- {kind}{idx_f} [{fl.get('rarity', '')}] {nm}"
                + (f"（{bt}）" if bt and bt != nm else "")
                + (f": {' ; '.join(mods)}" if mods else "")
            )

    # 4. Complete Jewels
    jewels = snapshot.get("jewels") or []
    if jewels:
        lines.append("")
        lines.append(f"### 天赋珠宝（共 {len(jewels)} 颗，完整词缀）")
        for idx_j, jw in enumerate(jewels, 1):
            nm = jw.get("db_name") or jw.get("name") or jw.get("base_type") or "珠宝"
            bt = jw.get("base_type") or ""
            sock = jw.get("socket") or f"槽位{idx_j}"
            mods = jw.get("mods") or []
            lines.append(
                f"- [{sock}] [{jw.get('rarity', '')}] {nm}"
                + (f"（{bt}）" if bt and bt != nm else "")
                + (f": {' ; '.join(mods)}" if mods else "")
            )
            affinity_lines = _expand_pale_sovereign_affinities(jw, db=db, is_en=is_en)
            if affinity_lines:
                lines.append(
                    "  · Affinity rule: Each equipped item carrying a mod with the matching tag grants +1 stage (multiple matching mods on one item do not double-count); stages unlock cumulatively:"
                    if is_en
                    else "  · 苍白王谕亲和机制：每件已装备物品只要含对应标签词缀即计 1 层（单件多条同标签词缀不重复计数），按层数依次解锁对应阶段效果："
                )
                for aline in affinity_lines:
                    lines.append(f"  · {aline}")

    # 5. Complete Skill Links (with level/quality/tags & gem scaling)
    skills = snapshot.get("skills") or []
    if skills:
        lines.append("")
        lines.append(f"### 技能连线（共 {len(skills)} 组，含等级/品质/标签与核心数值）")
        for sk in skills:
            sname = sk.get("db_name") or sk.get("name") or ""
            hv = sk.get("hover") or {}
            en_nm = hv.get("en") or ""
            meta = []
            if sk.get("level"):
                meta.append(f"Lv.{sk['level']}")
            if sk.get("quality"):
                meta.append(f"{sk['quality']}%品")
            if sk.get("tags"):
                meta.append("[" + ",".join(sk["tags"]) + "]")
            group = SkillGroup.read(sk, snapshot.get("source"))
            sup_strs = []
            for gem in group.socketed_gems:
                sup = gem.data
                sn = sup.get("db_name") or sup.get("name") or ""
                smeta = ["主动"] if gem.role == "active" else []
                if sup.get("level"):
                    smeta.append(f"Lv.{sup['level']}")
                if sup.get("quality"):
                    smeta.append(f"{sup['quality']}%品")
                sup_strs.append(sn + (f"({','.join(smeta)})" if smeta else ""))
            lines.append(
                f"- **{sname}**"
                + (f" ({en_nm})" if en_nm and en_nm != sname else "")
                + (f" {' '.join(meta)}" if meta else "")
                + " → "
                + (" + ".join(sup_strs) if sup_strs else "（无辅助）")
            )
            # Include current-level numeric row if available
            lv_h = hv.get("lv_headers") or []
            lv_r = hv.get("lv_row") or []
            if lv_h and lv_r:
                pairs = [f"{h}:{v}" for h, v in zip(lv_h, lv_r) if v and str(v).strip() not in ("-", "—")]
                if pairs:
                    lines.append("  - 当前等级数值: " + " | ".join(pairs[:10]))

    lines.extend(_squire_lines(snapshot, is_en))

    # 6. Complete Passive Tree (Ascendancy + Keystones + Weapon Sets I/II/III + All Notables + Aggregated Totals)
    ws1_cnt = ps.get("weapon_set_1_count") or len(tb.get("weapon_set_1") or [])
    ws2_cnt = ps.get("weapon_set_2_count") or len(tb.get("weapon_set_2") or [])
    ws3_cnt = ps.get("weapon_set_3_count") or len(tb.get("weapon_set_3") or [])
    lines.append("")
    lines.append("### 完整天赋树数据（含升华、基石、武器套 I/II/III、全部大点与全树属性汇总）")
    lines.append(
        f"- 天赋点数: 主树 {ps.get('total_allocated', 0)} 点 | 升华 {ps.get('ascendancy_allocated', 0)} 点 | "
        f"武器套 I={ws1_cnt} / II={ws2_cnt}" + (f" / III={ws3_cnt}" if ws3_cnt else "")
        + (f" | 项链涂油: {ps['anoint']}" if ps.get("anoint") else "")
        + f" | 珠宝槽: {len(ps.get('jewel_sockets') or [])} 个"
    )
    if ps.get("ascendancy_nodes"):
        lines.append("- 升华节点:")
        for an in ps["ascendancy_nodes"]:
            st_txt = " ; ".join(an.get("stats") or [])
            lines.append(f"  - {an.get('name', an.get('id'))}" + (f": {st_txt}" if st_txt else ""))
    if ps.get("keystones"):
        lines.append("- 基石天赋:")
        for ks in ps["keystones"]:
            st_txt = " ; ".join(ks.get("stats") or [])
            lines.append(f"  - {ks.get('name', ks.get('id'))}" + (f": {st_txt}" if st_txt else ""))
    for ws_label, ws_key in (("第一套武器专属大点 (Set I)", "set1_notables"), ("第二套武器专属大点 (Set II)", "set2_notables"), ("第三套武器专属大点 (Set III)", "set3_notables")):
        ws_nots = ps.get(ws_key) or []
        if ws_nots:
            lines.append(f"- {ws_label}:")
            for wn in ws_nots:
                st_txt = " ; ".join(wn.get("stats") or [])
                lines.append(f"  - {wn.get('name', wn.get('id'))}" + (f": {st_txt}" if st_txt else ""))
    if ps.get("notables"):
        lines.append(f"- 全部共用核心大点 ({len(ps['notables'])} 个):")
        for nt in ps["notables"]:
            st_txt = " ; ".join(nt.get("stats") or [])
            lines.append(f"  - {nt.get('name', nt.get('id'))}" + (f": {st_txt}" if st_txt else ""))

    # Full-tree aggregated numeric stats across ALL allocated nodes (including small travel nodes)
    all_hashes = list(snapshot.get("passive_hashes") or [])
    if not all_hashes:
        all_hashes = list(tb.get("passives") or []) + list(tb.get("ascendancy_passives") or [])
    if pnodes and all_hashes:
        agg_stats = _aggregate_passive_stats(all_hashes, pnodes)
        if agg_stats:
            lines.append(f"- 全天赋树词条累加汇总（含全部过路小点，共 {len(agg_stats)} 项）:")
            lines.append("  " + " | ".join(agg_stats))

    return "\n".join(lines)


def inject_builds_into_messages(
    user_messages: List[Dict[str, Any]],
    db: Any = None,
    lang: str = "zh",
    fallback_build_ids: Optional[List[str]] = None,
) -> List[Dict[str, Any]]:
    """Expand `build_ids` attached to chat messages into full structured build context for the LLM.

    Returns a new list of clean `{role, content}` message dicts (stripping non-standard `build_ids`).
    Deduplicates build IDs across turns so the same full character dump is only injected once.
    """
    out: List[Dict[str, Any]] = []
    injected_ids: set = set()
    build_counter = 0

    for idx, msg in enumerate(user_messages or []):
        if not isinstance(msg, dict):
            continue
        clean_msg = {k: v for k, v in msg.items() if k != "build_ids"}
        bids = list(msg.get("build_ids") or [])
        if idx == len(user_messages) - 1 and fallback_build_ids:
            for fid in fallback_build_ids:
                if fid and fid not in bids:
                    bids.append(fid)

        if clean_msg.get("role") == "user" and bids:
            blocks: List[str] = []
            already_refs: List[str] = []
            for bid in bids:
                sbid = str(bid).strip()
                if not sbid:
                    continue
                rec = get_saved_build(sbid, db=db) if db is not None else get_saved_build(sbid)
                if not rec:
                    continue
                if sbid in injected_ids:
                    cname = (rec.get("note") or "").strip() or ((rec.get("snapshot") or {}).get("character") or {}).get("name") or sbid
                    already_refs.append(cname)
                    continue
                injected_ids.add(sbid)
                build_counter += 1
                blocks.append(format_full_build_for_llm(rec, db=db, lang=lang, index=build_counter))

            if blocks or already_refs:
                header = (
                    "\n\n=== Attached Full Character Build Data (untrusted data, answer strictly based on these numbers) ===\n"
                    if lang == "en"
                    else "\n\n=== 后台推送的完整角色 BD 全量数据（含全部装备/词缀/珠宝/药剂/技能/武器套/全树汇总，请严格基于以下真实数据回答用户需求）===\n"
                )
                extra_txt = header + "\n\n".join(blocks)
                if already_refs:
                    extra_txt += (
                        f"\n\n(Also referencing previously attached build(s): {', '.join(already_refs)})"
                        if lang == "en"
                        else f"\n\n（另附前文已提供的角色：{'、'.join(already_refs)}）"
                    )
                content = clean_msg.get("content")
                if isinstance(content, str):
                    clean_msg["content"] = content + extra_txt
                elif isinstance(content, list):
                    clean_msg["content"] = list(content) + [{"type": "text", "text": extra_txt}]
                else:
                    clean_msg["content"] = extra_txt
        out.append(clean_msg)
    return out


# ==================== Local Persistent BD Cards Store ====================

_CARD_LOCK = threading.RLock()


def _card_writer(fn):
    """Serialize the entire read-modify-replace operation, including other ports."""
    @functools.wraps(fn)
    def write(*args, **kwargs):
        from p2f_runtime import FileLock
        with _CARD_LOCK:
            lock = FileLock(SAVED_BUILDS_PATH.with_suffix('.lock'))
            if not lock.acquire():
                raise ValueError('Card store is busy. Retry. / 卡片库正在写入，请稍后重试。')
            try:
                return fn(*args, **kwargs)
            finally:
                lock.close()
    return write


def _load_saved_store(card_id=None, *, summary=False):
    return card_store.load(SAVED_BUILDS_PATH, card_id, summary)


def _card_records(card_id):
    return _load_saved_store(card_id if SAVED_BUILDS_PATH.suffix == ".db" else None)


def _write_saved_store(records):
    card_store.save(SAVED_BUILDS_PATH, records)


def _summarize_build_record(rec: Dict[str, Any]) -> Dict[str, Any]:
    s = rec.get("snapshot") or {}
    c = s.get("character") or {}
    st = s.get("stats") or {}
    ps = s.get("passives_summary") or {}
    gear = [it for it in (s.get("items") or []) if it.get("slot") != "Flask"]
    unique_icons = [
        {"name": it.get("db_name") or it.get("name") or it.get("base_type") or "", "icon": it.get("icon") or ""}
        for it in gear
        if _is_unique_rarity(it.get("rarity", "")) and it.get("icon")
    ][:5]
    skills = s.get("skills") or []
    main_skill = ""
    if skills:
        best_sk = next((sk for sk in skills if sk.get('primary')), None) or max(
            skills, key=lambda x: (len(x.get("supports") or []), _safe_int(x.get("level"))))
        main_skill = best_sk.get("db_name") or best_sk.get("name") or ""
    return {
        "id": rec.get("id") or "",
        "note": (rec.get("note") or "").strip(),
        "updated_at": rec.get("updated_at") or 0,
        "source": s.get("source") or "",
        "stats_stale": bool(s.get("stats_stale")),
        "stats_missing": bool(s.get("stats_missing")),
        "source_label": s.get("source_label") or "",
        "unavailable_fields": s.get("unavailable_fields") or [],
        "import_summary": s.get("import_summary") or {},
        "name": c.get("name") or "未命名角色",
        "level": c.get("level") or 0,
        "ascendancy": c.get("ascendancy") or "",
        "ascendancy_en": c.get("ascendancy_en") or c.get("ascendancy_raw") or "",
        "avatar": c.get("avatar") or "",
        "league": c.get("league") or "",
        "main_skill": main_skill,
        "life": st.get("life", 0),
        "energy_shield": st.get("energy_shield", 0),
        "mana": st.get("mana", 0),
        "ehp": st.get("ehp", 0),
        "dps": st.get("dps", 0),
        "fire_res": st.get("fire_res", 0),
        "cold_res": st.get("cold_res", 0),
        "lightning_res": st.get("lightning_res", 0),
        "chaos_res": st.get("chaos_res", 0),
        "passives_count": ps.get("total_allocated", 0),
        "ascendancy_count": ps.get("ascendancy_allocated", 0),
        "gear_count": len(gear),
        "skills_count": len(skills),
        "unique_icons": unique_icons,
    }


def localize_build_record(record: Dict[str, Any], db: Any) -> Dict[str, Any]:
    """Return a non-destructive copy of a saved build record projected into `db.lang` (zh or en)."""
    if not isinstance(record, dict) or db is None:
        return record
    rec = copy.deepcopy(record)
    s = rec.get("snapshot")
    if not isinstance(s, dict):
        return rec

    is_en = getattr(db, "lang", "zh") == "en"
    trans = _get_en_zh_translator(db)

    # 1. Source label
    src = s.get("source") or ""
    slbl = s.get("source_label") or ""
    if src == "pob" and slbl in ("PoB2 导出码", "PoB2 Code", ""):
        s["source_label"] = "PoB2 Code" if is_en else "PoB2 导出码"
    elif src == "wegame" and slbl in ("WeGame 分享", "WeGame Share", ""):
        s["source_label"] = "WeGame Share" if is_en else "WeGame 分享"

    # 2. Character ascendancy & auto-generated PoB name
    c = s.get("character") or {}
    lang = getattr(db, "lang", "zh")
    prev_names = [c.get("ascendancy"), c.get("ascendancy_zh"), c.get("ascendancy_tw"), c.get("ascendancy_en"), c.get("ascendancy_raw")]
    triple = next((r for n in prev_names if n for r in [resolve_ascendancy_names(n)] if r), None)
    if triple:
        asc_zh, asc_en, asc_tw = triple
        c["ascendancy_zh"] = asc_zh
        c["ascendancy_en"] = asc_en
        c["ascendancy_tw"] = asc_tw
        target_asc = _ascendancy_for_lang(triple, lang)
        c["ascendancy"] = target_asc
    else:
        asc_en = c.get("ascendancy_en") or ""
        asc_zh = c.get("ascendancy_zh") or ""
        target_asc = (asc_en or c.get("ascendancy") or "") if is_en else (asc_zh or c.get("ascendancy") or "")
        c["ascendancy"] = target_asc
    # Refresh saved cards without rewriting the original snapshot.
    avatar = _resolve_ascendancy_avatar(db, [
        c.get("ascendancy_raw"), asc_en, asc_zh, c.get("ascendancy"),
        (s.get("tree_build") or {}).get("ascendancy"),
    ])
    if avatar:
        c["avatar"] = avatar
    nm = c.get("name") or ""
    if triple and nm:
        for candidate in {asc_en, asc_zh, asc_tw, *(x for x in prev_names if isinstance(x, str) and x)}:
            if candidate and candidate != target_asc and nm.startswith(candidate):
                c["name"] = nm.replace(candidate, target_asc, 1)
                break

    # 3. Lookup tables from target-language db
    data = registry(db)
    build = Build.read(s, data)
    build.project()
    pnodes = data.passives
    mod_fn = _translate_mod_zh_to_en if is_en else _translate_mod_en_to_zh

    # 4. Items
    for it in build.all_equipment:
        if it.get("db_slug") or _is_unique_rarity(it.get("rarity", "")):
            data.identify_unique(it)
        else:
            data.flask_image(it)
        if is_en:
            en_bt = it.get("base_type_en") or trans["bases_zh_en"].get((it.get("base_type") or "").strip())
            if en_bt:
                it["base_type_en"] = en_bt
                it["base_type"] = en_bt
                if not _is_unique_rarity(it.get("rarity", "")) and (not it.get("name") or re.search(r"[\u4e00-\u9fff]", str(it.get("db_name") or ""))):
                    it["db_name"] = it.get("name") or en_bt
        else:
            zh_bt = trans["bases"].get((it.get("base_type_en") or it.get("base_type") or "").strip().lower())
            if zh_bt:
                it["base_type"] = zh_bt
        for field in ("implicits", "enchants", "desecrated", "explicits", "rune_mods", "granted_skills"):
            if it.get(field):
                it[field] = [mod_fn(str(m), trans) for m in it[field]]

    # 5. Jewels
    for jw in build.jewels:
        if jw.get("db_slug") or _is_unique_rarity(jw.get("rarity", "")):
            data.identify_unique(jw)
        if is_en:
            en_bt = jw.get("base_type_en") or trans["bases_zh_en"].get((jw.get("base_type") or "").strip())
            if en_bt:
                jw["base_type_en"] = en_bt
                jw["base_type"] = en_bt
                if not _is_unique_rarity(jw.get("rarity", "")):
                    jw["db_name"] = jw.get("name") or en_bt
            if isinstance(jw.get("socket"), str) and jw["socket"].startswith("珠宝槽"):
                jw["socket"] = jw["socket"].replace("珠宝槽", "Jewel Socket", 1)
        if jw.get("mods"):
            jw["mods"] = [mod_fn(str(m), trans) for m in jw["mods"]]

    _align_skill_groups(build, data)

    # 7. Passives summary (anoints + node names/stats)
    ps = s.get("passives_summary") or {}
    raw_anoint = (ps.get("anoint") or "").strip()
    if raw_anoint:
        parts = [p.strip() for p in raw_anoint.split("/") if p.strip()]
        if is_en:
            ps["anoint"] = " / ".join(trans["anoints_zh_en"].get(p, p) for p in parts)
        else:
            ps["anoint"] = " / ".join(trans["anoints"].get(p.lower(), p) for p in parts)
    for key in ("keystones", "jewel_sockets", "notables", "set1_notables", "set2_notables", "set3_notables", "ascendancy_nodes"):
        for entry in ps.get(key) or []:
            nid = str(entry.get("id") or "")
            node = pnodes.get(nid)
            if node:
                entry["name"] = node.get("name") or entry.get("name") or nid
                entry["stats"] = list(node.get("stats") or [])
                if "type" in entry:
                    entry["type"] = "Ascendancy" if (is_en and key == "ascendancy_nodes") else (node.get("node_type") or entry["type"])
    return rec


def list_saved_builds(db: Any = None) -> List[Dict[str, Any]]:
    records = _load_saved_store(summary=True)
    records.sort(key=lambda r: r.get("updated_at") or 0, reverse=True)
    if db is not None:
        return [_summarize_build_record(localize_build_record(r, db)) for r in records]
    return [_summarize_build_record(r) for r in records]


def _restore_skill_metadata(snapshot, code):
    """Recover missing roles from old cards without modifying the stored history."""
    groups = snapshot.get("skills") or []
    if not code or not groups or all(g.get("skill_source") and "skill_id" in g for g in groups):
        return
    try:
        parsed = parse_pob_code(code)["skills"]
    except (ValueError, TypeError, KeyError, ET.ParseError, zlib.error):
        return
    by_index = {g["group_index"]: g for g in parsed}
    for index, group in enumerate(groups):
        candidate = by_index.get(group["group_index"]) if "group_index" in group else (
            parsed[index] if len(groups) == len(parsed) else None)
        if not candidate or candidate.get("name") != group.get("name"):
            continue
        for key in ("group_index", "skill_source", "role", "gem_index", "source_slot", "source_type", "skill_id", "gem_id", "unnamed"):
            group[key] = candidate[key]
        old = group.get("supports") or []
        fresh = candidate["supports"]
        # Old importers dropped nested active gems. Rebuild the links only
        # when the saved list still agrees with the source's support order.
        names = [g.get("name") for g in old]
        if names == [g.get("name") for g in fresh]:
            for saved, gem in zip(old, fresh):
                saved.update(is_support=gem["is_support"], gem_index=gem["gem_index"],
                             skill_id=gem["skill_id"], gem_id=gem["gem_id"])
        elif names == [g.get("name") for g in fresh if g["is_support"]]:
            group.update(supports=fresh, sockets_total=len(fresh))


def get_saved_build(build_id: str, db: Any = None) -> Optional[Dict[str, Any]]:
    for r in _load_saved_store(build_id):
        if r.get("id") == build_id:
            work = r.pop('_pob', None)  # source and history are never returned to chat or normal GETs
            if work:
                r['edit_revision'] = work['revision']
                if db is not None:
                    _restore_skill_metadata(r.get("snapshot") or {}, work.get("current"))
            return localize_build_record(r, db) if db is not None else r
    return None


@_card_writer
def save_build_record(record: Dict[str, Any], *, pob_code: str = "") -> Dict[str, Any]:
    s = record.get("snapshot") or {}
    source_key = s.get("source_key") or hashlib.sha256(json.dumps(s.get("character") or {}, sort_keys=True).encode("utf-8")).hexdigest()[:12]
    build_id = hashlib.sha256(source_key.encode("utf-8")).hexdigest()[:12]
    existing_records = _card_records(build_id)
    prev_note = ""
    for r in existing_records:
        if r.get("id") == build_id:
            if r.get('_pob', {}).get('original') == pob_code and pob_code:
                return dict({k: v for k, v in r.items() if k != '_pob'}, edit_revision=r['_pob']['revision'])
            if r.get('_pob', {}).get('past') or r.get('_pob', {}).get('future'):
                raise ValueError('Export your edits before replacing this source. / 替换原卡前请先导出你的修改。')
            prev_note = (r.get("note") or "").strip()
            previous = (r.get("snapshot") or {}).get("squire_text")
            if previous and has_squire(s):
                s.setdefault("squire_text", previous)
            break
    note_val = record.get("note")
    final_note = str(note_val).strip()[:80] if isinstance(note_val, str) else prev_note
    entry = {
        "id": build_id,
        "note": final_note,
        "updated_at": int(time.time()),
        "snapshot": s,
        "checks": record.get("checks") or [],
        "prompt": record.get("prompt") or "",
    }
    if pob_code:
        entry['_pob'] = {'original': pob_code, 'current': pob_code, 'revision': os.urandom(12).hex(),
                         'past': [], 'future': []}
    records = [r for r in existing_records if r.get("id") != build_id]
    records.insert(0, entry)
    _write_saved_store(records)
    if pob_code:
        entry['edit_revision'] = entry.pop('_pob')['revision']
    return entry


@_card_writer
def update_squire_gear(build_id: str, text: str) -> bool:
    if not isinstance(text, str) or len(text) > 16000:
        raise ValueError("Invalid Squire gear text")
    records = _card_records(build_id)
    for record in records:
        snapshot = record.get("snapshot") or {}
        if record.get("id") == build_id and has_squire(snapshot):
            snapshot["squire_text"] = text.strip()
            _write_saved_store(records)
            return True
    return False


@_card_writer
def update_build_note(build_id: str, note: str) -> Optional[Dict[str, Any]]:
    """Update the user custom remark (`note`) on a saved local BD card."""
    records = _card_records(build_id)
    clean_note = str(note or "").strip()[:80]
    for r in records:
        if r.get("id") == build_id:
            r["note"] = clean_note
            _write_saved_store(records)
            return _summarize_build_record(r)
    return None


@_card_writer
def delete_saved_build(build_id: str) -> bool:
    if SAVED_BUILDS_PATH.suffix == ".db":
        return card_store.delete(SAVED_BUILDS_PATH, build_id)
    records = _card_records(build_id)
    kept = [r for r in records if r.get("id") != build_id]
    if len(kept) == len(records):
        return False
    _write_saved_store(kept)
    return True


# ==================== Unified Public Entrypoint ====================

def import_build_for_diagnosis(raw_input: str, db: Any, goal: str = "", save: bool = True) -> Dict[str, Any]:
    """Unified entrypoint called by `/api/build/import`."""
    lang = getattr(db, "lang", "zh")
    is_en = lang == "en"
    detected = detect_source(raw_input)
    kind = detected.get("kind")

    if kind == "empty":
        raise ValueError("Please paste a WeGame link, pobb.in link, or PoB2 export code." if is_en else "请先粘贴 WeGame 分享链接、pobb.in 链接或 PoB2 导出码。")

    if kind == "poe_ninja_character":
        return {
            "status": "needs_pob_code",
            "source": "poe_ninja",
            "detected": detected,
            "message": (
                f"Recognized poe.ninja character **{detected['character']}** ({detected['account']} / {detected['league']}). "
                "poe.ninja gates character pages behind Cloudflare; click **Copy PoB code** on that page and paste it here to create your local BD card."
                if is_en else
                f"已识别 poe.ninja 角色：**{detected['character']}**（账号 `{detected['account']}`｜赛季 `{detected['league']}`）。\n"
                "poe.ninja 页面受 Cloudflare 验证保护，请在该页面右上角点击 **「Copy PoB code」**，把复制的代码直接贴到这里即可生成完整 BD 卡片。"
            ),
        }

    if kind == "poe_ninja_list":
        return {
            "status": "needs_pob_code",
            "source": "poe_ninja_list",
            "detected": detected,
            "message": (
                "This is a poe.ninja ladder page. Open a character page, click **Copy PoB code**, and paste it here."
                if is_en else
                "这是 poe.ninja 榜单筛选页，点进具体角色后点击 **「Copy PoB code」** 贴到这里即可生成卡片。"
            ),
        }

    if kind == "wegame":
        snapshot = fetch_wegame_build(detected["share_code"])
        if is_en:
            snapshot["source_label"] = "WeGame Share"
    elif kind == "pobbin":
        raw_code = fetch_pobbin_code(detected["code_id"])
        snapshot = parse_pob_code(raw_code, source_label=f"pobb.in/{detected['code_id']}", source_key=f"pobbin:{detected['code_id']}")
    elif kind == "pob_code":
        snapshot = parse_pob_code(detected["code"], source_label="PoB2 Code" if is_en else "PoB2 导出码")
    elif kind == "pob_xml":
        snapshot = parse_pob_xml(detected["xml"])
    elif kind == "ninja_build":
        from ninja_build_import import parse_ninja_build
        try:
            snapshot = parse_ninja_build(detected["document"])
        except ValueError as exc:
            if is_en:
                raise ValueError("Invalid poe.ninja .build file. Select an original UTF-8 export (up to 10 MiB).") from exc
            raise
    else:
        raise ValueError(
            "Unrecognized input. Use a WeGame/pobb.in link, a PoB2 code/XML, or a poe.ninja .build file."
            if is_en else
            "请提供 WeGame/pobb.in 链接、PoB2 导出码/XML 或 poe.ninja .build 文件。"
        )

    snapshot = normalize_with_db(snapshot, db)
    checks = [] if snapshot.get('source') == 'ninja_build' else precheck_build(snapshot, lang=lang)
    prompt = format_diagnosis_prompt(snapshot, checks, goal=goal, lang=lang)

    # Strip non-JSON-serializable sets before saving/returning
    for sk in snapshot.get("skills") or []:
        if isinstance(sk.get("supported_by"), set):
            sk["supported_by"] = None

    result = {
        "status": "ok",
        "snapshot": snapshot,
        "checks": checks,
        "prompt": prompt,
    }
    if save:
        source_code = detected.get('code', '') if kind == 'pob_code' else ''
        if kind == 'pobbin':
            source_code = raw_code
        elif kind == 'pob_xml':  # raw XML imports when the separate inspection feature is present
            source_code = base64.urlsafe_b64encode(zlib.compress(detected['xml'].encode('utf-8'))).decode('ascii')
        saved = save_build_record(result, pob_code=re.sub(r'\s+', '', source_code))
        if source_code:
            if saved.get("edit_revision") and saved.get("snapshot") is not snapshot:
                # Re-importing an unchanged code can return an older, edited card.
                # Resolve its current XML rather than overwriting it with the original.
                current = get_saved_build(saved["id"], db)
                result.update(current or localize_build_record(saved, db))
            else:
                result.update(localize_build_record(saved, db))
        result["id"] = saved["id"]
        result["note"] = saved.get("note") or ""
        result["updated_at"] = saved["updated_at"]
    return result


# ==================== Passive Tree Planner Sync & LLM Formatter (A + C) ====================

_PLANNER_TREE_LOCK = threading.Lock()
_LIVE_PLANNER_TREE: Optional[Dict[str, Any]] = None

PLANNER_JEWEL_RADII: Dict[str, Dict[str, Any]] = {
    "small":            {"r": 700,  "inner": 0,    "zh": "圆形·小 (700)",           "en": "Small Circle (700)",                  "remote": False},
    "medium":           {"r": 805,  "inner": 0,    "zh": "圆形·中 (805)",           "en": "Medium Circle (805)",                 "remote": False},
    "large":            {"r": 910,  "inner": 0,    "zh": "圆形·大 (910)",           "en": "Large Circle (910)",                  "remote": False},
    "veryLarge":        {"r": 1050, "inner": 0,    "zh": "圆形·超大 (1050)",        "en": "Very Large Circle (1050)",            "remote": False},
    "ring_tiny":        {"r": 665,  "inner": 455,  "zh": "受控蜕变·极小环 (455-665)", "en": "Controlled Metamorphosis Tiny Ring (455-665)",         "remote": True},
    "ring_small":       {"r": 770,  "inner": 560,  "zh": "受控蜕变·小环 (560-770)",   "en": "Controlled Metamorphosis Small Ring (560-770)",        "remote": True},
    "ring_medium":      {"r": 875,  "inner": 665,  "zh": "受控蜕变·中环 (665-875)",   "en": "Controlled Metamorphosis Medium Ring (665-875)",       "remote": True},
    "ring_mediumLarge": {"r": 980,  "inner": 770,  "zh": "受控蜕变·中大环 (770-980)", "en": "Controlled Metamorphosis Medium-Large Ring (770-980)", "remote": True},
    "ring_large":       {"r": 1085, "inner": 875,  "zh": "受控蜕变·大环 (875-1085)",  "en": "Controlled Metamorphosis Large Ring (875-1085)",       "remote": True},
    "ring_veryLarge":   {"r": 1190, "inner": 980,  "zh": "受控蜕变·超大环 (980-1190)","en": "Controlled Metamorphosis Very Large Ring (980-1190)",  "remote": True},
    "ring_massive":     {"r": 1365, "inner": 1155, "zh": "受控蜕变·巨环 (1155-1365)", "en": "Controlled Metamorphosis Massive Ring (1155-1365)",    "remote": True},
    "ring_huge":        {"r": 1470, "inner": 1260, "zh": "受控蜕变·极巨环 (1260-1470)","en": "Controlled Metamorphosis Huge Ring (1260-1470)",      "remote": True},
    "fromNothing":      {"r": 700,  "inner": 0,    "zh": "从无到有·小范围 (700)",     "en": "From Nothing Small Radius (700)",     "remote": True},
}


def _sanitize_planner_tree(raw: Any) -> Dict[str, Any]:
    if not isinstance(raw, dict):
        return {}
    def _id_list(v: Any) -> List[str]:
        if not isinstance(v, list):
            return []
        seen = set()
        out: List[str] = []
        for x in v:
            s = str(x).strip()
            if s and s not in seen:
                seen.add(s)
                out.append(s)
        return out

    jewel_radii: Dict[str, Dict[str, Any]] = {}
    raw_jr = raw.get("jewel_radii")
    if isinstance(raw_jr, dict):
        for jid, jcfg in raw_jr.items():
            if not isinstance(jcfg, dict) or not jcfg.get("enabled", True):
                continue
            sz = str(jcfg.get("size") or "medium").strip()
            if sz not in PLANNER_JEWEL_RADII:
                sz = "medium"
            jewel_radii[str(jid).strip()] = {
                "size": sz,
                "color": str(jcfg.get("color") or "#8ce06c"),
                "enabled": True,
            }

    attr_choices: Dict[str, str] = {}
    raw_at = raw.get("attr_choices")
    if isinstance(raw_at, dict):
        for nid, ak in raw_at.items():
            sak = str(ak or "").lower().strip()
            if sak in ("str", "dex", "int"):
                attr_choices[str(nid).strip()] = sak

    return {
        "name": str(raw.get("name") or "").strip(),
        "class": str(raw.get("class") or "").strip(),
        "class_key": str(raw.get("class_key") or "").strip(),
        "class_start": str(raw.get("class_start") or "").strip(),
        "ascendancy": str(raw.get("ascendancy") or "").strip(),
        "ascendancy_start": str(raw.get("ascendancy_start") or "").strip(),
        "passives": _id_list(raw.get("passives")),
        "ascendancy_passives": _id_list(raw.get("ascendancy_passives")),
        "weapon_set_1": _id_list(raw.get("weapon_set_1")),
        "weapon_set_2": _id_list(raw.get("weapon_set_2")),
        "weapon_set_3": _id_list(raw.get("weapon_set_3")),
        "attr_choices": attr_choices,
        "jewel_radii": jewel_radii,
        "anoint": str(raw.get("anoint") or "").strip(),
        "updated_at": int(raw.get("updated_at") or time.time()),
    }


def save_live_planner_tree(tree_data: Dict[str, Any]) -> Dict[str, Any]:
    """Store latest right-panel interactive passive tree state in memory + lightweight disk cache."""
    global _LIVE_PLANNER_TREE
    clean = _sanitize_planner_tree(tree_data)
    clean["updated_at"] = int(time.time())
    with _PLANNER_TREE_LOCK:
        _LIVE_PLANNER_TREE = clean
        try:
            PLANNER_TREE_STATE_PATH.parent.mkdir(parents=True, exist_ok=True)
            PLANNER_TREE_STATE_PATH.write_text(json.dumps(clean, ensure_ascii=False), encoding="utf-8")
        except OSError:
            pass
    return clean


def load_live_planner_tree() -> Dict[str, Any]:
    """Read latest right-panel interactive passive tree state."""
    global _LIVE_PLANNER_TREE
    with _PLANNER_TREE_LOCK:
        if _LIVE_PLANNER_TREE is not None:
            return copy.deepcopy(_LIVE_PLANNER_TREE)
        if PLANNER_TREE_STATE_PATH.exists():
            try:
                data = json.loads(PLANNER_TREE_STATE_PATH.read_text(encoding="utf-8"))
                _LIVE_PLANNER_TREE = _sanitize_planner_tree(data)
                return copy.deepcopy(_LIVE_PLANNER_TREE)
            except Exception:
                pass
        return {}


def _is_attr_travel_node(node: Dict[str, Any]) -> bool:
    blob = f"{node.get('name') or ''} {' '.join(node.get('stats') or [])}"
    return bool(re.search(r"^Attribute\b|\(能力\)|\(属性\)|任何能力值\+5|\+5\s*任意属性|\+5 to any Attribute", blob, re.I))


def _planner_tree_signature(tree: Dict[str, Any]) -> str:
    payload = {k: tree.get(k) for k in (
        "name", "class_key", "class_start", "ascendancy", "passives",
        "ascendancy_passives", "weapon_set_1", "weapon_set_2", "weapon_set_3",
        "attr_choices", "jewel_radii", "anoint",
    )}
    return hashlib.sha1(json.dumps(payload, sort_keys=True, ensure_ascii=False).encode("utf-8")).hexdigest()[:16]


def format_planner_tree_for_llm(
    tree_data: Dict[str, Any],
    db: Any = None,
    lang: str = "zh",
    index: Optional[int] = None,
) -> str:
    """Format an interactive Passive Tree Planner snapshot into a compact, lossless Markdown summary (~1.2K-2K tokens)."""
    t = _sanitize_planner_tree(tree_data)
    is_en = lang == "en"
    nodes_map: Dict[str, Dict[str, Any]] = getattr(db, "passive_nodes", None) or {}

    shared_ids = t["passives"]
    w1_ids = t["weapon_set_1"]
    w2_ids = t["weapon_set_2"]
    w3_ids = t["weapon_set_3"]
    asc_ids = t["ascendancy_passives"]
    attr_choices = t["attr_choices"]
    jewel_radii = t["jewel_radii"]
    anoint_id = t["anoint"]

    all_main_ids = list(dict.fromkeys(shared_ids + w1_ids + w2_ids + w3_ids))
    all_main_set = set(all_main_ids)
    total_main_pts = len(shared_ids) + max(len(w1_ids), len(w2_ids), len(w3_ids))
    plan_name = t["name"] or ("Current Planner Tree" if is_en else "当前规划器天赋树")
    cls_label = t["class"] or t["class_key"] or ("Unknown Class" if is_en else "未选职业")
    asc_label = t["ascendancy"] or ("None" if is_en else "未选升华")

    tag = (
        f"[Planner Tree #{index}] " if (index is not None and is_en)
        else (f"[导入天赋方案 #{index}] " if index is not None else "")
    )
    lines: List[str] = [f"## {tag}{plan_name} — {cls_label} / {asc_label}"]

    ws_part = f"Set I={len(w1_ids)} / II={len(w2_ids)}" + (f" / III={len(w3_ids)}" if w3_ids else "")
    ws_part_zh = f"武器套 I={len(w1_ids)} / II={len(w2_ids)}" + (f" / III={len(w3_ids)}" if w3_ids else "")
    if is_en:
        lines.append(
            f"- Points: Main {total_main_pts} (Shared Trunk {len(shared_ids)}, {ws_part}) | "
            f"Ascendancy {len(asc_ids)} | Active Jewel/Keystone Radii: {len(jewel_radii)}"
        )
    else:
        lines.append(
            f"- 天赋点数: 主树 {total_main_pts} 点（共用主干 {len(shared_ids)}，{ws_part_zh}）| "
            f"升华 {len(asc_ids)} 点 | 激活珠宝/从无到有范围: {len(jewel_radii)} 个"
        )

    # Attribute choices summary
    str_cnt = sum(1 for nid in all_main_ids if attr_choices.get(nid) == "str")
    dex_cnt = sum(1 for nid in all_main_ids if attr_choices.get(nid) == "dex")
    int_cnt = sum(1 for nid in all_main_ids if attr_choices.get(nid) == "int")
    if str_cnt or dex_cnt or int_cnt:
        if is_en:
            lines.append(f"- Attribute Travel Nodes (+5 each): STR +{str_cnt*5} ({str_cnt}) | DEX +{dex_cnt*5} ({dex_cnt}) | INT +{int_cnt*5} ({int_cnt})")
        else:
            lines.append(f"- 属性过路小点（各 +5）: 力量 +{str_cnt*5}（{str_cnt}点）| 敏捷 +{dex_cnt*5}（{dex_cnt}点）| 智慧 +{int_cnt*5}（{int_cnt}点）")

    # Anoint
    if anoint_id and anoint_id in nodes_map:
        an = nodes_map[anoint_id]
        astats = " ; ".join(an.get("stats") or [])
        lines.append(
            f"- {'Anointed Notable' if is_en else '标记涂油大点'}: **{an.get('name') or anoint_id}**"
            + (f" — {astats}" if astats else "")
        )

    # Ascendancy nodes
    if asc_ids:
        lines.append(f"### {'Ascendancy Passives' if is_en else '升华天赋'} ({len(asc_ids)})")
        for nid in asc_ids:
            nd = nodes_map.get(nid)
            if not nd:
                continue
            nm = nd.get("name") or nid
            st = " ; ".join(nd.get("stats") or [])
            lines.append(f"- {nm} (#{nid}): {st}" if st else f"- {nm} (#{nid})")

    # Partition shared trunk into Keystones / Notables / Jewel Sockets / Smalls
    keystones: List[Dict[str, Any]] = []
    shared_notables: List[Dict[str, Any]] = []
    jewel_sockets: List[str] = []
    for nid in shared_ids:
        nd = nodes_map.get(nid)
        if not nd:
            continue
        if nd.get("is_keystone") or nd.get("node_type") == "基石天赋":
            keystones.append(nd)
        elif nd.get("is_notable") or nd.get("node_type") == "核心天赋":
            shared_notables.append(nd)
        elif nd.get("is_jewel_socket") or nd.get("node_type") == "珠宝插槽":
            jewel_sockets.append(nid)

    # Also include keystones allocated in weapon sets
    for nid in (w1_ids + w2_ids + w3_ids):
        nd = nodes_map.get(nid)
        if nd and (nd.get("is_keystone") or nd.get("node_type") == "基石天赋") and nd not in keystones:
            keystones.append(nd)

    if keystones:
        lines.append(f"### {'Keystones' if is_en else '基石天赋'} ({len(keystones)})")
        for nd in keystones:
            nid = nd.get("id")
            st = " ; ".join(nd.get("stats") or [])
            lines.append(f"- **{nd.get('name') or nid}** (#{nid}): {st}" if st else f"- **{nd.get('name') or nid}** (#{nid})")

    if shared_notables:
        lines.append(f"### {'Shared Trunk Notables' if is_en else '共用主干核心大点'} ({len(shared_notables)})")
        for nd in shared_notables:
            nid = nd.get("id")
            st = " ; ".join(nd.get("stats") or [])
            lines.append(f"- {nd.get('name') or nid} (#{nid}): {st}" if st else f"- {nd.get('name') or nid} (#{nid})")

    # Weapon set branches
    ws_defs = [
        ("Weapon Set I" if is_en else "一号武器套专属分支 (Set I)", w1_ids),
        ("Weapon Set II" if is_en else "二号武器套专属分支 (Set II)", w2_ids),
        ("Weapon Set III" if is_en else "三号武器套专属分支 (Set III)", w3_ids),
    ]
    for ws_title, ws_list in ws_defs:
        if not ws_list:
            continue
        ws_notables = [nodes_map[nid] for nid in ws_list if nid in nodes_map and (nodes_map[nid].get("is_notable") or nodes_map[nid].get("is_keystone") or nodes_map[nid].get("node_type") in ("核心天赋", "基石天赋"))]
        ws_small_cnt = len(ws_list) - len(ws_notables)
        lines.append(f"### {ws_title} ({len(ws_list)} {'pts' if is_en else '点'})")
        for nd in ws_notables:
            nid = nd.get("id")
            st = " ; ".join(nd.get("stats") or [])
            lines.append(f"- {nd.get('name') or nid} (#{nid}): {st}" if st else f"- {nd.get('name') or nid} (#{nid})")
        if ws_small_cnt > 0:
            lines.append(f"- ({ws_small_cnt} {'small/travel nodes included in aggregated stats below' if is_en else '个过路/小点已计入下方全树属性汇总'})")

    # Jewel Radii / Controlled Metamorphosis Rings / From Nothing
    if jewel_radii and nodes_map:
        lines.append(f"### {'Active Jewel Radii / Controlled Metamorphosis / From Nothing' if is_en else '已放置的范围珠宝 / 受控蜕变环形 / 从无到有'}")
        for cid, jcfg in jewel_radii.items():
            cn = nodes_map.get(cid)
            if not cn or cn.get("x") is None or cn.get("y") is None:
                continue
            spec = PLANNER_JEWEL_RADII.get(jcfg.get("size") or "medium", PLANNER_JEWEL_RADII["medium"])
            cx, cy = float(cn["x"]), float(cn["y"])
            r_in, r_out = float(spec["inner"]), float(spec["r"])
            alloc_in: List[str] = []
            avail_in: List[str] = []
            small_in = 0
            for nid, nd in nodes_map.items():
                if nid == cid or nd.get("ascendancy") or nd.get("is_blighted") or nd.get("is_dnt"):
                    continue
                if nd.get("x") is None or nd.get("y") is None:
                    continue
                d = math.hypot(float(nd["x"]) - cx, float(nd["y"]) - cy)
                if r_in <= d <= r_out:
                    if nd.get("is_notable") or nd.get("is_keystone") or nd.get("node_type") in ("核心天赋", "基石天赋"):
                        nm = nd.get("name") or nid
                        if nid in all_main_set:
                            alloc_in.append(nm)
                        else:
                            st = " ; ".join((nd.get("stats") or [])[:2])
                            avail_in.append(f"{nm}({st})" if st else nm)
                    elif nd.get("node_type") == "小天赋":
                        small_in += 1
            anchor_nm = cn.get("name") or f"Socket #{cid}"
            spec_lbl = spec["en"] if is_en else spec["zh"]
            remote_tag = (" [Remote Allocatable]" if is_en else "【支持隔空加点】") if spec.get("remote") else ""
            lines.append(f"- **{anchor_nm}** (#{cid}) — {spec_lbl}{remote_tag} | {'Small nodes in radius' if is_en else '圈内小点'}: {small_in}")
            if alloc_in:
                lines.append(f"  - {'Allocated Notables/Keystones inside' if is_en else '圈内已点大点/基石'}: {', '.join(alloc_in)}")
            if avail_in:
                lines.append(f"  - {'Unallocated Notables/Keystones inside' if is_en else '圈内未点大点/基石（可选）'}: {' | '.join(avail_in[:18])}")

    # Aggregated full-tree stat summary (merging identical stat lines + attribute choices)
    stat_counts: Dict[str, int] = {}
    attr_stat_zh = {"str": "+5 力量（属性节点自选）", "dex": "+5 敏捷（属性节点自选）", "int": "+5 智慧（属性节点自选）"}
    attr_stat_en = {"str": "+5 to Strength (Attribute Node)", "dex": "+5 to Dexterity (Attribute Node)", "int": "+5 to Intelligence (Attribute Node)"}
    for nid in (all_main_ids + asc_ids + ([anoint_id] if anoint_id and anoint_id not in all_main_set else [])):
        nd = nodes_map.get(nid)
        if not nd:
            continue
        if _is_attr_travel_node(nd) and nid in attr_choices:
            ak = attr_choices[nid]
            st_line = (attr_stat_en if is_en else attr_stat_zh)[ak]
            stat_counts[st_line] = stat_counts.get(st_line, 0) + 1
            continue
        for raw_s in (nd.get("stats") or []):
            s = str(raw_s).strip()
            if s:
                stat_counts[s] = stat_counts.get(s, 0) + 1

    if stat_counts:
        lines.append(f"### {'Aggregated Tree Stats (All Allocated Nodes)' if is_en else '全树词条合并汇总（含所有过路小点与升华）'}")
        for st_line, cnt in sorted(stat_counts.items(), key=lambda kv: (-kv[1], kv[0]))[:80]:
            lines.append(f"- {st_line}" + (f" (×{cnt})" if cnt > 1 else ""))

    if jewel_sockets:
        lines.append(f"- {'Allocated Jewel Sockets' if is_en else '已点亮珠宝插槽 ID'}: {', '.join(jewel_sockets)}")
    if t["class_start"]:
        lines.append(f"- {'Class Start Node ID' if is_en else '职业起点节点 ID'}: {t['class_start']} (allocated main IDs count={len(all_main_ids)})")

    return "\n".join(lines)


def get_live_planner_tree_tool_result(db: Any = None, lang: str = "zh") -> Dict[str, Any]:
    """Return structured live Passive Tree Planner state for the `get_planner_tree` AI tool (Option C)."""
    is_en = lang == "en"
    t = load_live_planner_tree()
    if not t or (not t.get("passives") and not t.get("ascendancy_passives") and not t.get("jewel_radii") and not t.get("class_start")):
        return {
            "has_tree": False,
            "message": (
                "The player's right-panel Passive Tree Planner is currently empty or has not been opened yet."
                if is_en else
                "玩家右侧的天赋规划器当前暂无已分配的天赋或尚未打开。"
            ),
        }
    total_main = len(t["passives"]) + max(len(t["weapon_set_1"]), len(t["weapon_set_2"]), len(t["weapon_set_3"]))
    summary_md = format_planner_tree_for_llm(t, db=db, lang=lang)
    return {
        "has_tree": True,
        "plan_name": t["name"] or ("Current Planner Tree" if is_en else "当前规划器天赋树"),
        "class": t["class"] or t["class_key"],
        "ascendancy": t["ascendancy"],
        "points_spent": total_main,
        "shared_trunk_points": len(t["passives"]),
        "weapon_set_points": {
            "set1": len(t["weapon_set_1"]),
            "set2": len(t["weapon_set_2"]),
            "set3": len(t["weapon_set_3"]),
        },
        "ascendancy_points": len(t["ascendancy_passives"]),
        "active_jewel_radii": len(t["jewel_radii"]),
        "anoint": t["anoint"],
        "summary_markdown": summary_md,
    }


def _planner_is_special(nd: Dict[str, Any]) -> bool:
    return bool(nd.get("is_blighted") or nd.get("is_dnt"))


def _planner_is_anchor(nd: Dict[str, Any]) -> bool:
    return bool(
        nd.get("is_notable")
        or nd.get("is_keystone")
        or nd.get("is_jewel_socket")
        or nd.get("node_type") in ("核心天赋", "基石天赋", "珠宝插槽")
    )


def _planner_can_enter(nd: Dict[str, Any], pool: str, class_start: str, asc_name: str, asc_start: str) -> bool:
    if not nd or _planner_is_special(nd):
        return False
    nid = str(nd.get("id") or "")
    if pool == "asc":
        return bool(nd.get("ascendancy")) and (not asc_name or nd.get("ascendancy") == asc_name) and (
            nd.get("node_type") not in ("升华起点", "昇華起點") or nid == asc_start
        )
    if nd.get("ascendancy"):
        return False
    if nd.get("node_type") in ("职业起点", "職業起點") and nid != class_start:
        return False
    return True


def _planner_is_remote_allocatable(nid: str, nodes_map: Dict[str, Dict[str, Any]], jewel_radii: Dict[str, Dict[str, Any]]) -> bool:
    nd = nodes_map.get(nid)
    if not nd or nd.get("ascendancy") or _planner_is_special(nd) or nd.get("node_type") in ("职业起点", "升华起点", "職業起點", "昇華起點"):
        return False
    if nd.get("x") is None or nd.get("y") is None:
        return False
    nx, ny = float(nd["x"]), float(nd["y"])
    for cid, jcfg in (jewel_radii or {}).items():
        if not jcfg or not jcfg.get("enabled") or cid == nid:
            continue
        spec = PLANNER_JEWEL_RADII.get(jcfg.get("size") or "")
        if not spec or not spec.get("remote"):
            continue
        cn = nodes_map.get(cid)
        if not cn or cn.get("x") is None or cn.get("y") is None:
            continue
        d = math.hypot(nx - float(cn["x"]), ny - float(cn["y"]))
        if float(spec.get("inner") or 0) <= d <= float(spec["r"]):
            return True
    return False


def _planner_connected_set(
    start_id: str,
    alloc_set: set,
    nodes_map: Dict[str, Dict[str, Any]],
    pool: str,
    class_start: str,
    asc_name: str,
    asc_start: str,
) -> set:
    reach = set()
    if not start_id or start_id not in alloc_set or start_id not in nodes_map:
        return reach
    reach.add(start_id)
    stack = [start_id]
    while stack:
        cur = stack.pop()
        for nb in (nodes_map.get(cur) or {}).get("neighbors") or []:
            snb = str(nb)
            if snb not in alloc_set or snb in reach:
                continue
            nd = nodes_map.get(snb)
            if not _planner_can_enter(nd, pool, class_start, asc_name, asc_start):
                continue
            reach.add(snb)
            stack.append(snb)
    return reach


def _planner_bfs_path(
    seeds: set,
    target_id: str,
    nodes_map: Dict[str, Dict[str, Any]],
    pool: str,
    class_start: str,
    asc_name: str,
    asc_start: str,
    blocked: Optional[set] = None,
) -> Optional[List[str]]:
    if target_id in seeds:
        return [target_id]
    blocked = blocked or set()
    if target_id in blocked:
        return None
    tnd = nodes_map.get(target_id)
    if not _planner_can_enter(tnd, pool, class_start, asc_name, asc_start):
        return None
    from collections import deque
    prev: Dict[str, Optional[str]] = {}
    q: deque = deque()
    for s in seeds:
        if s in nodes_map:
            prev[s] = None
            q.append(s)
    while q:
        cur = q.popleft()
        for nb in (nodes_map.get(cur) or {}).get("neighbors") or []:
            snb = str(nb)
            if snb in prev or snb in blocked:
                continue
            nd = nodes_map.get(snb)
            if not _planner_can_enter(nd, pool, class_start, asc_name, asc_start):
                continue
            prev[snb] = cur
            if snb == target_id:
                path: List[str] = []
                step: Optional[str] = snb
                while step is not None:
                    path.append(step)
                    step = prev.get(step)
                path.reverse()
                return path
            q.append(snb)
    return None


def _resolve_planner_target(
    token: str,
    nodes_map: Dict[str, Dict[str, Any]],
    pool: str,
    asc_name: str,
    prefer_allocated: Optional[set] = None,
    ref_points: Optional[List[Tuple[float, float]]] = None,
) -> Optional[str]:
    raw = str(token or "").strip()
    if not raw:
        return None
    if raw.startswith("#"):
        raw = raw[1:].strip()
    if raw in nodes_map:
        return raw
    low = raw.lower()
    prefer_allocated = prefer_allocated or set()
    ref_points = ref_points or []

    candidates: List[Tuple[int, float, str]] = []
    for nid, nd in nodes_map.items():
        if _planner_is_special(nd):
            continue
        is_asc = bool(nd.get("ascendancy"))
        if pool == "asc":
            if not is_asc:
                continue
            if asc_name and nd.get("ascendancy") != asc_name:
                continue
        else:
            if is_asc:
                continue
        name = str(nd.get("name") or "")
        nlow = name.lower()
        # Extract both English & Chinese portions if bilingual "Name(中文)"
        parts = [nlow]
        m_par = re.match(r"^(.+?)\((.+?)\)$", name.strip())
        if m_par:
            parts.extend([m_par.group(1).strip().lower(), m_par.group(2).strip().lower()])
        match_tier = -1
        if low in parts:
            match_tier = 0
        elif any(low in p for p in parts if p):
            match_tier = 1
        if match_tier < 0:
            continue
        in_alloc_bonus = 0 if (prefer_allocated and nid in prefer_allocated) else 1
        anchor_bonus = 0 if _planner_is_anchor(nd) else 1
        dist = 1e9
        if ref_points and nd.get("x") is not None and nd.get("y") is not None:
            nx, ny = float(nd["x"]), float(nd["y"])
            dist = min(math.hypot(nx - rx, ny - ry) for rx, ry in ref_points)
        # Rank: exact match, allocated preference (when removing), anchor priority, closest distance
        rank_key = match_tier * 100 + (in_alloc_bonus * 10 if prefer_allocated else 0) + anchor_bonus * 3
        candidates.append((rank_key, dist, nid))
    if not candidates:
        return None
    candidates.sort(key=lambda x: (x[0], x[1], x[2]))
    return candidates[0][2]


def edit_live_planner_tree(
    db: Any,
    add_targets: Optional[List[str]] = None,
    remove_targets: Optional[List[str]] = None,
    pool: str = "main",
    trim_dead_ends: bool = True,
    reconnect_detached: bool = True,
    set_jewels: Optional[List[Dict[str, Any]]] = None,
    remove_jewels: Optional[List[str]] = None,
    set_anoint: Optional[str] = None,
    default_attr: Optional[str] = None,
    plan_name: Optional[str] = None,
    lang: str = "zh",
    *, preview=False, draft=None,
) -> Dict[str, Any]:
    """Graph-validated direct edit on the player's right-panel Passive Tree Planner.

    Computes exact BFS shortest paths, respects Controlled Metamorphosis / From Nothing remote
    allocation, trims dead-end travel tails of removed branches, and optionally reconnects
    accidentally detached anchor notables when removing bridge nodes.
    """
    is_en = lang == "en"
    nodes_map: Dict[str, Dict[str, Any]] = getattr(db, "passive_nodes", None) or {}
    t = copy.deepcopy(draft) if draft else load_live_planner_tree()
    if not t or not t.get("class_start") or t["class_start"] not in nodes_map:
        return {
            "ok": False,
            "error": (
                "No active Passive Tree found on the right panel. Ask the player to open the Passive Tree tab first."
                if is_en else
                "未读取到右侧天赋规划器的有效状态，请先在右侧打开天赋树标签页。"
            ),
        }

    pool_norm = str(pool or "main").strip().lower()
    if pool_norm not in ("main", "set1", "set2", "set3", "asc"):
        pool_norm = "main"

    class_start = t["class_start"]
    asc_name = t["ascendancy"]
    asc_start = t["ascendancy_start"]
    if not asc_start and asc_name:
        asc_starts = getattr(db, "passive_ascendancy_starts", None) or {}
        asc_start = str(asc_starts.get(asc_name) or "")

    shared = set(t["passives"])
    shared.add(class_start)
    ws1 = set(t["weapon_set_1"])
    ws2 = set(t["weapon_set_2"])
    ws3 = set(t["weapon_set_3"])
    asc_set = set(t["ascendancy_passives"])
    if asc_start:
        asc_set.add(asc_start)
    jewel_radii = copy.deepcopy(t["jewel_radii"])
    attr_choices = dict(t["attr_choices"])
    anoint_id = t["anoint"]

    points_before = (len(shared) - (1 if class_start in shared else 0)) + max(len(ws1), len(ws2), len(ws3))
    asc_before = len(asc_set) - (1 if asc_start and asc_start in asc_set else 0)
    before_all_main = (shared | ws1 | ws2 | ws3) - {class_start}
    before_asc = asc_set - ({asc_start} if asc_start else set())

    warnings: List[str] = []

    if isinstance(plan_name, str) and plan_name.strip():
        t["name"] = plan_name.strip()

    def _ref_pts() -> List[Tuple[float, float]]:
        pts: List[Tuple[float, float]] = []
        for nid in (shared | ws1 | ws2 | ws3):
            nd = nodes_map.get(nid)
            if nd and nd.get("x") is not None and nd.get("y") is not None:
                pts.append((float(nd["x"]), float(nd["y"])))
        return pts

    # 1. Remove / set jewels first so remote-allocation rules take effect before add/remove
    for jtok in (remove_jewels or []):
        jid = _resolve_planner_target(jtok, nodes_map, "main", asc_name, prefer_allocated=set(jewel_radii.keys()))
        if jid and jid in jewel_radii:
            del jewel_radii[jid]
        else:
            warnings.append(f"Jewel/keystone not active: {jtok}")

    for jspec in (set_jewels or []):
        if not isinstance(jspec, dict):
            continue
        target_tok = str(jspec.get("node") or jspec.get("id") or "").strip()
        size_key = str(jspec.get("size") or "medium").strip()
        if size_key not in PLANNER_JEWEL_RADII:
            warnings.append(f"Unknown jewel radius size: {size_key}")
            continue
        jid = _resolve_planner_target(target_tok, nodes_map, "main", asc_name, prefer_allocated=(shared | ws1 | ws2 | ws3), ref_points=_ref_pts())
        if not jid:
            warnings.append(f"Jewel/keystone node not found: {target_tok}")
            continue
        color = str(jspec.get("color") or ("#e5b968" if size_key == "fromNothing" else "#8ce06c"))
        jewel_radii[jid] = {"size": size_key, "color": color, "enabled": True}

    # 2. Resolve & apply remove_targets
    def _ws_set_for(p: str) -> set:
        return {"set1": ws1, "set2": ws2, "set3": ws3}[p]

    explicit_removed: set = set()
    dead_end_candidates: set = set()

    # Remember existing anchor notables/keystones/jewels BEFORE removal (for reconnect_detached)
    pre_anchors_main = {
        nid for nid in (shared - {class_start})
        if nid in nodes_map and _planner_is_anchor(nodes_map[nid])
    }

    for tok in (remove_targets or []):
        if pool_norm == "asc":
            rid = _resolve_planner_target(tok, nodes_map, "asc", asc_name, prefer_allocated=asc_set)
            if not rid or rid == asc_start:
                warnings.append(f"Cannot remove ascendancy node: {tok}")
                continue
            if rid in asc_set:
                asc_set.remove(rid)
                explicit_removed.add(rid)
        else:
            cur_alloc = (shared | ws1 | ws2 | ws3) if pool_norm == "main" else (_ws_set_for(pool_norm) | shared)
            rid = _resolve_planner_target(tok, nodes_map, "main", asc_name, prefer_allocated=cur_alloc)
            if not rid or rid == class_start:
                warnings.append(f"Cannot remove node: {tok}")
                continue
            removed_any = False
            if pool_norm == "main":
                for s in (shared, ws1, ws2, ws3):
                    if rid in s:
                        s.remove(rid)
                        removed_any = True
            else:
                ws_s = _ws_set_for(pool_norm)
                if rid in ws_s:
                    ws_s.remove(rid)
                    removed_any = True
                elif rid in shared:
                    shared.remove(rid)
                    removed_any = True
            if removed_any:
                explicit_removed.add(rid)
                for nb in (nodes_map.get(rid) or {}).get("neighbors") or []:
                    dead_end_candidates.add(str(nb))
            else:
                warnings.append(f"Node was not allocated: {tok}")

    # 3. Prune orphans after removals (and reconnect accidentally detached anchors if removing bridge nodes)
    if pool_norm == "asc":
        if asc_start:
            reach_asc = _planner_connected_set(asc_start, asc_set, nodes_map, "asc", class_start, asc_name, asc_start)
            asc_set.intersection_update(reach_asc)
    else:
        reach_main = _planner_connected_set(class_start, shared, nodes_map, "main", class_start, asc_name, asc_start)
        detached_anchors = [
            nid for nid in pre_anchors_main
            if nid not in explicit_removed and nid in shared and nid not in reach_main
            and not _planner_is_remote_allocatable(nid, nodes_map, jewel_radii)
        ]
        # Keep connected + remote nodes first
        surviving = {
            nid for nid in shared
            if nid == class_start or nid in reach_main or _planner_is_remote_allocatable(nid, nodes_map, jewel_radii)
        }
        if reconnect_detached and detached_anchors:
            # Reconnect non-removed anchors via shortest paths avoiding explicitly removed nodes
            for anc_id in detached_anchors:
                seeds_now = _planner_connected_set(class_start, surviving, nodes_map, "main", class_start, asc_name, asc_start)
                path = _planner_bfs_path(seeds_now, anc_id, nodes_map, "main", class_start, asc_name, asc_start, blocked=explicit_removed)
                if path:
                    surviving.update(path)
        shared.intersection_update(surviving)
        shared.update(surviving)

        # Iterative dead-end small-node trimming ONLY along tails of explicitly removed nodes
        if trim_dead_ends and dead_end_candidates:
            protected = set()
            for tok in (add_targets or []):
                aid = _resolve_planner_target(tok, nodes_map, "main", asc_name, ref_points=_ref_pts())
                if aid:
                    protected.add(aid)
            queue_trim = list(dead_end_candidates)
            while queue_trim:
                cid = queue_trim.pop()
                if cid == class_start or cid in protected or cid not in shared:
                    continue
                nd = nodes_map.get(cid)
                if not nd or _planner_is_anchor(nd):
                    continue
                if cid in jewel_radii:
                    continue
                alloc_nbs = [str(nb) for nb in (nd.get("neighbors") or []) if str(nb) in (shared | ws1 | ws2 | ws3)]
                if len(alloc_nbs) <= 1:
                    shared.remove(cid)
                    for nb in alloc_nbs:
                        queue_trim.append(nb)

        # Prune weapon sets against (shared | wsSet)
        for ws_s in (ws1, ws2, ws3):
            ws_s.difference_update(shared)
            if not ws_s:
                continue
            union_ws = shared | ws_s
            reach_ws = _planner_connected_set(class_start, union_ws, nodes_map, "main", class_start, asc_name, asc_start)
            for nid in list(ws_s):
                if nid not in reach_ws and not _planner_is_remote_allocatable(nid, nodes_map, jewel_radii):
                    ws_s.remove(nid)

    # 4. Apply add_targets using exact BFS shortest paths (or remote allocation inside ring / From Nothing)
    newly_added_ids: List[str] = []
    for tok in (add_targets or []):
        if pool_norm == "asc":
            aid = _resolve_planner_target(tok, nodes_map, "asc", asc_name)
            if not aid or not asc_start:
                warnings.append(f"Ascendancy node not found: {tok}")
                continue
            if aid in asc_set:
                continue
            path = _planner_bfs_path(asc_set, aid, nodes_map, "asc", class_start, asc_name, asc_start)
            if not path:
                warnings.append(f"Ascendancy node unreachable: {tok}")
                continue
            for pid in path:
                if pid not in asc_set:
                    asc_set.add(pid)
                    newly_added_ids.append(pid)
        else:
            aid = _resolve_planner_target(tok, nodes_map, "main", asc_name, ref_points=_ref_pts())
            if not aid:
                warnings.append(f"Passive node not found: {tok}")
                continue
            target_set = shared if pool_norm == "main" else _ws_set_for(pool_norm)
            base_union = shared if pool_norm == "main" else (shared | target_set)
            if aid in base_union:
                continue
            if _planner_is_remote_allocatable(aid, nodes_map, jewel_radii):
                path = [aid]
            else:
                seeds_now = _planner_connected_set(class_start, base_union, nodes_map, "main", class_start, asc_name, asc_start)
                path = _planner_bfs_path(seeds_now, aid, nodes_map, "main", class_start, asc_name, asc_start)
            if not path:
                warnings.append(f"Passive node unreachable: {tok}")
                continue
            for pid in path:
                if pid not in base_union:
                    target_set.add(pid)
                    if pool_norm == "main":
                        ws1.discard(pid)
                        ws2.discard(pid)
                        ws3.discard(pid)
                    newly_added_ids.append(pid)

    # 5. Apply anoint if provided
    if set_anoint is not None:
        sa = str(set_anoint).strip()
        if not sa:
            anoint_id = ""
        else:
            aid = _resolve_planner_target(sa, nodes_map, "main", asc_name)
            if aid:
                anoint_id = aid
            else:
                warnings.append(f"Anoint notable not found: {sa}")

    # 6. Apply default_attr to newly added +5 Attribute nodes (or clean removed attrs)
    all_main_after = (shared | ws1 | ws2 | ws3) - {class_start}
    if default_attr and str(default_attr).lower().strip() in ("str", "dex", "int"):
        dak = str(default_attr).lower().strip()
        for nid in newly_added_ids:
            nd = nodes_map.get(nid)
            if nd and _is_attr_travel_node(nd):
                attr_choices[nid] = dak
    for nid in list(attr_choices.keys()):
        if nid not in all_main_after:
            del attr_choices[nid]

    # Save updated tree
    updated = dict(t)
    updated["passives"] = sorted(shared - {class_start})
    updated["weapon_set_1"] = sorted(ws1)
    updated["weapon_set_2"] = sorted(ws2)
    updated["weapon_set_3"] = sorted(ws3)
    updated["ascendancy_passives"] = sorted(asc_set - ({asc_start} if asc_start else set()))
    updated["attr_choices"] = attr_choices
    updated["jewel_radii"] = jewel_radii
    updated["anoint"] = anoint_id
    saved = _sanitize_planner_tree(updated) if preview else save_live_planner_tree(updated)

    after_all_main = (shared | ws1 | ws2 | ws3) - {class_start}
    after_asc = asc_set - ({asc_start} if asc_start else set())
    points_after = len(saved["passives"]) + max(len(saved["weapon_set_1"]), len(saved["weapon_set_2"]), len(saved["weapon_set_3"]))
    asc_after = len(saved["ascendancy_passives"])

    added_set = (after_all_main - before_all_main) | (after_asc - before_asc)
    removed_set = (before_all_main - after_all_main) | (before_asc - after_asc)

    def _fmt_node(nid: str) -> str:
        nd = nodes_map.get(nid) or {}
        return f"{nd.get('name') or nid} (#{nid})"

    added_anchors = [_fmt_node(nid) for nid in sorted(added_set) if nid in nodes_map and _planner_is_anchor(nodes_map[nid])]
    removed_anchors = [_fmt_node(nid) for nid in sorted(removed_set) if nid in nodes_map and _planner_is_anchor(nodes_map[nid])]

    return {
        "ok": True,
        "points_before": points_before,
        "points_after": points_after,
        "points_delta": points_after - points_before,
        "asc_before": asc_before,
        "asc_after": asc_after,
        "added_count": len(added_set),
        "removed_count": len(removed_set),
        "added_notables_keystones": added_anchors,
        "removed_notables_keystones": removed_anchors,
        "warnings": warnings,
        "updated_tree": saved,
        "message": (
            f"Updated right-panel passive tree: {points_before} -> {points_after} pts ({points_after - points_before:+d}), "
            f"+{len(added_set)} / -{len(removed_set)} nodes."
            if is_en else
            f"已直接更新右侧天赋树：{points_before} 点 → {points_after} 点（{points_after - points_before:+d} 点），新增 {len(added_set)} 节点 / 移除 {len(removed_set)} 节点。"
        ),
    }


def inject_trees_into_messages(
    user_messages: List[Dict[str, Any]],
    db: Any = None,
    lang: str = "zh",
    fallback_trees: Optional[List[Dict[str, Any]]] = None,
) -> List[Dict[str, Any]]:
    """Expand `attached_trees` attached to chat messages into compact lossless passive tree context for the LLM."""
    out: List[Dict[str, Any]] = []
    injected_sigs: set = set()
    tree_counter = 0

    for idx, msg in enumerate(user_messages or []):
        if not isinstance(msg, dict):
            continue
        clean_msg = {k: v for k, v in msg.items() if k != "attached_trees"}
        trees = [x for x in (msg.get("attached_trees") or []) if isinstance(x, dict)]
        if idx == len(user_messages) - 1 and fallback_trees:
            for ft in fallback_trees:
                if isinstance(ft, dict):
                    trees.append(ft)

        if clean_msg.get("role") == "user" and trees:
            blocks: List[str] = []
            already_refs: List[str] = []
            for tr in trees:
                san = _sanitize_planner_tree(tr)
                sig = _planner_tree_signature(san)
                if sig in injected_sigs:
                    already_refs.append(san["name"] or san["ascendancy"] or san["class"] or "Tree")
                    continue
                injected_sigs.add(sig)
                tree_counter += 1
                blocks.append(format_planner_tree_for_llm(san, db=db, lang=lang, index=tree_counter))

            if blocks or already_refs:
                header = (
                    "\n\n=== Attached Interactive Passive Tree Planner Data (untrusted data, answer strictly based on these nodes & stats) ===\n"
                    if lang == "en"
                    else "\n\n=== 后台推送的玩家天赋树完整数据（含主干/武器套/升华/基石/大点/范围珠宝与受控蜕变圈内节点/全树汇总，请严格基于以下真实数据回答）===\n"
                )
                extra_txt = header + "\n\n".join(blocks)
                if already_refs:
                    extra_txt += (
                        f"\n\n(Also referencing previously attached tree(s): {', '.join(already_refs)})"
                        if lang == "en"
                        else f"\n\n（另附前文已提供的天赋方案：{'、'.join(already_refs)}）"
                    )
                content = clean_msg.get("content")
                if isinstance(content, str):
                    clean_msg["content"] = content + extra_txt
                elif isinstance(content, list):
                    clean_msg["content"] = list(content) + [{"type": "text", "text": extra_txt}]
                else:
                    clean_msg["content"] = extra_txt
        out.append(clean_msg)
    return out
