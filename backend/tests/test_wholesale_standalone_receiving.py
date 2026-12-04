from datetime import date
from pathlib import Path
from types import SimpleNamespace
import runpy

from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.models.branch import Branch
from app.models.user import User, UserRole
from app.wholesale.models.entities import ProductGroup, ReceivingVoucherAllocation, WholesaleAuditLog, WholesaleUnit
from app.wholesale.models.master_data import WholesaleProduct, WholesaleSupplier


def _seed_wholesale(db: Session) -> str:
    branch = Branch(name="Wholesale", phone_number="0", address="Here")
    db.add(branch)
    db.flush()
    db.add(
        User(
            id="test-user-id",
            name="Tester",
            email="t@example.com",
            role=UserRole.WHOLESALE,
            branch_id=branch.id,
        )
    )
    db.add(WholesaleSupplier(name="Supplier Alpha", phone="", address="", active=True))
    db.add(WholesaleSupplier(name="Supplier Beta", phone="", address="", active=True))
    db.add(
        WholesaleProduct(
            stock_code="A1001",
            description="Classic Sandal",
            product_group=ProductGroup.MAN,
            product_groups=["man"],
            default_unit=WholesaleUnit.SET,
            default_unit_conversions={"pair": 1, "set": 6, "dozen": 12},
            active=True,
        )
    )
    db.commit()
    return branch.id


def _create_voucher(
    client: TestClient,
    *,
    supplier_name: str,
    voucher_date: str,
    receiving_gate: str,
    qty_sets: int,
    color_breakdown: str,
) -> dict:
    resp = client.post(
        "/api/wholesale/supplier-vouchers",
        json={
            "supplier_name": supplier_name,
            "voucher_date": voucher_date,
            "receiving_gate": receiving_gate,
            "lines": [
                {
                    "stock_code": "A1001",
                    "description": "Classic Sandal",
                    "product_group": "man",
                    "inventory_groups": ["man"],
                    "color_breakdown": color_breakdown,
                    "unit": "set",
                    "unit_conversions": {"pair": 1, "set": 6, "dozen": 12},
                    "currency_code": "MMK",
                    "buying_price": 10000,
                }
            ],
        },
    )
    assert resp.status_code == 201, resp.text
    return resp.json()


def test_standalone_receiving_fifo_priority_and_gate_transfer(
    authed_client: TestClient, db_session: Session
) -> None:
    _seed_wholesale(db_session)

    # Create 3 vouchers:
    # V1: oldest, Supplier Beta, Gate B, 2 sets (12 pairs)
    v1 = _create_voucher(
        authed_client,
        supplier_name="Supplier Beta",
        voucher_date="2026-11-01",
        receiving_gate="Gate B",
        qty_sets=2,
        color_breakdown="black2s",
    )
    # V2: newer than V1, Supplier Alpha, Gate A, 2 sets (12 pairs) -> matches Supplier Alpha + Gate A first!
    v2 = _create_voucher(
        authed_client,
        supplier_name="Supplier Alpha",
        voucher_date="2026-11-05",
        receiving_gate="Gate A",
        qty_sets=2,
        color_breakdown="black2s",
    )
    # V3: newest, Supplier Alpha, Gate B, 2 sets (12 pairs) -> matches Supplier Alpha second (over V1's Supplier Beta)
    v3 = _create_voucher(
        authed_client,
        supplier_name="Supplier Alpha",
        voucher_date="2026-11-10",
        receiving_gate="Gate B",
        qty_sets=2,
        color_breakdown="black2s",
    )

    # Create a standalone receiving at Gate A with Supplier Alpha (NO shipment_id, NO voucher_no).
    rec_resp = authed_client.post(
        "/api/wholesale/receivings",
        json={
            "gate": "Gate A",
            "received_on": "2026-11-12",
            "supplier_name": "Supplier Alpha",
            "total_packages": 1,
            "total_quantity_pairs": 0,
            "total_unit": "set",
        },
    )
    assert rec_resp.status_code == 201, rec_resp.text
    rec = rec_resp.json()
    assert rec["shipment_id"] is None
    assert rec["voucher_no"] is None
    pkg_id = rec["packages"][0]["package_id"]

    # Unpack 5 sets (30 pairs): should FIFO-match 2 sets -> V2 (same supplier + gate),
    # 2 sets -> V3 (same supplier), 1 set unmatched? Wait: remaining V1 is Supplier Beta so priority falls through to V1!
    # Wait: priority sorts ALL open lines: (supplier_match, gate_match, date) so V1 takes the 5th set (leaving 0 unmatched),
    # OR if 7 sets arrive -> 2->V2, 2->V3, 2->V1, 1 set unmatched! Let's unpack 7 sets (42 pairs).
    upd = authed_client.put(
        f"/api/wholesale/receivings/{rec['receiving_id']}/packages/batch",
        json={
            "packages": [
                {
                    "package_id": pkg_id,
                    "opened": True,
                    "received_on": "2026-11-12",
                    "note": "",
                    "items": [
                        {
                            "stock_code": "A1001",
                            "description": "Classic Sandal",
                            "product_group": "man",
                            "inventory_groups": ["man"],
                            "color_breakdown": "black7s",
                            "quantity": 7,
                            "unit": "set",
                            "unit_conversions": {"pair": 1, "set": 6, "dozen": 12},
                        }
                    ],
                }
            ]
        },
    )
    assert upd.status_code == 200, upd.text
    item = upd.json()["packages"][0]["items"][0]
    alloc_by_vno = {a["voucher_no"]: a["quantity_pairs"] for a in item["allocations"]}
    assert alloc_by_vno[v2["voucher_no"]] == 12
    assert v3["voucher_no"] not in alloc_by_vno
    assert v1["voucher_no"] not in alloc_by_vno

    # Product list shows 42 total pairs, 36 matched, 6 unmatched excess
    plist_resp = authed_client.get("/api/wholesale/receivings/product-list?gate=Gate+A")
    assert plist_resp.status_code == 200
    plist = plist_resp.json()
    assert len(plist) == 1
    assert plist[0]["total_received_pairs"] == 42
    assert plist[0]["unmatched_pairs"] == 30
    assert plist[0]["waiting_at_gate_pairs"] == 42

    # Creating a new voucher V4 (different supplier/gate, after V1/V2/V3) picks up the 6 leftover unmatched pairs
    v4 = _create_voucher(
        authed_client,
        supplier_name="Supplier Beta",
        voucher_date="2026-11-13",
        receiving_gate="Gate C",
        qty_sets=2,
        color_breakdown="black2s",
    )
    assert v4["received_quantity_pairs"] == 0

    # Move 9 pairs (1 set 3 pairs) from Gate A to Main Warehouse using Gate Put in Warehouse (voucher_id=None, source_kind="gate")
    tr_resp = authed_client.post(
        "/api/wholesale/stock-transfers",
        json={
            "source_kind": "gate",
            "from_location": "Gate A",
            "to_location": "Main Warehouse",
            "moved_on": "2026-11-14",
            "note": "",
            "auto_confirm": True,
            "lines": [
                {
                    "stock_code": "A1001",
                    "color_breakdown": "black1s,black3p",
                    "unit": "set",
                }
            ],
        },
    )
    assert tr_resp.status_code == 201, tr_resp.text

    # Check gates summary & gate-pool
    gs_resp = authed_client.get("/api/wholesale/receivings/gates-summary")
    assert gs_resp.status_code == 200
    gs = gs_resp.json()
    assert gs["all_gates"]["total_pairs"] == 42
    assert gs["all_gates"]["waiting_pairs"] == 33
    assert gs["gates"][0]["gate"] == "Gate A"
    assert gs["gates"][0]["waiting_pairs"] == 33

    # Check Voucher V2's receiving-summary (no packages, shows Gate A & auto-attributed Main Warehouse 9 pairs!)
    vs_resp = authed_client.get(f"/api/wholesale/supplier-vouchers/{v2['voucher_id']}/receiving-summary")
    assert vs_resp.status_code == 200
    vs = vs_resp.json()
    assert vs["total_received_pairs"] == 12
    assert vs["by_gate"][0]["gate"] == "Gate A"
    assert vs["by_gate"][0]["received_pairs"] == 12
    assert vs["by_gate"][0]["warehouses"][0]["location"] == "Main Warehouse"
    assert vs["by_gate"][0]["warehouses"][0]["quantity_pairs"] == 9


def test_manual_voucher_reassignment_persists_and_resets(
    authed_client: TestClient, db_session: Session
) -> None:
    _seed_wholesale(db_session)
    v1 = _create_voucher(
        authed_client,
        supplier_name="Supplier Alpha",
        voucher_date="2026-11-01",
        receiving_gate="Gate A",
        qty_sets=2,
        color_breakdown="black2s",
    )
    v2 = _create_voucher(
        authed_client,
        supplier_name="Supplier Alpha",
        voucher_date="2026-11-10",
        receiving_gate="Gate A",
        qty_sets=2,
        color_breakdown="black2s",
    )

    rec = authed_client.post(
        "/api/wholesale/receivings",
        json={
            "gate": "Gate A",
            "received_on": "2026-11-11",
            "total_packages": 1,
            "total_quantity_pairs": 0,
            "total_unit": "set",
        },
    ).json()
    pkg_id = rec["packages"][0]["package_id"]
    upd = authed_client.put(
        f"/api/wholesale/receivings/{rec['receiving_id']}/packages/batch",
        json={
            "packages": [
                {
                    "package_id": pkg_id,
                    "opened": True,
                    "received_on": "2026-11-11",
                    "note": "",
                    "items": [
                        {
                            "stock_code": "A1001",
                            "description": "Classic Sandal",
                            "product_group": "man",
                            "inventory_groups": ["man"],
                            "color_breakdown": "black2s",
                            "quantity": 2,
                            "unit": "set",
                            "unit_conversions": {"pair": 1, "set": 6, "dozen": 12},
                        }
                    ],
                }
            ]
        },
    ).json()
    item_id = upd["packages"][0]["items"][0]["item_id"]

    # Auto-FIFO picked V1 (oldest). Manually reassign to V2:
    assign = authed_client.put(
        f"/api/wholesale/receivings/items/{item_id}/allocation",
        json={"voucher_id": v2["voucher_id"]},
    )
    assert assign.status_code == 200

    v1_sum = authed_client.get(f"/api/wholesale/supplier-vouchers/{v1['voucher_id']}/receiving-summary").json()
    v2_sum = authed_client.get(f"/api/wholesale/supplier-vouchers/{v2['voucher_id']}/receiving-summary").json()
    assert v1_sum["total_received_pairs"] == 0
    assert v2_sum["total_received_pairs"] == 12
    assert v2_sum["lines"][0]["sources"][0]["is_manual"] is True

    # Reset back to Auto-FIFO: V1 receives it again
    reset = authed_client.put(
        f"/api/wholesale/receivings/items/{item_id}/allocation",
        json={"voucher_id": None},
    )
    assert reset.status_code == 200
    v1_sum_after = authed_client.get(f"/api/wholesale/supplier-vouchers/{v1['voucher_id']}/receiving-summary").json()
    assert v1_sum_after["total_received_pairs"] == 12


def test_partial_allocation_correction_preserves_other_allocations(
    authed_client: TestClient, db_session: Session
) -> None:
    _seed_wholesale(db_session)
    v1 = _create_voucher(
        authed_client,
        supplier_name="Supplier Alpha",
        voucher_date="2026-11-01",
        receiving_gate="Gate A",
        qty_sets=2,
        color_breakdown="black2s",
    )
    v2 = _create_voucher(
        authed_client,
        supplier_name="Supplier Alpha",
        voucher_date="2026-11-10",
        receiving_gate="Gate A",
        qty_sets=2,
        color_breakdown="black2s",
    )

    rec = authed_client.post(
        "/api/wholesale/receivings",
        json={
            "gate": "Gate A",
            "received_on": "2026-11-11",
            "total_packages": 1,
            "total_quantity_pairs": 0,
            "total_unit": "set",
        },
    ).json()
    pkg_id = rec["packages"][0]["package_id"]
    upd = authed_client.put(
        f"/api/wholesale/receivings/{rec['receiving_id']}/packages/batch",
        json={
            "packages": [
                {
                    "package_id": pkg_id,
                    "opened": True,
                    "received_on": "2026-11-11",
                    "note": "",
                    "items": [
                        {
                            "stock_code": "A1001",
                            "description": "Classic Sandal",
                            "product_group": "man",
                            "inventory_groups": ["man"],
                            "color_breakdown": "black3s",
                            "quantity": 3,
                            "unit": "set",
                            "unit_conversions": {"pair": 1, "set": 6, "dozen": 12},
                        }
                    ],
                }
            ]
        },
    ).json()
    item_id = upd["packages"][0]["items"][0]["item_id"]

    summary = authed_client.get(f"/api/wholesale/supplier-vouchers/{v1['voucher_id']}/receiving-summary").json()
    source = summary["lines"][0]["sources"][0]
    url = f"/api/wholesale/receivings/items/{item_id}/allocation-corrections"
    payload = {"source_allocation_id": source["allocation_id"], "target_voucher_id": v2["voucher_id"], "colors": {"black": 6}, "reason": "Supplier confirmed the voucher"}
    bad = authed_client.post(url, json={**payload, "colors": {"black": 99}})
    assert bad.status_code == 409
    result = authed_client.post(url, json=payload)
    assert result.status_code == 200, result.text
    a = authed_client.get(f"/api/wholesale/supplier-vouchers/{v1['voucher_id']}/receiving-summary").json()
    b = authed_client.get(f"/api/wholesale/supplier-vouchers/{v2['voucher_id']}/receiving-summary").json()
    assert a["total_received_pairs"] == 6
    assert b["total_received_pairs"] == 12
    assert all(source["is_manual"] for source in b["lines"][0]["sources"])
    audit = db_session.query(WholesaleAuditLog).filter_by(action="correct_allocation").one()
    assert audit.payload["reason"] == "Supplier confirmed the voucher"
    assert audit.payload["source_voucher_id"] == v1["voucher_id"]
    assert audit.payload["colors_pairs"] == {"black": 6}
    migration = runpy.run_path(str(Path(__file__).resolve().parents[1] / "alembic/versions/20261129_receiving_color_allocation.py"))
    migration["upgrade"].__globals__["op"] = SimpleNamespace(get_bind=lambda: db_session.connection())
    migration["upgrade"]()
    db_session.expire_all()
    assert authed_client.get(f"/api/wholesale/supplier-vouchers/{v1['voucher_id']}/receiving-summary").json()["total_received_pairs"] == 6
    assert authed_client.get(f"/api/wholesale/supplier-vouchers/{v2['voucher_id']}/receiving-summary").json()["total_received_pairs"] == 12


def test_assign_unallocated_colors_without_moving_existing_allocations(
    authed_client: TestClient, db_session: Session
) -> None:
    _seed_wholesale(db_session)
    v1 = _create_voucher(
        authed_client,
        supplier_name="Supplier Alpha",
        voucher_date="2026-11-01",
        receiving_gate="Gate A",
        qty_sets=2,
        color_breakdown="black2s",
    )
    v2 = _create_voucher(
        authed_client,
        supplier_name="Supplier Alpha",
        voucher_date="2026-11-10",
        receiving_gate="Gate A",
        qty_sets=2,
        color_breakdown="black2s",
    )

    rec = authed_client.post(
        "/api/wholesale/receivings",
        json={
            "gate": "Gate A",
            "received_on": "2026-11-11",
            "total_packages": 1,
            "total_quantity_pairs": 0,
            "total_unit": "set",
        },
    ).json()
    pkg_id = rec["packages"][0]["package_id"]
    upd = authed_client.put(
        f"/api/wholesale/receivings/{rec['receiving_id']}/packages/batch",
        json={
            "packages": [
                {
                    "package_id": pkg_id,
                    "opened": True,
                    "received_on": "2026-11-11",
                    "note": "",
                    "items": [
                        {
                            "stock_code": "A1001",
                            "description": "Classic Sandal",
                            "product_group": "man",
                            "inventory_groups": ["man"],
                            "color_breakdown": "black5s",
                            "quantity": 5,
                            "unit": "set",
                            "unit_conversions": {"pair": 1, "set": 6, "dozen": 12},
                        }
                    ],
                }
            ]
        },
    ).json()
    item_id = upd["packages"][0]["items"][0]["item_id"]

    url = f"/api/wholesale/receivings/items/{item_id}/allocation-corrections"
    payload = {"source_allocation_id": None, "target_voucher_id": v2["voucher_id"], "colors": {"black": 3}, "reason": "Confirmed extra stock"}
    assert authed_client.post(url, json={**payload, "reason": "  "}).status_code == 422
    result = authed_client.post(url, json=payload)
    assert result.status_code == 200, result.text
    a = authed_client.get(f"/api/wholesale/supplier-vouchers/{v1['voucher_id']}/receiving-summary").json()
    b = authed_client.get(f"/api/wholesale/supplier-vouchers/{v2['voucher_id']}/receiving-summary").json()
    assert a["total_received_pairs"] == 12
    assert b["total_received_pairs"] == 15
    products = authed_client.get("/api/wholesale/receivings/product-list", params={"gate": "Gate A"}).json()
    assert products[0]["unmatched_pairs"] == 3


def test_daily_receiving_endpoint_idempotent(
    authed_client: TestClient, db_session: Session
) -> None:
    _seed_wholesale(db_session)

    first = authed_client.post(
        "/api/wholesale/receivings/daily",
        json={"gate": "North City Gate", "received_on": "2026-11-28", "total_packages": 1},
    )
    assert first.status_code == 200, first.text
    first_data = first.json()
    assert len(first_data["packages"]) == 1

    second = authed_client.post(
        "/api/wholesale/receivings/daily",
        json={"gate": "north city gate", "received_on": "2026-11-28", "total_packages": 3},
    )
    assert second.status_code == 200, second.text
    second_data = second.json()
    assert second_data["receiving_id"] == first_data["receiving_id"]
    assert [p["package_no"] for p in second_data["packages"]] == [1, 2, 3]


def test_pending_needs_endpoint_returns_remaining_products(
    authed_client: TestClient, db_session: Session
) -> None:
    _seed_wholesale(db_session)
    _create_voucher(
        authed_client,
        supplier_name="Supplier Alpha",
        voucher_date="2026-11-20",
        receiving_gate="Gate A",
        qty_sets=3,
        color_breakdown="black3s",
    )

    daily = authed_client.post(
        "/api/wholesale/receivings/daily",
        json={"gate": "Gate A", "received_on": "2026-11-28", "total_packages": 1},
    ).json()
    pkg_id = daily["packages"][0]["package_id"]
    authed_client.put(
        f"/api/wholesale/receivings/{daily['receiving_id']}/packages/batch",
        json={
            "packages": [
                {
                    "package_id": pkg_id,
                    "opened": True,
                    "received_on": "2026-11-28",
                    "note": "",
                    "items": [
                        {
                            "stock_code": "A1001",
                            "description": "Classic Sandal",
                            "product_group": "man",
                            "inventory_groups": ["man"],
                            "color_breakdown": "black1s",
                            "quantity": 1,
                            "unit": "set",
                            "unit_conversions": {"pair": 1, "set": 6, "dozen": 12},
                        }
                    ],
                }
            ]
        },
    )

    needs_resp = authed_client.get("/api/wholesale/receivings/pending-needs?gate=Gate+A")
    assert needs_resp.status_code == 200, needs_resp.text
    needs = needs_resp.json()
    assert needs["product_count"] == 1
    assert needs["total_remaining_pairs"] == 12
    assert needs["products"][0]["stock_code"] == "A1001"
    assert needs["products"][0]["remaining_pairs"] == 12
    assert needs["products"][0]["remaining_colors"] == {"black": 12}


def test_automatic_allocation_matches_each_color_and_keeps_excess_unallocated(
    authed_client: TestClient, db_session: Session
) -> None:
    _seed_wholesale(db_session)
    first = _create_voucher(authed_client, supplier_name="Supplier Alpha", voucher_date="2026-11-01", receiving_gate="Gate A", qty_sets=2, color_breakdown="black1s,blue1s")
    second = _create_voucher(authed_client, supplier_name="Supplier Alpha", voucher_date="2026-11-02", receiving_gate="Gate A", qty_sets=2, color_breakdown="black1s,blue1s")

    def receive(breakdown: str, day: str) -> dict:
        response = authed_client.post("/api/wholesale/receivings", json={"gate": "Gate A", "received_on": day, "supplier_name": "Supplier Alpha", "total_packages": 1, "total_quantity_pairs": 0, "total_unit": "set"})
        assert response.status_code == 201, response.text
        rec = response.json()
        response = authed_client.put(f"/api/wholesale/receivings/{rec['receiving_id']}/packages/batch", json={"packages": [{"package_id": rec["packages"][0]["package_id"], "opened": True, "received_on": day, "note": "", "items": [{"stock_code": "A1001", "description": "Classic Sandal", "product_group": "man", "inventory_groups": ["man"], "color_breakdown": breakdown, "quantity": 4 if breakdown == "black3s,red1s" else 2, "unit": "set", "unit_conversions": {"pair": 1, "set": 6, "dozen": 12}}]}]})
        assert response.status_code == 200, response.text
        return response.json()

    receive("black3s,red1s", "2026-11-11")
    # Simulate an old wrong-color allocation, then run the upgrade's data repair.
    wrong = db_session.query(ReceivingVoucherAllocation).filter_by(voucher_id=first["voucher_id"]).one()
    wrong.color_breakdown = "red1s"
    db_session.flush()
    migration = runpy.run_path(str(Path(__file__).resolve().parents[1] / "alembic/versions/20261129_receiving_color_allocation.py"))
    migration["upgrade"].__globals__["op"] = SimpleNamespace(get_bind=lambda: db_session.connection())
    migration["upgrade"]()
    db_session.expire_all()
    for voucher in (first, second):
        summary = authed_client.get(f"/api/wholesale/supplier-vouchers/{voucher['voucher_id']}/receiving-summary").json()
        assert summary["total_received_pairs"] == 6
        assert summary["lines"][0]["received_color_breakdown"] == "black1s"
    products = authed_client.get("/api/wholesale/receivings/product-list?gate=Gate+A").json()
    assert products[0]["unmatched_pairs"] == 12  # one extra black set and one unrequested red set
    pending = authed_client.get("/api/wholesale/receivings/pending-needs?gate=Gate+A").json()
    assert pending["products"][0]["remaining_colors"] == {"blue": 12}

    receive("blue2s", "2026-11-12")
    for voucher in (first, second):
        summary = authed_client.get(f"/api/wholesale/supplier-vouchers/{voucher['voucher_id']}/receiving-summary").json()
        assert summary["total_received_pairs"] == 12
        assert set(summary["lines"][0]["received_color_breakdown"].split(",")) == {"black1s", "blue1s"}
    products = authed_client.get("/api/wholesale/receivings/product-list?gate=Gate+A").json()
    assert products[0]["unmatched_pairs"] == 12


def test_voucher_linked_receiving_matches_only_ordered_colors_after_migration(
    authed_client: TestClient, db_session: Session
) -> None:
    from app.wholesale.models.entities import Receiving

    _seed_wholesale(db_session)
    voucher = _create_voucher(authed_client, supplier_name="Supplier Alpha", voucher_date="2026-11-01", receiving_gate="Gate A", qty_sets=2, color_breakdown="black1s,blue1s")
    response = authed_client.post("/api/wholesale/receivings", json={"gate": "Gate A", "received_on": "2026-11-11", "total_packages": 1, "total_quantity_pairs": 0, "total_unit": "set"})
    assert response.status_code == 201, response.text
    rec = response.json()
    response = authed_client.put(f"/api/wholesale/receivings/{rec['receiving_id']}/packages/batch", json={"packages": [{"package_id": rec["packages"][0]["package_id"], "opened": True, "received_on": "2026-11-11", "items": [{"stock_code": "A1001", "description": "Classic Sandal", "product_group": "man", "color_breakdown": "black3s", "quantity": 3, "unit": "set"}]}]})
    assert response.status_code == 200, response.text
    receiving = db_session.query(Receiving).filter_by(id=rec["receiving_id"]).one()
    receiving.voucher_no = voucher["voucher_no"]
    allocation = db_session.query(ReceivingVoucherAllocation).filter_by(voucher_id=voucher["voucher_id"]).one()
    allocation.color_breakdown = "black3s"
    allocation.quantity_pairs = 18
    db_session.flush()
    migration = runpy.run_path(str(Path(__file__).resolve().parents[1] / "alembic/versions/20261129_receiving_linked_colors.py"))
    migration["upgrade"].__globals__["op"] = SimpleNamespace(get_bind=lambda: db_session.connection())
    migration["upgrade"]()
    db_session.expire_all()
    summary = authed_client.get(f"/api/wholesale/supplier-vouchers/{voucher['voucher_id']}/receiving-summary").json()
    assert summary["total_received_pairs"] == 6
    assert summary["lines"][0]["received_color_breakdown"] == "black1s"
    products = authed_client.get("/api/wholesale/receivings/product-list?gate=Gate+A").json()
    assert products[0]["total_received_pairs"] == 18
    assert products[0]["unmatched_pairs"] == 12


def test_linked_receiving_prefers_its_voucher_then_other_vouchers_at_same_gate(
    authed_client: TestClient, db_session: Session
) -> None:
    from app.wholesale.models.entities import Receiving
    from app.wholesale.services.receiving_allocations import reconcile_receiving_allocations

    _seed_wholesale(db_session)
    other_gate = _create_voucher(authed_client, supplier_name="Supplier Alpha", voucher_date="2026-11-01", receiving_gate="Gate B", qty_sets=1, color_breakdown="black1s")
    same_gate = _create_voucher(authed_client, supplier_name="Supplier Alpha", voucher_date="2026-11-02", receiving_gate="Gate A", qty_sets=1, color_breakdown="black1s")
    linked = _create_voucher(authed_client, supplier_name="Supplier Alpha", voucher_date="2026-11-03", receiving_gate="Gate A", qty_sets=1, color_breakdown="black1s")
    response = authed_client.post("/api/wholesale/receivings", json={"gate": "Gate A", "received_on": "2026-11-11", "total_packages": 1, "total_quantity_pairs": 0, "total_unit": "set"})
    assert response.status_code == 201, response.text
    rec = response.json()
    receiving = db_session.query(Receiving).filter_by(id=rec["receiving_id"]).one()
    receiving.voucher_no = linked["voucher_no"]
    db_session.commit()
    response = authed_client.put(f"/api/wholesale/receivings/{rec['receiving_id']}/packages/batch", json={"packages": [{"package_id": rec["packages"][0]["package_id"], "opened": True, "received_on": "2026-11-11", "items": [{"stock_code": "A1001", "description": "Classic Sandal", "product_group": "man", "color_breakdown": "black3s", "quantity": 3, "unit": "set"}]}]})
    assert response.status_code == 200, response.text
    allocations = {a["voucher_no"]: a["quantity_pairs"] for a in response.json()["packages"][0]["items"][0]["allocations"]}
    assert allocations == {linked["voucher_no"]: 6, same_gate["voucher_no"]: 6}
    assert other_gate["voucher_no"] not in allocations
    products = authed_client.get("/api/wholesale/receivings/product-list?gate=Gate+A").json()
    assert products[0]["unmatched_pairs"] == 6

    # An explicit voucher from a different gate is not an exception to the rule.
    receiving.voucher_no = other_gate["voucher_no"]
    db_session.flush()
    reconcile_receiving_allocations(db_session, receiving.branch_id, {"A1001"})
    db_session.commit()
    summary = authed_client.get(f"/api/wholesale/supplier-vouchers/{other_gate['voucher_id']}/receiving-summary").json()
    assert summary["total_received_pairs"] == 0

    item = response.json()["packages"][0]["items"][0]
    eligible_url = f"/api/wholesale/receivings/items/{item['item_id']}/eligible-vouchers"
    eligible = authed_client.get(eligible_url)
    assert eligible.status_code == 200
    assert set(eligible.json()["voucher_ids"]) == {linked["voucher_id"], same_gate["voucher_id"]}
    correction_url = f"/api/wholesale/receivings/items/{item['item_id']}/allocation-corrections"
    cross_gate = authed_client.post(correction_url, json={"source_allocation_id": None, "target_voucher_id": other_gate["voucher_id"], "colors": {"black": 6}, "reason": "Check gate"})
    assert cross_gate.status_code == 422
    legacy_cross_gate = authed_client.put(f"/api/wholesale/receivings/items/{item['item_id']}/allocation", json={"voucher_id": other_gate["voucher_id"]})
    assert legacy_cross_gate.status_code == 422
    assert authed_client.get(f"/api/wholesale/supplier-vouchers/{linked['voucher_id']}/receiving-summary").json()["total_received_pairs"] == 6
    same_gate_result = authed_client.post(correction_url, json={"source_allocation_id": None, "target_voucher_id": same_gate["voucher_id"], "colors": {"black": 6}, "reason": "Supplier confirmed"})
    assert same_gate_result.status_code == 200, same_gate_result.text

    # A gate on the voucher's shipment route counts as a matching gate.
    shipment = authed_client.post("/api/wholesale/shipments", json={"voucher_no": other_gate["voucher_no"], "supplier_name": "Supplier Alpha", "carrier_name": "Carrier", "sent_on": "2026-11-10", "total_packages": 1, "total_quantity_pairs": 6, "stops": [{"key": "gate-a", "stop_name": "Gate A", "is_gate": True, "arrived_packages": 1}]})
    assert shipment.status_code == 201, shipment.text
    assert other_gate["voucher_id"] in authed_client.get(eligible_url).json()["voucher_ids"]


def test_correct_allocation_accepts_any_same_gate_voucher_even_without_product(
    authed_client: TestClient, db_session: Session
) -> None:
    _seed_wholesale(db_session)
    db_session.add(
        WholesaleProduct(
            stock_code="B2002",
            description="Slipper",
            product_group=ProductGroup.MAN,
            product_groups=["man"],
            default_unit=WholesaleUnit.SET,
            default_unit_conversions={"pair": 1, "set": 6, "dozen": 12},
            active=True,
        )
    )
    db_session.commit()
    with_product = _create_voucher(
        authed_client,
        supplier_name="Supplier Alpha",
        voucher_date="2026-11-01",
        receiving_gate="Gate A",
        qty_sets=1,
        color_breakdown="black1s",
    )
    without_product = authed_client.post(
        "/api/wholesale/supplier-vouchers",
        json={
            "supplier_name": "Supplier Beta",
            "voucher_date": "2026-11-02",
            "receiving_gate": "Gate A",
            "lines": [
                {
                    "stock_code": "B2002",
                    "description": "Slipper",
                    "product_group": "man",
                    "inventory_groups": ["man"],
                    "color_breakdown": "black1s",
                    "quantity": 1,
                    "unit": "set",
                    "unit_conversions": {"pair": 1, "set": 6, "dozen": 12},
                    "buying_price": 1000,
                    "currency_code": "MMK",
                }
            ],
        },
    ).json()
    other_gate = authed_client.post(
        "/api/wholesale/supplier-vouchers",
        json={
            "supplier_name": "Supplier Beta",
            "voucher_date": "2026-11-03",
            "receiving_gate": "Gate B",
            "lines": [
                {
                    "stock_code": "B2002",
                    "description": "Slipper",
                    "product_group": "man",
                    "inventory_groups": ["man"],
                    "color_breakdown": "black1s",
                    "quantity": 1,
                    "unit": "set",
                    "unit_conversions": {"pair": 1, "set": 6, "dozen": 12},
                    "buying_price": 1000,
                    "currency_code": "MMK",
                }
            ],
        },
    ).json()
    rec = authed_client.post(
        "/api/wholesale/receivings",
        json={
            "gate": "Gate A",
            "received_on": "2026-11-11",
            "total_packages": 1,
            "total_quantity_pairs": 0,
            "total_unit": "set",
        },
    ).json()
    pkg_id = rec["packages"][0]["package_id"]
    upd = authed_client.put(
        f"/api/wholesale/receivings/{rec['receiving_id']}/packages/batch",
        json={
            "packages": [
                {
                    "package_id": pkg_id,
                    "opened": True,
                    "received_on": "2026-11-11",
                    "items": [
                        {
                            "stock_code": "A1001",
                            "description": "Classic Sandal",
                            "product_group": "man",
                            "color_breakdown": "black2s",
                            "quantity": 2,
                            "unit": "set",
                            "unit_conversions": {"pair": 1, "set": 6, "dozen": 12},
                        }
                    ],
                }
            ]
        },
    ).json()
    item_id = upd["packages"][0]["items"][0]["item_id"]

    eligible = authed_client.get(
        f"/api/wholesale/receivings/items/{item_id}/eligible-vouchers"
    )
    assert eligible.status_code == 200
    eligible_ids = set(eligible.json()["voucher_ids"])
    assert with_product["voucher_id"] in eligible_ids
    assert without_product["voucher_id"] in eligible_ids
    assert other_gate["voucher_id"] not in eligible_ids

    moved = authed_client.post(
        f"/api/wholesale/receivings/items/{item_id}/allocation-corrections",
        json={
            "source_allocation_id": None,
            "target_voucher_id": without_product["voucher_id"],
            "colors": {"black": 6},
            "reason": "Moved to another voucher at same gate",
        },
    )
    assert moved.status_code == 200, moved.text
    dest_summary = authed_client.get(
        f"/api/wholesale/supplier-vouchers/{without_product['voucher_id']}/receiving-summary"
    ).json()
    assert dest_summary["total_received_pairs"] == 6
    assert dest_summary["extra_items"][0]["stock_code"] == "A1001"

