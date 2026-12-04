"""Preserve flexible inventory groups on operational records.

The old ``product_group`` enum remains intact for historical reports and backwards
compatibility.  ``inventory_group`` is the exact shared product-group name selected
on a new order, voucher, receiving, transfer or allocation event.
"""

from alembic import op
import sqlalchemy as sa


revision = "20261108_inventory_groups"
down_revision = "20261108_global_product_groups"
branch_labels = None
depends_on = None


TABLES = (
    "wholesale_receiving_items",
    "wholesale_supplier_voucher_lines",
    "wholesale_customer_order_lines",
    "wholesale_stock_movements",
    "wholesale_stock_transfer_lines",
    "wholesale_allocation_events",
)


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    for table in TABLES:
        columns = {column["name"] for column in inspector.get_columns(table)}
        if "inventory_group" not in columns:
            with op.batch_alter_table(table) as batch:
                batch.add_column(sa.Column("inventory_group", sa.String(length=60), nullable=False, server_default=""))
        bind.execute(sa.text(
            f"UPDATE {table} SET inventory_group = CAST(product_group AS TEXT) "
            "WHERE inventory_group IS NULL OR inventory_group = ''"
        ))


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    for table in reversed(TABLES):
        if "inventory_group" in {column["name"] for column in inspector.get_columns(table)}:
            with op.batch_alter_table(table) as batch:
                batch.drop_column("inventory_group")
