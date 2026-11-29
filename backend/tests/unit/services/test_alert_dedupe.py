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


def test_patrol_fingerprint_ignores_changing_counts_but_tracks_source_set():
    base = {"sources": [{"ip": "1.2.3.4"}, {"ip": "5.6.7.8"}]}
    changed = {"sources": [{"ip": "5.6.7.8"}, {"ip": "1.2.3.4"}, {"ip": "9.9.9.9"}]}
    assert secops_service._patrol_fingerprint(base, "critical") == secops_service._patrol_fingerprint(base, "critical")
    assert secops_service._patrol_fingerprint(base, "critical") != secops_service._patrol_fingerprint(changed, "critical")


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
