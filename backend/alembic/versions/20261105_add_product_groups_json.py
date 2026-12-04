"""add flexible product-group tags to wholesale products

Revision ID: 20261105_product_groups
Revises: 20261105_multiple_images
Create Date: 2026-11-05
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "20261105_product_groups"
down_revision: Union[str, Sequence[str], None] = "20261105_multiple_images"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "wholesale_products",
        sa.Column("product_groups", sa.JSON(), nullable=True, server_default="[]"),
    )

    bind = op.get_bind()
    if bind.dialect.name == "postgresql":
        op.execute("""
            UPDATE wholesale_products
            SET product_groups = json_build_array(product_group::text)
            WHERE product_groups IS NULL OR product_groups::text = '[]';
        """)


def downgrade() -> None:
    op.drop_column("wholesale_products", "product_groups")
