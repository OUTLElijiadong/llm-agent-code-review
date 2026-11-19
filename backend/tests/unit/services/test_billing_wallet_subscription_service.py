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
    refund = checkout.request_refund(db, order_no=purchase["order_no"], requester_id=customer.id, reason="申请退款")
    assert refund.status == "manual_review"


def test_first_enterprise_purchase_keeps_payer_and_company_wallets_separate(db, customer):
    personal = ledger.get_or_create_wallet(db, "user", customer.id)
    funding = _fund(db, personal, "first-company", 60_000_000)
    db.commit()
    fields = dict(user_id=customer.id, product="enterprise_create", quantity=3, enterprise_name="  棱镜企业  ")
    quote = service.quote(db, **fields, now=AT)
    assert quote["enterprise_name"] == "棱镜企业"
    assert quote["available_milli"] == 60_000_000
    assert quote["amount_milli"] == 51_750_000
    assert db.query(Enterprise).count() == 0

    confirmation = dict(client_request_id="company-creation", expected_pricing_version=quote["pricing_version"],
                        expected_amount_milli=quote["amount_milli"], now=AT)
    result = service.purchase(db, **fields, **confirmation)
    db.commit()
    company = db.get(Enterprise, result["enterprise_id"])
    assert (company.name, company.owner_id, company.seat_limit) == ("棱镜企业", customer.id, 3)
    assert company.paid_order_id == result["order_no"]
    own_membership = db.query(EnterpriseMember).filter_by(enterprise_id=company.id, user_id=customer.id).one()
    assert own_membership.role == "owner"
    assert customer.role == "user"
    assert (result["status"], result["channel"], result["amount_fen"]) == ("paid", "wallet", 0)
    assert checkout.enterprise_subscription_status(db, company.id, now=AT) == "active"
    assert funding.remaining_milli == 8_250_000
    debit = db.query(Debit).one()
    assert debit.wallet_id == personal.id
    assert db.query(DebitPart).one().batch_id == funding.id
    assert db.query(BillingPaymentEvent).count() == 0
    period = db.query(BillingSubscriptionPeriod).one()
    company_wallet = service._find_wallet(db, "enterprise", company.id)
    assert company_wallet.id != personal.id
    assert ledger.available_milli(db, company_wallet.id, now=AT) == 15_000_000
    assert period.granted_at == AT

    assert service.purchase(db, **fields, **confirmation) == result
    with pytest.raises(ledger.IdempotencyConflict):
        service.purchase(db, **(fields | {"enterprise_name": "其他公司"}), **confirmation)
    assert db.query(BillingOrder).count() == db.query(Enterprise).count() == 1


def test_first_enterprise_purchase_failure_leaves_no_company_or_debit(db, customer, monkeypatch):
    personal = ledger.get_or_create_wallet(db, "user", customer.id)
    fields = dict(user_id=customer.id, product="enterprise_create", quantity=2, enterprise_name="新公司")
    quote = service.quote(db, **fields, now=AT)
    confirmation = dict(client_request_id="company-rollback", expected_pricing_version=quote["pricing_version"],
                        expected_amount_milli=quote["amount_milli"], now=AT)
    with pytest.raises(ledger.InsufficientCredits):
        service.purchase(db, **fields, **confirmation)
    funding = _fund(db, personal, "company-rollback-funding", 50_000_000)
    db.commit()

    def failed_activation(*_args, **_kwargs):
        raise ledger.BillingError("模拟发放失败")

    monkeypatch.setattr(checkout, "activate_due_period", failed_activation)
    with pytest.raises(ledger.BillingError, match="模拟发放失败"):
        service.purchase(db, **fields, **confirmation)
    assert db.query(BillingOrder).count() == db.query(Enterprise).count() == db.query(Debit).count() == 0
    assert funding.remaining_milli == funding.issued_milli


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



def test_wallet_refund_preserves_source_expiry_and_rewinds_empty_subscription(db, customer, monkeypatch):
    wallet = ledger.get_or_create_wallet(db, "user", customer.id)
    expiry = AT + timedelta(hours=4)
    _fund(db, wallet, "refund-expiring", 4_000_000, expires_at=expiry)
    _fund(db, wallet, "refund-permanent", 16_000_000)
    db.commit()
    receipt = _buy(db, customer.id)
    db.commit()
    monkeypatch.setattr(checkout, "_refund_reconciliation_clock", lambda _db, now: now or AT)
    refund = checkout.request_refund(db, order_no=receipt["order_no"], requester_id=customer.id, reason="误购")
    db.commit()
    checkout.review_manual_refund(
        db, refund_no=refund.refund_no, admin_id=123, decision="approve", reason="核实未使用", now=AT,
    )
    db.commit()
    returned = db.query(BillingCreditBatch).filter_by(kind="wallet_refund").all()
    assert {(batch.expires_at, batch.issued_milli) for batch in returned} == {
        (expiry, 4_000_000), (None, int(receipt["amount_milli"]) - 4_000_000),
    }
    assert ledger.available_milli(db, wallet.id, now=AT) == 20_000_000
    assert ledger.available_milli(db, wallet.id, now=expiry) == 16_000_000
    assert db.query(DebitPart).count() == 2

    retry_time = AT + timedelta(hours=1)
    second = _buy(db, customer.id, key="fresh-after-refund", now=retry_time)
    assert second["starts_at"] == retry_time


def test_first_enterprise_wallet_refund_returns_to_personal_wallet_and_suspends_paid_access(db, customer, monkeypatch):
    personal = ledger.get_or_create_wallet(db, "user", customer.id)
    _fund(db, personal, "refund-company-spend", 60_000_000)
    db.commit()
    args = dict(user_id=customer.id, product="enterprise_create", quantity=3, enterprise_name="退款企业")
    quote = service.quote(db, **args, now=AT)
    receipt = service.purchase(
        db, **args, client_request_id="refund-company-creation", expected_pricing_version=quote["pricing_version"],
        expected_amount_milli=quote["amount_milli"], now=AT,
    )
    db.commit()
    company = db.get(Enterprise, receipt["enterprise_id"])
    company_wallet = service._find_wallet(db, "enterprise", company.id)
    assert ledger.available_milli(db, company_wallet.id, now=AT) == 15_000_000
    monkeypatch.setattr(checkout, "_refund_reconciliation_clock", lambda _db, now: now or AT)
    refund = checkout.request_refund(db, order_no=receipt["order_no"], requester_id=customer.id, reason="误购")
    db.commit()
    checkout.review_manual_refund(
        db, refund_no=refund.refund_no, admin_id=123, decision="approve", reason="核实未使用", now=AT,
    )
    db.commit()

    assert ledger.available_milli(db, personal.id, now=AT) == 60_000_000
    assert ledger.available_milli(db, company_wallet.id, now=AT) == 0
    assert db.query(BillingCreditBatch).filter_by(kind="wallet_refund").one().wallet_id == personal.id
    assert company.billing_suspended
    assert checkout.enterprise_subscription_status(db, company.id, now=AT) not in {"active", "grace"}



def test_wallet_refund_rechecks_usage_at_review_and_can_be_rejected(db, customer, monkeypatch):
    wallet = ledger.get_or_create_wallet(db, "user", customer.id)
    _fund(db, wallet, "refund-with-use", 20_000_000)
    db.commit()
    receipt = _buy(db, customer.id)
    db.commit()
    monkeypatch.setattr(checkout, "_refund_reconciliation_clock", lambda _db, now: now or AT)
    refund = checkout.request_refund(db, order_no=receipt["order_no"], requester_id=customer.id, reason="误购")
    db.commit()
    provider = ledger.BillingProviderIdentity(
        identity_version="deepseek-official-v1", provider_name="deepseek",
        endpoint_host="api.deepseek.com", credential_source="system",
    )
    ledger.reserve(db, request_key="used-while-refund-pending", model_name="deepseek-flash", user_id=customer.id,
                   max_milli=2_000, personal_wallet_id=wallet.id, provider_identity=provider, now=AT, clock=lambda: AT)
    ledger.settle(db, request_key="used-while-refund-pending", actual_milli=1_000,
                  input_tokens=1_000, output_tokens=0, now=AT)
    db.commit()

    with pytest.raises(ledger.BillingError, match="已使用"):
        checkout.review_manual_refund(
            db, refund_no=refund.refund_no, admin_id=123, decision="approve", reason="同意退款", now=AT,
        )
    db.rollback()
    assert db.query(BillingCreditBatch).filter_by(kind="wallet_refund").count() == 0
    assert refund.status == "manual_review"
    rejected = checkout.review_manual_refund(
        db, refund_no=refund.refund_no, admin_id=123, decision="reject", reason="周期权益已使用", now=AT,
    )
    assert rejected.status == "rejected"
    assert entitlement.has_reviewer_entitlement(db, customer.id, now=AT)



def test_refunded_automatic_renewal_does_not_charge_the_same_cycle_again(db, customer, monkeypatch):
    wallet = ledger.get_or_create_wallet(db, "user", customer.id)
    _fund(db, wallet, "automatic-refund-funds", 40_000_000)
    db.commit()
    first = _buy(db, customer.id)
    checkout_time = first["ends_at"] + timedelta(hours=1)
    service.set_auto_renewal(db, user_id=customer.id, enabled=True, quantity=1,
                             max_amount_milli=first["amount_milli"], now=AT)
    db.commit()
    authorization_id, = service.due_auto_renewal_ids(db, now=checkout_time)
    renewed = service.process_auto_renewal(db, authorization_id=authorization_id, now=checkout_time)
    db.commit()
    monkeypatch.setattr(checkout, "_refund_reconciliation_clock", lambda _db, now: now or checkout_time)
    refund = checkout.request_refund(db, order_no=renewed["order_no"], requester_id=customer.id, reason="误续费")
    db.commit()
    checkout.review_manual_refund(
        db, refund_no=refund.refund_no, admin_id=123, decision="approve", reason="核实未使用", now=checkout_time,
    )
    db.commit()
    assert service.process_auto_renewal(
        db, authorization_id=authorization_id, now=checkout_time,
    )["status"] == "renewal_already_processed"
    assert db.query(Debit).count() == 2
    assert ledger.available_milli(db, wallet.id, now=checkout_time) == 40_000_000 - first["amount_milli"]



def test_wallet_refund_at_original_source_expiry_preserves_review_and_wallet(db, customer, monkeypatch):
    wallet = ledger.get_or_create_wallet(db, "user", customer.id)
    expiry = AT + timedelta(hours=1)
    _fund(db, wallet, "refund-expiring-source", 2_000_000, expires_at=expiry)
    _fund(db, wallet, "refund-other-source", 18_000_000)
    db.commit()
    receipt = _buy(db, customer.id)
    db.commit()
    monkeypatch.setattr(checkout, "_refund_reconciliation_clock", lambda _db, now: now or AT)
    refund = checkout.request_refund(db, order_no=receipt["order_no"], requester_id=customer.id, reason="误购")
    db.commit()
    with pytest.raises(ledger.BillingError, match="原付款积分已过期"):
        checkout.review_manual_refund(
            db, refund_no=refund.refund_no, admin_id=123, decision="approve", reason="核实未使用", now=expiry,
        )
    db.rollback()

    assert refund.status == "manual_review"
    assert db.query(BillingCreditBatch).filter_by(kind="wallet_refund").count() == 0
    assert entitlement.has_reviewer_entitlement(db, customer.id, now=expiry)


def _refunded_evidence_query(db):
    from app.models.billing_ledger import BillingRefund, BillingSubscription

    return (db.query(BillingOrder.order_no, BillingRefund.refund_no, BillingRefund.completed_at)
            .join(BillingSubscriptionPeriod, BillingSubscriptionPeriod.order_no == BillingOrder.order_no)
            .join(BillingSubscription, BillingSubscription.id == BillingSubscriptionPeriod.subscription_id)
            .join(BillingRefund, BillingRefund.order_no == BillingOrder.order_no)
            .join(Debit, Debit.order_no == BillingOrder.order_no)
            .filter(service.refunded_wallet_subscription_evidence()))


def _make_refunded_wallet_purchase(db, customer, monkeypatch):
    wallet = ledger.get_or_create_wallet(db, "user", customer.id)
    _fund(db, wallet, "refund-evidence-expiring", 4_000_000, expires_at=AT + timedelta(hours=4))
    _fund(db, wallet, "refund-evidence-permanent", 16_000_000)
    db.commit()
    receipt = _buy(db, customer.id, key="refund-evidence")
    db.commit()
    monkeypatch.setattr(checkout, "_refund_reconciliation_clock", lambda _db, now: now or AT)
    refund = checkout.request_refund(db, order_no=receipt["order_no"], requester_id=customer.id, reason="误购")
    db.commit()
    checkout.review_manual_refund(
        db, refund_no=refund.refund_no, admin_id=123, decision="approve", reason="核验完成", now=AT,
    )
    db.commit()
    order = db.query(BillingOrder).filter_by(order_no=receipt["order_no"]).one()
    debit = db.query(Debit).filter_by(order_no=receipt["order_no"]).one()
    parts = db.query(DebitPart).filter_by(debit_id=debit.id).order_by(DebitPart.id).all()
    returns = [db.query(BillingCreditBatch).filter_by(
        grant_key=f"wallet-refund:{refund.refund_no}:{part.id}").one() for part in parts]
    return order, refund, wallet, debit, parts, returns


def test_refunded_evidence_accepts_exact_return_even_after_points_are_consumed(db, customer, monkeypatch):
    order, refund, _, _, _, returns = _make_refunded_wallet_purchase(db, customer, monkeypatch)
    rows = _refunded_evidence_query(db).all()
    assert rows == [(order.order_no, refund.refund_no, refund.completed_at)]
    for returned in returns:
        returned.remaining_milli = 0
    db.flush()
    assert _refunded_evidence_query(db).count() == 1
    assert not entitlement.has_reviewer_entitlement(db, customer.id, now=AT)


@pytest.mark.parametrize("tamper", [
    "order_status", "payment_status", "refund_status", "reviewer_missing", "review_note_missing",
    "completed_missing", "amount", "attempt", "provider_status", "missing_return",
    "wrong_wallet", "wrong_kind", "wrong_amount", "expiry_null", "expiry_wrong",
    "part_amount", "debit_amount", "extra_return",
])
def test_refunded_evidence_rejects_incomplete_or_conflicting_receipt(db, customer, monkeypatch, tamper):
    order, refund, wallet, debit, parts, returns = _make_refunded_wallet_purchase(db, customer, monkeypatch)
    assert _refunded_evidence_query(db).count() == 1
    if tamper == "order_status":
        order.status = "paid"
    elif tamper == "payment_status":
        order.payment_status = "paid"
    elif tamper == "refund_status":
        refund.status = "manual_review"
    elif tamper == "reviewer_missing":
        refund.reviewed_by = None
    elif tamper == "review_note_missing":
        refund.review_note = ""
    elif tamper == "completed_missing":
        refund.completed_at = None
    elif tamper == "amount":
        refund.amount_fen = 1
    elif tamper == "attempt":
        refund.attempt_count = 1
    elif tamper == "provider_status":
        refund.provider_status = "SUCCESS"
    elif tamper == "missing_return":
        db.delete(returns[0])
    elif tamper == "wrong_wallet":
        returns[0].wallet_id = wallet.id + 10_000
    elif tamper == "wrong_kind":
        returns[0].kind = "purchase"
    elif tamper == "wrong_amount":
        returns[0].issued_milli += 1
    elif tamper == "expiry_null":
        returns[0].expires_at = None
    elif tamper == "expiry_wrong":
        returns[0].expires_at += timedelta(seconds=1)
    elif tamper == "part_amount":
        parts[0].amount_milli += 1
    elif tamper == "debit_amount":
        debit.amount_milli += 1
    elif tamper == "extra_return":
        db.add(BillingCreditBatch(wallet_id=wallet.id,
               grant_key=f"wallet-refund:{refund.refund_no}:999999",
               kind="wallet_refund", issued_milli=1, remaining_milli=1))
    db.flush()
    assert _refunded_evidence_query(db).count() == 0
