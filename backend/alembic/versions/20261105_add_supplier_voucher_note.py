"""add note to supplier vouchers

Revision ID: 20261105_voucher_note
Revises: 20261105_multiple_images
Create Date: 2026-11-05

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "20261105_voucher_note"
down_revision: Union[str, Sequence[str], None] = "20261105_multiple_images"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "wholesale_supplier_vouchers",
        sa.Column("note", sa.String(length=1000), nullable=False, server_default=""),
    )


def downgrade() -> None:
    op.drop_column("wholesale_supplier_vouchers", "note")
