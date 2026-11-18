import copy
import json
from types import SimpleNamespace

from app.services import agent_mesh_dispatcher as dispatcher


def dependency(key, kind, digest, data):
    return {
        "task_key": key,
        "title": key,
        "result": {
            "status": "completed",
            "enterprise_review_scope": {"kind": kind, "input_sha256": digest},
            "evidence": [{"source": "request_scoped_agent", "data": data}],
        },
    }


def issue(level, *, line=7, title="订单重复求和", issue_type="潜在Bug"):
    return {"line_number": line, "severity": level, "title": title, "issue_type": issue_type}


def test_scoped_quality_conflict_keeps_inputs_and_references_both_raw_assertions():
    rows = [
        dependency("review_a", "code_reviewer", "a" * 64, {"issues": [issue("高")]}),
        dependency("review_b", "code_reviewer", "a" * 64, {"issues": [issue("low")]}),
        dependency("empty", "code_reviewer", "a" * 64, {"issues": []}),
        dependency("other_version", "code_reviewer", "b" * 64, {"issues": [issue("中")]}),
    ]
    before = copy.deepcopy(rows)

    rendered, conflicts = dispatcher._enterprise_team_dependency_context(
        {"dependency_results": rows}, compare_reviews=True,
    )

    raw, _, annotated = rendered.partition("\n前序冲突 JSON")
    assert json.loads(raw) == before == rows
    assert annotated
    assert conflicts == [{
        "kind": "severity", "line": 7,
        "sources": [
            {"dependency_index": 0, "path": "/evidence/0/data/issues/0/severity", "value": "高"},
            {"dependency_index": 1, "path": "/evidence/0/data/issues/0/severity", "value": "低"},
        ],
    }]


def test_empty_unknown_unsupported_and_different_location_do_not_contradict():
    rows = [
        dependency("review_a", "code_reviewer", "a" * 64, {"issues": [issue("高")]}),
        dependency("no_issue", "code_reviewer", "a" * 64, {"issues": []}),
        dependency("unknown", "code_reviewer", "a" * 64, {"issues": [issue("自创分级")]}),
        dependency("other_line", "code_reviewer", "a" * 64, {"issues": [issue("低", line=8)]}),
        dependency("security", "code_reviewer", "a" * 64,
                   {"issues": [issue("低", issue_type="安全漏洞"), issue("高", issue_type="安全漏洞")]}),
    ]
    rows[1]["result"].pop("enterprise_review_scope")
    rendered, conflicts = dispatcher._enterprise_team_dependency_context(
        {"dependency_results": rows}, compare_reviews=True,
    )
    assert json.loads(rendered) == rows
    assert conflicts == []


def test_language_conflict_and_raw_context_have_separate_byte_bounds():
    rows = [
        dependency("skill_a", "language_detector", "c" * 64, {"language": "python"}),
        dependency("skill_b", "language_detector", "c" * 64, {"language": "javascript"}),
    ]
    rows[0]["result"]["summary"] = ""
    raw, _ = dispatcher._enterprise_team_dependency_context({"dependency_results": rows})
    rows[0]["result"]["summary"] = "x" * (32000 - len(raw.encode("utf-8")))
    rendered, conflicts = dispatcher._enterprise_team_dependency_context(
        {"dependency_results": rows}, compare_reviews=True,
    )
    assert len(rendered.encode("utf-8")) == 32000
    assert json.loads(rendered) == rows
    assert conflicts[0]["kind"] == "language"
    assert len(json.dumps(conflicts, ensure_ascii=False).encode("utf-8")) <= 2048


def test_handler_sets_scope_from_input_and_emits_conflict_on_scoped_local_review(monkeypatch):
    observed = {}

    class FakeOrchestrator:
        def review_code(self, code, rules, language, **kwargs):
            observed["rules"] = rules
            return SimpleNamespace(success=True, data={"issues": [], "summary": "完成", "score": 100})

    monkeypatch.setattr(
        "app.agents.orchestrator.get_request_orchestrator",
        lambda *_args, **_kwargs: FakeOrchestrator(),
    )
    rows = [
        dependency("review_a", "code_reviewer", "a" * 64, {"issues": [issue("高")]}),
        dependency("review_b", "code_reviewer", "a" * 64, {"issues": [issue("中")]}),
    ]
    request = {
        "context": {"enterprise_id": 15},
        "payload": {
            "execution_mode": "read_only",
            "code": "total = sum(order_amounts)",
            "language": "python",
            "file_name": "orders.py",
            "dependency_results": rows,
            "enterprise_review_scope": {"kind": "language_detector", "input_sha256": "f" * 64},
        },
    }
    result = dispatcher._runtime_handler(
        None, SimpleNamespace(id=1), "code_reviewer", request, trusted_team_execution=True,
    )
    assert result["status"] == "completed"
    assert result["enterprise_review_scope"]["kind"] == "code_reviewer"
    assert result["enterprise_review_scope"]["input_sha256"] != "f" * 64
    assert result["dependency_conflicts"][0]["kind"] == "severity"
    assert '"task_key":"review_a"' in observed["rules"]
    assert "待复核" in observed["rules"]

    request["context"]["dependency_context_limit"] = 10
    budgeted = dispatcher._runtime_handler(
        None, SimpleNamespace(id=1), "code_reviewer", request, trusted_team_execution=True,
    )
    assert budgeted["dependency_conflicts"][0]["kind"] == "severity"
    assert "前序冲突 JSON" not in observed["rules"]

    request["payload"]["target_url"] = "https://example.invalid"
    out_of_scope = dispatcher._runtime_handler(
        None, SimpleNamespace(id=1), "code_reviewer", request, trusted_team_execution=True,
    )
    assert "enterprise_review_scope" not in out_of_scope
    assert "dependency_conflicts" not in out_of_scope
    assert "前序冲突 JSON" not in observed["rules"]


def test_scope_does_not_enlarge_already_full_valid_result():
    result = {"status": "completed", "summary": ""}
    base_size = len(json.dumps(result, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))
    result["summary"] = "x" * (200_000 - base_size)
    assert dispatcher._enterprise_review_result(result, "code_reviewer", ("orders.py",), []) is result


def test_enterprise_claim_propagates_the_approved_budget_for_local_review():
    from app.services.enterprise_agent_team_dispatcher import _message_for_claim

    team = SimpleNamespace(
        plan_snapshot_json='{"max_calls_per_task":2,"max_input_tokens_per_call":4000}',
        enterprise_id=8, group_id=None, project_id=1, initiator_user_id=2, trace_id="t", conversation_id=5,
    )
    claim = {
        "task_id": 17, "team_id": 12, "member_address": "agent:code_reviewer",
        "lease_token": "synthetic", "lease_generation": 1, "attempt": 1,
        "title": "对账", "instructions": "检查重复求和", "input": {},
    }
    task_message = _message_for_claim(team, claim)
    assert task_message["context"]["dependency_context_limit"] == 1_000
    assert task_message["payload"]["execution_mode"] == "read_only"



def test_folded_enterprise_prompt_keeps_conflict_and_original_source_ids(monkeypatch):
    from app.services.enterprise_agent_team_dependency_projection import (
        EnterpriseDependencyConflicts, project_dependency_results, render_dependency_context,
    )

    rows = [
        dependency("review_a", "code_reviewer", "a" * 64, {"issues": [issue("高")]}),
        dependency("review_b", "code_reviewer", "a" * 64, {"issues": [issue("低")]}),
    ]
    rows[0]["result"]["summary"] = "已核对金额"
    rows[0]["result"]["large"] = '中文\n"' * 10_000
    rows[0]["result"]["api_key"] = "sk-abcd0123456789abcd"
    rows[1]["result"]["summary"] = "发现不同结果"
    rows[1]["result"]["large"] = "明细" * 10_000
    before = copy.deepcopy(rows)

    projected, conflicts = project_dependency_results(
        rows, [41, 42], context_limit=800, compare_reviews=True,
    )
    rendered = render_dependency_context(projected, conflicts)
    assert len(rendered.encode("utf-8")) <= 800
    assert rows == before
    assert [row["result"]["folded_source"]["task_id"] for row in projected] == [41, 42]
    assert "已核对金额" in rendered and "发现不同结果" in rendered
    assert "sk-abcd" not in rendered and "前序冲突 JSON" in rendered
    assert [source["dependency_index"] for source in conflicts[0]["sources"]] == [0, 1]

    observed = {}

    class FakeOrchestrator:
        def review_code(self, code, rules, language, **kwargs):
            observed["rules"] = rules
            return SimpleNamespace(success=True, data={"issues": [], "summary": "完成", "score": 100})

    monkeypatch.setattr(
        "app.agents.orchestrator.get_request_orchestrator",
        lambda *_args, **_kwargs: FakeOrchestrator(),
    )
    request = {
        "context": {
            "enterprise_id": 15,
            "dependency_context_limit": 800,
            "enterprise_dependency_conflicts": EnterpriseDependencyConflicts(conflicts),
        },
        "payload": {
            "execution_mode": "read_only",
            "code": "total = sum(order_amounts)",
            "language": "python",
            "file_name": "orders.py",
            "dependency_results": projected,
        },
    }
    result = dispatcher._runtime_handler(
        None, SimpleNamespace(id=1), "code_reviewer", request, trusted_team_execution=True,
    )
    assert result["status"] == "completed"
    assert result["dependency_conflicts"] == conflicts
    assert observed["rules"].endswith(rendered)

    request["context"]["enterprise_dependency_conflicts"] = {"values": conflicts}
    forged = dispatcher._runtime_handler(
        None, SimpleNamespace(id=1), "code_reviewer", request, trusted_team_execution=True,
    )
    assert "dependency_conflicts" not in forged
    assert "前序冲突 JSON" not in observed["rules"]
