from concurrent.futures import ThreadPoolExecutor
from datetime import date
import importlib.util
from pathlib import Path
from threading import Barrier, Event

import pytest
from fastapi import HTTPException
from sqlalchemy import event, text
from sqlalchemy.orm import Session
from alembic.migration import MigrationContext
from alembic.operations import Operations

from app.grocery.models import GroceryPurchaseOrder, GrocerySaleOrder, GroceryStockMovement
from app.grocery.order_concurrency import lock_order_for_write
from app.grocery.router import (DEFAULT_GROCERY_BRANCH_ID, replace_grocery_purchase_batch, replace_grocery_sale_batch,
                                batch_delete_grocery_purchases, batch_delete_grocery_sales)
from app.grocery.schemas import BatchDeleteRequest, PurchaseBatchCreate, SaleBatchCreate
from app.models.user import User, UserRole


@pytest.mark.parametrize("kind,model", [("purchase", GroceryPurchaseOrder), ("sale", GrocerySaleOrder)])
def test_lock_rejects_stale_and_inactive_orders_and_scopes_branch(db_session, kind, model):
    header = model(branch_id=DEFAULT_GROCERY_BRANCH_ID, order_no="TEST-LOCK", order_date=date(2026, 11, 30), origin="new")
    db_session.add(header)
    db_session.commit()
    key = dict(kind=kind, branch_id=DEFAULT_GROCERY_BRANCH_ID, order_id=header.id)
    assert lock_order_for_write(db_session, **key, expected_version=1).id == header.id
    assert lock_order_for_write(db_session, **key, expected_version=None).id == header.id
    with pytest.raises(HTTPException) as stale:
        lock_order_for_write(db_session, **key, expected_version=2)
    assert stale.value.status_code == 409 and stale.value.detail["code"] == "ORDER_CHANGED"
    with pytest.raises(HTTPException) as wrong_branch:
        lock_order_for_write(db_session, kind=kind, branch_id="branch-b-id", order_id=header.id, expected_version=1)
    assert wrong_branch.value.status_code == 404
    header.status = "voided"
    db_session.flush()
    with pytest.raises(HTTPException) as inactive:
        lock_order_for_write(db_session, **key, expected_version=1)
    assert inactive.value.status_code == 409 and inactive.value.detail["code"] == "ORDER_VOIDED"


@pytest.mark.parametrize("kind,model", [("purchase", GroceryPurchaseOrder), ("sale", GrocerySaleOrder)])
def test_postgres_concurrent_writers_cannot_both_accept_the_same_version(db_session, kind, model):
    if db_session.bind.dialect.name != "postgresql":
        pytest.skip("Row-lock concurrency requires isolated PostgreSQL")
    header = model(branch_id=DEFAULT_GROCERY_BRANCH_ID, order_no="TEST-CONCURRENT", order_date=date(2026, 11, 30), origin="new")
    db_session.add(header)
    db_session.commit()
    order_id = header.id
    engine = db_session.get_bind()
    barrier = Barrier(2, timeout=10)

    def writer(_):
        with Session(engine) as db:
            try:
                with db.begin():
                    barrier.wait()
                    locked = lock_order_for_write(db, kind=kind, branch_id=DEFAULT_GROCERY_BRANCH_ID,
                                                  order_id=order_id, expected_version=1)
                    locked.version += 1
                return "saved"
            except HTTPException as exc:
                return exc.detail["code"]

    with ThreadPoolExecutor(max_workers=2) as pool:
        outcomes = list(pool.map(writer, range(2)))
    assert sorted(outcomes) == ["ORDER_CHANGED", "saved"]
    db_session.expire_all()
    assert db_session.get(model, order_id).version == 2


@pytest.mark.parametrize("kind,model", [("purchase", GroceryPurchaseOrder), ("sale", GrocerySaleOrder)])
def test_postgres_waiting_editor_sees_voided_order_after_lock_is_released(db_session, kind, model):
    if db_session.bind.dialect.name != "postgresql":
        pytest.skip("Row-lock concurrency requires isolated PostgreSQL")
    header = model(branch_id=DEFAULT_GROCERY_BRANCH_ID, order_no="TEST-VOID", order_date=date(2026, 11, 30), origin="new")
    db_session.add(header)
    db_session.commit()
    order_id, engine = header.id, db_session.get_bind()
    void_locked, editor_started, release_void = Event(), Event(), Event()

    def void():
        with Session(engine) as db, db.begin():
            locked = lock_order_for_write(db, kind=kind, branch_id=DEFAULT_GROCERY_BRANCH_ID,
                                          order_id=order_id, expected_version=1)
            locked.status, locked.version = "voided", 2
            void_locked.set()
            assert release_void.wait(10)

    def edit():
        assert void_locked.wait(10)
        with Session(engine) as db, db.begin():
            editor_started.set()
            try:
                lock_order_for_write(db, kind=kind, branch_id=DEFAULT_GROCERY_BRANCH_ID,
                                     order_id=order_id, expected_version=1)
            except HTTPException as exc:
                return exc.detail["code"]
            return "incorrectly accepted"

    with ThreadPoolExecutor(max_workers=2) as pool:
        void_future = pool.submit(void)
        edit_future = pool.submit(edit)
        assert editor_started.wait(10)
        release_void.set()
        void_future.result(timeout=10)
        assert edit_future.result(timeout=10) == "ORDER_VOIDED"


@pytest.mark.parametrize("kind,model", [("purchase", GroceryPurchaseOrder), ("sale", GrocerySaleOrder)])
def test_header_changes_are_rolled_back_with_the_transaction(db_session, kind, model):
    header = model(branch_id=DEFAULT_GROCERY_BRANCH_ID, order_no="TEST-ROLLBACK", order_date=date(2026, 11, 30), origin="new")
    db_session.add(header)
    db_session.commit()
    order_id, engine = header.id, db_session.get_bind()
    with pytest.raises(RuntimeError, match="simulated failure"):
        with Session(engine) as db, db.begin():
            locked = lock_order_for_write(db, kind=kind, branch_id=DEFAULT_GROCERY_BRANCH_ID,
                                          order_id=order_id, expected_version=1)
            locked.status, locked.version = "voided", 2
            db.flush()
            raise RuntimeError("simulated failure")
    db_session.expire_all()
    saved = db_session.get(model, order_id)
    assert (saved.status, saved.version) == ("active", 1)


@pytest.mark.parametrize("kind", ["purchase", "sale"])
def test_stale_order_edit_is_rejected_after_another_edit(client, db_session, make_product, make_supplier, kind):
    product = make_product("Versioned item")
    if kind == "purchase":
        supplier = make_supplier("Versioned supplier")
        body = {"branch_id": DEFAULT_GROCERY_BRANCH_ID, "supplier_id": supplier.id, "purchase_date": "2026-11-30",
                "items": [{"product_id": product.id, "pieces_qty": 2, "price_per_piece": 100}]}
        collection, endpoint = "purchases", "purchase-order"
    else:
        body = {"branch_id": DEFAULT_GROCERY_BRANCH_ID, "sale_date": "2026-11-30",
                "items": [{"product_id": product.id, "pieces_sold": 2, "price_per_piece": 100}]}
        collection, endpoint = "sales", "sale-order"
    created = client.post(f"/api/grocery/{collection}/batch", json=body).json()
    url = f"/api/grocery/{endpoint}/{created['order_id']}"
    initial = client.get(url, params={"branch_id": DEFAULT_GROCERY_BRANCH_ID}).json()
    assert initial[0]["order_version"] == 1
    first = client.put(url, json={**body, "expected_version": 1})
    assert first.status_code == 200
    stale = client.put(url, json={**body, "expected_version": 1})
    assert stale.status_code == 409
    assert stale.json()["detail"]["code"] == "ORDER_CHANGED"
    current = client.get(url, params={"branch_id": DEFAULT_GROCERY_BRANCH_ID}).json()
    assert current[0]["order_version"] == 2


@pytest.mark.parametrize("kind", ["purchase", "sale"])
def test_void_retains_order_snapshot_and_reverses_stock_only_once(client, db_session, make_product, make_supplier, kind):
    product = make_product("Voided item")
    if kind == "purchase":
        supplier = make_supplier("Voided supplier")
        body = {"branch_id": DEFAULT_GROCERY_BRANCH_ID, "supplier_id": supplier.id, "purchase_date": "2026-11-30",
                "items": [{"product_id": product.id, "pieces_qty": 2, "price_per_piece": 100}]}
        collection, ids_key, expected_stock = "purchases", "purchase_ids", 0
    else:
        body = {"branch_id": DEFAULT_GROCERY_BRANCH_ID, "sale_date": "2026-11-30",
                "items": [{"product_id": product.id, "pieces_sold": 2, "price_per_piece": 100}]}
        collection, ids_key, expected_stock = "sales", "sale_ids", 0
    created = client.post(f"/api/grocery/{collection}/batch", json=body).json()
    payload = {"ids": created[ids_key], "reason": "Entered by mistake", "expected_versions": {str(created["order_id"]): 1}}
    response = client.post(f"/api/grocery/{collection}/batch-delete", json=payload)
    assert response.status_code == 200 and response.json()["deleted_count"] == 1
    archive = client.get("/api/grocery/voided-orders", params={"branch_id": DEFAULT_GROCERY_BRANCH_ID}).json()
    assert len(archive) == 1
    assert archive[0]["reason"] == "Entered by mistake" and archive[0]["kind"] == kind
    assert archive[0]["voided_by"] == "grocery-suite-user" and len(archive[0]["lines"]) == 1
    assert archive[0]["lines"][0]["product_id"] == product.id
    repeat = client.post(f"/api/grocery/{collection}/batch-delete", json=payload)
    assert repeat.status_code == 409
    db_session.expire_all()
    stock = db_session.execute(text("SELECT total_units FROM grocery.grocery_inventory WHERE branch_id=:branch AND product_id=:product"),
                               {"branch": DEFAULT_GROCERY_BRANCH_ID, "product": product.id}).scalar_one()
    assert stock == expected_stock
    assert len(client.get("/api/grocery/voided-orders", params={"branch_id": DEFAULT_GROCERY_BRANCH_ID}).json()) == 1


@pytest.mark.parametrize("kind", ["purchase", "sale"])
def test_postgres_two_order_edits_only_one_succeeds(client, db_session, make_product, make_supplier, kind):
    if db_session.bind.dialect.name != "postgresql":
        pytest.skip("Concurrency requires isolated PostgreSQL")
    product = make_product("Concurrent edit item")
    if kind == "purchase":
        supplier = make_supplier("Concurrent edit supplier")
        data = {"branch_id": DEFAULT_GROCERY_BRANCH_ID, "supplier_id": supplier.id, "purchase_date": "2026-11-30",
                "items": [{"product_id": product.id, "pieces_qty": 2, "price_per_piece": 100}]}
        collection, number_key, schema, replace = "purchases", "purchase_order_no", PurchaseBatchCreate, replace_grocery_purchase_batch
    else:
        data = {"branch_id": DEFAULT_GROCERY_BRANCH_ID, "sale_date": "2026-11-30",
                "items": [{"product_id": product.id, "pieces_sold": 2, "price_per_piece": 100}]}
        collection, number_key, schema, replace = "sales", "sale_order_no", SaleBatchCreate, replace_grocery_sale_batch
    created = client.post(f"/api/grocery/{collection}/batch", json=data).json()
    payload = schema.model_validate({**data, "expected_version": 1})
    engine, barrier = db_session.get_bind(), Barrier(2, timeout=10)

    def edit(_):
        user = User(id="concurrent-tester", name="Tester", email="test@example.com", role=UserRole.GROCERY_USER, branch_id=DEFAULT_GROCERY_BRANCH_ID)
        with Session(engine) as db:
            barrier.wait()
            try:
                replace(created[number_key], payload, db, user)
                return "saved"
            except HTTPException as exc:
                db.rollback()
                return exc.detail["code"] if isinstance(exc.detail, dict) else str(exc.status_code)

    with ThreadPoolExecutor(max_workers=2) as pool:
        outcomes = list(pool.map(edit, range(2)))
    assert sorted(outcomes) == ["ORDER_CHANGED", "saved"]


@pytest.mark.parametrize("kind", ["purchase", "sale"])
@pytest.mark.parametrize("second_action", ["void", "edit"])
def test_postgres_void_races_are_atomic(client, db_session, make_product, make_supplier, kind, second_action):
    if db_session.bind.dialect.name != "postgresql":
        pytest.skip("Concurrency requires isolated PostgreSQL")
    product = make_product("Concurrent void item")
    if kind == "purchase":
        supplier = make_supplier("Concurrent void supplier")
        data = {"branch_id": DEFAULT_GROCERY_BRANCH_ID, "supplier_id": supplier.id, "purchase_date": "2026-11-30",
                "items": [{"product_id": product.id, "pieces_qty": 2, "price_per_piece": 100}]}
        collection, number_key, ids_key, schema, replace, void = "purchases", "purchase_order_no", "purchase_ids", PurchaseBatchCreate, replace_grocery_purchase_batch, batch_delete_grocery_purchases
    else:
        data = {"branch_id": DEFAULT_GROCERY_BRANCH_ID, "sale_date": "2026-11-30",
                "items": [{"product_id": product.id, "pieces_sold": 2, "price_per_piece": 100}]}
        collection, number_key, ids_key, schema, replace, void = "sales", "sale_order_no", "sale_ids", SaleBatchCreate, replace_grocery_sale_batch, batch_delete_grocery_sales
    created = client.post(f"/api/grocery/{collection}/batch", json=data).json()
    versioned = schema.model_validate({**data, "expected_version": 1})
    void_payload = BatchDeleteRequest(ids=created[ids_key], reason="Race test", expected_versions={str(created["order_id"]): 1})
    engine, barrier = db_session.get_bind(), Barrier(2, timeout=10)

    def run(action):
        user = User(id="race-tester", name="Tester", email="test@example.com", role=UserRole.GROCERY_USER, branch_id=DEFAULT_GROCERY_BRANCH_ID)
        with Session(engine) as db:
            barrier.wait()
            try:
                if action == "void":
                    void(void_payload, db, user)
                else:
                    replace(created[number_key], versioned, db, user)
                return "saved"
            except HTTPException as exc:
                db.rollback()
                return "conflict" if exc.status_code == 409 else str(exc.status_code)

    with ThreadPoolExecutor(max_workers=2) as pool:
        outcomes = list(pool.map(run, ["void", second_action]))
    assert sorted(outcomes) == ["conflict", "saved"]
    db_session.expire_all()
    archive_count = db_session.execute(text("SELECT count(*) FROM grocery.grocery_voided_orders WHERE order_id=:id AND kind=:kind"),
                                       {"id": created["order_id"], "kind": kind}).scalar_one()
    stock = db_session.execute(text("SELECT total_units FROM grocery.grocery_inventory WHERE branch_id=:branch AND product_id=:product"),
                               {"branch": DEFAULT_GROCERY_BRANCH_ID, "product": product.id}).scalar_one()
    assert archive_count in (0, 1)
    if second_action == "void":
        assert archive_count == 1 and stock == 0
    else:
        assert stock == (0 if archive_count else (2 if kind == "purchase" else -2))


@pytest.mark.parametrize("kind", ["purchase", "sale"])
def test_void_failure_rolls_back_archive_order_and_stock(client, db_session, make_product, make_supplier, kind):
    product = make_product("Rollback void item")
    if kind == "purchase":
        supplier = make_supplier("Rollback void supplier")
        data = {"branch_id": DEFAULT_GROCERY_BRANCH_ID, "supplier_id": supplier.id, "purchase_date": "2026-11-30",
                "items": [{"product_id": product.id, "pieces_qty": 2, "price_per_piece": 100}]}
        collection, ids_key, void, header_model = "purchases", "purchase_ids", batch_delete_grocery_purchases, GroceryPurchaseOrder
    else:
        data = {"branch_id": DEFAULT_GROCERY_BRANCH_ID, "sale_date": "2026-11-30",
                "items": [{"product_id": product.id, "pieces_sold": 2, "price_per_piece": 100}]}
        collection, ids_key, void, header_model = "sales", "sale_ids", batch_delete_grocery_sales, GrocerySaleOrder
    created = client.post(f"/api/grocery/{collection}/batch", json=data).json()
    payload = BatchDeleteRequest(ids=created[ids_key], reason="Rollback test", expected_versions={str(created["order_id"]): 1})
    user = User(id="rollback-tester", name="Tester", email="test@example.com", role=UserRole.GROCERY_USER, branch_id=DEFAULT_GROCERY_BRANCH_ID)

    def fail_movement(_mapper, _connection, target):
        if target.ref_type in {"PURCHASE_CANCEL", "SALE_VOID"}:
            raise RuntimeError("simulated movement failure")

    event.listen(GroceryStockMovement, "before_insert", fail_movement)
    try:
        with Session(db_session.get_bind()) as db:
            with pytest.raises(RuntimeError, match="simulated movement failure"):
                void(payload, db, user)
            db.rollback()
    finally:
        event.remove(GroceryStockMovement, "before_insert", fail_movement)
    db_session.expire_all()
    assert db_session.get(header_model, created["order_id"]).status == "active"
    assert db_session.execute(text("SELECT count(*) FROM grocery.grocery_voided_orders")).scalar_one() == 0
    stock = db_session.execute(text("SELECT total_units FROM grocery.grocery_inventory WHERE branch_id=:branch AND product_id=:product"),
                               {"branch": DEFAULT_GROCERY_BRANCH_ID, "product": product.id}).scalar_one()
    assert stock == (2 if kind == "purchase" else -2)


def test_void_archive_migration_refuses_downgrade_with_records(client, db_session, make_product, make_supplier):
    if db_session.bind.dialect.name != "postgresql":
        pytest.skip("Migration requires isolated PostgreSQL")
    product, supplier = make_product("Archive migration item"), make_supplier("Archive migration supplier")
    created = client.post("/api/grocery/purchases/batch", json={
        "branch_id": DEFAULT_GROCERY_BRANCH_ID, "supplier_id": supplier.id, "purchase_date": "2026-11-30",
        "items": [{"product_id": product.id, "pieces_qty": 1, "price_per_piece": 100}],
    }).json()
    assert client.post("/api/grocery/purchases/batch-delete", json={"ids": created["purchase_ids"], "reason": "Test"}).status_code == 200
    path = Path(__file__).parents[2] / "alembic/versions/20261201_grocery_void_archive.py"
    spec = importlib.util.spec_from_file_location("grocery_void_migration", path)
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)
    with Operations.context(MigrationContext.configure(db_session.connection())):
        with pytest.raises(RuntimeError, match="Cannot downgrade"):
            migration.downgrade()
