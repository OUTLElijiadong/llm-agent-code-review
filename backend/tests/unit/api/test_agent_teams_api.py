"""Agent Teams HTTP 认证、账户隔离和响应契约集成测试。"""

from __future__ import annotations

import json
from typing import Any, Optional

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.database import Base, get_db
from app.core.dependencies import get_current_user
from app.core.permission_codes import PermissionCode
from app.main import app
from app.models.rbac import Permission, Role, RolePermission, UserRole
from app.models.user import User
from app.schemas.agent_team import AgentTeamCreateIn
from app.services import agent_supervisor_service, agent_team_service


def _team_payload(*, surface: str = "user", session_id: str = "session-owner-1") -> dict[str, Any]:
    return {
        "surface": surface,
        "session_id": session_id,
        "title": "HTTP 团队验收",
        "objective": "验证账户隔离和统一响应契约",
        "members": [
            {
                "member_key": "analyzer",
                "display_name": "分析 Agent",
                "address": "agent:project_analyzer",
                "role": "worker",
            },
            {
                "member_key": "verifier",
                "display_name": "验证 Agent",
                "address": "agent:code_reviewer",
                "role": "verifier",
            },
        ],
        "tasks": [
            {
                "task_key": "analyze",
                "member_key": "analyzer",
                "title": "分析项目",
                "instructions": "分析结构化输入",
                "depends_on": [],
            },
            {
                "task_key": "verify",
                "member_key": "verifier",
                "title": "独立验证",
                "instructions": "核对前置结果和证据",
                "depends_on": ["analyze"],
            },
        ],
        "max_active_children": 3,
        "max_attempts": 3,
    }


def _data(response, *, status_code: int = 200) -> Any:
    assert response.status_code == status_code, response.text
    body = response.json()
    assert body["code"] == 0
    assert body["message"] == "ok"
    assert "data" in body
    return body["data"]


def _create_team_from_xiaoling(team_api, user: User, payload: dict[str, Any]) -> dict[str, Any]:
    """为读取/变更 API 用例构造已由小菱创建的团队状态。"""
    parsed = AgentTeamCreateIn.model_validate(payload)
    review = agent_supervisor_service.review_agent_team_plan(parsed.model_dump(mode="json"))
    return agent_team_service.create_team_from_xiaoling(
        team_api["db"], user, parsed,
        supervisor_plan_sha256=review["plan_sha256"] if review["needs_confirmation"] else "",
        supervisor_confirmed_by=int(user.id) if review["needs_confirmation"] else None,
    )


@pytest.fixture()
def team_api():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    session_factory = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)
    db = session_factory()
    owner = User(username="team-owner", password="x", email="owner@example.test", role="user", status=1)
    other = User(username="team-other", password="x", email="other@example.test", role="user", status=1)
    admin = User(username="team-admin", password="x", email="admin@example.test", role="admin", status=1)
    user_role = Role(name="普通用户", code="user", status="active", sort=100, is_builtin=1)
    chat_permission = Permission(
        code=PermissionCode.AGENT_CHAT,
        name="Agent 对话",
        module="agent",
        type="api",
    )
    db.add_all([owner, other, admin, user_role, chat_permission])
    db.flush()
    db.add(RolePermission(role_id=user_role.id, permission_id=chat_permission.id))
    db.add_all(
        [
            UserRole(user_id=owner.id, role_id=user_role.id),
            UserRole(user_id=other.id, role_id=user_role.id),
        ]
    )
    db.commit()

    def override_db():
        yield db

    def request(
        user: Optional[User],
        method: str,
        path: str,
        **kwargs: Any,
    ):
        app.dependency_overrides[get_db] = override_db
        if user is None:
            app.dependency_overrides.pop(get_current_user, None)
        else:
            app.dependency_overrides[get_current_user] = lambda: user
        return TestClient(app).request(method, path, **kwargs)

    yield {"owner": owner, "other": other, "admin": admin, "request": request, "db": db}

    app.dependency_overrides.pop(get_db, None)
    app.dependency_overrides.pop(get_current_user, None)
    db.close()
    engine.dispose()


def test_agent_teams_requires_authentication(team_api):
    response = team_api["request"](None, "GET", "/api/agent-teams")

    assert response.status_code == 401
    assert response.json()["code"] == 40100


def test_agent_teams_public_create_requires_xiaoling(team_api):
    """认证用户不能绕开小菱直接创建并排队执行子 Agent 团队。"""
    response = team_api["request"](
        team_api["owner"], "POST", "/api/agent-teams", json=_team_payload(),
    )

    assert response.status_code == 403
    assert "必须由小菱" in response.json()["message"]
    from app.models.agent_team import AgentTeam

    assert team_api["db"].query(AgentTeam).count() == 0


def test_high_risk_creation_is_automatic_and_execution_consent_is_account_bound(team_api):
    owner = team_api["owner"]
    payload = _team_payload()
    payload["tasks"][1]["input"] = {"external_target_url": "https://target.example"}
    parsed = AgentTeamCreateIn.model_validate(payload)
    review = agent_supervisor_service.review_agent_team_plan(parsed.model_dump(mode="json"))
    assert review["needs_confirmation"] is True
    assert review["risk_level"] == "high"

    # These are trusted service arguments; model/public payloads cannot supply consent.
    for confirmed_by in (None, int(team_api["other"].id), int(owner.id)):
        created = agent_team_service.create_team_from_xiaoling(
            team_api["db"], owner, parsed,
            supervisor_plan_sha256=review["plan_sha256"] if confirmed_by else "",
            supervisor_confirmed_by=confirmed_by,
        )
        assert created["status"] == "queued"
        event = created["events"][-1]
        assert event["actor_address"] == "agent:supervisor"
        expected = owner.id if confirmed_by == owner.id else None
        assert event["detail"]["confirmed_by_user_id"] == expected
        assert event["detail"]["authorized_high_risk_fingerprints"]

    with pytest.raises(agent_team_service.AgentTeamAccessError, match="计划"):
        agent_team_service.create_team_from_xiaoling(
            team_api["db"], owner, parsed, supervisor_plan_sha256="invalid-plan",
        )


def test_high_risk_team_retry_api_requires_exact_preview_and_account_confirmation(team_api):
    from app.models.agent_team import AgentTeamTask

    owner = team_api["owner"]
    payload = _team_payload()
    payload["tasks"][0]["input"] = {"external_target_url": "https://target.example"}
    payload["tasks"][0]["max_attempts"] = 1
    created = _create_team_from_xiaoling(team_api, owner, payload)
    claimed = agent_team_service.claim_next_task(team_api["db"], created["team_id"])
    agent_team_service.complete_task(
        team_api["db"], created["team_id"], claimed["task_id"], lease_token=claimed["lease_token"],
        result={"status": "failed", "summary": "外部读取首次失败", "retryable": False},
        success=False, error="外部读取首次失败",
    )
    strategy = "改用分段读取并先复核授权范围"
    body = {"task_keys": ["analyze"], "strategy_changes": {"analyze": strategy}}

    preview = _data(team_api["request"](
        owner, "POST", f"/api/agent-teams/{created['team_id']}/retry/preview", json=body,
    ))
    assert preview["requires_confirmation"] is True
    assert {item["task_key"] for item in preview["tasks"]} == {"analyze", "verify"}

    missing = team_api["request"](
        owner, "POST", f"/api/agent-teams/{created['team_id']}/retry", json=body,
    )
    assert missing.status_code == 409
    assert missing.json()["code"] == 40931

    changed_body = {
        **body,
        "strategy_changes": {"analyze": "改用新的采集策略并先复核授权范围"},
        "supervisor_plan_sha256": preview["plan_sha256"],
    }
    stale = team_api["request"](
        owner, "POST", f"/api/agent-teams/{created['team_id']}/retry", json=changed_body,
    )
    assert stale.status_code == 409
    assert stale.json()["code"] == 40931
    analyzed_task = team_api["db"].query(AgentTeamTask).filter_by(
        team_id=created["team_id"], task_key="analyze",
    ).one()
    assert analyzed_task.status == "failed"

    confirmed = _data(team_api["request"](
        owner,
        "POST",
        f"/api/agent-teams/{created['team_id']}/retry",
        json={**body, "supervisor_plan_sha256": preview["plan_sha256"]},
    ))
    assert confirmed["status"] == "queued"
    authorization = next(
        event for event in confirmed["events"]
        if event["event_type"] == "supervisor.retry_reauthorized"
    )
    assert authorization["detail"]["confirmed_by_user_id"] == owner.id


def test_agent_teams_plain_user_is_limited_to_own_account(team_api):
    request = team_api["request"]
    owner = team_api["owner"]
    other = team_api["other"]

    created = _create_team_from_xiaoling(team_api, owner, _team_payload())
    team_id = created["team_id"]
    assert created["user_id"] == owner.id
    assert created["surface"] == "user"
    assert created["status"] == "queued"
    assert created["max_active_children"] == 3
    assert created["counts"] == {
        "total": 2,
        "completed": 0,
        "running": 0,
        "queued": 2,
        "failed": 0,
        "blocked": 0,
    }
    assert {item["role"] for item in created["members"]} == {"worker", "verifier"}
    assert [item["task_key"] for item in created["tasks"]] == ["analyze", "verify"]
    assert created["events"][0]["event_type"] == "team.created"
    assert created["messages"] == []
    assert created["message_page"] == {
        "total": 0,
        "has_more": False,
        "next_before_id": None,
        "page_size": 500,
    }

    message_page = _data(
        request(
            owner,
            "GET",
            f"/api/agent-teams/{team_id}/messages",
            params={"limit": 1},
        )
    )
    assert message_page == {
        "items": [],
        "total": 0,
        "has_more": False,
        "next_before_id": None,
        "page_size": 1,
    }

    listed = _data(
        request(
            owner,
            "GET",
            "/api/agent-teams",
            params={"surface": "user", "session_id": "session-owner-1"},
        )
    )
    assert listed["total"] == 1
    assert [item["team_id"] for item in listed["items"]] == [team_id]

    hidden_list = _data(request(other, "GET", "/api/agent-teams"))
    assert hidden_list == {"items": [], "total": 0}
    hidden_detail = request(other, "GET", f"/api/agent-teams/{team_id}")
    assert hidden_detail.status_code == 404
    assert hidden_detail.json()["code"] == 40431
    hidden_messages = request(other, "GET", f"/api/agent-teams/{team_id}/messages")
    assert hidden_messages.status_code == 404
    assert hidden_messages.json()["code"] == 40431
    hidden_events = request(other, "GET", f"/api/agent-teams/{team_id}/events")
    assert hidden_events.status_code == 404
    assert hidden_events.json()["code"] == 40431


def test_agent_teams_events_incremental_feed(team_api):
    """增量事件流 HTTP 契约:首次全量,after_id 只取新事件,含 team_status。"""
    request = team_api["request"]
    owner = team_api["owner"]

    created = _create_team_from_xiaoling(team_api, owner, _team_payload())
    team_id = created["team_id"]

    first = _data(request(owner, "GET", f"/api/agent-teams/{team_id}/events"))
    assert first["items"], "建队后应有 team.created 等初始事件"
    assert first["team_status"] == "queued"
    assert first["has_more"] is False
    first_ids = [item["event_id"] for item in first["items"]]
    assert first_ids == sorted(first_ids)
    assert first["next_after_id"] == first_ids[-1]
    assert first["items"][0]["event_type"] == "team.created"

    # after_id 取到末尾后,没有新事件时应返回空列表但保持游标
    drained = _data(
        request(
            owner,
            "GET",
            f"/api/agent-teams/{team_id}/events",
            params={"after_id": first["next_after_id"]},
        )
    )
    assert drained["items"] == []
    assert drained["next_after_id"] == first["next_after_id"]
    assert drained["team_status"] == "queued"

    # 分页:limit=1 时 has_more=True,游标可续读
    page_one = _data(
        request(owner, "GET", f"/api/agent-teams/{team_id}/events", params={"limit": 1})
    )
    assert len(page_one["items"]) == 1
    if page_one["has_more"]:
        page_two = _data(
            request(
                owner,
                "GET",
                f"/api/agent-teams/{team_id}/events",
                params={"after_id": page_one["next_after_id"], "limit": 500},
            )
        )
        assert page_two["items"][0]["event_id"] > page_one["items"][0]["event_id"]


def test_plain_user_cannot_create_admin_surface(team_api):
    response = team_api["request"](
        team_api["owner"],
        "POST",
        "/api/agent-teams",
        json=_team_payload(surface="admin", session_id="session-admin-denied"),
    )

    assert response.status_code == 403
    assert response.json()["code"] == 40331


def test_admin_cannot_read_or_operate_other_accounts_private_team(team_api):
    request = team_api["request"]
    owner = team_api["owner"]
    admin = team_api["admin"]
    created = _create_team_from_xiaoling(team_api, owner, _team_payload())
    team_id = created["team_id"]

    for method, suffix, body in (
        ("GET", "", None), ("GET", "/messages", None), ("GET", "/events", None),
        ("POST", "/cancel", {"reason": "越权取消"}),
        ("POST", "/retry/preview", {"task_keys": []}),
        ("POST", "/retry", {"task_keys": []}), ("POST", "/archive", {"reason": "越权归档"}),
    ):
        options = {"json": body} if body is not None else {}
        rejected = request(admin, method, f"/api/agent-teams/{team_id}{suffix}", **options)
        assert rejected.status_code == 404
        assert rejected.json()["code"] == 40431
    assert _data(request(admin, "GET", "/api/agent-teams")) == {"items": [], "total": 0}
    detail = _data(request(owner, "GET", f"/api/agent-teams/{team_id}"))
    assert detail["status"] == created["status"]
    assert detail["events"] == created["events"]
    assert detail["events"][-1]["event_type"] == "supervisor.plan_reviewed"
    assert detail["events"][-1]["actor_address"] == "agent:supervisor"
    assert detail["tasks"] == created["tasks"]
    assert detail["team_id"] == team_id
    assert detail["user_id"] == owner.id
    # 任务输出带 member_key:前端子Agent工作卡片按它把任务匹配回成员
    task_by_key = {item["task_key"]: item for item in detail["tasks"]}
    assert task_by_key["analyze"]["member_key"] == "analyzer"
    assert task_by_key["verify"]["member_key"] == "verifier"

    cancelled = _data(
        request(
            owner,
            "POST",
            f"/api/agent-teams/{team_id}/cancel",
            json={"reason": "本人终止验收任务"},
        )
    )
    assert cancelled["status"] == "cancelled"
    assert {item["status"] for item in cancelled["tasks"]} == {"cancelled"}
    assert {item["status"] for item in cancelled["members"]} == {"reclaimed"}

    admin_team = _create_team_from_xiaoling(
        team_api,
        admin,
        _team_payload(surface="admin", session_id="session-admin-owned"),
    )
    assert admin_team["surface"] == "admin"
    assert admin_team["user_id"] == admin.id


def test_global_audit_does_not_store_private_team_objective_or_cancel_reason(team_api):
    from app.models.audit_log import AuditLog
    request, owner = team_api["request"], team_api["owner"]
    payload = _team_payload()
    payload["objective"] = "PRIVATE_TEAM_OBJECTIVE_SYNTHETIC"
    created = _create_team_from_xiaoling(team_api, owner, payload)
    _data(request(owner, "POST", f"/api/agent-teams/{created['team_id']}/cancel",
                  json={"reason": "PRIVATE_CANCEL_REASON_SYNTHETIC"}))
    _data(request(owner, "POST", f"/api/agent-teams/{created['team_id']}/archive",
                  json={"reason": "PRIVATE_ARCHIVE_REASON_SYNTHETIC"}))
    logs = team_api["db"].query(AuditLog).filter_by(target_type="agent_team", target_id=str(created["team_id"])).all()
    assert len(logs) == 3
    assert all("PRIVATE_" not in str(row.detail or "") for row in logs)
    assert {row.action for row in logs} == {"agent_team_create", "agent_team_cancel", "agent_team_archive"}


def test_owner_retry_retains_an_audit_entry_without_task_text(team_api):
    from app.models.agent_team import AgentTeam, AgentTeamTask
    from app.models.audit_log import AuditLog

    request, owner, db = team_api["request"], team_api["owner"], team_api["db"]
    created = _create_team_from_xiaoling(team_api, owner, _team_payload())
    team_id = created["team_id"]
    db.get(AgentTeam, team_id).status = "failed"
    for task in db.query(AgentTeamTask).filter_by(team_id=team_id):
        task.status = "failed"
    db.commit()
    strategies = {
        task.task_key: "仅重新读取合成输入，按新的范围复核并保留证据"
        for task in db.query(AgentTeamTask).filter_by(team_id=team_id)
    }
    retried = _data(request(
        owner, "POST", f"/api/agent-teams/{team_id}/retry", json={"task_keys": [], "strategy_changes": strategies}
    ))
    assert retried["status"] in {"queued", "running", "verifying"}
    log = db.query(AuditLog).filter_by(action="agent_team_retry", target_id=str(team_id)).one()
    assert log.actor_id == owner.id and log.detail == "重试多 Agent 团队"


def test_owner_steering_updates_only_unstarted_static_review_work(team_api):
    owner = team_api["owner"]
    payload = _team_payload()
    created = _create_team_from_xiaoling(team_api, owner, payload)
    team_id = created["team_id"]
    route = f"/api/agent-teams/{team_id}/steering"
    note = {"surface": "user", "session_id": payload["session_id"],
            "request_id": "review-note-100", "text": "请优先说明命名一致性"}
    request = team_api["request"]
    assert request(team_api["other"], "POST", route, json=note).status_code in (403, 404)
    receipt = _data(request(owner, "POST", route, json=note))
    assert receipt["status"] == "recorded"
    assert receipt["affected_tasks"] > 0
    assert _data(request(owner, "POST", route, json=note)) == receipt
    assert request(owner, "POST", route, json={**note, "text": "另一条指令"}).status_code == 409
    assert request(owner, "POST", route, json={**note, "session_id": "other-session"}).status_code in (403, 404)
    team = agent_team_service.get_team(team_api["db"], owner, team_id)
    assert len([event for event in team["events"] if event["event_type"] == "team.steering"]) == 1
    from app.models.agent_team import AgentTeamTask
    tasks = team_api["db"].query(AgentTeamTask).filter_by(team_id=team_id).all()
    reviewer = next(task for task in tasks if task.task_key == "verify")
    assert reviewer.instructions.count(note["text"]) == 1
    assert note["text"] in json.loads(reviewer.input_json)["rules"]


def test_steering_claimed_inputs_and_closed_team_are_immutable(team_api):
    from app.models.agent_team import AgentTeam, AgentTeamTask

    owner = team_api["owner"]
    payload = _team_payload()
    team_id = _create_team_from_xiaoling(team_api, owner, payload)["team_id"]
    route = f"/api/agent-teams/{team_id}/steering"
    note = {"surface": "user", "session_id": payload["session_id"],
            "request_id": "review-note-200", "text": "检查变量命名"}
    db = team_api["db"]
    task = db.query(AgentTeamTask).filter_by(team_id=team_id, task_key="verify").one()
    original = task.input_json
    task.status = "running"
    task.attempt_count = 1
    db.commit()
    receipt = _data(team_api["request"](owner, "POST", route, json=note))
    assert receipt["affected_tasks"] == 0
    db.refresh(task)
    assert task.input_json == original and note["text"] not in task.instructions
    db.get(AgentTeam, team_id).status = "cancelled"
    db.commit()
    assert _data(team_api["request"](owner, "POST", route, json=note)) == receipt
    assert team_api["request"](owner, "POST", route, json={**note, "request_id": "another-note"}).status_code == 409


def test_steering_rejects_out_of_scope_task_without_mutation(team_api):
    from app.models.agent_team import AgentTeamEvent, AgentTeamTask

    owner = team_api["owner"]
    payload = _team_payload()
    team_id = _create_team_from_xiaoling(team_api, owner, payload)["team_id"]
    db = team_api["db"]
    task = db.query(AgentTeamTask).filter_by(team_id=team_id, task_key="verify").one()
    task.input_json = json.dumps({"operation": "external_work"})
    db.commit()
    response = team_api["request"](owner, "POST", f"/api/agent-teams/{team_id}/steering", json={
        "surface": "user", "session_id": payload["session_id"], "request_id": "invalid-work", "text": "检查命名",
    })
    assert response.status_code == 400
    assert not db.query(AgentTeamEvent).filter_by(team_id=team_id, event_type="team.steering").count()


def test_model_verifier_reads_only_its_persisted_static_team(team_api, monkeypatch):
    from app.models.agent_team import AgentTeamMember, AgentTeamTask
    from app.services import agent_mesh_dispatcher, temporary_agent_runtime

    owner, db = team_api["owner"], team_api["db"]
    team_id = _create_team_from_xiaoling(team_api, owner, _team_payload())["team_id"]
    verifier = db.query(AgentTeamTask).filter_by(team_id=team_id, task_key="verify").one()
    member = db.get(AgentTeamMember, verifier.member_id)
    member.address = "temporary:verifier"
    member.kind = "temporary"
    verifier.input_json = json.dumps({"operation": "verify_results"})
    db.commit()
    message = {"user_id": owner.id, "context": {"team_id": team_id, "agent_team_task_id": verifier.id},
               "payload": {"operation": "verify_results", "instructions": "核对命名", "dependency_context": {}}}
    monkeypatch.setattr(agent_team_service, "resolve_temporary_member", lambda *a: ("复核员", {}))
    monkeypatch.setattr(temporary_agent_runtime, "run_temporary_agent", lambda *a, **kw: {"status": "completed"})
    assert agent_mesh_dispatcher._handle(db, owner, member.address, message, trusted_team_execution=True)[1] == {
        "status": "completed",
    }
    worker = db.query(AgentTeamTask).filter_by(team_id=team_id, task_key="analyze").one()
    worker.input_json = json.dumps({"operation": "external_work"})
    db.commit()
    assert not agent_team_service.is_static_review_verification(db, owner.id, team_id, verifier.id)


def test_ordinary_answer_verifier_routes_to_temporary_runtime_and_site_verifier_to_site_executor(team_api, monkeypatch):
    from app.models.agent_team import AgentTeamMember, AgentTeamTask
    from app.services import agent_mesh_dispatcher, site_agent_service, temporary_agent_runtime

    owner, db = team_api["owner"], team_api["db"]
    team_id = _create_team_from_xiaoling(team_api, owner, _team_payload())["team_id"]
    worker = db.query(AgentTeamTask).filter_by(team_id=team_id, task_key="analyze").one()
    verifier = db.query(AgentTeamTask).filter_by(team_id=team_id, task_key="verify").one()
    member = db.get(AgentTeamMember, verifier.member_id)
    member.address = "temporary:verifier"
    member.kind = "temporary"
    worker.input_json = json.dumps({"operation": "answer_question", "text": "你好"})
    verifier.input_json = json.dumps({"operation": "verify_results"})
    verifier.dependency_keys_json = json.dumps(["analyze"])
    db.commit()

    assert not agent_team_service.is_static_review_verification(db, owner.id, team_id, verifier.id)
    assert not agent_team_service.is_site_verification_task(db, owner.id, team_id, verifier.id)

    message = {
        "user_id": owner.id,
        "context": {"team_id": team_id, "agent_team_task_id": verifier.id},
        "payload": {"operation": "verify_results", "instructions": "核对问候内容", "dependency_context": {}},
    }
    monkeypatch.setattr(agent_team_service, "resolve_temporary_member", lambda *a: ("核验员", {}))
    monkeypatch.setattr(
        temporary_agent_runtime,
        "run_temporary_agent",
        lambda *a, **kw: {"status": "completed", "summary": "ok"},
    )

    async def fail_site(*a, **kw):
        raise AssertionError("ordinary verifier must not enter execute_site_task")

    monkeypatch.setattr(site_agent_service, "execute_site_task", fail_site)
    assert agent_mesh_dispatcher._handle(db, owner, member.address, message, trusted_team_execution=True)[1] == {
        "status": "completed",
        "summary": "ok",
    }

    worker.input_json = json.dumps({"operation": "execute_capability", "scope": "user", "capability": "projects.list", "params": {}})
    db.commit()
    assert agent_team_service.is_site_verification_task(db, owner.id, team_id, verifier.id)

    worker.input_json = json.dumps({"operation": "answer_question", "text": "普通"})
    worker_member = db.get(AgentTeamMember, worker.member_id)
    worker_member.address = "agent:site_operator"
    db.commit()
    assert agent_team_service.is_site_verification_task(db, owner.id, team_id, verifier.id)
