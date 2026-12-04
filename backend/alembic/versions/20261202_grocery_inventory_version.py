"""Add Grocery inventory version and stock movement audit columns.

Revision ID: 20261202_grocery_inventory_version
Revises: 29a711d08565
"""
from alembic import op
import sqlalchemy as sa

revision = "20261202_grocery_inventory_version"
down_revision = "29a711d08565"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name != "postgresql":
        return
    insp = sa.inspect(bind)
    inv_cols = {c["name"] for c in insp.get_columns("grocery_inventory", schema="grocery")}
    if "version" not in inv_cols:
        op.add_column(
            "grocery_inventory",
            sa.Column("version", sa.Integer(), nullable=False, server_default="1"),
            schema="grocery",
        )
    mov_cols = {c["name"] for c in insp.get_columns("grocery_stock_movements", schema="grocery")}
    if "created_by" not in mov_cols:
        op.add_column(
            "grocery_stock_movements",
            sa.Column("created_by", sa.String(36), nullable=True),
            schema="grocery",
        )
    if "reason" not in mov_cols:
        op.add_column(
            "grocery_stock_movements",
            sa.Column("reason", sa.String(255), nullable=True),
            schema="grocery",
        )
    if "ref_movement_id" not in mov_cols:
        op.add_column(
            "grocery_stock_movements",
            sa.Column("ref_movement_id", sa.BigInteger(), nullable=True),
            schema="grocery",
        )


def downgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name != "postgresql":
        return
    insp = sa.inspect(bind)
    mov_cols = {c["name"] for c in insp.get_columns("grocery_stock_movements", schema="grocery")}
    for col in ("ref_movement_id", "reason", "created_by"):
        if col in mov_cols:
            op.drop_column("grocery_stock_movements", col, schema="grocery")
    inv_cols = {c["name"] for c in insp.get_columns("grocery_inventory", schema="grocery")}
    if "version" in inv_cols:
        op.drop_column("grocery_inventory", "version", schema="grocery")
