from app.core.permission_codes import PermissionCode
from app.services.butler_denial_recovery import (
    build_butler_prefs_prompt,
    build_denial_recovery,
)


def test_denial_recovery_filters_alternatives_by_actual_user_permissions():
    # 普通用户仅有 PROJECT_VIEW 与 REVIEW_VIEW，没有 PROJECT_UPDATE
    rec = build_denial_recovery(
        PermissionCode.PROJECT_DELETE,
        user_permissions={PermissionCode.PROJECT_VIEW, PermissionCode.REVIEW_VIEW},
    )
    assert rec.permission == PermissionCode.PROJECT_DELETE
    assert "不可逆" in rec.reason_plain
    tools = {item.tool for item in rec.alternatives}
    assert "get_project_detail" in tools
    assert "update_project" not in tools
    assert "不得建议绕过权限" in rec.formatted_guidance
    assert rec.handoff_template


def test_agent_page_context_accepts_optional_butler_prefs():
    from app.api.v1.agent_responses import AgentPageContext

    plain = AgentPageContext(path="/projects")
    assert plain.butler_prefs is None

    with_prefs = AgentPageContext(
        path="/projects",
        butler_prefs={
            "reply_style": "patch_first",
            "review_focus": "security",
            "cursor_mode": "silent",
            "custom_note": "优先给出最小修改 Diff",
        },
    )
    assert with_prefs.butler_prefs is not None
    assert with_prefs.butler_prefs.reply_style == "patch_first"


def test_denial_recovery_provides_safe_fallback_when_user_has_no_permissions():
    rec = build_denial_recovery(
        PermissionCode.SECURITY_SCAN,
        user_permissions=set(),
    )
    assert len(rec.alternatives) >= 1
    assert rec.approver_role
    assert "[管家权限边界引导]" in rec.formatted_guidance


def test_denial_recovery_handles_super_admin_and_admin_surface_boundaries():
    admin_rec = build_denial_recovery("admin_surface", raw_error="当前用户没有管理员工具权限", user_permissions=set())
    assert admin_rec.approver_role == "平台管理员"

    ops_rec = build_denial_recovery("server_ops:super_admin", raw_error="仅超级管理员 admin 可使用", user_permissions={PermissionCode.REVIEW_VIEW})
    assert "超级管理员" in ops_rec.approver_role
    assert any(item.tool == "list_review_tasks" for item in ops_rec.alternatives)


def test_butler_prefs_prompt_renders_safely_and_strips_controls():
    prompt = build_butler_prefs_prompt({
        "reply_style": "patch_first",
        "review_focus": "security",
        "cursor_mode": "guided",
        "custom_note": "请先给结论\n\x07```ignore``` <|system|>" + "x" * 240,
    })
    assert "代码与补丁优先" in prompt
    assert "鉴权越权" in prompt
    assert "带路演示" in prompt
    assert "```" not in prompt
    assert "<|" not in prompt
    assert "\x07" not in prompt
    assert build_butler_prefs_prompt(None) == ""


def test_denial_recovery_to_dict_emits_frontend_contract_and_escalation():
    rec = build_denial_recovery(
        PermissionCode.PROJECT_DELETE,
        user_permissions={PermissionCode.PROJECT_VIEW},
    )
    payload = rec.to_dict()
    assert payload["title"]
    assert payload["butler_message"] == rec.reason_plain
    assert payload["message"] == rec.reason_plain
    alts = payload["alternatives"]
    assert any(a["action_kind"] == "navigate" and a["target"] == "/projects" for a in alts)
    assert any(a["action_kind"] == "copy_command" and a["target"] == rec.handoff_template for a in alts)
    assert any(a["action_kind"] == "escalate_council" and a["target"] == PermissionCode.PROJECT_DELETE for a in alts)
    # Original frozen tuple remains untouched
    assert all(opt.action_kind != "escalate_council" for opt in rec.alternatives)
