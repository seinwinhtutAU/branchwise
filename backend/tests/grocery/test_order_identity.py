from sqlalchemy import text

from app.grocery.router import DEFAULT_GROCERY_BRANCH_ID


def test_identified_purchase_order_preserves_identity_on_replace_and_rejects_partial_delete(
    client, db_session, make_supplier, make_product,
):
    supplier = make_supplier("Identified supplier")
    products = [make_product("Identified A"), make_product("Identified B")]
    body = {
        "branch_id": DEFAULT_GROCERY_BRANCH_ID, "supplier_id": supplier.id, "purchase_date": "2026-11-27",
        "items": [{"product_id": p.id, "pieces_qty": 2, "price_per_piece": 100} for p in products],
    }
    response = client.post("/api/grocery/purchases/batch", json=body)
    assert response.status_code == 200
    created = response.json()
    detail = client.get("/api/grocery/purchase-order", params={"branch_id": DEFAULT_GROCERY_BRANCH_ID, "order_no": created["purchase_order_no"]})
    assert {row["order_id"] for row in detail.json()} == {created["order_id"]}
    by_id = client.get(f"/api/grocery/purchase-order/{created['order_id']}", params={"branch_id": DEFAULT_GROCERY_BRANCH_ID})
    assert by_id.status_code == 200
    assert {row["order_version"] for row in by_id.json()} == {1}
    assert client.delete(f"/api/grocery/purchases/{created['purchase_ids'][0]}").status_code == 409
    replaced = client.put(f"/api/grocery/purchase-order/{created['order_id']}", json=body)
    assert replaced.status_code == 200
    assert replaced.json()["order_id"] == created["order_id"]
    assert client.post("/api/grocery/purchases/batch-delete", json={"ids": replaced.json()["purchase_ids"]}).status_code == 200
    header = db_session.execute(text("SELECT status FROM grocery.grocery_purchase_orders WHERE id = :id"), {"id": created["order_id"]}).scalar_one()
    assert header == "voided"
    duplicate = client.post("/api/grocery/purchases/batch", json={**body, "purchase_order_no": created["purchase_order_no"]})
    assert duplicate.status_code == 409


def test_identified_sale_order_preserves_identity_on_replace(client, make_product):
    products = [make_product("Identified sale A"), make_product("Identified sale B")]
    body = {
        "branch_id": DEFAULT_GROCERY_BRANCH_ID, "sale_date": "2026-11-27",
        "items": [{"product_id": p.id, "pieces_sold": 1, "price_per_piece": 200} for p in products],
    }
    created = client.post("/api/grocery/sales/batch", json=body).json()
    detail = client.get("/api/grocery/sale-order", params={"branch_id": DEFAULT_GROCERY_BRANCH_ID, "order_no": created["sale_order_no"]})
    assert {row["order_id"] for row in detail.json()} == {created["order_id"]}
    assert client.get(f"/api/grocery/sale-order/{created['order_id']}", params={"branch_id": DEFAULT_GROCERY_BRANCH_ID}).status_code == 200
    assert client.post("/api/grocery/sales/batch-delete", json={"ids": created["sale_ids"][:1]}).status_code == 409
    replaced = client.put(f"/api/grocery/sale-order/{created['order_id']}", json=body)
    assert replaced.status_code == 200
    assert replaced.json()["order_id"] == created["order_id"]


def test_identified_sale_metadata_is_updated_as_one_complete_order(client, make_product):
    products = [make_product("Metadata A"), make_product("Metadata B")]
    created = client.post("/api/grocery/sales/batch", json={
        "branch_id": DEFAULT_GROCERY_BRANCH_ID, "sale_date": "2026-11-27",
        "items": [{"product_id": p.id, "pieces_sold": 1, "price_per_piece": 200} for p in products],
    }).json()
    endpoint = f"/api/grocery/sale-order/{created['order_id']}/metadata"
    body = {"branch_id": DEFAULT_GROCERY_BRANCH_ID, "customer_name": "Customer", "payment_method": "Cash",
            "payments": [{"id": item_id, "paid_amount": 100} for item_id in created["sale_ids"]]}
    incomplete = client.put(endpoint, json={**body, "payments": body["payments"][:1]})
    assert incomplete.status_code == 409
    invalid = client.put(endpoint, json={**body, "payments": [body["payments"][0], {"id": created["sale_ids"][1], "paid_amount": 999}]})
    assert invalid.status_code == 400
    detail_url = f"/api/grocery/sale-order/{created['order_id']}"
    before = client.get(detail_url, params={"branch_id": DEFAULT_GROCERY_BRANCH_ID}).json()
    assert all(row["customer_name"] is None for row in before)
    assert client.put(endpoint, json=body).status_code == 200
    after = client.get(detail_url, params={"branch_id": DEFAULT_GROCERY_BRANCH_ID}).json()
    assert all(row["customer_name"] == "Customer" and row["paid_amount"] == 100 for row in after)
    assert {row["order_version"] for row in after} == {2}


def test_inconsistent_line_order_number_blocks_read_and_replace(client, db_session, make_product):
    products = [make_product("Inconsistent A"), make_product("Inconsistent B")]
    body = {
        "branch_id": DEFAULT_GROCERY_BRANCH_ID, "sale_date": "2026-11-27",
        "items": [{"product_id": p.id, "pieces_sold": 1, "price_per_piece": 200} for p in products],
    }
    created = client.post("/api/grocery/sales/batch", json=body).json()
    db_session.execute(text("UPDATE grocery.grocery_sales SET sale_order_no = :no WHERE id = :id"),
                       {"no": "inconsistent", "id": created["sale_ids"][0]})
    db_session.commit()
    url = f"/api/grocery/sale-order/{created['order_id']}"
    assert client.get(url, params={"branch_id": DEFAULT_GROCERY_BRANCH_ID}).status_code == 409
    assert client.put(url, json=body).status_code == 409
    assert db_session.execute(text("SELECT count(*) FROM grocery.grocery_sales WHERE order_id = :id"),
                              {"id": created["order_id"]}).scalar_one() == 2
