"""小菱多管理员协同群与动态服务器运维台 API。"""

import asyncio
import contextlib
import json
import time
import uuid
from typing import Any, Optional

from fastapi import APIRouter, Depends, Header, Query
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.dependencies import get_current_user, require_admin, require_super_admin
from app.core.exceptions import ForbiddenError, ValidationError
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
    approval_domain: str = Field(default="platform", max_length=32)
    enterprise_id: Optional[int] = Field(default=None, ge=1)


class DynamicOpsExecuteIn(StrictCouncilInput):
    action: str = Field(min_length=1, max_length=64)
    params: dict[str, Any] = Field(default_factory=dict)
    sync: bool = False
    request_message_id: Optional[int] = Field(default=None, ge=1)


class DynamicOpsRequestIn(StrictCouncilInput):
    action: str = Field(min_length=1, max_length=64)
    params: dict[str, Any] = Field(default_factory=dict)
    reason: str = Field(default="", max_length=400)


class CouncilEscalateIn(StrictCouncilInput):
    permission: str = Field(min_length=1, max_length=120)
    reason: str = Field(default="", max_length=500)
    handoff_template: str = Field(default="", max_length=1000)
    enterprise_id: Optional[int] = Field(default=None, ge=1)


class CouncilEscalationResolveIn(StrictCouncilInput):
    resolution: str = Field(pattern="^(resolved|rejected)$")
    note: str = Field(default="", max_length=400)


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
    channel: Optional[str] = Query(default=None, max_length=32),
    enterprise_id: Optional[int] = Query(default=None, ge=1),
    after_id: Optional[int] = Query(default=None, ge=0),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """获取小菱协同群全貌（节点拓扑、分频道对话流、审批卡片、自动通过审计与运维状态）。"""
    return Resp(
        data=butler_council_service.get_overview(
            db,
            current_user,
            limit=limit,
            kind=kind,
            channel=channel,
            enterprise_id=enterprise_id,
            after_id=after_id,
        )
    )


@router.post("/heartbeat", response_model=Resp[dict])
def post_council_heartbeat(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """刷新当前成员小菱协同节点在线心跳。"""
    return Resp(data=butler_council_service.record_heartbeat(db, current_user))


@router.get("/stream")
async def stream_council_events(
    authorization: Optional[str] = Header(None),
    token: Optional[str] = Query(None),
):
    """SSE 实时订阅协同群新消息、审批状态变更与运维回执（严格按频道租户隔离，绝不长期占用 DB 连接池）。"""
    from app.agents.event_bus import AgentEventBus
    from app.api.v1.agents import _is_sse_session_active, _open_short_sse_session, _resolve_sse_token
    from app.core.dependencies import authenticate_access_token

    raw_token = _resolve_sse_token(authorization, token)
    with _open_short_sse_session() as short_db:
        user = authenticate_access_token(raw_token, short_db)
        identity = butler_council_service.require_council_identity(short_db, user)
        user_id = int(identity.user_id)
        role_kind = identity.role_kind
        allowed_ent_ids = set(identity.enterprise_ids or [])
    butler_council_service.touch_presence(user_id)

    async def event_generator():
        yield f"event: ready\ndata: {json.dumps({'role_kind': role_kind}, ensure_ascii=False)}\n\n"
        stream = AgentEventBus.instance().subscribe(replay=0)
        pending_next: Optional[asyncio.Task] = None
        last_session_check = time.monotonic()
        try:
            pending_next = asyncio.create_task(anext(stream))
            while True:
                try:
                    ev = await asyncio.wait_for(asyncio.shield(pending_next), timeout=20.0)
                    pending_next = None
                except asyncio.TimeoutError:
                    now = time.monotonic()
                    butler_council_service.touch_presence(user_id)
                    if now - last_session_check >= 30.0:
                        last_session_check = now
                        if not _is_sse_session_active(raw_token):
                            yield 'event: auth_expired\ndata: {"code":40102}\n\n'
                            return
                    yield ": keepalive\n\n"
                    continue
                except StopAsyncIteration:
                    break

                payload = dict(ev.payload or {}) if ev.agent == "butler_council" else None
                pending_next = asyncio.create_task(anext(stream))
                if payload is None:
                    continue
                ent_id = payload.get("enterprise_id")
                if role_kind == "enterprise_admin":
                    if ent_id is None or int(ent_id) not in allowed_ent_ids:
                        continue
                yield f"event: council.update\ndata: {json.dumps(payload, ensure_ascii=False)}\n\n"
        except asyncio.CancelledError:
            return
        finally:
            if pending_next is not None and not pending_next.done():
                pending_next.cancel()
            if pending_next is not None:
                with contextlib.suppress(asyncio.CancelledError, StopAsyncIteration):
                    await pending_next
            with contextlib.suppress(Exception):
                await stream.aclose()

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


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
    """在协同群中批复平台或企业协同审批单。"""
    data = butler_council_service.decide_council_approval(
        db,
        current_user,
        approval_id=approval_id,
        approve=payload.approve,
        note=payload.note,
        approval_domain=payload.approval_domain,
        enterprise_id=payload.enterprise_id,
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


@router.post("/ops/execute", response_model=Resp[dict])
def execute_dynamic_ops(
    payload: DynamicOpsExecuteIn,
    db: Session = Depends(get_db),
    super_admin: User = Depends(require_super_admin),
):
    """仅唯一超级管理员通过白名单执行宿主机动态运维动作；长耗时动作自动异步返回 202 并广播回执。"""
    action = payload.action.strip()
    coerced_params = butler_council_service.coerce_ops_params(action, dict(payload.params or {}))
    req_id = f"ops_{uuid.uuid4().hex}"
    if action in butler_council_service.LONG_RUNNING_OPS_ACTIONS and not payload.sync:
        accepted = butler_council_service.submit_async_ops_execution(
            db,
            super_admin,
            action=action,
            params=coerced_params,
            request_id=req_id,
        )
        butler_council_service.mark_ops_request_status(
            db,
            message_id=payload.request_message_id,
            status="running",
            request_id=req_id,
        )
        return JSONResponse(
            status_code=202,
            content={"code": 0, "message": accepted.get("message") or "已提交后台异步执行", "data": accepted},
        )
    try:
        data = ops_service.execute(
            db,
            super_admin,
            action=action,
            params=coerced_params,
            request_id=req_id,
            source="butler_council_ops",
        )
    except ValueError as exc:
        raise ValidationError(str(exc)) from exc
    except PermissionError as exc:
        raise ForbiddenError(str(exc), code=40300) from exc
    butler_council_service.mark_ops_request_status(
        db,
        message_id=payload.request_message_id,
        status=str(data.get("status") or "executed"),
        request_id=req_id,
    )
    return Resp(data=data)


@router.get("/ops/executions/{request_id}", response_model=Resp[dict])
def get_ops_execution_detail(
    request_id: str,
    db: Session = Depends(get_db),
    admin: User = Depends(require_admin),
):
    """查询异步运维任务的执行状态与结构化回执。"""
    return Resp(data=butler_council_service.get_ops_execution_status(db, admin, request_id))


@router.post("/ops/request", response_model=Resp[dict])
def request_dynamic_ops_action(
    payload: DynamicOpsRequestIn,
    db: Session = Depends(get_db),
    admin: User = Depends(require_admin),
):
    """平台管理员在协同群内发起需要最高管理员确认执行的运维申请单。"""
    data = butler_council_service.request_ops_action(
        db,
        admin,
        action=payload.action,
        params=payload.params,
        reason=payload.reason,
    )
    return Resp(data=data)


@router.post("/escalate", response_model=Resp[dict])
def escalate_permission_to_council(
    payload: CouncilEscalateIn,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """任意登录用户遇到权限不足时，通过个人小菱将结构化协助请求安全转交管理员协同群。"""
    data = butler_council_service.escalate_permission_request(
        db,
        current_user,
        permission=payload.permission,
        reason=payload.reason,
        handoff_template=payload.handoff_template,
        enterprise_id=payload.enterprise_id,
    )
    return Resp(data=data)


@router.post("/escalations/{message_id}/resolve", response_model=Resp[dict])
def resolve_council_escalation(
    message_id: int,
    payload: CouncilEscalationResolveIn,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """管理员在协同群内处置成员转交的权限协助单，并向协同频道播报处理回执。"""
    data = butler_council_service.resolve_permission_escalation(
        db,
        current_user,
        message_id=message_id,
        resolution=payload.resolution,
        note=payload.note,
    )
    return Resp(data=data)


@router.get("/escalations/mine", response_model=Resp[list[dict]])
def list_my_council_escalations(
    limit: int = Query(default=10, ge=1, le=50),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """查询当前用户本人提交的权限协助转交工单及处置进度。"""
    data = butler_council_service.list_my_escalation_requests(db, current_user, limit=limit)
    return Resp(data=data)
