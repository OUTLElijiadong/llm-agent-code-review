"""超级管理员 Agent AutoLoop 7×24 自动运维与微信告警配置接口。"""

from __future__ import annotations

from datetime import datetime
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.database import get_db
from app.core.dependencies import require_super_admin
from app.models.billing_ledger import BillingCreditBatch, BillingWallet
from app.models.user import User
from app.schemas.common import Resp
from app.services import autoloop_service, wechat_bind_service, wechat_push_service

router = APIRouter()


class WechatPushConfigIn(BaseModel):
    enabled: Optional[bool] = None
    provider: Optional[Literal["wecom_webhook", "serverchan", "pushplus", "wxpusher", "webhook"]] = None
    target: Optional[str] = Field(default=None, max_length=512)
    topic_or_uid: Optional[str] = Field(default=None, max_length=120)


class WechatBindIn(BaseModel):
    provider: str = "wecom_webhook"
    base_url: Optional[str] = Field(default=None, max_length=256)


class AutoLoopConfigIn(BaseModel):
    enabled: Optional[bool] = None
    interval_seconds: Optional[int] = Field(default=None, ge=60, le=3600)
    max_iterations_per_cycle: Optional[int] = Field(default=None, ge=1, le=10)
    auto_remediate_ops: Optional[bool] = None
    auto_secops_defense: Optional[bool] = None
    major_only_notify: Optional[bool] = None
    desktop_popup_enabled: Optional[bool] = None
    wechat_push: Optional[WechatPushConfigIn] = None


class AutoLoopProgramIn(BaseModel):
    id: Optional[str] = Field(default=None, max_length=64)
    name: str = Field(min_length=1, max_length=120)
    goal: str = Field(min_length=1, max_length=500)
    eval_check: str = Field(default="ops_service:status", max_length=120)
    autonomy: Literal["auto", "approval_required"] = "auto"
    max_iterations: int = Field(default=3, ge=1, le=10)
    enabled: bool = True


@router.get("/status", response_model=Resp[dict])
def get_autoloop_status(
    db: Session = Depends(get_db),
    _admin: User = Depends(require_super_admin),
):
    return Resp(data=autoloop_service.get_status(db))


@router.put("/config", response_model=Resp[dict])
def update_autoloop_config(
    payload: AutoLoopConfigIn,
    db: Session = Depends(get_db),
    _admin: User = Depends(require_super_admin),
):
    try:
        data = autoloop_service.update_config(db, payload.model_dump(exclude_none=True))
        return Resp(data=data)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/run-cycle", response_model=Resp[dict])
def run_autoloop_now(
    db: Session = Depends(get_db),
    _admin: User = Depends(require_super_admin),
):
    return Resp(data=autoloop_service.run_autoloop_cycle(db, trigger="super_admin_manual"))


@router.post("/test-wechat", response_model=Resp[dict])
def test_autoloop_wechat(
    payload: WechatPushConfigIn,
    _admin: User = Depends(require_super_admin),
):
    state = autoloop_service._load_state()
    wp = dict(state.get("wechat_push") or {})
    raw = payload.model_dump(exclude_none=True)
    if raw.get("provider"):
        wp["provider"] = raw["provider"]
    if raw.get("target") and "****" not in str(raw["target"]):
        wp["target"] = raw["target"]
    if raw.get("topic_or_uid") is not None:
        wp["topic_or_uid"] = raw["topic_or_uid"]
    try:
        return Resp(data=wechat_push_service.send_test_wechat(wp))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/wechat/bind-qr", response_model=Resp[dict])
def create_wechat_bind_qr(
    payload: WechatBindIn,
    db: Session = Depends(get_db),
    _admin: User = Depends(require_super_admin),
):
    """管理小菱对话「绑定微信」时调用：生成一次性扫码绑定二维码。"""
    try:
        return Resp(data=wechat_bind_service.create_binding(
            db,
            provider=payload.provider,
            base_url=str(payload.base_url or settings.secops_public_base_url),
        ))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/programs", response_model=Resp[dict])
def create_or_update_program(
    payload: AutoLoopProgramIn,
    db: Session = Depends(get_db),
    _admin: User = Depends(require_super_admin),
):
    try:
        return Resp(data=autoloop_service.upsert_program(db, payload.model_dump()))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.put("/programs/{program_id}", response_model=Resp[dict])
def update_program(
    program_id: str,
    payload: AutoLoopProgramIn,
    db: Session = Depends(get_db),
    _admin: User = Depends(require_super_admin),
):
    try:
        return Resp(data=autoloop_service.upsert_program(db, payload.model_dump(), program_id=program_id))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/wallet-balance", response_model=Resp[dict])
def get_target_wallet_balance(
    owner_type: Literal["user", "enterprise"] = Query(...),
    owner_id: int = Query(..., ge=1),
    db: Session = Depends(get_db),
    _admin: User = Depends(require_super_admin),
):
    """为桌面端钱包管理员直充面板只读查询目标用户或企业的积分余额摘要。"""
    wallet = (
        db.query(BillingWallet)
        .filter(BillingWallet.owner_type == owner_type, BillingWallet.owner_id == int(owner_id))
        .first()
    )
    if wallet is None:
        return Resp(data={
            "exists": False,
            "owner_type": owner_type,
            "owner_id": int(owner_id),
            "available_milli": 0,
            "frozen_milli": 0,
            "balance_milli": 0,
        })
    now = datetime.utcnow()
    batches = (
        db.query(BillingCreditBatch)
        .filter(BillingCreditBatch.wallet_id == int(wallet.id))
        .all()
    )
    active = [b for b in batches if b.expires_at is None or b.expires_at > now]
    frozen_milli = sum(max(0, int(b.reserved_milli or 0) + int(b.refund_reserved_milli or 0)) for b in active)
    available_milli = sum(
        max(0, int(b.remaining_milli or 0) - int(b.reserved_milli or 0) - int(b.refund_reserved_milli or 0))
        for b in active
    )
    balance_milli = sum(max(0, int(b.remaining_milli or 0)) for b in active)
    return Resp(data={
        "exists": True,
        "owner_type": owner_type,
        "owner_id": int(owner_id),
        "available_milli": available_milli,
        "frozen_milli": frozen_milli,
        "balance_milli": balance_milli,
    })
