"""首个可见 watchdog：无事件/只有注释心跳也会超时；正文后不再误杀。"""
import asyncio

import pytest

from app.services.agent_responses_service import _next_sse_line, _next_visible_state
from app.services.deepseek_responses_runtime import FirstVisibleOutputTimeout


class _Lines:
    def __init__(self, lines, delay=0.0):
        self._lines = list(lines)
        self._delay = delay

    def __aiter__(self):
        return self

    async def __anext__(self):
        if self._delay:
            await asyncio.sleep(self._delay)
        if not self._lines:
            await asyncio.sleep(10)
        return self._lines.pop(0)


@pytest.mark.asyncio
async def test_no_line_times_out_without_any_event():
    iterator = _Lines([], delay=0)
    with pytest.raises(FirstVisibleOutputTimeout):
        await _next_sse_line(iterator, 0.2)


@pytest.mark.asyncio
async def test_comment_heartbeats_do_not_prevent_timeout():
    iterator = _Lines([": keep-alive", ": keep-alive", ": keep-alive"], delay=0.05)
    assert await _next_sse_line(iterator, 0.2) == ": keep-alive"
    assert await _next_sse_line(iterator, 0.1) == ": keep-alive"
    # 真实循环传的是从请求开始计算的剩余时间；耗尽后即使上游仍在发心跳也会超时。
    with pytest.raises(FirstVisibleOutputTimeout):
        await _next_sse_line(iterator, 0.0)


@pytest.mark.asyncio
async def test_visible_text_disables_deadline_and_reasoning_does_not_reset():
    iterator = _Lines(["data: text"])
    assert await _next_sse_line(iterator, 0.2) == "data: text"
    visible = _next_visible_state(False, {"type": "response.output_text.delta"})
    visible = _next_visible_state(visible, {"type": "response.output_item.added", "item": {"type": "reasoning"}})
    assert visible is True
    # 已有可见输出时传 None，后续无行也不会被 watchdog 杀掉。
    assert await _next_sse_line(_Lines(["data: more"]), None) == "data: more"
