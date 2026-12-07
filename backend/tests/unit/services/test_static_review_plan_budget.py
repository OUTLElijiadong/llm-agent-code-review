from types import SimpleNamespace

import pytest
from pydantic import ValidationError

from app.api.v1.agent_responses import AgentResponsesRequest
from tests.unit.api.test_agent_teams_api import team_api



def test_static_plan_flag_only_accepts_an_explicit_user_start():
    start = {"session_id": "static-session", "messages": [{"role": "user", "content": "检查命名"}]}
    assert not AgentResponsesRequest.model_validate(start).static_review_plan
    assert AgentResponsesRequest.model_validate({**start, "static_review_plan": True}).static_review_plan
    source = {"project_id": 17, "file_id": 23}
    assert AgentResponsesRequest.model_validate({**start, "static_review_plan": True,
                                                "static_review_source": source}).static_review_source.file_id == 23
    for invalid in ({**start, "static_review_source": source}, {**start, "static_review_plan": True,
                    "static_review_source": {"project_id": True, "file_id": 23}}):
        with pytest.raises(ValidationError):
            AgentResponsesRequest.model_validate(invalid)
    for addition in ({"surface": "admin"}, {"mesh_message_id": "team-event"}, {"action": "retry", "run_id": "r1"},
                     {"static_review_plan": 1}, {"max_output_tokens": 8192}):
        with pytest.raises(ValidationError):
            AgentResponsesRequest.model_validate({**start, "static_review_plan": True, **addition})


def test_only_closed_tool_free_static_work_is_eligible():
    from app.services.static_review_plan import permits_graph

    worker = {"member_key": "reader", "address": "temporary:reader", "role": "worker"}
    verifier = {"member_key": "check", "address": "temporary:check", "role": "verifier"}
    first = {"task_key": "a", "member_key": "reader", "input": {"operation": "answer_question", "text": "检查变量名称", "file_id": 4}}
    last = {"task_key": "b", "member_key": "check", "input": {"operation": "verify_results"}, "depends_on": ["a"]}
    assert permits_graph([worker, verifier], [first, last])
    for invalid_first in ({**first, "task_key": []}, {**first, "task_key": "b"},
                          {**first, "input": {"operation": "answer_question"}}):
        assert not permits_graph([worker, verifier], [invalid_first, last])
    assert not permits_graph([worker, verifier], [first, {**last, "depends_on": [{}]}])
    assert not permits_graph([worker, verifier], [first, {**first, "task_key": "unverified"}, last])
    for target in ("agent:site_tester", "custom:untrusted", "temporary:another"):
        assert not permits_graph([{**worker, "address": target}, verifier], [first, last])
    for value in ({"operation": "execute_capability"}, {"operation": "answer_question", "url": "example.invalid"},
                  {"operation": "answer_question", "args": {"command": "example"}}, {"file_id": True}):
        assert not permits_graph([worker, verifier], [{**first, "input": value}, last])
    assert not permits_graph([worker, verifier], [first, {**last, "depends_on": []}])


def test_static_output_budget_is_persisted_only_by_the_server():
    import json
    from app.services.static_review_plan import is_static_run

    def row(meta, surface="user"):
        return SimpleNamespace(surface=surface, checkpoint_json=json.dumps({"context_metadata": meta}))

    assert is_static_run(row({"static_review_plan": True}))
    assert not is_static_run(row({"static_review_plan": True}, "admin"))
    assert not is_static_run(row({"static_review_plan": "true"}))
    assert not is_static_run(row({}))


@pytest.mark.parametrize("retry_case", ["ordinary", "server_retry", "altered_retry", "different_task_receipt", "unknown_input"])
def test_public_static_session_charges_real_provider_payloads_and_delegates_to_owned_team(team_api, monkeypatch, request, retry_case):
    import json
    import threading
    from concurrent.futures import ThreadPoolExecutor

    import httpx
    from sqlalchemy.orm import sessionmaker

    from app.core.exceptions import AppError
    from app.api.v1 import agent_responses
    from app.models.agent_response_run import AgentResponseRun
    from app.models.agent_team import AgentTeam, AgentTeamTask
    from app.models.billing_ledger import BillingReservation
    from app.services import agent_model_service, agent_responses_service, agent_team_dispatcher, agent_team_service
    from app.services import billing_ledger_service as ledger
    from app.services import billing_runtime_gate, static_review_plan
    from app.agents import base
    from app.core.config import settings
    from tests.test_fresh_database_chain import seed_verified_model_catalog

    db, user, other = team_api["db"], team_api["owner"], team_api["other"]
    seed_verified_model_catalog(db)
    wallet = ledger.get_or_create_wallet(db, "user", user.id)
    ledger.grant(db, wallet_id=wallet.id, grant_key="static-100", kind="purchase", amount_milli=100000)
    db.commit()
    from sqlalchemy import event
    from sqlalchemy.dialects import mysql
    from sqlalchemy.orm import Session

    team_reads = []
    def record_team_read(state):
        statement = state.statement
        if not state.is_select or not hasattr(statement, "get_final_froms"):
            return
        columns = statement.column_descriptions
        if len(columns) != 1 or columns[0].get("entity") is not AgentTeam or columns[0].get("name") != "id":
            return
        sql = str(statement.compile(dialect=mysql.dialect()))
        if "agent_team.agent_run_id =" in sql and "agent_team.user_id =" in sql:
            team_reads.append(sql)
    event.listen(Session, "do_orm_execute", record_team_read)
    request.addfinalizer(lambda: event.remove(Session, "do_orm_execute", record_team_read))
    factory = sessionmaker(bind=db.get_bind(), autoflush=False, expire_on_commit=False)
    config = SimpleNamespace(model="deepseek-v4-flash", source="system", provider="deepseek",
                             base_url="https://api.deepseek.com/v1", api_key="isolated-test")
    monkeypatch.setattr(settings, "billing_commercial_metering_ready", True)
    monkeypatch.setattr(settings, "billing_allow_unmetered_external_calls", False)
    monkeypatch.setattr(settings, "deepseek_max_output_tokens", 65536)
    monkeypatch.setattr(agent_responses_service, "resolve_api_config", lambda *_a, **_kw: config)
    monkeypatch.setattr(agent_model_service, "resolve_agent_model", lambda *_a, **_kw: config.model)
    monkeypatch.setattr(agent_responses, "_schedule_profile_refresh", lambda *_a: None)
    monkeypatch.setattr(agent_team_dispatcher, "SessionLocal", factory)
    endpoint = "/api/agent-responses/stream"
    start = {"surface": "user", "session_id": "static-plan-budget", "run_id": "run_static_budget",
             "use_server_history": True, "static_review_plan": True,
             "messages": [{"role": "user", "content": "请组建两个只读静态成员，核对函数命名和注释。"}]}
    from app.core.permission_codes import PermissionCode
    from app.models.rbac import Permission, Role, RolePermission
    from app.models.project import Project
    from app.models.code_file import CodeFile
    role = db.query(Role).filter_by(code="user").one()
    for code in [PermissionCode.PROJECT_VIEW, PermissionCode.FILE_VIEW]:
        perm = Permission(code=code, name=code, module="project")
        db.add(perm)
        db.flush()
        db.add(RolePermission(role_id=role.id, permission_id=perm.id))
    project = Project(user_id=user.id, project_name="静态审查示例", status="active")
    db.add(project)
    db.flush()
    source = CodeFile(project_id=project.id, file_name="sample.py", language="python",
                      content="def calculate_total(values): return sum(values)", status="active", is_binary=0)
    db.add(source)
    db.commit()
    start["static_review_source"] = {"project_id": project.id, "file_id": source.id}
    stage, payloads, member_payloads, charges = [], [], [], []

    def record_reservation(payload, field):
        with factory() as check:
            hold = check.query(BillingReservation).filter_by(status="reserved").one()
            assert hold.user_id == user.id and hold.personal_wallet_id == wallet.id
            assert hold.requested_milli > 0 and hold.requested_output_tokens == payload[field] == 1024
            charges.append((hold.id, payload[field]))

    def tool(name, args):
        return {"type": "function_call", "name": name, "call_id": "tool_" + name,
                "arguments": json.dumps(args, ensure_ascii=False)}

    def member(key, role):
        return {"member_key": key, "address": "temporary:" + key, "role": role, "display_name": key,
                "definition": {"purpose": "只读审查命名与注释", "instructions": "给出简短证据与改进建议"}}

    def task(key, op):
        return {"task_key": key, "member_key": key, "title": key, "instructions": "核对变量命名与注释",
                "input": {"operation": op, **({"text": "分析已提供的变量命名示例"} if key == "reader" else {})},
                "depends_on": ["reader"] if key == "check" else []}

    plan = {"title": "个人静态分析", "objective": "核对命名与注释",
            "members": [member("reader", "worker"), member("check", "verifier")],
            "tasks": [task("reader", "answer_question"), task("check", "verify_results")]}
    def message(content):
        return {"type": "message", "role": "assistant", "content": [{"type": "output_text", "text": content}]}

    async def stream(_self, payload):
        payloads.append(dict(payload))
        record_reservation(payload, "max_output_tokens")
        if not stage:
            output = tool("ask_user", {"question": "核对命名还是注释？", "context": "确认静态审查重点"})
        elif len(stage) == 1:
            output = tool("list_agents", {})
        elif len(stage) == 2:
            output = tool("create_agent_team", plan)
        else:
            with factory() as check:
                owned_team = check.query(AgentTeam).one()
                output = (tool("get_agent_team", {"team_id": owned_team.id}) if len(stage) == 3 else
                          message(f"静态团队 {owned_team.id} 已提交，状态为 {owned_team.status}。"))
        stage.append(output["type"])
        yield {"type": "response.completed", "response": {"id": f"resp_{len(stage)}", "status": "completed",
               "output": [output], "usage": {"input_tokens": 20, "output_tokens": 12}}}

    monkeypatch.setattr(agent_responses_service.NativeResponsesTransport, "_stream_without_billing", stream)
    response = team_api["request"](user, "POST", endpoint, json=start)
    assert response.status_code == 200, response.text
    db.expire_all()
    parent = db.query(AgentResponseRun).filter_by(run_id=start["run_id"]).one()
    assert static_review_plan.is_static_run(parent), response.text
    assert parent.status == "waiting_input" and db.query(AgentTeam).count() == 0
    answer = {"surface": "user", "session_id": start["session_id"], "run_id": start["run_id"],
              "action": "answer", "call_id": "tool_ask_user", "answer": "请核对命名与注释"}
    foreign_answer = team_api["request"](other, "POST", endpoint, json=answer)
    assert foreign_answer.status_code in {200, 400, 403, 404}, foreign_answer.text
    assert len(payloads) == 1 and db.query(AgentTeam).count() == 0
    response = team_api["request"](user, "POST", endpoint, json=answer)
    assert response.status_code == 200, response.text
    db.expire_all()
    assert db.query(AgentTeam).count() == 1, str((json.loads(parent.checkpoint_json).get("error"), response.text[-2600:]))
    team = db.query(AgentTeam).one()
    assert team.agent_run_id == parent.id and team.session_key == start["session_id"]
    # InnoDB REPEATABLE READ can retain the transaction's earlier snapshot after the parent lock is acquired.
    # The team lookup itself must be a current read to observe a competing creator that has just committed.
    assert team_reads and all("FOR UPDATE" in statement for statement in team_reads), team_reads
    assert len(stage) == 5, response.text
    assert static_review_plan.verified_static_team(db, team)
    worker_input = json.loads(db.query(AgentTeamTask).filter_by(team_id=team.id, task_key="reader").one().input_json)
    assert (worker_input["project_id"], worker_input["file_id"]) == (project.id, source.id)
    assert static_review_plan.run_metadata(parent)["static_review_source"] == start["static_review_source"]
    with pytest.raises((AppError, ValueError)):
        static_review_plan.check_source(db, other, start["static_review_source"])
    with pytest.raises(ValueError):
        static_review_plan.bind_source({"file_id": source.id + 1}, start["static_review_source"], worker=True)
    for payload in payloads:
        assert {t["name"] for t in payload["tools"]} == {*static_review_plan.TOOLS, "ask_user"}
    assert {p["max_output_tokens"] for p in payloads} == {1024}
    assert all("agent:site_operator" not in json.dumps(p) for p in payloads)

    if retry_case != "ordinary":
        claim = agent_team_service.claim_next_task(db, team.id)
        assert claim and claim["task_key"] == "reader"
        agent_team_service.complete_task(
            db, team.id, claim["task_id"], lease_token=claim["lease_token"], success=False,
            result={"status": "failed", "summary": "测试前置条件未满足，尚未调用模型", "retryable": True},
            error="测试前置条件未满足",
        )
        row = db.get(AgentTeamTask, claim["task_id"], populate_existing=True)
        assert row.status == "queued" and "_execution_strategy" in json.loads(row.input_json)
        if retry_case in ("altered_retry", "different_task_receipt", "unknown_input"):
            claim2 = agent_team_service.claim_next_task(db, team.id)
            assert claim2 and claim2["attempt_count"] == 2
            data = json.loads(row.input_json)
            if retry_case == "altered_retry":
                data["_execution_strategy"]["instruction"] = "伪造的重试说明"
            elif retry_case == "different_task_receipt":
                from app.models.agent_team import AgentTeamEvent
                receipt = db.query(AgentTeamEvent).filter_by(team_id=team.id, task_id=row.id, event_type="task.retry_queued").one()
                receipt.task_id = db.query(AgentTeamTask).filter_by(team_id=team.id, task_key="check").one().id
            else:
                data["unknown_instruction"] = "未经授权的参数"
            row.input_json = json.dumps(data, ensure_ascii=False)
            db.commit()
            before = db.query(BillingReservation).count()
            assert agent_team_dispatcher._execute_claimed(team.id, claim2) == {"success": False}
            db.expire_all()
            assert row.status == "blocked" and not row.lease_token and not row.lease_expires_at
            assert db.query(BillingReservation).count() == before
            return
        assert static_review_plan.verified_static_team(db, team)

    def configure(_db, agent, user_id=None):
        assert user_id == user.id
        agent._base_url, agent._api_key, agent._model = config.base_url, config.api_key, config.model
        agent._billing_provider, agent._billing_credential_source, agent._max_retries = "deepseek", "system", 0
        agent._emit = lambda *_a, **_kw: None
        return agent

    original_client, original_async_client = httpx.Client, httpx.AsyncClient
    def send(request):
        payload = json.loads(request.content)
        member_payloads.append((threading.get_ident(), payload))
        record_reservation(payload, "max_tokens")
        clipped = len(member_payloads) == 1
        return httpx.Response(200, json={"model": config.model, "choices": [{
            "finish_reason": "length" if clipped else "stop", "message": {"content": "{" if clipped else
             json.dumps({"summary": "已核对命名", "findings": [], "limitations": []})}}],
            "usage": {"prompt_tokens": 20, "completion_tokens": 12}})

    monkeypatch.setattr(agent_model_service, "configure_subagent", configure)
    monkeypatch.setattr(base.httpx, "Client", lambda **kw: original_client(transport=httpx.MockTransport(send), **kw))
    monkeypatch.setattr(base.httpx, "AsyncClient", lambda **kw: original_async_client(transport=httpx.MockTransport(send), **kw))
    monkeypatch.setattr(base, "pin_public_http_url",
                        lambda url: SimpleNamespace(request_url=url, host_header="api.deepseek.com", request_extensions={}))
    main_thread = threading.get_ident()
    with ThreadPoolExecutor(max_workers=1) as worker:
        for _ in range(2):
            claimed = agent_team_service.claim_next_task(db, team.id)
            assert claimed, [r.status for r in db.query(AgentTeamTask).all()]
            outcome = worker.submit(agent_team_dispatcher._execute_claimed, team.id, claimed).result()
            db.expire_all()
            assert outcome["success"], [(r.status, r.errors_json) for r in db.query(AgentTeamTask)]
    db.expire_all()
    assert {tid for tid, _ in member_payloads}.isdisjoint({main_thread})
    assert "calculate_total" in str(member_payloads[0][1]["messages"])
    assert len(member_payloads) == 3 and {p["max_tokens"] for _, p in member_payloads} == {1024}
    assert all(p.get("thinking") == {"type": "disabled"} for _, p in member_payloads)
    assert all("source_file" in p["messages"][0]["content"] for _, p in member_payloads)
    holds = db.query(BillingReservation).all()
    assert len(holds) == len(charges) == 8
    assert all(h.status == "settled" and h.user_id == user.id for h in holds)
    assert all(h.personal_wallet_id == wallet.id and h.actual_milli > 0 for h in holds)
    assert ledger.available_milli(db, wallet.id) == 100000 - sum(h.actual_milli for h in holds)
    assert db.query(AgentTeam).one().status == "completed"
    assert billing_runtime_gate._scope.get() is None
