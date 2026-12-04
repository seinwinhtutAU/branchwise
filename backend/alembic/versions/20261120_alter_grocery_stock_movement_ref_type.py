"""Alter grocery_stock_movements.ref_type to VARCHAR(50)."""

from alembic import op

revision = "20261120_alter_grocery_stock_movement_ref_type"
down_revision = "20261108_inventory_group_sets"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        "ALTER TABLE grocery.grocery_stock_movements ALTER COLUMN ref_type TYPE VARCHAR(50) USING ref_type::VARCHAR;"
    )


def downgrade() -> None:
    pass
