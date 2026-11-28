"""账号设备记忆表。

Revision ID: 127_account_device
Revises: 126_project_enterprise_binding
"""

import sqlalchemy as sa

from alembic import op

revision = "127_account_device"
down_revision = "126_project_enterprise_binding"
branch_labels = None
depends_on = None


def _id_type():
    return sa.BigInteger().with_variant(sa.Integer(), "sqlite")


def upgrade():
    op.create_table(
        "account_device",
        sa.Column("id", _id_type(), primary_key=True, autoincrement=True),
        sa.Column("user_id", sa.BigInteger(), nullable=False, comment="所属账号"),
        sa.Column("token_hash", sa.String(64), nullable=False, comment="设备令牌 SHA-256"),
        sa.Column("label", sa.String(80), nullable=False, server_default="", comment="设备名称"),
        sa.Column("enabled", sa.Boolean(), nullable=False, server_default=sa.true(), comment="账号级设备记忆开关"),
        sa.Column("last_ip", sa.String(64), nullable=True, comment="最近一次放行的来源 IP"),
        sa.Column("last_seen", sa.DateTime(), nullable=True, comment="最近一次放行时间"),
        sa.Column("create_time", sa.DateTime(), nullable=False),
        sa.Column("update_time", sa.DateTime(), nullable=False),
    )
    op.create_index("ix_account_device_user", "account_device", ["user_id"])
    op.create_index("uq_account_device_token", "account_device", ["token_hash"], unique=True)


def downgrade():
    op.drop_index("uq_account_device_token", table_name="account_device")
    op.drop_index("ix_account_device_user", table_name="account_device")
    op.drop_table("account_device")
