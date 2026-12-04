from fastapi.testclient import TestClient

from app.grocery.models import GroceryPaymentMethod


def test_categories_and_suppliers_get_and_put(client: TestClient, make_category, make_supplier):
    cat = make_category("Snacks")
    sup = make_supplier("Golden Trading")

    assert any(c["id"] == cat.id for c in client.get("/api/grocery/categories").json())
    assert any(s["id"] == sup.id for s in client.get("/api/grocery/suppliers").json())

    up_cat = client.put(f"/api/grocery/categories/{cat.id}", json={"name": "Crispy Snacks", "description": "Chips"})
    assert up_cat.status_code == 200
    assert up_cat.json()["name"] == "Crispy Snacks"

    up_sup = client.put(f"/api/grocery/suppliers/{sup.id}", json={"name": "Golden Lion"})
    assert up_sup.status_code == 200
    assert up_sup.json()["name"] == "Golden Lion"

    # Duplicate rename returns 400 cleanly instead of IntegrityError 500
    make_category("Drinks")
    assert client.put(f"/api/grocery/categories/{cat.id}", json={"name": "drinks"}).status_code == 400
    make_supplier("Silver Star")
    assert client.put(f"/api/grocery/suppliers/{sup.id}", json={"name": "silver star"}).status_code == 400


def test_cash_payment_method_cannot_be_modified_or_deleted_by_id(client: TestClient, db_session):
    cash = db_session.query(GroceryPaymentMethod).filter_by(name="Cash").first()
    assert cash is not None

    assert client.put(f"/api/grocery/payment-methods/{cash.id}", json={"name": "NotCash"}).status_code == 400
    assert client.delete(f"/api/grocery/payment-methods/{cash.id}").status_code == 400
    assert client.put("/api/grocery/payment-methods/CASH", json={"name": "NotCash"}).status_code == 400
    assert client.delete("/api/grocery/payment-methods/cash").status_code == 400


def test_payment_method_code_collision_returns_400(client: TestClient, db_session):
    r1 = client.post("/api/grocery/payment-methods", json={"name": "KBZ Pay", "code": "kpay"})
    assert r1.status_code == 200
    r2 = client.post("/api/grocery/payment-methods", json={"name": "Wave Pay", "code": "wave"})
    assert r2.status_code == 200

    # Updating Wave Pay to use existing code 'kpay' returns 400 instead of 500 IntegrityError
    upd = client.put(f"/api/grocery/payment-methods/{r2.json()['id']}", json={"name": "Wave Money", "code": "kpay"})
    assert upd.status_code == 400


def test_batch_delete_products_counts_only_active_items(client: TestClient, make_product):
    p_active = make_product("Active One", sku_code="ACT-1")
    p_archived = make_product("Already Archived", sku_code="ARC-1", is_active=False)

    res = client.post(
        "/api/grocery/products/batch-delete",
        json={"ids": [p_active.id, p_archived.id], "force": False},
    )
    assert res.status_code == 200
    data = res.json()
    assert data["deleted_count"] == 1
    assert data["deleted_ids"] == [p_active.id]
