"""Agent 治理审批服务。"""

import json
import uuid
from datetime import datetime, timezone
from typing import Optional

from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.exceptions import ForbiddenError, NotFoundError, ValidationError
from app.core.super_admin import SERVER_OPS_PERMISSION_PREFIX, is_unique_super_admin
from app.models.agent_governance import ApprovalItem
from app.models.agent_mesh import AgentMeshMessage
from app.models.user import User
from app.services import audit_service

# 除核心生产数据删除/修改外，其余事项默认由小菱自动审批。


# 只有涉及核心生产数据/全局权限的动作才必须最高管理员确认；
# 个人知识、项目内容等普通数据修改由小菱自动审批并派审查子 Agent 复核。
_CORE_MUTATION_TOKENS = (
    "delete", "drop", "truncate", "purge", "restore", "rollback", "ops_execute",
    "server_ops", "production_config", "prod_config", "admin_execute_operation",
    "restart_service", "deploy.", "shell.", "database", "db_", "infrastructure",
    "host:", "system:", "user.set_role", "user.delete", "role.", "permission.",
    "agent_package.publish",
)

_SUPER_ADMIN_ACTION_PREFIXES = (
    "operations.",
    "server_ops:",
    "server_ops.",
    "shell.",
    "deploy.",
    "responses.admin_execute_operation",
    "responses.mcp_",
)
_SUPER_ADMIN_ACTIONS = {
    "ops_execute",
    "production_config.update",
    "prod_config.update",
    "restart_service",
}
_SUPER_ADMIN_RESOURCE_PREFIXES = (
    "server_ops:",
    "production:",
    "host:",
    "infrastructure:",
    "system:",
    "mcp:",
)
_SUPER_ADMIN_RESOURCES = {
    "production",
    "production_config",
    "infrastructure",
    "server",
    "host",
}


def _utcnow() -> datetime:
    """获取 UTC 当前时间。

    Returns:
        datetime: 带时区的 UTC 时间。
    """
    return datetime.now(timezone.utc)


def _request_payload(item: ApprovalItem) -> dict:
    """Return a safely parsed approval payload for sensitivity classification."""

    if not item.request_json:
        return {}
    if isinstance(item.request_json, dict):
        return item.request_json
    try:
        payload = json.loads(item.request_json)
    except (TypeError, json.JSONDecodeError):
        return {}
    return payload if isinstance(payload, dict) else {}


def _is_protected_operation(item: ApprovalItem) -> bool:
    """是否为需要最高管理员确认的删除/修改类操作。

    默认口径：只有删除核心生产数据或修改数据才升级给人；查询、扫描、
    状态读取等只读事项一律由小菱自动处理。
    """
    payload = _request_payload(item)
    parts = [item.action or "", item.resource or ""]
    for key in ("capability", "tool_code", "action", "operation"):
        value = payload.get(key)
        if isinstance(value, str):
            parts.append(value)
    arguments = payload.get("arguments")
    if isinstance(arguments, dict):
        for key in ("capability", "action", "operation"):
            value = arguments.get(key)
            if isinstance(value, str):
                parts.append(value)
    text = " ".join(parts).strip().lower()
    if not text:
        return True
    if any(token in text for token in _CORE_MUTATION_TOKENS):
        return True
    # 全局配置修改（如 llm.config.update）也属于核心数据变更。
    return "config" in text and any(token in text for token in ("update", "modify", "write", "set"))


def requires_super_admin(db: Session, item: ApprovalItem) -> bool:
    """仅数据删除/修改类审批需要最高管理员；其余默认自动审批。"""
    action = (item.action or "").strip().lower()
    if _is_protected_operation(item):
        return True
    if action != "responses.admin_execute_capability":
        return False

    arguments = _request_payload(item).get("arguments")
    if not isinstance(arguments, dict):
        return True
    capability = str(arguments.get("capability") or "")
    if not capability:
        return True
    from app.services.admin_capability_registry import CAPABILITY_BY_CODE

    spec = CAPABILITY_BY_CODE.get(capability)
    if spec is None:
        return True
    if (spec.permission or "").startswith(SERVER_OPS_PERMISSION_PREFIX):
        return True
    if capability not in {"jobs.run", "jobs.update"}:
        return spec.risk == "critical"

    params = arguments.get("params")
    if not isinstance(params, dict):
        return True
    try:
        job_id = int(params["job_id"])
    except (KeyError, TypeError, ValueError):
        return True
    from app.models.agent_governance import AgentJob
    from app.services import scheduler_service

    job = db.get(AgentJob, job_id)
    return job is None or scheduler_service.requires_super_admin(job.job_type)


def _responses_owner_id(item: ApprovalItem) -> Optional[int]:
    """Return the owner of a Responses approval, failing closed on malformed data."""

    if not (item.action or "").strip().lower().startswith("responses."):
        return None
    try:
        owner = _request_payload(item)["owner_user_id"]
        if isinstance(owner, bool) or not isinstance(owner, (int, str)):
            return -1
        owner_id = int(owner)
        return owner_id if owner_id > 0 else -1
    except (KeyError, TypeError, ValueError):
        return -1


def _can_access(db: Session, actor: Optional[User], item: ApprovalItem) -> bool:
    """私人会话归属独立于管理权限，超级管理员也必须是同一账号。"""
    if actor is None:
        return False
    owner_id = _responses_owner_id(item)
    if owner_id is not None and owner_id != actor.id:
        return False
    if item.action == "knowledge.activate":
        from app.models.agent_governance import AgentKnowledgeDoc
        from app.services.agent_knowledge_service import _document_access_clause

        doc_id = _request_payload(item).get("doc_id")
        if isinstance(doc_id, bool) or not isinstance(doc_id, (int, str)):
            return False
        try:
            doc_id = int(doc_id)
        except ValueError:
            return False
        if not db.query(AgentKnowledgeDoc.id).filter(
            AgentKnowledgeDoc.id == doc_id, _document_access_clause(actor.id)
        ).first():
            return False
    return is_unique_super_admin(db, actor) or not requires_super_admin(db, item)


def _dispatch_auto_review(db: Session, item: ApprovalItem, actor: Optional[User]) -> str:
    """小菱自动派遣 code_reviewer 子 Agent 复核非保护类审批。"""
    if not settings.approval_auto_review_enabled:
        return ""
    idempotency_key = f"approval-auto-review-{item.id}"
    existing = (
        db.query(AgentMeshMessage.id)
        .filter(AgentMeshMessage.idempotency_key == idempotency_key)
        .first()
    )
    if existing:
        return idempotency_key
    try:
        row = AgentMeshMessage(
            message_id=f"msg_{uuid.uuid4().hex}",
            user_id=int(actor.id) if actor is not None else 1,
            idempotency_key=idempotency_key,
            trace_id=f"trc_{uuid.uuid4().hex}",
            sent_from="agent:orchestrator",
            send_to="agent:code_reviewer",
            message_type="task.request",
            priority="normal",
            subject=f"自动复核审批 #{item.id}：{item.title[:120]}",
            payload_json=json.dumps({
                "approval_id": item.id,
                "action": item.action,
                "resource": item.resource,
                "risk_level": item.risk_level,
                "request": _request_payload(item),
                "purpose": "auto_review_non_protected_approval",
            }, ensure_ascii=False),
            context_json=json.dumps({"surface": "admin", "source": "approval_auto_review"}, ensure_ascii=False),
            artifacts_json="[]",
            errors_json="[]",
            status="queued",
            requires_ack=1,
            max_attempts=2,
        )
        db.add(row)
        db.flush()
        return row.message_id
    except Exception:  # noqa: BLE001 - 子 Agent 派发失败不阻断自动审批
        db.rollback()
        return ""


def create_or_auto_decide(
    db: Session,
    *,
    title: str,
    action: str,
    resource: str,
    risk_level: str,
    decision: str,
    reason: str,
    agent_code: str = "",
    request: Optional[dict] = None,
    actor: Optional[User] = None,
    copilot_request_id: str = "",
) -> ApprovalItem:
    """创建审批事项并按风险自动决策。

    Args:
        db: 数据库会话。
        title: 审批标题。
        action: 动作编码。
        resource: 资源编码。
        risk_level: 风险等级。
        decision: 策略决策。
        reason: 决策原因。
        agent_code: 关联 Agent 编码。
        request: 请求上下文。
        actor: 触发用户。

    Returns:
        ApprovalItem: 审批事项。
    """
    item = ApprovalItem(
        title=title,
        agent_code=agent_code or None,
        action=action,
        resource=resource,
        risk_level=risk_level,
        status="pending",
        decision=None,
        decision_reason=reason,
        request_json=json.dumps(request or {}, ensure_ascii=False),
        copilot_request_id=copilot_request_id or None,
    )
    needs_human = requires_super_admin(db, item)
    auto_approved = (
        settings.approval_auto_approve_enabled
        and not needs_human
        and decision in {"allow", "escalate"}
    )
    if auto_approved:
        item.status = "auto_approved"
        item.decision = "allow"
        item.decision_reason = "小菱自动审批：非核心生产数据删除/修改事项"
        item.decided_by = actor.id if actor else None
        item.decided_at = _utcnow()
        try:
            _apply_approval_side_effect(db, item)
        except Exception:  # noqa: BLE001 - 自动副作用失败则回落人工审批
            item.status = "pending"
            item.decision = None
            item.decided_by = None
            item.decided_at = None
            item.decision_reason = f"{reason}；自动副作用失败，转人工处理"
            auto_approved = False
    db.add(item)
    db.commit()
    db.refresh(item)
    review_message_id = ""
    if auto_approved and (decision == "escalate" or risk_level in {"high", "critical"}):
        review_message_id = _dispatch_auto_review(db, item, actor)
        if review_message_id and not item.decision_reason.endswith("已派审查子 Agent 复核"):
            item.decision_reason += "；已派审查子 Agent 复核"
            db.commit()
            db.refresh(item)
    audit_service.log(
        db,
        actor,
        "agent_approval",
        target_type="approval",
        target_id=item.id,
        detail=f"审批状态: {item.status}；自动复核消息={review_message_id or '无'}",
    )
    return item


def list_items(
    db: Session,
    status: str = "",
    limit: int = 100,
    *,
    actor: Optional[User] = None,
) -> list[ApprovalItem]:
    """查询审批事项列表。

    Args:
        db: 数据库会话。
        status: 可选状态过滤。
        limit: 最大返回条数。
        actor: 当前管理员；缺失或非唯一超级管理员时隐藏敏感审批。

    Returns:
        list[ApprovalItem]: 审批事项列表。
    """
    q = db.query(ApprovalItem)
    if status:
        q = q.filter(ApprovalItem.status == status)
    limit = max(0, min(limit, 1000))
    if limit == 0:
        return []
    # Applying SQL LIMIT before classification could hide older program-content
    # approvals when newer infrastructure approvals fill the page.
    rows: list[ApprovalItem] = []
    for item in q.order_by(ApprovalItem.id.desc()).yield_per(100):
        if _can_access(db, actor, item):
            rows.append(item)
            if len(rows) >= limit:
                break
    return rows


def decide_item(db: Session, admin: User, item_id: int, approve: bool, note: str = "") -> ApprovalItem:
    """人工审批或拒绝一个审批事项。

    Args:
        db: 数据库会话。
        admin: 管理员用户。
        item_id: 审批事项 ID。
        approve: True 表示通过，False 表示拒绝。
        note: 处理说明。

    Returns:
        ApprovalItem: 更新后的审批事项。

    Raises:
        NotFoundError: 审批事项不存在。
        ValidationError: 审批事项已终结。
    """
    item = db.query(ApprovalItem).filter(ApprovalItem.id == item_id).with_for_update().first()
    if not item:
        raise NotFoundError("审批事项不存在", code=40400)
    if not _can_access(db, admin, item):
        raise ForbiddenError("无权处理该审批；私人会话仅限本人，服务器操作仅限超级管理员", code=40322)
    if item.status in ("approved", "rejected", "auto_approved"):
        if item.action == "agent_package.publish" and (
            (approve and item.status == "approved") or (not approve and item.status == "rejected")
        ):
            return item
        raise ValidationError("审批事项已处理", code=40001)

    item.status = "approved" if approve else "rejected"
    item.decision = "allow" if approve else "deny"
    item.decision_reason = note or ("管理员审批通过" if approve else "管理员审批拒绝")
    item.decided_by = admin.id
    item.decided_at = _utcnow()
    try:
        if approve:
            _apply_approval_side_effect(db, item)
        elif item.action == "agent_package.publish":
            from app.services import agent_studio_service

            agent_studio_service.reject_for_approval(db, item)
        db.commit()
    except Exception:
        db.rollback()
        raise
    db.refresh(item)
    if approve and item.action == "agent_package.publish":
        from app.services.declarative_agent_runtime import publish_catalog_invalidation

        publish_catalog_invalidation("publish", item.agent_code or "")
    audit_service.log(
        db,
        admin,
        "agent_approval",
        target_type="approval",
        target_id=item.id,
        detail=f"审批状态: {item.status}",
    )
    return item


def bulk_decide(
    db: Session,
    admin: User,
    item_ids: list[int],
    *,
    approve: bool,
    note: str = "",
) -> dict:
    """最高管理员一键批量审批；单项失败不影响其余事项。"""
    if not is_unique_super_admin(db, admin):
        raise ForbiddenError("一键审批仅允许唯一超级管理员", code=40300)
    unique_ids = list(dict.fromkeys(int(value) for value in item_ids if int(value) > 0))[:200]
    if not unique_ids:
        raise ValidationError("请至少选择一个审批事项")
    succeeded: list[int] = []
    failed: list[dict] = []
    for item_id in unique_ids:
        try:
            decide_item(db, admin, item_id, approve=approve, note=note or "最高管理员一键审批")
            succeeded.append(item_id)
        except Exception as exc:  # noqa: BLE001 - 批量接口需要返回逐项结果
            db.rollback()
            failed.append({"item_id": item_id, "reason": str(exc)})
    return {
        "total": len(unique_ids),
        "succeeded": succeeded,
        "failed": failed,
        "decision": "approved" if approve else "rejected",
    }


def _apply_approval_side_effect(db: Session, item: ApprovalItem) -> None:
    """应用审批通过后的治理副作用。

    Args:
        db: 数据库会话。
        item: 审批事项。

    Returns:
        None。
    """
    payload = {}
    if item.request_json:
        try:
            payload = json.loads(item.request_json)
        except json.JSONDecodeError:
            payload = {}
    context = payload.get("context") if isinstance(payload.get("context"), dict) else payload
    if item.action == "agent_package.publish":
        from app.services import agent_studio_service

        agent_studio_service.publish_for_approval(db, item)
        return
    if item.action == "knowledge.activate":
        doc_id = payload.get("doc_id")
        if doc_id:
            from app.services import agent_knowledge_service

            agent_knowledge_service.activate_document(db, int(doc_id), user_id=item.decided_by, commit=False)
        return
    if item.action == "user.set_role":
        from app.services import user_service

        user_service.set_role(
            db,
            int(context["user_id"]),
            str(context["role"]),
            admin_id=int(item.decided_by or 0),
            commit=False,
        )
        return
    if item.action == "user.delete":
        from app.services import user_service

        user_service.delete_user(
            db,
            int(context["user_id"]),
            int(item.decided_by or 0),
            commit=False,
        )
        return
    if item.action == "agent.toggle":
        from app.services import agent_governance_service

        enable = bool(context["enable"])
        agent_governance_service.update_profile(
            db,
            str(context["agent_code"]),
            {"is_enabled": 1 if enable else 0, "status": "idle" if enable else "disabled"},
            commit=False,
        )
