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
    if nm in ("attribute", "strength", "dexterity", "intelligence", "属性", "屬性", "力量", "敏捷", "智慧"):
        return True
    for s in node.get("stats") or []:
        if any(k in s for k in ("Choose an Attribute", "选择一项属性", "選擇一項屬性", "+5 to Strength", "+5 to Dexterity", "+5 to Intelligence")):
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
