"""HTTP 测试公共底座：起一个真实服务实例，并提供带请求头的请求助手。

不起 mock，真实走一遍 BaseHTTPRequestHandler，这样 Content-Length、压缩协商、
状态码这类容易写错的地方才会被真的验证到。
"""
from __future__ import annotations

import gzip
import json
import sys
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))


class HttpServerTestCase(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        import web_ui

        cls.web_ui = web_ui
        cls._orig_log_message = web_ui.Handler.log_message
        web_ui.Handler.log_message = lambda *a, **k: None  # 静音请求日志
        cls.server, _ = web_ui.create_http_server(0)  # 0 = 系统分配空闲端口
        cls.port = cls.server.server_address[1]
        cls.base = f"http://127.0.0.1:{cls.port}"
        cls.opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        cls.thread = threading.Thread(
            target=cls.server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True
        )
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join(timeout=5)
        cls.web_ui.Handler.log_message = cls._orig_log_message

    # ------------------------------------------------------------------
    # 请求助手
    # ------------------------------------------------------------------
    def request(self, path, method="GET", payload=None, headers=None, timeout=60):
        data = None
        request_headers = dict(headers or {})
        if payload is not None:
            data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            request_headers.setdefault("Content-Type", "application/json")
        req = urllib.request.Request(
            self.base + path, data=data, headers=request_headers, method=method
        )
        try:
            with self.opener.open(req, timeout=timeout) as resp:
                return resp.status, resp.headers, resp.read()
        except urllib.error.HTTPError as e:
            return e.code, e.headers, e.read()

    @staticmethod
    def decode(headers, body: bytes) -> bytes:
        """按 Content-Encoding 还原真实载荷。"""
        if (headers.get("Content-Encoding") or "").lower() == "gzip":
            return gzip.decompress(body)
        return body

    def get_json(self, path, headers=None):
        status, resp_headers, body = self.request(path, headers=headers)
        return status, resp_headers, json.loads(self.decode(resp_headers, body).decode("utf-8"))
