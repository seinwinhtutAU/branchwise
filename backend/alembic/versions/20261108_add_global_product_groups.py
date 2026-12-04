"""add shared product-group vocabulary

Revision ID: 20261108_global_product_groups
Revises: 20261108_product_identities
Create Date: 2026-11-08
"""

from __future__ import annotations

import json
import uuid
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "20261108_global_product_groups"
down_revision: Union[str, Sequence[str], None] = "20261108_product_identities"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _names_from_row(raw_groups, fallback: str | None) -> list[str]:
    if isinstance(raw_groups, str):
        try:
            raw_groups = json.loads(raw_groups)
        except json.JSONDecodeError:
            raw_groups = []
    values = raw_groups if isinstance(raw_groups, list) else []
    names = [" ".join(name.split()) for name in values if isinstance(name, str) and name.strip()]
    return names or ([fallback] if fallback else [])


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if "wholesale_product_groups" not in inspector.get_table_names():
        op.create_table(
            "wholesale_product_groups",
            sa.Column("id", sa.String(length=36), nullable=False),
            sa.Column("name", sa.String(length=255), nullable=False),
            # ``TRUE`` works on PostgreSQL and SQLite; ``1`` is rejected as a
            # PostgreSQL boolean default.
            sa.Column("active", sa.Boolean(), nullable=False, server_default=sa.true()),
            sa.Column("created_at", sa.DateTime(), nullable=True, server_default=sa.text("CURRENT_TIMESTAMP")),
            sa.Column("updated_at", sa.DateTime(), nullable=True, server_default=sa.text("CURRENT_TIMESTAMP")),
            sa.PrimaryKeyConstraint("id"),
            sa.UniqueConstraint("name", name="uq_wholesale_product_groups_name"),
        )
    group_indexes = {
        index["name"] for index in sa.inspect(bind).get_indexes("wholesale_product_groups")
    }
    if "uq_wholesale_product_groups_name_ci" not in group_indexes:
        op.create_index(
            "uq_wholesale_product_groups_name_ci",
            "wholesale_product_groups",
            [sa.text("lower(name)")],
            unique=True,
        )

    names = {"Man", "Lady", "Child", "Other"}
    rows = bind.execute(
        sa.text("SELECT product_groups, product_group FROM wholesale_products")
    ).fetchall()
    for raw_groups, fallback in rows:
        names.update(_names_from_row(raw_groups, fallback))

    for name in sorted(names, key=str.casefold):
        exists = bind.execute(
            sa.text("SELECT 1 FROM wholesale_product_groups WHERE lower(name) = lower(:name)"),
            {"name": name},
        ).first()
        if exists is None:
            bind.execute(
                sa.text("INSERT INTO wholesale_product_groups (id, name, active) VALUES (:id, :name, :active)"),
                {"id": str(uuid.uuid4()), "name": name, "active": True},
            )


def downgrade() -> None:
    op.drop_index("uq_wholesale_product_groups_name_ci", table_name="wholesale_product_groups")
    op.drop_table("wholesale_product_groups")
