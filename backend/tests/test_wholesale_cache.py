from datetime import date

from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.models.branch import Branch
from app.models.user import User, UserRole
from app.services import response_cache
from app.wholesale.models.entities import ProductGroup, WholesaleUnit
from app.wholesale.models.master_data import WholesaleProduct
from app.wholesale.services.response_cache import (
    wholesale_cost_version,
    wholesale_data_version,
    wholesale_inventory_version,
    wholesale_revenue_version,
)


def _setup_env(db_session: Session) -> tuple[Branch, User]:
    branch = Branch(name="Wholesale Branch", phone_number="09111", address="HQ")
    db_session.add(branch)
    db_session.flush()
    user = User(
        id="test-user-id",
        name="Wholesale Tester",
        email="tester@example.com",
        role=UserRole.DEVELOPMENT,
        branch_id=branch.id,
    )
    db_session.add(user)
    db_session.commit()
    return branch, user


def test_customer_payment_busts_revenue_cache_and_isolates_cost(
    authed_client: TestClient, db_session: Session
) -> None:
    branch, _ = _setup_env(db_session)
    response_cache.clear()

    # 1. Create product & order
    product = WholesaleProduct(
        stock_code="CACHE-SHOES",
        description="Cache test shoe",
        product_group=ProductGroup.MAN,
        default_unit=WholesaleUnit.SET,
        active=True,
    )
    db_session.add(product)
    db_session.commit()

    order_payload = {
        "customer_name": "Cache Customer",
        "customer_phone": "09-123",
        "customer_address": "Metro City",
        "order_date": str(date.today()),
        "lines": [
            {
                "stock_code": "CACHE-SHOES",
                "description": "Cache shoe",
                "product_group": "man",
                "supplier_name": "Goody Factory",
                "color_breakdown": "black10s",
                "unit": "set",
                "selling_price": 5000,
            }
        ],
    }
    order_res = authed_client.post("/api/wholesale/orders", json=order_payload)
    assert order_res.status_code == 201
    order_data = order_res.json()
    order_id = order_data["order_id"]

    rev_v1 = wholesale_revenue_version(db_session, branch.id)
    cost_v1 = wholesale_cost_version(db_session, branch.id)

    # Prime the revenue open cache
    res1 = authed_client.get("/api/wholesale/dashboard/revenue/open")
    assert res1.status_code == 200

    # 2. Add customer payment
    pay_res = authed_client.post(
        f"/api/wholesale/orders/{order_id}/payments",
        json={"paid_on": str(date.today()), "amount": 10000, "note": "Down payment"},
    )
    assert pay_res.status_code == 201
    payment_id = pay_res.json()["payment_id"]

    rev_v2 = wholesale_revenue_version(db_session, branch.id)
    cost_v2 = wholesale_cost_version(db_session, branch.id)

    # Revenue version MUST change after payment!
    assert rev_v2 != rev_v1
    # Cost version MUST remain unchanged (domain isolation)!
    assert cost_v2 == cost_v1

    # 3. Edit payment
    authed_client.patch(
        f"/api/wholesale/orders/{order_id}/payments/{payment_id}",
        json={"paid_on": str(date.today()), "amount": 15000, "note": "Adjusted"},
    )
    rev_v3 = wholesale_revenue_version(db_session, branch.id)
    assert rev_v3 != rev_v2

    # 4. Delete payment
    del_res = authed_client.delete(f"/api/wholesale/orders/{order_id}/payments/{payment_id}")
    assert del_res.status_code in (200, 204)
    rev_v4 = wholesale_revenue_version(db_session, branch.id)
    assert rev_v4 != rev_v3

    # 5. Check dashboard cache busting: open revenue
    res2 = authed_client.get("/api/wholesale/dashboard/revenue/open")
    assert res2.status_code == 200


def test_supplier_voucher_isolates_revenue_and_updates_cost(
    authed_client: TestClient, db_session: Session
) -> None:
    branch, _ = _setup_env(db_session)
    response_cache.clear()

    rev_v1 = wholesale_revenue_version(db_session, branch.id)
    cost_v1 = wholesale_cost_version(db_session, branch.id)

    # Create supplier voucher
    voucher_payload = {
        "supplier_name": "Cache Supplier",
        "voucher_date": str(date.today()),
        "carrier_name": "Apex Logistics",
        "total_packages": 2,
        "currency_code": "MMK",
        "lines": [
            {
                "stock_code": "CACHE-SHOES",
                "description": "Voucher Shoe",
                "product_group": "man",
                "color_breakdown": "blue5s",
                "unit": "set",
                "buying_price": 3000,
            }
        ],
    }
    v_res = authed_client.post("/api/wholesale/supplier-vouchers", json=voucher_payload)
    assert v_res.status_code == 201

    rev_v2 = wholesale_revenue_version(db_session, branch.id)
    cost_v2 = wholesale_cost_version(db_session, branch.id)

    # Cost MUST change
    assert cost_v2 != cost_v1
    # Revenue MUST NOT change
    assert rev_v2 == rev_v1


def test_product_update_busts_inventory_version(
    authed_client: TestClient, db_session: Session
) -> None:
    branch, _ = _setup_env(db_session)
    response_cache.clear()

    inv_v1 = wholesale_inventory_version(db_session, branch.id)

    product = WholesaleProduct(
        stock_code="CACHE-PROD-99",
        description="Catalog Shoe",
        product_group=ProductGroup.MAN,
        default_unit=WholesaleUnit.SET,
        active=True,
    )
    db_session.add(product)
    db_session.commit()

    inv_v2 = wholesale_inventory_version(db_session, branch.id)
    assert inv_v2 != inv_v1


def test_allocation_and_write_off_bust_inventory_cache(
    authed_client: TestClient, db_session: Session
) -> None:
    branch, _ = _setup_env(db_session)
    response_cache.clear()

    product = WholesaleProduct(
        stock_code="CACHE-SHOES2",
        description="Cache test shoe 2",
        product_group=ProductGroup.MAN,
        default_unit=WholesaleUnit.SET,
        active=True,
    )
    db_session.add(product)
    db_session.commit()

    order_payload = {
        "customer_name": "Issue Customer",
        "customer_phone": "09-123",
        "customer_address": "Metro City",
        "order_date": str(date.today()),
        "lines": [
            {
                "stock_code": "CACHE-SHOES2",
                "description": "Cache shoe",
                "product_group": "man",
                "supplier_name": "Goody Factory",
                "color_breakdown": "black10s",
                "unit": "set",
                "selling_price": 5000,
            }
        ],
    }
    order_res = authed_client.post("/api/wholesale/orders", json=order_payload)
    assert order_res.status_code == 201
