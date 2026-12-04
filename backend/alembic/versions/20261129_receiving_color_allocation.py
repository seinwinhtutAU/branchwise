"""Recalculate automatic receiving allocations with color-specific matching.

Revision ID: 20261129_color_allocation
Revises: 20261128_standalone_receiving
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.orm import Session

revision = "20261129_color_allocation"
down_revision = "20261128_standalone_receiving"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Recompute derived rows per branch, preserving manual overrides. Using the
    # existing transaction keeps the data repair atomic with this migration.
    from app.wholesale.services.receiving_allocations import reconcile_receiving_allocations

    connection = op.get_bind()
    branches = connection.execute(sa.text("SELECT DISTINCT branch_id FROM wholesale_receivings")).scalars().all()
    session = Session(bind=connection)
    try:
        for branch_id in branches:
            reconcile_receiving_allocations(session, branch_id, exact_branch=True)
        session.flush()
        session.commit()
    finally:
        session.close()


def downgrade() -> None:
    # The prior allocations were derived; switching to older application code
    # will recalculate them according to its own rules on the next edit.
    pass
