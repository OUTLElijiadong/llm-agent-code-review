"""账号设备记忆。

管理小菱的来源 IP 白名单会把换网的管理员锁在外面。开启设备记忆后，
一个账号登记过的设备从任何 IP 都放行；开关按账号独立控制，默认关闭。
"""

from __future__ import annotations

import hashlib
import re
import secrets
from datetime import datetime, timezone
from typing import Optional

from sqlalchemy.orm import Session

from app.core.exceptions import NotFoundError, ValidationError
from app.models.device_memory import AccountDevice
from app.models.user import User

_TOKEN_RE = re.compile(r"^[A-Za-z0-9_-]{32,128}$")
_MAX_DEVICES = 20


def _utcnow() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


def token_hash(token: str) -> str:
    """设备令牌只以 SHA-256 落库。"""
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _normalize_token(token: str) -> str:
    text = str(token or "").strip()
    if not _TOKEN_RE.match(text):
        raise ValidationError("设备令牌格式不正确")
    return text


def enabled_for(db: Session, user_id: int) -> bool:
    """该账号是否开启了设备记忆（任一设备行的开关，账号级统一）。"""
    row = (
        db.query(AccountDevice.enabled)
        .filter(AccountDevice.user_id == user_id)
        .order_by(AccountDevice.id.asc())
        .first()
    )
    return bool(row[0]) if row else False


def trusted_device(
    db: Session,
    *,
    actor: Optional[User],
    device_token: str,
    client_ip: str = "",
) -> bool:
    """当前请求是否来自该账号已登记且开关开启的设备。

    命中时顺手刷新最近 IP 与时间，作为审计线索。
    """
    user_id = getattr(actor, "id", None) if actor is not None else None
    token = str(device_token or "").strip()
    if not isinstance(user_id, int) or not _TOKEN_RE.match(token):
        return False
    if not callable(getattr(db, "query", None)):
        return False
    row = (
        db.query(AccountDevice)
        .filter(AccountDevice.user_id == user_id, AccountDevice.token_hash == token_hash(token))
        .first()
    )
    if row is None or not row.enabled:
        return False
    row.last_ip = (client_ip or "")[:64] or None
    row.last_seen = _utcnow()
    try:
        db.commit()
    except Exception:  # noqa: BLE001 - 记不住最近 IP 不影响放行
        db.rollback()
    return True


def registered_device(db: Session, user_id: int, device_token: str) -> bool:
    """设备是否已登记（不看账号开关），用于客户端判断是否需要重新登记。"""
    token = str(device_token or "").strip()
    if not _TOKEN_RE.match(token):
        return False
    return (
        db.query(AccountDevice.id)
        .filter(AccountDevice.user_id == user_id, AccountDevice.token_hash == token_hash(token))
        .first()
        is not None
    )


def list_devices(db: Session, user_id: int) -> list[dict]:
    """该账号的设备清单（不含令牌）。"""
    rows = (
        db.query(AccountDevice)
        .filter(AccountDevice.user_id == user_id)
        .order_by(AccountDevice.id.asc())
        .all()
    )
    return [
        {
            "id": row.id,
            "label": row.label,
            "enabled": bool(row.enabled),
            "last_ip": row.last_ip or "",
            "last_seen": row.last_seen.isoformat() if row.last_seen else None,
        }
        for row in rows
    ]


def register_device(db: Session, user: User, *, label: str = "") -> dict:
    """登记当前设备，返回一次性明文令牌。"""
    count = db.query(AccountDevice).filter(AccountDevice.user_id == user.id).count()
    if count >= _MAX_DEVICES:
        raise ValidationError(f"每个账号最多登记 {_MAX_DEVICES} 台设备，请先移除旧设备")
    enabled = enabled_for(db, user.id)
    token = secrets.token_urlsafe(32)
    row = AccountDevice(
        user_id=user.id,
        token_hash=token_hash(token),
        label=str(label or "").strip()[:80],
        enabled=enabled,
        create_time=_utcnow(),
        update_time=_utcnow(),
    )
    db.add(row)
    db.commit()
    db.refresh(row)
    return {"id": row.id, "label": row.label, "device_token": token, "enabled": bool(row.enabled)}


def set_enabled(db: Session, user_id: int, enabled: bool) -> dict:
    """账号级开关：一次性改该账号全部设备。"""
    rows = db.query(AccountDevice).filter(AccountDevice.user_id == user_id).all()
    for row in rows:
        row.enabled = enabled
    db.commit()
    return {"enabled": enabled, "devices": len(rows)}


def remove_device(db: Session, user_id: int, device_id: int) -> None:
    """移除一台设备。"""
    row = (
        db.query(AccountDevice)
        .filter(AccountDevice.user_id == user_id, AccountDevice.id == device_id)
        .first()
    )
    if row is None:
        raise NotFoundError("设备不存在", code=40400)
    db.delete(row)
    db.commit()
