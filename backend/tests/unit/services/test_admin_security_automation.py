"""管理小菱安全自动化：设备记忆、一键审批、签名审批链接、扫码绑定。"""

import json

import pytest

from app.core.exceptions import ForbiddenError
from app.models.agent_governance import ApprovalItem
from app.models.system_config import SystemConfig
from app.services import approval_link_service, approval_service, device_memory_service, wechat_bind_service


def test_device_memory_is_per_account_and_revocable(db, admin_user):
    assert device_memory_service.enabled_for(db, admin_user.id) is False
    device = device_memory_service.register_device(db, admin_user, label="MacBook")
    device_memory_service.set_enabled(db, admin_user.id, True)

    assert device_memory_service.trusted_device(
        db, actor=admin_user, device_token=device["device_token"], client_ip="1.2.3.4",
    ) is True
    assert device_memory_service.trusted_device(
        db, actor=admin_user, device_token="invalid-token", client_ip="1.2.3.4",
    ) is False

    device_memory_service.set_enabled(db, admin_user.id, False)
    assert device_memory_service.trusted_device(
        db, actor=admin_user, device_token=device["device_token"], client_ip="1.2.3.4",
    ) is False
    assert device_memory_service.registered_device(db, admin_user.id, device["device_token"]) is True
    device_memory_service.remove_device(db, admin_user.id, device["id"])
    assert device_memory_service.registered_device(db, admin_user.id, device["device_token"]) is False
    assert device_memory_service.list_devices(db, admin_user.id) == []


def test_bulk_approval_is_super_admin_only(db, admin_user, super_admin_user):
    items = []
    for index in range(2):
        item = ApprovalItem(
            title=f"生产数据删除 {index}",
            action="production.delete",
            resource="database:prod",
            risk_level="critical",
            status="pending",
            decision="escalate",
        )
        items.append(item)
    db.add_all(items)
    db.commit()

    with pytest.raises(ForbiddenError):
        approval_service.bulk_decide(db, admin_user, [item.id for item in items], approve=True)

    result = approval_service.bulk_decide(db, super_admin_user, [item.id for item in items], approve=True)
    assert result["succeeded"] == [item.id for item in items]
    assert result["failed"] == []
    db.expire_all()
    assert {db.get(ApprovalItem, item.id).status for item in items} == {"approved"}


def test_signed_approval_link_is_single_use(db, super_admin_user):
    item = ApprovalItem(
        title="删除核心生产数据",
        action="production.delete",
        resource="database:prod",
        risk_level="critical",
        status="pending",
        decision="escalate",
    )
    db.add(item)
    db.commit()
    links = approval_link_service.build_links(item.id, base_url="https://example.com")
    assert links["approve"].startswith("https://example.com/api/public/approvals/")

    from urllib.parse import parse_qs, urlparse

    query = parse_qs(urlparse(links["approve"]).query)
    result = approval_link_service.consume(
        db,
        item.id,
        "approve",
        expires=int(query["e"][0]),
        token=query["t"][0],
    )
    assert result["decision"] == "approve"
    with pytest.raises(Exception):
        approval_link_service.consume(
            db,
            item.id,
            "approve",
            expires=int(query["e"][0]),
            token=query["t"][0],
        )


def test_wechat_scan_binding_persists_secret_encrypted(db, monkeypatch):
    session = wechat_bind_service.create_binding(
        db, provider="wecom_webhook", base_url="https://example.com",
    )
    assert session["qr_content"].endswith(session["token"])

    result = wechat_bind_service.complete_binding(
        db,
        session["token"],
        provider="wecom_webhook",
        target="https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=test-key",
        topic_or_uid="ops",
    )
    assert result["bound"] is True

    state_row = (
        db.query(SystemConfig)
        .filter(SystemConfig.config_key == "autoloop_state")
        .first()
    )
    assert state_row is not None
    state = json.loads(state_row.config_value)
    assert state["wechat_push"]["enabled"] is True
    assert state["wechat_push"]["target"].startswith("gAAAA")
    assert "test-key" not in state_row.config_value

    with pytest.raises(Exception):
        wechat_bind_service.complete_binding(
            db,
            session["token"],
            provider="wecom_webhook",
            target="https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=another",
        )
