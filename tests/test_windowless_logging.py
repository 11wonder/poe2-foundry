import io
import unittest
from unittest.mock import patch

from web_ui import Handler


class WindowlessLoggingTests(unittest.TestCase):
    def test_missing_or_closed_stderr_does_not_interrupt_response(self):
        closed = io.StringIO()
        closed.close()
        for stream in (None, closed, io.StringIO()):
            with self.subTest(stream=stream), patch('sys.stderr', stream):
                handler = object.__new__(Handler)
                handler.client_address = ('127.0.0.1', 0)
                handler.requestline = 'GET / HTTP/1.1'
                handler.request_version = 'HTTP/1.1'
                handler.wfile = io.BytesIO()
                handler.send_response(200)
                handler.end_headers()
                self.assertIn(b' 200 OK\r\n', handler.wfile.getvalue())
                if stream is not None and not stream.closed:
                    self.assertIn('GET /', stream.getvalue())
