"""小菱多管理员协同群与动态服务器运维台 API。"""

import uuid
from typing import Any, Optional

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.dependencies import get_current_user, require_admin, require_super_admin
from app.core.exceptions import ValidationError
from app.models.user import User
from app.schemas.common import Resp
from app.services import butler_council_service, ops_service

router = APIRouter()


class StrictCouncilInput(BaseModel):
    model_config = ConfigDict(extra="forbid")


class CouncilMessageIn(StrictCouncilInput):
    content: str = Field(min_length=1, max_length=2000)
    message_kind: str = Field(default="chat", max_length=32)
    mentions: list[str] = Field(default_factory=list, max_length=12)
    approval_id: Optional[int] = Field(default=None, ge=1)
    enterprise_id: Optional[int] = Field(default=None, ge=1)


class CouncilApprovalDecisionIn(StrictCouncilInput):
    approve: bool
    note: str = Field(default="", max_length=400)


class DynamicOpsExecuteIn(StrictCouncilInput):
    action: str = Field(min_length=1, max_length=64)
    params: dict[str, Any] = Field(default_factory=dict)


@router.get("/access", response_model=Resp[dict])
def get_council_access(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """查询当前登录账号是否接入小菱协同群及权限摘要。"""
    return Resp(data=butler_council_service.get_access_state(db, current_user))


@router.get("/overview", response_model=Resp[dict])
def get_council_overview(
    limit: int = Query(default=80, ge=1, le=200),
    kind: Optional[str] = Query(default=None, max_length=24),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """获取小菱协同群全貌（节点拓扑、对话流、审批卡片、自动通过审计与运维状态）。"""
    return Resp(data=butler_council_service.get_overview(db, current_user, limit=limit, kind=kind))


@router.post("/messages", response_model=Resp[dict])
def post_council_message(
    payload: CouncilMessageIn,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """在协同群中发布小菱消息或审批提醒。"""
    data = butler_council_service.send_message(
        db,
        current_user,
        content=payload.content,
        message_kind=payload.message_kind,
        mentions=payload.mentions,
        approval_id=payload.approval_id,
        enterprise_id=payload.enterprise_id,
    )
    return Resp(data=data)


@router.post("/nudge-pending", response_model=Resp[dict])
def nudge_pending(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """一键在协同群发出待审批提醒。"""
    return Resp(data=butler_council_service.nudge_pending_approvals(db, current_user))


@router.post("/approvals/{approval_id}/decide", response_model=Resp[dict])
def decide_council_approval(
    approval_id: int,
    payload: CouncilApprovalDecisionIn,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """在协同群中批复平台审批单。"""
    data = butler_council_service.decide_council_approval(
        db,
        current_user,
        approval_id=approval_id,
        approve=payload.approve,
        note=payload.note,
    )
    return Resp(data=data)


@router.get("/ops/summary", response_model=Resp[dict])
def get_dynamic_ops_summary(
    db: Session = Depends(get_db),
    admin: User = Depends(require_admin),
):
    """返回平台管理员/超管可见的宿主机动态运维能力与执行轨迹。"""
    identity = butler_council_service.require_council_identity(db, admin)
    return Resp(data=butler_council_service._ops_summary(db, identity))


_REQUIRED_OPS_PARAMS: dict[str, tuple[str, ...]] = {
    "restart_service": ("service",),
    "read_text_file": ("path",),
    "ip_attribution": ("ip",),
    "verify_backup": ("file",),
    "restore_database": ("file",),
    "update_config": ("key", "value"),
    "rollback_application": ("target",),
}


@router.post("/ops/execute", response_model=Resp[dict])
def execute_dynamic_ops(
    payload: DynamicOpsExecuteIn,
    db: Session = Depends(get_db),
    super_admin: User = Depends(require_super_admin),
):
    """仅唯一超级管理员通过白名单执行宿主机动态运维动作，并广播回执到小菱协同群。"""
    action = payload.action.strip()
    params = dict(payload.params or {})
    missing = [k for k in _REQUIRED_OPS_PARAMS.get(action, ()) if not str(params.get(k) or "").strip()]
    if missing:
        raise ValidationError(f"运维动作 {action} 缺少必填参数：{', '.join(missing)}")
    req_id = f"ops_{uuid.uuid4().hex}"
    data = ops_service.execute(
        db,
        super_admin,
        action=action,
        params=params,
        request_id=req_id,
        source="butler_council_ops",
    )
    return Resp(data=data)
