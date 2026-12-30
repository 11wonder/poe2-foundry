#!/usr/bin/env python3
"""
抓取全部技能/辅助宝石的编年史详情页（poe2db.tw/cn/<slug>），提取：
  - Level Effect 等级数值表（1—40 级每级需求、消耗、伤害/投射物等全部列）
  - Recommended Support Gems 推荐辅助宝石（按等阶）
  - Supported By（主动技能可连的全部辅助宝石列表）
  - Supported Gem（辅助宝石可辅助的全部主动技能列表）
  - Active Type（技能内部类型标签）
  - 来自（获取来源）

结果直接回写增强 output/skills/poe2_skills.jsonl。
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
from pathlib import Path

from skill_links import clean_skill_links
from scrape_poe2db_gems import SKILLS_DIR, fetch_icon, normalize_gem_effects, split_shared_supports

BASE = "https://poe2db.tw"
ROOT = Path(__file__).resolve().parent
SKILLS_JSONL = ROOT / "output" / "skills" / "poe2_skills.jsonl"
DETAIL_CACHE = ROOT / "cache" / "gem_pages"
ALTQ_URL = BASE + "/cn/Advanced_Thaumaturgy"
ALTQ_CACHE = DETAIL_CACHE / "_Advanced_Thaumaturgy.html"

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


def safe_name(slug: str) -> str:
    return re.sub(r'[\\/:*?"<>|\s]+', "_", urllib.parse.unquote(slug)).strip("_") or "gem"


def fetch_page(slug: str) -> tuple[str, bool, str]:
    DETAIL_CACHE.mkdir(parents=True, exist_ok=True)
    dest = DETAIL_CACHE / f"{safe_name(slug)}.html"
    if dest.exists() and dest.stat().st_size > 2000:
        return slug, True, "cached"
    url = f"{BASE}/cn/{slug}"
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Referer": BASE + "/cn/Gem"})
    last_err = ""
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                data = r.read()
            dest.write_bytes(data)
            return slug, True, "ok"
        except Exception as e:
            last_err = str(e)
            time.sleep(1.0 * (attempt + 1))
    return slug, False, last_err


def parse_detail_page(raw: str) -> dict:
    # 1. 找到第一个 Level Effect 表格（主技能的 1-40 级数值表）
    level_effect = {"headers": [], "rows": []}
    m_lv = re.search(r'Level Effect[^<]*</h[45]>.*?<table[^>]*>(.*?)</table>', raw, re.S)
    if m_lv:
        tbl = m_lv.group(1)
        thead = re.search(r'<thead[^>]*>(.*?)</thead>', tbl, re.S)
        if thead:
            level_effect["headers"] = [clean_inline(x) for x in re.findall(r'<th[^>]*>(.*?)</th>', thead.group(1), re.S)]
        tbody = re.search(r'<tbody[^>]*>(.*?)</tbody>', tbl, re.S)
        if tbody:
            for tr in re.findall(r'<tr[^>]*>(.*?)</tr>', tbody.group(1), re.S):
                cells = [clean_inline(x) for x in re.findall(r'<t[dh][^>]*>(.*?)</t[dh]>', tr, re.S)]
                if cells:
                    level_effect["rows"].append(cells)

    # 2. Recommended Support Gems（按等阶）
    rec_supports = []
    m_rec = re.search(r'Recommended Support Gems[^<]*</h[45]>.*?<tbody[^>]*>(.*?)</tbody>', raw, re.S)
    if m_rec:
        for tr in re.findall(r'<tr[^>]*>(.*?)</tr>', m_rec.group(1), re.S):
            tds = re.findall(r'<td[^>]*>(.*?)</td>', tr, re.S)
            if len(tds) >= 2:
                tier = clean_inline(tds[0])
                gems = []
                for href, gname in re.findall(r'<a[^>]*href="/cn/([^"]+)"[^>]*>(?:<img[^>]*>)?([^<]+)</a>', tds[1]):
                    gems.append({"slug": href.rsplit("/", 1)[-1], "name": clean_inline(gname)})
                if gems:
                    rec_supports.append({"tier": tier, "gems": gems})

    # 3. 来自（获取来源）
    from_sources = []
    m_from = re.search(r'<h5 class="card-header">\s*来自\s*/\d+\s*</h5>(.*?)</div>\s*</div>', raw, re.S)
    if m_from:
        txt = clean_inline(m_from.group(1))
        if txt:
            from_sources.append(txt)

    # 4. Supported By（主动技能可连的辅助宝石） & Active Type
    active_types = ""
    supported_by = []
    m_sb = re.search(r'<div id="SupportedBy" class="tab-pane[^"]*">(.*?)</div>\s*<div id="', raw, re.S)
    if not m_sb:
        m_sb = re.search(r'<div id="SupportedBy" class="tab-pane[^"]*">(.*)', raw, re.S)
    if m_sb:
        sb_chunk = m_sb.group(1)
        m_at = re.search(r'Active Type:\s*([^<]+)', sb_chunk)
        if not m_at:
            m_at = re.search(r'<div class="name">Type</div>\s*<div class="value">(.*?)</div>', raw, re.S)
        if m_at:
            active_types = clean_inline(m_at.group(1))
        seen = set()
        for href in re.findall(r'<div class="flex-shrink-0"><a[^>]*href="/cn/([^"]+)"', sb_chunk):
            s = href.rsplit("/", 1)[-1]
            if s not in seen:
                seen.add(s)
                supported_by.append(s)

    # 5. Supported Gem（辅助宝石可辅助的主动技能）
    supported_gems = []
    m_sg = re.search(r'<div id="SupportedGem" class="tab-pane[^"]*">(.*?)</div>\s*<div id="', raw, re.S)
    if not m_sg:
        m_sg = re.search(r'<div id="SupportedGem" class="tab-pane[^"]*">(.*)', raw, re.S)
    if m_sg:
        sg_chunk = m_sg.group(1)
        seen = set()
        for href in re.findall(r'<div class="flex-shrink-0"><a[^>]*href="/cn/([^"]+)"', sg_chunk):
            s = href.rsplit("/", 1)[-1]
            if s not in seen:
                seen.add(s)
                supported_gems.append(s)

    return {
        "active_types": active_types,
        "from_sources": from_sources,
        "recommended_supports": rec_supports,
        "level_effect": level_effect,
        "supported_by": supported_by,
        "supported_gems": supported_gems,
    }


def parse_altq_page(raw: str) -> dict:
    """解析「奇术深造（Advanced Thaumaturgy）」品质总表：{slug: {quality, quality_slug, effects}}"""
    quality, quality_slug = "", "Advanced_Thaumaturgy"
    a = re.search(r'<h5 class="card-header">\s*[^<]*品质[^<]*</h5>', raw)
    m_q = re.search(r'<a class="PassiveSkills"[^>]*href="([A-Za-z0-9_]+)"[^>]*>([^<]+)</a>', raw)
    if m_q:
        quality_slug, quality = m_q.group(1), clean_inline(m_q.group(2))

    out: dict[str, dict] = {}
    for card in raw.split('<div class="col"><div class="d-flex border-top rounded">')[1:]:
        m_slug = re.search(r'href="/cn/([^"]+)"', card)
        if not m_slug:
            continue
        slug = m_slug.group(1)
        eff = re.search(r'<div class="secondaryQualityMod">(.*?)</div>', card, re.S)
        effects = []
        if eff:
            for line in re.split(r'<br\s*/?>', eff.group(1)):
                text = clean_inline(line)
                if text:
                    effects.append(text)
        entry = out.setdefault(slug, {"quality": quality, "quality_slug": quality_slug, "effects": []})
        for text in effects:
            if text not in entry["effects"]:
                entry["effects"].append(text)
    return out


def cmd_altq():
    """把古灵升华的异品质（奇术深造）效果按 slug 写进技能库。"""
    DETAIL_CACHE.mkdir(parents=True, exist_ok=True)
    if not ALTQ_CACHE.exists() or ALTQ_CACHE.stat().st_size < 10000:
        req = urllib.request.Request(ALTQ_URL, headers={"User-Agent": UA, "Referer": BASE + "/cn/Gem"})
        with urllib.request.urlopen(req, timeout=60) as r:
            ALTQ_CACHE.write_bytes(r.read())
    table = parse_altq_page(ALTQ_CACHE.read_text(encoding="utf-8", errors="replace"))

    overlay_path = SKILLS_JSONL.parent / "cn_overlay.json"
    overrides = {}
    if overlay_path.exists():
        overrides = json.loads(overlay_path.read_text(encoding="utf-8")).get("altq_effects") or {}
        overrides.pop("_note", None)

    gems = [json.loads(ln) for ln in SKILLS_JSONL.read_text(encoding="utf-8").splitlines() if ln.strip()]
    hit = 0
    for g in gems:
        slug = g.get("slug", "")
        entry = table.get(slug)
        if entry:
            if slug in overrides:
                entry = dict(entry, effects=list(overrides[slug]))
            g["alternate_qualities"] = [entry]
            hit += 1
        else:
            g.pop("alternate_qualities", None)
    with open(SKILLS_JSONL, "w", encoding="utf-8") as f:
        for g in gems:
            f.write(json.dumps(g, ensure_ascii=False) + "\n")
    print(f"异品质回写完成：{hit}/{len(gems)} 个技能带有「{next(iter(table.values()))['quality'] if table else ''}」品质")


def cmd_fetch():
    gems = [json.loads(ln) for ln in SKILLS_JSONL.read_text(encoding="utf-8").splitlines() if ln.strip()]
    slugs = [g["slug"] for g in gems if g.get("slug") and not g.get("page_slug")]
    print(f"准备抓取 {len(slugs)} 个宝石详情页（含等级表与 Supported By）...")
    ok, cached, fail = 0, 0, 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=12) as ex:
        futs = [ex.submit(fetch_page, s) for s in slugs]
        for i, fut in enumerate(concurrent.futures.as_completed(futs), 1):
            _, success, st = fut.result()
            if success:
                if st == "cached":
                    cached += 1
                else:
                    ok += 1
            else:
                fail += 1
            if i % 100 == 0 or i == len(slugs):
                print(f"  [宝石详情页] {i}/{len(slugs)} (新下 {ok}, 缓存 {cached}, 失败 {fail})")

    split_shared_supports(gems, DETAIL_CACHE)
    for gem in gems:
        if gem.get("page_slug"):
            fetch_icon(gem["icon_url"], SKILLS_DIR / gem["icon_file"])


def cmd_build():
    gems = [json.loads(ln) for ln in SKILLS_JSONL.read_text(encoding="utf-8").splitlines() if ln.strip()]
    with_lv, with_sb, with_sg = 0, 0, 0
    for g in gems:
        p = DETAIL_CACHE / f"{safe_name(g['slug'])}.html"
        if not p.exists():
            continue
        det = parse_detail_page(p.read_text(encoding="utf-8", errors="replace"))
        g.update(det)
        if det["level_effect"]["rows"]:
            with_lv += 1
        if det["supported_by"]:
            with_sb += 1
        if det["supported_gems"]:
            with_sg += 1

    split_shared_supports(gems, DETAIL_CACHE)
    normalize_gem_effects(gems)
    clean_skill_links(gems)
    with open(SKILLS_JSONL, "w", encoding="utf-8") as f:
        for g in gems:
            f.write(json.dumps(g, ensure_ascii=False) + "\n")
    print(f"回写完成：{len(gems)} 个技能/宝石（含等级表 {with_lv}，含 SupportedBy {with_sb}，含 SupportedGem {with_sg}）")


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else ""
    if cmd == "fetch":
        cmd_fetch()
    elif cmd == "build":
        cmd_build()
    elif cmd == "altq":
        cmd_altq()
    else:
        print("Usage: python3 scrape_poe2db_gem_details.py fetch | build | altq")
