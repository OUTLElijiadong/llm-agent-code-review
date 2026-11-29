"""管理小菱对话式微信扫码绑定。

最高管理员在聊天里说「绑定微信」时，小菱生成一次性二维码会话；
手机扫码打开限时绑定页，提交 Webhook/Token 后由服务端写入 MySQL
（密钥经 AutoLoop 的加密链路落 system_config），无需再手动填配置。
"""

from __future__ import annotations

import json
import secrets
import time

from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.exceptions import ForbiddenError, ValidationError
from app.models.system_config import SystemConfig
from app.services import autoloop_service, wechat_push_service

_TTL_SECONDS = 10 * 60
_KEY_PREFIX = "wechat_bind:"


def _config_key(token: str) -> str:
    return f"{_KEY_PREFIX}{token}"


def _load_session(db: Session, token: str) -> dict:
    row = (
        db.query(SystemConfig)
        .filter(SystemConfig.config_key == _config_key(token))
        .first()
    )
    if row is None or not row.config_value:
        raise ValidationError("绑定二维码不存在或已失效")
    try:
        payload = json.loads(row.config_value)
    except (TypeError, ValueError) as exc:
        raise ValidationError("绑定二维码数据损坏") from exc
    if not isinstance(payload, dict):
        raise ValidationError("绑定二维码数据损坏")
    if int(payload.get("expires_at") or 0) < int(time.time()):
        raise ValidationError("绑定二维码已过期，请让小菱重新生成")
    if payload.get("status") != "pending":
        raise ForbiddenError("该二维码已使用，不能重复绑定", code=40300)
    return payload


def create_binding(db: Session, *, provider: str = "wecom_webhook", base_url: str = "") -> dict:
    """生成一次性扫码绑定会话。"""
    provider = str(provider or "wecom_webhook").strip().lower()
    if provider not in wechat_push_service.SUPPORTED_PROVIDERS:
        raise ValidationError(f"不支持的微信推送通道: {provider}")
    root = str(base_url or settings.secops_public_base_url or "").strip().rstrip("/")
    if not root:
        raise ValidationError("请先配置 SECOPS_PUBLIC_BASE_URL（站点公网根地址）")
    token = secrets.token_urlsafe(24)
    expires = int(time.time()) + _TTL_SECONDS
    # 公开路由挂在 /api/public 下；漏掉 /api 时手机扫码会落到前端 SPA 兜底页。
    content = f"{root}/api/public/wechat-bind/{token}"
    payload = {
        "status": "pending",
        "provider": provider,
        "expires_at": expires,
        "created_at": int(time.time()),
    }
    row = SystemConfig(config_key=_config_key(token), config_value=json.dumps(payload))
    db.add(row)
    db.commit()
    return {
        "token": token,
        "qr_content": content,
        # 二维码由 Web/原生客户端本地渲染，绑定令牌不经过任何外部图片服务。
        "qr_image_url": "",
        "expires_at": expires,
        "provider": provider,
    }


def complete_binding(
    db: Session,
    token: str,
    *,
    provider: str,
    target: str,
    topic_or_uid: str = "",
) -> dict:
    """手机端扫码提交后，把微信配置写入 MySQL 并标记二维码已用。"""
    session = _load_session(db, token)
    provider = str(provider or session.get("provider") or "wecom_webhook").strip().lower()
    target = str(target or "").strip()
    if provider not in wechat_push_service.SUPPORTED_PROVIDERS:
        raise ValidationError("不支持的微信推送通道")
    wechat_push_service.validate_push_target(provider, target)
    autoloop_service.update_config(db, {
        "wechat_push": {
            "enabled": True,
            "provider": provider,
            "target": target,
            "topic_or_uid": str(topic_or_uid or "").strip()[:120],
        }
    })
    session["status"] = "used"
    session["bound_at"] = int(time.time())
    row = db.query(SystemConfig).filter(SystemConfig.config_key == _config_key(token)).first()
    if row is not None:
        row.config_value = json.dumps(session)
    db.commit()
    return {"bound": True, "provider": provider, "topic_or_uid": topic_or_uid}
