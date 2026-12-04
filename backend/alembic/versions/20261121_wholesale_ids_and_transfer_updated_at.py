"""Add wholesale customer_id/supplier_id foreign keys and stock transfer updated_at."""

import sqlalchemy as sa
from alembic import op

revision = "20261121_wholesale_ids_updated_at"
down_revision = "20261121_grocery_discount_neg"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name != "postgresql":
        return

    op.add_column(
        "wholesale_stock_transfers",
        sa.Column("updated_at", sa.DateTime(), server_default=sa.func.now(), nullable=True),
    )
    op.execute("UPDATE wholesale_stock_transfers SET updated_at = created_at WHERE updated_at IS NULL")

    for table_name, fk_name, ix_name in (
        ("wholesale_supplier_vouchers", "fk_wholesale_supplier_vouchers_supplier_id", "ix_wholesale_supplier_vouchers_supplier_id"),
        ("wholesale_shipments", "fk_wholesale_shipments_supplier_id", "ix_wholesale_shipments_supplier_id"),
        ("wholesale_receivings", "fk_wholesale_receivings_supplier_id", "ix_wholesale_receivings_supplier_id"),
    ):
        op.add_column(table_name, sa.Column("supplier_id", sa.String(length=36), nullable=True))
        op.create_foreign_key(
            fk_name,
            table_name,
            "wholesale_suppliers",
            ["supplier_id"],
            ["id"],
            ondelete="SET NULL",
        )
        op.create_index(ix_name, table_name, ["supplier_id"])

        op.execute(
            f"""
            UPDATE {table_name} AS t
            SET supplier_id = s.id
            FROM wholesale_suppliers AS s
            WHERE t.supplier_id IS NULL
              AND lower(trim(t.supplier_name)) = lower(trim(s.name))
            """
        )

    op.add_column(
        "wholesale_customer_orders",
        sa.Column("customer_id", sa.String(length=36), nullable=True),
    )
    op.create_foreign_key(
        "fk_wholesale_customer_orders_customer_id",
        "wholesale_customer_orders",
        "wholesale_customers",
        ["customer_id"],
        ["id"],
        ondelete="SET NULL",
    )
    op.create_index(
        "ix_wholesale_customer_orders_customer_id",
        "wholesale_customer_orders",
        ["customer_id"],
    )

    # Customer names are allowed to repeat, so only auto-backfill when a normalized name
    # resolves unambiguously to a single customer row.
    op.execute(
        """
        WITH unique_customers AS (
            SELECT lower(trim(name)) AS norm_name, MIN(id) AS customer_id
            FROM wholesale_customers
            GROUP BY lower(trim(name))
            HAVING COUNT(*) = 1
        )
        UPDATE wholesale_customer_orders AS o
        SET customer_id = uc.customer_id
        FROM unique_customers AS uc
        WHERE o.customer_id IS NULL
          AND lower(trim(o.customer_name)) = uc.norm_name
        """
    )


def downgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name != "postgresql":
        return

    op.drop_index("ix_wholesale_customer_orders_customer_id", table_name="wholesale_customer_orders")
    op.drop_constraint("fk_wholesale_customer_orders_customer_id", "wholesale_customer_orders", type_="foreignkey")
    op.drop_column("wholesale_customer_orders", "customer_id")

    for table_name, fk_name, ix_name in (
        ("wholesale_receivings", "fk_wholesale_receivings_supplier_id", "ix_wholesale_receivings_supplier_id"),
        ("wholesale_shipments", "fk_wholesale_shipments_supplier_id", "ix_wholesale_shipments_supplier_id"),
        ("wholesale_supplier_vouchers", "fk_wholesale_supplier_vouchers_supplier_id", "ix_wholesale_supplier_vouchers_supplier_id"),
    ):
        op.drop_index(ix_name, table_name=table_name)
        op.drop_constraint(fk_name, table_name=table_name, type_="foreignkey")
        op.drop_column(table_name, "supplier_id")

    op.drop_column("wholesale_stock_transfers", "updated_at")
