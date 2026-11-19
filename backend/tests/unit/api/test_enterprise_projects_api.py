"""企业项目绑定、目录与角色授权的 HTTP 边界测试。"""

import pytest
from fastapi import FastAPI, Header
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.api.v1.enterprise_projects import router
from app.core.database import Base, get_db
from app.core.dependencies import get_current_user
from app.core.exceptions import AppError
from app.models import billing_ledger  # noqa: F401 - registers billing tables used by org membership checks
from app.models.project import Project
from app.models.user import User
from app.services.enterprise_org_service import (
    accept_invitation,
    create_enterprise_from_paid_order,
    create_group,
    create_invitation,
    set_group_member,
)


@pytest.fixture
def setup():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    session_factory = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)
    db = session_factory()
    owner = User(username="corp_owner", password="x", role="user", status=1)
    leader = User(username="corp_leader", password="x", role="user", status=1)
    employee = User(username="corp_employee", password="x", role="user", status=1)
    other_group_member = User(username="corp_other", password="x", role="user", status=1)
    outsider = User(username="corp_outsider", password="x", role="user", status=1)
    db.add_all((owner, leader, employee, other_group_member, outsider))
    db.flush()
    company = create_enterprise_from_paid_order(
        db, owner_id=owner.id, name="项目授权测试公司", seat_limit=5, paid_order_id="project-api-order",
    )
    for member in (leader, employee, other_group_member):
        accept_invitation(db, create_invitation(db, company.id, owner.id), member.id)
    group = create_group(db, company.id, owner.id, "研发组")
    set_group_member(db, company.id, group.id, owner.id, leader.id, "leader")
    set_group_member(db, company.id, group.id, owner.id, employee.id, "member")
    project = Project(user_id=employee.id, project_name="员工个人项目", language="python")
    db.add(project)
    db.commit()

    app = FastAPI()
    app.include_router(router, prefix="/api")

    @app.exception_handler(AppError)
    async def app_error(_, exc):
        return JSONResponse(status_code=exc.http_status, content={"message": exc.message})

    def current_user(x_test_user: int = Header()):
        return db.get(User, x_test_user)

    app.dependency_overrides[get_current_user] = current_user
    app.dependency_overrides[get_db] = lambda: db
    with TestClient(app) as client:
        yield (
            client, db, company.id, group.id, project.id, owner.id, leader.id,
            employee.id, other_group_member.id, outsider.id,
        )
    db.close()
    engine.dispose()


def _headers(user_id: int) -> dict[str, str]:
    return {"x-test-user": str(user_id)}


def test_enterprise_project_binding_scopes_group_and_grant_http_access(setup):
    client, _, enterprise_id, group_id, project_id, owner_id, leader_id, employee_id, other_id, outsider_id = setup
    base = f"/api/enterprises/{enterprise_id}/projects"

    assert client.get(base, headers=_headers(leader_id)).json()["data"] == []
    bound = client.post(
        base,
        headers=_headers(employee_id),
        json={"project_id": project_id, "group_id": group_id},
    )
    assert bound.status_code == 200
    assert bound.json()["data"]["project_id"] == project_id
    assert client.post(base, headers=_headers(employee_id),
                       json={"project_id": project_id, "group_id": group_id}).status_code == 409

    leader_projects = client.get(base, headers=_headers(leader_id)).json()["data"]
    assert leader_projects[0]["role"] == "leader"
    employee_projects = client.get(base, headers=_headers(employee_id)).json()["data"]
    assert employee_projects[0]["role"] == "editor"
    assert client.get(base, headers=_headers(outsider_id)).status_code == 403

    leader_grant = client.put(
        f"{base}/{project_id}/grants/{other_id}",
        headers=_headers(leader_id),
        json={"role": "viewer"},
    )
    assert leader_grant.status_code == 403
    admin_grant = client.put(
        f"{base}/{project_id}/grants/{other_id}",
        headers=_headers(owner_id),
        json={"role": "viewer"},
    )
    assert admin_grant.status_code == 200
    assert client.get(base, headers=_headers(other_id)).json()["data"][0]["role"] == "viewer"
    assert client.delete(f"{base}/{project_id}/grants/{other_id}", headers=_headers(owner_id)).status_code == 200
    assert client.get(base, headers=_headers(other_id)).json()["data"] == []


def test_non_owner_cannot_bind_project_or_borrow_platform_role_for_enterprise_project(setup):
    client, _, enterprise_id, group_id, project_id, _, leader_id, _, _, outsider_id = setup
    base = f"/api/enterprises/{enterprise_id}/projects"

    denied_bind = client.post(
        base,
        headers=_headers(leader_id),
        json={"project_id": project_id, "group_id": group_id},
    )
    assert denied_bind.status_code == 403
    assert client.get(base, headers=_headers(outsider_id)).status_code == 403


def test_owned_candidates_filter_owner_status_binding_and_paginate(setup):
    from app.models.enterprise_project import EnterpriseProject
    from app.models.project_member import ProjectMember

    client, db, enterprise_id, group_id, project_id, owner_id, leader_id, employee_id, _, outsider_id = setup
    own = Project(user_id=employee_id, project_name="Alpha owned", language="python")
    shared = Project(user_id=leader_id, project_name="Alpha shared", language="python")
    hidden = Project(user_id=employee_id, project_name="Alpha hidden", language="python", status="deleted")
    bound = Project(user_id=employee_id, project_name="Alpha bound", language="python")
    db.add_all([own, shared, hidden, bound])
    db.flush()
    db.add(ProjectMember(project_id=shared.id, user_id=employee_id, role_in_project="viewer"))
    foreign_company = create_enterprise_from_paid_order(
        db, owner_id=outsider_id, name="外部企业", seat_limit=2, paid_order_id="other-project-api-order",
    )
    foreign_group = create_group(db, foreign_company.id, outsider_id, "外部小组")
    db.add(EnterpriseProject(enterprise_id=foreign_company.id, project_id=bound.id,
                             group_id=foreign_group.id, status="inactive"))
    db.commit()

    url = f"/api/enterprises/{enterprise_id}/projects/owned-candidates"
    response = client.get(url, headers=_headers(employee_id))
    assert response.status_code == 200
    data = response.json()["data"]
    assert {item["project_id"] for item in data["items"]} == {project_id, own.id}
    assert all(set(item) == {"project_id", "project_name"} for item in data["items"])
    assert client.get(url, headers=_headers(outsider_id)).status_code == 403
    search = client.get(url, headers=_headers(employee_id), params={"keyword": "Alpha"}).json()["data"]
    assert search["total"] == 1 and search["items"][0]["project_id"] == own.id
    assert client.get(url, headers=_headers(employee_id), params={"keyword": "missing"}).json()["data"] == {
        "items": [], "total": 0,
    }
    assert client.get(url, headers=_headers(employee_id), params={"keyword": "%"}).json()["data"]["total"] == 0
    first = client.get(url, headers=_headers(employee_id), params={"limit": 1, "offset": 0}).json()["data"]
    second = client.get(url, headers=_headers(employee_id), params={"limit": 1, "offset": 1}).json()["data"]
    assert first["total"] == second["total"] == 2
    assert first["items"][0]["project_id"] != second["items"][0]["project_id"]
    assert client.get(url, headers=_headers(employee_id), params={"offset": 100}).json()["data"] == {
        "items": [], "total": 2,
    }
    assert client.get(url, headers=_headers(employee_id), params={"limit": 101}).status_code == 422


def test_project_grant_candidates_follow_manage_scope_and_refresh(setup):
    from app.models.enterprise_org import EnterpriseGroupMember, EnterpriseMember

    client, db, enterprise_id, group_id, project_id, owner_id, leader_id, employee_id, other_id, outsider_id = setup
    base = f"/api/enterprises/{enterprise_id}/projects"
    assert client.post(base, headers=_headers(employee_id), json={"project_id": project_id, "group_id": group_id}).status_code == 200
    url = f"{base}/{project_id}/grants"
    owner_list = client.get(url, headers=_headers(owner_id))
    assert owner_list.status_code == 200
    rows = {item["user_id"]: item for item in owner_list.json()["data"]["items"]}
    assert set(rows) == {employee_id, other_id}
    assert rows[employee_id]["role"] == "editor" and rows[employee_id]["is_group_member"] is True
    assert rows[other_id]["role"] is None and rows[other_id]["is_group_member"] is False
    assert all(set(row) == {"user_id", "display_name", "role", "is_group_member"} for row in rows.values())

    leader_list = client.get(url, headers=_headers(leader_id)).json()["data"]
    assert [row["user_id"] for row in leader_list["items"]] == [employee_id]
    assert client.get(url, headers=_headers(employee_id)).status_code == 403
    assert client.get(url, headers=_headers(outsider_id)).status_code == 403
    foreign_company = create_enterprise_from_paid_order(
        db, owner_id=outsider_id, name="授权边界外企", seat_limit=2, paid_order_id="grants-foreign-order",
    )
    foreign_url = f"/api/enterprises/{foreign_company.id}/projects/{project_id}/grants"
    assert client.get(foreign_url, headers=_headers(outsider_id)).status_code == 404
    member = db.query(EnterpriseMember).filter_by(enterprise_id=enterprise_id, user_id=other_id).one()
    member.role = "admin"
    db.commit()
    admin_rows = client.get(url, headers=_headers(other_id)).json()["data"]["items"]
    assert {row["user_id"] for row in admin_rows} == {employee_id}
    member.role = "member"
    db.commit()
    assert client.get(url, headers=_headers(owner_id), params={"keyword": "corp_other"}).json()["data"]["total"] == 1
    assert client.get(url, headers=_headers(owner_id), params={"keyword": "missing"}).json()["data"] == {
        "items": [], "total": 0,
    }
    assert client.get(url, headers=_headers(owner_id), params={"keyword": "%"}).json()["data"]["total"] == 0
    first = client.get(url, headers=_headers(owner_id), params={"limit": 1, "offset": 0}).json()["data"]
    second = client.get(url, headers=_headers(owner_id), params={"limit": 1, "offset": 1}).json()["data"]
    assert first["total"] == second["total"] == 2
    assert first["items"][0]["user_id"] != second["items"][0]["user_id"]
    assert client.get(url, headers=_headers(owner_id), params={"offset": 100}).json()["data"] == {
        "items": [], "total": 2,
    }
    other_group = create_group(db, enterprise_id, owner_id, "另一个组")
    set_group_member(db, enterprise_id, other_group.id, owner_id, other_id, "leader")
    assert other_id in {row["user_id"] for row in client.get(url, headers=_headers(owner_id)).json()["data"]["items"]}
    assert other_id not in {row["user_id"] for row in client.get(url, headers=_headers(leader_id)).json()["data"]["items"]}
    assert client.put(f"{url}/{other_id}", headers=_headers(owner_id), json={"role": "viewer"}).status_code == 200
    updated = client.get(url, headers=_headers(owner_id)).json()["data"]["items"]
    assert next(row for row in updated if row["user_id"] == other_id)["role"] == "viewer"
    assert client.delete(f"{url}/{other_id}", headers=_headers(owner_id)).status_code == 200
    updated = client.get(url, headers=_headers(owner_id)).json()["data"]["items"]
    assert next(row for row in updated if row["user_id"] == other_id)["role"] is None

    db.query(User).filter_by(id=other_id).update({"status": 0})
    db.commit()
    assert client.get(url, headers=_headers(owner_id)).json()["data"]["total"] == 1
    db.query(EnterpriseMember).filter_by(enterprise_id=enterprise_id, user_id=employee_id).update({"status": "inactive"})
    db.query(EnterpriseGroupMember).filter_by(enterprise_id=enterprise_id, group_id=group_id, user_id=employee_id).update({"status": "inactive"})
    db.commit()
    assert client.get(url, headers=_headers(owner_id)).json()["data"] == {"items": [], "total": 0}
