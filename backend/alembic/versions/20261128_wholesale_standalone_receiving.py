"""Support standalone gate receivings and FIFO voucher allocations.

Revision ID: 20261128_standalone_receiving
Revises: 20261127_grocery_unit_mode
Create Date: 2026-11-28 16:55:00.000000
"""

import uuid

from alembic import op
import sqlalchemy as sa


revision = "20261128_standalone_receiving"
down_revision = "20261127_grocery_unit_mode"
branch_labels = None
depends_on = None


def _drop_shipment_fk(bind) -> str | None:
    inspector = sa.inspect(bind)
    for fk in inspector.get_foreign_keys("wholesale_receivings"):
        if fk.get("referred_table") == "wholesale_shipments" and fk.get("name"):
            op.drop_constraint(fk["name"], "wholesale_receivings", type_="foreignkey")
            return fk["name"]
    return None


def upgrade() -> None:
    bind = op.get_bind()

    with op.batch_alter_table("wholesale_receivings") as batch_op:
        batch_op.alter_column("shipment_id", existing_type=sa.String(length=36), nullable=True)
        batch_op.alter_column("shipment_no", existing_type=sa.String(length=30), nullable=True)
        batch_op.alter_column("voucher_no", existing_type=sa.String(length=30), nullable=True)

    _drop_shipment_fk(bind)
    if bind.dialect.name == "postgresql":
        op.create_foreign_key(
            "fk_wholesale_receivings_shipment_id",
            "wholesale_receivings",
            "wholesale_shipments",
            ["shipment_id"],
            ["id"],
            ondelete="SET NULL",
        )

    op.create_index(
        "ix_wholesale_receivings_branch_gate_date",
        "wholesale_receivings",
        ["branch_id", "gate", "received_date"],
    )

    op.create_table(
        "wholesale_receiving_voucher_allocations",
        sa.Column("id", sa.String(length=36), primary_key=True),
        sa.Column("branch_id", sa.String(length=36), sa.ForeignKey("branches.id"), nullable=True),
        sa.Column(
            "receiving_item_id",
            sa.String(length=36),
            sa.ForeignKey("wholesale_receiving_items.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "voucher_id",
            sa.String(length=36),
            sa.ForeignKey("wholesale_supplier_vouchers.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "voucher_line_id",
            sa.String(length=36),
            sa.ForeignKey("wholesale_supplier_voucher_lines.id", ondelete="CASCADE"),
            nullable=True,
        ),
        sa.Column("stock_code", sa.String(length=100), nullable=False),
        sa.Column("quantity_pairs", sa.Integer(), nullable=False),
        sa.Column("color_breakdown", sa.String(length=1000), nullable=False, server_default=""),
        sa.Column("is_manual", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("created_at", sa.DateTime(), server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(), server_default=sa.func.now()),
    )
    op.create_index("ix_wrva_branch_stock", "wholesale_receiving_voucher_allocations", ["branch_id", "stock_code"])
    op.create_index("ix_wrva_receiving_item", "wholesale_receiving_voucher_allocations", ["receiving_item_id"])
    op.create_index("ix_wrva_voucher", "wholesale_receiving_voucher_allocations", ["voucher_id"])
    op.create_index("ix_wrva_voucher_line", "wholesale_receiving_voucher_allocations", ["voucher_line_id"])

    op.add_column(
        "wholesale_stock_transfers",
        sa.Column("source_kind", sa.String(length=16), nullable=False, server_default="warehouse"),
    )
    bind.execute(
        sa.text(
            "UPDATE wholesale_stock_transfers SET source_kind = 'gate' WHERE voucher_id IS NOT NULL"
        )
    )

    # Backfill opened items on legacy voucher-linked receivings into ReceivingVoucherAllocation.
    rows = bind.execute(
        sa.text(
            """
            SELECT
                ri.id AS item_id,
                r.branch_id AS branch_id,
                sv.id AS voucher_id,
                ri.stock_code AS stock_code,
                ri.qty_pairs AS qty_pairs,
                ri.color_qty AS color_qty
            FROM wholesale_receiving_items ri
            JOIN wholesale_receiving_packages rp ON rp.id = ri.package_id
            JOIN wholesale_receivings r ON r.id = rp.receiving_id
            JOIN wholesale_supplier_vouchers sv
              ON sv.voucher_no = r.voucher_no
             AND ((sv.branch_id IS NULL AND r.branch_id IS NULL) OR sv.branch_id = r.branch_id)
            WHERE rp.opened IS TRUE
              AND r.voucher_no IS NOT NULL
              AND r.voucher_no <> ''
              AND ri.qty_pairs > 0
            """
        )
    ).fetchall()

    for row in rows:
        vl = bind.execute(
            sa.text(
                """
                SELECT id FROM wholesale_supplier_voucher_lines
                WHERE voucher_id = :voucher_id
                  AND LOWER(TRIM(stock_code)) = LOWER(TRIM(:stock_code))
                LIMIT 1
                """
            ),
            {"voucher_id": row.voucher_id, "stock_code": row.stock_code},
        ).fetchone()
        bind.execute(
            sa.text(
                """
                INSERT INTO wholesale_receiving_voucher_allocations (
                    id, branch_id, receiving_item_id, voucher_id, voucher_line_id,
                    stock_code, quantity_pairs, color_breakdown, is_manual
                ) VALUES (
                    :id, :branch_id, :receiving_item_id, :voucher_id, :voucher_line_id,
                    :stock_code, :quantity_pairs, :color_breakdown, FALSE
                )
                """
            ),
            {
                "id": str(uuid.uuid4()),
                "branch_id": row.branch_id,
                "receiving_item_id": row.item_id,
                "voucher_id": row.voucher_id,
                "voucher_line_id": vl.id if vl is not None else None,
                "stock_code": row.stock_code,
                "quantity_pairs": int(row.qty_pairs),
                "color_breakdown": row.color_qty or "",
            },
        )


def downgrade() -> None:
    bind = op.get_bind()
    op.drop_column("wholesale_stock_transfers", "source_kind")
    op.drop_index("ix_wrva_voucher_line", table_name="wholesale_receiving_voucher_allocations")
    op.drop_index("ix_wrva_voucher", table_name="wholesale_receiving_voucher_allocations")
    op.drop_index("ix_wrva_receiving_item", table_name="wholesale_receiving_voucher_allocations")
    op.drop_index("ix_wrva_branch_stock", table_name="wholesale_receiving_voucher_allocations")
    op.drop_table("wholesale_receiving_voucher_allocations")
    op.drop_index("ix_wholesale_receivings_branch_gate_date", table_name="wholesale_receivings")

    if bind.dialect.name == "postgresql":
        op.drop_constraint("fk_wholesale_receivings_shipment_id", "wholesale_receivings", type_="foreignkey")
        op.create_foreign_key(
            "wholesale_receivings_shipment_id_fkey",
            "wholesale_receivings",
            "wholesale_shipments",
            ["shipment_id"],
            ["id"],
            ondelete="RESTRICT",
        )
