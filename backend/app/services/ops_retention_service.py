"""宿主机高频只读巡检流水及可观测大表的分层安全留存清理服务。

策略边界：
- ops_execution：仅清理超过留存期的只读高频巡检类（ROUTINE_PROBE_ACTIONS）终态记录；
  所有变更与高危运维执行记录永久保留。
- ai_call_log：绝不删除任何行（完整保留 token 与计费审计统计），仅清空超期记录的 prompt / response 大文本载荷。
- tool_call_log：仅清理超期且无审批单关联（approval_id IS NULL）的终态流水。
- agent_job_run：仅清理超期的终态定时任务执行记录（保留 running 态）。
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Callable, Optional

from loguru import logger
from sqlalchemy import or_
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.database import SessionLocal
from app.models.admin_chat import OpsExecution
from app.models.agent_governance import AgentJobRun, ToolCallLog
from app.models.ai_call_log import AiCallLog

ROUTINE_PROBE_ACTIONS = frozenset({
    "status",
    "ssh_login_events",
    "flytrap_attack_events",
    "nginx_attack_events",
    "db_threat_signals",
    "certificate_status",
    "backup_audit",
    "db_health",
    "security_block_candidates",
    "security_block_status",
    "security_block_reconcile",
    "security_traffic_summary",
    "security_surface_audit",
    "security_decoy_status",
    "host_inventory",
    "ip_attribution",
    "security_ip_trace",
    "logs",
    "disk_usage",
})

_TERMINAL_STATES = ("success", "succeeded", "failed", "error")
_TOOL_TERMINAL_STATES = ("success", "succeeded", "failed", "error", "rejected")
_JOB_TERMINAL_STATES = ("success", "succeeded", "failed", "error", "cancelled", "completed")
_scheduler = None


def _run_chunked_model_action(
    db: Session,
    *,
    fetch_ids: Callable[[int], list[int]],
    apply_chunk: Callable[[list[int]], int],
    batch_size: int,
    max_batches: int,
) -> dict[str, int]:
    """按主键分批筛选并提交，避免大表清理锁表或长事务。"""
    limit = max(1, int(batch_size))
    cap = max(1, int(max_batches))
    affected = 0
    batches = 0
    for _ in range(cap):
        ids = fetch_ids(limit)
        if not ids:
            break
        changed = int(apply_chunk(ids) or 0)
        db.commit()
        affected += changed
        batches += 1
        if len(ids) < limit:
            break
    return {"purged": affected, "batches": batches, "skipped": 0}


def sweep_expired_routine_ops_executions(
    db: Session,
    *,
    retention_days: Optional[int] = None,
    batch_size: Optional[int] = None,
    max_batches: Optional[int] = None,
) -> dict[str, int]:
    """按主键小批量清理过期只读巡检记录，单批独立提交避免长时间锁表。"""
    days = int(settings.ops_routine_execution_retention_days if retention_days is None else retention_days)
    if days <= 0:
        return {"purged": 0, "batches": 0, "skipped": 1}
    limit = max(1, int(settings.ops_execution_retention_batch_size if batch_size is None else batch_size))
    cap = max(1, int(settings.ops_execution_retention_max_batches if max_batches is None else max_batches))
    cutoff = datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(days=days)
    return _run_chunked_model_action(
        db,
        fetch_ids=lambda lim: [
            int(row_id)
            for (row_id,) in (
                db.query(OpsExecution.id)
                .filter(
                    OpsExecution.action.in_(ROUTINE_PROBE_ACTIONS),
                    OpsExecution.status.in_(_TERMINAL_STATES),
                    OpsExecution.started_at < cutoff,
                )
                .order_by(OpsExecution.id.asc())
                .limit(lim)
                .all()
            )
        ],
        apply_chunk=lambda ids: db.query(OpsExecution).filter(OpsExecution.id.in_(ids)).delete(synchronize_session=False),
        batch_size=limit,
        max_batches=cap,
    )


def scrub_expired_ai_call_log_payloads(
    db: Session,
    *,
    retention_days: Optional[int] = None,
    batch_size: int = 200,
    max_batches: int = 10,
) -> dict[str, int]:
    """保留全部 AiCallLog 行与 token/计费字段，仅清空超期记录的 prompt/response 载荷。"""
    days = int(settings.ai_call_log_payload_retention_days if retention_days is None else retention_days)
    if days <= 0:
        return {"scrubbed": 0, "batches": 0, "skipped": 1}
    cutoff = datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(days=days)
    res = _run_chunked_model_action(
        db,
        fetch_ids=lambda lim: [
            int(row_id)
            for (row_id,) in (
                db.query(AiCallLog.id)
                .filter(
                    AiCallLog.create_time < cutoff,
                    or_(AiCallLog.prompt.isnot(None), AiCallLog.response.isnot(None)),
                )
                .order_by(AiCallLog.id.asc())
                .limit(lim)
                .all()
            )
        ],
        apply_chunk=lambda ids: (
            db.query(AiCallLog)
            .filter(AiCallLog.id.in_(ids))
            .update({AiCallLog.prompt: None, AiCallLog.response: None}, synchronize_session=False)
        ),
        batch_size=batch_size,
        max_batches=max_batches,
    )
    return {"scrubbed": res["purged"], "batches": res["batches"], "skipped": res["skipped"]}


def sweep_expired_tool_call_logs(
    db: Session,
    *,
    retention_days: Optional[int] = None,
    batch_size: int = 500,
    max_batches: int = 10,
) -> dict[str, int]:
    """清理超期且无审批单关联（approval_id IS NULL）的终态工具调用日志。"""
    days = int(settings.tool_call_log_retention_days if retention_days is None else retention_days)
    if days <= 0:
        return {"purged": 0, "batches": 0, "skipped": 1}
    cutoff = datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(days=days)
    return _run_chunked_model_action(
        db,
        fetch_ids=lambda lim: [
            int(row_id)
            for (row_id,) in (
                db.query(ToolCallLog.id)
                .filter(
                    ToolCallLog.create_time < cutoff,
                    ToolCallLog.approval_id.is_(None),
                    ToolCallLog.status.in_(_TOOL_TERMINAL_STATES),
                )
                .order_by(ToolCallLog.id.asc())
                .limit(lim)
                .all()
            )
        ],
        apply_chunk=lambda ids: db.query(ToolCallLog).filter(ToolCallLog.id.in_(ids)).delete(synchronize_session=False),
        batch_size=batch_size,
        max_batches=max_batches,
    )


def sweep_expired_agent_job_runs(
    db: Session,
    *,
    retention_days: Optional[int] = None,
    batch_size: int = 500,
    max_batches: int = 10,
) -> dict[str, int]:
    """清理超期的终态 Agent 调度执行流水（保留运行态记录）。"""
    days = int(settings.agent_job_run_retention_days if retention_days is None else retention_days)
    if days <= 0:
        return {"purged": 0, "batches": 0, "skipped": 1}
    cutoff = datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(days=days)
    return _run_chunked_model_action(
        db,
        fetch_ids=lambda lim: [
            int(row_id)
            for (row_id,) in (
                db.query(AgentJobRun.id)
                .filter(
                    AgentJobRun.create_time < cutoff,
                    AgentJobRun.status.in_(_JOB_TERMINAL_STATES),
                )
                .order_by(AgentJobRun.id.asc())
                .limit(lim)
                .all()
            )
        ],
        apply_chunk=lambda ids: db.query(AgentJobRun).filter(AgentJobRun.id.in_(ids)).delete(synchronize_session=False),
        batch_size=batch_size,
        max_batches=max_batches,
    )


def _sweep_once() -> None:
    stages: list[tuple[str, Callable[[Session], dict[str, int]]]] = [
        ("ops_execution", sweep_expired_routine_ops_executions),
        ("ai_call_log_payload", scrub_expired_ai_call_log_payloads),
        ("tool_call_log", sweep_expired_tool_call_logs),
        ("agent_job_run", sweep_expired_agent_job_runs),
    ]
    with SessionLocal() as db:
        for name, fn in stages:
            try:
                res = fn(db)
                if res.get("purged", 0) > 0 or res.get("scrubbed", 0) > 0:
                    logger.info("[ops-retention] stage={} result={}", name, res)
            except Exception:  # noqa: BLE001 - 单表异常回滚，不阻塞后续表清理
                db.rollback()
                logger.exception("[ops-retention] stage={} failed", name)


def start_ops_retention_sweeper() -> None:
    """启动每小时执行一次的宿主机高频巡检与遥测流水留存清理任务。"""
    global _scheduler
    if _scheduler is not None and _scheduler.running:
        return
    from apscheduler.schedulers.background import BackgroundScheduler

    _scheduler = BackgroundScheduler(timezone="UTC")
    _scheduler.add_job(
        _sweep_once,
        "interval",
        seconds=3600,
        id="ops-routine-execution-retention",
        max_instances=1,
        coalesce=True,
        next_run_time=datetime.now(timezone.utc) + timedelta(seconds=120),
    )
    _scheduler.start()
    logger.info(
        "[ops-retention] started ops_days={} batch={} max_batches={} ai_payload_days={} tool_days={} job_days={}",
        settings.ops_routine_execution_retention_days,
        settings.ops_execution_retention_batch_size,
        settings.ops_execution_retention_max_batches,
        settings.ai_call_log_payload_retention_days,
        settings.tool_call_log_retention_days,
        settings.agent_job_run_retention_days,
    )


def stop_ops_retention_sweeper() -> None:
    """停止运维流水清理调度器。"""
    global _scheduler
    if _scheduler is not None:
        _scheduler.shutdown(wait=False)
        _scheduler = None
