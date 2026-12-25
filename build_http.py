"""Local build calculation/install HTTP endpoints for the v030 web UI.

This module deliberately owns no routes: ``web_ui`` calls ``handle_get`` and
``handle_post`` with its parsed path and delegates everything else to the
existing chat/import/build-diagnosis handlers.  Imports are lazy so importing
this adapter never loads user settings or starts an engine/install process.
"""
from __future__ import annotations

import json
import os
from pathlib import Path
import re
import subprocess
import sys
import threading

ROOT = Path(__file__).resolve().parent
MAX_COMPARE_BYTES = 20 * 1024 * 1024
MAX_PROJECT_BYTES = 16 * 1024 * 1024
MAX_GEM_BYTES = 2 * 1024 * 1024
MAX_CONFIRM_BYTES = 128

POB_INSTALL_LOCK = threading.Lock()
POB_INSTALL_STATE: dict = {"running": False, "status": "", "error": "", "done": False}


def _send_json(handler, obj: dict, status: int = 200) -> bool:
    handler._send_json(obj, status)
    return True


def _error(handler, message: str, status: int) -> bool:
    return _send_json(handler, {"error": message}, status)


def _is_loopback(handler) -> bool:
    return handler.client_address[0] in ("127.0.0.1", "::1")


def _pob_install_hosts(handler) -> set[str]:
    return {
        f"{host}:{handler.server.server_port}"
        for host in ("127.0.0.1", "localhost", "[::1]")
    }


def _allowed_origins(handler) -> set[str]:
    return {
        f"http://{host}:{handler.server.server_port}"
        for host in ("127.0.0.1", "localhost")
    }


def _content_length(handler) -> int:
    try:
        return int(handler.headers.get("Content-Length", "0"))
    except (TypeError, ValueError):
        raise ValueError("Invalid Content-Length") from None


def _read_json(handler, max_bytes: int) -> dict:
    length = _content_length(handler)
    if not 0 < length <= max_bytes:
        raise ValueError("Invalid JSON size")
    raw = handler.rfile.read(length)
    body = json.loads(raw.decode("utf-8"))
    if not isinstance(body, dict):
        raise ValueError("Expected JSON object")
    return body


def pob_install_status() -> dict:
    from tools.install_pob2 import DEST, platform_check
    from pob_adapter import status

    with POB_INSTALL_LOCK:
        task = dict(POB_INSTALL_STATE)
    engine = status()
    reason = ""
    try:
        platform_check()
    except ValueError as exc:
        reason = str(exc)
    installed = engine["available"]
    if not reason and not installed:
        if os.environ.get("P2F_POB_ROOT") or os.environ.get("P2F_BRIDGE_DIR"):
            reason = "当前使用自定义引擎或桥接目录，请检查配置后重启。"
        elif DEST.exists() or DEST.is_symlink():
            reason = "默认目录已有组件，安装不会覆盖。请先重启工作台；若仍未就绪，请检查安装。"
    return {
        **task,
        "installed": installed,
        "canInstall": not reason and not installed,
        "reason": reason,
    }


def start_pob_install() -> dict:
    """Start the fixed local installer once; never accept a path or command."""
    state = pob_install_status()
    with POB_INSTALL_LOCK:
        if POB_INSTALL_STATE["running"] or POB_INSTALL_STATE["done"]:
            return dict(POB_INSTALL_STATE)
        if not state["canInstall"]:
            raise ValueError(state["reason"] or "本地模拟引擎已就绪，无需安装。")
        script = ROOT / "tools" / "install_pob2.py"
        if not script.is_file():
            raise ValueError("安装器文件不存在，请更新工作台。")
        python = Path(sys.executable)
        if python.name.lower() == "pythonw.exe":
            python = python.with_name("python.exe")
        args = [str(python), "-E", "-s", "-u", "-B", "-X", "utf8", str(script)]
        keep = {
            "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "LOCALAPPDATA", "USERPROFILE",
            "APPDATA", "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "SSL_CERT_FILE",
            "SSL_CERT_DIR",
        }
        env = {key: value for key, value in os.environ.items() if key.upper() in keep}
        POB_INSTALL_STATE.update(
            running=True, status="正在准备官方/镜像下载…", error="", done=False
        )

        def run():
            try:
                failure = ""
                with subprocess.Popen(
                    args,
                    cwd=str(ROOT),
                    env=env,
                    stdin=subprocess.DEVNULL,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.STDOUT,
                    text=True,
                    encoding="utf8",
                    errors="replace",
                    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                ) as proc:
                    for line in proc.stdout:
                        line = line.strip()
                        if line.startswith("安装检查未通过："):
                            failure = line[:500]
                        if line and not line.startswith(("http://", "https://")):
                            with POB_INSTALL_LOCK:
                                POB_INSTALL_STATE["status"] = line[:500]
                    code = proc.wait()
                with POB_INSTALL_LOCK:
                    POB_INSTALL_STATE.update(
                        running=False,
                        done=code == 0,
                        error="" if code == 0 else (
                            failure or "安装未完成。请重试或使用本地源码 ZIP。"
                        ),
                    )
            except Exception:
                with POB_INSTALL_LOCK:
                    POB_INSTALL_STATE.update(
                        running=False,
                        done=False,
                        error="无法运行本机安装器，请尝试 install-pob2.bat。",
                    )

        try:
            threading.Thread(target=run, daemon=True).start()
        except RuntimeError:
            POB_INSTALL_STATE.update(running=False, error="无法启动本机安装任务。")
            raise ValueError(POB_INSTALL_STATE["error"]) from None
        return dict(POB_INSTALL_STATE)


def handle_get(handler, path_only: str) -> bool:
    """Handle non-chat build GET routes; return False for all other paths."""
    if path_only == "/assets/ninja-index.json":
        from build_reference import reference

        return _send_json(handler, reference())
    if path_only == "/assets/pob-items.json":
        from build_catalog import item_index

        return _send_json(handler, item_index())
    if path_only == "/api/build/catalog":
        from build_catalog import gear_catalog

        return _send_json(handler, gear_catalog())
    if path_only == "/api/build/status":
        from build_reference import gem_status
        from pob_adapter import status

        return _send_json(handler, {
            "engine": status(),
            "gems": gem_status(),
            "installer": pob_install_status(),
        })
    if path_only == "/api/build/install-pob2":
        host = handler.headers.get("Host")
        if not _is_loopback(handler) or host not in _pob_install_hosts(handler):
            return _error(handler, "Local requests only", 403)
        return _send_json(handler, pob_install_status())
    return False


def handle_post(handler, path_only: str) -> bool:
    """Handle non-chat build POST routes; return False for all other paths."""
    if path_only == "/api/build/project":
        return _handle_project(handler)

    if path_only == "/api/build/install-gems":
        from tools.install_build_gems import install_gems_bytes

        allowed = _allowed_origins(handler)
        if (
            not _is_loopback(handler)
            or handler.headers.get("Origin") not in allowed
            or handler.headers.get_content_type() != "application/octet-stream"
        ):
            return _error(handler, "Local requests only", 403)
        try:
            size = _content_length(handler)
            if not 0 < size <= MAX_GEM_BYTES:
                raise ValueError("size")
            return _send_json(handler, install_gems_bytes(handler.rfile.read(size)))
        except (ValueError, OSError):
            return _error(handler, "请使用原版 PoB2 v0.26.0 的 src/Data/Gems.lua，且确认本机缓存目录可写。", 400)

    if path_only == "/api/build/install-pob2":
        host = handler.headers.get("Host")
        if (
            not _is_loopback(handler)
            or host not in _pob_install_hosts(handler)
            or handler.headers.get("Origin") != "http://" + host
            or handler.headers.get_content_type() != "application/json"
        ):
            return _error(handler, "Local requests only", 403)
        try:
            body = _read_json(handler, MAX_CONFIRM_BYTES)
            if set(body) != {"confirm"} or body["confirm"] is not True:
                raise ValueError("请确认安装。")
            return _send_json(handler, start_pob_install(), 202)
        except (ValueError, OSError) as exc:
            return _error(handler, str(exc), 400)

    if path_only == "/api/build/compare":
        from pob_adapter import compare

        origin = handler.headers.get("Origin")
        if (
            not _is_loopback(handler)
            or (origin and origin not in _allowed_origins(handler))
            or handler.headers.get_content_type() != "application/json"
        ):
            return _error(handler, "Local requests only", 403)
        try:
            result = compare(_read_json(handler, MAX_COMPARE_BYTES))
            return _send_json(handler, result, 400 if "error" in result else 200)
        except (ValueError, OSError) as exc:
            return _error(handler, str(exc), 400)

    # In particular, official /api/build/import, /api/builds and chat stay owned
    # by web_ui and must never be claimed by this adapter.
    return False


def _parse_project_xml(xml: str) -> str:
    """Accept only inline PoB2 XML; never interpret codes, links or entities."""
    import xml.etree.ElementTree as ET

    if not isinstance(xml, str) or not xml.strip():
        raise ValueError("Expected inline PoB2 XML")
    if len(xml.encode("utf-8")) > MAX_PROJECT_BYTES:
        raise ValueError("XML exceeds 16 MiB")
    if re.search(r"<!\s*(?:DOCTYPE|ENTITY)\b", xml, re.I):
        raise ValueError("XML declarations and entities are not accepted")
    # Official exports may contain a passive-tree permalink. It is inert data:
    # allow only that exact element shape, never fetch it or accept other URLs.
    url_scan = re.sub(
        r"(<URL>\s*)https://www\.pathofexile\.com/passive-skill-tree/[A-Za-z0-9_-]+(\s*</URL>)",
        r"\1\2", xml, flags=re.I,
    )
    if re.search(r"(?:https?|ftp|file|data):|pobb\.in\b|www\.", url_scan, re.I):
        raise ValueError("URLs are not accepted")
    try:
        root = ET.fromstring(xml)
    except ET.ParseError as exc:
        raise ValueError("Invalid PoB2 XML") from exc
    if root.tag != "PathOfBuilding2" or root.find("Build") is None:
        raise ValueError("Expected a PathOfBuilding2 build document")
    return xml


def _project_snapshot(snapshot: dict) -> dict:
    """Whitelist display data; source codes, account names and raw hashes stay out."""
    character = snapshot.get("character") or {}
    items = []
    item_fields = (
        "slot", "pob_slot", "subkind", "name", "base_type", "base_type_en", "db_name",
        "db_slug", "rarity", "ilvl", "quality", "icon", "corrupted",
        "implicits", "enchants", "desecrated", "explicits", "rune_mods",
        "granted_skills", "panel", "skill_details", "affix_details",
    )
    for item in snapshot.get("items") or []:
        items.append({key: item[key] for key in item_fields if key in item})
    return {
        "active_weapon_set": snapshot.get("active_weapon_set", 1),
        "character": {
            key: character[key]
            for key in ("level", "ascendancy", "ascendancy_en", "ascendancy_zh", "avatar")
            if key in character
        },
        "stats": dict(snapshot.get("stats") or {}),
        "items": items,
        "skills": [{key:value for key,value in skill.items() if key!='supported_by'}
                   for skill in snapshot.get('skills') or []],
        "jewels": snapshot.get("jewels") or [],
        "passives_summary": snapshot.get("passives_summary") or {},
        "tree_build": snapshot.get("tree_build") or {},
    }


def _handle_project(handler) -> bool:
    """Project inline XML into a transient card snapshot without I/O side effects."""
    import base64
    import zlib

    origin = handler.headers.get("Origin")
    if (
        not _is_loopback(handler)
        or (origin and origin not in _allowed_origins(handler))
        or handler.headers.get_content_type() != "application/json"
    ):
        return _error(handler, "Local requests only", 403)
    try:
        body = _read_json(handler, MAX_PROJECT_BYTES)
        if set(body) != {"xml", "lang"} or body["lang"] not in ("zh", "en"):
            raise ValueError("Expected {xml, lang} with lang zh or en")
        xml = _parse_project_xml(body["xml"])
        # parse_pob_code consumes the standard in-memory PoB2 transport encoding;
        # no source detection, URL fetch, cache or save path is involved.
        code = base64.urlsafe_b64encode(zlib.compress(xml.encode("utf-8"))).decode("ascii")
        from web_ui import get_db
        from build_diagnosis import parse_pob_code, normalize_with_db, precheck_build
        from build_affixes import decorate

        db = get_db(body["lang"])
        snapshot = normalize_with_db(parse_pob_code(code), db)
        checks = precheck_build(snapshot, lang=body["lang"])
        decorated = decorate({"snapshot": snapshot}, body["lang"])
        try:
            return _send_json(handler, {
                "snapshot": _project_snapshot(decorated["snapshot"]),
                "checks": checks,
            })
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            # A newer revision superseded the projection before serialization finished.
            return True
    except (ValueError, OSError, TypeError, KeyError, RecursionError, zlib.error) as exc:
        return _error(handler, str(exc), 400)
