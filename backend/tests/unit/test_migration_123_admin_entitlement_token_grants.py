"""Migration 123 creates free-entitlement, Token quota and sponsorship ledgers."""

import importlib.util
from pathlib import Path

import pytest
from alembic.config import Config
from alembic.migration import MigrationContext
from alembic.operations import Operations
from alembic.script import ScriptDirectory
from sqlalchemy import BigInteger, Column, DateTime, Integer, MetaData, String, Table, create_engine, inspect, text
from sqlalchemy.exc import IntegrityError


def _migration():
    backend = Path(__file__).resolve().parents[2]
    path = backend / "alembic/versions/123_admin_entitlement_token_grants.py"
    spec = importlib.util.spec_from_file_location("migration_123_admin_entitlement_token_grants", path)
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)
    return backend, migration


def test_123_is_single_head_after_122():
    backend, migration = _migration()
    config = Config(str(backend / "alembic.ini"))
    config.set_main_option("script_location", str(backend / "alembic"))
    script = ScriptDirectory.from_config(config)
    assert script.get_heads() == [migration.revision]
    assert migration.down_revision == "122_platform_model_cost_ledger"


def test_123_preserves_rows_and_creates_constrained_ledgers():
    _backend, migration = _migration()
    engine = create_engine("sqlite:///:memory:")
    metadata = MetaData()
    reservation = Table(
        "billing_reservation", metadata,
        Column("id", Integer, primary_key=True), Column("request_key", String(160), nullable=False),
        Column("user_id", BigInteger), Column("enterprise_id", BigInteger), Column("created_at", DateTime),
    )
    alembic_version = Table(
        "alembic_version", metadata,
        Column("version_num", String(32), primary_key=True),
    )
    enterprise = Table(
        "enterprise", metadata,
        Column("id", Integer, primary_key=True), Column("paid_order_id", String(64), nullable=False, unique=True),
    )
    metadata.create_all(engine)
    with engine.begin() as connection:
        connection.execute(reservation.insert().values(id=5, request_key="before-migration"))
        connection.execute(alembic_version.insert().values(version_num="122_platform_model_cost_ledger"))
        connection.execute(enterprise.insert().values(id=7, paid_order_id="paid-before-migration"))
        migration.op = Operations(MigrationContext.configure(connection))
        migration.upgrade()

        assert connection.execute(text(
            "SELECT request_key, gross_requested_milli, requested_input_tokens, token_quota_reserved_tokens "
            "FROM billing_reservation"
        )).one() == ("before-migration", 0, None, None)
        assert connection.execute(text("SELECT paid_order_id, created_by_admin_grant_id FROM enterprise")).one() == (
            "paid-before-migration", None,
        )
        version_col = inspect(connection).get_columns("alembic_version")[0]
        assert version_col["type"].length == 64
        assert connection.execute(text("SELECT version_num FROM alembic_version")).scalar_one() == (
            "122_platform_model_cost_ledger"
        )
        cols = {row["name"]: row for row in inspect(connection).get_columns("enterprise")}
        assert cols["paid_order_id"]["nullable"] is True
        for table in ("billing_admin_entitlement_grant", "billing_admin_entitlement_event",
                      "billing_token_quota_usage", "billing_gift_token_attempt"):
            assert table in inspect(connection).get_table_names()

        connection.execute(text(
            "INSERT INTO billing_token_quota_usage (scope_type, scope_id, month_start, month_end, "
            "cap_tokens, used_tokens, reserved_tokens, created_at) "
            "VALUES ('user', 42, '2026-10-01 00:00:00', '2026-11-01 00:00:00', 1000, 0, 0, "
            "'2026-10-01 00:00:00')"
        ))
        with pytest.raises(IntegrityError), connection.begin_nested():
            connection.execute(text(
                "INSERT INTO billing_token_quota_usage (scope_type, scope_id, month_start, month_end, "
                "cap_tokens, used_tokens, reserved_tokens, created_at) "
                "VALUES ('user', 43, '2026-10-01 00:00:00', '2026-11-01 00:00:00', 1000, 0, -1, "
                "'2026-10-01 00:00:00')"
            ))
    engine.dispose()
