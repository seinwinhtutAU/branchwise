from concurrent.futures import ThreadPoolExecutor
from datetime import date
from decimal import Decimal
from threading import Barrier
import uuid

import pytest
from fastapi import HTTPException
from sqlalchemy.orm import Session

from app.grocery.models import (
    GroceryDailyClosing,
    GroceryGeneralCost,
    GroceryProduct,
)
from app.grocery.router import (
    DEFAULT_GROCERY_BRANCH_ID,
    create_daily_closing,
    create_grocery_general_cost,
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
    ProductUpdate,
)
from app.models.user import User, UserRole


def _make_user(user_id: str = "p6-user") -> User:
    return User(
        id=user_id,
        name="Phase 6 Tester",
        email=f"{user_id}@example.com",
        role=UserRole.GROCERY_USER,
        branch_id=DEFAULT_GROCERY_BRANCH_ID,
    )


def test_postgres_concurrent_product_update_rejects_stale_writer(db_session):
    if db_session.bind.dialect.name != "postgresql":
        pytest.skip("Row-lock concurrency requires isolated PostgreSQL")

    suffix = uuid.uuid4().hex[:8].upper()
    prod = GroceryProduct(
        sku_code=f"P6-{suffix}",
        name=f"P6-Product-{suffix}",
        unit_mode="PIECE",
        units_per_box=1,
        selling_price_piece=Decimal("100.00"),
        is_active=True,
    )
    db_session.add(prod)
    db_session.commit()
    pid = prod.id
    engine = db_session.get_bind()
    barrier = Barrier(2, timeout=10)

    def writer(new_price: Decimal):
        with Session(engine) as db:
            try:
                barrier.wait()
                res = update_grocery_product(
                    pid,
                    ProductUpdate(
                        selling_price_piece=new_price,
                        expected_version=1,
                    ),
                    db=db,
                )
                return ("saved", res["version"])
            except HTTPException as exc:
                return (exc.detail["code"], exc.detail["current_version"])

    with ThreadPoolExecutor(max_workers=2) as pool:
        f1 = pool.submit(writer, Decimal("120.00"))
        f2 = pool.submit(writer, Decimal("150.00"))
        outcomes = [f1.result(), f2.result()]

    assert sorted(outcomes) == [("PRODUCT_CHANGED", 2), ("saved", 2)]


def test_general_cost_optimistic_locking_on_update_and_delete(db_session):
    user = _make_user("p6-cost")
    created = create_grocery_general_cost(
        GeneralCostCreate(
            branch_id=DEFAULT_GROCERY_BRANCH_ID,
            cost_date=date(2026, 12, 2),
            category="Supplies",
            amount=Decimal("2500.00"),
            payment_method="Cash",
            description="Bags",
        ),
        db=db_session,
        current_user=user,
    )
    assert created.version == 1

    updated = update_grocery_general_cost(
        created.id,
        GeneralCostUpdate(amount=Decimal("3000.00"), expected_version=1),
        db=db_session,
        current_user=user,
    )
    assert updated.version == 2
    assert updated.amount == Decimal("3000.00")

    with pytest.raises(HTTPException) as exc_upd:
        update_grocery_general_cost(
            created.id,
            GeneralCostUpdate(amount=Decimal("3500.00"), expected_version=1),
            db=db_session,
            current_user=user,
        )
    assert exc_upd.value.status_code == 409
    assert exc_upd.value.detail["code"] == "EXPENSE_CHANGED"
    assert exc_upd.value.detail["current_version"] == 2

    with pytest.raises(HTTPException) as exc_del:
        delete_grocery_general_cost(
            created.id,
            expected_version=1,
            db=db_session,
            current_user=user,
        )
    assert exc_del.value.status_code == 409
    assert exc_del.value.detail["code"] == "EXPENSE_CHANGED"

    deleted = delete_grocery_general_cost(
        created.id,
        expected_version=2,
        db=db_session,
        current_user=user,
    )
    assert deleted["deleted_id"] == created.id
    assert db_session.query(GroceryGeneralCost).filter_by(id=created.id).first() is None


def test_daily_closing_optimistic_locking_on_upsert_update_and_delete(db_session):
    user = _make_user("p6-close")
    target_date = date(2026, 12, 1)
    db_session.query(GroceryDailyClosing).filter_by(
        branch_id=DEFAULT_GROCERY_BRANCH_ID,
        closing_date=target_date,
    ).delete()
    db_session.commit()

    c1 = create_daily_closing(
        DailyClosingCreate(
            branch_id=DEFAULT_GROCERY_BRANCH_ID,
            closing_date=target_date,
            starting_cash=Decimal("5000.00"),
            cash_total=Decimal("5000.00"),
            online_total=Decimal("0.00"),
        ),
        db=db_session,
        current_user=user,
    )
    assert c1.version == 1

    # Upsert via POST with matching expected_version=1 bumps version to 2
    c2 = create_daily_closing(
        DailyClosingCreate(
            branch_id=DEFAULT_GROCERY_BRANCH_ID,
            closing_date=target_date,
            starting_cash=Decimal("5000.00"),
            cash_total=Decimal("6000.00"),
            online_total=Decimal("0.00"),
            expected_version=1,
        ),
        db=db_session,
        current_user=user,
    )
    assert c2.version == 2

    # Stale POST upsert or PUT update with expected_version=1 must fail with 409 CLOSING_CHANGED
    with pytest.raises(HTTPException) as exc_upsert:
        create_daily_closing(
            DailyClosingCreate(
                branch_id=DEFAULT_GROCERY_BRANCH_ID,
                closing_date=target_date,
                starting_cash=Decimal("5000.00"),
                cash_total=Decimal("7000.00"),
                online_total=Decimal("0.00"),
                expected_version=1,
            ),
            db=db_session,
            current_user=user,
        )
    assert exc_upsert.value.status_code == 409
    assert exc_upsert.value.detail["code"] == "CLOSING_CHANGED"
    assert exc_upsert.value.detail["current_version"] == 2

    with pytest.raises(HTTPException) as exc_put:
        update_daily_closing(
            c1.id,
            DailyClosingUpdate(notes="Stale edit", expected_version=1),
            db=db_session,
            current_user=user,
        )
    assert exc_put.value.status_code == 409
    assert exc_put.value.detail["code"] == "CLOSING_CHANGED"

    # Matching PUT bumps version to 3, then DELETE with version=3 succeeds
    c3 = update_daily_closing(
        c1.id,
        DailyClosingUpdate(notes="Verified count", expected_version=2),
        db=db_session,
        current_user=user,
    )
    assert c3.version == 3

    with pytest.raises(HTTPException) as exc_del:
        delete_daily_closing(c1.id, expected_version=2, db=db_session, current_user=user)
    assert exc_del.value.status_code == 409

    res = delete_daily_closing(c1.id, expected_version=3, db=db_session, current_user=user)
    assert res["deleted_id"] == c1.id
