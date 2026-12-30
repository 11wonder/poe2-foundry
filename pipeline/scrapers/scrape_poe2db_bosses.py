#!/usr/bin/env python3
"""
抓取 poe2db.tw/cn 与 poe2db.tw/us 全部终局 Boss（Pinnacle Bosses）的专属掉落表与技能列表。

用法:
  python3 scrape_poe2db_bosses.py build   # 并发抓取并构建 output/bosses/ 与 output/en/bosses/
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
ROOT = Path(__file__).resolve().parent
CACHE_DIR = ROOT / "cache" / "bosses"

OUT_CN_DIR = ROOT / "output" / "bosses"
OUT_CN_JSONL = OUT_CN_DIR / "poe2_bosses.jsonl"
OUT_CN_MD = OUT_CN_DIR / "bosses.md"

OUT_EN_DIR = ROOT / "output" / "en" / "bosses"
OUT_EN_JSONL = OUT_EN_DIR / "poe2_bosses.jsonl"

UA = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/120.0 Safari/537.36"
)

PINNACLE_BOSSES = [
    ("Atziri,_the_Red_Queen", "阿兹里，红女王", "Atziri, the Red Queen", "神庙 / 瓦尔"),
    ("The_Arbiter_of_Ash", "灰烬仲裁官", "The Arbiter of Ash", "异界终局"),
    ("The_Arbiter_of_Divinity", "神圣仲裁官", "The Arbiter of Divinity", "异界终局"),
    ("Xesht,_We_That_Are_One", "薛斯，万魔一体", "Xesht, We That Are One", "裂隙"),
    ("It_That_Was_Esh", "曾为艾许之物", "It That Was Esh", "裂隙"),
    ("It_That_Was_Tul", "曾为托沃之物", "It That Was Tul", "裂隙"),
    ("Vruun,_Marshal_of_Xesht", "弗伦，薛斯的元帅", "Vruun, Marshal of Xesht", "裂隙"),
    ("The_King_in_the_Mists", "迷雾之王", "The King in the Mists", "驱灵仪式"),
    ("Queen_in_the_Mists", "迷雾女王", "Queen in the Mists", "驱灵仪式"),
    ("The_Bodach", "伯达克", "The Bodach", "驱灵仪式"),
    ("Kosis,_The_Revelation", "天启勇士卡西斯", "Kosis, The Revelation", "惊悸迷雾"),
    ("Omniphobia,_Fear_Manifest", "具象恐惧昂尼弗比亚", "Omniphobia, Fear Manifest", "惊悸迷雾"),
    ("The_Raven_Trickster", "黑鸦欺诈者", "The Raven Trickster", "惊悸迷雾"),
    ("Medved,_the_Fallen_Seer", "梅德维德，堕落先知", "Medved, the Fallen Seer", "先祖秘藏"),
    ("Uhtred,_the_Stardrinker", "乌崔德，吞星者", "Uhtred, the Stardrinker", "先祖秘藏"),
    ("Vorana,_Last_to_Fall", "沃拉娜，死战者", "Vorana, Last to Fall", "先祖秘藏"),
    ("Olroth,_Origin_of_the_Fall", "欧罗什，堕落之源", "Olroth, Origin of the Fall", "先祖秘藏"),
    ("The_Aberration", "畸变者", "The Aberration", "异界终局"),
    ("Zarokh,_the_Temporal", "扎洛卡，时空之灵", "Zarokh, the Temporal", "丝克玛试炼"),
    ("The_Trialmaster", "试炼使者", "The Trialmaster", "混沌试炼"),
    ("Vessel_of_Kulemak", "库勒马克之躯", "Vessel of Kulemak", "深渊"),
    ("Tasgul,_Swallower_of_Light", "塔斯古尔，吞光者", "Tasgul, Swallower of Light", "异界终局"),
    ("Vandroth,_Blackblooded_Enslaver", "范德洛思，黑血奴主", "Vandroth, Blackblooded Enslaver", "异界终局"),
    ("Igrulog,_the_Incubator_Queen", "伊格鲁洛格，孵化女王", "Igrulog, the Incubator Queen", "异界终局"),
]


def clean(s: str | None) -> str:
    if not s:
        return ""
    s = re.sub(r"<br\s*/?>", " / ", s)
    s = re.sub(r"<[^>]+>", "", s)
    s = html.unescape(s)
    return re.sub(r"\s+", " ", s).strip()


def fetch_cached(slug: str, lang: str) -> str:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    safe = re.sub(r"[^A-Za-z0-9_]+", "_", slug)
    dest = CACHE_DIR / f"{safe}_{lang}.html"
    if dest.exists() and dest.stat().st_size > 2000:
        return dest.read_text(encoding="utf-8", errors="replace")
    prefix = "cn" if lang == "zh" else "us"
    url = f"{BASE}/{prefix}/{urllib.parse.quote(slug, safe='_')}"
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    for attempt in range(3):
        try:
            raw = urllib.request.urlopen(req, timeout=25).read().decode("utf-8", errors="replace")
            dest.write_text(raw, encoding="utf-8")
            return raw
        except Exception:  # noqa: BLE001
            time.sleep(1.5 * (attempt + 1))
    return ""


def parse_boss_page(raw: str, slug: str, name: str, en_name: str, category: str, lang: str) -> dict:
    prefix = "cn" if lang == "zh" else "us"
    drops: list[dict] = []
    seen_slugs: set[str] = set()

    # 1. 解析传奇装备卡片（第一个 tab 或整个页面里的 uniqueName 卡片）
    cards = raw.split('<div class="col"><div class="d-flex border-top rounded">')[1:]
    for card in cards:
        m_href = re.search(rf'href="/{prefix}/([^"]+)"', card)
        d_slug = m_href.group(1) if m_href else ""
        if not d_slug or d_slug in seen_slugs:
            continue
        u_name_m = re.search(r'<span class="uniqueName">(.*?)</span>', card, re.S)
        u_base_m = re.search(r'<span class="uniqueTypeLine">(.*?)</span>', card, re.S)
        if u_name_m:
            d_name = clean(u_name_m.group(1))
            d_base = clean(u_base_m.group(1)) if u_base_m else ""
            cls_m = re.search(r'</a></div>\s*<div>([^<]+)</div>', card)
            d_cls = clean(cls_m.group(1)) if cls_m else ""
            seen_slugs.add(d_slug)
            drops.append(OrderedDict(
                slug=d_slug,
                name=d_name,
                base_type=d_base,
                item_class=d_cls,
                kind="传奇" if lang == "zh" else "Unique",
            ))
            continue
        # 宝石/通货/血统辅助掉落卡片
        gem_m = re.search(rf'<a class="[^"]*(?:gem|currency|item)[^"]*"[^>]*href="/{prefix}/([^"]+)"[^>]*>(.*?)</a>', card, re.S)
        if gem_m:
            d_slug = gem_m.group(1)
            d_name = clean(gem_m.group(2))
            if d_name and d_slug not in seen_slugs:
                seen_slugs.add(d_slug)
                drops.append(OrderedDict(
                    slug=d_slug,
                    name=d_name,
                    base_type="",
                    item_class="",
                    kind="宝石/物品" if lang == "zh" else "Gem/Item",
                ))

    # 2. 解析页面中出现的血统辅助 / 专属道具链接（如有单独卡片）
    for m in re.finditer(rf'<a[^>]*class="[^"]*gem_[^"]*"[^>]*href="/{prefix}/([^"]+)"[^>]*>([^<]+)</a>', raw):
        d_slug, d_name = m.group(1), clean(m.group(2))
        if d_slug and d_name and d_slug not in seen_slugs:
            seen_slugs.add(d_slug)
            drops.append(OrderedDict(
                slug=d_slug,
                name=d_name,
                base_type="",
                item_class="辅助宝石" if lang == "zh" else "Support Gem",
                kind="血统辅助" if lang == "zh" else "Lineage Support",
            ))

    return OrderedDict(
        slug=slug,
        name=name if lang == "zh" else en_name,
        english_name=en_name,
        category=category,
        drop_count=len(drops),
        drops=drops,
        url=f"{BASE}/{prefix}/{urllib.parse.quote(slug, safe='_')}",
    )


def _write_jsonl(path: Path, items: list[dict]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        "\n".join(json.dumps(it, ensure_ascii=False) for it in items) + "\n",
        encoding="utf-8",
    )


def _write_md(items: list[dict]) -> None:
    lines = [
        "# 流放之路2（PoE2）终局 Boss 专属掉落表",
        "",
        f"- 生成时间：{time.strftime('%Y-%m-%d %H:%M')}",
        f"- 收录终局 Boss：{len(items)} 位",
        "",
    ]
    for b in items:
        lines.append(f"## {b['name']}（{b['english_name']} · {b['category']}）")
        lines.append(f"- 链接：{b['url']}")
        if b["drops"]:
            lines.append(f"- 专属掉落（{len(b['drops'])} 件）：")
            for d in b["drops"]:
                extra = f"（{d['base_type']} / {d['item_class']}）" if d["base_type"] else (f"（{d['kind']}）" if d["kind"] else "")
                lines.append(f"  - **{d['name']}**{extra}")
        else:
            lines.append("- 暂无专属掉落卡片记录")
        lines.append("")
    OUT_CN_MD.parent.mkdir(parents=True, exist_ok=True)
    OUT_CN_MD.write_text("\n".join(lines), encoding="utf-8")


def cmd_build() -> None:
    def worker(entry):
        slug, zh_name, en_name, cat = entry
        zh_raw = fetch_cached(slug, "zh")
        en_raw = fetch_cached(slug, "en")
        zh_obj = parse_boss_page(zh_raw, slug, zh_name, en_name, cat, "zh")
        en_obj = parse_boss_page(en_raw, slug, zh_name, en_name, cat, "en")
        return zh_obj, en_obj

    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as ex:
        pairs = list(ex.map(worker, PINNACLE_BOSSES))

    zh_items = [p[0] for p in pairs]
    en_items = [p[1] for p in pairs]
    _write_jsonl(OUT_CN_JSONL, zh_items)
    _write_md(zh_items)
    _write_jsonl(OUT_EN_JSONL, en_items)
    tot_drops = sum(b["drop_count"] for b in zh_items)
    print(f"Built {len(zh_items)} Pinnacle Bosses, total drops={tot_drops} -> {OUT_CN_JSONL}")
    for b in zh_items:
        print(f"  {b['name']} ({b['category']}): {b['drop_count']} drops -> {[d['name'] for d in b['drops'][:4]]}")


if __name__ == "__main__":
    cmd_build()
