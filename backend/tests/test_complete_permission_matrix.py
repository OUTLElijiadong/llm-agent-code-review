"""全路由认证/授权矩阵与真实 JWT 的项目隔离 HTTP 回归。

只替换数据库连接，不覆盖登录用户、权限依赖或业务服务。所有数据来自隔离
SQLite；TestClient 不启动应用 lifespan，因此不会启动调度器或付费模型。
跨项目资源按现有防枚举契约返回 404，项目内 reviewer 写操作返回 403。
"""

from __future__ import annotations

import importlib.util
import inspect
import re
from datetime import datetime
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.database import Base, get_db
from app.core.dependencies import get_current_user
from app.core.security import create_access_token
from app.main import app
from app.models.agent_team import AgentTeam, AgentTeamEvent, AgentTeamMember, AgentTeamTask
from app.models.code_file import CodeFile
from app.models.project import Project
from app.models.project_member import ProjectMember
from app.models.rbac import Permission, Role, RolePermission, UserRole
from app.models.review_issue import ReviewIssue
from app.models.review_report import ReviewReport
from app.models.review_task import ReviewTask
from app.models.user import User

_RUNNER_PATH = Path(__file__).resolve().parents[1] / "scripts/verify_permission_acceptance_https.py"
_RUNNER_SPEC = importlib.util.spec_from_file_location("complete_permission_matrix_runner", _RUNNER_PATH)
_RUNNER = importlib.util.module_from_spec(_RUNNER_SPEC)
_RUNNER_SPEC.loader.exec_module(_RUNNER)
iter_api_route_contexts = _RUNNER.iter_api_route_contexts


def _walk_dependencies(dependant):
    yield dependant
    for child in dependant.dependencies:
        yield from _walk_dependencies(child)


def route_inventory():
    """从实际注册路由提取清单；测试逐条发 HTTP 请求，而非以枚举算通过。"""
    rows = []
    for route in iter_api_route_contexts(app.routes):
        calls = [item.call for item in _walk_dependencies(route.dependant)]
        guards = []
        for call in calls:
            name = getattr(call, "__qualname__", "")
            if name == "require_permission.<locals>._dependency":
                guards.append(inspect.getclosurevars(call).nonlocals["permission_code"])
            elif name in {
                "require_admin", "require_super_admin", "_require_report_export_permission", "require_studio_role",
            }:
                guards.append(name)
        endpoint = inspect.unwrap(route.endpoint)
        for method in sorted(route.methods):
            rows.append({
                "method": method,
                "path": route.path,
                "authenticated": get_current_user in calls,
                "guards": sorted(set(guards)),
                "source": inspect.getsourcefile(endpoint),
                "line": inspect.getsourcelines(endpoint)[1],
            })
    # 参数化收集阶段即拒绝空/缩小清单，不能以 empty parameter set 的 skip 冒充验收。
    # 本轮新增的远程网站评估报告导出接口由下方远程权限矩阵逐项核验。
    # 本次新增管理员只读 Token 趋势端点，已在下方逐条验证 require_admin 守卫。
    # 4.1.19 新增 /api/agent-teams/{team_id}/tasks/cancel（agent:chat + 账号私有，见下方矩阵）。
    # CNVD/CNNVD 新增两条只读接口，均复用 security:view 守卫。
    # 098 新增费率目录的五条最高管理员接口；安全报告 GET/HEAD 另由服务层做企业/项目交集授权。
    # Search/Fetch 陈旧预占恢复接口仅限平台最高管理员。
    # 两条个人渗透证据查询仅允许平台最高管理员，并对每页留存访问审计。
    # 新增企业本人会话计费预览；由服务层校验会话与企业成员权限。
    # 微信资金账单新增四条超管接口，写入时还会重验原 JWT 与当前角色。
    # 澄清 GET、decision、resume 三条接口均有当前用户依赖，资源权限由服务层按会话成员和权限等级复核。
    # 新增一键清红点 POST /api/admin/observability/alerts/read-all，require_admin 守卫，已逐项核验。
    assert len(rows) == 593, "完整路由基线变化，需逐项复核后显式更新矩阵"
    return rows


ROUTES = route_inventory()
AUTHENTICATED_ROUTES = [row for row in ROUTES if row["authenticated"]]
GUARDED_ROUTES = [row for row in AUTHENTICATED_ROUTES if row["guards"]]


def test_route_inventory_is_complete_and_studio_guard_is_included():
    assert len(ROUTES) == 593
    assert len({(row["method"], row["path"]) for row in ROUTES}) == 593
    assert len({row["source"] for row in ROUTES}) == 64
    assert len(AUTHENTICATED_ROUTES) == 577
    assert len(GUARDED_ROUTES) == 359
    funds = [row for row in ROUTES if row['source'].endswith('/api/v1/wechat_fund_admin.py')]
    assert {(row['method'], row['path']) for row in funds} == {
        ('POST', '/api/billing/admin/fund-statements/import'),
        ('POST', '/api/billing/admin/fund-statements/download'),
        ('GET', '/api/billing/admin/fund-statements'),
        ('GET', '/api/billing/admin/fund-statements/{batch_id}/rows'),
    }
    assert all(row['authenticated'] and row['guards'] == ['require_super_admin'] for row in funds)
    studio = [row for row in ROUTES if row["source"].endswith("/api/v1/agent_studio.py")]
    assert len(studio) == 15
    assert all("require_studio_role" in row["guards"] for row in studio)
    authorize = [
        row for row in ROUTES
        if row["method"] == "POST" and row["path"] == "/api/pentest/engagements/{public_id}/authorize"
    ]
    assert len(authorize) == 1
    assert authorize[0]["guards"] == ["pentest:authorize"]
    catalog = [
        row for row in ROUTES
        if row["method"] == "GET" and row["path"] == "/api/security/rule-catalog"
    ]
    assert len(catalog) == 1
    assert catalog[0]["guards"] == ["security:view"]
    expected_new_routes = {
        # 钱包的企业范围由业务层校验当前管理员资格。
        ("GET", "/api/billing/wallet/grants"): [],
        ("GET", "/api/billing/order-history"): [],
        ("POST", "/api/billing/wallet/subscriptions/quote"): [],
        ("POST", "/api/billing/wallet/subscriptions/purchase"): [],
        ("GET", "/api/billing/wallet/subscriptions/auto-renewal"): [],
        ("PUT", "/api/billing/wallet/subscriptions/auto-renewal"): [],
        ("GET", "/api/billing/admin/overview"): ["require_super_admin"],
        ("POST", "/api/billing/admin/wallet-topups"): ["require_super_admin"],
        ("GET", "/api/enterprises/{enterprise_id}/projects/owned-candidates"): [],
        ("GET", "/api/enterprises/{enterprise_id}/projects/{project_id}/grants"): [],
        ("POST", "/api/admin/copilot-security/session-binding/reset"): ["require_super_admin"],
        # 换网 403 自助解锁：仅唯一超级管理员，且只追加当前来源 IP。
        ("POST", "/api/admin/copilot-security/allowlist/trust-current"): ["require_super_admin"],
        # 平台管理员赠予会员与企业席位；具体目标和写操作仅允许超级管理员。
        ("GET", "/api/billing/entitlement"): [],
        ("GET", "/api/billing/admin/entitlement-grants"): ["require_super_admin"],
        ("GET", "/api/billing/admin/entitlement-grants/owned-enterprises/{user_id}"): ["require_super_admin"],
        ("POST", "/api/billing/admin/entitlement-grants"): ["require_super_admin"],
        ("POST", "/api/billing/admin/entitlement-grants/{grant_id}/revoke"): ["require_super_admin"],
        # 小菱安全中心：读与演练需管理员 + security:view；改策略/切预设/停机只允许唯一超级管理员。
        # 小菱安全运营（自动化攻防）：读 security:view，处置类仅超管。
        ("GET", "/api/admin/secops/digest"): ["require_admin", "security:view"],
        ("GET", "/api/admin/secops/surface"): ["require_admin", "security:view"],
        ("GET", "/api/admin/secops/candidates"): ["require_admin", "security:view"],
        ("GET", "/api/admin/secops/baseline"): ["require_admin", "security:view"],
        ("GET", "/api/admin/secops/patrol"): ["require_admin", "security:view"],
        ("GET", "/api/admin/secops/tools"): ["require_admin", "security:view"],
        ("POST", "/api/admin/secops/block"): ["require_super_admin"],
        ("POST", "/api/admin/secops/release"): ["require_super_admin"],
        ("POST", "/api/admin/secops/pentest/{public_id}/start"): ["require_super_admin"],
        ("GET", "/api/admin/copilot-security/center"): ["require_admin", "security:view"],
        ("GET", "/api/admin/copilot-security/policy"): ["require_admin", "security:view"],
        ("PUT", "/api/admin/copilot-security/policy"): ["require_super_admin"],
        ("POST", "/api/admin/copilot-security/policy/preset"): ["require_super_admin"],
        ("POST", "/api/admin/copilot-security/kill-switch"): ["require_super_admin"],
        ("GET", "/api/admin/copilot-security/posture"): ["require_admin", "security:view"],
        ("POST", "/api/admin/copilot-security/scan"): ["require_admin", "security:view"],
        ("GET", "/api/admin/copilot-security/events"): ["require_admin", "security:view"],
        ("GET", "/api/admin/copilot-security/events/export"): ["require_admin", "security:view"],
        ("GET", "/api/admin/copilot-security/events/trend"): ["require_admin", "security:view"],
        ("GET", "/api/enterprises/{enterprise_id}/conversations/proactive-settings"): [],  # 服务层校验企业成员
        ("PUT", "/api/enterprises/{enterprise_id}/conversations/proactive-settings"): [],  # 服务层校验企业管理员
        ("GET", ("/api/enterprises/{enterprise_id}/conversations/{conversation_id}/"
                 "assistant-runs/{run_id}/clarification")): [],
        ("POST", ("/api/enterprises/{enterprise_id}/conversations/{conversation_id}/"
                  "assistant-runs/{run_id}/clarification/{request_id}/decision")): [],
        ("POST", ("/api/enterprises/{enterprise_id}/conversations/{conversation_id}/"
                  "assistant-runs/{run_id}/clarification/{request_id}/resume")): [],
        ("GET", "/api/pentest/admin/evidence/{public_id}"): ["require_super_admin"],
        ("GET", "/api/pentest/admin/evidence/{public_id}/executions/{execution_id}/activities"):
            ["require_super_admin"],
        ("GET", "/api/me/agents"): [],
        ("GET", "/api/me/agent-runs"): [],  # 查询在服务层限定当前账号
        ("POST", "/api/enterprise-asset-catalog/{publication_id}/runs"): [],  # 服务层校验公开版本与本人钱包
        ("GET", "/api/enterprise-asset-catalog/{publication_id}/runs/{run_id}"): [],  # 仅本人运行
        ("GET", "/api/enterprise-asset-catalog/{publication_id}/runs/by-request/{request_key}"): [],
        ("PUT", "/api/billing/admin/refund-reviewers/{user_id}"): ["require_super_admin"],
        ("GET", "/api/billing/admin/refund-reviewers"): ["require_super_admin"],
        ("GET", "/api/billing/refund-reviews"): [],  # 委任权限在服务层校验
        ("POST", "/api/me/agents"): [],
        ("GET", "/api/me/agents/{agent_id}"): [],
        ("PUT", "/api/me/agents/{agent_id}"): [],
        ("GET", "/api/me/agents/{agent_id}/versions"): [],
        ("POST", "/api/me/agents/{agent_id}/disable"): [],
        ("POST", "/api/me/agents/{agent_id}/runs"): [],
        ("GET", "/api/me/agents/{agent_id}/runs/by-request/{request_key}"): [],
        ("GET", "/api/me/agents/{agent_id}/runs/{run_id}"): [],
        ("POST", "/api/me/agents/{agent_id}/publication-requests"): [],
        ("GET", "/api/me/personal-agent-publications"): [],
        ("POST", "/api/me/personal-agent-publications/{publication_id}/withdraw"): [],
        ("GET", "/api/admin/personal-agent-publications"): ["require_super_admin"],
        ("POST", "/api/admin/personal-agent-publications/{publication_id}/decision"): ["require_super_admin"],
        ("POST", "/api/admin/personal-agent-publications/{publication_id}/revoke"): ["require_super_admin"],
        ("GET", "/api/personal-agent-catalog"): [],
        ("POST", "/api/personal-agent-catalog/{publication_id}/runs"): [],
        ("GET", "/api/personal-agent-catalog/{publication_id}/runs/by-request/{request_key}"): [],
        ("GET", "/api/personal-agent-catalog/{publication_id}/runs/{run_id}"): [],
        ("PUT", "/api/billing/admin/rate-reviewers/{user_id}"): ["require_super_admin"],
        ("GET", "/api/billing/admin/rate-reviewers"): ["require_super_admin"],
        # 费率复核授权在服务层以当前账号及独立委任记录验证。
        ("GET", "/api/billing/rate-reviews"): [],
        ("GET", "/api/billing/rate-reviews/{catalog_id}"): [],
        ("POST", "/api/billing/rate-reviews/{catalog_id}/approve"): [],
        ("POST", "/api/billing/rate-reviews/{catalog_id}/reject"): [],
        ("POST", "/api/billing/rate-catalogs/{catalog_id}/cancel-requests"): [],
        ("GET", "/api/billing/rate-cancel-requests"): [],
        ("POST", "/api/billing/rate-cancel-requests/{request_id}/decision"): [],
        ("GET", "/api/billing/admin/rate-catalogs"): ["require_super_admin"],
        ("POST", "/api/billing/admin/rate-catalogs"): ["require_super_admin"],
        ("POST", "/api/billing/admin/rate-catalogs/{catalog_id}/approve"): ["require_super_admin"],
        ("POST", "/api/billing/admin/rate-catalogs/{catalog_id}/reject"): ["require_super_admin"],
        ("POST", "/api/billing/admin/rate-catalogs/{catalog_id}/cancel"): ["require_super_admin"],
        ("GET", "/api/enterprises/{enterprise_id}/agent-teams/{team_id}/security-artifacts/{artifact_id}"): [],
        ("HEAD", "/api/enterprises/{enterprise_id}/agent-teams/{team_id}/security-artifacts/{artifact_id}"): [],
        ("GET", "/api/billing/enterprises/{enterprise_id}/orders"): [],
        ("GET", "/api/billing/admin/statements"): ["require_super_admin"],
        ("GET", "/api/billing/admin/reservations/reconciliation"): ["require_super_admin"],
        ("GET", "/api/billing/admin/reservations/{reservation_id}/reconciliation/events"): ["require_super_admin"],
        ("POST", "/api/billing/admin/reservations/{reservation_id}/reconciliation/recover-stale"): [
            "require_super_admin",
        ],
        ("POST", "/api/billing/admin/reservations/{reservation_id}/reconciliation/proposals"): ["require_super_admin"],
        # 委任复核者由事务内服务端授权，实际依赖链与撤权并发另有专项覆盖。
        ("POST", "/api/billing/admin/reservations/{reservation_id}/reconciliation/decision"): [],
        ("PUT", "/api/billing/admin/reconciliation/reviewers/{user_id}"): ["require_super_admin"],
        ("GET", "/api/billing/admin/reconciliation/reviewers"): ["require_super_admin"],
        ("GET", "/api/billing/reconciliation/reviews"): [],
        ("GET", "/api/billing/reconciliation/reviews/{reservation_id}"): [],
        ("GET", "/api/billing/admin/statements/rows/{row_id}/reviews"): ["require_super_admin"],
        ("GET", "/api/billing/admin/statements/{batch_id}"): ["require_super_admin"],
        ("GET", "/api/billing/admin/statements/{batch_id}/rows"): ["require_super_admin"],
        ("POST", "/api/billing/admin/statements/download"): ["require_super_admin"],
        ("POST", "/api/billing/admin/statements/import"): ["require_super_admin"],
        ("POST", "/api/billing/admin/statements/{batch_id}/rows/{row_id}/review"): ["require_super_admin"],
        ("GET", "/api/security/vulnerability-sources"): ["security:view"],
        ("GET", "/api/security/vulnerability-records"): ["security:view"],
        ("POST", "/api/ai-prompt/issue"): ["issue:view"],
        ("POST", "/api/ai-prompt/task"): ["review:view"],
        ("POST", "/api/ai-prompt/project"): ["project:view"],
        ("POST", "/api/agent-teams/{team_id}/retry/preview"): ["agent:chat"],
        ("POST", "/api/agent-teams/{team_id}/tasks/cancel"): ["agent:chat"],
        ("GET", "/api/agent-responses/runs/{run_id}/assets"): ["agent:chat"],
        ("GET", "/api/agent-responses/assets/{asset_id}/image"): ["agent:chat"],
        ("GET", "/api/agent-responses/session/messages"): ["agent:chat"],
        ("GET", "/api/agent-mesh/conversations"): ["agent:chat"],
        ("POST", "/api/agent-mesh/conversations/restore"): ["agent:chat"],
        ("POST", "/api/agent-mesh/inbox/pull"): ["agent:chat"],
        ("POST", "/api/feedback/{feedback_id}/read"): ["require_admin"],
        ("POST", "/api/forum/posts/{post_id}/views"): [],
        ("GET", "/api/discuss/sessions"): [],
        ("GET", "/api/discuss/sessions/{session_id}"): [],
        ("POST", "/api/discuss/sessions/{session_id}/stop"): [],
        ("POST", "/api/sandboxes/remote-target-authorization"): [],
        ("GET", "/api/admin/observability/alerts/page"): ["require_admin"],
        ("GET", "/api/admin/overview/token-usage"): ["require_super_admin"],
        ("GET", "/api/projects/{project_id}/members/candidates"): ["project:member:manage"],
        ("GET", "/api/admin/security-center/overview"): ["require_super_admin"],
        ("GET", "/api/admin/security-center/events"): ["require_super_admin"],
        ("GET", "/api/admin/security-center/policy"): ["require_super_admin"],
        ("PUT", "/api/admin/security-center/policy"): ["require_super_admin"],
        ("GET", "/api/admin/security-center/automatic-blocking"): ["require_super_admin"],
        ("PUT", "/api/admin/security-center/automatic-blocking"): ["require_super_admin"],
        ("POST", "/api/admin/security-center/automatic-blocking/release"): ["require_super_admin"],
        # 溯源与防御面只读 API：只有唯一超级管理员可调用，模型工具目录不含这些动作。
        ("POST", "/api/admin/security-center/trace/ip"): ["require_super_admin"],
        ("GET", "/api/admin/security-center/surface"): ["require_super_admin"],
        ("GET", "/api/admin/security-center/traffic"): ["require_super_admin"],
        # 诱捕层：状态只读 + 引流（唯一超级管理员）
        ("GET", "/api/admin/security-center/decoy"): ["require_super_admin"],
        ("POST", "/api/admin/security-center/decoy/apply"): ["require_super_admin"],
        ("GET", "/api/remote-pentest/rules"): ["pentest:start"],
        ("POST", "/api/remote-pentest/tasks"): ["pentest:start"],
        ("POST", "/api/remote-pentest/tasks/{public_id}/submit-authorization"): ["pentest:start"],
        ("POST", "/api/remote-pentest/tasks/{public_id}/authorize"): ["pentest:authorize"],
        ("POST", "/api/remote-pentest/tasks/{public_id}/start"): ["pentest:start"],
        ("POST", "/api/remote-pentest/tasks/{public_id}/cancel"): ["pentest:start"],
        ("GET", "/api/remote-pentest/tasks"): ["pentest:view"],
        ("GET", "/api/remote-pentest/tasks/{public_id}"): ["pentest:view"],
        ("GET", "/api/remote-pentest/tasks/{public_id}/report"): ["pentest:view"],
        ("GET", "/api/remote-pentest/tasks/{public_id}/report/export"): ["pentest:view"],
        # 企业及计费路由逐项固定 HTTP 方法、路径和登录依赖；组织角色由服务层按企业/小组校验。
        ("GET", "/api/billing/pricing"): [],
        ("GET", "/api/billing/wallet"): [],
        ("GET", "/api/billing/entitlement"): [],
        ("POST", "/api/billing/permanent-reviewers/{user_id}"): ["require_super_admin"],
        ("GET", "/api/billing/enterprises/{enterprise_id}/wallet"): [],
        ("GET", "/api/billing/usage"): [],
        ("GET", "/api/billing/enterprises/{enterprise_id}/usage"): [],
        ("GET", "/api/billing/enterprises/{enterprise_id}/limits"): [],
        ("PUT", "/api/billing/enterprises/{enterprise_id}/limits"): [],
        ("GET", "/api/billing/orders"): [],
        ("GET", "/api/billing/orders/{order_no}"): [],
        ("POST", "/api/billing/orders"): [],
        ("POST", "/api/billing/orders/{order_no}/refresh"): [],
        ("POST", "/api/billing/orders/{order_no}/cancel"): [],
        ("POST", "/api/billing/orders/{order_no}/refunds"): [],
        ("GET", "/api/billing/orders/{order_no}/refunds"): [],
        ("GET", "/api/billing/admin/refunds"): ["require_super_admin"],
        ("POST", "/api/billing/admin/refunds/{refund_no}/decision"): [],  # 委任权限在服务层校验
        ("POST", "/api/billing/admin/refunds/{refund_no}/execute"): ["require_super_admin"],
        ("POST", "/api/billing/admin/refunds/{refund_no}/reconcile"): ["require_super_admin"],
        ("GET", "/api/enterprises/mine"): [],
        ("POST", "/api/enterprises/invitations/accept"): [],
        ("GET", "/api/enterprises/{enterprise_id}/members"): [],
        ("GET", "/api/enterprises/{enterprise_id}/directory"): [],
        ("POST", "/api/enterprises/{enterprise_id}/invitations"): [],
        ("GET", "/api/enterprises/{enterprise_id}/invitations"): [],
        ("DELETE", "/api/enterprises/{enterprise_id}/invitations/{invitation_id}"): [],
        ("POST", "/api/enterprises/{enterprise_id}/owner-transfer"): [],
        ("PUT", "/api/enterprises/{enterprise_id}/members/{user_id}/role"): [],
        ("DELETE", "/api/enterprises/{enterprise_id}/members/{user_id}"): [],
        ("PUT", "/api/enterprises/{enterprise_id}/members/{user_id}/default-group"): [],
        ("GET", "/api/enterprises/{enterprise_id}/groups"): [],
        ("POST", "/api/enterprises/{enterprise_id}/groups"): [],
        ("GET", "/api/enterprises/{enterprise_id}/groups/{group_id}/members"): [],
        ("PUT", "/api/enterprises/{enterprise_id}/groups/{group_id}/members"): [],
        ("DELETE", "/api/enterprises/{enterprise_id}/groups/{group_id}/members/{user_id}"): [],
        ("GET", "/api/enterprises/{enterprise_id}/asset-drafts"): [],
        ("POST", "/api/enterprises/{enterprise_id}/asset-drafts"): [],
        ("GET", "/api/enterprises/{enterprise_id}/asset-drafts/{draft_id}"): [],
        ("GET", "/api/enterprises/{enterprise_id}/asset-drafts/{draft_id}/versions"): [],
        ("POST", "/api/enterprises/{enterprise_id}/asset-drafts/{draft_id}/versions"): [],
        ("DELETE", "/api/enterprises/{enterprise_id}/asset-drafts/{draft_id}"): [],
        ("POST", "/api/enterprises/{enterprise_id}/asset-drafts/{draft_id}/publication-requests"): [],
        ("GET", "/api/enterprises/{enterprise_id}/asset-publications/mine"): [],
        ("POST", "/api/enterprises/{enterprise_id}/asset-publications/{publication_id}/withdraw"): [],
        ("GET", "/api/enterprises/{enterprise_id}/asset-publications/pending"): [],
        ("POST", "/api/enterprises/{enterprise_id}/asset-publications/{publication_id}/decision"): [],
        ("POST", "/api/enterprises/{enterprise_id}/asset-publications/{publication_id}/revoke"): [],
        ("GET", "/api/enterprises/{enterprise_id}/asset-catalog"): [],
        ("GET", "/api/enterprise-asset-catalog"): [],
        ("GET", "/api/admin/enterprise-asset-publications"): ["require_super_admin"],
        ("POST", "/api/admin/enterprise-asset-publications/{publication_id}/decision"): ["require_super_admin"],
        ("POST", "/api/admin/enterprise-asset-publications/{publication_id}/revoke"): ["require_super_admin"],
        ("GET", "/api/enterprises/{enterprise_id}/conversations"): [],
        ("POST", "/api/enterprises/{enterprise_id}/conversations"): [],
        ("GET", "/api/enterprises/{enterprise_id}/conversations/{conversation_id}/messages"): [],
        ("GET", "/api/enterprises/{enterprise_id}/conversations/{conversation_id}/assistant-billing-context"): [],
        ("POST", "/api/enterprises/{enterprise_id}/conversations/{conversation_id}/messages"): [],
        ("POST", "/api/enterprises/{enterprise_id}/conversations/{conversation_id}/assistant-runs"): [],
        ("GET", "/api/enterprises/{enterprise_id}/conversations/{conversation_id}/assistant-runs"): [],
        ("GET", "/api/enterprises/{enterprise_id}/conversations/{conversation_id}/assistant-runs/{run_id}"): [],
        ("POST", "/api/enterprises/{enterprise_id}/conversations/{conversation_id}/assistant-runs/{run_id}/answer"): [],
        ("POST", "/api/enterprises/{enterprise_id}/conversations/{conversation_id}/assistant-runs/{run_id}/cancel"): [],
        ("POST", "/api/enterprises/{enterprise_id}/conversations/{conversation_id}/assistant-runs/{run_id}/retry"): [],
        ("GET", "/api/enterprises/{enterprise_id}/conversations/assistant-approvals"): [],
        ("POST", "/api/enterprises/{enterprise_id}/conversations/assistant-approvals/{approval_id}/decision"): [],
        ("GET", "/api/enterprises/{enterprise_id}/forum/posts"): [],
        ("POST", "/api/enterprises/{enterprise_id}/forum/posts"): [],
        ("GET", "/api/enterprises/{enterprise_id}/forum/posts/{post_id}"): [],
        ("DELETE", "/api/enterprises/{enterprise_id}/forum/posts/{post_id}"): [],
        ("PUT", "/api/enterprises/{enterprise_id}/forum/posts/{post_id}"): [],
        ("POST", "/api/enterprises/{enterprise_id}/forum/posts/{post_id}/replies"): [],
        ("DELETE", "/api/enterprises/{enterprise_id}/forum/posts/{post_id}/replies/{reply_id}"): [],
        ("GET", "/api/enterprises/{enterprise_id}/announcements"): [],
        ("POST", "/api/enterprises/{enterprise_id}/announcements"): [],
        ("PUT", "/api/enterprises/{enterprise_id}/announcements/{announcement_id}"): [],
        ("DELETE", "/api/enterprises/{enterprise_id}/announcements/{announcement_id}"): [],
        ("GET", "/api/enterprises/{enterprise_id}/knowledge/entries"): [],
        ("GET", "/api/enterprises/{enterprise_id}/knowledge/search"): [],
        ("POST", "/api/enterprises/{enterprise_id}/knowledge/entries"): [],
        ("GET", "/api/enterprises/{enterprise_id}/knowledge/entries/{entry_id}"): [],
        ("PUT", "/api/enterprises/{enterprise_id}/knowledge/entries/{entry_id}"): [],
        ("DELETE", "/api/enterprises/{enterprise_id}/knowledge/entries/{entry_id}"): [],
        ("GET", "/api/enterprises/{enterprise_id}/knowledge/attachments"): [],
        ("GET", "/api/enterprises/{enterprise_id}/knowledge/attachments/search"): [],
        ("POST", "/api/enterprises/{enterprise_id}/knowledge/attachments"): [],
        ("GET", "/api/enterprises/{enterprise_id}/knowledge/attachments/{attachment_id}/download"): [],
        ("DELETE", "/api/enterprises/{enterprise_id}/knowledge/attachments/{attachment_id}"): [],
        ("GET", "/api/enterprises/{enterprise_id}/projects"): [],
        ("POST", "/api/enterprises/{enterprise_id}/projects"): [],
        ("PUT", "/api/enterprises/{enterprise_id}/projects/{project_id}/grants/{user_id}"): [],
        ("DELETE", "/api/enterprises/{enterprise_id}/projects/{project_id}/grants/{user_id}"): [],
        ("POST", "/api/enterprises/{enterprise_id}/remote-test-requests"): [],
        ("GET", "/api/enterprises/{enterprise_id}/remote-test-requests"): [],
        ("GET", "/api/enterprises/{enterprise_id}/remote-test-requests/{request_id}"): [],
        ("POST", "/api/enterprises/{enterprise_id}/remote-test-requests/{request_id}/decision"): [],
        ("POST", "/api/enterprises/{enterprise_id}/remote-test-requests/{request_id}/cancel"): [],
        ("POST", "/api/enterprises/{enterprise_id}/remote-test-requests/{request_id}/start"): [],
        ("GET", "/api/agents/usage"): ["agent:view"],
    }
    for route_key, expected_guards in expected_new_routes.items():
        matches = [row for row in ROUTES if (row["method"], row["path"]) == route_key]
        assert len(matches) == 1
        assert matches[0]["authenticated"] is True
        assert matches[0]["guards"] == expected_guards
    for path in ("/api/billing/payments/alipay/notify", "/api/billing/payments/wechat/notify"):
        matches = [row for row in ROUTES if (row["method"], row["path"]) == ("POST", path)]
        assert len(matches) == 1
        assert matches[0]["authenticated"] is False  # 渠道回调以签名、商户、金额及订单校验认证
        assert matches[0]["guards"] == []


def test_remote_target_authorization_requires_project_membership_and_persists_only_scoped_ticket(
    matrix_env, monkeypatch
):
    from types import SimpleNamespace

    from app.models.agent_governance import ApprovalItem
    from app.services import sandbox_service

    monkeypatch.setattr(
        sandbox_service,
        "pin_public_http_url",
        lambda value, **_kwargs: SimpleNamespace(original_url=value),
    )
    monkeypatch.setattr(sandbox_service.audit_service, "log", lambda *_args, **_kwargs: None)
    payload = {
        "project_id": matrix_env["resources"]["a"]["project"],
        "remote_target_url": "https://target.example/path",
        "test_mode": "blackbox",
        "confirmed": True,
    }
    before = matrix_env["db"].query(ApprovalItem).count()
    outsider = _request(
        matrix_env, "no_permission", "POST", "/api/sandboxes/remote-target-authorization", json=payload
    )
    assert outsider.status_code == 404, outsider.text
    assert matrix_env["db"].query(ApprovalItem).count() == before

    owner = _request(matrix_env, "owner_a", "POST", "/api/sandboxes/remote-target-authorization", json=payload)
    assert owner.status_code == 200, owner.text
    token = owner.json()["data"]["approval_token"]
    approval_id = int(token.split(".", 1)[0])
    approval = matrix_env["db"].get(ApprovalItem, approval_id)
    assert approval is not None
    assert token.split(".", 1)[1] not in approval.request_json


def _route_id(row):
    return f"{row['method']} {row['path']}"


@pytest.fixture(scope="module")
def matrix_env():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(bind=engine)
    db = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)()
    users = {}
    for index, name in enumerate(("owner_a", "member_a", "owner_b", "no_permission", "disabled", "manager"), start=101):
        users[name] = User(id=index, username=f"matrix_{name}", password="isolated-fixture",
                           role=("admin" if name == "manager" else
                                 "reviewer" if name in {"owner_a", "member_a", "owner_b"} else "user"),
                           status=0 if name == "disabled" else 1, nickname=name)
    db.add_all(users.values())
    codes = {
        "project:view", "project:create", "project:update", "project:delete", "project:member:manage",
        "file:view", "file:upload", "file:edit", "file:delete", "file:download",
        "review:view", "review:cancel", "issue:view", "issue:handle", "issue:batch",
        "report:view", "report:export:json", "report:export:html", "agent:chat", "security:view",
    }
    role = Role(name="评审员", code="reviewer", status="active", is_builtin=1)
    db.add(role)
    db.flush()
    for code in sorted(codes):
        permission = Permission(code=code, name=code, module=code.split(":")[0], type="api")
        db.add(permission)
        db.flush()
        db.add(RolePermission(role_id=role.id, permission_id=permission.id))
    view_only_role = Role(name="报告只读矩阵角色", code="user", status="active", is_builtin=0)
    db.add(view_only_role)
    db.flush()
    db.add(RolePermission(
        role_id=view_only_role.id,
        permission_id=db.query(Permission).filter_by(code="report:view").one().id,
    ))
    for name in ("owner_a", "member_a", "owner_b"):
        db.add(UserRole(user_id=users[name].id, role_id=role.id))
    resources = {}
    resource_owners = (("a", "owner_a"), ("b", "owner_b"), ("none", "no_permission"))
    for index, (name, owner_name) in enumerate(resource_owners, start=201):
        owner = users[owner_name]
        project = Project(id=index, user_id=owner.id, project_name=f"隔离验收项目_{name}", language="python")
        db.add(project)
        db.flush()
        db.add(ProjectMember(project_id=project.id, user_id=owner.id, role_in_project="owner"))
        if name == "a":
            db.add(ProjectMember(project_id=project.id, user_id=users["member_a"].id, role_in_project="reviewer"))
        file = CodeFile(project_id=project.id, file_name=f"{name}.py", file_path=f"src/{name}.py",
                        language="python", content=f"print('{name}')\n", size_bytes=11, line_count=1)
        task = ReviewTask(user_id=owner.id, project_id=project.id, task_name=f"验收任务_{name}",
                          status="success", review_type="standard", total_files=1, processed_files=1,
                          total_issues=1, high_issues=1, score=80, summary=f"验收报告_{name}",
                          coverage={"coverage_status": "complete", "verification_status": "complete",
                                    "score_available": True})
        db.add_all([file, task])
        db.flush()
        issue = ReviewIssue(task_id=task.id, file_id=file.id, file_name=file.file_name,
                            issue_type="安全漏洞", severity="高", title=f"验收问题_{name}",
                            description=f"项目{name}专属证据", status="unfixed")
        report = ReviewReport(task_id=task.id, user_id=owner.id, content_json={},
                              summary=task.summary, score=80, create_time=datetime.now())
        team = AgentTeam(user_id=owner.id, surface="user", session_key=f"matrix-{name}", title=f"团队_{name}",
                         objective="隔离验收", status="completed", trace_id=f"trace-matrix-{name}")
        db.add_all([issue, report, team])
        db.flush()
        resources[name] = {"project": project.id, "file": file.id, "task": task.id,
                           "issue": issue.id, "team": team.id}
    db.commit()

    def override_db():
        yield db

    previous = dict(app.dependency_overrides)
    app.dependency_overrides.clear()
    app.dependency_overrides[get_db] = override_db
    tokens = {name: create_access_token(user.id, user.role) for name, user in users.items()}
    client = TestClient(app)
    try:
        yield {
            "db": db, "client": client, "users": users, "tokens": tokens,
            "resources": resources, "view_only_role": view_only_role,
        }
    finally:
        client.close()
        app.dependency_overrides.clear()
        app.dependency_overrides.update(previous)
        db.close()
        engine.dispose()


def _request(env, account, method, path, **kwargs):
    headers = {} if account == "anonymous" else {"Authorization": f"Bearer {env['tokens'][account]}"}
    return env["client"].request(method, path, headers=headers, **kwargs)


@pytest.mark.parametrize("route", AUTHENTICATED_ROUTES, ids=_route_id)
@pytest.mark.parametrize("account,expected", [("anonymous", 401), ("disabled", 403)])
def test_every_authenticated_route_rejects_missing_or_disabled_identity(matrix_env, route, account, expected):
    path = re.sub(r"\{[^}]+\}", "1", route["path"])
    response = _request(matrix_env, account, route["method"], path, json={})
    assert response.status_code == expected, response.text


@pytest.mark.parametrize("route", GUARDED_ROUTES, ids=_route_id)
def test_every_guarded_route_rejects_real_account_without_permissions(matrix_env, route):
    path = re.sub(r"\{[^}]+\}", "1", route["path"])
    response = _request(matrix_env, "no_permission", route["method"], path, json={})
    assert response.status_code == 403, response.text


@pytest.mark.parametrize("route", [row for row in GUARDED_ROUTES
                                   if "require_super_admin" in row["guards"]], ids=_route_id)
def test_ordinary_admin_cannot_bypass_unique_super_admin_routes(matrix_env, route):
    response = _request(matrix_env, "manager", route["method"], re.sub(r"\{[^}]+\}", "1", route["path"]), json={})
    assert response.status_code == 403, response.text


@pytest.mark.parametrize("format", ["json", "html", "word", "pdf"])
def test_report_export_requires_view_permission_before_format_permission(matrix_env, format):
    ids = matrix_env["resources"]["none"]
    db, user, role = matrix_env["db"], matrix_env["users"]["no_permission"], matrix_env["view_only_role"]
    assignment = UserRole(user_id=user.id, role_id=role.id)
    db.add(assignment)
    db.commit()
    try:
        endpoints = [
            ("GET", f"/api/reports/tasks/{ids['task']}/export?format={format}", None),
            ("POST", "/api/reports/generate", {"task_id": ids["task"], "format": format}),
        ]
        if format in {"word", "pdf"}:
            endpoints.append(("GET", f"/api/reports/{ids['task']}/export/{format}", None))
        for method, path, payload in endpoints:
            response = _request(matrix_env, "no_permission", method, path, json=payload)
            assert response.status_code == 403, response.text
            assert response.json()["detail"]["required_permission"] == f"report:export:{format}"
    finally:
        db.delete(assignment)
        db.commit()


@pytest.mark.parametrize("format", ["word", "pdf"])
def test_legacy_export_urls_do_not_bypass_format_permission(matrix_env, format):
    ids = matrix_env["resources"]["none"]
    response = _request(matrix_env, "no_permission", "GET", f"/api/reports/{ids['task']}/export/{format}")
    assert response.status_code == 403, response.text


@pytest.mark.parametrize("suffix", ["roles", "permissions", "menus", "data-scope"])
def test_rbac_self_service_is_open_but_other_accounts_are_forbidden(matrix_env, suffix):
    for account in ("no_permission", "member_a"):
        user_id = matrix_env["users"][account].id
        own = _request(matrix_env, account, "GET", f"/api/rbac/users/{user_id}/{suffix}")
        assert own.status_code == 200, own.text
        foreign = _request(matrix_env, account, "GET", f"/api/rbac/users/103/{suffix}")
        assert foreign.status_code == 403, foreign.text


@pytest.mark.parametrize("method,path_key,body", [
    ("GET", "/api/projects/{project}", None),
    ("PUT", "/api/projects/{project}", {"description": "越权修改"}),
    ("DELETE", "/api/projects/{project}", None),
    ("GET", "/api/projects/{project}/members", None),
    ("POST", "/api/projects/{project}/members", {"user_id": 104, "role_in_project": "reviewer"}),
    ("PUT", "/api/projects/{project}/members/103", {"role_in_project": "reviewer"}),
    ("DELETE", "/api/projects/{project}/members/103", None),
    ("GET", "/api/projects/{project}/source-archive", None),
    ("GET", "/api/projects/{project}/audit-source-archive", None),
    ("GET", "/api/projects/{project}/audit-source-archive/result", None),
    ("GET", "/api/code-files?project_id={project}", None),
    ("POST", "/api/code-files", {"project_id": "{project}", "file_name": "forbidden.py", "content": "print(1)"}),
    ("GET", "/api/code-files/{file}", None),
    ("GET", "/api/code-files/{file}/meta", None),
    ("PUT", "/api/code-files/{file}", {"content": "forbidden", "expected_version": 1}),
    ("POST", "/api/code-files/{file}/rename", {"file_name": "forbidden.py"}),
    ("DELETE", "/api/code-files/{file}", None),
    ("GET", "/api/code-files/{file}/versions", None),
    ("GET", "/api/review/tasks/{task}", None),
    ("GET", "/api/review/tasks/{task}/issues", None),
    ("POST", "/api/review/tasks/{task}/cancel", None),
    ("DELETE", "/api/review/tasks/{task}", None),
    ("GET", "/api/issues/{issue}", None),
    ("PUT", "/api/issues/{issue}/status", {"status": "fixed"}),
    ("PUT", "/api/issues/{issue}/review-decision", {"decision": "accepted", "note": "forbidden"}),
    ("GET", "/api/reports/{task}", None),
    ("GET", "/api/reports/tasks/{task}", None),
    ("GET", "/api/reports/tasks/{task}/export?format=json", None),
    ("DELETE", "/api/reports/{task}", None),
])
@pytest.mark.parametrize("account", ["owner_a", "member_a"])
def test_other_project_resources_are_hidden_and_unchanged(matrix_env, account, method, path_key, body):
    ids = matrix_env["resources"]["b"]
    body = {key: (int(value.format(**ids)) if value == "{project}" else value)
            for key, value in body.items()} if body else None
    response = _request(matrix_env, account, method, path_key.format(**ids), json=body)
    expected = 403 if method == "DELETE" and path_key == "/api/reports/{task}" else 404
    assert response.status_code == expected, response.text
    db = matrix_env["db"]
    db.expire_all()
    assert db.get(Project, ids["project"]).status == "active"
    assert db.get(Project, ids["project"]).description is None
    assert db.get(CodeFile, ids["file"]).content == "print('b')\n"
    assert db.get(ReviewTask, ids["task"]).status == "success"
    assert db.get(ReviewIssue, ids["issue"]).status == "unfixed"


@pytest.mark.parametrize("method,path,body", [
    ("PUT", "/api/projects/{project}", {"description": "reviewer 写入"}),
    ("DELETE", "/api/projects/{project}", None),
    ("PUT", "/api/code-files/{file}", {"content": "forbidden", "expected_version": 1}),
    ("POST", "/api/code-files/{file}/rename", {"file_name": "forbidden.py"}),
    ("DELETE", "/api/code-files/{file}", None),
    ("POST", "/api/projects/{project}/members", {"user_id": 104, "role_in_project": "reviewer"}),
    ("PUT", "/api/projects/{project}/members/102", {"role_in_project": "owner"}),
    ("DELETE", "/api/projects/{project}/members/102", None),
    ("PUT", "/api/issues/{issue}/status", {"status": "fixed"}),
    ("POST", "/api/review/tasks/{task}/cancel", None),
    ("DELETE", "/api/review/tasks/{task}", None),
])
def test_project_reviewer_with_api_permission_still_cannot_write(matrix_env, method, path, body):
    ids = matrix_env["resources"]["a"]
    response = _request(matrix_env, "member_a", method, path.format(**ids), json=body)
    assert response.status_code == 403, response.text


@pytest.mark.parametrize("suffix,method", [("", "GET"), ("/events", "GET"), ("/messages", "GET"),
                                            ("/cancel", "POST"), ("/retry/preview", "POST"),
                                            ("/retry", "POST"), ("/archive", "POST"),
                                            ("/tasks/cancel", "POST")])
def test_agent_teams_are_account_private_even_inside_same_project(matrix_env, suffix, method):
    team_id = matrix_env["resources"]["a"]["team"]
    body = {"task_keys": ["read"]} if suffix == "/tasks/cancel" else {}
    response = _request(matrix_env, "member_a", method, f"/api/agent-teams/{team_id}{suffix}", json=body)
    assert response.status_code == 404, response.text
    assert matrix_env["db"].get(AgentTeam, team_id).status == "completed"


def test_retry_preview_uses_real_jwt_and_keeps_owner_private_state_unchanged(matrix_env):
    """新增只读预览路由须保持权限、账号隔离和不排队的完整 HTTP 契约。"""
    db = matrix_env["db"]
    owner = matrix_env["users"]["owner_a"]
    team = AgentTeam(
        user_id=owner.id, surface="user", session_key="matrix-preview-owner",
        title="账号隔离预览", objective="只读核对待确认范围", status="failed",
        trace_id="matrix-preview-owner",
    )
    db.add(team)
    db.flush()
    member = AgentTeamMember(
        team_id=team.id, member_key="reader", display_name="只读分析员",
        address="agent:project_analyzer", kind="builtin", role="worker", status="failed",
    )
    db.add(member)
    db.flush()
    task = AgentTeamTask(
        team_id=team.id, member_id=member.id, task_key="read", title="读取已授权外部资料",
        instructions="只读取当前授权范围内资料", status="failed", attempt_count=1,
        input_json='{"external_target_url":"https://target.example"}',
    )
    db.add(task)
    db.commit()
    team_id = team.id
    before = (task.status, task.input_json, task.attempt_count,
              db.query(AgentTeamEvent).filter_by(team_id=team_id).count())
    payload = {"task_keys": ["read"], "strategy_changes": {"read": "改用分段读取并先核验授权范围"}}
    path = f"/api/agent-teams/{team_id}/retry/preview"
    try:
        for account in ("member_a", "owner_b", "manager"):
            response = _request(matrix_env, account, "POST", path, json=payload)
            assert response.status_code == 404, response.text
        permitted = _request(matrix_env, "owner_a", "POST", path, json=payload)
        assert permitted.status_code == 200, permitted.text
        preview = permitted.json()["data"]
        assert preview["team_id"] == team_id
        assert preview["requires_confirmation"] is True
        assert len(preview["plan_sha256"]) == 64
        assert [item["task_key"] for item in preview["tasks"]] == ["read"]
        db.expire_all()
        assert db.get(AgentTeam, team_id).status == "failed"
        current = db.get(AgentTeamTask, task.id)
        assert (current.status, current.input_json, current.attempt_count,
                db.query(AgentTeamEvent).filter_by(team_id=team_id).count()) == before
    finally:
        db.query(AgentTeamTask).filter_by(team_id=team_id).delete()
        db.query(AgentTeamMember).filter_by(team_id=team_id).delete()
        db.query(AgentTeam).filter_by(id=team_id).delete()
        db.commit()


@pytest.mark.parametrize("method,path", [("GET", "/api/reports"), ("GET", "/api/reports/{task}"),
                                          ("DELETE", "/api/reports/{task}")])
def test_legacy_report_routes_enforce_rbac_even_for_resource_owner(matrix_env, method, path):
    ids = matrix_env["resources"]["none"]
    response = _request(matrix_env, "no_permission", method, path.format(**ids))
    assert response.status_code == 403, response.text
    assert matrix_env["db"].get(ReviewTask, ids["task"]).status == "success"


@pytest.mark.parametrize("account,expected_project", [("owner_a", "a"), ("member_a", "a"), ("owner_b", "b")])
def test_member_positive_project_file_and_member_read_loop(matrix_env, account, expected_project):
    ids = matrix_env["resources"][expected_project]
    listing = _request(matrix_env, account, "GET", "/api/projects").json()["data"]
    assert {item["id"] for item in listing["items"]} == {ids["project"]}
    assert listing["total"] == 1
    for path in (f"/api/projects/{ids['project']}", f"/api/projects/{ids['project']}/members",
                 f"/api/code-files?project_id={ids['project']}", f"/api/code-files/{ids['file']}",
                 f"/api/code-files/{ids['file']}/meta"):
        response = _request(matrix_env, account, "GET", path)
        assert response.status_code == 200, response.text
        assert response.json()["code"] == 0
    file = _request(matrix_env, account, "GET", f"/api/code-files/{ids['file']}").json()["data"]
    assert file["content"] == f"print('{expected_project}')\n"


@pytest.mark.parametrize("account,expected_project", [("owner_a", "a"), ("member_a", "a"), ("owner_b", "b")])
@pytest.mark.parametrize("path,id_field,resource_key", [("/api/review/tasks", "id", "task"),
                                                       ("/api/issues", "id", "issue"),
                                                       ("/api/reports", "task_id", "task")])
def test_paginated_business_lists_do_not_leak_foreign_project_data(matrix_env, account, expected_project,
                                                                 path, id_field, resource_key):
    response = _request(matrix_env, account, "GET", path)
    assert response.status_code == 200, response.text
    data = response.json()["data"]
    # 报告沿用任务发起者可见契约；审查记录/问题为项目成员可见。
    expected_ids = set() if path == "/api/reports" and account == "member_a" else {
        matrix_env["resources"][expected_project][resource_key]
    }
    assert data["total"] == len(expected_ids)
    assert {item[id_field] for item in data["items"]} == expected_ids
    foreign_project = matrix_env["resources"]["b" if expected_project == "a" else "a"]["project"]
    filtered = _request(matrix_env, account, "GET", f"{path}?project_id={foreign_project}")
    assert filtered.status_code == 200, filtered.text
    assert filtered.json()["data"]["items"] == []
    assert filtered.json()["data"]["total"] == 0


def test_foreign_batch_issue_update_is_rejected_without_changing_target(matrix_env):
    issue_id = matrix_env["resources"]["b"]["issue"]
    response = _request(matrix_env, "owner_a", "POST", "/api/issues/batch-status",
                        json={"ids": [issue_id], "status": "fixed"})
    assert response.status_code == 404, response.text
    assert matrix_env["db"].get(ReviewIssue, issue_id).status == "unfixed"


def test_normal_owner_project_file_member_crud_persists_across_http_clients(matrix_env):
    env = matrix_env
    created = _request(env, "owner_a", "POST", "/api/projects", json={"project_name": "普通用户真实 CRUD 闭环"})
    assert created.status_code == 200, created.text
    project_id = created.json()["data"]["id"]
    file = _request(env, "owner_a", "POST", "/api/code-files", json={
        "project_id": project_id, "file_name": "loop.py", "content": "print(1)\n", "language": "python"})
    assert file.status_code == 200, file.text
    file_id = file.json()["data"]["file_id"]
    for method, path, payload in [
        ("PUT", f"/api/projects/{project_id}", {"description": "已更新"}),
        ("PUT", f"/api/code-files/{file_id}", {
            "content": "print(2)\n", "change_desc": "验收更新", "expected_version": 1,
        }),
        ("POST", f"/api/code-files/{file_id}/rename", {"file_name": "renamed.py"}),
        ("POST", f"/api/projects/{project_id}/members", {"user_id": 102, "role_in_project": "reviewer"}),
    ]:
        response = _request(env, "owner_a", method, path, json=payload)
        assert response.status_code == 200, response.text
    client = TestClient(app)
    try:
        headers = {"Authorization": f"Bearer {env['tokens']['member_a']}"}
        response = client.get(f"/api/code-files/{file_id}", headers=headers)
        assert response.status_code == 200, response.text
        assert response.json()["data"]["content"] == "print(2)\n"
        assert response.json()["data"]["file_name"] == "renamed.py"
    finally:
        client.close()
    removed = _request(env, "owner_a", "DELETE", f"/api/projects/{project_id}/members/102")
    assert removed.status_code == 200, removed.text
    assert _request(env, "member_a", "GET", f"/api/code-files/{file_id}").status_code == 404
    versions = _request(env, "owner_a", "GET", f"/api/code-files/{file_id}/versions")
    assert versions.status_code == 200, versions.text
    assert versions.json()["data"]["total"] == 2
    assert {item["version_no"] for item in versions.json()["data"]["items"]} == {1, 2}
    deleted_file = _request(env, "owner_a", "DELETE", f"/api/code-files/{file_id}")
    assert deleted_file.status_code == 200, deleted_file.text
    deleted_project = _request(env, "owner_a", "DELETE", f"/api/projects/{project_id}")
    assert deleted_project.status_code == 200, deleted_project.text
    assert env["db"].get(Project, project_id).status == "deleted"
    assert env["db"].get(CodeFile, file_id).status == "deleted"


@pytest.mark.parametrize('method,suffix,body,permission', [
    ('GET', '', None, 'project:view'),
    ('POST', '', {'user_id': 103, 'role_in_project': 'reviewer'}, 'project:member:manage'),
    ('PUT', '/101', {'role_in_project': 'owner'}, 'project:member:manage'),
    ('DELETE', '/101', None, 'project:member:manage'),
])
def test_project_owner_cannot_manage_members_without_explicit_rbac(matrix_env, method, suffix, body, permission):
    env = matrix_env
    db = env['db']
    owner = env['users']['no_permission']
    project = Project(user_id=owner.id, project_name='成员权限独立验收', language='python')
    db.add(project)
    db.flush()
    project_id = project.id
    db.add_all([
        ProjectMember(project_id=project_id, user_id=owner.id, role_in_project='owner'),
        ProjectMember(project_id=project_id, user_id=101, role_in_project='reviewer'),
    ])
    db.commit()
    try:
        before = sorted((m.user_id, m.role_in_project)
                        for m in db.query(ProjectMember).filter_by(project_id=project_id))
        response = _request(env, 'no_permission', method, f'/api/projects/{project_id}/members{suffix}', json=body)
        assert response.status_code == 403, response.text
        assert response.json()['detail']['required_permission'] == permission
        db.expire_all()
        after = sorted((m.user_id, m.role_in_project)
                       for m in db.query(ProjectMember).filter_by(project_id=project_id))
        assert after == before
    finally:
        db.query(ProjectMember).filter_by(project_id=project_id).delete()
        db.query(Project).filter_by(id=project_id).delete()
        db.commit()


def test_enterprise_wallet_routes_require_current_company_admin(matrix_env):
    from app.models.billing_ledger import BillingOrder, BillingWallet
    from app.models.enterprise_org import Enterprise, EnterpriseMember

    db = matrix_env["db"]
    users = {
        account: User(username=f"matrix-wallet-{account}", password="x", role="user", status=1)
        for account in ("owner", "member", "outsider")
    }
    db.add_all(users.values())
    db.flush()
    env = {
        **matrix_env,
        "tokens": {account: create_access_token(user.id, user.role) for account, user in users.items()},
    }
    company = Enterprise(
        name="钱包权限矩阵企业", owner_id=users["owner"].id, seat_limit=2,
        status="active", paid_order_id="matrix-wallet-scope",
    )
    db.add(company)
    db.flush()
    company_id = company.id
    db.add_all([
        EnterpriseMember(enterprise_id=company_id, user_id=users["owner"].id, role="owner", status="active"),
        EnterpriseMember(enterprise_id=company_id, user_id=users["member"].id, role="member", status="active"),
    ])
    db.commit()

    subscriptions = "/api/billing/wallet/subscriptions"
    renewal = f"{subscriptions}/auto-renewal"
    reads = {
        "/api/billing/wallet/grants": {"items": [], "next_before_id": None},
        "/api/billing/order-history": {"items": [], "next_before_id": None},
        renewal: {"enabled": False, "quantity": None, "max_amount_milli": None, "last_attempt": None},
    }
    quote = {"product": "enterprise_renew", "quantity": 2, "enterprise_id": company_id}
    for path, expected in reads.items():
        url = f"{path}?enterprise_id={company_id}"
        response = _request(env, "owner", "GET", url)
        assert response.status_code == 200, response.text
        assert response.json()["data"] == expected
        for account in ("member", "outsider"):
            assert _request(env, account, "GET", url).status_code == 403

    for account in ("member", "outsider"):
        response = _request(env, account, "POST", f"{subscriptions}/quote", json=quote)
        assert response.status_code == 403, response.text
        response = _request(env, account, "POST", f"{subscriptions}/purchase", json={
            **quote, "client_request_id": f"matrix-wallet-{account}",
            "expected_pricing_version": "matrix-wallet", "expected_amount_milli": 34_500_000,
        })
        assert response.status_code == 403, response.text
        response = _request(env, account, "PUT", renewal, json={
            "enterprise_id": company_id, "enabled": True, "quantity": 2, "max_amount_milli": 34_500_000,
        })
        assert response.status_code == 403, response.text

    assert db.query(BillingOrder).filter_by(enterprise_id=company_id).count() == 0
    assert db.query(BillingWallet).filter_by(owner_type="enterprise", owner_id=company_id).count() == 0


def test_enterprise_billing_context_real_jwt_scope_and_revocation(matrix_env):
    """The preview never grants execution or reveals a third party's direct chat."""
    from app.models.enterprise_chat import EnterpriseConversation
    from app.models.enterprise_org import Enterprise, EnterpriseGroup, EnterpriseGroupMember, EnterpriseMember

    db, users = matrix_env["db"], matrix_env["users"]
    owner, member, outsider = users["owner_a"], users["member_a"], users["owner_b"]
    db.add(Enterprise(id=501, name="预览测试企业", owner_id=owner.id, seat_limit=5,
                      status="active", paid_order_id="preview-scope"))
    db.add_all([
        EnterpriseMember(enterprise_id=501, user_id=owner.id, role="owner", status="active"),
        EnterpriseMember(enterprise_id=501, user_id=member.id, role="member", status="active", default_group_id=601),
        EnterpriseMember(enterprise_id=501, user_id=outsider.id, role="member", status="active"),
        EnterpriseGroup(id=601, enterprise_id=501, name="预览测试组", status="active"),
        EnterpriseGroupMember(enterprise_id=501, group_id=601, user_id=member.id, role="member", status="active"),
        EnterpriseConversation(id=701, enterprise_id=501, kind="direct", conversation_key="preview-private",
                               participant_low_id=owner.id, participant_high_id=member.id, created_by=owner.id),
    ])
    db.commit()
    path = "/api/enterprises/501/conversations/701/assistant-billing-context"
    response = _request(matrix_env, "member_a", "GET", path)
    assert response.status_code == 200
    assert response.json()["data"] == {
        "status": "group", "group_id": 601, "group_name": "预览测试组", "enabled": True,
    }
    messages = _request(matrix_env, "member_a", "GET", "/api/enterprises/501/conversations/701/messages")
    assert messages.status_code == 200, messages.text
    assert messages.json()["data"]["assistant_available"] is False
    assert _request(matrix_env, "owner_b", "GET", path).status_code == 403
    assert _request(matrix_env, "anonymous", "GET", path).status_code == 401
    assert _request(matrix_env, "member_a", "GET", path.replace("501", "502")).status_code in {403, 404}
    group_member = db.query(EnterpriseGroupMember).filter_by(
        enterprise_id=501, group_id=601, user_id=member.id,
    ).one()
    group_member.status = "removed"
    db.commit()
    response = _request(matrix_env, "member_a", "GET", path)
    assert response.status_code == 200
    assert response.json()["data"]["status"] == "default_group_required"
    db.query(EnterpriseMember).filter_by(enterprise_id=501, user_id=member.id).one().status = "removed"
    db.commit()
    assert _request(matrix_env, "member_a", "GET", path).status_code == 403
    member.token_version += 1
    db.commit()
    assert _request(matrix_env, "member_a", "GET", path).status_code == 401
