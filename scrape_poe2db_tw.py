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
    us_tree = json.loads((CN / "passive_tree/raw_tree_cn.json").read_text())
    raw = tree["nodes"]
    tw_overrides = tree.get("skillOverrides") or {}
    us_classes = us_tree.get("classes") or []
    tw_classes = tree.get("classes") or []
    # Class and ascendancy names from raw_tree_tw_1.0.json are authoritative for TW.
    by_class_id = {
        asc["id"]: asc["name"]
        for cls in tw_classes
        for asc in cls.get("ascendancies", [])
        if asc.get("name")
    }
    class_en_to_tw = {
        uc["name"]: tc["name"]
        for uc, tc in zip(us_classes, tw_classes)
        if uc.get("name") and tc.get("name")
    }
    asc_en_to_tw = {}
    for uc, tc in zip(us_classes, tw_classes):
        tc_by_id = {a.get("id"): a.get("name") for a in tc.get("ascendancies", []) if a.get("id") and a.get("name")}
        for ua in uc.get("ascendancies", []):
            if ua.get("name") and ua.get("id") in tc_by_id:
                asc_en_to_tw[ua["name"]] = tc_by_id[ua["id"]]
    # Abyssal Lich is absent from classes[] in raw tree; preserve authentic TW name.
    asc_en_to_tw.setdefault("Abyssal Lich", "深淵妖巫")
    by_english = dict(asc_en_to_tw)
    graph["meta"]["source"] = graph["meta"]["source"].replace("data_us", "data_tw")
    graph["meta"].pop("cn_source", None)
    graph["meta"]["machine_translated"] = False
    graph["meta"]["translation_notice"] = ""

    def fmt_tw_bilingual(en_name: str, tw_name: str) -> str:
        en_s = (en_name or "").strip()
        tw_s = (tw_name or "").strip()
        if not en_s:
            return tw_s
        if not tw_s or tw_s == en_s:
            return en_s
        return f"{en_s}({tw_s})"

    def clean_tw_stat(s: str) -> str:
        s = clean_bracket_markup(s)
        s = re.sub(r"<underline>\{([^}]*)\}", r"\1", s)
        s = re.sub(r"[ \t]+", " ", s).strip()
        if re.search(r"\[-?\d+\]", s) and not re.search(r"[\u4e00-\u9fff]", s):
            return ""
        if re.fullmatch(r"[a-z][a-z0-9_]+", s):
            return ""
        return s

    # Rebuild class_groups / class_options / ascendancy_starts / class_starts with authentic TW names & overrides.
    us_class_by_name = {c.get("name", ""): c for c in us_classes}
    for cg in graph.get("class_groups", []):
        cg["names"] = [
            fmt_tw_bilingual(nm.split("(")[0], class_en_to_tw.get(nm.split("(")[0], nm.split("(")[-1].rstrip(")")))
            for nm in cg.get("names", [])
        ]
        for a in cg.get("ascendancies", []):
            en_a = a["name"].split("(")[0]
            tw_a = by_class_id.get(a.get("id", "")) or asc_en_to_tw.get(en_a, "")
            if tw_a:
                a["name"] = fmt_tw_bilingual(en_a, tw_a)

    for opt in graph.get("class_options", []):
        ckey = opt.get("key") or opt["name"].split("(")[0]
        if ckey in class_en_to_tw:
            opt["name"] = fmt_tw_bilingual(ckey, class_en_to_tw[ckey])
        for a in opt.get("ascendancies", []):
            en_a = a["name"].split("(")[0]
            tw_a = by_class_id.get(a.get("id", "")) or asc_en_to_tw.get(en_a, "")
            if tw_a:
                a["name"] = fmt_tw_bilingual(en_a, tw_a)
        raw_c = us_class_by_name.get(ckey) or {}
        op_raw = raw_c.get("overridePairs") or {}
        if isinstance(op_raw, dict):
            for nid_str, ov_id in op_raw.items():
                ov_tw = tw_overrides.get(str(ov_id))
                ov_entry = (opt.get("overrides") or {}).get(str(nid_str))
                if isinstance(ov_tw, dict) and isinstance(ov_entry, dict):
                    en_n = ov_entry.get("n", "").split("(")[0]
                    tw_n = clean_tw_stat(ov_tw.get("name") or "")
                    if tw_n:
                        ov_entry["n"] = fmt_tw_bilingual(en_n, tw_n) if en_n else tw_n
                    tw_s = [cs for cs in (clean_tw_stat(x) for x in (ov_tw.get("stats") or []) if x) if cs]
                    if tw_s:
                        ov_entry["s"] = tw_s

    graph["ascendancy_starts"] = {
        a["name"]: a["start"]
        for cg in graph.get("class_groups", [])
        for a in cg.get("ascendancies", [])
        if a.get("start")
    }
    tw_class_starts = {}
    for opt in graph.get("class_options", []):
        ckey = opt.get("key") or ""
        start_id = opt.get("start") or ""
        if not start_id:
            continue
        for alias in filter(None, [ckey, class_en_to_tw.get(ckey, ""), opt.get("name", "")]):
            tw_class_starts[alias] = start_id
        for a in opt.get("ascendancies", []):
            en_a = a["name"].split("(")[0]
            tw_a = by_class_id.get(a.get("id", "")) or asc_en_to_tw.get(en_a, "")
            for alias in filter(None, [en_a, tw_a, a["name"]]):
                tw_class_starts[alias] = start_id
    if tw_class_starts:
        graph["class_starts"] = tw_class_starts

    for nid, node in graph["nodes"].items():
        src = raw[nid]
        if src.get("name") and not src.get("isAscendancyStart"):
            node["name"] = src["name"]
        if src.get("stats"):
            node["stats"] = [cs for cs in (clean_tw_stat(x) for x in src["stats"]) if cs]
        if node.get("ascendancy"):
            en_asc = node["ascendancy"].split("(")[0]
            tw_asc = asc_en_to_tw.get(en_asc)
            if tw_asc:
                node["ascendancy"] = fmt_tw_bilingual(en_asc, tw_asc)
        node.pop("class_variants", None)

    for opt in graph.get("class_options", []):
        for nid_str, ov in (opt.get("overrides") or {}).items():
            base_n = graph["nodes"].get(nid_str)
            if not base_n:
                continue
            if ov.get("n") != base_n.get("name") or ov.get("s") != base_n.get("stats"):
                cv = base_n.setdefault("class_variants", [])
                cv.append({
                    "class_key": opt["key"],
                    "class_name": opt["name"],
                    "name": ov["n"],
                    "stats": ov["s"],
                    "node_type": ov.get("t") or base_n.get("node_type", "小天賦"),
                })

    data["passives"] = [graph["nodes"][r["id"]] for r in source["passives"]]
    # Use authentic TW variantEffects for ascendancy choices as well
    tw_choice_by_node = {}
    for nid, src in raw.items():
        if src.get("variantEffects"):
            tw_choice_by_node[nid] = {v["effect"]: v for v in src["variantEffects"]}
    if "16433" in raw and "57253" in raw and "12795" in raw:
        tw_choice_by_node["16433"] = {
            57253: dict(raw["57253"], effect=57253),
            12795: dict(raw["12795"], effect=12795),
        }
    for asc in data["ascendancies"]:
        tw_name = by_english.get(asc["english_name"], asc["name"])
        asc["name"] = asc["page_name"] = tw_name
        asc["tree_name"] = fmt_tw_bilingual(asc["english_name"], tw_name) if asc.get("tree_name") else ""
        if asc.get("base_class_slug") in class_en_to_tw:
            asc["base_class"] = class_en_to_tw[asc["base_class_slug"]]
        for n in asc["nodes"]:
            g = graph["nodes"].get(str(n["id"]))
            if g:
                n.update(name=g["name"], stats=g["stats"])
            if n.get("choices") and str(n["id"]) in tw_choice_by_node:
                ve_map = tw_choice_by_node[str(n["id"])]
                for ch in n["choices"]:
                    v_tw = ve_map.get(ch.get("effect"))
                    if v_tw and v_tw.get("stats"):
                        tw_stats = [cs for cs in (clean_tw_stat(x) for x in v_tw["stats"]) if cs]
                        if tw_stats:
                            ch["stats"] = tw_stats
                    if v_tw and v_tw.get("grantedSkill"):
                        gs = v_tw["grantedSkill"]
                        if gs.get("typeLine"):
                            ch["skill"] = clean_tw_stat(gs["typeLine"])
                        if gs.get("secDescrText"):
                            ch["description"] = clean_tw_stat(gs["secDescrText"])
    for kind, key in (("atlas_tree", "id"), ("keywords", "slug")):
        present = {r[key] for r in data[kind]}
        missing = [local(r) for r in source[kind] if r[key] not in present]
        for row in missing:
            row["translation_source"] = "zh-fallback"
        data[kind].extend(missing)
        report[kind] = [r[key] for r in missing]
    for r in data["catalysts"]:
        r["description"] = re.sub(r"^堆疊數量: 1 / 20", "", r["description"])
    t2s_convert = lru_cache(None)(OpenCC("tw2s").convert)
    aliases = {}
    for kind in ("skills", "uniques", "bases", "passives", "ascendancies", "anoints"):
        group = aliases[kind] = {}
        for lang, records in [
            ("cn", source[kind]),
            ("us", rows(CN / "en" / paths[kind])),
            ("tw", data[kind]),
        ]:
            for r in records:
                key = r["id"] if kind == "passives" else r["slug"]
                group.setdefault(key, {})[lang] = r["name"]
        for entry in group.values():
            tw_val = entry.get("tw") or ""
            cn_val = entry.get("cn") or ""
            if tw_val and re.search("[一-龥]", tw_val):
                tw_s = t2s_convert(tw_val)
                if tw_s and tw_s != tw_val and tw_s not in cn_val:
                    entry["tw_s"] = tw_s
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
