#!/usr/bin/env python3
"""
补抓 poe2db.tw/cn 暗金装备的详细悬浮卡片、自带技能详情（单独存为技能库）与机制关键词词典。

输出：
  - output/uniques/poe2_uniques.jsonl   (补充 english_name / flavour_text / detailed_properties / granted_skills / keywords_used)
  - output/skills/poe2_skills.jsonl     (独立技能库文件，方便后续导入全量技能)
  - output/skills/icons/                (技能图标)
  - output/keywords/poe2_keywords.jsonl (游戏机制关键词解释词典)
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

BASE = "https://poe2db.tw"
PAGE_URL = BASE + "/cn/Unique_item"
ROOT = Path(__file__).resolve().parent
CACHE_PAGE = ROOT / "cache" / "Unique_item.html"
HOVER_CACHE = ROOT / "cache" / "hover"

UNIQUES_JSONL = ROOT / "output" / "uniques" / "poe2_uniques.jsonl"
SKILLS_DIR = ROOT / "output" / "skills"
SKILLS_JSONL = SKILLS_DIR / "poe2_skills.jsonl"
SKILL_ICONS_DIR = SKILLS_DIR / "icons"
KEYWORDS_DIR = ROOT / "output" / "keywords"
KEYWORDS_JSONL = KEYWORDS_DIR / "poe2_keywords.jsonl"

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


def fetch_cached(url: str, sub: str) -> str:
    HOVER_CACHE.mkdir(parents=True, exist_ok=True)
    h = hashlib.sha1(url.encode("utf-8")).hexdigest()[:16]
    dest = HOVER_CACHE / f"{sub}_{h}.html"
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
            time.sleep(1.2 * (attempt + 1))
    raise RuntimeError(f"GET {url} failed: {last_err}")


def fetch_bytes(url: str, dest: Path) -> bool:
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


def parallel_fetch(url_map: dict[str, str], sub: str, label: str, workers: int = 12) -> dict[str, str]:
    """url_map: {key: url} -> {key: html}"""
    out: dict[str, str] = {}
    failed = 0
    total = len(url_map)
    print(f"[{label}] 准备抓取 {total} 条...")

    def worker(k: str, u: str):
        try:
            return k, fetch_cached(u, sub), None
        except Exception as e:
            return k, "", str(e)

    with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as ex:
        futs = [ex.submit(worker, k, u) for k, u in url_map.items()]
        for i, fut in enumerate(concurrent.futures.as_completed(futs), 1):
            k, text, err = fut.result()
            if err:
                failed += 1
            else:
                out[k] = text
            if i % 100 == 0 or i == total:
                print(f"  [{label}] 进度 {i}/{total} (失败 {failed})")
    return out


def parse_unique_hover(slug: str, raw: str) -> dict:
    props = [clean_inline(x) for x in re.findall(r'<div class="property">(.*?)</div>', raw, re.S)]
    props = [p for p in props if p]
    flavour_m = re.search(r'<div class="[^"]*FlavourText[^"]*">(.*?)</div>', raw, re.S | re.I)
    flavour = clean(flavour_m.group(1)) if flavour_m else ""

    # 英文原名通常在 FlavourText 后面的 <div> 中
    eng = ""
    for pat in (
        r'<div class="[^"]*FlavourText[^"]*">.*?</div>\s*<div[^>]*>\s*([A-Za-z0-9\'\- ,:\.]+)\s*</div>',
        r'<div class="[^"]*text-uppercase[^"]*">([^<]+)</div>',
    ):
        m = re.search(pat, raw, re.S | re.I)
        if m:
            eng = clean_inline(m.group(1))
            break
    if not eng:
        eng = urllib.parse.unquote(slug).replace("_", " ")

    # 提取自带技能链接与关键词（涵盖 gem_blue / gem_red / gem_green / gemitem 等）
    skills = []
    for hover_raw, href, sname in re.findall(
        r'<a class="gem[^"]*" data-hover="([^"]+)" href="([^"]+)">([^<]+)</a>', raw
    ):
        s_slug = href.rsplit("/", 1)[-1]
        skills.append({
            "slug": s_slug,
            "name": clean_inline(sname),
            "hover_url": normalize_hover_url(hover_raw),
        })

    kw_names = []
    for _, kname in re.findall(r'<span class="KeywordPopups" data-hover="([^"]+)">([^<]+)</span>', raw):
        kn = clean_inline(kname)
        if kn and kn not in kw_names:
            kw_names.append(kn)

    return {
        "english_name": eng,
        "flavour_text": flavour,
        "detailed_properties": props,
        "granted_skills": skills,
        "keywords_used": kw_names,
    }


def parse_skill_hover(slug: str, fallback_name: str, raw: str) -> dict:
    icon_m = re.search(r'class="gemSkill"[^>]*src="([^"]+)"|src="([^"]+)"[^>]*class="gemSkill"', raw)
    icon_url = html.unescape((icon_m.group(1) or icon_m.group(2)) if icon_m else "")

    names = [clean_inline(x) for x in re.findall(r'<div class="itemName[^"]*">\s*<span class="lc">(.*?)</span>', raw, re.S)]
    name = names[0] if names else fallback_name
    type_line = names[1] if len(names) > 1 else ""

    props = [clean_inline(x) for x in re.findall(r'<div class="property">(.*?)</div>', raw, re.S)]
    props = [p for p in props if p]
    tags = props[0] if props else ""
    stat_props = props[1:] if len(props) > 1 else []

    req_m = re.search(r'<div class="requirements">(.*?)</div>', raw, re.S)
    requirements = clean_inline(req_m.group(1)) if req_m else ""

    sec_m = re.search(r'<div class="secDescrText">(.*?)</div>', raw, re.S)
    description = clean(sec_m.group(1)) if sec_m else ""

    explicit_mods = [clean_inline(x) for x in re.findall(r'<div class="explicitMod">(.*?)</div>', raw, re.S)]
    # 过滤掉编年史末尾带 [数字] 的引擎内部调试行，保持游戏内展示干净
    explicit_mods = [m for m in explicit_mods if m and not re.search(r"\[[-]?\d+\]$", m)]

    qual_mods = [clean_inline(x) for x in re.findall(r'<div class="qualityMod">(.*?)</div>', raw, re.S)]
    qual_mods = [m for m in qual_mods if m]

    # 英文名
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
        type_line=type_line,
        tags=tags,
        properties=stat_props,
        requirements=requirements,
        description=description,
        explicit_mods=explicit_mods,
        quality_mods=qual_mods,
        source="暗金自带技能",
        url=f"{BASE}/cn/{slug}",
        icon_url=icon_url,
        icon_file=icon_file,
    )


def parse_keyword_hover(hover_url: str, aliases: list[str], raw: str) -> dict | None:
    hdr_m = re.search(r'<h5 class="card-header">(.*?)</h5>', raw, re.S)
    body_m = re.search(r'<div class="keyword-body">(.*?)</div>\s*</div>', raw, re.S)
    if not body_m:
        body_m = re.search(r'<div class="card-body">(.*?)</div>\s*</div>', raw, re.S)
    desc = clean(body_m.group(1)) if body_m else ""
    if not desc:
        return None
    title = clean_inline(hdr_m.group(1)) if hdr_m else (aliases[0] if aliases else "")
    slug_m = re.search(r'<h5 class="card-header">\s*<a[^>]*href="([^"]+)"', raw, re.S)
    slug = slug_m.group(1).rsplit("/", 1)[-1] if slug_m else safe_filename(title)
    all_aliases = []
    for a in [title] + list(aliases):
        a = a.strip()
        if a and a not in all_aliases:
            all_aliases.append(a)
    return OrderedDict(
        slug=slug,
        name=title,
        aliases=all_aliases,
        description=desc,
        hover_url=hover_url,
    )


def main():
    if not CACHE_PAGE.exists() or not UNIQUES_JSONL.exists():
        print("请先运行 scrape_poe2db_uniques.py fetch && build")
        sys.exit(1)

    page_html = CACHE_PAGE.read_text(encoding="utf-8")

    # 1. 收集暗金悬浮卡片链接
    unique_hover_urls: dict[str, str] = {}
    for hover_raw, slug in re.findall(r'<a class="UniqueItem" data-hover="([^"]+)" href="/cn/([^"]+)"', page_html):
        unique_hover_urls[slug] = normalize_hover_url(hover_raw)

    # 2. 收集页面里已有的技能和关键词悬浮链接
    skill_hover_urls: dict[str, tuple[str, str]] = {}  # slug -> (name, url)
    for hover_raw, href, sname in re.findall(
        r'<a class="gem[^"]*" data-hover="([^"]+)" href="([^"]+)">([^<]+)</a>', page_html
    ):
        s_slug = href.rsplit("/", 1)[-1]
        skill_hover_urls[s_slug] = (clean_inline(sname), normalize_hover_url(hover_raw))

    kw_hover_aliases: dict[str, set[str]] = {}  # url -> set(alias)
    for hover_raw, kname in re.findall(r'<span class="KeywordPopups" data-hover="([^"]+)">([^<]+)</span>', page_html):
        u = normalize_hover_url(hover_raw)
        kw_hover_aliases.setdefault(u, set()).add(clean_inline(kname))

    # 3. 并发抓取暗金详细悬浮卡片
    unique_raws = parallel_fetch(unique_hover_urls, "uniq", "暗金详细卡片", workers=12)

    unique_details: dict[str, dict] = {}
    for slug, raw in unique_raws.items():
        det = parse_unique_hover(slug, raw)
        unique_details[slug] = det
        # 顺手把详情卡片里新发现的技能和关键词也收集起来
        for sk in det["granted_skills"]:
            if sk["slug"] not in skill_hover_urls:
                skill_hover_urls[sk["slug"]] = (sk["name"], sk["hover_url"])
        for hover_raw, kname in re.findall(r'<span class="KeywordPopups" data-hover="([^"]+)">([^<]+)</span>', raw):
            u = normalize_hover_url(hover_raw)
            kw_hover_aliases.setdefault(u, set()).add(clean_inline(kname))

    # 4. 并发抓取自带技能悬浮详情 + 下载技能图标
    skill_url_map = {slug: url for slug, (_, url) in skill_hover_urls.items()}
    skill_raws = parallel_fetch(skill_url_map, "skill", "暗金自带技能", workers=10)

    SKILLS_DIR.mkdir(parents=True, exist_ok=True)
    SKILL_ICONS_DIR.mkdir(parents=True, exist_ok=True)

    skills_list = []
    icon_tasks = []
    for slug, raw in sorted(skill_raws.items()):
        fallback_name = skill_hover_urls[slug][0]
        sk = parse_skill_hover(slug, fallback_name, raw)
        skills_list.append(sk)
        if sk["icon_url"] and sk["icon_file"]:
            icon_tasks.append((sk["icon_url"], SKILLS_DIR / sk["icon_file"]))

    if icon_tasks:
        print(f"[技能图标] 下载 {len(icon_tasks)} 张...")
        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as ex:
            list(ex.map(lambda t: fetch_bytes(t[0], t[1]), icon_tasks))

    # 写独立技能库文件（如果已有其他来源技能，保留并更新暗金自带技能）
    existing_skills: OrderedDict[str, dict] = OrderedDict()
    if SKILLS_JSONL.exists():
        for ln in SKILLS_JSONL.read_text(encoding="utf-8").splitlines():
            if ln.strip():
                obj = json.loads(ln)
                existing_skills[obj["slug"]] = obj
    for sk in skills_list:
        existing_skills[sk["slug"]] = sk
    with open(SKILLS_JSONL, "w", encoding="utf-8") as f:
        for sk in existing_skills.values():
            f.write(json.dumps(sk, ensure_ascii=False) + "\n")
    print(f"已写入独立技能库：{SKILLS_JSONL}（共 {len(existing_skills)} 条技能）")

    # 5. 并发抓取机制关键词词典
    kw_url_map = {u: u for u in kw_hover_aliases.keys()}
    kw_raws = parallel_fetch(kw_url_map, "kw", "机制关键词词典", workers=14)

    KEYWORDS_DIR.mkdir(parents=True, exist_ok=True)
    kw_by_slug: OrderedDict[str, dict] = OrderedDict()
    for u, raw in kw_raws.items():
        parsed = parse_keyword_hover(u, sorted(kw_hover_aliases.get(u, set())), raw)
        if not parsed:
            continue
        kslug = parsed["slug"]
        if kslug in kw_by_slug:
            for a in parsed["aliases"]:
                if a not in kw_by_slug[kslug]["aliases"]:
                    kw_by_slug[kslug]["aliases"].append(a)
        else:
            kw_by_slug[kslug] = parsed

    with open(KEYWORDS_JSONL, "w", encoding="utf-8") as f:
        for kw in kw_by_slug.values():
            f.write(json.dumps(kw, ensure_ascii=False) + "\n")
    print(f"已写入机制关键词词典：{KEYWORDS_JSONL}（共 {len(kw_by_slug)} 条词条）")

    # 6. 回写增强字段到 poe2_uniques.jsonl
    uniques = [
        json.loads(ln)
        for ln in UNIQUES_JSONL.read_text(encoding="utf-8").splitlines()
        if ln.strip()
    ]
    skill_icon_map = {sk["slug"]: sk["icon_file"] for sk in existing_skills.values()}
    enriched = 0
    for u in uniques:
        slug = u.get("slug", "")
        det = unique_details.get(slug)
        if det:
            enriched += 1
            u["english_name"] = det["english_name"]
            u["flavour_text"] = det["flavour_text"]
            u["detailed_properties"] = det["detailed_properties"]
            # 列表卡片与词缀同步更新，详细浮窗有时缺失技能或仍使用旧译名。
            u["granted_skills"] = u.get("granted_skills") or [
                {
                    "slug": sk["slug"],
                    "name": sk["name"],
                    "icon_file": skill_icon_map.get(sk["slug"], ""),
                }
                for sk in det["granted_skills"]
            ]
            u["keywords_used"] = det["keywords_used"]
        else:
            u.setdefault("english_name", urllib.parse.unquote(slug).replace("_", " "))
            u.setdefault("flavour_text", "")
            u.setdefault("detailed_properties", u.get("properties") or [])
            u.setdefault("granted_skills", [])
            u.setdefault("keywords_used", [])

    with open(UNIQUES_JSONL, "w", encoding="utf-8") as f:
        for u in uniques:
            f.write(json.dumps(u, ensure_ascii=False) + "\n")
    print(f"已更新暗金库：{UNIQUES_JSONL}（成功补全详细卡片 {enriched}/{len(uniques)} 件）")


if __name__ == "__main__":
    main()
