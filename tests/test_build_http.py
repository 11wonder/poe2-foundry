"""Synthetic contract tests: no configuration, network or real installation."""
from __future__ import annotations

from email.message import Message
import io
import json
from pathlib import Path
import sys
import tempfile
import threading
from types import ModuleType, SimpleNamespace
import unittest
from unittest.mock import patch

import build_http as app


class Headers(Message):
    def __init__(self, values=None):
        super().__init__()
        for key, value in (values or {}).items():
            self[key] = value


class Handler:
    def __init__(self, method="GET", body=b"", headers=None, client="127.0.0.1", port=8765):
        self.headers = Headers(headers)
        self.rfile = io.BytesIO(body)
        self.client_address = (client, 12345)
        self.server = SimpleNamespace(server_port=port)
        self.response = None

    def _send_json(self, obj, status=200):
        self.response = (status, obj)


def module(name, **attributes):
    result = ModuleType(name)
    result.__dict__.update(attributes)
    return result


def fake_modules(**entries):
    return patch.dict(sys.modules, entries)


class GetRouteTests(unittest.TestCase):
    def test_catalog_and_asset_routes_are_delegated_lazily(self):
        calls = []
        catalog = module(
            "build_catalog",
            gear_catalog=lambda: calls.append("catalog") or {"gear": []},
            item_index=lambda: calls.append("items") or {"items": []},
        )
        reference = module(
            "build_reference",
            reference=lambda: calls.append("reference") or {"nodes": {}},
        )
        with fake_modules(build_catalog=catalog, build_reference=reference):
            for path, expected in (
                ("/assets/ninja-index.json", {"nodes": {}}),
                ("/assets/pob-items.json", {"items": []}),
                ("/api/build/catalog", {"gear": []}),
            ):
                handler = Handler()
                self.assertTrue(app.handle_get(handler, path))
                self.assertEqual(handler.response, (200, expected))
        self.assertEqual(calls, ["reference", "items", "catalog"])

    def test_status_combines_engine_gems_and_installer(self):
        engine = module("pob_adapter", status=lambda: {"available": True})
        reference = module("build_reference", gem_status=lambda: {"available": False})
        with fake_modules(pob_adapter=engine, build_reference=reference), patch.object(
            app, "pob_install_status", return_value={"running": False}
        ):
            handler = Handler()
            self.assertTrue(app.handle_get(handler, "/api/build/status"))
            self.assertEqual(handler.response, (200, {
                "engine": {"available": True},
                "gems": {"available": False},
                "installer": {"running": False},
            }))

    def test_installer_status_requires_loopback_and_host(self):
        with patch.object(app, "pob_install_status", return_value={"running": True}) as status:
            handler = Handler(headers={"Host": "127.0.0.1:8765"})
            self.assertTrue(app.handle_get(handler, "/api/build/install-pob2"))
            self.assertEqual(handler.response, (200, {"running": True}))
            for bad in (
                Handler(client="192.0.2.1", headers={"Host": "127.0.0.1:8765"}),
                Handler(headers={"Host": "other.invalid"}),
                Handler(headers={"Host": "127.0.0.1:9999"}),
            ):
                self.assertTrue(app.handle_get(bad, "/api/build/install-pob2"))
                self.assertEqual(bad.response, (403, {"error": "Local requests only"}))
            self.assertEqual(status.call_count, 1)

    def test_unrelated_and_official_routes_are_not_claimed(self):
        for path in (
            "/api/build/import", "/api/builds", "/api/chat",
            "/assets/build-model.js", "/",
        ):
            self.assertFalse(app.handle_get(Handler(), path))
            self.assertFalse(app.handle_post(Handler(), path))
            self.assertFalse(app.handle_get(Handler(), "/api/build/compare"))


class InstallGemTests(unittest.TestCase):
    def test_local_octet_stream_only_and_fixed_size_limit(self):
        install = module("tools.install_build_gems", install_gems_bytes=lambda data: {"bytes": len(data)})
        tools = module("tools")
        tools.__path__ = []
        with fake_modules(tools=tools, **{"tools.install_build_gems": install}):
            handler = Handler(headers={
                "Origin": "http://127.0.0.1:8765", "Content-Type": "application/octet-stream",
                "Content-Length": "0",
            })
            self.assertTrue(app.handle_post(handler, "/api/build/install-gems"))
            self.assertEqual(handler.response[0], 400)
            for headers in (
                {},
                {"Origin": "https://other.invalid", "Content-Type": "application/octet-stream"},
                {"Origin": "http://127.0.0.1:8765", "Content-Type": "application/json"},
            ):
                handler = Handler(headers=headers)
                self.assertEqual(app.handle_post(handler, "/api/build/install-gems"), True)
                self.assertEqual(handler.response[0], 403)
            remote = Handler(client="192.0.2.1", headers={
                "Origin": "http://127.0.0.1:8765", "Content-Type": "application/octet-stream",
            })
            self.assertTrue(app.handle_post(remote, "/api/build/install-gems"))
            self.assertEqual(remote.response[0], 403)
            handler = Handler(body=b"synthetic", headers={
                "Origin": "http://localhost:8765", "Content-Type": "application/octet-stream",
                "Content-Length": "9",
            })
            self.assertTrue(app.handle_post(handler, "/api/build/install-gems"))
            self.assertEqual(handler.response, (200, {"bytes": 9}))

    def test_invalid_upload_reports_400(self):
        tools = module("tools")
        tools.__path__ = []
        install = module("tools.install_build_gems", install_gems_bytes=lambda data: (_ for _ in ()).throw(ValueError("bad")))
        with fake_modules(tools=tools, **{"tools.install_build_gems": install}):
            for body, length in ((b"", "0"), (b"x", "2097153"), (b"x", "bad")):
                handler = Handler(body=body, headers={
                    "Origin": "http://127.0.0.1:8765", "Content-Type": "application/octet-stream",
                    "Content-Length": length,
                })
                self.assertTrue(app.handle_post(handler, "/api/build/install-gems"))
                self.assertEqual(handler.response[0], 400)
                self.assertIn("0.26.0", handler.response[1]["error"])


class InstallPob2Tests(unittest.TestCase):
    def post(self, payload=b'{"confirm":true}', **changes):
        values = {
            "Host": "127.0.0.1:8765", "Origin": "http://127.0.0.1:8765",
            "Content-Type": "application/json", "Content-Length": str(len(payload)),
        }
        values.update(changes)
        return Handler(method="POST", body=payload, headers=values)

    def test_requires_exact_local_origin_host_type_and_confirmation(self):
        with patch.object(app, "start_pob_install", return_value={"running": True}) as start:
            for changes in (
                {"Host": "other.invalid"}, {"Origin": "https://other.invalid"},
                {"Origin": "http://127.0.0.1:8766"}, {"Content-Type": "text/plain"},
            ):
                handler = self.post(**changes)
                self.assertTrue(app.handle_post(handler, "/api/build/install-pob2"))
                self.assertEqual(handler.response[0], 403)
                start.assert_not_called()
            remote = self.post()
            remote.client_address = ("192.0.2.1", 12345)
            app.handle_post(remote, "/api/build/install-pob2")
            self.assertEqual(remote.response[0], 403)
            for payload in (
                b"{}", b'{"confirm":1}', b'{"confirm":true,"path":"x"}',
                b"[]", b'"x"', b"x" * 129, b"not-json",
            ):
                handler = self.post(payload)
                self.assertTrue(app.handle_post(handler, "/api/build/install-pob2"))
                self.assertEqual(handler.response[0], 400)
            start.assert_not_called()
            handler = self.post()
            self.assertTrue(app.handle_post(handler, "/api/build/install-pob2"))
            self.assertEqual(handler.response, (202, {"running": True}))
            start.assert_called_once_with()

    def test_status_rejects_preexisting_or_unsupported_engine(self):
        state = {"running": False, "done": False, "status": "", "error": ""}
        with tempfile.TemporaryDirectory() as directory:
            dest = Path(directory) / "engine"
            dest.mkdir()
            installer = module(
                "tools.install_pob2", DEST=dest,
                platform_check=lambda: None,
            )
            engine = module("pob_adapter", status=lambda: {"available": False})
            with fake_modules(**{"tools.install_pob2": installer, "pob_adapter": engine}), \
                    patch.object(app, "POB_INSTALL_STATE", state), \
                    patch.dict(app.os.environ, {"P2F_POB_ROOT": "", "P2F_BRIDGE_DIR": ""}):
                result = app.pob_install_status()
                self.assertFalse(result["canInstall"])
                self.assertIn("不会覆盖", result["reason"])
                with patch.object(installer, "platform_check", side_effect=ValueError("此平台不支持")):
                    self.assertEqual(app.pob_install_status()["reason"], "此平台不支持")

    def test_fixed_script_progress_single_task_and_retry(self):
        state = {"running": False, "done": False, "status": "", "error": ""}
        tasks, calls = [], []

        class Thread:
            def __init__(self, target, daemon):
                self.target = target

            def start(self):
                tasks.append(self.target)

        class Process:
            def __init__(self, output, code):
                self.stdout = io.StringIO(output)
                self.code = code

            def __enter__(self):
                return self

            def __exit__(self, *exc):
                self.stdout.close()

            def wait(self):
                return self.code

        def popen(args, **kwargs):
            calls.append((args, kwargs))
            if len(calls) == 1:
                return Process("安装检查未通过：网络不可用\nhttps://example.invalid/a\n", 1)
            return Process("正在计算合成角色…\n实算自检通过\n", 0)

        with patch.object(app, "POB_INSTALL_STATE", state), \
                patch.object(app, "pob_install_status", return_value={"canInstall": True}), \
                patch.object(app.threading, "Thread", Thread), \
                patch.object(app.subprocess, "Popen", side_effect=popen), \
                patch.dict(app.os.environ, {"API_KEY": "synthetic-only"}):
            self.assertTrue(app.start_pob_install()["running"])
            self.assertTrue(app.start_pob_install()["running"])
            self.assertEqual(len(tasks), 1)
            tasks.pop(0)()
            self.assertFalse(state["running"])
            self.assertEqual(state["error"], "安装检查未通过：网络不可用")
            app.start_pob_install()
            tasks.pop(0)()
            self.assertTrue(state["done"])
            self.assertEqual(state["status"], "实算自检通过")
            self.assertTrue(app.start_pob_install()["done"])
            self.assertFalse(tasks)
        for args, kwargs in calls:
            self.assertEqual(Path(args[-1]), app.ROOT / "tools" / "install_pob2.py")
            self.assertEqual(args[1:-1], ["-E", "-s", "-u", "-B", "-X", "utf8"])
            self.assertNotIn("API_KEY", kwargs["env"])
            self.assertEqual(kwargs["stdin"], app.subprocess.DEVNULL)
            self.assertNotIn("shell", kwargs)


class CompareTests(unittest.TestCase):
    def test_local_json_compare_and_error_mapping(self):
        seen = []
        engine = module("pob_adapter", compare=lambda data: seen.append(data) or {"dps": 1})
        with fake_modules(pob_adapter=engine):
            remote = Handler(client="192.0.2.1", headers={"Content-Type": "application/json"})
            self.assertTrue(app.handle_post(remote, "/api/build/compare"))
            self.assertEqual(remote.response[0], 403)
            for headers in (
                {"Content-Type": "application/json", "Origin": "http://other.invalid"},
                {"Content-Type": "text/plain"},
            ):
                handler = Handler(headers=headers)
                self.assertTrue(app.handle_post(handler, "/api/build/compare"))
                self.assertEqual(handler.response[0], 403)
            handler = Handler(headers={"Content-Type": "application/json", "Content-Length": "2"}, body=b"{}")
            self.assertTrue(app.handle_post(handler, "/api/build/compare"))
            self.assertEqual(handler.response, (200, {"dps": 1}))
            self.assertEqual(seen, [{}])

    def test_compare_enforces_object_and_20_mib_limit(self):
        engine = module("pob_adapter", compare=lambda data: {"error": "synthetic"})
        with fake_modules(pob_adapter=engine):
            for payload, length in ((b"[]", "2"), (b"{}", "20971521"), (b"{}", "0")):
                handler = Handler(body=payload, headers={"Content-Type": "application/json", "Content-Length": length})
                self.assertTrue(app.handle_post(handler, "/api/build/compare"))
                self.assertEqual(handler.response[0], 400)
            handler = Handler(body=b"{}", headers={"Content-Type": "application/json", "Content-Length": "2"})
            self.assertTrue(app.handle_post(handler, "/api/build/compare"))
            self.assertEqual(handler.response, (400, {"error": "synthetic"}))


if __name__ == "__main__":
    unittest.main()
