"""merge voucher_photos and warehouse_selling

Revision ID: 29a711d08565
Revises: 20261201_voucher_photos, 20261201_warehouse_selling
Create Date: 2026-12-01 17:56:14.053913

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = '29a711d08565'
down_revision: Union[str, Sequence[str], None] = ('20261201_voucher_photos', '20261201_warehouse_selling')
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    pass


def downgrade() -> None:
    """Downgrade schema."""
    pass
