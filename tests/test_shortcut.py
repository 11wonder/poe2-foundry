"""桌面快捷方式生成器的行为测试（零第三方依赖）。"""
from __future__ import annotations

import os
import plistlib
import struct
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import shortcut  # noqa: E402


class ShortcutTests(unittest.TestCase):
    def test_png_to_ico_header_and_validation(self):
        png_path = ROOT / "assets" / "p2f-icon.png"
        ico_bytes = shortcut.png_to_ico(png_path.read_bytes())
        reserved, kind, count = struct.unpack("<HHH", ico_bytes[:6])
        self.assertEqual((reserved, kind, count), (0, 1, 1))
        self.assertEqual(ico_bytes[22:30], b"\x89PNG\r\n\x1a\n")

        with self.assertRaises(ValueError):
            shortcut.png_to_ico(b"not a png")

    def test_create_macos_shortcut_bundle(self):
        with tempfile.TemporaryDirectory() as tmp:
            desktop = Path(tmp)
            res = shortcut.create_desktop_shortcut(desktop_dir=desktop, platform_name="darwin")
            self.assertTrue(res["ok"])
            self.assertEqual(res["platform"], "macOS")
            app_dir = desktop / "PoE2 Foundry.app"
            self.assertTrue(app_dir.is_dir())
            plist_path = app_dir / "Contents" / "Info.plist"
            self.assertTrue(plist_path.exists())
            with plist_path.open("rb") as f:
                info = plistlib.load(f)
            self.assertEqual(info["CFBundleExecutable"], "PoE2 Foundry")
            launcher = app_dir / "Contents" / "MacOS" / "PoE2 Foundry"
            self.assertTrue(os.access(launcher, os.X_OK))
            self.assertIn("--launch", launcher.read_text(encoding="utf-8"))

    def test_create_linux_desktop_entry(self):
        with tempfile.TemporaryDirectory() as tmp:
            desktop = Path(tmp)
            res = shortcut.create_desktop_shortcut(desktop_dir=desktop, platform_name="linux")
            self.assertTrue(res["ok"])
            self.assertEqual(res["platform"], "Linux")
            entry = desktop / "poe2-foundry.desktop"
            self.assertTrue(entry.exists())
            self.assertTrue(os.access(entry, os.X_OK))
            self.assertIn("--launch", entry.read_text(encoding="utf-8"))

    def test_create_windows_shortcut_invokes_powershell(self):
        with tempfile.TemporaryDirectory() as tmp:
            desktop = Path(tmp)
            with mock.patch.object(shortcut, "ICON_ICO", desktop / "p2f-icon.ico"), \
                 mock.patch.object(shortcut.subprocess, "run") as m_run:
                res = shortcut.create_desktop_shortcut(desktop_dir=desktop, platform_name="win32")
            self.assertTrue(res["ok"])
            self.assertEqual(res["platform"], "Windows")
            self.assertTrue((desktop / "p2f-icon.ico").exists())
            m_run.assert_called_once()
            cmd = m_run.call_args[0][0]
            self.assertEqual(cmd[0], "powershell")
            self.assertIn("PoE2 Foundry.lnk", " ".join(cmd))

    def test_unsupported_platform_raises(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(RuntimeError):
                shortcut.create_desktop_shortcut(desktop_dir=Path(tmp), platform_name="plan9")


if __name__ == "__main__":
    unittest.main()
