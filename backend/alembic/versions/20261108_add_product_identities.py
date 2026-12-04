"""link catalog products without rewriting business history

Revision ID: 20261108_product_identities
Revises: 20261105_display_stock_codes
Create Date: 2026-11-08
"""

from typing import Sequence, Union
import uuid

from alembic import op
import sqlalchemy as sa


revision: str = "20261108_product_identities"
down_revision: Union[str, Sequence[str], None] = "20261105_display_stock_codes"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if "wholesale_product_identities" not in inspector.get_table_names():
        op.create_table(
            "wholesale_product_identities",
            sa.Column("id", sa.String(length=36), nullable=False),
            sa.Column("canonical_product_id", sa.String(length=36), nullable=True),
            sa.Column("created_at", sa.DateTime(), nullable=True, server_default=sa.text("CURRENT_TIMESTAMP")),
            sa.Column("updated_at", sa.DateTime(), nullable=True, server_default=sa.text("CURRENT_TIMESTAMP")),
            sa.ForeignKeyConstraint(["canonical_product_id"], ["wholesale_products.id"], ondelete="RESTRICT"),
            sa.PrimaryKeyConstraint("id"),
        )
    identity_indexes = {
        index["name"] for index in sa.inspect(bind).get_indexes("wholesale_product_identities")
    }
    if "ix_wholesale_product_identities_canonical_product_id" not in identity_indexes:
        op.create_index(
            "ix_wholesale_product_identities_canonical_product_id",
            "wholesale_product_identities", ["canonical_product_id"],
        )

    product_columns = {column["name"] for column in sa.inspect(bind).get_columns("wholesale_products")}
    product_foreign_keys = {
        foreign_key.get("name")
        for foreign_key in sa.inspect(bind).get_foreign_keys("wholesale_products")
    }
    product_indexes = {index["name"] for index in sa.inspect(bind).get_indexes("wholesale_products")}
    # SQLite requires a table rebuild to append the foreign key.  This also resumes
    # after a run which created the column before it reached create_foreign_key.
    with op.batch_alter_table("wholesale_products", recreate="auto") as batch_op:
        if "identity_id" not in product_columns:
            batch_op.add_column(sa.Column("identity_id", sa.String(length=36), nullable=True))
        if "fk_wholesale_products_identity_id" not in product_foreign_keys:
            batch_op.create_foreign_key(
                "fk_wholesale_products_identity_id", "wholesale_product_identities",
                ["identity_id"], ["id"], ondelete="RESTRICT",
            )
        if "ix_wholesale_products_identity_id" not in product_indexes:
            batch_op.create_index("ix_wholesale_products_identity_id", ["identity_id"])

    products = bind.execute(sa.text("SELECT id FROM wholesale_products WHERE identity_id IS NULL")).fetchall()
    for (product_id,) in products:
        identity_id = str(uuid.uuid4())
        bind.execute(
            sa.text("INSERT INTO wholesale_product_identities (id, canonical_product_id) VALUES (:id, :product_id)"),
            {"id": identity_id, "product_id": product_id},
        )
        bind.execute(
            sa.text("UPDATE wholesale_products SET identity_id = :identity_id WHERE id = :product_id"),
            {"identity_id": identity_id, "product_id": product_id},
        )


def downgrade() -> None:
    op.drop_index("ix_wholesale_products_identity_id", table_name="wholesale_products")
    op.drop_constraint("fk_wholesale_products_identity_id", "wholesale_products", type_="foreignkey")
    op.drop_column("wholesale_products", "identity_id")
    op.drop_index("ix_wholesale_product_identities_canonical_product_id", table_name="wholesale_product_identities")
    op.drop_table("wholesale_product_identities")
