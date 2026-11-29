"""管理页面、OpenAPI 与 Responses 能力注册表契约测试。"""

from __future__ import annotations

import re
from pathlib import Path

import pytest

from app.main import app
from app.services.admin_capability_registry import (
    ADMIN_CAPABILITIES,
    ADMIN_PAGE_ROUTES,
    CAPABILITY_BY_CODE,
    READ,
    describe_capabilities,
    discovery_tool_schema,
    execution_tool_schema,
    operation_contract,
)
from app.services.admin_capability_service import AdminCapabilityError, prepare_request
from app.services.page_guide_service import ADMIN_SHELL_SHORTCUT_ROUTES

REPO_ROOT = Path(__file__).resolve().parents[4]

FRONTEND_API_CAPABILITY = {
    # 小菱安全中心：页面调用的 6 个接口（读走 security:view，写/停机走 super_admin）
    "copilotSecurity:getCopilotSecurityCenter": "copilot_security.center.get",
    "copilotSecurity:updateCopilotSecurityPolicy": "copilot_security.policy.update",
    "copilotSecurity:applyCopilotSecurityPreset": "copilot_security.preset.apply",
    "copilotSecurity:toggleCopilotSecurityKillSwitch": "copilot_security.kill_switch.set",
    "copilotSecurity:resetCopilotSecuritySessionBinding": "copilot_security.session_binding.reset",
    "copilotSecurity:scanCopilotSecurityText": "copilot_security.scan",
    "copilotSecurity:listCopilotSecurityEvents": "copilot_security.events.list",
    "copilotSecurity:getMyDevices": "copilot_security.devices.list",
    "copilotSecurity:registerMyDevice": "copilot_security.devices.register",
    "copilotSecurity:setMyDeviceMemory": "copilot_security.devices.enabled",
    "copilotSecurity:trustCurrentIp": "copilot_security.allowlist.trust_current",
    "adminApproval:listPendingApprovals": "approvals.list",
    "adminApproval:bulkApproveApprovals": "approvals.approve",
    "copilotSecurity:getSecOpsDigest": "secops.threat_digest",
    "copilotSecurity:getSecOpsBaseline": "secops.baseline_check",
    "copilotSecurity:getSecOpsPatrol": "secops.patrol_status",
    "copilotSecurity:blockSecOpsSource": "secops.block_apply",
    "pentestEvidence:inspectPentestEvidence": "pentest_evidence.inspect",
    "pentestEvidence:listPentestActivities": "pentest_evidence.activities",
    "adminOverview:getSystemStatus": "overview.system",
    "adminOverview:getSecurityPosture": "overview.security",
    "adminOverview:getLoginGeo": "overview.geo",
    "adminOverview:getAgentsActivity": "overview.agent_activity",
    "adminOverview:getTokenUsageTrend": "overview.token_usage",
    "adminGovernance:getGovernanceOverview": "governance.overview",
    "adminGovernance:listGovernanceAgents": "governance.agents.list",
    "adminGovernance:listAgentMemory": "knowledge.memory.list",
    "adminGovernance:createAgentMemory": "knowledge.memory.create",
    "adminGovernance:listAgentKnowledge": "knowledge.docs.list",
    "adminGovernance:createAgentKnowledgeDoc": "knowledge.docs.create",
    "adminGovernance:activateAgentKnowledgeDoc": "knowledge.docs.activate",
    "adminGovernance:listAgentKnowledgeSources": "knowledge.sources.list",
    "adminGovernance:upsertAgentKnowledgeSource": "knowledge.sources.upsert",
    "adminGovernance:crawlAgentKnowledgeSources": "knowledge.sources.crawl",
    "adminGovernance:listApprovals": "approvals.list",
    "adminGovernance:approveItem": "approvals.approve",
    "adminGovernance:rejectItem": "approvals.reject",
    "adminGovernance:listPolicies": "policies.list",
    "adminGovernance:upsertPolicy": "policies.upsert",
    "adminGovernance:evaluatePolicy": "policies.evaluate",
    "adminGovernance:listPolicyDecisions": "policies.decisions.list",
    "adminGovernance:listToolCalls": "tools.calls.list",
    "adminGovernance:listToolPermissions": "tools.permissions.list",
    "adminGovernance:upsertToolPermission": "tools.permissions.upsert",
    "adminGovernance:listJobs": "jobs.list",
    "adminGovernance:runJob": "jobs.run",
    "adminGovernance:updateJob": "jobs.update",
    "adminGovernance:getObservabilityOverview": "observability.overview",
    "adminSecurityCenter:getSecurityCenterOverview": "security_center.overview",
    "adminSecurityCenter:getSecurityCenterEvents": "security_center.events",
    "adminSecurityCenter:updateSecurityMonitorPolicy": "security_center.policy.update",
    "adminSecurityCenter:runSecurityMonitor": "observability.security.run_monitor",
    "adminSecurityCenter:traceSecurityIp": "security_center.trace",
    "adminSecurityCenter:getDefenseSurface": "security_center.surface",
    "adminSecurityCenter:getTrafficSummary": "security_center.traffic",
    "adminSecurityCenter:getDecoyStatus": "security_center.decoy.get",
    "adminSecurityCenter:applyDecoyRedirect": "security_center.decoy.apply",
    "adminGovernance:listAlertsPage": "observability.alerts.list",
    "adminGovernance:resolveAlert": "observability.alerts.resolve",
    "adminGovernance:listRewardEvents": "rewards.events.list",
    "adminGovernance:createRewardEvent": "rewards.events.create",
    "adminGovernance:listArtifactVersions": "rollback.versions.list",
    "adminGovernance:createArtifactVersion": "rollback.versions.create",
    "adminGovernance:rollbackArtifactVersion": "rollback.versions.rollback",
    "agentStudio:listAgentReleaseApprovals": "agent_releases.approvals.list",
    "agentStudio:listAdminAgentReleases": "agent_releases.agents.list",
    "agentStudio:approveAgentRelease": "agent_releases.approve",
    "agentStudio:rejectAgentRelease": "agent_releases.reject",
    "agentStudio:reviseAgentRelease": "agent_releases.revise",
    "agentStudio:disableCustomAgent": "agent_releases.disable",
    "agentStudio:rollbackCustomAgent": "agent_releases.rollback",
    "betaCode:listBetaCodes": "beta_codes.list",
    "betaCode:generateBetaCodes": "beta_codes.generate",
    "betaCode:revokeBetaCode": "beta_codes.revoke",
    "betaCode:deleteBetaCode": "beta_codes.delete",
    "user:getUsers": "users.list",
    "user:resetPassword": "users.reset_password",
    "user:toggleUserStatus": "users.toggle_status",
    "user:deleteUser": "users.delete",
    "rbac:listRoles": "rbac.roles.list",
    "rbac:updateRole": "rbac.roles.update",
    "rbac:listPermissions": "rbac.permissions.list",
    "rbac:fetchRolePermissions": "rbac.roles.permissions.get",
    "rbac:assignRolePermissions": "rbac.roles.permissions.assign",
    "rbac:fetchRoleDataScope": "rbac.roles.data_scope.get",
    "rbac:updateRoleDataScope": "rbac.roles.data_scope.update",
    "rbac:assignUserRoles": "rbac.users.roles.assign",
    "project:getProjects": "rbac.roles.projects.list",
    "aiLog:getAiLogs": "ai_logs.list",
    "aiLog:getAiLogDetail": "ai_logs.get",
    "audit:listAuditLogs": "audit.list",
    "evolution:getFeedback": "evolution.feedback",
    "evolution:listExperiences": "evolution.experiences",
    "evolution:listEvalCases": "evolution.eval_cases",
    "evolution:runEvolution": "evolution.run",
    "evolution:triggerEvolution": "evolution.trigger",
    "evolution:listProposals": "evolution.proposals.list",
    "evolution:evaluateProposal": "evolution.proposals.evaluate",
    "evolution:approveProposal": "evolution.proposals.approve",
    "evolution:rejectProposal": "evolution.proposals.reject",
    "evolution:rollbackProposal": "evolution.proposals.rollback",
    "agent:listRuntimeAgents": "skills.agents.list",
    "agent:listAgentSkills": "skills.list",
    "agent:invokeAgentSkill": "skills.invoke",
    "agent:listSkillRecords": "skills.records.list",
    "knowledge:getEmbeddingConfig": "embedding.config.get",
    "knowledge:updateEmbeddingConfig": "embedding.config.update",
    "knowledge:reembedAll": "embedding.config.reembed",
    "llmConfig:getLlmConfig": "llm.config.get",
    "llmConfig:updateLlmConfig": "llm.config.update",
    "llmConfig:testLlmConfig": "llm.config.test",
    "llmConfig:fetchLlmModels": "llm.config.models",
    "llmConfig:getModelRegistry": "llm.config.registry.get",
    "llmConfig:syncModelRegistry": "llm.config.registry.sync",
    "llmConfig:saveModelRegistry": "llm.config.registry.save",
    "llmConfig:saveModelAssignments": "llm.config.assignments.save",
    "mcpGovernance:listMcpServers": "mcp.servers.list",
    "mcpGovernance:seedRecommendedMcpServers": "mcp.servers.seed_recommended",
    "mcpGovernance:createMcpServer": "mcp.servers.create",
    "mcpGovernance:updateMcpServer": "mcp.servers.update",
    "mcpGovernance:deleteMcpServer": "mcp.servers.delete",
    "mcpGovernance:checkMcpServer": "mcp.servers.health",
    "mcpGovernance:syncMcpTools": "mcp.servers.sync_tools",
    "mcpGovernance:listMcpTools": "mcp.tools.list",
    "mcpGovernance:updateMcpTool": "mcp.tools.update",
    "mcpGovernance:listMcpBindings": "mcp.bindings.list",
    "mcpGovernance:upsertMcpBinding": "mcp.bindings.upsert",
    "mcpGovernance:deleteMcpBinding": "mcp.bindings.delete",
    "mcpGovernance:listCapabilityAliases": "mcp.aliases.list",
    "mcpGovernance:createCapabilityAlias": "mcp.aliases.create",
    "mcpGovernance:updateCapabilityAlias": "mcp.aliases.update",
    "mcpGovernance:deleteCapabilityAlias": "mcp.aliases.delete",
    "mcpGovernance:listSandboxWorkers": "sandbox.workers.list",
    "mcpGovernance:createSandboxWorker": "sandbox.workers.create",
    "mcpGovernance:updateSandboxWorker": "sandbox.workers.update",
    "mcpGovernance:checkSandboxWorker": "sandbox.workers.health",
    "mcpGovernance:seedProductionFallbackWorker": "sandbox.workers.seed_production",
    "report:listTemplates": "report_templates.list",
    "report:createTemplate": "report_templates.create",
    "report:updateTemplate": "report_templates.update",
    "report:deleteTemplate": "report_templates.delete",
}


def _frontend_admin_routes() -> set[str]:
    source = (REPO_ROOT / "frontend/src/router/index.ts").read_text(encoding="utf-8")
    admin_block = source.split("path: '/admin'", 1)[1].split("path: '/403'", 1)[0]
    children = set(
        re.findall(
            r"(?m)^        path:\s*'([^']+)',\n        name:\s*'"
            r"Admin(?:Governance|Operations|Access|Platform|Security)Center'",
            admin_block,
        )
    )
    return {f"/admin/{path}" for path in children} | {"/report/templates"}


def _admin_menu_routes() -> set[str]:
    source = (REPO_ROOT / "frontend/src/components/admin/AdminLayout.vue").read_text(encoding="utf-8")
    return set(re.findall(r"\{\s*path:\s*'(/[^']+)'", source))


def _admin_view_api_imports() -> set[str]:
    views = list((REPO_ROOT / "frontend/src/views/admin").glob("*.vue"))
    views.append(REPO_ROOT / "frontend/src/views/report/ReportTemplateManage.vue")
    imported: set[str] = set()
    pattern = re.compile(r"import\s*\{([^}]+)\}\s*from\s*'@/api/([^']+)'", re.DOTALL)
    for path in views:
        source = path.read_text(encoding="utf-8")
        for names, module in pattern.findall(source):
            for raw_name in names.split(","):
                name = raw_name.strip()
                if not name or name.startswith("type "):
                    continue
                imported.add(f"{module}:{name.split(' as ', 1)[0].strip()}")
    return imported


def test_agent_capability_pages_and_navigation_only_shortcuts_are_explicit() -> None:
    expected = set(ADMIN_PAGE_ROUTES)
    assert _frontend_admin_routes() == expected - {"/forum", "/support"}
    assert _admin_menu_routes() == (
        (expected - {"/report/templates"}) | {"/forum", "/support"}
        | set(ADMIN_SHELL_SHORTCUT_ROUTES)
    )
    assert not any(spec.page in ADMIN_SHELL_SHORTCUT_ROUTES for spec in ADMIN_CAPABILITIES)

    mapped_pages = {spec.page for spec in ADMIN_CAPABILITIES}
    assert mapped_pages == expected
    for page in expected:
        assert any(spec.page == page for spec in ADMIN_CAPABILITIES), page


def test_report_template_capabilities_remain_admin_only() -> None:
    specs = [spec for spec in ADMIN_CAPABILITIES if spec.code.startswith("report_templates.")]

    assert {spec.code for spec in specs} == {
        "report_templates.list",
        "report_templates.create",
        "report_templates.update",
        "report_templates.delete",
    }
    assert {spec.page for spec in specs} == {"/report/templates"}
    assert {spec.permission for spec in specs} == {"report:template_manage"}


def test_all_registered_capabilities_bind_existing_openapi_operations() -> None:
    openapi = app.openapi()
    # 固定角色模型移除新建角色与页面未使用的逐用户角色查询能力。
    # 小菱安全中心新增 10 条（读 7 + 写/停机 3），基线 145 → 155。
    # 小菱安全运营新增 8 条，基线 155 → 163。
    # 会话绑定重置沿用已有的超管权限与高风险约束，基线 163 → 164。
    # 换网自助解锁新增 trust-current，基线 173 → 174。
    assert len(ADMIN_CAPABILITIES) == 174
    assert len(CAPABILITY_BY_CODE) == len(ADMIN_CAPABILITIES)
    for spec in ADMIN_CAPABILITIES:
        contract = operation_contract(spec, openapi)
        assert contract.schema["type"] == "object"
        assert contract.schema["additionalProperties"] is False
        if spec.method == "GET":
            assert spec.risk == READ


def test_every_api_function_imported_by_admin_views_maps_to_a_capability() -> None:
    imported = _admin_view_api_imports()
    assert imported == set(FRONTEND_API_CAPABILITY)
    assert CAPABILITY_BY_CODE["security_center.decoy.apply"].risk == "critical"
    reset = CAPABILITY_BY_CODE["copilot_security.session_binding.reset"]
    assert (reset.risk, reset.permission) == ("critical", "super_admin")
    for api_function, capability in FRONTEND_API_CAPABILITY.items():
        assert capability in CAPABILITY_BY_CODE, api_function


def test_pentest_evidence_capabilities_are_super_admin_main_session_only() -> None:
    from app.services.agent_responses_service import _SUPER_ADMIN_ONLY_CAPABILITIES
    from app.services.site_agent_service import capability_requires_main_session, resolve_site_input

    for name in ("pentest_evidence.inspect", "pentest_evidence.activities"):
        spec = CAPABILITY_BY_CODE[name]
        assert spec.method == "GET"
        assert spec.permission == "server_ops:view"
        assert name in _SUPER_ADMIN_ONLY_CAPABILITIES
        assert capability_requires_main_session("admin", name)
        with pytest.raises(ValueError, match="主会话"):
            resolve_site_input({"operation": "execute_capability", "scope": "admin", "capability": name,
                                "params": {}})


def test_external_knowledge_source_mutations_require_server_operations_permission() -> None:
    assert CAPABILITY_BY_CODE["knowledge.sources.list"].permission == "agent:view"
    assert CAPABILITY_BY_CODE["knowledge.sources.upsert"].permission == "server_ops:execute"
    assert CAPABILITY_BY_CODE["knowledge.sources.crawl"].permission == "server_ops:execute"


def test_discovery_returns_exact_page_contracts() -> None:
    rows = describe_capabilities(app.openapi(), page="/admin/platform", query="llm.config")
    assert {row["capability"] for row in rows} == {
        "llm.config.get",
        "llm.config.update",
        "llm.config.test",
        "llm.config.models",
        "llm.config.registry.get",
        "llm.config.registry.sync",
        "llm.config.registry.save",
        "llm.config.assignments.save",
    }
    update = next(row for row in rows if row["capability"] == "llm.config.update")
    assert "api_key" in update["parameters"]["properties"]
    assert update["risk"] == "critical"


def test_security_center_capabilities_are_explicitly_super_admin_only() -> None:
    rows = describe_capabilities(app.openapi(), page="/admin/security-center")
    assert {row["capability"] for row in rows} == {
        "security_center.overview",
        "security_center.events",
        "security_center.policy.get",
        "security_center.policy.update",
        # 溯源/防御面/流量元数据三条只读能力同样只对唯一超级管理员开放
        "security_center.trace",
        "security_center.surface",
        "security_center.traffic",
        "security_center.decoy.get",
        "security_center.automatic_blocking.get",
        "security_center.automatic_blocking.update",
        "security_center.automatic_blocking.release",
        "security_center.decoy.apply",
    }
    assert {row["permission"] for row in rows} == {"super_admin"}


def test_admin_legacy_routes_redirect_to_a_canonical_center() -> None:
    source = (REPO_ROOT / "frontend/src/router/index.ts").read_text(encoding="utf-8")
    admin_block = source.split("path: '/admin'", 1)[1].split("path: '/403'", 1)[0]
    redirect_targets = set(re.findall(r"redirect:\s*\{\s*path:\s*'(/admin/[^']+)'", admin_block))

    assert redirect_targets
    assert redirect_targets <= _admin_menu_routes()


def test_prepare_request_separates_path_query_and_body() -> None:
    openapi = app.openapi()
    spec = CAPABILITY_BY_CODE["rbac.roles.data_scope.update"]
    path, query, body = prepare_request(
        spec,
        {"role_id": 7, "scope_type": "custom", "project_ids": [11, 12]},
        openapi,
    )
    assert path == "/api/rbac/roles/7/data-scope"
    assert query == {}
    assert body == {"scope_type": "custom", "project_ids": [11, 12]}

    with pytest.raises(AdminCapabilityError, match="不接受参数"):
        prepare_request(spec, {"role_id": 7, "scope_type": "all", "shell": "id"}, openapi)
    with pytest.raises(AdminCapabilityError, match="缺少必填参数"):
        prepare_request(spec, {"role_id": 7}, openapi)


def test_tool_schemas_expose_only_registry_codes_not_http_path_or_method() -> None:
    discovery = discovery_tool_schema()
    execution = execution_tool_schema()
    assert discovery["name"] == "admin_describe_capabilities"
    assert execution["name"] == "admin_execute_capability"
    properties = execution["parameters"]["properties"]
    assert set(properties) == {"capability", "params"}
    assert set(properties["capability"]["enum"]) == set(CAPABILITY_BY_CODE)
