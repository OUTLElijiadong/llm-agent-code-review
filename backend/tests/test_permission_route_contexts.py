"""Route discovery contracts in both flat and included-router FastAPI runtimes."""

import copy
import importlib.util
import inspect
from pathlib import Path

import pytest
from fastapi import APIRouter, Depends, FastAPI
from fastapi.testclient import TestClient

PATH = Path(__file__).resolve().parents[1] / "scripts/verify_permission_acceptance_https.py"
SPEC = importlib.util.spec_from_file_location("permission_route_contexts_runner", PATH)
m = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(m)


def test_complete_real_app_including_hidden_endpoints_without_lifespan(monkeypatch):
    from app.api.v1 import security
    from app.core.rbac_dependency import require_permission
    from app.main import app

    monkeypatch.setattr(app, "openapi", lambda: pytest.fail("OpenAPI cannot prove authorization"))
    plan = m.build_plan()
    # 钱包、企业项目、会话绑定等入口必须和实际的依赖图一起登记。
    assert len(plan["routes"]) == 590
    assert len({row["endpoint"] for row in plan["routes"]}) == 64
    paths = {(row["method"], row["path"]) for row in plan["routes"]}
    assert len(paths) == len(plan["routes"])
    assert {
        ("GET", "/api/enterprises/{enterprise_id}/conversations/proactive-settings"),
        ("PUT", "/api/enterprises/{enterprise_id}/conversations/proactive-settings"),
        ("GET", ("/api/enterprises/{enterprise_id}/conversations/{conversation_id}/"
                 "assistant-runs/{run_id}/clarification")),
        ("POST", ("/api/enterprises/{enterprise_id}/conversations/{conversation_id}/"
                  "assistant-runs/{run_id}/clarification/{request_id}/decision")),
        ("POST", ("/api/enterprises/{enterprise_id}/conversations/{conversation_id}/"
                  "assistant-runs/{run_id}/clarification/{request_id}/resume")),
        ("GET", "/api/pentest/admin/evidence/{public_id}"),
        ("GET", "/api/pentest/admin/evidence/{public_id}/executions/{execution_id}/activities"),
        ("POST", "/api/auth/login"),
        ("POST", "/v1/responses"),
        ("POST", "/api/discuss/sessions/{session_id}/stop"),
        ("POST", "/api/agent-teams/{team_id}/retry/preview"),
        ("POST", "/api/agent-teams/{team_id}/tasks/cancel"),
        ("GET", "/healthz"),
        ("GET", "/readyz"),
        ("GET", "/metrics"),
        ("GET", "/api/admin/llm/models/registry"),
        ("PUT", "/api/admin/llm/models/assignments"),
        ("GET", "/api/me/profile"),
        ("POST", "/api/me/profile/preference-prompted"),
        ("POST", "/api/sandboxes/remote-target-authorization"),
        ("GET", "/api/admin/observability/alerts/page"),
        ("GET", "/api/admin/overview/token-usage"),
        ("POST", "/api/billing/admin/refunds/{refund_no}/decision"),
        ("PUT", "/api/billing/admin/refund-reviewers/{user_id}"),
        ("GET", "/api/billing/admin/refund-reviewers"),
        ("GET", "/api/billing/refund-reviews"),
        ("GET", "/api/billing/wallet/grants"),
        ("GET", "/api/billing/order-history"),
        ("POST", "/api/billing/wallet/subscriptions/quote"),
        ("POST", "/api/billing/wallet/subscriptions/purchase"),
        ("GET", "/api/billing/wallet/subscriptions/auto-renewal"),
        ("PUT", "/api/billing/wallet/subscriptions/auto-renewal"),
        ("GET", "/api/billing/admin/overview"),
        ("POST", "/api/billing/admin/wallet-topups"),
        ("POST", "/api/admin/copilot-security/session-binding/reset"),
        ("GET", "/api/me/agent-runs"),
        ("POST", "/api/enterprise-asset-catalog/{publication_id}/runs"),
        ("GET", "/api/enterprise-asset-catalog/{publication_id}/runs/{run_id}"),
        ("GET", "/api/enterprise-asset-catalog/{publication_id}/runs/by-request/{request_key}"),
        ("GET", "/api/billing/admin/reservations/reconciliation"),
        ("GET", "/api/billing/admin/reservations/{reservation_id}/reconciliation/events"),
        ("POST", "/api/billing/admin/reservations/{reservation_id}/reconciliation/recover-stale"),
        ("POST", "/api/billing/admin/reservations/{reservation_id}/reconciliation/proposals"),
        ("POST", "/api/billing/admin/reservations/{reservation_id}/reconciliation/decision"),
        ("PUT", "/api/billing/admin/reconciliation/reviewers/{user_id}"),
        ("GET", "/api/billing/admin/reconciliation/reviewers"),
        ("GET", "/api/billing/reconciliation/reviews"),
        ("GET", "/api/billing/reconciliation/reviews/{reservation_id}"),
        ("GET", "/api/me/agents"),
        ("POST", "/api/me/agents"),
        ("GET", "/api/me/agents/{agent_id}"),
        ("PUT", "/api/me/agents/{agent_id}"),
        ("GET", "/api/me/agents/{agent_id}/versions"),
        ("POST", "/api/me/agents/{agent_id}/disable"),
        ("POST", "/api/me/agents/{agent_id}/runs"),
        ("GET", "/api/me/agents/{agent_id}/runs/by-request/{request_key}"),
        ("GET", "/api/me/agents/{agent_id}/runs/{run_id}"),
        ("POST", "/api/me/agents/{agent_id}/publication-requests"),
        ("GET", "/api/me/personal-agent-publications"),
        ("POST", "/api/me/personal-agent-publications/{publication_id}/withdraw"),
        ("GET", "/api/admin/personal-agent-publications"),
        ("POST", "/api/admin/personal-agent-publications/{publication_id}/decision"),
        ("POST", "/api/admin/personal-agent-publications/{publication_id}/revoke"),
        ("GET", "/api/personal-agent-catalog"),
        ("POST", "/api/personal-agent-catalog/{publication_id}/runs"),
        ("GET", "/api/personal-agent-catalog/{publication_id}/runs/by-request/{request_key}"),
        ("GET", "/api/personal-agent-catalog/{publication_id}/runs/{run_id}"),
        ("PUT", "/api/billing/admin/rate-reviewers/{user_id}"),
        ("GET", "/api/billing/admin/rate-reviewers"),
        ("GET", "/api/billing/rate-reviews"),
        ("GET", "/api/billing/rate-reviews/{catalog_id}"),
        ("POST", "/api/billing/rate-reviews/{catalog_id}/approve"),
        ("POST", "/api/billing/rate-reviews/{catalog_id}/reject"),
        ("POST", "/api/billing/rate-catalogs/{catalog_id}/cancel-requests"),
        ("GET", "/api/billing/rate-cancel-requests"),
        ("POST", "/api/billing/rate-cancel-requests/{request_id}/decision"),
        ("GET", "/api/billing/admin/rate-catalogs"),
        ("POST", "/api/billing/admin/rate-catalogs"),
        ("POST", "/api/billing/admin/rate-catalogs/{catalog_id}/approve"),
        ("POST", "/api/billing/admin/rate-catalogs/{catalog_id}/reject"),
        ("POST", "/api/billing/admin/rate-catalogs/{catalog_id}/cancel"),
        ("GET", "/api/billing/enterprises/{enterprise_id}/orders"),
        ("GET", "/api/admin/security-center/automatic-blocking"),
        ("PUT", "/api/admin/security-center/automatic-blocking"),
        ("POST", "/api/admin/security-center/automatic-blocking/release"),
        ("POST", "/api/admin/security-center/trace/ip"),
        ("GET", "/api/admin/security-center/surface"),
        ("GET", "/api/admin/security-center/traffic"),
        ("GET", "/api/admin/security-center/decoy"),
        ("POST", "/api/admin/security-center/decoy/apply"),
        ("GET", "/api/remote-pentest/rules"),
        ("POST", "/api/remote-pentest/tasks"),
        ("POST", "/api/remote-pentest/tasks/{public_id}/submit-authorization"),
        ("POST", "/api/remote-pentest/tasks/{public_id}/authorize"),
        ("POST", "/api/remote-pentest/tasks/{public_id}/start"),
        ("POST", "/api/remote-pentest/tasks/{public_id}/cancel"),
        ("GET", "/api/remote-pentest/tasks"),
        ("GET", "/api/remote-pentest/tasks/{public_id}"),
        ("GET", "/api/remote-pentest/tasks/{public_id}/report"),
        ("GET", "/api/remote-pentest/tasks/{public_id}/report/export"),
    } <= paths
    enterprise_scope_routes = {
        ("GET", "/api/enterprises/{enterprise_id}/projects"),
        ("GET", "/api/enterprises/{enterprise_id}/projects/owned-candidates"),
        ("GET", "/api/enterprises/{enterprise_id}/projects/{project_id}/grants"),
        ("GET", "/api/enterprises/{enterprise_id}/agent-teams"),
        ("GET", "/api/enterprises/{enterprise_id}/agent-teams/{team_id}"),
        ("GET", "/api/enterprises/{enterprise_id}/agent-teams/{team_id}/security-artifacts/{artifact_id}"),
        ("HEAD", "/api/enterprises/{enterprise_id}/agent-teams/{team_id}/security-artifacts/{artifact_id}"),
        ("POST", "/api/enterprises/{enterprise_id}/agent-teams/{team_id}/cancel"),
        ("POST", "/api/enterprises/{enterprise_id}/agent-teams/{team_id}/retry"),
        ("POST", "/api/enterprises/{enterprise_id}/projects"),
        ("PUT", "/api/enterprises/{enterprise_id}/projects/{project_id}/grants/{user_id}"),
        ("DELETE", "/api/enterprises/{enterprise_id}/projects/{project_id}/grants/{user_id}"),
        ("GET", "/api/enterprises/{enterprise_id}/knowledge/attachments"),
        ("GET", "/api/enterprises/{enterprise_id}/knowledge/attachments/search"),
        ("POST", "/api/enterprises/{enterprise_id}/knowledge/attachments"),
        ("GET", "/api/enterprises/{enterprise_id}/knowledge/attachments/{attachment_id}/download"),
        ("DELETE", "/api/enterprises/{enterprise_id}/knowledge/attachments/{attachment_id}"),
    }
    assert enterprise_scope_routes <= paths
    enterprise_rows = [row for row in plan["routes"] if (row["method"], row["path"]) in enterprise_scope_routes]
    assert len(enterprise_rows) == len(enterprise_scope_routes)
    assert all(
        row["endpoint"]
        in {
            "app/api/v1/enterprise_projects.py",
            "app/api/v1/enterprise_knowledge.py",
            "app/api/v1/enterprise_agent_teams.py",
        }
        and row["anonymous"] == "ready"
        and row["no_permission"] == "blocked"
        and "app.core.dependencies.get_current_user" in row["dependency_order"]
        and not row["unknown_dependencies"]
        for row in enterprise_rows
    )
    rate_catalog_routes = {
        ("GET", "/api/billing/admin/rate-catalogs"),
        ("POST", "/api/billing/admin/rate-catalogs"),
        ("POST", "/api/billing/admin/rate-catalogs/{catalog_id}/approve"),
        ("POST", "/api/billing/admin/rate-catalogs/{catalog_id}/reject"),
        ("POST", "/api/billing/admin/rate-catalogs/{catalog_id}/cancel"),
    }
    rate_catalog_rows = [row for row in plan["routes"]
                         if (row["method"], row["path"]) in rate_catalog_routes]
    assert len(rate_catalog_rows) == len(rate_catalog_routes)
    assert all(
        row["endpoint"] == "app/api/v1/billing.py"
        and row["guard"] == "app.core.dependencies.require_super_admin"
        and row["anonymous"] == row["no_permission"] == "ready"
        and not row["unknown_dependencies"]
        for row in rate_catalog_rows
    )
    recovery = [row for row in plan["routes"] if (
        row["method"], row["path"]
    ) == ("POST", "/api/billing/admin/reservations/{reservation_id}/reconciliation/recover-stale")]
    assert len(recovery) == 1
    assert recovery[0]["endpoint"] == "app/api/v1/billing.py"
    assert recovery[0]["guard"] == "app.core.dependencies.require_super_admin"
    assert recovery[0]["anonymous"] == recovery[0]["no_permission"] == "ready"
    assert "app.core.dependencies.get_current_user" in recovery[0]["dependency_order"]
    assert not recovery[0]["unknown_dependencies"]
    assert sum(row["anonymous"] == "ready" for row in plan["routes"]) == 574
    assert sum(row["no_permission"] == "ready" for row in plan["routes"]) == 356
    public_forum = [row for row in plan["routes"] if row["endpoint"] == "app/api/v1/forum.py"]
    assert len(public_forum) == 10
    assert all(
        "app.api.v1.forum._require_personal_account_forum_access" in row["dependency_order"]
        and not row["unknown_dependencies"]
        and row["anonymous"] == "ready"
        and row["no_permission"] == "blocked"
        for row in public_forum
    )
    vulnerability_endpoints = {
        "/api/security/vulnerability-sources": security.get_vulnerability_sources,
        "/api/security/vulnerability-records": security.get_vulnerability_records,
    }
    vulnerability_rows = [row for row in plan["routes"] if row["path"] in vulnerability_endpoints]
    assert len(vulnerability_rows) == 2
    assert {(row["method"], row["path"]) for row in vulnerability_rows} == {
        ("GET", path) for path in vulnerability_endpoints
    }
    assert all(
        row["endpoint"] == "app/api/v1/security.py"
        and row["guard"] == "app.core.rbac_dependency.require_permission.<locals>._dependency"
        and row["anonymous"] == row["no_permission"] == "ready"
        and "app.core.dependencies.get_current_user" in row["dependency_order"]
        and not row["unknown_dependencies"]
        for row in vulnerability_rows
    )
    guard_code = require_permission("security:view").__code__
    for route in m.iter_api_route_contexts(app.routes):
        if route.path not in vulnerability_endpoints:
            continue
        assert route.methods == {"GET"}
        assert route.endpoint is vulnerability_endpoints[route.path]
        guards = [
            dependency.call
            for dependency in route.dependant.dependencies
            if getattr(dependency.call, "__code__", None) is guard_code
        ]
        assert len(guards) == 1
        assert inspect.getclosurevars(guards[0]).nonlocals["permission_code"] == "security:view"
    stop_route = next(
        row
        for row in plan["routes"]
        if row["method"] == "POST" and row["path"] == "/api/discuss/sessions/{session_id}/stop"
    )
    assert stop_route["anonymous"] == "ready"
    assert stop_route["no_permission"] == "blocked"
    assert "app.core.dependencies.get_current_user" in stop_route["dependency_order"]
    feedback_stats = [row for row in plan["routes"] if row["method"] == "GET" and row["path"] == "/api/feedback/stats"]
    assert len(feedback_stats) == 1
    assert feedback_stats[0]["no_permission"] == "blocked"
    assert "app.core.dependencies.get_current_user" in feedback_stats[0]["dependency_order"]
    assert not feedback_stats[0]["unknown_dependencies"]
    blocking_routes = [row for row in plan["routes"] if "automatic-blocking" in row["path"]]
    assert len(blocking_routes) == 3
    assert all(row["guard"] == "app.core.dependencies.require_super_admin" for row in blocking_routes)
    new_security_routes = {
        ("POST", "/api/admin/security-center/trace/ip"),
        ("GET", "/api/admin/security-center/surface"),
        ("GET", "/api/admin/security-center/traffic"),
        ("GET", "/api/admin/security-center/decoy"),
        ("POST", "/api/admin/security-center/decoy/apply"),
    }
    security_rows = [row for row in plan["routes"] if (row["method"], row["path"]) in new_security_routes]
    assert len(security_rows) == len(new_security_routes)
    assert all(
        row["guard"] == "app.core.dependencies.require_super_admin"
        and row["anonymous"] == row["no_permission"] == "ready"
        and not row["unknown_dependencies"]
        for row in security_rows
    )
    private_assets = {
        "/api/agent-responses/runs/{run_id}/assets",
        "/api/agent-responses/assets/{asset_id}/image",
    }
    asset_routes = [row for row in plan["routes"] if row["path"] in private_assets]
    assert {row["path"] for row in asset_routes} == private_assets
    assert all(row["method"] == "GET" and row["anonymous"] == row["no_permission"] == "ready" for row in asset_routes)
    remote_guards = {
        ("GET", "/api/remote-pentest/rules"): "pentest:start",
        ("POST", "/api/remote-pentest/tasks"): "pentest:start",
        ("POST", "/api/remote-pentest/tasks/{public_id}/submit-authorization"): "pentest:start",
        ("POST", "/api/remote-pentest/tasks/{public_id}/authorize"): "pentest:authorize",
        ("POST", "/api/remote-pentest/tasks/{public_id}/start"): "pentest:start",
        ("POST", "/api/remote-pentest/tasks/{public_id}/cancel"): "pentest:start",
        ("GET", "/api/remote-pentest/tasks"): "pentest:view",
        ("GET", "/api/remote-pentest/tasks/{public_id}"): "pentest:view",
        ("GET", "/api/remote-pentest/tasks/{public_id}/report"): "pentest:view",
        ("GET", "/api/remote-pentest/tasks/{public_id}/report/export"): "pentest:view",
    }
    for method, path in remote_guards:
        route = next(row for row in plan["routes"] if (row["method"], row["path"]) == (method, path))
        assert route["endpoint"] == "app/api/v1/remote_pentest.py"
        assert route["guard"] == "app.core.rbac_dependency.require_permission.<locals>._dependency"
        assert route["anonymous"] == route["no_permission"] == "ready"
        assert not route["unknown_dependencies"]


@pytest.mark.parametrize(
    "kind", ["tiny", "missing_one", "duplicate", "changed_dependency", "changed_ready", "missing_source", "middleware"]
)
def test_plan_rejects_partial_or_modified_runtime_evidence(kind):
    plan = m.build_plan()
    if kind == "tiny":
        plan["routes"] = plan["routes"][-3:]
    if kind == "missing_one":
        plan["routes"].pop()
    if kind == "duplicate":
        plan["routes"].append(copy.deepcopy(plan["routes"][0]))
    if kind == "changed_dependency":
        plan["routes"][0]["dependency_order"] = ["app.core.database.get_db"]
    if kind == "changed_ready":
        next(row for row in plan["routes"] if row["anonymous"] == "ready")["anonymous"] = "blocked"
    if kind == "missing_source":
        plan["source_sha256"].pop("app/core/security.py")
    if kind == "middleware":
        plan["middleware"] = []
    # Recomputing a public digest must not legitimize changed dependency evidence.
    if kind in {"changed_dependency", "changed_ready"} and hasattr(m, "route_inventory"):
        plan["inventory"] = m.route_inventory(plan["routes"])
    with pytest.raises(ValueError):
        m.validate_plan(plan, PATH.parents[1])


def test_nested_context_keeps_prefix_parent_dependencies_and_real_execution_order():
    observed = []

    def app_dep():
        observed.append("app")

    def outer_dep():
        observed.append("outer")

    def include_dep():
        observed.append("include")

    def inner_dep():
        observed.append("inner")

    def route_dep():
        observed.append("route")

    def child_dep():
        observed.append("child")

    def parameter_dep(_value=Depends(child_dep)):
        observed.append("parameter")

    app = FastAPI(dependencies=[Depends(app_dep)])
    outer = APIRouter(prefix="/outer", dependencies=[Depends(outer_dep)])
    inner = APIRouter(prefix="/inner", dependencies=[Depends(inner_dep)])

    @inner.get("/items/{item_id}", dependencies=[Depends(route_dep)], include_in_schema=False)
    def endpoint(item_id: int, _value=Depends(parameter_dep)):
        observed.append("endpoint")
        return {"id": item_id}

    outer.include_router(inner, prefix="/nested", dependencies=[Depends(include_dep)])
    app.include_router(outer, prefix="/api")
    contexts = list(m.iter_api_route_contexts(app.routes))
    assert len(contexts) == 1
    route = contexts[0]
    assert route.path == "/api/outer/nested/inner/items/{item_id}"

    def ordered(dependant):
        for child in dependant.dependencies:
            yield from ordered(child)
        yield dependant.call

    calls = list(ordered(route.dependant))
    assert calls == [app_dep, outer_dep, include_dep, inner_dep, route_dep, child_dep, parameter_dep, endpoint]
    assert observed == []  # Introspection never executes dependencies/endpoints.
    with TestClient(app) as client:
        assert client.get("/api/outer/nested/inner/items/7").json() == {"id": 7}
    assert observed == ["app", "outer", "include", "inner", "route", "child", "parameter", "endpoint"]


def test_repeated_router_inclusion_keeps_distinct_paths():
    router = APIRouter()

    @router.get("/items")
    def endpoint():
        return {}

    app = FastAPI()
    app.include_router(router, prefix="/one")
    app.include_router(router, prefix="/two")
    assert [route.path for route in m.iter_api_route_contexts(app.routes)] == ["/one/items", "/two/items"]


def test_incomplete_discovery_is_rejected_during_generation(monkeypatch):
    from app.main import app

    rows = list(m.iter_api_route_contexts(app.routes))[-3:]
    monkeypatch.setattr(m, "iter_api_route_contexts", lambda _routes, **_kwargs: iter(rows))
    with pytest.raises(ValueError, match="完整性"):
        m.build_plan()


def test_unknown_tree_node_or_mount_cannot_be_silently_skipped():
    from starlette.routing import Mount

    app = FastAPI()
    with pytest.raises(ValueError, match="尚未支持"):
        list(m.iter_api_route_contexts([Mount("/sub", app=app)]))


def test_legacy_schema_requires_regeneration():
    plan = m.build_plan()
    plan["schema"] = 1
    with pytest.raises(ValueError, match="重新生成"):
        m.validate_plan(plan, PATH.parents[1])


def test_direct_runner_small_plan_never_logs_in_or_sends_requests(monkeypatch, tmp_path):
    runner = m.Runner("https://example.invalid", {"marker": "local"}, {}, tmp_path / "log.json", phase="matrix")
    monkeypatch.setattr(runner, "login", lambda _account: pytest.fail("invalid plan reached login"))
    with pytest.raises(ValueError):
        runner.run()
    assert runner.log["requests"] == [] and runner.log["status"] != "passed"


def test_flat_fallback_retains_direct_route_and_rejects_unknown_node(monkeypatch):
    from fastapi import routing

    def endpoint():
        return {}

    route = routing.APIRoute("/direct", endpoint)
    monkeypatch.delattr(routing, "iter_route_contexts", raising=False)
    assert list(m.iter_api_route_contexts([route])) == [route]
    with pytest.raises(ValueError, match="尚未支持"):
        list(m.iter_api_route_contexts([object()]))


def test_unknown_inherited_dependency_blocks_both_roles_without_execution(monkeypatch):
    import app.main as main_module
    from app.core.dependencies import get_current_user

    observed = []

    def unreviewed_parent():
        observed.append("would_run_before_auth")

    fixture = FastAPI()
    fixture.router.routes.extend(main_module.app.routes)
    fixture.user_middleware = list(main_module.app.user_middleware)
    router = APIRouter(dependencies=[Depends(unreviewed_parent)])

    @router.get("/unreviewed-parent")
    def endpoint(_user=Depends(get_current_user)):
        observed.append("endpoint")

    fixture.include_router(router, prefix="/api")
    monkeypatch.setattr(main_module, "app", fixture)
    plan = m.build_plan()
    row = next(row for row in plan["routes"] if row["path"] == "/api/unreviewed-parent")
    assert row["anonymous"] == row["no_permission"] == "blocked"
    assert row["dependency_order"][0].endswith("unreviewed_parent")
    assert row["unknown_dependencies"] == [row["dependency_order"][0]]
    assert observed == []


@pytest.mark.parametrize("spoof_doc_name", [False, True])
def test_business_starlette_http_route_cannot_disappear_from_complete_plan(monkeypatch, spoof_doc_name):
    from starlette.routing import Route

    import app.main as main_module

    async def business(request):
        pytest.fail("discovery executed business endpoint")

    if spoof_doc_name:
        business.__module__ = "fastapi.applications"
        business.__qualname__ = "FastAPI.setup.<locals>.openapi"
    fixture = FastAPI()
    fixture.router.routes.extend(main_module.app.routes)
    fixture.user_middleware = list(main_module.app.user_middleware)
    fixture.router.routes.append(Route("/api/uncovered-business", business, methods=["GET"]))
    monkeypatch.setattr(main_module, "app", fixture)
    with pytest.raises(ValueError, match="非APIRoute"):
        m.build_plan()


def test_existing_websocket_is_explicitly_unverified_and_source_bound():
    plan = m.build_plan()
    websocket = [row for row in plan["excluded_routes"] if row["kind"] == "websocket"]
    assert websocket == [
        {
            "kind": "websocket",
            "path": "/api/ws/discuss/{session_id}",
            "endpoint": "app.api.v1.ws_discussion.ws_discuss",
            "source": "app/api/v1/ws_discussion.py",
            "status": "not_tested",
            "reason": "HTTP权限矩阵不建立WebSocket连接，需独立验收",
        }
    ]
    assert websocket[0]["source"] in plan["source_sha256"]
    plan["excluded_routes"] = []
    with pytest.raises(ValueError, match="完整路由"):
        m.validate_plan(plan, PATH.parents[1])


def test_studio_guard_is_source_bound_and_all_studio_routes_are_negative_tested():
    plan = m.build_plan()
    studio = [row for row in plan["routes"] if row["endpoint"] == "app/api/v1/agent_studio.py"]
    assert len(studio) == 15
    assert all(row["anonymous"] == row["no_permission"] == "ready" for row in studio)
    assert "app/services/agent_studio_service.py" in plan["source_sha256"]
    assert all(not row["unknown_dependencies"] for row in studio)
