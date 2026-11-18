"""管理员总览大屏实时状态测试。"""
from datetime import datetime, timedelta, timezone

from app.agents.event_bus import AgentEventBus
from app.agents.events import AgentEvent, AgentEventType
from app.api.v1.admin_overview import (
    _agent_activity, _daily_platform_cost_usage, _daily_token_usage, _login_geo,
)
from app.models.agent_governance import AgentProfile, ToolCallLog
from app.models.ai_call_log import AiCallLog
from app.models.platform_model_cost_attempt import PlatformModelCostAttempt
from app.models.audit_log import AuditLog


def test_agent_activity_prefers_live_event_and_expires_to_idle(db):
    """最新事件驱动阶段状态，事件过期后不沿用历史调用的 working。"""
    db.add(AgentProfile(code="code_reviewer", name="代码审查Agent", category="quality", is_enabled=1))
    db.commit()
    AgentEventBus._instance = AgentEventBus()
    AgentEventBus.instance().publish(AgentEvent(
        type=AgentEventType.THINKING,
        agent="code_reviewer",
        trace_id="trace-live",
        message="正在分析依赖关系",
    ))

    live = _agent_activity(db)[0]
    assert live["status"] == "thinking"
    assert live["activity_source"] == "event_bus"
    assert live["purpose"] == "正在分析依赖关系"

    AgentEventBus.instance()._history.clear()
    db.add(ToolCallLog(
        agent_code="code_reviewer",
        tool_code="source_reader",
        action="source.read",
        resource="project:1",
        status="success",
        risk_level="low",
        decision="allow",
        create_time=datetime.now(timezone.utc) - timedelta(minutes=5),
    ))
    db.commit()

    expired = _agent_activity(db)[0]
    assert expired["status"] == "idle"
    assert expired["activity_source"] == "none"


def test_login_geo_uses_successful_real_logins_only(db, monkeypatch):
    """来源地图使用真实审计记录,但不把失败登录当成已建立会话。"""
    now = datetime.utcnow()
    db.add_all([
        AuditLog(action="login", status="success", ip="203.0.113.10", create_time=now),
        AuditLog(action="login", status="success", ip="203.0.113.10", create_time=now),
        AuditLog(action="login", status="failed", ip="203.0.113.10", create_time=now),
        AuditLog(action="login", status="success", ip="198.51.100.20", create_time=now),
        AuditLog(action="user", status="success", ip="203.0.113.10", create_time=now),
        AuditLog(action="login", status="success", ip="192.0.2.30", create_time=now - timedelta(days=31)),
    ])
    db.commit()

    monkeypatch.setattr(
        "app.api.v1.admin_overview.locate_ip_cached",
        lambda ip: {
            "country": "测试国家",
            "city": "测试城市",
            "latitude": 1.0,
            "longitude": 2.0,
        },
    )

    points = _login_geo(db)

    assert [(point["ip"], point["count"]) for point in points] == [
        ("203.0.113.10", 2),
        ("198.51.100.20", 1),
    ]


def test_daily_token_usage_uses_utc_days_and_keeps_missing_usage_unknown(db):
    now = datetime(2026, 10, 16, 12, tzinfo=timezone.utc)
    db.add_all([
        AiCallLog(
            user_id=1,
            model_name="test-model",
            prompt_tokens=6,
            completion_tokens=6,
            total_tokens=8,
            status="success",
            create_time=datetime(2026, 10, 16, 1, tzinfo=timezone.utc),
        ),
        AiCallLog(
            user_id=1,
            model_name="test-model",
            prompt_tokens=None,
            completion_tokens=None,
            total_tokens=None,
            status="failed",
            create_time=datetime(2026, 10, 16, 23, tzinfo=timezone.utc),
        ),
        AiCallLog(
            user_id=1,
            model_name="test-model",
            prompt_tokens=4,
            completion_tokens=3,
            total_tokens=5,
            status="success",
            create_time=datetime(2026, 10, 15, 4, tzinfo=timezone.utc),
        ),
        AiCallLog(
            user_id=1,
            model_name="test-model",
            prompt_tokens=2,
            completion_tokens=None,
            total_tokens=None,
            status="failed",
            create_time=datetime(2026, 10, 15, 5, tzinfo=timezone.utc),
        ),
        AiCallLog(
            user_id=1,
            model_name="test-model",
            prompt_tokens=None,
            completion_tokens=3,
            total_tokens=None,
            status="failed",
            create_time=datetime(2026, 10, 15, 6, tzinfo=timezone.utc),
        ),
        AiCallLog(
            user_id=1,
            model_name="test-model",
            prompt_tokens=500,
            completion_tokens=500,
            total_tokens=1000,
            status="success",
            create_time=datetime(2026, 10, 13, 23, 59, tzinfo=timezone.utc),
        ),
    ])
    db.commit()

    result = _daily_token_usage(db, days=3, now=now)

    assert result["timezone"] == "UTC"
    assert result["start_date"] == "2026-10-14"
    assert result["end_date"] == "2026-10-16"
    assert result["total_tokens"] == 19
    assert result["known_calls"] == 2
    assert result["unknown_calls"] == 3
    assert result["daily"] == [
        {"date": "2026-10-14", "tokens": 0, "calls": 0, "known_calls": 0, "unknown_calls": 0},
        {"date": "2026-10-15", "tokens": 7, "calls": 3, "known_calls": 1, "unknown_calls": 2},
        {"date": "2026-10-16", "tokens": 12, "calls": 2, "known_calls": 1, "unknown_calls": 1},
    ]


def test_daily_token_usage_marks_only_unknown_days_as_null(db):
    now = datetime(2026, 10, 16, 12, tzinfo=timezone.utc)
    db.add(AiCallLog(
        user_id=1,
        model_name="test-model",
        prompt_tokens=None,
        completion_tokens=None,
        total_tokens=None,
        status="failed",
        create_time=datetime(2026, 10, 16, 8, tzinfo=timezone.utc),
    ))
    db.commit()

    result = _daily_token_usage(db, days=7, now=now)

    assert result["daily"][-1] == {
        "date": "2026-10-16",
        "tokens": None,
        "calls": 1,
        "known_calls": 0,
        "unknown_calls": 1,
    }


def _platform_cost_attempt(actor_id, status, created_at, *, input_tokens=None, output_tokens=None, cost=None):
    values = {
        "request_key": f"test-{actor_id}-{status}-{created_at.isoformat()}",
        "actor_user_id": actor_id,
        "model_name": "deepseek-chat",
        "pricing_version": "test-v1",
        "pricing_source_url": "https://example.invalid/pricing",
        "pricing_source_checked_at": created_at,
        "provider_identity_version": "deepseek-platform-cost-v1",
        "provider_name": "deepseek",
        "endpoint_host": "api.deepseek.com",
        "credential_source": "system",
        "input_cost_cny_micros_per_million": 100,
        "output_cost_cny_micros_per_million": 100,
        "max_input_tokens": 10000,
        "max_output_tokens": 10000,
        "reserved_cost_cny_micros": 100000,
        "status": status,
        "created_at": created_at,
    }
    if status == "settled":
        values.update({
            "actual_input_tokens": input_tokens,
            "actual_output_tokens": output_tokens,
            "actual_cost_cny_micros": cost,
            "settled_at": created_at + timedelta(seconds=1),
        })
    return PlatformModelCostAttempt(**values)


def test_platform_cost_usage_separates_statuses_and_filters_actor(db):
    now = datetime(2026, 10, 16, 12, tzinfo=timezone.utc)
    created_at = datetime(2026, 10, 16, 4, 30)
    db.add_all([
        _platform_cost_attempt(1, "settled", created_at, input_tokens=40, output_tokens=10, cost=123),
        _platform_cost_attempt(1, "unknown", created_at + timedelta(minutes=1)),
        _platform_cost_attempt(1, "reserved", created_at + timedelta(minutes=2)),
        _platform_cost_attempt(1, "not_sent", created_at + timedelta(minutes=3)),
        _platform_cost_attempt(2, "settled", created_at + timedelta(minutes=4),
                               input_tokens=900, output_tokens=100, cost=999),
    ])
    db.commit()

    all_usage = _daily_platform_cost_usage(db, days=1, now=now)
    own_usage = _daily_platform_cost_usage(db, days=1, now=now, actor_user_id=2)

    day = all_usage["daily"][0]
    assert (day["calls"], day["settled_calls"], day["unknown_calls"], day["pending_calls"]) == (4, 2, 1, 1)
    assert (day["input_tokens"], day["output_tokens"], day["tokens"]) == (940, 110, 1050)
    assert day["actual_cost_cny_micros"] == 1122
    own_day = own_usage["daily"][0]
    assert (own_day["calls"], own_day["tokens"], own_day["actual_cost_cny_micros"]) == (1, 1000, 999)


def test_platform_cost_usage_marks_unsettled_only_day_unknown(db):
    now = datetime(2026, 10, 16, 12, tzinfo=timezone.utc)
    created_at = datetime(2026, 10, 16, 4, 30)
    db.add_all([
        _platform_cost_attempt(1, "unknown", created_at),
        _platform_cost_attempt(1, "reserved", created_at + timedelta(minutes=1)),
        _platform_cost_attempt(1, "not_sent", created_at + timedelta(minutes=2)),
    ])
    db.commit()

    result = _daily_platform_cost_usage(db, days=1, now=now, actor_user_id=1)

    assert result["total_tokens"] is None
    assert result["daily"][0]["tokens"] is None
    assert (result["daily"][0]["calls"], result["daily"][0]["unknown_calls"],
            result["daily"][0]["pending_calls"]) == (2, 1, 1)
    assert result["daily"][0]["actual_cost_cny_micros"] == 0
