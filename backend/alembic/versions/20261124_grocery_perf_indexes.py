"""Add missing PostgreSQL composite, partial, and functional indexes for Grocery tables."""

from __future__ import annotations

from typing import Sequence, Union

from alembic import op


revision: str = "20261124_grocery_perf_indexes"
down_revision: Union[str, Sequence[str], None] = "20261123_master_data_colors"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


INDEX_STATEMENTS = (
    # Purchases: inventory DISTINCT ON latest batch & branch id-desc listing & PO lookup
    (
        "idx_grocery_pur_branch_prod_date_id",
        "CREATE INDEX IF NOT EXISTS idx_grocery_pur_branch_prod_date_id "
        "ON grocery.grocery_purchases (branch_id, product_id, purchase_date DESC, id DESC);",
        "DROP INDEX IF EXISTS grocery.idx_grocery_pur_branch_prod_date_id;",
    ),
    (
        "idx_grocery_pur_branch_id_desc",
        "CREATE INDEX IF NOT EXISTS idx_grocery_pur_branch_id_desc "
        "ON grocery.grocery_purchases (branch_id, id DESC);",
        "DROP INDEX IF EXISTS grocery.idx_grocery_pur_branch_id_desc;",
    ),
    (
        "idx_grocery_pur_branch_order_no",
        "CREATE INDEX IF NOT EXISTS idx_grocery_pur_branch_order_no "
        "ON grocery.grocery_purchases (branch_id, purchase_order_no text_pattern_ops);",
        "DROP INDEX IF EXISTS grocery.idx_grocery_pur_branch_order_no;",
    ),
    # Sales: branch id-desc listing, partial debt index for /overview, SO order lookup
    (
        "idx_grocery_sale_branch_id_desc",
        "CREATE INDEX IF NOT EXISTS idx_grocery_sale_branch_id_desc "
        "ON grocery.grocery_sales (branch_id, id DESC);",
        "DROP INDEX IF EXISTS grocery.idx_grocery_sale_branch_id_desc;",
    ),
    (
        "idx_grocery_sale_branch_debt_pos",
        "CREATE INDEX IF NOT EXISTS idx_grocery_sale_branch_debt_pos "
        "ON grocery.grocery_sales (branch_id) WHERE debt_amount > 0;",
        "DROP INDEX IF EXISTS grocery.idx_grocery_sale_branch_debt_pos;",
    ),
    (
        "idx_grocery_sale_branch_order_no",
        "CREATE INDEX IF NOT EXISTS idx_grocery_sale_branch_order_no "
        "ON grocery.grocery_sales (branch_id, sale_order_no text_pattern_ops);",
        "DROP INDEX IF EXISTS grocery.idx_grocery_sale_branch_order_no;",
    ),
    # Movements: branch id-desc audit ledger
    (
        "idx_grocery_mov_branch_id_desc",
        "CREATE INDEX IF NOT EXISTS idx_grocery_mov_branch_id_desc "
        "ON grocery.grocery_stock_movements (branch_id, id DESC);",
        "DROP INDEX IF EXISTS grocery.idx_grocery_mov_branch_id_desc;",
    ),
    # Products: active filter & case-insensitive trimmed name conflict lookup
    (
        "idx_grocery_prod_active",
        "CREATE INDEX IF NOT EXISTS idx_grocery_prod_active "
        "ON grocery.grocery_products (is_active, id);",
        "DROP INDEX IF EXISTS grocery.idx_grocery_prod_active;",
    ),
    (
        "idx_grocery_prod_lower_trim_name",
        "CREATE INDEX IF NOT EXISTS idx_grocery_prod_lower_trim_name "
        "ON grocery.grocery_products (LOWER(TRIM(name)));",
        "DROP INDEX IF EXISTS grocery.idx_grocery_prod_lower_trim_name;",
    ),
    # General costs & daily closings: sorted branch reads
    (
        "idx_grocery_cost_branch_date_id",
        "CREATE INDEX IF NOT EXISTS idx_grocery_cost_branch_date_id "
        "ON grocery.grocery_general_costs (branch_id, cost_date DESC, id DESC);",
        "DROP INDEX IF EXISTS grocery.idx_grocery_cost_branch_date_id;",
    ),
    (
        "idx_grocery_closing_branch_date_id",
        "CREATE INDEX IF NOT EXISTS idx_grocery_closing_branch_date_id "
        "ON grocery.grocery_daily_closings (branch_id, closing_date DESC, id DESC);",
        "DROP INDEX IF EXISTS grocery.idx_grocery_closing_branch_date_id;",
    ),
)


def upgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name != "postgresql":
        return
    for _, create_sql, _ in INDEX_STATEMENTS:
        op.execute(create_sql)


def downgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name != "postgresql":
        return
    for _, _, drop_sql in reversed(INDEX_STATEMENTS):
        op.execute(drop_sql)
