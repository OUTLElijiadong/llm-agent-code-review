"""小菱多管理员协同群消息持久化模型。"""

from sqlalchemy import BigInteger, Column, Index, String, Text

from app.core.database import Base
from app.models.base import IdMixin, TimestampMixin


class ButlerCouncilMessage(Base, IdMixin, TimestampMixin):
    """平台超管、平台管理员与企业管理员的小菱在协同群中的沟通与审批提醒记录。"""

    __tablename__ = "butler_council_message"
    __table_args__ = (
        Index("ix_butler_council_created", "create_time"),
        Index("ix_butler_council_ent", "enterprise_id"),
        Index("ix_butler_council_approval", "approval_id"),
    )

    sender_user_id = Column(BigInteger, nullable=True, comment="触发用户 ID")
    sender_butler_key = Column(String(80), nullable=False, comment="小菱身份键")
    sender_butler_name = Column(String(120), nullable=False, comment="小菱协同群显示名")
    sender_role_kind = Column(String(32), nullable=False, comment="super_admin/platform_admin/enterprise_admin/system")
    enterprise_id = Column(BigInteger, nullable=True, comment="企业作用域（为空表示全局广播）")
    message_kind = Column(
        String(32),
        nullable=False,
        default="chat",
        comment="chat/approval_remind/approval_created/approval_decided/auto_approved/ops_notice",
    )
    content = Column(Text, nullable=False, comment="消息正文")
    mentions_json = Column(Text, nullable=False, default="[]", comment="提及成员 JSON")
    approval_id = Column(BigInteger, nullable=True, comment="关联审批单 ID")
    meta_json = Column(Text, nullable=False, default="{}", comment="附加结构化元数据 JSON")
