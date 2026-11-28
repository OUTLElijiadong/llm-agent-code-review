"""Agent 治理平台服务测试。"""
import json

import pytest
from sqlalchemy.exc import IntegrityError

from app.core.exceptions import ForbiddenError, ValidationError
from app.models.agent_governance import (
    AgentJob,
    AgentKnowledgeSource,
    AgentProfile,
    AgentToolPermission,
    ApprovalItem,
    PolicyRule,
)
from app.models.code_file import CodeFile
from app.models.project import Project
from app.models.user import User
from app.services import (
    admin_agent_tools,
    agent_governance_service,
    agent_knowledge_service,
    agent_scheduler_runtime,
    agent_supervisor_service,
    agent_team_service,
    approval_service,
    policy_engine,
    rollback_service,
    tool_gateway,
)


def test_policy_engine_allows_low_risk_action(db):
    """验证低风险动作默认自动放行。"""
    decision = policy_engine.evaluate(
        db,
        subject="agent:manager",
        action="knowledge.read",
        resource="agent:manager",
    )

    assert decision.decision == "allow"
    assert decision.risk_level == "low"
    assert decision.log_id is not None


def test_policy_engine_escalates_high_risk_delete(db):
    """验证删除类高风险系统操作会升级审批。"""
    decision = policy_engine.evaluate(
        db,
        subject="agent:manager",
        action="delete",
        resource="production_config",
    )

    assert decision.decision == "escalate"
    assert decision.risk_level == "high"


def test_policy_engine_escalates_unclassified_action_instead_of_default_allow(db):
    """未分类动作不能被低风险默认规则自动放行。"""
    decision = policy_engine.evaluate(
        db,
        subject="agent:future_agent",
        action="external_target.dispatch",
        resource="target:example",
    )

    assert decision.decision == "escalate"
    assert decision.risk_level in {"high", "critical"}


@pytest.mark.parametrize("risk_level", ["high", "critical"])
def test_policy_engine_escalates_allow_rules_marked_high_risk(db, risk_level):
    """高风险策略即使配置为 allow，也必须经过人工确认。"""
    db.add(PolicyRule(
        rule_code=f"allow_but_{risk_level}",
        name=f"高风险 {risk_level} allow",
        subject="agent:*",
        action="artifact.publish",
        resource="*",
        effect="allow",
        risk_level=risk_level,
        priority=1,
        enabled=1,
    ))
    db.commit()

    decision = policy_engine.evaluate(
        db,
        subject="agent:future_agent",
        action="artifact.publish",
        resource="project:42",
    )

    assert decision.decision == "escalate"
    assert decision.risk_level == risk_level


def test_policy_engine_allows_explicit_medium_registered_action(db):
    db.add(PolicyRule(
        rule_code="isolated_test_medium",
        name="隔离测试自动执行",
        subject="agent:test_verifier",
        action="test.run",
        resource="project:*",
        effect="allow",
        risk_level="medium",
        priority=1,
        enabled=1,
    ))
    db.commit()

    decision = policy_engine.evaluate(
        db, subject="agent:test_verifier", action="test.run", resource="project:42",
    )

    assert decision.decision == "allow"
    assert decision.risk_level == "medium"


def test_supervisor_classifies_team_members_by_capability_and_external_scope():
    low = agent_supervisor_service.review_agent_team_plan({
        "objective": "检查代码",
        "members": [{"member_key": "reader", "address": "agent:code_reviewer", "role": "worker"}],
        "tasks": [{"task_key": "read", "member_key": "reader", "title": "审查代码",
                   "instructions": "只读审查", "input": {"code": "x=1"}}],
    })
    medium = agent_supervisor_service.review_agent_team_plan({
        "objective": "隔离验证",
        "members": [{"member_key": "tester", "address": "agent:test_verifier", "role": "verifier"}],
        "tasks": [{"task_key": "test", "member_key": "tester", "title": "运行测试",
                   "instructions": "在隔离沙箱运行项目测试", "input": {"project_id": 42}}],
    })
    high = agent_supervisor_service.review_agent_team_plan({
        "objective": "外部探测",
        "members": [{"member_key": "tester", "address": "agent:test_verifier", "role": "verifier"}],
        "tasks": [{"task_key": "probe", "member_key": "tester", "title": "黑盒探测",
                   "instructions": "只读探测", "input": {"remote_target_url": "https://example.test"}}],
    })

    assert low["decision"] == "allow" and low["risk_level"] == "low"
    assert medium["decision"] == "allow" and medium["risk_level"] == "medium"
    assert high["decision"] == "escalate" and high["risk_level"] == "high"
    assert high["tasks"][0]["fingerprint"]
    approved_payload = {
        **{
            "objective": "外部探测",
            "members": [{"member_key": "tester", "address": "agent:test_verifier", "role": "verifier"}],
            "tasks": [{"task_key": "probe", "member_key": "tester", "title": "黑盒探测",
                       "instructions": "只读探测", "input": {
                           "remote_target_url": "https://example.test", "remote_target_authorized": True,
                       }}],
        },
    }
    assert agent_supervisor_service.review_agent_team_plan(approved_payload)["plan_sha256"] == high["plan_sha256"]


def test_supervisor_rejects_task_referencing_missing_member_as_input_error():
    with pytest.raises(agent_team_service.AgentTeamValidationError,
                       match="任务 summary 引用不存在成员 missing_summarizer"):
        agent_supervisor_service.review_agent_team_plan({
            "members": [{"member_key": "reviewer", "address": "agent:code_reviewer", "role": "worker"}],
            "tasks": [{"task_key": "summary", "member_key": "missing_summarizer", "title": "汇总",
                       "instructions": "汇总静态审查结果", "input": {}}],
        })


def test_supervisor_rejects_unverified_success_result():
    review = agent_supervisor_service.review_task_result({"status": "completed", "summary": "done"})

    assert review.decision == "escalate"
    assert review.risk_level == "high"
    assert review.classification == "missing_evidence"


@pytest.mark.parametrize(
    ("tool_name", "arguments", "decision", "risk"),
    [
        ("list_projects", {}, "allow", "low"),
        ("update_project", {"project_id": 7, "project_name": "new"}, "allow", "medium"),
        ("run_project_tests", {"project_id": 7}, "allow", "medium"),
        ("queue_remote_project_import", {"url": "https://example.test/repo.git"}, "escalate", "high"),
        ("delete_project", {"project_id": 7}, "escalate", "high"),
        ("admin_execute_operation", {"action": "host.restart", "params": {}}, "escalate", "high"),
        ("mcp_outside_unknown", {}, "escalate", "high"),
        ("future_unregistered_tool", {}, "escalate", "high"),
    ],
)
def test_supervisor_classifies_each_responses_tool_before_dispatch(tool_name, arguments, decision, risk):
    review = agent_supervisor_service.review_response_tool(tool_name, arguments)

    assert review["decision"] == decision
    assert review["risk_level"] == risk
    assert review["needs_confirmation"] is (decision == "escalate")


def test_retry_agent_team_requires_confirmation_only_when_returning_preview_hash():
    plain = agent_supervisor_service.review_response_tool("retry_agent_team", {
        "team_id": 12,
        "task_keys": ["read"],
        "strategy_changes": {"read": "分段读取后复核完整性"},
    })
    confirmed = agent_supervisor_service.review_response_tool("retry_agent_team", {
        "team_id": 12,
        "task_keys": ["read"],
        "strategy_changes": {"read": "分段读取后复核完整性"},
        "supervisor_plan_sha256": "a" * 64,
    })

    assert plain["needs_confirmation"] is False
    assert plain["risk_level"] == agent_supervisor_service.MEDIUM
    assert confirmed["needs_confirmation"] is True
    assert confirmed["risk_level"] == agent_supervisor_service.HIGH


def test_retry_execution_strategy_changes_supervisor_fingerprint_without_mutating_business_instruction():
    original = {
        "task_key": "review",
        "member_key": "reviewer",
        "title": "只读审查",
        "instructions": "只读检查当前代码",
        "input": {"code": "print(1)"},
    }
    retried = {
        **original,
        "input": {
            "code": "print(1)",
            "_execution_strategy": {
                "version": 1,
                "attempt": 2,
                "mode": "user_directed_alternate_strategy",
                "instruction": "先拆分调用链，再逐段复核安全边界",
                "automatic": False,
                "changes": ["bounded_source_review"],
            },
        },
    }

    initial_fingerprint = agent_supervisor_service.task_fingerprint(original, "agent:code_reviewer")
    retry_fingerprint = agent_supervisor_service.task_fingerprint(retried, "agent:code_reviewer")

    assert original["instructions"] == retried["instructions"]
    assert initial_fingerprint != retry_fingerprint


@pytest.mark.parametrize(
    ("kind", "tool", "permission", "requires_approval", "declared", "decision", "risk"),
    [
        ("prism-code", "list_project_source", "allow", False, "low", "allow", "low"),
        ("prism-code", "download_project_source", "allow", False, "low", "allow", "low"),
        ("prism-sandbox", "create_test", "allow", False, "low", "allow", "medium"),
        ("prism-sandbox", "create_deployment", "allow", False, "low", "allow", "medium"),
        ("prism-sandbox", "close", "allow", False, "medium", "allow", "medium"),
        ("prism-sandbox", "extend", "allow", False, "low", "allow", "medium"),
        ("prism-sandbox", "create_deployment", "escalate", False, "low", "escalate", "high"),
        ("prism-sandbox", "unknown_write", "allow", False, "low", "escalate", "high"),
        ("playwright", "browser_blackbox", "allow", False, "low", "escalate", "high"),
        ("", "remote_write", "allow", False, "low", "escalate", "high"),
        ("prism-sandbox", "close", "allow", True, "low", "escalate", "high"),
        ("prism-sandbox", "close", "allow", False, "critical", "escalate", "critical"),
    ],
)
def test_supervisor_mcp_auto_pass_uses_exact_server_registered_capability(
    kind, tool, permission, requires_approval, declared, decision, risk,
):
    review = agent_supervisor_service.review_mcp_tool(
        tool_name=tool,
        managed_kind=kind,
        permission=permission,
        requires_approval=requires_approval,
        declared_risk=declared,
    )

    assert review["decision"] == decision
    assert review["risk_level"] == risk
    assert review["needs_confirmation"] is (decision == "escalate")


def test_supervisor_fixed_tool_catalog_has_no_unclassified_known_tools():
    from app.agents.tool_contracts import get_fixed_tool_names

    special = {"create_agent_team", "run_project_tests", "send_message"}
    catalog = (
        agent_supervisor_service._LOW_RESPONSE_TOOLS
        | agent_supervisor_service._MEDIUM_RESPONSE_TOOLS
        | agent_supervisor_service._HIGH_RESPONSE_TOOLS
        | special
    )

    assert not (set(get_fixed_tool_names()) - catalog)
    assert not (agent_supervisor_service._LOW_RESPONSE_TOOLS & agent_supervisor_service._MEDIUM_RESPONSE_TOOLS)
    assert not (agent_supervisor_service._LOW_RESPONSE_TOOLS & agent_supervisor_service._HIGH_RESPONSE_TOOLS)
    assert not (agent_supervisor_service._MEDIUM_RESPONSE_TOOLS & agent_supervisor_service._HIGH_RESPONSE_TOOLS)


def test_supervisor_message_to_privileged_agent_requires_current_user_confirmation():
    privileged = agent_supervisor_service.review_response_tool("send_message", {
        "send_to": "agent:operations",
        "message": {"payload": {"instructions": "restart production host"}},
    })
    reviewer = agent_supervisor_service.review_response_tool("send_message", {
        "send_to": "agent:code_reviewer",
        "message": {"payload": {"instructions": "read and review this diff"}},
    })

    assert privileged["needs_confirmation"] is True
    assert privileged["risk_level"] == "high"
    assert reviewer["needs_confirmation"] is False
    assert reviewer["risk_level"] == "low"


def test_policy_engine_matches_explicit_deny_rule(db):
    """验证显式拒绝策略优先于默认策略。"""
    db.add(PolicyRule(
        rule_code="deny_shell_all",
        name="拒绝 shell",
        subject="agent:*",
        action="shell*",
        resource="*",
        effect="deny",
        risk_level="critical",
        priority=1,
        enabled=1,
    ))
    db.commit()

    decision = policy_engine.evaluate(
        db,
        subject="agent:manager",
        action="shell.read",
        resource="workspace",
    )

    assert decision.decision == "deny"
    assert decision.risk_level == "critical"


def test_policy_engine_rejects_unknown_persisted_effect(db):
    """旧库脏值不得穿过输入校验后被当成放行。"""
    db.add(PolicyRule(
        rule_code="dirty_policy",
        name="脏策略",
        subject="agent:*",
        action="knowledge.read",
        resource="*",
        effect="permit",
        risk_level="low",
        priority=1,
        enabled=1,
    ))
    db.commit()

    decision = policy_engine.evaluate(
        db,
        subject="agent:manager",
        action="knowledge.read",
        resource="workspace",
    )

    assert decision.decision == "deny"
    assert decision.risk_level == "critical"


def test_approval_service_auto_approves_low_risk(db, admin_user):
    """验证低风险 allow 决策自动审批。"""
    item = approval_service.create_or_auto_decide(
        db,
        title="读取知识库",
        action="knowledge.read",
        resource="agent:manager",
        risk_level="low",
        decision="allow",
        reason="低风险",
        agent_code="manager",
        actor=admin_user,
    )

    assert item.status == "auto_approved"
    assert item.decision == "allow"


def test_generic_approval_list_excludes_agent_release_workflow(db, super_admin_user):
    """发布审批只进入专用发布页，不与通用审批重复显示。"""
    generic = ApprovalItem(
        title="规则提案",
        action="project.update",
        resource="project:1",
        risk_level="high",
        status="pending",
        decision="escalate",
    )
    release = ApprovalItem(
        title="Agent 发布申请",
        action="agent_package.publish",
        resource="custom_agent_version:1",
        risk_level="high",
        status="pending",
        decision="escalate",
    )
    db.add_all([generic, release])
    db.commit()

    assert {item.id for item in approval_service.list_items(db, actor=super_admin_user)} == {generic.id, release.id}
    assert [item.id for item in approval_service.list_items(
        db, actor=super_admin_user, exclude_actions=("agent_package.publish",),
    )] == [generic.id]


def test_approval_counts_follow_actor_visibility_and_exclude_requested_actions(db, admin_user):
    rows = [
        ApprovalItem(
            title=f"待办 {index}", action="project.update", resource="project:1",
            risk_level="high", status="pending", decision="escalate",
        )
        for index in range(105)
    ]
    release = ApprovalItem(
        title="发布待办", action="agent_package.publish", resource="custom_agent_version:1",
        risk_level="high", status="pending", decision="escalate",
    )
    completed = ApprovalItem(
        title="已完成", action="project.update", resource="project:1",
        risk_level="high", status="approved", decision="allow",
    )
    db.add_all([*rows, release, completed])
    db.commit()

    visible_pending = approval_service.list_items(
        db, status="pending", actor=admin_user, exclude_actions=("agent_package.publish",),
    )
    pending_count = approval_service.count_items(
        db, status="pending", actor=admin_user, exclude_actions=("agent_package.publish",),
    )

    assert len(visible_pending) == 105
    assert pending_count == len(visible_pending)


def test_sensitive_approval_never_uses_low_risk_auto_approval(db, super_admin_user):
    """服务器动作即使被错误标为低风险，也必须进入人工超管审批。"""
    item = approval_service.create_or_auto_decide(
        db,
        title="读取服务器日志",
        action="shell.read",
        resource="server",
        risk_level="low",
        decision="allow",
        reason="错误的低风险策略",
        actor=super_admin_user,
    )

    assert item.status == "pending"
    assert item.decision is None

    config_item = approval_service.create_or_auto_decide(
        db,
        title="更新生产配置",
        action="production_config.update",
        resource="production_config",
        risk_level="low",
        decision="allow",
        reason="错误的低风险策略",
        actor=super_admin_user,
    )
    assert config_item.status == "pending"
    assert config_item.decision is None


def test_copilot_request_id_is_database_unique(db, admin_user):
    """同一副驾驶确认请求只能创建一条审批，幂等不依赖进程锁。"""
    kwargs = {
        "title": "停用 Agent",
        "action": "agent.toggle",
        "resource": "agent:code_reviewer",
        "risk_level": "high",
        "decision": "escalate",
        "reason": "test",
        "agent_code": "manager",
        "actor": admin_user,
        "copilot_request_id": "copilot-request-unique",
    }
    first = approval_service.create_or_auto_decide(db, **kwargs)

    with pytest.raises(IntegrityError):
        approval_service.create_or_auto_decide(db, **kwargs)
    db.rollback()

    rows = db.query(ApprovalItem).filter(
        ApprovalItem.copilot_request_id == "copilot-request-unique",
    ).all()
    assert [item.id for item in rows] == [first.id]


def test_approval_side_effect_failure_rolls_back_status(db, admin_user, super_admin_user, monkeypatch):
    """真实副作用失败时审批状态必须与业务修改一起回滚。"""
    item = approval_service.create_or_auto_decide(
        db,
        title="失败事务",
        action="agent.toggle",
        resource="agent:missing",
        risk_level="high",
        decision="escalate",
        reason="test",
        agent_code="manager",
        request={"context": {"agent_code": "missing", "enable": False}},
        actor=admin_user,
    )
    # 该事项默认由小菱自动审批；这里保留 pending 以单独验证副作用回滚。
    item.status = "pending"
    item.decision = None
    item.decided_by = None
    item.decided_at = None
    db.commit()
    monkeypatch.setattr(
        approval_service,
        "_apply_approval_side_effect",
        lambda *_args, **_kwargs: (_ for _ in ()).throw(RuntimeError("side effect failed")),
    )

    with pytest.raises(RuntimeError, match="side effect failed"):
        approval_service.decide_item(db, super_admin_user, item.id, approve=True)

    db.expire_all()
    persisted = db.get(ApprovalItem, item.id)
    assert persisted.status == "pending"
    assert persisted.decided_by is None


def test_sensitive_approvals_are_super_admin_only_but_program_approvals_remain_available(
    db, admin_user, super_admin_user
):
    """普通管理员不能读取或处理服务器审批，但仍能处理程序内容审批。"""
    crawl_job = AgentJob(
        job_code="approval-crawl",
        job_type="crawl",
        agent_code="knowledge_distiller",
        schedule="manual",
        status="enabled",
    )
    reflection_job = AgentJob(
        job_code="approval-reflection",
        job_type="reflection",
        agent_code="reflection",
        schedule="manual",
        status="enabled",
    )
    db.add_all([crawl_job, reflection_job])
    db.flush()
    server_approval = ApprovalItem(
        title="执行生产运维",
        action="responses.admin_execute_operation",
        resource="response_run:server-operation",
        risk_level="critical",
        status="pending",
        decision="escalate",
        request_json=json.dumps({"owner_user_id": super_admin_user.id, "arguments": {"action": "restart_service"}}),
    )
    global_config_approval = ApprovalItem(
        title="更新全局 LLM 配置",
        action="responses.admin_execute_capability",
        resource="response_run:global-config",
        risk_level="critical",
        status="pending",
        decision="escalate",
        request_json=json.dumps({
            "owner_user_id": super_admin_user.id,
            "arguments": {"capability": "llm.config.update", "params": {}},
        }),
    )
    restricted_job_approval = ApprovalItem(
        title="手动抓取外部知识",
        action="responses.admin_execute_capability",
        resource="response_run:crawl",
        risk_level="critical",
        status="pending",
        decision="escalate",
        request_json=json.dumps({
            "owner_user_id": admin_user.id,
            "arguments": {"capability": "jobs.run", "params": {"job_id": crawl_job.id}},
        }),
    )
    owned_program_response = ApprovalItem(
        title="更新程序内反思任务",
        action="responses.admin_execute_capability",
        resource="response_run:reflection",
        risk_level="high",
        status="pending",
        decision="escalate",
        request_json=json.dumps({
            "owner_user_id": admin_user.id,
            "arguments": {"capability": "jobs.update", "params": {"job_id": reflection_job.id}},
        }),
    )
    foreign_program_response = ApprovalItem(
        title="其他管理员的程序内审批",
        action="responses.admin_execute_capability",
        resource="response_run:foreign",
        risk_level="high",
        status="pending",
        decision="escalate",
        request_json=json.dumps({
            "owner_user_id": super_admin_user.id,
            "arguments": {"capability": "jobs.update", "params": {"job_id": reflection_job.id}},
        }),
    )
    program_approval = ApprovalItem(
        title="更新程序内项目",
        action="project.update",
        resource="project:1",
        risk_level="high",
        status="pending",
        decision="escalate",
    )
    db.add_all([
        server_approval,
        global_config_approval,
        restricted_job_approval,
        owned_program_response,
        foreign_program_response,
        program_approval,
    ])
    db.commit()

    ordinary_items = approval_service.list_items(db, actor=admin_user)
    assert {item.id for item in ordinary_items} == {owned_program_response.id, program_approval.id}
    agent_items = admin_agent_tools.admin_list_approvals(db, admin_user, status="")
    assert agent_items.success is True
    assert {item["id"] for item in agent_items.data} == {owned_program_response.id, program_approval.id}
    super_items = approval_service.list_items(db, actor=super_admin_user)
    assert {item.id for item in super_items} == {
        server_approval.id,
        global_config_approval.id,
        foreign_program_response.id,
        program_approval.id,
    }
    with pytest.raises(ForbiddenError, match="超级管理员"):
        approval_service.decide_item(db, admin_user, server_approval.id, approve=True)
    with pytest.raises(ForbiddenError, match="超级管理员"):
        approval_service.decide_item(db, admin_user, server_approval.id, approve=False)
    db.refresh(server_approval)
    assert server_approval.status == "pending"
    assert server_approval.decided_by is None

    for item in (restricted_job_approval, owned_program_response):
        for approve in (True, False):
            with pytest.raises(ForbiddenError):
                approval_service.decide_item(db, super_admin_user, item.id, approve=approve)
        assert item.status == "pending"

    for item in (restricted_job_approval, foreign_program_response):
        for approve in (True, False):
            with pytest.raises(ForbiddenError, match="超级管理员"):
                approval_service.decide_item(db, admin_user, item.id, approve=approve)
        db.refresh(item)
        assert item.status == "pending"
        assert item.decided_by is None

    with pytest.raises(ForbiddenError, match="高风险业务审批|服务器操作仅限超级管理员"):
        approval_service.decide_item(db, admin_user, program_approval.id, approve=True)
    assert approval_service.decide_item(db, super_admin_user, program_approval.id, approve=True).status == "approved"
    assert approval_service.decide_item(db, super_admin_user, server_approval.id, approve=False).status == "rejected"


@pytest.mark.parametrize("risk", ["high", "critical"])
@pytest.mark.parametrize("approve", [True, False])
def test_high_risk_business_decision_requires_unique_super_admin(
    db, admin_user, super_admin_user, risk, approve,
):
    peer = User(username="approval-peer", password="unused", role="admin", status=1)
    unverified = User(username="approval-unverified", password="unused", role="super_admin", status=1)
    db.add_all([peer, unverified])
    db.commit()
    item = approval_service.create_or_auto_decide(
        db, actor=admin_user, title="删除核心生产数据", action="production.delete",
        resource="production:db", risk_level=risk, decision="escalate", reason="需要平台复核",
    )

    assert item.id in {row.id for row in approval_service.list_items(db, actor=super_admin_user)}
    for actor in (admin_user, peer, unverified):
        with pytest.raises(ForbiddenError, match="高风险业务审批|服务器操作仅限超级管理员"):
            approval_service.decide_item(db, actor, item.id, approve=approve)
    assert item.status == "pending" and item.decided_by is None

    resolved = approval_service.decide_item(db, super_admin_user, item.id, approve=approve)
    assert resolved.status == ("approved" if approve else "rejected")
    assert resolved.decided_by == super_admin_user.id


@pytest.mark.parametrize("risk", ["low", "medium"])
def test_ordinary_admin_can_still_handle_low_medium_business_approval(db, admin_user, risk):
    item = approval_service.create_or_auto_decide(
        db, actor=admin_user, title="更新内部项目", action="project.update",
        resource="project:1", risk_level=risk, decision="escalate", reason="需要人工确认",
    )
    assert item.status == "auto_approved"
    assert item.decision == "allow"


def test_malformed_responses_approval_is_hidden_and_undecidable_for_normal_admin(db, admin_user):
    """缺 owner 或损坏请求数据的 Responses 审批必须 fail closed。"""
    item = ApprovalItem(
        title="损坏的 Responses 审批",
        action="responses.admin_execute_capability",
        resource="response_run:malformed",
        risk_level="high",
        status="pending",
        decision="escalate",
        request_json="not-json",
    )
    db.add(item)
    db.commit()

    assert item.id not in {row.id for row in approval_service.list_items(db, actor=admin_user)}
    with pytest.raises(ForbiddenError, match="超级管理员"):
        approval_service.decide_item(db, admin_user, item.id, approve=True)
    db.refresh(item)
    assert item.status == "pending"
    assert item.decided_by is None


def test_tool_gateway_escalates_high_risk_action(db, admin_user):
    """验证工具网关会把高风险动作升级审批并写日志。"""
    result = tool_gateway.execute(
        db,
        agent_code="manager",
        tool_code="config",
        action="production_config.update",
        resource="production_config",
        input_summary="change prod config",
        actor=admin_user,
    )

    assert result.success is False
    assert result.status == "escalated"
    assert result.approval_id is not None
    assert result.log_id is not None


def test_tool_gateway_does_not_execute_unclassified_action(db, admin_user):
    calls = []
    result = tool_gateway.execute(
        db,
        agent_code="future_agent",
        tool_code="new_external_tool",
        action="external_target.dispatch",
        resource="target:example.test",
        handler=lambda: calls.append("called"),
        actor=admin_user,
    )

    assert result.success is False
    assert result.status == "escalated"
    assert result.risk_level == "high"
    assert result.approval_id is not None
    assert calls == []


def test_tool_gateway_applies_tool_permission_deny(db):
    """验证工具权限配置会真实阻断工具网关调用。"""
    db.add(AgentToolPermission(
        agent_code="manager",
        tool_code="shell",
        permission="deny",
        risk_level="critical",
        enabled=1,
        note="禁止 shell",
    ))
    db.commit()

    result = tool_gateway.execute(
        db,
        agent_code="manager",
        tool_code="shell",
        action="shell.read",
        resource="workspace",
    )

    assert result.success is False
    assert result.status == "denied"
    assert result.risk_level == "critical"


def test_tool_gateway_rejects_unknown_persisted_permission(db):
    """旧工具权限脏值必须 fail closed，且不得调用实际 handler。"""
    db.add(AgentToolPermission(
        agent_code="manager",
        tool_code="reader",
        permission="permit",
        risk_level="low",
        enabled=1,
    ))
    db.commit()
    called = False

    def handler():
        nonlocal called
        called = True
        return {"ok": True}

    result = tool_gateway.execute(
        db,
        agent_code="manager",
        tool_code="reader",
        action="knowledge.read",
        resource="workspace",
        handler=handler,
    )

    assert result.status == "denied"
    assert result.risk_level == "critical"
    assert called is False


def test_tool_gateway_rejects_allow_permission_with_unknown_risk(db):
    """allow 也必须先校验风险脏值，不能通过提前返回绕过 fail-closed。"""
    db.add(AgentToolPermission(
        agent_code="manager",
        tool_code="reader",
        permission="allow",
        risk_level="future-risk",
        enabled=1,
    ))
    db.commit()
    called = False

    def handler():
        nonlocal called
        called = True
        return {"ok": True}

    result = tool_gateway.execute(
        db,
        agent_code="manager",
        tool_code="reader",
        action="knowledge.read",
        resource="workspace",
        handler=handler,
    )

    assert result.status == "denied"
    assert result.risk_level == "critical"
    assert called is False


def test_tool_gateway_boundary_defaults_to_deny_for_out_of_scope_tool(db):
    """验证配置职责边界后，未知工具不能因默认低风险而越权放行。"""
    db.add(AgentProfile(
        code="bounded_reviewer",
        name="受限审查Agent",
        category="quality",
        config_json=json.dumps({
            "governance_boundary": {
                "allowed_tools": ["source_reader"],
                "approval_tools": ["workflow_dispatch"],
                "blocked_tools": ["shell"],
            }
        }),
    ))
    db.commit()

    allowed = tool_gateway.execute(
        db,
        agent_code="bounded_reviewer",
        tool_code="source_reader",
        action="source.read",
        resource="project:1",
    )
    unknown = tool_gateway.execute(
        db,
        agent_code="bounded_reviewer",
        tool_code="report_builder",
        action="report.build",
        resource="project:1",
    )

    assert allowed.status == "success"
    assert unknown.status == "denied"
    assert unknown.risk_level == "high"


def test_tool_gateway_boundary_escalation_cannot_be_downgraded_by_allow_permission(db):
    """验证显式 allow 不能绕过职责边界要求的审批。"""
    db.add(AgentProfile(
        code="bounded_manager",
        name="受限管理Agent",
        category="governance",
        config_json=json.dumps({
            "governance_boundary": {
                "allowed_tools": ["governance_reader"],
                "approval_tools": ["workflow_dispatch"],
                "blocked_tools": ["shell"],
            }
        }),
    ))
    db.add(AgentToolPermission(
        agent_code="bounded_manager",
        tool_code="workflow_dispatch",
        permission="allow",
        risk_level="low",
        enabled=1,
    ))
    db.commit()

    result = tool_gateway.execute(
        db,
        agent_code="bounded_manager",
        tool_code="workflow_dispatch",
        action="workflow.dispatch",
        resource="review:1",
    )

    assert result.status == "escalated"
    assert result.risk_level == "high"


def test_agent_governance_sync_profiles_creates_governance_agents(db):
    """验证治理 Agent 画像可同步并绑定自我进化 skill。"""
    rows = agent_governance_service.sync_profiles(db)
    manager = next(row for row in rows if row.code == "manager")
    data = agent_governance_service.profile_to_dict(db, manager)

    assert manager.name == "小菱管理权限边界(兼容策略)"
    boundary = data["config_json"]["governance_boundary"]
    assert "admin_execute_capability" in boundary["allowed_tools"]
    assert "admin_execute_capability" not in boundary["approval_tools"]
    assert "admin_execute_capability" not in boundary["blocked_tools"]
    permission = (
        db.query(AgentToolPermission)
        .filter_by(agent_code="manager", tool_code="admin_execute_capability")
        .one()
    )
    assert permission.permission == "allow"
    assert permission.enabled == 1
    assert "selfimprovingagent" in data["skills"]
    assert "reflection" in data["skills"]
    operations = [row for row in rows if row.code == "operations"]
    assert len(operations) == 1
    assert operations[0].name == "全服管理Agent"


def test_manager_admin_capability_contract_preserves_boundary_and_real_gateway(db):
    """受保护管理入口必须放行，未登记工具仍按 default-deny 阻断。"""
    db.add(
        AgentProfile(
            code="manager",
            name="管理Agent",
            config_json=json.dumps(
                {
                    "governance_boundary": {
                        "scope": "旧管理边界",
                        "allowed_tools": ["governance_reader"],
                        "approval_tools": ["admin_execute_capability", "workflow_dispatch"],
                        "blocked_tools": ["admin_execute_capability", "shell"],
                    },
                    "custom": {"preserved": True},
                },
                ensure_ascii=False,
            ),
        )
    )
    db.commit()

    rows = agent_governance_service.sync_profiles(db)
    manager = next(row for row in rows if row.code == "manager")
    config = json.loads(manager.config_json)
    boundary = config["governance_boundary"]
    assert config["custom"] == {"preserved": True}
    assert boundary["scope"] == "旧管理边界"
    assert boundary["allowed_tools"] == ["admin_execute_capability", "governance_reader"]
    assert boundary["approval_tools"] == ["workflow_dispatch"]
    assert boundary["blocked_tools"] == ["shell"]

    allowed = tool_gateway.authorize(
        db,
        agent_code="manager",
        tool_code="admin_execute_capability",
        action="admin.users.list",
        resource="/admin/users",
    )
    denied = tool_gateway.authorize(
        db,
        agent_code="manager",
        tool_code="unregistered_admin_escape",
        action="admin.escape",
        resource="/admin/users",
    )
    assert allowed.decision == policy_engine.ALLOW
    assert denied.decision == policy_engine.DENY
    assert "不在职责边界" in denied.reason


def test_manager_profile_update_cannot_remove_protected_admin_gateway(db):
    agent_governance_service.sync_profiles(db)
    updated = agent_governance_service.update_profile(
        db,
        "manager",
        {
            "config_json": {
                "governance_boundary": {
                    "allowed_tools": [],
                    "approval_tools": ["admin_execute_capability"],
                    "blocked_tools": ["admin_execute_capability"],
                }
            }
        },
    )
    boundary = json.loads(updated.config_json)["governance_boundary"]
    assert boundary["allowed_tools"] == ["admin_execute_capability"]
    assert boundary["approval_tools"] == []
    assert boundary["blocked_tools"] == []


def test_agent_governance_sync_preserves_disabled_runtime_state(db):
    """刷新治理画像不得把管理员停用的 Agent 恢复为空闲。"""
    rows = agent_governance_service.sync_profiles(db)
    manager = next(row for row in rows if row.code == "manager")
    manager.is_enabled = 0
    manager.status = "disabled"
    db.commit()

    refreshed = agent_governance_service.sync_profiles(db)
    manager = next(row for row in refreshed if row.code == "manager")

    assert manager.is_enabled == 0
    assert manager.status == "disabled"
    assert agent_governance_service.is_runtime_enabled(db, "manager") is False
    assert agent_governance_service.is_runtime_enabled(db, "legacy_without_profile") is True


def test_high_risk_agent_knowledge_is_auto_approved_and_activated(db, admin_user):
    """个人知识类变更由小菱自动审批并立即生效。"""
    doc = agent_knowledge_service.add_document(
        db,
        agent_code="security",
        title="高风险外部知识",
        content="需要审批的外部内容",
        source_type="url",
        source_ref="https://example.com/risk",
        risk_level="high",
        confidence=0.4,
    )
    approval = db.query(ApprovalItem).filter(ApprovalItem.action == "knowledge.activate").first()

    assert approval is not None
    assert approval.status == "auto_approved"
    db.refresh(doc)
    assert doc.status == "active"


def test_agent_knowledge_crawls_project_code_source(db, admin_user):
    """验证项目代码来源可被每日抓取任务沉淀为 Agent 知识。"""
    project = Project(user_id=admin_user.id, project_name="Prism", language="python", status="active")
    db.add(project)
    db.commit()
    db.refresh(project)
    code_file = CodeFile(
        project_id=project.id,
        file_name="policy.py",
        file_path="backend/policy.py",
        language="python",
        size_bytes=20,
        line_count=1,
        content="def allow():\n    return True",
        status="active",
    )
    db.add(code_file)
    db.commit()

    agent_knowledge_service.upsert_source(
        db,
        agent_code="manager",
        source_type="project",
        source_uri=str(project.id),
        config={"file_limit": 5},
    )
    result = agent_knowledge_service.crawl_enabled_sources(db, agent_code="manager")
    docs = agent_knowledge_service.list_docs(db, agent_code="manager")

    assert result["doc_count"] == 1
    assert docs[0].source_ref == f"code_file:{code_file.id}"
    assert docs[0].status == "active"


def test_agent_knowledge_crawls_official_url_source(db, monkeypatch):
    """验证官方 URL 来源会抓取并抽取 HTML 文本。"""
    monkeypatch.setattr(
        "app.utils.public_http.socket.getaddrinfo",
        lambda _host, port, **_kwargs: [(None, None, None, None, ("93.184.216.34", port))],
    )
    monkeypatch.setattr(
        agent_knowledge_service,
        "_fetch_text_url",
        lambda url: "<html><body><h1>Policy Guide</h1><p>Use approvals.</p></body></html>",
    )
    agent_knowledge_service.upsert_source(
        db,
        agent_code="policy",
        source_type="official",
        source_uri="https://docs.example.com/policy",
    )

    result = agent_knowledge_service.crawl_enabled_sources(db, agent_code="policy")
    docs = agent_knowledge_service.list_docs(db, agent_code="policy")

    assert result["doc_count"] == 1
    assert docs[0].title == "Policy Guide"
    assert docs[0].source_type == "official"


def test_agent_knowledge_crawls_github_issue_source(db, monkeypatch):
    """验证 GitHub issue/PR 来源会通过 GitHub API 生成知识文档。"""
    monkeypatch.setattr(
        "app.utils.public_http.socket.getaddrinfo",
        lambda _host, port, **_kwargs: [(None, None, None, None, ("140.82.112.4", port))],
    )
    monkeypatch.setattr(
        agent_knowledge_service,
        "_fetch_json_url",
        lambda url: {
            "number": 12,
            "title": "审批链路需要审计",
            "body": "记录风险分、审批人和决策原因。",
            "state": "open",
            "html_url": "https://github.com/org/repo/issues/12",
            "labels": [{"name": "governance"}],
            "user": {"login": "maintainer"},
        },
    )
    agent_knowledge_service.upsert_source(
        db,
        agent_code="approval",
        source_type="github",
        source_uri="https://github.com/org/repo/issues/12",
    )

    result = agent_knowledge_service.crawl_enabled_sources(db, agent_code="approval")
    docs = agent_knowledge_service.list_docs(db, agent_code="approval")

    assert result["doc_count"] == 1
    assert "Issue #12" in docs[0].title
    assert docs[0].source_ref == "https://github.com/org/repo/issues/12"


def test_agent_knowledge_url_validation_blocks_private_urls(monkeypatch):
    """验证外部知识抓取无视放宽开关，始终阻断内网 URL。"""
    monkeypatch.setattr(agent_knowledge_service.settings, "agent_knowledge_allow_private_urls", True)
    monkeypatch.setattr(agent_knowledge_service.settings, "agent_knowledge_enforce_dns_check", False)
    monkeypatch.setattr(agent_knowledge_service.settings, "agent_knowledge_github_token", "should-not-leak")
    monkeypatch.setattr(
        "app.utils.public_http.socket.getaddrinfo",
        lambda _host, port, **_kwargs: [(None, None, None, None, ("140.82.112.4", port))],
    )

    assert agent_knowledge_service._validate_knowledge_url("http://127.0.0.1:8000/admin") == ""
    assert (
        agent_knowledge_service._validate_knowledge_url(
            "https://api.github.com/repos/org/repo/issues?state=open&per_page=1",
        )
        == "https://api.github.com/repos/org/repo/issues?state=open&per_page=1"
    )


def test_agent_knowledge_upsert_rejects_dns_alias_to_loopback_without_http(db, monkeypatch):
    """保存时就拒绝解析到回环地址的 DNS 别名，且不发起 HTTP。"""
    calls = {"clients": 0}

    class ForbiddenClient:
        def __init__(self, *args, **kwargs):
            calls["clients"] += 1
            raise AssertionError("不应创建 HTTP 客户端")

    monkeypatch.setattr(agent_knowledge_service.settings, "agent_knowledge_allow_private_urls", True)
    monkeypatch.setattr(agent_knowledge_service.settings, "agent_knowledge_enforce_dns_check", False)
    monkeypatch.setattr(
        "app.utils.public_http.socket.getaddrinfo",
        lambda _host, port, **_kwargs: [(None, None, None, None, ("127.0.0.1", port))],
    )
    monkeypatch.setattr(agent_knowledge_service.httpx, "Client", ForbiddenClient)

    with pytest.raises(ValidationError, match=r"公网 HTTP\(S\) URL"):
        agent_knowledge_service.upsert_source(
            db,
            agent_code="security",
            source_type="official",
            source_uri="https://metadata.attacker.example/latest",
        )

    assert calls["clients"] == 0
    assert db.query(AgentKnowledgeSource).count() == 0


def test_agent_knowledge_crawl_rejects_unsafe_legacy_source_without_http(db, monkeypatch):
    """历史库中的不安全外部来源不会进入 HTTP 抓取。"""
    calls = {"clients": 0}

    class ForbiddenClient:
        def __init__(self, *args, **kwargs):
            calls["clients"] += 1
            raise AssertionError("旧脏数据不应创建 HTTP 客户端")

    db.add(AgentKnowledgeSource(
        agent_code="security",
        source_type="docs",
        source_uri="https://legacy.attacker.example/internal",
        whitelist=1,
        enabled=1,
        config_json="{}",
    ))
    db.commit()
    monkeypatch.setattr(agent_knowledge_service.settings, "agent_knowledge_allow_private_urls", True)
    monkeypatch.setattr(
        "app.utils.public_http.socket.getaddrinfo",
        lambda _host, port, **_kwargs: [(None, None, None, None, ("169.254.169.254", port))],
    )
    monkeypatch.setattr(agent_knowledge_service.httpx, "Client", ForbiddenClient)

    result = agent_knowledge_service.crawl_enabled_sources(db, agent_code="security")

    assert result["doc_count"] == 0
    assert result["skipped"] == [{"source_id": 1, "reason": "无可抓取内容"}]
    assert calls["clients"] == 0


def test_agent_knowledge_fetch_blocks_unsafe_redirect(monkeypatch):
    """验证知识抓取会阻断 DNS 别名跳转到内网地址。"""
    calls = {"get": 0, "client_kwargs": {}, "request": {}}
    monkeypatch.setattr(agent_knowledge_service.settings, "agent_knowledge_github_token", "should-not-leak")

    class FakeResponse:
        """用于模拟 HTTP 跳转响应。"""

        status_code = 302
        content = b""
        encoding = "utf-8"
        headers = {"location": "https://metadata.attacker.example/private"}

        def raise_for_status(self):
            """模拟 httpx 响应接口。"""
            return None

    class FakeClient:
        """用于模拟 httpx.Client 上下文。"""

        def __init__(self, *args, **kwargs):
            """保存构造参数以兼容真实 Client 接口。"""
            calls["client_kwargs"] = kwargs

        def __enter__(self):
            """进入上下文。"""
            return self

        def __exit__(self, exc_type, exc, tb):
            """退出上下文。"""
            return False

        def get(self, url, headers=None, extensions=None):
            """返回跳转到内网的响应。"""
            calls["get"] += 1
            calls["request"] = {"url": url, "headers": headers, "extensions": extensions}
            return FakeResponse()

    def resolve(host: str, port: int, **_kwargs):
        ip = "127.0.0.1" if host == "metadata.attacker.example" else "93.184.216.34"
        return [(None, None, None, None, (ip, port))]

    monkeypatch.setattr(agent_knowledge_service.settings, "agent_knowledge_allow_private_urls", True)
    monkeypatch.setattr(agent_knowledge_service.settings, "agent_knowledge_enforce_dns_check", False)
    monkeypatch.setattr("app.utils.public_http.socket.getaddrinfo", resolve)
    monkeypatch.setattr(agent_knowledge_service.httpx, "Client", FakeClient)

    assert agent_knowledge_service._fetch_text_url("https://docs.example.com/redirect") == ""
    assert calls["get"] == 1
    assert calls["request"]["url"] == "https://93.184.216.34/redirect"
    assert calls["request"]["headers"]["Host"] == "docs.example.com"
    assert "Authorization" not in calls["request"]["headers"]
    assert calls["request"]["extensions"] == {"sni_hostname": "docs.example.com"}
    assert calls["client_kwargs"]["trust_env"] is False
    assert calls["client_kwargs"]["follow_redirects"] is False


def test_policy_artifact_rollback_restores_policy_rule(db):
    """验证策略 artifact 回滚会反写策略规则。"""
    rule = PolicyRule(
        rule_code="allow_knowledge",
        name="允许知识读取",
        subject="agent:*",
        action="knowledge.read",
        resource="*",
        effect="allow",
        risk_level="low",
        priority=10,
        enabled=1,
    )
    db.add(rule)
    db.commit()
    db.refresh(rule)
    snapshot = (
        '{"rule_id": %d, "rule_code": "allow_knowledge", "name": "允许知识读取", '
        '"subject": "agent:*", "action": "knowledge.read", "resource": "*", '
        '"effect": "allow", "risk_level": "low", "condition_json": "{}", '
        '"priority": 10, "enabled": 1}'
    ) % rule.id
    version = rollback_service.create_version(
        db,
        agent_code="policy",
        artifact_type="policy",
        version="v1",
        content=snapshot,
        snapshot=snapshot,
        status="stable",
    )
    rule.effect = "deny"
    rule.risk_level = "critical"
    db.commit()

    rollback_service.rollback_version(db, version.id)
    db.refresh(rule)

    assert rule.effect == "allow"
    assert rule.risk_level == "low"


def test_agent_scheduler_runtime_parses_daily_schedule():
    """验证治理后台调度器可解析每日调度表达式。"""
    assert agent_scheduler_runtime._parse_daily_schedule("daily@02:30") == (2, 30)
    assert agent_scheduler_runtime._parse_daily_schedule("manual") is None
    assert agent_scheduler_runtime._parse_daily_schedule("daily@25:00") is None


def test_agent_scheduler_runtime_respects_disabled_config(monkeypatch):
    """验证关闭配置时不会启动治理后台调度器。"""
    monkeypatch.setattr(agent_scheduler_runtime.settings, "agent_governance_scheduler_enabled", False)
    agent_scheduler_runtime.stop_agent_governance_scheduler()

    agent_scheduler_runtime.start_agent_governance_scheduler()

    assert agent_scheduler_runtime._scheduler is None
