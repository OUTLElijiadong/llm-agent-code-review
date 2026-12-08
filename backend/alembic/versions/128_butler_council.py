"""小菱多管理员协同群表。

Revision ID: 128_butler_council
Revises: 127_account_device
"""

import sqlalchemy as sa

from alembic import op

revision = "128_butler_council"
down_revision = "127_account_device"
branch_labels = None
depends_on = None


def _id_type():
    return sa.BigInteger().with_variant(sa.Integer(), "sqlite")


def upgrade():
    op.create_table(
        "butler_council_message",
        sa.Column("id", _id_type(), primary_key=True, autoincrement=True),
        sa.Column("sender_user_id", sa.BigInteger(), nullable=True, comment="触发用户 ID"),
        sa.Column("sender_butler_key", sa.String(80), nullable=False, comment="小菱身份键"),
        sa.Column("sender_butler_name", sa.String(120), nullable=False, comment="小菱协同群显示名"),
        sa.Column("sender_role_kind", sa.String(32), nullable=False, comment="super_admin/platform_admin/enterprise_admin/system"),
        sa.Column("enterprise_id", sa.BigInteger(), nullable=True, comment="企业作用域（为空表示全局广播）"),
        sa.Column("message_kind", sa.String(32), nullable=False, server_default="chat", comment="消息类型"),
        sa.Column("content", sa.Text(), nullable=False, comment="消息正文"),
        sa.Column("mentions_json", sa.Text(), nullable=False, comment="提及成员 JSON"),
        sa.Column("approval_id", sa.BigInteger(), nullable=True, comment="关联审批单 ID"),
        sa.Column("meta_json", sa.Text(), nullable=False, comment="附加结构化元数据 JSON"),
        sa.Column("create_time", sa.DateTime(), nullable=False),
        sa.Column("update_time", sa.DateTime(), nullable=False),
    )
    op.create_index("ix_butler_council_created", "butler_council_message", ["create_time"])
    op.create_index("ix_butler_council_ent", "butler_council_message", ["enterprise_id"])
    op.create_index("ix_butler_council_approval", "butler_council_message", ["approval_id"])


def downgrade():
    op.drop_index("ix_butler_council_approval", table_name="butler_council_message")
    op.drop_index("ix_butler_council_ent", table_name="butler_council_message")
    op.drop_index("ix_butler_council_created", table_name="butler_council_message")
    op.drop_table("butler_council_message")
