import importlib
import os
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event, text
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.security import CurrentUser, get_current_user
from app.db.base import Base
from app.db.session import get_db
from app.main import app
from app.services import response_cache
from tests.pg_test_schema import drop_pg_test_schema, prepare_pg_test_schema

# Force-import all models so their tables register on Base.metadata before create_all.
from app.models import *  # noqa: F401,F403


@pytest.fixture(autouse=True)
def _clear_response_cache():
    """response_cache and _PG_ARRAY_COL_CACHE are module-level dicts that outlive any
    one test's db_session — clear both before and after every test."""
    grocery_router_mod = importlib.import_module("app.grocery.router")

    response_cache.clear()
    grocery_router_mod._PG_ARRAY_COL_CACHE.clear()
    yield
    response_cache.clear()
    grocery_router_mod._PG_ARRAY_COL_CACHE.clear()


@pytest.fixture
def db_session():
    test_db_url = os.getenv("TEST_DATABASE_URL", "").strip()
    if test_db_url.startswith("postgresql"):
        engine = create_engine(test_db_url)
        prepare_pg_test_schema(engine)
        TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
        session = TestingSessionLocal()
        try:
            yield session
        finally:
            session.close()
            drop_pg_test_schema(engine)
            engine.dispose()
        return

    engine = create_engine(
        "sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool
    )

    @event.listens_for(engine, "connect")
    def do_connect(dbapi_connection, connection_record):
        dbapi_connection.execute("ATTACH DATABASE ':memory:' AS grocery")

    Base.metadata.create_all(engine)
    TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
    session = TestingSessionLocal()
    try:
        yield session
    finally:
        session.close()


@pytest.fixture
def client(db_session: Session) -> TestClient:
    def override_get_db():
        yield db_session

    app.dependency_overrides[get_db] = override_get_db
    try:
        yield TestClient(app)
    finally:
        app.dependency_overrides.pop(get_db, None)


@pytest.fixture
def authed_client(client: TestClient) -> TestClient:
    app.dependency_overrides[get_current_user] = lambda: CurrentUser(
        id="test-user-id", email="test@example.com"
    )
    try:
        yield client
    finally:
        app.dependency_overrides.pop(get_current_user, None)


class _EveryPlace(set):
    """Stands in for the set of warehouse names: every place counts as one."""

    def __contains__(self, item: object) -> bool:
        return True


@pytest.fixture
def all_places_are_warehouses(monkeypatch: pytest.MonkeyPatch) -> None:
    """For tests about allocating and delivering that do not care where the goods are counted:
    every place behaves as a warehouse, so goods counted at a gate are already in stock."""
    from app.wholesale.services import inventory, places, stock_transfers

    everywhere = lambda db: _EveryPlace()  # noqa: E731
    monkeypatch.setattr(places, "warehouse_names", everywhere)
    monkeypatch.setattr(inventory, "warehouse_names", everywhere)
    monkeypatch.setattr(inventory, "is_warehouse", lambda db, name: True)
    monkeypatch.setattr(stock_transfers, "warehouse_names", everywhere)
