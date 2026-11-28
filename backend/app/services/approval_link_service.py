"""微信一次性审批链接。

重大审批推到微信时附带「批准 / 驳回」两个链接，手机点一下即可处理，
不用开电脑。链接用 HMAC 签名、带过期时间、用过即废，不携带登录态。
"""

from __future__ import annotations

import hashlib
import hmac
import time
from typing import Optional

from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.exceptions import ForbiddenError, ValidationError
from app.models.agent_governance import ApprovalItem
from app.models.user import User
from app.services import approval_service

_TTL_SECONDS = 30 * 60


def _secret() -> bytes:
    return str(getattr(settings, "jwt_secret", "") or "dev").encode("utf-8")


def _sign(item_id: int, decision: str, expires: int) -> str:
    message = f"{item_id}:{decision}:{expires}".encode("utf-8")
    return hmac.new(_secret(), message, hashlib.sha256).hexdigest()


def build_links(item_id: int, *, base_url: str) -> dict:
    """生成一对一次性审批链接。"""
    expires = int(time.time()) + _TTL_SECONDS
    root = base_url.rstrip("/")
    links = {}
    for decision in ("approve", "reject"):
        token = _sign(item_id, decision, expires)
        links[decision] = f"{root}/api/public/approvals/{item_id}/{decision}?e={expires}&t={token}"
    links["expires_at"] = expires
    return links


def consume(db: Session, item_id: int, decision: str, *, expires: int, token: str) -> dict:
    """校验并消费一个审批链接。

    签名不对、过期、或事项已处理都会拒绝；成功后事项状态改变，链接不能再用。
    """
    if decision not in {"approve", "reject"}:
        raise ValidationError("审批动作无效")
    try:
        expires = int(expires)
    except (TypeError, ValueError):
        raise ValidationError("审批链接无效")
    expected = _sign(item_id, decision, expires)
    if not hmac.compare_digest(expected, str(token or "")):
        raise ForbiddenError("审批链接签名无效", code=40300)
    if int(time.time()) > expires:
        raise ValidationError("审批链接已过期，请登录客户端处理")

    item = db.query(ApprovalItem).filter(ApprovalItem.id == item_id).first()
    if item is None:
        raise ValidationError("审批事项不存在")
    if item.status != "pending":
        raise ValidationError("该事项已处理，链接失效")

    actor = _link_actor(db)
    approval_service.decide_item(
        db, actor, item_id, approve=(decision == "approve"), note="微信一次性链接审批",
    )
    return {"item_id": item_id, "decision": decision, "status": "approved" if decision == "approve" else "rejected"}


def _link_actor(db: Session) -> User:
    """链接审批记在唯一超级管理员名下。"""
    actor = db.query(User).filter(User.username == "admin", User.role == "super_admin").first()
    if actor is None:
        raise ForbiddenError("没有可记账的超级管理员", code=40300)
    return actor
