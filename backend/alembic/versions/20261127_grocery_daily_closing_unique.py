"""Add unique constraint on grocery_daily_closings(branch_id, closing_date)."""

from alembic import op

revision = "20261127_grocery_closing_uq"
down_revision = "20261126_wholesale_audit_idx"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name != "postgresql":
        return

    # Deduplicate any pre-existing concurrent closing rows before enforcing uniqueness.
    op.execute(
        """
        DELETE FROM grocery.grocery_daily_closings a
        USING grocery.grocery_daily_closings b
        WHERE a.branch_id = b.branch_id
          AND a.closing_date = b.closing_date
          AND a.id < b.id;
        """
    )
    op.execute(
        """
        DO $$ BEGIN
            ALTER TABLE grocery.grocery_daily_closings
                ADD CONSTRAINT uq_grocery_daily_closing_branch_date
                UNIQUE (branch_id, closing_date);
        EXCEPTION
            WHEN duplicate_object THEN NULL;
        END $$;
        """
    )


def downgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name != "postgresql":
        return
    op.execute(
        """
        ALTER TABLE grocery.grocery_daily_closings
            DROP CONSTRAINT IF EXISTS uq_grocery_daily_closing_branch_date;
        """
    )
