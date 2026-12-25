#!/usr/bin/env python3
"""
抓取 poe2db.tw/cn/Monster 与 poe2db.tw/us/Monster 的全部怪物词缀（MonsterMods）。

用法:
  python3 scrape_poe2db_monster_mods.py fetch   # 下载页面到 cache/（需要联网）
  python3 scrape_poe2db_monster_mods.py build   # 解析 cache/ 生成 output/monsters/ 与 output/en/monsters/
"""
from __future__ import annotations

import html
import json
import re
import sys
import time
import urllib.request
from collections import OrderedDict
from pathlib import Path

BASE = "https://poe2db.tw"
ROOT = Path(__file__).resolve().parent
CACHE_DIR = ROOT / "cache"
CN_CACHE = CACHE_DIR / "Monster_cn.html"
EN_CACHE = CACHE_DIR / "Monster_en.html"

OUT_CN_DIR = ROOT / "output" / "monsters"
OUT_CN_JSONL = OUT_CN_DIR / "poe2_monster_mods.jsonl"
OUT_CN_MD = OUT_CN_DIR / "monster_mods.md"

OUT_EN_DIR = ROOT / "output" / "en" / "monsters"
OUT_EN_JSONL = OUT_EN_DIR / "poe2_monster_mods.jsonl"

UA = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/120.0 Safari/537.36"
)


def clean(s: str | None) -> str:
    if not s:
        return ""
    s = re.sub(r"<br\s*/?>", " / ", s)
    s = re.sub(r"<[^>]+>", "", s)
    s = html.unescape(s)
    return re.sub(r"\s+", " ", s).strip()


def to_int(v: str) -> int:
    try:
        return int(str(v).strip())
    except (TypeError, ValueError):
        return 0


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


def parse_monster_mods(page_html: str, lang: str) -> list[dict]:
    idx = page_html.find('id="MonsterMods"')
    if idx < 0:
        raise RuntimeError(f"MonsterMods tab not found ({lang})")
    tb_m = re.search(r"<tbody[^>]*>(.*?)</tbody>", page_html[idx:], re.S)
    if not tb_m:
        raise RuntimeError(f"MonsterMods tbody not found ({lang})")

    url = f"{BASE}/{'cn' if lang == 'zh' else 'us'}/Monster#MonsterMods"
    rows = re.findall(r"<tr[^>]*>(.*?)</tr>", tb_m.group(1), re.S)
    out: list[dict] = []
    for r in rows:
        tds = re.findall(r"<td[^>]*>(.*?)</td>", r, re.S)
        if len(tds) < 4:
            continue
        mod_type = clean(tds[0])
        level = to_int(clean(tds[1]))
        name = clean(tds[2])
        text = clean(tds[3])
        if not text and not name:
            continue
        out.append(OrderedDict(
            mod_type=mod_type,
            level=level,
            name=name,
            text=text,
            url=url,
        ))
    return out


def cmd_fetch() -> None:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    for url, dest in [
        (f"{BASE}/cn/Monster", CN_CACHE),
        (f"{BASE}/us/Monster", EN_CACHE),
    ]:
        print("fetch:", url)
        dest.write_text(http_get(url), encoding="utf-8")
        time.sleep(1.0)


def _write_jsonl(path: Path, items: list[dict]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        "\n".join(json.dumps(it, ensure_ascii=False) for it in items) + "\n",
        encoding="utf-8",
    )


def _write_md(items: list[dict]) -> None:
    by_type: OrderedDict[str, list[dict]] = OrderedDict()
    for it in items:
        by_type.setdefault(it["mod_type"] or "其他", []).append(it)
    lines = [
        "# 流放之路2（PoE2）怪物词缀数据库",
        "",
        f"- 数据来源：{BASE}/cn/Monster#MonsterMods",
        f"- 生成时间：{time.strftime('%Y-%m-%d %H:%M')}",
        f"- 总词条数：{len(items)} 条（{len(by_type)} 类）",
        "",
    ]
    for mtype, rs in by_type.items():
        lines += [f"## {mtype}（{len(rs)} 条）", ""]
        for r in rs:
            lines.append(f"- **{r['name'] or '-'}** | 等级 {r['level']} | {r['text']}".rstrip())
        lines.append("")
    OUT_CN_MD.parent.mkdir(parents=True, exist_ok=True)
    OUT_CN_MD.write_text("\n".join(lines), encoding="utf-8")


def cmd_build() -> None:
    if not CN_CACHE.exists():
        raise FileNotFoundError(f"请先运行 fetch：{CN_CACHE}")
    zh_items = parse_monster_mods(CN_CACHE.read_text(encoding="utf-8"), "zh")
    _write_jsonl(OUT_CN_JSONL, zh_items)
    _write_md(zh_items)
    print(f"CN monster_mods: {len(zh_items)} -> {OUT_CN_JSONL}")

    if EN_CACHE.exists():
        en_items = parse_monster_mods(EN_CACHE.read_text(encoding="utf-8"), "en")
        _write_jsonl(OUT_EN_JSONL, en_items)
        print(f"EN monster_mods: {len(en_items)} -> {OUT_EN_JSONL}")


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else ""
    if cmd == "fetch":
        cmd_fetch()
    elif cmd == "build":
        cmd_build()
    else:
        print(__doc__)
