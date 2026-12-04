"""add voucher_id to receiving costs and make receiving_id nullable

Revision ID: 20261105_voucher_costs
Revises: 20261105_wholesale_image
Create Date: 2026-11-05

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = '20261105_voucher_costs'
down_revision: Union[str, Sequence[str], None] = '20261105_wholesale_image'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    columns = {column['name'] for column in inspector.get_columns('wholesale_receiving_costs')}
    foreign_keys = {foreign_key.get('name') for foreign_key in inspector.get_foreign_keys('wholesale_receiving_costs')}
    indexes = {index['name'] for index in inspector.get_indexes('wholesale_receiving_costs')}

    # SQLite needs a table-rebuild for both the FK and nullable-column change.
    # This also resumes safely if a prior run added voucher_id before failing on
    # create_foreign_key.
    with op.batch_alter_table('wholesale_receiving_costs', recreate='auto') as batch_op:
        if 'voucher_id' not in columns:
            batch_op.add_column(sa.Column('voucher_id', sa.String(length=36), nullable=True))
        if 'fk_wholesale_receiving_costs_voucher_id' not in foreign_keys:
            batch_op.create_foreign_key(
                'fk_wholesale_receiving_costs_voucher_id',
                'wholesale_supplier_vouchers',
                ['voucher_id'], ['id'], ondelete='CASCADE',
            )
        if 'ix_wholesale_receiving_costs_voucher_id' not in indexes:
            batch_op.create_index('ix_wholesale_receiving_costs_voucher_id', ['voucher_id'])
        batch_op.alter_column(
            'receiving_id', existing_type=sa.String(length=36), nullable=True,
        )

    # 3. Backfill voucher_id for existing costs using receiving's voucher_no
    op.execute(
        """
        UPDATE wholesale_receiving_costs AS c
        SET voucher_id = v.id
        FROM wholesale_receivings AS r
        JOIN wholesale_supplier_vouchers AS v ON v.voucher_no = r.voucher_no
        WHERE c.receiving_id = r.id AND c.voucher_id IS NULL
        """
    )


def downgrade() -> None:
    op.drop_index('ix_wholesale_receiving_costs_voucher_id', table_name='wholesale_receiving_costs')
    op.drop_constraint('fk_wholesale_receiving_costs_voucher_id', 'wholesale_receiving_costs', type_='foreignkey')
    op.drop_column('wholesale_receiving_costs', 'voucher_id')
    op.alter_column(
        'wholesale_receiving_costs',
        'receiving_id',
        existing_type=sa.String(length=36),
        nullable=False,
    )
