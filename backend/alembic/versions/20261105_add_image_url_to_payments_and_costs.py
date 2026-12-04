"""add image_url to wholesale payments and receiving costs

Revision ID: 20261105_receipt_images
Revises: 20261105_voucher_costs
Create Date: 2026-11-05

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = '20261105_receipt_images'
down_revision: Union[str, Sequence[str], None] = '20261105_voucher_costs'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        'wholesale_payments',
        sa.Column('image_url', sa.String(length=1000), nullable=True),
    )
    op.add_column(
        'wholesale_receiving_costs',
        sa.Column('image_url', sa.String(length=1000), nullable=True),
    )


def downgrade() -> None:
    op.drop_column('wholesale_receiving_costs', 'image_url')
    op.drop_column('wholesale_payments', 'image_url')
