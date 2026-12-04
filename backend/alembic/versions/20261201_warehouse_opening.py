"""Add isolated warehouse opening inventory batches."""
from alembic import op
import sqlalchemy as sa
revision = "20261201_warehouse_opening"
down_revision = "20261201_grocery_void_archive"
branch_labels = None
depends_on = None

def upgrade():
    op.create_table("wholesale_opening_inventory_batches",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("branch_id", sa.String(36), nullable=True),
        sa.Column("location", sa.String(255), nullable=False),
        sa.Column("filename", sa.String(255), nullable=False),
        sa.Column("fingerprint", sa.String(64), nullable=False),
        sa.Column("file_hash", sa.String(64), nullable=False),
        sa.Column("opening_on", sa.Date(), nullable=False),
        sa.Column("recorded_by", sa.String(36), nullable=False),
        sa.Column("rows", sa.JSON(), nullable=False),
        sa.Column("created_at", sa.DateTime(), server_default=sa.func.now()),
        sa.UniqueConstraint("location", name="uq_opening_inventory_location"),
        sa.UniqueConstraint("fingerprint", name="uq_opening_inventory_fingerprint"))
    op.create_index("ix_wholesale_opening_inventory_batches_branch_id", "wholesale_opening_inventory_batches", ["branch_id"])

def downgrade():
    op.drop_table("wholesale_opening_inventory_batches")
