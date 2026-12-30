#!/usr/bin/env python3
"""
P2F (PoE2 Foundry) 零依赖内置自动更新模块（Python 3.9+ 标准库）
- 自动查询 GitHub Releases 最新版本
- 一键下载 Release 整合包（含国内镜像兜底），安全校验后原地覆盖更新
- 严格保护用户个人文件（.env / runtime_settings.json / unique_tags.json / custom_logic.md）
"""
from __future__ import annotations

import hashlib
import json
import subprocess
import sys
import time
import p2f_runtime as runtime
import os
import re
import shutil
import stat
import tempfile
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
VERSION_FILE = ROOT / "VERSION"
GITHUB_REPO = "11wonder/poe2-foundry"
LATEST_RELEASE_API = f"https://api.github.com/repos/{GITHUB_REPO}/releases/latest"
LATEST_RELEASE_WEB = f"https://github.com/{GITHUB_REPO}/releases/latest"
RAW_VERSION_URL = f"https://raw.githubusercontent.com/{GITHUB_REPO}/main/VERSION"
MIRROR_PREFIX = "https://ghfast.top/"

# 原地更新时默认保护的用户个人文件（若本地已存在则绝不覆盖）
USER_PRESERVE_FILES = {
    ".env",
    ".env.local",
    "output/runtime_settings.json",
    "output/local_builds.json",
    "output/planner_tree_state.json",
    "output/uniques/unique_tags.json",
    "output/custom_logic.md",
    "output/custom_logic.en.md",
    "output/chatgpt_oauth.json",
}

# 绝不触碰的目录前缀
SKIP_PREFIXES = (".git/", "cache/", "__pycache__/", ".venv/", "venv/")

HEADERS = {
    "User-Agent": "PoE2-Foundry-Updater/1.0",
    "Accept": "application/vnd.github+json",
}


def get_local_version() -> str:
    if VERSION_FILE.exists():
        v = VERSION_FILE.read_text(encoding="utf-8").strip()
        if v:
            return v.lstrip("vV")
    return "0.1.0"


def parse_version(v: str) -> tuple[int, ...]:
    match = re.fullmatch(r"[vV]?(\d+)\.(\d+)\.(\d+)", (v or "").strip())
    if not match:
        raise ValueError("版本格式无效，仅支持正式版 x.y.z")
    return tuple(map(int, match.groups()))


def _build_api_headers() -> dict[str, str]:
    headers = dict(HEADERS)
    token = (os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN") or "").strip()
    if token:
        headers["Authorization"] = f"Bearer {token}"
    return headers


def _build_update_payload(
    current: str,
    tag: str,
    download_url: str,
    asset_name: str,
    asset_size: int = 0,
    release_name: str = "",
    release_notes: str = "",
    release_url: str = "",
    published_at: str = "",
    source: str = "github_api",
    digest: str = "",
) -> dict:
    clean_tag = (tag or "").strip()
    latest = clean_tag.lstrip("vV") or current
    norm_tag = clean_tag or f"v{latest}"
    return {
        "ok": True,
        "current_version": current,
        "latest_version": latest,
        "tag_name": norm_tag,
        "has_update": parse_version(latest) > parse_version(current),
        "release_name": release_name or norm_tag,
        "release_notes": (release_notes or "").strip(),
        "release_url": release_url or f"https://github.com/{GITHUB_REPO}/releases/tag/{norm_tag}",
        "download_url": download_url,
        "asset_name": asset_name,
        "asset_size": asset_size,
        "published_at": published_at,
        "source": source,
        "digest": digest,
        "verified_asset": bool(re.fullmatch(r"sha256:[0-9a-f]{64}", digest)),
    }


def _fetch_from_github_api(current: str, timeout: int) -> dict:
    req = urllib.request.Request(LATEST_RELEASE_API, headers=_build_api_headers())
    try:
        response = urllib.request.urlopen(req, timeout=timeout)
    except urllib.error.HTTPError as exc:
        if exc.code not in (401, 403) or not req.has_header("Authorization"):
            raise
        # Public releases are also available without a stale local token.
        exc.close()
        response = urllib.request.urlopen(urllib.request.Request(LATEST_RELEASE_API, headers=HEADERS),
                                          timeout=timeout)
    with response as resp:
        data = json.loads(resp.read().decode("utf-8"))

    tag = (data.get("tag_name") or "").strip()

    parse_version(tag)
    asset_name = f"PoE2-Foundry-{tag}-all-in-one.zip"
    asset = next((a for a in data.get("assets", []) if a.get("name") == asset_name), {})
    if not asset:
        raise RuntimeError("正式版整合包尚未上传")
    download_url = asset["browser_download_url"]
    asset_size = int(asset.get("size") or 0)

    info = _build_update_payload(
        current=current,
        tag=tag,
        download_url=download_url,
        asset_name=asset_name,
        asset_size=asset_size,
        release_name=data.get("name") or tag or f"v{latest}",
        release_notes=data.get("body") or "",
        release_url=data.get("html_url") or f"https://github.com/{GITHUB_REPO}/releases",
        published_at=data.get("published_at") or "",
        source="github_api",
        digest=asset.get("digest") or "",
    )
    if type(asset.get("id")) is int and asset["id"] > 0:
        info["asset_id"] = asset["id"]
    return info


def _fetch_from_web_redirect(current: str, timeout: int) -> dict:
    """绕过 api.github.com 限流：通过 github.com/releases/latest 重定向与 expanded_assets 获取最新版本。"""
    web_headers = {"User-Agent": "PoE2-Foundry-Updater/1.0"}
    req = urllib.request.Request(LATEST_RELEASE_WEB, headers=web_headers)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        final_url = resp.geturl() or ""

    m = re.search(r"/releases/tag/([^/?#]+)", final_url)
    if not m:
        raise RuntimeError(f"无法从重定向地址解析版本标签：{final_url}")
    tag = urllib.parse.unquote(m.group(1)).strip()

    parse_version(tag)
    asset_name = f"PoE2-Foundry-{tag}-all-in-one.zip"
    href = f"/{GITHUB_REPO}/releases/download/{tag}/{asset_name}"
    assets_url = f"https://github.com/{GITHUB_REPO}/releases/expanded_assets/{tag}"
    with urllib.request.urlopen(urllib.request.Request(assets_url, headers=web_headers), timeout=timeout) as resp:
        html = resp.read().decode("utf-8")
    marker = f'href="{href}"'
    if marker not in html:
        raise RuntimeError("发布页面未找到对应整合包")
    section = html.split(marker, 1)[1].split("</li>", 1)[0]
    digest = re.search(r"sha256:[0-9a-f]{64}", section)
    download_url = "https://github.com" + href

    return _build_update_payload(
        current=current,
        tag=tag,
        download_url=download_url,
        asset_name=asset_name,
        release_name=tag,
        release_url=f"https://github.com/{GITHUB_REPO}/releases/tag/{tag}",
        source="github_web",
        digest=digest.group() if digest else "",
    )


def _fetch_from_mirror_version(current: str, timeout: int) -> dict:
    """国内网络兜底：通过加速镜像读取仓库 VERSION 文件并指向 tag 归档包。"""
    mirror_url = f"{MIRROR_PREFIX}{RAW_VERSION_URL}"
    req = urllib.request.Request(mirror_url, headers={"User-Agent": "PoE2-Foundry-Updater/1.0"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw_ver = resp.read().decode("utf-8", errors="ignore").strip()
    parse_version(raw_ver)
    latest = raw_ver.lstrip("vV")
    tag = f"v{latest}"
    download_url = f"https://github.com/{GITHUB_REPO}/archive/refs/tags/{tag}.zip"
    return _build_update_payload(
        current=current,
        tag=tag,
        download_url=download_url,
        asset_name=f"poe2-foundry-{tag}.zip",
        release_name=tag,
        release_url=f"https://github.com/{GITHUB_REPO}/releases/tag/{tag}",
        source="mirror_version",
    )


def check_for_update(timeout: int = 12) -> dict:
    """检查 GitHub 最新 Release 版本（API 限流或失败时自动回退网页重定向与镜像兜底）。"""
    current = get_local_version()
    api_err = ""
    try:
        info = _fetch_from_github_api(current, timeout)
        if info["has_update"] and not info["verified_asset"]:
            try:
                web = _fetch_from_web_redirect(current, timeout)
                if web["tag_name"] == info["tag_name"] and web["verified_asset"]:
                    info.update(digest=web["digest"], verified_asset=True)
            except Exception:
                pass
        return info
    except urllib.error.HTTPError as e:
        api_err = f"GitHub API HTTP {e.code}"
    except Exception as e:
        api_err = str(e)

    # API 失败（如共享代理触发 HTTP 403 限流）时，自动回退免限流的网页重定向渠道
    try:
        return _fetch_from_web_redirect(current, timeout)
    except Exception as exc:
        api_err += f"；发布页：{exc}"

    # 若直连 github.com 也不可达，继续尝试国内镜像读取 VERSION
    try:
        return _fetch_from_mirror_version(current, timeout)
    except Exception as e3:
        return {
            "ok": False,
            "current_version": current,
            "error": f"{api_err}，且备用通道检查失败（{e3}），请稍后重试或前往 GitHub Releases 手动更新",
        }


MAX_ARCHIVE = 512 * 1024 * 1024
MAX_EXPANDED = 2 * 1024 * 1024 * 1024


def _download_with_fallback(info, dest, on_status):
    tag = info["tag_name"]
    url = f"https://github.com/{GITHUB_REPO}/releases/download/{tag}/PoE2-Foundry-{tag}-all-in-one.zip"
    digest = info.get("digest", "")
    if info["download_url"] != url or not re.fullmatch(r"sha256:[0-9a-f]{64}", digest):
        raise RuntimeError("无法核实官方整合包及 SHA-256，请稍后重试或从 GitHub Releases 下载。")
    errors = []
    targets = [("GitHub", url)]
    asset_id = info.get("asset_id")
    if type(asset_id) is int and asset_id > 0:
        targets.append(("GitHub API", f"https://api.github.com/repos/{GITHUB_REPO}/releases/assets/{asset_id}"))
    targets.append(("加速镜像", MIRROR_PREFIX + url))
    for label, target in targets:
        try:
            on_status(f"正在通过 {label} 下载更新包…")
            start = time.monotonic()
            h = hashlib.sha256()
            # Never forward API credentials to redirects or mirrors.
            req = urllib.request.Request(target, headers={"User-Agent": HEADERS["User-Agent"],
                                                          "Accept": "application/octet-stream"})
            with urllib.request.urlopen(req, timeout=45) as resp, dest.open("wb") as out:
                total = info.get("asset_size") or int(resp.headers.get("Content-Length") or 0)
                if total > MAX_ARCHIVE:
                    raise ValueError("压缩包超过大小限制")
                while True:
                    chunk = resp.read(256 * 1024)
                    if not chunk:
                        break
                    if time.monotonic() - start > 360:
                        raise TimeoutError("下载超时")
                    if out.tell() + len(chunk) > (total or MAX_ARCHIVE):
                        raise ValueError("压缩包长度异常")
                    out.write(chunk)
                    h.update(chunk)
                    on_status(f"{label} 已下载 {out.tell()/1048576:.1f} MB" +
                              (f" / {total/1048576:.1f} MB" if total else ""))
                if total and out.tell() != total:
                    raise ValueError("下载不完整")
            if "sha256:" + h.hexdigest() != digest:
                raise ValueError("SHA-256 校验失败")
            return
        except Exception as exc:
            reason = str(exc)
            if isinstance(exc, (TimeoutError, urllib.error.URLError)) and not isinstance(exc, urllib.error.HTTPError):
                reason = f"网络连接失败，请检查网络或系统代理（{exc}）"
            errors.append(f"{label}：{reason}")
    raise RuntimeError("更新包下载失败，" + "；".join(errors))


def _stage(archive, dest, version):
    with zipfile.ZipFile(archive) as z:
        entries = z.infolist()
        size = sum(e.file_size for e in entries)
        if size > MAX_EXPANDED or len(entries) > 50000:
            raise ValueError("更新包展开后过大")
        if shutil.disk_usage(dest.parent).free < size + 32 * 1024**2:
            raise OSError("磁盘空间不足，无法解压更新包")
        seen = set()
        for e in entries:
            name = e.filename.rstrip("/")
            parts = name.split("/")
            if (any(not part or part.endswith((" ", ".")) or ":" in part or "\\" in part
                    or re.fullmatch(r"(?i)(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?", part) for part in parts)
                    or stat.S_ISLNK(e.external_attr >> 16) or name.casefold() in seen):
                raise ValueError(f"更新包路径无效或重复：{name}")
            seen.add(name.casefold())
        z.extractall(dest)
    roots = list(dest.iterdir())
    src = roots[0] if len(roots) == 1 and roots[0].is_dir() else dest
    required = ["web_ui.py", "web_ui.html", "updater.py", "p2f_runtime.py", "VERSION",
                "agent_demo.py", "skill_links.py", "build_diagnosis.py", "shortcut.py"]
    if (src / "timeless_jewel.py").is_file() or parse_version(version) >= (0, 4, 0):
        required.extend(["timeless_jewel.py", "output/timeless/poe2_timeless_meta.json"])
    # Older releases still support rollback without a Taiwanese catalog.
    has_tw = (src / "output/tw").is_dir()
    prefixes = ["output/", "output/en/"]
    if has_tw:
        prefixes.append("output/tw/")
        required.extend(["output/tw/aliases.json", "output/tw/tools.json"])
        required.extend("output/tw/" + p.relative_to(src / "output/en").as_posix()
                        for p in (src / "output/en").rglob("poe2_*.jsonl"))
    for prefix in prefixes:
        required.extend(prefix + path for path in ("poe2_mods.jsonl", "skills/poe2_skills.jsonl",
                        "uniques/poe2_uniques.jsonl", "passive_tree/poe2_passive_graph.json"))
    for name in required:
        if not (src / name).is_file() or not (src / name).stat().st_size:
            raise ValueError(f"更新包缺少 {name}")
    if (src / "VERSION").read_text(encoding="utf-8").strip().lstrip("vV") != version:
        raise ValueError("包内版本号与所选版本不一致")
    # Use only the staged modules. Importing web_ui does not launch the HTTP server.
    preflight = ("import sys; sys.path.insert(0, '.'); import web_ui, build_diagnosis; "
                 "web_ui.get_db('en'); web_ui.get_db('zh')")
    if has_tw:
        preflight += "; assert web_ui.get_db('tw').lang == 'tw'"
    if (src / "timeless_jewel.py").is_file():
        preflight += "; import timeless_jewel; assert len(timeless_jewel.load_meta()['sockets']) == 60"
    test = subprocess.run([sys.executable, "-I", "-B", "-c", preflight], cwd=src,
                          capture_output=True, timeout=90)
    if test.returncode:
        raise RuntimeError("新版启动预检失败：" + test.stderr.decode("utf8", "replace")[-400:])
    return src


def _same(a, b):
    if not b.is_file() or a.stat().st_size != b.stat().st_size:
        return False
    with a.open("rb") as left, b.open("rb") as right:
        while True:
            chunk = left.read(262144)
            if chunk != right.read(262144):
                return False
            if not chunk:
                return True


def _install(src, job, port, version, on_status):
    if runtime.JOURNAL.exists():
        raise RuntimeError("上次更新待恢复，请重启工作台")
    changes, preserved = [], []
    protected = {name.casefold() for name in USER_PRESERVE_FILES}
    for path in src.rglob("*"):
        if not path.is_file():
            continue
        rel = path.relative_to(src).as_posix()
        lower = rel.casefold()
        if lower.startswith((".p2f/", ".env", "dist/", "userdata/")) or any(
                ("/" + prefix) in ("/" + lower) for prefix in SKIP_PREFIXES):
            continue
        if lower in protected:
            preserved.append(rel)
            if lower not in ("output/custom_logic.md", "output/custom_logic.en.md"):
                continue
            if (ROOT / rel).exists():
                rel = rel[:-3] + ".latest.md"
        dst = ROOT / rel
        if dst.resolve() != dst or dst.is_symlink() or (dst.exists() and not dst.is_file()):
            raise ValueError(f"目标路径异常：{rel}")
        if not _same(path, dst):
            changes.append((rel, path, dst.exists()))
    changes.sort(key=lambda row: row[0] == "VERSION")
    required = sum((ROOT / rel).stat().st_size for rel, _, exists in changes if exists)
    if shutil.disk_usage(ROOT).free < required + 32 * 1024**2:
        raise OSError("磁盘空间不足，无法备份旧版本")
    on_status("正在备份旧版本…")
    for rel, path, exists in changes:
        if exists:
            backup = runtime.BACKUP / rel
            backup.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(ROOT / rel, backup)
        if rel == "start.command" and os.name != "nt":
            path.chmod(0o755)
    result = dict(ok=True, new_version=version, updated_files=len(changes), preserved_files=preserved)
    runtime.write(runtime.JOURNAL, dict(job=job, port=port, result=result,
                  files=[[rel, exists] for rel, _, exists in changes]))
    try:
        for index, (rel, path, _) in enumerate(changes, 1):
            on_status(f"正在安装 {index}/{len(changes)} · {rel}")
            dst = ROOT / rel
            dst.parent.mkdir(parents=True, exist_ok=True)
            runtime.replace(path, dst)
    except Exception as exc:
        runtime.rollback()
        raise RuntimeError(f"写入 {rel} 失败，已恢复原版。{exc}") from exc
    return result


def apply_update(*, job, port, expected, on_status, before_install):
    """Only install a fresh, verified release. The next boot commits the journal."""
    on_status("正在核对官方发布版本…")
    info = check_for_update()
    if not info.get("ok"):
        raise RuntimeError(info["error"])
    if not info["has_update"] or info["latest_version"] != expected:
        raise RuntimeError("版本信息已变化，请重新检查更新")
    if info.get("source") == "mirror_version":
        raise RuntimeError("只能从镜像读取版本号，未能连接 GitHub 核验整合包。请检查网络或系统代理后重试。")
    runtime.STATE.mkdir(exist_ok=True)
    tmp = Path(tempfile.mkdtemp(prefix="stage-", dir=runtime.STATE))
    try:
        archive = tmp / "release.zip"
        _download_with_fallback(info, archive, on_status)
        on_status("正在校验文件并试载中英文数据库…")
        src = _stage(archive, tmp / "files", expected)
        before_install()
        return _install(src, job, port, expected, on_status)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
