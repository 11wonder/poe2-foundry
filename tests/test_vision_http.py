import io
import json
import unittest
from unittest.mock import patch

from web_ui import parse_vision_request_live


class VisionHTTPTests(unittest.TestCase):
    def request(self, protocol):
        return {'model':'fixture', 'vision_model':'reader', 'base_url':'https://provider.invalid/v1',
                'vision_protocol':protocol, 'api_key':'local-placeholder',
                'messages':[{'role':'user','content':[{'type':'image_url',
                             'image_url':{'url':'data:image/png;base64,AA=='}}]}]}

    @patch('urllib.request.build_opener')
    def test_native_messages(self, opener):
        opener.return_value.open.return_value = io.BytesIO(b'{"content":[{"type":"text","text":"test"}]}')
        result=parse_vision_request_live(self.request('anthropic-messages'))
        req=opener.return_value.open.call_args.args[0]
        self.assertEqual(req.full_url,'https://provider.invalid/v1/messages')
        self.assertEqual(req.get_header('X-api-key'),'local-placeholder')
        self.assertIsNone(req.get_header('Authorization'))
        data=json.loads(req.data)
        self.assertNotIn('tools',data)
        self.assertEqual(data['messages'][0]['content'][1]['source']['data'],'AA==')
        self.assertEqual(result['analysis'],'test')
        opener.return_value.open.assert_called_once()

    @patch('urllib.request.build_opener')
    def test_native_responses(self, opener):
        opener.return_value.open.return_value = io.BytesIO(b'{"output":[{"content":[{"type":"output_text","text":"ok"}]}]}')
        result=parse_vision_request_live(self.request('openai-responses'))
        req=opener.return_value.open.call_args.args[0]
        self.assertEqual(req.full_url,'https://provider.invalid/v1/responses')
        self.assertEqual(req.get_header('Authorization'),'Bearer local-placeholder')
        self.assertIsNone(req.get_header('X-api-key'))
        data=json.loads(req.data)
        self.assertFalse(data['store'])
        self.assertEqual(data['input'][0]['content'][1]['type'],'input_image')
        self.assertEqual(result['analysis'],'ok')
        opener.return_value.open.assert_called_once()

    @patch('urllib.request.build_opener')
    def test_unknown_vision_protocol_fails_closed(self, opener):
        with self.assertRaises(ValueError):
            parse_vision_request_live(self.request('other'))
        opener.assert_not_called()
