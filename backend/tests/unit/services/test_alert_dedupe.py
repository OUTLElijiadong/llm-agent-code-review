"""巡检告警稳定指纹与去重。"""
from datetime import datetime, timedelta, timezone

from app.models.agent_governance import AgentAlert
from app.services import observability_service, secops_service


def test_same_fingerprint_updates_without_new_row_or_unread(db):
    first = observability_service.create_alert(
        db, alert_type="secops.patrol", severity="critical", title="发现 2 个异常",
        detail={"count": 2}, category="security", source="secops_patrol",
        user_id=1, read_at=datetime(2026, 1, 1), fingerprint="secops:fixed",
    )
    second = observability_service.create_alert(
        db, alert_type="secops.patrol", severity="critical", title="发现 5 个异常",
        detail={"count": 5}, category="security", source="secops_patrol",
        user_id=1, fingerprint="secops:fixed",
    )
    assert first.id == second.id
    assert second.read_at == datetime(2026, 1, 1)
    assert db.query(AgentAlert).filter_by(fingerprint="secops:fixed").count() == 1
    assert second.detail_json is not None and '"occurrences": 2' in second.detail_json


def test_severity_upgrade_creates_new_alert_and_resolves_old(db):
    first = observability_service.create_alert(
        db, alert_type="secops.patrol", severity="high", title="high",
        category="security", fingerprint="secops:upgrade",
    )
    second = observability_service.create_alert(
        db, alert_type="secops.patrol", severity="critical", title="critical",
        category="security", fingerprint="secops:upgrade",
    )
    db.refresh(first)
    assert first.id != second.id
    assert first.status == "resolved"
    assert second.status == "open"


def test_patrol_fingerprint_is_stable_across_source_changes():
    assert secops_service._patrol_fingerprint("critical") == secops_service._patrol_fingerprint("critical")
    assert secops_service._patrol_fingerprint("critical") != secops_service._patrol_fingerprint("high")


def test_patrol_alert_is_auto_confirmed_without_unread(db):
    digest = {"window_hours": 24, "sources": [{"ip": "1.2.3.4"}], "totals": {"sources": 1, "critical": 1, "high": 0}, "sensors": []}
    for _ in range(2):
        secops_service._auto_confirm_patrol_alert(
            db, "critical", "发现 1 个异常", {"top": [{"ip": "1.2.3.4"}]},
        )
    rows = db.query(AgentAlert).filter_by(fingerprint=secops_service._patrol_fingerprint("critical")).all()
    assert len(rows) == 1
    assert rows[0].status == "resolved"
    assert rows[0].read_at is not None
    assert '"occurrences": 2' in rows[0].detail_json
    assert '"auto_confirmed": "小菱自动确认"' in rows[0].detail_json


def test_read_all_only_touches_visible_unread_and_merges_duplicates(db):
    from types import SimpleNamespace

    db.add_all([
        AgentAlert(alert_type="secops.patrol", severity="critical", status="open", title="a", user_id=1),
        AgentAlert(alert_type="secops.patrol", severity="high", status="open", title="b", user_id=1),
        AgentAlert(alert_type="secops.patrol", severity="critical", status="open", title="other", user_id=2),
    ])
    db.commit()
    duplicate_a = AgentAlert(
        alert_type="secops.patrol", severity="critical", status="open", title="dup-a",
        user_id=1, fingerprint="dup",
    )
    duplicate_b = AgentAlert(
        alert_type="secops.patrol", severity="critical", status="open", title="dup-b",
        user_id=1, fingerprint="dup",
    )
    db.add_all([duplicate_a, duplicate_b])
    db.commit()

    result = observability_service.read_all_alerts(
        db, SimpleNamespace(id=1, username="admin"), merge_duplicates=True,
    )
    assert result["read"] == 4
    assert result["merged"] == 1
    assert db.query(AgentAlert).filter(AgentAlert.user_id == 1, AgentAlert.read_at.is_(None)).count() == 0
    assert db.query(AgentAlert).filter(AgentAlert.user_id == 2, AgentAlert.read_at.is_(None)).count() == 1
    assert db.get(AgentAlert, duplicate_b.id).status == "open"
    assert db.get(AgentAlert, duplicate_a.id).status == "resolved"


def test_read_all_respects_unread_visibility_for_second_admin(db):
    from types import SimpleNamespace

    db.add_all([
        AgentAlert(alert_type="secops.patrol", severity="critical", status="open", title="super-only",
                   user_id=2, source="security_monitor", category="security"),
        AgentAlert(alert_type="ops", severity="warning", status="open", title="normal", user_id=2),
        AgentAlert(alert_type="ops", severity="warning", status="open", title="null-owner", user_id=None),
    ])
    db.commit()
    result = observability_service.read_all_alerts(db, SimpleNamespace(id=2, username="second-admin"))
    assert result["read"] == 1
    assert db.query(AgentAlert).filter_by(title="super-only").one().read_at is None
    assert db.query(AgentAlert).filter_by(title="normal").one().read_at is not None
    assert db.query(AgentAlert).filter_by(title="null-owner").one().read_at is None


def test_super_admin_read_all_excludes_null_owner(db, monkeypatch):
    from types import SimpleNamespace
    from app.services import rbac_service
    monkeypatch.setattr(rbac_service, "is_super_admin_user", lambda *args: True)

    db.add(AgentAlert(
        alert_type="secops.patrol", severity="critical", status="open",
        title="null-patrol", user_id=None, source="secops_patrol", category="security",
    ))
    db.commit()
    result = observability_service.read_all_alerts(db, SimpleNamespace(id=1, username="super"))
    assert result["read"] == 0
    assert db.query(AgentAlert).filter_by(title="null-patrol").one().read_at is None


def test_resolve_critical_handles_null_owner(db):
    db.add(AgentAlert(
        alert_type="secops.patrol", severity="critical", status="open",
        title="null-critical", user_id=None,
    ))
    db.commit()
    assert observability_service.resolve_critical_alerts(db) == 1
    row = db.query(AgentAlert).filter_by(title="null-critical").one()
    assert row.status == "resolved"
    assert row.read_at is not None
    assert "cleanup_reason" in (row.detail_json or "")


def test_super_read_all_does_not_touch_other_admin_owner(db, monkeypatch):
    from types import SimpleNamespace
    from app.services import rbac_service
    monkeypatch.setattr(rbac_service, "is_super_admin_user", lambda *args: True)
    db.add(AgentAlert(alert_type="ops", severity="high", status="open", title="other-admin", user_id=5))
    db.commit()
    observability_service.read_all_alerts(db, SimpleNamespace(id=1, username="super"))
    assert db.query(AgentAlert).filter_by(title="other-admin").one().read_at is None


def test_scheduled_security_monitor_is_auto_confirmed_but_login_is_not(db, monkeypatch):
    from app.services import security_monitor_service

    notified = []
    monkeypatch.setattr(security_monitor_service, "_maybe_notify", lambda *args, **kwargs: notified.append(1))
    created = []
    security_monitor_service._record_alert(
        db, created, category="optimization", severity="warning", fingerprint="opt:disk",
        title="磁盘使用率过高：90%", source="scheduler",
    )
    security_monitor_service._record_alert(
        db, created, category="login", severity="critical", fingerprint="login:1.2.3.4",
        title="非白名单 SSH 登录成功", source="scheduler",
    )
    disk = db.query(AgentAlert).filter_by(fingerprint="opt:disk").one()
    login = db.query(AgentAlert).filter_by(fingerprint="login:1.2.3.4").one()
    assert disk.status == "resolved" and disk.read_at is not None
    assert '"auto_confirmed": "小菱自动确认"' in disk.detail_json
    assert login.status == "open" and login.read_at is None
    assert len(notified) == 1


def test_patrol_auto_block_still_writes_audit(db, monkeypatch):
    from app.models.audit_log import AuditLog
    from app.services import secops_service

    monkeypatch.setattr(secops_service.settings, "secops_auto_block_enabled", True)
    monkeypatch.setattr(secops_service, "threat_digest", lambda *args, **kwargs: {
        "window_hours": 24, "sources": [{"ip": "1.2.3.4"}],
        "totals": {"sources": 1, "critical": 1, "high": 0}, "sensors": [],
    })
    monkeypatch.setattr(secops_service, "block_candidates", lambda *args, **kwargs: {
        "candidates": [{"candidate_id": "a" * 32}],
    })
    monkeypatch.setattr(secops_service, "apply_anomaly_candidates", lambda *args, **kwargs: {
        "blocked": ["1.2.3.4"], "errors": [],
    })
    secops_service.patrol_once(db)
    assert db.query(AuditLog).filter_by(action="secops.patrol").count() >= 1


def test_optimization_auto_confirm_keeps_one_row_and_respects_manual(db, monkeypatch):
    from app.services import security_monitor_service
    monkeypatch.setattr(security_monitor_service, "_maybe_notify", lambda *args, **kwargs: None)
    created = []
    for _ in range(3):
        security_monitor_service._record_alert(
            db, created, category="optimization", severity="warning",
            fingerprint="opt:disk", title="磁盘使用率过高：90%", source="scheduler",
        )
    rows = db.query(AgentAlert).filter_by(fingerprint="opt:disk").all()
    assert len(rows) == 1
    assert rows[0].status == "resolved"
    assert rows[0].read_at is not None
    assert '"occurrences": 3' in rows[0].detail_json

    rows[0].resolved_by = 1
    db.commit()
    security_monitor_service._record_alert(
        db, created, category="optimization", severity="warning",
        fingerprint="opt:disk", title="磁盘使用率过高：91%", source="scheduler",
    )
    rows = db.query(AgentAlert).filter_by(fingerprint="opt:disk").order_by(AgentAlert.id).all()
    assert len(rows) == 2
    assert rows[-1].status == "open"


def test_mark_all_alerts_read_includes_null_owner(db):
    from types import SimpleNamespace
    db.add(AgentAlert(alert_type="ops_health", severity="warning", status="open", title="ops-null", user_id=None))
    db.commit()
    assert observability_service.mark_all_alerts_read(db, SimpleNamespace(id=1, username="cleanup")) == 1
    assert db.query(AgentAlert).filter_by(title="ops-null").one().read_at is not None
