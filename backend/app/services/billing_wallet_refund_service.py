"""Review and return the exact points paid for an unused wallet subscription."""

import json

from sqlalchemy.orm import Session

from app.models.audit_log import AuditLog
from app.models.billing_ledger import (
    BillingCreditBatch,
    BillingOrder,
    BillingRefund,
    BillingSubscription,
    BillingSubscriptionPeriod,
    BillingWallet,
)
from app.models.billing_wallet_subscription import BillingWalletSubscriptionDebitPart
from app.services import billing_checkout_service as checkout
from app.services import billing_ledger_service as ledger
from app.services import billing_wallet_subscription_service as wallet_subscription
from app.services import enterprise_org_service as org


def _wallet_owner(order: BillingOrder) -> tuple[str, int]:
    if order.product in {"reviewer_month", "enterprise_create"}:
        return "user", int(order.user_id)
    if order.product == "enterprise_renew" and order.enterprise_id is not None:
        return "enterprise", int(order.enterprise_id)
    raise ledger.BillingError("该钱包商品不支持退款")


def _lock_wallets(db: Session, order: BillingOrder) -> tuple[BillingWallet, BillingWallet]:
    payer_owner = _wallet_owner(order)
    benefit_owner = ("enterprise", int(order.enterprise_id)) if order.enterprise_id is not None else payer_owner
    by_owner = {}
    for owner_type, owner_id in {payer_owner, benefit_owner}:
        wallet = db.query(BillingWallet).filter_by(owner_type=owner_type, owner_id=owner_id).first()
        if wallet is None:
            raise ledger.BillingError("退款所需钱包不存在")
        by_owner[(owner_type, owner_id)] = int(wallet.id)
    versions = {wallet_id: ledger._wallet_snapshot_version(db, wallet_id) for wallet_id in by_owner.values()}
    locked = ledger._lock_wallets(db, list(versions))
    for wallet_id, version in versions.items():
        ledger._require_wallet_snapshot(version, locked[wallet_id])
    return locked[by_owner[payer_owner]], locked[by_owner[benefit_owner]]


def lock_order_scope(db: Session, candidate: BillingOrder):
    """Wallet purchase replays lock wallet before order, so follow that order."""
    order_no = candidate.order_no
    identity = (candidate.channel, candidate.product, candidate.user_id, candidate.enterprise_id)
    if candidate.enterprise_id is not None:
        org._company(db, int(candidate.enterprise_id), lock=True)
    wallets = _lock_wallets(db, candidate)
    order = (db.query(BillingOrder).filter_by(order_no=order_no)
             .populate_existing().with_for_update().first())
    if order is None or (order.channel, order.product, order.user_id, order.enterprise_id) != identity:
        raise ledger.BillingError("钱包退款订单的归属已变化")
    return order, wallets


def _validate_paid_wallet_order(order: BillingOrder) -> None:
    if (order.channel != "wallet" or order.amount_fen != 0
            or order.status != "paid" or order.payment_status != "paid"):
        raise ledger.BillingError("只有已核验扣款的钱包会员订单可以退款")


def _verify_unused_entitlements(db: Session, order: BillingOrder, wallets, now):
    _validate_paid_wallet_order(order)
    payer, benefit_wallet = wallets
    batch, period = checkout._manual_refund_context(
        db, order, expected_refund_lock=0, locked_wallet=benefit_wallet,
    )
    if batch is not None and batch.remaining_milli != batch.issued_milli:
        raise ledger.BillingError("该会员周期积分已使用，不能全额退还钱包积分")
    if (order.enterprise_id is not None
            and checkout.enterprise_refund_is_current_period_current(db, order.enterprise_id, order.order_no, now=now)
            and checkout.enterprise_has_active_reservations_current(db, order.enterprise_id)):
        raise ledger.BillingError("企业仍有未结算或待核对的调用，暂不能退还钱包积分")
    if period is None:
        raise ledger.BillingError("钱包退款缺少订阅周期")
    subscription = db.get(BillingSubscription, period.subscription_id)
    debit = wallet_subscription.require_wallet_payment(db, order, subscription, period, payer)
    return payer, batch, period, subscription, debit


def validate_request(db: Session, order: BillingOrder, *, wallets, now) -> None:
    _verify_unused_entitlements(db, order, wallets, now)


def _restore_wallet_points(db: Session, *, payer: BillingWallet, debit, refund: BillingRefund, now) -> None:
    parts = (
        db.query(BillingWalletSubscriptionDebitPart, BillingCreditBatch)
        .join(BillingCreditBatch, BillingCreditBatch.id == BillingWalletSubscriptionDebitPart.batch_id)
        .filter(BillingWalletSubscriptionDebitPart.debit_id == debit.id)
        .order_by(BillingWalletSubscriptionDebitPart.id)
        .populate_existing().with_for_update().all()
    )
    if (not parts or any(source.wallet_id != payer.id or part.amount_milli <= 0 for part, source in parts)
            or sum(part.amount_milli for part, _source in parts) != debit.amount_milli):
        raise ledger.BillingError("原付款积分批次与退款钱包不一致")
    if any(source.expires_at is not None and checkout._naive(source.expires_at) <= now
           for _part, source in parts):
        raise ledger.BillingError("原付款积分已过期，无法原路返还")
    for part, source in parts:
        ledger.grant(
            db, wallet_id=payer.id, grant_key=f"wallet-refund:{refund.refund_no}:{part.id}",
            kind="wallet_refund", amount_milli=part.amount_milli, expires_at=source.expires_at,
        )


def _release_latest_subscription_period(db: Session, subscription: BillingSubscription,
                                        period: BillingSubscriptionPeriod) -> None:
    """Do not schedule a subsequent purchase behind a refunded tail period."""
    subscription = (db.query(BillingSubscription).filter_by(id=subscription.id)
                    .populate_existing().with_for_update().one())
    if subscription.last_end_at != period.ends_at:
        return
    prior = (
        db.query(BillingSubscriptionPeriod)
        .join(BillingSubscription, BillingSubscription.id == BillingSubscriptionPeriod.subscription_id)
        .join(BillingOrder, BillingOrder.order_no == BillingSubscriptionPeriod.order_no)
        .filter(BillingSubscription.id == subscription.id,
                BillingOrder.status == "paid", BillingOrder.payment_status == "paid",
                wallet_subscription.subscription_payment_evidence())
        .order_by(BillingSubscriptionPeriod.ends_at.desc(), BillingSubscriptionPeriod.id.desc())
        .first()
    )
    if prior is None:
        subscription.anchor_at = period.starts_at
        subscription.last_end_at = period.starts_at
        subscription.next_offset = 1
    elif prior.ends_at == period.starts_at and subscription.next_offset > 2:
        subscription.last_end_at = prior.ends_at
        subscription.next_offset -= 1
    else:
        # Earlier paid periods keep their published dates even when a refunded
        # cycle leaves a gap. Renew from the date of their last surviving cycle.
        subscription.anchor_at = prior.starts_at
        subscription.last_end_at = prior.ends_at
        subscription.next_offset = 2


def review_refund(db: Session, *, refund: BillingRefund, order: BillingOrder,
                  wallets, admin_id: int, decision: str, reason: str, now,
                  platform_review: bool = False) -> BillingRefund:
    # Checkout already holds the company, wallets, order, reviewer and refund.
    if type(admin_id) is not int or admin_id <= 0:
        raise ledger.BillingError("退款审核人无效")
    if refund.requested_by == admin_id or (platform_review and order.user_id == admin_id):
        raise ledger.BillingError("不能审核本人申请或本人购买的钱包订单")
    target_status = "succeeded" if decision == "approve" else "rejected"
    if refund.status == target_status and refund.reviewed_by == admin_id and refund.review_note == reason:
        return refund
    if (refund.status != "manual_review" or refund.amount_fen != 0 or refund.attempt_count != 0
            or refund.provider_status is not None or refund.reviewed_by is not None):
        raise ledger.BillingError("只能审核待人工复核的钱包退款单")
    _validate_paid_wallet_order(order)
    refunded_milli = 0
    if decision == "approve":
        payer, batch, period, subscription, debit = _verify_unused_entitlements(db, order, wallets, now)
        _restore_wallet_points(db, payer=payer, debit=debit, refund=refund, now=now)
        refunded_milli = int(debit.amount_milli)
        if batch is not None:
            batch.remaining_milli = 0
        order.status = order.payment_status = "refunded"
        db.flush()
        _release_latest_subscription_period(db, subscription, period)
        if order.product in {"enterprise_create", "enterprise_renew"}:
            checkout._reconcile_enterprise_after_refund(db, order, period, now=now)
        checkout._sync_refunded_reviewer_role(db, order, now=now)
        refund.completed_at = now
    refund.status = target_status
    refund.reviewed_by = admin_id
    refund.review_note = reason
    refund.updated_at = now
    db.add(AuditLog(
        actor_id=admin_id, action="billing.refund.review", target_type="billing_refund",
        target_id=refund.refund_no,
        detail=json.dumps({"decision": decision, "note": reason, "channel": "wallet",
                           "amount_milli": refunded_milli,
                           "review_scope": "wallet_platform" if platform_review else "delegated"},
                          ensure_ascii=False),
        status="success", create_time=now,
    ))
    db.flush()
    return refund
