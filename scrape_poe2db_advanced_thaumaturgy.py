#!/usr/bin/env python3
"""
抓取 poe2db.tw/cn/Advanced_Thaumaturgy 与 poe2db.tw/us/Advanced_Thaumaturgy
（古灵使徒斗士升华「进阶奇术」全部技能额外品质效果），并注入技能库 JSONL。

用法:
  python3 scrape_poe2db_advanced_thaumaturgy.py fetch   # 下载页面到 cache/
  python3 scrape_poe2db_advanced_thaumaturgy.py build   # 解析并注入 output/skills/ 与 output/en/skills/
"""
from __future__ import annotations

import html
import json
import re
import sys
import time
import urllib.request
from pathlib import Path

BASE = "https://poe2db.tw"
ROOT = Path(__file__).resolve().parent
CACHE_DIR = ROOT / "cache"
CN_CACHE = CACHE_DIR / "Advanced_Thaumaturgy_cn.html"
EN_CACHE = CACHE_DIR / "Advanced_Thaumaturgy_en.html"

CN_SKILLS = ROOT / "output" / "skills" / "poe2_skills.jsonl"
EN_SKILLS = ROOT / "output" / "en" / "skills" / "poe2_skills.jsonl"

UA = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/120.0 Safari/537.36"
)


def http_get(url: str) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=45) as r:
                return r.read().decode("utf-8", errors="replace")
        except Exception as e:  # noqa: BLE001
            print(f"  retry {attempt + 1}: {e}")
            time.sleep(2)
    raise RuntimeError(f"failed: {url}")


def clean_mod_lines(mod_html: str) -> list[str]:
    # 拆成行并去重（PoE2DB 多阶段技能常重复输出同一句额外品质）
    raw = re.sub(r"<br\s*/?>", "\n", mod_html)
    raw = re.sub(r"</div>\s*<div[^>]*>", "\n", raw)
    raw = re.sub(r"<[^>]+>", "", raw)
    raw = html.unescape(raw)
    lines = []
    for ln in raw.splitlines():
        s = re.sub(r"\s+", " ", ln).strip()
        # 剔除引擎内部残留行（如 `foo bar [0,30]`）
        if not s or re.fullmatch(r"[a-z0-9_ %+\-]+\[\s*-?\d+(?:\s*,\s*-?\d+)*\s*\]", s):
            continue
        if s not in lines:
            lines.append(s)
    return lines


def parse_at_page(page_html: str, lang_prefix: str) -> dict[str, list[str]]:
    pat = re.compile(
        rf'<div class="flex-grow-1 ms-2"><div><a[^>]*href="/{lang_prefix}/([^"]+)"[^>]*>[^<]+</a></div>'
        r'<div class="secondaryQualityMod">(.*?)</div></div>',
        re.S,
    )
    out: dict[str, list[str]] = {}
    for slug, mod_html in pat.findall(page_html):
        lines = clean_mod_lines(mod_html)
        if lines:
            existing = out.setdefault(slug, [])
            for ln in lines:
                if ln not in existing:
                    existing.append(ln)
    return out


def inject_skills(skills_path: Path, mapping: dict[str, list[str]]) -> tuple[int, int]:
    if not skills_path.exists():
        return 0, 0
    recs = [
        json.loads(ln)
        for ln in skills_path.read_text(encoding="utf-8").splitlines()
        if ln.strip()
    ]
    matched = 0
    for rec in recs:
        slug = rec.get("slug", "")
        if slug in mapping:
            rec["secondary_quality_mods"] = mapping[slug]
            matched += 1
        elif "secondary_quality_mods" not in rec:
            rec["secondary_quality_mods"] = []
    skills_path.write_text(
        "\n".join(json.dumps(r, ensure_ascii=False) for r in recs) + "\n",
        encoding="utf-8",
    )
    return matched, len(recs)


def cmd_fetch() -> None:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    for url, dest in [
        (f"{BASE}/cn/Advanced_Thaumaturgy", CN_CACHE),
        (f"{BASE}/us/Advanced_Thaumaturgy", EN_CACHE),
    ]:
        print("fetch:", url)
        dest.write_text(http_get(url), encoding="utf-8")
        time.sleep(1.0)


def cmd_build() -> None:
    if CN_CACHE.exists():
        cn_map = parse_at_page(CN_CACHE.read_text(encoding="utf-8"), "cn")
        m, tot = inject_skills(CN_SKILLS, cn_map)
        print(f"CN Advanced Thaumaturgy: parsed={len(cn_map)}, injected={m}/{tot}")
    if EN_CACHE.exists():
        en_map = parse_at_page(EN_CACHE.read_text(encoding="utf-8"), "us")
        m, tot = inject_skills(EN_SKILLS, en_map)
        print(f"EN Advanced Thaumaturgy: parsed={len(en_map)}, injected={m}/{tot}")


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else ""
    if cmd == "fetch":
        cmd_fetch()
    elif cmd == "build":
        cmd_build()
    else:
        print(__doc__)
