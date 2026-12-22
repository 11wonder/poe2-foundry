import unittest

from agent_demo import estimate_messages_tokens
from chatgpt_oauth import convert_chat_messages_to_responses_input
from multi_agent import _message_text, _text_with_images, local_route_query
from unittest.mock import patch
from web_ui import normalize_vision_result, parse_vision_request_live, validate_chat_images


class ImageChatTests(unittest.TestCase):
    def test_raw_right_labels_are_preserved_without_enum_compression(self):
        result = normalize_vision_result('{"text":"mods","affixes":[{"text":"+3 spell","right_label":"T5","raw_marker":"","observed_color":"blue","source":"explicit","fixed_value":false,"confidence":"high"},{"text":"fixed","right_label":"CoW","raw_marker":"CoW","observed_color":"gold","source":"corrupted","fixed_value":true}]}')
        self.assertEqual(result['affixes'][0]['right_label'], 'T5')
        self.assertEqual(result['affixes'][0]['tier'], 'T5')
        self.assertEqual(result['affixes'][1]['right_label'], 'CoW')
        self.assertIsNone(result['affixes'][1]['tier'])
        self.assertEqual(result['affixes'][1]['raw_marker'], 'CoW')

    def test_legacy_tier_payload_is_not_lost(self):
        result = normalize_vision_result('{"text":"x","affixes":[{"text":"x","tier":"T9","display_color":"blue"}]}')
        self.assertEqual(result['affixes'][0]['right_label'], 'T9')
        self.assertEqual(result['affixes'][0]['tier'], 'T9')

    def test_compact_and_detailed_view_keep_section_labels(self):
        compact = normalize_vision_result('{"view_mode":"compact","text":"brief","affixes":[{"text":"+38 damage"}]}')
        detailed = normalize_vision_result('{"view_mode":"detailed","text":"alt","affixes":[{"text":"+38 damage","section":"prefix","section_label":"前缀","right_label":"T2"},{"text":"Corrupted","section":"fixed","section_label":"固定","right_label":"CoW"}]}')
        self.assertEqual(compact['view_mode'], 'compact')
        self.assertEqual(compact['affixes'][0]['section'], 'unknown')
        self.assertEqual(detailed['view_mode'], 'detailed')
        self.assertEqual(detailed['affixes'][0]['section_label'], '前缀')
        self.assertEqual(detailed['affixes'][1]['section_label'], '固定')
        self.assertEqual(detailed['affixes'][1]['right_label'], 'CoW')

    def test_non_equipment_panels_never_create_equipment_affixes(self):
        stats = normalize_vision_result('{"images":[{"index":0,"image_type":"character_stats","view_mode":"unknown","text":"生命 1725；火焰抗性 74%","affixes":[{"text":"must discard"}]}]}')
        mixed = normalize_vision_result('{"images":[{"index":0,"image_type":"character_stats","text":"Life 1725","affixes":[]},{"index":1,"image_type":"equipment","view_mode":"detailed","text":"wand","affixes":[{"text":"+3 spell","right_label":"T1"}]}]}')
        self.assertEqual(stats['affixes'], [])
        self.assertEqual(stats['images'][0]['affixes'], [])
        self.assertEqual(mixed['affixes'][0]['right_label'], 'T1')
        self.assertEqual(mixed['images'][0]['image_type'], 'character_stats')

    def test_plain_text_results_remain_editable(self):
        result = normalize_vision_result('Helmet: Vivid Halo\nT1 Fire Resist')
        self.assertIn('T1 Fire Resist', result['text'])
        self.assertEqual(result['affixes'], [])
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

    def test_preview_makes_one_tools_free_request_and_returns_reviewable_text(self):
        image = {'type': 'image_url', 'image_url': {'url': 'data:image/jpeg;base64,AA=='}}
        body = {'messages': [{'role': 'user', 'content': [image]}], 'base_url': 'https://vision.invalid/v1', 'api_key': 'dummy', 'model': 'main', 'vision_model': 'vision'}
        captured = []
        response = {'choices': [{'message': {'content': 'Helmet: Vivid Halo\\nFire Resist +20 [uncertain]'}}]}
        with patch('web_ui.load_runtime_settings', return_value={'max_output_tokens': 1000, 'request_timeout_sec': 5}), patch('web_ui.call_chat_api', side_effect=lambda *args, **kw: (captured.append((args,kw)) or response)) as call:
            result = parse_vision_request_live(body, 'en')
        self.assertEqual(call.call_count, 1)
        args, kw = captured[0]
        self.assertEqual(args[2], 'vision')
        self.assertIsNone(kw['tools'])
        self.assertEqual(args[3][0]['content'][-1]['image_url']['url'], image['image_url']['url'])
        self.assertEqual(result['analysis'], response['choices'][0]['message']['content'])
        self.assertTrue(result['editable'])

    def test_vision_rejects_empty_or_unsupported_images_without_calling_model(self):
        with self.assertRaises(ValueError):
            parse_vision_request_live({'messages': []})
        with self.assertRaises(ValueError):
            parse_vision_request_live({'messages': [{'role':'user','content':[{'type':'image_url','image_url':{'url':'https://invalid/x'}}]}]})

    def test_oauth_preserves_selected_model_and_rejects_other_protocols(self):
        from chatgpt_oauth import SIWC_SENTINEL
        body = {'auth_mode':'chatgpt_oauth','api_key':SIWC_SENTINEL,'model':'gpt-4o-mini','messages':[{'role':'user','content':[{'type':'image_url','image_url':{'url':'data:image/png;base64,AA=='}}]}]}
        captured=[]
        with patch('web_ui.load_runtime_settings', return_value={'max_output_tokens':1000,'request_timeout_sec':10}), patch('web_ui.call_chat_api', side_effect=lambda *a,**k:(captured.append((a,k)) or {'choices':[{'message':{'content':'ok'}}]})):
            result=parse_vision_request_live(body,'zh')
        self.assertEqual(captured[0][0][1],SIWC_SENTINEL)
        self.assertEqual(captured[0][0][2],'gpt-4o-mini')
        self.assertEqual(result['provider'],'chatgpt_oauth')
        body['vision_protocol']='anthropic-messages'
        with patch('web_ui.load_runtime_settings', return_value={'max_output_tokens':1000,'request_timeout_sec':10}), patch('web_ui.call_chat_api') as called:
            with self.assertRaisesRegex(ValueError,'ChatGPT OAuth'):
                parse_vision_request_live(body,'zh')
            called.assert_not_called()
