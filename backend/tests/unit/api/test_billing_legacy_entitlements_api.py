"""Retired entitlement writers and preserved history over the billing API."""

from datetime import datetime, timedelta, timezone

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

from app.api.v1 import billing
from app.core.database import Base
from app.models.billing_admin_entitlement import BillingAdminEntitlementGrant
from app.models.billing_ledger import BillingPermanentReviewer, BillingWallet
from app.models.enterprise_org import Enterprise
from app.models.user import User
from app.services import billing_entitlement_service


@pytest.fixture
def legacy_entitlements(monkeypatch):
    engine = create_engine(
        "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool,
    )
    Base.metadata.create_all(engine)
    with Session(engine, expire_on_commit=False) as db:
        admin = User(username="legacy-test-admin", password="x", role="super_admin", status=1)
        reviewer = User(username="legacy-test-reviewer", password="x", role="user", status=1)
        candidate = User(username="legacy-test-candidate", password="x", role="user", status=1)
        db.add_all([admin, reviewer, candidate])
        db.flush()
        now = datetime.now(timezone.utc).replace(tzinfo=None)
        db.add(BillingPermanentReviewer(user_id=reviewer.id, status="active", granted_by=admin.id,
                                        granted_at=now - timedelta(days=1)))
        company = Enterprise(name="历史企业", owner_id=candidate.id, status="active", seat_limit=5)
        db.add(company)
        db.flush()
        grant = BillingAdminEntitlementGrant(
            grant_key="prior-entitlement", target_user_id=candidate.id, product="reviewer",
            scope_type="user", scope_id=candidate.id, monthly_token_cap=10_000, status="active",
            starts_at=now - timedelta(days=1), ends_at=now + timedelta(days=30),
            granted_by=admin.id, reason="历史测试记录", created_at=now - timedelta(days=1),
        )
        db.add(grant)
        db.commit()

        monkeypatch.setattr(billing_entitlement_service.rbac_service, "is_super_admin_user",
                            lambda _db, user_id: user_id == admin.id)
        app = FastAPI()
        app.include_router(billing.router)
        app.dependency_overrides[billing.get_db] = lambda: db
        app.dependency_overrides[billing.require_super_admin] = lambda: admin
        with TestClient(app) as client:
            yield client, db, candidate, reviewer, grant, company
    engine.dispose()


@pytest.mark.parametrize("product", ["reviewer", "enterprise"])
def test_new_membership_grants_are_retired_without_database_writes(legacy_entitlements, product):
    client, db, candidate, _, _, _ = legacy_entitlements
    payload = {
        "target_user_id": candidate.id, "product": product, "duration_days": 30,
        "monthly_token_cap": 10_000, "reason": "测试重复开通",
    }
    if product == "enterprise":
        payload.update(seats=5, enterprise_name="不能免费开通")
    response = client.post("/billing/admin/entitlement-grants", json=payload)
    assert response.status_code == 410
    assert "积分" in response.json()["detail"]
    assert db.query(BillingAdminEntitlementGrant).count() == 1
    assert db.query(Enterprise).count() == 1
    assert db.query(BillingWallet).count() == 0


def test_history_and_enterprise_lookup_remain_available_and_history_can_be_revoked(legacy_entitlements):
    client, db, candidate, _, grant, company = legacy_entitlements
    history = client.get("/billing/admin/entitlement-grants")
    assert history.status_code == 200
    assert [(item["id"], item["effective"]) for item in history.json()["data"]["items"]] == [(grant.id, True)]
    assert billing_entitlement_service.has_reviewer_entitlement(db, candidate.id)

    companies = client.get(f"/billing/admin/entitlement-grants/owned-enterprises/{candidate.id}")
    assert companies.status_code == 200
    assert companies.json()["data"]["items"] == [{"id": company.id, "name": company.name, "seat_limit": 5}]

    revoked = client.post(f"/billing/admin/entitlement-grants/{grant.id}/revoke", json={"reason": "历史撤销"})
    assert revoked.status_code == 200
    assert revoked.json()["data"]["status"] == "revoked"
    assert not billing_entitlement_service.has_reviewer_entitlement(db, candidate.id)


def test_permanent_memberships_are_preserved_without_new_grants_or_reactivation(legacy_entitlements):
    client, db, candidate, reviewer, _, _ = legacy_entitlements
    for user in (candidate, reviewer):
        response = client.post(f"/billing/permanent-reviewers/{user.id}", json={"active": True, "reason": "测试"})
        assert response.status_code == 410
    assert db.query(BillingPermanentReviewer).count() == 1
    assert billing_entitlement_service.has_reviewer_entitlement(db, reviewer.id)
    assert billing_entitlement_service.issue_permanent_month(db, reviewer.id)
    db.commit()

    endpoint = f"/billing/permanent-reviewers/{reviewer.id}"
    revoked = client.post(endpoint, json={"active": False, "reason": "撤销旧权益"})
    assert revoked.status_code == 200
    assert not billing_entitlement_service.has_reviewer_entitlement(db, reviewer.id)
    assert client.post(endpoint, json={"active": True, "reason": "重新开通"}).status_code == 410
    assert not billing_entitlement_service.has_reviewer_entitlement(db, reviewer.id)
