from fastapi.testclient import TestClient

from app.models.user import UserRole
from tests.grocery.conftest import BRANCH_A_ID, BRANCH_B_ID


def test_single_record_cross_branch_idor_blocked(
    client: TestClient,
    auth_as,
    make_supplier,
    make_product,
):
    """Branch A user cannot read, mutate, or delete Branch B records by record ID or order number."""
    sup = make_supplier("IDOR Supplier")
    prod = make_product("IDOR Item", sku_code="IDOR-1")

    with auth_as(UserRole.GROCERY_USER, BRANCH_B_ID):
        pur_res = client.post(
            "/api/grocery/purchases/batch",
            json={
                "branch_id": BRANCH_B_ID,
                "supplier_id": sup.id,
                "purchase_date": "2026-11-27",
                "purchase_order_no": "P-B-001",
                "items": [{"product_id": prod.id, "boxes_qty": 2, "price_per_box": 10000}],
            },
        )
        assert pur_res.status_code == 200
        pur_id = pur_res.json()["purchase_ids"][0]

        sale_res = client.post(
            "/api/grocery/sales/batch",
            json={
                "branch_id": BRANCH_B_ID,
                "sale_date": "2026-11-27",
                "sale_order_no": "S-B-001",
                "items": [{"product_id": prod.id, "boxes_sold": 1, "price_per_box": 15000}],
            },
        )
        assert sale_res.status_code == 200
        sale_id = sale_res.json()["sale_ids"][0]

        cost_res = client.post(
            "/api/grocery/general-costs",
            json={
                "branch_id": BRANCH_B_ID,
                "cost_date": "2026-11-27",
                "category": "Rent",
                "amount": 5000,
            },
        )
        assert cost_res.status_code == 201
        cost_id = cost_res.json()["id"]

        closing_res = client.post(
            "/api/grocery/daily-closings",
            json={
                "branch_id": BRANCH_B_ID,
                "closing_date": "2026-11-27",
                "cash_total": 15000,
            },
        )
        assert closing_res.status_code == 201
        closing_id = closing_res.json()["id"]

    with auth_as(UserRole.GROCERY_USER, BRANCH_A_ID):
        assert client.get("/api/grocery/voided-orders", params={"branch_id": BRANCH_B_ID}).status_code == 403
        assert client.get("/api/grocery/purchase-order", params={"branch_id": BRANCH_B_ID, "order_no": "P-B-001"}).status_code == 403
        assert client.get("/api/grocery/sale-order", params={"branch_id": BRANCH_B_ID, "order_no": "S-B-001"}).status_code == 403
        assert client.get(f"/api/grocery/purchase-order/{pur_res.json()['order_id']}", params={"branch_id": BRANCH_B_ID}).status_code == 403
        assert client.get(f"/api/grocery/sale-order/{sale_res.json()['order_id']}", params={"branch_id": BRANCH_B_ID}).status_code == 403
        assert client.put(
            f"/api/grocery/purchase-order/{pur_res.json()['order_id']}",
            json={"branch_id": BRANCH_B_ID, "supplier_id": sup.id, "purchase_date": "2026-11-27",
                  "items": [{"product_id": prod.id, "boxes_qty": 1, "price_per_box": 1000}]},
        ).status_code == 403
        assert client.put(
            f"/api/grocery/sale-order/{sale_res.json()['order_id']}",
            json={"branch_id": BRANCH_B_ID, "sale_date": "2026-11-27",
                  "items": [{"product_id": prod.id, "boxes_sold": 1, "price_per_box": 1000}]},
        ).status_code == 403
        assert client.put(
            f"/api/grocery/sale-order/{sale_res.json()['order_id']}/metadata",
            json={"branch_id": BRANCH_B_ID, "payment_method": "Cash",
                  "payments": [{"id": sale_id, "paid_amount": 0}]},
        ).status_code == 403
        assert client.put(f"/api/grocery/purchases/{pur_id}", json={"boxes_qty": 5}).status_code == 403
        assert client.patch(
            f"/api/grocery/purchases/{pur_id}/batch-dates",
            json={"manufacture_date": "2026-01-01", "expire_date": "2027-01-01"},
        ).status_code == 403
        assert client.delete(f"/api/grocery/purchases/{pur_id}").status_code == 403
        assert client.post("/api/grocery/purchases/batch-delete", json={"ids": [pur_id]}).status_code == 403

        assert client.put(f"/api/grocery/sales/{sale_id}", json={"customer_name": "Hacked"}).status_code == 403
        assert client.delete(f"/api/grocery/sales/{sale_id}").status_code == 403
        assert client.post("/api/grocery/sales/batch-delete", json={"ids": [sale_id]}).status_code == 403

        assert client.put(f"/api/grocery/general-costs/{cost_id}", json={"amount": 1}).status_code == 403
        assert client.delete(f"/api/grocery/general-costs/{cost_id}").status_code == 403

        assert client.get(f"/api/grocery/daily-closings/{closing_id}").status_code == 403
        assert client.put(f"/api/grocery/daily-closings/{closing_id}", json={"cash_total": 0}).status_code == 403
        assert client.delete(f"/api/grocery/daily-closings/{closing_id}").status_code == 403

        # Cross-branch batch replace IDOR blocked:
        # 1) Spoofing own branch_id against Branch B's order number returns 404 (not found in Branch A)
        assert client.put(
            "/api/grocery/purchases/batch/P-B-001",
            json={
                "branch_id": BRANCH_A_ID,
                "supplier_id": sup.id,
                "purchase_date": "2026-11-27",
                "items": [{"product_id": prod.id, "boxes_qty": 1, "price_per_box": 1000}],
            },
        ).status_code == 404
        assert client.put(
            "/api/grocery/sales/batch/S-B-001",
            json={
                "branch_id": BRANCH_A_ID,
                "sale_date": "2026-11-27",
                "items": [{"product_id": prod.id, "boxes_sold": 1, "price_per_box": 1000}],
            },
        ).status_code == 404
        # 2) Targeting Branch B's branch_id directly is rejected with 403
        assert client.put(
            "/api/grocery/purchases/batch/P-B-001",
            json={
                "branch_id": BRANCH_B_ID,
                "supplier_id": sup.id,
                "purchase_date": "2026-11-27",
                "items": [{"product_id": prod.id, "boxes_qty": 1, "price_per_box": 1000}],
            },
        ).status_code == 403
        assert client.put(
            "/api/grocery/sales/batch/S-B-001",
            json={
                "branch_id": BRANCH_B_ID,
                "sale_date": "2026-11-27",
                "items": [{"product_id": prod.id, "boxes_sold": 1, "price_per_box": 1000}],
            },
        ).status_code == 403

        # Cross-branch image delete/cover endpoints blocked
        assert client.put(
            f"/api/grocery/purchases/{pur_id}/cover-image?image_url=%2Fapi%2Fgrocery%2Fimages%2Fpurchases%2Fx.png"
        ).status_code == 403
        assert client.delete(
            f"/api/grocery/purchases/{pur_id}/images?image_url=%2Fapi%2Fgrocery%2Fimages%2Fpurchases%2Fx.png"
        ).status_code == 403
        assert client.put(
            f"/api/grocery/general-costs/{cost_id}/cover-image?image_url=%2Fapi%2Fgrocery%2Fimages%2Fcosts%2Fx.png"
        ).status_code == 403
        assert client.delete(
            f"/api/grocery/general-costs/{cost_id}/images?image_url=%2Fapi%2Fgrocery%2Fimages%2Fcosts%2Fx.png"
        ).status_code == 403
        assert client.put(
            f"/api/grocery/inventory/{prod.id}/cover-image?branch_id={BRANCH_B_ID}&image_url=%2Fapi%2Fgrocery%2Fimages%2Finventory%2Fx.png"
        ).status_code == 403
