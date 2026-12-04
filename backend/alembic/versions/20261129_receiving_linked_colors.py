"""Recalculate voucher-linked automatic allocations by color.

Revision ID: 20261129_color_linked
Revises: 20261129_color_allocation
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.orm import Session

revision = "20261129_color_linked"
down_revision = "20261129_color_allocation"
branch_labels = None
depends_on = None


def upgrade() -> None:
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
    pass
