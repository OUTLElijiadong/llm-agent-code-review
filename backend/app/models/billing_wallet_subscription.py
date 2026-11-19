"""Wallet purchase receipts, source batches, and recurring debit consent."""

from sqlalchemy import BigInteger, CheckConstraint, Column, DateTime, ForeignKey, Index, Integer, String, UniqueConstraint

from app.core.database import Base
from app.models.base import IdMixin


class BillingWalletSubscriptionDebit(Base, IdMixin):
    __tablename__ = "billing_wallet_subscription_debit"
    __table_args__ = (
        UniqueConstraint("order_no", name="uq_wallet_sub_debit_order"),
        UniqueConstraint("renews_period_id", name="uq_wallet_sub_debit_renewal"),
        CheckConstraint(
            "amount_milli > 0 AND product_price_fen > 0 AND credit_pack_price_fen > 0 AND credit_pack_milli > 0",
            name="ck_wallet_sub_debit_positive",
        ),
    )

    order_no = Column(String(64), nullable=False)
    wallet_id = Column(BigInteger, nullable=False)
    amount_milli = Column(BigInteger, nullable=False)
    pricing_version = Column(String(64), nullable=False)
    product_price_fen = Column(BigInteger, nullable=False)
    credit_pack_price_fen = Column(BigInteger, nullable=False)
    credit_pack_milli = Column(BigInteger, nullable=False)
    renews_period_id = Column(BigInteger, nullable=True)
    created_at = Column(DateTime, nullable=False)


class BillingWalletSubscriptionDebitPart(Base, IdMixin):
    __tablename__ = "billing_wallet_subscription_debit_part"
    __table_args__ = (
        UniqueConstraint("debit_id", "batch_id", name="uq_wallet_sub_debit_part"),
        Index("ix_wallet_sub_debit_part_batch", "batch_id"),
        CheckConstraint("amount_milli > 0", name="ck_wallet_sub_debit_part_positive"),
    )

    debit_id = Column(BigInteger, nullable=False)
    batch_id = Column(BigInteger, nullable=False)
    amount_milli = Column(BigInteger, nullable=False)


class BillingWalletRenewalAuthorization(Base, IdMixin):
    __tablename__ = "billing_wallet_renewal_authorization"
    __table_args__ = (
        UniqueConstraint("wallet_id", name="uq_wallet_renewal_authorization"),
        Index("ix_wallet_renewal_authorization_active", "active", "last_checked_at", "id"),
        CheckConstraint(
            "active IN (0, 1) AND quantity BETWEEN 1 AND 10000 AND max_amount_milli > 0",
            name="ck_wallet_renewal_authorization_values",
        ),
    )

    wallet_id = Column(BigInteger, nullable=False)
    actor_user_id = Column(BigInteger, nullable=False)
    active = Column(Integer, nullable=False)
    quantity = Column(Integer, nullable=False)
    max_amount_milli = Column(BigInteger, nullable=False)
    authorized_at = Column(DateTime, nullable=False)
    last_checked_at = Column(DateTime, nullable=True)
    revoked_by = Column(BigInteger, nullable=True)
    revoked_at = Column(DateTime, nullable=True)


class BillingWalletRenewalAttempt(Base):
    __tablename__ = "billing_wallet_renewal_attempt"
    __table_args__ = (
        CheckConstraint(
            "(status = 'paid' AND order_no IS NOT NULL) OR "
            "(status IN ('price_limit', 'insufficient_balance') AND order_no IS NULL)",
            name="ck_wallet_renewal_attempt_receipt",
        ),
    )

    authorization_id = Column(
        BigInteger, ForeignKey("billing_wallet_renewal_authorization.id"),
        primary_key=True, autoincrement=False,
    )
    prior_period_id = Column(BigInteger, nullable=False)
    status = Column(String(24), nullable=False)
    attempted_at = Column(DateTime, nullable=False)
    order_no = Column(String(64), nullable=True)
