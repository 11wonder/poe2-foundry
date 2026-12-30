"""Build Taiwanese text from PoE2DB with the current P2F snapshot as schema.
Build dependencies only: opencc-python-reimplemented, beautifulsoup4, curl.
"""

import json
import re
import subprocess
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import quote

ROOT = Path(__file__).resolve().parent
CACHE = ROOT / "cache/tw"
CN = ROOT / "output"
TW = CN / "tw"
BASE = "https://poe2db.tw/tw/"


def rows(path):
    return [json.loads(line) for line in path.read_text().splitlines() if line.strip()]


def fetch(slug):
    target = CACHE / (quote(slug, safe="") + ".html")
    if not target.exists():
        time.sleep(0.35)
        data = subprocess.check_output(
            [
                "curl",
                "-fsSL",
                "--max-time",
                "45",
                "--retry",
                "2",
                BASE + quote(slug, safe="_-"),
            ]
        )
        if len(data) < 500 or b"Just a moment..." in data:
            raise ValueError(slug)
        target.write_bytes(data)
    return target.read_text()


def download():
    pages = [
        "Modifiers",
        "Unique_item",
        "Keywords",
        "Skill_Gems",
        "Support_Gems",
        "Spirit_Gems",
        "Gem",
        "Liquid_Emotions",
        "Items",
        "Crafting",
        "Monster",
        "Waystones",
        "Quest",
        "Quest_Item",
        "Catalysts",
        "Beast",
        "Lineage_Supports",
    ]
    pages += sorted(
        {
            r["category_slug"]
            for r in rows(CN / "poe2_mods.jsonl") + rows(CN / "bases/poe2_bases.jsonl")
        }
    )
    pages += [r["slug"] for r in rows(CN / "bosses/poe2_bosses.jsonl")]

    def load(slug):
        try:
            print(slug, len(fetch(slug)), flush=True)
        except (ValueError, subprocess.CalledProcessError):
            print("Unavailable:", slug, flush=True)

    with ThreadPoolExecutor(4) as pool:
        list(pool.map(load, dict.fromkeys(pages)))


def hovers():
    import html

    targets = {
        r["slug"]
        for p in ("skills/poe2_skills", "crafting/poe2_crafting")
        for r in rows(CN / (p + ".jsonl"))
    }
    found = {}
    for page in (
        "Gem",
        "Skill_Gems",
        "Support_Gems",
        "Spirit_Gems",
        "Lineage_Supports",
        "Crafting",
    ):
        for a in re.findall(r"<a [^>]+>", fetch(page)):
            m = re.search(r'href="(?:/tw/)?([^"/]+)"', a)
            u = re.search(
                r'data-hover="((?:\?s=|https://cdn\.poe2db\.tw/cache2/tw/)[^"]+)"', a
            )
            if m and u and m[1] in targets:
                found.setdefault(m[1], html.unescape(u[1]))
    print("hovers", len(found), flush=True)
    folder = CACHE / "hover"
    folder.mkdir(exist_ok=True)

    def get(pair):
        slug, query = pair
        dest = folder / (quote(slug, safe="") + ".html")
        if dest.exists():
            return
        time.sleep(0.45)
        proc = subprocess.run(
            [
                "curl",
                "-fsSL",
                "--max-time",
                "16",
                "--retry",
                "1",
                query if query.startswith("https://") else BASE + "hover" + query,
            ],
            stdout=subprocess.PIPE,
            check=False,
        )
        if proc.returncode == 0 and b"itemName" in proc.stdout:
            dest.write_bytes(proc.stdout)
        else:
            print("missing", slug, flush=True)

    with ThreadPoolExecutor(4) as pool:
        list(pool.map(get, found.items()))


def build():
    from functools import lru_cache
    from urllib.parse import unquote

    from bs4 import BeautifulSoup
    from opencc import OpenCC

    import scrape_poe2db_bases as bases
    import scrape_poe2db_en as en
    import scrape_poe2db_gems as gems
    import scrape_poe2db_uniques as uniques
    from scrape_poe2db_monster_mods import parse_monster_mods
    from scrape_poe2db_p1_pack import build_atlas, build_catalysts, clean_bracket_markup

    convert = lru_cache(None)(OpenCC("s2tw").convert)

    def local(x):
        if isinstance(x, list):
            return [local(v) for v in x]
        if isinstance(x, dict):
            return {local(k): local(v) for k, v in x.items()}
        if isinstance(x, str):
            x = x.replace("/cn/", "/tw/").replace("/us/", "/tw/")
            return convert(x) if re.search("[一-龥]", x) else x
        return x

    paths = {
        p.stem[5:]: p.relative_to(CN / "en") for p in (CN / "en").rglob("poe2_*.jsonl")
    }
    source = {k: rows(CN / v) for k, v in paths.items()}
    data = {k: local(v) for k, v in source.items()}
    report = {}

    def merge(kind, records, fields=None):
        def identity(r):
            return unquote(r["slug"]), r.get(
                "category_slug"
            ) if kind == "bases" else None

        by_slug = {identity(r): r for r in records}
        missing = []
        for r in data[kind]:
            other = by_slug.get(identity(r))
            if not other:
                missing.append(r["slug"])
                continue
            for k in fields or other:
                if (
                    k in other
                    and other[k]
                    and k
                    not in (
                        "slug",
                        "english_name",
                        "name_en",
                        "image_file",
                        "icon_file",
                        "url",
                    )
                ):
                    r[k] = other[k]
        report[kind] = missing

    cats = []
    seen = set()
    for block in re.findall(
        r'<div class="py-1 itemList"><ul>(.*?)</ul>', fetch("Modifiers"), re.DOTALL
    ):
        group = re.search(r'<span class="disabled">([^<]+)</span>', block)
        if not group:
            continue
        for href, label in re.findall(r'<a\s+href="([^"]+)"[^>]*>([^<]+)</a>', block):
            slug = href.split("#")[0].split("/")[-1]
            if slug and slug not in seen:
                cats.append((group[1], label.strip(), slug))
                seen.add(slug)
    pages = {slug: fetch(slug) for slug in seen}
    data["mods"] = en.parse_mod_pages(
        cats, pages, BASE.rstrip("/"), {"1": "前綴", "2": "後綴"}
    )
    tabs = en.split_tabs(fetch("Unique_item"))
    cultivated = uniques.parse_cultivated(tabs["栽培Uniques"])
    merge(
        "uniques",
        [
            r
            for tab in ("武器傳奇", "護甲值傳奇", "其他傳奇")
            for r in uniques.parse_unique_cards(tab, tabs[tab], cultivated)
        ],
    )
    data["keywords"] = en.parse_keyword_page(fetch("Keywords"), BASE.rstrip("/"))
    tabs = en.split_tabs(fetch("Liquid_Emotions"))
    emotions, anoints = en.parse_emotions(
        {
            "LiquidItem": tabs["Liquid物品"],
            "LiquidEmotionsPassives": tabs["液態情感Passives"],
            "LiquidEmotionsOnlyPassives": tabs["液態情感OnlyPassives"],
        },
        {},
        BASE.rstrip("/"),
    )
    merge("emotions", emotions)
    merge("anoints", anoints)
    items, vaal = [], []
    for slug in sorted(
        {r["category_slug"] for r in data["bases"] + data["vaal_enchants"]}
    ):
        tabs = en.split_tabs(fetch(slug))
        ref = next(
            r
            for r in data["bases"] + data["vaal_enchants"]
            if r["category_slug"] == slug
        )
        for tid, pane in tabs.items():
            if tid.endswith("物品"):
                for card in bases.split_col_cards(pane):
                    item = bases.parse_base_card(card, ref["group"], slug, tid[:-2])
                    if item:
                        items.append(item)
            if "瓦爾寶珠" in tid and "附魔" in tid:
                vaal.extend(
                    en.parse_vaal_pane_en(pane, ref["group"], slug, ref["category"])
                )
    merge(
        "bases",
        items,
        [
            "name",
            "category",
            "properties",
            "requirements",
            "implicits",
            "explicits",
            "descriptions",
            "granted_skills",
            "hover_url",
        ],
    )
    if vaal:
        data["vaal_enchants"] = local(vaal)
    for skill in data["skills"]:
        if skill["category"] == "精神/增益寶石":
            skill["category"] = "精魂/增益寶石"
    skills = []
    for r in data["skills"]:
        path = CACHE / "hover" / (quote(r["slug"], safe="") + ".html")
        if r.get("page_slug"):
            raw = fetch(r["page_slug"])
            match = re.search(
                r'data-tabname="[^"]*<small>' + re.escape(r["slug"]) + r"</small>", raw
            )
            if match:
                popup = (
                    raw[match.end() :]
                    .split("data-tabname=", 1)[0]
                    .split('class="itemboximage"', 1)[0]
                )
                skills.append(
                    gems.parse_gem_hover(
                        dict(
                            r,
                            source_tab=r["source"],
                            fallback_tags=r["tags"],
                            fallback_desc=r["description"],
                        ),
                        popup,
                    )
                )
        elif path.exists():
            skills.append(
                gems.parse_gem_hover(
                    dict(
                        r,
                        source_tab=r["source"],
                        fallback_tags=r["tags"],
                        fallback_desc=r["description"],
                    ),
                    path.read_text(),
                )
            )
    merge(
        "skills",
        skills,
        [
            "name",
            "type_line",
            "tags",
            "properties",
            "requirements",
            "description",
            "explicit_mods",
            "quality_mods",
        ],
    )
    skill_names = {r["slug"]: r["name"] for r in data["skills"]}
    for skill in data["skills"]:
        for tier in skill.get("recommended_supports") or []:
            for ref in tier.get("gems", []):
                if ref["slug"] in skill_names:
                    ref["name"] = skill_names[ref["slug"]]
    for item in data["uniques"]:
        for ref in item.get("granted_skills") or []:
            if ref.get("slug") in skill_names:
                ref["name"] = skill_names[ref["slug"]]
    for r in data["crafting"]:
        path = CACHE / "hover" / (quote(r["slug"], safe="") + ".html")
        if path.exists():
            detail = en.parse_hover_detail(path.read_text())
            r.update({k: v for k, v in detail.items() if v})

    def links(page):
        return [
            {"slug": a["href"].split("/")[-1], "name": a.get_text(strip=True), "a": a}
            for a in BeautifulSoup(page, "html.parser").select("a[href]")
            if a.get_text(strip=True)
        ]

    # The English snapshot includes the generic Essence row in addition to
    # the individual currencies. Read its actual text from the TW table.
    craft_links = links(fetch("Crafting"))
    if not any(r["slug"] == "Essence" for r in data["crafting"]):
        for entry in craft_links:
            if entry["slug"] != "Essence" or not entry["a"].find_parent("tr"):
                continue
            cells = entry["a"].find_parent("tr").find_all("td")
            if len(cells) >= 3:
                row = next(
                    r
                    for r in rows(CN / "en" / paths["crafting"])
                    if r["slug"] == "Essence"
                )
                row.update(
                    category="提升稀有度",
                    restriction=cells[-2].get_text(strip=True),
                    summary_effect=cells[-1].get_text(strip=True),
                    url=BASE + "Essence",
                    hover_url="",
                )
                data["crafting"].append(row)
                break
    merge("crafting", craft_links, ["name"])
    data["monster_mods"] = local(parse_monster_mods(fetch("Monster"), "zh"))
    merge(
        "spectres",
        links(en.split_tabs(fetch("Monster"))["怪物"])
        + links(en.split_tabs(fetch("Beast"))["野獸怪物"]),
        ["name"],
    )
    names = {u["slug"]: u["name"] for u in data["uniques"] + data["skills"]}
    for r in data["bosses"]:
        title = re.search("<title>(.+?) - ", fetch(r["slug"]))
        if title:
            r["name"] = title[1]
        for drop in r["drops"]:
            drop["name"] = names.get(drop["slug"], drop["name"])
    quest = en.split_tabs(fetch("Quest"))
    qrows = links(quest["QuestChoicePassive"]) + links(quest["QuestRewards"])
    for item in qrows:
        parent = item["a"].parent.parent
        item["rewards"] = [
            x.get_text(strip=True) for x in parent.select(".implicitMod")
        ]
    merge("quest_rewards", qrows, ["name", "rewards"])
    report["quest_rewards"] = [
        slug or "Act 3 (no slug)" for slug in report["quest_rewards"]
    ]
    tabs = en.split_tabs(fetch("Waystones"))
    waystones = []
    for tid in ("換界石Mods", "DesecratedWaystoneMods"):
        for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", tabs[tid], re.DOTALL):
            tds = [
                en.clean_inline(x)
                for x in re.findall(r"<td[^>]*>(.*?)</td>", tr, re.DOTALL)
            ]
            if len(tds) < 3 or not tds[2]:
                continue
            basic = tid == "換界石Mods"
            waystones.append(
                {
                    "section": "換界石詞綴" if basic else "褻瀆換界石詞綴",
                    "name": "" if basic else tds[0],
                    "affix_type": tds[1],
                    "level": tds[0] if basic else "",
                    "text": tds[2],
                    "url": BASE + "Waystones#" + tid,
                }
            )
    for r in data["waystones"]:
        if r["url"].split("#")[-1] in (
            "LevelResistPenalty",
            "KiracLevels",
            "MapDeviceRecipes",
            "WaystoneRef",
        ):
            waystones.append(
                {
                    k: v.replace("引路石", "換界石") if isinstance(v, str) else v
                    for k, v in r.items()
                }
            )
    data["waystones"] = waystones
    atlas = CACHE / "atlas.json"
    if not atlas.exists():
        subprocess.run(
            [
                "curl",
                "-fsSL",
                "https://poe2db.tw/data/atlas-skill-tree/1.0/data_tw.json",
                "-o",
                str(atlas),
            ],
            check=True,
        )
    build_atlas(atlas, CACHE / "atlas.jsonl", "zh")
    data["atlas_tree"] = local(rows(CACHE / "atlas.jsonl"))
    build_catalysts(CACHE / "Catalysts.html", CACHE / "catalysts.jsonl", "zh")
    merge(
        "catalysts",
        [
            dict(r, slug=r["slug"].split("/")[-1])
            for r in rows(CACHE / "catalysts.jsonl")
        ],
        ["name", "description"],
    )

    graph_path = Path("passive_tree/poe2_passive_graph.json")
    graph = local(json.loads((CN / graph_path).read_text()))
    tree = json.loads((CN / "passive_tree/raw_tree_tw_1.0.json").read_text())
    raw = tree["nodes"]
    # Class names are authoritative. A starting passive may have a different name,
    # and Lich and Abyssal Lich share a start ID.
    by_class_id = {
        asc["id"]: asc["name"]
        for cls in tree["classes"]
        for asc in cls["ascendancies"]
        if asc.get("name")
    }
    by_english = {
        asc["name"].split("(")[0]: by_class_id[asc["id"]]
        for cls in graph["class_options"]
        for asc in cls["ascendancies"]
        if asc["id"] in by_class_id
    }
    graph["meta"]["source"] = graph["meta"]["source"].replace("data_us", "data_tw")
    for nid, node in graph["nodes"].items():
        src = raw[nid]
        if src.get("name") and not src.get("isAscendancyStart"):
            node["name"] = src["name"]
        if src.get("stats"):
            node["stats"] = [clean_bracket_markup(x) for x in src["stats"]]
    data["passives"] = [graph["nodes"][r["id"]] for r in source["passives"]]
    for asc in data["ascendancies"]:
        asc["name"] = asc["page_name"] = by_english.get(
            asc["english_name"], asc["name"]
        )
        for n in asc["nodes"]:
            g = graph["nodes"].get(str(n["id"]))
            if g:
                n.update(name=g["name"], stats=g["stats"])
    for kind, key in (("atlas_tree", "id"), ("keywords", "slug")):
        present = {r[key] for r in data[kind]}
        missing = [local(r) for r in source[kind] if r[key] not in present]
        for row in missing:
            row["translation_source"] = "zh-fallback"
        data[kind].extend(missing)
        report[kind] = [r[key] for r in missing]
    for r in data["catalysts"]:
        r["description"] = re.sub(r"^堆疊數量: 1 / 20", "", r["description"])
    aliases = {}
    for kind in ("skills", "uniques", "bases", "passives", "ascendancies"):
        group = aliases[kind] = {}
        for lang, records in [
            ("cn", source[kind]),
            ("us", rows(CN / "en" / paths[kind])),
            ("tw", data[kind]),
        ]:
            for r in records:
                key = r["id"] if kind == "passives" else r["slug"]
                group.setdefault(key, {})[lang] = r["name"]
    if len(paths) != 20 or any(len(data[k]) < len(source[k]) * 0.95 for k in paths):
        raise ValueError(
            "Incomplete Taiwanese catalog, refusing to replace existing files"
        )
    for k in ("skills", "bases", "uniques"):
        if report[k]:
            raise ValueError(f"Missing {k}: {report[k][:10]}")
    TW.mkdir(exist_ok=True)
    from agent_demo import TOOLS

    tools = (
        json.dumps(local(TOOLS), ensure_ascii=False)
        .replace("精神/增益寶石", "精魂/增益寶石")
        .replace("綁定詞綴", "命定詞綴")
        .replace("被腐化", "已汙染")
    )
    (TW / "tools.json").write_text(tools)
    (TW / "aliases.json").write_text(json.dumps(aliases, ensure_ascii=False))
    for k, v in data.items():
        print(k, len(v), "of", len(source[k]), "fallback", len(report.get(k, [])))
        if not v:
            raise ValueError(k)
    for k, v in data.items():
        en.write_jsonl(TW / paths[k], v)
    (TW / graph_path).write_text(json.dumps(graph, ensure_ascii=False))
    (TW / "fallback.json").write_text(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--fetch", action="store_true", help="cache PoE2DB TW pages")
    parser.add_argument(
        "--hover", action="store_true", help="cache gem and currency details"
    )
    parser.add_argument("--build", action="store_true", help="write output/tw")
    parser.add_argument(
        "--refresh", action="store_true", help="use a fresh cache for the full build"
    )
    args = parser.parse_args()
    # Retain the last good cache for diagnosis if a download fails.
    if args.refresh and CACHE.exists():
        CACHE.rename(CACHE.with_name("tw-backup-" + str(time.time_ns())))
    CACHE.mkdir(parents=True, exist_ok=True)
    full = args.refresh or not (args.fetch or args.hover or args.build)
    if full or args.fetch:
        download()
    if full or args.hover:
        hovers()
    if full or args.build:
        build()
