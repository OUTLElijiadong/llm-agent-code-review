"""Admin-only free membership grants and token-based platform sponsorship."""

from __future__ import annotations

import secrets
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from sqlalchemy.orm import Session

from app.models.billing_admin_entitlement import (
    BillingAdminEntitlementEvent,
    BillingAdminEntitlementGrant,
    BillingGiftTokenAttempt,
    BillingTokenQuotaUsage,
)
from app.models.enterprise_org import Enterprise, EnterpriseMember
from app.models.billing_ledger import BillingReservation
from app.models.user import User
from app.services import billing_ledger_service as ledger
from app.services import enterprise_org_service as org
from app.services import platform_model_cost_service
from app.services import rbac_service

_SHANGHAI = ZoneInfo("Asia/Shanghai")
_CNY_MICROS_PER_MILLION_TOKENS = 1_000_000


def _now(now: datetime | None = None) -> datetime:
    value = now or datetime.now(timezone.utc)
    if value.tzinfo is not None:
        value = value.astimezone(timezone.utc).replace(tzinfo=None)
    return value


def _month_bounds(now: datetime) -> tuple[datetime, datetime]:
    local = now.replace(tzinfo=timezone.utc).astimezone(_SHANGHAI)
    first = local.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    if first.month == 12:
        next_month = first.replace(year=first.year + 1, month=1)
    else:
        next_month = first.replace(month=first.month + 1)
    return (first.astimezone(timezone.utc).replace(tzinfo=None),
            next_month.astimezone(timezone.utc).replace(tzinfo=None))


def _require_platform_admin(db: Session, actor_id: int) -> None:
    if not rbac_service.is_super_admin_user(db, actor_id):
        raise ledger.BillingError("只有平台最高管理员可以赠予会员或企业套餐")


def _effective_grants(db: Session, scope_type: str, scope_id: int, *, now: datetime,
                      lock: bool = False):
    query = db.query(BillingAdminEntitlementGrant).filter(
        BillingAdminEntitlementGrant.scope_type == scope_type,
        BillingAdminEntitlementGrant.scope_id == scope_id,
        BillingAdminEntitlementGrant.status == "active",
        BillingAdminEntitlementGrant.starts_at <= now,
        BillingAdminEntitlementGrant.ends_at > now,
    ).order_by(BillingAdminEntitlementGrant.id)
    if lock:
        query = query.populate_existing().with_for_update()
    return query.all()


def effective_token_cap(db: Session, scope_type: str, scope_id: int, *, now: datetime | None = None) -> int:
    at = _now(now)
    return max((int(row.monthly_token_cap) for row in _effective_grants(db, scope_type, scope_id, now=at)),
               default=0)


def effective_enterprise_seats(db: Session, enterprise_id: int, *, now: datetime | None = None) -> int:
    at = _now(now)
    return max((int(row.seats or 0) for row in _effective_grants(db, "enterprise", enterprise_id, now=at)
                if row.product == "enterprise"), default=0)


def _active_owner_companies(db: Session, user_id: int, *, lock: bool = False):
    query = db.query(Enterprise).filter(Enterprise.owner_id == user_id, Enterprise.status == "active")
    if lock:
        query = query.populate_existing().with_for_update()
    return query.order_by(Enterprise.id).all()


def grant_entitlement(db: Session, *, actor_id: int, target_user_id: int, product: str,
                      duration_days: int, monthly_token_cap: int, reason: str,
                      seats: int | None = None, enterprise_id: int | None = None,
                      enterprise_name: str | None = None, now: datetime | None = None):
    _require_platform_admin(db, actor_id)
    at = _now(now)
    if (type(target_user_id) is not int or target_user_id <= 0
            or product not in {"reviewer", "enterprise"}
            or type(duration_days) is not int or not 1 <= duration_days <= 3650
            or type(monthly_token_cap) is not int or not 1 <= monthly_token_cap <= 2**63 - 1
            or not isinstance(reason, str) or not reason.strip() or len(reason.strip()) > 500):
        raise ledger.BillingError("赠予权益参数无效")
    target = db.query(User).filter_by(id=target_user_id).first()
    if target is None or target.status != 1:
        raise ledger.BillingError("目标账号不可用")

    grant = None
    if product == "reviewer":
        if any(value is not None for value in (seats, enterprise_id, enterprise_name)):
            raise ledger.BillingError("个人审查员赠予不能包含企业席位或企业")
        wallet = ledger.get_or_create_wallet(db, "user", target_user_id)
        ledger._lock_wallets(db, [wallet.id])
        (db.query(BillingAdminEntitlementGrant).filter_by(scope_type="user", scope_id=target_user_id)
         .order_by(BillingAdminEntitlementGrant.id).populate_existing().with_for_update().all())
        target = (db.query(User).filter_by(id=target_user_id).populate_existing()
                  .with_for_update().one_or_none())
        if target is None or target.status != 1:
            raise ledger.BillingError("目标账号不可用")
        grant = BillingAdminEntitlementGrant(
            grant_key=secrets.token_hex(24), target_user_id=target_user_id, product="reviewer",
            scope_type="user", scope_id=target_user_id, enterprise_id=None, enterprise_name=None,
            monthly_token_cap=monthly_token_cap, seats=None, starts_at=at,
            ends_at=at + timedelta(days=duration_days), status="active", granted_by=actor_id,
            reason=reason.strip(), created_at=at,
        )
        db.add(grant)
        db.flush()
        db.add(BillingAdminEntitlementEvent(grant_id=grant.id, actor_id=actor_id,
                                            target_user_id=target_user_id, action="grant",
                                            reason=reason.strip(), created_at=at))
        from app.services import billing_entitlement_service

        billing_entitlement_service.sync_reviewer_role(db, target_user_id, now=at)
        _initialize_month_quota_for_grant(
            db, scope_type="user", scope_id=target_user_id, user_id=target_user_id,
            enterprise_id=None, now=at,
        )
        db.flush()
        return grant

    if type(seats) is not int or not 1 <= seats <= 10000:
        raise ledger.BillingError("企业席位必须为 1 至 10000 的整数")
    if enterprise_id is not None and (type(enterprise_id) is not int or enterprise_id <= 0):
        raise ledger.BillingError("企业标识无效")

    company = None
    if enterprise_id is not None:
        company = (db.query(Enterprise).filter_by(id=enterprise_id, owner_id=target_user_id, status="active")
                   .populate_existing().with_for_update().one_or_none())
        if company is None:
            raise ledger.BillingError("只能给目标账号拥有的有效企业开通套餐")
        if enterprise_name and enterprise_name.strip() != company.name:
            raise ledger.BillingError("所选企业名称与服务端记录不一致")
    elif not enterprise_name or not enterprise_name.strip() or len(enterprise_name.strip()) > 120:
        raise ledger.BillingError("新企业套餐必须填写企业名称")

    target = (db.query(User).filter_by(id=target_user_id).populate_existing()
              .with_for_update().one_or_none())
    if target is None or target.status != 1:
        raise ledger.BillingError("目标账号不可用")
    grant = BillingAdminEntitlementGrant(
        grant_key=secrets.token_hex(24), target_user_id=target_user_id, product="enterprise",
        scope_type="enterprise", scope_id=0, enterprise_id=0,
        enterprise_name=(company.name if company else enterprise_name.strip()),
        monthly_token_cap=monthly_token_cap, seats=seats, starts_at=at,
        ends_at=at + timedelta(days=duration_days), status="active", granted_by=actor_id,
        reason=reason.strip(), created_at=at,
    )
    db.add(grant)
    db.flush()
    if company is None:
        company = Enterprise(
            name=enterprise_name.strip(), owner_id=target_user_id, seat_limit=seats,
            status="active", billing_suspended=False, paid_order_id=None,
            created_by_admin_grant_id=grant.id,
        )
        db.add(company)
        db.flush()
        db.add(EnterpriseMember(enterprise_id=company.id, user_id=target_user_id,
                                role="owner", status="active"))
        org._event(db, company.id, actor_id, "enterprise_created_by_admin_grant",
                   detail={"grant_id": grant.id, "target_user_id": target_user_id})
    else:
        org.apply_subscription_seats(db, enterprise_id=int(company.id),
                                     seat_limit=max(int(company.seat_limit), seats), actor_id=actor_id)
        company.billing_suspended = False
    grant.scope_id = int(company.id)
    grant.enterprise_id = int(company.id)
    grant.enterprise_name = company.name
    if type(grant.scope_id) is not int or grant.scope_id <= 0:
        raise ledger.BillingError("赠予企业绑定失败")
    wallet = ledger.get_or_create_wallet(db, "enterprise", int(company.id))
    ledger._lock_wallets(db, [wallet.id])
    _initialize_month_quota_for_grant(
        db, scope_type="enterprise", scope_id=int(company.id), user_id=target_user_id,
        enterprise_id=int(company.id), now=at,
    )
    db.add(BillingAdminEntitlementEvent(grant_id=grant.id, actor_id=actor_id,
                                        target_user_id=target_user_id, action="grant",
                                        reason=reason.strip(), created_at=at))
    db.flush()
    return grant


def revoke_entitlement(db: Session, *, actor_id: int, grant_id: int, reason: str,
                       now: datetime | None = None):
    _require_platform_admin(db, actor_id)
    at = _now(now)
    if type(grant_id) is not int or grant_id <= 0 or not isinstance(reason, str) or not reason.strip() \
            or len(reason.strip()) > 500:
        raise ledger.BillingError("撤销参数无效")
    row = db.query(BillingAdminEntitlementGrant).filter_by(id=grant_id).first()
    if row is None:
        raise ledger.BillingError("赠予记录不存在")
    if row.scope_type == "enterprise":
        company = db.query(Enterprise).filter_by(id=row.scope_id).populate_existing().with_for_update().one_or_none()
        if company is None:
            raise ledger.BillingError("赠予记录对应企业不存在")
        wallet = ledger.get_or_create_wallet(db, "enterprise", int(row.scope_id))
    else:
        wallet = ledger.get_or_create_wallet(db, "user", int(row.scope_id))
    ledger._lock_wallets(db, [wallet.id])
    row = (db.query(BillingAdminEntitlementGrant).filter_by(id=grant_id)
           .populate_existing().with_for_update().one())
    if row.status == "revoked":
        return row
    row.status = "revoked"
    row.revoked_by = actor_id
    row.revoked_at = at
    row.revoke_reason = reason.strip()
    db.add(BillingAdminEntitlementEvent(grant_id=row.id, actor_id=actor_id,
                                        target_user_id=row.target_user_id, action="revoke",
                                        reason=reason.strip(), created_at=at))
    if row.product == "reviewer":
        from app.services import billing_entitlement_service

        billing_entitlement_service.sync_reviewer_role(db, row.target_user_id, now=at)
    db.flush()
    return row


def list_grants(db: Session, *, limit: int = 100):
    rows = (db.query(BillingAdminEntitlementGrant).order_by(BillingAdminEntitlementGrant.id.desc())
            .limit(max(1, min(limit, 200))).all())
    user_ids = sorted({int(row.target_user_id) for row in rows} | {int(row.granted_by) for row in rows})
    users = {int(user.id): user for user in db.query(User).filter(User.id.in_(user_ids)).all()} if user_ids else {}
    enterprise_ids = sorted({int(row.enterprise_id) for row in rows if row.enterprise_id})
    companies = {int(row.id): row for row in db.query(Enterprise).filter(Enterprise.id.in_(enterprise_ids)).all()} \
        if enterprise_ids else {}
    now = _now()
    return [{
        "id": int(row.id), "target_user_id": int(row.target_user_id),
        "target_username": getattr(users.get(int(row.target_user_id)), "username", None),
        "product": row.product, "scope_type": row.scope_type, "scope_id": int(row.scope_id),
        "enterprise_id": row.enterprise_id,
        "enterprise_name": (companies.get(int(row.enterprise_id)).name if row.enterprise_id in companies
                             else row.enterprise_name),
        "monthly_token_cap": int(row.monthly_token_cap), "seats": row.seats,
        "starts_at": row.starts_at, "ends_at": row.ends_at, "status": row.status,
        "effective": row.status == "active" and row.starts_at <= now < row.ends_at,
        "granted_by": int(row.granted_by),
        "granted_by_username": getattr(users.get(int(row.granted_by)), "username", None),
        "reason": row.reason, "created_at": row.created_at,
        "revoked_at": row.revoked_at, "revoke_reason": row.revoke_reason,
    } for row in rows]


def owned_enterprises(db: Session, user_id: int):
    rows = _active_owner_companies(db, user_id)
    return [{"id": int(row.id), "name": row.name, "seat_limit": int(row.seat_limit)} for row in rows]


def _month_usage(db: Session, scope_type: str, scope_id: int, month_start: datetime,
                 month_end: datetime) -> BillingTokenQuotaUsage:
    row = (db.query(BillingTokenQuotaUsage).filter_by(
        scope_type=scope_type, scope_id=scope_id, month_start=month_start,
    ).populate_existing().with_for_update().one_or_none())
    if row is None:
        row = BillingTokenQuotaUsage(scope_type=scope_type, scope_id=scope_id,
                                     month_start=month_start, month_end=month_end,
                                     cap_tokens=0, used_tokens=0, reserved_tokens=0,
                                     created_at=_now())
        db.add(row)
        db.flush()
    return row


def _initialize_month_quota_for_grant(db: Session, *, scope_type: str, scope_id: int,
                                       user_id: int | None, enterprise_id: int | None,
                                       now: datetime) -> BillingTokenQuotaUsage:
    """Seed the first grant with this month's settled use and conservatively hold in-flight calls."""
    month_start, month_end = _month_bounds(now)
    existing = (db.query(BillingTokenQuotaUsage).filter_by(
        scope_type=scope_type, scope_id=scope_id, month_start=month_start,
    ).populate_existing().with_for_update().one_or_none())
    if existing is not None:
        existing.cap_tokens = max(int(existing.cap_tokens), effective_token_cap(db, scope_type, scope_id, now=now))
        return existing

    query = db.query(BillingReservation).filter(
        BillingReservation.billable_kind == "model",
        BillingReservation.provider_identity_version == "deepseek-official-v1",
        BillingReservation.provider_name == "deepseek",
        BillingReservation.provider_endpoint_host == "api.deepseek.com",
        BillingReservation.credential_source.in_({"system", "global"}),
        BillingReservation.created_at >= month_start,
        BillingReservation.created_at < month_end,
        BillingReservation.status.in_({"settled", "reserved", "unknown"}),
    )
    if scope_type == "user":
        query = query.filter(BillingReservation.user_id == scope_id, BillingReservation.enterprise_id.is_(None))
    else:
        query = query.filter(BillingReservation.enterprise_id == scope_id)
    rows = query.order_by(BillingReservation.id).populate_existing().with_for_update().all()
    used_tokens = 0
    reserved_tokens = 0
    for reservation in rows:
        if reservation.status == "settled":
            if reservation.input_tokens is None or reservation.output_tokens is None:
                raise ledger.BillingError("本月存在缺少 Token 明细的已结算模型调用，暂不能赠予 Token")
            used_tokens += int(reservation.input_tokens) + int(reservation.output_tokens)
            continue
        if reservation.requested_input_tokens is None or reservation.requested_output_tokens is None:
            raise ledger.BillingError("本月存在缺少 Token 上界的进行中模型调用，暂不能赠予 Token")
        if reservation.token_quota_scope_type is not None:
            raise ledger.BillingError("本月模型调用已绑定其他 Token 额度，暂不能重复初始化")
        hold = int(reservation.requested_input_tokens) + int(reservation.requested_output_tokens)
        reservation.token_quota_scope_type = scope_type
        reservation.token_quota_scope_id = scope_id
        reservation.token_quota_month_start = month_start
        reservation.token_quota_reserved_tokens = hold
        reserved_tokens += hold

    usage = BillingTokenQuotaUsage(
        scope_type=scope_type, scope_id=scope_id, month_start=month_start, month_end=month_end,
        cap_tokens=effective_token_cap(db, scope_type, scope_id, now=now),
        used_tokens=used_tokens, reserved_tokens=reserved_tokens, created_at=now,
    )
    db.add(usage)
    db.flush()
    return usage


def settle_token_quota_reservation(db: Session, reservation: BillingReservation, *,
                                   input_tokens: int, output_tokens: int) -> None:
    if reservation.token_quota_scope_type is None:
        return
    row = (db.query(BillingTokenQuotaUsage).filter_by(
        scope_type=reservation.token_quota_scope_type,
        scope_id=reservation.token_quota_scope_id,
        month_start=reservation.token_quota_month_start,
    ).populate_existing().with_for_update().one_or_none())
    held = int(reservation.token_quota_reserved_tokens or 0)
    if row is None or int(row.reserved_tokens) < held:
        raise ledger.BillingError("月度 Token 额度预占账本不一致")
    row.reserved_tokens -= held
    row.used_tokens += input_tokens + output_tokens
    reservation.token_quota_reserved_tokens = 0
    db.flush()


def release_token_quota_reservation(db: Session, reservation: BillingReservation) -> None:
    if reservation.token_quota_scope_type is None:
        return
    row = (db.query(BillingTokenQuotaUsage).filter_by(
        scope_type=reservation.token_quota_scope_type,
        scope_id=reservation.token_quota_scope_id,
        month_start=reservation.token_quota_month_start,
    ).populate_existing().with_for_update().one_or_none())
    held = int(reservation.token_quota_reserved_tokens or 0)
    if row is None or int(row.reserved_tokens) < held:
        raise ledger.BillingError("月度 Token 额度预占账本不一致，不能释放")
    row.reserved_tokens -= held
    reservation.token_quota_reserved_tokens = 0
    db.flush()


def _gifted_tokens_cost_bound(token_count: int, max_input: int, max_output: int,
                              input_rate: int, output_rate: int) -> int:
    candidates = {0, max_input, min(max_input, token_count), max(0, min(max_input, token_count - max_output))}
    for value in tuple(candidates):
        candidates.update({max(0, value - 1), min(max_input, value + 1)})
    costs = []
    for input_tokens in candidates:
        output_tokens = min(max_output, max(0, token_count - min(input_tokens, token_count)))
        costs.append(platform_model_cost_service.quote_cost(
            min(input_tokens, token_count), output_tokens, input_rate, output_rate,
        ))
    return max(costs, default=0)


def _discounted_max_tokens(reserved_tokens: int, max_input: int, max_output: int,
                           rates: tuple, gross_max_milli: int) -> int:
    from app.services import billing_ledger_service

    candidates = {0, max_input, min(max_input, reserved_tokens),
                  max(0, min(max_input, reserved_tokens - max_output))}
    for value in tuple(candidates):
        candidates.update({max(0, value - 1), min(max_input, value + 1)})
    return max((billing_ledger_service._quote_with_rates(
        rates,
        input_tokens - min(input_tokens, reserved_tokens),
        max_output - min(max_output, max(0, reserved_tokens - min(input_tokens, reserved_tokens))),
    ) for input_tokens in candidates), default=0)


def reserve_gift_tokens(db: Session, *, request_key: str, user_id: int | None,
                        enterprise_id: int | None, model_name: str, provider_identity,
                        max_input_tokens: int, max_output_tokens: int, rates: tuple,
                        gross_max_milli: int, now: datetime) -> dict:
    """Reserve full monthly Token use and sponsor only the remaining eligible allowance."""
    result = {"billable_max_milli": gross_max_milli, "scope_type": None, "scope_id": None,
              "month_start": None, "reserved_tokens": 0}
    if type(max_input_tokens) is not int or type(max_output_tokens) is not int \
            or max_input_tokens < 0 or max_output_tokens < 0:
        return result
    scope_type, scope_id = (("enterprise", int(enterprise_id)) if enterprise_id is not None
                            else ("user", int(user_id or 0)))
    if scope_id <= 0:
        return result
    pricing = platform_model_cost_service.gift_cost_snapshot(model_name, provider_identity)
    if pricing is None:
        return result
    product = "enterprise" if scope_type == "enterprise" else "reviewer"
    grants = [row for row in _effective_grants(db, scope_type, scope_id, now=now, lock=True)
              if row.product == product]
    month_start, month_end = _month_bounds(now)
    usage = (db.query(BillingTokenQuotaUsage).filter_by(
        scope_type=scope_type, scope_id=scope_id, month_start=month_start,
    ).populate_existing().with_for_update().one_or_none())
    if not grants and usage is None:
        return result
    if usage is None:
        usage = _month_usage(db, scope_type, scope_id, month_start, month_end)
    if grants:
        cap_tokens = max(int(row.monthly_token_cap) for row in grants)
        usage.cap_tokens = max(int(usage.cap_tokens), cap_tokens)
        available = max(0, cap_tokens - int(usage.used_tokens) - int(usage.reserved_tokens))
        sponsored_tokens = min(available, max_input_tokens + max_output_tokens)
    else:
        sponsored_tokens = 0
    held_tokens = max_input_tokens + max_output_tokens
    usage.reserved_tokens += held_tokens
    result.update({"scope_type": scope_type, "scope_id": scope_id, "month_start": month_start,
                   "reserved_tokens": held_tokens})
    if sponsored_tokens <= 0:
        db.flush()
        return result

    from app.services import billing_ledger_service

    if billing_ledger_service._quote_with_rates(rates, max_input_tokens, max_output_tokens) != gross_max_milli:
        raise ledger.BillingError("赠予 Token 的计费费率与预占快照不一致")
    billable_max = _discounted_max_tokens(
        sponsored_tokens, max_input_tokens, max_output_tokens, rates, gross_max_milli,
    )
    cost_hold = _gifted_tokens_cost_bound(
        sponsored_tokens, max_input_tokens, max_output_tokens,
        int(pricing["input_rate"]), int(pricing["output_rate"]),
    )
    if cost_hold <= 0:
        db.flush()
        return result
    grant = max(grants, key=lambda row: (int(row.monthly_token_cap), -int(row.id)))
    db.add(BillingGiftTokenAttempt(
        request_key=request_key, grant_id=int(grant.id), scope_type=scope_type, scope_id=scope_id,
        month_start=month_start, target_user_id=int(user_id or grant.target_user_id),
        enterprise_id=int(enterprise_id) if enterprise_id is not None else None,
        model_name=model_name, provider_identity_version=provider_identity.identity_version,
        provider_name=provider_identity.provider_name, endpoint_host=provider_identity.endpoint_host,
        credential_source=provider_identity.credential_source,
        pricing_version=str(pricing["pricing_version"]),
        pricing_source_url=str(pricing["pricing_source_url"]),
        pricing_source_checked_at=pricing["pricing_source_checked_at"],
        input_cost_cny_micros_per_million=int(pricing["input_rate"]),
        output_cost_cny_micros_per_million=int(pricing["output_rate"]),
        max_input_tokens=max_input_tokens, max_output_tokens=max_output_tokens,
        reserved_tokens=sponsored_tokens, reserved_cost_cny_micros=cost_hold,
        status="reserved", created_at=now,
    ))
    result["billable_max_milli"] = billable_max
    db.flush()
    return result


def _project_gift_settlement(
    attempt: BillingGiftTokenAttempt | None, input_tokens: int, output_tokens: int,
) -> tuple[int, int, int]:
    if attempt is None:
        return 0, 0, 0
    if attempt.status == "settled":
        if (attempt.actual_input_tokens, attempt.actual_output_tokens) != (input_tokens, output_tokens):
            raise ledger.IdempotencyConflict("赠予 Token 结算与已记录用量不一致")
        return int(attempt.subsidized_input_tokens), int(attempt.subsidized_output_tokens), 0
    if attempt.status not in {"reserved", "unknown"}:
        raise ledger.BillingError("赠予 Token 预占状态不允许结算")
    if (type(input_tokens) is not int or type(output_tokens) is not int or input_tokens < 0 or output_tokens < 0
            or input_tokens > attempt.max_input_tokens or output_tokens > attempt.max_output_tokens):
        raise ledger.BillingError("模型 Token 用量超出赠予额度预占")
    gifted_input = min(input_tokens, int(attempt.reserved_tokens))
    gifted_output = min(output_tokens, max(0, int(attempt.reserved_tokens) - gifted_input))
    cost = platform_model_cost_service.quote_cost(
        gifted_input, gifted_output,
        int(attempt.input_cost_cny_micros_per_million),
        int(attempt.output_cost_cny_micros_per_million),
    )
    if cost > int(attempt.reserved_cost_cny_micros):
        raise ledger.BillingError("赠予 Token 实际平台成本超过成本预占，等待核对")
    return gifted_input, gifted_output, cost


def preview_gift_token_split(db: Session, *, request_key: str,
                             input_tokens: int, output_tokens: int) -> tuple[int, int]:
    """Compute the same input-first allocation as settlement without consuming the hold."""
    attempt = (db.query(BillingGiftTokenAttempt).filter_by(request_key=request_key)
               .populate_existing().with_for_update().one_or_none())
    gifted_input, gifted_output, _cost = _project_gift_settlement(attempt, input_tokens, output_tokens)
    return gifted_input, gifted_output


def settle_gift_tokens(db: Session, *, request_key: str, input_tokens: int,
                       output_tokens: int, now: datetime):
    attempt = (db.query(BillingGiftTokenAttempt).filter_by(request_key=request_key)
               .populate_existing().with_for_update().one_or_none())
    gifted_input, gifted_output, cost = _project_gift_settlement(attempt, input_tokens, output_tokens)
    if attempt is not None and attempt.status != "settled":
        attempt.actual_input_tokens = input_tokens
        attempt.actual_output_tokens = output_tokens
        attempt.subsidized_input_tokens = gifted_input
        attempt.subsidized_output_tokens = gifted_output
        attempt.actual_cost_cny_micros = cost
        attempt.status = "settled"
        attempt.settled_at = now
        db.flush()
    return {"input_tokens": input_tokens, "output_tokens": output_tokens,
            "subsidized_input_tokens": gifted_input, "subsidized_output_tokens": gifted_output,
            "subsidized_milli": 0}


def mark_gift_unknown(db: Session, request_key: str) -> None:
    attempt = (db.query(BillingGiftTokenAttempt).filter_by(request_key=request_key)
               .populate_existing().with_for_update().one_or_none())
    if attempt is not None and attempt.status == "reserved":
        attempt.status = "unknown"
        db.flush()


def release_gift_not_sent(db: Session, request_key: str) -> None:
    attempt = (db.query(BillingGiftTokenAttempt).filter_by(request_key=request_key)
               .populate_existing().with_for_update().one_or_none())
    if attempt is None or attempt.status == "not_sent":
        return
    if attempt.status not in {"reserved", "unknown"}:
        raise ledger.BillingError("已结算的赠予 Token 不能释放")
    attempt.status = "not_sent"
    db.flush()


def token_usage(db: Session, *, scope_type: str, scope_id: int, now: datetime | None = None) -> dict:
    at = _now(now)
    month_start, month_end = _month_bounds(at)
    cap = effective_token_cap(db, scope_type, scope_id, now=at)
    usage = db.query(BillingTokenQuotaUsage).filter_by(
        scope_type=scope_type, scope_id=scope_id, month_start=month_start,
    ).first()
    used = int(usage.used_tokens) if usage else 0
    reserved = int(usage.reserved_tokens) if usage else 0
    return {"scope_type": scope_type, "scope_id": scope_id, "month_start": month_start,
            "month_end": month_end, "cap_tokens": cap, "used_tokens": used,
            "reserved_tokens": reserved, "remaining_tokens": max(0, cap - used - reserved)}
