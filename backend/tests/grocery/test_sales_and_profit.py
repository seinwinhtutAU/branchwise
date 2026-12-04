from decimal import Decimal
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text

from app.grocery.models import GroceryInventory, GrocerySale
from app.grocery.router import DEFAULT_GROCERY_BRANCH_ID


def test_complete_sale_order_rejects_ambiguous_grouping(client, db_session, make_product):
    products = [make_product("Sale detail item A"), make_product("Sale detail item B")]
    result = client.post("/api/grocery/sales/batch", json={
        "branch_id": DEFAULT_GROCERY_BRANCH_ID, "sale_date": "2026-11-27", "sale_order_no": "S-COMPLETE",
        "items": [{"product_id": item.id, "pieces_sold": 1, "price_per_piece": 100} for item in products],
    })
    assert result.status_code == 200
    detail = client.get("/api/grocery/sale-order", params={"branch_id": DEFAULT_GROCERY_BRANCH_ID, "order_no": "S-COMPLETE"})
    assert detail.status_code == 200
    assert {row["product_id"] for row in detail.json()} == {item.id for item in products}
    # A reused number with a different date is ambiguous and must not be edited as one order.
    result = client.post("/api/grocery/sales/batch", json={
        "branch_id": DEFAULT_GROCERY_BRANCH_ID, "sale_date": "2026-11-28", "sale_order_no": "S-OTHER",
        "items": [{"product_id": products[0].id, "pieces_sold": 1, "price_per_piece": 100}],
    })
    assert result.status_code == 200
    db_session.execute(text("UPDATE grocery.grocery_sales SET order_id = NULL, sale_order_no = 'S-COMPLETE' WHERE sale_order_no IN ('S-COMPLETE', 'S-OTHER')"))
    db_session.commit()
    assert client.get("/api/grocery/sale-order", params={"branch_id": DEFAULT_GROCERY_BRANCH_ID, "order_no": "S-COMPLETE"}).status_code == 409


def test_atomic_sale_batch_replace_and_rollback(
    client: TestClient,
    db_session,
    make_supplier,
    make_product,
):
    sup = make_supplier("Sale Atomic Sup")
    prod = make_product("Sale Atomic Item", units_per_box=10, sku_code="SAL-AT-1")

    client.post(
        "/api/grocery/purchases",
        json={
            "branch_id": DEFAULT_GROCERY_BRANCH_ID,
            "product_id": prod.id,
            "supplier_id": sup.id,
            "purchase_date": "2026-11-27",
            "boxes_qty": 3,
            "price_per_box": 10000,
        },
    )

    sale_res = client.post(
        "/api/grocery/sales/batch",
        json={
            "branch_id": DEFAULT_GROCERY_BRANCH_ID,
            "sale_date": "2026-11-27",
            "sale_order_no": "S-ATOM-01",
            "discount_amount": 1000,
            "items": [
                {"product_id": prod.id, "boxes_sold": 1, "pieces_sold": 0, "price_per_box": 20000, "price_per_piece": 2000}
            ],
        },
    )
    assert sale_res.status_code == 200

    # Replace with 2 boxes -> inventory drops from 20 to 10, cost snapshot preserved at 1000
    rep_ok = client.put(
        "/api/grocery/sales/batch/S-ATOM-01",
        json={
            "branch_id": DEFAULT_GROCERY_BRANCH_ID,
            "sale_date": "2026-11-27",
            "items": [
                {"product_id": prod.id, "boxes_sold": 2, "pieces_sold": 0, "price_per_box": 20000, "price_per_piece": 2000}
            ],
        },
    )
    assert rep_ok.status_code == 200
    db_session.expire_all()
    inv = db_session.query(GroceryInventory).filter_by(branch_id=DEFAULT_GROCERY_BRANCH_ID, product_id=prod.id).one()
    assert inv.total_units == 10

    # Failed replacement (invalid product on item #2) rolls back cleanly without losing S-ATOM-01
    rep_bad = client.put(
        "/api/grocery/sales/batch/S-ATOM-01",
        json={
            "branch_id": DEFAULT_GROCERY_BRANCH_ID,
            "sale_date": "2026-11-27",
            "items": [
                {"product_id": prod.id, "boxes_sold": 1, "pieces_sold": 0, "price_per_box": 20000, "price_per_piece": 2000},
                {"product_id": 999999, "boxes_sold": 1, "pieces_sold": 0, "price_per_box": 1000, "price_per_piece": 100},
            ],
        },
    )
    assert rep_bad.status_code == 404
    db_session.expire_all()
    inv_after = db_session.query(GroceryInventory).filter_by(branch_id=DEFAULT_GROCERY_BRANCH_ID, product_id=prod.id).one()
    assert inv_after.total_units == 10
    rows = db_session.query(GrocerySale).filter_by(sale_order_no="S-ATOM-01").all()
    assert len(rows) == 1
    assert rows[0].boxes_sold == 2
    assert Decimal(str(rows[0].cost_per_piece_snapshot)) == Decimal("1000.0000")


def test_sale_batch_exact_prorated_discount_and_schema_length_validation(
    client: TestClient,
    make_product,
):
    p1 = make_product("Prorate 1", units_per_box=10, sku_code="PR-1")
    p2 = make_product("Prorate 2", units_per_box=10, sku_code="PR-2")

    # Over-length payment_method rejected cleanly with 422 instead of DB truncation 500
    too_long = client.post(
        "/api/grocery/sales",
        json={
            "branch_id": DEFAULT_GROCERY_BRANCH_ID,
            "product_id": p1.id,
            "sale_date": "2026-11-27",
            "boxes_sold": 1,
            "price_per_box": 10000,
            "payment_method": "X" * 120,
        },
    )
    assert too_long.status_code == 422

    res = client.post(
        "/api/grocery/sales/batch",
        json={
            "branch_id": DEFAULT_GROCERY_BRANCH_ID,
            "sale_date": "2026-11-27",
            "discount_amount": 3000,
            "items": [
                {"product_id": p1.id, "boxes_sold": 1, "price_per_box": 10000, "price_per_piece": 1000},
                {"product_id": p2.id, "boxes_sold": 1, "price_per_box": 20000, "price_per_piece": 2000},
            ],
        },
    )
    assert res.status_code == 200
    sales = client.get(f"/api/grocery/sales?branch_id={DEFAULT_GROCERY_BRANCH_ID}").json()
    by_pid = {s["product_id"]: s for s in sales}
    assert float(by_pid[p1.id]["discount_amount"]) == pytest.approx(1000.0)
    assert float(by_pid[p2.id]["discount_amount"]) == pytest.approx(2000.0)
    assert float(by_pid[p1.id]["total_amount"]) == pytest.approx(9000.0)
    assert float(by_pid[p2.id]["total_amount"]) == pytest.approx(18000.0)
