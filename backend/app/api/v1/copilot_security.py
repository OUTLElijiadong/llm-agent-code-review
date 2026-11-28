"""小菱安全中心 API。

给管理员小菱（``admin_copilot``）做安全配置的唯一入口：策略读写、预设切换、
紧急停机、注入演练、态势评分与安全事件查询。

权限口径：
- 读（态势/策略/事件）与演练：需要管理员 + ``security:view``。
- 写（策略/预设/停机开关）：只有唯一超级管理员 ``admin``，防止二级管理员自行放宽闸门。
"""
# ┏━ 【文件导读】app/api/v1/copilot_security.py
# ┃ 层级：接口层（路由：接收 HTTP 请求，校验参数后交给业务层）
# ┃ 作用：小菱安全中心接口：读取/保存管理小菱安全策略、一键切预设、紧急停机、注入演练、态势评分、事件查询。
# ┃ 流程：先过管理员与权限校验，写操作再过超级管理员校验；随后调用 copilot_security_service 读写策略并返回
# ┃       最新态势，保存与切换都会写一条审计事件。
# ┃ 接口：共 7 个接口，统一前缀 /api/admin/copilot-security
# ┃ 引用了：core/database、core/dependencies、core/permission_codes、core/rbac_dependency、
# ┃         schemas/common、schemas/copilot_security、services/copilot_security_rules、
# ┃         services/copilot_security_service
# ┃ 被引用：api/__init__
# ┗━ 以上导读只是注释，不影响运行；撤销方法见 docs/后端代码导读20261024/README.md

from typing import Optional

from fastapi import APIRouter, Depends, Query, Request
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.dependencies import get_current_user, require_admin, require_super_admin
from app.core.permission_codes import PermissionCode
from app.core.rbac_dependency import require_permission
from app.models.user import User
from app.schemas.common import Resp
from app.schemas.copilot_security import (
    CopilotSecurityCenterOut,
    CopilotSecurityEventListOut,
    CopilotSecurityKillSwitchIn,
    CopilotSecurityPolicyIn,
    CopilotSecurityPolicyOut,
    CopilotSecurityPolicySavedOut,
    CopilotSecurityPostureOut,
    CopilotSecurityPresetIn,
    CopilotSecurityScanIn,
    CopilotSecurityScanOut,
    EventKindOptionOut,
    PresetOptionOut,
)
from app.services import copilot_security_rules as rules
from app.services import copilot_security_service as service

router = APIRouter()


def _presets() -> list[PresetOptionOut]:
    return [PresetOptionOut(preset=name, label=label) for name, label in rules.PRESET_LABELS]


def _event_kinds() -> list[EventKindOptionOut]:
    return [EventKindOptionOut(kind=item["kind"], label=item["label"]) for item in service.EVENT_KINDS]


# ▎接口：GET /api/admin/copilot-security/center
# ▎权限：需管理员 + security:view
@router.get(
    "/center",
    response_model=Resp[CopilotSecurityCenterOut],
    dependencies=[
        Depends(require_admin),
        Depends(require_permission(PermissionCode.SECURITY_VIEW)),
    ],
)
def get_center(db: Session = Depends(get_db)):
    """一次拿全：当前策略 + 态势评分 + 预设目录 + 事件类型目录。"""
    policy = service.load_policy(db)
    return Resp(data=CopilotSecurityCenterOut(
        policy=CopilotSecurityPolicyOut(**policy),
        posture=CopilotSecurityPostureOut(**service.posture(db, policy=policy)),
        presets=_presets(),
        event_kinds=_event_kinds(),
        governed_agent=service.ADMIN_COPILOT_AGENT,
    ))


# ▎接口：GET /api/admin/copilot-security/policy
# ▎权限：需管理员 + security:view
@router.get(
    "/policy",
    response_model=Resp[CopilotSecurityPolicyOut],
    dependencies=[
        Depends(require_admin),
        Depends(require_permission(PermissionCode.SECURITY_VIEW)),
    ],
)
def get_policy(db: Session = Depends(get_db)):
    """读取当前生效的小菱安全策略。"""
    return Resp(data=CopilotSecurityPolicyOut(**service.load_policy(db)))


# ▎接口：PUT /api/admin/copilot-security/policy
# ▎权限：仅超级管理员
@router.put(
    "/policy",
    response_model=Resp[CopilotSecurityPolicySavedOut],
    dependencies=[Depends(require_super_admin)],
)
def update_policy(
    payload: CopilotSecurityPolicyIn,
    request: Request,
    db: Session = Depends(get_db),
    admin: User = Depends(require_super_admin),
):
    """局部更新策略：只提交要改的字段，未提交的保持原值。"""
    patch = payload.to_patch()
    before = service.load_policy(db)
    client_ip = service.resolve_client_ip(request, policy=before)
    policy = service.save_policy(db, patch=patch, actor=admin, client_ip=client_ip)
    changed = sorted(key for key in policy if before.get(key) != policy.get(key))
    return Resp(data=CopilotSecurityPolicySavedOut(
        policy=CopilotSecurityPolicyOut(**policy),
        changed=changed,
        posture=CopilotSecurityPostureOut(**service.posture(db, policy=policy)),
    ))


# ▎接口：POST /api/admin/copilot-security/policy/preset
# ▎权限：仅超级管理员
@router.post(
    "/policy/preset",
    response_model=Resp[CopilotSecurityPolicySavedOut],
    dependencies=[Depends(require_super_admin)],
)
def apply_preset(
    payload: CopilotSecurityPresetIn,
    request: Request,
    db: Session = Depends(get_db),
    admin: User = Depends(require_super_admin),
):
    """套用预设。切到 ``max`` 必须显式 ``confirm=true``，避免误触。"""
    if payload.preset == "max" and not payload.confirm:
        from app.core.exceptions import ValidationError

        raise ValidationError("切换到最顶级预设需要显式确认（confirm=true）")
    before = service.load_policy(db)
    client_ip = service.resolve_client_ip(request, policy=before)
    policy = service.apply_preset(
        db, preset=payload.preset, actor=admin, client_ip=client_ip,
    )
    changed = sorted(key for key in policy if before.get(key) != policy.get(key))
    return Resp(data=CopilotSecurityPolicySavedOut(
        policy=CopilotSecurityPolicyOut(**policy),
        changed=changed,
        posture=CopilotSecurityPostureOut(**service.posture(db, policy=policy)),
    ))


# ▎接口：POST /api/admin/copilot-security/kill-switch
# ▎权限：仅超级管理员
@router.post(
    "/kill-switch",
    response_model=Resp[CopilotSecurityPolicySavedOut],
    dependencies=[Depends(require_super_admin)],
)
def toggle_kill_switch(
    payload: CopilotSecurityKillSwitchIn,
    request: Request,
    db: Session = Depends(get_db),
    admin: User = Depends(require_super_admin),
):
    """紧急停机：打开后管理小菱的一切请求与工具调用立即被拒。"""
    before = service.load_policy(db)
    client_ip = service.resolve_client_ip(request, policy=before)
    policy = service.set_kill_switch(
        db, enabled=payload.enabled, reason=payload.reason, actor=admin, client_ip=client_ip,
    )
    return Resp(data=CopilotSecurityPolicySavedOut(
        policy=CopilotSecurityPolicyOut(**policy),
        changed=["kill_switch"],
        posture=CopilotSecurityPostureOut(**service.posture(db, policy=policy)),
    ))


# ▎接口：GET /api/admin/copilot-security/posture
# ▎权限：需管理员 + security:view
@router.get(
    "/posture",
    response_model=Resp[CopilotSecurityPostureOut],
    dependencies=[
        Depends(require_admin),
        Depends(require_permission(PermissionCode.SECURITY_VIEW)),
    ],
)
def get_posture(db: Session = Depends(get_db)):
    """小菱安全态势评分与整改建议。"""
    return Resp(data=CopilotSecurityPostureOut(**service.posture(db)))


# ▎接口：POST /api/admin/copilot-security/scan
# ▎权限：需管理员 + security:view
@router.post(
    "/scan",
    response_model=Resp[CopilotSecurityScanOut],
    dependencies=[
        Depends(require_admin),
        Depends(require_permission(PermissionCode.SECURITY_VIEW)),
    ],
)
def scan_text(payload: CopilotSecurityScanIn):
    """注入检测演练：返回命中规则、分值与脱敏结果；不落库、不拦截。

    调策略时先用它验证一段输入会不会被拦，避免配错阈值把正常提问挡掉。
    """
    return Resp(data=CopilotSecurityScanOut(**service.inspect_text(payload.text)))


# ▎接口：GET /api/admin/copilot-security/events
# ▎权限：需管理员 + security:view
@router.get(
    "/events",
    response_model=Resp[CopilotSecurityEventListOut],
    dependencies=[
        Depends(require_admin),
        Depends(require_permission(PermissionCode.SECURITY_VIEW)),
    ],
)
def list_events(
    page: int = Query(1, ge=1, le=10_000),
    page_size: int = Query(20, ge=1, le=200),
    kind: Optional[str] = Query(None, max_length=40, description="事件类型短名，如 injection_blocked"),
    status: Optional[str] = Query(None, max_length=20),
    days: int = Query(7, ge=0, le=365),
    db: Session = Depends(get_db),
):
    """分页查询小菱安全事件（来自 audit_log 的 copilot_security.* 记录）。"""
    data = service.list_events(
        db,
        page=page,
        page_size=page_size,
        kind=(kind or "").strip(),
        status=(status or "").strip(),
        days=days,
    )
    return Resp(data=CopilotSecurityEventListOut(**data))


# ── 设备记忆 ──────────────────────────────────────────────────────────────
# 每个账号自己开关：开启后，该账号登记过的设备换网不再被 IP 白名单锁住。
# 读/登记/开关/移除都只作用于当前登录账号，不需要超级管理员。


@router.get("/devices", response_model=Resp[dict])
def list_my_devices(db: Session = Depends(get_db), admin: User = Depends(get_current_user)):
    """当前账号的设备记忆开关与已登记设备。"""
    from app.services import device_memory_service

    return Resp(data={
        "enabled": device_memory_service.enabled_for(db, admin.id),
        "devices": device_memory_service.list_devices(db, admin.id),
    })


@router.post("/devices/verify", response_model=Resp[dict])
def verify_my_device(
    payload: dict,
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_user),
):
    """客户端校验本机令牌是否仍登记在当前账号，避免被移除后继续吃 403。"""
    from app.services import device_memory_service

    token = str((payload or {}).get("device_token") or "")
    return Resp(data={
        "registered": device_memory_service.registered_device(db, admin.id, token),
        "enabled": device_memory_service.enabled_for(db, admin.id),
    })


@router.post("/devices", response_model=Resp[dict])
def register_my_device(
    payload: dict,
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_user),
):
    """登记当前设备，返回一次性设备令牌，客户端需自行保存。"""
    from app.services import device_memory_service

    label = str((payload or {}).get("label") or "")
    return Resp(data=device_memory_service.register_device(db, admin, label=label))


@router.put("/devices/enabled", response_model=Resp[dict])
def set_my_device_memory(
    payload: dict,
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_user),
):
    """开关当前账号的设备记忆（作用于该账号全部已登记设备）。"""
    from app.services import device_memory_service

    enabled = bool((payload or {}).get("enabled"))
    return Resp(data=device_memory_service.set_enabled(db, admin.id, enabled))


@router.delete("/devices/{device_id}", response_model=Resp[dict])
def remove_my_device(
    device_id: int,
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_user),
):
    """移除当前账号的一台设备。"""
    from app.services import device_memory_service

    device_memory_service.remove_device(db, admin.id, device_id)
    return Resp(data={"removed": device_id})
