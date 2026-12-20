from datetime import datetime, timedelta

import pytest
from fastapi import HTTPException

from app.api.v1 import billing
from app.models.audit_log import AuditLog
from app.core.dependencies import get_current_user
from app.core.exceptions import ForbiddenError
from app.core.security import create_access_token
from app.models.billing_ledger import BillingCreditBatch, BillingOrder, BillingPaymentEvent, BillingRefund
from app.models.billing_wallet_subscription import BillingWalletSubscriptionDebit
from app.models.rbac import Role, UserRole
from app.models.user import User
from app.services import billing_ledger_service as ledger
from app.services import billing_platform_overview_service as overview


def _authenticated_actor(db, actor):
    token = create_access_token(actor.id, actor.role, actor.token_version or 0)
    return get_current_user(authorization="Bearer " + token, db=db)


def test_wallet_topup_quote_retry_and_receipt_without_cash_channel(db, monkeypatch):
    admin = User(username="wallet-test-admin", password="x", role="admin", status=1)
    customer = User(username="wallet-test-customer", password="x", role="user", status=1)
    db.add_all([admin, customer, Role(name="审查员", code="reviewer", status="active", sort=20, is_builtin=1)])
    db.commit()
    monkeypatch.setattr("app.services.rbac_service.is_super_admin_user", lambda _db, uid: uid == admin.id)
    monkeypatch.setattr(billing, "BILLING_SALES_CODE_GATE_OPEN", False)

    credit = billing.AdminWalletTopUpInput(
        owner_type="user", owner_id=customer.id, amount_milli=20_000_000,
        reason="测试平台补贴", client_request_id="credit-request",
    )
    first = billing.admin_wallet_top_up(credit, db=db, admin=admin).data
    replay = billing.admin_wallet_top_up(credit, db=db, admin=admin).data
    assert first["batch_id"] == replay["batch_id"]
    assert replay["replayed"] is True

    quote_input = billing.WalletSubscriptionQuoteInput(product="reviewer_month", quantity=1)
    quote = billing.wallet_subscription_quote(quote_input, db=db, user=customer).data
    assert quote["available_milli"] == 20_000_000
    purchase = billing.WalletSubscriptionPurchaseInput(
        **quote_input.model_dump(), client_request_id="checkout-request",
        expected_pricing_version=quote["pricing_version"], expected_amount_milli=quote["amount_milli"],
    )
    receipt = billing.wallet_subscription_purchase(purchase, db=db, user=customer).data
    assert billing.wallet_subscription_purchase(purchase, db=db, user=customer).data == receipt
    assert db.query(BillingPaymentEvent).count() == 0
    summary = overview.load_overview(db, days=7)
    assert summary["payments"]["paid_count"] == 0
    assert summary["wallet"]["paid_count"] == 1
    assert summary["wallet"]["wallet_charge_milli"] == receipt["amount_milli"]

    authenticated_customer = _authenticated_actor(db, customer)
    order = billing.order_detail(receipt["order_no"], db=db, user=authenticated_customer).data
    history = billing.orders(db=db, user=customer).data
    assert order["amount_milli"] == history[0]["amount_milli"] == quote["amount_milli"]
    assert (order["channel"], order["amount_fen"], order["payment_code_url"]) == ("wallet", 0, None)
    pending = billing.request_order_refund(
        receipt["order_no"], billing.RefundRequest(reason="退款申请"), db=db, user=customer,
    ).data
    assert (pending["status"], pending["channel"], pending["amount_milli"]) == (
        "manual_review", "wallet", receipt["amount_milli"],
    )
    assert billing.get_order_refund(receipt["order_no"], db=db, user=authenticated_customer).data == pending

    consent = billing.WalletRenewalInput(enabled=True, quantity=1, max_amount_milli=quote["amount_milli"])
    assert not billing.wallet_subscription_renewal(enterprise_id=None, db=db, user=customer).data["enabled"]
    assert billing.update_wallet_subscription_renewal(consent, db=db, user=customer).data["enabled"]
    assert not billing.update_wallet_subscription_renewal(
        billing.WalletRenewalInput(enabled=False), db=db, user=customer,
    ).data["enabled"]


def test_wallet_refund_api_requires_independent_review_and_returns_points_once(db, monkeypatch):
    buyer = User(username="wallet-refund-user", password="x", role="user", status=1)
    admin = User(username="wallet-refund-platform", password="x", role="super_admin", status=1)
    reviewer = User(username="wallet-refund-reviewer", password="x", role="admin", status=1)
    admin_role = Role(name="平台管理员", code="admin", status="active", sort=30, is_builtin=1)
    db.add_all([buyer, admin, reviewer, admin_role,
                Role(name="普通用户", code="user", status="active", sort=10, is_builtin=1),
                Role(name="审查员", code="reviewer", status="active", sort=20, is_builtin=1)])
    db.flush()
    db.add(UserRole(user_id=reviewer.id, role_id=admin_role.id))
    db.flush()
    billing.billing_refund_reviewer_service.set_reviewer(
        db, actor_id=admin.id, user_id=reviewer.id, active=True, reason="委任退款复核",
    )
    wallet = ledger.get_or_create_wallet(db, "user", buyer.id)
    ledger.grant(db, wallet_id=wallet.id, grant_key="wallet-refund-api-funding",
                 amount_milli=20_000_000, kind="purchase")
    db.commit()
    request = billing.WalletSubscriptionQuoteInput(product="reviewer_month", quantity=1)
    quote = billing.wallet_subscription_quote(request, db=db, user=buyer).data
    purchase = billing.WalletSubscriptionPurchaseInput(
        **request.model_dump(), client_request_id="wallet-review-payment",
        expected_pricing_version=quote["pricing_version"], expected_amount_milli=quote["amount_milli"],
    )
    receipt = billing.wallet_subscription_purchase(purchase, db=db, user=buyer).data
    submitted = billing.request_order_refund(
        receipt["order_no"], billing.RefundRequest(reason="误购"), db=db, user=buyer,
    ).data
    assert submitted["status"] == "manual_review"
    assert billing.list_refund_reviews(limit=10, before_id=None, db=db, user=reviewer).data["items"][0][
        "amount_milli"
    ] == receipt["amount_milli"]
    decision = billing.RefundDecision(decision="approve", reason="已核实未用")
    with pytest.raises(ForbiddenError):
        billing.admin_decide_refund(submitted["refund_no"], decision, db=db, admin=buyer)
    monkeypatch.setattr(billing, "_provider_refund", lambda *_args: pytest.fail("wallet called cash gateway"))
    with pytest.raises(HTTPException) as failure:
        billing.execute_refund(submitted["refund_no"], db=db, admin=admin)
    assert failure.value.status_code == 409

    approved = billing.admin_decide_refund(submitted["refund_no"], decision, db=db, admin=reviewer).data
    replay = billing.admin_decide_refund(submitted["refund_no"], decision, db=db, admin=reviewer).data
    assert replay == approved
    assert (approved["status"], approved["channel"], approved["amount_fen"]) == ("succeeded", "wallet", 0)
    assert approved["amount_milli"] == receipt["amount_milli"]
    returned = db.query(BillingCreditBatch).filter_by(kind="wallet_refund").one()
    assert returned.wallet_id == wallet.id and returned.issued_milli == receipt["amount_milli"]
    assert ledger.available_milli(db, wallet.id) == 20_000_000
    authenticated_buyer = _authenticated_actor(db, buyer)
    assert billing.get_order_refund(receipt["order_no"], db=db, user=authenticated_buyer).data == approved
    assert billing.order_detail(receipt["order_no"], db=db, user=authenticated_buyer).data["status"] == "refunded"
    exact = billing.get_order_refund(
        receipt["order_no"], db=db, user=authenticated_buyer, amount_format="decimal_string",
    ).data
    assert exact == {**approved, "amount_fen": "0", "amount_milli": str(receipt["amount_milli"])}
    assert db.query(BillingPaymentEvent).count() == 0
    db.refresh(buyer)
    assert buyer.role == "user"


def test_unique_platform_admin_can_confirm_only_other_peoples_wallet_refunds(db):
    buyer = User(username="wallet-scope-buyer", password="x", role="user", status=1)
    admin = User(username="admin", password="x", role="super_admin", status=1, token_version=2)
    root_role = Role(name="超级管理员", code="super_admin", status="active", sort=40, is_builtin=1)
    db.add_all([buyer, admin, root_role,
                Role(name="普通用户", code="user", status="active", sort=10, is_builtin=1),
                Role(name="审查员", code="reviewer", status="active", sort=20, is_builtin=1)])
    db.flush()
    db.add(UserRole(user_id=admin.id, role_id=root_role.id))
    personal_wallet = ledger.get_or_create_wallet(db, "user", buyer.id)
    own_wallet = ledger.get_or_create_wallet(db, "user", admin.id)
    for wallet in (personal_wallet, own_wallet):
        ledger.grant(db, wallet_id=wallet.id, grant_key=f"wallet-scope-funding:{wallet.id}",
                     amount_milli=20_000_000, kind="purchase")
    db.commit()

    def submit(user, key):
        request = billing.WalletSubscriptionQuoteInput(product="reviewer_month", quantity=1)
        quote = billing.wallet_subscription_quote(request, db=db, user=user).data
        purchase = billing.WalletSubscriptionPurchaseInput(
            **request.model_dump(), client_request_id=key,
            expected_pricing_version=quote["pricing_version"], expected_amount_milli=quote["amount_milli"],
        )
        order = billing.wallet_subscription_purchase(purchase, db=db, user=user).data
        return billing.request_order_refund(
            order["order_no"], billing.RefundRequest(reason="误购"), db=db, user=user,
        ).data

    another = submit(buyer, "wallet-other-order")
    own = submit(admin, "wallet-own-order")
    db.add_all([
        BillingOrder(order_no="cash-review-test", user_id=buyer.id, product="reviewer_month",
                     quantity=1, amount_fen=4900, channel="alipay", status="paid", payment_status="paid"),
        BillingRefund(order_no="cash-review-test", refund_no="cash-review-no", requested_by=buyer.id,
                      status="manual_review", amount_fen=4900, reason="现金订单申请"),
    ])
    db.commit()
    queue = billing.list_refund_reviews(limit=10, before_id=None, db=db, user=admin).data["items"]
    assert [item["refund_no"] for item in queue] == [another["refund_no"]]

    decision = billing.RefundDecision(decision="approve", reason="核验未使用")
    with pytest.raises(HTTPException) as missing_confirmation:
        billing.admin_decide_refund(another["refund_no"], decision, db=db, admin=admin)
    assert missing_confirmation.value.status_code == 409
    confirmed = billing.RefundDecision(decision="approve", reason="核验未使用", confirm_wallet_review=True)
    with pytest.raises(HTTPException) as own_refund:
        billing.admin_decide_refund(own["refund_no"], confirmed, db=db, admin=admin)
    assert own_refund.value.status_code == 409
    with pytest.raises(ForbiddenError):
        billing.admin_decide_refund("cash-review-no", confirmed, db=db, admin=admin)
    admin._authenticated_token_version = 1
    with pytest.raises(ForbiddenError):
        billing.admin_decide_refund(another["refund_no"], confirmed, db=db, admin=admin)
    admin._authenticated_token_version = 2
    approval = billing.admin_decide_refund(another["refund_no"], confirmed, db=db, admin=admin).data
    assert approval["status"] == "succeeded" and approval["reviewed_by"] == admin.id
    assert '"review_scope": "wallet_platform"' in db.query(AuditLog).filter_by(
        action="billing.refund.review", target_id=another["refund_no"],
    ).one().detail
    assert db.query(BillingRefund).filter_by(refund_no="cash-review-no").one().status == "manual_review"
    assert db.query(BillingRefund).filter_by(refund_no=own["refund_no"]).one().status == "manual_review"


def test_first_enterprise_wallet_checkout_without_cash_channels(db, monkeypatch):
    owner = User(username="wallet-first-enterprise", password="x", role="user", status=1)
    db.add(owner)
    db.flush()
    wallet = ledger.get_or_create_wallet(db, "user", owner.id)
    ledger.grant(db, wallet_id=wallet.id, grant_key="wallet-first-enterprise-funding",
                 amount_milli=20_000_000, kind="purchase")
    db.commit()
    monkeypatch.setattr(billing, "BILLING_SALES_CODE_GATE_OPEN", False)
    invalid = billing.WalletSubscriptionQuoteInput(
        product="enterprise_create", quantity=1, enterprise_name="测试公司", enterprise_id=42,
    )
    with pytest.raises(HTTPException) as failure:
        billing.wallet_subscription_quote(invalid, db=db, user=owner)
    assert failure.value.status_code == 400

    request = billing.WalletSubscriptionQuoteInput(product="enterprise_create", quantity=1, enterprise_name="测试公司")
    quote = billing.wallet_subscription_quote(request, db=db, user=owner).data
    purchase = billing.WalletSubscriptionPurchaseInput(
        **request.model_dump(), client_request_id="wallet-first-enterprise-request",
        expected_pricing_version=quote["pricing_version"], expected_amount_milli=quote["amount_milli"],
    )
    receipt = billing.wallet_subscription_purchase(purchase, db=db, user=owner).data
    assert receipt["enterprise_id"] > 0
    assert receipt["amount_milli"] == 17_250_000
    assert billing.wallet_subscription_purchase(purchase, db=db, user=owner).data == receipt
    assert billing.enterprise_wallet(receipt["enterprise_id"], db=db, user=owner).data["available_milli"] == 5_000_000
    assert db.query(BillingPaymentEvent).count() == 0


def test_overview_reports_only_cash_channels_and_terminal_refunds(db):
    at = datetime(2026, 11, 18, 12)
    yesterday = at - timedelta(days=1)
    db.add_all([
        BillingPaymentEvent(channel="alipay", order_no="wallet-report-1", trade_id="trace-1",
                            amount_fen=4900, verified_at=yesterday),
        BillingPaymentEvent(channel="wechat", order_no="wallet-report-2", trade_id="trace-2",
                            amount_fen=400, verified_at=yesterday),
        BillingPaymentEvent(channel="wallet", order_no="wallet-report-internal", trade_id="trace-3",
                            amount_fen=12000, verified_at=yesterday),
        BillingRefund(order_no="wallet-report-1", refund_no="refund-trace-1", amount_fen=900, reason="测试",
                      status="succeeded", requested_by=1, completed_at=yesterday),
        BillingRefund(order_no="wallet-report-2", refund_no="refund-trace-2", amount_fen=400, reason="测试",
                      status="processing", requested_by=1, completed_at=None),
    ])
    db.commit()
    result = overview.load_overview(db, days=7, now=at)
    assert result["payments"] == {"gross_fen": 5300, "refunds_fen": 900, "net_fen": 4400, "paid_count": 2}
    assert result["wallet"]["admin_issued_milli"] == 0
    assert result["wallet"]["wallet_charge_milli"] == 0
    assert result["wallet"]["paid_count"] == 0
    assert result["cost"]["documented_difference_cny_micros"] == 44_000_000


def test_wallet_overview_counts_payments_in_the_same_window_as_debits(db):
    end = datetime(2026, 11, 18, 12)
    start = end - timedelta(days=7)
    for ordinal, (created_at, amount_milli) in enumerate((
        (start - timedelta(microseconds=1), 1_000),
        (start, 12_250_000),
        (end - timedelta(microseconds=1), 17_250_000),
        (end, 1_000),
    )):
        db.add(BillingWalletSubscriptionDebit(
            order_no=f"wallet-overview-window-{ordinal}", wallet_id=1,
            amount_milli=amount_milli, pricing_version="fixture",
            product_price_fen=4900, credit_pack_price_fen=400, credit_pack_milli=1_000_000,
            created_at=created_at,
        ))
    db.commit()

    result = overview.load_overview(db, days=7, now=end)
    assert result["payments"] == {"gross_fen": 0, "refunds_fen": 0, "net_fen": 0, "paid_count": 0}
    assert result["wallet"]["paid_count"] == 2
    assert result["wallet"]["wallet_charge_milli"] == 29_500_000


def test_admin_wallet_topup_receipt_lookup_is_idempotent(db, monkeypatch):
    """原生客户端 POST 前会先 GET .../receipt：未发放返回 data=None，已发放返回回执。"""
    admin = User(username="wallet-receipt-admin", password="x", role="admin", status=1)
    customer = User(username="wallet-receipt-customer", password="x", role="user", status=1)
    db.add_all([admin, customer])
    db.commit()
    monkeypatch.setattr("app.services.rbac_service.is_super_admin_user", lambda _db, uid: uid == admin.id)
    payload = billing.AdminWalletTopUpInput(
        owner_type="user", owner_id=customer.id, amount_milli=1_000,
        reason="回执查询测试", client_request_id="receipt-test-request",
    )
    assert billing.admin_wallet_topup_receipt("receipt-test-request", db=db, admin=admin).data is None
    issued = billing.admin_wallet_top_up(payload, db=db, admin=admin).data
    receipt = billing.admin_wallet_topup_receipt("receipt-test-request", db=db, admin=admin).data
    assert receipt["batch_id"] == issued["batch_id"]
    assert receipt["wallet_id"] == issued["wallet_id"]
    assert (receipt["owner_type"], receipt["owner_id"], receipt["amount_milli"]) == (
        "user", customer.id, 1_000,
    )
    assert receipt["issued_at"]
    assert billing.admin_wallet_topup_receipt("unknown-request", db=db, admin=admin).data is None
