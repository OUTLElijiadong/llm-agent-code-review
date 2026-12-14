"""宿主机高频只读巡检流水（ops_execution）的安全分批清理服务。

仅清理超过留存期且属于只读高频巡检类（ROUTINE_PROBE_ACTIONS）的终态记录；
所有变更类与高危运维操作（backup_database、rollback_application、restart_service 等）永久保留。
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Optional

from loguru import logger
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.database import SessionLocal
from app.models.admin_chat import OpsExecution

ROUTINE_PROBE_ACTIONS = frozenset({
    "status",
    "ssh_login_events",
    "nginx_attack_events",
    "db_threat_signals",
    "certificate_status",
    "backup_audit",
    "db_health",
    "security_block_candidates",
    "security_block_status",
    "security_block_reconcile",
    "logs",
    "disk_usage",
})

_TERMINAL_STATES = ("success", "succeeded", "failed", "error")
_scheduler = None


def sweep_expired_routine_ops_executions(
    db: Session,
    *,
    retention_days: Optional[int] = None,
    batch_size: Optional[int] = None,
    max_batches: int = 10,
) -> dict[str, int]:
    """按主键小批量清理过期只读巡检记录，单批独立提交避免长时间锁表。"""
    days = int(settings.ops_routine_execution_retention_days if retention_days is None else retention_days)
    limit = max(1, int(settings.ops_execution_retention_batch_size if batch_size is None else batch_size))
    batches_cap = max(1, int(max_batches))
    if days <= 0:
        return {"purged": 0, "batches": 0, "skipped": 1}

    cutoff = datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(days=days)
    total_purged = 0
    batches = 0

    for _ in range(batches_cap):
        ids = [
            int(row_id)
            for (row_id,) in (
                db.query(OpsExecution.id)
                .filter(
                    OpsExecution.action.in_(ROUTINE_PROBE_ACTIONS),
                    OpsExecution.status.in_(_TERMINAL_STATES),
                    OpsExecution.started_at < cutoff,
                )
                .order_by(OpsExecution.id.asc())
                .limit(limit)
                .all()
            )
        ]
        if not ids:
            break
        deleted = (
            db.query(OpsExecution)
            .filter(OpsExecution.id.in_(ids))
            .delete(synchronize_session=False)
        )
        db.commit()
        total_purged += int(deleted or 0)
        batches += 1
        if len(ids) < limit:
            break

    return {"purged": total_purged, "batches": batches, "skipped": 0}


def _sweep_once() -> None:
    with SessionLocal() as db:
        try:
            res = sweep_expired_routine_ops_executions(db)
            if res.get("purged", 0) > 0:
                logger.info("[ops-retention] sweep result={}", res)
        except Exception:  # noqa: BLE001 - 单轮异常不影响主服务运行
            db.rollback()
            logger.exception("[ops-retention] sweep failed")


def start_ops_retention_sweeper() -> None:
    """启动每小时执行一次的宿主机高频巡检流水留存清理任务。"""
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
        "[ops-retention] started retention_days={} batch={} interval=3600s",
        settings.ops_routine_execution_retention_days,
        settings.ops_execution_retention_batch_size,
    )


def stop_ops_retention_sweeper() -> None:
    """停止运维流水清理调度器。"""
    global _scheduler
    if _scheduler is not None:
        _scheduler.shutdown(wait=False)
        _scheduler = None
