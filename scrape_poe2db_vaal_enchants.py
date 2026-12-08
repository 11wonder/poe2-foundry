#!/usr/bin/env python3
"""
PoE2 全部位「瓦尔宝珠被腐化附魔」全量提取脚本（零第三方依赖）
覆盖：所有单手武器 / 双手武器 / 副手 / 护甲 / 饰品 / 腰带 / 三色珠宝
规则：同部位底子无论普通、魔法、稀有还是暗金品质，使用瓦尔宝珠腐化出附魔时均从对应部位池中抽取。
输出：
  - output/bases/poe2_vaal_enchants.jsonl
  - output/bases/vaal_enchants.md
"""
from __future__ import annotations

import html as html_lib
import json
import re
import sys
import urllib.request
from pathlib import Path
from typing import Any

from scrape_poe2db_bases import BASE_CATEGORIES, CACHE_DIR, HEADERS, BASE_URL, extract_tab_pane, fetch_page

ROOT = Path(__file__).resolve().parent
MODS_JSONL = ROOT / "output" / "poe2_mods.jsonl"
OUT_DIR = ROOT / "output" / "bases"
OUT_JSONL = OUT_DIR / "poe2_vaal_enchants.jsonl"
OUT_MD = OUT_DIR / "vaal_enchants.md"

EXTRA_JEWEL_CATEGORIES: list[tuple[str, str, str]] = [
    ("珠宝", "Ruby", "红玉珠宝"),
    ("珠宝", "Emerald", "翠绿珠宝"),
    ("珠宝", "Sapphire", "蓝宝石珠宝"),
]


def strip_tags(s: str) -> str:
    s = re.sub(r"<br\s*/?>", " ", s, flags=re.I)
    s = re.sub(r"<[^>]+>", "", s)
    s = html_lib.unescape(s)
    return re.sub(r"\s+", " ", s).strip()


def parse_vaal_pane(pane_html: str, group: str, cat_slug: str, cat_name: str) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    # 逐个匹配 mod-title 以及紧随其后的 modal 明细表（多 tier 词条会在 modal 表格中展开为多行 <tr>）
    title_pat = re.compile(
        r'<div\s+class="mod-title[^"]*"[^>]*data-bs-target="#([^"]+)"[^>]*>(.*?)</div>',
        flags=re.S,
    )
    for m in title_pat.finditer(pane_html):
        modal_id = m.group(1).strip()
        inner = m.group(2)

        lv_m = re.search(r"title='iLvL'[^>]*>(\d+)<", inner)
        wt_m = re.search(r"title='weight'[^>]*>(\d+)<", inner)
        default_lv = int(lv_m.group(1)) if lv_m else 1
        default_wt = int(wt_m.group(1)) if wt_m else 1

        tags = re.findall(r'class="badge bg-primary crafting[^"]*"[^>]*>([^<]+)<', inner)
        tags = [t.strip() for t in tags if t.strip()]

        # 优先从对应 modal 的 <tbody> 中逐行提取（能完整展开 "+1 火焰/冰霜/闪电/混沌/物理" 等同组多词条）
        modal_rows: list[tuple[int, str, int]] = []
        midx = pane_html.find(f'id="{modal_id}"')
        if midx != -1:
            mend = pane_html.find("</table>", midx)
            if mend != -1:
                tbl = pane_html[midx:mend]
                tb = tbl.find("<tbody>")
                if tb != -1:
                    body = tbl[tb + len("<tbody>"):]
                    for tr in re.split(r"<tr\b[^>]*>", body, flags=re.I)[1:]:
                        tds = re.split(r"<td\b[^>]*>", tr, flags=re.I)[1:]
                        if len(tds) >= 2:
                            lv_s = strip_tags(tds[0])
                            lv = int(lv_s) if lv_s.isdigit() else default_lv
                            row_tags = [
                                t.strip()
                                for t in re.findall(r'class="badge bg-primary[^"]*"[^>]*>([^<]+)<', tds[1])
                                if t.strip()
                            ] or tags
                            clean_td = re.sub(r"<span[^>]*class=['\"][^'\"]*badge[^'\"]*['\"][^>]*>.*?</span>", "", tds[1], flags=re.S)
                            txt = strip_tags(clean_td)
                            wt = default_wt
                            if len(tds) >= 3:
                                wm = re.search(r"(\d+)", strip_tags(tds[2]))
                                if wm:
                                    wt = int(wm.group(1))
                            if txt:
                                modal_rows.append((lv, txt, wt, row_tags))

        if modal_rows:
            for lv, txt, wt, rtags in modal_rows:
                items.append({
                    "group": group,
                    "category": cat_name,
                    "category_slug": cat_slug,
                    "level": lv,
                    "weight": wt,
                    "tags": rtags,
                    "text": txt,
                    "url": f"{BASE_URL}/{cat_slug}#瓦尔宝珠被腐化附魔",
                })
        else:
            clean = re.sub(r"<span[^>]*style='float:\s*right'[^>]*>.*?</span></span>", "", inner, flags=re.S)
            clean = re.sub(r"<span[^>]*class=['\"][^'\"]*badge[^'\"]*['\"][^>]*>.*?</span>", "", clean, flags=re.S)
            text = strip_tags(clean)
            if text:
                items.append({
                    "group": group,
                    "category": cat_name,
                    "category_slug": cat_slug,
                    "level": default_lv,
                    "weight": default_wt,
                    "tags": tags,
                    "text": text,
                    "url": f"{BASE_URL}/{cat_slug}#瓦尔宝珠被腐化附魔",
                })
    return items


def load_fallback_from_mods(target_cats: list[tuple[str, str, str, str]]) -> list[dict[str, Any]]:
    """对主页面无 tab 但 ModifiersCalc 中有腐化词缀的部位（如盾牌、腰带）从 poe2_mods.jsonl 补全。"""
    if not MODS_JSONL.exists():
        return []
    rows = [json.loads(l) for l in MODS_JSONL.read_text(encoding="utf-8").splitlines() if l.strip()]
    out: list[dict[str, Any]] = []
    for group, slug, display_name, mod_cat_match in target_cats:
        seen: set[str] = set()
        for r in rows:
            if r.get("affix_type") != "被腐化":
                continue
            if r.get("category") != mod_cat_match:
                continue
            txt = (r.get("text") or "").strip()
            if not txt or txt in seen:
                continue
            seen.add(txt)
            out.append({
                "group": group,
                "category": display_name,
                "category_slug": slug,
                "level": int(r.get("level") or 1),
                "weight": int(r.get("weight") or 1),
                "tags": list(r.get("tags") or []),
                "text": txt,
                "url": r.get("url") or f"{BASE_URL}/{slug}#ModifiersCalc",
            })
    return out


def main() -> None:
    force = "--force" in sys.argv
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    all_enchants: list[dict[str, Any]] = []
    summary: list[tuple[str, str, str, int]] = []

    categories = list(BASE_CATEGORIES) + EXTRA_JEWEL_CATEGORIES
    have_cats: set[str] = set()

    for group, slug, name in categories:
        html = fetch_page(slug, force=force)
        tabs = re.findall(r'data-bs-toggle="tab"[^>]*href="#([^"]+)"[^>]*>([^<]+)<', html)
        vaal_tid = ""
        for tid, tname in tabs:
            if "瓦尔" in tname or "腐化" in tname:
                vaal_tid = tid
                break
        if not vaal_tid:
            continue
        pane = extract_tab_pane(html, vaal_tid)
        parsed = parse_vaal_pane(pane, group, slug, name)
        if parsed:
            all_enchants.extend(parsed)
            summary.append((group, name, slug, len(parsed)))
            have_cats.add(name)
            print(f"  [{group:4s}] {name:6s} ({slug:16s}): {len(parsed):2d} 条")

    # 补充 盾牌 & 腰带（来自 ModifiersCalc）
    fallbacks = load_fallback_from_mods([
        ("副手", "Shields", "盾牌", "盾牌(str)"),
        ("腰带", "Belts", "腰带", "腰带"),
    ])
    by_fb: dict[tuple[str, str, str], list[dict[str, Any]]] = {}
    for item in fallbacks:
        if item["category"] not in have_cats:
            by_fb.setdefault((item["group"], item["category"], item["category_slug"]), []).append(item)
    for (g, n, s), lst in by_fb.items():
        all_enchants.extend(lst)
        summary.append((g, n, s, len(lst)))
        print(f"  [{g:4s}] {n:6s} ({s:16s}): {len(lst):2d} 条  (from ModifiersCalc)")

    with OUT_JSONL.open("w", encoding="utf-8") as f:
        for it in all_enchants:
            f.write(json.dumps(it, ensure_ascii=False) + "\n")

    # 生成人类可读汇总 Markdown
    lines = [
        "# PoE2 全部位「瓦尔宝珠被腐化附魔」大全",
        "",
        "> 同一装备部位底子，无论普通、魔法、稀有还是暗金品质，使用瓦尔宝珠腐化出额外附魔时均从对应部位池中抽取。",
        "",
        f"- 共收录 **{len(all_enchants)}** 条瓦尔腐化附魔，覆盖 **{len(summary)}** 个装备/珠宝部位。",
        "",
    ]
    by_cat: dict[tuple[str, str], list[dict[str, Any]]] = {}
    for it in all_enchants:
        by_cat.setdefault((it["group"], it["category"]), []).append(it)
    for (g, c), lst in by_cat.items():
        lines.append(f"## {g} · {c}（{len(lst)} 条）")
        lines.append("")
        lines.append("| 物等 | 权重 | 腐化附魔词条 | 标签 |")
        lines.append("| :---: | :---: | :--- | :--- |")
        for it in lst:
            tags_s = "、".join(it["tags"]) if it["tags"] else "-"
            lines.append(f"| {it['level']} | {it['weight']} | {it['text']} | {tags_s} |")
        lines.append("")

    OUT_MD.write_text("\n".join(lines), encoding="utf-8")
    print(f"\n完成！共提取 {len(all_enchants)} 条瓦尔宝珠腐化附魔，覆盖 {len(summary)} 个部位。")
    print(f"JSONL: {OUT_JSONL}")
    print(f"MD:    {OUT_MD}")


if __name__ == "__main__":
    main()
