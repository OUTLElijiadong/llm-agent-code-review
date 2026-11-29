"""小菱 Agent Mesh 的发现、寻址、投递、回执与追踪。"""

from __future__ import annotations

import hashlib
import hmac
import json
import re
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Mapping, Optional

from loguru import logger
from sqlalchemy import func, inspect, or_, tuple_, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.agents.contracts import CONTRACTS, collaboration_allowed
from app.agents.registry import AgentRegistry
from app.core.config import settings
from app.models.agent_mesh import AgentMeshConversation, AgentMeshMessage, AgentMeshMessageEvent
from app.models.agent_response_run import AgentResponseRun, response_run_stop_requested
from app.models.agent_team import AgentTeam, AgentTeamEvent, AgentTeamMember, AgentTeamTask
from app.models.custom_agent import CustomAgent
from app.models.user import User
from app.schemas.agent_mesh import AgentMeshAckIn, AgentMeshMessageIn
from app.services.ai_usage_context import current_attribution, model_attribution, usage_context
from app.services.deepseek_responses_runtime import ResponseSessionBusyError

ONLINE_WINDOW = timedelta(seconds=90)
_SESSION_TERMINAL = {"completed", "failed", "cancelled", "expired", "dead_letter"}
_NON_RETRYABLE_DISPATCH_FAILURE_KINDS = frozenset({"billing_error", "usage_accounting_error"})
_BLOCKED_JARVIS_MESSAGE_STATUSES = ("queued", "delivered", "acknowledged", "processing")
_ACTIVE_RESPONSE_RUN_STATUSES = (
    "running",
    "approving",
    "rejecting",
    "answering",
    "waiting_approval",
    "waiting_input",
)
_JARVIS_COST_GUARD_SUMMARY = "后台成本保护已关闭 JARVIS 自动模型派发;历史消息已收敛,未执行模型调用。"
# 每个账号在用户端和管理端合计最多保留 10 条活动会话。
# 超出部分只归档会话索引，不删除 Responses/消息账本，便于审计和恢复。
CONVERSATION_RETENTION_LIMIT = 10
_PLACEHOLDER_CONVERSATION_TITLES = frozenset({"新对话", "默认对话", "用户端小菱对话", "贾维斯运维对话"})
_TEMP_AGENT_REUSE_MIN_TEAMS = 3
_TEMP_AGENT_REUSE_MIN_SUCCESS_RATE = 0.8
_TEMP_AGENT_REUSE_HISTORY_LIMIT = 500
_TEMP_AGENT_REUSE_CANDIDATE_LIMIT = 10


class AgentMeshError(ValueError):
    """Agent Mesh 领域错误。"""


class AgentMeshAccessError(AgentMeshError):
    """消息所有权或协作边界错误。"""


class AgentMeshTargetError(AgentMeshError):
    """目标地址不存在或不可见。"""


class AgentMeshStateError(AgentMeshError):
    """消息状态流转不合法。"""


class AgentMeshSupervisionError(AgentMeshError):
    """监督式调度信封校验不合法。"""


def is_jarvis_auto_dispatch_blocked(row: AgentMeshMessage) -> bool:
    """判断一条 JARVIS 简报是否被后台成本保护拦截。"""
    if settings.agent_jarvis_auto_dispatch_enabled:
        return False
    payload = _load(row.payload_json, {})
    return isinstance(payload, dict) and payload.get("patrol_kind") == "jarvis"


def sweep_blocked_jarvis_messages(db: Session, *, limit: int = 500) -> dict[str, int]:
    """收敛成本保护开启时遗留的 JARVIS 消息和关联运行。

    旧版本可能已经把简报写成 queued/processing,但新版本不应让这些记录
    长期伪装成活动任务,也不能被恢复器重新送入模型。这里只推进账本状态
    和检查点,不删除消息、不触碰普通协作消息。
    """
    if settings.agent_jarvis_auto_dispatch_enabled:
        return {"messages": 0, "runs": 0}

    rows = (
        db.query(AgentMeshMessage)
        .filter(AgentMeshMessage.status.in_(_BLOCKED_JARVIS_MESSAGE_STATUSES))
        .order_by(AgentMeshMessage.id.asc())
        .limit(max(1, min(int(limit), 1000)))
        .all()
    )
    jarvis_rows: list[AgentMeshMessage] = []
    for row in rows:
        if is_jarvis_auto_dispatch_blocked(row):
            jarvis_rows.append(row)
    if not jarvis_rows:
        return {"messages": 0, "runs": 0}

    now = _now()
    message_ids = [row.message_id for row in jarvis_rows]
    for row in jarvis_rows:
        row.status = "completed"
        row.completed_at = now
        row.lease_token = None
        row.lease_expires_at = None
        row.next_attempt_at = None
        _event(
            db,
            row,
            "completed",
            "system:jarvis-cost-guard",
            {"summary": _JARVIS_COST_GUARD_SUMMARY},
        )

    runs = (
        db.query(AgentResponseRun)
        .filter(
            AgentResponseRun.mesh_message_id.in_(message_ids),
            AgentResponseRun.status.in_(_ACTIVE_RESPONSE_RUN_STATUSES),
        )
        .all()
    )
    for run in runs:
        try:
            checkpoint = json.loads(run.checkpoint_json or "{}")
        except (TypeError, json.JSONDecodeError):
            checkpoint = {}
        if not isinstance(checkpoint, dict):
            checkpoint = {}
        checkpoint["status"] = "failed"
        checkpoint["pending"] = None
        checkpoint["recovery_requested"] = False
        checkpoint["error"] = "后台成本保护已阻止 JARVIS 自动运行;请管理员明确发起核验"
        run.status = "failed"
        run.checkpoint_json = json.dumps(checkpoint, ensure_ascii=False, default=str)
        run.version = int(run.version or 0) + 1

    db.commit()
    return {"messages": len(jarvis_rows), "runs": len(runs)}


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _aware(value: Optional[datetime]) -> Optional[datetime]:
    if value is None:
        return None
    return value if value.tzinfo is not None else value.replace(tzinfo=timezone.utc)


def _iso(value: Optional[datetime]) -> str:
    aware = _aware(value)
    return aware.isoformat() if aware is not None else ""


def _json(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, default=str, separators=(",", ":"))


def _load(value: Optional[str], fallback: Any) -> Any:
    try:
        parsed = json.loads(value or "")
    except (TypeError, json.JSONDecodeError):
        return fallback
    return parsed


def _session_address(surface: str, session_key: str) -> str:
    return f"session:{surface}:{session_key}"


def _assert_surface(db: Session, user: User, surface: str) -> None:
    if surface not in {"user", "admin"}:
        raise AgentMeshAccessError("surface 必须是 user 或 admin")
    if surface == "admin" and not _is_admin_surface(db, user):
        raise AgentMeshAccessError("仅管理员账户可注册或访问 admin 会话")


def _is_admin_surface(db: Session, user: User) -> bool:
    """admin 会话准入复用集中 RBAC 判定，查询错误直接拒绝。"""
    if not isinstance(user, User):  # 轻量协议测试替身；生产请求始终是 ORM User。
        return str(getattr(user, "role", "")) in {"admin", "super_admin"}
    from app.services import rbac_service

    return rbac_service.is_admin_user(db, int(user.id))


def _conversation(db: Session, user_id: int, surface: str, session_key: str) -> Optional[AgentMeshConversation]:
    return (
        db.query(AgentMeshConversation)
        .filter(
            AgentMeshConversation.user_id == user_id,
            AgentMeshConversation.surface == surface,
            AgentMeshConversation.session_key == session_key,
            AgentMeshConversation.status == "active",
        )
        .first()
    )


def _lock_conversation_owner(db: Session, user_id: int) -> None:
    """用用户行串行化同一账号的会话容量变更。

    MySQL 生产库会获取 ``FOR UPDATE`` 行锁；独立 SQLite 单测可能没有
    user 表，此时跳过锁但仍保留同一事务内的容量检查。
    """
    bind = db.get_bind()
    if bind is None or not inspect(bind).has_table(User.__tablename__):
        return
    db.query(User.id).filter(User.id == int(user_id)).with_for_update().first()


def _conversation_keys_with_activity(
    db: Session,
    *,
    user_id: int,
    rows: list[AgentMeshConversation],
) -> set[tuple[str, str]]:
    """批量识别真正有消息或 Responses 账本的会话。

    不以 heartbeat 或占位标题冒充聊天内容，也避免为每个会话分别
    查询导致 N+1。
    """
    refs = {(str(row.surface), str(row.session_key)) for row in rows}
    if not refs:
        return set()
    active = {
        (str(surface), str(session_key))
        for surface, session_key in db.query(
            AgentResponseRun.surface,
            AgentResponseRun.session_key,
        )
        .filter(
            AgentResponseRun.user_id == int(user_id),
            tuple_(AgentResponseRun.surface, AgentResponseRun.session_key).in_(sorted(refs)),
        )
        .all()
    }
    address_to_key = {
        _session_address(surface, session_key): (surface, session_key)
        for surface, session_key in refs
    }
    addresses = sorted(address_to_key)
    message_rows = (
        db.query(AgentMeshMessage.sent_from, AgentMeshMessage.send_to)
        .filter(
            AgentMeshMessage.user_id == int(user_id),
            or_(
                AgentMeshMessage.sent_from.in_(addresses),
                AgentMeshMessage.send_to.in_(addresses),
            ),
        )
        .all()
    )
    for sent_from, send_to in message_rows:
        for address in (str(sent_from or ""), str(send_to or "")):
            key = address_to_key.get(address)
            if key is not None:
                active.add(key)
    return active


def _archive_duplicate_empty_conversations(
    db: Session,
    *,
    user_id: int,
    surface: str,
    keep_session_key: str,
) -> int:
    """同一账号、同一入口只保留一条真空白活动会话。

    新标签或重复点击「+」不应把历史列表堆成多个「新对话」。
    已有 Responses 运行、Mesh 消息或非占位标题的会话都不属于空白会话。
    """
    rows = (
        db.query(AgentMeshConversation)
        .filter(
            AgentMeshConversation.user_id == int(user_id),
            AgentMeshConversation.surface == surface,
            AgentMeshConversation.status == "active",
            AgentMeshConversation.title.in_(sorted(_PLACEHOLDER_CONVERSATION_TITLES)),
        )
        .with_for_update()
        .all()
    )
    if len(rows) <= 1:
        return 0
    activity_keys = _conversation_keys_with_activity(db, user_id=int(user_id), rows=rows)
    empty_rows = [
        row for row in rows
        if (str(row.surface), str(row.session_key)) not in activity_keys
    ]
    if len(empty_rows) <= 1:
        return 0
    keep_row = next(
        (row for row in empty_rows if str(row.session_key) == keep_session_key),
        None,
    )
    if keep_row is None:
        keep_row = max(
            empty_rows,
            key=lambda row: (
                _aware(row.last_message_at or row.last_seen_at)
                or datetime.min.replace(tzinfo=timezone.utc),
                int(row.id or 0),
            ),
        )
    archived = 0
    for row in empty_rows:
        if row is keep_row:
            continue
        row.status = "archived"
        row.active_run_id = None
        row.active_run_status = None
        archived += 1
    return archived


def _enforce_conversation_retention(
    db: Session,
    *,
    user_id: int,
    limit: int | None = None,
    keep_surface: str = "",
    keep_session_key: str = "",
) -> int:
    """按账号归档超出上限的最旧会话。

    归档而非物理删除，保证聊天/Responses 审计账本仍完整；归档会话不再进入
    发现列表，也不能被心跳复活。运行中/等待操作的会话不得归档；
    如果 10 条都被占用，新建或恢复会话必须失败，不能突破硬上限。
    """
    configured_limit = int(limit if limit is not None else settings.agent_mesh_max_active_conversations)
    retention_limit = max(1, min(CONVERSATION_RETENTION_LIMIT, configured_limit))
    rows = (
        db.query(AgentMeshConversation)
        .filter(
            AgentMeshConversation.user_id == int(user_id),
            AgentMeshConversation.status == "active",
        )
        .with_for_update()
        .all()
    )
    if len(rows) <= retention_limit:
        return 0
    rows.sort(
        key=lambda row: (
            _aware(row.last_message_at or row.last_seen_at) or datetime.min.replace(tzinfo=timezone.utc),
            int(row.id or 0),
        ),
        reverse=True,
    )
    occupied_keys = {
        (str(item.surface), str(item.session_key))
        for item in db.query(AgentResponseRun.surface, AgentResponseRun.session_key)
        .filter(
            AgentResponseRun.user_id == int(user_id),
            AgentResponseRun.status.in_(_OCCUPIED_RUN_STATUSES),
        )
        .all()
    }
    keep_key = (keep_surface, keep_session_key)
    protected_keys = {
        (str(row.surface), str(row.session_key))
        for row in rows
        if (str(row.surface), str(row.session_key)) == keep_key
        or (str(row.surface), str(row.session_key)) in occupied_keys
    }
    if len(protected_keys) > retention_limit:
        raise AgentMeshStateError(
            f"当前账号已有 {retention_limit} 条运行中或等待操作的会话，暂时无法创建或恢复新会话"
        )
    retained_keys = set(protected_keys)
    for row in rows:
        key = (str(row.surface), str(row.session_key))
        if len(retained_keys) >= retention_limit:
            break
        retained_keys.add(key)

    archived = 0
    for row in rows:
        key = (str(row.surface), str(row.session_key))
        if key in retained_keys:
            continue
        row.status = "archived"
        row.active_run_id = None
        row.active_run_status = None
        archived += 1
    return archived


def update_title_from_user_message(
    db: Session,
    user: User,
    *,
    surface: str,
    session_key: str,
    message: str,
) -> bool:
    """把首条用户消息摘要写入服务端会话，避免历史列表全部显示“新对话”。"""
    _assert_surface(db, user, surface)
    row = _conversation(db, int(user.id), surface, session_key)
    if row is None or str(row.title or "").strip() not in _PLACEHOLDER_CONVERSATION_TITLES:
        return False
    normalized = re.sub(r"\s+", " ", str(message or "")).strip()
    if not normalized:
        return False
    # 与前端切换器保持一致：中文/英文都控制在可扫描的短标题内。
    row.title = normalized[:32] + ("…" if len(normalized) > 32 else "")
    row.last_message_at = _now()
    return True


def heartbeat(
    db: Session,
    user: User,
    *,
    surface: str,
    session_key: str,
    title: str,
    active_run_id: str = "",
    active_run_status: str = "",
) -> dict[str, Any]:
    """注册或刷新当前账户的小菱会话。"""
    _assert_surface(db, user, surface)
    _lock_conversation_owner(db, int(user.id))
    row = _conversation(db, int(user.id), surface, session_key)
    now = _now()
    if row is None:
        # 已归档会话不因旧标签页 heartbeat 复活，也不允许继续隐藏运行。
        # 用户必须先走显式 restore，由恢复流程重新校验账号级 10 条上限。
        archived = (
            db.query(AgentMeshConversation)
            .filter(
                AgentMeshConversation.user_id == int(user.id),
                AgentMeshConversation.surface == surface,
                AgentMeshConversation.session_key == session_key,
            )
            .first()
        )
        if archived is not None:
            raise AgentMeshStateError("会话已归档，请先恢复后再继续")
        row = AgentMeshConversation(
            user_id=int(user.id),
            surface=surface,
            session_key=session_key,
            title=title.strip() or "新对话",
            status="active",
            last_seen_at=now,
        )
        db.add(row)
    requested_title = title.strip()
    if requested_title and requested_title not in _PLACEHOLDER_CONVERSATION_TITLES:
        row.title = requested_title
    elif not str(row.title or "").strip():
        row.title = "新对话"
    row.active_run_id = active_run_id or None
    row.active_run_status = active_run_status or None
    row.last_seen_at = now
    try:
        # 让并发首心跳下的新行进入 retention 查询，最旧会话会被归档而非删除。
        db.flush()
        _archive_duplicate_empty_conversations(
            db,
            user_id=int(user.id),
            surface=surface,
            keep_session_key=session_key,
        )
        _enforce_conversation_retention(
            db,
            user_id=int(user.id),
            keep_surface=surface,
            keep_session_key=session_key,
        )
        db.commit()
    except AgentMeshStateError:
        db.rollback()
        raise
    except IntegrityError:
        # 同一账户并发首心跳可能同时新建同一会话;让已提交的一方获胜并返回其状态。
        db.rollback()
        existing = (
            db.query(AgentMeshConversation)
            .filter(
                AgentMeshConversation.user_id == int(user.id),
                AgentMeshConversation.surface == surface,
                AgentMeshConversation.session_key == session_key,
            )
            .first()
        )
        if existing is None:
            raise
        row = existing
    db.refresh(row)
    return _conversation_out(row, now=now)


def _authoritative_run_state(
    db: Session,
    *,
    user_id: int,
    surface: str,
    session_key: str,
) -> tuple[str, str]:
    """以 agent_response_run 数据库账本为会话忙碌状态的唯一事实源。

    心跳字段只反映该会话最后一次在前台时的状态,后台完成后可能长期陈旧;
    这里读取最新运行记录,避免陈旧快照把已完成会话误判为运行中/等待输入。
    """
    row = (
        db.query(AgentResponseRun.run_id, AgentResponseRun.status)
        .filter(
            AgentResponseRun.user_id == int(user_id),
            AgentResponseRun.surface == surface,
            AgentResponseRun.session_key == session_key,
        )
        .order_by(AgentResponseRun.id.desc())
        .first()
    )
    if row is None:
        return "", ""
    return str(row.run_id or ""), str(row.status or "")


def _latest_run_states(
    db: Session,
    *,
    user_id: int,
    conversation_refs: list[tuple[str, str]],
) -> dict[tuple[str, str], tuple[str, str]]:
    """只读同账号每个会话最新运行的状态列，避免列表 N+1 与历史检查点物化。"""
    refs = {(str(surface), str(session_key)) for surface, session_key in conversation_refs}
    if not refs:
        return {}
    latest_ids = (
        db.query(func.max(AgentResponseRun.id).label("latest_id"))
        .filter(
            AgentResponseRun.user_id == int(user_id),
            tuple_(AgentResponseRun.surface, AgentResponseRun.session_key).in_(sorted(refs)),
        )
        .group_by(AgentResponseRun.surface, AgentResponseRun.session_key)
        .subquery()
    )
    rows = (
        db.query(
            AgentResponseRun.surface, AgentResponseRun.session_key,
            AgentResponseRun.run_id, AgentResponseRun.status,
        )
        .join(latest_ids, AgentResponseRun.id == latest_ids.c.latest_id)
        .filter(AgentResponseRun.user_id == int(user_id))
        .order_by(AgentResponseRun.id.desc())
        .all()
    )
    states: dict[tuple[str, str], tuple[str, str]] = {}
    for row in rows:
        key = (str(row.surface), str(row.session_key))
        states.setdefault(key, (str(row.run_id or ""), str(row.status or "")))
    return states


_OCCUPIED_RUN_STATUSES = {
    "running", "approving", "rejecting", "answering", "waiting_approval", "waiting_input",
}


def archive_conversation(
    db: Session,
    user: User,
    *,
    surface: str,
    session_key: str,
) -> dict[str, Any]:
    """把当前账户的一个会话归档,并从发现目录隐藏。

    幂等:会话不存在或已归档时返回归档结果;运行中/等待审批/等待输入的会话
    拒绝归档,避免用户在另一设备上误删正在执行的任务。
    """
    _assert_surface(db, user, surface)
    row = (
        db.query(AgentMeshConversation)
        .filter(
            AgentMeshConversation.user_id == int(user.id),
            AgentMeshConversation.surface == surface,
            AgentMeshConversation.session_key == session_key,
        )
        .with_for_update()
        .one_or_none()
    )
    if row is None or row.status == "archived":
        return {"session_id": session_key, "status": "archived"}
    _, run_status = _authoritative_run_state(
        db,
        user_id=int(user.id),
        surface=surface,
        session_key=session_key,
    )
    if run_status in _OCCUPIED_RUN_STATUSES:
        db.rollback()
        raise AgentMeshStateError("会话正在运行或等待操作,暂不能归档")
    row.status = "archived"
    row.active_run_id = None
    row.active_run_status = None
    db.commit()
    return {"session_id": session_key, "status": "archived"}


def restore_conversation(
    db: Session,
    user: User,
    *,
    surface: str,
    session_key: str,
) -> dict[str, Any]:
    """恢复当前账号的归档会话，且继续遵守账号级 10 条活动上限。"""
    _assert_surface(db, user, surface)
    _lock_conversation_owner(db, int(user.id))
    row = (
        db.query(AgentMeshConversation)
        .filter(
            AgentMeshConversation.user_id == int(user.id),
            AgentMeshConversation.surface == surface,
            AgentMeshConversation.session_key == session_key,
        )
        .with_for_update()
        .first()
    )
    if row is None:
        raise AgentMeshTargetError("会话不存在或不属于当前账号")
    if row.status == "active":
        return _conversation_out(row)
    row.status = "active"
    row.last_seen_at = _now()
    try:
        db.flush()
        _enforce_conversation_retention(
            db,
            user_id=int(user.id),
            keep_surface=surface,
            keep_session_key=session_key,
        )
        db.commit()
    except AgentMeshStateError:
        db.rollback()
        raise
    db.refresh(row)
    return _conversation_out(row)


def list_conversations(
    db: Session,
    user: User,
    *,
    surface: str = "",
    status: str = "active",
    query: str = "",
    limit: int = 50,
    offset: int = 0,
) -> dict[str, Any]:
    """纯读列出当前账号的会话目录，支持活动/归档检索。"""
    if surface:
        _assert_surface(db, user, surface)
    if status not in {"active", "archived"}:
        raise AgentMeshStateError("status 必须是 active 或 archived")
    bounded_limit = max(1, min(int(limit), 100))
    bounded_offset = max(0, int(offset))
    rows_query = db.query(AgentMeshConversation).filter(
        AgentMeshConversation.user_id == int(user.id),
        AgentMeshConversation.status == status,
    )
    if surface:
        rows_query = rows_query.filter(AgentMeshConversation.surface == surface)
    elif not _is_admin_surface(db, user):
        # 账号降权后，省略 surface 也不能列出曾经的管理员私有会话。
        rows_query = rows_query.filter(AgentMeshConversation.surface == "user")
    normalized_query = str(query or "").strip()
    if normalized_query:
        pattern = f"%{normalized_query}%"
        rows_query = rows_query.filter(
            or_(
                AgentMeshConversation.title.ilike(pattern),
                AgentMeshConversation.session_key.ilike(pattern),
            )
        )
    total = rows_query.count()
    rows = (
        rows_query
        .order_by(
            AgentMeshConversation.last_message_at.desc(),
            AgentMeshConversation.last_seen_at.desc(),
            AgentMeshConversation.id.desc(),
        )
        .offset(bounded_offset)
        .limit(bounded_limit)
        .all()
    )
    latest_states = _latest_run_states(
        db,
        user_id=int(user.id),
        conversation_refs=[(row.surface, row.session_key) for row in rows],
    )
    now = _now()
    items: list[dict[str, Any]] = []
    for row in rows:
        item = _conversation_out(row, now=now)
        run_id, run_status = latest_states.get((row.surface, row.session_key), ("", ""))
        item["presence_status"] = item["status"]
        item["status"] = row.status
        item["title"] = row.title
        item["active_run_id"] = run_id
        item["active_run_status"] = run_status
        items.append(item)
    return {
        "items": items,
        "total": total,
        "limit": bounded_limit,
        "offset": bounded_offset,
    }


def archive_empty_conversations(db: Session) -> dict[str, Any]:
    """把长期无任何消息、无 Responses 运行的活跃空会话归档。"""
    hours = int(settings.agent_mesh_empty_session_archive_hours)
    cutoff = _now() - timedelta(hours=hours)
    archived = 0
    conversations = (
        db.query(AgentMeshConversation)
        .filter(AgentMeshConversation.status == "active")
        .all()
    )
    for row in conversations:
        last_seen = _aware(row.last_seen_at)
        if last_seen is None or last_seen >= cutoff:
            continue
        address = _session_address(row.surface, row.session_key)
        has_message = (
            db.query(AgentMeshMessage.id)
            .filter(
                or_(
                    AgentMeshMessage.send_to == address,
                    AgentMeshMessage.sent_from == address,
                )
            )
            .first()
        )
        if has_message is not None:
            continue
        has_run = (
            db.query(AgentResponseRun.id)
            .filter(
                AgentResponseRun.user_id == int(row.user_id),
                AgentResponseRun.surface == row.surface,
                AgentResponseRun.session_key == row.session_key,
            )
            .first()
        )
        if has_run is not None:
            continue
        row.status = "archived"
        archived += 1
    if archived:
        db.commit()
    return {"archived": archived}


def _conversation_out(row: AgentMeshConversation, *, now: Optional[datetime] = None) -> dict[str, Any]:
    current = now or _now()
    last_seen = _aware(row.last_seen_at)
    online = bool(last_seen and current - last_seen <= ONLINE_WINDOW)
    return {
        "address": _session_address(row.surface, row.session_key),
        "name": row.title,
        "kind": "session",
        "status": "online" if online else "offline",
        "lifecycle_status": row.status,
        "capabilities": ["receive_message", "resume_context", "acknowledge"],
        "session_id": row.session_key,
        "surface": row.surface,
        "active_run_id": row.active_run_id or "",
        "active_run_status": row.active_run_status or "",
        "last_seen_at": _iso(row.last_seen_at),
    }


def _runtime_codes() -> set[str]:
    return {str(item.get("code") or "") for item in AgentRegistry.instance().list_runtime()}


def _custom_agents(db: Session, user: User) -> list[dict[str, Any]]:
    from app.services.agent_mesh_dispatcher import dispatch_state
    from app.services.agent_team_service import MAX_CUSTOM_TEAM_CODE_CHARS

    bind = db.get_bind()
    if bind is None or not inspect(bind).has_table(CustomAgent.__tablename__):
        return []
    from app.core.permission_codes import PermissionCode
    from app.services import rbac_service

    if not rbac_service.check_permission(db, int(user.id), PermissionCode.CUSTOM_AGENT_INVOKE):
        return []
    rows = (
        db.query(CustomAgent)
        .filter(CustomAgent.is_enabled == 1, CustomAgent.status == "published")
        .order_by(CustomAgent.code.asc())
        .all()
    )
    return [
        {
            "address": f"custom:{row.code}",
            "name": row.name,
            "kind": "custom",
            "status": "available",
            "capabilities": ["invoke_published_agent"],
            "session_id": "",
            "surface": "",
            "last_seen_at": "",
            "description": row.description or "",
            "dispatch_state": dispatch_state(f"custom:{row.code}"),
            "team_input_contract": {
                "required_one_of": ["code", "project_id + file_id"],
                "file_id": "当前账号可见项目中的单个可审查文本文件，执行时重新读取源码和权限",
                "max_code_chars": MAX_CUSTOM_TEAM_CODE_CHARS,
            },
        }
        for row in rows
    ]


def _temporary_agent_retention_candidates(
    db: Session,
    *,
    user_id: int,
    surface: str,
) -> list[dict[str, Any]]:
    """从同账号、同 surface 的已核验团队历史计算临时 Agent 留存候选。

    这只是发现结果，不会持久化、发布或改变 Agent 权限。候选基于不可变团队
    快照中的职责定义和实际任务状态计算；校验定义摘要，避免把损坏或伪造的
    临时定义纳入统计。
    """
    bind = db.get_bind()
    if bind is None or not {
        AgentTeam.__tablename__, AgentTeamMember.__tablename__, AgentTeamTask.__tablename__,
    }.issubset(set(inspect(bind).get_table_names())):
        return []
    teams = (
        db.query(AgentTeam.id, AgentTeam.status)
        .filter(AgentTeam.user_id == int(user_id), AgentTeam.surface == surface)
        .order_by(AgentTeam.id.desc())
        .limit(_TEMP_AGENT_REUSE_HISTORY_LIMIT)
        .all()
    )
    if not teams:
        return []

    team_status = {int(team_id): str(status or "") for team_id, status in teams}
    team_ids = list(team_status)
    members = (
        db.query(AgentTeamMember)
        .filter(AgentTeamMember.team_id.in_(team_ids))
        .order_by(AgentTeamMember.id.asc())
        .all()
    )
    if not members:
        return []
    member_by_id = {int(member.id): member for member in members}
    tasks = (
        db.query(AgentTeamTask.team_id, AgentTeamTask.member_id, AgentTeamTask.status)
        .filter(AgentTeamTask.team_id.in_(team_ids))
        .order_by(AgentTeamTask.id.asc())
        .all()
    )

    tasks_by_member: dict[int, list[AgentTeamTask]] = {}
    completed_verifier_teams: set[int] = set()
    for task_team_id, task_member_id, task_status in tasks:
        member = member_by_id.get(int(task_member_id))
        if member is None or int(member.team_id) != int(task_team_id):
            continue
        tasks_by_member.setdefault(int(task_member_id), []).append(str(task_status or ""))
        if member.role == "verifier" and task_status == "completed":
            completed_verifier_teams.add(int(task_team_id))

    grouped: dict[str, dict[str, Any]] = {}
    for member in members:
        if member.kind != "temporary" or member.role != "worker":
            continue
        capabilities = _load(member.capabilities_json, {})
        if not isinstance(capabilities, dict):
            continue
        definition = capabilities.get("temporary_definition")
        checksum = str(capabilities.get("definition_checksum") or "")
        if not isinstance(definition, dict) or not checksum:
            continue
        canonical = json.dumps(definition, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
        actual_checksum = hashlib.sha256(canonical.encode("utf-8")).hexdigest()
        if not hmac.compare_digest(actual_checksum, checksum):
            continue

        team_id = int(member.team_id)
        if team_id not in team_status:
            continue
        member_tasks = tasks_by_member.get(int(member.id), [])
        if not member_tasks:
            continue
        # 历史数据只有实际 worker 任务全部成功且核验成员成功的团队才进入
        # 留存统计；空团队、纯核验团队或无实际执行证据都不能提高“常用”概率。
        successful = (
            team_status[team_id] == "completed"
            and team_id in completed_verifier_teams
            and all(status == "completed" for status in member_tasks)
        )
        sample = grouped.setdefault(
            checksum,
            {
                "checksum": checksum,
                "name": str(member.display_name or "临时 Agent"),
                "definition": definition,
                "teams": {},
                "latest_team_id": team_id,
            },
        )
        if team_id >= int(sample["latest_team_id"]):
            sample["latest_team_id"] = team_id
            sample["name"] = str(member.display_name or "临时 Agent")
        # 一个团队中重复使用同一职责只计一次，避免虚高频率。
        if team_id in sample["teams"]:
            sample["teams"][team_id] = bool(sample["teams"][team_id] and successful)
        else:
            sample["teams"][team_id] = successful

    candidates: list[dict[str, Any]] = []
    for sample in grouped.values():
        appearances = len(sample["teams"])
        verified_successes = sum(1 for successful in sample["teams"].values() if successful)
        success_rate = verified_successes / appearances if appearances else 0.0
        if appearances < _TEMP_AGENT_REUSE_MIN_TEAMS or success_rate < _TEMP_AGENT_REUSE_MIN_SUCCESS_RATE:
            continue
        definition = sample["definition"]
        candidates.append(
            {
                "definition_checksum": sample["checksum"],
                "display_name": sample["name"],
                "purpose": str(definition.get("purpose") or ""),
                "instructions": str(definition.get("instructions") or ""),
                "independent_team_count": appearances,
                "verified_success_count": verified_successes,
                "verified_success_rate": round(success_rate, 4),
                "latest_team_id": int(sample["latest_team_id"]),
                "decision": "小菱可评估是否申请纳入常用 Agent；永久发布仍须走现有治理审批。",
            }
        )
    candidates.sort(
        key=lambda item: (
            -int(item["independent_team_count"]),
            -float(item["verified_success_rate"]),
            -int(item["latest_team_id"]),
        )
    )
    return candidates[:_TEMP_AGENT_REUSE_CANDIDATE_LIMIT]


_TEAM_GOVERNED_CODES = frozenset({"sandbox_deployer", "test_verifier", "operations", "site_operator"})


# 成员面隐藏的纯治理 Agent 契约(与 /api/agents/runtime 的 USER_HIDDEN_BUILTIN
# 口径对齐, 另加 monitor: 其全平台指标仅管理员可读, 成员端可见只会诱导无效组队)。
_NON_DELEGABLE_ROOT_CODES = frozenset({"chat_assistant", "manager", "orchestrator"})
_USER_SURFACE_HIDDEN_CODES = frozenset({"operations", "evolution", "monitor"})


def list_agents(db: Session, user: User, surface: str = "") -> dict[str, Any]:
    """列出全部内置契约、可调用自定义 Agent 和同账户会话。

    surface="user" 时隐藏纯治理契约(控制面/体验面分离, 与运行时可见性同口径)。
    """
    from app.services.agent_mesh_dispatcher import dispatch_state

    is_admin = _is_admin_surface(db, user)
    if surface:
        _assert_surface(db, user, surface)
    effective_surface = surface or ("admin" if is_admin else "user")
    runtime_codes = _runtime_codes()
    items: list[dict[str, Any]] = []
    for code, contract in CONTRACTS.items():
        # 小菱是唯一会话主控；manager 为旧权限策略兼容码，orchestrator 为
        # 调度引擎，均不得进入子 Agent 候选目录或被团队递归调用。
        if code in _NON_DELEGABLE_ROOT_CODES:
            continue
        if effective_surface == "user" and code in _USER_SURFACE_HIDDEN_CODES:
            continue
        if code == "operations":
            is_super_admin = (
                str(getattr(user, "username", "")) == "admin"
                and str(getattr(user, "role", "")) == "super_admin"
            )
            if is_super_admin and isinstance(user, User):
                from app.services import rbac_service

                is_super_admin = rbac_service.is_super_admin_user(db, int(user.id))
            if effective_surface != "admin" or not is_super_admin:
                continue
        kind = "runtime" if code in runtime_codes or contract.execution_mode in {
            "runtime", "runtime_service", "protected_runtime",
        } else "service"
        item = {
            "address": f"agent:{code}",
            "name": contract.name,
            "kind": kind,
            "status": "registered" if code in runtime_codes else "available",
            "capabilities": [skill.code for skill in contract.skills],
            "session_id": "",
            "surface": "",
            "last_seen_at": "",
            "description": contract.mission,
            "dispatch_state": dispatch_state(f"agent:{code}"),
        }
        # 受治理运行时在团队内由受信任调度接管审批:即使直接派发需审批,
        # 也可作为 create_agent_team 成员,避免模型被 approval_required 误导。
        if code in _TEAM_GOVERNED_CODES and item["dispatch_state"] == "approval_required":
            item["team_dispatch_state"] = "team_governed"
        if code == "review_orchestrator":
            item["team_input_contract"] = {
                "operation": ["list", "get", "issues", "run_review", "start_roundtable"],
                "run_review": {"required": ["project_id"], "optional": ["file_ids", "review_type", "task_name"],
                               "review_type": ["full", "security"],
                               "execution": "trusted_team_lease_only"},
                "start_roundtable": {"required": ["project_id", "file_id"], "optional": ["temporary_experts"],
                                     "temporary_experts": "最多3位 {name, focus, issue_types, instruction}",
                                     "execution": "trusted_team_lease_only"},
            }
        elif code == "security_sentinel":
            item["team_input_contract"] = {
                "required_one_of": ["project_id", "task_id", "file_id"],
                "scan_mode": ["full", "static_full", "triage"],
            }
        elif code == "code_reviewer":
            item["team_input_contract"] = {"required": ["code"], "scope": "code_snippet_only"}
        elif code == "reporter":
            item["team_input_contract"] = {"depends_on": "all_work_nodes", "role": "summarizer"}
        elif code == "site_operator":
            item["team_input_contract"] = {
                "operation": ["execute_capability", "operate_current_page", "verify_results"],
                "operate_current_page": {
                    "required": ["action", "args"],
                    "actions": ["inspect", "navigate", "scroll", "click", "fill", "select", "check"],
                    "example": {"operation": "operate_current_page", "action": "inspect", "args": {}},
                    "execution": "trusted_team_lease_and_persisted_parent_run_only", "max_attempts": 1,
                    "confirmation": "click/fill/select/check require current_account_confirmation",
                    "verification": "client_observed_only; business mutations require independent API readback",
                },
                "execute_capability": {"required": ["scope", "capability", "params"], "scope": ["user", "admin"],
                                       "execution": "trusted_team_lease_only", "mutation_max_attempts": 1},
                "verify_results": {"depends_on": "site_execution_nodes",
                                   "execution": "persisted_receipt_readback_only"},
            }
        from app.services.agent_team_service import TEAM_REQUIRED_TASK_INPUTS

        if code in TEAM_REQUIRED_TASK_INPUTS and "team_input_contract" not in item:
            # 与建队校验同源，让模型组队前就知道必须直接写入 tasks[].input 的字段。
            groups, example = TEAM_REQUIRED_TASK_INPUTS[code]
            item["team_input_contract"] = {
                "required": ["|".join(group) for group in groups],
                "example_input": example,
                "context_fallback": "none",
            }
        if code == "project_manager":
            item["team_input_contract"] = {"operation": ["list", "get"], "get": {"required": ["project_id"]},
                                           "list": {"optional": ["keyword", "language", "status"]}}
        if code == "operations":
            from app.services.ops_service import TEAM_READ_ONLY_ACTIONS

            item["team_dispatch_state"] = "read_only"
            item["team_input_contract"] = {
                "action": sorted(TEAM_READ_ONLY_ACTIONS),
                "params": "object",
                "write_actions": "main_xiaoling_approval_only",
            }
        items.append(item)
    items.extend(_custom_agents(db, user))
    conversation_query = db.query(AgentMeshConversation).filter(
        AgentMeshConversation.user_id == int(user.id),
        AgentMeshConversation.status == "active",
    )
    if surface in {"user", "admin"}:
        conversation_query = conversation_query.filter(AgentMeshConversation.surface == surface)
    elif not is_admin:
        conversation_query = conversation_query.filter(AgentMeshConversation.surface == "user")
    conversations = (
        conversation_query
        .order_by(AgentMeshConversation.last_seen_at.desc(), AgentMeshConversation.id.desc())
        .all()
    )
    now = _now()
    latest_states = _latest_run_states(
        db,
        user_id=int(user.id),
        conversation_refs=[(row.surface, row.session_key) for row in conversations],
    )
    for row in conversations:
        item = _conversation_out(row, now=now)
        # 覆盖心跳快照,用数据库运行账本给出权威 busy 状态。
        run_id, run_status = latest_states.get((row.surface, row.session_key), ("", ""))
        item["active_run_id"] = run_id
        item["active_run_status"] = run_status
        items.append(item)
    by_kind: dict[str, int] = {}
    for item in items:
        by_kind[item["kind"]] = by_kind.get(item["kind"], 0) + 1
    return {
        "items": items,
        "total": len(items),
        "by_kind": by_kind,
        "temporary_agent_retention_candidates": _temporary_agent_retention_candidates(
            db,
            user_id=int(user.id),
            surface=effective_surface,
        ),
    }


def _validate_target(db: Session, user: User, address: str) -> str:
    if address.startswith("agent:"):
        code = address.split(":", 1)[1]
        if code not in CONTRACTS:
            raise AgentMeshTargetError("目标 Agent 不存在或未登记")
        return "agent"
    if address.startswith("custom:"):
        code = address.split(":", 1)[1]
        if not any(item["address"] == address for item in _custom_agents(db, user)):
            raise AgentMeshTargetError(f"已发布 Agent {code} 不存在或不可调用")
        return "custom"
    parts = address.split(":", 2)
    if len(parts) == 3 and parts[0] == "session" and parts[1] in {"user", "admin"}:
        if _conversation(db, int(user.id), parts[1], parts[2]) is None:
            raise AgentMeshTargetError("目标会话不存在、已归档或不属于当前账户")
        return "session"
    raise AgentMeshTargetError("目标地址格式非法")


def agent_surface_target_error(db: Session, user: User, surface: str, address: str) -> str:
    """返回目标未出现在当前小菱权限面时的拒绝原因。"""
    if not address.startswith("agent:"):
        return ""
    code = address.split(":", 1)[1]
    if code in {"chat_assistant", "manager", "orchestrator"}:
        return "主控与调度引擎不能作为子 Agent 目标"
    if surface == "user" and code in {"operations", "evolution", "monitor"}:
        return "该 Agent 不属于当前用户会话的可调用目录"
    if code == "monitor":
        if surface != "admin" or not _is_admin_surface(db, user):
            return "全平台监控 Agent 仅允许管理员会话调用"
    if code == "operations":
        is_super_admin = (
            str(getattr(user, "username", "")) == "admin"
            and str(getattr(user, "role", "")) == "super_admin"
        )
        if is_super_admin and isinstance(user, User):
            from app.services import rbac_service

            is_super_admin = rbac_service.is_super_admin_user(db, int(user.id))
        if surface != "admin" or not is_super_admin:
            return "运维子 Agent 仅允许唯一超级管理员的管理会话调用"
    return ""


_SUPERVISION_CONTEXT_KEYS = (
    "supervision_objective",
    "supervision_round",
    "supervision_max_rounds",
    "supervision_correlation_id",
)


def _supervision_limit() -> int:
    """读取监督轮次上限；字段尚未接入时回退契约默认值 3。"""
    try:
        return max(1, int(getattr(settings, "agent_mesh_supervision_max_rounds", 3) or 3))
    except (TypeError, ValueError):
        return 3


def _effective_supervision_max_rounds(context: Mapping[str, Any]) -> int:
    """统一把 context 的 max_rounds 钳制到服务端上限，禁止用大数突破。"""
    limit = _supervision_limit()
    requested = context.get("supervision_max_rounds")
    if requested is None:
        return limit
    try:
        requested_int = int(requested)
    except (TypeError, ValueError):
        return limit
    return min(requested_int, limit)


def _validate_supervision_envelope(
    db: Session,
    user: User,
    message: AgentMeshMessageIn,
    *,
    source: str,
) -> None:
    """校验监督轮次范围，并将续轮绑定到同一会话中已完成的上一轮。"""
    context = message.context.model_dump()
    round_value = context.get("supervision_round")
    if round_value is None:
        return
    if isinstance(round_value, bool) or not isinstance(round_value, int):
        raise AgentMeshSupervisionError("supervision_round 必须是整数")
    max_rounds = _effective_supervision_max_rounds(context)
    if round_value < 1 or round_value > max_rounds:
        raise AgentMeshSupervisionError(
            f"supervision_round 必须在 1..{max_rounds} 之间，当前为 {round_value}"
        )
    objective = context.get("supervision_objective")
    if not isinstance(objective, str) or not objective.strip():
        raise AgentMeshSupervisionError("监督轮次必须提供非空 supervision_objective")

    correlation_id = context.get("supervision_correlation_id")
    if round_value == 1:
        if correlation_id:
            raise AgentMeshSupervisionError("监督首轮不能引用上一轮结果")
        existing_requests = (
            db.query(AgentMeshMessage)
            .filter(
                AgentMeshMessage.user_id == int(user.id),
                AgentMeshMessage.trace_id == message.trace_id,
                AgentMeshMessage.sent_from == source,
                AgentMeshMessage.send_to == message.send_to,
                AgentMeshMessage.message_type == "task.request",
            )
            .all()
        )
        for row in existing_requests:
            previous_context = _load(row.context_json, {})
            if (
                isinstance(previous_context, dict)
                and previous_context.get("run_id") == context.get("run_id")
                and previous_context.get("supervision_objective") == objective
                and previous_context.get("supervision_round") is not None
            ):
                raise AgentMeshSupervisionError(
                    "同一运行与目标已有监督链，不能重置轮次"
                )
        return

    if not isinstance(correlation_id, str) or not correlation_id:
        raise AgentMeshSupervisionError(
            "supervision_round 大于 1 时必须关联上一轮 task.result"
        )
    parent_result = (
        db.query(AgentMeshMessage)
        .filter(
            AgentMeshMessage.user_id == int(user.id),
            AgentMeshMessage.message_id == correlation_id,
            AgentMeshMessage.message_type == "task.result",
            AgentMeshMessage.trace_id == message.trace_id,
        )
        .first()
    )
    if parent_result is None:
        raise AgentMeshSupervisionError("监督续轮引用的上一轮结果不存在或不属于当前运行")
    parent_context = _load(parent_result.context_json, {})
    previous_request = (
        db.query(AgentMeshMessage)
        .filter(
            AgentMeshMessage.user_id == int(user.id),
            AgentMeshMessage.message_id == parent_result.correlation_id,
            AgentMeshMessage.message_type == "task.request",
        )
        .first()
    )
    if previous_request is None:
        raise AgentMeshSupervisionError("监督上一轮请求记录不存在")
    previous_context = _load(previous_request.context_json, {})
    expected_max_rounds = (
        _effective_supervision_max_rounds(parent_context)
        if isinstance(parent_context, dict)
        else max_rounds
    )
    if (
        not isinstance(parent_context, dict)
        or not isinstance(previous_context, dict)
        or previous_request.status != "completed"
        or parent_result.correlation_id != previous_request.message_id
        or parent_context.get("supervision_correlation_id") != previous_request.message_id
        or parent_result.sent_from != message.send_to
        or parent_result.send_to != source
        or previous_request.sent_from != source
        or previous_request.send_to != message.send_to
        or parent_result.trace_id != message.trace_id
        or previous_context.get("run_id") != context.get("run_id")
        or previous_context.get("supervision_objective") != objective
        or previous_context.get("supervision_round") != round_value - 1
        or parent_context.get("supervision_round") != round_value - 1
        or parent_context.get("supervision_objective") != objective
        or parent_context.get("run_id") != context.get("run_id")
        or expected_max_rounds != max_rounds
    ):
        raise AgentMeshSupervisionError("监督续轮与上一轮结果的账号、会话、目标或轮次不匹配")


def _context_for_storage(message: AgentMeshMessageIn) -> dict[str, Any]:
    """持久化 context 时省略值为 None 的监督字段，保持无监督消息行为不变。"""
    context = message.context.model_dump()
    return {
        key: value
        for key, value in context.items()
        if key not in _SUPERVISION_CONTEXT_KEYS or value is not None
    }


def _supervision_result_metadata(row: AgentMeshMessage) -> Optional[dict[str, Any]]:
    """从原监督请求生成 task.result 的 supervision 元数据。"""
    context = _load(row.context_json, {})
    if not isinstance(context, dict):
        return None
    if not any(key in context for key in _SUPERVISION_CONTEXT_KEYS):
        return None
    return {
        "supervision_objective": context.get("supervision_objective"),
        "supervision_round": context.get("supervision_round"),
        "supervision_max_rounds": _effective_supervision_max_rounds(context),
        "supervision_correlation_id": row.message_id,
    }


def _event(
    db: Session,
    row: AgentMeshMessage,
    status: str,
    actor: str,
    detail: Optional[Mapping[str, Any]] = None,
) -> None:
    db.add(AgentMeshMessageEvent(
        message_id=row.message_id,
        user_id=row.user_id,
        trace_id=row.trace_id,
        status=status,
        actor_address=actor,
        detail_json=_json(dict(detail or {})),
    ))


def _message_out(row: AgentMeshMessage, *, include_body: bool = True) -> dict[str, Any]:
    data = {
        "schema_version": row.schema_version,
        "message_id": row.message_id,
        "idempotency_key": row.idempotency_key,
        "trace_id": row.trace_id,
        "correlation_id": row.correlation_id,
        "causation_id": row.causation_id,
        "sent_from": row.sent_from,
        "send_to": row.send_to,
        "message_type": row.message_type,
        "priority": row.priority,
        "subject": row.subject,
        "status": row.status,
        "requires_ack": bool(row.requires_ack),
        "max_attempts": row.max_attempts,
        "attempt_count": row.attempt_count,
        "last_error": row.last_error or "",
        "expires_at": _iso(row.expires_at),
        "create_time": _iso(row.create_time),
        "update_time": _iso(row.update_time),
    }
    if include_body:
        data.update({
            "payload": _load(row.payload_json, {}),
            "context": _load(row.context_json, {}),
            "artifacts": _load(row.artifacts_json, []),
            "errors": _load(row.errors_json, []),
        })
    return data


def send_message(
    db: Session,
    user: User,
    *,
    surface: str,
    session_key: str,
    message: AgentMeshMessageIn,
    trusted_source: bool = False,
    commit: bool = True,
) -> dict[str, Any]:
    """校验并持久化标准消息；内部回执可与调用方的请求终态共用事务。"""
    _assert_surface(db, user, surface)
    if _conversation(db, int(user.id), surface, session_key) is None:
        raise AgentMeshAccessError("发送会话尚未注册或不属于当前账户")
    derived_source = _session_address(surface, session_key)
    source = message.sent_from or derived_source
    if not trusted_source and source != derived_source:
        raise AgentMeshAccessError("sent_from 与当前认证会话不一致")
    target_kind = _validate_target(db, user, message.send_to)
    scope_error = agent_surface_target_error(db, user, surface, message.send_to)
    if scope_error:
        raise AgentMeshAccessError(scope_error)
    if (
        target_kind in {"agent", "custom"}
        and message.message_type == "task.request"
    ):
        if not trusted_source:
            raise AgentMeshAccessError("子 Agent 任务必须由小菱调用")
        if source != derived_source:
            raise AgentMeshAccessError("子 Agent 任务必须由当前小菱会话发起")
    if trusted_source and source.startswith("agent:") and message.send_to.startswith("agent:"):
        source_code = source.split(":", 1)[1]
        target_code = message.send_to.split(":", 1)[1]
        if not collaboration_allowed(source_code, target_code):
            raise AgentMeshAccessError(f"Agent 协作越界: {source_code} -> {target_code}")

    existing = (
        db.query(AgentMeshMessage)
        .filter(
            AgentMeshMessage.user_id == int(user.id),
            AgentMeshMessage.idempotency_key == message.idempotency_key,
        )
        .first()
    )
    if existing is not None:
        if existing.sent_from != source or existing.send_to != message.send_to:
            raise AgentMeshStateError("幂等键已用于不同的发送方或目标")
        return _message_out(existing)

    if target_kind in {"agent", "custom"} and message.message_type == "task.request":
        _validate_supervision_envelope(db, user, message, source=source)

    now = _now()
    row = AgentMeshMessage(
        **current_attribution(int(user.id)),
        message_id=f"msg_{uuid.uuid4().hex}",
        user_id=int(user.id),
        schema_version=message.schema_version,
        idempotency_key=message.idempotency_key,
        trace_id=message.trace_id or f"trc_{uuid.uuid4().hex}",
        correlation_id=message.correlation_id,
        causation_id=message.causation_id,
        sent_from=source,
        send_to=message.send_to,
        message_type=message.message_type,
        priority=message.priority,
        subject=message.subject,
        payload_json=_json(message.payload),
        context_json=_json(_context_for_storage(message)),
        artifacts_json=_json(message.artifacts),
        errors_json=_json(message.errors),
        status="queued",
        requires_ack=1 if message.delivery.requires_ack else 0,
        max_attempts=message.delivery.max_attempts,
        attempt_count=0,
        expires_at=message.delivery.expires_at,
    )
    db.add(row)
    try:
        db.flush()
    except IntegrityError:
        if not commit:
            # 调用方持有请求行锁；冲突必须由调用方回滚整个完成事务，
            # 不能在这里释放锁后继续用旧请求快照覆盖终态。
            raise
        db.rollback()
        existing = (
            db.query(AgentMeshMessage)
            .filter(
                AgentMeshMessage.user_id == int(user.id),
                AgentMeshMessage.idempotency_key == message.idempotency_key,
            )
            .first()
        )
        if existing is None:
            raise
        return _message_out(existing)
    _event(db, row, "queued", source)
    # Agent/自定义 Agent 必须由服务端消费者真正认领后才算 delivered。
    # 旧实现发送即 delivered，会在没有任何执行器时制造“已投递”的假象。
    # 非 task.request 消息只是审计通知，不应进入执行队列；记录完成表示
    # 已被 Mesh 账本接收，避免 status.update/notification 永久占用活动队列。
    if target_kind in {"agent", "custom"} and message.message_type != "task.request":
        row.status = "completed"
        row.completed_at = now
        _event(db, row, "completed", "mesh:ledger", {"summary": "非任务消息已记录，不触发 Agent 执行"})
    source_parts = derived_source.split(":", 2)
    source_conversation = _conversation(db, int(user.id), source_parts[1], source_parts[2])
    if source_conversation is not None:
        source_conversation.last_message_at = now
    if target_kind == "session":
        target_parts = message.send_to.split(":", 2)
        target_conversation = _conversation(db, int(user.id), target_parts[1], target_parts[2])
        if target_conversation is not None:
            target_conversation.last_message_at = now
    if commit:
        db.commit()
    else:
        db.flush()
    db.refresh(row)
    return _message_out(row)


def standalone_dispatch_conditions() -> tuple[Any, ...]:
    """团队请求由团队租约管理；旧数据没有归因字段时仍按确定性 ID 隔离。"""
    return (
        AgentMeshMessage.agent_team_task_id.is_(None),
        AgentMeshMessage.message_id.not_like("team-%-task-%-attempt-%-request"),
    )


def claim_dispatch_message(
    db: Session,
    user: User,
    message_id: str,
    *,
    target_address: str,
    lease_seconds: int = 300,
) -> Optional[dict[str, Any]]:
    """使用数据库 CAS 和租约认领一个 Agent task.request。"""
    if not target_address.startswith(("agent:", "custom:")):
        raise AgentMeshTargetError("消费者只能认领 Agent 地址")
    _validate_target(db, user, target_address)
    row = (
        db.query(AgentMeshMessage)
        .filter(AgentMeshMessage.message_id == message_id, AgentMeshMessage.user_id == int(user.id))
        .first()
    )
    if row is None or row.sent_from.count(":") < 2 or not row.sent_from.startswith("session:"):
        raise AgentMeshAccessError("子 Agent 任务缺少有效的小菱会话来源")
    source_parts = row.sent_from.split(":", 2)
    source_surface, source_session = source_parts[1], source_parts[2]
    if _conversation(db, int(user.id), source_surface, source_session) is None:
        raise AgentMeshAccessError("子 Agent 任务来源会话已失效")
    scope_error = agent_surface_target_error(db, user, source_surface, target_address)
    if scope_error:
        raise AgentMeshAccessError(scope_error)
    now = _now()
    lease_token = f"lease_{uuid.uuid4().hex}"
    lease_expires_at = now + timedelta(seconds=max(30, min(int(lease_seconds), 1800)))
    for expected in ("delivered", "queued"):
        values: dict[str, Any] = {
            "status": "processing",
            "acknowledged_at": now,
            "processing_at": now,
            "lease_token": lease_token,
            "lease_expires_at": lease_expires_at,
            "next_attempt_at": None,
        }
        values.update({
            "delivered_at": now,
            "attempt_count": AgentMeshMessage.attempt_count + 1,
        })
        result = db.execute(
            update(AgentMeshMessage)
            .where(
                AgentMeshMessage.message_id == message_id,
                AgentMeshMessage.user_id == int(user.id),
                AgentMeshMessage.send_to == target_address,
                AgentMeshMessage.message_type == "task.request",
                *standalone_dispatch_conditions(),
                AgentMeshMessage.status == expected,
                or_(AgentMeshMessage.expires_at.is_(None), AgentMeshMessage.expires_at > now),
                or_(AgentMeshMessage.next_attempt_at.is_(None), AgentMeshMessage.next_attempt_at <= now),
            )
            .values(**values)
            .execution_options(synchronize_session=False)
        )
        if result.rowcount != 1:
            continue
        row = (
            db.query(AgentMeshMessage)
            .filter(AgentMeshMessage.message_id == message_id)
            .populate_existing()
            .one()
        )
        _event(db, row, "delivered", target_address, {"delivery_kind": "dispatch"})
        _event(db, row, "acknowledged", target_address)
        _event(db, row, "processing", target_address, {"lease_expires_at": _iso(lease_expires_at)})
        db.commit()
        db.refresh(row)
        claimed = _message_out(row)
        claimed["lease_token"] = lease_token
        return claimed
    db.rollback()
    return None


def _source_session(row: AgentMeshMessage) -> tuple[str, str]:
    parts = row.sent_from.split(":", 2)
    if len(parts) != 3 or parts[0] != "session" or parts[1] not in {"user", "admin"}:
        raise AgentMeshStateError("Agent 结果缺少可回传的来源会话")
    return parts[1], parts[2]


def _send_dispatch_reply(
    db: Session,
    user: User,
    row: AgentMeshMessage,
    *,
    target_address: str,
    target_name: str,
    message_type: str,
    payload: Mapping[str, Any],
    errors: list[dict[str, Any]],
) -> dict[str, Any]:
    surface, session_key = _source_session(row)
    reply_context = _load(row.context_json, {})
    if message_type == "task.result":
        metadata = _supervision_result_metadata(row)
        if metadata:
            reply_context = {**reply_context, **metadata}
    with usage_context(int(user.id), model_attribution(row)):
        return send_message(
            db,
            user,
            surface=surface,
            session_key=session_key,
            trusted_source=True,
            commit=False,
            message=AgentMeshMessageIn.model_validate({
                "idempotency_key": f"agent-result:{row.message_id}",
                "trace_id": row.trace_id,
                "correlation_id": row.message_id,
                "causation_id": row.message_id,
                "sent_from": target_address,
                "send_to": row.sent_from,
                "message_type": message_type,
                "priority": row.priority,
                "subject": f"{target_name}回复：{row.subject}"[:240],
                "payload": dict(payload),
                "context": reply_context,
                "artifacts": _load(row.artifacts_json, []),
                "errors": errors,
                "delivery": {"requires_ack": True, "max_attempts": row.max_attempts},
            }),
        )


def _dead_letter_undeliverable_reply(
    db: Session,
    row: AgentMeshMessage,
    *,
    target_address: str,
    error: AgentMeshError,
) -> dict[str, Any]:
    """来源会话失效时终止任务，避免无法回传的消息永久重试。"""
    now = _now()
    row.status = "dead_letter"
    row.completed_at = now
    row.last_error = f"Agent 结果无法回传：{error}"
    row.lease_token = None
    row.lease_expires_at = None
    row.next_attempt_at = None
    _event(db, row, "failed", target_address, {"error": row.last_error})
    _event(db, row, "dead_letter", "system", {
        "error": row.last_error,
        "reason": "reply target unavailable",
    })
    db.commit()
    db.refresh(row)
    return _message_out(row)


def complete_dispatch_message(
    db: Session,
    user: User,
    message_id: str,
    *,
    target_address: str,
    target_name: str,
    lease_token: str,
    success: bool,
    summary: Mapping[str, Any],
    error: str = "",
    failure_kind: str = "",
    retryable: Optional[bool] = None,
) -> dict[str, Any]:
    """仅允许当前租约持有者完成消息，并向来源会话回传唯一结果。"""
    row = (
        db.query(AgentMeshMessage)
        .filter(
            AgentMeshMessage.message_id == message_id,
            AgentMeshMessage.user_id == int(user.id),
            AgentMeshMessage.send_to == target_address,
            AgentMeshMessage.lease_token == lease_token,
            *standalone_dispatch_conditions(),
        )
        .with_for_update()
        .populate_existing()
        .first()
    )
    if row is None:
        raise AgentMeshStateError("Agent 消息租约已失效，拒绝旧 Worker 回写")
    if row.status in _SESSION_TERMINAL:
        return _message_out(row)
    if row.status != "processing":
        raise AgentMeshStateError(f"Agent 消息当前状态 {row.status} 不能完成")

    now = _now()
    if not success:
        row.last_error = error or str(summary.get("summary") or "Agent 消息处理失败")
        failure_kind = str(failure_kind or summary.get("failure_kind") or "").strip().lower()
        if failure_kind not in _NON_RETRYABLE_DISPATCH_FAILURE_KINDS:
            failure_kind = ""
        if failure_kind:
            existing_errors = _load(row.errors_json, [])
            existing_errors = existing_errors if isinstance(existing_errors, list) else []
            if not any(
                isinstance(item, dict) and item.get("code") == failure_kind
                for item in existing_errors
            ):
                existing_errors.append({"code": failure_kind, "message": row.last_error})
            row.errors_json = _json(existing_errors)
        failure_detail = {"error": row.last_error}
        if failure_kind:
            failure_detail["failure_kind"] = failure_kind
        _event(db, row, "failed", target_address, failure_detail)
        should_retry = (
            failure_kind not in _NON_RETRYABLE_DISPATCH_FAILURE_KINDS
            and retryable is not False
            and int(row.attempt_count or 0) < int(row.max_attempts or 1)
        )
        if should_retry:
            row.status = "queued"
            row.next_attempt_at = now + timedelta(seconds=min(60, 2 ** int(row.attempt_count or 1)))
            row.lease_token = None
            row.lease_expires_at = None
            _event(db, row, "queued", "system", {
                "reason": "agent retry scheduled",
                "next_attempt_at": _iso(row.next_attempt_at),
            })
        else:
            reply_payload = {
                "status": "failed",
                "summary": row.last_error,
                "in_reply_to": row.message_id,
            }
            reply_errors = [{"code": "agent_dispatch_failed", "message": row.last_error}]
            if failure_kind:
                reply_payload["failure_kind"] = failure_kind
                reply_errors = [{"code": failure_kind, "message": row.last_error}]
            try:
                reply = _send_dispatch_reply(
                    db,
                    user,
                    row,
                    target_address=target_address,
                    target_name=target_name,
                    message_type="task.error",
                    payload=reply_payload,
                    errors=reply_errors,
                )
            except AgentMeshError as reply_error:
                return _dead_letter_undeliverable_reply(
                    db,
                    row,
                    target_address=target_address,
                    error=reply_error,
                )
            row.status = "dead_letter"
            row.completed_at = now
            row.lease_token = None
            row.lease_expires_at = None
            _event(db, row, "dead_letter", "system", {
                "error": row.last_error,
                "reply_message_id": reply["message_id"],
                **({"failure_kind": failure_kind} if failure_kind else {}),
            })
        db.commit()
        db.refresh(row)
        return _message_out(row)

    result_payload = dict(summary)
    result_payload.setdefault("status", "completed")
    result_payload.setdefault("agent_code", target_address.split(":", 1)[1])
    result_payload.setdefault("in_reply_to", row.message_id)
    try:
        reply = _send_dispatch_reply(
            db,
            user,
            row,
            target_address=target_address,
            target_name=target_name,
            message_type="task.result",
            payload=result_payload,
            errors=[],
        )
    except AgentMeshError as reply_error:
        return _dead_letter_undeliverable_reply(
            db,
            row,
            target_address=target_address,
            error=reply_error,
        )
    row.status = "completed"
    row.completed_at = now
    row.lease_token = None
    row.lease_expires_at = None
    _event(db, row, "completed", target_address, {"reply_message_id": reply["message_id"]})
    db.commit()
    db.refresh(row)
    result = _message_out(row)
    result["reply_message"] = reply
    return result


def expire_unclaimed_dispatch_messages(db: Session, *, limit: int = 100) -> int:
    """使到期且尚未执行的 Agent 消息进入 expired。"""
    now = _now()
    rows = (
        db.query(AgentMeshMessage)
        .filter(
            AgentMeshMessage.message_type == "task.request",
            *standalone_dispatch_conditions(),
            AgentMeshMessage.send_to.like("agent:%") | AgentMeshMessage.send_to.like("custom:%"),
            AgentMeshMessage.status.in_(("queued", "delivered")),
            AgentMeshMessage.expires_at.is_not(None),
            AgentMeshMessage.expires_at <= now,
        )
        .order_by(AgentMeshMessage.id.asc())
        .limit(max(1, min(int(limit), 500)))
        .all()
    )
    _expire_pending(db, rows, now)
    db.commit()
    return len(rows)


def recover_stale_dispatch_messages(db: Session, *, limit: int = 100) -> int:
    """回收租约已到期的 processing 消息，防止 Worker 崩溃后永久卡住。"""
    now = _now()
    rows = (
        db.query(AgentMeshMessage)
        .filter(
            AgentMeshMessage.message_type == "task.request",
            *standalone_dispatch_conditions(),
            or_(AgentMeshMessage.send_to.like("agent:%"), AgentMeshMessage.send_to.like("custom:%")),
            AgentMeshMessage.status == "processing",
            AgentMeshMessage.lease_expires_at.is_not(None),
            AgentMeshMessage.lease_expires_at <= now,
        )
        .order_by(AgentMeshMessage.id.asc())
        .limit(max(1, min(int(limit), 500)))
        .all()
    )
    recovered = 0
    for row in rows:
        if int(row.attempt_count or 0) >= int(row.max_attempts or 1):
            user = db.get(User, int(row.user_id))
            if user is not None and row.lease_token:
                code = row.send_to.split(":", 1)[1]
                target_name = CONTRACTS[code].name if row.send_to.startswith("agent:") else code
                if row.send_to.startswith("custom:"):
                    asset = db.query(CustomAgent).filter(CustomAgent.code == code).first()
                    target_name = asset.name if asset is not None else code
                try:
                    complete_dispatch_message(
                        db,
                        user,
                        row.message_id,
                        target_address=row.send_to,
                        target_name=target_name,
                        lease_token=row.lease_token,
                        success=False,
                        summary={"status": "failed", "summary": "Agent Worker 租约到期且重试预算耗尽"},
                        error="Agent Worker 租约到期且重试预算耗尽",
                    )
                    recovered += 1
                    continue
                except AgentMeshError:
                    db.rollback()
        result = db.execute(
            update(AgentMeshMessage)
            .where(
                AgentMeshMessage.id == row.id,
                AgentMeshMessage.status == "processing",
                AgentMeshMessage.lease_token == row.lease_token,
                AgentMeshMessage.lease_expires_at <= now,
            )
            .values(
                status="queued",
                lease_token=None,
                lease_expires_at=None,
                next_attempt_at=now,
                last_error="Agent Worker 租约到期，任务已回收",
            )
            .execution_options(synchronize_session=False)
        )
        if result.rowcount != 1:
            continue
        db.refresh(row)
        _event(db, row, "failed", "system", {"error": "dispatch lease expired"})
        _event(db, row, "queued", "system", {"reason": "stale lease recovered"})
        recovered += 1
    db.commit()
    return recovered


def _expire_pending(db: Session, rows: list[AgentMeshMessage], now: datetime) -> None:
    for row in rows:
        expires_at = _aware(row.expires_at)
        if expires_at is None or expires_at > now or row.status in _SESSION_TERMINAL:
            continue
        row.status = "expired"
        row.completed_at = now
        _event(db, row, "expired", "system", {"reason": "delivery deadline exceeded"})


def _session_has_active_response_run(db: Session, user_id: int, surface: str, session_key: str) -> bool:
    # 此处只提前退让，不持运行锁，避免和消息认领形成反向等待。
    # 若快照漏过并发新运行，检查点 create 的会话锁与当前读仍作最终仲裁。
    return db.query(AgentResponseRun.id).filter(
        AgentResponseRun.user_id == user_id,
        AgentResponseRun.surface == surface,
        AgentResponseRun.session_key == session_key,
        AgentResponseRun.status.in_(_ACTIVE_RESPONSE_RUN_STATUSES),
    ).first() is not None


def pull_inbox(
    db: Session,
    user: User,
    *,
    surface: str,
    session_key: str,
    limit: int = 20,
) -> list[dict[str, Any]]:
    """拉取当前会话的待处理消息，并原子标记首次送达。"""
    _assert_surface(db, user, surface)
    if _conversation(db, int(user.id), surface, session_key) is None:
        raise AgentMeshAccessError("目标会话尚未注册或不属于当前账户")
    target = _session_address(surface, session_key)
    rows = (
        db.query(AgentMeshMessage)
        .filter(
            AgentMeshMessage.user_id == int(user.id),
            AgentMeshMessage.send_to == target,
            AgentMeshMessage.status.in_(("queued", "delivered")),
        )
        .order_by(AgentMeshMessage.id.asc())
        .limit(max(1, min(int(limit), 100)))
        .all()
    )
    now = _now()
    _expire_pending(db, rows, now)
    stopped_parent_ids = _stopped_parent_run_ids(
        db,
        rows,
        user_id=int(user.id),
        surface=surface,
        session_key=session_key,
    )
    # 页面刷新/其他标签页可能仍在驱动原运行；以数据库为准暂缓投递，
    # 正常等待不计作模型失败，也不能耗尽完成通知的重试预算。
    session_busy = _session_has_active_response_run(db, int(user.id), surface, session_key)
    delivered: list[AgentMeshMessage] = []
    for row in rows:
        if row.status == "expired":
            continue
        if row.message_type in {"task.result", "task.error"} and row.root_agent_run_id in stopped_parent_ids:
            row.status = "cancelled"
            row.completed_at = row.completed_at or now
            row.lease_token = None
            row.lease_expires_at = None
            row.next_attempt_at = None
            row.last_error = "父级小菱运行已停止，迟到结果未触发新的模型调用"
            _event(db, row, "cancelled", target, {"reason": "parent_run_stopped"})
            continue
        if session_busy:
            continue
        if row.status == "queued":
            row.status = "delivered"
            row.delivered_at = now
            row.attempt_count = int(row.attempt_count or 0) + 1
            _event(db, row, "delivered", target)
        delivered.append(row)
    db.commit()
    return [_message_out(row) for row in delivered]


def _stopped_parent_run_ids(
    db: Session,
    rows: list[AgentMeshMessage],
    *,
    user_id: int,
    surface: str,
    session_key: str,
) -> set[int]:
    """一次批量读取父运行停止意图，避免每条收件消息都触发独立查询。"""
    root_ids = {
        int(row.root_agent_run_id)
        for row in rows
        if row.message_type in {"task.result", "task.error"} and row.root_agent_run_id
    }
    if not root_ids:
        return set()
    rows_by_id = (
        db.query(AgentResponseRun)
        .filter(
            AgentResponseRun.id.in_(root_ids),
            AgentResponseRun.user_id == int(user_id),
            AgentResponseRun.surface == surface,
            AgentResponseRun.session_key == session_key,
        )
        .populate_existing()
        .all()
    )
    return {
        int(row.id)
        for row in rows_by_id
        if response_run_stop_requested(row)
    }


def peek_inbox(
    db: Session,
    user: User,
    *,
    surface: str,
    session_key: str,
    limit: int = 20,
) -> list[dict[str, Any]]:
    """纯读查看当前会话收件箱，不改变送达状态、尝试次数或事件账本。"""
    _assert_surface(db, user, surface)
    if _conversation(db, int(user.id), surface, session_key) is None:
        raise AgentMeshAccessError("目标会话尚未注册或不属于当前账号")
    target = _session_address(surface, session_key)
    now = _now()
    rows = (
        db.query(AgentMeshMessage)
        .filter(
            AgentMeshMessage.user_id == int(user.id),
            AgentMeshMessage.send_to == target,
            AgentMeshMessage.status.in_(("queued", "delivered")),
            or_(AgentMeshMessage.expires_at.is_(None), AgentMeshMessage.expires_at > now),
        )
        .order_by(AgentMeshMessage.id.asc())
        .limit(max(1, min(int(limit), 100)))
        .all()
    )
    return [_message_out(row) for row in rows]


def _owned_target_message(
    db: Session,
    user: User,
    message_id: str,
    *,
    surface: str,
    session_key: str,
) -> AgentMeshMessage:
    _assert_surface(db, user, surface)
    target = _session_address(surface, session_key)
    row = (
        db.query(AgentMeshMessage)
        .filter(
            AgentMeshMessage.message_id == message_id,
            AgentMeshMessage.user_id == int(user.id),
            AgentMeshMessage.send_to == target,
        )
        .with_for_update()
        .populate_existing()
        .first()
    )
    if row is None:
        raise AgentMeshTargetError("消息不存在或不属于当前会话")
    return row


def ack_message(
    db: Session,
    user: User,
    message_id: str,
    *,
    surface: str,
    session_key: str,
    acknowledgement: AgentMeshAckIn,
) -> dict[str, Any]:
    """推进消息状态；失败在预算内重新排队，超限进入死信。"""
    row = _owned_target_message(db, user, message_id, surface=surface, session_key=session_key)
    now = _now()
    requested = acknowledgement.status
    # 取消是不可逆终态。原始 SSE 驱动循环可能稍后才返回；它的迟到失败/成功
    # 回执不得把取消改回 queued，否则收件箱桥接会重新派发并再次消耗 Token。
    if row.status == "cancelled":
        return _message_out(row)
    allowed = {
        "queued": {"acknowledged", "processing", "cancelled"},
        "delivered": {"acknowledged", "processing", "completed", "failed", "cancelled"},
        "acknowledged": {"processing", "completed", "failed", "cancelled"},
        "processing": {"completed", "failed", "cancelled"},
    }
    if requested == row.status:
        return _message_out(row)
    if requested not in allowed.get(row.status, set()):
        raise AgentMeshStateError(f"消息不能从 {row.status} 转为 {requested}")

    actor = _session_address(surface, session_key)
    if requested == "acknowledged":
        row.status = requested
        row.acknowledged_at = now
        _event(db, row, requested, actor, {"summary": acknowledgement.summary})
    elif requested == "processing":
        row.status = requested
        row.acknowledged_at = row.acknowledged_at or now
        row.processing_at = now
        _event(db, row, requested, actor, {"summary": acknowledgement.summary})
    elif requested == "completed":
        row.status = requested
        row.completed_at = now
        _event(db, row, requested, actor, {"summary": acknowledgement.summary})
    elif requested == "cancelled":
        row.status = requested
        row.completed_at = now
        row.lease_token = None
        row.lease_expires_at = None
        row.next_attempt_at = None
        row.last_error = acknowledgement.error or acknowledgement.summary or "用户停止了本次运行"
        _event(db, row, requested, actor, {"reason": row.last_error})
    else:
        row.last_error = acknowledgement.error or acknowledgement.summary or "消息处理失败"
        _event(db, row, "failed", actor, {"error": row.last_error})
        if int(row.attempt_count or 0) < int(row.max_attempts or 1):
            row.status = "queued"
            _event(db, row, "queued", "system", {"reason": "retry scheduled"})
        else:
            row.status = "dead_letter"
            row.completed_at = now
            _event(db, row, "dead_letter", "system", {"error": row.last_error})
    db.commit()
    db.refresh(row)
    return _message_out(row)


def get_trace(db: Session, user: User, trace_id: str) -> dict[str, Any]:
    """按账户恢复一条 trace 的完整消息与状态时间线。"""
    rows = (
        db.query(AgentMeshMessage)
        .filter(AgentMeshMessage.user_id == int(user.id), AgentMeshMessage.trace_id == trace_id)
        .order_by(AgentMeshMessage.id.asc())
        .all()
    )
    if not rows:
        raise AgentMeshTargetError("追踪链不存在")
    message_ids = [row.message_id for row in rows]
    events = (
        db.query(AgentMeshMessageEvent)
        .filter(
            AgentMeshMessageEvent.user_id == int(user.id),
            AgentMeshMessageEvent.message_id.in_(message_ids),
        )
        .order_by(AgentMeshMessageEvent.id.asc())
        .all()
    )
    by_message: dict[str, list[dict[str, Any]]] = {message_id: [] for message_id in message_ids}
    for event in events:
        by_message[event.message_id].append({
            "status": event.status,
            "actor_address": event.actor_address,
            "detail": _load(event.detail_json, {}),
            "create_time": _iso(event.create_time),
        })
    output = []
    for row in rows:
        item = _message_out(row)
        item["events"] = by_message[row.message_id]
        output.append(item)
    return {"trace_id": trace_id, "messages": output, "total": len(output)}


def list_session_messages(
    db: Session,
    user: User,
    *,
    surface: str,
    session_key: str,
    limit: int = 50,
) -> list[dict[str, Any]]:
    """返回当前账户会话收发的最近消息，供折叠时间线恢复。"""
    _assert_surface(db, user, surface)
    bind = db.get_bind()
    if bind is None or not inspect(bind).has_table(AgentMeshMessage.__tablename__):
        return []
    address = _session_address(surface, session_key)
    rows = (
        db.query(AgentMeshMessage)
        .filter(
            AgentMeshMessage.user_id == int(user.id),
            (AgentMeshMessage.sent_from == address) | (AgentMeshMessage.send_to == address),
        )
        .order_by(AgentMeshMessage.id.desc())
        .limit(max(1, min(int(limit), 100)))
        .all()
    )
    return [_message_out(row) for row in reversed(rows)]


def _supervision_review_protocol(envelope: Mapping[str, Any]) -> str:
    """为带监督元数据的 task.result 生成确定性复核指令。"""
    if envelope.get("message_type") != "task.result":
        return ""
    context = envelope.get("context")
    if not isinstance(context, dict):
        return ""
    if not any(key in context for key in _SUPERVISION_CONTEXT_KEYS):
        return ""
    objective = context.get("supervision_objective")
    objective_label = objective if isinstance(objective, str) else str(objective or "")
    current_round = context.get("supervision_round")
    valid_round = isinstance(current_round, int) and not isinstance(current_round, bool)
    round_label = str(current_round) if valid_round else "未知"
    next_round_label = str(current_round + 1) if valid_round else "round+1"
    max_rounds = _effective_supervision_max_rounds(context)
    sent_from = str(envelope.get("sent_from") or "")
    original_message_id = str(envelope.get("message_id") or "")
    lines = [
        "【监督式复核协议】当前收到带监督元数据的 task.result，必须先完成确定性复核：",
        f"1. 对照监督目标 supervision_objective={objective_label!r}，判断该结果是否满足目标。",
        (
            f"2. 若结果满足目标，或当前 supervision_round={round_label} "
            f"已达到 supervision_max_rounds={max_rounds}，"
            "则直接向用户汇报复核结论，不得再派发。"
        ),
        (
            f"3. 若结果不满足且 supervision_round={round_label} "
            f"小于 supervision_max_rounds={max_rounds}，"
            f"则调用 send_message 向本消息的 sent_from 地址 {sent_from!r} 回发 task.request；"
            f"payload 必须带具体纠正点；context 必须写入 supervision_objective={objective_label!r}、"
            f"supervision_round={next_round_label}、supervision_max_rounds={max_rounds}、"
            f"supervision_correlation_id={original_message_id!r}；"
            "发送后向用户说明已纠正并等待。"
        ),
        "4. 无论满足与否，都不得伪装成用户发言，不得把该结构化消息冒充用户输入。",
    ]
    return "\n".join(lines)


def prepare_message_run(
    db: Session,
    user: User,
    message_id: str,
    *,
    surface: str,
    session_key: str,
) -> tuple[AgentMeshMessage, dict[str, Any]]:
    """为自动续跑认领消息，并返回不会伪装成用户文本的 system input。"""
    row = _owned_target_message(db, user, message_id, surface=surface, session_key=session_key)
    if row.status == "queued":
        pull_inbox(db, user, surface=surface, session_key=session_key, limit=100)
        db.refresh(row)
    # pull 可能刚因忙碌而保留 queued；即使父运行随后结束，也要等下次正式投递。
    if row.status == "queued" or row.status in {"delivered", "acknowledged"} and _session_has_active_response_run(
        db, int(user.id), surface, session_key,
    ):
        raise ResponseSessionBusyError("当前会话仍有待处理运行，结果通知将在空闲后继续")
    if row.status not in {"delivered", "acknowledged"}:
        raise AgentMeshStateError(f"消息当前状态 {row.status} 不能启动新回合")
    terminal_snapshot = None
    terminal_match = re.fullmatch(r"team-(\d+)-terminal-(\d+)-result", row.message_id)
    row_context = _load(row.context_json, {})
    if row.message_type in {"task.result", "task.error"} and row.root_agent_run_id:
        parent_run = (
            db.query(AgentResponseRun)
            .filter(
                AgentResponseRun.id == int(row.root_agent_run_id),
                AgentResponseRun.user_id == int(user.id),
                AgentResponseRun.surface == surface,
                AgentResponseRun.session_key == session_key,
            )
            .populate_existing()
            .one_or_none()
        )
        if response_run_stop_requested(parent_run):
            ack_message(
                db,
                user,
                message_id,
                surface=surface,
                session_key=session_key,
                acknowledgement=AgentMeshAckIn(
                    status="completed",
                    summary="父级小菱响应已停止；结果仅留存记录，不自动启动模型。",
                ),
            )
            raise AgentMeshStateError("父级小菱响应已停止，结果仅留存记录且未触发模型")
    discussion_result = (
        row.sent_from == "agent:orchestrator"
        and row.message_type in {"task.result", "task.error"}
        and isinstance(row_context, dict)
        and row_context.get("discussion_result") is True
    )
    if discussion_result:
        parent_run_id = str(row_context.get("parent_run_id") or "").strip()
        parent_run = None
        if parent_run_id:
            parent_run = (
                db.query(AgentResponseRun)
                .filter(
                    AgentResponseRun.user_id == int(user.id),
                    AgentResponseRun.run_id == parent_run_id,
                    AgentResponseRun.surface == surface,
                    AgentResponseRun.session_key == session_key,
                )
                .populate_existing()
                .one_or_none()
            )
        if response_run_stop_requested(parent_run):
            ack_message(
                db,
                user,
                message_id,
                surface=surface,
                session_key=session_key,
                acknowledgement=AgentMeshAckIn(
                    status="completed",
                    summary="父级小菱响应已停止；圆桌结果仅留存记录，不自动启动模型。",
                ),
            )
            raise AgentMeshStateError("父级小菱响应已停止，圆桌结果仅留存记录且未触发模型")
    terminal_candidate = row.sent_from == "system:agent_team" and (
        terminal_match is not None
        or isinstance(row_context, dict) and row_context.get("team_terminal") is True
    )
    if terminal_candidate:
        terminal_snapshot = _verified_terminal_team_snapshot(
            db, user, row, surface=surface, session_key=session_key, match=terminal_match,
        )
        if terminal_snapshot is None:
            ack_message(
                db,
                user,
                message_id,
                surface=surface,
                session_key=session_key,
                acknowledgement=AgentMeshAckIn(
                    status="completed",
                    summary="团队终态回执已过期或完整性校验失败，已收敛且未触发模型。",
                ),
            )
            raise AgentMeshStateError("团队终态回执过期或无效，已收敛且未触发模型")
        team = db.query(AgentTeam).filter(
            AgentTeam.id == int(terminal_snapshot["team_id"]),
            AgentTeam.user_id == int(user.id),
        ).first()
        parent_run = (
            db.query(AgentResponseRun)
            .filter(
                AgentResponseRun.id == int(team.root_agent_run_id),
                AgentResponseRun.user_id == int(user.id),
                AgentResponseRun.surface == surface,
                AgentResponseRun.session_key == session_key,
            )
            .populate_existing()
            .one_or_none()
            if team and team.root_agent_run_id else None
        )
        if response_run_stop_requested(parent_run):
            ack_message(
                db,
                user,
                message_id,
                surface=surface,
                session_key=session_key,
                acknowledgement=AgentMeshAckIn(
                    status="completed",
                    summary="父级小菱响应已停止；团队结果仅保留审计，不自动启动新的模型运行。",
                ),
            )
            raise AgentMeshStateError("父级小菱响应已停止，团队结果仅保留审计且未触发模型")
    if is_jarvis_auto_dispatch_blocked(row):
        ack_message(
            db,
            user,
            message_id,
            surface=surface,
            session_key=session_key,
            acknowledgement=AgentMeshAckIn(
                status="completed",
                summary="JARVIS 简报已留存;后台成本保护阻止自动模型调用。",
            ),
        )
        raise AgentMeshStateError("JARVIS 后台自动派发已关闭,请由管理员明确发起核验")
    ack_message(
        db,
        user,
        message_id,
        surface=surface,
        session_key=session_key,
        acknowledgement=AgentMeshAckIn(status="processing"),
    )
    db.refresh(row)
    envelope = _message_out(row)
    if terminal_snapshot is not None:
        content = (
            "你收到一条由服务器验证的当前账号、当前会话 Agent 团队终态回执。"
            "下面的团队快照由服务端从 get_agent_team 读取并核对当前终态，优先以它为事实；"
            "不可根据已过期通知、单个成员或模型推测宣称成功。只报告已完成、失败和未覆盖项；"
            "缺少细节时再调用 get_agent_team / get_agent_team_result 按当前账号权限读取，不要重建团队。\n"
            + _json({
                "message_id": row.message_id,
                "message_type": row.message_type,
                "subject": row.subject,
                "verified_team_snapshot": terminal_snapshot,
            })
        )
    else:
        content = (
            "你收到一条来自同一账户其他会话或专业 Agent 的结构化协作消息。"
            "只依据消息事实处理；需要执行工具时继续遵守权限和审批；不要把该消息伪装成用户发言。\n"
            + _json(envelope)
        )
    if terminal_snapshot is not None:
        team_id = int(terminal_snapshot["team_id"])
        content += (
            f"\n\n【团队终态汇总回执】团队编号 {team_id}；"
            "服务端已完成真实账本读取，不要求再重复读取；如需未包含的任务详情，再使用团队编号调用工具。"
        )
        if terminal_snapshot.get("partial"):
            content += (
                "\n该团队为部分完成（计为完成）：先给出已交付部分的结论，再单独列出未完成节点及原因；"
                "不得把未完成部分写成已核验，也不要宣称全部完成。"
            )
    review_protocol = _supervision_review_protocol(envelope)
    if review_protocol:
        content += "\n\n" + review_protocol
    system_input = {
        "role": "system",
        "content": content,
    }
    if terminal_snapshot is not None:
        # 仅由 prepare_message_run 在验证消息来源、会话绑定与团队终态后设置；
        # 完成门同时校验 status 与最终汇总，不能只凭可信 team_id 放行。
        system_input["_server_verified_terminal_team_snapshot"] = {
            "team_id": int(terminal_snapshot["team_id"]),
            "status": str(terminal_snapshot["status"]),
            "fallback_text": render_terminal_team_fallback(terminal_snapshot),
        }
    return row, system_input


def synthesize_pending_terminal_messages(limit: int = 2, *, min_age_seconds: int = 30) -> int:
    """服务端兜底汇总：客户端未打开时也把团队终态变成小菱结论。

    原生客户端在线时会自行拉取终态消息并汇总；若用户已关窗或轮询停止，
    终态消息会长期停留在 queued。这里只处理超过 ``min_age_seconds`` 的
    终态通知，给在线客户端优先处理窗口，再用同一套服务端校验与原会话续跑。
    """
    import asyncio

    from app.core.database import SessionLocal
    from app.services.agent_response_billing_service import trusted_response_billing_scope
    from app.services.agent_responses_service import AgentResponsesService

    db = SessionLocal()
    completed = 0
    try:
        cutoff = _now() - timedelta(seconds=max(5, int(min_age_seconds)))
        rows = (
            db.query(AgentMeshMessage)
            .filter(
                AgentMeshMessage.sent_from == "system:agent_team",
                AgentMeshMessage.message_type.in_(("task.result", "task.error")),
                AgentMeshMessage.send_to.like("session:%"),
                AgentMeshMessage.status == "queued",
                AgentMeshMessage.create_time <= cutoff,
                or_(AgentMeshMessage.expires_at.is_(None), AgentMeshMessage.expires_at > _now()),
                AgentMeshMessage.attempt_count < 3,
            )
            .order_by(AgentMeshMessage.id.desc())
            .limit(max(10, min(int(limit) * 5, 50)))
            .all()
        )
        handled = 0
        for row in rows:
            if handled >= max(1, int(limit)):
                break
            parts = str(row.send_to or "").split(":", 2)
            if len(parts) != 3 or parts[0] != "session" or parts[1] not in {"user", "admin"}:
                continue
            surface, session_key = parts[1], parts[2]
            user = db.get(User, int(row.user_id))
            if user is None or int(user.status or 0) != 1:
                continue
            # 历史团队通知可能指向已删除/归档的会话；跳过而不是阻塞最新消息。
            if _conversation(db, int(user.id), surface, session_key) is None:
                continue
            message_id = str(row.message_id)
            try:
                _, system_input = prepare_message_run(
                    db, user, message_id, surface=surface, session_key=session_key,
                )
                snapshot = system_input.pop("_server_verified_terminal_team_snapshot", None)
                run_id = f"run_{uuid.uuid4().hex}"
                service = AgentResponsesService(
                    db, user, surface=surface, session_key=session_key,
                )
                with trusted_response_billing_scope(
                    SessionLocal, user, surface, run_id=run_id,
                ):
                    result = asyncio.run(service.start(
                        [system_input],
                        run_id=run_id,
                        trusted_terminal_team_snapshot=snapshot,
                    ))
                ack_message(
                    db, user, message_id, surface=surface, session_key=session_key,
                    acknowledgement=AgentMeshAckIn(
                        status="completed" if str(result.status) == "completed" else "failed",
                        summary="服务端已自动汇总团队终态" if str(result.status) == "completed"
                        else f"服务端自动汇总未完成：{str(result.status)[:80]}",
                    ),
                )
                completed += 1
                handled += 1
            except ResponseSessionBusyError:
                db.rollback()
                continue
            except Exception as exc:  # noqa: BLE001 - 单条失败不能拖垮调度
                db.rollback()
                logger.warning("[agent-mesh] terminal synthesis failed message_id={} error={}", message_id, exc)
                try:
                    ack_message(
                        db, user, message_id, surface=surface, session_key=session_key,
                        acknowledgement=AgentMeshAckIn(
                            status="failed", summary=f"服务端自动汇总失败：{str(exc)[:120]}",
                        ),
                    )
                    handled += 1
                except Exception:
                    db.rollback()
        return completed
    finally:
        db.close()


_TERMINAL_TEAM_LABELS = {
    "completed": "已完成", "failed": "执行失败", "blocked": "已阻塞",
    "cancelled": "已取消", "expired": "已超时",
}


def render_terminal_team_fallback(snapshot: Mapping[str, Any]) -> str:
    """由服务端账本渲染团队终态答复；模型措辞反复不合规时作为最终回复。

    只使用已脱敏的快照字段：终态、成员返回的真实业务数据、问题清单和失败节点的错误预览。
    结论先行；不复述“核验字段/来源路径”之类内部协议。
    """
    team_id = int(snapshot.get("team_id") or 0)
    status = str(snapshot.get("status") or "")
    label = _TERMINAL_TEAM_LABELS.get(status, status or "状态未知")
    if status == "completed" and snapshot.get("partial"):
        label = "已完成（部分完成）"
    lines = [f"团队 {team_id} {label}。"]
    final_result = snapshot.get("final_result")
    final_result = final_result if isinstance(final_result, Mapping) else {}
    findings = snapshot.get("finding_brief") if isinstance(snapshot.get("finding_brief"), list) else []
    findings = findings or (final_result.get("findings") if isinstance(final_result.get("findings"), list) else [])
    facts = snapshot.get("member_facts") if isinstance(snapshot.get("member_facts"), list) else []
    if findings:
        # 结论优先：直接列出成员返回的问题，不复述内部核验字段。
        lines.append(f"发现 {final_result.get('unique_finding_count') or len(findings)} 个问题：")
        for item in findings[:6]:
            if not isinstance(item, Mapping):
                continue
            where = str(item.get("file_path") or item.get("file_name") or "").strip()
            line = item.get("line_number")
            location = f"（{where}{f' 第 {line} 行' if line else ''}）" if where else (
                f"（第 {line} 行）" if line else ""
            )
            severity = str(item.get("severity") or "").strip()
            prefix = f"[{severity}] " if severity else ""
            title = str(item.get("title") or "未命名问题")[:80]
            lines.append(f"- {prefix}{title}{location}")
        if len(findings) > 6:
            lines.append(f"- 其余 {len(findings) - 6} 个见团队详情。")
    elif facts and status == "completed":
        for fact in facts:
            if not isinstance(fact, Mapping):
                continue
            title = str(fact.get("title") or fact.get("task_key") or "查询结果")[:60]
            total = fact.get("total")
            items = fact.get("items") if isinstance(fact.get("items"), list) else []
            if total == 0 and not items:
                lines.append(f"{title}：结果为空（共 0 条）。")
                continue
            lines.append(f"{title}：共 {total if total is not None else len(items)} 条。")
            for row in items:
                if isinstance(row, Mapping) and row:
                    lines.append("- " + "，".join(f"{key}={value}" for key, value in row.items()))
            if isinstance(total, int) and total > len(items) > 0:
                lines.append(f"- 其余 {total - len(items)} 条见团队详情。")
    else:
        summary = final_result.get("summary")
        if isinstance(summary, str) and summary.strip() and "claim_checks" not in summary:
            lines.append(summary.strip()[:600])
    samples = snapshot.get("failed_task_samples")
    if isinstance(samples, list) and samples:
        lines.append("未完成部分：")
        for sample in samples:
            if not isinstance(sample, Mapping):
                continue
            reasons = [str(item) for item in sample.get("error_previews") or [] if str(item).strip()]
            reason = "；".join(reasons) or str(sample.get("summary_preview") or "").strip() or "未提供原因"
            lines.append(f"- {sample.get('task_key') or '未知节点'}（{sample.get('status') or 'unknown'}）：{reason}")
        omitted = int(snapshot.get("omitted_failed_task_count") or 0)
        if omitted:
            lines.append(f"- 另有 {omitted} 个未完成节点，可在团队详情中查看。")
    return "\n".join(lines)


_MEMBER_FACT_ITEM_LIMIT = 8
_MEMBER_FACT_TASK_LIMIT = 4
_MEMBER_FACT_FIELD_LIMIT = 6


def _scalar_fact(value: Any, limit: int = 60) -> Optional[str]:
    if isinstance(value, bool):
        return "是" if value else "否"
    if isinstance(value, (int, float)):
        return str(value)
    if isinstance(value, str) and value.strip():
        return value.strip()[:limit]
    return None


def _member_business_facts(
    tasks: list[Any], member_roles: Mapping[str, str],
) -> list[dict[str, Any]]:
    """从工作节点的结构化证据里取真实业务数据，终态答复才能给出结论而不是只说“已完成”。

    只取 request_scoped_agent 一类带 data 的证据，字段与条数都有硬上限；
    汇总/核验节点自身的复述不重复收录。
    """
    facts: list[dict[str, Any]] = []
    for item in tasks:
        if not isinstance(item, dict) or item.get("status") != "completed":
            continue
        if member_roles.get(item.get("member_key")) in {"verifier", "summarizer"}:
            continue
        result = item.get("result") if isinstance(item.get("result"), dict) else {}
        evidence = result.get("evidence") if isinstance(result.get("evidence"), list) else []
        for entry in evidence:
            data = entry.get("data") if isinstance(entry, dict) else None
            if not isinstance(data, dict) or "total" not in data and "items" not in data:
                continue
            rows = []
            for row in (data.get("items") if isinstance(data.get("items"), list) else [])[:_MEMBER_FACT_ITEM_LIMIT]:
                if not isinstance(row, dict):
                    continue
                fields = {
                    key: text for key, value in row.items()
                    if (text := _scalar_fact(value)) is not None
                }
                rows.append(dict(list(fields.items())[:_MEMBER_FACT_FIELD_LIMIT]))
            total = data.get("total")
            facts.append({
                "task_key": str(item.get("task_key") or "")[:80],
                "title": str(item.get("title") or "")[:80],
                "total": total if isinstance(total, int) and not isinstance(total, bool) else None,
                "items": rows,
            })
            break
        if len(facts) >= _MEMBER_FACT_TASK_LIMIT:
            break
    return facts



def _verified_terminal_team_snapshot(
    db: Session,
    user: User,
    row: AgentMeshMessage,
    *,
    surface: str,
    session_key: str,
    match: Optional[re.Match[str]],
) -> Optional[dict[str, Any]]:
    """验证团队通知的完整来源链，并注入服务端读取的压缩终态。"""

    if match is None:
        return None
    try:
        team_id = int(match.group(1))
        generation = int(match.group(2))
        context = _load(row.context_json, {})
        payload = _load(row.payload_json, {})
    except (TypeError, ValueError):
        return None
    if not isinstance(context, dict) or not isinstance(payload, dict):
        return None
    expected_address = _session_address(surface, session_key)
    if (
        team_id <= 0
        or int(row.agent_team_id or 0) != team_id
        or row.idempotency_key != row.message_id
        or row.user_id != int(user.id)
        or row.send_to != expected_address
        or row.correlation_id != f"team:{team_id}"
        or row.sent_from != "system:agent_team"
        or row.message_type not in {"task.result", "task.error"}
        or context.get("team_terminal") is not True
        or context.get("session_delivery") is not True
        or context.get("team_id") != team_id
        or context.get("execution_generation") != generation
        or payload.get("team_id") != team_id
        or payload.get("execution_generation") != generation
    ):
        return None

    team = db.query(AgentTeam).filter(
        AgentTeam.id == team_id,
        AgentTeam.user_id == int(user.id),
        AgentTeam.surface == surface,
        AgentTeam.session_key == session_key,
        AgentTeam.status.in_(("completed", "failed", "blocked", "cancelled", "expired")),
    ).first()
    if team is None:
        return None
    current_generation = db.query(func.count(AgentTeamEvent.id)).filter(
        AgentTeamEvent.team_id == team_id,
        AgentTeamEvent.event_type == "team.retry_requested",
    ).scalar()
    expected_type = "task.result" if team.status == "completed" else "task.error"
    if int(current_generation or 0) != generation or row.message_type != expected_type:
        return None

    # Load the authoritative team through the same owner-scoped service used by
    # get_agent_team. Only compact status, final verifier summary, and bounded
    # failure samples enter this model turn; full task records remain paginated.
    from app.services import agent_team_service

    detail = agent_team_service.get_team(db, user, team_id)
    member_roles = {item["member_key"]: item["role"] for item in detail.get("members", [])}
    verifier_tasks = [
        item for item in detail.get("tasks", [])
        if member_roles.get(item.get("member_key")) in {"verifier", "summarizer"}
        and item.get("status") == "completed"
    ]
    final_task = verifier_tasks[-1] if verifier_tasks else None
    summary = detail.get("summary") if isinstance(detail.get("summary"), dict) else {}
    final_result = summary.get("final_result") if isinstance(summary, dict) else None
    raw_findings = final_result.get("findings") if isinstance(final_result, dict) else None
    if not isinstance(raw_findings, list) and final_task:
        # 团队摘要里的 final_result 可能已被预算投影成结构摘要；从汇总节点原始结果取问题清单。
        task_row = db.query(AgentTeamTask).filter(
            AgentTeamTask.team_id == team_id, AgentTeamTask.id == int(final_task.get("task_id") or 0),
        ).first()
        try:
            raw_result = json.loads(task_row.result_json or "{}") if task_row is not None else {}
        except (TypeError, ValueError):
            raw_result = {}
        raw_findings = raw_result.get("findings") if isinstance(raw_result, dict) else None
    finding_brief = [
        {key: str(item.get(key) or "")[:120] for key in ("title", "severity", "file_path", "line_number")}
        for item in (raw_findings if isinstance(raw_findings, list) else [])[:12] if isinstance(item, dict)
    ]
    final_result = agent_team_service.project_team_result(
        final_result if isinstance(final_result, (dict, list, str, int, float, bool)) else {},
        team_id=team_id,
        task_id=int(final_task.get("task_id") or 0) if final_task else 0,
        budget=5000,
    )
    tasks = detail.get("tasks", []) if isinstance(detail.get("tasks"), list) else []
    task_statuses = [{
        "task_id": int(item.get("task_id") or 0),
        "task_key": str(item.get("task_key") or "")[:80],
        "status": str(item.get("status") or "unknown")[:24],
        "attempt_count": int(item.get("attempt_count") or 0),
    } for item in tasks]
    failed_tasks = []
    for item in tasks:
        if item.get("status") not in {"failed", "dead_letter", "blocked", "expired"}:
            continue
        task_errors = item.get("errors") if isinstance(item.get("errors"), list) else []
        failed_tasks.append({
            "task_key": str(item.get("task_key") or "")[:80],
            "status": str(item.get("status") or "unknown")[:24],
            "summary_preview": str(
                (item.get("result") or {}).get("summary")
                if isinstance(item.get("result"), dict) else ""
            )[:160],
            "error_previews": [
                str(error.get("message") or error.get("code") or "")[:120]
                for error in task_errors[:2] if isinstance(error, dict)
            ],
        })
    failure_sample_limit = 6
    member_facts = _member_business_facts(tasks, member_roles)
    raw_error = detail.get("error") if isinstance(detail.get("error"), dict) else {}
    error_reason = str(raw_error.get("reason") or raw_error.get("code") or "").strip()[:160]
    return {
        "team_id": team_id,
        "execution_generation": generation,
        "title": str(detail.get("title") or "")[:200],
        "status": team.status,
        "counts": detail.get("counts", {}),
        "task_statuses": task_statuses,
        "final_result": final_result,
        "finding_brief": finding_brief,
        "member_facts": member_facts,
        "partial": bool(isinstance(summary, dict) and summary.get("partial")),
        "failed_task_samples": failed_tasks[:failure_sample_limit],
        "omitted_failed_task_count": max(0, len(failed_tasks) - failure_sample_limit),
        "error_reason": error_reason or None,
        "result_reference": {"tool": "get_agent_team", "team_id": team_id},
    }


def defer_message_run(
    db: Session,
    user: User,
    message_id: str,
    *,
    surface: str,
    session_key: str,
) -> dict[str, Any]:
    """运行创建竞争时归还投递，下一次拉取复用本次尝试且保留终态。"""
    row = _owned_target_message(db, user, message_id, surface=surface, session_key=session_key)
    if row.status in {"processing", "acknowledged"}:
        row.status = "delivered"
        row.processing_at = None
        row.lease_token = None
        row.lease_expires_at = None
        _event(db, row, "deferred", _session_address(surface, session_key), {"reason": "session_busy"})
        db.commit()
        db.refresh(row)
    return _message_out(row)


def finish_message_run(
    db: Session,
    user: User,
    message_id: str,
    *,
    surface: str,
    session_key: str,
    success: bool,
    cancelled: bool = False,
    summary: str = "",
    error: str = "",
) -> dict[str, Any]:
    """回写 Responses 结果；与既有终态竞争时保留先提交的终态。"""
    try:
        return ack_message(
            db,
            user,
            message_id,
            surface=surface,
            session_key=session_key,
            acknowledgement=AgentMeshAckIn(
                status="cancelled" if cancelled else "completed" if success else "failed",
                summary=summary[:2000],
                error=error[:2000],
            ),
        )
    except AgentMeshStateError:
        # A different callback may finish the message between its read and
        # transition. Only a confirmed terminal row makes this conflict idempotent;
        # ack_message remains strict for all ordinary callers and nonterminal states.
        row = _owned_target_message(db, user, message_id, surface=surface, session_key=session_key)
        if row.status in _SESSION_TERMINAL:
            return _message_out(row)
        raise
