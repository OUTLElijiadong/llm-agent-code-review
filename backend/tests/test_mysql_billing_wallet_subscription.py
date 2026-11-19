"""Run against an explicitly supplied, loopback-only empty MySQL instance."""

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from threading import Event
from time import monotonic, sleep
from unittest.mock import patch
from uuid import uuid4

import pytest
import test_fresh_database_chain as chain
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.orm import sessionmaker

from app.core.database import get_db
from app.core.security import create_access_token
from app.main import app
from app.models.billing_ledger import BillingCreditBatch, BillingOrder, BillingPaymentEvent, BillingSubscriptionPeriod
from app.models.billing_wallet_subscription import BillingWalletSubscriptionDebit as Debit
from app.models.enterprise_org import Enterprise, EnterpriseMember
from app.models.user import User
from app.services import billing_checkout_service as checkout
from app.services import billing_ledger_service as ledger
from app.services import billing_wallet_subscription_service as wallet_service

fresh_chain = chain.fresh_chain
fresh_chain_url = chain.fresh_chain_url
verified_model_catalog = chain.verified_model_catalog


def _prepare(sessions, *, amount_milli=12_250_000):
    with sessions.begin() as db:
        user = User(username=f"wallet-sub-{uuid4().hex[:12]}", password="x", role="user", status=1)
        db.add(user)
        db.flush()
        wallet = ledger.get_or_create_wallet(db, "user", user.id)
        batch = ledger.grant(db, wallet_id=wallet.id, grant_key=f"qa:{uuid4().hex}",
                             kind="purchase", amount_milli=amount_milli)
        return user.id, wallet.id, batch.id


def _assert_enterprise_http(sessions, user_id, purchase, company_name, price):
    with sessions.begin() as db:
        outsider = User(username=f"wallet-outsider-{uuid4().hex[:12]}", password="x", role="user", status=1)
        db.add(outsider)
        db.flush()
        outsider_id = outsider.id

    def test_db():
        with sessions() as db:
            yield db

    owner_headers = {"Authorization": f"Bearer {create_access_token(user_id, 'user')}"}
    outsider_headers = {"Authorization": f"Bearer {create_access_token(outsider_id, 'user')}"}
    company_id = purchase["enterprise_id"]
    members_path = f"/api/enterprises/{company_id}/members"
    wallet_path = f"/api/billing/enterprises/{company_id}/wallet"
    mine_path = "/api/enterprises/mine"
    purchase_path = "/api/billing/wallet/subscriptions/purchase"
    checkout_payload = {
        "product": "enterprise_create",
        "quantity": 1,
        "enterprise_name": company_name,
        "client_request_id": "first",
        "expected_pricing_version": price["pricing_version"],
        "expected_amount_milli": price["amount_milli"],
    }
    client = TestClient(app)
    try:
        with patch.dict(app.dependency_overrides, {get_db: test_db}):
            replay = client.post(purchase_path, headers=owner_headers, json=checkout_payload)
            assert replay.status_code == 200, replay.text
            receipt = replay.json()["data"]
            assert (receipt["order_no"], receipt["enterprise_id"], receipt["amount_milli"]) == (
                purchase["order_no"], company_id, price["amount_milli"],
            )
            conflict = client.post(purchase_path, headers=owner_headers,
                                   json={**checkout_payload, "enterprise_name": "不同企业名称"})
            assert conflict.status_code == 409, conflict.text

            mine = client.get(mine_path, headers=owner_headers)
            assert mine.status_code == 200, mine.text
            company, = mine.json()["data"]
            assert (company["id"], company["role"], company["subscription_status"], company["seat_limit"]) == (
                company_id, "owner", "active", 1,
            )
            members = client.get(members_path, headers=owner_headers)
            assert members.status_code == 200, members.text
            member, = members.json()["data"]
            assert (member["user_id"], member["role"], member["status"]) == (user_id, "owner", "active")
            balance = client.get(wallet_path, headers=owner_headers)
            assert balance.status_code == 200, balance.text
            assert balance.json()["data"]["available_milli"] == 5_000_000

            outsider_mine = client.get(mine_path, headers=outsider_headers)
            assert outsider_mine.status_code == 200, outsider_mine.text
            assert outsider_mine.json()["data"] == []
            for path in (members_path, wallet_path):
                assert client.get(path, headers=outsider_headers).status_code == 403
    finally:
        client.close()


@pytest.mark.parametrize("product,funding,company_name", [
    ("reviewer_month", 12_250_000, None),
    ("enterprise_create", 17_250_000, "并发购买企业"),
])
@pytest.mark.parametrize("same_request", [True, False])
def test_mysql_wallet_purchase_serializes_stale_buyers(
    fresh_chain, verified_model_catalog, same_request, product, funding, company_name,
):
    sessions = sessionmaker(bind=fresh_chain, autoflush=False, expire_on_commit=False)
    user_id, wallet_id, batch_id = _prepare(sessions, amount_milli=funding)
    at = datetime.now(timezone.utc).replace(tzinfo=None, microsecond=0)
    with sessions() as db:
        price = wallet_service.quote(
            db, user_id=user_id, product=product, quantity=1, enterprise_name=company_name, now=at,
        )
    charged, release, second_read = Event(), Event(), Event()
    second_thread = []

    def purchase(db, key):
        return wallet_service.purchase(
            db, user_id=user_id, product=product, quantity=1, enterprise_name=company_name, client_request_id=key,
            expected_pricing_version=price["pricing_version"], expected_amount_milli=price["amount_milli"], now=at,
        )

    def first():
        with sessions.begin() as db:
            order = purchase(db, "first")
            charged.set()
            assert release.wait(15)
            return order

    def contender():
        with sessions.begin() as db:
            second_thread.append(db.execute(text("SELECT CONNECTION_ID()")).scalar_one())
            assert db.get(BillingCreditBatch, batch_id).remaining_milli == funding
            second_read.set()
            if same_request:
                return purchase(db, "first")
            with pytest.raises(ledger.InsufficientCredits):
                purchase(db, "second")
            return None

    with ThreadPoolExecutor(max_workers=2) as pool:
        first_job = pool.submit(first)
        assert charged.wait(10)
        try:
            contender_job = pool.submit(contender)
            assert second_read.wait(10)
            deadline = monotonic() + 8
            lock_wait = False
            while monotonic() < deadline:
                with fresh_chain.connect() as observer:
                    lock_wait = bool(observer.execute(text(
                        "SELECT COUNT(*) FROM performance_schema.data_lock_waits AS w "
                        "JOIN performance_schema.threads AS t ON t.THREAD_ID = w.REQUESTING_THREAD_ID "
                        "WHERE t.PROCESSLIST_ID = :thread"
                    ), {"thread": second_thread[0]}).scalar_one())
                if lock_wait:
                    break
                if contender_job.done():
                    contender_job.result()
                    break
                sleep(0.03)
            assert lock_wait, "第二笔扣款未在钱包行上等待"
        finally:
            release.set()
        original = first_job.result(timeout=12)
        concurrent = contender_job.result(timeout=12)
    assert concurrent == (original if same_request else None)
    if company_name is not None and same_request:
        _assert_enterprise_http(sessions, user_id, original, company_name, price)
    with sessions() as db:
        debit = db.query(Debit).filter_by(wallet_id=wallet_id).one()
        assert (debit.order_no, debit.amount_milli) == (original["order_no"], funding)
        assert db.query(BillingOrder).filter_by(user_id=user_id, channel="wallet").count() == 1
        assert db.query(BillingPaymentEvent).filter_by(order_no=original["order_no"]).count() == 0
        assert db.get(BillingCreditBatch, batch_id).remaining_milli == 0
        if company_name is not None:
            company = db.query(Enterprise).filter_by(owner_id=user_id).one()
            assert (company.id, company.name, company.paid_order_id) == (
                original["enterprise_id"], company_name, original["order_no"],
            )
            assert company.seat_limit == 1
            owner = db.query(EnterpriseMember).filter_by(enterprise_id=company.id, status="active").one()
            assert (owner.user_id, owner.role, db.get(User, user_id).role) == (user_id, "owner", "user")
            period = db.query(BillingSubscriptionPeriod).filter_by(order_no=original["order_no"]).one()
            assert (period.seats, period.credit_milli, period.granted_at) == (1, 5_000_000, at)
            company_wallet = wallet_service._find_wallet(db, "enterprise", company.id)
            assert company_wallet.id != wallet_id
            assert ledger.available_milli(db, company_wallet.id, now=at) == 5_000_000


def test_mysql_wallet_cash_request_conflict_does_not_wait_for_cash_order_lock(fresh_chain, verified_model_catalog):
    sessions = sessionmaker(bind=fresh_chain, autoflush=False, expire_on_commit=False)
    user_id, _, batch_id = _prepare(sessions)
    with sessions.begin() as db:
        cash = checkout.create_order(db, user_id=user_id, product="reviewer_month", quantity=1,
                                     channel="alipay", client_request_id="same-cash-request")
        order_id = cash.id
        price = wallet_service.quote(db, user_id=user_id, product="reviewer_month", quantity=1)

    def attempt():
        with sessions.begin() as db, pytest.raises(ledger.IdempotencyConflict):
            wallet_service.purchase(
                db, user_id=user_id, product="reviewer_month", quantity=1, client_request_id="same-cash-request",
                expected_pricing_version=price["pricing_version"], expected_amount_milli=price["amount_milli"],
            )

    with ThreadPoolExecutor(max_workers=1) as pool:
        with sessions.begin() as db:
            db.query(BillingOrder).filter_by(id=order_id).with_for_update().one()
            # Wallet acquisition must finish while another connection still holds the cash order lock.
            pool.submit(attempt).result(timeout=5)
    with sessions() as db:
        assert db.query(BillingOrder).filter_by(user_id=user_id).count() == 1
        assert db.get(BillingCreditBatch, batch_id).remaining_milli == 12_250_000


def test_mysql_two_schedulers_charge_only_once_for_due_period(fresh_chain, verified_model_catalog):
    from threading import Barrier

    sessions = sessionmaker(bind=fresh_chain, autoflush=False, expire_on_commit=False)
    user_id, wallet_id, _batch_id = _prepare(sessions)
    at = datetime.now(timezone.utc).replace(tzinfo=None, microsecond=0) + timedelta(seconds=1)
    with sessions.begin() as db:
        price = wallet_service.quote(db, user_id=user_id, product="reviewer_month", quantity=1, now=at)
        first = wallet_service.purchase(
            db, user_id=user_id, product="reviewer_month", quantity=1, client_request_id="manual",
            expected_pricing_version=price["pricing_version"], expected_amount_milli=price["amount_milli"], now=at,
        )
        ledger.grant(db, wallet_id=wallet_id, grant_key=f"qa:{uuid4().hex}",
                     kind="purchase", amount_milli=40_000_000)
        wallet_service.set_auto_renewal(db, user_id=user_id, enabled=True, quantity=1,
                                        max_amount_milli=price["amount_milli"], now=at)
    due_at = first["ends_at"] + timedelta(days=1)
    gate = Barrier(2)

    def scheduler():
        with sessions.begin() as db:
            authorization_id, = wallet_service.due_auto_renewal_ids(db, now=due_at)
            gate.wait(timeout=10)
            return wallet_service.process_auto_renewal(db, authorization_id=authorization_id, now=due_at)

    with ThreadPoolExecutor(max_workers=2) as pool:
        jobs = [pool.submit(scheduler) for _ in range(2)]
        results = [job.result(timeout=20) for job in jobs]
    assert sorted(result["status"] for result in results) == ["not_due", "paid"]
    with sessions() as db:
        debit = db.query(Debit).filter_by(wallet_id=wallet_id).filter(Debit.renews_period_id.is_not(None)).one()
        assert debit.amount_milli == price["amount_milli"]
        assert db.query(BillingOrder).filter_by(user_id=user_id, channel="wallet").count() == 2


def test_mysql_refunded_wallet_receipt_exact_parts_and_null_expiry(fresh_chain, verified_model_catalog, monkeypatch):
    from app.models.billing_ledger import BillingRefund, BillingSubscription
    from app.models.billing_wallet_subscription import BillingWalletSubscriptionDebitPart as DebitPart

    sessions = sessionmaker(bind=fresh_chain, autoflush=False, expire_on_commit=False)
    user_id, wallet_id, _ = _prepare(sessions, amount_milli=20_000_000)
    at = datetime.now(timezone.utc).replace(tzinfo=None, microsecond=0)
    with sessions.begin() as db:
        ledger.grant(db, wallet_id=wallet_id, grant_key=f"expiry-fund-{uuid4().hex}",
                     kind="trial", amount_milli=2_000_000, expires_at=at + timedelta(days=2))
        quoted = wallet_service.quote(db, user_id=user_id, product="reviewer_month", quantity=1, now=at)
        receipt = wallet_service.purchase(
            db, user_id=user_id, product="reviewer_month", quantity=1, client_request_id="rr-evidence",
            expected_pricing_version=quoted["pricing_version"], expected_amount_milli=quoted["amount_milli"], now=at,
        )
    monkeypatch.setattr(checkout, "_refund_reconciliation_clock", lambda _db, now: now or at)
    with sessions.begin() as db:
        refund = checkout.request_refund(db, order_no=receipt["order_no"], requester_id=user_id, reason="test")
        refund_no = refund.refund_no
    with sessions.begin() as db:
        checkout.review_manual_refund(
            db, refund_no=refund_no, admin_id=user_id + 900000, decision="approve", reason="test approved", now=at,
        )

    with sessions.begin() as db:
        query = (db.query(BillingOrder.order_no, BillingRefund.refund_no, BillingRefund.completed_at)
                 .join(BillingSubscriptionPeriod, BillingSubscriptionPeriod.order_no == BillingOrder.order_no)
                 .join(BillingSubscription, BillingSubscription.id == BillingSubscriptionPeriod.subscription_id)
                 .join(BillingRefund, BillingRefund.order_no == BillingOrder.order_no)
                 .join(Debit, Debit.order_no == BillingOrder.order_no)
                 .filter(wallet_service.refunded_wallet_subscription_evidence()))
        assert query.all() == [(receipt["order_no"], refund_no, at)]
        debit = db.query(Debit).filter_by(order_no=receipt["order_no"]).one()
        parts = db.query(DebitPart).filter_by(debit_id=debit.id).order_by(DebitPart.id).all()
        assert len(parts) == 2
        returns = [db.query(BillingCreditBatch).filter_by(
            grant_key=f"wallet-refund:{refund_no}:{part.id}").one() for part in parts]
        expiring = next(row for row in returns if row.expires_at is not None)
        permanent = next(row for row in returns if row.expires_at is None)
        for returned in returns:
            returned.remaining_milli = 0
        db.flush()
        assert query.count() == 1

        expiry = expiring.expires_at
        expiring.expires_at = None
        db.flush()
        assert query.count() == 0
        expiring.expires_at = expiry
        permanent.expires_at = at + timedelta(days=2)
        db.flush()
        assert query.count() == 0
        permanent.expires_at = None
        db.flush()
        assert query.count() == 1

        extra = BillingCreditBatch(wallet_id=wallet_id, grant_key=f"wallet-refund:{refund_no}:999999999",
                                   kind="wallet_refund", issued_milli=1, remaining_milli=1)
        db.add(extra)
        db.flush()
        assert query.count() == 0

        # Refund numbers generated by the service are ASCII, but corrupt historical
        # rows must not make the extra-batch fence compare bytes as characters.
        db.delete(extra)
        refund = db.query(BillingRefund).filter_by(order_no=receipt["order_no"]).one()
        refund.refund_no = "退款账单"
        for part, returned in zip(parts, returns):
            returned.grant_key = f"wallet-refund:{refund.refund_no}:{part.id}"
        db.flush()
        assert query.count() == 1
        db.add(BillingCreditBatch(wallet_id=wallet_id, grant_key=f"wallet-refund:{refund.refund_no}:999999999",
                                  kind="wallet_refund", issued_milli=1, remaining_milli=1))
        db.flush()
        assert query.count() == 0
