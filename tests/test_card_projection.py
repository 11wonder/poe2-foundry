"""Transient inline-XML card projection contracts; no browser, network or saves."""
from __future__ import annotations

import base64
import builtins
from email.message import Message
import io
import json
from pathlib import Path
import sys
from types import ModuleType, SimpleNamespace
import unittest
from unittest.mock import patch
import xml.etree.ElementTree as ET
import zlib

import build_http as app
import build_diagnosis

ROOT = Path(__file__).resolve().parents[1]


class Headers(Message):
    def __init__(self, values=None):
        super().__init__()
        for key, value in (values or {}).items():
            self[key] = value


class Handler:
    def __init__(self, body=None, headers=None, client="127.0.0.1", port=8765):
        payload = json.dumps(body, ensure_ascii=False).encode("utf-8") if body is not None else b""
        values = {"Content-Type": "application/json", "Content-Length": str(len(payload))}
        values.update(headers or {})
        self.headers = Headers(values)
        self.rfile = io.BytesIO(payload)
        self.client_address = (client, 12345)
        self.server = SimpleNamespace(server_port=port)
        self.response = None

    def _send_json(self, obj, status=200):
        self.response = (status, obj)


def fake_web_ui(passive_nodes=None):
    calls = []
    db = SimpleNamespace(
        lang="zh", uniques=[], bases=[], skills=[], passive_nodes=passive_nodes or {},
        passive_class_options=[], passive_ascendancy_starts={}, ascendancies=[],
    )
    module = ModuleType("web_ui")
    module.get_db = lambda lang: calls.append(lang) or db
    return module, calls


class ProjectValidationTests(unittest.TestCase):
    def test_requires_loopback_origin_and_json(self):
        body = {"xml": "<PathOfBuilding2><Build/></PathOfBuilding2>", "lang": "zh"}
        cases = [
            (Handler(body, client="192.0.2.1"), 403),
            (Handler(body, headers={"Origin": "https://other.invalid"}), 403),
            (Handler(body, headers={"Content-Type": "text/plain"}), 403),
        ]
        for handler, expected in cases:
            self.assertTrue(app.handle_post(handler, "/api/build/project"))
            self.assertEqual(handler.response[0], expected)

    def test_strict_request_shape_and_language(self):
        for body in (
            {}, {"xml": "<PathOfBuilding2><Build/></PathOfBuilding2>"},
            {"xml": "<PathOfBuilding2><Build/></PathOfBuilding2>", "lang": "fr"},
            {"xml": "<PathOfBuilding2><Build/></PathOfBuilding2>", "lang": "zh", "url": "https://pobb.in/x"},
            {"xml": "<PathOfBuilding2><Build/></PathOfBuilding2>", "lang": None},
            [], "text",
        ):
            handler = Handler(body)
            self.assertTrue(app.handle_post(handler, "/api/build/project"))
            self.assertEqual(handler.response[0], 400, body)

    def test_rejects_urls_codes_entities_and_non_build_xml(self):
        invalid = (
            "https://pobb.in/example/raw",
            "eNrtfWtz",
            '<PathOfBuilding2><Build url="https://example.invalid"/></PathOfBuilding2>',
            '<PathOfBuilding2><Build note="pobb.in/x"/></PathOfBuilding2>',
            '<!DOCTYPE PathOfBuilding2 [<!ENTITY x "boom">]><PathOfBuilding2><Build>&x;</Build></PathOfBuilding2>',
            "<PathOfBuilding2><Build></PathOfBuilding2>",
            "<Other><Build/></Other>",
            "<PathOfBuilding2/>",
            "",
        )
        for xml in invalid:
            handler = Handler({"xml": xml, "lang": "zh"})
            self.assertTrue(app.handle_post(handler, "/api/build/project"))
            self.assertEqual(handler.response[0], 400, xml[:60])

    def test_json_limit_is_checked_before_reading(self):
        handler = Handler(headers={"Content-Length": str(app.MAX_PROJECT_BYTES + 1)})
        self.assertTrue(app.handle_post(handler, "/api/build/project"))
        self.assertEqual(handler.response[0], 400)
        self.assertEqual(handler.rfile.tell(), 0)

    def test_other_routes_remain_unclaimed(self):
        for path in ("/api/build/import", "/api/builds", "/api/chat"):
            self.assertFalse(app.handle_post(Handler(), path))


class OfficialProjectionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        encoded = (ROOT / "examples" / "ritualist-94.txt").read_text(encoding="utf-8").strip()
        cls.xml = zlib.decompress(base64.urlsafe_b64decode(encoded + "=" * (-len(encoded) % 4))).decode("utf-8")

    def test_official_example_projects_cards_and_tree_without_side_effects(self):
        root = ET.fromstring(self.xml)
        node_ids = {
            node_id
            for spec in root.findall("./Tree/Spec")
            for node_id in (spec.get("nodes") or "").split(",")
            if node_id.strip().isdigit()
        }
        self.assertGreaterEqual(len(node_ids), 127)
        web, calls = fake_web_ui({
            node_id: {"name": "Synthetic Passive", "node_type": "Normal", "stats": []}
            for node_id in node_ids
        })
        real_open = builtins.open

        def read_only_open(file, mode="r", *args, **kwargs):
            if any(flag in mode for flag in "wax+"):
                raise AssertionError("projection attempted a file write")
            return real_open(file, mode, *args, **kwargs)

        with patch.dict(sys.modules, {"web_ui": web}), \
                patch("urllib.request.urlopen", side_effect=AssertionError("network forbidden")) as network, \
                patch.object(build_diagnosis, "save_build_record", side_effect=AssertionError("save forbidden")) as save, \
                patch.object(Path, "write_text", side_effect=AssertionError("write forbidden")), \
                patch.object(Path, "write_bytes", side_effect=AssertionError("write forbidden")), \
                patch.object(builtins, "open", side_effect=read_only_open):
            handler = Handler({"xml": self.xml, "lang": "zh"})
            self.assertTrue(app.handle_post(handler, "/api/build/project"))
        self.assertEqual(calls, ["zh"])
        network.assert_not_called()
        save.assert_not_called()
        status, result = handler.response
        self.assertEqual(status, 200, result)
        self.assertEqual(set(result), {"snapshot", "checks"})
        snapshot = result["snapshot"]
        self.assertNotIn("source", snapshot)
        self.assertNotIn("source_key", snapshot)
        self.assertNotIn("passive_hashes", snapshot)
        self.assertEqual(snapshot["character"]["level"], 94)
        self.assertNotIn("name", snapshot["character"])
        self.assertNotIn("account", snapshot["character"])
        self.assertTrue(snapshot["items"])
        self.assertTrue(any(item.get("skill_details") for item in snapshot["items"]))
        self.assertGreaterEqual(len(snapshot["tree_build"]["passives"]), 127)
        self.assertTrue(result["checks"])
        serialized = json.dumps(result, ensure_ascii=False)
        self.assertNotIn("<PathOfBuilding2", serialized)
        self.assertNotIn("pob:", serialized)
        self.assertNotIn("characterName", serialized)
        self.assertNotIn("source_pob_code", serialized)

    def test_projection_whitelist_drops_raw_item_panels(self):
        snapshot = {
            "source": "pob", "source_key": "pob:secret", "source_label": "raw",
            "passive_hashes": ["123"],
            "character": {"name": "Secret", "account": "account", "level": 94},
            "items": [{"slot": "Weapon", "name": "Item", "panel_values": {"raw": 1}, "panel": []}],
        }
        projected = app._project_snapshot(snapshot)
        self.assertEqual(projected["character"], {"level": 94})
        self.assertEqual(projected["items"], [{"slot": "Weapon", "name": "Item", "panel": []}])
        self.assertNotIn("source_key", projected)
        self.assertNotIn("passive_hashes", projected)


if __name__ == "__main__":
    unittest.main()
