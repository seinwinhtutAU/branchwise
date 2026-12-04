from datetime import date

from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.models.branch import Branch
from app.models.user import User, UserRole
from app.services import response_cache
from app.wholesale.models.entities import (
    AllocationEvent,
    CustomerOrder,
    CustomerOrderLine,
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
    SupplyLink,
    WholesaleAuditLog,
    WholesalePayment,
    WholesaleStockMovement,
    WholesaleUnit,
    WholesaleWriteOff,
    WholesaleWriteOffReason,
)
from app.wholesale.models.master_data import (
    WholesaleCustomer,
    WholesaleProduct,
    WholesaleSupplier,
)


def _branch(db: Session, name: str = "Wholesale") -> Branch:
    branch = Branch(name=name, phone_number="0", address="Here")
    db.add(branch)
    db.commit()
    return branch


def _set_user_role(db: Session, role: UserRole, branch_id: str | None) -> User:
    user = db.get(User, "test-user-id")
    if user is None:
        user = User(
            id="test-user-id",
            name="Tester",
            email="tester@example.com",
            role=role,
            branch_id=branch_id,
        )
        db.add(user)
    else:
        user.role = role
        user.branch_id = branch_id
    db.commit()
    response_cache.clear()
    return user


def test_cascade_delete_requires_admin_or_development_role(
    authed_client: TestClient, db_session: Session
) -> None:
    branch = _branch(db_session)
    _set_user_role(db_session, UserRole.WHOLESALE, branch.id)

    supp_id = authed_client.post("/api/wholesale/suppliers", json={"name": "Supp Role Test"}).json()["supplier_id"]
    cust_id = authed_client.post("/api/wholesale/customers", json={"name": "Cust Role Test"}).json()["customer_id"]
    prod_id = authed_client.post(
        "/api/wholesale/products",
        json={"stock_code": "ROLE-01", "description": "Shoe", "product_group": "man"},
    ).json()["product_id"]

    # Non-admin wholesale user cannot invoke ?cascade=true
    for path in (
        f"/api/wholesale/suppliers/{supp_id}?cascade=true",
        f"/api/wholesale/customers/{cust_id}?cascade=true",
        f"/api/wholesale/products/{prod_id}?cascade=true",
    ):
        res = authed_client.delete(path)
        assert res.status_code == 403

    # Non-admin can still delete unused master-data rows with default cascade=false
    assert authed_client.delete(f"/api/wholesale/suppliers/{supp_id}").status_code == 204

    # Both ADMIN and DEVELOPMENT are allowed to use ?cascade=true
    _set_user_role(db_session, UserRole.ADMIN, branch.id)
    assert authed_client.delete(f"/api/wholesale/customers/{cust_id}?cascade=true").status_code == 204

    _set_user_role(db_session, UserRole.DEVELOPMENT, branch.id)
    assert authed_client.delete(f"/api/wholesale/products/{prod_id}?cascade=true").status_code == 204


def test_supplier_cascade_delete_clears_supplier_records_and_preserves_customer_orders(
    authed_client: TestClient, db_session: Session
) -> None:
    branch = _branch(db_session)
    _set_user_role(db_session, UserRole.ADMIN, branch.id)

    supp = WholesaleSupplier(name="Supplier A", phone="09-1", address="Metro City")
    other_supp = WholesaleSupplier(name="Other Supplier", phone="09-2", address="East Hub")
    cust = WholesaleCustomer(name="Customer Keep", phone="09-3", address="North City")
    db_session.add_all([supp, other_supp, cust])
    db_session.flush()

    voucher = SupplierVoucher(
        branch_id=branch.id,
        voucher_no="VCH-261128-0001",
        supplier_id=supp.id,
        supplier_name="Supplier A",
        voucher_date=date(2026, 11, 28),
        carrier_name="Cargo A",
        total_packages=1,
    )
    db_session.add(voucher)
    db_session.flush()

    v_line = SupplierVoucherLine(
        voucher_id=voucher.id,
        stock_code="SHOE-A1",
        display_stock_code="SHOE-A1",
        description="Test Shoe",
        product_group=ProductGroup.MAN,
        color_breakdown="black2s",
        colors=["Black"],
        unit=WholesaleUnit.SET,
        unit_conversions={"pair": 1, "set": 6, "dozen": 12},
        quantity_pairs=12,
        buying_price=10000,
    )
    db_session.add(v_line)
    db_session.flush()

    v_payment = WholesalePayment(
        branch_id=branch.id,
        voucher_id=voucher.id,
        direction="supplier",
        paid_on=date(2026, 11, 28),
        amount=50000,
        note="Advance",
        recorded_by_user_id="test-user-id",
    )
    shipment = Shipment(
        branch_id=branch.id,
        shipment_no="SHP-261128-0001",
        voucher_no=voucher.voucher_no,
        supplier_id=supp.id,
        supplier_name="Supplier A",
        carrier_name="Cargo A",
        sent_on=date(2026, 11, 28),
        total_packages=1,
        total_quantity_pairs=12,
        total_unit=WholesaleUnit.SET,
    )
    db_session.add_all([v_payment, shipment])
    db_session.flush()

    stop = ShipmentStop(
        shipment_id=shipment.id,
        leg_order=0,
        stop_name="Gate 1",
        carrier_name="Cargo A",
        packages_received=1,
        packages_sent=1,
        is_gate=True,
    )
    db_session.add(stop)
    db_session.flush()

    receiving = Receiving(
        branch_id=branch.id,
        receiving_no="RCV-261128-0001",
        shipment_id=shipment.id,
        stop_id=stop.id,
        shipment_no=shipment.shipment_no,
        voucher_no=voucher.voucher_no,
        supplier_id=supp.id,
        supplier_name="Supplier A",
        gate="Gate 1",
        received_on=date(2026, 11, 28),
        total_packages=1,
        total_quantity_pairs=12,
        total_unit=WholesaleUnit.SET,
    )
    db_session.add(receiving)
    db_session.flush()

    pkg = ReceivingPackage(receiving_id=receiving.id, package_no=1)
    db_session.add(pkg)
    db_session.flush()
    db_session.add(
        ReceivingItem(
            package_id=pkg.id,
            stock_code="SHOE-A1",
            description="Test Shoe",
            product_group=ProductGroup.MAN,
            color_breakdown="black2s",
            colors=["Black"],
            unit=WholesaleUnit.SET,
            quantity_pairs=12,
        )
    )

    transfer = StockTransfer(
        branch_id=branch.id,
        voucher_id=voucher.id,
        voucher_no=voucher.voucher_no,
        supplier_name="Supplier A",
        from_location="Gate 1",
        to_location="Warehouse",
        moved_on=date(2026, 11, 28),
        recorded_by_user_id="test-user-id",
    )
    db_session.add(transfer)
    db_session.flush()
    db_session.add(
        StockTransferLine(
            transfer_id=transfer.id,
            stock_code="SHOE-A1",
            description="Test Shoe",
            product_group=ProductGroup.MAN,
            color_breakdown="black1s",
            unit=WholesaleUnit.SET,
            quantity_pairs=6,
        )
    )

    order = CustomerOrder(
        branch_id=branch.id,
        order_no="ORD-261128-0001",
        customer_id=cust.id,
        customer_name="Customer Keep",
        order_date=date(2026, 11, 28),
    )
    db_session.add(order)
    db_session.flush()
    o_line = CustomerOrderLine(
        order_id=order.id,
        stock_code="SHOE-A1",
        display_stock_code="SHOE-A1",
        description="Test Shoe",
        product_group=ProductGroup.MAN,
        supplier_name="Supplier A",
        color_breakdown="black1s",
        colors=["Black"],
        unit=WholesaleUnit.SET,
        quantity_pairs=6,
        selling_price=15000,
    )
    db_session.add(o_line)
    db_session.flush()

    db_session.add_all([
        SupplyLink(
            branch_id=branch.id,
            voucher_line_id=v_line.id,
            order_line_id=o_line.id,
            quantity_pairs=6,
        ),
        WholesaleStockMovement(
            branch_id=branch.id,
            order_id=order.id,
            source_voucher_line_id=v_line.id,
            customer_name="Customer Keep",
            stock_code="SHOE-A1",
            description="Test Shoe",
            product_group=ProductGroup.MAN,
            color_breakdown="black1s",
            colors=["Black"],
            unit=WholesaleUnit.SET,
            quantity_pairs=6,
            location="Warehouse",
            delivered_on=date(2026, 11, 28),
            recorded_by_user_id="test-user-id",
        ),
        WholesaleWriteOff(
            branch_id=branch.id,
            subject_type="voucher_line",
            subject_id=v_line.id,
            reference_type="voucher",
            reference_id=voucher.id,
            reference=voucher.voucher_no,
            stock_code="SHOE-A1",
            quantity=1,
            unit="pair",
            reason=WholesaleWriteOffReason.OTHER,
            recorded_by_user_id="test-user-id",
        ),
    ])
    db_session.commit()

    # Non-cascade delete remains blocked
    blocked = authed_client.delete(f"/api/wholesale/suppliers/{supp.id}")
    assert blocked.status_code == 400

    # Delete impact accurately reports every dependent row
    impact_res = authed_client.get(f"/api/wholesale/suppliers/{supp.id}/delete-impact")
    assert impact_res.status_code == 200
    impact = impact_res.json()
    assert impact["has_records"] is True
    assert impact["counts"] == {
        "vouchers": 1,
        "shipments": 1,
        "receivings": 1,
        "payments": 1,
        "stock_transfers": 1,
        "stock_movements": 1,
        "write_offs": 1,
        "cleared_order_lines": 1,
    }

    # Cascade delete removes supplier and all supplier-side documents
    res = authed_client.delete(f"/api/wholesale/suppliers/{supp.id}?cascade=true")
    assert res.status_code == 204
    db_session.expire_all()

    assert db_session.get(WholesaleSupplier, supp.id) is None
    assert db_session.get(WholesaleSupplier, other_supp.id) is not None
    assert db_session.query(SupplierVoucher).filter_by(id=voucher.id).first() is None
    assert db_session.query(Shipment).filter_by(id=shipment.id).first() is None
    assert db_session.query(Receiving).filter_by(id=receiving.id).first() is None
    assert db_session.query(StockTransfer).filter_by(id=transfer.id).first() is None
    assert db_session.query(WholesalePayment).filter_by(id=v_payment.id).first() is None
    assert db_session.query(SupplyLink).count() == 0
    assert db_session.query(WholesaleStockMovement).count() == 0
    assert db_session.query(WholesaleWriteOff).count() == 0

    # Customer order survives with supplier_name cleared
    kept_line = db_session.get(CustomerOrderLine, o_line.id)
    assert kept_line is not None
    assert kept_line.supplier_name == ""

    audit = (
        db_session.query(WholesaleAuditLog)
        .filter_by(entity_id=supp.id, action="cascade_delete")
        .first()
    )
    assert audit is not None


def test_customer_cascade_delete_clears_customer_records_and_preserves_vouchers(
    authed_client: TestClient, db_session: Session
) -> None:
    branch = _branch(db_session)
    _set_user_role(db_session, UserRole.ADMIN, branch.id)

    cust = WholesaleCustomer(name="Customer B", phone="09-10", address="East Hub")
    supp = WholesaleSupplier(name="Supplier Keep", phone="09-11", address="Metro City")
    db_session.add_all([cust, supp])
    db_session.flush()

    voucher = SupplierVoucher(
        branch_id=branch.id,
        voucher_no="VCH-261128-0002",
        supplier_id=supp.id,
        supplier_name="Supplier Keep",
        voucher_date=date(2026, 11, 28),
        carrier_name="Cargo Keep",
        total_packages=1,
    )
    db_session.add(voucher)
    db_session.flush()
    v_line = SupplierVoucherLine(
        voucher_id=voucher.id,
        stock_code="SHOE-B1",
        display_stock_code="SHOE-B1",
        description="Shoe B1",
        product_group=ProductGroup.LADY,
        customer_id=cust.id,
        customer_name="Customer B",
        color_breakdown="white2s",
        colors=["White"],
        unit=WholesaleUnit.SET,
        quantity_pairs=12,
        buying_price=12000,
    )
    db_session.add(v_line)

    order = CustomerOrder(
        branch_id=branch.id,
        order_no="ORD-261128-0002",
        customer_id=cust.id,
        customer_name="Customer B",
        order_date=date(2026, 11, 28),
    )
    db_session.add(order)
    db_session.flush()
    o_line = CustomerOrderLine(
        order_id=order.id,
        stock_code="SHOE-B1",
        display_stock_code="SHOE-B1",
        description="Shoe B1",
        product_group=ProductGroup.LADY,
        color_breakdown="white1s",
        colors=["White"],
        unit=WholesaleUnit.SET,
        quantity_pairs=6,
        selling_price=20000,
    )
    db_session.add(o_line)
    db_session.flush()

    order_payment = WholesalePayment(
        branch_id=branch.id,
        order_id=order.id,
        customer_id=cust.id,
        customer_name="Customer B",
        direction="customer",
        paid_on=date(2026, 11, 28),
        amount=30000,
        recorded_by_user_id="test-user-id",
    )
    standalone_payment = WholesalePayment(
        branch_id=branch.id,
        voucher_id=voucher.id,
        customer_id=cust.id,
        customer_name="Customer B",
        direction="customer",
        paid_on=date(2026, 11, 28),
        amount=15000,
        recorded_by_user_id="test-user-id",
    )
    db_session.add_all([
        order_payment,
        standalone_payment,
        SupplyLink(
            branch_id=branch.id,
            voucher_line_id=v_line.id,
            order_line_id=o_line.id,
            quantity_pairs=6,
        ),
        AllocationEvent(
            branch_id=branch.id,
            order_id=order.id,
            order_line_id=o_line.id,
            order_no=order.order_no,
            customer_name="Customer B",
            stock_code="SHOE-B1",
            product_group=ProductGroup.LADY,
            unit=WholesaleUnit.SET,
            quantity_pairs=6,
            recorded_by_user_id="test-user-id",
        ),
        WholesaleStockMovement(
            branch_id=branch.id,
            order_id=order.id,
            customer_name="Customer B",
            stock_code="SHOE-B1",
            description="Shoe B1",
            product_group=ProductGroup.LADY,
            color_breakdown="white1s",
            colors=["White"],
            unit=WholesaleUnit.SET,
            quantity_pairs=6,
            location="Warehouse",
            delivered_on=date(2026, 11, 28),
            recorded_by_user_id="test-user-id",
        ),
        WholesaleWriteOff(
            branch_id=branch.id,
            subject_type="order_line",
            subject_id=o_line.id,
            reference_type="order",
            reference_id=order.id,
            reference=order.order_no,
            stock_code="SHOE-B1",
            quantity=1,
            unit="pair",
            reason=WholesaleWriteOffReason.OTHER,
            recorded_by_user_id="test-user-id",
        ),
    ])
    db_session.commit()

    # Non-cascade delete remains blocked
    assert authed_client.delete(f"/api/wholesale/customers/{cust.id}").status_code == 400

    impact = authed_client.get(f"/api/wholesale/customers/{cust.id}/delete-impact").json()
    assert impact["has_records"] is True
    assert impact["counts"] == {
        "orders": 1,
        "payments": 2,
        "stock_movements": 1,
        "write_offs": 1,
        "allocation_events": 1,
        "cleared_voucher_lines": 1,
    }

    res = authed_client.delete(f"/api/wholesale/customers/{cust.id}?cascade=true")
    assert res.status_code == 204
    db_session.expire_all()

    assert db_session.get(WholesaleCustomer, cust.id) is None
    assert db_session.query(CustomerOrder).filter_by(id=order.id).first() is None
    assert db_session.query(WholesalePayment).count() == 0
    assert db_session.query(WholesaleStockMovement).count() == 0
    assert db_session.query(AllocationEvent).count() == 0
    assert db_session.query(WholesaleWriteOff).count() == 0
    assert db_session.query(SupplyLink).count() == 0

    kept_v_line = db_session.get(SupplierVoucherLine, v_line.id)
    assert kept_v_line is not None
    assert kept_v_line.customer_id is None
    assert kept_v_line.customer_name == ""

    audit = (
        db_session.query(WholesaleAuditLog)
        .filter_by(entity_id=cust.id, action="cascade_delete")
        .first()
    )
    assert audit is not None


def test_product_cascade_delete_cleans_single_product_docs_and_keeps_multi_product_docs(
    authed_client: TestClient, db_session: Session
) -> None:
    branch = _branch(db_session)
    _set_user_role(db_session, UserRole.ADMIN, branch.id)

    p1 = authed_client.post(
        "/api/wholesale/products",
        json={
            "stock_code": "PROD-DEL-1",
            "stock_aliases": ["PROD-DEL-OLD"],
            "description": "Delete Me",
            "product_group": "man",
        },
    ).json()
    p2 = authed_client.post(
        "/api/wholesale/products",
        json={
            "stock_code": "PROD-KEEP-2",
            "description": "Keep Me",
            "product_group": "man",
        },
    ).json()

    # Single-product voucher + multi-product voucher
    v_single = SupplierVoucher(
        branch_id=branch.id,
        voucher_no="VCH-261128-0010",
        supplier_name="Supplier X",
        voucher_date=date(2026, 11, 28),
        carrier_name="Cargo X",
    )
    v_multi = SupplierVoucher(
        branch_id=branch.id,
        voucher_no="VCH-261128-0011",
        supplier_name="Supplier X",
        voucher_date=date(2026, 11, 28),
        carrier_name="Cargo X",
    )
    # Single-product order + multi-product order
    o_single = CustomerOrder(
        branch_id=branch.id,
        order_no="ORD-261128-0010",
        customer_name="Cust X",
        order_date=date(2026, 11, 28),
    )
    o_multi = CustomerOrder(
        branch_id=branch.id,
        order_no="ORD-261128-0011",
        customer_name="Cust X",
        order_date=date(2026, 11, 28),
    )
    db_session.add_all([v_single, v_multi, o_single, o_multi])
    db_session.flush()

    vl_single = SupplierVoucherLine(
        voucher_id=v_single.id,
        stock_code="PROD-DEL-1",
        display_stock_code="PROD-DEL-OLD",
        product_group=ProductGroup.MAN,
        color_breakdown="black1s",
        colors=["Black"],
        unit=WholesaleUnit.SET,
        quantity_pairs=6,
        buying_price=5000,
    )
    vl_multi_1 = SupplierVoucherLine(
        voucher_id=v_multi.id,
        stock_code="PROD-DEL-1",
        product_group=ProductGroup.MAN,
        color_breakdown="black1s",
        colors=["Black"],
        unit=WholesaleUnit.SET,
        quantity_pairs=6,
        buying_price=5000,
    )
    vl_multi_2 = SupplierVoucherLine(
        voucher_id=v_multi.id,
        stock_code="PROD-KEEP-2",
        product_group=ProductGroup.MAN,
        color_breakdown="black2s",
        colors=["Black"],
        unit=WholesaleUnit.SET,
        quantity_pairs=12,
        buying_price=7000,
    )
    ol_single = CustomerOrderLine(
        order_id=o_single.id,
        stock_code="PROD-DEL-1",
        product_group=ProductGroup.MAN,
        color_breakdown="black1s",
        colors=["Black"],
        unit=WholesaleUnit.SET,
        quantity_pairs=6,
        selling_price=9000,
    )
    ol_multi_1 = CustomerOrderLine(
        order_id=o_multi.id,
        stock_code="PROD-DEL-1",
        product_group=ProductGroup.MAN,
        color_breakdown="black1s",
        colors=["Black"],
        unit=WholesaleUnit.SET,
        quantity_pairs=6,
        selling_price=9000,
    )
    ol_multi_2 = CustomerOrderLine(
        order_id=o_multi.id,
        stock_code="PROD-KEEP-2",
        product_group=ProductGroup.MAN,
        color_breakdown="black2s",
        colors=["Black"],
        unit=WholesaleUnit.SET,
        quantity_pairs=12,
        selling_price=11000,
    )
    db_session.add_all([vl_single, vl_multi_1, vl_multi_2, ol_single, ol_multi_1, ol_multi_2])
    db_session.flush()

    db_session.add_all([
        WholesaleStockMovement(
            branch_id=branch.id,
            order_id=o_single.id,
            voucher_line_id=vl_single.id,
            customer_name="Cust X",
            stock_code="PROD-DEL-1",
            product_group=ProductGroup.MAN,
            color_breakdown="black1s",
            colors=["Black"],
            unit=WholesaleUnit.SET,
            quantity_pairs=6,
            location="Warehouse",
            delivered_on=date(2026, 11, 28),
            recorded_by_user_id="test-user-id",
        ),
        SupplyLink(
            branch_id=branch.id,
            voucher_line_id=vl_multi_1.id,
            order_line_id=ol_multi_1.id,
            quantity_pairs=6,
        ),
    ])
    db_session.commit()

    # Non-cascade remains blocked
    assert authed_client.delete(f"/api/wholesale/products/{p1['product_id']}").status_code == 400

    res = authed_client.delete(f"/api/wholesale/products/{p1['product_id']}?cascade=true")
    assert res.status_code == 204
    db_session.expire_all()

    assert db_session.get(WholesaleProduct, p1["product_id"]) is None
    assert db_session.get(WholesaleProduct, p2["product_id"]) is not None

    # Empty single-product documents are cleaned up
    assert db_session.get(SupplierVoucher, v_single.id) is None
    assert db_session.get(CustomerOrder, o_single.id) is None

    # Multi-product documents survive with PROD-KEEP-2 intact
    kept_v = db_session.get(SupplierVoucher, v_multi.id)
    assert kept_v is not None
    assert [line.stock_code for line in kept_v.lines] == ["PROD-KEEP-2"]

    kept_o = db_session.get(CustomerOrder, o_multi.id)
    assert kept_o is not None
    assert [line.stock_code for line in kept_o.lines] == ["PROD-KEEP-2"]

    audit = (
        db_session.query(WholesaleAuditLog)
        .filter_by(entity_id=p1["product_id"], action="cascade_delete")
        .first()
    )
    assert audit is not None
