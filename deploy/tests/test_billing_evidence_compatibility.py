"""Regression tests for 121 schema and reviewed-reader release gates."""
from __future__ import annotations

import ast
import copy
import json
import pathlib
import shutil
import subprocess
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "lib"))
import pytest
import billing_evidence_compatibility as reader_gate
from billing_evidence_compatibility import EXPECTED_MODULES as FINGERPRINTS
from billing_evidence_compatibility import module_is_reviewed, probe
from billing_evidence_schema_compatibility import EXPECTED, classify

ROOT = pathlib.Path(__file__).resolve().parents[2]


def complete_schema():
    return {
        'table_count': 1,
        'columns': [{'name': name, 'type': 'bigint', 'nullable': 'YES', 'default': None, 'extra': ''}
                    for name in ('model_search_calls_evidence', 'model_fetch_calls_evidence')],
        'checks': [{'enforced': 'YES', 'clause': EXPECTED}],
    }


def test_real_mysql_normalized_check_is_accepted():
    schema = complete_schema()
    schema['checks'][0]['clause'] = (
        "(((`model_search_calls_evidence` is null) and (`model_fetch_calls_evidence` is null)) or "
        "((`model_search_calls_evidence` is not null) and (`model_fetch_calls_evidence` is not null) and "
        "(`model_search_calls_evidence` = 0) and (`model_fetch_calls_evidence` = 0) and "
        "(`decision` in (_latin1'proposed',_latin1'approved',_latin1'rejected')) "
        "and (`resolution` = _latin1'settle')))"
    )
    assert classify(schema) == 'complete'
    schema['checks'][0]['clause'] = schema['checks'][0]['clause'].replace('_latin1', '_utf8mb4')
    assert classify(schema) == 'complete'
    assert classify({'table_count': 1, 'columns': [], 'checks': []}) == 'absent'


MYSQL_ESCAPED_CHECK = (
    r"(((`model_search_calls_evidence` is null) and (`model_fetch_calls_evidence` is null)) or "
    r"((`model_search_calls_evidence` is not null) and (`model_fetch_calls_evidence` is not null) and "
    r"(`model_search_calls_evidence` = 0) and (`model_fetch_calls_evidence` = 0) and "
    r"(`decision` in (_utf8mb4\'proposed\',_utf8mb4\'approved\',_utf8mb4\'rejected\')) "
    r"and (`resolution` = _utf8mb4\'settle\')))"
)


def test_mysql_8046_escaped_check_is_accepted():
    schema = complete_schema()
    schema['checks'][0]['clause'] = MYSQL_ESCAPED_CHECK
    assert classify(schema) == 'complete'


def test_mysql_8046_escaped_check_passes_json_cli():
    schema = complete_schema()
    schema['checks'][0]['clause'] = MYSQL_ESCAPED_CHECK
    result = subprocess.run(
        [sys.executable, str(ROOT / 'deploy/lib/billing_evidence_schema_compatibility.py')],
        input=json.dumps(schema), text=True, capture_output=True, check=True,
    )
    assert result.stdout.strip() == 'complete'


@pytest.mark.parametrize('field,value', [
    ('nullable', 'NO'), ('type', 'int'), ('default', '0'), ('extra', 'DEFAULT_GENERATED'),
])
def test_escaped_check_does_not_bypass_column_checks(field, value):
    schema = complete_schema()
    schema['checks'][0]['clause'] = MYSQL_ESCAPED_CHECK
    schema['columns'][0][field] = value
    assert classify(schema) == 'partial'


@pytest.mark.parametrize('bad_clause', [
    MYSQL_ESCAPED_CHECK.replace(' = 0', ' = 1', 1),
    MYSQL_ESCAPED_CHECK + ' OR model_search_calls_evidence = 1',
    MYSQL_ESCAPED_CHECK.replace(' and (`resolution`', ' or (`resolution`'),
    MYSQL_ESCAPED_CHECK.replace(r"_utf8mb4\'approved\'", r"_utf8mb4\'unknown\'"),
    MYSQL_ESCAPED_CHECK.replace(r"_utf8mb4\'approved\'", r"_latin1\'approved\'"),
    MYSQL_ESCAPED_CHECK.replace(r"_utf8mb4\'approved\'", "_utf8mb4'approved'"),
    MYSQL_ESCAPED_CHECK.replace(r"\'approved\'", r"\\'approved\\'"),
    MYSQL_ESCAPED_CHECK.replace(r"\'approved\'", r"\'approved'"),
    MYSQL_ESCAPED_CHECK.replace(r"\'approved\'", r"\'approved\' OR 1 = 1"),
    MYSQL_ESCAPED_CHECK.replace(r"\'settle\'", r"\'settle\' COLLATE utf8mb4_bin"),
    MYSQL_ESCAPED_CHECK.replace(' is null', r' is \null', 1),
])
def test_mysql_escaped_check_rejects_unexpected_changes(bad_clause):
    schema = complete_schema()
    schema['checks'][0]['clause'] = bad_clause
    assert classify(schema) == 'partial'


def test_schema_rejects_partial_unsafe_or_unenforced_constraints():
    for mutate in (
        lambda schema: schema['columns'].pop(),
        lambda schema: schema['columns'][0].update({'type': 'int'}),
        lambda schema: schema['columns'][0].update({'nullable': 'NO'}),
        lambda schema: schema['checks'][0].update({'enforced': 'NO'}),
        lambda schema: schema['checks'][0].update({'clause': EXPECTED.replace(' = 0', ' >= 0')}),
        lambda schema: schema['checks'][0].update({'clause': EXPECTED.replace(' AND resolution', ' OR resolution')}),
        lambda schema: schema.update({'table_count': 0}),
    ):
        schema = copy.deepcopy(complete_schema())
        mutate(schema)
        assert classify(schema) == 'partial'


def test_reader_requires_reviewed_modules_and_rejects_old_or_altered_code(tmp_path):
    assert probe(ROOT / 'backend/app')
    _copy_reviewed_reader(tmp_path)
    path = tmp_path / 'services/billing_reservation_reconciliation_service.py'
    source = path.read_text(encoding='utf-8')
    assert '((None, None), (0, 0))' in source
    path.write_text(source.replace('((None, None), (0, 0))', '((None, None), (1, 0))', 1), encoding='utf-8')
    assert not probe(tmp_path)
    path.unlink()
    try:
        assert not probe(tmp_path)
    except FileNotFoundError:
        pass  # The CLI catches errors and reports unsupported.


def test_admin_entitlement_release_profile_pins_billing_readers_and_writers():
    reviewed = {
        'services/billing_ledger_service.py': 'c60bcf9c115934242833bd64572aeabea6a6249957db1bfeda2b6e06b3b1a0c7',
        'services/billing_metered_call.py': '00e4a2e9376cd2ad5490dd9ea1ea8eaaac4cf1619bb7afa680ca8649585ed1a3',
        'models/billing_ledger.py': 'a9cacaf3d68596a469d08e6074b07a15a4835aa964734ae6a978d7ebb5b74949',
        'api/v1/billing.py': '7c8c7afb0cf93ca62265175bfcedeaf7d45e7c766f6e5423fcc7d3ecbea9f01d',
        'services/enterprise_org_service.py': '757ea5ceb181e4ee6735521554ae8be8e74ee57c3b8636f34e0367f297b57694',
        'models/enterprise_org.py': 'fba17ac94d5f06de5ef15bb9ab4e28570fd200c8fd07dd09d65de1632b8690eb',
        'services/billing_runtime_gate.py': '9f1380e51b58d66b9b5dfa3d02790ce8cb29c0f85e666525b04532e455678a5b',
    }
    for path, digest in reviewed.items():
        assert module_is_reviewed(path, digest)
        assert not module_is_reviewed(path, '0' * 64)


def test_reader_requires_matching_gift_reconciliation_modules(tmp_path, monkeypatch):
    _copy_reviewed_reader(tmp_path, historical=True)
    original_digest = reader_gate.module_digest
    rollback_digests = _rollback_reviewed_digests()
    profile = reader_gate.REVIEWED_GIFT_RECONCILIATION_PROFILE
    entitlement = reader_gate.GIFT_ENTITLEMENT_MODULE
    reconciliation = 'services/billing_reservation_reconciliation_service.py'
    assert set(profile) == {entitlement, reconciliation}
    assert {path: rollback_digests[path] for path in profile} == profile
    current_gift_content = original_digest(tmp_path / entitlement)
    old_versions = set()

    def digest_with_rollback_versions(path):
        relative = path.relative_to(tmp_path).as_posix()
        if relative == entitlement and original_digest(path) != current_gift_content:
            return original_digest(path)
        if relative in old_versions:
            return FINGERPRINTS[relative]
        return rollback_digests[relative] if relative in rollback_digests else original_digest(path)

    monkeypatch.setattr(reader_gate, 'module_digest', digest_with_rollback_versions)
    for old_paths, supported in (
        (set(), True), ({entitlement}, False), ({reconciliation}, False),
        ({entitlement, reconciliation}, True),
    ):
        old_versions = old_paths
        assert probe(tmp_path) is supported

    # Neither a modern image missing the gift module nor arbitrary gift code can pass.
    old_versions = {reconciliation}
    gift_path = tmp_path / entitlement
    gift_path.write_text('unreviewed = True\n', encoding='utf-8')
    assert not probe(tmp_path)
    gift_path.unlink()
    assert not probe(tmp_path)


def test_pre_gift_rollback_can_omit_entitlement_module_only_with_legacy_dependencies(tmp_path, monkeypatch):
    _copy_reviewed_reader(tmp_path, historical=True)
    original_digest = reader_gate.module_digest
    rollback_digests = _rollback_reviewed_digests()
    pre_gift_modules = set(reader_gate.REVIEWED_SPONSORED_SCOPE_PROFILE) & FINGERPRINTS.keys()
    pre_gift_modules.update(reader_gate.PRE_ENTITLEMENT_MODULES)
    pre_gift_modules.add('services/billing_reservation_reconciliation_service.py')
    # Historical images lack the wallet modules and their edited dependencies.
    for relative in set(reader_gate.REVIEWED_WALLET_SUBSCRIPTION_PROFILE) - pre_gift_modules:
        (tmp_path / relative).unlink()
    missing_gift = tmp_path / reader_gate.GIFT_ENTITLEMENT_MODULE
    missing_gift.unlink()
    (tmp_path / 'services/agent_response_billing_service.py').unlink()

    def digest_with_legacy_dependencies(path):
        relative = path.relative_to(tmp_path).as_posix()
        if relative in pre_gift_modules:
            return FINGERPRINTS[relative]
        if relative == 'api/v1/billing.py':
            return original_digest(path)
        return rollback_digests[relative] if relative in rollback_digests else original_digest(path)

    monkeypatch.setattr(reader_gate, 'module_digest', digest_with_legacy_dependencies)
    assert probe(tmp_path)

    pre_gift_modules.remove('api/v1/billing.py')
    assert not probe(tmp_path)


def test_platform_cost_gate_accepts_baseline_and_reviewed_hotfix_only():
    path = 'services/billing_runtime_gate.py'
    assert module_is_reviewed(path, FINGERPRINTS[path])
    assert module_is_reviewed(path, 'dca4a319ec20b8628bb20d088bcb167ce14d99e94ddabb416afbed1906f9d16a')
    assert module_is_reviewed(path, 'a137a20730865a1805351d9c5aa0bc3889c4bbcd73e55d61481f971423615581')
    assert not module_is_reviewed(path, '0' * 64)


@pytest.mark.parametrize('change', ['old_entry', 'remove_api_router', 'override_entry'])
def test_reader_rejects_changed_application_entry(tmp_path, change):
    """The reviewed startup fingerprint stays strict after adding log filtering."""
    _copy_reviewed_reader(tmp_path)
    target = tmp_path / 'main.py'
    tree = ast.parse(target.read_text(encoding='utf-8'))
    if change == 'old_entry':
        original_count = len(tree.body)
        tree.body = [node for node in tree.body if not (
            isinstance(node, ast.ImportFrom) and node.module == 'app.core.uvicorn_log_filter'
            or isinstance(node, ast.Expr) and isinstance(node.value, ast.Call)
            and isinstance(node.value.func, ast.Name)
            and node.value.func.id == 'install_uvicorn_asgi_error_filter'
        )]
        assert len(tree.body) == original_count - 2
    elif change == 'remove_api_router':
        matches = [node for node in tree.body if isinstance(node, ast.Expr)
                   and isinstance(node.value, ast.Call) and isinstance(node.value.func, ast.Attribute)
                   and node.value.func.attr == 'include_router'
                   and node.value.args and isinstance(node.value.args[0], ast.Name)
                   and node.value.args[0].id == 'api_router']
        assert len(matches) == 1
        tree.body.remove(matches[0])
    else:
        tree.body.extend(ast.parse('app.include_router = lambda *args, **kwargs: None').body)
    target.write_text(ast.unparse(ast.fix_missing_locations(tree)), encoding='utf-8')
    assert not probe(tmp_path)


def _rollback_reviewed_digests():
    digests = {}
    for profile in reader_gate.REVIEWED_TRANSITION_PROFILES:
        digests.update(profile)
    later_paths = (reader_gate.ENTERPRISE_PAID_TEXT_CHANGED_MODULES.keys()
                   | reader_gate.ENTERPRISE_RENEWAL_CHANGED_MODULES.keys())
    for relative in later_paths & FINGERPRINTS.keys():
        digests.setdefault(relative, FINGERPRINTS[relative])
    return digests


def _copy_reviewed_reader(tmp_path, *, historical=False):
    app = ROOT / 'backend/app'
    paths = set(FINGERPRINTS).union(*reader_gate.REVIEWED_TRANSITION_PROFILES)
    if not historical:
        paths.update(reader_gate.REVIEWED_ENTERPRISE_RENEWAL_PROFILE)
    for relative in paths:
        target = tmp_path / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        if (app / relative).is_file():
            shutil.copyfile(app / relative, target)
    if not historical:
        assert probe(tmp_path)


@pytest.mark.parametrize('relative', sorted(reader_gate.WALLET_REFUND_CHANGED_MODULES))
def test_wallet_refund_reader_rejects_missing_or_mixed_dependencies(tmp_path, relative, monkeypatch):
    _copy_reviewed_reader(tmp_path)
    assert reader_gate.wallet_reader(tmp_path) == 'supported_refunds'
    original_digest = reader_gate.module_digest
    rollback_digests = _rollback_reviewed_digests()
    if relative in rollback_digests:
        path_to_replace = tmp_path / relative

        def mixed(path):
            return rollback_digests[relative] if path == path_to_replace else original_digest(path)

        monkeypatch.setattr(reader_gate, 'module_digest', mixed)
        assert reader_gate.wallet_reader(tmp_path) == 'incompatible'
        assert not probe(tmp_path)
    (tmp_path / relative).unlink()
    assert reader_gate.wallet_reader(tmp_path) == 'incompatible'
    assert not probe(tmp_path)


def test_paid_text_and_433_accept_only_whole_release_profiles(tmp_path, monkeypatch):
    _copy_reviewed_reader(tmp_path)
    profile = reader_gate.REVIEWED_WALLET_REFUND_PROFILE
    changes = reader_gate.ENTERPRISE_PAID_TEXT_CHANGED_MODULES
    paths = {
        'api/v1/enterprise_chat.py',
        'services/billing_runtime_gate.py',
        'services/enterprise_assistant_billing_group.py',
        'services/enterprise_assistant_runtime_service.py',
        'services/enterprise_assistant_service.py',
    }
    assert set(changes) == paths
    assert all(changes[path] != profile[path] for path in paths)
    assert reader_gate.wallet_reader(tmp_path) == 'supported_refunds'
    assert probe(tmp_path)

    original_digest = reader_gate.module_digest
    old_paths = paths.copy()

    previous = _enterprise_436_digests()
    dispatcher = "services/agent_mesh_dispatcher.py"
    previous[dispatcher] = profile[dispatcher]
    wallet_service = "services/billing_wallet_subscription_service.py"
    previous[wallet_service] = profile[wallet_service]
    wallet_model = "models/billing_wallet_subscription.py"
    previous[wallet_model] = profile[wallet_model]
    reconciliation_service = "services/billing_reservation_reconciliation_service.py"
    previous[reconciliation_service] = profile[reconciliation_service]
    rate_catalog_service = "services/billing_rate_catalog_service.py"
    previous[rate_catalog_service] = profile[rate_catalog_service]
    models_registry = "models/__init__.py"
    previous[models_registry] = profile[models_registry]

    def digest_with_433_modules(path):
        relative = path.relative_to(tmp_path).as_posix()
        return profile[relative] if relative in old_paths else (
            previous[relative] if relative in previous else original_digest(path)
        )

    monkeypatch.setattr(reader_gate, 'module_digest', digest_with_433_modules)
    assert reader_gate.wallet_reader(tmp_path) == 'supported_refunds'
    assert probe(tmp_path)
    for relative in sorted(paths):
        old_paths.clear()
        old_paths.add(relative)
        assert reader_gate.wallet_reader(tmp_path) == 'incompatible'
        assert not probe(tmp_path)

    old_paths.clear()
    for relative in sorted(paths):
        path = tmp_path / relative
        original = path.read_text(encoding='utf-8')
        path.write_text(original + '\nunaudited_change = True\n', encoding='utf-8')
        assert reader_gate.wallet_reader(tmp_path) == 'incompatible'
        assert not probe(tmp_path)
        path.write_text(original, encoding='utf-8')


def _enterprise_436_digests():
    return {
        "api/v1/billing.py": reader_gate.REVIEWED_ENTERPRISE_PAID_TEXT_PROFILE["api/v1/billing.py"],
        "api/v1/enterprise_org.py": "19061e60ddac94cad872a14377d19581b84720ff341d28bd89809541d8c025df",
        "services/billing_checkout_service.py": reader_gate.REVIEWED_ENTERPRISE_PAID_TEXT_PROFILE[
            "services/billing_checkout_service.py"
        ],
        "services/enterprise_org_service.py": "757ea5ceb181e4ee6735521554ae8be8e74ee57c3b8636f34e0367f297b57694",
    }


def test_enterprise_renewal_reader_requires_complete_release_generation(tmp_path, monkeypatch):
    _copy_reviewed_reader(tmp_path)
    previous = _enterprise_436_digests()
    changed = reader_gate.ENTERPRISE_RENEWAL_CHANGED_MODULES
    assert changed.keys() == previous.keys()
    assert all(changed[path] != previous[path] for path in changed)
    assert reader_gate.wallet_reader(tmp_path) == "supported_refunds"
    assert probe(tmp_path)

    current_digest = reader_gate.module_digest
    obsolete = set(previous)

    def digest_with_prior_revision(path):
        relative = path.relative_to(tmp_path).as_posix()
        if relative in {
            "api/v1/enterprise_chat.py", "services/enterprise_assistant_runtime_service.py",
            "services/billing_wallet_subscription_service.py", "models/billing_wallet_subscription.py",
            "services/billing_reservation_reconciliation_service.py",
            "services/agent_mesh_dispatcher.py",
            "services/billing_rate_catalog_service.py",
            "models/__init__.py",
        }:
            return reader_gate.REVIEWED_ENTERPRISE_PAID_TEXT_PROFILE[relative]
        return previous[relative] if relative in obsolete else current_digest(path)

    monkeypatch.setattr(reader_gate, "module_digest", digest_with_prior_revision)
    assert reader_gate.wallet_reader(tmp_path) == "supported_refunds"
    assert probe(tmp_path)
    for relative in previous:
        obsolete.clear()
        obsolete.add(relative)
        assert reader_gate.wallet_reader(tmp_path) == "incompatible"
        assert not probe(tmp_path)


@pytest.mark.parametrize("prior_profile", [
    reader_gate.REVIEWED_ENTERPRISE_RENEWAL_PROFILE,
    reader_gate.REVIEWED_ENTERPRISE_HISTORY_PROFILE,
    reader_gate.REVIEWED_PERSONAL_ENTERPRISE_RECEIPT_PROFILE,
    reader_gate.REVIEWED_PERSONAL_ENTERPRISE_REFUND_RECEIPT_PROFILE,
    reader_gate.REVIEWED_ENTERPRISE_HISTORY_REFRESH_PROFILE,
    reader_gate.REVIEWED_FEE_CANCELLATION_LIST_PROFILE,
    reader_gate.REVIEWED_ENTERPRISE_MENTION_RECEIPT_PROFILE,
    reader_gate.REVIEWED_WALLET_RENEWAL_ATTEMPT_PROFILE,
    reader_gate.REVIEWED_WALLET_GRANTS_PROFILE,
    reader_gate.REVIEWED_WALLET_ORDER_HISTORY_PROFILE,
    reader_gate.REVIEWED_RECONCILIATION_PROPOSAL_PROFILE,
    reader_gate.REVIEWED_STATIC_VERIFIER_PROFILE,
    reader_gate.REVIEWED_GENERIC_VERIFIER_PROFILE,
    reader_gate.REVIEWED_SUPER_ADMIN_RATE_APPROVAL_PROFILE,
    reader_gate.REVIEWED_BUTLER_COUNCIL_PROFILE,
], ids=["renewal", "enterprise-history", "personal-receipt", "refund-receipt", "history-refresh", "fee-cancellation",
        "mention-receipt", "renewal-attempt", "wallet-grants", "wallet-order-history", "reconciliation-proposal", "static-verifier",
        "generic-verifier", "super-admin-rate-approval", "butler-council"])
def test_current_and_prior_billing_use_whole_profiles(tmp_path, monkeypatch, prior_profile):
    _copy_reviewed_reader(tmp_path)
    assert probe(tmp_path)
    original = reader_gate.module_digest
    current = reader_gate.REVIEWED_WALLET_TOPUP_RECEIPT_PROFILE
    changed = {path for path in current if current[path] != prior_profile[path]}
    assert changed
    checkout = tmp_path / "services/billing_checkout_service.py"
    old_modules = changed.copy()

    def prior_billing(path):
        relative = path.relative_to(tmp_path).as_posix()
        return prior_profile[relative] if relative in old_modules else original(path)

    monkeypatch.setattr(reader_gate, "module_digest", prior_billing)
    assert reader_gate.wallet_reader(tmp_path) == "supported_refunds"
    assert probe(tmp_path)
    for relative in changed if len(changed) > 1 else ():
        old_modules = {relative}
        # Replacing a single module is valid only when that produces an
        # entire reviewed release, including older complete generations.
        candidate = {**current, relative: prior_profile[relative]}
        complete_prior = any(candidate == profile for profile in reader_gate.REVIEWED_ENTERPRISE_RENEWAL_GENERATIONS)
        assert reader_gate.wallet_reader(tmp_path) == ("supported_refunds" if complete_prior else "incompatible")
        assert probe(tmp_path) is complete_prior

    def mixed_checkout(path):
        return _enterprise_436_digests()["services/billing_checkout_service.py"] if path == checkout else original(path)

    monkeypatch.setattr(reader_gate, "module_digest", mixed_checkout)
    assert reader_gate.wallet_reader(tmp_path) == "incompatible"
    assert not probe(tmp_path)


def test_reconciliation_proposal_contract_requires_matching_api_and_service(tmp_path, monkeypatch):
    _copy_reviewed_reader(tmp_path)
    api = "api/v1/billing.py"
    service = "services/billing_reservation_reconciliation_service.py"
    previous = reader_gate.REVIEWED_WALLET_ORDER_HISTORY_PROFILE
    baseline_digest = reader_gate.module_digest
    prior_paths = set()

    def digest_with_prior_reconciliation(path):
        relative = path.relative_to(tmp_path).as_posix()
        return previous[relative] if relative in prior_paths else baseline_digest(path)

    monkeypatch.setattr(reader_gate, "module_digest", digest_with_prior_reconciliation)
    assert reader_gate.wallet_reader(tmp_path) == "supported_refunds"
    for old in (api, service):
        prior_paths.clear()
        prior_paths.add(old)
        assert reader_gate.wallet_reader(tmp_path) == "incompatible"
        assert not probe(tmp_path)

    prior_paths.update((api, service, "services/agent_mesh_dispatcher.py", "services/billing_rate_catalog_service.py", "models/__init__.py"))
    assert reader_gate.wallet_reader(tmp_path) == "supported_refunds"
    assert probe(tmp_path)


def test_static_verifier_dispatcher_is_pinned_to_the_reviewed_billing_generation(tmp_path):
    _copy_reviewed_reader(tmp_path)
    path = 'services/agent_mesh_dispatcher.py'
    target = tmp_path / path
    current = reader_gate.module_digest(target)
    assert current != reader_gate.REVIEWED_RECONCILIATION_PROPOSAL_PROFILE[path]
    # No other wallet module may be removed to reclassify the dispatcher as a legacy reader.
    assert reader_gate.wallet_reader(tmp_path / 'old-image', {path: current}) == 'incompatible'
    for prior in reader_gate.REVIEWED_ENTERPRISE_RENEWAL_GENERATIONS:
        if {**prior, path: current} not in reader_gate.REVIEWED_ENTERPRISE_RENEWAL_GENERATIONS:
            assert reader_gate.wallet_reader(tmp_path, {**prior, path: current}) == 'incompatible'

    # Even an otherwise approved image cannot change settlement failure handling.
    source = target.read_text(encoding='utf-8')
    marker = 'frozenset({"billing_error", "usage_accounting_error"})'
    assert source.count(marker) == 1
    target.write_text(source.replace(marker, 'frozenset()'), encoding='utf-8')
    assert reader_gate.wallet_reader(tmp_path) == 'incompatible'
    assert not probe(tmp_path)


def test_wallet_order_history_rejects_unknown_and_missing_billing_api(tmp_path):
    _copy_reviewed_reader(tmp_path)
    api = tmp_path / "api/v1/billing.py"
    api.write_text(api.read_text(encoding="utf-8") + "\nunaudited_change = True\n", encoding="utf-8")
    assert reader_gate.wallet_reader(tmp_path) == "incompatible"
    assert not probe(tmp_path)
    api.unlink()
    assert reader_gate.wallet_reader(tmp_path) == "incompatible"
    assert not probe(tmp_path)


def _legacy_4153_entry_and_handlers(root):
    """Build the reviewed old AST without requiring Git history in CI."""
    main = ast.parse((root / 'main.py').read_text(encoding='utf-8'))
    main.body = [node for node in main.body if not (
        isinstance(node, ast.ImportFrom) and node.module == 'app.core.uvicorn_log_filter'
        or isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))
        and node.name in {'_native_version_tuple', 'native_client_version_gate'}
        or isinstance(node, ast.Expr) and isinstance(node.value, ast.Call)
        and isinstance(node.value.func, ast.Name) and node.value.func.id == 'install_uvicorn_asgi_error_filter'
    )]
    handlers = ast.parse((root / 'core/error_handlers.py').read_text(encoding='utf-8'))
    handlers.body = [node for node in handlers.body if not (
        isinstance(node, ast.Import) and [alias.name for alias in node.names] == ['re']
        or isinstance(node, ast.FunctionDef) and node.name == '_safe_error_locations'
    )]
    register = next(node for node in handlers.body if isinstance(node, ast.FunctionDef) and node.name == 'register_handlers')
    unhandled = next(node for node in register.body if isinstance(node, ast.AsyncFunctionDef)
                     and node.name == 'unhandled_handler')
    content_index = next(index for index, node in enumerate(unhandled.body)
                         if isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name)
                         and node.target.id == 'content')
    unhandled.body = [unhandled.body[0], *ast.parse('logger.exception(exc)\nrequest_id = get_request_id(req)').body,
                      *unhandled.body[content_index:]]
    return ast.unparse(ast.fix_missing_locations(main)), ast.unparse(ast.fix_missing_locations(handlers))


@pytest.mark.parametrize('relative', ['core/uvicorn_log_filter.py', 'core/error_handlers.py'])
@pytest.mark.parametrize('change', ['missing', 'altered'])
def test_reader_rejects_missing_or_altered_logging_dependency(tmp_path, relative, change):
    _copy_reviewed_reader(tmp_path)
    target = tmp_path / relative
    if change == 'missing':
        target.unlink()
    else:
        target.write_text(target.read_text(encoding='utf-8') + '\nprobe_bypass = True\n', encoding='utf-8')
    try:
        assert not probe(tmp_path)
    except FileNotFoundError:
        pass


def test_reader_accepts_only_reviewed_entry_dependency_combinations(tmp_path):
    import hashlib
    from itertools import product

    _copy_reviewed_reader(tmp_path)
    main_path, handler_path, filter_path = (tmp_path / 'main.py', tmp_path / 'core/error_handlers.py',
                                             tmp_path / 'core/uvicorn_log_filter.py')
    new_main, new_handler, new_filter = (path.read_text(encoding='utf-8') for path in (main_path, handler_path, filter_path))
    old_main, old_handler = _legacy_4153_entry_and_handlers(tmp_path)
    digest = lambda source: hashlib.sha256(ast.dump(ast.parse(source), include_attributes=False).encode()).hexdigest()
    # Verified independently against release commit 38f181c86c3f74f40ce73c43ce73ff23b0f6a292.
    assert digest(old_main) == '0debff8636df3f2fb8759dd1ebd8cf6145e3abfb4cddd252782a383715e02c5d'
    assert digest(old_handler) == '33e6b79d3e605b840564af8e26da07b16e2246506df5cd65476ad96d0b3c711c'
    for entry, handler, hook in product(('old', 'new'), ('old', 'new'), ('absent', 'new', 'altered')):
        main_path.write_text(old_main if entry == 'old' else new_main, encoding='utf-8')
        handler_path.write_text(old_handler if handler == 'old' else new_handler, encoding='utf-8')
        if hook == 'absent':
            filter_path.unlink(missing_ok=True)
        else:
            filter_path.write_text(new_filter + ('\nprobe_bypass = True\n' if hook == 'altered' else ''), encoding='utf-8')
        try:
            supported = probe(tmp_path)
        except FileNotFoundError:
            supported = False
        assert supported == ((entry, handler, hook) in {('old', 'old', 'absent'), ('new', 'new', 'new')})


def test_image_gate_runs_real_probe_for_old_new_and_mixed_readers(tmp_path):
    import os

    _copy_reviewed_reader(tmp_path)
    main_path = tmp_path / 'main.py'
    handler_path = tmp_path / 'core/error_handlers.py'
    hook_path = tmp_path / 'core/uvicorn_log_filter.py'
    new_main = main_path.read_text(encoding='utf-8')
    new_handler = handler_path.read_text(encoding='utf-8')
    new_hook = hook_path.read_text(encoding='utf-8')
    old_main, old_handler = _legacy_4153_entry_and_handlers(tmp_path)
    script = r'''
source "$1"
docker() { "$TEST_PYTHON" -; }
assert_billing_evidence_image_compatible "sha256:$(printf '%064d' 0)"
'''
    for entry, handler, hook, expected in [
        (new_main, new_handler, new_hook, True),
        (old_main, old_handler, None, True),
        (old_main, new_handler, new_hook, False),
        (new_main, old_handler, new_hook, False),
        (new_main, new_handler, None, False),
    ]:
        main_path.write_text(entry, encoding='utf-8')
        handler_path.write_text(handler, encoding='utf-8')
        if hook is None:
            hook_path.unlink(missing_ok=True)
        else:
            hook_path.write_text(hook, encoding='utf-8')
        result = subprocess.run(['bash', '-c', script, '_', str(ROOT / 'deploy/lib/common.sh')],
                                env={**os.environ, 'TEST_PYTHON': sys.executable, 'PRISM_APP_ROOT': str(tmp_path)},
                                capture_output=True, text=True, check=False)
        assert (result.returncode == 0) is expected


@pytest.mark.parametrize('relative,function', [
    ('services/billing_reservation_reconciliation_service.py', '_fenced_team_model_attempt'),
    ('services/billing_reservation_reconciliation_service.py', 'recover_stale_team_model_attempt'),
    ('services/billing_reservation_reconciliation_service.py', '_require_complete_hold'),
    ('services/billing_ledger_service.py', 'release_verified_not_sent'),
    ('services/billing_ledger_service.py', '_release_not_sent'),
    ('services/billing_ledger_service.py', 'mark_unknown'),
    ('services/billing_ledger_service.py', 'settle'),
    ('services/enterprise_agent_team_runtime_service.py', '_lock_assistant_control_runs'),
    ('services/enterprise_agent_team_runtime_service.py', 'retry_task'),
    ('services/enterprise_agent_team_runtime_service.py', 'cancel_team'),
    ('services/enterprise_agent_team_runtime_service.py', '_check_lease'),
    ('services/enterprise_agent_team_runtime_service.py', '_require_approved_plan'),
    ('services/enterprise_agent_team_runtime_service.py', '_provider_transaction_read_committed'),
    ('services/enterprise_agent_team_dispatcher.py', '_task_billing_scope'),
    ('services/enterprise_assistant_runtime_service.py', '_build_runtime'),
    ('services/enterprise_assistant_runtime_service.py', '_result_for_runtime'),
    ('services/enterprise_assistant_runtime_service.py', '_finalize_runtime'),
    ('services/enterprise_assistant_runtime_service.py', '_live_role_snapshot'),
    ('services/enterprise_assistant_runtime_service.py', '_require_run_retry_controller'),
    ('services/enterprise_org_service.py', 'require_enterprise_member'),
    ('services/enterprise_org_service.py', 'require_group_manager'),
    ('services/enterprise_assistant_billing_group.py', 'capture'),
    ('services/billing_rate_catalog_service.py', 'rate_snapshot'),
    ('services/billing_metered_call.py', 'metered_call'),
    ('core/dependencies.py', 'require_super_admin'),
    ('core/dependencies.py', 'get_current_user'),
    ('core/security.py', 'decode_token'),
    ('core/super_admin.py', 'is_unique_super_admin'),
    ('services/rbac_service.py', 'is_super_admin_user'),
    ('api/v1/billing.py', 'propose_reservation_reconciliation'),
    ('api/v1/billing.py', 'decide_reservation_reconciliation'),
])
def test_reader_rejects_dependency_or_authorization_bypass(tmp_path, relative, function):
    _copy_reviewed_reader(tmp_path)
    target = tmp_path / relative
    tree = ast.parse(target.read_text(encoding='utf-8'))
    matches = [node for node in tree.body if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))
               and node.name == function]
    assert len(matches) == 1
    matches[0].body = [ast.Return(value=ast.Constant(value=True))]
    target.write_text(ast.unparse(ast.fix_missing_locations(tree)), encoding='utf-8')
    assert not probe(tmp_path)


def test_reader_rejects_extra_monkeypatch_even_with_original_functions(tmp_path):
    _copy_reviewed_reader(tmp_path)
    target = tmp_path / 'services/billing_reservation_reconciliation_service.py'
    target.write_text(target.read_text(encoding='utf-8') + '\n_fenced_team_model_attempt = lambda *_: True\n',
                      encoding='utf-8')
    assert not probe(tmp_path)


def run_compatibility_gate(tmp_path, *, schema='absent', revision='120_discussion_turn_watermark',
                           capability='supported', marker=False, marker_symlink=False):
    import os
    import subprocess

    marker_path = tmp_path / 'activation.env'
    if marker:
        marker_path.write_text('activated\n', encoding='utf-8')
    if marker_symlink:
        marker_path.symlink_to(tmp_path / 'missing')
    common = ROOT / 'deploy/lib/common.sh'
    script = r'''
source "$1"
billing_evidence_database_state() { [[ "$SCHEMA" != broken ]] || return 1; printf '%s\n' "$SCHEMA"; }
current_alembic_revision() { printf '%s\n' "$REVISION"; }
stop_chat_authority_writers() { printf 'STOPPED_WRITERS\n' >&2; }
docker() { cat >/dev/null; [[ "$CAPABILITY" != error ]] || return 9; printf '%s\n' "$CAPABILITY"; }
assert_billing_evidence_database_compatible "$2"
if [[ "$BILLING_EVIDENCE_DATABASE_STATE" == complete ]]; then
  assert_billing_evidence_image_compatible "sha256:$(printf '%064d' 0)"
fi
printf 'ALLOWED:%s\n' "$BILLING_EVIDENCE_DATABASE_STATE"
'''
    return subprocess.run(['bash', '-c', script, '_', str(common), str(marker_path)],
                          env={**os.environ, 'SCHEMA': schema, 'REVISION': revision, 'CAPABILITY': capability},
                          text=True, capture_output=True, check=False)


def test_database_120_without_marker_allows_previous_reader(tmp_path):
    result = run_compatibility_gate(tmp_path, capability='unsupported')
    assert result.returncode == 0 and 'ALLOWED:absent' in result.stdout


def test_121_requires_reviewed_reader_and_accepts_it(tmp_path):
    good = run_compatibility_gate(tmp_path, schema='complete', revision='121_billing_model_evidence')
    assert good.returncode == 0 and 'ALLOWED:complete' in good.stdout
    for capability in ('unsupported', 'error', 'unknown'):
        result = run_compatibility_gate(tmp_path, schema='complete', revision='121_billing_model_evidence',
                                        capability=capability)
        assert result.returncode != 0 and 'ALLOWED:' not in result.stdout


def test_122_known_descendant_keeps_complete_121_schema_with_activation_marker(tmp_path):
    result = run_compatibility_gate(
        tmp_path,
        schema='complete',
        revision='122_platform_model_cost_ledger',
        marker=True,
    )
    assert result.returncode == 0 and 'ALLOWED:complete' in result.stdout


def test_partial_migration_and_revision_mismatch_stop_writers(tmp_path):
    for schema, revision in [
        ('partial', '120_discussion_turn_watermark'),
        ('complete', '120_discussion_turn_watermark'),
        ('absent', '121_billing_model_evidence'),
        ('broken', '121_billing_model_evidence'),
        ('complete', 'unknown'),
    ]:
        result = run_compatibility_gate(tmp_path, schema=schema, revision=revision)
        assert result.returncode != 0 and 'STOPPED_WRITERS' in result.stderr
        assert 'ALLOWED:' not in result.stdout


def test_activation_marker_blocks_old_database_and_symlink(tmp_path):
    result = run_compatibility_gate(tmp_path, marker=True)
    assert result.returncode != 0 and 'STOPPED_WRITERS' in result.stderr
    (tmp_path / 'activation.env').unlink()
    result = run_compatibility_gate(tmp_path, marker_symlink=True)
    assert result.returncode != 0 and 'ALLOWED:' not in result.stdout


@pytest.mark.parametrize('method', ['_current', '_action_clarification', 'execute'])
def test_reader_rejects_assistant_tool_authorization_bypass(tmp_path, method):
    _copy_reviewed_reader(tmp_path)
    target = tmp_path / 'services/enterprise_assistant_runtime_service.py'
    tree = ast.parse(target.read_text(encoding='utf-8'))
    classes = [node for node in tree.body if isinstance(node, ast.ClassDef)
               and node.name == 'EnterpriseAssistantToolExecutor']
    assert len(classes) == 1
    matches = [node for node in classes[0].body if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))
               and node.name == method]
    assert len(matches) == 1
    matches[0].body = [ast.Return(value=ast.Constant(value=True))]
    target.write_text(ast.unparse(ast.fix_missing_locations(tree)), encoding='utf-8')
    assert not probe(tmp_path)
