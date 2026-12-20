"""Native client project delete flow: POST /api/projects/{id}/confirmed-deletion."""
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.api.v1 import projects
from app.core import error_handlers
from app.core.database import Base, get_db
from app.core.permission_codes import PermissionCode
from app.core.security import create_access_token
from app.models import load_all_models
from app.models.project import Project
from app.models.rbac import Permission, Role, RolePermission, UserRole
from app.models.user import User


def _build(tmp_path):
    load_all_models()
    engine = create_engine(
        f"sqlite:///{tmp_path / 'confirmed-deletion.db'}",
        connect_args={"check_same_thread": False},
    )
    Base.metadata.create_all(engine)
    factory = sessionmaker(bind=engine, expire_on_commit=False, autoflush=False)
    with factory.begin() as db:
        db.add_all([
            User(id=1, username="owner", password="x", role="user", status=1, token_version=0),
            User(id=2, username="stranger", password="x", role="user", status=1, token_version=0),
        ])
        role = Role(name="用户", code="user", status="active")
        permission = Permission(name="删除项目", code=PermissionCode.PROJECT_DELETE, module="project")
        db.add_all([role, permission])
        db.flush()
        db.add_all([
            UserRole(user_id=1, role_id=role.id),
            RolePermission(role_id=role.id, permission_id=permission.id),
        ])
        db.add(Project(id=1, user_id=1, project_name="demo-e2e", status="active"))
    app = FastAPI()
    error_handlers.register_handlers(app)
    app.include_router(projects.router, prefix="/api/projects")

    def override_db():
        with factory() as db:
            yield db

    app.dependency_overrides[get_db] = override_db
    return app, factory, engine


def test_confirmed_deletion_requires_matching_name_then_soft_deletes(tmp_path):
    app, factory, engine = _build(tmp_path)
    headers = {"Authorization": f"Bearer {create_access_token(1, 'user')}"}
    with TestClient(app) as client:
        wrong = client.post(
            "/api/projects/1/confirmed-deletion", headers=headers,
            json={"expected_name": "not-the-project"},
        )
        assert wrong.status_code == 409
        with factory() as db:
            assert db.get(Project, 1).status == "active"

        ok = client.post(
            "/api/projects/1/confirmed-deletion", headers=headers,
            json={"expected_name": "demo-e2e"},
        )
        assert ok.status_code == 200
    with factory() as db:
        assert db.get(Project, 1).status == "deleted"
    engine.dispose()


def test_confirmed_deletion_requires_project_delete_permission(tmp_path):
    app, factory, engine = _build(tmp_path)
    headers = {"Authorization": f"Bearer {create_access_token(2, 'user')}"}
    with TestClient(app) as client:
        denied = client.post(
            "/api/projects/1/confirmed-deletion", headers=headers,
            json={"expected_name": "demo-e2e"},
        )
    assert denied.status_code == 403
    with factory() as db:
        assert db.get(Project, 1).status == "active"
    engine.dispose()
