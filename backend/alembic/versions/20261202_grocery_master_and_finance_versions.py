"""Add version columns to Grocery products, general costs, and daily closings.

Revision ID: 20261202_grocery_master_and_finance_versions
Revises: 20261202_grocery_idempotency
"""
from alembic import op
import sqlalchemy as sa

revision = "20261202_grocery_master_and_finance_versions"
down_revision = "20261202_grocery_idempotency"
branch_labels = None
depends_on = None

_TABLES = ("grocery_products", "grocery_general_costs", "grocery_daily_closings")


def upgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name != "postgresql":
        return
    insp = sa.inspect(bind)
    for table in _TABLES:
        cols = {c["name"] for c in insp.get_columns(table, schema="grocery")}
        if "version" not in cols:
            op.add_column(
                table,
                sa.Column("version", sa.Integer(), nullable=False, server_default="1"),
                schema="grocery",
            )


def downgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name != "postgresql":
        return
    insp = sa.inspect(bind)
    for table in _TABLES:
        cols = {c["name"] for c in insp.get_columns(table, schema="grocery")}
        if "version" in cols:
            op.drop_column(table, "version", schema="grocery")
