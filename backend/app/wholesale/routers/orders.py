from datetime import date
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Response, status
from sqlalchemy.orm import Session

from app.core.media_hmac import sign_media_url_list
from app.core.security import get_current_app_user
from app.db.session import get_db
from app.models.user import User
from app.wholesale.models.entities import CustomerOrder
from app.wholesale.schemas.orders import OrderIn, OrderLineAllocationIn, OrderLinesSupplierIn, OrderPaymentIn
from app.wholesale.schemas.write_offs import WriteOffIn
from app.services.branches import resolve_wholesale_branch_id
from app.wholesale.services.orders import (
    add_payment,
    allocate_order_line,
    cancel_order,
    create_order,
    delete_order,
    get_order_delete_impact,
    delete_payment,
    get_order,
    list_allocation_events,
    list_orders,
    list_orders_page,
    order_price_hints,
    update_order,
    update_payment,
    order_status,
    set_lines_supplier,
)
from app.wholesale.services.master_data import (
    stock_code_identity_map,
    stored_inventory_group,
    stored_inventory_groups,
)
from app.wholesale.services.lifecycle import get_allowed_order_actions
from app.wholesale.services.money import order_totals
from app.wholesale.services.inventory import (
    color_pairs_breakdown,
    delivered_color_pairs_by_orders,
    delivered_pairs_by_order,
    effective_allocated_color_pairs,
)
from app.wholesale.services.references import allocate_reference
from app.wholesale.services.write_offs import write_off_order_line, write_off_to_dict
from app.wholesale.routers.common import paginate, require_wholesale

router = APIRouter(prefix="/api/wholesale/orders", tags=["wholesale"])


def _visible_branch_id(user: User, branch_id: str | None) -> str | None:
    """For a read: a branch-scoped account's own branch always wins; an admin with no
    branch_id filter sees every branch (None = unrestricted), same as every other
    wholesale list endpoint. Unlike resolve_wholesale_branch_id, this never raises —
    "show me everything" is a perfectly good answer for admin on a read, just not on a
    write, which needs to say which branch owns the new row."""
    return user.branch_id if user.branch_id is not None else branch_id


def _out(
    order,
    delivered_by_stock: dict[str, int] | None = None,
    delivered_colors_by_stock: dict[str, dict[str, int]] | None = None,
    code_map: dict[str, str] | None = None,
) -> dict:
    delivered_by_stock = delivered_by_stock or {}
    delivered_colors_by_stock = delivered_colors_by_stock or {}
    lines = []
    for line in order.lines:
        c_code = code_map.get(line.stock_code.strip().casefold(), line.stock_code) if code_map else line.stock_code
        deliv_qty = delivered_by_stock.get(c_code, delivered_by_stock.get(line.stock_code, 0))
        deliv_colors = delivered_colors_by_stock.get(c_code, delivered_colors_by_stock.get(line.stock_code))
        effective_colors = effective_allocated_color_pairs(
            line,
            deliv_colors,
        )
        stored_colors = effective_allocated_color_pairs(line)
        lines.append({
            "order_line_id": line.id,
            "stock_code": line.stock_code,
            "display_stock_code": line.display_stock_code or line.stock_code,
            "description": line.description,
            "product_group": stored_inventory_group(line),
            "inventory_groups": stored_inventory_groups(line),
            "supplier_name": line.supplier_name,
            "color_breakdown": line.color_breakdown,
            "unit": line.unit.value,
            "unit_conversions": line.unit_conversions,
            "quantity_pairs": line.quantity_pairs,
            "allocated_quantity_pairs": sum(effective_colors.values()),
            "allocated_color_breakdown": (
                line.allocated_color_breakdown
                if effective_colors == stored_colors
                else color_pairs_breakdown(effective_colors)
            ),
            "delivered_quantity_pairs": min(
                deliv_qty, line.quantity_pairs
            ),
            # What has gone out, by colour. The screen needs this to know how much of a
            # single colour is still owed — the ordered colours alone only give it the
            # line total, which let a per-colour over-delivery be typed and then refused
            # by the server. A stock code can only appear on one line of an order, so
            # this maps to exactly this line.
            "delivered_color_breakdown": color_pairs_breakdown(
                deliv_colors or {}
            ),
            "lost_quantity_pairs": line.lost_quantity_pairs,
            # The supplier-voucher lines bought for this line (see SupplyLink).
            "supplied_by": [
                {
                    "voucher_line_id": link.voucher_line_id,
                    "voucher_id": link.voucher_line.voucher_id,
                    "voucher_no": link.voucher_line.voucher.voucher_no,
                    "supplier_name": link.voucher_line.voucher.supplier_name,
                    "quantity_pairs": link.quantity_pairs,
                }
                for link in line.voucher_links
            ],
            "remaining_quantity_pairs": max(
                0,
                line.quantity_pairs
                - min(deliv_qty, line.quantity_pairs)
                - line.lost_quantity_pairs,
            ),
            "selling_price": float(line.selling_price),
            "currency_code": line.currency_code,
            "original_selling_price": float(line.original_selling_price) if line.original_selling_price is not None else None,
            "exchange_rate": float(line.exchange_rate) if line.exchange_rate is not None else None,
        })
    payments = []
    for payment in order.payments:
        image_url, image_urls = sign_media_url_list(
            payment.image_url, getattr(payment, "image_urls", None)
        )
        payments.append({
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
        })
    totals = order_totals(order)
    received = sum(line["delivered_quantity_pairs"] for line in lines)
    total_wanted = sum(line["quantity_pairs"] for line in lines)
    allocated = sum(line["allocated_quantity_pairs"] for line in lines)
    lost = sum(line["lost_quantity_pairs"] for line in lines)
    status_value = order_status(total_wanted, received, allocated, order.cancelled, lost)
    allowed_actions = get_allowed_order_actions(
        status_value,
        has_payments=len(payments) > 0,
        has_movements=received > 0,
    )
    return {
        "order_id": order.id,
        "branch_id": order.branch_id,
        "order_no": order.order_no,
        "customer_id": getattr(order, "customer_id", None),
        "customer_name": order.customer_name,
        "customer_phone": order.customer_phone,
        "customer_address": order.customer_address,
        "order_date": order.order_date,
        "total_quantity_pairs": total_wanted,
        "delivered_quantity_pairs": received,
        "lost_quantity_pairs": lost,
        "remaining_quantity_pairs": max(0, total_wanted - received - lost),
        "order_status": status_value,
        "allowed_actions": allowed_actions,
        "version_id": getattr(order, "version_id", 1),
        "lines": lines,
        "payment": {"account_id": order.id, "payments": payments},
        "total_amount": totals["total"],
        "paid_amount": totals["paid"],
        "balance_due": totals["balance_due"],
    }


def _delivered_colors(
    db: Session,
    order: CustomerOrder,
    branch_id: str | None,
    *,
    code_map: dict[str, str] | None = None,
) -> dict[str, dict[str, int]]:
    by_canonical = delivered_color_pairs_by_orders(
        db, [order.id], branch_id, code_map=code_map
    ).get(order.id, {})
    if code_map is None and by_canonical:
        code_map = stock_code_identity_map(db)
    map_lookup = code_map or {}
    return {
        line.stock_code: by_canonical.get(
            map_lookup.get(line.stock_code.strip().casefold(), line.stock_code.strip().upper()),
            {},
        )
        for line in order.lines
    }


def _single_order_out(
    db: Session,
    order: CustomerOrder,
    branch_id: str | None,
    *,
    include_deliveries: bool = True,
) -> dict:
    code_map = stock_code_identity_map(db)
    delivered = (
        delivered_pairs_by_order(db, [order.id], branch_id, code_map=code_map).get(order.id)
        if include_deliveries
        else None
    )
    delivered_colors = (
        _delivered_colors(db, order, branch_id, code_map=code_map)
        if include_deliveries
        else {}
    )
    return _out(order, delivered, delivered_colors, code_map=code_map)


@router.get("")
def list_customer_orders(
    branch_id: Annotated[str | None, Query()] = None,
    search: Annotated[str, Query(max_length=100)] = "",
    order_status: Annotated[str | None, Query()] = None,
    payment_status: Annotated[str | None, Query()] = None,
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=2000)] = 100,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
    response: Response = None,
) -> list[dict]:
    require_wholesale(user)
    resolved_branch_id = _visible_branch_id(user, branch_id)
    orders, sql_total = list_orders_page(
        db,
        resolved_branch_id,
        search=search,
        order_status=order_status,
        payment_status=payment_status,
        page=page,
        page_size=page_size,
    )
    order_ids = [order.id for order in orders]
    code_map = stock_code_identity_map(db) if orders else {}
    delivered = delivered_pairs_by_order(db, order_ids, resolved_branch_id, code_map=code_map)
    delivered_colors_by_order = delivered_color_pairs_by_orders(
        db, order_ids, resolved_branch_id, code_map=code_map
    )
    rows = [
        _out(
            order,
            delivered.get(order.id),
            delivered_colors_by_order.get(order.id, {}),
            code_map=code_map,
        )
        for order in orders
    ]
    if sql_total is not None:
        if response is not None:
            response.headers["X-Total-Count"] = str(sql_total)
        return rows
    if order_status:
        rows = [row for row in rows if row["order_status"] == order_status]
    if payment_status:
        rows = [
            row for row in rows
            if ("paid" if row["paid_amount"] > 0 and row["balance_due"] <= 0 else "partial" if row["paid_amount"] > 0 else "unpaid") == payment_status
        ]
    return paginate(rows, page, page_size, response)


@router.get("/allocations")
def list_customer_order_allocations(
    branch_id: Annotated[str | None, Query()] = None,
    search: Annotated[str, Query(max_length=100)] = "",
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=2000)] = 100,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
    response: Response = None,
) -> list[dict]:
    require_wholesale(user)
    resolved_branch_id = _visible_branch_id(user, branch_id)
    events = paginate(list_allocation_events(db, resolved_branch_id, search), page, page_size, response)
    return [
        {
            "event_id": event.id,
            "order_id": event.order_id,
            "order_line_id": event.order_line_id,
            "order_no": event.order_no,
            "customer_name": event.customer_name,
            "stock_code": event.stock_code,
            "description": event.description,
            "product_group": stored_inventory_group(event),
            "inventory_groups": stored_inventory_groups(event),
            "unit": event.unit.value,
            "unit_conversions": event.unit_conversions,
            "previous_color_breakdown": event.previous_color_breakdown,
            "previous_quantity_pairs": event.previous_quantity_pairs,
            "color_breakdown": event.color_breakdown,
            "quantity_pairs": event.quantity_pairs,
            "recorded_by_user_id": event.recorded_by_user_id,
            "created_at": event.created_at,
        }
        for event in events
    ]


@router.get("/next-no")
def next_order_no(
    branch_id: Annotated[str | None, Query()] = None,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    require_wholesale(user)
    resolved_branch_id = _visible_branch_id(user, branch_id)
    return {"order_no": allocate_reference(db, CustomerOrder.order_no, resolved_branch_id, "ORD", date.today())}


@router.get("/price-hints")
def get_order_price_hints(
    branch_id: Annotated[str | None, Query()] = None,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    require_wholesale(user)
    resolved_branch_id = _visible_branch_id(user, branch_id)
    return order_price_hints(db, resolved_branch_id)


@router.get("/{order_id}")
def read_customer_order(order_id: str, user: User = Depends(get_current_app_user), db: Session = Depends(get_db)) -> dict:
    require_wholesale(user)
    order = get_order(db, order_id, user.branch_id)
    return _single_order_out(db, order, user.branch_id)


@router.post("", status_code=status.HTTP_201_CREATED)
def create_customer_order(payload: OrderIn, user: User = Depends(get_current_app_user), db: Session = Depends(get_db)) -> dict:
    require_wholesale(user)
    branch_id = resolve_wholesale_branch_id(user, payload.branch_id, db)
    order = create_order(db, branch_id, payload, operator_id=user.id)
    return _single_order_out(db, order, branch_id, include_deliveries=False)


@router.put("/{order_id}")
def update_customer_order(order_id: str, payload: OrderIn, user: User = Depends(get_current_app_user), db: Session = Depends(get_db)) -> dict:
    require_wholesale(user)
    order = update_order(db, order_id, user.branch_id, payload, operator_id=user.id)
    return _single_order_out(db, order, user.branch_id)


@router.post("/{order_id}/cancel")
def cancel_customer_order(order_id: str, user: User = Depends(get_current_app_user), db: Session = Depends(get_db)) -> dict:
    require_wholesale(user)
    order = cancel_order(db, order_id, user.branch_id, operator_id=user.id)
    return _single_order_out(db, order, user.branch_id)


@router.get("/{order_id}/delete-impact")
def order_delete_impact(
    order_id: str,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    require_wholesale(user)
    return get_order_delete_impact(db, order_id, user.branch_id)


@router.delete("/{order_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove_customer_order(
    order_id: str,
    cascade: bool = Query(False),
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> None:
    require_wholesale(user)
    delete_order(db, order_id, user.branch_id, operator_id=user.id, cascade=cascade)


@router.post("/{order_id}/payments", status_code=status.HTTP_201_CREATED)
def create_customer_payment(order_id: str, payload: OrderPaymentIn, user: User = Depends(get_current_app_user), db: Session = Depends(get_db)) -> dict:
    require_wholesale(user)
    payment = add_payment(db, order_id, user.branch_id, user.id, payload)
    image_url, image_urls = sign_media_url_list(
        payment.image_url, getattr(payment, "image_urls", None)
    )
    return {
        "payment_id": payment.id,
        "paid_on": payment.paid_on,
        "amount": float(payment.amount),
        "paid_quantity_pairs": payment.paid_quantity_pairs,
        "image_url": image_url,
        "image_urls": image_urls,
        "note": payment.note,
    }


@router.patch("/{order_id}/payments/{payment_id}")
def edit_customer_payment(order_id: str, payment_id: str, payload: OrderPaymentIn, user: User = Depends(get_current_app_user), db: Session = Depends(get_db)) -> dict:
    require_wholesale(user)
    payment = update_payment(db, order_id, payment_id, user.branch_id, payload)
    image_url, image_urls = sign_media_url_list(
        payment.image_url, getattr(payment, "image_urls", None)
    )
    return {
        "payment_id": payment.id,
        "paid_on": payment.paid_on,
        "amount": float(payment.amount),
        "paid_quantity_pairs": payment.paid_quantity_pairs,
        "image_url": image_url,
        "image_urls": image_urls,
        "note": payment.note,
    }


@router.put("/lines/supplier")
def update_customer_order_lines_supplier(
    payload: OrderLinesSupplierIn,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    require_wholesale(user)
    changed = set_lines_supplier(
        db, payload.order_line_ids, payload.supplier_name, user.branch_id, user.id,
    )
    return {"changed": changed}


@router.put("/lines/{order_line_id}/allocation")
def update_customer_order_line_allocation(
    order_line_id: str,
    payload: OrderLineAllocationIn,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    require_wholesale(user)
    line = allocate_order_line(db, order_line_id, user.branch_id, payload.color_breakdown, user.id)
    order = get_order(db, line.order_id, user.branch_id)
    return _single_order_out(db, order, user.branch_id)


@router.post("/lines/{line_id}/write-off", status_code=status.HTTP_201_CREATED)
def write_off_customer_order_line(
    line_id: str,
    payload: WriteOffIn,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    require_wholesale(user)
    entry = write_off_order_line(
        db, line_id, payload.quantity, payload.reason, payload.note, user.id,
        branch_id=user.branch_id, color_breakdown=payload.color_breakdown,
    )
    return write_off_to_dict(entry)


@router.delete("/{order_id}/payments/{payment_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove_customer_payment(order_id: str, payment_id: str, user: User = Depends(get_current_app_user), db: Session = Depends(get_db)) -> None:
    require_wholesale(user)
    delete_payment(db, order_id, payment_id, user.branch_id)
