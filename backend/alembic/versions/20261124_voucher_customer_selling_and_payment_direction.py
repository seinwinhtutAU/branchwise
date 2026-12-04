"""Add customer, selling price (MMK/THB), delivery/color override on voucher lines and payment direction."""

from __future__ import annotations

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "20261124_voucher_cust_sell"
down_revision: Union[str, Sequence[str], None] = "20261124_grocery_perf_indexes"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    with op.batch_alter_table("wholesale_supplier_voucher_lines") as batch_op:
        batch_op.add_column(sa.Column("customer_id", sa.String(length=36), nullable=True))
        batch_op.add_column(
            sa.Column("customer_name", sa.String(length=255), nullable=False, server_default="")
        )
        batch_op.add_column(
            sa.Column("selling_price", sa.Numeric(14, 2), nullable=False, server_default="0")
        )
        batch_op.add_column(
            sa.Column("selling_currency_code", sa.String(length=3), nullable=False, server_default="MMK")
        )
        batch_op.add_column(sa.Column("original_selling_price", sa.Numeric(18, 4), nullable=True))
        batch_op.add_column(sa.Column("selling_exchange_rate", sa.Numeric(24, 12), nullable=True))
        batch_op.add_column(
            sa.Column("delivered_quantity_pairs", sa.Integer(), nullable=False, server_default="0")
        )
        batch_op.add_column(
            sa.Column("color_override", sa.Boolean(), nullable=False, server_default=sa.false())
        )
        batch_op.create_index("ix_wholesale_supplier_voucher_lines_customer_id", ["customer_id"])
        batch_op.create_foreign_key(
            "fk_wholesale_supplier_voucher_lines_customer_id",
            "wholesale_customers",
            ["customer_id"],
            ["id"],
            ondelete="SET NULL",
        )

    with op.batch_alter_table("wholesale_payments") as batch_op:
        batch_op.add_column(
            sa.Column("direction", sa.String(length=16), nullable=False, server_default="supplier")
        )
        batch_op.add_column(sa.Column("customer_id", sa.String(length=36), nullable=True))
        batch_op.add_column(
            sa.Column("customer_name", sa.String(length=255), nullable=False, server_default="")
        )
        batch_op.create_index("ix_wholesale_payments_customer_id", ["customer_id"])
        batch_op.create_foreign_key(
            "fk_wholesale_payments_customer_id",
            "wholesale_customers",
            ["customer_id"],
            ["id"],
            ondelete="SET NULL",
        )


def downgrade() -> None:
    with op.batch_alter_table("wholesale_payments") as batch_op:
        batch_op.drop_constraint("fk_wholesale_payments_customer_id", type_="foreignkey")
        batch_op.drop_index("ix_wholesale_payments_customer_id")
        batch_op.drop_column("customer_name")
        batch_op.drop_column("customer_id")
        batch_op.drop_column("direction")

    with op.batch_alter_table("wholesale_supplier_voucher_lines") as batch_op:
        batch_op.drop_constraint("fk_wholesale_supplier_voucher_lines_customer_id", type_="foreignkey")
        batch_op.drop_index("ix_wholesale_supplier_voucher_lines_customer_id")
        batch_op.drop_column("color_override")
        batch_op.drop_column("delivered_quantity_pairs")
        batch_op.drop_column("selling_exchange_rate")
        batch_op.drop_column("original_selling_price")
        batch_op.drop_column("selling_currency_code")
        batch_op.drop_column("selling_price")
        batch_op.drop_column("customer_name")
        batch_op.drop_column("customer_id")
