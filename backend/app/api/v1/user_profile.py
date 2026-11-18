"""
用户画像 API 路由(本人维护;显式 + 隐式学习)
"""

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.dependencies import get_current_user
from app.models.user import User
from app.schemas.common import Resp
from app.schemas.profile import PreferencePromptIn, ProfileOut, ProfileUpdateIn
from app.services import profile_service

router = APIRouter()


@router.get("/token-usage")
def personal_token_usage(
    days: int = Query(30, ge=1, le=90),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """Read the authenticated account's usage; no caller-selected account is accepted."""
    from app.api.v1.admin_overview import _daily_platform_cost_usage, _daily_token_usage

    data = _daily_token_usage(db, days=days, user_id=user.id)
    data["platform_cost"] = _daily_platform_cost_usage(db, days=days, actor_user_id=user.id)
    return Resp(data=data)


@router.get("/profile", response_model=Resp[ProfileOut])
def get_profile(db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    """获取本人画像；不存在时返回未持久化的空画像。"""
    return Resp(data=ProfileOut(**profile_service.read_profile(db, user.id)))


@router.put("/profile", response_model=Resp[ProfileOut])
def update_profile(payload: ProfileUpdateIn, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    """更新本人显式画像"""
    profile = profile_service.update_profile(db, user.id, payload.model_dump(exclude_unset=True))
    return Resp(data=ProfileOut(**profile_service.to_dict(profile)))


@router.post("/profile/preference-prompted", response_model=Resp[ProfileOut])
def mark_preference_prompt(
    payload: PreferencePromptIn, db: Session = Depends(get_db), user: User = Depends(get_current_user)
):
    """小菱偏好询问结果上报(已答/跳过),防反复打扰"""
    profile = profile_service.mark_preference_prompted(db, user.id, payload.state)
    return Resp(data=ProfileOut(**profile_service.to_dict(profile)))


@router.post("/profile/relearn", response_model=Resp[ProfileOut])
def relearn_profile(db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    """触发隐式学习:从行为数据重新推断画像"""
    profile = profile_service.refresh_implicit(db, user.id, force=True)
    return Resp(data=ProfileOut(**profile_service.to_dict(profile)))
