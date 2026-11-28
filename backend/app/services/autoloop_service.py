"""管理小菱 GitHub Agent AutoLoop 7×24 自主运维与攻防闭环引擎。

参考 GitHub 开源 AutoLoop / Ops-Agent 模式：
Observe(观测) -> Plan(分级决策) -> Act(白名单自主执行/攻防封禁) -> Verify(校验留存/回退) -> Escalate(仅重大事件推送超管弹窗与微信)。
"""

from __future__ import annotations

import hashlib
import json
import threading
import time
from copy import deepcopy
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Optional

from loguru import logger
import httpx
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.database import SessionLocal
from app.models.agent_governance import AgentAlert, ApprovalItem
from app.models.system_config import SystemConfig
from app.models.user import User
from app.utils.api_resolver import decrypt_api_key, encrypt_api_key
from app.services import ops_service, wechat_push_service

_STATE_LOCK = threading.RLock()
_SCHEDULER_STOP = threading.Event()
_SCHEDULER_THREAD: Optional[threading.Thread] = None

_DEFAULT_PROGRAMS: list[dict[str, Any]] = [
    {
        "id": "host_health_self_heal",
        "name": "宿主机与服务健康 7×24 自愈循环",
        "goal": "持续巡检宿主机 CPU/内存/磁盘及核心容器，常规阈值超限自动触发白名单清理或服务恢复，并校验恢复指标。",
        "eval_check": "ops_service:status+verify_backup",
        "autonomy": "auto",
        "max_iterations": 3,
        "enabled": True,
    },
    {
        "id": "secops_auto_defense",
        "name": "自动化网络攻防与恶意 IP 实时拦截",
        "goal": "聚合 SSH 爆破/Nginx 攻击/DB 异常传感器候选，高置信度威胁自动执行安全封禁，危及业务需审批的重大入侵事件升级提醒超管。",
        "eval_check": "secops:candidates+auto_block",
        "autonomy": "auto",
        "max_iterations": 5,
        "enabled": True,
    },
    {
        "id": "major_approval_gate",
        "name": "重大高危事件网关（弹窗 + 微信直达超管）",
        "goal": "涉及数据库恢复、应用回滚、连续重启失败或待人工审批的高危动作，创建超级管理员未读弹窗并通过微信推送通知。",
        "eval_check": "approval_items:pending+critical_alerts",
        "autonomy": "approval_required",
        "max_iterations": 1,
        "enabled": True,
    },
]



# 状态持久化键。配置与微信密钥存在 system_config，不再落容器内的 JSON 文件。
_STATE_CONFIG_KEY = "autoloop_state"
_SECRET_KEYS = ("target",)

def _default_state() -> dict[str, Any]:
    return {
        "framework": "github-agent-autoloop-v1",
        "enabled": bool(getattr(settings, "autoloop_enabled", True)),
        "interval_seconds": int(getattr(settings, "autoloop_interval_seconds", 300)),
        "max_iterations_per_cycle": 3,
        "auto_remediate_ops": bool(getattr(settings, "autoloop_auto_remediate_ops", True)),
        "auto_secops_defense": bool(getattr(settings, "autoloop_auto_secops_defense", True)),
        "major_only_notify": True,
        "desktop_popup_enabled": True,
        "wechat_push": {
            "enabled": bool(getattr(settings, "autoloop_wechat_enabled", False)),
            "provider": str(getattr(settings, "autoloop_wechat_provider", "wecom_webhook") or "wecom_webhook"),
            "target": str(getattr(settings, "autoloop_wechat_target", "") or ""),
            "topic_or_uid": str(getattr(settings, "autoloop_wechat_topic", "") or ""),
        },
        "programs": deepcopy(_DEFAULT_PROGRAMS),
        "stats": {
            "cycles_total": 0,
            "auto_resolved_total": 0,
            "auto_blocked_total": 0,
            "major_escalated_total": 0,
            "last_cycle_at": None,
            "last_cycle_status": "idle",
        },
        "ledger": [],
        "escalated_fingerprints": [],
    }


def _state_file() -> Path:
    """旧版容器内 JSON 路径，仅用于一次性迁移。"""
    configured = str(getattr(settings, "autoloop_state_path", "data/autoloop_state.json") or "data/autoloop_state.json")
    return Path(configured)


def _encrypt_secrets(state: dict[str, Any]) -> dict[str, Any]:
    """落库前加密微信密钥，明文不进数据库。"""
    stored = deepcopy(state)
    wp = stored.get("wechat_push")
    if isinstance(wp, dict):
        for key in _SECRET_KEYS:
            value = str(wp.get(key) or "")
            if value and not value.startswith("gAAAA"):
                wp[key] = encrypt_api_key(value)
    return stored


def _decrypt_secrets(state: dict[str, Any]) -> dict[str, Any]:
    """读出后解密微信密钥；解密失败按未配置处理，不抛给调用方。"""
    wp = state.get("wechat_push")
    if isinstance(wp, dict):
        for key in _SECRET_KEYS:
            value = str(wp.get(key) or "")
            if value.startswith("gAAAA"):
                wp[key] = decrypt_api_key(value) or ""
    return state


def _merge_loaded(base: dict[str, Any], loaded: dict[str, Any]) -> None:
    for key in (
        "enabled",
        "interval_seconds",
        "max_iterations_per_cycle",
        "auto_remediate_ops",
        "auto_secops_defense",
        "major_only_notify",
        "desktop_popup_enabled",
    ):
        if key in loaded:
            base[key] = loaded[key]
    if isinstance(loaded.get("wechat_push"), dict):
        base["wechat_push"].update(loaded["wechat_push"])
    if isinstance(loaded.get("programs"), list) and loaded["programs"]:
        base["programs"] = loaded["programs"]
    if isinstance(loaded.get("stats"), dict):
        base["stats"].update(loaded["stats"])
    if isinstance(loaded.get("ledger"), list):
        base["ledger"] = loaded["ledger"][:100]
    if isinstance(loaded.get("escalated_fingerprints"), list):
        base["escalated_fingerprints"] = loaded["escalated_fingerprints"][-200:]


def _read_legacy_file() -> Optional[dict[str, Any]]:
    path = _state_file()
    if not path.exists():
        return None
    try:
        loaded = json.loads(path.read_text(encoding="utf-8"))
    except Exception as exc:  # noqa: BLE001 - 旧文件损坏不应阻断启动
        logger.warning(f"[autoloop] 读取旧状态文件失败: {exc}")
        return None
    return loaded if isinstance(loaded, dict) else None


def _load_state(db: Optional[Session] = None) -> dict[str, Any]:
    """从 MySQL 读状态；库里没有时把旧 JSON 文件一次性迁进来。

    传入会话时用调用方的库（测试与请求内复用），否则自建会话。
    """
    with _STATE_LOCK:
        base = _default_state()
        own_session = db is None
        if own_session:
            db = SessionLocal()
        try:
            row = db.query(SystemConfig).filter(SystemConfig.config_key == _STATE_CONFIG_KEY).first()
            if row is not None and row.config_value:
                loaded = json.loads(row.config_value)
                if isinstance(loaded, dict):
                    _merge_loaded(base, _decrypt_secrets(loaded))
                    return base
            legacy = _read_legacy_file()
            if legacy:
                _merge_loaded(base, legacy)
                _write_state(db, base)
                logger.info("[autoloop] 已把容器内 JSON 状态迁移到 MySQL")
        except Exception as exc:  # noqa: BLE001 - 读库失败回落默认，不阻断
            logger.warning(f"[autoloop] 读取状态失败，使用默认配置: {exc}")
        finally:
            if own_session:
                db.close()
        return base


def _write_state(db: Session, state: dict[str, Any]) -> None:
    payload = json.dumps(_encrypt_secrets(state), ensure_ascii=False)
    row = db.query(SystemConfig).filter(SystemConfig.config_key == _STATE_CONFIG_KEY).first()
    if row is None:
        db.add(SystemConfig(config_key=_STATE_CONFIG_KEY, config_value=payload))
    else:
        row.config_value = payload
    db.commit()


def _save_state(state: dict[str, Any], db: Optional[Session] = None) -> None:
    with _STATE_LOCK:
        own_session = db is None
        if own_session:
            db = SessionLocal()
        try:
            _write_state(db, state)
        finally:
            if own_session:
                db.close()


def _public_view(db: Optional[Session], state: dict[str, Any]) -> dict[str, Any]:
    wp = state.get("wechat_push") or {}
    pending_major_count = 0
    unread_critical_count = 0
    if db is not None:
        try:
            pending_major_count = int(
                db.query(ApprovalItem.id).filter(ApprovalItem.status == "pending").count()
            )
            unread_critical_count = int(
                db.query(AgentAlert.id)
                .filter(
                    AgentAlert.status == "open",
                    AgentAlert.read_at.is_(None),
                    AgentAlert.severity.in_(("high", "critical")),
                )
                .count()
            )
        except Exception:
            pass

    target = str(wp.get("target") or "")
    return {
        "framework": state.get("framework", "github-agent-autoloop-v1"),
        "backend_deployed": True,
        "enabled": bool(state.get("enabled")),
        "interval_seconds": int(state.get("interval_seconds") or 300),
        "max_iterations_per_cycle": int(state.get("max_iterations_per_cycle") or 3),
        "auto_remediate_ops": bool(state.get("auto_remediate_ops", True)),
        "auto_secops_defense": bool(state.get("auto_secops_defense", True)),
        "major_only_notify": bool(state.get("major_only_notify", True)),
        "desktop_popup_enabled": bool(state.get("desktop_popup_enabled", True)),
        "wechat_push": {
            "enabled": bool(wp.get("enabled")),
            "provider": wp.get("provider") or "wecom_webhook",
            "target_configured": bool(target),
            "target_masked": wechat_push_service.mask_secret(target),
            "topic_or_uid": wp.get("topic_or_uid") or "",
        },
        "stats": deepcopy(state.get("stats") or {}),
        "pending_major_count": pending_major_count,
        "unread_critical_count": unread_critical_count,
        "programs": deepcopy(state.get("programs") or []),
        "ledger": deepcopy((state.get("ledger") or [])[:30]),
    }


def get_status(db: Optional[Session] = None) -> dict[str, Any]:
    return _public_view(db, _load_state(db))


def update_config(db: Session, payload: dict[str, Any]) -> dict[str, Any]:
    with _STATE_LOCK:
        state = _load_state(db)
        for bool_key in (
            "enabled",
            "auto_remediate_ops",
            "auto_secops_defense",
            "major_only_notify",
            "desktop_popup_enabled",
        ):
            if bool_key in payload and payload[bool_key] is not None:
                state[bool_key] = bool(payload[bool_key])
        if "interval_seconds" in payload and payload["interval_seconds"] is not None:
            interval = int(payload["interval_seconds"])
            if not 60 <= interval <= 3600:
                raise ValueError("巡检间隔必须在 60 到 3600 秒之间")
            state["interval_seconds"] = interval
        if "max_iterations_per_cycle" in payload and payload["max_iterations_per_cycle"] is not None:
            iters = int(payload["max_iterations_per_cycle"])
            if not 1 <= iters <= 10:
                raise ValueError("单轮最大迭代次数必须在 1 到 10 之间")
            state["max_iterations_per_cycle"] = iters

        if isinstance(payload.get("wechat_push"), dict):
            wp_in = payload["wechat_push"]
            wp = state["wechat_push"]
            if "provider" in wp_in and wp_in["provider"]:
                provider = str(wp_in["provider"]).strip().lower()
                if provider not in wechat_push_service.SUPPORTED_PROVIDERS:
                    raise ValueError(f"不支持的微信推送通道: {provider}")
                wp["provider"] = provider
            if "target" in wp_in and str(wp_in["target"] or "").strip():
                raw_target = str(wp_in["target"]).strip()
                # Skip updating secret if caller sent a masked placeholder back
                if "****" not in raw_target:
                    wechat_push_service.validate_push_target(wp["provider"], raw_target)
                    wp["target"] = raw_target
            if "topic_or_uid" in wp_in and wp_in["topic_or_uid"] is not None:
                wp["topic_or_uid"] = str(wp_in["topic_or_uid"]).strip()[:120]
            if "enabled" in wp_in and wp_in["enabled"] is not None:
                enable_wp = bool(wp_in["enabled"])
                if enable_wp:
                    wechat_push_service.validate_push_target(wp["provider"], wp.get("target") or "")
                wp["enabled"] = enable_wp

        _save_state(state, db)
        return _public_view(db, state)


def upsert_program(db: Session, payload: dict[str, Any], program_id: Optional[str] = None) -> dict[str, Any]:
    with _STATE_LOCK:
        state = _load_state(db)
        pid = (program_id or str(payload.get("id") or "")).strip()
        if not pid or len(pid) > 64:
            raise ValueError("AutoLoop 程序编码无效")
        programs = state.setdefault("programs", [])
        existing = next((p for p in programs if p.get("id") == pid), None)
        entry = existing or {
            "id": pid,
            "name": str(payload.get("name") or pid).strip()[:120],
            "goal": str(payload.get("goal") or "").strip()[:500],
            "eval_check": str(payload.get("eval_check") or "ops_service:status").strip()[:120],
            "autonomy": "approval_required" if payload.get("autonomy") == "approval_required" else "auto",
            "max_iterations": max(1, min(10, int(payload.get("max_iterations") or 3))),
            "enabled": bool(payload.get("enabled", True)),
        }
        if existing:
            for field in ("name", "goal", "eval_check"):
                if payload.get(field):
                    entry[field] = str(payload[field]).strip()[:500]
            if payload.get("autonomy") in {"auto", "approval_required"}:
                entry["autonomy"] = payload["autonomy"]
            if payload.get("max_iterations") is not None:
                entry["max_iterations"] = max(1, min(10, int(payload["max_iterations"])))
            if payload.get("enabled") is not None:
                entry["enabled"] = bool(payload["enabled"])
        else:
            programs.append(entry)
        _save_state(state, db)
        return _public_view(db, state)


def _find_super_admin_id(db: Session) -> Optional[int]:
    row = db.query(User.id).filter(User.username == "admin", User.role == "super_admin", User.status == 1).first()
    if row:
        return int(row[0])
    fallback = db.query(User.id).filter(User.role == "super_admin", User.status == 1).first()
    return int(fallback[0]) if fallback else None


def _llm_root_cause_diagnosis(title: str, summary: str, category: str) -> str:
    """在出现未自愈或重大运维安全事件时，按需调用已配置的大模型生成简明根因研判与处置建议；无密钥或超时静默降级。"""
    api_key = str(getattr(settings, "deepseek_api_key", "") or "").strip()
    base_url = str(getattr(settings, "deepseek_base_url", "") or "").strip().rstrip("/")
    model = str(getattr(settings, "deepseek_model", "") or "deepseek-chat").strip() or "deepseek-chat"
    if not api_key or not base_url:
        return ""
    endpoint = f"{base_url}/chat/completions" if base_url.endswith("/v1") else f"{base_url}/v1/chat/completions"
    prompt = (
        f"你是 Prism 平台 7x24 管理小菱运维智能体。请针对以下重大事件给出 2 句以内的中文根因研判与建议操作：\n"
        f"类别: {category}\n标题: {title}\n摘要: {summary}"
    )
    try:
        with httpx.Client(timeout=8.0, trust_env=False) as client:
            resp = client.post(
                endpoint,
                headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
                json={
                    "model": model,
                    "messages": [{"role": "user", "content": prompt}],
                    "temperature": 0.2,
                    "max_tokens": 180,
                },
            )
        if resp.status_code >= 400:
            return ""
        data = resp.json()
        choices = data.get("choices") or []
        if not choices:
            return ""
        content = str(((choices[0] or {}).get("message") or {}).get("content") or "").strip()
        return content[:320]
    except Exception as exc:
        logger.debug(f"[autoloop] LLM 根因研判跳过: {exc}")
        return ""


def _raise_major_alert_and_push(
    db: Session,
    state: dict[str, Any],
    *,
    fingerprint: str,
    title: str,
    summary: str,
    category: str,
    approval_id: Optional[int] = None,
    wechat_sender: Callable[..., dict[str, Any]] = wechat_push_service.send_major_event_wechat,
    llm_analyzer: Optional[Callable[[str, str, str], str]] = None,
) -> bool:
    seen = set(state.get("escalated_fingerprints") or [])
    if fingerprint in seen:
        return False

    analyzer = llm_analyzer if llm_analyzer is not None else _llm_root_cause_diagnosis
    diagnosis = ""
    try:
        diagnosis = str(analyzer(title, summary, category) or "").strip()
    except Exception:
        diagnosis = ""

    enriched_summary = f"{summary}\n[小菱 AI 根因诊断] {diagnosis}" if diagnosis else summary

    super_admin_id = _find_super_admin_id(db)
    if state.get("desktop_popup_enabled", True) and super_admin_id is not None:
        existing_alert = (
            db.query(AgentAlert)
            .filter(AgentAlert.fingerprint == fingerprint, AgentAlert.status == "open")
            .first()
        )
        if not existing_alert:
            alert = AgentAlert(
                alert_type="autoloop_major_event",
                severity="critical",
                status="open",
                title=title[:200],
                detail_json=json.dumps(
                    {
                        "summary": enriched_summary,
                        "diagnosis": diagnosis or None,
                        "approval_id": approval_id,
                        "source": "agent_autoloop",
                    },
                    ensure_ascii=False,
                ),
                category=category[:40],
                source="autoloop",
                user_id=super_admin_id,
                read_at=None,
                fingerprint=fingerprint[:120],
            )
            db.add(alert)
            db.flush()

    wp = state.get("wechat_push") or {}
    if wp.get("enabled"):
        try:
            if approval_id is not None:
                from app.services import approval_link_service

                base_url = str(getattr(settings, "secops_public_base_url", "") or "").strip()
                if base_url:
                    links = approval_link_service.build_links(int(approval_id), base_url=base_url)
                    wp = {**wp, "approve_url": links["approve"], "reject_url": links["reject"]}
            wechat_sender(
                wp,
                title=title,
                summary=enriched_summary,
                severity="critical",
                approval_id=approval_id,
                source="Agent AutoLoop 7x24",
            )
        except Exception as exc:
            logger.warning(f"[autoloop] 微信推送重大事件失败: {exc}")

    seen_list = list(state.get("escalated_fingerprints") or [])
    seen_list.append(fingerprint)
    state["escalated_fingerprints"] = seen_list[-200:]
    return True


def run_autoloop_cycle(
    db: Session,
    *,
    trigger: str = "manual",
    ops_executor: Callable[..., dict[str, Any]] | None = None,
    secops_sensor: Callable[[Session], dict[str, Any]] | None = None,
    secops_blocker: Callable[..., dict[str, Any]] | None = None,
    wechat_sender: Callable[..., dict[str, Any]] = wechat_push_service.send_major_event_wechat,
    llm_analyzer: Callable[[str, str, str], str] | None = None,
) -> dict[str, Any]:
    """执行单轮 Observe -> Plan -> Act -> Verify -> Escalate 闭环循环。"""
    with _STATE_LOCK:
        state = _load_state(db)
        now_iso = datetime.now(timezone.utc).isoformat()
        exec_fn = ops_executor or (lambda action, params=None: ops_service.execute(
            db, None, action=action, params=params or {}, request_id=f"autoloop:{int(time.time()*1000)}:{action}", source="scheduler"
        ))

        cycle_steps: list[dict[str, Any]] = []
        auto_resolved = 0
        auto_blocked = 0
        major_escalated = 0

        # PHASE 1 & 2: OBSERVE + PLAN + ACT + VERIFY (Host Ops)
        if state.get("auto_remediate_ops", True):
            try:
                status_res = exec_fn("status", {})
                disk_pct = float(status_res.get("disk_percent") or 0)
                mem_pct = float(status_res.get("memory_percent") or 0)
                if disk_pct >= 88.0:
                    exec_fn("cleanup", {})
                    verify_res = exec_fn("status", {})
                    after_disk = float(verify_res.get("disk_percent") or disk_pct)
                    outcome = "kept" if after_disk < disk_pct else "escalated"
                    if outcome == "kept":
                        auto_resolved += 1
                    else:
                        fp = hashlib.sha256(f"disk_high:{int(after_disk)}".encode()).hexdigest()[:24]
                        if _raise_major_alert_and_push(
                            db,
                            state,
                            fingerprint=f"autoloop:disk:{fp}",
                            title=f"宿主机磁盘占用告警 ({after_disk:.1f}%)",
                            summary=f"AutoLoop 已自动执行 cleanup，但磁盘占用仍为 {after_disk:.1f}%（高于 88% 安全阈值），请最高管理员接入核查或审批扩容。",
                            category="ops_storage",
                            wechat_sender=wechat_sender,
                            llm_analyzer=llm_analyzer,
                        ):
                            major_escalated += 1
                    cycle_steps.append({
                        "at": now_iso,
                        "phase": "ops_self_heal",
                        "action": "cleanup",
                        "verdict": outcome,
                        "summary": f"磁盘 {disk_pct:.1f}% -> {after_disk:.1f}%",
                    })
                else:
                    cycle_steps.append({
                        "at": now_iso,
                        "phase": "observe",
                        "action": "host_status",
                        "verdict": "kept",
                        "summary": f"主机健康正常 (Disk {disk_pct:.1f}%, Mem {mem_pct:.1f}%)",
                    })
            except Exception as exc:
                cycle_steps.append({
                    "at": now_iso,
                    "phase": "observe",
                    "action": "host_status",
                    "verdict": "skipped",
                    "summary": f"宿主机执行器未接入或暂不可达: {str(exc)[:120]}",
                })

        # PHASE 3: SECOPS AUTO DEFENSE
        if state.get("auto_secops_defense", True):
            try:
                if secops_sensor is not None:
                    cand_data = secops_sensor(db)
                else:
                    from app.services import secops_service

                    cand_fn = getattr(secops_service, "get_candidates", None)
                    cand_data = cand_fn(db) if callable(cand_fn) else {"items": []}

                candidates = list((cand_data or {}).get("items") or (cand_data or {}).get("candidates") or [])
                for cand in candidates[: int(state.get("max_iterations_per_cycle") or 3)]:
                    ip = str(cand.get("ip") or "").strip()
                    hits = int(cand.get("hit_count") or cand.get("score") or 0)
                    severity = str(cand.get("severity") or "high").lower()
                    if not ip:
                        continue
                    if hits >= 5 or cand.get("auto_block_eligible") is True:
                        if secops_blocker is not None:
                            secops_blocker(ip=ip, reason="AutoLoop 7x24 自动攻防拦截")
                        else:
                            exec_fn("security_block_apply_anomalies", {"ip": ip, "reason": "AutoLoop 7x24 自动攻防拦截"})
                        auto_blocked += 1
                        auto_resolved += 1
                        cycle_steps.append({
                            "at": now_iso,
                            "phase": "secops_defense",
                            "action": f"auto_block:{ip}",
                            "verdict": "kept",
                            "summary": f"高频攻击源 {ip} (命中 {hits} 次) 已自动封禁",
                        })
                    elif severity == "critical":
                        if _raise_major_alert_and_push(
                            db,
                            state,
                            fingerprint=f"autoloop:sec:{ip}:{hits}",
                            title=f"重大网络安全攻击告警：{ip}",
                            summary=f"检测到来自 {ip} 的高危攻击信号（命中 {hits} 次），需最高管理员确认是否永久封禁或启动深度应急隔离。",
                            category="attack",
                            wechat_sender=wechat_sender,
                            llm_analyzer=llm_analyzer,
                        ):
                            major_escalated += 1
                        cycle_steps.append({
                            "at": now_iso,
                            "phase": "secops_defense",
                            "action": f"escalate:{ip}",
                            "verdict": "escalated",
                            "summary": f"危急攻击源 {ip} 已推送超管审批与微信告警",
                        })
            except Exception as exc:
                cycle_steps.append({
                    "at": now_iso,
                    "phase": "secops_defense",
                    "action": "secops_scan",
                    "verdict": "skipped",
                    "summary": f"SecOps 自动攻防跳过: {str(exc)[:120]}",
                })

        # PHASE 4: MAJOR APPROVALS & CRITICAL UNHANDLED ALERTS -> SUPER-ADMIN POPUP & WECHAT
        pending_items = (
            db.query(ApprovalItem)
            .filter(ApprovalItem.status == "pending")
            .order_by(ApprovalItem.id.desc())
            .limit(10)
            .all()
        )
        for item in pending_items:
            risk = str(getattr(item, "risk_level", "") or "").lower()
            action = str(getattr(item, "action", "") or "")
            is_major = risk in {"high", "critical"} or any(k in action for k in ("restore", "rollback", "server_ops", "operations.", "ops_execute"))
            if is_major:
                if _raise_major_alert_and_push(
                    db,
                    state,
                    fingerprint=f"autoloop:approval:{item.id}",
                    title=f"重大高危操作待审批：#{item.id} {action}",
                    summary=str(getattr(item, "title", None) or getattr(item, "decision_reason", None) or getattr(item, "reason", None) or getattr(item, "resource", None) or "管理小菱请求执行高危服务器操作，请最高管理员审批。"),
                    category="approval",
                    approval_id=int(item.id),
                    wechat_sender=wechat_sender,
                    llm_analyzer=llm_analyzer,
                ):
                    major_escalated += 1
                    cycle_steps.append({
                        "at": now_iso,
                        "phase": "escalate",
                        "action": f"notify_approval:#{item.id}",
                        "verdict": "escalated",
                        "summary": f"重大审批单 #{item.id} 已弹出桌面提醒并推送微信",
                    })

        db.commit()

        stats = state["stats"]
        stats["cycles_total"] = int(stats.get("cycles_total") or 0) + 1
        stats["auto_resolved_total"] = int(stats.get("auto_resolved_total") or 0) + auto_resolved
        stats["auto_blocked_total"] = int(stats.get("auto_blocked_total") or 0) + auto_blocked
        stats["major_escalated_total"] = int(stats.get("major_escalated_total") or 0) + major_escalated
        stats["last_cycle_at"] = now_iso
        stats["last_cycle_status"] = "escalated" if major_escalated else "healthy"

        if not cycle_steps:
            cycle_steps.append({
                "at": now_iso,
                "phase": "observe",
                "action": "heartbeat",
                "verdict": "kept",
                "summary": f"第 #{stats['cycles_total']} 轮巡检完成（{trigger}），无异常待处置事件",
            })

        state["ledger"] = (cycle_steps + list(state.get("ledger") or []))[:100]
        _save_state(state, db)
        return {
            "cycle": stats["cycles_total"],
            "trigger": trigger,
            "auto_resolved": auto_resolved,
            "auto_blocked": auto_blocked,
            "major_escalated": major_escalated,
            "steps": cycle_steps,
            "status": _public_view(db, state),
        }


def _scheduler_loop() -> None:
    while not _SCHEDULER_STOP.is_set():
        state = _load_state()
        interval = max(60, min(3600, int(state.get("interval_seconds") or 300)))
        if state.get("enabled"):
            db = SessionLocal()
            try:
                run_autoloop_cycle(db, trigger="scheduler_7x24")
            except Exception as exc:
                logger.warning(f"[autoloop] 7x24 后台周期异常: {exc}")
            finally:
                db.close()
        _SCHEDULER_STOP.wait(interval)


def start_autoloop_scheduler() -> None:
    global _SCHEDULER_THREAD
    if _SCHEDULER_THREAD and _SCHEDULER_THREAD.is_alive():
        return
    _SCHEDULER_STOP.clear()
    _SCHEDULER_THREAD = threading.Thread(target=_scheduler_loop, name="prism-agent-autoloop", daemon=True)
    _SCHEDULER_THREAD.start()
    logger.info("[autoloop] 管理小菱 7x24 Agent AutoLoop 守护调度已启动")


def stop_autoloop_scheduler() -> None:
    _SCHEDULER_STOP.set()
