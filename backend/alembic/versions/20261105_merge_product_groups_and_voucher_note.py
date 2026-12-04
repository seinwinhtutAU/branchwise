"""merge product groups and voucher note heads

Revision ID: 20261105_merge_voucher_note
Revises: 20261105_product_groups, 20261105_voucher_note
Create Date: 2026-11-05

"""
from typing import Sequence, Union


# revision identifiers, used by Alembic.
revision: str = "20261105_merge_voucher_note"
down_revision: Union[str, Sequence[str], None] = (
    "20261105_product_groups",
    "20261105_voucher_note",
)
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
