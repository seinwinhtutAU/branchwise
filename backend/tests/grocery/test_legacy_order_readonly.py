from sqlalchemy import text

from app.grocery.router import DEFAULT_GROCERY_BRANCH_ID


def test_multi_product_orders_are_readonly_even_via_legacy_endpoints(client, db_session, make_product, make_supplier):
    supplier = make_supplier("Read only supplier")
    products = [make_product("Read only A"), make_product("Read only B")]
    purchase = client.post("/api/grocery/purchases/batch", json={
        "branch_id": DEFAULT_GROCERY_BRANCH_ID, "supplier_id": supplier.id,
        "purchase_date": "2026-11-27", "purchase_order_no": "P-READONLY",
        "items": [{"product_id": p.id, "pieces_qty": 2, "price_per_piece": 100} for p in products],
    }).json()
    sale = client.post("/api/grocery/sales/batch", json={
        "branch_id": DEFAULT_GROCERY_BRANCH_ID, "sale_date": "2026-11-27", "sale_order_no": "S-READONLY",
        "items": [{"product_id": p.id, "pieces_sold": 1, "price_per_piece": 200} for p in products],
    }).json()
    purchase_ids, sale_ids = purchase["purchase_ids"], sale["sale_ids"]
    # Simulate rows created before order identity existed.
    db_session.execute(text("UPDATE grocery.grocery_purchases SET order_id = NULL WHERE purchase_order_no = 'P-READONLY'"))
    db_session.execute(text("UPDATE grocery.grocery_sales SET order_id = NULL WHERE sale_order_no = 'S-READONLY'"))
    db_session.commit()
    before = client.get("/api/grocery/inventory", params={"branch_id": DEFAULT_GROCERY_BRANCH_ID}).json()

    assert client.put("/api/grocery/purchases/batch/P-READONLY", json={
        "branch_id": DEFAULT_GROCERY_BRANCH_ID, "supplier_id": supplier.id, "purchase_date": "2026-11-27",
        "items": [{"product_id": products[0].id, "pieces_qty": 3, "price_per_piece": 100}],
    }).status_code == 409
    assert client.put(f"/api/grocery/purchases/{purchase_ids[0]}", json={"pieces_qty": 1}).status_code == 409
    assert client.patch(f"/api/grocery/purchases/{purchase_ids[0]}/batch-dates", json={}).status_code == 409
    assert client.delete(f"/api/grocery/purchases/{purchase_ids[0]}").status_code == 409
    assert client.post("/api/grocery/purchases/batch-delete", json={"ids": purchase_ids}).status_code == 409
    assert client.put(f"/api/grocery/purchases/{purchase_ids[0]}/cover-image", params={"image_url": "x"}).status_code == 409
    assert client.delete(f"/api/grocery/purchases/{purchase_ids[0]}/images", params={"image_url": "x"}).status_code == 409
    assert client.post(f"/api/grocery/purchases/{purchase_ids[0]}/images", files={"file": ("a.png", b"a", "image/png")}).status_code == 409

    assert client.put("/api/grocery/sales/batch/S-READONLY", json={
        "branch_id": DEFAULT_GROCERY_BRANCH_ID, "sale_date": "2026-11-27",
        "items": [{"product_id": products[0].id, "pieces_sold": 1, "price_per_piece": 200}],
    }).status_code == 409
    assert client.put(f"/api/grocery/sales/{sale_ids[0]}", json={"customer_name": "Changed"}).status_code == 409
    assert client.delete(f"/api/grocery/sales/{sale_ids[0]}").status_code == 409
    assert client.post("/api/grocery/sales/batch-delete", json={"ids": sale_ids}).status_code == 409

    after = client.get("/api/grocery/inventory", params={"branch_id": DEFAULT_GROCERY_BRANCH_ID}).json()
    assert [(r["product_id"], r["boxes_in_stock"], r["pieces_in_stock"]) for r in before] == [
        (r["product_id"], r["boxes_in_stock"], r["pieces_in_stock"]) for r in after
    ]
    assert len(client.get("/api/grocery/purchase-order", params={"branch_id": DEFAULT_GROCERY_BRANCH_ID, "order_no": "P-READONLY"}).json()) == 2
    assert len(client.get("/api/grocery/sale-order", params={"branch_id": DEFAULT_GROCERY_BRANCH_ID, "order_no": "S-READONLY"}).json()) == 2


def test_unnumbered_legacy_record_is_readonly(client, db_session, make_product, make_supplier):
    product = make_product("Unnumbered item")
    supplier = make_supplier("Unnumbered supplier")
    purchase = client.post("/api/grocery/purchases", json={
        "branch_id": DEFAULT_GROCERY_BRANCH_ID, "product_id": product.id, "supplier_id": supplier.id,
        "purchase_date": "2026-11-27", "pieces_qty": 1, "price_per_piece": 100,
    }).json()
    db_session.execute(text("UPDATE grocery.grocery_purchases SET order_id = NULL, purchase_order_no = NULL WHERE id = :id"), {"id": purchase["purchase_id"]})
    db_session.commit()
    response = client.delete(f"/api/grocery/purchases/{purchase['purchase_id']}")
    assert response.status_code == 409
    assert "read-only" in response.json()["detail"]
