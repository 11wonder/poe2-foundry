#!/usr/bin/env python3
"""
抓取 poe2db.tw/cn/Keywords 全量官方机制关键字词典，与已有暗金悬浮别名合并，
输出 output/keywords/poe2_keywords.jsonl 与 output/keywords/poe2_keywords.md。
"""
from __future__ import annotations

import html
import json
import re
import time
import urllib.request
from collections import OrderedDict
from pathlib import Path

BASE = "https://poe2db.tw"
PAGE_URL = BASE + "/cn/Keywords"
ROOT = Path(__file__).resolve().parent
CACHE_PAGE = ROOT / "cache" / "Keywords.html"
OUT_DIR = ROOT / "output" / "keywords"
OUT_JSONL = OUT_DIR / "poe2_keywords.jsonl"
OUT_MD = OUT_DIR / "poe2_keywords.md"

UA = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/120.0 Safari/537.36"
)


def clean(s: str | None) -> str:
    if not s:
        return ""
    s = re.sub(r"<br\s*/?>", "\n", s)
    s = re.sub(r"<[^>]+>", "", s)
    s = html.unescape(s)
    lines = [re.sub(r"[ \t]+", " ", ln).strip() for ln in s.splitlines()]
    return "\n".join(ln for ln in lines if ln)


def main():
    CACHE_PAGE.parent.mkdir(parents=True, exist_ok=True)
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    if not CACHE_PAGE.exists() or CACHE_PAGE.stat().st_size < 50000:
        print(f"下载关键字总页: {PAGE_URL}")
        req = urllib.request.Request(PAGE_URL, headers={"User-Agent": UA})
        with urllib.request.urlopen(req, timeout=60) as r:
            CACHE_PAGE.write_bytes(r.read())

    page_html = CACHE_PAGE.read_text(encoding="utf-8")

    # 读入已有词典（保留之前从暗金悬浮抓到的别名 aliases）
    merged: OrderedDict[str, dict] = OrderedDict()
    if OUT_JSONL.exists():
        for ln in OUT_JSONL.read_text(encoding="utf-8").splitlines():
            if ln.strip():
                obj = json.loads(ln)
                merged[obj["slug"]] = obj

    pattern = re.compile(
        r'<a href="([^"]+)" class="strong fontinSmallCaps">([^<]+)</a>'
        r'<div class="fontinRegular">(.*?)</div></div></div></div>',
        re.S,
    )
    skipped_dnt = 0
    added = 0
    for href, raw_name, raw_body in pattern.findall(page_html):
        slug = href.rsplit("/", 1)[-1].strip()
        name = clean(raw_name).replace("\n", " ")
        desc = clean(raw_body)
        if not name or not desc or "[DNT]" in name or "[DNT]" in desc:
            skipped_dnt += 1
            continue
        url = f"{BASE}/cn/{slug}"
        if slug in merged:
            old = merged[slug]
            # 优先使用更完整的中文解释
            if len(desc) >= len(old.get("description", "")):
                old["description"] = desc
            old["name"] = name
            old["url"] = url
            aliases = list(old.get("aliases") or [])
            if name not in aliases:
                aliases.insert(0, name)
            old["aliases"] = aliases
        else:
            added += 1
            merged[slug] = OrderedDict(
                slug=slug,
                name=name,
                aliases=[name],
                description=desc,
                url=url,
            )

    items = list(merged.values())
    with open(OUT_JSONL, "w", encoding="utf-8") as f:
        for it in items:
            f.write(json.dumps(it, ensure_ascii=False) + "\n")

    # 同时输出一份易读 Markdown 词典
    md_lines = [
        f"# 流放之路2（PoE2）官方机制关键词词典（共 {len(items)} 条）",
        "",
        f"- 数据来源：{PAGE_URL}",
        f"- 生成时间：{time.strftime('%Y-%m-%d %H:%M')}",
        "",
    ]
    for it in items:
        md_lines.append(f"## {it['name']}（{it['slug']}）")
        md_lines.append("")
        md_lines.append(it["description"])
        md_lines.append("")
    OUT_MD.write_text("\n".join(md_lines), encoding="utf-8")

    print(f"完成：共 {len(items)} 条官方机制关键词（新增 {added}，跳过 [DNT] 占位 {skipped_dnt}）-> {OUT_JSONL}")


if __name__ == "__main__":
    main()
