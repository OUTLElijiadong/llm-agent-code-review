"""MySQL RR: enterprise-chat authority must be current at result publication."""

import json
from concurrent.futures import ThreadPoolExecutor
from threading import Event
from uuid import uuid4

import pytest
import test_fresh_database_chain as chain
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.orm import sessionmaker

from app.core.exceptions import ForbiddenError
from app.models.enterprise_assistant_runtime import EnterpriseAssistantRuntimeState
from app.models.enterprise_chat import EnterpriseAssistantRun, EnterpriseChatMessage, EnterpriseConversation
from app.models.enterprise_org import Enterprise, EnterpriseGroup, EnterpriseGroupMember, EnterpriseMember
from app.models.user import User
from app.services import enterprise_assistant_clarification_service as clarification
from app.services import enterprise_assistant_runtime_service as runtime
from app.services import enterprise_assistant_service, enterprise_chat_service, enterprise_org_service

fresh_chain = chain.fresh_chain
fresh_chain_url = chain.fresh_chain_url


def _seed(
    engine,
    *,
    prior_authority_before_source=False,
    actor_role="member",
    source_authority_rank=1,
    include_prior_message=True,
):
    sessions = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)
    key = uuid4().hex[:12]
    with sessions.begin() as db:
        owner, actor, author = [
            User(username=f"chat-{label}-{key}", password="x", role="user", status=1)
            for label in ("owner", "actor", "author")
        ]
        db.add_all([owner, actor, author])
        db.flush()
        company = Enterprise(
            name=f"chat-{key}", owner_id=owner.id, seat_limit=3, paid_order_id=f"chat-{key}", status="active"
        )
        db.add(company)
        db.flush()
        group = EnterpriseGroup(enterprise_id=company.id, name="group", status="active")
        db.add(group)
        db.flush()
        db.add_all(
            [
                EnterpriseMember(enterprise_id=company.id, user_id=owner.id, role="owner", status="active"),
                EnterpriseMember(enterprise_id=company.id, user_id=actor.id, role=actor_role, status="active"),
                EnterpriseMember(enterprise_id=company.id, user_id=author.id, role="admin", status="active"),
                EnterpriseGroupMember(
                    enterprise_id=company.id, group_id=group.id, user_id=actor.id, role="member", status="active"
                ),
                EnterpriseGroupMember(
                    enterprise_id=company.id, group_id=group.id, user_id=author.id, role="leader", status="active"
                ),
            ]
        )
        db.flush()
        room = EnterpriseConversation(
            enterprise_id=company.id,
            kind="group",
            conversation_key=f"group:{group.id}",
            group_id=group.id,
            created_by=owner.id,
        )
        db.add(room)
        db.flush()
        source = EnterpriseChatMessage(
            enterprise_id=company.id,
            conversation_id=room.id,
            sender_id=actor.id,
            sender_type="human",
            client_message_id="source",
            content="@小菱 回答",
            sender_authority_rank=source_authority_rank,
        )
        earlier = EnterpriseChatMessage(
            enterprise_id=company.id,
            conversation_id=room.id,
            sender_id=author.id,
            sender_type="human",
            client_message_id="prior",
            content="@小菱 原管理员指令" if prior_authority_before_source else "原管理员指令",
            sender_authority_rank=3 if prior_authority_before_source else None,
        )
        if include_prior_message and prior_authority_before_source:
            db.add(earlier)
            db.flush()
            db.add(source)
            snapshot_messages = [earlier, source]
        elif include_prior_message:
            db.add_all([source, earlier])
            snapshot_messages = [source, earlier]
        else:
            db.add(source)
            snapshot_messages = [source]
        db.flush()
        snapshot = runtime._role_snapshot(
            db, enterprise_id=company.id, room=room, messages=snapshot_messages, initiator_id=actor.id
        )
        run = EnterpriseAssistantRun(
            public_id=f"chat-{key}",
            request_key=f"chat-{key}",
            enterprise_id=company.id,
            conversation_id=room.id,
            group_id=group.id,
            initiator_user_id=actor.id,
            source_message_id=source.id,
            status="running",
            attempt_count=1,
            model_name="test",
            prompt_sha256="a" * 64,
        )
        db.add(run)
        db.flush()
        checkpoint = runtime.RunCheckpoint(
            run_id=run.public_id,
            model="test",
            transcript=[],
            tools=[],
            status="completed",
            output_text="不得发布的旧答案",
        )
        db.add(
            EnterpriseAssistantRuntimeState(
                assistant_run_id=run.id,
                enterprise_id=company.id,
                conversation_id=room.id,
                group_id=group.id,
                initiator_user_id=actor.id,
                source_message_id=source.id,
                status="completed",
                checkpoint_json=runtime._json(checkpoint.to_dict()),
                permission_snapshot_json=runtime._json(snapshot),
                permission_snapshot_sha256=runtime._digest(snapshot),
                lease_generation=1,
                billing_invocation_count=1,
                version=1,
            )
        )
        return sessions, company.id, group.id, owner.id, author.id, room.id, run.public_id


def _install_not_required_model_send_clearance(sessions, run_public_id):
    with sessions.begin() as db:
        run = db.query(EnterpriseAssistantRun).filter_by(public_id=run_public_id).one()
        state = db.query(EnterpriseAssistantRuntimeState).filter_by(assistant_run_id=run.id).one()
        checkpoint = runtime.RunCheckpoint.from_dict(json.loads(state.checkpoint_json or "{}"))
        evidence = clarification.model_send_evidence(db, run)
        checkpoint.context_metadata["model_send_clearance"] = {
            "status": "not_required",
            "candidate_message_ids": [],
            "fingerprint": evidence["fingerprint"],
            "authority_version_sha256": evidence["authority_version_sha256"],
        }
        state.checkpoint_json = runtime._json(checkpoint.to_dict())


def _initiator_user_id(sessions, run_public_id):
    with sessions() as db:
        run = db.query(EnterpriseAssistantRun).filter_by(public_id=run_public_id).one()
        return int(run.initiator_user_id)


def test_published_answer_persists_the_latest_human_message_boundary(fresh_chain, monkeypatch):
    sessions, enterprise_id, group_id, _owner_id, _author_id, room_id, public_id = _seed(
        fresh_chain, actor_role="admin", source_authority_rank=3, include_prior_message=False,
    )
    with sessions.begin() as db:
        employee = User(username=f"chat-boundary-{uuid4().hex[:12]}", password="x", role="user", status=1)
        db.add(employee)
        db.flush()
        db.add_all([
            EnterpriseMember(enterprise_id=enterprise_id, user_id=employee.id, role="member", status="active"),
            EnterpriseGroupMember(
                enterprise_id=enterprise_id, group_id=group_id, user_id=employee.id,
                role="member", status="active",
            ),
        ])
        employee_id = int(employee.id)
    _install_not_required_model_send_clearance(sessions, public_id)
    monkeypatch.setattr(enterprise_assistant_service, "_require_subscription", lambda *_a, **_k: None)
    monkeypatch.setattr(
        "app.services.billing_checkout_service.enterprise_subscription_status", lambda *_a, **_k: "active"
    )
    monkeypatch.setattr(
        "app.services.billing_checkout_service.enterprise_subscription_refund_pending", lambda *_a, **_k: False
    )
    monkeypatch.setattr(
        runtime, "_reservations_for_run", lambda *_a: [type("Reservation", (), {"status": "settled"})()]
    )

    with sessions() as db:
        intervening = enterprise_chat_service.send_message(
            db, enterprise_id, employee_id, room_id, "message-during-answer", "请补充背景信息",
        )
        intervening_id = int(intervening.id)

    result = runtime._finalize_runtime(
        sessions, enterprise_id=enterprise_id, conversation_id=room_id, run_public_id=public_id, expected_generation=1,
    )
    assert result["status"] == "completed"
    with sessions() as db:
        answer = db.query(EnterpriseChatMessage).filter_by(assistant_run_id=(
            db.query(EnterpriseAssistantRun.id).filter_by(public_id=public_id).scalar()
        )).one()
        assert answer.discussion_closed_through_message_id == intervening_id


def _change(db, kind, enterprise_id, group_id, owner_id, target_user_id):
    if kind == "group":
        enterprise_org_service.remove_group_member(db, enterprise_id, group_id, owner_id, target_user_id)
    elif kind == "member":
        enterprise_org_service.remove_enterprise_member(db, enterprise_id, owner_id, target_user_id)
    elif kind == "role":
        enterprise_org_service.set_enterprise_role(db, enterprise_id, owner_id, target_user_id, "member")
    else:
        db.query(User).filter_by(id=target_user_id).one().status = 0
        db.flush()


def test_mysql_directive_snapshot_is_required_and_message_is_immutable(fresh_chain):
    sessions, enterprise_id, _group_id, _owner_id, author_id, room_id, _run_id = _seed(fresh_chain)
    with sessions() as db:
        directive = enterprise_chat_service.send_message(
            db, enterprise_id, author_id, room_id, "immutable-directive", "@小菱 请暂停并核对",
        )
        directive_id = int(directive.id)
        assert directive.sender_authority_rank == 3
    with sessions() as db:
        ordinary = enterprise_chat_service.send_message(
            db, enterprise_id, author_id, room_id, "ordinary-authority", "请先暂停并核对",
        )
        assert ordinary.sender_authority_rank == 3
    with sessions() as db:
        directive = db.get(EnterpriseChatMessage, directive_id)
        params = {
            "id": directive_id,
            "enterprise_id": enterprise_id,
            "conversation_id": room_id,
            "sender_id": author_id,
            "client_message_id": directive.client_message_id,
            "content": directive.content,
            "rank": directive.sender_authority_rank,
        }

    invalid_writes = [
        (
            "INSERT INTO enterprise_chat_message "
            "(enterprise_id, conversation_id, sender_id, sender_type, client_message_id, content, "
            "create_time, update_time) VALUES (:enterprise_id, :conversation_id, :sender_id, 'human', "
            "'missing-rank', '@小菱 缺少发送时快照', UTC_TIMESTAMP(), UTC_TIMESTAMP())",
            params,
        ),
        (
            "UPDATE enterprise_chat_message SET content='普通消息' WHERE id=:id",
            params,
        ),
        (
            "UPDATE enterprise_chat_message SET sender_authority_rank=2 WHERE id=:id",
            params,
        ),
        (
            "DELETE FROM enterprise_chat_message WHERE id=:id",
            params,
        ),
        (
            "REPLACE INTO enterprise_chat_message "
            "(id, enterprise_id, conversation_id, sender_id, sender_type, client_message_id, content, "
            "sender_authority_rank, create_time, update_time) VALUES (:id, :enterprise_id, :conversation_id, "
            ":sender_id, 'human', :client_message_id, '@小菱 覆盖消息', :rank, UTC_TIMESTAMP(), UTC_TIMESTAMP())",
            params,
        ),
    ]
    for statement, values in invalid_writes:
        with pytest.raises(DBAPIError):
            with fresh_chain.begin() as connection:
                connection.execute(text(statement), values)

    with sessions() as db:
        persisted = db.get(EnterpriseChatMessage, directive_id)
        assert persisted.content == "@小菱 请暂停并核对"
        assert persisted.sender_authority_rank == 3


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("content", "@小菱 请暂停 abc"),
        ("client_message_id", "IMMUTABLE-DIRECTIVE"),
    ],
)
def test_mysql_directive_identity_uses_byte_comparison(fresh_chain, field, value):
    sessions, enterprise_id, _group_id, _owner_id, author_id, room_id, _run_id = _seed(fresh_chain)
    with sessions.begin() as db:
        directive = enterprise_chat_service.send_message(
            db, enterprise_id, author_id, room_id, "immutable-directive", "@小菱 请暂停 ABC",
        )
        directive_id = int(directive.id)

    with pytest.raises(DBAPIError):
        with fresh_chain.begin() as connection:
            connection.execute(
                text(f"UPDATE enterprise_chat_message SET {field}=:value WHERE id=:id"),
                {"id": directive_id, "value": value},
            )


@pytest.mark.parametrize("kind", ["group", "member", "role", "disabled"])
def test_revoked_message_author_cannot_publish_from_old_rr_snapshot(fresh_chain, monkeypatch, kind):
    sessions, enterprise_id, group_id, owner_id, _author_id, room_id, public_id = _seed(
        fresh_chain, actor_role="admin", source_authority_rank=3, include_prior_message=False,
    )
    initiator_id = _initiator_user_id(sessions, public_id)
    _install_not_required_model_send_clearance(sessions, public_id)
    monkeypatch.setattr(enterprise_assistant_service, "_require_subscription", lambda *_a, **_k: None)
    monkeypatch.setattr(
        "app.services.billing_checkout_service.enterprise_subscription_status", lambda *_a, **_k: "active"
    )
    monkeypatch.setattr(
        "app.services.billing_checkout_service.enterprise_subscription_refund_pending", lambda *_a, **_k: False
    )
    paused, proceed = Event(), Event()

    def reservations(db, _run):
        # Match the ordinary reservation SELECT which starts the RR snapshot.
        db.query(EnterpriseMember).filter_by(enterprise_id=enterprise_id).count()
        paused.set()
        assert proceed.wait(15)
        return [type("Reservation", (), {"status": "settled"})()]

    monkeypatch.setattr(runtime, "_reservations_for_run", reservations)

    def publish():
        try:
            runtime._finalize_runtime(
                sessions, enterprise_id=enterprise_id, conversation_id=room_id,
                run_public_id=public_id, expected_generation=1,
            )
            return "published"
        except ForbiddenError:
            return "suppressed"

    with ThreadPoolExecutor(max_workers=1) as pool:
        result = pool.submit(publish)
        assert paused.wait(15)
        try:
            with sessions.begin() as db:
                _change(db, kind, enterprise_id, group_id, owner_id, initiator_id)
        finally:
            proceed.set()
        assert result.result(timeout=20) == "suppressed"
    with sessions() as db:
        run = db.query(EnterpriseAssistantRun).filter_by(public_id=public_id).one()
        assert run.status == "suppressed"
        assert run.response_text is None


@pytest.mark.parametrize("kind", ["group", "member", "role", "disabled"])
def test_publication_wins_before_later_authority_change(fresh_chain, monkeypatch, kind):
    from time import monotonic, sleep

    from sqlalchemy import text

    sessions, enterprise_id, group_id, owner_id, _author_id, room_id, public_id = _seed(
        fresh_chain, actor_role="admin", source_authority_rank=3, include_prior_message=False,
    )
    initiator_id = _initiator_user_id(sessions, public_id)
    _install_not_required_model_send_clearance(sessions, public_id)
    monkeypatch.setattr(enterprise_assistant_service, "_require_subscription", lambda *_a, **_k: None)
    monkeypatch.setattr(
        "app.services.billing_checkout_service.enterprise_subscription_status", lambda *_a, **_k: "active"
    )
    monkeypatch.setattr(
        "app.services.billing_checkout_service.enterprise_subscription_refund_pending", lambda *_a, **_k: False
    )
    monkeypatch.setattr(
        runtime, "_reservations_for_run", lambda *_a: [type("Reservation", (), {"status": "settled"})()]
    )
    locked, proceed, mutating = Event(), Event(), Event()
    connection_id = []
    real_ensure_message = runtime._ensure_message

    def hold_publication(*args, **kwargs):
        locked.set()
        assert proceed.wait(15)
        return real_ensure_message(*args, **kwargs)

    monkeypatch.setattr(runtime, "_ensure_message", hold_publication)

    def publish():
        return runtime._finalize_runtime(
            sessions, enterprise_id=enterprise_id, conversation_id=room_id,
                run_public_id=public_id, expected_generation=1,
        )["status"]

    def revoke():
        with sessions.begin() as db:
            connection_id.append(db.execute(text("SELECT CONNECTION_ID()")).scalar_one())
            mutating.set()
            _change(db, kind, enterprise_id, group_id, owner_id, initiator_id)
        return "changed"

    with ThreadPoolExecutor(max_workers=2) as pool:
        published = pool.submit(publish)
        assert locked.wait(15)
        changed = pool.submit(revoke)
        try:
            assert mutating.wait(15)
            deadline = monotonic() + 10
            waiting = False
            while monotonic() < deadline:
                with sessions() as observer:
                    waiting = bool(
                        observer.execute(
                            text(
                                "SELECT COUNT(*) FROM performance_schema.data_lock_waits w "
                                "JOIN performance_schema.threads t ON t.THREAD_ID=w.REQUESTING_THREAD_ID "
                                "WHERE t.PROCESSLIST_ID=:id"
                            ),
                            {"id": connection_id[0]},
                        ).scalar()
                    )
                if waiting:
                    break
                sleep(0.05)
            if changed.done():
                changed.result()
            assert waiting, "未观察到权限变更事务等待发布事务持有的数据库锁"
        finally:
            proceed.set()
        assert published.result(timeout=20) == "completed"
        assert changed.result(timeout=20) == "changed"


@pytest.mark.parametrize("kind", ["group", "member", "role", "disabled"])
def test_revoked_message_author_blocks_stale_tool_executor(fresh_chain, monkeypatch, kind):
    sessions, enterprise_id, group_id, owner_id, author_id, room_id, public_id = _seed(fresh_chain)
    monkeypatch.setattr(
        "app.services.billing_checkout_service.enterprise_subscription_status", lambda *_a, **_k: "active"
    )
    monkeypatch.setattr(
        "app.services.billing_checkout_service.enterprise_subscription_refund_pending", lambda *_a, **_k: False
    )
    with sessions.begin() as db:
        run = db.query(EnterpriseAssistantRun).filter_by(public_id=public_id).one()
        state = db.query(EnterpriseAssistantRuntimeState).filter_by(assistant_run_id=run.id).one()
        state.status = runtime.RUNNING
        initiator_id = int(run.initiator_user_id)
    with sessions() as stale:
        # Existing RR transaction established before the author loses authority.
        stale.query(EnterpriseMember).filter_by(enterprise_id=enterprise_id).count()
        with sessions.begin() as db:
            _change(db, kind, enterprise_id, group_id, owner_id, author_id)
        executor = runtime.EnterpriseAssistantToolExecutor(
            stale,
            enterprise_id=enterprise_id,
            conversation_id=room_id,
            run_public_id=public_id,
            lease_generation=1,
            actor_user_id=initiator_id,
        )
        with pytest.raises(ForbiddenError, match="会话成员角色已变化"):
            executor._current()


def test_reclaimed_retry_cannot_adopt_new_generation_after_claim(fresh_chain, monkeypatch):
    """Pause a real retry between its committed claim and reload, then reclaim it."""
    import asyncio
    from datetime import timedelta
    from threading import get_ident

    from app.core.exceptions import ConflictError
    from app.models.billing_ledger import BillingReservation, BillingWallet

    sessions, enterprise_id, _group, _owner, _author, room_id, public_id = _seed(
        fresh_chain, include_prior_message=False,
    )
    actor = _initiator_user_id(sessions, public_id)
    with sessions.begin() as db:
        run = db.query(EnterpriseAssistantRun).filter_by(public_id=public_id).one()
        state = db.query(EnterpriseAssistantRuntimeState).filter_by(assistant_run_id=run.id).one()
        checkpoint = runtime.RunCheckpoint.from_dict(json.loads(state.checkpoint_json))
        checkpoint.status = "failed"
        state.checkpoint_json = runtime._json(checkpoint.to_dict())
        state.status = "failed"
        state.lease_expires_at = None
        run.status = "retryable"
        db.add(BillingWallet(owner_type="enterprise", owner_id=enterprise_id))

    monkeypatch.setattr(runtime, "_live_role_snapshot", lambda *_a, **_k: {})
    monkeypatch.setattr(runtime.assistant_service, "_require_subscription", lambda *_a, **_k: None)
    monkeypatch.setattr(runtime.assistant_service, "_require_active_limit", lambda *_a, **_k: None)
    model_calls = []
    monkeypatch.setattr(runtime.assistant_service, "_model_config", lambda *_a: model_calls.append(1))
    original = runtime._run_record
    held, release = Event(), Event()
    worker_id = []

    def pause_reload(db, *args, **kwargs):
        if worker_id and get_ident() == worker_id[0] and not kwargs.get("lock") and not held.is_set():
            held.set()
            if not release.wait(10):
                raise TimeoutError("reload barrier timed out")
        return original(db, *args, **kwargs)

    monkeypatch.setattr(runtime, "_run_record", pause_reload)

    def retry():
        worker_id.append(get_ident())
        with sessions() as db:
            try:
                asyncio.run(runtime.retry_run(
                    db, enterprise_id=enterprise_id, user_id=actor,
                    conversation_id=room_id, run_public_id=public_id,
                ))
            except ConflictError:
                return "fenced"
            return "unexpected success"

    try:
        with ThreadPoolExecutor(max_workers=1) as pool:
            future = pool.submit(retry)
            assert held.wait(10)
            with sessions.begin() as db:
                state = db.query(EnterpriseAssistantRuntimeState).filter_by(
                    enterprise_id=enterprise_id, conversation_id=room_id,
                ).with_for_update().one()
                assert state.lease_generation == 2
                state.lease_expires_at = runtime._now() - timedelta(seconds=1)
            with sessions.begin() as db:
                _run, state = runtime._claim_new_invocation(
                    db, enterprise_id=enterprise_id, conversation_id=room_id,
                    run_public_id=public_id, allow_statuses=runtime._RETRYABLE,
                    actor_user_id=actor,
                )
                assert state.lease_generation == 3
            release.set()
            assert future.result(timeout=10) == "fenced"
        assert model_calls == []
        with sessions() as db:
            run = db.query(EnterpriseAssistantRun).filter_by(public_id=public_id).one()
            state = db.query(EnterpriseAssistantRuntimeState).filter_by(assistant_run_id=run.id).one()
            assert state.lease_generation == 3
            assert run.status == "running"
            assert db.query(BillingReservation).filter_by(enterprise_id=enterprise_id).count() == 0
    finally:
        release.set()


@pytest.mark.parametrize("late_status", ["failed", "completed"])
def test_cancelled_run_rejects_late_result_and_preserves_unknown_charge(fresh_chain, late_status):
    """Real cancellation wins against an old in-flight worker without touching its charge."""
    from app.core.exceptions import ConflictError
    from app.models.billing_ledger import BillingReservation
    from app.services.deepseek_responses_runtime import RuntimeResult

    sessions, enterprise_id, group_id, _owner, _author, room_id, public_id = _seed(
        fresh_chain, include_prior_message=False,
    )
    actor = _initiator_user_id(sessions, public_id)
    with sessions.begin() as db:
        run = db.query(EnterpriseAssistantRun).filter_by(public_id=public_id).one()
        state = db.query(EnterpriseAssistantRuntimeState).filter_by(assistant_run_id=run.id).one()
        checkpoint = runtime.RunCheckpoint.from_dict(json.loads(state.checkpoint_json))
        checkpoint.status = "running"
        checkpoint.output_text = ""
        state.status = "running"
        state.checkpoint_json = runtime._json(checkpoint.to_dict())
        db.add(BillingReservation(
            request_key=f"enterprise-assistant:{public_id}:1:1", model_name="test",
            enterprise_id=enterprise_id, group_id=group_id, user_id=actor,
            requested_milli=1000, status="unknown", usage_state="pending",
        ))
    with sessions() as db:
        result = runtime.cancel_run(
            db, enterprise_id=enterprise_id, user_id=actor,
            conversation_id=room_id, run_public_id=public_id, reason="用户停止",
        )
        assert result["status"] == "cancelled"
    with pytest.raises(ConflictError):
        runtime._result_for_runtime(
            sessions, enterprise_id=enterprise_id, conversation_id=room_id, run_public_id=public_id,
            expected_generation=1, result=RuntimeResult(run_id=public_id, status=late_status),
        )
    with sessions() as db:
        run = db.query(EnterpriseAssistantRun).filter_by(public_id=public_id).one()
        state = db.query(EnterpriseAssistantRuntimeState).filter_by(assistant_run_id=run.id).one()
        messages = db.query(EnterpriseChatMessage).filter_by(assistant_run_id=run.id).all()
        reservation = db.query(BillingReservation).filter_by(enterprise_id=enterprise_id).one()
        assert (run.status, state.status, state.lease_generation) == ("cancelled", "cancelled", 2)
        assert len(messages) == 1 and "用户停止" in messages[0].content
        assert reservation.status == "unknown" and reservation.actual_milli is None


@pytest.mark.parametrize("late_status", ["failed", "completed"])
def test_retry_late_result_cannot_overwrite_reclaimed_generation(fresh_chain, monkeypatch, late_status):
    """Real retry resumes after another transaction reclaims its lease; publication stays fenced."""
    import asyncio
    from contextlib import nullcontext
    from datetime import timedelta

    from app.core.exceptions import ConflictError
    from app.models.billing_ledger import BillingReservation, BillingWallet
    from app.services.deepseek_responses_runtime import RuntimeResult

    sessions, enterprise_id, _group, _owner, _author, room_id, public_id = _seed(
        fresh_chain, include_prior_message=False,
    )
    actor = _initiator_user_id(sessions, public_id)
    with sessions.begin() as db:
        run = db.query(EnterpriseAssistantRun).filter_by(public_id=public_id).one()
        state = db.query(EnterpriseAssistantRuntimeState).filter_by(assistant_run_id=run.id).one()
        checkpoint = runtime.RunCheckpoint.from_dict(json.loads(state.checkpoint_json))
        checkpoint.status = "failed"
        state.checkpoint_json = runtime._json(checkpoint.to_dict())
        state.status, state.lease_expires_at, run.status = "failed", None, "retryable"
        db.add(BillingWallet(owner_type="enterprise", owner_id=enterprise_id))
    monkeypatch.setattr(runtime, "_live_role_snapshot", lambda *_a, **_k: {})
    monkeypatch.setattr(runtime.assistant_service, "_require_subscription", lambda *_a, **_k: None)
    monkeypatch.setattr(runtime.assistant_service, "_require_active_limit", lambda *_a, **_k: None)
    monkeypatch.setattr(runtime, "_billing_scope", lambda *_a, **_k: nullcontext())
    held, release = Event(), Event()

    class DelayedRuntime:
        async def retry(self, run_id):
            held.set()
            if not release.wait(10):
                raise TimeoutError("result barrier timed out")
            return RuntimeResult(run_id=run_id, status=late_status)

    def build(_db, **kwargs):
        assert kwargs["expected_generation"] == 2
        return DelayedRuntime(), None, None, None

    monkeypatch.setattr(runtime, "_build_runtime", build)

    def retry():
        with sessions() as db:
            try:
                asyncio.run(runtime.retry_run(
                    db, enterprise_id=enterprise_id, user_id=actor,
                    conversation_id=room_id, run_public_id=public_id,
                ))
            except ConflictError:
                return "fenced"
            return "unexpected success"

    try:
        with ThreadPoolExecutor(max_workers=1) as pool:
            future = pool.submit(retry)
            assert held.wait(10)
            with sessions.begin() as db:
                state = db.query(EnterpriseAssistantRuntimeState).filter_by(
                    enterprise_id=enterprise_id, conversation_id=room_id,
                ).with_for_update().one()
                state.lease_expires_at = runtime._now() - timedelta(seconds=1)
            with sessions.begin() as db:
                _run, state = runtime._claim_new_invocation(
                    db, enterprise_id=enterprise_id, conversation_id=room_id,
                    run_public_id=public_id, allow_statuses=runtime._RETRYABLE, actor_user_id=actor,
                )
                assert state.lease_generation == 3
            release.set()
            assert future.result(timeout=10) == "fenced"
        with sessions() as db:
            run = db.query(EnterpriseAssistantRun).filter_by(public_id=public_id).one()
            state = db.query(EnterpriseAssistantRuntimeState).filter_by(assistant_run_id=run.id).one()
            assert state.lease_generation == 3 and run.status == "running"
            assert db.query(EnterpriseChatMessage).filter_by(assistant_run_id=run.id).count() == 0
            assert db.query(BillingReservation).filter_by(enterprise_id=enterprise_id).count() == 0
    finally:
        release.set()


def test_recovery_mysql_token_rotation_after_request_snapshot_is_denied(fresh_chain):
    from fastapi import Depends, FastAPI
    from fastapi.responses import JSONResponse
    from fastapi.testclient import TestClient
    from app.api.v1.enterprise_chat import router
    from app.core.database import get_db
    from app.core.dependencies import get_current_user
    from app.core.exceptions import AppError

    sessions, enterprise_id, _group_id, _owner, _author, room_id, public_id = _seed(fresh_chain)
    actor_id = _initiator_user_id(sessions, public_id)
    app = FastAPI(); app.include_router(router)
    @app.exception_handler(AppError)
    async def handle_error(_request, exc):
        return JSONResponse(status_code=exc.http_status, content={"message": exc.message})
    def get_session():
        with sessions() as db:
            yield db
    def authenticated_before_rotation(db=Depends(get_db)):
        actor = db.get(User, actor_id)
        actor._authenticated_token_version = int(actor.token_version or 0)
        # Commit a concurrent credential change after the request's old RR snapshot.
        with sessions.begin() as writer:
            writer.get(User, actor_id).token_version += 1
        return actor
    app.dependency_overrides[get_db] = get_session
    app.dependency_overrides[get_current_user] = authenticated_before_rotation
    with TestClient(app) as client:
        response = client.get(f"/enterprises/{enterprise_id}/conversations/{room_id}/assistant-runs",
                              params={"source_client_message_id": "source"})
        assert response.status_code == 403
        assert "登录状态" in response.json()["message"]


def test_recovery_mysql_shared_user_lock_serializes_token_rotation(fresh_chain):
    from fastapi import Depends, FastAPI
    from fastapi.responses import JSONResponse
    from fastapi.testclient import TestClient
    from sqlalchemy import event
    from app.api.v1.enterprise_chat import router
    from app.core.database import get_db
    from app.core.dependencies import get_current_user
    from app.core.exceptions import AppError

    sessions, enterprise_id, _group_id, _owner, _author, room_id, public_id = _seed(fresh_chain)
    actor_id = _initiator_user_id(sessions, public_id)
    app = FastAPI(); app.include_router(router)
    @app.exception_handler(AppError)
    async def handle_error(_request, exc):
        return JSONResponse(status_code=exc.http_status, content={"message": exc.message})
    def get_session():
        with sessions() as db:
            yield db
    def current_user(db=Depends(get_db)):
        actor = db.get(User, actor_id)
        actor._authenticated_token_version = 0
        return actor
    app.dependency_overrides[get_db] = get_session
    app.dependency_overrides[get_current_user] = current_user
    writer_started, writer_done = Event(), Event()
    executor = ThreadPoolExecutor(max_workers=1)
    futures = []
    def rotate():
        with sessions.begin() as writer:
            writer_started.set()
            writer.get(User, actor_id).token_version = 1
        writer_done.set()
    def before_query(conn, cursor, statement, parameters, context, executemany):
        sql = statement.lower()
        if "from enterprise_chat_message" in sql and "client_message_id" in sql and not futures:
            futures.append(executor.submit(rotate))
            assert writer_started.wait(2)
            assert not writer_done.wait(0.25), "token 修改不应越过持有的共享锁"
    event.listen(fresh_chain, "before_cursor_execute", before_query)
    try:
        with TestClient(app) as client:
            url = f"/enterprises/{enterprise_id}/conversations/{room_id}/assistant-runs"
            response = client.get(url, params={"source_client_message_id": "source"})
            assert response.status_code == 200
            assert response.json()["data"]["items"][0]["run_id"] == public_id
            assert futures and writer_done.wait(5)
            assert client.get(url, params={"source_client_message_id": "source"}).status_code == 403
        futures[0].result(timeout=5)
    finally:
        event.remove(fresh_chain, "before_cursor_execute", before_query)
        executor.shutdown(wait=True)
