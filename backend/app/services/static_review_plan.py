"""Server-owned contract for the native, tool-free static review delegation."""

import json
from collections.abc import Mapping

from app.core.config import settings
from app.models.agent_response_run import AgentResponseRun
from app.models.agent_team import AgentTeamEvent, AgentTeamMember, AgentTeamTask


OUTPUT_LIMIT = 1024
TOOLS = ("list_agents", "create_agent_team", "get_agent_team")
INSTRUCTIONS = (
    "你是当前用户的静态代码质量审查协调员。用户选择的目标、人数和成员职责来自本轮消息，"
    "只处理命名、可读性、注释、测试建议与维护性。先 list_agents，随后一次 create_agent_team。"
    "全部成员以 temporary:<member_key> 和简短 definition 定义，不声明 capabilities。"
    "每名 worker 的 input.operation 为 answer_question，核验员为 verifier，"
    "在 worker 的 input.text 写出具体问题。其核验任务的 input.operation 为 verify_results，depends_on 引用工作任务。每个任务提供简短 title 和 instructions。"
    "已有明确且已获授权的项目或文件可填 project_id、file_id 或 file_ids。缺少源码时须明确说明。"
    "只能阅读、分析已提供的源码或前置结果；不要访问网址、调用外部工具、执行命令、测试或改写文件。"
    "创建后用 get_agent_team 读取同一团队，再准确报告团队号与当前状态。"
)


def output_limit() -> int:
    return min(settings.deepseek_max_output_tokens, OUTPUT_LIMIT)


def run_metadata(row) -> dict:
    if row is None or row.surface != "user":
        return {}
    try:
        state = json.loads(row.checkpoint_json)
    except (TypeError, ValueError):
        return {}
    meta = state.get("context_metadata") if isinstance(state, dict) else None
    return meta if isinstance(meta, dict) else {}


def is_static_run(row) -> bool:
    return run_metadata(row).get("static_review_plan") is True


def check_source(db, user, source):
    from app.core.permission_codes import PermissionCode
    from app.services import code_file_service, rbac_service
    from app.services.project_member_service import require_scoped_project_execution

    if not all(rbac_service.check_permission(db, user.id, code) for code in
               (PermissionCode.PROJECT_VIEW, PermissionCode.FILE_VIEW)):
        raise ValueError("当前账号没有读取所选静态审查文件的权限")
    require_scoped_project_execution(db, user, source)
    meta = code_file_service.get_file_meta(db, user, source["file_id"])
    if meta["project_id"] != source["project_id"] or meta["is_binary"]:
        raise ValueError("请从所选项目选择可读取的文本文件")


def bind_source(data, source, *, worker):
    """An explicit selection is authoritative. Never silently replace a competing source."""
    if (("project_id" in data and data["project_id"] != source["project_id"])
            or ("file_id" in data and data["file_id"] != source["file_id"])
            or ("file_ids" in data and data["file_ids"] != [source["file_id"]])):
        raise ValueError("任务文件与本轮选定的静态审查文件不一致")
    if worker:
        return {**{key: value for key, value in data.items() if key != "file_ids"}, **source}
    return data


def parent_for_team(db, team):
    """Only the immediate, same-user and same-session parent may authorize this mode."""
    if team.surface != "user" or not team.agent_run_id:
        return None
    return db.query(AgentResponseRun).filter_by(
        id=team.agent_run_id, user_id=team.user_id, surface="user", session_key=team.session_key,
    ).first()


def permits_graph(members, tasks) -> bool:
    if not isinstance(members, list) or not members or not isinstance(tasks, list) or not tasks:
        return False
    roles = {}
    for member in members:
        if not isinstance(member, Mapping):
            return False
        key, role = member.get("member_key"), member.get("role", "worker")
        if (not isinstance(key, str) or not key or key in roles or member.get("address") != f"temporary:{key}"
                or member.get("capabilities") or member.get("template_id") or member.get("template_version_id")
                or role not in ("worker", "verifier", "summarizer")):
            return False
        roles[key] = role
    workers = set()
    verifications = []
    seen_tasks = set()
    used_members = set()
    for task in tasks:
        if not isinstance(task, Mapping):
            return False
        key = task.get("member_key")
        task_key = task.get("task_key")
        deps = task.get("depends_on", [])
        if (not isinstance(task_key, str) or not task_key or task_key in seen_tasks
                or not isinstance(deps, list) or any(not isinstance(item, str) for item in deps)):
            return False
        seen_tasks.add(task_key)
        data = task.get("input")
        if (not isinstance(key, str) or key not in roles or not isinstance(data, dict)
                or set(data) - {"operation", "text", "project_id", "file_id", "file_ids"}):
            return False
        for field in ("project_id", "file_id"):
            if field in data and (type(data[field]) is not int or data[field] <= 0):
                return False
        ids = data.get("file_ids", [])
        if (not isinstance(ids, list) or any(type(i) is not int or i <= 0 for i in ids)
                or ("file_ids" in data and ("file_id" in data or not 1 <= len(ids) <= 5 or len(set(ids)) != len(ids)))):
            return False
        if "text" in data and not isinstance(data["text"], str):
            return False
        used_members.add(key)
        if roles[key] == "worker":
            if data.get("operation") not in ("analyze", "answer_question"):
                return False
            if data["operation"] == "answer_question" and not (data.get("text") or "").strip():
                return False
            if deps:
                return False
            workers.add(task_key)
        elif data.get("operation") == "verify_results" and isinstance(task.get("depends_on"), list):
            verifications.append(set(deps))
        else:
            return False
    return bool(workers and roles.keys() == used_members and verifications
                and all(deps and deps <= workers for deps in verifications)
                and set.union(*verifications) == workers)


class StaticReviewContractError(ValueError):
    """The persisted static review no longer matches its authorized task graph."""


def _static_task_input(db, team, task):
    data = json.loads(task.input_json)
    if not isinstance(data, dict) or "_execution_strategy" not in data:
        return data
    strategy = data.pop("_execution_strategy")
    event = db.query(AgentTeamEvent).filter(
        AgentTeamEvent.team_id == team.id, AgentTeamEvent.user_id == team.user_id,
        AgentTeamEvent.task_id == task.id,
        AgentTeamEvent.event_type.in_(("task.retry_queued", "task.lease_retry_queued", "task.retry_requested")),
    ).order_by(AgentTeamEvent.id.desc()).first()
    recorded = json.loads(event.detail_json).get("execution_strategy") if event else None
    if (not isinstance(strategy, dict) or not isinstance(recorded, dict)
            or type(strategy.get("attempt")) is not int
            or strategy["attempt"] not in (task.attempt_count, task.attempt_count + 1)
            or json.dumps(strategy, sort_keys=True) != json.dumps(recorded, sort_keys=True)):
        raise StaticReviewContractError("静态审查的重试记录与原任务不匹配")
    return data


def verified_static_team(db, team) -> bool:
    if not team.agent_run_id:
        return False
    parent = db.get(AgentResponseRun, team.agent_run_id)
    if not is_static_run(parent):
        return False
    if team.surface != parent.surface or team.user_id != parent.user_id or team.session_key != parent.session_key:
        raise StaticReviewContractError("静态团队与原运行的归属不一致")
    members = db.query(AgentTeamMember).filter_by(team_id=team.id).all()
    tasks = db.query(AgentTeamTask).filter_by(team_id=team.id).all()
    by_id = {m.id: m.member_key for m in members}
    if any(m.kind != "temporary" for m in members):
        raise StaticReviewContractError("静态审查的成员类型已变更")
    graph_members = [
        {"member_key": m.member_key, "role": m.role, "address": m.address,
         "template_id": m.template_id, "template_version_id": m.template_version_id}
        for m in members
    ]
    try:
        graph_tasks = [
            {"task_key": task.task_key, "member_key": by_id.get(task.member_id),
             "depends_on": json.loads(task.dependency_keys_json), "input": _static_task_input(db, team, task)}
            for task in tasks
        ]
    except (json.JSONDecodeError, TypeError, AttributeError) as exc:
        raise StaticReviewContractError("静态审查的任务记录无效") from exc
    source = run_metadata(parent).get("static_review_source")
    if not permits_graph(graph_members, graph_tasks):
        raise StaticReviewContractError("静态审查的任务图不符合原运行授权")
    if source:
        roles = {m.member_key: m.role for m in members}
        for task in graph_tasks:
            data = task["input"]
            try:
                bound = bind_source(data, source, worker=roles.get(task["member_key"]) == "worker")
            except ValueError as exc:
                raise StaticReviewContractError("静态任务未绑定原运行选定的文件") from exc
            if data != bound:
                raise StaticReviewContractError("静态任务未绑定原运行选定的文件")
    return True
