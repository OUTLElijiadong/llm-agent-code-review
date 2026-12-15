"""小菱协同群与多角色管理员协作服务。"""

from __future__ import annotations

import copy
import json
import re
import threading
import time
import weakref
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

from sqlalchemy import inspect, or_
from sqlalchemy.orm import Session, sessionmaker

from app.core.exceptions import ForbiddenError, NotFoundError, ValidationError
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

LONG_RUNNING_OPS_ACTIONS = frozenset({
    "backup_database",
    "verify_backup",
    "database_maintenance",
    "cleanup",
    "rollback_application",
    "restore_database",
})

_HEALTH_SNAPSHOT_ACTIONS = ("status", "certificate_status", "db_health", "host_inventory")
_AUTO_REPLY_KW_RE = re.compile(r"(审批|待审|催办|状态|巡检|健康|总结|概况|风险|运维)")

_PRESENCE_LOCK = threading.Lock()
_PRESENCE_TTL_SECONDS = 180
_PRESENCE_KEY_PREFIX = "prism:council:presence:"
_PRESENCE_HEARTBEATS: dict[int, float] = {}
_PRESENCE_TIMESTAMPS: dict[int, datetime] = {}
_PRESENCE_REDIS_CLIENT: Any = None
_PRESENCE_REDIS_BACKOFF_UNTIL = 0.0
_OPS_CAPABILITIES_CACHE_KEY: Any = None
_OPS_CAPABILITIES_CACHE: list[dict[str, Any]] = []


def _get_presence_redis() -> Any:
    """获取用于多 worker 协同在线态共享的 Redis 客户端；不可用时退回本地内存。"""
    global _PRESENCE_REDIS_CLIENT, _PRESENCE_REDIS_BACKOFF_UNTIL
    now_mono = time.monotonic()
    if now_mono < _PRESENCE_REDIS_BACKOFF_UNTIL:
        return None
    if _PRESENCE_REDIS_CLIENT is not None:
        return _PRESENCE_REDIS_CLIENT
    try:
        from app.core.config import settings

        if not settings.redis_url or settings.app_env == "test":
            _PRESENCE_REDIS_BACKOFF_UNTIL = now_mono + 60.0
            return None
        import redis

        client = redis.Redis.from_url(
            settings.redis_url,
            decode_responses=True,
            socket_connect_timeout=0.6,
            socket_timeout=0.6,
        )
        client.ping()
        _PRESENCE_REDIS_CLIENT = client
        return client
    except Exception:
        _PRESENCE_REDIS_BACKOFF_UNTIL = now_mono + 30.0
        _PRESENCE_REDIS_CLIENT = None
        return None


def touch_presence(user_id: Optional[int]) -> None:
    if user_id is None or int(user_id) <= 0:
        return
    uid = int(user_id)
    now_mono = time.monotonic()
    now_utc = datetime.now(timezone.utc)
    seen_iso = iso_utc(now_utc)
    with _PRESENCE_LOCK:
        _PRESENCE_HEARTBEATS[uid] = now_mono
        _PRESENCE_TIMESTAMPS[uid] = now_utc
    client = _get_presence_redis()
    if client is not None:
        try:
            client.set(f"{_PRESENCE_KEY_PREFIX}{uid}", seen_iso, ex=_PRESENCE_TTL_SECONDS)
        except Exception:
            pass


def is_user_online(
    user_id: Optional[int],
    *,
    viewer_user_id: Optional[int] = None,
) -> tuple[bool, Optional[str]]:
    if user_id is None or int(user_id) <= 0:
        return False, None
    uid = int(user_id)
    now_mono = time.monotonic()
    with _PRESENCE_LOCK:
        ts = _PRESENCE_HEARTBEATS.get(uid)
        dt = _PRESENCE_TIMESTAMPS.get(uid)
    last_seen = iso_utc(dt) if dt is not None else None
    client = _get_presence_redis()
    if client is not None:
        try:
            val = client.get(f"{_PRESENCE_KEY_PREFIX}{uid}")
            if val:
                return True, str(val)
        except Exception:
            pass
    if viewer_user_id is not None and int(viewer_user_id) == uid:
        return True, last_seen or iso_utc(datetime.now(timezone.utc))
    if ts is not None and (now_mono - ts) <= _PRESENCE_TTL_SECONDS:
        return True, last_seen
    return False, last_seen


def _publish_council_event(
    row: ButlerCouncilMessage,
    enterprise_names: Optional[dict[int, str]] = None,
) -> None:
    try:
        from app.agents.event_bus import AgentEventBus
        from app.agents.events import AgentEvent, AgentEventType

        ent_id = int(row.enterprise_id) if row.enterprise_id is not None else None
        serialized = _serialize_message(row, enterprise_names)
        AgentEventBus.instance().publish(
            AgentEvent(
                type=AgentEventType.PROGRESS,
                agent="butler_council",
                trace_id=f"council_{int(row.id)}",
                message=str(row.message_kind or "chat"),
                payload={
                    "message_id": int(row.id),
                    "enterprise_id": ent_id,
                    "channel_scope": f"enterprise:{ent_id}" if ent_id is not None else "platform_internal",
                    "message_kind": str(row.message_kind or "chat"),
                    "approval_id": int(row.approval_id) if row.approval_id is not None else None,
                    "message": serialized,
                },
                user_id=None,
            )
        )
    except Exception:
        pass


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


_HAS_COUNCIL_TABLE_CACHE: weakref.WeakKeyDictionary[Any, bool] = weakref.WeakKeyDictionary()


def _council_table_exists(db: Session) -> bool:
    try:
        bind = db.get_bind()
        if bind is None:
            return False
        if _HAS_COUNCIL_TABLE_CACHE.get(bind) is True:
            return True
        exists = bool(inspect(bind).has_table("butler_council_message"))
        if exists:
            try:
                _HAS_COUNCIL_TABLE_CACHE[bind] = True
            except TypeError:
                pass
        return exists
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
        online, last_seen = is_user_online(int(super_user.id), viewer_user_id=identity.user_id)
        nodes.append({
            "butler_key": key,
            "butler_name": "最高管理员 · 小菱",
            "owner_name": _display_name(super_user),
            "role_kind": "super_admin",
            "enterprise_id": None,
            "enterprise_name": None,
            "auto_approve_privilege": True,
            "online": online,
            "last_seen_at": last_seen,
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
        online, last_seen = is_user_online(int(u.id), viewer_user_id=identity.user_id)
        nodes.append({
            "butler_key": key,
            "butler_name": f"平台管理员 · {owner}的小菱",
            "owner_name": owner,
            "role_kind": "platform_admin",
            "enterprise_id": None,
            "enterprise_name": None,
            "auto_approve_privilege": False,
            "online": online,
            "last_seen_at": last_seen,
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
        online, last_seen = is_user_online(int(u.id), viewer_user_id=identity.user_id)
        nodes.append({
            "butler_key": key,
            "butler_name": f"企业管理员 · {ent.name}的小菱",
            "owner_name": _display_name(u),
            "role_kind": "enterprise_admin",
            "enterprise_id": int(ent.id),
            "enterprise_name": ent.name,
            "member_role": member.role,
            "auto_approve_privilege": False,
            "online": online,
            "last_seen_at": last_seen,
        })

    return nodes


def _resolve_enterprise_names(db: Session, enterprise_ids: set[int]) -> dict[int, str]:
    clean_ids = [int(eid) for eid in enterprise_ids if eid is not None and int(eid) > 0]
    if not clean_ids:
        return {}
    rows = db.query(Enterprise.id, Enterprise.name).filter(Enterprise.id.in_(clean_ids)).all()
    return {int(eid): str(name or f"企业 #{eid}") for eid, name in rows}


def _serialize_message(
    row: ButlerCouncilMessage,
    enterprise_names: Optional[dict[int, str]] = None,
) -> dict[str, Any]:
    ent_id = int(row.enterprise_id) if row.enterprise_id is not None else None
    ent_name = (enterprise_names or {}).get(ent_id) if ent_id is not None else None
    return {
        "id": int(row.id),
        "sender_user_id": int(row.sender_user_id) if row.sender_user_id is not None else None,
        "sender_butler_key": row.sender_butler_key,
        "sender_butler_name": row.sender_butler_name,
        "sender_role_kind": row.sender_role_kind,
        "enterprise_id": ent_id,
        "channel_scope": f"enterprise:{ent_id}" if ent_id is not None else "platform_internal",
        "channel_label": f"企业 · {ent_name}" if ent_name else (f"企业 #{ent_id}" if ent_id is not None else "平台内部治理"),
        "message_kind": row.message_kind,
        "content": row.content,
        "mentions": _safe_json_load(row.mentions_json, []),
        "approval_id": int(row.approval_id) if row.approval_id is not None else None,
        "meta": _safe_json_load(row.meta_json, {}),
        "create_time": iso_utc(row.create_time),
    }


def _serialize_approval(
    db: Session,
    actor: User,
    item: ApprovalItem,
    identity: Optional[CouncilIdentity] = None,
) -> dict[str, Any]:
    req_super = approval_service.requires_super_admin(db, item)
    if identity is None:
        identity = resolve_council_identity(db, actor)
    can_decide = bool(
        identity
        and (
            identity.role_kind == "super_admin"
            or (identity.role_kind == "platform_admin" and not req_super)
        )
    )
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
        "requires_super_admin": req_super,
        "approval_domain": "platform",
        "enterprise_id": None,
        "can_decide": can_decide,
        "route": "/admin/governance",
        "create_time": iso_utc(item.create_time),
        "decided_at": iso_utc(item.decided_at) if item.decided_at else None,
    }


_OPS_ACTION_META: dict[str, tuple[str, str, str]] = {
    "status": ("系统健康巡检", "读取核心容器、进程与服务状态总览", "health"),
    "certificate_status": ("HTTPS 证书状态", "检查站点 TLS 证书有效期与自动续期状态", "health"),
    "db_health": ("数据库健康检查", "检查 MySQL 连接池、表状态与复制健康度", "health"),
    "host_inventory": ("宿主机资源盘点", "读取 CPU、内存、磁盘及运行节点摘要", "health"),
    "backup_database": ("立即备份数据库", "执行隔离压缩备份并校验 SHA-256", "maintenance"),
    "verify_backup": ("校验最新备份", "在隔离验证库恢复并核对表数量与 Alembic 版本", "recovery"),
    "backup_audit": ("备份审计日志", "检查近期定时备份与恢复演练记录", "audit"),
    "journal_query": ("系统日志查询", "检索宿主机 systemd / 服务运行日志", "audit"),
    "list_directory": ("受限目录浏览", "查看白名单运维目录下的文件列表", "audit"),
    "read_text_file": ("只读配置文件", "安全读取白名单文本配置或巡检摘要", "audit"),
    "ssh_login_events": ("SSH 登录审计", "排查近期异常登录与暴力破解行为", "audit"),
    "flytrap_attack_events": ("诱捕层拦截事件", "汇总 decoy 诱捕层捕获的扫描与试探源", "audit"),
    "nginx_attack_events": ("Nginx 异常访问审计", "统计 4xx/5xx 高频异常与疑似攻击流量", "audit"),
    "db_threat_signals": ("数据库异常信号", "检测高危查询、异常连接及权限变动信号", "audit"),
    "ip_attribution": ("IP 威胁与归属溯源", "查询指定来源 IP 的威胁情报表与归属地", "audit"),
    "restart_service": ("重启指定服务", "优雅重启白名单内的应用/代理服务（高风险）", "maintenance"),
    "nginx_reload": ("重载 Nginx 配置", "零停机校验并重载前端反向代理配置", "maintenance"),
    "renew_certificate": ("续期 HTTPS 证书", "触发 TLS 证书强制续签检查与加载", "maintenance"),
    "database_maintenance": ("数据库维护整理", "执行常规只读诊断与索引统计更新", "maintenance"),
    "update_config": ("动态更新白名单配置", "修改允许动态调整的安全运行时配置项", "maintenance"),
    "rollback_application": ("应用版本回滚", "将应用切回指定的历史已验证版本（高风险）", "recovery"),
    "restore_database": ("数据库定点恢复", "从已校验备份恢复数据库状态（极高风险）", "recovery"),
    "cleanup": ("清理过期运维缓存", "安全清理超期临时镜像与过期归档缓存", "maintenance"),
}

_OPS_PARAM_HINTS: dict[str, str] = {
    "service": "选择服务：backend / frontend / mysql / redis / clamav",
    "unit": "systemd 单元名，如 prism-backup.service",
    "since": "起始时间（可选），如 1 hour ago",
    "lines": "返回日志行数（1–500），如 100",
    "path": "宿主机白名单绝对路径，如 /opt/code-review/deploy",
    "max_bytes": "最大读取字节数（1–262144），如 16384",
    "file": "备份文件名，如 code_review_latest.sql.gz",
    "key": "允许动态更新的配置键名",
    "value": "新配置值",
    "target": "回滚范围（可选）：all / backend / frontend",
    "ip": "单个 IPv4 / IPv6 地址，如 1.2.3.4",
    "since_hours": "回溯小时数（1–720），如 24",
    "limit": "最大返回条数，如 50",
    "failure_threshold": "失败次数阈值（1–5000），如 10",
    "focus": "登录焦点（可选）：all / accepted / failed",
}


def coerce_ops_params(action: str, raw_params: Any) -> dict[str, Any]:
    """根据 ops_service 白名单 Schema 校验并强转动态运维参数类型。"""
    from app.services import ops_service

    clean_action = (action or "").strip()
    if clean_action not in ops_service.ACTION_RISKS or clean_action in ops_service.INTERNAL_SECURITY_ACTIONS:
        raise ValidationError(f"不支持的动态运维动作：{clean_action}")
    if raw_params is None:
        raw_params = {}
    if not isinstance(raw_params, dict):
        raise ValidationError("运维参数 params 必须是对象")

    allowed = ops_service.ACTION_PARAM_KEYS.get(clean_action, set())
    extra = set(raw_params) - allowed
    if extra:
        raise ValidationError(f"动作 {clean_action} 包含未允许参数：{', '.join(sorted(extra))}")

    schema = ops_service.ACTION_PARAM_SCHEMAS.get(clean_action, {})
    props = schema.get("properties", {}) if isinstance(schema, dict) else {}
    required = set(ops_service.ACTION_REQUIRED_PARAMS.get(clean_action, set()))

    coerced: dict[str, Any] = {}
    for key, val in raw_params.items():
        if val is None:
            continue
        if isinstance(val, str) and not val.strip():
            continue
        expected = ops_service.ACTION_PARAM_TYPES.get(key)
        prop_meta = props.get(key, {}) if isinstance(props, dict) else {}
        if expected is int:
            if isinstance(val, bool):
                raise ValidationError(f"参数 {key} 必须是整数，不能为布尔值")
            if isinstance(val, int):
                parsed = val
            elif isinstance(val, str) and re.fullmatch(r"[+-]?\d+", val.strip()):
                parsed = int(val.strip())
            else:
                raise ValidationError(f"参数 {key} 必须是有效整数")
            min_v = prop_meta.get("minimum")
            max_v = prop_meta.get("maximum")
            if min_v is not None and parsed < int(min_v):
                raise ValidationError(f"参数 {key} 不能小于 {min_v}")
            if max_v is not None and parsed > int(max_v):
                raise ValidationError(f"参数 {key} 不能大于 {max_v}")
            coerced[key] = parsed
        elif expected is str:
            text = str(val).strip()
            enum_vals = prop_meta.get("enum")
            if isinstance(enum_vals, list) and text not in enum_vals:
                raise ValidationError(f"参数 {key} 必须为可选值之一：{', '.join(map(str, enum_vals))}")
            max_len = prop_meta.get("maxLength")
            if max_len is not None and len(text) > int(max_len):
                raise ValidationError(f"参数 {key} 长度不能超过 {max_len}")
            coerced[key] = text
        else:
            coerced[key] = val

    missing = [k for k in sorted(required) if k not in coerced]
    if missing:
        raise ValidationError(f"运维动作 {clean_action} 缺少必填参数：{', '.join(missing)}")

    try:
        return ops_service.validate_action_params(clean_action, coerced)
    except ValueError as exc:
        raise ValidationError(str(exc)) from exc


def _get_cached_ops_capabilities() -> list[dict[str, Any]]:
    """缓存静态宿主机运维能力目录及 Schema，避免每次 overview 请求深拷贝。"""
    global _OPS_CAPABILITIES_CACHE_KEY, _OPS_CAPABILITIES_CACHE
    from app.services import ops_service

    cache_key = (
        tuple(sorted(ops_service.ACTION_RISKS.items())),
        tuple(sorted(ops_service.INTERNAL_SECURITY_ACTIONS)),
    )
    if _OPS_CAPABILITIES_CACHE_KEY == cache_key and _OPS_CAPABILITIES_CACHE:
        return _OPS_CAPABILITIES_CACHE

    built: list[dict[str, Any]] = []
    for action, risk in ops_service.ACTION_RISKS.items():
        if action in ops_service.INTERNAL_SECURITY_ACTIONS:
            continue
        label, desc, cat = _OPS_ACTION_META.get(
            action,
            (action, f"宿主机白名单动作：{action}", "audit" if action in ops_service.READ_ONLY_ACTIONS else "maintenance"),
        )
        param_keys = sorted(ops_service.ACTION_PARAM_KEYS.get(action, set()))
        required_params = sorted(ops_service.ACTION_REQUIRED_PARAMS.get(action, set()))
        param_schema = copy.deepcopy(
            ops_service.ACTION_PARAM_SCHEMAS.get(
                action,
                {"type": "object", "properties": {}, "required": required_params, "additionalProperties": False},
            )
        )
        built.append({
            "action": action,
            "label": label,
            "description": desc,
            "category": cat,
            "risk_level": risk,
            "read_only": action in ops_service.READ_ONLY_ACTIONS,
            "auto_allowed": action in ops_service.AUTO_ACTIONS,
            "super_admin_only": action not in ops_service.AUTO_ACTIONS,
            "async_execution": action in LONG_RUNNING_OPS_ACTIONS,
            "param_keys": param_keys,
            "required_params": required_params,
            "param_hints": {k: _OPS_PARAM_HINTS.get(k, f"输入 {k}") for k in param_keys},
            "param_schema": param_schema,
        })
    _OPS_CAPABILITIES_CACHE_KEY = cache_key
    _OPS_CAPABILITIES_CACHE = built
    return built


def _ops_summary(db: Session, identity: CouncilIdentity) -> dict[str, Any]:
    if identity.role_kind not in {"super_admin", "platform_admin"}:
        return {"available": False, "recent_executions": [], "capabilities": [], "health_snapshot": []}
    from app.models.admin_chat import OpsExecution

    executions = []
    health_snapshot = []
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
                "finished_at": iso_utc(row.finished_at) if row.finished_at else None,
            })
        for act in _HEALTH_SNAPSHOT_ACTIONS:
            snap_row = (
                db.query(OpsExecution)
                .filter(OpsExecution.action == act)
                .order_by(OpsExecution.id.desc())
                .first()
            )
            if snap_row is not None:
                label = _OPS_ACTION_META.get(act, (act,))[0]
                health_snapshot.append({
                    "action": act,
                    "label": label,
                    "status": snap_row.status,
                    "duration_ms": snap_row.duration_ms,
                    "error": snap_row.error or "",
                    "started_at": iso_utc(snap_row.started_at),
                    "finished_at": iso_utc(snap_row.finished_at) if snap_row.finished_at else None,
                })
    except Exception:
        executions = []

    return {
        "available": True,
        "can_execute_ops": identity.role_kind == "super_admin",
        "can_request_ops": identity.role_kind in {"super_admin", "platform_admin"},
        "recent_executions": executions,
        "health_snapshot": health_snapshot,
        "capabilities": _get_cached_ops_capabilities(),
    }


def _count_enterprise_pending(db: Session, identity: CouncilIdentity) -> int:
    if not identity.enterprise_ids:
        return 0
    total = 0
    try:
        from app.models.enterprise_remote_approval import EnterpriseRemoteApproval

        total += int(
            db.query(EnterpriseRemoteApproval)
            .filter(
                EnterpriseRemoteApproval.enterprise_id.in_(identity.enterprise_ids),
                EnterpriseRemoteApproval.status == "pending",
            )
            .count()
        )
    except Exception:
        pass
    try:
        from app.models.enterprise_assistant_runtime import EnterpriseAssistantApproval

        total += int(
            db.query(EnterpriseAssistantApproval)
            .filter(
                EnterpriseAssistantApproval.enterprise_id.in_(identity.enterprise_ids),
                EnterpriseAssistantApproval.status == "pending",
            )
            .count()
        )
    except Exception:
        pass
    try:
        from app.models.enterprise_agent_team import EnterpriseAgentTeamApproval

        total += int(
            db.query(EnterpriseAgentTeamApproval)
            .filter(
                EnterpriseAgentTeamApproval.enterprise_id.in_(identity.enterprise_ids),
                EnterpriseAgentTeamApproval.status == "pending",
            )
            .count()
        )
    except Exception:
        pass
    return total


def get_access_state(db: Session, user: Optional[User]) -> dict[str, Any]:
    """非阻断查询当前账号在小菱协同群中的可见与操作能力（不会抛出 403）。"""
    identity = resolve_council_identity(db, user)
    if identity is None:
        return {
            "accessible": False,
            "role_kind": None,
            "butler_name": None,
            "can_ops": False,
            "can_execute_ops": False,
            "pending_count": 0,
        }
    touch_presence(identity.user_id)
    if identity.role_kind in {"super_admin", "platform_admin"}:
        pending_count = len(approval_service.list_items(db, status="pending", limit=40, actor=user))
    else:
        pending_count = _count_enterprise_pending(db, identity)
    return {
        "accessible": True,
        "role_kind": identity.role_kind,
        "butler_name": identity.butler_name,
        "can_ops": identity.can_ops,
        "can_execute_ops": identity.role_kind == "super_admin",
        "pending_count": pending_count,
    }


def record_heartbeat(db: Session, user: User) -> dict[str, Any]:
    """记录成员实时在线心跳并返回协同在线统计。"""
    identity = require_council_identity(db, user)
    touch_presence(identity.user_id)
    nodes = list_council_roster(db, identity)
    return {
        "ok": True,
        "butler_key": identity.butler_key,
        "online_count": sum(1 for node in nodes if node.get("online")),
        "total_count": len(nodes),
        "server_time": iso_utc(datetime.now(timezone.utc)),
    }


def _parse_channel_filter(
    identity: CouncilIdentity,
    channel: Optional[str],
    enterprise_id: Optional[int],
) -> tuple[str, Optional[int]]:
    clean_channel = (channel or "").strip() or "all"
    parsed_ent: Optional[int] = int(enterprise_id) if enterprise_id is not None else None
    if clean_channel.startswith("enterprise:"):
        raw_id = clean_channel.split(":", 1)[1].strip()
        if not raw_id.isdigit() or int(raw_id) <= 0:
            raise ValidationError("企业协同频道编号无效")
        ent_from_channel = int(raw_id)
        if parsed_ent is not None and parsed_ent != ent_from_channel:
            raise ValidationError("协同频道与企业编号参数冲突")
        parsed_ent = ent_from_channel
        clean_channel = "enterprise"
    elif clean_channel not in {"all", "platform"}:
        raise ValidationError(f"不支持的协同频道过滤值：{clean_channel}")

    if identity.role_kind == "enterprise_admin":
        if clean_channel == "platform":
            raise ForbiddenError("企业管理员无权访问平台内部治理频道", code=40300)
        if parsed_ent is not None and parsed_ent not in identity.enterprise_ids:
            raise ForbiddenError("无权访问其他企业的协同频道", code=40300)
        return ("enterprise" if parsed_ent is not None else "all"), parsed_ent

    return clean_channel, parsed_ent


def get_overview(
    db: Session,
    user: User,
    *,
    limit: int = 80,
    kind: Optional[str] = None,
    channel: Optional[str] = None,
    enterprise_id: Optional[int] = None,
    after_id: Optional[int] = None,
) -> dict[str, Any]:
    """返回小菱协同群总览（在线小菱节点、严格分频道对话流、可见审批、自动通过记录及动态运维状态）。"""
    identity = require_council_identity(db, user)
    touch_presence(identity.user_id)
    channel_mode, target_ent_id = _parse_channel_filter(identity, channel, enterprise_id)
    participants = list_council_roster(db, identity)

    messages: list[dict[str, Any]] = []
    if _council_table_exists(db):
        msg_q = db.query(ButlerCouncilMessage)
        if identity.role_kind == "enterprise_admin":
            # 严格租户频道隔离：企业管理员绝不可见 enterprise_id IS NULL 的平台内部广播/催办/对话。
            if target_ent_id is not None:
                msg_q = msg_q.filter(ButlerCouncilMessage.enterprise_id == target_ent_id)
            elif identity.enterprise_ids:
                msg_q = msg_q.filter(ButlerCouncilMessage.enterprise_id.in_(identity.enterprise_ids))
            else:
                msg_q = msg_q.filter(ButlerCouncilMessage.enterprise_id == -1)
        else:
            if channel_mode == "platform":
                msg_q = msg_q.filter(ButlerCouncilMessage.enterprise_id.is_(None))
            elif target_ent_id is not None:
                msg_q = msg_q.filter(ButlerCouncilMessage.enterprise_id == target_ent_id)

        if kind == "approvals":
            msg_q = msg_q.filter(
                ButlerCouncilMessage.message_kind.in_(("approval_remind", "approval_created", "approval_decided", "auto_approved"))
            )
        elif kind == "ops":
            msg_q = msg_q.filter(ButlerCouncilMessage.message_kind == "ops_notice")
        elif kind == "chat":
            msg_q = msg_q.filter(ButlerCouncilMessage.message_kind == "chat")

        if after_id is not None and int(after_id) > 0:
            msg_q = msg_q.filter(ButlerCouncilMessage.id > int(after_id))

        rows = msg_q.order_by(ButlerCouncilMessage.id.desc()).limit(max(1, min(int(limit), 200))).all()
        ent_ids_in_rows = {int(r.enterprise_id) for r in rows if r.enterprise_id is not None}
        ent_names = _resolve_enterprise_names(db, ent_ids_in_rows)
        messages = [_serialize_message(r, ent_names) for r in reversed(rows)]

    channels: list[dict[str, Any]] = []
    if identity.role_kind in {"super_admin", "platform_admin"}:
        channels.append({"key": "all", "label": "全部频道", "enterprise_id": None})
        channels.append({"key": "platform", "label": "平台内部治理", "enterprise_id": None})
        seen_ent_channels: set[int] = set()
        for node in participants:
            eid = node.get("enterprise_id")
            if eid is not None and int(eid) not in seen_ent_channels:
                seen_ent_channels.add(int(eid))
                channels.append({
                    "key": f"enterprise:{int(eid)}",
                    "label": f"企业 · {node.get('enterprise_name') or eid}",
                    "enterprise_id": int(eid),
                })
    else:
        if len(identity.enterprises) > 1:
            channels.append({"key": "all", "label": "全部所属企业", "enterprise_id": None})
        for ent in identity.enterprises:
            channels.append({
                "key": f"enterprise:{ent['id']}",
                "label": f"企业 · {ent['name']}",
                "enterprise_id": int(ent["id"]),
            })

    pending_approvals: list[dict[str, Any]] = []
    recent_auto_approved: list[dict[str, Any]] = []
    if identity.role_kind in {"super_admin", "platform_admin"}:
        pending_items = approval_service.list_items(db, status="pending", limit=40, actor=user)
        pending_approvals = [_serialize_approval(db, user, row, identity) for row in pending_items]
        auto_items = approval_service.list_items(db, status="auto_approved", limit=15, actor=user)
        recent_auto_approved = [_serialize_approval(db, user, row, identity) for row in auto_items]
    else:
        # 企业管理员展示其名下全部待批复企业域审批（远测、企业助手、企业团队）
        if identity.enterprise_ids:
            try:
                from app.models.enterprise_remote_approval import EnterpriseRemoteApproval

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
                        "title": f"企业远测审批 #{row.id} · {getattr(row, 'target_host', None) or row.target_url}",
                        "agent_code": "enterprise_remote_pentest",
                        "action": "enterprise.remote_pentest",
                        "resource": str(getattr(row, "target_url", None) or f"enterprise:{row.enterprise_id}"),
                        "risk_level": "high",
                        "status": row.status,
                        "decision": None,
                        "decision_reason": "",
                        "group": "enterprise_scoped",
                        "requires_super_admin": False,
                        "approval_domain": "enterprise_remote",
                        "enterprise_id": int(row.enterprise_id),
                        "can_decide": True,
                        "route": "/enterprise",
                        "create_time": iso_utc(row.create_time),
                        "decided_at": None,
                    })
            except Exception:
                pass
            try:
                from app.models.enterprise_assistant_runtime import EnterpriseAssistantApproval

                ast_rows = (
                    db.query(EnterpriseAssistantApproval)
                    .filter(
                        EnterpriseAssistantApproval.enterprise_id.in_(identity.enterprise_ids),
                        EnterpriseAssistantApproval.status == "pending",
                    )
                    .order_by(EnterpriseAssistantApproval.id.desc())
                    .limit(15)
                    .all()
                )
                for row in ast_rows:
                    pending_approvals.append({
                        "id": int(row.id),
                        "title": f"企业小菱审批 #{row.id} · {row.tool_name}",
                        "agent_code": "enterprise_assistant",
                        "action": row.tool_name,
                        "resource": f"enterprise:{row.enterprise_id}",
                        "risk_level": "medium",
                        "status": row.status,
                        "decision": None,
                        "decision_reason": "",
                        "group": "enterprise_scoped",
                        "requires_super_admin": False,
                        "approval_domain": "enterprise_assistant",
                        "enterprise_id": int(row.enterprise_id),
                        "can_decide": False,
                        "route": "/enterprise",
                        "create_time": iso_utc(row.create_time),
                        "decided_at": None,
                    })
            except Exception:
                pass
            try:
                from app.models.enterprise_agent_team import EnterpriseAgentTeamApproval

                team_rows = (
                    db.query(EnterpriseAgentTeamApproval)
                    .filter(
                        EnterpriseAgentTeamApproval.enterprise_id.in_(identity.enterprise_ids),
                        EnterpriseAgentTeamApproval.status == "pending",
                    )
                    .order_by(EnterpriseAgentTeamApproval.id.desc())
                    .limit(15)
                    .all()
                )
                for row in team_rows:
                    pending_approvals.append({
                        "id": int(row.id),
                        "title": f"企业团队审批 #{row.id} · {row.required_permission_code}",
                        "agent_code": "enterprise_agent_team",
                        "action": row.required_permission_code,
                        "resource": f"enterprise:{row.enterprise_id}",
                        "risk_level": "medium",
                        "status": row.status,
                        "decision": None,
                        "decision_reason": "",
                        "group": "enterprise_scoped",
                        "requires_super_admin": False,
                        "approval_domain": "enterprise_agent_team",
                        "enterprise_id": int(row.enterprise_id),
                        "can_decide": False,
                        "route": "/enterprise",
                        "create_time": iso_utc(row.create_time),
                        "decided_at": None,
                    })
            except Exception:
                pass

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
        "channels": channels,
        "participants": participants,
        "messages": messages,
        "pending_approvals": pending_approvals,
        "recent_auto_approved": recent_auto_approved,
        "ops_summary": _ops_summary(db, identity),
        "server_time": iso_utc(datetime.now(timezone.utc)),
        "latest_message_id": int(messages[-1]["id"]) if messages else 0,
    }


def _maybe_auto_butler_reply(
    db: Session,
    user: User,
    identity: CouncilIdentity,
    trigger_row: ButlerCouncilMessage,
    clean_mentions: list[str],
    clean_text: str,
    ent_names: dict[int, str],
) -> Optional[dict[str, Any]]:
    """当成员 @小菱 / @协同节点 询问审批或运维态势时，生成严格按频道隔离的结构化自动回应。"""
    has_butler_call = bool(clean_mentions) or ("@小菱" in clean_text) or ("@最高管理员" in clean_text)
    if not has_butler_call or not _AUTO_REPLY_KW_RE.search(clean_text):
        return None
    try:
        ent_id = int(trigger_row.enterprise_id) if trigger_row.enterprise_id is not None else None
        if ent_id is not None:
            scoped_identity = CouncilIdentity(
                user_id=identity.user_id,
                role_kind="enterprise_admin",
                butler_key=identity.butler_key,
                butler_name=identity.butler_name,
                owner_name=identity.owner_name,
                enterprise_ids=[ent_id],
            )
            pending_count = _count_enterprise_pending(db, scoped_identity)
            ent_label = ent_names.get(ent_id, f"企业 #{ent_id}")
            reply_text = (
                f"【{ent_label} · 小菱协同播报】当前所属企业待批复事项共 {pending_count} 项。"
                + ("可通过左侧审批队列直接处理企业远测审批或前往企业空间确认。" if pending_count > 0 else "审批队列已清空，暂无积压事项。")
            )
            sender_key = f"butler:ent-assistant:{ent_id}"
            sender_name = "企业协同管家 · 小菱"
            sender_role = "enterprise_admin"
        else:
            if identity.role_kind not in {"super_admin", "platform_admin"}:
                return None
            pending_items = approval_service.list_items(db, status="pending", limit=20, actor=user)
            if pending_items:
                top_titles = "；".join(f"#{item.id} {item.title[:30]}" for item in pending_items[:3])
                appr_summary = f"平台待审批 {len(pending_items)} 项（{top_titles}）"
            else:
                appr_summary = "平台待审批队列已清空"
            from app.models.admin_chat import OpsExecution

            latest_ops = db.query(OpsExecution).order_by(OpsExecution.id.desc()).first()
            if latest_ops is not None:
                dur = f"{latest_ops.duration_ms}ms" if latest_ops.duration_ms is not None else "运行中"
                ops_summary = f"最近运维 `{latest_ops.action}`：{latest_ops.status}（{dur}）"
            else:
                ops_summary = "近期暂无宿主机运维执行记录"
            reply_text = f"【平台协同中枢 · 小菱自动播报】{appr_summary}；{ops_summary}。"
            sender_key = "butler:hub"
            sender_name = "最高管理员中枢 · 小菱"
            sender_role = "super_admin"

        reply_row = ButlerCouncilMessage(
            sender_user_id=None,
            sender_butler_key=sender_key,
            sender_butler_name=sender_name,
            sender_role_kind=sender_role,
            enterprise_id=ent_id,
            message_kind="chat",
            content=reply_text[:1900],
            mentions_json="[]",
            approval_id=trigger_row.approval_id,
            meta_json=json.dumps(
                {"auto_reply": True, "reply_to": int(trigger_row.id)},
                ensure_ascii=False,
            ),
        )
        db.add(reply_row)
        db.commit()
        db.refresh(reply_row)
        _publish_council_event(reply_row, ent_names)
        return _serialize_message(reply_row, ent_names)
    except Exception:
        try:
            db.rollback()
        except Exception:
            pass
        return None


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
    touch_presence(identity.user_id)
    clean_text = (content or "").strip()
    if not clean_text or len(clean_text) > 2000:
        raise ValidationError("消息内容不能为空且不超过 2000 字")
    kind = message_kind if message_kind in _VALID_MESSAGE_KINDS else "chat"
    scoped_enterprise: Optional[int] = None
    if enterprise_id is not None:
        if identity.role_kind == "enterprise_admin" and int(enterprise_id) not in identity.enterprise_ids:
            raise ForbiddenError("无权向其他企业发送协同消息", code=40300)
        target_ent = db.query(Enterprise).filter(Enterprise.id == int(enterprise_id), Enterprise.status == "active").first()
        if target_ent is None:
            raise ValidationError("目标企业不存在或未激活")
        scoped_enterprise = int(enterprise_id)
    elif identity.role_kind == "enterprise_admin":
        if not identity.enterprise_ids:
            raise ForbiddenError("当前账号无有效归属企业，无法发送协同消息", code=40300)
        scoped_enterprise = identity.enterprise_ids[0]

    clean_mentions = [str(m).strip()[:80] for m in (mentions or []) if str(m).strip()][:12]
    ent_names = _resolve_enterprise_names(db, {scoped_enterprise} if scoped_enterprise is not None else set())
    # 3 秒内同账号、同范围、同内容的重复双击防抖（统一 UTC 朴素时间戳对比）
    recent = (
        db.query(ButlerCouncilMessage)
        .filter(
            ButlerCouncilMessage.sender_user_id == identity.user_id,
            ButlerCouncilMessage.message_kind == kind,
            ButlerCouncilMessage.content == clean_text,
            ButlerCouncilMessage.enterprise_id == scoped_enterprise,
        )
        .order_by(ButlerCouncilMessage.id.desc())
        .first()
    )
    if recent is not None and recent.create_time is not None:
        now_naive = datetime.now(timezone.utc).replace(tzinfo=None)
        created = (
            recent.create_time.astimezone(timezone.utc).replace(tzinfo=None)
            if recent.create_time.tzinfo
            else recent.create_time
        )
        if 0 <= (now_naive - created).total_seconds() <= 3:
            return _serialize_message(recent, ent_names)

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
    _publish_council_event(row, ent_names)
    if kind == "chat" and not (meta or {}).get("auto_reply"):
        _maybe_auto_butler_reply(db, user, identity, row, clean_mentions, clean_text, ent_names)
    return _serialize_message(row, ent_names)


def submit_async_ops_execution(
    db: Session,
    super_admin: User,
    *,
    action: str,
    params: dict[str, Any],
    request_id: str,
) -> dict[str, Any]:
    """针对备份/校验/维护等长耗时运维动作启动后台异步执行，立即返回 202 受理状态。"""
    from app.services import ops_service

    coerced = coerce_ops_params(action, params)
    if not is_unique_super_admin(db, super_admin):
        raise ForbiddenError("仅唯一超级管理员可执行动态运维动作", code=40300)
    touch_presence(super_admin.id)

    risk = ops_service.ACTION_RISKS[action]
    label = _OPS_ACTION_META.get(action, (action,))[0]
    notify_ops_event(
        db,
        actor=super_admin,
        action=action,
        status="running",
        summary=f"已受理「{label}」后台异步执行（请求号 {request_id[:12]}）",
    )

    actor_id = int(super_admin.id)
    target_bind = db.get_bind()
    session_factory = sessionmaker(autocommit=False, autoflush=False, expire_on_commit=False, bind=target_bind)

    def _worker() -> None:
        worker_db = session_factory()
        try:
            actor_row = worker_db.query(User).filter(User.id == actor_id).first()
            ops_service.execute(
                worker_db,
                actor_row,
                action=action,
                params=coerced,
                request_id=request_id,
                source="butler_council_ops",
            )
        except Exception as exc:  # noqa: BLE001 - ensure async receipt never dies silently
            notify_ops_event(
                worker_db,
                actor=None,
                action=action,
                status="failed",
                summary=f"后台异步执行失败（{request_id[:12]}）：{str(exc)[:300]}",
            )
        finally:
            worker_db.close()

    thread = threading.Thread(target=_worker, name=f"ops-async-{request_id[:10]}", daemon=True)
    thread.start()
    return {
        "request_id": request_id,
        "action": action,
        "label": label,
        "risk_level": risk,
        "status": "running",
        "async_mode": True,
        "message": f"「{label}」已进入后台异步执行，完成后将自动向协同群投递回执。",
    }


def get_ops_execution_status(db: Session, user: User, request_id: str) -> dict[str, Any]:
    """查询指定运维请求编号的当前执行状态与结构化回执。"""
    identity = require_council_identity(db, user)
    if identity.role_kind not in {"super_admin", "platform_admin"}:
        raise ForbiddenError("仅平台管理员或超级管理员可查看运维执行轨迹", code=40300)
    clean_req = (request_id or "").strip()
    if not clean_req or len(clean_req) > 120:
        raise ValidationError("运维请求编号无效")

    from app.models.admin_chat import OpsExecution
    from app.services import ops_service

    row = db.query(OpsExecution).filter(OpsExecution.request_id == clean_req).first()
    if row is None:
        raise NotFoundError("运维执行记录尚未落盘或不存在", code=40400)
    data = ops_service._execution_dict(row, duplicate=False)
    data["started_at"] = iso_utc(row.started_at)
    data["finished_at"] = iso_utc(row.finished_at) if row.finished_at else None
    return data


def request_ops_action(
    db: Session,
    user: User,
    *,
    action: str,
    params: Optional[dict[str, Any]] = None,
    reason: str = "",
) -> dict[str, Any]:
    """允许平台管理员在协同群内向最高管理员提交带参数校验的结构化运维执行申请单。"""
    identity = require_council_identity(db, user)
    if identity.role_kind not in {"super_admin", "platform_admin"}:
        raise ForbiddenError("仅平台管理员或超级管理员可提交服务器运维申请", code=40300)
    touch_presence(identity.user_id)

    clean_action = (action or "").strip()
    coerced = coerce_ops_params(clean_action, dict(params or {}))
    from app.services import ops_service

    risk = ops_service.ACTION_RISKS[clean_action]
    label = _OPS_ACTION_META.get(clean_action, (clean_action,))[0]
    clean_reason = (reason or "").strip()[:400]

    super_user = (
        db.query(User)
        .filter(User.username == SUPER_ADMIN_USERNAME, User.role == SUPER_ADMIN_ROLE, User.status == 1)
        .first()
    )
    mentions = [f"butler:super:{int(super_user.id)}"] if super_user is not None else []
    param_preview = json.dumps(coerced, ensure_ascii=False) if coerced else "无额外参数"
    text = (
        f"📋 运维执行申请 · {identity.owner_name} 请求由最高管理员执行「{label}」（`{clean_action}`，风险 {risk}；参数：{param_preview}）"
        + (f"；说明：{clean_reason}" if clean_reason else "")
    )
    msg = send_message(
        db,
        user,
        content=text,
        message_kind="ops_notice",
        mentions=mentions,
        enterprise_id=None,
        meta={
            "ops_request": {
                "action": clean_action,
                "params": coerced,
                "label": label,
                "risk_level": risk,
                "reason": clean_reason,
                "requester": identity.owner_name,
                "requester_user_id": identity.user_id,
                "status": "pending",
            }
        },
    )
    return msg


def mark_ops_request_status(
    db: Session,
    *,
    message_id: Optional[int],
    status: str,
    request_id: str,
) -> None:
    """将群内运维申请消息标记为已受理或已执行，防止重复触发。"""
    if message_id is None or int(message_id) <= 0:
        return
    try:
        row = db.query(ButlerCouncilMessage).filter(ButlerCouncilMessage.id == int(message_id)).first()
        if row is None:
            return
        meta = _safe_json_load(row.meta_json, {})
        req_meta = meta.get("ops_request")
        if not isinstance(req_meta, dict):
            return
        req_meta["status"] = status
        req_meta["execution_request_id"] = request_id
        meta["ops_request"] = req_meta
        row.meta_json = json.dumps(meta, ensure_ascii=False, default=str)
        db.commit()
        db.refresh(row)
        _publish_council_event(row)
    except Exception:
        try:
            db.rollback()
        except Exception:
            pass


def nudge_pending_approvals(db: Session, user: User) -> dict[str, Any]:
    """统计当前待审批事项并在协同群发出可视化提醒通知。"""
    identity = require_council_identity(db, user)
    if identity.role_kind == "enterprise_admin":
        ent_id = identity.enterprise_ids[0] if identity.enterprise_ids else None
        ent_pending = _count_enterprise_pending(db, identity)
        content = (
            f"企业审批提醒：当前所属企业共有 {ent_pending} 项待批复事项，请企业管理员及时核验确认。"
            if ent_pending > 0
            else "当前企业审批队列已清空，暂无待处理的远程审批。"
        )
        msg = send_message(
            db,
            user,
            content=content,
            message_kind="approval_remind",
            enterprise_id=ent_id,
            meta={"pending_count": ent_pending, "scope": "enterprise"},
        )
        return {"pending_count": ent_pending, "message": msg}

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
    approval_domain: str = "platform",
    enterprise_id: Optional[int] = None,
) -> dict[str, Any]:
    """在协同群内直接批复平台或企业协同审批单（严格复用各自域服务校验）。"""
    identity = require_council_identity(db, user)
    clean_domain = (approval_domain or "platform").strip() or "platform"
    clean_note = (note or "").strip()

    if clean_domain == "enterprise_remote":
        if enterprise_id is None or int(enterprise_id) <= 0:
            raise ValidationError("批复企业远测审批缺少有效的企业编号")
        ent_id = int(enterprise_id)
        if identity.role_kind == "enterprise_admin" and ent_id not in identity.enterprise_ids:
            raise ForbiddenError("无权批复其他企业的远程审批单", code=40300)
        from app.services import enterprise_remote_approval_service

        decided_row = enterprise_remote_approval_service.decide_request(
            db,
            ent_id,
            int(approval_id),
            int(user.id),
            decision="approved" if approve else "rejected",
            reason=clean_note or ("协同群批复通过" if approve else "协同群驳回"),
        )
        receipt = send_message(
            db,
            user,
            content=(
                f"已{'批准' if approve else '驳回'}企业远测审批 #{decided_row.id}「{decided_row.target_host}」"
                + (f"（说明：{clean_note}）" if clean_note else "")
            ),
            message_kind="approval_decided",
            approval_id=int(decided_row.id),
            enterprise_id=ent_id,
            meta={"approval_domain": "enterprise_remote", "status": decided_row.status},
        )
        return {
            "approval": {
                "id": int(decided_row.id),
                "title": f"企业远测审批 #{decided_row.id} · {decided_row.target_host}",
                "status": decided_row.status,
                "decision": "allow" if approve else "deny",
                "decision_reason": decided_row.decision_reason or "",
                "approval_domain": "enterprise_remote",
                "enterprise_id": ent_id,
            },
            "message": receipt,
        }

    if clean_domain in {"enterprise_assistant", "enterprise_agent_team"}:
        raise ValidationError("该企业协作审批需前往对应企业会话上下文内处理")

    if clean_domain != "platform":
        raise ValidationError(f"不支持的审批域：{clean_domain}")

    if identity.role_kind not in {"super_admin", "platform_admin"}:
        raise ForbiddenError("仅平台管理员可处置平台审批单", code=40300)
    decided = approval_service.decide_item(
        db,
        user,
        int(approval_id),
        approve=approve,
        note=clean_note,
        notify_council=False,
    )
    receipt = send_message(
        db,
        user,
        content=(
            f"已{'批准' if approve else '驳回'}审批 #{decided.id}「{decided.title}」"
            + (f"（说明：{clean_note}）" if clean_note else "")
        ),
        message_kind="approval_decided",
        approval_id=int(decided.id),
        meta={"approval_domain": "platform", "status": decided.status, "decision": decided.decision},
    )
    return {
        "approval": _serialize_approval(db, user, decided, identity),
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
        db.refresh(row)
        _publish_council_event(row)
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
        db.refresh(row)
        _publish_council_event(row)
    except Exception:
        try:
            db.rollback()
        except Exception:
            pass


def escalate_permission_request(
    db: Session,
    user: User,
    *,
    permission: str,
    reason: str = "",
    handoff_template: str = "",
    enterprise_id: Optional[int] = None,
) -> dict[str, Any]:
    """普通成员或管理员在遇到权限边界时，通过个人小菱一键向有权限的管理协同频道发起合规转交。"""
    if user is None or user.status != 1:
        raise ForbiddenError("账号不可用，无法发起协同转交", code=40300)
    if not _council_table_exists(db):
        raise ValidationError("协同群数据表尚未初始化")

    clean_perm = (permission or "").strip()[:120]
    if not clean_perm:
        raise ValidationError("缺少权限标识")
    clean_reason = (reason or "").strip()[:500]
    clean_tpl = (handoff_template or "").strip()[:1000]

    is_platform_only = clean_perm.startswith("server_ops") or clean_perm == "admin_surface"
    target_enterprise_id: Optional[int] = None
    if not is_platform_only:
        if enterprise_id is not None:
            member = (
                db.query(EnterpriseMember)
                .join(Enterprise, Enterprise.id == EnterpriseMember.enterprise_id)
                .filter(
                    EnterpriseMember.user_id == int(user.id),
                    EnterpriseMember.enterprise_id == int(enterprise_id),
                    EnterpriseMember.status == "active",
                    Enterprise.status == "active",
                )
                .first()
            )
            if member is None:
                raise ForbiddenError("无权向非所属企业协同频道发起权限转交", code=40300)
            target_enterprise_id = int(enterprise_id)
        else:
            member = (
                db.query(EnterpriseMember)
                .join(Enterprise, Enterprise.id == EnterpriseMember.enterprise_id)
                .filter(
                    EnterpriseMember.user_id == int(user.id),
                    EnterpriseMember.status == "active",
                    Enterprise.status == "active",
                )
                .order_by(EnterpriseMember.enterprise_id.asc())
                .first()
            )
            if member is not None:
                target_enterprise_id = int(member.enterprise_id)

    ent_names = _resolve_enterprise_names(
        db, {target_enterprise_id} if target_enterprise_id is not None else set()
    )
    # 30 秒防刷防重复：同账号同频道同权限转交只落一条
    recent_rows = (
        db.query(ButlerCouncilMessage)
        .filter(
            ButlerCouncilMessage.sender_user_id == int(user.id),
            ButlerCouncilMessage.enterprise_id == target_enterprise_id,
            ButlerCouncilMessage.message_kind == "approval_remind",
        )
        .order_by(ButlerCouncilMessage.id.desc())
        .limit(5)
        .all()
    )
    now_naive = datetime.now(timezone.utc).replace(tzinfo=None)
    for recent in recent_rows:
        if recent.create_time is None:
            continue
        created = (
            recent.create_time.astimezone(timezone.utc).replace(tzinfo=None)
            if recent.create_time.tzinfo
            else recent.create_time
        )
        if 0 <= (now_naive - created).total_seconds() <= 30:
            meta_obj = _safe_json_load(recent.meta_json, {})
            if (
                isinstance(meta_obj, dict)
                and meta_obj.get("type") == "permission_escalation"
                and meta_obj.get("permission") == clean_perm
            ):
                return {
                    "deduped": True,
                    "channel_scope": f"enterprise:{target_enterprise_id}" if target_enterprise_id is not None else "platform_internal",
                    "enterprise_id": target_enterprise_id,
                    "message": _serialize_message(recent, ent_names),
                }

    owner_name = _display_name(user)
    summary_parts = [f"📩 权限协助转交 · {owner_name}（`{user.username}`）申请协同处理受限能力 `{clean_perm}`"]
    if clean_reason:
        summary_parts.append(f"原因：{clean_reason}")
    if clean_tpl and clean_tpl != clean_reason:
        summary_parts.append(f"说明：{clean_tpl}")
    content = "；".join(summary_parts)[:1900]

    row = ButlerCouncilMessage(
        sender_user_id=int(user.id),
        sender_butler_key=f"member:{int(user.id)}"[:80],
        sender_butler_name=f"{owner_name} 的小菱（协助转交）"[:120],
        sender_role_kind="member",
        enterprise_id=target_enterprise_id,
        message_kind="approval_remind",
        content=content,
        mentions_json="[]",
        approval_id=None,
        meta_json=json.dumps(
            {
                "type": "permission_escalation",
                "permission": clean_perm,
                "requester_id": int(user.id),
                "requester_username": str(user.username),
                "requester_name": owner_name,
                "handoff_template": clean_tpl,
                "status": "pending",
            },
            ensure_ascii=False,
        ),
    )
    db.add(row)
    db.commit()
    db.refresh(row)
    _publish_council_event(row, ent_names)
    return {
        "deduped": False,
        "channel_scope": f"enterprise:{target_enterprise_id}" if target_enterprise_id is not None else "platform_internal",
        "enterprise_id": target_enterprise_id,
        "message": _serialize_message(row, ent_names),
    }


def resolve_permission_escalation(
    db: Session,
    user: User,
    *,
    message_id: int,
    resolution: str,
    note: str = "",
) -> dict[str, Any]:
    """管理员或最高管理员在协同群内处置成员转交的权限协助单并回写标准回执。"""
    identity = require_council_identity(db, user)
    touch_presence(identity.user_id)
    if not _council_table_exists(db):
        raise ValidationError("协同群数据表尚未初始化")

    verdict = (resolution or "").strip()
    if verdict not in {"resolved", "rejected"}:
        raise ValidationError("无效的工单处置状态")
    clean_note = (note or "").strip()[:400]

    row = db.query(ButlerCouncilMessage).filter(ButlerCouncilMessage.id == int(message_id)).first()
    if row is None:
        raise NotFoundError("转交工单消息不存在", code=40400)

    meta = _safe_json_load(row.meta_json, {})
    if not isinstance(meta, dict) or meta.get("type") != "permission_escalation":
        raise ValidationError("该消息不是权限协助转交工单")

    ent_id = int(row.enterprise_id) if row.enterprise_id is not None else None
    perm = str(meta.get("permission") or "")
    if ent_id is not None:
        if identity.role_kind == "enterprise_admin" and ent_id not in identity.enterprise_ids:
            raise ForbiddenError("无权处置非所属企业的转交工单", code=40300)
    else:
        if identity.role_kind == "enterprise_admin":
            raise ForbiddenError("企业管理员无权处置平台内部转交工单", code=40300)
        if perm.startswith("server_ops") and identity.role_kind != "super_admin":
            raise ForbiddenError("服务器运维类权限转交仅限唯一超级管理员处置", code=40300)

    if meta.get("status") != "pending":
        raise ValidationError("该权限协助转交工单已处置，无需重复操作")

    now_iso = iso_utc(datetime.now(timezone.utc))
    meta["status"] = verdict
    meta["resolved_by_user_id"] = identity.user_id
    meta["resolved_by_name"] = identity.owner_name
    meta["resolved_by_butler"] = identity.butler_name
    meta["resolution_note"] = clean_note
    meta["resolved_at"] = now_iso
    row.meta_json = json.dumps(meta, ensure_ascii=False, default=str)

    requester_name = str(meta.get("requester_name") or meta.get("requester_username") or "成员")
    verdict_text = "已协助处理/放行" if verdict == "resolved" else "暂不放行"
    receipt_text = (
        f"{'✅' if verdict == 'resolved' else '⛔'} 权限协助回执 · {identity.butler_name} 对 "
        f"{requester_name} 提交的 `{perm}` 转交单标记为「{verdict_text}」"
        + (f"（说明：{clean_note}）" if clean_note else "")
    )
    receipt_row = ButlerCouncilMessage(
        sender_user_id=identity.user_id,
        sender_butler_key=identity.butler_key,
        sender_butler_name=identity.butler_name,
        sender_role_kind=identity.role_kind,
        enterprise_id=ent_id,
        message_kind="approval_decided",
        content=receipt_text[:1900],
        mentions_json="[]",
        approval_id=None,
        meta_json=json.dumps(
            {
                "type": "permission_escalation_receipt",
                "source_message_id": int(row.id),
                "requester_id": meta.get("requester_id"),
                "permission": perm,
                "resolution": verdict,
                "note": clean_note,
            },
            ensure_ascii=False,
        ),
    )
    db.add(receipt_row)
    db.commit()
    db.refresh(row)
    db.refresh(receipt_row)
    ent_names = _resolve_enterprise_names(db, {ent_id} if ent_id is not None else set())
    _publish_council_event(row, ent_names)
    _publish_council_event(receipt_row, ent_names)
    return {
        "message": _serialize_message(row, ent_names),
        "receipt": _serialize_message(receipt_row, ent_names),
    }


def list_my_escalation_requests(
    db: Session,
    user: User,
    *,
    limit: int = 10,
) -> list[dict[str, Any]]:
    """安全查询当前账号本人发起过的权限转交进度，严格不暴露任何协同群内部会话。"""
    if user is None or user.status != 1:
        raise ForbiddenError("账号不可用", code=40300)
    if not _council_table_exists(db):
        return []
    cap = max(1, min(int(limit), 50))
    rows = (
        db.query(ButlerCouncilMessage)
        .filter(
            ButlerCouncilMessage.sender_user_id == int(user.id),
            ButlerCouncilMessage.message_kind == "approval_remind",
        )
        .order_by(ButlerCouncilMessage.id.desc())
        .limit(cap * 3)
        .all()
    )
    out: list[dict[str, Any]] = []
    for row in rows:
        meta = _safe_json_load(row.meta_json, {})
        if not isinstance(meta, dict) or meta.get("type") != "permission_escalation":
            continue
        ent_id = int(row.enterprise_id) if row.enterprise_id is not None else None
        out.append({
            "id": int(row.id),
            "permission": str(meta.get("permission") or ""),
            "status": str(meta.get("status") or "pending"),
            "channel_scope": f"enterprise:{ent_id}" if ent_id is not None else "platform_internal",
            "enterprise_id": ent_id,
            "resolved_by_name": meta.get("resolved_by_name"),
            "resolution_note": str(meta.get("resolution_note") or ""),
            "resolved_at": meta.get("resolved_at"),
            "create_time": iso_utc(row.create_time),
        })
        if len(out) >= cap:
            break
    return out
