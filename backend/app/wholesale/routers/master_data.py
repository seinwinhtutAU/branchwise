from pathlib import Path
import re
from typing import Annotated
import uuid

from fastapi import APIRouter, Depends, File, HTTPException, Query, Response, UploadFile, status
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.config import get_settings
from app.core.media_hmac import (
    sign_media_url,
    sign_media_url_list,
    strip_media_signature,
    verify_media_signature,
)
from app.core.security import get_current_app_user
from app.services.storage import get_storage_service
from app.db.session import get_db
from app.models.user import User
from app.wholesale.models.master_data import (
    WholesaleCarrier,
    WholesaleColor,
    WholesaleCustomer,
    WholesaleFeeType,
    WholesaleProductGroup,
    WholesaleDestination,
    WholesalePlace,
    WholesaleProduct,
    WholesaleReceivingGate,
    WholesaleSupplier,
)
from app.wholesale.models.entities import (
    CustomerOrder,
    Receiving,
    ReceivingCost,
    SupplierVoucher,
    WholesalePayment,
)
from app.wholesale.schemas.master_data import (
    CoverImageIn,
    PlaceCreate,
    PlaceUpdate,
    ProductGroupMergeIn,
    NameEntityCreate,
    NameEntityUpdate,
    WholesaleColorCreate,
    WholesaleColorUpdate,
    WholesaleCustomerCreate,
    WholesaleCustomerUpdate,
    WholesaleProductCanonical,
    WholesaleProductCreate,
    WholesaleProductMerge,
    WholesaleProductLink,
    WholesaleProductUnlink,
    WholesaleProductUpdate,
    WholesaleSupplierCreate,
    WholesaleSupplierUpdate,
)
from app.wholesale.services.master_data import (
    assert_named_entity_name_available,
    create_color,
    create_named_entity,
    create_product,
    delete_color,
    delete_customer,
    delete_named_entity,
    delete_product,
    delete_supplier,
    get_customer_delete_impact,
    get_named_entity,
    get_product,
    get_product_delete_impact,
    get_supplier_delete_impact,
    list_colors,
    list_named_entities,
    list_products,
    link_products,
    merge_product,
    merge_product_group,
    preview_merge_or_link,
    set_canonical_product,
    unlink_product,
    update_color,
    update_named_entity,
    update_product,
)
from app.wholesale.routers.common import require_wholesale, require_wholesale_admin

router = APIRouter(prefix="/api/wholesale", tags=["wholesale"])

ALLOWED_IMAGE_TYPES = {
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "image/gif": ".gif",
}
MAX_IMAGE_BYTES = 10 * 1024 * 1024  # 10MB


def _normalize_image_list(primary: str | None, urls: list | None) -> tuple[str | None, list[str]]:
    resolved: list[str] = []
    if urls and isinstance(urls, list):
        for u in urls:
            if isinstance(u, str) and u.strip() and u.strip() not in resolved:
                resolved.append(u.strip())
    if not resolved and primary and primary.strip():
        resolved.append(primary.strip())
    primary_out = resolved[0] if resolved else None
    return primary_out, resolved


def _product_out(row: WholesaleProduct) -> dict:
    image_url, image_urls = sign_media_url_list(row.image_url, getattr(row, "image_urls", None))
    product_groups = getattr(row, "product_groups", None) or [row.product_group.value]
    identity = row.identity
    canonical_id = identity.canonical_product_id if identity is not None else row.id
    canonical_prod = identity.canonical_product if identity is not None else row
    canonical_stock_code = canonical_prod.stock_code if canonical_prod else row.stock_code
    members = identity.members if identity is not None else [row]
    linked_products = [
        {
            "product_id": member.id,
            "stock_code": member.stock_code,
            "stock_aliases": [alias.stock_code for alias in member.stock_aliases],
        }
        for member in members
        if member.id != canonical_id
    ]
    recognized_stock_codes = list(dict.fromkeys(
        code
        for member in members
        for code in [member.stock_code, *(alias.stock_code for alias in member.stock_aliases)]
    ))
    return {
        "product_id": row.id,
        "stock_code": row.stock_code,
        "description": row.description,
        "product_group": row.product_group.value,
        "product_groups": product_groups,
        "stock_aliases": [alias.stock_code for alias in row.stock_aliases],
        "identity_id": identity.id if identity is not None else None,
        "is_identity_main": row.id == canonical_id,
        "canonical_stock_code": canonical_stock_code,
        "linked_products": linked_products,
        "recognized_stock_codes": recognized_stock_codes,
        "default_unit": row.default_unit.value,
        "default_unit_conversions": row.default_unit_conversions,
        "default_selling_price": float(row.default_selling_price),
        "default_buying_price": float(row.default_buying_price),
        "image_url": image_url,
        "image_urls": image_urls,
        "active": row.active,
        "version_id": getattr(row, "version_id", 1),
        "created_at": row.created_at,
        "updated_at": row.updated_at,
    }


def _supplier_out(row: WholesaleSupplier) -> dict:
    return {"supplier_id": row.id, "name": row.name, "phone": row.phone, "address": row.address,
            "active": row.active, "created_at": row.created_at, "updated_at": row.updated_at}


def _customer_out(row: WholesaleCustomer) -> dict:
    return {"customer_id": row.id, "name": row.name, "phone": row.phone, "address": row.address,
            "active": row.active, "created_at": row.created_at, "updated_at": row.updated_at}


def _named_out(row, key: str) -> dict:
    out = {key: row.id, "name": row.name, "active": row.active, "created_at": row.created_at, "updated_at": row.updated_at}
    if hasattr(row, "version_id"):
        out["version_id"] = row.version_id
    if isinstance(row, WholesalePlace):
        out["is_route_place"] = bool(row.is_route_place)
        out["is_receiving_gate"] = bool(row.is_receiving_gate)
        out["is_warehouse"] = bool(row.is_warehouse)
    return out


def _color_out(row: WholesaleColor) -> dict:
    return {
        "color_id": row.id,
        "name": row.name,
        "canonical_name": row.canonical_name,
        "is_preset": bool(row.is_preset),
        "active": row.active,
        "version_id": getattr(row, "version_id", 1),
        "created_at": row.created_at,
        "updated_at": row.updated_at,
    }


@router.get("/products")
def list_products_endpoint(search: Annotated[str, Query(max_length=100)] = "", active_only: bool = True,
                           page: Annotated[int, Query(ge=1)] = 1, page_size: Annotated[int, Query(ge=1, le=2000)] = 100,
                           user: User = Depends(get_current_app_user), db: Session = Depends(get_db), response: Response = None):
    require_wholesale(user)
    rows, total = list_products(db, search, not active_only, page, page_size)
    response.headers["X-Total-Count"] = str(total)
    return [_product_out(row) for row in rows]


@router.get("/products/{entity_id}")
def read_product(entity_id: str, user: User = Depends(get_current_app_user), db: Session = Depends(get_db)):
    require_wholesale(user)
    return _product_out(get_product(db, entity_id))


@router.get("/products/{entity_id}/delete-impact")
def read_product_delete_impact(entity_id: str, user: User = Depends(get_current_app_user), db: Session = Depends(get_db)):
    require_wholesale(user)
    return get_product_delete_impact(db, entity_id)


@router.post("/products", status_code=status.HTTP_201_CREATED)
def add_product(payload: WholesaleProductCreate, user: User = Depends(get_current_app_user), db: Session = Depends(get_db)):
    require_wholesale(user)
    return _product_out(create_product(db, payload, operator_id=user.id))


@router.patch("/products/{entity_id}")
def patch_product(entity_id: str, payload: WholesaleProductUpdate, user: User = Depends(get_current_app_user), db: Session = Depends(get_db)):
    require_wholesale(user)
    return _product_out(update_product(db, entity_id, payload, operator_id=user.id))


@router.post("/products/{entity_id}/merge-preview")
def preview_merge_or_link_endpoint(entity_id: str, payload: WholesaleProductMerge, user: User = Depends(get_current_app_user), db: Session = Depends(get_db)):
    require_wholesale(user)
    return preview_merge_or_link(db, entity_id, payload.target_product_id)


@router.post("/products/{entity_id}/merge")
def merge_product_endpoint(entity_id: str, payload: WholesaleProductMerge, user: User = Depends(get_current_app_user), db: Session = Depends(get_db)):
    require_wholesale(user)
    return _product_out(merge_product(db, entity_id, payload.target_product_id, payload, operator_id=user.id))


@router.post("/products/{entity_id}/link")
def link_product_endpoint(entity_id: str, payload: WholesaleProductLink, user: User = Depends(get_current_app_user), db: Session = Depends(get_db)):
    require_wholesale(user)
    return _product_out(link_products(db, entity_id, payload.target_product_id, payload, operator_id=user.id))


@router.post("/products/{entity_id}/unlink")
def unlink_product_endpoint(entity_id: str, payload: WholesaleProductUnlink, user: User = Depends(get_current_app_user), db: Session = Depends(get_db)):
    require_wholesale(user)
    return _product_out(unlink_product(db, entity_id, payload.member_product_id, operator_id=user.id))


@router.put("/products/{entity_id}/canonical")
def set_canonical_product_endpoint(entity_id: str, payload: WholesaleProductCanonical, user: User = Depends(get_current_app_user), db: Session = Depends(get_db)):
    require_wholesale(user)
    return _product_out(set_canonical_product(db, entity_id, payload.canonical_product_id, operator_id=user.id))


@router.delete("/products/{entity_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove_product(
    entity_id: str,
    cascade: bool = Query(False),
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> None:
    require_wholesale(user)
    if cascade:
        require_wholesale_admin(user)
    delete_product(db, entity_id, operator_id=user.id, cascade=cascade)


_SAFE_IMAGE_FILENAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*$")


def _validate_image_filename(filename: str) -> str:
    if ".." in filename or not _SAFE_IMAGE_FILENAME_RE.fullmatch(filename):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid image filename")
    return filename


@router.get("/products/images/{filename}")
def get_product_image(
    filename: str,
    exp: int | None = Query(None),
    sig: str | None = Query(None),
):
    _validate_image_filename(filename)
    if not verify_media_signature(f"/api/wholesale/products/images/{filename}", exp, sig):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Invalid or expired image signature",
        )
    storage = get_storage_service()
    r2_key = f"wholesale/products/{filename}"
    res = storage.download_file_bytes(r2_key)
    if res is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Image not found",
        )
    data, content_type = res
    return Response(
        content=data,
        media_type=content_type,
        headers={
            "Cache-Control": "private, max-age=3600",
        },
    )


@router.post("/products/{entity_id}/image")
async def upload_product_image(
    entity_id: str,
    file: UploadFile = File(...),
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
):
    require_wholesale(user)
    product = get_product(db, entity_id)

    content_type = file.content_type or ""
    if content_type not in ALLOWED_IMAGE_TYPES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid image format. Allowed formats: JPG, PNG, WEBP, GIF.",
        )

    contents = await file.read()
    if len(contents) > MAX_IMAGE_BYTES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Image size exceeds maximum limit of 10 MB.",
        )

    storage = get_storage_service()
    if not storage.is_configured:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="File storage is temporarily unavailable.",
        )

    ext = ALLOWED_IMAGE_TYPES[content_type]
    file_id = uuid.uuid4().hex[:12]
    filename = f"{product.stock_code.lower()}_{file_id}{ext}"
    r2_key = f"wholesale/products/{filename}"

    uploaded = storage.upload_file_bytes(contents, r2_key, content_type=content_type)
    if not uploaded:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to save image.",
        )

    new_url = f"/api/wholesale/products/images/{filename}"
    _, current_urls = _normalize_image_list(product.image_url, product.image_urls)
    if new_url not in current_urls:
        current_urls.append(new_url)
    product.image_urls = current_urls
    product.image_url = current_urls[0] if current_urls else None
    db.commit()
    db.refresh(product)
    return _product_out(product)


@router.delete("/products/{entity_id}/image")
def delete_product_image(
    entity_id: str,
    target_url: str | None = Query(default=None, alias="image_url"),
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
):
    require_wholesale(user)
    product = get_product(db, entity_id)
    storage = get_storage_service()
    _, current_urls = _normalize_image_list(product.image_url, product.image_urls)

    if target_url:
        target = strip_media_signature(target_url.strip())
        if target in current_urls:
            current_urls.remove(target)
            filename = Path(target).name
            storage.delete_file(f"wholesale/products/{filename}")
            product.image_urls = current_urls
            product.image_url = current_urls[0] if current_urls else None
    else:
        for u in current_urls:
            filename = Path(u).name
            storage.delete_file(f"wholesale/products/{filename}")
        product.image_urls = []
        product.image_url = None

    db.commit()
    db.refresh(product)
    return _product_out(product)


@router.put("/products/{entity_id}/cover-image")
def set_product_cover_image(
    entity_id: str,
    payload: CoverImageIn,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
):
    require_wholesale(user)
    product = get_product(db, entity_id)
    target = strip_media_signature(payload.image_url.strip())
    _, current_urls = _normalize_image_list(product.image_url, product.image_urls)
    if target in current_urls:
        current_urls.remove(target)
        current_urls.insert(0, target)
        product.image_urls = current_urls
        product.image_url = current_urls[0]
        db.commit()
        db.refresh(product)
    return _product_out(product)


def _payment_out(payment: WholesalePayment) -> dict:
    image_url, image_urls = sign_media_url_list(payment.image_url, getattr(payment, "image_urls", None))
    return {
        "payment_id": payment.id,
        "paid_on": payment.paid_on,
        "amount": float(payment.amount),
        "currency_code": payment.currency_code,
        "original_amount": float(payment.original_amount) if payment.original_amount is not None else None,
        "exchange_rate": float(payment.exchange_rate) if payment.exchange_rate is not None else None,
        "paid_quantity_pairs": payment.paid_quantity_pairs,
        "image_url": image_url,
        "image_urls": image_urls,
        "note": payment.note,
    }


def _cost_out(cost: ReceivingCost) -> dict:
    image_url, image_urls = sign_media_url_list(cost.image_url, getattr(cost, "image_urls", None))
    return {
        "cost_id": cost.id,
        "cost_date": cost.cost_date,
        "stage": cost.stage,
        "carrier": cost.carrier,
        "kind": cost.kind,
        "amount": float(cost.amount),
        "currency_code": cost.currency_code,
        "original_amount": float(cost.original_amount) if cost.original_amount is not None else None,
        "exchange_rate": float(cost.exchange_rate) if cost.exchange_rate is not None else None,
        "image_url": image_url,
        "image_urls": image_urls,
        "note": cost.note,
    }


@router.get("/images/receipts/{filename}")
def get_receipt_image(
    filename: str,
    exp: int | None = Query(None),
    sig: str | None = Query(None),
):
    _validate_image_filename(filename)
    if not verify_media_signature(f"/api/wholesale/images/receipts/{filename}", exp, sig):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Invalid or expired image signature",
        )
    storage = get_storage_service()
    r2_key = f"wholesale/receipts/{filename}"
    res = storage.download_file_bytes(r2_key)
    if res is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Receipt image not found",
        )
    data, content_type = res
    return Response(
        content=data,
        media_type=content_type,
        headers={
            "Cache-Control": "private, max-age=3600",
        },
    )


@router.post("/images/receipts")
async def upload_receipt_image(
    file: UploadFile = File(...),
    user: User = Depends(get_current_app_user),
):
    require_wholesale(user)
    content_type = file.content_type or ""
    if content_type not in ALLOWED_IMAGE_TYPES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid image format. Allowed formats: JPG, PNG, WEBP, GIF.",
        )
    contents = await file.read()
    if len(contents) > MAX_IMAGE_BYTES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Image size exceeds maximum limit of 10 MB.",
        )
    storage = get_storage_service()
    if not storage.is_configured:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="File storage is temporarily unavailable.",
        )

    ext = ALLOWED_IMAGE_TYPES[content_type]
    file_id = uuid.uuid4().hex[:12]
    filename = f"rcpt_{file_id}{ext}"
    r2_key = f"wholesale/receipts/{filename}"

    uploaded = storage.upload_file_bytes(contents, r2_key, content_type=content_type)
    if not uploaded:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to save receipt.",
        )

    return {"image_url": sign_media_url(f"/api/wholesale/images/receipts/{filename}")}


def _load_authorized_payment(db: Session, payment_id: str, user: User) -> tuple[WholesalePayment, CustomerOrder | None, SupplierVoucher | None]:
    payment = db.get(WholesalePayment, payment_id)
    if payment is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Payment not found")
    order = db.get(CustomerOrder, payment.order_id) if payment.order_id else None
    voucher = db.get(SupplierVoucher, payment.voucher_id) if payment.voucher_id else None
    owner_branch_id = (
        order.branch_id if order is not None else voucher.branch_id if voucher is not None else payment.branch_id
    )
    if user.branch_id is not None and owner_branch_id != user.branch_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Payment not found")
    return payment, order, voucher


def _touch_payment_parents(order: CustomerOrder | None, voucher: SupplierVoucher | None) -> None:
    if order is not None:
        order.updated_at = func.now()
    if voucher is not None:
        voucher.updated_at = func.now()


def _load_authorized_cost(db: Session, cost_id: str, user: User) -> tuple[ReceivingCost, Receiving | None, SupplierVoucher | None]:
    cost = db.get(ReceivingCost, cost_id)
    if cost is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Transport cost not found.")
    receiving = db.get(Receiving, cost.receiving_id) if cost.receiving_id else None
    voucher = db.get(SupplierVoucher, cost.voucher_id) if cost.voucher_id else None
    owner_branch_id = receiving.branch_id if receiving is not None else voucher.branch_id if voucher is not None else None
    if user.branch_id is not None and owner_branch_id != user.branch_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Transport cost not found.")
    return cost, receiving, voucher


def _touch_cost_parents(receiving: Receiving | None, voucher: SupplierVoucher | None) -> None:
    if receiving is not None:
        receiving.updated_at = func.now()
    if voucher is not None:
        voucher.updated_at = func.now()


@router.post("/payments/{payment_id}/image")
async def upload_payment_image(
    payment_id: str,
    file: UploadFile = File(...),
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
):
    require_wholesale(user)
    payment, order, voucher = _load_authorized_payment(db, payment_id, user)

    content_type = file.content_type or ""
    if content_type not in ALLOWED_IMAGE_TYPES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid image format. Allowed formats: JPG, PNG, WEBP, GIF.",
        )
    contents = await file.read()
    if len(contents) > MAX_IMAGE_BYTES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Image size exceeds maximum limit of 10 MB.",
        )
    storage = get_storage_service()
    if not storage.is_configured:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="File storage is temporarily unavailable.",
        )

    ext = ALLOWED_IMAGE_TYPES[content_type]
    file_id = uuid.uuid4().hex[:12]
    filename = f"pay_{file_id}{ext}"
    r2_key = f"wholesale/receipts/{filename}"

    uploaded = storage.upload_file_bytes(contents, r2_key, content_type=content_type)
    if not uploaded:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to save image.",
        )

    new_url = f"/api/wholesale/images/receipts/{filename}"
    _, current_urls = _normalize_image_list(payment.image_url, payment.image_urls)
    if new_url not in current_urls:
        current_urls.append(new_url)
    payment.image_urls = current_urls
    payment.image_url = current_urls[0] if current_urls else None
    _touch_payment_parents(order, voucher)
    db.commit()
    db.refresh(payment)
    return _payment_out(payment)


@router.delete("/payments/{payment_id}/image")
def delete_payment_image(
    payment_id: str,
    target_url: str | None = Query(default=None, alias="image_url"),
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
):
    require_wholesale(user)
    payment, order, voucher = _load_authorized_payment(db, payment_id, user)

    storage = get_storage_service()
    _, current_urls = _normalize_image_list(payment.image_url, payment.image_urls)
    if target_url:
        target = strip_media_signature(target_url.strip())
        if target in current_urls:
            current_urls.remove(target)
            filename = Path(target).name
            storage.delete_file(f"wholesale/receipts/{filename}")
            payment.image_urls = current_urls
            payment.image_url = current_urls[0] if current_urls else None
    else:
        for u in current_urls:
            filename = Path(u).name
            storage.delete_file(f"wholesale/receipts/{filename}")
        payment.image_urls = []
        payment.image_url = None

    _touch_payment_parents(order, voucher)
    db.commit()
    db.refresh(payment)
    return _payment_out(payment)


@router.put("/payments/{payment_id}/cover-image")
def set_payment_cover_image(
    payment_id: str,
    payload: CoverImageIn,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
):
    require_wholesale(user)
    payment, order, voucher = _load_authorized_payment(db, payment_id, user)
    target = strip_media_signature(payload.image_url.strip())
    _, current_urls = _normalize_image_list(payment.image_url, payment.image_urls)
    if target in current_urls:
        current_urls.remove(target)
        current_urls.insert(0, target)
        payment.image_urls = current_urls
        payment.image_url = current_urls[0]
        _touch_payment_parents(order, voucher)
        db.commit()
        db.refresh(payment)
    return _payment_out(payment)


@router.post("/receiving-costs/{cost_id}/image")
async def upload_cost_image(
    cost_id: str,
    file: UploadFile = File(...),
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
):
    require_wholesale(user)
    cost, receiving, voucher = _load_authorized_cost(db, cost_id, user)

    content_type = file.content_type or ""
    if content_type not in ALLOWED_IMAGE_TYPES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid image format. Allowed formats: JPG, PNG, WEBP, GIF.",
        )
    contents = await file.read()
    if len(contents) > MAX_IMAGE_BYTES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Image size exceeds maximum limit of 10 MB.",
        )
    storage = get_storage_service()
    if not storage.is_configured:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="File storage is temporarily unavailable.",
        )

    ext = ALLOWED_IMAGE_TYPES[content_type]
    file_id = uuid.uuid4().hex[:12]
    filename = f"cost_{file_id}{ext}"
    r2_key = f"wholesale/receipts/{filename}"

    uploaded = storage.upload_file_bytes(contents, r2_key, content_type=content_type)
    if not uploaded:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to save image.",
        )

    new_url = f"/api/wholesale/images/receipts/{filename}"
    _, current_urls = _normalize_image_list(cost.image_url, cost.image_urls)
    if new_url not in current_urls:
        current_urls.append(new_url)
    cost.image_urls = current_urls
    cost.image_url = current_urls[0] if current_urls else None
    _touch_cost_parents(receiving, voucher)
    db.commit()
    db.refresh(cost)
    return _cost_out(cost)


@router.delete("/receiving-costs/{cost_id}/image")
def delete_cost_image(
    cost_id: str,
    target_url: str | None = Query(default=None, alias="image_url"),
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
):
    require_wholesale(user)
    cost, receiving, voucher = _load_authorized_cost(db, cost_id, user)

    storage = get_storage_service()
    _, current_urls = _normalize_image_list(cost.image_url, cost.image_urls)
    if target_url:
        target = strip_media_signature(target_url.strip())
        if target in current_urls:
            current_urls.remove(target)
            filename = Path(target).name
            storage.delete_file(f"wholesale/receipts/{filename}")
            cost.image_urls = current_urls
            cost.image_url = current_urls[0] if current_urls else None
    else:
        for u in current_urls:
            filename = Path(u).name
            storage.delete_file(f"wholesale/receipts/{filename}")
        cost.image_urls = []
        cost.image_url = None

    _touch_cost_parents(receiving, voucher)
    db.commit()
    db.refresh(cost)
    return _cost_out(cost)


@router.put("/receiving-costs/{cost_id}/cover-image")
def set_cost_cover_image(
    cost_id: str,
    payload: CoverImageIn,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
):
    require_wholesale(user)
    cost, receiving, voucher = _load_authorized_cost(db, cost_id, user)
    target = strip_media_signature(payload.image_url.strip())
    _, current_urls = _normalize_image_list(cost.image_url, cost.image_urls)
    if target in current_urls:
        current_urls.remove(target)
        current_urls.insert(0, target)
        cost.image_urls = current_urls
        cost.image_url = current_urls[0]
        _touch_cost_parents(receiving, voucher)
        db.commit()
        db.refresh(cost)
    return _cost_out(cost)


@router.get("/suppliers")
def list_suppliers(search: Annotated[str, Query(max_length=100)] = "", active_only: bool = True,
                   page: Annotated[int, Query(ge=1)] = 1, page_size: Annotated[int, Query(ge=1, le=2000)] = 100,
                   user: User = Depends(get_current_app_user), db: Session = Depends(get_db), response: Response = None):
    require_wholesale(user); rows, total = _list_named(db, WholesaleSupplier, search, active_only, page, page_size)
    response.headers["X-Total-Count"] = str(total); return [_supplier_out(row) for row in rows]


@router.get("/suppliers/{entity_id}")
def read_supplier(entity_id: str, user: User = Depends(get_current_app_user), db: Session = Depends(get_db)):
    require_wholesale(user); return _supplier_out(get_named_entity(db, WholesaleSupplier, entity_id))


@router.post("/suppliers", status_code=status.HTTP_201_CREATED)
def add_supplier(payload: WholesaleSupplierCreate, user: User = Depends(get_current_app_user), db: Session = Depends(get_db)):
    require_wholesale(user); return _supplier_out(_create_with_details(db, WholesaleSupplier, payload))


@router.patch("/suppliers/{entity_id}")
def patch_supplier(entity_id: str, payload: WholesaleSupplierUpdate, user: User = Depends(get_current_app_user), db: Session = Depends(get_db)):
    require_wholesale(user); return _supplier_out(_update_with_details(db, WholesaleSupplier, entity_id, payload))


@router.get("/suppliers/{entity_id}/delete-impact")
def read_supplier_delete_impact(entity_id: str, user: User = Depends(get_current_app_user), db: Session = Depends(get_db)):
    require_wholesale(user)
    return get_supplier_delete_impact(db, entity_id)


@router.delete("/suppliers/{entity_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove_supplier(
    entity_id: str,
    cascade: bool = Query(False),
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> None:
    require_wholesale(user)
    if cascade:
        require_wholesale_admin(user)
    delete_supplier(db, entity_id, operator_id=user.id, cascade=cascade)


@router.get("/customers")
def list_customers(search: Annotated[str, Query(max_length=100)] = "", active_only: bool = True,
                   page: Annotated[int, Query(ge=1)] = 1, page_size: Annotated[int, Query(ge=1, le=2000)] = 100,
                   user: User = Depends(get_current_app_user), db: Session = Depends(get_db), response: Response = None):
    require_wholesale(user); rows, total = _list_named(db, WholesaleCustomer, search, active_only, page, page_size)
    response.headers["X-Total-Count"] = str(total); return [_customer_out(row) for row in rows]


@router.get("/customers/{entity_id}")
def read_customer(entity_id: str, user: User = Depends(get_current_app_user), db: Session = Depends(get_db)):
    require_wholesale(user); return _customer_out(get_named_entity(db, WholesaleCustomer, entity_id))


@router.post("/customers", status_code=status.HTTP_201_CREATED)
def add_customer(payload: WholesaleCustomerCreate, user: User = Depends(get_current_app_user), db: Session = Depends(get_db)):
    require_wholesale(user); return _customer_out(_create_with_details(db, WholesaleCustomer, payload))


@router.patch("/customers/{entity_id}")
def patch_customer(entity_id: str, payload: WholesaleCustomerUpdate, user: User = Depends(get_current_app_user), db: Session = Depends(get_db)):
    require_wholesale(user); return _customer_out(_update_with_details(db, WholesaleCustomer, entity_id, payload))


@router.get("/customers/{entity_id}/delete-impact")
def read_customer_delete_impact(entity_id: str, user: User = Depends(get_current_app_user), db: Session = Depends(get_db)):
    require_wholesale(user)
    return get_customer_delete_impact(db, entity_id)


@router.delete("/customers/{entity_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove_customer(
    entity_id: str,
    cascade: bool = Query(False),
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> None:
    require_wholesale(user)
    if cascade:
        require_wholesale_admin(user)
    delete_customer(db, entity_id, operator_id=user.id, cascade=cascade)


def _list_named(db, model, search, active_only, page, page_size):
    return list_named_entities(db, model, search, not active_only, page, page_size)


def _create_with_details(db, model, payload):
    if model is WholesaleSupplier:
        assert_named_entity_name_available(db, model, payload.name)
    row = create_named_entity(db, model, payload.name, payload.active)
    for field in ("phone", "address"):
        if hasattr(payload, field):
            setattr(row, field, getattr(payload, field))
    if hasattr(payload, "phone") or hasattr(payload, "address"):
        db.commit(); db.refresh(row)
    return row


def _update_with_details(db, model, entity_id, payload):
    row = get_named_entity(db, model, entity_id)
    requested_name = payload.model_dump(exclude_unset=True).get("name")
    if model is WholesaleSupplier and isinstance(requested_name, str):
        assert_named_entity_name_available(db, model, requested_name, row.id)
    for field, value in payload.model_dump(exclude_unset=True).items():
        setattr(row, field, value.strip() if isinstance(value, str) else value)
    from app.wholesale.services.master_data import _commit
    _commit(db, "An entry with this name already exists")
    db.refresh(row)
    return row


def _register_simple_entity_routes(path: str, model, response_key: str, create_schema=NameEntityCreate, update_schema=NameEntityUpdate):
    @router.get(path)
    def list_entity(search: Annotated[str, Query(max_length=100)] = "", active_only: bool = True,
                    page: Annotated[int, Query(ge=1)] = 1, page_size: Annotated[int, Query(ge=1, le=2000)] = 100,
                    user: User = Depends(get_current_app_user), db: Session = Depends(get_db), response: Response = None):
        require_wholesale(user); rows, total = _list_named(db, model, search, active_only, page, page_size)
        response.headers["X-Total-Count"] = str(total); return [_named_out(row, response_key) for row in rows]

    @router.get(f"{path}/{{entity_id}}")
    def read_entity(entity_id: str, user: User = Depends(get_current_app_user), db: Session = Depends(get_db)):
        require_wholesale(user); return _named_out(get_named_entity(db, model, entity_id), response_key)

    @router.post(path, status_code=status.HTTP_201_CREATED)
    def add_entity(payload: create_schema, user: User = Depends(get_current_app_user), db: Session = Depends(get_db)):
        require_wholesale(user)
        row = create_named_entity(db, model, payload.name, payload.active, operator_id=user.id)
        if isinstance(row, WholesalePlace):
            row.is_route_place = bool(payload.is_route_place)
            row.is_receiving_gate = bool(payload.is_receiving_gate)
            row.is_warehouse = bool(payload.is_warehouse)
            db.commit(); db.refresh(row)
        return _named_out(row, response_key)

    @router.patch(f"{path}/{{entity_id}}")
    def patch_entity(entity_id: str, payload: update_schema, user: User = Depends(get_current_app_user), db: Session = Depends(get_db)):
        require_wholesale(user); return _named_out(update_named_entity(db, model, entity_id, payload, operator_id=user.id), response_key)

    @router.delete(f"{path}/{{entity_id}}", status_code=status.HTTP_204_NO_CONTENT)
    def remove_entity(entity_id: str, user: User = Depends(get_current_app_user), db: Session = Depends(get_db)) -> None:
        require_wholesale(user); delete_named_entity(db, model, entity_id, operator_id=user.id)


_register_simple_entity_routes("/carriers", WholesaleCarrier, "carrier_id")
_register_simple_entity_routes("/destinations", WholesaleDestination, "destination_id")
_register_simple_entity_routes("/receiving-gates", WholesaleReceivingGate, "receiving_gate_id")
_register_simple_entity_routes("/fee-types", WholesaleFeeType, "fee_type_id")
_register_simple_entity_routes("/product-groups", WholesaleProductGroup, "product_group_id")
from app.wholesale.services.places import recent_place_roles


@router.get("/places/recent")
def read_recent_place_roles(
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict[str, list[str]]:
    require_wholesale(user)
    return recent_place_roles(db, branch_id=user.branch_id)


_register_simple_entity_routes("/places", WholesalePlace, "place_id", PlaceCreate, PlaceUpdate)


@router.post("/product-groups/{entity_id}/merge")
def merge_product_group_endpoint(
    entity_id: str,
    payload: ProductGroupMergeIn,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
):
    require_wholesale(user)
    return _named_out(
        merge_product_group(db, entity_id, payload.target_group_id, operator_id=user.id),
        "product_group_id",
    )


@router.get("/colors")
def list_colors_endpoint(
    search: Annotated[str, Query(max_length=100)] = "",
    active_only: bool = True,
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=2000)] = 200,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
    response: Response = None,
):
    require_wholesale(user)
    rows, total = list_colors(db, search, not active_only, page, page_size)
    response.headers["X-Total-Count"] = str(total)
    return [_color_out(row) for row in rows]


@router.get("/colors/{entity_id}")
def read_color_endpoint(
    entity_id: str,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
):
    require_wholesale(user)
    return _color_out(get_named_entity(db, WholesaleColor, entity_id))


@router.post("/colors", status_code=status.HTTP_201_CREATED)
def add_color_endpoint(
    payload: WholesaleColorCreate,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
):
    require_wholesale(user)
    return _color_out(
        create_color(
            db,
            payload.name,
            canonical_name=payload.canonical_name,
            active=payload.active,
            operator_id=user.id,
        )
    )


@router.patch("/colors/{entity_id}")
def patch_color_endpoint(
    entity_id: str,
    payload: WholesaleColorUpdate,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
):
    require_wholesale(user)
    return _color_out(update_color(db, entity_id, payload, operator_id=user.id))


@router.delete("/colors/{entity_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove_color_endpoint(
    entity_id: str,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> None:
    require_wholesale(user)
    delete_color(db, entity_id, operator_id=user.id)
