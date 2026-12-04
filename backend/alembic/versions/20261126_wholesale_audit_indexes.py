"""Add wholesale audit performance indexes across receivings, payments, costs, and line tables."""

from alembic import op

revision = "20261126_wholesale_audit_idx"
down_revision = "20261126_wholesale_dispatch"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_index("ix_wholesale_receivings_stop_id", "wholesale_receivings", ["stop_id"], if_not_exists=True)
    op.create_index(
        "ix_wholesale_payments_branch_direction_paid_on",
        "wholesale_payments",
        ["branch_id", "direction", "paid_on"],
        if_not_exists=True,
    )
    op.create_index("ix_wholesale_receiving_costs_cost_date", "wholesale_receiving_costs", ["cost_date"], if_not_exists=True)
    op.create_index("ix_wholesale_order_lines_stock_code", "wholesale_customer_order_lines", ["stock_code"], if_not_exists=True)
    op.create_index("ix_wholesale_voucher_lines_stock_code", "wholesale_supplier_voucher_lines", ["stock_code"], if_not_exists=True)
    op.create_index("ix_wholesale_receiving_items_stock_code", "wholesale_receiving_items", ["stock_code"], if_not_exists=True)
    op.create_index("ix_wholesale_transfer_lines_stock_code", "wholesale_stock_transfer_lines", ["stock_code"], if_not_exists=True)
    op.create_index(
        "ix_wholesale_receiving_packages_receiving_opened",
        "wholesale_receiving_packages",
        ["receiving_id", "opened"],
        if_not_exists=True,
    )
    op.create_index("ix_wholesale_customer_orders_branch_updated_at", "wholesale_customer_orders", ["branch_id", "updated_at"], if_not_exists=True)
    op.create_index("ix_wholesale_supplier_vouchers_branch_updated_at", "wholesale_supplier_vouchers", ["branch_id", "updated_at"], if_not_exists=True)
    op.create_index("ix_wholesale_receivings_branch_updated_at", "wholesale_receivings", ["branch_id", "updated_at"], if_not_exists=True)
    op.create_index("ix_wholesale_shipments_branch_updated_at", "wholesale_shipments", ["branch_id", "updated_at"], if_not_exists=True)
    op.create_index("ix_wholesale_stock_transfers_branch_updated_at", "wholesale_stock_transfers", ["branch_id", "updated_at"], if_not_exists=True)


def downgrade() -> None:
    op.drop_index("ix_wholesale_stock_transfers_branch_updated_at", table_name="wholesale_stock_transfers", if_exists=True)
    op.drop_index("ix_wholesale_shipments_branch_updated_at", table_name="wholesale_shipments", if_exists=True)
    op.drop_index("ix_wholesale_receivings_branch_updated_at", table_name="wholesale_receivings", if_exists=True)
    op.drop_index("ix_wholesale_supplier_vouchers_branch_updated_at", table_name="wholesale_supplier_vouchers", if_exists=True)
    op.drop_index("ix_wholesale_customer_orders_branch_updated_at", table_name="wholesale_customer_orders", if_exists=True)
    op.drop_index("ix_wholesale_receiving_packages_receiving_opened", table_name="wholesale_receiving_packages", if_exists=True)
    op.drop_index("ix_wholesale_transfer_lines_stock_code", table_name="wholesale_stock_transfer_lines", if_exists=True)
    op.drop_index("ix_wholesale_receiving_items_stock_code", table_name="wholesale_receiving_items", if_exists=True)
    op.drop_index("ix_wholesale_voucher_lines_stock_code", table_name="wholesale_supplier_voucher_lines", if_exists=True)
    op.drop_index("ix_wholesale_order_lines_stock_code", table_name="wholesale_customer_order_lines", if_exists=True)
    op.drop_index("ix_wholesale_receiving_costs_cost_date", table_name="wholesale_receiving_costs", if_exists=True)
    op.drop_index("ix_wholesale_payments_branch_direction_paid_on", table_name="wholesale_payments", if_exists=True)
    op.drop_index("ix_wholesale_receivings_stop_id", table_name="wholesale_receivings", if_exists=True)
