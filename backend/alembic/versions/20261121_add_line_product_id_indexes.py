"""Add product_id indexes to sale_lines and purchase_lines."""

from alembic import op

revision = "20261121_add_line_product_id_indexes"
down_revision = "20261120_alter_grocery_stock_movement_ref_type"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_index("ix_sale_lines_product_id", "sale_lines", ["product_id"], if_not_exists=True)
    op.create_index("ix_purchase_lines_product_id", "purchase_lines", ["product_id"], if_not_exists=True)


def downgrade() -> None:
    op.drop_index("ix_purchase_lines_product_id", table_name="purchase_lines", if_exists=True)
    op.drop_index("ix_sale_lines_product_id", table_name="sale_lines", if_exists=True)
