import pytest
from datetime import date
from decimal import Decimal
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.orm import Session
from app.grocery.models import (
    GroceryCategory,
    GroceryProduct,
    GrocerySupplier,
    GroceryPaymentMethod,
    GroceryInventory,
    GroceryPurchase,
    GrocerySale,
    GroceryStockMovement,
)
from app.core.security import get_current_app_user
from app.grocery.router import DEFAULT_GROCERY_BRANCH_ID
from app.main import app
from app.models.branch import Branch
from app.models.user import User, UserRole

_PURCHASE_GENERATED_COLS = {"total_units_in", "goods_amount", "total_landed_cost", "cost_per_piece"}
_SALE_GENERATED_COLS = {"deducted_units", "total_amount", "debt_amount", "cost_amount", "profit"}


def _make_purchase(db_session: Session, **kwargs) -> GroceryPurchase:
    if db_session.bind and db_session.bind.dialect.name == "postgresql":
        for k in _PURCHASE_GENERATED_COLS:
            kwargs.pop(k, None)
    return GroceryPurchase(**kwargs)


def _make_sale(db_session: Session, **kwargs) -> GrocerySale:
    if db_session.bind and db_session.bind.dialect.name == "postgresql":
        for k in _SALE_GENERATED_COLS:
            kwargs.pop(k, None)
    return GrocerySale(**kwargs)


@pytest.fixture(autouse=True)
def _seed_default_branch(db_session: Session):
    """Enable SQLite FK enforcement and ensure the default grocery branch exists."""
    if db_session.bind and db_session.bind.dialect.name == "sqlite":
        db_session.execute(text("PRAGMA foreign_keys=ON"))
    if db_session.query(Branch.id).filter(Branch.id == DEFAULT_GROCERY_BRANCH_ID).first() is None:
        db_session.add(
            Branch(
                id=DEFAULT_GROCERY_BRANCH_ID,
                name="Demo Grocery",
                phone_number="090000000",
                address="Metro City",
            )
        )
        db_session.commit()


@pytest.fixture(autouse=True)
def _auth_grocery_user(request):
    """Authenticate test_grocery requests as a grocery user unless marked unauthenticated."""
    if "no_grocery_auth" in request.keywords:
        yield
        return
    grocery_user = User(
        id="grocery-test-user",
        name="Grocery Tester",
        email="grocery@example.com",
        role=UserRole.GROCERY_USER,
        branch_id=DEFAULT_GROCERY_BRANCH_ID,
    )
    app.dependency_overrides[get_current_app_user] = lambda: grocery_user
    try:
        yield
    finally:
        app.dependency_overrides.pop(get_current_app_user, None)


@pytest.mark.no_grocery_auth
def test_grocery_requires_authentication_and_role(client: TestClient, db_session: Session):
    # Unauthenticated request is rejected
    unauth = client.get("/api/grocery/meta")
    assert unauth.status_code == 401

    # Retail-only user is forbidden from grocery endpoints
    retail_user = User(
        id="retail-only-user",
        name="Retail User",
        email="retail@example.com",
        role=UserRole.RETAIL,
        branch_id=None,
    )
    app.dependency_overrides[get_current_app_user] = lambda: retail_user
    try:
        forbidden = client.get("/api/grocery/meta")
        assert forbidden.status_code == 403
    finally:
        app.dependency_overrides.pop(get_current_app_user, None)

    # Path traversal / invalid image filename is rejected
    bad_img = client.get("/api/grocery/images/products/..secret.png")
    assert bad_img.status_code == 400


def test_grocery_meta(client: TestClient, db_session: Session):
    cat = GroceryCategory(name="Instant Noodles", description="Noodles and Ramen")
    db_session.add(cat)
    db_session.commit()

    prod = GroceryProduct(
        category_id=cat.id,
        sku_code="SAM-01",
        name="Samyang Ramen",
        units_per_box=40,
        selling_price_box=Decimal("280000.00"),
        selling_price_piece=Decimal("7000.00"),
        image_url="/api/grocery/images/products/samyang.png",
        image_urls=["/api/grocery/images/products/samyang.png", "/api/grocery/images/products/samyang_side.png"],
    )
    db_session.add(prod)
    db_session.commit()

    # Query meta
    res = client.get("/api/grocery/meta")
    assert res.status_code == 200
    data = res.json()
    assert len(data["products"]) >= 1
    found_prod = next(p for p in data["products"] if p["id"] == prod.id)
    assert found_prod["name"] == "Samyang Ramen"
    assert found_prod["image_url"].startswith("/api/grocery/images/products/samyang.png?exp=")
    assert "sig=" in found_prod["image_url"]
    assert len(found_prod["image_urls"]) == 2
    assert any(u.startswith("/api/grocery/images/products/samyang.png?exp=") for u in found_prod["image_urls"])
    assert any(u.startswith("/api/grocery/images/products/samyang_side.png?exp=") for u in found_prod["image_urls"])

    # Test cover image change using the signed URL returned by /meta
    signed_side_url = next(
        u for u in found_prod["image_urls"] if "samyang_side.png" in u
    )
    res_cover = client.put(
        f"/api/grocery/products/{prod.id}/cover-image",
        params={"image_url": signed_side_url},
    )
    assert res_cover.status_code == 200
    cover_data = res_cover.json()
    assert cover_data["image_url"].startswith("/api/grocery/images/products/samyang_side.png?exp=")
    assert cover_data["image_urls"][0].startswith("/api/grocery/images/products/samyang_side.png?exp=")


def test_next_stock_code_and_product_crud(client: TestClient, db_session: Session):
    # Check next stock code default
    res = client.get("/api/grocery/next-stock-code")
    assert res.status_code == 200
    next_code = res.json()["next_stock_code"]
    assert next_code.startswith("BW-")

    # Create product without stock code (auto-assigns BW-1 or next)
    create_res = client.post("/api/grocery/products", json={
        "name": "Durian Crisp Cookie",
        "units_per_box": 12,
        "selling_price_box": 153600.0,
        "selling_price_piece": 12800.0,
    })
    assert create_res.status_code == 200
    created = create_res.json()
    assert created["name"] == "Durian Crisp Cookie"
    assert created["sku_code"].startswith("BW-")
    prod_id = created["id"]

    # Update product
    update_res = client.put(f"/api/grocery/products/{prod_id}", json={
        "name": "Durian Crisp Cookie (Premium)",
        "selling_price_box": 160000.0,
    })
    assert update_res.status_code == 200
    updated = update_res.json()
    assert updated["name"] == "Durian Crisp Cookie (Premium)"
    assert float(updated["selling_price_box"]) == 160000.0

    # Delete product
    del_res = client.delete(f"/api/grocery/products/{prod_id}")
    assert del_res.status_code == 200
    assert del_res.json()["success"] is True


def test_purchase_and_sale_crud_with_inventory(client: TestClient, db_session: Session):
    # Setup supplier & product
    supp = GrocerySupplier(name="Golden Star Trade")
    db_session.add(supp)
    db_session.commit()

    prod = GroceryProduct(
        sku_code="STK100",
        name="Butter Cookies Box",
        units_per_box=36,
        selling_price_box=Decimal("126000.00"),
        selling_price_piece=Decimal("3500.00"),
    )
    db_session.add(prod)
    db_session.commit()

    # Create purchase manually in DB
    purchase = _make_purchase(
        db_session,
        branch_id=DEFAULT_GROCERY_BRANCH_ID,
        product_id=prod.id,
        supplier_id=supp.id,
        purchase_date=date(2026, 11, 10),
        purchase_order_no="P-CRUD-1",
        operator_name="Manager",
        units_per_box_snapshot=36,
        boxes_qty=5,
        pieces_qty=0,
        total_units_in=180,
        price_per_box=Decimal("100000.00"),
        price_per_piece=Decimal("3000.00"),
        freight_total=Decimal("5000.00"),
        goods_amount=Decimal("500000.00"),
        total_landed_cost=Decimal("505000.00"),
        cost_per_piece=Decimal("2805.5556"),
    )
    db_session.add(purchase)
    inv = GroceryInventory(
        branch_id=DEFAULT_GROCERY_BRANCH_ID,
        product_id=prod.id,
        total_units=180, # 5 boxes * 36
    )
    db_session.add(inv)
    db_session.commit()

    # 1. Update purchase (increase from 5 boxes to 6 boxes = +36 units)
    upd_res = client.put(f"/api/grocery/purchases/{purchase.id}", json={
        "boxes_qty": 6,
        "price_per_piece": 2900.0,
    })
    assert upd_res.status_code == 200
    db_session.refresh(inv)
    assert inv.total_units == 216 # 6 boxes * 36

    # 2. Delete purchase (reverse inventory back)
    del_res = client.delete(f"/api/grocery/purchases/{purchase.id}")
    assert del_res.status_code == 200
    db_session.refresh(inv)
    assert inv.total_units == 0 # Reversing 6 boxes brings back to 0

    # 3. Create sale in DB
    inv.total_units = 100
    db_session.commit()

    sale = _make_sale(
        db_session,
        branch_id=DEFAULT_GROCERY_BRANCH_ID,
        product_id=prod.id,
        sale_date=date(2026, 11, 11),
        sale_order_no="S-CRUD-1",
        operator_name="Cashier",
        customer_name="Aung Aung",
        payment_method="Cash",
        units_per_box_snapshot=36,
        boxes_sold=1,
        pieces_sold=4,
        deducted_units=40,
        price_per_box=Decimal("126000.00"),
        price_per_piece=Decimal("3500.00"),
        total_amount=Decimal("140000.00"),
        paid_amount=Decimal("100000.00"),
        debt_amount=Decimal("40000.00"),
        cost_per_piece_snapshot=Decimal("2805.5556"),
        cost_amount=Decimal("112222.22"),
        profit=Decimal("27777.78"),
    )
    db_session.add(sale)
    inv.total_units = 60 # 100 - 40
    db_session.commit()

    # Update sale
    sale_upd = client.put(f"/api/grocery/sales/{sale.id}", json={
        "customer_name": "Aung Aung (VIP)",
        "paid_amount": 140000.0,
    })
    assert sale_upd.status_code == 200
    db_session.refresh(sale)
    assert sale.customer_name == "Aung Aung (VIP)"
    assert sale.debt_amount == Decimal("0.00")

    # Delete / Void sale (restores 40 deducted units back to inventory)
    sale_del = client.delete(f"/api/grocery/sales/{sale.id}")
    assert sale_del.status_code == 200
    db_session.refresh(inv)
    assert inv.total_units == 100 # Restored from 60 to 100!


def test_category_create_and_batch_delete(client: TestClient, db_session: Session):
    # 1. Category Creation
    cat_res = client.post("/api/grocery/categories", json={
        "name": "Organic Beverages",
        "description": "Healthy cold-pressed teas and juices",
    })
    assert cat_res.status_code == 200
    cat_data = cat_res.json()
    assert cat_data["name"] == "Organic Beverages"
    cat_id = cat_data["id"]

    # Duplicate category name rejection
    dup_res = client.post("/api/grocery/categories", json={"name": "Organic Beverages"})
    assert dup_res.status_code == 400

    # 2. Batch Delete Products
    p1 = GroceryProduct(name="Batch Prod 1", units_per_box=1, category_id=cat_id)
    p2 = GroceryProduct(name="Batch Prod 2", units_per_box=1, category_id=cat_id)
    db_session.add_all([p1, p2])
    db_session.commit()

    del_res = client.post("/api/grocery/products/batch-delete", json={"ids": [p1.id, p2.id]})
    assert del_res.status_code == 200
    assert del_res.json()["deleted_count"] == 2

    # 3. Batch Delete Purchases
    supp = GrocerySupplier(name="Batch Supplier")
    db_session.add(supp)
    db_session.commit()
    p3 = GroceryProduct(name="Batch Pur Prod", units_per_box=10)
    db_session.add(p3)
    db_session.commit()

    inv = GroceryInventory(branch_id=DEFAULT_GROCERY_BRANCH_ID, product_id=p3.id, total_units=100)
    db_session.add(inv)
    pur1 = _make_purchase(
        db_session,
        branch_id=DEFAULT_GROCERY_BRANCH_ID,
        product_id=p3.id,
        supplier_id=supp.id,
        purchase_date=date(2026, 11, 10),
        purchase_order_no="P-BATCH-DELETE-1",
        operator_name="Manager",
        units_per_box_snapshot=10,
        boxes_qty=2, # 20 units
        pieces_qty=5, # 5 units -> total 25
        total_units_in=25,
        price_per_box=Decimal("10000.00"),
        goods_amount=Decimal("20000.00"),
        total_landed_cost=Decimal("20000.00"),
        cost_per_piece=Decimal("800.00"),
    )
    db_session.add(pur1)
    db_session.commit()

    bpur_res = client.post("/api/grocery/purchases/batch-delete", json={"ids": [pur1.id]})
    assert bpur_res.status_code == 200
    assert bpur_res.json()["deleted_count"] == 1
    db_session.refresh(inv)
    assert inv.total_units == 75 # 100 - 25

    # 4. Batch Delete Sales
    sale1 = _make_sale(
        db_session,
        branch_id=DEFAULT_GROCERY_BRANCH_ID,
        product_id=p3.id,
        sale_date=date(2026, 11, 11),
        sale_order_no="S-BATCH-DELETE-1",
        operator_name="Cashier",
        payment_method="Cash",
        units_per_box_snapshot=10,
        boxes_sold=1, # 10 units
        pieces_sold=2, # 2 units -> total 12 units
        deducted_units=12,
        price_per_box=Decimal("15000.00"),
        price_per_piece=Decimal("1800.00"),
        total_amount=Decimal("18600.00"),
        paid_amount=Decimal("18600.00"),
        debt_amount=Decimal("0.00"),
        cost_per_piece_snapshot=Decimal("800.00"),
        cost_amount=Decimal("9600.00"),
        profit=Decimal("9000.00"),
    )
    db_session.add(sale1)
    db_session.commit()

    bsale_res = client.post("/api/grocery/sales/batch-delete", json={"ids": [sale1.id]})
    assert bsale_res.status_code == 200
    assert bsale_res.json()["deleted_count"] == 1
    db_session.refresh(inv)
    assert inv.total_units == 87 # 75 + 12 restored


def test_inventory_adjust_and_product_batches(client: TestClient, db_session: Session):
    supp = GrocerySupplier(name="Batch Supplier Co")
    db_session.add(supp)
    db_session.commit()

    prod = GroceryProduct(
        sku_code="STK-ADJ",
        name="Adjustable Tea",
        units_per_box=10,
        selling_price_box=Decimal("15000.00"),
        selling_price_piece=Decimal("1500.00"),
    )
    db_session.add(prod)
    db_session.commit()

    inv = GroceryInventory(
        branch_id=DEFAULT_GROCERY_BRANCH_ID,
        product_id=prod.id,
        total_units=50,
        avg_cost_per_piece=Decimal("1000.00"),
    )
    db_session.add(inv)
    db_session.commit()

    # 1. Test Stock Adjustment (Admin-only)
    client.app.dependency_overrides[get_current_app_user] = lambda: User(
        id="grocery-admin-test",
        name="Grocery Admin",
        email="admin@example.com",
        role=UserRole.ADMIN,
        branch_id=DEFAULT_GROCERY_BRANCH_ID,
    )
    adj_res = client.post("/api/grocery/inventory/adjust", json={
        "branch_id": DEFAULT_GROCERY_BRANCH_ID,
        "product_id": prod.id,
        "adjusted_units": 45,
        "reason": "Physical count: 5 pieces damaged",
        "operator_name": "Auditor",
    })
    assert adj_res.status_code == 200
    adj_data = adj_res.json()
    assert adj_data["old_units"] == 50
    assert adj_data["new_units"] == 45
    assert adj_data["qty_change"] == -5

    # Check movement record
    mov = (
        db_session.query(GroceryStockMovement)
        .filter(
            GroceryStockMovement.product_id == prod.id,
            GroceryStockMovement.ref_type == "ADJUSTMENT",
        )
        .first()
    )
    assert mov is not None
    assert mov.qty_change == -5
    assert mov.balance_after == 45

    # 2. Test Product Batches
    pur1 = _make_purchase(
        db_session,
        branch_id=DEFAULT_GROCERY_BRANCH_ID,
        product_id=prod.id,
        supplier_id=supp.id,
        purchase_date=date(2026, 1, 10),
        purchase_order_no="P-DATES-1",
        manufacture_date=date(2025, 12, 1),
        expire_date=date(2026, 12, 1),
        units_per_box_snapshot=10,
        boxes_qty=3,
        pieces_qty=0,
        total_units_in=30,
        price_per_box=Decimal("10000.00"),
        goods_amount=Decimal("30000.00"),
        total_landed_cost=Decimal("30000.00"),
        cost_per_piece=Decimal("1000.00"),
    )
    db_session.add(pur1)
    db_session.commit()

    batches_res = client.get(f"/api/grocery/products/{prod.id}/batches?branch_id={DEFAULT_GROCERY_BRANCH_ID}")
    assert batches_res.status_code == 200
    batches = batches_res.json()
    assert len(batches) == 1
    assert batches[0]["boxes_qty"] == 3
    assert batches[0]["expire_date"] == "2026-12-01"

    # 3. Test Batch Date Backfilling / Updating
    patch_res = client.patch(f"/api/grocery/purchases/{pur1.id}/batch-dates", json={
        "manufacture_date": "2026-01-01",
        "expire_date": "2026-10-15",
    })
    assert patch_res.status_code == 200
    patch_data = patch_res.json()
    assert patch_data["expire_date"] == "2026-10-15"
    assert patch_data["earliest_expire_date"] == "2026-10-15"
    db_session.refresh(inv)
    assert str(inv.earliest_expire_date) == "2026-10-15"

    # 4. Test Backfill Missing Stock Codes
    prod_no_code = GroceryProduct(name="Legacy No Code Item", units_per_box=6, sku_code=None)
    db_session.add(prod_no_code)
    db_session.commit()
    bf_res = client.post("/api/grocery/products/backfill-stock-codes")
    assert bf_res.status_code == 200
    assert bf_res.json()["updated_count"] >= 1
    db_session.refresh(prod_no_code)
    assert prod_no_code.sku_code is not None and prod_no_code.sku_code.startswith("BW-")


def test_grocery_general_cost_and_daily_closing(client: TestClient, db_session: Session):
    today_str = "2026-11-27"

    # 1. Test General Cost Creation
    cost_res = client.post("/api/grocery/general-costs", json={
        "branch_id": DEFAULT_GROCERY_BRANCH_ID,
        "cost_date": today_str,
        "category": "Freight & Delivery",
        "amount": 5000.0,
        "payment_method": "Cash",
        "description": "Tricycle delivery fee",
        "operator_name": "Sein",
    })
    assert cost_res.status_code == 201
    cost_data = cost_res.json()
    assert cost_data["category"] == "Freight & Delivery"
    assert float(cost_data["amount"]) == 5000.0
    cost_id = cost_data["id"]

    # 2. Test Listing General Costs
    list_res = client.get(f"/api/grocery/general-costs?branch_id={DEFAULT_GROCERY_BRANCH_ID}")
    assert list_res.status_code == 200
    items = list_res.json()
    assert len(items) >= 1
    assert any(c["id"] == cost_id for c in items)

    # 3. Test Updating General Cost
    put_res = client.put(f"/api/grocery/general-costs/{cost_id}", json={
        "amount": 6000.0,
        "description": "Updated tricycle fee",
    })
    assert put_res.status_code == 200
    assert float(put_res.json()["amount"]) == 6000.0
    assert put_res.json()["description"] == "Updated tricycle fee"

    # Add a mock sale to test reconciliation preview
    cat = GroceryCategory(name="Closing Category")
    db_session.add(cat)
    db_session.commit()
    prod = GroceryProduct(name="Closing Product", category_id=cat.id, units_per_box=1)
    db_session.add(prod)
    db_session.commit()

    sale1 = _make_sale(
        db_session,
        branch_id=DEFAULT_GROCERY_BRANCH_ID,
        product_id=prod.id,
        sale_date=date(2026, 11, 27),
        payment_method="Cash",
        units_per_box_snapshot=1,
        boxes_sold=0,
        pieces_sold=1,
        price_per_box=Decimal("0.00"),
        price_per_piece=Decimal("20000.00"),
        deducted_units=1,
        total_amount=Decimal("20000.00"),
        paid_amount=Decimal("20000.00"),
        debt_amount=Decimal("0.00"),
        cost_per_piece_snapshot=Decimal("10000.00"),
        cost_amount=Decimal("10000.00"),
        profit=Decimal("10000.00"),
    )
    sale2 = _make_sale(
        db_session,
        branch_id=DEFAULT_GROCERY_BRANCH_ID,
        product_id=prod.id,
        sale_date=date(2026, 11, 27),
        payment_method="KPay",
        units_per_box_snapshot=1,
        boxes_sold=0,
        pieces_sold=1,
        price_per_box=Decimal("0.00"),
        price_per_piece=Decimal("15000.00"),
        deducted_units=1,
        total_amount=Decimal("15000.00"),
        paid_amount=Decimal("15000.00"),
        debt_amount=Decimal("0.00"),
        cost_per_piece_snapshot=Decimal("10000.00"),
        cost_amount=Decimal("10000.00"),
        profit=Decimal("5000.00"),
    )
    db_session.add_all([sale1, sale2])
    db_session.commit()

    # 4. Test Closing Preview
    prev_res = client.get(f"/api/grocery/closings/preview?branch_id={DEFAULT_GROCERY_BRANCH_ID}&closing_date={today_str}")
    assert prev_res.status_code == 200
    prev_data = prev_res.json()
    assert float(prev_data["system_cash_sales"]) == 20000.0
    assert float(prev_data["system_online_sales"]) == 15000.0
    assert float(prev_data["cash_expenses"]) == 6000.0
    assert float(prev_data["expected_cash_drawer"]) == 14000.0 # 20000 - 6000

    # 5. Test Saving Daily Closing with Denominations and Online breakdown
    # Denominations: 50, 100, 200, 500, 1000, 5000, 10000, 100000
    # Let cash count be: 10000 x 1 (10000) + 1000 x 4 (4000) = 14000 Ks
    closing_res = client.post("/api/grocery/daily-closings", json={
        "branch_id": DEFAULT_GROCERY_BRANCH_ID,
        "closing_date": today_str,
        "operator_name": "Cashier-1",
        "cash_breakdown": {
            "50": 0,
            "100": 0,
            "200": 0,
            "500": 0,
            "1000": 4,
            "5000": 0,
            "10000": 1,
            "100000": 0,
        },
        "cash_total": 14000.0,
        "online_breakdown": {
            "KPay": 15000.0,
        },
        "online_total": 15000.0,
        "notes": "All balanced",
    })
    assert closing_res.status_code == 201
    closing_data = closing_res.json()
    assert float(closing_data["cash_difference"]) == 0.0 # 14000 - 14000
    assert float(closing_data["online_difference"]) == 0.0 # 15000 - 15000
    assert float(closing_data["total_difference"]) == 0.0
    closing_id = closing_data["id"]

    # 5b. Test Updating Daily Closing (Edit Mode)
    upd_closing_res = client.put(f"/api/grocery/daily-closings/{closing_id}", json={
        "cash_breakdown": {
            "10000": 1,
            "5000": 1,
        },
        "cash_total": 15000.0,
        "online_breakdown": {
            "KPay": 15000.0,
        },
        "online_total": 15000.0,
        "notes": "Updated recount (+1000 over)",
    })
    assert upd_closing_res.status_code == 200
    upd_closing_data = upd_closing_res.json()
    assert float(upd_closing_data["cash_total"]) == 15000.0
    assert float(upd_closing_data["cash_difference"]) == 1000.0 # 15000 - 14000
    assert float(upd_closing_data["total_difference"]) == 1000.0
    assert upd_closing_data["notes"] == "Updated recount (+1000 over)"

    # 5c. Test Updating General Cost
    upd_cost_res = client.put(f"/api/grocery/general-costs/{cost_id}", json={
        "amount": 7500.0,
        "description": "Adjusted bag price",
    })
    assert upd_cost_res.status_code == 200
    assert float(upd_cost_res.json()["amount"]) == 7500.0

    # 6. Test Listing Closings
    closings_list = client.get(f"/api/grocery/daily-closings?branch_id={DEFAULT_GROCERY_BRANCH_ID}").json()
    assert len(closings_list) >= 1
    assert any(c["id"] == closing_id for c in closings_list)

    # 7. Test Deleting Closing
    del_res = client.delete(f"/api/grocery/daily-closings/{closing_id}")
    assert del_res.status_code == 200
    assert del_res.json()["deleted_id"] == closing_id

    # 8. Test Deleting General Cost
    del_cost_res = client.delete(f"/api/grocery/general-costs/{cost_id}")
    assert del_cost_res.status_code == 200


def test_payment_method_crud(client: TestClient, db_session: Session):
    # 1. Add new payment method
    res = client.post("/api/grocery/payment-methods", json={"name": "WavePay Test"})
    assert res.status_code == 200
    created = res.json()
    assert created["name"] == "WavePay Test"
    assert created["is_active"] is True

    # 2. Cannot modify Cash
    res_mod_cash = client.put("/api/grocery/payment-methods/Cash", json={"name": "Cash Modified"})
    assert res_mod_cash.status_code == 400
    assert "cannot be modified" in res_mod_cash.json()["detail"]

    # 3. Update / Rename custom payment method
    res_mod = client.put("/api/grocery/payment-methods/WavePay%20Test", json={"name": "WaveMoney Renamed"})
    assert res_mod.status_code == 200
    assert res_mod.json()["name"] == "WaveMoney Renamed"

    # 4. Cannot delete Cash
    res_del_cash = client.delete("/api/grocery/payment-methods/Cash")
    assert res_del_cash.status_code == 400
    assert "cannot be deleted" in res_del_cash.json()["detail"]

    # 5. Delete custom payment method by name
    res_del = client.delete("/api/grocery/payment-methods/WaveMoney%20Renamed")
    assert res_del.status_code == 200

    # 6. Confirm it is not in active methods
    res_list = client.get("/api/grocery/payment-methods")
    assert res_list.status_code == 200
    names = [m["name"] for m in res_list.json()]
    assert "WavePay Test" not in names
    assert "WaveMoney Renamed" not in names


def test_daily_closing_single_record_upsert(client: TestClient, db_session: Session):
    """Enforce strictly 1 closing record per day per branch via UPSERT."""
    test_date = "2026-11-25"
    payload1 = {
        "branch_id": DEFAULT_GROCERY_BRANCH_ID,
        "closing_date": test_date,
        "starting_cash": 50000.0,
        "cash_breakdown": {"10000": 5},
        "cash_total": 50000.0,
        "online_breakdown": {},
        "online_total": 0.0,
        "notes": "First closing count",
    }
    r1 = client.post("/api/grocery/daily-closings", json=payload1)
    assert r1.status_code == 201
    id1 = r1.json()["id"]

    # Post again for the same date with different counted total
    payload2 = {
        "branch_id": DEFAULT_GROCERY_BRANCH_ID,
        "closing_date": test_date,
        "starting_cash": 50000.0,
        "cash_breakdown": {"10000": 6},
        "cash_total": 60000.0,
        "online_breakdown": {},
        "online_total": 0.0,
        "notes": "Updated recount",
    }
    r2 = client.post("/api/grocery/daily-closings", json=payload2)
    assert r2.status_code == 201
    id2 = r2.json()["id"]

    # Must be the exact same record updated in place (no duplicate)
    assert id1 == id2
    assert float(r2.json()["cash_total"]) == 60000.0
    assert r2.json()["notes"] == "Updated recount"

    # Verify query for this branch returns strictly 1 closing for this date
    closings = client.get(f"/api/grocery/daily-closings?branch_id={DEFAULT_GROCERY_BRANCH_ID}").json()
    matching = [c for c in closings if c["closing_date"] == test_date]
    assert len(matching) == 1


def test_grocery_batch_purchases_and_sales(client: TestClient, db_session: Session):
    """Test atomic batch stock in and atomic batch checkout with images and proration."""
    supp = GrocerySupplier(name="Batch Supplier Co")
    db_session.add(supp)
    db_session.commit()

    prod_a = GroceryProduct(
        sku_code="BATCH-01",
        name="Batch Item Alpha",
        units_per_box=10,
        selling_price_box=Decimal("50000.00"),
        selling_price_piece=Decimal("5500.00"),
    )
    prod_b = GroceryProduct(
        sku_code="BATCH-02",
        name="Batch Item Beta",
        units_per_box=20,
        selling_price_box=Decimal("80000.00"),
        selling_price_piece=Decimal("4500.00"),
    )
    db_session.add_all([prod_a, prod_b])
    db_session.commit()

    # 1. Batch Stock In (Purchase)
    batch_pur_payload = {
        "branch_id": DEFAULT_GROCERY_BRANCH_ID,
        "supplier_id": supp.id,
        "purchase_date": "2026-11-20",
        "operator_name": "Test Manager",
        "freight_total": 3000.0,
        "image_url": "/api/grocery/images/receipt1.jpg",
        "image_urls": ["/api/grocery/images/receipt1.jpg", "/api/grocery/images/receipt2.jpg"],
        "items": [
            {
                "product_id": prod_a.id,
                "boxes_qty": 2,
                "pieces_qty": 5,
                "price_per_box": 40000.0,
                "price_per_piece": 4000.0,
            },
            {
                "product_id": prod_b.id,
                "boxes_qty": 1,
                "pieces_qty": 0,
                "price_per_box": 60000.0,
                "price_per_piece": 3000.0,
            },
        ],
    }
    pur_res = client.post("/api/grocery/purchases/batch", json=batch_pur_payload)
    assert pur_res.status_code == 200
    pur_data = pur_res.json()
    assert pur_data["success"] is True
    assert pur_data["count"] == 2

    # Check inventory was credited
    inv_a = db_session.query(GroceryInventory).filter(
        GroceryInventory.branch_id == DEFAULT_GROCERY_BRANCH_ID,
        GroceryInventory.product_id == prod_a.id
    ).first()
    assert inv_a is not None
    assert inv_a.total_units == 25  # 2 * 10 + 5

    # 2. Batch Sale (Checkout)
    batch_sale_payload = {
        "branch_id": DEFAULT_GROCERY_BRANCH_ID,
        "sale_date": "2026-11-20",
        "operator_name": "Test Cashier",
        "customer_name": "VIP Customer",
        "payment_method": "KPay",
        "sale_order_no": "ORD-TEST-001",
        "discount_amount": 5000.0,
        "image_urls": ["/api/grocery/images/kpay_slip.jpg"],
        "items": [
            {
                "product_id": prod_a.id,
                "boxes_sold": 1,
                "pieces_sold": 2,
                "price_per_box": 50000.0,
                "price_per_piece": 5500.0,
                "paid_amount": 55000.0,
            },
            {
                "product_id": prod_b.id,
                "boxes_sold": 0,
                "pieces_sold": 5,
                "price_per_box": 80000.0,
                "price_per_piece": 4500.0,
                "paid_amount": 22500.0,
            },
        ],
    }
    sale_res = client.post("/api/grocery/sales/batch", json=batch_sale_payload)
    assert sale_res.status_code == 200
    sale_data = sale_res.json()
    assert sale_data["success"] is True
    assert sale_data["count"] == 2
    assert sale_data["sale_order_no"] == "ORD-TEST-001"

    # Check inventory was deducted and discount reduced net total_amount / debt
    db_session.refresh(inv_a)
    assert inv_a.total_units == 13  # 25 - (1 * 10 + 2)
    sale_rows = (
        db_session.query(GrocerySale)
        .filter(GrocerySale.sale_order_no == "ORD-TEST-001")
        .all()
    )
    assert len(sale_rows) == 2
    assert sum(float(r.discount_amount) for r in sale_rows) == pytest.approx(5000.0)
    assert sum(float(r.total_amount) for r in sale_rows) < 60000.0 + 22500.0


def test_product_soft_delete_preserves_history(client: TestClient, db_session: Session):
    """Deleting a product with sales/purchases soft-deletes it without harming historical records."""
    prod = GroceryProduct(name="Archived Snack", units_per_box=12, selling_price_box=12000, selling_price_piece=1000)
    db_session.add(prod)
    db_session.flush()
    db_session.add(GroceryInventory(branch_id=DEFAULT_GROCERY_BRANCH_ID, product_id=prod.id, total_units=20, avg_cost_per_piece=800))
    db_session.commit()
    db_session.refresh(prod)

    sale_res = client.post("/api/grocery/sales/batch", json={
        "branch_id": DEFAULT_GROCERY_BRANCH_ID,
        "sale_date": "2026-11-20",
        "payment_method": "Cash",
        "items": [{
            "product_id": prod.id,
            "boxes_sold": 0,
            "pieces_sold": 2,
            "price_per_box": 12000,
            "price_per_piece": 1000,
            "paid_amount": 2000,
        }],
    })
    assert sale_res.status_code == 200

    del_res = client.delete(f"/api/grocery/products/{prod.id}")
    assert del_res.status_code == 200
    assert del_res.json()["soft_deleted"] is True

    # Product is marked inactive in DB (hidden from active bootstrap & inventory)
    db_session.expire_all()
    archived = db_session.query(GroceryProduct).filter(GroceryProduct.id == prod.id).first()
    assert archived is not None
    assert archived.is_active is False

    # Historical sale record is still intact
    sales_rows = db_session.query(GrocerySale).filter(GrocerySale.product_id == prod.id).all()
    assert len(sales_rows) == 1
    assert sales_rows[0].pieces_sold == 2


def test_product_unique_name_and_archived_restore(client: TestClient, db_session: Session):
    """Creating/updating duplicate product names is blocked, and archived names return 409 with restore support."""
    r1 = client.post("/api/grocery/products", json={
        "name": "Unique Noodle",
        "units_per_box": 12,
        "selling_price_box": 12000,
        "selling_price_piece": 1000,
    })
    assert r1.status_code == 200
    p1_id = r1.json()["id"]

    # Duplicate active name on create (case-insensitive & whitespace)
    dup_res = client.post("/api/grocery/products", json={
        "name": "  unique noodle ",
        "units_per_box": 12,
    })
    assert dup_res.status_code == 400
    assert dup_res.json()["detail"]["code"] == "DUPLICATE_PRODUCT_NAME"

    # Create second product and try renaming it to first product's name
    r2 = client.post("/api/grocery/products", json={"name": "Second Noodle", "units_per_box": 12})
    assert r2.status_code == 200
    p2_id = r2.json()["id"]

    upd_dup = client.put(f"/api/grocery/products/{p2_id}", json={"name": "Unique Noodle"})
    assert upd_dup.status_code == 400
    assert upd_dup.json()["detail"]["code"] == "DUPLICATE_PRODUCT_NAME"

    # Soft-delete first product
    del_res = client.delete(f"/api/grocery/products/{p1_id}")
    assert del_res.status_code == 200

    # Creating a product with the same name as the archived product returns 409 ARCHIVED_PRODUCT_EXISTS
    arch_conflict = client.post("/api/grocery/products", json={"name": "Unique Noodle", "units_per_box": 12})
    assert arch_conflict.status_code == 409
    assert arch_conflict.json()["detail"]["code"] == "ARCHIVED_PRODUCT_EXISTS"
    assert arch_conflict.json()["detail"]["archived_product"]["id"] == p1_id

    # Archived list contains p1
    arch_list = client.get(f"/api/grocery/products/archived?branch_id={DEFAULT_GROCERY_BRANCH_ID}")
    assert arch_list.status_code == 200
    assert any(p["id"] == p1_id for p in arch_list.json())

    # Restore p1
    rest_res = client.post(f"/api/grocery/products/{p1_id}/restore")
    assert rest_res.status_code == 200
    assert rest_res.json()["id"] == p1_id

    db_session.expire_all()
    restored = db_session.query(GroceryProduct).filter(GroceryProduct.id == p1_id).first()
    assert restored.is_active is True


def test_bound_category_supplier_payment_method_cannot_be_deleted(client: TestClient, db_session: Session):
    """Categories, suppliers, and payment methods with bound records cannot be deleted."""
    # 1. Category bound to product
    cat = GroceryCategory(name="Bound Cat")
    supp = GrocerySupplier(name="Bound Supp")
    db_session.add_all([cat, supp])
    db_session.commit()
    db_session.refresh(cat)
    db_session.refresh(supp)

    prod = GroceryProduct(name="Bound Prod", category_id=cat.id, units_per_box=10, selling_price_box=10000, selling_price_piece=1000)
    db_session.add(prod)
    db_session.flush()
    db_session.add(GroceryInventory(branch_id=DEFAULT_GROCERY_BRANCH_ID, product_id=prod.id, total_units=20, avg_cost_per_piece=800))
    db_session.commit()

    cat_del = client.delete(f"/api/grocery/categories/{cat.id}")
    assert cat_del.status_code == 400
    assert cat_del.json()["detail"]["code"] == "CATEGORY_IN_USE"

    # 2. Supplier bound to purchase
    pur_res = client.post("/api/grocery/purchases/batch", json={
        "branch_id": DEFAULT_GROCERY_BRANCH_ID,
        "supplier_id": supp.id,
        "purchase_date": "2026-11-20",
        "items": [{
            "product_id": prod.id,
            "boxes_qty": 1,
            "pieces_qty": 0,
            "price_per_box": 8000,
            "price_per_piece": 800,
        }],
    })
    assert pur_res.status_code == 200

    supp_del = client.delete(f"/api/grocery/suppliers/{supp.id}")
    assert supp_del.status_code == 400
    assert supp_del.json()["detail"]["code"] == "SUPPLIER_IN_USE"

    # 3. Payment method bound to sale
    pm_res = client.post("/api/grocery/payment-methods", json={"name": "BoundPay"})
    assert pm_res.status_code == 200

    sale_res = client.post("/api/grocery/sales/batch", json={
        "branch_id": DEFAULT_GROCERY_BRANCH_ID,
        "sale_date": "2026-11-20",
        "payment_method": "BoundPay",
        "items": [{
            "product_id": prod.id,
            "boxes_sold": 0,
            "pieces_sold": 1,
            "price_per_box": 10000,
            "price_per_piece": 1000,
            "paid_amount": 1000,
        }],
    })
    assert sale_res.status_code == 200

    pm_del = client.delete("/api/grocery/payment-methods/BoundPay")
    assert pm_del.status_code == 400
    assert pm_del.json()["detail"]["code"] == "PAYMENT_METHOD_IN_USE"

    # 4. Unbound category and supplier can be deleted
    free_cat = client.post("/api/grocery/categories", json={"name": "Free Cat"}).json()
    assert client.delete(f"/api/grocery/categories/{free_cat['id']}").status_code == 200
    free_supp = client.post("/api/grocery/suppliers", json={"name": "Free Supp"}).json()
    assert client.delete(f"/api/grocery/suppliers/{free_supp['id']}").status_code == 200


def test_update_inventory_dates_without_stock_movement(client: TestClient, db_session: Session):
    """Setting/clearing MFG & EXP dates updates GroceryInventory without creating an adjustment movement."""
    prod = GroceryProduct(name="Date Test Snack", units_per_box=12, selling_price_box=12000, selling_price_piece=1000)
    db_session.add(prod)
    db_session.commit()
    db_session.refresh(prod)

    res = client.put("/api/grocery/inventory/dates", json={
        "branch_id": DEFAULT_GROCERY_BRANCH_ID,
        "product_id": prod.id,
        "manufacture_date": "2026-04-02",
        "expire_date": "2028-04-02",
    })
    assert res.status_code == 200
    data = res.json()
    assert data["manufacture_date"] == "2026-04-02"
    assert data["expire_date"] == "2028-04-02"

    # No adjustment movement was created
    movs = db_session.query(GroceryStockMovement).filter(GroceryStockMovement.product_id == prod.id).all()
    assert len(movs) == 0

    # Clear dates
    clear_res = client.put("/api/grocery/inventory/dates", json={
        "branch_id": DEFAULT_GROCERY_BRANCH_ID,
        "product_id": prod.id,
        "manufacture_date": None,
        "expire_date": None,
    })
    assert clear_res.status_code == 200
    assert clear_res.json()["manufacture_date"] is None
    assert clear_res.json()["expire_date"] is None


def test_grocery_media_requires_valid_hmac_signature(client: TestClient, monkeypatch):
    """Unsigned, tampered, or expired HMAC signatures on grocery media URLs are rejected with 403."""
    import importlib
    from app.core.media_hmac import sign_media_path

    class _FakeStorage:
        is_configured = True

        def download_file_bytes(self, key: str):
            return (b"img-bytes", "image/png") if key == "grocery/products/test.png" else None

    grocery_router_mod = importlib.import_module("app.grocery.router")
    monkeypatch.setattr(grocery_router_mod, "get_storage_service", lambda: _FakeStorage())

    # Unsigned request is rejected
    assert client.get("/api/grocery/images/products/test.png").status_code == 403
    # Tampered signature is rejected
    assert client.get("/api/grocery/images/products/test.png?exp=9999999999&sig=bad").status_code == 403
    # Expired signature is rejected
    assert client.get("/api/grocery/images/products/test.png?exp=1&sig=bad").status_code == 403

    # Valid signed URL succeeds
    signed = sign_media_path("/api/grocery/images/products/test.png")
    ok = client.get(signed)
    assert ok.status_code == 200
    assert ok.content == b"img-bytes"


def test_atomic_batch_replace_purchase_and_sale(client: TestClient, db_session: Session):
    """PUT .../batch/{order_no} atomically replaces an order and rolls back on failure."""
    sup = GrocerySupplier(name="Atomic Sup")
    prod = GroceryProduct(name="Atomic Item", units_per_box=10, selling_price_box=20000, selling_price_piece=2500)
    db_session.add_all([sup, prod])
    db_session.commit()
    db_session.refresh(sup)
    db_session.refresh(prod)

    pur_res = client.post("/api/grocery/purchases/batch", json={
        "branch_id": DEFAULT_GROCERY_BRANCH_ID,
        "supplier_id": sup.id,
        "purchase_date": "2026-11-21",
        "purchase_order_no": "P-ATOM-01",
        "items": [{"product_id": prod.id, "boxes_qty": 2, "pieces_qty": 0, "price_per_box": 10000}],
    })
    assert pur_res.status_code == 200

    # Replace purchase order atomically: 2 boxes -> 3 boxes
    rep_res = client.put("/api/grocery/purchases/batch/P-ATOM-01", json={
        "branch_id": DEFAULT_GROCERY_BRANCH_ID,
        "supplier_id": sup.id,
        "purchase_date": "2026-11-21",
        "items": [{"product_id": prod.id, "boxes_qty": 3, "pieces_qty": 0, "price_per_box": 10000}],
    })
    assert rep_res.status_code == 200
    inv = db_session.query(GroceryInventory).filter_by(branch_id=DEFAULT_GROCERY_BRANCH_ID, product_id=prod.id).first()
    assert inv is not None and inv.total_units == 30

    # Failed replacement (unknown product) must roll back without losing P-ATOM-01
    bad_rep = client.put("/api/grocery/purchases/batch/P-ATOM-01", json={
        "branch_id": DEFAULT_GROCERY_BRANCH_ID,
        "supplier_id": sup.id,
        "purchase_date": "2026-11-21",
        "items": [{"product_id": 999999, "boxes_qty": 1, "pieces_qty": 0, "price_per_box": 10000}],
    })
    assert bad_rep.status_code == 404
    db_session.expire_all()
    inv_after = db_session.query(GroceryInventory).filter_by(branch_id=DEFAULT_GROCERY_BRANCH_ID, product_id=prod.id).first()
    assert inv_after is not None and inv_after.total_units == 30
    assert db_session.query(GroceryPurchase).filter_by(purchase_order_no="P-ATOM-01").count() == 1


def test_negative_stock_sale_and_subsequent_purchase_avg_cost(client: TestClient, db_session: Session):
    """Sales succeed when stock goes negative, and a matching purchase does not divide by zero."""
    sup = GrocerySupplier(name="Neg Stock Sup")
    prod = GroceryProduct(name="Neg Stock Item", units_per_box=10, selling_price_box=20000, selling_price_piece=2000)
    db_session.add_all([sup, prod])
    db_session.commit()
    db_session.refresh(sup)
    db_session.refresh(prod)

    # Sell 1 box (10 units) with zero initial inventory -> -10 units
    sale_res = client.post("/api/grocery/sales/batch", json={
        "branch_id": DEFAULT_GROCERY_BRANCH_ID,
        "sale_date": "2026-11-21",
        "items": [{"product_id": prod.id, "boxes_sold": 1, "pieces_sold": 0, "price_per_box": 20000, "price_per_piece": 2000}],
    })
    assert sale_res.status_code == 200
    inv = db_session.query(GroceryInventory).filter_by(branch_id=DEFAULT_GROCERY_BRANCH_ID, product_id=prod.id).first()
    assert inv is not None and inv.total_units == -10

    # Purchase exact 10 units (old_tot + incoming == 0) -> no ZeroDivisionError, avg_cost set to new cost
    pur_res = client.post("/api/grocery/purchases/batch", json={
        "branch_id": DEFAULT_GROCERY_BRANCH_ID,
        "supplier_id": sup.id,
        "purchase_date": "2026-11-21",
        "items": [{"product_id": prod.id, "boxes_qty": 1, "pieces_qty": 0, "price_per_box": 15000}],
    })
    assert pur_res.status_code == 200
    db_session.refresh(inv)
    assert inv.total_units == 0
    assert float(inv.avg_cost_per_piece) == pytest.approx(1500.0)


def test_grocery_branch_isolation(client: TestClient, db_session: Session):
    """A branch-bound grocery user cannot mutate another branch's batch records."""
    from app.core.security import get_current_app_user

    sup = GrocerySupplier(name="Branch Iso Sup")
    prod = GroceryProduct(name="Branch Iso Item", units_per_box=10, selling_price_box=10000, selling_price_piece=1000)
    db_session.add_all([sup, prod])
    db_session.commit()
    db_session.refresh(sup)
    db_session.refresh(prod)

    branch_a_user = User(
        id="grocery-branch-a-user",
        name="Branch A",
        email="branch_a@example.com",
        role=UserRole.GROCERY_USER,
        branch_id="branch-a-id",
    )
    client.app.dependency_overrides[get_current_app_user] = lambda: branch_a_user

    res = client.post("/api/grocery/sales/batch", json={
        "branch_id": "branch-b-id",
        "sale_date": "2026-11-21",
        "items": [{"product_id": prod.id, "boxes_sold": 1, "pieces_sold": 0, "price_per_box": 10000, "price_per_piece": 1000}],
    })
    assert res.status_code == 403


def test_grocery_inventory_overview_and_history_endpoints(client: TestClient, db_session: Session):
    """Verify GET /inventory, /overview, /purchases, /sales, /movements work end-to-end."""
    sup = GrocerySupplier(name="Ledger Sup")
    prod = GroceryProduct(name="Ledger Item", units_per_box=12, selling_price_box=24000, selling_price_piece=2500)
    db_session.add_all([sup, prod])
    db_session.commit()
    db_session.refresh(sup)
    db_session.refresh(prod)

    pur_res = client.post("/api/grocery/purchases/batch", json={
        "branch_id": DEFAULT_GROCERY_BRANCH_ID,
        "supplier_id": sup.id,
        "purchase_date": "2026-11-21",
        "items": [{"product_id": prod.id, "boxes_qty": 2, "pieces_qty": 0, "price_per_box": 12000}],
    })
    assert pur_res.status_code == 200

    sale_res = client.post("/api/grocery/sales/batch", json={
        "branch_id": DEFAULT_GROCERY_BRANCH_ID,
        "sale_date": "2026-11-21",
        "items": [{"product_id": prod.id, "boxes_sold": 0, "pieces_sold": 4, "price_per_box": 24000, "price_per_piece": 2500}],
    })
    assert sale_res.status_code == 200

    inv_res = client.get(f"/api/grocery/inventory?branch_id={DEFAULT_GROCERY_BRANCH_ID}")
    assert inv_res.status_code == 200
    inv_items = inv_res.json()
    item = next(i for i in inv_items if i["product_id"] == prod.id)
    assert item["boxes_in_stock"] == 1
    assert item["pieces_in_stock"] == 8  # 24 - 4 = 20 = 1 box + 8 pcs

    ov_res = client.get(f"/api/grocery/overview?branch_id={DEFAULT_GROCERY_BRANCH_ID}")
    assert ov_res.status_code == 200
    assert ov_res.json()["total_products"] >= 1

    assert client.get(f"/api/grocery/purchases?branch_id={DEFAULT_GROCERY_BRANCH_ID}").status_code == 200
    assert client.get(f"/api/grocery/sales?branch_id={DEFAULT_GROCERY_BRANCH_ID}").status_code == 200
    assert client.get(f"/api/grocery/movements?branch_id={DEFAULT_GROCERY_BRANCH_ID}").status_code == 200


def test_grocery_profit_credit_sales_expenses_and_dashboard_summary_consistency(client: TestClient, db_session: Session):
    """Verify landed cost, COGS, net profit (gross profit - expenses), credit sale paid_amount=0, and preview parity."""
    sup = GrocerySupplier(name="Profit Audit Sup")
    prod = GroceryProduct(name="Audit Rice", units_per_box=10, selling_price_box=15000, selling_price_piece=1500)
    db_session.add_all([sup, prod])
    db_session.commit()
    db_session.refresh(sup)
    db_session.refresh(prod)

    target_date = "2026-11-20"
    other_date = "2026-11-19"

    # 1. Stock in: 2 boxes @ 10,000 + 2,000 freight = 22,000 total / 20 pcs = 1,100 MMK/pc
    pur_res = client.post("/api/grocery/purchases/batch", json={
        "branch_id": DEFAULT_GROCERY_BRANCH_ID,
        "supplier_id": sup.id,
        "purchase_date": target_date,
        "freight_total": 2000,
        "items": [{"product_id": prod.id, "boxes_qty": 2, "pieces_qty": 0, "price_per_box": 10000}],
    })
    assert pur_res.status_code == 200

    # 2. Cash sale with discount: 1 box (10 pcs) @ 15,000 - 1,000 discount = 14,000 net, paid in full (14,000)
    sale_cash_res = client.post("/api/grocery/sales/batch", json={
        "branch_id": DEFAULT_GROCERY_BRANCH_ID,
        "sale_date": target_date,
        "payment_method": "Cash",
        "discount_amount": 1000,
        "items": [{
            "product_id": prod.id,
            "boxes_sold": 1,
            "pieces_sold": 0,
            "price_per_box": 15000,
            "price_per_piece": 1500,
            "paid_amount": 14000,
        }],
    })
    assert sale_cash_res.status_code == 200

    # 3. Credit sale: 5 pcs @ 1,500 = 7,500 net, EXPLICIT paid_amount=0 (must stay 0, not overwrite to 7,500)
    sale_credit_res = client.post("/api/grocery/sales/batch", json={
        "branch_id": DEFAULT_GROCERY_BRANCH_ID,
        "sale_date": target_date,
        "customer_name": "U Ba",
        "payment_method": "KPay",
        "items": [{
            "product_id": prod.id,
            "boxes_sold": 0,
            "pieces_sold": 5,
            "price_per_box": 15000,
            "price_per_piece": 1500,
            "paid_amount": 0,
        }],
    })
    assert sale_credit_res.status_code == 200
    credit_sale_id = sale_credit_res.json()["sale_ids"][0]
    all_sales = client.get(f"/api/grocery/sales?branch_id={DEFAULT_GROCERY_BRANCH_ID}&date_from={target_date}&date_to={target_date}").json()
    credit_item = next(s for s in all_sales if s["id"] == credit_sale_id)
    assert credit_item["paid_amount"] == pytest.approx(0.0)
    assert credit_item["debt_amount"] == pytest.approx(7500.0)
    assert credit_item["total_amount"] == pytest.approx(7500.0)

    # 4. General expenses on target_date (Cash 500 + KPay 700 = 1,200) + expense on another date (excluded)
    assert client.post("/api/grocery/general-costs", json={
        "branch_id": DEFAULT_GROCERY_BRANCH_ID,
        "cost_date": target_date,
        "category": "Utility",
        "amount": 500,
        "payment_method": "Cash",
        "description": "Bags",
    }).status_code == 201
    assert client.post("/api/grocery/general-costs", json={
        "branch_id": DEFAULT_GROCERY_BRANCH_ID,
        "cost_date": target_date,
        "category": "Delivery",
        "amount": 700,
        "payment_method": "KPay",
        "description": "Rider",
    }).status_code == 201
    assert client.post("/api/grocery/general-costs", json={
        "branch_id": DEFAULT_GROCERY_BRANCH_ID,
        "cost_date": other_date,
        "category": "Other",
        "amount": 9999,
        "payment_method": "Cash",
        "description": "Prev day",
    }).status_code == 201

    # 5. Check /dashboard-summary matches /overview and /closings/preview for target_date
    dash_res = client.get(f"/api/grocery/dashboard-summary?branch_id={DEFAULT_GROCERY_BRANCH_ID}&target_date={target_date}")
    assert dash_res.status_code == 200
    dash = dash_res.json()
    assert dash["target_date"] == target_date
    assert float(dash["total_sales_revenue"]) == pytest.approx(21500.0)  # 14000 + 7500
    assert float(dash["total_paid_sales"]) == pytest.approx(14000.0)     # Cash 14000 + KPay 0
    assert float(dash["total_cogs"]) == pytest.approx(16500.0)           # 15 pcs * 1100
    assert float(dash["gross_profit"]) == pytest.approx(5000.0)          # 21500 - 16500
    assert float(dash["total_expenses"]) == pytest.approx(1200.0)        # 500 + 700
    assert float(dash["net_profit"]) == pytest.approx(3800.0)            # 5000 - 1200
    assert float(dash["total_purchases"]) == pytest.approx(22000.0)
    assert dash["bills_count"] == 2
    assert len(dash["cash_sales_vouchers"]) == 1
    assert float(dash["cash_sales_vouchers"][0]["paid_amount"]) == pytest.approx(14000.0)
    assert float(dash["cash_sales_vouchers"][0]["total_amount"]) == pytest.approx(14000.0)

    preview_res = client.get(f"/api/grocery/closings/preview?branch_id={DEFAULT_GROCERY_BRANCH_ID}&closing_date={target_date}")
    assert preview_res.status_code == 200
    preview = preview_res.json()
    assert float(preview["system_cash_sales"]) == pytest.approx(float(dash["closing_preview"]["system_cash_sales"]))
    assert float(preview["system_online_sales"]) == pytest.approx(float(dash["closing_preview"]["system_online_sales"]))
    assert float(preview["cash_expenses"]) == pytest.approx(500.0)
    assert float(preview["online_expenses"]) == pytest.approx(700.0)
    assert preview["online_expenses_by_method"] == {"KPay": 700.0}
    assert preview == dash["closing_preview"]

    ov_res = client.get(f"/api/grocery/overview?branch_id={DEFAULT_GROCERY_BRANCH_ID}&target_date={target_date}")
    assert ov_res.status_code == 200
    ov = ov_res.json()
    assert float(ov["total_debt"]) == pytest.approx(7500.0)
    assert float(ov["gross_profit_today"]) == pytest.approx(5000.0)
    assert float(ov["total_expenses_today"]) == pytest.approx(1200.0)
    assert float(ov["total_profit_today"]) == pytest.approx(3800.0)

    # 6. Empty date returns clean zeros, invalid date returns 422
    empty_res = client.get(f"/api/grocery/dashboard-summary?branch_id={DEFAULT_GROCERY_BRANCH_ID}&target_date=2026-11-25")
    assert empty_res.status_code == 200
    empty_data = empty_res.json()
    assert float(empty_data["total_sales_revenue"]) == 0.0
    assert float(empty_data["net_profit"]) == 0.0
    assert empty_data["bills_count"] == 0

    bad_res = client.get(f"/api/grocery/dashboard-summary?branch_id={DEFAULT_GROCERY_BRANCH_ID}&target_date=invalid-date")
    assert bad_res.status_code == 422

    # 7. Date filters on /sales and /purchases
    filtered_sales = client.get(f"/api/grocery/sales?branch_id={DEFAULT_GROCERY_BRANCH_ID}&date_from={other_date}&date_to={other_date}").json()
    assert len(filtered_sales) == 0
    target_sales = client.get(f"/api/grocery/sales?branch_id={DEFAULT_GROCERY_BRANCH_ID}&date_from={target_date}&date_to={target_date}").json()
    assert len(target_sales) == 2
    assert "cost_amount" in target_sales[0]

    # 8. Guardrail: profit can never exceed total_sales_revenue even if historical cost_per_piece_snapshot is negative
    neg_cost_sale = _make_sale(
        db_session,
        branch_id=DEFAULT_GROCERY_BRANCH_ID,
        product_id=prod.id,
        sale_date=date(2026, 11, 22),
        operator_name="Audit",
        payment_method="Cash",
        units_per_box_snapshot=10,
        boxes_sold=0,
        pieces_sold=2,
        deducted_units=2,
        price_per_box=Decimal("15000.00"),
        price_per_piece=Decimal("1500.00"),
        total_amount=Decimal("3000.00"),
        paid_amount=Decimal("3000.00"),
        debt_amount=Decimal("0.00"),
        cost_per_piece_snapshot=Decimal("-500.00"),
        cost_amount=Decimal("-1000.00"),
        profit=Decimal("4000.00"),
    )
    db_session.add(neg_cost_sale)
    db_session.commit()

    guard_dash = client.get(f"/api/grocery/dashboard-summary?branch_id={DEFAULT_GROCERY_BRANCH_ID}&target_date=2026-11-22").json()
    guard_ov = client.get(f"/api/grocery/overview?branch_id={DEFAULT_GROCERY_BRANCH_ID}&target_date=2026-11-22").json()
    assert float(guard_dash["total_sales_revenue"]) == pytest.approx(3000.0)
    assert float(guard_dash["total_cogs"]) == pytest.approx(0.0)
    assert float(guard_dash["gross_profit"]) == pytest.approx(3000.0)
    assert float(guard_dash["gross_profit"]) <= float(guard_dash["total_sales_revenue"])
    assert float(guard_ov["gross_profit_today"]) == pytest.approx(3000.0)


def test_grocery_purchase_update_and_delete_updates_avg_cost(client: TestClient, db_session: Session):
    """Verify purchase update/delete keeps inventory avg_cost_per_piece accurate."""
    sup = GrocerySupplier(name="Cost Rev Sup")
    prod = GroceryProduct(name="Cost Rev Item", units_per_box=10, selling_price_box=20000, selling_price_piece=2000)
    db_session.add_all([sup, prod])
    db_session.commit()
    db_session.refresh(sup)
    db_session.refresh(prod)

    p1 = client.post("/api/grocery/purchases", json={
        "branch_id": DEFAULT_GROCERY_BRANCH_ID,
        "product_id": prod.id,
        "supplier_id": sup.id,
        "purchase_date": "2026-11-18",
        "purchase_order_no": "P-AVG-COST-1",
        "boxes_qty": 1,
        "pieces_qty": 0,
        "price_per_box": 10000,
    }).json()

    p2 = client.post("/api/grocery/purchases", json={
        "branch_id": DEFAULT_GROCERY_BRANCH_ID,
        "product_id": prod.id,
        "supplier_id": sup.id,
        "purchase_date": "2026-11-19",
        "purchase_order_no": "P-AVG-COST-2",
        "boxes_qty": 1,
        "pieces_qty": 0,
        "price_per_box": 20000,
    }).json()

    inv = next(i for i in client.get(f"/api/grocery/inventory?branch_id={DEFAULT_GROCERY_BRANCH_ID}").json() if i["product_id"] == prod.id)
    assert float(inv["buying_price_piece"]) == pytest.approx(1500.0)

    # Delete the 20,000 purchase -> remaining stock should revert to 1,000/pc cost
    purchases_list = client.get(f"/api/grocery/purchases?branch_id={DEFAULT_GROCERY_BRANCH_ID}").json()
    p2_id = next(p["id"] for p in purchases_list if p["product_id"] == prod.id and p["purchase_date"] == "2026-11-19")
    del_res = client.delete(f"/api/grocery/purchases/{p2_id}")
    assert del_res.status_code == 200
    inv_after = next(i for i in client.get(f"/api/grocery/inventory?branch_id={DEFAULT_GROCERY_BRANCH_ID}").json() if i["product_id"] == prod.id)
    assert inv_after["boxes_in_stock"] == 1
    assert inv_after["pieces_in_stock"] == 0
    assert float(inv_after["buying_price_piece"]) == pytest.approx(1000.0)
    assert p1 is not None and p2 is not None


def test_grocery_expanded_branch_isolation(client: TestClient, db_session: Session):
    """Cross-branch access is blocked across inventory, finance, purchase, and sale routes."""
    sup = GrocerySupplier(name="Iso Sup 2")
    prod = GroceryProduct(name="Iso Item 2", units_per_box=10, selling_price_box=10000, selling_price_piece=1000)
    db_session.add_all([sup, prod])
    db_session.commit()
    db_session.refresh(sup)
    db_session.refresh(prod)

    branch_a_user = User(
        id="grocery-branch-a-iso2",
        name="Branch A",
        email="branch_a2@example.com",
        role=UserRole.GROCERY_USER,
        branch_id="branch-a-id",
    )
    client.app.dependency_overrides[get_current_app_user] = lambda: branch_a_user

    assert client.post("/api/grocery/inventory/adjust", json={
        "branch_id": "branch-b-id",
        "product_id": prod.id,
        "adjusted_units": 5,
        "reason": "Cross-branch probe",
    }).status_code == 403

    assert client.put("/api/grocery/inventory/dates", json={
        "branch_id": "branch-b-id",
        "product_id": prod.id,
        "manufacture_date": "2026-01-01",
        "expire_date": "2027-01-01",
    }).status_code == 403

    assert client.get("/api/grocery/general-costs?branch_id=branch-b-id").status_code == 403
    assert client.post("/api/grocery/general-costs", json={
        "branch_id": "branch-b-id",
        "cost_date": "2026-11-22",
        "category": "Rent",
        "amount": 5000,
    }).status_code == 403

    assert client.get("/api/grocery/daily-closings?branch_id=branch-b-id").status_code == 403
    assert client.get("/api/grocery/closings/preview?branch_id=branch-b-id&closing_date=2026-11-22").status_code == 403
    assert client.post("/api/grocery/daily-closings", json={
        "branch_id": "branch-b-id",
        "closing_date": "2026-11-22",
        "cash_total": 1000,
    }).status_code == 403

    assert client.post("/api/grocery/purchases", json={
        "branch_id": "branch-b-id",
        "product_id": prod.id,
        "supplier_id": sup.id,
        "purchase_date": "2026-11-22",
        "boxes_qty": 1,
        "price_per_box": 10000,
    }).status_code == 403

    assert client.post("/api/grocery/sales", json={
        "branch_id": "branch-b-id",
        "product_id": prod.id,
        "sale_date": "2026-11-22",
        "boxes_sold": 1,
        "price_per_box": 12000,
    }).status_code == 403


def test_grocery_validation_and_field_clearing(client: TestClient, db_session: Session):
    """Verify date range validation (422) and explicit null clearing on product category_id / sale customer_name."""
    cat = GroceryCategory(name="Clearable Cat")
    sup = GrocerySupplier(name="Valid Date Sup")
    db_session.add_all([cat, sup])
    db_session.commit()
    db_session.refresh(cat)
    db_session.refresh(sup)

    prod_res = client.post("/api/grocery/products", json={
        "name": "Clearable Prod",
        "category_id": cat.id,
        "units_per_box": 10,
        "selling_price_box": 10000,
        "selling_price_piece": 1000,
    })
    assert prod_res.status_code == 200
    prod_id = prod_res.json()["id"]
    assert prod_res.json()["category_id"] == cat.id

    # Clear category_id explicitly
    upd_prod = client.put(f"/api/grocery/products/{prod_id}", json={"category_id": None})
    assert upd_prod.status_code == 200
    assert upd_prod.json()["category_id"] is None

    # Inverted MFG/EXP dates rejected with 422
    assert client.put("/api/grocery/inventory/dates", json={
        "branch_id": DEFAULT_GROCERY_BRANCH_ID,
        "product_id": prod_id,
        "manufacture_date": "2026-11-22",
        "expire_date": "2026-11-01",
    }).status_code == 422

    assert client.post("/api/grocery/purchases", json={
        "branch_id": DEFAULT_GROCERY_BRANCH_ID,
        "product_id": prod_id,
        "supplier_id": sup.id,
        "purchase_date": "2026-11-22",
        "boxes_qty": 1,
        "price_per_box": 5000,
        "manufacture_date": "2026-11-22",
        "expire_date": "2026-11-21",
    }).status_code == 422

    sale_res = client.post("/api/grocery/sales", json={
        "branch_id": DEFAULT_GROCERY_BRANCH_ID,
        "product_id": prod_id,
        "sale_date": "2026-11-22",
        "sale_order_no": "S-CLEAR-1",
        "customer_name": "Alice",
        "boxes_sold": 1,
        "price_per_box": 10000,
        "paid_amount": 5000,
    })
    assert sale_res.status_code == 200
    sale_id = sale_res.json()["sale_id"]

    # Clearing customer_name and overpaying paid_amount caps at total_amount
    upd_sale = client.put(f"/api/grocery/sales/{sale_id}", json={
        "customer_name": None,
        "paid_amount": 999999,
    })
    assert upd_sale.status_code == 200
    sales_list = client.get(f"/api/grocery/sales?branch_id={DEFAULT_GROCERY_BRANCH_ID}").json()
    updated_row = next(s for s in sales_list if s["id"] == sale_id)
    assert updated_row["customer_name"] is None
    assert float(updated_row["paid_amount"]) == pytest.approx(10000.0)
    assert float(updated_row["debt_amount"]) == pytest.approx(0.0)


def test_grocery_sale_batch_overpayment_cap_and_cost_snapshot_preservation(client: TestClient, db_session: Session):
    """Overpayment is capped at net_line_total and PUT /sales/batch preserves original product cost snapshot."""
    sup = GrocerySupplier(name="Snapshot Sup")
    prod = GroceryProduct(name="Snapshot Tea", units_per_box=10, selling_price_box=20000, selling_price_piece=2000)
    db_session.add_all([sup, prod])
    db_session.commit()
    db_session.refresh(sup)
    db_session.refresh(prod)

    # First batch at 1,000/pc
    assert client.post("/api/grocery/purchases/batch", json={
        "branch_id": DEFAULT_GROCERY_BRANCH_ID,
        "supplier_id": sup.id,
        "purchase_date": "2026-11-20",
        "items": [{"product_id": prod.id, "boxes_qty": 2, "pieces_qty": 0, "price_per_box": 10000}],
    }).status_code == 200

    # Sell 1 box (gross 20,000, discount 2,000 -> net 18,000) with tendered 25,000
    sale_res = client.post("/api/grocery/sales/batch", json={
        "branch_id": DEFAULT_GROCERY_BRANCH_ID,
        "sale_date": "2026-11-21",
        "sale_order_no": "S-SNAP-01",
        "discount_amount": 2000,
        "items": [{
            "product_id": prod.id,
            "boxes_sold": 1,
            "pieces_sold": 0,
            "price_per_box": 20000,
            "price_per_piece": 2000,
            "paid_amount": 25000,
        }],
    })
    assert sale_res.status_code == 200
    sale_id0 = sale_res.json()["sale_ids"][0]
    sales_after_post = client.get(f"/api/grocery/sales?branch_id={DEFAULT_GROCERY_BRANCH_ID}").json()
    row0 = next(s for s in sales_after_post if s["id"] == sale_id0)
    assert float(row0["total_amount"]) == pytest.approx(18000.0)
    assert float(row0["paid_amount"]) == pytest.approx(18000.0)
    assert float(row0["debt_amount"]) == pytest.approx(0.0)
    assert float(row0["cost_per_piece_snapshot"]) == pytest.approx(1000.0)

    # Subsequent purchase increases current weighted avg cost in inventory
    assert client.post("/api/grocery/purchases/batch", json={
        "branch_id": DEFAULT_GROCERY_BRANCH_ID,
        "supplier_id": sup.id,
        "purchase_date": "2026-11-22",
        "items": [{"product_id": prod.id, "boxes_qty": 1, "pieces_qty": 0, "price_per_box": 20000}],
    }).status_code == 200

    # Replacing the earlier sale order should keep the 1,000/pc historical cost snapshot for that product
    rep_res = client.put("/api/grocery/sales/batch/S-SNAP-01", json={
        "branch_id": DEFAULT_GROCERY_BRANCH_ID,
        "sale_date": "2026-11-21",
        "sale_order_no": "S-SNAP-01",
        "discount_amount": 2000,
        "items": [{
            "product_id": prod.id,
            "boxes_sold": 1,
            "pieces_sold": 0,
            "price_per_box": 20000,
            "price_per_piece": 2000,
            "paid_amount": 18000,
        }],
    })
    assert rep_res.status_code == 200
    rep_sale_id0 = rep_res.json()["sale_ids"][0]
    sales_after_put = client.get(f"/api/grocery/sales?branch_id={DEFAULT_GROCERY_BRANCH_ID}").json()
    rep_row = next(s for s in sales_after_put if s["id"] == rep_sale_id0)
    assert float(rep_row["cost_per_piece_snapshot"]) == pytest.approx(1000.0)
    assert float(rep_row["cost_amount"]) == pytest.approx(10000.0)


def test_grocery_daily_closing_put_date_conflict_returns_409(client: TestClient):
    """Updating a closing record to another date that already has a closing returns 409."""
    c1 = client.post("/api/grocery/daily-closings", json={
        "branch_id": DEFAULT_GROCERY_BRANCH_ID,
        "closing_date": "2026-11-18",
        "cash_total": 10000,
    })
    c2 = client.post("/api/grocery/daily-closings", json={
        "branch_id": DEFAULT_GROCERY_BRANCH_ID,
        "closing_date": "2026-11-19",
        "cash_total": 20000,
    })
    assert c1.status_code in (200, 201) and c2.status_code in (200, 201)
    c2_id = c2.json()["id"]

    conflict = client.put(f"/api/grocery/daily-closings/{c2_id}", json={
        "closing_date": "2026-11-18",
    })
    assert conflict.status_code == 409


def test_grocery_batch_endpoints_query_budget(client: TestClient, db_session: Session):
    """Verify batched SQL optimizations keep query counts bounded for multi-item orders."""
    from sqlalchemy import event

    sup = GrocerySupplier(name="Query Budget Sup")
    db_session.add(sup)
    db_session.commit()
    db_session.refresh(sup)

    prods = [
        GroceryProduct(name=f"QB Item {i}", units_per_box=10, selling_price_box=15000, selling_price_piece=1500)
        for i in range(10)
    ]
    db_session.add_all(prods)
    db_session.commit()
    for p in prods:
        db_session.refresh(p)
    prod_ids = [p.id for p in prods]
    sup_id = sup.id

    queries: list[str] = []

    def _count_query(_conn, _cursor, statement, _parameters, _context, _executemany):
        queries.append(statement)

    engine = db_session.get_bind()
    event.listen(engine, "before_cursor_execute", _count_query)
    try:
        queries.clear()
        pur_res = client.post("/api/grocery/purchases/batch", json={
            "branch_id": DEFAULT_GROCERY_BRANCH_ID,
            "supplier_id": sup_id,
            "purchase_date": "2026-11-22",
            "items": [
                {"product_id": pid, "boxes_qty": 2, "pieces_qty": 0, "price_per_box": 10000}
                for pid in prod_ids
            ],
        })
        assert pur_res.status_code == 200
        assert len(queries) <= 48

        queries.clear()
        sale_res = client.post("/api/grocery/sales/batch", json={
            "branch_id": DEFAULT_GROCERY_BRANCH_ID,
            "sale_date": "2026-11-22",
            "items": [
                {
                    "product_id": pid,
                    "boxes_sold": 1,
                    "pieces_sold": 0,
                    "price_per_box": 15000,
                    "price_per_piece": 1500,
                    "paid_amount": 15000,
                }
                for pid in prod_ids
            ],
        })
        assert sale_res.status_code == 200
        assert len(queries) <= 38

        queries.clear()
        batch_res = client.get(f"/api/grocery/products/{prod_ids[0]}/batches?branch_id={DEFAULT_GROCERY_BRANCH_ID}")
        assert batch_res.status_code == 200
        assert len(queries) <= 2
    finally:
        event.remove(engine, "before_cursor_execute", _count_query)


def test_grocery_product_crud_audit_validation_and_uniqueness(client: TestClient, db_session: Session):
    """Verify validation, case-insensitive SKU uniqueness, partial updates, null clearing, and archived edit guards."""
    cat = GroceryCategory(name="Audit Snacks")
    db_session.add(cat)
    db_session.commit()
    db_session.refresh(cat)

    # Invalid creations
    assert client.post("/api/grocery/products", json={"name": "   ", "units_per_box": 1}).status_code == 400
    assert client.post("/api/grocery/products", json={"name": "Bad Cat", "category_id": 999999, "units_per_box": 1}).status_code == 400
    assert client.post("/api/grocery/products", json={"name": "Zero Box", "units_per_box": 0}).status_code == 422
    assert client.post("/api/grocery/products", json={"name": "Neg Price", "units_per_box": 1, "selling_price_box": -1}).status_code == 422

    # Valid creation with custom SKU and images
    res = client.post("/api/grocery/products", json={
        "name": "Audit Wafer",
        "category_id": cat.id,
        "sku_code": "STK-AUDIT",
        "units_per_box": 12,
        "selling_price_box": 24000,
        "selling_price_piece": 2000,
        "image_url": "/api/grocery/images/products/wafer.png",
        "image_urls": ["/api/grocery/images/products/wafer.png"],
    })
    assert res.status_code == 200
    p1 = res.json()
    p1_id = p1["id"]
    assert p1["sku_code"] == "STK-AUDIT"

    # Case-insensitive + whitespace duplicate SKU rejected on create
    dup_sku = client.post("/api/grocery/products", json={
        "name": "Another Wafer",
        "sku_code": "  stk-audit  ",
        "units_per_box": 6,
    })
    assert dup_sku.status_code == 400

    # Create second product and verify SKU conflict on update, while self-update succeeds
    p2 = client.post("/api/grocery/products", json={
        "name": "Audit Drink",
        "sku_code": "STK-DRINK",
        "units_per_box": 24,
        "selling_price_box": 48000,
        "selling_price_piece": 2000,
    }).json()
    p2_id = p2["id"]

    assert client.put(f"/api/grocery/products/{p2_id}", json={"sku_code": "stk-audit"}).status_code == 400

    # Partial update on p1 preserves untouched fields and allows keeping own name/SKU
    upd = client.put(f"/api/grocery/products/{p1_id}", json={
        "name": "Audit Wafer",
        "sku_code": "STK-AUDIT",
        "selling_price_piece": 2200,
    })
    assert upd.status_code == 200
    upd_data = upd.json()
    assert upd_data["category_id"] == cat.id
    assert upd_data["units_per_box"] == 12
    assert float(upd_data["selling_price_box"]) == 24000.0
    assert float(upd_data["selling_price_piece"]) == 2200.0
    assert upd_data["image_urls"] != []

    # Invalid category_id on update is rejected cleanly
    assert client.put(f"/api/grocery/products/{p1_id}", json={"category_id": 999999}).status_code == 400

    # Explicit null clearing of sku_code, category_id, and images
    cleared = client.put(f"/api/grocery/products/{p1_id}", json={
        "category_id": None,
        "sku_code": None,
        "image_url": None,
        "image_urls": [],
    })
    assert cleared.status_code == 200
    c_data = cleared.json()
    assert c_data["category_id"] is None
    assert c_data["sku_code"] is None
    assert c_data["image_url"] is None
    assert c_data["image_urls"] == []

    # Missing product IDs return 404 instead of 500 on inventory adjust/dates (Admin for adjust)
    client.app.dependency_overrides[get_current_app_user] = lambda: User(
        id="grocery-admin-test",
        name="Grocery Admin",
        email="admin@example.com",
        role=UserRole.ADMIN,
        branch_id=DEFAULT_GROCERY_BRANCH_ID,
    )
    assert client.post("/api/grocery/inventory/adjust", json={
        "branch_id": DEFAULT_GROCERY_BRANCH_ID,
        "product_id": 999999,
        "adjusted_units": 5,
        "reason": "Test",
    }).status_code == 404
    assert client.put("/api/grocery/inventory/dates", json={
        "branch_id": DEFAULT_GROCERY_BRANCH_ID,
        "product_id": 999999,
        "manufacture_date": "2026-11-01",
        "expire_date": "2026-12-01",
    }).status_code == 404

    # Soft-deleting p2 blocks editing until restored and flags archived SKU collision
    assert client.delete(f"/api/grocery/products/{p2_id}").status_code == 200
    assert client.put(f"/api/grocery/products/{p2_id}", json={"selling_price_piece": 2500}).status_code == 400
    arch_sku_res = client.post("/api/grocery/products", json={"name": "Fresh Drink", "sku_code": "stk-drink"})
    assert arch_sku_res.status_code == 400
    assert "deleted product" in arch_sku_res.json()["detail"].lower()


def test_grocery_product_force_delete_respects_history_and_idempotency(client: TestClient, db_session: Session):
    """Force delete must never destroy sales/purchases/stock movements; soft delete stays idempotent."""
    sup = GrocerySupplier(name="Delete Guard Supplier")
    db_session.add(sup)
    db_session.commit()
    db_session.refresh(sup)

    used = client.post("/api/grocery/products", json={
        "name": "Used Protected Product",
        "units_per_box": 10,
        "selling_price_box": 20000,
        "selling_price_piece": 2000,
    }).json()
    unused = client.post("/api/grocery/products", json={
        "name": "Unused Disposable Product",
        "units_per_box": 10,
    }).json()

    pur = client.post("/api/grocery/purchases/batch", json={
        "branch_id": DEFAULT_GROCERY_BRANCH_ID,
        "supplier_id": sup.id,
        "purchase_date": "2026-11-22",
        "items": [{"product_id": used["id"], "boxes_qty": 1, "pieces_qty": 0, "price_per_box": 15000}],
    })
    assert pur.status_code == 200

    # Force-delete on used product must be blocked and preserve purchase + inventory
    blocked = client.delete(f"/api/grocery/products/{used['id']}?force=true")
    assert blocked.status_code == 400
    assert blocked.json()["detail"]["code"] == "PRODUCT_IN_USE"
    assert db_session.query(GroceryPurchase).filter(GroceryPurchase.product_id == used["id"]).count() == 1

    # Batch force-delete with only used product must also be blocked
    batch_blocked = client.post("/api/grocery/products/batch-delete", json={"ids": [used["id"]], "force": True})
    assert batch_blocked.status_code == 400
    assert batch_blocked.json()["detail"]["code"] == "PRODUCT_IN_USE"

    # Soft delete is safe, idempotent, and hides product from meta & inventory
    assert client.delete(f"/api/grocery/products/{used['id']}").status_code == 200
    assert client.delete(f"/api/grocery/products/{used['id']}").status_code == 200
    meta = client.get("/api/grocery/meta").json()
    inv = client.get(f"/api/grocery/inventory?branch_id={DEFAULT_GROCERY_BRANCH_ID}").json()
    assert all(p["id"] != used["id"] for p in meta["products"])
    assert all(i["product_id"] != used["id"] for i in inv)
    assert db_session.query(GroceryPurchase).filter(GroceryPurchase.product_id == used["id"]).count() == 1

    # Force-delete on truly unused product succeeds permanently; second delete returns 404
    assert client.delete(f"/api/grocery/products/{unused['id']}?force=true").status_code == 200
    assert client.delete(f"/api/grocery/products/{unused['id']}").status_code == 404


def test_grocery_inventory_adjust_with_initial_cost_and_stock_in_averaging(client, db_session):
    client.app.dependency_overrides[get_current_app_user] = lambda: User(
        id="grocery-admin-test",
        name="Grocery Admin",
        email="admin@example.com",
        role=UserRole.ADMIN,
        branch_id=DEFAULT_GROCERY_BRANCH_ID,
    )
    prod = client.post(
        "/api/grocery/products",
        json={"name": "Initial Cost Noodles", "units_per_box": 10, "selling_price_box": 12000, "selling_price_piece": 1300},
    ).json()
    pid = prod["id"]

    # Setting cost when adjusted_units=0 updates avg_cost_per_piece without creating a 0-qty movement
    res_zero = client.post(
        "/api/grocery/inventory/adjust",
        json={
            "branch_id": DEFAULT_GROCERY_BRANCH_ID,
            "product_id": pid,
            "adjusted_units": 0,
            "reason": "Initial Stock",
            "cost_per_piece": 850,
        },
    )
    assert res_zero.status_code == 200
    inv_row = next(i for i in client.get(f"/api/grocery/inventory?branch_id={DEFAULT_GROCERY_BRANCH_ID}").json() if i["product_id"] == pid)
    assert float(inv_row["buying_price_piece"]) == 850.0
    assert float(inv_row["buying_price_box"]) == 8500.0
    assert db_session.query(GroceryStockMovement).filter(GroceryStockMovement.product_id == pid).count() == 0

    # Setting initial stock (10 pcs = 1 box) with cost 900 creates movement and values stock at 9000
    res_init = client.post(
        "/api/grocery/inventory/adjust",
        json={
            "branch_id": DEFAULT_GROCERY_BRANCH_ID,
            "product_id": pid,
            "adjusted_units": 10,
            "reason": "Initial Stock",
            "cost_per_piece": 900,
        },
    )
    assert res_init.status_code == 200
    inv_row = next(i for i in client.get(f"/api/grocery/inventory?branch_id={DEFAULT_GROCERY_BRANCH_ID}").json() if i["product_id"] == pid)
    assert inv_row["boxes_in_stock"] == 1
    assert float(inv_row["buying_price_piece"]) == 900.0
    assert float(inv_row["total_stock_value"]) == 9000.0
    assert db_session.query(GroceryStockMovement).filter(GroceryStockMovement.product_id == pid).count() == 1

    # Stock In 1 box (10 pcs) at 11000/box (1100/pc) averages cost to (10*900 + 10*1100)/20 = 1000/pc
    sup = client.post("/api/grocery/suppliers", json={"name": "Cost Test Supplier"}).json()
    pur = client.post(
        "/api/grocery/purchases",
        json={
            "branch_id": DEFAULT_GROCERY_BRANCH_ID,
            "product_id": pid,
            "supplier_id": sup["id"],
            "purchase_date": "2026-11-27",
            "boxes_qty": 1,
            "pieces_qty": 0,
            "price_per_box": 11000,
            "freight_total": 0,
        },
    )
    assert pur.status_code == 200
    inv_row = next(i for i in client.get(f"/api/grocery/inventory?branch_id={DEFAULT_GROCERY_BRANCH_ID}").json() if i["product_id"] == pid)
    assert inv_row["boxes_in_stock"] == 2
    assert float(inv_row["buying_price_piece"]) == 1000.0
    assert float(inv_row["total_stock_value"]) == 20000.0











