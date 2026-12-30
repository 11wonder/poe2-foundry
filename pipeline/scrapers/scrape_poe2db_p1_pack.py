#!/usr/bin/env python3
"""
构建 P2F P1 双语数据包（中英文）：
  1. 异界天赋树（Atlas Passive Tree 1.0）-> output/atlas/poe2_atlas_tree.jsonl & output/en/atlas/poe2_atlas_tree.jsonl
  2. 1–100 级怪物基础面板（MonsterStats）-> output/monsters/poe2_monster_stats.jsonl & output/en/monsters/poe2_monster_stats.jsonl
  3. 灵体 / 驯服野兽精魂消耗表（Spectres/Beasts）-> output/monsters/poe2_spectres.jsonl & output/en/monsters/poe2_spectres.jsonl
  4. 催化剂与词缀标签对应表（Catalysts）-> output/crafting/poe2_catalysts.jsonl & output/en/crafting/poe2_catalysts.jsonl
  5. 血统辅助宝石掉落出处（Lineage Supports）-> 注入 output/skills/poe2_skills.jsonl & output/en/skills/poe2_skills.jsonl

用法:
  python3 scrape_poe2db_p1_pack.py build
"""
from __future__ import annotations

import html
import json
import re
import sys
from collections import OrderedDict
from pathlib import Path

BASE = "https://poe2db.tw"
ROOT = Path(__file__).resolve().parent
CACHE_DIR = ROOT / "cache"


def clean_html(s: str | None) -> str:
    if not s:
        return ""
    s = re.sub(r"<br\s*/?>", " / ", s)
    s = re.sub(r"<[^>]+>", "", s)
    s = html.unescape(s)
    return re.sub(r"\s+", " ", s).strip()


def clean_bracket_markup(s: str) -> str:
    # 将 [ContainsRitual|驱灵祭坛] -> 驱灵祭坛，[Ritual] -> Ritual
    s = re.sub(r"\[[^|\]]+\|([^\]]+)\]", r"\1", s)
    s = re.sub(r"\[([^\]]+)\]", r"\1", s)
    return re.sub(r"\s+", " ", s).strip()


def write_jsonl(path: Path, items: list[dict]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        "\n".join(json.dumps(it, ensure_ascii=False) for it in items) + "\n",
        encoding="utf-8",
    )


def build_atlas(src_json: Path, dst_jsonl: Path, lang: str) -> int:
    data = json.loads(src_json.read_text(encoding="utf-8"))
    nodes = data.get("nodes") or {}
    it_nodes = nodes.values() if isinstance(nodes, dict) else nodes
    url = f"{BASE}/{'cn' if lang == 'zh' else 'us'}/atlas-skill-tree/"
    out: list[dict] = []
    for n in it_nodes:
        name = (n.get("name") or "").strip()
        stats = [clean_bracket_markup(str(st)) for st in (n.get("stats") or []) if str(st).strip()]
        if not name or not stats:
            continue
        if n.get("isKeystone"):
            ntype = "基石天赋" if lang == "zh" else "Keystone"
        elif n.get("isNotable"):
            ntype = "核心天赋" if lang == "zh" else "Notable"
        else:
            ntype = "小天赋" if lang == "zh" else "Small"
        out.append(OrderedDict(
            id=str(n.get("skill") or ""),
            name=name,
            node_type=ntype,
            stats=stats,
            url=url,
        ))
    # 核心与基石排前面
    order = {"基石天赋": 0, "Keystone": 0, "核心天赋": 1, "Notable": 1, "小天赋": 2, "Small": 2}
    out.sort(key=lambda x: (order.get(x["node_type"], 9), x["name"]))
    write_jsonl(dst_jsonl, out)
    return len(out)


def build_monster_stats(src_html: Path, dst_jsonl: Path, lang: str) -> int:
    raw = src_html.read_text(encoding="utf-8", errors="replace")
    idx = raw.find('id="MonsterStats"')
    if idx < 0:
        return 0
    tb = re.search(r"<tbody[^>]*>(.*?)</tbody>", raw[idx:], re.S)
    if not tb:
        return 0
    url = f"{BASE}/{'cn' if lang == 'zh' else 'us'}/Monster#MonsterStats"
    rows = re.findall(r"<tr[^>]*>(.*?)</tr>", tb.group(1), re.S)
    out: list[dict] = []
    for r in rows:
        tds = [clean_html(x) for x in re.findall(r"<td[^>]*>(.*?)</td>", r, re.S)]
        if len(tds) < 9:
            continue
        try:
            lvl = int(tds[0])
        except ValueError:
            continue
        out.append(OrderedDict(
            level=lvl,
            damage=tds[1],
            evasion=tds[2],
            accuracy=tds[3],
            life=tds[4],
            armour=tds[5],
            xp=tds[6],
            minion_life=tds[7],
            minion_damage=tds[8],
            url=url,
        ))
    write_jsonl(dst_jsonl, out)
    return len(out)


def build_spectres(src_html: Path, dst_jsonl: Path, lang: str) -> int:
    raw = src_html.read_text(encoding="utf-8", errors="replace")
    pane_id = "野兽怪物" if lang == "zh" else "BeastMonster"
    idx = raw.find(f'id="{pane_id}"')
    if idx < 0:
        return 0
    tb = re.search(r"<tbody[^>]*>(.*?)</tbody>", raw[idx:], re.S)
    if not tb:
        return 0
    prefix = "cn" if lang == "zh" else "us"
    rows = re.findall(r"<tr[^>]*>(.*?)</tr>", tb.group(1), re.S)
    out: list[dict] = []
    seen: set[str] = set()
    for r in rows:
        tds = re.findall(r"<td[^>]*>(.*?)</td>", r, re.S)
        if len(tds) < 5:
            continue
        m_h = re.search(rf'href="/{prefix}/([^"]+)"', tds[0])
        slug = m_h.group(1) if m_h else ""
        name = clean_html(tds[0])
        if not name:
            continue
        key = slug or name
        if key in seen:
            continue
        seen.add(key)
        dmg_pct = clean_html(tds[1])
        life_pct = clean_html(tds[2])
        spectre_cost = clean_html(tds[3])
        tame_cost = clean_html(tds[4])
        # fa-x 表示不可作为灵体
        if "fa-x" in tds[3]:
            spectre_cost = ""
        if "fa-x" in tds[4]:
            tame_cost = ""
        out.append(OrderedDict(
            slug=slug,
            name=name,
            damage_pct=dmg_pct,
            life_pct=life_pct,
            spectre_spirit=spectre_cost,
            tame_spirit=tame_cost,
            url=f"{BASE}/{prefix}/{slug}" if slug else f"{BASE}/{prefix}/Beast",
        ))
    write_jsonl(dst_jsonl, out)
    return len(out)


def build_catalysts(src_html: Path, dst_jsonl: Path, lang: str) -> int:
    raw = src_html.read_text(encoding="utf-8", errors="replace")
    prefix = "cn" if lang == "zh" else "us"
    # 只取第一个 tab（Catalyst物品 / CatalystItem）避免重复
    pane_id = "Catalyst物品" if lang == "zh" else "CatalystItem"
    idx = raw.find(f'id="{pane_id}"')
    nxt = raw.find('class="tab-pane', idx + 30) if idx >= 0 else -1
    chunk = raw[idx:nxt] if idx >= 0 and nxt > 0 else raw
    cards = chunk.split('<div class="col"><div class="d-flex border-top rounded">')[1:]
    out: list[dict] = []
    seen: set[str] = set()
    for card in cards:
        right = card.split('<div class="flex-grow-1 ms-2">', 1)[-1]
        m_a = re.search(r'<a[^>]*href="(?:/(?:cn|us)/)?([^"]+)"[^>]*>(.*?)</a>', right, re.S)
        if not m_a:
            continue
        slug, name = m_a.group(1), clean_html(m_a.group(2))
        if not name or slug in seen:
            continue
        seen.add(slug)
        desc = clean_html(right)
        desc = re.sub(rf"^{re.escape(name)}\s*", "", desc)
        desc = re.sub(r"^(?:堆叠数量|Stack Size)[:：]\s*\d+\s*/\s*\d+\s*", "", desc).strip()
        target_tag = ""
        if lang == "zh":
            mt = re.search(r"强化([^。/]+?)类?词缀", desc)
            if mt:
                target_tag = mt.group(1).strip()
        else:
            mt = re.search(r"enhances\s+([^./]+?)\s+modifiers", desc, re.I)
            if mt:
                target_tag = mt.group(1).strip()
        out.append(OrderedDict(
            slug=slug,
            name=name,
            target_tag=target_tag,
            description=desc,
            url=f"{BASE}/{prefix}/{slug}",
        ))
    write_jsonl(dst_jsonl, out)
    return len(out)


def inject_lineage_drops(src_html: Path, skills_jsonl: Path, lang: str) -> tuple[int, int]:
    raw = src_html.read_text(encoding="utf-8", errors="replace")
    prefix = "cn" if lang == "zh" else "us"
    cards = raw.split('<div class="col"><div class="d-flex border-top rounded">')[1:]
    drop_map: dict[str, str] = {}
    for c in cards:
        m_h = re.search(rf'href="/{prefix}/([^"]+)"', c)
        txt = clean_html(c)
        m_d = re.search(r"Dropped by:\s*(.+)$", txt)
        if m_h and m_d:
            drop_map[m_h.group(1)] = m_d.group(1).strip()
    if not skills_jsonl.exists():
        return len(drop_map), 0
    recs = [json.loads(ln) for ln in skills_jsonl.read_text(encoding="utf-8").splitlines() if ln.strip()]
    injected = 0
    for r in recs:
        slug = r.get("slug", "")
        if slug in drop_map:
            src = drop_map[slug]
            r["drop_source"] = src
            fs = list(r.get("from_sources") or [])
            label = f"掉落出处：{src}" if lang == "zh" else f"Dropped by: {src}"
            if label not in fs:
                fs.append(label)
            r["from_sources"] = fs
            injected += 1
    write_jsonl(skills_jsonl, recs)
    return len(drop_map), injected


def main() -> None:
    c_at_zh = build_atlas(Path("/tmp/atlas_1.0_cn.json"), ROOT / "output" / "atlas" / "poe2_atlas_tree.jsonl", "zh")
    c_at_en = build_atlas(Path("/tmp/atlas_1.0_us.json"), ROOT / "output" / "en" / "atlas" / "poe2_atlas_tree.jsonl", "en")
    print(f"Atlas Tree: ZH={c_at_zh}, EN={c_at_en}")

    c_ms_zh = build_monster_stats(CACHE_DIR / "Monster_cn.html", ROOT / "output" / "monsters" / "poe2_monster_stats.jsonl", "zh")
    c_ms_en = build_monster_stats(CACHE_DIR / "Monster_en.html", ROOT / "output" / "en" / "monsters" / "poe2_monster_stats.jsonl", "en")
    print(f"MonsterStats: ZH={c_ms_zh}, EN={c_ms_en}")

    c_sp_zh = build_spectres(Path("/tmp/p1_beast_cn.html"), ROOT / "output" / "monsters" / "poe2_spectres.jsonl", "zh")
    c_sp_en = build_spectres(Path("/tmp/p1_beast_en.html"), ROOT / "output" / "en" / "monsters" / "poe2_spectres.jsonl", "en")
    print(f"Spectres/Beasts: ZH={c_sp_zh}, EN={c_sp_en}")

    c_ca_zh = build_catalysts(Path("/tmp/p1_catalysts_cn.html"), ROOT / "output" / "crafting" / "poe2_catalysts.jsonl", "zh")
    c_ca_en = build_catalysts(Path("/tmp/p1_catalysts_en.html"), ROOT / "output" / "en" / "crafting" / "poe2_catalysts.jsonl", "en")
    print(f"Catalysts: ZH={c_ca_zh}, EN={c_ca_en}")

    lp_zh, li_zh = inject_lineage_drops(Path("/tmp/p1_lineage_cn.html"), ROOT / "output" / "skills" / "poe2_skills.jsonl", "zh")
    lp_en, li_en = inject_lineage_drops(Path("/tmp/p1_lineage_en.html"), ROOT / "output" / "en" / "skills" / "poe2_skills.jsonl", "en")
    print(f"Lineage Drops: ZH parsed={lp_zh}/injected={li_zh}, EN parsed={lp_en}/injected={li_en}")


if __name__ == "__main__":
    main()
