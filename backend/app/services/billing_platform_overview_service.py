"""Read-only aggregate of channel cash, wallet credit, and documented costs."""

from datetime import datetime, timedelta, timezone

from sqlalchemy import case, func, or_
from sqlalchemy.orm import Session

from app.models.billing_ledger import (
    BillingCreditBatch,
    BillingPaymentEvent,
    BillingRefund,
    BillingReservation,
    BillingWallet,
)
from app.models.billing_wallet_subscription import BillingWalletSubscriptionDebit
from app.models.platform_model_cost_attempt import PlatformModelCostAttempt
from app.services import billing_rate_catalog_service
from app.services.billing_products import ENTERPRISE_SEAT_MONTH_PRICE_FEN, REVIEWER_MONTH_PRICE_FEN

_CASH_CHANNELS = ("alipay", "wechat")


def _wallet_totals(db: Session, start: datetime, end: datetime) -> dict:
    batch = BillingCreditBatch
    available = batch.remaining_milli - batch.reserved_milli - batch.refund_reserved_milli
    valid = or_(batch.expires_at.is_(None), batch.expires_at > end)
    rows = (db.query(
        BillingWallet.owner_type,
        func.sum(case((valid & (available > 0), available), else_=0)),
        func.sum(batch.reserved_milli),
        func.sum(batch.refund_reserved_milli),
    ).join(batch, batch.wallet_id == BillingWallet.id)
        .group_by(BillingWallet.owner_type).all())
    balance = {owner_type: int(total or 0) for owner_type, total, _, _ in rows}
    issued = db.query(func.sum(batch.issued_milli)).filter(
        batch.kind == "admin_topup", batch.created_at >= start, batch.created_at < end,
    ).scalar()
    debit = BillingWalletSubscriptionDebit
    charged, paid_count = db.query(func.sum(debit.amount_milli), func.count(debit.id)).filter(
        debit.created_at >= start, debit.created_at < end,
    ).one()
    return {
        "personal_available_milli": balance.get("user", 0),
        "enterprise_available_milli": balance.get("enterprise", 0),
        "reserved_milli": sum(int(row[2] or 0) for row in rows),
        "refund_reserved_milli": sum(int(row[3] or 0) for row in rows),
        "admin_issued_milli": int(issued or 0),
        "wallet_charge_milli": int(charged or 0),
        "paid_count": int(paid_count),
    }


def load_overview(db: Session, *, days: int, now: datetime | None = None) -> dict:
    observed = now or datetime.now(timezone.utc)
    if observed.tzinfo is None:
        observed = observed.replace(tzinfo=timezone.utc)
    end = observed.astimezone(timezone.utc).replace(tzinfo=None)
    start = end - timedelta(days=days)
    payment = BillingPaymentEvent
    gross, paid_count = db.query(func.sum(payment.amount_fen), func.count(payment.id)).filter(
        payment.channel.in_(_CASH_CHANNELS), payment.verified_at >= start, payment.verified_at < end,
    ).one()
    refund = BillingRefund
    refunded = (db.query(func.sum(refund.amount_fen)).join(payment, payment.order_no == refund.order_no)
                .filter(payment.channel.in_(_CASH_CHANNELS), refund.status == "succeeded",
                        refund.completed_at >= start, refund.completed_at < end).scalar())
    gross, refunded = int(gross or 0), int(refunded or 0)
    net = gross - refunded
    tracked = PlatformModelCostAttempt
    platform_cost = db.query(func.sum(tracked.actual_cost_cny_micros)).filter(
        tracked.status == "settled", tracked.settled_at >= start, tracked.settled_at < end,
    ).scalar()
    platform_pending_count = db.query(func.count(tracked.id)).filter(
        tracked.status.in_(("reserved", "unknown")), tracked.created_at >= start, tracked.created_at < end,
    ).scalar()
    member = BillingReservation
    # Workspace credit charges do not provide settled supplier invoices. Surface this coverage
    # gap rather than treating the member/enterprise usage as a zero-cost model request.
    unpriced = db.query(func.count(member.id)).filter(or_(
        (member.settled_at >= start) & (member.settled_at < end),
        (member.provider_attempt_started_at >= start) & (member.provider_attempt_started_at < end),
    )).scalar()
    platform_cost = int(platform_cost or 0)
    difference = None if platform_pending_count or unpriced else net * 10_000 - platform_cost
    try:
        catalog = billing_rate_catalog_service.active_catalog(db, now=end)
        pricing = {
            "version": catalog.version_key,
            "credit_pack_credits": catalog.credit_pack_credits,
            "credit_pack_price_fen": catalog.credit_pack_price_fen,
            "reviewer_month_fen": REVIEWER_MONTH_PRICE_FEN,
            "enterprise_seat_month_fen": ENTERPRISE_SEAT_MONTH_PRICE_FEN,
        }
    except billing_rate_catalog_service.RateCatalogError:
        pricing = None
    return {
        "as_of": observed.isoformat(),
        "days": days,
        "payments": {"gross_fen": gross, "refunds_fen": refunded, "net_fen": net, "paid_count": int(paid_count)},
        "wallet": _wallet_totals(db, start, end),
        "cost": {
            "platform_cny_micros": platform_cost,
            "platform_pending_count": int(platform_pending_count),
            "unpriced_member_requests": int(unpriced),
            "documented_difference_cny_micros": difference,
        },
        "pricing": pricing,
    }
