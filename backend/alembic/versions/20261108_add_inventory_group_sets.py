"""Store every selected inventory group on operational records."""

from alembic import op
import sqlalchemy as sa


revision = "20261108_inventory_group_sets"
down_revision = "20261108_inventory_groups"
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
    for table in TABLES:
        columns = {column["name"] for column in sa.inspect(bind).get_columns(table)}
        if "inventory_groups" not in columns:
            with op.batch_alter_table(table) as batch:
                batch.add_column(sa.Column("inventory_groups", sa.JSON(), nullable=True))
        if bind.dialect.name == "postgresql":
            bind.execute(sa.text(
                f"UPDATE {table} SET inventory_groups = json_build_array(inventory_group) "
                "WHERE inventory_groups IS NULL"
            ))
        else:
            bind.execute(sa.text(
                f"UPDATE {table} SET inventory_groups = json_array(inventory_group) "
                "WHERE inventory_groups IS NULL"
            ))
        with op.batch_alter_table(table) as batch:
            batch.alter_column("inventory_groups", nullable=False)


def downgrade() -> None:
    bind = op.get_bind()
    for table in reversed(TABLES):
        if "inventory_groups" in {column["name"] for column in sa.inspect(bind).get_columns(table)}:
            with op.batch_alter_table(table) as batch:
                batch.drop_column("inventory_groups")
