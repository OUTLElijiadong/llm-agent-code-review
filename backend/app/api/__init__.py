"""
API路由聚合模块
"""

from fastapi import APIRouter, Depends

from app.core.dependencies import require_code_user
from app.api.v1 import (
    admin_agent_releases,
    admin_autoloop,
    admin_copilot,
    admin_overview,
    admin_security_center,
    agent_browser,
    agent_catalog,
    agent_governance,
    agent_mesh,
    agent_responses,
    agent_studio,
    agent_teams,
    agents,
    ai_chat,
    ai_logs,
    ai_prompt,
    api_config,
    audit,
    auth,
    avatars,
    beta_invites,
    billing,
    butler_council,
    code_files,
    coding_agent,
    copilot_security,
    secops,
    copilot_security_analytics,
    dashboard,
    enterprise_agent_teams,
    enterprise_assets,
    enterprise_chat,
    enterprise_content,
    enterprise_knowledge,
    enterprise_org,
    enterprise_projects,
    enterprise_remote_approval,
    evolution,
    feedback,
    forum,
    issues,
    knowledge,
    llm_config,
    maintenance,
    mcp_governance,
    pentest,
    pentest_admin_evidence,
    personal_agent_publications,
    personal_agents,
    project_members,
    projects,
    public_approval,
    public_wechat_bind,
    rbac,
    remote_pentest,
    reports,
    review,
    rules,
    sandboxes,
    security,
    user_profile,
    users,
    wechat_fund_admin,
)

api_router = APIRouter()
api_router.include_router(auth.router, prefix="/auth", tags=["鉴权"])
api_router.include_router(billing.router)
api_router.include_router(wechat_fund_admin.router)
api_router.include_router(personal_agents.router)
api_router.include_router(personal_agent_publications.router)
api_router.include_router(enterprise_org.router, prefix="/enterprises", tags=["企业组织"])
api_router.include_router(enterprise_projects.router)
api_router.include_router(enterprise_assets.router)
api_router.include_router(enterprise_assets.publication_router)
api_router.include_router(enterprise_assets.platform_publication_router)
api_router.include_router(enterprise_chat.router)
api_router.include_router(enterprise_agent_teams.router)
api_router.include_router(enterprise_content.router)
api_router.include_router(enterprise_knowledge.router)
api_router.include_router(enterprise_remote_approval.router)
api_router.include_router(users.router, prefix="/users", tags=["用户管理"])
api_router.include_router(projects.router, prefix="/projects", tags=["项目"], dependencies=[Depends(require_code_user)])
# v2.4: 项目成员管理(挂在 /projects/{project_id}/members 下)
api_router.include_router(project_members.router, prefix="/projects/{project_id}/members", tags=["项目成员"])
api_router.include_router(code_files.router, prefix="/code-files", tags=["代码文件"], dependencies=[Depends(require_code_user)])
api_router.include_router(rules.router, prefix="/rules", tags=["规则"], dependencies=[Depends(require_code_user)])
api_router.include_router(review.router, prefix="/review", tags=["审查"], dependencies=[Depends(require_code_user)])
api_router.include_router(issues.router, prefix="/issues", tags=["问题"], dependencies=[Depends(require_code_user)])
api_router.include_router(reports.router, prefix="/reports", tags=["报告"])
api_router.include_router(dashboard.router, prefix="/dashboard", tags=["仪表盘"])
api_router.include_router(ai_logs.router, prefix="/ai-logs", tags=["AI日志"])
api_router.include_router(ai_chat.router, prefix="/ai", tags=["AI助手"])
api_router.include_router(ai_prompt.router, prefix="/ai-prompt", tags=["AI提示词"])
api_router.include_router(security.router, prefix="/security", tags=["安全审计"])
api_router.include_router(sandboxes.router, prefix="/sandboxes", tags=["代码沙箱"], dependencies=[Depends(require_code_user)])
api_router.include_router(agents.router, prefix="/agents", tags=["Agent中心"], dependencies=[Depends(require_code_user)])
api_router.include_router(evolution.router, prefix="/evolution", tags=["Agent自进化"], dependencies=[Depends(require_code_user)])
api_router.include_router(audit.router, prefix="/admin/audit", tags=["操作审计"])
api_router.include_router(api_config.router, tags=["API配置"])
api_router.include_router(maintenance.router, prefix="/maintenance", tags=["维修工单"])
api_router.include_router(feedback.router, prefix="/feedback", tags=["用户反馈"])
api_router.include_router(forum.router, prefix="/forum", tags=["开发者论坛"])
api_router.include_router(user_profile.router, prefix="/me", tags=["用户画像"])
api_router.include_router(avatars.router, tags=["用户头像"])
api_router.include_router(knowledge.router, prefix="/knowledge", tags=["个人知识库"], dependencies=[Depends(require_code_user)])
api_router.include_router(llm_config.router, prefix="/admin/llm", tags=["大模型配置"])
api_router.include_router(mcp_governance.router, prefix="/admin/mcp", tags=["MCP 治理"])
api_router.include_router(agent_governance.router, prefix="/admin", tags=["Agent治理"])
api_router.include_router(admin_copilot.router, prefix="/admin/copilot", tags=["管理员副驾驶"])
api_router.include_router(copilot_security.router, prefix="/admin/copilot-security", tags=["小菱安全中心"])
api_router.include_router(copilot_security_analytics.router, prefix="/admin/copilot-security", tags=["小菱安全中心"])
api_router.include_router(admin_autoloop.router, prefix="/admin/autoloop", tags=["AutoLoop 自主运维"])
api_router.include_router(public_approval.router, prefix="/public", tags=["一次性审批"])
api_router.include_router(public_wechat_bind.router, prefix="/public", tags=["微信扫码绑定"])
api_router.include_router(secops.router, prefix="/admin/secops", tags=["小菱安全运营"])
api_router.include_router(admin_overview.router, prefix="/admin", tags=["管理员总览"])
api_router.include_router(admin_security_center.router, prefix="/admin/security-center", tags=["管理员安全中心"])
api_router.include_router(agent_studio.router, prefix="/agent-studio", tags=["Agent 工坊"], dependencies=[Depends(require_code_user)])
api_router.include_router(agent_responses.router, prefix="/agent-responses", tags=["Responses Agent"])
api_router.include_router(coding_agent.router, prefix="/coding-agent", tags=["编程智能体"])
api_router.include_router(agent_browser.router, prefix="/agent-browser", tags=["小菱受控页面操作"])
api_router.include_router(agent_mesh.router, prefix="/agent-mesh", tags=["小菱 Agent Mesh"])
api_router.include_router(agent_teams.router, prefix="/agent-teams", tags=["小菱动态子 Agent 团队"])
api_router.include_router(agent_catalog.router, prefix="/agent-catalog", tags=["Agent 目录"], dependencies=[Depends(require_code_user)])
api_router.include_router(admin_agent_releases.router, prefix="/admin/agent-releases", tags=["Agent 发布审批"])
api_router.include_router(beta_invites.router, prefix="/admin/beta-codes", tags=["内测码管理"])
# RBAC 权限管理(角色/权限/菜单/数据范围,全部要求管理员身份)
api_router.include_router(rbac.router, prefix="/rbac", tags=["RBAC权限管理"])
# 授权渗透测试(七阶段流水线, 创建/授权/启动/进度/取消)
api_router.include_router(pentest.router, prefix="/pentest", tags=["渗透测试"])
api_router.include_router(pentest_admin_evidence.router, prefix="/pentest")
api_router.include_router(remote_pentest.router, prefix="/remote-pentest", tags=["远程网站安全评估"])
api_router.include_router(butler_council.router, prefix="/butler-council", tags=["小菱协同群"])
