"""Add explicit role flags (is_route_place, is_receiving_gate) to wholesale_places."""

from alembic import op
import sqlalchemy as sa


revision = "20261126_place_roles"
down_revision = "20261125_mov_src_color"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "wholesale_places",
        sa.Column("is_route_place", sa.Boolean(), nullable=False, server_default=sa.text("true")),
    )
    op.add_column(
        "wholesale_places",
        sa.Column("is_receiving_gate", sa.Boolean(), nullable=False, server_default=sa.text("false")),
    )


def downgrade() -> None:
    op.drop_column("wholesale_places", "is_receiving_gate")
    op.drop_column("wholesale_places", "is_route_place")
