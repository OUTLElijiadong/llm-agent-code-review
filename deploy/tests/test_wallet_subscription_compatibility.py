"""124 wallet data and reader compatibility at the deployment boundary."""

from __future__ import annotations

import os
import pathlib
import shutil
import subprocess
import sys

import pytest

ROOT = pathlib.Path(__file__).resolve().parents[2]
LIB = ROOT / "deploy/lib"
sys.path.insert(0, str(LIB))

import billing_evidence_compatibility as reader
import wallet_subscription_schema_compatibility as schema


@pytest.mark.parametrize("key,index,field,value", [
    ("tables", 0, "engine", "MyISAM"),
    ("tables", 0, "type", "VIEW"),
    ("columns", 0, "type", "int"),
    ("columns", 4, "nullable", "YES"),
    ("indexes", 1, "non_unique", 1),
    ("indexes", 1, "prefix", 8),
    ("checks", 0, "enforced", "NO"),
    ("checks", 0, "clause", "amount_milli > 0"),
    ("checks", 2, "clause", "active IN (0,1) OR quantity BETWEEN 1 AND 10000 AND max_amount_milli > 0"),
])
def test_wallet_schema_rejects_partial_or_unenforced_contract(key, index, field, value):
    snapshot = schema.fixture()
    snapshot[key][index][field] = value
    assert schema.classify(snapshot) == "partial 11"


def test_absent_wallet_tables_are_distinguished_from_unverified_database():
    fixture = {key: [] for key in schema.fixture()}
    fixture["base"] = [schema.ORDER, schema.BATCH]
    assert schema.classify(fixture) == "absent 11"
    absent_sql = schema.data_query("absent", "11")
    assert "FROM `billing_order` WHERE channel = 'wallet'" in absent_sql
    assert "FROM `billing_credit_batch` WHERE kind = 'admin_topup'" in absent_sql
    assert schema.DEBIT not in absent_sql
    with pytest.raises(ValueError):
        schema.classify({"tables": []})
    with pytest.raises(ValueError):
        schema.data_query("complete", "01")


def test_wallet_schema_accepts_mysql_normalization_with_exact_checks():
    snapshot = schema.fixture()
    snapshot["checks"][-1]["clause"] = (
        "((`active` in (0,1)) and (`quantity` between 1 and 10000) and (`max_amount_milli` > 0))"
    )
    assert schema.classify(snapshot) == "complete 11"


def test_wallet_reader_rejects_unreviewed_or_mixed_modules(tmp_path):
    app = ROOT / "backend/app"
    assert reader.wallet_reader(app) == "supported_refunds"
    assert reader.probe(app)
    profile = reader.REVIEWED_ENTERPRISE_RENEWAL_PROFILE
    for relative in profile:
        target = tmp_path / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(app / relative, target)
    assert reader.wallet_reader(tmp_path) == "supported_refunds"
    db_evidence = tmp_path / "services/billing_checkout_service.py"
    db_evidence.write_text(db_evidence.read_text() + "\nunsafe_fallback = True\n")
    assert reader.wallet_reader(tmp_path) == "incompatible"
    db_evidence.unlink()
    assert reader.wallet_reader(tmp_path) == "incompatible"
    for relative in profile:
        (tmp_path / relative).unlink(missing_ok=True)
    assert reader.wallet_reader(tmp_path) == "legacy"


@pytest.mark.parametrize(("mode", "first", "after_stop", "revision", "accepted", "stop"), [
    ("legacy", "absent", "absent", "123_admin_entitlement_token_grants", True, False),
    ("legacy", "empty", "empty", "124_wallet_subscription", True, True),
    ("legacy", "empty", "used", "124_wallet_subscription", False, True),
    ("legacy", "empty", "unknown", "124_wallet_subscription", False, True),
    ("legacy", "used", "used", "124_wallet_subscription", False, False),
    ("supported", "used", "used", "124_wallet_subscription", True, True),
    ("supported_refunds", "used", "used", "124_wallet_subscription", True, False),
    ("supported_refunds", "empty", "empty", "124_wallet_subscription", True, False),
    ("supported", "absent", "absent", "123_admin_entitlement_token_grants", False, False),
    ("supported", "partial", "partial", "123_admin_entitlement_token_grants", False, False),
    ("supported", "empty", "empty", "123_admin_entitlement_token_grants", False, False),
    ("supported", "unknown", "unknown", "124_wallet_subscription", False, False),
    ("incompatible", "empty", "empty", "124_wallet_subscription", False, False),
])
def test_wallet_manual_rollback_checks_for_writes_after_quiescing(
    tmp_path, mode, first, after_stop, revision, accepted, stop,
):
    script = r'''
source "$1"
wallet_subscription_database_state() {
  local reported="$FIRST"
  [[ ! -e "$MARKER" ]] || reported="$AFTER_STOP"
  [[ "$reported" != unknown ]] || return 1
  printf '%s\n' "$reported"
}
current_alembic_revision() { printf '%s\n' "$REVISION"; }
wallet_subscription_image_mode() { printf '%s\n' "$MODE"; }
wallet_refund_database_state() { printf 'unused\n'; }
stop_chat_authority_writers() { : > "$MARKER"; }
assert_wallet_subscription_rollback_compatible "sha256:$(printf '%064d' 0)"
'''
    marker = tmp_path / "writer-stopped"
    result = subprocess.run(
        ["bash", "-c", script, "_", str(LIB / "common.sh")],
        env={**os.environ, "MODE": mode, "FIRST": first, "AFTER_STOP": after_stop,
             "REVISION": revision, "MARKER": str(marker)},
        text=True, capture_output=True, check=False,
    )
    assert (result.returncode == 0) is accepted, result.stderr
    assert marker.exists() is stop


@pytest.mark.parametrize("phase", ["deploy", "rollback"])
@pytest.mark.parametrize(("mode", "first_evidence", "after_stop", "accepted", "stop"), [
    ("supported", "000", "000", True, True),
    ("supported", "100", "100", False, False),
    ("supported", "010", "010", False, False),
    ("supported", "001", "001", False, False),
    ("supported", "000", "100", False, True),
    ("supported", "000", "010", False, True),
    ("supported", "000", "001", False, True),
    ("supported", "000", "unknown", False, True),
    ("supported", "unknown", "unknown", False, False),
    ("supported_refunds", "111", "111", True, False),
])
def test_old_wallet_reader_rechecks_new_evidence_after_writer_stop(
    tmp_path, phase, mode, first_evidence, after_stop, accepted, stop,
):
    script = r'''
set -euo pipefail
source "$1"
wallet_subscription_database_state() { printf 'used\n'; }
current_alembic_revision() { printf '124_wallet_subscription\n'; }
wallet_subscription_image_mode() { printf '%s\n' "$MODE"; }
stop_chat_authority_writers() { : > "$MARKER"; }
checkpoint_database_query() {
  [[ "$1" == *"prism_wallet_refund_data"* && "$1" == *"product = 'enterprise_create'"* \
    && "$1" == *"FROM billing_refund AS refund"* && "$1" == *"kind = 'wallet_refund'"* ]] || return 9
  if [[ -e "$MARKER" ]]; then
    printf '%s\n' "$AFTER_STOP"
  else
    printf '%s\n' "$FIRST_EVIDENCE"
  fi
}
if [[ "$PHASE" == deploy ]]; then
  assert_wallet_subscription_database_compatible
  assert_wallet_subscription_migration_target compatible "sha256:$(printf '%064d' 0)"
else
  assert_wallet_subscription_rollback_compatible "sha256:$(printf '%064d' 0)"
fi
'''
    marker = tmp_path / "writer-stopped"
    result = subprocess.run(
        ["bash", "-c", script, "_", str(LIB / "common.sh")],
        env={**os.environ, "PHASE": phase, "MODE": mode, "FIRST_EVIDENCE": first_evidence,
             "AFTER_STOP": after_stop, "MARKER": str(marker)},
        text=True, capture_output=True, check=False,
    )
    assert (result.returncode == 0) is accepted, result.stderr
    assert marker.exists() is stop


@pytest.mark.parametrize(("overrides", "expected"), [
    ({}, "true degraded wallet_124_empty_legacy"),
    ({"CURRENT": "123_admin_entitlement_token_grants"}, "true ok none"),
    ({"RELEASE_OK": "false"}, "false error none"),
    ({"RUNNING_BOUND": "false"}, "false error none"),
    ({"READER": "supported"}, "false error none"),
    ({"BILLING_SCHEMA": "partial"}, "false error none"),
    ({"BILLING_READER": "false"}, "false error none"),
    ({"WALLET_STATE": "used"}, "false error none"),
    ({"WALLET_STATE": "unknown"}, "false error none"),
    ({"HEAD_COUNT": "2"}, "false error none"),
    ({"CURRENT": "125_future"}, "false error none"),
    ({"CURRENT_RECHECK": "125_future"}, "false error none"),
])
def test_ops_124_empty_rollback_requires_live_binding_and_all_readonly_proofs(overrides, expected):
    ops = (ROOT / "deploy/ops-check.sh").read_text()
    status_decision = ops.split("\nalembic_ok=false\n", 1)[1].split("\n\nhttps_ok=false\n", 1)[0]
    script = r'''
set -euo pipefail
alembic_head_count="$HEAD_COUNT"
alembic_current="$CURRENT"
alembic_head=123_admin_entitlement_token_grants
release_ok="$RELEASE_OK"
load_release_environment() { BOUND_BACKEND_IMAGE_ID=reviewed-id; }
assert_running_release_environment() { [[ "$RUNNING_BOUND" == true ]]; }
wallet_subscription_image_mode() { [[ "$1" == reviewed-id ]]; printf '%s\n' "$READER"; }
billing_evidence_database_state() { printf '%s\n' "$BILLING_SCHEMA"; }
assert_billing_evidence_image_compatible() { [[ "$1" == reviewed-id && "$BILLING_READER" == true ]]; }
wallet_subscription_database_state() { [[ "$WALLET_STATE" != unknown ]] || return 1; printf '%s\n' "$WALLET_STATE"; }
current_alembic_revision() { printf '%s\n' "$CURRENT_RECHECK"; }
'''
    result = subprocess.run(
        ["bash", "-c", script + "\nalembic_ok=false\n" + status_decision
         + '\nprintf "%s %s %s\\n" "$alembic_ok" "$alembic_status" "$alembic_compatibility"'],
        env={**os.environ, "HEAD_COUNT": "1", "CURRENT": "124_wallet_subscription",
             "CURRENT_RECHECK": "124_wallet_subscription", "RELEASE_OK": "true",
             "RUNNING_BOUND": "true", "READER": "legacy", "BILLING_SCHEMA": "complete",
             "BILLING_READER": "true", "WALLET_STATE": "empty", **overrides},
        text=True, capture_output=True, check=True,
    )
    assert result.stdout.strip() == expected
