"""页面引导协议与系统提示词契约测试。"""

from __future__ import annotations

import pytest

from app.main import app
from app.services.admin_capability_registry import ADMIN_PAGE_ROUTES
from app.services.agent_responses_service import _instructions
from app.services.page_guide_service import (
    ADMIN_GUIDE_ROUTES,
    ADMIN_NAVIGATION_ONLY_ROUTES,
    ADMIN_PAGE_LABELS,
    USER_GUIDE_ROUTES,
    USER_NAVIGATION_ONLY_LABELS,
    USER_PAGE_LABELS,
    admin_guide_block,
    current_page_context_block,
    user_guide_block,
)
from app.services.user_capability_registry import USER_PAGE_ROUTES


def test_guide_blocks_cover_all_registered_pages() -> None:
    """每个已注册页面都必须有中文名称与用途,防止引导到无名页面。"""
    for route in USER_PAGE_ROUTES:
        assert route in USER_PAGE_LABELS, route
        label, purpose = USER_PAGE_LABELS[route]
        assert label and purpose, route
    for route in ADMIN_PAGE_ROUTES:
        assert route in ADMIN_PAGE_LABELS, route
        label, purpose = ADMIN_PAGE_LABELS[route]
        assert label and purpose, route
    for route in USER_NAVIGATION_ONLY_LABELS:
        assert route in USER_GUIDE_ROUTES, route
    for route in ADMIN_NAVIGATION_ONLY_ROUTES:
        assert route in ADMIN_GUIDE_ROUTES, route
        label, purpose = ADMIN_PAGE_LABELS[route]
        assert label and purpose, route


def test_instructions_include_guide_protocol_and_recall() -> None:
    """主指令保留导航协议，全站页面清单由 recall_knowledge 检索。"""
    user = _instructions("user")
    admin = _instructions("admin")

    for text in (user, admin):
        assert "PRISM_NAVIGATE" in text
        assert (
            '<!--PRISM_NAVIGATE {"action":"navigate","route":"/真实路由",'
            '"label":"页面名称"}-->'
        ) in text
        assert '\\"action\\"' not in text
        assert "站内 markdown 链接" in text
        assert "不得编造" in text
        assert "recall_knowledge" in text

    # 页面清单不再逐条塞进固定指令，避免每轮 token 膨胀
    assert "/dashboard" not in user
    assert "/admin/users" not in user
    assert "/admin/overview" not in admin
    assert "/agent-studio" not in admin

    # 身份与角色化行为约定
    assert "棱镜小助" in user
    assert "批量处理与批量分析" in admin


def test_guide_routes_exist_in_frontend_route_table() -> None:
    """引导协议给出的路由必须与前端 router 同源(手工对账表,防漂移)。"""
    # 与 frontend/src/router/index.ts 的主导航路径对账；兼容重定向 /rules 不再重复注入提示词。
    frontend_static_user_routes = {
        "/dashboard", "/projects", "/reviews", "/reviews/start",
        "/security", "/reports", "/audit", "/code", "/issues",
        "/agents", "/sandboxes", "/agent-studio", "/forum", "/forum/new",
        "/knowledge", "/support", "/profile", "/audit",
        "/profile/personalization", "/profile/password", "/profile/api-config",
        "/usage", "/billing", "/enterprise", "/my-agents", "/remote-pentests", "/agent-assets",
    }
    frontend_static_admin_routes = {
        "/admin/governance", "/admin/operations", "/admin/access", "/admin/platform",
        "/admin/security-center", "/report/templates",
        *ADMIN_NAVIGATION_ONLY_ROUTES,
        *USER_NAVIGATION_ONLY_LABELS,
    }
    user_block = user_guide_block()
    for route in frontend_static_user_routes:
        assert route in user_block, f"用户引导缺少前端已有路由: {route}"
    assert "/report/templates" not in user_block
    assert "/support/maintenance" not in user_block
    assert "/support/feedback" not in user_block
    assert "/billing 我的钱包: 查看本人的积分余额、充值、会员和订单" in user_block
    assert "/agent-assets 共享 Agent 与 Skill:" in user_block
    admin_block = admin_guide_block()
    for route in frontend_static_admin_routes:
        assert route in admin_block, f"管理引导缺少前端已有路由: {route}"


def test_audit_is_discovered_for_reviewer_and_report_templates_only_for_admin() -> None:
    user_block = user_guide_block()
    admin_block = admin_guide_block()

    assert "- /audit 操作审计:" in user_block
    assert "/report/templates" not in user_block
    assert "- /report/templates 报告模板管理:" in admin_block


def test_openapi_still_valid_for_all_capabilities() -> None:
    """冒烟:app 加载后能力注册表契约依旧可解析(防止引导改动破坏启动)。"""
    assert app.openapi()["paths"]


@pytest.mark.parametrize(
    ("surface", "route", "expected_title"),
    [
        ("user", "/reviews", "审查任务"),
        ("user", "/agents", "Agent 工作台"),
        ("user", "/audit", "操作审计"),
        ("admin", "/admin/governance", "Agent 治理中心"),
        ("admin", "/admin/operations", "运行与审计中心"),
        ("admin", "/admin/access", "用户与权限中心"),
        ("admin", "/admin/security-center", "小菱安全中心"),
    ],
)
def test_guide_labels_match_current_page_titles(surface: str, route: str, expected_title: str) -> None:
    """页面名沿用已核对的前端路由标题，不把旧入口术语送入模型。"""
    labels = USER_PAGE_LABELS if surface == "user" else ADMIN_PAGE_LABELS
    block = user_guide_block() if surface == "user" else admin_guide_block()
    assert labels[route][0] == expected_title
    assert f"- {route} {expected_title}:" in block


@pytest.mark.parametrize("guide_block", [user_guide_block, admin_guide_block])
def test_navigation_example_uses_review_task_term(guide_block) -> None:
    """示例只更新可见名称，继续使用原有 /reviews 导航目标。"""
    block = guide_block()
    assert "[审查任务](/reviews)" in block
    assert "审查记录" not in block


def test_support_guide_uses_current_ticket_term() -> None:
    """支持中心的工单名称与当前页面一致，不再暗示设备维修流程。"""
    assert "支持工单" in USER_PAGE_LABELS["/support"][1]
    assert "维修工单" not in user_guide_block()


def test_current_page_context_uses_registered_server_labels_and_never_grants_access() -> None:
    block = current_page_context_block("admin", path="/admin/platform", section="beta-codes")

    assert "平台配置中心 / 内测码" in block
    assert "用途：模型、嵌入、内测码、MCP 与运行节点配置" in block
    assert "不代表资源授权" in block
    assert "服务端权限检查和风险审批始终优先" in block
    assert "可管理内测码" not in current_page_context_block(
        "admin", path="/admin/platform", section="attacker-supplied-label"
    )
    assert current_page_context_block("admin", path="/admin/not-registered") == ""
    assert current_page_context_block("user", path="/admin/platform") == ""


@pytest.mark.parametrize("surface", ["user", "admin"])
def test_workspace_context_identifies_specific_page_and_enterprise_section(surface: str) -> None:
    assert "项目管理" in current_page_context_block(surface, path="/projects/123")
    assert "发起审查" in current_page_context_block(surface, path="/reviews/start")
    for section, name in (("chat", "聊天"), ("knowledge", "企业知识库"),
                          ("projects", "企业项目"), ("management", "组织管理"), ("usage", "企业用量")):
        assert f"企业空间 / {name}" in current_page_context_block(
            surface, path="/enterprise", section=section,
        )
    assert "attacker" not in current_page_context_block(
        surface, path="/enterprise", section="attacker",
    )
    assert "支持中心 / 支持工单" in current_page_context_block(
        surface, path="/support", section="maintenance",
    )
    assert "支持中心 / 意见反馈" in current_page_context_block(
        surface, path="/support", section="feedback",
    )


@pytest.mark.parametrize(
    ("surface", "path"),
    [
        *(('admin', route) for route in ADMIN_GUIDE_ROUTES),
        *(('user', route) for route in USER_GUIDE_ROUTES),
    ],
)
def test_every_guided_page_has_server_mapped_context_without_capability_grants(surface, path) -> None:
    labels = (
        {**USER_PAGE_LABELS, **USER_NAVIGATION_ONLY_LABELS, **ADMIN_PAGE_LABELS}
        if surface == "admin"
        else {**USER_PAGE_LABELS, **USER_NAVIGATION_ONLY_LABELS}
    )
    title = labels[path][0]
    block = current_page_context_block(surface, path=path)
    assert f"页面：{title}" in block
    assert "用途：" in block
    assert "不代表资源授权" in block
    assert "没有匹配的已登记工具时，不要代替用户执行操作" in block



def test_legacy_entitlements_history_is_a_read_only_admin_page_hint() -> None:
    path = "/admin/billing-entitlements"
    assert path in ADMIN_NAVIGATION_ONLY_ROUTES
    assert path not in ADMIN_PAGE_ROUTES
    assert path not in user_guide_block()
    assert current_page_context_block("user", path=path) == ""
    assert f"页面：历史会员赠予（{path}）" in current_page_context_block("admin", path=path)


@pytest.mark.parametrize("surface", ["user", "admin"])
def test_wallet_current_page_context_identifies_scope(surface):
    personal = current_page_context_block(surface, path="/billing", section="personal")
    company = current_page_context_block(surface, path="/billing", section="enterprise")
    legacy = current_page_context_block(surface, path="/billing")
    assert "个人钱包" in personal and "本人" in personal
    assert "企业钱包" in company and "企业 ID" not in company
    assert "个人钱包" not in legacy and "企业钱包" not in legacy
    for block in (personal, company, legacy):
        assert "不代表资源授权" in block



@pytest.mark.parametrize("surface,guide", [("user", user_guide_block), ("admin", admin_guide_block)])
def test_enterprise_subpage_guide_lists_only_canonical_targets(surface, guide):
    expected = {
        "chat", "forum", "announcement", "knowledge", "assets", "projects", "remote-tests",
        "assistant-approvals", "management", "usage",
    }
    instructions = _instructions(surface)
    for text in (guide(), instructions):
        targets = [line.split()[1].split("=", 1)[1] for line in text.splitlines()
                   if line.startswith("- /enterprise?section=")]
        assert len(targets) == len(expected) and set(targets) == expected
        assert "企业编号经过核验" in text
        assert "目标页重新校验" in text
        assert "小菱审批仅对企业所有者和管理员开放" in text
        assert "组织管理和企业用量也对当前企业的小组长开放" in text
    for path, section in (("/dashboard", ""), ("/enterprise", "knowledge"), ("/billing", "enterprise")):
        context = current_page_context_block(surface, path=path, section=section)
        assert "/enterprise?section=" not in context
        assert len(context) < 1200
        assert (instructions + context).count("/enterprise?section=knowledge") == 1

@pytest.mark.parametrize("surface", ["user", "admin"])
def test_agent_workspace_current_page_uses_registered_sections(surface):
    assert "Agent 工作台 / Agent 目录" in current_page_context_block(surface, path="/agents", section="directory")
    assert "Agent 工作台 / 创建与测试" in current_page_context_block(surface, path="/agents", section="studio")
    assert "攻击标记" not in current_page_context_block(surface, path="/agents", section="攻击标记")
