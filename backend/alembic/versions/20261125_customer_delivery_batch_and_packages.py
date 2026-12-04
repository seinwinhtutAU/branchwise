"""Add delivery_batch_id and packages_count to wholesale_stock_movements."""

from __future__ import annotations

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "20261125_cust_deliv_batch"
down_revision: Union[str, Sequence[str], None] = "20261125_transactional_wh"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    with op.batch_alter_table("wholesale_stock_movements") as batch_op:
        batch_op.add_column(sa.Column("delivery_batch_id", sa.String(length=36), nullable=True))
        batch_op.add_column(
            sa.Column("packages_count", sa.Integer(), nullable=False, server_default="0")
        )
        batch_op.create_index(
            "ix_wholesale_stock_movements_delivery_batch_id",
            ["delivery_batch_id"],
        )


def downgrade() -> None:
    with op.batch_alter_table("wholesale_stock_movements") as batch_op:
        batch_op.drop_index("ix_wholesale_stock_movements_delivery_batch_id")
        batch_op.drop_column("packages_count")
        batch_op.drop_column("delivery_batch_id")
