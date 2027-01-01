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


def _add_abyssal_tree(a, ref, english):
    """The alternate Lich shares IDs with Lich. Keep it out of the base graph."""
    atlas = json.loads((GRAPH_JSON.parent / "poe2_passive_atlas.json").read_text(encoding="utf-8"))
    icons = {icon["p"]: i for i, icon in enumerate(atlas["icons"])}
    origin = ref["origin"]
    start = "23710"
    a.update(start_node_id=start, start=dict(id=start, name=a["name"], x=origin[0]+1500,
             y=origin[1]+174, icon_index=-1), edges=ref["edges"], nodes=[])
    for nid, (cn, en, stats, x, y, notable, icon, en_stats) in ref["nodes"].items():
        path = "Art/2DArt/SkillIcons/passives/" + icon
        a["nodes"].append(dict(id=nid, name=en if english else f"{en}({cn})", english_name=en,
            stats=en_stats if english else stats, x=x, y=y, is_notable=notable,
            node_type="Ascendancy" if english else "升华天赋", icon=path, icon_index=icons.get(path, -1)))
    a["node_count"] = len(a["nodes"])
    names = {n["id"]: n["name"] for n in a["nodes"]}
    paths = {start: []}
    queue = deque([start])
    while queue:
        cur = queue.popleft()
        for u, v in a["edges"]:
            if cur not in (u, v):
                continue
            nxt = v if cur == u else u
            if nxt not in paths:
                paths[nxt] = paths[cur] + [cur]
                queue.append(nxt)
    for n in a["nodes"]:
        path = paths[n["id"]]
        n.update(depth=len(path), prereqs=[names[k] for k in path[1:]])


def enrich_ascendancies(records, english=False):
    """Use 1.0 tree IDs, not translated names, to join mutually exclusive effects.

    reference_1.0.json: PoE2DB /cn/<slug> SVGs dated 2026-12-18. Origin,
    arc radius/sweep, alternate labels and the alternate Lich absent from GGG.
    Lich rows: zh, en, stats, x, y, notable, icon, translated stats.
    """
    from scrape_poe2db_tree import _load_t2s_converter, clean_stat, english_tree_path
    def read(path):
        return json.loads(path.read_text(encoding="utf-8"))

    if read(GRAPH_JSON.parent / "poe2_passive_atlas.json")["version"] != "1.0":
        raise ValueError("Update the versioned ascendancy reference before rebuilding a different tree.")
    raw = read(english_tree_path(read(GRAPH_JSON)))["nodes"]
    cn_path = GRAPH_JSON.parent / "raw_tree_cn_1.0.json"
    cn_nodes = read(cn_path)["nodes"] if cn_path.exists() else {}
    tw = read(GRAPH_JSON.parent / "raw_tree_tw_1.0.json")["nodes"]
    refs = read(OUT_DIR / "reference_1.0.json")
    path_icons = {v["p"].split("PathfinderPathofthe")[-1].split(".")[0]: i
                  for i, v in enumerate(read(GRAPH_JSON.parent / "poe2_passive_atlas.json")["icons"])
                  if "PathfinderPathofthe" in v["p"]}
    convert = _load_t2s_converter()

    def clean_cn_html_stat(s: str) -> str:
        if not s or 'class="secondary"' in s:
            return ""
        text = re.sub(r"<br\s*/?>", "\n", s)
        text = re.sub(r"<[^>]+>", "", text)
        text = html.unescape(text)
        lines = [clean_stat(ln) for ln in text.splitlines()]
        return "\n".join(ln for ln in lines if ln)

    for a in records:
        ref = refs.get(a["slug"])
        if not ref:
            continue
        a.update(origin=ref["origin"], curves=ref["curves"])
        if a["slug"] == "Abyssal_Lich":
            _add_abyssal_tree(a, ref, english)
            continue
        # 编年史将追猎者的两条出发路线单独列成子节点，界面按互斥选项展示。
        if a["slug"] == "Pathfinder" and raw.get("16433", {}).get("isMultipleChoice"):
            options = sorted(k for k in raw["16433"]["out"] if raw[k].get("isMultipleChoiceOption"))
            for source in (raw, tw, cn_nodes):
                if "16433" in source and all(k in source for k in options):
                    source["16433"]["variantEffects"] = [
                        dict(source[k], effect=int(k)) for k in options
                    ]
            a["nodes"] = [n for n in a["nodes"] if n["id"] not in options]
            a["edges"] = [[x, y] for x, y in a["edges"] if x not in options and y not in options]
            a["node_count"] = len(a["nodes"])
        for n in a["nodes"]:
            key = n["id"]
            src = raw.get(key, {})
            if key in ref["names"]:
                n["alias"] = ref["names"][key]
            if src.get("isFree"):
                n["free"] = True
            if a["slug"] == "Master_at_Arms":
                match = re.search(r"Style2Choice([123])Notable", src.get("id", ""))
                if match:
                    n["warband"] = (("Redblade", "Mutewind", "Brinerot") if english else
                                    ("红刃", "静风", "布琳洛特"))[int(match[1])-1]
                if "BlankNotable" in src.get("id", ""):
                    n["placeholder"] = True
            variants = src.get("variantEffects", [])
            if not variants:
                continue
            local_tw = {v["effect"]: v for v in tw.get(key, {}).get("variantEffects", [])}
            local_cn = {v["effect"]: v for v in cn_nodes.get(key, {}).get("variantEffects", [])}
            n["choices"] = []
            for variant in variants:
                effect = variant["effect"]
                v_tw = local_tw.get(effect) or variant
                v_cn = local_cn.get(effect)
                def clean(s):
                    return clean_stat(s if english else convert(s))
                if english:
                    stats = [clean_stat(x) for x in variant.get("stats", []) if clean_stat(x)]
                elif v_cn and v_cn.get("stats"):
                    stats = [cs for cs in (clean_cn_html_stat(x) for x in v_cn["stats"]) if cs]
                    if not stats:
                        stats = [clean(x) for x in v_tw.get("stats", []) if clean(x)]
                else:
                    stats = [clean(x) for x in v_tw.get("stats", []) if clean(x)]
                    if effect == 60964:
                        stats = ["每点怒火防止击中造成的 0.5% 生命损失，最多 50%，随后在 4 秒内失去等量生命", "怒火效果总降 30%"]
                    if effect == 14514:
                        stats = ["生命偷取可以溢出生命上限", "满血时，生命偷取总量总降 80%"]
                    if effect == 12795 and stats:
                        stats[0] = "可从魔巫的起点配置天赋"
                    if effect == 25284:
                        stats = ["若近期未偏转击中，则偏转受到的击中", "若近期没有偏转，偏转时获得一个狂怒能量球"]
                choice = dict(effect=effect, stats=stats)
                if effect_name := ref["names"].get(str(effect)):
                    choice["alias"] = effect_name
                if variant.get("grantedSkill"):
                    skill = variant["grantedSkill"] if english else (v_tw.get("grantedSkill") or variant["grantedSkill"])
                    en = variant["grantedSkill"]["typeLine"]
                    cn_skill = ""
                    if not english and v_cn:
                        for raw_st in v_cn.get("stats") or []:
                            m_gem = re.search(r'<a[^>]*class="gemitem"[^>]*>([^<]+)</a>', raw_st)
                            if m_gem:
                                cn_skill = html.unescape(m_gem.group(1)).strip()
                                break
                    cn = cn_skill or ref["skills"].get(en.replace(" ", "_"))
                    choice.update(skill=cn if cn and not english else clean(skill["typeLine"]),
                                  english_name=en, description=clean(skill.get("secDescrText", "")))
                if key == "16433":
                    sorceress = effect == 12795
                    choice.update(english_name="Path of the Sorceress" if sorceress else "Path of the Warrior",
                                  x=16647 if sorceress else 16511, y=6772 if sorceress else 6771,
                                  icon_index=path_icons["Sorceress" if sorceress else "Warrior"])
                if key == "635":
                    choice["warband"] = {19007: "Redblade" if english else "红刃",
                                         19993: "Mutewind" if english else "静风",
                                         20051: "Brinerot" if english else "布琳洛特"}[effect]
                n["choices"].append(choice)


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

    enrich_ascendancies(records)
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

    write_asc_markdown(records)


def write_asc_markdown(records):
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
            for i, v in enumerate(n.get("choices", []), 1):
                md.append(f"  - 选项 {i}：{v.get('skill') or ' / '.join(v['stats'])} {v.get('description', '')}".replace(chr(10), ' ').rstrip())
        md.append("")
    (MD_DIR / "升华职业大全.md").write_text("\n".join(md), encoding="utf-8")

    print(f"升华职业库构建完成：共 {len(records)} 个升华，总升华节点 {sum(r['node_count'] for r in records)} 个 -> {OUT_JSONL}")


def en_of_next(name: str) -> str:
    m = re.match(r"^(.*)\(([^()]*)\)$", name or "")
    return (m.group(1) if m else "").strip()


if __name__ == "__main__":
    main()
