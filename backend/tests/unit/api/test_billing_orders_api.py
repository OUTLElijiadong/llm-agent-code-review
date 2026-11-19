from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import FastAPI, Header, HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.api.v1 import billing, enterprise_org
from app.core.config import settings
from app.core.database import Base, get_db
from app.core.dependencies import get_current_user
from app.core.exceptions import AuthError, ForbiddenError
from app.core.security import create_access_token
from app.models.billing_ledger import (
    BillingCreditBatch, BillingOrder, BillingPaymentEvent, BillingRefund, BillingSubscriptionPeriod,
)
from app.models.billing_wallet_subscription import BillingWalletSubscriptionDebit, BillingWalletSubscriptionDebitPart
from app.models.enterprise_org import Enterprise, EnterpriseMember
from app.models.rbac import Role, UserRole
from app.models.user import User
from app.services import billing_checkout_service, billing_ledger_service, billing_rate_catalog_service


def _authenticated_actor(db, actor):
    token = create_access_token(actor.id, actor.role, actor.token_version or 0)
    return get_current_user(authorization="Bearer " + token, db=db)


def _enable_fake_sales(monkeypatch, tmp_path: Path):
    monkeypatch.setattr(billing, "BILLING_SALES_CODE_GATE_OPEN", True)
    monkeypatch.setattr(
        billing.billing_ledger_service,
        "active_pricing_metadata",
        lambda _db: {"model_pricing_ready": True},
    )
    for name, value in {
        "billing_sales_enabled": True,
        "billing_commercial_metering_ready": True,
        "billing_entitlement_enforcement_ready": True,
        "alipay_app_id": "app-id",
        "alipay_seller_id": "seller-id",
        "alipay_notify_url": "https://prism.example/api/billing/payments/alipay/notify",
        "wechat_pay_app_id": "wechat-app",
        "wechat_pay_mchid": "merchant-id",
        "wechat_pay_merchant_serial": "merchant-serial",
        "wechat_pay_api_v3_key": "a" * 32,
        "wechat_pay_public_key_serial": "platform-serial",
        "wechat_pay_notify_url": "https://prism.example/api/billing/payments/wechat/notify",
    }.items():
        monkeypatch.setattr(settings, name, value)
    private_key = tmp_path / "merchant-key.pem"
    public_key = tmp_path / "provider-key.pem"
    private_key.write_bytes(b"test merchant key")
    public_key.write_bytes(b"test provider key")
    for name in (
        "alipay_private_key_path", "wechat_pay_merchant_private_key_path",
    ):
        monkeypatch.setattr(settings, name, str(private_key))
    for name in ("alipay_public_key_path", "wechat_pay_public_key_path"):
        monkeypatch.setattr(settings, name, str(public_key))


def test_sales_stays_closed_by_default_even_with_a_logged_in_user(db, monkeypatch):
    user = User(username="checkout-closed", password="x", role="user", status=1)
    db.add(user)
    db.commit()
    monkeypatch.setattr(settings, "billing_sales_enabled", False)

    with pytest.raises(HTTPException) as error:
        billing.create_payment_order(
            billing.OrderRequest(product="personal_credits", quantity=1, channel="alipay",
                                 client_request_id="closed-req"), db=db, user=user,
        )

    assert error.value.status_code == 503
    assert db.query(BillingOrder).count() == 0


def test_checkout_stays_closed_when_current_model_pricing_is_not_ready(db, monkeypatch, tmp_path):
    _enable_fake_sales(monkeypatch, tmp_path)
    user = User(username="checkout-no-pricing", password="x", role="user", status=1)
    db.add(user)
    db.commit()
    monkeypatch.setattr(
        billing.billing_ledger_service,
        "active_pricing_metadata",
        lambda _db: {"model_pricing_ready": False},
    )
    monkeypatch.setattr(
        billing, "_provider_order",
        lambda order: {"payment_code_url": "https://qr.alipay.com/test", "provider_order_id": order.order_no},
    )

    with pytest.raises(HTTPException) as error:
        billing.create_payment_order(
            billing.OrderRequest(product="personal_credits", quantity=1, channel="alipay",
                                 client_request_id="checkout-no-pricing-request"),
            db=db,
            user=user,
        )

    assert error.value.status_code == 503
    assert db.query(BillingOrder).count() == 0


def test_checkout_stays_closed_when_current_pricing_catalog_is_unavailable(db, monkeypatch, tmp_path):
    _enable_fake_sales(monkeypatch, tmp_path)
    user = User(username="checkout-no-catalog", password="x", role="user", status=1)
    db.add(user)
    db.commit()

    def fail_catalog(_db):
        raise billing_ledger_service.BillingError("当前没有可用的费率目录")

    monkeypatch.setattr(billing.billing_ledger_service, "active_pricing_metadata", fail_catalog)
    monkeypatch.setattr(billing, "_provider_order", lambda _order: pytest.fail("不得调用支付渠道"))

    with pytest.raises(HTTPException) as error:
        billing.create_payment_order(
            billing.OrderRequest(product="personal_credits", quantity=1, channel="alipay",
                                 client_request_id="checkout-no-catalog-request"),
            db=db,
            user=user,
        )

    assert error.value.status_code == 503
    assert db.query(BillingOrder).count() == 0


def test_checkout_uses_server_price_reuses_order_and_returns_own_code_only(db, monkeypatch, tmp_path):
    _enable_fake_sales(monkeypatch, tmp_path)
    user = User(username="checkout-open", password="x", role="user", status=1)
    outsider = User(username="checkout-outsider", password="x", role="user", status=1)
    db.add_all([user, outsider])
    db.commit()
    calls = []

    def fake_provider(order):
        calls.append(order.order_no)
        return {"payment_code_url": "https://qr.alipay.com/test", "provider_order_id": order.order_no}

    monkeypatch.setattr(billing, "_provider_order", fake_provider)
    payload = billing.OrderRequest(
        product="personal_credits", quantity=1, channel="alipay", client_request_id="checkout-request-1"
    )
    first = billing.create_payment_order(payload, db=db, user=user).data
    replay = billing.create_payment_order(payload, db=db, user=user).data

    assert first["order_no"] == replay["order_no"]
    assert first["amount_fen"] == 400
    assert first["payment_status"] == "ready"
    assert first["payment_code_url"] == "https://qr.alipay.com/test"
    assert calls == [first["order_no"]]
    owner = _authenticated_actor(db, user)
    assert billing.order_detail(first["order_no"], db=db, user=owner).data["payment_code_url"] == first["payment_code_url"]
    with pytest.raises(HTTPException) as error:
        billing.order_detail(first["order_no"], db=db, user=_authenticated_actor(db, outsider))
    assert error.value.status_code == 404


def test_checkout_rejects_stale_confirmed_price_before_creating_order(db, monkeypatch, tmp_path):
    _enable_fake_sales(monkeypatch, tmp_path)
    user = User(username="checkout-stale-quote", password="x", role="user", status=1)
    db.add(user)
    db.commit()
    monkeypatch.setattr(billing, "_provider_order", lambda _order: pytest.fail("报价失效时不得创建渠道订单"))
    catalog = billing_checkout_service._active_credit_pack_catalog(db)
    payload = billing.OrderRequest(
        product="personal_credits", quantity=1, channel="alipay",
        client_request_id="checkout-stale-quote-request",
        expected_pricing_version=catalog.version_key, expected_amount_fen=401,
    )

    with pytest.raises(HTTPException) as error:
        billing.create_payment_order(payload, db=db, user=user)

    assert error.value.status_code == 409
    assert error.value.detail["code"] == "PRICING_CHANGED"
    assert db.query(BillingOrder).count() == 0


def test_alipay_sandbox_mode_is_forwarded_to_preorder_and_never_uses_arbitrary_url(monkeypatch, tmp_path):
    _enable_fake_sales(monkeypatch, tmp_path)
    monkeypatch.setattr(settings, "alipay_gateway_mode", "sandbox")
    from app.services import billing_payment_gateway

    captured = {}

    def fake_preorder(**kwargs):
        captured.update(kwargs)
        return {"payment_code_url": "https://qr.alipay.com/test", "provider_order_id": "sandbox-order"}

    monkeypatch.setattr(billing_payment_gateway, "create_alipay_preorder", fake_preorder)
    order = SimpleNamespace(channel="alipay", product="personal_credits", order_no="sandbox-order", amount_fen=400)

    result = billing._provider_order(order)

    assert result["provider_order_id"] == "sandbox-order"
    assert captured["sandbox"] is True
    assert "gateway" not in captured


def test_alipay_sandbox_mode_is_forwarded_to_reconciliation_and_refund_calls(monkeypatch, tmp_path):
    _enable_fake_sales(monkeypatch, tmp_path)
    monkeypatch.setattr(settings, "alipay_gateway_mode", "sandbox")
    from app.services import billing_payment_gateway

    calls = []

    def fake_call(name):
        def capture(**kwargs):
            calls.append((name, kwargs))
            return {"state": "UNKNOWN"}
        return capture

    for name in (
        "query_alipay_trade", "close_alipay_trade", "create_alipay_refund", "query_alipay_refund",
    ):
        monkeypatch.setattr(billing_payment_gateway, name, fake_call(name))

    order = SimpleNamespace(channel="alipay", product="personal_credits", order_no="sandbox-order", amount_fen=400)
    refund = SimpleNamespace(refund_no="sandbox-refund", amount_fen=100, reason="test")
    billing._provider_trade_query(order)
    billing._provider_close_trade(order)
    billing._provider_refund(order, refund)
    billing._provider_refund_query(order, refund)

    assert [name for name, _kwargs in calls] == [
        "query_alipay_trade", "close_alipay_trade", "create_alipay_refund", "query_alipay_refund",
    ]
    assert all(kwargs["sandbox"] is True for _name, kwargs in calls)


def test_checkout_does_not_retry_provider_order_with_same_idempotency_key(db, monkeypatch, tmp_path):
    _enable_fake_sales(monkeypatch, tmp_path)
    user = User(username="checkout-unknown", password="x", role="user", status=1)
    db.add(user)
    db.commit()
    monkeypatch.setattr(
        billing, "_provider_order", lambda order: (_ for _ in ()).throw(TimeoutError("network state unknown"))
    )
    payload = billing.OrderRequest(
        product="personal_credits", quantity=1, channel="alipay", client_request_id="checkout-unknown-request"
    )

    with pytest.raises(HTTPException) as first_error:
        billing.create_payment_order(payload, db=db, user=user)
    order = db.query(BillingOrder).one()
    assert first_error.value.status_code == 502
    assert order.payment_status == "unknown"
    with pytest.raises(HTTPException) as retry_error:
        billing.create_payment_order(payload, db=db, user=user)
    assert retry_error.value.status_code == 409
    assert db.query(BillingOrder).count() == 1


def test_enterprise_order_history_is_company_scoped_and_usable_by_admin(db):
    owner = User(username="company-order-owner", password="x", role="user", status=1)
    admin = User(username="company-order-admin", password="x", role="user", status=1)
    employee = User(username="company-order-employee", password="x", role="user", status=1)
    outsider = User(username="company-order-outsider", password="x", role="user", status=1)
    db.add_all([owner, admin, employee, outsider])
    db.flush()
    company = Enterprise(name="企业账务", owner_id=owner.id, seat_limit=5, status="active",
                         paid_order_id="enterprise-order-history")
    other = Enterprise(name="其他企业", owner_id=outsider.id, seat_limit=2, status="active",
                       paid_order_id="other-enterprise-order-history")
    db.add_all([company, other])
    db.flush()
    db.add_all([
        EnterpriseMember(enterprise_id=company.id, user_id=owner.id, role="owner", status="active"),
        EnterpriseMember(enterprise_id=company.id, user_id=admin.id, role="admin", status="active"),
        EnterpriseMember(enterprise_id=company.id, user_id=employee.id, role="member", status="active"),
        EnterpriseMember(enterprise_id=other.id, user_id=outsider.id, role="owner", status="active"),
        BillingOrder(order_no="company-created-order", user_id=owner.id, enterprise_id=company.id,
                     product="enterprise_create", amount_fen=34500, quantity=5, channel="alipay",
                     status="paid", payment_status="paid"),
        BillingOrder(order_no="admin-recharge-order", user_id=admin.id, enterprise_id=company.id,
                     product="enterprise_credits", amount_fen=400, quantity=1, channel="wechat",
                     status="paid", payment_status="paid"),
        BillingOrder(order_no="other-company-order", user_id=outsider.id, enterprise_id=other.id,
                     product="enterprise_credits", amount_fen=400, quantity=1, channel="wechat",
                     status="paid", payment_status="paid"),
    ])
    db.commit()

    rows = billing.enterprise_orders(company.id, db=db, user=admin).data

    assert {row["order_no"] for row in rows} == {"company-created-order", "admin-recharge-order"}
    assert all(row["enterprise_id"] == company.id for row in rows)
    detail = billing.order_detail("company-created-order", db=db, user=_authenticated_actor(db, admin)).data
    assert detail["enterprise_id"] == company.id

    with pytest.raises(ForbiddenError):
        billing.enterprise_orders(company.id, db=db, user=employee)
    with pytest.raises(ForbiddenError):
        billing.enterprise_orders(company.id, db=db, user=outsider)



@pytest.fixture
def order_http():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    session_factory = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)
    app = FastAPI()
    app.include_router(billing.router)
    app.include_router(enterprise_org.router, prefix="/enterprises")

    def test_db():
        with session_factory() as session:
            yield session

    def test_user(x_actor: int = Header()):
        with session_factory() as session:
            actor = session.get(User, x_actor)
            if actor is None:
                raise HTTPException(status_code=401, detail="缺少测试账号")
            return _authenticated_actor(session, actor)

    app.dependency_overrides[get_db] = test_db
    app.dependency_overrides[get_current_user] = test_user
    try:
        with session_factory() as db, TestClient(app) as client:
            billing_rate_catalog_service.seed_test_baseline(db)
            db.commit()
            yield db, client
    finally:
        engine.dispose()


def _wallet_buy_http(client, *, actor_id, request_id, **fields):
    headers = {"x-actor": str(actor_id)}
    response = client.post("/billing/wallet/subscriptions/quote", headers=headers, json=fields)
    assert response.status_code == 200, response.text
    quote = response.json()["data"]
    response = client.post("/billing/wallet/subscriptions/purchase", headers=headers, json={
        **fields, "client_request_id": request_id,
        "expected_pricing_version": quote["pricing_version"], "expected_amount_milli": quote["amount_milli"],
    })
    assert response.status_code == 200, response.text
    return response.json()["data"]


def test_wallet_enterprise_renewal_order_detail_restores_the_paid_period(order_http):
    db, client = order_http
    owner, manager, member, outsider = [
        User(username=f"renewal-period-{role}", password="x", role="user", status=1)
        for role in ("owner", "manager", "member", "outsider")
    ]
    db.add_all([owner, manager, member, outsider])
    db.flush()
    personal = billing_ledger_service.get_or_create_wallet(db, "user", owner.id)
    billing_ledger_service.grant(db, wallet_id=personal.id, grant_key="renewal-test-personal",
                                 kind="purchase", amount_milli=60_000_000)
    db.commit()

    created = _wallet_buy_http(client, actor_id=owner.id, request_id="company-term-initial",
                               product="enterprise_create", quantity=3, enterprise_name="周期测试企业")
    enterprise_id = created["enterprise_id"]
    company_wallet = billing_ledger_service.get_or_create_wallet(db, "enterprise", enterprise_id)
    billing_ledger_service.grant(db, wallet_id=company_wallet.id, grant_key="renewal-test-enterprise",
                                 kind="purchase", amount_milli=40_000_000)
    db.add_all([
        EnterpriseMember(enterprise_id=enterprise_id, user_id=manager.id, role="admin", status="active"),
        EnterpriseMember(enterprise_id=enterprise_id, user_id=member.id, role="member", status="active"),
    ])
    db.commit()

    renewed = _wallet_buy_http(client, actor_id=owner.id, request_id="company-term-renewal",
                               product="enterprise_renew", quantity=2, enterprise_id=enterprise_id)
    assert renewed["starts_at"] == created["ends_at"]
    assert renewed["starts_at"] < renewed["ends_at"]
    assert renewed["status"] == "paid"
    url = f'/billing/orders/{renewed["order_no"]}'
    for actor in (owner, manager):
        response = client.get(url, headers={"x-actor": str(actor.id)})
        assert response.status_code == 200, response.text
        detail = response.json()["data"]
        for key in ("starts_at", "ends_at", "amount_milli", "status", "quantity"):
            assert detail[key] == renewed[key]
    for actor in (member, outsider):
        assert client.get(url, headers={"x-actor": str(actor.id)}).status_code == 404



def test_former_owner_can_read_only_their_verified_personal_wallet_receipt(order_http):
    db, client = order_http
    buyer, new_owner, outsider = [
        User(username=f"personal-receipt-{role}", password="x", role="user", status=1)
        for role in ("buyer", "successor", "outsider")
    ]
    db.add_all([buyer, new_owner, outsider])
    db.flush()
    payer = billing_ledger_service.get_or_create_wallet(db, "user", buyer.id)
    billing_ledger_service.grant(db, wallet_id=payer.id, grant_key="historical-receipt-personal",
                                 kind="purchase", amount_milli=40_000_000)
    db.commit()
    old_headers = {"x-actor": str(buyer.id)}
    new_headers = {"x-actor": str(new_owner.id)}
    first = _wallet_buy_http(client, actor_id=buyer.id, request_id="original-company-order",
                             product="enterprise_create", quantity=2, enterprise_name="历史收据企业")
    enterprise_id = first["enterprise_id"]
    company_wallet = billing_ledger_service.get_or_create_wallet(db, "enterprise", enterprise_id)
    billing_ledger_service.grant(db, wallet_id=company_wallet.id, grant_key="historical-receipt-company",
                                 kind="purchase", amount_milli=20_000_000)
    db.add(EnterpriseMember(enterprise_id=enterprise_id, user_id=new_owner.id, role="member", status="active"))
    cash = BillingOrder(order_no="historical-receipt-cash", user_id=buyer.id, enterprise_id=enterprise_id,
                        product="enterprise_create", amount_fen=13_800, quantity=2, channel="alipay",
                        status="paid", payment_status="paid", payment_code_url="https://pay.test/old-order")
    db.add(cash)
    db.add(BillingPaymentEvent(channel="alipay", trade_id="historical-verified-cash",
                               order_no=cash.order_no, amount_fen=cash.amount_fen))
    db.commit()
    renewal = _wallet_buy_http(client, actor_id=buyer.id, request_id="company-wallet-renewal-history",
                               product="enterprise_renew", quantity=1, enterprise_id=enterprise_id)

    receipt_no = first["order_no"]
    detail_url = f"/billing/orders/{receipt_no}"

    def order_access():
        response = client.get("/billing/orders", headers=old_headers)
        assert response.status_code == 200
        return {item["order_no"]: item["detail_access"] for item in response.json()["data"]}

    response = client.get(detail_url, headers=old_headers)
    assert response.status_code == 200
    assert response.json()["data"]["enterprise_id"] == enterprise_id
    assert order_access() == {receipt_no: "order", renewal["order_no"]: "order", cash.order_no: "order"}
    transfer = client.post(f"/enterprises/{enterprise_id}/owner-transfer", headers=old_headers,
                           json={"user_id": new_owner.id})
    assert transfer.status_code == 200, transfer.text
    remove = client.delete(f"/enterprises/{enterprise_id}/members/{buyer.id}", headers=new_headers)
    assert remove.status_code == 200, remove.text

    response = client.get(detail_url, headers=old_headers)
    assert response.status_code == 200, response.text
    detail = response.json()["data"]
    assert detail == {
        "order_no": receipt_no, "product": "enterprise_create", "quantity": 2, "channel": "wallet",
        "status": "paid", "payment_status": "paid", "amount_fen": 0, "amount_milli": first["amount_milli"],
        "created_at": first["created_at"], "paid_at": first["created_at"],
        "starts_at": first["starts_at"], "ends_at": first["ends_at"], "detail_access": "personal_receipt",
    }
    assert order_access() == {receipt_no: "personal_receipt", renewal["order_no"]: "unavailable",
                              cash.order_no: "unavailable"}
    assert client.get(detail_url, headers=new_headers).json()["data"]["enterprise_id"] == enterprise_id
    assert client.get(detail_url, headers={"x-actor": str(outsider.id)}).status_code == 404
    assert client.get(f'/billing/orders/{renewal["order_no"]}', headers=old_headers).status_code == 404
    assert client.get(f"/billing/orders/{cash.order_no}", headers=old_headers).status_code == 404
    assert client.post(detail_url + "/refresh", headers=old_headers).status_code == 404
    assert client.post(detail_url + "/cancel", headers=old_headers).status_code == 404
    assert client.get(detail_url + "/refunds", headers=old_headers).status_code == 404
    assert client.post(detail_url + "/refunds", headers=old_headers, json={"reason": "历史订单"}).status_code == 404

    paid = db.query(BillingOrder).filter_by(order_no=receipt_no).one()
    paid.status = paid.payment_status = "refunded"
    db.commit()
    assert client.get(detail_url, headers=old_headers).status_code == 404
    assert order_access()[receipt_no] == "unavailable"
    paid.status = paid.payment_status = "paid"
    db.commit()
    debit = db.query(BillingWalletSubscriptionDebit).filter_by(order_no=receipt_no).one()
    part = db.query(BillingWalletSubscriptionDebitPart).filter_by(debit_id=debit.id).one()
    part.amount_milli -= 1
    db.commit()
    assert client.get(detail_url, headers=old_headers).status_code == 404
    assert order_access()[receipt_no] == "unavailable"



def test_former_owner_can_read_verified_refunded_wallet_receipt_without_refund_authority(order_http):
    db, client = order_http
    payer = User(username="refund-former-owner", password="x", role="user", status=1)
    successor = User(username="refund-new-owner", password="x", role="user", status=1)
    reviewer = User(username="admin", password="x", role="super_admin", status=1)
    reviewer_role = Role(name="超级管理员", code="super_admin", status="active", sort=40, is_builtin=1)
    db.add_all([payer, successor, reviewer, reviewer_role])
    db.flush()
    db.add(UserRole(user_id=reviewer.id, role_id=reviewer_role.id))
    wallet = billing_ledger_service.get_or_create_wallet(db, "user", payer.id)
    different_wallet = billing_ledger_service.get_or_create_wallet(db, "user", successor.id)
    expires_at = datetime.now(timezone.utc) + timedelta(days=60)
    billing_ledger_service.grant(db, wallet_id=wallet.id, grant_key="refunded-receipt-expiring",
                                 kind="trial", amount_milli=10_000_000, expires_at=expires_at)
    billing_ledger_service.grant(db, wallet_id=wallet.id, grant_key="refunded-receipt-cleared",
                                 kind="purchase", amount_milli=30_000_000)
    db.commit()
    first = _wallet_buy_http(client, actor_id=payer.id, request_id="refundable-company-first-order",
                             product="enterprise_create", quantity=2, enterprise_name="退款收据企业")
    enterprise_id = first["enterprise_id"]
    db.add(EnterpriseMember(enterprise_id=enterprise_id, user_id=successor.id, role="member", status="active"))
    db.commit()
    payer_headers = {"x-actor": str(payer.id)}
    successor_headers = {"x-actor": str(successor.id)}
    reviewer_headers = {"x-actor": str(reviewer.id)}
    transfer = client.post(f"/enterprises/{enterprise_id}/owner-transfer", headers=payer_headers,
                           json={"user_id": successor.id})
    assert transfer.status_code == 200, transfer.text
    remove = client.delete(f"/enterprises/{enterprise_id}/members/{payer.id}", headers=successor_headers)
    assert remove.status_code == 200, remove.text

    detail_url = f'/billing/orders/{first["order_no"]}'

    def visible_receipt():
        return client.get(detail_url, headers=payer_headers)

    def detail_access():
        response = client.get("/billing/orders", headers=payer_headers)
        assert response.status_code == 200
        return next(row["detail_access"] for row in response.json()["data"] if row["order_no"] == first["order_no"])

    request = client.post(detail_url + "/refunds", headers=successor_headers, json={"reason": "首购未使用"})
    assert request.status_code == 200, request.text
    refund = request.json()["data"]
    assert refund["status"] == "manual_review"
    assert "refunded_milli" not in visible_receipt().json()["data"]
    decision = client.post(f'/billing/admin/refunds/{refund["refund_no"]}/decision', headers=reviewer_headers,
                           json={"decision": "approve", "reason": "核验原扣款", "confirm_wallet_review": True})
    assert decision.status_code == 200, decision.text
    approved = decision.json()["data"]
    assert approved["status"] == "succeeded"

    response = visible_receipt()
    assert response.status_code == 200, response.text
    assert response.json()["data"] == {
        "order_no": first["order_no"], "product": "enterprise_create", "quantity": 2, "channel": "wallet",
        "status": "refunded", "payment_status": "refunded", "amount_fen": 0, "amount_milli": first["amount_milli"],
        "created_at": first["created_at"], "paid_at": first["created_at"],
        "starts_at": first["starts_at"], "ends_at": first["ends_at"], "detail_access": "personal_receipt",
        "refund_no": approved["refund_no"], "refunded_at": approved["completed_at"],
        "refunded_milli": first["amount_milli"],
    }
    exact_order = client.get(detail_url + "?amount_format=decimal_string", headers=payer_headers)
    assert exact_order.json()["data"] == {
        **response.json()["data"], "amount_fen": "0", "amount_milli": str(first["amount_milli"]),
        "refunded_milli": str(first["amount_milli"]),
    }
    refund_url = detail_url + "/refunds"
    raw_refund = client.get(refund_url, headers=successor_headers).json()["data"]
    exact_refund = client.get(refund_url + "?amount_format=decimal_string", headers=successor_headers).json()["data"]
    assert exact_refund == {**raw_refund, "amount_fen": "0", "amount_milli": str(first["amount_milli"])}
    assert client.get(refund_url + "?amount_format=decimal_string", headers=payer_headers).status_code == 404
    assert detail_access() == "personal_receipt"
    assert client.post(detail_url + "/refresh", headers=payer_headers).status_code == 404
    assert client.post(detail_url + "/cancel", headers=payer_headers).status_code == 404
    assert client.get(detail_url + "/refunds", headers=payer_headers).status_code == 404
    assert client.post(detail_url + "/refunds", headers=payer_headers, json={"reason": "另一笔"}).status_code == 404
    assert db.query(BillingRefund).count() == 1

    debit = db.query(BillingWalletSubscriptionDebit).filter_by(order_no=first["order_no"]).one()
    parts = db.query(BillingWalletSubscriptionDebitPart).filter_by(debit_id=debit.id).all()
    assert len(parts) == 2 and sum(part.amount_milli for part in parts) == debit.amount_milli
    returns = [
        db.query(BillingCreditBatch).filter_by(grant_key=f'wallet-refund:{approved["refund_no"]}:{part.id}').one()
        for part in parts
    ]
    for part, returned in zip(parts, returns):
        source = db.get(BillingCreditBatch, part.batch_id)
        assert (returned.wallet_id, returned.kind, returned.issued_milli, returned.expires_at) == (
            wallet.id, "wallet_refund", part.amount_milli, source.expires_at,
        )
        returned.remaining_milli = 0
    db.commit()
    assert visible_receipt().status_code == 200

    returns[0].wallet_id = different_wallet.id
    db.commit()
    assert visible_receipt().status_code == 404
    assert detail_access() == "unavailable"

    returns[0].wallet_id = wallet.id
    db.delete(returns[1])
    db.commit()
    assert visible_receipt().status_code == 404
    assert detail_access() == "unavailable"


def test_order_detail_reads_cash_subscription_period_but_never_fabricates_dates(order_http, monkeypatch):
    db, client = order_http
    buyer = User(username="cash-order-period", password="x", role="user", status=1)
    db.add_all([buyer, Role(name="审查员", code="reviewer", status="active", sort=20, is_builtin=1)])
    db.flush()
    subscription = billing_checkout_service.create_order(
        db, user_id=buyer.id, product="reviewer_month", quantity=1, channel="alipay",
    )
    pending = billing_checkout_service.create_order(
        db, user_id=buyer.id, product="reviewer_month", quantity=1, channel="alipay",
    )
    topup = billing_checkout_service.create_order(
        db, user_id=buyer.id, product="personal_credits", quantity=1, channel="alipay",
    )
    db.commit()
    headers = {"x-actor": str(buyer.id)}
    monkeypatch.setattr(billing, "_gateway_configured", lambda _channel: True)
    monkeypatch.setattr(billing, "_provider_trade_query", lambda order: {
        "state": "TRADE_SUCCESS", "order_no": order.order_no,
        "trade_id": f"test-paid-{order.order_no}", "amount_fen": order.amount_fen,
    })
    refreshed_by_order = {}
    for paid_order in (subscription, topup):
        response = client.post(f"/billing/orders/{paid_order.order_no}/refresh", headers=headers)
        assert response.status_code == 200, response.text
        refreshed = response.json()["data"]
        assert refreshed["status"] == "paid"
        refreshed_by_order[paid_order.order_no] = refreshed

    period = db.query(BillingSubscriptionPeriod).filter_by(order_no=subscription.order_no).one()
    response = client.get(f"/billing/orders/{subscription.order_no}", headers=headers)
    assert response.status_code == 200, response.text
    detail = response.json()["data"]
    assert detail["starts_at"] == period.starts_at.isoformat() + "Z"
    assert detail["ends_at"] == period.ends_at.isoformat() + "Z"
    assert refreshed_by_order[subscription.order_no] == detail

    monkeypatch.setattr(billing, "_provider_trade_query", lambda _order: pytest.fail("已支付订单不应再次查渠道"))
    refresh = client.post(f"/billing/orders/{subscription.order_no}/refresh", headers=headers)
    assert refresh.status_code == 200
    assert refresh.json()["data"] == detail
    assert "starts_at" not in refreshed_by_order[topup.order_no]
    assert "ends_at" not in refreshed_by_order[topup.order_no]

    for no_period in (pending, topup):
        response = client.get(f"/billing/orders/{no_period.order_no}", headers=headers)
        assert response.status_code == 200, response.text
        detail = response.json()["data"]
        assert "starts_at" not in detail and "ends_at" not in detail


def test_status_refresh_only_grants_after_provider_query_confirms_payment(db, monkeypatch):
    user = User(username="checkout-refresh", password="x", role="user", status=1)
    db.add(user)
    db.commit()
    order = billing_checkout_service.create_order(db, user_id=user.id, product="personal_credits",
                                                 quantity=2, channel="alipay")
    order.payment_status = "unknown"
    db.commit()
    monkeypatch.setattr(billing, "_gateway_configured", lambda channel: True)
    monkeypatch.setattr(billing, "_provider_trade_query", lambda row: {
        "state": "TRADE_SUCCESS", "order_no": row.order_no, "trade_id": "ali-refresh", "amount_fen": 800,
    })

    result = billing.refresh_order_status(order.order_no, db=db, user=user).data

    assert result["status"] == "paid" and result["payment_status"] == "paid"
    assert db.query(BillingPaymentEvent).filter_by(order_no=order.order_no).count() == 1
    wallet = billing_ledger_service.get_or_create_wallet(db, "user", user.id)
    assert billing_ledger_service.available_milli(db, wallet.id) == 2_000_000


def test_cancel_queries_first_and_only_closes_confirmed_unpaid_order(db, monkeypatch):
    user = User(username="checkout-cancel", password="x", role="user", status=1)
    db.add(user)
    db.commit()
    order = billing_checkout_service.create_order(db, user_id=user.id, product="personal_credits",
                                                 quantity=1, channel="wechat")
    order.payment_status = "ready"
    db.commit()
    calls = []
    monkeypatch.setattr(billing, "_gateway_configured", lambda channel: True)
    monkeypatch.setattr(billing, "_provider_trade_query", lambda row: {
        "state": "NOTPAY", "order_no": row.order_no,
    })
    monkeypatch.setattr(billing, "_provider_close_trade", lambda row: calls.append(row.order_no))

    result = billing.cancel_payment_order(order.order_no, db=db, user=user).data

    assert calls == [order.order_no]
    assert result["status"] == "cancelled" and result["payment_status"] == "closed"
    assert db.query(BillingPaymentEvent).filter_by(order_no=order.order_no).count() == 0


def test_refund_admin_execution_keeps_credit_locked_until_reconciled_success(db, monkeypatch):
    user = User(username="refund-api-user", password="x", role="user", status=1)
    admin = User(username="refund-api-admin", password="x", role="super_admin", status=1)
    db.add_all([user, admin])
    db.commit()
    order = billing_checkout_service.create_order(db, user_id=user.id, product="personal_credits",
                                                 quantity=1, channel="alipay")
    order.status = "paid"
    order.payment_status = "paid"
    db.add(BillingPaymentEvent(channel="alipay", trade_id="ali-refund-api", order_no=order.order_no,
                               amount_fen=order.amount_fen))
    wallet = billing_ledger_service.get_or_create_wallet(db, "user", user.id)
    billing_ledger_service.grant(db, wallet_id=wallet.id, grant_key=f"order:{order.order_no}", kind="purchase",
                                 amount_milli=1_000_000)
    db.commit()
    monkeypatch.setattr(billing, "_gateway_configured", lambda channel: True)
    monkeypatch.setattr(billing, "_provider_refund", lambda order, refund: {"state": "UNKNOWN"})
    monkeypatch.setattr(billing, "_provider_refund_query", lambda order, refund: {
        "state": "SUCCESS", "provider_refund_id": "ali-refund-api-result",
    })

    requested = billing.request_order_refund(
        order.order_no, billing.RefundRequest(reason="未使用积分"), db=db, user=user,
    ).data
    assert requested["status"] == "requested"
    started = billing.execute_refund(requested["refund_no"], db=db, admin=admin).data
    assert started["status"] == "unknown"
    assert billing_ledger_service.available_milli(db, wallet.id) == 0
    refund = db.query(billing.BillingRefund).filter_by(refund_no=requested["refund_no"]).one()
    refund.updated_at -= timedelta(seconds=16)
    db.commit()
    completed = billing.reconcile_refund(requested["refund_no"], db=db, _admin=admin).data
    db.refresh(order)
    assert completed["status"] == "succeeded"
    assert order.status == "refunded" and order.payment_status == "refunded"
    assert billing_ledger_service.available_milli(db, wallet.id) == 0


def test_refund_create_snapshot_conflict_keeps_processing_and_requires_query(db, monkeypatch):
    user = User(username="refund-snapshot-user", password="x", role="user", status=1)
    admin = User(username="refund-snapshot-admin", password="x", role="super_admin", status=1)
    db.add_all([user, admin])
    db.commit()
    order = billing_checkout_service.create_order(db, user_id=user.id, product="personal_credits",
                                                  quantity=1, channel="alipay")
    order.status = order.payment_status = "paid"
    db.add(BillingPaymentEvent(channel="alipay", trade_id="refund-snapshot-trade", order_no=order.order_no,
                               amount_fen=order.amount_fen))
    wallet = billing_ledger_service.get_or_create_wallet(db, "user", user.id)
    billing_ledger_service.grant(db, wallet_id=wallet.id, grant_key=f"order:{order.order_no}", kind="purchase",
                                 amount_milli=1_000_000)
    refund = billing_checkout_service.request_refund(db, order_no=order.order_no, requester_id=user.id, reason="退款")
    db.commit()
    calls = []
    monkeypatch.setattr(billing, "_gateway_configured", lambda _channel: True)
    monkeypatch.setattr(billing, "_provider_refund", lambda *_args: calls.append("sent") or {"state": "SUCCESS"})
    monkeypatch.setattr(billing_checkout_service, "update_refund_result", lambda *_args, **_kwargs: (
        _ for _ in ()
    ).throw(billing_ledger_service.RetryableWalletSnapshot("积分账本刚发生变化，请重试")))
    with pytest.raises(HTTPException) as failed:
        billing.execute_refund(refund.refund_no, db=db, admin=admin)
    assert failed.value.status_code == 409 and "查单" in failed.value.detail
    db.refresh(refund)
    batch = db.query(BillingCreditBatch).filter_by(grant_key=f"order:{order.order_no}").one()
    assert refund.status == "processing" and refund.attempt_count == 1
    assert batch.refund_reserved_milli == 1_000_000 and calls == ["sent"]


def test_legacy_failed_refund_with_missing_evidence_can_only_reconcile(db, monkeypatch):
    user = User(username="legacy-refund-api-user", password="x", role="user", status=1)
    admin = User(username="legacy-refund-api-admin", password="x", role="super_admin", status=1)
    db.add_all([user, admin])
    db.commit()
    order = billing_checkout_service.create_order(db, user_id=user.id, product="personal_credits",
                                                 quantity=1, channel="alipay")
    order.status = order.payment_status = "paid"
    db.add(BillingPaymentEvent(channel="alipay", trade_id="ali-legacy-refund", order_no=order.order_no,
                               amount_fen=order.amount_fen))
    wallet = billing_ledger_service.get_or_create_wallet(db, "user", user.id)
    billing_ledger_service.grant(db, wallet_id=wallet.id, grant_key=f"order:{order.order_no}", kind="purchase",
                                 amount_milli=1_000_000)
    refund = billing_checkout_service.request_refund(db, order_no=order.order_no, requester_id=user.id, reason="退款")
    billing_checkout_service.prepare_refund(db, refund_no=refund.refund_no, admin_id=admin.id)
    batch = db.query(BillingCreditBatch).filter_by(grant_key=f"order:{order.order_no}").one()
    batch.refund_reserved_milli = 0  # Preserve what historical code left, do not infer a hold.
    refund.status = "failed"
    refund.provider_status = "FAILED"
    refund.refund_creation_attempt = None
    refund.reconciliation_query_attempt = None
    refund.updated_at -= timedelta(seconds=16)
    db.commit()
    assert billing._refund_view(refund)["requires_reconciliation"] is True
    with pytest.raises(HTTPException) as refused:
        billing.execute_refund(refund.refund_no, db=db, admin=admin)
    assert refused.value.status_code == 409
    monkeypatch.setattr(billing, "_gateway_configured", lambda channel: True)
    monkeypatch.setattr(billing, "_provider_refund_query", lambda order, refund: {"state": "FAILED"})
    result = billing.reconcile_refund(refund.refund_no, db=db, _admin=admin).data
    assert result["status"] == "unknown"
    assert order.status == "paid" and batch.refund_reserved_milli == 0


def test_manual_subscription_refund_requires_admin_decision_then_reconciles_same_refund(db, monkeypatch):
    user = User(username="manual-refund-reviewer", password="x", role="user", status=1)
    admin = User(username="manual-refund-platform-admin", password="x", role="super_admin", status=1)
    reviewer = User(username="manual-refund-independent-reviewer", password="x", role="admin", status=1)
    admin_role = Role(name="管理员", code="admin", status="active", sort=30, is_builtin=1)
    db.add_all([user, admin, reviewer, admin_role,
                Role(name="普通用户", code="user", status="active", sort=10, is_builtin=1),
                Role(name="审查员", code="reviewer", status="active", sort=20, is_builtin=1)])
    db.commit()
    db.add(UserRole(user_id=reviewer.id, role_id=admin_role.id))
    db.flush()
    billing.billing_refund_reviewer_service.set_reviewer(
        db, actor_id=admin.id, user_id=reviewer.id, active=True, reason="委任退款复核",
    )
    db.commit()
    order = billing_checkout_service.create_order(
        db, user_id=user.id, product="reviewer_month", quantity=1, channel="alipay",
    )
    billing_checkout_service._apply_verified(db, order, {"trade_id": "ali-manual-review"})
    db.commit()
    requested = billing_checkout_service.request_refund(
        db, order_no=order.order_no, requester_id=user.id, reason="会员人工退款",
    )
    db.commit()
    assert requested.status == "manual_review"

    reviewed = billing.admin_decide_refund(
        requested.refund_no,
        billing.RefundDecision(decision="approve", reason="平台管理员核验通过"),
        db=db, admin=reviewer,
    ).data
    assert reviewed["status"] == "approved"
    assert reviewed["reviewed_by"] == reviewer.id
    assert reviewed["review_note"] == "平台管理员核验通过"

    calls = []
    monkeypatch.setattr(billing, "_gateway_configured", lambda _channel: True)
    monkeypatch.setattr(billing, "_provider_refund", lambda _order, refund: calls.append(refund.refund_no) or {
        "state": "UNKNOWN",
    })
    started = billing.execute_refund(requested.refund_no, db=db, admin=admin).data
    assert started["status"] == "unknown" and calls == [requested.refund_no]
    with pytest.raises(HTTPException) as error:
        billing.execute_refund(requested.refund_no, db=db, admin=admin)
    assert error.value.status_code == 409 and calls == [requested.refund_no]

    refund = db.query(billing.BillingRefund).filter_by(refund_no=requested.refund_no).one()
    refund.updated_at -= timedelta(seconds=16)
    db.commit()
    monkeypatch.setattr(billing, "_provider_refund_query", lambda _order, _refund: {
        "state": "SUCCESS", "provider_refund_id": "ali-manual-refund-success",
    })
    completed = billing.reconcile_refund(requested.refund_no, db=db, _admin=admin).data
    db.refresh(order)
    assert completed["status"] == "succeeded"
    assert order.status == "refunded"


def test_manual_review_after_provider_success_requires_success_requery_before_local_recovery(db, monkeypatch):
    user = User(username="manual-refund-recovery-user", password="x", role="user", status=1)
    admin = User(username="manual-refund-recovery-admin", password="x", role="super_admin", status=1)
    db.add_all([user, admin])
    db.commit()
    order = billing_checkout_service.create_order(
        db, user_id=user.id, product="personal_credits", quantity=1, channel="alipay",
    )
    billing_checkout_service._apply_verified(db, order, {"trade_id": "ali-recovery-source"})
    db.commit()
    refund = billing_checkout_service.request_refund(
        db, order_no=order.order_no, requester_id=user.id, reason="本地账本恢复验证",
    )
    db.commit()
    billing_checkout_service.prepare_refund(db, refund_no=refund.refund_no, admin_id=admin.id)
    db.commit()
    batch = db.query(BillingCreditBatch).filter_by(grant_key=f"order:{order.order_no}").one()
    batch.remaining_milli -= 1
    refund.updated_at -= timedelta(seconds=16)
    db.commit()
    token = billing_checkout_service.claim_refund_reconciliation(db, refund_no=refund.refund_no)
    assert token
    db.commit()
    billing_checkout_service.update_refund_result(
        db, refund_no=refund.refund_no,
        result={"state": "SUCCESS", "provider_refund_id": "ali-recovery"},
        verified_provider_query=True, reconciliation_token=token,
    )
    db.commit()
    assert refund.status == "manual_review" and refund.provider_status == "SUCCESS"
    batch.remaining_milli += 1
    refund.updated_at -= timedelta(seconds=16)
    db.commit()

    monkeypatch.setattr(billing, "_gateway_configured", lambda _channel: True)
    monkeypatch.setattr(billing, "_provider_refund_query", lambda _order, _refund: {"state": "FAILED"})
    with pytest.raises(HTTPException) as error:
        billing.reconcile_refund(refund.refund_no, db=db, _admin=admin)
    assert error.value.status_code == 409
    db.refresh(refund)
    assert refund.status == "manual_review" and refund.provider_status == "SUCCESS"

    refund.updated_at -= timedelta(seconds=16)
    db.commit()
    monkeypatch.setattr(billing, "_provider_refund_query", lambda _order, _refund: {
        "state": "SUCCESS", "provider_refund_id": "ali-recovery",
    })
    completed = billing.reconcile_refund(refund.refund_no, db=db, _admin=admin).data
    db.refresh(order)
    assert completed["status"] == "succeeded"
    assert order.status == "refunded" and order.payment_status == "refunded"


def test_refund_query_transport_failure_is_not_recorded_as_verified(db, monkeypatch):
    user = User(username="refund-query-timeout-user", password="x", role="user", status=1)
    admin = User(username="refund-query-timeout-admin", password="x", role="super_admin", status=1)
    db.add_all([user, admin])
    db.commit()
    order = billing_checkout_service.create_order(db, user_id=user.id, product="personal_credits", quantity=1,
                                                  channel="alipay")
    billing_checkout_service._apply_verified(db, order, {"trade_id": "timeout-query"})
    db.commit()
    refund = billing_checkout_service.request_refund(db, order_no=order.order_no, requester_id=user.id, reason="退款")
    billing_checkout_service.prepare_refund(db, refund_no=refund.refund_no, admin_id=admin.id)
    refund.updated_at -= timedelta(seconds=16)
    db.commit()
    monkeypatch.setattr(billing, "_gateway_configured", lambda _channel: True)
    monkeypatch.setattr(billing, "_provider_refund_query", lambda *_args: (_ for _ in ()).throw(TimeoutError()))
    with pytest.raises(HTTPException) as error:
        billing.reconcile_refund(refund.refund_no, db=db, _admin=admin)
    assert error.value.status_code == 502
    db.refresh(refund)
    assert refund.status == "processing" and refund.reconciliation_query_attempt == 0
    assert refund.reconciliation_claim_token is None


def test_refund_create_transport_failure_cannot_authorize_release(db, monkeypatch):
    user = User(username="refund-create-timeout-user", password="x", role="user", status=1)
    admin = User(username="refund-create-timeout-admin", password="x", role="super_admin", status=1)
    db.add_all([user, admin])
    db.commit()
    order = billing_checkout_service.create_order(db, user_id=user.id, product="personal_credits", quantity=1,
                                                  channel="alipay")
    billing_checkout_service._apply_verified(db, order, {"trade_id": "timeout-create"})
    refund = billing_checkout_service.request_refund(db, order_no=order.order_no, requester_id=user.id, reason="退款")
    db.commit()
    monkeypatch.setattr(billing, "_gateway_configured", lambda _channel: True)
    monkeypatch.setattr(billing, "_provider_refund", lambda *_args: (_ for _ in ()).throw(TimeoutError()))
    billing.execute_refund(refund.refund_no, db=db, admin=admin)
    assert refund.refund_creation_attempt != refund.attempt_count
    batch = db.query(BillingCreditBatch).filter_by(grant_key=f"order:{order.order_no}").one()
    refund.updated_at -= timedelta(seconds=16)
    db.commit()
    monkeypatch.setattr(billing, "_provider_refund_query", lambda *_args: {"state": "FAILED"})
    reconciled = billing.reconcile_refund(refund.refund_no, db=db, _admin=admin).data
    assert reconciled["status"] == "unknown"
    assert batch.refund_reserved_milli == batch.remaining_milli


@pytest.mark.parametrize("in_flight_state", ["PROCESSING", "UNKNOWN"])
@pytest.mark.parametrize(
    "query_state,expected_status",
    [("SUCCESS", "succeeded"), ("FAILED", "failed"), ("PROCESSING", "processing"), ("UNKNOWN", "unknown")],
)
def test_manual_review_in_flight_refund_reconciles_all_provider_states_after_ledger_repair(
    db, monkeypatch, in_flight_state, query_state, expected_status,
):
    user = User(
        username=f"manual-refund-{in_flight_state.lower()}-{query_state.lower()}-user",
        password="x", role="user", status=1,
    )
    admin = User(
        username=f"manual-refund-{in_flight_state.lower()}-{query_state.lower()}-admin",
        password="x", role="super_admin", status=1,
    )
    db.add_all([user, admin])
    db.commit()
    order = billing_checkout_service.create_order(
        db, user_id=user.id, product="personal_credits", quantity=1, channel="alipay",
    )
    billing_checkout_service._apply_verified(db, order, {"trade_id": f"ali-{in_flight_state.lower()}-source"})
    db.commit()
    refund = billing_checkout_service.request_refund(
        db, order_no=order.order_no, requester_id=user.id, reason="在途渠道账本复核",
    )
    db.commit()
    billing_checkout_service.prepare_refund(db, refund_no=refund.refund_no, admin_id=admin.id)
    db.commit()
    batch = db.query(BillingCreditBatch).filter_by(grant_key=f"order:{order.order_no}").one()
    batch.remaining_milli -= 1
    db.commit()
    billing_checkout_service.update_refund_result(
        db, refund_no=refund.refund_no, result={"state": in_flight_state},
        attempt_no=1, create_response_verified=True,
    )
    db.commit()
    assert refund.status == "manual_review" and refund.provider_status == in_flight_state

    batch.remaining_milli += 1
    refund.updated_at -= timedelta(seconds=16)
    db.commit()
    monkeypatch.setattr(billing, "_gateway_configured", lambda _channel: True)
    monkeypatch.setattr(billing, "_provider_refund_query", lambda _order, _refund: {"state": query_state})
    reconciled = billing.reconcile_refund(refund.refund_no, db=db, _admin=admin).data
    assert reconciled["status"] == expected_status
    db.refresh(batch)
    db.refresh(order)
    if query_state == "SUCCESS":
        assert order.status == "refunded" and order.payment_status == "refunded"
        assert (batch.remaining_milli, batch.refund_reserved_milli) == (0, 0)
    elif query_state in {"PROCESSING", "UNKNOWN"}:
        assert order.status == "paid"
        assert batch.refund_reserved_milli == batch.remaining_milli
    else:
        assert order.status == "paid" and batch.refund_reserved_milli == 0



@pytest.mark.parametrize(("session_state", "code"), [
    ("missing", 40101),
    ("expired", 40101),
    ("rotated", 40102),
])
def test_order_and_refund_reads_require_current_login(db, session_state, code):
    actor = User(username="receipt-session-" + session_state, password="fixture", role="user", status=1,
                 token_version=3)
    db.add(actor)
    db.flush()
    order = BillingOrder(
        order_no="session-receipt", user_id=actor.id, product="personal_credits", amount_fen=400,
        quantity=1, channel="alipay", status="paid", payment_status="paid",
    )
    db.add(order)
    db.commit()
    if session_state != "missing":
        actor = _authenticated_actor(db, actor)
    if session_state == "expired":
        actor._authenticated_token_expires_at = int(datetime.now(timezone.utc).timestamp()) - 1
    elif session_state == "rotated":
        actor.token_version += 1
        db.commit()

    for read in (billing.order_detail, billing.get_order_refund):
        with pytest.raises(AuthError) as rejected:
            read(order.order_no, db=db, user=actor)
        assert rejected.value.http_status == 401 and rejected.value.code == code


def test_order_and_refund_opt_in_preserves_exact_cash_and_unknown_credits(order_http):
    db, client = order_http
    actor = User(username="exact-cash", password="fixture", role="user", status=1)
    db.add(actor)
    db.flush()
    large_fen = 9_007_199_254_740_993
    order = BillingOrder(
        order_no="precise-cash-receipt", user_id=actor.id, product="personal_credits", amount_fen=large_fen,
        quantity=1, channel="alipay", status="paid", payment_status="paid",
    )
    db.add(order)
    db.commit()
    headers = {"x-actor": str(actor.id)}
    order_url = f"/billing/orders/{order.order_no}"
    refund_url = order_url + "/refunds"
    params = {"amount_format": "decimal_string"}
    raw = client.get(order_url, headers=headers).json()["data"]
    assert raw["amount_fen"] == large_fen and "amount_milli" not in raw and "refunded_milli" not in raw
    exact = client.get(order_url, headers=headers, params=params).json()["data"]
    assert exact == {**raw, "amount_fen": str(large_fen), "amount_milli": None, "refunded_milli": None}
    assert client.get(refund_url, headers=headers, params=params).json()["data"] is None
    assert client.get(order_url, headers=headers, params={"amount_format": "foo"}).status_code == 422

    db.add(BillingRefund(
        order_no=order.order_no, refund_no="precise-cash-return", amount_fen=large_fen,
        reason="隔离测试", status="manual_review", requested_by=actor.id,
    ))
    db.commit()
    raw_refund = client.get(refund_url, headers=headers).json()["data"]
    assert raw_refund["amount_fen"] == large_fen and raw_refund["amount_milli"] is None
    exact_refund = client.get(refund_url, headers=headers, params=params).json()["data"]
    assert exact_refund == {**raw_refund, "amount_fen": str(large_fen)}
