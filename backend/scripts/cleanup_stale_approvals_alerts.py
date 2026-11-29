#!/usr/bin/env python3
"""One-off cleanup for stale approvals and alert pile-up (dry-run by default)."""
from __future__ import annotations

import argparse
import json
from datetime import datetime, timedelta, timezone

from app.core.database import SessionLocal
from app.models.agent_governance import AgentAlert, ApprovalItem
from app.services import approval_service, audit_service, observability_service


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--apply", action="store_true", help="write changes; default is dry-run")
    parser.add_argument("--days", type=int, default=7)
    parser.add_argument("--read-alerts", action="store_true", help="mark all unread alerts read")
    parser.add_argument("--merge-duplicates", action="store_true", help="resolve older same-fingerprint alerts")
    parser.add_argument("--resolve-critical", action="store_true", help="resolve every open critical alert")
    args = parser.parse_args()
    cutoff = datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(days=max(1, args.days))
    with SessionLocal() as db:
        stale = db.query(ApprovalItem).filter(
            ApprovalItem.status == "pending", ApprovalItem.create_time < cutoff,
        ).all()
        unread = db.query(AgentAlert).filter(
            AgentAlert.status == "open", AgentAlert.read_at.is_(None),
        ).count()
        critical = db.query(AgentAlert).filter(
            AgentAlert.status == "open", AgentAlert.severity == "critical",
        ).all()
        duplicates = 0
        if args.merge_duplicates:
            groups = {}
            for row in db.query(AgentAlert).filter(
                AgentAlert.status == "open", AgentAlert.fingerprint.isnot(None),
            ).all():
                groups.setdefault(row.fingerprint, []).append(row)
            duplicates = sum(max(0, len(group) - 1) for group in groups.values())
        print({
            "dry_run": not args.apply,
            "stale_pending": len(stale),
            "unread_alerts": unread,
            "duplicate_alerts": duplicates,
            "read_alerts": bool(args.read_alerts),
            "merge_duplicates": bool(args.merge_duplicates),
            "resolve_critical": bool(args.resolve_critical),
            "open_critical": len(critical),
        })
        if not args.apply:
            return 0
        for item in stale:
            item.status = "rejected"
            item.decision = "deny"
            item.decision_reason = f"超过 {args.days} 天未处理，清理脚本自动过期；未执行任何操作"
            item.decided_at = datetime.now(timezone.utc).replace(tzinfo=None)
        if args.resolve_critical:
            now = datetime.now(timezone.utc).replace(tzinfo=None)
            for alert in critical:
                try:
                    detail = json.loads(alert.detail_json or "{}")
                except (TypeError, ValueError):
                    detail = {}
                detail["cleanup_reason"] = "管理员清理：critical 告警统一确认关闭"
                alert.status = "resolved"
                alert.read_at = now
                alert.resolved_at = now
                alert.detail_json = json.dumps(detail, ensure_ascii=False)
        if args.read_alerts:
            observability_service.read_all_alerts(
                db, type("Actor", (), {"id": 1, "username": "cleanup-script"})(),
                merge_duplicates=args.merge_duplicates,
            )
        elif args.merge_duplicates:
            groups = {}
            for row in db.query(AgentAlert).filter(
                AgentAlert.status == "open", AgentAlert.fingerprint.isnot(None),
            ).all():
                groups.setdefault(row.fingerprint, []).append(row)
            for group in groups.values():
                group.sort(key=lambda item: int(item.id), reverse=True)
                for duplicate in group[1:]:
                    duplicate.status = "resolved"
                    duplicate.resolved_at = datetime.now(timezone.utc).replace(tzinfo=None)
        db.commit()
        audit_service.log(
            db, None, "cleanup_stale_approvals_alerts", target_type="agent_governance",
            target_id=None,
            detail=f"rejected={len(stale)} read_alerts={args.read_alerts} merge={args.merge_duplicates} resolve_critical={len(critical) if args.resolve_critical else 0}",
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
