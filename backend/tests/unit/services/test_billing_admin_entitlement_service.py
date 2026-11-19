from datetime import datetime, timedelta

import pytest

from app.models.billing_admin_entitlement import (
    BillingAdminEntitlementEvent,
    BillingAdminEntitlementGrant,
    BillingTokenQuotaUsage,
)
from app.models.billing_ledger import BillingReservation
from app.models.enterprise_org import Enterprise, EnterpriseMember
from app.models.user import User
from app.services import billing_admin_entitlement_service as service
from app.services import billing_checkout_service, billing_entitlement_service, billing_ledger_service as ledger
from app.services.billing_ledger_service import BillingProviderIdentity, quote_milli

NOW = datetime(2026, 11, 1, 0, 0)


def _target(db, username="grant-target"):
    row = User(username=username, password="x", role="user", status=1)
    db.add(row)
    db.flush()
    return row


def _historical_grant(db, target, *, key, tokens, starts_at=NOW, company=None, seats=None):
    row = BillingAdminEntitlementGrant(
        grant_key=key, target_user_id=target.id, product="enterprise" if company else "reviewer",
        scope_type="enterprise" if company else "user", scope_id=company.id if company else target.id,
        enterprise_id=company.id if company else None, enterprise_name=company.name if company else None,
        monthly_token_cap=tokens, seats=seats, starts_at=starts_at, ends_at=starts_at + timedelta(days=30),
        status="active", granted_by=1, reason="历史赠予", created_at=starts_at,
    )
    db.add(row)
    db.flush()
    db.add(BillingAdminEntitlementEvent(grant_id=row.id, actor_id=1, target_user_id=target.id,
                                        action="grant", reason="历史赠予", created_at=starts_at))
    return row


def test_only_platform_super_admin_can_revoke_historical_grant(db, monkeypatch):
    target = _target(db)
    row = _historical_grant(db, target, key="legacy-reviewer", tokens=10_000)
    monkeypatch.setattr(service.rbac_service, "is_super_admin_user", lambda _db, _actor_id: False)

    with pytest.raises(ledger.BillingError, match="只有平台最高管理员"):
        service.revoke_entitlement(db, actor_id=2, grant_id=row.id, reason="测试撤销", now=NOW)
    assert row.status == "active"


def test_historical_reviewer_grant_remains_effective_until_revoked(db, monkeypatch):
    target = _target(db)
    monkeypatch.setattr(service.rbac_service, "is_super_admin_user", lambda _db, actor_id: actor_id == 1)
    monkeypatch.setattr(billing_entitlement_service, "sync_reviewer_role", lambda *_args, **_kwargs: None)

    row = _historical_grant(db, target, key="legacy-reviewer", tokens=10_000)
    db.commit()
    assert billing_entitlement_service.has_reviewer_entitlement(db, target.id, now=NOW)
    assert service.effective_token_cap(db, "user", target.id, now=NOW) == 10_000

    service.revoke_entitlement(db, actor_id=1, grant_id=row.id, reason="测试撤销", now=NOW + timedelta(days=1))
    db.commit()
    assert not billing_entitlement_service.has_reviewer_entitlement(db, target.id, now=NOW + timedelta(days=1))
    assert [event.action for event in db.query(BillingAdminEntitlementEvent).filter_by(grant_id=row.id)
            .order_by(BillingAdminEntitlementEvent.id)] == ["grant", "revoke"]


def test_historical_enterprise_grants_still_merge_caps_and_seats_by_max(db):
    target = _target(db, "enterprise-grant-target")
    company = Enterprise(name="历史赠予企业", owner_id=target.id, seat_limit=10, status="active")
    db.add(company)
    db.flush()
    first = _historical_grant(db, target, key="legacy-company-first", tokens=10_000, company=company, seats=5)
    company.created_by_admin_grant_id = first.id
    db.add(EnterpriseMember(enterprise_id=company.id, user_id=target.id, role="owner", status="active"))
    second = _historical_grant(db, target, key="legacy-company-second", tokens=20_000, company=company, seats=10,
                               starts_at=NOW + timedelta(days=1))
    db.commit()

    assert company.paid_order_id is None
    assert billing_checkout_service.enterprise_subscription_status(db, company.id, now=NOW) == "active"
    assert service.effective_enterprise_seats(db, company.id, now=NOW) == 5
    assert second.enterprise_id == company.id
    assert service.effective_token_cap(db, "enterprise", company.id, now=NOW + timedelta(days=1)) == 20_000
    assert service.effective_enterprise_seats(db, company.id, now=NOW + timedelta(days=1)) == 10


def test_existing_grant_preserves_usage_recorded_before_it_started(db):
    target = _target(db, "midmonth-grant-target")
    wallet = ledger.get_or_create_wallet(db, "user", target.id)
    ledger.grant(db, wallet_id=wallet.id, grant_key="midmonth-existing-credits", kind="purchase",
                 amount_milli=100_000)
    provider = BillingProviderIdentity(
        identity_version="deepseek-official-v1", provider_name="deepseek",
        endpoint_host="api.deepseek.com", credential_source="system",
    )
    _historical_grant(db, target, key="legacy-midmonth-reviewer", tokens=10_000)
    quota = BillingTokenQuotaUsage(
        scope_type="user", scope_id=target.id, month_start=datetime(2026, 10, 31, 16),
        month_end=datetime(2026, 11, 30, 16), cap_tokens=10_000, used_tokens=5_000,
        reserved_tokens=0, created_at=NOW,
    )
    db.add(quota)
    db.commit()
    assert service.token_usage(db, scope_type="user", scope_id=target.id, now=NOW)["remaining_tokens"] == 5_000

    ledger.reserve(db, request_key="midmonth-after-grant", model_name="deepseek-flash", user_id=target.id,
                   max_milli=quote_milli("deepseek-flash", 10_000, 0), personal_wallet_id=wallet.id,
                   provider_identity=provider, now=NOW, clock=lambda: NOW,
                   max_input_tokens=10_000, max_output_tokens=0)
    db.commit()
    after = db.query(BillingReservation).filter_by(request_key="midmonth-after-grant").one()
    assert after.token_quota_reserved_tokens == 10_000
    assert quota.used_tokens == 5_000 and quota.reserved_tokens == 10_000
