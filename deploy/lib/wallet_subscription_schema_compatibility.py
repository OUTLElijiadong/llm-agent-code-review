"""Read-only database compatibility proof for the 124 wallet migration."""

from __future__ import annotations

import json
import sys

from billing_evidence_schema_compatibility import parse_check

DEBIT = "billing_wallet_subscription_debit"
PART = "billing_wallet_subscription_debit_part"
AUTH = "billing_wallet_renewal_authorization"
ORDER = "billing_order"
BATCH = "billing_credit_batch"

# Column type and optional nullable columns for the three additive tables.
COLUMNS = {
    DEBIT: {
        "id": "bigint", "order_no": "varchar(64)", "wallet_id": "bigint",
        "amount_milli": "bigint", "pricing_version": "varchar(64)", "product_price_fen": "bigint",
        "credit_pack_price_fen": "bigint", "credit_pack_milli": "bigint", "renews_period_id": "bigint",
        "created_at": "datetime",
    },
    PART: {"id": "bigint", "debit_id": "bigint", "batch_id": "bigint", "amount_milli": "bigint"},
    AUTH: {
        "id": "bigint", "wallet_id": "bigint", "actor_user_id": "bigint", "active": "int", "quantity": "int",
        "max_amount_milli": "bigint", "authorized_at": "datetime", "last_checked_at": "datetime",
        "revoked_by": "bigint", "revoked_at": "datetime",
    },
}
NULLABLE = {"renews_period_id", "last_checked_at", "revoked_by", "revoked_at"}

INDEXES = {
    DEBIT: {
        "PRIMARY": (0, ("id",)),
        "uq_wallet_sub_debit_order": (0, ("order_no",)),
        "uq_wallet_sub_debit_renewal": (0, ("renews_period_id",)),
    },
    PART: {
        "PRIMARY": (0, ("id",)),
        "uq_wallet_sub_debit_part": (0, ("debit_id", "batch_id")),
        "ix_wallet_sub_debit_part_batch": (1, ("batch_id",)),
    },
    AUTH: {
        "PRIMARY": (0, ("id",)),
        "uq_wallet_renewal_authorization": (0, ("wallet_id",)),
        "ix_wallet_renewal_authorization_active": (1, ("active", "last_checked_at", "id")),
    },
}
CHECKS = {
    DEBIT: ("ck_wallet_sub_debit_positive",
            "amount_milli > 0 AND product_price_fen > 0 AND credit_pack_price_fen > 0 AND credit_pack_milli > 0"),
    PART: ("ck_wallet_sub_debit_part_positive", "amount_milli > 0"),
    AUTH: ("ck_wallet_renewal_authorization_values",
           "active IN (0, 1) AND quantity BETWEEN 1 AND 10000 AND max_amount_milli > 0"),
}
TABLES_SQL = ", ".join(f"'{name}'" for name in COLUMNS)


def schema_query() -> str:
    return f"""
    SELECT /*+ MAX_EXECUTION_TIME(10000) */ /* prism_wallet_subscription_schema */
      JSON_OBJECT(
        'tables', COALESCE((SELECT JSON_ARRAYAGG(JSON_OBJECT(
          'name', table_name, 'type', table_type, 'engine', engine)) FROM information_schema.tables
          WHERE table_schema = DATABASE() AND table_name IN ({TABLES_SQL})), JSON_ARRAY()),
        'base', COALESCE((SELECT JSON_ARRAYAGG(table_name) FROM information_schema.tables
          WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE'
            AND table_name IN ('{ORDER}', '{BATCH}')), JSON_ARRAY()),
        'columns', COALESCE((SELECT JSON_ARRAYAGG(JSON_OBJECT(
          'table', table_name, 'name', column_name, 'type', column_type, 'nullable', is_nullable,
          'default', column_default, 'extra', extra)) FROM information_schema.columns
          WHERE table_schema = DATABASE() AND table_name IN ({TABLES_SQL})), JSON_ARRAY()),
        'indexes', COALESCE((SELECT JSON_ARRAYAGG(JSON_OBJECT(
          'table', table_name, 'name', index_name, 'non_unique', non_unique,
          'ordinal', seq_in_index, 'column', column_name, 'prefix', sub_part))
          FROM information_schema.statistics
          WHERE table_schema = DATABASE() AND table_name IN ({TABLES_SQL})), JSON_ARRAY()),
        'checks', COALESCE((SELECT JSON_ARRAYAGG(JSON_OBJECT(
          'table', tc.table_name, 'name', tc.constraint_name, 'enforced', tc.enforced, 'clause', cc.check_clause))
          FROM information_schema.table_constraints tc JOIN information_schema.check_constraints cc
            ON cc.constraint_schema = tc.constraint_schema AND cc.constraint_name = tc.constraint_name
          WHERE tc.constraint_schema = DATABASE() AND tc.table_name IN ({TABLES_SQL})
            AND tc.constraint_type = 'CHECK'), JSON_ARRAY())
      )
    """


def data_query(shape: str, base: str) -> str:
    if shape not in {"absent", "complete"} or base not in {"00", "01", "10", "11"}:
        raise ValueError("invalid wallet schema state")
    if shape == "complete" and base != "11":
        raise ValueError("wallet order or credit batch table missing")
    expressions = [
        f"EXISTS(SELECT 1 FROM `{table}`)" if shape == "complete" else "0"
        for table in COLUMNS
    ]
    expressions.extend((
        f"EXISTS(SELECT 1 FROM `{ORDER}` WHERE channel = 'wallet')" if base[0] == "1" else "0",
        f"EXISTS(SELECT 1 FROM `{BATCH}` WHERE kind = 'admin_topup')" if base[1] == "1" else "0",
    ))
    return "SELECT /*+ MAX_EXECUTION_TIME(10000) */ /* prism_wallet_subscription_data */ CONCAT(" + ", ".join(expressions) + ")"


def fixture() -> dict:
    return {
        "tables": [{"name": table, "type": "BASE TABLE", "engine": "InnoDB"} for table in COLUMNS],
        "base": [ORDER, BATCH],
        "columns": [
            {"table": table, "name": column, "type": column_type, "nullable": "YES" if column in NULLABLE else "NO",
             "default": None, "extra": "auto_increment" if column == "id" else ""}
            for table, columns in COLUMNS.items() for column, column_type in columns.items()
        ],
        "indexes": [
            {"table": table, "name": index, "non_unique": non_unique, "ordinal": ordinal,
             "column": column, "prefix": None}
            for table, indexes in INDEXES.items() for index, (non_unique, columns) in indexes.items()
            for ordinal, column in enumerate(columns, start=1)
        ],
        "checks": [
            {"table": table, "name": name, "enforced": "YES", "clause": clause}
            for table, (name, clause) in CHECKS.items()
        ],
    }


def classify(snapshot: dict) -> str:
    if not isinstance(snapshot, dict) or set(snapshot) != {"tables", "base", "columns", "indexes", "checks"}:
        raise ValueError("invalid wallet schema snapshot")
    if not all(isinstance(rows, list) for rows in snapshot.values()):
        raise ValueError("invalid wallet schema snapshot rows")
    base = snapshot["base"]
    if any(name not in (ORDER, BATCH) for name in base) or len(set(base)) != len(base):
        raise ValueError("invalid billing base tables")
    base_bits = "".join("1" if table in base else "0" for table in (ORDER, BATCH))
    if not any(snapshot[key] for key in ("tables", "columns", "indexes", "checks")):
        return f"absent {base_bits}"
    expected = fixture()
    for key in ("tables", "columns", "indexes"):
        actual = sorted(snapshot[key], key=lambda row: json.dumps(row, sort_keys=True))
        required = sorted(expected[key], key=lambda row: json.dumps(row, sort_keys=True))
        if actual != required:
            return f"partial {base_bits}"
    try:
        actual_checks = [
            (row["table"], row["name"], row["enforced"], parse_check(row["clause"]))
            for row in snapshot["checks"]
        ]
    except (ValueError, TypeError, KeyError):
        return f"partial {base_bits}"
    required_checks = [(table, name, "YES", parse_check(clause)) for table, (name, clause) in CHECKS.items()]
    if base_bits != "11" or sorted(actual_checks) != sorted(required_checks):
        return f"partial {base_bits}"
    return f"complete {base_bits}"


if __name__ == "__main__":
    try:
        if sys.argv[1:] == ["--schema-query"]:
            print(schema_query())
        elif sys.argv[1:] == ["--fixture"]:
            print(json.dumps(fixture()))
        elif len(sys.argv) == 4 and sys.argv[1] == "--data-query":
            print(data_query(sys.argv[2], sys.argv[3]))
        elif len(sys.argv) == 1:
            print(classify(json.load(sys.stdin)))
        else:
            sys.exit(2)
    except (ValueError, TypeError, KeyError, AttributeError):
        sys.exit(1)
