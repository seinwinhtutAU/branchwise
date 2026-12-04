import importlib
from fastapi.testclient import TestClient

from app.grocery.router import DEFAULT_GROCERY_BRANCH_ID

VALID_PNG_BYTES = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64


class _InMemoryFakeStorage:
    def __init__(self, configured: bool = True):
        self.is_configured = configured
        self.files: dict[str, tuple[bytes, str]] = {}

    def upload_file_bytes(self, data: bytes, key: str, content_type: str = "image/png") -> bool:
        self.files[key] = (data, content_type)
        return True

    def download_file_bytes(self, key: str):
        return self.files.get(key)

    def delete_file(self, key: str) -> bool:
        self.files.pop(key, None)
        return True


def _install_fake_storage(monkeypatch, configured: bool = True) -> _InMemoryFakeStorage:
    fake = _InMemoryFakeStorage(configured=configured)
    grocery_router_mod = importlib.import_module("app.grocery.router")
    monkeypatch.setattr(grocery_router_mod, "get_storage_service", lambda: fake)
    return fake


def test_upload_image_validation_and_serving(client: TestClient, monkeypatch):
    fake = _install_fake_storage(monkeypatch, configured=True)

    # Invalid folder -> 400
    bad_folder = client.post(
        "/api/grocery/upload-image?folder=../../etc",
        files={"file": ("a.png", VALID_PNG_BYTES, "image/png")},
    )
    assert bad_folder.status_code == 400

    # Spoofed MIME with non-image magic bytes -> 400
    spoofed = client.post(
        "/api/grocery/upload-image?folder=general",
        files={"file": ("evil.png", b"<script>alert(1)</script>", "image/png")},
    )
    assert spoofed.status_code == 400

    # Oversized (>10MB) -> 400
    oversized = client.post(
        "/api/grocery/upload-image?folder=general",
        files={"file": ("big.png", b"\x89PNG\r\n\x1a\n" + b"a" * (10 * 1024 * 1024 + 10), "image/png")},
    )
    assert oversized.status_code == 400

    # Valid upload returns signed URL and serves 200
    ok = client.post(
        "/api/grocery/upload-image?folder=general",
        files={"file": ("ok.png", VALID_PNG_BYTES, "image/png")},
    )
    assert ok.status_code == 200
    signed_url = ok.json()["url"]
    assert "sig=" in signed_url
    assert len(fake.files) == 1

    served = client.get(signed_url)
    assert served.status_code == 200
    assert served.content == VALID_PNG_BYTES

    # Unconfigured R2 -> 500
    _install_fake_storage(monkeypatch, configured=False)
    unconf = client.post(
        "/api/grocery/upload-image?folder=general",
        files={"file": ("ok.png", VALID_PNG_BYTES, "image/png")},
    )
    assert unconf.status_code == 500


def test_product_purchase_inventory_and_cost_image_galleries(
    client: TestClient,
    monkeypatch,
    make_supplier,
    make_product,
):
    fake = _install_fake_storage(monkeypatch, configured=True)

    # Non-ASCII / slash sku_code is sanitized so upload & serving never 400
    prod = make_product("Special SKU Prod", sku_code="A/B 中文+1")
    sup = make_supplier("Gallery Sup")

    # 1. Product gallery upload, cover switch, non-owned cover rejection, and delete
    p_up1 = client.post(
        f"/api/grocery/products/{prod.id}/images",
        files={"file": ("p1.png", VALID_PNG_BYTES, "image/png")},
    )
    assert p_up1.status_code == 200
    p_up2 = client.post(
        f"/api/grocery/products/{prod.id}/images",
        files={"file": ("p2.png", VALID_PNG_BYTES, "image/png")},
    )
    assert p_up2.status_code == 200
    p_urls = p_up2.json()["image_urls"]
    assert len(p_urls) == 2
    assert client.get(p_urls[0]).status_code == 200

    # Non-owned external cover image rejected with 400
    bad_cover = client.put(
        f"/api/grocery/products/{prod.id}/cover-image",
        params={"image_url": "/api/grocery/images/products/someone_else.png"},
    )
    assert bad_cover.status_code == 400

    p_cover = client.put(
        f"/api/grocery/products/{prod.id}/cover-image",
        params={"image_url": p_urls[1]},
    )
    assert p_cover.status_code == 200
    assert p_cover.json()["image_url"].split("?")[0] == p_urls[1].split("?")[0]

    p_del = client.delete(
        f"/api/grocery/products/{prod.id}/images",
        params={"image_url": p_urls[1]},
    )
    assert p_del.status_code == 200
    assert len(p_del.json()["image_urls"]) == 1

    # 2. Purchase gallery upload, cover switch, delete
    pur_id = client.post(
        "/api/grocery/purchases",
        json={
            "branch_id": DEFAULT_GROCERY_BRANCH_ID,
            "product_id": prod.id,
            "supplier_id": sup.id,
            "purchase_date": "2026-11-27",
            "purchase_order_no": "P-GALLERY-1",
            "boxes_qty": 1,
            "price_per_box": 10000,
        },
    ).json()["purchase_id"]

    pur_up = client.post(
        f"/api/grocery/purchases/{pur_id}/images",
        files={"file": ("pur1.png", VALID_PNG_BYTES, "image/png")},
    )
    assert pur_up.status_code == 200
    pur_url = pur_up.json()["purchase_image_url"]
    assert client.put(
        f"/api/grocery/purchases/{pur_id}/cover-image",
        params={"image_url": pur_url},
    ).status_code == 200
    assert client.delete(
        f"/api/grocery/purchases/{pur_id}/images",
        params={"image_url": pur_url},
    ).status_code == 200

    # 3. Inventory gallery upload, non-existent product_id returns 404, cover switch, delete
    assert client.post(
        f"/api/grocery/inventory/999999/images?branch_id={DEFAULT_GROCERY_BRANCH_ID}",
        files={"file": ("inv.png", VALID_PNG_BYTES, "image/png")},
    ).status_code == 404

    inv_up = client.post(
        f"/api/grocery/inventory/{prod.id}/images?branch_id={DEFAULT_GROCERY_BRANCH_ID}",
        files={"file": ("inv1.png", VALID_PNG_BYTES, "image/png")},
    )
    assert inv_up.status_code == 200
    inv_url = inv_up.json()["inventory_image_url"]
    assert client.put(
        f"/api/grocery/inventory/{prod.id}/cover-image?branch_id={DEFAULT_GROCERY_BRANCH_ID}",
        params={"image_url": inv_url},
    ).status_code == 200
    assert client.delete(
        f"/api/grocery/inventory/{prod.id}/images?branch_id={DEFAULT_GROCERY_BRANCH_ID}",
        params={"image_url": inv_url},
    ).status_code == 200

    # 4. General cost gallery upload, cover switch, delete
    cost_id = client.post(
        "/api/grocery/general-costs",
        json={
            "branch_id": DEFAULT_GROCERY_BRANCH_ID,
            "cost_date": "2026-11-27",
            "category": "Misc",
            "amount": 2000,
        },
    ).json()["id"]

    cost_up = client.post(
        f"/api/grocery/general-costs/{cost_id}/images",
        files={"file": ("cost1.png", VALID_PNG_BYTES, "image/png")},
    )
    assert cost_up.status_code == 200
    cost_url = cost_up.json()["image_url"]
    assert client.put(
        f"/api/grocery/general-costs/{cost_id}/cover-image",
        params={"image_url": cost_url},
    ).status_code == 200
    assert client.delete(
        f"/api/grocery/general-costs/{cost_id}/images",
        params={"image_url": cost_url},
    ).status_code == 200
    assert len(fake.files) == 1  # only the 1 remaining product photo stays in R2
