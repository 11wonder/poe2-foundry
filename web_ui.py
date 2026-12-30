#!/usr/bin/env python3
"""
流放之路2（PoE2）装备词缀 Agent Web UI

零第三方依赖，直接复用 agent_demo.py 的数据库和工具：
  python3 web_ui.py
  默认访问：http://127.0.0.1:8765
"""
from __future__ import annotations
import gzip
import json
import mimetypes
import os
import re
import socket
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import p2f_runtime as runtime

if __name__ == "__main__":
    sys.exit(runtime.launch())

from agent_demo import (
    CUSTOM_LOGIC_EN_PATH,
    CUSTOM_LOGIC_PATH,
    DATA_PATH,
    DEFAULT_RUNTIME_SETTINGS,
    ENV_PATH,
    TOOLS,
    UNIQUES_PATH,
    ModDatabase,
    build_api_headers,
    build_system_prompt,
    call_chat_api,
    clip_tool_result,
    context_budget,
    dispatch_tool,
    get_data_paths,
    get_tools,
    load_dotenv,
    load_runtime_settings,
    normalize_lang,
    prepare_messages,
    save_runtime_settings,
    shrink_messages_to_budget,
)
from multi_agent import run_multi_agent
from shortcut import create_desktop_shortcut
from updater import apply_update, check_for_update, get_local_version

ROOT = Path(__file__).resolve().parent
HTML_PATH = ROOT / "web_ui.html"
START_VERSION = get_local_version()
START_HTML = HTML_PATH.read_bytes()
from frontend import SCRIPTS, STYLES, bundle

# Serve the same startup snapshot as the HTML, including during an update.
FRONTEND = {
    "/ui/app.js": (bundle(SCRIPTS), "text/javascript; charset=utf-8"),
    "/ui/app.css": (bundle(STYLES), "text/css; charset=utf-8"),
}
UNIQUE_IMG_DIR = ROOT / "output" / "uniques" / "images"
SKILL_ICON_DIR = ROOT / "output" / "skills" / "icons"
ASC_IMG_DIR = ROOT / "output" / "ascendancies" / "images"
EMO_IMG_DIR = ROOT / "output" / "liquid_emotions" / "images"
PASSIVE_ATLAS_PATH = ROOT / "output" / "passive_tree" / "poe2_passive_atlas.json"
PASSIVE_ASSET_DIR = ROOT / "output" / "passive_tree" / "assets"
BASE_IMG_DIR = ROOT / "output" / "bases" / "images"
CRAFTING_IMG_DIR = ROOT / "output" / "crafting" / "images"

load_dotenv(ENV_PATH)
DB_LOCK = threading.Lock()
DB_POOL: dict[str, ModDatabase] = {}


def available_langs() -> list[str]:
    langs = ["zh"]
    if get_data_paths("en")["mods"].exists():
        langs.append("en")
    if get_data_paths("tw")["mods"].exists():
        langs.append("tw")
    return langs


def get_db(lang: str | None = None) -> ModDatabase:
    lg = normalize_lang(lang if lang is not None else load_runtime_settings().get("lang", "zh"))
    if lg != "zh" and not get_data_paths(lg)["mods"].exists():
        lg = "zh"
    if lg in DB_POOL:
        return DB_POOL[lg]
    with DB_LOCK:
        if lg not in DB_POOL:
            DB_POOL[lg] = ModDatabase(lang=lg)
        return DB_POOL[lg]


DB = get_db("zh")
CANCELLED_REQUESTS: set[str] = set()
PROGRESS_LOCK = threading.Lock()
REQUEST_PROGRESS: dict[str, list[str]] = {}
UPDATE_LOCK = threading.Lock()
UPDATE_STATE: dict = {"running": False, "status": "", "error": "", "done": False, "result": None}


# Pause new work during the short file swap and drain requests already executing.
REQUESTS = threading.Condition()
ACTIVE_REQUESTS = 0
MAINTENANCE = False
RESTART_JOB = ""
UPDATE_WORKER = None


def _begin_install():
    global MAINTENANCE
    with REQUESTS:
        MAINTENANCE = True
        if not REQUESTS.wait_for(lambda: ACTIVE_REQUESTS == 0, timeout=15):
            raise RuntimeError("仍有请求在处理中，请等待对话或导入完成后再更新。")


def _run_update(server, job, expected):
    global MAINTENANCE, RESTART_JOB
    def status(msg):
        with UPDATE_LOCK:
            UPDATE_STATE["status"] = msg
    try:
        runtime.write(runtime.RESULT, dict(UPDATE_STATE))
        apply_update(job=job, port=server.server_port, expected=expected,
                     on_status=status, before_install=_begin_install)
        status("安装完成，正在原端口重启并验证新版…")
        RESTART_JOB = job
        server.shutdown()
    except Exception as exc:
        try:
            runtime.rollback()
        except Exception as recovery:
            exc = RuntimeError(f"{exc}；恢复失败，请检查目录权限后重启。{recovery}")
        with REQUESTS:
            MAINTENANCE = runtime.JOURNAL.exists()
        with UPDATE_LOCK:
            UPDATE_STATE.update(running=False, error=str(exc), status="")
            runtime.failure(job, exc)


# 天赋规划器：节点图按语言懒加载缓存（5,000+ 节点，逐请求重建太浪费）
PASSIVE_SKIP_TYPES = {"专精", "專精", "Mastery"}
PASSIVE_PAYLOAD_BY_LANG: dict[str, dict] = {}
PASSIVE_PAYLOAD_LOCK = threading.Lock()


def _load_passive_atlas() -> dict:
    try:
        return json.loads(PASSIVE_ATLAS_PATH.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {"version": "", "images": {}, "icons": [], "index": {}, "frames": {}}


PASSIVE_ATLAS = _load_passive_atlas()
TIMELESS_PAYLOAD_BY_LANG: dict[str, dict] = {}
TIMELESS_PAYLOAD_LOCK = threading.Lock()


def get_timeless_payload(lang: str | None = None) -> dict:
    """按语种缓存永恒珠宝元数据与全树 60 个插槽局部几何。"""
    import timeless_jewel

    db = get_db(lang)
    lg = db.lang
    if lg in TIMELESS_PAYLOAD_BY_LANG:
        return TIMELESS_PAYLOAD_BY_LANG[lg]
    with TIMELESS_PAYLOAD_LOCK:
        if lg in TIMELESS_PAYLOAD_BY_LANG:
            return TIMELESS_PAYLOAD_BY_LANG[lg]
        payload = timeless_jewel.get_ui_payload(lg, db=db)
        TIMELESS_PAYLOAD_BY_LANG[lg] = payload
        return payload


def get_passive_payload(lang: str | None = None) -> dict:
    """把离线天赋图压成前端直接可用的一份载荷（节点/边/职业组/点数/圆心/图集索引）。"""
    db = get_db(lang)
    lg = db.lang
    if lg in PASSIVE_PAYLOAD_BY_LANG:
        return PASSIVE_PAYLOAD_BY_LANG[lg]
    with PASSIVE_PAYLOAD_LOCK:
        if lg in PASSIVE_PAYLOAD_BY_LANG:
            return PASSIVE_PAYLOAD_BY_LANG[lg]

        nodes_out: dict[str, dict] = {}
        for nid, n in db.passive_nodes.items():
            if n.get("is_dnt") or n.get("node_type") in PASSIVE_SKIP_TYPES:
                continue
            if n.get("x") == 0.0 and n.get("y") == 0.0 and not n.get("neighbors"):
                continue
            item = {
                "id": nid,
                "n": n.get("name", ""),
                "t": n.get("node_type", "Small" if lg == "en" else "小天赋"),
                "s": n.get("stats") or [],
                "x": n.get("x", 0.0),
                "y": n.get("y", 0.0),
                "i": n.get("icon_index", -1),
                "g": n.get("group", ""),
                "o": n.get("orbit", 0),
                "oi": n.get("orbit_index", 0),
            }
            asc = n.get("ascendancy") or ""
            if asc:
                item["asc"] = asc
                # Choices are display-only. They must not sum into the allocated stats.
                if n.get("choices"):
                    item["choices"] = n["choices"]
                if n.get("alias"):
                    item["alias"] = n["alias"]
            if n.get("is_notable"):
                item["nb"] = 1
            if n.get("is_keystone"):
                item["kb"] = 1
            if n.get("is_jewel_socket"):
                item["jb"] = 1
            if n.get("is_blighted"):
                item["bl"] = 1
            flavour = n.get("flavour_text") or []
            if flavour:
                item["f"] = flavour
            node_name = n.get("name", "")
            anoint = db.anoints_by_name.get(node_name)
            if not anoint and "(" in node_name and node_name.endswith(")"):
                cn_part = node_name.rsplit("(", 1)[1][:-1].strip()
                anoint = db.anoints_by_name.get(cn_part)
            if anoint:
                item["a"] = anoint["recipe_str"]
            nodes_out[nid] = item

        edges_out = []
        seen_edges = set()
        for nid in nodes_out:
            for nb in (db.passive_nodes[nid].get("neighbors") or []):
                if nb in nodes_out:
                    pair = (nid, nb) if nid < nb else (nb, nid)
                    if pair not in seen_edges:
                        seen_edges.add(pair)
                        edges_out.append([pair[0], pair[1]])

        # 零邻居节点分两种：
        #   1) 涂油专属（isBlighted，DeliriumAnoint_*）：保留并标 sp，前端单独渲染、可标记涂油
        #   2) 只剩 [DNT] 邻居的废弃升华桩（名字是 AscendancyTemplar1Small2 这种）：直接隐藏
        degree = {nid: 0 for nid in nodes_out}
        for a, b in edges_out:
            degree[a] += 1
            degree[b] += 1
        for nid, deg in list(degree.items()):
            if deg != 0:
                continue
            if nodes_out[nid].get("bl"):
                nodes_out[nid]["sp"] = 1
            else:
                nodes_out.pop(nid, None)

        payload = {
            "nodes": nodes_out,
            "edges": edges_out,
            "meta": db.passive_meta,
            "class_starts": db.passive_class_starts,
            "class_groups": db.passive_class_groups,
            "class_options": db.passive_class_options,
            "ascendancy_starts": db.passive_ascendancy_starts,
            "points": db.passive_points,
            "constants": db.passive_constants,
            "group_centers": db.passive_group_centers,
            "atlas": {
                "version": PASSIVE_ATLAS.get("version", ""),
                "images": PASSIVE_ATLAS.get("images", {}),
                "icon_count": len(PASSIVE_ATLAS.get("icons") or []),
            },
        }
        PASSIVE_PAYLOAD_BY_LANG[lg] = payload
        return payload


PASSIVE_INDEX_BY_LANG: dict[str, list[dict]] = {}


def get_passive_index(lang: str | None = None) -> list[dict]:
    """构建供前端 AI 回复超链接使用的核心/基石/升华天赋索引（按优先级去重）。"""
    db = get_db(lang)
    lg = db.lang
    if lg in PASSIVE_INDEX_BY_LANG:
        return PASSIVE_INDEX_BY_LANG[lg]

    candidates = []
    for n in db.passive_valid_list:
        nid = str(n.get("id") or "")
        name = (n.get("name") or "").strip()
        if not nid or not name or n.get("is_dnt"):
            continue
        ntype = n.get("node_type") or ""
        is_keystone = bool(n.get("is_keystone")) or ntype in ("基石天赋", "Keystone")
        is_notable = bool(n.get("is_notable")) or ntype in ("核心天赋", "Notable", "Ascendancy Notable")
        is_asc = ntype in ("升华天赋", "昇華天賦", "Ascendancy", "Ascendancy Notable", "Ascendancy Small")
        if not (is_keystone or is_notable or (is_asc and is_notable)):
            if not (is_asc and len(n.get("stats") or []) >= 2):
                continue
        en_part, cn_part = "", ""
        if "(" in name and name.endswith(")"):
            en_part = name.rsplit("(", 1)[0].strip()
            cn_part = name.rsplit("(", 1)[1][:-1].strip()
        elif lg == "en":
            en_part = name
        else:
            cn_part = name
        prio = 0 if (is_keystone and not is_asc) else (1 if (is_notable and not is_asc) else (2 if is_notable else 3))
        candidates.append((prio, {
            "id": nid,
            "name": name,
            "cn": cn_part,
            "en": en_part,
            "type": ntype,
            "asc": n.get("ascendancy") or "",
        }))

    candidates.sort(key=lambda x: (x[0], -len(x[1]["name"])))
    seen_name: set[str] = set()
    out: list[dict] = []
    for _, item in candidates:
        key = item["name"].lower()
        if key in seen_name:
            continue
        seen_name.add(key)
        out.append(item)
    PASSIVE_INDEX_BY_LANG[lg] = out
    return out


def push_progress(request_id: str, text: str):
    if not request_id:
        return
    with PROGRESS_LOCK:
        lst = REQUEST_PROGRESS.setdefault(request_id, [])
        lst.append(text)
        if len(lst) > 30:
            del lst[:-30]


def run_chat(
    user_messages: list,
    base_url: str,
    api_key: str,
    model: str,
    request_id: str = "",
    concise: bool = True,
    max_steps: int | None = None,
    lang: str | None = None,
) -> dict:
    # 每次对话动态读取最新 custom_logic 与 runtime_settings，修改后立即生效
    rs = load_runtime_settings()
    db = get_db(lang if lang is not None else rs.get("lang", "zh"))
    lg = db.lang
    if max_steps is None:
        max_steps = rs["single_max_steps"]
    context_window = rs["context_window"]
    messages, _dropped = prepare_messages(
        build_system_prompt(concise=concise, lang=lg),
        user_messages,
        context_window=context_window,
        reserve_tokens=rs["max_output_tokens"],
    )
    tool_trace = []
    tool_skills = {}
    last_passive_path = None
    last_planner_tree_update = None
    turn_budget = context_budget(context_window, rs["max_output_tokens"])
    active_tools = get_tools(lg)
    for step in range(max_steps):
        if request_id and request_id in CANCELLED_REQUESTS:
            CANCELLED_REQUESTS.discard(request_id)
            return {"reply": "", "tool_trace": tool_trace, "cancelled": True}
        tc_mode = "required" if (step == 0 and rs["require_tool_first"]) else "auto"
        messages = shrink_messages_to_budget(messages, turn_budget)
        data = call_chat_api(base_url, api_key, model, messages, active_tools, tool_choice=tc_mode)
        if request_id and request_id in CANCELLED_REQUESTS:
            CANCELLED_REQUESTS.discard(request_id)
            return {"reply": "", "tool_trace": tool_trace, "cancelled": True}
        msg = data["choices"][0]["message"]
        messages.append(msg)
        tool_calls = msg.get("tool_calls")
        if not tool_calls:
            return {
                "reply": msg.get("content", ""),
                "tool_trace": tool_trace,
                "tool_skills": list(tool_skills.values()),
                "passive_path": last_passive_path,
                "planner_tree_update": last_planner_tree_update,
            }
        for tc in tool_calls:
            if request_id and request_id in CANCELLED_REQUESTS:
                CANCELLED_REQUESTS.discard(request_id)
                return {"reply": "", "tool_trace": tool_trace, "cancelled": True}
            fn_name = tc["function"]["name"]
            fn_args = json.loads(tc["function"].get("arguments") or "{}")
            push_progress(request_id, f"[Single Agent] Calling {fn_name}..." if lg == "en" else f"[单 Agent] 调用 {fn_name}…")
            result_str = dispatch_tool(db, fn_name, fn_args, planner_preview=True,
                                       draft=last_planner_tree_update)
            result_obj = json.loads(result_str)
            if fn_name == "shortest_passive_path" and not result_obj.get("error"):
                last_passive_path = result_obj
            if fn_name == "edit_planner_tree" and result_obj.get("ok") and result_obj.get("updated_tree"):
                last_planner_tree_update = result_obj["updated_tree"]
                result_str = json.dumps({k: v for k, v in result_obj.items() if k != "updated_tree"}, ensure_ascii=False)
            # 精简摘要给前端展示
            summary = {}
            if fn_name == "search_mods":
                summary = {
                    "matched_raw_rows": result_obj.get("matched_raw_rows", 0),
                    "grouped_count": result_obj.get("grouped_count", 0),
                }
            elif fn_name == "calc_mod_probability":
                summary = {
                    "pool_mod_count": result_obj.get("pool_mod_count", 0),
                    "total_weight": result_obj.get("total_weight", 0),
                    "combined_probability_pct": result_obj.get("combined_probability_pct"),
                }
            elif fn_name in ("search_uniques", "search_keywords"):
                summary = {
                    "matched_count": result_obj.get("matched_count", 0),
                }
            elif fn_name == "get_planner_tree":
                summary = {
                    "has_tree": result_obj.get("has_tree"),
                    "class": result_obj.get("class"),
                    "ascendancy": result_obj.get("ascendancy"),
                    "points_spent": result_obj.get("points_spent"),
                }
            elif fn_name == "edit_planner_tree":
                summary = {
                    "ok": result_obj.get("ok"),
                    "points_before": result_obj.get("points_before"),
                    "points_after": result_obj.get("points_after"),
                    "points_delta": result_obj.get("points_delta"),
                }
            elif fn_name == "get_skill_detail":
                if result_obj.get("slug") and result_obj.get("name"):
                    tool_skills[result_obj["slug"]] = {
                        "slug": result_obj["slug"],
                        "name": result_obj["name"],
                        "category": result_obj.get("category", ""),
                    }
                summary = {
                    "name": result_obj.get("name"),
                    "level_rows": len((result_obj.get("level_effect") or {}).get("rows") or []),
                    "supported_by": len(result_obj.get("supported_by_names") or []),
                }
            elif fn_name == "rank_skills_by_level":
                top = result_obj.get("top_items") or []
                for it in top:
                    if it.get("slug") and it.get("name"):
                        tool_skills[it["slug"]] = {
                            "slug": it["slug"],
                            "name": it["name"],
                            "category": it.get("category", ""),
                        }
                summary = {
                    "scanned_gems": result_obj.get("scanned_gems", 0),
                    "matched_count": result_obj.get("matched_count", 0),
                    "top1": f"{top[0]['name']} ({top[0]['metric_value']})" if top else "-",
                }
            elif fn_name == "search_skills":
                for it in (result_obj.get("items") or []):
                    if it.get("slug") and it.get("name"):
                        tool_skills[it["slug"]] = {
                            "slug": it["slug"],
                            "name": it["name"],
                            "category": it.get("category", ""),
                        }
                summary = {"matched_count": result_obj.get("matched_count", 0)}
            elif fn_name == "search_mechanism":
                for it in (result_obj.get("skills") or []):
                    if it.get("slug") and it.get("name"):
                        tool_skills[it["slug"]] = {
                            "slug": it["slug"],
                            "name": it["name"],
                            "category": it.get("category", ""),
                        }
                summary = {
                    "unique_matched_count": result_obj.get("unique_matched_count", 0),
                    "mod_matched_count": result_obj.get("mod_matched_count", 0),
                    "skill_matched_count": result_obj.get("skill_matched_count", 0),
                }
            tool_trace.append({"name": fn_name, "args": fn_args, "summary": summary})
            messages.append({
                "role": "tool",
                "tool_call_id": tc["id"],
                "content": clip_tool_result(result_str, context_window, f"工具 {fn_name} 的结果"),
            })
    return {
        "reply": (
            f"（已达单 Agent 最大轮次 {max_steps}（single_max_steps）：模型连续 {max_steps} 步都在调工具，"
            "这是本地轮次上限，不是 API 报错。可在 设置中心 → 检索与返回上限 调大"
            "「单 Agent 最大轮次」，或把问题拆成更小的范围再问。）"
        ),
        "tool_trace": tool_trace,
        "planner_tree_update": last_planner_tree_update,
        "limit_hit": "single_max_steps",
        "limit_value": max_steps,
    }


COMPRESS_MIN_BYTES = 1024  # 小于这个体量的响应压了也省不了几个字节，反而多耗 CPU


def _accepts_gzip(accept_encoding: str) -> bool:
    """解析 Accept-Encoding，正确处理 q=0（明确拒绝）与通配符 *。"""
    for part in (accept_encoding or "").split(","):
        token, _, params = part.strip().partition(";")
        if token.strip().lower() not in ("gzip", "*"):
            continue
        quality = 1.0
        for param in params.split(";"):
            key, _, value = param.partition("=")
            if key.strip().lower() != "q":
                continue
            try:
                quality = float(value)
            except ValueError:
                quality = 0.0
        if quality > 0:
            return True
    return False


def validate_chat_images(messages):
    import base64
    if not isinstance(messages, list):
        raise ValueError('Invalid messages')
    total = 0
    for msg in messages:
        if not isinstance(msg, dict):
            raise ValueError('Invalid message')
        parts = msg.get('content')
        if not isinstance(parts, list):
            continue
        images = 0
        for part in parts:
            if not isinstance(part, dict):
                raise ValueError('Invalid content')
            if part.get('type') == 'text' and isinstance(part.get('text'), str):
                continue
            obj = part.get('image_url')
            url = obj.get('url') if isinstance(obj, dict) else None
            if part.get('type') != 'image_url' or msg.get('role') != 'user' or not isinstance(url, str):
                raise ValueError('Invalid image content')
            mime, _, data = url.partition(',')
            if mime not in ('data:image/jpeg;base64','data:image/png;base64','data:image/webp;base64') or not data:
                raise ValueError('只支持本地图片 / PNG, JPEG or WebP only')
            size = len(base64.b64decode(data, validate=True))
            images += 1
            total += size
            if images > 3 or size > 5*1024*1024 or total > 12*1024*1024:
                raise ValueError('图片超限 / Image limit: 3 per message, 5 MiB each, 12 MiB total')


def parse_vision_request_live(body: dict, lang: str = 'zh') -> dict:
    """Run a dedicated vision-only chat completion and return reviewable text."""
    messages = body.get('messages')
    if not isinstance(messages, list) or not messages:
        raise ValueError('Missing messages')
    validate_chat_images(messages)
    vision_model = (body.get('vision_model') or '').strip()
    model = vision_model or (body.get('model') or '').strip() or os.environ.get('MODEL', 'deepseek-chat')
    main_base_url = (body.get('base_url') or '').strip()
    vision_base_url = (body.get('vision_base_url') or '').strip()
    vision_api_key = (body.get('vision_api_key') or '').strip()
    env_base_url = os.environ.get('BASE_URL', 'https://api.deepseek.com/v1')
    env_api_key = os.environ.get('API_KEY') or os.environ.get('OPENAI_API_KEY', '')

    if vision_base_url:
        base_url = vision_base_url
        same_as_main = bool(main_base_url) and vision_base_url.rstrip('/') == main_base_url.rstrip('/')
        if vision_api_key:
            explicit_key = vision_api_key
        elif same_as_main:
            explicit_key = (body.get('api_key') or '').strip()
        else:
            raise ValueError(
                'Supply a Vision API key for the custom vision base URL.'
                if lang == 'en' else
                '使用独立的视觉服务商地址时，请填写对应的视觉 API Key。'
            )
    else:
        base_url = main_base_url or env_base_url
        explicit_key = vision_api_key or (body.get('api_key') or '').strip()

    api_key = explicit_key or (env_api_key if base_url.rstrip('/') == env_base_url.rstrip('/') else '')
    prompt = (
        'Analyze each supplied image independently. First classify image_type as equipment, character_stats, skills, passive_tree, inventory, other, or unknown. Only equipment images may have affixes. For equipment images, the per-image text field contains only item name, base, level, requirements and granted-skill summary; never repeat modifier lines there. Put every visible modifier in affixes. Non-equipment images use a complete readable transcription in text and affixes: []. Classify equipment view_mode as compact or detailed. Return ONLY JSON: {"images":[{"index":0,"image_type":"equipment|character_stats|skills|passive_tree|inventory|other|unknown","view_mode":"compact|detailed|unknown","text":"equipment heading only, otherwise full transcription","affixes":[{"text":"visible line","section":"fixed|prefix|suffix|unknown","section_label":"exact left label or unknown","right_label":"exact raw label or unknown","raw_marker":"exact marker or empty","observed_color":"exact color or unknown","source":"exact source marker or unknown","fixed_value":true|false|null,"confidence":"high|medium|low"}],"warnings":[]}],"text":"combined transcription; equipment modifiers appear only once","warnings":[]}. Copy labels character-for-character and never infer them from game knowledge. Do not call tools.'
        if lang == 'en' else
        '分别分析每张图片。先判断 image_type：equipment（装备）、character_stats（属性面板）、skills（技能面板）、passive_tree（天赋树）、inventory（背包）、other 或 unknown。只有 equipment 才允许有 affixes。装备图的单图 text 只写名称、底材、等级、需求和装备赋予技能，不能重复词缀；每条词缀放在 affixes。非装备图的 text 才是完整转录，affixes 必须为空。只返回 JSON：{"images":[{"index":0,"image_type":"equipment|character_stats|skills|passive_tree|inventory|other|unknown","view_mode":"compact|detailed|unknown","text":"装备概要（不含词缀）或非装备图完整转录","affixes":[{"text":"可见词缀","section":"fixed|prefix|suffix|unknown","section_label":"左侧原始分区标签","right_label":"右侧原始标签，逐字保留","raw_marker":"原始标记","observed_color":"原始颜色","source":"原始来源","fixed_value":true|false|null,"confidence":"high|medium|low"}],"warnings":[]}],"text":"合并转录；装备词缀只出现一次","warnings":[]}。普通简介图看不到的分区和 T 阶写 unknown；不能猜测。不得调用工具。'
    )
    if lang == 'tw':
        prompt += ' 請逐字保留台服繁體中文裝備名稱及詞綴，勿轉成簡體。'
    content = [{'type': 'text', 'text': prompt}]
    for message in messages:
        if message.get('role') == 'user':
            parts = message.get('content')
            if isinstance(parts, list):
                content.extend(part for part in parts if isinstance(part, dict) and part.get('type') == 'image_url')
    if not any(p.get('type') == 'image_url' for p in content):
        raise ValueError('No images supplied')
    rs = load_runtime_settings()
    max_tokens = rs.get('max_output_tokens') or None
    auth_mode = (body.get('auth_mode') or '').strip()
    use_oauth = (auth_mode == 'chatgpt_oauth') and not vision_base_url and not vision_api_key
    from vision_protocols import VisionRequest, extract_text, send_vision
    protocol = body.get('vision_protocol') or 'openai-chat'
    if not explicit_key and base_url.rstrip('/') != env_base_url.rstrip('/'):
        raise ValueError('Supply the key for the selected provider')
    if len(content) > 4:
        raise ValueError('Maximum 3 images per request')
    if use_oauth:
        from chatgpt_oauth import SIWC_SENTINEL
        if body.get('api_key') != SIWC_SENTINEL:
            raise ValueError('Vision parsing through ChatGPT OAuth is not supported; choose a vision-capable API-key provider.')
        if protocol not in ('openai-chat', 'openai-responses'):
            raise ValueError('ChatGPT OAuth uses OpenAI Responses only.')
        response = call_chat_api(base_url, SIWC_SENTINEL, model, [{'role':'user','content':content}], tools=None,
                                 temperature=None, max_tokens=max_tokens, timeout=rs['request_timeout_sec'])
    else:
        if not api_key:
            raise ValueError('Select a provider and enter its API key in Models & API settings.')
        if protocol != 'openai-chat':
            request = VisionRequest(prompt, tuple(x['image_url']['url'] for x in content[1:]), model, max_tokens=max_tokens)
            response = send_vision(protocol, request, base_url, api_key, rs['request_timeout_sec'])
        else:
            response = call_chat_api(base_url, api_key, model, [{'role':'user','content':content}], tools=None,
                                     temperature=None, max_tokens=max_tokens, timeout=rs['request_timeout_sec'])
    text = extract_text('openai-chat' if use_oauth else protocol, response).strip()
    if not text:
        raise RuntimeError('Vision model returned an empty response.')
    structured = normalize_vision_result(text)
    return {'analysis': structured['text'], 'structured': structured, 'model': model, 'provider': 'chatgpt_oauth' if use_oauth else protocol, 'editable': True}


_AFFIX_EN_STOPWORDS = frozenset({'to', 'of', 'in', 'on', 'by', 'the', 'a', 'an', 'with', 'and', 'for', 'per', 'from', 'at'})


def _extract_affix_keywords(text: str) -> list[str]:
    """Strip rolled numbers/punctuation from an OCR affix line so it can match range templates."""
    cleaned = re.sub(r'[+\-]?\s*\d+(?:\.\d+)?\s*%?', ' ', text)
    cleaned = re.sub(r'[()\[\]{}（）【】,:;，。：；/+%–—~]+', ' ', cleaned)
    tokens: list[str] = []
    for tok in cleaned.split():
        low = tok.lower()
        if low in _AFFIX_EN_STOPWORDS:
            continue
        if len(tok) == 1 and tok.isascii():
            continue
        if tok not in tokens:
            tokens.append(tok)
    return tokens


def match_vision_affixes(structured: dict, lang: str = 'zh') -> dict:
    """Add local mod candidates to equipment rows without changing OCR evidence."""
    db = get_db(lang)
    for image in structured.get('images', []) if isinstance(structured, dict) else []:
        if image.get('image_type') != 'equipment':
            continue
        for row in image.get('affixes', []):
            text = row.get('text', '').strip()
            if not text:
                continue
            try:
                kws = _extract_affix_keywords(text)
                items = []
                if kws:
                    result = db.search_mods(keywords=kws, limit=5)
                    items = result.get('results', result.get('items', []))[:5]
                    if not items and len(kws) > 1:
                        fallback = sorted(kws, key=len, reverse=True)[:2]
                        result = db.search_mods(keywords=fallback, limit=5)
                        items = result.get('results', result.get('items', []))[:5]
                    if not items and len(kws) > 1:
                        longest = max(kws, key=len)
                        if len(longest) >= 2:
                            result = db.search_mods(keywords=[longest], limit=5)
                            items = result.get('results', result.get('items', []))[:5]
                row['local_candidates'] = items
            except Exception:
                row['local_candidates'] = []
    return structured


def _format_vision_error(exc: Exception, lang: str = 'zh') -> tuple[int, str]:
    """Return a safe, actionable (status_code, message) pair for vision failures."""
    is_en = lang == 'en'
    if isinstance(exc, urllib.error.HTTPError):
        detail = ''
        try:
            raw = exc.read(1024).decode('utf-8', errors='replace').strip()
            try:
                parsed = json.loads(raw)
                err_obj = parsed.get('error')
                if isinstance(err_obj, dict):
                    detail = str(err_obj.get('message') or err_obj.get('type') or '').strip()
                elif isinstance(err_obj, str):
                    detail = err_obj.strip()
                elif isinstance(parsed.get('message'), str):
                    detail = parsed['message'].strip()
            except Exception:
                detail = raw
        except Exception:
            detail = ''
        detail = ' '.join(detail.split())[:260]
        if is_en:
            msg = f"Vision API returned HTTP {exc.code}" + (f": {detail}" if detail else ". Check vision protocol, model, permissions and endpoint.")
        else:
            msg = f"视觉接口返回 HTTP {exc.code}" + (f"：{detail}" if detail else "，请检查视觉协议、模型、权限和服务商地址。")
        return 502, msg
    if isinstance(exc, (TimeoutError,)):
        return 504, ("Vision model timed out. Try a faster vision model or increase request timeout."
                     if is_en else "视觉模型响应超时，可更换更快的视觉模型或在设置中调大请求超时。")
    if isinstance(exc, urllib.error.URLError):
        reason = str(exc.reason)[:200]
        return 502, (f"Cannot reach vision endpoint: {reason}" if is_en else f"无法连接视觉服务商：{reason}")
    if isinstance(exc, RuntimeError):
        detail = ' '.join(str(exc).split())[:320]
        if detail:
            return 502, detail
    return 502, ("Check vision protocol, model, permissions and endpoint."
                 if is_en else "请检查视觉协议、模型、权限和服务商地址。")


def normalize_vision_result(raw: str) -> dict:
    candidate = raw.strip()
    if candidate.startswith('```'):
        candidate = candidate.split('\n', 1)[1] if '\n' in candidate else candidate
        candidate = candidate.rsplit('```', 1)[0].strip()
    try:
        data = json.loads(candidate)
    except (json.JSONDecodeError, TypeError):
        return {'text': raw.strip(), 'affixes': [], 'skills': [], 'warnings': ['模型未返回结构化 JSON；T 阶和颜色未确认。']}
    if not isinstance(data, dict):
        return {'text': raw.strip(), 'affixes': [], 'skills': [], 'warnings': ['结构化结果不是对象。']}
    def clean_row(item):
        if not isinstance(item, dict) or not isinstance(item.get('text'), str):
            return None
        raw_label = item.get('right_label', item.get('tier', 'unknown'))
        row = {k: item.get(k) for k in ('text', 'section', 'section_label', 'right_label', 'raw_marker', 'observed_color', 'source', 'fixed_value', 'confidence')}
        row['right_label'] = raw_label if isinstance(raw_label, str) and raw_label else 'unknown'
        row['raw_marker'] = row['raw_marker'] if isinstance(row['raw_marker'], str) else ''
        row['observed_color'] = row['observed_color'] if isinstance(row['observed_color'], str) and row['observed_color'] else 'unknown'
        row['source'] = row['source'] if isinstance(row['source'], str) and row['source'] else 'unknown'
        row['tier'] = row['right_label'] if row['right_label'].upper().startswith('T') and row['right_label'][1:].isdigit() else None
        row['fixed_value'] = row['fixed_value'] if isinstance(row['fixed_value'], bool) else None
        row['confidence'] = row['confidence'] if row['confidence'] in {'high', 'medium', 'low'} else 'low'
        return row
    rows = []
    for item in data.get('affixes', []) if isinstance(data.get('affixes'), list) else []:
        row = clean_row(item)
        if row: rows.append(row)
    raw_images = data.get('images') if isinstance(data.get('images'), list) else [data]
    images = []
    for idx, image in enumerate(raw_images):
        if not isinstance(image, dict):
            continue
        image_type = image.get('image_type') if image.get('image_type') in {'equipment','character_stats','skills','passive_tree','inventory','other','unknown'} else ('equipment' if image.get('affixes') else 'unknown')
        mode = image.get('view_mode') if image.get('view_mode') in {'compact', 'detailed'} else 'unknown'
        image_rows = []
        source_rows = image.get('affixes', []) if image_type == 'equipment' else []
        for row in source_rows:
            cleaned = clean_row(row)
            if cleaned: image_rows.append(cleaned)
        image['index'] = image.get('index', idx)
        image['image_type'] = image_type
        image['view_mode'] = mode
        image['affixes'] = image_rows
        image['text'] = image.get('text') if isinstance(image.get('text'), str) else ''
        images.append(image)
    rows = [row for image in images if image['image_type'] == 'equipment' for row in image.get('affixes', [])]
    for row in rows:
        section = row.get('section')
        row['section'] = section if isinstance(section, str) and section else 'unknown'
        row['section_label'] = row.get('section_label') if isinstance(row.get('section_label'), str) and row.get('section_label') else 'unknown'
    return {'view_mode': data.get('view_mode', 'unknown'), 'image_type': data.get('image_type', 'unknown'), 'images': images, 'text': data.get('text') if isinstance(data.get('text'), str) else '\n'.join(x['text'] for x in images if x['text']) or raw.strip(), 'affixes': rows, 'skills': data.get('skills', []) if isinstance(data.get('skills'), list) else [], 'warnings': [x for x in data.get('warnings', []) if isinstance(x, str)][:20]}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        # A desktop shortcut launched by pythonw may have no stderr.
        if sys.stderr is not None:
            try:
                sys.stderr.write(f"[WebUI] {self.address_string()} - {fmt % args}\n")
            except (OSError, ValueError):
                pass

    def _send_body(
        self,
        body: bytes,
        content_type: str,
        status: int = 200,
    ):
        """统一出口：按客户端能力选择 gzip，并保证 Content-Length 与实际字节数一致。"""
        if len(body) >= COMPRESS_MIN_BYTES and _accepts_gzip(self.headers.get("Accept-Encoding", "")):
            body = gzip.compress(body, compresslevel=6)
            compressed = True
        else:
            compressed = False
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        # 本地图鉴数据更新频繁，禁止浏览器启发式缓存，避免刷新后仍读到旧数据
        self.send_header("Cache-Control", "no-store, must-revalidate")
        if compressed:
            self.send_header("Content-Encoding", "gzip")
        # 同一 URL 可能返回压缩或未压缩两种表示，必须声明，避免被缓存串味
        self.send_header("Vary", "Accept-Encoding")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _send_json(self, obj: dict, status: int = 200):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self._send_body(body, "application/json; charset=utf-8", status)

    def _read_json(self) -> dict:
        length = int(self.headers.get("Content-Length", "0"))
        if self.path.partition('?')[0] == '/api/build/import' and length > 18 * 1024 * 1024:
            raise ValueError('Build import exceeds 18 MiB / 构筑导入请求超过 18 MiB')
        if self.path.partition('?')[0] in ('/api/chat', '/api/vision/parse') and length > 18 * 1024 * 1024:
            raise ValueError('Chat request exceeds 18 MiB')
        raw = self.rfile.read(length) if length > 0 else b"{}"
        return json.loads(raw.decode("utf-8"))

    def do_GET(self):
        if self.path == "/api/instance":
            return self._send_json({"boot": runtime.BOOT_ID, "version": START_VERSION,
                                    "port": self.server.server_port})
        if self.path == "/api/update_status":
            with UPDATE_LOCK:
                state = dict(UPDATE_STATE)
            return self._send_json(dict(state, boot=runtime.BOOT_ID, version=START_VERSION))
        self._dispatch(self._get)

    def do_POST(self):
        self._dispatch(self._post)

    def _dispatch(self, handler):
        global ACTIVE_REQUESTS
        with REQUESTS:
            paused = MAINTENANCE
            if not paused:
                ACTIVE_REQUESTS += 1
        if paused:
            return self._send_json({"error": "正在安装更新，请稍候。"}, 503)
        try:
            return handler()
        except (ValueError, OSError) as exc:
            if self.path.partition('?')[0].startswith('/api/builds') and not isinstance(exc, ConnectionError):
                return self._send_json({'error': 'Card store unavailable / 卡片库不可用，请检查目录与备份'}, 503)
            raise
        finally:
            with REQUESTS:
                ACTIVE_REQUESTS -= 1
                REQUESTS.notify_all()

    def _get(self):
        path_only, _, query_str = self.path.partition("?")
        if path_only in FRONTEND:
            return self._send_body(*FRONTEND[path_only])
        query = urllib.parse.parse_qs(query_str)
        req_lang = (query.get("lang", [""])[0] or "").strip() or None
        db = get_db(req_lang)
        lang = db.lang

        if path_only in ("/", "/index.html"):
            self._send_body(START_HTML, "text/html; charset=utf-8")
        elif path_only == "/api/slug_map":
            from agent_demo import catalog_aliases
            self._send_json(catalog_aliases())
        elif path_only == "/api/config":
            env_key = os.environ.get("API_KEY") or os.environ.get("OPENAI_API_KEY", "")
            self._send_json({
                "version": START_VERSION,
                "disk_version": get_local_version(),
                "boot": runtime.BOOT_ID,
                "port": self.server.server_port,
                "lang": lang,
                "available_langs": available_langs(),
                "default_base_url": os.environ.get("BASE_URL") or os.environ.get("OPENAI_BASE_URL", "https://api.deepseek.com/v1"),
                "default_model": os.environ.get("MODEL", "deepseek-chat"),
                "has_env_key": bool(env_key),
                "stats": {
                    "total_records": len(db.mods),
                    "category_count": len(db.categories),
                    "categories": db.categories,
                    "sources": db.sources,
                    "unique_count": len(db.uniques),
                    "unique_tabs": db.unique_tabs,
                    "unique_classes": db.unique_classes,
                    "unique_custom_tags": db.all_custom_unique_tags(),
                    "skill_count": len(db.skills),
                    "keyword_count": len(db.keywords),
                    "passive_count": len(db.passive_valid_list),
                    "anoint_count": len(db.anoints),
                    "base_count": len(db.bases),
                    "base_groups": db.base_groups,
                    "base_categories": db.base_categories,
                    "vaal_enchant_count": len(db.vaal_enchants),
                    "crafting_count": len(db.crafting),
                    "monster_mod_count": len(db.monster_mods),
                    "boss_count": len(db.bosses),
                    "socketable_count": len(db.socketables),
                    "atlas_count": len(db.atlas_tree),
                    "monster_stat_count": len(db.monster_stats),
                    "spectre_count": len(db.spectres),
                    "catalyst_count": len(db.catalysts),
                    "quest_reward_count": len(db.quest_rewards),
                    "waystone_count": len(db.waystones),
                    "game_constant_count": len(db.game_constants),
                },
                "unique_index": [
                    {"name": u.get("name", ""), "slug": u.get("slug", ""), "item_class": u.get("item_class", "")}
                    for u in db.uniques
                    if u.get("name") and u.get("slug")
                ],
                "skill_index": [
                    {"name": s.get("name", ""), "slug": s.get("slug", ""), "category": s.get("category", "")}
                    for s in db.skills
                    if s.get("name") and s.get("slug")
                ],
                "base_index": [
                    {"name": b.get("name", ""), "slug": b.get("slug", ""), "category": b.get("category", "")}
                    for b in db.bases
                    if b.get("name") and len(b.get("name", "")) >= 3
                ],
                "passive_index": get_passive_index(lang),
            })
        elif path_only == "/api/hover_data":
            # 首屏只需要关键词（~0.5MB）；全量技能悬浮数据（~4MB）对当前 UI 无用，
            # 改为按需拉取：?scope=keywords|skills|all，或 ?scope=skill&slug=xxx 取单个。
            scope = (query.get("scope", ["keywords"])[0] or "keywords").strip().lower()
            payload: dict = {}

            if scope in ("keywords", "all"):
                payload["keywords"] = {
                    alias: {"name": kw["name"], "description": kw["description"]}
                    for alias, kw in db.keywords_by_alias.items()
                }
            if scope in ("skills", "all"):
                skills_map = {}
                for s in db.skills:
                    icon_f = s.get("icon_file") or ""
                    item = dict(s)
                    item["icon_web_path"] = f"/skill-icons/{Path(icon_f).name}" if icon_f else ""
                    skills_map[s["slug"]] = item
                payload["skills"] = skills_map
            if scope == "skill":
                slug = (query.get("slug", [""])[0] or "").strip()
                skill = db.skills_by_slug.get(slug)
                if not skill:
                    self._send_json({"error": f"未找到技能: {slug}"}, 404)
                    return
                icon_f = skill.get("icon_file") or ""
                item = dict(skill)
                item["icon_web_path"] = f"/skill-icons/{Path(icon_f).name}" if icon_f else ""
                payload["skill"] = item

            self._send_json(payload)
        elif self.path == "/api/settings":
            self._send_json({
                "settings": load_runtime_settings(),
                "defaults": DEFAULT_RUNTIME_SETTINGS,
            })
        elif self.path == "/api/update_check":
            if START_VERSION != get_local_version():
                self._send_json({"ok": False, "error": "当前运行版本与磁盘不一致，请先重启 P2F。"})
            else:
                self._send_json(dict(check_for_update(), boot=runtime.BOOT_ID))
        elif self.path.startswith("/api/chat_progress/"):
            req_id = urllib.parse.unquote(self.path[len("/api/chat_progress/"):]).strip("/")
            with PROGRESS_LOCK:
                steps = list(REQUEST_PROGRESS.get(req_id, []))
            self._send_json({"steps": steps})
        elif path_only == "/api/crafting":
            items = []
            for c in db.crafting:
                obj = dict(c)
                img_f = c.get("image_file") or ""
                if img_f and (CRAFTING_IMG_DIR / Path(img_f).name).exists():
                    obj["icon_web_path"] = f"/crafting-images/{Path(img_f).name}"
                else:
                    obj["icon_web_path"] = c.get("image_url") or ""
                items.append(obj)
            self._send_json({"total": len(items), "categories": db.crafting_categories, "items": items})
        elif path_only == "/api/monster_mods":
            self._send_json({
                "total": len(db.monster_mods),
                "types": db.monster_mod_types,
                "items": db.monster_mods,
            })
        elif path_only == "/api/bosses":
            self._send_json({
                "total": len(db.bosses),
                "categories": db.boss_categories,
                "items": db.bosses,
            })
        elif path_only == "/api/socketables":
            self._send_json({
                "total": len(db.socketables),
                "items": db.socketables,
            })
        elif path_only == "/api/atlas_tree":
            self._send_json({
                "total": len(db.atlas_tree),
                "items": db.atlas_tree,
            })
        elif path_only == "/api/monster_stats":
            self._send_json({
                "total": len(db.monster_stats),
                "items": db.monster_stats,
            })
        elif path_only == "/api/spectres":
            self._send_json({
                "total": len(db.spectres),
                "items": db.spectres,
            })
        elif path_only == "/api/catalysts":
            self._send_json({
                "total": len(db.catalysts),
                "items": db.catalysts,
            })
        elif path_only == "/api/quest_rewards":
            self._send_json({
                "total": len(db.quest_rewards),
                "items": db.quest_rewards,
            })
        elif path_only == "/api/waystones":
            self._send_json({
                "total": len(db.waystones),
                "items": db.waystones,
            })
        elif path_only == "/api/game_constants":
            self._send_json({
                "total": len(db.game_constants),
                "items": db.game_constants,
            })
        elif self.path.startswith("/crafting-images/"):
            fname = Path(urllib.parse.unquote(self.path[len("/crafting-images/"):])).name
            img_path = CRAFTING_IMG_DIR / fname
            if not img_path.exists() or not img_path.is_file():
                self.send_error(404)
                return
            data = img_path.read_bytes()
            ctype, _ = mimetypes.guess_type(str(img_path))
            self.send_response(200)
            self.send_header("Content-Type", ctype or "image/webp")
            self.send_header("Cache-Control", "public, max-age=86400")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
        elif path_only == "/api/anoints":
            emos = []
            for e in db.emotions:
                obj = dict(e)
                obj["icon_web_path"] = f"/emotion-images/{Path(e['icon_file']).name}" if e.get("icon_file") else ""
                emos.append(obj)
            self._send_json({"emotions": emos, "anoints": db.anoints})
        elif self.path.startswith("/emotion-images/"):
            fname = Path(urllib.parse.unquote(self.path[len("/emotion-images/"):])).name
            img_path = EMO_IMG_DIR / fname
            if not img_path.exists() or not img_path.is_file():
                self.send_error(404)
                return
            data = img_path.read_bytes()
            ctype, _ = mimetypes.guess_type(str(img_path))
            self.send_response(200)
            self.send_header("Content-Type", ctype or "image/webp")
            self.send_header("Cache-Control", "public, max-age=86400")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
        elif path_only == "/api/ascendancies":
            items = []
            for a in db.ascendancies:
                obj = dict(a)
                obj["icon_web_path"] = f"/ascendancy-images/{Path(a['icon_file']).name}" if a.get("icon_file") else ""
                obj["base_icon_web_path"] = f"/ascendancy-images/{Path(a['base_icon_file']).name}" if a.get("base_icon_file") else ""
                obj["art_web_path"] = f"/ascendancy-images/{Path(a['art_file']).name}" if a.get("art_file") else ""
                items.append(obj)
            self._send_json({"total": len(items), "items": items})
        elif self.path.startswith("/ascendancy-images/"):
            fname = Path(urllib.parse.unquote(self.path[len("/ascendancy-images/"):])).name
            img_path = ASC_IMG_DIR / fname
            if not img_path.exists() or not img_path.is_file():
                self.send_error(404)
                return
            data = img_path.read_bytes()
            ctype, _ = mimetypes.guess_type(str(img_path))
            self.send_response(200)
            self.send_header("Content-Type", ctype or "image/webp")
            self.send_header("Cache-Control", "public, max-age=86400")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
        elif path_only == "/api/builds":
            from build_diagnosis import list_saved_builds
            items = list_saved_builds(db=db)
            self._send_json({"total": len(items), "items": items})
        elif path_only == "/api/builds/squire":
            self._send_json({"error": "Squire gear editing is available on the latest card view."}, 404)
        elif path_only.startswith("/api/builds/"):
            from build_diagnosis import get_saved_build
            from build_affixes import decorate
            bid = urllib.parse.unquote(path_only[len("/api/builds/"):]).strip("/")
            rec = get_saved_build(bid, db=db)
            if not rec:
                self._send_json({"error": f"Local BD card not found: {bid}" if lang == "en" else f"未找到本地 BD 卡片: {bid}"}, 404)
            else:
                self._send_json(decorate(rec, lang))
        elif path_only == "/api/passive_graph":
            self._send_json(get_passive_payload(lang))
        elif path_only == "/api/timeless/meta":
            self._send_json(get_timeless_payload(lang))
        elif self.path == "/api/passive_atlas":
            # 图标/边框图集索引（Art 路径 → webp 裁切矩形），节流后与图一起进浏览器缓存
            self._send_json(PASSIVE_ATLAS)
        elif self.path.startswith("/passive-assets/"):
            fname = Path(urllib.parse.unquote(self.path[len("/passive-assets/"):])).name
            asset_path = PASSIVE_ASSET_DIR / fname
            if not asset_path.exists() or not asset_path.is_file():
                self.send_error(404)
                return
            data = asset_path.read_bytes()
            ctype, _ = mimetypes.guess_type(str(asset_path))
            self.send_response(200)
            self.send_header("Content-Type", ctype or "image/webp")
            self.send_header("Cache-Control", "public, max-age=604800")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
        elif path_only.startswith("/api/unique/"):
            slug = urllib.parse.unquote(path_only[len("/api/unique/"):]).strip("/")
            item = db.get_unique_by_slug(slug)
            if not item:
                self._send_json({"error": f"未找到暗金: {slug}"}, 404)
            else:
                self._send_json({**item, "card": db.unique_cards.get(item["slug"])})
        elif path_only.startswith("/api/skill/"):
            slug = urllib.parse.unquote(path_only[len("/api/skill/"):]).strip("/")
            item = db.get_skill_detail(slug)
            if not item:
                self._send_json({"error": f"未找到技能: {slug}"}, 404)
            else:
                self._send_json(item)
        elif self.path.startswith("/unique-images/"):
            fname = Path(urllib.parse.unquote(self.path[len("/unique-images/"):])).name
            img_path = UNIQUE_IMG_DIR / fname
            if not img_path.exists() or not img_path.is_file():
                self.send_error(404)
                return
            data = img_path.read_bytes()
            ctype, _ = mimetypes.guess_type(str(img_path))
            self.send_response(200)
            self.send_header("Content-Type", ctype or "image/webp")
            self.send_header("Cache-Control", "public, max-age=86400")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
        elif path_only.startswith("/assets/"):
            fname = Path(urllib.parse.unquote(path_only[len("/assets/"):])).name
            img_path = ROOT / "assets" / fname
            if not img_path.exists() or not img_path.is_file():
                self.send_error(404)
                return
            data = img_path.read_bytes()
            ext = img_path.suffix.lower()
            ctype = {
                ".js": "text/javascript; charset=utf-8",
                ".css": "text/css; charset=utf-8",
            }.get(ext) or mimetypes.guess_type(str(img_path))[0]
            self.send_response(200)
            self.send_header("Content-Type", ctype or "application/octet-stream")
            self.send_header("Cache-Control", "no-store" if ext in (".js", ".css") else "public, max-age=86400")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
        elif self.path.startswith("/base-images/"):
            fname = Path(urllib.parse.unquote(self.path[len("/base-images/"):])).name
            img_path = BASE_IMG_DIR / fname
            if not img_path.exists() or not img_path.is_file():
                self.send_error(404)
                return
            data = img_path.read_bytes()
            ctype, _ = mimetypes.guess_type(str(img_path))
            self.send_response(200)
            self.send_header("Content-Type", ctype or "image/webp")
            self.send_header("Cache-Control", "public, max-age=86400")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
        elif self.path.startswith("/skill-icons/"):
            fname = Path(urllib.parse.unquote(self.path[len("/skill-icons/"):])).name
            img_path = SKILL_ICON_DIR / fname
            if not img_path.exists() or not img_path.is_file():
                self.send_error(404)
                return
            data = img_path.read_bytes()
            ctype, _ = mimetypes.guess_type(str(img_path))
            self.send_response(200)
            self.send_header("Content-Type", ctype or "image/webp")
            self.send_header("Cache-Control", "public, max-age=86400")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
        elif self.path == "/api/settings":
            try:
                if body.get("reset"):
                    saved = save_runtime_settings(DEFAULT_RUNTIME_SETTINGS)
                else:
                    saved = save_runtime_settings(body.get("settings") or body)
                self._send_json({"ok": True, "settings": saved})
            except Exception as e:
                self._send_json({"error": str(e)}, 500)

        elif path_only == "/api/timeless/inspect":
            try:
                import timeless_jewel

                res = timeless_jewel.inspect_seed(
                    jewel_type=int(body.get("jewelType") or 7),
                    seed=int(body.get("seed") or 0),
                    socket_id=int(body.get("socketId") or 0),
                    conqueror=str(body.get("conqueror") or ""),
                    override1=str(body.get("override1") or ""),
                    override2=str(body.get("override2") or ""),
                    lang=lang,
                    db=db,
                )
                self._send_json(res)
            except ValueError as e:
                self._send_json({"error": str(e)}, 400)
            except Exception as e:
                self._send_json({"error": str(e)}, 500)

        elif path_only == "/api/timeless/trade_url":
            try:
                import timeless_jewel

                raw_seeds = body.get("seeds")
                if not isinstance(raw_seeds, list):
                    raw_seeds = [body.get("seed")] if body.get("seed") is not None else []
                batches = timeless_jewel.build_trade_batches(
                    jewel_type=int(body.get("jewelType") or 7),
                    seeds=[int(s) for s in raw_seeds if str(s).strip().isdigit()],
                    conqueror=str(body.get("conqueror") or ""),
                    league=str(body.get("league") or ""),
                    buyout_only=bool(body.get("buyoutOnly", True)),
                    batch_size=int(body.get("batchSize") or 4),
                    server=str(body.get("server") or "intl"),
                )
                if not batches:
                    self._send_json({"error": "No valid seeds provided"}, 400)
                    return
                self._send_json({"batches": batches, "url": batches[0]["url"]})
            except ValueError as e:
                self._send_json({"error": str(e)}, 400)
            except Exception as e:
                self._send_json({"error": str(e)}, 500)

        elif path_only == "/api/custom_logic":
            logic_path = CUSTOM_LOGIC_EN_PATH if lang == "en" else CUSTOM_LOGIC_PATH
            content = logic_path.read_text(encoding="utf-8") if logic_path.exists() else ""
            self._send_json({
                "content": content,
                "path": str(logic_path),
                "lang": lang,
            })
        elif self.path == "/api/oauth/chatgpt/status":
            from chatgpt_oauth import get_oauth_status
            self._send_json(get_oauth_status())
        else:
            self.send_error(404)

    def _post(self):
        global UPDATE_WORKER
        if self.path == '/api/builds/editor':
            from pob_card_edit import Conflict, execute
            host = self.headers.get('Host')
            if (self.client_address[0] != '127.0.0.1'
                    or host not in (f'127.0.0.1:{self.server.server_port}', f'localhost:{self.server.server_port}')
                    or self.headers.get('Origin') != f'http://{host}'
                    or self.headers.get_content_type() != 'application/json'):
                return self._send_json({'error': 'Local page only / 仅限本机页面'}, 403)
            lang = 'zh'
            try:
                if not 0 < int(self.headers.get('Content-Length', '0')) <= 512 * 1024:
                    raise ValueError('Invalid edit size / 编辑请求大小无效')
                body = self._read_json()
                if not isinstance(body, dict) or body.get('lang') not in ('zh', 'en', 'tw'):
                    raise ValueError('Invalid edit / 编辑请求无效')
                lang = body['lang']
                result = execute(body, get_db(lang))
            except Conflict as exc:
                return self._send_json({'error': str(exc)}, 409)
            except (ValueError, TypeError, RecursionError, OverflowError) as exc:
                parts = str(exc).split(' / ', 1)
                error = parts[0 if lang == 'en' else 1] if len(parts) == 2 else 'Invalid edit / 编辑请求无效'
                return self._send_json({'error': error}, 400)
            return self._send_json(result)
        if self.path == "/api/update_apply":
            host = self.headers.get("Host")
            allowed = {f"{name}:{self.server.server_port}" for name in ("127.0.0.1", "localhost")}
            if (self.client_address[0] != "127.0.0.1" or host not in allowed
                    or self.headers.get("Origin") != f"http://{host}"
                    or self.headers.get_content_type() != "application/json"):
                return self._send_json({"ok": False, "error": "请在本机 P2F 页面更新。"}, 403)
            try:
                if not 0 < int(self.headers.get("Content-Length", "0")) <= 1024:
                    raise ValueError()
                body = self._read_json()
                if (not isinstance(body, dict) or set(body) != {"boot", "version"}
                        or not isinstance(body["version"], str) or body["boot"] != runtime.BOOT_ID
                        or START_VERSION != get_local_version()):
                    raise ValueError()
            except (ValueError, TypeError):
                return self._send_json({"ok": False, "error": "页面或版本信息已变化，请刷新后重试。"}, 409)
            with UPDATE_LOCK:
                if UPDATE_STATE["running"]:
                    return self._send_json({"ok": False, "error": "正在更新中，请稍候…"}, 409)
                job = os.urandom(16).hex()
                UPDATE_STATE.update(job=job, running=True, status="准备更新…", error="", done=False, result=None)
                try:
                    UPDATE_WORKER = threading.Thread(target=_run_update, args=(self.server, job, body["version"]))
                    UPDATE_WORKER.start()
                except RuntimeError as exc:
                    UPDATE_STATE.update(running=False, error=str(exc))
                    return self._send_json({"ok": False, "error": str(exc)}, 500)
            return self._send_json({"ok": True, "started": True, "job": job}, 202)

        if self.path.partition('?')[0] == '/api/vision/parse':
            origin = self.headers.get('Origin')
            allowed = {f'http://{host}:{self.server.server_port}' for host in ('127.0.0.1','localhost')}
            if (origin and origin not in allowed) or self.headers.get_content_type() != 'application/json':
                return self._send_json({'error':'Local requests only'}, 403)
        try:
            body = self._read_json()
        except Exception as e:
            self._send_json({"error": f"请求体解析失败: {e}"}, 400)
            return

        path_only, _, query_str = self.path.partition("?")
        query = urllib.parse.parse_qs(query_str)
        req_lang = (body.get("lang") or (query.get("lang", [""])[0] or "")).strip() or None
        db = get_db(req_lang)
        lang = db.lang

        if path_only == "/api/vision/parse":
            try:
                if (body.get("auth_mode") or "").strip() == "chatgpt_oauth" and not (body.get("vision_base_url") or "").strip() and not (body.get("vision_api_key") or "").strip():
                    from chatgpt_oauth import is_logged_in
                    if not is_logged_in():
                        raise ValueError(
                            "Not signed in to ChatGPT. Open Settings -> Models & API and click Sign in with ChatGPT."
                            if lang == "en"
                            else "尚未登录 ChatGPT，请先在左下角「设置中心 → 模型与 API」点击 Sign in with ChatGPT 登录"
                        )
                result = parse_vision_request_live(body, lang)
                result['structured'] = match_vision_affixes(result.get('structured') or {}, lang)
                self._send_json(result)
            except ValueError as exc:
                self._send_json({"error": str(exc)}, 400)
            except Exception as exc:
                status, msg = _format_vision_error(exc, lang)
                self._send_json({"error": msg}, status)
            return

        if path_only == "/api/build/import":
            try:
                from build_diagnosis import import_build_for_diagnosis
                from build_affixes import decorate
                raw_input = body.get("input") or body.get("url") or ""
                if not isinstance(raw_input, str):
                    raise ValueError("Expected build text / 请提供构筑文本")
                goal = (body.get("goal") or "").strip()
                save = body.get("save", True) is not False
                result = import_build_for_diagnosis(raw_input, db, goal=goal, save=save)
                self._send_json(decorate(result, lang))
            except ValueError as exc:
                self._send_json({"error": str(exc)}, 400)
            except Exception as exc:
                prefix = "Build import failed" if lang == "en" else "角色解析失败"
                self._send_json({"error": f"{prefix}: {exc}"}, 502)
            return

        if path_only == "/api/builds/delete":
            from build_diagnosis import delete_saved_build
            bid = (body.get("id") or "").strip()
            ok = delete_saved_build(bid) if bid else False
            self._send_json({"ok": ok, "id": bid})
            return

        if path_only == "/api/builds/squire":
            from build_diagnosis import update_squire_gear
            origin = self.headers.get("Origin")
            if self.headers.get_content_type() != "application/json" or (origin and origin not in {
                f"http://{host}:{self.server.server_port}" for host in ("127.0.0.1", "localhost")
            }):
                self._send_json({"error": "Local requests only"}, 403)
                return
            try:
                if update_squire_gear(body.get("id"), body.get("text")):
                    self._send_json({"ok": True})
                else:
                    self._send_json({"error": "Knight card not found"}, 404)
            except (ValueError, OSError) as exc:
                self._send_json({"error": str(exc)}, 400)
            return

        if path_only == "/api/builds/note":
            from build_diagnosis import update_build_note
            bid = (body.get("id") or "").strip()
            note = body.get("note") if isinstance(body.get("note"), str) else ""
            if not bid:
                self._send_json({"error": "缺少卡片 id"}, 400)
                return
            updated = update_build_note(bid, note)
            if not updated:
                self._send_json({"error": "未找到该本地 BD 卡片"}, 404)
                return
            self._send_json({"ok": True, "item": updated})
            return

        if path_only == "/api/tree/state":
            from build_diagnosis import save_live_planner_tree
            saved = save_live_planner_tree(body if isinstance(body, dict) else {})
            self._send_json({"ok": True, "points": len(saved.get("passives") or [])})
            return

        if path_only == "/api/chat":
            from chatgpt_oauth import SIWC_SENTINEL, is_logged_in

            auth_mode = (body.get("auth_mode") or "").strip()
            api_key = (body.get("api_key") or "").strip() or os.environ.get("API_KEY") or os.environ.get("OPENAI_API_KEY", "")
            base_url = (body.get("base_url") or "").strip() or os.environ.get("BASE_URL", "https://api.deepseek.com/v1")
            model = (body.get("model") or "").strip() or os.environ.get("MODEL", "deepseek-chat")
            request_id = (body.get("request_id") or "").strip()
            mode = (body.get("mode") or "auto").strip()
            fast_model = (body.get("fast_model") or "").strip()
            concise = body.get("concise", True) is not False
            user_messages = body.get("messages") or []
            attached_build_ids = body.get("attached_build_ids") or []
            attached_trees = body.get("attached_trees") or []
            try:
                validate_chat_images(user_messages)
            except (TypeError, ValueError, AttributeError) as exc:
                self._send_json({'error': str(exc)}, 400)
                return
            if attached_build_ids or any(isinstance(m, dict) and m.get("build_ids") for m in user_messages):
                from build_diagnosis import inject_builds_into_messages
                user_messages = inject_builds_into_messages(
                    user_messages,
                    db=db,
                    lang=lang,
                    fallback_build_ids=attached_build_ids if isinstance(attached_build_ids, list) else [],
                )
            if attached_trees or any(isinstance(m, dict) and m.get("attached_trees") for m in user_messages):
                from build_diagnosis import inject_trees_into_messages
                user_messages = inject_trees_into_messages(
                    user_messages,
                    db=db,
                    lang=lang,
                    fallback_trees=attached_trees if isinstance(attached_trees, list) else [],
                )
            if auth_mode == "chatgpt_oauth" or api_key == SIWC_SENTINEL:
                if not is_logged_in():
                    err_msg = (
                        "Not signed in to ChatGPT. Open Settings -> Models & API and click Sign in with ChatGPT."
                        if lang == "en"
                        else "尚未登录 ChatGPT，请先在左下角「设置中心 → 模型与 API」点击 Sign in with ChatGPT 登录"
                    )
                    self._send_json({"error": err_msg}, 400)
                    return
                api_key = SIWC_SENTINEL
            elif not api_key:
                err_msg = (
                    "Please enter an API Key in Settings -> Models & API (or configure API_KEY in .env)."
                    if lang == "en"
                    else "请先在左下角「设置中心 → 模型与 API」填入 API Key（或在 .env 中配置 API_KEY）"
                )
                self._send_json({"error": err_msg}, 400)
                return
            t0 = time.time()
            if request_id:
                with PROGRESS_LOCK:
                    REQUEST_PROGRESS[request_id] = [
                        "Connected to model, processing request..."
                        if lang == "en"
                        else "已连接模型，开始处理请求…"
                    ]
            try:
                if mode in ("auto", "multi"):
                    res = run_multi_agent(
                        db,
                        user_messages,
                        base_url,
                        api_key,
                        model,
                        mode=mode,
                        fast_model=fast_model,
                        concise=concise,
                        is_cancelled=lambda: bool(request_id and request_id in CANCELLED_REQUESTS),
                        on_progress=lambda msg: push_progress(request_id, msg),
                    )
                    if res.get("cancelled") and request_id:
                        CANCELLED_REQUESTS.discard(request_id)
                else:
                    push_progress(request_id, "[Single Agent] Querying database..." if lang == "en" else "[单 Agent] 正在查库…")
                    res = run_chat(user_messages, base_url, api_key, model, request_id=request_id, concise=concise, lang=lang)
                res["elapsed_sec"] = round(time.time() - t0, 1)
                self._send_json(res)
            except Exception as e:
                self._send_json({"error": str(e)}, 500)
            finally:
                if request_id:
                    with PROGRESS_LOCK:
                        REQUEST_PROGRESS.pop(request_id, None)

        elif self.path == "/api/oauth/chatgpt/start":
            from chatgpt_oauth import start_oauth_flow
            try:
                self._send_json(start_oauth_flow())
            except Exception as e:
                self._send_json({"error": f"启动 Sign in with ChatGPT 失败: {e}"}, 500)

        elif self.path == "/api/oauth/chatgpt/logout":
            from chatgpt_oauth import logout
            try:
                logout()
                self._send_json({"ok": True})
            except Exception as e:
                self._send_json({"error": str(e)}, 500)

        elif self.path == "/api/chat_cancel":
            req_id = (body.get("request_id") or "").strip()
            if req_id:
                CANCELLED_REQUESTS.add(req_id)
            self._send_json({"ok": True})

        elif self.path == "/api/models":
            from chatgpt_oauth import SIWC_SENTINEL, list_siwc_models

            auth_mode = (body.get("auth_mode") or "").strip()
            api_key = (body.get("api_key") or "").strip() or os.environ.get("API_KEY") or os.environ.get("OPENAI_API_KEY", "")
            base_url = (body.get("base_url") or "").strip() or os.environ.get("BASE_URL", "https://api.deepseek.com/v1")
            if auth_mode == "chatgpt_oauth" or api_key == SIWC_SENTINEL:
                try:
                    self._send_json({"models": list_siwc_models()})
                except Exception as e:
                    self._send_json({"error": f"拉取模型列表失败: {e}"}, 500)
                return
            if not api_key:
                err_msg = (
                    "Please enter an API Key before fetching models."
                    if lang == "en"
                    else "请先填入 API Key 再拉取模型列表"
                )
                self._send_json({"error": err_msg}, 400)
                return
            try:
                req = urllib.request.Request(
                    base_url.rstrip("/") + "/models",
                    headers=build_api_headers(api_key, {"Accept": "application/json"}),
                    method="GET",
                )
                with urllib.request.urlopen(req, timeout=20) as resp:
                    raw = json.loads(resp.read().decode("utf-8"))
                ids = sorted({m["id"] for m in (raw.get("data") or []) if isinstance(m, dict) and m.get("id")})
                self._send_json({"models": ids})
            except urllib.error.HTTPError as e:
                err_body = e.read().decode("utf-8", errors="replace")
                self._send_json({"error": f"拉取模型列表失败: HTTP {e.code}: {err_body}"}, 500)
            except Exception as e:
                self._send_json({"error": f"拉取模型列表失败: {e}"}, 500)

        elif self.path == "/api/search":
            try:
                kw_str = (body.get("keywords") or "").strip()
                keywords = [k for k in kw_str.split() if k] if kw_str else None
                min_num = body.get("min_number")
                min_num = float(min_num) if min_num not in (None, "") else None
                max_ilvl = body.get("max_ilvl")
                max_ilvl = int(max_ilvl) if max_ilvl not in (None, "") else None
                res = db.search_mods(
                    keywords=keywords,
                    category=(body.get("category") or "").strip() or None,
                    source=(body.get("source") or "").strip() or None,
                    affix_type=(body.get("affix_type") or "").strip() or None,
                    max_ilvl=max_ilvl,
                    min_number=min_num,
                    limit=100,
                )
                self._send_json(res)
            except Exception as e:
                self._send_json({"error": str(e)}, 500)

        elif self.path == "/api/search_uniques":
            try:
                kw_str = (body.get("keywords") or "").strip()
                keywords = [k for k in kw_str.split() if k] if kw_str else None
                res = db.search_uniques(
                    keywords=keywords,
                    item_class=(body.get("item_class") or "").strip() or None,
                    tab=(body.get("tab") or "").strip() or None,
                    custom_tag=(body.get("custom_tag") or "").strip() or None,
                    only_cultivated=bool(body.get("only_cultivated")),
                    limit=60,
                )
                for item in res["items"]:
                    card = db.unique_cards.get(item["slug"])
                    if card:
                        item["name"], item["base_type"] = card["title"]
                self._send_json(res)
            except Exception as e:
                self._send_json({"error": str(e)}, 500)

        elif self.path == "/api/passive_path":
            try:
                start = (body.get("start") or "").strip()
                targets = body.get("targets") or []
                if not start or not isinstance(targets, list) or not targets:
                    self._send_json({"error": "需要提供起点 start 和至少一个目标 targets"}, 400)
                    return
                self._send_json(db.shortest_passive_path(start, targets))
            except Exception as e:
                self._send_json({"error": str(e)}, 500)

        elif self.path == "/api/search_skills":
            try:
                kw_str = (body.get("keywords") or "").strip()
                keywords = [k for k in kw_str.split() if k] if kw_str else None
                res = db.search_skills(
                    keywords=keywords,
                    category=(body.get("category") or "").strip() or None,
                    gem_color=(body.get("gem_color") or "").strip() or None,
                    tags=body.get("tags") or None,
                    compact=True,
                    limit=0,  # 技能页一次铺完整个库，不再只给前 80 个
                )
                # 标签词表与出现次数保持全库口径，选中标签后筛选条不会跟着塌掉
                res["facets"] = db.skill_facets
                self._send_json(res)
            except Exception as e:
                self._send_json({"error": str(e)}, 500)

        elif self.path == "/api/search_bases":
            try:
                kw_str = (body.get("keywords") or "").strip()
                keywords = [k for k in kw_str.split() if k] if kw_str else None
                res = db.search_bases(
                    keywords=keywords,
                    group=(body.get("group") or "").strip() or None,
                    category=(body.get("category") or "").strip() or None,
                    has_implicit=bool(body.get("has_implicit")),
                    sort_by=(body.get("sort_by") or "req_level").strip(),
                    limit=120,
                )
                for it in res.get("items", []):
                    img_f = it.get("image_file") or ""
                    if img_f and (BASE_IMG_DIR / Path(img_f).name).exists():
                        it["image_web_path"] = f"/base-images/{Path(img_f).name}"
                    else:
                        it["image_web_path"] = it.get("image_url") or ""
                self._send_json(res)
            except Exception as e:
                self._send_json({"error": str(e)}, 500)

        elif self.path == "/api/search_vaal_enchants":
            try:
                kw_str = (body.get("keywords") or "").strip()
                keywords = [k for k in kw_str.split() if k] if kw_str else None
                res = db.search_vaal_enchants(
                    category=(body.get("category") or "").strip() or None,
                    group=(body.get("group") or "").strip() or None,
                    keywords=keywords,
                    limit=120,
                )
                self._send_json(res)
            except Exception as e:
                self._send_json({"error": str(e)}, 500)

        elif self.path == "/api/search_monster_mods":
            try:
                kw_str = (body.get("keywords") or "").strip()
                keywords = [k for k in kw_str.split() if k] if kw_str else None
                res = db.search_monster_mods(
                    keywords=keywords,
                    mod_type=(body.get("mod_type") or "").strip() or None,
                    limit=int(body.get("limit") or 120),
                )
                self._send_json(res)
            except Exception as e:
                self._send_json({"error": str(e)}, 500)

        elif self.path == "/api/create_shortcut":
            try:
                res = create_desktop_shortcut()
                self._send_json(res)
            except Exception as e:
                self._send_json({"ok": False, "error": str(e)}, 500)

        elif self.path == "/api/unique_tags":
            try:
                slug = (body.get("slug") or "").strip()
                tags = body.get("tags")
                if not slug or not isinstance(tags, list):
                    self._send_json({"error": "需要提供 slug 和 tags 列表"}, 400)
                    return
                saved = db.set_unique_tags(slug, tags)
                self._send_json({
                    "slug": slug,
                    "tags": saved,
                    "all_tags": db.all_custom_unique_tags(),
                })
            except Exception as e:
                self._send_json({"error": str(e)}, 500)

        elif self.path == "/api/settings":
            try:
                if body.get("reset"):
                    saved = save_runtime_settings(DEFAULT_RUNTIME_SETTINGS)
                else:
                    saved = save_runtime_settings(body.get("settings") or body)
                self._send_json({"ok": True, "settings": saved})
            except Exception as e:
                self._send_json({"error": str(e)}, 500)

        elif path_only == "/api/timeless/inspect":
            try:
                import timeless_jewel

                res = timeless_jewel.inspect_seed(
                    jewel_type=int(body.get("jewelType") or 7),
                    seed=int(body.get("seed") or 0),
                    socket_id=int(body.get("socketId") or 0),
                    conqueror=str(body.get("conqueror") or ""),
                    override1=str(body.get("override1") or ""),
                    override2=str(body.get("override2") or ""),
                    lang=lang,
                    db=db,
                )
                self._send_json(res)
            except ValueError as e:
                self._send_json({"error": str(e)}, 400)
            except Exception as e:
                self._send_json({"error": str(e)}, 500)

        elif path_only == "/api/timeless/trade_url":
            try:
                import timeless_jewel

                raw_seeds = body.get("seeds")
                if not isinstance(raw_seeds, list):
                    raw_seeds = [body.get("seed")] if body.get("seed") is not None else []
                batches = timeless_jewel.build_trade_batches(
                    jewel_type=int(body.get("jewelType") or 7),
                    seeds=[int(s) for s in raw_seeds if str(s).strip().isdigit()],
                    conqueror=str(body.get("conqueror") or ""),
                    league=str(body.get("league") or ""),
                    buyout_only=bool(body.get("buyoutOnly", True)),
                    batch_size=int(body.get("batchSize") or 4),
                    server=str(body.get("server") or "intl"),
                )
                if not batches:
                    self._send_json({"error": "No valid seeds provided"}, 400)
                    return
                self._send_json({"batches": batches, "url": batches[0]["url"]})
            except ValueError as e:
                self._send_json({"error": str(e)}, 400)
            except Exception as e:
                self._send_json({"error": str(e)}, 500)

        elif path_only == "/api/custom_logic":
            try:
                content = body.get("content")
                if not isinstance(content, str):
                    self._send_json({"error": "content must be a string" if lang == "en" else "content 必须是字符串"}, 400)
                    return
                logic_path = CUSTOM_LOGIC_EN_PATH if lang == "en" else CUSTOM_LOGIC_PATH
                logic_path.parent.mkdir(parents=True, exist_ok=True)
                logic_path.write_text(content, encoding="utf-8")
                self._send_json({"ok": True, "length": len(content), "lang": lang})
            except Exception as e:
                self._send_json({"error": str(e)}, 500)
        else:
            self.send_error(404)


def _is_port_in_use(port: int, host: str = "127.0.0.1", timeout: float = 0.2) -> bool:
    """端口上是否已有进程在监听。

    Windows 上 http.server 默认带 SO_REUSEADDR，两个实例可以"绑同一端口"而不报错，
    结果是后启动的静默抢占、先启动的收不到请求。所以绑定前先做一次 TCP 探测，
    让回退行为确定：真有人占着就跳过，不靠 bind 抛不抛异常。
    """
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        probe.settimeout(timeout)
        return probe.connect_ex((host, port)) == 0


def create_http_server(
    preferred_port: int,
    host: str = "127.0.0.1",
    max_attempts: int = 20,
) -> tuple[ThreadingHTTPServer, int]:
    """
    在 preferred_port 上创建 HTTP 服务；端口被占用或处于系统保留区间时自动顺延。

    Windows 上端口被别的进程占用往往报 WinError 10013（PermissionError）而不是
    10048，看起来像权限问题，实际只是端口不可用。这里统一按 OSError 处理并顺延，
    避免用户双击启动脚本后拿到一段 traceback。
    """
    last_error: OSError | None = None
    tried = 0
    for port in range(preferred_port, min(preferred_port + max_attempts, 65536)):
        tried += 1
        # preferred_port=0 交给系统分配，不需要探测
        if port != 0 and _is_port_in_use(port, host):
            print(f"[端口] {port} 已被其他进程监听，尝试下一个…")
            continue
        try:
            server = ThreadingHTTPServer((host, port), Handler)
            # preferred_port=0 时由系统分配端口，必须回传真实端口，否则浏览器会打开错地址
            return server, server.server_address[1]
        except OSError as e:
            last_error = e
            reason = getattr(e, "strerror", "") or str(e)
            print(f"[端口] {port} 不可用（{reason}），尝试下一个…")
    raise RuntimeError(
        f"连续 {tried} 个端口（{preferred_port}–{preferred_port + tried - 1}）都无法绑定：{last_error}"
    )


def main() -> int:
    import sys
    import webbrowser

    pending = runtime.read(runtime.JOURNAL)
    last_port = runtime.read(runtime.INSTANCE).get("port", 8765)
    preferred_port = pending["port"] if pending else int(os.environ.get("PORT") or last_port)
    if pending:
        if pending["result"]["new_version"] != START_VERSION:
            raise RuntimeError("运行版本与更新目标不符")
        get_db("en")
        deadline = time.monotonic() + 12
        while True:
            try:
                server, port = create_http_server(preferred_port, max_attempts=1)
                break
            except RuntimeError:
                if time.monotonic() >= deadline:
                    raise
                time.sleep(.25)
    else:
        server, port = create_http_server(preferred_port)
    runtime.write(runtime.INSTANCE, {"boot": runtime.BOOT_ID, "port": port, "pid": os.getpid()})
    UPDATE_STATE.update(runtime.read(runtime.RESULT))
    if pending:
        # Verify through the actual bound socket before committing the transaction.
        global MAINTENANCE
        MAINTENANCE = True
        server.timeout = .2
        observed = {}
        def ping():
            observed.update(runtime.probe(port))
        check = threading.Thread(target=ping)
        check.start()
        while check.is_alive():
            server.handle_request()
        if observed.get("boot") != runtime.BOOT_ID or observed.get("version") != START_VERSION:
            server.server_close()
            raise RuntimeError("新版服务未通过本机连接检查")
        UPDATE_STATE.update(job=pending["job"], running=False, done=True, error="",
                            status=f"已更新至 v{START_VERSION}", result=pending["result"])
        runtime.commit(UPDATE_STATE)
        MAINTENANCE = False

    url = f"http://127.0.0.1:{port}"
    if port != preferred_port:
        print(f"[提示] 端口 {preferred_port} 已被占用，本次改用 {port}（可用 PORT 环境变量指定端口）。")
    print(f"P2F · PoE2 Foundry 已启动：{url}")
    print(f"已加载 {len(DB.mods)} 条词缀、{len(DB.uniques)} 件暗金、{len(DB.skills)} 颗技能宝石。按 Ctrl+C 退出。")

    no_browser = ("--no-browser" in sys.argv) or (os.environ.get("NO_BROWSER", "").strip() in ("1", "true", "True"))
    if not no_browser:
        def _open():
            time.sleep(0.6)
            try:
                webbrowser.open(url)
            except Exception:
                pass
        threading.Thread(target=_open, daemon=True).start()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n已停止服务。")
    finally:
        server.server_close()
    if UPDATE_WORKER and UPDATE_WORKER.is_alive():
        UPDATE_WORKER.join()
    if RESTART_JOB:
        try:
            runtime.restart(RESTART_JOB, port)
        except OSError as exc:
            runtime.rollback()
            runtime.failure(RESTART_JOB, f"无法重启，已恢复旧版，请手动启动。{exc}")
            raise
    return 0
