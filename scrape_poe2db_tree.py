#!/usr/bin/env python3
"""
抓取 poe2db.tw/cn/passive-skill-tree/ 的完整天赋树数据、图结构与图集。

数据版本不再写死：默认从 poe2db 的页面脚本里探测当前 `poe2version`（如 0.5），
新赛季（1.0）上线后直接重跑即可；网络探测失败时才回退到 DEFAULT_VERSION，
也可以用 `--version 1.0` 手动指定、`--force` 强制重抓。

输出到 output/passive_tree/：
  - raw_tree_cn.json        : 编年史完整原始 JSON（同目录 raw_tree_cn.meta.json 记录版本与来源）
  - poe2_passive_graph.json : 标准无向图结构（nodes + edges + class_starts + 坐标 + 轨道/分组/点数/职业）
  - poe2_passives.jsonl     : 清洗后的全部有效天赋节点（每行一条，供搜索与 AI 调用）
  - poe2_passive_atlas.json : 节点图标/边框图集索引（Art 路径 → 图集裁切矩形）
  - assets/skills.webp      : 天赋图标图集（本地离线，前端按矩形裁切）
  - assets/frame.webp       : 节点边框图集（普通/核心/基石/珠宝/升华）
"""
from __future__ import annotations

import argparse
import html
import json
import math
import re
import time
import urllib.parse
import urllib.request
from collections import Counter, OrderedDict, defaultdict
from pathlib import Path

PAGE_URL = "https://poe2db.tw/cn/passive-skill-tree/"
DATA_URL_TEMPLATE = "https://poe2db.tw/data/passive-skill-tree/{version}/data_{locale}.json"
ASSET_TEMPLATE = "https://poe2db.tw/data/passive-skill-tree/{version}/assets"
GGG_REPO_URL = "https://github.com/grindinggear/poe2-skilltree-export"
GGG_RAW_TEMPLATE = "https://raw.githubusercontent.com/grindinggear/poe2-skilltree-export/{ref}/{path}"
DEFAULT_VERSION = "1.0"  # 探测不到时的兜底
DEFAULT_GGG_REF = "1.0.0"
DEFAULT_ORBIT_RADII = [0, 82, 162, 335, 493, 662, 846, 248, 1086, 1326]
DEFAULT_SKILLS_PER_ORBIT = [1, 12, 24, 24, 72, 72, 72, 24, 72, 144]
DEFAULT_CENTRE_INNER_RADIUS = 130
ROOT = Path(__file__).resolve().parent
OUT_DIR = ROOT / "output" / "passive_tree"
RAW_JSON = OUT_DIR / "raw_tree_cn.json"
RAW_CN_10 = OUT_DIR / "raw_tree_cn_1.0.json"  # 1.0 官方简中原始树（poe2db data_cn.json）
NINJA_IDS_JSON = OUT_DIR / "ninja_passive_ids.json"  # 轻量级 Ninja 内部 ID -> 节点编号映射（免打包 5.3MB raw_tree）
TM_JSON = OUT_DIR / "tm_1.0_en_cn.json"      # 1.0 英文 ↔ 1.0 繁中（转简）对照翻译记忆
TM_FIXUPS = OUT_DIR / "tm_1.0_fixups.json"    # 正体树个别漏译/错译的人工订正（按节点 ID）
ASC_PAGE = ROOT / "cache" / "Ascendancy_class.html"  # /cn/Ascendancy_class 页面：升华简中官方名（以网站为准）
RAW_META = OUT_DIR / "raw_tree_cn.meta.json"
RAW_GGG_JSON = OUT_DIR / "raw_tree_ggg.json"
RAW_GGG_META = OUT_DIR / "raw_tree_ggg.meta.json"
GGG_SKILLS_JSON = OUT_DIR / "raw_ggg_skills.json"
GGG_FRAME_JSON = OUT_DIR / "raw_ggg_frame.json"
GGG_DICT_JSON = OUT_DIR / "ggg_en_to_cn_dict.json"
GRAPH_JSON = OUT_DIR / "poe2_passive_graph.json"
NODES_JSONL = OUT_DIR / "poe2_passives.jsonl"
ATLAS_JSON = OUT_DIR / "poe2_passive_atlas.json"
ASSET_DIR = OUT_DIR / "assets"

# 图集文件名 → 本地占位；两张 webp 就能覆盖全部节点图标与边框（约 520KB）
ASSETS = {"icons": "skills.webp", "frames": "frame.webp"}

UA = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/120.0 Safari/537.36"
)

# PoE 官方 12/24/40/72 轨道角度表
ORBIT_ANGLES_16 = [0, 30, 45, 60, 90, 120, 135, 150, 180, 210, 225, 240, 270, 300, 315, 330]
ORBIT_ANGLES_40 = [
    0, 10, 20, 30, 40, 45, 50, 60, 70, 80, 90, 100, 110, 120, 130, 135, 140, 150, 160, 170,
    180, 190, 200, 210, 220, 225, 230, 240, 250, 260, 270, 280, 290, 300, 310, 315, 320, 330, 340, 350,
]


def calc_node_xy(node: dict, groups: dict, orbit_radii: list, skills_per_orbit: list) -> tuple[float, float]:
    gid = str(node.get("group", ""))
    g = groups.get(gid)
    if not g:
        return 0.0, 0.0
    gx, gy = float(g.get("x", 0.0)), float(g.get("y", 0.0))
    orbit = int(node.get("orbit", 0) or 0)
    oidx = int(node.get("orbitIndex", 0) or 0)
    r = orbit_radii[orbit] if 0 <= orbit < len(orbit_radii) else 0
    count = skills_per_orbit[orbit] if 0 <= orbit < len(skills_per_orbit) else 1
    if r == 0 or count <= 1:
        return round(gx, 2), round(gy, 2)
    if count == 16:
        deg = ORBIT_ANGLES_16[oidx % 16]
        rad = math.radians(deg)
    elif count == 40:
        deg = ORBIT_ANGLES_40[oidx % 40]
        rad = math.radians(deg)
    else:
        rad = 2.0 * math.pi * (oidx / count)
    return round(gx + r * math.sin(rad), 2), round(gy - r * math.cos(rad), 2)


def clean_stat(s: str) -> str:
    # 去掉 <underline>{...} 等富文本包裹
    s = re.sub(r"<underline>\{([^}]*)\}", r"\1", s)
    # 去掉 [Key|显示词] 里的键前缀，只保留显示词
    s = re.sub(r"\[[^|\]]+\|([^\]]+)\]", r"\1", s)
    s = re.sub(r"[ \t]+", " ", s).strip()
    # 编年史里混着一批内部占位词条（如 "base physical damage reduction rating no display [200]" / "stone skin grants damage taken +% final [-40]" / "carried_spectral_bell"），
    # 纯英文 + 方括号数值或纯 snake_case = 游戏内不展示的隐藏属性，留着只会污染悬浮卡片与汇总
    if re.search(r"\[-?\d+\]", s) and not re.search(r"[\u4e00-\u9fff]", s):
        return ""
    if re.fullmatch(r"[a-z][a-z0-9_]+", s):
        return ""
    # 去掉 GGG 原文里的单词高亮方括号（如 [Fire] / [Attack] / [Unlucky]）
    s = re.sub(r"\[([A-Za-z][A-Za-z0-9 _'-]*)\]", r"\1", s)
    return s


def classify_node(n: dict) -> str:
    if n.get("classStartIndex") is not None:
        return "职业起点"
    if n.get("isAscendancyStart"):
        return "升华起点"
    if n.get("ascendancyName") or n.get("ascendancyId"):
        return "升华天赋"
    if n.get("isKeystone"):
        return "基石天赋"
    if n.get("isNotable"):
        return "核心天赋"
    if n.get("isJewelSocket"):
        return "珠宝插槽"
    if n.get("isMastery"):
        return "专精"
    return "小天赋"


def icon_art_path(raw_icon: str) -> str:
    """把 CDN 图标 URL 收敛成图集里的 Art 路径（前端据此查图集矩形）。"""
    raw_icon = (raw_icon or "").strip()
    if not raw_icon:
        return ""
    marker = "/image/"
    return raw_icon.split(marker, 1)[1] if marker in raw_icon else raw_icon


def sprite_coords(raw: dict, key: str) -> dict:
    entry = (raw.get("sprites") or {}).get(key) or {}
    info = entry.get("0.5") or next(iter(entry.values()), {}) or {}
    return info.get("coords") or {}


def fetch_text(url: str, timeout: int = 60) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read().decode("utf-8", "replace")


def parse_version_from_js(js: str) -> str:
    """从 poe2db 的 passive-skill-tree 脚本里抠出当前数据版本（如 0.5 / 1.0）。"""
    m = re.search(r'poe2version\s*:\s*"([0-9][0-9.]*)"', js or "")
    return m.group(1) if m else ""


def detect_tree_version() -> str:
    """页面脚本里带着 poe2version，新赛季上线后这里会自动跟着变，不必手改常量。"""
    try:
        html = fetch_text(PAGE_URL)
        m = re.search(r'src="([^"]*passive-skill-tree-canvas[^"]*?\.js)"', html)
        if not m:
            print("[版本] 页面里没找到天赋树脚本，回退到", DEFAULT_VERSION)
            return DEFAULT_VERSION
        src = m.group(1)
        url = src if src.startswith("http") else "https://poe2db.tw" + ("" if src.startswith("/") else "/") + src
        version = parse_version_from_js(fetch_text(url))
        if version:
            print(f"[版本] poe2db 当前天赋树数据版本：{version}")
            return version
    except Exception as e:  # 断网/改版都不该让整条流水线挂掉
        print(f"[版本] 自动探测失败（{e}），回退到 {DEFAULT_VERSION}")
    return DEFAULT_VERSION


def tree_data_url(version: str, locale: str = "cn") -> str:
    return DATA_URL_TEMPLATE.format(version=version, locale=locale)


def tree_source_url(version: str) -> str:
    # 1.0 的简中源仍包含占位升华且更新较慢，使用与翻译记忆对应的英文原文。
    return tree_data_url(version, "us" if version == "1.0" else "cn")


def english_tree_path(graph: dict) -> Path:
    source = graph.get("meta", {}).get("source", "")
    return RAW_JSON if source.endswith("/data_us.json") else RAW_GGG_JSON


def asset_base_url(version: str) -> str:
    return ASSET_TEMPLATE.format(version=version)


def ggg_raw_url(ref: str, path: str) -> str:
    return GGG_RAW_TEMPLATE.format(ref=ref, path=path.lstrip("/"))


def ensure_assets(version: str, force: bool = False) -> dict:
    """把图标/边框图集落到本地，保证离线可用（缺文件或文件明显不全时才下载）。"""
    ASSET_DIR.mkdir(parents=True, exist_ok=True)
    base = asset_base_url(version)
    sizes = {}
    for key, fname in ASSETS.items():
        path = ASSET_DIR / fname
        if force or not path.exists() or path.stat().st_size < 10240:
            url = f"{base}/{fname}"
            print(f"下载天赋树图集: {url}")
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=60) as r:
                path.write_bytes(r.read())
        sizes[key] = path.stat().st_size
    return sizes


def ensure_ggg_assets(ref: str, force: bool = False) -> tuple[dict, dict, dict]:
    """从 grindinggear/poe2-skilltree-export 下载 skills/frame 图集图片与 JSON 坐标表。"""
    ASSET_DIR.mkdir(parents=True, exist_ok=True)
    sizes = {}
    for key, fname in ASSETS.items():
        path = ASSET_DIR / fname
        if force or not path.exists() or path.stat().st_size < 10240:
            url = ggg_raw_url(ref, f"assets/{fname}")
            print(f"下载 GGG 天赋树图集: {url}")
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=90) as r:
                path.write_bytes(r.read())
        sizes[key] = path.stat().st_size

    meta_files = [("assets/skills.json", GGG_SKILLS_JSON), ("assets/frame.json", GGG_FRAME_JSON)]
    loaded = []
    for rel, dest in meta_files:
        if force or not dest.exists() or dest.stat().st_size < 1024:
            url = ggg_raw_url(ref, rel)
            print(f"下载 GGG 图集索引: {url}")
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=90) as r:
                dest.write_bytes(r.read())
        loaded.append(json.loads(dest.read_text(encoding="utf-8")))
    return sizes, loaded[0], loaded[1]


def build_atlas_from_ggg(skills_json: dict, frame_json: dict, version: str) -> dict:
    """将 GGG 导出的 skills.json + frame.json 转为前端统一的 poe2_passive_atlas.json 格式。"""
    def rect(entry):
        c = (entry or {}).get("frame") or entry
        return [int(c["x"]), int(c["y"]), int(c["w"]), int(c["h"])] if c else None

    normal: dict[str, list[int]] = {}
    notable: dict[str, list[int]] = {}
    keystone: dict[str, list[int]] = {}
    for key, entry in (skills_json.get("frames") or {}).items():
        if ":" not in key:
            continue
        prefix, art = key.split(":", 1)
        r = rect(entry)
        if not r:
            continue
        if prefix == "normalActive":
            normal[art] = r
        elif prefix == "notableActive":
            notable[art] = r
        elif prefix == "keystoneActive":
            keystone[art] = r

    frames: dict[str, list[int]] = {}
    for key, entry in (frame_json.get("frames") or {}).items():
        name = key.split(":", 1)[1] if ":" in key else key
        r = rect(entry)
        if r:
            frames[name] = r

    arts = sorted(set(normal) | set(notable) | set(keystone))
    icons = []
    for art in arts:
        item = {"p": art}
        if art in normal:
            item["n"] = normal[art]
        if art in notable:
            item["t"] = notable[art]
        if art in keystone:
            item["k"] = keystone[art]
        icons.append(item)

    return {
        "version": version,
        "source": GGG_REPO_URL,
        "images": {
            "icons": f"/passive-assets/{ASSETS['icons']}",
            "frames": f"/passive-assets/{ASSETS['frames']}",
        },
        "icons": icons,
        "index": {art: i for i, art in enumerate(arts)},
        "frames": frames,
    }


def load_asc_page_names() -> dict[str, str]:
    """/cn/Ascendancy_class 的升华英文名 → 简中官方名（页面缺失中文时跳过）。"""
    if not ASC_PAGE.exists():
        return {}
    try:
        raw = ASC_PAGE.read_text(encoding="utf-8", errors="ignore")
    except Exception:
        return {}
    out: dict[str, str] = {}
    for slug, name in re.findall(r'<a[^>]*href="/cn/([A-Za-z0-9_%\-\.]+)"[^>]*>([^<]+)</a>', raw):
        text = html.unescape(name).strip()
        if not text or not re.search(r"[\u4e00-\u9fff]", text):
            continue
        en = urllib.parse.unquote(slug).replace("_", " ").strip()
        if en:
            out.setdefault(en, text)
            out.setdefault(en.lower(), text)
    return out


def _format_bilingual(en_name: str, cn_name: str) -> str:
    en = (en_name or "").strip()
    cn = (cn_name or "").strip()
    if not en:
        return cn
    if not cn or cn == en or f"({cn})" in en:
        return en
    return f"{en}({cn})"


_STAT_NUM_RE = re.compile(r"[+-]?\d+(?:\.\d+)?")


def _stat_to_template(text: str) -> tuple[str, list[str]]:
    nums = _STAT_NUM_RE.findall(text)
    tpl = _STAT_NUM_RE.sub("{}", text)
    return tpl, nums


def translate_stat_line(stat_en: str, stat_tpl_map: dict[str, str]) -> tuple[str, bool]:
    """将英文天赋词条按数值模板翻译为中文，保留精确数值；未命中时返回原文。"""
    if not stat_en or not stat_tpl_map:
        return stat_en, False
    if stat_en in stat_tpl_map:  # 原文精确命中（同版本对照表）
        return stat_tpl_map[stat_en], True
    tpl, nums = _stat_to_template(stat_en)
    cn_tpl = stat_tpl_map.get(tpl)
    if not cn_tpl or cn_tpl.count("{}") != len(nums):
        return stat_en, False
    out = cn_tpl
    for num in nums:
        idx = out.find("{}")
        if idx < 0:
            break
        val = num[1:] if (num.startswith("+") and idx > 0 and out[idx - 1] == "+") else num
        out = out[:idx] + val + out[idx + 2:]
    return out, True


def load_ggg_translation_maps(
    raw_ggg: dict,
) -> tuple[dict[str, str], dict[str, str], dict[str, str], dict[str, str], dict[str, str]]:
    """
    构建 GGG 英文天赋树的中文补充映射：
      - id_to_cn: 同节点 ID 继承自本地 0.5 中文天赋树的官方译名
      - en_to_cn: 重叠节点推导 + ggg_en_to_cn_dict.json 补充翻译
      - class_en_to_cn / asc_en_to_cn: 职业与升华中文名
      - stat_tpl_map: 英文词条数值模板 → 中文词条模板（0.5 重叠推导 + 词典补全）
    """
    id_to_cn: dict[str, str] = {}
    en_to_cn: dict[str, str] = {}
    class_en_to_cn: dict[str, str] = {}
    asc_en_to_cn: dict[str, str] = {}
    stat_tpl_votes: dict[str, Counter] = defaultdict(Counter)

    # 优先使用 1.0 官方简中树（poe2db data_cn.json）按节点 ID 精确对照，彻底对齐国服官译
    if RAW_CN_10.exists():
        try:
            cn_raw = json.loads(RAW_CN_10.read_text(encoding="utf-8"))
            cn_nodes = cn_raw.get("nodes") or {}
            ggg_nodes = raw_ggg.get("nodes") or {}
            stat_map: dict[str, str] = {}
            stats_by_id: dict[str, list[str]] = {}
            for uc, cc in zip(raw_ggg.get("classes") or [], cn_raw.get("classes") or []):
                u_cname = (uc.get("name") or "").strip()
                c_cname = (cc.get("name") or "").strip()
                if u_cname and c_cname and re.search(r"[\u4e00-\u9fff]", c_cname):
                    class_en_to_cn[u_cname] = c_cname
                cn_asc_by_id = {
                    (a.get("id") or ""): (a.get("name") or "").strip()
                    for a in (cc.get("ascendancies") or [])
                    if a.get("id") and a.get("name")
                }
                for ua in (uc.get("ascendancies") or []):
                    u_aname = (ua.get("name") or "").strip()
                    u_aid = (ua.get("id") or "").strip()
                    c_aname = cn_asc_by_id.get(u_aid, "")
                    if u_aname and c_aname and re.search(r"[\u4e00-\u9fff]", c_aname):
                        asc_en_to_cn[u_aname] = c_aname
            for nid, gn in ggg_nodes.items():
                sid = str(nid)
                if sid == "root" or sid not in cn_nodes:
                    continue
                cn_node = cn_nodes[sid]
                en_name = clean_stat(gn.get("name") or "")
                cn_name = clean_stat(cn_node.get("name") or "")
                g_stats = [cs for cs in (clean_stat(x) for x in (gn.get("stats") or []) if x) if cs]
                c_stats = [
                    cs for cs in (clean_stat(x) for x in (cn_node.get("stats") or []) if x)
                    if cs and "DNT" not in cs
                ]
                # 仅翻译英文源中真实存在的命名/专精与词条，避免拉入未实装升华的内部 DNT 占位节点
                if (en_name or gn.get("isMastery")) and cn_name and re.search(r"[\u4e00-\u9fff]", cn_name) and "DNT" not in cn_name:
                    id_to_cn[sid] = cn_name
                    if en_name:
                        en_to_cn.setdefault(en_name, cn_name)
                if g_stats and c_stats:
                    stats_by_id[sid] = c_stats
                    if len(g_stats) == len(c_stats):
                        for gs, cs_ in zip(g_stats, c_stats):
                            if re.search(r"[\u4e00-\u9fff]", cs_):
                                stat_map.setdefault(gs, cs_)
                                gtpl, gnums = _stat_to_template(gs)
                                ctpl, cnums = _stat_to_template(cs_)
                                if [x.lstrip("+") for x in gnums] == [x.lstrip("+") for x in cnums]:
                                    stat_tpl_votes[gtpl][ctpl] += 1
            for k, v in stat_tpl_votes.items():
                stat_map.setdefault(k, v.most_common(1)[0][0])
            if GGG_DICT_JSON.exists():
                try:
                    d = json.loads(GGG_DICT_JSON.read_text(encoding="utf-8"))
                    for k, v in (d.get("classes") or {}).items():
                        class_en_to_cn.setdefault(k, v)
                    for k, v in (d.get("ascendancies") or {}).items():
                        asc_en_to_cn.setdefault(k, v)
                    for k, v in (d.get("nodes") or {}).items():
                        en_to_cn.setdefault(k, v)
                    for k, v in (d.get("stat_templates") or {}).items():
                        stat_map.setdefault(k, v)
                except Exception as e:
                    print(f"[警告] 读取补充词典失败（{e}）")
            print(f"[翻译] 已载入 1.0 官方简中树（data_cn.json）：名称 {len(id_to_cn)} 个、按节点词条 {len(stats_by_id)} 组")
            return id_to_cn, en_to_cn, class_en_to_cn, asc_en_to_cn, stat_map, stats_by_id
        except Exception as e:
            print(f"[警告] 读取 1.0 官方简中树失败（{e}），回退到对照翻译记忆")

    # 其次使用 1.0 同版本对照翻译记忆（英文 ↔ 官方繁中），避免跨版本节点 ID 复用造成的错译
    if TM_JSON.exists():
        try:
            tm = json.loads(TM_JSON.read_text(encoding="utf-8"))
            id_to_cn.update(tm.get("names_by_id") or {})
            en_to_cn.update(tm.get("names") or {})
            class_en_to_cn.update(tm.get("classes") or {})
            asc_en_to_cn.update(tm.get("ascendancies") or {})
            stat_map = dict(tm.get("stats") or {})
            stat_map.update(tm.get("stat_templates") or {})
            stats_by_id = dict(tm.get("stats_by_id") or {})
            if TM_FIXUPS.exists():
                try:
                    stats_by_id.update(json.loads(TM_FIXUPS.read_text(encoding="utf-8")))
                except Exception as e:
                    print(f"[警告] 读取词条订正表失败（{e}）")
            if GGG_DICT_JSON.exists():
                try:
                    d = json.loads(GGG_DICT_JSON.read_text(encoding="utf-8"))
                    for k, v in (d.get("classes") or {}).items():
                        class_en_to_cn.setdefault(k, v)
                    for k, v in (d.get("ascendancies") or {}).items():
                        asc_en_to_cn.setdefault(k, v)
                    for k, v in (d.get("nodes") or {}).items():
                        en_to_cn.setdefault(k, v)
                    for k, v in (d.get("stat_templates") or {}).items():
                        stat_map.setdefault(k, v)
                except Exception as e:
                    print(f"[警告] 读取补充词典失败（{e}）")
            print(f"[翻译] 已载入 1.0 对照翻译记忆：名称 {len(id_to_cn)} 个、词条 {len(stat_map)} 条、按节点词条 {len(stats_by_id)} 组")
            return id_to_cn, en_to_cn, class_en_to_cn, asc_en_to_cn, stat_map, stats_by_id
        except Exception as e:
            print(f"[警告] 读取 1.0 翻译记忆失败（{e}），回退到 0.5 对照流程")

    if RAW_JSON.exists():
        try:
            old = json.loads(RAW_JSON.read_text(encoding="utf-8"))
            old_nodes = old.get("nodes") or {}
            ggg_nodes = raw_ggg.get("nodes") or {}
            for nid, gn in ggg_nodes.items():
                if nid == "root" or nid not in old_nodes:
                    continue
                on = old_nodes[nid]
                en = clean_stat(gn.get("name") or "")
                cn = clean_stat(on.get("name") or "")
                if cn and re.search(r"[\u4e00-\u9fff]", cn):
                    id_to_cn[str(nid)] = cn
                    if en:
                        en_to_cn.setdefault(en, cn)
                g_stats = [cs for cs in (clean_stat(x) for x in (gn.get("stats") or []) if x) if cs]
                o_stats = [cs for cs in (clean_stat(x) for x in (on.get("stats") or []) if x) if cs]
                if len(g_stats) == len(o_stats) and g_stats:
                    for gs, os_ in zip(g_stats, o_stats):
                        if not re.search(r"[\u4e00-\u9fff]", os_):
                            continue
                        gtpl, gnums = _stat_to_template(gs)
                        otpl, onums = _stat_to_template(os_)
                        if [x.lstrip("+") for x in gnums] == [x.lstrip("+") for x in onums]:
                            stat_tpl_votes[gtpl][otpl] += 1
        except Exception as e:
            print(f"[警告] 读取 0.5 中文参考库失败（{e}），将仅使用词典翻译")

    stat_tpl_map: dict[str, str] = {
        k: v.most_common(1)[0][0] for k, v in stat_tpl_votes.items()
    }

    if GGG_DICT_JSON.exists():
        try:
            d = json.loads(GGG_DICT_JSON.read_text(encoding="utf-8"))
            class_en_to_cn.update(d.get("classes") or {})
            asc_en_to_cn.update(d.get("ascendancies") or {})
            for en, cn in (d.get("nodes") or {}).items():
                en_to_cn.setdefault(en, cn)
            for en_tpl, cn_tpl in (d.get("stat_templates") or {}).items():
                stat_tpl_map.setdefault(en_tpl, cn_tpl)
        except Exception as e:
            print(f"[警告] 读取补充词典失败（{e}）")

    return id_to_cn, en_to_cn, class_en_to_cn, asc_en_to_cn, stat_tpl_map, {}


def load_raw_ggg(ref: str, force: bool) -> dict:
    """从 grindinggear/poe2-skilltree-export 下载并缓存 data.json。"""
    cached_ref = ""
    if RAW_GGG_META.exists():
        try:
            cached_ref = (json.loads(RAW_GGG_META.read_text(encoding="utf-8")) or {}).get("ref", "")
        except ValueError:
            cached_ref = ""
    url = ggg_raw_url(ref, "data.json")
    need_download = (
        force
        or not RAW_GGG_JSON.exists()
        or RAW_GGG_JSON.stat().st_size < 100000
        or cached_ref != ref
    )
    if need_download:
        print(f"下载 GGG 天赋树 JSON: {url}")
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=120) as r:
                RAW_GGG_JSON.write_bytes(r.read())
            RAW_GGG_META.write_text(
                json.dumps({"ref": ref, "url": url, "fetched_at": time.strftime("%Y-%m-%d %H:%M")},
                           ensure_ascii=False, indent=2),
                encoding="utf-8",
            )
        except Exception as e:
            if not RAW_GGG_JSON.exists():
                raise
            print(f"[警告] 下载失败（{e}），继续使用本地旧缓存；如需强刷请检查网络后加 --force")
    return json.loads(RAW_GGG_JSON.read_text(encoding="utf-8"))


def build_atlas(raw: dict, version: str = DEFAULT_VERSION) -> dict:
    """图标 + 边框图集索引：Art 路径 → 裁切矩形，图标按普通/核心/基石三套皮肤分别取。"""
    def rect(c):
        return [int(c["x"]), int(c["y"]), int(c["w"]), int(c["h"])] if c else None

    normal = sprite_coords(raw, "normalActive")
    notable = sprite_coords(raw, "notableActive")
    keystone = sprite_coords(raw, "keystoneActive")
    frames = sprite_coords(raw, "frame")

    arts = sorted(set(normal) | set(notable) | set(keystone))
    icons = []
    for art in arts:
        item = {"p": art}
        if art in normal:
            item["n"] = rect(normal[art])
        if art in notable:
            item["t"] = rect(notable[art])
        if art in keystone:
            item["k"] = rect(keystone[art])
        icons.append(item)

    return {
        "version": version,
        "source": PAGE_URL,
        "images": {
            "icons": f"/passive-assets/{ASSETS['icons']}",
            "frames": f"/passive-assets/{ASSETS['frames']}",
        },
        "icons": icons,
        "index": {art: i for i, art in enumerate(arts)},
        "frames": {name: rect(r) for name, r in frames.items()},
    }


def _load_t2s_converter():
    """加载本地繁转简词典（t2s_phrases.json + t2s_chars.json），用于把 poe2db 繁体 skillOverrides 转为简中。"""
    phrases_path = OUT_DIR / "t2s_phrases.json"
    chars_path = OUT_DIR / "t2s_chars.json"
    phrases: list[tuple[str, str]] = []
    char_map: dict[str, str] = {}
    if phrases_path.exists():
        try:
            raw_p = json.loads(phrases_path.read_text(encoding="utf-8"))
            if isinstance(raw_p, dict):
                phrases = sorted(raw_p.items(), key=lambda kv: -len(kv[0]))
        except Exception:
            pass
    if chars_path.exists():
        try:
            raw_c = json.loads(chars_path.read_text(encoding="utf-8"))
            if isinstance(raw_c, dict):
                char_map = {str(k): str(v) for k, v in raw_c.items() if len(str(k)) == 1 and len(str(v)) == 1}
        except Exception:
            pass
    trans = str.maketrans(char_map) if char_map else None

    def convert(text: str) -> str:
        s = text or ""
        for k, v in phrases:
            if k in s:
                s = s.replace(k, v)
        if trans:
            s = s.translate(trans)
        return s

    return convert


def build_class_options(
    raw: dict,
    icon_index: dict[str, int],
    class_en_to_cn: dict[str, str] | None = None,
    asc_en_to_cn: dict[str, str] | None = None,
    translate: bool = False,
    en_to_cn: dict[str, str] | None = None,
    stat_tpl_map: dict[str, str] | None = None,
) -> list[dict]:
    """构建全部 12 个独立职业选项（含各自升华列表与专属出门节点覆盖 overrides），解决共享出生点职业（如暗影 vs 武僧）出门天赋差异。"""
    nodes = raw.get("nodes") or {}
    skill_overrides = raw.get("skillOverrides") or {}
    cn_overrides: dict = {}
    if translate and RAW_CN_10.exists():
        try:
            cn_overrides = (json.loads(RAW_CN_10.read_text(encoding="utf-8")) or {}).get("skillOverrides") or {}
        except Exception:
            cn_overrides = {}
    tw_overrides: dict = {}
    tw_path = OUT_DIR / "raw_tree_tw_1.0.json"
    if translate and tw_path.exists():
        try:
            tw_overrides = (json.loads(tw_path.read_text(encoding="utf-8")) or {}).get("skillOverrides") or {}
        except Exception:
            tw_overrides = {}
    t2s = _load_t2s_converter() if translate else (lambda s: s)

    start_by_idx: dict[int, str] = {}
    asc_start_by_name: dict[str, str] = {}
    for nid, n in nodes.items():
        csi = n.get("classStartIndex")
        if csi is not None:
            idxs = csi if isinstance(csi, list) else [csi]
            for idx in idxs:
                start_by_idx.setdefault(int(idx), str(nid))
        asc_key = n.get("ascendancyName") or n.get("ascendancyId") or ""
        if n.get("isAscendancyStart") and asc_key:
            asc_start_by_name[asc_key] = str(nid)

    class_map = class_en_to_cn or {}
    asc_map = asc_en_to_cn or {}
    en_map = en_to_cn or {}
    tpl_map = stat_tpl_map or {}

    options: list[dict] = []
    for idx, c in enumerate(raw.get("classes") or []):
        start = start_by_idx.get(idx, "")
        if not start:
            continue
        raw_cname = c.get("name") or ""
        disp_cname = _format_bilingual(raw_cname, class_map.get(raw_cname, "")) if translate and class_map else raw_cname
        ascs: list[dict] = []
        seen_a: set[str] = set()
        for a in c.get("ascendancies") or []:
            raw_aname = a.get("name") or ""
            if not raw_aname:
                continue
            aname = _format_bilingual(raw_aname, asc_map.get(raw_aname, "")) if translate and asc_map else raw_aname
            if not aname or aname in seen_a:
                continue
            seen_a.add(aname)
            ascs.append({
                "id": a.get("id") or "",
                "name": aname,
                "start": asc_start_by_name.get(a.get("id") or "", ""),
            })

        op_raw = c.get("overridePairs") or {}
        overrides_out: dict[str, dict] = {}
        if isinstance(op_raw, dict):
            for nid_str, ov_id in op_raw.items():
                ov_key = str(ov_id)
                ov_en = skill_overrides.get(ov_key)
                if not isinstance(ov_en, dict):
                    continue
                raw_n = clean_stat(ov_en.get("name") or "")
                raw_s = [cs for cs in (clean_stat(st) for st in (ov_en.get("stats") or []) if st) if cs]
                if translate:
                    ov_cn = cn_overrides.get(ov_key) if isinstance(cn_overrides, dict) else None
                    ov_tw = tw_overrides.get(ov_key) if isinstance(tw_overrides, dict) else None
                    if isinstance(ov_cn, dict) and ov_cn.get("name"):
                        cn_n = clean_stat(ov_cn.get("name") or "")
                        name_final = _format_bilingual(raw_n, cn_n) if raw_n else cn_n
                    elif isinstance(ov_tw, dict) and ov_tw.get("name"):
                        cn_n = t2s(clean_stat(ov_tw.get("name") or ""))
                        name_final = _format_bilingual(raw_n, cn_n) if raw_n else cn_n
                    else:
                        cn_n = en_map.get(raw_n, "")
                        name_final = _format_bilingual(raw_n, cn_n) if raw_n else cn_n
                    if isinstance(ov_cn, dict) and ov_cn.get("stats"):
                        stats_final = [cs for cs in (clean_stat(st) for st in ov_cn.get("stats") or [] if st) if cs]
                    elif isinstance(ov_tw, dict) and ov_tw.get("stats"):
                        stats_final = [t2s(clean_stat(st)) for st in ov_tw.get("stats") or [] if st]
                    else:
                        stats_final = [translate_stat_line(st, tpl_map)[0] for st in raw_s]
                else:
                    name_final = raw_n
                    stats_final = raw_s

                art = icon_art_path(ov_en.get("icon") or "")
                i_idx = icon_index.get(art, -1)
                base_raw = nodes.get(str(nid_str)) or {}
                is_nb = bool(ov_en.get("isNotable")) or bool(base_raw.get("isNotable"))
                ov_entry: dict = {
                    "n": name_final,
                    "s": stats_final,
                }
                if i_idx >= 0:
                    ov_entry["i"] = i_idx
                if is_nb:
                    ov_entry["nb"] = 1
                    ov_entry["t"] = "核心天赋"
                else:
                    ov_entry["t"] = "小天赋"
                overrides_out[str(nid_str)] = ov_entry

        options.append({
            "key": raw_cname,
            "name": disp_cname,
            "start": start,
            "ascendancies": ascs,
            "overrides": overrides_out,
        })
    return options


def build_class_groups(
    raw: dict,
    class_en_to_cn: dict[str, str] | None = None,
    asc_en_to_cn: dict[str, str] | None = None,
) -> list[dict]:
    """基础职业 → 起点节点 / 升华列表（含升华起点节点 id），供前端选择器与升华树使用。"""
    nodes = raw.get("nodes") or {}
    start_by_idx: dict[int, str] = {}
    asc_start_by_name: dict[str, str] = {}
    for nid, n in nodes.items():
        csi = n.get("classStartIndex")
        if csi is not None:
            idxs = csi if isinstance(csi, list) else [csi]
            for idx in idxs:
                start_by_idx.setdefault(int(idx), str(nid))
        asc_key = n.get("ascendancyName") or n.get("ascendancyId") or ""
        if n.get("isAscendancyStart") and asc_key:
            asc_start_by_name[asc_key] = str(nid)

    class_map = class_en_to_cn or {}
    asc_map = asc_en_to_cn or {}
    groups: "OrderedDict[str, dict]" = OrderedDict()
    for idx, c in enumerate(raw.get("classes") or []):
        start = start_by_idx.get(idx, "")
        g = groups.setdefault(start, {"start": start, "names": [], "ascendancies": []})
        raw_name = c.get("name") or ""
        name = _format_bilingual(raw_name, class_map.get(raw_name, "")) if class_map else raw_name
        if name and name not in g["names"]:
            g["names"].append(name)
        seen = {a["name"] for a in g["ascendancies"]}
        for a in c.get("ascendancies") or []:
            raw_aname = a.get("name") or ""
            if not raw_aname:
                continue
            aname = _format_bilingual(raw_aname, asc_map.get(raw_aname, "")) if asc_map else raw_aname
            if not aname or aname in seen:
                continue
            seen.add(aname)
            g["ascendancies"].append({
                "id": a.get("id") or "",
                "name": aname,
                "start": asc_start_by_name.get(a.get("id") or "", ""),
            })
    return [g for g in groups.values() if g["start"]]


def load_raw(version: str, force: bool) -> dict:
    """按版本缓存原始数据；版本变了或 --force 才重新下载，断网时尽量用旧缓存。"""
    cached_url = ""
    cached_version = ""
    if RAW_META.exists():
        try:
            meta = json.loads(RAW_META.read_text(encoding="utf-8")) or {}
            cached_url = meta.get("url", "")
            cached_version = meta.get("version", "")
        except ValueError:
            cached_version = ""
    url = tree_source_url(version)
    need_download = (
        force
        or not RAW_JSON.exists()
        or RAW_JSON.stat().st_size < 100000
        or cached_url != url
        or cached_version != version
    )
    if need_download:
        print(f"下载天赋树 JSON: {url}")
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=90) as r:
                data = r.read()
            if version == "1.0":
                tw_req = urllib.request.Request(tree_data_url(version, "tw"), headers={"User-Agent": UA})
                with urllib.request.urlopen(tw_req, timeout=90) as r:
                    tw_data = r.read()
                if json.loads(tw_data)["nodes"].keys() != json.loads(data)["nodes"].keys():
                    raise ValueError("英文与繁中节点编号不一致")
                (OUT_DIR / "raw_tree_tw_1.0.json").write_bytes(tw_data)
                try:
                    cn_req = urllib.request.Request(tree_data_url(version, "cn"), headers={"User-Agent": UA})
                    with urllib.request.urlopen(cn_req, timeout=90) as r:
                        cn_data = r.read()
                    if json.loads(data)["nodes"].keys() <= json.loads(cn_data)["nodes"].keys():
                        RAW_CN_10.write_bytes(cn_data)
                except Exception as cn_err:
                    print(f"[警告] 官方简中树下载失败（{cn_err}），将沿用本地缓存或回退翻译记忆")
            RAW_JSON.write_bytes(data)
            RAW_META.write_text(
                json.dumps({"version": version, "url": url, "fetched_at": time.strftime("%Y-%m-%d %H:%M")},
                           ensure_ascii=False, indent=2),
                encoding="utf-8",
            )
        except Exception as e:
            if not RAW_JSON.exists():
                raise
            print(f"[警告] 下载失败（{e}），继续使用本地旧缓存；如需强刷请检查网络后加 --force")
    return json.loads(RAW_JSON.read_text(encoding="utf-8"))


def main(argv: list[str] | None = None):
    parser = argparse.ArgumentParser(description="抓取 PoE2 天赋树数据、图结构与图标图集（支持 poe2db 与 GGG 官方仓库）")
    parser.add_argument("--source", choices=["poe2db", "ggg"], default="poe2db", help="数据源：poe2db（中文编年史）或 ggg（grindinggear/poe2-skilltree-export）")
    parser.add_argument("--version", default="", help="数据版本，如 1.0；poe2db 模式下不填则自动探测，ggg 模式下用作 ref（默认 1.0.0）")
    parser.add_argument("--force", action="store_true", help="忽略本地缓存，强制重新下载")
    parser.add_argument("--no-detect", action="store_true", help="跳过版本探测，直接用默认版本或 --version")
    args = parser.parse_args(argv)

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    is_ggg = args.source == "ggg"

    if is_ggg:
        version = (args.version or "").strip() or DEFAULT_GGG_REF
        raw = load_raw_ggg(version, args.force)
        asset_sizes, skills_json, frame_json = ensure_ggg_assets(version, args.force)
        atlas = build_atlas_from_ggg(skills_json, frame_json, version)
        id_to_cn, en_to_cn, class_en_to_cn, asc_en_to_cn_dict, stat_tpl_map, stats_by_id = load_ggg_translation_maps(raw)
        source_url = ggg_raw_url(version, "data.json")
    else:
        version = (args.version or "").strip() or (DEFAULT_VERSION if args.no_detect else detect_tree_version())
        raw = load_raw(version, args.force)
        asset_sizes = ensure_assets(version, args.force)
        atlas = build_atlas(raw, version)
        raw_nodes_peek = raw.get("nodes") or {}
        data_has_cn = any(
            re.search(r"[\u4e00-\u9fff]", (n.get("name") or ""))
            for n in raw_nodes_peek.values() if isinstance(n, dict)
        )
        source_url = tree_source_url(version)
        if data_has_cn:
            id_to_cn, en_to_cn, class_en_to_cn, asc_en_to_cn_dict, stat_tpl_map, stats_by_id = {}, {}, {}, {}, {}, {}
        else:
            id_to_cn, en_to_cn, class_en_to_cn, asc_en_to_cn_dict, stat_tpl_map, stats_by_id = load_ggg_translation_maps(raw)
            print("[翻译] poe2db 1.0 数据为英文，已载入中文对照翻译记忆")

    translate = is_ggg or (not is_ggg and not data_has_cn)

    raw_nodes = raw.get("nodes", {})
    groups = raw.get("groups", {})
    constants = raw.get("constants", {}) or {}
    orbit_radii = constants.get("orbitRadii") or DEFAULT_ORBIT_RADII
    skills_per_orbit = constants.get("skillsPerOrbit") or DEFAULT_SKILLS_PER_ORBIT
    centre_inner_radius = constants.get("PSSCentreInnerRadius") or DEFAULT_CENTRE_INNER_RADIUS
    classes = raw.get("classes", [])

    ATLAS_JSON.write_text(json.dumps(atlas, ensure_ascii=False), encoding="utf-8")
    icon_index = atlas["index"]

    # 1. 构建升华ID -> 显示名 & 职业/升华 -> 起点节点 ID 映射（GGG 模式同时注册英文/中文/双语别名）
    asc_page_names = load_asc_page_names() if translate else {}
    asc_id_to_display = {}
    class_idx_to_aliases: dict[int, list[str]] = {}
    class_idx_to_asc_aliases: dict[int, list[str]] = {}
    for idx, c in enumerate(classes):
        cname = c.get("name") or ""
        c_aliases = []
        if cname:
            c_aliases.append(cname)
            if translate and cname in class_en_to_cn:
                cn = class_en_to_cn[cname]
                c_aliases.append(cn)
                c_aliases.append(_format_bilingual(cname, cn))
        class_idx_to_aliases[idx] = c_aliases

        a_aliases = []
        for a in c.get("ascendancies", []):
            aname = a.get("name") or ""
            aid = a.get("id") or ""
            if not aname:
                continue
            cn_disp = asc_en_to_cn_dict.get(aname, "")
            page_cn = asc_page_names.get(aname) or asc_page_names.get(aname.lower())
            # 图鉴已经使用页面译名。树上保留词典别名，让两种译法都能检索。
            if not cn_disp and page_cn:
                cn_disp = page_cn
            display_name = _format_bilingual(aname, cn_disp) if translate else aname
            if aid:
                asc_id_to_display[aid] = display_name
            a_aliases.append(aname)
            if translate and (aname in asc_en_to_cn_dict or aname in asc_page_names):
                a_aliases.append(asc_en_to_cn_dict.get(aname) or asc_page_names.get(aname, ""))
                a_aliases.append(display_name)
        class_idx_to_asc_aliases[idx] = a_aliases

    class_starts: dict[str, str] = {}
    for nid, n in raw_nodes.items():
        csi = n.get("classStartIndex")
        if csi is None:
            continue
        idxs = csi if isinstance(csi, list) else [csi]
        for idx in idxs:
            for alias in class_idx_to_aliases.get(idx, []):
                class_starts[alias] = str(nid)
            for alias in class_idx_to_asc_aliases.get(idx, []):
                class_starts[alias] = str(nid)

    # 2. 构建无向邻接表与边列表（跳过虚拟根节点 "root"，游戏内各大出生点中间并无节点连通）
    adj: dict[str, set[str]] = {str(nid): set() for nid in raw_nodes if str(nid) != "root"}
    edge_set: set[tuple[str, str]] = set()
    edges = []

    def add_edge(u: str, v: str, orbit: int = 0):
        if u == "root" or v == "root" or u == v or u not in adj or v not in adj:
            return
        adj[u].add(v)
        adj[v].add(u)
        pair = (u, v) if u < v else (v, u)
        if pair not in edge_set:
            edge_set.add(pair)
            edges.append({"source": pair[0], "target": pair[1], "orbit": orbit})

    for nid, n in raw_nodes.items():
        u = str(nid)
        for c in n.get("connections") or []:
            if isinstance(c, dict):
                v = str(c.get("id") if c.get("id") is not None else c.get("to", ""))
                orb = int(c.get("orbit", 0) or 0)
            else:
                v = str(c)
                orb = 0
            if v:
                add_edge(u, v, orb)
        for v in n.get("out") or []:
            add_edge(u, str(v), 0)
        for v in n.get("in") or []:
            add_edge(u, str(v), 0)

    # 3. 整理全部节点（过滤 [DNT-UNUSED] 仅在搜索表过滤，图结构保留连通性）
    graph_nodes = {}
    jsonl_nodes = []
    counts_by_type = OrderedDict()
    group_centers: dict[str, list[float]] = {}
    untranslated_en: set[str] = set()
    untranslated_stats: set[str] = set()

    for nid, n in raw_nodes.items():
        sid = str(nid)
        if sid == "root":
            continue
        raw_name = clean_stat(n.get("name") or "")
        is_dnt = ("[DNT" in raw_name or "[UNUSED" in raw_name)
        if translate and not is_dnt:
            cn_name = id_to_cn.get(sid) or en_to_cn.get(raw_name) or ""
            if not cn_name and raw_name:
                untranslated_en.add(raw_name)
            name = _format_bilingual(raw_name, cn_name) if raw_name else cn_name
        else:
            name = raw_name

        raw_stats = [cs for cs in (clean_stat(st) for st in (n.get("stats") or []) if st) if cs]
        if translate and not is_dnt:
            preset = stats_by_id.get(sid)
            if preset:
                stats = list(preset)
            else:
                stats = []
                for st in raw_stats:
                    cn_st, ok = translate_stat_line(st, stat_tpl_map)
                    if not ok:
                        untranslated_stats.add(st)
                    stats.append(cn_st)
        else:
            stats = raw_stats
        flavour = [cs for cs in (clean_stat(fl) for fl in (n.get("flavourText") or []) if fl) if cs]
        if n.get("x") is not None and n.get("y") is not None:
            x, y = round(float(n["x"]), 2), round(float(n["y"]), 2)
        else:
            x, y = calc_node_xy(n, groups, orbit_radii, skills_per_orbit)
        ntype = classify_node(n)
        asc_raw = n.get("ascendancyName") or n.get("ascendancyId") or ""
        asc_cn = asc_id_to_display.get(asc_raw, asc_raw)
        neighbors = sorted(adj.get(sid, set()))
        gid = str(n.get("group", "")) if n.get("group") is not None else ""
        art = icon_art_path(n.get("icon") or "")
        if gid and gid in groups and gid not in group_centers:
            group_centers[gid] = [round(float(groups[gid].get("x", 0.0)), 2),
                                  round(float(groups[gid].get("y", 0.0)), 2)]

        node_obj = OrderedDict(
            id=sid,
            name=name,
            node_type=ntype,
            ascendancy=asc_cn,
            stats=stats,
            flavour_text=flavour,
            x=x,
            y=y,
            neighbors=neighbors,
            icon=art,
            icon_index=icon_index.get(art, -1),
            group=gid,
            orbit=int(n.get("orbit", 0) or 0),
            orbit_index=int(n.get("orbitIndex", 0) or 0),
            is_notable=bool(n.get("isNotable")),
            is_keystone=bool(n.get("isKeystone")),
            is_jewel_socket=bool(n.get("isJewelSocket")),
            # 涂油专属（DeliriumAnoint_*）节点在数据里是零邻居孤点，靠涂油而不是天赋点获得
            is_blighted=bool(n.get("isBlighted")),
            is_dnt=is_dnt,
        )
        if str(n.get("id", "")).startswith("QuestFlagRewardPassive"):
            node_obj["is_quest_reward"] = True
        graph_nodes[sid] = node_obj
        if not node_obj["is_dnt"] and (name or stats):
            jsonl_nodes.append(node_obj)
            counts_by_type[ntype] = counts_by_type.get(ntype, 0) + 1

    points = raw.get("points") or {}
    class_groups = build_class_groups(
        raw,
        class_en_to_cn=class_en_to_cn if translate else None,
        asc_en_to_cn=asc_en_to_cn_dict if translate else None,
    )
    class_options = build_class_options(
        raw,
        icon_index=icon_index,
        class_en_to_cn=class_en_to_cn if translate else None,
        asc_en_to_cn=asc_en_to_cn_dict if translate else None,
        translate=translate,
        en_to_cn=en_to_cn if translate else None,
        stat_tpl_map=stat_tpl_map if translate else None,
    )
    # 将有实质差异的职业专属出门覆盖写回节点 class_variants，便于 AI 查库与路径解析
    for opt in class_options:
        for nid_str, ov in (opt.get("overrides") or {}).items():
            base_n = graph_nodes.get(nid_str)
            if not base_n:
                continue
            if ov.get("n") != base_n.get("name") or ov.get("s") != base_n.get("stats"):
                cv = base_n.setdefault("class_variants", [])
                cv.append({
                    "class_key": opt["key"],
                    "class_name": opt["name"],
                    "name": ov["n"],
                    "stats": ov["s"],
                    "node_type": ov.get("t") or base_n.get("node_type", "小天赋"),
                })
    ascendancy_starts = {
        a["name"]: a["start"]
        for g in class_groups for a in g["ascendancies"] if a.get("start")
    }

    # 写标准图结构 JSON
    using_official_cn = bool(translate and not is_ggg and RAW_CN_10.exists())
    meta = {
        "source": source_url,
        "cn_source": tree_data_url(version, "cn") if using_official_cn else "",
        "source_type": args.source,
        "data_version": version,
        "generated_at": time.strftime("%Y-%m-%d %H:%M"),
        "node_count": len(graph_nodes),
        "valid_node_count": len(jsonl_nodes),
        "edge_count": len(edges),
        "counts_by_type": counts_by_type,
        "asset_bytes": asset_sizes,
        "machine_translated": False if using_official_cn else translate,
        "translation_notice": (
            ""
            if using_official_cn
            else (
                (f"当前天赋树数据来自 GGG 官方 {version} 英文导出，节点名（英文(中文)）与词条文本均为 0.5 参考对照与机器翻译，不一定完全准确，请以游戏内实际文本为准。"
                 if is_ggg
                 else f"当前天赋树数据来自 poe2db {version}（简中页面仍为英文），中文名称与词条由编年史正体中文版对照译制（繁转简），少数未翻译词条为机器翻译，不一定完全准确，请以游戏内实际文本为准。")
                if translate
                else ""
            )
        ),
    }
    graph_payload = {
        "meta": meta,
        "class_starts": class_starts,
        "class_groups": class_groups,
        "class_options": class_options,
        "ascendancy_starts": ascendancy_starts,
        "points": {
            "total": int(points.get("totalPoints", 123) or 123),
            "ascendancy": int(points.get("ascendancyPoints", 8) or 8),
        },
        "constants": {
            "orbit_radii": orbit_radii,
            "skills_per_orbit": skills_per_orbit,
            "centre_inner_radius": centre_inner_radius,
        },
        "group_centers": group_centers,
        "nodes": graph_nodes,
        "edges": edges,
    }
    GRAPH_JSON.write_text(json.dumps(graph_payload, ensure_ascii=False), encoding="utf-8")

    # 写出轻量级 Ninja 内部节点标识映射，供发布包在不携带 5MB+ raw_tree_*.json 时照常导入 .build
    ninja_id_map: dict[str, str] = {}
    for nid, n in raw_nodes.items():
        sid = str(nid)
        internal_id = n.get("id") if isinstance(n, dict) else None
        if sid in graph_nodes and isinstance(internal_id, str) and internal_id and sid != internal_id:
            ninja_id_map[sid] = internal_id
    if ninja_id_map:
        NINJA_IDS_JSON.write_text(
            json.dumps(ninja_id_map, ensure_ascii=False, separators=(",", ":")),
            encoding="utf-8",
        )

    # 写节点 JSONL
    with open(NODES_JSONL, "w", encoding="utf-8") as f:
        for obj in jsonl_nodes:
            f.write(json.dumps(obj, ensure_ascii=False) + "\n")

    print(f"天赋树图结构构建完成（来源 {args.source} / 版本 {version}）：有效节点 {len(jsonl_nodes)} / 总节点 {len(graph_nodes)}，无向边 {len(edges)} 条")
    print("按类型统计:", dict(counts_by_type))
    print(f"已映射职业/升华起点: {len(class_starts)}；职业组 {len(class_groups)}；点数 {graph_payload['points']}")
    print(f"图集索引 {len(atlas['icons'])} 个图标 / {len(atlas['frames'])} 个边框，本地图集 {asset_sizes}")
    if translate:
        print(f"未命中中文词典的英文节点名数量: {len(untranslated_en)}，未命中中文模板的词条数量: {len(untranslated_stats)}")
    print("提示：新赛季重跑本脚本即可；节点类型/样式映射在前端 treeKind() 里，若有新模式再补一行。")


if __name__ == "__main__":
    main()
