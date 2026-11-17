"""Audited free entitlements and platform-sponsored token quotas.

Revision ID: 123_admin_entitlement_token_grants
Revises: 122_platform_model_cost_ledger
"""
import sqlalchemy as sa
from alembic import op

revision = "123_admin_entitlement_token_grants"
down_revision = "122_platform_model_cost_ledger"
branch_labels = None
depends_on = None


def _id_type():
    return sa.BigInteger().with_variant(sa.Integer(), "sqlite")


def upgrade():
    # Alembic's default version_num is VARCHAR(32), shorter than this revision ID.
    # Widen before DDL so the runner can record the new head after upgrade().
    version_columns = {column["name"]: column for column in sa.inspect(op.get_bind()).get_columns("alembic_version")}
    version_column = version_columns.get("version_num")
    if version_column is None:
        raise RuntimeError("alembic_version.version_num is missing")
    version_length = getattr(version_column["type"], "length", None)
    if version_length is not None and version_length < 64:
        with op.batch_alter_table("alembic_version") as batch:
            batch.alter_column(
                "version_num",
                existing_type=version_column["type"],
                type_=sa.String(length=64),
                existing_nullable=bool(version_column["nullable"]),
            )

    op.create_table(
        "billing_admin_entitlement_grant",
        sa.Column("id", _id_type(), autoincrement=True, nullable=False),
        sa.Column("grant_key", sa.String(64), nullable=False),
        sa.Column("target_user_id", sa.BigInteger(), nullable=False),
        sa.Column("product", sa.String(16), nullable=False),
        sa.Column("scope_type", sa.String(16), nullable=False),
        sa.Column("scope_id", sa.BigInteger(), nullable=False),
        sa.Column("enterprise_id", sa.BigInteger(), nullable=True),
        sa.Column("enterprise_name", sa.String(120), nullable=True),
        sa.Column("monthly_token_cap", sa.BigInteger(), nullable=False),
        sa.Column("seats", sa.Integer(), nullable=True),
        sa.Column("starts_at", sa.DateTime(), nullable=False),
        sa.Column("ends_at", sa.DateTime(), nullable=False),
        sa.Column("status", sa.String(16), server_default="active", nullable=False),
        sa.Column("granted_by", sa.BigInteger(), nullable=False),
        sa.Column("reason", sa.String(500), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("revoked_by", sa.BigInteger(), nullable=True),
        sa.Column("revoked_at", sa.DateTime(), nullable=True),
        sa.Column("revoke_reason", sa.String(500), nullable=True),
        sa.CheckConstraint("product IN ('reviewer', 'enterprise')", name="ck_admin_ent_grant_product"),
        sa.CheckConstraint("scope_type IN ('user', 'enterprise')", name="ck_admin_ent_grant_scope"),
        sa.CheckConstraint("status IN ('active', 'revoked')", name="ck_admin_ent_grant_status"),
        sa.CheckConstraint("monthly_token_cap > 0", name="ck_admin_ent_grant_token_cap"),
        sa.CheckConstraint("ends_at > starts_at", name="ck_admin_ent_grant_period"),
        sa.CheckConstraint(
            "(product = 'reviewer' AND scope_type = 'user' AND enterprise_id IS NULL AND seats IS NULL) OR "
            "(product = 'enterprise' AND scope_type = 'enterprise' AND enterprise_id = scope_id "
            "AND seats BETWEEN 1 AND 10000)", name="ck_admin_ent_grant_product_scope"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("grant_key", name="uq_admin_ent_grant_key"),
    )
    op.create_index("ix_admin_ent_grant_scope_active", "billing_admin_entitlement_grant",
                    ["scope_type", "scope_id", "status", "ends_at"])
    op.create_index("ix_admin_ent_grant_user", "billing_admin_entitlement_grant", ["target_user_id", "id"])

    op.create_table(
        "billing_admin_entitlement_event",
        sa.Column("id", _id_type(), autoincrement=True, nullable=False),
        sa.Column("grant_id", sa.BigInteger(), nullable=False),
        sa.Column("actor_id", sa.BigInteger(), nullable=False),
        sa.Column("target_user_id", sa.BigInteger(), nullable=False),
        sa.Column("action", sa.String(16), nullable=False),
        sa.Column("reason", sa.String(500), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_admin_ent_event_grant", "billing_admin_entitlement_event", ["grant_id", "id"])

    op.create_table(
        "billing_token_quota_usage",
        sa.Column("id", _id_type(), autoincrement=True, nullable=False),
        sa.Column("scope_type", sa.String(16), nullable=False),
        sa.Column("scope_id", sa.BigInteger(), nullable=False),
        sa.Column("month_start", sa.DateTime(), nullable=False),
        sa.Column("month_end", sa.DateTime(), nullable=False),
        sa.Column("cap_tokens", sa.BigInteger(), server_default="0", nullable=False),
        sa.Column("used_tokens", sa.BigInteger(), server_default="0", nullable=False),
        sa.Column("reserved_tokens", sa.BigInteger(), server_default="0", nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.CheckConstraint("scope_type IN ('user', 'enterprise')", name="ck_token_quota_scope"),
        sa.CheckConstraint("cap_tokens >= 0 AND used_tokens >= 0 AND reserved_tokens >= 0",
                           name="ck_token_quota_nonnegative"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("scope_type", "scope_id", "month_start", name="uq_token_quota_scope_month"),
    )
    op.create_index("ix_token_quota_month", "billing_token_quota_usage", ["month_start", "scope_type", "scope_id"])

    op.create_table(
        "billing_gift_token_attempt",
        sa.Column("id", _id_type(), autoincrement=True, nullable=False),
        sa.Column("request_key", sa.String(160), nullable=False),
        sa.Column("grant_id", sa.BigInteger(), nullable=False),
        sa.Column("scope_type", sa.String(16), nullable=False),
        sa.Column("scope_id", sa.BigInteger(), nullable=False),
        sa.Column("month_start", sa.DateTime(), nullable=False),
        sa.Column("target_user_id", sa.BigInteger(), nullable=False),
        sa.Column("enterprise_id", sa.BigInteger(), nullable=True),
        sa.Column("model_name", sa.String(80), nullable=False),
        sa.Column("provider_identity_version", sa.String(40), nullable=False),
        sa.Column("provider_name", sa.String(32), nullable=False),
        sa.Column("endpoint_host", sa.String(253), nullable=False),
        sa.Column("credential_source", sa.String(16), nullable=False),
        sa.Column("pricing_version", sa.String(64), nullable=False),
        sa.Column("pricing_source_url", sa.String(512), nullable=False),
        sa.Column("pricing_source_checked_at", sa.DateTime(), nullable=False),
        sa.Column("input_cost_cny_micros_per_million", sa.BigInteger(), nullable=False),
        sa.Column("output_cost_cny_micros_per_million", sa.BigInteger(), nullable=False),
        sa.Column("max_input_tokens", sa.BigInteger(), nullable=False),
        sa.Column("max_output_tokens", sa.BigInteger(), nullable=False),
        sa.Column("reserved_tokens", sa.BigInteger(), nullable=False),
        sa.Column("reserved_cost_cny_micros", sa.BigInteger(), nullable=False),
        sa.Column("actual_input_tokens", sa.BigInteger(), nullable=True),
        sa.Column("actual_output_tokens", sa.BigInteger(), nullable=True),
        sa.Column("subsidized_input_tokens", sa.BigInteger(), nullable=True),
        sa.Column("subsidized_output_tokens", sa.BigInteger(), nullable=True),
        sa.Column("actual_cost_cny_micros", sa.BigInteger(), nullable=True),
        sa.Column("status", sa.String(16), server_default="reserved", nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("settled_at", sa.DateTime(), nullable=True),
        sa.CheckConstraint("scope_type IN ('user', 'enterprise')", name="ck_gift_token_attempt_scope"),
        sa.CheckConstraint("status IN ('reserved', 'unknown', 'settled', 'not_sent')",
                           name="ck_gift_token_attempt_status"),
        sa.CheckConstraint("reserved_tokens > 0 AND max_input_tokens >= 0 AND max_output_tokens >= 0 "
                           "AND reserved_tokens <= max_input_tokens + max_output_tokens",
                           name="ck_gift_token_attempt_bounds"),
        sa.CheckConstraint(
            "provider_identity_version = 'deepseek-official-v1' AND provider_name = 'deepseek' "
            "AND endpoint_host = 'api.deepseek.com' AND credential_source IN ('system', 'global') "
            "AND input_cost_cny_micros_per_million > 0 AND output_cost_cny_micros_per_million > 0 "
            "AND reserved_cost_cny_micros > 0",
            name="ck_gift_token_attempt_cost_basis"),
        sa.CheckConstraint(
            "actual_input_tokens IS NULL OR (actual_input_tokens >= 0 AND actual_output_tokens >= 0 "
            "AND subsidized_input_tokens >= 0 AND subsidized_output_tokens >= 0 "
            "AND subsidized_input_tokens <= actual_input_tokens "
            "AND subsidized_output_tokens <= actual_output_tokens)",
            name="ck_gift_token_attempt_token_counts"),
        sa.CheckConstraint(
            "(status = 'settled' AND actual_input_tokens IS NOT NULL AND actual_output_tokens IS NOT NULL "
            "AND subsidized_input_tokens IS NOT NULL AND subsidized_output_tokens IS NOT NULL "
            "AND actual_cost_cny_micros IS NOT NULL AND settled_at IS NOT NULL) OR "
            "(status <> 'settled' AND actual_input_tokens IS NULL AND actual_output_tokens IS NULL "
            "AND subsidized_input_tokens IS NULL AND subsidized_output_tokens IS NULL "
            "AND actual_cost_cny_micros IS NULL AND settled_at IS NULL)",
            name="ck_gift_token_attempt_settlement_pair"),
        sa.CheckConstraint("actual_cost_cny_micros IS NULL OR actual_cost_cny_micros <= reserved_cost_cny_micros",
                           name="ck_gift_token_attempt_cost_limit"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("request_key", name="uq_gift_token_attempt_request"),
    )
    op.create_index("ix_gift_token_attempt_scope_month", "billing_gift_token_attempt",
                    ["scope_type", "scope_id", "month_start", "status"])

    with op.batch_alter_table("billing_reservation") as batch:
        batch.add_column(sa.Column("gross_milli", sa.BigInteger(), nullable=True))
        batch.add_column(sa.Column("subsidized_milli", sa.BigInteger(), nullable=True))
        batch.add_column(sa.Column("gross_requested_milli", sa.BigInteger(), server_default="0", nullable=False))
        batch.add_column(sa.Column("requested_input_tokens", sa.BigInteger(), nullable=True))
        batch.add_column(sa.Column("requested_output_tokens", sa.BigInteger(), nullable=True))
        batch.add_column(sa.Column("token_quota_scope_type", sa.String(length=16), nullable=True))
        batch.add_column(sa.Column("token_quota_scope_id", sa.BigInteger(), nullable=True))
        batch.add_column(sa.Column("token_quota_month_start", sa.DateTime(), nullable=True))
        batch.add_column(sa.Column("token_quota_reserved_tokens", sa.BigInteger(), nullable=True))
        batch.create_check_constraint(
            "ck_billing_reservation_token_request_pair",
            "(requested_input_tokens IS NULL AND requested_output_tokens IS NULL) OR "
            "(requested_input_tokens IS NOT NULL AND requested_output_tokens IS NOT NULL "
            "AND requested_input_tokens >= 0 AND requested_output_tokens >= 0)",
        )
        batch.create_check_constraint(
            "ck_billing_reservation_token_quota_hold_pair",
            "(token_quota_scope_type IS NULL AND token_quota_scope_id IS NULL "
            "AND token_quota_month_start IS NULL AND token_quota_reserved_tokens IS NULL) OR "
            "(token_quota_scope_type IS NOT NULL AND token_quota_scope_type IN ('user', 'enterprise') "
            "AND token_quota_scope_id IS NOT NULL AND token_quota_scope_id > 0 "
            "AND token_quota_month_start IS NOT NULL AND token_quota_reserved_tokens IS NOT NULL "
            "AND token_quota_reserved_tokens >= 0)",
        )
    op.create_index("ix_billing_reservation_user_usage_created", "billing_reservation",
                    ["user_id", "enterprise_id", "created_at", "id"])
    with op.batch_alter_table("enterprise") as batch:
        batch.alter_column("paid_order_id", existing_type=sa.String(length=64), nullable=True)
        batch.add_column(sa.Column("created_by_admin_grant_id", sa.BigInteger(), nullable=True))
        batch.create_unique_constraint("uk_enterprise_admin_grant", ["created_by_admin_grant_id"])


def downgrade():
    raise RuntimeError("已保存的平台赠予权益和 Token 账本不能自动降级，请按备份恢复流程处理")
