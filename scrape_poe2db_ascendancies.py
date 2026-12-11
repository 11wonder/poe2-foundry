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
import math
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


def fetch_text(url: str, cache_file: Path, timeout: int = 45) -> str:
    if cache_file.exists() and cache_file.stat().st_size > 5000:
        return cache_file.read_text(encoding="utf-8", errors="ignore")
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Referer": PAGE_URL})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        data = r.read().decode("utf-8", "ignore")
    cache_file.parent.mkdir(parents=True, exist_ok=True)
    cache_file.write_text(data, encoding="utf-8")
    return data


def parse_page(page_html: str) -> list[dict]:
    """解析 /cn/Ascendancy_class 的升华试炼 Classes 区块：12 个职业 + 各自升华。"""
    i = page_html.find('<div id="升华试炼Classes"')
    j = page_html.find('<div id="升华试炼天赋"')
    chunk = page_html[i:j] if i >= 0 and j > i else page_html

    def figures(block: str):
        return re.findall(
            r'<a[^>]*href="/cn/([^"]+)"[^>]*><img[^>]*src="([^"]+)"[^>]*></a><figcaption><a[^>]*>([^<]+)</a>',
            block,
        )

    entries = []
    classes = []
    for col in chunk.split('<div class="col"><div class="d-flex border-top rounded">')[1:]:
        figs = figures(col)
        if not figs:
            continue
        base_slug, base_img, base_name = figs[0]
        base_slug, base_img, base_name = base_slug.strip(), html.unescape(base_img), html.unescape(base_name).strip()
        b_ext = "." + base_img.rsplit(".", 1)[-1].lower() if "." in base_img else ".webp"
        base_img_file = f"images/{safe_filename(base_slug)}{b_ext}"
        classes.append({
            "base_class": base_name,
            "base_class_slug": base_slug,
            "base_icon_url": base_img,
            "base_icon_file": base_img_file,
        })
        for asc_slug, asc_img, asc_name in figs[1:]:
            asc_slug, asc_img = asc_slug.strip(), html.unescape(asc_img)
            ext = "." + asc_img.rsplit(".", 1)[-1].lower() if "." in asc_img else ".webp"
            entries.append({
                "base_class": base_name,
                "base_class_slug": base_slug,
                "base_icon_url": base_img,
                "base_icon_file": base_img_file,
                "slug": asc_slug,
                "page_name": html.unescape(asc_name).strip(),
                "icon_url": asc_img,
                "icon_file": f"images/{safe_filename(asc_slug)}{ext}",
                "url": f"{BASE}/cn/{asc_slug}",
            })
    return classes, entries


def graph_asc_map(graph_nodes: dict) -> dict[str, str]:
    """图里的升华字段是「英文(中文)」，建立 英文小写 → 完整字段 的索引。"""
    out = {}
    for n in graph_nodes.values():
        asc = (n.get("ascendancy") or "").strip()
        if not asc:
            continue
        m = re.match(r"^(.*)\(([^()]*)\)$", asc)
        en = (m.group(1) if m else asc).strip().lower()
        out.setdefault(en, asc)
    return out


def asc_detail_art(slug: str) -> str:
    """从升华详情页抓取大立绘（BaseClassIllustrations）。"""
    cache = ROOT / "cache" / "asc_pages" / f"{safe_filename(slug)}.html"
    try:
        raw = fetch_text(f"{BASE}/cn/{slug}", cache)
    except Exception as e:
        print(f"  [art] {slug} 详情页抓取失败：{e}")
        return ""
    m = re.search(r'https://cdn\.poe2db\.tw/image/Art/2DArt/BaseClassIllustrations/[^"\s]+', raw)
    return m.group(0) if m else ""


def layout_percent(points: list[dict], aspect: float = 1.6, iterations: int = 900) -> list[dict]:
    """把真实坐标映射到 0-100 的百分比空间，并做一次防重叠松弛，避免节点挤成一坨。"""
    if not points:
        return points
    xs = [float(p["x"]) for p in points]
    ys = [float(p["y"]) for p in points]
    minx, maxx, miny, maxy = min(xs), max(xs), min(ys), max(ys)
    spanx = max(maxx - minx, 1.0)
    spany = max(maxy - miny, 1.0)
    for p in points:
        p["lx"] = 6.0 + (float(p["x"]) - minx) / spanx * 88.0
        p["ly"] = 6.0 + (maxy - float(p["y"])) / spany * 84.0

    def radius(p):
        if p.get("__start"):
            return 5.6
        return 4.9 if p.get("is_notable") else 3.5

    for _ in range(iterations):
        moved = False
        for i in range(len(points)):
            for j in range(i + 1, len(points)):
                a, b = points[i], points[j]
                ax, ay = a["lx"] * aspect, a["ly"]
                bx, by = b["lx"] * aspect, b["ly"]
                dx, dy = bx - ax, by - ay
                d = (dx * dx + dy * dy) ** 0.5
                need = (radius(a) + radius(b)) * 1.06
                if d >= need:
                    continue
                moved = True
                if d < 1e-4:
                    ang = (i * 37 + j * 71) % 360 * 3.14159265 / 180.0
                    dx, dy, d = math.cos(ang), math.sin(ang), 1.0
                push = (need - d) / 2.0
                ux, uy = dx / d, dy / d
                a["lx"] -= ux * push / aspect
                a["ly"] -= uy * push
                b["lx"] += ux * push / aspect
                b["ly"] += uy * push
        for p in points:
            p["lx"] = min(96.0, max(4.0, p["lx"]))
            p["ly"] = min(96.0, max(4.0, p["ly"]))
        if not moved:
            break
    return points


def main():
    CACHE_PAGE.parent.mkdir(parents=True, exist_ok=True)
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    IMG_DIR.mkdir(parents=True, exist_ok=True)
    MD_DIR.mkdir(parents=True, exist_ok=True)

    page_html = fetch_text(PAGE_URL, CACHE_PAGE)
    classes, entries = parse_page(page_html)
    print(f"页面解析：{len(classes)} 个职业 / {len(entries)} 个升华")

    img_tasks = []
    for c in classes:
        img_tasks.append((c["base_icon_url"], OUT_DIR / c["base_icon_file"]))
    for e in entries:
        img_tasks.append((e["icon_url"], OUT_DIR / e["icon_file"]))

    print(f"下载 {len(img_tasks)} 张职业与升华头像/立绘...")
    with concurrent.futures.ThreadPoolExecutor(max_workers=10) as ex:
        list(ex.map(lambda t: download_img(t[0], t[1]), img_tasks))

    graph = json.loads(GRAPH_JSON.read_text(encoding="utf-8"))
    all_nodes = graph.get("nodes", {})
    asc_by_en = graph_asc_map(all_nodes)

    def cn_of(asc: str) -> str:
        m = re.match(r"^(.*)\(([^()]*)\)$", asc or "")
        return (m.group(2) if m else "").strip()

    def en_of(asc: str) -> str:
        m = re.match(r"^(.*)\(([^()]*)\)$", asc or "")
        return (m.group(1) if m else asc or "").strip()

    by_asc: dict[str, list[dict]] = {}
    for nid, n in all_nodes.items():
        if n.get("is_dnt"):
            continue
        asc = (n.get("ascendancy") or "").strip()
        if asc and n.get("node_type") in ("升华起点", "升华天赋"):
            by_asc.setdefault(asc, []).append(n)

    records = []
    for entry in entries:
        en = urllib.parse.unquote(entry["slug"]).replace("_", " ").strip()
        tree_name = asc_by_en.get(en.lower(), "")
        if not tree_name:
            for cand in by_asc:
                if cn_of(cand) and cn_of(cand) == entry["page_name"]:
                    tree_name = cand
                    break
        node_list = by_asc.get(tree_name, [])
        node_ids = {n["id"] for n in node_list}
        start_node = next((n for n in node_list if n.get("node_type") == "升华起点"), None)
        start_id = start_node["id"] if start_node else ""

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

        edges = []
        seen_e = set()
        for n in node_list:
            u = n["id"]
            for v in (n.get("neighbors") or []):
                if v in node_ids:
                    pair = (u, v) if u < v else (v, u)
                    if pair not in seen_e:
                        seen_e.add(pair)
                        edges.append([pair[0], pair[1]])

        formatted_nodes = []
        for n in node_list:
            nid = n["id"]
            if nid == start_id:
                continue
            prereqs = []
            cur = parent_map.get(nid)
            while cur and cur != start_id:
                prereqs.append(all_nodes[cur].get("name") or cur)
                cur = parent_map.get(cur)
            prereqs.reverse()
            formatted_nodes.append(OrderedDict(
                id=nid,
                name=n.get("name", ""),
                english_name=en_of_next(n.get("name", "")),
                depth=depth_map.get(nid, 0),
                is_notable=bool(n.get("is_notable")),
                node_type=n.get("node_type", ""),
                icon=n.get("icon", ""),
                icon_index=n.get("icon_index", -1),
                prereqs=prereqs,
                stats=n.get("stats") or [],
                x=n.get("x", 0.0),
                y=n.get("y", 0.0),
            ))
        formatted_nodes.sort(key=lambda x: (x["depth"], 0 if x["is_notable"] else 1, x["name"]))

        layout_pts = list(formatted_nodes)
        start_pt = None
        if start_node:
            start_pt = {
                "x": start_node.get("x", 0.0),
                "y": start_node.get("y", 0.0),
                "is_notable": False,
                "__start": True,
            }
            layout_pts.append(start_pt)
        layout_pts = layout_percent(layout_pts, aspect=1.6)

        page_name = entry["page_name"]
        display_name = page_name if re.search(r"[\u4e00-\u9fff]", page_name) else (cn_of(tree_name) or page_name)
        art_url = asc_detail_art(entry["slug"])
        art_file = ""
        if art_url:
            ext = "." + art_url.rsplit(".", 1)[-1].lower() if "." in art_url else ".webp"
            art_file = f"images/{safe_filename(entry['slug'])}_art{ext}"
            download_img(art_url, OUT_DIR / art_file)

        start_info = OrderedDict()
        if start_node:
            start_info = OrderedDict(
                id=start_id,
                name=start_node.get("name", ""),
                x=start_node.get("x", 0.0),
                y=start_node.get("y", 0.0),
                lx=start_pt.get("lx", 0.0) if start_pt else 0.0,
                ly=start_pt.get("ly", 0.0) if start_pt else 0.0,
                icon=start_node.get("icon", ""),
                icon_index=start_node.get("icon_index", -1),
            )

        records.append(OrderedDict(
            base_class=entry["base_class"],
            base_class_slug=entry["base_class_slug"],
            base_icon_file=entry["base_icon_file"],
            slug=entry["slug"],
            name=display_name,
            page_name=page_name,
            english_name=en,
            icon_file=entry["icon_file"],
            art_file=art_file,
            url=entry["url"],
            tree_name=tree_name,
            start_node_id=start_id,
            start=start_info,
            node_count=len(formatted_nodes),
            nodes=formatted_nodes,
            edges=edges,
        ))

    with open(OUT_JSONL, "w", encoding="utf-8") as f:
        for r in records:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")

    # 清理已下架升华的残留图标
    used = set()
    for c in classes:
        used.add(Path(c["base_icon_file"]).name)
    for r in records:
        for key in ("icon_file", "base_icon_file", "art_file"):
            if r.get(key):
                used.add(Path(r[key]).name)
    for stale in IMG_DIR.glob("*"):
        if stale.is_file() and stale.name not in used:
            stale.unlink()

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
        if r.get("art_file"):
            md.append(f"![{r['name']}](../{r['art_file']})")
            md.append("")
        for n in r["nodes"]:
            pre = f"（前置：{' → '.join(n['prereqs'])}）" if n["prereqs"] else "（直连升华起点）"
            md.append(f"- **[深度 {n['depth']}] {n['name']}** {pre}")
            for st in n["stats"]:
                md.append(f"  - {st.replace(chr(10), ' / ')}")
        md.append("")
    (MD_DIR / "升华职业大全.md").write_text("\n".join(md), encoding="utf-8")

    print(f"升华职业库构建完成：共 {len(records)} 个升华，总升华节点 {sum(r['node_count'] for r in records)} 个 -> {OUT_JSONL}")


def en_of_next(name: str) -> str:
    m = re.match(r"^(.*)\(([^()]*)\)$", name or "")
    return (m.group(1) if m else "").strip()


if __name__ == "__main__":
    main()
