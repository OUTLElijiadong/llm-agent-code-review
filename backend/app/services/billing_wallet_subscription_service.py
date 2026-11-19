"""Wallet-only subscription purchase and optional recurring debit.

The caller controls the outer transaction. Purchases use one savepoint so
order, liability reduction, receipt, and subscription period commit together.
"""

from dataclasses import dataclass
from datetime import datetime, timedelta
import hashlib
import json

from sqlalchemy import String, and_, case, cast, func, literal, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, aliased

from app.core.exceptions import ForbiddenError, NotFoundError
from app.models.audit_log import AuditLog
from app.models.billing_ledger import (
    BillingCreditBatch,
    BillingOrder,
    BillingPaymentEvent,
    BillingRefund,
    BillingSubscription,
    BillingSubscriptionPeriod,
    BillingWallet,
)
from app.models.billing_wallet_subscription import (
    BillingWalletRenewalAttempt as RenewalAttempt,
    BillingWalletRenewalAuthorization as Renewal,
    BillingWalletSubscriptionDebit as Debit,
    BillingWalletSubscriptionDebitPart as DebitPart,
)
from app.models.enterprise_org import Enterprise
from app.models.user import User
from app.services import billing_checkout_service as checkout
from app.services import billing_ledger_service as ledger
from app.services import billing_rate_catalog_service as rates
from app.services import enterprise_org_service as org
from app.services.billing_products import CREDIT_PACK_MILLI, ENTERPRISE_SEAT_MONTH_PRICE_FEN, REVIEWER_MONTH_PRICE_FEN

_GRACE = timedelta(days=7)
_MAX_DB_INT = 2**63 - 1


@dataclass(frozen=True)
class _Price:
    pricing_version: str
    amount_milli: int
    product_price_fen: int
    credit_pack_price_fen: int


def _validate_order(product, quantity, enterprise_id, enterprise_name=None):
    if type(quantity) is not int or not 1 <= quantity <= 10000:
        raise ledger.BillingError("余额购买数量无效")
    if product == "enterprise_create":
        if (enterprise_id is None and isinstance(enterprise_name, str)
                and 1 <= len(enterprise_name.strip()) <= 120):
            return enterprise_name.strip()
        raise ledger.BillingError("企业创建需要有效的企业名称，不能指定已有企业")
    if enterprise_name is None:
        if product == "reviewer_month" and quantity == 1 and enterprise_id is None:
            return None
        if product == "enterprise_renew" and type(enterprise_id) is int and 1 <= enterprise_id <= _MAX_DB_INT:
            return None
    raise ledger.BillingError("余额购买商品参数无效")


def _check_actor(db, user_id, enterprise_id, *, lock=False, shared_lock=False):
    if enterprise_id is not None:
        if lock:
            org._company(db, enterprise_id, lock=True, shared_lock=shared_lock)
        org.require_enterprise_admin(
            db, enterprise_id, user_id, lock=lock, shared_member_lock=shared_lock, require_billing_access=False,
        )
        return
    actor = db.query(User).filter_by(id=user_id, status=1)
    if lock:
        # Refresh the actor so immediate role synchronization cannot use a stale
        # account identity loaded before the wallet lock.
        actor = actor.populate_existing().with_for_update()
    if actor.first() is None:
        raise ForbiddenError("购买账号不可用")


def _owner(user_id, enterprise_id):
    return ("user", user_id) if enterprise_id is None else ("enterprise", enterprise_id)


def _product_price(product, quantity):
    return REVIEWER_MONTH_PRICE_FEN if product == "reviewer_month" else ENTERPRISE_SEAT_MONTH_PRICE_FEN * quantity


def _current_price(db, product, quantity, *, now=None, lock=False):
    try:
        catalog = rates.active_catalog(db, now=now, lock_for_use=lock, clock=(lambda: now) if now else None)
    except rates.RateCatalogError as exc:
        raise ledger.BillingError("当前费率目录不可用于余额订阅") from exc
    pack_fen = int(catalog.credit_pack_price_fen)
    if pack_fen <= 0:
        raise ledger.BillingError("积分换算价格无效")
    fen = _product_price(product, quantity)
    amount = (fen * CREDIT_PACK_MILLI + pack_fen - 1) // pack_fen
    if not 5_000_000 * quantity < amount <= _MAX_DB_INT:
        raise ledger.BillingError("余额订阅价格与周期积分权益不匹配")
    return _Price(catalog.version_key, amount, fen, pack_fen)


def _find_wallet(db, owner_type, owner_id, *, lock=False):
    query = db.query(BillingWallet).filter_by(owner_type=owner_type, owner_id=owner_id)
    if lock:
        query = query.populate_existing().with_for_update()
    return query.first()


def quote(db: Session, *, user_id: int, product: str, quantity: int, enterprise_id: int | None = None,
          enterprise_name: str | None = None, now: datetime | None = None) -> dict:
    enterprise_name = _validate_order(product, quantity, enterprise_id, enterprise_name)
    _check_actor(db, user_id, enterprise_id)
    price = _current_price(db, product, quantity, now=now)
    wallet = _find_wallet(db, *_owner(user_id, enterprise_id))
    result = {
        "product": product, "quantity": quantity, "enterprise_id": enterprise_id,
        "pricing_version": price.pricing_version, "amount_milli": price.amount_milli,
        "available_milli": ledger.available_milli(db, wallet.id, now=now) if wallet else 0,
    }
    if enterprise_name is not None:
        result["enterprise_name"] = enterprise_name
    return result


def _receipt_parts_total(db, debit, *, lock=False):
    query = (db.query(DebitPart, BillingCreditBatch.wallet_id).outerjoin(
        BillingCreditBatch, BillingCreditBatch.id == DebitPart.batch_id,
    ).filter(DebitPart.debit_id == debit.id))
    if lock:
        query = query.populate_existing().with_for_update(read=True)
    parts = query.all()
    if any(part.amount_milli <= 0 or batch_wallet != debit.wallet_id for part, batch_wallet in parts):
        return None
    return sum(part.amount_milli for part, _ in parts)


def require_wallet_payment(db, order, sub, period, wallet):
    """Full wallet receipt verification while the original wallet is locked."""
    debit = (db.query(Debit).filter_by(order_no=order.order_no)
             .populate_existing().with_for_update(read=True).first())
    owner_type, owner_id = _owner(order.user_id, order.enterprise_id)
    expected_sub = "reviewer" if owner_type == "user" else "enterprise"
    expected_products = {"reviewer_month"} if owner_type == "user" else {"enterprise_create", "enterprise_renew"}
    payer = ("user", order.user_id) if order.product == "enterprise_create" else (owner_type, owner_id)
    if (debit is None or order.channel != "wallet" or order.amount_fen != 0
            or order.product not in expected_products or order.status != "paid" or order.payment_status != "paid"
            or order.paid_at is None or period.order_no != order.order_no or period.subscription_id != sub.id
            or not 1 <= order.quantity <= 10000 or (owner_type == "user" and order.quantity != 1)
            or period.seats != order.quantity or period.credit_milli != 5_000_000 * order.quantity
            or (wallet.owner_type, wallet.owner_id) != payer
            or (sub.owner_type, sub.owner_id, sub.product) != (owner_type, owner_id, expected_sub)
            or debit.wallet_id != wallet.id or debit.product_price_fen != _product_price(order.product, order.quantity)
            or debit.credit_pack_milli != CREDIT_PACK_MILLI or debit.credit_pack_price_fen <= 0
            or not debit.pricing_version or debit.amount_milli <= period.credit_milli
            or debit.created_at != order.paid_at
            or debit.amount_milli != (
                (debit.product_price_fen * debit.credit_pack_milli + debit.credit_pack_price_fen - 1)
                // debit.credit_pack_price_fen)
            or _receipt_parts_total(db, debit, lock=True) != debit.amount_milli):
        raise ledger.BillingError("订阅缺少完整的余额扣款凭证")
    if order.product == "enterprise_create":
        def company_matches(session):
            return session.query(Enterprise.id).filter_by(
                id=order.enterprise_id, paid_order_id=order.order_no,
            ).scalar()
        matches = company_matches(db)
        if matches is None and db.get_bind().dialect.name == "mysql":
            # Replay may have started before creation committed. The binding
            # is immutable, so verify it without reversing company/wallet locks.
            with org._billing_authorization_session(db) as current:
                matches = company_matches(current)
        if matches is None:
            raise ledger.BillingError("首次购买订单与企业归属不一致")
    return debit


def _wallet_subscription_debit_evidence():
    """Correlated proof of the original wallet debit and its exact source parts."""
    parts_total = (select(func.sum(DebitPart.amount_milli))
                   .where(DebitPart.debit_id == Debit.id).correlate(Debit).scalar_subquery())
    invalid_part = (select(DebitPart.id).outerjoin(
        BillingCreditBatch, BillingCreditBatch.id == DebitPart.batch_id,
    ).where(DebitPart.debit_id == Debit.id, or_(
        BillingCreditBatch.id.is_(None), BillingCreditBatch.wallet_id != Debit.wallet_id,
        DebitPart.amount_milli <= 0,
    )).correlate(Debit).exists())
    return and_(
        BillingOrder.channel == "wallet",
        BillingOrder.amount_fen == 0,
        BillingOrder.paid_at.is_not(None),
        BillingOrder.quantity == BillingSubscriptionPeriod.seats,
        BillingSubscriptionPeriod.credit_milli == 5_000_000 * BillingOrder.quantity,
        select(Debit.id).join(BillingWallet, BillingWallet.id == Debit.wallet_id).where(
            Debit.order_no == BillingOrder.order_no,
            Debit.created_at == BillingOrder.paid_at,
            Debit.amount_milli > BillingSubscriptionPeriod.credit_milli,
            Debit.credit_pack_milli == CREDIT_PACK_MILLI,
            Debit.credit_pack_price_fen > 0,
            Debit.pricing_version != "",
            Debit.amount_milli * Debit.credit_pack_price_fen >= Debit.product_price_fen * Debit.credit_pack_milli,
            (Debit.amount_milli - 1) * Debit.credit_pack_price_fen < Debit.product_price_fen * Debit.credit_pack_milli,
            or_(
                and_(BillingOrder.product == "reviewer_month", BillingOrder.enterprise_id.is_(None),
                     BillingOrder.quantity == 1, Debit.product_price_fen == REVIEWER_MONTH_PRICE_FEN,
                     BillingSubscription.owner_type == "user", BillingSubscription.product == "reviewer",
                     BillingWallet.owner_type == "user", BillingWallet.owner_id == BillingOrder.user_id,
                     BillingOrder.user_id == BillingSubscription.owner_id),
                and_(BillingOrder.product.in_({"enterprise_create", "enterprise_renew"}),
                     BillingSubscription.owner_type == "enterprise", BillingSubscription.product == "enterprise",
                     BillingOrder.quantity.between(1, 10000),
                     Debit.product_price_fen == ENTERPRISE_SEAT_MONTH_PRICE_FEN * BillingOrder.quantity,
                     BillingOrder.enterprise_id == BillingSubscription.owner_id,
                     or_(
                         and_(BillingOrder.product == "enterprise_renew",
                              BillingWallet.owner_type == "enterprise",
                              BillingWallet.owner_id == BillingSubscription.owner_id),
                         and_(BillingOrder.product == "enterprise_create",
                              BillingWallet.owner_type == "user", BillingWallet.owner_id == BillingOrder.user_id,
                              select(Enterprise.id).where(
                                  Enterprise.id == BillingOrder.enterprise_id,
                                  Enterprise.paid_order_id == BillingOrder.order_no,
                              ).correlate(BillingOrder).exists()),
                     )),
            ),
            parts_total == Debit.amount_milli, ~invalid_part,
        ).correlate(BillingOrder, BillingSubscription, BillingSubscriptionPeriod).exists(),
    )


def wallet_subscription_evidence():
    """Keep existing paid-only wallet evidence semantics for entitlement reads."""
    return and_(BillingOrder.payment_status == "paid", _wallet_subscription_debit_evidence())


def refunded_wallet_subscription_evidence():
    """Prove a finalized wallet refund without granting any entitlement.

    The enclosing query joins the order, subscription, period, refund and debit.
    Returned batches may have been spent after the refund; their issued amounts
    and original expiry remain the immutable evidence.
    """
    original = aliased(BillingCreditBatch)
    returned = aliased(BillingCreditBatch)
    prefix = literal("wallet-refund:") + BillingRefund.refund_no + literal(":")
    expected_key = prefix + cast(DebitPart.id, String(32))
    # MySQL migrations can give the stored key and CAST result different
    # collations. HEX compares the exact UTF-8 bytes on MySQL and SQLite.
    key_matches = func.hex(returned.grant_key) == func.hex(expected_key)
    invalid_part = (
        select(DebitPart.id)
        .join(original, original.id == DebitPart.batch_id)
        .outerjoin(returned, key_matches)
        .where(DebitPart.debit_id == Debit.id, or_(
            returned.id.is_(None),
            returned.wallet_id != Debit.wallet_id,
            returned.kind != "wallet_refund",
            returned.issued_milli != DebitPart.amount_milli,
            returned.expires_at.is_distinct_from(original.expires_at),
        ))
        .correlate(Debit, BillingRefund)
        .exists()
    )
    known_part = (
        select(DebitPart.id)
        .where(DebitPart.debit_id == Debit.id, key_matches)
        .correlate(Debit, BillingRefund, returned)
        .exists()
    )
    extra_return = (
        select(returned.id)
        .where(func.substr(func.hex(returned.grant_key), 1, func.length(func.hex(prefix))) == func.hex(prefix),
               ~known_part)
        .correlate(Debit, BillingRefund)
        .exists()
    )
    return and_(
        BillingOrder.status == "refunded",
        BillingOrder.payment_status == "refunded",
        Debit.order_no == BillingOrder.order_no,
        BillingRefund.order_no == BillingOrder.order_no,
        BillingRefund.refund_no != "",
        BillingRefund.status == "succeeded",
        BillingRefund.amount_fen == 0,
        BillingRefund.attempt_count == 0,
        BillingRefund.provider_status.is_(None),
        BillingRefund.reviewed_by.is_not(None),
        BillingRefund.reviewed_by > 0,
        BillingRefund.reviewed_by != BillingRefund.requested_by,
        BillingRefund.review_note.is_not(None),
        func.trim(BillingRefund.review_note) != "",
        BillingRefund.completed_at.is_not(None),
        _wallet_subscription_debit_evidence(),
        ~invalid_part,
        ~extra_return,
    )


def subscription_payment_evidence():
    external_payment = select(BillingPaymentEvent.id).where(
        BillingPaymentEvent.order_no == BillingOrder.order_no,
    ).correlate(BillingOrder).exists()
    return or_(and_(BillingOrder.channel != "wallet", external_payment), wallet_subscription_evidence())


def _allocate(db, wallet_id, amount, now):
    parts = []
    batches = (ledger._wallet_credit_batches(db, wallet_id)
               .filter(or_(BillingCreditBatch.expires_at.is_(None), BillingCreditBatch.expires_at > now))
               .order_by(case((BillingCreditBatch.expires_at.is_(None), 1), else_=0),
                         BillingCreditBatch.expires_at, BillingCreditBatch.id)
               .populate_existing().with_for_update().all())
    for batch in batches:
        available = batch.remaining_milli - batch.reserved_milli - batch.refund_reserved_milli
        if (available < 0 or min(batch.issued_milli, batch.reserved_milli, batch.refund_reserved_milli) < 0
                or batch.remaining_milli > batch.issued_milli):
            raise ledger.BillingError("积分批次余额不一致，禁止扣款")
        if available:
            take = min(available, amount)
            parts.append((batch, take))
            amount -= take
        if amount == 0:
            return parts
    raise ledger.InsufficientCredits("可用积分不足，未扣款")


def _purchase_view(order, debit, period):
    return {
        "order_no": order.order_no, "status": order.status, "payment_status": order.payment_status,
        "channel": order.channel, "product": order.product, "quantity": order.quantity,
        "enterprise_id": order.enterprise_id, "amount_fen": order.amount_fen,
        "amount_milli": debit.amount_milli, "pricing_version": debit.pricing_version,
        "starts_at": period.starts_at, "ends_at": period.ends_at, "created_at": order.created_at,
    }


def _request_order(db, user_id, client_request_id, *, refresh=False):
    def locate(session):
        return session.query(BillingOrder.id, BillingOrder.channel).filter_by(
            user_id=user_id, client_request_id=client_request_id,
        ).first()

    request = locate(db)
    if request is None and refresh and db.get_bind().dialect.name == "mysql":
        with org._billing_authorization_session(db) as current:
            request = locate(current)
    if request is None:
        return None
    # Cash refunds lock order before wallet. A conflicting immutable channel
    # decides the result without locking that order from the wallet path.
    if request.channel != "wallet":
        raise ledger.IdempotencyConflict("支付请求编号已用于其他订单")
    # Lock only an existing primary key, so unrelated request keys stay free.
    return (db.query(BillingOrder).filter_by(id=request.id)
            .populate_existing().with_for_update(read=True).first())


def _replay(db, order, wallet, fingerprint):
    if order.channel != "wallet" or order.request_fingerprint != fingerprint:
        raise ledger.IdempotencyConflict("支付请求编号已用于其他订单")
    period = (db.query(BillingSubscriptionPeriod).filter_by(order_no=order.order_no)
              .populate_existing().with_for_update(read=True).first())
    if period is None:
        raise ledger.BillingError("余额订单缺少订阅周期")
    sub = (db.query(BillingSubscription).filter_by(id=period.subscription_id)
           .populate_existing().with_for_update(read=True).one())
    return _purchase_view(order, require_wallet_payment(db, order, sub, period, wallet), period)


def _purchase_locked(db, *, wallet, user_id, product, quantity, enterprise_id, price, now,
                     client_request_id=None, fingerprint=None, renews_period_id=None, enterprise_name=None):
    parts = _allocate(db, wallet.id, price.amount_milli, now)
    order = BillingOrder(
        order_no=checkout._new_order_number(), user_id=user_id, enterprise_id=enterprise_id,
        enterprise_name=enterprise_name, product=product, quantity=quantity, amount_fen=0, channel="wallet", status="paid",
        payment_status="paid", created_at=now, paid_at=now, client_request_id=client_request_id,
        request_fingerprint=fingerprint,
    )
    try:
        with db.begin_nested():
            db.add(order)
            db.flush()
    except IntegrityError:
        existing = _request_order(db, user_id, client_request_id, refresh=True) if client_request_id else None
        if existing is None:
            raise
        return _replay(db, existing, wallet, fingerprint)
    debit = Debit(
        order_no=order.order_no, wallet_id=wallet.id, amount_milli=price.amount_milli,
        pricing_version=price.pricing_version, product_price_fen=price.product_price_fen,
        credit_pack_price_fen=price.credit_pack_price_fen, credit_pack_milli=CREDIT_PACK_MILLI,
        renews_period_id=renews_period_id, created_at=now,
    )
    db.add(debit)
    db.flush()
    for batch, amount in parts:
        batch.remaining_milli -= amount
        db.add(DebitPart(debit_id=debit.id, batch_id=batch.id, amount_milli=amount))
    db.flush()
    entitlement_wallet = wallet
    if product == "enterprise_create":
        company = org.create_enterprise_from_paid_order(
            db, owner_id=user_id, name=enterprise_name, seat_limit=quantity, paid_order_id=order.order_no,
        )
        order.enterprise_id = company.id
        entitlement_wallet = checkout._subscription_wallet(db, "enterprise", company.id)
    period = checkout._new_period(
        db, owner_type=entitlement_wallet.owner_type, owner_id=entitlement_wallet.owner_id,
        product="reviewer" if product == "reviewer_month" else "enterprise",
        order_no=order.order_no, seats=quantity, paid_at=now, locked_wallet=entitlement_wallet,
    )
    activated = checkout.activate_due_period(db, period.id, now=now, locked_wallet=entitlement_wallet)
    if product == "enterprise_create" and not activated:
        raise ledger.BillingError("首次购买企业席位未生效")
    return _purchase_view(order, debit, period)


def purchase(db: Session, *, user_id: int, product: str, quantity: int, enterprise_id: int | None = None,
             client_request_id: str, expected_pricing_version: str, expected_amount_milli: int,
             enterprise_name: str | None = None, now: datetime | None = None) -> dict:
    enterprise_name = _validate_order(product, quantity, enterprise_id, enterprise_name)
    if (not isinstance(client_request_id, str) or not client_request_id.strip() or len(client_request_id) > 80
            or not isinstance(expected_pricing_version, str) or not expected_pricing_version.strip()
            or len(expected_pricing_version) > 64
            or type(expected_amount_milli) is not int or not 0 < expected_amount_milli <= _MAX_DB_INT):
        raise ledger.BillingError("余额购买请求编号或报价无效")
    fingerprint_fields = ["wallet", product, quantity, enterprise_id, expected_pricing_version, expected_amount_milli]
    if enterprise_name is not None:
        fingerprint_fields.append(enterprise_name)
    fingerprint = hashlib.sha256(json.dumps(
        fingerprint_fields, separators=(",", ":"), ensure_ascii=False,
    ).encode()).hexdigest()
    with db.begin_nested():
        if enterprise_id is not None:
            _check_actor(db, user_id, enterprise_id, lock=True)
        wallet = _find_wallet(db, *_owner(user_id, enterprise_id), lock=True)
        if enterprise_id is None:
            _check_actor(db, user_id, None, lock=True)
        if wallet is None:
            raise ledger.InsufficientCredits("积分账户没有可用余额")
        # Only stale snapshots can miss an earlier order for this wallet.
        # New request keys in a current snapshot need no second pooled session.
        stale = ledger._wallet_snapshot_version(db, wallet.id) != wallet.lock_version
        wallet = ledger._lock_wallets(db, [wallet.id])[wallet.id]
        prior = _request_order(db, user_id, client_request_id, refresh=stale)
        if prior is not None:
            return _replay(db, prior, wallet, fingerprint)
        price = _current_price(db, product, quantity, now=now, lock=True)
        if (price.pricing_version, price.amount_milli) != (expected_pricing_version, expected_amount_milli):
            raise checkout.BillingQuoteChanged("会员积分价格已更新，请重新确认")
        observed_at = checkout._naive(now).replace(microsecond=0) if now is not None else checkout._now().replace(microsecond=0)
        return _purchase_locked(
            db, wallet=wallet, user_id=user_id, product=product, quantity=quantity, enterprise_id=enterprise_id,
            price=price, now=observed_at, client_request_id=client_request_id, fingerprint=fingerprint,
            enterprise_name=enterprise_name,
        )


def _last_renewal_attempt(db, row):
    attempt = db.get(RenewalAttempt, row.id)
    if attempt is None:
        return None
    order_status = None
    if attempt.status == "paid":
        order_status = (
            db.query(BillingOrder.status)
            .join(Debit, Debit.order_no == BillingOrder.order_no)
            .join(BillingSubscriptionPeriod, BillingSubscriptionPeriod.order_no == BillingOrder.order_no)
            .join(BillingSubscription, BillingSubscription.id == BillingSubscriptionPeriod.subscription_id)
            .outerjoin(BillingRefund, BillingRefund.order_no == BillingOrder.order_no)
            .filter(
                BillingOrder.order_no == attempt.order_no, BillingOrder.paid_at == attempt.attempted_at,
                BillingOrder.user_id == row.actor_user_id, Debit.wallet_id == row.wallet_id,
                Debit.renews_period_id == attempt.prior_period_id,
                or_(
                    and_(BillingOrder.status == "paid", wallet_subscription_evidence()),
                    refunded_wallet_subscription_evidence(),
                ),
            ).scalar()
        )
    return {"status": attempt.status, "at": attempt.attempted_at,
            "order_no": attempt.order_no if order_status else None, "order_status": order_status}


def _renewal_view(db, row):
    if row is None:
        return {"enabled": False, "quantity": None, "max_amount_milli": None, "last_attempt": None}
    return {
        "enabled": bool(row.active), "quantity": row.quantity, "max_amount_milli": row.max_amount_milli,
        "authorized_at": row.authorized_at, "authorized_by": row.actor_user_id,
        "revoked_by": row.revoked_by, "revoked_at": row.revoked_at,
        "last_attempt": _last_renewal_attempt(db, row) if row.active else None,
    }


def get_auto_renewal(db: Session, *, user_id: int, enterprise_id: int | None = None) -> dict:
    if enterprise_id is not None:
        # Take the same company-first authorization locks as membership writers,
        # using shared locks for reads and avoiding any order or refund locks.
        _check_actor(db, user_id, enterprise_id, lock=True, shared_lock=True)
    with org._billing_authorization_session(db) as current:
        if enterprise_id is None:
            _check_actor(current, user_id, None)
        wallet = _find_wallet(current, *_owner(user_id, enterprise_id))
        row = current.query(Renewal).filter_by(wallet_id=wallet.id).first() if wallet else None
        return _renewal_view(current, row)


def _record_renewal_event(db, row, actor_id, action, now):
    db.add(AuditLog(
        actor_id=actor_id, action=f"billing.wallet_renewal.{action}", target_type="billing_wallet",
        target_id=str(row.wallet_id), create_time=now,
        detail=json.dumps({"quantity": row.quantity, "max_amount_milli": row.max_amount_milli}),
    ))


def set_auto_renewal(db: Session, *, user_id: int, enterprise_id: int | None = None, enabled: bool,
                     quantity: int | None = None, max_amount_milli: int | None = None,
                     now: datetime | None = None) -> dict:
    if type(enabled) is not bool:
        raise ledger.BillingError("自动续费状态无效")
    if enabled:
        product = "reviewer_month" if enterprise_id is None else "enterprise_renew"
        _validate_order(product, quantity, enterprise_id)
        if type(max_amount_milli) is not int or not 0 < max_amount_milli <= _MAX_DB_INT:
            raise ledger.BillingError("自动续费需明确授权每期积分上限")
    if enterprise_id is not None:
        _check_actor(db, user_id, enterprise_id, lock=True)
    wallet = _find_wallet(db, *_owner(user_id, enterprise_id), lock=True)
    if enterprise_id is None:
        _check_actor(db, user_id, None, lock=True)
    if wallet is None:
        if enabled:
            raise ledger.BillingError("建立积分账户后才可授权续费")
        return _renewal_view(db, None)
    row = db.query(Renewal).filter_by(wallet_id=wallet.id).populate_existing().with_for_update().first()
    observed_at = checkout._naive(now) if now is not None else checkout._now()
    if row and (not enabled or (row.active, row.actor_user_id, row.quantity, row.max_amount_milli)
                != (1, user_id, quantity, max_amount_milli)):
        attempt = db.get(RenewalAttempt, row.id, populate_existing=True, with_for_update=True)
        if attempt is not None:
            db.delete(attempt)
    if not enabled:
        if row and row.active:
            row.active, row.revoked_by, row.revoked_at = 0, user_id, observed_at
            _record_renewal_event(db, row, user_id, "revoked", observed_at)
    else:
        if row is None:
            row = Renewal(wallet_id=wallet.id)
            db.add(row)
        row.active, row.actor_user_id = 1, user_id
        row.quantity, row.max_amount_milli = quantity, max_amount_milli
        row.authorized_at, row.revoked_by, row.revoked_at = observed_at, None, None
        _record_renewal_event(db, row, user_id, "authorized", observed_at)
    db.flush()
    return _renewal_view(db, row)


def _record_renewal_attempt(db, row, prior_period_id, status, at, order_no=None):
    attempt = db.get(RenewalAttempt, row.id, populate_existing=True, with_for_update=True)
    if attempt is None:
        attempt = RenewalAttempt(authorization_id=row.id)
        db.add(attempt)
    elif status != "paid" and attempt.attempted_at > at:
        # Overlapping schedulers can acquire the wallet lock out of tick order.
        return
    attempt.prior_period_id = prior_period_id
    attempt.status = status
    attempt.attempted_at = at
    attempt.order_no = order_no


def due_auto_renewal_ids(db: Session, *, now: datetime | None = None, limit: int = 100) -> list[int]:
    if type(limit) is not int or not 1 <= limit <= 1000:
        raise ledger.BillingError("续费处理数量无效")
    at = checkout._naive(now) if now is not None else checkout._now()
    rows = (db.query(Renewal.id).join(BillingWallet, BillingWallet.id == Renewal.wallet_id)
            .join(BillingSubscription, and_(
                BillingSubscription.owner_type == BillingWallet.owner_type,
                BillingSubscription.owner_id == BillingWallet.owner_id,
                or_(
                    and_(BillingWallet.owner_type == "user", BillingSubscription.product == "reviewer"),
                    and_(BillingWallet.owner_type == "enterprise", BillingSubscription.product == "enterprise"),
                ),
            )).filter(Renewal.active == 1, BillingSubscription.last_end_at <= at,
                      BillingSubscription.last_end_at > at - _GRACE)
            .order_by(Renewal.last_checked_at, BillingSubscription.last_end_at, Renewal.id)
            .limit(limit).all())
    return [row.id for row in rows]


def process_auto_renewal(db: Session, *, authorization_id: int, now: datetime | None = None) -> dict:
    """Charge one due paid cycle if still authorized and fully funded."""
    scope = (db.query(BillingWallet.id, BillingWallet.owner_type, BillingWallet.owner_id)
             .join(Renewal, Renewal.wallet_id == BillingWallet.id)
             .filter(Renewal.id == authorization_id).first())
    if scope is None:
        return {"status": "disabled"}
    enterprise_id = int(scope.owner_id) if scope.owner_type == "enterprise" else None
    product = "reviewer_month" if enterprise_id is None else "enterprise_renew"
    with db.begin_nested():
        if enterprise_id is not None:
            org._company(db, enterprise_id, lock=True)
        wallet = ledger._lock_wallets(db, [scope.id])[scope.id]
        auth = (db.query(Renewal).filter_by(id=authorization_id, wallet_id=wallet.id)
                .populate_existing().with_for_update().first())
        if auth is None or not auth.active:
            return {"status": "disabled"}
        at = (checkout._naive(now) if now is not None else checkout._now()).replace(microsecond=0)
        user_id = auth.actor_user_id
        try:
            if enterprise_id is None and user_id != wallet.owner_id:
                raise ForbiddenError("自动续费授权人与个人钱包不匹配")
            _check_actor(db, user_id, enterprise_id, lock=True)
        except (ForbiddenError, NotFoundError):
            auth.active, auth.revoked_by, auth.revoked_at = 0, None, at
            _record_renewal_event(db, auth, None, "authority_lost", at)
            return {"status": "authority_lost"}
        subscription = (db.query(BillingSubscription).filter_by(
            owner_type=wallet.owner_type, owner_id=wallet.owner_id,
            product="reviewer" if enterprise_id is None else "enterprise",
        ).populate_existing().with_for_update().first())
        if subscription is None:
            return {"status": "no_paid_period"}
        if at < subscription.last_end_at:
            return {"status": "not_due"}
        if at >= subscription.last_end_at + _GRACE:
            return {"status": "grace_expired"}
        # Previously unfunded accounts should not starve other due accounts
        # when the scheduler only processes a bounded batch per tick.
        auth.last_checked_at = at
        with org._billing_authorization_session(db) as current:
            prior_period_id = (current.query(BillingSubscriptionPeriod.id)
                               .join(BillingSubscription, BillingSubscription.id == BillingSubscriptionPeriod.subscription_id)
                               .join(BillingOrder, BillingOrder.order_no == BillingSubscriptionPeriod.order_no)
                               .filter(BillingSubscriptionPeriod.subscription_id == subscription.id,
                                       BillingSubscriptionPeriod.ends_at == subscription.last_end_at,
                                       BillingSubscriptionPeriod.granted_at.is_not(None),
                                       BillingOrder.status == "paid", subscription_payment_evidence(),
                                       ~BillingOrder.order_no.in_(checkout._pending_refund_orders(current)))
                               .scalar())
            prior_debit_id = (current.query(Debit.id).filter_by(renews_period_id=prior_period_id).scalar()
                              if prior_period_id is not None else None)
        if prior_period_id is None:
            return {"status": "no_paid_period"}
        if prior_debit_id is not None:
            # An approved refund may rewind the timeline to this predecessor.
            # The prior consent already charged this cycle once.
            return {"status": "renewal_already_processed"}
        _validate_order(product, auth.quantity, enterprise_id)
        price = _current_price(db, product, auth.quantity, now=now, lock=True)
        if price.amount_milli > auth.max_amount_milli:
            _record_renewal_attempt(db, auth, prior_period_id, "price_limit", at)
            return {"status": "price_limit"}
        try:
            result = _purchase_locked(
                db, wallet=wallet, user_id=user_id, product=product, quantity=auth.quantity,
                enterprise_id=enterprise_id, price=price, now=at, renews_period_id=prior_period_id,
            )
        except ledger.InsufficientCredits:
            _record_renewal_attempt(db, auth, prior_period_id, "insufficient_balance", at)
            return {"status": "insufficient_balance"}
        _record_renewal_attempt(db, auth, prior_period_id, "paid", at, result["order_no"])
        return result
