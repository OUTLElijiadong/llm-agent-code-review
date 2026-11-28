"""Agent AutoLoop 7x24 运维闭环与微信重大告警测试。"""

from __future__ import annotations

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.core.database import Base
from app.models.agent_governance import AgentAlert, ApprovalItem
from app.models.system_config import SystemConfig
from app.models.user import User
from app.services import autoloop_service, wechat_push_service


def _make_session():
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(
        engine,
        tables=[
            User.__table__,
            AgentAlert.__table__,
            ApprovalItem.__table__,
            SystemConfig.__table__,
        ],
    )
    return sessionmaker(bind=engine)()


def test_wechat_ssrf_and_masking():
    with pytest.raises(ValueError):
        wechat_push_service.validate_push_target("wecom_webhook", "http://127.0.0.1/hook")
    with pytest.raises(ValueError):
        wechat_push_service.validate_push_target("webhook", "https://localhost/internal")
    assert wechat_push_service.mask_secret("SCT1234567890abcdef") == "SCT123****cdef"


def test_autoloop_silent_routine_and_major_escalation(tmp_path, monkeypatch):
    monkeypatch.setattr(
        autoloop_service,
        "_state_file",
        lambda: tmp_path / "autoloop_state.json",
    )
    db = _make_session()
    super_admin = User(
        username="admin",
        password="x",
        role="super_admin",
        status=1,
    )
    db.add(super_admin)
    db.commit()

    # Configure WeChat push with fake sender capturing messages
    pushed = []

    def fake_wechat(cfg, **kwargs):
        pushed.append({"cfg": cfg, **kwargs})
        return {"sent": True, "status_code": 200}

    autoloop_service.update_config(
        db,
        {
            "enabled": True,
            "auto_remediate_ops": True,
            "auto_secops_defense": True,
            "major_only_notify": True,
            "wechat_push": {
                "enabled": True,
                "provider": "serverchan",
                "target": "SCT999888777666",
            },
        },
    )

    # Routine cycle: high-confidence IP blocked automatically, healthy host -> ZERO major escalations / WeChat spam
    blocked_ips = []
    res1 = autoloop_service.run_autoloop_cycle(
        db,
        ops_executor=lambda action, params=None: {"disk_percent": 42.0, "memory_percent": 55.0},
        secops_sensor=lambda _db: {"items": [{"ip": "203.0.113.99", "hit_count": 9, "severity": "high"}]},
        secops_blocker=lambda **kw: blocked_ips.append(kw["ip"]) or {"ok": True},
        wechat_sender=fake_wechat,
    )
    assert res1["auto_blocked"] == 1
    assert res1["major_escalated"] == 0
    assert blocked_ips == ["203.0.113.99"]
    assert pushed == []
    assert db.query(AgentAlert).count() == 0

    # Major cycle: high-risk server_ops approval pending -> triggers BOTH unread critical AgentAlert AND WeChat push
    item = ApprovalItem(
        title="需要恢复昨日午间数据库快照",
        agent_code="operations",
        action="server_ops:restore_database",
        resource="production:db",
        risk_level="critical",
        status="pending",
    )
    db.add(item)
    db.commit()

    res2 = autoloop_service.run_autoloop_cycle(
        db,
        ops_executor=lambda action, params=None: {"disk_percent": 42.0, "memory_percent": 55.0},
        secops_sensor=lambda _db: {"items": []},
        wechat_sender=fake_wechat,
        llm_analyzer=lambda title, summary, category: f"已核查 {category} 类风险，建议核对快照完整性后批准恢复。",
    )
    assert res2["major_escalated"] == 1
    assert len(pushed) == 1
    assert pushed[0]["approval_id"] == item.id
    assert "[小菱 AI 根因诊断]" in pushed[0]["summary"]

    unread = db.query(AgentAlert).filter(AgentAlert.user_id == super_admin.id, AgentAlert.read_at.is_(None)).all()
    assert len(unread) == 1
    assert unread[0].severity == "critical"
    assert "[小菱 AI 根因诊断]" in (unread[0].detail_json or "")

    # Secret must stay masked in get_status()
    st = autoloop_service.get_status(db)
    assert st["wechat_push"]["target_configured"] is True
    assert "SCT999888777666" not in str(st)
    assert st["pending_major_count"] == 1
