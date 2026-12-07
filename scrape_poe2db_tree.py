#!/usr/bin/env python3
"""
抓取 poe2db.tw/cn/passive-skill-tree/ (0.5 版本) 的完整天赋树数据与图结构。

输出到 output/passive_tree/：
  - raw_tree_cn.json        : 编年史完整原始 JSON
  - poe2_passive_graph.json : 标准无向图结构（nodes + edges + adjacency + class_starts + 精确 (x, y) 坐标）
  - poe2_passives.jsonl     : 清洗后的全部有效天赋节点（每行一条，供搜索与 AI 调用）
"""
from __future__ import annotations

import json
import math
import re
import time
import urllib.request
from collections import OrderedDict
from pathlib import Path

TREE_URL = "https://poe2db.tw/data/passive-skill-tree/0.5/data_cn.json"
ROOT = Path(__file__).resolve().parent
OUT_DIR = ROOT / "output" / "passive_tree"
RAW_JSON = OUT_DIR / "raw_tree_cn.json"
GRAPH_JSON = OUT_DIR / "poe2_passive_graph.json"
NODES_JSONL = OUT_DIR / "poe2_passives.jsonl"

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
    return re.sub(r"[ \t]+", " ", s).strip()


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


def main():
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    if not RAW_JSON.exists() or RAW_JSON.stat().st_size < 100000:
        print(f"下载天赋树 JSON: {TREE_URL}")
        req = urllib.request.Request(TREE_URL, headers={"User-Agent": UA})
        with urllib.request.urlopen(req, timeout=60) as r:
            RAW_JSON.write_bytes(r.read())

    raw = json.loads(RAW_JSON.read_text(encoding="utf-8"))
    raw_nodes = raw.get("nodes", {})
    groups = raw.get("groups", {})
    constants = raw.get("constants", {})
    orbit_radii = constants.get("orbitRadii", [])
    skills_per_orbit = constants.get("skillsPerOrbit", [])
    classes = raw.get("classes", [])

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

    # 2. 构建无向邻接表与边列表（跳过虚拟根节点 "root"，游戏内六大出生点中间并无节点连通）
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

    for nid, n in raw_nodes.items():
        sid = str(nid)
        if sid == "root":
            continue
        name = clean_stat(n.get("name") or "")
        stats = [clean_stat(st) for st in (n.get("stats") or []) if st]
        flavour = [clean_stat(fl) for fl in (n.get("flavourText") or []) if fl]
        x, y = calc_node_xy(n, groups, orbit_radii, skills_per_orbit)
        ntype = classify_node(n)
        asc_raw = n.get("ascendancyName") or ""
        asc_cn = asc_en_to_cn.get(asc_raw, asc_raw)
        neighbors = sorted(adj.get(sid, set()))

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
            icon=n.get("icon") or "",
            is_dnt=("[DNT" in name or "[UNUSED" in name),
        )
        graph_nodes[sid] = node_obj
        if not node_obj["is_dnt"] and (name or stats):
            jsonl_nodes.append(node_obj)
            counts_by_type[ntype] = counts_by_type.get(ntype, 0) + 1

    # 写标准图结构 JSON
    graph_payload = {
        "meta": {
            "source": TREE_URL,
            "generated_at": time.strftime("%Y-%m-%d %H:%M"),
            "node_count": len(graph_nodes),
            "valid_node_count": len(jsonl_nodes),
            "edge_count": len(edges),
            "counts_by_type": counts_by_type,
        },
        "class_starts": class_starts,
        "nodes": graph_nodes,
        "edges": edges,
    }
    GRAPH_JSON.write_text(json.dumps(graph_payload, ensure_ascii=False), encoding="utf-8")

    # 写节点 JSONL
    with open(NODES_JSONL, "w", encoding="utf-8") as f:
        for obj in jsonl_nodes:
            f.write(json.dumps(obj, ensure_ascii=False) + "\n")

    print(f"天赋树图结构构建完成：有效节点 {len(jsonl_nodes)} / 总节点 {len(graph_nodes)}，无向边 {len(edges)} 条")
    print("按类型统计:", dict(counts_by_type))
    print("已映射职业/升华起点:", len(class_starts))


if __name__ == "__main__":
    main()
