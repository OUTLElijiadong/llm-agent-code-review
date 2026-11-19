"""企业小菱运行 API 契约与路由层当前会话授权。"""

from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

from fastapi import FastAPI, Header
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.api.v1.enterprise_chat import router
from app.core.database import Base, get_db
from app.core.dependencies import get_current_user
from app.core.exceptions import AppError
from app.models.billing_admin_entitlement import BillingAdminEntitlementGrant
from app.models.billing_ledger import (
    BillingCreditBatch,
    BillingLimit,
    BillingOrder,
    BillingPaymentEvent,
    BillingRefund,
    BillingReservation,
    BillingReservationLimit,
    BillingReservationPart,
    BillingSubscription,
    BillingSubscriptionPeriod,
    BillingWallet,
)
from app.models.billing_wallet_subscription import BillingWalletSubscriptionDebit, BillingWalletSubscriptionDebitPart
from app.models.enterprise_assistant_runtime import EnterpriseAssistantApproval, EnterpriseAssistantRuntimeState
from app.models.enterprise_chat import EnterpriseAssistantRun, EnterpriseChatMessage, EnterpriseConversation
from app.models.enterprise_org import (
    Enterprise,
    EnterpriseAuditEvent,
    EnterpriseGroup,
    EnterpriseGroupMember,
    EnterpriseMember,
)
from app.models.system_config import SystemConfig
from app.models.user import User
from app.services import billing_rate_catalog_service
from app.services import enterprise_assistant_runtime_service as runtime
from app.services import enterprise_assistant_service as assistant_service
from app.services import enterprise_chat_service


def _client():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine, tables=[
        User.__table__, Enterprise.__table__, EnterpriseMember.__table__,
        EnterpriseGroup.__table__, EnterpriseGroupMember.__table__,
        EnterpriseAuditEvent.__table__,
        EnterpriseConversation.__table__, EnterpriseChatMessage.__table__,
        EnterpriseAssistantRun.__table__, EnterpriseAssistantRuntimeState.__table__,
        EnterpriseAssistantApproval.__table__,
        BillingOrder.__table__, BillingPaymentEvent.__table__,
        BillingRefund.__table__, BillingSubscription.__table__, BillingSubscriptionPeriod.__table__,
        BillingWallet.__table__, BillingCreditBatch.__table__, BillingLimit.__table__,
        BillingReservation.__table__, BillingReservationLimit.__table__, BillingReservationPart.__table__,
        BillingWalletSubscriptionDebit.__table__, BillingWalletSubscriptionDebitPart.__table__,
        BillingAdminEntitlementGrant.__table__, SystemConfig.__table__,
    ])
    db = sessionmaker(bind=engine, expire_on_commit=False)()
    db.add_all([
        User(id=1, username="owner", password="x", role="user", status=1),
        User(id=2, username="employee", password="x", role="user", status=1),
        User(id=3, username="outsider", password="x", role="user", status=1),
    ])
    db.flush()
    db.add_all([
        Enterprise(id=10, name="甲公司", owner_id=1, seat_limit=5, status="active", paid_order_id="p1"),
        EnterpriseMember(enterprise_id=10, user_id=1, role="owner", status="active"),
        EnterpriseMember(enterprise_id=10, user_id=2, role="member", status="active"),
        EnterpriseGroup(id=100, enterprise_id=10, name="研发组", status="active"),
        EnterpriseGroupMember(enterprise_id=10, group_id=100, user_id=2, role="member", status="active"),
    ])
    db.commit()
    room = enterprise_chat_service.open_conversation(db, 10, 1, "company")
    message = enterprise_chat_service.send_message(db, 10, 2, room.id, "assistant-result", "小菱结果")
    app = FastAPI()
    app.include_router(router)

    @app.exception_handler(AppError)
    async def handle_app_error(_, exc):
        return JSONResponse(status_code=exc.http_status, content={"message": exc.message})

    app.dependency_overrides[get_db] = lambda: db
    def current_user(x_test_user: int = Header()):
        return db.get(User, x_test_user)

    app.dependency_overrides[get_current_user] = current_user
    return engine, db, TestClient(app), room, message


def test_run_status_response_contract_and_runtime_authorization(monkeypatch):
    engine, db, client, room, message = _client()
    calls = []

    def status(_db, **kwargs):
        calls.append(kwargs)
        return {
            "run_id": "ear_test", "status": "waiting_input", "message": message,
            "pending": {"kind": "input", "call_id": "call-1", "operation": "ask_user", "approval_id": None,
                        "question": "需要补充哪一项？"},
            "error": None, "recoverable": False, "initiator_user_id": 2,
        }

    monkeypatch.setattr(runtime, "get_run_status", status)
    url = f"/enterprises/10/conversations/{room.id}/assistant-runs/ear_test"
    response = client.get(url, headers={"x-test-user": "2"})
    assert response.status_code == 200
    data = response.json()["data"]
    assert data["assistant_mode"] == "enterprise_agent_runtime"
    assert data["run_id"] == "ear_test"
    assert data["status"] == "waiting_input"
    assert data["pending"] == {
        "kind": "input", "call_id": "call-1", "operation": "ask_user", "approval_id": None,
        "question": "需要补充哪一项？",
    }
    assert data["message"]["content"] == "小菱结果"
    assert calls[0]["user_id"] == 2 and calls[0]["conversation_id"] == room.id
    client.close()
    db.close()
    engine.dispose()


def test_active_run_list_returns_call_id_for_refresh_and_scopes_to_room(monkeypatch):
    engine, db, client, room, message = _client()
    monkeypatch.setattr(runtime, "list_active_runs", lambda _db, **_: [{
        "run_id": "ear_test", "status": "waiting_input", "message": message,
        "pending": {"kind": "input", "call_id": "call-2", "operation": "ask_user",
                    "approval_id": None, "question": "补充信息"},
        "error": None, "recoverable": False, "initiator_user_id": 2, "source_message_id": 1,
    }])
    response = client.get(
        f"/enterprises/10/conversations/{room.id}/assistant-runs", headers={"x-test-user": "2"},
    )
    assert response.status_code == 200
    item = response.json()["data"]["items"][0]
    assert item["pending"]["call_id"] == "call-2"
    assert item["pending"]["kind"] == "input"
    assert item["assistant_mode"] == "enterprise_agent_runtime"
    client.close()
    db.close()
    engine.dispose()


def test_start_route_returns_queued_contract_and_schedules_background_runner(monkeypatch):
    engine, db, client, room, message = _client()
    scheduled = []
    attempted = []

    async def enqueue(_db, **kwargs):
        attempted.append(kwargs)
        return {"run_id": "ear_queued", "status": "queued", "message": message, "pending": None,
                "recoverable": True, "initiator_user_id": 2}

    async def background(received_engine, **kwargs):
        scheduled.append((received_engine, kwargs))

    monkeypatch.setattr(runtime, "run_for_message", enqueue)
    monkeypatch.setattr(runtime, "execute_queued_run", background)
    url = f"/enterprises/10/conversations/{room.id}/assistant-runs"
    headers, payload = {"x-test-user": "2"}, {"source_message_id": message.id}
    assert client.post(url, headers=headers, json=payload).status_code == 403
    assert not attempted and not scheduled
    actor = db.get(User, 2)
    actor._authenticated_token_version = int(actor.token_version)
    response = client.post(url, headers=headers, json=payload)
    assert response.status_code == 200
    assert attempted == [{"enterprise_id": 10, "conversation_id": room.id, "user_id": 2,
                         "source_message_id": message.id, "expected_token_version": actor.token_version}]
    data = response.json()["data"]
    assert (data["run_id"], data["status"], data["assistant_mode"]) == (
        "ear_queued", "queued", "enterprise_agent_runtime",
    )
    assert len(scheduled) == 1
    received_engine, kwargs = scheduled[0]
    assert received_engine is engine
    assert kwargs == {"enterprise_id": 10, "conversation_id": room.id, "run_public_id": "ear_queued"}
    client.close()
    db.close()
    engine.dispose()


def test_approval_routes_require_enterprise_admin_and_return_decision_contract(monkeypatch):
    engine, db, client, room, message = _client()

    async def decision(_db, **_kwargs):
        return {"run_id": "ear_test", "status": "completed", "message": message, "pending": None}

    monkeypatch.setattr(runtime, "list_pending_approvals", lambda _db, **_: [{
        "id": 7, "run_id": "ear_test", "conversation_id": room.id, "group_id": None,
        "initiator_user_id": 2, "required_role": "enterprise_admin", "tool": "propose_enterprise_announcement",
        "title": "维护公告", "content": "今晚维护", "status": "pending", "create_time": None,
    }])
    monkeypatch.setattr(runtime, "decide_approval", decision)

    denied = client.get("/enterprises/10/conversations/assistant-approvals", headers={"x-test-user": "2"})
    assert denied.status_code == 403
    allowed = client.get("/enterprises/10/conversations/assistant-approvals", headers={"x-test-user": "1"})
    assert allowed.status_code == 200
    approval = allowed.json()["data"]["items"][0]
    assert approval["required_role"] == "enterprise_admin"
    assert approval["title"] == "维护公告"

    decision = client.post(
        "/enterprises/10/conversations/assistant-approvals/7/decision",
        headers={"x-test-user": "1"}, json={"decision": "approve", "reason": "已核对"},
    )
    assert decision.status_code == 200
    data = decision.json()["data"]
    assert (data["approval_id"], data["decision"], data["run_id"], data["status"]) == (
        7, "approve", "ear_test", "completed",
    )
    assert data["message"]["content"] == "小菱结果"
    client.close()
    db.close()
    engine.dispose()


def test_company_admin_can_stop_group_run_without_reading_or_retrying_group_content():
    engine, db, client, _company_room, _company_message = _client()
    group_room = enterprise_chat_service.open_conversation(db, 10, 2, "group", group_id=100)
    source = enterprise_chat_service.send_message(db, 10, 2, group_room.id, "source-group", "@小菱 执行任务")
    run = EnterpriseAssistantRun(
        public_id="ear_group_admin", request_key="enterprise-assistant:ear_group_admin",
        enterprise_id=10, conversation_id=group_room.id, group_id=100, initiator_user_id=2,
        source_message_id=source.id, status="queued", prompt_sha256="0" * 64,
    )
    db.add(run)
    db.flush()
    db.add(EnterpriseAssistantRuntimeState(
        assistant_run_id=run.id, enterprise_id=10, conversation_id=group_room.id, group_id=100,
        initiator_user_id=2, source_message_id=source.id, status="queued",
        checkpoint_json='{"run_id":"ear_group_admin","model":"test","transcript":[],"tools":[],"status":"queued"}',
        permission_snapshot_json="{}", permission_snapshot_sha256="0" * 64,
        lease_generation=0, billing_invocation_count=0, version=1,
    ))
    db.commit()
    base = f"/enterprises/10/conversations/{group_room.id}"

    assert client.get(f"{base}/messages", headers={"x-test-user": "1"}).status_code == 403
    listed = client.get(f"{base}/assistant-runs", headers={"x-test-user": "1"})
    assert listed.status_code == 200
    item = listed.json()["data"]["items"][0]
    assert item["run_id"] == run.public_id and item["status"] == "queued"
    assert not {"message", "pending", "source_message_id", "initiator_user_id"}.intersection(item)

    status = client.get(f"{base}/assistant-runs/{run.public_id}", headers={"x-test-user": "1"})
    assert status.status_code == 200
    assert status.json()["data"]["status"] == "queued"
    assert "message" not in status.json()["data"]

    retry = client.post(f"{base}/assistant-runs/{run.public_id}/retry", headers={"x-test-user": "1"})
    assert retry.status_code == 403
    cancelled = client.post(
        f"{base}/assistant-runs/{run.public_id}/cancel", headers={"x-test-user": "1"},
        json={"reason": "停止小组中的异常任务"},
    )
    assert cancelled.status_code == 200
    payload = cancelled.json()["data"]
    assert payload["status"] == "cancelled" and payload["can_cancel"] is False
    assert "message" not in payload
    assert db.query(EnterpriseAssistantRuntimeState).filter_by(assistant_run_id=run.id).one().status == "cancelled"
    audit = db.query(EnterpriseAuditEvent).filter_by(
        enterprise_id=10, actor_id=1, action="assistant_run_cancelled", subject_user_id=2, group_id=100,
    ).one()
    assert audit.detail == {"run_id": run.public_id, "reason": "停止小组中的异常任务"}

    outsider = client.get(f"{base}/assistant-runs/{run.public_id}", headers={"x-test-user": "3"})
    assert outsider.status_code == 403
    client.close()
    db.close()
    engine.dispose()


def test_message_capability_uses_current_room_actor_and_approved_rate(monkeypatch):
    engine, db, client, company, _ = _client()
    actor = db.get(User, 2)
    actor._authenticated_token_version = int(actor.token_version)
    group = enterprise_chat_service.open_conversation(db, 10, 2, "group", group_id=100)
    headers = {"x-test-user": "2"}
    company_url = f"/enterprises/10/conversations/{company.id}/messages"
    group_url = f"/enterprises/10/conversations/{group.id}/messages"
    monkeypatch.setattr(assistant_service.settings, "billing_commercial_metering_ready", True)
    monkeypatch.setattr(assistant_service, "_require_subscription", lambda *_a: None)
    monkeypatch.setattr(assistant_service, "resolve_api_config", lambda _db: SimpleNamespace(
        billing_eligible=True, api_key="test-fixture", base_url="https://api.deepseek.com",
        provider="deepseek", source="global", model="deepseek-flash",
    ))
    monkeypatch.setattr(billing_rate_catalog_service, "rate_snapshot", lambda _db, _model: None)
    now = datetime.now(timezone.utc).replace(tzinfo=None)
    wallet = BillingWallet(owner_type="enterprise", owner_id=10)
    db.add(wallet)
    db.flush()
    db.add_all([
        BillingCreditBatch(wallet_id=wallet.id, grant_key="test-message-capability", kind="subscription",
                           issued_milli=100_000, remaining_milli=100_000),
        BillingLimit(limit_key="group-only", enterprise_id=10, group_id=100, user_id=2,
                     period_start=now - timedelta(days=1), period_end=now + timedelta(days=1),
                     limit_milli=100_000),
    ])
    db.commit()

    assert client.get(group_url, headers=headers).json()["data"]["assistant_available"] is True
    assert client.get(company_url, headers=headers).json()["data"]["assistant_available"] is False
    member = db.query(EnterpriseMember).filter_by(enterprise_id=10, user_id=2).one()
    member.default_group_id = 100
    db.commit()
    assert client.get(company_url, headers=headers).json()["data"]["assistant_available"] is True
    limit = db.query(BillingLimit).filter_by(limit_key="group-only").one()
    limit.accounting_version = 1
    limit.reserved_milli = limit.limit_milli
    db.commit()
    assert client.get(group_url, headers=headers).json()["data"]["assistant_available"] is False
    assert client.get(company_url, headers=headers).json()["data"]["assistant_available"] is False
    limit.reserved_milli = 0
    db.commit()

    def unavailable_rate(_db, _model):
        raise billing_rate_catalog_service.RateCatalogError("缺少批准价格证据")

    monkeypatch.setattr(billing_rate_catalog_service, "rate_snapshot", unavailable_rate)
    assert assistant_service._model_config(db)[1] == "deepseek-flash"
    result = client.post(company_url, headers=headers, json={
        "client_message_id": "ordinary-message", "content": "正常聊天",
    })
    assert result.status_code == 200
    assert result.json()["data"]["assistant_available"] is False
    assert result.json()["data"]["message"]["content"] == "正常聊天"
    result = client.get(company_url, headers=headers)
    assert result.json()["data"]["assistant_available"] is False
    assert any(row["client_message_id"] == "ordinary-message" for row in result.json()["data"]["items"])
    client.close()
    db.close()
    engine.dispose()


def test_billing_context_previews_current_user_group_for_text_path_without_authorizing_payment():
    engine, db, client, room, _ = _client()
    member = db.query(EnterpriseMember).filter_by(enterprise_id=10, user_id=2).one()
    member.default_group_id = 100
    actor = db.get(User, 2)
    actor._authenticated_token_version = int(actor.token_version)
    db.commit()
    url = f"/enterprises/10/conversations/{room.id}/assistant-billing-context"
    response = client.get(url, headers={"x-test-user": "2"})
    assert response.status_code == 200
    assert response.json()["data"] == {
        "status": "group", "group_id": 100, "group_name": "研发组", "enabled": True,
    }
    member.default_group_id = None
    db.commit()
    response = client.get(url, headers={"x-test-user": "2"})
    assert response.status_code == 200
    assert response.json()["data"] == {
        "status": "default_group_required", "group_id": None, "group_name": None, "enabled": True,
    }
    db.query(EnterpriseGroupMember).filter_by(enterprise_id=10, user_id=2, group_id=100).one().status = "removed"
    db.commit()
    response = client.get(url, headers={"x-test-user": "2"})
    assert response.status_code == 200
    assert response.json()["data"] == {
        "status": "unassigned", "group_id": None, "group_name": None, "enabled": True,
    }
    client.close()
    db.close()
    engine.dispose()


def test_billing_context_enforces_direct_membership_and_current_account_token():
    engine, db, client, _, _ = _client()
    db.add(EnterpriseMember(enterprise_id=10, user_id=3, role="member", status="active"))
    db.commit()
    direct = enterprise_chat_service.open_conversation(db, 10, 1, "direct", other_user_id=2)
    url = f"/enterprises/10/conversations/{direct.id}/assistant-billing-context"
    actor = db.get(User, 2)
    outsider = db.get(User, 3)
    actor._authenticated_token_version = int(actor.token_version)
    outsider._authenticated_token_version = int(outsider.token_version)
    assert client.get(url, headers={"x-test-user": "3"}).status_code == 403
    actor._authenticated_token_version += 1
    assert client.get(url, headers={"x-test-user": "2"}).status_code == 403
    actor._authenticated_token_version -= 1
    db.query(EnterpriseMember).filter_by(enterprise_id=10, user_id=2).one().status = "removed"
    db.commit()
    assert client.get(url, headers={"x-test-user": "2"}).status_code == 403
    assert client.get(f"/enterprises/11/conversations/{direct.id}/assistant-billing-context",
                      headers={"x-test-user": "2"}).status_code in {403, 404}
    client.close()
    db.close()
    engine.dispose()


def test_source_client_message_recovery_is_scoped_current_and_includes_terminal_runs(monkeypatch):
    engine, db, client, room, source = _client()

    def current_user(x_test_user: int = Header(), x_token_version: int = Header(default=0)):
        user = db.get(User, x_test_user)
        user._authenticated_token_version = x_token_version
        return user

    client.app.dependency_overrides[get_current_user] = current_user
    run = EnterpriseAssistantRun(
        public_id="ear_recovery", request_key="enterprise-assistant:ear_recovery",
        enterprise_id=10, conversation_id=room.id, initiator_user_id=2,
        source_message_id=source.id, status="completed", prompt_sha256="0" * 64,
    )
    db.add(run); db.flush()
    db.add(EnterpriseAssistantRuntimeState(
        assistant_run_id=run.id, enterprise_id=10, conversation_id=room.id,
        initiator_user_id=2, source_message_id=source.id, status="completed",
        checkpoint_json='{"run_id":"ear_recovery","model":"test","transcript":[],"tools":[],"status":"completed"}',
        permission_snapshot_json="{}", permission_snapshot_sha256="0" * 64,
        lease_generation=0, billing_invocation_count=0, version=1,
    ))
    db.add(EnterpriseChatMessage(
        enterprise_id=10, conversation_id=room.id, sender_id=None, sender_type="assistant",
        assistant_run_id=run.id, client_message_id="ear_recovery", content="模型答复",
    ))
    db.commit()
    direct = enterprise_chat_service.open_conversation(db, 10, 2, "direct", other_user_id=1)
    private_source = enterprise_chat_service.send_message(db, 10, 2, direct.id, "private-key", "不返回的私聊正文")
    group = enterprise_chat_service.open_conversation(db, 10, 2, "group", group_id=100)
    enterprise_chat_service.send_message(db, 10, 2, group.id, "group-key", "不返回的小组正文")
    db.add_all([
        Enterprise(id=20, name="乙公司", owner_id=3, seat_limit=3, status="active", paid_order_id="p2"),
        EnterpriseMember(enterprise_id=20, user_id=3, role="owner", status="active"),
    ])
    db.commit()
    url = f"/enterprises/10/conversations/{room.id}/assistant-runs"
    try:
        ordinary = client.get(url, headers={"x-test-user": "2"})
        assert ordinary.status_code == 200
        assert set(ordinary.json()["data"]) == {"items", "assistant_mode"}
        response = client.get(url, headers={"x-test-user": "2"}, params={"source_client_message_id": "assistant-result"})
        assert response.status_code == 200
        data = response.json()["data"]
        assert data["source_message_id"] == source.id
        assert data["items"][0]["run_id"] == "ear_recovery"
        assert data["items"][0]["status"] == "completed"
        assert data["items"][0]["message"]["content"] == "模型答复"
        assert source.content not in response.text
        absent = client.get(url, headers={"x-test-user": "2"}, params={"source_client_message_id": "missing"})
        assert absent.status_code == 200 and absent.json()["data"]["source_message_id"] is None
        assert absent.json()["data"]["items"] == []
        different_case = client.get(url, headers={"x-test-user": "2"},
                                    params={"source_client_message_id": "ASSISTANT-RESULT"})
        assert different_case.json()["data"]["source_message_id"] is None
        # A room participant may recover only their own message, even with a known key.
        other = client.get(url, headers={"x-test-user": "1"}, params={"source_client_message_id": "assistant-result"})
        assert other.status_code == 200 and other.json()["data"]["source_message_id"] is None
        private_url = f"/enterprises/10/conversations/{direct.id}/assistant-runs"
        found_without_run = client.get(private_url, headers={"x-test-user": "2"},
                                       params={"source_client_message_id": "private-key"})
        assert found_without_run.status_code == 200
        assert found_without_run.json()["data"]["source_message_id"] == private_source.id
        assert found_without_run.json()["data"]["items"] == []
        assert "不返回的私聊正文" not in found_without_run.text
        assert client.get(private_url, headers={"x-test-user": "3"},
                          params={"source_client_message_id": "private-key"}).status_code == 403
        group_url = f"/enterprises/10/conversations/{group.id}/assistant-runs"
        assert client.get(group_url, headers={"x-test-user": "1"},
                          params={"source_client_message_id": "group-key"}).status_code == 403
        assert client.get(f"/enterprises/20/conversations/{room.id}/assistant-runs", headers={"x-test-user": "3"},
                          params={"source_client_message_id": "assistant-result"}).status_code == 404
        for params in ([('source_client_message_id', '')], [('source_client_message_id', 'x' * 81)],
                       [('source_client_message_id', 'assistant-result'), ('source_client_message_id', 'private-key')]):
            assert client.get(url, headers={"x-test-user": "2"}, params=params).status_code == 422
        with monkeypatch.context() as patched:
            patched.setattr("app.services.billing_checkout_service.enterprise_subscription_status", lambda *_: "expired")
            assert client.get(url, headers={"x-test-user": "2"},
                              params={"source_client_message_id": "assistant-result"}).status_code == 403
        group_member = db.query(EnterpriseGroupMember).filter_by(enterprise_id=10, group_id=100, user_id=2).one()
        group_member.status = "removed"; db.commit()
        assert client.get(group_url, headers={"x-test-user": "2"},
                          params={"source_client_message_id": "group-key"}).status_code == 403
        db.get(User, 2).token_version = 1; db.commit()
        assert client.get(url, headers={"x-test-user": "2"},
                          params={"source_client_message_id": "assistant-result"}).status_code == 403
        db.query(EnterpriseMember).filter_by(enterprise_id=10, user_id=2).one().status = "removed"
        db.commit()
        assert client.get(url, headers={"x-test-user": "2", "x-token-version": "1"},
                          params={"source_client_message_id": "assistant-result"}).status_code == 403
    finally:
        client.close(); db.close(); engine.dispose()


def test_source_client_message_recovery_keeps_legacy_completed_receipt():
    engine, db, client, room, source = _client()
    def current_user(x_test_user: int = Header()):
        user = db.get(User, x_test_user)
        user._authenticated_token_version = 0
        return user
    client.app.dependency_overrides[get_current_user] = current_user
    source.content = "@小菱 历史问题"
    db.commit()
    run = EnterpriseAssistantRun(public_id="ear_legacy", request_key="legacy-recovery", enterprise_id=10,
        conversation_id=room.id, initiator_user_id=2, source_message_id=source.id,
        status="completed", prompt_sha256="0" * 64)
    db.add(run); db.flush()
    db.add(EnterpriseChatMessage(enterprise_id=10, conversation_id=room.id, sender_type="assistant",
        assistant_run_id=run.id, client_message_id=run.public_id, content="历史答复"))
    db.commit()
    try:
        response = client.get(f"/enterprises/10/conversations/{room.id}/assistant-runs",
            headers={"x-test-user": "2"}, params={"source_client_message_id": source.client_message_id})
        assert response.status_code == 200
        data = response.json()["data"]
        assert data["source_message_id"] == source.id
        assert data["items"][0]["run_id"] == run.public_id
        assert data["items"][0]["status"] == "completed"
        assert data["items"][0]["source_message_id"] == data["source_message_id"] == source.id
        assert data["items"][0]["message"]["content"] == "历史答复"
        assert data["items"][0]["pending"] is None
        assert source.content not in response.text
        replay = client.post(f"/enterprises/10/conversations/{room.id}/assistant-runs",
                             headers={"x-test-user": "2"}, json={"source_message_id": source.id})
        assert replay.status_code == 200
        assert replay.json()["data"]["run_id"] == run.public_id
        assert "source_message_id" not in replay.json()["data"]
    finally:
        client.close(); db.close(); engine.dispose()


def test_source_client_message_recovery_rejects_unsafe_legacy_without_state():
    engine, db, client, room, source = _client()
    def current_user(x_test_user: int = Header()):
        user = db.get(User, x_test_user)
        user._authenticated_token_version = 0
        return user
    client.app.dependency_overrides[get_current_user] = current_user
    run = EnterpriseAssistantRun(public_id="ear_incomplete", request_key="incomplete-recovery", enterprise_id=10,
        conversation_id=room.id, initiator_user_id=2, source_message_id=source.id,
        status="running", prompt_sha256="0" * 64)
    db.add(run); db.commit()
    try:
        url = f"/enterprises/10/conversations/{room.id}/assistant-runs"
        params = {"source_client_message_id": source.client_message_id}
        response = client.get(url, headers={"x-test-user": "2"}, params=params)
        assert response.status_code == 409
        assert "运行" in response.json()["message"]
        run.status = "completed"; db.commit()
        no_answer = client.get(url, headers={"x-test-user": "2"}, params=params)
        assert no_answer.status_code == 409
        assert db.query(EnterpriseAssistantRun).filter_by(enterprise_id=10, conversation_id=room.id).count() == 1
    finally:
        client.close(); db.close(); engine.dispose()
