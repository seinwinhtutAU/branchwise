"""Tests for Retail Batch B optimizations: sale_hour SQL bucketing, indexes, and multi-branch SQL batching."""

from datetime import date, datetime
import pandas as pd
from sqlalchemy import event, inspect
from sqlalchemy.orm import Session

from app.models.branch import Branch
from app.retail.models.import_batch import ImportBatch, ImportBatchStatus, ImportType
from app.retail.models.product import Product
from app.retail.models.purchase import Purchase, PurchaseLine
from app.retail.models.sale import Sale, SaleLine
from app.retail.models.stock_level import StockLevel
from app.retail.models.zero_selling import ZeroSellingRecord
from app.retail.services.sales_persist import persist_sales
from app.services import dashboard as dashboard_service


def test_persist_sales_populates_sale_hour_and_heatmaps_match_fallback(db_session: Session):
    branch = Branch(id="b-hr", name="Hour Branch", phone_number="09", address="Road")
    db_session.add(branch)
    db_session.commit()

    df = pd.DataFrame([
        {
            "SlipID": "SL-1",
            "SlipNumber": "001",
            "LineID": "SL-1-1",
            "LineNo": 1,
            "Date": "2026-10-12",
            "Time": "14:25:00",
            "StockCode": "H1",
            "Description": "Shoe H1",
            "Selling_Price": 200.0,
            "Qty": 2.0,
            "UOM": "PAIR",
            "Discount_Amount": 0.0,
            "Amount": 400.0,
            "Net_Amount": 400.0,
        }
    ])
    persist_sales(db_session, df, branch_id="b-hr", location_raw=None, source_file="f.xlsx")

    # Add a legacy-style row with sale_hour=None to ensure fallback still parses sale_time.
    prod = db_session.query(Product).filter(Product.stock_code == "H1").one()
    legacy_sale = Sale(
        id="s-leg",
        branch_id="b-hr",
        slip_id="SL-2",
        slip_number="002",
        sale_date=date(2026, 10, 12),
        sale_time="06:15 PM",
        sale_hour=None,
    )
    db_session.add(legacy_sale)
    db_session.flush()
    db_session.add(
        SaleLine(sale_id="s-leg", line_id="ll-1", line_no=1, product_id=prod.id, qty=1, net_amount=150)
    )
    db_session.commit()

    persisted_sale = db_session.query(Sale).filter(Sale.slip_id == "SL-1").one()
    assert persisted_sale.sale_hour == 14

    rev_heat = dashboard_service._revenue_heatmap(db_session, "b-hr", date(2026, 10, 12), date(2026, 10, 12))
    assert rev_heat == [
        {"weekday": 0, "hour_band": "14-15", "net_revenue": 400.0},
        {"weekday": 0, "hour_band": "18-19", "net_revenue": 150.0},
    ]

    foot_heat = dashboard_service._footfall_heatmap(db_session, "b-hr", date(2026, 10, 12), date(2026, 10, 12))
    assert foot_heat == [
        {"weekday": 0, "hour_band": "14-15", "transaction_count": 1},
        {"weekday": 0, "hour_band": "18-19", "transaction_count": 1},
    ]

    hourly, peak_period, _, _ = dashboard_service._hourly_demand(
        db_session, "b-hr", date(2026, 10, 12), date(2026, 10, 12)
    )
    by_hr = {row["hour"]: row for row in hourly}
    assert by_hr["14"] == {"hour": "14", "count": 1, "net_revenue": 400.0}
    assert by_hr["18"] == {"hour": "18", "count": 1, "net_revenue": 150.0}
    assert peak_period == "14:00 - 15:00"


def test_basket_stats_sql_buckets_and_all_branches_constant_sql_count(db_session: Session):
    branches = [
        Branch(id=f"b{i}", name=f"Branch {i}", phone_number="09", address="Road")
        for i in range(1, 5)
    ]
    products = [
        Product(id=f"p{i}", stock_code=f"SKU-{i:02d}", description=f"Item {i}", group_name="Cat")
        for i in range(1, 15)
    ]
    db_session.add_all(branches + products)
    db_session.flush()

    day = date(2026, 10, 15)
    snap = datetime(2026, 10, 15, 20, 0)
    # Give SKU-12 moderate per-branch sales across all 4 branches (not top-10 individually)
    # while SKUs 1..11 sell slightly more per-branch in only Branch 1 so SKU-12 still ranks cross-branch.
    for i in range(1, 12):
        s = Sale(id=f"s_b1_{i}", branch_id="b1", slip_id=f"B1-{i}", slip_number=str(i), sale_date=day, sale_hour=10)
        db_session.add(s)
        db_session.flush()
        db_session.add(SaleLine(sale_id=s.id, line_id=f"l_{i}", line_no=1, product_id=f"p{i}", qty=1, selling_price=100, net_amount=100))

    # Multi-line slip (7 lines) to test 6+ bucket in _basket_stats
    big_sale = Sale(id="s_big", branch_id="b1", slip_id="BIG-1", slip_number="99", sale_date=day, sale_hour=11)
    db_session.add(big_sale)
    db_session.flush()
    for ln in range(1, 8):
        db_session.add(SaleLine(sale_id="s_big", line_id=f"big_{ln}", line_no=ln, product_id="p12", qty=1, selling_price=20, net_amount=20))

    for bi in range(1, 5):
        batch = ImportBatch(
            id=f"ib_{bi}",
            branch_id=f"b{bi}",
            import_type=ImportType.GENERAL,
            status=ImportBatchStatus.COMPLETED,
            summary={},
        )
        pur = Purchase(id=f"pur_{bi}", branch_id=f"b{bi}", purchase_date=date(2026, 10, 10))
        db_session.add_all([batch, pur])
        db_session.flush()
        db_session.add(PurchaseLine(purchase_id=pur.id, product_id="p12", quantity=5, buying_price=10))
        db_session.add(StockLevel(branch_id=f"b{bi}", product_id="p12", on_hand_qty=4, buying_price=10, snapshot_at=snap))
        if bi > 1:
            s_other = Sale(id=f"s_other_{bi}", branch_id=f"b{bi}", slip_id=f"O-{bi}", slip_number="1", sale_date=day, sale_hour=12)
            db_session.add(s_other)
            db_session.flush()
            db_session.add(SaleLine(sale_id=s_other.id, line_id=f"lo_{bi}", line_no=1, product_id="p12", qty=2, selling_price=40, net_amount=80))
        db_session.add(
            ZeroSellingRecord(
                id=f"zs_{bi}",
                import_batch_id=batch.id,
                branch_id=f"b{bi}",
                branch=f"Branch {bi}",
                sale_date=day,
                category="Size Out",
                reason="No size",
                source_sheet="Z1",
                source_row=bi,
            )
        )
    db_session.commit()

    avg_items, single_share, txn_count, hist = dashboard_service._basket_stats(
        db_session, "b1", day, day
    )
    assert txn_count == 12
    assert hist == {1: 11, 6: 1}
    assert round(single_share, 2) == round(11 / 12 * 100, 2)
    assert round(avg_items, 2) == round((11 + 7) / 12, 2)

    sqls: list[str] = []
    engine = db_session.get_bind()

    def _cap(conn, cursor, statement, parameters, context, executemany):
        sqls.append(statement)

    event.listen(engine, "before_cursor_execute", _cap)
    try:
        all_rev = dashboard_service.build_all_revenue_dashboard(
            db_session, "custom", date_from=day, date_to=day
        )
        rev_sql_cnt = len(sqls)
        sqls.clear()

        all_cost = dashboard_service.build_all_cost_dashboard(
            db_session, "custom", date_from=day, date_to=day
        )
        cost_sql_cnt = len(sqls)
        sqls.clear()

        all_cust = dashboard_service.build_all_customer_dashboard(
            db_session, "custom", date_from=day, date_to=day
        )
        cust_sql_cnt = len(sqls)
        sqls.clear()

        all_sum = dashboard_service.build_all_summary_dashboard(
            db_session, "custom", date_from=day, date_to=day
        )
        sum_sql_cnt = len(sqls)
    finally:
        event.remove(engine, "before_cursor_execute", _cap)

    # Cross-branch SKU-12 total = 140 + 3*80 = 380 -> should appear at top of All-Revenue Top Products!
    assert all_rev["top_products"][0]["stock_code"] == "SKU-12"
    assert all_rev["top_products"][0]["net_revenue"] == 380.0
    assert all_cost["profit_breakdown"]["revenue"] == all_rev["net_revenue"]["value"]
    assert all_cust["total_transactions"]["value"] == 15.0
    assert all_sum["kpis"]["net_revenue"] == all_rev["net_revenue"]["value"]
    assert len(all_sum["branches"]) == 4

    # Queries should stay constant O(1) across 4 branches (not scaling with B * 9).
    assert rev_sql_cnt <= 8
    assert cost_sql_cnt <= 18
    assert cust_sql_cnt <= 10
    assert sum_sql_cnt <= 12


def test_new_retail_indexes_present_in_metadata(db_session: Session):
    inspector = inspect(db_session.get_bind())
    stock_idx = {ix["name"] for ix in inspector.get_indexes("stock_levels")}
    purchase_idx = {ix["name"] for ix in inspector.get_indexes("purchases")}
    product_idx = {ix["name"] for ix in inspector.get_indexes("products")}
    sale_line_idx = {ix["name"] for ix in inspector.get_indexes("sale_lines")}

    assert "ix_stock_levels_product_snapshot_at" in stock_idx
    assert "ix_purchases_purchase_date" in purchase_idx
    assert "ix_products_group_name" in product_idx
    assert "ix_sale_lines_sale_product_metrics" in sale_line_idx
