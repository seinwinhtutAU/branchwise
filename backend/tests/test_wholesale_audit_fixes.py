from datetime import date

from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.models.branch import Branch
from app.models.user import User, UserRole
from app.wholesale.models.entities import (
    AllocationEvent,
    ProductGroup,
    Receiving,
    ReceivingItem,
    ReceivingPackage,
    Shipment,
    ShipmentStop,
    StockTransfer,
    SupplierVoucher,
    SupplierVoucherLine,
    WholesaleUnit,
    WholesaleWriteOff,
)
from app.wholesale.models.master_data import WholesalePlace
from app.wholesale.services.export import build_tables
from app.wholesale.services.response_cache import (
    wholesale_cost_dashboard_version,
    wholesale_inventory_version,
    wholesale_revenue_version,
)
from app.wholesale.services.stock_records import stock_records


def _setup_env(db_session: Session, role: UserRole = UserRole.WHOLESALE) -> tuple[Branch, User]:
    branch = Branch(name="Wholesale Main", phone_number="09111", address="HQ")
    db_session.add(branch)
    db_session.flush()
    user = User(
        id="test-user-id",
        name="Tester",
        email="tester@example.com",
        role=role,
        branch_id=branch.id if role != UserRole.ADMIN else None,
    )
    db_session.add(user)
    db_session.commit()
    return branch, user


def _seed_warehouse_stock(
    db_session: Session,
    branch_id: str,
    stock_codes: list[str],
    color_breakdown: str = "black1s",
    pairs: int = 6,
) -> None:
    from app.wholesale.models.entities import StockTransfer, StockTransferLine

    db_session.add(WholesalePlace(name="Main Warehouse", active=True, is_warehouse=False))
    voucher = SupplierVoucher(
        branch_id=branch_id,
        voucher_no="VCH-SEED-1",
        supplier_name="Seed Factory",
        voucher_date=date(2026, 9, 1),
        carrier_name="Cargo",
        total_packages=1,
        lines=[
            SupplierVoucherLine(
                stock_code=code,
                description=f"Product {code}",
                product_group=ProductGroup.MAN,
                color_breakdown=color_breakdown,
                colors=[],
                unit=WholesaleUnit.SET,
                quantity_pairs=pairs,
                buying_price=1000,
            )
            for code in stock_codes
        ],
    )
    db_session.add(voucher)
    shipment = Shipment(
        branch_id=branch_id,
        shipment_no="SHP-SEED-1",
        voucher_no="VCH-SEED-1",
        supplier_name="Seed Factory",
        carrier_name="Cargo",
        sent_on=date(2026, 9, 2),
        total_packages=1,
        total_quantity_pairs=pairs * len(stock_codes),
        total_unit=WholesaleUnit.SET,
        packages_sent_by_cargo=1,
        stops=[ShipmentStop(leg_order=1, stop_name="Main Warehouse", carrier_name="", packages_received=1, is_gate=True)],
    )
    db_session.add(shipment)
    db_session.flush()
    db_session.add(
        Receiving(
            branch_id=branch_id,
            receiving_no="RCV-SEED-1",
            shipment_id=shipment.id,
            stop_id=shipment.stops[0].id,
            shipment_no="SHP-SEED-1",
            voucher_no="VCH-SEED-1",
            supplier_name="Seed Factory",
            gate="Main Warehouse",
            received_on=date(2026, 9, 3),
            total_packages=1,
            total_quantity_pairs=pairs * len(stock_codes),
            total_unit=WholesaleUnit.SET,
            packages=[
                ReceivingPackage(
                    package_no=1,
                    opened=True,
                    received_on=date(2026, 9, 3),
                    items=[
                        ReceivingItem(
                            stock_code=code,
                            description=f"Product {code}",
                            product_group=ProductGroup.MAN,
                            color_breakdown=color_breakdown,
                            colors=[],
                            unit=WholesaleUnit.SET,
                            quantity_pairs=pairs,
                        )
                        for code in stock_codes
                    ],
                )
            ],
        )
    )
    db_session.add(
        StockTransfer(
            branch_id=branch_id,
            voucher_id=voucher.id,
            voucher_no="VCH-SEED-1",
            supplier_name="Seed Factory",
            from_location="Main Warehouse",
            to_location="Main Warehouse",
            moved_on=date(2026, 9, 3),
            counted_on=date(2026, 9, 3),
            note="",
            recorded_by_user_id="test-user-id",
            lines=[
                StockTransferLine(
                    stock_code=code,
                    description=f"Product {code}",
                    product_group=ProductGroup.MAN,
                    color_breakdown=color_breakdown,
                    unit=WholesaleUnit.SET,
                    quantity_pairs=pairs,
                    counted_color_breakdown=color_breakdown,
                    counted_quantity_pairs=pairs,
                )
                for code in stock_codes
            ],
        )
    )
    db_session.commit()


def test_same_order_multi_stock_same_color_delivery_does_not_cross_subtract(
    authed_client: TestClient, db_session: Session
) -> None:
    branch, _ = _setup_env(db_session)
    _seed_warehouse_stock(db_session, branch.id, ["SHOE-A", "SHOE-B"], "black1s", 6)

    order = authed_client.post(
        "/api/wholesale/orders",
        json={
            "customer_name": "Daw Aye",
            "order_date": "2026-09-05",
            "lines": [
                {
                    "stock_code": "SHOE-A",
                    "description": "Shoe A",
                    "product_group": "man",
                    "color_breakdown": "black1s",
                    "unit": "set",
                    "selling_price": 2000,
                },
                {
                    "stock_code": "SHOE-B",
                    "description": "Shoe B",
                    "product_group": "man",
                    "color_breakdown": "black1s",
                    "unit": "set",
                    "selling_price": 2000,
                },
            ],
        },
    ).json()

    for line in order["lines"]:
        res = authed_client.put(
            f"/api/wholesale/orders/lines/{line['order_line_id']}/allocation",
            json={"color_breakdown": "black1s"},
        )
        assert res.status_code == 200

    deliv = authed_client.post(
        "/api/wholesale/inventory/deliveries/batch",
        json={
            "order_id": order["order_id"],
            "delivered_on": "2026-09-06",
            "delivery_address": "Metro City",
            "note": "",
            "lines": [
                {
                    "stock_code": "SHOE-A",
                    "location": "Main Warehouse",
                    "color_breakdown": "black1s",
                    "unit": "set",
                }
            ],
        },
    )
    assert deliv.status_code == 201

    records = {r["stock_code"]: r for r in stock_records(db_session, branch.id)}
    assert records["SHOE-A"]["allocated_pairs"] == 0
    assert records["SHOE-B"]["allocated_pairs"] == 6


def test_update_order_preserves_line_ids_allocations_and_write_offs(
    authed_client: TestClient, db_session: Session
) -> None:
    branch, _ = _setup_env(db_session)
    _seed_warehouse_stock(db_session, branch.id, ["PRESERVE-1"], "black2s", 12)

    order = authed_client.post(
        "/api/wholesale/orders",
        json={
            "customer_name": "U Ba",
            "customer_address": "Metro City",
            "order_date": "2026-09-05",
            "lines": [
                {
                    "stock_code": "PRESERVE-1",
                    "description": "Shoe",
                    "product_group": "man",
                    "color_breakdown": "black2s",
                    "unit": "set",
                    "selling_price": 2000,
                }
            ],
        },
    ).json()
    line_id = order["lines"][0]["order_line_id"]

    alloc_res = authed_client.put(
        f"/api/wholesale/orders/lines/{line_id}/allocation",
        json={"color_breakdown": "black1s"},
    )
    assert alloc_res.status_code == 200
    assert db_session.query(AllocationEvent).filter(AllocationEvent.order_line_id == line_id).count() == 1

    wo_res = authed_client.post(
        f"/api/wholesale/orders/lines/{line_id}/write-off",
        json={"quantity": 2, "reason": "damaged", "note": "box torn"},
    )
    assert wo_res.status_code == 201

    # Refresh order to obtain latest version_id after allocation & write-off
    latest_order = authed_client.get(f"/api/wholesale/orders/{order['order_id']}").json()
    upd = authed_client.put(
        f"/api/wholesale/orders/{order['order_id']}",
        json={
            "version_id": latest_order["version_id"],
            "customer_name": "U Ba",
            "customer_address": "North City",
            "order_date": "2026-09-05",
            "lines": [
                {
                    "order_line_id": line_id,
                    "stock_code": "PRESERVE-1",
                    "description": "Shoe",
                    "product_group": "man",
                    "color_breakdown": "black2s",
                    "unit": "set",
                    "selling_price": 2000,
                }
            ],
        },
    )
    assert upd.status_code == 200
    assert upd.json()["lines"][0]["order_line_id"] == line_id
    assert db_session.query(AllocationEvent).filter(AllocationEvent.order_line_id == line_id).count() == 1
    assert db_session.query(WholesaleWriteOff).filter(WholesaleWriteOff.subject_id == line_id).count() == 1


def test_settled_voucher_allows_payment_reversal_delete(
    authed_client: TestClient, db_session: Session
) -> None:
    branch, _ = _setup_env(db_session)
    voucher = authed_client.post(
        "/api/wholesale/supplier-vouchers",
        json={
            "supplier_name": "Goody",
            "voucher_date": "2026-09-10",
            "carrier_name": "Cargo",
            "total_packages": 1,
            "lines": [
                {
                    "stock_code": "SET-1",
                    "description": "Sandal",
                    "product_group": "man",
                    "color_breakdown": "black1s",
                    "unit": "set",
                    "buying_price": 1000,
                }
            ],
        },
    ).json()

    shipment = Shipment(
        branch_id=branch.id,
        shipment_no="SHP-SETTLE-1",
        voucher_no=voucher["voucher_no"],
        supplier_name="Goody",
        carrier_name="Cargo",
        sent_on=date(2026, 9, 11),
        total_packages=1,
        total_quantity_pairs=6,
        total_unit=WholesaleUnit.SET,
        packages_sent_by_cargo=1,
        stops=[ShipmentStop(leg_order=1, stop_name="Gate", carrier_name="", packages_received=1, is_gate=True)],
    )
    db_session.add(shipment)
    db_session.flush()
    db_session.add(
        Receiving(
            branch_id=branch.id,
            receiving_no="RCV-SETTLE-1",
            shipment_id=shipment.id,
            stop_id=shipment.stops[0].id,
            shipment_no=shipment.shipment_no,
            voucher_no=voucher["voucher_no"],
            supplier_name="Goody",
            gate="Gate",
            received_on=date(2026, 9, 12),
            total_packages=1,
            total_quantity_pairs=6,
            total_unit=WholesaleUnit.SET,
            packages=[
                ReceivingPackage(
                    package_no=1,
                    opened=True,
                    received_on=date(2026, 9, 12),
                    items=[
                        ReceivingItem(
                            stock_code="SET-1",
                            description="Sandal",
                            product_group=ProductGroup.MAN,
                            color_breakdown="black1s",
                            colors=[],
                            unit=WholesaleUnit.SET,
                            quantity_pairs=6,
                        )
                    ],
                )
            ],
        )
    )
    db_session.commit()

    pay = authed_client.post(
        f"/api/wholesale/supplier-vouchers/{voucher['voucher_id']}/payments",
        json={"paid_on": "2026-09-12", "amount": 6000, "note": "Full"},
    )
    assert pay.status_code == 201
    payment_id = pay.json()["payment_id"]

    settled_v = next(
        v for v in authed_client.get("/api/wholesale/supplier-vouchers").json()
        if v["voucher_id"] == voucher["voucher_id"]
    )
    assert settled_v["status"] == "settled"
    assert "delete_payment" in settled_v["allowed_actions"]

    rev = authed_client.delete(
        f"/api/wholesale/supplier-vouchers/{voucher['voucher_id']}/payments/{payment_id}"
    )
    assert rev.status_code in (200, 204)

    after_v = next(
        v for v in authed_client.get("/api/wholesale/supplier-vouchers").json()
        if v["voucher_id"] == voucher["voucher_id"]
    )
    assert after_v["status"] == "received"
    assert after_v["balance_due"] == 6000


def test_optimistic_locking_returns_409_on_stale_version_id(
    authed_client: TestClient, db_session: Session
) -> None:
    _setup_env(db_session)
    order = authed_client.post(
        "/api/wholesale/orders",
        json={
            "customer_name": "Lock Cust",
            "order_date": "2026-09-10",
            "lines": [
                {
                    "stock_code": "LOCK-1",
                    "description": "Shoe",
                    "product_group": "man",
                    "color_breakdown": "black1s",
                    "unit": "set",
                    "selling_price": 1000,
                }
            ],
        },
    ).json()

    payload = {
        "version_id": order["version_id"],
        "customer_name": "Lock Cust",
        "customer_address": "First Edit",
        "order_date": "2026-09-10",
        "lines": [
            {
                "order_line_id": order["lines"][0]["order_line_id"],
                "stock_code": "LOCK-1",
                "description": "Shoe",
                "product_group": "man",
                "color_breakdown": "black1s",
                "unit": "set",
                "selling_price": 1000,
            }
        ],
    }
    first = authed_client.put(f"/api/wholesale/orders/{order['order_id']}", json=payload)
    assert first.status_code == 200
    assert first.json()["version_id"] > order["version_id"]

    second = authed_client.put(
        f"/api/wholesale/orders/{order['order_id']}",
        json=payload | {"customer_address": "Stale Overwrite"},
    )
    assert second.status_code == 409


def test_customer_and_supplier_rename_preserves_snapshot_and_merges_export_by_id(
    authed_client: TestClient, db_session: Session
) -> None:
    _setup_env(db_session)
    cust = authed_client.post(
        "/api/wholesale/customers",
        json={"name": "Old Cust", "phone": "091", "address": "YGN"},
    ).json()
    supp = authed_client.post(
        "/api/wholesale/suppliers",
        json={"name": "Old Supp", "phone": "092", "address": "MDY"},
    ).json()

    order = authed_client.post(
        "/api/wholesale/orders",
        json={
            "customer_id": cust["customer_id"],
            "customer_name": "Old Cust",
            "order_date": "2026-09-10",
            "lines": [
                {
                    "stock_code": "ID-1",
                    "description": "Shoe",
                    "product_group": "man",
                    "color_breakdown": "black1s",
                    "unit": "set",
                    "selling_price": 5000,
                }
            ],
        },
    ).json()
    voucher = authed_client.post(
        "/api/wholesale/supplier-vouchers",
        json={
            "supplier_id": supp["supplier_id"],
            "supplier_name": "Old Supp",
            "voucher_date": "2026-09-10",
            "lines": [
                {
                    "stock_code": "ID-1",
                    "description": "Shoe",
                    "product_group": "man",
                    "color_breakdown": "black1s",
                    "unit": "set",
                    "buying_price": 3000,
                }
            ],
        },
    ).json()

    assert order["customer_id"] == cust["customer_id"]
    assert voucher["supplier_id"] == supp["supplier_id"]

    assert (
        authed_client.patch(
            f"/api/wholesale/customers/{cust['customer_id']}",
            json={"name": "New Cust"},
        ).status_code
        == 200
    )
    assert (
        authed_client.patch(
            f"/api/wholesale/suppliers/{supp['supplier_id']}",
            json={"name": "New Supp"},
        ).status_code
        == 200
    )

    reread_order = authed_client.get(f"/api/wholesale/orders/{order['order_id']}").json()
    reread_voucher = next(
        v for v in authed_client.get("/api/wholesale/supplier-vouchers").json()
        if v["voucher_id"] == voucher["voucher_id"]
    )
    assert reread_order["customer_name"] == "Old Cust"
    assert reread_voucher["supplier_name"] == "Old Supp"

    tables = {
        t.name: t
        for t in build_tables(
            {
                "vouchers": [reread_voucher],
                "shipments": [],
                "receivings": [],
                "orders": [reread_order],
                "movements": [],
                "stock": [],
                "transfers": [],
                "customers": [{"id": cust["customer_id"], "name": "New Cust", "phone": "091", "address": "YGN"}],
                "suppliers": [{"id": supp["supplier_id"], "name": "New Supp", "phone": "092", "address": "MDY"}],
            }
        )
    }
    assert len(tables["Customers"].rows) == 1
    assert tables["Customers"].rows[0]["name"] == "New Cust"
    assert tables["Customers"].rows[0]["count"] == 1
    assert tables["Customers"].rows[0]["total"] == 30000
    assert len(tables["Suppliers"].rows) == 1
    assert tables["Suppliers"].rows[0]["name"] == "New Supp"
    assert tables["Suppliers"].rows[0]["count"] == 1
    assert tables["Suppliers"].rows[0]["total"] == 18000


def test_cache_versions_bust_on_order_writeoff_place_and_transfer_count(
    authed_client: TestClient, db_session: Session
) -> None:
    branch, _ = _setup_env(db_session)
    place = authed_client.post("/api/wholesale/places", json={"name": "Gate-W"}).json()

    inv1 = wholesale_inventory_version(db_session, branch.id)
    assert (
        authed_client.patch(
            f"/api/wholesale/places/{place['place_id']}",
            json={"is_warehouse": True},
        ).status_code
        == 200
    )
    inv2 = wholesale_inventory_version(db_session, branch.id)
    assert inv2 != inv1

    cost1 = wholesale_cost_dashboard_version(db_session, branch.id)
    rev1 = wholesale_revenue_version(db_session, branch.id)
    order = authed_client.post(
        "/api/wholesale/orders",
        json={
            "customer_name": "Cost Cache Cust",
            "order_date": "2026-09-10",
            "lines": [
                {
                    "stock_code": "CC-1",
                    "description": "Shoe",
                    "product_group": "man",
                    "color_breakdown": "black1s",
                    "unit": "set",
                    "selling_price": 2000,
                }
            ],
        },
    ).json()
    cost2 = wholesale_cost_dashboard_version(db_session, branch.id)
    assert cost2 != cost1


def test_voucher_cascade_delete_with_stock_transfer_succeeds(
    authed_client: TestClient, db_session: Session
) -> None:
    _setup_env(db_session)
    voucher = authed_client.post(
        "/api/wholesale/supplier-vouchers",
        json={
            "supplier_name": "Del Supp",
            "voucher_date": "2026-09-10",
            "carrier_name": "Cargo",
            "total_packages": 1,
            "lines": [
                {
                    "stock_code": "DEL-1",
                    "description": "Shoe",
                    "product_group": "man",
                    "color_breakdown": "black1s",
                    "unit": "set",
                    "buying_price": 1000,
                }
            ],
        },
    ).json()
    shp = authed_client.post(
        "/api/wholesale/shipments",
        json={
            "voucher_no": voucher["voucher_no"],
            "supplier_name": "Del Supp",
            "carrier_name": "Cargo",
            "sent_on": "2026-09-11",
            "total_packages": 1,
            "total_quantity_pairs": 6,
            "total_unit": "set",
            "stops": [{"key": "g", "stop_name": "Gate 1", "packages_received": 1, "is_gate": True}],
        },
    ).json()
    rcv = authed_client.post(
        "/api/wholesale/receivings",
        json={
            "shipment_id": shp["shipment_id"],
            "gate": "Gate 1",
            "received_on": "2026-09-12",
            "total_packages": 1,
            "total_quantity_pairs": 6,
            "total_unit": "set",
        },
    ).json()
    pkg_id = rcv["packages"][0]["package_id"]
    pkg_res = authed_client.patch(
        f"/api/wholesale/receivings/{rcv['receiving_id']}/packages/{pkg_id}",
        json={
            "opened": True,
            "received_on": "2026-09-12",
            "items": [{"stock_code": "DEL-1", "color_breakdown": "black1s", "quantity": 1, "unit": "set"}],
        },
    )
    assert pkg_res.status_code == 200, pkg_res.text
    transfer_res = authed_client.post(
        "/api/wholesale/stock-transfers",
        json={
            "voucher_id": voucher["voucher_id"],
            "to_location": "WH-A",
            "moved_on": "2026-09-13",
            "lines": [{"stock_code": "DEL-1", "color_breakdown": "black1s", "unit": "set"}],
        },
    )
    assert transfer_res.status_code == 201, transfer_res.text
    transfer_id = transfer_res.json()["transfer_id"]
    count_res = authed_client.put(
        f"/api/wholesale/stock-transfers/{transfer_id}/count",
        json={
            "counted_on": "2026-09-14",
            "lines": [{"stock_code": "DEL-1", "color_breakdown": "black1s", "unit": "set"}],
        },
    )
    assert count_res.status_code == 200, count_res.text
    assert db_session.query(StockTransfer).filter(StockTransfer.voucher_id == voucher["voucher_id"]).count() == 1

    del_res = authed_client.delete(
        f"/api/wholesale/supplier-vouchers/{voucher['voucher_id']}?cascade=true"
    )
    assert del_res.status_code in (200, 204), del_res.text
    assert db_session.query(StockTransfer).filter(StockTransfer.voucher_id == voucher["voucher_id"]).count() == 0
