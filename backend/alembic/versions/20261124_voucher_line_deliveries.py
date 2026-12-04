"""Support voucher_line_id and customer_name on wholesale_stock_movements."""

from __future__ import annotations

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "20261124_voucher_deliveries"
down_revision: Union[str, Sequence[str], None] = "20261124_voucher_cust_sell"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    with op.batch_alter_table("wholesale_stock_movements") as batch_op:
        batch_op.alter_column("order_id", existing_type=sa.String(length=36), nullable=True)
        batch_op.add_column(sa.Column("voucher_line_id", sa.String(length=36), nullable=True))
        batch_op.add_column(
            sa.Column("customer_name", sa.String(length=255), nullable=False, server_default="")
        )
        batch_op.create_foreign_key(
            "fk_wholesale_stock_movements_voucher_line_id",
            "wholesale_supplier_voucher_lines",
            ["voucher_line_id"],
            ["id"],
            ondelete="RESTRICT",
        )
        batch_op.create_index(
            "ix_wholesale_stock_movements_voucher_line_id",
            ["voucher_line_id"],
        )
        batch_op.create_check_constraint(
            "ck_wholesale_stock_movements_source",
            "order_id IS NOT NULL OR voucher_line_id IS NOT NULL",
        )


def downgrade() -> None:
    with op.batch_alter_table("wholesale_stock_movements") as batch_op:
        batch_op.drop_constraint("ck_wholesale_stock_movements_source", type_="check")
        batch_op.drop_index("ix_wholesale_stock_movements_voucher_line_id")
        batch_op.drop_constraint("fk_wholesale_stock_movements_voucher_line_id", type_="foreignkey")
        batch_op.drop_column("customer_name")
        batch_op.drop_column("voucher_line_id")
        batch_op.alter_column("order_id", existing_type=sa.String(length=36), nullable=False)
