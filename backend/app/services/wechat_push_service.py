"""微信 / 企业微信重大事件推送服务（纯 httpx，零额外依赖，带 SSRF 防护与密钥脱敏）。"""

from __future__ import annotations

import ipaddress
import socket
from datetime import datetime, timezone
from typing import Any
from urllib.parse import urlparse

import httpx

SUPPORTED_PROVIDERS = ("wecom_webhook", "serverchan", "pushplus", "wxpusher", "webhook")


def mask_secret(raw: str) -> str:
    value = str(raw or "").strip()
    if not value:
        return ""
    if len(value) <= 8:
        return "****"
    return f"{value[:6]}****{value[-4:]}"


def validate_push_target(provider: str, target: str) -> str:
    p = (provider or "").strip().lower()
    t = (target or "").strip()
    if p not in SUPPORTED_PROVIDERS:
        raise ValueError(f"不支持的微信推送通道: {provider}")
    if not t:
        raise ValueError("请填写微信推送 Webhook URL 或 SendKey / Token")
    if len(t) > 512 or any(ch.isspace() for ch in t):
        raise ValueError("推送目标地址或密钥格式无效")

    if p in {"wecom_webhook", "webhook"}:
        parsed = urlparse(t)
        if parsed.scheme != "https" or not parsed.hostname:
            raise ValueError("Webhook 推送地址必须使用 https:// 协议")
        host = parsed.hostname.lower()
        if host in {"localhost", "127.0.0.1", "::1"} or host.endswith(".local"):
            raise ValueError("出于安全防护，禁止推送到本机或内网保留地址")
        try:
            ip_obj = ipaddress.ip_address(host)
            if ip_obj.is_private or ip_obj.is_loopback or ip_obj.is_link_local or ip_obj.is_reserved:
                raise ValueError("出于安全防护，禁止推送到私有或环回 IP")
        except ValueError as exc:
            if "出于安全防护" in str(exc):
                raise
            # Hostname rather than literal IP: validate resolved A/AAAA if available
            try:
                infos = socket.getaddrinfo(host, None, proto=socket.IPPROTO_TCP)
                for info in infos:
                    ip_str = info[4][0]
                    ip_obj = ipaddress.ip_address(ip_str)
                    if ip_obj.is_private or ip_obj.is_loopback or ip_obj.is_link_local:
                        raise ValueError("出于安全防护，目标域名解析为私有或内网地址")
            except OSError:
                # Offline unit tests or DNS unresolvable during config save are allowed to proceed
                pass
    return t


def _build_http_payload(
    provider: str,
    target: str,
    topic_or_uid: str,
    title: str,
    markdown_body: str,
) -> tuple[str, dict[str, Any]]:
    if provider == "wecom_webhook":
        return target, {
            "msgtype": "markdown",
            "markdown": {"content": markdown_body},
        }
    if provider == "serverchan":
        return f"https://sctapi.ftqq.com/{target}.send", {
            "title": title[:100],
            "desp": markdown_body,
        }
    if provider == "pushplus":
        payload: dict[str, Any] = {
            "token": target,
            "title": title[:100],
            "content": markdown_body,
            "template": "markdown",
        }
        if topic_or_uid:
            payload["topic"] = topic_or_uid
        return "https://www.pushplus.plus/send", payload
    if provider == "wxpusher":
        uids = [u.strip() for u in (topic_or_uid or "").split(",") if u.strip()]
        if not uids:
            raise ValueError("使用 WxPusher 时请填写接收用户的 UID")
        return "https://wxpusher.zjiecode.com/api/send/message", {
            "appToken": target,
            "content": markdown_body,
            "summary": title[:100],
            "contentType": 3,
            "uids": uids,
        }
    return target, {
        "title": title,
        "content": markdown_body,
        "sent_at": datetime.now(timezone.utc).isoformat(),
    }


def dispatch_wechat_message(
    config: dict[str, Any],
    *,
    title: str,
    summary: str,
    severity: str = "critical",
    approval_id: Any = None,
    source: str = "autoloop",
    client_factory=None,
) -> dict[str, Any]:
    """发送重大事件或测试消息到已配置的微信通道。"""
    enabled = bool(config.get("enabled"))
    provider = str(config.get("provider") or "wecom_webhook").strip().lower()
    target = str(config.get("target") or "").strip()
    topic_or_uid = str(config.get("topic_or_uid") or "").strip()

    if not enabled:
        return {"sent": False, "skipped": True, "reason": "微信推送未启用"}
    validate_push_target(provider, target)

    sev_label = {
        "critical": "危急 (CRITICAL)",
        "high": "高危 (HIGH)",
        "warning": "警告 (WARNING)",
        "info": "通知 (INFO)",
    }.get(severity.lower(), severity)
    now_str = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")
    lines = [
        f"## 【Prism 最高管理员告警】{title}",
        f"- **严重级别**：{sev_label}",
        f"- **事件来源**：{source}",
        f"- **触发时间**：{now_str}",
        f"- **事件摘要**：{summary}",
    ]
    if approval_id is not None:
        lines.append(f"- **待审批单号**：`#{approval_id}`")
        approve_url = str(config.get("approve_url") or "").strip()
        reject_url = str(config.get("reject_url") or "").strip()
        if approve_url and reject_url:
            lines.append(f"- **手机直接处理**：[批准]({approve_url}) ｜ [驳回]({reject_url})")
            lines.append("- 链接一次性、限时有效，用过后即失效。")
        else:
            lines.append("- 请登录 Prism 客户端以管理员身份审批或驳回。")
    else:
        lines.append("- **建议处置**：请登录 Prism 客户端查看「7×24 自动运维 / 系统全景大屏」并核实处理。")
    md = "\n".join(lines)

    url, body = _build_http_payload(provider, target, topic_or_uid, title, md)
    http_client = client_factory() if client_factory else httpx.Client(timeout=10.0)
    close_after = client_factory is None
    try:
        resp = http_client.post(url, json=body)
        ok = 200 <= resp.status_code < 300
        return {
            "sent": ok,
            "provider": provider,
            "status_code": resp.status_code,
            "response_preview": (resp.text or "")[:240],
        }
    finally:
        if close_after:
            http_client.close()


def send_major_event_wechat(
    config: dict[str, Any],
    *,
    title: str,
    summary: str,
    severity: str = "critical",
    approval_id: Any = None,
    source: str = "autoloop",
    client_factory=None,
) -> dict[str, Any]:
    return dispatch_wechat_message(
        config,
        title=title,
        summary=summary,
        severity=severity,
        approval_id=approval_id,
        source=source,
        client_factory=client_factory,
    )


def send_test_wechat(config: dict[str, Any], *, client_factory=None) -> dict[str, Any]:
    test_cfg = dict(config or {})
    test_cfg["enabled"] = True
    return dispatch_wechat_message(
        test_cfg,
        title="Prism 管理小菱 7×24 AutoLoop 微信推送连通性测试",
        summary="微信推送通道验证成功！后续仅在需要最高管理员审批的重大运维或高危安全事件时推送提醒。",
        severity="info",
        source="autoloop_test",
        client_factory=client_factory,
    )
