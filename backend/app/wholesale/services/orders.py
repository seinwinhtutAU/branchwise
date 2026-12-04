"""Customer orders and their customer-side payments.

The quantities delivered to a customer are not written here: Inventory will own those
outgoing movements. Until that phase is connected, an order truthfully reports zero
received pairs. Payments, however, already have a real source of truth and are kept in
``wholesale_payments`` alongside supplier payments.
"""

from datetime import date

from fastapi import HTTPException, status
from sqlalchemy import and_, func, or_
from sqlalchemy.orm import Session, selectinload

from app.wholesale.models.entities import (
    AllocationEvent,
    CustomerOrder,
    CustomerOrderLine,
    SupplierVoucher,
    SupplierVoucherLine,
    SupplyLink,
    WholesalePayment,
    WholesaleWriteOff,
)
from app.wholesale.models.master_data import WholesaleCustomer
from app.wholesale.services.supply_links import order_links_snapshot, restore_order_links
from app.wholesale.services.colors import (
    color_qty_pairs,
    color_qty_pairs_by_color,
    color_qty_problem,
    colors_as_json,
)
from app.wholesale.services.currency import resolve_money
from app.wholesale.services.master_data import (
    canonical_stock_code,
    display_stock_code_for,
    get_or_create_product,
    is_product_active_for_code,
    matching_catalog_stock_codes,
    product_for_stock_code,
    stock_code_identity_map,
    transaction_product_group,
    legacy_product_group,
    stored_inventory_group,
    stored_inventory_groups,
    transaction_product_groups,
)
from app.wholesale.services.inventory import (
    color_pairs_breakdown,
    delivered_color_pairs_by_order,
    allocated_color_pairs_for_stock_code,
    available_color_pairs_for_stock_code,
    delivered_pairs_by_order,
)
from app.wholesale.services.money import order_totals, voucher_price_factor
from app.wholesale.services.references import allocate_reference, retry_on_reference_collision
from app.wholesale.services.shared import assert_expected_version

_LOAD_OPTIONS = (
    selectinload(CustomerOrder.lines)
    .selectinload(CustomerOrderLine.voucher_links)
    .selectinload(SupplyLink.voucher_line)
    .selectinload(SupplierVoucherLine.voucher),
    selectinload(CustomerOrder.payments),
)


def order_status(total_wanted: int, received: int, allocated: int, cancelled: bool, lost: int = 0) -> str:
    """Where this order's goods are, in words a shop owner uses.

    Named after the goods rather than after a step somebody performs: arriving stock is
    allocated to waiting orders by itself now (see auto_allocate_arrivals), so a status
    like "allocating" described an activity nobody was doing. "Part of it has arrived"
    and "all of it has arrived" both come out as ready_to_deliver, because the job they
    ask for is the same one — go and hand over what is here — and how much that is is a
    question the quantities answer.
    """
    if cancelled:
        return "cancelled"
    if total_wanted > 0 and received + lost >= total_wanted:
        return "fulfilled"
    if received > 0:
        return "partly_delivered"
    if allocated > 0:
        return "ready_to_deliver"
    return "waiting_for_stock"


def _load(db: Session, order_id: str, branch_id: str | None) -> CustomerOrder:
    order = db.query(CustomerOrder).options(*_LOAD_OPTIONS).filter(CustomerOrder.id == order_id).first()
    if order is None or (branch_id is not None and order.branch_id != branch_id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Customer order not found")
    return order


def list_orders(db: Session, branch_id: str | None) -> list[CustomerOrder]:
    query = db.query(CustomerOrder).options(*_LOAD_OPTIONS)
    if branch_id is not None:
        query = query.filter(CustomerOrder.branch_id == branch_id)
    return query.order_by(CustomerOrder.order_date.desc(), CustomerOrder.order_no.desc()).all()


def list_orders_page(
    db: Session,
    branch_id: str | None,
    *,
    search: str = "",
    order_status: str | None = None,
    payment_status: str | None = None,
    page: int = 1,
    page_size: int = 100,
) -> tuple[list[CustomerOrder], int | None]:
    query = db.query(CustomerOrder).options(*_LOAD_OPTIONS)
    if branch_id is not None:
        query = query.filter(CustomerOrder.branch_id == branch_id)
    needle = search.strip()
    if needle:
        pattern = f"%{needle}%"
        catalog_codes = matching_catalog_stock_codes(db, needle)
        line_match = (
            CustomerOrderLine.stock_code.ilike(pattern)
            | CustomerOrderLine.display_stock_code.ilike(pattern)
            | CustomerOrderLine.description.ilike(pattern)
        )
        if catalog_codes:
            line_match = line_match | func.lower(CustomerOrderLine.stock_code).in_(catalog_codes)
        query = query.filter(
            CustomerOrder.order_no.ilike(pattern)
            | CustomerOrder.customer_name.ilike(pattern)
            | CustomerOrder.lines.any(line_match)
        )
    if order_status == "cancelled":
        query = query.filter(CustomerOrder.cancelled.is_(True))
    elif order_status is not None:
        query = query.filter(CustomerOrder.cancelled.is_(False))
    query = query.order_by(CustomerOrder.order_date.desc(), CustomerOrder.order_no.desc())
    if order_status is None and payment_status is None:
        total = query.count()
        start = (page - 1) * page_size
        return query.offset(start).limit(page_size).all(), total
    return query.all(), None


def order_price_hints(db: Session, branch_id: str | None) -> dict[str, dict[str, dict]]:
    """Lightweight buying + receiving transport cost hints by stock_code and order_line_id."""
    from app.wholesale.services.money import transportation_by_voucher

    transport_by_voucher = transportation_by_voucher(db, branch_id)

    voucher_query = db.query(SupplierVoucher).options(
        selectinload(SupplierVoucher.lines).selectinload(SupplierVoucherLine.order_links)
    )
    if branch_id is not None:
        voucher_query = voucher_query.filter(SupplierVoucher.branch_id == branch_id)
    vouchers = voucher_query.order_by(SupplierVoucher.voucher_date.desc()).all()

    code_map = stock_code_identity_map(db) if vouchers else {}
    by_stock: dict[str, dict] = {}
    by_order_line: dict[str, dict] = {}
    best_stock_date: dict[str, date] = {}
    best_line_date: dict[str, date] = {}

    for voucher in vouchers:
        total_pairs = sum(max(0, int(line.quantity_pairs)) for line in voucher.lines)
        if total_pairs <= 0:
            continue
        factor = voucher_price_factor(voucher)
        transport_per_pair = transport_by_voucher.get((voucher.branch_id, voucher.voucher_no), 0.0) / total_pairs
        for line in voucher.lines:
            buying_price = float(line.buying_price)
            if buying_price <= 0 or not line.stock_code.strip():
                continue
            hint = {
                "voucher_no": voucher.voucher_no,
                "voucher_date": voucher.voucher_date.isoformat(),
                "buying_per_pair": buying_price * factor,
                "transport_per_pair": transport_per_pair,
            }
            raw_key = line.stock_code.strip().lower()
            canonical_key = code_map.get(raw_key, raw_key).lower()
            for key in {raw_key, canonical_key}:
                if key not in best_stock_date or voucher.voucher_date > best_stock_date[key]:
                    best_stock_date[key] = voucher.voucher_date
                    by_stock[key] = hint
            for link in line.order_links:
                lid = link.order_line_id
                if lid not in best_line_date or voucher.voucher_date > best_line_date[lid]:
                    best_line_date[lid] = voucher.voucher_date
                    by_order_line[lid] = hint

    return {"by_stock": by_stock, "by_order_line": by_order_line}


def get_order(db: Session, order_id: str, branch_id: str | None) -> CustomerOrder:
    return _load(db, order_id, branch_id)


def _build_line_values(db: Session, line_in) -> dict:
    color_breakdown = line_in.color_breakdown.strip()
    problem = color_qty_problem(color_breakdown)
    if problem:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, problem)
    currency_code, selling_price, original_selling_price, exchange_rate = resolve_money(
        line_in.currency_code, line_in.selling_price, line_in.original_selling_price, line_in.exchange_rate,
    )
    product = get_or_create_product(
        db, line_in.stock_code, line_in.description, line_in.product_group, line_in.unit, line_in.unit_conversions,
        line_in.inventory_groups,
    )
    inventory_groups = transaction_product_groups(product, line_in.inventory_groups, line_in.product_group)
    inventory_group = inventory_groups[0]
    return {
        "stock_code": product.stock_code if product is not None else line_in.stock_code.strip().upper(),
        "display_stock_code": display_stock_code_for(product, line_in.display_stock_code, line_in.stock_code, db=db),
        "description": product.description if product is not None else line_in.description.strip(),
        "product_group": legacy_product_group(inventory_group),
        "inventory_group": inventory_group,
        "inventory_groups": inventory_groups,
        "supplier_name": line_in.supplier_name.strip(),
        "color_breakdown": color_breakdown,
        "colors": colors_as_json(color_breakdown),
        "unit": line_in.unit,
        "unit_conversions": line_in.unit_conversions,
        "quantity_pairs": color_qty_pairs(color_breakdown, line_in.unit, line_in.unit_conversions),
        "selling_price": selling_price,
        "currency_code": currency_code,
        "original_selling_price": original_selling_price,
        "exchange_rate": exchange_rate,
    }


def _line(db: Session, line_in) -> CustomerOrderLine:
    return CustomerOrderLine(**_build_line_values(db, line_in))


def _check_no_duplicate_stock_codes(db: Session, lines) -> None:
    # A delivery only records a stock code and a quantity, never which order line it
    # satisfies — two lines for the same stock code would make delivered-quantity
    # attribution ambiguous (see _out in the router). Put the extra quantity on the
    # existing line instead.
    seen = {canonical_stock_code(db, line.stock_code).lower() for line in lines}
    if len(seen) != len(lines):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Each stock code can only appear on one line per order")


from app.wholesale.services.audit import record_audit_log
from app.wholesale.services.lifecycle import (
    OrderAction,
    assert_can_perform_order_action,
)


def order_lifecycle_info(db: Session, order: CustomerOrder, branch_id: str | None) -> tuple[str, bool, bool]:
    delivered = delivered_pairs_by_order(db, [order.id], branch_id).get(order.id, {})
    total_delivered = sum(delivered.values())
    total_wanted = sum(line.quantity_pairs for line in order.lines)
    total_allocated = sum(line.allocated_quantity_pairs for line in order.lines)
    total_lost = sum(line.lost_quantity_pairs for line in order.lines)
    status_str = order_status(total_wanted, total_delivered, total_allocated, order.cancelled, total_lost)
    has_payments = len(order.payments) > 0
    has_movements = total_delivered > 0
    return status_str, has_payments, has_movements


def _resolve_customer_id(db: Session, customer_id: str | None, customer_name: str) -> str | None:
    if customer_id:
        customer = db.get(WholesaleCustomer, customer_id)
        if customer is not None:
            return customer.id
    name = customer_name.strip()
    if not name:
        return None
    matches = (
        db.query(WholesaleCustomer.id)
        .filter(func.lower(func.trim(WholesaleCustomer.name)) == name.casefold())
        .limit(2)
        .all()
    )
    return matches[0][0] if len(matches) == 1 else None


def _assert_customer_active(db: Session, customer_name: str) -> None:
    name = customer_name.strip()
    if not name:
        return
    customer = (
        db.query(WholesaleCustomer)
        .filter(func.lower(WholesaleCustomer.name) == name.casefold())
        .first()
    )
    if customer is not None and not customer.active:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            f"Customer '{name}' is deactivated and cannot place orders.",
        )


def _assert_products_active(db: Session, lines, existing_stock_codes: set[str] | None = None) -> None:
    for line in lines:
        code = (line.stock_code or "").strip()
        if not code:
            continue
        if existing_stock_codes is not None and canonical_stock_code(db, code) in existing_stock_codes:
            continue
        if not is_product_active_for_code(db, code):
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT,
                f"Product '{code}' is deactivated and cannot be added to an order.",
            )


def create_order(
    db: Session,
    branch_id: str | None,
    payload,
    operator_id: str | None = None,
    *, commit: bool = True,
) -> CustomerOrder:
    _check_no_duplicate_stock_codes(db, payload.lines)
    _assert_customer_active(db, payload.customer_name)
    _assert_products_active(db, payload.lines)

    def attempt() -> CustomerOrder:
        resolved_customer_id = _resolve_customer_id(
            db, getattr(payload, "customer_id", None), payload.customer_name
        )
        order = CustomerOrder(
            branch_id=branch_id,
            order_no=allocate_reference(db, CustomerOrder.order_no, branch_id, "ORD", date.today()),
            customer_id=resolved_customer_id,
            customer_name=payload.customer_name.strip(), customer_phone=payload.customer_phone.strip(),
            customer_address=payload.customer_address.strip(), order_date=payload.order_date,
            lines=[_line(db, line) for line in payload.lines],
        )
        db.add(order)
        db.flush()
        record_audit_log(
            db,
            branch_id=branch_id,
            entity_type="order",
            entity_id=order.id,
            action="create",
            operator_id=operator_id,
            summary=f"Created order {order.order_no} for {order.customer_name}",
            payload={
                "order_no": order.order_no,
                "customer_name": order.customer_name,
                "line_count": len(order.lines),
            },
        )
        if commit:
            db.commit()
        return _load(db, order.id, branch_id)

    return retry_on_reference_collision(db, attempt) if commit else attempt()


def update_order(
    db: Session,
    order_id: str,
    branch_id: str | None,
    payload,
    operator_id: str | None = None,
) -> CustomerOrder:
    _check_no_duplicate_stock_codes(db, payload.lines)
    order = _load(db, order_id, branch_id)
    assert_expected_version(order, getattr(payload, "version_id", None))
    if order.customer_name.strip().casefold() != payload.customer_name.strip().casefold():
        _assert_customer_active(db, payload.customer_name)
    existing_lines = {canonical_stock_code(db, line.stock_code): line for line in order.lines}
    _assert_products_active(db, payload.lines, existing_stock_codes=set(existing_lines.keys()))
    status_str, has_payments, has_movements = order_lifecycle_info(db, order, branch_id)
    assert_can_perform_order_action(
        OrderAction.EDIT,
        status_str,
        has_payments=has_payments,
        has_movements=has_movements,
    )
    existing_by_id = {line.id: line for line in order.lines}
    existing_by_stock = {canonical_stock_code(db, line.stock_code): line for line in order.lines}
    link_snapshot = order_links_snapshot(order, db)
    if getattr(payload, "customer_id", None) is not None or order.customer_id is None:
        order.customer_id = _resolve_customer_id(
            db, getattr(payload, "customer_id", None), payload.customer_name
        )
    order.customer_name = payload.customer_name.strip()
    order.customer_phone = payload.customer_phone.strip()
    order.customer_address = payload.customer_address.strip()
    order.order_date = payload.order_date
    delivered_by_stock = delivered_pairs_by_order(db, [order.id], branch_id).get(order.id, {})

    next_lines: list[CustomerOrderLine] = []
    newly_added_lines: list[CustomerOrderLine] = []
    used_line_ids: set[str] = set()
    for line_in in payload.lines:
        values = _build_line_values(db, line_in)
        matched: CustomerOrderLine | None = None
        if getattr(line_in, "order_line_id", None) and line_in.order_line_id in existing_by_id:
            candidate = existing_by_id[line_in.order_line_id]
            if candidate.id not in used_line_ids:
                matched = candidate
        if matched is None:
            candidate = existing_by_stock.get(canonical_stock_code(db, line_in.stock_code))
            if candidate is not None and candidate.id not in used_line_ids:
                matched = candidate

        if matched is not None:
            used_line_ids.add(matched.id)
            prev_allocated_pairs = matched.allocated_quantity_pairs
            prev_allocated_colors = matched.allocated_color_breakdown
            prev_allocated_unit = matched.unit
            prev_lost = matched.lost_quantity_pairs
            for field, val in values.items():
                setattr(matched, field, val)
            matched.lost_quantity_pairs = min(prev_lost, matched.quantity_pairs)
            keep_allocation = False
            if prev_allocated_pairs > 0 and prev_allocated_pairs <= matched.quantity_pairs:
                order_colors = color_qty_pairs_by_color(
                    matched.color_breakdown, matched.unit, matched.unit_conversions
                )
                allocation_colors = color_qty_pairs_by_color(
                    prev_allocated_colors, prev_allocated_unit, matched.unit_conversions
                )
                if not any(pairs > order_colors.get(color, 0) for color, pairs in allocation_colors.items()):
                    keep_allocation = True
            if not keep_allocation:
                matched.allocated_quantity_pairs = 0
                matched.allocated_color_breakdown = ""
            next_lines.append(matched)
        else:
            new_line = CustomerOrderLine(**values)
            next_lines.append(new_line)
            newly_added_lines.append(new_line)

    new_quantities = {
        canonical_stock_code(db, line.stock_code): line.quantity_pairs
        for line in next_lines
    }
    for stock_code, deliv_pairs in delivered_by_stock.items():
        canonical_stock = canonical_stock_code(db, stock_code)
        if deliv_pairs > 0 and new_quantities.get(canonical_stock, 0) < deliv_pairs:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT,
                f"Cannot reduce quantity of '{stock_code}' below already delivered quantity ({deliv_pairs} pairs). "
                f"Resolution: To lower this quantity to {new_quantities.get(canonical_stock, 0)} pairs, "
                "undo or remove the delivered batches under Deliveries first.",
            )
    order.updated_at = func.now()
    order.lines = next_lines
    if newly_added_lines:
        restore_order_links(newly_added_lines, link_snapshot, order.branch_id, db)
    new_total = order_totals(order)["total"]
    paid = sum(float(payment.amount) for payment in order.payments)
    if round(paid, 2) > round(new_total, 2) and round(paid) > round(new_total):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            f"Order total cannot be less than already recorded payments. New total is {new_total:,.0f} MMK but {paid:,.0f} MMK was already paid. "
            "Resolution: Remove or adjust excess payments under Payments before lowering order prices or quantities.",
        )
    record_audit_log(
        db,
        branch_id=order.branch_id,
        entity_type="order",
        entity_id=order.id,
        action="edit",
        operator_id=operator_id,
        summary=f"Updated order {order.order_no}",
        payload={
            "customer_name": order.customer_name,
            "customer_phone": order.customer_phone,
            "customer_address": order.customer_address,
            "line_count": len(order.lines),
        },
    )
    db.commit()
    return _load(db, order_id, branch_id)


def cancel_order(
    db: Session,
    order_id: str,
    branch_id: str | None,
    operator_id: str | None = None,
) -> CustomerOrder:
    order = _load(db, order_id, branch_id)
    status_str, has_payments, has_movements = order_lifecycle_info(db, order, branch_id)
    assert_can_perform_order_action(
        OrderAction.CANCEL,
        status_str,
        has_payments=has_payments,
        has_movements=has_movements,
    )
    order.cancelled = True
    order.updated_at = func.now()
    for line in order.lines:
        line.allocated_quantity_pairs = 0
        line.allocated_color_breakdown = ""
    record_audit_log(
        db,
        branch_id=order.branch_id,
        entity_type="order",
        entity_id=order.id,
        action="cancel",
        operator_id=operator_id,
        summary=f"Cancelled order {order.order_no}",
        payload={"order_no": order.order_no},
    )
    db.commit()
    return _load(db, order_id, branch_id)


def get_order_delete_impact(
    db: Session,
    order_id: str,
    branch_id: str | None,
) -> dict:
    order = _load(db, order_id, branch_id)
    from app.wholesale.models.entities import WholesaleStockMovement

    # 1. Delivered movements (outgoing goods confirmed delivered)
    movements = (
        db.query(WholesaleStockMovement)
        .filter(WholesaleStockMovement.order_id == order.id)
        .all()
    )

    # 2. Payments
    payments = [
        {
            "id": p.id,
            "amount": float(p.amount),
            "currency_code": p.currency_code,
            "paid_on": str(p.paid_on),
            "note": p.note or "",
        }
        for p in order.payments
    ]

    # 3. Supply links
    line_ids = [line.id for line in order.lines]
    supply_links = (
        db.query(SupplyLink)
        .filter(SupplyLink.order_line_id.in_(line_ids))
        .all()
        if line_ids
        else []
    )

    from app.wholesale.services.write_offs import write_off_to_dict

    history = db.query(WholesaleWriteOff).filter(
        WholesaleWriteOff.branch_id == order.branch_id,
        or_(
            and_(WholesaleWriteOff.reference_type == "order", WholesaleWriteOff.reference_id == order.id),
            and_(WholesaleWriteOff.subject_type == "order_line", WholesaleWriteOff.subject_id.in_(line_ids)),
        ),
    ).all()
    blocking_reasons = (
        ["This order has recorded issues or quantity changes and cannot be permanently deleted."] if history else []
    )

    # 4. Allocated pairs to release
    allocated_pairs = sum(line.allocated_quantity_pairs for line in order.lines)

    return {
        "order_no": order.order_no,
        "customer_name": order.customer_name,
        "can_delete": not blocking_reasons,
        "blocking_reasons": blocking_reasons,
        "write_offs": [write_off_to_dict(entry) for entry in history],
        "lines_count": len(order.lines),
        "total_ordered_pairs": sum(line.quantity_pairs for line in order.lines),
        "delivered_movements_count": len(movements),
        "delivered_pairs": sum(m.quantity_pairs for m in movements),
        "payments": payments,
        "allocated_pairs_to_release": allocated_pairs,
        "unlinked_supply_links_count": len(supply_links),
    }


def delete_order(
    db: Session,
    order_id: str,
    branch_id: str | None,
    operator_id: str | None = None,
    cascade: bool = False,
) -> None:
    order = _load(db, order_id, branch_id)
    impact = get_order_delete_impact(db, order_id, branch_id)
    if not impact["can_delete"]:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, impact["blocking_reasons"][0])
    if not cascade:
        status_str, has_payments, has_movements = order_lifecycle_info(db, order, branch_id)
        assert_can_perform_order_action(
            OrderAction.DELETE,
            status_str,
            has_payments=has_payments,
            has_movements=has_movements,
        )
    else:
        from app.wholesale.models.entities import WholesaleStockMovement
        line_ids = [line.id for line in order.lines]

        # 1. Unlink supply links
        if line_ids:
            db.query(SupplyLink).filter(SupplyLink.order_line_id.in_(line_ids)).delete(synchronize_session=False)

        # 2. Delete stock movements (RESTRICT on order_id requires deleting movements first)
        db.query(WholesaleStockMovement).filter(WholesaleStockMovement.order_id == order.id).delete(synchronize_session=False)

        # 3. Payments and lines cascade automatically with order delete
        db.flush()

    record_audit_log(
        db,
        branch_id=order.branch_id,
        entity_type="order",
        entity_id=order.id,
        action="delete",
        operator_id=operator_id,
        summary=f"Permanently deleted customer order {order.order_no} (cascade={cascade})",
        payload={
            "order_no": order.order_no,
            "customer_name": order.customer_name,
            "cascade": cascade,
        },
    )
    db.delete(order)
    db.commit()


def add_payment(db: Session, order_id: str, branch_id: str | None, user_id: str, payload) -> WholesalePayment:
    order = _load(db, order_id, branch_id)
    total = order_totals(order)["total"]
    paid = sum(float(payment.amount) for payment in order.payments)
    code, kyat, original, rate = resolve_money(
        payload.currency_code, payload.amount, payload.original_amount, payload.exchange_rate
    )
    if kyat <= 0:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Payment must be greater than zero")
    if round(paid + float(kyat), 2) > round(total, 2) and round(paid + float(kyat)) > round(total):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Payment cannot exceed the order balance")
    if payload.paid_quantity_pairs is not None:
        already_paid_pairs = sum(payment.paid_quantity_pairs or 0 for payment in order.payments)
        delivered = delivered_pairs_by_order(db, [order.id], branch_id).get(order.id, {})
        delivered_pairs = sum(delivered.values())
        if already_paid_pairs + payload.paid_quantity_pairs > delivered_pairs:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT,
                "Paid pairs cannot exceed delivered pairs.",
            )
    raw_urls = getattr(payload, "image_urls", None) or []
    raw_url = getattr(payload, "image_url", None)
    urls: list[str] = [u.strip() for u in raw_urls if isinstance(u, str) and u.strip()]
    if not urls and raw_url and raw_url.strip():
        urls = [raw_url.strip()]
    primary_url = urls[0] if urls else None

    order.updated_at = func.now()
    payment = WholesalePayment(
        branch_id=order.branch_id, order_id=order.id, direction="customer", paid_on=payload.paid_on,
        amount=kyat, currency_code=code, original_amount=original, exchange_rate=rate,
        paid_quantity_pairs=payload.paid_quantity_pairs,
        image_url=primary_url,
        image_urls=urls,
        note=payload.note.strip(), recorded_by_user_id=user_id,
    )
    db.add(payment)
    db.commit()
    db.refresh(payment)
    return payment


def update_payment(db: Session, order_id: str, payment_id: str, branch_id: str | None, payload) -> WholesalePayment:
    """Change the date, amount or note of a payment already taken against an order."""
    order = _load(db, order_id, branch_id)
    payment = next((entry for entry in order.payments if entry.id == payment_id), None)
    if payment is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Payment not found")
    total = order_totals(order)["total"]
    paid_elsewhere = sum(float(entry.amount) for entry in order.payments if entry.id != payment_id)
    code, kyat, original, rate = resolve_money(
        payload.currency_code, payload.amount, payload.original_amount, payload.exchange_rate
    )
    if kyat <= 0:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Payment must be greater than zero")
    if round(paid_elsewhere + float(kyat), 2) > round(total, 2) and round(paid_elsewhere + float(kyat)) > round(total):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Payment cannot exceed the order balance")
    if "paid_quantity_pairs" in payload.model_fields_set:
        paid_pairs = payload.paid_quantity_pairs
        if paid_pairs is not None:
            other_pairs = sum(p.paid_quantity_pairs or 0 for p in order.payments if p.id != payment.id)
            delivered = sum(delivered_pairs_by_order(db, [order.id], branch_id).get(order.id, {}).values())
            if other_pairs + paid_pairs > delivered:
                raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Paid pairs cannot exceed delivered pairs.")
        payment.paid_quantity_pairs = paid_pairs
    payment.paid_on = payload.paid_on
    payment.amount = kyat
    payment.currency_code = code
    payment.original_amount = original
    payment.exchange_rate = rate
    if hasattr(payload, "image_urls") and payload.image_urls is not None:
        urls = [u.strip() for u in payload.image_urls if isinstance(u, str) and u.strip()]
        payment.image_urls = urls
        payment.image_url = urls[0] if urls else None
    elif payload.image_url is not None:
        raw_u = payload.image_url.strip() if payload.image_url else None
        payment.image_url = raw_u
        payment.image_urls = [raw_u] if raw_u else []
    payment.note = payload.note.strip()
    order.updated_at = func.now()
    db.commit()
    db.refresh(payment)
    return payment


def delete_payment(db: Session, order_id: str, payment_id: str, branch_id: str | None) -> None:
    order = _load(db, order_id, branch_id)
    payment = next((entry for entry in order.payments if entry.id == payment_id), None)
    if payment is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Payment not found")
    order.updated_at = func.now()
    db.delete(payment)
    db.commit()


def allocate_order_line(
    db: Session,
    order_line_id: str,
    branch_id: str | None,
    color_breakdown: str,
    user_id: str,
    *, commit: bool = True,
) -> CustomerOrderLine:
    """Reserve physical stock against one customer-order line.

    The allocation is stored on the line so it survives navigation and a new session.
    The server derives pairs from the colour shorthand and checks both the order's
    remaining demand and stock available after reservations made for other lines.
    """
    line = (
        db.query(CustomerOrderLine)
        .join(CustomerOrder)
        .options(selectinload(CustomerOrderLine.order))
        .filter(CustomerOrderLine.id == order_line_id)
        .with_for_update()
        .first()
    )
    if line is None or (branch_id is not None and line.order.branch_id != branch_id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Customer order line not found")
    status_str, has_payments, has_movements = order_lifecycle_info(db, line.order, branch_id)
    assert_can_perform_order_action(
        OrderAction.ALLOCATE,
        status_str,
        has_payments=has_payments,
        has_movements=has_movements,
    )

    value = color_breakdown.strip()
    if value:
        problem = color_qty_problem(value)
        if problem:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, problem)

    requested_pairs = color_qty_pairs(value, line.unit, line.unit_conversions) if value else 0
    c_code = canonical_stock_code(db, line.stock_code)
    delivered_map = delivered_pairs_by_order(db, [line.order_id], branch_id).get(line.order_id, {})
    delivered = delivered_map.get(c_code, delivered_map.get(line.stock_code, 0))
    remaining = max(0, line.quantity_pairs - delivered - line.lost_quantity_pairs)
    if requested_pairs > remaining:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Allocation cannot exceed what the customer is still owed")

    from app.wholesale.services.inventory import _lock_stock_codes
    _lock_stock_codes(db, branch_id, [line.stock_code])
    requested_colors = color_qty_pairs_by_color(value, line.unit, line.unit_conversions)
    available_colors = available_color_pairs_for_stock_code(db, branch_id, line.stock_code)
    reserved_colors = allocated_color_pairs_for_stock_code(
        db, branch_id, line.stock_code, excluding_line_id=line.id,
    )
    for color, requested in requested_colors.items():
        available = max(0, available_colors.get(color, 0) - reserved_colors.get(color, 0))
        if requested > available:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT,
                f'Color "{color}" is not available for allocation in stock',
            )
    reserved_pairs = sum(reserved_colors.values())
    total_available = max(0, sum(available_colors.values()) - reserved_pairs)
    if requested_pairs > total_available:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Allocation cannot exceed available stock")

    # What the caller sent is what should be set aside *from now on* — the same figure
    # the API hands out, which already has the delivered pairs taken off it. The column
    # underneath keeps the older, cumulative meaning, so the delivered pairs go back on
    # before it is written. Without this the two meanings meet in one field: reading gave
    # the net figure, writing stored it as the gross one, and the next read subtracted
    # the deliveries a second time — so pressing Save on the allocation screen after a
    # part delivery quietly ate the rest of the reservation.
    delivered_colors = delivered_color_pairs_by_order(
        db, line.order_id, line.stock_code, branch_id,
    )
    if delivered_colors:
        stored_colors: dict[str, int] = dict(delivered_colors)
        for color, pairs in requested_colors.items():
            stored_colors[color] = stored_colors.get(color, 0) + pairs
        value = color_pairs_breakdown(stored_colors)
        requested_pairs = sum(stored_colors.values())
    # Nothing delivered yet means the two meanings coincide, so the shorthand the user
    # actually typed is kept as it is — "black1s" reads better than "black6p" everywhere
    # it is shown back to them.

    previous_pairs = line.allocated_quantity_pairs
    previous_colors = line.allocated_color_breakdown
    if requested_pairs != previous_pairs or value != previous_colors:
        db.add(
            AllocationEvent(
                branch_id=line.order.branch_id,
                order_id=line.order_id,
                order_line_id=line.id,
                order_no=line.order.order_no,
                customer_name=line.order.customer_name,
                stock_code=line.stock_code,
                description=line.description,
                product_group=line.product_group,
                inventory_group=stored_inventory_group(line),
                inventory_groups=stored_inventory_groups(line),
                unit=line.unit,
                unit_conversions=line.unit_conversions,
                previous_color_breakdown=previous_colors,
                previous_quantity_pairs=previous_pairs,
                color_breakdown=value,
                quantity_pairs=requested_pairs,
                recorded_by_user_id=user_id,
            )
        )
    line.allocated_quantity_pairs = requested_pairs
    line.allocated_color_breakdown = value
    line.order.updated_at = func.now()
    if commit:
        db.commit()
        db.refresh(line)
    else:
        db.flush()
    return line


def list_allocation_events(
    db: Session,
    branch_id: str | None,
    search: str = "",
) -> list[AllocationEvent]:
    query = db.query(AllocationEvent)
    if branch_id is not None:
        query = query.filter(AllocationEvent.branch_id == branch_id)
    events = query.order_by(AllocationEvent.created_at.desc()).all()
    query_text = search.strip().lower()
    if query_text:
        events = [
            event
            for event in events
            if query_text in event.order_no.lower()
            or query_text in event.customer_name.lower()
            or query_text in event.stock_code.lower()
            or query_text in event.description.lower()
        ]
    return events


def set_lines_supplier(
    db: Session,
    order_line_ids: list[str],
    supplier_name: str,
    branch_id: str | None,
    operator_id: str | None,
) -> int:
    """Records which supplier customer-order lines are bought from.

    The supplier is internal — it only decides which supplier's "what to buy" list a waiting
    product appears in — so it can be set on a line at any stage. One audit entry per order
    keeps a trace of the change.
    """
    name = supplier_name.strip()
    if not name:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Choose a supplier")
    ids = list(dict.fromkeys(order_line_ids))
    query = db.query(CustomerOrderLine).join(CustomerOrder).options(selectinload(CustomerOrderLine.order))
    query = query.filter(CustomerOrderLine.id.in_(ids))
    if branch_id is not None:
        query = query.filter(CustomerOrder.branch_id == branch_id)
    lines = query.all()
    if len(lines) != len(ids):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Customer order line not found")
    by_order: dict[str, list[CustomerOrderLine]] = {}
    for line in lines:
        if line.supplier_name != name:
            by_order.setdefault(line.order_id, []).append(line)
    for order_lines in by_order.values():
        order = order_lines[0].order
        order.updated_at = func.now()
        for line in order_lines:
            line.supplier_name = name
        record_audit_log(
            db,
            branch_id=order.branch_id,
            entity_type="order",
            entity_id=order.id,
            action="edit",
            operator_id=operator_id,
            summary=f"Set the supplier of order {order.order_no} products to {name}",
            payload={"stock_codes": sorted({line.stock_code for line in order_lines}), "supplier_name": name},
        )
    db.commit()
    return sum(len(order_lines) for order_lines in by_order.values())
