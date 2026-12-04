"""Regression and performance-invariant tests for Retail Batch A optimizations."""

from datetime import date, datetime, timedelta

from fastapi.testclient import TestClient
from sqlalchemy import event
from sqlalchemy.orm import Session

from app.models.branch import Branch
from app.models.user import User, UserRole
from app.retail.models.import_batch import ImportBatch, ImportBatchStatus, ImportType
from app.retail.models.product import Product
from app.retail.models.purchase import Purchase, PurchaseLine
from app.retail.models.sale import Sale, SaleLine
from app.retail.models.stock_level import StockLevel
from app.retail.services import data_quality
from app.retail.services.purchasing import get_purchasing_recommendations
from app.services import dashboard as dashboard_service
from app.services import response_cache


def _seed_admin(db: Session) -> User:
    user = User(
        id="test-user-id",
        name="Admin",
        email="admin@test.local",
        role=UserRole.ADMIN,
        branch_id=None,
    )
    db.add(user)
    return user


def test_cost_aggregation_matches_line_level_pricing(db_session: Session):
    branch = Branch(id="b1", name="Retail 1", phone_number="09", address="Road")
    p1 = Product(id="p1", stock_code="SKU-1", description="Runner", group_name="Sport")
    p2 = Product(id="p2", stock_code="SKU-2", description="Sandal", group_name="Casual")
    p3 = Product(id="p3", stock_code="SKU-3", description="Unpriced", group_name="Casual")
    db_session.add_all([branch, p1, p2, p3])
    db_session.flush()

    day1 = date(2026, 10, 10)
    day2 = date(2026, 10, 12)
    pur = Purchase(id="pur1", branch_id="b1", purchase_date=date(2026, 10, 5))
    db_session.add(pur)
    db_session.flush()
    db_session.add_all([
        PurchaseLine(purchase_id="pur1", product_id="p1", quantity=20, buying_price=100),
        PurchaseLine(purchase_id="pur1", product_id="p2", quantity=10, buying_price=200),
    ])

    s1 = Sale(id="s1", branch_id="b1", slip_id="S1", slip_number="001", sale_date=day1)
    s2 = Sale(id="s2", branch_id="b1", slip_id="S2", slip_number="002", sale_date=day1)
    s3 = Sale(id="s3", branch_id="b1", slip_id="S3", slip_number="003", sale_date=day2)
    db_session.add_all([s1, s2, s3])
    db_session.flush()

    # Multiple lines for the same (product, date) on day1 and mixed priced/unpriced on day2.
    db_session.add_all([
        SaleLine(sale_id="s1", line_id="l1", line_no=1, product_id="p1", qty=2, net_amount=300),
        SaleLine(sale_id="s2", line_id="l2", line_no=1, product_id="p1", qty=3, net_amount=450),
        SaleLine(sale_id="s2", line_id="l3", line_no=2, product_id="p2", qty=1, net_amount=350),
        SaleLine(sale_id="s3", line_id="l4", line_no=1, product_id="p1", qty=1, net_amount=150),
        SaleLine(sale_id="s3", line_id="l5", line_no=2, product_id="p3", qty=2, net_amount=400),
    ])
    db_session.commit()

    net_rev, cogs, priced_rev, txns, products, trend = dashboard_service._cost_totals_and_products(
        db_session, "b1", date(2026, 10, 1), date(2026, 10, 15)
    )
    only_net, only_cogs, only_priced = dashboard_service._cost_totals_only(
        db_session, "b1", date(2026, 10, 1), date(2026, 10, 15)
    )

    # p1: (2+3+1)*100 = 600 cost, 900 net; p2: 1*200 = 200 cost, 350 net; p3: unpriced, 400 net
    assert net_rev == 1650.0
    assert cogs == 800.0
    assert priced_rev == 1250.0
    assert txns == 3
    assert (only_net, only_cogs, only_priced) == (net_rev, cogs, priced_rev)
    assert [p["stock_code"] for p in products] == ["SKU-1", "SKU-2"]
    by_day = {pt["date"]: pt for pt in trend}
    assert by_day[day1.isoformat()]["estimated_cost"] == 700.0
    assert by_day[day2.isoformat()]["estimated_cost"] == 100.0


def test_overview_include_metrics_and_lightweight_decisions_and_alerts_summary(
    authed_client: TestClient, db_session: Session
):
    branch = Branch(id="b-ov", name="Retail Main", phone_number="09", address="Road")
    prod = Product(id="prod-ov", stock_code="OV-1", description="Shoe", group_name="Run")
    db_session.add_all([branch, prod])
    _seed_admin(db_session)
    db_session.flush()
    db_session.add(
        StockLevel(
            branch_id="b-ov",
            product_id="prod-ov",
            on_hand_qty=0,
            selling_price=50000,
            snapshot_at=datetime.now() - timedelta(days=2),
        )
    )
    db_session.commit()

    full_res = authed_client.get(f"/api/dashboard/overview?branch_id={branch.id}&period=30d")
    assert full_res.status_code == 200
    full_body = full_res.json()
    assert "metrics" in full_body

    slim_res = authed_client.get(
        f"/api/dashboard/overview?branch_id={branch.id}&period=30d&include_metrics=false"
    )
    assert slim_res.status_code == 200
    slim_body = slim_res.json()
    assert "metrics" not in slim_body
    assert slim_body["overall_score"] == full_body["overall_score"]
    assert slim_body["alerts"] == full_body["alerts"]

    decisions_res = authed_client.get(f"/api/dashboard/decisions?branch_id={branch.id}")
    assert decisions_res.status_code == 200
    assert decisions_res.json()["alerts"] == full_body["alerts"]

    summary_res = authed_client.get("/api/dashboard/alerts-summary")
    assert summary_res.status_code == 200
    assert summary_res.json()["branches"] == [
        {
            "branch_id": branch.id,
            "branch_name": branch.name,
            "alert_count": len(full_body["alerts"]),
        }
    ]


def test_sql_filtered_numeric_warnings_and_purchasing_price_recovery(db_session: Session):
    branch = Branch(id="b-dq", name="DQ Branch", phone_number="09", address="Road")
    p_clean = Product(id="p-c", stock_code="CLN-1", description="Clean Shoe")
    p_bad = Product(id="p-b", stock_code="BAD-1", description="Bad Shoe")
    user = _seed_admin(db_session)
    db_session.add_all([branch, p_clean, p_bad])
    db_session.flush()

    db_session.add(
        StockLevel(
            branch_id=branch.id,
            product_id=p_clean.id,
            on_hand_qty=5,
            selling_price=None,
            snapshot_at=datetime(2026, 10, 10, 10, 0),
        )
    )
    sale_old = Sale(id="s-old", branch_id=branch.id, slip_id="S-OLD", slip_number="1", sale_date=date(2026, 9, 1))
    sale_new = Sale(id="s-new", branch_id=branch.id, slip_id="S-NEW", slip_number="2", sale_date=date(2026, 10, 5))
    db_session.add_all([sale_old, sale_new])
    db_session.flush()
    db_session.add_all([
        SaleLine(sale_id="s-old", line_id="lo", line_no=1, product_id=p_clean.id, selling_price=30000, qty=1, discount_amount=0, amount=30000, net_amount=30000),
        SaleLine(sale_id="s-new", line_id="ln", line_no=1, product_id=p_clean.id, selling_price=35000, qty=1, discount_amount=0, amount=35000, net_amount=35000),
        SaleLine(sale_id="s-new", line_id="lb", line_no=2, product_id=p_bad.id, selling_price=-10, qty=0, discount_amount=0, amount=0, net_amount=0),
    ])
    pur = Purchase(id="pur-dq", branch_id=branch.id, purchase_date=date(2026, 10, 6))
    db_session.add(pur)
    db_session.flush()
    db_session.add_all([
        PurchaseLine(purchase_id="pur-dq", product_id=p_clean.id, quantity=5, buying_price=15000),
        PurchaseLine(purchase_id="pur-dq", product_id=p_bad.id, quantity=0, buying_price=-5),
    ])
    db_session.commit()

    sale_warns = data_quality.sale_numeric_warnings(db_session, user)
    assert len(sale_warns) == 1
    assert any(f["label"] == "Stock Code" and f["value"] == "BAD-1" for f in sale_warns[0]["fields"])

    pur_warns = data_quality.purchase_numeric_warnings(db_session, user)
    assert len(pur_warns) == 1
    assert any(f["label"] == "Stock Code" and f["value"] == "BAD-1" for f in pur_warns[0]["fields"])

    recs = get_purchasing_recommendations(db_session, branch.id)
    by_code = {r["StockCode"]: r for r in recs["rows"]}
    assert by_code["CLN-1"]["SellingPrice"] == 35000.0


def test_response_cache_prefix_clear_lru_and_batch_versions(db_session: Session):
    b1 = Branch(id="b-v1", name="V1", phone_number="09", address="Road")
    b2 = Branch(id="b-v2", name="V2", phone_number="09", address="Road")
    db_session.add_all([b1, b2])
    db_session.flush()
    db_session.add(
        ImportBatch(
            id="ib-v1",
            branch_id="b-v1",
            import_type=ImportType.SALES,
            status=ImportBatchStatus.COMPLETED,
            summary={},
        )
    )
    db_session.commit()

    versions = response_cache.import_data_versions_by_branch(db_session, ("b-v1", "b-v2"))
    assert versions["b-v1"] == response_cache.import_data_version(db_session, "b-v1")
    assert versions["b-v2"] == response_cache.import_data_version(db_session, "b-v2")

    calls = {"ov": 0, "rev": 0}
    response_cache.cached(("dashboard_overview", "k1"), lambda: calls.__setitem__("ov", calls["ov"] + 1) or "ov1")
    response_cache.cached(("dashboard_revenue", "k1"), lambda: calls.__setitem__("rev", calls["rev"] + 1) or "rev1")

    response_cache.clear_prefix("dashboard_overview")
    assert response_cache.cached(("dashboard_revenue", "k1"), lambda: "rev2") == "rev1"
    assert response_cache.cached(("dashboard_overview", "k1"), lambda: "ov2") == "ov2"


def test_alerts_summary_skips_heavy_cogs_and_repeats_less_sql(db_session: Session, authed_client: TestClient):
    b1 = Branch(id="b-sql", name="SQL Branch", phone_number="09", address="Road")
    _seed_admin(db_session)
    db_session.add(b1)
    db_session.commit()

    sqls: list[str] = []
    engine = db_session.get_bind()

    def _capture(conn, cursor, statement, parameters, context, executemany):
        sqls.append(statement)

    event.listen(engine, "before_cursor_execute", _capture)
    try:
        res = authed_client.get("/api/dashboard/alerts-summary")
        assert res.status_code == 200
    finally:
        event.remove(engine, "before_cursor_execute", _capture)

    # Second hit should serve purely from response_cache except the single version check.
    sqls_warm: list[str] = []

    def _capture_warm(conn, cursor, statement, parameters, context, executemany):
        sqls_warm.append(statement)

    event.listen(engine, "before_cursor_execute", _capture_warm)
    try:
        res2 = authed_client.get("/api/dashboard/alerts-summary")
        assert res2.status_code == 200
    finally:
        event.remove(engine, "before_cursor_execute", _capture_warm)

    assert len(sqls) <= 35
    assert len(sqls_warm) <= 6
