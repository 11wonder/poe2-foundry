"""Synthetic routing tests; no provider or network calls."""
import unittest
from unittest.mock import Mock

import build_intent


class BuildIntentTests(unittest.TestCase):
    def test_local_ask_phrases_do_not_call_classifier(self):
        for text in (
            "帮我看看这套狱火师自走旋风BD还能怎么优化",
            "什么是暴击率",
            "只给建议，不要生成BD",
        ):
            with self.subTest(text=text):
                classify = Mock(side_effect=AssertionError("classifier must not run"))
                messages = [{"role": "user", "content": text}]
                self.assertEqual(build_intent.decide(messages, classify), "ask")
                classify.assert_not_called()

    def test_local_create_and_edit_do_not_call_classifier(self):
        for text, expected in (
            ("帮我生成一套冰霜新星BD", "create"),
            ("帮我改好这套BD", "edit"),
        ):
            with self.subTest(text=text):
                classify = Mock(side_effect=AssertionError("classifier must not run"))
                messages = [{"role": "user", "content": text}]
                self.assertEqual(build_intent.decide(messages, classify), expected)
                classify.assert_not_called()

    def test_contextual_followup_uses_classifier_for_valid_results(self):
        messages = [
            {"role": "user", "content": "帮我看看这套狱火师自走旋风BD还能怎么优化"},
            {"role": "assistant", "content": "可以先优化装备和天赋，我按这个方向调整。"},
            {"role": "user", "content": "就按你刚才说的做"},
        ]
        for outcome in ("edit", "create"):
            with self.subTest(outcome=outcome):
                classify = Mock(return_value=outcome)
                self.assertEqual(build_intent.decide(messages, classify), outcome)
                classify.assert_called_once()
                self.assertEqual(classify.call_args.args[0][0]['role'],'system')
                self.assertEqual(classify.call_args.args[0][1:],messages)

    def test_invalid_or_refine_results_fall_back_to_ask(self):
        messages = [
            {"role": "assistant", "content": "建议按冰霜新星方向配置。"},
            {"role": "user", "content": "就按你刚才说的做"},
        ]
        for outcome in ("invalid", "refine", ""):
            with self.subTest(outcome=outcome):
                classify = Mock(return_value=outcome)
                self.assertEqual(build_intent.decide(messages, classify), "ask")
                classify.assert_called_once()
                self.assertEqual(classify.call_args.args[0][-1],messages[-1])

    def test_classifier_runtime_error_falls_back_to_ask(self):
        messages = [
            {"role": "assistant", "content": "建议按冰霜新星方向配置。"},
            {"role": "user", "content": "就按你刚才说的做"},
        ]
        classify = Mock(side_effect=RuntimeError("synthetic classifier failure"))
        self.assertEqual(build_intent.decide(messages, classify), "ask")
        classify.assert_called_once()


if __name__ == "__main__":
    unittest.main()
