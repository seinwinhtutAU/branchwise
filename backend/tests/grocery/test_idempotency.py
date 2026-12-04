from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from threading import Barrier
import uuid

import pytest
from fastapi import HTTPException
from sqlalchemy.orm import Session

from app.grocery.models import (
    GroceryGeneralCost,
    GroceryIdempotencyKey,
    GroceryInventory,
    GroceryProduct,
    GrocerySupplier,
)
from app.grocery.router import (
    DEFAULT_GROCERY_BRANCH_ID,
    adjust_grocery_inventory,
    create_daily_closing,
    create_grocery_general_cost,
    create_grocery_purchase_batch,
    create_grocery_sale_batch,
)
from app.grocery.schemas import (
    DailyClosingCreate,
    GeneralCostCreate,
    InventoryAdjustRequest,
    PurchaseBatchCreate,
    PurchaseBatchItem,
    SaleBatchCreate,
    SaleBatchItem,
)
from app.models.user import User, UserRole


def _make_user(user_id: str = "idem-user-1") -> User:
    return User(
        id=user_id,
        name="Idempotency Tester",
        email=f"{user_id}@example.com",
        role=UserRole.ADMIN,
        branch_id=DEFAULT_GROCERY_BRANCH_ID,
    )


def _seed_product(db: Session, *, initial_units: int = 20) -> tuple[GroceryProduct, GrocerySupplier]:
    suffix = uuid.uuid4().hex[:8].upper()
    supplier = GrocerySupplier(name=f"IdemSup-{suffix}")
    db.add(supplier)
    db.flush()
    product = GroceryProduct(
        sku_code=f"IDM-{suffix}",
        name=f"IdemProd-{suffix}",
        unit_mode="PIECE",
        units_per_box=1,
        selling_price_piece=Decimal("100.00"),
        is_active=True,
    )
    db.add(product)
    db.flush()
    db.add(
        GroceryInventory(
            branch_id=DEFAULT_GROCERY_BRANCH_ID,
            product_id=product.id,
            total_units=initial_units,
            version=1,
        )
    )
    db.commit()
    return product, supplier


def test_purchase_batch_replays_on_same_idempotency_key_and_rejects_mismatched_payload(db_session):
    product, supplier = _seed_product(db_session, initial_units=20)
    user = _make_user()
    payload = PurchaseBatchCreate(
        branch_id=DEFAULT_GROCERY_BRANCH_ID,
        supplier_id=supplier.id,
        purchase_date=date(2026, 12, 2),
        items=[PurchaseBatchItem(product_id=product.id, pieces_qty=5, price_per_piece=Decimal("50.00"))],
    )

    first = create_grocery_purchase_batch(payload, db=db_session, current_user=user, idempotency_key="key-pur-1")
    second = create_grocery_purchase_batch(payload, db=db_session, current_user=user, idempotency_key="key-pur-1")
    assert second["purchase_order_no"] == first["purchase_order_no"]
    assert second["purchase_ids"] == first["purchase_ids"]

    inv = db_session.query(GroceryInventory).filter_by(branch_id=DEFAULT_GROCERY_BRANCH_ID, product_id=product.id).one()
    assert inv.total_units == 25
    assert inv.version == 2

    # Different payload with the same Idempotency-Key must raise 409 IDEMPOTENCY_CONFLICT
    altered = PurchaseBatchCreate(
        branch_id=DEFAULT_GROCERY_BRANCH_ID,
        supplier_id=supplier.id,
        purchase_date=date(2026, 12, 2),
        items=[PurchaseBatchItem(product_id=product.id, pieces_qty=9, price_per_piece=Decimal("50.00"))],
    )
    with pytest.raises(HTTPException) as exc_info:
        create_grocery_purchase_batch(altered, db=db_session, current_user=user, idempotency_key="key-pur-1")
    assert exc_info.value.status_code == 409
    assert exc_info.value.detail["code"] == "IDEMPOTENCY_CONFLICT"


def test_postgres_concurrent_identical_sale_batch_executes_only_once(db_session):
    if db_session.bind.dialect.name != "postgresql":
        pytest.skip("Concurrent idempotency test requires isolated PostgreSQL")

    product, _ = _seed_product(db_session, initial_units=20)
    user = _make_user("idem-conc-user")
    engine = db_session.get_bind()
    barrier = Barrier(2, timeout=10)
    idem_key = f"sale-conc-{uuid.uuid4().hex}"

    def submit_sale():
        with Session(engine) as db:
            barrier.wait()
            return create_grocery_sale_batch(
                SaleBatchCreate(
                    branch_id=DEFAULT_GROCERY_BRANCH_ID,
                    sale_date=date(2026, 12, 2),
                    items=[SaleBatchItem(product_id=product.id, pieces_sold=4, price_per_piece=Decimal("100.00"))],
                ),
                db=db,
                current_user=user,
                idempotency_key=idem_key,
            )

    with ThreadPoolExecutor(max_workers=2) as pool:
        f1 = pool.submit(submit_sale)
        f2 = pool.submit(submit_sale)
        r1 = f1.result()
        r2 = f2.result()

    assert r1["sale_order_no"] == r2["sale_order_no"]
    assert r1["sale_ids"] == r2["sale_ids"]

    db_session.expire_all()
    inv = db_session.query(GroceryInventory).filter_by(branch_id=DEFAULT_GROCERY_BRANCH_ID, product_id=product.id).one()
    assert inv.total_units == 16
    assert inv.version == 2


def test_failed_request_does_not_lock_out_idempotency_key(db_session):
    product, _ = _seed_product(db_session, initial_units=10)
    user = _make_user("idem-retry-user")
    idem_key = "adj-retry-1"

    # First attempt fails due to stale expected_version=99
    with pytest.raises(HTTPException) as exc_info:
        adjust_grocery_inventory(
            InventoryAdjustRequest(
                branch_id=DEFAULT_GROCERY_BRANCH_ID,
                product_id=product.id,
                adjusted_units=15,
                reason="Count",
                expected_version=99,
            ),
            db=db_session,
            current_user=user,
            idempotency_key=idem_key,
        )
    assert exc_info.value.status_code == 409
    assert exc_info.value.detail["code"] == "STOCK_CHANGED"

    # Retrying with the corrected version using the same key succeeds
    res = adjust_grocery_inventory(
        InventoryAdjustRequest(
            branch_id=DEFAULT_GROCERY_BRANCH_ID,
            product_id=product.id,
            adjusted_units=15,
            reason="Count",
            expected_version=1,
        ),
        db=db_session,
        current_user=user,
        idempotency_key=idem_key,
    )
    assert res["new_units"] == 15
    assert res["new_version"] == 2


def test_expired_idempotency_key_can_be_reused_and_finance_endpoints_replay(db_session):
    user = _make_user("idem-fin-user")
    cost_payload = GeneralCostCreate(
        branch_id=DEFAULT_GROCERY_BRANCH_ID,
        cost_date=date(2026, 12, 2),
        category="Utilities",
        amount=Decimal("5000.00"),
        payment_method="Cash",
        description="Electricity",
    )

    c1 = create_grocery_general_cost(cost_payload, db=db_session, current_user=user, idempotency_key="cost-1")
    c2 = create_grocery_general_cost(cost_payload, db=db_session, current_user=user, idempotency_key="cost-1")
    assert c1.id == c2["id"] if isinstance(c2, dict) else c2.id
    assert db_session.query(GroceryGeneralCost).filter_by(branch_id=DEFAULT_GROCERY_BRANCH_ID, description="Electricity").count() == 1

    # Expire the key and verify it executes a fresh insert
    rec = db_session.query(GroceryIdempotencyKey).filter_by(idempotency_key="cost-1").one()
    rec.expires_at = datetime.now(timezone.utc) - timedelta(minutes=1)
    db_session.commit()

    c3 = create_grocery_general_cost(cost_payload, db=db_session, current_user=user, idempotency_key="cost-1")
    assert c3.id != c1.id

    closing_payload = DailyClosingCreate(
        branch_id=DEFAULT_GROCERY_BRANCH_ID,
        closing_date=date(2026, 12, 2),
        starting_cash=Decimal("10000.00"),
        cash_total=Decimal("10000.00"),
        online_total=Decimal("0.00"),
    )
    d1 = create_daily_closing(closing_payload, db=db_session, current_user=user, idempotency_key="close-1")
    d2 = create_daily_closing(closing_payload, db=db_session, current_user=user, idempotency_key="close-1")
    assert (d2["id"] if isinstance(d2, dict) else d2.id) == d1.id
