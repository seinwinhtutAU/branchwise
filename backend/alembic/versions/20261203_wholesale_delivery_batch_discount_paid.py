"""Add batch_discount and batch_paid to wholesale_stock_movements.

Revision ID: 20261203_wholesale_delivery_batch_discount_paid
Revises: 20261202_grocery_master_and_finance_versions
"""
from alembic import op
import sqlalchemy as sa

revision = "20261203_wholesale_delivery_batch_discount_paid"
down_revision = "20261202_grocery_master_and_finance_versions"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    cols = {c["name"] for c in insp.get_columns("wholesale_stock_movements")}
    if "batch_discount" not in cols:
        op.add_column(
            "wholesale_stock_movements",
            sa.Column("batch_discount", sa.Numeric(14, 2), nullable=False, server_default="0"),
        )
    if "batch_paid" not in cols:
        op.add_column(
            "wholesale_stock_movements",
            sa.Column("batch_paid", sa.Numeric(14, 2), nullable=False, server_default="0"),
        )


def downgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    cols = {c["name"] for c in insp.get_columns("wholesale_stock_movements")}
    if "batch_paid" in cols:
        op.drop_column("wholesale_stock_movements", "batch_paid")
    if "batch_discount" in cols:
        op.drop_column("wholesale_stock_movements", "batch_discount")
