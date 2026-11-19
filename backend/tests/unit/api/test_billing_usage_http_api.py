"""The billing usage endpoint always scopes rows to the authenticated account."""

from datetime import datetime, timezone

from fastapi import FastAPI, Header
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.api.v1.billing import router
from app.core.database import Base, get_db
from app.core.dependencies import get_current_user
from app.core.exceptions import AppError
from app.models.billing_ledger import BillingReservation
from app.models.user import User


def test_personal_billing_usage_ignores_caller_supplied_user_id():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    db = sessionmaker(bind=engine, expire_on_commit=False)()
    first = User(username="billing-usage-api-1", password="x", role="user", status=1)
    second = User(username="billing-usage-api-2", password="x", role="user", status=1)
    db.add_all([first, second])
    db.flush()
    now = datetime.now(timezone.utc).replace(tzinfo=None)
    db.add_all(
        [
            BillingReservation(
                request_key="api-usage-first",
                user_id=first.id,
                usage_kind="member",
                model_name="deepseek-flash",
                requested_milli=100,
                status="settled",
                usage_state="reported",
                input_tokens=10,
                output_tokens=5,
                actual_milli=30,
                server_tool_search_calls=1,
                server_tool_fetch_calls=0,
                created_at=now,
            ),
            BillingReservation(
                request_key="api-usage-second",
                user_id=second.id,
                usage_kind="member",
                model_name="deepseek-flash",
                requested_milli=100,
                status="settled",
                usage_state="reported",
                input_tokens=900,
                output_tokens=500,
                actual_milli=3000,
                server_tool_search_calls=9,
                server_tool_fetch_calls=8,
                created_at=now,
            ),
        ]
    )
    db.commit()

    app = FastAPI()
    app.include_router(router, prefix="/api")

    @app.exception_handler(AppError)
    async def app_error_handler(_, exc):
        return JSONResponse(status_code=exc.http_status, content={"message": exc.message})

    app.dependency_overrides[get_db] = lambda: db

    def current_user(x_test_user: int = Header()):
        return db.get(User, x_test_user)

    app.dependency_overrides[get_current_user] = current_user
    try:
        with TestClient(app) as client:
            response = client.get(
                f"/api/billing/usage?days=1&user_id={second.id}", headers={"x-test-user": str(first.id)}
            )
            assert response.status_code == 200
            item = response.json()["data"]["items"][0]
            assert (item["input_tokens"], item["output_tokens"], item["charged_milli"]) == (10, 5, 30)
            assert item["reported_calls"] == 1
            assert (item["server_tool_search_calls"], item["server_tool_fetch_calls"],
                    item["server_tool_usage_reported_calls"]) == (1, 0, 1)
    finally:
        db.close()
        engine.dispose()


def test_enterprise_history_candidates_scope_cursor_and_revocation(monkeypatch):
    from datetime import timedelta
    from app.models.enterprise_org import Enterprise, EnterpriseGroup, EnterpriseGroupMember, EnterpriseMember

    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    db = sessionmaker(bind=engine, expire_on_commit=False)()
    names = ("owner", "leader", "current", "moved", "left", "other", "pending", "outsider", "old")
    users = {name: User(username=f"hist-{name}", password="x", role="user", status=1) for name in names}
    db.add_all(users.values())
    db.flush()
    company = Enterprise(name="历史测试企业", owner_id=users["owner"].id, seat_limit=30, paid_order_id="hist-co")
    foreign = Enterprise(name="外部企业", owner_id=users["outsider"].id, seat_limit=5, paid_order_id="hist-foreign")
    db.add_all([company, foreign]); db.flush()
    group = EnterpriseGroup(enterprise_id=company.id, name="A", status="active")
    other_group = EnterpriseGroup(enterprise_id=company.id, name="B", status="active")
    db.add_all([group, other_group]); db.flush()
    for name in ("owner", "leader", "current", "moved", "other"):
        db.add(EnterpriseMember(enterprise_id=company.id, user_id=users[name].id,
                                role="owner" if name == "owner" else "member", status="active"))
    for name in ("left", "pending", "old"):
        db.add(EnterpriseMember(enterprise_id=company.id, user_id=users[name].id, role="member", status="removed"))
    for name, grp, role, status in (
        ("leader", group, "leader", "active"), ("current", group, "member", "active"),
        ("moved", group, "member", "removed"), ("moved", other_group, "member", "active"),
        ("left", group, "member", "removed"), ("other", other_group, "member", "active"),
    ):
        db.add(EnterpriseGroupMember(enterprise_id=company.id, group_id=grp.id, user_id=users[name].id,
                                     role=role, status=status))

    now = datetime.now(timezone.utc).replace(tzinfo=None)
    def add_bill(key, user_id, *, enterprise=None, group_id=None, status="settled", at=None):
        settled = status == "settled"
        db.add(BillingReservation(
            request_key=key, enterprise_id=company.id if enterprise is None else enterprise,
            group_id=group.id if group_id is None else group_id, user_id=user_id,
            usage_kind="member", model_name="deepseek-flash", requested_milli=100,
            status=status, usage_state="reported" if settled else "pending",
            input_tokens=10 if settled else None, output_tokens=5 if settled else None,
            actual_milli=10 if settled else None, created_at=at or now,
        ))
    add_bill("hist-current", users["current"].id)
    add_bill("hist-moved", users["moved"].id)
    add_bill("hist-moved-again", users["moved"].id)
    add_bill("hist-left", users["left"].id)
    add_bill("hist-other-group", users["other"].id, group_id=other_group.id)
    add_bill("hist-foreign", users["outsider"].id, enterprise=foreign.id)
    add_bill("hist-pending", users["pending"].id, status="reserved")
    add_bill("hist-unknown", users["pending"].id, status="unknown")
    add_bill("hist-old", users["old"].id, at=now - timedelta(days=9))
    db.commit()

    app = FastAPI(); app.include_router(router, prefix="/api")
    @app.exception_handler(AppError)
    async def app_error_handler(_, exc):
        return JSONResponse(status_code=exc.http_status, content={"message": exc.message})
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[get_current_user] = lambda x_test_user=Header(): db.get(User, int(x_test_user))
    headers = lambda who: {"x-test-user": str(users[who].id)}
    base = f"/api/billing/enterprises/{company.id}/usage"
    try:
        with TestClient(app) as client:
            old = client.get(base, headers=headers("owner"), params={"days": 7}).json()["data"]
            assert "historical_members" not in old
            all_history = client.get(base, headers=headers("owner"), params={"days": 7, "history_after": 0})
            assert all_history.status_code == 200
            assert all_history.json()["data"]["historical_members"] == {
                "items": [{"user_id": users["left"].id}], "next_after": None,
            }
            group_history = client.get(base, headers=headers("leader"),
                params={"days": 7, "group_id": group.id, "history_after": 0, "member_id": users["left"].id})
            assert group_history.status_code == 200
            assert group_history.json()["data"]["historical_members"] == {
                "items": [{"user_id": users["moved"].id}, {"user_id": users["left"].id}], "next_after": None,
                "selected_user_id": users["left"].id,
            }
            for name in ("current", "other", "pending", "outsider", "old"):
                selected = client.get(base, headers=headers("leader"), params={
                    "days": 7, "group_id": group.id, "history_after": 0, "member_id": users[name].id,
                }).json()["data"]["historical_members"]
                assert selected["selected_user_id"] is None
            assert client.get(base, headers=headers("leader"), params={"history_after": 0}).status_code == 403
            assert client.get(base, headers=headers("current"), params={"group_id": group.id, "history_after": 0}).status_code == 403
            assert client.get(base, headers=headers("outsider"), params={"group_id": group.id, "history_after": 0}).status_code == 403
            assert client.get(base, headers=headers("owner"), params={"history_after": -1}).status_code == 422
            assert client.get(base, headers=headers("owner"), params={"history_after": 2**63}).status_code == 422

            for uid in range(10001, 10029):
                add_bill(f"hist-cursor-{uid}", uid)
            db.commit()
            initial = client.get(base, headers=headers("owner"),
                params={"days": 7, "history_after": 0}).json()["data"]["historical_members"]
            later_selected = client.get(base, headers=headers("owner"),
                params={"days": 7, "history_after": 0, "member_id": 10028}).json()["data"]["historical_members"]
            assert {key: later_selected[key] for key in ("items", "next_after")} == initial
            assert {"user_id": 10028} not in initial["items"]
            assert later_selected["selected_user_id"] == 10028
            missing_later = client.get(base, headers=headers("owner"),
                params={"days": 7, "history_after": 0, "member_id": 10029}).json()["data"]["historical_members"]
            assert missing_later["selected_user_id"] is None
            for member_id in (0, -1):
                unselected = client.get(base, headers=headers("owner"),
                    params={"days": 7, "history_after": 0, "member_id": member_id}).json()["data"]["historical_members"]
                assert "selected_user_id" not in unselected
            paged_selected = client.get(base, headers=headers("owner"),
                params={"days": 7, "history_after": 10000, "member_id": 10028}).json()["data"]["historical_members"]
            assert "selected_user_id" not in paged_selected
            page1 = client.get(base, headers=headers("owner"),
                params={"days": 7, "history_after": 10000}).json()["data"]["historical_members"]
            assert page1["items"] == [{"user_id": uid} for uid in range(10001, 10026)]
            assert page1["next_after"] == 10025
            page2 = client.get(base, headers=headers("owner"),
                params={"days": 7, "history_after": page1["next_after"]}).json()["data"]["historical_members"]
            assert page2 == {"items": [{"user_id": uid} for uid in range(10026, 10029)], "next_after": None}
            exactly = client.get(base, headers=headers("owner"),
                params={"days": 7, "history_after": 10003}).json()["data"]["historical_members"]
            assert len(exactly["items"]) == 25 and exactly["next_after"] is None
            empty = client.get(base, headers=headers("owner"),
                params={"days": 7, "history_after": 10028}).json()["data"]["historical_members"]
            assert empty == {"items": [], "next_after": None}

            from app.api.v1 import billing as billing_api
            original_read = billing_api._historical_usage_members
            def demote_during_read(*args, **kwargs):
                result = original_read(*args, **kwargs)
                db.query(EnterpriseGroupMember).filter_by(group_id=group.id, user_id=users["leader"].id).update({"role": "member"})
                db.commit()
                return result
            with monkeypatch.context() as patched:
                patched.setattr(billing_api, "_historical_usage_members", demote_during_read)
                assert client.get(base, headers=headers("leader"),
                    params={"group_id": group.id, "history_after": 0, "member_id": 10028}).status_code == 403

            db.query(EnterpriseGroupMember).filter_by(group_id=group.id, user_id=users["leader"].id).update({"role": "member"})
            db.commit()
            assert client.get(base, headers=headers("leader"), params={"group_id": group.id, "history_after": 0}).status_code == 403
    finally:
        db.close()
        engine.dispose()


def test_history_utc_boundaries_unbilled_and_unattributed_group(db):
    from datetime import date
    from app.api.v1.billing import _historical_usage_members

    start = datetime(2026, 1, 2)
    def row(key, uid, *, enterprise=1, group_id=9, status="settled", actual=1, created=start):
        return BillingReservation(
            request_key=key, user_id=uid, enterprise_id=enterprise, group_id=group_id,
            usage_kind="member", model_name="deepseek-flash", requested_milli=10, status=status,
            usage_state="reported" if status == "settled" else "pending",
            input_tokens=1 if status == "settled" else None,
            output_tokens=1 if status == "settled" else None,
            actual_milli=actual, created_at=created,
        )
    db.add_all([
        row("boundary-start", 20, group_id=None),
        row("boundary-group", 21),
        row("boundary-before", 22, created=datetime(2026, 1, 1, 23, 59, 59)),
        row("boundary-end", 23, created=datetime(2026, 1, 3)),
        row("boundary-other-company", 24, enterprise=2),
        row("boundary-no-final-amount", 25, actual=None),
        row("boundary-not-settled", 26, status="reserved", actual=None),
    ])
    db.commit()
    assert _historical_usage_members(db, 1, None, days=1, today=date(2026, 1, 2), after=0) == {
        "items": [{"user_id": 20}, {"user_id": 21}], "next_after": None,
    }
    assert _historical_usage_members(db, 1, 9, days=1, today=date(2026, 1, 2), after=0) == {
        "items": [{"user_id": 21}], "next_after": None,
    }
    for uid in (20, 22, 23, 24, 25, 26):
        result = _historical_usage_members(db, 1, 9, days=1, today=date(2026, 1, 2),
                                           after=0, selected_user_id=uid)
        assert result["selected_user_id"] is None

    from sqlalchemy import event
    db.add_all([row(f"page-check-{uid}", uid) for uid in range(100, 126)])
    db.commit()
    statements = []
    def capture_query(conn, cursor, statement, parameters, context, executemany):
        statements.append(statement)
    event.listen(db.get_bind(), "before_cursor_execute", capture_query)
    try:
        first_page = _historical_usage_members(db, 1, 9, days=1, today=date(2026, 1, 2),
                                               after=0, selected_user_id=21)
        assert first_page["selected_user_id"] == 21
        assert len(statements) == 1
        statements.clear()
        absent_before_tail = _historical_usage_members(db, 1, 9, days=1, today=date(2026, 1, 2),
                                                       after=0, selected_user_id=22)
        assert absent_before_tail["selected_user_id"] is None
        assert len(statements) == 1
        statements.clear()
        later_page = _historical_usage_members(db, 1, 9, days=1, today=date(2026, 1, 2),
                                               after=0, selected_user_id=125)
        assert later_page["selected_user_id"] == 125
        assert len(statements) == 2
    finally:
        event.remove(db.get_bind(), "before_cursor_execute", capture_query)
