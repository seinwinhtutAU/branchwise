"""record package splits and combinations on shipment stops

Revision ID: 20261021_package_changes
Revises: 20261020_discount_baht
Create Date: 2026-10-21
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


revision: str = "20261021_package_changes"
down_revision: Union[str, Sequence[str], None] = "20261020_discount_baht"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    columns = {column["name"] for column in inspector.get_columns("wholesale_shipment_stops")}
    constraints = {
        constraint["name"]
        for constraint in inspector.get_check_constraints("wholesale_shipment_stops")
        if constraint.get("name")
    }

    # SQLite cannot ALTER TABLE to add a check constraint.  batch_alter_table
    # recreates the table safely, and also recovers a prior interrupted run where
    # the two columns were added before SQLite rejected the first constraint.
    with op.batch_alter_table("wholesale_shipment_stops", recreate="auto") as batch_op:
        if "package_change_kind" not in columns:
            batch_op.add_column(sa.Column("package_change_kind", sa.String(length=16), nullable=True))
        if "packages_after_change" not in columns:
            batch_op.add_column(sa.Column("packages_after_change", sa.Integer(), nullable=True))
        if "ck_wholesale_shipment_stops_package_change_kind" not in constraints:
            batch_op.create_check_constraint(
                "ck_wholesale_shipment_stops_package_change_kind",
                "package_change_kind IS NULL OR package_change_kind IN ('split', 'combine')",
            )
        if "ck_wholesale_shipment_stops_package_change_packages" not in constraints:
            batch_op.create_check_constraint(
                "ck_wholesale_shipment_stops_package_change_packages",
                "(package_change_kind IS NULL AND packages_after_change IS NULL) OR "
                "(package_change_kind IS NOT NULL AND packages_after_change >= 0)",
            )


def downgrade() -> None:
    op.drop_constraint(
        "ck_wholesale_shipment_stops_package_change_packages",
        "wholesale_shipment_stops",
        type_="check",
    )
    op.drop_constraint(
        "ck_wholesale_shipment_stops_package_change_kind",
        "wholesale_shipment_stops",
        type_="check",
    )
    op.drop_column("wholesale_shipment_stops", "packages_after_change")
    op.drop_column("wholesale_shipment_stops", "package_change_kind")
