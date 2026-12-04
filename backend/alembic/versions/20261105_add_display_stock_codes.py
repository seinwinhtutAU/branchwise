"""store the alias typed on each transaction line

Revision ID: 20261105_display_stock_codes
Revises: 20261105_product_aliases
Create Date: 2026-11-05
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "20261105_display_stock_codes"
down_revision: Union[str, Sequence[str], None] = "20261105_product_aliases"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "wholesale_customer_order_lines",
        sa.Column("display_stock_code", sa.String(length=100), nullable=False, server_default=""),
    )
    op.add_column(
        "wholesale_supplier_voucher_lines",
        sa.Column("display_stock_code", sa.String(length=100), nullable=False, server_default=""),
    )


def downgrade() -> None:
    op.drop_column("wholesale_supplier_voucher_lines", "display_stock_code")
    op.drop_column("wholesale_customer_order_lines", "display_stock_code")
