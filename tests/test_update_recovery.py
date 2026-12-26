"""Offline update regressions. All writes stay under a temporary installation."""
import hashlib
import io
import json
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

import p2f_runtime as runtime
import updater


class UpdateTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.src = self.root / "stage"
        self.src.mkdir()
        state = self.root / ".p2f"
        for target in (
            patch.object(updater, "ROOT", self.root),
            patch.multiple(runtime, ROOT=self.root, STATE=state, JOURNAL=state / "pending.json",
                           BACKUP=state / "backup", RESULT=state / "update.json"),
        ):
            target.start()
            self.addCleanup(target.stop)

    def put(self, directory, name, value):
        path = directory / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(value, encoding="utf8")
        return path

    def install(self):
        return updater._install(self.src, "test-job", 8766, "1.0.1", lambda _: None)

    def test_process_lock_released_after_exit(self):
        path = runtime.STATE / "test.lock"
        lock = runtime.FileLock(path)
        self.addCleanup(lock.close)
        self.assertTrue(lock.acquire())
        script = "import sys,p2f_runtime as r; print(r.FileLock(r.Path(sys.argv[1])).acquire())"
        def available():
            return subprocess.check_output([sys.executable, "-c", script, str(path)],
                                           cwd=Path(__file__).resolve().parents[1]).strip()
        self.assertEqual(available(), b"False")
        lock.close()
        self.assertEqual(available(), b"True")

    def test_commit_preserves_private_data_and_skips_identical(self):
        for name in updater.USER_PRESERVE_FILES:
            self.put(self.root, name, "private")
            self.put(self.src, name, "upstream")
        for folder in (self.root, self.src):
            self.put(folder, "unchanged", "equal")
        self.put(self.src, "VERSION", "1.0.1")
        self.put(self.src, "new.py", "pass")
        result = self.install()
        journal = runtime.read(runtime.JOURNAL)
        self.assertEqual(journal["files"][-1][0], "VERSION")
        self.assertEqual(journal["port"], 8766)
        self.assertNotIn("unchanged", dict(journal["files"]))
        for name in updater.USER_PRESERVE_FILES:
            self.assertEqual((self.root / name).read_text(), "private")
        runtime.commit({"result": result})
        self.assertFalse(runtime.JOURNAL.exists())
        self.assertFalse(runtime.BACKUP.exists())

    def test_blocked_file_rolls_back_prior_writes(self):
        for name in ("web_ui.py", "VERSION"):
            self.put(self.root, name, "old")
            self.put(self.src, name, "new")
        self.put(self.src, "skill_links.py", "new")
        replace = runtime.replace
        def deny_version(src, dest):
            if dest.name == "VERSION":
                raise PermissionError("busy")
            replace(src, dest)
        with patch.object(runtime, "replace", side_effect=deny_version):
            with self.assertRaisesRegex(RuntimeError, "VERSION"):
                self.install()
        self.assertFalse((self.root / "skill_links.py").exists())
        self.assertEqual((self.root / "web_ui.py").read_text(), "old")
        self.assertEqual((self.root / "VERSION").read_text(), "old")
        self.assertFalse(runtime.JOURNAL.exists())

    def test_aborted_install_recovered_before_app_import(self):
        self.put(self.root, "VERSION", "old")
        self.put(self.src, "VERSION", "new")
        self.put(self.src, "extra", "new")
        self.install()
        with patch.object(runtime, "restart", side_effect=SystemExit) as restart:
            with self.assertRaises(SystemExit):
                runtime.launch()
        restart.assert_called_once_with("", 8766)
        self.assertEqual((self.root / "VERSION").read_text(), "old")
        self.assertFalse((self.root / "extra").exists())
        self.assertTrue(runtime.read(runtime.RESULT)["error"])

    def test_package_rejects_incomplete_or_invalid_files(self):
        for name in ("web_ui.py", "../outside", "folder\\item", "con.txt"):
            archive = self.root / "fixture.zip"
            with zipfile.ZipFile(archive, "w") as z:
                z.writestr(name, "test")
            with self.assertRaises(ValueError):
                updater._stage(archive, self.src, "1.0.1")
        self.assertFalse((self.root / "outside").exists())

    def test_mirror_must_match_official_hash(self):
        class Response(io.BytesIO):
            headers = {}
        info = dict(tag_name="v1.0.1", asset_size=4, digest="sha256:" + hashlib.sha256(b"good").hexdigest(),
                    download_url=f"https://github.com/{updater.GITHUB_REPO}/releases/download/v1.0.1/PoE2-Foundry-v1.0.1-all-in-one.zip")
        dest = self.root / "release"
        with patch("urllib.request.urlopen", side_effect=[Response(b"bad!"), Response(b"good")]):
            updater._download_with_fallback(info, dest, lambda _: None)
        self.assertEqual(dest.read_bytes(), b"good")
        with patch("urllib.request.urlopen", side_effect=[Response(b"bad!"), Response(b"bad!")]):
            with self.assertRaisesRegex(RuntimeError, "SHA-256"):
                updater._download_with_fallback(info, dest, lambda _: None)

    def test_only_selected_official_asset_and_version(self):
        payload = {"tag_name": "v1.0.1", "assets": [
            {"name": "other.zip", "browser_download_url": "wrong"},
            {"name": "PoE2-Foundry-v1.0.1-all-in-one.zip", "browser_download_url": "selected"}]}
        with patch("urllib.request.urlopen", return_value=io.BytesIO(json.dumps(payload).encode())):
            self.assertEqual(updater._fetch_from_github_api("1.0.0", 1)["download_url"], "selected")
        with patch.object(updater, "check_for_update", return_value=dict(ok=True, has_update=True, latest_version="1.0.2")):
            with self.assertRaisesRegex(RuntimeError, "版本信息"):
                updater.apply_update(job="x", port=8766, expected="1.0.1", on_status=lambda _: None, before_install=lambda: None)
        with self.assertRaises(ValueError):
            updater.parse_version("v1.0.1-beta2")


if __name__ == "__main__":
    unittest.main()
