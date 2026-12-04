"""add image_urls json column to products, payments and receiving costs

Revision ID: 20261105_multiple_images
Revises: 20261105_receipt_images
Create Date: 2026-11-05

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = '20261105_multiple_images'
down_revision: Union[str, Sequence[str], None] = '20261105_receipt_images'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        'wholesale_products',
        sa.Column('image_urls', sa.JSON(), nullable=True, server_default='[]'),
    )
    op.add_column(
        'wholesale_payments',
        sa.Column('image_urls', sa.JSON(), nullable=True, server_default='[]'),
    )
    op.add_column(
        'wholesale_receiving_costs',
        sa.Column('image_urls', sa.JSON(), nullable=True, server_default='[]'),
    )

    bind = op.get_bind()
    if bind.dialect.name == "postgresql":
        op.execute("""
            UPDATE wholesale_products 
            SET image_urls = json_build_array(image_url) 
            WHERE image_url IS NOT NULL AND (image_urls IS NULL OR image_urls::text = '[]');
        """)
        op.execute("""
            UPDATE wholesale_payments 
            SET image_urls = json_build_array(image_url) 
            WHERE image_url IS NOT NULL AND (image_urls IS NULL OR image_urls::text = '[]');
        """)
        op.execute("""
            UPDATE wholesale_receiving_costs 
            SET image_urls = json_build_array(image_url) 
            WHERE image_url IS NOT NULL AND (image_urls IS NULL OR image_urls::text = '[]');
        """)


def downgrade() -> None:
    op.drop_column('wholesale_receiving_costs', 'image_urls')
    op.drop_column('wholesale_payments', 'image_urls')
    op.drop_column('wholesale_products', 'image_urls')
