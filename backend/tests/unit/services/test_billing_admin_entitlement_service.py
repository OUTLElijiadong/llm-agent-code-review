from datetime import datetime, timedelta

from app.models.billing_admin_entitlement import BillingAdminEntitlementEvent, BillingTokenQuotaUsage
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


def _allow_platform_grant(monkeypatch):
    monkeypatch.setattr(service.rbac_service, "is_super_admin_user", lambda _db, actor_id: actor_id == 1)


def test_only_platform_super_admin_can_grant_and_revoke(db, monkeypatch):
    target = _target(db)
    monkeypatch.setattr(service.rbac_service, "is_super_admin_user", lambda _db, _actor_id: False)

    try:
        service.grant_entitlement(db, actor_id=2, target_user_id=target.id, product="reviewer",
                                  duration_days=30, monthly_token_cap=10_000, reason="支持体验",
                                  now=NOW)
    except Exception as exc:
        assert "只有平台最高管理员" in str(exc)
    else:
        raise AssertionError("non-platform-admin grant must be rejected")


def test_reviewer_grant_is_audited_and_revocation_removes_access(db, monkeypatch):
    target = _target(db)
    _allow_platform_grant(monkeypatch)
    monkeypatch.setattr(billing_entitlement_service, "sync_reviewer_role", lambda *_args, **_kwargs: None)

    row = service.grant_entitlement(db, actor_id=1, target_user_id=target.id, product="reviewer",
                                    duration_days=30, monthly_token_cap=10_000, reason="测试赠予",
                                    now=NOW)
    db.commit()
    assert billing_entitlement_service.has_reviewer_entitlement(db, target.id, now=NOW)
    assert service.effective_token_cap(db, "user", target.id, now=NOW) == 10_000

    service.revoke_entitlement(db, actor_id=1, grant_id=row.id, reason="测试撤销", now=NOW + timedelta(days=1))
    db.commit()
    assert not billing_entitlement_service.has_reviewer_entitlement(db, target.id, now=NOW + timedelta(days=1))
    assert [event.action for event in db.query(BillingAdminEntitlementEvent).filter_by(grant_id=row.id)
            .order_by(BillingAdminEntitlementEvent.id)] == ["grant", "revoke"]


def test_enterprise_grants_create_owner_and_merge_caps_and_seats_by_max(db, monkeypatch):
    target = _target(db, "enterprise-grant-target")
    _allow_platform_grant(monkeypatch)

    first = service.grant_entitlement(db, actor_id=1, target_user_id=target.id, product="enterprise",
                                       duration_days=30, monthly_token_cap=10_000, seats=5,
                                       enterprise_name="赠予企业", reason="首次开通", now=NOW)
    db.commit()
    company = db.query(Enterprise).filter_by(created_by_admin_grant_id=first.id).one()
    owner = db.query(EnterpriseMember).filter_by(enterprise_id=company.id, user_id=target.id).one()
    assert owner.role == "owner" and owner.status == "active"
    assert company.paid_order_id is None and target.role == "user"
    assert billing_checkout_service.enterprise_subscription_status(db, company.id, now=NOW) == "active"

    second = service.grant_entitlement(db, actor_id=1, target_user_id=target.id, product="enterprise",
                                        duration_days=30, monthly_token_cap=20_000, seats=10,
                                        enterprise_id=company.id, enterprise_name=company.name,
                                        reason="扩容", now=NOW + timedelta(days=1))
    db.commit()
    assert second.enterprise_id == company.id
    assert service.effective_token_cap(db, "enterprise", company.id, now=NOW + timedelta(days=1)) == 20_000
    assert service.effective_enterprise_seats(db, company.id, now=NOW + timedelta(days=1)) == 10
    assert company.seat_limit == 10


def test_grant_seeds_existing_month_token_usage_before_gifting(db, monkeypatch):
    target = _target(db, "midmonth-grant-target")
    wallet = ledger.get_or_create_wallet(db, "user", target.id)
    ledger.grant(db, wallet_id=wallet.id, grant_key="midmonth-existing-credits", kind="purchase",
                 amount_milli=100_000)
    provider = BillingProviderIdentity(
        identity_version="deepseek-official-v1", provider_name="deepseek",
        endpoint_host="api.deepseek.com", credential_source="system",
    )
    existing_price = quote_milli("deepseek-flash", 5_000, 0)
    ledger.reserve(db, request_key="midmonth-before-grant", model_name="deepseek-flash",
                   user_id=target.id, max_milli=existing_price, personal_wallet_id=wallet.id,
                   provider_identity=provider, now=NOW, max_input_tokens=5_000, max_output_tokens=0)
    ledger.settle(db, request_key="midmonth-before-grant", actual_milli=existing_price,
                  input_tokens=5_000, output_tokens=0, now=NOW)
    db.commit()

    _allow_platform_grant(monkeypatch)
    monkeypatch.setattr(billing_entitlement_service, "sync_reviewer_role", lambda *_args, **_kwargs: None)
    service.grant_entitlement(db, actor_id=1, target_user_id=target.id, product="reviewer",
                              duration_days=30, monthly_token_cap=10_000, reason="月中赠予", now=NOW)
    db.commit()

    quota = db.query(BillingTokenQuotaUsage).filter_by(scope_type="user", scope_id=target.id).one()
    assert (quota.cap_tokens, quota.used_tokens, quota.reserved_tokens) == (10_000, 5_000, 0)
    assert service.token_usage(db, scope_type="user", scope_id=target.id, now=NOW)["remaining_tokens"] == 5_000

    ledger.reserve(db, request_key="midmonth-after-grant", model_name="deepseek-flash", user_id=target.id,
                   max_milli=quote_milli("deepseek-flash", 10_000, 0), personal_wallet_id=wallet.id,
                   provider_identity=provider, now=NOW, max_input_tokens=10_000, max_output_tokens=0)
    db.commit()
    after = db.query(BillingReservation).filter_by(request_key="midmonth-after-grant").one()
    quota = db.query(BillingTokenQuotaUsage).filter_by(scope_type="user", scope_id=target.id).one()
    assert after.token_quota_reserved_tokens == 10_000
    assert quota.used_tokens == 5_000 and quota.reserved_tokens == 10_000
