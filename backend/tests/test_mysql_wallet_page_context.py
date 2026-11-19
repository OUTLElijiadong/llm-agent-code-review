"""The shared Responses entry supplies only a current authorized wallet hint."""

from contextlib import nullcontext
from datetime import datetime, timezone
from uuid import uuid4

import pytest
import test_fresh_database_chain as chain
from sqlalchemy import text
from sqlalchemy.orm import sessionmaker

from app.api.v1 import agent_responses as api
from app.core.dependencies import authenticate_access_token
from app.core.security import create_access_token
from app.models.enterprise_org import Enterprise, EnterpriseMember
from app.models.user import User
from app.services.deepseek_responses_runtime import RuntimeResult

fresh_chain = chain.fresh_chain
fresh_chain_url = chain.fresh_chain_url


@pytest.mark.asyncio
async def test_mysql_wallet_page_context_current_account_and_enterprise_authority(fresh_chain, monkeypatch):
    sessions = sessionmaker(bind=fresh_chain, autoflush=False, expire_on_commit=False)
    ident = uuid4().hex[:10]
    private_company_name = f"内部企业名不进入提示-{ident}"
    with sessions.begin() as db:
        platform = db.query(User).filter_by(username="admin", role="super_admin", status=1).one()
        actors = {role: User(username=f"wallet-context-{ident}-{role}", password="fixture", role="user", status=1)
                  for role in ("owner", "manager", "employee")}
        db.add_all(actors.values())
        db.flush()
        people = {role: user.id for role, user in {**actors, "platform": platform}.items()}
        company = Enterprise(name=private_company_name, owner_id=people["owner"], seat_limit=4, status="active")
        other = Enterprise(name=f"other-{ident}", owner_id=people["platform"], seat_limit=1, status="active")
        db.add_all([company, other])
        db.flush()
        company_id, other_id = company.id, other.id
        db.add_all([
            EnterpriseMember(enterprise_id=company_id, user_id=people[role], role=member_role, status="active")
            for role, member_role in (("owner", "owner"), ("manager", "admin"), ("employee", "member"))
        ])
        db.add(EnterpriseMember(enterprise_id=other_id, user_id=people["platform"], role="owner", status="active"))

    prompts = []

    class FakeRuntime:
        def __init__(self, _db, _actor, *, surface, session_key, page_context):
            prompts.append((surface, session_key, page_context))

        async def start(self, _messages, *, run_id, **_kwargs):
            # The short context read must have released its company lock before
            # the runtime starts. A separate transaction can take an exclusive lock.
            with sessions.begin() as writer:
                writer.execute(text("SET SESSION innodb_lock_wait_timeout = 2"))
                writer.query(Enterprise.id).filter_by(id=company_id).with_for_update().one()
            return RuntimeResult(run_id=run_id, status="completed", output_text="隔离响应")

    monkeypatch.setattr(api, "AgentResponsesService", FakeRuntime)
    monkeypatch.setattr(api, "_guard_copilot_request", lambda *_args, **_kwargs: None)
    monkeypatch.setattr(api, "_response_action_billing_scope", lambda *_args, **_kwargs: nullcontext())
    monkeypatch.setattr(api, "resolve_api_config", lambda *_args: None)
    monkeypatch.setattr(api, "_schedule_profile_refresh", lambda *_args: None)

    async def invoke(role, section, enterprise_id=None, *, surface="user", before_run=None, token_expiry=None):
        with sessions() as db:
            actor = db.get(User, people[role])
            token = create_access_token(
                actor.id, actor.role, token_version=actor.token_version or 0, expires_at=token_expiry,
            )
            actor = authenticate_access_token(token, db)
            payload_context = {"path": "/billing", "section": section}
            if enterprise_id is not None:
                payload_context["enterprise_id"] = enterprise_id
            payload = api.AgentResponsesRequest(
                surface=surface, session_id=f"wallet-{ident}-{len(prompts)}",
                messages=[{"role": "user", "content": "当前页面有什么入口"}],
                page_context=payload_context,
            )
            response = await api.stream_agent_response(payload, db=db, user=actor, request=None)
            if before_run is not None:
                before_run()
            events = [chunk async for chunk in response.body_iterator]
            assert any("event: response.completed" in event for event in events), events
        prompt_surface, _, result = prompts[-1]
        assert prompt_surface == surface
        assert private_company_name not in result
        assert "不代表资源授权" in result
        return result

    assert "个人钱包" in await invoke("owner", "personal")
    assert "企业 ID" not in await invoke("owner", "enterprise")
    for role in ("owner", "manager"):
        block = await invoke(role, "enterprise", company_id)
        assert f"企业 ID：{company_id}。" in block
    assert "企业 ID" not in await invoke("employee", "enterprise", company_id)
    assert "企业 ID" not in await invoke("owner", "enterprise", other_id)
    assert "企业 ID" not in await invoke("owner", "enterprise", 2**53 - 1)
    assert "企业 ID" not in await invoke("platform", "enterprise", company_id, surface="admin")
    assert f"企业 ID：{other_id}。" in await invoke("platform", "enterprise", other_id, surface="admin")

    def demote_after_authentication():
        with sessions.begin() as writer:
            writer.query(EnterpriseMember).filter_by(enterprise_id=company_id, user_id=people["manager"]).one().role = "member"

    def revoke_after_authentication():
        with sessions.begin() as writer:
            account = writer.get(User, people["owner"])
            account.token_version = (account.token_version or 0) + 1

    old_membership = await invoke("manager", "enterprise", company_id, before_run=demote_after_authentication)
    assert "企业钱包" in old_membership and "企业 ID" not in old_membership
    old_token = await invoke("owner", "enterprise", company_id, before_run=revoke_after_authentication)
    assert "企业钱包" in old_token and "企业 ID" not in old_token

    expires_at = int(datetime.now(timezone.utc).timestamp()) + 120

    class ClockAfterExpiry(datetime):
        @classmethod
        def now(cls, tz=None):
            return datetime.fromtimestamp(expires_at, tz)

    with monkeypatch.context() as patch:
        patch.setattr(api, "datetime", ClockAfterExpiry)
        expired_hint = await invoke("owner", "enterprise", company_id, token_expiry=expires_at)
    assert "企业钱包" in expired_hint and "企业 ID" not in expired_hint
