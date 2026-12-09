#!/usr/bin/env python3
"""
P2F (PoE2 Foundry) 桌面启动图标生成器 & 智能启动器（零第三方依赖，Python 3.9+ 标准库）
- 自动识别 macOS / Windows / Linux 并在桌面创建带 P2F 图标的启动快捷方式
- 双击图标时若服务已在运行则直接打开浏览器，否则启动 web_ui.py
"""
from __future__ import annotations

import json
import os
import plistlib
import shlex
import shutil
import struct
import subprocess
import sys
import tempfile
import urllib.request
import webbrowser
from pathlib import Path

ROOT = Path(__file__).resolve().parent
ICON_PNG = ROOT / "assets" / "p2f-icon.png"
ICON_ICO = ROOT / "assets" / "p2f-icon.ico"
WEB_UI = ROOT / "web_ui.py"
APP_NAME = "PoE2 Foundry"


def png_to_ico(png_bytes: bytes) -> bytes:
    """将 PNG 字节封装为 Windows Vista+ 原生支持的 PNG-in-ICO 图标格式。"""
    if len(png_bytes) < 24 or png_bytes[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError("无效的 PNG 图标文件")
    w, h = struct.unpack(">II", png_bytes[16:24])
    ico_w = 0 if w >= 256 else w
    ico_h = 0 if h >= 256 else h
    header = struct.pack("<HHH", 0, 1, 1)
    entry = struct.pack("<BBBBHHII", ico_w, ico_h, 0, 0, 1, 32, len(png_bytes), 22)
    return header + entry + png_bytes


def _build_macos_icns(png_path: Path, icns_path: Path) -> bool:
    """利用 macOS 自带 sips + iconutil 生成 .icns 图标。"""
    if not png_path.exists():
        return False
    if not (shutil.which("sips") and shutil.which("iconutil")):
        return False
    try:
        with tempfile.TemporaryDirectory() as tmp:
            iconset = Path(tmp) / "p2f.iconset"
            iconset.mkdir(parents=True, exist_ok=True)
            sizes = [
                (16, "icon_16x16.png"),
                (32, "icon_16x16@2x.png"),
                (32, "icon_32x32.png"),
                (64, "icon_32x32@2x.png"),
                (128, "icon_128x128.png"),
                (256, "icon_128x128@2x.png"),
                (256, "icon_256x256.png"),
                (512, "icon_256x256@2x.png"),
                (512, "icon_512x512.png"),
            ]
            for px, name in sizes:
                subprocess.run(
                    ["sips", "-z", str(px), str(px), str(png_path), "--out", str(iconset / name)],
                    check=True,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                )
            icns_path.parent.mkdir(parents=True, exist_ok=True)
            subprocess.run(
                ["iconutil", "-c", "icns", str(iconset), "-o", str(icns_path)],
                check=True,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
        return icns_path.exists()
    except Exception:
        return False


def _create_macos_shortcut(desktop_dir: Path) -> dict:
    app_dir = desktop_dir / f"{APP_NAME}.app"
    contents = app_dir / "Contents"
    macos_dir = contents / "MacOS"
    res_dir = contents / "Resources"
    macos_dir.mkdir(parents=True, exist_ok=True)
    res_dir.mkdir(parents=True, exist_ok=True)

    has_icon = _build_macos_icns(ICON_PNG, res_dir / "p2f-icon.icns")
    plist_data = {
        "CFBundleName": APP_NAME,
        "CFBundleDisplayName": APP_NAME,
        "CFBundleIdentifier": "io.poe2foundry.launcher",
        "CFBundleVersion": "1.0",
        "CFBundleShortVersionString": "1.0",
        "CFBundleExecutable": APP_NAME,
        "CFBundlePackageType": "APPL",
        "LSUIElement": True,
    }
    if has_icon:
        plist_data["CFBundleIconFile"] = "p2f-icon"
    with (contents / "Info.plist").open("wb") as f:
        plistlib.dump(plist_data, f)

    py_bin = shlex.quote(sys.executable)
    script_path = shlex.quote(str(Path(__file__).resolve()))
    root_path = shlex.quote(str(ROOT))
    launcher = macos_dir / APP_NAME
    launcher.write_text(
        "#!/bin/zsh\n"
        'export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"\n'
        f"cd {root_path} || exit 1\n"
        f"nohup {py_bin} -u {script_path} --launch >/tmp/poe2-foundry.log 2>&1 &\n",
        encoding="utf-8",
    )
    os.chmod(launcher, 0o755)
    # 刷新 .app 包时间戳，让 Finder / LaunchServices 感知到这个新包。
    # 用 os.utime 而不是外部 touch：等价效果，且不依赖系统命令（Windows 上没有 touch）。
    try:
        os.utime(app_dir, None)
    except OSError:
        pass
    return {
        "ok": True,
        "platform": "macOS",
        "path": str(app_dir),
        "message": f"已在桌面创建启动应用：{app_dir.name}",
    }


def _create_windows_shortcut(desktop_dir: Path) -> dict:
    desktop_dir.mkdir(parents=True, exist_ok=True)
    lnk_path = desktop_dir / f"{APP_NAME}.lnk"

    icon_target = ""
    if ICON_PNG.exists():
        ICON_ICO.write_bytes(png_to_ico(ICON_PNG.read_bytes()))
        icon_target = str(ICON_ICO)

    py_exe = Path(sys.executable)
    pyw_exe = py_exe.with_name("pythonw.exe")
    runner = str(pyw_exe if pyw_exe.exists() else py_exe)
    args = f'"{Path(__file__).resolve()}" --launch'

    def _ps_quote(s: str) -> str:
        return "'" + s.replace("'", "''") + "'"

    ps_lines = [
        "$WshShell = New-Object -ComObject WScript.Shell",
        f"$Shortcut = $WshShell.CreateShortcut({_ps_quote(str(lnk_path))})",
        f"$Shortcut.TargetPath = {_ps_quote(runner)}",
        f"$Shortcut.Arguments = {_ps_quote(args)}",
        f"$Shortcut.WorkingDirectory = {_ps_quote(str(ROOT))}",
        "$Shortcut.WindowStyle = 7",
        f"$Shortcut.Description = {_ps_quote('PoE2 Foundry 本地工作台')}",
    ]
    if icon_target:
        ps_lines.append(f"$Shortcut.IconLocation = {_ps_quote(icon_target)}")
    ps_lines.append("$Shortcut.Save()")

    subprocess.run(
        ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", "; ".join(ps_lines)],
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        text=True,
    )
    return {
        "ok": True,
        "platform": "Windows",
        "path": str(lnk_path),
        "message": f"已在桌面创建快捷方式：{lnk_path.name}",
    }


def _create_linux_shortcut(desktop_dir: Path) -> dict:
    desktop_dir.mkdir(parents=True, exist_ok=True)
    entry_path = desktop_dir / "poe2-foundry.desktop"
    py_bin = shlex.quote(sys.executable)
    script_path = shlex.quote(str(Path(__file__).resolve()))
    lines = [
        "[Desktop Entry]",
        "Type=Application",
        f"Name={APP_NAME}",
        f"Exec={py_bin} -u {script_path} --launch",
        f"Path={ROOT}",
        "Terminal=false",
        "Categories=Utility;",
    ]
    if ICON_PNG.exists():
        lines.append(f"Icon={ICON_PNG}")
    entry_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    os.chmod(entry_path, 0o755)
    return {
        "ok": True,
        "platform": "Linux",
        "path": str(entry_path),
        "message": f"已在桌面创建启动图标：{entry_path.name}",
    }


def create_desktop_shortcut(
    desktop_dir: Path | None = None,
    platform_name: str | None = None,
) -> dict:
    """按当前操作系统在桌面生成 PoE2 Foundry 启动图标。"""
    target_dir = desktop_dir or (Path.home() / "Desktop")
    plat = (platform_name or sys.platform).lower()
    if plat == "darwin":
        return _create_macos_shortcut(target_dir)
    if plat in ("win32", "cygwin"):
        return _create_windows_shortcut(target_dir)
    if plat.startswith("linux"):
        return _create_linux_shortcut(target_dir)
    raise RuntimeError(f"暂不支持自动创建桌面图标的系统：{plat}")


def launch_app(port: int = 8765) -> int:
    """智能启动：若本地服务已在运行则直接打开浏览器，否则启动 web_ui.py。"""
    url = f"http://127.0.0.1:{port}"
    try:
        with urllib.request.urlopen(f"{url}/api/config", timeout=1.5) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            if isinstance(data, dict) and "version" in data:
                webbrowser.open(url)
                return 0
    except Exception:
        pass
    os.execv(sys.executable, [sys.executable, "-u", str(WEB_UI)])
    return 0


if __name__ == "__main__":
    if "--launch" in sys.argv:
        raise SystemExit(launch_app())
    print(json.dumps(create_desktop_shortcut(), ensure_ascii=False, indent=2))
