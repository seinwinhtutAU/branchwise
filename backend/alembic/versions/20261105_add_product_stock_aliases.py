"""add alternate stock codes to wholesale products

Revision ID: 20261105_product_aliases
Revises: 20261105_merge_voucher_note
Create Date: 2026-11-05
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "20261105_product_aliases"
down_revision: Union[str, Sequence[str], None] = "20261105_merge_voucher_note"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "wholesale_product_stock_codes",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("product_id", sa.String(length=36), nullable=False),
        sa.Column("stock_code", sa.String(length=100), nullable=False),
        sa.ForeignKeyConstraint(["product_id"], ["wholesale_products.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("stock_code"),
    )
    op.create_index("ix_wholesale_product_stock_codes_product_id", "wholesale_product_stock_codes", ["product_id"])


def downgrade() -> None:
    op.drop_index("ix_wholesale_product_stock_codes_product_id", table_name="wholesale_product_stock_codes")
    op.drop_table("wholesale_product_stock_codes")
