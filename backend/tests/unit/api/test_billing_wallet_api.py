from datetime import datetime, timedelta

import pytest
from fastapi import HTTPException

from app.api.v1 import billing
from app.models.billing_ledger import BillingPaymentEvent, BillingRefund
from app.models.rbac import Role
from app.models.user import User
from app.services import billing_platform_overview_service as overview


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

    order = billing.order_detail(receipt["order_no"], db=db, user=customer).data
    history = billing.orders(db=db, user=customer).data
    assert order["amount_milli"] == history[0]["amount_milli"] == quote["amount_milli"]
    assert (order["channel"], order["amount_fen"], order["payment_code_url"]) == ("wallet", 0, None)
    with pytest.raises(HTTPException) as failure:
        billing.request_order_refund(
            receipt["order_no"], billing.RefundRequest(reason="退款申请"), db=db, user=customer,
        )
    assert failure.value.status_code == 409

    consent = billing.WalletRenewalInput(enabled=True, quantity=1, max_amount_milli=quote["amount_milli"])
    assert not billing.wallet_subscription_renewal(enterprise_id=None, db=db, user=customer).data["enabled"]
    assert billing.update_wallet_subscription_renewal(consent, db=db, user=customer).data["enabled"]
    assert not billing.update_wallet_subscription_renewal(
        billing.WalletRenewalInput(enabled=False), db=db, user=customer,
    ).data["enabled"]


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
    assert result["cost"]["documented_difference_cny_micros"] == 44_000_000
