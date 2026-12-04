"""Add independent supplier voucher photo references."""

from alembic import op
import sqlalchemy as sa

revision = "20261201_voucher_photos"
down_revision = "20261201_grocery_void_archive"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    cols = {c["name"] for c in sa.inspect(bind).get_columns("wholesale_supplier_vouchers")}
    if "photo_urls" not in cols:
        op.add_column(
            "wholesale_supplier_vouchers",
            sa.Column("photo_urls", sa.JSON(), nullable=False, server_default="[]"),
        )


def downgrade() -> None:
    bind = op.get_bind()
    cols = {c["name"] for c in sa.inspect(bind).get_columns("wholesale_supplier_vouchers")}
    if "photo_urls" in cols:
        op.drop_column("wholesale_supplier_vouchers", "photo_urls")
