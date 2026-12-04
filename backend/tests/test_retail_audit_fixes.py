"""Regression tests for Retail all-pages audit fixes (Batches 1-3)."""

import datetime as dt

from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.core.security import CurrentUser, get_current_app_user
from app.main import app, create_app
from app.models.branch import Branch
from app.models.user import User, UserRole
from app.retail.models.daily_cost import DailyCostRecord
from app.retail.models.import_batch import ImportBatch, ImportBatchStatus, ImportType
from app.retail.models.sale import Sale
from app.retail.models.zero_selling import ZeroSellingRecord
from app.services import response_cache


def test_unhandled_exception_includes_cors_headers():
    isolated_app = create_app()

    @isolated_app.get("/api/_test_boom")
    def _boom():
        raise RuntimeError("boom")

    with TestClient(isolated_app, raise_server_exceptions=False) as test_client:
        res = test_client.get(
            "/api/_test_boom",
            headers={"Origin": "http://localhost:5174"},
        )
    assert res.status_code == 500
    assert res.json() == {"detail": "Internal Server Error"}
    assert res.headers.get("access-control-allow-origin") == "http://localhost:5174"


def test_import_history_paged_preserves_legacy_list(
    authed_client: TestClient, db_session: Session
):
    branch = Branch(name="CentralStore", phone_number="000", address="TBD")
    db_session.add(branch)
    db_session.flush()
    user = User(
        id="test-user-id",
        name="Admin",
        email="admin@example.com",
        role=UserRole.ADMIN,
        branch_id=None,
    )
    db_session.add(user)
    db_session.flush()
    for idx, fname in enumerate(("alpha_sale.xlsx", "beta_inv.xlsx", "gamma_sale.xlsx")):
        db_session.add(
            ImportBatch(
                id=f"batch-{idx}",
                import_type=ImportType.SALES if idx != 1 else ImportType.INVENTORY,
                filename=fname,
                branch_id=branch.id,
                uploaded_by=user.id,
                status=ImportBatchStatus.COMPLETED,
                summary={},
                created_at=dt.datetime(2026, 11, 20, 10, idx),
            )
        )
    db_session.commit()

    legacy = authed_client.get("/api/imports/history")
    assert legacy.status_code == 200
    assert isinstance(legacy.json(), list)
    assert len(legacy.json()) == 3

    paged = authed_client.get("/api/imports/history?paged=true&page=1&page_size=1&search=sale")
    assert paged.status_code == 200
    body = paged.json()
    assert body["total"] == 2
    assert len(body["rows"]) == 1
    assert body["rows"][0]["filename"] == "gamma_sale.xlsx"


def test_zero_selling_conversion_sql_paged_and_search(
    authed_client: TestClient, db_session: Session
):
    b1 = Branch(name="CentralStore", phone_number="000", address="TBD")
    b2 = Branch(name="WestMall", phone_number="000", address="TBD")
    db_session.add_all([b1, b2])
    db_session.flush()
    db_session.add(
        User(
            id="test-user-id",
            name="Admin",
            email="admin@example.com",
            role=UserRole.ADMIN,
            branch_id=None,
        )
    )
    day = dt.date(2026, 11, 20)
    db_session.add(
        Sale(
            branch_id=b1.id,
            sale_date=day,
            slip_id="s-1",
            slip_number="001",
            sale_time="10:00:00",
            sale_hour=10,
            source_file="s.xlsx",
        )
    )
    db_session.add_all(
        [
            ZeroSellingRecord(
                import_batch_id="zs-b1",
                branch_id=b1.id,
                sale_date=day,
                branch="CentralStore",
                category="Shoes",
                reason="Size",
                source_sheet="ZS",
                source_row=1,
            ),
            ZeroSellingRecord(
                import_batch_id="zs-b1",
                branch_id=b2.id,
                sale_date=day,
                branch="WestMall",
                category="Shoes",
                reason="Color",
                source_sheet="ZS",
                source_row=2,
            ),
        ]
    )
    db_session.add(
        ImportBatch(
            id="zs-b1",
            import_type=ImportType.GENERAL,
            filename="zs.xlsx",
            branch_id=b1.id,
            status=ImportBatchStatus.COMPLETED,
            summary={},
        )
    )
    db_session.commit()

    res = authed_client.get("/api/zero-selling/conversion?search=Central")
    assert res.status_code == 200
    body = res.json()
    assert body["total"] == 1
    assert body["rows"][0]["Branch"] == "CentralStore"
    assert body["rows"][0]["SalesSlips"] == 1
    assert body["rows"][0]["ZeroSelling"] == 1
    assert body["rows"][0]["ConversionRate"] == 50.0


def test_daily_costs_rows_include_unique_id(
    authed_client: TestClient, db_session: Session
):
    branch = Branch(name="CentralStore", phone_number="000", address="TBD")
    db_session.add(branch)
    db_session.flush()
    db_session.add(
        User(
            id="test-user-id",
            name="Admin",
            email="admin@example.com",
            role=UserRole.ADMIN,
            branch_id=None,
        )
    )
    db_session.add(
        ImportBatch(
            id="dc-b1",
            import_type=ImportType.GENERAL,
            filename="dc.xlsx",
            branch_id=branch.id,
            status=ImportBatchStatus.COMPLETED,
            summary={},
        )
    )
    db_session.flush()
    for sheet in ("Sheet1", "Sheet2"):
        db_session.add(
            DailyCostRecord(
                import_batch_id="dc-b1",
                branch_id=branch.id,
                cost_date=dt.date(2026, 11, 20),
                branch="CentralStore",
                source_sheet=sheet,
            )
        )
    db_session.commit()

    res = authed_client.get("/api/daily-costs?page=1&page_size=20")
    assert res.status_code == 200
    rows = res.json()["rows"]
    assert len(rows) == 2
    assert len({r["id"] for r in rows}) == 2


def test_get_current_app_user_micro_cache(db_session: Session):
    branch = Branch(name="CentralStore", phone_number="000", address="TBD")
    db_session.add(branch)
    db_session.flush()
    db_session.add(
        User(
            id="u-1",
            name="Manager",
            email="mgr@example.com",
            role=UserRole.RETAIL_MANAGEMENT,
            branch_id=branch.id,
            auth_user_id="auth-1",
        )
    )
    db_session.commit()

    current = CurrentUser(id="auth-1", email="mgr@example.com")
    first = get_current_app_user(current=current, db=db_session)
    assert first.branch is not None
    assert first.branch.name == "CentralStore"

    # Simulate PostgreSQL dialect micro-TTL hit + zero-SQL reuse
    from sqlalchemy import event

    bind = db_session.get_bind()
    orig_dialect = bind.dialect
    sql_calls = {"n": 0}

    def _count_sql(*_args, **_kwargs):
        sql_calls["n"] += 1

    class _PgDialect:
        def __getattr__(self, item):
            return "postgresql" if item == "name" else getattr(orig_dialect, item)

    bind.dialect = _PgDialect()  # type: ignore[assignment]
    event.listen(bind, "before_cursor_execute", _count_sql)
    try:
        second = get_current_app_user(current=current, db=db_session)
        assert second.id == "u-1"
        assert second.branch is not None and second.branch.name == "CentralStore"
        assert sql_calls["n"] == 1

        third = get_current_app_user(current=current, db=db_session)
        assert third.id == "u-1"
        assert third.branch is not None and third.branch.name == "CentralStore"
        assert sql_calls["n"] == 1  # Zero SQL on micro-cache hit
    finally:
        event.remove(bind, "before_cursor_execute", _count_sql)
        bind.dialect = orig_dialect
        response_cache.clear_prefix("app_user")
