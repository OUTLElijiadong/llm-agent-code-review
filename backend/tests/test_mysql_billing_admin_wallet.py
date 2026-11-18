"""Exercise serialized administrative top-ups on a disposable MySQL database."""
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from uuid import uuid4

import pytest
import test_fresh_database_chain as chain
from sqlalchemy.orm import sessionmaker

from app.models.audit_log import AuditLog
from app.models.billing_ledger import BillingCreditBatch, BillingWallet
from app.models.user import User
from app.services import billing_admin_wallet_service as service
from app.services import billing_ledger_service as ledger

fresh_chain = chain.fresh_chain
fresh_chain_url = chain.fresh_chain_url


def _request(sessions):
    with sessions.begin() as db:
        admin = db.query(User).filter_by(username="admin", status=1).one()
        target = User(username=f"wallet-topup-{uuid4().hex}", password="x", role="user", status=1)
        db.add(target)
        db.flush()
        return {
            "actor_id": admin.id,
            "owner_type": "user",
            "owner_id": target.id,
            "amount_milli": 3_000,
            "reason": "测试人工积分",
            "client_request_id": uuid4().hex,
        }


def test_top_up_recovers_first_wallet_and_batch_from_stale_mysql_snapshot(fresh_chain):
    sessions = sessionmaker(
        bind=fresh_chain.execution_options(isolation_level="REPEATABLE READ"),
        autoflush=False, expire_on_commit=False,
    )
    request = _request(sessions)
    with sessions.begin() as stale:
        assert stale.query(BillingWallet.id).filter_by(
            owner_type="user", owner_id=request["owner_id"],
        ).first() is None
        with sessions.begin() as winner:
            first = service.top_up(winner, **request)
        retry = service.top_up(stale, **request)
        assert retry == {**first, "replayed": True}
        with pytest.raises(ledger.IdempotencyConflict):
            service.top_up(stale, **{**request, "reason": "改动原因"})

    with sessions() as db:
        assert ledger.available_milli(db, first["wallet_id"]) == 3_000
        assert db.query(AuditLog).filter_by(target_id=str(first["batch_id"]), action="billing.wallet.top_up").count() == 1


@pytest.mark.parametrize("different_owner", [False, True])
def test_concurrent_top_ups_create_one_mysql_batch_and_audit(fresh_chain, different_owner):
    sessions = sessionmaker(
        bind=fresh_chain.execution_options(isolation_level="REPEATABLE READ"),
        autoflush=False, expire_on_commit=False,
    )
    request = _request(sessions)
    second_request = request
    if different_owner:
        second_request = {**_request(sessions), "client_request_id": request["client_request_id"]}
    ready = Barrier(2)

    def top_up_once(payload):
        try:
            with sessions.begin() as db:
                db.query(User.id).filter_by(id=payload["owner_id"]).one()
                ready.wait(timeout=10)
                return service.top_up(db, **payload)
        except ledger.IdempotencyConflict:
            return None

    with ThreadPoolExecutor(max_workers=2) as pool:
        first = pool.submit(top_up_once, request)
        second = pool.submit(top_up_once, second_request)
        replies = [first.result(timeout=20), second.result(timeout=20)]

    results = [result for result in replies if result is not None]
    assert sorted(result["replayed"] for result in results) == ([False] if different_owner else [False, True])
    assert all(result["batch_id"] == results[0]["batch_id"] for result in results)
    with sessions() as db:
        wallet_id = results[0]["wallet_id"]
        assert ledger.available_milli(db, wallet_id) == 3_000
        assert db.query(BillingCreditBatch).filter_by(wallet_id=wallet_id).count() == 1
        assert db.query(AuditLog).filter_by(
            target_id=str(results[0]["batch_id"]), action="billing.wallet.top_up",
        ).count() == 1
        if different_owner:
            assert db.query(BillingWallet).filter(
                BillingWallet.owner_type == "user",
                BillingWallet.owner_id.in_([request["owner_id"], second_request["owner_id"]]),
            ).count() == 1
