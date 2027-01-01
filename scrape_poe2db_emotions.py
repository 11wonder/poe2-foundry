#!/usr/bin/env python3
"""
抓取 poe2db.tw/cn/Liquid_Emotions 的全部液化情感（27 种）与涂油天赋配方（939 普通核心 + 18 涂油专属核心）。

输出到 output/liquid_emotions/：
  - poe2_emotions.jsonl : 27 种液化情感物品及其引路石/地图附魔效果、图标
  - poe2_anoints.jsonl  : 957 条项链涂油配方（天赋名、是否仅涂油专属、3 瓶液化情感配方、完整天赋效果）
  - images/             : 27 张液化情感图标
  - md/液化情感涂油配方.md
"""
from __future__ import annotations

import concurrent.futures
import html
import json
import re
import time
import urllib.parse
import urllib.request
from collections import OrderedDict
from pathlib import Path

BASE = "https://poe2db.tw"
PAGE_URL = BASE + "/cn/Liquid_Emotions"
ROOT = Path(__file__).resolve().parent
CACHE_PAGE = ROOT / "cache" / "Liquid_Emotions.html"
OUT_DIR = ROOT / "output" / "liquid_emotions"
IMG_DIR = OUT_DIR / "images"
MD_DIR = OUT_DIR / "md"
EMOTIONS_JSONL = OUT_DIR / "poe2_emotions.jsonl"
ANOINTS_JSONL = OUT_DIR / "poe2_anoints.jsonl"
OVERLAY_FILE = OUT_DIR / "cn_overlay.json"

UA = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/120.0 Safari/537.36"
)


def clean_inline(s: str | None) -> str:
    if not s:
        return ""
    s = re.sub(r"<br\s*/?>", " / ", s)
    s = re.sub(r"<[^>]+>", "", s)
    s = html.unescape(s)
    return re.sub(r"\s+", " ", s).strip()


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


def split_tabs(page_html: str) -> dict[str, str]:
    starts = [(m.start(), m.group(1)) for m in re.finditer(r'<div id="([^"]+)" class="tab-pane', page_html)]
    tabs = {}
    for idx, (st, tid) in enumerate(starts):
        ed = starts[idx + 1][0] if idx + 1 < len(starts) else len(page_html)
        tabs[tid] = page_html[st:ed]
    return tabs


def main():
    CACHE_PAGE.parent.mkdir(parents=True, exist_ok=True)
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    IMG_DIR.mkdir(parents=True, exist_ok=True)
    MD_DIR.mkdir(parents=True, exist_ok=True)

    if not CACHE_PAGE.exists() or CACHE_PAGE.stat().st_size < 100000:
        req = urllib.request.Request(PAGE_URL, headers={"User-Agent": UA})
        with urllib.request.urlopen(req, timeout=60) as r:
            CACHE_PAGE.write_bytes(r.read())

    page_html = CACHE_PAGE.read_text(encoding="utf-8")
    tabs = split_tabs(page_html)

    # 1. 解析 27 种液化情感物品
    emotions = []
    slug_to_full_name = {}
    img_tasks = []
    chunk_items = tabs.get("Liquid物品", "")
    for card in chunk_items.split('<div class="col"><div class="d-flex border-top rounded">')[1:]:
        m_a = re.search(r'<a[^>]*href="([^"]+)"[^>]*><img[^>]*src="([^"]+)"[^>]*>([^<]+)</a>', card)
        if not m_a:
            m_href = re.search(r'<a[^>]*href="([^"]+)"', card)
            m_img = re.search(r'<img[^>]*src="([^"]+)"', card)
            m_name = re.search(r'height="16"\s*/>([^<]+)</a>', card)
            if not (m_href and m_name):
                continue
            slug = m_href.group(1).rsplit("/", 1)[-1]
            img_url = html.unescape(m_img.group(1)) if m_img else ""
            name = clean_inline(m_name.group(1))
        else:
            slug = m_a.group(1).rsplit("/", 1)[-1]
            img_url = html.unescape(m_a.group(2))
            name = clean_inline(m_a.group(3))

        props = [clean_inline(x) for x in re.findall(r'<div class="property">(.*?)</div>', card, re.S)]
        enchants = [clean_inline(x) for x in re.findall(r'<div class="enchantMod">(.*?)</div>', card, re.S)]
        explicits = [clean_inline(x) for x in re.findall(r'<div class="explicitMod">(.*?)</div>', card, re.S)]
        ext = "." + urllib.parse.urlparse(img_url).path.rsplit(".", 1)[-1].lower() if "." in img_url else ".webp"
        img_file = f"images/{safe_filename(slug)}{ext}" if img_url else ""
        if img_url and img_file:
            img_tasks.append((img_url, OUT_DIR / img_file))
        slug_to_full_name[slug] = name
        emotions.append(OrderedDict(
            slug=slug,
            name=name,
            english_name=urllib.parse.unquote(slug).replace("_", " "),
            properties=[p for p in props if p],
            effects=[e for e in enchants + explicits if e],
            url=f"{BASE}/cn/{slug}",
            icon_url=img_url,
            icon_file=img_file,
        ))

    print(f"下载 {len(img_tasks)} 张液化情感图标...")
    with concurrent.futures.ThreadPoolExecutor(max_workers=10) as ex:
        list(ex.map(lambda t: download_img(t[0], t[1]), img_tasks))

    # 2. 解析全部涂油天赋配方（先扫涂油专属 18 条，再扫全部 939 条，保证 anoint_only 标记准确）
    anoints = []
    seen_slugs = set()
    for tid, is_only in [("液化情感OnlyPassives", True), ("液化情感Passives", False)]:
        chunk = tabs.get(tid, "")
        for card in chunk.split('<div class="col"><div class="d-flex border-top rounded">')[1:]:
            m_name = re.search(r'<a class="PassiveSkills"[^>]*href="([^"]+)"[^>]*>([^<]+)</a>', card)
            if not m_name:
                continue
            slug = m_name.group(1).rsplit("/", 1)[-1]
            name = clean_inline(m_name.group(2))
            if slug in seen_slugs:
                continue
            seen_slugs.add(slug)

            # 提取 3 瓶液化情感
            emo_matches = re.findall(r'<a class="BlightCraftingItems"[^>]*href="([^"]+)"[^>]*>([^<]+)</a>', card)
            emo_slugs = [h.rsplit("/", 1)[-1] for h, _ in emo_matches]
            emo_short = [clean_inline(n) for _, n in emo_matches]
            emo_full = [slug_to_full_name.get(es, sh) for es, sh in zip(emo_slugs, emo_short)]

            stats = [clean_inline(x) for x in re.findall(r'<div class="implicitMod">(.*?)</div>', card, re.S)]
            stats = [st for st in stats if st]

            stats = [st for st in stats if not re.search(r"\[\s*-?\d+\s*\]$", st)]

            anoints.append(OrderedDict(
                slug=slug,
                name=name,
                english_name=urllib.parse.unquote(slug).replace("_", " "),
                anoint_only=is_only,
                emotion_slugs=emo_slugs,
                emotions_short=emo_short,
                emotions_full=emo_full,
                recipe_str=" + ".join(emo_full),
                stats=stats,
                url=f"{BASE}/cn/{slug}",
            ))

    # 套用中文译制表（仅作官网仍缺中文名称/词条时的兜底，不覆盖官网已有的国服官译）
    if OVERLAY_FILE.exists():
        overlay = json.loads(OVERLAY_FILE.read_text(encoding="utf-8"))
        names_map = overlay.get("names") or {}
        stats_map = overlay.get("stats") or {}
        fixed = 0
        for a in anoints:
            if names_map.get(a["slug"]) and not re.search(r"[\u4e00-\u9fff]", a.get("name") or ""):
                a["name"] = names_map[a["slug"]]
                fixed += 1
            if stats_map.get(a["slug"]) is not None and (
                not a.get("stats")
                or not any(re.search(r"[\u4e00-\u9fff]", st) for st in a["stats"])
            ):
                a["stats"] = list(stats_map[a["slug"]])
                fixed += 1
        print(f"已套用中文译制表兜底：{fixed} 处")

    with open(EMOTIONS_JSONL, "w", encoding="utf-8") as f:
        for e in emotions:
            f.write(json.dumps(e, ensure_ascii=False) + "\n")

    with open(ANOINTS_JSONL, "w", encoding="utf-8") as f:
        for a in anoints:
            f.write(json.dumps(a, ensure_ascii=False) + "\n")

    # 写 Markdown 摘要
    md = [
        f"# 流放之路2（PoE2）液化情感与涂油配方（共 {len(anoints)} 条）",
        "",
        f"- 数据来源：{PAGE_URL}",
        f"- 液化情感种类：{len(emotions)} 种",
        f"- 普通核心天赋配方：{sum(1 for a in anoints if not a['anoint_only'])} 条",
        f"- 涂油专属天赋配方：{sum(1 for a in anoints if a['anoint_only'])} 条",
        "",
        "## 涂油专属核心天赋（仅能通过液化情感涂油获得）",
        "",
    ]
    for a in anoints:
        if a["anoint_only"]:
            md.append(f"- **{a['name']}** | 配方：`{a['recipe_str']}` | {' / '.join(a['stats'])}")
    (MD_DIR / "液化情感涂油配方.md").write_text("\n".join(md) + "\n", encoding="utf-8")

    print(f"完成：液化情感 {len(emotions)} 种，涂油配方 {len(anoints)} 条（含涂油专属 {sum(1 for a in anoints if a['anoint_only'])} 条）")


if __name__ == "__main__":
    main()
