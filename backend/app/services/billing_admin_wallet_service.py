"""Issue noncash wallet credits with a transactional administrative receipt."""

import hashlib
import json

from sqlalchemy.dialects.mysql import insert as mysql_insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models.audit_log import AuditLog
from app.models.billing_ledger import BillingCreditBatch, BillingWallet
from app.models.enterprise_org import Enterprise
from app.models.user import User
from app.services import billing_ledger_service as ledger
from app.services import rbac_service

_SOURCE = "admin_topup"
_ACTION = "billing.wallet.top_up"


def _topup_wallet(db: Session, owner_type: str, owner_id: int) -> BillingWallet:
    query = db.query(BillingWallet).filter_by(owner_type=owner_type, owner_id=owner_id)
    wallet = query.first()
    if wallet is not None:
        return wallet
    if db.get_bind().dialect.name != "mysql":
        return ledger.get_or_create_wallet(db, owner_type, owner_id)
    # Serialize the first write even when another transaction created the wallet
    # after this request's MySQL snapshot. Preserve an existing wallet version.
    insert_wallet = mysql_insert(BillingWallet).values(owner_type=owner_type, owner_id=owner_id)
    db.execute(insert_wallet.on_duplicate_key_update(lock_version=BillingWallet.lock_version))
    return query.populate_existing().with_for_update().one()


def _audit_for_replay(db: Session, batch_id: int) -> AuditLog | None:
    def read(session: Session) -> AuditLog | None:
        return session.query(AuditLog).filter_by(
            action=_ACTION, target_type="billing_credit_batch", target_id=str(batch_id),
        ).one_or_none()

    audit = read(db)
    if audit is not None or db.get_bind().dialect.name != "mysql":
        return audit

    # A duplicate insert establishes that the unique batch has committed.
    # Its audit committed with it. Read that receipt without locking the entire
    # action range when the request's original RR snapshot cannot see it.
    bind = db.get_bind()
    with Session(bind=getattr(bind, "engine", bind), autoflush=False) as current:
        return read(current)


def top_up(
    db: Session, *, actor_id: int, owner_type: str, owner_id: int, amount_milli: int,
    reason: str, client_request_id: str,
) -> dict:
    """Issue a batch and its audit record. The caller owns commit and rollback."""
    actor = db.get(User, actor_id) if type(actor_id) is int and 1 <= actor_id <= ledger._MAX_DB_INTEGER else None
    if actor is None or actor.status != 1 or not rbac_service.is_super_admin_user(db, actor_id):
        raise ledger.BillingError("只有平台最高管理员可以人工发放积分")
    if (not isinstance(owner_type, str) or owner_type not in {"user", "enterprise"}
            or type(owner_id) is not int or not 1 <= owner_id <= ledger._MAX_DB_INTEGER
            or type(amount_milli) is not int or not 1 <= amount_milli <= ledger._MAX_DB_INTEGER
            or not isinstance(reason, str) or not 1 <= len(reason.strip()) <= 500
            or not isinstance(client_request_id, str) or not 1 <= len(client_request_id.strip()) <= 80):
        raise ledger.BillingError("人工发放积分参数无效")
    reason = reason.strip()
    digest = hashlib.sha256(client_request_id.strip().encode("utf-8")).hexdigest()
    grant_key = f"{_SOURCE}:{digest}"
    details = {
        "source": _SOURCE, "owner_type": owner_type, "owner_id": owner_id,
        "amount_milli": amount_milli, "reason": reason,
    }

    if owner_type == "enterprise":
        company = (db.query(Enterprise).filter_by(id=owner_id)
                   .populate_existing().with_for_update().one_or_none())
        if company is None or company.status != "active":
            raise ledger.BillingError("目标企业不可用")
    else:
        user = db.get(User, owner_id)
        if user is None or user.status != 1:
            raise ledger.BillingError("目标账号不可用")

    wallet = _topup_wallet(db, owner_type, owner_id)
    ledger._lock_wallets(db, [wallet.id])
    if owner_type == "user":
        user = (db.query(User).filter_by(id=owner_id).populate_existing()
                .with_for_update(read=True).one_or_none())
        if user is None or user.status != 1:
            raise ledger.BillingError("目标账号不可用")

    query = db.query(BillingCreditBatch).filter_by(grant_key=grant_key)
    batch = query.first()
    replayed = batch is not None
    if batch is None:
        try:
            with db.begin_nested():
                batch = ledger.grant(db, wallet_id=wallet.id, grant_key=grant_key,
                                     kind=_SOURCE, amount_milli=amount_milli)
        except IntegrityError:
            batch = query.populate_existing().with_for_update(read=True).one_or_none()
            if batch is None:
                raise
            replayed = True

    if (batch.wallet_id, batch.kind, batch.issued_milli, batch.expires_at) != (
        wallet.id, _SOURCE, amount_milli, None,
    ):
        raise ledger.IdempotencyConflict("人工发放请求编号已经用于其他积分操作")

    if replayed:
        audit = _audit_for_replay(db, int(batch.id))
        try:
            original = json.loads(audit.detail or "") if audit is not None else None
        except ValueError:
            original = None
        if audit is None or not isinstance(original, dict):
            raise ledger.BillingError("人工发放批次缺少原始审计记录，请核对账本")
        if audit.actor_id != actor_id or original != details:
            raise ledger.IdempotencyConflict("人工发放请求编号已经用于其他积分操作")
    else:
        db.add(AuditLog(
            actor_id=actor_id, actor_name=actor.username, action=_ACTION,
            target_type="billing_credit_batch", target_id=str(batch.id),
            detail=json.dumps(details, ensure_ascii=False, separators=(",", ":")),
            status="success",
        ))
        db.flush()
        db.refresh(batch)

    return {
        **details, "batch_id": int(batch.id), "wallet_id": int(wallet.id),
        "issued_at": batch.created_at, "replayed": replayed,
    }
