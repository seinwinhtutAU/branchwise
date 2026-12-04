import importlib.util
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from pathlib import Path
from threading import Barrier

import pytest
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.grocery.order_identity import reserve_order_identity
from app.grocery.models import GroceryPurchase, GrocerySale
from app.grocery.router import _run_purchase_batch, _run_sale_batch
from app.grocery.schemas import PurchaseBatchCreate, SaleBatchCreate
from app.grocery.router import DEFAULT_GROCERY_BRANCH_ID


def _migration():
    path = Path(__file__).parents[2] / "alembic/versions/20261130_grocery_order_identity.py"
    spec = importlib.util.spec_from_file_location("grocery_order_identity_migration", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_order_identity_migration_preserves_rows_and_leaves_ambiguous_orders_unlinked(
    client, db_session, make_product, make_supplier,
):
    if db_session.bind.dialect.name != "postgresql":
        pytest.skip("PostgreSQL migration requires an isolated PostgreSQL test database")
    supplier = make_supplier("Migration supplier")
    products = [make_product("Migration A"), make_product("Migration B")]
    for number, items in (("P-SINGLE", products[:1]), ("P-MULTI", products)):
        response = client.post("/api/grocery/purchases/batch", json={
            "branch_id": DEFAULT_GROCERY_BRANCH_ID, "supplier_id": supplier.id,
            "purchase_date": "2026-11-27", "purchase_order_no": number,
            "items": [{"product_id": p.id, "pieces_qty": 1, "price_per_piece": 100} for p in items],
        })
        assert response.status_code == 200
    for number, items in (("S-SINGLE", products[:1]), ("S-MULTI", products)):
        response = client.post("/api/grocery/sales/batch", json={
            "branch_id": DEFAULT_GROCERY_BRANCH_ID, "sale_date": "2026-11-27", "sale_order_no": number,
            "items": [{"product_id": p.id, "pieces_sold": 1, "price_per_piece": 200} for p in items],
        })
        assert response.status_code == 200
    no_purchase = client.post("/api/grocery/purchases", json={
        "branch_id": DEFAULT_GROCERY_BRANCH_ID, "supplier_id": supplier.id,
        "product_id": products[0].id, "purchase_date": "2026-11-27", "pieces_qty": 1, "price_per_piece": 100,
    })
    assert no_purchase.status_code == 200
    no_sale = client.post("/api/grocery/sales", json={
        "branch_id": DEFAULT_GROCERY_BRANCH_ID, "product_id": products[0].id,
        "sale_date": "2026-11-27", "pieces_sold": 1, "price_per_piece": 200,
    })
    assert no_sale.status_code == 200
    purchase_with_photo = db_session.get(GroceryPurchase, no_purchase.json()["purchase_id"])
    purchase_with_photo.image_url = "/test/purchase.png"
    purchase_with_photo.image_urls = ["/test/purchase.png", "/test/purchase-2.png"]
    sale_with_photo = db_session.get(GrocerySale, no_sale.json()["sale_id"])
    sale_with_photo.image_url = "/test/sale.png"
    sale_with_photo.image_urls = ["/test/sale.png", "/test/sale-2.png"]
    db_session.flush()
    connection = db_session.connection()
    connection.execute(text("UPDATE grocery.grocery_purchases SET purchase_order_no = NULL, order_id = NULL WHERE id = :id"), {"id": no_purchase.json()["purchase_id"]})
    connection.execute(text("UPDATE grocery.grocery_sales SET sale_order_no = NULL, order_id = NULL WHERE id = :id"), {"id": no_sale.json()["sale_id"]})
    migration = _migration()
    # Fixtures start from current metadata; return to the pre-migration schema
    # after seeding so this test exercises an actual upgrade on legacy rows.
    with Operations.context(MigrationContext.configure(connection)):
        connection.execute(text("UPDATE grocery.grocery_purchase_orders SET origin = 'legacy'"))
        connection.execute(text("UPDATE grocery.grocery_sale_orders SET origin = 'legacy'"))
        migration.downgrade()
    before_purchase = connection.execute(text("SELECT id, total_units_in, total_landed_cost, image_url, image_urls FROM grocery.grocery_purchases ORDER BY id")).all()
    before_sale = connection.execute(text("SELECT id, deducted_units, total_amount, cost_per_piece_snapshot, image_url, image_urls FROM grocery.grocery_sales ORDER BY id")).all()
    before_stock = connection.execute(text("SELECT branch_id, product_id, total_units, avg_cost_per_piece FROM grocery.grocery_inventory ORDER BY product_id")).all()
    before_movements = connection.execute(text("SELECT id, branch_id, product_id, ref_type, ref_id, qty_change, balance_after FROM grocery.grocery_stock_movements ORDER BY id")).all()
    with Operations.context(MigrationContext.configure(connection)):
        migration.upgrade()
        migration.upgrade()  # CI may already have created the current metadata tables.
        purchase_rows = connection.execute(text("SELECT purchase_order_no, order_id FROM grocery.grocery_purchases ORDER BY id")).all()
        sale_rows = connection.execute(text("SELECT sale_order_no, order_id FROM grocery.grocery_sales ORDER BY id")).all()
        assert all(order_id is not None for number, order_id in purchase_rows if number == "P-SINGLE")
        assert all(order_id is None for number, order_id in purchase_rows if number == "P-MULTI")
        assert all(order_id is None for number, order_id in purchase_rows if number is None)
        assert all(order_id is not None for number, order_id in sale_rows if number == "S-SINGLE")
        assert all(order_id is None for number, order_id in sale_rows if number == "S-MULTI")
        assert all(order_id is None for number, order_id in sale_rows if number is None)
        assert before_purchase == connection.execute(text("SELECT id, total_units_in, total_landed_cost, image_url, image_urls FROM grocery.grocery_purchases ORDER BY id")).all()
        assert before_sale == connection.execute(text("SELECT id, deducted_units, total_amount, cost_per_piece_snapshot, image_url, image_urls FROM grocery.grocery_sales ORDER BY id")).all()
        assert before_stock == connection.execute(text("SELECT branch_id, product_id, total_units, avg_cost_per_piece FROM grocery.grocery_inventory ORDER BY product_id")).all()
        assert before_movements == connection.execute(text("SELECT id, branch_id, product_id, ref_type, ref_id, qty_change, balance_after FROM grocery.grocery_stock_movements ORDER BY id")).all()
        # The database, not only the API, rejects a reused order number in a branch.
        with pytest.raises(IntegrityError):
            with connection.begin_nested():
                connection.execute(text("""
                    INSERT INTO grocery.grocery_purchase_orders (branch_id, order_no, order_date, origin)
                    VALUES (:branch, 'P-SINGLE', '2026-11-27', 'new')
                """), {"branch": DEFAULT_GROCERY_BRANCH_ID})
        other_id = connection.execute(text("""
            INSERT INTO grocery.grocery_purchase_orders (branch_id, order_no, order_date, origin)
            VALUES ('branch-b-id', 'P-OTHER', '2026-11-27', 'legacy') RETURNING id
        """)).scalar_one()
        # An item cannot point to an order from another branch.
        with pytest.raises(IntegrityError):
            with connection.begin_nested():
                connection.execute(text("UPDATE grocery.grocery_purchases SET order_id = :order_id WHERE purchase_order_no = 'P-SINGLE'"), {"order_id": other_id})
        connection.execute(text("DELETE FROM grocery.grocery_purchase_orders WHERE id = :order_id"), {"order_id": other_id})
        connection.execute(text("UPDATE grocery.grocery_purchase_orders SET version = 2"))
        with pytest.raises(RuntimeError, match="Cannot downgrade"):
            migration.downgrade()
        connection.execute(text("UPDATE grocery.grocery_purchase_orders SET version = 1"))
        migration.downgrade()


def test_concurrent_new_order_numbers_skip_unlinked_legacy_numbers(client, db_session, make_product, make_supplier):
    if db_session.bind.dialect.name != "postgresql":
        pytest.skip("Concurrency requires an isolated PostgreSQL test database")
    supplier = make_supplier("Concurrent order supplier")
    products = [make_product("Concurrent legacy A"), make_product("Concurrent legacy B")]
    response = client.post("/api/grocery/purchases/batch", json={
        "branch_id": DEFAULT_GROCERY_BRANCH_ID, "supplier_id": supplier.id,
        "purchase_date": "2026-11-27", "purchase_order_no": "P261127-0001",
        "items": [{"product_id": p.id, "pieces_qty": 1, "price_per_piece": 100} for p in products],
    })
    assert response.status_code == 200
    connection = db_session.connection()
    with Operations.context(MigrationContext.configure(connection)):
        migration = _migration()
        connection.execute(text("UPDATE grocery.grocery_purchase_orders SET origin = 'legacy'"))
        migration.downgrade()
        migration.upgrade()
    db_session.commit()
    engine = db_session.get_bind()
    barrier = Barrier(6, timeout=10)

    def create_order(_index):
        with Session(engine) as session:
            with session.begin():
                barrier.wait()
                return reserve_order_identity(
                    session, kind="purchase", branch_id=DEFAULT_GROCERY_BRANCH_ID,
                    order_date=date(2026, 11, 27), created_by="test-user",
                )

    with ThreadPoolExecutor(max_workers=6) as pool:
        identities = list(pool.map(create_order, range(6)))
    assert len({identity.id for identity in identities}) == 6
    assert {identity.order_no for identity in identities} == {f"P261127-{number:04d}" for number in range(2, 8)}

    # A rolled-back reservation must not persist a header or consume stock.
    with pytest.raises(RuntimeError):
        with Session(engine) as session, session.begin():
            reserve_order_identity(session, kind="purchase", branch_id=DEFAULT_GROCERY_BRANCH_ID,
                                   order_date=date(2026, 11, 27), created_by="test-user")
            raise RuntimeError("simulate failure")
    assert db_session.execute(text("SELECT count(*) FROM grocery.grocery_purchase_orders WHERE origin = 'new'")).scalar_one() == 6


@pytest.mark.parametrize("kind", ["purchase", "sale"])
def test_concurrent_batch_creation_assigns_distinct_order_ids_and_numbers(kind, db_session, make_product, make_supplier):
    if db_session.bind.dialect.name != "postgresql":
        pytest.skip("Concurrency requires an isolated PostgreSQL test database")
    supplier = make_supplier("Concurrent batch supplier")
    product = make_product("Concurrent batch item", units_per_box=1)
    supplier_id, product_id = supplier.id, product.id
    engine = db_session.get_bind()
    barrier = Barrier(6, timeout=10)

    def create_batch(_index):
        with Session(engine) as session:
            with session.begin():
                barrier.wait()
                if kind == "purchase":
                    payload = PurchaseBatchCreate.model_validate({
                        "branch_id": DEFAULT_GROCERY_BRANCH_ID, "supplier_id": supplier_id, "purchase_date": "2026-11-27",
                        "items": [{"product_id": product_id, "pieces_qty": 1, "price_per_piece": 100}],
                    })
                    return _run_purchase_batch(session, payload, created_by="test-user")
                payload = SaleBatchCreate.model_validate({
                    "branch_id": DEFAULT_GROCERY_BRANCH_ID, "sale_date": "2026-11-27",
                    "items": [{"product_id": product_id, "pieces_sold": 1, "price_per_piece": 200}],
                })
                return _run_sale_batch(session, payload, created_by="test-user")

    with ThreadPoolExecutor(max_workers=6) as pool:
        orders = list(pool.map(create_batch, range(6)))
    assert len({order["order_id"] for order in orders}) == 6
    key = "purchase_order_no" if kind == "purchase" else "sale_order_no"
    assert len({order[key] for order in orders}) == 6
    stock = db_session.execute(text("SELECT total_units FROM grocery.grocery_inventory WHERE branch_id = :branch AND product_id = :product"), {"branch": DEFAULT_GROCERY_BRANCH_ID, "product": product_id}).scalar_one()
    assert stock == (6 if kind == "purchase" else -6)


def test_concurrent_legacy_clients_cannot_reuse_proposed_order_number(db_session, make_product, make_supplier):
    if db_session.bind.dialect.name != "postgresql":
        pytest.skip("Concurrency requires an isolated PostgreSQL test database")
    supplier = make_supplier("Concurrent proposed supplier")
    product = make_product("Concurrent proposed item", units_per_box=1)
    supplier_id, product_id = supplier.id, product.id
    engine, barrier = db_session.get_bind(), Barrier(2, timeout=10)

    def create(_index):
        with Session(engine) as session:
            try:
                with session.begin():
                    barrier.wait()
                    return _run_purchase_batch(session, PurchaseBatchCreate.model_validate({
                        "branch_id": DEFAULT_GROCERY_BRANCH_ID, "supplier_id": supplier_id,
                        "purchase_date": "2026-11-27", "purchase_order_no": "P-OLD-CLIENT",
                        "items": [{"product_id": product_id, "pieces_qty": 1, "price_per_piece": 100}],
                    }), created_by="test-user")
            except Exception as exc:
                return exc

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(create, range(2)))
    assert sum(isinstance(result, dict) for result in results) == 1
    errors = [result for result in results if not isinstance(result, dict)]
    assert len(errors) == 1 and getattr(errors[0], "status_code", None) == 409
    assert db_session.execute(text("SELECT count(*) FROM grocery.grocery_purchases WHERE purchase_order_no = 'P-OLD-CLIENT'")).scalar_one() == 1
    assert db_session.execute(text("SELECT total_units FROM grocery.grocery_inventory WHERE branch_id = :branch AND product_id = :product"), {"branch": DEFAULT_GROCERY_BRANCH_ID, "product": product_id}).scalar_one() == 1
