import os

from sqlalchemy import Engine, text
from app.db.base import Base


def drop_pg_test_schema(engine: Engine) -> None:
    """Drop and recreate test schemas safely without triggering SQLAlchemy FK-cycle errors."""
    # This helper destroys both schemas. Require a local, explicitly named test database
    # and a second, matching confirmation before executing any destructive statement.
    name = engine.url.database or ""
    hosts = [host for host in (engine.url.host, engine.url.query.get("host")) if host is not None]
    local_host = bool(hosts) and all(
        isinstance(host, str)
        and (host in ("localhost", "127.0.0.1", "::1") or host.startswith("/"))
        for host in hosts
    )
    if (
        not name.endswith("_test")
        or os.environ.get("BRANCHWISE_TEST_DATABASE_CONFIRM") != name
        or not local_host
        or bool(set(engine.url.query) - {"host", "port"})
    ):
        raise RuntimeError(
            "Refusing to reset PostgreSQL schemas: use a local database ending in "
            "_test and set BRANCHWISE_TEST_DATABASE_CONFIRM to its exact name."
        )
    with engine.begin() as conn:
        conn.execute(text("DROP SCHEMA IF EXISTS grocery CASCADE"))
        conn.execute(text("DROP SCHEMA IF EXISTS public CASCADE"))
        conn.execute(text("CREATE SCHEMA public"))
        conn.execute(text("CREATE SCHEMA grocery"))


def prepare_pg_test_schema(engine: Engine) -> None:
    """Create schema, tables, and PostgreSQL GENERATED ALWAYS columns for test suites."""
    import app.models  # noqa: F401
    import app.grocery.models  # noqa: F401

    drop_pg_test_schema(engine)
    Base.metadata.create_all(engine)
    with engine.begin() as conn:
        conn.execute(
            text(
                """
                ALTER TABLE grocery.grocery_purchases
                    DROP COLUMN IF EXISTS total_units_in,
                    DROP COLUMN IF EXISTS goods_amount,
                    DROP COLUMN IF EXISTS total_landed_cost,
                    DROP COLUMN IF EXISTS cost_per_piece;
                ALTER TABLE grocery.grocery_purchases
                    ADD COLUMN total_units_in INT GENERATED ALWAYS AS (
                        (boxes_qty * units_per_box_snapshot) + pieces_qty
                    ) STORED,
                    ADD COLUMN goods_amount NUMERIC(12, 2) GENERATED ALWAYS AS (
                        (boxes_qty * price_per_box) +
                        (pieces_qty * COALESCE(price_per_piece, (price_per_box / units_per_box_snapshot)))
                    ) STORED,
                    ADD COLUMN total_landed_cost NUMERIC(12, 2) GENERATED ALWAYS AS (
                        ((boxes_qty * price_per_box) +
                         (pieces_qty * COALESCE(price_per_piece, (price_per_box / units_per_box_snapshot)))) + freight_total
                    ) STORED,
                    ADD COLUMN cost_per_piece NUMERIC(12, 4) GENERATED ALWAYS AS (
                        (((boxes_qty * price_per_box) +
                          (pieces_qty * COALESCE(price_per_piece, (price_per_box / units_per_box_snapshot)))) + freight_total) /
                        NULLIF((boxes_qty * units_per_box_snapshot) + pieces_qty, 0)
                    ) STORED;
                """
            )
        )
        conn.execute(
            text(
                """
                ALTER TABLE grocery.grocery_sales
                    DROP COLUMN IF EXISTS deducted_units,
                    DROP COLUMN IF EXISTS total_amount,
                    DROP COLUMN IF EXISTS debt_amount,
                    DROP COLUMN IF EXISTS cost_amount,
                    DROP COLUMN IF EXISTS profit;
                ALTER TABLE grocery.grocery_sales
                    ADD COLUMN deducted_units INT GENERATED ALWAYS AS (
                        (boxes_sold * units_per_box_snapshot) + pieces_sold
                    ) STORED,
                    ADD COLUMN total_amount NUMERIC(12, 2) GENERATED ALWAYS AS (
                        GREATEST(0, (boxes_sold * price_per_box) + (pieces_sold * price_per_piece) - COALESCE(discount_amount, 0))
                    ) STORED,
                    ADD COLUMN debt_amount NUMERIC(12, 2) GENERATED ALWAYS AS (
                        GREATEST(0, GREATEST(0, (boxes_sold * price_per_box) + (pieces_sold * price_per_piece) - COALESCE(discount_amount, 0)) - paid_amount)
                    ) STORED,
                    ADD COLUMN cost_amount NUMERIC(12, 2) GENERATED ALWAYS AS (
                        ((boxes_sold * units_per_box_snapshot) + pieces_sold) * cost_per_piece_snapshot
                    ) STORED,
                    ADD COLUMN profit NUMERIC(12, 2) GENERATED ALWAYS AS (
                        GREATEST(0, (boxes_sold * price_per_box) + (pieces_sold * price_per_piece) - COALESCE(discount_amount, 0)) -
                        (((boxes_sold * units_per_box_snapshot) + pieces_sold) * cost_per_piece_snapshot)
                    ) STORED;
                """
            )
        )
