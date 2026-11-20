"""Run against an explicitly supplied, loopback-only empty MySQL instance."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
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
from app.core.exceptions import ForbiddenError
from app.core.security import create_access_token
from app.main import app
from app.models.billing_ledger import BillingCreditBatch, BillingOrder, BillingPaymentEvent, BillingSubscriptionPeriod
from app.models.billing_wallet_subscription import BillingWalletSubscriptionDebit as Debit
from app.models.enterprise_org import Enterprise, EnterpriseMember
from app.models.user import User
from app.services import billing_checkout_service as checkout
from app.services import billing_ledger_service as ledger
from app.services import billing_wallet_subscription_service as wallet_service
from app.services.billing_subscription_runtime import run_billing_cycle_once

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


def test_mysql_two_schedulers_charge_only_once_for_due_period(fresh_chain, verified_model_catalog, monkeypatch):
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
        wallet_service.set_auto_renewal(db, user_id=user_id, enabled=True, quantity=1,
                                        max_amount_milli=price["amount_milli"], now=at)
    due_at = first["ends_at"] + timedelta(days=1)
    assert run_billing_cycle_once(session_factory=sessions, now=due_at)["wallet_renewals"] == 0
    assert run_billing_cycle_once(
        session_factory=sessions, now=due_at - timedelta(seconds=1),
    )["wallet_renewals"] == 0
    with sessions.begin() as db:
        assert wallet_service.get_auto_renewal(db, user_id=user_id)["last_attempt"] == {
            "status": "insufficient_balance", "at": due_at, "order_no": None, "order_status": None,
        }
        assert db.query(Debit).filter_by(wallet_id=wallet_id).count() == 1
        ledger.grant(db, wallet_id=wallet_id, grant_key=f"qa:{uuid4().hex}",
                     kind="purchase", amount_milli=40_000_000)
    gate = Barrier(2)
    scan_due = wallet_service.due_auto_renewal_ids
    candidates = []

    def scan_same_due_period(db, **kwargs):
        authorization_ids = scan_due(db, **kwargs)
        candidates.append(authorization_ids)
        gate.wait(timeout=10)
        return authorization_ids

    monkeypatch.setattr(wallet_service, "due_auto_renewal_ids", scan_same_due_period)
    with ThreadPoolExecutor(max_workers=2) as pool:
        jobs = [pool.submit(run_billing_cycle_once, session_factory=sessions, now=due_at) for _ in range(2)]
        results = [job.result(timeout=20) for job in jobs]
    assert len(candidates) == 2 and candidates[0] == candidates[1] and len(candidates[0]) == 1
    assert sorted(result["wallet_renewals"] for result in results) == [0, 1]
    with sessions() as db:
        debit = db.query(Debit).filter_by(wallet_id=wallet_id).filter(Debit.renews_period_id.is_not(None)).one()
        assert debit.amount_milli == price["amount_milli"]
        assert db.query(BillingOrder).filter_by(user_id=user_id, channel="wallet").count() == 2
        assert wallet_service.get_auto_renewal(db, user_id=user_id)["last_attempt"] == {
            "status": "paid", "at": due_at, "order_no": debit.order_no, "order_status": "paid",
        }
        assert db.get(User, user_id).status == 1
        with sessions.begin() as writer:
            writer.get(User, user_id).status = 0

        with pytest.raises(ForbiddenError, match="购买账号不可用"):
            wallet_service.get_auto_renewal(db, user_id=user_id)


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


def test_mysql_enterprise_wallet_purchase_refund_and_auto_renewal(fresh_chain, verified_model_catalog, monkeypatch):
    from app.models.billing_ledger import BillingRefund, BillingWallet
    from app.models.billing_wallet_subscription import BillingWalletRenewalAuthorization, BillingWalletSubscriptionDebitPart

    # A single company exercises the public API and the production renewal service.
    sessions = sessionmaker(bind=fresh_chain, autoflush=False, expire_on_commit=False)
    with sessions.begin() as db:
        platform = db.query(User).filter_by(username="admin", role="super_admin", status=1).one()
        people = {role: User(username=f"qa-lifecycle-{role}", password="fixture", role="user", status=1)
                  for role in ("owner", "manager", "employee", "outsider")}
        db.add_all(people.values())
        db.flush()
        actors = {**people, "platform": platform}
        headers = {role: {"Authorization": f"Bearer {create_access_token(user.id, user.role, token_version=user.token_version or 0)}"}
                   for role, user in actors.items()}
        actor_ids = {role: user.id for role, user in actors.items()}

    def test_db():
        with sessions() as db:
            yield db

    client = TestClient(app)
    try:
        with patch.dict(app.dependency_overrides, {get_db: test_db}):
            def call(method, path, role, payload=None, expected=200):
                response = client.request(method, f"/api{path}", headers=headers[role], json=payload)
                assert response.status_code == expected, (
                    method, path.split("?")[0], role, expected, response.status_code, response.text[:450],
                )
                return response.json().get("data")

            def top_up(owner_type, owner_id, amount, key):
                return call("POST", "/billing/admin/wallet-topups", "platform", {
                    "owner_type": owner_type, "owner_id": owner_id, "amount_milli": amount,
                    "client_request_id": key, "reason": "隔离账本验收",
                })

            def quote(payload, role="owner"):
                return call("POST", "/billing/wallet/subscriptions/quote", role, payload)

            def purchase(payload, key, role="owner"):
                price = quote(payload, role)
                order = call("POST", "/billing/wallet/subscriptions/purchase", role, {
                    **payload, "client_request_id": key, "expected_pricing_version": price["pricing_version"],
                    "expected_amount_milli": price["amount_milli"],
                })
                return price, order

            top_up("user", actor_ids["owner"], 60_000_000, "qa-budget-personal")
            first_payload = {"product": "enterprise_create", "quantity": 3, "enterprise_name": "隔离验收企业"}
            price, first = purchase(first_payload, "qa-first")
            assert price["amount_milli"] == first["amount_milli"] == 51_750_000
            assert first["status"] == first["payment_status"] == "paid"
            assert call("GET", "/billing/wallet", "owner")["available_milli"] == 8_250_000
            company = first["enterprise_id"]
            org = f"/enterprises/{company}"
            company_wallet = f"/billing{org}/wallet"
            company_usage = f"/billing{org}/usage"
            assert call("GET", company_wallet, "owner")["available_milli"] == 15_000_000

            def invite(role):
                invitation = call("POST", f"{org}/invitations", "owner", {"ttl_hours": 1})
                return call("POST", "/enterprises/invitations/accept", role, {"token": invitation["token"]})

            invite_extra = call("POST", f"{org}/invitations", "owner", {"ttl_hours": 1})
            for role in ("manager", "employee"):
                assert invite(role)["role"] == "member"
            manager_id = actor_ids["manager"]
            assert call("PUT", f"{org}/members/{manager_id}/role", "owner", {"role": "admin"})["role"] == "admin"

            # Verify persisted role and identity through a fresh HTTP client and token.
            assert len(call("GET", f"{org}/members", "manager")) == 3
            with sessions() as db:
                manager = db.get(User, manager_id)
                assert manager is not None
                fresh_manager_token = create_access_token(
                    manager.id, manager.role, token_version=manager.token_version or 0,
                    expires_at=int(datetime.now(timezone.utc).timestamp()) + 600,
                )
                fresh_manager_auth = f"Bearer {fresh_manager_token}"
                assert fresh_manager_auth != headers["manager"]["Authorization"]
                fresh_manager_headers = {"Authorization": fresh_manager_auth}
            with closing(TestClient(app)) as readback_client:
                readback_mine = readback_client.get("/api/enterprises/mine", headers=fresh_manager_headers)
                assert readback_mine.status_code == 200, readback_mine.text
                company_membership = next(
                    (row for row in readback_mine.json()["data"] if row["id"] == company), None
                )
                assert company_membership is not None
                assert company_membership["role"] == "admin"

                readback_members = readback_client.get(f"/api{org}/members", headers=fresh_manager_headers)
                assert readback_members.status_code == 200, readback_members.text
                manager_membership = next(
                    (row for row in readback_members.json()["data"] if row["user_id"] == manager_id), None
                )
                assert manager_membership is not None
                assert (manager_membership["role"], manager_membership["status"]) == ("admin", "active")
            call("POST", f"{org}/invitations", "owner", {"ttl_hours": 1}, expected=409)
            call("POST", "/enterprises/invitations/accept", "outsider", {"token": invite_extra["token"]}, expected=409)
            group = call("POST", f"{org}/groups", "owner", {"name": "隔离验收小组"})
            employee_id = actor_ids["employee"]
            call("PUT", f"{org}/groups/{group['id']}/members", "owner", {"user_id": employee_id, "role": "leader"})
            call("GET", f"{company_usage}?group_id={group['id']}&history_after=0", "employee")
            call("GET", company_usage, "employee", expected=403)
            call("GET", company_wallet, "outsider", expected=403)

            top_up("enterprise", company, 80_000_000, "qa-budget-company")
            before = call("GET", company_wallet, "manager")["available_milli"]
            assert before == 95_000_000
            renewal_payload = {"product": "enterprise_renew", "quantity": 4, "enterprise_id": company}
            price_next, future = purchase(renewal_payload, "qa-future", "manager")
            assert future["amount_milli"] == price_next["amount_milli"] == 69_000_000
            assert future["starts_at"] == first["ends_at"]
            assert call("GET", company_wallet, "owner")["available_milli"] == before - future["amount_milli"]
            data, = call("GET", "/enterprises/mine", "manager")
            assert (data["seat_limit"], data["next_subscription_seats"], data["active_member_count"]) == (3, 4, 3)
            paths = f"/billing/orders/{future['order_no']}/refunds"
            call("POST", paths, "employee", {"reason": "仅企业管理员可申请"}, expected=404)
            refund = call("POST", paths, "owner", {"reason": "撤回下一期续费"})
            assert refund["status"] == "manual_review"
            decision = f"/billing/admin/refunds/{refund['refund_no']}/decision"
            call("POST", decision, "manager", {"decision": "approve", "reason": "仅平台审核"}, expected=403)
            call("POST", decision, "platform", {"decision": "approve", "reason": "确认退款"}, expected=409)
            approved = {"decision": "approve", "reason": "确认退款", "confirm_wallet_review": True}
            assert call("POST", decision, "platform", approved)["status"] == "succeeded"
            assert call("POST", decision, "platform", approved)["status"] == "succeeded"
            assert call("GET", company_wallet, "owner")["available_milli"] == before
            account, = call("GET", "/enterprises/mine", "owner")
            assert (account["seat_limit"], account["next_subscription_seats"], account["active_member_count"]) == (3, None, 3)
            assert account["subscription_status"] == "active"
            assert call("GET", f"/billing/orders/{future['order_no']}", "manager")["status"] == "refunded"
            with sessions() as db:
                debit = db.query(Debit).filter_by(order_no=future["order_no"]).one()
                refund_row = db.query(BillingRefund).filter_by(refund_no=refund["refund_no"]).one()
                parts = db.query(BillingWalletSubscriptionDebitPart).filter_by(debit_id=debit.id).all()
                rows = [db.query(BillingCreditBatch).filter_by(
                    grant_key=f"wallet-refund:{refund_row.refund_no}:{part.id}").one() for part in parts]
                assert len(parts) == 2
                for part, returned in zip(parts, rows, strict=True):
                    original_batch = db.get(BillingCreditBatch, part.batch_id)
                    assert returned.wallet_id == debit.wallet_id
                    assert returned.issued_milli == part.amount_milli
                    assert returned.expires_at == original_batch.expires_at
                assert sum(row.issued_milli for row in rows) == debit.amount_milli

            endpoint = "/billing/wallet/subscriptions/auto-renewal"
            lookup = f"{endpoint}?enterprise_id={company}"
            due_at = datetime.fromisoformat(first["ends_at"])
            due_at = due_at.astimezone(timezone.utc).replace(tzinfo=None) if due_at.tzinfo else due_at
            due_z = due_at.isoformat() + "Z"
            auto = {"enterprise_id": company, "enabled": True, "quantity": 3, "max_amount_milli": 51_749_999}
            call("PUT", endpoint, "employee", auto, expected=403)
            assert call("PUT", endpoint, "owner", auto)["enabled"]
            call("GET", lookup, "employee", expected=403)
            call("GET", lookup, "outsider", expected=403)

            def scheduler(now=due_at):
                return run_billing_cycle_once(session_factory=sessions, now=now)["wallet_renewals"]

            assert scheduler(due_at - timedelta(seconds=1)) == 0
            assert call("GET", lookup, "owner")["last_attempt"] is None
            assert scheduler(due_at + timedelta(days=7)) == 0
            assert call("GET", lookup, "manager")["last_attempt"] is None

            with sessions() as db:
                wallet = db.query(BillingWallet).filter_by(owner_type="enterprise", owner_id=company).one()
                wallet_id = wallet.id
                authorization = db.query(BillingWalletRenewalAuthorization).filter_by(wallet_id=wallet_id).one().id
                assert authorization in wallet_service.due_auto_renewal_ids(db, now=due_at)
                available_at_due = ledger.available_milli(db, wallet_id, now=due_at)
                assert available_at_due == 80_000_000

            assert scheduler() == 0
            limited = call("GET", lookup, "manager")["last_attempt"]
            assert limited == {"status": "price_limit", "at": due_z, "order_no": None, "order_status": None}
            assert call("GET", company_wallet, "owner")["available_milli"] == before
            assert call("PUT", endpoint, "owner", auto)["last_attempt"] == limited
            assert call("PUT", endpoint, "owner", {**auto, "max_amount_milli": 51_750_000})["last_attempt"] is None
            assert call("GET", lookup, "owner")["last_attempt"] is None
            assert scheduler() == 1
            result = call("GET", lookup, "owner")["last_attempt"]
            assert result == {"status": "paid", "at": due_z, "order_no": result["order_no"], "order_status": "paid"}
            assert isinstance(result["order_no"], str) and result["order_no"]
            assert scheduler() == 0
            assert call("GET", lookup, "owner")["last_attempt"] == result
            with sessions() as db:
                assert ledger.available_milli(db, wallet_id, now=due_at) == available_at_due - 51_750_000 + 15_000_000
                paid = db.query(BillingOrder).filter_by(enterprise_id=company, status="paid").all()
                assert len(paid) == 2
                rows = db.query(BillingSubscriptionPeriod).join(
                    BillingOrder, BillingSubscriptionPeriod.order_no == BillingOrder.order_no
                ).filter(BillingOrder.enterprise_id == company, BillingOrder.status == "paid").all()
                assert {row.seats for row in rows} == {3}
                assert len(rows) == 2
                assert authorization not in wallet_service.due_auto_renewal_ids(db, now=due_at)
                auto_debit = db.query(Debit).filter_by(order_no=result["order_no"], wallet_id=wallet_id).one()
                prior = db.query(BillingSubscriptionPeriod).filter_by(order_no=first["order_no"]).one()
                assert auto_debit.renews_period_id == prior.id
                assert auto_debit.amount_milli == 51_750_000
                prior_id = prior.id

            with sessions.begin() as db:
                db.query(Debit).filter_by(order_no=result["order_no"]).one().renews_period_id = None
            assert call("GET", lookup, "owner")["last_attempt"] == {
                **result, "order_no": None, "order_status": None,
            }
            with sessions.begin() as db:
                db.query(Debit).filter_by(order_no=result["order_no"]).one().renews_period_id = prior_id

            auto_refund_at = due_at + timedelta(seconds=1)
            from app.api.v1 import enterprise_org

            class FrozenEnterpriseDateTime(datetime):
                @classmethod
                def now(cls, tz=None):
                    observed = auto_refund_at.replace(tzinfo=timezone.utc)
                    return observed.astimezone(tz) if tz is not None else auto_refund_at

            with monkeypatch.context() as clock:
                # The wallet refund API uses MySQL UTC_TIMESTAMP; align both refund
                # writes and the subsequent API projections to the scheduler clock.
                clock.setattr(checkout, "_refund_reconciliation_clock",
                              lambda _db, _requested: auto_refund_at)
                auto_refund = call("POST", f"/billing/orders/{result['order_no']}/refunds", "owner",
                                   {"reason": "撤回自动续费"})
                auto_decision = f"/billing/admin/refunds/{auto_refund['refund_no']}/decision"
                assert call("POST", auto_decision, "platform", approved)["status"] == "succeeded"
                assert scheduler(auto_refund_at) == 0
                assert call("GET", lookup, "owner")["last_attempt"] == {**result, "order_status": "refunded"}
                assert call("GET", f"/billing/orders/{result['order_no']}/refunds", "owner")["status"] == "succeeded"

                # These HTTP read models use separate application clocks: enterprise
                # status receives enterprise_org.datetime.now(), wallet expiry uses ledger._now().
                clock.setattr(enterprise_org, "datetime", FrozenEnterpriseDateTime)
                clock.setattr(ledger, "_now", lambda: auto_refund_at)
                wallet_after_refund = call("GET", company_wallet, "owner")
                assert wallet_after_refund["available_milli"] == available_at_due
                account_after_refund, = call("GET", "/enterprises/mine", "owner")
                assert account_after_refund["seat_limit"] == 3
                assert account_after_refund["active_member_count"] == 3
                assert account_after_refund["subscription_status"] == "grace"
                assert account_after_refund["next_subscription_seats"] is None
                assert account_after_refund["next_subscription_starts_at"] is None
                api_period_end = datetime.fromisoformat(
                    account_after_refund["subscription_ends_at"].replace("Z", "+00:00")
                )
                if api_period_end.tzinfo is not None:
                    api_period_end = api_period_end.astimezone(timezone.utc).replace(tzinfo=None)
                assert api_period_end == due_at
            with sessions.begin() as db:
                db.query(BillingRefund).filter_by(refund_no=auto_refund["refund_no"]).one().status = "rejected"
            assert call("GET", lookup, "owner")["last_attempt"] == {
                **result, "order_no": None, "order_status": None,
            }
            with sessions.begin() as db:
                db.query(BillingRefund).filter_by(refund_no=auto_refund["refund_no"]).one().status = "succeeded"
            with sessions() as db:
                assert db.query(Debit).filter_by(wallet_id=wallet_id).filter(Debit.renews_period_id.is_not(None)).count() == 1
                assert ledger.available_milli(db, wallet_id, now=due_at + timedelta(seconds=1)) == available_at_due
            with sessions() as stale:
                assert stale.query(EnterpriseMember).filter_by(enterprise_id=company, user_id=manager_id).one().role == "admin"
                call("PUT", f"{org}/members/{manager_id}/role", "owner", {"role": "member"})
                call("GET", lookup, "manager", expected=403)
                with pytest.raises(ForbiddenError):
                    wallet_service.get_auto_renewal(stale, user_id=manager_id, enterprise_id=company)
            assert call("PUT", endpoint, "owner", {"enterprise_id": company, "enabled": False})["last_attempt"] is None
    finally:
        client.close()



def test_mysql_wallet_grants_history(fresh_chain, verified_model_catalog):
    from fastapi import Depends, Header

    from app.api.v1 import billing
    from app.core.dependencies import authenticate_access_token, get_current_user
    from app.models.billing_ledger import BillingWallet

    sessions = sessionmaker(bind=fresh_chain, autoflush=False, expire_on_commit=False)
    test_key = f"qa-grants-{uuid4().hex[:12]}"
    with sessions.begin() as db:
        platform = db.query(User).filter_by(username="admin", role="super_admin", status=1).one()
        actors = {name: User(username=f"{test_key}-{name}", password="fixture", role="user", status=1)
                  for name in ("owner", "manager", "employee", "outsider")}
        db.add_all(actors.values())
        db.flush()
        people = {name: user.id for name, user in actors.items()}
        company = Enterprise(name=f"{test_key}-company", owner_id=people["owner"], seat_limit=3, status="active")
        other = Enterprise(name=f"{test_key}-other", owner_id=people["outsider"], seat_limit=1, status="active")
        db.add_all([company, other])
        db.flush()
        company_id, other_company_id = company.id, other.id
        db.add_all([
            EnterpriseMember(enterprise_id=company_id, user_id=people[name], role=role, status="active")
            for name, role in (("owner", "owner"), ("manager", "admin"), ("employee", "member"))
        ])
        db.add(EnterpriseMember(
            enterprise_id=other_company_id, user_id=people["outsider"], role="owner", status="active",
        ))
        headers = {
            name: {"Authorization": f"Bearer {create_access_token(user.id, user.role, token_version=user.token_version or 0)}"}
            for name, user in {**actors, "platform": platform}.items()
        }

    def test_db():
        with sessions() as db:
            yield db

    path = "/api/billing/wallet/grants"
    company_scope = f"?enterprise_id={company_id}"
    other_scope = f"?enterprise_id={other_company_id}"

    with closing(TestClient(app)) as client, patch.dict(app.dependency_overrides, {get_db: test_db}):
        def call(method, path, role, payload=None, expected=200):
            response = client.request(method, path, headers=headers[role], json=payload)
            assert response.status_code == expected, (method, path, role, response.status_code, response.text[:250])
            return response.json().get("data")

        def top_up(owner_type, owner_id, amount, key):
            return call("POST", "/api/billing/admin/wallet-topups", "platform", {
                "owner_type": owner_type, "owner_id": owner_id,
                "amount_milli": amount, "client_request_id": f"{test_key}-{key}", "reason": "内部赠送依据",
            })

        def row(grant):
            return {"id": str(grant["batch_id"]), "amount_milli": str(grant["amount_milli"]),
                    "created_at": grant["issued_at"]}

        empty = {"items": [], "next_before_id": None}
        assert client.get(path).status_code == 401
        assert call("GET", path, "owner") == empty
        assert call("GET", path + company_scope, "manager") == empty
        with sessions() as db:
            assert db.query(BillingWallet).filter_by(owner_type="user", owner_id=people["owner"]).count() == 0
            assert db.query(BillingWallet).filter_by(owner_type="enterprise", owner_id=company_id).count() == 0
        for query in ("?limit=0", "?limit=101", "?before_id=0", "?before_id=9223372036854775808",
                      "?enterprise_id=0", "?enterprise_id=9223372036854775808"):
            call("GET", path + query, "owner", expected=400)

        first = top_up("user", people["owner"], 20_000_000, "first")
        replay = top_up("user", people["owner"], 20_000_000, "first")
        first_item = row(first)
        assert first_item["created_at"].endswith("Z")
        assert first["batch_id"] == replay["batch_id"] and replay["replayed"]
        assert call("GET", path, "owner") == {"items": [first_item], "next_before_id": None}
        assert call("GET", path + f"?before_id={first_item['id']}", "outsider") == empty

        product = {"product": "reviewer_month", "quantity": 1}
        priced = call("POST", "/api/billing/wallet/subscriptions/quote", "owner", product)
        paid = call("POST", "/api/billing/wallet/subscriptions/purchase", "owner", {
            **product, "expected_pricing_version": priced["pricing_version"],
            "expected_amount_milli": priced["amount_milli"], "client_request_id": f"{test_key}-consume",
        })
        assert paid["status"] == "paid"
        with sessions() as db:
            batch = db.get(BillingCreditBatch, first["batch_id"])
            assert batch.issued_milli == 20_000_000
            assert batch.remaining_milli == batch.issued_milli - paid["amount_milli"]
            assert db.query(BillingCreditBatch).filter_by(wallet_id=batch.wallet_id, kind="subscription").count() == 1
            owner = db.get(User, people["owner"])
            auth = create_access_token(owner.id, owner.role, token_version=owner.token_version or 0)
            headers["owner"] = {"Authorization": f"Bearer {auth}"}
        assert call("GET", path, "owner") == {"items": [first_item], "next_before_id": None}

        second = top_up("user", people["owner"], 500_002, "second")
        page = call("GET", path + "?limit=1", "owner")
        assert page == {"items": [row(second)], "next_before_id": str(second["batch_id"])}
        third = top_up("user", people["owner"], 700_003, "third")
        assert call("GET", path + f"?limit=1&before_id={page['next_before_id']}", "owner") == {
            "items": [first_item], "next_before_id": None,
        }
        assert call("GET", path, "owner") == {
            "items": [row(third), row(second), first_item], "next_before_id": None,
        }

        company_topup = top_up("enterprise", company_id, 9_007_199_254_740_993, "company")
        other_topup = top_up("enterprise", other_company_id, 401_005, "other-company")
        for role in ("owner", "manager"):
            assert call("GET", path + company_scope, role) == {
                "items": [row(company_topup)], "next_before_id": None,
            }
        assert call("GET", path + company_scope, "manager")["items"][0]["amount_milli"] == "9007199254740993"
        assert call("GET", path + other_scope, "outsider") == {
            "items": [row(other_topup)], "next_before_id": None,
        }
        for role in ("employee", "outsider", "platform"):
            call("GET", path + company_scope, role, expected=403)
        call("GET", path + other_scope, "owner", expected=403)
        assert call("GET", path, "manager") == empty

        def authenticate(role, db):
            return authenticate_access_token(headers[role]["Authorization"].removeprefix("Bearer "), db)

        with sessions() as stale:
            user = authenticate("manager", stale)
            assert stale.query(EnterpriseMember).filter_by(enterprise_id=company_id, user_id=user.id).one().role == "admin"
            role_path = f"/api/enterprises/{company_id}/members/{user.id}/role"
            assert call("PUT", role_path, "owner", {"role": "member"})["role"] == "member"
            call("GET", path + company_scope, "manager", expected=403)
            with pytest.raises(ForbiddenError):
                billing.wallet_grants(enterprise_id=company_id, before_id=None, limit=20, db=stale, user=user)

        owner_paths = (path, path + company_scope)

        def revoke_immediately_after_authentication(
            authorization: str = Header(), db=Depends(get_db),
        ):
            user = get_current_user(authorization, db)
            authenticated_version = user._authenticated_token_version
            with sessions.begin() as writer:
                writer.get(User, user.id).token_version = authenticated_version + 1
            return user

        revoked_requests = []
        for scope_path in owner_paths:
            with patch.dict(app.dependency_overrides, {get_current_user: revoke_immediately_after_authentication}):
                response = client.get(scope_path, headers=headers["owner"])
            revoked_requests.append((response.status_code, response.json().get("code")))
            assert response.json().get("data") is None
            with sessions() as db:
                owner = db.get(User, people["owner"])
                auth = create_access_token(owner.id, owner.role, token_version=owner.token_version or 0)
                headers["owner"] = {"Authorization": f"Bearer {auth}"}
        assert revoked_requests == [(401, 40102), (401, 40102)]

        expiry = int(datetime.now(timezone.utc).timestamp()) + 60
        with sessions() as db:
            owner = db.get(User, people["owner"])
            expiring = create_access_token(
                owner.id, owner.role, token_version=owner.token_version or 0, expires_at=expiry,
            )

        class ExpiresWhileReading(datetime):
            @classmethod
            def now(cls, tz=None):
                return datetime.fromtimestamp(next(page_clock), tz)

        for scope_path in owner_paths:
            page_clock = iter((expiry - 1, expiry))
            with patch.object(billing, "datetime", ExpiresWhileReading):
                response = client.get(scope_path, headers={"Authorization": f"Bearer {expiring}"})
            assert (response.status_code, response.json().get("code")) == (401, 40101)
            assert response.json().get("data") is None

        with sessions() as stale:
            user = authenticate("owner", stale)
            with sessions.begin() as writer:
                writer.get(User, user.id).status = 0
            call("GET", path, "owner", expected=403)
            with pytest.raises(ForbiddenError):
                billing.wallet_grants(enterprise_id=None, before_id=None, limit=20, db=stale, user=user)


def test_mysql_wallet_order_history_recovers_order_101_and_preserves_scope(fresh_chain, verified_model_catalog):
    from fastapi import Depends, Header

    from app.core.dependencies import get_current_user

    sessions = sessionmaker(bind=fresh_chain, autoflush=False, expire_on_commit=False)
    key = f"history-{uuid4().hex[:12]}"
    with sessions.begin() as db:
        people = {name: User(username=f"{key}-{name}", password="fixture", role="user", status=1)
                  for name in ("buyer", "successor", "outsider")}
        db.add_all(people.values())
        db.flush()
        actors = {name: user.id for name, user in people.items()}
        wallet = ledger.get_or_create_wallet(db, "user", actors["buyer"])
        ledger.grant(db, wallet_id=wallet.id, grant_key=f"{key}-fund",
                     kind="purchase", amount_milli=50_000_000)
        other = Enterprise(name=f"{key}-other", owner_id=actors["outsider"], seat_limit=1, status="active")
        db.add(other)
        db.flush()
        other_id = other.id
        db.add(EnterpriseMember(enterprise_id=other_id, user_id=actors["outsider"], role="owner", status="active"))

    def headers(role):
        with sessions() as db:
            actor = db.get(User, actors[role])
            token = create_access_token(actor.id, actor.role, token_version=actor.token_version or 0)
        return {"Authorization": f"Bearer {token}"}

    def test_db():
        with sessions() as db:
            yield db

    path = "/api/billing/order-history"
    large_fen = 9_007_199_254_740_993
    first_page = f"{path}?limit=100"

    with closing(TestClient(app)) as client, patch.dict(app.dependency_overrides, {get_db: test_db}):
        def call(method, url, role, payload=None, expected=200):
            response = client.request(method, url, headers=headers(role), json=payload)
            assert response.status_code == expected, (method, url, role, response.status_code, response.text[:350])
            return response.json().get("data")

        product = {"product": "enterprise_create", "quantity": 2, "enterprise_name": f"{key}-company"}
        quote = call("POST", "/api/billing/wallet/subscriptions/quote", "buyer", product)
        first = call("POST", "/api/billing/wallet/subscriptions/purchase", "buyer", {
            **product, "client_request_id": f"{key}-first", "expected_pricing_version": quote["pricing_version"],
            "expected_amount_milli": quote["amount_milli"],
        })
        company_id = first["enterprise_id"]
        original_no = first["order_no"]
        company_path = f"{path}?enterprise_id={company_id}"
        company_first_page = f"{company_path}&limit=100"
        assert call("GET", path, "outsider") == {"items": [], "next_before_id": None}

        def add_cancelled_orders(count, offset):
            with sessions.begin() as db:
                db.add_all([
                    BillingOrder(
                        order_no=f"{key}-{i}", user_id=actors["buyer"], enterprise_id=company_id,
                        product="enterprise_renew", amount_fen=large_fen, quantity=1,
                        channel="alipay", status="cancelled", payment_status="cancelled",
                    ) for i in range(offset, offset + count)
                ])

        add_cancelled_orders(100, 0)
        with sessions.begin() as db:
            db.add(EnterpriseMember(
                enterprise_id=company_id, user_id=actors["successor"], role="member", status="active",
            ))
            db.add(BillingOrder(
                order_no=f"{key}-not-visible", user_id=actors["outsider"], enterprise_id=other_id,
                product="enterprise_credits", amount_fen=large_fen, quantity=1,
                channel="wechat", status="created", payment_status="not_started",
            ))

        page = call("GET", first_page, "buyer")
        company_page = call("GET", company_first_page, "buyer")
        assert len(page["items"]) == len(company_page["items"]) == 100
        assert original_no not in {row["order_no"] for row in page["items"]}
        assert [row["id"] for row in page["items"]] == [row["id"] for row in company_page["items"]]
        assert all(isinstance(row["id"], str) and row["amount_fen"] == str(large_fen)
                   and row["amount_milli"] is None and row["detail_access"] == "order" for row in page["items"])
        assert page["next_before_id"] == page["items"][-1]["id"]
        assert company_page["next_before_id"] == page["next_before_id"]
        old = call("GET", "/api/billing/orders", "buyer")
        assert isinstance(old, list) and len(old) == 100
        assert all(row["amount_fen"] == large_fen and "id" not in row for row in old)
        old_company = call("GET", f"/api/billing/enterprises/{company_id}/orders", "buyer")
        assert len(old_company) == 100 and "detail_access" not in old_company[0]
        call("GET", company_path, "successor", expected=403)
        call("GET", company_path, "outsider", expected=403)
        call("GET", f"{path}?enterprise_id={other_id}", "buyer", expected=403)
        for params in ("?limit=0", "?limit=101", "?before_id=0", "?before_id=9223372036854775808"):
            call("GET", path + params, "buyer", expected=400)

        add_cancelled_orders(1, 100)
        next_page = f'{path}?limit=100&before_id={page["next_before_id"]}'
        next_company = f'{company_first_page}&before_id={company_page["next_before_id"]}'
        original = call("GET", next_page, "buyer")
        assert original["next_before_id"] is None
        assert [row["order_no"] for row in original["items"]] == [original_no]
        assert call("GET", next_company, "buyer") == original
        assert call("GET", first_page, "buyer")["items"][0]["order_no"] == f"{key}-100"

        transferred = call("POST", f"/api/enterprises/{company_id}/owner-transfer", "buyer",
                           {"user_id": actors["successor"]})
        assert transferred["owner_id"] == actors["successor"]

        def membership_revoked_after_authentication(authorization: str = Header(), db=Depends(get_db)):
            actor = get_current_user(authorization, db)
            with sessions.begin() as writer:
                member = writer.query(EnterpriseMember).filter_by(
                    enterprise_id=company_id, user_id=actor.id,
                ).one()
                member.status = "removed"
            return actor

        buyer_request_headers = headers("buyer")
        with patch.dict(app.dependency_overrides, {get_current_user: membership_revoked_after_authentication}):
            assert client.get(next_company, headers=buyer_request_headers).status_code == 403

        history_row, = call("GET", next_page, "buyer")["items"]
        assert history_row["order_no"] == original_no
        assert history_row["detail_access"] == "personal_receipt"
        assert history_row["amount_milli"] == str(first["amount_milli"])
        detail_path = f"/api/billing/orders/{original_no}"
        exact = call("GET", detail_path + "?amount_format=decimal_string", "buyer")
        assert exact["detail_access"] == "personal_receipt" and "enterprise_id" not in exact
        assert exact["amount_fen"] == "0" and exact["amount_milli"] == history_row["amount_milli"]
        assert exact["refunded_milli"] is None
        call("GET", detail_path + "/refunds?amount_format=decimal_string", "buyer", expected=404)
        call("GET", detail_path + "?amount_format=decimal_string", "outsider", expected=404)
        assert call("GET", next_company, "successor")["items"][0]["detail_access"] == "order"


def test_mysql_order_detail_rechecks_company_and_session_after_old_snapshot(fresh_chain):
    from contextlib import contextmanager

    from app.api.v1 import billing
    from app.models.billing_ledger import BillingRefund
    from app.services import enterprise_org_service as org

    sessions = sessionmaker(bind=fresh_chain, autoflush=False, expire_on_commit=False)
    key = f"detail-acl-{uuid4().hex[:10]}"
    with sessions.begin() as db:
        payer = User(username=f"{key}-payer", password="fixture", role="user", status=1)
        manager = User(username=f"{key}-manager", password="fixture", role="user", status=1)
        db.add_all([payer, manager])
        db.flush()
        company = Enterprise(name=key, owner_id=payer.id, seat_limit=2, status="active")
        db.add(company)
        db.flush()
        payer_id, manager_id, company_id = payer.id, manager.id, company.id
        db.add_all([
            EnterpriseMember(enterprise_id=company_id, user_id=payer_id, role="owner", status="active"),
            EnterpriseMember(enterprise_id=company_id, user_id=manager_id, role="admin", status="active"),
            BillingOrder(
                order_no=key, user_id=payer_id, enterprise_id=company_id, product="enterprise_credits",
                quantity=1, channel="alipay", amount_fen=650, status="paid", payment_status="paid",
                payment_code_url="https://payment-fixture.invalid/manager-must-not-read",
            ),
            BillingRefund(
                order_no=key, refund_no=f"{key}-refund", amount_fen=650, status="manual_review",
                reason="不应发给已撤权的管理者", requested_by=payer_id,
            ),
        ])

    def test_db():
        with sessions() as db:
            yield db

    def headers():
        with sessions() as db:
            actor = db.get(User, manager_id)
            token = create_access_token(actor.id, actor.role, token_version=actor.token_version or 0)
        return {"Authorization": f"Bearer {token}"}

    order = f"/api/billing/orders/{key}"
    paths = (order, order + "?amount_format=decimal_string",
             order + "/refunds", order + "/refunds?amount_format=decimal_string")
    original = org._billing_authorization_session
    observed = {}
    with closing(TestClient(app)) as client, patch.dict(app.dependency_overrides, {get_db: test_db}):
        for target in paths:
            assert client.get(target, headers=headers()).status_code == 200

        for change in ("membership", "token"):
            for target in paths:
                snapshot_taken = Event()
                change_committed = Event()

                @contextmanager
                def pause_after_first_snapshot(db, billing_db=None):
                    with original(db, billing_db) as current:
                        if not snapshot_taken.is_set():
                            current.query(Enterprise.id).filter_by(id=company_id).one()
                            snapshot_taken.set()
                            assert change_committed.wait(timeout=8), "current read must follow the committed change"
                        yield current

                def change_permissions():
                    assert snapshot_taken.wait(timeout=8), "request never reached the old read snapshot"
                    with sessions.begin() as writer:
                        writer.execute(text("SET SESSION innodb_lock_wait_timeout = 4"))
                        if change == "membership":
                            writer.query(Enterprise).filter_by(id=company_id).with_for_update().one()
                            member = writer.query(EnterpriseMember).filter_by(
                                enterprise_id=company_id, user_id=manager_id,
                            ).with_for_update().one()
                            member.role = "member"
                        else:
                            account = writer.query(User).filter_by(id=manager_id).with_for_update().one()
                            account.token_version = (account.token_version or 0) + 1
                    change_committed.set()

                auth = headers()
                with ThreadPoolExecutor(max_workers=1) as work:
                    writer = work.submit(change_permissions)
                    with patch.object(org, "_billing_authorization_session", pause_after_first_snapshot):
                        response = client.get(target, headers=auth)
                    writer.result(timeout=10)
                observed[(change, target)] = response.status_code
                if change == "membership":
                    with sessions.begin() as db:
                        db.query(EnterpriseMember).filter_by(
                            enterprise_id=company_id, user_id=manager_id,
                        ).one().role = "admin"

        assert observed == {
            (change, target): 404 if change == "membership" else 401
            for change in ("membership", "token") for target in paths
        }
