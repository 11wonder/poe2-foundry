#!/usr/bin/env python3
"""
抓取 poe2db.tw/cn/Unique_item 的全部传奇装备数据与图片。

用法:
  python3 scrape_poe2db_uniques.py fetch   # 下载页面与全部装备图片（需要联网）
  python3 scrape_poe2db_uniques.py build   # 解析缓存，生成 JSONL 和 Markdown
"""
from __future__ import annotations

import concurrent.futures
import html
import json
import re
import sys
import time
import urllib.parse
import urllib.request
from collections import OrderedDict
from pathlib import Path

BASE = "https://poe2db.tw"
PAGE_URL = BASE + "/cn/Unique_item"
ROOT = Path(__file__).resolve().parent
CACHE_FILE = ROOT / "cache" / "Unique_item.html"
OUT_DIR = ROOT / "output" / "uniques"
IMG_DIR = OUT_DIR / "images"
MD_DIR = OUT_DIR / "md"

UA = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/120.0 Safari/537.36"
)

TABS = [
    ("武器传奇", "武器传奇"),
    ("护甲传奇", "护甲传奇"),
    ("其他传奇", "其他传奇"),
]


def clean(s: str | None) -> str:
    if not s:
        return ""
    s = re.sub(r"<br\s*/?>", " / ", s)
    s = re.sub(r"<[^>]+>", "", s)
    s = html.unescape(s)
    return re.sub(r"\s+", " ", s).strip()


def safe_filename(s: str) -> str:
    s = urllib.parse.unquote(s)
    return re.sub(r'[\\/:*?"<>|\s]+', "_", s).strip("_") or "unknown"


def http_get_bytes(url: str, timeout: int = 30) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Referer": PAGE_URL})
    last_err = None
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.read()
        except Exception as e:
            last_err = e
            time.sleep(1.5 * (attempt + 1))
    raise RuntimeError(f"下载失败 {url}: {last_err}")


def split_tabs(page_html: str) -> dict[str, str]:
    starts = [(m.start(), m.group(1)) for m in re.finditer(r'<div id="([^"]+)" class="tab-pane', page_html)]
    res = {}
    for idx, (st, tid) in enumerate(starts):
        ed = starts[idx + 1][0] if idx + 1 < len(starts) else len(page_html)
        res[tid] = page_html[st:ed]
    return res


def parse_cultivated(chunk: str) -> dict[str, list[str]]:
    """解析 CultivatedUniques 标签页，返回 {slug: [mutated_mod, ...]}"""
    out: dict[str, list[str]] = {}
    cards = chunk.split('<div class="col"><div class="d-flex border-top rounded">')[1:]
    for card in cards:
        m_href = re.search(r'href="([^"]+)"', card)
        if not m_href:
            continue
        slug = m_href.group(1).rsplit("/", 1)[-1]
        mods = [clean(x) for x in re.findall(r'<div class="poe2 mutatedMod">(.*?)</div></div>', card, re.S)]
        mods = [m for m in mods if m]
        if mods:
            out.setdefault(slug, []).extend(mods)
    return out


def parse_unique_cards(tab_label: str, chunk: str, cultivated_map: dict[str, list[str]]) -> list[dict]:
    items = []
    cards = chunk.split('<div class="col"><div class="d-flex border-top rounded">')[1:]
    for idx, card in enumerate(cards):
        # 截断到当前 card 的末尾（避免最后一个 card 吞掉页脚）
        if idx == len(cards) - 1:
            end_pos = card.find('</div></div></div></div>')
            if end_pos > 0:
                card = card[:end_pos + 18]

        # 图片与链接
        m_img = re.search(r'<div class="flex-shrink-0">(.*?)</div>\s*<div class="flex-grow-1', card, re.S)
        left = m_img.group(1) if m_img else ""
        img_url_m = re.search(r'src="([^"]+)"', left)
        img_url = html.unescape(img_url_m.group(1)) if img_url_m else ""

        right_pos = card.find('<div class="flex-grow-1')
        right = card[right_pos:] if right_pos >= 0 else card

        href_m = re.search(r'href="([^"]+)"', right) or re.search(r'href="([^"]+)"', left)
        raw_href = href_m.group(1) if href_m else ""
        slug = raw_href.rsplit("/", 1)[-1]
        item_url = f"{BASE}/cn/{slug}" if slug else PAGE_URL

        # 名称与底子名
        name_m = re.search(r'<span class="uniqueName">(.*?)</span>', right, re.S)
        if name_m:
            name = clean(name_m.group(1))
        else:
            # 预告/新传奇格式：<div class="UniqueItem"><a class="UniqueItem" ...>名称</a>
            alt_m = re.search(r'<div class="UniqueItem">\s*<a[^>]*>(.*?)</a>', right, re.S)
            name = clean(alt_m.group(1)) if alt_m else slug

        base_m = re.search(r'<span class="uniqueTypeLine">(.*?)</span>', right, re.S)
        base_type = clean(base_m.group(1)) if base_m else ""

        # 装备子分类（紧跟标题 div 之后的纯 <div>法杖</div>，或 <div class="property"> 中的第一行）
        item_class = ""
        cls_m = re.search(r'</a></div>\s*<div>([^<]+)</div>', right)
        if cls_m:
            item_class = clean(cls_m.group(1))

        properties = [clean(x) for x in re.findall(r'<div class="property">(.*?)</div>', right, re.S)]
        properties = [p for p in properties if p]
        if not item_class and properties:
            item_class = properties[0]

        req_m = re.search(r'<div class="requirements">(.*?)</div>', right, re.S)
        requirements = clean(req_m.group(1)) if req_m else ""

        implicit_mods = [clean(x) for x in re.findall(r'<div class="implicitMod">(.*?)</div>', right, re.S)]
        explicit_mods = [clean(x) for x in re.findall(r'<div class="explicitMod">(.*?)</div>', right, re.S)]
        corrupted = '<div class="corrupted">' in right

        # 计算本地图片文件名
        ext = ".webp"
        if img_url:
            path_part = urllib.parse.urlparse(img_url).path
            if "." in path_part.rsplit("/", 1)[-1]:
                ext = "." + path_part.rsplit(".", 1)[-1].lower()
        img_filename = f"{safe_filename(slug or name)}{ext}" if img_url else ""

        items.append(OrderedDict(
            tab=tab_label,
            slug=slug,
            name=name,
            base_type=base_type,
            item_class=item_class,
            requirements=requirements,
            properties=properties,
            implicit_mods=[m for m in implicit_mods if m],
            explicit_mods=[m for m in explicit_mods if m],
            cultivated_mods=cultivated_map.get(slug, []),
            corrupted=corrupted,
            url=item_url,
            image_url=img_url,
            image_file=f"images/{img_filename}" if img_filename else "",
        ))
    return items


def parse_all(page_html: str) -> list[dict]:
    tabs = split_tabs(page_html)
    cultivated_map = parse_cultivated(tabs.get("CultivatedUniques", ""))
    all_items = []
    for tid, label in TABS:
        chunk = tabs.get(tid, "")
        if not chunk:
            continue
        all_items.extend(parse_unique_cards(label, chunk, cultivated_map))
    return all_items


def cmd_fetch():
    CACHE_FILE.parent.mkdir(parents=True, exist_ok=True)
    IMG_DIR.mkdir(parents=True, exist_ok=True)

    print(f"获取页面: {PAGE_URL}")
    page_bytes = http_get_bytes(PAGE_URL, timeout=60)
    CACHE_FILE.write_bytes(page_bytes)
    page_html = page_bytes.decode("utf-8")

    items = parse_all(page_html)
    # 去重待下载的图片列表
    tasks: dict[str, str] = {}
    for it in items:
        if it["image_url"] and it["image_file"]:
            fname = Path(it["image_file"]).name
            tasks[fname] = it["image_url"]

    print(f"共解析 {len(items)} 件传奇装备，需要检查/下载 {len(tasks)} 张图片...")

    ok, skipped, failed = 0, 0, []

    def download_one(fname: str, url: str):
        dest = IMG_DIR / fname
        if dest.exists() and dest.stat().st_size > 100:
            return ("skip", fname, None)
        try:
            data = http_get_bytes(url, timeout=30)
            dest.write_bytes(data)
            return ("ok", fname, None)
        except Exception as e:
            return ("fail", fname, f"{url} -> {e}")

    with concurrent.futures.ThreadPoolExecutor(max_workers=10) as ex:
        futs = [ex.submit(download_one, fn, u) for fn, u in tasks.items()]
        for i, fut in enumerate(concurrent.futures.as_completed(futs), 1):
            status, fname, err = fut.result()
            if status == "ok":
                ok += 1
            elif status == "skip":
                skipped += 1
            else:
                failed.append((fname, err))
            if i % 50 == 0 or i == len(futs):
                print(f"  图片进度: {i}/{len(futs)} (新下载 {ok}, 已缓存 {skipped}, 失败 {len(failed)})")

    if failed:
        print("以下图片下载失败：")
        for fn, err in failed[:20]:
            print(f"  - {fn}: {err}")


def cmd_build():
    if not CACHE_FILE.exists():
        raise FileNotFoundError(f"请先运行 fetch：{CACHE_FILE}")
    page_html = CACHE_FILE.read_text(encoding="utf-8")
    items = parse_all(page_html)

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    MD_DIR.mkdir(parents=True, exist_ok=True)

    # 检查图片实际存在情况
    img_ok = 0
    for it in items:
        if it["image_file"]:
            if (OUT_DIR / it["image_file"]).exists():
                img_ok += 1
            else:
                it["image_downloaded"] = False

    # 写 JSONL
    jsonl_path = OUT_DIR / "poe2_uniques.jsonl"
    with open(jsonl_path, "w", encoding="utf-8") as f:
        for it in items:
            f.write(json.dumps(it, ensure_ascii=False) + "\n")

    # 按标签页分别写 Markdown
    by_tab: OrderedDict[str, list[dict]] = OrderedDict()
    for it in items:
        by_tab.setdefault(it["tab"], []).append(it)

    for tab, t_items in by_tab.items():
        lines = [
            f"# 流放之路2 {tab}（共 {len(t_items)} 件）",
            "",
            f"数据来源：{PAGE_URL}",
            "",
        ]
        for it in t_items:
            title = f"{it['name']}（{it['base_type']}）" if it["base_type"] else it["name"]
            lines.append(f"## {title}")
            lines.append("")
            if it["image_file"] and (OUT_DIR / it["image_file"]).exists():
                lines.append(f"![{it['name']}](../{it['image_file']})")
                lines.append("")
            meta = []
            if it["item_class"]:
                meta.append(f"类型：{it['item_class']}")
            if it["requirements"]:
                meta.append(it["requirements"])
            if it["corrupted"]:
                meta.append("已腐化")
            meta.append(f"[编年史页面]({it['url']})")
            lines.append("- " + " | ".join(meta))
            if it["properties"]:
                lines.append("- 属性：" + " / ".join(it["properties"]))
            if it["implicit_mods"]:
                lines.append("- **固有词缀**：")
                for m in it["implicit_mods"]:
                    lines.append(f"  - {m}")
            if it["explicit_mods"]:
                lines.append("- **传奇词缀**：")
                for m in it["explicit_mods"]:
                    lines.append(f"  - {m}")
            if it["cultivated_mods"]:
                lines.append("- **Cultivated 变异词缀池**：")
                for m in it["cultivated_mods"]:
                    lines.append(f"  - {m}")
            lines.append("")
        (MD_DIR / f"{tab}.md").write_text("\n".join(lines), encoding="utf-8")

    # 写索引 README
    readme = [
        "# 流放之路2（PoE2）传奇装备数据集",
        "",
        f"- 数据来源：{PAGE_URL}",
        f"- 生成时间：{time.strftime('%Y-%m-%d %H:%M')}",
        f"- 传奇装备总数：{len(items)} 件（图片已下载 {img_ok} 张）",
        "- 结构化数据：`poe2_uniques.jsonl`",
        "- 图片目录：`images/`",
        "",
        "| 分类 | 数量 | Markdown 文件 |",
        "|---|---|---|",
    ]
    for tab, t_items in by_tab.items():
        readme.append(f"| {tab} | {len(t_items)} | md/{tab}.md |")
    (OUT_DIR / "README.md").write_text("\n".join(readme) + "\n", encoding="utf-8")

    print(f"构建完成：{len(items)} 件传奇装备，图片就绪 {img_ok} 张 -> {OUT_DIR}")


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else ""
    if cmd == "fetch":
        cmd_fetch()
    elif cmd == "build":
        cmd_build()
    else:
        print(__doc__)
