import base64
import gzip
import json
import shutil
import subprocess
import unittest
from pathlib import Path

import timeless_jewel as tj
from frontend import SCRIPTS, bundle
from tests.server_harness import HttpServerTestCase


class TimelessJewelTests(HttpServerTestCase):
    def test_meta_completeness_and_trilingual_coverage(self):
        meta = tj.load_meta()
        self.assertEqual(len(meta["sockets"]), 60)
        self.assertEqual(len(meta["pools"]["6"]), 37)
        self.assertEqual(len(meta["pools"]["7"]), 29)
        self.assertEqual(len(meta["overrides"]), 25)
        self.assertEqual(len(meta["passives"]), 101)
        for pid, p in meta["passives"].items():
            for lang in ("zh", "tw", "en"):
                self.assertTrue(p["name"].get(lang), f"missing {lang} name for {pid}")
                self.assertTrue(p["stats"].get(lang), f"missing {lang} stats for {pid}")

    def test_known_undying_hate_seeds_exact_counts(self):
        cases = [
            (17814, 38615, {"abyss_notable_8": 3, "abyss_notable_23": 3, "abyss_notable_1": 2}),
            (11604, 38615, {"abyss_notable_8": 5, "abyss_notable_1": 1}),
            (28156, 38615, {"abyss_notable_23": 6}),
            (19350, 31683, {"abyss_notable_8": 5}),
            (15456, 60735, {"abyss_notable_8": 4, "abyss_notable_1": 3}),
            (21775, 31683, {"abyss_notable_8": 2, "abyss_notable_23": 3, "abyss_notable_1": 3}),
        ]
        for seed, socket_id, expected in cases:
            with self.subTest(seed=seed, socket_id=socket_id):
                res = tj.inspect_seed(7, seed, socket_id, lang="zh")
                for lid, cnt in expected.items():
                    self.assertEqual(res["counts"].get(lid), cnt)

    def test_heroic_tragedy_and_desecrated_overrides(self):
        res_ht = tj.inspect_seed(6, 4050, 38615, conqueror="vorana", lang="en")
        self.assertEqual(len(res_ht["notables"]), 17)
        self.assertEqual(res_ht["conqueror"], "vorana")

        res_ov = tj.inspect_seed(
            7, 17814, 38615,
            override1="AbyssJewelHistoricOverrideNotable_T_T_1",
            override2="AbyssJewelHistoricOverrideNotable_T_T_2",
            lang="zh",
        )
        ov_nodes = [r for r in res_ov["notables"] if r["isOverride"]]
        self.assertEqual(len(ov_nodes), 2)
        self.assertEqual(
            {r["legionId"] for r in ov_nodes},
            {"AbyssJewelHistoricOverrideNotable_T_T_1", "AbyssJewelHistoricOverrideNotable_T_T_2"},
        )

    def test_trade_url_payload_and_batching(self):
        batches = tj.build_trade_batches(
            7,
            [17814, 11604, 15456, 19350, 28156],
            conqueror="amanamu",
            league="Conquerors of Wraeclast",
            buyout_only=True,
            batch_size=4,
        )
        self.assertEqual(len(batches), 2)
        self.assertEqual(batches[0]["seeds"], [17814, 11604, 15456, 19350])
        self.assertEqual(batches[1]["seeds"], [28156])

        encoded = batches[0]["url"].rsplit("/", 1)[-1]
        decoded = json.loads(gzip.decompress(base64.urlsafe_b64decode(encoded)).decode("utf-8"))
        self.assertEqual(decoded["name"], "Undying Hate")
        self.assertEqual(decoded["status"], {"option": "securable"})
        filters = decoded["stats"][0]["filters"]
        self.assertEqual(len(filters), 4)
        self.assertTrue(all(f["id"] == "explicit.stat_3418580811|24" for f in filters))

    @unittest.skipUnless(shutil.which("node"), "Node required")
    def test_js_and_python_tinymt32_bit_parity(self):
        subprocess.run(["node", "--check"], input=bundle(SCRIPTS), check=True)

        meta = tj.load_meta()
        py_checks = []
        for jtype, seed, sid in [(7, 17814, 38615), (7, 19350, 31683), (6, 4050, 38615), (6, 280, 25809)]:
            sock = next(s for s in meta["sockets"] if s["id"] == sid)
            brk = tj.compute_break_u16(seed, jtype, sock["slot"])
            rolls = [tj.roll_notable_id(nid, brk, jtype) for nid in sock["notables"]]
            ov = list(tj.place_overrides(sid, brk, "AbyssJewelHistoricOverrideNotable_T_T_1", "AbyssJewelHistoricOverrideNotable_T_T_2")) if jtype == 7 else [None, None]
            py_checks.append({"jtype": jtype, "seed": seed, "sid": sid, "slot": sock["slot"], "brk": brk, "notables": sock["notables"], "rolls": rolls, "ov": ov})

        js_src = (Path(__file__).resolve().parent.parent / "frontend/atlas/timeless.js").read_text(encoding="utf-8")
        driver = f"""
const assert = require('node:assert/strict');
const ACTIVE_LANG = 'cn';
{js_src}
const meta = {json.dumps(meta, ensure_ascii=False)};
TIMELESS_STATE.data = meta;
const pools = {{}};
for (const [ver, entries] of Object.entries(meta.pools)) {{
  const ids = [], weights = new Int32Array(entries.length), totals = new Int32Array(entries.length), limits = new Float64Array(entries.length);
  let sum = 0;
  entries.forEach((e, i) => {{ ids.push(e.id); weights[i] = e.w; sum += e.w; totals[i] = sum; limits[i] = sum <= 1 ? TL_U32 : (TL_U32 - (TL_U32 % sum)); }});
  pools[Number(ver)] = {{ ids, weights, totals, limits, len: entries.length }};
}}
const checks = {json.dumps(py_checks, ensure_ascii=False)};
for (const c of checks) {{
  const brk = tlComputeBreakU16(c.seed, c.jtype, c.slot);
  assert.equal(brk, c.brk, 'breakU16 mismatch for ' + c.seed);
  const rolls = c.notables.map(nid => pools[c.jtype].ids[tlRollNotableIdx(nid, brk, pools[c.jtype])]);
  assert.deepEqual(rolls, c.rolls, 'rolls mismatch for ' + c.seed);
  if (c.jtype === 7) {{
    const ov = tlPlaceOverrides(c.sid, brk, 'AbyssJewelHistoricOverrideNotable_T_T_1', 'AbyssJewelHistoricOverrideNotable_T_T_2');
    assert.deepEqual(ov, c.ov, 'override mismatch for ' + c.seed);
  }}
}}
"""
        subprocess.run(["node"], input=driver.encode("utf-8"), check=True)

    def test_http_timeless_endpoints(self):
        for lang in ("zh", "tw", "en"):
            st, _, data = self.get_json(f"/api/timeless/meta?lang={lang}")
            self.assertEqual(st, 200)
            self.assertEqual(len(data["sockets"]), 60)
            self.assertEqual(len(data["passives"]), 101)
            self.assertIn("6", data["pools"])
            self.assertIn("7", data["pools"])

        st, hdrs, body = self.request("/api/timeless/inspect", method="POST", payload={"jewelType": 7, "seed": 17814, "socketId": 38615})
        self.assertEqual(st, 200)
        ins = json.loads(self.decode(hdrs, body).decode("utf-8"))
        self.assertEqual(ins["counts"].get("abyss_notable_8"), 3)
        self.assertEqual(ins["counts"].get("abyss_notable_23"), 3)

        st, hdrs, body = self.request("/api/timeless/trade_url", method="POST", payload={"jewelType": 7, "seeds": [17814, 11604], "conqueror": "amanamu"})
        self.assertEqual(st, 200)
        tr = json.loads(self.decode(hdrs, body).decode("utf-8"))
        self.assertTrue(tr["url"].startswith("https://www.pathofexile.com/trade2/search/poe2/"))

        st, hdrs, body = self.request("/api/timeless/trade_url", method="POST", payload={"jewelType": 7, "seeds": [17814], "conqueror": "amanamu", "server": "cn"})
        self.assertEqual(st, 200)
        tr_cn = json.loads(self.decode(hdrs, body).decode("utf-8"))
        self.assertTrue(tr_cn["url"].startswith("https://poe.game.qq.com/trade2/search/poe2/"))
        self.assertIn("?q=", tr_cn["url"])
        import urllib.parse
        parsed_q = json.loads(urllib.parse.unquote(tr_cn["url"].split("?q=", 1)[1]))
        self.assertEqual(parsed_q["query"]["name"], "不朽之恨")
        self.assertEqual(parsed_q["query"]["status"]["option"], "securable")

        st, hdrs, body = self.request("/api/timeless/trade_url", method="POST", payload={"jewelType": 6, "seeds": [4050], "server": "tw"})
        self.assertEqual(st, 200)
        tr_tw = json.loads(self.decode(hdrs, body).decode("utf-8"))
        self.assertTrue(tr_tw["url"].startswith("https://pathofexile.tw/trade2/search/poe2/"))

    def test_agent_and_mcp_timeless_tools_and_health(self):
        import agent_demo
        import data_health
        import mcp_server

        for lang in ("zh", "tw", "en"):
            db = self.web_ui.get_db(lang)
            self.assertEqual(data_health.check_timeless(db), [])
            ins = json.loads(agent_demo.dispatch_tool(
                db, "inspect_timeless_seed",
                {"seed": 17814, "socket": "38615", "conqueror": "amanamu"},
            ))
            self.assertEqual(ins["seed"], 17814)
            self.assertEqual(ins["socket"]["socketId"], 38615)
            self.assertTrue(ins["keystones"])

            sr = json.loads(agent_demo.dispatch_tool(
                db, "search_timeless_jewel",
                {"wanted": [{"query": "abyss_notable_23", "min_count": 5}], "socket": "38615", "limit": 3},
            ))
            self.assertGreater(sr["matchedSeedGroups"], 0)
            self.assertEqual(sr["items"][0]["seed"], 28156)
            self.assertEqual(sr["items"][0]["totalHits"], 6)

        srv = mcp_server.P2FMcpServer(db=self.web_ui.get_db("zh"))
        call_res = srv.handle_request({
            "jsonrpc": "2.0",
            "id": 99,
            "method": "tools/call",
            "params": {
                "name": "search_timeless_jewel",
                "arguments": {"wanted": [{"query": "abyss_notable_23", "min_count": 6}], "socket": "all", "limit": 3},
            },
        })
        payload = json.loads(call_res["result"]["content"][0]["text"])
        self.assertEqual(payload["scannedSockets"], 60)
        self.assertGreater(payload["matchedSeedGroups"], 0)


if __name__ == "__main__":
    unittest.main()
