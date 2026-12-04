import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile, status
from sqlalchemy import or_
from sqlalchemy.orm import Session

from app.core.media_hmac import sign_media_url
from app.core.security import get_current_app_user
from app.db.session import get_db
from app.models.user import User
from app.services.branches import resolve_wholesale_branch_id
from app.services.storage import get_storage_service
from app.wholesale.models.entities import WholesaleStockMovement
from app.wholesale.routers.common import require_wholesale
from app.wholesale.routers.supplier_vouchers import _payment_dict
from app.wholesale.schemas.supplier_vouchers import (
    CustomerDeliveryBatchIn,
    CustomerDispatchIn,
    CustomerDeliveryBatchUpdateIn,
    CustomerPaymentBatchIn,
    CustomerPaymentUpdateIn,
    DirectStockDeliveryBatchIn,
)
from app.wholesale.services.inventory import (
    delete_customer_delivery,
    delete_customer_delivery_batch,
    list_customer_deliveries,
    record_customer_deliveries_batch,
    record_customer_dispatch,
    record_direct_stock_deliveries,
    update_customer_delivery_batch,
)
from app.wholesale.services.supplier_vouchers_service import (
    add_customer_payment,
    delete_customer_payment,
    list_customer_payments,
    update_customer_payment,
)

router = APIRouter(prefix="/api/wholesale/customers", tags=["wholesale"])


@router.get("/deliveries")
def get_customer_deliveries(
    customer_name: Annotated[str | None, Query(max_length=255)] = None,
    branch_id: Annotated[str | None, Query(max_length=36)] = None,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> list[dict]:
    require_wholesale(user)
    branch_id = resolve_wholesale_branch_id(user, branch_id, db)
    return list_customer_deliveries(db, customer_name, branch_id)


@router.post("/deliveries/batch", status_code=status.HTTP_201_CREATED)
def create_customer_deliveries_batch(
    payload: CustomerDeliveryBatchIn,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> list[dict]:
    require_wholesale(user)
    branch_id = resolve_wholesale_branch_id(user, None, db)
    return record_customer_deliveries_batch(db, branch_id, user.id, payload)


@router.post("/deliveries/from-stock", status_code=status.HTTP_201_CREATED)
def create_direct_stock_deliveries(
    payload: DirectStockDeliveryBatchIn,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> list[dict]:
    require_wholesale(user)
    branch_id = resolve_wholesale_branch_id(user, None, db)
    return record_direct_stock_deliveries(db, branch_id, user.id, payload)


@router.post("/deliveries/dispatch", status_code=status.HTTP_201_CREATED)
def create_customer_dispatch(
    payload: CustomerDispatchIn,
    branch_id: Annotated[str | None, Query(max_length=36)] = None,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> list[dict]:
    require_wholesale(user)
    selected_branch = resolve_wholesale_branch_id(user, branch_id, db)
    return record_customer_dispatch(db, selected_branch, user.id, payload)


@router.delete("/deliveries/{movement_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove_customer_delivery(
    movement_id: str,
    branch_id: Annotated[str | None, Query(max_length=36)] = None,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> None:
    require_wholesale(user)
    branch_id = resolve_wholesale_branch_id(user, branch_id, db)
    delete_customer_delivery(db, movement_id, branch_id, user_id=user.id)


@router.patch("/deliveries/batch/{batch_id}")
def patch_customer_delivery_batch(
    batch_id: str,
    payload: CustomerDeliveryBatchUpdateIn,
    branch_id: Annotated[str | None, Query(max_length=36)] = None,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> list[dict]:
    require_wholesale(user)
    branch_id = resolve_wholesale_branch_id(user, branch_id, db)
    return update_customer_delivery_batch(db, batch_id, branch_id, user.id, payload)


_ALLOWED_IMAGE_TYPES = {
    "image/jpeg": ".jpg",
    "image/jpg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "image/gif": ".gif",
}
_MAX_IMAGE_BYTES = 10 * 1024 * 1024


@router.post("/deliveries/batch/{batch_id}/photo")
async def upload_customer_delivery_batch_photo(
    batch_id: str,
    file: UploadFile = File(...),
    branch_id: Annotated[str | None, Query(max_length=36)] = None,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    require_wholesale(user)
    branch_id = resolve_wholesale_branch_id(user, branch_id, db)

    query = db.query(WholesaleStockMovement).filter(
        WholesaleStockMovement.delivery_batch_id == batch_id,
        or_(
            WholesaleStockMovement.voucher_line_id.is_not(None),
            WholesaleStockMovement.source_voucher_line_id.is_not(None),
        ),
    )
    if branch_id is not None:
        query = query.filter(WholesaleStockMovement.branch_id == branch_id)
    rows = query.all()
    if not rows:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Delivery batch not found")

    content_type = file.content_type or ""
    if content_type not in _ALLOWED_IMAGE_TYPES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid image format. Allowed formats: JPG, PNG, WEBP, GIF.",
        )
    contents = await file.read()
    if len(contents) > _MAX_IMAGE_BYTES:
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

    ext = _ALLOWED_IMAGE_TYPES[content_type]
    filename = f"sale_{uuid.uuid4().hex[:12]}{ext}"
    r2_key = f"wholesale/receipts/{filename}"
    if not storage.upload_file_bytes(contents, r2_key, content_type=content_type):
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to save image.",
        )

    new_url = f"/api/wholesale/images/receipts/{filename}"
    existing = list(getattr(rows[0], "batch_payment_photos", None) or [])
    if new_url not in existing:
        existing.append(new_url)
    for row in rows:
        row.batch_payment_photos = list(existing)
    db.commit()
    return {
        "url": sign_media_url(new_url),
        "payment_photos": [sign_media_url(u) for u in existing],
    }


@router.delete("/deliveries/batch/{batch_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove_customer_delivery_batch(
    batch_id: str,
    branch_id: Annotated[str | None, Query(max_length=36)] = None,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> None:
    require_wholesale(user)
    branch_id = resolve_wholesale_branch_id(user, branch_id, db)
    delete_customer_delivery_batch(db, batch_id, branch_id, user_id=user.id)


@router.get("/payments")
def get_customer_payments(
    customer_name: Annotated[str | None, Query(max_length=255)] = None,
    branch_id: Annotated[str | None, Query(max_length=36)] = None,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> list[dict]:
    require_wholesale(user)
    branch_id = resolve_wholesale_branch_id(user, branch_id, db)
    payments = list_customer_payments(db, branch_id, customer_name)
    return [
        {**_payment_dict(p), "voucher_id": p.voucher_id}
        for p in payments
    ]


@router.post("/payments", status_code=status.HTTP_201_CREATED)
def create_customer_payment(
    payload: CustomerPaymentBatchIn,
    branch_id: Annotated[str | None, Query(max_length=36)] = None,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    require_wholesale(user)
    branch_id = resolve_wholesale_branch_id(user, branch_id, db)
    payment = add_customer_payment(db, branch_id, user.id, payload)
    return {**_payment_dict(payment), "voucher_id": payment.voucher_id}


@router.delete("/payments/{payment_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove_customer_payment(
    payment_id: str,
    branch_id: Annotated[str | None, Query(max_length=36)] = None,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> None:
    require_wholesale(user)
    branch_id = resolve_wholesale_branch_id(user, branch_id, db)
    delete_customer_payment(db, payment_id, branch_id, operator_id=user.id)


@router.patch("/payments/{payment_id}")
def patch_customer_payment(
    payment_id: str,
    payload: CustomerPaymentUpdateIn,
    branch_id: Annotated[str | None, Query(max_length=36)] = None,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    require_wholesale(user)
    branch_id = resolve_wholesale_branch_id(user, branch_id, db)
    payment = update_customer_payment(db, payment_id, branch_id, user.id, payload)
    return {**_payment_dict(payment), "voucher_id": payment.voucher_id}
