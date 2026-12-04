from datetime import date

from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.models.branch import Branch
from app.models.user import User, UserRole
from app.wholesale.models.entities import (
    ProductGroup,
    Receiving,
    ReceivingItem,
    ReceivingPackage,
    Shipment,
    ShipmentStop,
    StockTransfer,
    StockTransferLine,
    SupplierVoucher,
    SupplierVoucherLine,
    WholesaleStockMovement,
    WholesaleUnit,
)
from app.wholesale.services.dashboard import _customer_receivables_summary
from app.wholesale.services.inventory import available_color_pairs_at_location


def _setup_two_vouchers_two_warehouses(db: Session) -> tuple[SupplierVoucher, SupplierVoucher]:
    branch = Branch(name="Wholesale", phone_number="0", address="Here")
    db.add(branch)
    db.commit()
    db.add(
        User(
            id="test-user-id",
            name="Tester",
            email="t@example.com",
            role=UserRole.WHOLESALE,
            branch_id=branch.id,
        )
    )

    v1 = SupplierVoucher(
        branch_id=branch.id,
        voucher_no="SV-001",
        supplier_name="Supplier Alpha",
        voucher_date=date(2026, 11, 20),
        carrier_name="Cargo",
        total_packages=1,
        lines=[
            SupplierVoucherLine(
                stock_code="A100",
                description="Shoe A",
                product_group=ProductGroup.MAN,
                color_breakdown="black4s",
                colors=[],
                unit=WholesaleUnit.SET,
                quantity_pairs=24,
                buying_price=10000,
                selling_price=15000,
                customer_name="Staff D",
            ),
            SupplierVoucherLine(
                stock_code="B200",
                description="Other customer item",
                product_group=ProductGroup.MAN,
                color_breakdown="white2s",
                colors=[],
                unit=WholesaleUnit.SET,
                quantity_pairs=12,
                buying_price=10000,
                selling_price=20000,
                customer_name="Ko Kyaw",
            ),
        ],
    )
    v2 = SupplierVoucher(
        branch_id=branch.id,
        voucher_no="SV-002",
        supplier_name="Supplier Beta",
        voucher_date=date(2026, 11, 25),
        carrier_name="Cargo",
        total_packages=1,
        lines=[
            SupplierVoucherLine(
                stock_code="C300",
                description="Shoe C",
                product_group=ProductGroup.MAN,
                color_breakdown="red2s",
                colors=[],
                unit=WholesaleUnit.SET,
                quantity_pairs=12,
                buying_price=12000,
                selling_price=18000,
                customer_name="Staff D",
            ),
        ],
    )
    db.add_all([v1, v2])
    db.flush()

    s1 = Shipment(
        branch_id=branch.id,
        shipment_no="SHP-1",
        voucher_no="SV-001",
        supplier_name="Supplier Alpha",
        carrier_name="Cargo",
        sent_on=date(2026, 11, 20),
        total_packages=1,
        total_quantity_pairs=36,
        total_unit=WholesaleUnit.SET,
        packages_sent_by_cargo=1,
        stops=[ShipmentStop(leg_order=1, stop_name="Gate", carrier_name="", packages_received=1, is_gate=True)],
    )
    s2 = Shipment(
        branch_id=branch.id,
        shipment_no="SHP-2",
        voucher_no="SV-002",
        supplier_name="Supplier Beta",
        carrier_name="Cargo",
        sent_on=date(2026, 11, 25),
        total_packages=1,
        total_quantity_pairs=12,
        total_unit=WholesaleUnit.SET,
        packages_sent_by_cargo=1,
        stops=[ShipmentStop(leg_order=1, stop_name="Gate", carrier_name="", packages_received=1, is_gate=True)],
    )
    db.add_all([s1, s2])
    db.flush()

    db.add_all([
        Receiving(
            branch_id=branch.id,
            receiving_no="RCV-1",
            shipment_id=s1.id,
            stop_id=s1.stops[0].id,
            shipment_no="SHP-1",
            voucher_no="SV-001",
            supplier_name="Supplier Alpha",
            gate="Gate",
            received_on=date(2026, 11, 21),
            total_packages=1,
            total_quantity_pairs=36,
            total_unit=WholesaleUnit.SET,
            packages=[
                ReceivingPackage(
                    package_no=1,
                    opened=True,
                    received_on=date(2026, 11, 21),
                    items=[
                        ReceivingItem(
                            stock_code="A100",
                            description="Shoe A",
                            product_group=ProductGroup.MAN,
                            color_breakdown="black4s",
                            colors=[],
                            unit=WholesaleUnit.SET,
                            quantity_pairs=24,
                        ),
                        ReceivingItem(
                            stock_code="B200",
                            description="Other customer item",
                            product_group=ProductGroup.MAN,
                            color_breakdown="white2s",
                            colors=[],
                            unit=WholesaleUnit.SET,
                            quantity_pairs=12,
                        ),
                    ],
                )
            ],
        ),
        Receiving(
            branch_id=branch.id,
            receiving_no="RCV-2",
            shipment_id=s2.id,
            stop_id=s2.stops[0].id,
            shipment_no="SHP-2",
            voucher_no="SV-002",
            supplier_name="Supplier Beta",
            gate="Gate",
            received_on=date(2026, 11, 25),
            total_packages=1,
            total_quantity_pairs=12,
            total_unit=WholesaleUnit.SET,
            packages=[
                ReceivingPackage(
                    package_no=1,
                    opened=True,
                    received_on=date(2026, 11, 25),
                    items=[
                        ReceivingItem(
                            stock_code="C300",
                            description="Shoe C",
                            product_group=ProductGroup.MAN,
                            color_breakdown="red2s",
                            colors=[],
                            unit=WholesaleUnit.SET,
                            quantity_pairs=12,
                        ),
                    ],
                )
            ],
        ),
        StockTransfer(
            branch_id=branch.id,
            voucher_id=v1.id,
            voucher_no="SV-001",
            from_location="Gate",
            to_location="Main WH",
            moved_on=date(2026, 11, 22),
            counted_on=date(2026, 11, 22),
            recorded_by_user_id="test-user-id",
            lines=[
                StockTransferLine(
                    stock_code="A100",
                    description="Shoe A",
                    product_group=ProductGroup.MAN,
                    color_breakdown="black4s",
                    unit=WholesaleUnit.SET,
                    quantity_pairs=24,
                    counted_quantity_pairs=24,
                    counted_color_breakdown="black4s",
                ),
            ],
        ),
        StockTransfer(
            branch_id=branch.id,
            voucher_id=v2.id,
            voucher_no="SV-002",
            from_location="Gate",
            to_location="Annex WH",
            moved_on=date(2026, 11, 25),
            counted_on=date(2026, 11, 25),
            recorded_by_user_id="test-user-id",
            lines=[
                StockTransferLine(
                    stock_code="C300",
                    description="Shoe C",
                    product_group=ProductGroup.MAN,
                    color_breakdown="red2s",
                    unit=WholesaleUnit.SET,
                    quantity_pairs=12,
                    counted_quantity_pairs=12,
                    counted_color_breakdown="red2s",
                ),
            ],
        ),
    ])
    db.commit()
    db.refresh(v1)
    db.refresh(v2)
    return v1, v2


def test_cross_voucher_multi_warehouse_customer_delivery(authed_client: TestClient, db_session: Session):
    v1, v2 = _setup_two_vouchers_two_warehouses(db_session)
    line1 = next(l for l in v1.lines if l.customer_name == "Staff D")
    line2 = v2.lines[0]

    res = authed_client.post(
        "/api/wholesale/customers/deliveries/batch",
        json={
            "customer_name": "Staff D",
            "location": "Main WH",
            "delivered_on": "2026-11-25",
            "delivery_address": "84th St, North City",
            "packages_count": 3,
            "note": "Express Cargo",
            "items": [
                {
                    "voucher_line_id": line1.id,
                    "location": "Main WH",
                    "color_breakdown": "black2s",
                    "unit": "set",
                },
                {
                    "voucher_line_id": line2.id,
                    "location": "Annex WH",
                    "color_breakdown": "red2s",
                    "unit": "set",
                },
            ],
        },
    )
    assert res.status_code == 201, res.text
    rows = res.json()
    assert len(rows) == 2
    assert rows[0]["delivery_batch_id"] == rows[1]["delivery_batch_id"]
    assert rows[0]["packages_count"] == 3
    assert rows[0]["voucher_no"] == "SV-001"
    assert rows[0]["supplier_name"] == "Supplier Alpha"
    assert rows[1]["voucher_no"] == "SV-002"
    assert rows[1]["location"] == "Annex WH"

    list_res = authed_client.get("/api/wholesale/customers/deliveries", params={"customer_name": "Staff D"})
    assert list_res.status_code == 200
    listed = list_res.json()
    assert len(listed) == 2
    assert all(item["delivery_batch_id"] == rows[0]["delivery_batch_id"] for item in listed)

    db_session.expire_all()
    assert db_session.get(SupplierVoucherLine, line1.id).delivered_quantity_pairs == 12
    assert db_session.get(SupplierVoucherLine, line2.id).delivered_quantity_pairs == 12


def test_customer_running_ledger_payment_allows_lump_sum_and_advance(authed_client: TestClient, db_session: Session):
    _setup_two_vouchers_two_warehouses(db_session)

    res = authed_client.post(
        "/api/wholesale/customers/payments",
        json={
            "customer_name": "Staff D",
            "paid_on": "2026-11-25",
            "currency_code": "MMK",
            "amount": 600000,
            "note": "Lump sum + advance credit",
        },
    )
    assert res.status_code == 201, res.text
    created = res.json()
    assert created["voucher_id"] is None
    assert created["amount"] == 600000.0
    assert created["customer_name"] == "Staff D"

    list_res = authed_client.get("/api/wholesale/customers/payments", params={"customer_name": "Staff D"})
    assert list_res.status_code == 200
    assert len(list_res.json()) == 1

    del_res = authed_client.delete(f"/api/wholesale/customers/payments/{created['payment_id']}")
    assert del_res.status_code == 204
    assert authed_client.get("/api/wholesale/customers/payments", params={"customer_name": "Staff D"}).json() == []


def test_direct_stock_delivery_multi_customer_and_company_stock(authed_client: TestClient, db_session: Session):
    v1, _ = _setup_two_vouchers_two_warehouses(db_session)
    # Add an unassigned Company Stock line of A100 on v1
    company_line = SupplierVoucherLine(
        voucher=v1,
        stock_code="A100",
        description="Shoe A",
        product_group=ProductGroup.MAN,
        color_breakdown="black2s",
        colors=[],
        unit=WholesaleUnit.SET,
        quantity_pairs=12,
        buying_price=10000,
        selling_price=0,
        customer_name="",
    )
    db_session.add(company_line)
    db_session.flush()
    # Receive/stock 1 more set of A100 black in Main WH so total A100 in Main WH is 30+ pairs
    line1 = next(l for l in v1.lines if l.customer_name == "Staff D")

    res = authed_client.post(
        "/api/wholesale/customers/deliveries/from-stock",
        json={
            "delivered_on": "2026-11-25",
            "location": "Main WH",
            "packages_count": 2,
            "note": "Morning Dispatch",
            "items": [
                {
                    "customer_name": "Staff D",
                    "voucher_line_id": line1.id,
                    "stock_code": "A100",
                    "location": "Main WH",
                    "color_breakdown": "black2s",
                    "unit": "set",
                },
                {
                    "customer_name": "Daw Su",
                    "voucher_line_id": None,
                    "stock_code": "A100",
                    "location": "Main WH",
                    "color_breakdown": "black1s",
                    "unit": "set",
                    "selling_price": 16000,
                },
            ],
        },
    )
    assert res.status_code == 201, res.text
    rows = res.json()
    assert len(rows) == 2
    assert {r["customer_name"] for r in rows} == {"Staff D", "Daw Su"}

    all_deliveries = authed_client.get("/api/wholesale/customers/deliveries")
    assert all_deliveries.status_code == 200
    assert len(all_deliveries.json()) == 2

    db_session.expire_all()
    assert len(db_session.get(SupplierVoucher, v1.id).lines) == 3  # Company Stock line is not split or mutated!
    persisted_company = db_session.get(SupplierVoucherLine, company_line.id)
    assert persisted_company.customer_name == ""
    assert persisted_company.quantity_pairs == 12
    assert persisted_company.delivered_quantity_pairs == 0

    daw_su_row = next(r for r in rows if r["customer_name"] == "Daw Su")
    assert daw_su_row["stock_source_type"] == "unassigned_spot"
    assert daw_su_row["source_voucher_line_id"] == company_line.id
    assert daw_su_row["source_voucher_no"] == "SV-001"
    assert daw_su_row["selling_price"] == 16000.0
    assert daw_su_row["quantity_pairs"] == 6


def test_cross_voucher_delivery_rolls_back_on_error(authed_client: TestClient, db_session: Session):
    v1, v2 = _setup_two_vouchers_two_warehouses(db_session)
    line1 = next(l for l in v1.lines if l.customer_name == "Staff D")
    line2 = v2.lines[0]

    res = authed_client.post(
        "/api/wholesale/customers/deliveries/batch",
        json={
            "customer_name": "Staff D",
            "location": "Main WH",
            "delivered_on": "2026-11-25",
            "items": [
                {
                    "voucher_line_id": line1.id,
                    "location": "Main WH",
                    "color_breakdown": "black2s",
                    "unit": "set",
                },
                {
                    "voucher_line_id": line2.id,
                    "location": "Main WH",  # Stock for C300 is only in Annex WH!
                    "color_breakdown": "red2s",
                    "unit": "set",
                },
            ],
        },
    )
    assert res.status_code == 422
    db_session.expire_all()
    assert db_session.get(SupplierVoucherLine, line1.id).delivered_quantity_pairs == 0
    assert db_session.get(SupplierVoucherLine, line2.id).delivered_quantity_pairs == 0


def test_shared_stock_contention_across_three_customers(authed_client: TestClient, db_session: Session):
    """3 customers each need 5 sets; Main WH has 5 sets total. Only the first can deliver; others fail and keep needs."""
    branch = Branch(name="Wholesale", phone_number="0", address="Here")
    db_session.add(branch)
    db_session.commit()
    db_session.add(
        User(
            id="test-user-id",
            name="Tester",
            email="t@example.com",
            role=UserRole.WHOLESALE,
            branch_id=branch.id,
        )
    )
    v = SupplierVoucher(
        branch_id=branch.id,
        voucher_no="SV-100",
        supplier_name="Supplier Alpha",
        voucher_date=date(2026, 11, 20),
        carrier_name="Cargo",
        total_packages=1,
        lines=[
            SupplierVoucherLine(
                stock_code="NIKE-A",
                description="Nike A",
                product_group=ProductGroup.MAN,
                color_breakdown="black5s",
                colors=[],
                unit=WholesaleUnit.SET,
                quantity_pairs=30,
                buying_price=10000,
                selling_price=15000,
                customer_name=cust,
            )
            for cust in ("Customer A", "Customer B", "Customer C")
        ],
    )
    db_session.add(v)
    db_session.flush()
    t = StockTransfer(
        branch_id=branch.id,
        voucher_id=v.id,
        voucher_no=v.voucher_no,
        supplier_name=v.supplier_name,
        from_location="Gate",
        to_location="Main WH",
        moved_on=date(2026, 11, 21),
        counted_on=date(2026, 11, 21),
        recorded_by_user_id="test-user-id",
        lines=[
            StockTransferLine(
                stock_code="NIKE-A",
                description="Nike A",
                product_group=ProductGroup.MAN,
                color_breakdown="black5s",
                counted_color_breakdown="black5s",
                unit=WholesaleUnit.SET,
                quantity_pairs=30,
                counted_quantity_pairs=30,
            )
        ],
    )
    db_session.add(t)
    db_session.commit()

    lines_by_cust = {ln.customer_name: ln for ln in v.lines}

    # Customer A delivers all 5 sets -> succeeds
    res_a = authed_client.post(
        "/api/wholesale/customers/deliveries/batch",
        json={
            "customer_name": "Customer A",
            "location": "Main WH",
            "delivered_on": "2026-11-25",
            "items": [
                {
                    "voucher_line_id": lines_by_cust["Customer A"].id,
                    "color_breakdown": "black5s",
                    "unit": "set",
                }
            ],
        },
    )
    assert res_a.status_code == 201, res_a.text
    assert available_color_pairs_at_location(db_session, branch.id, "NIKE-A", "Main WH").get("black", 0) == 0

    # Customer B and Customer C attempt to deliver the same 5 sets -> rejected with 422, needs preserved
    for cust in ("Customer B", "Customer C"):
        res_other = authed_client.post(
            "/api/wholesale/customers/deliveries/batch",
            json={
                "customer_name": cust,
                "location": "Main WH",
                "delivered_on": "2026-11-25",
                "items": [
                    {
                        "voucher_line_id": lines_by_cust[cust].id,
                        "color_breakdown": "black5s",
                        "unit": "set",
                    }
                ],
            },
        )
        assert res_other.status_code == 422
        db_session.expire_all()
        assert db_session.get(SupplierVoucherLine, lines_by_cust[cust].id).delivered_quantity_pairs == 0


def test_color_override_audit_and_unassigned_multi_voucher_split(
    authed_client: TestClient, db_session: Session
):
    """Covers per-color override history audit AND splitting Unassigned Stock across multiple vouchers without mutating them."""
    branch = Branch(name="Wholesale", phone_number="0", address="Here")
    db_session.add(branch)
    db_session.commit()
    db_session.add(
        User(
            id="test-user-id",
            name="Tester",
            email="t@example.com",
            role=UserRole.WHOLESALE,
            branch_id=branch.id,
        )
    )
    v_cust = SupplierVoucher(
        branch_id=branch.id,
        voucher_no="SV-201",
        supplier_name="Supplier Alpha",
        voucher_date=date(2026, 11, 20),
        carrier_name="Cargo",
        total_packages=1,
        lines=[
            SupplierVoucherLine(
                stock_code="X500",
                description="Shoe X",
                product_group=ProductGroup.MAN,
                color_breakdown="black3s,white2s",
                colors=[],
                unit=WholesaleUnit.SET,
                quantity_pairs=30,
                buying_price=10000,
                selling_price=15000,
                customer_name="Staff D",
            ),
            SupplierVoucherLine(
                stock_code="Y600",
                description="Shoe Y",
                product_group=ProductGroup.MAN,
                color_breakdown="black5s",
                colors=[],
                unit=WholesaleUnit.SET,
                quantity_pairs=30,
                buying_price=10000,
                selling_price=15000,
                customer_name="Staff D",
            ),
        ],
    )
    v_comp1 = SupplierVoucher(
        branch_id=branch.id,
        voucher_no="SV-202",
        supplier_name="Supplier Beta",
        voucher_date=date(2026, 11, 21),
        carrier_name="Cargo",
        total_packages=1,
        lines=[
            SupplierVoucherLine(
                stock_code="Y600",
                description="Shoe Y",
                product_group=ProductGroup.MAN,
                color_breakdown="black2s",
                colors=[],
                unit=WholesaleUnit.SET,
                quantity_pairs=12,
                buying_price=9500,
                selling_price=0,
                customer_name="",
            ),
        ],
    )
    v_comp2 = SupplierVoucher(
        branch_id=branch.id,
        voucher_no="SV-203",
        supplier_name="Supplier Gamma",
        voucher_date=date(2026, 11, 22),
        carrier_name="Cargo",
        total_packages=1,
        lines=[
            SupplierVoucherLine(
                stock_code="Y600",
                description="Shoe Y",
                product_group=ProductGroup.MAN,
                color_breakdown="black3s,blue2s",
                colors=[],
                unit=WholesaleUnit.SET,
                quantity_pairs=30,
                buying_price=9500,
                selling_price=0,
                customer_name="",
            ),
        ],
    )
    db_session.add_all([v_cust, v_comp1, v_comp2])
    db_session.flush()
    t = StockTransfer(
        branch_id=branch.id,
        voucher_id=v_comp1.id,
        voucher_no=v_comp1.voucher_no,
        supplier_name=v_comp1.supplier_name,
        from_location="Gate",
        to_location="Main WH",
        moved_on=date(2026, 11, 22),
        counted_on=date(2026, 11, 22),
        recorded_by_user_id="test-user-id",
        lines=[
            StockTransferLine(
                stock_code="X500",
                description="Shoe X",
                product_group=ProductGroup.MAN,
                color_breakdown="black5s",
                counted_color_breakdown="black5s",
                unit=WholesaleUnit.SET,
                quantity_pairs=30,
                counted_quantity_pairs=30,
            ),
            StockTransferLine(
                stock_code="Y600",
                description="Shoe Y",
                product_group=ProductGroup.MAN,
                color_breakdown="black5s,blue2s",
                counted_color_breakdown="black5s,blue2s",
                unit=WholesaleUnit.SET,
                quantity_pairs=42,
                counted_quantity_pairs=42,
            ),
        ],
    )
    db_session.add(t)
    db_session.commit()

    x_line = next(ln for ln in v_cust.lines if ln.stock_code == "X500")
    y_line = next(ln for ln in v_cust.lines if ln.stock_code == "Y600")
    comp1_line = v_comp1.lines[0]
    comp2_line = v_comp2.lines[0]

    # 1. Attempting color substitution without color_override=True is rejected
    no_override = authed_client.post(
        "/api/wholesale/customers/deliveries/batch",
        json={
            "customer_name": "Staff D",
            "location": "Main WH",
            "delivered_on": "2026-11-25",
            "items": [
                {
                    "voucher_line_id": x_line.id,
                    "color_breakdown": "black5s",
                    "unit": "set",
                    "color_override": False,
                }
            ],
        },
    )
    assert no_override.status_code == 422

    # 2. Attempting Unassigned Stock blue substitution on Y600 without color_override=True is rejected
    no_unassigned_override = authed_client.post(
        "/api/wholesale/customers/deliveries/batch",
        json={
            "customer_name": "Staff D",
            "location": "Main WH",
            "delivered_on": "2026-11-25",
            "items": [
                {
                    "voucher_line_id": y_line.id,
                    "color_breakdown": "black3s,blue2s",
                    "unit": "set",
                    "color_override": False,
                    "use_unassigned_stock": True,
                }
            ],
        },
    )
    assert no_unassigned_override.status_code == 422

    # 3. Valid batch: X500 with color_override=True, Y600 fulfilled across SV-202 (2s) & SV-203 (3s)
    res = authed_client.post(
        "/api/wholesale/customers/deliveries/batch",
        json={
            "customer_name": "Staff D",
            "location": "Main WH",
            "delivered_on": "2026-11-25",
            "items": [
                {
                    "voucher_line_id": x_line.id,
                    "color_breakdown": "black5s",
                    "unit": "set",
                    "color_override": True,
                },
                {
                    "voucher_line_id": y_line.id,
                    "color_breakdown": "black5s",
                    "unit": "set",
                    "use_unassigned_stock": True,
                },
            ],
        },
    )
    assert res.status_code == 201, res.text
    rows = res.json()
    # 1 movement for X500 + 2 split movements for Y600 (SV-202 & SV-203)
    assert len(rows) == 3

    x_mov = next(r for r in rows if r["stock_code"] == "X500")
    assert x_mov["ordered_color_breakdown"] == "black3s,white2s"
    assert x_mov["color_breakdown"] == "black5s"
    assert x_mov["color_override"] is True
    assert x_mov["stock_source_type"] == "customer_linked"

    y_movs = sorted([r for r in rows if r["stock_code"] == "Y600"], key=lambda r: r["source_voucher_no"])
    assert len(y_movs) == 2
    assert all(m["stock_source_type"] == "unassigned_fulfillment" for m in y_movs)
    assert y_movs[0]["source_voucher_no"] == "SV-202"
    assert y_movs[0]["source_voucher_line_id"] == comp1_line.id
    assert y_movs[0]["quantity_pairs"] == 12
    assert y_movs[1]["source_voucher_no"] == "SV-203"
    assert y_movs[1]["source_voucher_line_id"] == comp2_line.id
    assert y_movs[1]["quantity_pairs"] == 18

    # Original Company Stock voucher lines must remain untouched!
    db_session.expire_all()
    assert db_session.get(SupplierVoucherLine, comp1_line.id).customer_name == ""
    assert db_session.get(SupplierVoucherLine, comp1_line.id).quantity_pairs == 12
    assert db_session.get(SupplierVoucherLine, comp2_line.id).customer_name == ""
    assert db_session.get(SupplierVoucherLine, comp2_line.id).color_breakdown == "black3s,blue2s"
    assert db_session.get(SupplierVoucherLine, y_line.id).delivered_quantity_pairs == 30

    # Extra unassigned spot sale of remaining Y600 blue2s adds receivable without double-counting X500/Y600
    spot_res = authed_client.post(
        "/api/wholesale/customers/deliveries/from-stock",
        json={
            "delivered_on": "2026-11-25",
            "location": "Main WH",
            "items": [
                {
                    "customer_name": "Staff D",
                    "voucher_line_id": None,
                    "stock_code": "Y600",
                    "color_breakdown": "blue2s",
                    "unit": "set",
                    "selling_price": 20000,
                }
            ],
        },
    )
    assert spot_res.status_code == 201, spot_res.text
    spot_mov = spot_res.json()[0]
    assert spot_mov["stock_source_type"] == "unassigned_spot"
    assert spot_mov["source_voucher_line_id"] == comp2_line.id

    # Receivable = X500 (30 pairs * 15000 = 450k) + Y600 (30 pairs * 15000 = 450k) + spot Y600 (12 pairs * 20000 = 240k) = 1,140,000
    total_owed, _ = _customer_receivables_summary(db_session, branch.id, date(2026, 11, 25))
    assert total_owed == 1140000.0

    # Delete all 3 delivery types and confirm complete state reversal
    for mov_id in (x_mov["movement_id"], y_movs[0]["movement_id"], spot_mov["movement_id"]):
        del_res = authed_client.delete(f"/api/wholesale/customers/deliveries/{mov_id}")
        assert del_res.status_code == 204

    db_session.expire_all()
    assert db_session.get(SupplierVoucherLine, x_line.id).delivered_quantity_pairs == 0
    assert db_session.get(SupplierVoucherLine, y_line.id).delivered_quantity_pairs == 18  # only SV-203 3s left
    assert available_color_pairs_at_location(db_session, branch.id, "X500", "Main WH").get("black", 0) == 30
    assert available_color_pairs_at_location(db_session, branch.id, "Y600", "Main WH").get("blue", 0) == 12
    assert available_color_pairs_at_location(db_session, branch.id, "Y600", "Main WH").get("black", 0) == 12
    # Receivable after deleting spot sale drops back to 900,000 (voucher lines only)
    total_owed_after, _ = _customer_receivables_summary(db_session, branch.id, date(2026, 11, 25))
    assert total_owed_after == 900000.0


def test_update_voucher_line_selling_price_mmk_and_thb(
    authed_client: TestClient, db_session: Session
):
    v1, _ = _setup_two_vouchers_two_warehouses(db_session)
    line1 = next(ln for ln in v1.lines if ln.customer_name == "Staff D")

    # Update via THB
    res_thb = authed_client.patch(
        f"/api/wholesale/supplier-vouchers/lines/{line1.id}/selling-price",
        json={
            "selling_currency_code": "THB",
            "original_selling_price": 250,
            "selling_exchange_rate": 100,
        },
    )
    assert res_thb.status_code == 200, res_thb.text
    updated_line = next(ln for ln in res_thb.json()["lines"] if ln["voucher_line_id"] == line1.id)
    assert updated_line["selling_currency_code"] == "THB"
    assert updated_line["original_selling_price"] == 250.0
    assert updated_line["selling_exchange_rate"] == 100.0
    assert updated_line["selling_price"] == 25000.0

    # Switch back to MMK
    res_mmk = authed_client.patch(
        f"/api/wholesale/supplier-vouchers/lines/{line1.id}/selling-price",
        json={
            "selling_currency_code": "MMK",
            "selling_price": 17500,
        },
    )
    assert res_mmk.status_code == 200, res_mmk.text
    updated_mmk = next(ln for ln in res_mmk.json()["lines"] if ln["voucher_line_id"] == line1.id)
    assert updated_mmk["selling_currency_code"] == "MMK"
    assert updated_mmk["original_selling_price"] is None
    assert updated_mmk["selling_price"] == 17500.0


def test_update_voucher_line_product_meta(
    authed_client: TestClient, db_session: Session
):
    v1, _ = _setup_two_vouchers_two_warehouses(db_session)
    line1 = next(ln for ln in v1.lines if ln.customer_name == "Staff D")

    res = authed_client.patch(
        f"/api/wholesale/supplier-vouchers/lines/{line1.id}/product-meta",
        json={
            "display_stock_code": "A100-ALT",
            "product_group": "lady",
            "inventory_groups": ["Lady", "Other"],
        },
    )
    assert res.status_code == 200, res.text
    updated_line = next(ln for ln in res.json()["lines"] if ln["voucher_line_id"] == line1.id)
    assert updated_line["stock_code"] == "A100"
    assert updated_line["display_stock_code"] == "A100-ALT"
    assert updated_line["product_group"] in ("lady", "other", "Lady", "Other")
    assert len(updated_line["inventory_groups"]) >= 1


def test_admin_customer_payment_visible_to_wholesale_user(
    authed_client: TestClient, db_session: Session
):
    from app.wholesale.models.entities import WholesalePayment

    v1, _ = _setup_two_vouchers_two_warehouses(db_session)
    # Ensure a wholesale-role user remains attached to the wholesale branch
    db_session.add(
        User(
            id="wholesale-user-id",
            name="Wholesale Staff",
            email="ws@example.com",
            role=UserRole.WHOLESALE,
            branch_id=v1.branch_id,
        )
    )
    user = db_session.get(User, "test-user-id")
    assert user is not None
    # Switch caller to admin (branch_id=None) when recording payment
    user.role = UserRole.ADMIN
    user.branch_id = None
    db_session.commit()

    post_res = authed_client.post(
        "/api/wholesale/customers/payments",
        json={
            "customer_name": "Staff D",
            "paid_on": "2026-11-25",
            "currency_code": "MMK",
            "amount": 48000,
            "note": "Admin collected",
        },
    )
    assert post_res.status_code == 201, post_res.text

    # Also simulate a legacy admin payment saved with branch_id=None
    legacy = WholesalePayment(
        branch_id=None,
        voucher_id=None,
        order_id=None,
        direction="customer",
        customer_name="Staff D",
        paid_on=date(2026, 11, 24),
        amount=12000,
        currency_code="MMK",
        note="Legacy null-branch payment",
        recorded_by_user_id="test-user-id",
    )
    db_session.add(legacy)
    db_session.commit()

    # Switch caller to wholesale user assigned to the wholesale branch
    user.role = UserRole.WHOLESALE
    user.branch_id = v1.branch_id
    db_session.commit()

    list_res = authed_client.get(
        "/api/wholesale/customers/payments", params={"customer_name": "Staff D"}
    )
    assert list_res.status_code == 200, list_res.text
    rows = list_res.json()
    assert len(rows) == 2
    assert {r["amount"] for r in rows} == {48000.0, 12000.0}


def test_voucher_costs_sync_across_receiving_lifecycle(
    authed_client: TestClient, db_session: Session
):
    v1, _ = _setup_two_vouchers_two_warehouses(db_session)
    v_fresh = SupplierVoucher(
        branch_id=v1.branch_id,
        voucher_no="SV-PRE-001",
        supplier_name="Supplier Alpha",
        voucher_date=date(2026, 11, 21),
        carrier_name="Cargo",
        total_packages=1,
        lines=[
            SupplierVoucherLine(
                stock_code="A100",
                description="Shoe A",
                product_group=ProductGroup.MAN,
                color_breakdown="black2s",
                colors=[],
                unit=WholesaleUnit.SET,
                quantity_pairs=12,
                buying_price=10000,
                selling_price=20000,
                customer_name="Staff D",
            )
        ],
    )
    db_session.add(v_fresh)
    db_session.commit()

    # 1) Save cost on voucher BEFORE receiving exists
    res1 = authed_client.put(
        f"/api/wholesale/supplier-vouchers/{v_fresh.id}/costs",
        json=[
            {
                "cost_date": "2026-11-21",
                "amount": 15000,
                "currency_code": "MMK",
                "note": "Pre-receiving porter",
            }
        ],
    )
    assert res1.status_code == 200, res1.text
    assert len(res1.json()["costs"]) == 1

    # 2) Create shipment + first receiving for SV-PRE-001
    shp = authed_client.post(
        "/api/wholesale/shipments",
        json={
            "voucher_no": "SV-PRE-001",
            "supplier_name": "Supplier Alpha",
            "carrier_name": "Cargo",
            "sent_on": "2026-11-21",
            "total_packages": 1,
            "total_quantity_pairs": 12,
            "total_unit": "set",
            "packages_sent_by_cargo": 1,
            "stops": [{"key": "gate", "stop_name": "West District gate", "is_gate": True}],
        },
    )
    assert shp.status_code == 201, shp.text
    rcv = authed_client.post(
        "/api/wholesale/receivings",
        json={
            "shipment_id": shp.json()["shipment_id"],
            "stop_id": shp.json()["stops"][0]["stop_id"],
            "gate": "West District gate",
            "received_on": "2026-11-22",
            "total_packages": 1,
            "total_quantity_pairs": 12,
            "total_unit": "set",
            "costs": [],
        },
    )
    assert rcv.status_code == 201, rcv.text
    assert len(rcv.json()["costs"]) == 1
    assert rcv.json()["costs"][0]["note"] == "Pre-receiving porter"

    # 3) Replace costs via receiving and verify voucher + receiving match 1-to-1
    put_rcv = authed_client.put(
        f"/api/wholesale/receivings/{rcv.json()['receiving_id']}/costs",
        json=[
            {
                "cost_date": "2026-11-22",
                "amount": 22000,
                "currency_code": "MMK",
                "note": "Updated transport",
            }
        ],
    )
    assert put_rcv.status_code == 200, put_rcv.text
    v_check = authed_client.get(
        f"/api/wholesale/supplier-vouchers/{v_fresh.id}"
    ).json()
    assert len(v_check["costs"]) == 1
    assert v_check["costs"][0]["amount"] == 22000.0
    assert v_check["costs"][0]["note"] == "Updated transport"


def test_update_and_delete_customer_delivery_batch(authed_client: TestClient, db_session: Session):
    v1, v2 = _setup_two_vouchers_two_warehouses(db_session)
    line1 = next(l for l in v1.lines if l.customer_name == "Staff D")
    line2 = v2.lines[0]

    res = authed_client.post(
        "/api/wholesale/customers/deliveries/batch",
        json={
            "customer_name": "Staff D",
            "location": "Main WH",
            "delivered_on": "2026-11-25",
            "delivery_address": "Metro City",
            "packages_count": 2,
            "note": "Initial note",
            "items": [
                {
                    "voucher_line_id": line1.id,
                    "location": "Main WH",
                    "color_breakdown": "black2s",
                    "unit": "set",
                },
                {
                    "voucher_line_id": line2.id,
                    "location": "Annex WH",
                    "color_breakdown": "red2s",
                    "unit": "set",
                },
            ],
        },
    )
    assert res.status_code == 201, res.text
    batch_id = res.json()[0]["delivery_batch_id"]
    assert batch_id

    # Update batch metadata
    patch_res = authed_client.patch(
        f"/api/wholesale/customers/deliveries/batch/{batch_id}",
        json={
            "delivered_on": "2026-11-26",
            "delivery_address": "Taunggyi",
            "packages_count": 4,
            "note": "Updated note",
        },
    )
    assert patch_res.status_code == 200, patch_res.text
    updated = patch_res.json()
    assert len(updated) == 2
    assert all(row["delivered_on"] == "2026-11-26" for row in updated)
    assert all(row["delivery_address"] == "Taunggyi" for row in updated)
    assert all(row["packages_count"] == 4 for row in updated)
    assert all(row["note"] == "Updated note" for row in updated)

    # Delete entire batch and verify stock/needs restored
    del_res = authed_client.delete(
        f"/api/wholesale/customers/deliveries/batch/{batch_id}"
    )
    assert del_res.status_code == 204, del_res.text
    db_session.expire_all()
    assert db_session.get(SupplierVoucherLine, line1.id).delivered_quantity_pairs == 0
    assert db_session.get(SupplierVoucherLine, line2.id).delivered_quantity_pairs == 0


def test_update_customer_payment(authed_client: TestClient, db_session: Session):
    _setup_two_vouchers_two_warehouses(db_session)
    create_res = authed_client.post(
        "/api/wholesale/customers/payments",
        json={
            "customer_name": "Staff D",
            "paid_on": "2026-11-25",
            "currency_code": "MMK",
            "amount": 100000,
            "note": "First note",
        },
    )
    assert create_res.status_code == 201, create_res.text
    payment_id = create_res.json()["payment_id"]

    patch_res = authed_client.patch(
        f"/api/wholesale/customers/payments/{payment_id}",
        json={
            "paid_on": "2026-11-24",
            "currency_code": "THB",
            "original_amount": 2000,
            "exchange_rate": 125,
            "note": "Edited THB deposit",
            "image_urls": ["https://example.com/slip1.jpg"],
        },
    )
    assert patch_res.status_code == 200, patch_res.text
    body = patch_res.json()
    assert body["paid_on"] == "2026-11-24"
    assert body["currency_code"] == "THB"
    assert body["original_amount"] == 2000.0
    assert body["exchange_rate"] == 125.0
    assert body["amount"] == 250000.0
    assert body["note"] == "Edited THB deposit"
    assert body["image_urls"] == ["https://example.com/slip1.jpg"]


def test_mixed_dispatch_is_atomic_and_replays_the_original_receipt(
    authed_client: TestClient, db_session: Session,
) -> None:
    from uuid import uuid4

    from app.wholesale.models.entities import WholesaleDispatchRequest
    from app.wholesale.models.master_data import WholesaleProduct
    from app.wholesale.services.dashboard import customer_dashboard, gross_profit_payload, open_customer_dashboard
    from app.wholesale.routers.common import resolve_window

    voucher, _ = _setup_two_vouchers_two_warehouses(db_session)
    line = next(line for line in voucher.lines if line.stock_code == "A100")
    db_session.add(
        SupplierVoucherLine(
            voucher=voucher, stock_code="A100", description="Shoe A", product_group=ProductGroup.MAN,
            color_breakdown="black2s", colors=[], unit=WholesaleUnit.SET, quantity_pairs=12,
            buying_price=10000, customer_name="",
        )
    )
    db_session.add(WholesaleProduct(
        stock_code="A100", description="Shoe A", product_group=ProductGroup.MAN,
        default_unit_conversions={"pair": 1, "set": 5, "dozen": 12},
    ))
    db_session.commit()

    path = "/api/wholesale/customers/deliveries/dispatch"
    payload = {
        "request_id": str(uuid4()),
        "delivered_on": "2026-11-25",
        "location": "Main WH",
        "packages_count": 3,
        "items": [
            {
                "customer_name": "Staff D", "stock_code": "A100", "voucher_line_id": line.id,
                "color_breakdown": "black2s", "selling_price": 16000,
            },
            {
                "customer_name": "Staff D", "stock_code": "A100", "color_breakdown": "black50s",
                "selling_currency_code": "THB", "original_selling_price": 150, "selling_exchange_rate": 120,
            },
        ],
    }
    blocked = authed_client.post(path, json=payload)
    assert blocked.status_code == 422, blocked.text
    db_session.expire_all()
    assert db_session.query(WholesaleStockMovement).count() == 0
    assert db_session.query(WholesaleDispatchRequest).count() == 0
    assert line.selling_price == 15000

    payload["items"][1]["color_breakdown"] = "black1s"
    first = authed_client.post(path, json=payload)
    replay = authed_client.post(path, json=payload)
    assert first.status_code == replay.status_code == 201, (first.text, replay.text)
    assert first.json() == replay.json()
    deliveries = replay.json()
    assert len({row["delivery_batch_id"] for row in deliveries}) == 1
    assert {row["packages_count"] for row in deliveries} == {3}
    assert sum(row["quantity_pairs"] for row in deliveries) == 17
    spot = next(row for row in deliveries if row["stock_source_type"] == "unassigned_spot")
    assert (spot["selling_price"], spot["original_selling_price"], spot["selling_exchange_rate"]) == (18000, 150, 120)

    mismatch = authed_client.post(path, json={**payload, "packages_count": 4})
    assert mismatch.status_code == 409, mismatch.text
    assert db_session.query(WholesaleStockMovement).count() == 2

    dispatch_date = date(2026, 11, 25)
    window = resolve_window("30d", date(2026, 11, 20), dispatch_date)
    totals = gross_profit_payload(db_session, voucher.branch_id, window)
    assert totals["delivered_revenue"] == 12 * 16000 + 5 * 18000
    assert spot["quantity_pairs"] == 5
    customer_stats = customer_dashboard(db_session, voucher.branch_id, window)
    assert customer_stats["total_ordered_value"] == 24 * 16000 + 12 * 20000 + 12 * 18000
    open_orders = open_customer_dashboard(db_session, voucher.branch_id, dispatch_date)
    assert open_orders["to_deliver_pairs"] == 36
    assert 0 < open_orders["ready_pairs"] < 36

    # A generic inventory reversal also supports non-order deliveries.
    reversed_spot = authed_client.delete(f"/api/wholesale/inventory/deliveries/{spot['movement_id']}")
    assert reversed_spot.status_code == 204, reversed_spot.text
    assert db_session.query(WholesaleStockMovement).count() == 1
    # The original committed request still replays even after an explicit reversal.
    assert authed_client.post(path, json=payload).json() == deliveries
    assert db_session.query(WholesaleStockMovement).count() == 1


def test_selected_admin_branch_excludes_other_and_unassigned_receipts(
    authed_client: TestClient, db_session: Session,
) -> None:
    from app.wholesale.models.entities import WholesalePayment

    first, _ = _setup_two_vouchers_two_warehouses(db_session)
    other = Branch(name="Wholesale West", phone_number="0", address="West")
    db_session.add(other)
    db_session.flush()
    for branch_id in (first.branch_id, other.id):
        db_session.add(User(
            id=f"staff-{branch_id}", name="Wholesale staff", email=f"{branch_id}@example.com",
            role=UserRole.WHOLESALE, branch_id=branch_id,
        ))
    admin = db_session.get(User, "test-user-id")
    admin.role = UserRole.ADMIN
    admin.branch_id = None
    for branch_id, amount in ((first.branch_id, 10), (other.id, 20), (None, 99)):
        db_session.add(WholesalePayment(
            branch_id=branch_id, direction="customer", customer_name="Staff D", amount=amount,
            paid_on=date(2026, 11, 25), currency_code="MMK", recorded_by_user_id=admin.id,
        ))
    db_session.commit()

    path = "/api/wholesale/customers/payments"
    ambiguous = authed_client.get(path)
    assert ambiguous.status_code == 400
    for branch_id, expected_amount in ((first.branch_id, 10), (other.id, 20)):
        scope = {"wholesale_branch_id": branch_id}
        result = authed_client.get(path, params=scope)
        assert result.status_code == 200, result.text
        assert [row["amount"] for row in result.json()] == [expected_amount]
        vouchers = authed_client.get("/api/wholesale/supplier-vouchers", params=scope).json()
        assert bool(vouchers) == (branch_id == first.branch_id)

    admin.role = UserRole.WHOLESALE
    admin.branch_id = first.branch_id
    db_session.commit()
    result = authed_client.get(path, params={"wholesale_branch_id": other.id})
    assert [row["amount"] for row in result.json()] == [10]


def test_voucher_delete_impact_blocks_source_with_issue_history(
    authed_client: TestClient, db_session: Session,
) -> None:
    from app.wholesale.models.entities import WholesaleWriteOff, WholesaleWriteOffReason

    voucher, _ = _setup_two_vouchers_two_warehouses(db_session)
    entry = WholesaleWriteOff(
        branch_id=voucher.branch_id, subject_type="voucher_line", subject_id=voucher.lines[0].id,
        reference=voucher.voucher_no, quantity=1, unit="pair",
        record_type="quantity_change", reason=next(iter(WholesaleWriteOffReason)),
        recorded_by_user_id="test-user-id",
    )
    db_session.add(entry)
    db_session.commit()
    path = f"/api/wholesale/supplier-vouchers/{voucher.id}"

    preview = authed_client.get(f"{path}/delete-impact")
    assert preview.status_code == 200, preview.text
    assert preview.json()["can_delete"] is False
    assert [row["id"] for row in preview.json()["write_offs"]] == [entry.id]
    removal = authed_client.delete(path, params={"cascade": True})
    assert removal.status_code == 400, removal.text
    assert db_session.get(SupplierVoucher, voucher.id) is not None
    assert db_session.get(WholesaleWriteOff, entry.id) is not None


def test_supplier_and_customer_receipts_keep_separate_ledger_totals(
    authed_client: TestClient, db_session: Session,
) -> None:
    from io import BytesIO

    from openpyxl import load_workbook

    from app.wholesale.models.entities import WholesalePayment
    from app.wholesale.routers.common import resolve_window
    from app.wholesale.services.dashboard import cost_dashboard
    from app.wholesale.services.query_views import w_payments

    voucher, other = _setup_two_vouchers_two_warehouses(db_session)
    paid_on = date(2026, 11, 25)
    for direction, voucher_id, amount in (
        ("supplier", voucher.id, 1000),
        ("customer", voucher.id, 2000),
        ("customer", None, 3000),
    ):
        db_session.add(WholesalePayment(
            branch_id=voucher.branch_id, voucher_id=voucher_id, direction=direction,
            customer_name="Staff D" if direction == "customer" else "", paid_on=paid_on,
            amount=amount, currency_code="MMK", recorded_by_user_id="test-user-id",
        ))
    db_session.commit()

    cost = cost_dashboard(db_session, voucher.branch_id, resolve_window("30d", voucher.voucher_date, paid_on))
    total_cost = sum(line.buying_price * line.quantity_pairs for row in (voucher, other) for line in row.lines)
    assert (cost["paid"], cost["left"]) == (1000, total_cost - 1000)
    payments = w_payments(db_session, voucher.branch_id)
    assert sorted((row[2], row[5]) for row in payments) == [
        ("customer", 2000), ("customer", 3000), ("supplier", 1000),
    ]

    exported = authed_client.get("/api/wholesale/export")
    assert exported.status_code == 200, exported.text
    book = load_workbook(BytesIO(exported.content))
    for sheet_name, amount_header, expected in (
        ("Payments Received", "Received (MMK)", [2000, 3000]),
        ("Payments Made", "Paid (MMK)", [1000]),
    ):
        header, *rows = list(book[sheet_name].values)
        assert sorted(row[header.index(amount_header)] for row in rows) == expected
