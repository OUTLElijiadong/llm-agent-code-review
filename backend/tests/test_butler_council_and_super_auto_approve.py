"""Tests for super-admin auto-approval and Xiaoling admin collaboration council."""

from datetime import datetime, timezone

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

import app.models  # noqa: F401
from app.core.database import Base, get_db
from app.core.exceptions import ForbiddenError, ValidationError
from app.core.security import create_access_token
from app.main import app
from app.models.agent_governance import ApprovalItem
from app.models.enterprise_org import Enterprise, EnterpriseGroup, EnterpriseMember
from app.models.enterprise_remote_approval import EnterpriseRemoteApproval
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
    with pytest.raises(ForbiddenError):
        butler_council_service.get_overview(db, actors["ent_a"], channel="platform")

    # Super admin sends a platform-internal chat message (enterprise_id=None); neither enterprise admin can see it.
    butler_council_service.send_message(
        db,
        actors["super"],
        content="平台内部治理敏感讨论",
    )
    # Super admin sends a targeted enterprise message to AlphaCorp; AlphaCorp sees it, BetaCorp does not.
    butler_council_service.send_message(
        db,
        actors["super"],
        content="超管定向指导 AlphaCorp",
        enterprise_id=actors["enterprise_a"].id,
    )

    ov_a = butler_council_service.get_overview(db, actors["ent_a"])
    ov_b = butler_council_service.get_overview(db, actors["ent_b"])
    assert any("超管定向指导 AlphaCorp" in m["content"] for m in ov_a["messages"])
    assert all(m["enterprise_id"] is not None for m in ov_a["messages"])
    assert all("平台内部治理敏感讨论" not in m["content"] for m in ov_a["messages"])
    assert all(m["enterprise_id"] != actors["enterprise_a"].id for m in ov_b["messages"])
    assert all(p["enterprise_id"] != actors["enterprise_a"].id for p in ov_b["participants"])

    ov_super = butler_council_service.get_overview(db, actors["super"])
    assert ov_super["me"]["auto_approve_privilege"] is True
    assert any(p["role_kind"] == "super_admin" and p["auto_approve_privilege"] for p in ov_super["participants"])
    assert any("AlphaCorp 需要加急审批" in m["content"] for m in ov_super["messages"])
    assert any(ch["key"] == "platform" for ch in ov_super["channels"])

    nudge_super = butler_council_service.nudge_pending_approvals(db, actors["super"])
    assert nudge_super["pending_count"] >= 1
    assert "审批提醒" in nudge_super["message"]["content"]

    # Super admin nudge (enterprise_id=None) must NOT leak platform approval titles to enterprise admins!
    ov_b_nudge = butler_council_service.get_overview(db, actors["ent_b"])
    assert all("删除异常测试账号" not in m["content"] for m in ov_b_nudge["messages"])
    assert all(m["enterprise_id"] is not None for m in ov_b_nudge["messages"])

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
        assert "backend" in caps["restart_service"]["param_schema"]["properties"]["service"]["enum"]

        # Parameterized ops action rejects missing required parameters and invalid enums/ints with 400 (not 500).
        r_missing_param = client.post(
            "/api/butler-council/ops/execute",
            headers={"Authorization": f"Bearer {super_token}"},
            json={"action": "restart_service", "params": {}},
        )
        assert r_missing_param.status_code in (400, 422)

        r_bad_enum = client.post(
            "/api/butler-council/ops/execute",
            headers={"Authorization": f"Bearer {super_token}"},
            json={"action": "restart_service", "params": {"service": "nginx"}},
        )
        assert r_bad_enum.status_code == 400

        r_bad_int = client.post(
            "/api/butler-council/ops/execute",
            headers={"Authorization": f"Bearer {super_token}"},
            json={"action": "ssh_login_events", "params": {"since_hours": "abc"}},
        )
        assert r_bad_int.status_code == 400

        coerced = butler_council_service.coerce_ops_params("ssh_login_events", {"since_hours": "24", "limit": "50", "focus": "failed"})
        assert coerced == {"since_hours": 24, "limit": 50, "focus": "failed"}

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


def test_enterprise_admin_can_decide_enterprise_remote_approval_in_council():
    db = _make_db()
    actors = _setup_users(db)
    ent_a = actors["enterprise_a"]

    group_a = EnterpriseGroup(
        enterprise_id=ent_a.id,
        name="安全组",
        status="active",
    )
    db.add(group_a)
    db.flush()

    from app.services.enterprise_remote_approval_service import SCOPE_VERSION, _digest

    remote_req = EnterpriseRemoteApproval(
        enterprise_id=ent_a.id,
        group_id=group_a.id,
        project_id=999,
        owner_id=actors["ent_a"].id,
        target_url="https://example.org/",
        target_host="example.org",
        authorization_basis="已获得企业负责人正式书面授权说明",
        scope_notes="仅限根路径健康核验",
        requested_window_hours=4,
        scope_version=SCOPE_VERSION,
        scope_digest="pending",
        status="pending",
    )
    remote_req.scope_digest = _digest(remote_req)
    db.add(remote_req)
    db.commit()
    db.refresh(remote_req)

    ov_ent_a = butler_council_service.get_overview(db, actors["ent_a"])
    ent_cards = [a for a in ov_ent_a["pending_approvals"] if a.get("approval_domain") == "enterprise_remote"]
    assert len(ent_cards) == 1
    assert ent_cards[0]["can_decide"] is True
    assert ent_cards[0]["enterprise_id"] == ent_a.id

    with pytest.raises(ForbiddenError):
        butler_council_service.decide_council_approval(
            db,
            actors["ent_b"],
            approval_id=remote_req.id,
            approve=False,
            note="越权尝试",
            approval_domain="enterprise_remote",
            enterprise_id=ent_a.id,
        )

    res = butler_council_service.decide_council_approval(
        db,
        actors["ent_a"],
        approval_id=remote_req.id,
        approve=False,
        note="目标窗口未确认，暂缓放行",
        approval_domain="enterprise_remote",
        enterprise_id=ent_a.id,
    )
    assert res["approval"]["status"] == "rejected"
    assert res["message"]["enterprise_id"] == ent_a.id
    ov_b = butler_council_service.get_overview(db, actors["ent_b"])
    assert all(m["enterprise_id"] != ent_a.id for m in ov_b["messages"])


def test_presence_auto_butler_reply_ops_request_and_async_202(monkeypatch):
    import threading
    from app.models.admin_chat import OpsExecution
    from app.services import ops_service

    db = _make_db()
    actors = _setup_users(db)

    # Create a pending platform approval to verify @小菱 platform summary
    approval_service.create_or_auto_decide(
        db,
        title="待复核生产配置变更",
        action="production_config.update",
        resource="production_config",
        risk_level="high",
        decision="escalate",
        reason="待超管确认",
        actor=actors["platform_admin"],
    )

    def _override_db():
        try:
            yield db
        finally:
            pass

    app.dependency_overrides[get_db] = _override_db
    try:
        client = TestClient(app)
        super_token = create_access_token(actors["super"].id, role="super_admin")
        admin_token = create_access_token(actors["platform_admin"].id, role="admin")
        ent_a_token = create_access_token(actors["ent_a"].id, role="user")

        # Heartbeat records online status cleanly
        r_hb = client.post("/api/butler-council/heartbeat", headers={"Authorization": f"Bearer {admin_token}"})
        assert r_hb.status_code == 200
        assert r_hb.json()["data"]["online_count"] >= 1

        # @小菱 auto-reply in platform_internal channel respects actor RBAC:
        # platform_admin gets summary without leaking super-admin-only titles; super_admin gets full pending titles.
        r_chat = client.post(
            "/api/butler-council/messages",
            headers={"Authorization": f"Bearer {admin_token}"},
            json={"content": "@小菱 汇报当前审批和运维状态", "mentions": [f"butler:super:{actors['super'].id}"]},
        )
        assert r_chat.status_code == 200
        ov_platform = butler_council_service.get_overview(db, actors["super"], channel="platform")
        auto_replies_admin = [m for m in ov_platform["messages"] if m.get("meta", {}).get("auto_reply")]
        assert any("平台协同中枢 · 小菱自动播报" in m["content"] for m in auto_replies_admin)
        assert all("待复核生产配置变更" not in m["content"] for m in auto_replies_admin)

        r_super_chat = client.post(
            "/api/butler-council/messages",
            headers={"Authorization": f"Bearer {super_token}"},
            json={"content": "@小菱 再核对一下当前审批队列", "mentions": [f"butler:super:{actors['super'].id}"]},
        )
        assert r_super_chat.status_code == 200
        ov_platform_super = butler_council_service.get_overview(db, actors["super"], channel="platform")
        auto_replies_super = [m for m in ov_platform_super["messages"] if m.get("meta", {}).get("auto_reply")]
        assert any(
            "平台协同中枢 · 小菱自动播报" in m["content"] and "待复核生产配置变更" in m["content"]
            for m in auto_replies_super
        )

        # @小菱 auto-reply inside enterprise_a stays strictly isolated in enterprise_a
        r_ent_chat = client.post(
            "/api/butler-council/messages",
            headers={"Authorization": f"Bearer {ent_a_token}"},
            json={"content": "@小菱 汇总当前企业审批状态"},
        )
        assert r_ent_chat.status_code == 200
        ov_a = butler_council_service.get_overview(db, actors["ent_a"])
        ov_b = butler_council_service.get_overview(db, actors["ent_b"])
        assert any(
            m["sender_butler_name"] == "企业协同管家 · 小菱" and "小菱协同播报" in m["content"]
            for m in ov_a["messages"]
        )
        assert all("待复核生产配置变更" not in m["content"] for m in ov_a["messages"])
        assert all("小菱协同播报" not in m["content"] for m in ov_b["messages"])

        # Platform admin submits structured ops request (validated by SSOT, invisible to enterprises)
        r_bad_req = client.post(
            "/api/butler-council/ops/request",
            headers={"Authorization": f"Bearer {admin_token}"},
            json={"action": "restart_service", "params": {"service": "nginx"}, "reason": "bad enum"},
        )
        assert r_bad_req.status_code == 400

        r_ops_req = client.post(
            "/api/butler-council/ops/request",
            headers={"Authorization": f"Bearer {admin_token}"},
            json={"action": "restart_service", "params": {"service": "backend"}, "reason": "CPU 持续偏高"},
        )
        assert r_ops_req.status_code == 200
        req_msg = r_ops_req.json()["data"]
        assert req_msg["meta"]["ops_request"]["action"] == "restart_service"
        assert req_msg["meta"]["ops_request"]["status"] == "pending"

        ov_ent_a_after = butler_council_service.get_overview(db, actors["ent_a"])
        assert all("CPU 持续偏高" not in m["content"] for m in ov_ent_a_after["messages"])

        # Long-running action returns 202 async_mode and writes status queryable via /ops/executions/{request_id}
        done = threading.Event()

        def _fake_execute(worker_db, actor, *, action, params=None, request_id="", source=""):
            row = OpsExecution(
                request_id=request_id,
                actor_id=actor.id if actor else None,
                action=action,
                risk_level="medium",
                status="success",
                params_json="{}",
                result_json='{"ok": true}',
                duration_ms=42,
                started_at=datetime.now(timezone.utc),
                finished_at=datetime.now(timezone.utc),
            )
            worker_db.add(row)
            worker_db.commit()
            done.set()
            return {"request_id": request_id, "action": action, "status": "success"}

        monkeypatch.setattr(ops_service, "execute", _fake_execute)
        r_async = client.post(
            "/api/butler-council/ops/execute",
            headers={"Authorization": f"Bearer {super_token}"},
            json={"action": "backup_database", "params": {}},
        )
        assert r_async.status_code == 202
        accepted = r_async.json()["data"]
        assert accepted["async_mode"] is True
        assert accepted["status"] == "running"
        assert done.wait(timeout=3.0)

        r_exec = client.get(
            f"/api/butler-council/ops/executions/{accepted['request_id']}",
            headers={"Authorization": f"Bearer {admin_token}"},
        )
        assert r_exec.status_code == 200
        assert r_exec.json()["data"]["status"] == "success"
    finally:
        app.dependency_overrides.clear()


def test_escalate_permission_to_council_routes_by_tenant_and_dedupes():
    db = _make_db()
    actors = _setup_users(db)
    ent_a = actors["enterprise_a"]
    ent_b = actors["enterprise_b"]

    member_a = User(
        username="member_a",
        password="x",
        role="user",
        nickname="企业A成员",
        status=1,
    )
    db.add(member_a)
    db.flush()
    db.add(EnterpriseMember(enterprise_id=ent_a.id, user_id=member_a.id, role="member", status="active"))
    db.commit()
    db.refresh(member_a)

    def _override_db():
        try:
            yield db
        finally:
            pass

    app.dependency_overrides[get_db] = _override_db
    try:
        client = TestClient(app)
        member_a_token = create_access_token(member_a.id, role="user")

        # 1. Member escalating a non-platform permission routes to their own enterprise channel
        r_esc = client.post(
            "/api/butler-council/escalate",
            headers={"Authorization": f"Bearer {member_a_token}"},
            json={
                "permission": "project:delete",
                "reason": "需要删除废弃演示仓库",
                "handoff_template": "请协助评估删除 legacy-demo",
            },
        )
        assert r_esc.status_code == 200
        esc_data = r_esc.json()["data"]
        assert esc_data["deduped"] is False
        assert esc_data["enterprise_id"] == ent_a.id
        assert esc_data["message"]["sender_role_kind"] == "member"
        assert esc_data["message"]["meta"]["permission"] == "project:delete"

        # 2. 30s dedupe prevents spam clicks
        r_dup = client.post(
            "/api/butler-council/escalate",
            headers={"Authorization": f"Bearer {member_a_token}"},
            json={"permission": "project:delete", "reason": "重复点击"},
        )
        assert r_dup.status_code == 200
        assert r_dup.json()["data"]["deduped"] is True
        assert r_dup.json()["data"]["message"]["id"] == esc_data["message"]["id"]

        # 3. Foreign enterprise_id spoof is forbidden
        r_foreign = client.post(
            "/api/butler-council/escalate",
            headers={"Authorization": f"Bearer {member_a_token}"},
            json={"permission": "project:delete", "enterprise_id": ent_b.id},
        )
        assert r_foreign.status_code == 403

        # 4. server_ops:* routes to platform_internal (enterprise_id=None) even for enterprise members
        r_ops_esc = client.post(
            "/api/butler-council/escalate",
            headers={"Authorization": f"Bearer {member_a_token}"},
            json={"permission": "server_ops:super_admin", "reason": "请求协助排查环境"},
        )
        assert r_ops_esc.status_code == 200
        assert r_ops_esc.json()["data"]["enterprise_id"] is None
        assert r_ops_esc.json()["data"]["channel_scope"] == "platform_internal"

        ov_a = butler_council_service.get_overview(db, actors["ent_a"])
        ov_b = butler_council_service.get_overview(db, actors["ent_b"])
        assert any("legacy-demo" in m["content"] or "project:delete" in m["content"] for m in ov_a["messages"])
        assert all("project:delete" not in m["content"] for m in ov_b["messages"])

        # 5. Enterprise A admin resolves enterprise escalation; foreign ent_b admin gets 403
        esc_id = esc_data["message"]["id"]
        ent_a_token = create_access_token(actors["ent_a"].id, role="user")
        ent_b_token = create_access_token(actors["ent_b"].id, role="user")
        platform_token = create_access_token(actors["platform_admin"].id, role="admin")
        super_token = create_access_token(actors["super"].id, role="super_admin")

        r_cross_resolve = client.post(
            f"/api/butler-council/escalations/{esc_id}/resolve",
            headers={"Authorization": f"Bearer {ent_b_token}"},
            json={"resolution": "resolved", "note": "越权尝试"},
        )
        assert r_cross_resolve.status_code == 403

        r_ok_resolve = client.post(
            f"/api/butler-council/escalations/{esc_id}/resolve",
            headers={"Authorization": f"Bearer {ent_a_token}"},
            json={"resolution": "resolved", "note": "已清理演示仓库归档"},
        )
        assert r_ok_resolve.status_code == 200
        resolved_payload = r_ok_resolve.json()["data"]
        assert resolved_payload["message"]["meta"]["status"] == "resolved"
        assert resolved_payload["receipt"]["message_kind"] == "approval_decided"

        # Double-resolve is rejected with 400
        r_dup_resolve = client.post(
            f"/api/butler-council/escalations/{esc_id}/resolve",
            headers={"Authorization": f"Bearer {ent_a_token}"},
            json={"resolution": "rejected", "note": "重复处置"},
        )
        assert r_dup_resolve.status_code == 400

        # server_ops escalation can only be resolved by super_admin (not platform_admin)
        ops_esc_id = r_ops_esc.json()["data"]["message"]["id"]
        r_plat_ops = client.post(
            f"/api/butler-council/escalations/{ops_esc_id}/resolve",
            headers={"Authorization": f"Bearer {platform_token}"},
            json={"resolution": "resolved"},
        )
        assert r_plat_ops.status_code == 403

        r_super_ops = client.post(
            f"/api/butler-council/escalations/{ops_esc_id}/resolve",
            headers={"Authorization": f"Bearer {super_token}"},
            json={"resolution": "rejected", "note": "请在运维时段提交具体目标服务"},
        )
        assert r_super_ops.status_code == 200
        assert r_super_ops.json()["data"]["message"]["meta"]["status"] == "rejected"

        # GET /escalations/mine returns requester's own tickets with resolved statuses & notes
        r_mine = client.get(
            "/api/butler-council/escalations/mine",
            headers={"Authorization": f"Bearer {member_a_token}"},
        )
        assert r_mine.status_code == 200
        mine_items = {row["id"]: row for row in r_mine.json()["data"]}
        assert esc_id in mine_items and mine_items[esc_id]["status"] == "resolved"
        assert ops_esc_id in mine_items and mine_items[ops_esc_id]["status"] == "rejected"
        assert "已清理演示仓库归档" in mine_items[esc_id]["resolution_note"]
    finally:
        app.dependency_overrides.clear()


@pytest.mark.asyncio
async def test_council_sse_no_db_dep_shielded_keepalive_full_message_and_health_snapshot(monkeypatch):
    import asyncio
    import inspect
    from app.agents.event_bus import AgentEventBus
    from app.api.v1 import agents as agents_api
    from app.api.v1 import butler_council as council_api
    from app.models.admin_chat import OpsExecution

    # 1. Verify /butler-council/stream & /agents/events do not hold Depends(get_db)
    sig_council = inspect.signature(council_api.stream_council_events)
    assert "db" not in sig_council.parameters
    sig_agents = inspect.signature(agents_api.stream_agent_events)
    assert sig_agents.parameters["db"].default.dependency is agents_api._no_persistent_db

    db = _make_db()
    actors = _setup_users(db)

    now_dt = datetime.now(timezone.utc).replace(tzinfo=None)
    # 2. Verify all 4 health_snapshot actions survive >50 unrelated high-frequency probe rows
    for idx, act in enumerate(("status", "certificate_status", "db_health", "host_inventory")):
        db.add(OpsExecution(
            request_id=f"req_snap_{idx}",
            actor_id=actors["super"].id,
            action=act,
            params_json="{}",
            risk_level="low",
            status="success",
            started_at=now_dt,
            duration_ms=12 + idx,
        ))
    for i in range(55):
        db.add(OpsExecution(
            request_id=f"req_noise_{i}",
            actor_id=actors["super"].id,
            action="flytrap_attack_events",
            params_json="{}",
            risk_level="low",
            status="success",
            started_at=now_dt,
            duration_ms=5,
        ))
    db.commit()

    ov = butler_council_service.get_overview(db, actors["super"])
    snap_actions = [item["action"] for item in ov["ops_summary"]["health_snapshot"]]
    assert snap_actions == ["status", "certificate_status", "db_health", "host_inventory"]

    # 3. Verify send_message publishes full serialized `message` inside SSE payload & stream survives timeout
    bus = AgentEventBus()
    monkeypatch.setattr(AgentEventBus, "instance", lambda: bus)

    def _override_db():
        try:
            yield db
        finally:
            pass

    app.dependency_overrides[get_db] = _override_db
    try:
        token = create_access_token(actors["super"].id, role="super_admin")
        monkeypatch.setattr(agents_api, "_is_sse_session_active", lambda _tok: True)

        original_wait_for = asyncio.wait_for
        calls = {"n": 0}

        async def _timeout_once_wait_for(aw, timeout=None):
            calls["n"] += 1
            if calls["n"] == 1:
                return await original_wait_for(aw, timeout=0.05)
            return await original_wait_for(aw, timeout=2.0)

        monkeypatch.setattr(council_api.asyncio, "wait_for", _timeout_once_wait_for)
        resp = await council_api.stream_council_events(authorization=f"Bearer {token}", token=None)

        chunks = []
        sent = False
        try:
            async for chunk in resp.body_iterator:
                text = chunk if isinstance(chunk, str) else chunk.decode("utf-8")
                chunks.append(text)
                if ": keepalive" in text and not sent:
                    sent = True
                    butler_council_service.send_message(db, actors["super"], content="SSE 增量完整载荷校验")
                if "council.update" in text:
                    break
        finally:
            await resp.body_iterator.aclose()

        joined = "".join(chunks)
        assert "event: ready" in joined
        assert ": keepalive" in joined
        assert "event: council.update" in joined
        assert "SSE 增量完整载荷校验" in joined
    finally:
        app.dependency_overrides.clear()
