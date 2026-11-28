"""账号设备记忆：记住设备后，该设备换网不再被管理小菱 IP 白名单锁住。"""

from sqlalchemy import BigInteger, Boolean, Column, DateTime, Index, Integer, String

from app.core.database import Base
from app.models.base import IdMixin, TimestampMixin


class AccountDevice(Base, IdMixin, TimestampMixin):
    """一个账号登记过的可信设备。

    ``token_hash`` 存设备令牌的哈希，明文只在登记时返回一次。
    ``enabled`` 是账号级开关：关闭后该账号的全部设备不再放行。
    """

    __tablename__ = "account_device"
    __table_args__ = (
        Index("ix_account_device_user", "user_id"),
        Index("uq_account_device_token", "token_hash", unique=True),
    )

    user_id = Column(BigInteger().with_variant(Integer, "sqlite"), nullable=False, comment="所属账号")
    token_hash = Column(String(64), nullable=False, comment="设备令牌 SHA-256")
    label = Column(String(80), nullable=False, default="", comment="设备名称")
    enabled = Column(Boolean, nullable=False, default=True, comment="账号级设备记忆开关")
    last_ip = Column(String(64), nullable=True, comment="最近一次放行的来源 IP")
    last_seen = Column(DateTime, nullable=True, comment="最近一次放行时间")
