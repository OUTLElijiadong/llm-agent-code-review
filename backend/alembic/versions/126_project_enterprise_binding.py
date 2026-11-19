"""Keep a current enterprise binding reference on the locked project row.

Revision ID: 126_project_enterprise_binding
Revises: 125_wallet_renewal_attempt
"""

import sqlalchemy as sa
from alembic import op

revision = "126_project_enterprise_binding"
down_revision = "125_wallet_renewal_attempt"
branch_labels = None
depends_on = None


def upgrade():
    bind = op.get_bind()
    columns = sa.inspect(bind).get_columns("project")
    if not any(column["name"] == "enterprise_binding_id" for column in columns):
        op.add_column("project", sa.Column("enterprise_binding_id", sa.BigInteger(), nullable=True))

    if bind.dialect.name == "mysql":
        # The prior backend may still insert bindings during rollout. Keep this
        # reference in the binding's transaction, including legacy insert paths.
        op.execute("DROP TRIGGER IF EXISTS trg_project_enterprise_binding_insert")
        op.execute(
            "CREATE TRIGGER trg_project_enterprise_binding_insert "
            "AFTER INSERT ON enterprise_project FOR EACH ROW "
            "UPDATE project SET enterprise_binding_id = NEW.id, update_time = update_time "
            "WHERE id = NEW.project_id"
        )
        op.execute(
            "UPDATE project AS p JOIN enterprise_project AS ep ON ep.project_id = p.id "
            "SET p.enterprise_binding_id = ep.id, p.update_time = p.update_time "
            "WHERE p.enterprise_binding_id IS NULL"
        )


def downgrade():
    if op.get_bind().dialect.name == "mysql":
        op.execute("DROP TRIGGER IF EXISTS trg_project_enterprise_binding_insert")
    op.drop_column("project", "enterprise_binding_id")
