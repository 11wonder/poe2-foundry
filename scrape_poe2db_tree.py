#!/usr/bin/env python3
"""
抓取 poe2db.tw/cn/passive-skill-tree/ 的完整天赋树数据、图结构与图集。

数据版本不再写死：默认从 poe2db 的页面脚本里探测当前 `poe2version`（如 0.5），
新赛季（1.0）上线后直接重跑即可；网络探测失败时才回退到 DEFAULT_VERSION，
也可以用 `--version 1.0` 手动指定、`--force` 强制重抓。

输出到 output/passive_tree/：
  - raw_tree_cn.json        : 编年史完整原始 JSON（同目录 raw_tree_cn.meta.json 记录版本与来源）
  - poe2_passive_graph.json : 标准无向图结构（nodes + edges + class_starts + 坐标 + 轨道/分组/点数/职业）
  - poe2_passives.jsonl     : 清洗后的全部有效天赋节点（每行一条，供搜索与 AI 调用）
  - poe2_passive_atlas.json : 节点图标/边框图集索引（Art 路径 → 图集裁切矩形）
  - assets/skills.webp      : 天赋图标图集（本地离线，前端按矩形裁切）
  - assets/frame.webp       : 节点边框图集（普通/核心/基石/珠宝/升华）
"""
from __future__ import annotations

import argparse
import json
import math
import re
import time
import urllib.request
from collections import OrderedDict
from pathlib import Path

PAGE_URL = "https://poe2db.tw/cn/passive-skill-tree/"
DATA_URL_TEMPLATE = "https://poe2db.tw/data/passive-skill-tree/{version}/data_cn.json"
ASSET_TEMPLATE = "https://poe2db.tw/data/passive-skill-tree/{version}/assets"
DEFAULT_VERSION = "0.5"  # 探测不到时的兜底
ROOT = Path(__file__).resolve().parent
OUT_DIR = ROOT / "output" / "passive_tree"
RAW_JSON = OUT_DIR / "raw_tree_cn.json"
RAW_META = OUT_DIR / "raw_tree_cn.meta.json"
GRAPH_JSON = OUT_DIR / "poe2_passive_graph.json"
NODES_JSONL = OUT_DIR / "poe2_passives.jsonl"
ATLAS_JSON = OUT_DIR / "poe2_passive_atlas.json"
ASSET_DIR = OUT_DIR / "assets"

# 图集文件名 → 本地占位；两张 webp 就能覆盖全部节点图标与边框（约 520KB）
ASSETS = {"icons": "skills.webp", "frames": "frame.webp"}

UA = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/120.0 Safari/537.36"
)

# PoE 官方 12/24/40/72 轨道角度表
ORBIT_ANGLES_16 = [0, 30, 45, 60, 90, 120, 135, 150, 180, 210, 225, 240, 270, 300, 315, 330]
ORBIT_ANGLES_40 = [
    0, 10, 20, 30, 40, 45, 50, 60, 70, 80, 90, 100, 110, 120, 130, 135, 140, 150, 160, 170,
    180, 190, 200, 210, 220, 225, 230, 240, 250, 260, 270, 280, 290, 300, 310, 315, 320, 330, 340, 350,
]


def calc_node_xy(node: dict, groups: dict, orbit_radii: list, skills_per_orbit: list) -> tuple[float, float]:
    gid = str(node.get("group", ""))
    g = groups.get(gid)
    if not g:
        return 0.0, 0.0
    gx, gy = float(g.get("x", 0.0)), float(g.get("y", 0.0))
    orbit = int(node.get("orbit", 0) or 0)
    oidx = int(node.get("orbitIndex", 0) or 0)
    r = orbit_radii[orbit] if 0 <= orbit < len(orbit_radii) else 0
    count = skills_per_orbit[orbit] if 0 <= orbit < len(skills_per_orbit) else 1
    if r == 0 or count <= 1:
        return round(gx, 2), round(gy, 2)
    if count == 16:
        deg = ORBIT_ANGLES_16[oidx % 16]
        rad = math.radians(deg)
    elif count == 40:
        deg = ORBIT_ANGLES_40[oidx % 40]
        rad = math.radians(deg)
    else:
        rad = 2.0 * math.pi * (oidx / count)
    return round(gx + r * math.sin(rad), 2), round(gy - r * math.cos(rad), 2)


def clean_stat(s: str) -> str:
    # 去掉 [Key|中文] 里的英文前缀，只保留中文
    s = re.sub(r"\[[^|\]]+\|([^\]]+)\]", r"\1", s)
    s = re.sub(r"[ \t]+", " ", s).strip()
    # 编年史里混着一批内部占位词条（如 "base physical damage reduction rating no display [200]"），
    # 纯英文 + 方括号数值 = 游戏内不展示的隐藏属性，留着只会污染悬浮卡片与汇总
    if re.search(r"\[\d+\]", s) and not re.search(r"[\u4e00-\u9fff]", s):
        return ""
    return s


def classify_node(n: dict) -> str:
    if n.get("classStartIndex") is not None:
        return "职业起点"
    if n.get("isAscendancyStart"):
        return "升华起点"
    if n.get("ascendancyName"):
        return "升华天赋"
    if n.get("isKeystone"):
        return "基石天赋"
    if n.get("isNotable"):
        return "核心天赋"
    if n.get("isJewelSocket"):
        return "珠宝插槽"
    if n.get("isMastery"):
        return "专精"
    return "小天赋"


def icon_art_path(raw_icon: str) -> str:
    """把 CDN 图标 URL 收敛成图集里的 Art 路径（前端据此查图集矩形）。"""
    raw_icon = (raw_icon or "").strip()
    if not raw_icon:
        return ""
    marker = "/image/"
    return raw_icon.split(marker, 1)[1] if marker in raw_icon else raw_icon


def sprite_coords(raw: dict, key: str) -> dict:
    entry = (raw.get("sprites") or {}).get(key) or {}
    info = entry.get("0.5") or next(iter(entry.values()), {}) or {}
    return info.get("coords") or {}


def fetch_text(url: str, timeout: int = 60) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read().decode("utf-8", "replace")


def parse_version_from_js(js: str) -> str:
    """从 poe2db 的 passive-skill-tree 脚本里抠出当前数据版本（如 0.5 / 1.0）。"""
    m = re.search(r'poe2version\s*:\s*"([0-9][0-9.]*)"', js or "")
    return m.group(1) if m else ""


def detect_tree_version() -> str:
    """页面脚本里带着 poe2version，新赛季上线后这里会自动跟着变，不必手改常量。"""
    try:
        html = fetch_text(PAGE_URL)
        m = re.search(r'src="([^"]*passive-skill-tree-canvas[^"]*?\.js)"', html)
        if not m:
            print("[版本] 页面里没找到天赋树脚本，回退到", DEFAULT_VERSION)
            return DEFAULT_VERSION
        src = m.group(1)
        url = src if src.startswith("http") else "https://poe2db.tw" + ("" if src.startswith("/") else "/") + src
        version = parse_version_from_js(fetch_text(url))
        if version:
            print(f"[版本] poe2db 当前天赋树数据版本：{version}")
            return version
    except Exception as e:  # 断网/改版都不该让整条流水线挂掉
        print(f"[版本] 自动探测失败（{e}），回退到 {DEFAULT_VERSION}")
    return DEFAULT_VERSION


def tree_data_url(version: str) -> str:
    return DATA_URL_TEMPLATE.format(version=version)


def asset_base_url(version: str) -> str:
    return ASSET_TEMPLATE.format(version=version)


def ensure_assets(version: str) -> dict:
    """把图标/边框图集落到本地，保证离线可用（缺文件或文件明显不全时才下载）。"""
    ASSET_DIR.mkdir(parents=True, exist_ok=True)
    base = asset_base_url(version)
    sizes = {}
    for key, fname in ASSETS.items():
        path = ASSET_DIR / fname
        if not path.exists() or path.stat().st_size < 10240:
            url = f"{base}/{fname}"
            print(f"下载天赋树图集: {url}")
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=60) as r:
                path.write_bytes(r.read())
        sizes[key] = path.stat().st_size
    return sizes


def build_atlas(raw: dict, version: str = DEFAULT_VERSION) -> dict:
    """图标 + 边框图集索引：Art 路径 → 裁切矩形，图标按普通/核心/基石三套皮肤分别取。"""
    def rect(c):
        return [int(c["x"]), int(c["y"]), int(c["w"]), int(c["h"])] if c else None

    normal = sprite_coords(raw, "normalActive")
    notable = sprite_coords(raw, "notableActive")
    keystone = sprite_coords(raw, "keystoneActive")
    frames = sprite_coords(raw, "frame")

    arts = sorted(set(normal) | set(notable) | set(keystone))
    icons = []
    for art in arts:
        item = {"p": art}
        if art in normal:
            item["n"] = rect(normal[art])
        if art in notable:
            item["t"] = rect(notable[art])
        if art in keystone:
            item["k"] = rect(keystone[art])
        icons.append(item)

    return {
        "version": version,
        "source": PAGE_URL,
        "images": {
            "icons": f"/passive-assets/{ASSETS['icons']}",
            "frames": f"/passive-assets/{ASSETS['frames']}",
        },
        "icons": icons,
        "index": {art: i for i, art in enumerate(arts)},
        "frames": {name: rect(r) for name, r in frames.items()},
    }


def build_class_groups(raw: dict) -> list[dict]:
    """基础职业 → 起点节点 / 升华列表（含升华起点节点 id），供前端选择器与升华树使用。"""
    nodes = raw.get("nodes") or {}
    start_by_idx: dict[int, str] = {}
    asc_start_by_name: dict[str, str] = {}
    for nid, n in nodes.items():
        csi = n.get("classStartIndex")
        if csi is not None:
            idxs = csi if isinstance(csi, list) else [csi]
            for idx in idxs:
                start_by_idx.setdefault(int(idx), str(nid))
        if n.get("isAscendancyStart") and n.get("ascendancyName"):
            asc_start_by_name[n["ascendancyName"]] = str(nid)

    groups: "OrderedDict[str, dict]" = OrderedDict()
    for idx, c in enumerate(raw.get("classes") or []):
        start = start_by_idx.get(idx, "")
        g = groups.setdefault(start, {"start": start, "names": [], "ascendancies": []})
        name = c.get("name") or ""
        if name and name not in g["names"]:
            g["names"].append(name)
        seen = {a["name"] for a in g["ascendancies"]}
        for a in c.get("ascendancies") or []:
            aname = a.get("name") or ""
            if not aname or aname in seen:
                continue
            seen.add(aname)
            g["ascendancies"].append({
                "id": a.get("id") or "",
                "name": aname,
                "start": asc_start_by_name.get(a.get("id") or "", ""),
            })
    return [g for g in groups.values() if g["start"]]


def load_raw(version: str, force: bool) -> dict:
    """按版本缓存原始数据；版本变了或 --force 才重新下载，断网时尽量用旧缓存。"""
    cached_version = ""
    if RAW_META.exists():
        try:
            cached_version = (json.loads(RAW_META.read_text(encoding="utf-8")) or {}).get("version", "")
        except ValueError:
            cached_version = ""
    url = tree_data_url(version)
    need_download = (
        force
        or not RAW_JSON.exists()
        or RAW_JSON.stat().st_size < 100000
        or cached_version != version
    )
    if need_download:
        print(f"下载天赋树 JSON: {url}")
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=90) as r:
                RAW_JSON.write_bytes(r.read())
            RAW_META.write_text(
                json.dumps({"version": version, "url": url, "fetched_at": time.strftime("%Y-%m-%d %H:%M")},
                           ensure_ascii=False, indent=2),
                encoding="utf-8",
            )
        except Exception as e:
            if not RAW_JSON.exists():
                raise
            print(f"[警告] 下载失败（{e}），继续使用本地旧缓存；如需强刷请检查网络后加 --force")
    return json.loads(RAW_JSON.read_text(encoding="utf-8"))


def main(argv: list[str] | None = None):
    parser = argparse.ArgumentParser(description="抓取 poe2db 天赋树数据、图结构与图标图集")
    parser.add_argument("--version", default="", help="数据版本，如 1.0；不填则自动探测 poe2db 当前版本")
    parser.add_argument("--force", action="store_true", help="忽略本地缓存，强制重新下载")
    parser.add_argument("--no-detect", action="store_true", help="跳过版本探测，直接用默认版本或 --version")
    args = parser.parse_args(argv)

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    version = (args.version or "").strip() or (DEFAULT_VERSION if args.no_detect else detect_tree_version())
    raw = load_raw(version, args.force)
    raw_nodes = raw.get("nodes", {})
    groups = raw.get("groups", {})
    constants = raw.get("constants", {})
    orbit_radii = constants.get("orbitRadii", [])
    skills_per_orbit = constants.get("skillsPerOrbit", [])
    classes = raw.get("classes", [])

    asset_sizes = ensure_assets(version)
    atlas = build_atlas(raw, version)
    ATLAS_JSON.write_text(json.dumps(atlas, ensure_ascii=False), encoding="utf-8")
    icon_index = atlas["index"]

    # 1. 构建升华英文ID -> 中文名 & 职业/升华 -> 起点节点 ID 映射
    asc_en_to_cn = {}
    class_idx_to_name = {}
    class_idx_to_asc_names = {}
    for idx, c in enumerate(classes):
        cname = c.get("name", "")
        class_idx_to_name[idx] = cname
        asc_names = []
        for a in c.get("ascendancies", []):
            aname = a.get("name", "")
            aid = a.get("id", "")
            if aid and aname:
                asc_en_to_cn[aid] = aname
            if aname:
                asc_names.append(aname)
        class_idx_to_asc_names[idx] = asc_names

    class_starts: dict[str, str] = {}
    for nid, n in raw_nodes.items():
        csi = n.get("classStartIndex")
        if csi is None:
            continue
        idxs = csi if isinstance(csi, list) else [csi]
        for idx in idxs:
            cname = class_idx_to_name.get(idx)
            if cname:
                class_starts[cname] = str(nid)
            for aname in class_idx_to_asc_names.get(idx, []):
                class_starts[aname] = str(nid)

    # 2. 构建无向邻接表与边列表（跳过虚拟根节点 "root"，游戏内各大出生点中间并无节点连通）
    adj: dict[str, set[str]] = {str(nid): set() for nid in raw_nodes if str(nid) != "root"}
    edge_set: set[tuple[str, str]] = set()
    edges = []

    def add_edge(u: str, v: str, orbit: int = 0):
        if u == "root" or v == "root" or u == v or u not in adj or v not in adj:
            return
        adj[u].add(v)
        adj[v].add(u)
        pair = (u, v) if u < v else (v, u)
        if pair not in edge_set:
            edge_set.add(pair)
            edges.append({"source": pair[0], "target": pair[1], "orbit": orbit})

    for nid, n in raw_nodes.items():
        u = str(nid)
        for c in n.get("connections") or []:
            v = str(c["id"]) if isinstance(c, dict) else str(c)
            orb = int(c.get("orbit", 0)) if isinstance(c, dict) else 0
            add_edge(u, v, orb)
        for v in n.get("out") or []:
            add_edge(u, str(v), 0)
        for v in n.get("in") or []:
            add_edge(u, str(v), 0)

    # 3. 整理全部节点（过滤 [DNT-UNUSED] 仅在搜索表过滤，图结构保留连通性）
    graph_nodes = {}
    jsonl_nodes = []
    counts_by_type = OrderedDict()
    group_centers: dict[str, list[float]] = {}

    for nid, n in raw_nodes.items():
        sid = str(nid)
        if sid == "root":
            continue
        name = clean_stat(n.get("name") or "")
        stats = [cs for cs in (clean_stat(st) for st in (n.get("stats") or []) if st) if cs]
        flavour = [cs for cs in (clean_stat(fl) for fl in (n.get("flavourText") or []) if fl) if cs]
        x, y = calc_node_xy(n, groups, orbit_radii, skills_per_orbit)
        ntype = classify_node(n)
        asc_raw = n.get("ascendancyName") or ""
        asc_cn = asc_en_to_cn.get(asc_raw, asc_raw)
        neighbors = sorted(adj.get(sid, set()))
        gid = str(n.get("group", "")) if n.get("group") is not None else ""
        art = icon_art_path(n.get("icon") or "")
        if gid and gid in groups and gid not in group_centers:
            group_centers[gid] = [round(float(groups[gid].get("x", 0.0)), 2),
                                  round(float(groups[gid].get("y", 0.0)), 2)]

        node_obj = OrderedDict(
            id=sid,
            name=name,
            node_type=ntype,
            ascendancy=asc_cn,
            stats=stats,
            flavour_text=flavour,
            x=x,
            y=y,
            neighbors=neighbors,
            icon=art,
            icon_index=icon_index.get(art, -1),
            group=gid,
            orbit=int(n.get("orbit", 0) or 0),
            orbit_index=int(n.get("orbitIndex", 0) or 0),
            is_notable=bool(n.get("isNotable")),
            is_keystone=bool(n.get("isKeystone")),
            is_jewel_socket=bool(n.get("isJewelSocket")),
            # 涂油专属（DeliriumAnoint_*）节点在数据里是零邻居孤点，靠涂油而不是天赋点获得
            is_blighted=bool(n.get("isBlighted")),
            is_dnt=("[DNT" in name or "[UNUSED" in name),
        )
        graph_nodes[sid] = node_obj
        if not node_obj["is_dnt"] and (name or stats):
            jsonl_nodes.append(node_obj)
            counts_by_type[ntype] = counts_by_type.get(ntype, 0) + 1

    points = raw.get("points") or {}
    class_groups = build_class_groups(raw)
    ascendancy_starts = {
        a["name"]: a["start"]
        for g in class_groups for a in g["ascendancies"] if a.get("start")
    }

    # 写标准图结构 JSON
    graph_payload = {
        "meta": {
            "source": tree_data_url(version),
            "data_version": version,
            "generated_at": time.strftime("%Y-%m-%d %H:%M"),
            "node_count": len(graph_nodes),
            "valid_node_count": len(jsonl_nodes),
            "edge_count": len(edges),
            "counts_by_type": counts_by_type,
            "asset_bytes": asset_sizes,
        },
        "class_starts": class_starts,
        "class_groups": class_groups,
        "ascendancy_starts": ascendancy_starts,
        "points": {
            "total": int(points.get("totalPoints", 0) or 0),
            "ascendancy": int(points.get("ascendancyPoints", 0) or 0),
        },
        "constants": {
            "orbit_radii": orbit_radii,
            "skills_per_orbit": skills_per_orbit,
            "centre_inner_radius": constants.get("PSSCentreInnerRadius", 0),
        },
        "group_centers": group_centers,
        "nodes": graph_nodes,
        "edges": edges,
    }
    GRAPH_JSON.write_text(json.dumps(graph_payload, ensure_ascii=False), encoding="utf-8")

    # 写节点 JSONL
    with open(NODES_JSONL, "w", encoding="utf-8") as f:
        for obj in jsonl_nodes:
            f.write(json.dumps(obj, ensure_ascii=False) + "\n")

    print(f"天赋树图结构构建完成（数据版本 {version}）：有效节点 {len(jsonl_nodes)} / 总节点 {len(graph_nodes)}，无向边 {len(edges)} 条")
    print("按类型统计:", dict(counts_by_type))
    print(f"已映射职业/升华起点: {len(class_starts)}；职业组 {len(class_groups)}；点数 {graph_payload['points']}")
    print(f"图集索引 {len(atlas['icons'])} 个图标 / {len(atlas['frames'])} 个边框，本地图集 {asset_sizes}")
    print("提示：新赛季重跑本脚本即可；节点类型/样式映射在前端 treeKind() 里，若有新模式再补一行。")


if __name__ == "__main__":
    main()
