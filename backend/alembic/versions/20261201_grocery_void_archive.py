"""Retain immutable Grocery void snapshots.

Revision ID: 20261201_grocery_void_archive
Revises: 20261130_grocery_order_identity
"""
from alembic import op
import sqlalchemy as sa

revision = "20261201_grocery_void_archive"
down_revision = "20261130_grocery_order_identity"
branch_labels = None
depends_on = None


def upgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return
    if not sa.inspect(op.get_bind()).has_table("grocery_voided_orders", schema="grocery"):
        op.create_table(
            "grocery_voided_orders",
            sa.Column("id", sa.BigInteger(), sa.Identity(), primary_key=True),
            sa.Column("branch_id", sa.String(36), sa.ForeignKey("branches.id"), nullable=False),
            sa.Column("kind", sa.String(10), nullable=False),
            sa.Column("order_id", sa.BigInteger(), nullable=True),
            sa.Column("order_no", sa.String(50), nullable=True),
            sa.Column("reason", sa.String(255), nullable=False),
            sa.Column("voided_by", sa.String(36), nullable=False),
            sa.Column("voided_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
            sa.Column("lines", sa.JSON(), nullable=False),
            sa.UniqueConstraint("kind", "order_id", name="uq_grocery_voided_orders_identity"),
            sa.CheckConstraint("kind IN ('purchase', 'sale')", name="ck_grocery_voided_orders_kind"),
            schema="grocery",
        )
    indexes = {index["name"] for index in sa.inspect(op.get_bind()).get_indexes("grocery_voided_orders", schema="grocery")}
    if "ix_grocery_voided_orders_branch_time" not in indexes:
        op.create_index("ix_grocery_voided_orders_branch_time", "grocery_voided_orders", ["branch_id", "voided_at"], schema="grocery")


def downgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return
    if op.get_bind().execute(sa.text("SELECT EXISTS (SELECT 1 FROM grocery.grocery_voided_orders)")).scalar_one():
        raise RuntimeError("Cannot downgrade while Grocery void records exist; preserve and reconcile them first.")
    op.drop_index("ix_grocery_voided_orders_branch_time", table_name="grocery_voided_orders", schema="grocery")
    op.drop_table("grocery_voided_orders", schema="grocery")
