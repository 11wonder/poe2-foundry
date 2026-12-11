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
import json
import math
import re
import time
import urllib.request
from collections import Counter, OrderedDict, defaultdict
from pathlib import Path

PAGE_URL = "https://poe2db.tw/cn/passive-skill-tree/"
DATA_URL_TEMPLATE = "https://poe2db.tw/data/passive-skill-tree/{version}/data_cn.json"
ASSET_TEMPLATE = "https://poe2db.tw/data/passive-skill-tree/{version}/assets"
GGG_REPO_URL = "https://github.com/grindinggear/poe2-skilltree-export"
GGG_RAW_TEMPLATE = "https://raw.githubusercontent.com/grindinggear/poe2-skilltree-export/{ref}/{path}"
DEFAULT_VERSION = "0.5"  # 探测不到时的兜底
DEFAULT_GGG_REF = "1.0.0"
DEFAULT_ORBIT_RADII = [0, 82, 162, 335, 493, 662, 846, 248, 1086, 1326]
DEFAULT_SKILLS_PER_ORBIT = [1, 12, 24, 24, 72, 72, 72, 24, 72, 144]
DEFAULT_CENTRE_INNER_RADIUS = 130
ROOT = Path(__file__).resolve().parent
OUT_DIR = ROOT / "output" / "passive_tree"
RAW_JSON = OUT_DIR / "raw_tree_cn.json"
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
    # 编年史里混着一批内部占位词条（如 "base physical damage reduction rating no display [200]"），
    # 纯英文 + 方括号数值 = 游戏内不展示的隐藏属性，留着只会污染悬浮卡片与汇总
    if re.search(r"\[\d+\]", s) and not re.search(r"[\u4e00-\u9fff]", s):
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


def tree_data_url(version: str) -> str:
    return DATA_URL_TEMPLATE.format(version=version)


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


def _fill_numbers(cn_tpl: str, nums: list[str]) -> str | None:
    """把中文模板里的 {} 依次填回英文原句的数值（原句带 + 时，模板自带 + 则不重复）。"""
    out = cn_tpl
    for num in nums:
        idx = out.find("{}")
        if idx < 0:
            return None
        val = num[1:] if (num.startswith("+") and idx > 0 and out[idx - 1] == "+") else num
        out = out[:idx] + val + out[idx + 2:]
    return None if "{}" in out else out


def translate_stat_line(stat_en: str, stat_tpl_map: dict[str, str]) -> tuple[str, bool]:
    """将英文天赋词条按数值模板翻译为中文，保留精确数值；未命中时返回原文。"""
    if not stat_en or not stat_tpl_map:
        return stat_en, False
    tpl, nums = _stat_to_template(stat_en)
    cn_tpl = stat_tpl_map.get(tpl)
    if not cn_tpl or cn_tpl.count("{}") != len(nums):
        return stat_en, False
    out = _fill_numbers(cn_tpl, nums)
    if out is None:
        return stat_en, False
    return out, True


# ---------------------------------------------------------------------------
# 中文翻译层
#
# 英文天赋树（GGG 导出）转中文时，文本来源按可信度分三层，优先级从高到低：
#   1. poe2_tree_cn_curated.json —— 人工校订表（1.0 新增文本，poe2db 还没出官方中文）
#   2. 0.5 同版本英中对照解出的翻译记忆 —— poe2db 的 0.5 英文树与 0.5 中文树出自同一版本、
#      同一批节点、同一批数值，两者对起来就是「官方中文怎么说」的直接证据
#   3. ggg_en_to_cn_dict.json —— 早期机器补充词典，只作兜底
#
# 注意：老实现是「同节点 ID 的第 i 条词条 ↔ 第 i 条词条」硬配对。1.0 大量节点改了词条、
# 也重排了 ID，硬配对会把 A 的中文贴到 B 的英文上，再经全局模板表扩散（Bleeding Out 的
# 「流血伤害生效更快」被翻成「击中有几率造成流血」就是这么来的）。这里改成约束传播：
# 节点内一一配对 + 全局同英文模板必须同中文模板 + 数值/极性校验，解不出的宁可不翻。
# ---------------------------------------------------------------------------
TM_REF_VERSION = "0.5"
RAW_REF_JSON = OUT_DIR / f"raw_tree_us_{TM_REF_VERSION}.json"
RAW_REF_META = OUT_DIR / f"raw_tree_us_{TM_REF_VERSION}.meta.json"
CURATED_JSON = OUT_DIR / "poe2_tree_cn_curated.json"
REQ_LINE_RE = re.compile(r"^需要")
CJK_RE = re.compile(r"[\u4e00-\u9fff]")


def node_stat_lines(node: dict) -> list[str]:
    """清洗后的词条列表；顺手丢掉 poe2db 中文库里混进来的「需要 XX」前置展示行。"""
    out = []
    for raw in node.get("stats") or []:
        text = clean_stat(raw)
        if not text or REQ_LINE_RE.match(text):
            continue
        out.append(text)
    return out


def _norm_line(text: str) -> str:
    """查表键：大小写与空白不敏感（1.0 把 "Damage" 改成 "damage" 这类改写不该丢翻译）。"""
    return re.sub(r"\s+", " ", text or "").strip().lower()


def _numbers(text: str) -> list[str]:
    return [num.lstrip("+") for num in _STAT_NUM_RE.findall(text)]


def _numbers_kept(en: str, cn: str) -> bool:
    """中文里是否按原顺序保留了英文的每个数值（中文可以额外补「1 层」这类量词数字）。"""
    en_nums = _numbers(en)
    cn_nums = _numbers(cn)
    pos = 0
    for num in en_nums:
        while pos < len(cn_nums) and cn_nums[pos] != num:
            pos += 1
        if pos >= len(cn_nums):
            return False
        pos += 1
    return True


def stat_pair_ok(en: str, cn: str) -> bool:
    """一条英文词条能否与这条中文词条配对：占位符数量、数值、增减极性都要对得上。"""
    if not en or not cn:
        return False
    en_tpl = _stat_to_template(en)[0]
    cn_tpl = _stat_to_template(cn)[0]
    if en_tpl.count("{}") != cn_tpl.count("{}"):
        return False
    if _numbers(en) != _numbers(cn):
        return False
    if "increased" in en_tpl and "提高" not in cn_tpl:
        return False
    if "reduced" in en_tpl and "降低" not in cn_tpl:
        return False
    return True


def build_translation_memory(en_nodes: dict, cn_nodes: dict, max_rounds: int = 12) -> dict:
    """
    从 0.5 英文/中文同版本树里解出翻译记忆。

    约束传播两条规则：
      - 节点内一一配对：同一节点的英文词条与中文词条一一对应，被别人锁定的中文行不再参与猜测
      - 全局同译法：同一个英文模板必须落在同一个中文模板上（交集为空则放弃该模板）
    解不出来的就不进记忆表，宁可留英文也不编中文。
    """
    triples = []
    for nid, en_node in en_nodes.items():
        if nid == "root" or nid not in cn_nodes:
            continue
        en_lines = node_stat_lines(en_node)
        cn_lines = node_stat_lines(cn_nodes[nid])
        if en_lines and cn_lines:
            triples.append((str(nid), en_lines, cn_lines))

    name_votes: dict[str, Counter] = defaultdict(Counter)
    for nid, en_node in en_nodes.items():
        if nid == "root" or nid not in cn_nodes:
            continue
        en_name = clean_stat(en_node.get("name") or "")
        cn_name = clean_stat((cn_nodes[nid] or {}).get("name") or "")
        if en_name and cn_name and CJK_RE.search(cn_name) and "[DNT" not in en_name:
            name_votes[en_name][cn_name] += 1

    cn_by_node = {nid: cn_lines for nid, _, cn_lines in triples}
    en_by_node = {nid: en_lines for nid, en_lines, _ in triples}

    cand: dict[tuple[str, int], frozenset[int]] = {}
    for nid, en_lines, cn_lines in triples:
        for i, en_line in enumerate(en_lines):
            cand[(nid, i)] = frozenset(j for j, cn_line in enumerate(cn_lines) if stat_pair_ok(en_line, cn_line))

    group: dict[str, list[tuple[str, int]]] = defaultdict(list)
    for nid, en_lines, _ in triples:
        for i, en_line in enumerate(en_lines):
            group[_stat_to_template(en_line)[0]].append((nid, i))

    for _ in range(max_rounds):
        changed = 0
        for nid, en_lines, _ in triples:
            keys = [(nid, i) for i in range(len(en_lines))]
            forced = {next(iter(cand[k])) for k in keys if len(cand[k]) == 1}
            for k in keys:
                if len(cand[k]) > 1:
                    narrowed = frozenset(j for j in cand[k] if j not in forced)
                    if narrowed and narrowed != cand[k]:
                        cand[k] = narrowed
                        changed += 1
        for _, keys in group.items():
            dom = None
            for k in keys:
                cn_lines = cn_by_node[k[0]]
                tpls = {_stat_to_template(cn_lines[j])[0] for j in cand[k]}
                dom = tpls if dom is None else (dom & tpls)
                if not dom:
                    break
            if not dom:
                continue
            for k in keys:
                cn_lines = cn_by_node[k[0]]
                narrowed = frozenset(j for j in cand[k] if _stat_to_template(cn_lines[j])[0] in dom)
                if narrowed and narrowed != cand[k]:
                    cand[k] = narrowed
                    changed += 1
        if not changed:
            break

    votes: dict[str, Counter] = defaultdict(Counter)
    resolved = 0
    for (nid, i), dom in cand.items():
        if len(dom) != 1:
            continue
        resolved += 1
        cn_line = cn_by_node[nid][next(iter(dom))]
        votes[_stat_to_template(en_by_node[nid][i])[0]][_stat_to_template(cn_line)[0]] += 1

    stats: dict[str, str] = {}
    conflicts: dict[str, dict[str, int]] = {}
    for en_tpl, counter in votes.items():
        cn_tpl, _ = counter.most_common(1)[0]
        stats[en_tpl] = cn_tpl
        if len(counter) > 1:
            conflicts[en_tpl] = dict(counter)

    return {
        "names": {en: c.most_common(1)[0][0] for en, c in name_votes.items()},
        "stats": stats,
        "resolved": resolved,
        "total": len(cand),
        "conflicts": conflicts,
    }


def load_cn_reference(force: bool = False) -> tuple[dict, dict]:
    """取 poe2db 0.5 的英文/中文同版本天赋树；英文侧缺文件时才下载。"""
    if force or not RAW_REF_JSON.exists() or RAW_REF_JSON.stat().st_size < 100000:
        url = f"https://poe2db.tw/data/passive-skill-tree/{TM_REF_VERSION}/data_us.json"
        print(f"下载 0.5 英文参考树: {url}")
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=120) as r:
                RAW_REF_JSON.write_bytes(r.read())
            RAW_REF_META.write_text(
                json.dumps({"version": TM_REF_VERSION, "url": url,
                            "fetched_at": time.strftime("%Y-%m-%d %H:%M")},
                           ensure_ascii=False, indent=2),
                encoding="utf-8",
            )
        except Exception as e:
            if not RAW_REF_JSON.exists():
                raise
            print(f"[警告] 下载失败（{e}），继续使用本地旧缓存")
    ref_en = json.loads(RAW_REF_JSON.read_text(encoding="utf-8"))
    ref_cn = json.loads(RAW_JSON.read_text(encoding="utf-8"))
    return ref_en, ref_cn


def load_cn_curated() -> dict:
    """人工校订表 {"names": {英文名: 中文名}, "stats": {英文模板: 中文模板}}。"""
    empty = {"names": {}, "stats": {}}
    if not CURATED_JSON.exists():
        return empty
    try:
        data = json.loads(CURATED_JSON.read_text(encoding="utf-8"))
    except Exception as e:
        print(f"[警告] 读取人工校订表失败（{e}）")
        return empty
    return {"names": dict(data.get("names") or {}), "stats": dict(data.get("stats") or {})}


def load_ggg_lexicon() -> dict:
    """早期机器补充词典（职业/升华中文名、少量节点名与词条模板），只作兜底。"""
    if not GGG_DICT_JSON.exists():
        return {}
    try:
        return json.loads(GGG_DICT_JSON.read_text(encoding="utf-8"))
    except Exception as e:
        print(f"[警告] 读取补充词典失败（{e}）")
        return {}


class PassiveTranslator:
    """英文天赋树 → 中文：分层查表，逐条做数值/占位符校验，查不到就保留英文。"""

    def __init__(self, memory: dict, curated: dict, lexicon: dict):
        self._name_layers = [
            ("curated", dict(curated.get("names") or {})),
            ("memory", dict(memory.get("names") or {})),
            ("lexicon", dict(lexicon.get("nodes") or {})),
        ]
        self._stat_layers = [
            ("curated", {_norm_line(k): v for k, v in (curated.get("stats") or {}).items()}),
            ("memory", {_norm_line(k): v for k, v in (memory.get("stats") or {}).items()}),
            ("lexicon", {_norm_line(k): v for k, v in (lexicon.get("stat_templates") or {}).items()}),
        ]
        self.sources: Counter = Counter()
        self.untranslated_names: set[str] = set()
        self.untranslated_stats: set[str] = set()

    def name(self, en_name: str) -> str:
        en_name = (en_name or "").strip()
        if not en_name:
            return ""
        for layer, table in self._name_layers:
            cn = table.get(en_name)
            if cn and CJK_RE.search(cn):
                self.sources[f"name:{layer}"] += 1
                return cn
        self.sources["name:missing"] += 1
        self.untranslated_names.add(en_name)
        return ""

    def stat(self, en_line: str) -> str:
        en_line = (en_line or "").strip()
        if not en_line:
            return ""
        tpl, nums = _stat_to_template(en_line)
        key = _norm_line(tpl)
        for layer, table in self._stat_layers:
            cn_tpl = table.get(key)
            if not cn_tpl or cn_tpl.count("{}") != len(nums):
                continue
            filled = _fill_numbers(cn_tpl, nums)
            if filled is None:
                continue
            self.sources[f"stat:{layer}"] += 1
            return filled
        self.sources["stat:missing"] += 1
        self.untranslated_stats.add(tpl)
        return en_line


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
    cached_version = ""
    if RAW_META.exists():
        try:
            cached_version = (json.loads(RAW_META.read_text(encoding="utf-8")) or {}).get("version", "")
        except ValueError:
            cached_version = ""
    url = tree_data_url(version)
    need_download = (
        force
        or not RAW_JSON.exists()
        or RAW_JSON.stat().st_size < 100000
        or cached_version != version
    )
    if need_download:
        print(f"下载天赋树 JSON: {url}")
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=90) as r:
                RAW_JSON.write_bytes(r.read())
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

    translator = PassiveTranslator({}, {}, {})
    if is_ggg:
        version = (args.version or "").strip() or DEFAULT_GGG_REF
        raw = load_raw_ggg(version, args.force)
        asset_sizes, skills_json, frame_json = ensure_ggg_assets(version, args.force)
        atlas = build_atlas_from_ggg(skills_json, frame_json, version)
        ref_en, ref_cn = load_cn_reference(args.force)
        memory = build_translation_memory(ref_en.get("nodes") or {}, ref_cn.get("nodes") or {})
        curated = load_cn_curated()
        lexicon = load_ggg_lexicon()
        translator = PassiveTranslator(memory, curated, lexicon)
        class_en_to_cn = dict(lexicon.get("classes") or {})
        asc_en_to_cn_dict = dict(lexicon.get("ascendancies") or {})
        source_url = ggg_raw_url(version, "data.json")
        print(f"[翻译] 0.5 同版本对照：{memory['resolved']}/{memory['total']} 条词条对齐，"
              f"解出 {len(memory['stats'])} 个词条模板、{len(memory['names'])} 个节点名；"
              f"人工校订 {len(curated['names'])} 名 / {len(curated['stats'])} 模板")
    else:
        version = (args.version or "").strip() or (DEFAULT_VERSION if args.no_detect else detect_tree_version())
        raw = load_raw(version, args.force)
        asset_sizes = ensure_assets(version, args.force)
        atlas = build_atlas(raw, version)
        class_en_to_cn, asc_en_to_cn_dict = {}, {}
        source_url = tree_data_url(version)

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
    asc_id_to_display = {}
    class_idx_to_aliases: dict[int, list[str]] = {}
    class_idx_to_asc_aliases: dict[int, list[str]] = {}
    for idx, c in enumerate(classes):
        cname = c.get("name") or ""
        c_aliases = []
        if cname:
            c_aliases.append(cname)
            if is_ggg and cname in class_en_to_cn:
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
            display_name = _format_bilingual(aname, asc_en_to_cn_dict.get(aname, "")) if is_ggg else aname
            if aid:
                asc_id_to_display[aid] = display_name
            a_aliases.append(aname)
            if is_ggg and aname in asc_en_to_cn_dict:
                a_aliases.append(asc_en_to_cn_dict[aname])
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
    number_mismatch: list[str] = []

    for nid, n in raw_nodes.items():
        sid = str(nid)
        if sid == "root":
            continue
        raw_name = clean_stat(n.get("name") or "")
        is_dnt = ("[DNT" in raw_name or "[UNUSED" in raw_name)
        if is_ggg and raw_name and not is_dnt:
            name = _format_bilingual(raw_name, translator.name(raw_name))
        else:
            name = raw_name

        raw_stats = [cs for cs in (clean_stat(st) for st in (n.get("stats") or []) if st) if cs]
        if is_ggg and not is_dnt:
            stats = []
            for st in raw_stats:
                cn_st = translator.stat(st)
                # 落表后仍要核对数值：英文里的数值必须按原顺序出现在中文里，对不上就不贴中文
                if cn_st != st and not _numbers_kept(st, cn_st):
                    number_mismatch.append(st)
                    cn_st = st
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
        graph_nodes[sid] = node_obj
        if not node_obj["is_dnt"] and (name or stats):
            jsonl_nodes.append(node_obj)
            counts_by_type[ntype] = counts_by_type.get(ntype, 0) + 1

    points = raw.get("points") or {}
    class_groups = build_class_groups(
        raw,
        class_en_to_cn=class_en_to_cn if is_ggg else None,
        asc_en_to_cn=asc_en_to_cn_dict if is_ggg else None,
    )
    ascendancy_starts = {
        a["name"]: a["start"]
        for g in class_groups for a in g["ascendancies"] if a.get("start")
    }

    # 写标准图结构 JSON
    translation_meta = {}
    if is_ggg:
        translation_meta = {
            "reference_version": TM_REF_VERSION,
            "stat_sources": {k: v for k, v in sorted(translator.sources.items())},
            "untranslated_names": len(translator.untranslated_names),
            "untranslated_stat_templates": len(translator.untranslated_stats),
            "number_mismatch_dropped": len(number_mismatch),
        }
    meta = {
        "source": source_url,
        "source_type": args.source,
        "data_version": version,
        "generated_at": time.strftime("%Y-%m-%d %H:%M"),
        "node_count": len(graph_nodes),
        "valid_node_count": len(jsonl_nodes),
        "edge_count": len(edges),
        "counts_by_type": counts_by_type,
        "asset_bytes": asset_sizes,
        "machine_translated": is_ggg,
        "translation": translation_meta,
        "translation_notice": (
            f"当前天赋树来自 GGG 官方 {version} 英文导出。中文按「0.5 同版本英中对照解出的翻译记忆 + 人工校订」两层映射，"
            "逐条校验数值与占位符后才落表；1.0 新增文本在 poe2db 出官方中文前由人工校订，可能与最终官方译名有出入。"
            if is_ggg
            else ""
        ),
    }
    graph_payload = {
        "meta": meta,
        "class_starts": class_starts,
        "class_groups": class_groups,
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

    # 写节点 JSONL
    with open(NODES_JSONL, "w", encoding="utf-8") as f:
        for obj in jsonl_nodes:
            f.write(json.dumps(obj, ensure_ascii=False) + "\n")

    print(f"天赋树图结构构建完成（来源 {args.source} / 版本 {version}）：有效节点 {len(jsonl_nodes)} / 总节点 {len(graph_nodes)}，无向边 {len(edges)} 条")
    print("按类型统计:", dict(counts_by_type))
    print(f"已映射职业/升华起点: {len(class_starts)}；职业组 {len(class_groups)}；点数 {graph_payload['points']}")
    print(f"图集索引 {len(atlas['icons'])} 个图标 / {len(atlas['frames'])} 个边框，本地图集 {asset_sizes}")
    if is_ggg:
        print(f"中文来源: {dict(translator.sources)}")
        if translator.untranslated_names:
            print(f"未命中中文的节点名 {len(translator.untranslated_names)} 个（保留英文）："
                  f"{sorted(translator.untranslated_names)[:5]}")
        if translator.untranslated_stats:
            print(f"未命中中文的词条模板 {len(translator.untranslated_stats)} 个（保留英文）："
                  f"{sorted(translator.untranslated_stats)[:3]}")
        if number_mismatch:
            print(f"[警告] {len(number_mismatch)} 条词条译文数值与英文对不上，已回退英文")
    print("提示：新赛季重跑本脚本即可；节点类型/样式映射在前端 treeKind() 里，若有新模式再补一行。")


if __name__ == "__main__":
    main()
