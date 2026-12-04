"""Add Grocery idempotency keys table for duplicate-submission protection.

Revision ID: 20261202_grocery_idempotency
Revises: 20261202_grocery_inventory_version
"""
from alembic import op
import sqlalchemy as sa

revision = "20261202_grocery_idempotency"
down_revision = "20261202_grocery_inventory_version"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name != "postgresql":
        return
    insp = sa.inspect(bind)
    if not insp.has_table("grocery_idempotency_keys", schema="grocery"):
        op.create_table(
            "grocery_idempotency_keys",
            sa.Column("id", sa.BigInteger(), primary_key=True, autoincrement=True),
            sa.Column("branch_id", sa.String(length=36), sa.ForeignKey("branches.id"), nullable=False),
            sa.Column("user_id", sa.String(length=36), nullable=False),
            sa.Column("endpoint", sa.String(length=120), nullable=False),
            sa.Column("idempotency_key", sa.String(length=100), nullable=False),
            sa.Column("request_hash", sa.String(length=64), nullable=False),
            sa.Column("status", sa.String(length=20), nullable=False, server_default="in_progress"),
            sa.Column("response_status", sa.Integer(), nullable=True),
            sa.Column("response_body", sa.JSON(), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), server_default=func_now_default()),
            sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
            sa.UniqueConstraint(
                "branch_id",
                "user_id",
                "endpoint",
                "idempotency_key",
                name="uq_grocery_idempotency_scope",
            ),
            schema="grocery",
        )
        op.create_index(
            "ix_grocery_idempotency_expires_at",
            "grocery_idempotency_keys",
            ["expires_at"],
            schema="grocery",
        )


def func_now_default():
    return sa.text("NOW()")


def downgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name != "postgresql":
        return
    insp = sa.inspect(bind)
    if insp.has_table("grocery_idempotency_keys", schema="grocery"):
        op.drop_index("ix_grocery_idempotency_expires_at", table_name="grocery_idempotency_keys", schema="grocery")
        op.drop_table("grocery_idempotency_keys", schema="grocery")
