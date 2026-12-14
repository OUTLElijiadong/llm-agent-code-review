from datetime import datetime, timedelta, timezone

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.core.database import Base
from app.models.admin_chat import OpsExecution
from app.services.ops_retention_service import sweep_expired_routine_ops_executions


def _make_db():
    engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False})
    Base.metadata.create_all(engine, tables=[OpsExecution.__table__])
    Session = sessionmaker(bind=engine)
    return Session()


def test_ops_retention_sweeper_only_purges_expired_terminal_routine_probes():
    db = _make_db()
    now = datetime.now(timezone.utc).replace(tzinfo=None)
    old = now - timedelta(days=20)
    recent = now - timedelta(days=3)

    rows = [
        # Eligible for cleanup (old terminal routine probes)
        OpsExecution(request_id="old_status_ok", action="status", risk_level="low", status="success", params_json="{}", started_at=old),
        OpsExecution(request_id="old_health_err", action="db_health", risk_level="low", status="failed", params_json="{}", started_at=old),
        OpsExecution(request_id="old_ssh_ok", action="ssh_login_events", risk_level="low", status="success", params_json="{}", started_at=old),
        # Must keep: old but still running
        OpsExecution(request_id="old_running", action="status", risk_level="low", status="running", params_json="{}", started_at=old),
        # Must keep: recent (<14d) routine probe
        OpsExecution(request_id="recent_status", action="status", risk_level="low", status="success", params_json="{}", started_at=recent),
        # Must keep: old mutating/high-risk ops actions forever
        OpsExecution(request_id="old_backup", action="backup_database", risk_level="high", status="success", params_json="{}", started_at=old),
        OpsExecution(request_id="old_restart", action="restart_service", risk_level="high", status="failed", params_json="{}", started_at=old),
        OpsExecution(request_id="old_rollback", action="rollback_application", risk_level="critical", status="success", params_json="{}", started_at=old),
    ]
    db.add_all(rows)
    db.commit()

    # Retention disabled (0) skips cleanly
    skipped = sweep_expired_routine_ops_executions(db, retention_days=0)
    assert skipped == {"purged": 0, "batches": 0, "skipped": 1}

    # Enabled with small batch size=2 iterates multiple chunks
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
