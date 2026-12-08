#!/usr/bin/env python3
"""
PoE2 常规工艺物品爬虫（零第三方依赖，Python 3.9+ 标准库）
数据来源：https://poe2db.tw/cn/Crafting（提升稀有度 / 强化或移除词缀 / 亵渎）
功能：
  - 提取页面表格中全部常规工艺通货、预兆、亵渎骨头等
  - 并发抓取每件工艺品的官方 data-hover 完整游戏内描述
  - 并发缓存所有工艺品图标至 output/crafting/images/
输出：
  - output/crafting/poe2_crafting.jsonl
  - output/crafting/poe2_crafting.md
"""
from __future__ import annotations

import concurrent.futures
import html as html_lib
import json
import re
import time
import urllib.request
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent
OUT_DIR = ROOT / "output" / "crafting"
IMG_DIR = OUT_DIR / "images"
JSONL_PATH = OUT_DIR / "poe2_crafting.jsonl"
MD_PATH = OUT_DIR / "poe2_crafting.md"

CRAFTING_URL = "https://poe2db.tw/cn/Crafting"
HEADERS = {
    "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
                  "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
    "Referer": "https://poe2db.tw/",
    "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
}


def fetch_text(url: str, timeout: int = 20) -> str:
    for attempt in range(3):
        try:
            req = urllib.request.Request(url, headers=HEADERS)
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return resp.read().decode("utf-8", errors="ignore")
        except Exception:
            time.sleep(0.5 + attempt)
    return ""


def strip_tags(s: str) -> str:
    s = re.sub(r"<br\s*/?>", "\n", s, flags=re.I)
    s = re.sub(r"<[^>]+>", "", s)
    s = html_lib.unescape(s)
    lines = [re.sub(r"[ \t\r]+", " ", ln).strip() for ln in s.splitlines()]
    return "\n".join(ln for ln in lines if ln).strip()


def parse_hover_detail(hover_html: str) -> dict[str, Any]:
    """从官方 data-hover HTML 中提取完整描述、堆叠上限、效果词条。"""
    if not hover_html:
        return {"properties": [], "explicit_mods": [], "description": ""}

    def extract_cls(cls_name: str) -> list[str]:
        out: list[str] = []
        for m in re.finditer(rf'<div\s+class="[^"]*\b{cls_name}\b[^"]*"[^>]*>(.*?)</div>', hover_html, flags=re.S):
            t = strip_tags(m.group(1))
            if t:
                out.append(t)
        return out

    props = extract_cls("property")
    exps = extract_cls("explicitMod")
    desc = "\n".join(extract_cls("descrText")).strip()
    return {
        "properties": props,
        "explicit_mods": exps,
        "description": desc,
    }


def url_to_fname(url: str, slug: str) -> str:
    if not url:
        return ""
    part = url.split("/Art/2DItems/")[-1] if "/Art/2DItems/" in url else url.split("/")[-1]
    fn = re.sub(r"[^a-zA-Z0-9_.-]+", "_", part)
    return fn or f"{slug}.webp"


def download_icon(url: str, dest: Path) -> bool:
    if not url:
        return False
    if dest.exists() and dest.stat().st_size > 100:
        return True
    for attempt in range(3):
        try:
            req = urllib.request.Request(url, headers=HEADERS)
            with urllib.request.urlopen(req, timeout=20) as resp:
                dest.write_bytes(resp.read())
            return True
        except Exception:
            time.sleep(0.5 + attempt)
    return False


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    IMG_DIR.mkdir(parents=True, exist_ok=True)
    t0 = time.time()

    page = fetch_text(CRAFTING_URL, timeout=25)
    if not page:
        raise RuntimeError(f"无法获取 {CRAFTING_URL}")

    s = page.find('<div id="markContent">')
    e = page.find("</div>\n    </div>\n</div>", s)
    content = page[s:e] if (s != -1 and e != -1) else page[s:]

    items: list[dict[str, Any]] = []
    seen_slugs: set[str] = set()
    cur_cat = "常规工艺"

    parts = re.split(r"(<h[1-6][^>]*>.*?</h[1-6]>)", content, flags=re.S)
    for part in parts:
        hm = re.match(r"<h([1-6])[^>]*>(.*?)</h\1>", part, flags=re.S)
        if hm:
            lvl = int(hm.group(1))
            htxt = strip_tags(hm.group(2))
            if lvl >= 3 and htxt:
                cur_cat = htxt
            continue

        for tr_m in re.finditer(r"<tr>(.*?)</tr>", part, flags=re.S):
            tds = re.findall(r"<td[^>]*>(.*?)</td>", tr_m.group(1), flags=re.S)
            if len(tds) < 3:
                continue
            col_items, col_limit, col_effect = tds[0], tds[1], tds[2]
            restriction = strip_tags(col_limit)
            summary_effect = strip_tags(col_effect)

            # 1. 提取主列（通货 / 亵渎骨头）
            row_orb_names: list[str] = []
            for am in re.finditer(
                r'<a[^>]*class="([^"]*)"[^>]*data-hover="([^"]*)"[^>]*href="([^"]+)"[^>]*>(.*?)</a>',
                col_items,
                flags=re.S,
            ):
                cls, hover_url, href, inner = am.group(1), am.group(2), am.group(3), am.group(4)
                slug = href.split("/")[-1].strip()
                name = strip_tags(inner)
                if not name or not slug:
                    continue
                row_orb_names.append(name)
                if slug in seen_slugs:
                    continue
                seen_slugs.add(slug)
                img_m = re.search(r'<img[^>]+src="([^"]+)"', inner)
                img_url = img_m.group(1).strip() if img_m else ""
                img_fn = url_to_fname(img_url, slug)
                items.append({
                    "name": name,
                    "name_en": slug.replace("_", " "),
                    "slug": slug,
                    "category": cur_cat,
                    "restriction": restriction,
                    "summary_effect": summary_effect,
                    "item_class": cls.strip(),
                    "url": f"https://poe2db.tw/cn/{slug}",
                    "hover_url": hover_url,
                    "image_url": img_url,
                    "image_file": f"output/crafting/images/{img_fn}" if img_fn else "",
                    "properties": [],
                    "explicit_mods": [],
                    "description": "",
                })

            # 2. 提取该行其余列中配套的工艺预兆（Omen 等）
            paired_with = " / ".join(row_orb_names[:3])
            rest_cols_html = " ".join(tds[2:])
            for am in re.finditer(
                r'<a[^>]*class="([^"]*)"[^>]*data-hover="([^"]*)"[^>]*href="([^"]+)"[^>]*>(.*?)</a>',
                rest_cols_html,
                flags=re.S,
            ):
                cls, hover_url, href, inner = am.group(1), am.group(2), am.group(3), am.group(4)
                slug = href.split("/")[-1].strip()
                name = strip_tags(inner)
                if not name or not slug or slug in seen_slugs:
                    continue
                seen_slugs.add(slug)
                img_m = re.search(r'<img[^>]+src="([^"]+)"', inner)
                img_url = img_m.group(1).strip() if img_m else ""
                img_fn = url_to_fname(img_url, slug)
                items.append({
                    "name": name,
                    "name_en": slug.replace("_", " "),
                    "slug": slug,
                    "category": "工艺预兆" if "Omen" in cls or "预兆" in name else cur_cat,
                    "restriction": f"配合 {paired_with}" if paired_with else restriction,
                    "summary_effect": f"{cur_cat}配套预兆（用于 {paired_with}）" if paired_with else summary_effect,
                    "item_class": cls.strip(),
                    "url": f"https://poe2db.tw/cn/{slug}",
                    "hover_url": hover_url,
                    "image_url": img_url,
                    "image_file": f"output/crafting/images/{img_fn}" if img_fn else "",
                    "properties": [],
                    "explicit_mods": [],
                    "description": "",
                })

        # 3. 兜底提取表格外（如 <ul><li> 列表）的配套预兆或工艺物品
        for am in re.finditer(
            r'<a[^>]*class="([^"]*)"[^>]*data-hover="([^"]*)"[^>]*href="([^"]+)"[^>]*>(.*?)</a>',
            part,
            flags=re.S,
        ):
            cls, hover_url, href, inner = am.group(1), am.group(2), am.group(3), am.group(4)
            slug = href.split("/")[-1].strip()
            name = strip_tags(inner)
            if not name or not slug or slug in seen_slugs:
                continue
            seen_slugs.add(slug)
            img_m = re.search(r'<img[^>]+src="([^"]+)"', inner)
            img_url = img_m.group(1).strip() if img_m else ""
            img_fn = url_to_fname(img_url, slug)
            items.append({
                "name": name,
                "name_en": slug.replace("_", " "),
                "slug": slug,
                "category": "工艺预兆" if ("Omen" in cls or "预兆" in name) else cur_cat,
                "restriction": f"{cur_cat}配套",
                "summary_effect": f"{cur_cat}相关工艺预兆",
                "item_class": cls.strip(),
                "url": f"https://poe2db.tw/cn/{slug}",
                "hover_url": hover_url,
                "image_url": img_url,
                "image_file": f"output/crafting/images/{img_fn}" if img_fn else "",
                "properties": [],
                "explicit_mods": [],
                "description": "",
            })

    print(f"从 /cn/Crafting 解析出 {len(items)} 件常规工艺物品，开始并发抓取官方详情与图标…")

    def enrich(it: dict[str, Any]) -> dict[str, Any]:
        hurl = it.get("hover_url") or ""
        if hurl.startswith("http"):
            hhtml = fetch_text(hurl)
            detail = parse_hover_detail(hhtml)
            it["properties"] = detail["properties"]
            it["explicit_mods"] = detail["explicit_mods"]
            it["description"] = detail["description"]
            if not it.get("image_url") and hhtml:
                im = re.search(r'<img[^>]+src="(https://cdn\.poe2db\.tw/image/[^"]+)"', hhtml)
                if im:
                    it["image_url"] = im.group(1).strip()
                    img_fn = url_to_fname(it["image_url"], it["slug"])
                    it["image_file"] = f"output/crafting/images/{img_fn}" if img_fn else ""
        if it.get("image_url") and it.get("image_file"):
            download_icon(it["image_url"], ROOT / it["image_file"])
        return it

    with concurrent.futures.ThreadPoolExecutor(max_workers=12) as ex:
        items = list(ex.map(enrich, items))

    with JSONL_PATH.open("w", encoding="utf-8") as f:
        for it in items:
            f.write(json.dumps(it, ensure_ascii=False) + "\n")

    # 写出 Markdown 总览
    lines = [
        "# PoE2 常规工艺物品大全",
        "",
        f"- 共收录 **{len(items)}** 件常规工艺物品 | 来源：`{CRAFTING_URL}`",
        "",
    ]
    by_cat: dict[str, list[dict[str, Any]]] = {}
    for it in items:
        by_cat.setdefault(it["category"], []).append(it)
    for cat, lst in by_cat.items():
        lines.append(f"## {cat}（{len(lst)} 件）")
        lines.append("")
        lines.append("| 工艺物品 | 限制 | 简要效果 | 官方完整说明 |")
        lines.append("| :--- | :--- | :--- | :--- |")
        for it in lst:
            full_desc = "；".join(it["explicit_mods"] + ([it["description"]] if it["description"] else []))
            full_desc = full_desc.replace("|", "\\|").replace("\n", " ") or "-"
            se = it["summary_effect"].replace("|", "\\|").replace("\n", " ")
            lines.append(f"| {it['name']} | {it['restriction']} | {se} | {full_desc} |")
        lines.append("")

    MD_PATH.write_text("\n".join(lines), encoding="utf-8")
    print(f"完成！共抓取 {len(items)} 件工艺物品，耗时 {time.time() - t0:.1f}s")
    print(f"JSONL: {JSONL_PATH}")
    print(f"MD:    {MD_PATH}")


if __name__ == "__main__":
    main()
