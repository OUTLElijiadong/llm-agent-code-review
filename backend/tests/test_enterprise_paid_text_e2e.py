"""Paid enterprise group chat through the real API, queue, and ledger with no network."""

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
    BillingReservation,
    BillingSubscription,
    BillingSubscriptionPeriod,
    BillingWallet,
)
from app.models.enterprise_chat import EnterpriseAssistantRun
from app.models.enterprise_org import Enterprise, EnterpriseGroup, EnterpriseGroupMember, EnterpriseMember
from app.models.user import User
from app.services import billing_ledger_service as ledger
from app.services.agent_responses_service import NativeResponsesTransport
from app.services.billing_rate_catalog_service import seed_test_baseline
from app.services.enterprise_assistant_runtime_service import EnterpriseAssistantToolExecutor


class EnterprisePaidTextE2ETest(unittest.TestCase):
    def test_member_mentions_xiaoling_and_enterprise_is_charged_once(self):
        model = "deepseek-v4-flash"
        answer = "会议结论：先完成验证。"
        input_tokens, output_tokens = 20, 12
        initial_milli = 1_000_000

        storage = tempfile.TemporaryDirectory()
        self.addCleanup(storage.cleanup)
        engine = create_engine(f"sqlite:///{Path(storage.name) / 'prism-test.sqlite'}")
        self.addCleanup(engine.dispose)
        load_all_models()
        Base.metadata.create_all(engine)
        factory = sessionmaker(bind=engine, expire_on_commit=False, autoflush=False)
        now = datetime.now(timezone.utc).replace(tzinfo=None)
        with factory.begin() as db:
            seed_test_baseline(db)
            db.add_all([
                User(id=101, username="e2e-owner", password="fixture", role="user", status=1),
                User(id=102, username="e2e-member", password="fixture", role="user", status=1),
                User(id=103, username="e2e-other-member", password="fixture", role="user", status=1),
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
            personal_wallet = BillingWallet(owner_type="user", owner_id=102)
            db.add_all([subscription, company_wallet, personal_wallet])
            db.flush()
            company_wallet_id, personal_wallet_id = company_wallet.id, personal_wallet.id
            db.add(BillingSubscriptionPeriod(subscription_id=subscription.id, order_no=order_no,
                                             starts_at=now - timedelta(days=1), ends_at=now + timedelta(days=30),
                                             credit_milli=initial_milli, seats=5, granted_at=now))
            for wallet in (company_wallet, personal_wallet):
                db.add(BillingCreditBatch(wallet_id=wallet.id, grant_key=f"fixture-{wallet.id}", kind="purchase",
                                          issued_milli=initial_milli, remaining_milli=initial_milli,
                                          reserved_milli=0, refund_reserved_milli=0))
            db.add(BillingLimit(limit_key="fixture:paid-group", enterprise_id=151, group_id=161, category="normal",
                                period_start=now - timedelta(days=1), period_end=now + timedelta(days=30),
                                limit_milli=initial_milli, used_milli=0, reserved_milli=0))

        def get_test_db():
            with factory() as db:
                yield db

        provider_payloads = []

        async def fake_stream(transport, payload):
            provider_payloads.append(payload)
            event = {"type": "response.completed", "response": {
                "id": "resp_test_group_text",
                "status": "completed",
                "model": model,
                "output": [{"type": "message", "role": "assistant",
                            "content": [{"type": "output_text", "text": answer}]}],
                "usage": {"input_tokens": input_tokens, "output_tokens": output_tokens},
            }}
            if transport._event_sink:
                await transport._event_sink(event)
            yield event

        client = TestClient(app)
        self.addCleanup(client.close)
        headers = {"Authorization": f"Bearer {create_access_token(102, 'user')}"}
        other_headers = {"Authorization": f"Bearer {create_access_token(103, 'user')}"}
        scope = "/api/enterprises/151/conversations"

        def data(response):
            self.assertEqual(response.status_code, 200, response.text)
            return response.json()["data"]

        with (
            patch.dict(app.dependency_overrides, {get_db: get_test_db}),
            patch.object(settings, "billing_commercial_metering_ready", True),
            patch.object(settings, "enforce_ai_base_url_dns_check", False),
            patch.object(settings, "deepseek_api_key", "isolated-test-key"),
            patch.object(settings, "deepseek_orchestrator_model", model),
            patch.object(NativeResponsesTransport, "_stream_without_billing", fake_stream),
            patch.object(EnterpriseAssistantToolExecutor, "execute",
                         side_effect=AssertionError("纯文本不应执行工具")) as execute_tool,
        ):
            room = data(client.post(scope, headers=headers, json={"kind": "group", "group_id": 161}))
            room_path = f"{scope}/{room['id']}"
            sent = data(client.post(f"{room_path}/messages", headers=headers, json={
                "client_message_id": "test-group-question", "content": "@小菱 请用一句话总结会议",
            }))
            self.assertTrue(sent["assistant_available"])
            self.assertEqual(sent["message"]["sender_id"], 102)

            start_path = f"{room_path}/assistant-runs"
            request_body = {"source_message_id": sent["message"]["id"]}
            started = data(client.post(start_path, headers=headers, json=request_body))
            self.assertEqual(started["status"], "queued")
            run_path = f"{start_path}/{started['run_id']}"
            result = data(client.get(run_path, headers=headers))
            self.assertEqual(result["status"], "completed", result)
            self.assertEqual(result["message"]["content"], answer)
            self.assertEqual(result["message"]["conversation_id"], room["id"])
            self.assertEqual(client.get(run_path, headers=other_headers).status_code, 403)
            replay = data(client.post(start_path, headers=headers, json=request_body))
            self.assertEqual(replay["run_id"], started["run_id"])
            self.assertEqual(replay["status"], "completed")
            rows = data(client.get(f"{room_path}/messages", headers=headers))["items"]
            self.assertEqual(
                [(row["id"], row["content"]) for row in rows if row["sender_type"] == "assistant"],
                [(result["message"]["id"], answer)],
            )
            execute_tool.assert_not_called()

        self.assertEqual(len(provider_payloads), 1)
        with factory() as db:
            self.assertEqual(db.query(EnterpriseAssistantRun).count(), 1)
            reservation = db.query(BillingReservation).one()
            self.assertTrue(reservation.request_key.startswith(f"enterprise-assistant:{started['run_id']}:"))
            self.assertEqual((reservation.status, reservation.billable_kind, reservation.usage_kind),
                             ("settled", "model", "member"))
            self.assertEqual((reservation.enterprise_id, reservation.group_id, reservation.user_id), (151, 161, 102))
            self.assertEqual((reservation.enterprise_wallet_id, reservation.personal_wallet_id), (company_wallet_id, None))
            self.assertEqual((reservation.input_tokens, reservation.output_tokens), (input_tokens, output_tokens))
            self.assertGreater(reservation.actual_milli, 0)
            self.assertEqual(ledger.available_milli(db, company_wallet_id), initial_milli - reservation.actual_milli)
            self.assertEqual(ledger.available_milli(db, personal_wallet_id), initial_milli)
            limit = db.query(BillingLimit).one()
            self.assertEqual((limit.used_milli, limit.reserved_milli), (reservation.actual_milli, 0))


if __name__ == "__main__":
    unittest.main(verbosity=2)
