from datetime import date
from pathlib import Path
from typing import Annotated
import uuid

from fastapi import APIRouter, Depends, File, HTTPException, Query, Response, UploadFile, status
from sqlalchemy.orm import Session

from app.core.media_hmac import sign_media_url_list, strip_media_signature
from app.core.security import get_current_app_user
from app.db.session import get_db
from app.models.user import User
from app.services.storage import get_storage_service
from app.wholesale.schemas.master_data import CoverImageIn
from app.wholesale.services.references import allocate_reference
from app.wholesale.models.entities import Shipment, SupplierVoucher
from app.wholesale.schemas.receivings import ReceivingCostIn
from app.wholesale.schemas.supplier_vouchers import (
    SupplierVoucherIn,
    VoucherGateUpdate,
    VoucherDeliveryBatchIn,
    VoucherDeliveryIn,
    VoucherLineLinksIn,
    VoucherLineProductMetaIn,
    VoucherLineSellingPriceIn,
    VoucherPaymentIn,
)
from app.wholesale.services.inventory import (
    _company_stock_consumed_map,
    delete_voucher_delivery,
    list_voucher_deliveries,
    record_voucher_deliveries_batch,
    record_voucher_delivery,
)
from app.wholesale.schemas.write_offs import WriteOffIn
from app.services.branches import resolve_wholesale_branch_id
from app.wholesale.services.lifecycle import get_allowed_voucher_actions, voucher_status
from app.wholesale.services.supplier_vouchers_service import (
    set_line_order_links,
    add_payment,
    create_voucher,
    delete_payment,
    delete_voucher,
    get_voucher,
    get_voucher_delete_impact,
    list_vouchers_page,
    replace_voucher_costs,
    update_payment,
    received_pairs_by_voucher_no,
    update_line_product_meta,
    update_line_selling_price,
    update_voucher,
)
from app.wholesale.services.master_data import (
    stock_code_identity_map,
    stored_inventory_group,
    stored_inventory_groups,
)
from app.wholesale.services.money import voucher_customer_totals, voucher_totals
from app.wholesale.services.voucher_gate import change_voucher_gate
from app.wholesale.services.receiving_allocations import voucher_receiving_summary_detail
from app.wholesale.services.stock_transfers import voucher_receiving_summary
from app.wholesale.services.write_offs import write_off_to_dict, write_off_voucher_line
from app.wholesale.routers.common import paginate, require_wholesale


def _payment_dict(payment) -> dict:
    image_url, image_urls = sign_media_url_list(payment.image_url, getattr(payment, "image_urls", None))
    return {
        "payment_id": payment.id,
        "direction": getattr(payment, "direction", "supplier") or "supplier",
        "customer_id": getattr(payment, "customer_id", None),
        "customer_name": getattr(payment, "customer_name", "") or "",
        "paid_on": payment.paid_on,
        "amount": float(payment.amount),
        "currency_code": payment.currency_code,
        "original_amount": float(payment.original_amount) if payment.original_amount is not None else None,
        "exchange_rate": float(payment.exchange_rate) if payment.exchange_rate is not None else None,
        "image_url": image_url,
        "image_urls": image_urls,
        "note": payment.note,
    }


def _cost_out(cost) -> dict:
    image_url, image_urls = sign_media_url_list(cost.image_url, getattr(cost, "image_urls", None))
    return {
        "cost_id": cost.id,
        "receiving_id": cost.receiving_id,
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


router = APIRouter(prefix="/api/wholesale/supplier-vouchers", tags=["wholesale"])


def _out(
    voucher,
    received_pairs: int,
    received_by_stock: dict[str, int] | None = None,
    has_shipments: bool = False,
    has_receivings: bool = False,
    to_move_pairs: int = 0,
    to_count_pairs: int = 0,
    code_map: dict[str, str] | None = None,
    unassigned_consumed_pairs: dict[str, int] | None = None,
    unassigned_consumed_colors: dict[str, dict[str, int]] | None = None,
) -> dict:
    remaining_by_stock = dict(received_by_stock or {})
    lines = []
    for line in voucher.lines:
        c_code = code_map.get(line.stock_code.strip().casefold(), line.stock_code) if code_map else line.stock_code
        avail_received = remaining_by_stock.get(c_code, remaining_by_stock.get(line.stock_code, 0))
        received = min(avail_received, line.quantity_pairs)
        if c_code in remaining_by_stock:
            remaining_by_stock[c_code] = max(0, remaining_by_stock[c_code] - received)
        else:
            remaining_by_stock[line.stock_code] = max(
                0, remaining_by_stock.get(line.stock_code, 0) - received
            )
        lines.append({
            "voucher_line_id": line.id,
            "stock_code": line.stock_code,
            "display_stock_code": line.display_stock_code or line.stock_code,
            "description": line.description,
            "product_group": stored_inventory_group(line),
            "inventory_groups": stored_inventory_groups(line),
            "color_breakdown": line.color_breakdown,
            "unit": line.unit.value,
            "unit_conversions": line.unit_conversions,
            "quantity_pairs": line.quantity_pairs,
            "received_quantity_pairs": received,
            "lost_quantity_pairs": line.lost_quantity_pairs,
            "remaining_quantity_pairs": max(0, line.quantity_pairs - received - line.lost_quantity_pairs),
            "buying_price": float(line.buying_price),
            "currency_code": line.currency_code,
            "original_buying_price": float(line.original_buying_price) if line.original_buying_price is not None else None,
            "exchange_rate": float(line.exchange_rate) if line.exchange_rate is not None else None,
            "customer_id": getattr(line, "customer_id", None),
            "customer_name": getattr(line, "customer_name", "") or "",
            "selling_price": float(getattr(line, "selling_price", 0) or 0),
            "selling_currency_code": getattr(line, "selling_currency_code", "MMK") or "MMK",
            "original_selling_price": (
                float(line.original_selling_price)
                if getattr(line, "original_selling_price", None) is not None
                else None
            ),
            "selling_exchange_rate": (
                float(line.selling_exchange_rate)
                if getattr(line, "selling_exchange_rate", None) is not None
                else None
            ),
            "delivered_quantity_pairs": getattr(line, "delivered_quantity_pairs", 0) or 0,
            "unassigned_consumed_pairs": (unassigned_consumed_pairs or {}).get(line.id, 0),
            "unassigned_consumed_colors": (unassigned_consumed_colors or {}).get(line.id, {}),
            "color_override": bool(getattr(line, "color_override", False)),
            # The customer-order lines this line was bought for (see SupplyLink).
            "for_orders": [
                {
                    "order_line_id": link.order_line_id,
                    "order_id": link.order_line.order_id,
                    "order_no": link.order_line.order.order_no,
                    "customer_name": link.order_line.order.customer_name,
                    "quantity_pairs": link.quantity_pairs,
                }
                for link in line.order_links
            ],
        })
    payments = [_payment_dict(payment) for payment in voucher.payments]
    totals = voucher_totals(voucher)
    customer_totals = voucher_customer_totals(voucher)
    total_qty_pairs = sum(line["quantity_pairs"] for line in lines)
    rec_qty_pairs = sum(line["received_quantity_pairs"] for line in lines)
    lost_qty_pairs = sum(line["lost_quantity_pairs"] for line in lines)

    eff_has_receivings = has_receivings or rec_qty_pairs > 0
    eff_has_payments = len(payments) > 0
    status_str = voucher_status(
        total_quantity_pairs=total_qty_pairs,
        received_quantity_pairs=rec_qty_pairs,
        lost_quantity_pairs=lost_qty_pairs,
        balance_due=totals["balance_due"],
        has_shipments=has_shipments,
    )
    allowed_actions = get_allowed_voucher_actions(
        status_str,
        has_shipments=has_shipments,
        has_receivings=eff_has_receivings,
        has_payments=eff_has_payments,
    )

    _, signed_photos = sign_media_url_list(None, getattr(voucher, "photo_urls", None))

    return {
        "voucher_id": voucher.id,
        "branch_id": voucher.branch_id,
        "voucher_no": voucher.voucher_no,
        "supplier_id": getattr(voucher, "supplier_id", None),
        "supplier_name": voucher.supplier_name,
        "voucher_date": voucher.voucher_date,
        "carrier_name": voucher.carrier_name,
        "total_packages": voucher.total_packages,
        "receiving_gate": voucher.receiving_gate,
        "note": voucher.note,
        "total_quantity_pairs": total_qty_pairs,
        "received_quantity_pairs": rec_qty_pairs,
        "lost_quantity_pairs": lost_qty_pairs,
        "remaining_quantity_pairs": sum(line["remaining_quantity_pairs"] for line in lines),
        # Counted at a gate that is not a warehouse and not yet moved on.
        "to_move_pairs": to_move_pairs,
        # Moved on to another place that has not counted what arrived yet.
        "to_count_pairs": to_count_pairs,
        "lines": lines,
        "payment": {"account_id": voucher.id, "payments": payments},
        "subtotal_amount": totals["subtotal"],
        "discount_kind": voucher.discount_kind,
        "discount_value": float(voucher.discount_value),
        "discount_exchange_rate": (
            float(voucher.discount_exchange_rate) if voucher.discount_exchange_rate else None
        ),
        "discount_amount": totals["discount"],
        "total_amount": totals["total"],
        "paid_amount": totals["paid"],
        "balance_due": totals["balance_due"],
        "customer_total_amount": customer_totals["total"],
        "customer_paid_amount": customer_totals["paid"],
        "customer_balance_due": customer_totals["balance_due"],
        "status": status_str,
        "allowed_actions": allowed_actions,
        "costs": [_cost_out(cost) for cost in getattr(voucher, "costs", [])],
        "photo_urls": signed_photos,
        "cover_photo_url": signed_photos[-1] if signed_photos else None,
        "version_id": getattr(voucher, "version_id", 1),
    }


def _one(db: Session, voucher) -> dict:
    code_map = stock_code_identity_map(db)
    received_by_no, received_by_stock, receiving_v_nos, pending = voucher_receiving_summary(
        db, [voucher], voucher.branch_id, code_map=code_map
    )
    received_pairs = received_by_no.get(voucher.voucher_no, 0)
    has_shipments_q = db.query(Shipment.id).filter(
        Shipment.voucher_no == voucher.voucher_no
    )
    if voucher.branch_id is not None:
        has_shipments_q = has_shipments_q.filter(Shipment.branch_id == voucher.branch_id)
    has_shipments = has_shipments_q.first() is not None
    has_receivings = received_pairs > 0 or voucher.voucher_no in receiving_v_nos
    company_line_ids = [
        ln.id for ln in voucher.lines if not (getattr(ln, "customer_name", "") or "").strip()
    ]
    unassigned_pairs, unassigned_colors = _company_stock_consumed_map(db, company_line_ids)
    return _out(
        voucher,
        received_pairs,
        {
            stock_code: pairs
            for (voucher_no, stock_code), pairs in received_by_stock.items()
            if voucher_no == voucher.voucher_no
        },
        has_shipments=has_shipments,
        has_receivings=has_receivings,
        to_move_pairs=pending[voucher.id]["to_move"],
        to_count_pairs=pending[voucher.id]["to_count"],
        code_map=code_map,
        unassigned_consumed_pairs=unassigned_pairs,
        unassigned_consumed_colors=unassigned_colors,
    )


@router.get("")
def list_supplier_vouchers(
    search: Annotated[str, Query(max_length=100)] = "",
    payment_status: Annotated[str | None, Query()] = None,
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=2000)] = 100,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
    response: Response = None,
) -> list[dict]:
    require_wholesale(user)
    vouchers, sql_total = list_vouchers_page(
        db,
        user.branch_id,
        search=search,
        payment_status=payment_status,
        page=page,
        page_size=page_size,
    )
    code_map = stock_code_identity_map(db) if vouchers else {}
    v_nos = [voucher.voucher_no for voucher in vouchers]
    received, received_by_stock, receiving_v_nos, pending = voucher_receiving_summary(
        db, vouchers, user.branch_id, code_map=code_map
    )
    company_line_ids = [
        ln.id
        for voucher in vouchers
        for ln in voucher.lines
        if not (getattr(ln, "customer_name", "") or "").strip()
    ]
    unassigned_pairs, unassigned_colors = _company_stock_consumed_map(db, company_line_ids)
    shipment_v_nos = set()
    if v_nos:
        sq = db.query(Shipment.voucher_no).filter(Shipment.voucher_no.in_(v_nos))
        if user.branch_id is not None:
            sq = sq.filter(Shipment.branch_id == user.branch_id)
        shipment_v_nos = {r[0] for r in sq.distinct().all()}

    rows = [
        _out(
            voucher,
            received.get(voucher.voucher_no, 0),
            {
                stock_code: pairs
                for (voucher_no, stock_code), pairs in received_by_stock.items()
                if voucher_no == voucher.voucher_no
            },
            has_shipments=voucher.voucher_no in shipment_v_nos,
            has_receivings=voucher.voucher_no in receiving_v_nos or (received.get(voucher.voucher_no, 0) > 0),
            to_move_pairs=pending[voucher.id]["to_move"],
            to_count_pairs=pending[voucher.id]["to_count"],
            code_map=code_map,
            unassigned_consumed_pairs=unassigned_pairs,
            unassigned_consumed_colors=unassigned_colors,
        )
        for voucher in vouchers
    ]
    if sql_total is not None:
        if response is not None:
            response.headers["X-Total-Count"] = str(sql_total)
        return rows
    if payment_status:
        rows = [
            row for row in rows
            if ("paid" if row["paid_amount"] > 0 and row["balance_due"] <= 0 else "partial" if row["paid_amount"] > 0 else "unpaid") == payment_status
        ]
    return paginate(rows, page, page_size, response)


@router.get("/next-no")
def next_voucher_no(
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    require_wholesale(user)
    return {"voucher_no": allocate_reference(db, SupplierVoucher.voucher_no, user.branch_id, "VCH", date.today())}


@router.put("/{voucher_id}/receiving-gate")
def update_supplier_voucher_receiving_gate(
    voucher_id: str, payload: VoucherGateUpdate,
    user: User = Depends(get_current_app_user), db: Session = Depends(get_db),
) -> dict:
    require_wholesale(user)
    return change_voucher_gate(db, user.branch_id, voucher_id, payload.gate, payload.version_id, user.id)


@router.get("/{voucher_id}/receiving-summary")
def read_supplier_voucher_receiving_summary(
    voucher_id: str,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    require_wholesale(user)
    return voucher_receiving_summary_detail(db, voucher_id, user.branch_id)


@router.get("/{voucher_id}")
def read_supplier_voucher(
    voucher_id: str,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    require_wholesale(user)
    return _one(db, get_voucher(db, voucher_id, user.branch_id))


@router.post("", status_code=status.HTTP_201_CREATED)
def create_supplier_voucher(
    payload: SupplierVoucherIn,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    require_wholesale(user)
    return _one(db, create_voucher(db, resolve_wholesale_branch_id(user, payload.branch_id, db), payload, operator_id=user.id))


@router.put("/{voucher_id}")
def update_supplier_voucher(
    voucher_id: str,
    payload: SupplierVoucherIn,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    require_wholesale(user)
    return _one(db, update_voucher(db, voucher_id, user.branch_id, payload, operator_id=user.id))


@router.put("/{voucher_id}/costs")
def replace_voucher_costs_endpoint(
    voucher_id: str,
    payload: list[ReceivingCostIn],
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    require_wholesale(user)
    voucher = replace_voucher_costs(db, voucher_id, user.branch_id, payload, operator_id=user.id)
    return _one(db, voucher)


@router.get("/{voucher_id}/delete-impact")
def voucher_delete_impact(
    voucher_id: str,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    require_wholesale(user)
    return get_voucher_delete_impact(db, voucher_id, user.branch_id)


@router.delete("/{voucher_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_supplier_voucher(
    voucher_id: str,
    cascade: bool = Query(False),
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> None:
    require_wholesale(user)
    delete_voucher(db, voucher_id, user.branch_id, operator_id=user.id, cascade=cascade)


@router.post("/{voucher_id}/payments", status_code=status.HTTP_201_CREATED)
def create_payment(
    voucher_id: str,
    payload: VoucherPaymentIn,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    require_wholesale(user)
    payment = add_payment(db, voucher_id, user.branch_id, user.id, payload)
    return _payment_dict(payment)


@router.patch("/{voucher_id}/payments/{payment_id}")
def edit_payment(
    voucher_id: str,
    payment_id: str,
    payload: VoucherPaymentIn,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    require_wholesale(user)
    payment = update_payment(db, voucher_id, payment_id, user.branch_id, user.id, payload)
    return _payment_dict(payment)


@router.put("/lines/{line_id}/orders")
def link_voucher_line_to_orders(
    line_id: str,
    payload: VoucherLineLinksIn,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    """Say which customer-order lines this voucher line was bought for (replaces the list)."""
    require_wholesale(user)
    voucher = set_line_order_links(db, line_id, user.branch_id, payload.links)
    return _one(db, voucher)


@router.patch("/lines/{line_id}/selling-price")
def patch_voucher_line_selling_price(
    line_id: str,
    payload: VoucherLineSellingPriceIn,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    """Update selling currency & price on a single voucher line from the customer delivery workspace."""
    require_wholesale(user)
    voucher = update_line_selling_price(
        db, line_id, user.branch_id, payload, operator_id=user.id
    )
    return _one(db, voucher)


@router.patch("/lines/{line_id}/product-meta")
def patch_voucher_line_product_meta(
    line_id: str,
    payload: VoucherLineProductMetaIn,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    """Update display stock code and inventory groups on a single voucher line."""
    require_wholesale(user)
    voucher = update_line_product_meta(
        db, line_id, user.branch_id, payload, operator_id=user.id
    )
    return _one(db, voucher)


@router.post("/lines/{line_id}/write-off", status_code=status.HTTP_201_CREATED)
def write_off_supplier_voucher_line(
    line_id: str,
    payload: WriteOffIn,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    require_wholesale(user)
    entry = write_off_voucher_line(
        db, line_id, payload.quantity, payload.reason, payload.note, user.id,
        branch_id=user.branch_id, color_breakdown=payload.color_breakdown,
    )
    return write_off_to_dict(entry)


@router.delete("/{voucher_id}/payments/{payment_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove_payment(
    voucher_id: str,
    payment_id: str,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> None:
    require_wholesale(user)
    delete_payment(db, voucher_id, payment_id, user.branch_id, operator_id=user.id)


@router.get("/{voucher_id}/deliveries")
def get_voucher_deliveries(
    voucher_id: str,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> list[dict]:
    require_wholesale(user)
    return list_voucher_deliveries(db, voucher_id, user.branch_id)


@router.post("/{voucher_id}/deliveries", status_code=status.HTTP_201_CREATED)
def create_voucher_delivery(
    voucher_id: str,
    payload: VoucherDeliveryIn,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    require_wholesale(user)
    return record_voucher_delivery(db, voucher_id, user.branch_id, user.id, payload)


@router.post("/{voucher_id}/deliveries/batch", status_code=status.HTTP_201_CREATED)
def create_voucher_deliveries_batch(
    voucher_id: str,
    payload: VoucherDeliveryBatchIn,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> list[dict]:
    require_wholesale(user)
    return record_voucher_deliveries_batch(db, voucher_id, user.branch_id, user.id, payload)


@router.delete("/{voucher_id}/deliveries/{movement_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove_voucher_delivery(
    voucher_id: str,
    movement_id: str,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> None:
    require_wholesale(user)
    delete_voucher_delivery(db, voucher_id, movement_id, user.branch_id, user_id=user.id)


_VOUCHER_ALLOWED_IMAGE_TYPES = {
    "image/jpeg": ".jpg",
    "image/jpg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "image/gif": ".gif",
}
_VOUCHER_MAX_IMAGE_BYTES = 10 * 1024 * 1024  # 10MB


def _normalize_voucher_photos(urls: list | None) -> list[str]:
    resolved: list[str] = []
    if urls and isinstance(urls, list):
        for item in urls:
            if isinstance(item, str) and item.strip():
                clean = item.strip()
                if clean not in resolved:
                    resolved.append(clean)
    return resolved


@router.post("/{voucher_id}/photos")
async def upload_supplier_voucher_photo(
    voucher_id: str,
    file: UploadFile = File(...),
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    """Upload a voucher-related photo (supplier slip, customer photo, etc.). The last uploaded photo is the cover."""
    require_wholesale(user)
    voucher = get_voucher(db, voucher_id, user.branch_id)

    content_type = file.content_type or ""
    if content_type not in _VOUCHER_ALLOWED_IMAGE_TYPES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid image format. Allowed formats: JPG, PNG, WEBP, GIF.",
        )
    contents = await file.read()
    if len(contents) > _VOUCHER_MAX_IMAGE_BYTES:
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

    ext = _VOUCHER_ALLOWED_IMAGE_TYPES[content_type]
    filename = f"vch_{uuid.uuid4().hex[:12]}{ext}"
    r2_key = f"wholesale/receipts/{filename}"
    if not storage.upload_file_bytes(contents, r2_key, content_type=content_type):
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to save image.",
        )

    new_url = f"/api/wholesale/images/receipts/{filename}"
    current_urls = _normalize_voucher_photos(getattr(voucher, "photo_urls", None))
    if new_url not in current_urls:
        current_urls.append(new_url)
    voucher.photo_urls = list(current_urls)
    db.commit()
    db.refresh(voucher)
    return _one(db, voucher)


@router.delete("/{voucher_id}/photos")
def delete_supplier_voucher_photo(
    voucher_id: str,
    target_url: str = Query(..., alias="image_url"),
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    """Delete one photo from a supplier voucher."""
    require_wholesale(user)
    voucher = get_voucher(db, voucher_id, user.branch_id)
    target = strip_media_signature(target_url.strip())
    current_urls = _normalize_voucher_photos(getattr(voucher, "photo_urls", None))
    if target in current_urls:
        current_urls.remove(target)
        storage = get_storage_service()
        storage.delete_file(f"wholesale/receipts/{Path(target).name}")
        voucher.photo_urls = list(current_urls)
        db.commit()
        db.refresh(voucher)
    return _one(db, voucher)


@router.put("/{voucher_id}/cover-photo")
def set_supplier_voucher_cover_photo(
    voucher_id: str,
    payload: CoverImageIn,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    """Set the chosen photo as the voucher cover by moving it to the end (last = cover)."""
    require_wholesale(user)
    voucher = get_voucher(db, voucher_id, user.branch_id)
    target = strip_media_signature(payload.image_url.strip())
    current_urls = _normalize_voucher_photos(getattr(voucher, "photo_urls", None))
    if target in current_urls:
        current_urls.remove(target)
        current_urls.append(target)
        voucher.photo_urls = list(current_urls)
        db.commit()
        db.refresh(voucher)
    return _one(db, voucher)

