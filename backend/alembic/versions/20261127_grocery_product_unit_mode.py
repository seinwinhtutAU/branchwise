"""Add unit_mode column to grocery_products

Revision ID: 20261127_grocery_unit_mode
Revises: 20261127_grocery_closing_uq
Create Date: 2026-11-27 23:49:00.000000
"""

from alembic import op
import sqlalchemy as sa


revision = "20261127_grocery_unit_mode"
down_revision = "20261127_grocery_closing_uq"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name != "postgresql":
        return

    op.execute(
        sa.text(
            """
            ALTER TABLE grocery.grocery_products
            ADD COLUMN IF NOT EXISTS unit_mode VARCHAR(10) NOT NULL DEFAULT 'BOTH'
            """
        )
    )
    op.execute(
        sa.text(
            """
            UPDATE grocery.grocery_products
            SET
                unit_mode = CASE
                    WHEN COALESCE(units_per_box, 1) > 1 THEN 'BOTH'
                    ELSE 'PIECE'
                END,
                selling_price_piece = CASE
                    WHEN COALESCE(units_per_box, 1) <= 1
                         AND COALESCE(selling_price_piece, 0) <= 0
                         AND COALESCE(selling_price_box, 0) > 0
                    THEN selling_price_box
                    ELSE selling_price_piece
                END,
                selling_price_box = CASE
                    WHEN COALESCE(units_per_box, 1) <= 1 THEN 0
                    ELSE selling_price_box
                END
            """
        )
    )


def downgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name != "postgresql":
        return

    op.execute(
        sa.text(
            """
            ALTER TABLE grocery.grocery_products
            DROP COLUMN IF EXISTS unit_mode
            """
        )
    )
