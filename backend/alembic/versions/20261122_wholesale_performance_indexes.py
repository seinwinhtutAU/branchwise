"""Add composite performance indexes for wholesale payments and stock movements."""

from alembic import op

revision = "20261122_wholesale_perf_idx"
down_revision = "20261121_wholesale_ids_updated_at"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_index(
        "ix_wholesale_payments_order_id",
        "wholesale_payments",
        ["order_id"],
        if_not_exists=True,
    )
    op.create_index(
        "ix_wholesale_payments_branch_id_created_at",
        "wholesale_payments",
        ["branch_id", "created_at"],
        if_not_exists=True,
    )
    op.create_index(
        "ix_wholesale_stock_movements_branch_id_created_at",
        "wholesale_stock_movements",
        ["branch_id", "created_at"],
        if_not_exists=True,
    )
    op.create_index(
        "ix_wholesale_stock_movements_branch_id_moved_on",
        "wholesale_stock_movements",
        ["branch_id", "moved_on"],
        if_not_exists=True,
    )


def downgrade() -> None:
    op.drop_index(
        "ix_wholesale_stock_movements_branch_id_moved_on",
        table_name="wholesale_stock_movements",
        if_exists=True,
    )
    op.drop_index(
        "ix_wholesale_stock_movements_branch_id_created_at",
        table_name="wholesale_stock_movements",
        if_exists=True,
    )
    op.drop_index(
        "ix_wholesale_payments_branch_id_created_at",
        table_name="wholesale_payments",
        if_exists=True,
    )
    op.drop_index(
        "ix_wholesale_payments_order_id",
        table_name="wholesale_payments",
        if_exists=True,
    )
