from decimal import Decimal
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text

from app.grocery.models import GroceryInventory, GroceryProduct
from app.grocery.router import DEFAULT_GROCERY_BRANCH_ID


def test_purchase_history_can_fetch_a_complete_order(client, make_supplier, make_product):
    supplier = make_supplier("Complete order supplier")
    products = [make_product("Complete order item A"), make_product("Complete order item B")]
    for order_no, items in [("P-ONE", products), ("P-TWO", products[:1])]:
        response = client.post("/api/grocery/purchases/batch", json={
            "branch_id": DEFAULT_GROCERY_BRANCH_ID,
            "supplier_id": supplier.id,
            "purchase_date": "2026-11-27",
            "purchase_order_no": order_no,
            "items": [{"product_id": item.id, "pieces_qty": 1, "price_per_piece": 100} for item in items],
        })
        assert response.status_code == 200
    response = client.get("/api/grocery/purchases", params={
        "branch_id": DEFAULT_GROCERY_BRANCH_ID, "purchase_order_no": "P-ONE", "limit": 2000,
    })
    assert response.status_code == 200
    assert {row["product_id"] for row in response.json()} == {item.id for item in products}
    detail = client.get("/api/grocery/purchase-order", params={"branch_id": DEFAULT_GROCERY_BRANCH_ID, "order_no": "P-ONE"})
    assert detail.status_code == 200
    assert {row["product_id"] for row in detail.json()} == {item.id for item in products}


def test_ambiguous_purchase_number_is_not_editable(client, db_session, make_supplier, make_product):
    suppliers = [make_supplier("Ambiguous A"), make_supplier("Ambiguous B")]
    products = [make_product("Ambiguous item A"), make_product("Ambiguous item B")]
    for index, (supplier, product) in enumerate(zip(suppliers, products)):
        result = client.post("/api/grocery/purchases/batch", json={
            "branch_id": DEFAULT_GROCERY_BRANCH_ID, "supplier_id": supplier.id,
            "purchase_date": "2026-11-27", "purchase_order_no": f"P-AMBIGUOUS-{index}",
            "items": [{"product_id": product.id, "pieces_qty": 1, "price_per_piece": 100}],
        })
        assert result.status_code == 200
    db_session.execute(text("UPDATE grocery.grocery_purchases SET order_id = NULL, purchase_order_no = 'P-AMBIGUOUS' WHERE purchase_order_no LIKE 'P-AMBIGUOUS-%'"))
    db_session.commit()
    detail = client.get("/api/grocery/purchase-order", params={"branch_id": DEFAULT_GROCERY_BRANCH_ID, "order_no": "P-AMBIGUOUS"})
    assert detail.status_code == 409


def test_purchase_detail_accepts_order_number_containing_slash(client, make_supplier, make_product):
    supplier = make_supplier("Slash supplier")
    product = make_product("Slash item")
    result = client.post("/api/grocery/purchases/batch", json={
        "branch_id": DEFAULT_GROCERY_BRANCH_ID, "supplier_id": supplier.id,
        "purchase_date": "2026-11-27", "purchase_order_no": "P/123",
        "items": [{"product_id": product.id, "pieces_qty": 1, "price_per_piece": 100}],
    })
    assert result.status_code == 200
    detail = client.get("/api/grocery/purchase-order", params={"branch_id": DEFAULT_GROCERY_BRANCH_ID, "order_no": "P/123"})
    assert detail.status_code == 200
    assert detail.json()[0]["product_id"] == product.id


def test_complete_purchase_order_is_not_truncated_by_history_limit(client, db_session, make_supplier):
    supplier = make_supplier("Large order supplier")
    products = [GroceryProduct(name=f"Large order item {index}", units_per_box=1) for index in range(501)]
    db_session.add_all(products)
    db_session.commit()
    result = client.post("/api/grocery/purchases/batch", json={
        "branch_id": DEFAULT_GROCERY_BRANCH_ID, "supplier_id": supplier.id,
        "purchase_date": "2026-11-27", "purchase_order_no": "P-LARGE",
        "items": [{"product_id": product.id, "pieces_qty": 1, "price_per_piece": 100} for product in products],
    })
    assert result.status_code == 200
    assert len(client.get("/api/grocery/purchases", params={"branch_id": DEFAULT_GROCERY_BRANCH_ID, "limit": 500}).json()) == 500
    detail = client.get("/api/grocery/purchase-order", params={"branch_id": DEFAULT_GROCERY_BRANCH_ID, "order_no": "P-LARGE"})
    assert detail.status_code == 200
    assert len(detail.json()) == 501


def test_single_purchase_persists_order_no_and_validates_supplier_and_active_product(
    client: TestClient,
    db_session,
    make_supplier,
    make_product,
):
    sup = make_supplier("Single Sup")
    prod = make_product("Single Item", units_per_box=10, sku_code="SNG-1")
    archived = make_product("Archived Item", sku_code="ARC-2", is_active=False)

    # Invalid supplier returns 404 (not FK 500)
    bad_sup = client.post(
        "/api/grocery/purchases",
        json={
            "branch_id": DEFAULT_GROCERY_BRANCH_ID,
            "product_id": prod.id,
            "supplier_id": 999999,
            "purchase_date": "2026-11-27",
            "boxes_qty": 1,
            "price_per_box": 10000,
        },
    )
    assert bad_sup.status_code == 404

    # Archived product rejected
    bad_prod = client.post(
        "/api/grocery/purchases",
        json={
            "branch_id": DEFAULT_GROCERY_BRANCH_ID,
            "product_id": archived.id,
            "supplier_id": sup.id,
            "purchase_date": "2026-11-27",
            "boxes_qty": 1,
            "price_per_box": 10000,
        },
    )
    assert bad_prod.status_code == 400

    # Valid purchase persists purchase_order_no
    ok = client.post(
        "/api/grocery/purchases",
        json={
            "branch_id": DEFAULT_GROCERY_BRANCH_ID,
            "product_id": prod.id,
            "supplier_id": sup.id,
            "purchase_date": "2026-11-27",
            "boxes_qty": 2,
            "price_per_box": 10000,
            "purchase_order_no": "P261127-0099",
        },
    )
    assert ok.status_code == 200
    listed = client.get(f"/api/grocery/purchases?branch_id={DEFAULT_GROCERY_BRANCH_ID}").json()
    assert any(r["purchase_order_no"] == "P261127-0099" for r in listed)


def test_partial_freight_portion_proration_sums_to_total_freight(
    client: TestClient,
    make_supplier,
    make_product,
):
    sup = make_supplier("Freight Sup")
    p1 = make_product("Item A", units_per_box=10, sku_code="FR-1")
    p2 = make_product("Item B", units_per_box=10, sku_code="FR-2")

    res = client.post(
        "/api/grocery/purchases/batch",
        json={
            "branch_id": DEFAULT_GROCERY_BRANCH_ID,
            "supplier_id": sup.id,
            "purchase_date": "2026-11-27",
            "freight_total": 10000,
            "items": [
                {"product_id": p1.id, "boxes_qty": 1, "price_per_box": 20000, "freight_portion": 4000},
                {"product_id": p2.id, "boxes_qty": 1, "price_per_box": 30000},
            ],
        },
    )
    assert res.status_code == 200
    rows = client.get(f"/api/grocery/purchases?branch_id={DEFAULT_GROCERY_BRANCH_ID}").json()
    by_pid = {r["product_id"]: r for r in rows}
    assert float(by_pid[p1.id]["freight_total"]) == pytest.approx(4000.0)
    assert float(by_pid[p2.id]["freight_total"]) == pytest.approx(6000.0)


def test_negative_stock_purchase_cancel_preserves_avg_cost_and_overview_excludes_negative_stock(
    client: TestClient,
    db_session,
    make_supplier,
    make_product,
):
    sup = make_supplier("Avg Cost Sup")
    prod = make_product("Avg Item", units_per_box=10, sku_code="AVG-1")

    pur = client.post(
        "/api/grocery/purchases",
        json={
            "branch_id": DEFAULT_GROCERY_BRANCH_ID,
            "product_id": prod.id,
            "supplier_id": sup.id,
            "purchase_date": "2026-11-27",
            "purchase_order_no": "P-AVG-1",
            "boxes_qty": 1,
            "price_per_box": 10000,
        },
    ).json()
    # Sell 15 pcs (goes to -5 pcs)
    sale = client.post(
        "/api/grocery/sales",
        json={
            "branch_id": DEFAULT_GROCERY_BRANCH_ID,
            "product_id": prod.id,
            "sale_date": "2026-11-27",
            "boxes_sold": 1,
            "pieces_sold": 5,
            "price_per_box": 20000,
            "price_per_piece": 2000,
        },
    )
    assert sale.status_code == 200

    # Cancel the purchase -> stock drops to -15, but avg_cost_per_piece remains 1000.0000
    assert client.delete(f"/api/grocery/purchases/{pur['purchase_id']}").status_code == 200
    db_session.expire_all()
    inv = db_session.query(GroceryInventory).filter_by(branch_id=DEFAULT_GROCERY_BRANCH_ID, product_id=prod.id).one()
    assert inv.total_units == -15
    assert Decimal(str(inv.avg_cost_per_piece)) == Decimal("1000.0000")

    # Overview must not let negative stock reduce total_stock_value or box counts
    ov = client.get(f"/api/grocery/overview?branch_id={DEFAULT_GROCERY_BRANCH_ID}&target_date=2026-11-27").json()
    assert float(ov["total_stock_value"]) == 0.0
    assert ov["total_boxes"] == 0
    assert ov["total_pieces"] == 0


def test_update_purchase_validates_supplier_and_merged_dates(
    client: TestClient,
    make_supplier,
    make_product,
):
    sup = make_supplier("Upd Sup")
    prod = make_product("Upd Item", sku_code="UPD-1")
    pur = client.post(
        "/api/grocery/purchases",
        json={
            "branch_id": DEFAULT_GROCERY_BRANCH_ID,
            "product_id": prod.id,
            "supplier_id": sup.id,
            "purchase_date": "2026-11-27",
            "purchase_order_no": "P-UPD-1",
            "manufacture_date": "2026-06-01",
            "expire_date": "2027-06-01",
            "boxes_qty": 1,
            "price_per_box": 10000,
        },
    ).json()

    # Invalid supplier returns 404
    assert client.put(f"/api/grocery/purchases/{pur['purchase_id']}", json={"supplier_id": 999999}).status_code == 404
    # Updating only expire_date earlier than existing manufacture_date returns 400
    assert client.put(f"/api/grocery/purchases/{pur['purchase_id']}", json={"expire_date": "2026-01-01"}).status_code == 400


def test_atomic_purchase_batch_replace_failure_rolls_back(
    client: TestClient,
    db_session,
    make_supplier,
    make_product,
):
    sup = make_supplier("Batch Replace Sup")
    prod = make_product("Batch Replace Item", units_per_box=10, sku_code="BRP-1")
    created = client.post(
        "/api/grocery/purchases/batch",
        json={
            "branch_id": DEFAULT_GROCERY_BRANCH_ID,
            "supplier_id": sup.id,
            "purchase_date": "2026-11-27",
            "purchase_order_no": "P261127-7777",
            "items": [{"product_id": prod.id, "boxes_qty": 2, "price_per_box": 10000}],
        },
    )
    assert created.status_code == 200

    # Replace batch referencing a non-existent product rolls back atomically (original purchase + 20 units remain)
    bad = client.put(
        "/api/grocery/purchases/batch/P261127-7777",
        json={
            "branch_id": DEFAULT_GROCERY_BRANCH_ID,
            "supplier_id": sup.id,
            "purchase_date": "2026-11-27",
            "items": [
                {"product_id": prod.id, "boxes_qty": 5, "price_per_box": 10000},
                {"product_id": 999999, "boxes_qty": 1, "price_per_box": 5000},
            ],
        },
    )
    assert bad.status_code == 404
    db_session.expire_all()
    inv = db_session.query(GroceryInventory).filter_by(branch_id=DEFAULT_GROCERY_BRANCH_ID, product_id=prod.id).one()
    assert inv.total_units == 20
    rows = client.get(f"/api/grocery/purchases?branch_id={DEFAULT_GROCERY_BRANCH_ID}").json()
    order_rows = [r for r in rows if r["purchase_order_no"] == "P261127-7777"]
    assert len(order_rows) == 1
    assert order_rows[0]["boxes_qty"] == 2


def test_unit_mode_box_only_and_piece_only_consistency(client, make_supplier):
    sup = make_supplier("Unit Mode Supplier")

    # 1. BOX-only product (like Ness)
    box_res = client.post(
        "/api/grocery/products",
        json={
            "name": "Ness Box Only",
            "unit_mode": "BOX",
            "units_per_box": 1,
            "selling_price_box": 12000,
        },
    )
    assert box_res.status_code == 200
    box_prod = box_res.json()
    assert box_prod["unit_mode"] == "BOX"
    assert box_prod["units_per_box"] == 1

    # Rejects pieces on BOX-only product
    bad_box_pur = client.post(
        "/api/grocery/purchases",
        json={
            "branch_id": DEFAULT_GROCERY_BRANCH_ID,
            "product_id": box_prod["id"],
            "supplier_id": sup.id,
            "purchase_date": "2026-11-27",
            "boxes_qty": 1,
            "pieces_qty": 1,
            "price_per_box": 10000,
        },
    )
    assert bad_box_pur.status_code == 400

    # Two box purchases of 2 boxes each -> 4 boxes total
    for _ in range(2):
        ok_pur = client.post(
            "/api/grocery/purchases",
            json={
                "branch_id": DEFAULT_GROCERY_BRANCH_ID,
                "product_id": box_prod["id"],
                "supplier_id": sup.id,
                "purchase_date": "2026-11-27",
                "boxes_qty": 2,
                "pieces_qty": 0,
                "price_per_box": 10000,
            },
        )
        assert ok_pur.status_code == 200

    # 2. PIECE-only product
    pc_res = client.post(
        "/api/grocery/products",
        json={
            "name": "Candy Pc Only",
            "unit_mode": "PIECE",
            "units_per_box": 1,
            "selling_price_piece": 500,
        },
    )
    assert pc_res.status_code == 200
    pc_prod = pc_res.json()
    assert pc_prod["unit_mode"] == "PIECE"

    # Rejects boxes on PIECE-only product
    bad_pc_pur = client.post(
        "/api/grocery/purchases",
        json={
            "branch_id": DEFAULT_GROCERY_BRANCH_ID,
            "product_id": pc_prod["id"],
            "supplier_id": sup.id,
            "purchase_date": "2026-11-27",
            "boxes_qty": 1,
            "pieces_qty": 0,
            "price_per_piece": 300,
        },
    )
    assert bad_pc_pur.status_code == 400

    for _ in range(2):
        ok_pc_pur = client.post(
            "/api/grocery/purchases",
            json={
                "branch_id": DEFAULT_GROCERY_BRANCH_ID,
                "product_id": pc_prod["id"],
                "supplier_id": sup.id,
                "purchase_date": "2026-11-27",
                "boxes_qty": 0,
                "pieces_qty": 2,
                "price_per_piece": 300,
            },
        )
        assert ok_pc_pur.status_code == 200

    # Verify inventory
    inv_rows = {
        r["product_id"]: r
        for r in client.get(f"/api/grocery/inventory?branch_id={DEFAULT_GROCERY_BRANCH_ID}").json()
    }
    assert inv_rows[box_prod["id"]]["unit_mode"] == "BOX"
    assert inv_rows[box_prod["id"]]["boxes_in_stock"] == 4
    assert inv_rows[box_prod["id"]]["pieces_in_stock"] == 0

    assert inv_rows[pc_prod["id"]]["unit_mode"] == "PIECE"
    assert inv_rows[pc_prod["id"]]["boxes_in_stock"] == 0
    assert inv_rows[pc_prod["id"]]["pieces_in_stock"] == 4

    # Verify overview
    overview = client.get(f"/api/grocery/overview?branch_id={DEFAULT_GROCERY_BRANCH_ID}").json()
    assert overview["total_boxes"] == 4
    assert overview["total_pieces"] == 4

    # Verify movements
    mov_rows = client.get(f"/api/grocery/movements?branch_id={DEFAULT_GROCERY_BRANCH_ID}").json()
    box_movs = [m for m in mov_rows if m["product_id"] == box_prod["id"]]
    pc_movs = [m for m in mov_rows if m["product_id"] == pc_prod["id"]]
    assert [m["qty_change"] for m in box_movs] == [2, 2]
    assert box_movs[0]["unit_mode"] == "BOX"
    assert box_movs[0]["balance_after"] == 4
    assert [m["qty_change"] for m in pc_movs] == [2, 2]
    assert pc_movs[0]["unit_mode"] == "PIECE"
    assert pc_movs[0]["balance_after"] == 4


def test_purchase_batch_updates_selling_price_and_item_shipping(
    client, make_supplier
):
    sup = make_supplier("Batch Supplier")

    both_prod = client.post(
        "/api/grocery/products",
        json={
            "name": "Biscuit Pack",
            "sku_code": "BS-1",
            "unit_mode": "BOTH",
            "units_per_box": 10,
            "selling_price_box": 10000,
            "selling_price_piece": 1200,
        },
    ).json()

    batch_res = client.post(
        "/api/grocery/purchases/batch",
        json={
            "branch_id": DEFAULT_GROCERY_BRANCH_ID,
            "supplier_id": sup.id,
            "purchase_date": "2026-11-28",
            "freight_total": 1500,
            "items": [
                {
                    "product_id": both_prod["id"],
                    "boxes_qty": 2,
                    "pieces_qty": 0,
                    "price_per_box": 8000,
                    "price_per_piece": 850,
                    "freight_portion": 1500,
                    "selling_price_box": 11500,
                    "selling_price_piece": 1400,
                }
            ],
        },
    )
    assert batch_res.status_code == 200
    po = batch_res.json()["purchase_order_no"]

    inv_rows = client.get(f"/api/grocery/inventory?branch_id={DEFAULT_GROCERY_BRANCH_ID}").json()
    row = next(r for r in inv_rows if r["product_id"] == both_prod["id"])
    assert float(row["selling_price_box"]) == 11500.0
    assert float(row["selling_price_piece"]) == 1400.0

    purchases = client.get(f"/api/grocery/purchases?branch_id={DEFAULT_GROCERY_BRANCH_ID}").json()
    pur = next(p for p in purchases if p["purchase_order_no"] == po)
    assert float(pur["freight_total"]) == 1500.0
