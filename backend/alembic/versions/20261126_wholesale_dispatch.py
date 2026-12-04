"""Persist Wholesale dispatch receipts and original Extra Sale prices."""

import sqlalchemy as sa
from alembic import op


revision = "20261126_wholesale_dispatch"
down_revision = "20261126_place_roles"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("wholesale_stock_movements", sa.Column("selling_currency_code", sa.String(3)))
    op.add_column("wholesale_stock_movements", sa.Column("original_selling_price", sa.Numeric(18, 4)))
    op.add_column("wholesale_stock_movements", sa.Column("selling_exchange_rate", sa.Numeric(24, 12)))
    op.create_table(
        "wholesale_dispatch_requests",
        sa.Column("branch_id", sa.String(36), sa.ForeignKey("branches.id"), primary_key=True),
        sa.Column("request_id", sa.String(36), primary_key=True),
        sa.Column("payload_hash", sa.String(64), nullable=False),
        sa.Column("result", sa.JSON(), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("wholesale_dispatch_requests")
    op.drop_column("wholesale_stock_movements", "selling_exchange_rate")
    op.drop_column("wholesale_stock_movements", "original_selling_price")
    op.drop_column("wholesale_stock_movements", "selling_currency_code")
