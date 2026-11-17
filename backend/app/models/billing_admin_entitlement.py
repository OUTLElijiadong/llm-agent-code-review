"""Platform-admin grants and token sponsorship ledger."""

from datetime import datetime, timezone

from sqlalchemy import BigInteger, CheckConstraint, Column, DateTime, Index, Integer, String, UniqueConstraint

from app.core.database import Base
from app.models.base import IdMixin


def _utcnow():
    return datetime.now(timezone.utc).replace(tzinfo=None)


class BillingAdminEntitlementGrant(Base, IdMixin):
    __tablename__ = "billing_admin_entitlement_grant"
    __table_args__ = (
        Index("ix_admin_ent_grant_scope_active", "scope_type", "scope_id", "status", "ends_at"),
        Index("ix_admin_ent_grant_user", "target_user_id", "id"),
        CheckConstraint("product IN ('reviewer', 'enterprise')", name="ck_admin_ent_grant_product"),
        CheckConstraint("scope_type IN ('user', 'enterprise')", name="ck_admin_ent_grant_scope"),
        CheckConstraint("status IN ('active', 'revoked')", name="ck_admin_ent_grant_status"),
        CheckConstraint("monthly_token_cap > 0", name="ck_admin_ent_grant_token_cap"),
        CheckConstraint(
            "(product = 'reviewer' AND scope_type = 'user' AND enterprise_id IS NULL AND seats IS NULL) OR "
            "(product = 'enterprise' AND scope_type = 'enterprise' AND enterprise_id = scope_id "
            "AND seats BETWEEN 1 AND 10000)",
            name="ck_admin_ent_grant_product_scope",
        ),
        CheckConstraint("ends_at > starts_at", name="ck_admin_ent_grant_period"),
    )

    grant_key = Column(String(64), nullable=False, unique=True)
    target_user_id = Column(BigInteger, nullable=False)
    product = Column(String(16), nullable=False)
    scope_type = Column(String(16), nullable=False)
    scope_id = Column(BigInteger, nullable=False)
    enterprise_id = Column(BigInteger, nullable=True)
    enterprise_name = Column(String(120), nullable=True)
    monthly_token_cap = Column(BigInteger, nullable=False)
    seats = Column(Integer, nullable=True)
    starts_at = Column(DateTime, nullable=False)
    ends_at = Column(DateTime, nullable=False)
    status = Column(String(16), nullable=False, default="active", server_default="active")
    granted_by = Column(BigInteger, nullable=False)
    reason = Column(String(500), nullable=False)
    created_at = Column(DateTime, nullable=False, default=_utcnow)
    revoked_by = Column(BigInteger, nullable=True)
    revoked_at = Column(DateTime, nullable=True)
    revoke_reason = Column(String(500), nullable=True)


class BillingAdminEntitlementEvent(Base, IdMixin):
    __tablename__ = "billing_admin_entitlement_event"
    __table_args__ = (Index("ix_admin_ent_event_grant", "grant_id", "id"),)

    grant_id = Column(BigInteger, nullable=False)
    actor_id = Column(BigInteger, nullable=False)
    target_user_id = Column(BigInteger, nullable=False)
    action = Column(String(16), nullable=False)
    reason = Column(String(500), nullable=False)
    created_at = Column(DateTime, nullable=False, default=_utcnow)


class BillingTokenQuotaUsage(Base, IdMixin):
    __tablename__ = "billing_token_quota_usage"
    __table_args__ = (
        UniqueConstraint("scope_type", "scope_id", "month_start", name="uq_token_quota_scope_month"),
        Index("ix_token_quota_month", "month_start", "scope_type", "scope_id"),
        CheckConstraint("scope_type IN ('user', 'enterprise')", name="ck_token_quota_scope"),
        CheckConstraint("cap_tokens >= 0 AND used_tokens >= 0 AND reserved_tokens >= 0",
                        name="ck_token_quota_nonnegative"),
    )

    scope_type = Column(String(16), nullable=False)
    scope_id = Column(BigInteger, nullable=False)
    month_start = Column(DateTime, nullable=False)
    month_end = Column(DateTime, nullable=False)
    cap_tokens = Column(BigInteger, nullable=False, default=0, server_default="0")
    used_tokens = Column(BigInteger, nullable=False, default=0, server_default="0")
    reserved_tokens = Column(BigInteger, nullable=False, default=0, server_default="0")
    created_at = Column(DateTime, nullable=False, default=_utcnow)


class BillingGiftTokenAttempt(Base, IdMixin):
    __tablename__ = "billing_gift_token_attempt"
    __table_args__ = (
        UniqueConstraint("request_key", name="uq_gift_token_attempt_request"),
        Index("ix_gift_token_attempt_scope_month", "scope_type", "scope_id", "month_start", "status"),
        CheckConstraint("scope_type IN ('user', 'enterprise')", name="ck_gift_token_attempt_scope"),
        CheckConstraint("status IN ('reserved', 'unknown', 'settled', 'not_sent')",
                        name="ck_gift_token_attempt_status"),
        CheckConstraint("reserved_tokens > 0 AND max_input_tokens >= 0 AND max_output_tokens >= 0 "
                        "AND reserved_tokens <= max_input_tokens + max_output_tokens",
                        name="ck_gift_token_attempt_bounds"),
        CheckConstraint(
            "provider_identity_version = 'deepseek-official-v1' AND provider_name = 'deepseek' "
            "AND endpoint_host = 'api.deepseek.com' AND credential_source IN ('system', 'global') "
            "AND input_cost_cny_micros_per_million > 0 AND output_cost_cny_micros_per_million > 0 "
            "AND reserved_cost_cny_micros > 0",
            name="ck_gift_token_attempt_cost_basis",
        ),
        CheckConstraint(
            "actual_input_tokens IS NULL OR (actual_input_tokens >= 0 AND actual_output_tokens >= 0 "
            "AND subsidized_input_tokens >= 0 AND subsidized_output_tokens >= 0 "
            "AND subsidized_input_tokens <= actual_input_tokens "
            "AND subsidized_output_tokens <= actual_output_tokens)",
            name="ck_gift_token_attempt_token_counts",
        ),
        CheckConstraint(
            "(status = 'settled' AND actual_input_tokens IS NOT NULL AND actual_output_tokens IS NOT NULL "
            "AND subsidized_input_tokens IS NOT NULL AND subsidized_output_tokens IS NOT NULL "
            "AND actual_cost_cny_micros IS NOT NULL AND settled_at IS NOT NULL) OR "
            "(status <> 'settled' AND actual_input_tokens IS NULL AND actual_output_tokens IS NULL "
            "AND subsidized_input_tokens IS NULL AND subsidized_output_tokens IS NULL "
            "AND actual_cost_cny_micros IS NULL AND settled_at IS NULL)",
            name="ck_gift_token_attempt_settlement_pair",
        ),
        CheckConstraint("actual_cost_cny_micros IS NULL OR actual_cost_cny_micros <= reserved_cost_cny_micros",
                        name="ck_gift_token_attempt_cost_limit"),
    )

    request_key = Column(String(160), nullable=False)
    grant_id = Column(BigInteger, nullable=False)
    scope_type = Column(String(16), nullable=False)
    scope_id = Column(BigInteger, nullable=False)
    month_start = Column(DateTime, nullable=False)
    target_user_id = Column(BigInteger, nullable=False)
    enterprise_id = Column(BigInteger, nullable=True)
    model_name = Column(String(80), nullable=False)
    provider_identity_version = Column(String(40), nullable=False)
    provider_name = Column(String(32), nullable=False)
    endpoint_host = Column(String(253), nullable=False)
    credential_source = Column(String(16), nullable=False)
    pricing_version = Column(String(64), nullable=False)
    pricing_source_url = Column(String(512), nullable=False)
    pricing_source_checked_at = Column(DateTime, nullable=False)
    input_cost_cny_micros_per_million = Column(BigInteger, nullable=False)
    output_cost_cny_micros_per_million = Column(BigInteger, nullable=False)
    max_input_tokens = Column(BigInteger, nullable=False)
    max_output_tokens = Column(BigInteger, nullable=False)
    reserved_tokens = Column(BigInteger, nullable=False)
    reserved_cost_cny_micros = Column(BigInteger, nullable=False)
    actual_input_tokens = Column(BigInteger, nullable=True)
    actual_output_tokens = Column(BigInteger, nullable=True)
    subsidized_input_tokens = Column(BigInteger, nullable=True)
    subsidized_output_tokens = Column(BigInteger, nullable=True)
    actual_cost_cny_micros = Column(BigInteger, nullable=True)
    status = Column(String(16), nullable=False, default="reserved", server_default="reserved")
    created_at = Column(DateTime, nullable=False, default=_utcnow)
    settled_at = Column(DateTime, nullable=True)
