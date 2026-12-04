from fastapi.testclient import TestClient

from app.grocery.router import DEFAULT_GROCERY_BRANCH_ID


def test_general_cost_201_signs_media_urls_and_allows_clearing_image_url(client: TestClient):
    # Whitespace-only category is rejected by Pydantic validator
    bad_cat = client.post(
        "/api/grocery/general-costs",
        json={
            "branch_id": DEFAULT_GROCERY_BRANCH_ID,
            "cost_date": "2026-11-27",
            "category": "   ",
            "amount": 1000,
        },
    )
    assert bad_cat.status_code == 422

    # 201 Created response signs /api/grocery/images/... URLs via HMAC middleware
    created = client.post(
        "/api/grocery/general-costs",
        json={
            "branch_id": DEFAULT_GROCERY_BRANCH_ID,
            "cost_date": "2026-11-27",
            "category": "Utilities",
            "amount": 5000,
            "image_url": "/api/grocery/images/costs/bill1.png",
            "image_urls": ["/api/grocery/images/costs/bill1.png"],
        },
    )
    assert created.status_code == 201
    data = created.json()
    assert data["image_url"].startswith("/api/grocery/images/costs/bill1.png?exp=")
    assert "sig=" in data["image_url"]

    # Explicit image_url: None clears image_url
    cleared = client.put(
        f"/api/grocery/general-costs/{data['id']}",
        json={"image_url": None, "image_urls": []},
    )
    assert cleared.status_code == 200
    assert cleared.json()["image_url"] is None
    assert cleared.json()["image_urls"] == []

    # Re-attach photo then clear via image_url: None alone (without sending image_urls)
    reattached = client.put(
        f"/api/grocery/general-costs/{data['id']}",
        json={"image_urls": ["/api/grocery/images/costs/bill2.png"]},
    )
    assert reattached.status_code == 200
    assert len(reattached.json()["image_urls"]) == 1

    cleared_cover_only = client.put(
        f"/api/grocery/general-costs/{data['id']}",
        json={"image_url": None},
    )
    assert cleared_cover_only.status_code == 200
    assert cleared_cover_only.json()["image_url"] is None
    assert cleared_cover_only.json()["image_urls"] == []


def test_daily_closing_get_by_id_and_upsert_uniqueness(client: TestClient):
    res1 = client.post(
        "/api/grocery/daily-closings",
        json={
            "branch_id": DEFAULT_GROCERY_BRANCH_ID,
            "closing_date": "2026-11-27",
            "cash_total": 50000,
            "online_total": 10000,
        },
    )
    assert res1.status_code == 201
    closing_id = res1.json()["id"]

    # GET /daily-closings/{id}
    got = client.get(f"/api/grocery/daily-closings/{closing_id}")
    assert got.status_code == 200
    assert float(got.json()["cash_total"]) == 50000.0

    # Second POST on same date/branch upserts cleanly into single record
    res2 = client.post(
        "/api/grocery/daily-closings",
        json={
            "branch_id": DEFAULT_GROCERY_BRANCH_ID,
            "closing_date": "2026-11-27",
            "cash_total": 60000,
            "online_total": 15000,
        },
    )
    assert res2.status_code == 201
    assert res2.json()["id"] == closing_id
    all_closings = client.get(f"/api/grocery/daily-closings?branch_id={DEFAULT_GROCERY_BRANCH_ID}").json()
    assert len([c for c in all_closings if c["closing_date"] == "2026-11-27"]) == 1

    # Invalid date range on list_daily_closings returns 400
    bad_range = client.get(
        f"/api/grocery/daily-closings?branch_id={DEFAULT_GROCERY_BRANCH_ID}&date_from=2026-11-28&date_to=2026-11-27"
    )
    assert bad_range.status_code == 400
