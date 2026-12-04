from datetime import date
from decimal import Decimal
import uuid

import pytest
from fastapi import HTTPException

from app.config import get_settings
from app.grocery.models import (
    GroceryDailyClosing,
    GroceryInventory,
    GroceryProduct,
    GrocerySaleOrder,
)
from app.grocery.order_concurrency import lock_order_for_write
from app.grocery.router import (
    DEFAULT_GROCERY_BRANCH_ID,
    adjust_grocery_inventory,
    create_daily_closing,
    create_grocery_general_cost,
    create_grocery_sale_batch,
    delete_daily_closing,
    delete_grocery_general_cost,
    update_daily_closing,
    update_grocery_general_cost,
    update_grocery_product,
)
from app.grocery.schemas import (
    DailyClosingCreate,
    DailyClosingUpdate,
    GeneralCostCreate,
    GeneralCostUpdate,
    InventoryAdjustRequest,
    ProductUpdate,
    SaleBatchCreate,
    SaleBatchItem,
)
from app.models.user import User, UserRole


def _make_admin(user_id: str = "p7-admin") -> User:
    return User(
        id=user_id,
        name="Phase 7 Admin",
        email=f"{user_id}@example.com",
        role=UserRole.ADMIN,
        branch_id=DEFAULT_GROCERY_BRANCH_ID,
    )


def test_strict_version_enforcement_rejects_missing_expected_version(db_session, monkeypatch):
    settings = get_settings()
    monkeypatch.setattr(settings, "grocery_require_client_version", True)
    admin = _make_admin()

    # 1. Order concurrency
    order = GrocerySaleOrder(
        branch_id=DEFAULT_GROCERY_BRANCH_ID,
        order_no=f"P7-{uuid.uuid4().hex[:6]}",
        order_date=date(2026, 12, 2),
        origin="new",
    )
    db_session.add(order)
    db_session.flush()
    with pytest.raises(HTTPException) as exc_ord:
        lock_order_for_write(db_session, kind="sale", branch_id=DEFAULT_GROCERY_BRANCH_ID, order_id=order.id, expected_version=None)
    assert exc_ord.value.status_code == 428
    assert exc_ord.value.detail["code"] == "VERSION_REQUIRED"

    # 2. Product & Inventory adjust
    suffix = uuid.uuid4().hex[:6].upper()
    prod = GroceryProduct(
        sku_code=f"P7-{suffix}",
        name=f"P7-Prod-{suffix}",
        unit_mode="PIECE",
        units_per_box=1,
        selling_price_piece=Decimal("100.00"),
        is_active=True,
    )
    db_session.add(prod)
    db_session.flush()
    db_session.add(
        GroceryInventory(branch_id=DEFAULT_GROCERY_BRANCH_ID, product_id=prod.id, total_units=10, version=1)
    )
    db_session.commit()

    with pytest.raises(HTTPException) as exc_prod:
        update_grocery_product(prod.id, ProductUpdate(name=f"Updated-{suffix}"), db=db_session)
    assert exc_prod.value.status_code == 428
    assert exc_prod.value.detail["code"] == "VERSION_REQUIRED"

    with pytest.raises(HTTPException) as exc_adj:
        adjust_grocery_inventory(
            InventoryAdjustRequest(
                branch_id=DEFAULT_GROCERY_BRANCH_ID,
                product_id=prod.id,
                adjusted_units=12,
                reason="Count",
            ),
            db=db_session,
            current_user=admin,
        )
    assert exc_adj.value.status_code == 428
    assert exc_adj.value.detail["code"] == "VERSION_REQUIRED"

    # 3. General cost update/delete
    cost = create_grocery_general_cost(
        GeneralCostCreate(
            branch_id=DEFAULT_GROCERY_BRANCH_ID,
            cost_date=date(2026, 12, 2),
            category="Misc",
            amount=Decimal("1000.00"),
            payment_method="Cash",
        ),
        db=db_session,
        current_user=admin,
    )
    with pytest.raises(HTTPException) as exc_cost_upd:
        update_grocery_general_cost(cost.id, GeneralCostUpdate(amount=Decimal("1200.00")), db=db_session, current_user=admin)
    assert exc_cost_upd.value.status_code == 428
    assert exc_cost_upd.value.detail["code"] == "VERSION_REQUIRED"

    with pytest.raises(HTTPException) as exc_cost_del:
        delete_grocery_general_cost(cost.id, expected_version=None, db=db_session, current_user=admin)
    assert exc_cost_del.value.status_code == 428
    assert exc_cost_del.value.detail["code"] == "VERSION_REQUIRED"

    # 4. Daily closing upsert/update/delete
    closing_date = date(2026, 11, 29)
    db_session.query(GroceryDailyClosing).filter_by(branch_id=DEFAULT_GROCERY_BRANCH_ID, closing_date=closing_date).delete()
    db_session.commit()
    closing = create_daily_closing(
        DailyClosingCreate(
            branch_id=DEFAULT_GROCERY_BRANCH_ID,
            closing_date=closing_date,
            starting_cash=Decimal("1000.00"),
            cash_total=Decimal("1000.00"),
            online_total=Decimal("0.00"),
        ),
        db=db_session,
        current_user=admin,
    )
    with pytest.raises(HTTPException) as exc_close_ups:
        create_daily_closing(
            DailyClosingCreate(
                branch_id=DEFAULT_GROCERY_BRANCH_ID,
                closing_date=closing_date,
                starting_cash=Decimal("1000.00"),
                cash_total=Decimal("2000.00"),
                online_total=Decimal("0.00"),
            ),
            db=db_session,
            current_user=admin,
        )
    assert exc_close_ups.value.status_code == 428
    assert exc_close_ups.value.detail["code"] == "VERSION_REQUIRED"

    with pytest.raises(HTTPException) as exc_close_upd:
        update_daily_closing(closing.id, DailyClosingUpdate(notes="No version"), db=db_session, current_user=admin)
    assert exc_close_upd.value.status_code == 428

    with pytest.raises(HTTPException) as exc_close_del:
        delete_daily_closing(closing.id, expected_version=None, db=db_session, current_user=admin)
    assert exc_close_del.value.status_code == 428


def test_strict_idempotency_enforcement_requires_header_and_allows_valid_requests(db_session, monkeypatch):
    settings = get_settings()
    monkeypatch.setattr(settings, "grocery_require_client_version", True)
    monkeypatch.setattr(settings, "grocery_require_idempotency_key", True)
    admin = _make_admin("p7-idem")

    suffix = uuid.uuid4().hex[:6].upper()
    prod = GroceryProduct(
        sku_code=f"P7I-{suffix}",
        name=f"P7I-Prod-{suffix}",
        unit_mode="PIECE",
        units_per_box=1,
        selling_price_piece=Decimal("100.00"),
        is_active=True,
    )
    db_session.add(prod)
    db_session.flush()
    db_session.add(
        GroceryInventory(branch_id=DEFAULT_GROCERY_BRANCH_ID, product_id=prod.id, total_units=10, version=1)
    )
    db_session.commit()

    sale_payload = SaleBatchCreate(
        branch_id=DEFAULT_GROCERY_BRANCH_ID,
        sale_date=date(2026, 12, 2),
        items=[SaleBatchItem(product_id=prod.id, pieces_sold=1, price_per_piece=Decimal("100.00"))],
    )
    with pytest.raises(HTTPException) as exc_no_key:
        create_grocery_sale_batch(sale_payload, db=db_session, current_user=admin, idempotency_key=None)
    assert exc_no_key.value.status_code == 428
    assert exc_no_key.value.detail["code"] == "IDEMPOTENCY_KEY_REQUIRED"

    # With Idempotency-Key and expected_version, operations succeed
    sale_res = create_grocery_sale_batch(
        sale_payload,
        db=db_session,
        current_user=admin,
        idempotency_key="p7-sale-key-1",
    )
    assert len(sale_res["sale_ids"]) == 1

    adj_res = adjust_grocery_inventory(
        InventoryAdjustRequest(
            branch_id=DEFAULT_GROCERY_BRANCH_ID,
            product_id=prod.id,
            adjusted_units=15,
            reason="Strict count",
            expected_version=2,
        ),
        db=db_session,
        current_user=admin,
        idempotency_key="p7-adj-key-1",
    )
    assert adj_res["new_units"] == 15
    assert adj_res["new_version"] == 3
