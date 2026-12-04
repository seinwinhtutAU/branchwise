"""Warehouse selling idempotency receipts."""
from alembic import op
import sqlalchemy as sa
revision = "20261201_warehouse_selling"
down_revision = "20261201_warehouse_opening"
branch_labels = None
depends_on = None

def upgrade():
    op.create_table("wholesale_warehouse_sales",
        sa.Column("id",sa.String(36),primary_key=True),
        sa.Column("branch_id",sa.String(36),nullable=True),
        sa.Column("recorded_by",sa.String(36),nullable=False),
        sa.Column("payload_hash",sa.String(64),nullable=False),
        sa.Column("selling_type",sa.String(20),nullable=False),
        sa.Column("order_id",sa.String(36),sa.ForeignKey("wholesale_customer_orders.id",ondelete="RESTRICT"),nullable=True),
        sa.Column("result",sa.JSON(),nullable=False),
        sa.Column("created_at",sa.DateTime(),server_default=sa.func.now()))
    op.create_index("ix_wholesale_warehouse_sales_branch_id","wholesale_warehouse_sales",["branch_id"])

def downgrade():
    op.drop_table("wholesale_warehouse_sales")
