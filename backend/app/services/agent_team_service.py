"""小菱动态子 Agent 团队状态机、工作图和持久化队列服务。"""

from __future__ import annotations

import hashlib
import json
import re
import secrets
import uuid
from collections import Counter
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from typing import Any, Iterable, Mapping, Optional

from sqlalchemy import JSON, LargeBinary, String, and_, case, cast, func, literal, or_, type_coerce, update
from sqlalchemy import inspect as sa_inspect
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.agents.contracts import CONTRACTS
from app.core.config import settings
from app.core.observability import observe_event
from app.core.server_time import iso_utc
from app.models.agent_mesh import AgentMeshMessage, AgentMeshMessageEvent
from app.models.agent_response_run import AgentResponseRun, response_run_stop_requested
from app.models.agent_team import AgentTeam, AgentTeamEvent, AgentTeamMember, AgentTeamTask
from app.models.custom_agent import CustomAgent, CustomAgentRelease, CustomAgentVersion
from app.models.project_source_revision import ProjectSourceRevision
from app.models.user import User
from app.schemas.agent_team import AgentTeamCreateIn, AgentTeamSteeringIn, TemporaryAgentDefinition
from app.services import audit_service, static_review_plan
from app.services.agent_team_projection import project_team_result
from app.services.ai_usage_context import current_attribution, model_attribution, run_attribution


class AgentTeamError(ValueError):
    """团队业务错误基类。"""


class AgentTeamValidationError(AgentTeamError):
    """请求或工作图无效。"""


class AgentTeamNotFoundError(AgentTeamError):
    """团队不属于当前账户或不存在。"""


class AgentTeamAccessError(AgentTeamError):
    """团队访问越权。"""


class AgentTeamStateError(AgentTeamError):
    """团队状态不允许当前操作。"""


class AgentTeamLeaseError(AgentTeamError):
    """租约不存在或已经失效。"""


_TERMINAL_TEAM = frozenset({"completed", "failed", "blocked", "cancelled", "expired"})
# 请求消息的投递终态：dead_letter 只描述投递，不回写成任务业务状态。
_REQUEST_TERMINAL_STATUSES = frozenset({"completed", "failed", "blocked", "cancelled", "expired", "dead_letter"})
_TERMINAL_TASK = frozenset({"completed", "failed", "blocked", "cancelled", "dead_letter", "expired"})
_TEAM_GOVERNED_RUNTIME_CODES = frozenset({"sandbox_deployer", "test_verifier", "operations", "site_operator"})
MAX_CUSTOM_TEAM_CODE_CHARS = 12_000
MAX_DEPENDENCY_CONTEXT_BYTES = 32_000  # 与企业团队既有前序上下文预算保持一致。
_DEPENDENCY_CONTEXT_TRUNCATION_MARKER = "…[前序上下文按 UTF-8 字节上限截断]"


def _json_size_bytes(value: Any) -> int:
    return len(_json(value).encode("utf-8"))


def _shrink_dependency_value(value: Any) -> Any:
    """缩减一个 JSON 值；保留前部信息，字符串只在 UTF-8 字符边界截断。"""

    if isinstance(value, str):
        raw = value.encode("utf-8")
        keep = len(raw) // 2
        prefix = raw[:keep].decode("utf-8", errors="ignore")
        return prefix + _DEPENDENCY_CONTEXT_TRUNCATION_MARKER
    if isinstance(value, list):
        if len(value) > 1:
            del value[(len(value) + 1) // 2 :]
            return value
        if value:
            before = _json_size_bytes(value[0])
            value[0] = _shrink_dependency_value(value[0])
            if _json_size_bytes(value[0]) >= before:
                value.clear()
            return value
        return value
    if isinstance(value, dict):
        if not value:
            return value
        key = max(value, key=lambda item: _json_size_bytes(value[item]))
        before = _json_size_bytes(value[key])
        value[key] = _shrink_dependency_value(value[key])
        if _json_size_bytes(value[key]) >= before:
            del value[key]
        return value
    return value


def _limit_dependency_context_bytes(context: dict[str, Any]) -> dict[str, Any]:
    """给注入下游 Agent 的完整前序上下文设置严格 UTF-8 JSON 字节上限。"""

    if _json_size_bytes(context) <= MAX_DEPENDENCY_CONTEXT_BYTES:
        return context

    bounded = json.loads(_json(context))
    for entry in bounded.values():
        if isinstance(entry, dict):
            entry["context_truncated"] = True

    while _json_size_bytes(bounded) > MAX_DEPENDENCY_CONTEXT_BYTES:
        candidates = []
        for task_key, entry in bounded.items():
            if not isinstance(entry, dict):
                continue
            for field, value in entry.items():
                if field in {"status", "verified_review_task_id", "context_truncated"}:
                    continue
                size = _json_size_bytes(value)
                if size:
                    candidates.append((size, task_key, field))
        if not candidates:
            # 任务键和状态本身有界（任务最多 100 个，键最多 80 字符），不会触及此兜底。
            break
        _, task_key, field = max(candidates)
        entry = bounded[task_key]
        before = _json_size_bytes(entry[field])
        entry[field] = _shrink_dependency_value(entry[field])
        if _json_size_bytes(entry[field]) >= before:
            del entry[field]

    if _json_size_bytes(bounded) > MAX_DEPENDENCY_CONTEXT_BYTES:
        raise AgentTeamValidationError("前序任务上下文元数据超过平台字节上限")
    return bounded


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _json(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), default=str)


def _unjson(value: Any, default: Any) -> Any:
    if isinstance(value, (dict, list)):
        return value
    try:
        loaded = json.loads(value or "")
        return loaded
    except (TypeError, ValueError, json.JSONDecodeError):
        return default


def _public(value: Any) -> Any:
    """复用 Responses 公开事件的有界脱敏，避免团队详情暴露密钥或完整内部提示词。"""

    try:
        from app.services.agent_responses_service import redact_agent_event_value

        return redact_agent_event_value(value)
    except Exception:  # pragma: no cover - 脱敏器不可用时也必须 fail-closed
        sensitive_key = re.compile(
            r"(?i)(api[_-]?key|authorization|access[_-]?token|refresh[_-]?token|password|secret|private[_-]?key)"
        )
        sensitive_text = re.compile(r"(?i)(bearer\s+|sk-|ak-|token\s*[:=]\s*)[^\s,;]+")

        def fallback(item: Any, *, key: str = "", depth: int = 0) -> Any:
            if sensitive_key.search(key):
                return "[REDACTED]"
            if depth >= 5:
                return "[TRUNCATED]"
            if isinstance(item, dict):
                return {
                    str(child_key): fallback(child, key=str(child_key), depth=depth + 1)
                    for child_key, child in list(item.items())[:50]
                }
            if isinstance(item, list):
                return [fallback(child, depth=depth + 1) for child in item[:20]]
            if isinstance(item, str):
                return sensitive_text.sub("[REDACTED]", item)[:500]
            return item

        return fallback(value)


def _task_counts_from_status_totals(totals: dict[str, int]) -> dict[str, int]:
    return {
        "total": sum(totals.values()),
        "completed": totals.get("completed", 0),
        "running": totals.get("running", 0),
        "queued": totals.get("queued", 0) + totals.get("waiting_dependency", 0),
        "failed": sum(totals.get(status, 0) for status in ("failed", "dead_letter", "expired")),
        "blocked": totals.get("blocked", 0),
    }


def _task_counts(tasks: list[AgentTeamTask]) -> dict[str, int]:
    return _task_counts_from_status_totals(dict(Counter(item.status for item in tasks)))


def _validate_safe_input(value: Any, *, key: str = "", depth: int = 0) -> None:
    """拒绝把宿主机路径或过深对象直接交给子 Agent。"""

    if depth > 6:
        raise AgentTeamValidationError("任务 input 嵌套层级不能超过 6")
    lowered = key.lower()
    if lowered in {"path", "file_path", "source_path", "host_path", "absolute_path"}:
        raise AgentTeamValidationError("任务 input 不得携带宿主机路径，请改用 source_revision_id 或产物引用")
    if isinstance(value, dict):
        for child_key, child_value in value.items():
            _validate_safe_input(child_value, key=str(child_key), depth=depth + 1)
        return
    if isinstance(value, list):
        for child_value in value[:100]:
            _validate_safe_input(child_value, key=key, depth=depth + 1)
        return
    if isinstance(value, str):
        stripped = value.strip()
        if stripped.startswith(("/Users/", "/home/", "/root/", "/var/", "/tmp/", "file://")):
            raise AgentTeamValidationError("任务 input 不得携带宿主机路径，请改用 source_revision_id 或产物引用")


def _dependency_context(db: Session, team: AgentTeam, task: AgentTeamTask) -> dict[str, Any]:
    """把同账户前置结果完整脱敏后交给内部执行器；公开预览另行裁剪。"""

    from app.models.review_task import ReviewTask
    from app.services.agent_responses_service import redact_agent_model_context_value
    from app.services.agent_team_summary import dependency_coverage_summary, dependency_finding_summary

    wanted = {str(item) for item in _unjson(task.dependency_keys_json, [])}
    if not wanted:
        return {}
    rows = db.query(AgentTeamTask).filter(AgentTeamTask.team_id == team.id).all()
    by_key = {row.task_key: row for row in rows if row.task_key in wanted}
    reviews = {}
    if by_key and getattr(team, "user_id", None) is not None:
        reviews = {
            int(review.agent_team_task_id): review
            for review in db.query(ReviewTask).filter(
                ReviewTask.agent_team_id == team.id,
                ReviewTask.agent_team_task_id.in_([row.id for row in by_key.values()]),
                ReviewTask.user_id == team.user_id,
            ).all()
        }
    context = {}
    for key in sorted(by_key):
        row = by_key[key]
        raw_result = _unjson(row.result_json, {})
        entry = {
            "status": row.status,
            "result": redact_agent_model_context_value(raw_result),
            "finding_summary": dependency_finding_summary(raw_result, redact=_public),
            "coverage_summary": dependency_coverage_summary(raw_result),
            "artifacts": redact_agent_model_context_value(_unjson(row.artifacts_json, [])),
            "errors": redact_agent_model_context_value(_unjson(row.errors_json, [])),
        }
        review = reviews.get(int(row.id))
        artifacts = raw_result.get("artifacts") if isinstance(raw_result, dict) else None
        if (review is not None and row.status == "completed" and isinstance(raw_result, dict)
                and raw_result.get("task_id") == review.id
                and raw_result.get("project_id") == review.project_id
                and isinstance(artifacts, list)
                and any(isinstance(item, dict) and item.get("type") == "review_task"
                        and item.get("task_id") == review.id for item in artifacts)):
            # 正式 ReviewTask 的库记录、归属和结果标记同时吻合才允许生成审查链接。
            entry["verified_review_task_id"] = int(review.id)
        context[key] = entry
    return _limit_dependency_context_bytes(context)


def _ensure_session(db: Session, team_user: User, *, surface: str, session_key: str, title: str) -> None:
    """确保团队结果有合法的同账户会话收件箱。"""

    from app.models.agent_mesh import AgentMeshConversation

    row = (
        db.query(AgentMeshConversation)
        .filter(
            AgentMeshConversation.user_id == int(team_user.id),
            AgentMeshConversation.surface == surface,
            AgentMeshConversation.session_key == session_key,
        )
        .first()
    )
    if row is None:
        row = AgentMeshConversation(
            user_id=int(team_user.id),
            surface=surface,
            session_key=session_key,
            title=title.strip() or "新对话",
            status="active",
            last_seen_at=_now(),
        )
        db.add(row)
    elif row.status != "active":
        raise AgentTeamAccessError("团队所属会话已归档，不能继续调度")
    row.last_seen_at = _now()
    db.flush()


def _is_admin(db: Session, user: User) -> bool:
    from app.services.rbac_service import is_admin_user

    if not isinstance(user, User):  # 轻量协议测试替身；生产请求始终是 ORM User。
        return str(getattr(user, "role", "")) in {"admin", "super_admin"}
    return bool(is_admin_user(db, int(user.id)))


def _assert_surface(db: Session, user: User, surface: str) -> None:
    if surface not in {"user", "admin"}:
        raise AgentTeamValidationError("surface 只能是 user 或 admin")
    if surface == "admin" and not _is_admin(db, user):
        raise AgentTeamAccessError("普通账户不能创建管理端团队")


def temporary_definition_checksum(definition: dict[str, Any]) -> str:
    canonical = json.dumps(definition, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def resolve_temporary_member(
    db: Session, user: User, address: str, message: dict[str, Any],
) -> tuple[str, dict[str, Any]]:
    """临时地址仅在当前账户有效租约内解析，永不信任消息里的定义副本。"""
    context = message.get("context") if isinstance(message.get("context"), dict) else {}
    if int(message.get("user_id") or 0) != int(user.id) or int(user.status or 0) != 1:
        raise AgentTeamAccessError("临时成员账户不匹配或已停用")
    from app.core.permission_codes import PermissionCode
    from app.services.rbac_service import check_permission

    if not check_permission(db, int(user.id), PermissionCode.AGENT_CHAT):
        raise AgentTeamAccessError("当前账户没有 agent:chat 权限")
    team, _task, member = require_active_task_lease(
        db, team_id=int(context.get("team_id") or 0),
        task_id=int(context.get("agent_team_task_id") or 0),
        owner_user_id=int(user.id), lease_token=str(context.get("lease_token") or ""),
    )
    _assert_surface(db, user, team.surface)
    if (member.kind != "temporary" or member.address != address
            or int(member.id) != int(context.get("member_id") or 0)):
        raise AgentTeamAccessError("临时成员与持久化任务不匹配")
    snapshot = _unjson(member.capabilities_json, {})
    definition = TemporaryAgentDefinition.model_validate(snapshot.get("temporary_definition")).model_dump()
    if not secrets.compare_digest(
        temporary_definition_checksum(definition), str(snapshot.get("definition_checksum") or ""),
    ):
        raise AgentTeamValidationError("临时成员定义校验失败")
    return member.display_name, definition


def _validate_target(db: Session, user: User, address: str) -> tuple[str, Optional[int], Optional[int], dict[str, Any]]:
    """校验目标必须是可执行内置 Handler 或已发布自定义 Agent。"""

    from app.services.agent_mesh_dispatcher import dispatch_state

    state = dispatch_state(address)
    if address.startswith("agent:"):
        code = address.split(":", 1)[1]
        if code not in CONTRACTS:
            raise AgentTeamValidationError(f"目标 Agent {code} 不存在")
        team_governed = state == "approval_required" and code in _TEAM_GOVERNED_RUNTIME_CODES
        if state != "executable" and not team_governed:
            raise AgentTeamValidationError(f"目标 Agent {code} 当前状态为 {state}，不能作为团队成员")
        return (
            "runtime",
            None,
            None,
            {
                "dispatch_state": "team_governed" if team_governed else state,
                "code": code,
                "requires_project_scope": team_governed,
            },
        )
    if address.startswith("custom:"):
        code = address.split(":", 1)[1]
        row = (
            db.query(CustomAgent)
            .filter(CustomAgent.code == code, CustomAgent.is_enabled == 1, CustomAgent.status == "published")
            .first()
        )
        if row is None or state != "executable":
            raise AgentTeamValidationError(f"已发布 Agent {code} 不存在或不可执行")
        version_id = int(row.current_published_version_id or 0) or None
        version = (
            db.query(CustomAgentVersion)
            .filter(
                CustomAgentVersion.id == version_id,
                CustomAgentVersion.agent_id == row.id,
                CustomAgentVersion.status == "published",
            )
            .first()
            if version_id
            else None
        )
        release = (
            db.query(CustomAgentRelease)
            .filter(
                CustomAgentRelease.agent_id == row.id,
                CustomAgentRelease.agent_version_id == version_id,
                CustomAgentRelease.status == "published",
            )
            .order_by(CustomAgentRelease.id.desc())
            .first()
            if version_id
            else None
        )
        if version is None or release is None:
            raise AgentTeamValidationError(f"已发布 Agent {code} 缺少有效版本快照")
        if not _is_admin(db, user):
            from app.core.permission_codes import PermissionCode
            from app.services.rbac_service import check_permission

            if not check_permission(db, int(user.id), PermissionCode.CUSTOM_AGENT_INVOKE):
                raise AgentTeamAccessError("当前账户没有调用已发布自定义 Agent 的权限")
        return (
            "custom",
            int(row.id),
            version_id,
            {
                "dispatch_state": state,
                "code": code,
                "release_id": int(release.id),
                "package_checksum": release.package_checksum,
                "template_checksum": version.checksum,
            },
        )
    raise AgentTeamValidationError("成员目标只能使用 agent:<code> 或 custom:<code>")


def _topological_order(task_inputs: Iterable[Any]) -> list[str]:
    rows = list(task_inputs)
    keys = [str(item.task_key) for item in rows]
    key_set = set(keys)
    if len(keys) != len(key_set):
        raise AgentTeamValidationError("任务 task_key 不能重复")
    indegree = {key: 0 for key in keys}
    outgoing: dict[str, list[str]] = {key: [] for key in keys}
    for item in rows:
        for dependency in item.depends_on:
            if dependency not in key_set:
                raise AgentTeamValidationError(f"任务 {item.task_key} 依赖不存在: {dependency}")
            if dependency == item.task_key:
                raise AgentTeamValidationError("任务依赖图存在环")
            indegree[item.task_key] += 1
            outgoing[dependency].append(item.task_key)
    queue = [key for key in keys if indegree[key] == 0]
    ordered: list[str] = []
    while queue:
        current = queue.pop(0)
        ordered.append(current)
        for child in outgoing[current]:
            indegree[child] -= 1
            if indegree[child] == 0:
                queue.append(child)
    if len(ordered) != len(keys):
        raise AgentTeamValidationError("任务依赖图存在环")
    return ordered


def _has_parallel_worker_tasks(payload: AgentTeamCreateIn) -> bool:
    """判断 DAG 中是否存在可同时就绪的两个 worker 任务。"""

    member_roles = {item.member_key: item.role for item in payload.members}
    tasks_by_key = {item.task_key: item for item in payload.tasks}
    ancestors: dict[str, set[str]] = {}
    for task_key in _topological_order(payload.tasks):
        task = tasks_by_key[task_key]
        task_ancestors: set[str] = set()
        for dependency in task.depends_on:
            task_ancestors.add(dependency)
            task_ancestors.update(ancestors[dependency])
        ancestors[task_key] = task_ancestors

    worker_keys = [
        item.task_key for item in payload.tasks if member_roles.get(item.member_key) == "worker"
    ]
    for index, task_key in enumerate(worker_keys):
        for other_key in worker_keys[index + 1 :]:
            if other_key not in ancestors[task_key] and task_key not in ancestors[other_key]:
                return True
    return False


def _validate_verification_coverage(payload: AgentTeamCreateIn) -> None:
    """工作图的每个终点都必须是验证或汇总节点。

    有限 DAG 中每个工作节点都会到达某个终点，因此这个约束能防止
    任何工作结果绕过 verifier/summarizer 就被团队宣告完成。
    """

    member_roles = {item.member_key: item.role for item in payload.members}
    outgoing = {item.task_key: [] for item in payload.tasks}
    for item in payload.tasks:
        for dependency in item.depends_on:
            outgoing[dependency].append(item.task_key)
    uncovered = [
        item.task_key
        for item in payload.tasks
        if not outgoing[item.task_key] and member_roles.get(item.member_key) not in {"verifier", "summarizer"}
    ]
    if uncovered:
        raise AgentTeamValidationError(f"最终 verifier/summarizer 必须覆盖所有工作结果，未覆盖: {', '.join(uncovered)}")


_READONLY_TEAM_MARKERS = (
    "只读",
    "只核对",
    "仅核对",
    "严禁运行新测试",
    "不得触发任何测试",
    "不执行新测试",
    "read_only",
    "read-only",
)


def _payload_is_readonly(payload: AgentTeamCreateIn) -> bool:
    """按团队目标和任务说明判定整支团队是否为只读验收。"""
    texts = [payload.objective or ""]
    texts.extend(item.instructions or "" for item in payload.tasks)
    joined = "\n".join(texts)
    return any(marker in joined for marker in _READONLY_TEAM_MARKERS)


_TEAM_TASK_CONTRACTS: dict[str, dict[str, Any]] = {
    "review_orchestrator": {
        "default_operation": "list",
        "readonly_operation": None,
        "allowed_operations": frozenset({"list", "get", "issues", "run_review", "start_roundtable"}),
    },
    "test_verifier": {
        "default_operation": "run_project_tests",
        "readonly_operation": "inspect_existing_results",
        "allowed_operations": frozenset({
            "run_project_tests",
            "run_full_project_validation",
            "inspect_existing_results",
        }),
    },
    "project_analyzer": {
        "default_operation": "inspect_project",
        "readonly_operation": "inspect_project",
        "allowed_operations": frozenset({"inspect_project"}),
    },
    # 团队内项目管理只读；list_projects/search 等别名统一归一为 list，避免被当作写操作拒绝。
    "project_manager": {
        "default_operation": "list",
        "readonly_operation": None,
        "allowed_operations": frozenset({"list", "get"}),
    },
    "code_file_manager": {
        "default_operation": "list",
        "readonly_operation": "list",
        "allowed_operations": frozenset({"list"}),
    },
    "dashboard": {
        "default_operation": "summary",
        "readonly_operation": None,
        "allowed_operations": frozenset({"summary", "risk_distribution", "score_trend"}),
    },
    # security_sentinel 不需要 operation,不声明默认值也不改写输入。
    "security_sentinel": {
        "default_operation": None,
        "readonly_operation": None,
        "allowed_operations": frozenset(),
    },
}


def _normalize_task_inputs(payload: AgentTeamCreateIn) -> AgentTeamCreateIn:
    """按通用契约表纠正团队任务的 operation。

    - 缺失 operation:补 default_operation;
    - 只读团队且 Agent 声明 readonly_operation:强制替换;
    - 非只读团队且 operation 不在 allowed_operations:回退 default_operation。
    security_sentinel 不声明 operation 契约,输入保持原样。
    """
    readonly = _payload_is_readonly(payload)
    member_by_key = {item.member_key: item for item in payload.members}
    for task in payload.tasks:
        member = member_by_key.get(task.member_key)
        if member is None or not member.address.startswith("agent:"):
            continue
        code = member.address.split(":", 1)[1]
        contract = _TEAM_TASK_CONTRACTS.get(code)
        if contract is None:
            continue
        data = dict(task.input or {})
        default_operation = contract.get("default_operation")
        readonly_operation = contract.get("readonly_operation")
        allowed_operations = contract.get("allowed_operations") or frozenset()
        operation = data.get("operation")

        if operation is None and default_operation is not None:
            data["operation"] = default_operation
            operation = default_operation

        if readonly and readonly_operation is not None:
            data["operation"] = readonly_operation
        elif operation is not None and allowed_operations and operation not in allowed_operations:
            data["operation"] = default_operation
        task.input = data
    return payload


def validate_task_member_references(payload: Any) -> None:
    """在风险复核和工作图索引前拒绝引用缺失团队成员的任务。"""

    members = payload.get("members") if isinstance(payload, Mapping) else getattr(payload, "members", None)
    tasks = payload.get("tasks") if isinstance(payload, Mapping) else getattr(payload, "tasks", None)
    member_keys = {
        str(item.get("member_key") or "") if isinstance(item, Mapping) else str(getattr(item, "member_key", "") or "")
        for item in (members or [])
    }
    for item in tasks or []:
        if isinstance(item, Mapping):
            task_key = str(item.get("task_key") or "")
            member_key = str(item.get("member_key") or "")
        else:
            task_key = str(getattr(item, "task_key", "") or "")
            member_key = str(getattr(item, "member_key", "") or "")
        if member_key not in member_keys:
            raise AgentTeamValidationError(f"任务 {task_key} 引用不存在成员 {member_key}")


def _strip_untrusted_team_metadata(payload: AgentTeamCreateIn) -> AgentTeamCreateIn:
    """客户端不得伪造仅由服务端签发的团队租约与重试策略。"""

    from app.services.agent_supervisor_service import UNTRUSTED_AUTHORIZATION_KEYS

    for task in payload.tasks:
        data = dict(task.input or {})
        data.pop("_execution_strategy", None)
        data.pop("_agent_team", None)
        # 远程目标授权只来自服务端查到的已批准委托；模型写进 input 的授权布尔值和确认凭证一律不入库。
        for key in UNTRUSTED_AUTHORIZATION_KEYS:
            data.pop(key, None)
        task.input = data
    return payload


def _normalize_readonly_task_inputs(payload: AgentTeamCreateIn) -> AgentTeamCreateIn:
    """只读团队任务输入规范化的兼容入口,非只读团队保持原行为不变。"""
    if not _payload_is_readonly(payload):
        return payload
    return _normalize_task_inputs(payload)


def _normalize_verification_graph(payload: AgentTeamCreateIn) -> AgentTeamCreateIn:
    """为模型偶发遗漏的汇总节点补齐一个确定性的 reporter 终点。"""

    members = list(payload.members)
    tasks = list(payload.tasks)
    member_roles = {item.member_key: item.role for item in members}
    verification_members = [
        item.member_key for item in members if item.role in {"verifier", "summarizer"}
    ]
    if not verification_members:
        if len(members) >= 16:
            raise AgentTeamValidationError("团队缺少 verifier/summarizer，且成员数量已达上限，无法自动补齐")
        from app.schemas.agent_team import AgentTeamMemberIn, AgentTeamTaskIn

        member_key = "auto_reporter"
        task_key = "auto_summary"
        occupied_members = set(member_roles)
        occupied_tasks = {item.task_key for item in tasks}
        suffix = 2
        while member_key in occupied_members:
            member_key = f"auto_reporter_{suffix}"
            suffix += 1
        suffix = 2
        while task_key in occupied_tasks:
            task_key = f"auto_summary_{suffix}"
            suffix += 1
        members.append(
            AgentTeamMemberIn(
                member_key=member_key,
                display_name="自动汇总 Agent",
                address="agent:reporter",
                role="summarizer",
            )
        )
        verification_members = [member_key]
    else:
        task_key = ""

    outgoing = {item.task_key: [] for item in tasks}
    for item in tasks:
        for dependency in item.depends_on:
            if dependency in outgoing:
                outgoing[dependency].append(item.task_key)
    leaves = [item.task_key for item in tasks if not outgoing[item.task_key]]
    verification_tasks = [
        item for item in tasks if item.member_key in set(verification_members)
    ]
    if not verification_tasks:
        from app.schemas.agent_team import AgentTeamTaskIn

        occupied_tasks = {item.task_key for item in tasks}
        task_key = "auto_summary"
        suffix = 2
        while task_key in occupied_tasks:
            task_key = f"auto_summary_{suffix}"
            suffix += 1
        tasks.append(
            AgentTeamTaskIn(
                task_key=task_key,
                member_key=verification_members[0],
                title="汇总全部子 Agent 结果",
                instructions="汇总前置任务的真实结果、证据和错误，输出结构化结论；不得编造未提供的信息。",
                depends_on=leaves,
                input={},
            )
        )
        verification_tasks = [tasks[-1]]
    task_member_keys = {item.task_key: item.member_key for item in tasks}
    uncovered = [
        key
        for key in leaves
        if not any(key in item.depends_on for item in verification_tasks)
        and member_roles.get(task_member_keys.get(key, ""), "") not in {"verifier", "summarizer"}
    ]
    if task_key and not any(item.task_key == task_key for item in tasks):
        from app.schemas.agent_team import AgentTeamTaskIn

        tasks.append(
            AgentTeamTaskIn(
                task_key=task_key,
                member_key=verification_members[0],
                title="汇总全部子 Agent 结果",
                instructions="汇总前置任务的真实结果、证据和错误，输出结构化结论；不得编造未提供的信息。",
                depends_on=leaves,
                input={},
            )
        )
    elif uncovered and verification_tasks:
        target = verification_tasks[-1]
        target.depends_on = list(dict.fromkeys([*target.depends_on, *uncovered]))
    return payload.model_copy(update={"members": members, "tasks": tasks})


# 团队任务执行时不会从会话上下文补 project_id/file_id；成员 handler 只读 task.input。
# 小菱 create_agent_team 入口按与 agent_mesh_dispatcher 相同的必填规则拒绝，让模型在本轮改参重试，
# 而不是派发后 missing_fields 不可重试失败并按 fail-fast 拖垮整支团队。
# 值为 (必填字段组, 示例)；组内任一字段即满足。
TEAM_REQUIRED_TASK_INPUTS: dict[str, tuple[tuple[tuple[str, ...], ...], str]] = {
    "language_detector": ((("project_name",),), '{"project_name": "项目名", "description": "可选描述"}'),
    "project_analyzer": ((("project_id",),), '{"project_id": 123}'),
    "security_sentinel": ((("file_id", "task_id", "project_id"),), '{"project_id": 123, "scan_mode": "full"}'),
    "code_reviewer": ((("code",),), '{"code": "待审查代码片段"}'),
    "code_file_manager": ((("project_id",),), '{"project_id": 123}'),
    "ai_prompt": ((("issue_id", "task_id", "project_id"),), '{"project_id": 123}'),
    "supervisor": ((("action",),), '{"action": "site.pentest.list", "resource": "/pentests"}'),
}


def required_task_input_error(code: str, raw: Mapping[str, Any], task_key: str) -> Optional[str]:
    spec = TEAM_REQUIRED_TASK_INPUTS.get(code)
    if spec is None:
        return None
    if code == "project_analyzer" and str(raw.get("operation") or "inspect_project") != "inspect_project":
        return None
    groups, example = spec
    missing = [
        "|".join(group) for group in groups
        if not any(raw.get(field) not in (None, "", [], {}) for field in group)
    ]
    if not missing:
        return None
    return (
        f"任务 {task_key} 的成员 agent:{code} 缺少必填输入：{', '.join(missing)}。"
        f"请在 tasks[].input 中直接提供（团队执行不会从会话补全），例如 input={example}；"
        "项目编号可先用 agent:project_manager 的 list 任务或当前账号项目列表查得。"
    )


def _validate_task_scope(db: Session, user: User, task_input: Any, address: str) -> None:
    from app.core.exceptions import AppError
    from app.services.project_member_service import require_scoped_project_execution

    raw = task_input.input
    if raw.get("operation") == "operate_current_page" and address != "agent:site_operator":
        raise AgentTeamValidationError("页面桥仅允许正式站点执行成员")
    if address == "agent:site_operator" or (
        address.startswith("temporary:") and raw.get("operation") in {"execute_capability", "verify_results"}
    ):
        from app.services.site_agent_service import resolve_site_input
        try:
            spec, _ = resolve_site_input(raw)
        except ValueError as exc:
            raise AgentTeamValidationError(str(exc)) from exc
        if raw.get("operation") == "operate_current_page":
            if address != "agent:site_operator":
                raise AgentTeamValidationError("页面桥仅允许正式站点执行成员")
            if task_input.max_attempts != 1:
                raise AgentTeamValidationError("页面动作只能尝试一次，不得重放")
            return
        if spec is None and not task_input.depends_on:
            raise AgentTeamValidationError("站点核验必须依赖当前团队的执行任务")
        if spec is not None and raw.get("scope") == "admin" and not _is_admin(db, user):
            raise AgentTeamAccessError("当前账号不能创建管理站点执行任务")
        if spec is not None and spec.risk != "read" and task_input.max_attempts != 1:
            raise AgentTeamValidationError("站点写操作只能尝试一次，不能盲目重复副作用")
        return
    def check_execution_scope():
        try:
            require_scoped_project_execution(db, user, raw)
        except AppError as exc:
            raise AgentTeamValidationError("项目执行权限不足或资源范围不一致") from exc
    project_id = raw.get("project_id")
    revision_id = raw.get("source_revision_id")
    if project_id is not None and (isinstance(project_id, bool) or not isinstance(project_id, int) or project_id <= 0):
        raise AgentTeamValidationError(f"任务 {task_input.task_key} 的 project_id 必须是正整数")
    if revision_id is not None and (
        isinstance(revision_id, bool) or not isinstance(revision_id, int) or revision_id <= 0
    ):
        raise AgentTeamValidationError(f"任务 {task_input.task_key} 的 source_revision_id 必须是正整数")
    if revision_id is not None and project_id is None:
        raise AgentTeamValidationError("源码修订必须与 project_id 同时提供")

    if project_id is not None:
        try:
            from app.services.project_member_service import require_project_access

            require_project_access(db, int(project_id), user, need_write=False)
        except Exception as exc:
            raise AgentTeamValidationError("项目不存在或不属于当前账户可见范围") from exc
    if revision_id is not None:
        revision = db.get(ProjectSourceRevision, int(revision_id))
        if revision is None or int(revision.project_id) != int(project_id):
            raise AgentTeamValidationError("源码修订不存在或不属于当前可见项目")

    if address.startswith("custom:"):
        check_execution_scope()
        code = raw.get("code")
        file_id = raw.get("file_id")
        if code is not None and (not isinstance(code, str) or not code.strip()):
            raise AgentTeamValidationError(f"任务 {task_input.task_key} 的 code 必须是非空代码文本")
        if isinstance(code, str) and len(code) > MAX_CUSTOM_TEAM_CODE_CHARS:
            raise AgentTeamValidationError(f"任务 {task_input.task_key} 的 code 超过 {MAX_CUSTOM_TEAM_CODE_CHARS} 字符")
        if code is not None and file_id is not None:
            raise AgentTeamValidationError("已发布 Agent 的 code 与 file_id 只能提供一个")
        if code is None and file_id is None:
            raise AgentTeamValidationError(f"任务 {task_input.task_key} 必须提供 code 或 project_id + file_id")
        if file_id is not None:
            if isinstance(file_id, bool) or not isinstance(file_id, int) or file_id <= 0 or project_id is None:
                raise AgentTeamValidationError(f"任务 {task_input.task_key} 必须提供有效 project_id 和 file_id")
            from app.core.permission_codes import PermissionCode
            from app.services import code_file_service, rbac_service

            if not all(
                rbac_service.check_permission(db, int(user.id), permission)
                for permission in (PermissionCode.PROJECT_VIEW, PermissionCode.FILE_VIEW)
            ):
                raise AgentTeamAccessError("当前账户没有读取项目源码的权限")
            try:
                metadata = code_file_service.get_file_meta(db, user=user, file_id=file_id)
                if metadata["is_binary"]:
                    raise AgentTeamValidationError("已发布 Agent 的 file_id 必须是可审查的文本文件")
                source = code_file_service.get_file(db, user, file_id)
            except AgentTeamValidationError:
                raise
            except Exception as exc:
                raise AgentTeamValidationError("文件不存在或不属于当前账户可见项目") from exc
            if int(source.project_id) != int(project_id) or not source.is_reviewable:
                raise AgentTeamValidationError("文件不属于指定项目或不是可审查的文本文件")
            if len(source.content or "") > MAX_CUSTOM_TEAM_CODE_CHARS:
                raise AgentTeamValidationError(f"文件源码超过 {MAX_CUSTOM_TEAM_CODE_CHARS} 字符，请拆分或使用正式审查")
        return

    if not address.startswith("agent:"):
        check_execution_scope()
        return
    code = address.split(":", 1)[1]
    from app.services import rbac_service
    from app.services.agent_mesh_dispatcher import required_runtime_permissions

    permission_input = {**raw, "instructions": task_input.instructions}
    if code == "reporter" and task_input.depends_on:
        # 有依赖的 reporter 会只汇总本团队依赖结果，不直接查数据库报告。
        permission_input["dependency_context"] = {"pending": True}
    required_permissions = required_runtime_permissions(code, permission_input)
    for permission in required_permissions:
        if not rbac_service.check_permission(db, int(user.id), permission):
            raise AgentTeamAccessError(
                f"当前账户没有 {permission} 权限，不能创建该读取任务"
            )
    check_execution_scope()
    if code == "security_sentinel":
        from app.core.permission_codes import PermissionCode
        from app.services.rbac_service import check_permission

        if not check_permission(db, int(user.id), PermissionCode.SECURITY_SCAN):
            raise AgentTeamAccessError("当前账户没有 security:scan 权限")
    if code == "review_orchestrator" and raw.get("operation") == "start_roundtable":
        file_id = raw.get("file_id")
        if project_id is None or isinstance(file_id, bool) or not isinstance(file_id, int) or file_id <= 0:
            raise AgentTeamValidationError(f"任务 {task_input.task_key} 启动圆桌必须提供 project_id 和单个 file_id")
        experts = raw.get("temporary_experts")
        if experts is not None and (not isinstance(experts, list) or len(experts) > 3):
            raise AgentTeamValidationError("圆桌临时专家最多 3 位")
        from app.core.permission_codes import PermissionCode
        from app.services.rbac_service import check_permission

        if not check_permission(db, int(user.id), PermissionCode.REVIEW_START):
            raise AgentTeamAccessError("当前账户没有发起审查的权限")
        return
    if code == "review_orchestrator" and raw.get("operation") == "run_review":
        if project_id is None:
            raise AgentTeamValidationError(f"任务 {task_input.task_key} 必须提供 project_id")
        if revision_id is not None:
            raise AgentTeamValidationError("正式代码审查只支持代码中心的版本快照，归档修订请使用隔离审计")
        if raw.get("review_type", "full") not in {"full", "security"}:
            raise AgentTeamValidationError("团队正式审查类型只能为 full 或 security")
        file_ids = raw.get("file_ids")
        if file_ids is not None and (
            not isinstance(file_ids, list) or not 1 <= len(file_ids) <= 500
            or any(isinstance(value, bool) or not isinstance(value, int) or value <= 0 for value in file_ids)
            or len(set(file_ids)) != len(file_ids)
        ):
            raise AgentTeamValidationError("file_ids 必须是 1 到 500 个不重复的正整数")
        from app.core.permission_codes import PermissionCode
        from app.services.rbac_service import check_permission

        if not check_permission(db, int(user.id), PermissionCode.REVIEW_START):
            raise AgentTeamAccessError("当前账户没有发起审查的权限")
        return
    if code == "monitor":
        window = raw.get("window_minutes")
        metrics = raw.get("metrics")
        if isinstance(window, bool) or not isinstance(window, int) or not 1 <= window <= 1440:
            raise AgentTeamValidationError(f"任务 {task_input.task_key} 的 window_minutes 必须是 1 到 1440 的整数")
        if (
            not isinstance(metrics, list)
            or not metrics
            or any(not isinstance(item, str) or not item.strip() for item in metrics)
        ):
            raise AgentTeamValidationError(f"任务 {task_input.task_key} 的 metrics 必须是非空指标名字符串列表")
        return
    if code not in _TEAM_GOVERNED_RUNTIME_CODES:
        return
    if code == "operations":
        from app.services import ops_service, rbac_service

        if raw.get("action") not in ops_service.TEAM_READ_ONLY_ACTIONS:
            raise AgentTeamValidationError("子 Agent 团队只能执行运维只读动作，写操作必须回到主小菱审批")
        if not rbac_service.is_super_admin_user(db, int(user.id)):
            raise AgentTeamAccessError("仅唯一超级管理员 admin 可创建运维子 Agent 任务")
        params = raw.get("params", {})
        if not isinstance(params, dict):
            raise AgentTeamValidationError(f"任务 {task_input.task_key} 的运维 params 必须是 JSON object")
        try:
            ops_service.validate_action_params(str(raw.get("action") or ""), params)
        except ValueError as exc:
            raise AgentTeamValidationError(f"任务 {task_input.task_key} 的运维参数无效：{exc}") from exc
        return
    operation = str(raw.get("operation") or ("deploy" if code == "sandbox_deployer" else "run_project_tests"))
    allowed = (
        {"deploy", "close", "extend"}
        if code == "sandbox_deployer"
        else {"run_project_tests", "run_full_project_validation", "inspect_existing_results"}
    )
    if operation not in allowed:
        raise AgentTeamValidationError(f"任务 {task_input.task_key} 的受治理操作 {operation} 不受支持")
    if (code == "test_verifier" and operation != "inspect_existing_results") or operation == "deploy":
        if project_id is None or not str(raw.get("language") or "").strip():
            raise AgentTeamValidationError(f"任务 {task_input.task_key} 必须提供 project_id 和 language")
    if code == "test_verifier" and operation == "inspect_existing_results" and project_id is None:
        raise AgentTeamValidationError(f"任务 {task_input.task_key} 必须提供 project_id")


def _event(
    db: Session,
    team: AgentTeam,
    event_type: str,
    *,
    task: Optional[AgentTeamTask] = None,
    member: Optional[AgentTeamMember] = None,
    actor_address: str = "system:agent_team",
    from_status: Optional[str] = None,
    to_status: Optional[str] = None,
    detail: Optional[dict[str, Any]] = None,
    message_id: Optional[str] = None,
    correlation_id: str = "",
) -> AgentTeamEvent:
    # 前端按任务/成员驱动团队工作卡片和思考城市；统一补齐上下文，避免调用点遗漏。
    event_detail = dict(detail or {})
    if task is not None:
        event_detail.setdefault("task_key", task.task_key)
    if member is not None:
        event_detail.setdefault("member_key", member.member_key)
    row = AgentTeamEvent(
        team_id=int(team.id),
        task_id=int(task.id) if task else None,
        member_id=int(member.id) if member else None,
        user_id=int(team.user_id),
        message_id=message_id,
        correlation_id=correlation_id,
        event_type=event_type,
        from_status=from_status,
        to_status=to_status,
        actor_address=actor_address,
        trace_id=team.trace_id,
        detail_json=_json(_public(event_detail)),
    )
    db.add(row)
    return row


def _lease_fingerprint(lease_token: str) -> str:
    return hashlib.sha256(lease_token.encode("utf-8")).hexdigest()


def attach_task_runtime_resource(
    db: Session,
    *,
    owner_user_id: int,
    team_id: int,
    task_id: int,
    lease_token: str,
    resource_type: str,
    resource_id: str,
    metadata: Optional[dict[str, Any]] = None,
) -> AgentTeamEvent:
    """把团队执行资源与当前租约原子关联；调用方决定何时提交事务。"""

    if resource_type != "sandbox_environment":
        raise AgentTeamValidationError("团队运行资源类型不受支持")
    if not resource_id or len(resource_id) > 80 or not re.fullmatch(r"[A-Za-z0-9_-]+", resource_id):
        raise AgentTeamValidationError("团队运行资源标识无效")
    team = db.query(AgentTeam).filter(AgentTeam.id == int(team_id)).with_for_update().first()
    task = (
        db.query(AgentTeamTask)
        .filter(AgentTeamTask.id == int(task_id), AgentTeamTask.team_id == int(team_id))
        .with_for_update()
        .first()
    )
    if team is None or task is None or int(team.user_id) != int(owner_user_id):
        raise AgentTeamNotFoundError("团队任务不存在或不属于沙箱创建者")
    if team.status in _TERMINAL_TEAM or task.status != "running" or not lease_token or task.lease_token != lease_token:
        raise AgentTeamLeaseError("沙箱创建前团队任务租约已失效")
    fingerprint = _lease_fingerprint(lease_token)
    existing = (
        db.query(AgentTeamEvent)
        .filter(
            AgentTeamEvent.team_id == team.id,
            AgentTeamEvent.task_id == task.id,
            AgentTeamEvent.event_type == "task.runtime_resource_attached",
        )
        .order_by(AgentTeamEvent.id.desc())
        .all()
    )
    for row in existing:
        detail = _unjson(row.detail_json, {})
        if detail.get("resource_id") == resource_id and detail.get("lease_fingerprint") == fingerprint:
            return row
    row = _event(
        db,
        team,
        "task.runtime_resource_attached",
        task=task,
        member=db.get(AgentTeamMember, task.member_id),
        actor_address=f"agent:{resource_type}",
        detail={
            "resource_type": resource_type,
            "resource_id": resource_id,
            "attempt": int(task.attempt_count or 0),
            "lease_fingerprint": fingerprint,
            "metadata": metadata or {},
        },
    )
    db.flush()
    return row


def _active_task_runtime_resources(db: Session, task_id: int) -> list[dict[str, str]]:
    rows = (
        db.query(AgentTeamEvent)
        .filter(
            AgentTeamEvent.task_id == int(task_id),
            AgentTeamEvent.event_type.in_(("task.runtime_resource_attached", "task.runtime_resource_stopped")),
        )
        .order_by(AgentTeamEvent.id.asc())
        .all()
    )
    active: dict[tuple[str, str], dict[str, str]] = {}
    for row in rows:
        detail = _unjson(row.detail_json, {})
        resource_type = str(detail.get("resource_type") or "")
        resource_id = str(detail.get("resource_id") or "")
        if not resource_type or not resource_id:
            continue
        key = (resource_type, resource_id)
        if row.event_type == "task.runtime_resource_attached":
            active[key] = {"resource_type": resource_type, "resource_id": resource_id}
        else:
            active.pop(key, None)
    return list(active.values())


def _cleanup_task_runtime_resources(
    db: Session,
    team: AgentTeam,
    task: AgentTeamTask,
    *,
    reason: str,
) -> bool:
    resources = _active_task_runtime_resources(db, int(task.id))
    if not resources:
        return True
    actor = db.get(User, int(team.user_id))
    all_stopped = True
    for resource in resources:
        resource_type = resource["resource_type"]
        resource_id = resource["resource_id"]
        error = ""
        stopped_state: dict[str, Any] = {}
        try:
            if actor is None:
                raise AgentTeamStateError("团队所属账户不存在，无法执行沙箱清理")
            if resource_type != "sandbox_environment":
                raise AgentTeamStateError(f"不支持清理运行资源 {resource_type}")
            from app.services import sandbox_service

            stopped_state = sandbox_service.stop_environment(db, actor, resource_id)
            stopped_status = str(stopped_state.get("status") or "").casefold()
            if stopped_status not in {"succeeded", "failed", "blocked", "stopped", "expired"}:
                raise AgentTeamStateError(f"运行资源 {resource_id} 未达到终态，当前状态 {stopped_status or 'unknown'}")
        except Exception as exc:  # noqa: BLE001 - 清理失败必须持久化且禁止新尝试
            error = str(exc)[:2000]
            all_stopped = False
            # stop_environment 可能因数据库超时把 Session 留在 failed 状态。
            # 先回滚再重读团队和任务，否则连停止失败证据都无法落库。
            db.rollback()
        db.expire_all()
        current_team = db.get(AgentTeam, int(team.id))
        current_task = db.get(AgentTeamTask, int(task.id))
        if current_team is None or current_task is None:
            return False
        _event(
            db,
            current_team,
            "task.runtime_resource_stop_failed" if error else "task.runtime_resource_stopped",
            task=current_task,
            member=db.get(AgentTeamMember, current_task.member_id),
            detail={
                "resource_type": resource_type,
                "resource_id": resource_id,
                "reason": reason,
                "status": str(stopped_state.get("status") or "") if not error else "",
                "error": error,
            },
        )
        db.commit()
    return all_stopped


def _require_live_task_lease(
    db: Session,
    *,
    owner_user_id: int,
    team_id: int,
    task_id: int,
    lease_token: str,
) -> tuple[AgentTeam, AgentTeamTask, AgentTeamMember]:
    team = db.get(AgentTeam, int(team_id))
    task = db.get(AgentTeamTask, int(task_id))
    member = db.get(AgentTeamMember, int(task.member_id)) if task is not None else None
    if (
        team is None
        or task is None
        or member is None
        or int(task.team_id) != int(team_id)
        or int(member.team_id) != int(team_id)
        or int(team.user_id) != int(owner_user_id)
    ):
        raise AgentTeamNotFoundError("团队验证任务不存在或不属于当前账户")
    if team.status in _TERMINAL_TEAM or task.status != "running" or not lease_token or task.lease_token != lease_token:
        raise AgentTeamLeaseError("验证任务租约已失效")
    if member.address != "agent:test_verifier":
        raise AgentTeamStateError("只有测试验证 Agent 可以接管直接依赖的部署资源")
    return team, task, member


def _has_browser_tasks(db: Session, team_id: int) -> bool:
    """从持久任务判断页面团队；普通团队的结果可独立于父会话收尾。"""
    inputs = db.query(AgentTeamTask.input_json).filter(AgentTeamTask.team_id == int(team_id)).all()
    # 空对象不包含页面操作，租约轮询无需反复解析默认输入。
    return any(
        _unjson(row[0], {}).get("operation") == "operate_current_page"
        for row in inputs if row[0] and row[0].strip() != "{}"
    )


def require_parent_run_not_stopped(db: Session, team: AgentTeam, *, lock: bool = False) -> None:
    """停止意图与成员结果使用同一父运行行锁，避免停止后的新成功回执。"""
    parent_ids = sorted({value for value in (team.root_agent_run_id, team.agent_run_id) if value})
    for parent_id in parent_ids:
        query = db.query(AgentResponseRun).filter(AgentResponseRun.id == parent_id).populate_existing()
        parent = (query.with_for_update() if lock else query).first()
        # 历史普通团队的归因可跨会话/surface；它们不是页面执行的授权凭据。
        # 页面桥仍在创建与 _validate_team_binding 中严格核对直接父运行的会话。
        if (parent is None or parent.user_id != team.user_id
                or response_run_stop_requested(parent)):
            raise AgentTeamLeaseError("父运行已停止或归属失效，任务结果未写入")


def require_active_task_lease(
    db: Session, *, team_id: int, task_id: int, lease_token: str,
    owner_user_id: Optional[int] = None, lock: bool = False,
) -> tuple[AgentTeam, AgentTeamTask, AgentTeamMember]:
    """执行前重新读取持久化租约；不让已取消、过期或被接管的声明调用业务。"""
    parent_team = db.get(AgentTeam, int(team_id), populate_existing=True)
    if parent_team is not None and _has_browser_tasks(db, parent_team.id):
        require_parent_run_not_stopped(db, parent_team, lock=lock)
    team_query = db.query(AgentTeam).filter(AgentTeam.id == int(team_id)).populate_existing()
    task_query = db.query(AgentTeamTask).filter(
        AgentTeamTask.id == int(task_id), AgentTeamTask.team_id == int(team_id),
    ).populate_existing()
    if lock:
        team_query = team_query.with_for_update()
        task_query = task_query.with_for_update()
    team = team_query.first()
    task = task_query.first()
    member = db.get(AgentTeamMember, task.member_id) if task else None
    if team is None or task is None or member is None or member.team_id != team.id:
        raise AgentTeamNotFoundError("团队任务不存在")
    if owner_user_id is not None and int(team.user_id) != int(owner_user_id):
        raise AgentTeamNotFoundError("团队任务不属于当前账户")
    if team.status in _TERMINAL_TEAM or task.status != "running" or not lease_token or task.lease_token != lease_token:
        raise AgentTeamLeaseError("团队任务租约已失效")
    for expires_at in (team.deadline_at, task.lease_expires_at):
        if expires_at is not None:
            normalized = expires_at if expires_at.tzinfo is not None else expires_at.replace(tzinfo=timezone.utc)
            if normalized <= _now():
                raise AgentTeamLeaseError("团队任务租约或截止时间已过期")
    return team, task, member


def handoff_dependency_runtime_resources(
    db: Session,
    *,
    owner_user_id: int,
    team_id: int,
    task_id: int,
    lease_token: str,
) -> list[dict[str, str]]:
    """验证任务启动新沙箱前，交接其直接 deploy 依赖占用的 Worker。

    资源只能由任务依赖图和运行时事件账本定位，不信任用户输入或结果快照中的 public_id。
    """

    team, verifier, _member = _require_live_task_lease(
        db,
        owner_user_id=owner_user_id,
        team_id=team_id,
        task_id=task_id,
        lease_token=lease_token,
    )
    verifier_input = _unjson(verifier.input_json, {})
    verifier_operation = str(verifier_input.get("operation") or "run_project_tests")
    if verifier_operation not in {"run_project_tests", "run_full_project_validation"}:
        raise AgentTeamStateError("当前任务不是可执行资源交接的验证操作")
    verifier_project_id = verifier_input.get("project_id")
    verifier_revision_id = verifier_input.get("source_revision_id")
    if not isinstance(verifier_project_id, int) or isinstance(verifier_project_id, bool):
        raise AgentTeamStateError("验证任务缺少有效 project_id")

    dependency_keys = list(dict.fromkeys(str(item) for item in _unjson(verifier.dependency_keys_json, [])))
    if not dependency_keys:
        return []
    dependency_rows = (
        db.query(AgentTeamTask)
        .filter(AgentTeamTask.team_id == int(team.id), AgentTeamTask.task_key.in_(dependency_keys))
        .all()
    )
    dependencies = {row.task_key: row for row in dependency_rows}
    if set(dependency_keys) != set(dependencies):
        raise AgentTeamStateError("验证任务的直接依赖不完整")

    from app.models.agent_capability import SandboxEnvironment

    candidates: list[tuple[AgentTeamTask, list[dict[str, str]]]] = []
    for dependency_key in dependency_keys:
        dependency = dependencies[dependency_key]
        dependency_member = db.get(AgentTeamMember, int(dependency.member_id))
        dependency_input = _unjson(dependency.input_json, {})
        is_deployment = bool(
            dependency_member is not None
            and dependency_member.address == "agent:sandbox_deployer"
            and str(dependency_input.get("operation") or "deploy") == "deploy"
        )
        if not is_deployment:
            continue
        if dependency.status != "completed":
            raise AgentTeamStateError("直接依赖的部署任务尚未完成")
        if dependency_input.get("project_id") != verifier_project_id:
            raise AgentTeamStateError("部署与验证任务的项目不一致")
        if dependency_input.get("source_revision_id") != verifier_revision_id:
            raise AgentTeamStateError("部署与验证任务的源码修订不一致")

        resources = _active_task_runtime_resources(db, int(dependency.id))
        for resource in resources:
            if resource["resource_type"] != "sandbox_environment":
                raise AgentTeamStateError("直接部署依赖包含不支持的运行资源")
            environment = (
                db.query(SandboxEnvironment).filter(SandboxEnvironment.public_id == resource["resource_id"]).first()
            )
            if environment is None:
                raise AgentTeamStateError("部署资源账本引用的沙箱不存在")
            config = _unjson(environment.agent_config_json, {})
            if not isinstance(config, dict):
                raise AgentTeamStateError("部署沙箱的代理配置格式无效")
            environment_team = config.get("agent_team")
            environment_team = environment_team if isinstance(environment_team, dict) else {}
            if int(environment.owner_id) != int(owner_user_id):
                raise AgentTeamStateError("部署沙箱所属账户不一致")
            if int(environment.project_id) != int(verifier_project_id):
                raise AgentTeamStateError("部署沙箱与验证任务的项目不一致")
            if environment.purpose != "deploy" or environment.agent_code != "sandbox_deployer":
                raise AgentTeamStateError("运行资源不是可交接的部署沙箱")
            if config.get("source_revision_id") != verifier_revision_id:
                raise AgentTeamStateError("部署沙箱与验证任务的源码修订不一致")
            if environment_team.get("team_id") != int(team.id) or environment_team.get("task_id") != int(dependency.id):
                raise AgentTeamStateError("部署沙箱的团队资源归属不一致")
        candidates.append((dependency, resources))

    released: list[dict[str, str]] = []
    for dependency, resources in candidates:
        if resources and not _cleanup_task_runtime_resources(
            db,
            team,
            dependency,
            reason="dependency_handoff_to_validation",
        ):
            raise AgentTeamStateError("依赖部署沙箱未达到终态，禁止启动验证沙箱")
        if _active_task_runtime_resources(db, int(dependency.id)):
            raise AgentTeamStateError("依赖部署沙箱的资源账本尚未关闭")
        for resource in resources:
            environment = (
                db.query(SandboxEnvironment).filter(SandboxEnvironment.public_id == resource["resource_id"]).first()
            )
            released.append(
                {
                    "public_id": resource["resource_id"],
                    "purpose": "deploy",
                    "status": str(environment.status if environment is not None else "stopped"),
                }
            )

    db.expire_all()
    _require_live_task_lease(
        db,
        owner_user_id=owner_user_id,
        team_id=team_id,
        task_id=task_id,
        lease_token=lease_token,
    )
    return released


def _cleanup_team_runtime_resources(db: Session, team: AgentTeam, *, reason: str) -> int:
    from app.services.agent_team_review import cancel_team_reviews

    cleaned = cancel_team_reviews(db, team_id=int(team.id), reason=reason)
    tasks = db.query(AgentTeamTask).filter(AgentTeamTask.team_id == team.id).all()
    for task in tasks:
        if not _active_task_runtime_resources(db, int(task.id)):
            continue
        if _cleanup_task_runtime_resources(db, team, task, reason=reason):
            cleaned += 1
    return cleaned


def cleanup_terminal_team_resources(db: Session, *, limit: int = 100) -> int:
    """重试取消/过期团队未完成的资源清理，不触碰正常完成团队。"""

    teams = (
        db.query(AgentTeam)
        .filter(AgentTeam.status.in_(("cancelled", "expired")))
        .order_by(AgentTeam.id.asc())
        .limit(max(1, min(int(limit), 500)))
        .all()
    )
    cleaned = 0
    for team in teams:
        cleaned += _cleanup_team_runtime_resources(db, team, reason=f"team_{team.status}_retry")
    return cleaned


def _team_or_raise(db: Session, user: User, team_id: int, *, lock: bool = False) -> AgentTeam:
    query = db.query(AgentTeam).filter(AgentTeam.id == int(team_id), AgentTeam.user_id == int(user.id))
    row = query.populate_existing().with_for_update() if lock else query
    team = row.first()
    if team is None:
        raise AgentTeamNotFoundError("团队不存在或不属于当前账户")
    _assert_surface(db, user, team.surface)
    return team


def _latest_activity(member_time, event_time, task_time):
    """Pick the newest durable activity signal without inventing heartbeats."""
    def normalize(value):
        if value is None:
            return None
        return value.astimezone(timezone.utc).replace(tzinfo=None) if value.tzinfo else value

    candidates = [
        normalized for value in (member_time, event_time, task_time)
        if (normalized := normalize(value)) is not None
    ]
    return max(candidates) if candidates else None


def _serialize_member(
    row: AgentTeamMember,
    last_activity_at: Optional[datetime] = None,
) -> dict[str, Any]:
    return {
        "member_id": int(row.id),
        "member_key": row.member_key,
        "display_name": row.display_name,
        "address": row.address,
        "kind": row.kind,
        "role": row.role,
        "template_id": row.template_id,
        "template_version_id": row.template_version_id,
        "capabilities": _public(_unjson(row.capabilities_json, {})),
        "status": row.status,
        "started_at": iso_utc(row.started_at),
        "completed_at": iso_utc(row.completed_at),
        "updated_at": iso_utc(row.update_time),
        "last_activity_at": iso_utc(last_activity_at or row.update_time),
    }


def _member_release_snapshot(row: Optional[AgentTeamMember]) -> dict[str, Any]:
    if row is not None and row.kind == "temporary":
        capabilities = _unjson(row.capabilities_json, {})
        return {"kind": "temporary", "definition_checksum": capabilities.get("definition_checksum", "")}
    if row is None or row.kind != "custom":
        return {}
    capabilities = _unjson(row.capabilities_json, {})
    return {
        "template_id": int(row.template_id) if row.template_id else None,
        "version_id": int(row.template_version_id) if row.template_version_id else None,
        "release_id": int(capabilities.get("release_id") or 0) or None,
        "package_checksum": str(capabilities.get("package_checksum") or ""),
        "template_checksum": str(capabilities.get("template_checksum") or ""),
    }


def _serialize_task(row: AgentTeamTask, member_key: str = "", *, result_budget: int = 16000) -> dict[str, Any]:
    return {
        "task_id": int(row.id),
        "task_key": row.task_key,
        "member_id": int(row.member_id),
        # 前端子Agent工作卡片按 member_key 匹配成员;映射由调用方批量构建,避免 N+1
        "member_key": member_key,
        "title": row.title,
        "instructions": _public(row.instructions),
        "depends_on": _unjson(row.dependency_keys_json, []),
        "input": _public(_unjson(row.input_json, {})),
        "status": row.status,
        "priority": row.priority,
        "attempt_count": row.attempt_count,
        "max_attempts": row.max_attempts,
        "next_attempt_at": iso_utc(row.next_attempt_at),
        "lease_expires_at": iso_utc(row.lease_expires_at),
        "result": project_team_result(_unjson(row.result_json, {}), team_id=int(row.team_id),
                                      task_id=int(row.id), budget=result_budget),
        "artifacts": _public(_unjson(row.artifacts_json, [])),
        "errors": _public(_unjson(row.errors_json, [])),
        "started_at": iso_utc(row.started_at),
        "completed_at": iso_utc(row.completed_at),
    }


def _serialize_event(row: AgentTeamEvent) -> dict[str, Any]:
    detail = _unjson(row.detail_json, {})
    if isinstance(detail, dict):
        detail.pop("site_request_origin", None)
    return {
        "event_id": int(row.id),
        "team_id": int(row.team_id),
        "task_id": row.task_id,
        "member_id": row.member_id,
        "event_type": row.event_type,
        "from_status": row.from_status,
        "to_status": row.to_status,
        "actor_address": row.actor_address,
        "trace_id": row.trace_id,
        "message_id": row.message_id,
        "correlation_id": row.correlation_id,
        "detail": _public(detail),
        "created_at": iso_utc(row.create_time),
    }


def _serialize_message(row: AgentMeshMessage) -> dict[str, Any]:
    return {
        "ledger_id": int(row.id),
        "message_id": row.message_id,
        "trace_id": row.trace_id,
        "correlation_id": row.correlation_id,
        "causation_id": row.causation_id,
        "sent_from": row.sent_from,
        "send_to": row.send_to,
        "message_type": row.message_type,
        "subject": row.subject,
        "status": row.status,
        "payload": _public(_unjson(row.payload_json, {})),
        "context": _public(_unjson(row.context_json, {})),
        "artifacts": _public(_unjson(row.artifacts_json, [])),
        "errors": _public(_unjson(row.errors_json, [])),
        "create_time": iso_utc(row.create_time),
        "created_at": iso_utc(row.create_time),
        "update_time": iso_utc(row.update_time),
    }


def _team_message_page(
    db: Session,
    team: AgentTeam,
    *,
    before_id: int = 0,
    limit: int = 500,
) -> dict[str, Any]:
    page_size = min(max(1, int(limit)), 500)
    scoped = db.query(AgentMeshMessage).filter(
        AgentMeshMessage.user_id == int(team.user_id),
        AgentMeshMessage.trace_id == team.trace_id,
    )
    total = scoped.count()
    page_query = scoped
    if int(before_id or 0) > 0:
        page_query = page_query.filter(AgentMeshMessage.id < int(before_id))
    newest_first = page_query.order_by(AgentMeshMessage.id.desc()).limit(page_size + 1).all()
    has_more = len(newest_first) > page_size
    page_rows = newest_first[:page_size]
    next_before_id = int(page_rows[-1].id) if has_more and page_rows else None
    page_rows.reverse()
    return {
        "items": [_serialize_message(row) for row in page_rows],
        "total": total,
        "has_more": has_more,
        "next_before_id": next_before_id,
        "page_size": page_size,
    }


def _parent_run_ids(db: Session, teams: list) -> dict[int, str]:
    ids = {value for team in teams for value in (team.agent_run_id, team.root_agent_run_id) if value}
    if not ids:
        return {}
    runs = db.query(AgentResponseRun.id, AgentResponseRun.run_id, AgentResponseRun.user_id,
                    AgentResponseRun.surface, AgentResponseRun.session_key).filter(AgentResponseRun.id.in_(ids)).all()
    by_scope = {(r.id, r.user_id, r.surface, r.session_key): r.run_id for r in runs}
    result = {}
    for team in teams:
        for candidate in (team.agent_run_id, team.root_agent_run_id):
            run_id = by_scope.get((candidate, team.user_id, team.surface, team.session_key))
            if run_id:
                result[team.id] = run_id
                break
    return result


def _team_metadata_out(team: Any, counts: dict[str, int], parent_run_id: Optional[str]) -> dict[str, Any]:
    """列表与详情共用的标识、状态、时间和统计，不读取业务 JSON。"""
    return {
        "team_id": int(team.id),
        "parent_run_id": parent_run_id,
        "user_id": int(team.user_id),
        "surface": team.surface,
        "session_id": team.session_key,
        "title": team.title,
        "objective": _public(team.objective),
        "status": team.status,
        "max_active_children": team.max_active_children,
        "max_attempts": team.max_attempts,
        "priority": team.priority,
        "trace_id": team.trace_id,
        "deadline_at": iso_utc(team.deadline_at),
        "started_at": iso_utc(team.started_at),
        "completed_at": iso_utc(team.completed_at),
        "created_at": iso_utc(team.create_time),
        "updated_at": iso_utc(team.update_time),
        "archived_at": iso_utc(team.archived_at),
        "counts": counts,
    }


def _team_out(db: Session, team: AgentTeam, *, include_events: bool = False) -> dict[str, Any]:
    members = (
        db.query(AgentTeamMember).filter(AgentTeamMember.team_id == team.id).order_by(AgentTeamMember.id.asc()).all()
    )
    tasks = db.query(AgentTeamTask).filter(AgentTeamTask.team_id == team.id).order_by(AgentTeamTask.id.asc()).all()
    member_key_by_id = {int(item.id): item.member_key for item in members}
    activity_rows = (
        db.query(AgentTeamEvent.member_id, func.max(AgentTeamEvent.create_time))
        .filter(AgentTeamEvent.team_id == team.id, AgentTeamEvent.member_id.isnot(None))
        .group_by(AgentTeamEvent.member_id)
        .all()
    )
    task_activity_rows = (
        db.query(AgentTeamTask.member_id, func.max(AgentTeamTask.update_time))
        .filter(
            AgentTeamTask.team_id == team.id,
            AgentTeamTask.status.in_(("running", "queued")),
        )
        .group_by(AgentTeamTask.member_id)
        .all()
    )
    task_activity_by_member = {
        int(member_id): seen_at for member_id, seen_at in task_activity_rows if member_id
    }
    activity_by_member = {int(member_id): seen_at for member_id, seen_at in activity_rows if member_id}
    verification_ids = {item.id for item in members if item.role in {"verifier", "summarizer"}}
    verification = [item for item in tasks if item.member_id in verification_ids and item.status == "completed"]
    # 从原任务构建新公开摘要，旧summary账本可能只存了预览；不覆写历史记录。
    summary = _unjson(team.summary_json, {})
    if verification and isinstance(summary, dict):
        results = [{"task_key": item.task_key, "result": project_team_result(
            _unjson(item.result_json, {}), team_id=team.id, task_id=item.id, budget=8000,
        )} for item in verification]
        summary = {**summary, "verification_results": results, "final_result": results[-1]["result"]}
        if len(_json(summary).encode()) > 24000:
            summary["verification_results"] = [{"task_key": item.task_key, "result_reference": {
                "tool": "get_agent_team", "team_id": team.id, "task_id": item.id, "result_path": "",
            }} for item in verification]
    output = {
        **_team_metadata_out(team, _task_counts(tasks), _parent_run_ids(db, [team]).get(team.id)),
        "summary": project_team_result(summary, team_id=team.id,
                                       result_scope="team_summary", budget=24000),
        "error": project_team_result(_unjson(team.error_json, {}), team_id=team.id,
                                     result_scope="team_error", budget=8000),
        "members": [
            _serialize_member(item, _latest_activity(
                item.update_time,
                activity_by_member.get(int(item.id)),
                task_activity_by_member.get(int(item.id)),
            ))
            for item in members
        ],
        "tasks": [_serialize_task(item, member_key_by_id.get(int(item.member_id), ""),
                                  result_budget=min(16000, max(1600, 24000 // max(1, len(tasks))))) for item in tasks],
    }
    if include_events:
        events = (
            db.query(AgentTeamEvent).filter(AgentTeamEvent.team_id == team.id).order_by(AgentTeamEvent.id.asc()).all()
        )
        output["events"] = [_serialize_event(item) for item in events]
        message_page = _team_message_page(db, team)
        output["messages"] = message_page.pop("items")
        output["message_page"] = message_page
    return output


def _create_team(db: Session, user: User, payload: AgentTeamCreateIn) -> dict[str, Any]:
    validate_task_member_references(payload)
    payload = _strip_untrusted_team_metadata(payload)
    payload = _normalize_task_inputs(payload)
    payload = _normalize_verification_graph(payload)
    payload = _normalize_task_inputs(payload)
    _assert_surface(db, user, payload.surface)
    # 小菱运行取消时，不允许并发工具调用在取消扫描之后再创建新的后台团队。
    # 行锁使团队创建与运行终态写入串行化；取消方随后按 root_agent_run_id 收尾。
    parent_run_id = current_attribution(int(user.id)).get("agent_run_id")
    has_browser_tasks = any(item.input.get("operation") == "operate_current_page" for item in payload.tasks)
    if has_browser_tasks and not parent_run_id:
        raise AgentTeamValidationError("页面团队必须绑定已落库的当前小菱运行")
    if parent_run_id:
        parent_run = (
            db.query(AgentResponseRun)
            .filter(AgentResponseRun.id == parent_run_id, AgentResponseRun.user_id == int(user.id))
            .populate_existing()
            .with_for_update()
            .first()
        )
        # approving/answering 是运行时执行已批准调用或用户答复时的活跃认领态：
        # 被批准的 create_agent_team 正是在 approving 状态下执行的。
        if (
            parent_run is None
            or parent_run.status not in {"running", "approving", "answering"}
            or response_run_stop_requested(parent_run)
        ):
            raise AgentTeamValidationError("父级小菱运行已结束，不能再启动子 Agent 团队")
        if static_review_plan.is_static_run(parent_run):
            if (parent_run.surface != payload.surface or parent_run.session_key != payload.session_id
                    or not static_review_plan.permits_graph(
                        [m.model_dump() for m in payload.members], [t.model_dump() for t in payload.tasks],
                    )):
                raise AgentTeamValidationError("静态组队只允许本轮无工具的临时审查和核验任务")
            # InnoDB may already hold a consistent-read snapshot from the authority checks.
            # After waiting for the parent lock, a current read observes the previous creator.
            existing_team = (db.query(AgentTeam.id)
                             .filter_by(agent_run_id=parent_run.id, user_id=user.id)
                             .with_for_update().first())
            if existing_team:
                raise AgentTeamValidationError(f"本轮静态审查已创建团队 {existing_team.id}，请读取原团队")
            source = static_review_plan.run_metadata(parent_run).get("static_review_source")
            if source:
                static_review_plan.check_source(db, user, source)
                roles = {member.member_key: member.role for member in payload.members}
                for item in payload.tasks:
                    try:
                        item.input = static_review_plan.bind_source(
                            item.input, source, worker=roles[item.member_key] == "worker",
                        )
                    except ValueError as exc:
                        raise AgentTeamValidationError(str(exc)) from exc
        if has_browser_tasks and (
            parent_run.surface != payload.surface or parent_run.session_key != payload.session_id
        ):
            raise AgentTeamValidationError("页面团队与父运行的会话或范围不匹配")
    queue_limit = int(getattr(settings, "agent_team_max_queue_length", 100))
    queued_count = (
        db.query(AgentTeamTask)
        .join(AgentTeam, AgentTeamTask.team_id == AgentTeam.id)
        .filter(
            AgentTeam.user_id == int(user.id),
            AgentTeamTask.status.in_(("waiting_dependency", "queued")),
        )
        .count()
    )
    if queued_count + len(payload.tasks) > queue_limit:
        raise AgentTeamValidationError("团队任务数超过队列上限")
    member_keys = [item.member_key for item in payload.members]
    if len(member_keys) != len(set(member_keys)):
        raise AgentTeamValidationError("成员 member_key 不能重复")
    member_map = {item.member_key: item for item in payload.members}
    if not any(item.role == "worker" for item in payload.members):
        raise AgentTeamValidationError("团队必须至少包含一个实际执行工作的 worker 成员")
    if not any(member_map[item.member_key].role == "worker" for item in payload.tasks):
        raise AgentTeamValidationError("团队必须至少包含一个分派给 worker 的实际执行任务")
    if not any(item.role in {"verifier", "summarizer"} for item in payload.members):
        raise AgentTeamValidationError("团队必须至少包含一个 verifier 或 summarizer 成员")
    for item in payload.tasks:
        if item.member_key not in member_map:
            raise AgentTeamValidationError(f"任务 {item.task_key} 引用不存在成员 {item.member_key}")
        _validate_safe_input(item.input)
    _topological_order(payload.tasks)
    effective_max_active_children = min(
        int(payload.max_active_children),
        int(getattr(settings, "agent_team_max_active_children", 3)),
    )
    if _has_parallel_worker_tasks(payload) and effective_max_active_children < 2:
        raise AgentTeamValidationError("工作图包含可并行的多个 worker 任务，但有效并发上限不足 2")
    if payload.deadline_at is not None:
        deadline = payload.deadline_at
        if deadline.tzinfo is None:
            deadline = deadline.replace(tzinfo=timezone.utc)
        if deadline <= _now():
            raise AgentTeamValidationError("团队截止时间必须晚于当前时间")

    validated_members: dict[str, tuple[str, Optional[int], Optional[int], dict[str, Any]]] = {}
    for item in payload.members:
        if item.address.startswith("agent:"):
            from app.services.agent_mesh_service import agent_surface_target_error

            scope_error = agent_surface_target_error(db, user, payload.surface, item.address)
            if scope_error:
                raise AgentTeamAccessError(scope_error)
        _validate_safe_input(item.capabilities)
        if item.address.startswith("temporary:"):
            from app.core.permission_codes import PermissionCode
            from app.services.rbac_service import check_permission

            if not check_permission(db, int(user.id), PermissionCode.AGENT_CHAT):
                raise AgentTeamAccessError("当前账户没有 agent:chat 权限")
            definition = TemporaryAgentDefinition.model_validate(item.definition).model_dump()
            target = ("temporary", None, None, {
                "dispatch_state": "team_only",
                "temporary_definition": definition,
                "definition_checksum": temporary_definition_checksum(definition),
            })
        else:
            target = _validate_target(db, user, item.address)
        kind, template_id, version_id, _ = target
        if item.template_id is not None and item.template_id != template_id:
            raise AgentTeamValidationError(f"成员 {item.member_key} 的模板与已发布目标不匹配")
        if item.template_version_id is not None and item.template_version_id != version_id:
            raise AgentTeamValidationError(f"成员 {item.member_key} 的模板版本与已发布目标不匹配")
        validated_members[item.member_key] = target
    verification_member_keys = {item.member_key for item in payload.members if item.role in {"verifier", "summarizer"}}
    if not any(item.member_key in verification_member_keys for item in payload.tasks):
        raise AgentTeamValidationError("团队必须至少包含一个 verifier 或 summarizer 任务")
    _validate_verification_coverage(payload)
    for item in payload.tasks:
        _validate_task_scope(db, user, item, member_map[item.member_key].address)

    _ensure_session(db, user, surface=payload.surface, session_key=payload.session_id, title=payload.title)
    trace_id = f"team_{uuid.uuid4().hex}"
    effective_max_attempts = min(
        int(payload.max_attempts),
        int(getattr(settings, "agent_team_default_max_attempts", payload.max_attempts)),
    )
    team = AgentTeam(
        **current_attribution(int(user.id)),
        user_id=int(user.id),
        surface=payload.surface,
        session_key=payload.session_id,
        title=payload.title.strip(),
        objective=payload.objective.strip(),
        status="queued",
        max_active_children=effective_max_active_children,
        max_attempts=effective_max_attempts,
        priority=int(payload.priority),
        trace_id=trace_id,
        deadline_at=payload.deadline_at,
    )
    db.add(team)
    db.flush()
    member_rows: dict[str, AgentTeamMember] = {}
    for item in payload.members:
        kind, template_id, version_id, capabilities = validated_members[item.member_key]
        row = AgentTeamMember(
            team_id=int(team.id),
            member_key=item.member_key,
            display_name=item.display_name.strip(),
            address=item.address,
            kind=kind,
            role=item.role,
            template_id=item.template_id or template_id,
            template_version_id=item.template_version_id or version_id,
            capabilities_json=_json(
                {
                    **capabilities,
                    # 用户声明只作为审计信息保留，不能覆盖已发布版本的有效能力。
                    "requested_capabilities": _public(item.capabilities),
                }
            ),
            status="created",
        )
        db.add(row)
        db.flush()
        member_rows[item.member_key] = row
    for item in payload.tasks:
        status = "queued" if not item.depends_on else "waiting_dependency"
        row = AgentTeamTask(
            team_id=int(team.id),
            member_id=int(member_rows[item.member_key].id),
            task_key=item.task_key,
            title=item.title.strip(),
            instructions=item.instructions.strip(),
            dependency_keys_json=_json(item.depends_on),
            input_json=_json(item.input),
            status=status,
            priority=int(item.priority),
            # 团队级上限是整个工作图的硬上限，避免任务节点通过更大的
            # max_attempts 绕过团队重试预算；任务级值只能进一步收紧它。
            max_attempts=min(int(item.max_attempts), effective_max_attempts),
            next_attempt_at=_now() if status == "queued" else None,
        )
        db.add(row)
    _event(
        db,
        team,
        "team.created",
        to_status="queued",
        actor_address=f"user:{user.id}",
        detail={"task_count": len(payload.tasks), "origin_trace_id": payload.trace_id},
    )
    db.commit()
    db.refresh(team)
    return _team_out(db, team, include_events=True)


def create_team(db: Session, user: User, payload: AgentTeamCreateIn) -> dict[str, Any]:
    """拒绝由普通 HTTP 调用者直接创建团队；团队必须由小菱工具环节发起。"""
    raise AgentTeamAccessError("Agent 团队必须由小菱通过当前账号会话创建")


def create_team_from_xiaoling(
    db: Session,
    user: User,
    payload: AgentTeamCreateIn,
    *,
    supervisor_plan_sha256: str = "",
    supervisor_confirmed_by: Optional[int] = None,
) -> dict[str, Any]:
    """小菱唯一的团队创建入口；仍由 _create_team 执行完整账号与资源校验。"""
    from app.core.site_request_context import trusted_request_origin
    from app.services import agent_supervisor_service

    has_browser_tasks = any(task.input.get("operation") == "operate_current_page" for task in payload.tasks)
    # 仅页面团队需要认证版本；在 _create_team 刷新/提交前固定，模型 input 不能提供该值。
    browser_token_version = int(user.token_version or 0) if has_browser_tasks else None
    validate_task_member_references(payload)
    review = agent_supervisor_service.review_agent_team_plan(payload.model_dump(mode="json"))
    # 普通团队可先登记计划；只有可信审批上下文同时绑定摘要和账号才授予执行权限。
    has_confirmed_plan = (
        supervisor_plan_sha256 == review["plan_sha256"]
        and supervisor_confirmed_by == int(user.id)
    )
    if has_browser_tasks and review["needs_confirmation"] and not has_confirmed_plan:
        raise AgentTeamAccessError("监督子 Agent 要求当前账号确认该高风险或未分类团队任务")
    if supervisor_plan_sha256 and supervisor_plan_sha256 != review["plan_sha256"]:
        raise AgentTeamAccessError("监督子 Agent 计划摘要与团队任务不匹配")
    try:
        result = _create_team(db, user, payload)
    except Exception:
        db.rollback()
        raise
    team = db.get(AgentTeam, int(result["team_id"]))
    if team is None:
        db.rollback()
        raise AgentTeamError("团队创建后无法读取监督记录目标")
    authorized_fingerprints = [
        item["fingerprint"]
        for item in review["tasks"]
        if item["risk_level"] in {agent_supervisor_service.HIGH, agent_supervisor_service.CRITICAL}
    ]
    plan_event = _event(
        db,
        team,
        "supervisor.plan_reviewed",
        actor_address="agent:supervisor",
        detail={
            "decision": review["decision"],
            "risk_level": review["risk_level"],
            "plan_sha256": review["plan_sha256"],
            "tasks": review["tasks"],
            "confirmed_by_user_id": int(user.id) if review["needs_confirmation"] and has_confirmed_plan else None,
            "authorized_high_risk_fingerprints": authorized_fingerprints,
            # 仅服务端可信来源；不得从model/task input赋值或送入模型上下文。
            "site_request_origin": trusted_request_origin(),
        },
    )
    if has_browser_tasks:
        # _event 会脱敏 token 字段；只在服务端持久记录保留原始版本，公开投影仍脱敏。
        plan_event.detail_json = _json({
            **_unjson(plan_event.detail_json, {}), "browser_token_version": browser_token_version,
        })
    db.commit()
    db.refresh(team)
    # 首次返回与后续查询统一使用数据库持久值，避免内存默认时间保留额外时区。
    db.refresh(plan_event)
    result = _team_out(db, team, include_events=True)
    audit_service.log(
        db,
        user,
        "agent_team_create",
        target_type="agent_team",
        target_id=str(result.get("team_id", "")),
        detail="小菱创建多 Agent 团队",
    )
    observe_event("team_created", labels={"surface": str(payload.surface)})
    return result


def record_supervisor_task_review(
    db: Session,
    *,
    team_id: int,
    task_id: Optional[int],
    phase: str,
    review: dict[str, Any],
    detail: Optional[dict[str, Any]] = None,
) -> None:
    """把监督子 Agent 的任务前/后复核追加到团队审计时间线。"""
    team = db.get(AgentTeam, int(team_id))
    task = db.get(AgentTeamTask, int(task_id)) if task_id is not None else None
    if team is None or (task_id is not None and (task is None or int(task.team_id) != int(team.id))):
        raise AgentTeamNotFoundError("监督记录目标不存在或不属于当前团队")
    member = db.get(AgentTeamMember, task.member_id) if task is not None else None
    _event(
        db,
        team,
        f"supervisor.{phase}",
        task=task,
        member=member,
        actor_address="agent:supervisor",
        detail={"review": review, **(detail or {})},
    )
    db.commit()


def list_teams(
    db: Session,
    user: User,
    *,
    surface: str = "",
    session_id: str = "",
    status: str = "",
    limit: int = 50,
    offset: int = 0,
) -> dict[str, Any]:
    query = db.query(
        AgentTeam.id, AgentTeam.user_id, AgentTeam.surface, AgentTeam.session_key, AgentTeam.title,
        AgentTeam.objective, AgentTeam.status, AgentTeam.max_active_children, AgentTeam.max_attempts,
        AgentTeam.priority, AgentTeam.trace_id, AgentTeam.deadline_at, AgentTeam.started_at,
        AgentTeam.completed_at, AgentTeam.create_time, AgentTeam.update_time, AgentTeam.archived_at,
        AgentTeam.agent_run_id, AgentTeam.root_agent_run_id,
    ).filter(AgentTeam.user_id == int(user.id))
    if not _is_admin(db, user):
        query = query.filter(AgentTeam.surface == "user")
    if surface:
        _assert_surface(db, user, surface)
        query = query.filter(AgentTeam.surface == surface)
    if session_id:
        query = query.filter(AgentTeam.session_key == session_id)
    if status:
        query = query.filter(AgentTeam.status == status)
    total = query.count()
    rows = query.order_by(AgentTeam.id.desc()).offset(max(0, offset)).limit(min(max(1, limit), 100)).all()
    status_totals: dict[int, dict[str, int]] = {int(row.id): {} for row in rows}
    if rows:
        task_totals = db.query(
            AgentTeamTask.team_id, AgentTeamTask.status, func.count(AgentTeamTask.id),
        ).filter(AgentTeamTask.team_id.in_(status_totals)).group_by(
            AgentTeamTask.team_id, AgentTeamTask.status,
        ).all()
        for team_id, task_status, count in task_totals:
            status_totals[int(team_id)][str(task_status)] = int(count)
    parents = _parent_run_ids(db, rows)
    return {
        "items": [_team_metadata_out(row, _task_counts_from_status_totals(status_totals[int(row.id)]),
                                    parents.get(row.id)) for row in rows],
        "total": total,
    }


def get_team(db: Session, user: User, team_id: int) -> dict[str, Any]:
    return _team_out(db, _team_or_raise(db, user, team_id), include_events=True)


def _redacted_root(stored_result: Any, redact: Any) -> Any:
    """重新取一份完整脱敏后的根结果，供越界定位后回退使用。"""
    return redact(_unjson(stored_result, {}))


def _walk_valid_prefix(
    root: Any, result_path: str, result_indices: Optional[list[int]], result_part: str,
) -> tuple[Any, list[int], str]:
    """沿请求的路径/索引尽量往下走，在第一处无法解析的位置停在最深的有效上一层。

    返回 (该层的值, 到达该层的索引引用, 到达该层的 JSON Pointer)。
    """
    value = root
    indices: list[int] = []
    tokens: list[str] = []
    steps: list[tuple[str, Optional[int]]] = []
    if result_path:
        steps = [(token, None) for token in result_path.split("/")[1:]]
    else:
        steps = [("", index) for index in (result_indices or [])]
    for position, (token, index) in enumerate(steps):
        try:
            if index is not None:
                if isinstance(value, dict):
                    key = list(value)[index]
                    child = value[key]
                    token_text = str(key).replace("~", "~0").replace("/", "~1")
                elif isinstance(value, list):
                    child = value[index]
                    token_text = str(index)
                else:
                    break
                if not isinstance(child, (dict, list)):
                    break
                value, indices = child, indices + [index]
                tokens.append(token_text)
                continue
            if re.search(r"~(?![01])", token):
                break
            key = token.replace("~1", "/").replace("~0", "~")
            if isinstance(value, dict) and key in value:
                child = value[key]
                if not isinstance(child, (dict, list)):
                    break
                indices.append(list(value).index(key))
                value = child
            elif isinstance(value, list) and key.isdecimal() and int(key) < len(value):
                child = value[int(key)]
                if not isinstance(child, (dict, list)):
                    break
                indices.append(int(key))
                value = child
            else:
                break
            tokens.append(token)
        except (IndexError, KeyError, ValueError):
            break
    return value, indices[:32], ("/" + "/".join(tokens)) if tokens else ""


def get_team_result_page(db: Session, user: User, team_id: int, task_id: Optional[int] = None, *,
                         result_scope: str = "task",
                         result_path: str = "", result_indices: Optional[list[int]] = None,
                         result_part: str = "value", offset: int = 0, limit: int = 20) -> dict[str, Any]:
    """当前账号任务/团队账本原值分页；所有作用域均先完整脱敏再定位。"""
    from app.services.agent_responses_service import redact_agent_model_context_value

    team = _team_or_raise(db, user, team_id)
    if (result_scope not in {"task", "team_summary", "team_error"}
            or (result_scope == "task") != (task_id is not None)):
        raise AgentTeamValidationError("结果作用域与task_id不匹配")
    source = {"team_id": int(team.id), "result_scope": result_scope}
    notes: list[str] = []
    if result_path and result_indices:
        # 两种定位方式互斥；模型同时给出时以更精确的 JSON Pointer 为准，不让一次笔误变成失败。
        result_indices = None
        if result_part == "key":
            result_part = "value"
        notes.append("同时给出 result_path 与 result_indices，已按 result_path 读取")
    if result_scope == "task":
        task = db.query(AgentTeamTask).filter_by(team_id=team.id, id=task_id).first()
        if task is None:
            raise AgentTeamNotFoundError("任务不属于当前团队或不存在")
        source["task_id"] = int(task.id)
        stored_result = task.result_json
    else:
        stored_result = team.summary_json if result_scope == "team_summary" else team.error_json
    if (not isinstance(result_path, str) or len(result_path) > 1000
            or result_path and not result_path.startswith("/") or offset < 0 or not 1 <= limit <= 20
            or result_part not in {"key", "value"}
            or result_indices is not None and (
                not isinstance(result_indices, list) or len(result_indices) > 32 or result_path
                or any(type(index) is not int or not 0 <= index <= 2147483647 for index in result_indices))
            or result_part == "key" and not result_indices):
        raise AgentTeamValidationError(
            "结果路径或分页参数无效：result_path 须为以 / 开头的 JSON Pointer（如 /evidence/0）或留空；"
            "result_indices 与 result_path 互斥、最多 32 个非负整数；limit 取 1-20；"
            "result_part 只能为 value 或 key（key 需配合 result_indices）。"
        )
    value = redact_agent_model_context_value(_unjson(stored_result, {}))
    indices: list[int] = []

    def _path_hint(container: Any) -> str:
        # 只给出当前层可用键/长度，帮助模型改正路径；不泄露任何值。
        if isinstance(container, dict):
            keys = [str(key) for key in list(container)[:20]]
            more = "…" if len(container) > 20 else ""
            return f"；该层可用键：{', '.join(keys) or '（空对象）'}{more}"
        if isinstance(container, list):
            return f"；该层是长度为 {len(container)} 的数组，索引范围 0-{max(0, len(container) - 1)}"
        return "；该层已是标量值，不能继续下钻"

    resolved_path = result_path
    try:
        for token in result_path.split("/")[1:] if result_path else []:
            if re.search(r"~(?![01])", token):
                raise KeyError(token)
            key = token.replace("~1", "/").replace("~0", "~")
            if isinstance(value, dict):
                indices.append(list(value).index(key))
                value = value[key]
            elif isinstance(value, list) and key.isdecimal():
                indices.append(int(key))
                value = value[int(key)]
            else:
                raise KeyError(key)
        for position, index in enumerate(result_indices or []):
            indices.append(index)
            if isinstance(value, dict):
                key = list(value)[index]
                value = key if result_part == "key" and position == len(result_indices) - 1 else value[key]
            elif isinstance(value, list) and (result_part == "value" or position < len(result_indices) - 1):
                value = value[index]
            else:
                raise KeyError(index)
        if len(indices) > 32:
            raise ValueError("引用深度超限")
    except (KeyError, IndexError, ValueError):
        # 指向不存在的位置时不报错：回到能解析到的最深一层，并列出该层可用键/长度，
        # 让这一次读取就带回有用内容，而不是多一轮“失败→重试”。
        value = _redacted_root(stored_result, redact_agent_model_context_value)
        indices = []
        resolved_path = ""
        walked = _walk_valid_prefix(value, result_path, result_indices, result_part)
        value, indices, resolved_path = walked
        notes.append(
            f"请求的位置不存在，已改为读取最近的有效上一层{_path_hint(value)}"
        )
        result_part = "value"
    output = {**source, "result_path": resolved_path,
              "result_indices": indices, "result_part": result_part}
    if notes:
        output["notes"] = notes
    if isinstance(value, str):
        end = min(len(value), offset + 2000)
        output.update(text=value[offset:end], total=len(value))
    elif isinstance(value, (dict, list)):
        children = list(value.items()) if isinstance(value, dict) else list(enumerate(value))
        end = min(len(children), offset + limit)
        items, entries = [], []
        oversized_keys = any(len(str(key).encode()) > 100 for key, _ in children[offset:end])
        for index, (key, child) in enumerate(children[offset:end], start=offset):
            locator = indices + [index]
            if len(locator) > 32:
                raise AgentTeamValidationError("结果引用深度超限")
            projected = project_team_result(child, team_id=team.id, task_id=task_id, result_scope=result_scope,
                                            result_indices=locator, budget=1024)
            items.append((key, projected))
            if oversized_keys:
                entries.append({
                    "index": index, "key": key if len(str(key).encode()) <= 100 else None,
                    "key_length": len(str(key)), "value": projected,
                    "key_reference": {"tool": "get_agent_team", **source, "result_indices": locator,
                                      "result_part": "key", "offset": 0, "limit": 20},
                })
        output["total"] = len(children)
        if oversized_keys:
            output.update(entries=entries, container_type="dict")
        else:
            output["items"] = dict(items) if isinstance(value, dict) else [child for _, child in items]
    else:
        end = 1
        output.update(value=value, total=1)
    output.update(has_more=end < output["total"], next_offset=end if end < output["total"] else None)
    return output


def list_team_events(
    db: Session,
    user: User,
    team_id: int,
    *,
    after_id: int = 0,
    limit: int = 200,
) -> dict[str, Any]:
    """增量读取团队事件账本,支撑前端实时可视化(思考城市/悬浮窗时间线)。

    只返回 after_id 之后的新事件,避免前端每秒轮询全量 team+events+messages。
    """
    team = _team_or_raise(db, user, team_id)
    page_size = min(max(1, int(limit)), 500)
    query = db.query(AgentTeamEvent).filter(AgentTeamEvent.team_id == int(team.id))
    if int(after_id or 0) > 0:
        query = query.filter(AgentTeamEvent.id > int(after_id))
    rows = query.order_by(AgentTeamEvent.id.asc()).limit(page_size + 1).all()
    has_more = len(rows) > page_size
    page_rows = rows[:page_size]
    items = [_serialize_event(row) for row in page_rows]
    next_after_id = int(page_rows[-1].id) if page_rows else int(after_id or 0)
    return {
        "items": items,
        "has_more": has_more,
        "next_after_id": next_after_id,
        "page_size": page_size,
        "team_status": team.status,
    }


def list_team_messages(
    db: Session,
    user: User,
    team_id: int,
    *,
    before_id: int = 0,
    limit: int = 500,
) -> dict[str, Any]:
    team = _team_or_raise(db, user, team_id)
    return _team_message_page(db, team, before_id=before_id, limit=limit)


def _locked_team_tasks(db: Session, team: AgentTeam) -> list[AgentTeamTask]:
    """在已持有父团队锁的事务内读取任务最新状态，保留本事务尚未刷新的变更。"""

    db.flush()
    return (
        db.query(AgentTeamTask)
        .filter(AgentTeamTask.team_id == team.id)
        .order_by(AgentTeamTask.id.asc())
        .populate_existing()
        .with_for_update()
        .all()
    )


def _accepts_review_focus(address: str, task: AgentTeamTask, data: dict) -> bool:
    """Return whether this reviewer consumes instructions; reject non-review teams as a whole."""
    if not isinstance(data, dict) or any(key in data for key in (
        "capability", "target_url", "remote_target_url", "action", "command", "args", "url",
    )):
        raise AgentTeamValidationError("当前团队含静态审查范围以外的操作")
    op = data.get("operation")
    if address == "agent:code_reviewer" and op in (None, "review_code"):
        return True
    if address == "agent:project_analyzer" and op in (None, "inspect_project"):
        # A fixed project listing supplies evidence but cannot incorporate natural language.
        return op is None and not data.get("project_id")
    if address == "agent:reporter" and op in (None, "summary"):
        return False
    if address.startswith("temporary:") and op in (None, "analyze", "answer_question", "verify_results"):
        if op != "verify_results" or _unjson(task.dependency_keys_json, []):
            return True
    raise AgentTeamValidationError("只有静态审查团队支持在执行中调整关注点")


def is_static_review_verification(db: Session, owner_id: int, team_id: int, task_id: int) -> bool:
    """Select tool-free verification only for a persisted, exclusively static team."""
    rows = (
        db.query(AgentTeamTask, AgentTeamMember.address)
        .join(AgentTeam, AgentTeam.id == AgentTeamTask.team_id)
        .join(AgentTeamMember, and_(AgentTeamMember.id == AgentTeamTask.member_id,
                                    AgentTeamMember.team_id == AgentTeam.id))
        .filter(AgentTeam.id == team_id, AgentTeam.user_id == owner_id)
        .all()
    )
    found = False
    for task, address in rows:
        data = _unjson(task.input_json, {})
        try:
            _accepts_review_focus(address, task, data)
        except AgentTeamValidationError:
            return False
        if task.id == task_id and address.startswith("temporary:") and data.get("operation") == "verify_results":
            found = True
    return found


def is_site_verification_task(db: Session, owner_id: int, team_id: int, task_id: int) -> bool:
    """仅当核验任务的上游依赖包含站点执行或页面操作时，才路由到 site_agent_service。"""
    task = (
        db.query(AgentTeamTask)
        .join(AgentTeam, AgentTeam.id == AgentTeamTask.team_id)
        .filter(
            AgentTeam.id == team_id,
            AgentTeam.user_id == owner_id,
            AgentTeamTask.id == task_id,
        )
        .first()
    )
    if task is None:
        return False
    dependencies = _unjson(task.dependency_keys_json, [])
    if not isinstance(dependencies, list) or not dependencies:
        return False
    wanted = [str(key) for key in dependencies if isinstance(key, str) and key]
    if not wanted:
        return False
    upstream_rows = (
        db.query(AgentTeamTask.input_json, AgentTeamMember.address)
        .join(
            AgentTeamMember,
            and_(
                AgentTeamMember.id == AgentTeamTask.member_id,
                AgentTeamMember.team_id == AgentTeamTask.team_id,
            ),
        )
        .filter(
            AgentTeamTask.team_id == team_id,
            AgentTeamTask.task_key.in_(wanted),
        )
        .all()
    )
    for input_json, address in upstream_rows:
        if address == "agent:site_operator":
            return True
        upstream_input = _unjson(input_json, {})
        if isinstance(upstream_input, Mapping) and upstream_input.get("operation") in {
            "execute_capability",
            "operate_current_page",
        }:
            return True
    return False


def record_review_steering(db: Session, user: User, team_id: int, note: AgentTeamSteeringIn) -> dict:
    """Serialize with claiming/cancellation; an acknowledgement never rewrites leased work."""
    team = _team_or_raise(db, user, team_id, lock=True)
    if (team.surface, team.session_key) != (note.surface, note.session_id):
        raise AgentTeamAccessError("团队与当前会话不匹配")
    fingerprint = hashlib.sha256(note.text.encode()).hexdigest()
    prior = db.query(AgentTeamEvent).filter_by(
        team_id=team.id, event_type="team.steering", message_id=note.request_id,
    ).with_for_update().first()
    if prior:
        saved = _unjson(prior.detail_json, {})
        if saved.get("digest") != fingerprint:
            raise AgentTeamLeaseError("该请求编号已用于另一条补充说明")
        return {k: saved[k] for k in ("team_id", "request_id", "text", "status", "affected_tasks")}
    require_parent_run_not_stopped(db, team)
    if team.status in _TERMINAL_TEAM:
        raise AgentTeamLeaseError("团队已结束，无法继续插话")
    tasks = _locked_team_tasks(db, team)
    members = dict(db.query(AgentTeamMember.id, AgentTeamMember.address).filter_by(team_id=team.id).all())
    addition = f"用户补充的审查关注点：{note.text}"
    ready = []
    for task in tasks:
        address = members.get(task.member_id, "")
        data = _unjson(task.input_json, {})
        if not _accepts_review_focus(address, task, data):
            continue
        if task.attempt_count or task.status not in {"queued", "waiting_dependency"}:
            continue
        if len(task.instructions) + 2 + len(addition) > 12000:
            raise AgentTeamValidationError("补充说明超过任务长度限制，请缩短后再发送")
        ready.append((task, address, data))
    for task, address, data in ready:
        task.instructions += f"\n\n{addition}"
        if address == "agent:code_reviewer":
            # review_code consumes rules separately from the task's planning instructions.
            rules = data.get("rules")
            data["rules"] = [*rules, addition] if isinstance(rules, list) else f"{rules or '通用质量审查'}\n{addition}"
            task.input_json = _json(data)
    receipt = {
        "team_id": str(team.id), "request_id": note.request_id, "text": _public(note.text),
        "status": "recorded", "affected_tasks": len(ready),
    }
    _event(db, team, "team.steering", actor_address=f"user:{user.id}", message_id=note.request_id,
           detail={**receipt, "digest": fingerprint})
    db.commit()
    return receipt


def _user_cancelled_task(task: AgentTeamTask) -> bool:
    """单个成员任务被用户/小菱按指令停止（而非整队取消或失败）。"""
    if task.status != "cancelled":
        return False
    errors = _unjson(task.errors_json, [])
    return isinstance(errors, list) and any(
        isinstance(item, dict) and item.get("code") == "task_cancelled_by_instruction" for item in errors
    )


def _promote_dependencies(db: Session, team: AgentTeam) -> None:
    tasks = _locked_team_tasks(db, team)
    by_key = {row.task_key: row for row in tasks}
    members = {
        int(item.id): item
        for item in db.query(AgentTeamMember).filter(AgentTeamMember.team_id == team.id).all()
    }
    terminal_dependency_states = {"completed", "failed", "blocked", "dead_letter", "cancelled", "expired"}
    failed_dependency_states = terminal_dependency_states - {"completed"}
    now = _now()
    changed = False
    while True:
        wave_changed = False
        for row in tasks:
            if row.status != "waiting_dependency":
                continue
            deps = _unjson(row.dependency_keys_json, [])
            dep_rows = [by_key.get(str(key)) for key in deps]
            member = members.get(int(row.member_id))
            is_summarizer = bool(member and member.role == "summarizer")
            if member and member.role == "verifier" and dep_rows and all(dep is not None for dep in dep_rows):
                # 被指令停止的成员不算失败：核验成员只核验其余已交付的结果。
                live = [dep for dep in dep_rows if not _user_cancelled_task(dep)]
                if live:
                    dep_rows = live
            if any(dep is None for dep in dep_rows):
                row.status = "blocked"
                row.completed_at = now
                row.next_attempt_at = None
                row.errors_json = _json([{"code": "missing_dependency", "message": "依赖任务不存在"}])
                wave_changed = True
            elif not is_summarizer and any(dep.status in failed_dependency_states for dep in dep_rows):
                previous = row.status
                row.status = "blocked"
                row.completed_at = now
                row.next_attempt_at = None
                row.errors_json = _json([{"code": "dependency_failed", "message": "前置任务失败，任务被阻断"}])
                _event(
                    db,
                    team,
                    "task.blocked",
                    task=row,
                    from_status=previous,
                    to_status="blocked",
                    detail={"depends_on": deps},
                )
                wave_changed = True
            elif all(dep.status in terminal_dependency_states for dep in dep_rows) and (
                all(dep.status == "completed" for dep in dep_rows) or is_summarizer
            ):
                previous = row.status
                row.status = "queued"
                row.next_attempt_at = now
                _event(
                    db,
                    team,
                    "task.queued",
                    task=row,
                    from_status=previous,
                    to_status="queued",
                    detail={
                        "reason": "dependencies_completed"
                        if all(dep.status == "completed" for dep in dep_rows)
                        else "dependencies_terminal_partial"
                    },
                )
                wave_changed = True
        changed = changed or wave_changed
        if not wave_changed:
            break
    if changed:
        db.flush()


def _refresh_member_statuses(db: Session, team: AgentTeam, *, reclaim: bool = False) -> None:
    members = db.query(AgentTeamMember).filter(AgentTeamMember.team_id == team.id).all()
    tasks = db.query(AgentTeamTask).filter(AgentTeamTask.team_id == team.id).all()
    by_member: dict[int, list[AgentTeamTask]] = {}
    for task in tasks:
        by_member.setdefault(int(task.member_id), []).append(task)
    now = _now()
    for member in members:
        member_tasks = by_member.get(int(member.id), [])
        statuses = {item.status for item in member_tasks}
        if reclaim:
            member.status = "reclaimed"
            member.completed_at = member.completed_at or now
        elif "running" in statuses:
            member.status = "running"
            member.started_at = member.started_at or now
        elif statuses & {"failed", "dead_letter", "blocked", "expired"}:
            member.status = "failed"
            member.completed_at = member.completed_at or now
        elif member_tasks and all(item.status == "completed" for item in member_tasks):
            member.status = "completed"
            member.completed_at = member.completed_at or now
        elif statuses & {"queued", "waiting_dependency"}:
            member.status = "queued"
            member.completed_at = None
        elif statuses and statuses <= {"cancelled"}:
            member.status = "reclaimed"
            member.completed_at = member.completed_at or now
        else:
            member.status = "created"


def _refresh_team_status(db: Session, team: AgentTeam) -> None:
    if team.status in _TERMINAL_TEAM:
        return
    tasks = _locked_team_tasks(db, team)
    if not tasks:
        return
    members = {
        int(item.id): item for item in db.query(AgentTeamMember).filter(AgentTeamMember.team_id == team.id).all()
    }
    previous = team.status
    running = [item for item in tasks if item.status == "running"]
    failed = [item for item in tasks if item.status in {"failed", "dead_letter", "blocked", "expired"}]
    verification = [
        item
        for item in tasks
        if (members.get(int(item.member_id)) and members[int(item.member_id)].role in {"verifier", "summarizer"})
    ]
    pending_summarizers = [
        item
        for item in tasks
        if members.get(int(item.member_id))
        and members[int(item.member_id)].role == "summarizer"
        and item.status in {"waiting_dependency", "queued", "running"}
    ]
    workers = [item for item in tasks if item not in verification]

    def _done(item: AgentTeamTask) -> bool:
        return item.status == "completed" or _user_cancelled_task(item)

    if workers and all(_user_cancelled_task(item) for item in workers) and not running:
        # 所有工作成员都被指令停止：整队按取消收口，不再让核验/汇总空跑。
        now = _now()
        for task in tasks:
            if task.status in _TERMINAL_TASK:
                continue
            task.status = "cancelled"
            task.completed_at = now
            task.next_attempt_at = None
            task.lease_token = None
            task.lease_expires_at = None
        team.status = "cancelled"
        team.completed_at = team.completed_at or now
        team.error_json = _json({"reason": "all_tasks_cancelled_by_instruction"})
        if previous != team.status:
            _event(db, team, "team.status_changed", from_status=previous, to_status=team.status,
                   detail={"counts": _task_counts(tasks)})
        _persist_terminal_team_notification(db, team, now=now)
        return

    # 有 summarizer 终点时不再 fail-fast：独立工作节点继续执行，只有依赖失败节点的
    # 后继由 _promote_dependencies 阻断；summarizer 汇总已交付部分并如实列出缺口。
    # 仅有 verifier 的团队无法消费部分结果，仍按 fail-fast 停止新工作。
    if not verification or (failed and not pending_summarizers):
        failed_keys = [item.task_key for item in failed]
        now = _now()
        for task in tasks:
            if task.status not in {"queued", "waiting_dependency"}:
                continue
            if task in pending_summarizers:
                continue
            previous_status = task.status
            task.status = "blocked"
            task.completed_at = now
            task.next_attempt_at = None
            task.lease_token = None
            task.lease_expires_at = None
            errors = _unjson(task.errors_json, [])
            errors = errors if isinstance(errors, list) else []
            failure = {
                "code": "team_failed",
                "message": "团队存在不可恢复失败，按 fail-fast 策略阻断其他工作任务",
                "failed_tasks": failed_keys,
            }
            if not verification:
                failure["reason"] = "missing_verifier_or_summarizer"
            task.errors_json = _json([*errors, failure][-20:])
            _event(
                db,
                team,
                "task.blocked",
                task=task,
                member=members.get(int(task.member_id)),
                from_status=previous_status,
                to_status="blocked",
                detail={"reason": "team_failed_preserve_summarizer", "failed_tasks": failed_keys},
            )
            failed.append(task)

    if not verification and not running:
        team.status = "failed"
        team.completed_at = team.completed_at or _now()
        team.error_json = _json({"reason": "missing_verifier_or_summarizer"})
    elif all(_done(item) for item in tasks) and all(item.status == "completed" for item in verification):
        team.status = "completed"
        team.completed_at = team.completed_at or _now()
        verification_results = [
            {"task_key": item.task_key, "result": project_team_result(
                _unjson(item.result_json, {}), team_id=team.id, task_id=item.id,
            )} for item in verification
        ]
        cancelled_keys = [item.task_key for item in tasks if _user_cancelled_task(item)]
        team.summary_json = _json(
            {
                "completed_tasks": sum(item.status == "completed" for item in tasks),
                **({"partial": True, "cancelled_tasks": cancelled_keys} if cancelled_keys else {}),
                "verification_results": verification_results,
                "final_result": verification_results[-1]["result"] if verification_results else {},
            }
        )
    elif failed and any(item.status in {"queued", "waiting_dependency", "running"} for item in workers):
        team.status = "running"
        team.started_at = team.started_at or _now()
    elif failed and pending_summarizers and not running:
        # A failed worker closes new work but leaves a declared summary endpoint
        # schedulable. It receives terminal dependency results and must report the
        # omissions instead of silently discarding completed sibling work.
        team.status = "verifying"
        team.started_at = team.started_at or _now()
    elif failed and not running:
        # 只有成员明确报告 blocked（缺合同/缺授权/需人工）时整队收口为 blocked；
        # 任何真实执行失败仍是 failed。
        root_failures = [item for item in failed if item.status != "blocked"]
        completed_summarizers = [
            item for item in tasks
            if members.get(int(item.member_id))
            and members[int(item.member_id)].role == "summarizer"
            and item.status == "completed"
        ]
        completed_verification = [item for item in verification if item.status == "completed"]
        # 部分完成算成功：至少一个工作节点交付且终点核验/汇总已完成。
        partial_success = bool(completed_verification) and any(item.status == "completed" for item in workers)
        team.status = "completed" if partial_success else ("failed" if root_failures else "blocked")
        team.completed_at = team.completed_at or _now()
        if completed_summarizers or partial_success:
            verification_results = [
                {"task_key": item.task_key, "result": project_team_result(
                    _unjson(item.result_json, {}), team_id=team.id, task_id=item.id,
                )}
                for item in verification
                if item.status == "completed"
            ]
            failed_task_keys = [
                item.task_key for item in tasks if item.status in {"failed", "dead_letter", "expired"}
            ]
            blocked_task_keys = [item.task_key for item in tasks if item.status == "blocked"]
            team.summary_json = _json(
                {
                    "partial": True,
                    "completed_tasks": sum(item.status == "completed" for item in tasks),
                    "failed_tasks": failed_task_keys,
                    "blocked_tasks": blocked_task_keys,
                    "verification_results": verification_results,
                    "final_result": _public(_unjson(
                        (completed_summarizers or completed_verification)[-1].result_json, {},
                    )),
                }
            )
        team.error_json = _json(
            {
                "failed_tasks": [item.task_key for item in failed],
                "errors": [_public(_unjson(item.errors_json, [])) for item in failed],
            }
        )
    elif (
        verification
        and all(_done(item) for item in workers)
        and any(item.status in {"waiting_dependency", "queued", "running"} for item in verification)
    ):
        team.status = "verifying"
        team.started_at = team.started_at or _now()
    elif running:
        team.status = "running"
        team.started_at = team.started_at or _now()
    else:
        team.status = "queued"

    if previous != team.status:
        _event(
            db,
            team,
            "team.status_changed",
            from_status=previous,
            to_status=team.status,
            detail={"counts": _task_counts(tasks)},
        )

    if team.status in {"completed", "failed", "blocked"}:
        _persist_terminal_team_notification(db, team, now=_now())


def _mesh_ready(db: Session) -> bool:
    # 复用当前事务连接；从 Engine 另取连接会在 SQLite 内存库中回滚同一底层事务。
    return bool(sa_inspect(db.connection()).has_table(AgentMeshMessage.__tablename__))


def _request_message_id(team: AgentTeam, task: AgentTeamTask) -> str:
    return f"team-{team.id}-task-{task.id}-attempt-{task.attempt_count}-request"


def _team_execution_generation(db: Session, team_id: int) -> int:
    """每次用户重试形成新的通知代次；同一代次内重放保持幂等。"""

    count = db.query(func.count(AgentTeamEvent.id)).filter(
        AgentTeamEvent.team_id == int(team_id),
        AgentTeamEvent.event_type == "team.retry_requested",
    ).scalar()
    return int(count or 0)


def _mesh_event(
    db: Session,
    *,
    team: AgentTeam,
    message_id: str,
    status: str,
    actor: str,
    detail: Optional[dict[str, Any]] = None,
) -> None:
    db.add(
        AgentMeshMessageEvent(
            message_id=message_id,
            user_id=int(team.user_id),
            trace_id=team.trace_id,
            status=status,
            actor_address=actor,
            detail_json=_json(_public(detail or {})),
        )
    )


def _persist_task_request_message(
    db: Session,
    team: AgentTeam,
    task: AgentTeamTask,
    member: Optional[AgentTeamMember],
    *,
    lease_token: str,
    lease_expires_at: datetime,
    dependency_context: dict[str, Any],
) -> str:
    if not _mesh_ready(db):
        return ""
    message_id = _request_message_id(team, task)
    existing = db.query(AgentMeshMessage).filter(AgentMeshMessage.message_id == message_id).first()
    if existing is not None:
        return existing.message_id
    now = _now()
    raw_input = _unjson(task.input_json, {})
    context = {
        "team_id": int(team.id),
        "task_id": int(task.id),
        "member_id": int(task.member_id),
        "source_revision_id": raw_input.get("source_revision_id") if isinstance(raw_input, dict) else None,
        "run_id": team.trace_id,
        "member_snapshot": _member_release_snapshot(member),
    }
    row = AgentMeshMessage(
        **{**model_attribution(team), "agent_team_id": int(team.id), "agent_team_task_id": int(task.id)},
        message_id=message_id,
        user_id=int(team.user_id),
        schema_version="1.0",
        idempotency_key=message_id,
        trace_id=team.trace_id,
        correlation_id=f"team:{team.id}:task:{task.id}",
        causation_id="",
        sent_from=f"session:{team.surface}:{team.session_key}",
        send_to=member.address if member else "agent:orchestrator",
        message_type="task.request",
        priority="normal",
        subject=task.title[:240],
        payload_json=_json(
            _public(
                {
                    "title": task.title,
                    "instructions": task.instructions,
                    "input": raw_input,
                    "dependency_context": dependency_context,
                    "member_snapshot": _member_release_snapshot(member),
                }
            )
        ),
        context_json=_json(context),
        artifacts_json="[]",
        errors_json="[]",
        status="processing",
        requires_ack=0,
        max_attempts=1,
        attempt_count=1,
        delivered_at=now,
        acknowledged_at=now,
        processing_at=now,
        lease_token=lease_token,
        lease_expires_at=lease_expires_at,
    )
    db.add(row)
    _mesh_event(db, team=team, message_id=message_id, status="queued", actor=row.sent_from)
    _mesh_event(db, team=team, message_id=message_id, status="delivered", actor=row.send_to)
    _mesh_event(db, team=team, message_id=message_id, status="processing", actor=row.send_to)
    return message_id


def _mark_task_request_terminal(
    db: Session,
    team: AgentTeam,
    task: AgentTeamTask,
    member: Optional[AgentTeamMember],
    *,
    success: bool,
    error: str,
    now: datetime,
    status: str | None = None,
) -> str:
    """把本次任务请求消息收口到与业务一致的终态；已是终态的投递记录不再覆盖。"""
    if not _mesh_ready(db):
        return ""
    message_id = _request_message_id(team, task)
    # 团队锁只串行化团队执行器，不能代替消息行锁。先刷新本事务待写数据，
    # 再读取持久终态，避免 Session 缓存的 processing 覆盖已提交的 dead_letter。
    db.flush()
    row = (
        db.query(AgentMeshMessage)
        .filter(
            AgentMeshMessage.message_id == message_id,
            AgentMeshMessage.user_id == int(team.user_id),
            AgentMeshMessage.trace_id == team.trace_id,
            AgentMeshMessage.sent_from == f"session:{team.surface}:{team.session_key}",
        )
        .with_for_update()
        .populate_existing()
        .first()
    )
    if row is None:
        return ""
    if row.status in _REQUEST_TERMINAL_STATUSES:
        return message_id
    row.status = status or ("completed" if success else "failed")
    row.completed_at = now
    row.lease_token = None
    row.lease_expires_at = None
    row.next_attempt_at = None
    row.last_error = "" if success else error[:2000]
    _mesh_event(
        db,
        team=team,
        message_id=message_id,
        status=row.status,
        actor=member.address if member else "system:agent_team",
        detail={"error": error if not success else ""},
    )
    return message_id


def _terminal_message_attribution(db: Session, team: AgentTeam, causation_id: str) -> dict[str, int]:
    source = db.query(AgentMeshMessage).filter(
        AgentMeshMessage.message_id == causation_id, AgentMeshMessage.user_id == team.user_id,
    ).first() if causation_id else None
    return model_attribution(source) if source is not None else {
        **model_attribution(team), "agent_team_id": int(team.id),
    }


def _add_terminal_mesh_message(
    db: Session,
    team: AgentTeam,
    *,
    message_id: str,
    sent_from: str,
    send_to: str,
    message_type: str,
    subject: str,
    payload: dict[str, Any],
    context: dict[str, Any],
    artifacts: list[Any],
    errors: list[Any],
    success: bool,
    causation_id: str,
    now: datetime,
    deliver_to_session: bool = True,
) -> None:
    existing = db.query(AgentMeshMessage).filter(
        AgentMeshMessage.message_id == message_id,
    ).first()
    if existing is not None:
        return
    status = "completed" if success else "failed"
    # 需要回投给发起会话的汇总进入 inbox 生命周期；成员间移交和逐任务结果
    # 保持终态并留在团队账本，由团队终态汇总统一触发一次会话续跑。
    session_delivery = send_to.startswith("session:") and deliver_to_session
    if session_delivery:
        status = "queued"
    elif (
        send_to.startswith("session:")
        and isinstance(context, dict)
        and context.get("suppressed_after_parent_stop") is True
    ):
        # A worker can finish after the user stopped its parent response. Keep
        # the result in the team ledger, but persist its session receipt as
        # cancelled so no inbox recovery path can resume Xiaoling from it.
        status = "cancelled"
    row = AgentMeshMessage(
            **_terminal_message_attribution(db, team, causation_id),
            message_id=message_id,
            user_id=int(team.user_id),
            schema_version="1.0",
            idempotency_key=message_id,
            trace_id=team.trace_id,
            correlation_id=f"team:{team.id}",
            causation_id=causation_id,
            sent_from=sent_from,
            send_to=send_to,
            message_type=message_type,
            priority="normal",
            subject=subject[:240],
            payload_json=_json(_public(payload)),
            context_json=_json(context),
            artifacts_json=_json(_public(artifacts)),
            errors_json=_json(_public(errors)),
            status=status,
            requires_ack=0,
            max_attempts=1,
            attempt_count=1,
            completed_at=None if status == "queued" else now,
        )
    try:
        # Parent team row locks serialize normal completion/retry/expiry paths. The
        # savepoint also makes the unique ledger key safe for duplicate recovery
        # workers and direct idempotent retries.
        with db.begin_nested():
            db.add(row)
            db.flush()
    except IntegrityError:
        existing = db.query(AgentMeshMessage).filter(
            AgentMeshMessage.message_id == message_id,
        ).first()
        if existing is not None:
            return
        raise
    if not send_to.startswith("session:") or session_delivery:
        _mesh_event(db, team=team, message_id=message_id, status="queued", actor=sent_from)
    _mesh_event(db, team=team, message_id=message_id, status=status, actor=send_to)


def _persist_terminal_team_notification(
    db: Session,
    team: AgentTeam,
    *,
    now: datetime,
    deliver_to_session: bool = True,
) -> None:
    """团队进入任一终态时只向小菱会话投递一次汇总回执。

    单任务结果仍完整留在 Mesh 和团队时间线，但不逐条触发助手回复。终态回执包含
    有界的汇总与精确团队引用，助手可再按权限读取完整任务证据；确定性 message_id
    使重试、重复状态刷新和事务恢复都不会重复投递。
    """

    if team.status not in _TERMINAL_TEAM or not _mesh_ready(db):
        return
    tasks = db.query(AgentTeamTask).filter(
        AgentTeamTask.team_id == int(team.id),
    ).order_by(AgentTeamTask.id.asc()).all()
    if not tasks:
        return
    summary = _unjson(team.summary_json, {})
    error = _unjson(team.error_json, {})
    # Keep the session trigger small and predictable even for the 100-task limit.
    # Full inputs, outputs, artifacts, and errors remain available in the team ledger
    # and are fetched under the same owner scope by get_agent_team.
    statuses = [{
            "task_id": int(task.id),
            "task_key": task.task_key,
            "status": task.status,
            "attempt_count": int(task.attempt_count or 0),
        } for task in tasks]
    failed_tasks = [item for item in tasks if item.status in {"failed", "dead_letter", "blocked", "expired"}]
    failure_samples = []
    for task in failed_tasks[:12]:
        task_result = _unjson(task.result_json, {})
        task_errors = _unjson(task.errors_json, [])
        failure_samples.append({
            "task_key": task.task_key,
            "status": task.status,
            "summary_preview": (
                str(task_result.get("summary") or "")[:240] if isinstance(task_result, dict) else ""
            ),
            "error_previews": [
                str(item.get("message") or item.get("code") or "")[:180]
                for item in task_errors[:2] if isinstance(item, dict)
            ] if isinstance(task_errors, list) else [],
        })
    omitted_task_count = max(0, len(statuses) - 19)
    task_statuses = statuses[:19]
    if omitted_task_count:
        task_statuses.append({
            "omitted_task_count": omitted_task_count,
            "reference": {"tool": "get_agent_team", "team_id": int(team.id)},
        })
    # 这里只需选择一个确定的因果引用；避免数据库返回的 naive 时间与 UTC 时间比较。
    latest_task = next((item for item in reversed(tasks) if item.completed_at is not None), tasks[-1])
    payload = {
        "team_id": int(team.id),
        "team_title": team.title,
        "status": team.status,
        "execution_generation": _team_execution_generation(db, int(team.id)),
        "task_counts": _task_counts(tasks),
        "summary": project_team_result(
            summary if isinstance(summary, dict) else {},
            team_id=int(team.id),
            task_id=None,
            result_scope="team_summary",
            budget=8000,
        ),
        "error": project_team_result(
            error if isinstance(error, dict) else {},
            team_id=int(team.id),
            task_id=None,
            result_scope="team_error",
            budget=3000,
        ),
        "task_statuses": task_statuses,
        "omitted_failed_task_count": max(0, len(failed_tasks) - len(failure_samples)),
        "failed_task_samples": failure_samples,
        "result_reference": {"tool": "get_agent_team", "team_id": int(team.id)},
    }
    terminal_error = team.status != "completed"
    request_id = _request_message_id(team, latest_task)
    parent_run = db.get(AgentResponseRun, int(team.root_agent_run_id)) if team.root_agent_run_id else None
    parent_stopped = response_run_stop_requested(parent_run)
    should_deliver_to_session = deliver_to_session and not parent_stopped
    _add_terminal_mesh_message(
        db,
        team,
        message_id=(
            f"team-{team.id}-terminal-{payload['execution_generation']}-result"
        ),
        sent_from="system:agent_team",
        send_to=f"session:{team.surface}:{team.session_key}",
        message_type="task.error" if terminal_error else "task.result",
        subject=f"Agent 团队终态结果：{team.title}",
        payload=payload,
        context={
            "team_id": int(team.id),
            "run_id": team.trace_id,
            "parent_run_id": str(parent_run.run_id) if parent_run and parent_run.run_id else "",
            "team_terminal": True,
            "session_delivery": should_deliver_to_session,
            **({"suppressed_after_parent_stop": True} if parent_stopped else {}),
            "execution_generation": payload["execution_generation"],
        },
        artifacts=[],
        errors=error.get("errors", []) if terminal_error and isinstance(error, dict) else [],
        success=not terminal_error,
        causation_id=request_id,
        now=now,
        deliver_to_session=should_deliver_to_session,
    )


def _suppress_parent_run_team_notifications(
    db: Session,
    teams: list[AgentTeam],
    *,
    now: datetime,
) -> None:
    """Keep team receipts auditable while preventing a stopped run from resuming Xiaoling."""
    if not teams:
        return
    team_by_correlation = {f"team:{team.id}": team for team in teams}
    rows = db.query(AgentMeshMessage).filter(
        AgentMeshMessage.user_id == int(teams[0].user_id),
        AgentMeshMessage.correlation_id.in_(team_by_correlation),
        AgentMeshMessage.send_to == f"session:{teams[0].surface}:{teams[0].session_key}",
        AgentMeshMessage.status.in_(
            ("queued", "delivered", "acknowledged", "processing", "failed"),
        ),
    ).all()
    for row in rows:
        context = _unjson(row.context_json, {})
        if not isinstance(context, dict) or not context.get("team_terminal"):
            continue
        previous_status = row.status
        context["session_delivery"] = False
        context["suppressed_after_parent_cancel"] = True
        context["suppressed_after_parent_stop"] = True
        row.context_json = _json(context)
        row.status = "cancelled"
        row.requires_ack = 0
        row.completed_at = row.completed_at or now
        row.lease_token = None
        row.lease_expires_at = None
        row.next_attempt_at = None
        _mesh_event(
            db,
            team=team_by_correlation[row.correlation_id],
            message_id=row.message_id,
            status="cancelled",
            actor="system:parent_run_cancelled",
            detail={"previous_status": previous_status, "reason": "parent_run_cancelled"},
        )
    db.commit()


def _persist_task_result_message(
    db: Session,
    team: AgentTeam,
    task: AgentTeamTask,
    member: Optional[AgentTeamMember],
    *,
    result: dict[str, Any],
    success: bool,
    now: datetime,
) -> None:
    """把团队结果投影回既有 Mesh 账本，供会话悬浮时间线读取。"""

    if not _mesh_ready(db):
        return
    source = member.address if member else "agent:orchestrator"
    request_id = _request_message_id(team, task)
    # 子任务的逐条结果始终进入团队账本,但只在团队终态时投递一个汇总回执。
    context = {
        "team_id": int(team.id),
        "task_id": int(task.id),
        "member_id": int(task.member_id),
        "run_id": team.trace_id,
        "session_delivery": False,
        "suppression_reason": "team_terminal_aggregate",
    }
    artifacts = list((result or {}).get("artifacts") or [])
    errors = list((result or {}).get("errors") or [])
    result_id = f"team-{team.id}-task-{task.id}-attempt-{task.attempt_count}-result"
    _add_terminal_mesh_message(
        db,
        team,
        message_id=result_id,
        sent_from=source,
        send_to=f"session:{team.surface}:{team.session_key}",
        message_type="task.result" if success else "task.error",
        subject=f"{task.title}执行结果",
        payload=result or {},
        context=context,
        artifacts=artifacts,
        errors=errors,
        success=success,
        deliver_to_session=False,
        causation_id=request_id,
        now=now,
    )
    if not success:
        return
    tasks = db.query(AgentTeamTask).filter(AgentTeamTask.team_id == team.id).all()
    members = {
        int(item.id): item for item in db.query(AgentTeamMember).filter(AgentTeamMember.team_id == team.id).all()
    }
    for dependent in tasks:
        if task.task_key not in set(_unjson(dependent.dependency_keys_json, [])):
            continue
        target = members.get(int(dependent.member_id))
        if target is None:
            continue
        handoff_id = f"team-{team.id}-task-{task.id}-attempt-{task.attempt_count}-to-{dependent.id}"
        _add_terminal_mesh_message(
            db,
            team,
            message_id=handoff_id,
            sent_from=source,
            send_to=target.address,
            message_type="coordination",
            subject=f"{task.title}结果移交给{dependent.title}",
            payload={
                "source_task_key": task.task_key,
                "target_task_key": dependent.task_key,
                "result": result or {},
            },
            context={**context, "task_id": int(dependent.id), "member_id": int(dependent.member_id)},
            artifacts=artifacts,
            errors=[],
            success=True,
            causation_id=result_id,
            now=now,
        )


def _task_strategy_hash(task: AgentTeamTask) -> str:
    payload = {
        "instructions": task.instructions,
        "input": _unjson(task.input_json, {}),
        "member_id": int(task.member_id),
    }
    encoded = json.dumps(payload, ensure_ascii=True, sort_keys=True, separators=(",", ":"), default=str)
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()


def _apply_execution_strategy(
    task: AgentTeamTask,
    member: Optional[AgentTeamMember],
    *,
    instruction: str,
    error: str,
    automatic: bool,
    mode: str = "",
) -> dict[str, Any]:
    """持久化改道审计元数据；运行时仅执行已实现的确定性策略。"""

    raw_input = _unjson(task.input_json, {})
    if not isinstance(raw_input, dict):
        raw_input = {}
    raw_input = dict(raw_input)
    previous = raw_input.get("_execution_strategy")
    previous = previous if isinstance(previous, dict) else {}
    address = member.address if member else ""
    failure = (error or "").lower()
    if not mode:
        if address.endswith(("sandbox_deployer", "test_verifier")):
            mode = "fresh_sandbox_alternate_worker"
        elif any(token in failure for token in ("timeout", "timed out", "超时", "限流", "rate")):
            mode = "fresh_session_reduced_batch"
        else:
            mode = "alternate_reasoning_with_failure_context"

    changes = (
        ["bounded_source_review"]
        if address == "agent:code_reviewer"
        else ["inject_failure_context", "use_fresh_execution_session"]
    )
    if "worker_code" in raw_input:
        raw_input["worker_code"] = ""
        changes.append("release_pinned_worker")
    if isinstance(raw_input.get("page_size"), int) and raw_input["page_size"] > 10:
        raw_input["page_size"] = max(10, raw_input["page_size"] // 2)
        changes.append("reduce_page_size")
    experience = str(raw_input.get("experience") or "").strip()
    if address.startswith("custom:"):
        raw_input["experience"] = f"{experience}\n本次改道策略：{instruction}".strip()
        changes.append("inject_strategy_into_model_context")
    # 内置审查器的代码切片与覆盖检查由确定性执行器完成；策略留在审计
    # 元数据中，不能伪装成提示词改写了实际源码输入。

    strategy = {
        "version": 1,
        "attempt": int(task.attempt_count or 0) + 1,
        "mode": mode,
        "instruction": instruction,
        "previous_error": str(_public(error))[:1000],
        "previous_mode": str(previous.get("mode") or ""),
        "automatic": bool(automatic),
        "changes": changes,
    }
    raw_input["_execution_strategy"] = strategy
    _validate_safe_input(raw_input)
    task.input_json = _json(raw_input)
    return strategy


def _record_task_strategy(
    db: Session,
    team: AgentTeam,
    task: AgentTeamTask,
    member: Optional[AgentTeamMember],
    *,
    result: dict[str, Any],
    success: bool,
    error: str,
) -> None:
    """只有持有有效租约并形成真实结果的团队任务才进入账户策略记忆。"""

    try:
        from app.services import strategy_learning_service

        raw_input = _unjson(task.input_json, {})
        project_id = raw_input.get("project_id") if isinstance(raw_input, dict) else None
        if not isinstance(project_id, int) or isinstance(project_id, bool):
            project_id = None
        address = member.address if member else "agent:orchestrator"
        agent_code = address.split(":", 1)[1] if ":" in address else address
        summary = str((result or {}).get("summary") or error or ("任务执行成功" if success else "任务执行失败"))
        with db.begin_nested():
            strategy_learning_service.record_tool_outcome(
                db,
                owner_user_id=int(team.user_id),
                project_id=project_id,
                agent_code=agent_code,
                tool_name="agent_team_task",
                arguments={
                    "tool": address,
                    "operation": task.task_key,
                    "mode": _task_strategy_hash(task),
                    "source_revision_id": raw_input.get("source_revision_id") if isinstance(raw_input, dict) else None,
                },
                outcome="success" if success else "failure",
                summary=summary,
                evidence_ref=f"agent-team:{team.id}:task:{task.id}:attempt:{task.attempt_count}",
                failure_kind="" if success else strategy_learning_service.classify_failure(error or summary),
                verified_async=True,
            )
    except Exception:
        # 策略学习是旁路；不能篡改已获得租约保护的真实任务终态。
        return


_ORDINARY_MODEL_CODES = frozenset({"language_detector", "code_reviewer"})


def _valid_team_json(column):
    return type_coerce(case((func.json_valid(column) == 1, column), else_="{}"), JSON)


def ordinary_model_task_filter():
    """Classify only persisted ordinary ability snapshots; nulls select neither by accident."""
    task_input = _valid_team_json(AgentTeamTask.input_json)
    member_snapshot = _valid_team_json(AgentTeamMember.capabilities_json)
    builtins = tuple(
        f"agent:{code}" for code in _ORDINARY_MODEL_CODES
        if CONTRACTS[code].execution_mode == "runtime" and not CONTRACTS[code].protected
    )
    return func.coalesce(or_(
        and_(
            AgentTeamMember.kind == "runtime",
            AgentTeamMember.address.in_(builtins),
            member_snapshot["dispatch_state"].as_string() == "executable",
        ),
        and_(
            AgentTeamMember.kind == "temporary",
            AgentTeamMember.address.like("temporary:%"),
            task_input["operation"].as_string() == "answer_question",
            task_input["project_id"].as_string().is_(None),
            task_input["file_id"].as_string().is_(None),
            task_input["file_ids"].as_string().is_(None),
        ),
    ), False)


def _ordinary_model_task(task: AgentTeamTask, member: AgentTeamMember | None) -> bool:
    if member is None or member.team_id != task.team_id:
        return False
    snapshot = _unjson(member.capabilities_json, {})
    if not isinstance(snapshot, dict):
        return False
    if member.kind == "runtime":
        code = str(member.address).removeprefix("agent:")
        contract = CONTRACTS.get(code)
        return (
            contract is not None and code in _ORDINARY_MODEL_CODES and member.address == f"agent:{code}"
            and contract.execution_mode == "runtime" and not contract.protected
            and snapshot.get("code") == code and snapshot.get("dispatch_state") == "executable"
            and snapshot.get("requires_project_scope") is False
        )
    if member.kind != "temporary" or member.address != f"temporary:{member.member_key}":
        return False
    value = _unjson(task.input_json, {})
    if not isinstance(value, dict) or value.get("operation") != "answer_question":
        return False
    if any(value.get(key) is not None for key in ("project_id", "file_id", "file_ids")):
        return False
    try:
        definition = TemporaryAgentDefinition.model_validate(snapshot.get("temporary_definition")).model_dump()
    except ValueError:
        return False
    return secrets.compare_digest(
        temporary_definition_checksum(definition), str(snapshot.get("definition_checksum") or ""),
    )


def claim_next_task(
    db: Session, team_id: int, *, lease_seconds: Optional[int] = None,
    ordinary_models: bool | None = None,
) -> Optional[dict[str, Any]]:
    team = (
        db.query(AgentTeam).filter(AgentTeam.id == int(team_id)).populate_existing().with_for_update().first()
    )
    if team is None or team.status in _TERMINAL_TEAM:
        return None
    now = _now()
    if team.deadline_at is not None:
        deadline = team.deadline_at
        if deadline.tzinfo is None:
            deadline = deadline.replace(tzinfo=timezone.utc)
        if deadline <= now:
            if ordinary_models is True:
                db.rollback()
                return None
            _expire_team(db, team, reason="deadline_reached")
            db.commit()
            _cleanup_team_runtime_resources(db, team, reason="deadline_reached")
            return None
    _promote_dependencies(db, team)
    _refresh_team_status(db, team)
    _refresh_member_statuses(db, team)
    db.flush()
    if team.status in _TERMINAL_TEAM:
        db.commit()
        return None
    active_count = (
        db.query(AgentTeamTask).filter(AgentTeamTask.team_id == team.id, AgentTeamTask.status == "running").count()
    )
    if active_count >= int(team.max_active_children or 1):
        db.commit()
        return None
    candidates = db.query(AgentTeamTask).filter(
        AgentTeamTask.team_id == team.id, AgentTeamTask.status == "queued",
        or_(AgentTeamTask.next_attempt_at.is_(None), AgentTeamTask.next_attempt_at <= now),
    )
    if ordinary_models is not None:
        candidates = candidates.join(
            AgentTeamMember, and_(AgentTeamMember.id == AgentTeamTask.member_id, AgentTeamMember.team_id == team.id),
        ).filter(ordinary_model_task_filter() == ordinary_models)
    candidate = candidates.order_by(
        AgentTeamTask.priority.desc(), AgentTeamTask.create_time.asc(), AgentTeamTask.id.asc(),
    ).populate_existing().with_for_update().first()
    if candidate is None:
        db.commit()
        return None
    member = db.get(AgentTeamMember, candidate.member_id, populate_existing=True)
    if ordinary_models is True and not _ordinary_model_task(candidate, member):
        reason = "普通模型任务的成员合同快照无效"
        candidate.status = "blocked"
        candidate.completed_at = now
        candidate.next_attempt_at = None
        candidate.result_json = _json({"status": "blocked", "summary": reason, "retryable": False})
        candidate.errors_json = _json([{"code": "invalid_model_task_contract", "message": reason}])
        _event(
            db, team, "task.blocked", task=candidate, member=member,
            from_status="queued", to_status="blocked", detail={"reason": "invalid_model_task_contract"},
        )
        _promote_dependencies(db, team)
        _refresh_team_status(db, team)
        _refresh_member_statuses(db, team)
        db.commit()
        return None
    effective_lease_seconds = max(1, int(lease_seconds or settings.agent_team_task_lease_seconds))
    if member is not None and member.address == "agent:security_sentinel":
        # 全项目语义审计有独立的全局时限，租约需覆盖模型执行和结果提交。
        effective_lease_seconds = max(effective_lease_seconds, int(settings.security_semantic_timeout_seconds) + 60)
    token = secrets.token_urlsafe(32)
    expires = now + timedelta(seconds=effective_lease_seconds)
    if ordinary_models is True:
        expires = now + timedelta(seconds=int(settings.agent_team_model_task_timeout_seconds))
        if team.deadline_at is not None:
            deadline = team.deadline_at
            deadline = deadline if deadline.tzinfo else deadline.replace(tzinfo=timezone.utc)
            expires = min(expires, deadline)
        expires = expires.replace(microsecond=0)
    result = db.execute(
        update(AgentTeamTask)
        .where(AgentTeamTask.id == candidate.id, AgentTeamTask.status == "queued")
        .values(
            status="running",
            attempt_count=AgentTeamTask.attempt_count + 1,
            lease_token=token,
            lease_expires_at=expires,
            started_at=candidate.started_at or now,
        )
        .execution_options(synchronize_session=False)
    )
    if result.rowcount != 1:
        db.rollback()
        return None
    db.refresh(candidate)
    dependency_context = _dependency_context(db, team, candidate)
    team.started_at = team.started_at or now
    member = db.get(AgentTeamMember, candidate.member_id)
    if member:
        member.status = "running"
        member.started_at = member.started_at or now
    request_message_id = _persist_task_request_message(
        db,
        team,
        candidate,
        member,
        lease_token=token,
        lease_expires_at=expires,
        dependency_context=dependency_context,
    )
    execution_event = _event(
        db,
        team,
        "task.claimed",
        task=candidate,
        member=member,
        from_status="queued",
        to_status="running",
        detail={"attempt": candidate.attempt_count},
        message_id=request_message_id or None,
        correlation_id=f"team:{team.id}:task:{candidate.id}",
    )
    _refresh_team_status(db, team)
    _refresh_member_statuses(db, team)
    db.flush()
    if request_message_id:
        request_message = db.query(AgentMeshMessage).filter(
            AgentMeshMessage.message_id == request_message_id,
            AgentMeshMessage.user_id == team.user_id,
        ).one()
        request_message.agent_execution_event_id = int(execution_event.id)
    db.commit()
    return {
        **({"hard_deadline_at": expires.isoformat()} if ordinary_models is True else {}),
        "team_id": int(team.id),
        "task_id": int(candidate.id),
        "task_key": candidate.task_key,
        "member_id": int(candidate.member_id),
        "address": member.address if member else "",
        "lease_token": token,
        "trace_id": team.trace_id,
        "input": _unjson(candidate.input_json, {}),
        "dependency_context": dependency_context,
        "instructions": candidate.instructions,
        "title": candidate.title,
        "attempt_count": candidate.attempt_count,
        "execution_event_id": int(execution_event.id),
        "request_message_id": request_message_id,
        "member_snapshot": _member_release_snapshot(member),
    }


def _freeze_interrupted_ordinary_attempt(db: Session, team: AgentTeam, task: AgentTeamTask) -> None:
    if team.surface == "admin":
        from app.services import platform_model_cost_service

        platform_model_cost_service.mark_interrupted_run_attempts(
            db, f"admin-agent-team-task:{team.id}:{task.id}",
        )
    elif team.surface == "user":
        from app.models.billing_ledger import BillingReservation
        from app.services import billing_ledger_service

        prefix = f"agent-team:{team.id}:task:{task.id}:attempt-{task.attempt_count}:"
        holds = db.query(BillingReservation.request_key).filter(
            BillingReservation.request_key.like(f"{prefix}%"),
            BillingReservation.user_id == team.user_id,
            BillingReservation.status == "reserved",
        ).with_for_update().all()
        for row in holds:
            billing_ledger_service.mark_unknown(db, row.request_key)


def complete_task(
    db: Session,
    team_id: int,
    task_id: int,
    *,
    lease_token: str,
    result: dict[str, Any],
    success: bool = True,
    error: str = "",
    hard_timeout: bool = False,
) -> dict[str, Any]:
    parent_team = db.get(AgentTeam, int(team_id), populate_existing=True)
    if parent_team is not None and _has_browser_tasks(db, parent_team.id):
        require_parent_run_not_stopped(db, parent_team, lock=True)
    team = (
        db.query(AgentTeam).filter(AgentTeam.id == int(team_id)).populate_existing().with_for_update().first()
    )
    task = (
        db.query(AgentTeamTask)
        .filter(AgentTeamTask.id == int(task_id), AgentTeamTask.team_id == int(team_id))
        .populate_existing()
        .with_for_update()
        .first()
    )
    if team is None or task is None:
        raise AgentTeamNotFoundError("团队任务不存在")
    if team.status in {"cancelled", "expired"}:
        raise AgentTeamLeaseError("团队已取消或过期，任务租约失效")
    if team.status in {"failed", "blocked"}:
        raise AgentTeamLeaseError("团队已失败或被阻塞，任务租约失效")
    if team.status == "completed":
        raise AgentTeamLeaseError("团队已完成，任务租约失效")
    if task.status != "running" or not lease_token or task.lease_token != lease_token:
        raise AgentTeamLeaseError("团队任务租约已失效")
    now = _now()
    member = db.get(AgentTeamMember, task.member_id, populate_existing=True)
    if hard_timeout:
        if success or result.get("retryable") is not False or not _ordinary_model_task(task, member):
            raise AgentTeamLeaseError("硬超时收敛仅用于普通任务且不得重试")
    for expires_at in (() if hard_timeout else (team.deadline_at, task.lease_expires_at)):
        if expires_at is not None:
            normalized = expires_at if expires_at.tzinfo is not None else expires_at.replace(tzinfo=timezone.utc)
            if normalized <= now:
                raise AgentTeamLeaseError("团队任务租约或截止时间已过期，结果未写入")
    task.lease_token = None
    task.lease_expires_at = None
    normalized_result = dict(result or {})
    task.result_json = _json(normalized_result)
    task.artifacts_json = _json(normalized_result.get("artifacts") or [])
    reported_blocked = not success and str(normalized_result.get("status") or "").strip().lower() == "blocked"
    request_message_id = _mark_task_request_terminal(
        db,
        team,
        task,
        member,
        success=success,
        error=error or str(normalized_result.get("summary") or ""),
        now=now,
        status="blocked" if reported_blocked else None,
    )
    if success:
        task.status = "completed"
        task.completed_at = now
        task.errors_json = "[]"
        _event(
            db,
            team,
            "task.completed",
            task=task,
            member=member,
            from_status="running",
            to_status="completed",
            detail={"result": normalized_result},
            message_id=request_message_id or None,
        )
        _persist_task_result_message(db, team, task, member, result=normalized_result, success=True, now=now)
    else:
        result_errors = list(normalized_result.get("errors") or [])
        result_errors.append(
            {
                "code": "execution_failed",
                "message": error or str(normalized_result.get("summary") or "任务执行失败"),
            }
        )
        task.errors_json = _json(result_errors)
        # blocked 是成员明确报告的“需外部条件/人工处理”，重派不会改变结果。
        retryable = normalized_result.get("retryable") is not False and not reported_blocked
        if retryable and int(task.attempt_count or 0) < int(task.max_attempts or team.max_attempts or 1):
            strategy_change = str(normalized_result.get("strategy_change") or "").strip()
            if len(strategy_change) < 8:
                strategy_change = "先复核前置依赖并缩小输入范围，再执行本任务"
            execution_strategy = _apply_execution_strategy(
                task,
                member,
                instruction=strategy_change,
                error=error or str(normalized_result.get("summary") or ""),
                automatic=True,
            )
            task.status = "queued"
            task.completed_at = None
            raw_retry_after = normalized_result.get("retry_after_seconds")
            retry_after_seconds = (
                max(0, min(int(raw_retry_after), 300))
                if isinstance(raw_retry_after, (int, float)) and not isinstance(raw_retry_after, bool)
                else 0
            )
            task.next_attempt_at = now + timedelta(seconds=retry_after_seconds)
            _event(
                db,
                team,
                "task.retry_queued",
                task=task,
                member=member,
                from_status="running",
                to_status="queued",
                detail={
                    "error": error,
                    "attempt": task.attempt_count,
                    "strategy_change": strategy_change,
                    "execution_strategy": execution_strategy,
                    "automatic": True,
                    "retry_after_seconds": retry_after_seconds,
                },
                message_id=request_message_id or None,
            )
            _persist_task_result_message(db, team, task, member, result=normalized_result, success=False, now=now)
        elif retryable:
            # 重试预算耗尽是业务失败；dead_letter 只保留给请求消息的投递状态。
            task.status = "failed"
            task.completed_at = now
            task.next_attempt_at = None
            task.errors_json = _json([*result_errors, {
                "code": "retry_budget_exhausted", "attempts": int(task.attempt_count or 0),
            }][-20:])
            _event(
                db,
                team,
                "task.failed",
                task=task,
                member=member,
                from_status="running",
                to_status="failed",
                detail={"error": error, "retryable": True, "reason": "retry_budget_exhausted"},
                message_id=request_message_id or None,
            )
            _persist_task_result_message(db, team, task, member, result=normalized_result, success=False, now=now)
        else:
            task.status = "blocked" if reported_blocked else "failed"
            task.completed_at = now
            task.next_attempt_at = None
            _event(
                db,
                team,
                "task.blocked" if reported_blocked else "task.failed",
                task=task,
                member=member,
                from_status="running",
                to_status=task.status,
                detail={"error": error, "retryable": False, "next_action": normalized_result.get("next_action")},
                message_id=request_message_id or None,
            )
            _persist_task_result_message(db, team, task, member, result=normalized_result, success=False, now=now)
    _record_task_strategy(
        db,
        team,
        task,
        member,
        result=normalized_result,
        success=success,
        error=error,
    )
    _promote_dependencies(db, team)
    _refresh_team_status(db, team)
    _refresh_member_statuses(db, team)
    db.commit()
    return _team_out(db, team)


def _expire_team(db: Session, team: AgentTeam, *, reason: str) -> None:
    if team.status in _TERMINAL_TEAM:
        return
    now = _now()
    previous = team.status
    tasks = db.query(AgentTeamTask).filter(AgentTeamTask.team_id == team.id).all()
    for task in tasks:
        if task.status in _TERMINAL_TASK:
            continue
        member = db.get(AgentTeamMember, task.member_id)
        task.status = "expired"
        task.completed_at = now
        task.next_attempt_at = None
        task.lease_token = None
        task.lease_expires_at = None
        _mark_task_request_terminal(
            db,
            team,
            task,
            member,
            success=False,
            error="团队已超过截止时间",
            now=now,
            status="expired",
        )
        _event(
            db,
            team,
            "task.expired",
            task=task,
            member=member,
            from_status="running" if task.started_at else "queued",
            to_status="expired",
            detail={"reason": reason},
        )
    team.status = "expired"
    team.completed_at = now
    team.error_json = _json({"reason": reason})
    _refresh_member_statuses(db, team, reclaim=True)
    _event(
        db,
        team,
        "team.expired",
        from_status=previous,
        to_status="expired",
        detail={"reason": reason},
    )
    _persist_terminal_team_notification(db, team, now=now)


def expire_due_teams(db: Session, *, limit: int = 100) -> int:
    now = _now()
    rows = (
        db.query(AgentTeam)
        .filter(
            AgentTeam.status.in_(("queued", "running", "verifying")),
            AgentTeam.deadline_at.is_not(None),
            AgentTeam.deadline_at <= now,
        )
        .order_by(AgentTeam.id.asc())
        .limit(max(1, min(int(limit), 500)))
        .populate_existing()
        .with_for_update()
        .all()
    )
    for team in rows:
        _expire_team(db, team, reason="deadline_reached")
    if rows:
        db.commit()
        for team in rows:
            _cleanup_team_runtime_resources(db, team, reason="deadline_reached")
    return len(rows)


def _recover_expired_ordinary_models(db: Session, *, limit: int, now: datetime) -> int:
    rows = db.query(AgentTeamTask.id, AgentTeamTask.team_id, AgentTeamTask.lease_token).join(
        AgentTeamMember, and_(
            AgentTeamMember.id == AgentTeamTask.member_id,
            AgentTeamMember.team_id == AgentTeamTask.team_id,
        ),
    ).filter(
        AgentTeamTask.status == "running",
        AgentTeamTask.lease_expires_at <= now,
        ordinary_model_task_filter(),
    ).order_by(AgentTeamTask.id.asc()).limit(limit).all()
    count = 0
    for task_id, team_id, lease_token in rows:
        try:
            _complete_ordinary_timeout(db, team_id, task_id, lease_token)
        except AgentTeamError:
            db.rollback()
        else:
            count += 1
    return count


def _complete_ordinary_timeout(
    db: Session, team_id: int, task_id: int, lease_token: str, *,
    error_code: str = "task_hard_timeout",
) -> None:
    message = (
        "任务已达到执行时限" if error_code == "task_hard_timeout" else "任务的执行进程已异常退出"
    ) + "。如产生未确认的模型用量，请先核对账单。"
    complete_task(
        db, team_id, task_id, lease_token=lease_token, success=False, error=message, hard_timeout=True,
        result={"status": "failed", "summary": message, "errors": [{"code": error_code}],
                "retryable": False},
    )


def _reconcile_stopped_ordinary_models(db: Session, *, limit: int) -> None:
    """Freeze interrupted holds after the terminal lease commits, without holding queue locks."""
    from app.models.billing_ledger import BillingReservation
    from app.models.platform_model_cost_attempt import PlatformModelCostAttempt

    task_scope = cast(AgentTeamTask.team_id, String) + literal(":") + cast(AgentTeamTask.id, String)
    platform_run = literal("admin-agent-team-task:") + task_scope
    personal_prefix = (
        literal("agent-team:") + cast(AgentTeamTask.team_id, String) + literal(":task:")
        + cast(AgentTeamTask.id, String) + literal(":attempt-")
        + cast(AgentTeamTask.attempt_count, String) + literal(":%")
    )
    if db.get_bind().dialect.name == "mysql":
        # These generated keys are ASCII identifiers, independent of connection collation.
        platform_run = cast(platform_run, LargeBinary)
        personal_prefix = cast(personal_prefix, LargeBinary)
    platform_hold = db.query(PlatformModelCostAttempt.id).filter(
        PlatformModelCostAttempt.run_id == platform_run,
        PlatformModelCostAttempt.actor_user_id == AgentTeam.user_id,
        PlatformModelCostAttempt.status == "reserved",
    ).exists()
    personal_hold = db.query(BillingReservation.id).filter(
        BillingReservation.request_key.like(personal_prefix),
        BillingReservation.user_id == AgentTeam.user_id,
        BillingReservation.status == "reserved",
    ).exists()
    rows = db.query(AgentTeam, AgentTeamTask).join(
        AgentTeamTask, AgentTeamTask.team_id == AgentTeam.id,
    ).join(
        AgentTeamMember, and_(
            AgentTeamMember.id == AgentTeamTask.member_id,
            AgentTeamMember.team_id == AgentTeamTask.team_id,
        ),
    ).filter(
        AgentTeamTask.status.in_(("cancelled", "expired", "failed", "blocked")),
        ordinary_model_task_filter(),
        or_(
            and_(AgentTeam.surface == "admin", platform_hold),
            and_(AgentTeam.surface == "user", personal_hold),
        ),
    ).order_by(AgentTeamTask.id.asc()).limit(limit).all()
    if not rows:
        return
    for team, task in rows:
        _freeze_interrupted_ordinary_attempt(db, team, task)
    db.commit()


def recover_expired_leases(db: Session, *, limit: int = 100, ordinary_models: bool | None = None) -> int:
    initial_now = _now()
    limit = max(1, min(int(limit), 500))
    if ordinary_models is True:
        recovered = _recover_expired_ordinary_models(db, limit=limit, now=initial_now)
        _reconcile_stopped_ordinary_models(db, limit=limit)
        return recovered
    task_query = db.query(AgentTeamTask.id, AgentTeamTask.team_id)
    task_refs = [
        (int(row[0]), int(row[1]))
        for row in (
            task_query
            .filter(
                AgentTeamTask.status == "running",
                AgentTeamTask.lease_expires_at.is_not(None),
                AgentTeamTask.lease_expires_at <= initial_now,
            )
            .order_by(AgentTeamTask.id.asc())
            .limit(limit)
            .all()
        )
    ]
    count = 0
    cleanup_retry_seconds = max(5, min(60, int(settings.agent_team_dispatch_interval_seconds) * 2))
    for task_id, team_id in task_refs:
        team = (
            db.query(AgentTeam).filter(AgentTeam.id == team_id).populate_existing().with_for_update().first()
        )
        if team is None or team.status in _TERMINAL_TEAM:
            db.rollback()
            continue
        task = (
            db.query(AgentTeamTask)
            .filter(
                AgentTeamTask.id == task_id,
                AgentTeamTask.team_id == team_id,
                AgentTeamTask.status == "running",
            )
            .populate_existing()
            .with_for_update()
            .first()
        )
        if task is None or task.lease_expires_at is None:
            db.rollback()
            continue
        if ordinary_models is False and _ordinary_model_task(task, db.get(AgentTeamMember, task.member_id)):
            db.rollback()
            continue
        lease_expiry = task.lease_expires_at
        if lease_expiry.tzinfo is None:
            lease_expiry = lease_expiry.replace(tzinfo=timezone.utc)
        if lease_expiry > _now():
            db.rollback()
            continue
        previous_lease_token = str(task.lease_token or "")
        cleanup_token = f"cleanup_{secrets.token_urlsafe(24)}"[:80]
        task.lease_token = cleanup_token
        task.lease_expires_at = _now() + timedelta(seconds=cleanup_retry_seconds)
        _event(
            db,
            team,
            "task.lease_cleanup_started",
            task=task,
            member=db.get(AgentTeamMember, task.member_id),
            from_status="running",
            to_status="running",
            detail={
                "reason": "lease_expired",
                "previous_lease_fingerprint": (
                    _lease_fingerprint(previous_lease_token) if previous_lease_token else ""
                ),
            },
        )
        # 先提交清理租约，使旧执行线程立即因 token 不匹配而停止；只有确认
        # 已停止全部关联沙箱后，任务才允许进入下一次 queued。
        db.commit()
        if not _cleanup_task_runtime_resources(db, team, task, reason="lease_expired"):
            db.expire_all()
            current_team = (
                db.query(AgentTeam).filter(AgentTeam.id == team_id).populate_existing().with_for_update().first()
            )
            current = (
                db.query(AgentTeamTask)
                .filter(AgentTeamTask.id == task_id, AgentTeamTask.team_id == team_id)
                .populate_existing()
                .with_for_update()
                .first()
            )
            if (
                current is not None
                and current_team is not None
                and current_team.status not in _TERMINAL_TEAM
                and current.status == "running"
                and current.lease_token == cleanup_token
            ):
                current.lease_expires_at = _now() + timedelta(seconds=cleanup_retry_seconds)
                errors = _unjson(current.errors_json, [])
                errors = errors if isinstance(errors, list) else []
                errors.append(
                    {
                        "code": "runtime_resource_cleanup_failed",
                        "message": "租约恢复前未能确认旧沙箱已停止，将继续清理且禁止新尝试",
                    }
                )
                current.errors_json = _json(errors[-20:])
                _event(
                    db,
                    current_team,
                    "task.lease_cleanup_retry",
                    task=current,
                    member=db.get(AgentTeamMember, current.member_id),
                    from_status="running",
                    to_status="running",
                    detail={"retry_after_seconds": cleanup_retry_seconds},
                )
                db.commit()
            else:
                db.rollback()
            continue

        db.expire_all()
        team = (
            db.query(AgentTeam).filter(AgentTeam.id == team_id).populate_existing().with_for_update().first()
        )
        task = (
            db.query(AgentTeamTask)
            .filter(AgentTeamTask.id == task_id, AgentTeamTask.team_id == team_id)
            .populate_existing()
            .with_for_update()
            .first()
        )
        if (
            task is None
            or team is None
            or team.status in _TERMINAL_TEAM
            or task.status != "running"
            or task.lease_token != cleanup_token
        ):
            db.rollback()
            continue
        now = _now()
        previous = task.status
        task.lease_token = None
        task.lease_expires_at = None
        member = db.get(AgentTeamMember, task.member_id)
        _mark_task_request_terminal(
            db,
            team,
            task,
            member,
            success=False,
            error="任务租约到期，执行结果不确定",
            now=now,
        )
        if int(task.attempt_count or 0) >= int(task.max_attempts or team.max_attempts or 1):
            task.status = "failed"
            task.completed_at = now
            task.next_attempt_at = None
            errors = _unjson(task.errors_json, [])
            errors = errors if isinstance(errors, list) else []
            task.errors_json = _json([*errors, {
                "code": "lease_expired_retry_exhausted", "message": "租约到期且重试预算耗尽，执行结果不确定",
            }][-20:])
            _event(
                db,
                team,
                "task.failed",
                task=task,
                from_status=previous,
                to_status="failed",
                detail={"error": "租约到期且重试预算耗尽", "reason": "lease_expired_retry_exhausted"},
            )
        else:
            strategy_instruction = "先确认 Worker 健康和输入边界，再使用新会话重新执行本任务"
            execution_strategy = _apply_execution_strategy(
                task,
                member,
                instruction=strategy_instruction,
                error="任务租约到期，执行结果不确定",
                automatic=True,
                mode="fresh_worker_session_after_lease_expiry",
            )
            task.instructions = (
                f"{task.instructions}\n\n[小菱租约恢复改道第 {task.attempt_count + 1} 次] " f"{strategy_instruction}"
            )
            task.status = "queued"
            task.completed_at = None
            task.next_attempt_at = now
            _event(
                db,
                team,
                "task.lease_retry_queued",
                task=task,
                from_status=previous,
                to_status="queued",
                detail={
                    "reason": "lease_expired",
                    "automatic": True,
                    "strategy_change": strategy_instruction,
                    "execution_strategy": execution_strategy,
                },
            )
        _promote_dependencies(db, team)
        _refresh_team_status(db, team)
        _refresh_member_statuses(db, team)
        count += 1
        db.commit()
    return count


def cancel_team(
    db: Session,
    user: User,
    team_id: int,
    *,
    reason: str = "用户取消",
    deliver_terminal_notification: bool = True,
) -> dict[str, Any]:
    team = _team_or_raise(db, user, team_id, lock=True)
    if team.status not in _TERMINAL_TEAM:
        old = team.status
        team.status = "cancelled"
        team.completed_at = team.completed_at or _now()
        now = _now()
        team.error_json = _json({"reason": "user_cancelled", "detail": str(reason or "")[:300]})
        tasks = db.query(AgentTeamTask).filter(AgentTeamTask.team_id == team.id).all()
        for task in tasks:
            if task.status in _TERMINAL_TASK:
                continue
            previous_task_status = task.status
            task.status = "cancelled"
            task.completed_at = now
            task.next_attempt_at = None
            task.lease_token = None
            task.lease_expires_at = None
            member = db.get(AgentTeamMember, task.member_id)
            _mark_task_request_terminal(
                db,
                team,
                task,
                member,
                success=False,
                error=reason,
                now=now,
                status="cancelled",
            )
            _event(
                db,
                team,
                "task.cancelled",
                task=task,
                member=member,
                from_status=previous_task_status,
                to_status="cancelled",
                detail={"reason": reason},
            )
        _refresh_member_statuses(db, team, reclaim=True)
        _event(
            db,
            team,
            "team.cancelled",
            from_status=old,
            to_status="cancelled",
            actor_address=f"user:{user.id}",
            detail={"reason": reason},
        )
        _persist_terminal_team_notification(
            db, team, now=now, deliver_to_session=deliver_terminal_notification,
        )
        db.commit()
        _cleanup_team_runtime_resources(db, team, reason="user_cancelled")
    return _team_out(db, team, include_events=True)


def cancel_team_tasks(
    db: Session,
    user: User,
    team_id: int,
    task_keys: list[str],
    *,
    reason: str = "按用户指令停止该成员任务",
) -> dict[str, Any]:
    """只停止团队中指定成员的任务，其余成员继续执行。

    依赖被停任务的工作/核验任务（其全部输入都来自被停任务时）一并停止；汇总成员
    照常收到其余成员的结果并说明缺失部分。被停任务不计为失败，团队不会因此 fail-fast。
    小菱随后可用 create_agent_team 为同一目标派发修正后的新任务。
    """
    wanted = {str(key).strip() for key in task_keys if str(key).strip()}
    if not wanted:
        raise AgentTeamValidationError("至少指定一个要停止的 task_key")
    team = _team_or_raise(db, user, team_id, lock=True)
    if team.status in _TERMINAL_TEAM:
        raise AgentTeamStateError(f"团队已处于终态 {team.status}，无需停止成员任务")
    tasks = _locked_team_tasks(db, team)
    by_key = {row.task_key: row for row in tasks}
    unknown = sorted(wanted - set(by_key))
    if unknown:
        raise AgentTeamValidationError(f"团队中没有这些任务：{', '.join(unknown)}")
    members = {
        int(item.id): item for item in db.query(AgentTeamMember).filter(AgentTeamMember.team_id == team.id).all()
    }
    targets = set(wanted)
    while True:
        grown = False
        for row in tasks:
            if row.task_key in targets or row.status in _TERMINAL_TASK:
                continue
            member = members.get(int(row.member_id))
            if member and member.role == "summarizer":
                continue
            deps = [str(key) for key in (_unjson(row.dependency_keys_json, []) or [])]
            if deps and all(key in targets or _user_cancelled_task(by_key[key]) for key in deps if key in by_key):
                targets.add(row.task_key)
                grown = True
        if not grown:
            break
    now = _now()
    stopped: list[str] = []
    for key in sorted(targets):
        task = by_key[key]
        if task.status in _TERMINAL_TASK:
            continue
        previous_status = task.status
        member = members.get(int(task.member_id))
        task.status = "cancelled"
        task.completed_at = now
        task.next_attempt_at = None
        task.lease_token = None
        task.lease_expires_at = None
        errors = _unjson(task.errors_json, [])
        errors = errors if isinstance(errors, list) else []
        task.errors_json = _json([*errors, {
            "code": "task_cancelled_by_instruction",
            "message": str(reason or "")[:300],
            "cascade_from": sorted(wanted) if key not in wanted else [],
        }][-20:])
        _mark_task_request_terminal(db, team, task, member, success=False, error=reason, now=now, status="cancelled")
        _event(
            db, team, "task.cancelled", task=task, member=member,
            from_status=previous_status, to_status="cancelled",
            actor_address=f"user:{user.id}",
            detail={"reason": str(reason or "")[:300], "scope": "task",
                    "cascade": key not in wanted},
        )
        stopped.append(key)
    db.flush()
    for key in stopped:
        _cleanup_task_runtime_resources(db, team, by_key[key], reason="task_cancelled_by_instruction")
    _promote_dependencies(db, team)
    _refresh_member_statuses(db, team, reclaim=True)
    _refresh_team_status(db, team)
    db.commit()
    out = _team_out(db, team, include_events=True)
    out["stopped_tasks"] = stopped
    return out


def _select_retry_tasks(all_tasks: list[AgentTeamTask], wanted: set[str]) -> list[AgentTeamTask]:
    task_by_key = {str(task.task_key): task for task in all_tasks}
    retryable = {"failed", "dead_letter", "blocked", "expired"}
    if wanted:
        missing = wanted - set(task_by_key)
        if missing:
            raise AgentTeamValidationError(f"重试任务不存在：{', '.join(sorted(missing))}")
        unavailable = {
            key for key in wanted
            if task_by_key[key].status not in {"failed", "dead_letter", "blocked", "expired"}
        }
        if unavailable:
            raise AgentTeamStateError(f"所选任务当前不可作为重试起点：{', '.join(sorted(unavailable))}")

    rows = [
        task for task in all_tasks
        if task.status in retryable and (not wanted or task.task_key in wanted)
    ]
    if not rows:
        raise AgentTeamStateError("没有可重试的失败任务")

    # 自动带上由重试根节点阻断的后继，也使依赖该根节点的已完成后继失效。
    selected_keys = {str(task.task_key) for task in rows}
    changed = True
    while changed:
        changed = False
        for task in all_tasks:
            if task.task_key in selected_keys or task.status not in {"blocked", "completed"}:
                continue
            dependencies = set(_unjson(task.dependency_keys_json, []))
            errors = _unjson(task.errors_json, [])
            errors = errors if isinstance(errors, list) else []
            failed_keys = {
                str(key)
                for failure in errors
                if isinstance(failure, dict) and failure.get("code") == "team_failed"
                for key in failure.get("failed_tasks", [])
            }
            if dependencies & selected_keys or (task.status == "blocked" and failed_keys & selected_keys):
                rows.append(task)
                selected_keys.add(str(task.task_key))
                changed = True
    return rows


def _build_retry_preview(
    db: Session,
    team: AgentTeam,
    all_tasks: list[AgentTeamTask],
    *,
    task_keys: Optional[list[str]],
    strategy_changes: Optional[dict[str, str]],
) -> dict[str, Any]:
    from app.services import agent_supervisor_service

    wanted = {str(key) for key in (task_keys or [])}
    rows = _select_retry_tasks(all_tasks, wanted)
    selected_keys = {str(task.task_key) for task in rows}
    changes = {str(key): str(value).strip() for key, value in (strategy_changes or {}).items()}
    unexpected_changes = set(changes) - selected_keys
    if unexpected_changes:
        raise AgentTeamValidationError(f"改道策略对应的任务不在本次重试范围：{', '.join(sorted(unexpected_changes))}")
    non_root_changes = {
        key for key in changes
        if key not in {str(task.task_key) for task in rows if task.status in {"failed", "dead_letter"}}
    }
    if non_root_changes:
        raise AgentTeamValidationError(f"改道策略只能指定失败起点任务：{', '.join(sorted(non_root_changes))}")

    prepared: list[dict[str, Any]] = []
    for task in rows:
        change = changes.get(str(task.task_key), "")
        if task.status in {"failed", "dead_letter"}:
            if len(change) < 8 or change in task.instructions:
                raise AgentTeamValidationError(f"任务 {task.task_key} 重试前必须明确改变方案，不能原样重试")
        else:
            # 每个实际重跑的节点都需要唯一尝试指纹，包括过期任务及被上游重置的后继。
            # 原始业务指令保留不动；依赖结果变化会在新尝试上下文中重新核验。
            change = "根据本次重试后的依赖结果重新核验并执行任务"

        member = db.get(AgentTeamMember, int(task.member_id))
        task_input = _unjson(task.input_json, {})
        task_input = dict(task_input) if isinstance(task_input, dict) else {}
        simulated = SimpleNamespace(
            attempt_count=int(task.attempt_count or 0),
            input_json=_json(task_input),
        )
        _apply_execution_strategy(
            simulated,
            member,
            instruction=change,
            error=_json(_unjson(task.errors_json, [])),
            automatic=False,
            mode="user_directed_alternate_strategy",
        )
        task_input = _unjson(simulated.input_json, {})
        task_input = dict(task_input) if isinstance(task_input, dict) else {}

        address = str(member.address if member else "")
        task_row = {
            "task_key": str(task.task_key),
            "member_key": str(member.member_key if member else ""),
            "title": str(task.title or ""),
            "instructions": str(task.instructions or ""),
            "depends_on": [str(key) for key in _unjson(task.dependency_keys_json, [])],
            "input": task_input,
        }
        review = agent_supervisor_service.review_team_task(
            address=address,
            task_key=task_row["task_key"],
            title=task_row["title"],
            instructions=task_row["instructions"],
            task_input=task_input,
        )
        fingerprint = agent_supervisor_service.task_fingerprint(task_row, address)
        prepared.append({
            "task_key": task_row["task_key"],
            "member_key": task_row["member_key"],
            "title": task_row["title"],
            "status": str(task.status),
            "depends_on": task_row["depends_on"],
            "risk_level": review.risk_level,
            "reason": review.reason,
            "classification": review.classification,
            "needs_confirmation": bool(review.needs_confirmation),
            "fingerprint": fingerprint,
        })

    required = any(item["needs_confirmation"] for item in prepared)
    risk_level = agent_supervisor_service.maximum_risk(*(item["risk_level"] for item in prepared))
    canonical = {
        "team_id": int(team.id),
        "owner_user_id": int(team.user_id),
        "requested_task_keys": sorted(wanted),
        "affected_task_keys": [item["task_key"] for item in prepared],
        "strategy_changes": {key: changes[key] for key in sorted(changes)},
        "tasks": [
            {
                "task_key": item["task_key"],
                "fingerprint": item["fingerprint"],
                "status": item["status"],
                "depends_on": item["depends_on"],
                "risk_level": item["risk_level"],
                "reason": item["reason"],
                "classification": item["classification"],
                "needs_confirmation": item["needs_confirmation"],
            }
            for item in prepared
        ],
    }
    encoded = json.dumps(canonical, ensure_ascii=False, sort_keys=True, separators=(",", ":"), default=str)
    return {
        "team_id": int(team.id),
        "requires_confirmation": required,
        "risk_level": risk_level,
        "plan_sha256": hashlib.sha256(encoded.encode("utf-8")).hexdigest(),
        "tasks": prepared,
    }


def _supersede_unconsumed_terminal_notifications(
    db: Session,
    team: AgentTeam,
    user: User,
    *,
    next_generation: int,
) -> None:
    """重试前收敛未处理的旧终态回执，已完成历史记录原样保留。"""

    rows = db.query(AgentMeshMessage).filter(
        AgentMeshMessage.user_id == int(team.user_id),
        AgentMeshMessage.correlation_id == f"team:{team.id}",
        AgentMeshMessage.sent_from == "system:agent_team",
        AgentMeshMessage.status.in_(("queued", "delivered", "acknowledged", "processing")),
    ).order_by(AgentMeshMessage.id.asc()).with_for_update().all()
    for row in rows:
        context = _unjson(row.context_json, {})
        if not isinstance(context, dict) or context.get("team_terminal") is not True:
            continue
        if row.status == "processing":
            raise AgentTeamStateError("上一轮团队终态回执正在由小菱处理，请等待回复结束后再重试")
        context.update({
            "session_delivery": False,
            "superseded": True,
            "superseded_by_generation": int(next_generation),
        })
        row.context_json = _json(context)
        row.status = "completed"
        row.completed_at = _now()
        row.lease_token = None
        row.lease_expires_at = None
        row.next_attempt_at = None
        _mesh_event(
            db,
            team=team,
            message_id=row.message_id,
            status="completed",
            actor=f"user:{user.id}",
            detail={
                "summary": "用户启动新一轮团队重试，旧终态回执已收敛",
                "superseded_by_generation": int(next_generation),
            },
        )


def preview_retry_team(
    db: Session,
    user: User,
    team_id: int,
    *,
    task_keys: Optional[list[str]] = None,
    strategy_changes: Optional[dict[str, str]] = None,
) -> dict[str, Any]:
    """生成只读、账号绑定的重试风险预览和确定性确认摘要。"""
    team = _team_or_raise(db, user, team_id, lock=True)
    if team.status not in {"failed", "blocked", "completed", "queued", "running"}:
        raise AgentTeamStateError("当前团队状态不允许重试")
    return _build_retry_preview(
        db,
        team,
        _locked_team_tasks(db, team),
        task_keys=task_keys,
        strategy_changes=strategy_changes,
    )


def require_task_project_execution(db: Session, user: User, task: AgentTeamTask) -> None:
    """Dependent model tasks inherit their persisted ancestors' resource scope."""
    from app.core.exceptions import BadRequestError
    from app.services.project_member_service import require_scoped_project_execution

    rows = db.query(AgentTeamTask).filter_by(team_id=task.team_id).populate_existing().all()
    by_key = {row.task_key: row for row in rows}
    visited = set()
    visiting = set()
    def visit(row):
        if row.task_key in visiting:
            raise BadRequestError("团队依赖范围存在循环", code=40000)
        if row.task_key in visited:
            return
        visiting.add(row.task_key)
        require_scoped_project_execution(db, user, _unjson(row.input_json, {}))
        for key in _unjson(row.dependency_keys_json, []):
            dependency = by_key.get(key)
            if dependency is None:
                raise BadRequestError("团队依赖范围不存在", code=40000)
            visit(dependency)
        visiting.remove(row.task_key)
        visited.add(row.task_key)
    visit(task)


def cancel_response_teams(
    db: Session,
    user: User,
    *,
    run_id: str,
    surface: str,
    session_key: str,
    reason: str,
) -> int:
    """取消指定 Responses 根运行创建的全部未终止团队，并保留各自审计轨迹。"""
    attribution = run_attribution(db, int(user.id), run_id)
    root_run_id = int(attribution.get("root_agent_run_id") or 0)
    if not root_run_id:
        return 0
    teams = (
        db.query(AgentTeam)
        .filter(
            AgentTeam.user_id == int(user.id),
            AgentTeam.surface == surface,
            AgentTeam.session_key == session_key,
            AgentTeam.root_agent_run_id == root_run_id,
        )
        .order_by(AgentTeam.id.asc())
        .all()
    )
    active_teams = [team for team in teams if team.status not in _TERMINAL_TEAM]
    for team in active_teams:
        cancel_team(
            db,
            user,
            int(team.id),
            reason=reason,
            deliver_terminal_notification=False,
        )
    _suppress_parent_run_team_notifications(db, teams, now=_now())
    return len(active_teams)


def retry_team(
    db: Session,
    user: User,
    team_id: int,
    *,
    task_keys: Optional[list[str]] = None,
    strategy_changes: Optional[dict[str, str]] = None,
    supervisor_plan_sha256: str = "",
) -> dict[str, Any]:
    from app.services import agent_supervisor_service

    team = _team_or_raise(db, user, team_id, lock=True)
    if team.status not in {"failed", "blocked", "completed", "queued", "running"}:
        raise AgentTeamStateError("当前团队状态不允许重试")
    all_tasks = _locked_team_tasks(db, team)
    wanted = {str(key) for key in (task_keys or [])}
    changes = {str(key): str(value).strip() for key, value in (strategy_changes or {}).items()}
    preview = _build_retry_preview(
        db, team, all_tasks, task_keys=task_keys, strategy_changes=changes,
    )
    if supervisor_plan_sha256 and not secrets.compare_digest(supervisor_plan_sha256, preview["plan_sha256"]):
        raise AgentTeamStateError("重试计划已变化，请重新预览并确认")
    if preview["requires_confirmation"] and not secrets.compare_digest(
        supervisor_plan_sha256, preview["plan_sha256"],
    ):
        raise AgentTeamStateError("高风险重试尚未由当前账户确认，请重新预览并确认")

    if preview["requires_confirmation"]:
        authorized = [
            item["fingerprint"] for item in preview["tasks"]
            if item["risk_level"] in {agent_supervisor_service.HIGH, agent_supervisor_service.CRITICAL}
        ]
        _event(
            db,
            team,
            "supervisor.retry_reauthorized",
            actor_address=f"user:{user.id}",
            detail={
                "decision": agent_supervisor_service.ESCALATE,
                "risk_level": preview["risk_level"],
                "plan_sha256": preview["plan_sha256"],
                "tasks": preview["tasks"],
                "confirmed_by_user_id": int(user.id),
                "authorized_high_risk_fingerprints": authorized,
            },
        )

    rows = _select_retry_tasks(all_tasks, wanted)
    for task in rows:
        require_task_project_execution(db, user, task)
    next_generation = _team_execution_generation(db, int(team.id)) + 1
    _supersede_unconsumed_terminal_notifications(
        db, team, user, next_generation=next_generation,
    )
    for task in rows:
        previous_status = task.status
        previous_hash = _task_strategy_hash(task)
        member = db.get(AgentTeamMember, task.member_id)
        strategy_instruction = changes.get(
            str(task.task_key),
            "根据本次重试后的依赖结果重新核验并执行任务",
        )
        execution_strategy = _apply_execution_strategy(
            task,
            member,
            instruction=strategy_instruction,
            error=_json(_unjson(task.errors_json, [])),
            automatic=False,
            mode="user_directed_alternate_strategy",
        )
        task.status = "queued" if not _unjson(task.dependency_keys_json, []) else "waiting_dependency"
        # 保留历史尝试次数，确保每次领取生成新的请求消息 ID，且审计能还原完整重试链。
        task.next_attempt_at = _now() if task.status == "queued" else None
        task.completed_at = None
        task.result_json = "{}"
        task.artifacts_json = "[]"
        task.errors_json = "[]"
        task.lease_token = None
        task.lease_expires_at = None
        new_hash = _task_strategy_hash(task)
        _event(
            db,
            team,
            "task.retry_requested",
            task=task,
            from_status=previous_status,
            to_status=task.status,
            actor_address=f"user:{user.id}",
            detail={
                "strategy_change": strategy_instruction,
                "execution_strategy": execution_strategy,
                "previous_strategy_hash": previous_hash,
                "new_strategy_hash": new_hash,
            },
        )
    team.status = "queued"
    team.completed_at = None
    team.error_json = "{}"
    team.summary_json = "{}"
    _event(
        db,
        team,
        "team.retry_requested",
        from_status="failed",
        to_status="queued",
        actor_address=f"user:{user.id}",
        detail={
            "task_keys": list(wanted),
            "strategy_changes": sorted(changes),
            "supervisor_plan_sha256": preview["plan_sha256"],
        },
    )
    _refresh_member_statuses(db, team)
    db.commit()
    return _team_out(db, team, include_events=True)


def archive_team(db: Session, user: User, team_id: int, *, reason: str = "归档") -> dict[str, Any]:
    team = _team_or_raise(db, user, team_id, lock=True)
    if team.status not in _TERMINAL_TEAM:
        raise AgentTeamStateError("仅终态团队可以归档")
    if team.archived_at is None:
        team.archived_at = _now()
        _event(db, team, "team.archived", actor_address=f"user:{user.id}", detail={"reason": reason})
        db.commit()
    return _team_out(db, team, include_events=True)
