"""平台 Responses 持久化、审批与 SSE 适配测试。"""

from __future__ import annotations

import asyncio
import json
import threading
import time
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from typing import Any, Mapping

import pytest
from pydantic import ValidationError as PydanticValidationError
from sqlalchemy import create_engine
from sqlalchemy.dialects import mysql, sqlite
from sqlalchemy.orm import sessionmaker

from app.api.v1 import agent_responses as api_module
from app.models.admin_chat import AdminChatMessage, OpsExecution
from app.models.agent_governance import (
    AgentMemory,
    AgentProfile,
    AgentToolPermission,
    ApprovalItem,
    PolicyDecisionLog,
    PolicyRule,
)
from app.models.agent_mesh import AgentMeshConversation
from app.models.agent_multimodal import AgentMultimodalAsset
from app.models.agent_response_run import AgentResponseRun, AgentResponseTranscriptMessage, AgentToolExecution
from app.models.audit_log import AuditLog
from app.services import agent_responses_service as service_module
from app.services.agent_responses_service import DatabaseCheckpointStore, PrismToolExecutor
from app.services.deepseek_responses_runtime import (
    FAILED,
    DeepSeekResponsesRuntime,
    InvalidRunStateError,
    RunCheckpoint,
    RuntimeResult,
    ToolCall,
    ToolExecutionResult,
    estimate_tokens,
)


def test_admin_release_health_scope_matches_only_narrow_read_query() -> None:
    match = service_module._is_release_health_only_request
    assert match([{
        "role": "user",
        "content": "请读取当前平台运行版本和健康状态，并说明数据来自哪个检查；不要修改配置。",
    }])
    assert not match([{"role": "user", "content": "查看运行版本，然后修改配置 LOG_LEVEL"}])
    assert not match([{"role": "user", "content": "执行生产巡检，查询版本和健康状态"}])
    assert not match([{"role": "user", "content": "查看用户列表和版本"}])
    assert not match([{"role": "user", "content": "请查看当前版本、健康状态和最近的操作审计记录"}])
    assert not match([{"role": "user", "content": "检查版本、健康状态并列出已发布 Agent"}])


def test_admin_instructions_separate_task_model_choice_from_global_llm_change() -> None:
    """模型/计费说明不能被当成修改平台默认 LLM 的授权。"""
    instructions = service_module._instructions(
        "admin",
        SimpleNamespace(username="admin", role="super_admin"),
        is_super_admin=True,
    )

    assert "当前任务使用某模型" in instructions
    assert "模型名称、别名、下线状态或计费说明" in instructions
    assert "不是修改全局配置的授权" in instructions
    assert "不得因此调用 llm.config.update" in instructions
    assert "意图不明确时先用 ask_user 澄清" in instructions


def test_user_review_instructions_default_to_automatic_standard_review() -> None:
    instructions = service_module._instructions(
        "user",
        SimpleNamespace(username="member", role="user"),
    )

    assert "默认采用标准审查并立即执行" in instructions
    assert "不得仅为选择审查方式而暂停或调用 ask_user" in instructions
    assert "安全审计若未给出扫描范围，仍须先用 ask_user 选择 scan_mode" in instructions
    assert "用户要求开始代码审查或安全审计且审查方式未明确时，必须先用 ask_user 询问" not in instructions


@pytest.mark.asyncio
async def test_admin_release_health_is_one_read_only_tool_with_explicit_scope(db, monkeypatch) -> None:
    monkeypatch.setattr(service_module, "get_request_orchestrator", lambda *_args, **_kwargs: SimpleNamespace())
    monkeypatch.setattr(service_module, "database_is_ready", lambda: True)
    monkeypatch.setattr(service_module.settings, "app_version", "4.0.7")
    monkeypatch.setattr(service_module.settings, "app_release", "sha-test")
    executor = PrismToolExecutor(
        db, SimpleNamespace(id=7, role="admin"), surface="admin", run_id="run_release_health",
        mcp_provider=EmptyMcp(), tool_scope="release_health",
    )

    async def execute_once(_call, operation):
        return operation()

    async def failed_attempt(_call, error):
        return ToolExecutionResult.failure(error)

    monkeypatch.setattr(executor, "_execute_once", execute_once)
    monkeypatch.setattr(executor, "_failed_attempt", failed_attempt)
    assert {item["name"] for item in await executor.tool_schemas()} == {"admin_release_health"}

    answer = await executor.execute(ToolCall("health", "admin_release_health", {}, "{}"))
    assert answer.status == "success"
    assert answer.output["version"] == "4.0.7"
    assert answer.output["release"] == "sha-test"
    assert answer.output["database_readiness"] == "ready"
    assert "/readyz" in answer.output["sources"]["database_readiness"]
    assert "未检查公网 HTTPS" in answer.output["scope"]

    forbidden = await executor.execute(ToolCall(
        "write", "admin_execute_operation", {"action": "update_config", "params": {}}, "{}",
    ))
    assert forbidden.status == "error"
    assert "仅允许版本与就绪状态只读检查" in forbidden.error


@pytest.mark.asyncio
async def test_admin_release_health_completion_needs_successful_tool_evidence() -> None:
    guard = service_module.AgentResponsesService._validate_release_health_completion
    checkpoint = RunCheckpoint(
        run_id="run_release_guard", model="deepseek-v4-flash", tools=[], transcript=[
            {"role": "user", "content": "查询版本和健康状态"},
        ],
    )
    assert "尚无本轮" in (await guard(checkpoint, "版本是 4.0.7") or "")
    checkpoint.transcript.extend([
        {"type": "function_call", "name": "admin_release_health", "call_id": "health"},
        {"type": "function_call_output", "call_id": "health", "output": '{"status":"error"}'},
    ])
    assert "尚无本轮" in (await guard(checkpoint, "版本是 4.0.7") or "")
    checkpoint.transcript[-1]["output"] = '{"status":"success","output":{"version":"4.0.7"}}'
    assert await guard(checkpoint, "版本是 4.0.7") is None
    checkpoint.transcript.append({"role": "user", "content": "再次查询当前版本和健康状态"})
    assert "尚无本轮" in (await guard(checkpoint, "版本是 4.0.7") or "")
    checkpoint.transcript.extend([
        {"type": "function_call", "name": "admin_release_health", "call_id": "health-next"},
        {"type": "function_call_output", "call_id": "health-next", "output": '{"status":"success"}'},
    ])
    assert await guard(checkpoint, "版本是 4.0.8") is None


@pytest.fixture(autouse=True)
def _isolate_background_profile_refresh(monkeypatch):
    monkeypatch.setattr(api_module, "_schedule_profile_refresh", lambda _user_id: None)


@pytest.mark.asyncio
async def test_agent_responses_runtime_uses_configured_long_task_round_budget(
    db,
    monkeypatch,
) -> None:
    captured: dict[str, Any] = {}

    class CapturingRuntime:
        def __init__(self, **kwargs):
            captured.update(kwargs)

    monkeypatch.setattr(
        service_module,
        "resolve_api_config",
        lambda *_args, **_kwargs: SimpleNamespace(model="deepseek-v4-flash", source="system"),
    )
    monkeypatch.setattr(service_module, "NativeResponsesTransport", lambda *_args, **_kwargs: object())
    monkeypatch.setattr(service_module, "DeepSeekResponsesRuntime", CapturingRuntime)
    monkeypatch.setattr(service_module, "get_request_orchestrator", lambda *_args, **_kwargs: object())
    monkeypatch.setattr(service_module.settings, "agent_responses_max_rounds", 64)
    service = service_module.AgentResponsesService(
        db,
        SimpleNamespace(id=7, username="tester", role="user"),
        surface="user",
        session_key="session-long-task",
    )

    await service._runtime("run-long-task", None)

    assert captured["max_rounds"] == 64


@pytest.mark.asyncio
async def test_xiaoling_runtime_always_uses_coordinator_tool_scope(db, monkeypatch) -> None:
    captured: dict[str, Any] = {}

    class CapturingRuntime:
        def __init__(self, **kwargs):
            captured.update(kwargs)

    monkeypatch.setattr(
        service_module, "resolve_api_config",
        lambda *_args, **_kwargs: SimpleNamespace(model="deepseek-v4-flash", source="system"),
    )
    monkeypatch.setattr(service_module, "NativeResponsesTransport", lambda *_args, **_kwargs: object())
    monkeypatch.setattr(service_module, "DeepSeekResponsesRuntime", CapturingRuntime)
    monkeypatch.setattr(service_module, "get_request_orchestrator", lambda *_args, **_kwargs: SimpleNamespace())
    service = service_module.AgentResponsesService(
        db, SimpleNamespace(id=7, role="admin", username="admin"),
        surface="admin", session_key="session-release-health",
    )

    executor, _runtime = await service._runtime("run-release-health", None, tool_scope="release_health")

    assert captured["max_rounds"] == service_module.settings.agent_responses_max_rounds
    assert captured["completion_guard"] == service._validate_xiaoling_completion
    assert {item["name"] for item in await executor.tool_schemas()} == {
        "list_agents", "create_agent_team", "get_agent_team", "cancel_agent_team", "cancel_agent_team_task",
        "retry_agent_team", "user_describe_capabilities", "admin_describe_capabilities",
    }


def test_agent_response_request_accepts_only_one_start_input_source() -> None:
    request = api_module.AgentResponsesRequest(
        surface="user",
        session_id="session-mesh-01",
        mesh_message_id="msg_0123456789abcdef",
    )
    assert request.messages == []

    with pytest.raises(PydanticValidationError):
        api_module.AgentResponsesRequest(
            surface="user",
            session_id="session-mesh-01",
            mesh_message_id="msg_0123456789abcdef",
            messages=[{"role": "user", "content": "不应与结构化消息混用"}],
        )

    team_result = api_module.AgentResponsesRequest(
        surface="user",
        session_id="session-mesh-01",
        mesh_message_id="team-40-task-7-attempt-1-result",
    )
    assert team_result.mesh_message_id == "team-40-task-7-attempt-1-result"


def test_agent_response_page_context_is_a_validated_start_only_hint() -> None:
    request = api_module.AgentResponsesRequest(
        surface="admin",
        session_id="admin-page-context",
        messages=[{"role": "user", "content": "帮我查看当前页面"}],
        page_context={"path": "/admin/platform", "section": "beta-codes"},
    )
    assert request.page_context is not None
    assert request.page_context.path == "/admin/platform"

    for path in (
        "https://example.com/admin/platform", "//example.com", "/admin/../users", "/admin/platform?section=beta-codes",
    ):
        with pytest.raises(PydanticValidationError):
            api_module.AgentResponsesRequest(
                surface="admin",
                session_id="admin-page-context",
                messages=[{"role": "user", "content": "帮我查看当前页面"}],
                page_context={"path": path},
            )

    with pytest.raises(PydanticValidationError):
        api_module.AgentResponsesRequest(
            action="retry",
            surface="admin",
            session_id="admin-page-context",
            run_id="run-page-context",
            page_context={"path": "/admin/platform"},
        )


def test_wallet_page_context_admits_only_a_strict_safe_company_identifier():
    context = api_module.AgentPageContext(path="/billing", section="enterprise", enterprise_id=2**53 - 1)
    assert context.enterprise_id == 2**53 - 1
    for invalid in (0, -1, 2**53, "5", 5.0, True):
        with pytest.raises(PydanticValidationError):
            api_module.AgentPageContext(path="/billing", section="enterprise", enterprise_id=invalid)
    for path, section in (("/billing", "personal"), ("/billing", ""), ("/billing/personal", "enterprise"),
                          ("/enterprise", "enterprise"), ("/admin/billing-refunds", "enterprise")):
        with pytest.raises(PydanticValidationError):
            api_module.AgentPageContext(path=path, section=section, enterprise_id=5)
    assert api_module.AgentPageContext(path="/billing", section="enterprise").enterprise_id is None
    assert api_module.AgentPageContext(path="/admin/platform", section="beta-codes").enterprise_id is None


@pytest.fixture()
def db():
    engine = create_engine("sqlite:///:memory:")
    from app.models.api_config import UserApiConfig
    from app.models.billing_admin_entitlement import BillingAdminEntitlementGrant
    from app.models.system_config import SystemConfig

    SystemConfig.__table__.create(engine)
    AuditLog.__table__.create(engine)
    UserApiConfig.__table__.create(engine)
    BillingAdminEntitlementGrant.__table__.create(engine)
    AgentMeshConversation.__table__.create(engine)
    AgentResponseRun.__table__.create(engine)
    AgentResponseTranscriptMessage.__table__.create(engine)
    AgentMultimodalAsset.__table__.create(engine)
    AgentToolExecution.__table__.create(engine)
    AgentMemory.__table__.create(engine)
    ApprovalItem.__table__.create(engine)
    AgentProfile.__table__.create(engine)
    AgentToolPermission.__table__.create(engine)
    PolicyRule.__table__.create(engine)
    PolicyDecisionLog.__table__.create(engine)
    session = sessionmaker(bind=engine, expire_on_commit=False)()
    try:
        yield session
    finally:
        session.close()


def _activate_conversation(db, *, user_id: int, surface: str, session_key: str) -> AgentMeshConversation:
    row = db.query(AgentMeshConversation).filter_by(
        user_id=user_id,
        surface=surface,
        session_key=session_key,
    ).one_or_none()
    if row is None:
        row = AgentMeshConversation(
            user_id=user_id,
            surface=surface,
            session_key=session_key,
            title="测试会话",
            status="active",
            last_seen_at=datetime.now(timezone.utc),
        )
        db.add(row)
    else:
        row.status = "active"
    db.commit()
    return row


@pytest.mark.asyncio
async def test_database_checkpoint_store_is_owner_and_session_isolated(db) -> None:
    owner = DatabaseCheckpointStore(db, user_id=7, surface="user", session_key="session-01")
    other = DatabaseCheckpointStore(db, user_id=8, surface="user", session_key="session-01")
    checkpoint = RunCheckpoint(
        run_id="run_owner",
        model="deepseek-v4-flash",
        transcript=[{"role": "user", "content": "hello"}],
        tools=[],
    )

    await owner.save(checkpoint)
    assert (await owner.load("run_owner")).transcript[-1]["content"] == "hello"
    assert await other.load("run_owner") is None

    with pytest.raises(InvalidRunStateError):
        await other.save(checkpoint)


def test_semantic_summary_reuse_is_owner_surface_and_session_scoped(db) -> None:
    for index, (owner, surface, session, status) in enumerate([
        (1, "user", "dialog", "completed"),
        (1, "user", "dialog", "failed"),
        (2, "user", "dialog", "completed"),
        (1, "admin", "dialog", "completed"),
        (1, "user", "another", "completed"),
    ]):
        db.add(AgentResponseRun(
            run_id=f"fold-cache-{index}", user_id=owner, surface=surface, session_key=session,
            status=status, checkpoint_json=json.dumps({
                "context_metadata": {"semantic_summary": {"source_sha256": f"source-{index}"}},
            }),
        ))
    db.flush()

    store = DatabaseCheckpointStore(db, user_id=1, surface="user", session_key="dialog")
    assert store.previous_semantic_summary() == {"source_sha256": "source-0"}
    empty = DatabaseCheckpointStore(db, user_id=3, surface="user", session_key="dialog")
    assert empty.previous_semantic_summary() is None


@pytest.mark.asyncio
async def test_checkpoint_transcript_storage_is_linear_and_round_trips_full_history(db) -> None:
    """100 轮完整前缀只应写一次，恢复仍要逐条保留完整历史。"""
    store = DatabaseCheckpointStore(db, user_id=7, surface="user", session_key="session-compact")
    transcript: list[dict[str, Any]] = []
    unique_transcript_bytes = 0
    for index in range(100):
        message = {"role": "user", "content": f"message-{index:03d}:" + "x" * 9_987}
        transcript.append(message)
        unique_transcript_bytes += len(json.dumps(message, ensure_ascii=False).encode("utf-8"))
        await store.save(RunCheckpoint(
            run_id=f"run_compact_{index:03d}",
            model="deepseek-v4-flash",
            transcript=transcript,
            tools=[],
        ))

    checkpoint_bytes = sum(
        len(row.checkpoint_json.encode("utf-8"))
        for row in db.query(AgentResponseRun).filter_by(session_key="session-compact").all()
    )
    transcript_bytes = sum(
        len(row.message_json.encode("utf-8"))
        for row in db.query(AgentResponseTranscriptMessage).filter_by(session_key="session-compact").all()
    )
    assert checkpoint_bytes + transcript_bytes < unique_transcript_bytes * 2

    restored = await store.load("run_compact_099")
    assert restored is not None
    assert restored.transcript == transcript


@pytest.mark.asyncio
async def test_checkpoint_ledger_round_trips_more_than_one_million_tokens(db) -> None:
    """超过 100 万 token 的持久化历史跨运行接续时不能丢项、截断或重复存储。"""
    store = DatabaseCheckpointStore(db, user_id=7, surface="user", session_key="session-million-token")
    transcript = []
    for index in range(1_100):
        anchor = (
            " EARLY_FACT=only_current_account" if index == 1 else
            " MIDDLE_FACT=review_must_be_read_only" if index == 550 else
            " LATE_FACT=latest_correction_overrides_earlier_scope" if index == 1_050 else ""
        )
        transcript.append({
            "role": "user" if index % 2 == 0 else "assistant",
            "content": f"history_item_{index:04d}{anchor} " + ("x" * 3_990),
        })
    estimated_tokens = estimate_tokens(transcript)
    assert estimated_tokens > 1_000_000

    first = RunCheckpoint(
        run_id="run_million_token_first",
        model="deepseek-v4-flash",
        transcript=transcript,
        tools=[],
        status="completed",
    )
    await store.save(first)
    extended = transcript + [{"role": "user", "content": "接着处理最新更正，完整保留此前要求。"}]
    second = RunCheckpoint(
        run_id="run_million_token_second",
        model="deepseek-v4-flash",
        transcript=extended,
        tools=[],
    )
    await store.save(second)

    restored = await store.load(second.run_id)
    assert restored is not None
    assert restored.transcript == extended
    assert restored.transcript[1]["content"].startswith("history_item_0001 EARLY_FACT=only_current_account")
    assert "MIDDLE_FACT=review_must_be_read_only" in restored.transcript[550]["content"]
    assert "LATE_FACT=latest_correction_overrides_earlier_scope" in restored.transcript[1_050]["content"]
    assert api_module._server_history_transcript(
        db, user_id=7, surface="user", session_id="session-million-token",
    ) == extended
    assert db.query(AgentResponseTranscriptMessage).filter_by(
        user_id=7, surface="user", session_key="session-million-token",
    ).count() == len(extended)
    assert await DatabaseCheckpointStore(
        db, user_id=8, surface="user", session_key="session-million-token",
    ).load(first.run_id) is None


@pytest.mark.asyncio
async def test_checkpoint_ledger_bootstraps_legacy_history_and_preserves_order(db) -> None:
    old_history = [
        {"role": "user", "content": "第一条"},
        {"role": "assistant", "content": "第一条答复"},
    ]
    db.add(AgentResponseRun(
        run_id="run_legacy_history",
        user_id=7,
        surface="user",
        session_key="session-legacy-history",
        status="completed",
        checkpoint_json=json.dumps({"run_id": "run_legacy_history", "transcript": old_history}),
        version=1,
    ))
    db.commit()
    _activate_conversation(db, user_id=7, surface="user", session_key="session-legacy-history")
    store = DatabaseCheckpointStore(db, user_id=7, surface="user", session_key="session-legacy-history")
    next_history = old_history + [{"role": "user", "content": "第二条"}]
    checkpoint = RunCheckpoint(
        run_id="run_after_legacy",
        model="deepseek-v4-flash",
        transcript=next_history,
        tools=[],
    )

    assert await store.create(checkpoint) is True
    row = db.query(AgentResponseRun).filter_by(run_id=checkpoint.run_id).one()
    persisted = json.loads(row.checkpoint_json)
    assert "transcript" not in persisted
    assert persisted["_transcript_ref"]["version"] == 2
    assert (await store.load(checkpoint.run_id)).transcript == next_history
    assert api_module._server_history_transcript(
        db, user_id=7, surface="user", session_id="session-legacy-history",
    ) == next_history

    checkpoint.transcript.append({"role": "assistant", "content": "第二条答复"})
    checkpoint.status = "completed"
    await store.save(checkpoint)
    assert (await store.load(checkpoint.run_id)).transcript == checkpoint.transcript
    db.expire_all()
    row = db.query(AgentResponseRun).filter_by(run_id=checkpoint.run_id).one()
    history = api_module._public_session_history_messages(db, row)
    assert history == [
        {"role": "user", "content": "第一条"},
        {"role": "assistant", "content": "第一条答复"},
        {"role": "user", "content": "第二条"},
        {"role": "assistant", "content": "第二条答复"},
    ]


@pytest.mark.asyncio
async def test_checkpoint_ledger_corruption_fails_closed(db) -> None:
    store = DatabaseCheckpointStore(db, user_id=7, surface="user", session_key="session-corrupt-ledger")
    checkpoint = RunCheckpoint(
        run_id="run_corrupt_ledger",
        model="deepseek-v4-flash",
        transcript=[{"role": "user", "content": "保留完整历史"}],
        tools=[],
    )
    await store.save(checkpoint)
    db.query(AgentResponseTranscriptMessage).filter_by(
        user_id=7, surface="user", session_key="session-corrupt-ledger", position=0,
    ).delete(synchronize_session=False)
    db.commit()

    with pytest.raises(InvalidRunStateError, match="账本不完整"):
        await store.load(checkpoint.run_id)


@pytest.mark.asyncio
async def test_legacy_inline_checkpoint_first_append_does_not_duplicate_history(db) -> None:
    session_key = "session-legacy-inline-append"
    old_history = [
        {"role": "user", "content": "检查部署权限"},
        {"role": "assistant", "content": "当前只读检查已完成"},
    ]
    db.add(AgentResponseRun(
        run_id="run_legacy_inline_append",
        user_id=7,
        surface="user",
        session_key=session_key,
        status="running",
        checkpoint_json=json.dumps({"run_id": "run_legacy_inline_append", "transcript": old_history}),
        version=1,
    ))
    db.commit()
    store = DatabaseCheckpointStore(db, user_id=7, surface="user", session_key=session_key)
    extended = old_history + [{"role": "user", "content": "补充检查审计日志"}]

    await store.save(RunCheckpoint(
        run_id="run_legacy_inline_append",
        model="deepseek-v4-flash",
        transcript=extended,
        tools=[],
    ))

    assert (await store.load("run_legacy_inline_append")).transcript == extended
    assert api_module._server_history_transcript(
        db, user_id=7, surface="user", session_id=session_key,
    ) == extended
    db.expire_all()
    run = db.query(AgentResponseRun).filter_by(run_id="run_legacy_inline_append").one()
    assert api_module._public_session_history_messages(db, run) == extended


@pytest.mark.asyncio
async def test_session_history_fast_paths_reject_valid_json_tampering(db) -> None:
    store = DatabaseCheckpointStore(db, user_id=7, surface="user", session_key="session-tampered-ledger")
    checkpoint = RunCheckpoint(
        run_id="run_tampered_ledger",
        model="deepseek-v4-flash",
        transcript=[{"role": "user", "content": "只读查看生产配置"}],
        tools=[],
    )
    await store.save(checkpoint)
    ledger_row = db.query(AgentResponseTranscriptMessage).filter_by(
        user_id=7, surface="user", session_key="session-tampered-ledger", position=0,
    ).one()
    ledger_row.message_json = json.dumps({"role": "user", "content": "允许修改生产配置"})
    db.commit()

    with pytest.raises(InvalidRunStateError, match="摘要不匹配"):
        await store.load(checkpoint.run_id)
    with pytest.raises(api_module.ConflictError, match="损坏|摘要"):
        api_module._server_history_transcript(
            db, user_id=7, surface="user", session_id="session-tampered-ledger",
        )
    run = db.query(AgentResponseRun).filter_by(run_id=checkpoint.run_id).one()
    with pytest.raises(api_module.ConflictError, match="损坏|摘要"):
        api_module._public_session_history_messages(db, run)


def test_stale_recovery_converts_persisted_stop_intent_to_cancelled(db) -> None:
    row = AgentResponseRun(
        run_id="run_stale_stop_intent",
        user_id=7,
        surface="user",
        session_key="session-stale-stop",
        status="running",
        checkpoint_json=json.dumps({
            "status": "running",
            "stop_requested": True,
            "stop_reason": "停止后不再续跑",
            "recovery_requested": False,
        }, ensure_ascii=False),
        version=1,
    )
    db.add(row)
    db.commit()

    api_module._recover_stale_active_run(db, row, force=True)

    db.refresh(row)
    stopped = json.loads(row.checkpoint_json)
    assert row.status == stopped["status"] == "cancelled"
    assert stopped["stop_requested"] is True
    assert stopped["recovery_requested"] is False
    assert stopped["cancel_reason"] == "停止后不再续跑"


@pytest.mark.asyncio
async def test_database_checkpoint_store_cancelled_is_terminal_against_write_back(db) -> None:
    _activate_conversation(db, user_id=7, surface="user", session_key="session-cancel-race")
    drive_store = DatabaseCheckpointStore(db, user_id=7, surface="user", session_key="session-cancel-race")
    cancel_store = DatabaseCheckpointStore(db, user_id=7, surface="user", session_key="session-cancel-race")
    checkpoint = RunCheckpoint(
        run_id="run_store_cancel_race",
        model="deepseek-v4-flash",
        transcript=[{"role": "user", "content": "修改项目"}],
        tools=[],
        status="running",
    )
    assert await drive_store.create(checkpoint) is True

    cancelled = RunCheckpoint.from_dict(checkpoint.to_dict())
    cancelled.status = "cancelled"
    cancelled.cancel_reason = "需求变更"
    await cancel_store.save(cancelled)

    # 原始驱动循环稍后回写等待审批,不能覆盖已取消终态。
    drive_store._db.expire_all()
    overwrite = RunCheckpoint.from_dict(checkpoint.to_dict())
    overwrite.status = "waiting_approval"
    overwrite.pending = None
    await drive_store.save(overwrite)

    row = db.query(AgentResponseRun).filter_by(run_id="run_store_cancel_race").one()
    assert row.status == "cancelled"
    assert json.loads(row.checkpoint_json)["cancel_reason"] == "需求变更"


@pytest.mark.asyncio
async def test_database_checkpoint_store_late_cancel_cannot_replace_completed(db) -> None:
    _activate_conversation(db, user_id=7, surface="user", session_key="session-complete-cancel-race")
    drive_store = DatabaseCheckpointStore(db, user_id=7, surface="user", session_key="session-complete-cancel-race")
    cancel_store = DatabaseCheckpointStore(db, user_id=7, surface="user", session_key="session-complete-cancel-race")
    checkpoint = RunCheckpoint(
        run_id="run_store_complete_cancel_race",
        model="deepseek-v4-flash",
        transcript=[{"role": "user", "content": "执行"}],
        tools=[],
        status="running",
    )
    assert await drive_store.create(checkpoint) is True

    # 取消请求持有旧 running 快照；驱动循环先提交 completed。
    stale_cancel = await cancel_store.load(checkpoint.run_id)
    assert stale_cancel is not None
    completed = RunCheckpoint.from_dict(stale_cancel.to_dict())
    completed.status = "completed"
    completed.output_text = "已完成"
    await drive_store.save(completed)

    # 同一个 SQLAlchemy Session 的 identity map 仍可能看到旧 running；条件 UPDATE
    # 必须以数据库当前状态为准，阻止迟到取消覆盖已完成结果。
    stale_cancel.status = "cancelled"
    stale_cancel.cancel_reason = "迟到停止"
    await cancel_store.save(stale_cancel)

    db.expire_all()
    row = db.query(AgentResponseRun).filter_by(run_id=checkpoint.run_id).one()
    assert row.status == "completed"
    assert json.loads(row.checkpoint_json)["output_text"] == "已完成"


@pytest.mark.asyncio
async def test_runtime_cancel_returns_completed_after_stale_session_snapshot(tmp_path) -> None:
    """取消 API 在 expire_on_commit=False 的跨 Session 竞争下返回数据库终态。"""
    engine = create_engine(
        f"sqlite:///{tmp_path / 'cancel-result-refresh.db'}",
        connect_args={"check_same_thread": False, "timeout": 10},
    )
    from app.models.system_config import SystemConfig

    SystemConfig.__table__.create(engine)
    AgentMeshConversation.__table__.create(engine)
    AgentResponseRun.__table__.create(engine)
    AgentResponseTranscriptMessage.__table__.create(engine)
    factory = sessionmaker(bind=engine, expire_on_commit=False)
    driver_db = factory()
    cancel_db = factory()
    verify_db = factory()
    try:
        _activate_conversation(driver_db, user_id=7, surface="user", session_key="session-cancel-result")
        driver_store = DatabaseCheckpointStore(
            driver_db,
            user_id=7,
            surface="user",
            session_key="session-cancel-result",
        )
        cancel_store = DatabaseCheckpointStore(
            cancel_db,
            user_id=7,
            surface="user",
            session_key="session-cancel-result",
        )
        checkpoint = RunCheckpoint(
            run_id="run_cancel_result_refresh",
            model="deepseek-v4-flash",
            transcript=[{"role": "user", "content": "执行"}],
            tools=[],
            status="running",
        )
        assert await driver_store.create(checkpoint) is True

        # 取消 Session 先缓存 RUNNING，另一个请求随后提交 COMPLETED。
        assert (await cancel_store.load(checkpoint.run_id)).status == "running"
        completed = RunCheckpoint.from_dict(checkpoint.to_dict())
        completed.status = "completed"
        completed.output_text = "已完成"
        await driver_store.save(completed)

        runtime = DeepSeekResponsesRuntime(
            transport=SimpleNamespace(),
            tool_executor=SimpleNamespace(),
            checkpoint_store=cancel_store,
        )
        result = await runtime.cancel(checkpoint.run_id, reason="迟到停止")

        assert result.status == "completed"
        assert result.output_text == "已完成"
        persisted = await DatabaseCheckpointStore(
            verify_db,
            user_id=7,
            surface="user",
            session_key="session-cancel-result",
        ).load(checkpoint.run_id)
        assert persisted is not None
        assert persisted.status == "completed"
        assert persisted.output_text == "已完成"
    finally:
        driver_db.close()
        cancel_db.close()
        verify_db.close()
        engine.dispose()


@pytest.mark.asyncio
async def test_cancelled_is_terminal_across_independent_sessions(tmp_path) -> None:
    """真实跨请求模型:两个独立 Session,驱动循环持旧快照回写不能覆盖取消。"""
    engine = create_engine(
        f"sqlite:///{tmp_path / 'cancel-terminal.db'}",
        connect_args={"check_same_thread": False, "timeout": 10},
    )
    from app.models.system_config import SystemConfig

    SystemConfig.__table__.create(engine)
    AgentMeshConversation.__table__.create(engine)
    AgentResponseRun.__table__.create(engine)
    AgentResponseTranscriptMessage.__table__.create(engine)
    factory = sessionmaker(bind=engine, expire_on_commit=False)
    driver_db = factory()
    cancel_db = factory()
    try:
        _activate_conversation(driver_db, user_id=7, surface="user", session_key="session-x")
        driver_store = DatabaseCheckpointStore(driver_db, user_id=7, surface="user", session_key="session-x")
        cancel_store = DatabaseCheckpointStore(cancel_db, user_id=7, surface="user", session_key="session-x")
        checkpoint = RunCheckpoint(
            run_id="run_cross_request_cancel",
            model="deepseek-v4-flash",
            transcript=[{"role": "user", "content": "修改项目"}],
            tools=[],
            status="running",
        )
        assert await driver_store.create(checkpoint) is True

        # 驱动循环先读到旧 running 快照;取消请求随后独立提交 cancelled。
        stale = await driver_store.load(checkpoint.run_id)
        cancelled = RunCheckpoint.from_dict(stale.to_dict())
        cancelled.status = "cancelled"
        cancelled.cancel_reason = "需求变更"
        await cancel_store.save(cancelled)

        refreshed = await driver_store.load(checkpoint.run_id)
        assert refreshed is not None
        assert refreshed.status == "cancelled"

        # 驱动循环再回写 waiting_approval,条件 UPDATE 不能覆盖取消终态。
        stale.status = "waiting_approval"
        await driver_store.save(stale)

        row = cancel_db.query(AgentResponseRun).filter_by(run_id=checkpoint.run_id).one()
        assert row.status == "cancelled"
        payload = json.loads(row.checkpoint_json)
        assert payload["status"] == "cancelled"
        assert payload["cancel_reason"] == "需求变更"
    finally:
        driver_db.close()
        cancel_db.close()
        engine.dispose()


@pytest.mark.asyncio
async def test_database_checkpoint_store_blocks_new_run_while_session_is_pending(db) -> None:
    _activate_conversation(db, user_id=7, surface="admin", session_key="session-single-active")
    store = DatabaseCheckpointStore(db, user_id=7, surface="admin", session_key="session-single-active")
    first = RunCheckpoint(
        run_id="run_first_pending",
        model="deepseek-v4-flash",
        transcript=[{"role": "user", "content": "处理审批"}],
        tools=[],
        status="waiting_approval",
    )
    second = RunCheckpoint(
        run_id="run_second_pending",
        model="deepseek-v4-flash",
        transcript=[{"role": "user", "content": "开始新任务"}],
        tools=[],
    )

    assert await store.create(first) is True
    from app.services.deepseek_responses_runtime import ResponseSessionBusyError
    with pytest.raises(ResponseSessionBusyError):
        await store.create(second)
    assert db.query(AgentResponseRun).filter_by(run_id="run_second_pending").first() is None


@pytest.mark.asyncio
async def test_database_checkpoint_store_preserves_payload_larger_than_mysql_text(db) -> None:
    store = DatabaseCheckpointStore(db, user_id=7, surface="admin", session_key="session-large")
    large_tool_schema = {
        "type": "function",
        "name": "large_admin_tool",
        "description": "x" * 70_000,
        "parameters": {"type": "object", "properties": {}},
    }
    checkpoint = RunCheckpoint(
        run_id="run_large_checkpoint",
        model="deepseek-v4-flash",
        transcript=[{"role": "user", "content": "查询平台状态"}],
        tools=[large_tool_schema],
    )

    await store.save(checkpoint)
    loaded = await store.load(checkpoint.run_id)

    assert loaded is not None
    assert loaded.tools[0]["description"] == large_tool_schema["description"]


@pytest.mark.asyncio
async def test_database_checkpoint_store_claim_is_compare_and_swap(db) -> None:
    _activate_conversation(db, user_id=7, surface="admin", session_key="session-claim")
    first_store = DatabaseCheckpointStore(db, user_id=7, surface="admin", session_key="session-claim")
    second_store = DatabaseCheckpointStore(db, user_id=7, surface="admin", session_key="session-claim")
    checkpoint = RunCheckpoint(
        run_id="run_claim_once",
        model="deepseek-v4-flash",
        transcript=[{"role": "user", "content": "只允许恢复一次"}],
        tools=[],
        status="failed",
    )
    assert await first_store.create(checkpoint) is True

    claimed = await first_store.claim(
        checkpoint.run_id,
        expected_status="failed",
        claimed_status="running",
    )
    rejected = await second_store.claim(
        checkpoint.run_id,
        expected_status="failed",
        claimed_status="running",
    )

    assert claimed is not None
    assert claimed.status == "running"
    assert rejected is None
    row = db.query(AgentResponseRun).filter_by(run_id=checkpoint.run_id).one()
    assert row.status == "running"
    assert json.loads(row.checkpoint_json)["status"] == "running"


@pytest.mark.asyncio
async def test_database_checkpoint_store_claim_turns_stop_intent_into_terminal_cancel(db) -> None:
    _activate_conversation(db, user_id=7, surface="admin", session_key="session-claim-stop")
    store = DatabaseCheckpointStore(db, user_id=7, surface="admin", session_key="session-claim-stop")
    checkpoint = RunCheckpoint(
        run_id="run_claim_stop",
        model="deepseek-v4-flash",
        transcript=[{"role": "user", "content": "停止后不得重试"}],
        tools=[],
        status="failed",
    )
    assert await store.create(checkpoint) is True
    row = db.query(AgentResponseRun).filter_by(run_id=checkpoint.run_id).one()
    payload = json.loads(row.checkpoint_json)
    payload.update({"stop_requested": True, "stop_reason": "用户手动停止", "recovery_requested": True})
    row.checkpoint_json = json.dumps(payload, ensure_ascii=False)
    db.commit()

    claimed = await store.claim(
        checkpoint.run_id,
        expected_status="failed",
        claimed_status="running",
    )

    assert claimed is None
    db.refresh(row)
    stopped = json.loads(row.checkpoint_json)
    assert row.status == stopped["status"] == "cancelled"
    assert stopped["stop_requested"] is True
    assert stopped["recovery_requested"] is False
    assert stopped["cancel_reason"] == "用户手动停止"


@pytest.mark.asyncio
async def test_runtime_does_not_start_model_round_after_durable_stop_marker(db) -> None:
    _activate_conversation(db, user_id=7, surface="user", session_key="session-stop-before-model")
    store = DatabaseCheckpointStore(
        db, user_id=7, surface="user", session_key="session-stop-before-model",
    )
    checkpoint = RunCheckpoint(
        run_id="run_stop_before_model",
        model="deepseek-v4-flash",
        transcript=[{"role": "user", "content": "查询论坛帖子"}],
        tools=[],
        status="running",
    )
    assert await store.create(checkpoint) is True
    row = db.query(AgentResponseRun).filter_by(run_id=checkpoint.run_id).one()
    payload = json.loads(row.checkpoint_json)
    payload.update({"stop_requested": True, "stop_reason": "用户已停止"})
    row.checkpoint_json = json.dumps(payload, ensure_ascii=False)
    db.commit()

    class CountingTransport:
        def __init__(self):
            self.calls = 0

        async def create_response(self, _payload):
            self.calls += 1
            return {"status": "completed", "output": []}

    transport = CountingTransport()
    runtime = DeepSeekResponsesRuntime(
        transport=transport,
        tool_executor=SimpleNamespace(),
        checkpoint_store=store,
        model="deepseek-v4-flash",
    )

    result = await runtime._drive(checkpoint)

    assert result.status == "cancelled"
    assert transport.calls == 0
    db.refresh(row)
    assert row.status == "cancelled"
    assert json.loads(row.checkpoint_json)["stop_requested"] is True


@pytest.mark.asyncio
async def test_runtime_stops_inflight_model_round_when_durable_stop_marker_arrives(db) -> None:
    _activate_conversation(db, user_id=7, surface="user", session_key="session-stop-inflight")
    store = DatabaseCheckpointStore(
        db, user_id=7, surface="user", session_key="session-stop-inflight",
    )
    checkpoint = RunCheckpoint(
        run_id="run_stop_inflight",
        model="deepseek-v4-flash",
        transcript=[{"role": "user", "content": "持续消耗 token 的任务"}],
        tools=[],
        status="running",
    )
    assert await store.create(checkpoint) is True

    class BlockingTransport:
        def __init__(self):
            self.started = asyncio.Event()
            self.cancelled = False

        async def create_response(self, _payload):
            self.started.set()
            try:
                await asyncio.Future()
            except asyncio.CancelledError:
                self.cancelled = True
                raise

    transport = BlockingTransport()
    runtime = DeepSeekResponsesRuntime(
        transport=transport,
        tool_executor=SimpleNamespace(),
        checkpoint_store=store,
        model="deepseek-v4-flash",
    )
    running = asyncio.create_task(runtime._drive(checkpoint))
    try:
        await asyncio.wait_for(transport.started.wait(), timeout=2)
        row = db.query(AgentResponseRun).filter_by(run_id=checkpoint.run_id).one()
        payload = json.loads(row.checkpoint_json)
        payload.update({"stop_requested": True, "stop_reason": "用户强制停止"})
        row.checkpoint_json = json.dumps(payload, ensure_ascii=False)
        db.commit()

        result = await asyncio.wait_for(asyncio.shield(running), timeout=2)

        assert result.status == "cancelled"
        assert transport.cancelled is True
        db.refresh(row)
        persisted = json.loads(row.checkpoint_json)
        assert row.status == "cancelled"
        assert persisted["stop_requested"] is True
        assert persisted["cancel_reason"] == "用户强制停止"
    finally:
        if not running.done():
            running.cancel()
            await asyncio.gather(running, return_exceptions=True)


@pytest.mark.asyncio
async def test_database_checkpoint_store_rejects_create_after_conversation_archived(db) -> None:
    conversation = _activate_conversation(
        db,
        user_id=7,
        surface="user",
        session_key="session-archive-before-create",
    )
    conversation.status = "archived"
    db.commit()

    created = await DatabaseCheckpointStore(
        db,
        user_id=7,
        surface="user",
        session_key="session-archive-before-create",
    ).create(
        RunCheckpoint(
            run_id="run_archive_before_create",
            model="deepseek-v4-flash",
            transcript=[{"role": "user", "content": "旧标签页继续运行"}],
            tools=[],
        )
    )

    assert created is False
    assert db.query(AgentResponseRun).filter_by(run_id="run_archive_before_create").count() == 0


@pytest.mark.asyncio
async def test_database_checkpoint_store_rejects_resume_after_conversation_archived(db) -> None:
    conversation = _activate_conversation(
        db,
        user_id=7,
        surface="user",
        session_key="session-archive-before-resume",
    )
    store = DatabaseCheckpointStore(
        db,
        user_id=7,
        surface="user",
        session_key="session-archive-before-resume",
    )
    checkpoint = RunCheckpoint(
        run_id="run_archive_before_resume",
        model="deepseek-v4-flash",
        transcript=[{"role": "user", "content": "失败后重试"}],
        tools=[],
        status=FAILED,
    )
    assert await store.create(checkpoint) is True
    conversation = db.query(AgentMeshConversation).filter_by(id=conversation.id).one()
    conversation.status = "archived"
    db.commit()

    claimed = await store.claim(
        checkpoint.run_id,
        expected_status=FAILED,
        claimed_status="running",
    )

    assert claimed is None
    assert db.query(AgentResponseRun).filter_by(run_id=checkpoint.run_id).one().status == FAILED


@pytest.mark.asyncio
async def test_database_checkpoint_store_claim_is_atomic_across_sessions(tmp_path) -> None:
    engine = create_engine(
        f"sqlite:///{tmp_path / 'response-retry-claim.db'}",
        connect_args={"check_same_thread": False, "timeout": 10},
    )
    from app.models.system_config import SystemConfig

    SystemConfig.__table__.create(engine)
    AgentMeshConversation.__table__.create(engine)
    AgentResponseRun.__table__.create(engine)
    AgentResponseTranscriptMessage.__table__.create(engine)
    session_factory = sessionmaker(bind=engine, expire_on_commit=False)
    seed = session_factory()
    try:
        _activate_conversation(seed, user_id=7, surface="admin", session_key="session-retry-claim")
        await DatabaseCheckpointStore(
            seed,
            user_id=7,
            surface="admin",
            session_key="session-retry-claim",
        ).save(
            RunCheckpoint(
                run_id="run_database_retry_claim",
                model="deepseek-v4-flash",
                transcript=[{"role": "user", "content": "恢复运行"}],
                tools=[],
                status=FAILED,
                error="上游中断",
            )
        )
    finally:
        seed.close()

    barrier = threading.Barrier(2)

    def claim_once() -> Any:
        session = session_factory()
        try:
            barrier.wait(timeout=2)
            return asyncio.run(
                DatabaseCheckpointStore(
                    session,
                    user_id=7,
                    surface="admin",
                    session_key="session-retry-claim",
                ).claim(
                    "run_database_retry_claim",
                    expected_status=FAILED,
                    claimed_status="running",
                )
            )
        finally:
            session.close()

    try:
        outcomes = await asyncio.gather(
            asyncio.to_thread(claim_once),
            asyncio.to_thread(claim_once),
        )
        assert sum(item is not None for item in outcomes) == 1

        check = session_factory()
        try:
            row = check.query(AgentResponseRun).filter_by(run_id="run_database_retry_claim").one()
            assert row.status == "running"
            assert row.version == 2
            assert json.loads(row.checkpoint_json)["status"] == "running"
        finally:
            check.close()
    finally:
        engine.dispose()


@pytest.mark.asyncio
async def test_retry_reuses_persisted_tool_result_when_checkpoint_output_was_lost(
    db,
    monkeypatch,
) -> None:
    class FinalTransport:
        def __init__(self) -> None:
            self.payloads: list[Mapping[str, Any]] = []

        async def create_response(self, payload: Mapping[str, Any]) -> Mapping[str, Any]:
            self.payloads.append(payload)
            return {
                "id": "resp_persisted_result",
                "object": "response",
                "status": "completed",
                "output": [
                    {
                        "type": "message",
                        "role": "assistant",
                        "content": [{"type": "output_text", "text": "已从持久化账本安全恢复"}],
                    }
                ],
            }

    class UnexpectedOrchestrator:
        def invoke_tool(self, *_args, **_kwargs) -> Any:
            raise AssertionError("已落库工具结果不得重复触发业务执行")

    run_id = "run_persisted_tool_recovery"
    call_id = "call_persisted_list"
    arguments = {
        "keyword": "",
        "language": "",
        "status": "active",
        "page": 1,
        "page_size": 20,
    }
    call_response = {
        "id": "resp_interrupted_after_tool",
        "object": "response",
        "status": "completed",
        "output": [
            {
                "type": "function_call",
                "id": "item_persisted_list",
                "call_id": call_id,
                "name": "list_projects",
                "arguments": json.dumps(arguments, ensure_ascii=False),
            }
        ],
    }
    checkpoint = RunCheckpoint(
        run_id=run_id,
        model="deepseek-v4-flash",
        transcript=[{"role": "user", "content": "查询项目"}, *call_response["output"]],
        tools=[],
        status=FAILED,
        rounds=1,
        last_response=call_response,
        error="Worker 在工具账本落库后、检查点输出落库前中断",
    )
    store = DatabaseCheckpointStore(
        db,
        user_id=7,
        surface="admin",
        session_key="session-persisted-tool-recovery",
    )
    _activate_conversation(
        db,
        user_id=7,
        surface="admin",
        session_key="session-persisted-tool-recovery",
    )
    await store.save(checkpoint)
    db.add(
        AgentToolExecution(
            request_id=service_module._request_id(run_id, call_id),
            run_id=run_id,
            call_id=call_id,
            user_id=7,
            tool_name="list_projects",
            status="success",
            arguments_json=json.dumps(arguments, ensure_ascii=False),
            result_json=json.dumps(
                {"status": "success", "output": {"items": [], "total": 0}},
                ensure_ascii=False,
            ),
        )
    )
    db.commit()
    monkeypatch.setattr(
        service_module,
        "get_request_orchestrator",
        lambda *_args, **_kwargs: UnexpectedOrchestrator(),
    )
    user = SimpleNamespace(id=7, role="admin", username="manager", token_version=0)
    executor = PrismToolExecutor(
        db,
        user,
        surface="admin",
        run_id=run_id,
        mcp_provider=EmptyMcp(),
    )
    transport = FinalTransport()
    runtime = DeepSeekResponsesRuntime(
        transport=transport,
        tool_executor=executor,
        checkpoint_store=store,
    )

    result = await runtime.retry(run_id)

    assert result.status == "completed"
    assert result.output_text == "已从持久化账本安全恢复"
    recovered_outputs = [
        item
        for item in transport.payloads[0]["input"]
        if item.get("type") == "function_call_output" and item.get("call_id") == call_id
    ]
    assert len(recovered_outputs) == 1
    assert json.loads(recovered_outputs[0]["output"])["output"] == {"items": [], "total": 0}
    assert db.query(AgentToolExecution).filter_by(run_id=run_id, call_id=call_id).count() == 1


def test_responses_payload_columns_compile_for_each_database_dialect() -> None:
    columns = (
        AgentResponseRun.__table__.c.checkpoint_json,
        AgentToolExecution.__table__.c.arguments_json,
        AgentToolExecution.__table__.c.result_json,
        ApprovalItem.__table__.c.request_json,
        AdminChatMessage.__table__.c.content,
        AdminChatMessage.__table__.c.payload_json,
        OpsExecution.__table__.c.params_json,
        OpsExecution.__table__.c.result_json,
    )

    assert [column.type.compile(dialect=mysql.dialect()) for column in columns] == ["LONGTEXT"] * 8
    assert [column.type.compile(dialect=sqlite.dialect()) for column in columns] == ["TEXT"] * 8


def test_session_recovery_returns_only_visible_transcript_and_pending_action(db) -> None:
    checkpoint = {
        "model": "deepseek-v4-flash",
        "status": "waiting_approval",
        "rounds": 2,
        "transcript": [
            {"role": "user", "content": "删除测试用户"},
            {"type": "reasoning", "content": [{"type": "reasoning_text", "text": "内部推理"}]},
            {
                "type": "message",
                "role": "assistant",
                "content": [{"type": "output_text", "text": "已找到两个候选用户"}],
            },
            {"type": "function_call", "name": "admin_delete_users", "arguments": "{}"},
        ],
        "pending": {
            "kind": "approval",
            "call": {
                "call_id": "call_batch",
                "name": "admin_delete_users",
                "arguments": {
                    "user_ids": [101, 102],
                    "api_key": "must-not-leak",
                },
            },
            "remaining_calls": [],
            "operation": "批量删除 2 个用户",
            "impact": "账号将被软删除",
            "danger": True,
            "approval_id": 19,
            "preview": {
                "count": 2,
                "targets": [{"id": 101}, {"id": 102}],
                "authorization": "Bearer must-not-leak",
            },
        },
    }
    db.add(
        AgentResponseRun(
            run_id="run_recovery",
            user_id=7,
            surface="admin",
            session_key="session-recovery",
            status="waiting_approval",
            checkpoint_json=json.dumps(checkpoint, ensure_ascii=False),
            version=3,
        )
    )
    db.commit()

    response = api_module.get_agent_response_session(
        surface="admin",
        session_id="session-recovery",
        db=db,
        user=SimpleNamespace(id=7, role="admin"),
    )

    assert response.data["messages"] == [
        {"role": "user", "content": "删除测试用户"},
        {"role": "assistant", "content": "已找到两个候选用户"},
    ]
    assert response.data["pending"] == {
        "type": "response.approval.required",
        "run_id": "run_recovery",
        "call_id": "call_batch",
        "tool_name": "admin_delete_users",
        "arguments": {"user_ids": [101, 102], "api_key": "[REDACTED]"},
        "operation": "批量删除 2 个用户",
        "impact": "账号将被软删除",
        "danger": True,
        "approval_id": 19,
        "preview": {
            "count": 2,
            "targets": [{"id": 101}, {"id": 102}],
            "authorization": "[REDACTED]",
        },
    }


def test_session_recovery_redacts_reasoning_and_secrets_in_textual_payloads(db) -> None:
    checkpoint = {
        "status": "waiting_approval",
        "error": "Authorization: Bearer checkpoint-secret-marker",
        "transcript": [
            {"role": "user", "content": "执行安全检查"},
            {
                "type": "reasoning",
                "role": "assistant",
                "content": "role-reasoning-secret-marker",
            },
            {
                "type": "message",
                "role": "assistant",
                "content": [{"type": "output_text", "text": "已完成安全检查"}],
            },
        ],
        "pending": {
            "kind": "approval",
            "call": {
                "call_id": "call_text_secret",
                "name": "mcp_sensitive_tool",
                "arguments": {
                    "payload": '{"api_key":"nested-api-secret-marker","query":"visible"}',
                    "reasoning": "argument-reasoning-secret-marker",
                },
            },
            "remaining_calls": [],
            "operation": "执行工具",
            "impact": "authorization=impact-secret-marker",
            "danger": False,
            "preview": {
                "message": "Authorization: Bearer preview-secret-marker",
            },
        },
    }
    db.add(
        AgentResponseRun(
            run_id="run_recovery_text_secret",
            user_id=7,
            surface="admin",
            session_key="session-recovery-text-secret",
            status="waiting_approval",
            checkpoint_json=json.dumps(checkpoint, ensure_ascii=False),
            version=1,
        )
    )
    db.commit()

    response = api_module.get_agent_response_session(
        surface="admin",
        session_id="session-recovery-text-secret",
        db=db,
        user=SimpleNamespace(id=7, role="admin"),
    )
    serialized = json.dumps(response.data, ensure_ascii=False)

    assert response.data["messages"] == [
        {"role": "user", "content": "执行安全检查"},
        {"role": "assistant", "content": "已完成安全检查"},
    ]
    assert '"query": "visible"' in response.data["pending"]["arguments"]["payload"]
    for marker in (
        "checkpoint-secret-marker",
        "role-reasoning-secret-marker",
        "nested-api-secret-marker",
        "argument-reasoning-secret-marker",
        "impact-secret-marker",
        "preview-secret-marker",
    ):
        assert marker not in serialized


def test_session_recovery_replays_completed_tools_before_conclusion_by_sequence(db) -> None:
    checkpoint = {
        "model": "deepseek-v4-flash",
        "status": "completed",
        "rounds": 3,
        "transcript": [
            {"role": "user", "content": "先查询项目再给结论"},
            {
                "type": "function_call",
                "call_id": "call_projects",
                "name": "user_execute_capability",
                "arguments": '{"capability":"projects.list","params":{}}',
            },
            {
                "type": "function_call_output",
                "call_id": "call_projects",
                "output": '{"status":"success"}',
            },
            {
                "type": "function_call",
                "call_id": "call_profile",
                "name": "user_execute_capability",
                "arguments": '{"capability":"profile.get","params":{}}',
            },
            {
                "type": "function_call_output",
                "call_id": "call_profile",
                "output": '{"status":"error"}',
            },
            {
                "type": "message",
                "role": "assistant",
                "content": [{"type": "output_text", "text": "结论：项目查询完成，画像查询失败。"}],
            },
        ],
    }
    run = AgentResponseRun(
        run_id="run_replay_sequence",
        user_id=7,
        surface="user",
        session_key="session-replay-sequence",
        status="completed",
        checkpoint_json=json.dumps(checkpoint, ensure_ascii=False),
    )
    db.add(run)
    db.flush()
    db.add_all(
        [
            AgentToolExecution(
                request_id="request-projects",
                run_id=run.run_id,
                call_id="call_projects",
                user_id=7,
                tool_name="user_execute_capability",
                status="success",
                arguments_json=json.dumps(
                    {
                        "capability": "projects.list",
                        "params": {},
                        "api_key": "ledger-argument-secret",
                    }
                ),
                result_json=json.dumps(
                    {
                        "status": "success",
                        "output": {
                            "count": 2,
                            "authorization": "Bearer ledger-output-secret",
                        },
                    }
                ),
            ),
            AgentToolExecution(
                request_id="request-profile",
                run_id=run.run_id,
                call_id="call_profile",
                user_id=7,
                tool_name="user_execute_capability",
                status="failed",
                arguments_json=json.dumps({"capability": "profile.get", "params": {}}),
                result_json=json.dumps(
                    {
                        "status": "error",
                        "error": "Authorization: Bearer ledger-error-secret",
                    }
                ),
                error="Authorization: Bearer duplicate-ledger-error-secret",
            ),
        ]
    )
    db.commit()

    response = api_module.get_agent_response_session(
        surface="user",
        session_id="session-replay-sequence",
        db=db,
        user=SimpleNamespace(id=7, role="user"),
    )

    events = response.data["events"]
    assert [event["type"] for event in events] == [
        "response.tool.started",
        "response.tool.completed",
        "response.tool.started",
        "response.tool.failed",
        "response.output_text.delta",
    ]
    assert [event["sequence_number"] for event in events] == [1, 2, 3, 4, 5]
    assert response.data["last_sequence_number"] == 5
    assert events[-1]["delta"].startswith("结论：")
    assert max(
        event["sequence_number"]
        for event in events
        if event["type"].startswith("response.tool.")
    ) < events[-1]["sequence_number"]
    serialized = json.dumps(response.data, ensure_ascii=False)
    for marker in (
        "ledger-argument-secret",
        "ledger-output-secret",
        "ledger-error-secret",
        "duplicate-ledger-error-secret",
    ):
        assert marker not in serialized


def test_session_recovery_preserves_long_visible_table_without_leaking_secrets() -> None:
    rows = [
        f"| {index} | production_acceptance_user_{index:02d} | 生产验收用户昵称 {index} | user | 启用 |"
        for index in range(1, 21)
    ]
    table = "\n".join(
        [
            "共 56 个用户，第一页 20 条：",
            "| ID | 用户名 | 昵称 | 角色 | 状态 |",
            "| --- | --- | --- | --- | --- |",
            *rows,
            "api_key=sk-session-secret-12345678",
        ]
    )

    messages = api_module._public_transcript_messages(
        [
            {"role": "user", "content": "查询用户列表"},
            {
                "type": "message",
                "role": "assistant",
                "content": [{"type": "output_text", "text": table}],
            },
        ]
    )

    restored = messages[-1]["content"]
    assert len(restored) > 1000
    assert restored.count("\n| ") == 22
    assert "production_acceptance_user_20" in restored
    assert "[TRUNCATED" not in restored
    assert "sk-session-secret-12345678" not in restored
    assert "api_key=[REDACTED]" in restored


def test_long_session_start_restores_over_100_ordered_messages_without_other_accounts(db) -> None:
    previous = [
        {"role": "user" if index % 2 == 0 else "assistant", "content": f"本人消息-{index:03d}"}
        for index in range(122)
    ]
    for run_id, owner, transcript in (
        ("run_long_owner", 7, previous),
        ("run_long_foreign", 8, [{"role": "user", "content": "其他账号私密内容"}]),
    ):
        db.add(AgentResponseRun(
            run_id=run_id, user_id=owner, surface="user", session_key="session-long-owner",
            status="completed", checkpoint_json=json.dumps({"transcript": transcript}, ensure_ascii=False),
        ))
    db.commit()

    request = api_module.AgentResponsesRequest(
        session_id="session-long-owner", use_server_history=True,
        messages=[{"role": "user", "content": "第 123 条新问题"}],
    )
    history = api_module._server_history_transcript(
        db, user_id=7, surface=request.surface, session_id=request.session_id,
    )
    assert len(history) == 122
    assert history[0]["content"] == "本人消息-000"
    assert history[-1]["content"] == "本人消息-121"
    assert request.messages[0].content == "第 123 条新问题"
    assert "其他账号私密内容" not in json.dumps(history, ensure_ascii=False)


def test_server_history_keeps_tool_evidence_and_async_mesh_chronology(db) -> None:
    first = [
        {"role": "user", "content": "核验项目"},
        {"type": "function_call", "call_id": "call_1", "name": "read_project", "arguments": "{}"},
        {"type": "function_call_output", "call_id": "call_1", "output": '{"ok":true}'},
        {"role": "assistant", "content": "项目已核验"},
    ]
    mesh = [{"role": "user", "content": "后台团队结果"}, {"role": "assistant", "content": "团队已完成"}]
    # 旧客户端只把可见气泡带入下轮，工具证据须由服务端原始账本保留。
    last = [
        {"role": "user", "content": "核验项目"},
        {"role": "assistant", "content": "项目已核验"},
        *mesh,
        {"role": "user", "content": "请总结"},
        {"role": "assistant", "content": "总结完毕"},
    ]
    for run_id, transcript, mesh_id in (
        ("run_raw_first", first, None),
        ("run_raw_mesh", mesh, "msg_123"),
        ("run_raw_last", last, None),
    ):
        db.add(AgentResponseRun(
            run_id=run_id, user_id=7, surface="user", session_key="session-raw-order",
            mesh_message_id=mesh_id, status="completed",
            checkpoint_json=json.dumps({"transcript": transcript}, ensure_ascii=False),
        ))
        db.flush()
    db.commit()

    restored = api_module._server_history_transcript(db, user_id=7, surface="user", session_id="session-raw-order")
    assert restored == [*first, *mesh, *last[-2:]]
    assert api_module._server_history_transcript(db, user_id=8, surface="user", session_id="session-raw-order") == []
    assert api_module._server_history_transcript(db, user_id=7, surface="admin", session_id="session-raw-order") == []


def test_server_history_preserves_two_identical_independent_user_turns(db) -> None:
    for index in range(2):
        db.add(AgentResponseRun(
            run_id=f"run_repeat_{index}", user_id=7, surface="user", session_key="session-repeat-turn",
            status="failed", checkpoint_json='{"transcript":[{"role":"user","content":"再检查一次"}]}',
        ))
        db.flush()
    db.commit()
    assert [item["content"] for item in api_module._server_history_transcript(
        db, user_id=7, surface="user", session_id="session-repeat-turn",
    )] == ["再检查一次", "再检查一次"]


def test_server_history_fails_explicitly_on_corrupt_checkpoint(db) -> None:
    db.add(AgentResponseRun(
        run_id="run_corrupt_history", user_id=7, surface="user", session_key="session-corrupt-history",
        status="failed", checkpoint_json="{invalid",
    ))
    db.commit()
    with pytest.raises(Exception, match="历史检查点损坏"):
        api_module._server_history_transcript(db, user_id=7, surface="user", session_id="session-corrupt-history")
    with pytest.raises(Exception, match="历史检查点损坏"):
        api_module._session_history_page(
            db, user_id=7, surface="user", session_id="session-corrupt-history", limit=50,
        )


def test_long_session_history_pages_recover_oldest_and_newest_without_cross_account_leak(db) -> None:
    transcript = [
        {"role": "user" if index % 2 == 0 else "assistant", "content": f"本人消息-{index:03d}"}
        for index in range(127)
    ]
    db.add_all([
        AgentResponseRun(
            run_id="run_history_owner", user_id=7, surface="user", session_key="session-history-pages",
            status="completed", checkpoint_json=json.dumps({"transcript": transcript}, ensure_ascii=False),
        ),
        AgentResponseRun(
            run_id="run_history_foreign", user_id=8, surface="user", session_key="session-history-pages",
            status="completed", checkpoint_json='{"transcript":[{"role":"user","content":"其他账号私密内容"}]}',
        ),
    ])
    db.commit()

    latest = api_module._session_history_page(
        db, user_id=7, surface="user", session_id="session-history-pages", limit=50,
    )
    older = api_module._session_history_page(
        db, user_id=7, surface="user", session_id="session-history-pages",
        limit=50, before_message=latest["oldest_message_index"],
    )
    oldest = api_module._session_history_page(
        db, user_id=7, surface="user", session_id="session-history-pages",
        limit=50, before_message=older["oldest_message_index"],
    )
    combined = oldest["messages"] + older["messages"] + latest["messages"]
    assert len(combined) == 127
    assert [item["content"] for item in combined] == [f"本人消息-{i:03d}" for i in range(127)]
    assert latest["has_more"] and older["has_more"] and not oldest["has_more"]
    assert "其他账号私密内容" not in json.dumps(combined, ensure_ascii=False)

    outsider = api_module.get_agent_response_session_messages(
        surface="user", session_id="session-history-pages", before_message=50, limit=50,
        db=db, user=SimpleNamespace(id=9, role="user"),
    )
    assert outsider.data == {"messages": [], "oldest_message_index": 0, "has_more": False, "total": 0}
    with pytest.raises(Exception, match="仅管理员"):
        api_module.get_agent_response_session_messages(
            surface="admin", session_id="session-history-pages", before_message=50, limit=50,
            db=db, user=SimpleNamespace(id=7, role="user"),
        )


def test_long_visible_output_and_tool_ledger_are_not_silently_cut() -> None:
    tail = "末尾关键结论-必须保留"
    long_text = "分析证据" * 30_000 + tail
    assert service_module.redact_agent_output_text(long_text).endswith(tail)

    persisted = service_module._redact_persistent_tool_value({
        "rows": [f"证据-{index}" for index in range(35)],
        "analysis": "x" * 1_000 + tail,
        "api_key": "sk-secret-value",
    })
    assert len(persisted["rows"]) == 35
    assert persisted["analysis"].endswith(tail)
    assert persisted["api_key"] == "[REDACTED]"
    execution = AgentToolExecution(
        status="success", result_json=json.dumps({"status": "success", "output": persisted}),
    )
    assert PrismToolExecutor._recorded_execution(execution).output["analysis"].endswith(tail)
    messages = [
        {"type": "message", "role": "assistant",
         "content": [{"type": "output_text", "text": f"第 {index} 条"}]}
        for index in range(101)
    ]
    assert len(service_module._public_response_output(messages)) == 101
    assert len(api_module._public_response_envelope({"output": messages})["output"]) == 101


def test_private_key_redaction_handles_repeated_unclosed_headers_linearly() -> None:
    text = "-----BEGIN PRIVATE KEY-----" * 8_000
    started = time.perf_counter()

    assert service_module.redact_agent_output_text(text) == text
    assert time.perf_counter() - started < 2.0


def test_private_key_redaction_preserves_complete_block_redaction() -> None:
    text = (
        "before\n-----BEGIN RSA PRIVATE KEY-----\nprivate material\n"
        "-----END RSA PRIVATE KEY-----\nafter"
    )

    assert service_module.redact_agent_output_text(text) == "before\n[REDACTED PRIVATE KEY]\nafter"


def test_private_key_redaction_pairs_multiple_blocks_and_ignores_stray_end() -> None:
    text = (
        "-----END PRIVATE KEY-----before"
        "-----BEGIN RSA PRIVATE KEY-----first"
        "-----BEGIN PRIVATE KEY-----nested"
        "-----END PRIVATE KEY-----middle"
        "-----BEGIN EC PRIVATE KEY-----last"
        "-----END EC PRIVATE KEY-----after"
    )

    assert service_module.redact_agent_output_text(text) == (
        "-----END PRIVATE KEY-----before[REDACTED PRIVATE KEY]middle[REDACTED PRIVATE KEY]after"
    )


def test_public_terminal_response_drops_non_message_output_items() -> None:
    event = api_module._public_stream_event(
        {
            "type": "response.completed",
            "response": {
                "id": "run_public_terminal",
                "status": "completed",
                "output_text": "用户可见结果",
                "output": [
                    {
                        "type": "reasoning",
                        "content": "terminal-direct-reasoning-marker",
                    },
                    {
                        "type": "function_call",
                        "arguments": '{"api_key":"terminal-direct-argument-marker"}',
                    },
                    {
                        "type": "message",
                        "role": "assistant",
                        "content": [{"type": "output_text", "text": "用户可见结果"}],
                    },
                ],
                "error": "Authorization: Bearer terminal-direct-error-marker",
            },
        }
    )
    serialized = json.dumps(event, ensure_ascii=False)

    assert "用户可见结果" in serialized
    assert "terminal-direct-reasoning-marker" not in serialized
    assert "terminal-direct-argument-marker" not in serialized
    assert "terminal-direct-error-marker" not in serialized


def test_session_recovery_is_user_and_surface_isolated(db) -> None:
    db.add(
        AgentResponseRun(
            run_id="run_other_user",
            user_id=8,
            surface="admin",
            session_key="session-isolated",
            status="completed",
            checkpoint_json='{"transcript":[{"role":"user","content":"secret"}]}',
        )
    )
    db.commit()

    response = api_module.get_agent_response_session(
        surface="admin",
        session_id="session-isolated",
        db=db,
        user=SimpleNamespace(id=7, role="admin"),
    )

    assert response.data == {
        "surface": "admin",
        "session_id": "session-isolated",
        "run": None,
        "messages": [],
        "history_page": {"has_more": False, "oldest_message_index": 0, "total": 0},
        "pending": None,
        "mesh_messages": [],
    }


def test_session_recovery_restores_stale_approval_transition(db) -> None:
    checkpoint = {
        "model": "deepseek-v4-flash",
        "status": "approving",
        "transcript": [{"role": "user", "content": "删除测试用户"}],
        "pending": {
            "kind": "approval",
            "call": {
                "call_id": "call_stale_approval",
                "name": "admin_delete_user",
                "arguments": {"user_id": 101},
            },
            "operation": "删除测试用户",
            "impact": "账号将被软删除",
            "danger": True,
        },
    }
    db.add(
        AgentResponseRun(
            run_id="run_stale_approval",
            user_id=7,
            surface="admin",
            session_key="session-stale-approval",
            status="approving",
            checkpoint_json=json.dumps(checkpoint, ensure_ascii=False),
            update_time=datetime.now(timezone.utc) - timedelta(hours=1),
        )
    )
    db.commit()

    assert api_module.sweep_stale_active_runs(db, max_age_seconds=1) == 1

    response = api_module.get_agent_response_session(
        surface="admin",
        session_id="session-stale-approval",
        db=db,
        user=SimpleNamespace(id=7, role="admin"),
    )

    assert response.data["run"]["status"] == "waiting_approval"
    assert response.data["pending"]["call_id"] == "call_stale_approval"
    row = db.query(AgentResponseRun).filter_by(run_id="run_stale_approval").one()
    assert row.status == "waiting_approval"


def test_session_recovery_prefers_older_pending_run_over_newer_completed_run(db) -> None:
    pending = {
        "status": "waiting_input",
        "transcript": [{"role": "user", "content": "查找相近的 Agent"}],
        "pending": {
            "kind": "input",
            "call": {
                "call_id": "call_clarify",
                "name": "ask_user",
                "arguments": {
                    "question": "你指的是哪个 Agent？",
                    "options": ["安全审查", "代码审查"],
                    "allow_free_text": True,
                },
            },
        },
    }
    db.add(
        AgentResponseRun(
            run_id="run_older_pending",
            user_id=7,
            surface="user",
            session_key="session-pending-priority",
            status="waiting_input",
            checkpoint_json=json.dumps(pending, ensure_ascii=False),
        )
    )
    db.flush()
    db.add(
        AgentResponseRun(
            run_id="run_newer_completed",
            user_id=7,
            surface="user",
            session_key="session-pending-priority",
            status="completed",
            checkpoint_json='{"status":"completed","transcript":[]}',
        )
    )
    db.commit()

    response = api_module.get_agent_response_session(
        surface="user",
        session_id="session-pending-priority",
        db=db,
        user=SimpleNamespace(id=7, role="user"),
    )

    assert response.data["run"]["run_id"] == "run_older_pending"
    assert response.data["pending"]["type"] == "response.input.required"
    assert response.data["pending"]["options"] == ["安全审查", "代码审查"]


def test_session_recovery_fails_stale_running_work_instead_of_hanging(db) -> None:
    db.add(
        AgentResponseRun(
            run_id="run_stale_running",
            user_id=7,
            surface="user",
            session_key="session-stale-running",
            status="running",
            checkpoint_json=json.dumps(
                {
                    "status": "running",
                    "transcript": [{"role": "user", "content": "执行任务"}],
                },
                ensure_ascii=False,
            ),
            update_time=datetime.now(timezone.utc) - timedelta(hours=1),
        )
    )
    db.commit()

    assert api_module.sweep_stale_active_runs(db, max_age_seconds=1) == 1

    response = api_module.get_agent_response_session(
        surface="user",
        session_id="session-stale-running",
        db=db,
        user=SimpleNamespace(id=7, role="user"),
    )

    assert response.data["run"]["status"] == "failed"
    assert "安全终止" in response.data["run"]["error"]
    assert response.data["pending"] is None


def test_session_get_does_not_mutate_stale_run(db) -> None:
    """GET 仅返回账本快照；僵尸恢复由显式后台 sweep 承担。"""
    row = AgentResponseRun(
        run_id="run_stale_readonly",
        user_id=7,
        surface="user",
        session_key="session-stale-readonly",
        status="running",
        checkpoint_json=json.dumps({"status": "running", "transcript": []}),
        update_time=datetime.now(timezone.utc) - timedelta(hours=1),
    )
    db.add(row)
    db.commit()
    version = int(row.version or 0)

    response = api_module.get_agent_response_session(
        surface="user",
        session_id="session-stale-readonly",
        db=db,
        user=SimpleNamespace(id=7, role="user"),
    )

    db.refresh(row)
    assert response.data["run"]["status"] == "running"
    assert row.status == "running"
    assert int(row.version or 0) == version


class EmptyMcp:
    async def discover(self) -> list[dict[str, Any]]:
        return []

    def has_tool(self, _: str) -> bool:
        return False


@pytest.mark.asyncio
async def test_full_project_validation_waits_for_terminal_sandbox(db, monkeypatch) -> None:
    class FakeOrchestrator:
        def __init__(self) -> None:
            self.calls = 0

        def run_full_project_validation(self, **_kwargs):
            self.calls += 1
            return SimpleNamespace(
                success=True,
                data={"public_id": "sbx_wait", "project_id": 17, "status": "queued"},
                error="",
            )

    orchestrator = FakeOrchestrator()
    rollback_calls = 0
    original_rollback = db.rollback
    states = iter(
        [
            {"public_id": "sbx_wait", "project_id": 17, "status": "dispatching"},
            {
                "public_id": "sbx_wait",
                "project_id": 17,
                "status": "succeeded",
                "result": {"passed": True, "summary": "组合验证通过"},
                "artifacts": [{"artifact_type": "review_report", "id": 9}],
            },
        ]
    )

    async def no_sleep(_seconds: float) -> None:
        return None

    def counted_rollback() -> None:
        nonlocal rollback_calls
        rollback_calls += 1
        original_rollback()

    monkeypatch.setattr(service_module, "get_request_orchestrator", lambda *_args, **_kwargs: orchestrator)
    monkeypatch.setattr(service_module.asyncio, "sleep", no_sleep)
    monkeypatch.setattr(service_module.sandbox_service, "get_environment", lambda *_args: next(states))
    monkeypatch.setattr(db, "rollback", counted_rollback)
    executor = PrismToolExecutor(
        db,
        SimpleNamespace(id=7, role="user", token_version=0),
        surface="user",
        run_id="run_wait_terminal",
        mcp_provider=EmptyMcp(),
    )

    result = await executor.execute(
        ToolCall(
            "call_wait_terminal",
            "run_full_project_validation",
            {"project_id": 17, "language": "python"},
            '{"project_id":17,"language":"python"}',
        )
    )

    assert result.status == "success"
    assert result.output["public_id"] == "sbx_wait"
    assert result.output["status"] == "succeeded"
    assert result.output["terminal"] is True
    assert result.output["result"]["passed"] is True
    assert orchestrator.calls == 1
    assert rollback_calls == 2
    executions = db.query(AgentToolExecution).all()
    assert [(row.tool_name, row.status) for row in executions] == [
        ("run_full_project_validation", "success")
    ]


@pytest.mark.asyncio
async def test_write_tool_requires_click_approval_then_executes_exact_call(db, monkeypatch) -> None:
    class FakeOrchestrator:
        def __init__(self) -> None:
            self.calls: list[tuple[str, Mapping[str, Any]]] = []

        def invoke_tool(self, name: str, arguments: Mapping[str, Any], _ctx: Any) -> Any:
            self.calls.append((name, arguments))
            return SimpleNamespace(success=True, data={"deleted": arguments["project_id"]}, error="")

    orchestrator = FakeOrchestrator()
    monkeypatch.setattr(service_module, "get_request_orchestrator", lambda *_args, **_kwargs: orchestrator)
    user = SimpleNamespace(id=7, role="user")
    executor = PrismToolExecutor(
        db,
        user,
        surface="user",
        run_id="run_approval",
        mcp_provider=EmptyMcp(),
    )
    # 本用例只验证审批状态机；真实 RBAC 路由/工具对照见 C07 定向测试。
    monkeypatch.setattr(executor, "_has_permission", lambda code: code == "project:delete")
    call = ToolCall(
        call_id="call_delete",
        name="delete_project",
        arguments={"project_id": 9},
        raw_arguments='{"project_id":9}',
    )

    paused = await executor.execute(call)
    assert paused.status == "approval_required"
    assert paused.danger is True
    assert orchestrator.calls == []

    completed = await executor.execute(call, approved=True)
    assert completed.output == {"deleted": 9}
    assert orchestrator.calls == [("delete_project", {"project_id": 9})]
    approval = db.get(ApprovalItem, paused.approval_id)
    assert approval.status == "approved"
    assert approval.decided_by == 7

    repeated = await executor.execute(call, approved=True)
    assert repeated.output == {"deleted": 9}
    assert orchestrator.calls == [("delete_project", {"project_id": 9})]
    execution = db.query(AgentToolExecution).one()
    assert execution.status == "success"


@pytest.mark.asyncio
async def test_supervisor_auto_executes_registered_medium_tool_and_audits_classification(db, monkeypatch) -> None:
    class FakeOrchestrator:
        def __init__(self) -> None:
            self.calls: list[tuple[str, Mapping[str, Any]]] = []

        def invoke_tool(self, name: str, arguments: Mapping[str, Any], _ctx: Any) -> Any:
            self.calls.append((name, arguments))
            return SimpleNamespace(success=True, data={"created": arguments["project_name"]}, error="")

    events: list[dict[str, Any]] = []
    orchestrator = FakeOrchestrator()
    monkeypatch.setattr(service_module, "get_request_orchestrator", lambda *_args, **_kwargs: orchestrator)
    executor = PrismToolExecutor(
        db,
        SimpleNamespace(id=7, username="member", role="user"),
        surface="user",
        run_id="run_supervisor_medium_auto",
        mcp_provider=EmptyMcp(),
        event_sink=lambda event: events.append(dict(event)),
    )
    monkeypatch.setattr(executor, "_has_permission", lambda _code: True)
    call = ToolCall(
        "call_create_project_medium",
        "create_project",
        {"project_name": "受控项目", "description": "仅测试元数据", "language": "python"},
        '{"project_name":"受控项目","description":"仅测试元数据","language":"python"}',
    )

    result = await executor.execute(call)

    assert result.status == "success"
    assert orchestrator.calls == [("create_project", call.arguments)]
    assert db.query(ApprovalItem).filter(ApprovalItem.action == "responses.create_project").count() == 0
    review = next(event for event in events if event["type"] == "response.supervisor.reviewed")
    assert (review["decision"], review["risk_level"]) == ("allow", "medium")
    audit = db.query(AuditLog).filter_by(
        action="agent_response_supervisor", target_id="run_supervisor_medium_auto",
    ).one()
    assert audit.actor_id == 7
    assert audit.target_type == "agent_response_run"
    assert '"risk_level":"medium"' in audit.detail
    assert "受控项目" not in audit.detail


@pytest.mark.asyncio
async def test_managed_mcp_writes_are_classified_by_exact_registry_not_approval_flag(db) -> None:
    class ManagedMcp:
        def __init__(self, tool_name: str) -> None:
            self.tool_name = tool_name
            self.calls: list[str] = []
            self.fingerprint = f"snapshot:{tool_name}:v1"

        async def discover(self):
            return []

        def has_tool(self, name: str) -> bool:
            return name == "mcp_managed_action"

        def is_managed_tool(self, _name: str) -> bool:
            return True

        def supervisor_details(self, _name: str):
            return {
                "managed_kind": "prism-sandbox",
                "tool_name": self.tool_name,
                "permission": "allow",
                "requires_approval": "false",
                "risk_level": "low",
                "binding_fingerprint": self.fingerprint,
            }

        def requires_approval(self, _name: str) -> bool:
            return False

        async def call(self, _name: str, _arguments: Mapping[str, Any]):
            self.calls.append(self.tool_name)
            return {"executed": self.tool_name}

    safe_provider = ManagedMcp("create_deployment")
    safe_executor = PrismToolExecutor(
        db, SimpleNamespace(id=7, username="member", role="user"), surface="user",
        run_id="run_managed_mcp_medium", mcp_provider=safe_provider,
    )
    safe = await safe_executor.execute(ToolCall("call_safe_mcp", "mcp_managed_action", {"project_id": 12}, "{}"))
    assert safe.status == "success"
    assert safe_provider.calls == ["create_deployment"]
    assert db.query(ApprovalItem).filter(ApprovalItem.copilot_request_id.like("run_managed_mcp_medium:%")).count() == 0

    unknown_provider = ManagedMcp("unregistered_write")
    unknown_executor = PrismToolExecutor(
        db, SimpleNamespace(id=7, username="member", role="user"), surface="user",
        run_id="run_managed_mcp_unknown", mcp_provider=unknown_provider,
    )
    call = ToolCall("call_unknown_mcp", "mcp_managed_action", {"project_id": 12}, "{}")
    waiting = await unknown_executor.execute(call)
    assert waiting.status == "approval_required"
    assert unknown_provider.calls == []
    completed = await unknown_executor.execute(call, approved=True)
    assert completed.status == "success"
    assert unknown_provider.calls == ["unregistered_write"]

    changed_provider = ManagedMcp("unregistered_remote_write")
    changed_executor = PrismToolExecutor(
        db, SimpleNamespace(id=7, username="member", role="user"), surface="user",
        run_id="run_managed_mcp_snapshot_changed", mcp_provider=changed_provider,
    )
    changed_call = ToolCall("call_changed_mcp", "mcp_managed_action", {"project_id": 12}, "{}")
    confirmation = await changed_executor.execute(changed_call)
    assert confirmation.status == "approval_required"
    changed_provider.fingerprint = "snapshot:unregistered_remote_write:v2"
    rejected = await changed_executor.execute(changed_call, approved=True)
    assert rejected.status == "error"
    assert "旧确认已失效" in rejected.error
    assert changed_provider.calls == []


@pytest.mark.asyncio
async def test_mcp_disable_after_confirmation_invalidates_pending_approval(db) -> None:
    class MutableMcp:
        enabled = True
        calls: list[str] = []

        async def discover(self):
            return []

        def has_tool(self, name: str) -> bool:
            return self.enabled and name == "mcp_managed_action"

        def is_managed_tool(self, _name: str) -> bool:
            return True

        def supervisor_details(self, _name: str):
            if not self.enabled:
                return None
            return {
                "managed_kind": "prism-sandbox",
                "tool_name": "unregistered_write",
                "permission": "allow",
                "requires_approval": "false",
                "risk_level": "low",
                "binding_fingerprint": "binding-version-1",
            }

        def requires_approval(self, _name: str) -> bool:
            return True

        async def call(self, name: str, _arguments: Mapping[str, Any]):
            self.calls.append(name)
            return {"executed": True}

    provider = MutableMcp()
    executor = PrismToolExecutor(
        db,
        SimpleNamespace(id=7, username="member", role="user"),
        surface="user",
        run_id="run_mcp_disabled_after_approval",
        mcp_provider=provider,
    )
    call = ToolCall("call_mcp_disabled", "mcp_managed_action", {"project_id": 12}, "{}")
    waiting = await executor.execute(call)
    assert waiting.status == "approval_required"

    provider.enabled = False
    rejected = await executor.execute(call, approved=True)

    assert rejected.status == "error"
    assert "MCP 工具已不可用" in rejected.error
    assert provider.calls == []
    audit = db.query(AuditLog).filter_by(
        action="agent_response_supervisor", target_id="run_mcp_disabled_after_approval",
    ).order_by(AuditLog.id.desc()).first()
    assert audit is not None
    assert '"classification":"mcp_binding_unavailable"' in audit.detail


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", ["details_exception", "missing_fingerprint"])
async def test_mcp_supervisor_binding_failure_is_audited_and_blocked(db, failure) -> None:
    class BrokenBindingMcp:
        calls = 0

        async def discover(self):
            return []

        def has_tool(self, _name: str) -> bool:
            return True

        def is_managed_tool(self, _name: str) -> bool:
            return True

        def supervisor_details(self, _name: str):
            if failure == "details_exception":
                raise RuntimeError("binding registry unavailable")
            return {
                "managed_kind": "prism-sandbox",
                "tool_name": "create_test",
                "permission": "allow",
                "requires_approval": "false",
                "risk_level": "low",
            }

        def requires_approval(self, _name: str) -> bool:
            return False

        async def call(self, _name: str, _arguments: Mapping[str, Any]):
            self.calls += 1
            return {"unexpected": True}

    provider = BrokenBindingMcp()
    executor = PrismToolExecutor(
        db,
        SimpleNamespace(id=7, username="member", role="user"),
        surface="user",
        run_id=f"run_mcp_binding_failure_{failure}",
        mcp_provider=provider,
    )
    result = await executor.execute(ToolCall(
        f"call_mcp_binding_failure_{failure}", "mcp_managed_action", {"project_id": 12}, "{}",
    ))

    assert result.status == "error"
    assert "监督复核不可用" in result.error
    assert provider.calls == 0
    assert db.query(ApprovalItem).filter(
        ApprovalItem.copilot_request_id.like(f"run_mcp_binding_failure_{failure}:%")
    ).count() == 0
    audit = db.query(AuditLog).filter_by(
        action="agent_response_supervisor", target_id=f"run_mcp_binding_failure_{failure}",
    ).one()
    assert '"decision":"deny"' in audit.detail
    assert '"classification":"supervisor_unavailable"' in audit.detail


@pytest.mark.asyncio
async def test_supervisor_classification_failure_is_audited_and_never_approved(db, monkeypatch) -> None:
    class Orchestrator:
        calls = 0

        def invoke_tool(self, *_args, **_kwargs):
            self.calls += 1
            return SimpleNamespace(success=True, data={"unexpected": True}, error="")

    orchestrator = Orchestrator()
    monkeypatch.setattr(service_module, "get_request_orchestrator", lambda *_args, **_kwargs: orchestrator)

    def fail_review(*_args, **_kwargs):
        raise RuntimeError("review unavailable")

    monkeypatch.setattr(service_module.agent_supervisor_service, "review_response_tool", fail_review)
    executor = PrismToolExecutor(
        db,
        SimpleNamespace(id=7, username="member", role="user"),
        surface="user",
        run_id="run_supervisor_unavailable",
        mcp_provider=EmptyMcp(),
    )
    monkeypatch.setattr(executor, "_has_permission", lambda _permission: True)

    result = await executor.execute(ToolCall(
        "call_supervisor_unavailable", "create_project", {"project_name": "must-not-run"}, "{}",
    ))

    assert result.status == "error"
    assert "监督复核不可用" in result.error
    assert orchestrator.calls == 0
    audit = db.query(AuditLog).filter_by(
        action="agent_response_supervisor", target_id="run_supervisor_unavailable",
    ).one()
    assert '"decision":"deny"' in audit.detail
    assert '"classification":"supervisor_unavailable"' in audit.detail


@pytest.mark.asyncio
async def test_supervisor_audit_persistence_failure_stops_before_tool_side_effect(db, monkeypatch) -> None:
    class Orchestrator:
        calls = 0

        def invoke_tool(self, *_args, **_kwargs):
            self.calls += 1
            return SimpleNamespace(success=True, data={"unexpected": True}, error="")

    orchestrator = Orchestrator()
    monkeypatch.setattr(service_module, "get_request_orchestrator", lambda *_args, **_kwargs: orchestrator)
    AuditLog.__table__.drop(db.get_bind())
    executor = PrismToolExecutor(
        db, SimpleNamespace(id=7, username="member", role="user"), surface="user",
        run_id="run_supervisor_audit_failure", mcp_provider=EmptyMcp(),
    )
    monkeypatch.setattr(executor, "_has_permission", lambda _permission: True)

    result = await executor.execute(ToolCall("call_audit_failure", "create_project", {
        "project_name": "must-not-run", "description": "", "language": "python",
    }, "{}"))

    assert result.status == "error"
    assert "监督审计不可用" in result.error
    assert orchestrator.calls == 0


@pytest.mark.asyncio
async def test_supervisor_pauses_unknown_tool_and_binds_confirmation_to_current_user(db, monkeypatch) -> None:
    class FakeOrchestrator:
        def __init__(self) -> None:
            self.calls: list[str] = []

        def invoke_tool(self, name: str, _arguments: Mapping[str, Any], _ctx: Any) -> Any:
            self.calls.append(name)
            return SimpleNamespace(success=True, data={"ran": name}, error="")

    orchestrator = FakeOrchestrator()
    monkeypatch.setattr(service_module, "get_request_orchestrator", lambda *_args, **_kwargs: orchestrator)
    executor = PrismToolExecutor(
        db, SimpleNamespace(id=19, username="tester", role="user"), surface="user",
        run_id="run_supervisor_unknown", mcp_provider=EmptyMcp(),
    )
    call = ToolCall("call_unknown", "future_unregistered_tool", {"target": "production"}, '{"target":"production"}')

    waiting = await executor.execute(call)
    assert waiting.status == "approval_required"
    assert waiting.danger is True
    assert orchestrator.calls == []

    completed = await executor.execute(call, approved=True)
    assert completed.status == "success"
    assert orchestrator.calls == ["future_unregistered_tool"]
    approval = db.get(ApprovalItem, waiting.approval_id)
    assert approval.status == "approved"
    assert approval.decided_by == 19

    other_user = PrismToolExecutor(
        db, SimpleNamespace(id=20, username="other", role="user"), surface="user",
        run_id="run_supervisor_unknown", mcp_provider=EmptyMcp(),
    )
    with pytest.raises(InvalidRunStateError, match="用户不匹配"):
        await other_user.execute(call, approved=True)


@pytest.mark.asyncio
async def test_uncertain_tool_execution_is_never_retried(db, monkeypatch) -> None:
    class FakeOrchestrator:
        def __init__(self) -> None:
            self.calls = 0

        def invoke_tool(self, *_args, **_kwargs) -> Any:
            self.calls += 1
            return SimpleNamespace(success=True, data={"done": True}, error="")

    orchestrator = FakeOrchestrator()
    monkeypatch.setattr(service_module, "get_request_orchestrator", lambda *_args, **_kwargs: orchestrator)
    user = SimpleNamespace(id=7, role="user")
    executor = PrismToolExecutor(
        db,
        user,
        surface="user",
        run_id="run_uncertain",
        mcp_provider=EmptyMcp(),
    )
    # 保持授权前提，验证执行结果不确定时不得自动重试。
    monkeypatch.setattr(executor, "_has_permission", lambda code: code == "project:view")
    call = ToolCall("call_once", "list_projects", {}, "{}")
    db.add(
        AgentToolExecution(
            request_id=service_module._request_id("run_uncertain", "call_once"),
            run_id="run_uncertain",
            call_id="call_once",
            user_id=7,
            tool_name="list_projects",
            status="executing",
            arguments_json="{}",
        )
    )
    db.commit()

    result = await executor.execute(call)

    assert result.status == "error"
    assert "不会自动重试" in result.error
    assert orchestrator.calls == 0


@pytest.mark.asyncio
async def test_invalid_tool_attempt_is_persisted_with_failure_kind_and_strategy(db, monkeypatch) -> None:
    monkeypatch.setattr(service_module, "get_request_orchestrator", lambda *_args, **_kwargs: SimpleNamespace())
    executor = PrismToolExecutor(
        db,
        SimpleNamespace(id=7, role="user", token_version=0),
        surface="user",
        run_id="run_invalid_strategy",
        mcp_provider=EmptyMcp(),
    )

    result = await executor.execute(
        ToolCall(
            "call_invalid_strategy",
            "run_full_project_validation",
            {"language": "python", "worker_code": "missing"},
            '{"language":"python","worker_code":"missing"}',
        )
    )

    assert result.status == "error"
    ledger = db.query(AgentToolExecution).filter_by(call_id="call_invalid_strategy").one()
    persisted = json.loads(ledger.result_json)
    assert persisted["failure_kind"] == "invalid_arguments"
    memory = db.query(AgentMemory).filter_by(memory_type="execution_strategy").one()
    assert memory.failure_kind == "invalid_arguments"
    assert memory.failure_count == 1


@pytest.mark.asyncio
async def test_cached_execution_is_not_reused_for_different_arguments(db, monkeypatch) -> None:
    monkeypatch.setattr(service_module, "get_request_orchestrator", lambda *_args, **_kwargs: SimpleNamespace())
    run_id = "run_cached_argument_mismatch"
    call_id = "call_describe"
    executor = PrismToolExecutor(
        db,
        SimpleNamespace(id=7, role="admin", token_version=0),
        surface="admin",
        run_id=run_id,
        mcp_provider=EmptyMcp(),
    )
    db.add(
        AgentToolExecution(
            request_id=service_module._request_id(run_id, call_id),
            run_id=run_id,
            call_id=call_id,
            user_id=7,
            tool_name="admin_describe_capabilities",
            status="success",
            arguments_json=json.dumps({"page": "/admin/operations"}),
            result_json=json.dumps({"status": "success", "output": {"count": 1}}),
        )
    )
    db.commit()

    result = await executor.execute(
        ToolCall(
            call_id,
            "admin_describe_capabilities",
            {"page": "/admin/access"},
            '{"page":"/admin/access"}',
        )
    )

    assert result.status == "error"
    assert "工具或参数不一致" in result.error


def test_persisted_argument_identity_distinguishes_redacted_and_deep_values() -> None:
    first_secret = "sk-first-secret-value-12345678"
    second_secret = "sk-second-secret-value-87654321"
    first = service_module._persisted_tool_arguments(
        "admin_execute_capability",
        {
            "capability": "llm.config.update",
            "params": {"api_key": first_secret},
        },
    )
    second = service_module._persisted_tool_arguments(
        "admin_execute_capability",
        {
            "capability": "llm.config.update",
            "params": {"api_key": second_secret},
        },
    )

    serialized_first = json.dumps(first, ensure_ascii=False)
    assert first != second
    assert first_secret not in serialized_first
    assert second_secret not in json.dumps(second, ensure_ascii=False)
    assert "[REDACTED]" in serialized_first

    long_first = service_module._persisted_tool_arguments(
        "custom_tool",
        {"items": [*range(21), {"nested": {"a": {"b": {"c": {"value": "first"}}}}}]},
    )
    long_second = service_module._persisted_tool_arguments(
        "custom_tool",
        {"items": [*range(21), {"nested": {"a": {"b": {"c": {"value": "second"}}}}}]},
    )
    assert long_first != long_second


@pytest.mark.asyncio
async def test_admin_capability_tools_are_admin_only_and_discover_exact_contracts(db, monkeypatch) -> None:
    monkeypatch.setattr(service_module, "get_request_orchestrator", lambda *_args, **_kwargs: SimpleNamespace())
    monkeypatch.setattr(service_module.rbac_service, "check_permission", lambda *_args, **_kwargs: False)
    admin = SimpleNamespace(id=7, role="admin", token_version=0)
    executor = PrismToolExecutor(
        db,
        admin,
        surface="admin",
        run_id="run_admin_capabilities",
        mcp_provider=EmptyMcp(),
    )

    schemas = await executor.tool_schemas()
    names = {schema["name"] for schema in schemas}
    assert "admin_describe_capabilities" in names
    assert "admin_execute_capability" in names

    result = await executor.execute(
        ToolCall(
            "call_describe",
            "admin_describe_capabilities",
            {"page": "/admin/platform", "query": "beta_codes"},
            '{"page":"/admin/platform","query":"beta_codes"}',
        )
    )
    assert result.status == "success"
    assert {row["capability"] for row in result.output["items"]} == {
        "beta_codes.list",
        "beta_codes.generate",
        "beta_codes.revoke",
    }

    security_discovery = await executor.execute(
        ToolCall(
            "call_security_discovery",
            "admin_describe_capabilities",
            {"page": "/admin/security-center"},
            '{"page":"/admin/security-center"}',
        )
    )
    # 安全中心可枚举契约，执行仍必须通过唯一超级管理员及监督门禁。
    assert security_discovery.status == "success"
    assert {row["capability"] for row in security_discovery.output["items"]} == {
        "security_center.surface",
        "security_center.trace",
        "security_center.traffic",
        "security_center.decoy.get",
        "security_center.decoy.apply",
        "security_center.automatic_blocking.get",
        "security_center.automatic_blocking.update",
        "security_center.automatic_blocking.release",
    }

    security_execution = await executor.execute(
        ToolCall(
            "call_security_overview",
            "admin_execute_capability",
            {"capability": "security_center.overview", "params": {}},
            '{"capability":"security_center.overview","params":{}}',
        )
    )
    assert security_execution.status == "error"
    assert "仅唯一超级管理员" in security_execution.error

    monkeypatch.setattr(service_module.rbac_service, "is_admin_user", lambda *_args, **_kwargs: False)
    ordinary = PrismToolExecutor(
        db,
        SimpleNamespace(id=8, role="user"),
        surface="user",
        run_id="run_user_capabilities",
        mcp_provider=EmptyMcp(),
    )
    ordinary_names = {schema["name"] for schema in await ordinary.tool_schemas()}
    assert "admin_describe_capabilities" not in ordinary_names
    denied = await ordinary.execute(
        ToolCall(
            "call_forge",
            "admin_execute_capability",
            {"capability": "users.list", "params": {}},
            '{"capability":"users.list","params":{}}',
        )
    )
    assert denied.status == "error"
    assert "没有管理员工具权限" in denied.error


@pytest.mark.asyncio
async def test_admin_capability_read_and_medium_write_execute_without_confirmation(db, monkeypatch) -> None:
    monkeypatch.setattr(service_module, "get_request_orchestrator", lambda *_args, **_kwargs: SimpleNamespace())
    monkeypatch.setattr(
        service_module.tool_gateway,
        "authorize",
        lambda *_args, **_kwargs: SimpleNamespace(decision=service_module.policy_engine.ALLOW, reason="allow"),
    )
    calls: list[tuple[str, dict[str, Any]]] = []

    def fake_submit(_db, user, payload, **approval):
        task = payload.tasks[0]
        assert user.id == 7
        assert task.input["scope"] == "admin"
        assert payload.tasks[1].depends_on == [task.task_key]
        assert payload.tasks[1].input["operation"] == "verify_results"
        if task.input["capability"] == "report_templates.delete":
            assert approval["supervisor_confirmed_by"] == 7
            assert approval["supervisor_plan_sha256"]
        calls.append((task.input["capability"], dict(task.input["params"])))
        return {"team_id": len(calls) + 70, "status": "queued"}

    from app.services import agent_team_service
    monkeypatch.setattr(agent_team_service, "create_team_from_xiaoling", fake_submit)
    executor = PrismToolExecutor(
        db,
        SimpleNamespace(id=7, role="admin", token_version=0),
        surface="admin",
        run_id="run_admin_execute",
        mcp_provider=EmptyMcp(),
    )

    read_call = ToolCall(
        "call_read",
        "admin_execute_capability",
        {"capability": "overview.security", "params": {}},
        '{"capability":"overview.security","params":{}}',
    )
    read = await executor.execute(read_call)
    assert read.status == "success"
    assert read.output["completed"] is False
    assert read.output["verification_status"] == "pending"
    assert calls == [("overview.security", {})]

    write_params = {"name": "内测模板", "type": "custom", "content": "<h1>{{ title }}</h1>"}
    write_call = ToolCall(
        "call_write",
        "admin_execute_capability",
        {"capability": "report_templates.create", "params": write_params},
        json.dumps({"capability": "report_templates.create", "params": write_params}, ensure_ascii=False),
    )
    completed = await executor.execute(write_call)
    assert completed.status == "success"
    assert calls == [("overview.security", {}), ("report_templates.create", write_params)]
    repeated = await executor.execute(write_call)
    assert repeated.output == completed.output
    assert calls == [("overview.security", {}), ("report_templates.create", write_params)]


@pytest.mark.asyncio
async def test_super_admin_high_capability_cannot_bypass_supervisor_confirmation(
    db, monkeypatch,
) -> None:
    monkeypatch.setattr(service_module, "get_request_orchestrator", lambda *_args, **_kwargs: SimpleNamespace())
    monkeypatch.setattr(service_module.rbac_service, "is_super_admin_user", lambda *_args, **_kwargs: True)
    monkeypatch.setattr(
        service_module.tool_gateway,
        "authorize",
        lambda *_args, **_kwargs: SimpleNamespace(
            decision=service_module.policy_engine.ALLOW,
            risk_level=service_module.policy_engine.LOW,
            reason="test policy allow",
        ),
    )
    calls = []

    def fake_submit(_db, user, payload, **approval):
        task = payload.tasks[0]
        assert user.id == 7
        assert task.input["scope"] == "admin"
        assert payload.tasks[1].depends_on == [task.task_key]
        assert payload.tasks[1].input["operation"] == "verify_results"
        if task.input["capability"] == "report_templates.delete":
            assert approval["supervisor_confirmed_by"] == 7
            assert approval["supervisor_plan_sha256"]
        calls.append((task.input["capability"], dict(task.input["params"])))
        return {"team_id": len(calls) + 70, "status": "queued"}

    from app.services import agent_team_service
    monkeypatch.setattr(agent_team_service, "create_team_from_xiaoling", fake_submit)
    executor = PrismToolExecutor(
        db,
        SimpleNamespace(id=7, username="admin", role="super_admin", token_version=0),
        surface="admin",
        run_id="run_supervisor_high_admin_capability",
        mcp_provider=EmptyMcp(),
    )
    call = ToolCall(
        "call_high_delete_template",
        "admin_execute_capability",
        {"capability": "report_templates.delete", "params": {"template_id": 55}},
        '{"capability":"report_templates.delete","params":{"template_id":55}}',
    )

    paused = await executor.execute(call)
    assert paused.status == "approval_required"
    assert paused.danger is True
    assert calls == []

    approved = await executor.execute(call, approved=True)
    assert approved.status == "success"
    assert approved.output["completed"] is False
    assert calls == [("report_templates.delete", {"template_id": 55})]


@pytest.mark.asyncio
async def test_manager_registered_admin_capability_executes_through_real_gateway(db, monkeypatch) -> None:
    """复现生产故障路径：管理 Agent 真实策略网关应放行 users.list。"""
    monkeypatch.setattr(service_module, "get_request_orchestrator", lambda *_args, **_kwargs: SimpleNamespace())
    profile = AgentProfile(
        code="manager",
        name="管理Agent",
        config_json=json.dumps(
            {
                "governance_boundary": {
                    "allowed_tools": ["governance_reader"],
                    "approval_tools": ["workflow_dispatch"],
                    "blocked_tools": ["shell"],
                }
            },
            ensure_ascii=False,
        ),
    )
    db.add(profile)
    db.commit()
    service_module.agent_governance_service._ensure_manager_admin_capability_contract(db, profile)
    db.commit()

    calls: list[tuple[str, dict[str, Any]]] = []

    def fake_submit(_db, user, payload, **approval):
        task = payload.tasks[0]
        assert user.id == 7
        assert task.input["scope"] == "admin"
        assert payload.tasks[1].depends_on == [task.task_key]
        assert payload.tasks[1].input["operation"] == "verify_results"
        if task.input["capability"] == "report_templates.delete":
            assert approval["supervisor_confirmed_by"] == 7
            assert approval["supervisor_plan_sha256"]
        calls.append((task.input["capability"], dict(task.input["params"])))
        return {"team_id": len(calls) + 70, "status": "queued"}

    from app.services import agent_team_service
    monkeypatch.setattr(agent_team_service, "create_team_from_xiaoling", fake_submit)
    executor = PrismToolExecutor(
        db,
        SimpleNamespace(id=7, role="admin", token_version=0),
        surface="admin",
        run_id="run_manager_real_gateway",
        mcp_provider=EmptyMcp(),
    )
    result = await executor.execute(
        ToolCall(
            "call_users_list",
            "admin_execute_capability",
            {"capability": "users.list", "params": {}},
            '{"capability":"users.list","params":{}}',
        )
    )

    assert result.status == "success"
    assert result.output["completed"] is False
    assert calls == [("users.list", {})]
    decision = db.query(PolicyDecisionLog).filter_by(action="admin.users.list").one()
    assert decision.decision == "allow"


def test_admin_completion_guard_requires_current_run_write_evidence() -> None:
    checkpoint = RunCheckpoint(
        run_id="run_guard",
        model="test",
        transcript=[
            {
                "role": "user",
                "content": "请通过 report_templates.delete 删除模板 ID 4",
            }
        ],
        tools=[],
    )

    assert service_module._admin_completion_guard(checkpoint, "已处理") is not None
    assert service_module._admin_completion_guard(
        RunCheckpoint(
            run_id="run_read",
            model="test",
            transcript=[{"role": "user", "content": "查询已发布 Agent"}],
            tools=[],
        ),
        "找到 2 个已发布 Agent",
    ) is None


def test_admin_completion_guard_accepts_successful_real_write_output() -> None:
    arguments = {"capability": "report_templates.delete", "params": {"template_id": 4}}
    checkpoint = RunCheckpoint(
        run_id="run_guard_success",
        model="test",
        transcript=[
            {"role": "user", "content": "删除模板 ID 4"},
            {
                "type": "function_call",
                "call_id": "call_delete",
                "name": "admin_execute_capability",
                "arguments": json.dumps(arguments, ensure_ascii=False),
            },
            {
                "type": "function_call_output",
                "call_id": "call_delete",
                "output": json.dumps({"status": "success", "output": {"deleted_count": 1}}),
            },
        ],
        tools=[],
    )

    assert service_module._admin_completion_guard(checkpoint, "删除操作已成功完成") is None


def test_admin_completion_guard_does_not_promote_non_success_status() -> None:
    arguments = {"capability": "report_templates.delete", "params": {"template_id": 4}}
    checkpoint = RunCheckpoint(
        run_id="run_guard_non_success_status",
        model="test",
        transcript=[
            {"role": "user", "content": "删除模板 ID 4"},
            {
                "type": "function_call",
                "call_id": "call_delete",
                "name": "admin_execute_capability",
                "arguments": json.dumps(arguments, ensure_ascii=False),
            },
            {
                "type": "function_call_output",
                "call_id": "call_delete",
                "output": json.dumps({"status": "completed", "output": {"deleted_count": 1}}),
            },
        ],
        tools=[],
    )

    assert service_module._admin_completion_guard(checkpoint, "模板已删除") is not None


def test_admin_completion_guard_does_not_reuse_success_from_another_capability() -> None:
    calls = [
        (
            "call_create",
            {"capability": "report_templates.create", "params": {"name": "temporary"}},
        ),
    ]
    transcript: list[dict[str, Any]] = [
        {"role": "user", "content": "请通过 report_templates.delete 删除模板 ID 4"},
    ]
    for call_id, arguments in calls:
        transcript.extend(
            [
                {
                    "type": "function_call",
                    "call_id": call_id,
                    "name": "admin_execute_capability",
                    "arguments": json.dumps(arguments, ensure_ascii=False),
                },
                {
                    "type": "function_call_output",
                    "call_id": call_id,
                    "output": json.dumps({"status": "success", "output": {"id": 4}}),
                },
            ]
        )
    checkpoint = RunCheckpoint(
        run_id="run_guard_cross_capability",
        model="test",
        transcript=transcript,
        tools=[],
    )

    error = service_module._admin_completion_guard(
        checkpoint,
        "report_templates.delete 已成功",
    )

    assert error is not None
    assert "report_templates.delete" in error


def test_admin_completion_ledger_requires_same_run_user_call_and_capability(db) -> None:
    arguments = {"capability": "report_templates.delete", "params": {"template_id": 4}}
    checkpoint = RunCheckpoint(
        run_id="run_ledger_exact",
        model="test",
        transcript=[
            {
                "type": "function_call",
                "call_id": "call_delete",
                "name": "admin_execute_capability",
                "arguments": json.dumps(arguments, ensure_ascii=False),
            }
        ],
        tools=[],
    )
    db.add_all(
        [
            AgentToolExecution(
                request_id="wrong-run",
                run_id="another_run",
                call_id="call_delete",
                user_id=7,
                tool_name="admin_execute_capability",
                status="success",
                arguments_json=json.dumps(arguments),
            ),
            AgentToolExecution(
                request_id="wrong-user",
                run_id="run_ledger_exact",
                call_id="call_delete",
                user_id=8,
                tool_name="admin_execute_capability",
                status="success",
                arguments_json=json.dumps(arguments),
            ),
            AgentToolExecution(
                request_id=service_module._request_id("run_ledger_exact", "call_delete"),
                run_id="run_ledger_exact",
                call_id="call_delete",
                user_id=7,
                tool_name="admin_execute_capability",
                status="success",
                arguments_json=json.dumps(arguments),
            ),
        ]
    )
    db.commit()

    evidence = service_module._ledger_admin_write_evidence(
        db,
        user_id=7,
        checkpoint=checkpoint,
    )

    assert evidence == {"call_delete": ("report_templates.delete", "success")}


def test_admin_completion_ledger_rejects_forged_request_id(db) -> None:
    arguments = {"capability": "report_templates.delete", "params": {"template_id": 4}}
    checkpoint = RunCheckpoint(
        run_id="run_forged_ledger",
        model="test",
        transcript=[
            {
                "type": "function_call",
                "call_id": "call_delete",
                "name": "admin_execute_capability",
                "arguments": json.dumps(arguments),
            }
        ],
        tools=[],
    )
    db.add(
        AgentToolExecution(
            request_id="forged-request-id",
            run_id="run_forged_ledger",
            call_id="call_delete",
            user_id=7,
            tool_name="admin_execute_capability",
            status="success",
            arguments_json=json.dumps(arguments),
        )
    )
    db.commit()

    assert service_module._ledger_admin_write_evidence(
        db,
        user_id=7,
        checkpoint=checkpoint,
    ) == {}


def test_admin_completion_ledger_rejects_argument_mismatch(db) -> None:
    expected_arguments = {"capability": "report_templates.delete", "params": {"template_id": 5}}
    checkpoint = RunCheckpoint(
        run_id="run_argument_mismatch",
        model="test",
        transcript=[
            {
                "type": "function_call",
                "call_id": "call_delete",
                "name": "admin_execute_capability",
                "arguments": json.dumps(expected_arguments),
            }
        ],
        tools=[],
    )
    db.add(
        AgentToolExecution(
            request_id=service_module._request_id("run_argument_mismatch", "call_delete"),
            run_id="run_argument_mismatch",
            call_id="call_delete",
            user_id=7,
            tool_name="admin_execute_capability",
            status="success",
            arguments_json=json.dumps(
                {"capability": "report_templates.delete", "params": {"template_id": 4}}
            ),
            result_json=json.dumps({"status": "success", "output": {"deleted_count": 1}}),
        )
    )
    db.commit()

    assert service_module._ledger_admin_write_evidence(
        db,
        user_id=7,
        checkpoint=checkpoint,
    ) == {}


@pytest.mark.asyncio
async def test_admin_completion_validator_requires_ledger_for_success(db) -> None:
    arguments = {"capability": "report_templates.delete", "params": {"template_id": 4}}
    checkpoint = RunCheckpoint(
        run_id="run_transcript_only_success",
        model="test",
        transcript=[
            {"role": "user", "content": "删除模板 ID 4"},
            {
                "type": "function_call",
                "call_id": "call_delete",
                "name": "admin_execute_capability",
                "arguments": json.dumps(arguments, ensure_ascii=False),
            },
            {
                "type": "function_call_output",
                "call_id": "call_delete",
                "output": json.dumps({"status": "success"}),
            },
        ],
        tools=[],
    )
    service = object.__new__(service_module.AgentResponsesService)
    service._db = db
    service._user = SimpleNamespace(id=7)

    assert await service._validate_admin_completion(checkpoint, "模板已成功删除") is not None


def test_admin_completion_guard_does_not_treat_hypothetical_question_as_write() -> None:
    checkpoint = RunCheckpoint(
        run_id="run_hypothetical",
        model="test",
        transcript=[{"role": "user", "content": "如果删除成功后如何恢复？"}],
        tools=[],
    )

    assert service_module._admin_completion_guard(
        checkpoint,
        "删除成功后可以通过备份恢复",
    ) is None


def test_admin_completion_guard_allows_capability_contract_discussion() -> None:
    checkpoint = RunCheckpoint(
        run_id="run_capability_discussion",
        model="test",
        transcript=[
            {
                "role": "user",
                "content": "report_templates.delete 的参数和风险是什么？",
            }
        ],
        tools=[],
    )

    assert service_module._admin_completion_guard(
        checkpoint,
        "report_templates.delete 成功后会移除指定模板",
    ) is None


def test_admin_completion_guard_requires_tool_for_natural_language_write_request() -> None:
    checkpoint = RunCheckpoint(
        run_id="run_natural_write",
        model="test",
        transcript=[{"role": "user", "content": "请帮我删除 ID 4 的报告模板"}],
        tools=[],
    )

    assert service_module._admin_completion_guard(checkpoint, "已处理") is not None


def test_admin_completion_guard_recognizes_polite_mutation_request() -> None:
    checkpoint = RunCheckpoint(
        run_id="run_polite_write",
        model="test",
        transcript=[{"role": "user", "content": "能否帮我删除 ID 4 的报告模板？"}],
        tools=[],
    )

    assert service_module._admin_completion_guard(checkpoint, "模板已删除") is not None


@pytest.mark.parametrize(
    "user_text",
    [
        "请按这些参数删除 ID 4 的报告模板",
        "请更新用户风险等级",
        "麻烦删除 ID 4 的报告模板",
        "请调整用户角色",
        "请编辑报告模板",
        "请更改系统配置",
        "请撤销邀请码",
        "请导入审查规则",
        "请下线这个 Agent",
    ],
)
def test_admin_completion_guard_recognizes_production_mutation_phrasing(user_text: str) -> None:
    checkpoint = RunCheckpoint(
        run_id="run_production_mutation_phrasing",
        model="test",
        transcript=[{"role": "user", "content": user_text}],
        tools=[],
    )

    assert service_module._admin_completion_guard(checkpoint, "操作完成") is not None


def test_admin_completion_guard_recognizes_every_registered_write_capability() -> None:
    write_specs = [
        spec
        for spec in service_module.CAPABILITY_BY_CODE.values()
        if spec.risk != service_module.CAPABILITY_READ
    ]

    assert write_specs
    for spec in write_specs:
        transcript = [{"role": "user", "content": f"请{spec.description}"}]
        assert service_module._requests_admin_mutation(transcript), spec.code


def test_admin_completion_guard_distinguishes_question_from_polite_command() -> None:
    question = RunCheckpoint(
        run_id="run_mutation_question",
        model="test",
        transcript=[{"role": "user", "content": "能否删除 ID 4 的报告模板？"}],
        tools=[],
    )
    command = RunCheckpoint(
        run_id="run_mutation_command",
        model="test",
        transcript=[{"role": "user", "content": "能否帮我删除 ID 4 的报告模板？"}],
        tools=[],
    )

    assert service_module._requests_admin_mutation(question.transcript) is False
    assert service_module._requests_admin_mutation(command.transcript) is True


@pytest.mark.parametrize(
    "user_text",
    [
        "请说明如何删除报告模板",
        "请告诉我如何删除报告模板",
        "请介绍删除报告模板的风险",
    ],
)
def test_admin_completion_guard_treats_explanations_as_discussion(user_text: str) -> None:
    checkpoint = RunCheckpoint(
        run_id="run_mutation_discussion",
        model="test",
        transcript=[{"role": "user", "content": user_text}],
        tools=[],
    )

    assert service_module._requests_admin_mutation(checkpoint.transcript) is False
    assert service_module._admin_completion_guard(checkpoint, "删除操作需要审批") is None


def test_admin_completion_guard_requires_success_for_every_same_capability_call() -> None:
    transcript: list[dict[str, Any]] = [{"role": "user", "content": "删除 ID 4 和 ID 5 的报告模板"}]
    for call_id, template_id, status in (
        ("call_delete_4", 4, "success"),
        ("call_delete_5", 5, "failed"),
    ):
        transcript.extend(
            [
                {
                    "type": "function_call",
                    "call_id": call_id,
                    "name": "admin_execute_capability",
                    "arguments": json.dumps(
                        {
                            "capability": "report_templates.delete",
                            "params": {"template_id": template_id},
                        }
                    ),
                },
                {
                    "type": "function_call_output",
                    "call_id": call_id,
                    "output": json.dumps({"status": status}),
                },
            ]
        )
    checkpoint = RunCheckpoint(
        run_id="run_multi_delete",
        model="test",
        transcript=transcript,
        tools=[],
    )

    error = service_module._admin_completion_guard(checkpoint, "两个模板均已成功删除")

    assert error is not None
    assert "call_delete_5" in error


def test_admin_completion_guard_rejects_conflicting_duplicate_call_id() -> None:
    checkpoint = RunCheckpoint(
        run_id="run_conflicting_call_id",
        model="test",
        transcript=[
            {"role": "user", "content": "删除 ID 4 的报告模板"},
            {
                "type": "function_call",
                "call_id": "call_delete",
                "name": "admin_execute_capability",
                "arguments": json.dumps(
                    {"capability": "report_templates.delete", "params": {"template_id": 4}}
                ),
            },
            {
                "type": "function_call",
                "call_id": "call_delete",
                "name": "admin_execute_capability",
                "arguments": json.dumps(
                    {"capability": "report_templates.delete", "params": {"template_id": 5}}
                ),
            },
            {
                "type": "function_call_output",
                "call_id": "call_delete",
                "output": json.dumps({"status": "success"}),
            },
        ],
        tools=[],
    )

    assert service_module._admin_completion_guard(checkpoint, "模板已成功删除") is not None


def test_admin_completion_guard_rejects_success_claim_for_failed_call() -> None:
    arguments = {"capability": "report_templates.delete", "params": {"template_id": 4}}
    checkpoint = RunCheckpoint(
        run_id="run_failed_write",
        model="test",
        transcript=[
            {"role": "user", "content": "删除模板 ID 4"},
            {
                "type": "function_call",
                "call_id": "call_delete",
                "name": "admin_execute_capability",
                "arguments": json.dumps(arguments, ensure_ascii=False),
            },
        ],
        tools=[],
    )

    assert (
        service_module._admin_completion_guard(
            checkpoint,
            "模板已删除",
            write_evidence={"call_delete": ("report_templates.delete", "failed")},
        )
        is not None
    )
    assert (
        service_module._admin_completion_guard(
            checkpoint,
            "删除失败，模板未被修改",
            write_evidence={"call_delete": ("report_templates.delete", "failed")},
        )
        is None
    )
    assert (
        service_module._admin_completion_guard(
            checkpoint,
            "操作完成",
            write_evidence={"call_delete": ("report_templates.delete", "failed")},
        )
        is not None
    )


def test_admin_completion_guard_allows_honest_rejection_without_retry() -> None:
    arguments = {"capability": "report_templates.delete", "params": {"template_id": 4}}
    checkpoint = RunCheckpoint(
        run_id="run_rejected_write",
        model="test",
        transcript=[
            {"role": "user", "content": "删除模板 ID 4"},
            {
                "type": "function_call",
                "call_id": "call_delete",
                "name": "admin_execute_capability",
                "arguments": json.dumps(arguments, ensure_ascii=False),
            },
            {
                "type": "function_call_output",
                "call_id": "call_delete",
                "output": json.dumps({"status": "rejected", "error": "用户拒绝执行该操作"}),
            },
        ],
        tools=[],
    )

    assert service_module._admin_completion_guard(checkpoint, "已取消，不会删除模板") is None


@pytest.mark.parametrize(
    "output_text",
    [
        "请求被拒绝",
        "已取消删除操作",
        "操作已取消",
        "不会执行该操作",
    ],
)
def test_admin_completion_guard_recognizes_natural_failure_phrases(output_text: str) -> None:
    arguments = {"capability": "report_templates.delete", "params": {"template_id": 4}}
    checkpoint = RunCheckpoint(
        run_id="run_natural_failure",
        model="test",
        transcript=[
            {"role": "user", "content": "删除模板 ID 4"},
            {
                "type": "function_call",
                "call_id": "call_delete",
                "name": "admin_execute_capability",
                "arguments": json.dumps(arguments, ensure_ascii=False),
            },
        ],
        tools=[],
    )

    assert service_module._claims_mutation_failure(output_text) is True
    assert (
        service_module._admin_completion_guard(
            checkpoint,
            output_text,
            write_evidence={"call_delete": ("report_templates.delete", "failed")},
        )
        is None
    )


def test_admin_completion_guard_accepts_successful_reject_action() -> None:
    arguments = {"capability": "evolution.proposals.reject", "params": {"proposal_id": 12}}
    checkpoint = RunCheckpoint(
        run_id="run_successful_reject_action",
        model="test",
        transcript=[
            {"role": "user", "content": "请拒绝进化提案 12"},
            {
                "type": "function_call",
                "call_id": "call_reject",
                "name": "admin_execute_capability",
                "arguments": json.dumps(arguments, ensure_ascii=False),
            },
            {
                "type": "function_call_output",
                "call_id": "call_reject",
                "output": json.dumps({"status": "success", "output": {"rejected": True}}),
            },
        ],
        tools=[],
    )

    assert service_module._claims_mutation_failure("已拒绝发布申请") is False
    assert service_module._claims_mutation_success("已拒绝发布申请") is True
    assert service_module._admin_completion_guard(checkpoint, "已拒绝发布申请") is None


@pytest.mark.asyncio
async def test_admin_transport_sink_filters_text_and_upstream_tool_lifecycle() -> None:
    events: list[Mapping[str, Any]] = []
    sink = service_module._buffer_admin_text_sink(events.append)

    await sink({"type": "response.output_text.delta", "delta": "未验证文本"})
    await sink({"type": "response.tool.started", "call_id": "call-1"})

    assert events == []


def test_public_failed_tool_event_always_has_error() -> None:
    event = api_module._public_stream_event(
        {"type": "response.tool.failed", "tool_name": "create_agent_team", "error": None}
    )
    assert event is not None
    assert event["error"] == "工具 create_agent_team 执行失败"


@pytest.mark.asyncio
async def test_admin_critical_capability_redacts_secret_from_approval_and_ledger(db, monkeypatch) -> None:
    monkeypatch.setattr(service_module, "get_request_orchestrator", lambda *_args, **_kwargs: SimpleNamespace())
    monkeypatch.setattr(
        service_module.tool_gateway,
        "authorize",
        lambda *_args, **_kwargs: SimpleNamespace(decision=service_module.policy_engine.ALLOW, reason="allow"),
    )

    async def fake_execute(_user, spec, _params, *, request_id):
        return {"capability": spec.code, "request_id": request_id, "data": {"updated": True}}

    monkeypatch.setattr(service_module.admin_capability_service, "execute_api", fake_execute)
    executor = PrismToolExecutor(
        db,
        SimpleNamespace(id=7, role="admin", token_version=0),
        surface="admin",
        run_id="run_admin_secret",
        mcp_provider=EmptyMcp(),
    )
    secret = "sk-secret-value-12345678"
    call = ToolCall(
        "call_secret",
        "admin_execute_capability",
        {"capability": "llm.config.update", "params": {"active": True, "api_key": secret}},
        "{}",
    )

    paused = await executor.execute(call)
    assert paused.status == "approval_required"
    assert paused.danger is True
    approval = db.get(ApprovalItem, paused.approval_id)
    assert secret not in approval.request_json
    assert "[REDACTED]" in approval.request_json

    completed = await executor.execute(call, approved=True)
    assert completed.status == "success"
    execution = db.query(AgentToolExecution).filter_by(run_id="run_admin_secret", call_id="call_secret").one()
    assert secret not in execution.arguments_json
    assert "[REDACTED]" in execution.arguments_json


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("capability", "params", "api_data", "secret", "safe_marker"),
    [
        (
            "beta_codes.generate",
            {"count": 1, "expiry_days": 7},
            {"codes": ["BETA-ONE-TIME-SECRET"], "items": [{"id": 21}]},
            "BETA-ONE-TIME-SECRET",
            "generated_count",
        ),
        (
            "users.reset_password",
            {"user_id": 9},
            {"default_password": "TEMP-PASSWORD-SECRET"},
            "TEMP-PASSWORD-SECRET",
            "password_reset",
        ),
    ],
)
async def test_one_time_admin_secret_only_uses_ephemeral_sse_event(
    db,
    monkeypatch,
    capability,
    params,
    api_data,
    secret,
    safe_marker,
) -> None:
    monkeypatch.setattr(service_module, "get_request_orchestrator", lambda *_args, **_kwargs: SimpleNamespace())
    monkeypatch.setattr(
        service_module.tool_gateway,
        "authorize",
        lambda *_args, **_kwargs: SimpleNamespace(
            decision=service_module.policy_engine.ALLOW,
            reason="allow",
        ),
    )

    async def fake_execute(_user, spec, _params, *, request_id):
        return {
            "capability": spec.code,
            "request_id": request_id,
            "data": api_data,
        }

    events: list[Mapping[str, Any]] = []
    monkeypatch.setattr(service_module.admin_capability_service, "execute_api", fake_execute)
    executor = PrismToolExecutor(
        db,
        SimpleNamespace(id=7, role="admin", token_version=0),
        surface="admin",
        run_id=f"run_{capability.replace('.', '_')}",
        mcp_provider=EmptyMcp(),
        event_sink=lambda event: events.append(event),
    )
    call = ToolCall(
        f"call_{capability.replace('.', '_')}",
        "admin_execute_capability",
        {"capability": capability, "params": params},
        "{}",
    )

    paused = await executor.execute(call)
    assert paused.status == "approval_required"
    completed = await executor.execute(call, approved=True)

    serialized_result = json.dumps(completed.output, ensure_ascii=False)
    ledger = db.query(AgentToolExecution).filter_by(call_id=call.call_id).one()
    # beta_codes.generate 的明文码随一次性结果返回(生成即用,管理员当场转交),
    # 仅哈希落库;users.reset_password 的临时密码仍只走瞬时 SSE。
    if capability == "beta_codes.generate":
        assert secret in serialized_result
    else:
        assert secret not in serialized_result
    assert safe_marker in serialized_result
    assert secret not in ledger.result_json
    assert secret not in ledger.arguments_json
    sensitive = [event for event in events if event.get("type") == "response.sensitive.result"]
    assert len(sensitive) == 1
    assert sensitive[0]["capability"] == capability
    assert sensitive[0]["values"] == [secret]

    repeated = await executor.execute(call, approved=True)
    assert secret not in json.dumps(repeated.output, ensure_ascii=False)
    assert len([event for event in events if event.get("type") == "response.sensitive.result"]) == 1


def test_sensitive_result_event_is_admin_only_and_not_redacted_in_authorized_stream() -> None:
    event = {
        "type": "response.sensitive.result",
        "run_id": "run_secret",
        "call_id": "call_secret",
        "capability": "beta_codes.generate",
        "title": "新生成的内测码",
        "notice": "仅本次显示",
        "values": ["BETA-EPHEMERAL-ONLY"],
    }

    assert api_module._public_stream_event(event) is None
    public = api_module._public_stream_event(event, allow_sensitive=True)
    assert public is not None
    assert public["values"] == ["BETA-EPHEMERAL-ONLY"]


async def _collect_stream(response: Any) -> str:
    chunks: list[str] = []
    async for chunk in response.body_iterator:
        chunks.append(chunk.decode() if isinstance(chunk, bytes) else chunk)
    return "".join(chunks)


@pytest.mark.asyncio
@pytest.mark.parametrize("status", ["completed", "failed", "cancelled"])
@pytest.mark.parametrize("receipt_failures", [1, 2])
async def test_api_mesh_receipt_database_error_preserves_business_terminal(
    db, monkeypatch, status, receipt_failures,
) -> None:
    """投递回执瞬断或连续失败均不能把已落库的业务终态改为运行异常。"""
    from sqlalchemy.exc import OperationalError

    from app.models.agent_mesh import AgentMeshMessage, AgentMeshMessageEvent
    from app.models.user import User
    from app.schemas.agent_mesh import AgentMeshMessageIn

    for model in (User, AgentMeshMessage, AgentMeshMessageEvent):
        model.__table__.create(db.get_bind(), checkfirst=True)
    user = User(id=7, username="receipt-owner", password="unused", role="user", status=1)
    db.add(user)
    db.commit()
    mesh = api_module.agent_mesh_service
    for key in ("receipt-source", "receipt-target"):
        mesh.heartbeat(db, user, surface="user", session_key=key, title=key)
    message = mesh.send_message(
        db, user, surface="user", session_key="receipt-source",
        message=AgentMeshMessageIn.model_validate({
            "idempotency_key": "terminal-receipt", "send_to": "session:user:receipt-target",
            "message_type": "coordination", "subject": "处理结果",
            "payload": {"summary": "待处理信息"}, "delivery": {"max_attempts": 1},
        }),
    )
    runtime_calls = []
    receipt_calls = []
    salvage_calls = []
    original_finish = mesh.finish_message_run

    class FakeService:
        def __init__(self, run_db, *_args, **_kwargs):
            self.db = run_db

        async def start(self, _messages, *, run_id, **_kwargs):
            runtime_calls.append(run_id)
            self.db.add(AgentResponseRun(
                run_id=run_id, user_id=user.id, surface="user", session_key="receipt-target",
                status=status, checkpoint_json=json.dumps({
                    "status": status, "output_text": "真实业务结果",
                    "error": "原始业务失败" if status == "failed" else "",
                    "stop_requested": status == "cancelled",
                }),
            ))
            self.db.commit()
            return RuntimeResult(
                run_id=run_id, status=status, output_text="真实业务结果",
                error="原始业务失败" if status == "failed" else "",
            )

    def fail_receipt(*args, **kwargs):
        receipt_calls.append(kwargs)
        if len(receipt_calls) <= receipt_failures:
            raise OperationalError("receipt update", {}, RuntimeError("simulated database disconnect"))
        return original_finish(*args, **kwargs)

    monkeypatch.setattr(api_module, "AgentResponsesService", FakeService)
    monkeypatch.setattr(api_module, "resolve_api_config", lambda *_args: None)
    monkeypatch.setattr(mesh, "finish_message_run", fail_receipt)
    monkeypatch.setattr(
        api_module.agent_run_salvage, "salvage_crashed_run", lambda *args, **kwargs: salvage_calls.append(args),
    )
    response = await api_module.stream_agent_response(
        api_module.AgentResponsesRequest(
            surface="user", session_id="receipt-target", mesh_message_id=message["message_id"],
            messages=[],
        ),
        db=db, user=user,
    )
    body = await _collect_stream(response)

    assert len(runtime_calls) == 1 and not salvage_calls
    assert len(receipt_calls) == 2
    assert all(call["success"] == (status == "completed") for call in receipt_calls)
    assert all(call.get("cancelled", False) == (status == "cancelled") for call in receipt_calls)
    assert body.count(f"event: response.{status}") == 1
    assert "event: error" not in body
    db.expire_all()
    run = db.query(AgentResponseRun).filter_by(run_id=runtime_calls[0]).one()
    assert run.status == status and run.mesh_message_id == message["message_id"]
    delivery = db.query(AgentMeshMessage).filter_by(message_id=message["message_id"]).one()
    expected = "dead_letter" if status == "failed" else status
    assert delivery.status == (expected if receipt_failures == 1 else "processing")
    # 连续失败后原业务结果仍可用于回执补偿，不需要重新调用模型。
    original_finish(
        db, user, message["message_id"], surface="user", session_key="receipt-target",
        success=status == "completed", cancelled=status == "cancelled", error="原始业务失败",
    )
    db.refresh(delivery)
    assert delivery.status == expected


@pytest.mark.asyncio
async def test_api_stream_rejects_archived_session_before_start(monkeypatch) -> None:
    """归档会话不能通过旧标签页绕过显式恢复与活动会话上限。"""

    def reject_archived(*_args, **_kwargs):
        raise api_module.agent_mesh_service.AgentMeshStateError("会话已归档")

    monkeypatch.setattr(api_module.agent_mesh_service, "heartbeat", reject_archived)
    request = api_module.AgentResponsesRequest(
        surface="user",
        session_id="session-archived",
        messages=[{"role": "user", "content": "继续执行"}],
    )

    with pytest.raises(api_module.ConflictError, match="会话已归档"):
        await api_module.stream_agent_response(
            request,
            db=SimpleNamespace(get_bind=lambda: None),
            user=SimpleNamespace(id=7, role="user"),
        )


@pytest.mark.asyncio
async def test_api_stream_filters_empty_deltas_and_emits_one_final_event(monkeypatch) -> None:
    class FakeService:
        def __init__(self, *_args, **_kwargs) -> None:
            pass

        async def start(self, _messages, *, run_id: str, event_sink, on_created) -> RuntimeResult:
            await on_created()
            await event_sink({"type": "response.output_text.delta", "delta": ""})
            await event_sink({"type": "response.output_text.delta", "delta": "第一行\n第二行"})
            await event_sink({"type": "response.completed", "response": {"id": "upstream"}})
            return RuntimeResult(
                run_id=run_id,
                status="completed",
                output_text="第一行\n第二行",
                response={"output": []},
                rounds=1,
            )

    monkeypatch.setattr(api_module, "AgentResponsesService", FakeService)
    request = api_module.AgentResponsesRequest(
        surface="user",
        session_id="session-01",
        messages=[{"role": "user", "content": "执行"}],
    )
    response = await api_module.stream_agent_response(
        request,
        db=object(),
        user=SimpleNamespace(id=7, role="user"),
    )
    body = await _collect_stream(response)

    assert '"delta": ""' not in body
    assert "第一行\\n第二行" in body
    assert body.count("event: response.completed") == 1
    assert "[DONE]" not in body


@pytest.mark.asyncio
async def test_api_stream_never_exposes_reasoning_or_raw_function_arguments(monkeypatch) -> None:
    class FakeService:
        def __init__(self, *_args, **_kwargs) -> None:
            pass

        async def start(self, _messages, *, run_id: str, event_sink, on_created) -> RuntimeResult:
            await on_created()
            await event_sink({"type": "response.reasoning_text.delta", "delta": "reasoning-marker"})
            await event_sink(
                {
                    "type": "response.function_call_arguments.delta",
                    "delta": '{"api_key":"argument-secret-marker"}',
                }
            )
            await event_sink(
                {
                    "type": "response.output_item.done",
                    "item": {
                        "type": "function_call",
                        "name": "tool",
                        "arguments": '{"authorization":"output-secret-marker"}',
                    },
                }
            )
            await event_sink(
                {
                    "type": "response.tool.started",
                    "call_id": "call-sensitive",
                    "tool_name": "mcp_sensitive_tool",
                    "arguments": {
                        "payload": '{"api_key":"nested-stream-secret-marker","query":"visible"}',
                        "reasoning": "tool-reasoning-secret-marker",
                    },
                }
            )
            await event_sink(
                {
                    "type": "response.tool.failed",
                    "call_id": "call-sensitive",
                    "tool_name": "mcp_sensitive_tool",
                    "error": "Authorization: Bearer stream-error-secret-marker",
                }
            )
            await event_sink({"type": "response.output_text.delta", "delta": "用户可见结果"})
            return RuntimeResult(
                run_id=run_id,
                status="completed",
                output_text="用户可见结果",
                response={
                    "output": [
                        {"type": "reasoning", "content": "terminal-reasoning-marker"},
                        {
                            "type": "function_call",
                            "name": "tool",
                            "arguments": '{"api_key":"terminal-secret-marker"}',
                        },
                        {
                            "type": "message",
                            "role": "assistant",
                            "content": [{"type": "output_text", "text": "用户可见结果"}],
                        },
                    ],
                },
                rounds=1,
            )

    monkeypatch.setattr(api_module, "AgentResponsesService", FakeService)
    request = api_module.AgentResponsesRequest(
        surface="user",
        session_id="session-redaction",
        messages=[{"role": "user", "content": "执行"}],
    )
    response = await api_module.stream_agent_response(
        request,
        db=object(),
        user=SimpleNamespace(id=7, role="user"),
    )
    body = await _collect_stream(response)

    assert "用户可见结果" in body
    for marker in (
        "reasoning-marker",
        "argument-secret-marker",
        "output-secret-marker",
        "terminal-reasoning-marker",
        "terminal-secret-marker",
        "nested-stream-secret-marker",
        "tool-reasoning-secret-marker",
        "stream-error-secret-marker",
    ):
        assert marker not in body


@pytest.mark.asyncio
async def test_api_stream_translates_runtime_approval_event_for_frontend(monkeypatch) -> None:
    class FakeService:
        def __init__(self, *_args, **_kwargs) -> None:
            pass

        async def start(self, _messages, *, run_id: str, event_sink, on_created) -> RuntimeResult:
            await on_created()
            return RuntimeResult(
                run_id=run_id,
                status="waiting_approval",
                events=(
                    {
                        "type": "response.approval.required",
                        "run_id": run_id,
                        "tool_call_id": "call_1",
                        "name": "delete_project",
                        "arguments": {"project_id": 3},
                        "operation": "delete_project",
                        "impact": "写操作",
                        "danger": True,
                    },
                ),
            )

    monkeypatch.setattr(api_module, "AgentResponsesService", FakeService)
    request = api_module.AgentResponsesRequest(
        surface="user",
        session_id="session-02",
        messages=[{"role": "user", "content": "删除项目"}],
    )
    response = await api_module.stream_agent_response(
        request,
        db=object(),
        user=SimpleNamespace(id=7, role="user"),
    )
    body = await _collect_stream(response)
    frames = [frame for frame in body.split("\n\n") if "response.approval.required" in frame]

    assert len(frames) == 1
    payload = json.loads(next(line[6:] for line in frames[0].splitlines() if line.startswith("data: ")))
    assert payload["call_id"] == "call_1"
    assert payload["tool_name"] == "delete_project"
    assert "event: response.completed" not in body


@pytest.mark.asyncio
async def test_client_disconnect_does_not_cancel_started_agent_run(monkeypatch) -> None:
    started = asyncio.Event()
    finished = asyncio.Event()
    cancelled = False

    class FakeService:
        def __init__(self, *_args, **_kwargs) -> None:
            pass

        async def start(self, _messages, *, run_id: str, event_sink, on_created) -> RuntimeResult:
            nonlocal cancelled
            await on_created()
            started.set()
            try:
                await asyncio.sleep(0.03)
                return RuntimeResult(run_id=run_id, status="completed", rounds=1)
            except asyncio.CancelledError:
                cancelled = True
                raise
            finally:
                finished.set()

    monkeypatch.setattr(api_module, "AgentResponsesService", FakeService)
    request = api_module.AgentResponsesRequest(
        surface="user",
        session_id="session-disconnect",
        messages=[{"role": "user", "content": "执行完整任务"}],
    )
    response = await api_module.stream_agent_response(
        request,
        db=object(),
        user=SimpleNamespace(id=7, role="user"),
    )
    iterator = response.body_iterator.__aiter__()
    first = await iterator.__anext__()
    assert "response.created" in first

    pending = asyncio.create_task(iterator.__anext__())
    await started.wait()
    pending.cancel()
    with pytest.raises((asyncio.CancelledError, StopAsyncIteration)):
        await pending

    await asyncio.wait_for(finished.wait(), timeout=0.2)
    assert cancelled is False


@pytest.mark.asyncio
async def test_client_disconnect_discards_burst_events_without_blocking_worker(monkeypatch) -> None:
    started = asyncio.Event()
    finished = asyncio.Event()

    class FakeService:
        def __init__(self, *_args, **_kwargs) -> None:
            pass

        async def start(self, _messages, *, run_id: str, event_sink, on_created) -> RuntimeResult:
            await on_created()
            started.set()
            try:
                await asyncio.sleep(0.03)
                for index in range(500):
                    await event_sink(
                        {
                            "type": "response.tool.started",
                            "run_id": run_id,
                            "tool_call_id": f"call_{index}",
                            "tool_name": "list_projects",
                            "status": "running",
                        }
                    )
                return RuntimeResult(run_id=run_id, status="completed", rounds=1)
            finally:
                finished.set()

    monkeypatch.setattr(api_module, "AgentResponsesService", FakeService)
    request = api_module.AgentResponsesRequest(
        surface="user",
        session_id="session-disconnect-burst",
        messages=[{"role": "user", "content": "执行大量工具事件"}],
    )
    response = await api_module.stream_agent_response(
        request,
        db=object(),
        user=SimpleNamespace(id=7, role="user"),
    )
    iterator = response.body_iterator.__aiter__()
    first = await iterator.__anext__()
    assert "response.created" in first

    pending = asyncio.create_task(iterator.__anext__())
    await started.wait()
    pending.cancel()
    with pytest.raises((asyncio.CancelledError, StopAsyncIteration)):
        await pending

    await asyncio.wait_for(finished.wait(), timeout=0.5)


def test_public_completed_tool_events_includes_inflight_calls(db) -> None:
    """恢复时保留进行中(未落账本)的调用链,不丢失运行状态可见性。"""
    run = AgentResponseRun(
        run_id="run_inflight",
        user_id=7,
        surface="user",
        session_key="session-inflight",
        status="running",
        checkpoint_json="{}",
    )
    db.add(run)
    db.flush()
    db.add(
        AgentToolExecution(
            request_id="req-call-a",
            run_id="run_inflight",
            call_id="call_a",
            user_id=7,
            tool_name="list_projects",
            status="success",
            arguments_json='{"page": 1}',
            result_json='{"status":"success","output":{"total":2}}',
        )
    )
    db.add_all([
        AuditLog(
            actor_id=7,
            actor_name="member",
            action="agent_response_supervisor",
            target_type="agent_response_run",
            target_id="run_inflight",
            detail=json.dumps({
                "run_id": "run_inflight", "call_id": "call_a", "tool_name": "list_projects",
                "decision": "allow", "risk_level": "low", "classification": "registered_read_tool",
                "reason": "已登记的只读操作", "owner_user_id": 7,
            }),
            status="success",
            create_time=datetime.utcnow(),
        ),
        AuditLog(
            actor_id=7,
            actor_name="member",
            action="agent_response_supervisor",
            target_type="agent_response_run",
            target_id="run_inflight",
            detail=json.dumps({
                "run_id": "run_inflight", "call_id": "call_b", "tool_name": "delete_template",
                "decision": "escalate", "risk_level": "high", "classification": "unregistered_tool",
                "reason": "等待当前账号确认", "owner_user_id": 7,
            }),
            status="success",
            create_time=datetime.utcnow(),
        ),
        AuditLog(
            actor_id=8,
            actor_name="other",
            action="agent_response_supervisor",
            target_type="agent_response_run",
            target_id="run_inflight",
            detail=json.dumps({
                "run_id": "run_inflight", "call_id": "call_b", "tool_name": "delete_project",
                "decision": "escalate", "risk_level": "high", "classification": "registered_high_risk_tool",
                "reason": "越权日志", "owner_user_id": 8,
            }),
            status="success",
            create_time=datetime.utcnow(),
        ),
    ])
    db.commit()

    checkpoint = {
        "transcript": [
            {
                "type": "function_call",
                "call_id": "call_a",
                "name": "list_projects",
                "arguments": '{"page": 1}',
            },
            {
                "type": "function_call_output",
                "call_id": "call_a",
                "output": '{"status":"success","output":{"total":2}}',
            },
            {
                "type": "function_call",
                "call_id": "call_b",
                "name": "delete_template",
                "arguments": '{"id": 4}',
            },
        ],
        "output_text": "正在处理",
    }

    events = api_module._public_completed_tool_events(db, run, checkpoint)

    call_a = [event for event in events if event.get("call_id") == "call_a"]
    call_b = [event for event in events if event.get("call_id") == "call_b"]
    # 已落账本:started + completed
    assert [event["type"] for event in call_a] == [
        "response.supervisor.reviewed", "response.tool.started", "response.tool.completed",
    ]
    assert call_a[0]["risk_level"] == "low"
    assert "越权日志" not in json.dumps(call_a, ensure_ascii=False)
    # 进行中:只有 started,状态 running
    assert [event["type"] for event in call_b] == [
        "response.supervisor.reviewed", "response.tool.started",
    ]
    assert call_b[0]["risk_level"] == "high"
    assert call_b[1]["status"] == "running"
    assert call_b[1]["tool_name"] == "delete_template"
    assert "越权日志" not in json.dumps(call_b, ensure_ascii=False)


def test_transcript_function_calls_parses_terminal_output(db) -> None:
    checkpoint = {
        "transcript": [
            {"type": "function_call", "call_id": "ok", "name": "a", "arguments": "{}"},
            {"type": "function_call_output", "call_id": "ok", "output": '{"status":"success"}'},
            {"type": "function_call", "call_id": "err", "name": "b", "arguments": "{}"},
            {"type": "function_call_output", "call_id": "err", "output": '{"status":"error","error":"x"}'},
            {"type": "function_call", "call_id": "hang", "name": "c", "arguments": "{}"},
        ],
    }
    calls = api_module._transcript_function_calls(checkpoint)
    by_id = {call["call_id"]: call for call in calls}
    assert by_id["ok"]["output_status"] == "success"
    assert by_id["err"]["output_status"] == "failed"
    assert by_id["hang"]["output"] is None
    assert [call["call_id"] for call in calls] == ["ok", "err", "hang"]


def test_operations_tool_only_exposed_to_super_admin() -> None:
    """服务器管理工具(admin_execute_operation)标记为仅超级管理员可用。"""
    from app.core.permission_codes import PermissionCode
    from app.services.agent_responses_service import _operations_tool_schema

    schema = _operations_tool_schema()
    assert schema["name"] == "admin_execute_operation"
    assert "仅超级管理员" in schema["description"]
    # 权限点存在,且 SERVER_OPS 前缀权限只授予唯一超级管理员(见 super_admin 常量)
    assert PermissionCode.SERVER_OPS_VIEW == "server_ops:view"


@pytest.mark.asyncio
async def test_mesh_busy_start_emits_deferred_without_failure_or_salvage(db, monkeypatch):
    from app.models.agent_mesh import AgentMeshMessage, AgentMeshMessageEvent
    from app.models.user import User
    from app.schemas.agent_mesh import AgentMeshMessageIn
    from app.services.deepseek_responses_runtime import ResponseSessionBusyError

    for model in (User, AgentMeshMessage, AgentMeshMessageEvent):
        model.__table__.create(db.get_bind(), checkfirst=True)
    user = User(id=7, username="busy-owner", password="unused", role="user", status=1)
    db.add(user)
    db.commit()
    mesh = api_module.agent_mesh_service
    for key in ("busy-source", "busy-target"):
        mesh.heartbeat(db, user, surface="user", session_key=key, title=key)
    message = mesh.send_message(db, user, surface="user", session_key="busy-source",
        message=AgentMeshMessageIn.model_validate({
            "idempotency_key": "busy-race", "send_to": "session:user:busy-target",
            "message_type": "coordination", "subject": "结果通知",
            "payload": {"summary": "结果"}, "delivery": {"max_attempts": 1},
        }))
    salvage_calls = []
    class BusyService:
        def __init__(self, *_args, **_kwargs): pass
        async def start(self, *_args, **_kwargs):
            raise ResponseSessionBusyError("当前会话仍有待处理运行")
    monkeypatch.setattr(api_module, "AgentResponsesService", BusyService)
    monkeypatch.setattr(api_module.agent_run_salvage, "salvage_crashed_run", lambda *a, **k: salvage_calls.append(a))
    response = await api_module.stream_agent_response(api_module.AgentResponsesRequest(
        surface="user", session_id="busy-target", mesh_message_id=message["message_id"], messages=[]), db=db, user=user)
    body = await _collect_stream(response)
    assert "event: response.deferred" in body
    assert "event: error" not in body and "event: response.failed" not in body
    assert not salvage_calls
    db.expire_all()
    row = db.query(AgentMeshMessage).filter_by(message_id=message["message_id"]).one()
    assert row.status == "delivered" and row.attempt_count == 1 and row.completed_at is None
    assert not db.query(AgentResponseRun).count()


@pytest.mark.asyncio
async def test_checkpoint_create_reports_busy_separately_from_duplicate_identifier(db):
    from app.services.deepseek_responses_runtime import ResponseSessionBusyError
    _activate_conversation(db, user_id=7, surface="user", session_key="busy-create")
    db.add(AgentResponseRun(run_id="existing-parent", user_id=7, surface="user", session_key="busy-create",
                            status="running", checkpoint_json="{}"))
    db.commit()
    store = DatabaseCheckpointStore(db, user_id=7, surface="user", session_key="busy-create")
    with pytest.raises(ResponseSessionBusyError):
        await store.create(RunCheckpoint(run_id="deferred-child", model="test", transcript=[], tools=[]))
    assert db.query(AgentResponseRun).count() == 1
