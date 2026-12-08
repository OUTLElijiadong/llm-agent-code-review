"""小菱协同群与多角色管理员协作服务。"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Any, Optional

from sqlalchemy import inspect, or_
from sqlalchemy.orm import Session

from app.core.exceptions import ForbiddenError, ValidationError
from app.core.server_time import iso_utc
from app.core.super_admin import SUPER_ADMIN_ROLE, SUPER_ADMIN_USERNAME, is_unique_super_admin
from app.models.agent_governance import ApprovalItem
from app.models.butler_council import ButlerCouncilMessage
from app.models.enterprise_org import Enterprise, EnterpriseMember
from app.models.rbac import Role, UserRole
from app.models.user import User
from app.services import approval_service, rbac_service

_VALID_MESSAGE_KINDS = frozenset({
    "chat",
    "approval_remind",
    "approval_created",
    "approval_decided",
    "auto_approved",
    "ops_notice",
})


@dataclass
class CouncilIdentity:
    user_id: int
    role_kind: str  # super_admin | platform_admin | enterprise_admin
    butler_key: str
    butler_name: str
    owner_name: str
    auto_approve_privilege: bool = False
    can_ops: bool = False
    can_decide_protected: bool = False
    enterprise_ids: list[int] = field(default_factory=list)
    enterprises: list[dict[str, Any]] = field(default_factory=list)


def _display_name(user: User) -> str:
    return (user.nickname or user.username or f"#{user.id}").strip()


def _safe_json_load(raw: Optional[str], fallback: Any) -> Any:
    if not raw:
        return fallback
    try:
        return json.loads(raw)
    except (TypeError, json.JSONDecodeError):
        return fallback


def _council_table_exists(db: Session) -> bool:
    try:
        bind = db.get_bind()
        if bind is None:
            return False
        return bool(inspect(bind).has_table("butler_council_message"))
    except Exception:
        return False


def resolve_council_identity(db: Session, user: Optional[User]) -> Optional[CouncilIdentity]:
    """解析当前账号在小菱协同群中的管家身份；非管理角色返回 None。"""
    if user is None or user.status != 1:
        return None
    owner_name = _display_name(user)
    if is_unique_super_admin(db, user):
        return CouncilIdentity(
            user_id=int(user.id),
            role_kind="super_admin",
            butler_key=f"butler:super:{int(user.id)}",
            butler_name="最高管理员 · 小菱",
            owner_name=owner_name,
            auto_approve_privilege=True,
            can_ops=True,
            can_decide_protected=True,
        )
    if rbac_service.is_admin_user(db, int(user.id)):
        return CouncilIdentity(
            user_id=int(user.id),
            role_kind="platform_admin",
            butler_key=f"butler:admin:{int(user.id)}",
            butler_name=f"平台管理员 · {owner_name}的小菱",
            owner_name=owner_name,
            auto_approve_privilege=False,
            can_ops=True,
            can_decide_protected=False,
        )
    ent_rows = (
        db.query(Enterprise, EnterpriseMember)
        .join(EnterpriseMember, EnterpriseMember.enterprise_id == Enterprise.id)
        .filter(
            EnterpriseMember.user_id == int(user.id),
            EnterpriseMember.status == "active",
            EnterpriseMember.role.in_(("owner", "admin")),
            Enterprise.status == "active",
        )
        .order_by(Enterprise.id.asc())
        .all()
    )
    if not ent_rows:
        return None
    ent_list = [
        {"id": int(ent.id), "name": ent.name, "role": member.role}
        for ent, member in ent_rows
    ]
    primary = ent_list[0]
    return CouncilIdentity(
        user_id=int(user.id),
        role_kind="enterprise_admin",
        butler_key=f"butler:ent:{int(user.id)}",
        butler_name=f"企业管理员 · {primary['name']}的小菱",
        owner_name=owner_name,
        auto_approve_privilege=False,
        can_ops=False,
        can_decide_protected=False,
        enterprise_ids=[item["id"] for item in ent_list],
        enterprises=ent_list,
    )


def require_council_identity(db: Session, user: Optional[User]) -> CouncilIdentity:
    identity = resolve_council_identity(db, user)
    if identity is None:
        raise ForbiddenError("仅平台超管、平台管理员与企业管理员的小菱可访问协同群", code=40300)
    return identity


def list_council_roster(db: Session, identity: CouncilIdentity) -> list[dict[str, Any]]:
    """列出对当前成员可见的小菱协同节点拓扑。"""
    nodes: list[dict[str, Any]] = []
    seen_keys: set[str] = set()

    super_user = (
        db.query(User)
        .filter(User.username == SUPER_ADMIN_USERNAME, User.role == SUPER_ADMIN_ROLE, User.status == 1)
        .first()
    )
    if super_user is not None:
        key = f"butler:super:{int(super_user.id)}"
        seen_keys.add(key)
        nodes.append({
            "butler_key": key,
            "butler_name": "最高管理员 · 小菱",
            "owner_name": _display_name(super_user),
            "role_kind": "super_admin",
            "enterprise_id": None,
            "enterprise_name": None,
            "auto_approve_privilege": True,
            "online": True,
        })

    # 平台管理员小菱
    admin_users = (
        db.query(User)
        .outerjoin(UserRole, UserRole.user_id == User.id)
        .outerjoin(Role, Role.id == UserRole.role_id)
        .filter(
            User.status == 1,
            or_(User.role == "admin", Role.code == "admin"),
        )
        .distinct()
        .order_by(User.id.asc())
        .limit(30)
        .all()
    )
    for u in admin_users:
        if super_user is not None and int(u.id) == int(super_user.id):
            continue
        key = f"butler:admin:{int(u.id)}"
        if key in seen_keys:
            continue
        seen_keys.add(key)
        owner = _display_name(u)
        nodes.append({
            "butler_key": key,
            "butler_name": f"平台管理员 · {owner}的小菱",
            "owner_name": owner,
            "role_kind": "platform_admin",
            "enterprise_id": None,
            "enterprise_name": None,
            "auto_approve_privilege": False,
            "online": True,
        })

    # 企业管理员/所有者小菱（企业管理员仅见本人所属企业及平台节点）
    ent_q = (
        db.query(EnterpriseMember, Enterprise, User)
        .join(Enterprise, Enterprise.id == EnterpriseMember.enterprise_id)
        .join(User, User.id == EnterpriseMember.user_id)
        .filter(
            EnterpriseMember.status == "active",
            EnterpriseMember.role.in_(("owner", "admin")),
            Enterprise.status == "active",
            User.status == 1,
        )
    )
    if identity.role_kind == "enterprise_admin":
        if identity.enterprise_ids:
            ent_q = ent_q.filter(Enterprise.id.in_(identity.enterprise_ids))
        else:
            ent_q = ent_q.filter(Enterprise.id == -1)

    for member, ent, u in ent_q.order_by(Enterprise.id.asc(), User.id.asc()).limit(40).all():
        key = f"butler:ent:{int(u.id)}"
        if key in seen_keys:
            continue
        seen_keys.add(key)
        nodes.append({
            "butler_key": key,
            "butler_name": f"企业管理员 · {ent.name}的小菱",
            "owner_name": _display_name(u),
            "role_kind": "enterprise_admin",
            "enterprise_id": int(ent.id),
            "enterprise_name": ent.name,
            "member_role": member.role,
            "auto_approve_privilege": False,
            "online": True,
        })

    return nodes


def _serialize_message(row: ButlerCouncilMessage) -> dict[str, Any]:
    return {
        "id": int(row.id),
        "sender_user_id": int(row.sender_user_id) if row.sender_user_id is not None else None,
        "sender_butler_key": row.sender_butler_key,
        "sender_butler_name": row.sender_butler_name,
        "sender_role_kind": row.sender_role_kind,
        "enterprise_id": int(row.enterprise_id) if row.enterprise_id is not None else None,
        "message_kind": row.message_kind,
        "content": row.content,
        "mentions": _safe_json_load(row.mentions_json, []),
        "approval_id": int(row.approval_id) if row.approval_id is not None else None,
        "meta": _safe_json_load(row.meta_json, {}),
        "create_time": iso_utc(row.create_time),
    }


def _serialize_approval(db: Session, actor: User, item: ApprovalItem) -> dict[str, Any]:
    return {
        "id": int(item.id),
        "title": item.title,
        "agent_code": item.agent_code or "",
        "action": item.action,
        "resource": item.resource,
        "risk_level": item.risk_level,
        "status": item.status,
        "decision": item.decision,
        "decision_reason": item.decision_reason or "",
        "group": approval_service.approval_group(db, actor, item),
        "requires_super_admin": approval_service.requires_super_admin(db, item),
        "create_time": iso_utc(item.create_time),
        "decided_at": iso_utc(item.decided_at) if item.decided_at else None,
    }


def _ops_summary(db: Session, identity: CouncilIdentity) -> dict[str, Any]:
    if identity.role_kind not in {"super_admin", "platform_admin"}:
        return {"available": False, "recent_executions": [], "capabilities": []}
    from app.models.admin_chat import OpsExecution
    from app.services import ops_service

    executions = []
    try:
        rows = db.query(OpsExecution).order_by(OpsExecution.id.desc()).limit(15).all()
        for row in rows:
            executions.append({
                "id": int(row.id),
                "request_id": row.request_id,
                "action": row.action,
                "risk_level": row.risk_level,
                "status": row.status,
                "duration_ms": row.duration_ms,
                "error": row.error or "",
                "started_at": iso_utc(row.started_at),
            })
    except Exception:
        executions = []

    capabilities = [
        {
            "action": action,
            "risk_level": risk,
            "read_only": action in ops_service.READ_ONLY_ACTIONS,
            "auto_allowed": action in ops_service.AUTO_ACTIONS,
            "super_admin_only": action not in ops_service.AUTO_ACTIONS,
        }
        for action, risk in ops_service.ACTION_RISKS.items()
        if action not in ops_service.INTERNAL_SECURITY_ACTIONS
    ]
    return {
        "available": True,
        "can_execute_ops": identity.role_kind == "super_admin",
        "recent_executions": executions,
        "capabilities": capabilities,
    }


def get_overview(db: Session, user: User, *, limit: int = 80) -> dict[str, Any]:
    """返回小菱协同群总览（在线小菱节点、聊天流、可见审批、自动通过记录及动态运维状态）。"""
    identity = require_council_identity(db, user)
    participants = list_council_roster(db, identity)

    messages: list[dict[str, Any]] = []
    if _council_table_exists(db):
        msg_q = db.query(ButlerCouncilMessage)
        if identity.role_kind == "enterprise_admin":
            if identity.enterprise_ids:
                msg_q = msg_q.filter(
                    or_(
                        ButlerCouncilMessage.enterprise_id.is_(None),
                        ButlerCouncilMessage.enterprise_id.in_(identity.enterprise_ids),
                    )
                )
            else:
                msg_q = msg_q.filter(ButlerCouncilMessage.enterprise_id.is_(None))
        rows = msg_q.order_by(ButlerCouncilMessage.id.desc()).limit(max(1, min(int(limit), 200))).all()
        messages = [_serialize_message(r) for r in reversed(rows)]

    pending_approvals: list[dict[str, Any]] = []
    recent_auto_approved: list[dict[str, Any]] = []
    if identity.role_kind in {"super_admin", "platform_admin"}:
        pending_items = approval_service.list_items(db, status="pending", limit=40, actor=user)
        pending_approvals = [_serialize_approval(db, user, row) for row in pending_items]
        auto_items = approval_service.list_items(db, status="auto_approved", limit=15, actor=user)
        recent_auto_approved = [_serialize_approval(db, user, row) for row in auto_items]
    else:
        # 企业管理员展示其名下可见的企业远程审批
        from app.models.enterprise_remote_approval import EnterpriseRemoteApproval
        try:
            if identity.enterprise_ids:
                ent_approvals = (
                    db.query(EnterpriseRemoteApproval)
                    .filter(
                        EnterpriseRemoteApproval.enterprise_id.in_(identity.enterprise_ids),
                        EnterpriseRemoteApproval.status == "pending",
                    )
                    .order_by(EnterpriseRemoteApproval.id.desc())
                    .limit(20)
                    .all()
                )
                for row in ent_approvals:
                    pending_approvals.append({
                        "id": int(row.id),
                        "title": getattr(row, "title", None) or f"企业审批 #{row.id}",
                        "agent_code": "enterprise_assistant",
                        "action": getattr(row, "action", "enterprise.approval"),
                        "resource": f"enterprise:{row.enterprise_id}",
                        "risk_level": "medium",
                        "status": row.status,
                        "decision": None,
                        "decision_reason": "",
                        "group": "enterprise_scoped",
                        "requires_super_admin": False,
                        "create_time": iso_utc(row.create_time),
                        "decided_at": None,
                    })
        except Exception:
            pending_approvals = []

    return {
        "me": {
            "user_id": identity.user_id,
            "role_kind": identity.role_kind,
            "butler_key": identity.butler_key,
            "butler_name": identity.butler_name,
            "owner_name": identity.owner_name,
            "auto_approve_privilege": identity.auto_approve_privilege,
            "can_ops": identity.can_ops,
            "can_decide_protected": identity.can_decide_protected,
            "enterprises": identity.enterprises,
        },
        "participants": participants,
        "messages": messages,
        "pending_approvals": pending_approvals,
        "recent_auto_approved": recent_auto_approved,
        "ops_summary": _ops_summary(db, identity),
    }


def send_message(
    db: Session,
    user: User,
    *,
    content: str,
    message_kind: str = "chat",
    mentions: Optional[list[str]] = None,
    approval_id: Optional[int] = None,
    enterprise_id: Optional[int] = None,
    meta: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    """在协同群中发言或发起审批提醒。"""
    identity = require_council_identity(db, user)
    clean_text = (content or "").strip()
    if not clean_text or len(clean_text) > 2000:
        raise ValidationError("消息内容不能为空且不超过 2000 字")
    kind = message_kind if message_kind in _VALID_MESSAGE_KINDS else "chat"
    scoped_enterprise: Optional[int] = None
    if enterprise_id is not None:
        if identity.role_kind == "enterprise_admin" and int(enterprise_id) not in identity.enterprise_ids:
            raise ForbiddenError("无权向其他企业发送协同消息", code=40300)
        scoped_enterprise = int(enterprise_id)
    elif identity.role_kind == "enterprise_admin" and identity.enterprise_ids:
        scoped_enterprise = identity.enterprise_ids[0]

    clean_mentions = [str(m).strip()[:80] for m in (mentions or []) if str(m).strip()][:12]
    row = ButlerCouncilMessage(
        sender_user_id=identity.user_id,
        sender_butler_key=identity.butler_key,
        sender_butler_name=identity.butler_name,
        sender_role_kind=identity.role_kind,
        enterprise_id=scoped_enterprise,
        message_kind=kind,
        content=clean_text,
        mentions_json=json.dumps(clean_mentions, ensure_ascii=False),
        approval_id=int(approval_id) if approval_id is not None else None,
        meta_json=json.dumps(meta or {}, ensure_ascii=False, default=str),
    )
    db.add(row)
    db.commit()
    db.refresh(row)
    return _serialize_message(row)


def nudge_pending_approvals(db: Session, user: User) -> dict[str, Any]:
    """统计当前待审批事项并在协同群发出可视化提醒通知。"""
    identity = require_council_identity(db, user)
    if identity.role_kind not in {"super_admin", "platform_admin"}:
        raise ForbiddenError("仅平台管理员或超管小菱可发起待审催办广播", code=40300)
    pending = approval_service.list_items(db, status="pending", limit=20, actor=user)
    if not pending:
        msg = send_message(
            db,
            user,
            content="当前平台审批队列已清空，暂无需要人工介入的待审批事项。",
            message_kind="approval_remind",
        )
        return {"pending_count": 0, "message": msg}

    preview_titles = "；".join(f"#{item.id} {item.title[:36]}" for item in pending[:3])
    suffix = " 等" if len(pending) > 3 else ""
    msg = send_message(
        db,
        user,
        content=f"小菱审批提醒：当前共有 {len(pending)} 项待处理审批（{preview_titles}{suffix}），请相关管理员及时确认。",
        message_kind="approval_remind",
        approval_id=int(pending[0].id),
        meta={"pending_ids": [int(i.id) for i in pending[:10]], "pending_count": len(pending)},
    )
    return {"pending_count": len(pending), "message": msg}


def decide_council_approval(
    db: Session,
    user: User,
    *,
    approval_id: int,
    approve: bool,
    note: str = "",
) -> dict[str, Any]:
    """在协同群内直接批复审批单（严格复用 approval_service.decide_item 的全部校验）。"""
    identity = require_council_identity(db, user)
    if identity.role_kind not in {"super_admin", "platform_admin"}:
        raise ForbiddenError("仅平台管理员可处置平台审批单", code=40300)
    decided = approval_service.decide_item(db, user, int(approval_id), approve=approve, note=note)
    receipt = send_message(
        db,
        user,
        content=(
            f"已{'批准' if approve else '驳回'}审批 #{decided.id}「{decided.title}」"
            + (f"（说明：{note.strip()}）" if note and note.strip() else "")
        ),
        message_kind="approval_decided",
        approval_id=int(decided.id),
        meta={"status": decided.status, "decision": decided.decision},
    )
    return {
        "approval": _serialize_approval(db, user, decided),
        "message": receipt,
    }


def notify_approval_event(
    db: Session,
    item: ApprovalItem,
    *,
    actor: Optional[User] = None,
    event_kind: str = "approval_created",
) -> None:
    """审批流转完成后，尽量向小菱协同群投递一条可视化通知（不影响主事务）。"""
    if not _council_table_exists(db):
        return
    try:
        identity = resolve_council_identity(db, actor) if actor is not None else None
        butler_key = identity.butler_key if identity else "butler:system"
        butler_name = identity.butler_name if identity else "系统审批管家 · 小菱"
        role_kind = identity.role_kind if identity else "system"
        if event_kind == "auto_approved":
            text = f"⚡ 超管特权自动通过审批 #{item.id}「{item.title}」"
        elif event_kind == "approval_decided":
            verdict = "批准" if item.decision == "allow" else "驳回"
            text = f"审批 #{item.id}「{item.title}」已由 {butler_name} {verdict}"
        else:
            text = f"新待审事项 #{item.id}「{item.title}」（风险：{item.risk_level}），请有权限的小菱协助复核提醒"
        row = ButlerCouncilMessage(
            sender_user_id=int(actor.id) if actor is not None else None,
            sender_butler_key=butler_key,
            sender_butler_name=butler_name,
            sender_role_kind=role_kind,
            enterprise_id=None,
            message_kind=event_kind if event_kind in _VALID_MESSAGE_KINDS else "approval_created",
            content=text[:1900],
            mentions_json="[]",
            approval_id=int(item.id),
            meta_json=json.dumps({
                "status": item.status,
                "action": item.action,
                "risk_level": item.risk_level,
            }, ensure_ascii=False),
        )
        db.add(row)
        db.commit()
    except Exception:
        try:
            db.rollback()
        except Exception:
            pass


def notify_ops_event(
    db: Session,
    *,
    actor: Optional[User],
    action: str,
    status: str,
    summary: str,
) -> None:
    """宿主机动态运维动作完成后，向小菱协同群广播一条执行回执。"""
    if not _council_table_exists(db):
        return
    try:
        identity = resolve_council_identity(db, actor) if actor is not None else None
        row = ButlerCouncilMessage(
            sender_user_id=int(actor.id) if actor is not None else None,
            sender_butler_key=identity.butler_key if identity else "butler:ops",
            sender_butler_name=identity.butler_name if identity else "运维总控 · 小菱",
            sender_role_kind=identity.role_kind if identity else "system",
            enterprise_id=None,
            message_kind="ops_notice",
            content=f"宿主机运维动作 `{action}` 执行结果：{status} · {summary}"[:1900],
            mentions_json="[]",
            approval_id=None,
            meta_json=json.dumps({"action": action, "status": status}, ensure_ascii=False),
        )
        db.add(row)
        db.commit()
    except Exception:
        try:
            db.rollback()
        except Exception:
            pass
