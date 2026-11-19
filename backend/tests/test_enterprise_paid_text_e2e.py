"""Paid enterprise group, company, and private chat through the real API, queue, and ledger with no network."""

import json
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.core.config import settings
from app.core.database import Base, get_db
from app.core.security import create_access_token
from app.main import app
from app.models import load_all_models
from app.models.billing_ledger import (
    BillingCreditBatch,
    BillingLimit,
    BillingOrder,
    BillingPaymentEvent,
    BillingRateCatalog,
    BillingReservation,
    BillingSubscription,
    BillingSubscriptionPeriod,
    BillingWallet,
)
from app.models.enterprise_assistant_runtime import EnterpriseAssistantRuntimeState
from app.models.enterprise_chat import EnterpriseAssistantRun, EnterpriseChatMessage
from app.models.enterprise_org import Enterprise, EnterpriseGroup, EnterpriseGroupMember, EnterpriseMember
from app.models.user import User
from app.services import billing_ledger_service as ledger
from app.services import billing_runtime_gate
from app.services import enterprise_assistant_runtime_service as runtime
from app.services import enterprise_org_service as org
from app.services.agent_responses_service import NativeResponsesTransport
from app.services.billing_rate_catalog_service import seed_test_baseline


class EnterprisePaidTextE2ETest(unittest.TestCase):
    model = "deepseek-v4-flash"
    answer = "会议结论：先完成验证。"
    input_tokens = 20
    output_tokens = 12
    initial_milli = 1_000_000
    scope = "/api/enterprises/151/conversations"

    def setUp(self):
        storage = self.enterContext(tempfile.TemporaryDirectory())
        self.engine = create_engine(f"sqlite:///{Path(storage) / 'prism-test.sqlite'}")
        self.addCleanup(self.engine.dispose)
        load_all_models()
        Base.metadata.create_all(self.engine)
        self.factory = sessionmaker(bind=self.engine, expire_on_commit=False, autoflush=False)
        now = datetime.now(timezone.utc).replace(tzinfo=None)
        with self.factory.begin() as db:
            seed_test_baseline(db)
            # The metadata-only seed is dated 2026-10-20; refresh the isolated
            # synthetic price evidence so this test does not expire with the calendar.
            from app.services import billing_rate_catalog_service as rates
            catalog = db.query(BillingRateCatalog).one()
            checked = now - timedelta(minutes=1)
            catalog.source_checked_at = checked
            catalog.model_cny_source_checked_at = checked
            catalog.fx_source_checked_at = checked
            catalog.source_sha256 = rates._source_facts_digest(
                source_url=catalog.source_url, source_checked_at=checked,
                model_cny_source_url=catalog.model_cny_source_url, model_cny_source_checked_at=checked,
                fx_source_url=catalog.fx_source_url, fx_source_checked_at=checked,
                fx=catalog.fx_cny_per_usd_scaled, price_fen=catalog.credit_pack_price_fen,
                credits=catalog.credit_pack_credits, items=rates.baseline_items(),
            )
            db.add_all([
                User(id=101, username="e2e-owner", password="fixture", role="user", status=1),
                User(id=102, username="e2e-member", password="fixture", role="user", status=1),
                User(id=103, username="e2e-other-member", password="fixture", role="user", status=1),
                User(id=104, username="e2e-outsider", password="fixture", role="user", status=1),
            ])
            db.flush()
            order_no = "test-enterprise-paid"
            db.add(Enterprise(id=151, name="隔离企业", owner_id=101, seat_limit=5, status="active",
                              paid_order_id=order_no))
            db.add_all([
                EnterpriseMember(enterprise_id=151, user_id=101, role="owner", status="active"),
                EnterpriseMember(enterprise_id=151, user_id=102, role="member", status="active"),
                EnterpriseMember(enterprise_id=151, user_id=103, role="member", status="active"),
                EnterpriseGroup(id=161, enterprise_id=151, name="研发组", status="active"),
                EnterpriseGroupMember(enterprise_id=151, group_id=161, user_id=102, role="member", status="active"),
                BillingOrder(order_no=order_no, user_id=101, enterprise_id=151, product="enterprise",
                             amount_fen=6900, quantity=1, channel="alipay", status="paid"),
            ])
            db.flush()
            db.add(BillingPaymentEvent(channel="alipay", trade_id="test-trade", order_no=order_no, amount_fen=6900))
            subscription = BillingSubscription(owner_type="enterprise", owner_id=151, product="enterprise",
                                               anchor_at=now, last_end_at=now + timedelta(days=30), next_offset=1)
            company_wallet = BillingWallet(owner_type="enterprise", owner_id=151)
            personal_wallets = [BillingWallet(owner_type="user", owner_id=user_id) for user_id in (102, 103)]
            db.add_all([subscription, company_wallet, *personal_wallets])
            db.flush()
            self.company_wallet_id = company_wallet.id
            self.personal_wallets = {wallet.owner_id: wallet.id for wallet in personal_wallets}
            db.add(BillingSubscriptionPeriod(subscription_id=subscription.id, order_no=order_no,
                                             starts_at=now - timedelta(days=1), ends_at=now + timedelta(days=30),
                                             credit_milli=self.initial_milli, seats=5, granted_at=now))
            for wallet in (company_wallet, *personal_wallets):
                db.add(BillingCreditBatch(wallet_id=wallet.id, grant_key=f"fixture-{wallet.id}", kind="purchase",
                                          issued_milli=self.initial_milli, remaining_milli=self.initial_milli,
                                          reserved_milli=0, refund_reserved_milli=0))
            db.add(BillingLimit(limit_key="fixture:paid-group", enterprise_id=151, group_id=161, category="normal",
                                period_start=now - timedelta(days=1), period_end=now + timedelta(days=30),
                                limit_milli=self.initial_milli, used_milli=0, reserved_milli=0))


        def get_test_db():
            with self.factory() as db:
                yield db

        self.provider_payloads = []
        self.provider_output = [{"type": "message", "role": "assistant",
                                 "content": [{"type": "output_text", "text": self.answer}]}]

        async def fake_stream(transport, payload):
            self.provider_payloads.append(payload)
            event = {"type": "response.completed", "response": {
                "id": "resp_test_paid_text",
                "status": "completed",
                "model": self.model,
                "output": self.provider_output,
                "usage": {"input_tokens": self.input_tokens, "output_tokens": self.output_tokens},
            }}
            if transport._event_sink:
                await transport._event_sink(event)
            yield event

        self.client = TestClient(app)
        self.addCleanup(self.client.close)
        self.enterContext(patch.dict(app.dependency_overrides, {get_db: get_test_db}))
        self.enterContext(patch.object(settings, "billing_commercial_metering_ready", True))
        self.enterContext(patch.object(settings, "enforce_ai_base_url_dns_check", False))
        self.enterContext(patch.object(settings, "deepseek_api_key", "isolated-test-key"))
        self.enterContext(patch.object(settings, "deepseek_orchestrator_model", self.model))
        self.enterContext(patch.object(NativeResponsesTransport, "_stream_without_billing", fake_stream))
        self.execute_tool = self.enterContext(patch.object(
            runtime.EnterpriseAssistantToolExecutor, "execute", side_effect=AssertionError("纯文本不应执行工具"),
        ))
        self.addCleanup(self.execute_tool.assert_not_called)
        knowledge = runtime.enterprise_knowledge_service
        attachments = runtime.enterprise_knowledge_attachment_service
        self.search_knowledge = self.enterContext(patch.object(
            knowledge, "search_entries", wraps=knowledge.search_entries,
        ))
        self.search_attachments = self.enterContext(patch.object(
            attachments, "search_attachments", wraps=attachments.search_attachments,
        ))

    def request(self, user_id, method, path, *, token_version=0, **kwargs):
        token = create_access_token(user_id, "user", token_version=token_version)
        return self.client.request(method, path, headers={"Authorization": f"Bearer {token}"}, **kwargs)

    def data(self, response):
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()["data"]

    def open_room(self, user_id, kind, **scope):
        room = self.data(self.request(user_id, "POST", self.scope, json={"kind": kind, **scope}))
        return room["id"], f"{self.scope}/{room['id']}"

    def send_question(self, user_id, room_path):
        sent = self.data(self.request(user_id, "POST", f"{room_path}/messages", json={
            "client_message_id": "test-paid-question", "content": "@小菱 请用一句话总结会议",
        }))
        self.assertEqual(sent["message"]["sender_id"], user_id)
        return sent

    def set_default_group(self):
        with self.factory.begin() as db:
            org.set_default_group(db, 151, 101, 102, 161)

    def add_ungrouped_limit(self):
        now = datetime.now(timezone.utc).replace(tzinfo=None)
        with self.factory.begin() as db:
            db.add(BillingLimit(
                limit_key="fixture:company-limit", enterprise_id=151, group_id=None, category="normal",
                period_start=now - timedelta(days=1), period_end=now + timedelta(days=30),
                limit_milli=self.initial_milli, used_milli=0, reserved_milli=0,
            ))

    def prepare_request(self, user_id, room_path):
        sent = self.send_question(user_id, room_path)
        start_path = f"{room_path}/assistant-runs"
        request_body = {"source_message_id": sent["message"]["id"]}
        return start_path, request_body

    def assert_completed(self, user_id, room_id, room_path, start_path, request_body, unauthorized_actor):
        started = self.data(self.request(user_id, "POST", start_path, json=request_body))
        self.assertEqual(started["status"], "queued")
        run_path = f"{start_path}/{started['run_id']}"
        result = self.data(self.request(user_id, "GET", run_path))
        self.assertEqual(result["status"], "completed", result)
        self.assertEqual(result["message"]["content"], self.answer)
        self.assertEqual(result["message"]["conversation_id"], room_id)
        self.assertEqual(self.request(unauthorized_actor, "GET", run_path).status_code, 403)
        replay = self.data(self.request(user_id, "POST", start_path, json=request_body))
        self.assertEqual((replay["run_id"], replay["status"]), (started["run_id"], "completed"))
        messages = self.data(self.request(user_id, "GET", f"{room_path}/messages"))
        self.assertTrue(messages["assistant_available"])
        self.assertEqual(
            [(row["id"], row["content"]) for row in messages["items"] if row["sender_type"] == "assistant"],
            [(result["message"]["id"], self.answer)],
        )
        return started["run_id"]

    def assert_ledger(self, run_id, *, user_id, charged_group, room_group, version, trigger_kind):
        self.assertEqual(len(self.provider_payloads), 1)
        with self.factory() as db:
            run = db.query(EnterpriseAssistantRun).one()
            self.assertEqual((run.group_id, run.billing_attribution_version, run.trigger_kind),
                             (room_group, version, trigger_kind))
            if version == 1:
                self.assertEqual(run.billing_group_id, charged_group)
                self.assertIsNotNone(run.billing_membership_version)
                self.assertEqual(run.billing_user_token_version, 0)
                state = db.query(EnterpriseAssistantRuntimeState).one()
                self.assertEqual(json.loads(state.checkpoint_json)["tools"], [])
                self.assertFalse(self.provider_payloads[0].get("tools"))
                self.search_knowledge.assert_not_called()
                self.search_attachments.assert_not_called()
            reservation = db.query(BillingReservation).one()
            self.assertTrue(reservation.request_key.startswith(f"enterprise-assistant:{run_id}:"))
            self.assertEqual((reservation.status, reservation.billable_kind, reservation.usage_kind),
                             ("settled", "model", "member"))
            self.assertEqual((reservation.enterprise_id, reservation.group_id, reservation.user_id),
                             (151, charged_group, user_id))
            self.assertEqual((reservation.enterprise_wallet_id, reservation.personal_wallet_id),
                             (self.company_wallet_id, None))
            self.assertEqual((reservation.input_tokens, reservation.output_tokens),
                             (self.input_tokens, self.output_tokens))
            self.assertGreater(reservation.actual_milli, 0)
            self.assertEqual(ledger.available_milli(db, self.company_wallet_id),
                             self.initial_milli - reservation.actual_milli)
            self.assertEqual(ledger.available_milli(db, self.personal_wallets[user_id]), self.initial_milli)
            limit = db.query(BillingLimit).filter_by(group_id=charged_group).one()
            self.assertEqual((limit.used_milli, limit.reserved_milli), (reservation.actual_milli, 0))

    def assert_no_run(self):
        self.assertEqual(self.provider_payloads, [])
        with self.factory() as db:
            self.assertEqual(db.query(EnterpriseAssistantRun).count(), 0)
            self.assertEqual(db.query(BillingReservation).count(), 0)

    def test_member_mentions_xiaoling_and_enterprise_is_charged_once(self):
        room_id, room_path = self.open_room(102, "group", group_id=161)
        sent = self.send_question(102, room_path)
        self.assertTrue(sent["assistant_available"])
        run_id = self.assert_completed(102, room_id, room_path, f"{room_path}/assistant-runs",
                                       {"source_message_id": sent["message"]["id"]}, 103)
        self.assert_ledger(run_id, user_id=102, charged_group=161, room_group=161, version=0, trigger_kind="manual")

    def test_company_text_charges_authors_default_group_once(self):
        self.set_default_group()
        room_id, room_path = self.open_room(102, "company")
        start_path, request_body = self.prepare_request(102, room_path)
        self.assertEqual(self.request(103, "POST", start_path, json=request_body).status_code, 403)
        self.assert_no_run()
        run_id = self.assert_completed(102, room_id, room_path, start_path, request_body, 104)
        self.assert_ledger(run_id, user_id=102, charged_group=161, room_group=None, version=1,
                           trigger_kind="manual_text")

    def test_private_text_without_default_group_charges_ungrouped_enterprise_once(self):
        self.add_ungrouped_limit()
        room_id, room_path = self.open_room(103, "direct", other_user_id=102)
        start_path, request_body = self.prepare_request(103, room_path)
        self.assertEqual(self.request(102, "POST", start_path, json=request_body).status_code, 403)
        self.assertEqual(self.request(101, "POST", start_path, json=request_body).status_code, 403)
        self.assertEqual(self.request(101, "GET", f"{room_path}/messages").status_code, 403)
        self.assert_no_run()
        run_id = self.assert_completed(103, room_id, room_path, start_path, request_body, 101)
        self.assert_ledger(run_id, user_id=103, charged_group=None, room_group=None, version=1,
                           trigger_kind="manual_text")

    def test_same_employee_pair_private_chat_isolated_across_enterprises(self):
        self.add_ungrouped_limit()
        now = datetime.now(timezone.utc).replace(tzinfo=None)
        with self.factory.begin() as db:
            order_no = "fixture-second-enterprise-paid"
            db.add(Enterprise(id=152, name="第二隔离企业", owner_id=104, seat_limit=5, status="active",
                              paid_order_id=order_no))
            db.add_all([
                EnterpriseMember(enterprise_id=152, user_id=104, role="owner", status="active"),
                EnterpriseMember(enterprise_id=152, user_id=102, role="member", status="active"),
                EnterpriseMember(enterprise_id=152, user_id=103, role="member", status="active"),
                BillingOrder(order_no=order_no, user_id=104, enterprise_id=152, product="enterprise",
                             amount_fen=6900, quantity=1, channel="alipay", status="paid"),
            ])
            db.flush()
            db.add(BillingPaymentEvent(channel="alipay", trade_id="fixture-second-trade", order_no=order_no,
                                       amount_fen=6900))
            subscription = BillingSubscription(owner_type="enterprise", owner_id=152, product="enterprise",
                                               anchor_at=now, last_end_at=now + timedelta(days=30), next_offset=1)
            wallet = BillingWallet(owner_type="enterprise", owner_id=152)
            db.add_all([subscription, wallet]); db.flush()
            second_wallet_id = wallet.id
            db.add(BillingSubscriptionPeriod(subscription_id=subscription.id, order_no=order_no,
                                             starts_at=now - timedelta(days=1), ends_at=now + timedelta(days=30),
                                             credit_milli=self.initial_milli, seats=5, granted_at=now))
            db.add(BillingCreditBatch(wallet_id=wallet.id, grant_key="fixture-second-enterprise-credit",
                                      kind="purchase", issued_milli=self.initial_milli,
                                      remaining_milli=self.initial_milli, reserved_milli=0,
                                      refund_reserved_milli=0))
            db.add(BillingLimit(limit_key="fixture:second-company-limit", enterprise_id=152, group_id=None,
                                category="normal", period_start=now - timedelta(days=1),
                                period_end=now + timedelta(days=30), limit_milli=self.initial_milli,
                                used_milli=0, reserved_milli=0))

        room_a, path_a = self.open_room(103, "direct", other_user_id=102)
        scope_b = "/api/enterprises/152/conversations"
        room_b = self.data(self.request(103, "POST", scope_b, json={"kind": "direct", "other_user_id": 102}))["id"]
        path_b = f"{scope_b}/{room_b}"
        self.assertNotEqual(room_a, room_b)
        marker_a, marker_b = "甲私聊专属会议背景", "乙私聊专属会议背景"
        for path, marker in ((path_a, marker_a), (path_b, marker_b)):
            self.data(self.request(103, "POST", f"{path}/messages", json={
                "client_message_id": "background", "content": marker,
            }))
        question_a = self.send_question(103, path_a)
        question_b = self.send_question(103, path_b)
        source_a = question_a["message"]["id"]
        source_b = question_b["message"]["id"]
        self.assertNotEqual(source_a, source_b)
        start_a, start_b = f"{path_a}/assistant-runs", f"{path_b}/assistant-runs"
        wrong_scope = self.request(103, "POST", start_a, json={"source_message_id": source_b})
        self.assertIn(wrong_scope.status_code, (403, 404), wrong_scope.text)
        self.assert_no_run()
        started = self.data(self.request(103, "POST", start_a, json={"source_message_id": source_a}))
        result = self.data(self.request(103, "GET", f"{start_a}/{started['run_id']}"))
        self.assertEqual(result["status"], "completed", result)
        self.assertEqual(result["message"]["conversation_id"], room_a)
        self.assertEqual(result["message"]["content"], self.answer)
        wrong_run = self.request(103, "GET", f"{start_b}/{started['run_id']}")
        self.assertIn(wrong_run.status_code, (403, 404), wrong_run.text)
        self.assertEqual(self.request(104, "GET", f"{path_a}/messages").status_code, 403)
        self.assertEqual(self.request(104, "GET", f"{path_b}/messages").status_code, 403)
        self.assertEqual(len(self.provider_payloads), 1)
        provider_input = json.dumps(self.provider_payloads[0], ensure_ascii=False)
        self.assertIn(marker_a, provider_input)
        self.assertNotIn(marker_b, provider_input)
        self.assertNotIn(self.answer, [row["content"] for row in self.data(
            self.request(103, "GET", f"{path_b}/messages"))["items"]])
        with self.factory() as db:
            run = db.query(EnterpriseAssistantRun).one()
            self.assertEqual((run.enterprise_id, run.conversation_id, run.source_message_id, run.initiator_user_id),
                             (151, room_a, source_a, 103))
            self.assertEqual(run.status, "completed")
            reservation = db.query(BillingReservation).one()
            self.assertEqual((reservation.enterprise_id, reservation.enterprise_wallet_id, reservation.user_id,
                              reservation.group_id, reservation.status),
                             (151, self.company_wallet_id, 103, None, "settled"))
            self.assertTrue(reservation.request_key.startswith(f"enterprise-assistant:{started['run_id']}:"))
            self.assertGreater(reservation.actual_milli, 0)
            self.assertEqual(ledger.available_milli(db, self.company_wallet_id),
                             self.initial_milli - reservation.actual_milli)
            self.assertEqual(ledger.available_milli(db, second_wallet_id), self.initial_milli)
            self.assertEqual(ledger.available_milli(db, self.personal_wallets[103]), self.initial_milli)
            second_limit = db.query(BillingLimit).filter_by(enterprise_id=152).one()
            self.assertEqual((second_limit.used_milli, second_limit.reserved_milli), (0, 0))
            source = db.get(EnterpriseChatMessage, source_a)
            self.assertEqual((source.enterprise_id, source.conversation_id, source.sender_id), (151, room_a, 103))
            self.assertEqual(db.query(EnterpriseAssistantRun).filter_by(enterprise_id=152).count(), 0)
            self.assertEqual(db.query(BillingReservation).filter_by(enterprise_id=152).count(), 0)

    def test_grouped_company_author_without_default_is_rejected_before_persistence(self):
        _, room_path = self.open_room(102, "company")
        start_path, request_body = self.prepare_request(102, room_path)
        messages = self.data(self.request(102, "GET", f"{room_path}/messages"))
        self.assertFalse(messages["assistant_available"])
        response = self.request(102, "POST", start_path, json=request_body)
        self.assertEqual((response.status_code, response.json()["code"]), (403, 40361), response.text)
        self.assert_no_run()

    def test_rotated_token_is_rejected_after_http_authentication_and_before_capture(self):
        self.set_default_group()
        _, room_path = self.open_room(102, "company")
        start_path, request_body = self.prepare_request(102, room_path)
        original_start = runtime.run_for_message

        async def rotate_before_start(*args, **kwargs):
            with self.factory.begin() as db:
                db.get(User, 102).token_version = 1
            return await original_start(*args, **kwargs)

        with patch.object(runtime, "run_for_message", rotate_before_start):
            response = self.request(102, "POST", start_path, json=request_body)
        self.assertEqual(response.status_code, 403, response.text)
        self.assertIn("登录状态", response.json()["message"])
        self.assert_no_run()

    def test_private_revocation_after_reservation_cannot_reach_model_or_charge(self):
        self.set_default_group()
        _, room_path = self.open_room(102, "direct", other_user_id=103)
        start_path, request_body = self.prepare_request(102, room_path)
        original_send = billing_runtime_gate.before_stream_send
        reservation_ids = []

        def revoke_before_send(ticket):
            with self.factory.begin() as db:
                reservation = db.query(BillingReservation).filter_by(request_key=ticket["key"]).one()
                self.assertEqual((reservation.status, reservation.group_id), ("reserved", 161))
                reservation_ids.append(reservation.id)
                org.remove_enterprise_member(db, 151, 101, 102)
            return original_send(ticket)

        with patch.object(billing_runtime_gate, "before_stream_send", revoke_before_send):
            started = self.data(self.request(102, "POST", start_path, json=request_body))
        self.assertEqual(started["status"], "queued")
        self.assertEqual(len(reservation_ids), 1)
        self.assertEqual(self.provider_payloads, [])
        self.assertEqual(self.request(102, "GET", f"{start_path}/{started['run_id']}").status_code, 403)
        with self.factory() as db:
            reservation = db.get(BillingReservation, reservation_ids[0])
            self.assertEqual((reservation.status, reservation.usage_state), ("released", "not_sent"))
            self.assertIsNone(reservation.provider_attempt_started_at)
            self.assertEqual(int(reservation.actual_milli or 0), 0)
            self.assertEqual(ledger.available_milli(db, self.company_wallet_id), self.initial_milli)
            self.assertEqual(ledger.available_milli(db, self.personal_wallets[102]), self.initial_milli)
            limit = db.query(BillingLimit).one()
            self.assertEqual((limit.used_milli, limit.reserved_milli), (0, 0))
            run = db.query(EnterpriseAssistantRun).one()
            self.assertNotEqual(run.status, "completed")
            self.assertIsNone(run.response_text)

    def test_company_unexpected_tool_result_never_executes_or_publishes(self):
        self.set_default_group()
        self.provider_output = [{
            "type": "function_call", "id": "fc_test", "call_id": "call_test",
            "name": "ask_user", "arguments": '{"question": "是否继续？"}', "status": "completed",
        }]
        _, room_path = self.open_room(102, "company")
        start_path, request_body = self.prepare_request(102, room_path)
        started = self.data(self.request(102, "POST", start_path, json=request_body))
        result = self.data(self.request(102, "GET", f"{start_path}/{started['run_id']}"))
        self.assertNotIn(result["status"], {"completed", "waiting_input", "waiting_approval"})
        self.assertEqual(len(self.provider_payloads), 1)
        self.assertFalse(self.provider_payloads[0].get("tools"))


if __name__ == "__main__":
    unittest.main(verbosity=2)
