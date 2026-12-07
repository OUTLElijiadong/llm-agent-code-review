"""Exercise the four ignored Rust client contracts on an isolated loopback HTTP server.

Run `PRISM_RUN_NATIVE_CONTRACT=1 python -m pytest -q tests/test_native_role_http_contract.py`
from backend with the native build prerequisites installed. Membership, asset publication,
task detail and RBAC reads use the repository's FastAPI routers and an ephemeral SQLite
database. Login and the versioned account-management protocol are test doubles: the
latter protocol is not implemented by the backend in this checkout.
"""
from __future__ import annotations

import os
import socket
import subprocess
import threading
import time
from pathlib import Path

import pytest
import uvicorn
from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.responses import JSONResponse, StreamingResponse
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker

from app.api.v1 import agent_governance, auth, enterprise_assets, enterprise_org, rbac, review
from app.core.database import Base, get_db
from app.core.dependencies import get_current_user
from app.core.exceptions import AppError
from app.models.enterprise_org import Enterprise, EnterpriseGroup, EnterpriseGroupMember, EnterpriseMember
from app.models.project import Project
from app.models.rbac import Role, UserRole, RolePermission, Permission
from app.models.review_task import ReviewTask
from app.models.user import User
from app.services.agent_responses_service import redact_agent_event_value


PEOPLE = {
    1: ('admin', 'super_admin'), 2: ('ordinary', 'user'), 3: ('manager', 'admin'),
    4: ('receipt-lost', 'user'), 5: ('legacy', 'user'), 6: ('managed', 'user'),
    7: ('incomplete', 'user'), 8: ('basic', 'user'), 9: ('reviewer', 'reviewer'),
    10: ('group-lead', 'user'), 11: ('company-admin', 'user'), 12: ('company-owner', 'user'),
}


def seed(db):
    for uid, (name, role) in PEOPLE.items():
        db.add(User(id=uid, username=name, role=role, password='fixture-only', status=1))
    for rid, role in enumerate(('user', 'reviewer', 'admin', 'super_admin'), 1):
        db.add(Role(id=rid, code=role, name=role, status='active'))
        db.add_all(UserRole(user_id=uid, role_id=rid) for uid, (_, r) in PEOPLE.items() if r == role)
    db.add(Permission(id=1, code='review:view', name='查看审查', module='review'))
    db.add(RolePermission(role_id=2, permission_id=1))
    for org in (41, 42):
        db.add(Enterprise(id=org, name=f'Fixture {org}', owner_id=12, seat_limit=3, paid_order_id=f'test-{org}'))
        db.add(EnterpriseMember(enterprise_id=org, user_id=12, role='owner'))
    db.add_all([EnterpriseMember(enterprise_id=41, user_id=10, role='member'),
                EnterpriseMember(enterprise_id=41, user_id=11, role='admin')])
    for gid in (501, 502):
        db.add(EnterpriseGroup(id=gid, enterprise_id=41, name=f'Fixture {gid}'))
    db.add(EnterpriseGroupMember(enterprise_id=41, group_id=501, user_id=10, role='leader'))
    for pid, uid in ((51, 9), (52, 12)):
        db.add(Project(id=pid, user_id=uid, project_name=f'Project {pid}'))
        db.add(ReviewTask(id=pid+450, project_id=pid, user_id=uid, task_name='Fixture review',
                          status='running', total_files=2, processed_files=1, summary='Private fixture report'))
    db.commit()


def envelope(value):
    return {'code': 0, 'data': value}


def drop_receipt():
    # Advertise a body larger than the transmitted bytes to simulate a committed
    # operation followed by a transport error, independently of the Rust client.
    return StreamingResponse(iter([b'{']), media_type='application/json', headers={'content-length': '80'})


def install_account_protocol_double(app):
    revisions = dict.fromkeys(PEOPLE, 1)
    approvals = {}

    def admin_actor(user: User = Depends(get_current_user)):
        if user.role not in ('admin', 'super_admin'):
            raise HTTPException(403)
        return user

    def record(user):
        return dict(id=str(user.id), username=user.username, role=user.role, revision=revisions[user.id],
                    choices=['user', 'reviewer', 'admin'])

    @app.get('/api/rbac/client-capabilities')
    def capabilities(target_id: int | None = None, actor=Depends(admin_actor), db=Depends(get_db)):
        result = dict(account_approvals=1, actor_id=str(actor.id), direct=actor.role == 'super_admin')
        if target_id is not None:
            target = db.get(User, target_id)
            if not target or target_id == 5:
                raise HTTPException(404)
            result['target'] = dict(id=str(target.id), username=target.username, status=target.status)
        return envelope(result)

    @app.get('/api/rbac/role-assignments')
    def lookup(username: str, actor=Depends(admin_actor), db=Depends(get_db)):
        target = db.query(User).filter_by(username=username).one_or_none()
        if target is None:
            raise HTTPException(404)
        return envelope(record(target))

    @app.put('/api/rbac/role-assignments/{uid}')
    def assign(uid: int, body: dict, actor=Depends(admin_actor), db=Depends(get_db)):
        target = db.get(User, uid)
        if body['expected_revision'] != revisions[uid] or body['expected_role'] != target.role:
            raise HTTPException(409)
        aid = str(9_007_199_254_740_993 + len(approvals))
        approvals[aid] = dict(id_text=aid, action='user.set_role', status='pending',
                              request_json={**body, 'user_id': str(uid), 'username': target.username,
                                            'test_api_token': 'fixture-private-value'})
        return envelope({**record(target), 'status': 'pending', 'approval_id': aid})

    @app.get('/api/admin/approvals')
    def pending(status: str, action: str, actor=Depends(admin_actor)):
        return envelope([{**row, 'request_json': redact_agent_event_value(row['request_json'])}
                         for row in approvals.values() if (row['status'], row['action']) == (status, action)])

    @app.post('/api/admin/approvals/{aid}/approve')
    def approve(aid: str, expected_action: str, actor=Depends(admin_actor), db=Depends(get_db)):
        item = approvals[aid]
        if actor.role != 'super_admin' or item['action'] != expected_action:
            raise HTTPException(403)
        fields = item['request_json']
        target = db.get(User, int(fields['user_id']))
        if item['status'] != 'pending' or revisions[target.id] != fields['expected_revision']:
            raise HTTPException(409)
        target.role = fields['role']
        db.commit()
        revisions[target.id] += 1
        item['status'] = 'approved'
        return drop_receipt() if target.username == 'receipt-lost' else envelope({**item, 'request_json': redact_agent_event_value(fields)})

    @app.post('/api/users/{uid}/toggle-status')
    def toggle(uid: int, body: dict, actor=Depends(admin_actor), db=Depends(get_db)):
        if actor.role == 'super_admin':
            db.get(User, uid).status = body['status']
            db.commit()
            return envelope(None)
        return envelope({'status': 'pending', 'approval_id': '50'} if uid != 7 else {})

    @app.delete('/api/users/{uid}')
    def delete(uid: int, actor=Depends(admin_actor), db=Depends(get_db)):
        if actor.role != 'super_admin':
            raise HTTPException(403)
        db.get(User, uid).status = -1
        db.commit()
        return envelope(None)


@pytest.fixture(params=[True, False], ids=['versioned-account-fixture', 'repository-routes'])
def native_origin(tmp_path, request):
    engine = create_engine(f'sqlite:///{tmp_path / "fixture.sqlite"}')
    Base.metadata.create_all(engine)
    sessions = sessionmaker(bind=engine, expire_on_commit=False)
    with sessions() as db:
        seed(db)

    def get_session():
        with sessions() as db:
            yield db

    def actor(authorization: str = Header(''), db: Session = Depends(get_db)):
        token = authorization.removeprefix('Bearer fixture-')
        if not token.isdecimal() or int(token) not in PEOPLE:
            raise HTTPException(401)
        return db.get(User, int(token))

    app = FastAPI()
    app.dependency_overrides.update({get_db: get_session, get_current_user: actor})
    @app.exception_handler(AppError)
    async def app_error(_, exc):
        return JSONResponse({'code': exc.code, 'message': exc.message}, status_code=exc.http_status)

    @app.post('/api/auth/login')
    def login(body: dict, db=Depends(get_db)):
        person = db.query(User).filter_by(username=body['username']).first()
        if not person or body['password'] != 'Synthetic-role-http-1!':
            raise HTTPException(401)
        return envelope(dict(access_token=f'fixture-{person.id}', token_type='Bearer', expires_in=300,
                             user=dict(id=person.id, username=person.username, role=person.role)))

    if request.param:
        install_account_protocol_double(app)
    app.include_router(agent_governance.router, prefix='/api/admin')
    app.include_router(auth.router, prefix='/api/auth')
    app.include_router(rbac.router, prefix='/api/rbac')
    app.include_router(enterprise_org.router, prefix='/api/enterprises')
    app.include_router(enterprise_assets.router, prefix='/api')
    app.include_router(enterprise_assets.publication_router, prefix='/api')
    app.include_router(review.router, prefix='/api/review')

    withdrawal_receipts = set()
    @app.middleware('http')
    async def lose_first_withdraw_receipt(request, call_next):
        response = await call_next(request)
        path = request.url.path
        if (request.method == 'POST' and path.endswith('/withdraw') and response.status_code == 200
                and path not in withdrawal_receipts):
            withdrawal_receipts.add(path)
            return drop_receipt()
        return response

    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        server = uvicorn.Server(uvicorn.Config(app, lifespan='off', access_log=False, log_level='critical'))
        worker = threading.Thread(target=server.run, kwargs={'sockets': [sock]}, daemon=True)
        worker.start()
        try:
            deadline = time.monotonic() + 10
            while not server.started and worker.is_alive() and time.monotonic() < deadline:
                time.sleep(0.01)
            assert server.started
            yield f'http://127.0.0.1:{sock.getsockname()[1]}', request.param
        finally:
            server.should_exit = True
            worker.join(10)
            engine.dispose()


@pytest.mark.skipif(os.environ.get('PRISM_RUN_NATIVE_CONTRACT') != '1', reason='requires the native Tauri toolchain')
def test_role_contracts_over_loopback(native_origin):
    crate = Path(__file__).resolve().parents[2] / 'clients' / 'tauri' / 'src-tauri'
    origin, versioned = native_origin
    selector = 'role_http_contract::' if versioned else 'role_http_contract::unversioned_repository'
    args = ['cargo', 'test', '--locked', '--features', 'custom-protocol', '--lib', selector,
            '--', '--ignored', '--test-threads=1']
    if versioned:
        args.extend(['--skip', 'unversioned_repository'])
    subprocess.run(args, cwd=crate, env={**os.environ, 'PRISM_ROLE_HTTP_ORIGIN': origin}, check=True)
