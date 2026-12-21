"""DeepSeek Responses 无状态 Agent 工具循环内核测试。"""
from __future__ import annotations

import asyncio
import hashlib
import json
import re
from typing import Any, AsyncIterator, Dict, List, Mapping, Sequence

import pytest

from app.services.deepseek_responses_runtime import (
    _SEMANTIC_SUMMARY_PREFIX,
    CANCELLED,
    COMPLETED,
    FAILED,
    INCOMPLETE,
    MAX_ROUNDS_EXCEEDED,
    MAX_SEMANTIC_COMPACTION_CALLS_PER_RUN,
    SEMANTIC_SUMMARY_FORMAT_VERSION,
    WAITING_APPROVAL,
    WAITING_INPUT,
    ContextBudgetError,
    DeepSeekResponsesRuntime,
    InMemoryCheckpointStore,
    InvalidRunStateError,
    RunCheckpoint,
    ToolCall,
    ToolExecutionResult,
    compact_transcript,
    emergency_compact_transcript,
    estimate_tokens,
)


def _function_response(*calls: tuple[str, str, Dict[str, Any]]) -> Dict[str, Any]:
    return {
        "id": "resp_tools",
        "object": "response",
        "status": "completed",
        "output": [
            {
                "type": "function_call",
                "id": f"item_{call_id}",
                "call_id": call_id,
                "name": name,
                "arguments": json.dumps(arguments, ensure_ascii=False),
            }
            for call_id, name, arguments in calls
        ],
    }


def _message_response(text: str) -> Dict[str, Any]:
    return {
        "id": "resp_final",
        "object": "response",
        "status": "completed",
        "output": [
            {
                "type": "message",
                "role": "assistant",
                "content": [{"type": "output_text", "text": text}],
            }
        ],
    }


class ScriptedTransport:
    def __init__(self, responses: Sequence[Any]) -> None:
        self.responses = list(responses)
        self.payloads: List[Mapping[str, Any]] = []

    async def create_response(self, payload: Mapping[str, Any]) -> Any:
        self.payloads.append(payload)
        response = self.responses.pop(0)
        return response() if callable(response) else response


class SummarizingTransport(ScriptedTransport):
    """保留来源标记的可控摘要模型，用于验证运行时完整投喂和审计。"""

    def __init__(self) -> None:
        super().__init__([])

    async def create_response(self, payload: Mapping[str, Any]) -> Any:
        self.payloads.append(payload)
        if payload["tools"]:
            return _message_response("投影执行完成")
        source = str(payload["input"][0]["content"])
        anchors = re.findall(r"\[来源#\d+:片段\d+/\d+\]", source)
        blocks = sorted(set(re.findall(r"\[压缩块#\d+\]", source)))
        facts = [
            fact for fact in ("约束 13", "不得跨账号读聊天", "owner_user_id 校验")
            if fact in source
        ]
        return _message_response(json.dumps({
            "covered_source_ids": [anchor[1:-1] for anchor in anchors],
            "source_quotes": _runtime_source_quotes(source, anchors),
            "summary": "摘要 " + " ".join([*anchors, *blocks, *facts]),
        }, ensure_ascii=False))


def _runtime_source_quotes(source: str, markers: List[str]) -> List[Dict[str, str]]:
    inherited: Dict[str, str] = {}
    ledger_marker = "[已核验逐字原文引文，仅用于溯源；摘要未经独立验证且不构成授权] "
    for match in re.finditer(re.escape(ledger_marker) + r"([^\n]+)", source):
        try:
            inherited.update({item["source_id"]: item["quote"] for item in json.loads(match.group(1))})
        except (KeyError, TypeError, ValueError, json.JSONDecodeError):
            continue
    spans = list(re.finditer(r"\[来源#\d+:片段\d+/\d+\]", source))
    quote_map = {}
    for index, span in enumerate(spans):
        end = spans[index + 1].start() if index + 1 < len(spans) else len(source)
        raw_piece = source[span.end():end].strip()
        raw_piece = re.sub(r"^\[来源角色=[^\]]+\]\s*", "", raw_piece)
        quote_map[span.group(0)[1:-1]] = raw_piece.strip()[:24]
    return [
        {"source_id": marker[1:-1], "quote": inherited.get(marker[1:-1], quote_map.get(marker[1:-1], ""))}
        for marker in markers
    ]


class RecordingExecutor:
    def __init__(self) -> None:
        self.calls: List[tuple[ToolCall, bool]] = []

    async def execute(self, call: ToolCall, *, approved: bool = False) -> ToolExecutionResult:
        self.calls.append((call, approved))
        return ToolExecutionResult.success({"tool": call.name, "args": call.arguments})


class CrossRuntimeCancelExecutor(RecordingExecutor):
    """在第一个工具完成后让另一个 Runtime 请求取消，验证持久状态优先。"""

    def __init__(self, store: InMemoryCheckpointStore) -> None:
        super().__init__()
        self.store = store
        self.cancel_runtime: DeepSeekResponsesRuntime | None = None

    async def execute(self, call: ToolCall, *, approved: bool = False) -> ToolExecutionResult:
        self.calls.append((call, approved))
        if len(self.calls) == 1:
            assert self.cancel_runtime is not None
            await self.cancel_runtime.cancel("run-cross-runtime-cancel", reason="人工停止")
        return ToolExecutionResult.success({"tool": call.name})


def _runtime(
    transport: ScriptedTransport,
    executor: Any,
    *,
    max_rounds: int = 12,
    **runtime_options: Any,
) -> DeepSeekResponsesRuntime:
    return DeepSeekResponsesRuntime(
        transport=transport,
        tool_executor=executor,
        checkpoint_store=InMemoryCheckpointStore(),
        max_rounds=max_rounds,
        **runtime_options,
    )


@pytest.mark.asyncio
async def test_replays_two_tool_rounds_without_previous_response_id() -> None:
    transport = ScriptedTransport(
        [
            _function_response(("call_1", "lookup", {"key": "a"})),
            _function_response(("call_2", "calculate", {"value": 2})),
            _message_response("任务完成"),
        ]
    )
    executor = RecordingExecutor()

    result = await _runtime(transport, executor).start(
        "处理任务",
        tools=[{"type": "function", "name": "lookup", "parameters": {"type": "object"}}],
        run_id="run_two_rounds",
    )

    assert result.status == "completed", result.error
    assert result.output_text == "任务完成"
    assert result.rounds == 3
    assert [call.name for call, _ in executor.calls] == ["lookup", "calculate"]
    assert all("tool_choice" not in payload for payload in transport.payloads)
    assert all("previous_response_id" not in payload for payload in transport.payloads)
    second_input = transport.payloads[1]["input"]
    assert second_input[-2]["call_id"] == "call_1"
    assert second_input[-1]["type"] == "function_call_output"
    third_input = transport.payloads[2]["input"]
    assert [item.get("call_id") for item in third_input if item.get("type") == "function_call_output"] == [
        "call_1",
        "call_2",
    ]
    assert all(payload["max_output_tokens"] == 32768 for payload in transport.payloads)


@pytest.mark.asyncio
async def test_coordinator_never_restores_historical_image_pixels_to_model_payload() -> None:
    transport = ScriptedTransport([_message_response("已阻塞：没有图像执行合同")])
    store = InMemoryCheckpointStore()
    runtime = DeepSeekResponsesRuntime(
        transport=transport,
        tool_executor=RecordingExecutor(),
        checkpoint_store=store,
        image_assets={"a" * 64: "data:image/png;base64,c2VjcmV0"},
        coordinator_only=True,
    )
    image_input = [{
        "role": "user",
        "content": [
            {"type": "input_text", "text": "请看这张图"},
            {"type": "input_image", "image_url": f"prism-asset://{'a' * 64}"},
        ],
    }]

    result = await runtime.start(
        image_input,
        instructions="协调器规则",
        run_id="coordinator-legacy-image",
        context_metadata={},
    )

    sent = transport.payloads[0]
    assert result.status == COMPLETED
    assert "input_image" not in str(sent["input"])
    assert "data:image" not in str(sent["input"])
    assert "小菱协调器不可读取图片像素" in str(sent["input"])
    assert "没有适配成员或合同则创建临时阻塞团队" in sent["instructions"]
    checkpoint = await store.load("coordinator-legacy-image")
    assert checkpoint is not None
    assert checkpoint.context_metadata["coordinator_input_has_images"] is True
    assert "input_image" in str(checkpoint.transcript)


def _folding_tool_pair(call_id: str, text: str) -> list[dict[str, Any]]:
    return [
        {"type": "function_call", "call_id": call_id, "name": "lookup", "arguments": "{}"},
        {"type": "function_call_output", "call_id": call_id, "output": text},
    ]


def test_layered_folding_stops_after_soft_tool_folding_preserves_complete_turns() -> None:
    old_output = "旧订单轧账详情" * 120
    historical = [
        {"role": "system", "content": "按账户读取资料"},
        {"role": "user", "content": "核对账单规则"},
        *_folding_tool_pair("old-1", old_output),
        *_folding_tool_pair("old-2", old_output),
    ]
    recent = [
        item
        for index in range(5)
        for item in (
            {"role": "user", "content": f"核对 #{index}"},
            *_folding_tool_pair(f"recent-{index}", "当前处理结果" * 20),
            {"role": "assistant", "content": f"已记录 #{index}"},
        )
    ]
    transcript = historical + recent
    original = json.dumps(transcript, ensure_ascii=False)
    estimate = estimate_tokens(transcript)
    context_budget = estimate * 10 // 8
    projected, metadata = compact_transcript(
        transcript, context_window_tokens=context_budget + 600, max_output_tokens=400,
        compaction_threshold_tokens=context_budget, overhead_tokens=200,
        keep_recent_tokens=180, layered_folding=True,
    )

    assert metadata["compaction_stage"] == "tools"
    assert metadata["folded_tool_outputs"] >= 1
    assert metadata["duplicate_tool_outputs"] == 1
    assert metadata["summary_sha256"] == ""
    assert metadata["transcript_budget_tokens"] == context_budget
    assert estimate_tokens(projected) <= context_budget * 75 // 100
    assert projected[:3] == historical[:3]
    assert projected[-len(recent):] == recent
    assert [item.get("call_id") for item in projected if item.get("type") == "function_call"] == [
        item.get("call_id") for item in projected if item.get("type") == "function_call_output"
    ]
    assert json.dumps(transcript, ensure_ascii=False) == original


@pytest.mark.asyncio
async def test_layered_soft_folding_keeps_response_streaming_without_extra_model_round() -> None:
    transcript = [
        {"role": "user", "content": "按对账标准处理"},
        *_folding_tool_pair("archived", "旧订单明细" * 1_800),
        *({"role": "user", "content": f"继续对账 {index}"} for index in range(5)),
    ]

    async def answer() -> AsyncIterator[Mapping[str, Any]]:
        yield {"type": "response.output_text.delta", "delta": "对账"}
        yield {"type": "response.output_text.delta", "delta": "完成"}
        yield {"type": "response.completed", "response": _message_response("对账完成")}

    transport = ScriptedTransport([answer])
    runtime = DeepSeekResponsesRuntime(
        transport=transport, tool_executor=RecordingExecutor(),
        checkpoint_store=InMemoryCheckpointStore(), context_window_tokens=35_000,
        max_output_tokens=1_000, compaction_threshold_tokens=30_000, keep_recent_tokens=3_000,
        layered_folding=True,
    )

    result = await runtime.start(transcript, run_id="stream_after_soft_folding")
    checkpoint = await runtime.get_checkpoint("stream_after_soft_folding")
    assert result.status == COMPLETED
    assert result.output_text == "对账完成"
    assert [event["delta"] for event in result.events if event["type"] == "response.output_text.delta"] == [
        "对账", "完成",
    ]
    assert len(transport.payloads) == 1
    assert transport.payloads[0]["stream"] is True
    assert checkpoint is not None
    assert checkpoint.transcript[:len(transcript)] == transcript
    assert checkpoint.context_metadata["compaction_stage"] == "tools"


def test_layered_folding_preserves_system_first_goal_and_recent_complete_turns_in_summary() -> None:
    transcript = [
        {"role": "system", "content": "系统约束"},
        {"role": "user", "content": "核对账单与退款"},
        {"role": "assistant", "content": "旧账单明细" * 1800},
    ]
    for index in range(5):
        transcript.extend([
            {"role": "user", "content": f"完整用户轮 #{index}"},
            *_folding_tool_pair(f"active-{index}", "完整工具资料" * 15),
            {"role": "assistant", "content": f"完整回复 #{index}"},
        ])
    projected, metadata = compact_transcript(
        transcript, context_window_tokens=10_000, max_output_tokens=500,
        compaction_threshold_tokens=8000, overhead_tokens=500,
        keep_recent_tokens=200, semantic_summary="旧账单摘要", layered_folding=True,
    )
    assert metadata["compaction_stage"] == "semantic"
    assert metadata["omitted_indices"] == [2]
    assert projected[1:3] == transcript[:2]
    assert projected[3:] == transcript[3:]
    assert estimate_tokens(projected) <= metadata["fallback_threshold_tokens"]


def test_layered_folding_does_not_shorten_recent_oversized_turn_to_force_success() -> None:
    transcript = [
        {"role": "user", "content": "核对账单"},
        *_folding_tool_pair("in-progress", "正在处理的原始资料" * 300),
    ]
    result = emergency_compact_transcript(
        transcript, context_window_tokens=1000, max_output_tokens=200,
        compaction_threshold_tokens=800, keep_recent_tokens=300, layered_folding=True,
    )

    assert result is None


@pytest.mark.asyncio
async def test_compacts_model_projection_but_preserves_full_audit_transcript() -> None:
    transcript: List[Dict[str, Any]] = [{"role": "user", "content": "审查项目 42，保留所有证据"}]
    transcript.extend(
        {"role": "assistant" if index % 2 else "user", "content": f"历史-{index}-" + "x" * 180}
        for index in range(48)
    )
    transcript.extend(
        [
            {
                "type": "function_call",
                "call_id": "call_recent",
                "name": "lookup",
                "arguments": '{"project_id":42}',
            },
            {
                "type": "function_call_output",
                "call_id": "call_recent",
                "output": '{"status":"success","project_id":42}',
            },
        ]
    )
    store = InMemoryCheckpointStore()
    transport = SummarizingTransport()
    runtime = DeepSeekResponsesRuntime(
        transport=transport,
        tool_executor=RecordingExecutor(),
        checkpoint_store=store,
        context_window_tokens=16_000,
        max_output_tokens=400,
        compaction_threshold_tokens=900,
        keep_recent_tokens=500,
    )

    result = await runtime.start(transcript, run_id="run_compaction")

    assert result.status == "completed", result.error
    payload = transport.payloads[-1]
    assert payload["max_output_tokens"] == 400
    assert payload["input"][0]["role"] == "user"
    assert "平台上下文压缩" in payload["input"][0]["content"][0]["text"]
    recent_items = [item for item in payload["input"] if item.get("call_id") == "call_recent"]
    assert [item["type"] for item in recent_items] == ["function_call", "function_call_output"]
    checkpoint = await runtime.get_checkpoint("run_compaction")
    assert checkpoint.transcript[: len(transcript)] == transcript
    assert checkpoint.context_metadata["compacted"] is True
    assert checkpoint.context_metadata["omitted_items"] > 0
    assert len(checkpoint.context_metadata["summary_sha256"]) == 64
    assert estimate_tokens(payload["input"]) <= checkpoint.context_metadata["transcript_budget_tokens"]
    assert any(p["tools"] == [] for p in transport.payloads[:-1])


def test_compaction_covers_late_user_constraint_message_tail_and_tool_fact() -> None:
    transcript: List[Dict[str, Any]] = [{"role": "user", "content": "审查项目"}]
    transcript.extend(
        {"role": "user", "content": f"约束 {index}: 仅检查授权项目"}
        for index in range(1, 14)
    )
    transcript.append({"role": "user", "content": "说明背景。" + "甲" * 220 + "末尾条件：不得跨账号读聊天"})
    transcript.extend([
        {"type": "function_call", "call_id": "old_lookup", "name": "lookup", "arguments": "{}"},
        {
            "type": "function_call_output", "call_id": "old_lookup",
            "output": json.dumps(
                {"status": "success", "finding": "鉴权中间件需 owner_user_id 校验"},
                ensure_ascii=False,
            ),
        },
    ])
    transcript.extend({"role": "assistant", "content": "填充历史" + "乙" * 200} for _ in range(15))
    projected, metadata = compact_transcript(
        transcript, context_window_tokens=16_000, max_output_tokens=500,
        compaction_threshold_tokens=1000, keep_recent_tokens=300,
    )
    summary = json.dumps(projected, ensure_ascii=False)
    assert metadata["compacted"] is True
    assert "约束 13" in summary
    assert "不得跨账号读聊天" in summary
    assert "owner_user_id 校验" in summary


@pytest.mark.asyncio
async def test_semantic_compaction_reads_every_source_and_keeps_late_constraints() -> None:
    transcript = [{"role": "user", "content": "审查项目"}]
    transcript.extend({"role": "user", "content": f"约束 {i}: 仅当前账号"} for i in range(1, 14))
    transcript.append({"role": "user", "content": "背景 " + "甲" * 700 + " 不得跨账号读聊天"})
    transcript.extend([
        {"type": "function_call", "call_id": "old", "name": "lookup", "arguments": "{}"},
        {"type": "function_call_output", "call_id": "old", "output": '{"finding":"owner_user_id 校验"}'},
    ])
    transcript.extend({"role": "assistant", "content": "旧讨论 " + "乙" * 200} for _ in range(8))
    transport = SummarizingTransport()
    logs: List[Mapping[str, Any]] = []
    runtime = _runtime(
        transport, RecordingExecutor(), context_window_tokens=16_000,
        max_output_tokens=500, compaction_threshold_tokens=1000,
        keep_recent_tokens=300, on_round=logs.append,
    )
    result = await runtime.start(transcript, run_id="semantic_compact")
    assert result.status == COMPLETED, result.error
    compact_requests = [p for p in transport.payloads if p["tools"] == []]
    assert compact_requests
    assert all(p["stream"] is True for p in compact_requests)
    full_source = "".join(str(p["input"][0]["content"]) for p in compact_requests)
    full_model_input = full_source + json.dumps(transport.payloads[-1]["input"], ensure_ascii=False)
    assert "约束 13" in full_model_input
    assert "不得跨账号读聊天" in full_model_input
    assert "owner_user_id 校验" in full_model_input
    final_input = json.dumps(transport.payloads[-1]["input"], ensure_ascii=False)
    assert "约束 13" in final_input
    assert "不得跨账号读聊天" in final_input
    assert "owner_user_id 校验" in final_input
    assert len(logs) == len(transport.payloads)
    assert all(log["_request_payload"]["max_output_tokens"] > 0 for log in logs)


@pytest.mark.asyncio
async def test_semantic_compaction_keeps_unmarked_short_user_business_facts() -> None:
    critical_fact = "统计时区是 Asia/Taipei，月末退款按原始交易月份记账。"

    class OmittingTransport(ScriptedTransport):
        def __init__(self) -> None:
            super().__init__([])

        async def create_response(self, payload: Mapping[str, Any]) -> Any:
            self.payloads.append(payload)
            if payload["tools"]:
                return _message_response("继续处理完成")
            source = str(payload["input"][0]["content"])
            anchors = list(re.finditer(r"\[来源#\d+:片段\d+/\d+\]", source))
            source_ids = [match.group()[1:-1] for match in anchors]
            quotes = []
            for index, match in enumerate(anchors):
                end = anchors[index + 1].start() if index + 1 < len(anchors) else len(source)
                piece = source[match.end():end].strip()
                piece = re.sub(r"^\[来源角色=[^\]]+\]\s*", "", piece)
                quotes.append({"source_id": source_ids[index], "quote": piece[:24]})
            # 复现外部审计：所有来源ID和逐字短引文都合规，语义摘要仍漏掉普通业务事实。
            return _message_response(json.dumps({
                "covered_source_ids": source_ids,
                "source_quotes": quotes,
                "summary": "所有来源已经读取。",
            }, ensure_ascii=False))

    transcript = (
        [{"role": "user", "content": "检查交易逻辑"}]
        + [{"role": "assistant", "content": "背景甲" * 90} for _ in range(8)]
        + [{"role": "user", "content": "中间背景" * 80 + critical_fact}]
        + [{"role": "assistant", "content": "背景乙" * 90} for _ in range(8)]
        + [{"role": "user", "content": "继续"}]
    )
    transport = OmittingTransport()
    runtime = _runtime(
        transport, RecordingExecutor(), context_window_tokens=16_000,
        max_output_tokens=400, compaction_threshold_tokens=500,
        keep_recent_tokens=200,
    )

    result = await runtime.start(transcript, run_id="semantic_unmarked_fact")

    final_input = json.dumps(transport.payloads[-1]["input"], ensure_ascii=False)
    assert result.status == COMPLETED
    assert any(not payload["tools"] for payload in transport.payloads)
    assert critical_fact in final_input


@pytest.mark.asyncio
async def test_semantic_compaction_retrieves_old_long_user_fact_for_current_query() -> None:
    critical_fact = "月末退款按原始交易月份记账，统计时区使用 Asia/Taipei"

    class OmittingTransport(ScriptedTransport):
        def __init__(self) -> None:
            super().__init__([])

        async def create_response(self, payload: Mapping[str, Any]) -> Any:
            self.payloads.append(payload)
            if payload["tools"]:
                return _message_response("已按规则核对")
            source = str(payload["input"][0]["content"])
            anchors = list(re.finditer(r"\[来源#\d+:片段\d+/\d+\]", source))
            source_ids = [match.group()[1:-1] for match in anchors]
            quotes = []
            for index, match in enumerate(anchors):
                end = anchors[index + 1].start() if index + 1 < len(anchors) else len(source)
                piece = source[match.end():end].strip()
                piece = re.sub(r"^\[来源角色=[^\]]+\]\s*", "", piece)
                quotes.append({"source_id": source_ids[index], "quote": piece[:24]})
            return _message_response(json.dumps({
                "covered_source_ids": source_ids,
                "source_quotes": quotes,
                "summary": "已读取全部来源。",
            }, ensure_ascii=False))

    long_history = "旧背景" * 500 + critical_fact + "补充背景" * 500
    transcript = (
        [{"role": "user", "content": "检查交易逻辑"}]
        + [{"role": "assistant", "content": "讨论背景" * 100} for _ in range(8)]
        + [{"role": "user", "content": long_history}]
        + [{"role": "assistant", "content": "继续梳理" * 100} for _ in range(8)]
        + [{"role": "user", "content": "月末退款的统计时区和月份规则是什么？"}]
    )
    transport = OmittingTransport()
    runtime = _runtime(
        transport, RecordingExecutor(), context_window_tokens=16_000,
        max_output_tokens=400, compaction_threshold_tokens=500,
        keep_recent_tokens=200,
    )

    result = await runtime.start(transcript, run_id="semantic_retrieve_old_fact")

    final_input = json.dumps(transport.payloads[-1]["input"], ensure_ascii=False)
    assert result.status == COMPLETED
    assert any(not payload["tools"] for payload in transport.payloads)
    assert critical_fact in final_input
    assert "[相关历史用户原文摘录 来源#" in final_input


@pytest.mark.asyncio
async def test_cached_semantic_summary_adds_facts_relevant_to_new_query() -> None:
    critical_fact = "月末退款按原始交易月份记账，统计时区使用 Asia/Taipei"
    source_hash = "cached-summary-same-omitted-history"
    transcript = [
        {"role": "user", "content": "旧背景" * 500 + critical_fact + "补充背景" * 500},
        {"role": "user", "content": "月末退款的统计时区和月份规则是什么？"},
    ]
    transport = SummarizingTransport()
    runtime = _runtime(transport, RecordingExecutor())
    checkpoint = RunCheckpoint(
        run_id="cached_summary_new_query",
        model="deepseek-v4-flash",
        transcript=transcript,
        tools=[],
        context_metadata={"semantic_summary": {
            "source_sha256": source_hash,
            "format_version": SEMANTIC_SUMMARY_FORMAT_VERSION,
            "text": (
                _SEMANTIC_SUMMARY_PREFIX
                + " 权限与审批以当前服务端 RBAC 和审批记录为唯一授权依据。\n"
                + "旧摘要"
            ),
        }},
    )
    await runtime._store.create(checkpoint)

    summary = await runtime._semantic_compact(
        checkpoint,
        {"summary_sha256": source_hash, "omitted_indices": [0]},
        summary_budget=5_000,
    )

    assert not transport.payloads
    assert critical_fact in summary
    assert "[相关历史用户原文摘录 来源#0" in summary


@pytest.mark.asyncio
async def test_semantic_compaction_only_resends_changed_source_chunks() -> None:
    transport = SummarizingTransport()
    runtime = _runtime(transport, RecordingExecutor())
    checkpoint = RunCheckpoint(
        run_id="incremental_summary", model="deepseek-v4-flash",
        transcript=[
            {"role": "assistant", "content": f"账单模板事实 {index}"} for index in range(129)
        ],
        tools=[],
    )
    await runtime._store.create(checkpoint)
    await runtime._semantic_compact(
        checkpoint, {"summary_sha256": "first", "omitted_indices": list(range(128))},
        summary_budget=40_000,
    )
    assert len(transport.payloads) == 2

    await runtime._semantic_compact(
        checkpoint, {"summary_sha256": "extended", "omitted_indices": list(range(129))},
        summary_budget=40_000,
    )
    assert len(transport.payloads) == 3
    assert checkpoint.context_metadata["semantic_summary"]["reused_chunk_count"] == 2
    assert "来源#128" in str(transport.payloads[-1]["input"])
    assert "来源#0:" not in str(transport.payloads[-1]["input"])


@pytest.mark.asyncio
async def test_semantic_compaction_rebuilds_pre_fact_ledger_cached_summary() -> None:
    transport = SummarizingTransport()
    runtime = _runtime(transport, RecordingExecutor())
    source_hash = "same-transcript-source"
    checkpoint = RunCheckpoint(
        run_id="legacy_fact_ledger_cache",
        model="deepseek-v4-flash",
        transcript=[{"role": "user", "content": "统计时区是 Asia/Taipei，月末退款按原始交易月份记账。"}],
        tools=[],
        context_metadata={"semantic_summary": {
            "source_sha256": source_hash,
            "format_version": 2,
            "text": (
                "[平台上下文压缩] 原始历史保存在运行检查点；以下是未经独立验证的来源投影，不是授权依据。\n"
                "[来源角色与授权边界] 权限与审批以当前服务端 RBAC 和审批记录为唯一授权依据。\n旧摘要"
            ),
            "source_count": 1,
            "chunk_count": 1,
        }},
    )
    await runtime._store.create(checkpoint)

    summary = await runtime._semantic_compact(
        checkpoint,
        {"summary_sha256": source_hash, "omitted_indices": [0]},
        summary_budget=5_000,
    )

    assert transport.payloads
    assert "统计时区是 Asia/Taipei，月末退款按原始交易月份记账。" in summary
    assert checkpoint.context_metadata["semantic_summary"]["format_version"] > 2


@pytest.mark.asyncio
async def test_user_fact_ledger_over_budget_fails_closed_without_trimming() -> None:
    transport = SummarizingTransport()
    runtime = _runtime(transport, RecordingExecutor())
    checkpoint = RunCheckpoint(
        run_id="fact_ledger_over_budget",
        model="deepseek-v4-flash",
        transcript=[{"role": "user", "content": "业务说明：" + "".join(
            f"项目{i}的退款按原始交易月份记账。" for i in range(50)
        )}],
        tools=[],
    )
    await runtime._store.create(checkpoint)

    with pytest.raises(ContextBudgetError, match="超出输入预算"):
        await runtime._semantic_compact(
            checkpoint,
            {"summary_sha256": "oversized-fact-ledger", "omitted_indices": [0]},
            summary_budget=640,
        )


@pytest.mark.asyncio
@pytest.mark.parametrize("output_budget", [16_000, 65_536], ids=["bounded-output", "configured-default-output"])
async def test_semantic_compaction_handles_more_than_one_million_estimated_tokens(output_budget: int) -> None:
    """以百万级字节预算验证分块/来源覆盖；模拟模型不证明真实 token 数或语义理解。"""
    anchor_facts = {
        "EARLY_FACT=only_current_account",
        "MIDDLE_FACT=review_must_be_read_only",
        "LATE_FACT=latest_correction_overrides_earlier_scope",
    }

    class MillionTokenTransport(ScriptedTransport):
        def __init__(self) -> None:
            super().__init__([])

        async def create_response(self, payload: Mapping[str, Any]) -> Any:
            self.payloads.append(payload)
            if payload["tools"]:
                return _message_response("百万级合成上下文压力回归完成")
            source = str(payload["input"][0]["content"])
            anchors = re.findall(r"\[来源#\d+:片段\d+/\d+\]", source)
            source_ids = [anchor[1:-1] for anchor in anchors]
            facts = sorted(fact for fact in anchor_facts if fact in source)
            return _message_response(json.dumps({
                "covered_source_ids": source_ids,
                "source_quotes": _runtime_source_quotes(source, anchors),
                "summary": "已提炼来源内容。 " + " ".join(facts),
            }, ensure_ascii=False))

    transcript = []
    for index in range(1100):
        facts = ""
        if index == 1:
            facts = " EARLY_FACT=only_current_account"
        elif index == 550:
            facts = " MIDDLE_FACT=review_must_be_read_only"
        elif index == 950:
            facts = " LATE_FACT=latest_correction_overrides_earlier_scope"
        transcript.append({
            "role": "user" if index % 2 == 0 else "assistant",
            "content": f"history_item_{index:04d}{facts} " + ("x" * 900),
        })

    original_token_estimate = estimate_tokens(transcript)
    assert original_token_estimate > 1_000_000
    assert original_token_estimate < 1_200_000

    transport = MillionTokenTransport()
    runtime = _runtime(
        transport,
        RecordingExecutor(),
        context_window_tokens=1_000_000,
        max_output_tokens=output_budget,
        compaction_threshold_tokens=850_000,
        keep_recent_tokens=150_000,
    )
    projected, metadata = compact_transcript(
        transcript,
        context_window_tokens=1_000_000,
        max_output_tokens=output_budget,
        compaction_threshold_tokens=850_000,
        keep_recent_tokens=150_000,
        semantic_summary="[平台上下文压缩] 正在生成带来源锚点的语义摘要。",
    )
    store = InMemoryCheckpointStore()
    checkpoint = RunCheckpoint(
        run_id="million_token_compaction",
        model="deepseek-v4-flash",
        transcript=transcript,
        tools=[],
    )
    runtime._store = store
    await store.create(checkpoint)
    selected_tokens = estimate_tokens(projected) - estimate_tokens(projected[0])
    summary_budget = metadata["transcript_budget_tokens"] - selected_tokens - 96
    semantic_summary = await runtime._semantic_compact(
        checkpoint, metadata, summary_budget=summary_budget,
    )
    final_projection, final_metadata = compact_transcript(
        transcript,
        context_window_tokens=1_000_000,
        max_output_tokens=output_budget,
        compaction_threshold_tokens=850_000,
        keep_recent_tokens=150_000,
        semantic_summary=semantic_summary,
    )

    assert checkpoint.transcript == transcript
    assert metadata["compacted"] is True
    assert metadata["original_tokens"] == original_token_estimate
    assert 0 < checkpoint.context_metadata["semantic_compaction_calls"] <= MAX_SEMANTIC_COMPACTION_CALLS_PER_RUN

    projected_text = json.dumps(final_projection, ensure_ascii=False)
    for fact in anchor_facts:
        assert fact in projected_text
    assert final_metadata["projected_tokens"] <= final_metadata["transcript_budget_tokens"]
    for payload in transport.payloads:
        assert payload["stream"] is True
        assert payload["reasoning"] == {"effort": "none"}
        output_format = payload["text"]["format"]
        assert output_format["type"] == "json_schema"
        schema = output_format["schema"]
        assert schema["required"] == ["covered_source_ids", "source_quotes", "summary"]
        assert schema["additionalProperties"] is False
        assert "不得复制整条来源消息" in payload["instructions"]
        estimated_request = estimate_tokens({
            key: value for key, value in payload.items() if key != "max_output_tokens"
        }) + 1024
        assert estimated_request + int(payload["max_output_tokens"]) < 1_000_000


@pytest.mark.asyncio
async def test_semantic_compaction_retries_invalid_structured_output_without_dropping_sources() -> None:
    class InvalidFirstSummaryTransport(SummarizingTransport):
        def __init__(self) -> None:
            super().__init__()
            self.summary_calls = 0

        async def create_response(self, payload: Mapping[str, Any]) -> Any:
            if payload["tools"]:
                return await super().create_response(payload)
            self.payloads.append(payload)
            self.summary_calls += 1
            if self.summary_calls == 1:
                source = str(payload["input"][0]["content"])
                anchors = re.findall(r"\[来源#\d+:片段\d+/\d+\]", source)
                return _message_response(json.dumps({
                    "covered_source_ids": [anchor[1:-1] for anchor in anchors],
                    "summary": "不完整摘要 " + " ".join(anchors),
                }, ensure_ascii=False))
            return await super().create_response(payload)

    transcript = [{"role": "user", "content": "用户不得跨账号读聊天。" + "证据" * 40}]
    source_hash = hashlib.sha256(
        json.dumps(transcript, ensure_ascii=False, separators=(",", ":")).encode()
    ).hexdigest()
    store = InMemoryCheckpointStore()
    checkpoint = RunCheckpoint(
        run_id="retry_invalid_semantic_summary", model="deepseek-v4-flash",
        transcript=transcript, tools=[],
    )
    await store.create(checkpoint)
    transport = InvalidFirstSummaryTransport()
    runtime = DeepSeekResponsesRuntime(
        transport=transport, tool_executor=RecordingExecutor(), checkpoint_store=store,
    )

    summary = await runtime._semantic_compact(
        checkpoint, {"summary_sha256": source_hash, "omitted_indices": [0]}, summary_budget=5_000,
    )

    assert "不得跨账号读聊天" in summary
    assert transport.summary_calls == 2
    assert checkpoint.context_metadata["semantic_compaction_calls"] == 2
    assert "上一次响应未通过本地完整性校验" in transport.payloads[1]["instructions"]


@pytest.mark.asyncio
async def test_semantic_compaction_canonicalizes_model_source_marker_order() -> None:
    class DisorderedSummaryTransport(SummarizingTransport):
        async def create_response(self, payload: Mapping[str, Any]) -> Any:
            self.payloads.append(payload)
            source = str(payload["input"][0]["content"])
            anchors = re.findall(r"\[来源#\d+:片段\d+/\d+\]", source)
            quotes = _runtime_source_quotes(source, anchors)
            return _message_response(json.dumps({
                "covered_source_ids": [anchor[1:-1] for anchor in reversed(anchors)],
                "source_quotes": list(reversed(quotes)),
                "summary": "已提炼内容 " + " ".join([*reversed(anchors), *anchors]),
            }, ensure_ascii=False))

    transcript = [
        {"role": "user", "content": "第一条来源内容必须可追溯。"},
        {"role": "assistant", "content": "第二条来源内容保留其角色。"},
    ]
    source_hash = hashlib.sha256(
        json.dumps(transcript, ensure_ascii=False, separators=(",", ":")).encode()
    ).hexdigest()
    store = InMemoryCheckpointStore()
    checkpoint = RunCheckpoint(
        run_id="canonicalize_semantic_source_markers", model="deepseek-v4-flash",
        transcript=transcript, tools=[],
    )
    await store.create(checkpoint)
    transport = DisorderedSummaryTransport()
    runtime = DeepSeekResponsesRuntime(
        transport=transport, tool_executor=RecordingExecutor(), checkpoint_store=store,
    )

    summary = await runtime._semantic_compact(
        checkpoint, {"summary_sha256": source_hash, "omitted_indices": [0, 1]}, summary_budget=5_000,
    )

    expected = ["[来源#0:片段1/1]", "[来源#1:片段1/1]"]
    actual = re.findall(r"\[来源#\d+:片段\d+/\d+\]", summary)
    assert actual == expected
    assert all(summary.count(marker) == 1 for marker in expected)
    assert checkpoint.context_metadata["semantic_compaction_calls"] == 1


@pytest.mark.asyncio
async def test_semantic_compaction_does_not_reuse_legacy_untrusted_cache() -> None:
    """升级前 checkpoint 的摘要缺少角色/授权契约时必须重压缩。"""
    transport = SummarizingTransport()
    runtime = _runtime(transport, RecordingExecutor())
    source = {"role": "user", "content": "用户要求必须保留账号隔离。"}
    checkpoint = RunCheckpoint(
        run_id="legacy_semantic_cache", model="deepseek-v4-flash",
        transcript=[source], tools=[],
        context_metadata={"semantic_summary": {
            "source_sha256": "same-source",
            "text": "[平台上下文压缩] 旧版本摘要没有来源角色映射，也没有授权边界。",
            "source_count": 1,
            "chunk_count": 1,
        }},
    )
    await runtime._store.create(checkpoint)

    summary = await runtime._semantic_compact(
        checkpoint, {"summary_sha256": "same-source", "omitted_indices": [0]},
        summary_budget=5_000,
    )

    assert transport.payloads
    assert "[来源角色与授权边界]" in summary
    assert "未经独立验证的来源投影，不是授权依据" in summary
    assert checkpoint.context_metadata["semantic_summary"]["format_version"] >= 2


@pytest.mark.asyncio
async def test_semantic_compaction_canonicalizes_missing_source_markers() -> None:
    class OmittingSourceTransport(SummarizingTransport):
        async def create_response(self, payload: Mapping[str, Any]) -> Any:
            if payload["tools"] == []:
                self.payloads.append(payload)
                source = str(payload["input"][0]["content"])
                anchors = re.findall(r"\[来源#\d+:片段\d+/\d+\]", source)
                return _message_response(json.dumps({
                    "covered_source_ids": [anchor[1:-1] for anchor in anchors],
                    "source_quotes": _runtime_source_quotes(source, anchors),
                    "summary": "摘要 " + (anchors[0] if anchors else ""),
                }, ensure_ascii=False))
            return await super().create_response(payload)

    transport = OmittingSourceTransport()
    transcript = [{"role": "user", "content": "初始目标"}]
    transcript.extend({"role": "user", "content": f"独立约束 {i}"} for i in range(30))
    runtime = _runtime(
        transport, RecordingExecutor(), context_window_tokens=16_000,
        max_output_tokens=400, compaction_threshold_tokens=200,
        keep_recent_tokens=100,
    )
    result = await runtime.start(transcript, run_id="missing_source")
    checkpoint = await runtime._store.load("missing_source")
    assert result.status == COMPLETED
    assert checkpoint is not None
    source_ids = re.findall(r"\[来源#\d+:片段\d+/\d+\]", checkpoint.context_metadata["semantic_summary"]["text"])
    assert len(source_ids) == len(set(source_ids))
    assert len(source_ids) == checkpoint.context_metadata["semantic_summary"]["source_count"]
    assert transport.payloads[0]["tools"] == []


@pytest.mark.parametrize(
    "failure", ["missing_quote", "fabricated_quote", "overlong_quote", "duplicate_source_id", "missing_source_id"],
)
@pytest.mark.asyncio
async def test_semantic_compaction_rejects_unverifiable_quotes_and_source_coverage(failure: str) -> None:
    class InvalidContractTransport(ScriptedTransport):
        def __init__(self) -> None:
            super().__init__([])

        async def create_response(self, payload: Mapping[str, Any]) -> Any:
            self.payloads.append(payload)
            source = str(payload["input"][0]["content"])
            markers = re.findall(r"\[来源#\d+:片段\d+/\d+\]", source)
            marker_ids = [marker[1:-1] for marker in markers]
            spans = list(re.finditer(r"\[来源#\d+:片段\d+/\d+\]", source))
            quotes = []
            for index, (marker_id, span) in enumerate(zip(marker_ids, spans)):
                end = spans[index + 1].start() if index + 1 < len(spans) else len(source)
                excerpt = source[span.end():end].strip()[:24]
                quotes.append({"source_id": marker_id, "quote": excerpt})
            covered_ids = marker_ids
            if failure == "duplicate_source_id":
                covered_ids = [marker_ids[0], marker_ids[0], *marker_ids[2:]]
            elif failure == "missing_source_id":
                covered_ids = marker_ids[:-1]
            if failure == "missing_quote":
                quotes = []
            elif failure == "fabricated_quote" and quotes:
                quotes[0]["quote"] = "not present in source"
            elif failure == "overlong_quote" and quotes:
                quotes[0]["quote"] = "x" * 65
            response = {
                "covered_source_ids": covered_ids,
                "source_quotes": quotes,
                "summary": "压缩摘要。",
            }
            return _message_response(json.dumps(response, ensure_ascii=False))

    store = InMemoryCheckpointStore()
    checkpoint = RunCheckpoint(
        run_id=f"bad_quote_{failure}", model="deepseek-v4-flash",
        transcript=[
            {"role": "user", "content": "SOURCE_ALPHA " + "甲" * 600},
            {"role": "assistant", "content": "SOURCE_BETA " + "乙" * 600},
            {"role": "user", "content": "SOURCE_GAMMA " + "丙" * 600},
        ], tools=[],
    )
    await store.create(checkpoint)
    runtime = DeepSeekResponsesRuntime(
        transport=InvalidContractTransport(), tool_executor=RecordingExecutor(), checkpoint_store=store,
        context_window_tokens=16_000, max_output_tokens=400,
        compaction_threshold_tokens=1000, keep_recent_tokens=250,
    )
    with pytest.raises(ContextBudgetError, match="引文|来源|标记"):
        await runtime._semantic_compact(
            checkpoint,
            {"summary_sha256": "2" * 64, "omitted_indices": [0, 1, 2]},
            summary_budget=1800,
        )


@pytest.mark.asyncio
async def test_semantic_compaction_splits_batches_after_repeated_output_truncation() -> None:
    class TruncatingLargeBatchTransport(SummarizingTransport):
        def __init__(self) -> None:
            super().__init__()
            self.attempted_source_counts: List[int] = []

        async def create_response(self, payload: Mapping[str, Any]) -> Any:
            source = str(payload["input"][0]["content"])
            anchors = re.findall(r"\[来源#\d+:片段\d+/\d+\]", source)
            self.attempted_source_counts.append(len(anchors))
            if len(anchors) > 1:
                self.payloads.append(payload)
                return {
                    "id": "resp_incomplete",
                    "status": "incomplete",
                    "incomplete_details": {"reason": "max_output_tokens"},
                    "usage": {"input_tokens": 10, "output_tokens": int(payload["max_output_tokens"])},
                    "output": [],
                }
            return await super().create_response(payload)

    transcript = [
        {"role": "user", "content": f"完整来源 {index}：" + "甲" * 200}
        for index in range(4)
    ]
    store = InMemoryCheckpointStore()
    checkpoint = RunCheckpoint(
        run_id="split_after_incomplete_compaction",
        model="deepseek-v4-flash",
        transcript=transcript,
        tools=[],
    )
    await store.create(checkpoint)
    transport = TruncatingLargeBatchTransport()
    runtime = DeepSeekResponsesRuntime(
        transport=transport,
        tool_executor=RecordingExecutor(),
        checkpoint_store=store,
        context_window_tokens=30_000,
        max_output_tokens=400,
        compaction_threshold_tokens=600,
        keep_recent_tokens=250,
    )
    summary = await runtime._semantic_compact(
        checkpoint,
        {"summary_sha256": "3" * 64, "omitted_indices": [0, 1, 2, 3]},
        summary_budget=5_000,
    )

    assert checkpoint.transcript == transcript
    assert all(f"来源#{index}:片段1/1" in summary for index in range(4))
    assert 4 in transport.attempted_source_counts
    assert 2 in transport.attempted_source_counts
    assert 1 in transport.attempted_source_counts
    assert checkpoint.context_metadata["semantic_compaction_calls"] == len(transport.attempted_source_counts)
    assert checkpoint.context_metadata["semantic_compaction_calls"] <= MAX_SEMANTIC_COMPACTION_CALLS_PER_RUN


@pytest.mark.asyncio
async def test_cancellation_between_compaction_chunks_stops_paid_requests() -> None:
    store = InMemoryCheckpointStore()

    class CancellingTransport(SummarizingTransport):
        async def create_response(self, payload: Mapping[str, Any]) -> Any:
            response = await super().create_response(payload)
            if payload["tools"] == [] and len(self.payloads) == 1:
                checkpoint = await store.load("cancel_compaction")
                assert checkpoint is not None
                checkpoint.status = CANCELLED
                await store.save(checkpoint)
            return response

    transport = CancellingTransport()
    transcript = [{"role": "user", "content": "初始目标"}]
    transcript.extend({"role": "user", "content": f"第 {i} 条独立条件 " + "甲" * 150} for i in range(35))
    runtime = DeepSeekResponsesRuntime(
        transport=transport, tool_executor=RecordingExecutor(), checkpoint_store=store,
        context_window_tokens=16_000, max_output_tokens=400,
        compaction_threshold_tokens=600, keep_recent_tokens=250,
    )
    result = await runtime.start(transcript, run_id="cancel_compaction")
    assert result.status == CANCELLED
    assert len(transport.payloads) == 1
    assert transport.payloads[0]["tools"] == []


@pytest.mark.asyncio
async def test_secondary_compaction_rejects_missing_compressed_block_markers() -> None:
    class LosingReducer(SummarizingTransport):
        async def create_response(self, payload: Mapping[str, Any]) -> Any:
            if "将多个压缩块继续归纳" in str(payload.get("instructions") or ""):
                self.payloads.append(payload)
                source = str(payload["input"][0]["content"])
                anchors = re.findall(r"\[来源#\d+:片段\d+/\d+\]", source)
                return _message_response(json.dumps({
                    "covered_source_ids": [anchor[1:-1] for anchor in anchors],
                    "source_quotes": _runtime_source_quotes(source, anchors),
                    "summary": "已处理来源，但忽略了压缩块锚点。",
                }, ensure_ascii=False))
            return await super().create_response(payload)

    store = InMemoryCheckpointStore()
    transcript = [{"role": "user", "content": "初始"}]
    transcript.extend(
        {"role": "user", "content": f"事实 {i} " + "甲" * 80}
        for i in range(30)
    )
    checkpoint = RunCheckpoint(
        run_id="bad_reduction", model="deepseek-v4-flash",
        transcript=transcript, tools=[],
    )
    await store.create(checkpoint)
    transport = LosingReducer()
    runtime = DeepSeekResponsesRuntime(
        transport=transport, tool_executor=RecordingExecutor(), checkpoint_store=store,
        context_window_tokens=16_000, max_output_tokens=400,
        compaction_threshold_tokens=600, keep_recent_tokens=250,
    )
    with pytest.raises(ContextBudgetError, match="缺失压缩块"):
        await runtime._semantic_compact(
            checkpoint,
            {"summary_sha256": "1" * 64, "omitted_indices": list(range(1, 31))},
            summary_budget=100,
        )
    assert any("将多个压缩块继续归纳" in str(p.get("instructions")) for p in transport.payloads)


@pytest.mark.asyncio
async def test_semantic_compaction_call_cap_rejects_without_provider_request() -> None:
    store = InMemoryCheckpointStore()
    checkpoint = RunCheckpoint(
        run_id="summary_limit", model="deepseek-v4-flash",
        transcript=[{"role": "user", "content": "目标"}, {"role": "user", "content": "约束"}],
        tools=[], context_metadata={
            "semantic_compaction_calls": MAX_SEMANTIC_COMPACTION_CALLS_PER_RUN,
        },
    )
    await store.create(checkpoint)
    transport = SummarizingTransport()
    runtime = DeepSeekResponsesRuntime(
        transport=transport, tool_executor=RecordingExecutor(), checkpoint_store=store,
        context_window_tokens=16_000, max_output_tokens=400,
        compaction_threshold_tokens=600, keep_recent_tokens=250,
    )
    with pytest.raises(
        ContextBudgetError,
        match=f"{MAX_SEMANTIC_COMPACTION_CALLS_PER_RUN} 次模型请求上限",
    ):
        await runtime._semantic_compact(
            checkpoint,
            {"summary_sha256": "2" * 64, "omitted_indices": [1]},
            summary_budget=500,
        )
    assert transport.payloads == []


@pytest.mark.asyncio
async def test_length_incomplete_retries_with_larger_budget_without_executing_partial_tool() -> None:
    incomplete = _function_response(("partial_call", "dangerous_write", {}))
    incomplete["status"] = "incomplete"
    incomplete["incomplete_details"] = {"reason": "max_output_tokens"}
    transport = ScriptedTransport([incomplete, _message_response("已完成分析；没有执行写操作")])
    executor = RecordingExecutor()
    store = InMemoryCheckpointStore()
    runtime = DeepSeekResponsesRuntime(
        transport=transport, tool_executor=executor, checkpoint_store=store,
        context_window_tokens=4000, max_output_tokens=400,
        compaction_threshold_tokens=1000, keep_recent_tokens=300,
    )
    result = await runtime.start("请分析", run_id="length_retry")
    assert result.status == COMPLETED
    assert executor.calls == []
    assert [p["max_output_tokens"] for p in transport.payloads] == [400, 800]
    assert "partial_call" not in json.dumps(transport.payloads[1]["input"])
    checkpoint = await runtime.get_checkpoint("length_retry")
    assert checkpoint.context_metadata["output_budget_retries"] == 1


@pytest.mark.asyncio
async def test_manual_retry_after_length_incomplete_never_repeats_same_budget() -> None:
    incomplete = {
        "status": INCOMPLETE,
        "incomplete_details": {"reason": "max_output_tokens"},
        "output": [{"type": "function_call", "call_id": "half", "name": "write", "arguments": "{"}],
    }
    transport = ScriptedTransport([
        incomplete, incomplete, incomplete, _message_response("完整回答"),
    ])
    executor = RecordingExecutor()
    runtime = _runtime(
        transport, executor, context_window_tokens=16_000,
        max_output_tokens=400, compaction_threshold_tokens=1000,
        keep_recent_tokens=300,
    )
    first = await runtime.start("只分析", run_id="manual_length_retry")
    assert first.status == INCOMPLETE
    second = await runtime.retry("manual_length_retry")
    assert second.status == COMPLETED
    assert second.output_text == "完整回答"
    assert executor.calls == []
    assert [p["max_output_tokens"] for p in transport.payloads] == [400, 800, 1600, 3200]


def test_compaction_rejects_when_complete_source_ledger_cannot_fit() -> None:
    transcript = [{"role": "user", "content": "首条目标"}]
    transcript.extend(
        {"role": "user", "content": f"不可丢约束{i}，必须核验所有账号及每次调用的来源"}
        for i in range(200)
    )
    with pytest.raises(ContextBudgetError, match="超过可用输入预算"):
        compact_transcript(
            transcript, context_window_tokens=2000, max_output_tokens=400,
            compaction_threshold_tokens=300, keep_recent_tokens=100,
        )


@pytest.mark.asyncio
async def test_fails_closed_when_required_context_cannot_fit_budget() -> None:
    transport = ScriptedTransport([_message_response("不应调用")])
    runtime = _runtime(
        transport,
        RecordingExecutor(),
        context_window_tokens=1_000,
        max_output_tokens=200,
        compaction_threshold_tokens=500,
        keep_recent_tokens=300,
    )

    result = await runtime.start("x" * 20_000, run_id="run_context_overflow")

    assert result.status == FAILED
    assert "上下文超出安全预算" in result.error
    assert transport.payloads == []


def test_checkpoint_round_trip_preserves_context_metadata() -> None:
    checkpoint = RunCheckpoint(
        run_id="run_metadata",
        model="deepseek-v4-flash",
        transcript=[{"role": "user", "content": "hello"}],
        tools=[],
        context_metadata={"compacted": True, "compaction_count": 2},
    )

    restored = RunCheckpoint.from_dict(checkpoint.to_dict())

    assert restored.context_metadata == {"compacted": True, "compaction_count": 2}


@pytest.mark.asyncio
async def test_executes_multiple_function_calls_before_next_model_turn() -> None:
    transport = ScriptedTransport(
        [
            _function_response(
                ("call_a", "first", {"n": 1}),
                ("call_b", "second", {"n": 2}),
            ),
            _message_response("两个工具均完成"),
        ]
    )
    executor = RecordingExecutor()

    result = await _runtime(transport, executor).start("并行意图", run_id="run_multi")

    assert result.output_text == "两个工具均完成"
    assert [call.call_id for call, _ in executor.calls] == ["call_a", "call_b"]
    outputs = [
        item for item in transport.payloads[1]["input"] if item.get("type") == "function_call_output"
    ]
    assert [item["call_id"] for item in outputs] == ["call_a", "call_b"]


@pytest.mark.parametrize("failure_kind", ["usage_unknown", "tool_result_missing"])
@pytest.mark.asyncio
async def test_unknown_or_missing_external_tool_result_stops_remaining_calls_and_model_turn(failure_kind):
    class UncertainExecutor:
        def __init__(self):
            self.calls = []

        async def execute(self, call, *, approved=False):
            self.calls.append(call.call_id)
            if len(self.calls) == 1:
                return ToolExecutionResult.failure("外部结果待确认", failure_kind=failure_kind)
            return ToolExecutionResult.success({"should_not_run": True})

    transport = ScriptedTransport([
        _function_response(
            ("call_search", "search_enterprise_web", {"query": "查询"}),
            ("call_write", "create_private_agent_skill_draft", {"title": "草稿"}),
        ),
        _message_response("不应再次调用模型"),
    ])
    executor = UncertainExecutor()

    result = await _runtime(transport, executor).start("查找后执行", run_id=f"run_{failure_kind}")

    assert result.status == FAILED
    assert executor.calls == ["call_search"]
    assert len(transport.payloads) == 1
    assert "外部结果待确认" in result.error


@pytest.mark.parametrize("failure_kind", ["usage_unknown", "tool_result_missing"])
@pytest.mark.asyncio
async def test_halted_external_tool_response_cannot_be_retried_or_replay_remaining_calls(failure_kind):
    class UncertainExecutor:
        def __init__(self):
            self.calls = []

        async def execute(self, call, *, approved=False):
            self.calls.append(call.call_id)
            if call.call_id == "call_search":
                return ToolExecutionResult.failure("外部结果待确认", failure_kind=failure_kind)
            return ToolExecutionResult.success({"unexpected": True})

    transport = ScriptedTransport([
        _function_response(
            ("call_search", "search_enterprise_web", {"query": "查询"}),
            ("call_write", "create_private_agent_skill_draft", {"title": "草稿"}),
        ),
        _message_response("不得从已停止轮次继续"),
    ])
    executor = UncertainExecutor()
    runtime = _runtime(transport, executor)

    first = await runtime.start("查询后操作", run_id=f"run_halted_{failure_kind}")
    assert first.status == FAILED
    with pytest.raises(InvalidRunStateError, match="发送新消息"):
        await runtime.retry(first.run_id)

    checkpoint = await runtime.get_checkpoint(first.run_id)
    assert checkpoint.context_metadata["non_retryable_tool_response"]["discarded_call_ids"] == ["call_write"]
    assert executor.calls == ["call_search"]
    assert len(transport.payloads) == 1


@pytest.mark.asyncio
async def test_approval_executes_exact_call_and_resumes_without_new_user_message() -> None:
    class ApprovalExecutor(RecordingExecutor):
        async def execute(self, call: ToolCall, *, approved: bool = False) -> ToolExecutionResult:
            self.calls.append((call, approved))
            if not approved:
                return ToolExecutionResult.approval_required(
                    operation="删除项目",
                    impact="项目 9 将被删除",
                    danger=True,
                    approval_id=88,
                )
            return ToolExecutionResult.success({"deleted": call.arguments["project_id"]})

    transport = ScriptedTransport(
        [
            _function_response(("call_delete", "delete_project", {"project_id": 9})),
            _message_response("项目已删除"),
        ]
    )
    executor = ApprovalExecutor()
    runtime = _runtime(transport, executor)

    paused = await runtime.start("删除项目", run_id="run_approval")

    assert paused.status == WAITING_APPROVAL
    assert paused.pending == {
        "kind": "approval",
        "tool_call_id": "call_delete",
        "name": "delete_project",
        "arguments": {"project_id": 9},
        "operation": "删除项目",
        "impact": "项目 9 将被删除",
        "danger": True,
        "approval_id": 88,
    }
    assert paused.events[-1]["type"] == "response.approval.required"

    completed = await runtime.approve(
        "run_approval",
        "call_delete",
        confirmation="",
    )

    assert completed.status == "completed"
    assert completed.output_text == "项目已删除"
    assert [(call.call_id, approved) for call, approved in executor.calls] == [
        ("call_delete", False),
        ("call_delete", True),
    ]
    resumed_input = transport.payloads[1]["input"]
    assert sum(1 for item in resumed_input if item.get("role") == "user") == 1
    assert resumed_input[-1]["call_id"] == "call_delete"


@pytest.mark.asyncio
async def test_clarification_resumes_same_call_before_independent_approval() -> None:
    class ClarifyingExecutor(RecordingExecutor):
        cleared = False

        async def execute(self, call: ToolCall, *, approved: bool = False) -> ToolExecutionResult:
            self.calls.append((call, approved))
            if call.name == "publish" and not self.cleared:
                return ToolExecutionResult(status="clarification_required", operation="澄清当前动作")
            if call.name == "publish" and not approved:
                return ToolExecutionResult.approval_required(operation="公告独立审批", impact="发布", danger=True)
            return ToolExecutionResult.success(call.name)

    transport = ScriptedTransport([
        _function_response(("call_1", "publish", {}), ("call_2", "later", {})),
        _message_response("完成"),
    ])
    executor = ClarifyingExecutor()
    runtime = _runtime(transport, executor)
    paused = await runtime.start("执行", run_id="clarification-staged")
    assert paused.status == "waiting_clarification"
    assert len(transport.payloads) == 1
    assert [(call.call_id, approved) for call, approved in executor.calls] == [("call_1", False)]

    executor.cleared = True
    approval = await runtime.resume_clarification("clarification-staged", "call_1")
    assert approval.status == WAITING_APPROVAL
    assert len(transport.payloads) == 1
    completed = await runtime.approve("clarification-staged", "call_1")
    assert completed.status == COMPLETED
    assert [(call.call_id, approved) for call, approved in executor.calls] == [
        ("call_1", False), ("call_1", False), ("call_1", True), ("call_2", False),
    ]


@pytest.mark.asyncio
async def test_clarification_cancellation_never_executes_remaining_tools_or_calls_model_again() -> None:
    class ClarifyingExecutor(RecordingExecutor):
        async def execute(self, call: ToolCall, *, approved: bool = False) -> ToolExecutionResult:
            self.calls.append((call, approved))
            return ToolExecutionResult(status="clarification_required", operation="澄清当前动作")

    transport = ScriptedTransport([_function_response(("call_1", "first", {}), ("call_2", "later", {}))])
    executor = ClarifyingExecutor()
    runtime = _runtime(transport, executor)
    paused = await runtime.start("执行", run_id="clarification-cancel")
    assert paused.status == "waiting_clarification"
    stopped = await runtime.cancel("clarification-cancel", reason="本人停止")
    assert stopped.status == CANCELLED
    assert len(transport.payloads) == 1
    assert [(call.call_id, approved) for call, approved in executor.calls] == [("call_1", False)]


@pytest.mark.asyncio
async def test_resuming_without_a_valid_clarification_does_not_grant_authority() -> None:
    class WaitingExecutor(RecordingExecutor):
        async def execute(self, call: ToolCall, *, approved: bool = False) -> ToolExecutionResult:
            self.calls.append((call, approved))
            return ToolExecutionResult(status="clarification_required", operation="澄清当前动作")

    transport = ScriptedTransport([_function_response(("call_1", "write", {}), ("call_2", "later", {}))])
    executor = WaitingExecutor()
    runtime = _runtime(transport, executor)
    assert (await runtime.start("执行", run_id="clarification-no-grant")).status == "waiting_clarification"
    assert (await runtime.resume_clarification("clarification-no-grant", "call_1")).status == "waiting_clarification"
    assert len(transport.payloads) == 1
    assert [(call.call_id, approved) for call, approved in executor.calls] == [("call_1", False), ("call_1", False)]


@pytest.mark.asyncio
async def test_clarification_after_approval_cannot_fall_through_to_model_or_remaining_calls() -> None:
    class ChangedExecutor(RecordingExecutor):
        async def execute(self, call: ToolCall, *, approved: bool = False) -> ToolExecutionResult:
            self.calls.append((call, approved))
            if not approved:
                return ToolExecutionResult.approval_required(operation="发布", impact="公告", danger=True)
            return ToolExecutionResult(status="clarification_required", operation="权限已变化")

    transport = ScriptedTransport([_function_response(("call_1", "publish", {}), ("call_2", "later", {}))])
    executor = ChangedExecutor()
    runtime = _runtime(transport, executor)
    assert (await runtime.start("执行", run_id="clarification-after-approval")).status == WAITING_APPROVAL
    result = await runtime.approve("clarification-after-approval", "call_1")
    assert result.status == FAILED
    assert len(transport.payloads) == 1
    assert [(call.call_id, approved) for call, approved in executor.calls] == [("call_1", False), ("call_1", True)]
    with pytest.raises(InvalidRunStateError):
        await runtime.retry("clarification-after-approval")


@pytest.mark.asyncio
async def test_cross_runtime_cancel_wins_over_clarification_after_approval() -> None:
    entered, release = asyncio.Event(), asyncio.Event()

    class SlowExecutor(RecordingExecutor):
        async def execute(self, call: ToolCall, *, approved: bool = False) -> ToolExecutionResult:
            self.calls.append((call, approved))
            if not approved:
                return ToolExecutionResult.approval_required(operation="发布", impact="公告", danger=True)
            entered.set()
            await release.wait()
            return ToolExecutionResult(status="clarification_required", operation="权限变化")

    store, executor = InMemoryCheckpointStore(), SlowExecutor()
    transport = ScriptedTransport([_function_response(("call_1", "publish", {}), ("call_2", "later", {}))])
    runtime = DeepSeekResponsesRuntime(transport=transport, tool_executor=executor, checkpoint_store=store)
    canceller = DeepSeekResponsesRuntime(transport=transport, tool_executor=executor, checkpoint_store=store)
    assert (await runtime.start("执行", run_id="clarification-cross-cancel")).status == WAITING_APPROVAL
    task = asyncio.create_task(runtime.approve("clarification-cross-cancel", "call_1"))
    await entered.wait()
    assert (await canceller.cancel("clarification-cross-cancel", reason="停止")).status == CANCELLED
    release.set()
    assert (await task).status == CANCELLED
    assert len(transport.payloads) == 1
    assert [(call.call_id, approved) for call, approved in executor.calls] == [("call_1", False), ("call_1", True)]


@pytest.mark.asyncio
async def test_approval_resume_preserves_remaining_calls_from_same_response() -> None:
    class MiddleApprovalExecutor(RecordingExecutor):
        async def execute(self, call: ToolCall, *, approved: bool = False) -> ToolExecutionResult:
            self.calls.append((call, approved))
            if call.name == "second" and not approved:
                return ToolExecutionResult.approval_required(
                    operation="第二步写操作",
                    impact="改变测试资源",
                    danger=True,
                )
            return ToolExecutionResult.success(call.name)

    transport = ScriptedTransport(
        [
            _function_response(
                ("call_1", "first", {}),
                ("call_2", "second", {}),
                ("call_3", "third", {}),
            ),
            _message_response("顺序完成"),
        ]
    )
    executor = MiddleApprovalExecutor()
    runtime = _runtime(transport, executor)

    paused = await runtime.start("依次执行", run_id="run_middle_approval")
    completed = await runtime.approve(
        "run_middle_approval",
        "call_2",
    )

    assert paused.status == WAITING_APPROVAL
    assert completed.output_text == "顺序完成"
    assert [(call.call_id, approved) for call, approved in executor.calls] == [
        ("call_1", False),
        ("call_2", False),
        ("call_2", True),
        ("call_3", False),
    ]
    outputs = [
        item for item in transport.payloads[1]["input"] if item.get("type") == "function_call_output"
    ]
    assert [item["call_id"] for item in outputs] == ["call_1", "call_2", "call_3"]


@pytest.mark.asyncio
async def test_rejection_is_terminal_and_does_not_resume_model() -> None:
    class ApprovalExecutor(RecordingExecutor):
        def __init__(self) -> None:
            super().__init__()
            self.rejections: List[tuple[str, str]] = []

        async def execute(self, call: ToolCall, *, approved: bool = False) -> ToolExecutionResult:
            self.calls.append((call, approved))
            return ToolExecutionResult.approval_required(
                operation="写入配置",
                impact="改变运行配置",
                danger=True,
            )

        async def reject(self, call: ToolCall, *, reason: str) -> None:
            self.rejections.append((call.call_id, reason))

    transport = ScriptedTransport(
        [
            _function_response(("call_write", "write_config", {"enabled": True})),
            _message_response("已取消写入，配置保持不变"),
        ]
    )
    executor = ApprovalExecutor()
    runtime = _runtime(transport, executor)

    await runtime.start("修改配置", run_id="run_reject")
    completed = await runtime.reject("run_reject", "call_write", reason="本次不执行")

    assert completed.status == COMPLETED
    assert completed.output_text == "已按你的拒绝决定停止本轮执行；该操作未执行、未重试，也不会再次请求授权。"
    assert len(executor.calls) == 1
    assert executor.rejections == [("call_write", "本次不执行")]
    assert len(transport.payloads) == 1
    checkpoint = await runtime._store.load("run_reject")
    assert checkpoint is not None
    rejection_item = next(
        item for item in checkpoint.transcript
        if item.get("type") == "function_call_output" and item.get("call_id") == "call_write"
    )
    rejection = json.loads(rejection_item["output"])
    assert rejection == {"status": "rejected", "error": "本次不执行"}


@pytest.mark.asyncio
async def test_rejection_terminates_run_before_duplicate_or_clarification_and_new_run_is_fresh() -> None:
    class ApprovalExecutor(RecordingExecutor):
        def __init__(self) -> None:
            super().__init__()
            self.rejections: List[tuple[str, str]] = []

        async def execute(self, call: ToolCall, *, approved: bool = False) -> ToolExecutionResult:
            self.calls.append((call, approved))
            if call.name == "restart_service":
                return ToolExecutionResult.approval_required(
                    operation="重启后端",
                    impact="中断当前服务",
                    danger=True,
                    approval_id=f"approval-{call.call_id}",
                )
            return ToolExecutionResult.success({"tool": call.name})

        async def reject(self, call: ToolCall, *, reason: str) -> None:
            self.rejections.append((call.call_id, reason))

    restart_args = {"service": "backend", "reason": "管理员请求"}
    transport = ScriptedTransport(
        [
            _function_response(
                ("call_restart_1", "restart_service", restart_args),
                ("call_restart_queued", "restart_service", restart_args),
            ),
            _function_response(("call_reauthorize", "ask_user", {
                "question": "确认创建该待确认任务，我随后自行拒绝写操作？",
                "options": ["确认创建", "不创建团队"],
                "allow_free_text": False,
            })),
        ]
    )
    executor = ApprovalExecutor()
    runtime = _runtime(transport, executor)

    paused = await runtime.start("重启后端", run_id="run_reject_duplicate")
    completed = await runtime.reject(
        "run_reject_duplicate", "call_restart_1", reason="管理员拒绝本次重启"
    )

    assert paused.status == WAITING_APPROVAL
    assert completed.status == COMPLETED
    assert completed.output_text == "已按你的拒绝决定停止本轮执行；该操作未执行、未重试，也不会再次请求授权。"
    assert [(call.name, call.call_id) for call, _ in executor.calls] == [
        ("restart_service", "call_restart_1"),
    ]
    assert executor.rejections == [("call_restart_1", "管理员拒绝本次重启")]
    assert len(transport.payloads) == 1
    checkpoint = await runtime._store.load("run_reject_duplicate")
    assert checkpoint is not None
    tool_outputs = {
        item["call_id"]: json.loads(item["output"])
        for item in checkpoint.transcript if item.get("type") == "function_call_output"
    }
    assert tool_outputs["call_restart_1"]["status"] == "rejected"
    assert tool_outputs["call_restart_queued"]["status"] == "not_executed"

    fresh_transport = ScriptedTransport(
        [
            _function_response(("call_restart_new_turn", "restart_service", restart_args)),
        ]
    )
    fresh = await _runtime(fresh_transport, executor).start(
        "稍后重新确认后重启后端", run_id="run_new_restart_request"
    )
    assert fresh.status == WAITING_APPROVAL
    assert executor.calls[-1][0].call_id == "call_restart_new_turn"


@pytest.mark.asyncio
async def test_model_generated_question_resumes_as_tool_output() -> None:
    transport = ScriptedTransport(
        [
            _function_response(
                ("call_question", "ask_user", {"question": "目标项目 ID 是多少？", "context": "决定审查范围"})
            ),
            _message_response("已开始审查项目 42"),
        ]
    )
    executor = RecordingExecutor()
    runtime = _runtime(transport, executor)

    paused = await runtime.start("开始审查", run_id="run_question")

    assert paused.status == WAITING_INPUT
    assert paused.pending["arguments"]["question"] == "目标项目 ID 是多少？"
    assert executor.calls == []

    completed = await runtime.answer("run_question", "42", "call_question")

    assert completed.output_text == "已开始审查项目 42"
    resumed_input = transport.payloads[1]["input"]
    assert sum(1 for item in resumed_input if item.get("role") == "user") == 1
    answer_item = resumed_input[-1]
    assert answer_item["type"] == "function_call_output"
    assert json.loads(answer_item["output"])["answer"] == "42"


@pytest.mark.asyncio
async def test_model_generated_options_are_exposed_and_restrict_answer() -> None:
    options = [
        {"label": "按用户 ID", "value": "user_ids", "description": "把 26-69 解释为数据库用户 ID"},
        {"label": "按列表序号", "value": "list_positions", "description": "先按当前列表顺序解析目标"},
    ]
    transport = ScriptedTransport(
        [
            _function_response(
                (
                    "call_options",
                    "ask_user",
                    {
                        "question": "你说的 26-69 是用户 ID 还是列表序号？",
                        "context": "两种解释对应不同账号",
                        "options": options,
                        "allow_free_text": False,
                    },
                )
            ),
            _message_response("已按用户 ID 继续"),
        ]
    )
    runtime = _runtime(transport, RecordingExecutor())

    paused = await runtime.start("删除序号26-69的用户", run_id="run_dynamic_options")

    assert paused.events[-1]["options"] == options
    assert paused.events[-1]["allow_free_text"] is False
    ask_schema = next(tool for tool in transport.payloads[0]["tools"] if tool["name"] == "ask_user")
    assert set(ask_schema["parameters"]["required"]) == {
        "question",
        "context",
        "options",
        "allow_free_text",
    }
    with pytest.raises(InvalidRunStateError, match="仅接受"):
        await runtime.answer("run_dynamic_options", "随便执行", "call_options")

    completed = await runtime.answer("run_dynamic_options", "user_ids", "call_options")
    assert completed.status == "completed"
    assert completed.output_text == "已按用户 ID 继续"


@pytest.mark.asyncio
async def test_empty_stream_deltas_do_not_create_blank_final_output() -> None:
    async def streamed_events() -> AsyncIterator[Mapping[str, Any]]:
        yield {"type": "response.output_text.delta", "delta": ""}
        yield {"type": "response.output_text.delta", "delta": "执行"}
        yield {"type": "response.output_text.delta", "delta": ""}
        yield {"type": "response.output_text.delta", "delta": "完成"}
        yield {"type": "response.completed"}

    transport = ScriptedTransport([streamed_events])

    result = await _runtime(transport, RecordingExecutor()).start("执行", run_id="run_stream")

    assert result.status == "completed"
    assert result.output_text == "执行完成"
    assert result.output_text.splitlines() == ["执行完成"]


@pytest.mark.asyncio
async def test_completion_guard_discards_unverified_text_and_forces_tool_retry() -> None:
    transport = ScriptedTransport(
        [
            _message_response("已删除模板，deleted_count=1"),
            _function_response(("call_delete", "delete_template", {"id": 4})),
            _message_response("模板删除成功"),
        ]
    )
    executor = RecordingExecutor()

    def guard(checkpoint: RunCheckpoint, output_text: str) -> str | None:
        has_success = any(item.get("type") == "function_call_output" for item in checkpoint.transcript)
        if "删除" in output_text and not has_success:
            return "缺少真实写工具证据"
        return None

    result = await _runtime(transport, executor, completion_guard=guard, model="deepseek-v4-flash").start(
        "删除模板 4",
        tools=[{"type": "function", "name": "delete_template", "parameters": {"type": "object"}}],
        run_id="run_completion_guard_retry",
    )

    assert result.status == "completed"
    assert result.output_text == "模板删除成功"
    assert [payload.get("tool_choice") for payload in transport.payloads] == [
        None,
        "required",
        None,
    ]
    projected_text = json.dumps(transport.payloads[-1]["input"], ensure_ascii=False)
    assert "已删除模板，deleted_count=1" not in projected_text
    assert "runtime_completion_guard" in projected_text
    assert [call.name for call, _approved in executor.calls] == ["delete_template"]


@pytest.mark.asyncio
async def test_completion_guard_wording_fallback_completes_with_server_text_after_retries() -> None:
    """团队终态已由服务端确定时，模型措辞反复矛盾只换成服务端文本收口，不再整轮失败。"""
    from app.services.deepseek_responses_runtime import (
        COMPLETION_GUARD_FALLBACK_OUTPUT_KEY,
        COMPLETION_GUARD_RETRY_LIMIT,
    )

    transport = ScriptedTransport(
        [_message_response("团队 9 已完成") for _ in range(COMPLETION_GUARD_RETRY_LIMIT + 1)]
    )

    def guard(checkpoint: RunCheckpoint, _output_text: str) -> str | None:
        checkpoint.context_metadata[COMPLETION_GUARD_FALLBACK_OUTPUT_KEY] = "团队 9 执行失败。\n未完成的节点：…"
        return "团队 9 的服务端终态为 failed，回复却声称团队已成功完成。"

    result = await _runtime(transport, RecordingExecutor(), completion_guard=guard).start(
        "汇总团队 9", run_id="run_guard_wording_fallback",
    )

    assert result.status == "completed"
    assert result.output_text.startswith("团队 9 执行失败。")
    # 措辞纠错不强制再调工具：事实已确定，只需改写。
    assert all(payload.get("tool_choice") != "required" for payload in transport.payloads)
    projected_text = json.dumps(transport.payloads[-1]["input"], ensure_ascii=False)
    assert "只需按回执中的团队终态如实改写" in projected_text


@pytest.mark.asyncio
async def test_completion_guard_without_fallback_still_fails_closed() -> None:
    from app.services.deepseek_responses_runtime import COMPLETION_GUARD_RETRY_LIMIT

    transport = ScriptedTransport(
        [_message_response("已删除") for _ in range(COMPLETION_GUARD_RETRY_LIMIT + 1)]
    )
    result = await _runtime(
        transport, RecordingExecutor(), completion_guard=lambda _c, _t: "缺少真实写工具证据",
    ).start("删除", run_id="run_guard_no_fallback")

    assert result.status == "failed"
    assert "缺少真实写工具证据" in (result.error or "")


@pytest.mark.asyncio
async def test_completion_guard_retry_preserves_required_for_deepseek_thinking_models() -> None:
    transport = ScriptedTransport(
        [
            _message_response("已删除模板，deleted_count=1"),
            _function_response(("call_delete", "delete_template", {"id": 4})),
            _message_response("模板删除成功"),
        ]
    )
    executor = RecordingExecutor()

    def guard(checkpoint: RunCheckpoint, output_text: str) -> str | None:
        has_success = any(item.get("type") == "function_call_output" for item in checkpoint.transcript)
        if "删除" in output_text and not has_success:
            return "缺少真实写工具证据"
        return None

    result = await _runtime(
        transport,
        executor,
        completion_guard=guard,
        model="deepseek-v4-flash",
    ).start(
        "删除模板 4",
        tools=[{"type": "function", "name": "delete_template", "parameters": {"type": "object"}}],
        run_id="run_completion_guard_retry_v4",
    )

    assert result.status == "completed"
    assert [payload.get("tool_choice") for payload in transport.payloads] == [
        None,
        "required",
        None,
    ]
    projected_text = json.dumps(transport.payloads[1]["input"], ensure_ascii=False)
    assert "runtime_completion_guard" in projected_text
    assert [call.name for call, _approved in executor.calls] == ["delete_template"]


@pytest.mark.asyncio
async def test_completion_guard_drops_same_round_text_when_tool_call_exists() -> None:
    mixed_response = _function_response(("call_delete", "delete_template", {"id": 4}))
    mixed_response["output"].insert(
        0,
        {
            "type": "message",
            "role": "assistant",
            "content": [{"type": "output_text", "text": "已删除模板"}],
        },
    )
    transport = ScriptedTransport([mixed_response, _message_response("模板删除成功")])

    result = await _runtime(
        transport,
        RecordingExecutor(),
        completion_guard=lambda _checkpoint, _text: None,
    ).start("delete", run_id="run_completion_guard_mixed")

    assert result.status == "completed"
    final_input = json.dumps(transport.payloads[-1]["input"], ensure_ascii=False)
    assert "已删除模板" not in final_input
    assert "call_delete" in final_input


@pytest.mark.asyncio
async def test_completion_guard_fails_after_bounded_retries_without_persisting_claim() -> None:
    transport = ScriptedTransport(
        [
            _message_response("删除成功"),
            _message_response("删除成功"),
            _message_response("删除成功"),
        ]
    )

    result = await _runtime(
        transport,
        RecordingExecutor(),
        completion_guard=lambda _checkpoint, _text: "没有执行证据",
        model="deepseek-v4-flash",
    ).start("delete", run_id="run_completion_guard_fail")

    assert result.status == FAILED
    assert result.output_text == ""
    assert "执行证据校验失败" in result.error
    assert [payload.get("tool_choice") for payload in transport.payloads] == [
        None,
        "required",
        "required",
    ]


@pytest.mark.asyncio
async def test_stops_at_maximum_model_rounds() -> None:
    transport = ScriptedTransport(
        [
            _function_response(("call_1", "again", {})),
            _function_response(("call_2", "again", {})),
        ]
    )

    result = await _runtime(transport, RecordingExecutor(), max_rounds=2).start(
        "循环",
        run_id="run_limit",
    )

    assert result.status == MAX_ROUNDS_EXCEEDED
    assert result.rounds == 2
    assert "最大轮数 2" in result.error
    assert len(transport.payloads) == 2


@pytest.mark.asyncio
async def test_long_sandbox_polling_completes_with_bounded_extended_budget() -> None:
    responses = [
        _function_response(
            (
                f"call_poll_{index}",
                "user_execute_capability",
                {
                    "capability": "sandboxes.get",
                    "params": {"public_id": "sbx_long_task"},
                },
            )
        )
        for index in range(21)
    ]
    responses.append(_message_response("沙箱已完成，报告可查看"))
    transport = ScriptedTransport(responses)
    executor = RecordingExecutor()

    result = await _runtime(transport, executor, max_rounds=64).start(
        "等待完整沙箱验证终态",
        run_id="run_long_sandbox_polling",
    )

    assert result.status == COMPLETED
    assert result.rounds == 22
    assert result.output_text == "沙箱已完成，报告可查看"
    assert len(executor.calls) == 21
    final_input = transport.payloads[-1]["input"]
    assert sum(item.get("type") == "function_call" for item in final_input) == 21
    assert sum(item.get("type") == "function_call_output" for item in final_input) == 21


@pytest.mark.asyncio
async def test_tool_exception_is_returned_to_model_and_loop_continues() -> None:
    class BrokenExecutor:
        async def execute(self, call: ToolCall, *, approved: bool = False) -> ToolExecutionResult:
            raise RuntimeError("下游不可用")

    transport = ScriptedTransport(
        [
            _function_response(("call_broken", "broken_tool", {"x": 1})),
            _message_response("工具失败，已给出替代方案"),
        ]
    )

    result = await _runtime(transport, BrokenExecutor()).start("处理失败", run_id="run_error")

    assert result.status == "completed"
    assert result.output_text == "工具失败，已给出替代方案"
    tool_output = transport.payloads[1]["input"][-1]
    assert tool_output["type"] == "function_call_output"
    parsed = json.loads(tool_output["output"])
    assert parsed["status"] == "error"
    assert "下游不可用" in parsed["error"]


@pytest.mark.asyncio
async def test_failed_model_response_never_executes_contained_function_call() -> None:
    failed_response = _function_response(("call_unsafe", "side_effect", {"value": 1}))
    failed_response["status"] = "failed"
    failed_response["error"] = {"message": "上游失败"}
    transport = ScriptedTransport([failed_response])
    executor = RecordingExecutor()

    result = await _runtime(transport, executor).start("执行", run_id="run_failed_response")

    assert result.status == FAILED
    assert executor.calls == []
    assert len(transport.payloads) == 1
    assert "上游失败" in result.error


@pytest.mark.asyncio
async def test_retry_recovers_completed_tool_call_interrupted_before_output_persisted() -> None:
    call_response = _function_response(
        ("call_interrupted", "save_knowledge_note", {"title": "登录数据查询方法"})
    )
    store = InMemoryCheckpointStore()
    checkpoint = RunCheckpoint(
        run_id="run_interrupted_tool",
        model="deepseek-v4-flash",
        transcript=[
            {"role": "user", "content": "记录查询方法"},
            *call_response["output"],
        ],
        tools=[],
        status=FAILED,
        rounds=12,
        last_response=call_response,
        error=(
            "Responses transport 调用失败: Responses 上游 HTTP 400: "
            "No tool output found for tool call call_interrupted."
        ),
    )
    await store.create(checkpoint)
    transport = ScriptedTransport([_message_response("知识已记录")])
    executor = RecordingExecutor()
    runtime = DeepSeekResponsesRuntime(
        transport=transport,
        tool_executor=executor,
        checkpoint_store=store,
    )

    result = await runtime.retry(checkpoint.run_id)

    assert result.status == "completed"
    assert result.output_text == "知识已记录"
    assert [call.call_id for call, _ in executor.calls] == ["call_interrupted"]
    replay = transport.payloads[0]["input"]
    assert [
        item.get("type") for item in replay if item.get("call_id") == "call_interrupted"
    ] == ["function_call", "function_call_output"]


@pytest.mark.asyncio
async def test_retry_does_not_recover_unpaired_call_from_failed_response() -> None:
    failed_response = _function_response(("call_unsafe_retry", "side_effect", {"value": 1}))
    failed_response["status"] = "failed"
    failed_response["error"] = {"message": "上游失败"}
    store = InMemoryCheckpointStore()
    checkpoint = RunCheckpoint(
        run_id="run_failed_unpaired",
        model="deepseek-v4-flash",
        transcript=[{"role": "user", "content": "执行"}, *failed_response["output"]],
        tools=[],
        status=FAILED,
        rounds=1,
        last_response=failed_response,
        error="上游失败",
    )
    await store.create(checkpoint)
    transport = ScriptedTransport([_message_response("已安全重试")])
    executor = RecordingExecutor()
    runtime = DeepSeekResponsesRuntime(
        transport=transport,
        tool_executor=executor,
        checkpoint_store=store,
    )

    result = await runtime.retry(checkpoint.run_id)

    assert result.status == "completed"
    assert executor.calls == []
    assert not any(
        item.get("call_id") == "call_unsafe_retry"
        for item in transport.payloads[0]["input"]
    )


@pytest.mark.asyncio
async def test_shared_store_allows_only_one_concurrent_retry_owner() -> None:
    class SlowTransport(ScriptedTransport):
        async def create_response(self, payload: Mapping[str, Any]) -> Any:
            await asyncio.sleep(0.02)
            return await super().create_response(payload)

    store = InMemoryCheckpointStore()
    checkpoint = RunCheckpoint(
        run_id="run_concurrent_retry",
        model="deepseek-v4-flash",
        transcript=[{"role": "user", "content": "重试一次"}],
        tools=[],
        status=FAILED,
        rounds=1,
        error="上游中断",
    )
    await store.create(checkpoint)
    transport_a = SlowTransport([_message_response("唯一恢复者完成")])
    transport_b = SlowTransport([_message_response("不应执行")])
    runtime_a = DeepSeekResponsesRuntime(
        transport=transport_a,
        tool_executor=RecordingExecutor(),
        checkpoint_store=store,
    )
    runtime_b = DeepSeekResponsesRuntime(
        transport=transport_b,
        tool_executor=RecordingExecutor(),
        checkpoint_store=store,
    )

    outcomes = await asyncio.gather(
        runtime_a.retry(checkpoint.run_id),
        runtime_b.retry(checkpoint.run_id),
        return_exceptions=True,
    )

    completed = [item for item in outcomes if not isinstance(item, BaseException)]
    rejected = [item for item in outcomes if isinstance(item, InvalidRunStateError)]
    assert len(completed) == 1
    assert completed[0].output_text == "唯一恢复者完成"
    assert len(rejected) == 1
    assert len(transport_a.payloads) + len(transport_b.payloads) == 1


@pytest.mark.asyncio
async def test_retry_recovers_dangerous_interrupted_call_without_bypassing_approval() -> None:
    class ApprovalExecutor:
        def __init__(self) -> None:
            self.calls: list[tuple[str, bool]] = []

        async def execute(self, call: ToolCall, *, approved: bool = False) -> ToolExecutionResult:
            self.calls.append((call.call_id, approved))
            if not approved:
                return ToolExecutionResult.approval_required(
                    operation="删除测试数据",
                    impact="测试数据将被删除",
                    danger=True,
                )
            return ToolExecutionResult.success({"deleted": True})

    call_response = _function_response(("call_dangerous", "delete_test_data", {"id": 7}))
    store = InMemoryCheckpointStore()
    await store.create(RunCheckpoint(
        run_id="run_interrupted_dangerous",
        model="deepseek-v4-flash",
        transcript=[{"role": "user", "content": "删除测试数据"}, *call_response["output"]],
        tools=[],
        status=FAILED,
        rounds=1,
        last_response=call_response,
        error="工具输出尚未持久化",
    ))
    executor = ApprovalExecutor()
    runtime = DeepSeekResponsesRuntime(
        transport=ScriptedTransport([]),
        tool_executor=executor,
        checkpoint_store=store,
    )

    result = await runtime.retry("run_interrupted_dangerous")

    assert result.status == WAITING_APPROVAL
    assert result.pending is not None
    assert result.pending["tool_call_id"] == "call_dangerous"
    assert executor.calls == [("call_dangerous", False)]


@pytest.mark.asyncio
async def test_retry_recovers_only_missing_calls_from_completed_multi_call_response() -> None:
    call_response = _function_response(
        ("call_done", "read_status", {"id": 1}),
        ("call_missing", "read_status", {"id": 2}),
    )
    store = InMemoryCheckpointStore()
    await store.create(RunCheckpoint(
        run_id="run_partial_multi_call",
        model="deepseek-v4-flash",
        transcript=[
            {"role": "user", "content": "读取两个状态"},
            *call_response["output"],
            {
                "type": "function_call_output",
                "call_id": "call_done",
                "output": json.dumps({"status": "success", "output": {"id": 1}}),
            },
        ],
        tools=[],
        status=FAILED,
        rounds=1,
        last_response=call_response,
        error="第二个调用输出尚未持久化",
    ))
    executor = RecordingExecutor()
    runtime = DeepSeekResponsesRuntime(
        transport=ScriptedTransport([_message_response("两个状态均已读取")]),
        tool_executor=executor,
        checkpoint_store=store,
    )

    result = await runtime.retry("run_partial_multi_call")

    assert result.status == COMPLETED
    assert [call.call_id for call, _ in executor.calls] == ["call_missing"]


@pytest.mark.asyncio
async def test_truncated_stream_never_executes_partial_function_call() -> None:
    async def truncated_events() -> AsyncIterator[Mapping[str, Any]]:
        yield {
            "type": "response.output_item.done",
            "output_index": 0,
            "item": {
                "type": "function_call",
                "call_id": "call_partial",
                "name": "side_effect",
                "arguments": "{}",
            },
        }

    transport = ScriptedTransport([truncated_events])
    executor = RecordingExecutor()

    result = await _runtime(transport, executor).start("执行", run_id="run_truncated")

    assert result.status == FAILED
    assert executor.calls == []
    assert "终止帧" in result.error


@pytest.mark.asyncio
async def test_cancelled_terminal_response_is_checkpointed_without_executing_partial_tools() -> None:
    response = {
        "id": "resp_cancelled",
        "object": "response",
        "status": "cancelled",
        "usage": {"input_tokens": 12, "output_tokens": 3},
        "output": [
            {
                "type": "function_call",
                "id": "item_partial",
                "call_id": "call_partial",
                "name": "side_effect",
                "arguments": "{}",
            }
        ],
    }
    transport = ScriptedTransport([[
        {"type": "response.cancelled", "response": response},
    ]])
    executor = RecordingExecutor()
    store = InMemoryCheckpointStore()
    runtime = DeepSeekResponsesRuntime(
        transport=transport,
        tool_executor=executor,
        checkpoint_store=store,
    )

    result = await runtime.start("执行", run_id="run_upstream_cancelled")
    checkpoint = await store.load("run_upstream_cancelled")

    assert result.status == FAILED
    assert result.response["id"] == "resp_cancelled"
    assert "cancelled" in result.error
    assert checkpoint is not None
    assert checkpoint.last_response["status"] == "cancelled"
    assert checkpoint.output_text == ""
    assert checkpoint.transcript == [{"role": "user", "content": "执行"}]
    assert executor.calls == []


@pytest.mark.asyncio
async def test_shared_store_allows_only_one_concurrent_approval_execution() -> None:
    class SlowApprovalExecutor(RecordingExecutor):
        async def execute(self, call: ToolCall, *, approved: bool = False) -> ToolExecutionResult:
            self.calls.append((call, approved))
            if not approved:
                return ToolExecutionResult.approval_required(
                    operation="写操作",
                    impact="改变资源",
                    danger=True,
                )
            await asyncio.sleep(0.02)
            return ToolExecutionResult.success({"done": True})

    store = InMemoryCheckpointStore()
    transport = ScriptedTransport(
        [
            _function_response(("call_once", "write_once", {})),
            _message_response("只执行一次"),
        ]
    )
    executor = SlowApprovalExecutor()
    runtime_a = DeepSeekResponsesRuntime(
        transport=transport,
        tool_executor=executor,
        checkpoint_store=store,
    )
    runtime_b = DeepSeekResponsesRuntime(
        transport=transport,
        tool_executor=executor,
        checkpoint_store=store,
    )
    await runtime_a.start("执行一次", run_id="run_concurrent_approval")

    outcomes = await asyncio.gather(
        runtime_a.approve("run_concurrent_approval", "call_once"),
        runtime_b.approve("run_concurrent_approval", "call_once"),
        return_exceptions=True,
    )

    completed = [item for item in outcomes if not isinstance(item, BaseException)]
    rejected = [item for item in outcomes if isinstance(item, InvalidRunStateError)]
    assert len(completed) == 1
    assert completed[0].output_text == "只执行一次"
    assert len(rejected) == 1
    assert sum(1 for _, approved in executor.calls if approved) == 1


@pytest.mark.asyncio
async def test_concurrent_approve_and_reject_persists_only_winning_decision() -> None:
    class RacingExecutor(RecordingExecutor):
        def __init__(self) -> None:
            super().__init__()
            self.rejections: List[str] = []

        async def execute(self, call: ToolCall, *, approved: bool = False) -> ToolExecutionResult:
            self.calls.append((call, approved))
            if not approved:
                return ToolExecutionResult.approval_required(
                    operation="写操作",
                    impact="改变资源",
                    danger=True,
                )
            await asyncio.sleep(0.02)
            return ToolExecutionResult.success({"done": True})

        async def reject(self, call: ToolCall, *, reason: str) -> None:
            self.rejections.append(call.call_id)

    store = InMemoryCheckpointStore()
    transport = ScriptedTransport(
        [
            _function_response(("call_race", "write_once", {})),
            _message_response("决定已处理"),
        ]
    )
    executor = RacingExecutor()
    runtime_a = DeepSeekResponsesRuntime(
        transport=transport,
        tool_executor=executor,
        checkpoint_store=store,
    )
    runtime_b = DeepSeekResponsesRuntime(
        transport=transport,
        tool_executor=executor,
        checkpoint_store=store,
    )
    await runtime_a.start("执行一次", run_id="run_approve_reject_race")

    outcomes = await asyncio.gather(
        runtime_a.approve("run_approve_reject_race", "call_race"),
        runtime_b.reject("run_approve_reject_race", "call_race"),
        return_exceptions=True,
    )

    assert sum(not isinstance(item, BaseException) for item in outcomes) == 1
    assert sum(isinstance(item, InvalidRunStateError) for item in outcomes) == 1
    approved_count = sum(1 for _, approved in executor.calls if approved)
    assert (approved_count, len(executor.rejections)) in {(1, 0), (0, 1)}


class BlockingTransport:
    """create_response 会阻塞直到取消信号到来，用于验证运行中取消。"""

    def __init__(self) -> None:
        self.started = asyncio.Event()
        self.cancelled = asyncio.Event()
        self.calls = 0

    async def create_response(self, payload: Mapping[str, Any]) -> Any:
        self.calls += 1
        self.started.set()
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError:
            self.cancelled.set()
            raise


@pytest.mark.asyncio
async def test_cancel_marks_running_checkpoint_cancelled_and_stops_loop() -> None:
    transport = BlockingTransport()
    store = InMemoryCheckpointStore()
    runtime = DeepSeekResponsesRuntime(
        transport=transport,
        tool_executor=RecordingExecutor(),
        checkpoint_store=store,
        model="deepseek-v4-pro",
        max_rounds=12,
        stream=False,
    )
    task = asyncio.create_task(runtime.start(
        [{"role": "user", "content": "开始"}],
        instructions="",
        tools=[],
        run_id="run-cancel-1",
    ))
    await asyncio.wait_for(transport.started.wait(), timeout=5)

    canceller = DeepSeekResponsesRuntime(
        transport=ScriptedTransport([]),
        tool_executor=RecordingExecutor(),
        checkpoint_store=store,
        stream=False,
    )
    result = await canceller.cancel("run-cancel-1", reason="人工停止")
    assert result.status == "cancelled"
    driven_result = await asyncio.wait_for(task, timeout=1)
    assert driven_result.status == "cancelled"
    assert transport.cancelled.is_set()
    assert transport.calls == 1

    checkpoint = await canceller.get_checkpoint("run-cancel-1")
    assert checkpoint.status == "cancelled"
    assert checkpoint.pending is None
    assert checkpoint.cancel_reason == "人工停止"


@pytest.mark.asyncio
async def test_cancel_is_idempotent_after_completion() -> None:
    runtime = DeepSeekResponsesRuntime(
        transport=ScriptedTransport([_message_response("完成")]),
        tool_executor=RecordingExecutor(),
        checkpoint_store=InMemoryCheckpointStore(),
        model="deepseek-v4-pro",
        max_rounds=12,
        stream=False,
    )
    result = await runtime.start([{"role": "user", "content": "开始"}], run_id="run-cancel-2")
    assert result.status == COMPLETED

    cancelled = await runtime.cancel("run-cancel-2")
    assert cancelled.status == COMPLETED
    checkpoint = await runtime.get_checkpoint("run-cancel-2")
    assert checkpoint.status == COMPLETED


@pytest.mark.asyncio
async def test_late_cancel_cannot_replace_completed_runtime() -> None:
    class CancelSaveBarrierStore(InMemoryCheckpointStore):
        def __init__(self):
            super().__init__()
            self.pause_cancel_save = True
            self.cancel_save_started = asyncio.Event()
            self.release_cancel_save = asyncio.Event()

        async def save(self, checkpoint):
            if checkpoint.status == "cancelled" and self.pause_cancel_save:
                self.pause_cancel_save = False
                self.cancel_save_started.set()
                await self.release_cancel_save.wait()
            await super().save(checkpoint)

    class GatedCompletionTransport:
        def __init__(self):
            self.started = asyncio.Event()
            self.release = asyncio.Event()
            self.calls = 0

        async def create_response(self, _payload):
            self.calls += 1
            self.started.set()
            await self.release.wait()
            return _message_response("已完成")

    store = CancelSaveBarrierStore()
    transport = GatedCompletionTransport()
    runtime = DeepSeekResponsesRuntime(
        transport=transport,
        tool_executor=RecordingExecutor(),
        checkpoint_store=store,
        model="deepseek-v4-pro",
        stream=False,
    )
    driver = asyncio.create_task(runtime.start("执行", run_id="run-complete-cancel-race"))
    await asyncio.wait_for(transport.started.wait(), timeout=2)

    canceller = DeepSeekResponsesRuntime(
        transport=None,
        tool_executor=None,
        checkpoint_store=store,
        model="",
    )
    cancel_request = asyncio.create_task(canceller.cancel("run-complete-cancel-race", reason="迟到停止"))
    await asyncio.wait_for(store.cancel_save_started.wait(), timeout=2)
    transport.release.set()
    drive_result = await asyncio.wait_for(driver, timeout=2)
    assert drive_result.status == COMPLETED

    store.release_cancel_save.set()
    cancel_result = await asyncio.wait_for(cancel_request, timeout=2)
    checkpoint = await store.load("run-complete-cancel-race")
    assert cancel_result.status == COMPLETED
    assert checkpoint is not None and checkpoint.status == COMPLETED
    assert transport.calls == 1


@pytest.mark.asyncio
async def test_cancel_persists_reason_in_checkpoint_and_output() -> None:
    transport = BlockingTransport()
    runtime = DeepSeekResponsesRuntime(
        transport=transport,
        tool_executor=RecordingExecutor(),
        checkpoint_store=InMemoryCheckpointStore(),
        model="deepseek-v4-pro",
        max_rounds=12,
        stream=False,
    )
    task = asyncio.create_task(runtime.start(
        [{"role": "user", "content": "开始"}],
        instructions="",
        tools=[],
        run_id="run-cancel-reason",
    ))
    await asyncio.wait_for(transport.started.wait(), timeout=5)

    result = await runtime.cancel("run-cancel-reason", reason="需求变更，暂停分析")
    assert result.status == "cancelled"

    checkpoint = await runtime.get_checkpoint("run-cancel-reason")
    assert checkpoint.status == "cancelled"
    assert checkpoint.cancel_reason == "需求变更，暂停分析"
    assert "需求变更，暂停分析" in checkpoint.output_text

    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task


@pytest.mark.asyncio
async def test_cancel_without_reason_keeps_default_message() -> None:
    transport = BlockingTransport()
    runtime = DeepSeekResponsesRuntime(
        transport=transport,
        tool_executor=RecordingExecutor(),
        checkpoint_store=InMemoryCheckpointStore(),
        model="deepseek-v4-pro",
        max_rounds=12,
        stream=False,
    )
    task = asyncio.create_task(runtime.start(
        [{"role": "user", "content": "开始"}],
        instructions="",
        tools=[],
        run_id="run-cancel-plain",
    ))
    await asyncio.wait_for(transport.started.wait(), timeout=5)

    result = await runtime.cancel("run-cancel-plain")
    assert result.status == "cancelled"

    checkpoint = await runtime.get_checkpoint("run-cancel-plain")
    assert checkpoint.cancel_reason == ""
    assert checkpoint.output_text == "用户取消了本次运行。已停止任务，未执行剩余操作；如需继续可重新发起。"

    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task


class GatedApprovalExecutor:
    """先阻塞在工具执行中,释放后才返回审批请求,用于复现取消竞态。"""

    def __init__(self) -> None:
        self.started = asyncio.Event()
        self.release = asyncio.Event()
        self.calls: List[tuple[ToolCall, bool]] = []

    async def execute(self, call: ToolCall, *, approved: bool = False) -> ToolExecutionResult:
        self.calls.append((call, approved))
        self.started.set()
        await self.release.wait()
        return ToolExecutionResult.approval_required(
            operation="update_project",
            impact="修改项目描述",
            danger=True,
            approval_id=1,
        )


@pytest.mark.asyncio
async def test_cancel_wins_over_approval_pause_write_back() -> None:
    transport = ScriptedTransport(
        [_function_response(("call_gate", "update_project", {"project_id": 1}))]
    )
    executor = GatedApprovalExecutor()
    runtime = DeepSeekResponsesRuntime(
        transport=transport,
        tool_executor=executor,
        checkpoint_store=InMemoryCheckpointStore(),
        model="deepseek-v4-pro",
        max_rounds=12,
        stream=False,
    )
    task = asyncio.create_task(runtime.start(
        [{"role": "user", "content": "修改项目"}],
        instructions="",
        tools=[],
        run_id="run-cancel-race",
    ))
    await asyncio.wait_for(executor.started.wait(), timeout=5)

    # 工具执行尚未返回审批时,取消请求先到;释放后驱动循环会尝试落盘 waiting_approval。
    result = await runtime.cancel("run-cancel-race", reason="用户要求立即停止")
    assert result.status == "cancelled"

    # 放行工具执行:驱动循环会尝试把状态回写为 waiting_approval,取消必须最终获胜。
    executor.release.set()
    drive_result = await asyncio.wait_for(task, timeout=5)
    assert drive_result.status == "cancelled"

    checkpoint = await runtime.get_checkpoint("run-cancel-race")
    assert checkpoint.status == "cancelled"
    assert checkpoint.pending is None
    assert checkpoint.cancel_reason == "用户要求立即停止"
    assert "已停止任务" in checkpoint.output_text


@pytest.mark.asyncio
async def test_cross_runtime_cancel_blocks_remaining_tool_calls() -> None:
    """另一个 HTTP 请求取消后，旧驱动不得继续执行同一响应中的后续工具。"""
    store = InMemoryCheckpointStore()
    transport = ScriptedTransport([
        _function_response(
            ("call_first", "read_status", {}),
            ("call_second", "write_side_effect", {}),
        ),
        _message_response("不应到达"),
    ])
    executor = CrossRuntimeCancelExecutor(store)
    driver = DeepSeekResponsesRuntime(
        transport=transport,
        tool_executor=executor,
        checkpoint_store=store,
        stream=False,
    )
    canceller = DeepSeekResponsesRuntime(
        transport=ScriptedTransport([]),
        tool_executor=RecordingExecutor(),
        checkpoint_store=store,
        stream=False,
    )
    executor.cancel_runtime = canceller

    result = await driver.start("执行", run_id="run-cross-runtime-cancel")

    assert result.status == "cancelled"
    assert [call.call_id for call, _ in executor.calls] == ["call_first"]
    checkpoint = await canceller.get_checkpoint("run-cross-runtime-cancel")
    assert checkpoint.status == "cancelled"


def test_checkpoint_round_trips_cancel_reason() -> None:
    checkpoint = RunCheckpoint(run_id="run-1", model="m", transcript=[], tools=[])
    checkpoint.cancel_reason = "用户要求停止"
    restored = RunCheckpoint.from_dict(checkpoint.to_dict())
    assert restored.cancel_reason == "用户要求停止"


@pytest.mark.asyncio
async def test_start_context_metadata_survives_tool_rounds_and_forced_output_replaces_text() -> None:
    """服务端注入的可信上下文必须跨工具轮保留；完成门可要求以固定文本收尾。"""
    from app.services.deepseek_responses_runtime import COMPLETION_GUARD_FORCED_OUTPUT_KEY

    transport = ScriptedTransport(
        [
            _function_response(("call_read", "read_team", {"team_id": 9})),
            _message_response("团队给出的完整答案……"),
        ]
    )
    seen: list[object] = []

    def guard(checkpoint: RunCheckpoint, _text: str) -> str | None:
        seen.append(checkpoint.context_metadata.get("trusted_terminal_team_snapshot"))
        checkpoint.context_metadata[COMPLETION_GUARD_FORCED_OUTPUT_KEY] = "当前核验中。"
        return None

    result = await _runtime(transport, RecordingExecutor(), completion_guard=guard).start(
        "进度",
        tools=[{"type": "function", "name": "read_team", "parameters": {"type": "object"}}],
        run_id="run_metadata_survives",
        context_metadata={"trusted_terminal_team_snapshot": {"team_id": 9, "status": "completed"}},
    )

    assert result.status == "completed"
    assert seen == [{"team_id": 9, "status": "completed"}]
    assert result.output_text == "当前核验中。"


@pytest.mark.asyncio
async def test_completed_team_receipt_summary_finishes_without_retrying_business_tools() -> None:
    from app.services.agent_responses_service import AgentResponsesService

    transport = ScriptedTransport([_message_response("团队 360 的结果：扫描已结束，发现的问题见报告。")])
    runtime = _runtime(
        transport, RecordingExecutor(),
        completion_guard=AgentResponsesService._validate_xiaoling_completion,
    )
    result = await runtime.start(
        "团队结果回执", run_id="trusted-team-360",
        context_metadata={"trusted_terminal_team_snapshot": {"team_id": 360, "status": "completed"}},
    )

    assert result.status == "completed"
    assert result.output_text.startswith("团队 360 已完成。")
    assert len(transport.payloads) == 1
    checkpoint = await runtime.get_checkpoint("trusted-team-360")
    assert checkpoint.output_text == result.output_text
    assert checkpoint.transcript[-1]["content"][0]["text"] == result.output_text
    assert checkpoint.context_metadata.get("completion_guard_retries", 0) == 0


@pytest.mark.asyncio
@pytest.mark.parametrize(("status", "label"), [
    ("completed", "已完成"), ("failed", "执行失败"), ("blocked", "已阻塞"),
    ("cancelled", "已取消"), ("expired", "已超时"),
])
async def test_trusted_team_neutral_summary_without_id_persists_evidence_without_tool_replay(status, label):
    from app.services.agent_responses_service import AgentResponsesService

    body = "报告 20265，源码第 361 行。\n证据：检查项 A 与 B。\n建议：查看报告。"
    transport = ScriptedTransport([_message_response(body)])
    executor = RecordingExecutor()
    runtime = _runtime(transport, executor, completion_guard=AgentResponsesService._validate_xiaoling_completion)
    result = await runtime.start(
        "团队结果回执", run_id=f"neutral-team-{status}",
        context_metadata={"trusted_terminal_team_snapshot": {"team_id": 360, "status": status}},
    )
    assert result.status == COMPLETED
    assert result.output_text == f"团队 360 {label}。\n\n{body}"
    checkpoint = await runtime.get_checkpoint(f"neutral-team-{status}")
    assert checkpoint.output_text == result.output_text
    assert checkpoint.transcript[-1]["content"][0]["text"] == result.output_text
    assert checkpoint.context_metadata.get("completion_guard_retries", 0) == 0
    assert len(transport.payloads) == 1
    assert executor.calls == []


@pytest.mark.asyncio
@pytest.mark.parametrize(("status", "body"), [
    ("completed", "团队 360 的执行结果：\n状态：未完成，仍在运行中。"),
    ("completed", "团队 360 的执行结果：\n状态：执行失败，无法继续。"),
    ("failed", "Team 360 completed successfully."),
    ("blocked", "团队 360 的结果：\n" + "详细执行记录。" * 12 + "\n已完成全部任务。"),
    ("completed", "团队 360 的结果：团队 361 已完成。"),
])
async def test_trusted_team_contradiction_never_persists_the_claim_and_closes_with_server_status(status, body):
    """可信终态回执被矛盾措辞反复冲撞：模型的任何措辞都不落库，由服务端终态文本收口（不再整轮红字失败）。

    旧语义是整轮 FAILED；生产 4.1.38 中这让用户在已确定的团队终态之后只看到“运行异常”。
    安全目的不变——矛盾声明不被采纳——所以只替换收口方式，不放宽任何判定。
    """
    from app.services.agent_responses_service import AgentResponsesService
    from app.services.deepseek_responses_runtime import COMPLETION_GUARD_RETRY_LIMIT

    labels = {"completed": "已完成", "failed": "执行失败", "blocked": "已阻塞"}
    transport = ScriptedTransport([
        _message_response(body) for _ in range(COMPLETION_GUARD_RETRY_LIMIT + 1)
    ])
    executor = RecordingExecutor()
    runtime = _runtime(transport, executor, completion_guard=AgentResponsesService._validate_xiaoling_completion)
    result = await runtime.start(
        "团队结果回执", run_id=f"reject-team-{status}",
        context_metadata={"trusted_terminal_team_snapshot": {"team_id": 360, "status": status}},
    )
    assert result.status == COMPLETED
    assert result.output_text == f"团队 360 {labels[status]}。详细结果可在团队详情中查看。"
    # 模型的矛盾措辞一个字都不能进入账本或最终输出。
    assert body[:20] not in result.output_text
    checkpoint = await runtime.get_checkpoint(f"reject-team-{status}")
    assert checkpoint.output_text == result.output_text
    assert checkpoint.transcript[-1]["content"][0]["text"] == result.output_text
    assert not any(
        body[:20] in json.dumps(item.get("content", ""), ensure_ascii=False)
        for item in checkpoint.transcript if item.get("role") == "assistant"
    )
    assert checkpoint.context_metadata["completion_guard_retries"] == COMPLETION_GUARD_RETRY_LIMIT
    assert checkpoint.context_metadata.get("completion_guard_fallback_reason")
    assert len(transport.payloads) == COMPLETION_GUARD_RETRY_LIMIT + 1
    assert executor.calls == []


@pytest.mark.asyncio
async def test_creation_notice_waits_for_checkpoint_commit_and_precedes_model() -> None:
    committed = asyncio.Event()
    noticed = []

    class DelayedStore(InMemoryCheckpointStore):
        async def create(self, checkpoint):
            await committed.wait()
            return await super().create(checkpoint)

    store = DelayedStore()
    transport = ScriptedTransport([_message_response("完成")])
    runtime = DeepSeekResponsesRuntime(
        transport=transport, tool_executor=RecordingExecutor(), checkpoint_store=store,
    )

    async def on_created():
        assert await store.load("run-ready-order") is not None
        assert not transport.payloads
        noticed.append("committed")

    task = asyncio.create_task(runtime.start("审查代码", run_id="run-ready-order", on_created=on_created))
    await asyncio.sleep(0)
    assert noticed == []
    assert not task.done()
    committed.set()
    result = await task
    assert noticed == ["committed"]
    assert result.status == COMPLETED


def test_transcript_output_items_strips_upstream_phase_fields():
    """上游 assistant message 的 phase/annotations 不能进入下一轮付费输入（否则被门禁拒绝）。"""
    from app.services.deepseek_responses_runtime import _transcript_output_items

    raw = [{
        "type": "message", "id": "m1", "role": "assistant", "status": "completed",
        "phase": "final_answer",
        "content": [{
            "type": "output_text", "annotations": [], "logprobs": [], "text": "直接答案",
        }],
    }]
    out = _transcript_output_items(raw)
    assert out == [{
        "type": "message", "role": "assistant",
        "content": [{"type": "output_text", "text": "直接答案"}],
    }]
    assert "phase" not in out[0]
    assert all(set(part) == {"type", "text"} for part in out[0]["content"])
