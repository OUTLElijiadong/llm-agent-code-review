import uuid
from datetime import datetime, timedelta

import pytest

from app.models.billing_admin_entitlement import (
    BillingAdminEntitlementGrant, BillingGiftTokenAttempt, BillingTokenQuotaUsage,
)
from app.models.billing_ledger import (
    BillingCreditBatch,
    BillingReservation,
    BillingReservationPart,
    BillingReservationReconciliationEvent,
)
from app.models.enterprise_agent_team import EnterpriseAgentTeam, EnterpriseAgentTeamMember, EnterpriseAgentTeamTask
from app.models.enterprise_assistant_runtime import EnterpriseAssistantRuntimeState
from app.models.enterprise_chat import EnterpriseAssistantRun
from app.services import billing_ledger_service
from app.services import billing_reservation_reconciliation_service as reconciliation
from app.services.billing_ledger_service import (
    BillingProviderIdentity,
    get_or_create_wallet,
    grant,
    mark_unknown,
    reserve,
    settle,
)

NOW = datetime(2026, 11, 6)
PROVIDER = BillingProviderIdentity(
    identity_version="deepseek-official-v1", provider_name="deepseek",
    endpoint_host="api.deepseek.com", credential_source="system",
)
EVIDENCE = {
    "evidence_reference": "provider-console-case-42",
    "evidence_sha256": "a" * 64,
    "note": "核对供应商原始调用记录",
}


def _reservation(db, request_key="reconcile-1", *, unknown=True, tool_counts=None):
    wallet = get_or_create_wallet(db, "user", 101)
    grant(db, wallet_id=wallet.id, grant_key=f"grant:{request_key}", kind="purchase", amount_milli=100_000)
    reservation = reserve(
        db, request_key=request_key, model_name="deepseek-flash", user_id=101,
        max_milli=80_000, personal_wallet_id=wallet.id, provider_identity=PROVIDER, now=NOW, clock=lambda: NOW,
    )
    if unknown:
        if tool_counts is None:
            mark_unknown(db, request_key)
        else:
            mark_unknown(
                db, request_key,
                server_tool_search_calls=tool_counts[0], server_tool_fetch_calls=tool_counts[1],
            )
    db.commit()
    return wallet, reservation


def _gifted_reservation(db, cap: int):
    wallet = get_or_create_wallet(db, "user", 101)
    if cap < 2000:
        grant(db, wallet_id=wallet.id, grant_key="gift-review-paid-balance", kind="purchase", amount_milli=10_000)
    db.add(BillingAdminEntitlementGrant(
        grant_key="gift-review-token-grant", target_user_id=101,
        product="reviewer", scope_type="user", scope_id=101, monthly_token_cap=cap,
        starts_at=NOW - timedelta(days=1), ends_at=NOW + timedelta(days=1), status="active",
        granted_by=1, reason="人工对账专项测试", created_at=NOW - timedelta(days=1),
    ))
    db.flush()
    key = "gift-review-reservation"
    reservation = reserve(
        db, request_key=key, model_name="deepseek-flash", user_id=101, personal_wallet_id=wallet.id,
        max_milli=billing_ledger_service.quote_milli("deepseek-flash", 1000, 1000),
        max_input_tokens=1000, max_output_tokens=1000, provider_identity=PROVIDER, now=NOW, clock=lambda: NOW,
    )
    mark_unknown(db, key, server_tool_search_calls=0, server_tool_fetch_calls=0)
    db.commit()
    return wallet, reservation


def _propose_gift_settlement(db, reservation, input_tokens, output_tokens):
    return reconciliation.propose_reconciliation(
        db, reservation_id=reservation.id, actor_id=11, resolution="settle",
        provider_request_id="resp-gifted-verified", input_tokens=input_tokens, output_tokens=output_tokens,
        **EVIDENCE,
    )


@pytest.mark.parametrize(
    ("cap", "input_tokens", "output_tokens", "expected_net", "expected_gifted"),
    [
        (2000, 1000, 1000, 0, (1000, 1000)),
        (1000, 900, 900, 3200, (900, 100)),
    ],
)
def test_gifted_model_proposal_and_approval_use_net_wallet_amount(
    db, cap, input_tokens, output_tokens, expected_net, expected_gifted,
):
    wallet, reservation = _gifted_reservation(db, cap)
    parts = db.query(BillingReservationPart).filter_by(reservation_id=reservation.id)
    assert reservation.requested_milli == (0 if cap == 2000 else 4000)
    assert parts.count() == (0 if cap == 2000 else 1)
    gross = billing_ledger_service.quote_reservation_milli(
        db, request_key=reservation.request_key, input_tokens=input_tokens, output_tokens=output_tokens,
    )
    assert gross > reservation.requested_milli

    proposal = _propose_gift_settlement(db, reservation, input_tokens, output_tokens)
    assert proposal.actual_milli == expected_net
    donation = db.query(BillingGiftTokenAttempt).one()
    quota = db.query(BillingTokenQuotaUsage).one()
    assert donation.status == "unknown" and donation.actual_cost_cny_micros is None
    assert (quota.used_tokens, quota.reserved_tokens) == (0, 2000)
    db.commit()

    approved, approval_event = reconciliation.decide_reconciliation(
        db, reservation_id=reservation.id, actor_id=12, expected_proposal_id=proposal.id, decision="approve", note="复核冻结赠予和钱包净额",
    )
    db.commit()
    db.refresh(quota)
    db.refresh(donation)
    assert approved.status == "settled"
    assert approved.actual_milli == approval_event.actual_milli == expected_net
    assert (approved.gross_milli, approved.subsidized_milli) == (gross, gross - expected_net)
    assert (donation.subsidized_input_tokens, donation.subsidized_output_tokens) == expected_gifted
    assert donation.actual_cost_cny_micros > 0 and donation.status == "settled"
    assert (quota.used_tokens, quota.reserved_tokens) == (input_tokens + output_tokens, 0)
    assert billing_ledger_service.available_milli(db, wallet.id, NOW) == (0 if cap == 2000 else 6800)


def test_valid_persisted_gift_proposal_with_legacy_gross_amount_can_be_approved(db):
    _, reservation = _gifted_reservation(db, 1000)
    proposal = _propose_gift_settlement(db, reservation, 800, 500)
    gross = billing_ledger_service.quote_reservation_milli(
        db, request_key=reservation.request_key, input_tokens=800, output_tokens=500,
    )
    assert gross == 2800 < reservation.requested_milli
    proposal.actual_milli = gross
    db.commit()

    approved, event = reconciliation.decide_reconciliation(
        db, reservation_id=reservation.id, actor_id=12, expected_proposal_id=proposal.id, decision="approve", note="复核历史有效提案",
    )
    assert (approved.gross_milli, approved.actual_milli, event.actual_milli) == (2800, 1200, 1200)


def test_gifted_approval_rejects_gross_proposal_amount_the_previous_gate_disallowed(db):
    wallet, reservation = _gifted_reservation(db, 1000)
    proposal = _propose_gift_settlement(db, reservation, 900, 900)
    proposal.actual_milli = 4500  # Old logic would have blocked this amount against the 4000 hold.
    db.commit()

    with pytest.raises(reconciliation.ReconciliationBlocked, match="重算结果不一致"):
        reconciliation.decide_reconciliation(
            db, reservation_id=reservation.id, actor_id=12, expected_proposal_id=proposal.id, decision="approve", note="核对提案金额",
        )
    assert reservation.status == db.query(BillingGiftTokenAttempt).one().status == "unknown"
    assert db.query(BillingTokenQuotaUsage).one().reserved_tokens == 2000
    assert billing_ledger_service.available_milli(db, wallet.id, NOW) == 6000


def test_gifted_proposal_rejects_usage_above_original_token_bound(db):
    _, reservation = _gifted_reservation(db, 2000)
    with pytest.raises(reconciliation.ReconciliationBlocked, match="用量.*上界"):
        _propose_gift_settlement(db, reservation, 1001, 10)
    assert reservation.status == db.query(BillingGiftTokenAttempt).one().status == "unknown"
    assert db.query(BillingTokenQuotaUsage).one().reserved_tokens == 2000


def test_settlement_requires_two_different_reviewers_and_uses_snapshot_quote(db):
    wallet, reservation = _reservation(db, tool_counts=(0, 0))
    proposal = reconciliation.propose_reconciliation(
        db, reservation_id=reservation.id, actor_id=11, resolution="settle",
        provider_request_id="resp_verified_42", input_tokens=10_000, output_tokens=5_000,
        **EVIDENCE,
    )
    assert proposal.decision == "proposed"
    assert proposal.resolution == "settle"
    assert proposal.actual_milli == billing_ledger_service.quote_reservation_milli(
        db, request_key=reservation.request_key, input_tokens=10_000, output_tokens=5_000,
    ) == 30_000
    db.commit()

    with pytest.raises(reconciliation.ReconciliationError, match="不能审批本人"):
        reconciliation.decide_reconciliation(
            db, reservation_id=reservation.id, actor_id=11, expected_proposal_id=proposal.id, decision="approve", note="同一人不能自批",
        )
    approved, approval_event = reconciliation.decide_reconciliation(
        db, reservation_id=reservation.id, actor_id=12, expected_proposal_id=proposal.id, decision="approve", note="已交叉核验供应商凭据",
    )
    db.commit()

    assert approved.status == "settled"
    assert approved.actual_milli == 30_000
    assert (approved.input_tokens, approved.output_tokens) == (10_000, 5_000)
    assert db.query(BillingCreditBatch).filter_by(wallet_id=wallet.id).one().remaining_milli == 70_000
    events = reconciliation.list_reconciliation_events(db, reservation_id=reservation.id)
    assert [event.decision for event in events] == ["proposed", "blocked", "approved"]
    assert events[1].actor_id == 11 and events[1].related_event_id == proposal.id
    assert events[1].note == "提案人不能审批本人提案"
    assert events[1].resolution == "settle"
    assert all(getattr(events[1], field) is None for field in (
        "provider_request_id", "input_tokens", "output_tokens", "actual_milli",
        "evidence_reference", "evidence_sha256",
    ))
    assert events[2].actor_id == 12 and events[2].related_event_id == proposal.id
    assert events[2].actual_milli == 30_000
    assert approval_event.id == events[2].id


def test_verified_not_sent_release_requires_second_reviewer_and_releases_holds(db):
    wallet, reservation = _reservation(db)
    proposal = reconciliation.propose_reconciliation(
        db, reservation_id=reservation.id, actor_id=21, resolution="release_not_sent",
        provider_request_id=None, input_tokens=None, output_tokens=None,
        **{**EVIDENCE, "evidence_reference": "provider-no-request-case-8"},
    )
    db.commit()
    settled, approval_event = reconciliation.decide_reconciliation(
        db, reservation_id=reservation.id, actor_id=22, expected_proposal_id=proposal.id, decision="approve", note="确认请求未发送",
    )
    db.commit()

    assert settled.status == "released"
    assert settled.usage_state == "not_sent"
    batch = db.query(BillingCreditBatch).filter_by(wallet_id=wallet.id).one()
    assert (batch.remaining_milli, batch.reserved_milli) == (100_000, 0)
    events = reconciliation.list_reconciliation_events(db, reservation_id=reservation.id)
    assert events[-1].related_event_id == proposal.id
    assert events[-1].decision == "approved"
    assert approval_event.id == events[-1].id


def test_release_proposal_is_blocked_if_provider_usage_arrives_before_approval(db):
    wallet, reservation = _reservation(db)
    proposal = reconciliation.propose_reconciliation(
        db, reservation_id=reservation.id, actor_id=23, resolution="release_not_sent",
        provider_request_id=None, input_tokens=None, output_tokens=None,
        **{**EVIDENCE, "evidence_reference": "provider-no-request-race-9"},
    )
    db.commit()

    mark_unknown(db, reservation.request_key, server_tool_search_calls=0, server_tool_fetch_calls=1)
    db.commit()
    with pytest.raises(reconciliation.ReconciliationError, match="用量"):
        reconciliation.decide_reconciliation(
            db, reservation_id=reservation.id, actor_id=24, expected_proposal_id=proposal.id, decision="approve", note="供应商补录了工具用量",
        )
    db.commit()

    current = db.query(BillingReservation).filter_by(id=reservation.id).one()
    batch = db.query(BillingCreditBatch).filter_by(wallet_id=wallet.id).one()
    events = reconciliation.list_reconciliation_events(db, reservation_id=reservation.id)
    assert current.status == "unknown"
    assert (batch.remaining_milli, batch.reserved_milli) == (100_000, 80_000)
    assert [event.decision for event in events] == ["proposed", "blocked"]


def test_missing_snapshot_cannot_be_settled_even_after_proposal_but_can_stay_frozen(db):
    _, reservation = _reservation(db, tool_counts=(0, 0))
    reservation.pricing_version = None
    reservation.input_rate_numerator = None
    reservation.input_rate_denominator = None
    reservation.output_rate_numerator = None
    reservation.output_rate_denominator = None
    reservation.provider_identity_version = None
    reservation.provider_name = None
    reservation.provider_endpoint_host = None
    reservation.credential_source = None
    db.commit()

    with pytest.raises(reconciliation.ReconciliationError, match="快照"):
        reconciliation.propose_reconciliation(
            db, reservation_id=reservation.id, actor_id=31, resolution="settle",
            provider_request_id="resp-legacy", input_tokens=10_000, output_tokens=5_000,
            **EVIDENCE,
        )
    events = reconciliation.list_reconciliation_events(db, reservation_id=reservation.id)
    assert [event.decision for event in events] == ["blocked"]
    assert db.query(BillingReservation).filter_by(id=reservation.id).one().status == "unknown"


def test_positive_unpriced_search_fetch_usage_cannot_be_manually_settled(db):
    _, reservation = _reservation(db)
    mark_unknown(db, reservation.request_key, server_tool_search_calls=1, server_tool_fetch_calls=0)
    db.commit()

    with pytest.raises(reconciliation.ReconciliationError, match="Search/Fetch"):
        reconciliation.propose_reconciliation(
            db, reservation_id=reservation.id, actor_id=41, resolution="settle",
            provider_request_id="resp-search-42", input_tokens=10_000, output_tokens=5_000,
            **EVIDENCE,
        )
    events = reconciliation.list_reconciliation_events(db, reservation_id=reservation.id)
    assert [event.decision for event in events] == ["blocked"]


def test_missing_search_fetch_counts_are_not_assumed_to_be_zero(db):
    _, reservation = _reservation(db)
    with pytest.raises(reconciliation.ReconciliationError, match="不能推断为零"):
        reconciliation.propose_reconciliation(
            db, reservation_id=reservation.id, actor_id=45, resolution="settle",
            provider_request_id="resp-missing-tools", input_tokens=10_000, output_tokens=5_000,
            **EVIDENCE,
        )
    events = reconciliation.list_reconciliation_events(db, reservation_id=reservation.id)
    assert [event.decision for event in events] == ["blocked"]
    assert db.query(BillingReservation).filter_by(id=reservation.id).one().status == "unknown"


def test_missing_counts_can_use_two_person_zero_evidence_without_changing_provider_fields(db):
    wallet, reservation = _reservation(db)
    proposal = reconciliation.propose_reconciliation(
        db, reservation_id=reservation.id, actor_id=45, resolution="settle",
        provider_request_id="resp-external-zero", input_tokens=10_000, output_tokens=5_000,
        model_search_calls_evidence=0, model_fetch_calls_evidence=0, **EVIDENCE,
    )
    db.commit()
    assert (proposal.model_search_calls_evidence, proposal.model_fetch_calls_evidence) == (0, 0)
    with pytest.raises(reconciliation.ReconciliationBlocked, match="不能审批本人"):
        reconciliation.decide_reconciliation(
            db, reservation_id=reservation.id, actor_id=45, expected_proposal_id=proposal.id, decision="approve", note="不得自批",
        )
    db.commit()
    settled, approval = reconciliation.decide_reconciliation(
        db, reservation_id=reservation.id, actor_id=46, expected_proposal_id=proposal.id, decision="approve", note="独立核验原始证据",
    )
    db.commit()
    assert settled.status == "settled" and settled.actual_milli == 30_000
    assert (settled.server_tool_search_calls, settled.server_tool_fetch_calls) == (None, None)
    assert (approval.model_search_calls_evidence, approval.model_fetch_calls_evidence) == (0, 0)
    assert db.query(BillingCreditBatch).filter_by(wallet_id=wallet.id).one().remaining_milli == 70_000


@pytest.mark.parametrize("search,fetch", [(0, None), (None, 0), (1, 0), (0, 1), (False, 0)])
def test_external_evidence_requires_explicit_integer_zero_pair(db, search, fetch):
    _, reservation = _reservation(db)
    with pytest.raises(reconciliation.ReconciliationBlocked, match="成对明确为零"):
        reconciliation.propose_reconciliation(
            db, reservation_id=reservation.id, actor_id=45, resolution="settle",
            provider_request_id="resp-invalid", input_tokens=10_000, output_tokens=5_000,
            model_search_calls_evidence=search, model_fetch_calls_evidence=fetch, **EVIDENCE,
        )
    assert reservation.status == "unknown"


def test_external_evidence_cannot_override_later_positive_provider_usage(db):
    _, reservation = _reservation(db)
    proposal = reconciliation.propose_reconciliation(
        db, reservation_id=reservation.id, actor_id=45, resolution="settle",
        provider_request_id="resp-race", input_tokens=10_000, output_tokens=5_000,
        model_search_calls_evidence=0, model_fetch_calls_evidence=0, **EVIDENCE,
    )
    db.commit()
    mark_unknown(db, reservation.request_key, server_tool_search_calls=1, server_tool_fetch_calls=0)
    db.commit()
    with pytest.raises(reconciliation.ReconciliationBlocked, match="冲突"):
        reconciliation.decide_reconciliation(
            db, reservation_id=reservation.id, actor_id=46, expected_proposal_id=proposal.id, decision="approve", note="账单变更应阻断",
        )
    db.commit()
    assert reservation.status == "unknown" and reservation.server_tool_search_calls == 1


def test_external_evidence_and_later_matching_provider_zero_requires_new_review(db):
    _, reservation = _reservation(db)
    proposal = reconciliation.propose_reconciliation(
        db, reservation_id=reservation.id, actor_id=45, resolution="settle",
        provider_request_id="resp-late-zero", input_tokens=10_000, output_tokens=5_000,
        model_search_calls_evidence=0, model_fetch_calls_evidence=0, **EVIDENCE,
    )
    db.commit()
    mark_unknown(db, reservation.request_key, server_tool_search_calls=0, server_tool_fetch_calls=0)
    db.commit()
    with pytest.raises(reconciliation.ReconciliationBlocked, match="冲突"):
        reconciliation.decide_reconciliation(
            db, reservation_id=reservation.id, actor_id=46, expected_proposal_id=proposal.id, decision="approve", note="原始证据已变化",
        )
    db.commit()
    assert reservation.status == "unknown"
    assert (reservation.server_tool_search_calls, reservation.server_tool_fetch_calls) == (0, 0)


def test_stale_proposal_cannot_overwrite_automatic_settlement(db):
    _, reservation = _reservation(db, tool_counts=(0, 0))
    proposal = reconciliation.propose_reconciliation(
        db, reservation_id=reservation.id, actor_id=51, resolution="settle",
        provider_request_id="resp-race-42", input_tokens=10_000, output_tokens=5_000,
        **EVIDENCE,
    )
    db.commit()
    settle(db, request_key=reservation.request_key, actual_milli=30_000,
           input_tokens=10_000, output_tokens=5_000)
    db.commit()

    with pytest.raises(reconciliation.ReconciliationError, match="状态已变化"):
        reconciliation.decide_reconciliation(
            db, reservation_id=reservation.id, actor_id=52, expected_proposal_id=proposal.id, decision="approve", note="复核",
        )
    rejected, rejection_event = reconciliation.decide_reconciliation(
        db, reservation_id=reservation.id, actor_id=52, expected_proposal_id=proposal.id, decision="reject", note="预占已自动结算，关闭过期提案",
    )
    db.commit()
    assert rejected.status == "settled"
    assert rejection_event.decision == "rejected"
    events = reconciliation.list_reconciliation_events(db, reservation_id=reservation.id)
    assert [event.decision for event in events] == ["proposed", "blocked", "rejected"]
    assert db.query(BillingReservationReconciliationEvent).count() == 3
    assert db.query(BillingReservation).filter_by(id=reservation.id).one().status == "settled"


def test_duplicate_pending_proposal_and_bad_evidence_are_rejected(db):
    _, reservation = _reservation(db, tool_counts=(0, 0))
    with pytest.raises(reconciliation.ReconciliationError, match="SHA-256"):
        reconciliation.propose_reconciliation(
            db, reservation_id=reservation.id, actor_id=61, resolution="settle",
            provider_request_id="resp-bad-evidence", input_tokens=10, output_tokens=1,
            evidence_reference="provider-console-case-42", evidence_sha256="not-a-hash", note="依据",
        )
    reconciliation.propose_reconciliation(
        db, reservation_id=reservation.id, actor_id=61, resolution="settle",
        provider_request_id="resp-pending", input_tokens=10, output_tokens=1, **EVIDENCE,
    )
    db.commit()
    with pytest.raises(reconciliation.ReconciliationError, match="待复核"):
        reconciliation.propose_reconciliation(
            db, reservation_id=reservation.id, actor_id=62, resolution="release_not_sent",
            provider_request_id=None, input_tokens=None, output_tokens=None, **EVIDENCE,
        )


def test_reserved_call_is_visible_but_never_manually_reconcilable(db):
    _, reservation = _reservation(db, unknown=False)
    with pytest.raises(reconciliation.ReconciliationError, match="reserved 可能仍在上游处理中"):
        reconciliation.propose_reconciliation(
            db, reservation_id=reservation.id, actor_id=71, resolution="release_not_sent",
            provider_request_id=None, input_tokens=None, output_tokens=None, **EVIDENCE,
        )
    events = reconciliation.list_reconciliation_events(db, reservation_id=reservation.id)
    assert events[0].decision == "blocked" and events[0].evidence_reference is None


@pytest.mark.parametrize("prior_state,cancelled", [("reserved", False), ("unknown", False), ("unknown", True)])
def test_team_model_crash_recovery_fences_worker_and_requires_two_reviewers(db, prior_state, cancelled):
    reservation = _stale_search_reservation(
        db, attempt_started_at=NOW - timedelta(minutes=31), lease_expires_at=NOW - timedelta(minutes=20),
    )
    run = db.query(EnterpriseAssistantRun).filter_by(public_id=reservation.request_key.split(":")[1]).one()
    team = EnterpriseAgentTeam(
        assistant_run_id=run.id, enterprise_id=7, conversation_id=20, group_id=9,
        initiator_user_id=42, source_message_id=run.source_message_id, source_tool_call_id="team-test",
        title="任务", objective="测试", status="running", payer_owner_type="enterprise", payer_owner_id=7,
        trace_id=uuid.uuid4().hex, request_key_prefix=uuid.uuid4().hex,
        plan_sha256="a" * 64, permission_snapshot_sha256="b" * 64,
    )
    db.add(team)
    db.flush()
    member = EnterpriseAgentTeamMember(team_id=team.id, member_key="worker", display_name="worker",
        address="agent:worker", kind="registered", role="worker", snapshot_sha256="a" * 64)
    db.add(member)
    db.flush()
    task = EnterpriseAgentTeamTask(team_id=team.id, member_id=member.id, task_key="work", title="任务",
        instructions="执行", status="running", attempt_count=1, lease_generation=5, lease_token="old",
        lease_expires_at=NOW - timedelta(minutes=10))
    db.add(task)
    db.flush()
    reservation.request_key = f"ent-team:{team.id}:{task.id}:1:1"
    reservation.billable_kind = "model"
    reservation.tool_name = None
    reservation.tool_cost_cny_micros_per_success = None
    reservation.tool_price_milli_per_success = None
    reservation.input_rate_numerator = reservation.input_rate_denominator = 1
    reservation.output_rate_numerator = reservation.output_rate_denominator = 1
    db.commit()
    if prior_state == "unknown":
        mark_unknown(db, reservation.request_key)
        db.commit()
    assert reconciliation.can_recover_stale_team_model_attempt(db, reservation, now=NOW)
    reservation.group_id = 999
    db.commit()
    assert not reconciliation.can_recover_stale_team_model_attempt(db, reservation, now=NOW)
    with pytest.raises(reconciliation.ReconciliationBlocked, match="状态已变化"):
        reconciliation.recover_stale_team_model_attempt(
            db, reservation_id=reservation.id, actor_id=20, note="计费组不一致", now=NOW,
        )
    db.commit()
    reservation.group_id = 9
    db.commit()
    task.lease_expires_at = NOW + timedelta(minutes=1)
    db.commit()
    assert not reconciliation.can_recover_stale_team_model_attempt(db, reservation, now=NOW)
    with pytest.raises(reconciliation.ReconciliationBlocked, match="任务仍在执行"):
        reconciliation.recover_stale_team_model_attempt(
            db, reservation_id=reservation.id, actor_id=20, note="租约尚未结束", now=NOW,
        )
    db.commit()
    task.lease_expires_at = NOW - timedelta(minutes=10)
    if cancelled:
        team.status, team.stop_requested, task.status = "cancelled", True, "cancelled"
        task.lease_token = None
    db.commit()
    with pytest.raises(reconciliation.ReconciliationBlocked, match="reserved|provider attempt"):
        reconciliation.propose_reconciliation(
            db, reservation_id=reservation.id, actor_id=21, resolution="release_not_sent",
            provider_request_id=None, input_tokens=None, output_tokens=None, **EVIDENCE,
        )
    db.commit()
    recovered = reconciliation.recover_stale_team_model_attempt(
        db, reservation_id=reservation.id, actor_id=20, note="租约已结束", now=NOW,
    )
    db.commit()
    assert recovered.status == "unknown"
    expected_status = "cancelled" if cancelled else "awaiting_reconciliation"
    assert (task.status, task.lease_generation, task.lease_token) == (expected_status, 6, None)
    assert team.status == expected_status
    assert not reconciliation.can_recover_stale_team_model_attempt(db, reservation, now=NOW)
    proposal = reconciliation.propose_reconciliation(
        db, reservation_id=reservation.id, actor_id=21, resolution="release_not_sent",
        provider_request_id=None, input_tokens=None, output_tokens=None, **EVIDENCE,
    )
    db.commit()
    with pytest.raises(reconciliation.ReconciliationBlocked, match="不能审批本人"):
        reconciliation.decide_reconciliation(
            db, reservation_id=reservation.id, actor_id=21, expected_proposal_id=proposal.id, decision="approve", note="自批",
        )
    db.commit()
    released, _ = reconciliation.decide_reconciliation(
        db, reservation_id=reservation.id, actor_id=22, expected_proposal_id=proposal.id, decision="approve", note="复核未发送证据",
    )
    db.commit()
    assert released.status == "released" and released.provider_attempt_started_at is None


def test_unfenced_model_marker_cannot_be_released_even_with_proposal_evidence(db):
    _, reservation = _reservation(db)
    reservation.provider_attempt_started_at = NOW - timedelta(hours=1)
    db.commit()
    with pytest.raises(reconciliation.ReconciliationBlocked, match="provider attempt"):
        reconciliation.propose_reconciliation(
            db, reservation_id=reservation.id, actor_id=21, resolution="release_not_sent",
            provider_request_id=None, input_tokens=None, output_tokens=None, **EVIDENCE,
        )


def _stale_search_reservation(db, *, attempt_started_at, lease_expires_at):
    run_id = f"stale-run-{uuid.uuid4().hex}"
    source_message_id = int(uuid.uuid4().hex[:7], 16)
    request_key = f"enterprise-assistant:{run_id}:tool:search:{'a' * 32}"
    run = EnterpriseAssistantRun(
        public_id=run_id, request_key=f"assistant:{run_id}", enterprise_id=7, conversation_id=20,
        group_id=9, initiator_user_id=42, source_message_id=source_message_id, status="running",
        attempt_count=1, model_name="deepseek-flash", prompt_sha256="b" * 64,
    )
    db.add(run)
    db.flush()
    state = EnterpriseAssistantRuntimeState(
        assistant_run_id=run.id, enterprise_id=7, conversation_id=20, group_id=9,
        initiator_user_id=42, source_message_id=source_message_id, status="failed", checkpoint_json="{}",
        permission_snapshot_json="{}", permission_snapshot_sha256="c" * 64,
        lease_generation=1, lease_expires_at=lease_expires_at, billing_invocation_count=1, version=1,
    )
    wallet = get_or_create_wallet(db, "enterprise", 7)
    batch = grant(db, wallet_id=wallet.id, grant_key=f"stale-grant:{run_id}", kind="purchase", amount_milli=10_000)
    batch.reserved_milli = 1_800
    reservation = BillingReservation(
        request_key=request_key, model_name="deepseek-flash", billable_kind="search", tool_name="search",
        tool_cost_cny_micros_per_success=5_038, tool_price_milli_per_success=1_800,
        tool_successful_calls=None, provider_attempt_started_at=attempt_started_at,
        provider_identity_version="deepseek-official-v1", provider_name="deepseek",
        provider_endpoint_host="api.deepseek.com", credential_source="system",
        pricing_version="catalog-v1", enterprise_id=7, group_id=9, user_id=42, usage_kind="member",
        enterprise_wallet_id=wallet.id, requested_milli=1_800, actual_milli=None, usage_state="pending",
        status="reserved", created_at=attempt_started_at - timedelta(seconds=1),
    )
    db.add_all([state, reservation])
    db.flush()
    db.add(BillingReservationPart(
        reservation_id=reservation.id, wallet_id=wallet.id, batch_id=batch.id,
        reserved_milli=1_800, charged_milli=None,
    ))
    db.commit()
    return reservation


def test_stale_search_attempt_recovery_only_moves_to_unknown_and_audits(db):
    attempt = NOW - timedelta(minutes=31)
    reservation = _stale_search_reservation(
        db, attempt_started_at=attempt, lease_expires_at=NOW - timedelta(minutes=20),
    )
    assert reconciliation.can_recover_stale_tool_attempt(db, reservation, now=NOW) is True

    recovered = reconciliation.recover_stale_tool_attempt(
        db, reservation_id=reservation.id, actor_id=91, actor_name="platform-admin",
        note="确认外呼标记与运行租约均已过期", now=NOW,
    )
    db.commit()

    assert recovered.status == "unknown"
    assert recovered.usage_state == "unknown"
    batch = db.query(BillingCreditBatch).filter_by(wallet_id=reservation.enterprise_wallet_id).one()
    assert (batch.remaining_milli, batch.reserved_milli) == (10_000, 1_800)
    event = reconciliation.list_reconciliation_events(db, reservation_id=reservation.id)[0]
    assert event.decision == "recovered" and event.resolution is None
    assert event.actor_id == 91
    assert "不释放或扣除余额" in event.note
    assert all(getattr(event, field) is None for field in (
        "provider_request_id", "input_tokens", "output_tokens", "actual_milli",
        "evidence_reference", "evidence_sha256",
    ))
    run = db.query(EnterpriseAssistantRun).filter_by(public_id=reservation.request_key.split(":")[1]).one()
    state = db.query(EnterpriseAssistantRuntimeState).filter_by(assistant_run_id=run.id).one()
    assert (state.lease_generation, state.status, state.lease_expires_at) == (2, "awaiting_reconciliation", None)
    assert run.status == "awaiting_reconciliation"


def test_stale_recovery_locks_runtime_before_wallet_and_rechecks_reservation_identity(db, monkeypatch):
    from sqlalchemy import event

    reservation = _stale_search_reservation(
        db, attempt_started_at=NOW - timedelta(minutes=31), lease_expires_at=NOW - timedelta(minutes=20),
    )
    statements = []
    engine = db.get_bind()

    def capture(_conn, _cursor, statement, _parameters, _context, _many):
        statements.append(statement.lower())

    event.listen(engine, "before_cursor_execute", capture)
    original_lock = reconciliation._reservation_for_update

    def change_identity(session, reservation_id, *, wallet_first):
        row, parts = original_lock(session, reservation_id, wallet_first=wallet_first)
        row.user_id += 1
        return row, parts

    monkeypatch.setattr(reconciliation, "_reservation_for_update", change_identity)
    try:
        with pytest.raises(reconciliation.ReconciliationBlocked, match="预占身份已变化"):
            reconciliation.recover_stale_tool_attempt(
                db, reservation_id=reservation.id, actor_id=91, actor_name="admin", note="复核", now=NOW,
            )
    finally:
        event.remove(engine, "before_cursor_execute", capture)
    runtime_read = next(i for i, sql in enumerate(statements) if "enterprise_assistant_runtime_state" in sql)
    wallet_lock = next(i for i, sql in enumerate(statements) if sql.lstrip().startswith("update billing_wallet"))
    assert runtime_read < wallet_lock
    db.rollback()


def test_stale_search_recovery_rejects_recent_marker_or_live_lease(db):
    recent = _stale_search_reservation(
        db, attempt_started_at=NOW - timedelta(minutes=29), lease_expires_at=NOW - timedelta(minutes=1),
    )
    with pytest.raises(reconciliation.ReconciliationBlocked, match="不足 30 分钟"):
        reconciliation.recover_stale_tool_attempt(
            db, reservation_id=recent.id, actor_id=92, actor_name="admin", note="確認", now=NOW,
        )
    db.commit()
    assert db.query(BillingReservation).filter_by(id=recent.id).one().status == "reserved"
    assert reconciliation.can_recover_stale_tool_attempt(db, recent, now=NOW) is False

    live = _stale_search_reservation(
        db, attempt_started_at=NOW - timedelta(minutes=40), lease_expires_at=NOW + timedelta(minutes=1),
    )
    with pytest.raises(reconciliation.ReconciliationBlocked, match="租约仍有效"):
        reconciliation.recover_stale_tool_attempt(
            db, reservation_id=live.id, actor_id=93, actor_name="admin", note="確認", now=NOW,
        )
    db.commit()
    assert db.query(BillingReservation).filter_by(id=live.id).one().status == "reserved"
    assert reconciliation.can_recover_stale_tool_attempt(db, live, now=NOW) is False


def test_decision_without_any_proposal_appends_minimal_block_event(db):
    wallet, reservation = _reservation(db, tool_counts=(0, 0))

    with pytest.raises(reconciliation.ReconciliationBlocked, match="没有待复核的对账提案"):
        reconciliation.decide_reconciliation(
            db, reservation_id=reservation.id, actor_id=81, expected_proposal_id=1, decision="approve", note="没有提案不得审批",
        )
    db.commit()

    event = reconciliation.list_reconciliation_events(db, reservation_id=reservation.id)[0]
    current = db.query(BillingReservation).filter_by(id=reservation.id).one()
    batch = db.query(BillingCreditBatch).filter_by(wallet_id=wallet.id).one()
    assert event.decision == "blocked"
    assert event.resolution is None and event.related_event_id is None
    assert event.note == "没有待复核的对账提案，账本未变更"
    assert all(getattr(event, field) is None for field in (
        "provider_request_id", "input_tokens", "output_tokens", "actual_milli",
        "evidence_reference", "evidence_sha256",
    ))
    assert current.status == "unknown"
    assert (batch.remaining_milli, batch.reserved_milli) == (100_000, 80_000)
