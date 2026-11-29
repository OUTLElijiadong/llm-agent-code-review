"""response.progress 公开白名单；reasoning 仍不得透传。"""
from app.api.v1 import agent_responses as api


def test_progress_event_exposes_only_fixed_label():
    public = api._public_stream_event({
        "type": "response.progress",
        "phase": "tool_wait",
        "label": "ignore client text",
        "args": {"secret": "x"},
    })
    assert public == {"type": "response.progress", "phase": "tool_wait", "label": "正在执行工具"}


def test_progress_event_rejects_unknown_phase():
    assert api._public_stream_event({"type": "response.progress", "phase": "raw"}) is None


def test_reasoning_delta_stays_private():
    assert api._public_stream_event({"type": "response.reasoning_text.delta", "delta": "secret"}) is None
