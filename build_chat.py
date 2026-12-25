"""Optional build planning branch for chat; direct attachments stay on the official path."""
from __future__ import annotations

import build_agent
import build_intent


def has_direct_attachments(body):
    messages = body.get("messages") or []
    if not isinstance(messages, list):
        return False
    for message in messages[-1:]:
        if isinstance(message, dict) and (message.get("build_ids") or message.get("attached_trees")):
            return True
    return bool(
        body.get("attached_build_ids")
        or body.get("attached_trees")
        or body.get("planner_focus") is True
    )


def messages_for_turn(messages, current_build, body):
    """Leave ordinary followups intact, but never expand stale attachments over a new target."""
    if not messages or not (current_build or has_direct_attachments(body) or body.get('build_mode')=='create'):
        return messages
    return [{k:v for k,v in m.items() if k not in ('build_ids','attached_trees')}
            if isinstance(m,dict) else m for m in messages[:-1]] + [messages[-1]]


def plan(body, current_build, call, cancelled, progress, budget):
    """Return (task, result); result None keeps the official ordinary-chat path."""
    if has_direct_attachments(body):
        return "ask", None
    if cancelled():
        return "ask", {"cancelled": True}

    messages = body.get("messages") or []
    task = body.get("build_mode") or "ask"
    if task == "auto":
        progress("正在判断对话任务…")

        def classify(history):
            return call(history, None)

        task = build_intent.decide(messages, classify)
        if task not in ("ask", "create", "edit"):
            task = "ask"
        if cancelled():
            return "ask", {"cancelled": True}
        progress("自动判断：" + {"ask": "普通问答", "create": "生成可编辑 BD", "edit": "优化已有 BD"}[task])

    if task not in ("create", "edit", "refine"):
        return "ask", None
    if task in ("edit", "refine") and (
        not current_build or current_build.get("summary", {}).get("source") != "pob2"
    ):
        return "ask", {
            "reply": "要优化已有 BD，请先在构筑中心选中 PoB2 角色，并开启「聊天可引用当前角色」。如果只想了解思路，可以直接问“有哪些优化建议？”",
            "build_task": "ask",
        }

    result = build_agent.generate(
        messages,
        None if task == "create" else current_build,
        task != "create",
        call,
        cancelled,
        progress,
        refine=task == "refine",
        budget=budget,
    )
    return task, result
