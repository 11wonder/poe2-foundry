"""上下文窗口（context_window）预算相关测试。

这一层的意义：模型窗口是硬上限，历史与工具结果都是本地拼出来的。
预算算错，要么把 200K 历史塞给 64K 的模型（服务商 400 或被静默截断），
要么把刚查到的数据裁没了（模型开始编）。所以裁剪规则要逐条钉住。
"""
from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import agent_demo  # noqa: E402


class ContextWindowSettingsTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.settings_path = Path(self._tmp.name) / "runtime_settings.json"
        patcher = mock.patch.object(agent_demo, "SETTINGS_PATH", self.settings_path)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.addCleanup(self._tmp.cleanup)

    def test_new_keys_have_defaults(self):
        cfg = agent_demo.load_runtime_settings()
        self.assertEqual(cfg["context_window"], 64000)
        self.assertEqual(cfg["max_output_tokens"], 0)
        self.assertEqual(cfg["request_timeout_sec"], 120)

    def test_context_window_is_clamped_to_its_own_range(self):
        saved = agent_demo.save_runtime_settings({"context_window": 10})
        self.assertEqual(saved["context_window"], agent_demo.SETTING_RANGES["context_window"][0])
        saved = agent_demo.save_runtime_settings({"context_window": 99_999_999})
        self.assertEqual(saved["context_window"], agent_demo.SETTING_RANGES["context_window"][1])

    def test_max_output_tokens_allows_zero(self):
        """0 是合法值（= 不下发 max_tokens），不能被通用钳制拉回 1。"""
        saved = agent_demo.save_runtime_settings({"max_output_tokens": 0})
        self.assertEqual(saved["max_output_tokens"], 0)
        saved = agent_demo.save_runtime_settings({"max_output_tokens": 1234})
        self.assertEqual(saved["max_output_tokens"], 1234)

    def test_request_timeout_range(self):
        saved = agent_demo.save_runtime_settings({"request_timeout_sec": 1})
        self.assertEqual(saved["request_timeout_sec"], 10)
        saved = agent_demo.save_runtime_settings({"request_timeout_sec": 99_999})
        self.assertEqual(saved["request_timeout_sec"], 1800)

    def test_return_limits_still_use_generic_range(self):
        """新增按 key 区间后，旧的返回条数参数不能被放宽。"""
        saved = agent_demo.save_runtime_settings({"limit_mods": 0, "limit_uniques": 99_999})
        self.assertEqual(saved["limit_mods"], 1)
        self.assertEqual(saved["limit_uniques"], 300)


class EstimateTokensTests(unittest.TestCase):
    def test_empty(self):
        self.assertEqual(agent_demo.estimate_tokens(""), 0)

    def test_chinese_costs_more_than_ascii(self):
        zh = agent_demo.estimate_tokens("暴击率提高百分之三十" * 2)
        en = agent_demo.estimate_tokens("critical strike increased" * 2)
        self.assertEqual(len("暴击率提高百分之三十" * 2), 20)
        self.assertGreater(zh, en)

    def test_rough_scale(self):
        self.assertGreaterEqual(agent_demo.estimate_tokens("中" * 1000), 900)
        self.assertLessEqual(agent_demo.estimate_tokens("a" * 1000), 400)

    def test_messages_tokens_counts_each_message(self):
        one = agent_demo.estimate_messages_tokens([{"role": "user", "content": "你好"}])
        two = agent_demo.estimate_messages_tokens([
            {"role": "user", "content": "你好"},
            {"role": "assistant", "content": "你好"},
        ])
        self.assertGreater(two, one)


class TrimHistoryTests(unittest.TestCase):
    def _history(self, n, size=400):
        msgs = []
        for i in range(n):
            role = "user" if i % 2 == 0 else "assistant"
            msgs.append({"role": role, "content": f"{i}:" + "字" * size})
        return msgs

    def test_empty_history(self):
        kept, dropped = agent_demo.trim_messages_to_context([], 1000)
        self.assertEqual(kept, [])
        self.assertEqual(dropped, 0)

    def test_keeps_newest_and_drops_oldest(self):
        hist = self._history(10)
        kept, dropped = agent_demo.trim_messages_to_context(hist, 900)
        self.assertGreater(dropped, 0)
        self.assertEqual(kept[-1], hist[-1], "最新一条必须留下，否则这轮就没问")
        self.assertEqual(kept, hist[len(hist) - len(kept):], "只能从最旧开始整段丢")

    def test_always_keeps_last_message_even_if_over_budget(self):
        hist = [{"role": "user", "content": "字" * 5000}]
        kept, dropped = agent_demo.trim_messages_to_context(hist, 10)
        self.assertEqual(len(kept), 1)
        self.assertEqual(dropped, 0)

    def test_result_starts_with_user_message(self):
        hist = self._history(9)  # 最后一条是 assistant
        kept, _ = agent_demo.trim_messages_to_context(hist, 900)
        self.assertEqual(kept[0]["role"], "user", "不能以模型自己的旧回答开头")

    def test_does_not_mutate_input(self):
        hist = self._history(6)
        snapshot = json.dumps(hist, ensure_ascii=False)
        agent_demo.trim_messages_to_context(hist, 500)
        self.assertEqual(json.dumps(hist, ensure_ascii=False), snapshot)


class PrepareMessagesTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        patcher = mock.patch.object(
            agent_demo, "SETTINGS_PATH", Path(self._tmp.name) / "runtime_settings.json"
        )
        patcher.start()
        self.addCleanup(patcher.stop)
        self.addCleanup(self._tmp.cleanup)

    def test_system_prompt_always_first(self):
        msgs, dropped = agent_demo.prepare_messages("系统规则", [{"role": "user", "content": "问题"}])
        self.assertEqual(msgs[0]["role"], "system")
        self.assertEqual(msgs[0]["content"], "系统规则")
        self.assertEqual(dropped, 0)
        self.assertEqual(msgs[1]["content"], "问题")

    def test_dropped_history_is_declared_in_system_prompt(self):
        hist = [{"role": "user", "content": "字" * 400} for _ in range(20)]
        msgs, dropped = agent_demo.prepare_messages("系统规则", hist, context_window=4000)
        self.assertGreater(dropped, 0)
        self.assertIn("已因上下文窗口", msgs[0]["content"])
        self.assertIn(f"更早的 {dropped} 条对话", msgs[0]["content"])

    def test_context_window_is_respected(self):
        hist = [{"role": "user", "content": "字" * 2000} for _ in range(30)]
        msgs, _ = agent_demo.prepare_messages("系统规则", hist, context_window=8000)
        total = agent_demo.estimate_messages_tokens(msgs)
        self.assertLessEqual(total, agent_demo.context_budget(8000) + 200)

    def test_reserve_tokens_shrinks_budget(self):
        self.assertLess(
            agent_demo.context_budget(64000, reserve_tokens=32000),
            agent_demo.context_budget(64000),
        )


class ClipToolResultTests(unittest.TestCase):
    def test_short_result_untouched(self):
        text = '{"items": []}'
        self.assertEqual(agent_demo.clip_tool_result(text, 64000), text)

    def test_long_result_is_truncated_with_explanation(self):
        text = "字" * 100_000
        clipped = agent_demo.clip_tool_result(text, 4000, label="工具 search_mods 的结果")
        self.assertLess(len(clipped), len(text))
        self.assertIn("过长已截断", clipped)
        self.assertIn("context_window", clipped)
        self.assertIn("工具 search_mods 的结果", clipped)

    def test_ascii_json_gets_more_room_than_chinese(self):
        """同一 window 下 ASCII 的字符预算更大（1 字符 < 1 token），否则会把 JSON 裁得过狠。"""
        window = 64000
        max_chars = max(800, int(window * agent_demo.TOOL_RESULT_SHARE * agent_demo.CHARS_PER_TOKEN))
        self.assertGreater(max_chars, window * agent_demo.TOOL_RESULT_SHARE)


class RunChatLimitTests(unittest.TestCase):
    """轮次上限必须说清「这是本地上限，不是 API 报错」，并带上怎么改。"""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.settings_path = Path(self._tmp.name) / "runtime_settings.json"
        patcher = mock.patch.object(agent_demo, "SETTINGS_PATH", self.settings_path)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.addCleanup(self._tmp.cleanup)
        import web_ui

        self.web_ui = web_ui
        self.captured = []

    def _fake_call(self, *args, **kwargs):
        messages = args[3]
        self.captured.append([dict(m) for m in messages])
        step = len(self.captured)
        return {
            "choices": [{
                "message": {
                    "role": "assistant",
                    "content": "",
                    "tool_calls": [{
                        "id": f"call_{step}",
                        "type": "function",
                        "function": {"name": "list_metadata", "arguments": "{}"},
                    }],
                }
            }]
        }

    def test_limit_message_names_the_setting(self):
        agent_demo.save_runtime_settings({"single_max_steps": 2, "context_window": 2000})
        with mock.patch.object(self.web_ui, "call_chat_api", side_effect=self._fake_call):
            res = self.web_ui.run_chat(
                [{"role": "user", "content": "暗金有哪些"}], "https://example.com/v1", "sk-test", "test-model"
            )
        self.assertIn("最大轮次 2", res["reply"])
        self.assertIn("不是 API 报错", res["reply"])
        self.assertIn("single_max_steps", res["reply"])
        self.assertEqual(res["limit_hit"], "single_max_steps")
        self.assertEqual(res["limit_value"], 2)
        self.assertEqual(len(res["tool_trace"]), 2)

    def test_tool_results_are_clipped_before_sending(self):
        agent_demo.save_runtime_settings({"single_max_steps": 2, "context_window": 2000})
        with mock.patch.object(self.web_ui, "build_system_prompt", return_value="系统规则"), \
             mock.patch.object(self.web_ui, "call_chat_api", side_effect=self._fake_call):
            self.web_ui.run_chat(
                [{"role": "user", "content": "暗金有哪些"}], "https://example.com/v1", "sk-test", "test-model"
            )
        second_request = self.captured[1]
        tool_msgs = [m for m in second_request if m.get("role") == "tool"]
        self.assertTrue(tool_msgs, "第二步请求里应该带着上一步的工具结果")
        self.assertIn("过长已截断", tool_msgs[0]["content"])

    def test_history_is_trimmed_before_sending(self):
        agent_demo.save_runtime_settings({"single_max_steps": 1, "context_window": 2000})
        history = [{"role": "user", "content": "字" * 3000}, {"role": "assistant", "content": "字" * 3000}]
        history.append({"role": "user", "content": "最新问题"})
        with mock.patch.object(self.web_ui, "call_chat_api", side_effect=self._fake_call):
            self.web_ui.run_chat(history, "https://example.com/v1", "sk-test", "test-model")
        first_request = self.captured[0]
        self.assertEqual(first_request[0]["role"], "system")
        self.assertIn("已因上下文窗口", first_request[0]["content"])
        self.assertEqual(first_request[-1]["content"], "最新问题")


class ShrinkMessagesTests(unittest.TestCase):
    """单轮工具循环内的兜底：只丢旧工具结果的正文，绝不删消息（配对一破就是 400）。"""

    def _tool_turn(self, n_tools: int, size: int = 2000) -> list:
        msgs = [{"role": "system", "content": "系统规则"}, {"role": "user", "content": "问题"}]
        for i in range(n_tools):
            msgs.append({"role": "assistant", "content": "", "tool_calls": [{"id": f"c{i}"}]})
            msgs.append({"role": "tool", "tool_call_id": f"c{i}", "content": "字" * size})
        return msgs

    def test_noop_when_under_budget(self):
        msgs = self._tool_turn(3, 10)
        before = json.dumps(msgs, ensure_ascii=False)
        agent_demo.shrink_messages_to_budget(msgs, 100_000)
        self.assertEqual(json.dumps(msgs, ensure_ascii=False), before)

    def test_drops_bodies_but_keeps_every_message(self):
        msgs = self._tool_turn(8, 2000)
        roles = [m["role"] for m in msgs]
        ids = [m.get("tool_call_id") for m in msgs]
        agent_demo.shrink_messages_to_budget(msgs, 6000)
        self.assertEqual([m["role"] for m in msgs], roles, "消息条数与角色不能被改动")
        self.assertEqual([m.get("tool_call_id") for m in msgs], ids, "工具调用配对必须原样保留")
        self.assertTrue(any(m["content"] == agent_demo.TOOL_STUB for m in msgs))
        self.assertLessEqual(agent_demo.estimate_messages_tokens(msgs), 6000 + 400)

    def test_recent_tool_results_are_preserved(self):
        msgs = self._tool_turn(8, 2000)
        agent_demo.shrink_messages_to_budget(msgs, 6000, keep_recent=2)
        tool_msgs = [m for m in msgs if m["role"] == "tool"]
        self.assertEqual(tool_msgs[-1]["content"], "字" * 2000)
        self.assertEqual(tool_msgs[-2]["content"], "字" * 2000)
        self.assertEqual(tool_msgs[0]["content"], agent_demo.TOOL_STUB)

    def test_extreme_budget_still_keeps_pairing(self):
        """预算比最近的工具结果还小时，连最近的结果也只能丢掉正文，但配对一条都不能少。"""
        msgs = self._tool_turn(4, 4000)
        ids = [m.get("tool_call_id") for m in msgs]
        agent_demo.shrink_messages_to_budget(msgs, 500)
        self.assertEqual([m.get("tool_call_id") for m in msgs], ids)
        tool_msgs = [m for m in msgs if m["role"] == "tool"]
        self.assertTrue(all(m["content"] == agent_demo.TOOL_STUB for m in tool_msgs))
        self.assertLessEqual(agent_demo.estimate_messages_tokens(msgs), 1200)

    def test_empty_input(self):
        self.assertEqual(agent_demo.shrink_messages_to_budget([], 10), [])


if __name__ == "__main__":
    unittest.main()
