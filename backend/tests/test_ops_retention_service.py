from datetime import datetime, timedelta, timezone

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.core.database import Base
from app.models.admin_chat import OpsExecution
from app.models.agent_governance import AgentJob, AgentJobRun, ToolCallLog
from app.models.ai_call_log import AiCallLog
from app.services.ops_retention_service import (
    scrub_expired_ai_call_log_payloads,
    sweep_expired_agent_job_runs,
    sweep_expired_routine_ops_executions,
    sweep_expired_tool_call_logs,
)


def _make_db():
    engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False})
    Base.metadata.create_all(
        engine,
        tables=[
            OpsExecution.__table__,
            AiCallLog.__table__,
            ToolCallLog.__table__,
            AgentJob.__table__,
            AgentJobRun.__table__,
        ],
    )
    Session = sessionmaker(bind=engine)
    return Session()


def test_ops_retention_sweeper_only_purges_expired_terminal_routine_probes():
    db = _make_db()
    now = datetime.now(timezone.utc).replace(tzinfo=None)
    old = now - timedelta(days=20)
    recent = now - timedelta(days=3)

    rows = [
        OpsExecution(request_id="old_status_ok", action="status", risk_level="low", status="success", params_json="{}", started_at=old),
        OpsExecution(request_id="old_health_err", action="db_health", risk_level="low", status="failed", params_json="{}", started_at=old),
        OpsExecution(request_id="old_ssh_ok", action="ssh_login_events", risk_level="low", status="success", params_json="{}", started_at=old),
        OpsExecution(request_id="old_running", action="status", risk_level="low", status="running", params_json="{}", started_at=old),
        OpsExecution(request_id="recent_status", action="status", risk_level="low", status="success", params_json="{}", started_at=recent),
        OpsExecution(request_id="old_backup", action="backup_database", risk_level="high", status="success", params_json="{}", started_at=old),
        OpsExecution(request_id="old_restart", action="restart_service", risk_level="high", status="failed", params_json="{}", started_at=old),
        OpsExecution(request_id="old_rollback", action="rollback_application", risk_level="critical", status="success", params_json="{}", started_at=old),
    ]
    db.add_all(rows)
    db.commit()

    skipped = sweep_expired_routine_ops_executions(db, retention_days=0)
    assert skipped == {"purged": 0, "batches": 0, "skipped": 1}

    res = sweep_expired_routine_ops_executions(db, retention_days=14, batch_size=2, max_batches=5)
    assert res["purged"] == 3
    assert res["batches"] == 2
    assert res["skipped"] == 0

    remaining_ids = {r.request_id for r in db.query(OpsExecution).all()}
    assert remaining_ids == {
        "old_running",
        "recent_status",
        "old_backup",
        "old_restart",
        "old_rollback",
    }


def test_ai_call_tool_and_job_run_retention_policies():
    db = _make_db()
    now = datetime.now(timezone.utc).replace(tzinfo=None)
    old = now - timedelta(days=45)
    recent = now - timedelta(days=5)

    # 1. AiCallLog: rows & token totals MUST be preserved; only old prompt/response scrubbed
    ai_old = AiCallLog(
        user_id=1,
        model_name="deepseek-chat",
        prompt_tokens=100,
        completion_tokens=50,
        total_tokens=150,
        prompt="huge old prompt",
        response="huge old response",
        status="success",
        create_time=old,
    )
    ai_recent = AiCallLog(
        user_id=1,
        model_name="deepseek-chat",
        prompt_tokens=20,
        completion_tokens=10,
        total_tokens=30,
        prompt="recent prompt",
        response="recent response",
        status="success",
        create_time=recent,
    )
    db.add_all([ai_old, ai_recent])

    # 2. ToolCallLog: old unlinked terminal pruned; old linked (approval_id set) and recent kept
    t_old_free = ToolCallLog(
        agent_code="butler",
        tool_code="read",
        action="read_file",
        resource="src/a.py",
        status="success",
        risk_level="low",
        decision="allow",
        create_time=old,
    )
    t_old_approved = ToolCallLog(
        agent_code="butler",
        tool_code="ops",
        action="restart",
        resource="backend",
        status="success",
        risk_level="high",
        decision="allow",
        approval_id=77,
        create_time=old,
    )
    t_recent = ToolCallLog(
        agent_code="butler",
        tool_code="read",
        action="read_file",
        resource="src/b.py",
        status="success",
        risk_level="low",
        decision="allow",
        create_time=recent,
    )
    db.add_all([t_old_free, t_old_approved, t_recent])

    # 3. AgentJobRun: old terminal pruned; running and recent kept
    job = AgentJob(job_code="j1", job_type="cron", agent_code="butler", schedule="0 * * * *", status="enabled")
    db.add(job)
    db.flush()
    jr_old_done = AgentJobRun(job_id=job.id, status="success", create_time=old)
    jr_old_running = AgentJobRun(job_id=job.id, status="running", create_time=old)
    jr_recent_done = AgentJobRun(job_id=job.id, status="failed", create_time=recent)
    db.add_all([jr_old_done, jr_old_running, jr_recent_done])
    db.commit()

    ai_res = scrub_expired_ai_call_log_payloads(db, retention_days=30, batch_size=10, max_batches=5)
    assert ai_res["scrubbed"] == 1
    db.refresh(ai_old)
    db.refresh(ai_recent)
    assert ai_old.prompt is None and ai_old.response is None and ai_old.total_tokens == 150
    assert ai_recent.prompt == "recent prompt" and ai_recent.response == "recent response"

    tool_res = sweep_expired_tool_call_logs(db, retention_days=30, batch_size=10, max_batches=5)
    assert tool_res["purged"] == 1
    assert {r.resource for r in db.query(ToolCallLog).all()} == {"backend", "src/b.py"}

    job_res = sweep_expired_agent_job_runs(db, retention_days=30, batch_size=10, max_batches=5)
    assert job_res["purged"] == 1
    assert {(r.status, r.create_time >= recent - timedelta(seconds=1)) for r in db.query(AgentJobRun).all()} == {
        ("running", False),
        ("failed", True),
    }


def test_ops_retention_includes_secops_sensors_and_preserves_mutations():
    db = _make_db()
    now = datetime.now(timezone.utc).replace(tzinfo=None)
    old = now - timedelta(days=10)
    recent = now - timedelta(days=3)

    rows = [
        OpsExecution(request_id="old_flytrap_ok", action="flytrap_attack_events", risk_level="low", status="success", params_json="{}", started_at=old),
        OpsExecution(request_id="old_flytrap_fail", action="flytrap_attack_events", risk_level="low", status="failed", params_json="{}", started_at=old),
        OpsExecution(request_id="old_traffic", action="security_traffic_summary", risk_level="low", status="success", params_json="{}", started_at=old),
        OpsExecution(request_id="recent_flytrap", action="flytrap_attack_events", risk_level="low", status="success", params_json="{}", started_at=recent),
        OpsExecution(request_id="old_block_ip", action="security_block_apply_ip", risk_level="medium", status="success", params_json="{}", started_at=old),
        OpsExecution(request_id="old_backup_mut", action="backup_database", risk_level="high", status="success", params_json="{}", started_at=old),
    ]
    db.add_all(rows)
    db.commit()

    res = sweep_expired_routine_ops_executions(db, retention_days=7, batch_size=10, max_batches=5)
    assert res["purged"] == 3
    remaining = {r.request_id for r in db.query(OpsExecution).all()}
    assert remaining == {"recent_flytrap", "old_block_ip", "old_backup_mut"}
