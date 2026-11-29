"""Responses 在失败、取消、模型回退与审计故障时的实际用量记录。"""

import asyncio
from types import SimpleNamespace

import httpx
import pytest

from app.services.agent_responses_service import NativeResponsesTransport
from app.services.deepseek_responses_runtime import (
    DeepSeekResponsesRuntime,
    InMemoryCheckpointStore,
    ObservedResponseError,
)
from app.utils.api_resolver import ApiConfig


def _runtime(transport, on_round):
    return DeepSeekResponsesRuntime(
        transport=transport,
        tool_executor=SimpleNamespace(),
        checkpoint_store=InMemoryCheckpointStore(),
        model="requested-model",
        fallback_model="fallback-model",
        on_round=on_round,
    )


def _final(**fields):
    return {
        "id": "response-final",
        "status": "completed",
        "output": [{"type": "message", "content": [{"type": "output_text", "text": "完成"}]}],
        **fields,
    }


@pytest.mark.asyncio
async def test_native_non_200_usage_reaches_failed_round(monkeypatch):
    from app.services import agent_responses_service as service

    requests, logs = [], []
    original = httpx.AsyncClient

    def handler(request):
        requests.append(request)
        return httpx.Response(
            400,
            json={
                "error": "invalid prompt",
                "model": "actual-model",
                "usage": {"input_tokens": 0, "output_tokens": 5, "total_tokens": 5},
            },
        )

    monkeypatch.setattr(
        service.httpx, "AsyncClient", lambda **kw: original(transport=httpx.MockTransport(handler), **kw)
    )
    transport = NativeResponsesTransport(ApiConfig(
        api_key="unit", base_url="https://unit.example/v1", model="unit", source="user",
    ))
    result = await _runtime(transport, logs.append).start("unit")
    assert result.status == "failed" and len(requests) == len(logs) == 1
    assert logs[0]["model"] == "actual-model" and logs[0]["usage"]["total_tokens"] == 5


@pytest.mark.asyncio
async def test_native_402_keeps_status_and_hides_provider_error_body(monkeypatch):
    from app.services import agent_responses_service as service

    original = httpx.AsyncClient
    requests = []

    def handler(request):
        requests.append(request)
        return httpx.Response(
            402,
            json={
                "error": {"message": "billing denied for deepseek-v4-pro; private account detail"},
                "model": "deepseek-v4-pro",
            },
        )

    monkeypatch.setattr(
        service.httpx, "AsyncClient", lambda **kw: original(transport=httpx.MockTransport(handler), **kw)
    )
    transport = NativeResponsesTransport(ApiConfig(
        api_key="unit", base_url="https://unit.example/v1", model="unit", source="user",
    ))
    events = await transport.create_response({"model": "deepseek-v4-pro", "input": "unit"})

    with pytest.raises(ObservedResponseError) as error:
        async for _event in events:
            pass

    assert error.value.status_code == 402
    assert "402" in str(error.value)
    assert "private account detail" not in str(error.value)
    assert error.value.observed_response == {}
    assert len(requests) == 1


@pytest.mark.asyncio
async def test_native_402_runtime_logs_no_provider_body_and_never_falls_back(monkeypatch):
    from app.services import agent_responses_service as service

    original = httpx.AsyncClient
    requests, logs = [], []

    def handler(request):
        requests.append(request)
        return httpx.Response(
            402,
            json={
                "error": {"message": "billing denied for deepseek-v4-pro"},
                "model": "deepseek-v4-pro",
                "account_context": "private provider account marker",
            },
        )

    monkeypatch.setattr(
        service.httpx, "AsyncClient", lambda **kw: original(transport=httpx.MockTransport(handler), **kw)
    )
    transport = NativeResponsesTransport(ApiConfig(
        api_key="unit", base_url="https://unit.example/v1", model="unit", source="user",
    ))
    runtime = _runtime(transport, logs.append)
    result = await runtime.start("unit", run_id="run_native_billing_error")

    assert result.status == "failed"
    assert len(requests) == len(logs) == 1
    assert logs[0]["model"] == "requested-model"
    assert "private provider account marker" not in repr(logs)
    assert "billing denied" not in repr(logs)
    checkpoint = await runtime.get_checkpoint("run_native_billing_error")
    assert checkpoint is not None and checkpoint.model == "requested-model"


@pytest.mark.asyncio
@pytest.mark.parametrize("ending", ["disconnect", "cancel", "no_terminal"])
async def test_observed_usage_survives_stream_failure_and_cancellation(ending):
    logs = []

    async def stream():
        yield {"type": "response.created", "response": {"model": "actual-model", "usage": {"total_tokens": 8}}}
        if ending == "disconnect":
            raise httpx.ReadError("stream disconnected")
        if ending == "cancel":
            raise asyncio.CancelledError()

    runtime = _runtime(lambda _payload: stream(), logs.append)
    if ending == "cancel":
        with pytest.raises(asyncio.CancelledError):
            await runtime.start("unit")
    else:
        result = await runtime.start("unit")
        assert result.status == "failed"
    assert len(logs) == 1 and logs[0]["status"] == "failed"
    assert logs[0]["usage"]["total_tokens"] == 8 and logs[0]["model"] == "actual-model"


@pytest.mark.asyncio
async def test_terminal_without_output_keeps_usage_and_delta_text():
    logs = []

    async def stream():
        yield {"type": "response.output_text.delta", "delta": "完成"}
        yield {
            "type": "response.completed",
            "response": {"id": "final", "status": "completed", "model": "actual-model", "usage": {"total_tokens": 7}},
        }

    result = await _runtime(lambda _payload: stream(), logs.append).start("unit")
    assert result.status == "completed" and result.output_text == "完成"
    assert logs[0]["usage"]["total_tokens"] == 7


@pytest.mark.asyncio
async def test_failed_provider_and_successful_model_fallback_have_separate_round_logs():
    payloads, logs = [], []

    async def transport(payload):
        payloads.append(dict(payload))
        if len(payloads) == 1:
            raise ObservedResponseError("model not found", {"model": "requested-model", "usage": {"total_tokens": 2}})
        return _final(model="fallback-model", usage={"total_tokens": 5})

    result = await _runtime(transport, logs.append).start("unit")
    assert result.status == "completed"
    assert [log["usage"]["total_tokens"] for log in logs] == [2, 5]
    assert [log["model"] for log in logs] == ["requested-model", "fallback-model"]
    assert [log["status"] for log in logs] == ["failed", "completed"]


@pytest.mark.asyncio
async def test_audit_failure_cannot_be_mistaken_for_model_unavailability():
    payloads = []

    async def transport(payload):
        payloads.append(dict(payload))
        return _final(model="requested-model", usage={"total_tokens": 3})

    def fail_accounting(_response):
        raise RuntimeError("deepseek-v4-pro audit INSERT failed")

    result = await _runtime(transport, fail_accounting).start("unit")
    assert result.status == "failed" and len(payloads) == 1
    assert "用量记账失败" in result.error


@pytest.mark.asyncio
async def test_native_sink_cancel_after_terminal_read_keeps_usage(monkeypatch):
    import json

    from app.services import agent_responses_service as service

    logs = []
    original = httpx.AsyncClient
    terminal = {"type": "response.completed", "response": _final(usage={"total_tokens": 11})}

    def handler(_request):
        return httpx.Response(
            200, text=f"data: {json.dumps(terminal)}\n\n", headers={"content-type": "text/event-stream"}
        )

    async def cancel_sink(event):
        # 取消只发生在终态事件之后；progress 等前置事件必须放行。
        if event.get("type") == "response.completed":
            raise asyncio.CancelledError()

    monkeypatch.setattr(
        service.httpx, "AsyncClient", lambda **kw: original(transport=httpx.MockTransport(handler), **kw)
    )
    transport = NativeResponsesTransport(
        ApiConfig(api_key="unit", base_url="https://unit.example/v1", model="unit", source="user"), cancel_sink
    )
    with pytest.raises(asyncio.CancelledError):
        await _runtime(transport, logs.append).start("unit")
    assert len(logs) == 1 and logs[0]["usage"]["total_tokens"] == 11


@pytest.mark.asyncio
async def test_progress_cancel_before_request_has_no_ticket(monkeypatch):
    from app.services import agent_responses_service as service
    from app.services import billing_runtime_gate

    tickets = []
    requests = []

    monkeypatch.setattr(billing_runtime_gate, "begin_attempt", lambda **kwargs: tickets.append(kwargs))
    monkeypatch.setattr(
        service.httpx,
        "AsyncClient",
        lambda **kwargs: requests.append(kwargs) or (_ for _ in ()).throw(AssertionError("upstream must not be called")),
    )

    async def progress_sink(event):
        if event.get("type") == "response.progress":
            raise asyncio.CancelledError()

    transport = NativeResponsesTransport(
        ApiConfig(api_key="unit", base_url="https://unit.example/v1", model="unit", source="user"),
        progress_sink,
    )
    with pytest.raises(asyncio.CancelledError):
        await anext(transport._stream({"model": "unit"}))
    assert tickets == []
    assert requests == []


@pytest.mark.asyncio
async def test_user_cancel_closes_native_http_stream(monkeypatch):
    from app.services import agent_responses_service as service

    class BlockingStream(httpx.AsyncByteStream):
        def __init__(self):
            self.started = asyncio.Event()
            self.closed = asyncio.Event()

        async def __aiter__(self):
            self.started.set()
            try:
                await asyncio.Event().wait()
                yield b"data: {}\n\n"
            finally:
                self.closed.set()

        async def aclose(self):
            self.closed.set()

    stream = BlockingStream()
    original = httpx.AsyncClient
    monkeypatch.setattr(
        service.httpx,
        "AsyncClient",
        lambda **kw: original(
            transport=httpx.MockTransport(
                lambda _request: httpx.Response(
                    200,
                    stream=stream,
                    headers={"content-type": "text/event-stream"},
                )
            ),
            **kw,
        ),
    )
    store = InMemoryCheckpointStore()
    logs = []
    transport = NativeResponsesTransport(ApiConfig(
        api_key="unit", base_url="https://unit.example/v1", model="unit", source="user",
    ))
    runtime = DeepSeekResponsesRuntime(
        transport=transport,
        tool_executor=SimpleNamespace(),
        checkpoint_store=store,
        model="requested-model",
        on_round=logs.append,
    )
    driver = asyncio.create_task(runtime.start("unit", run_id="run-native-stop"))
    await asyncio.wait_for(stream.started.wait(), timeout=2)

    canceller = DeepSeekResponsesRuntime(
        transport=None,
        tool_executor=None,
        checkpoint_store=store,
        model="",
    )
    await canceller.cancel("run-native-stop", reason="用户停止")
    result = await asyncio.wait_for(driver, timeout=2)

    assert result.status == "cancelled"
    assert stream.closed.is_set()
    assert len(logs) == 1 and logs[0]["status"] == "cancelled"
