import unittest

from agent_demo import estimate_messages_tokens
from chatgpt_oauth import convert_chat_messages_to_responses_input
from multi_agent import _message_text, _text_with_images, local_route_query
from web_ui import validate_chat_images


class ImageChatTests(unittest.TestCase):
    def test_image_across_adapters(self):
        url = 'data:image/png;base64,AA=='
        image = {'type': 'image_url', 'image_url': {'url': url}}
        msg = {'role': 'user', 'content': [{'type': 'text', 'text': 'gear'}, image]}
        validate_chat_images([msg])
        self.assertEqual(_message_text(msg), 'gear')
        self.assertEqual(local_route_query([msg]), local_route_query([{'role': 'user', 'content': 'gear'}]))
        self.assertEqual(_text_with_images('report', msg)['content'][1], image)
        _, inputs = convert_chat_messages_to_responses_input([msg])
        self.assertEqual(inputs[0]['content'][1]['image_url'], url)
        self.assertEqual(inputs[0]['content'][1]['type'], 'input_image')
        cost = estimate_messages_tokens([msg])
        image['image_url']['url'] = 'data:image/png;base64,' + 'AAAA' * 10000
        self.assertEqual(estimate_messages_tokens([msg]), cost)
        with self.assertRaises(ValueError):
            validate_chat_images([{'role': 'user', 'content': [image] * 4}])
        image['image_url']['url'] = 'https://example.invalid/img'
        with self.assertRaises(ValueError):
            validate_chat_images([msg])
