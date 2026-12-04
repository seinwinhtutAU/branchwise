from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.models.branch import Branch
from app.models.user import User, UserRole
from app.wholesale.models.master_data import WholesaleProduct


def _user(db: Session, role: UserRole, branch_id: str | None) -> None:
    db.add(User(id="test-user-id", name="Tester", email="tester@example.com", role=role, branch_id=branch_id))
    db.commit()


def _branch(db: Session) -> Branch:
    branch = Branch(name="Wholesale", phone_number="0", address="Here")
    db.add(branch)
    db.commit()
    return branch


def _payload() -> dict:
    return {"supplier_name": "Goody Factory", "voucher_date": "2026-09-12", "carrier_name": "Apex Logistics", "total_packages": 2,
            "lines": [{"stock_code": "A1001", "description": "Sandal", "product_group": "man", "color_breakdown": "black2s", "unit": "set", "buying_price": 18000}]}


def test_supplier_voucher_persists_lines_and_capped_payments(authed_client: TestClient, db_session: Session) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)
    created = authed_client.post("/api/wholesale/supplier-vouchers", json=_payload())
    assert created.status_code == 201
    voucher = created.json()
    assert voucher["voucher_no"].startswith("VCH-")
    assert voucher["total_quantity_pairs"] == 12
    assert voucher["balance_due"] == 216000

    payment = authed_client.post(f"/api/wholesale/supplier-vouchers/{voucher['voucher_id']}/payments", json={"paid_on": "2026-09-12", "amount": 20000, "note": "Advance"})
    assert payment.status_code == 201
    too_much = authed_client.post(f"/api/wholesale/supplier-vouchers/{voucher['voucher_id']}/payments", json={"paid_on": "2026-09-12", "amount": 196001, "note": "Too much"})
    assert too_much.status_code == 422

    reread = authed_client.get("/api/wholesale/supplier-vouchers")
    assert reread.status_code == 200
    assert reread.json()[0]["paid_amount"] == 20000


def test_supplier_voucher_keeps_its_typed_alias_as_the_display_code(
    authed_client: TestClient, db_session: Session
) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)
    product = authed_client.post(
        "/api/wholesale/products",
        json={
            "stock_code": "MAIN-1001",
            "stock_aliases": ["T1001", "TA1001"],
            "description": "Sandal",
            "product_group": "man",
        },
    )
    assert product.status_code == 201

    payload = _payload()
    payload["lines"][0]["stock_code"] = "TA1001"
    created = authed_client.post("/api/wholesale/supplier-vouchers", json=payload)
    assert created.status_code == 201
    line = created.json()["lines"][0]
    assert line["stock_code"] == "MAIN-1001"
    assert line["display_stock_code"] == "TA1001"

    # Test explicit display_stock_code with canonical stock_code
    voucher_id = created.json()["voucher_id"]
    payload["lines"][0]["stock_code"] = "MAIN-1001"
    payload["lines"][0]["display_stock_code"] = "T1001"
    updated = authed_client.put(f"/api/wholesale/supplier-vouchers/{voucher_id}", json=payload)
    assert updated.status_code == 200
    line2 = updated.json()["lines"][0]
    assert line2["stock_code"] == "MAIN-1001"
    assert line2["display_stock_code"] == "T1001"


def test_settled_voucher_payment_is_capped_by_total_not_lifecycle(
    authed_client: TestClient, db_session: Session
) -> None:
    """A completed voucher reaches the normal payment cap instead of a status guard."""
    from datetime import date

    from app.wholesale.models.entities import (
        Receiving,
        ReceivingItem,
        ReceivingPackage,
        Shipment,
        ShipmentStop,
    )

    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)
    voucher = authed_client.post("/api/wholesale/supplier-vouchers", json=_payload()).json()
    shipment = Shipment(
        branch_id=branch.id,
        shipment_no="SHP-260912-0099",
        voucher_no=voucher["voucher_no"],
        supplier_name=voucher["supplier_name"],
        carrier_name=voucher["carrier_name"],
        sent_on=date(2026, 9, 12),
        total_packages=2,
        total_quantity_pairs=12,
        total_unit="pair",
        packages_sent_by_cargo=2,
        stops=[ShipmentStop(leg_order=1, stop_name="Metro City", carrier_name="", packages_received=2, is_gate=True)],
    )
    db_session.add(shipment)
    db_session.flush()
    receiving = Receiving(
        branch_id=branch.id,
        receiving_no="RCV-260912-0099",
        shipment_id=shipment.id,
        stop_id=shipment.stops[0].id,
        shipment_no=shipment.shipment_no,
        received_on=date(2026, 9, 12),
        gate="Metro City",
        supplier_name=voucher["supplier_name"],
        voucher_no=voucher["voucher_no"],
    )
    db_session.add(receiving)
    db_session.flush()
    package = ReceivingPackage(receiving_id=receiving.id, package_no=1, opened=True)
    db_session.add(package)
    db_session.flush()
    db_session.add(ReceivingItem(package_id=package.id, stock_code="A1001", color_breakdown="black2s", quantity_pairs=12))
    db_session.commit()

    base = f"/api/wholesale/supplier-vouchers/{voucher['voucher_id']}/payments"
    assert authed_client.post(base, json={"paid_on": "2026-09-12", "amount": 216000}).status_code == 201
    settled = authed_client.get("/api/wholesale/supplier-vouchers").json()[0]
    assert settled["status"] == "settled"
    assert "add_payment" in settled["allowed_actions"]

    too_much = authed_client.post(base, json={"paid_on": "2026-09-12", "amount": 1})
    assert too_much.status_code == 422
    assert too_much.json()["detail"] == "Payment cannot exceed the voucher balance"


def test_retail_account_cannot_read_supplier_vouchers(authed_client: TestClient, db_session: Session) -> None:
    _user(db_session, UserRole.RETAIL, _branch(db_session).id)
    assert authed_client.get("/api/wholesale/supplier-vouchers").status_code == 403


def test_voucher_line_in_mmk_stores_no_original_amount_or_rate(authed_client: TestClient, db_session: Session) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)
    created = authed_client.post("/api/wholesale/supplier-vouchers", json=_payload())
    line = created.json()["lines"][0]
    assert line["currency_code"] == "MMK"
    assert line["buying_price"] == 18000
    assert line["original_buying_price"] is None
    assert line["exchange_rate"] is None


def test_voucher_line_in_foreign_currency_computes_kyat_buying_price(
    authed_client: TestClient, db_session: Session
) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)

    payload = _payload()
    payload["lines"][0] |= {
        "currency_code": "thb",
        "buying_price": None,
        "original_buying_price": 500,
        "exchange_rate": 120,
    }
    created = authed_client.post("/api/wholesale/supplier-vouchers", json=payload)
    assert created.status_code == 201
    line = created.json()["lines"][0]
    assert line["currency_code"] == "THB"
    assert line["buying_price"] == 60000
    assert line["original_buying_price"] == 500
    assert line["exchange_rate"] == 120


def test_voucher_line_foreign_currency_requires_original_amount_and_rate(
    authed_client: TestClient, db_session: Session
) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)

    payload = _payload()
    payload["lines"][0] |= {"currency_code": "THB"}
    response = authed_client.post("/api/wholesale/supplier-vouchers", json=payload)
    assert response.status_code == 422


def test_new_stock_code_on_a_voucher_line_creates_a_master_data_product(
    authed_client: TestClient, db_session: Session
) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)
    assert db_session.query(WholesaleProduct).count() == 0

    created = authed_client.post("/api/wholesale/supplier-vouchers", json=_payload())
    assert created.status_code == 201

    product = db_session.query(WholesaleProduct).filter(WholesaleProduct.stock_code == "A1001").first()
    assert product is not None
    assert product.description == "Sandal"


def test_voucher_version_id_and_allowed_actions(authed_client: TestClient, db_session: Session) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)
    created = authed_client.post("/api/wholesale/supplier-vouchers", json=_payload())
    assert created.status_code == 201
    voucher = created.json()
    assert voucher["version_id"] == 1
    assert voucher["status"] == "draft"
    assert "edit" in voucher["allowed_actions"]
    assert "add_payment" in voucher["allowed_actions"]
    assert "delete" in voucher["allowed_actions"]

    # Update voucher bumps version_id
    updated = authed_client.put(f"/api/wholesale/supplier-vouchers/{voucher['voucher_id']}", json=_payload())
    assert updated.status_code == 200
    assert updated.json()["version_id"] == 2

    # Add payment bumps version_id
    payment = authed_client.post(f"/api/wholesale/supplier-vouchers/{voucher['voucher_id']}/payments", json={"paid_on": "2026-09-12", "amount": 10000, "note": "Advance"})
    assert payment.status_code == 201
    v_after_payment = authed_client.get(f"/api/wholesale/supplier-vouchers").json()[0]
    assert v_after_payment["version_id"] == 3


def test_voucher_quantity_correction_does_not_create_issue(
    authed_client: TestClient, db_session: Session
) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)
    voucher = authed_client.post("/api/wholesale/supplier-vouchers", json=_payload()).json()
    corrected = _payload()
    corrected["lines"][0]["color_breakdown"] = "black1s"

    assert (
        authed_client.put(
            f"/api/wholesale/supplier-vouchers/{voucher['voucher_id']}", json=corrected
        ).status_code
        == 200
    )
    records = authed_client.get(
        "/api/wholesale/write-offs", params={"search": voucher["voucher_no"]}
    ).json()
    assert len(records) == 0


def test_voucher_delete_guard_blocked_with_payments(authed_client: TestClient, db_session: Session) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)
    created = authed_client.post("/api/wholesale/supplier-vouchers", json=_payload())
    v_id = created.json()["voucher_id"]

    # Add payment
    payment = authed_client.post(f"/api/wholesale/supplier-vouchers/{v_id}/payments", json={"paid_on": "2026-09-12", "amount": 5000, "note": "Part"}).json()

    # Attempt delete -> 409 Conflict
    del_res = authed_client.delete(f"/api/wholesale/supplier-vouchers/{v_id}")
    assert del_res.status_code == 409
    assert "recorded payments" in del_res.json()["detail"]

    # Remove payment
    rem_res = authed_client.delete(f"/api/wholesale/supplier-vouchers/{v_id}/payments/{payment['payment_id']}")
    assert rem_res.status_code == 204

    # Now delete succeeds
    del_res2 = authed_client.delete(f"/api/wholesale/supplier-vouchers/{v_id}")
    assert del_res2.status_code == 204


def test_voucher_delete_guard_blocked_with_shipments(authed_client: TestClient, db_session: Session) -> None:
    from datetime import date
    from app.wholesale.models.entities import Shipment, ShipmentStop
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)
    created = authed_client.post("/api/wholesale/supplier-vouchers", json=_payload())
    v_data = created.json()

    # Add a shipment pointing to this voucher_no
    shipment = Shipment(
        branch_id=branch.id,
        shipment_no="SHP-260912-0001",
        voucher_no=v_data["voucher_no"],
        supplier_name=v_data["supplier_name"],
        carrier_name=v_data["carrier_name"],
        sent_on=date(2026, 9, 12),
        total_packages=2,
        total_quantity_pairs=12,
        total_unit="pair",
        packages_sent_by_cargo=2,
        stops=[ShipmentStop(leg_order=1, stop_name="Metro City", carrier_name="", packages_received=0, is_gate=True)],
    )
    db_session.add(shipment)
    db_session.commit()

    # Attempt delete -> 409 Conflict
    del_res = authed_client.delete(f"/api/wholesale/supplier-vouchers/{v_data['voucher_id']}")
    assert del_res.status_code == 409
    assert "recorded shipments" in del_res.json()["detail"]


def test_voucher_line_quantity_reduction_guard(authed_client: TestClient, db_session: Session) -> None:
    from datetime import date
    from app.wholesale.models.entities import Receiving, ReceivingPackage, ReceivingItem, Shipment, ShipmentStop
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)
    created = authed_client.post("/api/wholesale/supplier-vouchers", json=_payload())
    v_data = created.json()

    # Need a shipment first because Receiving requires shipment_id FK
    shipment = Shipment(
        branch_id=branch.id,
        shipment_no="SHP-260912-0002",
        voucher_no=v_data["voucher_no"],
        supplier_name=v_data["supplier_name"],
        carrier_name=v_data["carrier_name"],
        sent_on=date(2026, 9, 12),
        total_packages=2,
        total_quantity_pairs=12,
        total_unit="pair",
        packages_sent_by_cargo=2,
        stops=[ShipmentStop(leg_order=1, stop_name="Metro City", carrier_name="", packages_received=0, is_gate=True)],
    )
    db_session.add(shipment)
    db_session.flush()

    # Create a receiving with 6 pairs opened for A1001
    rcv = Receiving(
        branch_id=branch.id,
        receiving_no="RCV-260912-0001",
        shipment_id=shipment.id, stop_id=shipment.stops[-1].id,
        shipment_no=shipment.shipment_no,
        received_on=date(2026, 9, 12),
        gate="Gate 1",
        supplier_name="Goody Factory",
        voucher_no=v_data["voucher_no"],
    )
    db_session.add(rcv)
    db_session.flush()
    pkg = ReceivingPackage(receiving_id=rcv.id, package_no=1, opened=True)
    db_session.add(pkg)
    db_session.flush()
    item = ReceivingItem(package_id=pkg.id, stock_code="A1001", color_breakdown="black1s", quantity_pairs=6)
    db_session.add(item)
    db_session.commit()

    # Trying to reduce A1001 quantity to 4 pairs (< 6 received) should fail with 422
    payload = _payload()
    payload["lines"][0]["color_breakdown"] = "black4p"
    payload["lines"][0]["unit"] = "pair"
    res = authed_client.put(f"/api/wholesale/supplier-vouchers/{v_data['voucher_id']}", json=payload)
    assert res.status_code == 422
    assert "below already received quantity" in res.json()["detail"]


def test_voucher_audit_log_recorded(authed_client: TestClient, db_session: Session) -> None:
    from app.wholesale.models.entities import WholesaleAuditLog
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)

    # 1. Create
    created = authed_client.post("/api/wholesale/supplier-vouchers", json=_payload())
    v_id = created.json()["voucher_id"]

    logs = db_session.query(WholesaleAuditLog).filter(WholesaleAuditLog.entity_id == v_id).all()
    assert len(logs) == 1
    assert logs[0].action == "create"
    assert logs[0].entity_type == "voucher"

    # 2. Edit
    authed_client.put(f"/api/wholesale/supplier-vouchers/{v_id}", json=_payload())
    logs = db_session.query(WholesaleAuditLog).filter(WholesaleAuditLog.entity_id == v_id).order_by(WholesaleAuditLog.created_at.asc()).all()
    assert len(logs) == 2
    assert logs[1].action == "edit"

    # 3. Add payment
    payment = authed_client.post(f"/api/wholesale/supplier-vouchers/{v_id}/payments", json={"paid_on": "2026-09-12", "amount": 5000, "note": "Part"}).json()
    logs = db_session.query(WholesaleAuditLog).filter(WholesaleAuditLog.entity_id == v_id).order_by(WholesaleAuditLog.created_at.asc()).all()
    assert len(logs) == 3
    assert logs[2].action == "add_payment"

    # 4. Delete payment
    authed_client.delete(f"/api/wholesale/supplier-vouchers/{v_id}/payments/{payment['payment_id']}")
    logs = db_session.query(WholesaleAuditLog).filter(WholesaleAuditLog.entity_id == v_id).order_by(WholesaleAuditLog.created_at.asc()).all()
    assert len(logs) == 4
    assert logs[3].action == "delete_payment"

    # 5. Delete voucher
    authed_client.delete(f"/api/wholesale/supplier-vouchers/{v_id}")
    logs = db_session.query(WholesaleAuditLog).filter(WholesaleAuditLog.entity_id == v_id).order_by(WholesaleAuditLog.created_at.asc()).all()
    assert len(logs) == 5
    assert logs[4].action == "delete"



def test_supplier_voucher_payment_can_be_edited_within_the_balance(authed_client: TestClient, db_session: Session) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)
    voucher = authed_client.post("/api/wholesale/supplier-vouchers", json=_payload()).json()
    base = f"/api/wholesale/supplier-vouchers/{voucher['voucher_id']}/payments"
    payment = authed_client.post(base, json={"paid_on": "2026-09-12", "amount": 20000, "note": "Advance"}).json()

    edited = authed_client.patch(f"{base}/{payment['payment_id']}", json={"paid_on": "2026-09-13", "amount": 30000, "note": "Corrected"})
    assert edited.status_code == 200
    assert edited.json()["amount"] == 30000
    too_much = authed_client.patch(f"{base}/{payment['payment_id']}", json={"paid_on": "2026-09-13", "amount": 216001, "note": ""})
    assert too_much.status_code == 422
    assert authed_client.get("/api/wholesale/supplier-vouchers").json()[0]["paid_amount"] == 30000


def test_supplier_voucher_payment_in_baht_is_converted_and_keeps_its_rate(authed_client: TestClient, db_session: Session) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)
    voucher = authed_client.post("/api/wholesale/supplier-vouchers", json=_payload()).json()
    base = f"/api/wholesale/supplier-vouchers/{voucher['voucher_id']}/payments"

    paid = authed_client.post(base, json={"paid_on": "2026-09-12", "currency_code": "THB", "original_amount": 500, "exchange_rate": 60, "note": ""})
    assert paid.status_code == 201
    body = paid.json()
    assert body["amount"] == 30000
    assert body["currency_code"] == "THB" and body["original_amount"] == 500 and body["exchange_rate"] == 60

    missing_rate = authed_client.post(base, json={"paid_on": "2026-09-12", "currency_code": "THB", "original_amount": 10})
    assert missing_rate.status_code == 422
    listed = authed_client.get("/api/wholesale/supplier-vouchers").json()[0]["payment"]["payments"][0]
    assert listed["currency_code"] == "THB" and listed["exchange_rate"] == 60


def test_a_voucher_can_be_created_before_the_slip_with_only_the_gate_known(
    authed_client: TestClient, db_session: Session
) -> None:
    """Cargo and package count come with the supplier's slip, later. An update that does not
    mention them leaves them alone."""
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)
    payload = _payload()
    del payload["carrier_name"], payload["total_packages"]
    payload["receiving_gate"] = "Downtown Gate"
    created = authed_client.post("/api/wholesale/supplier-vouchers", json=payload)
    assert created.status_code == 201
    voucher = created.json()
    assert (voucher["carrier_name"], voucher["total_packages"]) == ("", 0)
    assert voucher["receiving_gate"] == "Downtown Gate"

    edited = authed_client.put(
        f"/api/wholesale/supplier-vouchers/{voucher['voucher_id']}",
        json={"supplier_name": "Goody Factory", "voucher_date": "2026-09-12", "lines": payload["lines"]},
    )
    assert edited.status_code == 200
    assert edited.json()["receiving_gate"] == "Downtown Gate"


def test_a_voucher_discount_lowers_what_is_owed_by_amount_or_percent(authed_client: TestClient, db_session: Session) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)

    # 2 sets are 12 pairs at 18,000 = 216,000
    by_amount = authed_client.post("/api/wholesale/supplier-vouchers", json=_payload() | {"discount_kind": "amount", "discount_value": 6000})
    assert by_amount.status_code == 201
    body = by_amount.json()
    assert (body["subtotal_amount"], body["discount_amount"], body["total_amount"], body["balance_due"]) == (216000, 6000, 210000, 210000)

    by_percent = authed_client.post("/api/wholesale/supplier-vouchers", json=_payload() | {"discount_kind": "percent", "discount_value": 5})
    assert by_percent.json()["discount_amount"] == 10800 and by_percent.json()["total_amount"] == 205200

    # payments are capped at what is owed after the discount
    voucher_id = body["voucher_id"]
    assert authed_client.post(f"/api/wholesale/supplier-vouchers/{voucher_id}/payments", json={"paid_on": "2026-09-12", "amount": 210001}).status_code == 422
    assert authed_client.post(f"/api/wholesale/supplier-vouchers/{voucher_id}/payments", json={"paid_on": "2026-09-12", "amount": 210000}).status_code == 201


def test_a_voucher_discount_cannot_be_over_one_hundred_percent_and_never_goes_below_nothing_owed(
    authed_client: TestClient, db_session: Session
) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)

    assert authed_client.post("/api/wholesale/supplier-vouchers", json=_payload() | {"discount_kind": "percent", "discount_value": 101}).status_code == 422
    huge = authed_client.post("/api/wholesale/supplier-vouchers", json=_payload() | {"discount_kind": "amount", "discount_value": 999999})
    assert huge.json()["discount_amount"] == 216000 and huge.json()["total_amount"] == 0


def test_editing_a_voucher_can_change_or_remove_the_discount(authed_client: TestClient, db_session: Session) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)
    voucher = authed_client.post("/api/wholesale/supplier-vouchers", json=_payload() | {"discount_kind": "percent", "discount_value": 10}).json()

    kept = authed_client.put(f"/api/wholesale/supplier-vouchers/{voucher['voucher_id']}", json=_payload() | {"version_id": voucher["version_id"]})
    assert kept.json()["discount_kind"] == "percent"  # left out: kept

    removed = authed_client.put(
        f"/api/wholesale/supplier-vouchers/{voucher['voucher_id']}",
        json=_payload() | {"discount_kind": "none", "discount_value": 0, "version_id": kept.json()["version_id"]},
    )
    assert removed.status_code == 200 and removed.json()["discount_amount"] == 0 and removed.json()["total_amount"] == 216000


def test_a_voucher_discount_can_be_given_in_baht_at_its_own_rate(authed_client: TestClient, db_session: Session) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)

    # 100 baht off at 133.1 = 13,310 Ks off the 216,000 Ks lines.
    made = authed_client.post(
        "/api/wholesale/supplier-vouchers",
        json=_payload() | {"discount_kind": "baht", "discount_value": 100, "discount_exchange_rate": 133.1},
    )
    assert made.status_code == 201
    body = made.json()
    assert (body["discount_kind"], body["discount_value"], body["discount_exchange_rate"]) == ("baht", 100, 133.1)
    assert (body["discount_amount"], body["total_amount"]) == (13310, 202690)

    # What is owed is the Kyat total; a payment cannot go over it.
    voucher_id = body["voucher_id"]
    assert authed_client.post(f"/api/wholesale/supplier-vouchers/{voucher_id}/payments", json={"paid_on": "2026-09-12", "amount": 202691}).status_code == 422


def test_a_baht_discount_needs_its_rate_and_the_rate_goes_when_the_kind_changes(
    authed_client: TestClient, db_session: Session
) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)

    assert authed_client.post(
        "/api/wholesale/supplier-vouchers", json=_payload() | {"discount_kind": "baht", "discount_value": 100}
    ).status_code == 422
    assert authed_client.post(
        "/api/wholesale/supplier-vouchers",
        json=_payload() | {"discount_kind": "baht", "discount_value": 100, "discount_exchange_rate": 0},
    ).status_code == 422

    voucher = authed_client.post(
        "/api/wholesale/supplier-vouchers",
        json=_payload() | {"discount_kind": "baht", "discount_value": 100, "discount_exchange_rate": 133.1},
    ).json()
    changed = authed_client.put(
        f"/api/wholesale/supplier-vouchers/{voucher['voucher_id']}",
        json=_payload()
        | {"discount_kind": "amount", "discount_value": 6000, "discount_exchange_rate": 133.1, "version_id": voucher["version_id"]},
    )
    assert changed.status_code == 200
    assert changed.json()["discount_exchange_rate"] is None and changed.json()["discount_amount"] == 6000


def test_record_transportation_costs_before_receiving(authed_client: TestClient, db_session: Session) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)
    created = authed_client.post("/api/wholesale/supplier-vouchers", json=_payload())
    assert created.status_code == 201
    voucher = created.json()
    assert voucher["costs"] == []

    # Record transportation costs directly on the voucher BEFORE any receiving exists
    costs_payload = [
        {
            "cost_date": "2026-09-12",
            "stage": "Bangkok Cargo",
            "carrier": "Apex Logistics",
            "kind": "Carrier fee",
            "amount": 45000,
            "currency_code": "MMK",
            "note": "Freight advance",
        }
    ]
    res = authed_client.put(f"/api/wholesale/supplier-vouchers/{voucher['voucher_id']}/costs", json=costs_payload)
    assert res.status_code == 200
    saved = res.json()
    assert len(saved["costs"]) == 1
    assert saved["costs"][0]["amount"] == 45000
    assert saved["costs"][0]["stage"] == "Bangkok Cargo"


def test_voucher_line_can_select_multiple_product_groups(
    authed_client: TestClient, db_session: Session
) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)

    payload = {
        "supplier_name": "Multi Group Supplier",
        "voucher_date": "2026-09-15",
        "lines": [
            {
                "stock_code": "VOUCH-GRP-01",
                "description": "Multi Group Boots",
                "product_group": "man",
                "inventory_groups": ["Man", "Lady", "Imported"],
                "color_breakdown": "brown3s",
                "unit": "set",
                "buying_price": 40000,
            }
        ],
    }
    res = authed_client.post("/api/wholesale/supplier-vouchers", json=payload)
    assert res.status_code == 201
    data = res.json()
    assert len(data["lines"]) == 1
    assert data["lines"][0]["inventory_groups"] == ["Man", "Lady", "Imported"]

    # Verify product in catalog was created with all selected groups
    product_res = authed_client.get(f"/api/wholesale/products/{data['lines'][0]['stock_code']}")
    assert product_res.status_code == 200
    assert "Lady" in product_res.json()["product_groups"]
    assert "Imported" in product_res.json()["product_groups"]


def test_voucher_edit_respects_stock_aliases(
    authed_client: TestClient, db_session: Session
) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)

    # Create catalog product with alias
    p_res = authed_client.post("/api/wholesale/products", json={
        "stock_code": "VOUCH-CANONICAL-01",
        "description": "Canonical Voucher Shoe",
        "product_group": "man",
        "unit": "pair",
        "stock_aliases": ["VOUCH-ALIAS-01"],
    })
    assert p_res.status_code == 201

    # Create voucher with canonical code
    vouch_res = authed_client.post("/api/wholesale/supplier-vouchers", json={
        "supplier_name": "Alias Supplier",
        "voucher_date": "2026-09-15",
        "lines": [
            {
                "stock_code": "VOUCH-CANONICAL-01",
                "description": "Canonical Voucher Shoe",
                "product_group": "man",
                "color_breakdown": "black10p",
                "unit": "pair",
                "buying_price": 25000,
            }
        ],
    })
    assert vouch_res.status_code == 201
    voucher_id = vouch_res.json()["voucher_id"]

    # Update voucher line to use the alias code instead of canonical code
    update_res = authed_client.put(f"/api/wholesale/supplier-vouchers/{voucher_id}", json={
        "supplier_name": "Alias Supplier Updated",
        "voucher_date": "2026-09-15",
        "lines": [
            {
                "stock_code": "VOUCH-ALIAS-01",
                "description": "Canonical Voucher Shoe via Alias",
                "product_group": "man",
                "color_breakdown": "black15p",
                "unit": "pair",
                "buying_price": 25000,
            }
        ],
    })
    assert update_res.status_code == 200
    assert update_res.json()["lines"][0]["quantity_pairs"] == 15


def test_create_voucher_rejects_deactivated_supplier_and_product(
    authed_client: TestClient, db_session: Session
) -> None:
    from app.wholesale.models.master_data import WholesaleSupplier, WholesaleProduct

    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)

    sup = WholesaleSupplier(name="Inactive Supplier", active=False)
    prod = WholesaleProduct(stock_code="VOUCH-INACTIVE-01", description="Inactive Shoe", active=False)
    db_session.add_all([sup, prod])
    db_session.commit()

    # Reject inactive supplier
    res1 = authed_client.post("/api/wholesale/supplier-vouchers", json={
        "supplier_name": "Inactive Supplier",
        "voucher_date": "2026-09-15",
        "lines": [{
            "stock_code": "VOUCH-ACTIVE-01",
            "description": "Active Shoe",
            "product_group": "man",
            "color_breakdown": "black10p",
            "unit": "pair",
            "buying_price": 25000,
        }],
    })
    assert res1.status_code == 422
    assert "is deactivated and cannot be used on vouchers" in res1.json()["detail"]

    # Reject inactive product
    res2 = authed_client.post("/api/wholesale/supplier-vouchers", json={
        "supplier_name": "Active Supplier",
        "voucher_date": "2026-09-15",
        "lines": [{
            "stock_code": "VOUCH-INACTIVE-01",
            "description": "Inactive Shoe",
            "product_group": "man",
            "color_breakdown": "black10p",
            "unit": "pair",
            "buying_price": 25000,
        }],
    })
    assert res2.status_code == 422
    assert "is deactivated and cannot be added to a supplier voucher" in res2.json()["detail"]


def test_create_voucher_uses_the_exact_active_supplier_name_when_legacy_case_duplicates_exist(
    authed_client: TestClient, db_session: Session
) -> None:
    """An inactive case variant must not override the active supplier selected in the UI."""
    from app.wholesale.models.master_data import WholesaleSupplier

    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)
    db_session.add_all([
        WholesaleSupplier(name="Footmark", active=False),
        WholesaleSupplier(name="FootMark", active=True),
    ])
    db_session.commit()

    payload = _payload()
    payload["supplier_name"] = "FootMark"
    response = authed_client.post("/api/wholesale/supplier-vouchers", json=payload)

    assert response.status_code == 201
    assert response.json()["supplier_name"] == "FootMark"


def test_voucher_delete_impact_and_cascade_delete(
    authed_client: TestClient, db_session: Session
) -> None:
    """Cascade deletion of voucher with linked shipment, receiving and payments purges all atomically."""
    from datetime import date
    from app.wholesale.models.entities import Receiving, ReceivingPackage, ReceivingItem, Shipment, SupplierVoucher, WholesaleUnit, ProductGroup

    branch = _branch(db_session)
    user = _user(db_session, UserRole.WHOLESALE, branch.id)

    # 1. Create a voucher
    v_res = authed_client.post("/api/wholesale/supplier-vouchers", json={
        "supplier_name": "Impact Test Supplier",
        "voucher_date": "2026-10-01",
        "lines": [{
            "stock_code": "VOUCH-IMP-01",
            "description": "Impact Shoe",
            "product_group": "man",
            "color_breakdown": "black20p",
            "unit": "pair",
            "buying_price": 20000,
        }],
    })
    assert v_res.status_code == 201
    voucher_data = v_res.json()
    voucher_id = voucher_data["voucher_id"]
    voucher_no = voucher_data["voucher_no"]

    # 2. Add payment
    pay_res = authed_client.post(f"/api/wholesale/supplier-vouchers/{voucher_id}/payments", json={
        "paid_on": "2026-10-02",
        "amount": 50000,
        "note": "Advance payment",
    })
    assert pay_res.status_code == 201

    # 3. Add shipment and receiving
    shp = Shipment(
        branch_id=branch.id,
        shipment_no=f"SHP-TEST-{voucher_no}",
        voucher_no=voucher_no,
        supplier_name="Impact Test Supplier",
        carrier_name="Cargo",
        sent_on=date(2026, 10, 2),
        total_packages=1,
        total_quantity_pairs=20,
        total_unit=WholesaleUnit.PAIR,
    )
    db_session.add(shp)
    db_session.flush()

    rec = Receiving(
        branch_id=branch.id,
        receiving_no=f"RCV-TEST-{voucher_no}",
        shipment_id=shp.id,
        shipment_no=shp.shipment_no,
        voucher_no=voucher_no,
        supplier_name="Impact Test Supplier",
        gate="Main Gate",
        received_on=date(2026, 10, 3),
        total_packages=1,
        total_quantity_pairs=20,
        total_unit=WholesaleUnit.PAIR,
    )
    db_session.add(rec)
    db_session.flush()

    pkg = ReceivingPackage(
        receiving_id=rec.id,
        package_no=1,
        opened=True,
        received_on=date(2026, 10, 3),
    )
    db_session.add(pkg)
    db_session.flush()

    item = ReceivingItem(
        package_id=pkg.id,
        stock_code="VOUCH-IMP-01",
        description="Impact Shoe",
        product_group=ProductGroup.MAN,
        color_breakdown="black20p",
        unit=WholesaleUnit.PAIR,
        quantity_pairs=20,
    )
    db_session.add(item)
    db_session.commit()

    # 4. Check delete impact
    impact_res = authed_client.get(f"/api/wholesale/supplier-vouchers/{voucher_id}/delete-impact")
    assert impact_res.status_code == 200
    impact = impact_res.json()
    assert impact["can_delete"] is True
    assert len(impact["payments"]) == 1
    assert len(impact["receivings"]) == 1
    assert len(impact["shipments"]) == 1
    assert len(impact["stock_rollbacks"]) == 1
    assert impact["stock_rollbacks"][0]["stock_code"] == "VOUCH-IMP-01"
    assert impact["stock_rollbacks"][0]["pairs_to_remove"] == 20

    # 5. Non-cascade delete should fail with 409 Conflict
    del_fail = authed_client.delete(f"/api/wholesale/supplier-vouchers/{voucher_id}")
    assert del_fail.status_code == 409

    # 6. Cascade delete should succeed with 204
    del_ok = authed_client.delete(f"/api/wholesale/supplier-vouchers/{voucher_id}?cascade=true")
    assert del_ok.status_code == 204

    # 7. Verify all records purged
    assert db_session.query(SupplierVoucher).filter(SupplierVoucher.id == voucher_id).first() is None
    assert db_session.query(Receiving).filter(Receiving.id == rec.id).first() is None
    assert db_session.query(Shipment).filter(Shipment.id == shp.id).first() is None


def test_voucher_cascade_delete_blocked_when_causing_negative_stock(
    authed_client: TestClient, db_session: Session
) -> None:
    """Cascade deletion is rejected with 400 if received goods were already shipped to customers."""
    from datetime import date
    from app.wholesale.models.entities import (
        Receiving, ReceivingPackage, ReceivingItem, Shipment, StockTransfer, StockTransferLine,
        SupplierVoucher, WholesaleStockMovement, CustomerOrder, CustomerOrderLine, WholesaleUnit, ProductGroup
    )

    branch = _branch(db_session)
    user = _user(db_session, UserRole.WHOLESALE, branch.id)

    # 1. Create a voucher for 50 pairs of VOUCH-BLOCK-01
    v_res = authed_client.post("/api/wholesale/supplier-vouchers", json={
        "supplier_name": "Block Test Supplier",
        "voucher_date": "2026-10-01",
        "lines": [{
            "stock_code": "VOUCH-BLOCK-01",
            "description": "Block Shoe",
            "product_group": "man",
            "color_breakdown": "black50p",
            "unit": "pair",
            "buying_price": 20000,
        }],
    })
    assert v_res.status_code == 201
    voucher_id = v_res.json()["voucher_id"]
    voucher_no = v_res.json()["voucher_no"]

    # 2. Receive 50 pairs at warehouse
    shp = Shipment(
        branch_id=branch.id,
        shipment_no=f"SHP-BLK-{voucher_no}",
        voucher_no=voucher_no,
        supplier_name="Block Test Supplier",
        carrier_name="Cargo",
        sent_on=date(2026, 10, 2),
        total_packages=1,
        total_quantity_pairs=50,
        total_unit=WholesaleUnit.PAIR,
    )
    db_session.add(shp)
    db_session.flush()

    rec = Receiving(
        branch_id=branch.id,
        receiving_no=f"RCV-BLK-{voucher_no}",
        shipment_id=shp.id,
        shipment_no=shp.shipment_no,
        voucher_no=voucher_no,
        supplier_name="Block Test Supplier",
        gate="Main Gate",
        received_on=date(2026, 10, 3),
        total_packages=1,
        total_quantity_pairs=50,
        total_unit=WholesaleUnit.PAIR,
    )
    db_session.add(rec)
    db_session.flush()

    pkg = ReceivingPackage(
        receiving_id=rec.id,
        package_no=1,
        opened=True,
        received_on=date(2026, 10, 3),
    )
    db_session.add(pkg)
    db_session.flush()

    item = ReceivingItem(
        package_id=pkg.id,
        stock_code="VOUCH-BLOCK-01",
        description="Block Shoe",
        product_group=ProductGroup.MAN,
        color_breakdown="black50p",
        unit=WholesaleUnit.PAIR,
        quantity_pairs=50,
    )
    db_session.add(item)
    db_session.add(
        StockTransfer(
            branch_id=branch.id,
            voucher_id=voucher_id,
            voucher_no=voucher_no,
            supplier_name="Block Test Supplier",
            from_location="Main Gate",
            to_location="Main Gate",
            moved_on=date(2026, 10, 3),
            counted_on=date(2026, 10, 3),
            note="",
            recorded_by_user_id="test-user-id",
            lines=[
                StockTransferLine(
                    stock_code="VOUCH-BLOCK-01",
                    description="Block Shoe",
                    product_group=ProductGroup.MAN,
                    color_breakdown="black50p",
                    unit=WholesaleUnit.PAIR,
                    quantity_pairs=50,
                    counted_color_breakdown="black50p",
                    counted_quantity_pairs=50,
                )
            ],
        )
    )

    # 3. Deliver 30 pairs out to a customer order (leaving only 20 on hand)
    order = CustomerOrder(
        branch_id=branch.id,
        order_no="ORD-BLK-001",
        customer_name="Test Customer",
        customer_phone="123",
        customer_address="Addr",
        order_date=date(2026, 10, 4),
    )
    db_session.add(order)
    db_session.flush()

    movement = WholesaleStockMovement(
        branch_id=branch.id,
        order_id=order.id,
        stock_code="VOUCH-BLOCK-01",
        description="Block Shoe",
        product_group=ProductGroup.MAN,
        color_breakdown="black30p",
        quantity_pairs=30,
        location="Main Gate",
        delivered_on=date(2026, 10, 5),
        recorded_by_user_id="test-user-id",
    )
    db_session.add(movement)
    db_session.commit()

    # 4. Check delete impact: rolling back 50 pairs when on-hand is only 20 must be BLOCKED!
    impact_res = authed_client.get(f"/api/wholesale/supplier-vouchers/{voucher_id}/delete-impact")
    assert impact_res.status_code == 200
    impact = impact_res.json()
    assert impact["can_delete"] is False
    assert len(impact["blocking_reasons"]) > 0
    assert "negative on-hand stock" in impact["blocking_reasons"][0]

    # 5. Cascade delete attempt must be rejected with 400 Bad Request
    del_res = authed_client.delete(f"/api/wholesale/supplier-vouchers/{voucher_id}?cascade=true")
    assert del_res.status_code == 400
    assert "negative on-hand stock" in del_res.json()["detail"]


def test_voucher_with_customers_selling_prices_and_payment_directions(authed_client, db_session):
    """Same stock code can appear on separate lines for different customers,
    with independent MMK/THB selling prices and separate supplier/customer payments."""
    from app.wholesale.models.master_data import WholesaleCustomer

    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)

    db_session.add_all([
        WholesaleCustomer(name="Customer Alpha"),
        WholesaleCustomer(name="Customer Beta"),
    ])
    db_session.commit()

    payload = {
        "supplier_name": "Factory One",
        "voucher_date": "2026-11-24",
        "lines": [
            {
                "stock_code": "SHOE-CUST-01",
                "description": "Casual Loafer",
                "product_group": "man",
                "color_breakdown": "black2s",
                "unit": "set",
                "currency_code": "MMK",
                "buying_price": 10000,
                "customer_name": "Customer Alpha",
                "selling_currency_code": "MMK",
                "selling_price": 15000,
                "delivered_quantity_pairs": 12,
                "color_override": False,
            },
            {
                "stock_code": "SHOE-CUST-01",
                "description": "Casual Loafer",
                "product_group": "man",
                "color_breakdown": "brown1s",
                "unit": "set",
                "currency_code": "MMK",
                "buying_price": 10000,
                "customer_name": "Customer Beta",
                "selling_currency_code": "THB",
                "original_selling_price": 150,
                "selling_exchange_rate": 120,
                "delivered_quantity_pairs": 0,
                "color_override": True,
            },
        ],
    }
    res = authed_client.post("/api/wholesale/supplier-vouchers", json=payload)
    assert res.status_code == 201, res.text
    v = res.json()
    assert len(v["lines"]) == 2
    assert v["lines"][0]["customer_name"] == "Customer Alpha"
    assert v["lines"][0]["selling_price"] == 15000.0
    assert v["lines"][0]["delivered_quantity_pairs"] == 12
    assert v["lines"][1]["customer_name"] == "Customer Beta"
    assert v["lines"][1]["selling_currency_code"] == "THB"
    assert v["lines"][1]["selling_price"] == 18000.0
    assert v["lines"][1]["color_override"] is True

    # Buying total: (12 + 6) pairs * 10,000 = 180,000
    assert v["total_amount"] == 180000.0
    # Selling total: 12 * 15,000 + 6 * 18,000 = 180,000 + 108,000 = 288,000
    assert v["customer_total_amount"] == 288000.0

    # Record 1 supplier payment and 1 customer payment
    sup_pay = authed_client.post(
        f"/api/wholesale/supplier-vouchers/{v['voucher_id']}/payments",
        json={"direction": "supplier", "paid_on": "2026-11-24", "amount": 50000, "note": "Deposit"},
    )
    assert sup_pay.status_code == 201, sup_pay.text

    cust_pay = authed_client.post(
        f"/api/wholesale/supplier-vouchers/{v['voucher_id']}/payments",
        json={
            "direction": "customer",
            "customer_name": "Customer Alpha",
            "paid_on": "2026-11-24",
            "amount": 100000,
            "note": "Advance",
        },
    )
    assert cust_pay.status_code == 201, cust_pay.text

    fetched = authed_client.get(f"/api/wholesale/supplier-vouchers/{v['voucher_id']}").json()
    assert fetched["paid_amount"] == 50000.0
    assert fetched["balance_due"] == 130000.0
    assert fetched["customer_paid_amount"] == 100000.0
    assert fetched["customer_balance_due"] == 188000.0


def test_voucher_line_warehouse_delivery_updates_stock_dashboard_and_guards(
    authed_client: TestClient, db_session: Session
) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)

    # 1. Create a voucher with a customer line (1 set = 6 pairs black)
    v_res = authed_client.post(
        "/api/wholesale/supplier-vouchers",
        json={
            "supplier_name": "Goody Factory",
            "voucher_date": "2026-11-24",
            "receiving_gate": "Gate A",
            "lines": [
                {
                    "stock_code": "DLV-100",
                    "description": "Delivery Test Shoe",
                    "product_group": "woman",
                    "color_breakdown": "black1s",
                    "unit": "set",
                    "currency_code": "MMK",
                    "buying_price": 10000,
                    "customer_name": "Customer Delta",
                    "selling_currency_code": "MMK",
                    "selling_price": 15000,
                }
            ],
        },
    )
    assert v_res.status_code == 201, v_res.text
    voucher = v_res.json()
    voucher_id = voucher["voucher_id"]
    voucher_no = voucher["voucher_no"]
    line_id = voucher["lines"][0]["voucher_line_id"]

    # 2. Create shipment & receive 1s black + 1s brown at gate and move into Main WH
    shp = authed_client.post(
        "/api/wholesale/shipments",
        json={
            "voucher_no": voucher_no,
            "supplier_name": "Goody Factory",
            "carrier_name": "Test Carrier",
            "sent_on": "2026-11-24",
            "total_packages": 1,
            "total_quantity_pairs": 12,
            "stops": [{"key": "stop-1", "stop_name": "Gate A", "is_gate": True, "arrived_packages": 1}],
        },
    )
    assert shp.status_code == 201, shp.text
    shipment_id = shp.json()["shipment_id"]

    rec = authed_client.post(
        "/api/wholesale/receivings",
        json={
            "shipment_id": shipment_id,
            "voucher_no": voucher_no,
            "received_on": "2026-11-24",
            "gate": "Gate A",
            "total_packages": 1,
            "total_quantity_pairs": 12,
        },
    )
    assert rec.status_code == 201, rec.text
    rec_data = rec.json()
    pkg_id = rec_data["packages"][0]["package_id"]
    pkg_res = authed_client.patch(
        f"/api/wholesale/receivings/{rec_data['receiving_id']}/packages/{pkg_id}",
        json={
            "opened": True,
            "received_on": "2026-11-24",
            "items": [
                {
                    "stock_code": "DLV-100",
                    "description": "Delivery Test Shoe",
                    "product_group": "woman",
                    "color_breakdown": "black1s,brown1s",
                    "quantity": 2,
                    "unit": "set",
                }
            ],
        },
    )
    assert pkg_res.status_code == 200, pkg_res.text
    assert pkg_res.json()["voucher_no"] == voucher_no, pkg_res.json()
    assert pkg_res.json()["packages"][0]["items"][0]["quantity_pairs"] == 12, pkg_res.json()

    xfer = authed_client.post(
        "/api/wholesale/stock-transfers",
        json={
            "source_kind": "gate",
            "from_location": "Gate A",
            "to_location": "Main WH",
            "moved_on": "2026-11-24",
            "lines": [
                {
                    "stock_code": "DLV-100",
                    "color_breakdown": "black1s, brown1s",
                    "unit": "set",
                }
            ],
        },
    )
    assert xfer.status_code == 201, xfer.text
    transfer_id = xfer.json()["transfer_id"]
    counted = authed_client.put(
        f"/api/wholesale/stock-transfers/{transfer_id}/count",
        json={
            "counted_on": "2026-11-24",
            "lines": [
                {
                    "stock_code": "DLV-100",
                    "color_breakdown": "black1s, brown1s",
                    "unit": "set",
                }
            ],
        },
    )
    assert counted.status_code == 200, counted.text

    # 3. Strict color guard blocks delivering brown for a black line unless color_override=True
    bad_color = authed_client.post(
        f"/api/wholesale/supplier-vouchers/{voucher_id}/deliveries",
        json={
            "voucher_line_id": line_id,
            "location": "Main WH",
            "delivered_on": "2026-11-24",
            "color_breakdown": "brown1s",
            "color_override": False,
        },
    )
    assert bad_color.status_code == 422

    # 4. Deliver black1s from Main WH
    good_del = authed_client.post(
        f"/api/wholesale/supplier-vouchers/{voucher_id}/deliveries",
        json={
            "voucher_line_id": line_id,
            "location": "Main WH",
            "delivered_on": "2026-11-24",
            "color_breakdown": "black1s",
            "color_override": False,
        },
    )
    assert good_del.status_code == 201, good_del.text
    movement_id = good_del.json()["movement_id"]

    # Check stock records (12 received - 6 delivered = 6 on hand)
    stock = authed_client.get("/api/wholesale/inventory/stock").json()
    dlv_row = next(r for r in stock if r["stock_code"] == "DLV-100")
    assert dlv_row["on_hand_pairs"] == 6
    assert dlv_row["delivered_pairs"] == 6

    # Check monitoring & revenue dashboard reflect voucher delivery
    mon = authed_client.get("/api/wholesale/monitoring/summary?period=30d").json()
    assert mon["fulfillment"]["delivered_pct"] == 100
    rev = authed_client.get("/api/wholesale/dashboard/revenue?period=30d").json()
    assert rev["delivered_revenue"]["value"] == 90000.0

    # Check deliveries list & update guard
    deliveries = authed_client.get(f"/api/wholesale/supplier-vouchers/{voucher_id}/deliveries").json()
    assert len(deliveries) == 1
    assert deliveries[0]["quantity_pairs"] == 6

    # 5. Undo delivery restores stock and line delivered_quantity_pairs
    undone = authed_client.delete(
        f"/api/wholesale/supplier-vouchers/{voucher_id}/deliveries/{movement_id}"
    )
    assert undone.status_code == 204
    fetched = authed_client.get(f"/api/wholesale/supplier-vouchers/{voucher_id}").json()
    assert fetched["lines"][0]["delivered_quantity_pairs"] == 0
    stock_after = authed_client.get("/api/wholesale/inventory/stock").json()
    dlv_after = next(r for r in stock_after if r["stock_code"] == "DLV-100")
    assert dlv_after["on_hand_pairs"] == 12


def test_voucher_same_product_multiple_customers_preserved_on_edit(
    authed_client: TestClient, db_session: Session
) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)

    created = authed_client.post(
        "/api/wholesale/supplier-vouchers",
        json={
            "supplier_name": "Goody Factory",
            "voucher_date": "2026-11-24",
            "lines": [
                {
                    "stock_code": "MULTI-01",
                    "description": "Multi Customer Shoe",
                    "product_group": "woman",
                    "color_breakdown": "black1s",
                    "unit": "set",
                    "currency_code": "MMK",
                    "buying_price": 10000,
                    "customer_name": "Customer One",
                    "selling_currency_code": "MMK",
                    "selling_price": 14000,
                },
                {
                    "stock_code": "MULTI-01",
                    "description": "Multi Customer Shoe",
                    "product_group": "woman",
                    "color_breakdown": "white2s",
                    "unit": "set",
                    "currency_code": "MMK",
                    "buying_price": 10000,
                    "customer_name": "Customer Two",
                    "selling_currency_code": "MMK",
                    "selling_price": 15000,
                },
            ],
        },
    )
    assert created.status_code == 201, created.text
    v = created.json()
    assert len(v["lines"]) == 2

    edited = authed_client.put(
        f"/api/wholesale/supplier-vouchers/{v['voucher_id']}",
        json={
            "version_id": v["version_id"],
            "supplier_name": "Goody Factory",
            "voucher_date": "2026-11-24",
            "lines": [
                {
                    "stock_code": "MULTI-01",
                    "description": "Multi Customer Shoe",
                    "product_group": "woman",
                    "color_breakdown": "black2s",
                    "unit": "set",
                    "currency_code": "MMK",
                    "buying_price": 10000,
                    "customer_name": "Customer One",
                    "selling_currency_code": "MMK",
                    "selling_price": 14000,
                },
                {
                    "stock_code": "MULTI-01",
                    "description": "Multi Customer Shoe",
                    "product_group": "woman",
                    "color_breakdown": "white2s",
                    "unit": "set",
                    "currency_code": "MMK",
                    "buying_price": 10000,
                    "customer_name": "Customer Two",
                    "selling_currency_code": "MMK",
                    "selling_price": 15500,
                },
            ],
        },
    )
    assert edited.status_code == 200, edited.text
    lines = edited.json()["lines"]
    assert len(lines) == 2
    by_cust = {l["customer_name"]: l for l in lines}
    assert by_cust["Customer One"]["quantity_pairs"] == 12
    assert by_cust["Customer Two"]["quantity_pairs"] == 12
    assert by_cust["Customer Two"]["selling_price"] == 15500.0


def test_voucher_customer_batch_delivery_is_atomic(
    authed_client: TestClient, db_session: Session
) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)

    v_res = authed_client.post(
        "/api/wholesale/supplier-vouchers",
        json={
            "supplier_name": "Goody Factory",
            "voucher_date": "2026-11-24",
            "receiving_gate": "Gate A",
            "lines": [
                {
                    "stock_code": "BAT-01",
                    "description": "Batch Shoe 1",
                    "product_group": "woman",
                    "color_breakdown": "black1s",
                    "unit": "set",
                    "currency_code": "MMK",
                    "buying_price": 10000,
                    "customer_name": "Customer Batch",
                    "selling_currency_code": "MMK",
                    "selling_price": 15000,
                },
                {
                    "stock_code": "BAT-02",
                    "description": "Batch Shoe 2",
                    "product_group": "woman",
                    "color_breakdown": "white1s",
                    "unit": "set",
                    "currency_code": "MMK",
                    "buying_price": 10000,
                    "customer_name": "Customer Batch",
                    "selling_currency_code": "MMK",
                    "selling_price": 16000,
                },
            ],
        },
    )
    assert v_res.status_code == 201, v_res.text
    v = v_res.json()
    line1_id = v["lines"][0]["voucher_line_id"]
    line2_id = v["lines"][1]["voucher_line_id"]

    shp = authed_client.post(
        "/api/wholesale/shipments",
        json={
            "voucher_no": v["voucher_no"],
            "supplier_name": "Goody Factory",
            "carrier_name": "Test Carrier",
            "sent_on": "2026-11-24",
            "total_packages": 1,
            "total_quantity_pairs": 6,
            "stops": [{"key": "stop-1", "stop_name": "Gate A", "is_gate": True, "arrived_packages": 1}],
        },
    )
    assert shp.status_code == 201
    rec = authed_client.post(
        "/api/wholesale/receivings",
        json={
            "shipment_id": shp.json()["shipment_id"],
            "voucher_no": v["voucher_no"],
            "received_on": "2026-11-24",
            "gate": "Gate A",
            "total_packages": 1,
            "total_quantity_pairs": 6,
        },
    )
    assert rec.status_code == 201
    rec_data = rec.json()
    pkg_id = rec_data["packages"][0]["package_id"]
    authed_client.patch(
        f"/api/wholesale/receivings/{rec_data['receiving_id']}/packages/{pkg_id}",
        json={
            "opened": True,
            "received_on": "2026-11-24",
            "items": [
                {
                    "stock_code": "BAT-01",
                    "description": "Batch Shoe 1",
                    "product_group": "woman",
                    "color_breakdown": "black1s",
                    "quantity": 1,
                    "unit": "set",
                }
            ],
        },
    )
    xfer = authed_client.post(
        "/api/wholesale/stock-transfers",
        json={
            "voucher_id": v["voucher_id"],
            "from_location": "Gate A",
            "to_location": "Main WH",
            "moved_on": "2026-11-24",
            "lines": [{"stock_code": "BAT-01", "color_breakdown": "black1s", "unit": "set"}],
        },
    )
    assert xfer.status_code == 201
    authed_client.put(
        f"/api/wholesale/stock-transfers/{xfer.json()['transfer_id']}/count",
        json={
            "counted_on": "2026-11-24",
            "lines": [{"stock_code": "BAT-01", "color_breakdown": "black1s", "unit": "set"}],
        },
    )

    # Batch fails atomically when BAT-02 has 0 stock in Main WH; BAT-01 must NOT be delivered
    failed = authed_client.post(
        f"/api/wholesale/supplier-vouchers/{v['voucher_id']}/deliveries/batch",
        json={
            "customer_name": "Customer Batch",
            "location": "Main WH",
            "delivered_on": "2026-11-24",
            "items": [
                {"voucher_line_id": line1_id, "color_breakdown": "black1s", "unit": "set"},
                {"voucher_line_id": line2_id, "color_breakdown": "white1s", "unit": "set"},
            ],
        },
    )
    assert failed.status_code == 422
    v_after_fail = authed_client.get(f"/api/wholesale/supplier-vouchers/{v['voucher_id']}").json()
    assert v_after_fail["lines"][0]["delivered_quantity_pairs"] == 0

    # Batch succeeds for BAT-01
    ok = authed_client.post(
        f"/api/wholesale/supplier-vouchers/{v['voucher_id']}/deliveries/batch",
        json={
            "customer_name": "Customer Batch",
            "location": "Main WH",
            "delivered_on": "2026-11-24",
            "items": [
                {"voucher_line_id": line1_id, "color_breakdown": "black1s", "unit": "set"},
            ],
        },
    )
    assert ok.status_code == 201, ok.text
    assert len(ok.json()) == 1
    assert ok.json()[0]["quantity_pairs"] == 6


def test_settled_voucher_with_zero_payments_and_incorrect_discount_can_be_edited(
    authed_client: TestClient, db_session: Session
) -> None:
    """A zero-payment voucher made 'settled' by an oversized discount can be edited and reopened."""
    from datetime import date

    from app.wholesale.models.entities import (
        ProductGroup,
        Receiving,
        ReceivingItem,
        ReceivingPackage,
        Shipment,
        ShipmentStop,
    )

    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)

    create_payload = {
        "supplier_name": "Test Supplier",
        "voucher_date": "2026-11-09",
        "carrier_name": "Ko Ye",
        "receiving_gate": "Gate A",
        "total_packages": 1,
        "discount_kind": "baht",
        "discount_value": 1000,
        "discount_exchange_rate": 142,
        "lines": [
            {
                "stock_code": "ERR-01",
                "description": "Sandal",
                "product_group": "woman",
                "color_breakdown": "black2s",
                "unit": "set",
                "buying_price": 100,
                "customer_name": "KKH",
                "selling_price": 1000,
            }
        ],
    }
    created = authed_client.post("/api/wholesale/supplier-vouchers", json=create_payload)
    assert created.status_code == 201, created.text
    v = created.json()
    assert v["subtotal_amount"] == 1200.0
    assert v["discount_amount"] == 1200.0
    assert v["total_amount"] == 0.0
    assert v["balance_due"] == 0.0

    shipment = Shipment(
        branch_id=branch.id,
        shipment_no="SHP-261109-0001",
        voucher_no=v["voucher_no"],
        supplier_name=v["supplier_name"],
        carrier_name=v["carrier_name"],
        sent_on=date(2026, 11, 9),
        total_packages=1,
        total_quantity_pairs=12,
        total_unit="set",
        packages_sent_by_cargo=1,
        stops=[ShipmentStop(leg_order=1, stop_name="Gate A", carrier_name="", packages_received=1, is_gate=True)],
    )
    db_session.add(shipment)
    db_session.flush()
    receiving = Receiving(
        branch_id=branch.id,
        receiving_no="RCV-261109-0001",
        shipment_id=shipment.id,
        stop_id=shipment.stops[0].id,
        shipment_no=shipment.shipment_no,
        received_on=date(2026, 11, 10),
        gate="Gate A",
        supplier_name=v["supplier_name"],
        voucher_no=v["voucher_no"],
        total_packages=1,
        total_quantity_pairs=12,
        total_unit="set",
        packages=[
            ReceivingPackage(
                package_no=1,
                opened=True,
                received_on=date(2026, 11, 10),
                items=[
                    ReceivingItem(
                        stock_code="ERR-01",
                        description="Sandal",
                        product_group=ProductGroup.MAN,
                        color_breakdown="black2s",
                        unit="set",
                        quantity_pairs=12,
                    )
                ],
            )
        ],
    )
    db_session.add(receiving)
    db_session.commit()

    before = authed_client.get(f"/api/wholesale/supplier-vouchers/{v['voucher_id']}").json()
    assert before["status"] == "settled"
    assert before["paid_amount"] == 0.0
    assert "edit" in before["allowed_actions"]

    fixed_payload = {
        **create_payload,
        "discount_kind": "none",
        "discount_value": 0,
        "discount_exchange_rate": None,
        "lines": [
            {
                **create_payload["lines"][0],
                "buying_price": 1000,
            }
        ],
    }
    edited = authed_client.put(f"/api/wholesale/supplier-vouchers/{v['voucher_id']}", json=fixed_payload)
    assert edited.status_code == 200, edited.text
    after = edited.json()
    assert after["subtotal_amount"] == 12000.0
    assert after["discount_amount"] == 0.0
    assert after["total_amount"] == 12000.0
    assert after["paid_amount"] == 0.0
    assert after["balance_due"] == 12000.0
    assert after["status"] == "received"
    assert "edit" in after["allowed_actions"]

    # Existing receiving record remains completely untouched.
    db_session.expire_all()
    rec_after = db_session.get(Receiving, receiving.id)
    assert rec_after is not None
    assert rec_after.gate == "Gate A"
    assert rec_after.total_quantity_pairs == 12
    assert rec_after.packages[0].items[0].quantity_pairs == 12


def test_settled_voucher_edit_preserves_protections_and_downstream_records(
    authed_client: TestClient, db_session: Session
) -> None:
    """Editing a settled voucher protects received/delivered/paid floors without mutating downstream records."""
    from datetime import date

    from app.wholesale.models.entities import (
        Receiving,
        StockTransfer,
        WholesalePayment,
        WholesaleStockMovement,
    )

    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)

    payload = {
        "supplier_name": "Goody Factory",
        "voucher_date": "2026-11-24",
        "carrier_name": "Test Carrier",
        "receiving_gate": "Gate A",
        "total_packages": 2,
        "discount_kind": "none",
        "discount_value": 0,
        "lines": [
            {
                "stock_code": "SET-CUST",
                "description": "Customer Shoe",
                "product_group": "woman",
                "color_breakdown": "black2s",
                "unit": "set",
                "currency_code": "MMK",
                "buying_price": 1000,
                "customer_name": "Customer A",
                "selling_currency_code": "MMK",
                "selling_price": 1500,
            },
            {
                "stock_code": "SET-WH",
                "description": "Warehouse Shoe",
                "product_group": "woman",
                "color_breakdown": "white2s",
                "unit": "set",
                "currency_code": "MMK",
                "buying_price": 1000,
                "customer_name": "",
                "selling_currency_code": "MMK",
                "selling_price": 1500,
            },
        ],
    }
    created = authed_client.post("/api/wholesale/supplier-vouchers", json=payload)
    assert created.status_code == 201, created.text
    v = created.json()
    v_id = v["voucher_id"]
    cust_line_id = v["lines"][0]["voucher_line_id"]
    wh_line_id = v["lines"][1]["voucher_line_id"]

    shp = authed_client.post(
        "/api/wholesale/shipments",
        json={
            "voucher_no": v["voucher_no"],
            "supplier_name": "Goody Factory",
            "carrier_name": "Test Carrier",
            "sent_on": "2026-11-24",
            "total_packages": 2,
            "total_quantity_pairs": 24,
            "stops": [{"key": "stop-1", "stop_name": "Gate A", "is_gate": True, "arrived_packages": 2}],
        },
    ).json()
    rec = authed_client.post(
        "/api/wholesale/receivings",
        json={
            "shipment_id": shp["shipment_id"],
            "voucher_no": v["voucher_no"],
            "received_on": "2026-11-24",
            "gate": "Gate A",
            "total_packages": 2,
            "total_quantity_pairs": 24,
        },
    ).json()
    rec_id = rec["receiving_id"]
    pkg1_id = rec["packages"][0]["package_id"]
    pkg2_id = rec["packages"][1]["package_id"]

    assert (
        authed_client.patch(
            f"/api/wholesale/receivings/{rec_id}/packages/{pkg1_id}",
            json={
                "opened": True,
                "received_on": "2026-11-24",
                "items": [
                    {
                        "stock_code": "SET-CUST",
                        "description": "Customer Shoe",
                        "product_group": "woman",
                        "color_breakdown": "black2s",
                        "quantity": 2,
                        "unit": "set",
                    }
                ],
            },
        ).status_code
        == 200
    )
    assert (
        authed_client.patch(
            f"/api/wholesale/receivings/{rec_id}/packages/{pkg2_id}",
            json={
                "opened": True,
                "received_on": "2026-11-24",
                "items": [
                    {
                        "stock_code": "SET-WH",
                        "description": "Warehouse Shoe",
                        "product_group": "woman",
                        "color_breakdown": "white2s",
                        "quantity": 2,
                        "unit": "set",
                    }
                ],
            },
        ).status_code
        == 200
    )

    xfer = authed_client.post(
        "/api/wholesale/stock-transfers",
        json={
            "voucher_id": v_id,
            "from_location": "Gate A",
            "to_location": "Main WH",
            "moved_on": "2026-11-24",
            "lines": [
                {"stock_code": "SET-CUST", "color_breakdown": "black2s", "unit": "set"},
                {"stock_code": "SET-WH", "color_breakdown": "white2s", "unit": "set"},
            ],
        },
    )
    assert xfer.status_code == 201, xfer.text
    xfer_id = xfer.json()["transfer_id"]
    assert (
        authed_client.put(
            f"/api/wholesale/stock-transfers/{xfer_id}/count",
            json={
                "counted_on": "2026-11-24",
                "lines": [
                    {"stock_code": "SET-CUST", "color_breakdown": "black2s", "unit": "set"},
                    {"stock_code": "SET-WH", "color_breakdown": "white2s", "unit": "set"},
                ],
            },
        ).status_code
        == 200
    )

    # Customer delivery (6 pairs linked to cust_line_id) + Company stock spot delivery (6 pairs referencing wh_line_id)
    cust_del = authed_client.post(
        f"/api/wholesale/supplier-vouchers/{v_id}/deliveries/batch",
        json={
            "customer_name": "Customer A",
            "location": "Main WH",
            "delivered_on": "2026-11-24",
            "items": [{"voucher_line_id": cust_line_id, "color_breakdown": "black1s", "unit": "set"}],
        },
    )
    assert cust_del.status_code == 201, cust_del.text
    cust_mov_id = cust_del.json()[0]["movement_id"]

    spot_del = authed_client.post(
        "/api/wholesale/customers/deliveries/from-stock",
        json={
            "delivered_on": "2026-11-24",
            "location": "Main WH",
            "items": [
                {
                    "customer_name": "Walk-in Customer",
                    "voucher_line_id": None,
                    "stock_code": "SET-WH",
                    "color_breakdown": "white1s",
                    "unit": "set",
                    "selling_price": 1600,
                }
            ],
        },
    )
    assert spot_del.status_code == 201, spot_del.text
    spot_mov = spot_del.json()[0]
    spot_mov_id = spot_mov["movement_id"]
    assert spot_mov["source_voucher_line_id"] == wh_line_id

    # Pay full voucher total (24,000 MMK) -> voucher reaches 'settled'
    pay_res = authed_client.post(
        f"/api/wholesale/supplier-vouchers/{v_id}/payments",
        json={"paid_on": "2026-11-24", "amount": 24000, "note": "Full"},
    )
    assert pay_res.status_code == 201, pay_res.text
    payment_id = pay_res.json()["payment_id"]

    settled_v = authed_client.get(f"/api/wholesale/supplier-vouchers/{v_id}").json()
    assert settled_v["status"] == "settled"
    assert settled_v["balance_due"] == 0.0
    assert "edit" in settled_v["allowed_actions"]

    # 1. Cannot reduce received quantity below 12 pairs
    bad_reduce_received = {
        **payload,
        "lines": [
            {**payload["lines"][0], "color_breakdown": "black1s"},
            payload["lines"][1],
        ],
    }
    assert authed_client.put(f"/api/wholesale/supplier-vouchers/{v_id}", json=bad_reduce_received).status_code == 422

    # 2. Cannot remove or rename customer on already-delivered line
    bad_rename_delivered = {
        **payload,
        "lines": [
            {**payload["lines"][0], "customer_name": "Other Customer"},
            payload["lines"][1],
        ],
    }
    assert authed_client.put(f"/api/wholesale/supplier-vouchers/{v_id}", json=bad_rename_delivered).status_code == 422

    # 3. Cannot lower total below already-paid 24,000 MMK
    bad_lower_price = {
        **payload,
        "lines": [
            {**payload["lines"][0], "buying_price": 500},
            payload["lines"][1],
        ],
    }
    assert authed_client.put(f"/api/wholesale/supplier-vouchers/{v_id}", json=bad_lower_price).status_code == 422

    # 4. Valid correction on settled voucher: adjust price + discount + try changing gate name
    valid_edit = {
        **payload,
        "receiving_gate": "Gate B",
        "discount_kind": "amount",
        "discount_value": 400,
        "lines": [
            {**payload["lines"][0], "buying_price": 1200},
            payload["lines"][1],
        ],
    }
    res_edit = authed_client.put(f"/api/wholesale/supplier-vouchers/{v_id}", json=valid_edit)
    assert res_edit.status_code == 200, res_edit.text
    after_price_edit = res_edit.json()
    assert after_price_edit["subtotal_amount"] == 26400.0
    assert after_price_edit["discount_amount"] == 400.0
    assert after_price_edit["total_amount"] == 26000.0
    assert after_price_edit["paid_amount"] == 24000.0
    assert after_price_edit["balance_due"] == 2000.0
    assert after_price_edit["status"] == "received"

    # Existing downstream records (Receiving, Transfer, Deliveries including source_voucher_line_id, Payment) must remain unchanged
    db_session.expire_all()
    rec_db = db_session.get(Receiving, rec_id)
    xfer_db = db_session.get(StockTransfer, xfer_id)
    cust_mov_db = db_session.get(WholesaleStockMovement, cust_mov_id)
    spot_mov_db = db_session.get(WholesaleStockMovement, spot_mov_id)
    pay_db = db_session.get(WholesalePayment, payment_id)
    assert rec_db is not None and rec_db.gate == "Gate A" and rec_db.total_quantity_pairs == 24
    assert xfer_db is not None and xfer_db.to_location == "Main WH"
    assert cust_mov_db is not None and cust_mov_db.voucher_line_id == cust_line_id and cust_mov_db.quantity_pairs == 6
    assert spot_mov_db is not None and spot_mov_db.source_voucher_line_id == wh_line_id and spot_mov_db.quantity_pairs == 6
    assert pay_db is not None and float(pay_db.amount) == 24000.0 and pay_db.paid_on == date(2026, 11, 24)

    # 5. Re-settle via additional 2,000 MMK payment, then increase ordered qty -> transitions settled -> partly_received
    assert (
        authed_client.post(
            f"/api/wholesale/supplier-vouchers/{v_id}/payments",
            json={"paid_on": "2026-11-25", "amount": 2000, "note": "Balance"},
        ).status_code
        == 201
    )
    assert authed_client.get(f"/api/wholesale/supplier-vouchers/{v_id}").json()["status"] == "settled"

    add_qty_edit = {
        **valid_edit,
        "lines": [
            valid_edit["lines"][0],
            {**valid_edit["lines"][1], "color_breakdown": "white3s"},
        ],
    }
    res_qty = authed_client.put(f"/api/wholesale/supplier-vouchers/{v_id}", json=add_qty_edit)
    assert res_qty.status_code == 200, res_qty.text
    after_qty = res_qty.json()
    assert after_qty["total_quantity_pairs"] == 30
    assert after_qty["received_quantity_pairs"] == 24
    assert after_qty["total_amount"] == 32000.0
    assert after_qty["balance_due"] == 6000.0
    assert after_qty["status"] == "partly_received"


def test_lifecycle_edit_error_message_uses_edited_not_editd() -> None:
    import pytest
    from fastapi import HTTPException

    from app.wholesale.services.lifecycle import (
        ALLOWED_ORDER_ACTIONS,
        OrderAction,
        OrderStatus,
        _guard_allowed,
    )

    with pytest.raises(HTTPException) as exc:
        _guard_allowed(ALLOWED_ORDER_ACTIONS, OrderStatus.FULFILLED.value, OrderAction.EDIT, "customer order")
    assert exc.value.status_code == 409
    assert "cannot be edited" in exc.value.detail
    assert "editd" not in exc.value.detail






def test_change_receiving_gate_updates_voucher_route_receiving_and_allocation(
    authed_client: TestClient, db_session: Session
) -> None:
    from app.wholesale.models.entities import Receiving, Shipment
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)
    payload = {**_payload(), "receiving_gate": "Gate A"}
    voucher = authed_client.post("/api/wholesale/supplier-vouchers", json=payload).json()
    shipment_response = authed_client.post("/api/wholesale/shipments", json={"voucher_no": voucher["voucher_no"], "supplier_name": "Goody Factory", "carrier_name": "Carrier", "sent_on": "2026-11-24", "total_packages": 1, "total_quantity_pairs": 12, "stops": [{"key": "gate-a", "stop_name": "Gate A", "is_gate": True, "arrived_packages": 1}]})
    assert shipment_response.status_code == 201, shipment_response.text
    shipment = shipment_response.json()
    response = authed_client.post("/api/wholesale/receivings", json={"shipment_id": shipment["shipment_id"], "voucher_no": voucher["voucher_no"], "received_on": "2026-11-24", "gate": "Gate A", "total_packages": 1, "total_quantity_pairs": 12})
    assert response.status_code == 201, response.text
    receiving = response.json()
    response = authed_client.patch(f"/api/wholesale/receivings/{receiving['receiving_id']}/packages/{receiving['packages'][0]['package_id']}", json={"opened": True, "received_on": "2026-11-24", "items": [{"stock_code": "A1001", "description": "Sandal", "product_group": "man", "color_breakdown": "black2s", "quantity": 2, "unit": "set"}]})
    assert response.status_code == 200, response.text
    # Reject stale writes without modifying the old gate.
    url = f"/api/wholesale/supplier-vouchers/{voucher['voucher_id']}/receiving-gate"
    stale = authed_client.put(url, json={"gate": "Gate B", "version_id": 999})
    assert stale.status_code == 409
    changed = authed_client.put(url, json={"gate": "Gate B", "version_id": voucher["version_id"]})
    assert changed.status_code == 200, changed.text
    db_session.expire_all()
    assert db_session.get(Receiving, receiving["receiving_id"]).gate == "Gate B"
    assert db_session.get(Shipment, shipment["shipment_id"]).stops[0].stop_name == "Gate B"
    reread = authed_client.get(f"/api/wholesale/supplier-vouchers/{voucher['voucher_id']}").json()
    assert reread["receiving_gate"] == "Gate B"
    summary = authed_client.get(f"/api/wholesale/supplier-vouchers/{voucher['voucher_id']}/receiving-summary").json()
    assert summary["total_received_pairs"] == 12
    assert summary["lines"][0]["sources"][0]["gate"] == "Gate B"


def test_change_gate_updates_shipment_linked_receiving_without_voucher_no(
    authed_client: TestClient, db_session: Session
) -> None:
    from app.wholesale.models.entities import Receiving, Shipment
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)
    voucher = authed_client.post("/api/wholesale/supplier-vouchers", json={**_payload(), "receiving_gate": "Gate A"}).json()
    shipment = authed_client.post("/api/wholesale/shipments", json={"voucher_no": voucher["voucher_no"], "supplier_name": "Goody Factory", "carrier_name": "Carrier", "sent_on": "2026-11-24", "total_packages": 1, "total_quantity_pairs": 12, "stops": [{"key": "gate-a", "stop_name": "Gate A", "is_gate": True, "arrived_packages": 1}]}).json()
    stop_id = shipment["stops"][0]["stop_id"]
    rec = authed_client.post("/api/wholesale/receivings", json={"shipment_id": shipment["shipment_id"], "stop_id": stop_id, "received_on": "2026-11-24", "gate": "Gate A", "total_packages": 1, "total_quantity_pairs": 12}).json()
    changed = authed_client.put(f"/api/wholesale/supplier-vouchers/{voucher['voucher_id']}/receiving-gate", json={"gate": "Gate B", "version_id": voucher["version_id"]})
    assert changed.status_code == 200, changed.text
    db_session.expire_all()
    assert db_session.get(Receiving, rec["receiving_id"]).gate == "Gate B"
    assert db_session.get(Shipment, shipment["shipment_id"]).stops[0].stop_name == "Gate B"


def test_change_gate_detaches_shared_receiving_without_affecting_other_vouchers(
    authed_client: TestClient, db_session: Session
) -> None:
    from app.wholesale.models.entities import Receiving, Shipment
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)
    v1 = authed_client.post("/api/wholesale/supplier-vouchers", json={**_payload(), "receiving_gate": "Gate A"}).json()
    v2 = authed_client.post("/api/wholesale/supplier-vouchers", json={**_payload(), "receiving_gate": "Gate A"}).json()
    shipment = authed_client.post("/api/wholesale/shipments", json={"voucher_no": v1["voucher_no"], "supplier_name": "Goody Factory", "carrier_name": "Carrier", "sent_on": "2026-11-24", "total_packages": 1, "total_quantity_pairs": 12, "stops": [{"key": "gate-a", "stop_name": "Gate A", "is_gate": True, "arrived_packages": 1}]}).json()
    stop_id = shipment["stops"][0]["stop_id"]
    shared = authed_client.post("/api/wholesale/receivings", json={"shipment_id": shipment["shipment_id"], "stop_id": stop_id, "gate": "Gate A", "received_on": "2026-11-24", "total_packages": 1, "total_quantity_pairs": 24, "total_unit": "pair"}).json()
    opened = authed_client.patch(f"/api/wholesale/receivings/{shared['receiving_id']}/packages/{shared['packages'][0]['package_id']}", json={"opened": True, "received_on": "2026-11-24", "items": [{"stock_code": "A1001", "description": "Sandal", "product_group": "man", "color_breakdown": "black4s", "quantity": 4, "unit": "set"}]})
    assert opened.status_code == 200, opened.text

    changed = authed_client.put(f"/api/wholesale/supplier-vouchers/{v1['voucher_id']}/receiving-gate", json={"gate": "Gate B", "version_id": v1["version_id"]})
    assert changed.status_code == 200, changed.text
    db_session.expire_all()
    shared_row = db_session.get(Receiving, shared["receiving_id"])
    assert shared_row.gate == "Gate A"
    assert shared_row.stop_id is None
    assert db_session.get(Shipment, shipment["shipment_id"]).stops[0].stop_name == "Gate B"
    assert authed_client.get(f"/api/wholesale/supplier-vouchers/{v1['voucher_id']}").json()["receiving_gate"] == "Gate B"
    assert authed_client.get(f"/api/wholesale/supplier-vouchers/{v1['voucher_id']}/receiving-summary").json()["total_received_pairs"] == 0
    assert authed_client.get(f"/api/wholesale/supplier-vouchers/{v2['voucher_id']}/receiving-summary").json()["total_received_pairs"] == 12


def test_adding_gate_on_route_reconciles_existing_gate_receiving(
    authed_client: TestClient, db_session: Session
) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)
    voucher = authed_client.post("/api/wholesale/supplier-vouchers", json=_payload()).json()
    assert not voucher.get("receiving_gate")
    rec = authed_client.post("/api/wholesale/receivings", json={"gate": "Gate A", "received_on": "2026-11-24", "total_packages": 1, "total_quantity_pairs": 12, "total_unit": "pair"}).json()
    opened = authed_client.patch(f"/api/wholesale/receivings/{rec['receiving_id']}/packages/{rec['packages'][0]['package_id']}", json={"opened": True, "received_on": "2026-11-24", "items": [{"stock_code": "A1001", "description": "Sandal", "product_group": "man", "color_breakdown": "black2s", "quantity": 2, "unit": "set"}]})
    assert opened.status_code == 200, opened.text
    assert authed_client.get(f"/api/wholesale/supplier-vouchers/{voucher['voucher_id']}/receiving-summary").json()["total_received_pairs"] == 0

    shipment_resp = authed_client.post("/api/wholesale/shipments", json={"voucher_no": voucher["voucher_no"], "supplier_name": "Goody Factory", "carrier_name": "Carrier", "sent_on": "2026-11-24", "total_packages": 1, "total_quantity_pairs": 12, "stops": [{"key": "gate-c", "stop_name": "Gate C", "is_gate": True, "arrived_packages": 1}]})
    assert shipment_resp.status_code == 201, shipment_resp.text
    shipment = shipment_resp.json()
    assert authed_client.get(f"/api/wholesale/supplier-vouchers/{voucher['voucher_id']}/receiving-summary").json()["total_received_pairs"] == 0

    updated = authed_client.patch(f"/api/wholesale/shipments/{shipment['shipment_id']}", json={"stops": [{"key": "gate-a", "stop_name": "Gate A", "is_gate": True, "arrived_packages": 1}]})
    assert updated.status_code == 200, updated.text
    summary = authed_client.get(f"/api/wholesale/supplier-vouchers/{voucher['voucher_id']}/receiving-summary").json()
    assert summary["total_received_pairs"] == 12
    assert summary["lines"][0]["sources"][0]["gate"] == "Gate A"


def test_deleting_shipment_reconciles_gate_allocations(
    authed_client: TestClient, db_session: Session
) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)
    v1 = authed_client.post("/api/wholesale/supplier-vouchers", json=_payload()).json()
    v2 = authed_client.post("/api/wholesale/supplier-vouchers", json={**_payload(), "receiving_gate": "Gate A"}).json()
    rec = authed_client.post("/api/wholesale/receivings", json={"gate": "Gate A", "received_on": "2026-11-24", "total_packages": 1, "total_quantity_pairs": 12, "total_unit": "pair"}).json()
    opened = authed_client.patch(f"/api/wholesale/receivings/{rec['receiving_id']}/packages/{rec['packages'][0]['package_id']}", json={"opened": True, "received_on": "2026-11-24", "items": [{"stock_code": "A1001", "description": "Sandal", "product_group": "man", "color_breakdown": "black2s", "quantity": 2, "unit": "set"}]})
    assert opened.status_code == 200, opened.text
    # Initially v2 gets the receiving because v1 has no gate.
    assert authed_client.get(f"/api/wholesale/supplier-vouchers/{v2['voucher_id']}/receiving-summary").json()["total_received_pairs"] == 12

    # Create a shipment on v1 with Gate A (since v1 is earlier/same date, let's check; then delete shipment -> v1 loses Gate A stop, wait: create_shipment backfills v1.receiving_gate if empty, so test when v1 had receiving_gate="Gate B" and shipment added Gate A).
    v1_b_resp = authed_client.post("/api/wholesale/supplier-vouchers", json={**_payload(), "voucher_date": "2026-09-10", "receiving_gate": "Gate B"})
    assert v1_b_resp.status_code == 201, v1_b_resp.text
    v1_b = v1_b_resp.json()
    shp_resp = authed_client.post("/api/wholesale/shipments", json={"voucher_no": v1_b["voucher_no"], "supplier_name": "Goody Factory", "carrier_name": "Carrier", "sent_on": "2026-11-23", "total_packages": 1, "total_quantity_pairs": 12, "stops": [{"key": "gate-a", "stop_name": "Gate A", "is_gate": True, "arrived_packages": 1}]})
    assert shp_resp.status_code == 201, shp_resp.text
    shp = shp_resp.json()
    assert authed_client.get(f"/api/wholesale/supplier-vouchers/{v1_b['voucher_id']}/receiving-summary").json()["total_received_pairs"] == 12
    assert authed_client.get(f"/api/wholesale/supplier-vouchers/{v2['voucher_id']}/receiving-summary").json()["total_received_pairs"] == 0

    deleted = authed_client.delete(f"/api/wholesale/shipments/{shp['shipment_id']}")
    assert deleted.status_code in (200, 204), deleted.text
    assert authed_client.get(f"/api/wholesale/supplier-vouchers/{v1_b['voucher_id']}/receiving-summary").json()["total_received_pairs"] == 0
    assert authed_client.get(f"/api/wholesale/supplier-vouchers/{v2['voucher_id']}/receiving-summary").json()["total_received_pairs"] == 12


def test_adding_product_alias_reconciles_existing_receiving(
    authed_client: TestClient, db_session: Session
) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)
    prod_resp = authed_client.post("/api/wholesale/products", json={"stock_code": "A1001", "description": "Sandal", "product_group": "man", "default_unit": "set"})
    assert prod_resp.status_code == 201, prod_resp.text
    prod = prod_resp.json()
    voucher = authed_client.post("/api/wholesale/supplier-vouchers", json={**_payload(), "receiving_gate": "Gate A"}).json()
    rec = authed_client.post("/api/wholesale/receivings", json={"gate": "Gate A", "received_on": "2026-11-24", "total_packages": 1, "total_quantity_pairs": 12, "total_unit": "pair"}).json()
    opened = authed_client.patch(f"/api/wholesale/receivings/{rec['receiving_id']}/packages/{rec['packages'][0]['package_id']}", json={"opened": True, "received_on": "2026-11-24", "items": [{"stock_code": "A1001-ALIAS", "description": "Sandal", "product_group": "man", "color_breakdown": "black2s", "quantity": 2, "unit": "set"}]})
    assert opened.status_code == 200, opened.text
    assert authed_client.get(f"/api/wholesale/supplier-vouchers/{voucher['voucher_id']}/receiving-summary").json()["total_received_pairs"] == 0

    alias_list = authed_client.get("/api/wholesale/products?search=A1001-ALIAS").json()
    alias_prod = next(p for p in alias_list if p["stock_code"] == "A1001-ALIAS")
    linked = authed_client.post(f"/api/wholesale/products/{alias_prod['product_id']}/link", json={"target_product_id": prod["product_id"]})
    assert linked.status_code == 200, linked.text
    assert authed_client.get(f"/api/wholesale/supplier-vouchers/{voucher['voucher_id']}/receiving-summary").json()["total_received_pairs"] == 12


def test_change_gate_rejects_transferred_goods_without_changing_records(
    authed_client: TestClient, db_session: Session
) -> None:
    from app.wholesale.models.entities import Receiving
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)
    voucher = authed_client.post("/api/wholesale/supplier-vouchers", json={**_payload(), "receiving_gate": "Gate A"}).json()
    rec = authed_client.post("/api/wholesale/receivings", json={"gate": "Gate A", "received_on": "2026-11-24", "total_packages": 1, "total_quantity_pairs": 0, "total_unit": "set"}).json()
    receiving = db_session.get(Receiving, rec["receiving_id"])
    receiving.voucher_no = voucher["voucher_no"]
    db_session.commit()
    response = authed_client.put(f"/api/wholesale/receivings/{rec['receiving_id']}/packages/batch", json={"packages": [{"package_id": rec["packages"][0]["package_id"], "opened": True, "received_on": "2026-11-24", "items": [{"stock_code": "A1001", "description": "Sandal", "product_group": "man", "color_breakdown": "black2s", "quantity": 2, "unit": "set"}]}]})
    assert response.status_code == 200, response.text
    transfer = authed_client.post("/api/wholesale/stock-transfers", json={"source_kind": "gate", "from_location": "Gate A", "to_location": "Warehouse A", "moved_on": "2026-11-24", "auto_confirm": True, "lines": [{"stock_code": "A1001", "color_breakdown": "black1s", "unit": "set"}]})
    assert transfer.status_code == 201, transfer.text
    result = authed_client.put(f"/api/wholesale/supplier-vouchers/{voucher['voucher_id']}/receiving-gate", json={"gate": "Gate B", "version_id": voucher["version_id"]})
    assert result.status_code == 409
    assert "transferred" in result.json()["detail"].lower()
    db_session.expire_all()
    assert db_session.get(Receiving, rec["receiving_id"]).gate == "Gate A"
    assert authed_client.get(f"/api/wholesale/supplier-vouchers/{voucher['voucher_id']}").json()["receiving_gate"] == "Gate A"


def test_voucher_photos_upload_last_as_cover_set_cover_and_delete(
    authed_client: TestClient, db_session: Session, monkeypatch
) -> None:
    from app.wholesale.routers import supplier_vouchers as voucher_router

    stored: dict[str, bytes] = {}

    class FakeStorage:
        is_configured = True

        def upload_file_bytes(self, data: bytes, key: str, content_type: str = "image/jpeg") -> bool:
            stored[key] = data
            return True

        def delete_file(self, key: str) -> bool:
            stored.pop(key, None)
            return True

    monkeypatch.setattr(voucher_router, "get_storage_service", lambda: FakeStorage())

    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)
    voucher = authed_client.post("/api/wholesale/supplier-vouchers", json=_payload()).json()
    vid = voucher["voucher_id"]
    assert voucher["photo_urls"] == []
    assert voucher["cover_photo_url"] is None

    # Upload first photo -> becomes cover
    r1 = authed_client.post(
        f"/api/wholesale/supplier-vouchers/{vid}/photos",
        files={"file": ("slip1.png", b"png-bytes-1", "image/png")},
    )
    assert r1.status_code == 200, r1.text
    d1 = r1.json()
    assert len(d1["photo_urls"]) == 1
    assert d1["cover_photo_url"] == d1["photo_urls"][-1]

    # Upload second photo -> last uploaded becomes cover
    r2 = authed_client.post(
        f"/api/wholesale/supplier-vouchers/{vid}/photos",
        files={"file": ("customer.jpg", b"jpg-bytes-2", "image/jpeg")},
    )
    assert r2.status_code == 200, r2.text
    d2 = r2.json()
    assert len(d2["photo_urls"]) == 2
    assert d2["cover_photo_url"] == d2["photo_urls"][1]
    assert d2["cover_photo_url"] != d2["photo_urls"][0]

    # Reject non-image file
    bad = authed_client.post(
        f"/api/wholesale/supplier-vouchers/{vid}/photos",
        files={"file": ("note.txt", b"hello", "text/plain")},
    )
    assert bad.status_code == 400

    # Set first photo as cover -> moves it to the end
    r3 = authed_client.put(
        f"/api/wholesale/supplier-vouchers/{vid}/cover-photo",
        json={"image_url": d2["photo_urls"][0]},
    )
    assert r3.status_code == 200, r3.text
    d3 = r3.json()
    assert len(d3["photo_urls"]) == 2
    assert d3["cover_photo_url"] == d3["photo_urls"][-1]
    assert d3["cover_photo_url"].split("?")[0] == d2["photo_urls"][0].split("?")[0]

    # Delete the cover photo -> remaining photo becomes cover
    r4 = authed_client.delete(
        f"/api/wholesale/supplier-vouchers/{vid}/photos",
        params={"image_url": d3["cover_photo_url"]},
    )
    assert r4.status_code == 200, r4.text
    d4 = r4.json()
    assert len(d4["photo_urls"]) == 1
    assert d4["cover_photo_url"] == d4["photo_urls"][0]
    assert len(stored) == 1
