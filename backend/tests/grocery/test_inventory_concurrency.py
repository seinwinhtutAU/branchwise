from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timezone
from decimal import Decimal
from threading import Barrier
import uuid

import pytest
from fastapi import HTTPException
from sqlalchemy.orm import Session

from app.grocery.models import (
    GroceryInventory,
    GroceryProduct,
    GroceryStockMovement,
    GrocerySupplier,
)
from app.grocery.router import (
    DEFAULT_GROCERY_BRANCH_ID,
    adjust_grocery_inventory,
    create_grocery_purchase_batch,
    create_grocery_sale_batch,
    get_grocery_inventory,
    list_grocery_movements,
)
from app.grocery.schemas import (
    InventoryAdjustRequest,
    PurchaseBatchCreate,
    PurchaseBatchItem,
    SaleBatchCreate,
    SaleBatchItem,
)
from app.models.user import User, UserRole


def _make_user(
    user_id: str = "user-42",
    username: str = "tester",
    role: UserRole = UserRole.ADMIN,
) -> User:
    return User(
        id=user_id,
        name="Grocery Tester",
        email=f"{username}@example.com",
        role=role,
        branch_id=DEFAULT_GROCERY_BRANCH_ID,
    )


def _seed_product(
    db: Session,
    *,
    initial_units: int | None = None,
    initial_version: int = 1,
    sku_prefix: str = "P4",
) -> tuple[GroceryProduct, GrocerySupplier]:
    suffix = uuid.uuid4().hex[:8].upper()
    supplier = GrocerySupplier(name=f"Supplier-{suffix}")
    db.add(supplier)
    db.flush()

    product = GroceryProduct(
        sku_code=f"{sku_prefix}-{suffix}",
        name=f"Product-{suffix}",
        unit_mode="PIECE",
        units_per_box=1,
        selling_price_piece=Decimal("100.00"),
        is_active=True,
    )
    db.add(product)
    db.flush()

    if initial_units is not None:
        db.add(
            GroceryInventory(
                branch_id=DEFAULT_GROCERY_BRANCH_ID,
                product_id=product.id,
                total_units=initial_units,
                version=initial_version,
            )
        )
    db.commit()
    return product, supplier


def test_postgres_concurrent_purchase_and_sale_preserve_units_and_version(db_session):
    if db_session.bind.dialect.name != "postgresql":
        pytest.skip("Row-lock concurrency requires isolated PostgreSQL")

    product, supplier = _seed_product(db_session, initial_units=20, initial_version=1)
    engine = db_session.get_bind()
    barrier = Barrier(2, timeout=10)
    user = _make_user("user-42")

    def do_purchase():
        with Session(engine) as db:
            barrier.wait()
            return create_grocery_purchase_batch(
                PurchaseBatchCreate(
                    branch_id=DEFAULT_GROCERY_BRANCH_ID,
                    supplier_id=supplier.id,
                    purchase_date=date(2026, 12, 2),
                    items=[
                        PurchaseBatchItem(
                            product_id=product.id,
                            pieces_qty=10,
                            price_per_piece=Decimal("50.00"),
                        )
                    ],
                ),
                db=db,
                current_user=user,
            )

    def do_sale():
        with Session(engine) as db:
            barrier.wait()
            return create_grocery_sale_batch(
                SaleBatchCreate(
                    branch_id=DEFAULT_GROCERY_BRANCH_ID,
                    sale_date=date(2026, 12, 2),
                    items=[
                        SaleBatchItem(
                            product_id=product.id,
                            pieces_sold=3,
                            price_per_piece=Decimal("100.00"),
                        )
                    ],
                ),
                db=db,
                current_user=user,
            )

    with ThreadPoolExecutor(max_workers=2) as pool:
        f_purchase = pool.submit(do_purchase)
        f_sale = pool.submit(do_sale)
        f_purchase.result()
        f_sale.result()

    db_session.expire_all()
    inv = (
        db_session.query(GroceryInventory)
        .filter_by(branch_id=DEFAULT_GROCERY_BRANCH_ID, product_id=product.id)
        .one()
    )
    assert inv.total_units == 27
    assert inv.version == 3


def test_postgres_concurrent_sales_allow_negative_stock(db_session):
    if db_session.bind.dialect.name != "postgresql":
        pytest.skip("Row-lock concurrency requires isolated PostgreSQL")

    product, _ = _seed_product(db_session, initial_units=10, initial_version=1)
    engine = db_session.get_bind()
    barrier = Barrier(2, timeout=10)
    user = _make_user("user-42")

    def do_sale(qty: int):
        with Session(engine) as db:
            barrier.wait()
            return create_grocery_sale_batch(
                SaleBatchCreate(
                    branch_id=DEFAULT_GROCERY_BRANCH_ID,
                    sale_date=date(2026, 12, 2),
                    items=[
                        SaleBatchItem(
                            product_id=product.id,
                            pieces_sold=qty,
                            price_per_piece=Decimal("100.00"),
                        )
                    ],
                ),
                db=db,
                current_user=user,
            )

    with ThreadPoolExecutor(max_workers=2) as pool:
        f1 = pool.submit(do_sale, 8)
        f2 = pool.submit(do_sale, 7)
        f1.result()
        f2.result()

    db_session.expire_all()
    inv = (
        db_session.query(GroceryInventory)
        .filter_by(branch_id=DEFAULT_GROCERY_BRANCH_ID, product_id=product.id)
        .one()
    )
    assert inv.total_units == -5
    assert inv.version == 3


def test_stocktake_conflict_detects_drop_and_return_to_same_units_and_returns_recent_movements(db_session):
    product, supplier = _seed_product(db_session, initial_units=10, initial_version=1)
    user = _make_user("user-42")
    count_started_at = datetime.now(timezone.utc)

    # Stock drops by 3 then returns by 3 -> total_units is still 10, but version bumped 1 -> 3.
    create_grocery_sale_batch(
        SaleBatchCreate(
            branch_id=DEFAULT_GROCERY_BRANCH_ID,
            sale_date=date(2026, 12, 2),
            items=[
                SaleBatchItem(
                    product_id=product.id,
                    pieces_sold=3,
                    price_per_piece=Decimal("100.00"),
                )
            ],
        ),
        db=db_session,
        current_user=user,
    )
    create_grocery_purchase_batch(
        PurchaseBatchCreate(
            branch_id=DEFAULT_GROCERY_BRANCH_ID,
            supplier_id=supplier.id,
            purchase_date=date(2026, 12, 2),
            items=[
                PurchaseBatchItem(
                    product_id=product.id,
                    pieces_qty=3,
                    price_per_piece=Decimal("50.00"),
                )
            ],
        ),
        db=db_session,
        current_user=user,
    )

    with pytest.raises(HTTPException) as exc_info:
        adjust_grocery_inventory(
            InventoryAdjustRequest(
                branch_id=DEFAULT_GROCERY_BRANCH_ID,
                product_id=product.id,
                adjusted_units=12,
                reason="Physical count",
                expected_version=1,
                count_started_at=count_started_at,
            ),
            db=db_session,
            current_user=user,
        )

    assert exc_info.value.status_code == 409
    detail = exc_info.value.detail
    assert detail["code"] == "STOCK_CHANGED"
    assert detail["current_version"] == 3
    assert detail["current_units"] == 10
    assert len(detail["recent_movements"]) == 2
    assert {m["ref_type"] for m in detail["recent_movements"]} == {"SALE", "PURCHASE"}

    # Employee recounts and resubmits with current_version=3
    res = adjust_grocery_inventory(
        InventoryAdjustRequest(
            branch_id=DEFAULT_GROCERY_BRANCH_ID,
            product_id=product.id,
            adjusted_units=12,
            reason="Physical count after recount",
            expected_version=detail["current_version"],
            count_started_at=datetime.now(timezone.utc),
        ),
        db=db_session,
        current_user=user,
    )
    assert res["new_units"] == 12
    assert res["new_version"] == 4


def test_postgres_concurrent_uninitialized_inventory_and_stocktake_conflict(db_session):
    if db_session.bind.dialect.name != "postgresql":
        pytest.skip("Row-lock concurrency requires isolated PostgreSQL")

    product, supplier = _seed_product(db_session, initial_units=None)
    user = _make_user("user-42")

    items = get_grocery_inventory(branch_id=DEFAULT_GROCERY_BRANCH_ID, db=db_session, current_user=user)
    row = next(item for item in items if item.product_id == product.id)
    assert row.inventory_version == 0
    assert row.boxes_in_stock == 0 and row.pieces_in_stock == 0

    engine = db_session.get_bind()
    barrier = Barrier(2, timeout=10)

    def do_purchase():
        with Session(engine) as db:
            barrier.wait()
            return create_grocery_purchase_batch(
                PurchaseBatchCreate(
                    branch_id=DEFAULT_GROCERY_BRANCH_ID,
                    supplier_id=supplier.id,
                    purchase_date=date(2026, 12, 2),
                    items=[
                        PurchaseBatchItem(
                            product_id=product.id,
                            pieces_qty=10,
                            price_per_piece=Decimal("50.00"),
                        )
                    ],
                ),
                db=db,
                current_user=user,
            )

    def do_sale():
        with Session(engine) as db:
            barrier.wait()
            return create_grocery_sale_batch(
                SaleBatchCreate(
                    branch_id=DEFAULT_GROCERY_BRANCH_ID,
                    sale_date=date(2026, 12, 2),
                    items=[
                        SaleBatchItem(
                            product_id=product.id,
                            pieces_sold=2,
                            price_per_piece=Decimal("100.00"),
                        )
                    ],
                ),
                db=db,
                current_user=user,
            )

    with ThreadPoolExecutor(max_workers=2) as pool:
        f1 = pool.submit(do_purchase)
        f2 = pool.submit(do_sale)
        f1.result()
        f2.result()

    db_session.expire_all()
    inv = (
        db_session.query(GroceryInventory)
        .filter_by(branch_id=DEFAULT_GROCERY_BRANCH_ID, product_id=product.id)
        .one()
    )
    assert inv.total_units == 8
    assert inv.version == 2

    # Stocktake opened when uninitialized (expected_version=0) must now conflict
    with pytest.raises(HTTPException) as exc_info:
        adjust_grocery_inventory(
            InventoryAdjustRequest(
                branch_id=DEFAULT_GROCERY_BRANCH_ID,
                product_id=product.id,
                adjusted_units=5,
                reason="Initial count",
                expected_version=0,
            ),
            db=db_session,
            current_user=user,
        )
    assert exc_info.value.status_code == 409
    assert exc_info.value.detail["code"] == "STOCK_CHANGED"
    assert exc_info.value.detail["current_version"] == 2
    assert exc_info.value.detail["current_units"] == 8


def test_postgres_multi_product_reverse_order_batches_do_not_deadlock(db_session):
    if db_session.bind.dialect.name != "postgresql":
        pytest.skip("Row-lock concurrency requires isolated PostgreSQL")

    p1, supplier = _seed_product(db_session, initial_units=20, initial_version=1, sku_prefix="DLA")
    p2, _ = _seed_product(db_session, initial_units=30, initial_version=1, sku_prefix="DLB")
    assert p1.id < p2.id

    engine = db_session.get_bind()
    barrier = Barrier(2, timeout=10)
    user = _make_user("user-42")

    def do_purchase_reverse():
        with Session(engine) as db:
            barrier.wait()
            return create_grocery_purchase_batch(
                PurchaseBatchCreate(
                    branch_id=DEFAULT_GROCERY_BRANCH_ID,
                    supplier_id=supplier.id,
                    purchase_date=date(2026, 12, 2),
                    items=[
                        PurchaseBatchItem(product_id=p2.id, pieces_qty=5, price_per_piece=Decimal("50.00")),
                        PurchaseBatchItem(product_id=p1.id, pieces_qty=4, price_per_piece=Decimal("50.00")),
                    ],
                ),
                db=db,
                current_user=user,
            )

    def do_sale_forward():
        with Session(engine) as db:
            barrier.wait()
            return create_grocery_sale_batch(
                SaleBatchCreate(
                    branch_id=DEFAULT_GROCERY_BRANCH_ID,
                    sale_date=date(2026, 12, 2),
                    items=[
                        SaleBatchItem(product_id=p1.id, pieces_sold=2, price_per_piece=Decimal("100.00")),
                        SaleBatchItem(product_id=p2.id, pieces_sold=3, price_per_piece=Decimal("100.00")),
                    ],
                ),
                db=db,
                current_user=user,
            )

    with ThreadPoolExecutor(max_workers=2) as pool:
        f1 = pool.submit(do_purchase_reverse)
        f2 = pool.submit(do_sale_forward)
        f1.result()
        f2.result()

    db_session.expire_all()
    inv1 = db_session.query(GroceryInventory).filter_by(branch_id=DEFAULT_GROCERY_BRANCH_ID, product_id=p1.id).one()
    inv2 = db_session.query(GroceryInventory).filter_by(branch_id=DEFAULT_GROCERY_BRANCH_ID, product_id=p2.id).one()
    assert inv1.total_units == 22
    assert inv1.version == 3
    assert inv2.total_units == 32
    assert inv2.version == 3


def test_movements_record_created_by_and_reason(db_session):
    product, _ = _seed_product(db_session, initial_units=5, initial_version=1)
    user = _make_user("user-77", username="auditor")

    adjust_grocery_inventory(
        InventoryAdjustRequest(
            branch_id=DEFAULT_GROCERY_BRANCH_ID,
            product_id=product.id,
            adjusted_units=9,
            reason="Cycle count correction",
            expected_version=1,
        ),
        db=db_session,
        current_user=user,
    )

    mv = (
        db_session.query(GroceryStockMovement)
        .filter_by(branch_id=DEFAULT_GROCERY_BRANCH_ID, product_id=product.id)
        .order_by(GroceryStockMovement.id.desc())
        .first()
    )
    assert mv is not None
    assert mv.created_by == "user-77"
    assert mv.reason == "Cycle count correction"

    listed = list_grocery_movements(branch_id=DEFAULT_GROCERY_BRANCH_ID, limit=50, db=db_session, current_user=user)
    match = next(row for row in listed if row["id"] == mv.id)
    assert match["created_by"] == "user-77"
    assert match["reason"] == "Cycle count correction"


def test_non_admin_cannot_adjust_inventory_directly(db_session):
    product, _ = _seed_product(db_session, initial_units=5, initial_version=1)
    staff = _make_user("staff-1", username="staff", role=UserRole.GROCERY_USER)

    with pytest.raises(HTTPException) as exc_info:
        adjust_grocery_inventory(
            InventoryAdjustRequest(
                branch_id=DEFAULT_GROCERY_BRANCH_ID,
                product_id=product.id,
                adjusted_units=9,
                reason="Staff attempt",
                expected_version=1,
            ),
            db=db_session,
            current_user=staff,
        )
    assert exc_info.value.status_code == 403
