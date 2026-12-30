#!/usr/bin/env python3
"""
抓取并构建 PoE2 中英双语「灵体与驯服野兽」完整离线库（Python 3.9+ 零三方依赖）：
  - 数据来源：
    1. https://poe2db.tw/{cn,us}/Monster  (#怪物 / #Monster -> 全部可束缚灵体索引)
    2. https://poe2db.tw/{cn,us}/Beast    (#野兽怪物 / #BeastMonster -> 全部可驯服野兽及精魂保留%)
    3. https://poe2db.tw/{cn,us}/{slug}   (各怪物详情页 -> 灵体精魂消耗、四抗、区域、变体、技能、攻速、分类)
  - 输出：
    - output/monsters/poe2_spectres.jsonl
    - output/en/monsters/poe2_spectres.jsonl
  - 本地 HTML 缓存：
    - cache/spectres/{cn,us}/  (.gitignore 已忽略)

用法:
  python scrape_poe2db_spectres.py fetch        # 抓取索引与详情页到 cache/
  python scrape_poe2db_spectres.py build        # 从 cache/ 构建中英双语 JSONL
  python scrape_poe2db_spectres.py all          # fetch + build
"""
from __future__ import annotations

import argparse
import concurrent.futures
import hashlib
import html
import json
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import OrderedDict
from pathlib import Path

BASE = "https://poe2db.tw"
ROOT = Path(__file__).resolve().parent
CACHE_DIR = ROOT / "cache" / "spectres"
HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                  "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
}

GENERIC_SKILLS = {
    "MeleeAtAnimationSpeed",
    "MeleeAtAnimationSpeedUnique",
    "Melee",
    "FaceLastTarget",
    "MonsterWait",
    "Wait",
    "EmptyActionSpell",
    "EmptyActionAttack",
    "ChangeToStance1",
    "ChangeToStance2",
    "WalkEmerge",
}


def clean_html(s: str | None) -> str:
    if not s:
        return ""
    s = re.sub(r"<br\s*/?>", " / ", s)
    s = re.sub(r"<[^>]+>", " ", s)
    s = html.unescape(s)
    return re.sub(r"\s+", " ", s).strip()


def safe_cache_name(slug: str) -> str:
    decoded = urllib.parse.unquote(slug)
    cleaned = re.sub(r"[^A-Za-z0-9_.-]+", "_", decoded).strip("._")
    h = hashlib.md5(slug.encode("utf-8")).hexdigest()[:8]
    if not cleaned:
        return f"slug_{h}.html"
    return f"{cleaned[:90]}_{h}.html"


def fetch_url(url: str, dst: Path, force: bool = False, retries: int = 3) -> tuple[bool, str]:
    if not force and dst.exists() and dst.stat().st_size > 2000:
        return True, "cached"
    dst.parent.mkdir(parents=True, exist_ok=True)
    last_err = ""
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, headers=HEADERS)
            with urllib.request.urlopen(req, timeout=25) as resp:
                data = resp.read()
            if len(data) < 500:
                last_err = f"short response ({len(data)}B)"
            else:
                tmp = dst.with_suffix(".tmp")
                tmp.write_bytes(data)
                tmp.replace(dst)
                return True, "fetched"
        except urllib.error.HTTPError as e:
            last_err = f"HTTP {e.code}"
            if e.code == 404:
                return False, last_err
            time.sleep(1.0 * (attempt + 1))
        except Exception as e:
            last_err = str(e)
            time.sleep(1.0 * (attempt + 1))
    return False, last_err


def parse_index_tables(monster_html: str, beast_html: str, lang: str) -> dict[str, dict]:
    """解析 Monster#怪物 与 Beast#野兽怪物 两个索引表，返回按 slug 合并后的资格与基础索引。"""
    prefix = "cn" if lang == "zh" else "us"
    entries: dict[str, dict] = OrderedDict()

    # 1. Monster#怪物 (or #Monster): 全部可作为灵体的怪物
    m_pane = "怪物" if lang == "zh" else "Monster"
    idx = monster_html.find(f'id="{m_pane}"')
    if idx >= 0:
        tb = re.search(r"<tbody[^>]*>(.*?)</tbody>", monster_html[idx:], re.S)
        if tb:
            for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", tb.group(1), re.S):
                tds = re.findall(r"<td[^>]*>(.*?)</td>", tr, re.S)
                if len(tds) < 4:
                    continue
                m_href = re.search(rf'href="/{prefix}/([^"]+)"', tds[0])
                slug = m_href.group(1) if m_href else ""
                name = clean_html(tds[0])
                if not slug or not name:
                    continue
                can_spectre = "fa-check" in tds[3] and "fa-x" not in tds[3]
                dmg_pct = clean_html(tds[1])
                life_pct = clean_html(tds[2])
                if slug not in entries:
                    entries[slug] = {
                        "slug": slug,
                        "name": name,
                        "damage_pct": dmg_pct,
                        "life_pct": life_pct,
                        "can_spectre": can_spectre,
                        "can_tame": False,
                        "tame_spirit": "",
                        "url": f"{BASE}/{prefix}/{slug}",
                    }
                else:
                    entries[slug]["can_spectre"] = entries[slug]["can_spectre"] or can_spectre

    # 2. Beast#野兽怪物 (or #BeastMonster): 全部可驯服野兽及精魂保留%
    b_pane = "野兽怪物" if lang == "zh" else "BeastMonster"
    bidx = beast_html.find(f'id="{b_pane}"')
    if bidx >= 0:
        btb = re.search(r"<tbody[^>]*>(.*?)</tbody>", beast_html[bidx:], re.S)
        if btb:
            for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", btb.group(1), re.S):
                tds = re.findall(r"<td[^>]*>(.*?)</td>", tr, re.S)
                if len(tds) < 5:
                    continue
                m_href = re.search(rf'href="/{prefix}/([^"]+)"', tds[0])
                slug = m_href.group(1) if m_href else ""
                name = clean_html(tds[0])
                if not slug or not name:
                    continue
                can_spectre = "fa-check" in tds[3] and "fa-x" not in tds[3]
                tame_cost = "" if "fa-x" in tds[4] else clean_html(tds[4])
                can_tame = bool(tame_cost)
                dmg_pct = clean_html(tds[1])
                life_pct = clean_html(tds[2])
                if slug not in entries:
                    entries[slug] = {
                        "slug": slug,
                        "name": name,
                        "damage_pct": dmg_pct,
                        "life_pct": life_pct,
                        "can_spectre": can_spectre,
                        "can_tame": can_tame,
                        "tame_spirit": tame_cost,
                        "url": f"{BASE}/{prefix}/{slug}",
                    }
                else:
                    entries[slug]["can_spectre"] = entries[slug]["can_spectre"] or can_spectre
                    if can_tame:
                        entries[slug]["can_tame"] = True
                        if not entries[slug]["tame_spirit"]:
                            entries[slug]["tame_spirit"] = tame_cost

    return entries


def _parse_int(s: str) -> int | None:
    m = re.search(r"\d+", s or "")
    return int(m.group(0)) if m else None


def _parse_float(s: str) -> float | None:
    m = re.search(r"\d+(?:\.\d+)?", s or "")
    return float(m.group(0)) if m else None


def _clean_attack_time(s: str) -> str:
    m = re.search(r"(\d+(?:\.\d+)?)", s or "")
    return f"{m.group(1)}s" if m else ""


def parse_monster_detail(raw: str, lang: str) -> dict:
    """解析单个怪物详情页，提取每个变体的灵体精魂、抗性、区域、标签、攻速与技能。"""
    panes = list(re.finditer(
        r'<div[^>]*id="([^"]+)"[^>]*class="[^"]*tab-pane[^"]*"|'
        r'<div[^>]*class="[^"]*tab-pane[^"]*"[^>]*id="([^"]+)"',
        raw,
    ))
    chunks: list[tuple[str, str]] = []
    if panes:
        for i, m in enumerate(panes):
            pid = m.group(1) or m.group(2)
            end = panes[i + 1].start() if i + 1 < len(panes) else len(raw)
            seg = raw[m.start():end]
            # 跳过同名页面上的技能宝石/天赋/涂油/商城等非怪物 tab
            if 'data-category="MonsterVarieties"' not in seg:
                continue
            chunks.append((pid, seg))
    if not chunks:
        # 单变体页面：截取怪物卡片主体区域
        main_start = raw.find("monsterNormalPopup")
        if main_start < 0:
            main_start = raw.find('data-category="MonsterVarieties"')
        if main_start > 500:
            chunks.append(("default", raw[max(0, main_start - 800):]))
        else:
            chunks.append(("default", raw))

    variants: list[dict] = []
    page_category = ""

    for pid, ch in chunks:
        # 1. 怪物类别（人形 / 野兽 / 恶魔 / 亡灵 / 构造体 等，严格匹配 Category*.webp 图标行）
        if not page_category:
            m_cat = re.search(
                r'EntityDisplay/Category([A-Za-z]+)\.webp[^>]*>\s*([^<]{1,24})<',
                ch,
                re.S,
            )
            if m_cat:
                c_txt = clean_html(m_cat.group(2))
                if c_txt:
                    page_category = c_txt

        # 2. 变体是否标记可束缚灵体
        m_sp_flag = re.search(r"<tr><th>Spectre<td>(.*?)(?:<tr>|</table>)", ch, re.S)
        variant_spectre = False
        if m_sp_flag:
            variant_spectre = "fa-check" in m_sp_flag.group(1) and "fa-x" not in m_sp_flag.group(1)

        # 3. KV 属性盒
        kv: dict[str, str] = {}
        spec_spirit_int: int | None = None
        spec_resists: list[str] = []
        tame_spirit_str = ""
        tame_resists: list[str] = []
        for m in re.finditer(r'<div class="th">(.*?)</div>\s*<div>(.*?)</div>', ch, re.S):
            k_html, v_html = m.group(1), m.group(2)
            k = clean_html(k_html)
            v = clean_html(v_html)
            tt = re.search(r'data-bs-title="([^"]+)"', k_html)
            if tt:
                role = tt.group(1)
                if role == "Spectre" and k in ("保留", "Reservation"):
                    spec_spirit_int = _parse_int(v)
                elif role == "Spectre" and k in ("抗性", "Resistance"):
                    spec_resists = re.findall(r"-?\d+%", v)[:4]
                elif role == "Tame Beast" and k in ("保留", "Reservation"):
                    tame_spirit_str = v
                elif role == "Tame Beast" and k in ("抗性", "Resistance"):
                    tame_resists = re.findall(r"-?\d+%", v)[:4]
            else:
                if k and k not in kv:
                    kv[k] = v

        # 4. 出现区域（优先从 <tr><th>Area<td> 提取，兜底 区域: 行）
        areas: list[str] = []
        m_area = re.search(r"<tr><th>(?:Area|区域)<td>(.*?)(?:<tr>|</table>)", ch, re.S)
        if m_area:
            areas = [clean_html(a) for a in re.findall(r"<a[^>]*>(.*?)</a>", m_area.group(1), re.S)]
        if not areas:
            m_area2 = re.search(r"(?:区域|Area)\s*[:：]\s*(.*?)</div>", ch, re.S)
            if m_area2:
                areas = [clean_html(a) for a in re.findall(r"<a[^>]*>(.*?)</a>", m_area2.group(1), re.S)]
        areas = [a for a in dict.fromkeys(areas) if a]

        # 5. Tags
        tags: list[str] = []
        m_tags = re.search(r"<tr><th>Tags<td>(.*?)(?:<tr>|</table>)", ch, re.S)
        if m_tags:
            tags = [clean_html(t) for t in re.findall(r"<i[^>]*>(.*?)</i>|<a[^>]*>(.*?)</a>", m_tags.group(1), re.S) for t in t if clean_html(t)]
        tags = list(dict.fromkeys(tags))

        # 6. 技能列表
        skills: list[str] = []
        for sm in re.finditer(r'<div class="TitleBar TextGem">(.*?)</div>', ch, re.S):
            sname = clean_html(sm.group(1))
            if sname:
                skills.append(sname)
        skills = list(dict.fromkeys(skills))
        # 优先保留非通用技能名
        non_generic = [s for s in skills if s not in GENERIC_SKILLS]
        if non_generic:
            skills = non_generic

        life_pct = kv.get("生命") or kv.get("Life") or ""
        damage_pct = kv.get("伤害") or kv.get("Damage") or ""
        attack_time = _clean_attack_time(kv.get("攻击时间") or kv.get("Attack Time") or "")
        meta_id = kv.get("Metadata") or pid

        # 过滤掉完全空内容的杂项 tab（如无 Metadata 且无保留值的 pane）
        if not kv and spec_spirit_int is None and not areas and not skills:
            continue

        variants.append({
            "id": meta_id,
            "can_spectre": variant_spectre,
            "spectre_spirit": spec_spirit_int,
            "spectre_resists": spec_resists,
            "tame_spirit": tame_spirit_str,
            "tame_resists": tame_resists,
            "life_pct": life_pct,
            "damage_pct": damage_pct,
            "attack_time": attack_time,
            "areas": areas,
            "tags": tags,
            "skills": skills,
        })

    # 若页面分类仍为空，根据 tags 推导友好分类
    if not page_category and variants:
        all_tags = set(variants[0].get("tags") or [])
        cat_map_zh = [
            ("beast", "野兽"),
            ("undead", "亡灵"),
            ("demon", "恶魔"),
            ("construct", "构造体"),
            ("humanoid", "人形"),
            ("eldritch", "古灵"),
            ("abyssal", "深渊"),
            ("insect", "昆虫"),
        ]
        cat_map_en = [
            ("beast", "Beast"),
            ("undead", "Undead"),
            ("demon", "Demon"),
            ("construct", "Construct"),
            ("humanoid", "Humanoid"),
            ("eldritch", "Eldritch"),
            ("abyssal", "Abyssal"),
            ("insect", "Insect"),
        ]
        for tk, label in (cat_map_zh if lang == "zh" else cat_map_en):
            if tk in all_tags:
                page_category = label
                break

    return {"category": page_category, "variants": variants}


def merge_monster_record(base_entry: dict, detail: dict, lang: str) -> OrderedDict:
    can_spectre = bool(base_entry["can_spectre"])
    can_tame = bool(base_entry["can_tame"])
    variants = detail.get("variants") or []

    # 仅筛选可作为灵体的变体来统计灵体精魂消耗；若全部变体未标 fa-check 但索引标了可灵体，则回退到全部变体
    sp_variants = [v for v in variants if v.get("can_spectre") and v.get("spectre_spirit") is not None]
    if can_spectre and not sp_variants:
        sp_variants = [v for v in variants if v.get("spectre_spirit") is not None]

    # 若索引未标可灵体但详情页确实标了 fa-check，也补正
    if not can_spectre and any(v.get("can_spectre") and v.get("spectre_spirit") is not None for v in variants):
        can_spectre = True
        sp_variants = [v for v in variants if v.get("can_spectre") and v.get("spectre_spirit") is not None]

    spirit_vals = sorted({v["spectre_spirit"] for v in sp_variants if v.get("spectre_spirit") is not None})
    if can_spectre and spirit_vals:
        sp_min, sp_max = spirit_vals[0], spirit_vals[-1]
        sp_str = str(sp_min) if sp_min == sp_max else f"{sp_min}-{sp_max}"
    else:
        sp_min, sp_max, sp_str = None, None, ""

    primary = sp_variants[0] if sp_variants else (variants[0] if variants else {})

    tame_str = base_entry.get("tame_spirit") or ""
    if can_tame and not tame_str and primary.get("tame_spirit"):
        tame_str = primary["tame_spirit"]
    tame_pct = _parse_float(tame_str) if tame_str else None

    resists = primary.get("spectre_resists") or primary.get("tame_resists") or []
    attack_time = primary.get("attack_time") or ""

    # 汇总区域与技能（优先来自可灵体变体，再补充其他变体）
    src_variants = sp_variants if sp_variants else variants
    areas: list[str] = []
    skills: list[str] = []
    for v in src_variants:
        for a in v.get("areas") or []:
            if a not in areas:
                areas.append(a)
        for sk in v.get("skills") or []:
            if sk not in skills:
                skills.append(sk)
    if not areas:
        for v in variants:
            for a in v.get("areas") or []:
                if a not in areas:
                    areas.append(a)
    non_generic_all = [sk for sk in skills if sk not in GENERIC_SKILLS]
    if non_generic_all:
        skills = non_generic_all

    # 精简变体摘要（按核心差异去重，最多保留 8 个）
    compact_variants: list[dict] = []
    seen_sig: set[tuple] = set()
    for v in src_variants:
        sig = (
            v.get("spectre_spirit") if can_spectre else None,
            v.get("life_pct", ""),
            v.get("damage_pct", ""),
            tuple(v.get("spectre_resists") or []),
            tuple((v.get("skills") or [])[:5]),
        )
        if sig in seen_sig:
            continue
        seen_sig.add(sig)
        cv: dict = OrderedDict(id=v.get("id", ""))
        if can_spectre and v.get("spectre_spirit") is not None:
            cv["spectre_spirit"] = v["spectre_spirit"]
        if v.get("life_pct"):
            cv["life_pct"] = v["life_pct"]
        if v.get("damage_pct"):
            cv["damage_pct"] = v["damage_pct"]
        if v.get("attack_time"):
            cv["attack_time"] = v["attack_time"]
        if v.get("spectre_resists"):
            cv["resists"] = v["spectre_resists"]
        if v.get("areas"):
            cv["areas"] = v["areas"][:6]
        if v.get("skills"):
            cv["skills"] = v["skills"][:6]
        compact_variants.append(cv)
        if len(compact_variants) >= 8:
            break

    dmg_pct = base_entry.get("damage_pct") or primary.get("damage_pct", "").rstrip("%")
    life_pct = base_entry.get("life_pct") or primary.get("life_pct", "").rstrip("%")

    rec = OrderedDict(
        slug=base_entry["slug"],
        name=base_entry["name"],
        category=detail.get("category") or "",
        damage_pct=dmg_pct,
        life_pct=life_pct,
        spectre_spirit=sp_str,
        spectre_spirit_min=sp_min,
        spectre_spirit_max=sp_max,
        tame_spirit=tame_str,
        tame_spirit_pct=tame_pct,
        resists=resists,
        attack_time=attack_time,
        areas=areas[:12],
        skills=skills[:10],
        variants=compact_variants if len(compact_variants) > 1 else [],
        url=base_entry["url"],
    )
    return rec


def fetch_all(langs: tuple[str, ...] = ("zh", "en"), workers: int = 12, force: bool = False) -> None:
    for lang in langs:
        prefix = "cn" if lang == "zh" else "us"
        lang_dir = CACHE_DIR / prefix
        lang_dir.mkdir(parents=True, exist_ok=True)
        print(f"[{lang}] Fetching Monster & Beast index pages...", flush=True)
        ok_m, st_m = fetch_url(f"{BASE}/{prefix}/Monster", lang_dir / "_index_Monster.html", force=force)
        ok_b, st_b = fetch_url(f"{BASE}/{prefix}/Beast", lang_dir / "_index_Beast.html", force=force)
        if not ok_m or not ok_b:
            raise RuntimeError(f"[{lang}] Failed to fetch index pages: Monster={st_m}, Beast={st_b}")

        m_html = (lang_dir / "_index_Monster.html").read_text(encoding="utf-8", errors="replace")
        b_html = (lang_dir / "_index_Beast.html").read_text(encoding="utf-8", errors="replace")
        entries = parse_index_tables(m_html, b_html, lang)
        slugs = list(entries.keys())
        print(f"[{lang}] Found {len(slugs)} unique monsters. Fetching detail pages (workers={workers})...", flush=True)

        fetched = 0
        cached = 0
        failed: list[tuple[str, str]] = []
        t0 = time.time()

        def _worker(slug: str) -> tuple[str, bool, str]:
            dst = lang_dir / safe_cache_name(slug)
            ok, st = fetch_url(f"{BASE}/{prefix}/{slug}", dst, force=force)
            return slug, ok, st

        with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as ex:
            for idx_done, (slug, ok, st) in enumerate(ex.map(_worker, slugs), 1):
                if ok:
                    if st == "cached":
                        cached += 1
                    else:
                        fetched += 1
                else:
                    failed.append((slug, st))
                if idx_done % 100 == 0 or idx_done == len(slugs):
                    elapsed = time.time() - t0
                    print(
                        f"[{lang}] Progress {idx_done}/{len(slugs)} "
                        f"(fetched={fetched}, cached={cached}, failed={len(failed)}, {elapsed:.1f}s)",
                        flush=True,
                    )
        if failed:
            print(f"[{lang}] Failed samples ({len(failed)} total): {failed[:10]}", flush=True)


def build_all(langs: tuple[str, ...] = ("zh", "en")) -> dict[str, dict]:
    # 先解析英文名映射，便于中文库附带 name_en（反之亦然）
    index_by_lang: dict[str, dict[str, dict]] = {}
    for lang in ("zh", "en"):
        prefix = "cn" if lang == "zh" else "us"
        lang_dir = CACHE_DIR / prefix
        m_path = lang_dir / "_index_Monster.html"
        b_path = lang_dir / "_index_Beast.html"
        if m_path.exists() and b_path.exists():
            index_by_lang[lang] = parse_index_tables(
                m_path.read_text(encoding="utf-8", errors="replace"),
                b_path.read_text(encoding="utf-8", errors="replace"),
                lang,
            )

    summary: dict[str, dict] = {}
    for lang in langs:
        prefix = "cn" if lang == "zh" else "us"
        lang_dir = CACHE_DIR / prefix
        entries = index_by_lang.get(lang)
        if not entries:
            raise RuntimeError(f"[{lang}] Missing index cache in {lang_dir}; run fetch first.")
        other_lang = "en" if lang == "zh" else "zh"
        other_index = index_by_lang.get(other_lang) or {}

        records: list[dict] = []
        missing_detail = 0
        for slug, base_entry in entries.items():
            dst = lang_dir / safe_cache_name(slug)
            if dst.exists():
                detail = parse_monster_detail(dst.read_text(encoding="utf-8", errors="replace"), lang)
            else:
                missing_detail += 1
                detail = {"category": "", "variants": []}
            rec = merge_monster_record(base_entry, detail, lang)
            other_entry = other_index.get(slug)
            if other_entry and other_entry.get("name"):
                rec["name_en" if lang == "zh" else "name_zh"] = other_entry["name"]
            records.append(rec)

        # 排序：优先可束缚灵体按精魂消耗升序，其余驯服野兽按保留%升序
        def _sort_key(r: dict):
            sp = r.get("spectre_spirit_min")
            tm = r.get("tame_spirit_pct")
            if sp is not None:
                return (0, sp, r.get("name", ""))
            if tm is not None:
                return (1, tm, r.get("name", ""))
            return (2, 9999, r.get("name", ""))

        records.sort(key=_sort_key)

        out_path = (
            ROOT / "output" / "monsters" / "poe2_spectres.jsonl"
            if lang == "zh"
            else ROOT / "output" / "en" / "monsters" / "poe2_spectres.jsonl"
        )
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(
            "\n".join(json.dumps(r, ensure_ascii=False) for r in records) + "\n",
            encoding="utf-8",
        )

        has_sp = sum(1 for r in records if r.get("spectre_spirit"))
        has_tm = sum(1 for r in records if r.get("tame_spirit"))
        has_area = sum(1 for r in records if r.get("areas"))
        has_sk = sum(1 for r in records if r.get("skills"))
        summary[lang] = {
            "total": len(records),
            "spectre_with_spirit": has_sp,
            "tame_with_spirit": has_tm,
            "with_areas": has_area,
            "with_skills": has_sk,
            "missing_detail": missing_detail,
            "size_kb": round(out_path.stat().st_size / 1024, 1),
        }
        print(f"[{lang}] Wrote {out_path}: {summary[lang]}", flush=True)
    return summary


def main() -> None:
    parser = argparse.ArgumentParser(description="Scrape PoE2 bilingual Spectres & Tame Beasts from poe2db.tw")
    parser.add_argument("action", choices=("fetch", "build", "all"), default="all", nargs="?")
    parser.add_argument("--workers", type=int, default=12)
    parser.add_argument("--force", action="store_true")
    args = parser.parse_args()

    if args.action in ("fetch", "all"):
        fetch_all(workers=args.workers, force=args.force)
    if args.action in ("build", "all"):
        build_all()


if __name__ == "__main__":
    main()
