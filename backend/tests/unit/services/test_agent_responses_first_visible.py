"""首个可见输出状态：只升不降，reasoning 不能重置正文可见。"""
from app.services.agent_responses_service import _next_visible_state


def test_reasoning_item_after_text_keeps_visible():
    assert _next_visible_state(True, {
        "type": "response.output_item.added",
        "item": {"type": "reasoning"},
    }) is True


def test_text_and_tool_arguments_are_visible():
    assert _next_visible_state(False, {"type": "response.output_text.delta"}) is True
    assert _next_visible_state(False, {"type": "response.function_call_arguments.delta"}) is True


def test_reasoning_only_is_not_visible():
    assert _next_visible_state(False, {
        "type": "response.output_item.added",
        "item": {"type": "reasoning"},
    }) is False
