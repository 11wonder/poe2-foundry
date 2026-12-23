import unittest
from vision_protocols import VisionRequest, build_anthropic_messages, build_openai_chat, build_openai_responses, extract_text

URL = 'data:image/png;base64,AA=='

class VisionProtocolTests(unittest.TestCase):
    def setUp(self):
        self.req = VisionRequest('transcribe this build', (URL,), 'vision-test', max_tokens=1200, temperature=0)

    def test_openai_chat(self):
        p = build_openai_chat(self.req)
        self.assertEqual(p['messages'][0]['content'][1]['image_url']['url'], URL)
        self.assertEqual(p['max_tokens'], 1200)
        self.assertEqual(extract_text('openai-chat', {'choices':[{'message':{'content':'ok'}}]}), 'ok')

    def test_openai_responses(self):
        p = build_openai_responses(self.req)
        self.assertEqual(p['input'][0]['content'][1]['type'], 'input_image')
        self.assertEqual(p['input'][0]['content'][1]['image_url'], URL)
        self.assertEqual(extract_text('openai-responses', {'output_text':'ok'}), 'ok')
        self.assertEqual(extract_text('openai-responses', {'output':[{'content':[{'text':'ok'}]}]}), 'ok')

    def test_anthropic_messages(self):
        p, headers = build_anthropic_messages(self.req, system='review')
        self.assertEqual(headers['anthropic-version'], '2023-06-01')
        self.assertEqual(p['system'], 'review')
        self.assertEqual(p['messages'][0]['content'][1]['type'], 'image')
        self.assertEqual(p['messages'][0]['content'][1]['source']['media_type'], 'image/png')
        self.assertEqual(extract_text('anthropic-messages', {'content':[{'type':'text','text':'ok'}]}), 'ok')

    def test_limits_and_rejection(self):
        with self.assertRaises(ValueError): VisionRequest('', (URL,), 'vision')
        with self.assertRaises(ValueError): VisionRequest('x', (), 'vision')
        with self.assertRaises(ValueError): VisionRequest('x', ('https://x',), 'vision')
        with self.assertRaises(ValueError): extract_text('unknown', {})
