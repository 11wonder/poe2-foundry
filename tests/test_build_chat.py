"""Mocked orchestration tests for the optional build chat branch."""
import unittest
from unittest.mock import Mock, patch

import build_chat


class BuildChatTests(unittest.TestCase):
    def setUp(self):
        self.current = {"summary": {"source": "pob2", "revision": 7}}
        self.messages = [{"role": "user", "content": "帮我生成一套冰霜新星BD"}]
        self.body = {"messages": self.messages, "build_mode": "auto"}
        self.call = Mock(return_value="create")
        self.cancelled = Mock(return_value=False)
        self.progress = Mock()

    def test_direct_attachments_always_stay_on_official_path(self):
        variants = [
            {"messages": [{"role": "user", "content": "x", "build_ids": ["b1"]}]},
            {"messages": [{"role": "user", "content": "x", "attached_trees": ["t1"]}]},
            {"messages": self.messages, "attached_build_ids": ["b1"]},
            {"messages": self.messages, "attached_trees": ["t1"]},
            {"messages": self.messages, "planner_focus": True},
        ]
        for body in variants:
            with self.subTest(body=body), \
                 patch.object(build_chat.build_intent, "decide") as decide, \
                 patch.object(build_chat.build_agent, "generate") as generate:
                self.assertEqual(build_chat.plan(body, self.current, self.call, self.cancelled, self.progress, 24000), ("ask", None))
                decide.assert_not_called()
                generate.assert_not_called()
        self.call.assert_not_called()

    def test_explicit_target_supersedes_history_without_mutating_chat(self):
        old={'role':'user','content':'old','build_ids':['a'],'attached_trees':[{'name':'old'}]}
        messages=[old,*self.messages]
        self.assertIs(build_chat.messages_for_turn(messages,None,{'messages':messages}),messages)
        for target in (self.current,None):
            latest={**self.messages[0],**({} if target else {'build_ids':['b','c']})}
            turns=[old,latest]
            clean=build_chat.messages_for_turn(turns,target,{'messages':turns})
            self.assertEqual(clean,[{'role':'user','content':'old'},latest])
            self.assertEqual(old['build_ids'],['a'])

    def test_ask_mode_does_not_call_model_or_planner(self):
        with patch.object(build_chat.build_intent, "decide") as decide, \
             patch.object(build_chat.build_agent, "generate") as generate:
            result = build_chat.plan({**self.body, "build_mode": "ask"}, self.current, self.call, self.cancelled, self.progress, 24000)
        self.assertEqual(result, ("ask", None))
        decide.assert_not_called()
        generate.assert_not_called()
        self.call.assert_not_called()

    def test_auto_classification_and_create_use_short_call_then_required_tools(self):
        draft = {"xml": "synthetic"}
        with patch.object(build_chat.build_intent, "decide", return_value="create") as decide, \
             patch.object(build_chat.build_agent, "generate", return_value=draft) as generate:
            result = build_chat.plan(self.body, self.current, self.call, self.cancelled, self.progress, 24000)
        self.assertEqual(result, ("create", draft))
        history = decide.call_args.args[0]
        self.assertIs(history, self.messages)
        decide.call_args.args[1](history)
        self.call.assert_called_once_with(history, None)
        generate.assert_called_once_with(
            self.messages, None, False, self.call, self.cancelled, self.progress,
            refine=False, budget=24000,
        )

    def test_auto_edit_uses_authorized_current_build_without_injecting_context(self):
        self.body["messages"] = [{"role": "user", "content": "帮我改好这套BD"}]
        with patch.object(build_chat.build_intent, "decide", return_value="edit"), \
             patch.object(build_chat.build_agent, "generate", return_value={"draft": True}) as generate:
            result = build_chat.plan(self.body, self.current, self.call, self.cancelled, self.progress, 12345)
        self.assertEqual(result, ("edit", {"draft": True}))
        generate.assert_called_once_with(
            self.body["messages"], self.current, True, self.call, self.cancelled, self.progress,
            refine=False, budget=12345,
        )
        self.assertNotIn("current_build", self.body["messages"][0])

    def test_edit_without_authorized_pob_returns_v028_hint(self):
        for task in ("auto", "edit", "refine"):
            with self.subTest(task=task), \
                 patch.object(build_chat.build_intent, "decide", return_value="edit"), \
                 patch.object(build_chat.build_agent, "generate") as generate:
                result = build_chat.plan({**self.body, "build_mode": task}, None, self.call, self.cancelled, self.progress, 24000)
            self.assertEqual(result[0], "ask")
            self.assertEqual(result[1]["build_task"], "ask")
            self.assertIn("聊天可引用当前角色", result[1]["reply"])
            generate.assert_not_called()

    def test_refine_passes_refine_flag_and_authorized_context(self):
        with patch.object(build_chat.build_agent, "generate", return_value={"refined": True}) as generate:
            result = build_chat.plan({**self.body, "build_mode": "refine"}, self.current, self.call, self.cancelled, self.progress, 24000)
        self.assertEqual(result, ("refine", {"refined": True}))
        self.assertIs(generate.call_args.kwargs["refine"], True)
        self.assertIs(generate.call_args.args[1], self.current)

    def test_cancellation_before_or_after_classification_returns_cancelled(self):
        self.cancelled.side_effect = [True]
        with patch.object(build_chat.build_intent, "decide") as decide:
            self.assertEqual(build_chat.plan(self.body, self.current, self.call, self.cancelled, self.progress, 24000), ("ask", {"cancelled": True}))
        decide.assert_not_called()

        self.cancelled.side_effect = [False, True]
        with patch.object(build_chat.build_intent, "decide", return_value="create"), \
             patch.object(build_chat.build_agent, "generate") as generate:
            self.assertEqual(build_chat.plan(self.body, self.current, self.call, self.cancelled, self.progress, 24000), ("ask", {"cancelled": True}))
        generate.assert_not_called()

    def test_classifier_ask_or_invalid_result_continues_official_chat(self):
        for outcome in ("ask", "invalid"):
            with self.subTest(outcome=outcome), \
                 patch.object(build_chat.build_intent, "decide", return_value=outcome), \
                 patch.object(build_chat.build_agent, "generate") as generate:
                self.assertEqual(build_chat.plan(self.body, self.current, self.call, self.cancelled, self.progress, 24000), ("ask", None))
            generate.assert_not_called()


if __name__ == "__main__":
    unittest.main()
