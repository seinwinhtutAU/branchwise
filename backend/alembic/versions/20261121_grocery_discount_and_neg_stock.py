"""Fix grocery_sales generated columns for discount_amount and drop negative stock check."""

from alembic import op

revision = "20261121_grocery_discount_neg"
down_revision = "20261121_add_line_product_id_indexes"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name != "postgresql":
        return

    op.execute(
        "ALTER TABLE grocery.grocery_inventory "
        "DROP CONSTRAINT IF EXISTS chk_grocery_stock_non_negative;"
    )
    op.execute(
        """
        ALTER TABLE grocery.grocery_sales
            DROP COLUMN IF EXISTS debt_amount,
            DROP COLUMN IF EXISTS profit,
            DROP COLUMN IF EXISTS total_amount;
        """
    )
    op.execute(
        """
        ALTER TABLE grocery.grocery_sales
            ADD COLUMN total_amount NUMERIC(12, 2) GENERATED ALWAYS AS (
                GREATEST(0, (boxes_sold * price_per_box) + (pieces_sold * price_per_piece) - COALESCE(discount_amount, 0))
            ) STORED,
            ADD COLUMN debt_amount NUMERIC(12, 2) GENERATED ALWAYS AS (
                GREATEST(0, GREATEST(0, (boxes_sold * price_per_box) + (pieces_sold * price_per_piece) - COALESCE(discount_amount, 0)) - paid_amount)
            ) STORED,
            ADD COLUMN profit NUMERIC(12, 2) GENERATED ALWAYS AS (
                GREATEST(0, (boxes_sold * price_per_box) + (pieces_sold * price_per_piece) - COALESCE(discount_amount, 0)) -
                (((boxes_sold * units_per_box_snapshot) + pieces_sold) * cost_per_piece_snapshot)
            ) STORED;
        """
    )


def downgrade() -> None:
    pass
