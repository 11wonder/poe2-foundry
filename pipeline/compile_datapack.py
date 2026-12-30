#!/usr/bin/env python3
"""Compile PoE2 Foundry raw `output/` datasets into compact v2 SQLite DataPacks.

Python 3.9+ stdlib only. Produces:
  - core.sqlite         (language-independent graph, ids, mods, templates, trade config)
  - lang-zh.sqlite      (ZH localized payloads + FTS5 trigram + docs + en templates)
  - lang-en.sqlite      (EN localized payloads + FTS5 trigram + docs + en templates)
  - lang-tw.sqlite      (TW localized payloads + FTS5 trigram + docs + en templates)
  - media-manifest.json (SHA-256 content-addressed asset index with abstract asset_key)
"""
from __future__ import annotations

import argparse
import ast
import hashlib
import json
import re
import shutil
import sqlite3
import sys
import unicodedata
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable

SCHEMA_VERSION = 2
PACK_VERSION = "1.0.1"

REPO_ROOT = Path(__file__).resolve().parent.parent

# Verified fallback constants copied from upstream timeless_jewel.py (15b26f7).
DEFAULT_TRADE_CONFIG: dict[str, Any] = {
    "defaultLeague": "Conquerors of Wraeclast",
    "leagues": [
        "Conquerors of Wraeclast",
        "HC Conquerors of Wraeclast",
        "Standard",
        "Hardcore",
    ],
    "servers": {
        "cn": {
            "key": "cn",
            "label": {"zh": "国服", "tw": "國服", "en": "CN"},
            "host": "https://poe.game.qq.com",
            "defaultLeague": "瓦尔克拉斯征服者",
            "leagues": [
                "瓦尔克拉斯征服者",
                "瓦尔克拉斯征服者（专家）",
                "永久",
                "永久（专家）",
            ],
            "jewelNames": {"6": "英雄的悲歌", "7": "不朽之恨"},
            "urlMode": "query",
        },
        "intl": {
            "key": "intl",
            "label": {"zh": "国际服", "tw": "國際服", "en": "Intl"},
            "host": "https://www.pathofexile.com",
            "defaultLeague": "Conquerors of Wraeclast",
            "leagues": [
                "Conquerors of Wraeclast",
                "HC Conquerors of Wraeclast",
                "Standard",
                "Hardcore",
            ],
            "jewelNames": {"6": "Heroic Tragedy", "7": "Undying Hate"},
            "urlMode": "gzip",
        },
        "tw": {
            "key": "tw",
            "label": {"zh": "台服", "tw": "台服", "en": "TW"},
            "host": "https://pathofexile.tw",
            "defaultLeague": "瓦爾克拉斯征服者",
            "leagues": [
                "瓦爾克拉斯征服者",
                "瓦爾克拉斯征服者（專家）",
                "標準",
                "專家",
            ],
            "jewelNames": {"6": "英雄悲劇", "7": "不朽恨意"},
            "urlMode": "gzip",
        },
    },
}

SOCKETABLE_SOURCE_KEYS = {
    "Rune",
    "UniqueRune",
    "SoulCore",
    "Idol",
    "AbyssalEye",
    "CongealedMist",
    "socketable",
}
MOD_TEMPLATE_SOURCES = SOCKETABLE_SOURCE_KEYS | {
    "essence",
    "perfect_essence",
    "normal",
    "bonded",
    "desecrated",
    "corrupted",
    "corruption_upgrade",
}
NUMBER_RE = re.compile(r"\((\d+(?:\.\d+)?)\s*[—–−-]\s*(\d+(?:\.\d+)?)\)|(\d+(?:\.\d+)?)")
BONDED_PREFIX_RE = re.compile(r"^(?:羁绊|绑定|bonded)\s*:\s*")
ATTR_VARIANTS_RE = re.compile(r"^(力量|敏捷|智慧)\s+(\+.+)$")
TEMPLATE_NUM_RE = re.compile(r"[+-]?\(\s*\d+(?:\.\d+)?\s*[—–−-]\s*\d+(?:\.\d+)?\s*\)|[+-]?\d+(?:\.\d+)?")
MOD_KEYS = ("category_slug", "source_key", "mod_family", "level")

LANG_PREFIX = {"zh": "", "en": "en", "tw": "tw"}


def jdump(obj: Any) -> str:
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"))


def load_json(path: Path, default: Any = None) -> Any:
    if not path.is_file():
        return default
    return json.loads(path.read_text(encoding="utf-8"))


def load_jsonl(path: Path) -> list[dict[str, Any]]:
    if not path.is_file():
        return []
    rows: list[dict[str, Any]] = []
    with path.open("r", encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if line:
                rows.append(json.loads(line))
    return rows


def lang_path(data_dir: Path, lang: str, rel: str) -> Path:
    prefix = LANG_PREFIX[lang]
    return (data_dir / prefix / rel) if prefix else (data_dir / rel)


def pattern_norm(text: str) -> tuple[str, list[list[float]]]:
    """NFKC-normalized `#` mod template matching upstream `build_affixes.pattern`."""
    values: list[list[float]] = []

    def capture(m: re.Match[str]) -> str:
        lo = float(m.group(1) or m.group(3))
        hi = float(m.group(2) or m.group(3))
        values.append([lo, hi])
        return "#"

    s = unicodedata.normalize("NFKC", text).casefold().replace("’", "'")
    s = BONDED_PREFIX_RE.sub("", s)
    key = re.sub(r"\s+", "", NUMBER_RE.sub(capture, s))
    return key, values


def expand_attr_variants(line: str) -> list[str]:
    for options in ("力量、敏捷或智慧", "Strength, Dexterity or Intelligence"):
        if options in line:
            parts = re.split(r"、|或|, | or ", options)
            variants = [line.replace(options, val) for val in parts]
            return [ATTR_VARIANTS_RE.sub(r"\2 \1", v) for v in variants]
    return [line]


def locale_template(text: str) -> tuple[str, int]:
    count = 0

    def repl(_m: re.Match[str]) -> str:
        nonlocal count
        count += 1
        return "#"

    norm = unicodedata.normalize("NFKC", text).strip()
    return TEMPLATE_NUM_RE.sub(repl, norm), count


def same_modifier(left: dict[str, Any], right: dict[str, Any]) -> bool:
    return all(left.get(k) == right.get(k) for k in MOD_KEYS)


def extract_trade_config(upstream: Path | None) -> dict[str, Any]:
    """Read TRADE_LEAGUES & TRADE_SERVERS from upstream timeless_jewel.py safely via AST."""
    if not upstream:
        return DEFAULT_TRADE_CONFIG
    tj_path = upstream / "timeless_jewel.py"
    if not tj_path.is_file():
        return DEFAULT_TRADE_CONFIG
    tree = ast.parse(tj_path.read_text(encoding="utf-8"), filename=str(tj_path))
    env: dict[str, Any] = {}
    for node in tree.body:
        if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
            name = node.targets[0].id
            if name in ("DEFAULT_LEAGUE", "TRADE_LEAGUES"):
                env[name] = ast.literal_eval(node.value)
        elif isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name):
            name = node.target.id
            if name == "TRADE_SERVERS" and node.value is not None:
                # Replace bare Name('TRADE_LEAGUES') with literal before eval.
                raw_src = ast.get_source_segment(tj_path.read_text(encoding="utf-8"), node.value)
                if raw_src:
                    servers = eval(raw_src, {"__builtins__": {}}, env)  # noqa: S307
                    norm_servers: dict[str, Any] = {}
                    for k, v in servers.items():
                        sv = dict(v)
                        sv["leagues"] = list(sv["leagues"])
                        sv["jewelNames"] = {str(jk): jv for jk, jv in sv["jewelNames"].items()}
                        norm_servers[k] = sv
                    return {
                        "defaultLeague": env.get("DEFAULT_LEAGUE", DEFAULT_TRADE_CONFIG["defaultLeague"]),
                        "leagues": list(env.get("TRADE_LEAGUES", DEFAULT_TRADE_CONFIG["leagues"])),
                        "servers": norm_servers,
                    }
    return DEFAULT_TRADE_CONFIG


def build_socketables_index(mods: list[dict[str, Any]]) -> list[dict[str, Any]]:
    by_name: dict[str, dict[str, Any]] = {}
    for m in mods:
        sk = m.get("source_key")
        if sk not in SOCKETABLE_SOURCE_KEYS and sk != "bonded":
            continue
        name = (m.get("name") or "").strip()
        if not name:
            continue
        entry = by_name.setdefault(
            name,
            {"name": name, "effects": [], "bonded_effects": [], "_se": set(), "_sb": set()},
        )
        cat = m.get("category") or ""
        grp = m.get("category_group") or ""
        txt = m.get("text") or ""
        key = (grp, txt)
        bucket_list = "bonded_effects" if sk == "bonded" else "effects"
        seen_key = "_sb" if sk == "bonded" else "_se"
        if key not in entry[seen_key]:
            entry[seen_key].add(key)
            entry[bucket_list].append({"group": grp, "categories": [cat], "text": txt})
        else:
            for e in entry[bucket_list]:
                if e["group"] == grp and e["text"] == txt and cat not in e["categories"]:
                    e["categories"].append(cat)
                    break
    out = []
    for entry in by_name.values():
        entry.pop("_se", None)
        entry.pop("_sb", None)
        out.append(entry)
    out.sort(key=lambda x: x["name"])
    return out


def collect_search_text(values: Iterable[Any]) -> str:
    parts: list[str] = []
    for v in values:
        if v is None:
            continue
        if isinstance(v, str):
            s = v.strip()
            if s:
                parts.append(s)
        elif isinstance(v, (int, float, bool)):
            parts.append(str(v))
        elif isinstance(v, list):
            parts.append(collect_search_text(v))
        elif isinstance(v, dict):
            parts.append(collect_search_text(v.values()))
    return " ".join(p for p in parts if p).casefold()


def open_fresh_sqlite(path: Path) -> sqlite3.Connection:
    if path.exists():
        path.unlink()
    conn = sqlite3.connect(str(path))
    conn.execute("PRAGMA page_size = 4096")
    conn.execute("PRAGMA journal_mode = OFF")
    conn.execute("PRAGMA synchronous = OFF")
    conn.execute("PRAGMA temp_store = MEMORY")
    return conn


def finalize_sqlite(conn: sqlite3.Connection) -> None:
    conn.commit()
    conn.execute("VACUUM")
    conn.execute("PRAGMA optimize")
    conn.close()


def compile_core_sqlite(
    data_dir: Path,
    assets_dir: Path,
    out_path: Path,
    trade_config: dict[str, Any],
) -> dict[str, int]:
    conn = open_fresh_sqlite(out_path)
    cur = conn.cursor()

    cur.executescript(
        """
        CREATE TABLE meta (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );

        CREATE TABLE passive_nodes (
            id TEXT PRIMARY KEY,
            ninja_id TEXT,
            name TEXT NOT NULL,
            node_type TEXT,
            ascendancy TEXT,
            x REAL,
            y REAL,
            group_id TEXT,
            orbit INTEGER,
            orbit_index INTEGER,
            icon TEXT,
            icon_index INTEGER,
            is_notable INTEGER NOT NULL DEFAULT 0,
            is_keystone INTEGER NOT NULL DEFAULT 0,
            is_jewel_socket INTEGER NOT NULL DEFAULT 0,
            is_blighted INTEGER NOT NULL DEFAULT 0,
            is_dnt INTEGER NOT NULL DEFAULT 0,
            neighbors_json TEXT NOT NULL,
            stats_json TEXT NOT NULL,
            flavour_text_json TEXT NOT NULL
        );
        CREATE INDEX idx_passive_nodes_ninja_id ON passive_nodes(ninja_id);
        CREATE INDEX idx_passive_nodes_type ON passive_nodes(node_type);

        CREATE TABLE passive_edges (
            source TEXT NOT NULL,
            target TEXT NOT NULL,
            orbit INTEGER,
            PRIMARY KEY (source, target)
        );
        CREATE INDEX idx_passive_edges_target ON passive_edges(target);

        CREATE TABLE passive_groups (
            id TEXT PRIMARY KEY,
            x REAL NOT NULL,
            y REAL NOT NULL
        );

        CREATE TABLE passive_meta (
            key TEXT PRIMARY KEY,
            value_json TEXT NOT NULL
        );

        CREATE TABLE mods_core (
            id INTEGER PRIMARY KEY,
            category_group TEXT,
            category TEXT,
            category_slug TEXT,
            source TEXT,
            source_key TEXT,
            affix_type TEXT,
            name TEXT,
            level INTEGER,
            weight INTEGER,
            mod_family_json TEXT NOT NULL,
            tags_json TEXT NOT NULL,
            text TEXT NOT NULL,
            url TEXT
        );
        CREATE INDEX idx_mods_core_cat_src ON mods_core(category_slug, source_key);
        CREATE INDEX idx_mods_core_source_key ON mods_core(source_key);

        CREATE TABLE mod_templates (
            id INTEGER PRIMARY KEY,
            mod_id INTEGER NOT NULL,
            category_slug TEXT,
            category TEXT,
            source_key TEXT,
            affix_type TEXT,
            level INTEGER,
            weight INTEGER,
            mod_family_json TEXT NOT NULL,
            tier INTEGER NOT NULL,
            template_key TEXT NOT NULL,
            part_index INTEGER NOT NULL,
            parts_total INTEGER NOT NULL,
            bounds_json TEXT NOT NULL,
            lang TEXT NOT NULL
        );
        CREATE INDEX idx_mod_templates_lookup ON mod_templates(category_slug, template_key);
        CREATE INDEX idx_mod_templates_mod_id ON mod_templates(mod_id);

        CREATE TABLE bases_core (
            slug TEXT PRIMARY KEY,
            name TEXT,
            name_en TEXT,
            grp TEXT,
            category TEXT,
            category_slug TEXT,
            item_class TEXT,
            req_level INTEGER,
            req_str INTEGER,
            req_dex INTEGER,
            req_int INTEGER,
            image_key TEXT,
            payload_json TEXT NOT NULL
        );
        CREATE INDEX idx_bases_core_cat ON bases_core(category_slug);

        CREATE TABLE uniques_core (
            slug TEXT PRIMARY KEY,
            name TEXT,
            english_name TEXT,
            base_type TEXT,
            item_class TEXT,
            tab TEXT,
            corrupted INTEGER NOT NULL DEFAULT 0,
            image_key TEXT,
            has_card INTEGER NOT NULL DEFAULT 0,
            payload_json TEXT NOT NULL
        );
        CREATE INDEX idx_uniques_core_tab ON uniques_core(tab);

        CREATE TABLE skills_core (
            slug TEXT PRIMARY KEY,
            name TEXT,
            english_name TEXT,
            category TEXT,
            gem_color TEXT,
            type_line TEXT,
            icon_key TEXT,
            pob_gem_id TEXT,
            pob_granted_effect_id TEXT,
            payload_json TEXT NOT NULL
        );
        CREATE INDEX idx_skills_core_cat ON skills_core(category);

        CREATE TABLE pob_gem_ids (
            slug TEXT PRIMARY KEY,
            gem_id TEXT NOT NULL,
            granted_effect_id TEXT NOT NULL,
            meta_json TEXT
        );

        CREATE TABLE anoints_core (
            slug TEXT PRIMARY KEY,
            name TEXT,
            english_name TEXT,
            anoint_only INTEGER NOT NULL DEFAULT 0,
            emotion_slugs_json TEXT NOT NULL,
            payload_json TEXT NOT NULL
        );

        CREATE TABLE ascendancies_core (
            slug TEXT PRIMARY KEY,
            base_class_slug TEXT,
            name TEXT,
            english_name TEXT,
            tree_name TEXT,
            icon_key TEXT,
            art_key TEXT,
            payload_json TEXT NOT NULL
        );

        CREATE TABLE timeless_meta (
            key TEXT PRIMARY KEY,
            value_json TEXT NOT NULL
        );

        CREATE TABLE trade_config (
            key TEXT PRIMARY KEY,
            value_json TEXT NOT NULL
        );

        CREATE TABLE spectres_core (
            slug TEXT PRIMARY KEY,
            name TEXT,
            name_en TEXT,
            category TEXT,
            spectre_spirit_min INTEGER,
            spectre_spirit_max INTEGER,
            payload_json TEXT NOT NULL
        );

        CREATE TABLE bosses_core (
            slug TEXT PRIMARY KEY,
            name TEXT,
            english_name TEXT,
            category TEXT,
            drop_count INTEGER,
            payload_json TEXT NOT NULL
        );

        CREATE TABLE crafting_core (
            slug TEXT PRIMARY KEY,
            name TEXT,
            name_en TEXT,
            category TEXT,
            image_key TEXT,
            payload_json TEXT NOT NULL
        );

        CREATE TABLE constants_core (
            id INTEGER PRIMARY KEY,
            category TEXT,
            grp TEXT,
            code TEXT,
            value TEXT,
            url TEXT
        );
        CREATE INDEX idx_constants_core_group ON constants_core(grp, code);

        CREATE TABLE keywords_core (
            slug TEXT PRIMARY KEY,
            name TEXT,
            aliases_json TEXT NOT NULL,
            description TEXT,
            url TEXT
        );

        CREATE TABLE socketables_core (
            name TEXT PRIMARY KEY,
            effects_json TEXT NOT NULL,
            bonded_effects_json TEXT NOT NULL
        );

        CREATE TABLE atlas_tree_core (
            id TEXT PRIMARY KEY,
            name TEXT,
            node_type TEXT,
            stats_json TEXT NOT NULL,
            url TEXT
        );

        CREATE TABLE monster_mods_core (
            id INTEGER PRIMARY KEY,
            mod_type TEXT,
            level INTEGER,
            name TEXT,
            text TEXT,
            url TEXT
        );

        CREATE TABLE monster_stats_core (
            level INTEGER PRIMARY KEY,
            payload_json TEXT NOT NULL
        );

        CREATE TABLE catalysts_core (
            slug TEXT PRIMARY KEY,
            name TEXT,
            target_tag TEXT,
            description TEXT,
            url TEXT
        );

        CREATE TABLE quest_rewards_core (
            id INTEGER PRIMARY KEY,
            slug TEXT,
            name TEXT,
            category TEXT,
            act TEXT,
            payload_json TEXT NOT NULL
        );

        CREATE TABLE waystones_core (
            id INTEGER PRIMARY KEY,
            section TEXT,
            name TEXT,
            affix_type TEXT,
            level TEXT,
            text TEXT,
            url TEXT
        );

        CREATE TABLE vaal_enchants_core (
            id INTEGER PRIMARY KEY,
            grp TEXT,
            category TEXT,
            category_slug TEXT,
            level INTEGER,
            weight INTEGER,
            tags_json TEXT NOT NULL,
            text TEXT,
            url TEXT
        );
        CREATE INDEX idx_vaal_enchants_cat ON vaal_enchants_core(category_slug);

        CREATE TABLE slug_map (
            kind TEXT NOT NULL,
            lang TEXT NOT NULL,
            alias_lower TEXT NOT NULL,
            slug TEXT NOT NULL,
            PRIMARY KEY (kind, lang, alias_lower, slug)
        );
        CREATE INDEX idx_slug_map_lookup ON slug_map(kind, alias_lower);
        """
    )

    counts: dict[str, int] = {}

    # 1. Passive tree + ninja_id extracted from raw_tree_tw_1.0.json
    pg = load_json(data_dir / "passive_tree/poe2_passive_graph.json", {})
    raw_tw = load_json(data_dir / "passive_tree/raw_tree_tw_1.0.json", {})
    raw_nodes = raw_tw.get("nodes", {}) if isinstance(raw_tw, dict) else {}
    ninja_by_id: dict[str, str] = {}
    for nid, row in raw_nodes.items():
        if isinstance(row, dict) and isinstance(row.get("id"), str) and row["id"]:
            ninja_by_id[str(nid)] = row["id"]

    nodes = pg.get("nodes", {})
    node_rows = []
    for nid, n in nodes.items():
        sid = str(nid)
        node_rows.append(
            (
                sid,
                ninja_by_id.get(sid),
                n.get("name") or "",
                n.get("node_type"),
                n.get("ascendancy"),
                n.get("x"),
                n.get("y"),
                str(n.get("group")) if n.get("group") is not None else None,
                n.get("orbit"),
                n.get("orbit_index"),
                n.get("icon"),
                n.get("icon_index"),
                1 if n.get("is_notable") else 0,
                1 if n.get("is_keystone") else 0,
                1 if n.get("is_jewel_socket") else 0,
                1 if n.get("is_blighted") else 0,
                1 if n.get("is_dnt") else 0,
                jdump(n.get("neighbors") or []),
                jdump(n.get("stats") or []),
                jdump(n.get("flavour_text") or []),
            )
        )
    cur.executemany(
        "INSERT INTO passive_nodes VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        node_rows,
    )
    counts["passive_nodes"] = len(node_rows)
    counts["passive_ninja_ids"] = sum(1 for r in node_rows if r[1])

    edge_rows = []
    seen_edges: set[tuple[str, str]] = set()
    for e in pg.get("edges") or []:
        pair = (str(e["source"]), str(e["target"]))
        if pair not in seen_edges:
            seen_edges.add(pair)
            edge_rows.append((pair[0], pair[1], e.get("orbit")))
    cur.executemany("INSERT INTO passive_edges VALUES (?,?,?)", edge_rows)
    counts["passive_edges"] = len(edge_rows)

    grp_rows = []
    for gid, coords in (pg.get("group_centers") or {}).items():
        if isinstance(coords, list) and len(coords) >= 2:
            grp_rows.append((str(gid), float(coords[0]), float(coords[1])))
    cur.executemany("INSERT INTO passive_groups VALUES (?,?,?)", grp_rows)
    counts["passive_groups"] = len(grp_rows)

    for k in ("meta", "class_starts", "class_groups", "class_options", "ascendancy_starts", "points", "constants"):
        if k in pg:
            cur.execute("INSERT INTO passive_meta VALUES (?,?)", (k, jdump(pg[k])))
    atlas_json = load_json(data_dir / "passive_tree/poe2_passive_atlas.json")
    if atlas_json is not None:
        cur.execute("INSERT INTO passive_meta VALUES (?,?)", ("sprite_atlas", jdump(atlas_json)))

    # 2. Mods + mod_templates (pre-normalized NFKC `#`, precomputed tier)
    zh_mods = load_jsonl(data_dir / "poe2_mods.jsonl")
    en_mods = load_jsonl(data_dir / "en/poe2_mods.jsonl")
    cur.executemany(
        "INSERT INTO mods_core VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        [
            (
                idx,
                m.get("category_group"),
                m.get("category"),
                m.get("category_slug"),
                m.get("source"),
                m.get("source_key"),
                m.get("affix_type"),
                m.get("name"),
                m.get("level"),
                m.get("weight"),
                jdump(m.get("mod_family") or []),
                jdump(m.get("tags") or []),
                str(m.get("text") or ""),
                m.get("url"),
            )
            for idx, m in enumerate(zh_mods)
        ],
    )
    counts["mods_core"] = len(zh_mods)

    # First pass: collect family levels for tier computation matching build_affixes.py
    pending_templates: list[tuple[int, dict[str, Any], tuple[Any, ...], int, int, str, list[list[float]], str]] = []
    family_levels: dict[tuple[Any, ...], set[int]] = defaultdict(set)
    for idx, zh in enumerate(zh_mods):
        source = zh.get("source_key")
        if source not in MOD_TEMPLATE_SOURCES:
            continue
        en = en_mods[idx] if idx < len(en_mods) and same_modifier(zh, en_mods[idx]) else {}
        parts = str(zh.get("text") or "").split(" / ")
        other = str(en.get("text") or "").split(" / ") if en else []
        signature = tuple(pattern_norm(p)[0] for p in parts)
        family = (
            zh.get("category"),
            zh.get("affix_type"),
            tuple(zh.get("mod_family") or []),
            source,
            signature,
        )
        lvl = zh.get("level")
        if lvl is not None:
            family_levels[family].add(int(lvl))
        for lang_code, lines in (("zh", parts), ("en", other)):
            if not lines or len(lines) != len(parts):
                continue
            for p_idx, line in enumerate(lines):
                for variant in expand_attr_variants(line):
                    t_key, bounds = pattern_norm(variant)
                    if t_key:
                        pending_templates.append((idx, zh, family, p_idx, len(parts), t_key, bounds, lang_code))

    tmpl_rows = []
    for tid, (mod_id, zh, family, p_idx, p_total, t_key, bounds, lang_code) in enumerate(pending_templates):
        lvl = zh.get("level")
        tier = 1 + sum(1 for lv in family_levels[family] if lvl is not None and lv > int(lvl))
        tmpl_rows.append(
            (
                tid,
                mod_id,
                zh.get("category_slug"),
                zh.get("category"),
                zh.get("source_key"),
                zh.get("affix_type"),
                lvl,
                zh.get("weight"),
                jdump(zh.get("mod_family") or []),
                tier,
                t_key,
                p_idx,
                p_total,
                jdump(bounds),
                lang_code,
            )
        )
    cur.executemany(
        "INSERT INTO mod_templates VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        tmpl_rows,
    )
    counts["mod_templates"] = len(tmpl_rows)

    # 3. Socketables index
    socketables = build_socketables_index(zh_mods)
    cur.executemany(
        "INSERT INTO socketables_core VALUES (?,?,?)",
        [(s["name"], jdump(s["effects"]), jdump(s["bonded_effects"])) for s in socketables],
    )
    counts["socketables_core"] = len(socketables)

    # 4. Bases
    def img_to_key(raw: str | None, prefix: str) -> str | None:
        if not raw:
            return None
        name = Path(raw.replace("\\", "/")).name
        return f"{prefix}/{name}" if name else None

    bases = load_jsonl(data_dir / "bases/poe2_bases.jsonl")
    seen_base_slugs: set[str] = set()
    base_rows = []
    for i, b in enumerate(bases):
        slug = b.get("slug") or f"base_{i}"
        if slug in seen_base_slugs:
            continue
        seen_base_slugs.add(slug)
        base_rows.append(
            (
                slug,
                b.get("name"),
                b.get("name_en"),
                b.get("group"),
                b.get("category"),
                b.get("category_slug"),
                b.get("item_class"),
                b.get("req_level"),
                b.get("req_str"),
                b.get("req_dex"),
                b.get("req_int"),
                img_to_key(b.get("image_file"), "base"),
                jdump(b),
            )
        )
    cur.executemany("INSERT INTO bases_core VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)", base_rows)
    counts["bases_core"] = len(base_rows)

    # 5. Uniques + cards presence
    uniques = load_jsonl(data_dir / "uniques/poe2_uniques.jsonl")
    unique_cards = load_json(data_dir / "uniques/poe2_unique_cards.json", {})
    seen_u_slugs: set[str] = set()
    u_rows = []
    for i, u in enumerate(uniques):
        slug = u.get("slug") or f"unique_{i}"
        if slug in seen_u_slugs:
            continue
        seen_u_slugs.add(slug)
        u_rows.append(
            (
                slug,
                u.get("name"),
                u.get("english_name"),
                u.get("base_type"),
                u.get("item_class"),
                u.get("tab"),
                1 if u.get("corrupted") else 0,
                img_to_key(u.get("image_file"), "unique"),
                1 if slug in unique_cards else 0,
                jdump(u),
            )
        )
    cur.executemany("INSERT INTO uniques_core VALUES (?,?,?,?,?,?,?,?,?,?)", u_rows)
    counts["uniques_core"] = len(u_rows)

    # 6. pob-gem-ids + skills pre-joined
    pob_gems_doc = load_json(assets_dir / "pob-gem-ids.json", {})
    pob_gems = pob_gems_doc.get("gems", {}) if isinstance(pob_gems_doc, dict) else {}
    pob_overrides = pob_gems_doc.get("nameSpecOverrides", {}) if isinstance(pob_gems_doc, dict) else {}
    cur.executemany(
        "INSERT INTO pob_gem_ids VALUES (?,?,?,?)",
        [
            (slug, pair[0], pair[1], None)
            for slug, pair in pob_gems.items()
            if isinstance(pair, list) and len(pair) >= 2
        ],
    )
    if pob_overrides:
        cur.execute("INSERT INTO meta VALUES (?,?)", ("pob_gem_name_spec_overrides", jdump(pob_overrides)))
    counts["pob_gem_ids"] = len(pob_gems)

    skills = load_jsonl(data_dir / "skills/poe2_skills.jsonl")
    seen_s_slugs: set[str] = set()
    s_rows = []
    for i, s in enumerate(skills):
        slug = s.get("slug") or f"skill_{i}"
        if slug in seen_s_slugs:
            continue
        seen_s_slugs.add(slug)
        pair = pob_gems.get(slug)
        s_rows.append(
            (
                slug,
                s.get("name"),
                s.get("english_name"),
                s.get("category"),
                s.get("gem_color"),
                s.get("type_line"),
                img_to_key(s.get("icon_file"), "skill"),
                pair[0] if isinstance(pair, list) and len(pair) >= 2 else None,
                pair[1] if isinstance(pair, list) and len(pair) >= 2 else None,
                jdump(s),
            )
        )
    cur.executemany("INSERT INTO skills_core VALUES (?,?,?,?,?,?,?,?,?,?)", s_rows)
    counts["skills_core"] = len(s_rows)

    # 7. Anoints
    anoints = load_jsonl(data_dir / "liquid_emotions/poe2_anoints.jsonl")
    cur.executemany(
        "INSERT OR REPLACE INTO anoints_core VALUES (?,?,?,?,?,?)",
        [
            (
                a.get("slug") or f"anoint_{i}",
                a.get("name"),
                a.get("english_name"),
                1 if a.get("anoint_only") else 0,
                jdump(a.get("emotion_slugs") or []),
                jdump(a),
            )
            for i, a in enumerate(anoints)
        ],
    )
    counts["anoints_core"] = len(anoints)

    # 8. Ascendancies
    ascendancies = load_jsonl(data_dir / "ascendancies/poe2_ascendancies.jsonl")
    cur.executemany(
        "INSERT OR REPLACE INTO ascendancies_core VALUES (?,?,?,?,?,?,?,?)",
        [
            (
                a.get("slug") or f"asc_{i}",
                a.get("base_class_slug"),
                a.get("name"),
                a.get("english_name"),
                a.get("tree_name"),
                img_to_key(a.get("icon_file"), "ascendancy"),
                img_to_key(a.get("art_file"), "ascendancy"),
                jdump(a),
            )
            for i, a in enumerate(ascendancies)
        ],
    )
    counts["ascendancies_core"] = len(ascendancies)

    # 9. Timeless meta & trade config
    tm = load_json(data_dir / "timeless/poe2_timeless_meta.json", {})
    for k, v in tm.items():
        cur.execute("INSERT INTO timeless_meta VALUES (?,?)", (k, jdump(v)))
    counts["timeless_meta"] = len(tm)

    for k, v in trade_config.items():
        cur.execute("INSERT INTO trade_config VALUES (?,?)", (k, jdump(v)))
    counts["trade_config"] = len(trade_config)

    # 10. Endgame / auxiliary datasets
    spectres = load_jsonl(data_dir / "monsters/poe2_spectres.jsonl")
    cur.executemany(
        "INSERT OR REPLACE INTO spectres_core VALUES (?,?,?,?,?,?,?)",
        [
            (
                sp.get("slug") or f"spectre_{i}",
                sp.get("name"),
                sp.get("name_en"),
                sp.get("category"),
                sp.get("spectre_spirit_min"),
                sp.get("spectre_spirit_max"),
                jdump(sp),
            )
            for i, sp in enumerate(spectres)
        ],
    )
    counts["spectres_core"] = len(spectres)

    bosses = load_jsonl(data_dir / "bosses/poe2_bosses.jsonl")
    cur.executemany(
        "INSERT OR REPLACE INTO bosses_core VALUES (?,?,?,?,?,?)",
        [
            (
                b.get("slug") or f"boss_{i}",
                b.get("name"),
                b.get("english_name"),
                b.get("category"),
                b.get("drop_count"),
                jdump(b),
            )
            for i, b in enumerate(bosses)
        ],
    )
    counts["bosses_core"] = len(bosses)

    crafting = load_jsonl(data_dir / "crafting/poe2_crafting.jsonl")
    cur.executemany(
        "INSERT OR REPLACE INTO crafting_core VALUES (?,?,?,?,?,?)",
        [
            (
                c.get("slug") or f"craft_{i}",
                c.get("name"),
                c.get("name_en"),
                c.get("category"),
                img_to_key(c.get("image_file"), "crafting"),
                jdump(c),
            )
            for i, c in enumerate(crafting)
        ],
    )
    counts["crafting_core"] = len(crafting)

    constants = load_jsonl(data_dir / "constants/poe2_game_constants.jsonl")
    cur.executemany(
        "INSERT INTO constants_core VALUES (?,?,?,?,?,?)",
        [
            (i, c.get("category"), c.get("group"), c.get("code"), str(c.get("value", "")), c.get("url"))
            for i, c in enumerate(constants)
        ],
    )
    counts["constants_core"] = len(constants)

    keywords = load_jsonl(data_dir / "keywords/poe2_keywords.jsonl")
    cur.executemany(
        "INSERT OR REPLACE INTO keywords_core VALUES (?,?,?,?,?)",
        [
            (
                kw.get("slug") or f"kw_{i}",
                kw.get("name"),
                jdump(kw.get("aliases") or []),
                kw.get("description"),
                kw.get("url"),
            )
            for i, kw in enumerate(keywords)
        ],
    )
    counts["keywords_core"] = len(keywords)

    atlas = load_jsonl(data_dir / "atlas/poe2_atlas_tree.jsonl")
    cur.executemany(
        "INSERT OR REPLACE INTO atlas_tree_core VALUES (?,?,?,?,?)",
        [
            (str(a.get("id") or i), a.get("name"), a.get("node_type"), jdump(a.get("stats") or []), a.get("url"))
            for i, a in enumerate(atlas)
        ],
    )
    counts["atlas_tree_core"] = len(atlas)

    mmods = load_jsonl(data_dir / "monsters/poe2_monster_mods.jsonl")
    cur.executemany(
        "INSERT INTO monster_mods_core VALUES (?,?,?,?,?,?)",
        [(i, m.get("mod_type"), m.get("level"), m.get("name"), m.get("text"), m.get("url")) for i, m in enumerate(mmods)],
    )
    counts["monster_mods_core"] = len(mmods)

    mstats = load_jsonl(data_dir / "monsters/poe2_monster_stats.jsonl")
    cur.executemany(
        "INSERT OR REPLACE INTO monster_stats_core VALUES (?,?)",
        [(int(ms["level"]), jdump(ms)) for ms in mstats if ms.get("level") is not None],
    )
    counts["monster_stats_core"] = len(mstats)

    catalysts = load_jsonl(data_dir / "crafting/poe2_catalysts.jsonl")
    cur.executemany(
        "INSERT OR REPLACE INTO catalysts_core VALUES (?,?,?,?,?)",
        [(c.get("slug") or f"cat_{i}", c.get("name"), c.get("target_tag"), c.get("description"), c.get("url")) for i, c in enumerate(catalysts)],
    )
    counts["catalysts_core"] = len(catalysts)

    quests = load_jsonl(data_dir / "quests/poe2_quest_rewards.jsonl")
    cur.executemany(
        "INSERT INTO quest_rewards_core VALUES (?,?,?,?,?,?)",
        [(i, q.get("slug"), q.get("name"), q.get("category"), q.get("act"), jdump(q)) for i, q in enumerate(quests)],
    )
    counts["quest_rewards_core"] = len(quests)

    waystones = load_jsonl(data_dir / "waystones/poe2_waystones.jsonl")
    cur.executemany(
        "INSERT INTO waystones_core VALUES (?,?,?,?,?,?,?)",
        [(i, w.get("section"), w.get("name"), w.get("affix_type"), str(w.get("level", "")), w.get("text"), w.get("url")) for i, w in enumerate(waystones)],
    )
    counts["waystones_core"] = len(waystones)

    vaal = load_jsonl(data_dir / "bases/poe2_vaal_enchants.jsonl")
    cur.executemany(
        "INSERT INTO vaal_enchants_core VALUES (?,?,?,?,?,?,?,?,?)",
        [
            (
                i,
                v.get("group"),
                v.get("category"),
                v.get("category_slug"),
                v.get("level"),
                v.get("weight"),
                jdump(v.get("tags") or []),
                v.get("text"),
                v.get("url"),
            )
            for i, v in enumerate(vaal)
        ],
    )
    counts["vaal_enchants_core"] = len(vaal)

    # 11. Cross-language slug_map
    slug_entries: set[tuple[str, str, str, str]] = set()
    for lang in ("zh", "en", "tw"):
        for kind, rel, name_fields in (
            ("unique", "uniques/poe2_uniques.jsonl", ("name", "english_name")),
            ("base", "bases/poe2_bases.jsonl", ("name", "name_en")),
            ("skill", "skills/poe2_skills.jsonl", ("name", "english_name")),
            ("anoint", "liquid_emotions/poe2_anoints.jsonl", ("name", "english_name")),
            ("ascendancy", "ascendancies/poe2_ascendancies.jsonl", ("name", "english_name", "tree_name")),
            ("spectre", "monsters/poe2_spectres.jsonl", ("name", "name_en")),
            ("boss", "bosses/poe2_bosses.jsonl", ("name", "english_name")),
            ("crafting", "crafting/poe2_crafting.jsonl", ("name", "name_en")),
            ("keyword", "keywords/poe2_keywords.jsonl", ("name",)),
        ):
            for row in load_jsonl(lang_path(data_dir, lang, rel)):
                slug = row.get("slug")
                if not slug:
                    continue
                slug_entries.add((kind, lang, slug.casefold(), slug))
                slug_entries.add((kind, lang, slug.replace("_", " ").casefold(), slug))
                for f in name_fields:
                    val = row.get(f)
                    if isinstance(val, str) and val.strip():
                        slug_entries.add((kind, lang, val.strip().replace("’", "'").casefold(), slug))
                for alias in row.get("aliases") or []:
                    if isinstance(alias, str) and alias.strip():
                        slug_entries.add((kind, lang, alias.strip().casefold(), slug))
    cur.executemany("INSERT OR IGNORE INTO slug_map VALUES (?,?,?,?)", sorted(slug_entries))
    counts["slug_map"] = len(slug_entries)

    # 12. Meta
    meta_items = {
        "schema_version": str(SCHEMA_VERSION),
        "pack_version": PACK_VERSION,
        "built_at": datetime.now(timezone.utc).isoformat(),
        "counts_json": jdump(counts),
    }
    cur.executemany("INSERT OR REPLACE INTO meta VALUES (?,?)", list(meta_items.items()))

    finalize_sqlite(conn)
    return counts


def compile_lang_sqlite(data_dir: Path, lang: str, out_path: Path) -> dict[str, int]:
    conn = open_fresh_sqlite(out_path)
    cur = conn.cursor()
    cur.executescript(
        """
        CREATE TABLE i18n_records (
            entity_type TEXT NOT NULL,
            entity_id TEXT NOT NULL,
            payload_json TEXT NOT NULL,
            search_text_lower TEXT NOT NULL,
            PRIMARY KEY (entity_type, entity_id)
        );
        CREATE INDEX idx_i18n_type ON i18n_records(entity_type);

        CREATE VIRTUAL TABLE i18n_fts USING fts5(
            entity_type UNINDEXED,
            entity_id UNINDEXED,
            search_text,
            tokenize='trigram'
        );

        CREATE TABLE en_locale_templates (
            en_template TEXT NOT NULL,
            local_template TEXT NOT NULL,
            arity INTEGER NOT NULL,
            PRIMARY KEY (en_template, local_template)
        );

        CREATE TABLE docs (
            key TEXT PRIMARY KEY,
            content TEXT NOT NULL
        );
        """
    )

    records: list[tuple[str, str, str, str]] = []
    seen: set[tuple[str, str]] = set()

    def add_rows(entity_type: str, rows: list[dict[str, Any]], id_fn, search_fields: tuple[str, ...]) -> None:
        for idx, row in enumerate(rows):
            eid = str(id_fn(row, idx))
            if (entity_type, eid) in seen:
                continue
            seen.add((entity_type, eid))
            if search_fields:
                st = collect_search_text([row.get(f) for f in search_fields])
            else:
                st = collect_search_text(row.values())
            records.append((entity_type, eid, jdump(row), st))

    add_rows("mod", load_jsonl(lang_path(data_dir, lang, "poe2_mods.jsonl")), lambda r, i: i, ("name", "category", "category_group", "source", "text", "tags"))
    add_rows("base", load_jsonl(lang_path(data_dir, lang, "bases/poe2_bases.jsonl")), lambda r, i: r.get("slug") or i, ("name", "name_en", "category", "group", "item_class", "implicits", "explicits", "granted_skills"))
    add_rows("unique", load_jsonl(lang_path(data_dir, lang, "uniques/poe2_uniques.jsonl")), lambda r, i: r.get("slug") or i, ("name", "english_name", "base_type", "item_class", "tab", "implicit_mods", "explicit_mods", "cultivated_mods", "granted_skills"))
    add_rows("skill", load_jsonl(lang_path(data_dir, lang, "skills/poe2_skills.jsonl")), lambda r, i: r.get("slug") or i, ("name", "english_name", "category", "type_line", "tags", "description", "explicit_mods", "quality_mods"))
    add_rows("anoint", load_jsonl(lang_path(data_dir, lang, "liquid_emotions/poe2_anoints.jsonl")), lambda r, i: r.get("slug") or i, ("name", "english_name", "recipe_str", "stats"))
    add_rows("emotion", load_jsonl(lang_path(data_dir, lang, "liquid_emotions/poe2_emotions.jsonl")), lambda r, i: r.get("slug") or i, ("name", "english_name", "effects"))
    add_rows("ascendancy", load_jsonl(lang_path(data_dir, lang, "ascendancies/poe2_ascendancies.jsonl")), lambda r, i: r.get("slug") or i, ("name", "english_name", "tree_name", "base_class"))
    add_rows("passive", load_jsonl(lang_path(data_dir, lang, "passive_tree/poe2_passives.jsonl")), lambda r, i: r.get("id") or i, ("name", "node_type", "ascendancy", "stats"))
    add_rows("spectre", load_jsonl(lang_path(data_dir, lang, "monsters/poe2_spectres.jsonl")), lambda r, i: r.get("slug") or i, ("name", "name_en", "category", "areas", "skills"))
    add_rows("monster_mod", load_jsonl(lang_path(data_dir, lang, "monsters/poe2_monster_mods.jsonl")), lambda r, i: i, ("mod_type", "name", "text"))
    add_rows("monster_stat", load_jsonl(lang_path(data_dir, lang, "monsters/poe2_monster_stats.jsonl")), lambda r, i: r.get("level") or i, ("level",))
    add_rows("boss", load_jsonl(lang_path(data_dir, lang, "bosses/poe2_bosses.jsonl")), lambda r, i: r.get("slug") or i, ("name", "english_name", "category", "drops"))
    add_rows("crafting", load_jsonl(lang_path(data_dir, lang, "crafting/poe2_crafting.jsonl")), lambda r, i: r.get("slug") or i, ("name", "name_en", "category", "summary_effect", "description", "explicit_mods"))
    add_rows("catalyst", load_jsonl(lang_path(data_dir, lang, "crafting/poe2_catalysts.jsonl")), lambda r, i: r.get("slug") or i, ("name", "target_tag", "description"))
    add_rows("constant", load_jsonl(lang_path(data_dir, lang, "constants/poe2_game_constants.jsonl")), lambda r, i: i, ("category", "group", "code", "value"))
    add_rows("keyword", load_jsonl(lang_path(data_dir, lang, "keywords/poe2_keywords.jsonl")), lambda r, i: r.get("slug") or i, ("name", "aliases", "description"))
    add_rows("atlas", load_jsonl(lang_path(data_dir, lang, "atlas/poe2_atlas_tree.jsonl")), lambda r, i: r.get("id") or i, ("name", "node_type", "stats"))
    add_rows("quest", load_jsonl(lang_path(data_dir, lang, "quests/poe2_quest_rewards.jsonl")), lambda r, i: i, ("name", "category", "act", "rewards", "location"))
    add_rows("waystone", load_jsonl(lang_path(data_dir, lang, "waystones/poe2_waystones.jsonl")), lambda r, i: i, ("section", "name", "affix_type", "text"))
    add_rows("vaal_enchant", load_jsonl(lang_path(data_dir, lang, "bases/poe2_vaal_enchants.jsonl")), lambda r, i: i, ("group", "category", "text", "tags"))

    # Unique cards
    uc = load_json(lang_path(data_dir, lang, "uniques/poe2_unique_cards.json"), {})
    if isinstance(uc, dict):
        for slug, card in uc.items():
            records.append(("unique_card", str(slug), jdump(card), str(slug).casefold()))

    # Passive graph localized meta (optional)
    pg_lang = load_json(lang_path(data_dir, lang, "passive_tree/poe2_passive_graph.json"))
    if isinstance(pg_lang, dict):
        meta_subset = {
            k: pg_lang[k]
            for k in ("meta", "class_options", "class_groups", "ascendancy_starts")
            if k in pg_lang
        }
        records.append(("passive_meta", "graph", jdump(meta_subset), ""))

    # Insert records + FTS5 rows
    cur.executemany("INSERT INTO i18n_records VALUES (?,?,?,?)", records)
    cur.executemany(
        "INSERT INTO i18n_fts (entity_type, entity_id, search_text) VALUES (?,?,?)",
        [(et, eid, st) for et, eid, _p, st in records if st],
    )

    # EN -> local templates (aligned by MOD_KEYS)
    local_mods = load_jsonl(lang_path(data_dir, lang, "poe2_mods.jsonl"))
    en_mods = load_jsonl(lang_path(data_dir, "en", "poe2_mods.jsonl"))
    tmpl_pairs: set[tuple[str, str, int]] = set()
    for loc_m, en_m in zip(local_mods, en_mods):
        if not same_modifier(loc_m, en_m):
            continue
        loc_parts = str(loc_m.get("text") or "").split(" / ")
        en_parts = str(en_m.get("text") or "").split(" / ")
        if len(loc_parts) != len(en_parts):
            continue
        for lp, ep in zip(loc_parts, en_parts):
            lt, la = locale_template(lp)
            et, ea = locale_template(ep)
            if et and lt and la == ea:
                tmpl_pairs.add((et, lt, ea))
    cur.executemany(
        "INSERT OR IGNORE INTO en_locale_templates VALUES (?,?,?)",
        sorted(tmpl_pairs),
    )

    # Docs (affix notes, default custom logic, TW tools/fallback)
    docs: dict[str, str] = {}
    affix_notes = data_dir / "md/00_词缀数据说明.md"
    if affix_notes.is_file():
        docs["affix_data_notes"] = affix_notes.read_text(encoding="utf-8")
    cl_file = data_dir / ("custom_logic.en.md" if lang == "en" else "custom_logic.md")
    if cl_file.is_file():
        docs["default_custom_logic"] = cl_file.read_text(encoding="utf-8")
    if lang == "tw":
        for name in ("fallback.json", "tools.json"):
            p = data_dir / "tw" / name
            if p.is_file():
                docs[f"tw_{name[:-5]}"] = p.read_text(encoding="utf-8")
    cur.executemany("INSERT INTO docs VALUES (?,?)", sorted(docs.items()))

    finalize_sqlite(conn)
    return {
        "records": len(records),
        "en_locale_templates": len(tmpl_pairs),
        "docs": len(docs),
    }


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def build_media_manifest(data_dir: Path, assets_dir: Path, out_path: Path) -> dict[str, Any]:
    media_dir = out_path.parent / "media"
    media_dir.mkdir(parents=True, exist_ok=True)

    def copy_asset(src: Path, key: str) -> None:
        dst = media_dir / key
        dst.parent.mkdir(parents=True, exist_ok=True)
        if dst.is_file():
            ss = src.stat()
            ds = dst.stat()
            if ds.st_size == ss.st_size and int(ds.st_mtime) == int(ss.st_mtime):
                return
        shutil.copy2(src, dst)

    mappings = [
        (data_dir / "skills/icons", "skill", {".webp", ".png"}),
        (data_dir / "uniques/images", "unique", {".webp", ".png"}),
        (data_dir / "bases/images", "base", {".webp", ".png"}),
        (data_dir / "crafting/images", "crafting", {".webp", ".png"}),
        (data_dir / "liquid_emotions/images", "emotion", {".webp", ".png"}),
        (data_dir / "ascendancies/images", "ascendancy", {".webp", ".png"}),
        (data_dir / "passive_tree/assets", "passive", {".webp", ".png"}),
    ]
    entries: dict[str, dict[str, Any]] = {}
    total_bytes = 0
    for src_dir, prefix, exts in mappings:
        if not src_dir.is_dir():
            continue
        for fp in sorted(src_dir.iterdir()):
            if not fp.is_file() or fp.suffix.lower() not in exts:
                continue
            key = f"{prefix}/{fp.name}"
            copy_asset(fp, key)
            size = fp.stat().st_size
            total_bytes += size
            entries[key] = {
                "sha256": sha256_file(fp),
                "bytes": size,
                "source": str(fp.relative_to(REPO_ROOT)).replace("\\", "/"),
            }

    # Include Fontin smallcaps webfont + unique card frame chrome + brand avatar from assets/
    extra_assets = [
        (assets_dir / "fontin-smallcaps-webfont.woff", "font/fontin-smallcaps-webfont.woff"),
        (assets_dir / "header-double-unique-left.webp", "ui/header-double-unique-left.webp"),
        (assets_dir / "header-double-unique-middle.webp", "ui/header-double-unique-middle.webp"),
        (assets_dir / "header-double-unique-right.webp", "ui/header-double-unique-right.webp"),
        (assets_dir / "seperator-unique.webp", "ui/seperator-unique.webp"),
        (assets_dir / "p2f-icon-embossed.jpg", "ui/p2f-icon-embossed.jpg"),
    ]
    for fp, key in extra_assets:
        if fp.is_file():
            copy_asset(fp, key)
            size = fp.stat().st_size
            total_bytes += size
            entries[key] = {
                "sha256": sha256_file(fp),
                "bytes": size,
                "source": str(fp.relative_to(REPO_ROOT)).replace("\\", "/"),
            }

    manifest = {
        "schema_version": SCHEMA_VERSION,
        "pack_version": PACK_VERSION,
        "asset_count": len(entries),
        "total_bytes": total_bytes,
        "assets": entries,
    }
    out_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2, sort_keys=True), encoding="utf-8")
    return manifest


def verify_pack(out_dir: Path) -> None:
    core_path = out_dir / "core.sqlite"
    assert core_path.is_file(), f"Missing {core_path}"

    conn = sqlite3.connect(str(core_path))
    cur = conn.cursor()
    integ = cur.execute("PRAGMA integrity_check").fetchone()[0]
    assert integ == "ok", f"core.sqlite integrity_check failed: {integ}"

    required_tables = [
        "passive_nodes",
        "passive_edges",
        "passive_groups",
        "passive_meta",
        "mods_core",
        "mod_templates",
        "bases_core",
        "uniques_core",
        "skills_core",
        "anoints_core",
        "ascendancies_core",
        "timeless_meta",
        "trade_config",
        "spectres_core",
        "bosses_core",
        "crafting_core",
        "constants_core",
        "keywords_core",
        "socketables_core",
        "atlas_tree_core",
        "monster_mods_core",
        "monster_stats_core",
        "catalysts_core",
        "quest_rewards_core",
        "waystones_core",
        "vaal_enchants_core",
        "slug_map",
        "pob_gem_ids",
    ]
    print(f"\n[verify] core.sqlite ({core_path.stat().st_size:,} bytes) — integrity={integ}")
    for tbl in required_tables:
        cnt = cur.execute(f"SELECT COUNT(*) FROM {tbl}").fetchone()[0]
        assert cnt > 0, f"Table {tbl} is empty!"
        print(f"  {tbl:22s}: {cnt:6d}")

    ninja_cnt = cur.execute("SELECT COUNT(*) FROM passive_nodes WHERE ninja_id IS NOT NULL AND ninja_id != ''").fetchone()[0]
    assert ninja_cnt > 5000, f"Unexpected ninja_id count: {ninja_cnt}"
    print(f"  {'passive.ninja_id':22s}: {ninja_cnt:6d}")
    conn.close()

    # Check lang DBs (integrity + FTS5 trigram + 1-2 char CJK INSTR)
    smoke_terms = {
        "zh": ("lightning", "生命"),
        "en": ("lightning", "life"),
        "tw": ("lightning", "生命"),
    }
    for lang in ("zh", "en", "tw"):
        lp = out_dir / f"lang-{lang}.sqlite"
        assert lp.is_file(), f"Missing {lp}"
        lc = sqlite3.connect(str(lp))
        cur = lc.cursor()
        integ = cur.execute("PRAGMA integrity_check").fetchone()[0]
        assert integ == "ok", f"{lp.name} integrity_check failed: {integ}"
        rec_cnt = cur.execute("SELECT COUNT(*) FROM i18n_records").fetchone()[0]
        tmpl_cnt = cur.execute("SELECT COUNT(*) FROM en_locale_templates").fetchone()[0]
        doc_cnt = cur.execute("SELECT COUNT(*) FROM docs").fetchone()[0]
        assert rec_cnt > 10000, f"{lp.name} i18n_records too small: {rec_cnt}"
        assert doc_cnt >= 2, f"{lp.name} docs missing: {doc_cnt}"

        fts_q, instr_q = smoke_terms[lang]
        fts_hits = cur.execute("SELECT COUNT(*) FROM i18n_fts WHERE i18n_fts MATCH ?", (fts_q,)).fetchone()[0]
        instr_hits = cur.execute("SELECT COUNT(*) FROM i18n_records WHERE INSTR(search_text_lower, ?) > 0", (instr_q,)).fetchone()[0]
        assert fts_hits > 0, f"{lp.name} FTS5 trigram smoke test failed for {fts_q!r}"
        assert instr_hits > 0, f"{lp.name} INSTR smoke test failed for {instr_q!r}"
        print(
            f"[verify] {lp.name:15s} ({lp.stat().st_size:,} bytes) — "
            f"records={rec_cnt}, tmpl={tmpl_cnt}, docs={doc_cnt}, fts({fts_q})={fts_hits}, instr({instr_q})={instr_hits}"
        )
        lc.close()

    mm_path = out_dir / "media-manifest.json"
    assert mm_path.is_file(), f"Missing {mm_path}"
    mm = json.loads(mm_path.read_text(encoding="utf-8"))
    assert mm["asset_count"] > 2000, f"Too few assets in manifest: {mm['asset_count']}"
    media_dir = out_dir / "media"
    assert media_dir.is_dir(), f"Missing materialized media directory: {media_dir}"
    missing_media: list[str] = []
    empty_media: list[str] = []
    for key in mm["assets"]:
        fp = media_dir / key
        if not fp.is_file():
            missing_media.append(key)
        elif fp.stat().st_size == 0:
            empty_media.append(key)
    assert not missing_media, f"Missing {len(missing_media)} media files (e.g. {missing_media[:5]})"
    assert not empty_media, f"Found {len(empty_media)} empty media files (e.g. {empty_media[:5]})"
    print(f"[verify] media-manifest.json ({mm_path.stat().st_size:,} bytes) — assets={mm['asset_count']}, total_bytes={mm['total_bytes']:,}, media_dir=ok")


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    if hasattr(sys.stderr, "reconfigure"):
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    parser = argparse.ArgumentParser(description="Compile PoE2 Foundry output/ into v2 SQLite DataPacks.")
    parser.add_argument("--data-dir", type=Path, default=REPO_ROOT / "output")
    parser.add_argument("--assets-dir", type=Path, default=REPO_ROOT / "assets")
    parser.add_argument("--output", type=Path, default=REPO_ROOT / "dist" / "packs" / PACK_VERSION)
    parser.add_argument("--upstream", type=Path, default=None, help="Optional upstream Python checkout for trade config")
    parser.add_argument("--verify", action="store_true", help="Verify generated pack integrity and smoke tests")
    args = parser.parse_args()

    out_dir: Path = args.output
    out_dir.mkdir(parents=True, exist_ok=True)

    trade_config = extract_trade_config(args.upstream)
    print(f"[compile] trade_config servers: {list(trade_config['servers'].keys())}")

    core_counts = compile_core_sqlite(args.data_dir, args.assets_dir, out_dir / "core.sqlite", trade_config)
    print(f"[compile] core.sqlite done: {len(core_counts)} metrics, mods={core_counts['mods_core']}, templates={core_counts['mod_templates']}, ninja_ids={core_counts['passive_ninja_ids']}")

    for lang in ("zh", "en", "tw"):
        lc = compile_lang_sqlite(args.data_dir, lang, out_dir / f"lang-{lang}.sqlite")
        print(f"[compile] lang-{lang}.sqlite done: {lc}")

    mm = build_media_manifest(args.data_dir, args.assets_dir, out_dir / "media-manifest.json")
    print(f"[compile] media-manifest.json done: {mm['asset_count']} assets, {mm['total_bytes']:,} bytes")

    if args.verify:
        verify_pack(out_dir)

    return 0


if __name__ == "__main__":
    sys.exit(main())
