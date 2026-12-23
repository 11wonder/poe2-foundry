#!/usr/bin/env python3
"""
构建 P2F v0.2.7 双语数据包（中英文）：
  1. 剧情任务永久奖励与章节奖励（QuestRewards）
     -> output/quests/poe2_quest_rewards.jsonl & output/en/quests/poe2_quest_rewards.jsonl
  2. 引路石 / 终局地图词缀与机制（Waystones）
     -> output/waystones/poe2_waystones.jsonl & output/en/waystones/poe2_waystones.jsonl
  3. 游戏常数、角色/怪物默认参数、升级经验表与宝石阶数表（GameConstants）
     -> output/constants/poe2_game_constants.jsonl & output/en/constants/poe2_game_constants.jsonl

用法:
  python3 scrape_poe2db_v027_pack.py
"""
from __future__ import annotations

import html
import json
import re
import sys
import urllib.request
from collections import OrderedDict
from pathlib import Path

BASE = "https://poe2db.tw"
ROOT = Path(__file__).resolve().parent
UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"


def fetch_html(url: str) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=25) as resp:
        return resp.read().decode("utf-8", errors="replace")


def clean_html(s: str | None) -> str:
    if not s:
        return ""
    s = re.sub(r"<br\s*/?>", " / ", s)
    s = re.sub(r"<[^>]+>", " ", s)
    s = html.unescape(s)
    return re.sub(r"\s+", " ", s).strip()


def extract_pane(raw: str, pane_id: str) -> str:
    m = re.search(rf'id="{re.escape(pane_id)}"[^>]*class="tab-pane', raw)
    if not m:
        m = re.search(rf'class="tab-pane[^"]*"[^>]*id="{re.escape(pane_id)}"', raw)
    if not m:
        return ""
    start = m.start()
    nxt = re.search(r'<div[^>]+class="tab-pane\b', raw[start + 40:])
    return raw[start:start + 40 + nxt.start()] if nxt else raw[start:]


def write_jsonl(path: Path, items: list[dict]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        "\n".join(json.dumps(it, ensure_ascii=False) for it in items) + "\n",
        encoding="utf-8",
    )


def build_quest_rewards(lang: str) -> int:
    prefix = "cn" if lang == "zh" else "us"
    url_base = f"{BASE}/{prefix}/Quest"
    raw = fetch_html(url_base)
    out: list[dict] = []

    # 1. QuestChoicePassive — 永久属性/抗性/精魂/咒符/天赋奖励
    pane_choice = extract_pane(raw, "QuestChoicePassive")
    cards = pane_choice.split('<div class="col"><div class="d-flex border-top rounded">')[1:]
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
        mods = [clean_html(x) for x in re.findall(r'<div class="(?:implicitMod|explicitMod)">(.*?)</div>', right, re.S)]
        mods = [m for m in mods if m]
        notes = [clean_html(x) for x in re.findall(r'<div class="text-secondary">(.*?)</div>', right, re.S)]
        note = " / ".join(n for n in notes if n)
        out.append(OrderedDict(
            slug=slug,
            name=name,
            category="永久奖励" if lang == "zh" else "Permanent Bonus",
            act="",
            rewards=mods,
            location=note,
            url=f"{BASE}/{prefix}/{slug}",
        ))

    # 2. QuestRewards — 章节任务奖励（含专精之书天赋点、未切割宝石、咒符等）
    pane_rew = extract_pane(raw, "QuestRewards")
    tb = re.search(r"<tbody[^>]*>(.*?)</tbody>", pane_rew, re.S)
    if tb:
        rows = re.findall(r"<tr[^>]*>(.*?)</tr>", tb.group(1), re.S)
        for r in rows:
            tds = re.findall(r"<td[^>]*>(.*?)</td>", r, re.S)
            if len(tds) < 2:
                continue
            m_a = re.search(r'<a[^>]*href="(?:/(?:cn|us)/)?([^"]+)"[^>]*>(.*?)</a>', tds[0], re.S)
            slug = m_a.group(1) if m_a else ""
            name = clean_html(m_a.group(2)) if m_a else clean_html(tds[0])
            m_act = re.search(r"<div>(.*?)</div>", tds[0], re.S)
            act = clean_html(m_act.group(1)) if m_act else ""
            # 拆出每个奖励条目
            rew_links = [clean_html(x) for x in re.findall(r"<a[^>]*>(.*?)</a>", tds[1], re.S)]
            rew_full = clean_html(tds[1])
            rewards = rew_links if rew_links else ([rew_full] if rew_full else [])
            if not name or not rewards or name.startswith("[DNT]") or "DNT_" in slug:
                continue
            out.append(OrderedDict(
                slug=slug,
                name=name,
                category="章节任务奖励" if lang == "zh" else "Act Quest Reward",
                act=act,
                rewards=rewards,
                location=rew_full if rew_full != " ".join(rewards) else "",
                url=f"{BASE}/{prefix}/{slug}" if slug else f"{url_base}#QuestRewards",
            ))

    dst = ROOT / ("output/quests/poe2_quest_rewards.jsonl" if lang == "zh" else "output/en/quests/poe2_quest_rewards.jsonl")
    write_jsonl(dst, out)
    return len(out)


def build_waystones(lang: str) -> int:
    prefix = "cn" if lang == "zh" else "us"
    url_base = f"{BASE}/{prefix}/Waystones"
    raw = fetch_html(url_base)
    out: list[dict] = []

    # 1. 引路石常规词缀 (引路石Mods / WaystonesMods)
    pane_mods = extract_pane(raw, "引路石Mods" if lang == "zh" else "WaystonesMods")
    tb = re.search(r"<tbody[^>]*>(.*?)</tbody>", pane_mods, re.S)
    if tb:
        for r in re.findall(r"<tr[^>]*>(.*?)</tr>", tb.group(1), re.S):
            tds = [clean_html(x) for x in re.findall(r"<td[^>]*>(.*?)</td>", r, re.S)]
            if len(tds) < 3 or not tds[2]:
                continue
            out.append(OrderedDict(
                section="引路石词缀" if lang == "zh" else "Waystone Mods",
                name="",
                affix_type=tds[1],
                level=tds[0],
                text=tds[2],
                url=f"{url_base}#{'引路石Mods' if lang == 'zh' else 'WaystonesMods'}",
            ))

    # 2. 渎灵引路石词缀 (DesecratedWaystoneMods)
    pane_des = extract_pane(raw, "DesecratedWaystoneMods")
    tb = re.search(r"<tbody[^>]*>(.*?)</tbody>", pane_des, re.S)
    if tb:
        for r in re.findall(r"<tr[^>]*>(.*?)</tr>", tb.group(1), re.S):
            tds = [clean_html(x) for x in re.findall(r"<td[^>]*>(.*?)</td>", r, re.S)]
            if len(tds) < 3 or not tds[2]:
                continue
            out.append(OrderedDict(
                section="渎灵引路石词缀" if lang == "zh" else "Desecrated Waystone Mods",
                name=tds[0],
                affix_type=tds[1],
                level="",
                text=tds[2],
                url=f"{url_base}#DesecratedWaystoneMods",
            ))

    # 3. 地图阶数抗性惩罚 (LevelResistPenalty)
    pane_pen = extract_pane(raw, "LevelResistPenalty")
    tb = re.search(r"<tbody[^>]*>(.*?)</tbody>", pane_pen, re.S)
    if tb:
        for r in re.findall(r"<tr[^>]*>(.*?)</tr>", tb.group(1), re.S):
            tds = [clean_html(x) for x in re.findall(r"<td[^>]*>(.*?)</td>", r, re.S)]
            if len(tds) < 2:
                continue
            out.append(OrderedDict(
                section="区域等级抗性惩罚" if lang == "zh" else "Level Resist Penalty",
                name=f"Area Level {tds[0]}" if lang == "en" else f"区域等级 {tds[0]}",
                affix_type="",
                level=tds[0],
                text=(f"Elemental Resistance Penalty: {tds[1]}%" if lang == "en" else f"元素抗性惩罚：{tds[1]}%"),
                url=f"{url_base}#LevelResistPenalty",
            ))

    # 4. 地图装置配方 (MapDeviceRecipes)
    pane_rec = extract_pane(raw, "MapDeviceRecipes")
    tb = re.search(r"<tbody[^>]*>(.*?)</tbody>", pane_rec, re.S)
    if tb:
        for r in re.findall(r"<tr[^>]*>(.*?)</tr>", tb.group(1), re.S):
            tds = re.findall(r"<td[^>]*>(.*?)</td>", r, re.S)
            if len(tds) < 3:
                continue
            item_txt = clean_html(tds[0])
            if not item_txt:
                m_alt = re.search(r'alt="([^"]+)"', tds[0]) or re.search(r'href="(?:/(?:cn|us)/)?([^"]+)"', tds[0])
                item_txt = m_alt.group(1).replace("_", " ") if m_alt else ""
            map_txt = clean_html(tds[1])
            lvl_txt = clean_html(tds[2])
            if not map_txt:
                continue
            out.append(OrderedDict(
                section="地图装置配方" if lang == "zh" else "Map Device Recipes",
                name=map_txt,
                affix_type="",
                level=lvl_txt,
                text=f"{item_txt} -> {map_txt} (Lv {lvl_txt})" if item_txt else f"{map_txt} (Lv {lvl_txt})",
                url=f"{url_base}#MapDeviceRecipes",
            ))

    # 5. 舆图阶数与重置花费 (KiracLevels)
    pane_kir = extract_pane(raw, "KiracLevels")
    tb = re.search(r"<tbody[^>]*>(.*?)</tbody>", pane_kir, re.S)
    if tb:
        for r in re.findall(r"<tr[^>]*>(.*?)</tr>", tb.group(1), re.S):
            tds = [clean_html(x) for x in re.findall(r"<td[^>]*>(.*?)</td>", r, re.S)]
            if len(tds) < 3:
                continue
            out.append(OrderedDict(
                section="引路石阶数与重置" if lang == "zh" else "Map Tier & Reroll",
                name=f"Map Level {tds[0]}" if lang == "en" else f"地图等级 {tds[0]}",
                affix_type="",
                level=tds[0],
                text=(f"Maps Completed: {tds[1]} / Reroll Cost: {tds[2]}" if lang == "en" else f"完成地图数：{tds[1]} / 重置花费：{tds[2]}"),
                url=f"{url_base}#KiracLevels",
            ))

    dst = ROOT / ("output/waystones/poe2_waystones.jsonl" if lang == "zh" else "output/en/waystones/poe2_waystones.jsonl")
    write_jsonl(dst, out)
    return len(out)


def build_game_constants(lang: str) -> int:
    prefix = "cn" if lang == "zh" else "us"
    url_base = f"{BASE}/{prefix}/GameConstants"
    raw = fetch_html(url_base)
    out: list[dict] = []

    for pane_id, cat_zh, cat_en in (
        ("GameConstants", "核心游戏常数", "GameConstants"),
        ("MonsterDefault", "怪物默认属性", "MonsterDefault"),
        ("CharacterDefault", "角色默认属性", "CharacterDefault"),
    ):
        pane = extract_pane(raw, pane_id)
        tb = re.search(r"<tbody[^>]*>(.*?)</tbody>", pane, re.S)
        if not tb:
            continue
        for r in re.findall(r"<tr[^>]*>(.*?)</tr>", tb.group(1), re.S):
            tds = [clean_html(x) for x in re.findall(r"<td[^>]*>(.*?)</td>", r, re.S)]
            if len(tds) < 3 or not tds[1]:
                continue
            out.append(OrderedDict(
                category=cat_zh if lang == "zh" else cat_en,
                group=tds[0],
                code=tds[1],
                value=tds[2],
                url=f"{url_base}#{pane_id}",
            ))

    # ExperienceLevels (1-100 升级经验)
    pane_xp = extract_pane(raw, "ExperienceLevels")
    tb = re.search(r"<tbody[^>]*>(.*?)</tbody>", pane_xp, re.S)
    if tb:
        for r in re.findall(r"<tr[^>]*>(.*?)</tr>", tb.group(1), re.S):
            tds = [clean_html(x) for x in re.findall(r"<td[^>]*>(.*?)</td>", r, re.S)]
            if len(tds) < 2:
                continue
            out.append(OrderedDict(
                category="升级经验表" if lang == "zh" else "ExperienceLevels",
                group="Level",
                code=f"Level {tds[0]}",
                value=tds[1],
                url=f"{url_base}#ExperienceLevels",
            ))

    # TierLevel (宝石需求等级 / 插槽数 / 技能等级)
    pane_tier = extract_pane(raw, "TierLevel")
    tb = re.search(r"<tbody[^>]*>(.*?)</tbody>", pane_tier, re.S)
    if tb:
        for r in re.findall(r"<tr[^>]*>(.*?)</tr>", tb.group(1), re.S):
            tds = [clean_html(x) for x in re.findall(r"<td[^>]*>(.*?)</td>", r, re.S)]
            if len(tds) < 3:
                continue
            out.append(OrderedDict(
                category="宝石等级与插槽" if lang == "zh" else "TierLevel",
                group="SkillGemTier",
                code=f"Skill Level {tds[2]} (Req Lv {tds[0]})" if lang == "en" else f"技能等级 {tds[2]}（需求等级 {tds[0]}）",
                value=f"Sockets: {tds[1]}" if lang == "en" else f"默认辅助孔数：{tds[1]}",
                url=f"{url_base}#TierLevel",
            ))

    dst = ROOT / ("output/constants/poe2_game_constants.jsonl" if lang == "zh" else "output/en/constants/poe2_game_constants.jsonl")
    write_jsonl(dst, out)
    return len(out)


def main() -> int:
    for lang in ("zh", "en"):
        n_q = build_quest_rewards(lang)
        n_w = build_waystones(lang)
        n_c = build_game_constants(lang)
        print(f"[{lang}] quest_rewards={n_q}, waystones={n_w}, game_constants={n_c}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
