import os
import pytest
from contextlib import contextmanager
from decimal import Decimal
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event, text
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.security import get_current_app_user
from app.db.base import Base
from app.db.session import get_db
from app.grocery.models import (
    GroceryCategory,
    GroceryPaymentMethod,
    GroceryProduct,
    GrocerySupplier,
)
from app.grocery.router import DEFAULT_GROCERY_BRANCH_ID
from app.main import app
from app.models.branch import Branch
from app.models.user import User, UserRole
from tests.pg_test_schema import drop_pg_test_schema, prepare_pg_test_schema

# Ensure all models are registered before Base.metadata.create_all
from app.models import *  # noqa: F401,F403

BRANCH_A_ID = "branch-a-id"
BRANCH_B_ID = "branch-b-id"


@pytest.fixture
def db_session():
    """Isolated DB session for grocery tests with SQLite FK enforcement enabled (or PG via TEST_DATABASE_URL)."""
    test_db_url = os.getenv("TEST_DATABASE_URL", "").strip()
    if test_db_url.startswith("postgresql"):
        engine = create_engine(test_db_url)
        prepare_pg_test_schema(engine)
        TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
        session = TestingSessionLocal()
    else:
        engine = create_engine(
            "sqlite:///:memory:",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )

        @event.listens_for(engine, "connect")
        def do_connect(dbapi_connection, connection_record):
            dbapi_connection.execute("ATTACH DATABASE ':memory:' AS grocery")
            dbapi_connection.execute("PRAGMA foreign_keys=ON")

        Base.metadata.create_all(engine)
        TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
        session = TestingSessionLocal()

    # Seed branches required by FK constraints across grocery tables
    for bid, name in [
        (DEFAULT_GROCERY_BRANCH_ID, "Demo Grocery"),
        (BRANCH_A_ID, "Branch A"),
        (BRANCH_B_ID, "Branch B"),
    ]:
        session.add(
            Branch(
                id=bid,
                name=name,
                phone_number="090000000",
                address="Metro City",
            )
        )
    # Seed default Cash payment method
    session.add(GroceryPaymentMethod(name="Cash", code="cash", is_active=True))
    session.commit()

    try:
        yield session
    finally:
        session.close()
        if test_db_url.startswith("postgresql"):
            drop_pg_test_schema(engine)
            engine.dispose()


@pytest.fixture
def client(db_session: Session) -> TestClient:
    def override_get_db():
        yield db_session

    app.dependency_overrides[get_db] = override_get_db
    try:
        yield TestClient(app)
    finally:
        app.dependency_overrides.pop(get_db, None)


@pytest.fixture(autouse=True)
def _auth_grocery_user(request):
    if "no_grocery_auth" in request.keywords:
        yield
        return
    grocery_user = User(
        id="grocery-suite-user",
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


@pytest.fixture
def auth_as():
    @contextmanager
    def _switch(role: UserRole = UserRole.GROCERY_USER, branch_id: str | None = DEFAULT_GROCERY_BRANCH_ID):
        prev = app.dependency_overrides.get(get_current_app_user)
        user = User(
            id=f"user-{role.value}-{branch_id or 'none'}",
            name="Test User",
            email=f"{role.value}@example.com",
            role=role,
            branch_id=branch_id,
        )
        app.dependency_overrides[get_current_app_user] = lambda: user
        try:
            yield user
        finally:
            if prev is not None:
                app.dependency_overrides[get_current_app_user] = prev
            else:
                app.dependency_overrides.pop(get_current_app_user, None)

    return _switch


@pytest.fixture
def make_category(db_session: Session):
    def _make(name: str = "Beverages", description: str | None = None) -> GroceryCategory:
        cat = GroceryCategory(name=name, description=description)
        db_session.add(cat)
        db_session.commit()
        db_session.refresh(cat)
        return cat

    return _make


@pytest.fixture
def make_supplier(db_session: Session):
    def _make(name: str = "Main Supplier") -> GrocerySupplier:
        sup = GrocerySupplier(name=name)
        db_session.add(sup)
        db_session.commit()
        db_session.refresh(sup)
        return sup

    return _make


@pytest.fixture
def make_product(db_session: Session):
    def _make(
        name: str = "Test Drink",
        units_per_box: int = 10,
        selling_price_box: Decimal = Decimal("20000.00"),
        selling_price_piece: Decimal = Decimal("2200.00"),
        sku_code: str | None = None,
        category_id: int | None = None,
        is_active: bool = True,
    ) -> GroceryProduct:
        prod = GroceryProduct(
            name=name,
            units_per_box=units_per_box,
            selling_price_box=selling_price_box,
            selling_price_piece=selling_price_piece,
            sku_code=sku_code,
            category_id=category_id,
            is_active=is_active,
        )
        db_session.add(prod)
        db_session.commit()
        db_session.refresh(prod)
        return prod

    return _make
