"""Add retail performance indexes and structured sales.sale_hour column."""

from alembic import op
import sqlalchemy as sa

from app.retail.services.reporting import parse_sale_hour

revision = "20261122_retail_perf_idx_and_hour"
down_revision = "20261122_wholesale_perf_idx"
branch_labels = None
depends_on = None


def _has_column(bind, table_name: str, column_name: str) -> bool:
    inspector = sa.inspect(bind)
    return any(col["name"] == column_name for col in inspector.get_columns(table_name))


def upgrade() -> None:
    bind = op.get_bind()
    is_pg = bind.dialect.name == "postgresql"

    if not _has_column(bind, "sales", "sale_hour"):
        op.add_column("sales", sa.Column("sale_hour", sa.SmallInteger(), nullable=True))

    # Backfill sale_hour by distinct raw sale_time values so even large tables need only
    # one update per unique time string.
    distinct_times = bind.execute(
        sa.text(
            "SELECT DISTINCT sale_time FROM sales "
            "WHERE sale_time IS NOT NULL AND sale_hour IS NULL"
        )
    ).fetchall()
    updates = []
    for (raw_time,) in distinct_times:
        hour = parse_sale_hour(raw_time)
        if hour is not None:
            updates.append({"sale_hour": hour, "sale_time": raw_time})
    if updates:
        if is_pg:
            bind.execute(
                sa.text(
                    "UPDATE sales AS s "
                    "SET sale_hour = m.sale_hour "
                    "FROM unnest(CAST(:sale_times AS text[]), CAST(:sale_hours AS smallint[])) "
                    "AS m(sale_time, sale_hour) "
                    "WHERE s.sale_time = m.sale_time AND s.sale_hour IS NULL"
                ),
                {
                    "sale_times": [row["sale_time"] for row in updates],
                    "sale_hours": [row["sale_hour"] for row in updates],
                },
            )
        else:
            bind.execute(
                sa.text(
                    "UPDATE sales SET sale_hour = :sale_hour "
                    "WHERE sale_time = :sale_time AND sale_hour IS NULL"
                ),
                updates,
            )

    if is_pg:
        op.create_index(
            "ix_stock_levels_product_snapshot_at",
            "stock_levels",
            ["product_id", "snapshot_at"],
            if_not_exists=True,
            postgresql_where=sa.text("buying_price IS NOT NULL"),
            postgresql_include=["buying_price"],
        )
    else:
        op.create_index(
            "ix_stock_levels_product_snapshot_at",
            "stock_levels",
            ["product_id", "snapshot_at"],
            if_not_exists=True,
        )

    op.create_index(
        "ix_purchases_purchase_date",
        "purchases",
        ["purchase_date"],
        if_not_exists=True,
    )
    op.create_index(
        "ix_products_group_name",
        "products",
        ["group_name"],
        if_not_exists=True,
    )

    op.drop_index("ix_sale_lines_sale_id", table_name="sale_lines", if_exists=True)
    if is_pg:
        op.create_index(
            "ix_sale_lines_sale_product_metrics",
            "sale_lines",
            ["sale_id", "product_id"],
            if_not_exists=True,
            postgresql_include=["qty", "net_amount", "selling_price"],
        )
    else:
        op.create_index(
            "ix_sale_lines_sale_product_metrics",
            "sale_lines",
            ["sale_id", "product_id"],
            if_not_exists=True,
        )


def downgrade() -> None:
    op.drop_index(
        "ix_sale_lines_sale_product_metrics",
        table_name="sale_lines",
        if_exists=True,
    )
    op.create_index(
        "ix_sale_lines_sale_id",
        "sale_lines",
        ["sale_id"],
        if_not_exists=True,
    )
    op.drop_index("ix_products_group_name", table_name="products", if_exists=True)
    op.drop_index("ix_purchases_purchase_date", table_name="purchases", if_exists=True)
    op.drop_index(
        "ix_stock_levels_product_snapshot_at",
        table_name="stock_levels",
        if_exists=True,
    )
    bind = op.get_bind()
    if _has_column(bind, "sales", "sale_hour"):
        op.drop_column("sales", "sale_hour")
