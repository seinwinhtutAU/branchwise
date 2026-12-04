"""Add stable Grocery order headers without guessing ambiguous legacy groups.

Revision ID: 20261130_grocery_order_identity
Revises: 20261129_same_gate
"""

from alembic import op
import sqlalchemy as sa

revision = "20261130_grocery_order_identity"
down_revision = "20261129_same_gate"
branch_labels = None
depends_on = None


def upgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return

    for kind in ("purchase", "sale"):
        table = f"grocery_{kind}_orders"
        if not sa.inspect(op.get_bind()).has_table(table, schema="grocery"):
            op.create_table(
            table,
            sa.Column("id", sa.BigInteger(), sa.Identity(), primary_key=True),
            sa.Column("branch_id", sa.String(36), sa.ForeignKey("branches.id"), nullable=False),
            sa.Column("order_no", sa.String(50), nullable=False),
            sa.Column("order_date", sa.Date(), nullable=False),
            *(
                [sa.Column("supplier_id", sa.Integer(), sa.ForeignKey("grocery.grocery_suppliers.id"), nullable=True)]
                if kind == "purchase" else [sa.Column("customer_name", sa.String(255), nullable=True), sa.Column("payment_method", sa.String(50), nullable=True)]
            ),
            sa.Column("status", sa.String(20), nullable=False, server_default="active"),
            sa.Column("version", sa.Integer(), nullable=False, server_default="1"),
            sa.Column("origin", sa.String(20), nullable=False),
            sa.Column("created_by", sa.String(36), nullable=True),
            sa.Column("updated_by", sa.String(36), nullable=True),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
            sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
            sa.UniqueConstraint("branch_id", "order_no", name=f"uq_{table}_branch_no"),
            sa.UniqueConstraint("id", "branch_id", name=f"uq_{table}_id_branch"),
            sa.CheckConstraint("length(trim(order_no)) > 0", name=f"ck_{table}_order_no"),
            sa.CheckConstraint("version > 0", name=f"ck_{table}_version"),
            sa.CheckConstraint("origin IN ('legacy', 'new')", name=f"ck_{table}_origin"),
            schema="grocery",
            )
        line_table = "grocery_purchases" if kind == "purchase" else "grocery_sales"
        if "order_id" not in {col["name"] for col in sa.inspect(op.get_bind()).get_columns(line_table, schema="grocery")}:
            op.add_column(line_table, sa.Column("order_id", sa.BigInteger(), nullable=True), schema="grocery")
        fk_name = f"fk_{line_table}_order_branch"
        if fk_name not in {fk["name"] for fk in sa.inspect(op.get_bind()).get_foreign_keys(line_table, schema="grocery")}:
            op.create_foreign_key(
                fk_name, line_table, table,
                ["order_id", "branch_id"], ["id", "branch_id"],
                source_schema="grocery", referent_schema="grocery",
            )
        index_name = f"ix_{line_table}_order_id"
        if index_name not in {index["name"] for index in sa.inspect(op.get_bind()).get_indexes(line_table, schema="grocery")}:
            op.create_index(index_name, line_table, ["order_id"], schema="grocery")

    # A single numbered row in a branch has an unambiguous mapping. Multi-row and
    # unnumbered legacy records stay unlinked and read-only for manual review.
    for kind, line_table, no_column, date_column in (
        ("purchase", "grocery_purchases", "purchase_order_no", "purchase_date"),
        ("sale", "grocery_sales", "sale_order_no", "sale_date"),
    ):
        header = f"grocery_{kind}_orders"
        extra_columns = "supplier_id" if kind == "purchase" else "customer_name, payment_method"
        extra_values = "p.supplier_id" if kind == "purchase" else "p.customer_name, p.payment_method"
        op.execute(sa.text(f"""
            INSERT INTO grocery.{header}
                (branch_id, order_no, order_date, origin, created_at, updated_at, {extra_columns})
            SELECT p.branch_id, p.{no_column}, p.{date_column}, 'legacy', p.created_at, p.created_at, {extra_values}
            FROM grocery.{line_table} p
            JOIN (
                SELECT branch_id, {no_column} AS order_no
                FROM grocery.{line_table}
                WHERE {no_column} IS NOT NULL AND length(trim({no_column})) > 0
                GROUP BY branch_id, {no_column}
                HAVING count(*) = 1
            ) only_row ON only_row.branch_id = p.branch_id AND only_row.order_no = p.{no_column}
            ON CONFLICT (branch_id, order_no) DO NOTHING
        """))
        op.execute(sa.text(f"""
            UPDATE grocery.{line_table} p
            SET order_id = header.id
            FROM grocery.{header} header
            WHERE p.branch_id = header.branch_id AND p.{no_column} = header.order_no
              AND p.order_id IS NULL AND header.origin = 'legacy'
              AND 1 = (
                  SELECT count(*) FROM grocery.{line_table} other
                  WHERE other.branch_id = p.branch_id AND other.{no_column} = p.{no_column}
              )
        """))


def downgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name != "postgresql":
        return
    for kind in ("purchase", "sale"):
        table = f"grocery_{kind}_orders"
        changed = bind.execute(sa.text(
            f"SELECT count(*) FROM grocery.{table} WHERE origin <> 'legacy' OR version <> 1 OR status <> 'active'"
        )).scalar_one()
        if changed:
            raise RuntimeError("Cannot downgrade Grocery order identities after new or changed orders exist.")
    for kind, line_table in (("purchase", "grocery_purchases"), ("sale", "grocery_sales")):
        op.drop_constraint(f"fk_{line_table}_order_branch", line_table, schema="grocery", type_="foreignkey")
        op.drop_index(f"ix_{line_table}_order_id", table_name=line_table, schema="grocery")
        op.drop_column(line_table, "order_id", schema="grocery")
        op.drop_table(f"grocery_{kind}_orders", schema="grocery")
