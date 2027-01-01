"""Zero-dependency PoE2 1.0.1 Timeless Jewel engine (Heroic Tragedy & Undying Hate).

Implements the exact TinyMT32 real-time algorithm compatible with PoB2 PR #3194
using the compact offline metadata at output/timeless/poe2_timeless_meta.json.
"""
from __future__ import annotations

import base64
import gzip
import json
import math
import re
import shutil
import subprocess
import urllib.parse
from functools import lru_cache
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent
META_PATH = ROOT / "output" / "timeless" / "poe2_timeless_meta.json"

MAT1 = 0x8F7011EE
MAT2 = 0xFC78FF1F
TMAT = 0x3793FDFF
M32 = 0xFFFFFFFF
UINT32_RANGE = 1 << 32
LIMIT_101 = UINT32_RANGE - (UINT32_RANGE % 101)

DEFAULT_LEAGUE = "Conquerors of Wraeclast"
TRADE_LEAGUES = (
    "Conquerors of Wraeclast",
    "HC Conquerors of Wraeclast",
    "Standard",
    "Hardcore",
)
TRADE_SERVERS: dict[str, dict[str, Any]] = {
    "cn": {
        "key": "cn",
        "label": {"zh": "国服", "tw": "國服", "en": "CN"},
        "host": "https://poe.game.qq.com",
        "defaultLeague": "瓦尔克拉斯征服者",
        "leagues": (
            "瓦尔克拉斯征服者",
            "瓦尔克拉斯征服者（专家）",
            "永久",
            "永久（专家）",
        ),
        "jewelNames": {6: "英雄的悲歌", 7: "不朽之恨"},
        "urlMode": "query",
    },
    "intl": {
        "key": "intl",
        "label": {"zh": "国际服", "tw": "國際服", "en": "Intl"},
        "host": "https://www.pathofexile.com",
        "defaultLeague": "Conquerors of Wraeclast",
        "leagues": TRADE_LEAGUES,
        "jewelNames": {6: "Heroic Tragedy", 7: "Undying Hate"},
        "urlMode": "gzip",
    },
    "tw": {
        "key": "tw",
        "label": {"zh": "台服", "tw": "台服", "en": "TW"},
        "host": "https://pathofexile.tw",
        "defaultLeague": "瓦爾克拉斯征服者",
        "leagues": (
            "瓦爾克拉斯征服者",
            "瓦爾克拉斯征服者（專家）",
            "標準",
            "專家",
        ),
        "jewelNames": {6: "英雄悲劇", 7: "不朽恨意"},
        "urlMode": "gzip",
    },
}

# Simple zh->tw phrase replacements for preset labels
_PRESET_TW_MAP = (
    ("能量护盾", "能量護盾"),
    ("护甲", "護甲"),
    ("闪避", "閃避"),
    ("防御", "防禦"),
    ("三件套", "三件套"),
    ("最大元素抗", "最大元素抗"),
    ("攻击速度", "攻擊速度"),
    ("施法速度", "施法速度"),
    ("法系综合", "法系綜合"),
    ("法伤", "法傷"),
    ("火焰伤害", "火焰傷害"),
    ("冰霜伤害", "冰霜傷害"),
    ("闪电伤害", "閃電傷害"),
    ("物理伤害", "物理傷害"),
    ("元素伤害", "元素傷害"),
    ("投射物伤害", "投射物傷害"),
    ("近战伤害", "近戰傷害"),
    ("混沌伤害", "混沌傷害"),
    ("召唤物伤害", "召喚物傷害"),
    ("图腾伤害", "圖騰傷害"),
    ("最大生命", "最大生命"),
    ("魔力体系", "魔力體系"),
    ("蓝耗效率", "魔耗效能"),
    ("回蓝", "回魔"),
    ("吸纳", "補償"),
    ("贡品", "貢品"),
    ("转盾", "轉盾"),
    ("攻击暴力", "攻擊暴力"),
    ("攻伤", "攻傷"),
    ("攻击暴击", "攻擊暴擊"),
    ("攻暴", "攻暴"),
    ("攻击综合", "攻擊綜合"),
    ("精魂保留效率", "精魂保留效能"),
    ("冷却回复", "冷卻恢復"),
    ("偏转值", "偏斜值"),
    ("盾牌防御", "盾牌防禦"),
    ("生命回复率", "生命回復率"),
    ("血量", "血量"),
    ("召唤物", "召喚物"),
    ("伤害", "傷害"),
    ("冷却", "冷卻"),
    ("异常幅度", "異常幅度"),
    ("急速腐朽", "快速腐爛"),
    ("咒符", "護符"),
    ("药剂效果", "藥劑效果"),
    ("荆棘爆率", "荊棘暴率"),
    ("额外得球", "額外得球"),
    ("超凡潜能", "虛幻潛力"),
)


def _to_tw_label(text: str) -> str:
    out = text
    for src, dst in _PRESET_TW_MAP:
        out = out.replace(src, dst)
    return out


def _norm_lang(lang: str | None) -> str:
    val = (lang or "zh").strip().lower().replace("_", "-")
    if val in ("en", "us", "en-us"):
        return "en"
    if val in ("tw", "zh-tw", "zh-hant", "zh-hk"):
        return "tw"
    return "zh"


@lru_cache(maxsize=1)
def load_meta() -> dict[str, Any]:
    return json.loads(META_PATH.read_text(encoding="utf-8-sig"))


@lru_cache(maxsize=1)
def _compiled_pools() -> dict[int, tuple[list[str], list[int], list[int], list[int]]]:
    meta = load_meta()
    compiled = {}
    for ver_str, entries in (meta.get("pools") or {}).items():
        ids: list[str] = []
        weights: list[int] = []
        totals: list[int] = []
        limits: list[int] = []
        total = 0
        for e in entries:
            w = int(e["w"])
            ids.append(str(e["id"]))
            weights.append(w)
            total += w
            totals.append(total)
            limits.append(UINT32_RANGE if total <= 1 else UINT32_RANGE - (UINT32_RANGE % total))
        compiled[int(ver_str)] = (ids, weights, totals, limits)
    return compiled


@lru_cache(maxsize=1)
def _socket_index() -> dict[int, dict[str, Any]]:
    meta = load_meta()
    return {int(s["id"]): s for s in meta.get("sockets") or []}


# ---------------------------------------------------------------------------
# Bit-exact TinyMT32 (PoE2 1.0.1 / PoB2 PR #3194)
# ---------------------------------------------------------------------------
def _mix(x: int, mult: int) -> int:
    return (((x ^ (x >> 27)) * mult) & M32)


def _tinymt_init(keys: tuple[int, ...]) -> tuple[int, int, int, int]:
    st = [0, MAT1, MAT2, TMAT]
    klen = len(keys)

    r = _mix(st[0] ^ st[1] ^ st[3], 1664525)
    st[1] = (st[1] + r) & M32
    r = (r + klen) & M32
    st[2] = (st[2] + r) & M32
    st[0] = r

    i = 1
    for j in range(7):
        i1 = (i + 1) & 3
        i2 = (i + 2) & 3
        i3 = (i + 3) & 3
        r = _mix(st[i] ^ st[i1] ^ st[i3], 1664525)
        st[i1] = (st[i1] + r) & M32
        kv = keys[j] if j < klen else 0
        r = (r + kv + i) & M32
        st[i2] = (st[i2] + r) & M32
        st[i] = r
        i = i1

    for _ in range(4):
        i1 = (i + 1) & 3
        i2 = (i + 2) & 3
        i3 = (i + 3) & 3
        r = _mix((st[i] + st[i1] + st[i3]) & M32, 1566083941)
        st[i1] ^= r
        r = (r - i) & M32
        st[i2] ^= r
        st[i] = r
        i = i1

    s0, s1, s2, s3 = st
    for _ in range(8):
        a = (s3 ^ ((s3 << 1) & M32)) & M32
        b = ((s0 & 0x7FFFFFFF) ^ s1 ^ s2) & M32
        b = (b ^ (b >> 1) ^ a) & M32
        odd = M32 if (b & 1) else 0
        s0 = s1
        s1 = (s2 ^ (MAT1 & odd)) & M32
        s2 = (a ^ ((b << 10) & M32) ^ (MAT2 & odd)) & M32
        s3 = b
    return s0, s1, s2, s3


def _tinymt_next(s0: int, s1: int, s2: int, s3: int) -> tuple[int, int, int, int, int]:
    a = (s3 ^ ((s3 << 1) & M32)) & M32
    b = ((s0 & 0x7FFFFFFF) ^ s1 ^ s2) & M32
    b = (b ^ (b >> 1) ^ a) & M32
    odd = M32 if (b & 1) else 0
    s0 = s1
    s1 = (s2 ^ (MAT1 & odd)) & M32
    s2 = (a ^ ((b << 10) & M32) ^ (MAT2 & odd)) & M32
    s3 = b
    t = (s0 + (s2 >> 8)) & M32
    out = (s3 ^ t ^ (TMAT if (t & 1) else 0)) & M32
    return out, s0, s1, s2, s3


def compute_break_u16(seed: int, jewel_type: int, slot: int) -> int:
    s0, s1, s2, s3 = _tinymt_init((seed & M32, jewel_type & M32, 1, slot & M32, 0))
    out, _, _, _, _ = _tinymt_next(s0, s1, s2, s3)
    return (out & 0xFFFF) ^ 0x8000


def roll_notable_id(node_id: int, brk_u16: int, jewel_type: int) -> str | None:
    pool = _compiled_pools().get(jewel_type)
    if not pool:
        return None
    ids, weights, totals, limits = pool
    s0, s1, s2, s3 = _tinymt_init((node_id & M32, brk_u16 & M32, 12345))

    while True:
        u, s0, s1, s2, s3 = _tinymt_next(s0, s1, s2, s3)
        if u < LIMIT_101:
            break

    pick = 0
    for i, tot in enumerate(totals):
        w = weights[i]
        if tot <= 1:
            if w > 0:
                pick = i
        else:
            lim = limits[i]
            while True:
                u, s0, s1, s2, s3 = _tinymt_next(s0, s1, s2, s3)
                if u < lim:
                    break
            if (u % tot) < w:
                pick = i
    return ids[pick]


def place_overrides(
    socket_id: int,
    brk_u16: int,
    first_id: str | None = None,
    second_id: str | None = None,
) -> tuple[int | None, int | None]:
    meta = load_meta()
    sock = (meta.get("overrideSockets") or {}).get(str(socket_id))
    targets = meta.get("overrideTargets") or {}
    h1 = targets.get(first_id) if first_id else None
    if not sock or h1 is None:
        return None, None
    cands = sock.get("candidates") or []
    n = len(cands)
    if n == 0:
        return None, None
    acc1 = (int(h1) + int(sock["accBase"])) % UINT32_RANGE
    key3 = cands[-1] if (cands[0] & 1) == 1 else socket_id
    s0, s1, s2, s3 = _tinymt_init((acc1 & M32, brk_u16 & M32, key3 & M32))
    idx0 = 0
    if n > 1:
        lim = UINT32_RANGE - (UINT32_RANGE % n)
        while True:
            u, s0, s1, s2, s3 = _tinymt_next(s0, s1, s2, s3)
            if u < lim:
                idx0 = u % n
                break
    h2 = targets.get(second_id) if second_id else None
    if h2 is not None and n > 1:
        step = 1 if n == 2 else (((int(h2) + acc1) % UINT32_RANGE) % (n - 2) + 1)
        return cands[idx0], cands[(idx0 + step) % n]
    return cands[idx0], None


def inspect_seed(
    jewel_type: int,
    seed: int,
    socket_id: int,
    conqueror: str = "",
    override1: str = "",
    override2: str = "",
    lang: str = "zh",
    db: Any = None,
) -> dict[str, Any]:
    """Compute exact passive transformations for a given seed and socket."""
    lang_code = _norm_lang(lang)
    meta = load_meta()
    jtype = int(jewel_type)
    jinfo = next((j for j in meta["jewelTypes"] if int(j["id"]) == jtype), None)
    if not jinfo:
        raise ValueError(f"Unsupported jewel type: {jewel_type}")
    seed_int = int(seed)
    if seed_int < jinfo["seedMin"] or seed_int > jinfo["seedMax"]:
        raise ValueError(f"Seed {seed_int} out of range [{jinfo['seedMin']}, {jinfo['seedMax']}]")
    sock = _socket_index().get(int(socket_id))
    if not sock:
        raise ValueError(f"Unknown jewel socket: {socket_id}")

    brk = compute_break_u16(seed_int, jtype, int(sock["slot"]))
    passives = meta["passives"]
    pnodes = getattr(db, "passive_nodes", None) or {}

    ov_map: dict[int, str] = {}
    if jtype == 7 and override1:
        n1, n2 = place_overrides(int(socket_id), brk, override1, override2 or None)
        if n1 is not None:
            ov_map[n1] = override1
        if n2 is not None and override2:
            ov_map[n2] = override2

    conq_obj = None
    conq_list = (meta.get("conquerors") or {}).get(str(jtype)) or []
    if conqueror:
        cl = conqueror.strip().lower()
        conq_obj = next((c for c in conq_list if c["key"] == cl), None)

    rows = []
    counts: dict[str, int] = {}
    for nid in sock["notables"]:
        legion_id = ov_map.get(nid) or roll_notable_id(nid, brk, jtype)
        if not legion_id:
            continue
        counts[legion_id] = counts.get(legion_id, 0) + 1
        pdef = passives.get(legion_id) or {}
        orig = pnodes.get(str(nid)) or {}
        rows.append({
            "nodeId": nid,
            "origName": orig.get("name") or f"#{nid}",
            "origStats": list(orig.get("stats") or []),
            "legionId": legion_id,
            "legionName": (pdef.get("name") or {}).get(lang_code) or legion_id,
            "legionStats": list((pdef.get("stats") or {}).get(lang_code) or []),
            "isOverride": nid in ov_map,
        })

    keystone_rows = []
    if conq_obj:
        ks_def = passives.get(conq_obj["keystoneId"]) or {}
        for kid in sock.get("keystones") or []:
            orig = pnodes.get(str(kid)) or {}
            keystone_rows.append({
                "nodeId": kid,
                "origName": orig.get("name") or f"#{kid}",
                "origStats": list(orig.get("stats") or []),
                "legionId": conq_obj["keystoneId"],
                "legionName": (ks_def.get("name") or {}).get(lang_code) or conq_obj["keystoneId"],
                "legionStats": list((ks_def.get("stats") or {}).get(lang_code) or []),
            })

    return {
        "jewelType": jtype,
        "seed": seed_int,
        "socketId": int(socket_id),
        "slot": int(sock["slot"]),
        "breakU16": brk,
        "conqueror": conq_obj["key"] if conq_obj else "",
        "maxBaseTribute": int(sock["maxBaseTribute"]),
        "counts": counts,
        "notables": rows,
        "keystones": keystone_rows,
    }


# ---------------------------------------------------------------------------
# Official PoE2 Trade 2 URL generator (Intl / CN / TW, batched by 4 seeds)
# ---------------------------------------------------------------------------
def _norm_trade_server(server: str | None) -> str:
    val = (server or "intl").strip().lower()
    if val in ("cn", "zh", "qq", "tencent", "wegame"):
        return "cn"
    if val in ("tw", "zh-tw", "hk"):
        return "tw"
    return "intl"


def build_trade_url(
    jewel_type: int,
    seeds: list[int],
    conqueror: str = "",
    league: str = "",
    buyout_only: bool = True,
    server: str = "intl",
) -> str:
    meta = load_meta()
    jtype = int(jewel_type)
    jinfo = next((j for j in meta["jewelTypes"] if int(j["id"]) == jtype), None)
    if not jinfo:
        raise ValueError(f"Unsupported jewel type: {jewel_type}")

    srv_key = _norm_trade_server(server)
    srv = TRADE_SERVERS[srv_key]

    conq_list = (meta.get("conquerors") or {}).get(str(jtype)) or []
    cl = (conqueror or "").strip().lower()
    if cl:
        chosen = [c for c in conq_list if c["key"] == cl]
        if not chosen:
            chosen = conq_list
    else:
        chosen = conq_list

    clean_seeds = sorted({int(s) for s in seeds if jinfo["seedMin"] <= int(s) <= jinfo["seedMax"]})
    if not clean_seeds:
        raise ValueError("No valid seeds provided")

    filters = []
    for seed_val in clean_seeds[:4]:
        for c in chosen:
            filters.append({
                "id": c["tradeId"],
                "value": {"min": seed_val, "max": seed_val},
            })

    jewel_name = srv["jewelNames"].get(jtype) or jinfo["name"]["en"]
    query: dict[str, Any] = {
        "name": jewel_name,
        "stats": [{"type": "count", "value": {"min": 1}, "filters": filters}],
    }
    if srv_key == "intl":
        query["type"] = "Timeless Jewel"
    if buyout_only:
        query["status"] = {"option": "securable"}
    elif srv_key == "cn":
        query["status"] = {"option": "online"}

    chosen_league = (league or "").strip() or srv["defaultLeague"]
    safe_league = urllib.parse.quote(chosen_league, safe="")
    host = srv["host"]

    if srv["urlMode"] == "query":
        full_payload = {"query": query, "sort": {"price": "asc"}}
        full_json = json.dumps(full_payload, separators=(",", ":"), ensure_ascii=False)
        return f"{host}/trade2/search/poe2/{safe_league}?q={urllib.parse.quote(full_json, safe='')}"

    raw = json.dumps(query, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    encoded = base64.urlsafe_b64encode(gzip.compress(raw, compresslevel=9)).decode("ascii")
    return f"{host}/trade2/search/poe2/{safe_league}/{encoded}"


def build_trade_batches(
    jewel_type: int,
    seeds: list[int],
    conqueror: str = "",
    league: str = "",
    buyout_only: bool = True,
    batch_size: int = 4,
    server: str = "intl",
) -> list[dict[str, Any]]:
    meta = load_meta()
    jtype = int(jewel_type)
    jinfo = next((j for j in meta["jewelTypes"] if int(j["id"]) == jtype), None)
    if not jinfo:
        raise ValueError(f"Unsupported jewel type: {jewel_type}")
    seen: set[int] = set()
    ordered: list[int] = []
    for s in seeds:
        si = int(s)
        if jinfo["seedMin"] <= si <= jinfo["seedMax"] and si not in seen:
            seen.add(si)
            ordered.append(si)
    if not ordered:
        return []
    step = max(1, min(4, int(batch_size or 4)))
    batches = []
    for idx in range(0, len(ordered), step):
        chunk = ordered[idx:idx + step]
        batches.append({
            "index": len(batches) + 1,
            "seeds": chunk,
            "url": build_trade_url(
                jtype,
                chunk,
                conqueror=conqueror,
                league=league,
                buyout_only=buyout_only,
                server=server,
            ),
        })
    return batches


# ---------------------------------------------------------------------------
# UI Payload (localized metadata + lightweight local tree geometry per socket)
# ---------------------------------------------------------------------------
def _clean_node_name(raw: str) -> str:
    if not raw:
        return ""
    m = re.search(r"\(([^()]+)\)\s*$", raw)
    if m and any("\u4e00" <= ch <= "\u9fff" for ch in m.group(1)):
        return m.group(1).strip()
    return raw.strip()


def _is_attr_node(node: dict[str, Any]) -> bool:
    nm = (node.get("name") or "").lower()
    if nm in ("attribute", "strength", "dexterity", "intelligence", "属性", "屬性", "能力", "力量", "敏捷", "智慧") or nm.startswith("attribute("):
        return True
    for s in node.get("stats") or []:
        if any(k in s for k in ("Choose an Attribute", "+5 to any Attribute", "+5 任意属性", "任何能力值+5", "选择一项属性", "選擇一項屬性", "+5 to Strength", "+5 to Dexterity", "+5 to Intelligence")):
            return True
    return False


def get_ui_payload(lang: str = "zh", db: Any = None) -> dict[str, Any]:
    """Return localized timeless jewel metadata + local socket subgraphs for instant client-side search."""
    lang_code = _norm_lang(lang)
    meta = load_meta()
    pnodes = getattr(db, "passive_nodes", None) or {}

    # Build localized passives table
    passives_loc = {}
    for pid, pdef in meta["passives"].items():
        passives_loc[pid] = {
            "id": pid,
            "name": (pdef.get("name") or {}).get(lang_code) or pid,
            "nameEn": (pdef.get("name") or {}).get("en") or pid,
            "stats": list((pdef.get("stats") or {}).get(lang_code) or []),
        }

    # Build localized jewel types & conquerors
    jewel_types = [
        {
            "id": int(j["id"]),
            "slug": j["slug"],
            "name": j["name"].get(lang_code) or j["name"]["en"],
            "nameEn": j["name"]["en"],
            "seedMin": int(j["seedMin"]),
            "seedMax": int(j["seedMax"]),
            "radius": int(j["radius"]),
        }
        for j in meta["jewelTypes"]
    ]

    conquerors = {}
    for ver, clist in meta["conquerors"].items():
        conquerors[ver] = [
            {
                "key": c["key"],
                "name": c["name"].get(lang_code) or c["name"]["en"],
                "nameEn": c["name"]["en"],
                "keystoneId": c["keystoneId"],
                "keystoneName": passives_loc.get(c["keystoneId"], {}).get("name", c["keystoneId"]),
                "keystoneStats": passives_loc.get(c["keystoneId"], {}).get("stats", []),
                "tradeId": c["tradeId"],
            }
            for c in clist
        ]

    presets = {}
    for ver, plist in meta["presets"].items():
        presets[ver] = [
            {
                "id": p["id"],
                "label": (
                    _to_tw_label(p["label"]["zh"]) if lang_code == "tw"
                    else (p["label"].get(lang_code) or p["label"]["en"])
                ),
                "ids": list(p["ids"]),
                "minTotal": int(p["minTotal"]),
            }
            for p in plist
        ]

    # Collect lightweight node details & local edges for every socket radius
    small_nodes = [
        n for n in pnodes.values()
        if n.get("node_type") in ("小天赋", "小天賦", "Small")
        and isinstance(n.get("x"), (int, float)) and isinstance(n.get("y"), (int, float))
    ]

    sockets_out = []
    node_catalog: dict[str, dict[str, Any]] = {}
    for sock in meta["sockets"]:
        sid = int(sock["id"])
        sx, sy = float(sock["x"]), float(sock["y"])
        radius = 1200.0
        nids = list(sock["notables"])
        kids = list(sock.get("keystones") or [])

        local_smalls = []
        local_id_set = {str(sid), *(str(x) for x in nids), *(str(x) for x in kids)}
        for sm in small_nodes:
            if math.hypot(float(sm["x"]) - sx, float(sm["y"]) - sy) <= radius:
                sm_id = int(sm["id"])
                is_attr = _is_attr_node(sm)
                local_smalls.append({"id": sm_id, "x": round(float(sm["x"]), 1), "y": round(float(sm["y"]), 1), "a": 1 if is_attr else 0})
                local_id_set.add(str(sm_id))

        # Gather node info for notables, keystones, and socket itself
        for nid in [sid, *nids, *kids]:
            nid_s = str(nid)
            if nid_s in node_catalog:
                continue
            nd = pnodes.get(nid_s)
            if not nd:
                continue
            node_catalog[nid_s] = {
                "id": int(nid),
                "name": _clean_node_name(nd.get("name") or "") or (nd.get("name") or f"#{nid}"),
                "stats": list(nd.get("stats") or []),
                "x": round(float(nd.get("x") or 0), 1),
                "y": round(float(nd.get("y") or 0), 1),
                "type": nd.get("node_type") or "",
            }

        # Collect edges inside the socket radius (plus 1-hop connections for visual context)
        local_edges = []
        seen_edges: set[tuple[int, int]] = set()
        for nid_s in local_id_set:
            nd = pnodes.get(nid_s)
            if not nd:
                continue
            a = int(nid_s)
            for nb in nd.get("neighbors") or []:
                nb_s = str(nb)
                if nb_s not in local_id_set:
                    continue
                b = int(nb_s)
                edge = (a, b) if a < b else (b, a)
                if edge not in seen_edges:
                    seen_edges.add(edge)
                    local_edges.append([edge[0], edge[1]])

        nearest_name = sock["nearest"].get(lang_code) or sock["nearest"]["en"]
        zone_name = sock["zone"].get(lang_code) or sock["zone"]["en"]
        clock = int(sock["clock"])
        if lang_code == "en":
            label = f"{nearest_name} ({clock}h · {zone_name} · {len(nids)} notables · ≤{sock['maxBaseTribute']}T)"
        elif lang_code == "tw":
            label = f"{nearest_name} 附近（{clock}點 · {zone_name} · {len(nids)} 大點 · 貢品≤{sock['maxBaseTribute']}）"
        else:
            label = f"{nearest_name} 附近（{clock}点 · {zone_name} · {len(nids)} 大点 · 贡品≤{sock['maxBaseTribute']}）"

        sockets_out.append({
            "id": sid,
            "slot": int(sock["slot"]),
            "x": sx,
            "y": sy,
            "clock": clock,
            "zone": zone_name,
            "nearest": nearest_name,
            "label": label,
            "notables": nids,
            "keystones": kids,
            "smalls": local_smalls,
            "edges": local_edges,
            "smallCount": int(sock["smallCount"]),
            "attrCount": int(sock["attrCount"]),
            "maxBaseTribute": int(sock["maxBaseTribute"]),
        })

    trade_servers = [
        {
            "key": srv["key"],
            "label": srv["label"].get(lang_code) or srv["label"]["en"],
            "defaultLeague": srv["defaultLeague"],
            "leagues": list(srv["leagues"]),
        }
        for srv in (TRADE_SERVERS["cn"], TRADE_SERVERS["intl"], TRADE_SERVERS["tw"])
    ]

    return {
        "version": meta.get("version", "1.0.1"),
        "lang": lang_code,
        "leagues": list(TRADE_LEAGUES),
        "tradeServers": trade_servers,
        "jewelTypes": jewel_types,
        "conquerors": conquerors,
        "pools": meta["pools"],
        "overrides": meta["overrides"],
        "overrideTargets": meta["overrideTargets"],
        "overrideSockets": meta["overrideSockets"],
        "passives": passives_loc,
        "presets": presets,
        "sockets": sockets_out,
        "nodes": node_catalog,
    }


# ---------------------------------------------------------------------------
# AI Agent & MCP deterministic tools
# ---------------------------------------------------------------------------
def _resolve_jewel_type(jewel: Any) -> int:
    s = str(jewel or "").strip().lower().replace("-", "_").replace(" ", "_")
    if s in ("6", "heroic_tragedy", "heroic", "kalguur", "英雄的悲歌", "英雄悲剧", "英雄悲劇", "悲歌", "卡尔古尔"):
        return 6
    return 7


def _resolve_conqueror(jtype: int, conqueror: str | None) -> str:
    q = (conqueror or "").strip().lower()
    if not q:
        return ""
    meta = load_meta()
    passives = meta.get("passives") or {}
    for c in (meta.get("conquerors") or {}).get(str(jtype)) or []:
        names = [c["key"], *(c.get("name") or {}).values()]
        ks = passives.get(c.get("keystoneId", "")) or {}
        names.extend((ks.get("name") or {}).values())
        if any(q == str(n).lower() or q in str(n).lower() for n in names if n):
            return c["key"]
    return ""


def _resolve_overrides(jtype: int, ov_query: str | None) -> str:
    if jtype != 7 or not ov_query:
        return ""
    q = ov_query.strip().lower()
    meta = load_meta()
    passives = meta.get("passives") or {}
    for oid in meta.get("overrides") or []:
        if q == oid.lower():
            return oid
        pdef = passives.get(oid) or {}
        if any(q == str(n).lower() or q in str(n).lower() for n in (pdef.get("name") or {}).values() if n):
            return oid
    return ""


def _resolve_sockets(query: Any, db: Any = None) -> list[dict[str, Any]]:
    meta = load_meta()
    sockets = list(meta.get("sockets") or [])
    raw = str(query or "").strip()
    if not raw or raw.lower() in ("all", "any", "*", "全部", "全树", "全樹"):
        return sockets
    if raw.isdigit():
        num = int(raw)
        by_id = [s for s in sockets if int(s["id"]) == num]
        if by_id:
            return by_id
        by_slot = [s for s in sockets if int(s["slot"]) == num]
        if by_slot:
            return by_slot
    m_slot = re.fullmatch(r"slot\s*[:#]?\s*(\d+)", raw, re.I)
    if m_slot:
        num = int(m_slot.group(1))
        hits = [s for s in sockets if int(s["slot"]) == num]
        if hits:
            return hits
    ql = raw.lower()
    pnodes = getattr(db, "passive_nodes", None) or {}
    exact, fuzzy = [], []
    for s in sockets:
        nearest_vals = [str(v) for v in (s.get("nearest") or {}).values() if v]
        zone_vals = [str(v) for v in (s.get("zone") or {}).values() if v]
        if any(ql == v.lower() for v in nearest_vals):
            exact.append(s)
            continue
        blob_parts = [*nearest_vals, *zone_vals, f"{s.get('clock')}点", f"{s.get('clock')}h"]
        for nid in [*(s.get("notables") or []), *(s.get("keystones") or [])]:
            nd = pnodes.get(str(nid))
            if nd and nd.get("name"):
                blob_parts.append(str(nd["name"]))
        if ql in " ".join(blob_parts).lower():
            fuzzy.append(s)
    return exact or fuzzy


def _socket_brief(sock: dict[str, Any], lang_code: str) -> dict[str, Any]:
    return {
        "socketId": int(sock["id"]),
        "slot": int(sock["slot"]),
        "clock": int(sock["clock"]),
        "zone": (sock.get("zone") or {}).get(lang_code) or sock["zone"]["en"],
        "nearest": (sock.get("nearest") or {}).get(lang_code) or sock["nearest"]["en"],
        "notableCount": len(sock.get("notables") or []),
        "maxBaseTribute": int(sock["maxBaseTribute"]),
    }


def _search_via_node(
    jtype: int,
    sockets: list[dict[str, Any]],
    clauses: list[tuple[str, set[str], int]],
    all_wanted_ids: set[str],
    req_total: int,
    top_limit: int,
) -> tuple[int, int, list[tuple[int, int, dict[str, Any], tuple[int, ...], dict[str, int]]]] | None:
    """Optional zero-dependency V8 JIT accelerator using system Node if present (~100ms for all 60 sockets)."""
    node_bin = shutil.which("node")
    if not node_bin:
        return None
    meta = load_meta()
    jinfo = next(j for j in meta["jewelTypes"] if int(j["id"]) == jtype)
    pool_entries = (meta.get("pools") or {}).get(str(jtype)) or []
    payload = {
        "jtype": jtype,
        "seedMin": int(jinfo["seedMin"]),
        "seedMax": int(jinfo["seedMax"]),
        "pool": pool_entries,
        "sockets": [
            {"idx": idx, "slot": int(s["slot"]), "tribute": int(s["maxBaseTribute"]), "notables": [int(n) for n in (s.get("notables") or [])]}
            for idx, s in enumerate(sockets)
            if len(s.get("notables") or []) >= req_total
        ],
        "wanted": sorted(all_wanted_ids),
        "clauses": [{"ids": sorted(c[1]), "min": int(c[2])} for c in clauses],
        "reqTotal": int(req_total),
        "topLimit": int(top_limit),
    }
    js = r"""
const fs = require("fs");
const cfg = JSON.parse(fs.readFileSync(0, "utf8"));
const TL_MAT1 = 0x8F7011EE >>> 0, TL_MAT2 = 0xFC78FF1F >>> 0, TL_TMAT = 0x3793FDFF >>> 0;
const TL_U32 = 4294967296, TL_LIMIT_101 = TL_U32 - (TL_U32 % 101);
const _tlSt = new Uint32Array(4), _tlKeys = new Uint32Array(5);
function tlMix(x, mult) { return Math.imul((x ^ (x >>> 27)) >>> 0, mult) >>> 0; }
function tlComputeBreakU16(seed, version, slot) {
  _tlKeys[0] = seed >>> 0; _tlKeys[1] = version >>> 0; _tlKeys[2] = 1; _tlKeys[3] = slot >>> 0; _tlKeys[4] = 0;
  _tlSt[0] = 0; _tlSt[1] = TL_MAT1; _tlSt[2] = TL_MAT2; _tlSt[3] = TL_TMAT;
  let r = tlMix((_tlSt[0] ^ _tlSt[1] ^ _tlSt[3]) >>> 0, 1664525);
  _tlSt[1] = (_tlSt[1] + r) >>> 0; r = (r + 5) >>> 0; _tlSt[2] = (_tlSt[2] + r) >>> 0; _tlSt[0] = r;
  let i = 1;
  for (let j = 0; j < 7; j++) {
    const i1 = (i + 1) & 3, i2 = (i + 2) & 3, i3 = (i + 3) & 3;
    r = tlMix((_tlSt[i] ^ _tlSt[i1] ^ _tlSt[i3]) >>> 0, 1664525);
    _tlSt[i1] = (_tlSt[i1] + r) >>> 0;
    const kv = j < 5 ? _tlKeys[j] : 0;
    r = (r + kv + i) >>> 0; _tlSt[i2] = (_tlSt[i2] + r) >>> 0; _tlSt[i] = r; i = i1;
  }
  for (let j = 0; j < 4; j++) {
    const i1 = (i + 1) & 3, i2 = (i + 2) & 3, i3 = (i + 3) & 3;
    r = tlMix((_tlSt[i] + _tlSt[i1] + _tlSt[i3]) >>> 0, 1566083941);
    _tlSt[i1] = (_tlSt[i1] ^ r) >>> 0; r = (r - i) >>> 0; _tlSt[i2] = (_tlSt[i2] ^ r) >>> 0; _tlSt[i] = r; i = i1;
  }
  let s0 = _tlSt[0], s1 = _tlSt[1], s2 = _tlSt[2], s3 = _tlSt[3];
  for (let j = 0; j < 9; j++) {
    const a = (s3 ^ ((s3 << 1) >>> 0)) >>> 0;
    let b = ((s0 & 0x7FFFFFFF) ^ s1 ^ s2) >>> 0;
    b = (b ^ (b >>> 1) ^ a) >>> 0;
    const odd = (b & 1) ? 0xFFFFFFFF : 0;
    s0 = s1; s1 = (s2 ^ (TL_MAT1 & odd)) >>> 0; s2 = (a ^ ((b << 10) >>> 0) ^ (TL_MAT2 & odd)) >>> 0; s3 = b;
  }
  const t = (s0 + (s2 >>> 8)) >>> 0;
  const out = (s3 ^ t ^ ((t & 1) ? TL_TMAT : 0)) >>> 0;
  return ((out & 0xFFFF) ^ 0x8000) >>> 0;
}
const pLen = cfg.pool.length, ids = [], wts = new Int32Array(pLen), tots = new Int32Array(pLen), lims = new Float64Array(pLen);
const isWanted = new Uint8Array(pLen), idToIdx = new Map();
let sum = 0;
for (let i = 0; i < pLen; i++) {
  const id = String(cfg.pool[i].id), w = cfg.pool[i].w | 0;
  ids.push(id); idToIdx.set(id, i); wts[i] = w; sum += w; tots[i] = sum;
  lims[i] = sum <= 1 ? TL_U32 : (TL_U32 - (TL_U32 % sum));
}
for (const wid of cfg.wanted) if (idToIdx.has(wid)) isWanted[idToIdx.get(wid)] = 1;
const clauses = cfg.clauses.map(c => ({ idxs: c.ids.map(x => idToIdx.get(x)).filter(x => x !== undefined), min: c.min }));
function rollIdx(nodeId, brkU16) {
  let s0 = 0, s1 = TL_MAT1, s2 = TL_MAT2, s3 = TL_TMAT;
  let r = tlMix((s0 ^ s1 ^ s3) >>> 0, 1664525);
  s1 = (s1 + r) >>> 0; r = (r + 3) >>> 0; s2 = (s2 + r) >>> 0; s0 = r;
  r = tlMix((s1 ^ s2 ^ s0) >>> 0, 1664525); s2 = (s2 + r) >>> 0; r = (r + (nodeId >>> 0) + 1) >>> 0; s3 = (s3 + r) >>> 0; s1 = r;
  r = tlMix((s2 ^ s3 ^ s1) >>> 0, 1664525); s3 = (s3 + r) >>> 0; r = (r + (brkU16 >>> 0) + 2) >>> 0; s0 = (s0 + r) >>> 0; s2 = r;
  r = tlMix((s3 ^ s0 ^ s2) >>> 0, 1664525); s0 = (s0 + r) >>> 0; r = (r + 12348) >>> 0; s1 = (s1 + r) >>> 0; s3 = r;
  r = tlMix((s0 ^ s1 ^ s3) >>> 0, 1664525); s1 = (s1 + r) >>> 0; s2 = (s2 + r) >>> 0; s0 = r;
  r = tlMix((s1 ^ s2 ^ s0) >>> 0, 1664525); s2 = (s2 + r) >>> 0; r = (r + 1) >>> 0; s3 = (s3 + r) >>> 0; s1 = r;
  r = tlMix((s2 ^ s3 ^ s1) >>> 0, 1664525); s3 = (s3 + r) >>> 0; r = (r + 2) >>> 0; s0 = (s0 + r) >>> 0; s2 = r;
  r = tlMix((s3 ^ s0 ^ s2) >>> 0, 1664525); s0 = (s0 + r) >>> 0; r = (r + 3) >>> 0; s1 = (s1 + r) >>> 0; s3 = r;
  r = tlMix((s0 + s1 + s3) >>> 0, 1566083941); s1 = (s1 ^ r) >>> 0; s2 = (s2 ^ r) >>> 0; s0 = r;
  r = tlMix((s1 + s2 + s0) >>> 0, 1566083941); s2 = (s2 ^ r) >>> 0; r = (r - 1) >>> 0; s3 = (s3 ^ r) >>> 0; s1 = r;
  r = tlMix((s2 + s3 + s1) >>> 0, 1566083941); s3 = (s3 ^ r) >>> 0; r = (r - 2) >>> 0; s0 = (s0 ^ r) >>> 0; s2 = r;
  r = tlMix((s3 + s0 + s2) >>> 0, 1566083941); s0 = (s0 ^ r) >>> 0; r = (r - 3) >>> 0; s1 = (s1 ^ r) >>> 0; s3 = r;
  let a, b, odd, t, u;
  for (let j = 0; j < 8; j++) {
    a = (s3 ^ (s3 << 1)) >>> 0; b = ((s0 & 0x7FFFFFFF) ^ s1 ^ s2) >>> 0; b = (b ^ (b >>> 1) ^ a) >>> 0;
    odd = -(b & 1); s0 = s1; s1 = (s2 ^ (TL_MAT1 & odd)) >>> 0; s2 = (a ^ (b << 10) ^ (TL_MAT2 & odd)) >>> 0; s3 = b;
  }
  do {
    a = (s3 ^ (s3 << 1)) >>> 0; b = ((s0 & 0x7FFFFFFF) ^ s1 ^ s2) >>> 0; b = (b ^ (b >>> 1) ^ a) >>> 0;
    odd = -(b & 1); s0 = s1; s1 = (s2 ^ (TL_MAT1 & odd)) >>> 0; s2 = (a ^ (b << 10) ^ (TL_MAT2 & odd)) >>> 0; s3 = b;
    t = (s0 + (s2 >>> 8)) >>> 0; u = (s3 ^ t ^ (TL_TMAT & -(t & 1))) >>> 0;
  } while (u >= TL_LIMIT_101);
  let pick = 0;
  for (let i = 0; i < pLen; i++) {
    const tot = tots[i];
    if (tot <= 1) { if (wts[i] > 0) pick = i; continue; }
    const lim = lims[i];
    do {
      a = (s3 ^ (s3 << 1)) >>> 0; b = ((s0 & 0x7FFFFFFF) ^ s1 ^ s2) >>> 0; b = (b ^ (b >>> 1) ^ a) >>> 0;
      odd = -(b & 1); s0 = s1; s1 = (s2 ^ (TL_MAT1 & odd)) >>> 0; s2 = (a ^ (b << 10) ^ (TL_MAT2 & odd)) >>> 0; s3 = b;
      t = (s0 + (s2 >>> 8)) >>> 0; u = (s3 ^ t ^ (TL_TMAT & -(t & 1))) >>> 0;
    } while (u >= lim);
    if ((u % tot) < wts[i]) pick = i;
  }
  return pick;
}
let totalGroups = 0, totalSeeds = 0;
const hits = [];
const counts = new Int32Array(pLen);
for (const sock of cfg.sockets) {
  const groups = new Map();
  for (let s = cfg.seedMin; s <= cfg.seedMax; s++) {
    const brk = tlComputeBreakU16(s, cfg.jtype, sock.slot);
    let arr = groups.get(brk);
    if (!arr) { arr = []; groups.set(brk, arr); }
    arr.push(s);
  }
  const nids = sock.notables, nLen = nids.length;
  for (const [brk, seeds] of groups) {
    counts.fill(0);
    let hitTotal = 0;
    for (let k = 0; k < nLen; k++) {
      if (hitTotal + (nLen - k) < cfg.reqTotal) break;
      const idx = rollIdx(nids[k], brk);
      if (isWanted[idx]) { counts[idx]++; hitTotal++; }
    }
    if (hitTotal < cfg.reqTotal) continue;
    let ok = true, cScore = 0;
    for (const cl of clauses) {
      let ch = 0;
      for (const ix of cl.idxs) ch += counts[ix];
      if (ch < cl.min) { ok = false; break; }
      cScore += ch;
    }
    if (!ok) continue;
    totalGroups++; totalSeeds += seeds.length;
    const cmap = {};
    for (let i = 0; i < pLen; i++) if (counts[i] > 0) cmap[ids[i]] = counts[i];
    hits.push([hitTotal, cScore, sock.tribute, seeds[0], sock.idx, seeds, cmap]);
  }
}
hits.sort((a, b) => (b[0] - a[0]) || (b[1] - a[1]) || (b[2] - a[2]) || (a[3] - b[3]));
process.stdout.write(JSON.stringify({ groups: totalGroups, seeds: totalSeeds, top: hits.slice(0, cfg.topLimit) }));
"""
    try:
        proc = subprocess.run(
            [node_bin, "-e", js],
            input=json.dumps(payload, separators=(",", ":")).encode("utf-8"),
            capture_output=True,
            timeout=30,
            check=True,
        )
        out = json.loads(proc.stdout.decode("utf-8"))
        top_hits = [
            (int(row[0]), int(row[1]), sockets[int(row[4])], tuple(int(x) for x in row[5]), {str(k): int(v) for k, v in row[6].items()})
            for row in (out.get("top") or [])
        ]
        return int(out.get("groups") or 0), int(out.get("seeds") or 0), top_hits
    except Exception:
        return None


@lru_cache(maxsize=128)
def _slot_brk_groups(jtype: int, slot: int) -> tuple[tuple[int, tuple[int, ...]], ...]:
    meta = load_meta()
    jinfo = next(j for j in meta["jewelTypes"] if int(j["id"]) == jtype)
    groups: dict[int, list[int]] = {}
    for s in range(int(jinfo["seedMin"]), int(jinfo["seedMax"]) + 1):
        brk = compute_break_u16(s, jtype, slot)
        groups.setdefault(brk, []).append(s)
    return tuple((brk, tuple(seeds)) for brk, seeds in groups.items())


def tool_inspect_timeless_seed(
    seed: int,
    socket: Any = "",
    jewel: Any = "undying_hate",
    conqueror: str = "",
    override1: str = "",
    override2: str = "",
    server: str = "",
    lang: str = "zh",
    db: Any = None,
) -> dict[str, Any]:
    """Inspect a specific Timeless Jewel seed at a given jewel socket."""
    lang_code = _norm_lang(lang)
    jtype = _resolve_jewel_type(jewel)
    meta = load_meta()
    jinfo = next(j for j in meta["jewelTypes"] if int(j["id"]) == jtype)
    matched_sockets = _resolve_sockets(socket, db=db)
    if not socket or not matched_sockets:
        return {
            "error": f"请指定有效的珠宝插槽（socketId 或附近核心大点名），未匹配到 '{socket}'。" if lang_code != "en"
                     else f"Please specify a valid jewel socket (socketId or nearby notable name); '{socket}' did not match.",
            "available_sockets": [_socket_brief(s, lang_code) for s in meta["sockets"]],
        }
    sock = matched_sockets[0]
    conq_key = _resolve_conqueror(jtype, conqueror)
    ov1 = _resolve_overrides(jtype, override1)
    ov2 = _resolve_overrides(jtype, override2)
    res = inspect_seed(
        jewel_type=jtype,
        seed=int(seed),
        socket_id=int(sock["id"]),
        conqueror=conq_key,
        override1=ov1,
        override2=ov2,
        lang=lang_code,
        db=db,
    )
    # Find equivalent seeds sharing the same breakU16 on this slot
    eq_seeds = [int(seed)]
    for brk, seeds in _slot_brk_groups(jtype, int(sock["slot"])):
        if brk == res["breakU16"]:
            eq_seeds = list(seeds)
            break
    srv_default = server or ("cn" if lang_code == "zh" else ("tw" if lang_code == "tw" else "intl"))
    passives = meta["passives"]
    summary_counts = [
        {
            "legionId": lid,
            "name": (passives.get(lid, {}).get("name") or {}).get(lang_code) or lid,
            "count": cnt,
            "stats": list((passives.get(lid, {}).get("stats") or {}).get(lang_code) or []),
        }
        for lid, cnt in sorted(res["counts"].items(), key=lambda kv: (-kv[1], kv[0]))
    ]
    return {
        "jewel": jinfo["name"].get(lang_code) or jinfo["name"]["en"],
        "jewelType": jtype,
        "seed": int(seed),
        "equivalentSeeds": eq_seeds,
        "socket": _socket_brief(sock, lang_code),
        "conqueror": conq_key,
        "keystones": res["keystones"],
        "summaryCounts": summary_counts,
        "notables": res["notables"],
        "tradeUrl": build_trade_url(jtype, eq_seeds[:4], conqueror=conq_key, server=srv_default),
    }


def tool_search_timeless_jewel(
    wanted: list[Any],
    jewel: Any = "undying_hate",
    socket: Any = "",
    conqueror: str = "",
    min_total: int = 1,
    server: str = "",
    limit: int = 10,
    lang: str = "zh",
    db: Any = None,
) -> dict[str, Any]:
    """Search optimal Timeless Jewel seeds across one or all 60 sockets by desired conquered notables or stat keywords."""
    lang_code = _norm_lang(lang)
    jtype = _resolve_jewel_type(jewel)
    meta = load_meta()
    jinfo = next(j for j in meta["jewelTypes"] if int(j["id"]) == jtype)
    passives = meta["passives"]
    pool_ids = [str(e["id"]) for e in (meta.get("pools") or {}).get(str(jtype)) or [] if int(e.get("w", 0)) > 0]

    if not wanted or not isinstance(wanted, list):
        return {
            "error": "wanted 必须是非空条件列表（征服大点名称或属性关键词）。" if lang_code != "en"
                     else "wanted must be a non-empty list of conquered notable names or stat keywords.",
            "available_pool": [
                {
                    "id": pid,
                    "name": (passives[pid]["name"].get(lang_code) or passives[pid]["name"]["en"]),
                    "stats": passives[pid]["stats"].get(lang_code) or passives[pid]["stats"]["en"],
                }
                for pid in pool_ids if pid in passives
            ],
        }

    clauses: list[tuple[str, set[str], int]] = []
    unmatched: list[str] = []
    for raw_item in wanted[:6]:
        if isinstance(raw_item, dict):
            q = str(raw_item.get("query") or raw_item.get("name") or raw_item.get("keyword") or "").strip()
            mc = max(1, int(raw_item.get("min_count") or 1))
        else:
            q = str(raw_item or "").strip()
            mc = 1
        if not q:
            continue
        ql = q.lower()
        exact_ids = {
            pid for pid in pool_ids
            if ql == pid.lower()
            or any(ql == str(v).lower() for v in (passives.get(pid, {}).get("name") or {}).values() if v)
        }
        if not exact_ids:
            exact_ids = {
                pid for pid in pool_ids
                if any(ql in str(v).lower() for v in (passives.get(pid, {}).get("name") or {}).values() if v)
                or any(
                    ql in str(st).lower()
                    for st_list in (passives.get(pid, {}).get("stats") or {}).values()
                    for st in (st_list or [])
                )
            }
        if not exact_ids:
            unmatched.append(q)
        else:
            clauses.append((q, exact_ids, mc))

    if unmatched or not clauses:
        return {
            "error": (f"以下词条/大点在 {jinfo['name'].get(lang_code)} 候选池中未找到：{unmatched}" if lang_code != "en"
                      else f"Unmatched timeless notable queries in {jinfo['name']['en']} pool: {unmatched}"),
            "available_pool": [
                {
                    "id": pid,
                    "name": (passives[pid]["name"].get(lang_code) or passives[pid]["name"]["en"]),
                    "stats": passives[pid]["stats"].get(lang_code) or passives[pid]["stats"]["en"],
                }
                for pid in pool_ids if pid in passives
            ],
        }

    sockets = _resolve_sockets(socket, db=db)
    if not sockets:
        return {
            "error": f"未找到匹配的珠宝插槽：'{socket}'" if lang_code != "en" else f"No matching jewel socket for '{socket}'",
            "available_sockets": [_socket_brief(s, lang_code) for s in meta["sockets"]],
        }

    all_wanted_ids = set().union(*(c[1] for c in clauses))
    req_total = max(int(min_total or 1), sum(c[2] for c in clauses) if all(len(c[1]) == 1 for c in clauses) else int(min_total or 1))
    conq_key = _resolve_conqueror(jtype, conqueror)
    srv_default = server or ("cn" if lang_code == "zh" else ("tw" if lang_code == "tw" else "intl"))
    top_limit = max(1, min(30, int(limit or 10)))

    hits: list[tuple[int, int, dict[str, Any], tuple[int, ...], dict[str, int]]] = []
    total_matched_groups = 0
    total_matched_seeds = 0
    fast = _search_via_node(jtype, sockets, clauses, all_wanted_ids, req_total, top_limit)
    if fast is not None:
        total_matched_groups, total_matched_seeds, hits = fast
    else:
        for sock in sockets:
            nids = sock.get("notables") or []
            if len(nids) < req_total:
                continue
            slot = int(sock["slot"])
            for brk, seeds in _slot_brk_groups(jtype, slot):
                counts: dict[str, int] = {}
                rem = len(nids)
                hit_total = 0
                for nid in nids:
                    if hit_total + rem < req_total:
                        break
                    rem -= 1
                    lid = roll_notable_id(int(nid), brk, jtype)
                    if lid and lid in all_wanted_ids:
                        counts[lid] = counts.get(lid, 0) + 1
                        hit_total += 1
                if hit_total < req_total:
                    continue
                ok = True
                clause_score = 0
                for _, cset, mc in clauses:
                    c_hits = sum(counts.get(x, 0) for x in cset)
                    if c_hits < mc:
                        ok = False
                        break
                    clause_score += c_hits
                if not ok:
                    continue
                total_matched_groups += 1
                total_matched_seeds += len(seeds)
                hits.append((hit_total, clause_score, sock, seeds, counts))
        hits.sort(key=lambda r: (-r[0], -r[1], -int(r[2]["maxBaseTribute"]), r[3][0]))
    results = []
    for hit_total, _, sock, seeds, counts in hits[:top_limit]:
        seed_list = list(seeds)
        breakdown = [
            {
                "legionId": lid,
                "name": (passives.get(lid, {}).get("name") or {}).get(lang_code) or lid,
                "count": cnt,
            }
            for lid, cnt in sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))
        ]
        results.append({
            "seed": seed_list[0],
            "equivalentSeeds": seed_list,
            "totalHits": hit_total,
            "breakdown": breakdown,
            "socket": _socket_brief(sock, lang_code),
            "tradeUrl": build_trade_url(jtype, seed_list[:4], conqueror=conq_key, server=srv_default),
        })

    return {
        "jewel": jinfo["name"].get(lang_code) or jinfo["name"]["en"],
        "jewelType": jtype,
        "conqueror": conq_key,
        "scannedSockets": len(sockets),
        "matchedSeedGroups": total_matched_groups,
        "matchedTotalSeeds": total_matched_seeds,
        "resolvedClauses": [
            {
                "query": q,
                "minCount": mc,
                "matchedNotables": [
                    (passives[pid]["name"].get(lang_code) or passives[pid]["name"]["en"])
                    for pid in sorted(cset) if pid in passives
                ],
            }
            for q, cset, mc in clauses
        ],
        "items": results,
    }
