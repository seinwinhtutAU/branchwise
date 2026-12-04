"""Add source tracking, per-movement color_override, selling_price, and unit to wholesale_stock_movements."""

from __future__ import annotations

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import ENUM as PGEnum

revision: str = "20261125_mov_src_color"
down_revision: Union[str, Sequence[str], None] = "20261125_cust_deliv_batch"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    unit_enum = PGEnum("pair", "set", "dozen", name="wholesale_unit", create_type=False)
    with op.batch_alter_table("wholesale_stock_movements") as batch_op:
        batch_op.drop_constraint("ck_wholesale_stock_movements_source", type_="check")
        batch_op.add_column(sa.Column("source_voucher_line_id", sa.String(length=36), nullable=True))
        batch_op.add_column(
            sa.Column(
                "stock_source_type",
                sa.String(length=32),
                nullable=False,
                server_default="customer_linked",
            )
        )
        batch_op.add_column(
            sa.Column("unit", unit_enum, nullable=False, server_default="set")
        )
        batch_op.add_column(
            sa.Column("selling_price", sa.Numeric(14, 2), nullable=False, server_default="0")
        )
        batch_op.add_column(
            sa.Column("color_override", sa.Boolean(), nullable=False, server_default=sa.false())
        )
        batch_op.create_foreign_key(
            "fk_wholesale_stock_movements_source_voucher_line_id",
            "wholesale_supplier_voucher_lines",
            ["source_voucher_line_id"],
            ["id"],
            ondelete="SET NULL",
        )
        batch_op.create_index(
            "ix_wholesale_stock_movements_source_voucher_line_id",
            ["source_voucher_line_id"],
        )
        batch_op.create_check_constraint(
            "ck_wholesale_stock_movements_source",
            "order_id IS NOT NULL OR voucher_line_id IS NOT NULL OR source_voucher_line_id IS NOT NULL",
        )


def downgrade() -> None:
    with op.batch_alter_table("wholesale_stock_movements") as batch_op:
        batch_op.drop_constraint("ck_wholesale_stock_movements_source", type_="check")
        batch_op.drop_index("ix_wholesale_stock_movements_source_voucher_line_id")
        batch_op.drop_constraint("fk_wholesale_stock_movements_source_voucher_line_id", type_="foreignkey")
        batch_op.drop_column("color_override")
        batch_op.drop_column("selling_price")
        batch_op.drop_column("unit")
        batch_op.drop_column("stock_source_type")
        batch_op.drop_column("source_voucher_line_id")
        batch_op.create_check_constraint(
            "ck_wholesale_stock_movements_source",
            "order_id IS NOT NULL OR voucher_line_id IS NOT NULL",
        )
