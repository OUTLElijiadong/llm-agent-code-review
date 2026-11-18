import json

import pytest

from app.models.audit_log import AuditLog
from app.models.billing_ledger import BillingCreditBatch, BillingOrder, BillingPaymentEvent, BillingWallet
from app.models.enterprise_org import Enterprise
from app.models.user import User
from app.services import billing_admin_wallet_service as service
from app.services import billing_ledger_service as ledger


def _user(db, username="wallet-user", *, status=1):
    row = User(username=username, password="x", role="user", status=status)
    db.add(row)
    db.flush()
    return row


def _company(db, owner_id, *, status="active"):
    row = Enterprise(name="积分测试企业", owner_id=owner_id, seat_limit=1, status=status)
    db.add(row)
    db.flush()
    return row


def _input(admin, owner_id, **changes):
    return {
        "actor_id": admin.id,
        "owner_type": "user",
        "owner_id": owner_id,
        "amount_milli": 12_345,
        "reason": "人工发放积分",
        "client_request_id": "admin-wallet-request-1",
        **changes,
    }


@pytest.mark.parametrize("owner_type", ["user", "enterprise"])
def test_top_up_issues_only_noncash_credit_and_audits_once(db, super_admin_user, owner_type):
    user = _user(db)
    owner = _company(db, user.id) if owner_type == "enterprise" else user
    db.commit()
    args = _input(super_admin_user, owner.id, owner_type=owner_type)
    first = service.top_up(db, **args)
    db.commit()
    retry = service.top_up(db, **args)
    db.commit()

    assert first["replayed"] is False
    assert retry == {**first, "replayed": True}
    assert first["source"] == "admin_topup"
    assert first["owner_type"] == owner_type
    assert first["owner_id"] == owner.id
    assert first["amount_milli"] == 12_345
    batch = db.query(BillingCreditBatch).one()
    assert batch.id == first["batch_id"]
    assert batch.kind == "admin_topup" and batch.expires_at is None
    assert ledger.available_milli(db, first["wallet_id"]) == 12_345
    entry = db.query(AuditLog).filter_by(action="billing.wallet.top_up").one()
    assert entry.actor_id == super_admin_user.id and entry.target_id == str(batch.id)
    assert json.loads(entry.detail) == {
        "source": "admin_topup", "owner_type": owner_type, "owner_id": owner.id,
        "amount_milli": 12_345, "reason": "人工发放积分",
    }
    assert db.query(BillingOrder).count() == db.query(BillingPaymentEvent).count() == 0


@pytest.mark.parametrize("changed", ["owner", "scope", "amount", "reason"])
def test_same_key_with_different_data_conflicts(db, super_admin_user, changed):
    user = _user(db)
    other = _user(db, "wallet-user-other")
    company = _company(db, user.id)
    db.commit()
    request = _input(super_admin_user, user.id)
    service.top_up(db, **request)
    db.commit()
    change = {
        "owner": {"owner_id": other.id},
        "scope": {"owner_type": "enterprise", "owner_id": company.id},
        "amount": {"amount_milli": 12_346},
        "reason": {"reason": "其他用途"},
    }[changed]

    with pytest.raises(ledger.IdempotencyConflict):
        service.top_up(db, **{**request, **change})
    db.rollback()
    assert db.query(BillingWallet).count() == 1
    assert db.query(BillingCreditBatch).count() == db.query(AuditLog).count() == 1


def test_admin_identity_and_active_targets_are_required(db, admin_user, super_admin_user):
    inactive_user = _user(db, status=0)
    company = _company(db, inactive_user.id, status="archived")
    db.commit()

    with pytest.raises(ledger.BillingError, match="最高管理员"):
        service.top_up(db, **_input(admin_user, inactive_user.id))
    with pytest.raises(ledger.BillingError, match="目标账号不可用"):
        service.top_up(db, **_input(super_admin_user, inactive_user.id))
    with pytest.raises(ledger.BillingError, match="目标企业不可用"):
        service.top_up(db, **_input(super_admin_user, company.id, owner_type="enterprise"))
    assert db.query(BillingWallet).count() == 0


def test_top_up_participates_in_callers_transaction(db, super_admin_user):
    user = _user(db)
    db.commit()
    service.top_up(db, **_input(super_admin_user, user.id))
    db.rollback()

    assert db.query(BillingWallet).count() == 0
    assert db.query(BillingCreditBatch).count() == db.query(AuditLog).count() == 0
