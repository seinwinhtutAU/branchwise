"""Add batch_payment_photos to wholesale_stock_movements.

Revision ID: 20261203_wholesale_delivery_batch_payment_photos
Revises: 20261203_wholesale_delivery_batch_discount_paid
"""
from alembic import op
import sqlalchemy as sa

revision = "20261203_wholesale_delivery_batch_payment_photos"
down_revision = "20261203_wholesale_delivery_batch_discount_paid"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    cols = {c["name"] for c in insp.get_columns("wholesale_stock_movements")}
    if "batch_payment_photos" not in cols:
        op.add_column(
            "wholesale_stock_movements",
            sa.Column("batch_payment_photos", sa.JSON(), nullable=False, server_default="[]"),
        )


def downgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    cols = {c["name"] for c in insp.get_columns("wholesale_stock_movements")}
    if "batch_payment_photos" in cols:
        op.drop_column("wholesale_stock_movements", "batch_payment_photos")
