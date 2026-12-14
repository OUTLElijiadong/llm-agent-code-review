"""Tests for super-admin auto-approval and Xiaoling admin collaboration council."""

from datetime import datetime, timezone

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

import app.models  # noqa: F401
from app.core.database import Base, get_db
from app.core.exceptions import ForbiddenError
from app.core.security import create_access_token
from app.main import app
from app.models.agent_governance import ApprovalItem
from app.models.enterprise_org import Enterprise, EnterpriseMember
from app.models.rbac import Role, UserRole
from app.models.user import User
from app.services import approval_service, butler_council_service
from app.services.deepseek_responses_runtime import ToolCall


def _make_db():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(engine)
    SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False)
    return SessionLocal()


def _setup_users(db):
    now = datetime.now(timezone.utc)
    super_role = Role(code="super_admin", name="Super Admin", status="active", create_time=now, update_time=now)
    admin_role = Role(code="admin", name="Admin", status="active", create_time=now, update_time=now)
    user_role = Role(code="user", name="User", status="active", create_time=now, update_time=now)
    db.add_all([super_role, admin_role, user_role])
    db.flush()

    super_user = User(username="admin", password="x", nickname="超管", role="super_admin", status=1)
    platform_admin = User(username="sec_admin", password="x", nickname="安全管理员", role="admin", status=1)
    ent_admin_a = User(username="ent_a", password="x", nickname="A企业主管", role="user", status=1)
    ent_admin_b = User(username="ent_b", password="x", nickname="B企业主管", role="user", status=1)
    normal_user = User(username="dev_user", password="x", nickname="普通开发", role="user", status=1)
    db.add_all([super_user, platform_admin, ent_admin_a, ent_admin_b, normal_user])
    db.flush()

    db.add_all([
        UserRole(user_id=super_user.id, role_id=super_role.id),
        UserRole(user_id=platform_admin.id, role_id=admin_role.id),
        UserRole(user_id=normal_user.id, role_id=user_role.id),
    ])

    ent_a = Enterprise(name="AlphaCorp", owner_id=ent_admin_a.id, seat_limit=10, status="active")
    ent_b = Enterprise(name="BetaCorp", owner_id=ent_admin_b.id, seat_limit=10, status="active")
    db.add_all([ent_a, ent_b])
    db.flush()

    db.add_all([
        EnterpriseMember(enterprise_id=ent_a.id, user_id=ent_admin_a.id, role="owner", status="active"),
        EnterpriseMember(enterprise_id=ent_b.id, user_id=ent_admin_b.id, role="owner", status="active"),
    ])
    db.commit()
    return {
        "super": super_user,
        "platform_admin": platform_admin,
        "ent_a": ent_admin_a,
        "ent_b": ent_admin_b,
        "normal": normal_user,
        "enterprise_a": ent_a,
        "enterprise_b": ent_b,
    }


def test_super_admin_auto_approves_protected_items_while_platform_admin_stays_pending():
    db = _make_db()
    actors = _setup_users(db)

    admin_item = approval_service.create_or_auto_decide(
        db,
        title="执行服务器变更",
        action="responses.admin_execute_operation",
        resource="host:prod",
        risk_level="critical",
        decision="escalate",
        reason="需要最高管理员确认",
        actor=actors["platform_admin"],
    )
    assert admin_item.status == "pending"

    super_item = approval_service.create_or_auto_decide(
        db,
        title="超管执行服务器变更",
        action="responses.admin_execute_operation",
        resource="host:prod",
        risk_level="critical",
        decision="escalate",
        reason="需要最高管理员确认",
        actor=actors["super"],
    )
    assert super_item.status == "auto_approved"
    assert super_item.decision == "allow"
    assert "最高管理员" in super_item.decision_reason

    # Password changes must NEVER be auto-approved even by super_admin.
    pwd_item = approval_service.create_or_auto_decide(
        db,
        title="修改密码",
        action="responses.change_own_password",
        resource="user:self",
        risk_level="critical",
        decision="escalate",
        reason="密码修改受保护",
        actor=actors["super"],
    )
    assert pwd_item.status == "pending"


def test_butler_council_rbac_enterprise_isolation_nudge_and_decision():
    db = _make_db()
    actors = _setup_users(db)

    with pytest.raises(ForbiddenError):
        butler_council_service.get_overview(db, actors["normal"])

    # Platform admin posts a pending item; it generates an approval_created notification.
    pending = approval_service.create_or_auto_decide(
        db,
        title="删除异常测试账号",
        action="user.delete",
        resource="user:999",
        risk_level="critical",
        decision="escalate",
        reason="待超管批复",
        request={"user_id": actors["normal"].id},
        actor=actors["platform_admin"],
    )
    assert pending.status == "pending"

    # Enterprise admin A posts in enterprise A scope; Enterprise admin B cannot see A's scoped msg.
    butler_council_service.send_message(
        db,
        actors["ent_a"],
        content="AlphaCorp 需要加急审批",
        enterprise_id=actors["enterprise_a"].id,
    )
    with pytest.raises(ForbiddenError):
        butler_council_service.send_message(
            db,
            actors["ent_b"],
            content="越权发往 AlphaCorp",
            enterprise_id=actors["enterprise_a"].id,
        )

    ov_b = butler_council_service.get_overview(db, actors["ent_b"])
    assert all(m["enterprise_id"] != actors["enterprise_a"].id for m in ov_b["messages"])
    assert all(p["enterprise_id"] != actors["enterprise_a"].id for p in ov_b["participants"])

    ov_super = butler_council_service.get_overview(db, actors["super"])
    assert ov_super["me"]["auto_approve_privilege"] is True
    assert any(p["role_kind"] == "super_admin" and p["auto_approve_privilege"] for p in ov_super["participants"])
    assert any("AlphaCorp 需要加急审批" in m["content"] for m in ov_super["messages"])

    nudge_super = butler_council_service.nudge_pending_approvals(db, actors["super"])
    assert nudge_super["pending_count"] >= 1
    assert "审批提醒" in nudge_super["message"]["content"]

    decided = butler_council_service.decide_council_approval(
        db,
        actors["super"],
        approval_id=pending.id,
        approve=True,
        note="协同群确认放行",
    )
    assert decided["approval"]["status"] == "approved"
    assert "已批准" in decided["message"]["content"]

    # Deciding through council must produce only ONE approval_decided message (no duplicate broadcast).
    decided_msgs = [
        m for m in butler_council_service.get_overview(db, actors["super"])["messages"]
        if m["approval_id"] == pending.id and m["message_kind"] == "approval_decided"
    ]
    assert len(decided_msgs) == 1

    # Ops notice and platform approval_created must NEVER leak to enterprise admins.
    butler_council_service.notify_ops_event(
        db,
        actor=actors["super"],
        action="status",
        status="succeeded",
        summary="内部集群指标正常",
    )
    ov_b_after = butler_council_service.get_overview(db, actors["ent_b"])
    assert not any(m["message_kind"] in ("ops_notice", "approval_created", "auto_approved") for m in ov_b_after["messages"])

    # Enterprise admin can also nudge pending approvals within their enterprise scope.
    nudge_ent = butler_council_service.nudge_pending_approvals(db, actors["ent_a"])
    assert nudge_ent["message"]["enterprise_id"] == actors["enterprise_a"].id
    assert "企业" in nudge_ent["message"]["content"]

    # Double-click dedupe within 3 seconds returns the exact same message row.
    m1 = butler_council_service.send_message(db, actors["super"], content="防抖重复消息测试")
    m2 = butler_council_service.send_message(db, actors["super"], content="防抖重复消息测试")
    assert m1["id"] == m2["id"]


def test_butler_council_http_endpoints_enforce_auth():
    db = _make_db()
    actors = _setup_users(db)

    def _override_db():
        try:
            yield db
        finally:
            pass

    app.dependency_overrides[get_db] = _override_db
    try:
        client = TestClient(app)
        normal_token = create_access_token(actors["normal"].id, role="user")
        super_token = create_access_token(actors["super"].id, role="super_admin")

        r_access_user = client.get(
            "/api/butler-council/access",
            headers={"Authorization": f"Bearer {normal_token}"},
        )
        assert r_access_user.status_code == 200
        assert r_access_user.json()["data"]["accessible"] is False

        r_access_super = client.get(
            "/api/butler-council/access",
            headers={"Authorization": f"Bearer {super_token}"},
        )
        assert r_access_super.status_code == 200
        assert r_access_super.json()["data"]["accessible"] is True
        assert r_access_super.json()["data"]["can_execute_ops"] is True

        r_forbidden = client.get(
            "/api/butler-council/overview",
            headers={"Authorization": f"Bearer {normal_token}"},
        )
        assert r_forbidden.status_code == 403

        r_ok = client.get(
            "/api/butler-council/overview",
            headers={"Authorization": f"Bearer {super_token}"},
        )
        assert r_ok.status_code == 200
        body = r_ok.json()["data"]
        assert body["me"]["role_kind"] == "super_admin"
        assert body["ops_summary"]["available"] is True
        assert body["ops_summary"]["can_execute_ops"] is True
        assert "server_time" in body
        caps = {c["action"]: c for c in body["ops_summary"]["capabilities"]}
        assert caps["status"]["label"]
        assert "ip" in caps["ip_attribution"]["param_keys"]

        # Parameterized ops action rejects missing required parameters clearly.
        r_missing_param = client.post(
            "/api/butler-council/ops/execute",
            headers={"Authorization": f"Bearer {super_token}"},
            json={"action": "restart_service", "params": {}},
        )
        assert r_missing_param.status_code in (400, 422)

        # Native wallet balance lookup enforces super_admin and returns read-only balance.
        r_wb_user = client.get(
            f"/api/admin/autoloop/wallet-balance?owner_type=user&owner_id={actors['normal'].id}",
            headers={"Authorization": f"Bearer {normal_token}"},
        )
        assert r_wb_user.status_code == 403

        r_wb_super = client.get(
            f"/api/admin/autoloop/wallet-balance?owner_type=user&owner_id={actors['normal'].id}",
            headers={"Authorization": f"Bearer {super_token}"},
        )
        assert r_wb_super.status_code == 200
        assert r_wb_super.json()["data"]["exists"] is False
        assert r_wb_super.json()["data"]["balance_milli"] == 0
    finally:
        app.dependency_overrides.clear()
