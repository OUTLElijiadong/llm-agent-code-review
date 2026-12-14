"""Agent 治理审批服务。"""

import hashlib
import json
import uuid
from datetime import datetime, timezone
from typing import Optional

from loguru import logger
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
)

# 生产用户数据（账号、角色权限、钱包/权益）的写操作必须人工确认；
# 项目、知识、巡检等普通业务数据仍由小菱自动审批并派审查子 Agent。
_PRODUCTION_USER_DATA_TOKENS = (
    "user.", "users.", "rbac.", "membership.", "member.",
    "billing.admin.", "billing.entitlement", "billing.wallet", "entitlement.", "wallet.",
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


DATA_CLASS_PROD_USER = "prod_user_data"
DATA_CLASS_CORE_DELETE = "core_prod_delete"
DATA_CLASS_SERVER_OPS = "server_ops"
DATA_CLASS_OTHER = "other"
DATA_CLASS_OTHER_MANUAL = "other_manual"
DATA_CLASS_UNKNOWN = "unknown"

_PROTECTED_DATA_CLASSES = {
    DATA_CLASS_PROD_USER,
    DATA_CLASS_CORE_DELETE,
    DATA_CLASS_SERVER_OPS,
    DATA_CLASS_OTHER_MANUAL,
    DATA_CLASS_UNKNOWN,
}

_PROD_USER_DATA_PREFIXES = (
    "user.", "users.", "rbac.", "membership.", "member.",
    "billing.admin.", "billing.entitlement", "billing.wallet",
    "entitlement.", "wallet.", "account.",
)
_CORE_PROD_PREFIXES = (
    "production.delete", "production.purge", "production.truncate",
    "database.", "db.", "backup.", "restore.", "rollback.",
    "agent_releases.rollback", "core_prod",
)
_SERVER_OPS_PREFIXES = (
    "server_ops", "ops_execute", "admin_execute_operation", "shell.",
    "deploy.", "restart_service", "infrastructure", "host:", "system:",
    "secops.", "autoloop.",
)
_OTHER_PREFIXES = (
    "project.", "knowledge.", "agent.", "agent_package.", "agent_releases.", "review.",
    "report.", "issue.", "forum.", "feedback.", "beta_codes.",
    "responses.", "policy.", "policies.", "llm.config", "embedding.config",
    "mcp.", "sandbox.", "report_templates.", "jobs.", "observability.",
    "rewards.", "evolution.", "skills.", "tools.", "audit.", "ai_logs.", "overview.", "governance.", "users.list",
)
_RESPONSE_TOOL_CLASSES = {
    # 删除/账号/角色/密码/权限：生产用户数据删除或修改，人工。
    "admin_delete_user": DATA_CLASS_PROD_USER,
    "admin_delete_users": DATA_CLASS_PROD_USER,
    "admin_set_user_role": DATA_CLASS_PROD_USER,
    "change_own_password": DATA_CLASS_PROD_USER,
    # 服务器运维与外部目标：人工。
    "admin_execute_operation": DATA_CLASS_SERVER_OPS,
    "admin_execute_capability": DATA_CLASS_SERVER_OPS,
    "start_pentest_engagement": DATA_CLASS_SERVER_OPS,
    "create_pentest_engagement": DATA_CLASS_SERVER_OPS,
    # 普通项目删除保持人工，等待可恢复软删。
    "delete_project": DATA_CLASS_OTHER_MANUAL,
    # 未知/任意用户能力调用 fail closed。
    # 其余明确非生产用户数据的写操作或只读操作：自动。
    "create_project": DATA_CLASS_OTHER,
    "update_project": DATA_CLASS_OTHER,
    "queue_remote_project_import": DATA_CLASS_OTHER,
    "import_remote_project": DATA_CLASS_OTHER,
    "start_review": DATA_CLASS_OTHER,
    "review_code": DATA_CLASS_OTHER,
    "save_knowledge_note": DATA_CLASS_OTHER,
    "start_roundtable_discussion": DATA_CLASS_OTHER,
    "control_roundtable_discussion": DATA_CLASS_OTHER,
    "create_agent_team": DATA_CLASS_OTHER,
    "cancel_agent_team": DATA_CLASS_OTHER,
    "cancel_agent_team_task": DATA_CLASS_OTHER,
    "retry_agent_team": DATA_CLASS_OTHER,
    "admin_toggle_agent": DATA_CLASS_OTHER,
    "admin_decide_agent_release": DATA_CLASS_OTHER,
    "trigger_evolution": DATA_CLASS_OTHER,
    "invoke_published_agent": DATA_CLASS_OTHER,
    "send_message": DATA_CLASS_OTHER,
    "admin_governance_overview": DATA_CLASS_OTHER,
    "admin_list_agent_release_approvals": DATA_CLASS_OTHER,
    "admin_list_agents": DATA_CLASS_OTHER,
    "admin_list_approvals": DATA_CLASS_OTHER,
    "admin_list_roles": DATA_CLASS_OTHER,
    "admin_list_users": DATA_CLASS_OTHER,
    "admin_system_status": DATA_CLASS_OTHER,
    "analyze_project": DATA_CLASS_OTHER,
    "audit_security_for_file": DATA_CLASS_OTHER,
    "audit_security_for_project": DATA_CLASS_OTHER,
    "audit_security_for_task": DATA_CLASS_OTHER,
    "close_sandbox": DATA_CLASS_OTHER,
    "dashboard_summary": DATA_CLASS_OTHER,
    "deploy_project_sandbox": DATA_CLASS_OTHER,
    "detect_language": DATA_CLASS_OTHER,
    "extend_sandbox": DATA_CLASS_OTHER,
    "generate_ai_prompt_for_issue": DATA_CLASS_OTHER,
    "generate_ai_prompt_for_project": DATA_CLASS_OTHER,
    "generate_ai_prompt_for_task": DATA_CLASS_OTHER,
    "get_agent_team": DATA_CLASS_OTHER,
    "get_pentest_status": DATA_CLASS_OTHER,
    "get_project_detail": DATA_CLASS_OTHER,
    "list_agent_skills": DATA_CLASS_OTHER,
    "list_agents": DATA_CLASS_OTHER,
    "list_code_files": DATA_CLASS_OTHER,
    "list_projects": DATA_CLASS_OTHER,
    "list_reports": DATA_CLASS_OTHER,
    "list_review_issues": DATA_CLASS_OTHER,
    "list_review_tasks": DATA_CLASS_OTHER,
    "list_rules": DATA_CLASS_OTHER,
    "recall_knowledge": DATA_CLASS_OTHER,
    "run_full_project_validation": DATA_CLASS_OTHER,
    "run_project_tests": DATA_CLASS_OTHER,
    "search_published_agents": DATA_CLASS_OTHER,
}

_OTHER_MANUAL_ACTIONS = {
    # 普通项目删除尚未证明可恢复，先保留人工门；等软删校验上线后再改 other。
    "project.delete",
    "responses.delete_project",
}


def _approval_text(item: ApprovalItem) -> str:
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
    return " ".join(parts).strip().lower()


_CAPABILITY_DESTRUCTIVE_VERBS = ("delete", "remove", "purge", "drop", "wipe", "reset")


_READ_CAPABILITY_VERBS = ("list", "get", "describe", "search", "recall")
_SENSITIVE_CAPABILITY_TOKENS = ("allowlist", "whitelist", "permission", "grant", "budget", "role", "wallet", "entitlement")


def _is_read_capability(capability: str) -> bool:
    value = (capability or "").strip().lower()
    if not value or any(verb in value for verb in _CAPABILITY_DESTRUCTIVE_VERBS):
        return False
    last_segment = value.rsplit(".", 1)[-1]
    return any(last_segment == verb or last_segment.startswith(f"{verb}_") for verb in _READ_CAPABILITY_VERBS)


def _capability_data_class(capability: str, default: str) -> str:
    value = (capability or "").strip().lower()
    if not value:
        return DATA_CLASS_UNKNOWN
    if any(verb in value for verb in _CAPABILITY_DESTRUCTIVE_VERBS):
        return DATA_CLASS_OTHER_MANUAL
    if _is_read_capability(value):
        return DATA_CLASS_OTHER
    if any(token in value for token in _PROD_USER_DATA_PREFIXES):
        return DATA_CLASS_PROD_USER
    if any(token in value for token in _CORE_PROD_PREFIXES):
        return DATA_CLASS_CORE_DELETE
    if any(token in value for token in _SERVER_OPS_PREFIXES):
        return DATA_CLASS_SERVER_OPS
    if any(token in value for token in _SENSITIVE_CAPABILITY_TOKENS):
        return DATA_CLASS_OTHER_MANUAL
    if any(action in value for action in _OTHER_MANUAL_ACTIONS):
        return DATA_CLASS_OTHER_MANUAL
    if any(token in value for token in _OTHER_PREFIXES):
        return DATA_CLASS_OTHER
    return default


def approval_data_class(item: ApprovalItem) -> str:
    """Explicit data classification; unknown actions fail closed to human review."""
    text = _approval_text(item)
    if not text:
        return DATA_CLASS_UNKNOWN
    action = (item.action or "").strip().lower()
    if action.startswith("responses."):
        tool = action[len("responses."):]
        if tool in {"admin_execute_capability", "user_execute_capability"}:
            payload = _request_payload(item)
            arguments = payload.get("arguments")
            capability = ""
            if isinstance(arguments, dict):
                capability = str(arguments.get("capability") or "").strip().lower()
            if capability in {"jobs.run", "jobs.update"}:
                return DATA_CLASS_OTHER
            if tool == "user_execute_capability":
                from app.services.user_capability_registry import CAPABILITY_BY_CODE as USER_CAPABILITIES
                if capability not in USER_CAPABILITIES:
                    return DATA_CLASS_UNKNOWN
                # 用户能力：只读/普通业务自动；删除/用户数据仍人工。
                return _capability_data_class(capability, DATA_CLASS_OTHER)
            return _capability_data_class(capability, DATA_CLASS_SERVER_OPS)
        if tool in _RESPONSE_TOOL_CLASSES:
            return _RESPONSE_TOOL_CLASSES[tool]
        return DATA_CLASS_UNKNOWN
    if any(token in text for token in _PROD_USER_DATA_PREFIXES):
        return DATA_CLASS_PROD_USER
    if any(token in text for token in _CORE_PROD_PREFIXES):
        return DATA_CLASS_CORE_DELETE
    if any(token in text for token in _SERVER_OPS_PREFIXES):
        return DATA_CLASS_SERVER_OPS
    if any(action in text for action in _OTHER_MANUAL_ACTIONS):
        return DATA_CLASS_OTHER_MANUAL
    if any(token in text for token in _OTHER_PREFIXES):
        return DATA_CLASS_OTHER
    return DATA_CLASS_UNKNOWN


def _is_protected_operation(item: ApprovalItem) -> bool:
    """Only explicit protected data classes and unknown actions require a human."""
    return approval_data_class(item) in _PROTECTED_DATA_CLASSES


def requires_super_admin(db: Session, item: ApprovalItem) -> bool:
    """仅数据删除/修改类审批需要最高管理员；其余默认自动审批。"""
    action = (item.action or "").strip().lower()
    data_class = approval_data_class(item)
    if data_class == DATA_CLASS_UNKNOWN:
        logger.warning(
            "[approval] unclassified action={} resource={} approval_id={} -> human",
            item.action, item.resource, item.id,
        )
        return True
    if data_class in _PROTECTED_DATA_CLASSES:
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


def session_resume_required_item_ids(db: Session, items: list[ApprovalItem]) -> set[int]:
    """Return approval IDs bound to persisted Responses runs with one query."""
    run_to_item_ids: dict[str, set[int]] = {}
    for item in items:
        if not (item.action or "").strip().lower().startswith("responses."):
            continue
        payload = _request_payload(item)
        candidate_run_ids = {str(payload.get("run_id") or "").strip()}
        if (item.resource or "").startswith("response_run:"):
            candidate_run_ids.add(item.resource.removeprefix("response_run:").strip())
        for run_id in candidate_run_ids - {""}:
            run_to_item_ids.setdefault(run_id, set()).add(item.id)
    if not run_to_item_ids:
        return set()

    from app.models.agent_response_run import AgentResponseRun

    persisted_run_ids = {
        run_id for (run_id,) in db.query(AgentResponseRun.run_id)
        .filter(AgentResponseRun.run_id.in_(run_to_item_ids))
        .all()
    }
    return {
        item_id
        for run_id in persisted_run_ids
        for item_id in run_to_item_ids[run_id]
    }


def source_traces_for_actor(
    db: Session,
    actor: User,
    items: list[ApprovalItem],
) -> dict[int, dict[str, Optional[str]]]:
    """Return verified Responses source links with one owner-scoped run query."""
    candidates: dict[int, tuple[ApprovalItem, str, str, str]] = {}
    run_ids: set[str] = set()
    results: dict[int, dict[str, Optional[str]]] = {}
    for item in items:
        if not (item.action or "").strip().lower().startswith("responses."):
            continue
        payload = _request_payload(item)
        raw_run_id = payload.get("run_id")
        raw_call_id = payload.get("call_id")
        raw_tool_name = payload.get("tool")
        run_id = raw_run_id.strip() if isinstance(raw_run_id, str) else ""
        call_id = raw_call_id.strip() if isinstance(raw_call_id, str) else ""
        tool_name = raw_tool_name.strip() if isinstance(raw_tool_name, str) else ""
        resource = str(item.resource or "")
        expected_request_id = hashlib.sha256(f"responses:{run_id}:{call_id}".encode("utf-8")).hexdigest()
        if (
            _responses_owner_id(item) != int(actor.id)
            or not run_id
            or len(run_id) > 80
            or not call_id
            or len(call_id) > 160
            or not tool_name
            or len(tool_name) > 120
            or item.action != f"responses.{tool_name}"
            or resource != f"response_run:{run_id}"
            or item.copilot_request_id != expected_request_id
        ):
            results[item.id] = {"source_trace_status": "unavailable"}
            continue
        candidates[item.id] = (item, run_id, call_id, tool_name)
        run_ids.add(run_id)

    if not run_ids:
        return results

    from app.models.agent_response_run import AgentResponseRun

    runs = {
        str(run.run_id): run
        for run in db.query(AgentResponseRun).filter(
            AgentResponseRun.run_id.in_(run_ids),
            AgentResponseRun.user_id == int(actor.id),
            AgentResponseRun.surface == "admin",
        ).all()
    }
    for item_id, (item, run_id, call_id, tool_name) in candidates.items():
        payload = _request_payload(item)
        run = runs.get(run_id)
        try:
            checkpoint = json.loads(run.checkpoint_json or "{}") if run is not None else {}
        except (TypeError, json.JSONDecodeError):
            checkpoint = {}
        if not isinstance(checkpoint, dict):
            checkpoint = {}
        pending = checkpoint.get("pending")
        pending = pending if isinstance(pending, dict) else {}
        call = pending.get("call") if isinstance(pending.get("call"), dict) else {}
        call_arguments = call.get("arguments")
        request_arguments = payload.get("arguments")
        if isinstance(call_arguments, dict) and isinstance(request_arguments, dict):
            # Reuse the exact persistence normalizer used when _approval stores the
            # request. Raw checkpoint arguments can contain secrets or values that
            # are intentionally replaced by an audit fingerprint.
            from app.services.agent_responses_service import _persisted_tool_arguments

            persisted_arguments = _persisted_tool_arguments(tool_name, call_arguments)
            try:
                arguments_match = json.dumps(
                    request_arguments, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False,
                ) == json.dumps(
                    persisted_arguments, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False,
                )
            except (TypeError, ValueError):
                arguments_match = False
        else:
            arguments_match = False
        if (
            run is None
            or not str(run.session_key or "").strip()
            or run.status != "waiting_approval"
            or str(checkpoint.get("run_id") or "") != run_id
            or checkpoint.get("status") != "waiting_approval"
            or pending.get("kind") != "approval"
            or str(pending.get("approval_id") or "") != str(item_id)
            or str(call.get("call_id") or "") != call_id
            or str(call.get("name") or "") != tool_name
            or not arguments_match
        ):
            results[item_id] = {"source_trace_status": "unavailable"}
            continue
        results[item_id] = {
            "source_trace_status": "verified",
            "source_run_id": str(run.run_id),
            "source_session_id": str(run.session_key),
            "source_tool_name": tool_name,
        }
    return results


def requires_session_resume(db: Session, item: ApprovalItem) -> bool:
    """Check whether a Responses approval is bound to a persisted chat run."""
    return item.id in session_resume_required_item_ids(db, [item])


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
    super_admin_auto = (
        actor is not None
        and is_unique_super_admin(db, actor)
        and decision in {"allow", "escalate"}
        and (action or "").strip().lower() != "responses.change_own_password"
    )
    auto_approved = (
        settings.approval_auto_approve_enabled
        and (not needs_human or super_admin_auto)
        and decision in {"allow", "escalate"}
    )
    if auto_approved:
        item.status = "auto_approved"
        item.decision = "allow"
        item.decision_reason = (
            "最高管理员审批自动通过（已记录审计账本）"
            if super_admin_auto
            else "小菱自动审批：非核心生产数据删除/修改事项"
        )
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
    # 除「删除核心生产数据 / 修改数据」两类由最高管理员确认外，其余自动通过
    # 事项一律再派审查子 Agent 复核，避免自动化成为无人复核的黑盒。
    if auto_approved and not super_admin_auto:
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
    from app.services import butler_council_service

    if auto_approved and super_admin_auto:
        butler_council_service.notify_approval_event(db, item, actor=actor, event_kind="auto_approved")
    elif not auto_approved:
        butler_council_service.notify_approval_event(db, item, actor=actor, event_kind="approval_created")
    return item


APPROVAL_GROUP_ACTIONABLE = "actionable"
APPROVAL_GROUP_SESSION = "needs_session"
APPROVAL_GROUP_PROTECTED = "protected"
APPROVAL_GROUP_HIDDEN = "hidden"


def expire_stale_pending(db: Session, *, days: int = 7) -> int:
    """Reject pending approvals older than the cutoff; never auto-approve them."""
    cutoff = _utcnow().replace(tzinfo=None) - __import__("datetime").timedelta(days=max(1, int(days)))
    rows = (
        db.query(ApprovalItem)
        .filter(ApprovalItem.status == "pending", ApprovalItem.create_time < cutoff)
        .all()
    )
    for item in rows:
        item.status = "rejected"
        item.decision = "deny"
        item.decision_reason = f"超过 {days} 天未处理，系统自动过期；未执行任何操作"
        item.decided_at = _utcnow()
    if rows:
        db.commit()
        audit_service.log(
            db, None, "approval_stale_expiry", target_type="approval",
            target_id=None, detail=f"超过 {days} 天未处理自动拒绝 {len(rows)} 条；未执行任何操作",
        )
    return len(rows)


def approval_group(db: Session, actor: Optional[User], item: ApprovalItem) -> str:
    """Classify one approval for one-click grouping without changing its decision rules."""
    if actor is None or not _can_access(db, actor, item):
        return APPROVAL_GROUP_HIDDEN
    action = (item.action or "").strip().lower()
    if action.startswith("responses.") and requires_session_resume(db, item):
        return APPROVAL_GROUP_SESSION
    if requires_super_admin(db, item):
        return APPROVAL_GROUP_PROTECTED
    return APPROVAL_GROUP_ACTIONABLE


def list_items(
    db: Session,
    status: str = "",
    limit: int = 1000,
    *,
    actor: Optional[User] = None,
    exclude_actions: tuple[str, ...] = (),
) -> list[ApprovalItem]:
    """查询审批事项列表。

    Args:
        db: 数据库会话。
        status: 可选状态过滤。
        limit: 最大返回条数。
        actor: 当前管理员；缺失或非唯一超级管理员时隐藏敏感审批。
        exclude_actions: 由专用审批工作流处理、应从通用审批列表中排除的动作。

    Returns:
        list[ApprovalItem]: 审批事项列表。
    """
    q = db.query(ApprovalItem)
    if status:
        q = q.filter(ApprovalItem.status == status)
    if exclude_actions:
        q = q.filter(~ApprovalItem.action.in_(exclude_actions))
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


def count_items(
    db: Session,
    status: str = "",
    *,
    actor: Optional[User] = None,
    exclude_actions: tuple[str, ...] = (),
) -> int:
    """Count items visible to the same actor and filters as ``list_items``."""
    q = db.query(ApprovalItem)
    if status:
        q = q.filter(ApprovalItem.status == status)
    if exclude_actions:
        q = q.filter(~ApprovalItem.action.in_(exclude_actions))
    return sum(1 for item in q.yield_per(100) if _can_access(db, actor, item))


def decide_item(
    db: Session,
    admin: User,
    item_id: int,
    approve: bool,
    note: str = "",
    *,
    expected_action: Optional[str] = None,
    notify_council: bool = True,
) -> ApprovalItem:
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
    if expected_action is not None:
        if item.action != expected_action:
            raise ForbiddenError("该接口只能处理对应类型的审批事项", code=40300)
    if item.action == "agent_package.publish":
        from app.services import agent_studio_service
        from app.services.rbac_service import is_admin_user

        if not is_admin_user(db, admin.id):
            raise ForbiddenError("仅管理员可处理 Agent 发布审批", code=40300)
        agent_studio_service.assert_release_approval_target(db, item)
        request = agent_studio_service._load(item.request_json, {})
        if int(request.get("owner_id") or 0) == int(admin.id):
            raise ForbiddenError("Agent 发布审批必须由非申请人管理员处理", code=40300)
    if not _can_access(db, admin, item):
        raise ForbiddenError("无权处理该审批；私人会话仅限本人，服务器操作仅限超级管理员", code=40322)
    action = (item.action or "").strip().lower()
    if action.startswith("responses.") and requires_session_resume(db, item):
        raise ValidationError(
            "这是绑定小菱原会话的工具审批，请回到该会话批准或驳回；通用审批中心不能续跑会话",
            code=40001,
        )
    # Dedicated workflows retain their own ownership and approval rules.
    if (
        (item.risk_level or "").strip().lower() in {"high", "critical"}
        and not action.startswith("responses.")
        and action not in {"agent_package.publish", "knowledge.activate", "sandbox.remote_target.test"}
        and not is_unique_super_admin(db, admin)
    ):
        raise ForbiddenError("高风险业务审批仅限平台超级管理员处理", code=40322)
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
    if notify_council:
        from app.services import butler_council_service

        butler_council_service.notify_approval_event(db, item, actor=admin, event_kind="approval_decided")
    return item


def bulk_decide(
    db: Session,
    admin: User,
    item_ids: list[int],
    *,
    approve: bool,
    note: str = "",
    scope: str = APPROVAL_GROUP_ACTIONABLE,
) -> dict:
    """管理员一键批量审批；按分组跳过不可批项，单项失败不影响其余事项。"""
    from app.services.rbac_service import is_admin_user

    if not is_admin_user(db, int(admin.id)):
        raise ForbiddenError("一键审批仅允许管理员", code=40300)
    unique_ids = list(dict.fromkeys(int(value) for value in item_ids if int(value) > 0))
    if not unique_ids:
        raise ValidationError("请至少选择一个审批事项")
    if len(unique_ids) > 200:
        raise ValidationError("单次批量最多 200 项，请分批提交")
    if scope not in {APPROVAL_GROUP_ACTIONABLE, APPROVAL_GROUP_PROTECTED}:
        raise ValidationError("批量审批分组无效")
    if scope == APPROVAL_GROUP_PROTECTED and not is_unique_super_admin(db, admin):
        raise ForbiddenError("保护类审批整组确认仅允许唯一超级管理员", code=40300)
    succeeded: list[int] = []
    failed: list[dict] = []
    skipped: list[dict] = []
    for item_id in unique_ids:
        try:
            item = db.get(ApprovalItem, item_id)
            if item is None:
                skipped.append({"item_id": item_id, "group": "missing", "reason": "审批事项不存在"})
                continue
            group = approval_group(db, admin, item)
            if group != scope:
                skipped.append({
                    "item_id": item_id,
                    "group": group,
                    "reason": {
                        APPROVAL_GROUP_SESSION: "需回到小菱原会话处理",
                        APPROVAL_GROUP_PROTECTED: "需唯一超级管理员处理",
                        APPROVAL_GROUP_ACTIONABLE: "非当前分组",
                        APPROVAL_GROUP_HIDDEN: "无权处理或已不可见",
                    }.get(group, "非当前分组"),
                })
                continue
            decide_item(db, admin, item_id, approve=approve, note=note or "管理员一键审批")
            succeeded.append(item_id)
        except Exception as exc:  # noqa: BLE001 - 批量接口需要返回逐项结果
            db.rollback()
            failed.append({"item_id": item_id, "reason": str(exc)})
    return {
        "total": len(unique_ids),
        "succeeded": succeeded,
        "failed": failed,
        "skipped": skipped,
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
