#!/usr/bin/env python3
"""
P2F (PoE2 Foundry) 零依赖内置自动更新模块（Python 3.9+ 标准库）
- 自动查询 GitHub Releases 最新版本
- 一键下载 Release 整合包（含国内镜像兜底），安全校验后原地覆盖更新
- 严格保护用户个人文件（.env / runtime_settings.json / unique_tags.json / custom_logic.md）
"""
from __future__ import annotations

import json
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
from typing import Callable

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
    nums = [int(x) for x in re.findall(r"\d+", (v or "").strip())]
    return tuple(nums) if nums else (0,)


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
    }


def _fetch_from_github_api(current: str, timeout: int) -> dict:
    req = urllib.request.Request(LATEST_RELEASE_API, headers=_build_api_headers())
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        data = json.loads(resp.read().decode("utf-8"))

    tag = (data.get("tag_name") or "").strip()
    latest = tag.lstrip("vV") or current

    # 优先选择挂载的 all-in-one.zip 附件，其次回退 GitHub 自动生成的 zipball
    download_url = ""
    asset_name = ""
    asset_size = 0
    for asset in (data.get("assets") or []):
        aname = (asset.get("name") or "").strip()
        if aname.lower().endswith(".zip"):
            download_url = asset.get("browser_download_url") or ""
            asset_name = aname
            asset_size = int(asset.get("size") or 0)
            break
    if not download_url:
        download_url = data.get("zipball_url") or ""
        asset_name = f"poe2-foundry-{tag or latest}.zip"

    return _build_update_payload(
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
    )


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

    download_url = ""
    asset_name = ""
    # 尝试从 expanded_assets 页面找到官方挂载的 .zip 整合包
    try:
        assets_url = f"https://github.com/{GITHUB_REPO}/releases/expanded_assets/{urllib.parse.quote(tag)}"
        areq = urllib.request.Request(assets_url, headers=web_headers)
        with urllib.request.urlopen(areq, timeout=timeout) as aresp:
            html = aresp.read().decode("utf-8", errors="ignore")
        am = re.search(r'href="(/' + re.escape(GITHUB_REPO) + r'/releases/download/[^"]+\.zip)"', html, re.IGNORECASE)
        if am:
            rel_href = am.group(1)
            download_url = f"https://github.com{rel_href}"
            asset_name = urllib.parse.unquote(rel_href.rsplit("/", 1)[-1])
    except Exception:
        pass

    if not download_url:
        download_url = f"https://github.com/{GITHUB_REPO}/archive/refs/tags/{urllib.parse.quote(tag)}.zip"
        asset_name = f"poe2-foundry-{tag}.zip"

    return _build_update_payload(
        current=current,
        tag=tag,
        download_url=download_url,
        asset_name=asset_name,
        release_name=tag,
        release_url=f"https://github.com/{GITHUB_REPO}/releases/tag/{tag}",
        source="github_web",
    )


def _fetch_from_mirror_version(current: str, timeout: int) -> dict:
    """国内网络兜底：通过加速镜像读取仓库 VERSION 文件并指向 tag 归档包。"""
    mirror_url = f"{MIRROR_PREFIX}{RAW_VERSION_URL}"
    req = urllib.request.Request(mirror_url, headers={"User-Agent": "PoE2-Foundry-Updater/1.0"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw_ver = resp.read().decode("utf-8", errors="ignore").strip()
    if not raw_ver or not re.search(r"\d+\.\d+", raw_ver):
        raise RuntimeError(f"镜像返回的 VERSION 内容无效：{raw_ver!r}")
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
        return _fetch_from_github_api(current, timeout)
    except urllib.error.HTTPError as e:
        api_err = f"GitHub API HTTP {e.code}"
    except Exception as e:
        api_err = str(e)

    # API 失败（如共享代理触发 HTTP 403 限流）时，自动回退免限流的网页重定向渠道
    try:
        return _fetch_from_web_redirect(current, timeout)
    except Exception:
        pass

    # 若直连 github.com 也不可达，继续尝试国内镜像读取 VERSION
    try:
        return _fetch_from_mirror_version(current, timeout)
    except Exception as e3:
        return {
            "ok": False,
            "current_version": current,
            "error": f"{api_err}，且备用通道检查失败（{e3}），请稍后重试或前往 GitHub Releases 手动更新",
        }


def _download_with_fallback(
    url: str,
    dest: Path,
    on_status: Callable[[str], None] | None = None,
) -> None:
    """优先直连 GitHub 下载，失败时自动尝试国内加速镜像兜底。"""
    candidates = [
        ("直连 GitHub", url),
        ("加速镜像", f"https://ghfast.top/{url}"),
    ]
    last_err: Exception | None = None
    for label, target in candidates:
        try:
            if on_status:
                on_status(f"正在通过 {label} 下载更新包…")
            req = urllib.request.Request(target, headers={"User-Agent": "PoE2-Foundry-Updater/1.0"})
            with urllib.request.urlopen(req, timeout=90) as resp:
                total = int(resp.headers.get("Content-Length") or 0)
                downloaded = 0
                with dest.open("wb") as f:
                    while True:
                        chunk = resp.read(128 * 1024)
                        if not chunk:
                            break
                        f.write(chunk)
                        downloaded += len(chunk)
                        if on_status and total > 0:
                            pct = min(99, int(downloaded * 100 / total))
                            on_status(f"正在下载更新包（{pct}% · {downloaded / 1048576:.1f}/{total / 1048576:.1f} MB）…")
            if dest.stat().st_size > 10_000 and zipfile.is_zipfile(dest):
                return
            last_err = RuntimeError("下载的文件不是有效的 zip 压缩包")
        except Exception as e:
            last_err = e
    raise RuntimeError(f"更新包下载失败：{last_err}")


def apply_update(
    download_url: str | None = None,
    preserve_user_files: bool = True,
    on_status: Callable[[str], None] | None = None,
) -> dict:
    """下载并安全原地覆盖更新当前项目文件。"""
    if not download_url:
        info = check_for_update()
        if not info.get("ok"):
            raise RuntimeError(info.get("error") or "检查更新失败")
        download_url = info.get("download_url") or ""
        if not download_url:
            raise RuntimeError("未找到可下载的更新压缩包")

    with tempfile.TemporaryDirectory(prefix="p2f_update_") as tmp_str:
        tmp_dir = Path(tmp_str)
        zip_path = tmp_dir / "release.zip"
        _download_with_fallback(download_url, zip_path, on_status=on_status)

        if on_status:
            on_status("正在校验压缩包完整性…")
        extract_dir = tmp_dir / "extracted"
        with zipfile.ZipFile(zip_path, "r") as zf:
            names = [n for n in zf.namelist() if n and not n.startswith("__MACOSX/")]
            if not any(n.endswith("web_ui.py") for n in names):
                raise RuntimeError("更新包校验失败：缺少核心文件 web_ui.py，已取消覆盖。")
            zf.extractall(extract_dir)

        # 剥离顶层单一文件夹（如 PoE2-Foundry-v0.2.0/）
        top_entries = [p for p in extract_dir.iterdir() if p.name != "__MACOSX"]
        src_root = top_entries[0] if (len(top_entries) == 1 and top_entries[0].is_dir()) else extract_dir
        if not (src_root / "web_ui.py").exists():
            raise RuntimeError("解压目录结构异常，未找到 web_ui.py，已取消更新。")

        if on_status:
            on_status("正在安全写入新版本文件（保护你的本地配置）…")

        updated_count = 0
        preserved: list[str] = []

        for src_file in src_root.rglob("*"):
            if not src_file.is_file():
                continue
            rel = src_file.relative_to(src_root).as_posix()
            if any(rel.startswith(pref) or f"/{pref}" in rel for pref in SKIP_PREFIXES):
                continue

            dest_file = ROOT / rel
            if preserve_user_files and rel in USER_PRESERVE_FILES and dest_file.exists():
                preserved.append(rel)
                # 如果是 custom_logic.md，把官方最新版另存一份供参考
                if rel == "output/custom_logic.md":
                    ref_path = ROOT / "output" / "custom_logic.latest.md"
                    ref_path.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(src_file, ref_path)
                continue

            dest_file.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src_file, dest_file)
            updated_count += 1

        # 恢复 macOS 启动脚本可执行权限
        start_cmd = ROOT / "start.command"
        if start_cmd.exists() and os.name != "nt":
            try:
                start_cmd.chmod(start_cmd.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
            except Exception:
                pass

        new_ver = get_local_version()
        if on_status:
            on_status(f"更新完成（v{new_ver}，共更新 {updated_count} 个文件），正在重启服务…")

        return {
            "ok": True,
            "new_version": new_ver,
            "updated_files": updated_count,
            "preserved_files": preserved,
        }
