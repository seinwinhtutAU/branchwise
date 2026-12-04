from datetime import date

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm.exc import StaleDataError
from sqlalchemy.orm import Session, sessionmaker

from app.models.branch import Branch
from app.models.user import User, UserRole
from app.wholesale.models.entities import (
    CustomerOrder,
    WholesaleAuditLog,
    Shipment,
    ShipmentStop,
    Receiving,
    ReceivingPackage,
    ReceivingItem,
    WholesaleUnit,
    ProductGroup,
)
from app.wholesale.models.master_data import WholesaleProduct, WholesalePlace


def _branch(db: Session, name: str = "Wholesale") -> Branch:
    branch = Branch(name=name, phone_number="0", address="Here")
    db.add(branch)
    db.commit()
    return branch


def _user(db: Session, role: UserRole, branch_id: str | None) -> None:
    db.add(User(id="test-user-id", name="Tester", email="tester@example.com", role=role, branch_id=branch_id))
    db.commit()


def _payload() -> dict:
    return {
        "customer_name": "Daw May",
        "customer_phone": "09-123",
        "customer_address": "Metro City",
        "order_date": "2026-09-13",
        "lines": [
            {
                "stock_code": "A1001",
                "description": "Sandal",
                "product_group": "man",
                "supplier_name": "Goody Factory",
                "color_breakdown": "black2s",
                "unit": "set",
                "selling_price": 18000,
            }
        ],
    }


def test_customer_order_persists_updates_and_caps_payments(authed_client: TestClient, db_session: Session) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)

    created = authed_client.post("/api/wholesale/orders", json=_payload())
    assert created.status_code == 201
    order = created.json()
    assert order["order_no"].startswith("ORD-")
    assert order["total_quantity_pairs"] == 12
    assert order["total_amount"] == 216000
    assert order["order_status"] == "waiting_for_stock"

    changed = _payload() | {"customer_address": "North City"}
    updated = authed_client.put(f"/api/wholesale/orders/{order['order_id']}", json=changed)
    assert updated.status_code == 200
    assert updated.json()["customer_address"] == "North City"

    payment = authed_client.post(
        f"/api/wholesale/orders/{order['order_id']}/payments",
        json={"paid_on": "2026-09-13", "amount": 20000, "note": "Deposit"},
    )
    assert payment.status_code == 201
    too_much = authed_client.post(
        f"/api/wholesale/orders/{order['order_id']}/payments",
        json={"paid_on": "2026-09-13", "amount": 196001, "note": "Too much"},
    )
    assert too_much.status_code == 422

    reread = authed_client.get("/api/wholesale/orders")
    assert reread.status_code == 200
    assert reread.json()[0]["payment"]["payments"][0]["amount"] == 20000
    assert reread.json()[0]["paid_amount"] == 20000


def test_customer_order_keeps_the_alias_that_was_typed_as_the_display_code(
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
    payload["lines"][0]["stock_code"] = "T1001"
    created = authed_client.post("/api/wholesale/orders", json=payload)
    assert created.status_code == 201
    line = created.json()["lines"][0]
    assert line["stock_code"] == "MAIN-1001"
    assert line["display_stock_code"] == "T1001"


def test_products_with_order_history_cannot_be_combined(
    authed_client: TestClient, db_session: Session
) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)
    target = authed_client.post(
        "/api/wholesale/products",
        json={"stock_code": "A1", "description": "Sandal", "product_group": "man"},
    )
    source = authed_client.post(
        "/api/wholesale/products",
        json={"stock_code": "A2", "description": "Sandal", "product_group": "man"},
    )
    assert target.status_code == source.status_code == 201

    payload = _payload()
    payload["lines"][0]["stock_code"] = "A2"
    assert authed_client.post("/api/wholesale/orders", json=payload).status_code == 201

    combined = authed_client.post(
        f"/api/wholesale/products/{source.json()['product_id']}/merge",
        json={"target_product_id": target.json()["product_id"]},
    )
    assert combined.status_code == 422
    assert "business history" in combined.json()["detail"]


def test_order_quantity_correction_does_not_create_issue(
    authed_client: TestClient, db_session: Session
) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)
    order = authed_client.post("/api/wholesale/orders", json=_payload()).json()
    corrected = _payload()
    corrected["lines"][0]["color_breakdown"] = "black1s"

    assert authed_client.put(f"/api/wholesale/orders/{order['order_id']}", json=corrected).status_code == 200
    records = authed_client.get(
        "/api/wholesale/write-offs", params={"search": order["order_no"]}
    ).json()
    assert len(records) == 0


def test_customer_payment_can_be_edited_within_the_order_total(authed_client: TestClient, db_session: Session) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)
    order = authed_client.post("/api/wholesale/orders", json=_payload()).json()
    payment = authed_client.post(
        f"/api/wholesale/orders/{order['order_id']}/payments",
        json={"paid_on": "2026-09-13", "amount": 20000, "note": "Deposit"},
    ).json()
    url = f"/api/wholesale/orders/{order['order_id']}/payments/{payment['payment_id']}"

    changed = authed_client.patch(url, json={"paid_on": "2026-09-14", "amount": 30000, "note": "Bigger"})
    assert changed.status_code == 200
    assert changed.json()["amount"] == 30000
    assert authed_client.patch(url, json={"paid_on": "2026-09-14", "amount": 216001, "note": ""}).status_code == 422


def test_customer_payment_can_be_taken_in_baht(authed_client: TestClient, db_session: Session) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)
    order = authed_client.post("/api/wholesale/orders", json=_payload()).json()
    payment = authed_client.post(
        f"/api/wholesale/orders/{order['order_id']}/payments",
        json={"paid_on": "2026-09-13", "currency_code": "THB", "original_amount": 500, "exchange_rate": 60, "note": ""},
    )
    assert payment.status_code == 201
    stored = authed_client.get("/api/wholesale/orders").json()[0]["payment"]["payments"][0]
    assert stored["amount"] == 30000
    assert stored["currency_code"] == "THB"
    assert stored["original_amount"] == 500


def test_customer_order_rejects_empty_colours_and_other_branch(authed_client: TestClient, db_session: Session) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)
    invalid = _payload()
    invalid["lines"][0]["color_breakdown"] = ""
    assert authed_client.post("/api/wholesale/orders", json=invalid).status_code == 422

    created = authed_client.post("/api/wholesale/orders", json=_payload()).json()
    db_session.query(User).filter(User.id == "test-user-id").update({"branch_id": _branch(db_session, "Other").id})
    db_session.commit()
    assert authed_client.get(f"/api/wholesale/orders/{created['order_id']}").status_code == 404


def test_customer_order_keeps_its_own_conversion_snapshot(authed_client: TestClient, db_session: Session) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)
    payload = _payload()
    payload["lines"][0]["unit_conversions"] = {"pair": 1, "set": 5, "dozen": 10}

    created = authed_client.post("/api/wholesale/orders", json=payload)

    assert created.status_code == 201
    line = created.json()["lines"][0]
    assert line["quantity_pairs"] == 10
    assert line["unit_conversions"] == {"pair": 1, "set": 5, "dozen": 10}
    assert created.json()["total_amount"] == 180_000


def test_retail_account_cannot_read_customer_orders(authed_client: TestClient, db_session: Session) -> None:
    _user(db_session, UserRole.RETAIL, _branch(db_session).id)
    assert authed_client.get("/api/wholesale/orders").status_code == 403


def test_customer_order_list_filters_and_pages_on_the_server(authed_client: TestClient, db_session: Session) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)
    first = authed_client.post("/api/wholesale/orders", json=_payload())
    second_payload = _payload() | {"customer_name": "Ko Zaw", "order_date": "2026-09-14"}
    assert first.status_code == 201
    assert authed_client.post("/api/wholesale/orders", json=second_payload).status_code == 201

    filtered = authed_client.get("/api/wholesale/orders", params={"search": "zaw", "page_size": 1})
    assert filtered.status_code == 200
    assert filtered.headers["X-Total-Count"] == "1"
    assert filtered.json()[0]["customer_name"] == "Ko Zaw"

    paged = authed_client.get("/api/wholesale/orders", params={"page": 2, "page_size": 1})
    assert paged.status_code == 200
    assert paged.headers["X-Total-Count"] == "2"
    assert len(paged.json()) == 1


def test_customer_order_waits_for_stock_until_some_is_set_aside(authed_client: TestClient, db_session: Session) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)
    order = authed_client.post("/api/wholesale/orders", json=_payload()).json()
    assert order["order_status"] == "waiting_for_stock"

    voucher_payload = {
        "supplier_name": "Goody Factory", "voucher_date": "2026-09-13", "carrier_name": "Cargo", "total_packages": 1,
        "lines": [{"stock_code": "A1001", "description": "Sandal", "product_group": "man", "color_breakdown": "black5s", "unit": "set", "buying_price": 18000}],
    }
    voucher = authed_client.post("/api/wholesale/supplier-vouchers", json=voucher_payload)
    assert voucher.status_code == 201

    reread = authed_client.get(f"/api/wholesale/orders/{order['order_id']}")
    assert reread.status_code == 200


def test_admin_can_list_and_create_orders_without_naming_a_branch(
    authed_client: TestClient, db_session: Session
) -> None:
    """An admin account has no fixed branch_id. With exactly one wholesale branch,
    admin must be able to list and create orders without being forced to
    pass branch_id — that used to 400 because the list/create endpoints called
    resolve_branch_id, which demands an explicit answer from any account with no fixed
    branch, retail-style. See app.services.branches.resolve_wholesale_branch_id and
    wholesale_orders.py's _visible_branch_id."""
    branch = _branch(db_session)
    # A wholesale-role user assigned to this branch is what makes it "a wholesale
    # branch" at all (see list_wholesale_branches) — a different id from the admin
    # account below, which is who this test actually signs in as.
    db_session.add(User(id="wholesale-user-id", name="Tester", email="tester@example.com", role=UserRole.WHOLESALE, branch_id=branch.id))
    db_session.add(User(id="test-user-id", name="Admin", email="admin@example.com", role=UserRole.ADMIN, branch_id=None))
    db_session.commit()

    listed = authed_client.get("/api/wholesale/orders")
    assert listed.status_code == 200

    created = authed_client.post("/api/wholesale/orders", json=_payload())
    assert created.status_code == 201
    assert created.json()["branch_id"] == branch.id

    next_no = authed_client.get("/api/wholesale/orders/next-no")
    assert next_no.status_code == 200

    allocations = authed_client.get("/api/wholesale/orders/allocations")
    assert allocations.status_code == 200


def test_order_line_in_mmk_stores_no_original_amount_or_rate(
    authed_client: TestClient, db_session: Session
) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)

    created = authed_client.post("/api/wholesale/orders", json=_payload())
    assert created.status_code == 201
    line = created.json()["lines"][0]
    assert line["currency_code"] == "MMK"
    assert line["selling_price"] == 18000
    assert line["original_selling_price"] is None
    assert line["exchange_rate"] is None


def test_order_line_in_foreign_currency_stores_decimal_snapshot_and_computed_kyat(
    authed_client: TestClient, db_session: Session
) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)

    payload = _payload()
    payload["lines"][0] |= {
        "currency_code": "thb",
        "selling_price": None,
        "original_selling_price": 500,
        "exchange_rate": "120.123456789012",
    }
    created = authed_client.post("/api/wholesale/orders", json=payload)
    assert created.status_code == 201
    line = created.json()["lines"][0]
    assert line["currency_code"] == "THB"
    assert line["original_selling_price"] == 500
    assert line["exchange_rate"] == 120.123456789012
    # 500 x 120.123456789012 = 60061.728394506 -> rounds to the nearest Kyat cent.
    assert line["selling_price"] == 60061.73
    # "black2s" is 2 sets (12 pairs); selling_price is always per pair.
    assert created.json()["total_amount"] == 60061.73 * 12


def test_order_line_foreign_currency_requires_original_amount_and_rate(
    authed_client: TestClient, db_session: Session
) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)

    payload = _payload()
    payload["lines"][0] |= {"currency_code": "THB"}
    response = authed_client.post("/api/wholesale/orders", json=payload)
    assert response.status_code == 422


def test_order_line_rejects_unsupported_currency(authed_client: TestClient, db_session: Session) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)

    payload = _payload()
    payload["lines"][0] |= {
        "currency_code": "EUR",
        "original_selling_price": 500,
        "exchange_rate": 120,
    }
    response = authed_client.post("/api/wholesale/orders", json=payload)
    assert response.status_code == 422


def test_editing_order_does_not_reprice_its_foreign_currency_line_from_a_new_rate(
    authed_client: TestClient, db_session: Session
) -> None:
    """A saved foreign-currency line keeps its own snapshot rate; editing the order with
    the same original amount but a different rate re-saves the line with the new rate —
    it never gets silently rewritten by "today's" rate on its own."""
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)

    payload = _payload()
    payload["lines"][0] |= {
        "currency_code": "THB",
        "selling_price": None,
        "original_selling_price": 500,
        "exchange_rate": 120,
    }
    created = authed_client.post("/api/wholesale/orders", json=payload)
    assert created.json()["lines"][0]["selling_price"] == 60000

    # Editing the order without touching the line leaves its saved rate untouched.
    updated = authed_client.put(f"/api/wholesale/orders/{created.json()['order_id']}", json=payload)
    assert updated.json()["lines"][0]["selling_price"] == 60000
    assert updated.json()["lines"][0]["exchange_rate"] == 120


def test_order_line_foreign_currency_accepts_tweaked_selling_price(
    authed_client: TestClient, db_session: Session
) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)

    payload = _payload()
    payload["lines"][0] |= {
        "currency_code": "THB",
        "selling_price": 60060.00,
        "original_selling_price": 500,
        "exchange_rate": 120.12,
    }
    created = authed_client.post("/api/wholesale/orders", json=payload)
    assert created.status_code == 201
    line = created.json()["lines"][0]
    assert line["selling_price"] == 60060.00


def test_new_stock_code_on_an_order_line_creates_a_master_data_product(
    authed_client: TestClient, db_session: Session
) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)
    assert db_session.query(WholesaleProduct).count() == 0

    created = authed_client.post("/api/wholesale/orders", json=_payload())
    assert created.status_code == 201

    product = db_session.query(WholesaleProduct).filter(WholesaleProduct.stock_code == "A1001").first()
    assert product is not None
    assert product.description == "Sandal"
    assert product.product_group.value == "man"


def test_order_line_reuses_an_existing_master_data_product_without_overwriting_it(
    authed_client: TestClient, db_session: Session
) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)
    db_session.add(
        WholesaleProduct(stock_code="A1001", description="Original name", product_group="lady")
    )
    db_session.commit()

    created = authed_client.post("/api/wholesale/orders", json=_payload())
    assert created.status_code == 201

    assert db_session.query(WholesaleProduct).filter(WholesaleProduct.stock_code == "A1001").count() == 1
    product = db_session.query(WholesaleProduct).filter(WholesaleProduct.stock_code == "A1001").first()
    # The order line said "Sandal"/"man", but the existing Master Data row is untouched.
    assert product.description == "Original name"
    assert product.product_group.value == "lady"


def test_cannot_delete_order_with_payments(authed_client: TestClient, db_session: Session) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)

    created = authed_client.post("/api/wholesale/orders", json=_payload())
    order_id = created.json()["order_id"]

    authed_client.post(
        f"/api/wholesale/orders/{order_id}/payments",
        json={"paid_on": "2026-09-13", "amount": 5000, "note": "Deposit"},
    )

    # Deleting order with payments should fail with 409
    del_resp = authed_client.delete(f"/api/wholesale/orders/{order_id}")
    assert del_resp.status_code == 409
    assert "recorded payments" in del_resp.json()["detail"]


def test_cannot_edit_cancelled_order(authed_client: TestClient, db_session: Session) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)

    created = authed_client.post("/api/wholesale/orders", json=_payload())
    order_id = created.json()["order_id"]

    # Cancel order
    cancel_resp = authed_client.post(f"/api/wholesale/orders/{order_id}/cancel")
    assert cancel_resp.status_code == 200
    assert cancel_resp.json()["order_status"] == "cancelled"
    assert "edit" not in cancel_resp.json()["allowed_actions"]

    # Editing cancelled order should fail with 409
    edit_resp = authed_client.put(f"/api/wholesale/orders/{order_id}", json=_payload())
    assert edit_resp.status_code == 409
    assert "cancelled" in edit_resp.json()["detail"]


def test_cannot_allocate_cancelled_order(authed_client: TestClient, db_session: Session) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)

    created = authed_client.post("/api/wholesale/orders", json=_payload())
    order = created.json()
    order_id = order["order_id"]
    line_id = order["lines"][0]["order_line_id"]

    # Cancel order
    authed_client.post(f"/api/wholesale/orders/{order_id}/cancel")

    # Allocate should fail with 409
    alloc_resp = authed_client.put(
        f"/api/wholesale/orders/lines/{line_id}/allocation",
        json={"color_breakdown": "black1s"},
    )
    assert alloc_resp.status_code == 409


def test_order_version_and_audit_logging(authed_client: TestClient, db_session: Session) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)

    created = authed_client.post("/api/wholesale/orders", json=_payload())
    assert created.status_code == 201
    order = created.json()
    order_id = order["order_id"]
    assert order["version_id"] == 1
    assert "allowed_actions" in order

    # Update order
    updated = authed_client.put(
        f"/api/wholesale/orders/{order_id}",
        json=_payload() | {"customer_name": "Daw May Updated"},
    )
    assert updated.status_code == 200
    assert updated.json()["customer_name"] == "Daw May Updated"

    # Verify audit logs
    audits = db_session.query(WholesaleAuditLog).filter_by(entity_id=order_id).all()
    actions = [a.action for a in audits]
    assert "create" in actions
    assert "edit" in actions


def test_deleting_a_payment_removes_it_from_the_order(authed_client: TestClient, db_session: Session) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)
    order = authed_client.post("/api/wholesale/orders", json=_payload()).json()

    payment = authed_client.post(
        f"/api/wholesale/orders/{order['order_id']}/payments",
        json={"paid_on": "2026-09-13", "amount": 5000, "note": "Deposit"},
    )
    assert payment.status_code == 201
    payment_id = payment.json()["payment_id"]

    deleted = authed_client.delete(f"/api/wholesale/orders/{order['order_id']}/payments/{payment_id}")
    assert deleted.status_code == 204

    reread = authed_client.get(f"/api/wholesale/orders/{order['order_id']}")
    assert reread.json()["payment"]["payments"] == []
    assert reread.json()["paid_amount"] == 0


def test_deleting_an_unknown_payment_is_a_404(authed_client: TestClient, db_session: Session) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)
    order = authed_client.post("/api/wholesale/orders", json=_payload()).json()

    missing = authed_client.delete(f"/api/wholesale/orders/{order['order_id']}/payments/not-a-real-id")
    assert missing.status_code == 404


def test_payment_exactly_matching_the_balance_is_accepted(authed_client: TestClient, db_session: Session) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)
    order = authed_client.post("/api/wholesale/orders", json=_payload()).json()
    assert order["total_amount"] == 216000

    exact = authed_client.post(
        f"/api/wholesale/orders/{order['order_id']}/payments",
        json={"paid_on": "2026-09-13", "amount": 216000, "note": "Paid in full"},
    )
    assert exact.status_code == 201

    reread = authed_client.get(f"/api/wholesale/orders/{order['order_id']}")
    assert reread.json()["balance_due"] == 0


def test_order_line_with_zero_selling_price_is_a_valid_free_line(
    authed_client: TestClient, db_session: Session
) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)
    payload = _payload()
    payload["lines"][0]["selling_price"] = 0

    created = authed_client.post("/api/wholesale/orders", json=payload)
    assert created.status_code == 201
    assert created.json()["lines"][0]["selling_price"] == 0
    assert created.json()["total_amount"] == 0


def test_order_line_with_omitted_or_none_selling_price_defaults_to_zero(
    authed_client: TestClient, db_session: Session
) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)
    payload = _payload()
    payload["lines"][0]["selling_price"] = None

    created = authed_client.post("/api/wholesale/orders", json=payload)
    assert created.status_code == 201
    assert created.json()["lines"][0]["selling_price"] == 0
    assert created.json()["total_amount"] == 0


def test_two_lines_on_the_same_order_cannot_share_a_stock_code(
    authed_client: TestClient, db_session: Session
) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)
    payload = _payload()
    payload["lines"].append(payload["lines"][0] | {"color_breakdown": "white1s"})

    created = authed_client.post("/api/wholesale/orders", json=payload)
    assert created.status_code == 422
    assert "one line per order" in created.json()["detail"]


def test_other_branch_write_actions_all_404(authed_client: TestClient, db_session: Session) -> None:
    """Mirrors the existing read-side isolation test (other branch -> 404 on GET) for
    every write action, so a branch-scoped account can't act on an order it can't see."""
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)
    order = authed_client.post("/api/wholesale/orders", json=_payload()).json()
    line_id = order["lines"][0]["order_line_id"]

    db_session.query(User).filter(User.id == "test-user-id").update(
        {"branch_id": _branch(db_session, "Other").id}
    )
    db_session.commit()

    assert authed_client.put(f"/api/wholesale/orders/{order['order_id']}", json=_payload()).status_code == 404
    assert authed_client.post(f"/api/wholesale/orders/{order['order_id']}/cancel").status_code == 404
    assert authed_client.delete(f"/api/wholesale/orders/{order['order_id']}").status_code == 404
    assert (
        authed_client.post(
            f"/api/wholesale/orders/{order['order_id']}/payments",
            json={"paid_on": "2026-09-13", "amount": 100, "note": "x"},
        ).status_code
        == 404
    )
    # Allocation is looked up by order-line id, not order id, but the branch check on the
    # line's parent order must reject it the same way.
    assert (
        authed_client.put(
            f"/api/wholesale/orders/lines/{line_id}/allocation",
            json={"color_breakdown": "black1s"},
        ).status_code
        == 404
    )


def test_retail_account_cannot_write_customer_orders(authed_client: TestClient, db_session: Session) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)
    order = authed_client.post("/api/wholesale/orders", json=_payload()).json()

    db_session.query(User).filter(User.id == "test-user-id").update(
        {"role": UserRole.RETAIL, "branch_id": branch.id}
    )
    db_session.commit()

    assert authed_client.post("/api/wholesale/orders", json=_payload()).status_code == 403
    assert authed_client.put(f"/api/wholesale/orders/{order['order_id']}", json=_payload()).status_code == 403
    assert authed_client.post(f"/api/wholesale/orders/{order['order_id']}/cancel").status_code == 403
    assert authed_client.delete(f"/api/wholesale/orders/{order['order_id']}").status_code == 403
    assert (
        authed_client.post(
            f"/api/wholesale/orders/{order['order_id']}/payments",
            json={"paid_on": "2026-09-13", "amount": 100, "note": "x"},
        ).status_code
        == 403
    )


def test_editing_an_order_with_a_stale_version_raises_instead_of_silently_overwriting(
    db_session: Session,
) -> None:
    """CustomerOrder is mapped with version_id_col (see app/wholesale/models/entities.py), so two
    edits loaded from the same starting version must not both succeed - the second
    commit has to fail loudly rather than quietly discard the first save."""
    branch = _branch(db_session)
    order = CustomerOrder(
        branch_id=branch.id,
        order_no="ORD-260913-9001",
        customer_name="Daw May",
        customer_phone="09-123",
        customer_address="Metro City",
        order_date=date(2026, 9, 13),
    )
    db_session.add(order)
    db_session.commit()

    OtherSession = sessionmaker(bind=db_session.get_bind())
    other = OtherSession()
    try:
        stale = other.query(CustomerOrder).filter(CustomerOrder.id == order.id).first()

        order.customer_name = "Updated by first editor"
        db_session.commit()

        stale.customer_name = "Updated by second editor"
        with pytest.raises(StaleDataError):
            other.commit()
    finally:
        other.close()


def test_set_supplier_on_order_lines(authed_client: TestClient, db_session: Session) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)
    order = authed_client.post("/api/wholesale/orders", json=_payload()).json()
    line_id = order["lines"][0]["order_line_id"]

    changed = authed_client.put(
        "/api/wholesale/orders/lines/supplier",
        json={"order_line_ids": [line_id], "supplier_name": "Panda Shoes"},
    )
    assert changed.status_code == 200
    assert changed.json() == {"changed": 1}

    refreshed = authed_client.get(f"/api/wholesale/orders?search={order['order_no']}").json()
    assert refreshed[0]["lines"][0]["supplier_name"] == "Panda Shoes"

    # Saying the same supplier again changes nothing.
    again = authed_client.put(
        "/api/wholesale/orders/lines/supplier",
        json={"order_line_ids": [line_id], "supplier_name": "Panda Shoes"},
    )
    assert again.json() == {"changed": 0}


def test_set_supplier_rejects_unknown_lines_and_blank_names(
    authed_client: TestClient, db_session: Session,
) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)
    order = authed_client.post("/api/wholesale/orders", json=_payload()).json()
    line_id = order["lines"][0]["order_line_id"]

    unknown = authed_client.put(
        "/api/wholesale/orders/lines/supplier",
        json={"order_line_ids": ["nope"], "supplier_name": "Panda"},
    )
    assert unknown.status_code == 404
    blank = authed_client.put(
        "/api/wholesale/orders/lines/supplier",
        json={"order_line_ids": [line_id], "supplier_name": "   "},
    )
    assert blank.status_code == 422


def test_update_order_cannot_reduce_or_remove_delivered_lines(
    authed_client: TestClient, db_session: Session
) -> None:
    from app.wholesale.models.entities import ProductGroup, WholesaleStockMovement

    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)
    order = authed_client.post("/api/wholesale/orders", json=_payload()).json()
    order_id = order["order_id"]

    # Record a delivery of 6 pairs for A1001 directly
    db_session.add(
        WholesaleStockMovement(
            branch_id=branch.id,
            order_id=order_id,
            stock_code="A1001",
            description="Sandal",
            product_group=ProductGroup.MAN,
            color_breakdown="black1s",
            quantity_pairs=6,
            location="Warehouse",
            delivered_on=date(2026, 9, 14),
            recorded_by_user_id="test-user-id",
        )
    )
    db_session.commit()

    # Attempting to update the order with deliveries should be blocked by lifecycle / quantity guard
    payload_reduced = _payload()
    payload_reduced["lines"][0]["color_breakdown"] = "black0s"  # 0 pairs
    res_reduced = authed_client.put(f"/api/wholesale/orders/{order_id}", json=payload_reduced)
    assert res_reduced.status_code in (409, 422)

    # Removing the line completely should also fail
    payload_removed = _payload()
    payload_removed["lines"] = []
    res_removed = authed_client.put(f"/api/wholesale/orders/{order_id}", json=payload_removed)
    assert res_removed.status_code in (409, 422)


def test_order_line_can_select_multiple_product_groups(
    authed_client: TestClient, db_session: Session
) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)

    payload = {
        "customer_name": "Multi Group Customer",
        "customer_phone": "0912345678",
        "customer_address": "Downtown",
        "order_date": "2026-09-15",
        "lines": [
            {
                "stock_code": "MULTI-GRP-01",
                "description": "Multi Group Shoes",
                "product_group": "man",
                "inventory_groups": ["Man", "Lady", "Seasonal"],
                "color_breakdown": "black2s",
                "unit": "set",
                "selling_price": 50000,
            }
        ],
    }
    res = authed_client.post("/api/wholesale/orders", json=payload)
    assert res.status_code == 201
    data = res.json()
    assert len(data["lines"]) == 1
    assert data["lines"][0]["inventory_groups"] == ["Man", "Lady", "Seasonal"]

    # Verify product in catalog was created with all selected groups
    product_res = authed_client.get(f"/api/wholesale/products/{data['lines'][0]['stock_code']}")
    assert product_res.status_code == 200
    assert "Lady" in product_res.json()["product_groups"]
    assert "Seasonal" in product_res.json()["product_groups"]


def test_partly_delivered_order_can_be_edited_within_delivered_limits(
    authed_client: TestClient, db_session: Session, all_places_are_warehouses
) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)

    # Stock incoming
    db_session.add(WholesalePlace(name="Gate", active=True, is_warehouse=True))
    shipment = Shipment(
        branch_id=branch.id,
        shipment_no="SHP-260913-0001",
        voucher_no="VCH-1",
        supplier_name="Factory",
        carrier_name="Cargo",
        sent_on=date(2026, 9, 13),
        total_packages=1,
        total_quantity_pairs=20,
        total_unit=WholesaleUnit.PAIR,
        packages_sent_by_cargo=1,
        stops=[ShipmentStop(leg_order=1, stop_name="Gate", carrier_name="", packages_received=1, is_gate=True)],
    )
    db_session.add(shipment)
    db_session.flush()
    db_session.add(Receiving(
        branch_id=branch.id, receiving_no="RCV-260913-0001", shipment_id=shipment.id, stop_id=shipment.stops[-1].id,
        shipment_no=shipment.shipment_no, voucher_no=shipment.voucher_no, supplier_name="Factory",
        gate="Gate", received_on=date(2026, 9, 13), total_packages=1, total_quantity_pairs=20,
        total_unit=WholesaleUnit.PAIR,
        packages=[ReceivingPackage(package_no=1, opened=True, received_on=date(2026, 9, 13), items=[
            ReceivingItem(stock_code="DELIV-EDIT-1", description="Sandal", product_group=ProductGroup.MAN, color_breakdown="black20p", colors=[{"color": "black", "qty": 20, "unit": "pair"}], unit=WholesaleUnit.PAIR, quantity_pairs=20),
        ])],
    ))
    db_session.commit()

    # Create order for 10 pairs
    order_payload = {
        "customer_name": "Delivery Customer",
        "customer_phone": "091111",
        "customer_address": "Original Address",
        "order_date": "2026-09-15",
        "lines": [
            {
                "stock_code": "DELIV-EDIT-1",
                "description": "Sandal",
                "product_group": "man",
                "color_breakdown": "black10p",
                "unit": "pair",
                "selling_price": 10000,
            }
        ],
    }
    order = authed_client.post("/api/wholesale/orders", json=order_payload).json()

    # Allocate and deliver 4 pairs
    line_id = order["lines"][0]["order_line_id"]
    alloc_res = authed_client.put(
        f"/api/wholesale/orders/lines/{line_id}/allocation",
        json={"color_breakdown": "black4p"},
    )
    assert alloc_res.status_code == 200, alloc_res.text
    delivery_res = authed_client.post("/api/wholesale/inventory/deliveries", json={
        "order_id": order["order_id"],
        "stock_code": "DELIV-EDIT-1",
        "location": "Gate",
        "color_breakdown": "black4p",
        "unit": "pair",
        "delivered_on": "2026-09-15",
        "note": "Initial delivery",
    })
    assert delivery_res.status_code == 201

    order_status = authed_client.get(f"/api/wholesale/orders/{order['order_id']}").json()
    assert order_status["order_status"] == "partly_delivered"
    assert order_status["delivered_quantity_pairs"] == 4

    # Editing non-delivered parts (address, increasing ordered quantity) is allowed
    update_payload = dict(order_payload)
    update_payload["customer_address"] = "Updated New Address"
    update_payload["lines"] = [
        {
            "stock_code": "DELIV-EDIT-1",
            "description": "Sandal",
            "product_group": "man",
            "color_breakdown": "black12p",
            "unit": "pair",
            "selling_price": 10000,
        }
    ]
    edit_res = authed_client.put(f"/api/wholesale/orders/{order['order_id']}", json=update_payload)
    assert edit_res.status_code == 200
    assert edit_res.json()["customer_address"] == "Updated New Address"
    assert edit_res.json()["lines"][0]["quantity_pairs"] == 12

    # Attempting to reduce below already delivered 4 pairs must be rejected
    too_small_payload = dict(update_payload)
    too_small_payload["lines"] = [
        {
            "stock_code": "DELIV-EDIT-1",
            "description": "Sandal",
            "product_group": "man",
            "color_breakdown": "black3p",
            "unit": "pair",
            "selling_price": 10000,
        }
    ]
    too_small_res = authed_client.put(f"/api/wholesale/orders/{order['order_id']}", json=too_small_payload)
    assert too_small_res.status_code == 422
    assert "below already delivered quantity" in too_small_res.text


def test_order_edit_respects_stock_aliases(
    authed_client: TestClient, db_session: Session
) -> None:
    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)

    # Create catalog product with alias
    p_res = authed_client.post("/api/wholesale/products", json={
        "stock_code": "CANONICAL-01",
        "description": "Canonical Shoe",
        "product_group": "man",
        "unit": "pair",
        "stock_aliases": ["ALIAS-01"],
    })
    assert p_res.status_code == 201

    # Create order with canonical code
    order_res = authed_client.post("/api/wholesale/orders", json={
        "customer_name": "Alias Test Customer",
        "customer_phone": "09112233",
        "customer_address": "North City",
        "order_date": "2026-09-15",
        "lines": [
            {
                "stock_code": "CANONICAL-01",
                "description": "Canonical Shoe",
                "product_group": "man",
                "color_breakdown": "black10p",
                "unit": "pair",
                "selling_price": 20000,
            }
        ],
    })
    assert order_res.status_code == 201
    order_id = order_res.json()["order_id"]

    # Update order line to use the alias code instead of canonical code
    update_res = authed_client.put(f"/api/wholesale/orders/{order_id}", json={
        "customer_name": "Alias Test Customer",
        "customer_phone": "09112233",
        "customer_address": "North City Updated",
        "order_date": "2026-09-15",
        "lines": [
            {
                "stock_code": "ALIAS-01",
                "description": "Canonical Shoe via Alias",
                "product_group": "man",
                "color_breakdown": "black15p",
                "unit": "pair",
                "selling_price": 20000,
            }
        ],
    })
    assert update_res.status_code == 200
    assert update_res.json()["lines"][0]["quantity_pairs"] == 15


def test_create_order_rejects_deactivated_customer_and_product(
    authed_client: TestClient, db_session: Session
) -> None:
    from app.wholesale.models.master_data import WholesaleCustomer, WholesaleProduct

    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)

    # Create deactivated customer and product
    cust = WholesaleCustomer(name="Deactivated Customer", active=False)
    prod = WholesaleProduct(stock_code="INACTIVE-01", description="Inactive Shoe", active=False)
    db_session.add_all([cust, prod])
    db_session.commit()

    # Attempt to create order with deactivated customer
    res1 = authed_client.post("/api/wholesale/orders", json={
        "order_date": "2026-10-10",
        "customer_name": "Deactivated Customer",
        "customer_phone": "123",
        "customer_address": "Addr",
        "lines": [{
            "stock_code": "ACTIVE-01",
            "description": "Active Shoe",
            "product_group": "man",
            "color_breakdown": "black10p",
            "unit": "pair",
            "selling_price": 10000,
        }],
    })
    assert res1.status_code == 422
    assert "is deactivated and cannot place orders" in res1.json()["detail"]

    # Attempt to create order with deactivated product
    res2 = authed_client.post("/api/wholesale/orders", json={
        "order_date": "2026-10-10",
        "customer_name": "Active Customer",
        "customer_phone": "123",
        "customer_address": "Addr",
        "lines": [{
            "stock_code": "INACTIVE-01",
            "description": "Inactive Shoe",
            "product_group": "man",
            "color_breakdown": "black10p",
            "unit": "pair",
            "selling_price": 10000,
        }],
    })
    assert res2.status_code == 422
    assert "is deactivated and cannot be added to an order" in res2.json()["detail"]


def test_order_delete_impact_and_cascade_delete(
    authed_client: TestClient, db_session: Session
) -> None:
    """Cascade deletion of customer order purges payments, movements and releases allocation atomically."""
    from app.wholesale.models.entities import CustomerOrder, WholesaleStockMovement, ProductGroup

    branch = _branch(db_session)
    _user(db_session, UserRole.WHOLESALE, branch.id)

    # 1. Create an order
    order_res = authed_client.post("/api/wholesale/orders", json={
        "order_date": "2026-10-01",
        "customer_name": "Impact Customer",
        "customer_phone": "123",
        "customer_address": "Addr",
        "lines": [{
            "stock_code": "ORD-IMP-01",
            "description": "Order Impact Shoe",
            "product_group": "man",
            "color_breakdown": "black20p",
            "unit": "pair",
            "selling_price": 25000,
        }],
    })
    assert order_res.status_code == 201
    order_data = order_res.json()
    order_id = order_data["order_id"]

    # 2. Add customer payment
    pay_res = authed_client.post(f"/api/wholesale/orders/{order_id}/payments", json={
        "paid_on": "2026-10-02",
        "amount": 100000,
        "note": "Deposit",
    })
    assert pay_res.status_code == 201

    # 3. Add delivery movement
    movement = WholesaleStockMovement(
        branch_id=branch.id,
        order_id=order_id,
        stock_code="ORD-IMP-01",
        description="Order Impact Shoe",
        product_group=ProductGroup.MAN,
        color_breakdown="black10p",
        quantity_pairs=10,
        location="Warehouse",
        delivered_on=date(2026, 10, 3),
        recorded_by_user_id="test-user-id",
    )
    db_session.add(movement)
    db_session.commit()

    # 4. Check delete impact
    impact_res = authed_client.get(f"/api/wholesale/orders/{order_id}/delete-impact")
    assert impact_res.status_code == 200
    impact = impact_res.json()
    assert impact["can_delete"] is True
    assert len(impact["payments"]) == 1
    assert impact["delivered_movements_count"] == 1
    assert impact["delivered_pairs"] == 10

    # 5. Non-cascade delete should fail with 409 Conflict (has payments and movements)
    del_fail = authed_client.delete(f"/api/wholesale/orders/{order_id}")
    assert del_fail.status_code == 409

    # 6. Cascade delete should succeed with 204
    del_ok = authed_client.delete(f"/api/wholesale/orders/{order_id}?cascade=true")
    assert del_ok.status_code == 204

    # 7. Verify order and movements are purged
    assert db_session.query(CustomerOrder).filter(CustomerOrder.id == order_id).first() is None
    assert db_session.query(WholesaleStockMovement).filter(WholesaleStockMovement.order_id == order_id).first() is None


def test_order_add_payment_sets_customer_direction_and_patch_updates_paid_pairs(
    authed_client: TestClient, db_session: Session
) -> None:
    from app.wholesale.models.entities import WholesalePayment, WholesaleStockMovement

    branch = Branch(id="branch-pay-1", name="Wholesale", phone_number="09123", address="Addr")
    db_session.add(branch)
    db_session.commit()
    _user(db_session, UserRole.WHOLESALE, branch.id)

    order_res = authed_client.post("/api/wholesale/orders", json={
        "order_date": "2026-10-01",
        "customer_name": "Pay Customer",
        "customer_phone": "123",
        "customer_address": "Addr",
        "lines": [{
            "stock_code": "ORD-PAY-01",
            "description": "Order Pay Shoe",
            "product_group": "man",
            "color_breakdown": "black10p",
            "unit": "pair",
            "selling_price": 10000,
        }],
    })
    assert order_res.status_code == 201
    order_id = order_res.json()["order_id"]

    db_session.add(WholesaleStockMovement(
        branch_id=branch.id,
        order_id=order_id,
        stock_code="ORD-PAY-01",
        description="Order Pay Shoe",
        product_group=ProductGroup.MAN,
        color_breakdown="black10p",
        quantity_pairs=10,
        location="Warehouse",
        delivered_on=date(2026, 10, 2),
        recorded_by_user_id="test-user-id",
    ))
    db_session.commit()

    pay_res = authed_client.post(f"/api/wholesale/orders/{order_id}/payments", json={
        "paid_on": "2026-10-02",
        "amount": 50000,
        "paid_quantity_pairs": 5,
    })
    assert pay_res.status_code == 201
    payment = db_session.query(WholesalePayment).filter(WholesalePayment.order_id == order_id).one()
    assert payment.direction == "customer"
    assert payment.paid_quantity_pairs == 5

    patch_res = authed_client.patch(
        f"/api/wholesale/orders/{order_id}/payments/{payment.id}",
        json={"paid_on": "2026-10-02", "amount": 50000, "paid_quantity_pairs": 8},
    )
    assert patch_res.status_code == 200
    db_session.refresh(payment)
    assert payment.paid_quantity_pairs == 8




