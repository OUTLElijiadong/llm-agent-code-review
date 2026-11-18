"""Business coverage for wallet receipts, entitlement and recurring debit."""

from datetime import datetime, timedelta

import pytest

from app.core.exceptions import ForbiddenError
from app.models.billing_admin_entitlement import BillingAdminEntitlementGrant
from app.models.billing_ledger import BillingCreditBatch, BillingOrder, BillingPaymentEvent, BillingSubscriptionPeriod
from app.models.billing_wallet_subscription import (
    BillingWalletSubscriptionDebit as Debit,
    BillingWalletSubscriptionDebitPart as DebitPart,
)
from app.models.enterprise_org import Enterprise, EnterpriseMember
from app.models.rbac import Role
from app.models.user import User
from app.services import billing_checkout_service as checkout
from app.services import billing_entitlement_service as entitlement
from app.services import billing_ledger_service as ledger
from app.services import billing_wallet_subscription_service as service

AT = datetime(2026, 11, 18, 10)
PACK_PRICE = 400


@pytest.fixture
def customer(db):
    db.add_all([
        Role(name="普通用户", code="user", status="active", sort=10, is_builtin=1),
        Role(name="审查员", code="reviewer", status="active", sort=20, is_builtin=1),
    ])
    user = User(username="wallet-buyer", password="x", role="user", status=1)
    db.add(user)
    db.commit()
    return user


def _fund(db, wallet, key, amount, *, expires_at=None):
    return ledger.grant(db, wallet_id=wallet.id, grant_key=key, amount_milli=amount,
                        kind="purchase" if expires_at is None else "trial", expires_at=expires_at)


def _buy(db, user_id, *, key="request-1", product="reviewer_month", quantity=1, enterprise_id=None, now=AT):
    price = service.quote(db, user_id=user_id, product=product, quantity=quantity,
                          enterprise_id=enterprise_id, now=now)
    return service.purchase(
        db, user_id=user_id, product=product, quantity=quantity, enterprise_id=enterprise_id, client_request_id=key,
        expected_pricing_version=price["pricing_version"], expected_amount_milli=price["amount_milli"], now=now,
    )


def test_wallet_purchase_uses_available_fifo_parts_and_grants_reviewer(db, customer):
    wallet = ledger.get_or_create_wallet(db, "user", customer.id)
    old = _fund(db, wallet, "expired", 20_000_000, expires_at=AT)
    soon = _fund(db, wallet, "expiring", 5_000_000, expires_at=AT + timedelta(hours=1))
    later = _fund(db, wallet, "no-expiry", 12_000_000)
    soon.reserved_milli = 1_000_000
    soon.refund_reserved_milli = 1_000_000
    db.commit()

    purchase = _buy(db, customer.id)
    assert purchase["amount_milli"] == 4_900_000_000 // PACK_PRICE
    assert (purchase["status"], purchase["channel"], purchase["amount_fen"]) == ("paid", "wallet", 0)
    assert entitlement.has_reviewer_entitlement(db, customer.id, now=AT)
    db.refresh(customer)
    assert customer.role == "reviewer"
    debit = db.query(Debit).one()
    allocation = {row.batch_id: row.amount_milli for row in db.query(DebitPart).all()}
    assert allocation == {soon.id: 3_000_000, later.id: 9_250_000}
    assert (old.remaining_milli, soon.remaining_milli, later.remaining_milli) == (20_000_000, 2_000_000, 2_750_000)
    assert (soon.reserved_milli, soon.refund_reserved_milli) == (1_000_000, 1_000_000)
    assert (debit.wallet_id, debit.product_price_fen, debit.credit_pack_price_fen) == (wallet.id, 4900, PACK_PRICE)
    assert db.query(BillingPaymentEvent).count() == 0
    assert service.quote(db, user_id=customer.id, product="reviewer_month", quantity=1, now=AT)["available_milli"] == 7_750_000
    db.commit()

    assert _buy(db, customer.id) == purchase
    with pytest.raises(ledger.InsufficientCredits):
        _buy(db, customer.id, key="different-request")
    assert db.query(BillingOrder).count() == 1
    assert db.query(Debit).count() == 1
    assert db.query(BillingSubscriptionPeriod).count() == 1
    with pytest.raises(ledger.BillingError, match="不支持渠道退款"):
        checkout.request_refund(db, order_no=purchase["order_no"], requester_id=customer.id, reason="申请退款")


def test_stale_quote_aborts_without_creating_order_or_debit(db, customer):
    wallet = ledger.get_or_create_wallet(db, "user", customer.id)
    batch = _fund(db, wallet, "funded", 50_000_000)
    db.commit()
    quoted = service.quote(db, user_id=customer.id, product="reviewer_month", quantity=1, now=AT)
    with pytest.raises(checkout.BillingQuoteChanged):
        service.purchase(db, user_id=customer.id, product="reviewer_month", quantity=1,
                         client_request_id="stale", expected_pricing_version=quoted["pricing_version"],
                         expected_amount_milli=quoted["amount_milli"] - 1, now=AT)
    assert db.query(BillingOrder).count() == db.query(Debit).count() == 0
    assert batch.remaining_milli == batch.issued_milli
    assert _buy(db, customer.id, key="stale")["status"] == "paid"


def test_future_cycle_is_activated_by_scheduler_and_missing_proof_fails_closed(db, customer):
    wallet = ledger.get_or_create_wallet(db, "user", customer.id)
    _fund(db, wallet, "funding", 75_000_000)
    db.commit()
    start = _buy(db, customer.id)
    followup = _buy(db, customer.id, key="next-period")
    assert followup["starts_at"] == start["ends_at"]
    future = db.query(BillingSubscriptionPeriod).filter_by(order_no=followup["order_no"]).one()
    assert future.granted_at is None
    assert checkout.activate_due_periods(db, now=followup["starts_at"]) == [future.id]
    assert checkout.activate_due_periods(db, now=followup["starts_at"]) == []

    third = _buy(db, customer.id, key="third-period")
    third_period = db.query(BillingSubscriptionPeriod).filter_by(order_no=third["order_no"]).one()
    third_debit = db.query(Debit).filter_by(order_no=third["order_no"]).one()
    part = db.query(DebitPart).filter_by(debit_id=third_debit.id).first()
    part.amount_milli -= 1
    db.flush()
    assert checkout.activate_due_periods(db, now=third["starts_at"]) == []
    with pytest.raises(ledger.BillingError, match="完整的余额扣款凭证"):
        checkout.activate_due_period(db, third_period.id, now=third["starts_at"])
    assert not entitlement.has_reviewer_entitlement(db, customer.id, now=third["starts_at"] + timedelta(days=8))


def test_existing_enterprise_purchases_first_paid_period_with_own_wallet(db, customer):
    other = User(username="company-member", password="x", role="user", status=1)
    company = Enterprise(name="已赠予企业", owner_id=customer.id, seat_limit=1, status="active")
    db.add_all([other, company])
    db.flush()
    db.add_all([
        EnterpriseMember(enterprise_id=company.id, user_id=customer.id, role="owner", status="active"),
        EnterpriseMember(enterprise_id=company.id, user_id=other.id, role="member", status="active"),
    ])
    db.add(BillingAdminEntitlementGrant(
        grant_key="wallet-enterprise-grant", target_user_id=customer.id, product="enterprise",
        scope_type="enterprise", scope_id=company.id, enterprise_id=company.id,
        monthly_token_cap=4000, seats=1, starts_at=AT - timedelta(days=5),
        ends_at=AT + timedelta(days=12), status="active",
        granted_by=customer.id, reason="固定测试权益", created_at=AT - timedelta(days=5),
    ))
    business_wallet = ledger.get_or_create_wallet(db, "enterprise", company.id)
    personal_wallet = ledger.get_or_create_wallet(db, "user", customer.id)
    funding = _fund(db, business_wallet, "enterprise-fund", 50_000_000)
    private_balance = _fund(db, personal_wallet, "personal-fund", 1_000_000)
    db.commit()

    with pytest.raises(ForbiddenError):
        _buy(db, other.id, product="enterprise_renew", quantity=2, enterprise_id=company.id)
    result = _buy(db, customer.id, product="enterprise_renew", quantity=2, enterprise_id=company.id)
    assert result["amount_milli"] == 34_500_000
    assert funding.remaining_milli == 15_500_000
    assert private_balance.remaining_milli == 1_000_000
    assert company.seat_limit == 2
    assert checkout.enterprise_subscription_status(db, company.id, now=AT) == "active"
    assert checkout.enterprise_subscription_info(db, company.id, now=AT)["seats"] == 2
    assert checkout.enterprise_subscription_period(db, company.id, now=AT).order_no == result["order_no"]


def test_auto_renew_respects_disabled_price_and_funds_and_runs_once_in_grace(db, customer):
    wallet = ledger.get_or_create_wallet(db, "user", customer.id)
    _fund(db, wallet, "initial", 12_250_000)
    db.commit()
    first = _buy(db, customer.id)
    renewal_time = first["ends_at"] + timedelta(days=1)
    assert service.get_auto_renewal(db, user_id=customer.id)["enabled"] is False
    service.set_auto_renewal(db, user_id=customer.id, enabled=True, quantity=1,
                             max_amount_milli=first["amount_milli"] - 1, now=AT)
    assert service.due_auto_renewal_ids(db, now=AT) == []
    authorization_id, = service.due_auto_renewal_ids(db, now=renewal_time)
    assert service.process_auto_renewal(db, authorization_id=authorization_id, now=renewal_time)["status"] == "price_limit"
    service.set_auto_renewal(db, user_id=customer.id, enabled=True, quantity=1,
                             max_amount_milli=first["amount_milli"], now=AT)
    assert service.process_auto_renewal(
        db, authorization_id=authorization_id, now=renewal_time,
    )["status"] == "insufficient_balance"
    assert db.query(Debit).count() == 1
    _fund(db, wallet, "later", 30_000_000)
    db.commit()

    renewed = service.process_auto_renewal(db, authorization_id=authorization_id, now=renewal_time)
    assert renewed["status"] == "paid"
    assert renewed["starts_at"] == first["ends_at"]
    assert service.process_auto_renewal(db, authorization_id=authorization_id, now=renewal_time)["status"] == "not_due"
    assert db.query(Debit).count() == 2
    assert db.query(Debit).filter(Debit.renews_period_id.is_not(None)).count() == 1
    assert service.process_auto_renewal(
        db, authorization_id=authorization_id, now=renewed["ends_at"] + timedelta(days=7),
    )["status"] == "grace_expired"

    service.set_auto_renewal(db, user_id=customer.id, enabled=False, now=renewal_time)
    assert service.process_auto_renewal(
        db, authorization_id=authorization_id, now=renewed["ends_at"],
    )["status"] == "disabled"
    assert db.query(Debit).count() == 2


def test_wallet_checkout_rolls_back_on_activation_failure(db, customer, monkeypatch):
    wallet = ledger.get_or_create_wallet(db, "user", customer.id)
    batch = _fund(db, wallet, "initial", 20_000_000)
    db.commit()

    def invalid_activation(*args, **kwargs):
        raise ledger.BillingError("周期核验失败")

    monkeypatch.setattr(checkout, "activate_due_period", invalid_activation)
    with pytest.raises(ledger.BillingError, match="周期核验失败"):
        _buy(db, customer.id)
    db.commit()
    assert db.query(BillingOrder).count() == db.query(Debit).count() == db.query(DebitPart).count() == 0
    assert db.query(BillingSubscriptionPeriod).count() == 0
    assert db.query(BillingCreditBatch).count() == 1
    assert batch.remaining_milli == 20_000_000


def test_purchase_refreshes_actor_role_before_activating_period(db, customer):
    from sqlalchemy import update

    wallet = ledger.get_or_create_wallet(db, "user", customer.id)
    _fund(db, wallet, "initial", 20_000_000)
    db.commit()
    db.execute(update(User).where(User.id == customer.id).values(role="admin")
               .execution_options(synchronize_session=False))
    assert customer.role == "user"

    assert _buy(db, customer.id)["status"] == "paid"
    db.refresh(customer)
    assert customer.role == "admin"
