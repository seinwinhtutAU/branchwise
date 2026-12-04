"""Add master data version_id, CI stock code indexes, and wholesale_colors table."""

from __future__ import annotations

import uuid
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "20261123_master_data_colors"
down_revision: Union[str, Sequence[str], None] = "20261122_retail_perf_idx_and_hour"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

PRESET_COLORS = (
    "Mix",
    "Black",
    "White",
    "Gray",
    "Brown",
    "Red",
    "Pink",
    "Orange",
    "Yellow",
    "Green",
    "Blue",
    "Purple",
)


def _has_column(bind, table_name: str, column_name: str) -> bool:
    inspector = sa.inspect(bind)
    return any(col["name"] == column_name for col in inspector.get_columns(table_name))


def _has_index(bind, table_name: str, index_name: str) -> bool:
    inspector = sa.inspect(bind)
    return any(idx["name"] == index_name for idx in inspector.get_indexes(table_name))


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    tables = set(inspector.get_table_names())

    if "wholesale_products" in tables and not _has_column(bind, "wholesale_products", "version_id"):
        op.add_column(
            "wholesale_products",
            sa.Column("version_id", sa.Integer(), nullable=False, server_default="1"),
        )

    if "wholesale_product_groups" in tables and not _has_column(bind, "wholesale_product_groups", "version_id"):
        op.add_column(
            "wholesale_product_groups",
            sa.Column("version_id", sa.Integer(), nullable=False, server_default="1"),
        )

    if "wholesale_colors" not in tables:
        op.create_table(
            "wholesale_colors",
            sa.Column("id", sa.String(length=36), nullable=False),
            sa.Column("name", sa.String(length=255), nullable=False),
            sa.Column("canonical_name", sa.String(length=100), nullable=False, server_default=""),
            sa.Column("is_preset", sa.Boolean(), nullable=False, server_default=sa.false()),
            sa.Column("active", sa.Boolean(), nullable=False, server_default=sa.true()),
            sa.Column("version_id", sa.Integer(), nullable=False, server_default="1"),
            sa.Column("created_at", sa.DateTime(), nullable=True, server_default=sa.text("CURRENT_TIMESTAMP")),
            sa.Column("updated_at", sa.DateTime(), nullable=True, server_default=sa.text("CURRENT_TIMESTAMP")),
            sa.PrimaryKeyConstraint("id"),
            sa.UniqueConstraint("name", name="uq_wholesale_colors_name"),
        )

    if not _has_index(bind, "wholesale_colors", "uq_wholesale_colors_name_ci"):
        op.create_index(
            "uq_wholesale_colors_name_ci",
            "wholesale_colors",
            [sa.text("lower(name)")],
            unique=True,
        )

    for color_name in PRESET_COLORS:
        exists = bind.execute(
            sa.text("SELECT 1 FROM wholesale_colors WHERE lower(name) = lower(:name)"),
            {"name": color_name},
        ).first()
        if exists is None:
            bind.execute(
                sa.text(
                    "INSERT INTO wholesale_colors (id, name, canonical_name, is_preset, active, version_id) "
                    "VALUES (:id, :name, '', :is_preset, :active, 1)"
                ),
                {"id": str(uuid.uuid4()), "name": color_name, "is_preset": True, "active": True},
            )

    if "wholesale_products" in tables and not _has_index(bind, "wholesale_products", "uq_wholesale_products_stock_code_ci"):
        dupes = bind.execute(
            sa.text(
                "SELECT lower(stock_code) FROM wholesale_products "
                "GROUP BY lower(stock_code) HAVING count(*) > 1 LIMIT 1"
            )
        ).first()
        if dupes is None:
            op.create_index(
                "uq_wholesale_products_stock_code_ci",
                "wholesale_products",
                [sa.text("lower(stock_code)")],
                unique=True,
            )

    if "wholesale_product_stock_codes" in tables and not _has_index(bind, "wholesale_product_stock_codes", "uq_wholesale_product_stock_codes_stock_code_ci"):
        dupes = bind.execute(
            sa.text(
                "SELECT lower(stock_code) FROM wholesale_product_stock_codes "
                "GROUP BY lower(stock_code) HAVING count(*) > 1 LIMIT 1"
            )
        ).first()
        if dupes is None:
            op.create_index(
                "uq_wholesale_product_stock_codes_stock_code_ci",
                "wholesale_product_stock_codes",
                [sa.text("lower(stock_code)")],
                unique=True,
            )


def downgrade() -> None:
    bind = op.get_bind()
    if _has_index(bind, "wholesale_product_stock_codes", "uq_wholesale_product_stock_codes_stock_code_ci"):
        op.drop_index("uq_wholesale_product_stock_codes_stock_code_ci", table_name="wholesale_product_stock_codes")
    if _has_index(bind, "wholesale_products", "uq_wholesale_products_stock_code_ci"):
        op.drop_index("uq_wholesale_products_stock_code_ci", table_name="wholesale_products")
    if _has_index(bind, "wholesale_colors", "uq_wholesale_colors_name_ci"):
        op.drop_index("uq_wholesale_colors_name_ci", table_name="wholesale_colors")
    if "wholesale_colors" in set(sa.inspect(bind).get_table_names()):
        op.drop_table("wholesale_colors")
    if _has_column(bind, "wholesale_product_groups", "version_id"):
        op.drop_column("wholesale_product_groups", "version_id")
    if _has_column(bind, "wholesale_products", "version_id"):
        op.drop_column("wholesale_products", "version_id")
