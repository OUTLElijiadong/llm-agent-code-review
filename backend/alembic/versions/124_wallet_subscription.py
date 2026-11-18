"""Wallet subscription receipts and recurring debit consent.

Revision ID: 124_wallet_subscription
Revises: 123_admin_entitlement_token_grants
"""

import sqlalchemy as sa
from alembic import op

revision = "124_wallet_subscription"
down_revision = "123_admin_entitlement_token_grants"
branch_labels = None
depends_on = None


def _id():
    return sa.Column("id", sa.BigInteger().with_variant(sa.Integer(), "sqlite"),
                     primary_key=True, autoincrement=True)


def upgrade():
    op.create_table(
        "billing_wallet_subscription_debit",
        _id(),
        sa.Column("order_no", sa.String(64), nullable=False),
        sa.Column("wallet_id", sa.BigInteger(), nullable=False),
        sa.Column("amount_milli", sa.BigInteger(), nullable=False),
        sa.Column("pricing_version", sa.String(64), nullable=False),
        sa.Column("product_price_fen", sa.BigInteger(), nullable=False),
        sa.Column("credit_pack_price_fen", sa.BigInteger(), nullable=False),
        sa.Column("credit_pack_milli", sa.BigInteger(), nullable=False),
        sa.Column("renews_period_id", sa.BigInteger(), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.UniqueConstraint("order_no", name="uq_wallet_sub_debit_order"),
        sa.UniqueConstraint("renews_period_id", name="uq_wallet_sub_debit_renewal"),
        sa.CheckConstraint(
            "amount_milli > 0 AND product_price_fen > 0 AND credit_pack_price_fen > 0 AND credit_pack_milli > 0",
            name="ck_wallet_sub_debit_positive",
        ),
    )
    op.create_table(
        "billing_wallet_subscription_debit_part",
        _id(),
        sa.Column("debit_id", sa.BigInteger(), nullable=False),
        sa.Column("batch_id", sa.BigInteger(), nullable=False),
        sa.Column("amount_milli", sa.BigInteger(), nullable=False),
        sa.UniqueConstraint("debit_id", "batch_id", name="uq_wallet_sub_debit_part"),
        sa.CheckConstraint("amount_milli > 0", name="ck_wallet_sub_debit_part_positive"),
    )
    op.create_index("ix_wallet_sub_debit_part_batch", "billing_wallet_subscription_debit_part", ["batch_id"])
    op.create_table(
        "billing_wallet_renewal_authorization",
        _id(),
        sa.Column("wallet_id", sa.BigInteger(), nullable=False),
        sa.Column("actor_user_id", sa.BigInteger(), nullable=False),
        sa.Column("active", sa.Integer(), nullable=False),
        sa.Column("quantity", sa.Integer(), nullable=False),
        sa.Column("max_amount_milli", sa.BigInteger(), nullable=False),
        sa.Column("authorized_at", sa.DateTime(), nullable=False),
        sa.Column("last_checked_at", sa.DateTime(), nullable=True),
        sa.Column("revoked_by", sa.BigInteger(), nullable=True),
        sa.Column("revoked_at", sa.DateTime(), nullable=True),
        sa.UniqueConstraint("wallet_id", name="uq_wallet_renewal_authorization"),
        sa.CheckConstraint(
            "active IN (0, 1) AND quantity BETWEEN 1 AND 10000 AND max_amount_milli > 0",
            name="ck_wallet_renewal_authorization_values",
        ),
    )
    op.create_index("ix_wallet_renewal_authorization_active", "billing_wallet_renewal_authorization",
                    ["active", "last_checked_at", "id"])


def downgrade():
    raise RuntimeError("钱包订阅扣款凭证与续费授权不可逆，请使用兼容版本前向修复")
