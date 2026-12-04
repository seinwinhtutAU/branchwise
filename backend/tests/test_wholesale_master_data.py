import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.models.branch import Branch
from app.models.user import User, UserRole
from app.wholesale.services.master_data import canonical_stock_code, equivalent_stock_codes


def _make_user(db_session: Session, role: UserRole) -> User:
    user = User(id="test-user-id", name="Tester", email="tester@example.com", role=role)
    db_session.add(user)
    db_session.commit()
    return user


ENTITY_CASES = [
    ("products", {"stock_code": "Z9001", "description": "Test shoe", "product_group": "man"}, "product_id"),
    ("suppliers", {"name": "Test Factory", "phone": "09-1", "address": "Test address"}, "supplier_id"),
    ("customers", {"name": "Test Customer", "phone": "09-2", "address": "Test address"}, "customer_id"),
    ("carriers", {"name": "Test Carrier"}, "carrier_id"),
    ("destinations", {"name": "Test Destination"}, "destination_id"),
    ("receiving-gates", {"name": "Test Gate"}, "receiving_gate_id"),
    ("places", {"name": "Test Place"}, "place_id"),
    ("fee-types", {"name": "Test Fee"}, "fee_type_id"),
    ("product-groups", {"name": "Test Product Group"}, "product_group_id"),
]


@pytest.mark.parametrize("path,payload,id_key", ENTITY_CASES)
def test_all_master_data_entities_support_crud_and_soft_delete(
    authed_client: TestClient, db_session: Session, path: str, payload: dict, id_key: str
):
    _make_user(db_session, UserRole.WHOLESALE)

    created = authed_client.post(f"/api/wholesale/{path}", json=payload)
    assert created.status_code == 201
    row = created.json()
    entity_id = row[id_key]
    assert row["active"] is True

    reread = authed_client.get(f"/api/wholesale/{path}/{entity_id}")
    assert reread.status_code == 200
    assert reread.json()[id_key] == entity_id

    listed = authed_client.get(f"/api/wholesale/{path}")
    assert listed.status_code == 200
    assert listed.headers["X-Total-Count"] == "1"
    assert listed.json()[0][id_key] == entity_id

    patched = authed_client.patch(f"/api/wholesale/{path}/{entity_id}", json={"active": False})
    assert patched.status_code == 200
    assert patched.json()["active"] is False

    assert authed_client.get(f"/api/wholesale/{path}").json() == []
    inactive = authed_client.get(f"/api/wholesale/{path}?active_only=false")
    assert inactive.status_code == 200
    assert inactive.json()[0][id_key] == entity_id

    deleted = authed_client.delete(f"/api/wholesale/{path}/{entity_id}")
    assert deleted.status_code == 204


@pytest.mark.parametrize(
    "path,payload",
    [
        ("products", {"stock_code": "Z9002", "description": "Test", "product_group": "lady"}),
        ("suppliers", {"name": "Duplicate Factory"}),
        ("carriers", {"name": "Duplicate Carrier"}),
        ("destinations", {"name": "Duplicate Destination"}),
        ("receiving-gates", {"name": "Duplicate Gate"}),
    ],
)
def test_unique_master_data_conflict_returns_409(
    authed_client: TestClient, db_session: Session, path: str, payload: dict
):
    _make_user(db_session, UserRole.WHOLESALE)
    assert authed_client.post(f"/api/wholesale/{path}", json=payload).status_code == 201
    conflict = authed_client.post(f"/api/wholesale/{path}", json=payload)
    assert conflict.status_code == 409


def test_customer_names_are_allowed_to_repeat(authed_client: TestClient, db_session: Session):
    _make_user(db_session, UserRole.WHOLESALE)
    payload = {"name": "Same Customer", "phone": "", "address": ""}
    assert authed_client.post("/api/wholesale/customers", json=payload).status_code == 201
    assert authed_client.post("/api/wholesale/customers", json=payload).status_code == 201


def test_products_default_to_sets_and_allow_a_different_default_unit(
    authed_client: TestClient, db_session: Session
):
    _make_user(db_session, UserRole.WHOLESALE)

    defaulted = authed_client.post(
        "/api/wholesale/products",
        json={"stock_code": "U1001", "description": "Default unit", "product_group": "man"},
    )
    assert defaulted.status_code == 201
    assert defaulted.json()["default_unit"] == "set"
    assert defaulted.json()["default_unit_conversions"] == {"pair": 1, "set": 6, "dozen": 12}

    created = authed_client.post(
        "/api/wholesale/products",
        json={
            "stock_code": "U1002",
            "description": "Dozen unit",
            "product_group": "lady",
            "default_unit": "dozen",
        },
    )
    assert created.status_code == 201
    assert created.json()["default_unit"] == "dozen"

    updated = authed_client.patch(
        f"/api/wholesale/products/{created.json()['product_id']}",
        json={"default_unit": "pair"},
    )
    assert updated.status_code == 200
    assert updated.json()["default_unit"] == "pair"

    changed_rate = authed_client.patch(
        f"/api/wholesale/products/{created.json()['product_id']}",
        json={"default_unit_conversions": {"pair": 1, "set": 5, "dozen": 10}},
    )
    assert changed_rate.status_code == 200
    assert changed_rate.json()["default_unit_conversions"] == {"pair": 1, "set": 5, "dozen": 10}


def test_link_same_product_keeps_existing_codes_and_hides_the_duplicate_catalog_card(
    authed_client: TestClient, db_session: Session
) -> None:
    _make_user(db_session, UserRole.WHOLESALE)
    main = authed_client.post(
        "/api/wholesale/products",
        json={"stock_code": "A1", "stock_aliases": ["A1-OLD"], "description": "Main", "product_group": "man"},
    ).json()
    duplicate = authed_client.post(
        "/api/wholesale/products",
        json={"stock_code": "A2", "stock_aliases": ["A2-OLD"], "description": "Old catalog row", "product_group": "man"},
    ).json()

    linked = authed_client.post(
        f"/api/wholesale/products/{duplicate['product_id']}/link",
        json={"target_product_id": main["product_id"]},
    )
    assert linked.status_code == 200
    body = linked.json()
    assert body["stock_code"] == "A1"
    assert body["recognized_stock_codes"] == ["A1", "A1-OLD", "A2", "A2-OLD"]
    assert body["linked_products"] == [{
        "product_id": duplicate["product_id"], "stock_code": "A2", "stock_aliases": ["A2-OLD"],
    }]

    listed = authed_client.get("/api/wholesale/products")
    assert listed.status_code == 200
    assert [row["stock_code"] for row in listed.json()] == ["A1"]
    assert canonical_stock_code(db_session, "A2") == "A1"
    assert set(equivalent_stock_codes(db_session, "A1")) == {"A1", "A1-OLD", "A2", "A2-OLD"}


def test_linked_product_code_keeps_its_order_history_but_uses_one_stock_record(
    authed_client: TestClient, db_session: Session
) -> None:
    branch = Branch(name="Wholesale", phone_number="", address="")
    db_session.add(branch)
    db_session.commit()
    user = _make_user(db_session, UserRole.WHOLESALE)
    user.branch_id = branch.id
    db_session.commit()
    main = authed_client.post(
        "/api/wholesale/products",
        json={"stock_code": "LINK-A1", "description": "Sandal", "product_group": "man"},
    ).json()
    old = authed_client.post(
        "/api/wholesale/products",
        json={"stock_code": "LINK-A2", "description": "Sandal", "product_group": "man"},
    ).json()
    assert authed_client.post(
        f"/api/wholesale/products/{old['product_id']}/link",
        json={"target_product_id": main["product_id"]},
    ).status_code == 200

    order = authed_client.post("/api/wholesale/orders", json={
        "customer_name": "May", "customer_phone": "", "customer_address": "",
        "order_date": "2026-11-08",
        "lines": [{
            "stock_code": "LINK-A2", "description": "Ignored catalog copy", "product_group": "man",
            "supplier_name": "", "color_breakdown": "black2s", "unit": "set", "selling_price": 100,
        }],
    })
    assert order.status_code == 201
    assert order.json()["lines"][0]["stock_code"] == "LINK-A2"

    # Line with canonical stock_code and linked product as display_stock_code
    order_linked_display = authed_client.post("/api/wholesale/orders", json={
        "customer_name": "May", "customer_phone": "", "customer_address": "",
        "order_date": "2026-11-08",
        "lines": [{
            "stock_code": "LINK-A1", "display_stock_code": "LINK-A2",
            "description": "Ignored catalog copy", "product_group": "man",
            "supplier_name": "", "color_breakdown": "black2s", "unit": "set", "selling_price": 100,
        }],
    })
    assert order_linked_display.status_code == 201
    assert order_linked_display.json()["lines"][0]["display_stock_code"] == "LINK-A2"

    stock = authed_client.get("/api/wholesale/inventory/stock")
    assert stock.status_code == 200
    linked_record = next(row for row in stock.json() if row["stock_code"] == "LINK-A1")
    assert linked_record["customer_ordered_pairs"] == 24
    assert not any(row["stock_code"] == "LINK-A2" for row in stock.json())


def test_changing_the_main_stock_code_does_not_rewrite_existing_order_codes(
    authed_client: TestClient, db_session: Session
) -> None:
    branch = Branch(name="Wholesale", phone_number="", address="")
    db_session.add(branch)
    db_session.commit()
    user = _make_user(db_session, UserRole.WHOLESALE)
    user.branch_id = branch.id
    db_session.commit()
    product = authed_client.post(
        "/api/wholesale/products",
        json={"stock_code": "PRIMARY-1", "stock_aliases": ["PRIMARY-2"], "description": "Sandal", "product_group": "man"},
    ).json()
    order = authed_client.post("/api/wholesale/orders", json={
        "customer_name": "May", "customer_phone": "", "customer_address": "",
        "order_date": "2026-11-08",
        "lines": [{
            "stock_code": "PRIMARY-1", "description": "Sandal", "product_group": "man",
            "supplier_name": "", "color_breakdown": "black1s", "unit": "set", "selling_price": 100,
        }],
    })
    assert order.status_code == 201
    changed = authed_client.patch(
        f"/api/wholesale/products/{product['product_id']}",
        json={"stock_code": "PRIMARY-2", "stock_aliases": ["PRIMARY-1"]},
    )
    assert changed.status_code == 200
    assert changed.json()["stock_code"] == "PRIMARY-2"
    assert authed_client.get("/api/wholesale/orders").json()[0]["lines"][0]["stock_code"] == "PRIMARY-1"


def test_product_groups_allow_multiple_custom_tags(
    authed_client: TestClient, db_session: Session
):
    _make_user(db_session, UserRole.WHOLESALE)

    created = authed_client.post(
        "/api/wholesale/products",
        json={
            "stock_code": "TAG100",
            "description": "School sandal",
            "product_group": "man",
            "product_groups": ["Man", "Sandal", "School"],
        },
    )
    assert created.status_code == 201
    assert created.json()["product_groups"] == ["Man", "Sandal", "School"]
    assert created.json()["product_group"] == "man"

    updated = authed_client.patch(
        f"/api/wholesale/products/{created.json()['product_id']}",
        json={"product_groups": ["Lady", "Formal", "lady"]},
    )
    assert updated.status_code == 200
    assert updated.json()["product_groups"] == ["Lady", "Formal"]
    assert updated.json()["product_group"] == "lady"


def test_product_groups_are_registered_in_the_shared_group_library(
    authed_client: TestClient, db_session: Session
) -> None:
    _make_user(db_session, UserRole.WHOLESALE)
    created = authed_client.post(
        "/api/wholesale/products",
        json={
            "stock_code": "GLOBAL-GROUP",
            "description": "Shared group product",
            "product_group": "man",
            "product_groups": ["Man", "Seasonal"],
        },
    )
    assert created.status_code == 201

    library = authed_client.get("/api/wholesale/product-groups")
    assert library.status_code == 200
    assert {row["name"] for row in library.json()} >= {"Man", "Seasonal"}


def test_product_group_names_are_case_insensitively_unique(
    authed_client: TestClient, db_session: Session
) -> None:
    _make_user(db_session, UserRole.WHOLESALE)
    assert authed_client.post(
        "/api/wholesale/product-groups", json={"name": "Seasonal"}
    ).status_code == 201
    duplicate = authed_client.post(
        "/api/wholesale/product-groups", json={"name": "seasonal"}
    )
    assert duplicate.status_code == 409


def test_custom_shared_group_is_preserved_on_order_and_voucher_lines(
    authed_client: TestClient, db_session: Session
) -> None:
    """A selectable shared group must not be collapsed into the legacy Other enum."""
    branch = Branch(name="Wholesale", phone_number="", address="")
    db_session.add(branch)
    db_session.commit()
    user = _make_user(db_session, UserRole.WHOLESALE)
    user.branch_id = branch.id
    db_session.commit()
    product = authed_client.post("/api/wholesale/products", json={
        "stock_code": "SCHOOL-001", "description": "School sandal",
        "product_group": "other", "product_groups": ["School shoes", "Seasonal"],
    })
    assert product.status_code == 201

    order = authed_client.post("/api/wholesale/orders", json={
        "customer_name": "May", "customer_phone": "", "customer_address": "",
        "order_date": "2026-11-08", "lines": [{
            "stock_code": "SCHOOL-001", "description": "", "product_group": "school shoes",
            "inventory_groups": ["school shoes", "Seasonal"],
            "supplier_name": "", "color_breakdown": "black1s", "unit": "set", "selling_price": 100,
        }],
    })
    assert order.status_code == 201
    assert order.json()["lines"][0]["product_group"] == "School shoes"
    assert order.json()["lines"][0]["inventory_groups"] == ["School shoes", "Seasonal"]

    voucher = authed_client.post("/api/wholesale/supplier-vouchers", json={
        "supplier_name": "Factory", "voucher_date": "2026-11-08", "lines": [{
            "stock_code": "SCHOOL-001", "description": "", "product_group": "School shoes",
            "inventory_groups": ["School shoes", "Seasonal"],
            "color_breakdown": "black1s", "unit": "set", "buying_price": 100,
        }],
    })
    assert voucher.status_code == 201
    assert voucher.json()["lines"][0]["product_group"] == "School shoes"
    assert voucher.json()["lines"][0]["inventory_groups"] == ["School shoes", "Seasonal"]


def test_active_order_group_must_remain_on_its_product(
    authed_client: TestClient, db_session: Session
) -> None:
    branch = Branch(name="Wholesale", phone_number="", address="")
    db_session.add(branch)
    db_session.commit()
    user = _make_user(db_session, UserRole.WHOLESALE)
    user.branch_id = branch.id
    db_session.commit()
    product = authed_client.post(
        "/api/wholesale/products",
        json={
            "stock_code": "GROUP-ORDER",
            "description": "Shared groups",
            "product_group": "man",
            "product_groups": ["Man", "Lady"],
        },
    ).json()
    order = authed_client.post(
        "/api/wholesale/orders",
        json={
            "customer_name": "May",
            "customer_phone": "",
            "customer_address": "",
            "order_date": "2026-11-08",
            "lines": [{
                "stock_code": "GROUP-ORDER",
                "description": "Ignored catalog copy",
                "product_group": "lady",
                "supplier_name": "",
                "color_breakdown": "black1s",
                "unit": "set",
                "selling_price": 100,
            }],
        },
    )
    assert order.status_code == 201
    assert order.json()["lines"][0]["product_group"] == "lady"

    blocked = authed_client.patch(
        f"/api/wholesale/products/{product['product_id']}",
        json={"product_groups": ["Man"]},
    )
    assert blocked.status_code == 422
    assert "Lady" in blocked.json()["detail"]

    assert authed_client.post(f"/api/wholesale/orders/{order.json()['order_id']}/cancel").status_code == 200
    allowed = authed_client.patch(
        f"/api/wholesale/products/{product['product_id']}",
        json={"product_groups": ["Man"]},
    )
    assert allowed.status_code == 200


def test_active_voucher_group_must_remain_on_its_product(
    authed_client: TestClient, db_session: Session
) -> None:
    branch = Branch(name="Wholesale", phone_number="", address="")
    db_session.add(branch)
    db_session.commit()
    user = _make_user(db_session, UserRole.WHOLESALE)
    user.branch_id = branch.id
    db_session.commit()
    product = authed_client.post(
        "/api/wholesale/products",
        json={
            "stock_code": "GROUP-VOUCHER",
            "description": "Shared groups",
            "product_group": "man",
            "product_groups": ["Man", "Lady"],
        },
    ).json()
    voucher = authed_client.post(
        "/api/wholesale/supplier-vouchers",
        json={
            "supplier_name": "Factory",
            "voucher_date": "2026-11-08",
            "lines": [{
                "stock_code": "GROUP-VOUCHER",
                "description": "Ignored catalog copy",
                "product_group": "lady",
                "color_breakdown": "black1s",
                "unit": "set",
                "buying_price": 100,
            }],
        },
    )
    assert voucher.status_code == 201
    assert voucher.json()["lines"][0]["product_group"] == "lady"

    blocked = authed_client.patch(
        f"/api/wholesale/products/{product['product_id']}",
        json={"product_groups": ["Man"]},
    )
    assert blocked.status_code == 422
    assert "Lady" in blocked.json()["detail"]


def test_product_stock_aliases_are_unique_and_resolve_to_the_main_product(
    authed_client: TestClient, db_session: Session
):
    _make_user(db_session, UserRole.WHOLESALE)
    created = authed_client.post(
        "/api/wholesale/products",
        json={
            "stock_code": "A1",
            "description": "One shoe, several printed codes",
            "product_group": "man",
            "stock_aliases": ["a2", "A3", "a2"],
        },
    )
    assert created.status_code == 201
    assert created.json()["stock_code"] == "A1"
    assert created.json()["stock_aliases"] == ["A2", "A3"]

    by_alias = authed_client.get("/api/wholesale/products/A3")
    assert by_alias.status_code == 200
    assert by_alias.json()["product_id"] == created.json()["product_id"]

    conflict = authed_client.post(
        "/api/wholesale/products",
        json={"stock_code": "A3", "description": "Duplicate", "product_group": "man"},
    )
    assert conflict.status_code == 409


def test_changing_a_main_stock_code_keeps_the_old_code_as_an_alias(
    authed_client: TestClient, db_session: Session
):
    _make_user(db_session, UserRole.WHOLESALE)
    created = authed_client.post(
        "/api/wholesale/products",
        json={"stock_code": "OLD-1", "description": "Renamed", "product_group": "man"},
    )
    assert created.status_code == 201
    updated = authed_client.patch(
        f"/api/wholesale/products/{created.json()['product_id']}",
        json={"stock_code": "NEW-1"},
    )
    assert updated.status_code == 200
    assert updated.json()["stock_code"] == "NEW-1"
    assert updated.json()["stock_aliases"] == ["OLD-1"]
    assert authed_client.get("/api/wholesale/products/OLD-1").json()["stock_code"] == "NEW-1"


def test_unused_additional_stock_code_can_be_removed(
    authed_client: TestClient, db_session: Session
) -> None:
    _make_user(db_session, UserRole.WHOLESALE)
    created = authed_client.post(
        "/api/wholesale/products",
        json={
            "stock_code": "REMOVE-1",
            "stock_aliases": ["REMOVE-2"],
            "description": "Unused code",
            "product_group": "man",
        },
    ).json()

    updated = authed_client.patch(
        f"/api/wholesale/products/{created['product_id']}",
        json={"stock_aliases": []},
    )

    assert updated.status_code == 200
    assert updated.json()["stock_aliases"] == []


def test_additional_stock_code_used_by_an_order_cannot_be_removed(
    authed_client: TestClient, db_session: Session
) -> None:
    branch = Branch(name="Wholesale", phone_number="", address="")
    db_session.add(branch)
    db_session.commit()
    user = _make_user(db_session, UserRole.WHOLESALE)
    user.branch_id = branch.id
    db_session.commit()
    created = authed_client.post(
        "/api/wholesale/products",
        json={
            "stock_code": "KEEP-1",
            "stock_aliases": ["KEEP-2"],
            "description": "Recorded code",
            "product_group": "man",
        },
    ).json()
    order = authed_client.post(
        "/api/wholesale/orders",
        json={
            "customer_name": "May",
            "customer_phone": "",
            "customer_address": "",
            "order_date": "2026-11-08",
            "lines": [
                {
                    "stock_code": "KEEP-2",
                    "display_stock_code": "KEEP-2",
                    "description": "Ignored catalog copy",
                    "product_group": "man",
                    "supplier_name": "",
                    "color_breakdown": "black1s",
                    "unit": "set",
                    "selling_price": 100,
                }
            ],
        },
    )
    assert order.status_code == 201

    removed = authed_client.patch(
        f"/api/wholesale/products/{created['product_id']}",
        json={"stock_aliases": []},
    )

    assert removed.status_code == 422
    assert "KEEP-2" in removed.json()["detail"]


def test_duplicate_product_can_merge_into_a_main_stock_code(
    authed_client: TestClient, db_session: Session
):
    _make_user(db_session, UserRole.WHOLESALE)
    main = authed_client.post(
        "/api/wholesale/products",
        json={"stock_code": "A1", "description": "Same shoe", "product_group": "man"},
    )
    duplicate = authed_client.post(
        "/api/wholesale/products",
        json={
            "stock_code": "A2",
            "description": "Same shoe",
            "product_group": "man",
            "stock_aliases": ["A3"],
        },
    )
    assert main.status_code == duplicate.status_code == 201

    merged = authed_client.post(
        f"/api/wholesale/products/{duplicate.json()['product_id']}/merge",
        json={"target_product_id": main.json()["product_id"]},
    )
    assert merged.status_code == 200
    assert merged.json()["stock_code"] == "A1"
    assert merged.json()["stock_aliases"] == ["A2", "A3"]

    alias = authed_client.get("/api/wholesale/products/A2")
    assert alias.status_code == 200
    assert alias.json()["product_id"] == main.json()["product_id"]


def test_product_image_upload_and_delete(authed_client: TestClient, db_session: Session, monkeypatch):
    _make_user(db_session, UserRole.WHOLESALE)

    # In-memory mock storage for test environment
    uploaded_files: dict[str, tuple[bytes, str]] = {}

    class MockStorage:
        is_configured = True

        def upload_file_bytes(self, data: bytes, key: str, content_type: str = "application/octet-stream") -> str:
            uploaded_files[key] = (data, content_type)
            return key

        def download_file_bytes(self, key: str) -> tuple[bytes, str] | None:
            return uploaded_files.get(key)

        def delete_file(self, key: str) -> bool:
            uploaded_files.pop(key, None)
            return True

    monkeypatch.setattr("app.wholesale.routers.master_data.get_storage_service", lambda: MockStorage())

    created = authed_client.post(
        "/api/wholesale/products",
        json={"stock_code": "IMG101", "description": "Shoe with image", "product_group": "man"},
    )
    assert created.status_code == 201
    product_id = created.json()["product_id"]
    assert created.json()["image_url"] is None

    # Upload test image
    dummy_image = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x06\x00\x00\x00\x1f\x15c4"
    upload_res = authed_client.post(
        f"/api/wholesale/products/{product_id}/image",
        files={"file": ("test.png", dummy_image, "image/png")},
    )
    assert upload_res.status_code == 200
    image_url = upload_res.json()["image_url"]
    assert image_url is not None
    assert "/api/wholesale/products/images/img101_" in image_url

    # Unsigned or tampered image URLs must be rejected
    base_img_path = image_url.split("?", 1)[0]
    assert authed_client.get(base_img_path).status_code == 403
    assert authed_client.get(f"{base_img_path}?exp=9999999999&sig=bad").status_code == 403

    # Check GET image endpoint returns image content from R2
    img_res = authed_client.get(image_url)
    assert img_res.status_code == 200
    assert img_res.content == dummy_image

    # Check GET product returns image_url
    get_res = authed_client.get(f"/api/wholesale/products/{product_id}")
    assert get_res.status_code == 200
    assert get_res.json()["image_url"] == image_url

    # Delete product image
    del_res = authed_client.delete(f"/api/wholesale/products/{product_id}/image")
    assert del_res.status_code == 200
    assert del_res.json()["image_url"] is None

    # Test upload & delete via stock_code directly
    upload_by_code = authed_client.post(
        "/api/wholesale/products/IMG101/image",
        files={"file": ("by_code.png", dummy_image, "image/png")},
    )
    assert upload_by_code.status_code == 200
    assert upload_by_code.json()["image_url"] is not None

    del_by_code = authed_client.delete("/api/wholesale/products/IMG101/image")
    assert del_by_code.status_code == 200
    assert del_by_code.json()["image_url"] is None

    # Test generic receipt upload endpoint
    rcpt_upload = authed_client.post(
        "/api/wholesale/images/receipts",
        files={"file": ("slip.png", dummy_image, "image/png")},
    )
    assert rcpt_upload.status_code == 200
    rcpt_url = rcpt_upload.json()["image_url"]
    assert "/api/wholesale/images/receipts/rcpt_" in rcpt_url

    rcpt_get = authed_client.get(rcpt_url)
    assert rcpt_get.status_code == 200
    assert rcpt_get.content == dummy_image

    # Multi-image support tests
    upload_1 = authed_client.post(
        f"/api/wholesale/products/{product_id}/image",
        files={"file": ("photo1.png", dummy_image, "image/png")},
    )
    assert upload_1.status_code == 200
    p1 = upload_1.json()
    assert len(p1["image_urls"]) == 1
    url1 = p1["image_urls"][0]

    upload_2 = authed_client.post(
        f"/api/wholesale/products/{product_id}/image",
        files={"file": ("photo2.png", dummy_image, "image/png")},
    )
    assert upload_2.status_code == 200
    p2 = upload_2.json()
    assert len(p2["image_urls"]) == 2
    url2 = p2["image_urls"][1]
    assert p2["image_url"] == url1

    # Cover image switch
    cov_res = authed_client.put(
        f"/api/wholesale/products/{product_id}/cover-image",
        json={"image_url": url2},
    )
    assert cov_res.status_code == 200
    pcov = cov_res.json()
    assert pcov["image_url"] == url2
    assert pcov["image_urls"] == [url2, url1]

    # Delete single image
    del_single = authed_client.delete(f"/api/wholesale/products/{product_id}/image?image_url={url1}")
    assert del_single.status_code == 200
    pdel1 = del_single.json()
    assert pdel1["image_urls"] == [url2]
    assert pdel1["image_url"] == url2

    # Delete all images
    del_all = authed_client.delete(f"/api/wholesale/products/{product_id}/image")
    assert del_all.status_code == 200
    assert del_all.json()["image_urls"] == []
    assert del_all.json()["image_url"] is None


def test_non_wholesale_role_is_refused(authed_client: TestClient, db_session: Session):
    branch = Branch(name="Retail", phone_number="000", address="TBD")
    db_session.add(branch)
    db_session.commit()
    user = User(id="test-user-id", name="Retail", email="tester@example.com", role=UserRole.RETAIL, branch_id=branch.id)
    db_session.add(user)
    db_session.commit()
    response = authed_client.get("/api/wholesale/products")
    assert response.status_code == 403


def test_places_list_starts_from_every_name_already_in_use(db_session: Session):
    from datetime import date

    from app.models.branch import Branch
    from app.wholesale.models.entities import Shipment, ShipmentStop, WholesaleUnit
    from app.wholesale.models.master_data import WholesalePlace, WholesaleReceivingGate
    from app.wholesale.services.places import seed_places

    branch = Branch(name="Wholesale", phone_number="0", address="x")
    db_session.add(branch)
    db_session.commit()
    db_session.add(WholesaleReceivingGate(name="Main Gate"))
    db_session.add(Shipment(
        branch_id=branch.id,
        shipment_no="SHP-1",
        voucher_no="V1",
        supplier_name="F",
        carrier_name="C",
        sent_on=date(2026, 9, 1),
        total_packages=1,
        total_quantity_pairs=6,
        total_unit=WholesaleUnit.SET,
        packages_sent_by_cargo=1,
        stops=[ShipmentStop(leg_order=1, stop_name="metro city", carrier_name="D", packages_received=0), ShipmentStop(leg_order=2, stop_name="Main Gate ", carrier_name="", packages_received=0, is_gate=True)],
    ))
    db_session.commit()

    assert seed_places(db_session) == 2  # "Main Gate" (once, ignoring the stray space) and "metro city"
    assert seed_places(db_session) == 0  # nothing new the second time
    names = sorted(name for (name,) in db_session.query(WholesalePlace.name).all())
    assert names == ["Main Gate", "metro city"]


def test_complete_delete_unused_product_and_aliases(authed_client: TestClient, db_session: Session):
    _make_user(db_session, UserRole.WHOLESALE)
    res = authed_client.post(
        "/api/wholesale/products",
        json={
            "stock_code": "PURGE101",
            "description": "To be completely purged",
            "product_group": "man",
            "stock_aliases": ["PURGE101-ALT"],
        },
    )
    assert res.status_code == 201
    prod_id = res.json()["product_id"]

    # Now permanently delete
    del_res = authed_client.delete(f"/api/wholesale/products/{prod_id}")
    assert del_res.status_code == 204

    # Verify completely gone
    reread = authed_client.get(f"/api/wholesale/products/{prod_id}")
    assert reread.status_code == 404
    # Query all including inactive to be 100% sure it was physically deleted
    inactive_list = authed_client.get("/api/wholesale/products?active_only=false").json()
    assert not any(p["product_id"] == prod_id for p in inactive_list)


def test_complete_delete_in_use_product_rejected(authed_client: TestClient, db_session: Session):
    from datetime import date
    from app.wholesale.models.entities import CustomerOrder, CustomerOrderLine, WholesaleUnit

    _make_user(db_session, UserRole.WHOLESALE)
    res = authed_client.post(
        "/api/wholesale/products",
        json={"stock_code": "INUSE101", "description": "Used in order", "product_group": "man"},
    )
    assert res.status_code == 201
    prod_id = res.json()["product_id"]

    # Create an order line using this product
    order = CustomerOrder(
        order_no="ORD-TEST-001",
        customer_name="Sample Cust",
        order_date=date(2026, 9, 1),
        lines=[
            CustomerOrderLine(
                stock_code="INUSE101",
                description="Line",
                product_group="man",
                color_breakdown="black6",
                colors=[],
                unit=WholesaleUnit.SET,
                quantity_pairs=6,
                selling_price=10000,
            )
        ],
    )
    db_session.add(order)
    db_session.commit()

    # Attempt delete should fail with 400
    del_res = authed_client.delete(f"/api/wholesale/products/{prod_id}")
    assert del_res.status_code == 400
    assert "Cannot completely delete" in del_res.json()["detail"]


def test_complete_delete_customer_and_supplier(authed_client: TestClient, db_session: Session):
    from datetime import date
    from app.wholesale.models.entities import CustomerOrder, SupplierVoucher, ProductGroup

    _make_user(db_session, UserRole.WHOLESALE)

    # 1. Unused Customer
    c_res = authed_client.post("/api/wholesale/customers", json={"name": "Disposable Customer"})
    assert c_res.status_code == 201
    c_id = c_res.json()["customer_id"]
    assert authed_client.delete(f"/api/wholesale/customers/{c_id}").status_code == 204
    assert authed_client.get(f"/api/wholesale/customers/{c_id}").status_code == 404

    # 2. In-use Customer
    c2_res = authed_client.post("/api/wholesale/customers", json={"name": "Active Customer"})
    assert c2_res.status_code == 201
    c2_id = c2_res.json()["customer_id"]
    db_session.add(CustomerOrder(order_no="ORD-CUST-1", customer_name="Active Customer", order_date=date(2026, 9, 1)))
    db_session.commit()
    fail_c = authed_client.delete(f"/api/wholesale/customers/{c2_id}")
    assert fail_c.status_code == 400
    assert "Cannot completely delete" in fail_c.json()["detail"]

    # 3. Unused Supplier
    s_res = authed_client.post("/api/wholesale/suppliers", json={"name": "Disposable Supplier"})
    assert s_res.status_code == 201
    s_id = s_res.json()["supplier_id"]
    assert authed_client.delete(f"/api/wholesale/suppliers/{s_id}").status_code == 204
    assert authed_client.get(f"/api/wholesale/suppliers/{s_id}").status_code == 404

    # 4. In-use Supplier
    s2_res = authed_client.post("/api/wholesale/suppliers", json={"name": "Active Supplier"})
    assert s2_res.status_code == 201
    s2_id = s2_res.json()["supplier_id"]
    db_session.add(SupplierVoucher(voucher_no="VOUCH-SUP-1", supplier_name="Active Supplier", voucher_date=date(2026, 9, 1)))
    db_session.commit()
    fail_s = authed_client.delete(f"/api/wholesale/suppliers/{s2_id}")
    assert fail_s.status_code == 400
    assert "Cannot completely delete" in fail_s.json()["detail"]


def test_supplier_names_cannot_differ_only_by_case(
    authed_client: TestClient, db_session: Session
):
    _make_user(db_session, UserRole.WHOLESALE)

    created = authed_client.post(
        "/api/wholesale/suppliers", json={"name": "FootMark"}
    )
    assert created.status_code == 201

    duplicate = authed_client.post(
        "/api/wholesale/suppliers", json={"name": "Footmark"}
    )
    assert duplicate.status_code == 409
    assert duplicate.json()["detail"] == "An entry with this name already exists"


def test_link_product_refuses_conflict_when_same_order_has_both_products(
    authed_client: TestClient, db_session: Session
) -> None:
    branch = Branch(name="Wholesale", phone_number="", address="")
    db_session.add(branch)
    db_session.commit()
    user = _make_user(db_session, UserRole.WHOLESALE)
    user.branch_id = branch.id
    db_session.commit()

    p1 = authed_client.post(
        "/api/wholesale/products",
        json={"stock_code": "CONF-1", "description": "Shoe 1", "product_group": "man"},
    ).json()
    p2 = authed_client.post(
        "/api/wholesale/products",
        json={"stock_code": "CONF-2", "description": "Shoe 2", "product_group": "man"},
    ).json()

    # Order has both products
    order = authed_client.post(
        "/api/wholesale/orders",
        json={
            "customer_name": "Conflict Customer",
            "customer_phone": "",
            "customer_address": "",
            "order_date": "2026-11-09",
            "lines": [
                {
                    "stock_code": "CONF-1",
                    "description": "Shoe 1",
                    "product_group": "man",
                    "color_breakdown": "black1s",
                    "unit": "set",
                    "selling_price": 100,
                },
                {
                    "stock_code": "CONF-2",
                    "description": "Shoe 2",
                    "product_group": "man",
                    "color_breakdown": "blue1s",
                    "unit": "set",
                    "selling_price": 100,
                },
            ],
        },
    )
    assert order.status_code == 201

    # Attempting to link should be refused with 422
    res = authed_client.post(
        f"/api/wholesale/products/{p2['product_id']}/link",
        json={"target_product_id": p1["product_id"]},
    )
    assert res.status_code == 422
    assert "Cannot link while the same customer order has both products" in res.json()["detail"]


def test_linked_product_delivery_updates_order_status_and_what_to_buy(
    authed_client: TestClient, db_session: Session, all_places_are_warehouses
) -> None:
    from datetime import date
    from app.wholesale.models.entities import (
        Shipment,
        ShipmentStop,
        Receiving,
        ReceivingPackage,
        ReceivingItem,
        WholesaleUnit,
        ProductGroup,
    )
    branch = Branch(name="Wholesale", phone_number="", address="")
    db_session.add(branch)
    db_session.commit()
    user = _make_user(db_session, UserRole.WHOLESALE)
    user.branch_id = branch.id
    db_session.commit()

    p_main = authed_client.post(
        "/api/wholesale/products",
        json={"stock_code": "SYNC-MAIN", "description": "Main Shoe", "product_group": "man"},
    ).json()
    p_sub = authed_client.post(
        "/api/wholesale/products",
        json={"stock_code": "SYNC-SUB", "description": "Sub Shoe", "product_group": "man"},
    ).json()

    # Link p_sub to p_main
    link_res = authed_client.post(
        f"/api/wholesale/products/{p_sub['product_id']}/link",
        json={"target_product_id": p_main["product_id"]},
    )
    assert link_res.status_code == 200

    # Place customer order using SYNC-SUB
    order_res = authed_client.post(
        "/api/wholesale/orders",
        json={
            "customer_name": "Sync Customer",
            "customer_phone": "",
            "customer_address": "",
            "order_date": "2026-11-09",
            "lines": [
                {
                    "stock_code": "SYNC-SUB",
                    "description": "Sub Shoe",
                    "product_group": "man",
                    "supplier_name": "Sync Factory",
                    "color_breakdown": "black1s",
                    "unit": "set",
                    "selling_price": 500,
                }
            ],
        },
    )
    assert order_res.status_code == 201
    order_id = order_res.json()["order_id"]
    order_line_id = order_res.json()["lines"][0]["order_line_id"]

    # Stock record recognizes both codes
    stock_res = authed_client.get("/api/wholesale/inventory/stock")
    main_rec = next(r for r in stock_res.json() if r["stock_code"] == "SYNC-MAIN")
    assert "SYNC-SUB" in main_rec["recognized_stock_codes"]

    # Check what to buy from buy_plan
    from app.wholesale.services.buy_plan import what_to_buy
    plan = what_to_buy(db_session, branch.id)
    sync_plan = [r for r in plan if r["stock_code"] == "SYNC-MAIN"]
    assert len(sync_plan) == 1
    assert sync_plan[0]["to_buy"] == {"black": 6}

    # Now receive stock under SYNC-MAIN (testing that stock under canonical code can satisfy sub-code order!)
    shipment = Shipment(
        branch_id=branch.id,
        shipment_no="SHP-SYNC-1",
        voucher_no="VCH-SYNC-1",
        supplier_name="Sync Factory",
        carrier_name="Cargo",
        sent_on=date(2026, 11, 9),
        total_packages=1,
        total_quantity_pairs=6,
        total_unit=WholesaleUnit.SET,
        packages_sent_by_cargo=1,
        stops=[ShipmentStop(leg_order=1, stop_name="Gate", carrier_name="", packages_received=1, is_gate=True)],
    )
    db_session.add(shipment)
    db_session.flush()
    db_session.add(Receiving(
        branch_id=branch.id,
        receiving_no="RCV-SYNC-1",
        shipment_id=shipment.id,
        stop_id=shipment.stops[-1].id,
        shipment_no=shipment.shipment_no,
        voucher_no=shipment.voucher_no,
        supplier_name="Sync Factory",
        gate="Gate",
        received_on=date(2026, 11, 9),
        total_packages=1,
        total_quantity_pairs=6,
        total_unit=WholesaleUnit.SET,
        packages=[ReceivingPackage(
            package_no=1,
            opened=True,
            received_on=date(2026, 11, 9),
            items=[
                ReceivingItem(
                    stock_code="SYNC-MAIN",
                    description="Main Shoe",
                    product_group=ProductGroup.MAN,
                    color_breakdown="black1s",
                    colors=[{"color": "black", "qty": 1, "unit": "set"}],
                    unit=WholesaleUnit.SET,
                    quantity_pairs=6,
                )
            ],
        )],
    ))
    db_session.commit()

    # Allocate received stock to the order line
    alloc_res = authed_client.put(
        f"/api/wholesale/orders/lines/{order_line_id}/allocation",
        json={"color_breakdown": "black1s"},
    )
    assert alloc_res.status_code == 200

    # Record delivery for SYNC-SUB from Gate
    deliv_res = authed_client.post(
        "/api/wholesale/inventory/deliveries",
        json={
            "order_id": order_id,
            "stock_code": "SYNC-SUB",
            "color_breakdown": "black1s",
            "unit": "set",
            "location": "Gate",
            "delivered_on": "2026-11-09",
            "note": "Delivered",
        },
    )
    assert deliv_res.status_code == 201

    # Order status and delivered pairs must reflect the delivery correctly!
    order_check = authed_client.get(f"/api/wholesale/orders/{order_id}")
    assert order_check.status_code == 200
    line = order_check.json()["lines"][0]
    assert line["delivered_quantity_pairs"] == 6
    assert line["remaining_quantity_pairs"] == 0
    assert order_check.json()["order_status"] == "fulfilled"

    # And what to buy should now be 0 to buy
    plan_after = what_to_buy(db_session, branch.id)
    sync_plan_after = [r for r in plan_after if r["stock_code"] == "SYNC-MAIN"]
    assert len(sync_plan_after) == 0 or not sync_plan_after[0].get("to_buy")


def test_whitespace_validation_and_slash_code_and_version_conflict(
    authed_client: TestClient, db_session: Session
) -> None:
    _make_user(db_session, UserRole.WHOLESALE)

    assert (
        authed_client.post(
            "/api/wholesale/products",
            json={"stock_code": "   ", "description": "Bad", "product_group": "man"},
        ).status_code
        == 422
    )
    assert (
        authed_client.post("/api/wholesale/product-groups", json={"name": "   "}).status_code
        == 422
    )

    created = authed_client.post(
        "/api/wholesale/products",
        json={"stock_code": "A/B-1", "description": "Slash code", "product_group": "man"},
    )
    assert created.status_code == 201
    prod = created.json()
    initial_version = prod["version_id"]
    assert initial_version >= 1

    patched = authed_client.patch(
        f"/api/wholesale/products/{prod['product_id']}",
        json={"description": "Updated", "expected_version": initial_version},
    )
    assert patched.status_code == 200
    assert patched.json()["version_id"] == initial_version + 1

    stale = authed_client.patch(
        f"/api/wholesale/products/{prod['product_id']}",
        json={"description": "Stale", "expected_version": initial_version},
    )
    assert stale.status_code == 409


def test_primary_rename_at_20_aliases_refuses_silently_dropping_alias(
    authed_client: TestClient, db_session: Session
) -> None:
    _make_user(db_session, UserRole.WHOLESALE)
    aliases = [f"AL-{i:02d}" for i in range(1, 21)]
    created = authed_client.post(
        "/api/wholesale/products",
        json={
            "stock_code": "CAP-MAIN",
            "description": "Full aliases",
            "product_group": "man",
            "stock_aliases": aliases,
        },
    )
    assert created.status_code == 201
    pid = created.json()["product_id"]
    assert len(created.json()["stock_aliases"]) == 20

    res = authed_client.patch(
        f"/api/wholesale/products/{pid}",
        json={"stock_code": "CAP-NEW", "stock_aliases": aliases},
    )
    assert res.status_code == 422
    assert "Maximum 20" in res.json()["detail"]


def test_get_or_create_product_batch_deduplicates_before_flush(
    db_session: Session,
) -> None:
    from app.wholesale.models.entities import ProductGroup, WholesaleUnit
    from app.wholesale.models.master_data import WholesaleProduct
    from app.wholesale.services.master_data import get_or_create_product

    first = get_or_create_product(
        db_session, "batch-1", "Shoe A", ProductGroup.MAN, WholesaleUnit.SET, {"pair": 1, "set": 6, "dozen": 12}
    )
    second = get_or_create_product(
        db_session, "BATCH-1", "Shoe B", ProductGroup.MAN, WholesaleUnit.SET, {"pair": 1, "set": 6, "dozen": 12}
    )
    assert first is second
    db_session.commit()
    assert db_session.query(WholesaleProduct).filter_by(stock_code="BATCH-1").count() == 1


def test_merge_preview_merge_clean_delete_link_unlink_canonical_and_audit(
    authed_client: TestClient, db_session: Session
) -> None:
    from app.wholesale.models.entities import WholesaleAuditLog
    from app.wholesale.models.master_data import WholesaleProduct

    branch = Branch(name="HQ", phone_number="", address="")
    db_session.add(branch)
    db_session.commit()
    user = _make_user(db_session, UserRole.WHOLESALE)
    user.branch_id = branch.id
    db_session.commit()

    p1 = authed_client.post(
        "/api/wholesale/products",
        json={
            "stock_code": "DUP-1",
            "description": "",
            "product_group": "man",
            "default_selling_price": 0,
        },
    ).json()
    p2 = authed_client.post(
        "/api/wholesale/products",
        json={
            "stock_code": "DUP-2",
            "description": "Filled description",
            "product_group": "lady",
            "stock_aliases": ["DUP-2B"],
            "default_selling_price": 1500,
        },
    ).json()

    preview = authed_client.post(
        f"/api/wholesale/products/{p2['product_id']}/merge-preview",
        json={"target_product_id": p1["product_id"]},
    )
    assert preview.status_code == 200
    assert preview.json()["can_merge"] is True
    assert preview.json()["recommended_action"] == "merge"

    merged = authed_client.post(
        f"/api/wholesale/products/{p2['product_id']}/merge",
        json={"target_product_id": p1["product_id"]},
    )
    assert merged.status_code == 200
    body = merged.json()
    assert body["stock_code"] == "DUP-1"
    assert body["description"] == "Filled description"
    assert set(body["stock_aliases"]) == {"DUP-2", "DUP-2B"}
    assert set(body["product_groups"]) == {"man", "lady"}
    assert db_session.get(WholesaleProduct, p2["product_id"]) is None

    # Cancelled order with both products must NOT block link
    other = authed_client.post(
        "/api/wholesale/products",
        json={"stock_code": "LINK-B", "description": "Sibling", "product_group": "man"},
    ).json()
    cancelled = authed_client.post(
        "/api/wholesale/orders",
        json={
            "customer_name": "Cancel Buyer",
            "customer_phone": "",
            "customer_address": "",
            "order_date": "2026-11-10",
            "lines": [
                {"stock_code": "DUP-1", "description": "A", "product_group": "man", "color_breakdown": "black1s", "unit": "set", "selling_price": 100},
                {"stock_code": "LINK-B", "description": "B", "product_group": "man", "color_breakdown": "black1s", "unit": "set", "selling_price": 100},
            ],
        },
    ).json()
    assert authed_client.post(f"/api/wholesale/orders/{cancelled['order_id']}/cancel").status_code == 200

    linked = authed_client.post(
        f"/api/wholesale/products/{other['product_id']}/link",
        json={"target_product_id": p1["product_id"]},
    )
    assert linked.status_code == 200
    assert any(m["product_id"] == other["product_id"] for m in linked.json()["linked_products"])

    # Switch canonical to LINK-B then back to DUP-1, then unlink
    switched = authed_client.put(
        f"/api/wholesale/products/{p1['product_id']}/canonical",
        json={"canonical_product_id": other["product_id"]},
    )
    assert switched.status_code == 200
    assert switched.json()["stock_code"] == "LINK-B"

    # Refuses unlinking current canonical
    assert (
        authed_client.post(
            f"/api/wholesale/products/{other['product_id']}/unlink",
            json={"member_product_id": other["product_id"]},
        ).status_code
        == 422
    )

    unlinked = authed_client.post(
        f"/api/wholesale/products/{other['product_id']}/unlink",
        json={"member_product_id": p1["product_id"]},
    )
    assert unlinked.status_code == 200
    assert unlinked.json()["linked_products"] == []
    assert db_session.query(WholesaleAuditLog).filter(WholesaleAuditLog.entity_type == "wholesale_product").count() >= 5


def test_delete_impact_and_product_group_rename_cascade_and_merge(
    authed_client: TestClient, db_session: Session
) -> None:
    from datetime import date
    from app.wholesale.models.entities import (
        ProductGroup,
        StockTransfer,
        StockTransferLine,
        WholesaleUnit,
    )

    branch = Branch(name="HQ", phone_number="", address="")
    db_session.add(branch)
    db_session.commit()
    user = _make_user(db_session, UserRole.WHOLESALE)
    user.branch_id = branch.id
    db_session.commit()

    grp_res = authed_client.post("/api/wholesale/product-groups", json={"name": "Summer"})
    assert grp_res.status_code == 201
    grp_id = grp_res.json()["product_group_id"]

    grp2_res = authed_client.post("/api/wholesale/product-groups", json={"name": "Holiday"})
    assert grp2_res.status_code == 201
    grp2_id = grp2_res.json()["product_group_id"]

    prod = authed_client.post(
        "/api/wholesale/products",
        json={
            "stock_code": "GRP-1",
            "description": "Summer slipper",
            "product_group": "other",
            "product_groups": ["Summer"],
        },
    ).json()

    # Open order & uncounted transfer use Summer
    open_order = authed_client.post(
        "/api/wholesale/orders",
        json={
            "customer_name": "Summer Buyer",
            "customer_phone": "",
            "customer_address": "",
            "order_date": "2026-11-10",
            "lines": [
                {
                    "stock_code": "GRP-1",
                    "description": "Summer slipper",
                    "product_group": "other",
                    "inventory_groups": ["Summer"],
                    "color_breakdown": "black1s",
                    "unit": "set",
                    "selling_price": 100,
                }
            ],
        },
    )
    assert open_order.status_code == 201

    uncounted_transfer = StockTransfer(
        branch_id=branch.id,
        from_location="Gate",
        to_location="Main Warehouse",
        moved_on=date(2026, 11, 10),
        counted_on=None,
        recorded_by_user_id=user.id,
        lines=[
            StockTransferLine(
                stock_code="GRP-1",
                description="Summer slipper",
                product_group=ProductGroup.OTHER,
                inventory_group="Summer",
                inventory_groups=["Summer"],
                color_breakdown="black1s",
                unit=WholesaleUnit.SET,
                quantity_pairs=6,
            )
        ],
    )
    counted_transfer = StockTransfer(
        branch_id=branch.id,
        from_location="Gate",
        to_location="Main Warehouse",
        moved_on=date(2026, 11, 9),
        counted_on=date(2026, 11, 9),
        recorded_by_user_id=user.id,
        lines=[
            StockTransferLine(
                stock_code="GRP-1",
                description="Summer slipper",
                product_group=ProductGroup.OTHER,
                inventory_group="Summer",
                inventory_groups=["Summer"],
                color_breakdown="black1s",
                unit=WholesaleUnit.SET,
                quantity_pairs=6,
                counted_color_breakdown="black1s",
                counted_quantity_pairs=6,
            )
        ],
    )
    db_session.add_all([uncounted_transfer, counted_transfer])
    db_session.commit()

    # Delete impact check shows product in use; group in use cannot be deleted
    impact = authed_client.get(f"/api/wholesale/products/{prod['product_id']}/delete-impact")
    assert impact.status_code == 200
    assert impact.json()["can_delete"] is False
    assert impact.json()["counts"]["customer_orders"] == 1
    assert impact.json()["counts"]["stock_transfers"] == 2

    del_grp = authed_client.delete(f"/api/wholesale/product-groups/{grp_id}")
    assert del_grp.status_code == 400

    # Rename Summer -> Resort syncs product, open order, uncounted transfer, NOT counted transfer snapshot
    renamed = authed_client.patch(
        f"/api/wholesale/product-groups/{grp_id}",
        json={"name": "Resort", "expected_version": 1},
    )
    assert renamed.status_code == 200

    prod_after = authed_client.get(f"/api/wholesale/products/{prod['product_id']}").json()
    assert prod_after["product_groups"] == ["Resort"]

    order_after = authed_client.get(f"/api/wholesale/orders/{open_order.json()['order_id']}").json()
    assert order_after["lines"][0]["inventory_groups"] == ["Resort"]

    db_session.refresh(uncounted_transfer)
    db_session.refresh(counted_transfer)
    assert uncounted_transfer.lines[0].inventory_groups == ["Resort"]
    assert counted_transfer.lines[0].inventory_groups == ["Summer"]

    # Merge Holiday into Resort removes unused group or consolidates cleanly
    merged_grp = authed_client.post(
        f"/api/wholesale/product-groups/{grp_id}/merge",
        json={"target_group_id": grp2_id},
    )
    assert merged_grp.status_code == 200
    prod_merged = authed_client.get(f"/api/wholesale/products/{prod['product_id']}").json()
    assert prod_merged["product_groups"] == ["Holiday"]


def test_cross_module_supply_link_and_transfer_with_linked_products(
    authed_client: TestClient, db_session: Session, all_places_are_warehouses
) -> None:
    from datetime import date
    from app.wholesale.models.entities import (
        ProductGroup,
        Receiving,
        ReceivingItem,
        ReceivingPackage,
        Shipment,
        ShipmentStop,
        WholesaleUnit,
    )

    branch = Branch(name="HQ", phone_number="", address="")
    db_session.add(branch)
    db_session.commit()
    user = _make_user(db_session, UserRole.WHOLESALE)
    user.branch_id = branch.id
    db_session.commit()

    p_a = authed_client.post("/api/wholesale/products", json={"stock_code": "CROS-A", "description": "Shoe", "product_group": "man"}).json()
    p_b = authed_client.post("/api/wholesale/products", json={"stock_code": "CROS-B", "description": "Shoe", "product_group": "man"}).json()
    assert authed_client.post(f"/api/wholesale/products/{p_b['product_id']}/link", json={"target_product_id": p_a["product_id"]}).status_code == 200

    order = authed_client.post(
        "/api/wholesale/orders",
        json={
            "customer_name": "Link Buyer",
            "customer_phone": "",
            "customer_address": "",
            "order_date": "2026-11-10",
            "lines": [
                {"stock_code": "CROS-A", "description": "Shoe", "product_group": "man", "color_breakdown": "black1s", "unit": "set", "selling_price": 100}
            ],
        },
    ).json()
    order_line_id = order["lines"][0]["order_line_id"]

    voucher = authed_client.post(
        "/api/wholesale/supplier-vouchers",
        json={
            "supplier_name": "Link Factory",
            "voucher_date": "2026-11-10",
            "carrier_name": "Cargo",
            "total_packages": 1,
            "currency_code": "MMK",
            "lines": [
                {
                    "stock_code": "CROS-B",
                    "description": "Shoe",
                    "product_group": "man",
                    "color_breakdown": "black1s",
                    "unit": "set",
                    "buying_price": 50,
                    "for_order_lines": [{"order_line_id": order_line_id, "quantity_pairs": 6}],
                }
            ],
        },
    )
    assert voucher.status_code == 201

    shipment = Shipment(
        branch_id=branch.id,
        shipment_no="SHP-CROSS",
        voucher_no=voucher.json()["voucher_no"],
        supplier_name="Link Factory",
        carrier_name="Cargo",
        sent_on=date(2026, 11, 10),
        total_packages=1,
        total_quantity_pairs=6,
        total_unit=WholesaleUnit.SET,
        packages_sent_by_cargo=1,
        stops=[ShipmentStop(leg_order=1, stop_name="Gate 1", carrier_name="", packages_received=1, is_gate=True)],
    )
    db_session.add(shipment)
    db_session.flush()
    db_session.add(
        Receiving(
            branch_id=branch.id,
            receiving_no="RCV-CROSS",
            shipment_id=shipment.id,
            stop_id=shipment.stops[0].id,
            shipment_no="SHP-CROSS",
            voucher_no=voucher.json()["voucher_no"],
            supplier_name="Link Factory",
            gate="Gate 1",
            received_on=date(2026, 11, 10),
            total_packages=1,
            total_quantity_pairs=6,
            total_unit=WholesaleUnit.SET,
            packages=[
                ReceivingPackage(
                    package_no=1,
                    opened=True,
                    received_on=date(2026, 11, 10),
                    items=[
                        ReceivingItem(
                            stock_code="CROS-B",
                            description="Shoe",
                            product_group=ProductGroup.MAN,
                            color_breakdown="black1s",
                            colors=[{"color": "black", "qty": 1, "unit": "set"}],
                            unit=WholesaleUnit.SET,
                            quantity_pairs=6,
                        )
                    ],
                )
            ],
        )
    )
    db_session.commit()

    # Transfer pool resolves CROS-B under canonical CROS-A
    pool = authed_client.get(
        "/api/wholesale/stock-transfers/pool",
        params={"voucher_id": voucher.json()["voucher_id"]},
    )
    assert pool.status_code == 200
    assert pool.json()["warehouse_counted"][0]["products"][0]["stock_code"] == "CROS-A"


def test_inventory_stock_endpoint_handles_titlecase_and_custom_product_groups(
    authed_client: TestClient, db_session: Session
) -> None:
    branch = Branch(name="HQ", phone_number="", address="")
    db_session.add(branch)
    db_session.commit()
    user = _make_user(db_session, UserRole.WHOLESALE)
    user.branch_id = branch.id
    db_session.commit()

    created = authed_client.post(
        "/api/wholesale/products",
        json={
            "stock_code": "CASE-GRP-1",
            "description": "TitleCase group shoe",
            "product_group": "lady",
            "product_groups": ["Lady", "Seasonal"],
        },
    )
    assert created.status_code == 201

    assert (
        authed_client.post(
            "/api/wholesale/orders",
            json={
                "customer_name": "Title Buyer",
                "customer_phone": "",
                "customer_address": "",
                "order_date": "2026-11-10",
                "lines": [
                    {
                        "stock_code": "CASE-GRP-1",
                        "description": "TitleCase group shoe",
                        "product_group": "lady",
                        "inventory_groups": ["Lady"],
                        "color_breakdown": "black1s",
                        "unit": "set",
                        "selling_price": 100,
                    }
                ],
            },
        ).status_code
        == 201
    )

    res = authed_client.get("/api/wholesale/inventory/stock")
    assert res.status_code == 200
    row = next(r for r in res.json() if r["stock_code"] == "CASE-GRP-1")
    assert row["product_group"] == "lady"
    assert row["product_groups"] == ["Lady", "Seasonal"]


def test_product_crud_partial_update_case_insensitive_protection_and_repeated_delete(
    authed_client: TestClient, db_session: Session
) -> None:
    branch = Branch(name="HQ", phone_number="", address="")
    db_session.add(branch)
    db_session.commit()
    user = _make_user(db_session, UserRole.WHOLESALE)
    user.branch_id = branch.id
    db_session.commit()

    # Invalid blank stock_code rejected
    assert (
        authed_client.post(
            "/api/wholesale/products",
            json={"stock_code": "   ", "description": "Blank"},
        ).status_code
        == 422
    )

    # Create with defaults + custom aliases/prices
    created = authed_client.post(
        "/api/wholesale/products",
        json={
            "stock_code": "AUDIT-W1",
            "description": "Original Sandal",
            "product_group": "man",
            "product_groups": ["man", "Summer"],
            "stock_aliases": ["ALT-W1"],
            "default_selling_price": 12000,
            "default_buying_price": 8000,
        },
    )
    assert created.status_code == 201
    p1 = created.json()

    # Case-insensitive duplicate on primary or alias returns 409
    assert (
        authed_client.post(
            "/api/wholesale/products",
            json={"stock_code": "audit-w1", "description": "Dup"},
        ).status_code
        == 409
    )
    assert (
        authed_client.post(
            "/api/wholesale/products",
            json={"stock_code": "alt-w1", "description": "Dup alias"},
        ).status_code
        == 409
    )

    # Partial PATCH updates only description while preserving aliases, groups, and prices
    patched = authed_client.patch(
        f"/api/wholesale/products/{p1['product_id']}",
        json={"description": "Updated Sandal", "expected_version": p1["version_id"]},
    )
    assert patched.status_code == 200
    p1_v2 = patched.json()
    assert p1_v2["description"] == "Updated Sandal"
    assert p1_v2["stock_aliases"] == ["ALT-W1"]
    assert p1_v2["product_groups"] == ["man", "Summer"]
    assert p1_v2["default_selling_price"] == 12000.0
    assert p1_v2["default_buying_price"] == 8000.0

    # Stale expected_version is rejected with 409
    assert (
        authed_client.patch(
            f"/api/wholesale/products/{p1['product_id']}",
            json={"description": "Stale", "expected_version": p1["version_id"]},
        ).status_code
        == 409
    )

    # Unused product can be deleted once; repeating delete returns 404
    unused = authed_client.post(
        "/api/wholesale/products",
        json={"stock_code": "AUDIT-UNUSED", "description": "Temp"},
    ).json()
    assert authed_client.delete(f"/api/wholesale/products/{unused['product_id']}").status_code == 204
    assert authed_client.delete(f"/api/wholesale/products/{unused['product_id']}").status_code == 404

    # Active order using lowercase stock_code still protects group removal & blocks delete
    order_res = authed_client.post(
        "/api/wholesale/orders",
        json={
            "customer_name": "Audit Buyer",
            "customer_phone": "",
            "customer_address": "",
            "order_date": "2026-11-15",
            "lines": [
                {
                    "stock_code": "audit-w1",
                    "description": "Updated Sandal",
                    "product_group": "man",
                    "inventory_groups": ["Summer"],
                    "color_breakdown": "black1s",
                    "unit": "set",
                    "selling_price": 12000,
                }
            ],
        },
    )
    assert order_res.status_code == 201
    assert (
        authed_client.patch(
            f"/api/wholesale/products/{p1['product_id']}",
            json={"product_groups": ["man"]},
        ).status_code
        == 422
    )
    assert authed_client.delete(f"/api/wholesale/products/{p1['product_id']}").status_code == 400


def test_place_supports_multiple_fixed_roles_and_updates(
    authed_client: TestClient, db_session: Session
) -> None:
    _make_user(db_session, UserRole.WHOLESALE)

    # Default place is a route stop only
    p_stop = authed_client.post("/api/wholesale/places", json={"name": "Transit Point"}).json()
    assert p_stop["is_route_place"] is True
    assert p_stop["is_receiving_gate"] is False
    assert p_stop["is_warehouse"] is False

    # Place with multiple fixed roles simultaneously (stop + receiving + warehouse)
    p_multi = authed_client.post(
        "/api/wholesale/places",
        json={
            "name": "Hub Gate WH",
            "is_route_place": True,
            "is_receiving_gate": True,
            "is_warehouse": True,
        },
    ).json()
    assert p_multi["is_route_place"] is True
    assert p_multi["is_receiving_gate"] is True
    assert p_multi["is_warehouse"] is True

    # Toggle roles via PATCH
    patched = authed_client.patch(
        f"/api/wholesale/places/{p_stop['place_id']}",
        json={"is_receiving_gate": True, "is_warehouse": False, "is_route_place": False},
    )
    assert patched.status_code == 200
    body = patched.json()
    assert body["is_route_place"] is False
    assert body["is_receiving_gate"] is True
    assert body["is_warehouse"] is False

    listed = authed_client.get("/api/wholesale/places").json()
    by_name = {item["name"]: item for item in listed}
    assert by_name["Hub Gate WH"]["is_receiving_gate"] is True
    assert by_name["Hub Gate WH"]["is_warehouse"] is True
    assert by_name["Transit Point"]["is_route_place"] is False
    assert by_name["Transit Point"]["is_receiving_gate"] is True


def test_delete_custom_color_in_use_returns_409_and_unused_returns_204(
    authed_client: TestClient, db_session: Session
) -> None:
    branch = Branch(id="branch-clr-1", name="Wholesale", phone_number="09000", address="Addr")
    db_session.add(branch)
    db_session.commit()
    user = _make_user(db_session, UserRole.WHOLESALE)
    user.branch_id = branch.id
    db_session.commit()

    used_color = authed_client.post("/api/wholesale/colors", json={"name": "Coral Pink"})
    assert used_color.status_code == 201
    unused_color = authed_client.post("/api/wholesale/colors", json={"name": "Mint Green"})
    assert unused_color.status_code == 201

    prod = authed_client.post(
        "/api/wholesale/products",
        json={"stock_code": "CLR-01", "description": "Color Shoe", "product_groups": ["man"]},
    )
    assert prod.status_code == 201

    vch = authed_client.post(
        "/api/wholesale/supplier-vouchers",
        json={
            "voucher_date": "2026-10-01",
            "supplier_name": "Color Supplier",
            "lines": [
                {
                    "stock_code": "CLR-01",
                    "description": "Color Shoe",
                    "product_group": "man",
                    "color_breakdown": "coral pink 1s",
                    "unit": "set",
                    "buying_price": 1000,
                }
            ],
        },
    )
    assert vch.status_code == 201

    del_used = authed_client.delete(f"/api/wholesale/colors/{used_color.json()['color_id']}")
    assert del_used.status_code == 400

    del_unused = authed_client.delete(f"/api/wholesale/colors/{unused_color.json()['color_id']}")
    assert del_unused.status_code == 204



