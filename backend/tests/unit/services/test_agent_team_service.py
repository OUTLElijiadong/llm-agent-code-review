"""动态子 Agent 团队服务契约测试。"""

import json
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from sqlalchemy.orm import Session
from sqlalchemy.sql.dml import Update

from app.models.agent_capability import SandboxEnvironment
from app.models.agent_governance import AgentMemory
from app.models.agent_mesh import AgentMeshConversation, AgentMeshMessage
from app.models.agent_response_run import AgentResponseRun
from app.models.agent_team import AgentTeam, AgentTeamEvent, AgentTeamMember, AgentTeamTask
from app.models.code_file import CodeFile
from app.models.custom_agent import CustomAgent, CustomAgentRelease, CustomAgentVersion
from app.models.project import Project
from app.models.project_source_revision import ProjectSourceRevision
from app.models.rbac import Permission, Role, RolePermission, UserRole
from app.models.user import User
from app.schemas.agent_team import AgentTeamCreateIn
from app.services import agent_mesh_service, agent_responses_service, agent_team_service, sandbox_service
from app.services.ai_usage_context import usage_context
from app.services.declarative_agent_runtime import DeclarativeReviewAgentFactory


@pytest.fixture()
def team_user():
    return SimpleNamespace(id=7, role="user", username="owner")


def _payload(**overrides):
    value = {
        "surface": "user",
        "session_id": "session-a1",
        "title": "发布前验证",
        "objective": "执行多 Agent 验证",
        "members": [
            {
                "member_key": "reader",
                "display_name": "读取 Agent",
                "address": "agent:project_analyzer",
                "role": "worker",
            },
            {
                "member_key": "reviewer",
                "display_name": "验证 Agent",
                "address": "agent:code_reviewer",
                "role": "verifier",
            },
        ],
        "tasks": [
            {
                "task_key": "read",
                "member_key": "reader",
                "title": "读取项目",
                "instructions": "读取项目",
                "depends_on": [],
            },
            {
                "task_key": "verify",
                "member_key": "reviewer",
                "title": "验证结果",
                "instructions": "验证读取结果",
                "depends_on": ["read"],
            },
        ],
    }
    value.update(overrides)
    return AgentTeamCreateIn.model_validate(value)


def test_dependency_context_has_strict_utf8_byte_budget_and_preserves_task_states():
    context = {
        f"dependency_{index}": {
            "status": "completed" if index % 2 == 0 else "failed",
            "result": {"summary": "前序结论🙂" * 50_000, "findings": [{"title": "结论"} for _ in range(300)]},
            "finding_summary": {"items": [{"title": "发现" * 100} for _ in range(200)]},
            "coverage_summary": {"coverage_status": "partial"},
        }
        for index in range(4)
    }

    context["dependency_0"]["verified_review_task_id"] = 481
    bounded = agent_team_service._limit_dependency_context_bytes(context)

    encoded = json.dumps(bounded, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    assert len(encoded) <= agent_team_service.MAX_DEPENDENCY_CONTEXT_BYTES
    assert set(bounded) == set(context)
    assert {key: value["status"] for key, value in bounded.items()} == {
        key: value["status"] for key, value in context.items()
    }
    assert all(value["context_truncated"] is True for value in bounded.values())
    assert bounded["dependency_0"]["verified_review_task_id"] == 481
    assert encoded.decode("utf-8")


def test_dependency_context_bounds_nested_singleton_values():
    context = {"previous": {"status": "completed", "result": {"nested": [{"detail": "🙂" * 50_000}]}}}

    bounded = agent_team_service._limit_dependency_context_bytes(context)

    encoded_size = len(json.dumps(bounded, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))
    assert encoded_size <= agent_team_service.MAX_DEPENDENCY_CONTEXT_BYTES
    assert bounded["previous"]["status"] == "completed"
    assert bounded["previous"]["context_truncated"] is True


def test_dependency_context_truncates_inside_multibyte_character_safely():
    source = "ab🙂" * 10_001 + "a"
    context = {"previous": {"status": "completed", "result": {"summary": source}}}

    bounded = agent_team_service._limit_dependency_context_bytes(context)

    encoded = json.dumps(bounded, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    assert len(encoded) <= agent_team_service.MAX_DEPENDENCY_CONTEXT_BYTES
    summary = bounded["previous"]["result"]["summary"]
    marker = "…[前序上下文按 UTF-8 字节上限截断]"
    raw_source = source.encode("utf-8")
    expected_prefix = raw_source[: len(raw_source) // 2].decode("utf-8", errors="ignore")
    assert summary == expected_prefix + marker
    assert len(expected_prefix.encode("utf-8")) < len(raw_source) // 2  # 截断点落在 emoji 字节序列中部。
    assert encoded.decode("utf-8")


def test_dependency_context_fails_closed_if_task_metadata_exceeds_budget():
    context = {"dependency_" + "x" * 40_000: {"status": "completed"}}

    with pytest.raises(agent_team_service.AgentTeamValidationError, match="字节上限"):
        agent_team_service._limit_dependency_context_bytes(context)


def test_dependency_context_under_budget_is_returned_unchanged():
    context = {"previous": {"status": "completed", "result": {"summary": "上游结果"}}}

    assert agent_team_service._limit_dependency_context_bytes(context) is context


def test_client_cannot_inject_server_owned_team_retry_metadata():
    payload = _payload()
    payload.tasks[0].input = {
        "question": "只读分析",
        "_execution_strategy": {"automatic": True, "attempt": 99, "mode": "forged"},
        "_agent_team": {"team_id": 999, "lease_token": "forged"},
    }

    cleaned = agent_team_service._strip_untrusted_team_metadata(payload)

    assert cleaned.tasks[0].input == {"question": "只读分析"}


def _branching_payload(*, root_attempts=1):
    return _payload(tasks=[
        {"task_key": "read", "member_key": "reader", "title": "主分支", "instructions": "读取主分支",
         "priority": 100, "max_attempts": root_attempts},
        {"task_key": "sibling", "member_key": "reader", "title": "独立分支", "instructions": "读取独立分支",
         "priority": 90},
        {"task_key": "spare", "member_key": "reader", "title": "排队分支", "instructions": "读取排队分支",
         "priority": 80},
        {"task_key": "followup", "member_key": "reader", "title": "独立分支后继", "instructions": "处理独立结果",
         "depends_on": ["sibling"]},
        {"task_key": "verify", "member_key": "reviewer", "title": "最终复核", "instructions": "复核全部分支",
         "depends_on": ["read", "spare", "followup"]},
    ])


def _fail_claim(db, team_id, claim, *, retryable=False):
    return agent_team_service.complete_task(
        db, team_id, claim["task_id"], lease_token=claim["lease_token"],
        result={"status": "failed", "summary": "确定性失败", "retryable": retryable},
        success=False, error="确定性失败",
    )


def _claimed_deploy_and_verifier(db, team_user):
    db.add(User(id=team_user.id, username="handoff-owner", password="x", role="user", status=1))
    project = Project(
        id=31,
        user_id=team_user.id,
        project_name="资源交接项目",
        description="",
        language="python",
        status="active",
    )
    revision = ProjectSourceRevision(
        id=41,
        project_id=project.id,
        owner_id=team_user.id,
        revision_no=1,
        source_sha256="a" * 64,
        parent_sha256="b" * 64,
        repaired_files_json="[]",
        repair_notes="",
        archive_blob=b"zip",
        create_time=datetime.now(timezone.utc),
        update_time=datetime.now(timezone.utc),
    )
    db.add_all([project, revision])
    db.commit()
    created = agent_team_service.create_team_from_xiaoling(
        db,
        team_user,
        _payload(
            members=[
                {
                    "member_key": "deployer",
                    "display_name": "部署 Agent",
                    "address": "agent:sandbox_deployer",
                    "role": "worker",
                },
                {
                    "member_key": "verifier",
                    "display_name": "验证 Agent",
                    "address": "agent:test_verifier",
                    "role": "verifier",
                },
            ],
            tasks=[
                {
                    "task_key": "deploy",
                    "member_key": "deployer",
                    "title": "部署",
                    "instructions": "在隔离沙箱部署",
                    "input": {
                        "operation": "deploy",
                        "project_id": project.id,
                        "language": "python",
                        "source_revision_id": revision.id,
                    },
                },
                {
                    "task_key": "verify",
                    "member_key": "verifier",
                    "title": "验证",
                    "instructions": "执行黑白盒验证",
                    "depends_on": ["deploy"],
                    "input": {
                        "operation": "run_full_project_validation",
                        "project_id": project.id,
                        "language": "python",
                        "source_revision_id": revision.id,
                    },
                },
            ],
        ),
    )
    deploy_claim = agent_team_service.claim_next_task(db, created["team_id"], lease_seconds=60)
    environment = SandboxEnvironment(
        public_id="sbx_ready_deploy",
        project_id=project.id,
        owner_id=team_user.id,
        worker_id=None,
        agent_code="sandbox_deployer",
        purpose="deploy",
        language="python",
        test_mode="deploy",
        status="ready",
        runtime="runsc",
        image_ref="python@sha256:fixed",
        image_digest="sha256:fixed",
        source_sha256=revision.source_sha256,
        resource_policy_json="{}",
        agent_config_json=json.dumps(
            {
                "source_revision_id": revision.id,
                "agent_team": {
                    "team_id": created["team_id"],
                    "task_id": deploy_claim["task_id"],
                    "attempt": deploy_claim["attempt_count"],
                },
            }
        ),
        expires_at=datetime.now(timezone.utc) + timedelta(hours=1),
    )
    db.add(environment)
    agent_team_service.attach_task_runtime_resource(
        db,
        owner_user_id=team_user.id,
        team_id=created["team_id"],
        task_id=deploy_claim["task_id"],
        lease_token=deploy_claim["lease_token"],
        resource_type="sandbox_environment",
        resource_id=environment.public_id,
        metadata={"purpose": "deploy"},
    )
    db.commit()
    deploy_result = {
        "status": "completed",
        "summary": "部署已就绪",
        "artifacts": [{"type": "sandbox_environment", "data": {"public_id": environment.public_id}}],
    }
    agent_team_service.complete_task(
        db,
        created["team_id"],
        deploy_claim["task_id"],
        lease_token=deploy_claim["lease_token"],
        result=deploy_result,
    )
    verifier_claim = agent_team_service.claim_next_task(db, created["team_id"], lease_seconds=60)
    return created, deploy_claim, verifier_claim, environment, deploy_result


def test_create_team_persists_graph_and_dependency_state(db, team_user):
    created = agent_team_service.create_team_from_xiaoling(db, team_user, _payload())
    assert created["status"] == "queued"
    assert created["tasks"][0]["status"] == "queued"
    assert created["tasks"][1]["status"] == "waiting_dependency"


def test_missing_task_member_is_rejected_before_supervisor_confirmation(db, team_user, monkeypatch):
    from app.services import agent_supervisor_service

    payload = _payload(tasks=[
        {"task_key": "read", "member_key": "reader", "title": "读取源码", "instructions": "静态分析源码"},
        {"task_key": "summary", "member_key": "missing_summarizer", "title": "汇总", "instructions": "汇总分析"},
    ])
    monkeypatch.setattr(
        agent_supervisor_service,
        "review_agent_team_plan",
        lambda *_args, **_kwargs: pytest.fail("缺失成员必须在风险复核前拒绝"),
    )

    with pytest.raises(
        agent_team_service.AgentTeamValidationError,
        match="任务 summary 引用不存在成员 missing_summarizer",
    ):
        agent_team_service.create_team_from_xiaoling(db, team_user, payload)

    assert db.query(AgentTeam).count() == 0
    assert db.query(AgentMeshConversation).count() == 0


def test_create_team_rejects_missing_task_member_before_worker_index(db, team_user):
    payload = _payload(tasks=[
        {"task_key": "read", "member_key": "reader", "title": "读取源码", "instructions": "静态分析源码"},
        {"task_key": "summary", "member_key": "missing_summarizer", "title": "汇总", "instructions": "汇总分析"},
    ])

    with pytest.raises(agent_team_service.AgentTeamValidationError,
                       match="任务 summary 引用不存在成员 missing_summarizer"):
        agent_team_service._create_team(db, team_user, payload)

    assert db.query(AgentTeam).count() == 0


@pytest.mark.parametrize(
    ("requested_limit", "configured_limit"),
    [(3, 1), (1, 3)],
    ids=["server-config-clamps-to-one", "request-limit-is-one"],
)
def test_parallel_ready_workers_reject_effective_single_worker_limit(
    db, team_user, monkeypatch, requested_limit, configured_limit
):
    monkeypatch.setattr(
        agent_team_service.settings, "agent_team_max_active_children", configured_limit
    )
    payload = _branching_payload()
    payload.max_active_children = requested_limit

    with pytest.raises(agent_team_service.AgentTeamValidationError, match="并行.*2"):
        agent_team_service.create_team_from_xiaoling(db, team_user, payload)

    assert db.query(AgentTeam).count() == 0
    assert db.query(AgentMeshConversation).count() == 0


def test_parallel_ready_workers_keep_default_concurrency(db, team_user, monkeypatch):
    monkeypatch.setattr(agent_team_service.settings, "agent_team_max_active_children", 3)
    payload = _branching_payload()

    created = agent_team_service.create_team_from_xiaoling(db, team_user, payload)

    assert created["max_active_children"] == 3
    assert sum(task["status"] == "queued" for task in created["tasks"]) >= 2


def test_later_parallel_worker_wave_rejects_single_worker_limit(db, team_user, monkeypatch):
    monkeypatch.setattr(agent_team_service.settings, "agent_team_max_active_children", 3)
    payload = _payload(
        max_active_children=1,
        tasks=[
            {"task_key": "prepare", "member_key": "reader", "title": "准备", "instructions": "准备"},
            {
                "task_key": "left",
                "member_key": "reader",
                "title": "左分支",
                "instructions": "处理左分支",
                "depends_on": ["prepare"],
            },
            {
                "task_key": "right",
                "member_key": "reader",
                "title": "右分支",
                "instructions": "处理右分支",
                "depends_on": ["prepare"],
            },
            {
                "task_key": "verify",
                "member_key": "reviewer",
                "title": "验证",
                "instructions": "验证两个分支",
                "depends_on": ["left", "right"],
            },
        ],
    )

    with pytest.raises(agent_team_service.AgentTeamValidationError, match="并行.*2"):
        agent_team_service.create_team_from_xiaoling(db, team_user, payload)

    assert db.query(AgentTeam).count() == 0


def test_dependency_sequence_can_use_single_worker_limit(db, team_user, monkeypatch):
    monkeypatch.setattr(agent_team_service.settings, "agent_team_max_active_children", 1)
    payload = _payload(
        max_active_children=1,
        tasks=[
            {"task_key": "read", "member_key": "reader", "title": "读取", "instructions": "读取"},
            {
                "task_key": "analyze",
                "member_key": "reader",
                "title": "分析",
                "instructions": "分析读取结果",
                "depends_on": ["read"],
            },
            {
                "task_key": "verify",
                "member_key": "reviewer",
                "title": "验证",
                "instructions": "验证分析结果",
                "depends_on": ["analyze"],
            },
        ],
    )

    created = agent_team_service.create_team_from_xiaoling(db, team_user, payload)

    assert created["max_active_children"] == 1
    assert created["status"] == "queued"


def test_claim_and_complete_events_carry_task_key(db, team_user):
    """事件 detail 统一带 task_key:前端子Agent工作卡片日志「开始工作 <task_key>」依赖它。"""
    created = agent_team_service.create_team_from_xiaoling(db, team_user, _payload())
    claim = agent_team_service.claim_next_task(db, created["team_id"], lease_seconds=60)
    assert claim["task_key"]
    agent_team_service.complete_task(
        db,
        created["team_id"],
        claim["task_id"],
        lease_token=claim["lease_token"],
        result={"status": "completed", "summary": "ok"},
    )
    detail = agent_team_service.get_team(db, team_user, created["team_id"])
    claimed_events = [item for item in detail["events"] if item["event_type"] == "task.claimed"]
    completed_events = [item for item in detail["events"] if item["event_type"] == "task.completed"]
    assert claimed_events[0]["team_id"] == created["team_id"]
    assert claimed_events and claimed_events[0]["detail"]["task_key"] == claim["task_key"]
    assert claimed_events[0]["detail"]["member_key"] == "reader"
    assert completed_events and completed_events[0]["detail"]["task_key"] == claim["task_key"]
    assert db.query(AgentTeam).count() == 1
    assert db.query(AgentTeamTask).count() == 2
    assert (
        db.query(AgentMeshConversation)
        .filter_by(user_id=team_user.id, surface="user", session_key="session-a1")
        .count()
        == 1
    )
    assert created["counts"] == {
        "total": 2,
        "completed": 0,
        "running": 0,
        "queued": 2,
        "failed": 0,
        "blocked": 0,
    }


def test_team_retry_budget_caps_each_task(db, team_user):
    created = agent_team_service.create_team_from_xiaoling(
        db,
        team_user,
        _payload(
            max_attempts=2,
            tasks=[
                {
                    "task_key": "read",
                    "member_key": "reader",
                    "title": "读取项目",
                    "instructions": "读取项目",
                    "depends_on": [],
                    "max_attempts": 9,
                },
                {
                    "task_key": "verify",
                    "member_key": "reviewer",
                    "title": "验证项目",
                    "instructions": "复核读取结果",
                    "depends_on": ["read"],
                },
            ],
            members=[
                {
                    "member_key": "reader",
                    "display_name": "读取 Agent",
                    "address": "agent:project_analyzer",
                    "role": "worker",
                },
                {
                    "member_key": "reviewer",
                    "display_name": "验证 Agent",
                    "address": "agent:code_reviewer",
                    "role": "verifier",
                },
            ],
        ),
    )
    assert created["max_attempts"] == 2
    assert created["tasks"][0]["max_attempts"] == 2


def test_create_team_auto_adds_verifier_task_when_member_exists(db, team_user):
    payload = _payload(
        members=[
            {
                "member_key": "reader",
                "display_name": "读取 Agent",
                "address": "agent:project_analyzer",
                "role": "worker",
            },
            {
                "member_key": "reviewer",
                "display_name": "验证 Agent",
                "address": "agent:code_reviewer",
                "role": "verifier",
            },
        ],
        tasks=[
            {
                "task_key": "read",
                "member_key": "reader",
                "title": "读取项目",
                "instructions": "读取项目",
                "depends_on": [],
            }
        ],
    )
    created = agent_team_service.create_team_from_xiaoling(db, team_user, payload)
    assert any(item["task_key"] == "auto_summary" for item in created["tasks"])


def test_published_custom_member_uses_server_release_snapshot(db):
    from app.services import agent_studio_service

    admin = SimpleNamespace(id=7, role="admin", username="manager")
    custom = CustomAgent(
        code="published_reviewer",
        name="发布验证 Agent",
        description="",
        owner_id=admin.id,
        status="published",
        is_enabled=1,
    )
    db.add(custom)
    db.flush()
    version = CustomAgentVersion(
        agent_id=custom.id,
        version_number=1,
        prompt="复核前置任务证据",
        review_focus="可靠性",
        model_config_json="{}",
        input_schema_json="{}",
        output_schema_json="{}",
        checksum=agent_studio_service._checksum(agent_studio_service._agent_payload(
            "复核前置任务证据", "可靠性", {},
        )),
        status="published",
        original_author_id=admin.id,
    )
    db.add(version)
    db.flush()
    custom.current_published_version_id = version.id
    manifest = {"agent_checksum": version.checksum, "skills": [], "dependency_snapshots": {}}
    release = CustomAgentRelease(
        agent_id=custom.id,
        agent_version_id=version.id,
        package_manifest_json=json.dumps(manifest),
        package_checksum=agent_studio_service._checksum(manifest),
        status="published",
        published_by=admin.id,
        published_at=datetime.now(timezone.utc),
    )
    db.add(release)
    db.commit()

    created = agent_team_service.create_team_from_xiaoling(
        db,
        admin,
        _payload(
            members=[
                {
                    "member_key": "reader",
                    "display_name": "读取 Agent",
                    "address": "agent:project_analyzer",
                    "role": "worker",
                },
                {
                    "member_key": "reviewer",
                    "display_name": "发布验证 Agent",
                    "address": "custom:published_reviewer",
                    "role": "verifier",
                    "capabilities": {
                        "release_id": 999,
                        "code": "spoofed",
                        "api_key": "must-not-persist",
                    },
                },
            ],
            tasks=[
                {"task_key": "read", "member_key": "reader", "title": "读取项目", "instructions": "读取项目"},
                {"task_key": "verify", "member_key": "reviewer", "title": "验证结果",
                 "instructions": "验证读取结果", "depends_on": ["read"],
                 "input": {"code": "print('v1')", "language": "python"}},
            ],
        ),
    )
    member = next(item for item in created["members"] if item["member_key"] == "reviewer")
    assert member["template_id"] == custom.id
    assert member["template_version_id"] == version.id
    assert member["capabilities"]["release_id"] == release.id
    assert member["capabilities"]["code"] == custom.code
    assert member["capabilities"]["requested_capabilities"]["release_id"] == 999
    assert member["capabilities"]["requested_capabilities"]["api_key"] == "[REDACTED]"

    version_v2 = CustomAgentVersion(
        agent_id=custom.id,
        version_number=2,
        prompt="新版本提示词",
        review_focus="新版本",
        model_config_json="{}",
        input_schema_json="{}",
        output_schema_json="{}",
        checksum=agent_studio_service._checksum(agent_studio_service._agent_payload(
            "新版本提示词", "新版本", {},
        )),
        status="published",
        original_author_id=admin.id,
    )
    db.add(version_v2)
    db.flush()
    manifest_v2 = {"agent_checksum": version_v2.checksum, "skills": [], "dependency_snapshots": {}}
    db.add(
        CustomAgentRelease(
            agent_id=custom.id,
            agent_version_id=version_v2.id,
            package_manifest_json=json.dumps(manifest_v2),
            package_checksum=agent_studio_service._checksum(manifest_v2),
            status="published",
            published_by=admin.id,
            published_at=datetime.now(timezone.utc),
        )
    )
    custom.current_published_version_id = version_v2.id
    db.commit()

    current = DeclarativeReviewAgentFactory.resolve_published(db, custom.code, user=admin)
    frozen = DeclarativeReviewAgentFactory.resolve_release(
        db,
        custom.code,
        release_id=release.id,
        version_id=version.id,
        package_checksum=release.package_checksum,
        template_checksum=version.checksum,
        user=admin,
    )
    assert current is not None and current.version_id == version_v2.id
    assert frozen is not None and frozen.version_id == version.id
    assert frozen.system_prompt == "复核前置任务证据"

    first = agent_team_service.claim_next_task(db, created["team_id"], lease_seconds=60)
    assert first is not None
    agent_team_service.complete_task(
        db,
        created["team_id"],
        first["task_id"],
        lease_token=first["lease_token"],
        result={"status": "completed", "summary": "前置读取完成"},
    )
    verifier = agent_team_service.claim_next_task(db, created["team_id"], lease_seconds=60)
    assert verifier is not None
    assert verifier["member_snapshot"] == {
        "template_id": custom.id,
        "version_id": version.id,
        "release_id": release.id,
        "package_checksum": release.package_checksum,
        "template_checksum": version.checksum,
    }


def test_custom_team_file_input_is_validated_before_queueing(db, super_admin_user):
    project = Project(user_id=super_admin_user.id, project_name="文件输入项目", language="python", status="active")
    db.add(project)
    db.flush()
    source = CodeFile(
        project_id=project.id, file_name="auth.py", language="python", content="def authorize():\n    return True\n",
        size_bytes=33, raw_size=33, line_count=2, version_no=1, is_binary=0, status="active",
    )
    db.add(source)
    db.commit()
    def task(value):
        return SimpleNamespace(task_key="review", input=value)

    agent_team_service._validate_task_scope(
        db, super_admin_user, task({"project_id": project.id, "file_id": source.id}), "custom:reviewer",
    )
    for invalid in ({}, {"project_id": project.id}, {"code": " ", "file_id": source.id},
                    {"project_id": project.id, "file_id": True}, {"project_id": project.id, "file_id": source.id,
                     "code": "print('duplicate')"}):
        with pytest.raises(agent_team_service.AgentTeamValidationError):
            agent_team_service._validate_task_scope(db, super_admin_user, task(invalid), "custom:reviewer")

    source.is_binary = 1
    db.commit()
    with pytest.raises(agent_team_service.AgentTeamValidationError, match="文本文件"):
        agent_team_service._validate_task_scope(
            db, super_admin_user, task({"project_id": project.id, "file_id": source.id}), "custom:reviewer",
        )


def test_public_redaction_fallback_is_fail_closed(monkeypatch):
    def broken_redactor(_value):
        raise RuntimeError("redactor unavailable")

    monkeypatch.setattr(agent_responses_service, "redact_agent_event_value", broken_redactor)
    public = agent_team_service._public(
        {
            "api_key": "secret-value",
            "nested": {"authorization": "Bearer top-secret"},
            "message": "token=top-secret",
        }
    )
    assert public["api_key"] == "[REDACTED]"
    assert public["nested"]["authorization"] == "[REDACTED]"
    assert "top-secret" not in public["message"]


def test_create_team_rejects_dependency_cycle(db, team_user):
    payload = _payload(
        tasks=[
            {
                "task_key": "read",
                "member_key": "reader",
                "title": "读取项目",
                "instructions": "读取项目",
                "depends_on": ["verify"],
            },
            {
                "task_key": "verify",
                "member_key": "reviewer",
                "title": "验证结果",
                "instructions": "验证读取结果",
                "depends_on": ["read"],
            },
        ]
    )
    with pytest.raises(agent_team_service.AgentTeamValidationError, match="环"):
        agent_team_service.create_team_from_xiaoling(db, team_user, payload)


def test_create_team_rejects_verifier_only_team_without_real_worker(db, team_user):
    payload = _payload(
        members=[
            {
                "member_key": "reviewer",
                "display_name": "仅核验成员",
                "address": "agent:code_reviewer",
                "role": "verifier",
            },
        ],
        tasks=[
            {
                "task_key": "verify",
                "member_key": "reviewer",
                "title": "核验",
                "instructions": "核验已提供的证据",
            },
        ],
    )

    with pytest.raises(agent_team_service.AgentTeamValidationError, match="实际执行工作的 worker"):
        agent_team_service.create_team_from_xiaoling(db, team_user, payload)

    assert db.query(AgentTeam).count() == 0


def test_team_isolation_and_cancel_are_idempotent(db, team_user):
    created = agent_team_service.create_team_from_xiaoling(db, team_user, _payload())
    other = SimpleNamespace(id=8, role="user", username="other")
    with pytest.raises(agent_team_service.AgentTeamNotFoundError):
        agent_team_service.get_team(db, other, created["team_id"])
    cancelled = agent_team_service.cancel_team(db, team_user, created["team_id"], reason="用户取消")
    assert cancelled["status"] == "cancelled"
    assert agent_team_service.cancel_team(db, team_user, created["team_id"], reason="重复取消")["status"] == "cancelled"


def test_monitor_team_is_hidden_on_user_surface_and_rejects_server_fact_objects(db, team_user):
    payload = _payload(
        members=[
            {
                "member_key": "monitor",
                "display_name": "监控 Agent",
                "address": "agent:monitor",
                "role": "worker",
            },
            {
                "member_key": "summary",
                "display_name": "汇总 Agent",
                "address": "agent:reporter",
                "role": "summarizer",
            },
        ],
        tasks=[
            {
                "task_key": "monitor",
                "member_key": "monitor",
                "title": "指标巡检",
                "instructions": "读取指标",
                "input": {"window_minutes": 60, "metrics": {"server_status": {"overall": "error"}}},
            },
            {
                "task_key": "summary",
                "member_key": "summary",
                "title": "汇总",
                "instructions": "汇总结果",
                "depends_on": ["monitor"],
            },
        ],
    )

    with pytest.raises(agent_team_service.AgentTeamAccessError, match="不属于当前用户会话"):
        agent_team_service.create_team_from_xiaoling(db, team_user, payload)
    with pytest.raises(agent_team_service.AgentTeamValidationError, match="metrics 必须是非空指标名字符串列表"):
        agent_team_service._validate_task_scope(db, team_user, payload.tasks[0], "agent:monitor")


def test_operations_team_requires_unique_super_admin_and_readonly_action(db, monkeypatch):
    payload = _payload(
        surface="admin",
        members=[
            {
                "member_key": "ops",
                "display_name": "运维 Agent",
                "address": "agent:operations",
                "role": "worker",
            },
            {
                "member_key": "summary",
                "display_name": "汇总 Agent",
                "address": "agent:reporter",
                "role": "summarizer",
            },
        ],
        tasks=[
            {
                "task_key": "ops",
                "member_key": "ops",
                "title": "服务器状态",
                "instructions": "执行只读运维状态查询",
                "input": {"action": "status", "params": {}},
            },
            {
                "task_key": "summary",
                "member_key": "summary",
                "title": "汇总",
                "instructions": "汇总运维结果",
                "depends_on": ["ops"],
            },
        ],
    )
    admin = SimpleNamespace(id=1, role="super_admin", username="admin")
    monkeypatch.setattr("app.services.rbac_service.is_super_admin_user", lambda *_args: True)
    from app.services import agent_supervisor_service

    review = agent_supervisor_service.review_agent_team_plan(payload.model_dump(mode="json"))
    created = agent_team_service.create_team_from_xiaoling(
        db,
        admin,
        payload,
        supervisor_plan_sha256=review["plan_sha256"],
        supervisor_confirmed_by=admin.id,
    )
    assert created["members"][0]["capabilities"]["dispatch_state"] == "team_governed"

    payload.tasks[0].input = {"action": "restart_service", "params": {"service": "backend"}}
    with pytest.raises(agent_team_service.AgentTeamValidationError, match="只能执行运维只读动作"):
        review = agent_supervisor_service.review_agent_team_plan(payload.model_dump(mode="json"))
        agent_team_service.create_team_from_xiaoling(
            db,
            admin,
            payload,
            supervisor_plan_sha256=review["plan_sha256"],
            supervisor_confirmed_by=admin.id,
        )


def test_dependency_failure_recursively_blocks_all_descendants(db, team_user):
    created = agent_team_service.create_team_from_xiaoling(
        db,
        team_user,
        _payload(
            tasks=[
                {
                    "task_key": "read",
                    "member_key": "reader",
                    "title": "读取",
                    "instructions": "读取",
                    "max_attempts": 1,
                },
                {
                    "task_key": "verify",
                    "member_key": "reviewer",
                    "title": "复核",
                    "instructions": "复核",
                    "depends_on": ["read"],
                },
                {
                    "task_key": "summary",
                    "member_key": "reviewer",
                    "title": "汇总",
                    "instructions": "汇总",
                    "depends_on": ["verify"],
                },
            ]
        ),
    )
    claimed = agent_team_service.claim_next_task(db, created["team_id"], lease_seconds=60)
    result = agent_team_service.complete_task(
        db,
        created["team_id"],
        claimed["task_id"],
        lease_token=claimed["lease_token"],
        result={"status": "failed", "summary": "契约错误", "retryable": False},
        success=False,
        error="契约错误",
    )

    assert {item["task_key"]: item["status"] for item in result["tasks"]} == {
        "read": "failed",
        "verify": "blocked",
        "summary": "blocked",
    }
    assert all(item["completed_at"] for item in result["tasks"])


@pytest.mark.parametrize(("retryable", "root_status"), [(False, "failed"), (True, "failed")])
def test_terminal_failure_closes_independent_queued_and_waiting_tasks(db, team_user, retryable, root_status):
    """失败根节点、独立排队分支及其等待后继必须在同一提交中闭合。"""
    created = agent_team_service.create_team_from_xiaoling(db, team_user, _branching_payload())
    claim = agent_team_service.claim_next_task(db, created["team_id"])
    result = _fail_claim(db, created["team_id"], claim, retryable=retryable)
    tasks = {item["task_key"]: item for item in result["tasks"]}
    assert result["status"] == "failed"
    assert tasks["read"]["status"] == root_status
    assert {tasks[key]["status"] for key in ("sibling", "spare", "followup", "verify")} == {"blocked"}
    assert result["counts"]["queued"] == result["counts"]["running"] == 0
    assert all(task["completed_at"] and task["next_attempt_at"] is None for task in tasks.values())
    for key in ("sibling", "spare", "followup"):
        assert any(error["code"] == "team_failed" and "read" in error["failed_tasks"] for error in tasks[key]["errors"])
    assert tasks["verify"]["errors"][0]["code"] == "dependency_failed"
    assert all(member["status"] == "failed" for member in result["members"])
    detail = agent_team_service.get_team(db, team_user, created["team_id"])
    blocked = [event for event in detail["events"] if event["event_type"] == "task.blocked"]
    assert {event["detail"]["task_key"] for event in blocked} == {"sibling", "spare", "followup", "verify"}
    terminal_event = [event for event in detail["events"] if event["to_status"] == "failed"][-1]
    assert terminal_event["detail"]["counts"]["queued"] == 0
    assert all(row.lease_token is None and row.lease_expires_at is None for row in db.query(AgentTeamTask).all())
    assert agent_team_service.claim_next_task(db, created["team_id"]) is None


def test_terminal_failure_and_block_events_are_atomic(db, team_user, monkeypatch):
    """阻断事件写入失败时，失败父、失败子和兄弟阻断必须一起回滚。"""
    created = agent_team_service.create_team_from_xiaoling(db, team_user, _branching_payload())
    claim = agent_team_service.claim_next_task(db, created["team_id"])
    before = {task.task_key: task.status for task in db.query(AgentTeamTask).all()}
    event_count = db.query(AgentTeamEvent).count()
    original_event = agent_team_service._event

    def fail_block_event(*args, **kwargs):
        if args[2] == "task.blocked" and kwargs["task"].task_key == "spare":
            raise RuntimeError("blocked event write failed")
        return original_event(*args, **kwargs)

    monkeypatch.setattr(agent_team_service, "_event", fail_block_event)
    with pytest.raises(RuntimeError, match="blocked event write failed"):
        _fail_claim(db, created["team_id"], claim)
    db.rollback()
    assert {task.task_key: task.status for task in db.query(AgentTeamTask).all()} == before
    assert db.get(AgentTeam, created["team_id"]).status == "running"
    assert db.get(AgentTeamTask, claim["task_id"]).lease_token == claim["lease_token"]
    assert db.query(AgentTeamEvent).count() == event_count


def test_retryable_failure_keeps_independent_branches_schedulable(db, team_user):
    """尚有自动重试预算不构成团队终态失败，也不阻断其他分支。"""
    created = agent_team_service.create_team_from_xiaoling(db, team_user, _branching_payload(root_attempts=2))
    claim = agent_team_service.claim_next_task(db, created["team_id"])
    result = _fail_claim(db, created["team_id"], claim, retryable=True)
    assert result["status"] == "queued"
    assert result["completed_at"] is None
    assert {item["task_key"]: item["status"] for item in result["tasks"]} == {
        "read": "queued", "sibling": "queued", "spare": "queued",
        "followup": "waiting_dependency", "verify": "waiting_dependency",
    }
    assert db.query(AgentTeamEvent).filter_by(event_type="task.blocked").count() == 0
    retry = agent_team_service.claim_next_task(db, created["team_id"])
    assert retry["task_id"] == claim["task_id"] and retry["attempt_count"] == 2
    assert agent_team_service.claim_next_task(db, created["team_id"])["task_key"] == "sibling"


@pytest.mark.parametrize("sibling_success", [True, False])
def test_fail_fast_drains_running_sibling_without_starting_more_work(db, team_user, sibling_success):
    """在途兄弟保留租约；禁止新领取，真实返回后才归约失败父。"""
    created = agent_team_service.create_team_from_xiaoling(db, team_user, _branching_payload())
    root = agent_team_service.claim_next_task(db, created["team_id"])
    sibling = agent_team_service.claim_next_task(db, created["team_id"])
    running = _fail_claim(db, created["team_id"], root)
    by_key = {item["task_key"]: item for item in running["tasks"]}
    assert running["status"] == "running" and running["completed_at"] is None
    assert by_key["sibling"]["status"] == "running" and by_key["sibling"]["completed_at"] is None
    assert by_key["spare"]["status"] == by_key["followup"]["status"] == "blocked"
    assert db.get(AgentTeamTask, sibling["task_id"]).lease_token == sibling["lease_token"]
    assert agent_team_service.claim_next_task(db, created["team_id"]) is None
    final = agent_team_service.complete_task(
        db, created["team_id"], sibling["task_id"], lease_token=sibling["lease_token"],
        result={"status": "completed" if sibling_success else "failed", "retryable": True},
        success=sibling_success, error="" if sibling_success else "兄弟暂时失败",
    )
    assert final["status"] == "failed"
    assert final["counts"]["queued"] == final["counts"]["running"] == 0
    sibling_task = db.get(AgentTeamTask, sibling["task_id"])
    assert sibling_task.status == ("completed" if sibling_success else "blocked")
    assert agent_team_service.claim_next_task(db, created["team_id"]) is None


@pytest.mark.parametrize(("retryable", "failure_status"), [(False, "failed"), (True, "failed")])
def test_failed_worker_preserves_running_sibling_and_runs_partial_summarizer(db, team_user, retryable, failure_status):
    """一个并行工作节点失败时停止新工作，等在途节点结束后仍汇总可用结果。"""
    created = agent_team_service.create_team_from_xiaoling(
        db,
        team_user,
        _payload(
            max_active_children=2,
            members=[
                {
                    "member_key": "quality",
                    "display_name": "代码质量",
                    "address": "agent:project_analyzer",
                    "role": "worker",
                },
                {
                    "member_key": "security",
                    "display_name": "安全审查",
                    "address": "agent:project_analyzer",
                    "role": "worker",
                },
                {
                    "member_key": "summary",
                    "display_name": "部分结果汇总",
                    "address": "agent:reporter",
                    "role": "summarizer",
                },
            ],
            tasks=[
                {
                    "task_key": "quality",
                    "member_key": "quality",
                    "title": "代码质量检查",
                    "instructions": "检查代码质量",
                    "priority": 100,
                    "max_attempts": 1,
                },
                {
                    "task_key": "security",
                    "member_key": "security",
                    "title": "安全检查",
                    "instructions": "检查安全问题",
                    "priority": 90,
                },
                {
                    "task_key": "summary",
                    "member_key": "summary",
                    "title": "汇总已完成结果",
                    "instructions": "汇总成功节点并注明失败节点",
                    "depends_on": ["quality", "security"],
                },
            ],
        ),
    )

    quality = agent_team_service.claim_next_task(db, created["team_id"])
    security = agent_team_service.claim_next_task(db, created["team_id"])
    assert quality["task_key"] == "quality"
    assert security["task_key"] == "security"

    after_quality_failure = agent_team_service.complete_task(
        db,
        created["team_id"],
        quality["task_id"],
        lease_token=quality["lease_token"],
        result={"status": "failed", "summary": "代码质量节点输出被截断", "retryable": retryable},
        success=False,
        error="finish_reason=length",
    )
    after_failure = {item["task_key"]: item for item in after_quality_failure["tasks"]}
    assert after_quality_failure["status"] == "running"
    assert after_failure["quality"]["status"] == failure_status
    assert after_failure["security"]["status"] == "running"
    assert after_failure["summary"]["status"] == "waiting_dependency"
    assert agent_team_service.claim_next_task(db, created["team_id"]) is None

    after_security_success = agent_team_service.complete_task(
        db,
        created["team_id"],
        security["task_id"],
        lease_token=security["lease_token"],
        result={
            "status": "completed",
            "findings": [{"id": "SEC-1", "severity": "high"}],
            "summary": "发现一项高危风险",
        },
        success=True,
    )
    after_sibling = {item["task_key"]: item for item in after_security_success["tasks"]}
    assert after_security_success["status"] == "verifying"
    assert after_sibling["summary"]["status"] == "queued"

    summary = agent_team_service.claim_next_task(db, created["team_id"])
    assert summary["task_key"] == "summary"
    assert summary["dependency_context"]["quality"]["status"] == failure_status
    assert summary["dependency_context"]["quality"]["errors"]
    assert summary["dependency_context"]["security"]["status"] == "completed"
    assert summary["dependency_context"]["security"]["result"]["findings"][0]["id"] == "SEC-1"

    final = agent_team_service.complete_task(
        db,
        created["team_id"],
        summary["task_id"],
        lease_token=summary["lease_token"],
        result={"status": "partial", "summary": "安全审查发现 SEC-1；代码质量检查因输出截断未完成"},
        success=True,
    )
    # 部分完成算成功：团队收口为 completed，同时保留 partial 标记和失败节点清单。
    assert final["status"] == "completed"
    assert final["summary"]["partial"] is True
    assert final["summary"]["failed_tasks"] == ["quality"]
    assert final["summary"]["final_result"]["summary"].startswith("安全审查发现 SEC-1")
    assert {item["task_key"] for item in final["tasks"] if item["status"] == "completed"} == {"security", "summary"}


def test_retrying_partial_summary_dependency_invalidates_stale_summary(db, team_user):
    """重试部分结果的失败上游时，旧汇总必须失效并在新上游结果后重跑。"""
    created = agent_team_service.create_team_from_xiaoling(
        db,
        team_user,
        _payload(
            max_active_children=2,
            members=[
                {
                    "member_key": "quality",
                    "display_name": "代码质量",
                    "address": "agent:project_analyzer",
                    "role": "worker",
                },
                {
                    "member_key": "security",
                    "display_name": "安全审查",
                    "address": "agent:project_analyzer",
                    "role": "worker",
                },
                {
                    "member_key": "segment",
                    "display_name": "依赖后继",
                    "address": "agent:project_analyzer",
                    "role": "worker",
                },
                {
                    "member_key": "summary",
                    "display_name": "汇总",
                    "address": "agent:reporter",
                    "role": "summarizer",
                },
            ],
            tasks=[
                {
                    "task_key": "quality",
                    "member_key": "quality",
                    "title": "代码质量",
                    "instructions": "检查质量",
                    "priority": 100,
                },
                {
                    "task_key": "security",
                    "member_key": "security",
                    "title": "安全审查",
                    "instructions": "检查安全",
                    "priority": 90,
                },
                {
                    "task_key": "segment",
                    "member_key": "segment",
                    "title": "处理中间结果",
                    "instructions": "基于质量检查结果处理",
                    "depends_on": ["quality"],
                },
                {
                    "task_key": "summary",
                    "member_key": "summary",
                    "title": "汇总",
                    "instructions": "汇总结果",
                    "depends_on": ["segment", "security"],
                },
            ],
        ),
    )
    quality = agent_team_service.claim_next_task(db, created["team_id"])
    security = agent_team_service.claim_next_task(db, created["team_id"])
    agent_team_service.complete_task(
        db, created["team_id"], quality["task_id"], lease_token=quality["lease_token"],
        result={"status": "failed", "summary": "首轮截断", "retryable": False}, success=False, error="length",
    )
    agent_team_service.complete_task(
        db, created["team_id"], security["task_id"], lease_token=security["lease_token"],
        result={"status": "completed", "summary": "首轮安全结果"}, success=True,
    )
    summary = agent_team_service.claim_next_task(db, created["team_id"])
    agent_team_service.complete_task(
        db, created["team_id"], summary["task_id"], lease_token=summary["lease_token"],
        result={"status": "partial", "summary": "旧的部分汇总"}, success=True,
    )

    retried = agent_team_service.retry_team(
        db,
        team_user,
        created["team_id"],
        task_keys=["quality"],
        strategy_changes={"quality": "按函数和调用链分片后重新审查"},
    )
    retried_tasks = {item["task_key"]: item for item in retried["tasks"]}
    assert retried_tasks["quality"]["status"] == "queued"
    assert retried_tasks["security"]["status"] == "completed"
    assert retried_tasks["segment"]["status"] == "waiting_dependency"
    assert retried_tasks["summary"]["status"] == "waiting_dependency"
    assert retried_tasks["segment"]["result"] == {}
    assert retried_tasks["summary"]["result"] == {}
    assert retried["summary"] == {}

    new_quality = agent_team_service.claim_next_task(db, created["team_id"])
    assert new_quality["task_key"] == "quality"
    agent_team_service.complete_task(
        db, created["team_id"], new_quality["task_id"], lease_token=new_quality["lease_token"],
        result={"status": "completed", "summary": "重试后的质量结果"}, success=True,
    )
    refreshed_team = agent_team_service.get_team(db, team_user, created["team_id"])
    refreshed = {item["task_key"]: item for item in refreshed_team["tasks"]}
    assert refreshed["segment"]["status"] == "queued"
    assert refreshed["summary"]["status"] == "waiting_dependency"
    new_segment = agent_team_service.claim_next_task(db, created["team_id"])
    assert new_segment["task_key"] == "segment"
    assert new_segment["dependency_context"]["quality"]["result"]["summary"] == "重试后的质量结果"
    agent_team_service.complete_task(
        db, created["team_id"], new_segment["task_id"], lease_token=new_segment["lease_token"],
        result={"status": "completed", "summary": "重试后的中间结果"}, success=True,
    )
    refreshed = {item["task_key"]: item for item in agent_team_service.get_team(
        db, team_user, created["team_id"]
    )["tasks"]}
    assert refreshed["summary"]["status"] == "queued"
    current_summary = agent_team_service.claim_next_task(db, created["team_id"])
    assert current_summary["task_key"] == "summary"
    assert current_summary["dependency_context"]["segment"]["result"]["summary"] == "重试后的中间结果"
    agent_team_service.complete_task(
        db, created["team_id"], current_summary["task_id"], lease_token=current_summary["lease_token"],
        result={"status": "completed", "summary": "重新汇总后的完整结果"}, success=True,
    )
    final = agent_team_service.get_team(db, team_user, created["team_id"])
    assert final["status"] == "completed"
    assert final["summary"]["final_result"]["summary"] == "重新汇总后的完整结果"


@pytest.mark.parametrize("terminal", ["failed", "completed", "cancelled", "expired"])
def test_terminal_parent_rejects_late_complete_without_claiming_resource_stopped(db, team_user, terminal):
    """防御已有异常组合：拒绝晚到结果，不改写运行任务或假称资源已停止。"""
    created = agent_team_service.create_team_from_xiaoling(db, team_user, _payload())
    claim = agent_team_service.claim_next_task(db, created["team_id"])
    team = db.get(AgentTeam, created["team_id"])
    team.status = terminal
    team.completed_at = datetime.now(timezone.utc)
    db.commit()
    before = db.query(AgentTeamEvent).count()
    for _attempt in range(2):
        with pytest.raises(agent_team_service.AgentTeamLeaseError):
            agent_team_service.complete_task(
                db, team.id, claim["task_id"], lease_token=claim["lease_token"], result={"summary": "晚到成功"},
            )
    db.expire_all()
    assert db.get(AgentTeam, team.id).status == terminal
    task = db.get(AgentTeamTask, claim["task_id"])
    assert task.status == "running" and task.lease_token == claim["lease_token"]
    assert task.result_json == "{}" and task.completed_at is None
    assert db.query(AgentTeamEvent).count() == before


def test_stale_session_cannot_claim_after_another_session_fails_team(db, team_user):
    """两个会话交错：旧 identity map 不得领取或复活另一个会话已失败的团队。"""
    created = agent_team_service.create_team_from_xiaoling(db, team_user, _branching_payload())
    claim = agent_team_service.claim_next_task(db, created["team_id"])
    with Session(bind=db.get_bind(), autoflush=False, expire_on_commit=False) as stale_db:
        stale_team = stale_db.get(AgentTeam, created["team_id"])
        stale_db.commit()
        _fail_claim(db, created["team_id"], claim)
        assert stale_team.status == "running"
        event_count = db.query(AgentTeamEvent).count()
        assert agent_team_service.claim_next_task(stale_db, created["team_id"]) is None
        stale_db.rollback()
        db.expire_all()
        assert db.get(AgentTeam, created["team_id"]).status == "failed"
        assert db.query(AgentTeamEvent).count() == event_count


def test_stale_session_cannot_complete_an_old_attempt_after_retry_claim(db, team_user):
    """两个会话交错：旧缓存中的 token 不能覆盖新的领取与尝试。"""
    created = agent_team_service.create_team_from_xiaoling(db, team_user, _branching_payload(root_attempts=2))
    old_claim = agent_team_service.claim_next_task(db, created["team_id"])
    with Session(bind=db.get_bind(), autoflush=False, expire_on_commit=False) as stale_db:
        stale_team = stale_db.get(AgentTeam, created["team_id"])
        stale_task = stale_db.get(AgentTeamTask, old_claim["task_id"])
        stale_db.commit()
        _fail_claim(db, created["team_id"], old_claim, retryable=True)
        current_claim = agent_team_service.claim_next_task(db, created["team_id"])
        assert stale_team.status == "running" and stale_task.lease_token == old_claim["lease_token"]
        with pytest.raises(agent_team_service.AgentTeamLeaseError):
            agent_team_service.complete_task(
                stale_db, created["team_id"], old_claim["task_id"],
                lease_token=old_claim["lease_token"], result={"summary": "旧尝试晚到"},
            )
        stale_db.rollback()
        db.expire_all()
        current = db.get(AgentTeamTask, current_claim["task_id"])
        assert current.status == "running" and current.lease_token == current_claim["lease_token"]
        assert current.attempt_count == 2


def test_claim_lost_cas_has_no_running_transition_or_event(db, team_user, monkeypatch):
    """可控模拟 CAS 竞争失败，失败领取必须回滚且不得生成执行事件。"""
    created = agent_team_service.create_team_from_xiaoling(db, team_user, _payload())
    event_count = db.query(AgentTeamEvent).count()
    original_execute = db.execute
    attempted = []

    def lose_claim(statement, *args, **kwargs):
        if isinstance(statement, Update) and statement.table.name == "agent_team_task":
            attempted.append(True)
            return SimpleNamespace(rowcount=0)
        return original_execute(statement, *args, **kwargs)

    monkeypatch.setattr(db, "execute", lose_claim)
    assert agent_team_service.claim_next_task(db, created["team_id"]) is None
    assert attempted == [True]
    assert db.query(AgentTeamTask).filter_by(status="running").count() == 0
    assert db.query(AgentTeamEvent).count() == event_count


def test_failed_team_refresh_and_repeated_completion_do_not_reopen_or_duplicate(db, team_user):
    """重复回调或状态归约不得复活终态，也不重复写失败/阻断事件。"""
    created = agent_team_service.create_team_from_xiaoling(db, team_user, _branching_payload())
    claim = agent_team_service.claim_next_task(db, created["team_id"])
    _fail_claim(db, created["team_id"], claim)
    team = db.get(AgentTeam, created["team_id"])
    original_error = team.error_json
    event_count = db.query(AgentTeamEvent).count()
    for _attempt in range(2):
        agent_team_service._refresh_team_status(db, team)
        assert agent_team_service.claim_next_task(db, created["team_id"]) is None
        with pytest.raises(agent_team_service.AgentTeamLeaseError):
            _fail_claim(db, created["team_id"], claim)
    assert team.status == "failed" and team.error_json == original_error
    assert db.query(AgentTeamEvent).count() == event_count
    for task in db.query(AgentTeamTask).all():
        task.status = "completed"
    db.flush()
    agent_team_service._refresh_team_status(db, team)
    assert team.status == "failed" and team.error_json == original_error
    assert db.query(AgentTeamEvent).count() == event_count


def test_expired_last_attempt_closes_independent_pending_tasks(db, team_user):
    """租约恢复耗尽预算时也必须闭合独立分支，而非只闭合依赖后继。"""
    created = agent_team_service.create_team_from_xiaoling(db, team_user, _branching_payload())
    claim = agent_team_service.claim_next_task(db, created["team_id"])
    db.get(AgentTeamTask, claim["task_id"]).lease_expires_at = datetime.now(timezone.utc) - timedelta(seconds=1)
    db.commit()
    assert agent_team_service.recover_expired_leases(db) == 1
    detail = agent_team_service.get_team(db, team_user, created["team_id"])
    assert detail["status"] == "failed"
    assert detail["counts"]["queued"] == detail["counts"]["running"] == 0
    assert db.get(AgentTeamTask, claim["task_id"]).status == "failed"


def test_failed_branch_waits_for_sibling_cleanup_before_terminal_reduction(db, team_user, monkeypatch):
    """清理未确认时兄弟仍运行；确认后停止调度重试并归约失败父。"""
    created = agent_team_service.create_team_from_xiaoling(db, team_user, _branching_payload())
    root = agent_team_service.claim_next_task(db, created["team_id"])
    sibling = agent_team_service.claim_next_task(db, created["team_id"])
    _fail_claim(db, created["team_id"], root)
    outcomes = iter([False, True])
    monkeypatch.setattr(agent_team_service, "_cleanup_task_runtime_resources", lambda *args, **kwargs: next(outcomes))
    for expected in (0, 1):
        task = db.get(AgentTeamTask, sibling["task_id"])
        task.lease_expires_at = datetime.now(timezone.utc) - timedelta(seconds=1)
        db.commit()
        assert agent_team_service.recover_expired_leases(db) == expected
        if expected == 0:
            assert db.get(AgentTeamTask, sibling["task_id"]).status == "running"
            assert db.get(AgentTeam, created["team_id"]).status == "running"
            assert agent_team_service.claim_next_task(db, created["team_id"]) is None
    detail = agent_team_service.get_team(db, team_user, created["team_id"])
    assert detail["status"] == "failed" and detail["counts"]["queued"] == detail["counts"]["running"] == 0
    assert db.get(AgentTeamTask, sibling["task_id"]).status == "blocked"


def test_explicit_root_retry_restores_its_fail_fast_blocked_branches(db, team_user):
    """显式改变根节点方案后，可恢复由它全局阻断的节点，不改变原始 DAG。"""
    created = agent_team_service.create_team_from_xiaoling(db, team_user, _branching_payload())
    claim = agent_team_service.claim_next_task(db, created["team_id"])
    failed = _fail_claim(db, created["team_id"], claim)
    assert {item["status"] for item in failed["tasks"] if item["task_key"] != "read"} == {"blocked"}
    retried = agent_team_service.retry_team(
        db, team_user, created["team_id"], task_keys=["read"],
        strategy_changes={"read": "改用第二路径并先缩小输入范围"},
    )
    assert {item["task_key"]: item["status"] for item in retried["tasks"]} == {
        "read": "queued", "sibling": "queued", "spare": "queued",
        "followup": "waiting_dependency", "verify": "waiting_dependency",
    }
    assert [item["depends_on"] for item in retried["tasks"]] == [item["depends_on"] for item in created["tasks"]]
    next_claim = agent_team_service.claim_next_task(db, created["team_id"])
    assert next_claim["task_id"] == claim["task_id"] and next_claim["attempt_count"] == 2
    with pytest.raises(agent_team_service.AgentTeamLeaseError):
        _fail_claim(db, created["team_id"], claim)


def test_independent_branching_team_still_completes_normally(db, team_user):
    """没有不可恢复失败时，所有独立分支与验证节点保持原有正常完成语义。"""
    created = agent_team_service.create_team_from_xiaoling(db, team_user, _branching_payload())
    for _attempt in range(5):
        claim = agent_team_service.claim_next_task(db, created["team_id"])
        assert claim is not None
        result = agent_team_service.complete_task(
            db, created["team_id"], claim["task_id"], lease_token=claim["lease_token"],
            result={"status": "completed", "summary": "真实结果"},
        )
    assert result["status"] == "completed" and result["counts"]["completed"] == 5
    assert db.query(AgentTeamEvent).filter_by(event_type="task.blocked").count() == 0


@pytest.mark.parametrize("last_success", [True, False])
def test_missing_verifier_drains_running_tasks_before_failing(db, team_user, last_success):
    created = agent_team_service.create_team_from_xiaoling(db, team_user, _branching_payload())
    first = agent_team_service.claim_next_task(db, created["team_id"])
    second = agent_team_service.claim_next_task(db, created["team_id"])
    verifier = db.query(AgentTeamMember).filter_by(team_id=created["team_id"], role="verifier").one()
    verifier.role = "worker"
    db.commit()

    assert agent_team_service.claim_next_task(db, created["team_id"]) is None
    parent = db.get(AgentTeam, created["team_id"])
    assert parent.status == "running" and parent.completed_at is None
    for claim in (first, second):
        task = db.get(AgentTeamTask, claim["task_id"])
        assert task.status == "running" and task.lease_token == claim["lease_token"]
    assert db.query(AgentTeamTask).filter(AgentTeamTask.status.in_(["queued", "waiting_dependency"])).count() == 0

    partial = agent_team_service.complete_task(
        db, created["team_id"], first["task_id"], lease_token=first["lease_token"],
        result={"status": "completed", "summary": "已完成读取"},
    )
    assert partial["status"] == "running" and partial["completed_at"] is None
    final = agent_team_service.complete_task(
        db, created["team_id"], second["task_id"], lease_token=second["lease_token"],
        result={"status": "completed" if last_success else "failed", "retryable": False},
        success=last_success, error="" if last_success else "读取失败",
    )
    assert final["status"] == "failed" and final["completed_at"] is not None
    assert db.query(AgentTeamTask).filter_by(team_id=created["team_id"], status="running").count() == 0
    assert db.query(AgentTeamEvent).filter_by(
        team_id=created["team_id"], event_type="team.status_changed", to_status="failed",
    ).count() == 1


def test_missing_verifier_without_running_tasks_still_fails_immediately(db, team_user):
    created = agent_team_service.create_team_from_xiaoling(db, team_user, _branching_payload())
    verifier = db.query(AgentTeamMember).filter_by(team_id=created["team_id"], role="verifier").one()
    verifier.role = "worker"
    db.commit()
    assert agent_team_service.claim_next_task(db, created["team_id"]) is None
    parent = db.get(AgentTeam, created["team_id"])
    assert parent.status == "failed" and parent.completed_at is not None
    assert {task.status for task in db.query(AgentTeamTask).filter_by(team_id=parent.id)} == {"blocked"}


def test_claim_respects_team_concurrency_and_lease_cas(db, team_user):
    payload = _payload(
        max_active_children=3,
        tasks=[
            {
                "task_key": f"read-{index}",
                "member_key": "reader",
                "title": f"读取{index}",
                "instructions": "读取",
                "depends_on": [],
            }
            for index in range(4)
        ]
        + [
            {
                "task_key": "verify",
                "member_key": "reviewer",
                "title": "验证结果",
                "instructions": "复核读取结果",
                "depends_on": [f"read-{index}" for index in range(4)],
            }
        ],
        members=[
            {
                "member_key": "reader",
                "display_name": "读取 Agent",
                "address": "agent:project_analyzer",
                "role": "worker",
            },
            {
                "member_key": "reviewer",
                "display_name": "验证 Agent",
                "address": "agent:code_reviewer",
                "role": "verifier",
            },
        ],
    )
    created = agent_team_service.create_team_from_xiaoling(db, team_user, payload)
    claimed = [agent_team_service.claim_next_task(db, created["team_id"], lease_seconds=60) for _ in range(4)]
    assert sum(item is not None for item in claimed) == 3
    assert db.query(AgentTeamTask).filter(AgentTeamTask.status == "queued").count() == 1
    assert db.query(AgentTeamTask).filter(AgentTeamTask.status == "waiting_dependency").count() == 1
    with pytest.raises(agent_team_service.AgentTeamLeaseError):
        agent_team_service.complete_task(db, created["team_id"], claimed[0]["task_id"], lease_token="stale", result={})


def test_create_team_auto_covers_worker_leaf_with_final_verifier(db, team_user):
    payload = _payload(
        tasks=[
            {
                "task_key": "read-a",
                "member_key": "reader",
                "title": "读取 A",
                "instructions": "读取 A",
                "depends_on": [],
            },
            {
                "task_key": "read-b",
                "member_key": "reader",
                "title": "读取 B",
                "instructions": "读取 B",
                "depends_on": [],
            },
            {
                "task_key": "verify",
                "member_key": "reviewer",
                "title": "验证 A",
                "instructions": "只验证 A",
                "depends_on": ["read-a"],
            },
        ],
    )

    created = agent_team_service.create_team_from_xiaoling(db, team_user, payload)
    verify = next(item for item in created["tasks"] if item["task_key"] == "verify")
    assert "read-b" in verify["depends_on"]


def test_sandbox_team_validates_source_revision_scope_and_allows_governed_agents(db, team_user):
    project = Project(
        id=31,
        user_id=team_user.id,
        project_name="沙箱项目",
        description="",
        language="python",
        status="active",
    )
    revision = ProjectSourceRevision(
        id=41,
        project_id=project.id,
        owner_id=team_user.id,
        revision_no=1,
        source_sha256="a" * 64,
        parent_sha256="b" * 64,
        repaired_files_json="[]",
        repair_notes="",
        archive_blob=b"zip",
        create_time=datetime.now(timezone.utc),
        update_time=datetime.now(timezone.utc),
    )
    db.add_all([project, revision])
    db.commit()
    payload = _payload(
        members=[
            {
                "member_key": "deployer",
                "display_name": "沙箱部署 Agent",
                "address": "agent:sandbox_deployer",
                "role": "worker",
            },
            {
                "member_key": "verifier",
                "display_name": "测试验证 Agent",
                "address": "agent:test_verifier",
                "role": "verifier",
            },
        ],
        tasks=[
            {
                "task_key": "deploy",
                "member_key": "deployer",
                "title": "部署沙箱",
                "instructions": "在隔离沙箱部署",
                "input": {
                    "operation": "deploy",
                    "project_id": project.id,
                    "language": "python",
                    "source_revision_id": revision.id,
                },
            },
            {
                "task_key": "verify",
                "member_key": "verifier",
                "title": "全量验证",
                "instructions": "执行黑白盒组合测试",
                "depends_on": ["deploy"],
                "input": {
                    "operation": "run_full_project_validation",
                    "project_id": project.id,
                    "language": "python",
                    "source_revision_id": revision.id,
                },
            },
        ],
    )

    created = agent_team_service.create_team_from_xiaoling(db, team_user, payload)
    assert [item["address"] for item in created["members"]] == [
        "agent:sandbox_deployer",
        "agent:test_verifier",
    ]

    revision.project_id = 999
    db.commit()
    with pytest.raises(agent_team_service.AgentTeamValidationError, match="源码修订"):
        agent_team_service.create_team_from_xiaoling(db, team_user, payload)


def test_create_team_rolls_back_partial_rows_and_rejects_host_paths(db, team_user):
    from app.services import agent_supervisor_service

    def create_after_supervisor_confirmation(payload):
        review = agent_supervisor_service.review_agent_team_plan(payload.model_dump(mode="json"))
        return agent_team_service.create_team_from_xiaoling(
            db,
            team_user,
            payload,
            supervisor_plan_sha256=review["plan_sha256"],
            supervisor_confirmed_by=team_user.id,
        )

    payload = _payload(
        members=[
            {"member_key": "reader", "display_name": "读取 Agent", "address": "agent:project_analyzer"},
            {
                "member_key": "missing",
                "display_name": "不存在",
                "address": "agent:not_registered",
                "role": "verifier",
            },
        ],
        tasks=[
            {"task_key": "read", "member_key": "reader", "title": "读取", "instructions": "读取", "depends_on": []},
            {
                "task_key": "missing-check",
                "member_key": "missing",
                "title": "验证",
                "instructions": "验证",
                "depends_on": [],
            },
        ],
    )
    with pytest.raises(agent_team_service.AgentTeamValidationError, match="不存在"):
        create_after_supervisor_confirmation(payload)
    assert db.query(AgentTeam).count() == 0
    assert db.query(AgentTeamMember).count() == 0

    with pytest.raises(agent_team_service.AgentTeamValidationError, match="宿主机路径"):
        create_after_supervisor_confirmation(
            _payload(
                tasks=[
                    {
                        "task_key": "read",
                        "member_key": "reader",
                        "title": "读取",
                        "instructions": "读取",
                        "depends_on": [],
                        "input": {"source_path": "/Users/li/secret"},
                    }
                ]
            ),
        )
    assert db.query(AgentTeam).count() == 0


def test_list_teams_filters_current_surface_and_session_with_real_total(db, team_user):
    first = agent_team_service.create_team_from_xiaoling(
        db, team_user, _payload(session_id="session-a1", title="会话 A"),
    )
    agent_team_service.create_team_from_xiaoling(db, team_user, _payload(session_id="session-b1", title="会话 B"))

    listed = agent_team_service.list_teams(
        db,
        team_user,
        surface="user",
        session_id="session-a1",
        limit=1,
        offset=0,
    )
    assert listed["total"] == 1
    assert [item["team_id"] for item in listed["items"]] == [first["team_id"]]


def test_dependency_handoff_mesh_ledger_and_verifier_status(db, team_user):
    created = agent_team_service.create_team_from_xiaoling(db, team_user, _payload())
    first = agent_team_service.claim_next_task(db, created["team_id"], lease_seconds=60)
    assert first is not None
    assert first["dependency_context"] == {}
    request = db.query(AgentMeshMessage).filter_by(message_type="task.request").one()
    assert request.status == "processing"
    assert request.sent_from == "session:user:session-a1"
    assert request.send_to == "agent:project_analyzer"

    after_worker = agent_team_service.complete_task(
        db,
        created["team_id"],
        first["task_id"],
        lease_token=first["lease_token"],
        result={
            "status": "completed",
            "summary": "读取完成",
            "artifacts": [{"kind": "source_revision", "id": 81}],
            "api_key": "sk-team-secret",
        },
    )
    assert after_worker["status"] == "verifying"
    assert after_worker["tasks"][0]["artifacts"][0]["id"] == 81
    assert after_worker["tasks"][0]["result"]["api_key"] == "[REDACTED]"

    messages = db.query(AgentMeshMessage).order_by(AgentMeshMessage.id.asc()).all()
    assert [item.message_type for item in messages] == ["task.request", "task.result", "coordination"]
    # 中间任务结果留在团队账本,完成全部工作后才通过唯一团队终态回执续跑小菱;
    # 成员间移交仍为终态账本证据。
    assert messages[1].send_to == "session:user:session-a1"
    assert messages[1].status == "completed"
    assert json.loads(messages[1].context_json)["session_delivery"] is False
    assert json.loads(messages[1].context_json)["suppression_reason"] == "team_terminal_aggregate"
    assert messages[-1].sent_from == "agent:project_analyzer"
    assert messages[-1].send_to == "agent:code_reviewer"
    assert messages[-1].status == "completed"
    detail_messages = agent_team_service.get_team(db, team_user, created["team_id"])["messages"]
    assert {"trace_id", "correlation_id", "causation_id"} <= set(detail_messages[0])
    assert detail_messages[1]["causation_id"] == detail_messages[0]["message_id"]

    verifier = agent_team_service.claim_next_task(db, created["team_id"], lease_seconds=60)
    assert verifier is not None
    assert verifier["dependency_context"]["read"]["result"]["summary"] == "读取完成"
    assert agent_team_service.get_team(db, team_user, created["team_id"])["status"] == "verifying"

    completed = agent_team_service.complete_task(
        db,
        created["team_id"],
        verifier["task_id"],
        lease_token=verifier["lease_token"],
        result={"status": "completed", "summary": "独立复核通过"},
    )
    assert completed["status"] == "completed"
    assert completed["counts"]["completed"] == 2
    assert db.query(AgentMemory).filter(AgentMemory.memory_type == "execution_strategy").count() == 2


def test_cancel_reclaims_running_tasks_and_invalidates_lease(db, team_user):
    created = agent_team_service.create_team_from_xiaoling(db, team_user, _payload())
    claimed = agent_team_service.claim_next_task(db, created["team_id"], lease_seconds=60)
    cancelled = agent_team_service.cancel_team(db, team_user, created["team_id"], reason="停止")

    assert cancelled["status"] == "cancelled"
    assert {item["status"] for item in cancelled["tasks"]} == {"cancelled"}
    assert {item["status"] for item in cancelled["members"]} == {"reclaimed"}
    row = db.get(AgentTeamTask, claimed["task_id"])
    assert row.lease_token is None and row.lease_expires_at is None
    with pytest.raises(agent_team_service.AgentTeamLeaseError, match="取消"):
        agent_team_service.complete_task(
            db,
            created["team_id"],
            claimed["task_id"],
            lease_token=claimed["lease_token"],
            result={},
        )


def test_cancel_response_teams_only_cancels_teams_from_the_stopped_run(db, team_user):
    root = AgentResponseRun(
        run_id="parent-run-stopped",
        user_id=team_user.id,
        surface="user",
        session_key="session-a1",
        status="running",
        checkpoint_json="{}",
        version=1,
    )
    other = AgentResponseRun(
        run_id="parent-run-other-session",
        user_id=team_user.id,
        surface="user",
        session_key="session-b1",
        status="running",
        checkpoint_json="{}",
        version=1,
    )
    db.add_all([root, other])
    db.commit()

    with usage_context(team_user.id, {"agent_run_id": root.id, "root_agent_run_id": root.id}):
        stopped_team = agent_team_service.create_team_from_xiaoling(db, team_user, _payload())
    with usage_context(team_user.id, {"agent_run_id": other.id, "root_agent_run_id": other.id}):
        unrelated_team = agent_team_service.create_team_from_xiaoling(
            db, team_user, _payload(session_id="session-b1"),
        )

    cancelled_count = agent_team_service.cancel_response_teams(
        db,
        team_user,
        run_id=root.run_id,
        surface="user",
        session_key="session-a1",
        reason="用户停止父级小菱运行",
    )

    assert cancelled_count == 1
    assert db.get(AgentTeam, stopped_team["team_id"]).status == "cancelled"
    assert db.get(AgentTeam, unrelated_team["team_id"]).status == "queued"


def test_stopping_parent_run_suppresses_new_and_already_queued_team_receipts(db, team_user):
    root = AgentResponseRun(
        run_id="parent-run-no-auto-resume",
        user_id=team_user.id,
        surface="user",
        session_key="session-a1",
        status="running",
        checkpoint_json="{}",
        version=1,
    )
    db.add(root)
    db.commit()

    with usage_context(team_user.id, {"agent_run_id": root.id, "root_agent_run_id": root.id}):
        already_finished = agent_team_service.create_team_from_xiaoling(db, team_user, _payload())
        still_running = agent_team_service.create_team_from_xiaoling(
            db, team_user, _payload(title="仍在运行的团队"),
        )

    finished_team = db.get(AgentTeam, already_finished["team_id"])
    finished_team.status = "completed"
    finished_team.completed_at = agent_team_service._now()
    agent_team_service._persist_terminal_team_notification(
        db, finished_team, now=agent_team_service._now(),
    )
    db.commit()
    pending_receipt = db.query(AgentMeshMessage).filter_by(
        correlation_id=f"team:{finished_team.id}",
    ).one()
    assert pending_receipt.status == "queued"

    cancelled_count = agent_team_service.cancel_response_teams(
        db,
        team_user,
        run_id=root.run_id,
        surface="user",
        session_key="session-a1",
        reason="用户停止父级小菱运行",
    )

    assert cancelled_count == 1
    assert db.get(AgentTeam, still_running["team_id"]).status == "cancelled"
    root_receipts = db.query(AgentMeshMessage).filter(
        AgentMeshMessage.correlation_id.in_((
            f"team:{already_finished['team_id']}",
            f"team:{still_running['team_id']}",
        )),
    ).all()
    assert len(root_receipts) == 2
    assert {row.status for row in root_receipts} == {"cancelled"}
    assert all(json.loads(row.context_json)["suppressed_after_parent_cancel"] is True for row in root_receipts)
    assert all(json.loads(row.context_json)["session_delivery"] is False for row in root_receipts)
    assert all(json.loads(row.context_json)["parent_run_id"] == root.run_id for row in root_receipts)


def test_create_team_is_blocked_after_parent_response_run_is_cancelled(db, team_user):
    root = AgentResponseRun(
        run_id="cancelled-parent-run",
        user_id=team_user.id,
        surface="user",
        session_key="session-a1",
        status="cancelled",
        checkpoint_json="{}",
        version=1,
    )
    db.add(root)
    db.commit()

    with usage_context(team_user.id, {"agent_run_id": root.id, "root_agent_run_id": root.id}):
        with pytest.raises(agent_team_service.AgentTeamValidationError, match="父级小菱运行已结束"):
            agent_team_service.create_team_from_xiaoling(db, team_user, _payload())


@pytest.mark.asyncio
async def test_late_stop_after_response_completion_blocks_team_auto_resume(db, team_user, monkeypatch):
    """停止与主回答完成竞态时，仍须停掉后台团队并压住自动续跑。"""
    agent_mesh_service.heartbeat(
        db, team_user, surface="user", session_key="session-a1", title="竞态停止测试",
    )
    root = AgentResponseRun(
        run_id="completed-parent-with-active-team",
        user_id=team_user.id,
        surface="user",
        session_key="session-a1",
        status="running",
        checkpoint_json=json.dumps({"run_id": "completed-parent-with-active-team", "status": "running"}),
        version=1,
    )
    db.add(root)
    db.commit()
    with usage_context(team_user.id, {"agent_run_id": root.id, "root_agent_run_id": root.id}):
        created = agent_team_service.create_team_from_xiaoling(db, team_user, _payload())

    root.status = "completed"
    root.checkpoint_json = json.dumps({
        "run_id": root.run_id,
        "status": "completed",
        "output_text": "主回答已经完成",
    })
    db.commit()

    class CompletedRuntime:
        def __init__(self, *_args, **_kwargs):
            pass

        async def cancel(self, run_id, reason=""):
            return agent_responses_service.RuntimeResult(
                run_id=run_id,
                status="completed",
                output_text="主回答已经完成",
            )

    monkeypatch.setattr(agent_responses_service, "DeepSeekResponsesRuntime", CompletedRuntime)
    result = await agent_responses_service.AgentResponsesService(
        db, team_user, surface="user", session_key="session-a1",
    ).cancel(run_id=root.run_id, reason="用户停止")

    assert result.status == "completed"
    db.refresh(root)
    assert root.status == "completed"
    assert json.loads(root.checkpoint_json)["stop_requested"] is True
    assert db.get(agent_team_service.AgentTeam, created["team_id"]).status == "cancelled"
    assert agent_mesh_service.pull_inbox(
        db, team_user, surface="user", session_key="session-a1", limit=10,
    ) == []

    child_store = agent_responses_service.DatabaseCheckpointStore(
        db, user_id=team_user.id, surface="user", session_key="session-a1",
    )
    with usage_context(team_user.id, {"root_agent_run_id": root.id}):
        assert await child_store.create(agent_responses_service.RunCheckpoint(
            run_id="late-auto-resume-child",
            model="deepseek-v4-flash",
            transcript=[{"role": "user", "content": "迟到的团队回执"}],
            tools=[],
        )) is False


def test_expired_lease_stops_persisted_runtime_resource_before_requeue(db, team_user, monkeypatch):
    db.add(User(id=team_user.id, username="lease-owner", password="x", role="user", status=1))
    db.commit()
    project = Project(user_id=team_user.id, project_name="lease-cleanup", language="python", status="active")
    db.add(project)
    db.commit()
    created = agent_team_service.create_team_from_xiaoling(
        db,
        team_user,
        _payload(
            members=[
                {
                    "member_key": "deployer",
                    "display_name": "部署 Agent",
                    "address": "agent:sandbox_deployer",
                    "role": "worker",
                },
                {
                    "member_key": "reviewer",
                    "display_name": "验证 Agent",
                    "address": "agent:code_reviewer",
                    "role": "verifier",
                },
            ],
            tasks=[
                {
                    "task_key": "deploy",
                    "member_key": "deployer",
                    "title": "部署",
                    "instructions": "在隔离沙箱部署",
                    "input": {"operation": "deploy", "project_id": project.id, "language": "python"},
                },
                {
                    "task_key": "verify",
                    "member_key": "reviewer",
                    "title": "验证",
                    "instructions": "验证部署结果",
                    "depends_on": ["deploy"],
                },
            ],
        ),
    )
    claimed = agent_team_service.claim_next_task(db, created["team_id"], lease_seconds=60)
    agent_team_service.attach_task_runtime_resource(
        db,
        owner_user_id=team_user.id,
        team_id=created["team_id"],
        task_id=claimed["task_id"],
        lease_token=claimed["lease_token"],
        resource_type="sandbox_environment",
        resource_id="sbx_crashed_worker",
    )
    task = db.get(AgentTeamTask, claimed["task_id"])
    task.lease_expires_at = datetime.now(timezone.utc) - timedelta(seconds=1)
    db.commit()
    stopped = []

    def stop_environment(_db, _user, public_id):
        stopped.append(public_id)
        if len(stopped) == 1:
            raise RuntimeError("worker stop timeout")
        return {"public_id": public_id, "status": "stopped"}

    monkeypatch.setattr(sandbox_service, "stop_environment", stop_environment)

    assert agent_team_service.recover_expired_leases(db) == 0
    db.expire_all()
    task = db.get(AgentTeamTask, claimed["task_id"])
    assert task.status == "running"
    assert task.lease_token != claimed["lease_token"]
    assert agent_team_service.claim_next_task(db, created["team_id"], lease_seconds=60) is None
    task.lease_expires_at = datetime.now(timezone.utc) - timedelta(seconds=1)
    db.commit()

    assert agent_team_service.recover_expired_leases(db) == 1
    db.expire_all()
    task = db.get(AgentTeamTask, claimed["task_id"])
    assert stopped == ["sbx_crashed_worker", "sbx_crashed_worker"]
    assert task.status == "queued"
    assert task.lease_token is None
    cleanup = db.query(AgentTeamEvent).filter_by(task_id=task.id, event_type="task.runtime_resource_stopped").one()
    assert "sbx_crashed_worker" in cleanup.detail_json


def test_handoff_stops_direct_deploy_resource_and_preserves_result(db, team_user, monkeypatch):
    created, deploy_claim, verifier_claim, _environment, deploy_result = _claimed_deploy_and_verifier(db, team_user)
    stopped = []

    def stop_environment(_db, _user, public_id):
        stopped.append(public_id)
        row = db.query(SandboxEnvironment).filter_by(public_id=public_id).one()
        row.status = "stopped"
        db.commit()
        return {"public_id": public_id, "purpose": "deploy", "status": "stopped"}

    monkeypatch.setattr(sandbox_service, "stop_environment", stop_environment)

    released = agent_team_service.handoff_dependency_runtime_resources(
        db,
        owner_user_id=team_user.id,
        team_id=created["team_id"],
        task_id=verifier_claim["task_id"],
        lease_token=verifier_claim["lease_token"],
    )

    assert released == [{"public_id": "sbx_ready_deploy", "purpose": "deploy", "status": "stopped"}]
    assert stopped == ["sbx_ready_deploy"]
    assert agent_team_service._active_task_runtime_resources(db, deploy_claim["task_id"]) == []
    deploy_task = db.get(AgentTeamTask, deploy_claim["task_id"])
    assert agent_team_service._unjson(deploy_task.result_json, {}) == deploy_result
    stopped_event = (
        db.query(AgentTeamEvent)
        .filter_by(task_id=deploy_claim["task_id"], event_type="task.runtime_resource_stopped")
        .one()
    )
    assert "dependency_handoff_to_validation" in stopped_event.detail_json


def test_handoff_rejects_non_terminal_stop_and_does_not_close_ledger(db, team_user, monkeypatch):
    created, deploy_claim, verifier_claim, _environment, _result = _claimed_deploy_and_verifier(db, team_user)
    monkeypatch.setattr(
        sandbox_service,
        "stop_environment",
        lambda *_args, **_kwargs: {
            "public_id": "sbx_ready_deploy",
            "purpose": "deploy",
            "status": "stopping",
        },
    )

    with pytest.raises(agent_team_service.AgentTeamStateError, match="未达到终态"):
        agent_team_service.handoff_dependency_runtime_resources(
            db,
            owner_user_id=team_user.id,
            team_id=created["team_id"],
            task_id=verifier_claim["task_id"],
            lease_token=verifier_claim["lease_token"],
        )

    assert agent_team_service._active_task_runtime_resources(db, deploy_claim["task_id"]) == [
        {"resource_type": "sandbox_environment", "resource_id": "sbx_ready_deploy"}
    ]
    assert (
        db.query(AgentTeamEvent)
        .filter_by(task_id=deploy_claim["task_id"], event_type="task.runtime_resource_stop_failed")
        .count()
        == 1
    )


def test_handoff_rolls_back_poisoned_session_before_recording_stop_failure(db, team_user, monkeypatch):
    created, deploy_claim, verifier_claim, _environment, _result = _claimed_deploy_and_verifier(db, team_user)
    real_rollback = db.rollback
    rollback_calls: list[bool] = []

    def tracked_rollback():
        rollback_calls.append(True)
        real_rollback()

    monkeypatch.setattr(db, "rollback", tracked_rollback)

    def poison_real_session(*_args, **_kwargs):
        db.add(User(username="handoff-owner", password="x", role="user", status=1))
        db.flush()

    monkeypatch.setattr(sandbox_service, "stop_environment", poison_real_session)

    with pytest.raises(agent_team_service.AgentTeamStateError, match="未达到终态"):
        agent_team_service.handoff_dependency_runtime_resources(
            db,
            owner_user_id=team_user.id,
            team_id=created["team_id"],
            task_id=verifier_claim["task_id"],
            lease_token=verifier_claim["lease_token"],
        )

    assert rollback_calls
    assert agent_team_service._active_task_runtime_resources(db, deploy_claim["task_id"]) == [
        {"resource_type": "sandbox_environment", "resource_id": "sbx_ready_deploy"}
    ]
    failed_event = (
        db.query(AgentTeamEvent)
        .filter_by(task_id=deploy_claim["task_id"], event_type="task.runtime_resource_stop_failed")
        .one()
    )
    assert "UNIQUE constraint failed" in failed_event.detail_json


@pytest.mark.parametrize(
    ("field", "value", "message"),
    [
        ("project_id", 999, "项目不一致"),
        ("source_revision_id", 999, "源码修订不一致"),
        ("owner_id", 88, "所属账户不一致"),
    ],
)
def test_handoff_rejects_environment_outside_dependency_scope(db, team_user, monkeypatch, field, value, message):
    created, _deploy_claim, verifier_claim, environment, _result = _claimed_deploy_and_verifier(db, team_user)
    if field == "source_revision_id":
        config = json.loads(environment.agent_config_json)
        config["source_revision_id"] = value
        environment.agent_config_json = json.dumps(config)
    else:
        setattr(environment, field, value)
    db.commit()
    stopped = []
    monkeypatch.setattr(
        sandbox_service,
        "stop_environment",
        lambda *_args, **_kwargs: stopped.append(True) or {"status": "stopped"},
    )

    with pytest.raises(agent_team_service.AgentTeamStateError, match=message):
        agent_team_service.handoff_dependency_runtime_resources(
            db,
            owner_user_id=team_user.id,
            team_id=created["team_id"],
            task_id=verifier_claim["task_id"],
            lease_token=verifier_claim["lease_token"],
        )

    assert stopped == []


def test_handoff_ignores_forged_result_snapshot_and_non_direct_resource(db, team_user, monkeypatch):
    created, deploy_claim, verifier_claim, direct_environment, _result = _claimed_deploy_and_verifier(db, team_user)
    deploy_task = db.get(AgentTeamTask, deploy_claim["task_id"])
    deploy_task.result_json = json.dumps(
        {
            "artifacts": [
                {
                    "type": "sandbox_environment",
                    "data": {"public_id": "sbx_other_account", "project_id": 999, "purpose": "deploy"},
                }
            ]
        }
    )
    other_member = AgentTeamMember(
        team_id=created["team_id"],
        member_key="other-deployer",
        display_name="非直接部署 Agent",
        address="agent:sandbox_deployer",
        kind="builtin",
        role="worker",
        capabilities_json="{}",
        status="completed",
    )
    db.add(other_member)
    db.flush()
    other_task = AgentTeamTask(
        team_id=created["team_id"],
        member_id=other_member.id,
        task_key="other-deploy",
        title="非直接部署",
        instructions="不属于当前验证任务的直接依赖",
        dependency_keys_json="[]",
        input_json=json.dumps(
            {
                "operation": "deploy",
                "project_id": direct_environment.project_id,
                "language": "python",
                "source_revision_id": 41,
            }
        ),
        status="completed",
        attempt_count=1,
        max_attempts=3,
        result_json="{}",
        artifacts_json="[]",
        errors_json="[]",
    )
    db.add(other_task)
    db.flush()
    other_environment = SandboxEnvironment(
        public_id="sbx_non_direct",
        project_id=direct_environment.project_id,
        owner_id=team_user.id,
        worker_id=None,
        agent_code="sandbox_deployer",
        purpose="deploy",
        language="python",
        test_mode="deploy",
        status="ready",
        runtime="runsc",
        image_ref="python@sha256:fixed",
        image_digest="sha256:fixed",
        source_sha256="a" * 64,
        resource_policy_json="{}",
        agent_config_json=json.dumps(
            {
                "source_revision_id": 41,
                "agent_team": {
                    "team_id": created["team_id"],
                    "task_id": other_task.id,
                    "attempt": 1,
                },
            }
        ),
        expires_at=datetime.now(timezone.utc) + timedelta(hours=1),
    )
    db.add(other_environment)
    agent_team_service._event(
        db,
        db.get(AgentTeam, created["team_id"]),
        "task.runtime_resource_attached",
        task=other_task,
        member=other_member,
        detail={
            "resource_type": "sandbox_environment",
            "resource_id": other_environment.public_id,
            "attempt": 1,
            "lease_fingerprint": "persisted-ledger-entry",
        },
    )
    db.commit()
    stopped = []

    def stop_environment(_db, _user, public_id):
        stopped.append(public_id)
        row = db.query(SandboxEnvironment).filter_by(public_id=public_id).one()
        row.status = "stopped"
        db.commit()
        return {"public_id": public_id, "purpose": "deploy", "status": "stopped"}

    monkeypatch.setattr(sandbox_service, "stop_environment", stop_environment)
    agent_team_service.handoff_dependency_runtime_resources(
        db,
        owner_user_id=team_user.id,
        team_id=created["team_id"],
        task_id=verifier_claim["task_id"],
        lease_token=verifier_claim["lease_token"],
    )
    assert stopped == ["sbx_ready_deploy"]
    assert db.query(SandboxEnvironment).filter_by(public_id="sbx_non_direct").one().status == "ready"
    assert agent_team_service._active_task_runtime_resources(db, other_task.id) == [
        {"resource_type": "sandbox_environment", "resource_id": "sbx_non_direct"}
    ]


def test_handoff_cleans_old_deploy_but_rechecks_cancelled_verifier_lease(db, team_user, monkeypatch):
    created, _deploy_claim, verifier_claim, _environment, _result = _claimed_deploy_and_verifier(db, team_user)

    def stop_and_cancel(_db, _user, public_id):
        environment = db.query(SandboxEnvironment).filter_by(public_id=public_id).one()
        environment.status = "stopped"
        team = db.get(AgentTeam, created["team_id"])
        task = db.get(AgentTeamTask, verifier_claim["task_id"])
        team.status = "cancelled"
        task.status = "cancelled"
        task.lease_token = None
        db.commit()
        return {"public_id": public_id, "purpose": "deploy", "status": "stopped"}

    monkeypatch.setattr(sandbox_service, "stop_environment", stop_and_cancel)

    with pytest.raises(agent_team_service.AgentTeamLeaseError, match="租约"):
        agent_team_service.handoff_dependency_runtime_resources(
            db,
            owner_user_id=team_user.id,
            team_id=created["team_id"],
            task_id=verifier_claim["task_id"],
            lease_token=verifier_claim["lease_token"],
        )

    assert db.query(SandboxEnvironment).filter_by(public_id="sbx_ready_deploy").one().status == "stopped"


def test_handoff_retry_is_idempotent_after_stop_event_write_crash(db, team_user, monkeypatch):
    created, _deploy_claim, verifier_claim, _environment, _result = _claimed_deploy_and_verifier(db, team_user)
    original_event = agent_team_service._event
    event_write_attempts = []

    def stop_environment(_db, _user, public_id):
        row = db.query(SandboxEnvironment).filter_by(public_id=public_id).one()
        row.status = "stopped"
        db.commit()
        return {"public_id": public_id, "purpose": "deploy", "status": "stopped"}

    def fail_once(*args, **kwargs):
        if args[2] == "task.runtime_resource_stopped" and not event_write_attempts:
            event_write_attempts.append("failed")
            raise RuntimeError("event commit crash")
        return original_event(*args, **kwargs)

    monkeypatch.setattr(sandbox_service, "stop_environment", stop_environment)
    monkeypatch.setattr(agent_team_service, "_event", fail_once)
    with pytest.raises(RuntimeError, match="event commit crash"):
        agent_team_service.handoff_dependency_runtime_resources(
            db,
            owner_user_id=team_user.id,
            team_id=created["team_id"],
            task_id=verifier_claim["task_id"],
            lease_token=verifier_claim["lease_token"],
        )
    db.rollback()

    released = agent_team_service.handoff_dependency_runtime_resources(
        db,
        owner_user_id=team_user.id,
        team_id=created["team_id"],
        task_id=verifier_claim["task_id"],
        lease_token=verifier_claim["lease_token"],
    )
    assert released[0]["status"] == "stopped"


def test_failure_is_learned_and_retry_requires_changed_strategy(db, team_user):
    created = agent_team_service.create_team_from_xiaoling(
        db,
        team_user,
        _payload(
            tasks=[
                {
                    "task_key": "read",
                    "member_key": "reader",
                    "title": "读取",
                    "instructions": "使用路径 A",
                    "depends_on": [],
                    "max_attempts": 1,
                },
                {
                    "task_key": "verify",
                    "member_key": "reviewer",
                    "title": "验证",
                    "instructions": "复核读取结果",
                    "depends_on": ["read"],
                },
            ]
        ),
    )
    claimed = agent_team_service.claim_next_task(db, created["team_id"], lease_seconds=60)
    failed = agent_team_service.complete_task(
        db,
        created["team_id"],
        claimed["task_id"],
        lease_token=claimed["lease_token"],
        result={"status": "failed", "summary": "路径 A 上游超时"},
        success=False,
        error="上游超时",
    )
    assert failed["status"] == "failed"
    memory = db.query(AgentMemory).filter(AgentMemory.memory_type == "execution_strategy").one()
    assert memory.outcome == "failure"

    with pytest.raises(agent_team_service.AgentTeamValidationError, match="改变方案"):
        agent_team_service.retry_team(db, team_user, created["team_id"], task_keys=["read"], strategy_changes={})

    retried = agent_team_service.retry_team(
        db,
        team_user,
        created["team_id"],
        task_keys=["read"],
        strategy_changes={"read": "先刷新实时状态，再使用路径 B 并缩小读取范围"},
    )
    assert retried["status"] == "queued"
    assert retried["tasks"][0]["instructions"] == "使用路径 A"
    assert "路径 B" in retried["tasks"][0]["input"]["_execution_strategy"]["instruction"]
    assert retried["tasks"][0]["attempt_count"] == 1
    event = (
        db.query(AgentTeamEvent)
        .filter_by(event_type="task.retry_requested", task_id=created["tasks"][0]["task_id"])
        .one()
    )
    detail = agent_team_service._unjson(event.detail_json, {})
    assert detail["previous_strategy_hash"] != detail["new_strategy_hash"]


def test_high_risk_retry_has_preview_and_per_attempt_confirmation(db, team_user):
    """高风险重试必须有新的、绑定本次变更任务的账户确认路径。"""
    from app.services import agent_supervisor_service

    payload = _payload(tasks=[
        {
            "task_key": "read",
            "member_key": "reader",
            "title": "读取外部目标",
            "instructions": "读取提供的外部目标并整理证据",
            "input": {"external_target_url": "https://target.example"},
            "depends_on": [],
            "max_attempts": 1,
        },
        {
            "task_key": "verify",
            "member_key": "reviewer",
            "title": "复核结果",
            "instructions": "复核读取结果",
            "depends_on": ["read"],
        },
    ])
    review = agent_supervisor_service.review_agent_team_plan(payload.model_dump(mode="json"))
    assert review["needs_confirmation"] is True
    created = agent_team_service.create_team_from_xiaoling(
        db,
        team_user,
        payload,
        supervisor_plan_sha256=review["plan_sha256"],
        supervisor_confirmed_by=int(team_user.id),
    )
    claim = agent_team_service.claim_next_task(db, created["team_id"])
    agent_team_service.complete_task(
        db, created["team_id"], claim["task_id"], lease_token=claim["lease_token"],
        result={"status": "failed", "summary": "首次读取失败", "retryable": False},
        success=False, error="首次读取失败",
    )

    preview = agent_team_service.preview_retry_team(
        db,
        team_user,
        created["team_id"],
        task_keys=["read"],
        strategy_changes={"read": "改用分段读取并先复核授权范围"},
    )
    read_preview = next(item for item in preview["tasks"] if item["task_key"] == "read")
    assert preview["requires_confirmation"] is True
    assert read_preview["risk_level"] == agent_supervisor_service.HIGH

    with pytest.raises(agent_team_service.AgentTeamStateError, match="重新预览并确认"):
        agent_team_service.retry_team(
            db, team_user, created["team_id"], task_keys=["read"],
            strategy_changes={"read": "改用分段读取并先复核授权范围"},
        )

    retried = agent_team_service.retry_team(
        db, team_user, created["team_id"], task_keys=["read"],
        strategy_changes={"read": "改用分段读取并先复核授权范围"},
        supervisor_plan_sha256=preview["plan_sha256"],
    )
    retried_read = next(item for item in retried["tasks"] if item["task_key"] == "read")
    assert retried_read["instructions"] == "读取提供的外部目标并整理证据"
    assert retried_read["input"]["_execution_strategy"]["instruction"] == "改用分段读取并先复核授权范围"
    authorization = next(event for event in retried["events"] if event["event_type"] == "supervisor.retry_reauthorized")
    assert authorization["actor_address"] == f"user:{team_user.id}"
    assert authorization["detail"]["confirmed_by_user_id"] == team_user.id
    assert read_preview["fingerprint"] in authorization["detail"]["authorized_high_risk_fingerprints"]


def test_xiaoling_retry_tool_waits_for_supervisor_approval_after_preview(db, team_user):
    from app.agents.orchestrator import Orchestrator
    from app.services import agent_supervisor_service

    payload = _payload(tasks=[{
        "task_key": "read",
        "member_key": "reader",
        "title": "读取外部目标",
        "instructions": "读取提供的外部目标并整理证据",
        "input": {"external_target_url": "https://target.example"},
        "depends_on": [],
        "max_attempts": 1,
    }])
    review = agent_supervisor_service.review_agent_team_plan(payload.model_dump(mode="json"))
    created = agent_team_service.create_team_from_xiaoling(
        db,
        team_user,
        payload,
        supervisor_plan_sha256=review["plan_sha256"],
        supervisor_confirmed_by=int(team_user.id),
    )
    claim = agent_team_service.claim_next_task(db, created["team_id"])
    agent_team_service.complete_task(
        db, created["team_id"], claim["task_id"], lease_token=claim["lease_token"],
        result={"status": "failed", "summary": "首次读取失败", "retryable": False},
        success=False, error="首次读取失败",
    )
    orchestrator = Orchestrator(register=False)
    orchestrator._db = db
    orchestrator._user = team_user
    strategy_changes = {"read": "改用分段读取并先复核授权范围"}

    pending = orchestrator.retry_agent_team(
        created["team_id"], task_keys=["read"], strategy_changes=strategy_changes,
    )
    assert pending.success is True
    assert pending.data["status"] == "awaiting_user_confirmation"
    digest = pending.data["plan_sha256"]

    without_approval = orchestrator.retry_agent_team(
        created["team_id"], task_keys=["read"], strategy_changes=strategy_changes,
        supervisor_plan_sha256=digest, ctx=SimpleNamespace(extra={"supervisor_user_confirmed": False}),
    )
    assert without_approval.success is False
    assert "必须先由当前用户确认" in without_approval.error
    assert db.query(AgentTeamTask).filter_by(team_id=created["team_id"], task_key="read").one().status == "failed"

    approved = orchestrator.retry_agent_team(
        created["team_id"], task_keys=["read"], strategy_changes=strategy_changes,
        supervisor_plan_sha256=digest, ctx=SimpleNamespace(extra={"supervisor_user_confirmed": True}),
    )
    assert approved.success is True
    assert approved.data["status"] == "queued"


def test_expired_high_risk_task_requires_a_fresh_confirmation_for_each_attempt(db, team_user):
    from app.services import agent_supervisor_service

    payload = _payload(tasks=[{
        "task_key": "read",
        "member_key": "reader",
        "title": "读取外部目标",
        "instructions": "读取提供的外部目标并整理证据",
        "input": {"external_target_url": "https://target.example"},
        "depends_on": [],
    }])
    review = agent_supervisor_service.review_agent_team_plan(payload.model_dump(mode="json"))
    created = agent_team_service.create_team_from_xiaoling(
        db,
        team_user,
        payload,
        supervisor_plan_sha256=review["plan_sha256"],
        supervisor_confirmed_by=int(team_user.id),
    )
    team = db.get(AgentTeam, created["team_id"])
    task = db.query(AgentTeamTask).filter_by(team_id=created["team_id"], task_key="read").one()
    team.status = "failed"
    task.status = "expired"
    db.commit()

    first_preview = agent_team_service.preview_retry_team(db, team_user, team.id, task_keys=["read"])
    agent_team_service.retry_team(
        db, team_user, team.id, task_keys=["read"], supervisor_plan_sha256=first_preview["plan_sha256"],
    )
    first_claim = agent_team_service.claim_next_task(db, team.id)
    agent_team_service.complete_task(
        db, team.id, first_claim["task_id"], lease_token=first_claim["lease_token"],
        result={"status": "failed", "summary": "重试后仍失败", "retryable": False},
        success=False, error="重试后仍失败",
    )
    second_preview = agent_team_service.preview_retry_team(
        db,
        team_user,
        team.id,
        task_keys=["read"],
        strategy_changes={"read": "缩小读取范围后重新核验授权证据"},
    )
    assert first_preview["tasks"][0]["fingerprint"] != second_preview["tasks"][0]["fingerprint"]

    with pytest.raises(agent_team_service.AgentTeamStateError, match="计划已变化"):
        agent_team_service.retry_team(
            db,
            team_user,
            team.id,
            task_keys=["read"],
            strategy_changes={"read": "缩小读取范围后重新核验授权证据"},
            supervisor_plan_sha256=first_preview["plan_sha256"],
        )
    assert task.status == "failed"
    second = agent_team_service.retry_team(
        db,
        team_user,
        team.id,
        task_keys=["read"],
        strategy_changes={"read": "缩小读取范围后重新核验授权证据"},
        supervisor_plan_sha256=second_preview["plan_sha256"],
    )
    assert second["status"] == "queued"


def test_expired_task_shown_as_retryable_can_be_requeued_without_strategy_change(db, team_user):
    created = agent_team_service.create_team_from_xiaoling(
        db,
        team_user,
        _payload(tasks=[{
            "task_key": "read",
            "member_key": "reader",
            "title": "读取",
            "instructions": "按既定范围读取",
            "depends_on": [],
        }]),
    )
    team = db.get(AgentTeam, created["team_id"])
    task = db.query(AgentTeamTask).filter_by(team_id=created["team_id"], task_key="read").one()
    team.status = "failed"
    task.status = "expired"
    db.commit()

    retried = agent_team_service.retry_team(db, team_user, created["team_id"], task_keys=["read"])

    assert retried["tasks"][0]["task_key"] == "read"
    assert retried["tasks"][0]["status"] == "queued"
    event = db.query(AgentTeamEvent).filter_by(event_type="task.retry_requested", task_id=task.id).one()
    assert event.to_status == "queued"


def test_automatic_retry_honors_bounded_resource_backoff(db, team_user, monkeypatch):
    created = agent_team_service.create_team_from_xiaoling(db, team_user, _payload())
    claimed = agent_team_service.claim_next_task(db, created["team_id"], lease_seconds=60)
    completed_at = datetime(2026, 8, 12, 1, 2, 3, tzinfo=timezone.utc)
    monkeypatch.setattr(agent_team_service, "_now", lambda: completed_at)

    agent_team_service.complete_task(
        db,
        created["team_id"],
        claimed["task_id"],
        lease_token=claimed["lease_token"],
        result={
            "status": "failed",
            "summary": "Worker 资源交接失败",
            "strategy_change": "重新核对资源账本后再尝试交接",
            "retry_after_seconds": 5,
        },
        success=False,
        error="Worker 资源交接失败",
    )

    task = db.get(AgentTeamTask, claimed["task_id"])
    persisted_next_attempt = task.next_attempt_at
    if persisted_next_attempt.tzinfo is None:
        persisted_next_attempt = persisted_next_attempt.replace(tzinfo=timezone.utc)
    assert persisted_next_attempt == completed_at + timedelta(seconds=5)
    event = db.query(AgentTeamEvent).filter_by(event_type="task.retry_queued", task_id=task.id).one()
    assert agent_team_service._unjson(event.detail_json, {})["retry_after_seconds"] == 5

    monkeypatch.setattr(agent_team_service, "_now", lambda: completed_at + timedelta(seconds=4))
    assert agent_team_service.claim_next_task(db, created["team_id"], lease_seconds=60) is None
    monkeypatch.setattr(agent_team_service, "_now", lambda: completed_at + timedelta(seconds=5))
    retry_claim = agent_team_service.claim_next_task(db, created["team_id"], lease_seconds=60)
    assert retry_claim["task_id"] == claimed["task_id"]

    second_completed_at = completed_at + timedelta(seconds=6)
    monkeypatch.setattr(agent_team_service, "_now", lambda: second_completed_at)
    agent_team_service.complete_task(
        db,
        created["team_id"],
        retry_claim["task_id"],
        lease_token=retry_claim["lease_token"],
        result={
            "status": "failed",
            "summary": "Worker 仍然不可用",
            "strategy_change": "延长等待后切换到其他可用 Worker",
            "retry_after_seconds": 999,
        },
        success=False,
        error="Worker 仍然不可用",
    )
    capped_task = db.get(AgentTeamTask, retry_claim["task_id"])
    capped_next_attempt = capped_task.next_attempt_at
    if capped_next_attempt.tzinfo is None:
        capped_next_attempt = capped_next_attempt.replace(tzinfo=timezone.utc)
    assert capped_next_attempt == second_completed_at + timedelta(seconds=300)


def test_retry_failed_root_releases_blocked_descendants_without_reusing_attempt_ids(db, team_user):
    created = agent_team_service.create_team_from_xiaoling(
        db,
        team_user,
        _payload(
            tasks=[
                {
                    "task_key": "read",
                    "member_key": "reader",
                    "title": "读取项目",
                    "instructions": "读取项目",
                    "depends_on": [],
                    "max_attempts": 1,
                },
                {
                    "task_key": "verify",
                    "member_key": "reviewer",
                    "title": "验证结果",
                    "instructions": "验证读取结果",
                    "depends_on": ["read"],
                },
            ]
        ),
    )
    first = agent_team_service.claim_next_task(db, created["team_id"], lease_seconds=60)
    failed = agent_team_service.complete_task(
        db,
        created["team_id"],
        first["task_id"],
        lease_token=first["lease_token"],
        result={"status": "failed", "summary": "路径 A 失败"},
        success=False,
        error="路径 A 失败",
    )
    assert {item["task_key"]: item["status"] for item in failed["tasks"]} == {
        "read": "failed",
        "verify": "blocked",
    }

    retried = agent_team_service.retry_team(
        db,
        team_user,
        created["team_id"],
        task_keys=["read"],
        strategy_changes={"read": "改用路径 B 并先缩小输入范围"},
    )
    assert {item["task_key"]: item["status"] for item in retried["tasks"]} == {
        "read": "queued",
        "verify": "waiting_dependency",
    }
    second = agent_team_service.claim_next_task(db, created["team_id"], lease_seconds=60)
    assert second["attempt_count"] == 2
    assert second["request_message_id"] != first["request_message_id"]


def test_failure_with_remaining_budget_is_automatically_requeued_with_new_strategy(db, team_user):
    created = agent_team_service.create_team_from_xiaoling(
        db,
        team_user,
        _payload(
            tasks=[
                {
                    "task_key": "read",
                    "member_key": "reader",
                    "title": "读取",
                    "instructions": "读取项目",
                    "depends_on": [],
                    "max_attempts": 2,
                },
                {
                    "task_key": "verify",
                    "member_key": "reviewer",
                    "title": "验证",
                    "instructions": "复核项目",
                    "depends_on": ["read"],
                },
            ]
        ),
    )
    claimed = agent_team_service.claim_next_task(db, created["team_id"], lease_seconds=60)
    retried = agent_team_service.complete_task(
        db,
        created["team_id"],
        claimed["task_id"],
        lease_token=claimed["lease_token"],
        result={"status": "failed", "summary": "读取超时"},
        success=False,
        error="读取超时",
    )
    read_task = next(item for item in retried["tasks"] if item["task_key"] == "read")
    assert read_task["status"] == "queued"
    assert read_task["instructions"] == "读取项目"
    strategy = read_task["input"]["_execution_strategy"]
    assert strategy["attempt"] == 2
    assert strategy["mode"] != "repeat_same_input"
    second = agent_team_service.claim_next_task(db, created["team_id"], lease_seconds=60)
    assert second is not None
    assert second["input"]["_execution_strategy"]["instruction"]


def test_automatic_retry_preserves_full_long_instruction(db, team_user):
    original_instructions = "原始上下文：" + "中段证据" * 2995
    created = agent_team_service.create_team_from_xiaoling(db, team_user, _payload(
        tasks=[{
            "task_key": "read", "member_key": "reader", "title": "读取",
            "instructions": original_instructions,
            "depends_on": [], "max_attempts": 2,
        }]
    ))
    claimed = agent_team_service.claim_next_task(db, created["team_id"], lease_seconds=60)
    agent_team_service.complete_task(
        db, created["team_id"], claimed["task_id"], lease_token=claimed["lease_token"],
        result={"status": "failed", "summary": "读取超时"}, success=False, error="读取超时",
    )
    read_task = db.get(AgentTeamTask, claimed["task_id"])
    assert read_task.instructions == original_instructions
    assert read_task.input_json
    assert agent_team_service._unjson(read_task.input_json, {})["_execution_strategy"]["instruction"] == (
        "先复核前置依赖并缩小输入范围，再执行本任务"
    )


def test_team_detail_pages_all_messages_with_a_stable_ledger_cursor(db, team_user):
    created = agent_team_service.create_team_from_xiaoling(db, team_user, _payload())
    base_time = datetime(2026, 8, 12, tzinfo=timezone.utc)
    for index in range(505):
        db.add(
            AgentMeshMessage(
                message_id=f"bulk-{index}",
                user_id=team_user.id,
                idempotency_key=f"bulk-{index}",
                trace_id=created["trace_id"],
                sent_from="agent:reader",
                send_to="agent:reviewer",
                message_type="task.progress",
                subject=f"message {index}",
                payload_json="{}",
                context_json="{}",
                artifacts_json="[]",
                errors_json="[]",
                status="completed",
                create_time=base_time + timedelta(seconds=504 - index),
            )
        )
    db.commit()

    detail = agent_team_service.get_team(db, team_user, created["team_id"])

    assert len(detail["messages"]) == 500
    assert detail["messages"][0]["message_id"] == "bulk-5"
    assert detail["messages"][-1]["message_id"] == "bulk-504"
    assert detail["message_page"]["total"] == 505
    assert detail["message_page"]["has_more"] is True

    earlier = agent_team_service.list_team_messages(
        db,
        team_user,
        created["team_id"],
        before_id=detail["message_page"]["next_before_id"],
        limit=500,
    )

    assert [item["message_id"] for item in earlier["items"]] == [f"bulk-{index}" for index in range(5)]
    assert earlier["has_more"] is False
    assert earlier["total"] == 505


def test_team_detail_uses_id_to_break_equal_message_timestamps(db, team_user):
    created = agent_team_service.create_team_from_xiaoling(db, team_user, _payload())
    same_time = datetime(2026, 8, 12, tzinfo=timezone.utc)
    for index in range(501):
        db.add(
            AgentMeshMessage(
                message_id=f"tie-{index}",
                user_id=team_user.id,
                idempotency_key=f"tie-{index}",
                trace_id=created["trace_id"],
                sent_from="agent:reader",
                send_to="agent:reviewer",
                message_type="task.progress",
                subject=f"message {index}",
                payload_json="{}",
                context_json="{}",
                artifacts_json="[]",
                errors_json="[]",
                status="completed",
                create_time=same_time,
            )
        )
    db.commit()

    detail = agent_team_service.get_team(db, team_user, created["team_id"])

    assert len(detail["messages"]) == 500
    assert detail["messages"][0]["message_id"] == "tie-1"
    assert detail["messages"][-1]["message_id"] == "tie-500"


def test_team_message_pages_remain_scoped_to_the_team_owner(db, team_user):
    created = agent_team_service.create_team_from_xiaoling(db, team_user, _payload())

    with pytest.raises(agent_team_service.AgentTeamNotFoundError):
        agent_team_service.list_team_messages(
            db,
            SimpleNamespace(id=team_user.id + 1, role="user", username="other"),
            created["team_id"],
            before_id=0,
            limit=100,
        )


def test_non_retryable_business_failure_stays_failed_without_automatic_requeue(db, team_user):
    created = agent_team_service.create_team_from_xiaoling(db, team_user, _payload())
    claimed = agent_team_service.claim_next_task(db, created["team_id"], lease_seconds=60)

    after_failure = agent_team_service.complete_task(
        db,
        created["team_id"],
        claimed["task_id"],
        lease_token=claimed["lease_token"],
        result={
            "status": "failed",
            "summary": "黑盒安全基线未通过",
            "retryable": False,
            "next_action": {"fix_business_source": True},
        },
        success=False,
        error="AssertionError: expected 403, received 200",
    )

    failed_task = next(item for item in after_failure["tasks"] if item["task_key"] == "read")
    assert failed_task["status"] == "failed"
    assert failed_task["next_attempt_at"] is None


def test_normalize_readonly_task_inputs_fixes_invalid_operations() -> None:
    payload = AgentTeamCreateIn.model_validate({
        "surface": "user",
        "session_id": "session-a1",
        "title": "只读团队",
        "objective": "全程只读验收，严禁运行新测试",
        "members": [
            {"member_key": "ro", "display_name": "只读审查", "address": "agent:review_orchestrator", "role": "worker"},
            {"member_key": "tv", "display_name": "测试验证", "address": "agent:test_verifier", "role": "verifier"},
            {"member_key": "pa", "display_name": "项目分析", "address": "agent:project_analyzer", "role": "worker"},
            {"member_key": "cfm", "display_name": "文件清单", "address": "agent:code_file_manager", "role": "worker"},
            {"member_key": "db", "display_name": "看板", "address": "agent:dashboard", "role": "worker"},
            {"member_key": "sum", "display_name": "汇总", "address": "agent:reporter", "role": "summarizer"},
        ],
        "tasks": [
            {"task_key": "ro", "member_key": "ro", "title": "核验审查记录", "instructions": "只读核验审查记录", "input": {"operation": "start_review"}},  # noqa: E501
            {"task_key": "tv", "member_key": "tv", "title": "核验测试结果", "instructions": "只读核验历史测试结果", "input": {"operation": "run_project_tests", "project_id": 153}},  # noqa: E501
            {"task_key": "pa", "member_key": "pa", "title": "项目详情", "instructions": "只读查项目详情", "input": {"project_id": 153}},  # noqa: E501
            {"task_key": "cfm", "member_key": "cfm", "title": "文件清单", "instructions": "只读列文件", "input": {"project_id": 153}},  # noqa: E501
            {"task_key": "db", "member_key": "db", "title": "看板汇总", "instructions": "只读看板汇总", "input": {}},
            {"task_key": "sum", "member_key": "sum", "title": "汇总", "instructions": "汇总", "depends_on": ["ro", "tv", "pa", "cfm", "db"]},  # noqa: E501
        ],
    })
    normalized = agent_team_service._normalize_readonly_task_inputs(payload)
    by_key = {item.task_key: item.input for item in normalized.tasks}
    assert by_key["ro"]["operation"] == "list"
    assert by_key["tv"]["operation"] == "inspect_existing_results"
    assert by_key["pa"]["operation"] == "inspect_project"
    assert by_key["cfm"]["operation"] == "list"
    assert by_key["db"]["operation"] == "summary"


def test_non_readonly_team_keeps_original_task_inputs() -> None:
    payload = AgentTeamCreateIn.model_validate({
        "surface": "user",
        "session_id": "session-a1",
        "title": "执行测试团队",
        "objective": "实际运行项目测试",
        "members": [
            {"member_key": "tv", "display_name": "测试验证", "address": "agent:test_verifier", "role": "verifier"},
        ],
        "tasks": [
            {"task_key": "run", "member_key": "tv", "title": "运行测试", "instructions": "运行项目测试", "input": {"operation": "run_project_tests", "project_id": 153, "language": "python"}},  # noqa: E501
        ],
    })
    normalized = agent_team_service._normalize_readonly_task_inputs(payload)
    assert normalized.tasks[0].input["operation"] == "run_project_tests"


def test_list_team_events_incremental_pagination(db, team_user):
    """增量事件流:首次全量,之后只拿 after_id 之后的新事件,支撑前端思考城市实时渲染。"""
    created = agent_team_service.create_team_from_xiaoling(db, team_user, _payload())
    team_id = created["team_id"]

    first = agent_team_service.list_team_events(db, team_user, team_id, after_id=0, limit=500)
    assert first["items"], "建队时应已产生 team.created 等事件"
    assert first["team_status"] == "queued"
    first_ids = [item["event_id"] for item in first["items"]]
    assert first_ids == sorted(first_ids), "事件必须按 id 升序"
    assert first["next_after_id"] == first_ids[-1]

    # 推进一次任务,产生新事件
    claim = agent_team_service.claim_next_task(db, team_id, lease_seconds=60)
    agent_team_service.complete_task(
        db,
        team_id,
        claim["task_id"],
        lease_token=claim["lease_token"],
        result={"status": "completed", "summary": "ok"},
    )

    incremental = agent_team_service.list_team_events(
        db, team_user, team_id, after_id=first["next_after_id"], limit=500
    )
    assert incremental["items"], "after_id 之后应能拿到 task.claimed/task.completed"
    new_types = {item["event_type"] for item in incremental["items"]}
    assert "task.claimed" in new_types
    assert "task.completed" in new_types
    # 增量结果不应与首次重复
    assert not ({item["event_id"] for item in incremental["items"]} & set(first_ids))


def test_list_team_events_limit_and_has_more(db, team_user):
    created = agent_team_service.create_team_from_xiaoling(db, team_user, _payload())
    team_id = created["team_id"]
    page = agent_team_service.list_team_events(db, team_user, team_id, after_id=0, limit=1)
    assert len(page["items"]) == 1
    if page["has_more"]:
        nxt = agent_team_service.list_team_events(
            db, team_user, team_id, after_id=page["next_after_id"], limit=500
        )
        assert nxt["items"][0]["event_id"] > page["items"][0]["event_id"]


def _two_worker_summary_payload():
    return _payload(
        max_active_children=2,
        members=[
            {"member_key": "quality", "display_name": "代码质量",
             "address": "agent:project_analyzer", "role": "worker"},
            {"member_key": "security", "display_name": "安全审查",
             "address": "agent:project_analyzer", "role": "worker"},
            {"member_key": "summary", "display_name": "汇总", "address": "agent:reporter", "role": "summarizer"},
        ],
        tasks=[
            {"task_key": "quality", "member_key": "quality", "title": "代码质量检查", "instructions": "检查代码质量",
             "priority": 100},
            {"task_key": "security", "member_key": "security", "title": "安全检查", "instructions": "检查安全问题",
             "priority": 90},
            {"task_key": "summary", "member_key": "summary", "title": "汇总", "instructions": "汇总结果",
             "depends_on": ["quality", "security"]},
        ],
    )


def test_cancel_single_member_task_keeps_siblings_running_and_completes_team(db, team_user):
    """用户通过小菱停掉一个方向错误的成员：其余成员继续，团队不因此失败。"""
    created = agent_team_service.create_team_from_xiaoling(db, team_user, _two_worker_summary_payload())
    quality = agent_team_service.claim_next_task(db, created["team_id"])
    security = agent_team_service.claim_next_task(db, created["team_id"])

    after_cancel = agent_team_service.cancel_team_tasks(
        db, team_user, created["team_id"], ["quality"], reason="方向错误，改派",
    )
    by_key = {item["task_key"]: item for item in after_cancel["tasks"]}
    assert after_cancel["stopped_tasks"] == ["quality"]
    assert by_key["quality"]["status"] == "cancelled"
    assert by_key["security"]["status"] == "running"
    assert after_cancel["status"] not in {"failed", "cancelled"}

    with pytest.raises(agent_team_service.AgentTeamError):
        agent_team_service.complete_task(
            db, created["team_id"], quality["task_id"], lease_token=quality["lease_token"],
            result={"status": "completed", "summary": "迟到结果"}, success=True,
        )

    agent_team_service.complete_task(
        db, created["team_id"], security["task_id"], lease_token=security["lease_token"],
        result={"status": "completed", "summary": "无高危"}, success=True,
    )
    summary = agent_team_service.claim_next_task(db, created["team_id"])
    assert summary["task_key"] == "summary"
    final = agent_team_service.complete_task(
        db, created["team_id"], summary["task_id"], lease_token=summary["lease_token"],
        result={"status": "completed", "summary": "安全无高危；质量检查已按指令停止"}, success=True,
    )
    assert final["status"] == "completed"
    assert final["summary"]["cancelled_tasks"] == ["quality"]


def test_cancel_all_worker_tasks_closes_team_as_cancelled(db, team_user):
    created = agent_team_service.create_team_from_xiaoling(db, team_user, _two_worker_summary_payload())
    final = agent_team_service.cancel_team_tasks(db, team_user, created["team_id"], ["quality", "security"])
    assert final["status"] == "cancelled"
    with pytest.raises(agent_team_service.AgentTeamError):
        agent_team_service.cancel_team_tasks(db, team_user, created["team_id"], ["quality"])


def test_cancel_unknown_task_key_is_rejected(db, team_user):
    created = agent_team_service.create_team_from_xiaoling(db, team_user, _two_worker_summary_payload())
    with pytest.raises(agent_team_service.AgentTeamValidationError):
        agent_team_service.cancel_team_tasks(db, team_user, created["team_id"], ["nope"])


def test_member_reported_blocked_closes_team_as_blocked_without_retry(db, team_user):
    """成员明确报告 blocked（未声明 retryable）不得重派成 dead_letter，整队收口为 blocked。"""
    created = agent_team_service.create_team_from_xiaoling(db, team_user, _branching_payload(root_attempts=3))
    claim = agent_team_service.claim_next_task(db, created["team_id"])
    result = agent_team_service.complete_task(
        db, created["team_id"], claim["task_id"], lease_token=claim["lease_token"],
        result={"status": "blocked", "summary": "缺少论坛查询执行合同", "errors": [{"code": "no_execution_contract"}]},
        success=False, error="缺少论坛查询执行合同",
    )
    tasks = {item["task_key"]: item for item in result["tasks"]}
    assert tasks["read"]["status"] == "blocked"
    assert db.get(AgentTeamTask, claim["task_id"]).attempt_count == 1
    assert result["status"] == "blocked" and result["completed_at"]
    assert all(item["status"] != "dead_letter" for item in result["tasks"])
    assert agent_team_service.claim_next_task(db, created["team_id"]) is None


def test_retry_exhaustion_is_business_failure_not_dead_letter(db, team_user):
    """重试预算耗尽写 failed + retry_budget_exhausted；dead_letter 不再出现在任务业务状态。"""
    created = agent_team_service.create_team_from_xiaoling(db, team_user, _branching_payload())
    claim = agent_team_service.claim_next_task(db, created["team_id"])
    result = _fail_claim(db, created["team_id"], claim, retryable=True)
    root = next(item for item in result["tasks"] if item["task_key"] == "read")
    assert root["status"] == "failed"
    assert any(error.get("code") == "retry_budget_exhausted" for error in root["errors"])
    assert result["status"] == "failed"


def test_cancel_does_not_record_request_message_as_failed(db, team_user):
    """用户停止时请求消息记 cancelled；已终态的投递记录不被后续收口覆盖。"""
    from app.models.agent_mesh import AgentMeshMessage

    created = agent_team_service.create_team_from_xiaoling(db, team_user, _branching_payload())
    claim = agent_team_service.claim_next_task(db, created["team_id"])
    agent_team_service.cancel_team(db, team_user, created["team_id"], reason="用户停止")
    task = db.get(AgentTeamTask, claim["task_id"])
    team = db.get(AgentTeam, created["team_id"])
    row = db.query(AgentMeshMessage).filter(
        AgentMeshMessage.message_id == agent_team_service._request_message_id(team, task),
    ).first()
    assert row is not None and row.status == "cancelled"
    agent_team_service._mark_task_request_terminal(
        db, team, task, None, success=False, error="late", now=agent_team_service._now(),
    )
    assert row.status == "cancelled"
    assert task.status == "cancelled" and team.status == "cancelled"


@pytest.mark.parametrize("delivery_status", ["dead_letter", "completed", "cancelled", "expired"])
@pytest.mark.parametrize("success", [True, False])
def test_task_completion_preserves_delivery_terminal_from_another_session(db, team_user, delivery_status, success):
    """已缓存 processing 的执行会话不能覆盖另一事务提交的投递终态。"""
    from app.models.agent_mesh import AgentMeshMessageEvent

    created = agent_team_service.create_team_from_xiaoling(db, team_user, _branching_payload())
    claim = agent_team_service.claim_next_task(db, created["team_id"])
    request = db.query(AgentMeshMessage).filter_by(message_id=claim["request_message_id"]).one()
    assert request.status == "processing"
    db.commit()
    with Session(db.get_bind(), expire_on_commit=False) as delivery_db:
        current = delivery_db.get(AgentMeshMessage, request.id)
        current.status = delivery_status
        current.completed_at = datetime.now(timezone.utc)
        current.last_error = "先提交的投递结果"
        current.lease_token = None
        current.lease_expires_at = None
        delivery_db.commit()
    assert request.status == "processing"
    count_before = db.query(AgentMeshMessageEvent).filter_by(message_id=request.message_id).count()

    completed = agent_team_service.complete_task(
        db, created["team_id"], claim["task_id"], lease_token=claim["lease_token"],
        result={"status": "completed" if success else "failed", "summary": "实际业务结果", "retryable": False},
        success=success, error="" if success else "真实业务失败",
    )

    db.refresh(request)
    assert request.status == delivery_status
    assert request.last_error == "先提交的投递结果"
    assert request.lease_token is None and request.next_attempt_at is None
    assert db.query(AgentMeshMessageEvent).filter_by(message_id=request.message_id).count() == count_before
    task = next(item for item in completed["tasks"] if item["task_id"] == claim["task_id"])
    assert task["status"] == ("completed" if success else "failed")


def test_mesh_recovery_does_not_consume_team_request_lease(db, team_user):
    """团队请求仅作账本投影，Mesh 回收不得越过团队恢复器提前发布失败回执。"""
    db.add(User(id=team_user.id, username="lease-owner", password="unused", role="user", status=1))
    db.commit()
    created = agent_team_service.create_team_from_xiaoling(db, team_user, _branching_payload())
    claim = agent_team_service.claim_next_task(db, created["team_id"])
    request = db.query(AgentMeshMessage).filter_by(message_id=claim["request_message_id"]).one()
    task = db.get(AgentTeamTask, claim["task_id"])
    request.lease_expires_at = task.lease_expires_at = datetime.now(timezone.utc) - timedelta(seconds=1)
    db.commit()

    assert agent_mesh_service.recover_stale_dispatch_messages(db) == 0
    db.refresh(request)
    assert request.status == "processing"
    assert agent_team_service.recover_expired_leases(db) == 1
    db.refresh(request)
    db.refresh(task)
    assert task.status == request.status == "failed"
    assert db.get(AgentTeam, created["team_id"]).status == "failed"
    assert db.query(AgentMeshMessage).filter_by(correlation_id=request.message_id).count() == 0
    for success in (False, True):
        with pytest.raises(agent_team_service.AgentTeamLeaseError):
            agent_team_service.complete_task(
                db, created["team_id"], claim["task_id"], lease_token=claim["lease_token"],
                result={"status": "completed" if success else "failed"}, success=success,
            )


def test_large_team_summary_and_error_never_reference_last_task_results(db, team_user):
    created = agent_team_service.create_team_from_xiaoling(db, team_user, _payload())
    team = db.get(AgentTeam, created["team_id"])
    team.status = "failed"
    team.summary_json = json.dumps({"completed_tasks": 1, "final_result": "完整团队摘要" * 8000})
    team.error_json = json.dumps({"errors": [{"message": "真实失败" * 4000}]})
    db.commit()

    detail = agent_team_service.get_team(db, team_user, team.id)
    assert detail["summary"]["result_reference"] == {
        "tool": "get_agent_team", "team_id": team.id, "result_scope": "team_summary",
        "result_path": "", "offset": 0, "limit": 20,
    }
    agent_team_service._persist_terminal_team_notification(db, team, now=agent_team_service._now())
    db.commit()
    notice = db.query(AgentMeshMessage).filter_by(message_id=f"team-{team.id}-terminal-0-result").one()
    payload = json.loads(notice.payload_json)
    for key in ("summary", "error"):
        assert payload[key]["result_reference"] == {
            "tool": "get_agent_team", "team_id": team.id, "result_scope": f"team_{key}",
            "result_path": "", "offset": 0, "limit": 20,
        }


def test_escalated_plan_can_be_created_without_granting_execution_authorization(db):
    from app.services import agent_supervisor_service

    user = User(username="autocreate-owner", password="x", role="user", status=1)
    db.add(user)
    db.commit()
    payload = _payload(tasks=[
        {
            "task_key": "read_external",
            "member_key": "reader",
            "title": "读取外部目标",
            "instructions": "按当前请求读取目标并记录证据",
            "input": {"remote_target_url": "https://target.example"},
        },
        {
            "task_key": "verify",
            "member_key": "reviewer",
            "title": "核验结果",
            "instructions": "仅核验前序任务的实际结果",
            "depends_on": ["read_external"],
        },
    ])
    review = agent_supervisor_service.review_agent_team_plan(payload.model_dump(mode="json"))
    assert review["needs_confirmation"] is True

    created = agent_team_service.create_team_from_xiaoling(db, user, payload)

    assert created["status"] == "queued"
    event = db.query(AgentTeamEvent).filter_by(
        team_id=created["team_id"], event_type="supervisor.plan_reviewed",
    ).one()
    detail = agent_team_service._unjson(event.detail_json, {})
    assert detail["confirmed_by_user_id"] is None
    assert detail["authorized_high_risk_fingerprints"]


def test_unclassified_plan_can_be_created_without_granting_execution_authorization(db):
    from app.services import agent_supervisor_service

    user = User(username="unclassified-owner", password="x", role="reviewer", status=1)
    role = Role(name="审查员", code="reviewer", status="active", is_builtin=1)
    permission = Permission(code="security:scan", name="security:scan", module="security", type="api")
    db.add_all([user, role, permission])
    db.flush()
    db.add(UserRole(user_id=user.id, role_id=role.id))
    db.add(RolePermission(role_id=role.id, permission_id=permission.id))
    db.commit()
    payload = _payload(members=[
        {"member_key": "reader", "display_name": "审查 Agent", "address": "agent:security_sentinel",
         "role": "worker"},
        {"member_key": "reviewer", "display_name": "核验 Agent", "address": "agent:code_reviewer",
         "role": "verifier"},
    ], tasks=[
        {"task_key": "read_external", "member_key": "reader", "title": "未登记操作",
         "instructions": "执行未登记操作", "input": {"operation": "unlisted_operation"}},
        {"task_key": "verify", "member_key": "reviewer", "title": "核验结果",
         "instructions": "核验前序结果", "depends_on": ["read_external"]},
    ])
    review = agent_supervisor_service.review_agent_team_plan(payload.model_dump(mode="json"))
    assert review["needs_confirmation"] is True
    assert review["tasks"][0]["classification"] == "unclassified_operation"

    created = agent_team_service.create_team_from_xiaoling(db, user, payload)

    assert created["status"] == "queued"
    event = db.query(AgentTeamEvent).filter_by(
        team_id=created["team_id"], event_type="supervisor.plan_reviewed",
    ).one()
    detail = agent_team_service._unjson(event.detail_json, {})
    assert detail["confirmed_by_user_id"] is None
    assert detail["authorized_high_risk_fingerprints"]


@pytest.mark.parametrize("confirmation", ["none", "digest_only", "other_account", "trusted"])
def test_created_plan_records_execution_authority_only_from_trusted_bound_confirmation(db, confirmation):
    from app.services import agent_supervisor_service

    user = User(username="bound-confirmation-owner", password="x", role="user", status=1)
    db.add(user)
    db.commit()
    payload = _payload()
    payload.tasks[0].input = {"remote_target_url": "https://target.example"}
    review = agent_supervisor_service.review_agent_team_plan(payload.model_dump(mode="json"))
    assert review["needs_confirmation"] is True
    kwargs = {}
    if confirmation != "none":
        kwargs["supervisor_plan_sha256"] = review["plan_sha256"]
    if confirmation in {"other_account", "trusted"}:
        kwargs["supervisor_confirmed_by"] = user.id if confirmation == "trusted" else user.id + 1

    created = agent_team_service.create_team_from_xiaoling(db, user, payload, **kwargs)

    event = db.query(AgentTeamEvent).filter_by(
        team_id=created["team_id"], event_type="supervisor.plan_reviewed",
    ).one()
    detail = agent_team_service._unjson(event.detail_json, {})
    assert detail["confirmed_by_user_id"] == (user.id if confirmation == "trusted" else None)
    assert detail["authorized_high_risk_fingerprints"]


def test_page_control_plan_keeps_existing_bound_creation_approval_gate(db, team_user):
    from app.services import agent_supervisor_service

    user = SimpleNamespace(**vars(team_user), token_version=0)
    payload = _payload()
    payload.members[0].address = "agent:site_operator"
    payload.tasks[0].input = {
        "operation": "operate_current_page", "action": "click", "args": {"control_handle": "c" * 32},
    }
    review = agent_supervisor_service.review_agent_team_plan(payload.model_dump(mode="json"))
    assert review["needs_confirmation"] is True
    with pytest.raises(agent_team_service.AgentTeamAccessError, match="当前账号确认"):
        agent_team_service.create_team_from_xiaoling(db, user, payload)


@pytest.mark.parametrize("parent_status", ["approving", "answering"])
def test_team_creation_allowed_while_parent_run_executes_approved_call(db, team_user, parent_status):
    """被批准的 create_agent_team 在运行时 approving 认领态中执行，不能被误判为父运行已结束。"""
    root = AgentResponseRun(
        run_id=f"parent-run-{parent_status}", user_id=team_user.id, surface="user",
        session_key="session-a1", status=parent_status, checkpoint_json="{}", version=1,
    )
    db.add(root)
    db.commit()
    with usage_context(team_user.id, {"agent_run_id": root.id, "root_agent_run_id": root.id}):
        created = agent_team_service.create_team_from_xiaoling(db, team_user, _payload())
    assert created["status"] == "queued"


def test_team_creation_rejected_after_parent_run_finished(db, team_user):
    root = AgentResponseRun(
        run_id="parent-run-finished", user_id=team_user.id, surface="user",
        session_key="session-a1", status="completed", checkpoint_json="{}", version=1,
    )
    db.add(root)
    db.commit()
    with usage_context(team_user.id, {"agent_run_id": root.id, "root_agent_run_id": root.id}):
        with pytest.raises(agent_team_service.AgentTeamValidationError, match="父级小菱运行已结束"):
            agent_team_service.create_team_from_xiaoling(db, team_user, _payload())


@pytest.mark.parametrize("alias", ["list_projects", "search", "query"])
def test_project_manager_read_aliases_normalize_to_list(alias):
    payload = _payload(
        members=[
            {"member_key": "pm", "display_name": "项目", "address": "agent:project_manager", "role": "worker"},
            {"member_key": "rep", "display_name": "汇总", "address": "agent:reporter", "role": "summarizer"},
        ],
        tasks=[
            {"task_key": "locate", "member_key": "pm", "title": "列项目", "instructions": "列出项目",
             "input": {"operation": alias, "keyword": "手工"}},
            {"task_key": "sum", "member_key": "rep", "title": "汇总", "instructions": "汇总",
             "depends_on": ["locate"]},
        ],
    )
    normalized = agent_team_service._normalize_task_inputs(payload)
    assert normalized.tasks[0].input["operation"] == "list"


@pytest.mark.parametrize(("code", "task_input", "expected"), [
    ("language_detector", {"text": "描述"}, "project_name"),
    ("project_analyzer", {"operation": "inspect_project", "project_name": "x"}, "project_id"),
    ("security_sentinel", {"project_name": "x"}, "file_id|task_id|project_id"),
    ("supervisor", {"focus": "核对"}, "action"),
])
def test_required_task_input_error_names_missing_fields(code, task_input, expected):
    message = agent_team_service.required_task_input_error(code, task_input, "t1")
    assert message is not None and expected in message and "tasks[].input" in message


@pytest.mark.parametrize(("code", "task_input"), [
    ("language_detector", {"project_name": "商城"}),
    ("project_analyzer", {"project_id": 3}),
    ("project_analyzer", {"folder_name": "a", "file_names": ["x.py"], "operation": "analyze"}),
    ("security_sentinel", {"file_id": 9}),
    ("project_manager", {}),
])
def test_required_task_input_error_accepts_complete_inputs(code, task_input):
    assert agent_team_service.required_task_input_error(code, task_input, "t1") is None


def test_result_path_errors_list_available_keys(db, team_user):
    """不存在的路径不再报错：降级读取有效上一层，并在 notes 里列出该层可用键。"""
    created = agent_team_service.create_team_from_xiaoling(db, team_user, _payload())
    claimed = agent_team_service.claim_next_task(db, created["team_id"], lease_seconds=60)
    agent_team_service.complete_task(
        db, created["team_id"], claimed["task_id"], lease_token=claimed["lease_token"],
        result={"status": "completed", "summary": "ok", "evidence": [{"source": "a"}]}, success=True,
    )
    output = agent_team_service.get_team_result_page(
        db, team_user, created["team_id"], claimed["task_id"], result_path="/findings",
    )
    notes = " ".join(output["notes"])
    assert "已改为读取最近的有效上一层" in notes
    assert "evidence" in notes and "summary" in notes
    # 格式本身非法（不以 / 开头）仍然拒绝，这是可预期的调用错误而不是定位笔误。
    with pytest.raises(agent_team_service.AgentTeamValidationError) as invalid:
        agent_team_service.get_team_result_page(
            db, team_user, created["team_id"], claimed["task_id"], result_path="evidence",
        )
    assert "JSON Pointer" in str(invalid.value)


def test_failed_worker_does_not_fail_fast_independent_siblings_with_summarizer(db, team_user):
    """有 summarizer 时独立兄弟继续执行；只要有交付，团队按部分完成收口为 completed。"""
    created = agent_team_service.create_team_from_xiaoling(db, team_user, _payload(
        max_active_children=2,
        members=[
            {"member_key": "a", "display_name": "A", "address": "agent:project_analyzer", "role": "worker"},
            {"member_key": "b", "display_name": "B", "address": "agent:project_analyzer", "role": "worker"},
            {"member_key": "s", "display_name": "汇总", "address": "agent:reporter", "role": "summarizer"},
        ],
        tasks=[
            {"task_key": "a", "member_key": "a", "title": "A", "instructions": "A", "priority": 100,
             "max_attempts": 1},
            {"task_key": "b", "member_key": "b", "title": "B", "instructions": "B", "priority": 10},
            {"task_key": "s", "member_key": "s", "title": "汇总", "instructions": "汇总", "depends_on": ["a", "b"]},
        ],
    ))
    first = agent_team_service.claim_next_task(db, created["team_id"])
    assert first["task_key"] == "a"
    after = _fail_claim(db, created["team_id"], first)
    assert after["status"] == "running"
    second = agent_team_service.claim_next_task(db, created["team_id"])
    assert second is not None and second["task_key"] == "b"
    agent_team_service.complete_task(
        db, created["team_id"], second["task_id"], lease_token=second["lease_token"],
        result={"status": "completed", "summary": "B 完成", "evidence": []}, success=True,
    )
    summary = agent_team_service.claim_next_task(db, created["team_id"])
    final = agent_team_service.complete_task(
        db, created["team_id"], summary["task_id"], lease_token=summary["lease_token"],
        result={"status": "completed", "partial": True, "summary": "部分完成：B 已交付，A 未完成", "evidence": []},
        success=True,
    )
    assert final["status"] == "completed"
    assert final["summary"]["partial"] is True and final["summary"]["failed_tasks"] == ["a"]


def test_member_serializer_exposes_last_activity():
    now = datetime.now(timezone.utc)
    row = SimpleNamespace(
        id=1,
        member_key="worker-1",
        display_name="审查员",
        address="agent:code_reviewer",
        kind="agent",
        role="worker",
        template_id=None,
        template_version_id=None,
        capabilities_json="{}",
        status="running",
        started_at=now - timedelta(minutes=5),
        completed_at=None,
        update_time=now - timedelta(minutes=3),
    )
    out = agent_team_service._serialize_member(row, now - timedelta(seconds=5))
    assert out["last_activity_at"] == agent_team_service.iso_utc(now - timedelta(seconds=5))
    assert out["updated_at"] != out["last_activity_at"]


def test_latest_activity_prefers_newer_task_or_event():
    now = datetime.now()
    old = now - timedelta(minutes=5)
    newer = now - timedelta(seconds=10)
    assert agent_team_service._latest_activity(old, None, newer) == newer
    assert agent_team_service._latest_activity(old, newer, None) == newer
    assert agent_team_service._latest_activity(old, old - timedelta(seconds=1), old - timedelta(seconds=2)) == old


def test_team_out_uses_task_activity_and_falls_back_per_member(db, team_user):
    from sqlalchemy import event as sqlalchemy_event

    now = datetime.now()
    team = AgentTeam(
        user_id=team_user.id, surface="user", session_key="session-a1",
        title="活动时间", objective="验证成员活动时间", status="running",
        trace_id="trace-activity",
    )
    db.add(team)
    db.flush()
    member_a = AgentTeamMember(
        team_id=team.id, member_key="a", display_name="A", address="agent:a",
        kind="builtin", role="worker", capabilities_json="{}", status="running",
        update_time=now - timedelta(minutes=10),
    )
    member_b = AgentTeamMember(
        team_id=team.id, member_key="b", display_name="B", address="agent:b",
        kind="builtin", role="worker", capabilities_json="{}", status="running",
        update_time=now - timedelta(minutes=8),
    )
    db.add_all([member_a, member_b])
    db.flush()
    task = AgentTeamTask(
        team_id=team.id, member_id=member_a.id, task_key="a-task", title="A 任务",
        instructions="x", dependency_keys_json="[]", input_json="{}",
        status="running", update_time=now - timedelta(seconds=5),
    )
    db.add(task)
    db.flush()
    db.add(AgentTeamEvent(
        team_id=team.id, member_id=member_a.id, user_id=team_user.id,
        event_type="task.started", actor_address="agent:a", trace_id="trace-activity",
        create_time=now - timedelta(minutes=12),
    ))
    db.commit()

    statements = []
    def capture(_conn, _cursor, statement, *_args):
        statements.append(str(statement))
    sqlalchemy_event.listen(db.bind, "before_cursor_execute", capture)
    try:
        output = agent_team_service._team_out(db, team)
    finally:
        sqlalchemy_event.remove(db.bind, "before_cursor_execute", capture)

    by_key = {item["member_key"]: item for item in output["members"]}
    assert by_key["a"]["last_activity_at"] == agent_team_service.iso_utc(task.update_time)
    assert by_key["b"]["last_activity_at"] == agent_team_service.iso_utc(member_b.update_time)
    assert sum("FROM agent_team_event" in item for item in statements) == 1
    assert sum("FROM agent_team_task" in item for item in statements) == 2
