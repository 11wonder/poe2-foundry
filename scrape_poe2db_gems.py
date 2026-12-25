#!/usr/bin/env python3
"""
抓取 poe2db.tw/cn/Gem 的全部正式宝石数据（技能宝石 / 辅助宝石 / 精神宝石 / 装备自带技能）及图标，
合并写入独立技能库 output/skills/poe2_skills.jsonl（并生成 Markdown 索引）。

用法:
  python3 scrape_poe2db_gems.py fetch   # 下载页面、全部宝石悬浮详情与图标
  python3 scrape_poe2db_gems.py build   # 解析缓存，写入 output/skills/
"""
from __future__ import annotations

import concurrent.futures
import hashlib
import html
import json
import re
import sys
import time
import urllib.parse
import urllib.request
from collections import OrderedDict
from pathlib import Path

from skill_links import SUPPORT_CATEGORIES, clean_skill_links

BASE = "https://poe2db.tw"
PAGE_URL = BASE + "/cn/Gem"
ROOT = Path(__file__).resolve().parent
CACHE_PAGE = ROOT / "cache" / "Gem.html"
# 部分装备技能不在 Gem 总表。未生巫妖的专属词缀仅在单件详情页列出。
ITEM_SKILL_PAGES = ("Unique_item", "The_Unborn_Lich")
CACHE_SUPPORT_GEMS = ROOT / "cache" / "Support_Gems.html"
CACHE_LINEAGE_SUPPORTS = ROOT / "cache" / "Lineage_Supports.html"
HOVER_CACHE = ROOT / "cache" / "hover"

SKILLS_DIR = ROOT / "output" / "skills"
SKILLS_JSONL = SKILLS_DIR / "poe2_skills.jsonl"
OVERLAY_FILE = SKILLS_DIR / "cn_overlay.json"
ICONS_DIR = SKILLS_DIR / "icons"
MD_DIR = SKILLS_DIR / "md"

UA = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/120.0 Safari/537.36"
)

COLOR_MAP = {
    "gem_red": "力量(红)",
    "gem_green": "敏捷(绿)",
    "gem_blue": "智慧(蓝)",
    "gem_white": "通用(白)",
    "gemitem": "装备自带",
}

# 增强字段由 scrape_poe2db_gem_details.py 回写；重建基础库时按 slug 保留，避免丢失
ENRICH_KEYS = ("level_effect", "recommended_supports", "supported_by", "supported_gems",
               "active_types", "from_sources", "alternate_qualities", "secondary_quality_mods", "drop_source")

TARGET_TABS = [
    ("GemsSummary", "宝石总表"),
    ("Item技能宝石Summary", "装备自带技能"),
]


def clean(s: str | None) -> str:
    if not s:
        return ""
    s = re.sub(r"<br\s*/?>", "\n", s)
    s = re.sub(r"<[^>]+>", "", s)
    s = html.unescape(s)
    lines = [re.sub(r"[ \t]+", " ", ln).strip() for ln in s.splitlines()]
    return "\n".join(ln for ln in lines if ln)


def clean_inline(s: str | None) -> str:
    return clean(s).replace("\n", " / ")


def normalize_hover_url(raw: str) -> str:
    u = html.unescape(raw).strip()
    if u.startswith("http://") or u.startswith("https://"):
        return u
    if u.startswith("?"):
        return f"{BASE}/cn/hover{u}"
    if u.startswith("/"):
        return f"{BASE}{u}"
    return f"{BASE}/cn/{u}"


def safe_filename(s: str) -> str:
    s = urllib.parse.unquote(s)
    return re.sub(r'[\\/:*?"<>|\s]+', "_", s).strip("_") or "unknown"


def hover_cache_path(url: str) -> Path:
    h = hashlib.sha1(url.encode("utf-8")).hexdigest()[:16]
    return HOVER_CACHE / f"gem_{h}.html"


def fetch_hover(url: str) -> str:
    HOVER_CACHE.mkdir(parents=True, exist_ok=True)
    dest = hover_cache_path(url)
    if dest.exists() and dest.stat().st_size > 10:
        return dest.read_text(encoding="utf-8", errors="replace")
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Referer": PAGE_URL})
    last_err = None
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=25) as r:
                raw = r.read().decode("utf-8", errors="replace")
            dest.write_text(raw, encoding="utf-8")
            return raw
        except Exception as e:
            last_err = e
            time.sleep(1.0 * (attempt + 1))
    raise RuntimeError(f"GET {url} failed: {last_err}")


def fetch_icon(url: str, dest: Path) -> bool:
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


def add_item_skills(entries: dict, raw: str, lang: str) -> None:
    from scrape_poe2db_uniques import iter_granted_gems

    source = "Unique Modifier" if lang == "us" else "暗金词缀"
    for slug, name, hover in iter_granted_gems(raw):
        if slug in entries or not hover:
            continue
        entries[slug] = {
            "slug": slug, "name": name, "source_tab": source,
            "gem_color": "Item Skill" if lang == "us" else "装备自带",
            "hover_url": urllib.parse.urljoin(f"{BASE}/{lang}/hover", html.unescape(hover)),
            "icon_url": "", "fallback_tags": "", "fallback_desc": "",
        }


def parse_gem_list(page_html: str) -> list[dict]:
    starts = [(m.start(), m.group(1)) for m in re.finditer(r'<div id="([^"]+)" class="tab-pane', page_html)]
    tabs = {}
    for idx, (st, tid) in enumerate(starts):
        ed = starts[idx + 1][0] if idx + 1 < len(starts) else len(page_html)
        tabs[tid] = page_html[st:ed]

    entries: OrderedDict[str, dict] = OrderedDict()
    for tid, src_label in TARGET_TABS:
        chunk = tabs.get(tid, "")
        if not chunk:
            continue
        cards = chunk.split('<div class="col"><div class="d-flex border-top rounded">')[1:]
        for card in cards:
            a_m = re.search(r'<a class="(gem[^"]*)" data-hover="([^"]+)" href="/cn/([^"]+)"', card)
            if not a_m:
                continue
            gem_cls, hover_raw, slug = a_m.group(1), a_m.group(2), a_m.group(3)
            # 跳过未翻译占位 [DNT]
            if slug.startswith("DNT"):
                continue
            img_m = re.search(r'<img[^>]*src="([^"]+)"', card)
            icon_url = html.unescape(img_m.group(1)) if img_m else ""
            # 卡片右侧的名称、标签、简介作为兜底
            right_pos = card.find('<div class="flex-grow-1')
            right = card[right_pos:] if right_pos >= 0 else card
            name_m = re.search(r'<a class="gem[^"]*"[^>]*>([^<]+)</a>', right)
            name = clean_inline(name_m.group(1)) if name_m else slug
            if "[DNT]" in name:
                continue
            tags_m = re.search(r'<div class="default">(.*?)</div>', right, re.S)
            tags = clean_inline(tags_m.group(1)) if tags_m else ""
            # 简介在 </div> 后到末尾
            desc_raw = right[tags_m.end():] if tags_m else ""
            desc_end = desc_raw.find("</div></div></div>")
            if desc_end > 0:
                desc_raw = desc_raw[:desc_end]
            fallback_desc = clean(desc_raw)

            if slug not in entries:
                entries[slug] = {
                    "slug": slug,
                    "name": name,
                    "gem_cls": gem_cls,
                    "gem_color": COLOR_MAP.get(gem_cls, gem_cls),
                    "source_tab": src_label,
                    "hover_url": normalize_hover_url(hover_raw),
                    "icon_url": icon_url,
                    "fallback_tags": tags,
                    "fallback_desc": fallback_desc,
                }
    return list(entries.values())


def load_gem_entries() -> list[dict]:
    gems = parse_gem_list(CACHE_PAGE.read_text(encoding="utf-8"))
    entries = {e["slug"]: e for e in gems}
    for page in ITEM_SKILL_PAGES:
        cached = CACHE_PAGE.with_name(page + ".html")
        if cached.exists():
            add_item_skills(entries, cached.read_text(encoding="utf-8"), "cn")
    return list(entries.values())


def parse_gem_hover(entry: dict, raw: str) -> dict:
    slug = entry["slug"]
    icon_m = re.search(r'class="gemSkill"[^>]*src="([^"]+)"|src="([^"]+)"[^>]*class="gemSkill"', raw)
    icon_url = html.unescape((icon_m.group(1) or icon_m.group(2)) if icon_m else "") or entry["icon_url"]

    names = [clean_inline(x) for x in re.findall(r'<div class="itemName[^"]*">\s*<span class="lc">(.*?)</span>', raw, re.S)]
    name = names[0] if names else entry["name"]
    type_line = names[1] if len(names) > 1 else ""

    props = [clean_inline(x) for x in re.findall(r'<div class="property">(.*?)</div>', raw, re.S)]
    props = [p for p in props if p]
    tags = props[0] if props else entry["fallback_tags"]
    stat_props = props[1:] if len(props) > 1 else []

    req_m = re.search(r'<div class="requirements">(.*?)</div>', raw, re.S)
    requirements = clean_inline(req_m.group(1)) if req_m else ""

    sec_m = re.search(r'<div class="secDescrText">(.*?)</div>', raw, re.S)
    description = clean(sec_m.group(1)) if sec_m else entry["fallback_desc"]

    explicit_mods = [clean_inline(x) for x in re.findall(r'<div class="explicitMod">(.*?)</div>', raw, re.S)]
    explicit_mods = [m for m in explicit_mods if m and not re.search(r"\[[-]?\d+\]$", m)]

    qual_mods = [clean_inline(x) for x in re.findall(r'<div class="qualityMod">(.*?)</div>', raw, re.S)]
    qual_mods = [m for m in qual_mods if m]

    # 判定宝石大类
    if entry["source_tab"] == "装备自带技能":
        category = "装备自带技能"
    elif "辅助" in type_line or "辅助" in tags:
        category = "辅助宝石"
    elif "持续增益" in type_line or "保留" in " ".join(stat_props):
        category = "精神/增益宝石"
    else:
        category = "技能宝石"

    eng = urllib.parse.unquote(slug).replace("_", " ")
    ext = ".webp"
    if icon_url:
        p = urllib.parse.urlparse(icon_url).path
        if "." in p.rsplit("/", 1)[-1]:
            ext = "." + p.rsplit(".", 1)[-1].lower()
    icon_file = f"icons/{safe_filename(slug)}{ext}" if icon_url else ""

    return OrderedDict(
        slug=slug,
        name=name,
        english_name=eng,
        category=category,
        gem_color=entry["gem_color"],
        type_line=type_line,
        tags=tags,
        properties=stat_props,
        requirements=requirements,
        description=description,
        explicit_mods=explicit_mods,
        quality_mods=qual_mods,
        source=entry["source_tab"],
        url=f"{BASE}/cn/{slug}",
        icon_url=icon_url,
        icon_file=icon_file,
    )


def normalize_gem_effects(gems: list[dict]) -> None:
    # 1.0.1 的荒芜之捷把半径和目标数拆成两行，前一行仍有旧版的单目标描述。
    # 仅合并这种残缺格式，等级表继续保留两个独立数值列。
    for gem in gems:
        if gem.get("slug") != "Herald_of_Plague":
            continue
        en = "/us/" in gem.get("url", "")
        mods = gem.get("explicit_mods", [])
        radius = next((m for m in mods if "an enemy within" in m or "米范围内的一个敌人" in m), "")
        targets = next((m for m in mods if "Spread to /" in m or "扩散至 /" in m), "")
        r = re.search(r"\([\d.]+—[\d.]+\)", radius)
        n = re.search(r"\(\d+—\d+\)", targets)
        if r and n:
            line = (f"Each Poison affecting enemies you Kill spreads to {n[0]} enemies within {r[0]} metres"
                    if en else f"你击败的敌人身上的每层中毒，都会扩散至 {r[0]} 米范围内的 {n[0]} 个敌人")
            gem["explicit_mods"] = [line if m == radius else m for m in mods if m != targets]
        headers = gem.get("level_effect", {}).get("headers", [])
        for i, h in enumerate(headers):
            if "an enemy within" in h or "米范围内的一个敌人" in h:
                headers[i] = "Poison spread radius (metres)" if en else "中毒扩散半径（米）"
            elif "Spread to /" in h or "扩散至 /" in h:
                headers[i] = "Poison spread targets" if en else "中毒扩散目标数"


def split_shared_supports(skills: list[dict], pages: Path, colors=COLOR_MAP) -> None:
    """同一页可能包含主动与辅助两个宝石。用 SupportGem ID 保留辅助的独立卡片。"""
    listing = pages.parent / "Support_Gems.html"
    if not listing.exists():
        return
    classes = {slug: cls for cls, slug in re.findall(
        r'<a class="(gem_\w+)" [^>]*href="/(?:cn|us)/([^"]+)"', listing.read_text(encoding="utf-8"))}
    existing = {s["slug"]: s for s in skills}
    for active in list(skills):
        slug = active["slug"]
        if classes.get(slug) not in colors or active["category"] in SUPPORT_CATEGORIES:
            continue
        page = pages / (safe_filename(slug) + ".html")
        if not page.exists():
            continue
        raw = page.read_text(encoding="utf-8")
        match = re.search(r'data-tabname="[^"]*<small>(SupportGem\w+)</small>', raw)
        if not match:
            continue
        support_id = match[1]
        popup = raw[match.end():].split('data-tabname=', 1)[0]
        icon = re.search(r'class="supportIcon"[^>]*src="([^"]+)"', popup)
        if not icon:
            continue
        english = "/us/" in active["url"]
        support = parse_gem_hover(dict(
            slug=support_id, name=active["name"], gem_color=colors[classes[slug]],
            source_tab="Gems" if english else "宝石总表", icon_url=icon[1],
            fallback_desc="", fallback_tags="",
        ), popup.split('class="itemboximage"', 1)[0])
        prev = existing.get(support_id, {})
        support.update(page_slug=slug, url=active["url"], english_name=active["english_name"],
                       category="Support Gem" if english else "辅助宝石",
                       supported_gems=active.get("supported_gems") or prev.get("supported_gems", []))
        active["supported_gems"] = []
        if prev:
            prev.update(support)
        else:
            skills.append(support)


def _extract_tab_slugs(page_html: str, tab_id: str) -> set[str]:
    parts = re.split(
        r'<div[^>]*class="tab-pane[^"]*"[^>]*id="([^"]+)"[^>]*>|<div[^>]*id="([^"]+)"[^>]*class="tab-pane[^"]*"[^>]*>',
        page_html,
    )
    for i in range(1, len(parts), 3):
        tid = parts[i] or parts[i + 1]
        if tid == tab_id:
            body = parts[i + 2] if i + 2 < len(parts) else ""
            return {
                s for s in re.findall(r'href="/cn/([^"]+)"', body)
                if not s.startswith("DNT")
            }
    return set()


def load_obtainable_support_slugs() -> set[str]:
    """从编年史 Support_Gems（未切割 1-5 阶）与 Lineage_Supports（血脉辅助）获取当前版本可获取的辅助宝石白名单，剔除已删除/绝版辅助（如流血 I/II/III）。"""
    slugs: set[str] = set()
    if CACHE_SUPPORT_GEMS.exists():
        sg_html = CACHE_SUPPORT_GEMS.read_text(encoding="utf-8", errors="replace")
        slugs |= _extract_tab_slugs(sg_html, "SupportGems所有宝石")
    if CACHE_LINEAGE_SUPPORTS.exists():
        ls_html = CACHE_LINEAGE_SUPPORTS.read_text(encoding="utf-8", errors="replace")
        slugs |= _extract_tab_slugs(ls_html, "血脉辅助宝石")
        slugs |= _extract_tab_slugs(ls_html, "LineageSupportsRef")
    return slugs


def cmd_fetch():
    CACHE_PAGE.parent.mkdir(parents=True, exist_ok=True)
    ICONS_DIR.mkdir(parents=True, exist_ok=True)

    for url, dest, label in [
        (PAGE_URL, CACHE_PAGE, "宝石总页"),
        *((f"{BASE}/cn/{page}", CACHE_PAGE.with_name(page + ".html"), page) for page in ITEM_SKILL_PAGES),
        (BASE + "/cn/Support_Gems", CACHE_SUPPORT_GEMS, "辅助宝石分阶页"),
        (BASE + "/cn/Lineage_Supports", CACHE_LINEAGE_SUPPORTS, "血脉辅助页"),
    ]:
        if not dest.exists() or dest.stat().st_size < 10000:
            print(f"下载{label}: {url}")
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=60) as r:
                dest.write_bytes(r.read())

    entries = load_gem_entries()
    print(f"共解析 {len(entries)} 个正式宝石/技能，开始并发抓取悬浮详情...")

    failed_h = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=16) as ex:
        futs = {ex.submit(fetch_hover, e["hover_url"]): e for e in entries}
        for i, fut in enumerate(concurrent.futures.as_completed(futs), 1):
            try:
                fut.result()
            except Exception:
                failed_h += 1
            if i % 150 == 0 or i == len(entries):
                print(f"  [悬浮详情] {i}/{len(entries)} (失败 {failed_h})")

    # 下载图标
    obtainable = load_obtainable_support_slugs()
    icon_tasks = []
    for e in entries:
        hp = hover_cache_path(e["hover_url"])
        raw = hp.read_text(encoding="utf-8", errors="replace") if hp.exists() else ""
        gem = parse_gem_hover(e, raw)
        if len(obtainable) > 50 and gem["category"] in SUPPORT_CATEGORIES and gem["slug"] not in obtainable:
            continue
        if gem["icon_url"] and gem["icon_file"]:
            icon_tasks.append((gem["icon_url"], SKILLS_DIR / gem["icon_file"]))

    print(f"开始检查/下载 {len(icon_tasks)} 张宝石图标...")
    ok_i, fail_i = 0, 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=16) as ex:
        futs = [ex.submit(fetch_icon, u, dest) for u, dest in icon_tasks]
        for i, fut in enumerate(concurrent.futures.as_completed(futs), 1):
            if fut.result():
                ok_i += 1
            else:
                fail_i += 1
            if i % 200 == 0 or i == len(icon_tasks):
                print(f"  [图标] {i}/{len(icon_tasks)} (就绪 {ok_i}, 失败 {fail_i})")


def load_overlay() -> dict:
    if not OVERLAY_FILE.exists():
        return {}
    return json.loads(OVERLAY_FILE.read_text(encoding="utf-8"))


def apply_overlay(gem: dict) -> dict:
    """仅当编年史 /cn/ 尚未提供中文名时，用译制表兜底补齐。"""
    if re.search(r"[\u4e00-\u9fff]", gem.get("name") or ""):
        return gem
    names = load_overlay().get("names") or {}
    cn = names.get(gem.get("slug", ""))
    if cn:
        gem["name"] = cn
    return gem


def cmd_build():
    if not CACHE_PAGE.exists():
        raise FileNotFoundError(f"请先运行 fetch: {CACHE_PAGE}")

    entries = load_gem_entries()

    SKILLS_DIR.mkdir(parents=True, exist_ok=True)
    MD_DIR.mkdir(parents=True, exist_ok=True)

    # 以本期 Gem 总表和暗金卡片实际链接的技能为准，剔除旧版本条目。
    # 但同 slug 的增强字段（等级表 / 推荐辅助 / Supported By）从旧库原样继承。
    previous: dict[str, dict] = {}
    if SKILLS_JSONL.exists():
        for ln in SKILLS_JSONL.read_text(encoding="utf-8").splitlines():
            if ln.strip():
                old = json.loads(ln)
                previous[old.get("slug", "")] = old

    obtainable_supports = load_obtainable_support_slugs()
    has_support_filter = len(obtainable_supports) > 50

    merged: OrderedDict[str, dict] = OrderedDict()
    dropped_supports: list[str] = []
    kept = 0
    for e in entries:
        hp = hover_cache_path(e["hover_url"])
        raw = hp.read_text(encoding="utf-8", errors="replace") if hp.exists() else ""
        gem = apply_overlay(parse_gem_hover(e, raw))
        if has_support_filter and gem.get("category") == "辅助宝石" and gem["slug"] not in obtainable_supports:
            dropped_supports.append(f"{gem['name']}({gem['slug']})")
            continue
        prev = previous.get(gem["slug"]) or {}
        for key in ENRICH_KEYS:
            if key in prev:
                gem[key] = prev[key]
                kept += 1
        merged[gem["slug"]] = gem
    if dropped_supports:
        print(f"已剔除 {len(dropped_supports)} 个已删除/不可获取的旧版辅助宝石（如 {', '.join(dropped_supports[:6])}）")
    if kept:
        print(f"已继承 {len([1 for v in previous.values() if any(k in v for k in ENRICH_KEYS)])} 个条目的增强字段")

    all_gems = list(merged.values())
    all_gems.extend(s for s in previous.values()
                    if s.get("page_slug") in merged and s["page_slug"] in obtainable_supports)
    split_shared_supports(all_gems, CACHE_PAGE.parent / "gem_pages")
    normalize_gem_effects(all_gems)
    clean_skill_links(all_gems)
    with open(SKILLS_JSONL, "w", encoding="utf-8") as f:
        for g in all_gems:
            f.write(json.dumps(g, ensure_ascii=False) + "\n")

    # 按 category 输出 Markdown
    by_cat: OrderedDict[str, list[dict]] = OrderedDict()
    for g in all_gems:
        by_cat.setdefault(g.get("category", "技能宝石"), []).append(g)

    written: set[str] = set()
    for cat, items in by_cat.items():
        lines = [f"# 流放之路2 {cat}（共 {len(items)} 个）", "", f"数据来源：{PAGE_URL}", ""]
        for g in items:
            lines.append(f"## {g['name']}（{g.get('type_line') or g.get('gem_color', '')}）")
            lines.append("")
            meta = [f"分类：{cat}", f"颜色：{g.get('gem_color', '')}"]
            if g.get("tags"):
                meta.append(f"标签：{g['tags']}")
            if g.get("requirements"):
                meta.append(g["requirements"])
            lines.append("- " + " | ".join(meta))
            if g.get("properties"):
                lines.append("- 属性：" + " / ".join(g["properties"]))
            if g.get("description"):
                lines.append(f"- 说明：{g['description'].replace(chr(10), ' ')}")
            if g.get("explicit_mods"):
                lines.append("- 效果：")
                for m in g["explicit_mods"]:
                    lines.append(f"  - {m}")
            if g.get("quality_mods"):
                lines.append("- 品质额外效果：" + " / ".join(g["quality_mods"]))
            lines.append("")
        fname = safe_filename(cat) + ".md"
        written.add(fname)
        (MD_DIR / fname).write_text("\n".join(lines), encoding="utf-8")

    for stale in MD_DIR.glob("*.md"):
        if stale.name not in written:
            stale.unlink()

    # README
    readme = [
        "# 流放之路2（PoE2）全量技能与宝石库",
        "",
        f"- 数据来源：[宝石总表]({PAGE_URL})、[暗金列表]({BASE}/cn/Unique_item)、[未生巫妖专属词缀]({BASE}/cn/The_Unborn_Lich)",
        f"- 生成时间：{time.strftime('%Y-%m-%d %H:%M')}",
        f"- 技能/宝石总数：{len(all_gems)} 个",
        "- 结构化数据：`poe2_skills.jsonl`",
        "- 图标目录：`icons/`",
        "",
        "| 分类 | 数量 | Markdown 文件 |",
        "|---|---|---|",
    ]
    for cat, items in by_cat.items():
        readme.append(f"| {cat} | {len(items)} | md/{safe_filename(cat)}.md |")
    (SKILLS_DIR / "README.md").write_text("\n".join(readme) + "\n", encoding="utf-8")

    print(f"构建完成：共 {len(all_gems)} 个技能/宝石 -> {SKILLS_JSONL}")
    for cat, items in by_cat.items():
        print(f"  - {cat}: {len(items)}")


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else ""
    if cmd == "fetch":
        cmd_fetch()
    elif cmd == "build":
        cmd_build()
    else:
        print(__doc__)
