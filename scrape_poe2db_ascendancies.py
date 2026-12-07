#!/usr/bin/env python3
"""
抓取 poe2db.tw/cn/Ascendancy_class 全部职业与升华头像，结合天赋树图结构
output/passive_tree/poe2_passive_graph.json 构建完整的升华职业与升华分支树。

输出到 output/ascendancies/：
  - poe2_ascendancies.jsonl : 每个升华一条（含基础职业、头像、所有大小点、前置依赖、内部树边）
  - images/                 : 基础职业与升华头像图标
  - md/升华职业大全.md       : 易读 Markdown 版
"""
from __future__ import annotations

import concurrent.futures
import html
import json
import re
import time
import urllib.parse
import urllib.request
from collections import OrderedDict, deque
from pathlib import Path

BASE = "https://poe2db.tw"
PAGE_URL = BASE + "/cn/Ascendancy_class"
ROOT = Path(__file__).resolve().parent
CACHE_PAGE = ROOT / "cache" / "Ascendancy_class.html"
GRAPH_JSON = ROOT / "output" / "passive_tree" / "poe2_passive_graph.json"
OUT_DIR = ROOT / "output" / "ascendancies"
IMG_DIR = OUT_DIR / "images"
MD_DIR = OUT_DIR / "md"
OUT_JSONL = OUT_DIR / "poe2_ascendancies.jsonl"

UA = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/120.0 Safari/537.36"
)


def safe_filename(s: str) -> str:
    return re.sub(r'[\\/:*?"<>|\s]+', "_", urllib.parse.unquote(s)).strip("_") or "img"


def download_img(url: str, dest: Path) -> bool:
    if dest.exists() and dest.stat().st_size > 100:
        return True
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Referer": PAGE_URL})
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=25) as r:
                dest.write_bytes(r.read())
            return True
        except Exception:
            time.sleep(1.0 * (attempt + 1))
    return False


def main():
    CACHE_PAGE.parent.mkdir(parents=True, exist_ok=True)
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    IMG_DIR.mkdir(parents=True, exist_ok=True)
    MD_DIR.mkdir(parents=True, exist_ok=True)

    if not CACHE_PAGE.exists() or CACHE_PAGE.stat().st_size < 50000:
        req = urllib.request.Request(PAGE_URL, headers={"User-Agent": UA})
        with urllib.request.urlopen(req, timeout=60) as r:
            CACHE_PAGE.write_bytes(r.read())

    page_html = CACHE_PAGE.read_text(encoding="utf-8")
    i = page_html.find('<div id="升华试炼Classes"')
    j = page_html.find('<div id="升华试炼天赋"')
    chunk = page_html[i:j]

    # 1. 解析基础职业与升华列表
    cols = chunk.split('<div class="col"><div class="d-flex border-top rounded">')[1:]
    asc_entries = []
    img_tasks = []

    for c in cols:
        figs = re.findall(
            r'<a[^>]*href="/cn/([^"]+)"[^>]*><img[^>]*src="([^"]+)"[^>]*></a><figcaption><a[^>]*>([^<]+)</a>',
            c,
        )
        if not figs:
            continue
        base_slug, base_img, base_name = figs[0]
        base_img = html.unescape(base_img)
        b_ext = "." + urllib.parse.urlparse(base_img).path.rsplit(".", 1)[-1].lower() if "." in base_img else ".webp"
        base_img_file = f"images/{safe_filename(base_slug)}{b_ext}"
        img_tasks.append((base_img, OUT_DIR / base_img_file))

        for asc_slug, asc_img, asc_name in figs[1:]:
            asc_img = html.unescape(asc_img)
            ext = "." + urllib.parse.urlparse(asc_img).path.rsplit(".", 1)[-1].lower() if "." in asc_img else ".webp"
            img_file = f"images/{safe_filename(asc_slug)}{ext}"
            img_tasks.append((asc_img, OUT_DIR / img_file))
            asc_entries.append({
                "base_class": base_name.strip(),
                "base_class_slug": base_slug.strip(),
                "base_icon_file": base_img_file,
                "slug": asc_slug.strip(),
                "name": asc_name.strip(),
                "english_name": urllib.parse.unquote(asc_slug).replace("_", " "),
                "icon_url": asc_img,
                "icon_file": img_file,
                "url": f"{BASE}/cn/{asc_slug.strip()}",
            })

    # 2. 并发下载全部职业/升华头像
    print(f"下载 {len(img_tasks)} 张职业与升华图标...")
    with concurrent.futures.ThreadPoolExecutor(max_workers=10) as ex:
        list(ex.map(lambda t: download_img(t[0], t[1]), img_tasks))

    # 3. 结合天赋树图结构提取每个升华的内部树（起点、大小点、BFS 深度、前置依赖链、边）
    graph = json.loads(GRAPH_JSON.read_text(encoding="utf-8"))
    all_nodes = graph.get("nodes", {})

    # 按升华中文名归组节点
    by_asc: dict[str, list[dict]] = {}
    for nid, n in all_nodes.items():
        if n.get("is_dnt"):
            continue
        asc = (n.get("ascendancy") or "").strip()
        if asc and n.get("node_type") in ("升华起点", "升华天赋"):
            by_asc.setdefault(asc, []).append(n)

    records = []
    for entry in asc_entries:
        aname = entry["name"]
        anodes = by_asc.get(aname, [])
        node_ids = {n["id"] for n in anodes}
        start_node = next((n for n in anodes if n.get("node_type") == "升华起点"), None)
        start_id = start_node["id"] if start_node else ""

        # BFS 计算每个升华节点到升华起点的深度与前置路径
        depth_map: dict[str, int] = {}
        parent_map: dict[str, str | None] = {}
        if start_id:
            q = deque([start_id])
            depth_map[start_id] = 0
            parent_map[start_id] = None
            while q:
                cur = q.popleft()
                for nb in (all_nodes[cur].get("neighbors") or []):
                    if nb in node_ids and nb not in depth_map:
                        depth_map[nb] = depth_map[cur] + 1
                        parent_map[nb] = cur
                        q.append(nb)

        # 提取内部无向边
        edges = []
        seen_e = set()
        for n in anodes:
            u = n["id"]
            for v in (n.get("neighbors") or []):
                if v in node_ids:
                    pair = (u, v) if u < v else (v, u)
                    if pair not in seen_e:
                        seen_e.add(pair)
                        edges.append([pair[0], pair[1]])

        # 整理节点（区分升华大点 vs 前置小点）
        formatted_nodes = []
        for n in anodes:
            nid = n["id"]
            if nid == start_id:
                continue
            # 还原从起点到此节点的前置链（不含起点和自身）
            prereqs = []
            cur = parent_map.get(nid)
            while cur and cur != start_id:
                prereqs.append(all_nodes[cur].get("name") or cur)
                cur = parent_map.get(cur)
            prereqs.reverse()

            # 判断大点 vs 小点（在 raw_tree 里 Notable 往往名字独特且词条多，或可通过 icon/degree/stats 判断）
            is_notable = len(n.get("stats") or []) >= 1 and not (
                len(n.get("stats") or []) == 1 and re.fullmatch(r".{0,12}(提高|增加|\+)\s*\d+%?.*", (n.get("stats") or [""])[0])
                and depth_map.get(nid, 99) in (1, 3)
            )
            formatted_nodes.append(OrderedDict(
                id=nid,
                name=n.get("name", ""),
                depth=depth_map.get(nid, 0),
                is_notable=is_notable,
                prereqs=prereqs,
                stats=n.get("stats") or [],
                x=n.get("x", 0.0),
                y=n.get("y", 0.0),
            ))

        formatted_nodes.sort(key=lambda x: (x["depth"], 0 if x["is_notable"] else 1, x["name"]))
        rec = OrderedDict(
            base_class=entry["base_class"],
            base_class_slug=entry["base_class_slug"],
            base_icon_file=entry["base_icon_file"],
            slug=entry["slug"],
            name=aname,
            english_name=entry["english_name"],
            icon_file=entry["icon_file"],
            url=entry["url"],
            start_node_id=start_id,
            node_count=len(formatted_nodes),
            nodes=formatted_nodes,
            edges=edges,
        )
        records.append(rec)

    with open(OUT_JSONL, "w", encoding="utf-8") as f:
        for r in records:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")

    # 生成 Markdown 文档
    md = [
        f"# 流放之路2（PoE2）升华职业大全（共 {len(records)} 个升华）",
        "",
        f"- 数据来源：{PAGE_URL}",
        f"- 生成时间：{time.strftime('%Y-%m-%d %H:%M')}",
        "",
    ]
    for r in records:
        md.append(f"## {r['name']}（{r['base_class']} · {r['english_name']}）")
        md.append("")
        md.append(f"![{r['name']}](../{r['icon_file']})")
        md.append("")
        for n in r["nodes"]:
            pre = f"（前置：{' → '.join(n['prereqs'])}）" if n["prereqs"] else "（直连升华起点）"
            md.append(f"- **[深度 {n['depth']}] {n['name']}** {pre}")
            for st in n["stats"]:
                md.append(f"  - {st.replace(chr(10), ' / ')}")
        md.append("")
    (MD_DIR / "升华职业大全.md").write_text("\n".join(md), encoding="utf-8")

    print(f"升华职业库构建完成：共 {len(records)} 个升华，总升华节点 {sum(r['node_count'] for r in records)} 个 -> {OUT_JSONL}")


if __name__ == "__main__":
    main()
