"""add image_url to wholesale products

Revision ID: 20261105_wholesale_image
Revises: 20261014purchaseignores
Create Date: 2026-11-05

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = '20261105_wholesale_image'
down_revision: Union[str, Sequence[str], None] = '20261014purchaseignores'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        'wholesale_products',
        sa.Column('image_url', sa.String(length=1000), nullable=True),
    )


def downgrade() -> None:
    op.drop_column('wholesale_products', 'image_url')
