"""Keep the latest wallet renewal outcome with its authorization.

Revision ID: 125_wallet_renewal_attempt
Revises: 124_wallet_subscription
"""

import sqlalchemy as sa
from alembic import op

revision = "125_wallet_renewal_attempt"
down_revision = "124_wallet_subscription"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "billing_wallet_renewal_attempt",
        sa.Column("authorization_id", sa.BigInteger(), primary_key=True, autoincrement=False),
        sa.Column("prior_period_id", sa.BigInteger(), nullable=False),
        sa.Column("status", sa.String(24), nullable=False),
        sa.Column("attempted_at", sa.DateTime(), nullable=False),
        sa.Column("order_no", sa.String(64), nullable=True),
        sa.ForeignKeyConstraint(["authorization_id"], ["billing_wallet_renewal_authorization.id"]),
        sa.CheckConstraint(
            "(status = 'paid' AND order_no IS NOT NULL) OR "
            "(status IN ('price_limit', 'insufficient_balance') AND order_no IS NULL)",
            name="ck_wallet_renewal_attempt_receipt",
        ),
    )


def downgrade():
    raise RuntimeError("自动续费执行回执不可逆，请使用兼容版本前向修复")
