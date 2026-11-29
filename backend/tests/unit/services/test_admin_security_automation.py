"""管理小菱安全自动化：设备记忆、一键审批、签名审批链接、扫码绑定。"""

import json

import pytest

from app.core.exceptions import ForbiddenError
from app.models.agent_governance import ApprovalItem
from app.models.system_config import SystemConfig
from app.services import approval_link_service, approval_service, device_memory_service, wechat_bind_service


def test_device_memory_is_per_account_and_revocable(db, admin_user):
    assert device_memory_service.enabled_for(db, admin_user.id) is False
    device = device_memory_service.register_device(db, admin_user, label="MacBook")
    device_memory_service.set_enabled(db, admin_user.id, True)

    assert device_memory_service.trusted_device(
        db, actor=admin_user, device_token=device["device_token"], client_ip="1.2.3.4",
    ) is True
    assert device_memory_service.trusted_device(
        db, actor=admin_user, device_token="invalid-token", client_ip="1.2.3.4",
    ) is False

    device_memory_service.set_enabled(db, admin_user.id, False)
    assert device_memory_service.trusted_device(
        db, actor=admin_user, device_token=device["device_token"], client_ip="1.2.3.4",
    ) is False
    assert device_memory_service.registered_device(db, admin_user.id, device["device_token"]) is True
    device_memory_service.remove_device(db, admin_user.id, device["id"])
    assert device_memory_service.registered_device(db, admin_user.id, device["device_token"]) is False
    assert device_memory_service.list_devices(db, admin_user.id) == []


def test_second_admin_can_bulk_approve_normal_items(db, admin_user, super_admin_user):
    normal = [
        ApprovalItem(
            title=f"更新内部项目 {index}",
            action="project.update",
            resource=f"project:{index}",
            risk_level="medium",
            status="pending",
            decision="escalate",
        )
        for index in range(2)
    ]
    protected = ApprovalItem(
        title="生产数据删除",
        action="production.delete",
        resource="database:prod",
        risk_level="critical",
        status="pending",
        decision="escalate",
    )
    db.add_all([*normal, protected])
    db.commit()

    result = approval_service.bulk_decide(
        db, admin_user, [item.id for item in normal], approve=True,
    )
    assert result["succeeded"] == [item.id for item in normal]
    assert result["failed"] == []

    # 生产数据删除仍由单项 decide_item 的最高管理员硬门拦截。
    denied = approval_service.bulk_decide(
        db, admin_user, [protected.id], approve=True,
    )
    assert denied["succeeded"] == []
    assert denied["skipped"][0]["item_id"] == protected.id
    # 保护类对第二管理员不可见，按 hidden 跳过而不是泄露其内容。
    assert denied["skipped"][0]["group"] == approval_service.APPROVAL_GROUP_HIDDEN

    passed = approval_service.bulk_decide(
        db, super_admin_user, [protected.id], approve=True, scope="protected",
    )
    assert passed["succeeded"] == [protected.id]
    db.expire_all()
    assert db.get(ApprovalItem, protected.id).status == "approved"


def test_signed_approval_link_is_single_use(db, super_admin_user):
    item = ApprovalItem(
        title="删除核心生产数据",
        action="production.delete",
        resource="database:prod",
        risk_level="critical",
        status="pending",
        decision="escalate",
    )
    db.add(item)
    db.commit()
    links = approval_link_service.build_links(item.id, base_url="https://example.com")
    assert links["approve"].startswith("https://example.com/api/public/approvals/")

    from urllib.parse import parse_qs, urlparse

    query = parse_qs(urlparse(links["approve"]).query)
    # GET 预览只能读，不能改变审批状态（防止微信/浏览器预取链接自动放行）。
    preview = approval_link_service.preview(
        db,
        item.id,
        "approve",
        expires=int(query["e"][0]),
        token=query["t"][0],
    )
    assert preview["decision"] == "approve"
    assert db.get(ApprovalItem, item.id).status == "pending"

    result = approval_link_service.consume(
        db,
        item.id,
        "approve",
        expires=int(query["e"][0]),
        token=query["t"][0],
    )
    assert result["decision"] == "approve"
    with pytest.raises(Exception):
        approval_link_service.consume(
            db,
            item.id,
            "approve",
            expires=int(query["e"][0]),
            token=query["t"][0],
        )


def test_wechat_scan_binding_persists_secret_encrypted(db, monkeypatch):
    session = wechat_bind_service.create_binding(
        db, provider="wecom_webhook", base_url="https://example.com",
    )
    assert session["qr_content"] == f"https://example.com/api/public/wechat-bind/{session['token']}"

    result = wechat_bind_service.complete_binding(
        db,
        session["token"],
        provider="wecom_webhook",
        target="https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=test-key",
        topic_or_uid="ops",
    )
    assert result["bound"] is True

    state_row = (
        db.query(SystemConfig)
        .filter(SystemConfig.config_key == "autoloop_state")
        .first()
    )
    assert state_row is not None
    state = json.loads(state_row.config_value)
    assert state["wechat_push"]["enabled"] is True
    assert state["wechat_push"]["target"].startswith("gAAAA")
    assert "test-key" not in state_row.config_value

    with pytest.raises(Exception):
        wechat_bind_service.complete_binding(
            db,
            session["token"],
            provider="wecom_webhook",
            target="https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=another",
        )


def test_wechat_bind_page_requires_post_and_uses_api_path(db):
    from app.api.v1 import public_wechat_bind

    session = wechat_bind_service.create_binding(
        db, provider="wecom_webhook", base_url="https://example.com",
    )
    page = public_wechat_bind.wechat_bind_page(session["token"], db)
    body = page.body.decode()
    assert page.status_code == 200
    assert 'method="post"' in body
    assert f'/api/public/wechat-bind/{session["token"]}/complete' in body
    assert "no-store" in page.headers["cache-control"]

    done = public_wechat_bind.wechat_bind_complete(
        session["token"],
        provider="wecom_webhook",
        target="https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=page-test",
        topic_or_uid="",
        db=db,
    )
    assert done.status_code == 200
    assert "绑定成功" in done.body.decode()


def test_approval_link_confirm_page_never_consumes_on_get(db, super_admin_user):
    from urllib.parse import parse_qs, urlparse

    from app.api.v1 import public_approval

    item = ApprovalItem(
        title="修改生产配置",
        action="production_config.update",
        resource="production:config",
        risk_level="critical",
        status="pending",
        decision="escalate",
    )
    db.add(item)
    db.commit()

    links = approval_link_service.build_links(item.id, base_url="https://example.com")
    query = parse_qs(urlparse(links["approve"]).query)
    page = public_approval.approval_confirm_page(
        item.id, "approve", int(query["e"][0]), query["t"][0], db,
    )
    body = page.body.decode()
    assert page.status_code == 200
    assert "确认批准审批" in body
    assert 'method="post"' in body
    assert db.get(ApprovalItem, item.id).status == "pending"

    done = public_approval.consume_approval_link(
        item.id, "approve", int(query["e"][0]), query["t"][0], db,
    )
    assert done.status_code == 200
    db.expire_all()
    assert db.get(ApprovalItem, item.id).status == "approved"


def test_auto_approved_item_always_dispatches_review_subagent(db, admin_user, monkeypatch):
    calls = []

    def fake_dispatch(session, item, actor):
        calls.append(item.id)
        return "msg_review_1"

    monkeypatch.setattr(approval_service, "_dispatch_auto_review", fake_dispatch)
    item = approval_service.create_or_auto_decide(
        db,
        title="读取审计列表",
        action="audit.list",
        resource="audit",
        risk_level="low",
        decision="allow",
        reason="只读操作",
        actor=admin_user,
    )
    assert item.status == "auto_approved"
    assert calls == [item.id]
    assert item.decision_reason.endswith("已派审查子 Agent 复核")


def test_trust_current_ip_unblocks_and_is_idempotent(db, super_admin_user):
    from app.services import copilot_security_service

    first = copilot_security_service.trust_current_ip(
        db, actor=super_admin_user, client_ip="203.0.113.77",
    )
    assert first["added"] is True
    assert "203.0.113.77" in first["allowlist"]

    second = copilot_security_service.trust_current_ip(
        db, actor=super_admin_user, client_ip="203.0.113.77",
    )
    assert second["added"] is False
    assert second["allowlist"].count("203.0.113.77") == 1

    with pytest.raises(Exception):
        copilot_security_service.trust_current_ip(
            db, actor=super_admin_user, client_ip="not-an-ip",
        )


def test_auto_block_uses_executor_candidate_ids(db, monkeypatch):
    from app.services import secops_service

    calls = []

    def fake_run(_db, _actor, action, params):
        calls.append((action, params))
        return {"ok": True}

    monkeypatch.setattr(secops_service, "_run", fake_run)
    candidates = [
        {"candidate_id": "a" * 32},
        {"candidate_id": "b" * 32},
        {"candidate_id": "c" * 32},
        {"candidate_id": "d" * 32},
    ]
    result = secops_service.apply_anomaly_candidates(db, candidates, reason="巡检自动封禁")
    assert result["requested"] == 4
    assert result["errors"] == []
    assert calls[0][0] == "security_block_apply_anomalies"
    assert [row["candidate_id"] for row in calls[0][1]["decisions"]] == ["a" * 32, "b" * 32, "c" * 32]
    assert all(row["reason"] == "巡检自动封禁" for row in calls[0][1]["decisions"])
    # 第 4 个候选单独一批，仍只提交候选编号，不存在 ip/duration 参数。
    assert [row["candidate_id"] for row in calls[1][1]["decisions"]] == ["d" * 32]


@pytest.mark.parametrize(
    "capability",
    ["users.toggle_status", "users.reset_password", "users.set_legacy_role", "rbac.users.roles.assign"],
)
def test_production_user_data_writes_require_super_admin(db, capability):
    item = ApprovalItem(
        title="生产用户数据变更",
        action="responses.admin_execute_capability",
        resource="response_run:test",
        risk_level="critical",
        status="pending",
        request_json=json.dumps({"arguments": {"capability": capability}}),
    )
    assert approval_service.requires_super_admin(db, item) is True


def test_non_user_business_data_stays_auto_approved(db):
    item = ApprovalItem(
        title="更新内部项目",
        action="project.update",
        resource="project:1",
        risk_level="medium",
        status="pending",
    )
    assert approval_service.requires_super_admin(db, item) is False


def test_approval_groups_keep_protected_items_hidden_from_second_admin(db, admin_user, super_admin_user):
    normal = ApprovalItem(
        title="更新项目", action="project.update", resource="project:1",
        risk_level="medium", status="pending",
    )
    protected = ApprovalItem(
        title="删除生产用户", action="production.delete", resource="production:user",
        risk_level="critical", status="pending",
    )
    db.add_all([normal, protected])
    db.commit()

    assert approval_service.approval_group(db, admin_user, normal) == approval_service.APPROVAL_GROUP_ACTIONABLE
    assert approval_service.approval_group(db, admin_user, protected) == approval_service.APPROVAL_GROUP_HIDDEN
    assert approval_service.approval_group(db, super_admin_user, protected) == approval_service.APPROVAL_GROUP_PROTECTED


@pytest.mark.parametrize(
    ("action", "resource", "capability", "expected"),
    [
        ("project.update", "project:1", "", "other"),
        ("knowledge.activate", "agent_knowledge_doc:1", "", "other"),
        ("production.delete", "database:prod", "", "core_prod_delete"),
        ("server_ops:restore_database", "production:db", "", "server_ops"),
        ("responses.admin_execute_capability", "response_run:x", "users.toggle_status", "prod_user_data"),
        ("responses.admin_execute_capability", "response_run:x", "rbac.users.roles.assign", "prod_user_data"),
        ("unknown.action", "mystery", "", "unknown"),
    ],
)
def test_approval_data_class_and_human_boundary(db, action, resource, capability, expected):
    request = json.dumps({"arguments": {"capability": capability}}) if capability else "{}"
    item = ApprovalItem(
        title="分类验收", action=action, resource=resource, risk_level="medium",
        status="pending", request_json=request,
    )
    assert approval_service.approval_data_class(item) == expected
    assert approval_service.requires_super_admin(db, item) is (expected in {
        "prod_user_data", "core_prod_delete", "server_ops", "other_manual", "unknown",
    })


def test_project_delete_capability_path_stays_manual(db):
    item = ApprovalItem(
        title="删除项目", action="responses.admin_execute_capability",
        resource="admin_capability:project.delete", risk_level="high", status="pending",
        request_json=json.dumps({"arguments": {"capability": "project.delete"}}),
    )
    assert approval_service.approval_data_class(item) == "other_manual"
    assert approval_service.requires_super_admin(db, item) is True


def test_user_data_classification_matches_action_and_capability_paths(db):
    action_item = ApprovalItem(
        title="改用户", action="users.toggle_status", resource="user:1",
        risk_level="high", status="pending", request_json="{}",
    )
    capability_item = ApprovalItem(
        title="改用户", action="responses.admin_execute_capability", resource="run:1",
        risk_level="high", status="pending",
        request_json=json.dumps({"arguments": {"capability": "users.toggle_status"}}),
    )
    assert approval_service.approval_data_class(action_item) == "prod_user_data"
    assert approval_service.approval_data_class(capability_item) == "prod_user_data"
    assert approval_service.requires_super_admin(db, capability_item) is True


def test_expire_stale_pending_rejects_without_approving(db):
    from datetime import datetime, timedelta

    item = ApprovalItem(
        title="旧审批", action="project.update", resource="project:1", risk_level="low",
        status="pending", request_json="{}", create_time=datetime.now() - timedelta(days=8),
    )
    db.add(item)
    db.commit()
    assert approval_service.expire_stale_pending(db, days=7) == 1
    db.refresh(item)
    assert item.status == "rejected"
    assert item.decision == "deny"
    assert "过期" in item.decision_reason
    from app.models.audit_log import AuditLog
    assert db.query(AuditLog).filter_by(action="approval_stale_expiry").count() == 1


@pytest.mark.parametrize("action", [
    "responses.update_project",
    "responses.start_review",
    "responses.create_agent_team",
    "responses.save_knowledge_note",
    "responses.start_roundtable_discussion",
    "responses.control_roundtable_discussion",
])
def test_non_protected_responses_actions_auto_approve(db, admin_user, monkeypatch, action):
    monkeypatch.setattr(approval_service, "_dispatch_auto_review", lambda *args: "")
    item = approval_service.create_or_auto_decide(
        db, title=action, action=action, resource="run:1", risk_level="medium",
        decision="escalate", reason="需要审批", actor=admin_user,
    )
    assert item.status == "auto_approved"
    assert "自动审批" in item.decision_reason


@pytest.mark.parametrize(("action", "payload"), [
    ("responses.admin_execute_operation", {}),
    ("responses.admin_execute_capability", {"arguments": {"capability": "users.toggle_status"}}),
])
def test_protected_responses_actions_stay_pending(db, admin_user, action, payload):
    item = approval_service.create_or_auto_decide(
        db, title=action, action=action, resource="run:1", risk_level="critical",
        decision="escalate", reason="需要审批", request=payload, actor=admin_user,
    )
    assert item.status == "pending"
    assert approval_service.requires_super_admin(db, item) is True


def test_all_response_tool_names_have_explicit_classification(db):
    from app.agents.tool_contracts import get_fixed_tool_names

    manual = {
        "admin_delete_user", "admin_delete_users", "admin_set_user_role",
        "change_own_password", "admin_execute_operation", "admin_execute_capability",
        "start_pentest_engagement", "create_pentest_engagement", "delete_project",
        "user_execute_capability",
    }
    names = set(get_fixed_tool_names()) | manual | {"import_remote_project"}
    for name in sorted(names):
        item = ApprovalItem(
            title=name, action=f"responses.{name}", resource="response_run:1",
            risk_level="medium", status="pending", request_json="{}",
        )
        classification = approval_service.approval_data_class(item)
        if name in manual:
            assert classification != "other", name
            assert approval_service.requires_super_admin(db, item) is True, name
        else:
            assert classification == "other", name
            assert approval_service.requires_super_admin(db, item) is False, name

    unknown = ApprovalItem(
        title="unknown", action="responses.new_unregistered_tool", resource="response_run:1",
        risk_level="medium", status="pending", request_json="{}",
    )
    assert approval_service.approval_data_class(unknown) == "unknown"
    assert approval_service.requires_super_admin(db, unknown) is True


@pytest.mark.parametrize("tool", [
    "admin_delete_user",
    "admin_delete_users",
    "admin_set_user_role",
    "change_own_password",
])
def test_user_data_response_tools_never_auto_approve(db, admin_user, tool):
    item = approval_service.create_or_auto_decide(
        db, title=tool, action=f"responses.{tool}", resource="response_run:1",
        risk_level="critical", decision="escalate", reason="删除/修改用户数据",
        actor=admin_user,
    )
    assert item.status == "pending"
    assert approval_service.requires_super_admin(db, item) is True


@pytest.mark.parametrize("capability", [
    "beta_codes.delete",
    "mcp.servers.delete",
    "report_templates.delete",
    "users.delete",
    "users.reset_password",
    "copilot_security.session_binding.reset",
])
def test_destructive_capabilities_stay_manual(db, capability):
    item = ApprovalItem(
        title=capability, action="responses.admin_execute_capability",
        resource="response_run:1", risk_level="critical", status="pending",
        request_json=json.dumps({"arguments": {"capability": capability}}),
    )
    assert approval_service.approval_data_class(item) in {"prod_user_data", "other_manual"}
    assert approval_service.requires_super_admin(db, item) is True


@pytest.mark.parametrize(("capability", "expected", "status"), [
    ("users.toggle_status", "unknown", "pending"),
    ("", "unknown", "pending"),
    ("totally.unknown.capability", "unknown", "pending"),
    ("projects.list", "other", "auto_approved"),
    ("projects.create", "other", "auto_approved"),
    ("reviews.start", "other", "auto_approved"),
])
def test_user_execute_capability_is_classified_by_capability(db, admin_user, capability, expected, status):
    item = approval_service.create_or_auto_decide(
        db, title="用户能力", action="responses.user_execute_capability", resource="response_run:1",
        risk_level="high", decision="escalate", reason="能力执行",
        request={"arguments": {"capability": capability}}, actor=admin_user,
    )
    assert approval_service.approval_data_class(item) == expected
    assert item.status == status


def test_read_capability_detection_uses_last_segment_only():
    from app.services.admin_capability_registry import CAPABILITY_BY_CODE as ADMIN
    from app.services.user_capability_registry import CAPABILITY_BY_CODE as USER
    for code in list(ADMIN) + list(USER):
        if approval_service._is_read_capability(code):
            last = code.rsplit(".", 1)[-1]
            assert any(last == v or last.startswith(f"{v}_") for v in ("list", "get", "describe", "search", "recall")), code
    for code in ("budget.update", "target.delete", "projects.allowlist.set"):
        assert approval_service._is_read_capability(code) is False
