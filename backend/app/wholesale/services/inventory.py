from app.wholesale.services.opening_inventory import opening_rows, opening_colors, legacy_group
"""Computed wholesale stock and the outgoing deliveries that reduce it."""

from collections import defaultdict
from collections.abc import Iterable
from datetime import date
from hashlib import sha256
import uuid

from fastapi import HTTPException, status
from fastapi.encoders import jsonable_encoder
from sqlalchemy import func, or_, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, selectinload

from app.core.media_hmac import sign_media_url, strip_media_signature
from app.wholesale.services.stock_transfers import received_colors, received_pairs
from app.wholesale.models.entities import (
    CustomerOrder,
    CustomerOrderLine,
    Receiving,
    ReceivingItem,
    ReceivingPackage,
    StockTransfer,
    StockTransferLine,
    SupplierVoucher,
    SupplierVoucherLine,
    WholesaleDispatchRequest,
    WholesaleUnit,
    WholesaleStockMovement,
)
from app.wholesale.services.audit import record_audit_log
from app.wholesale.services.currency import resolve_money
from app.wholesale.services.places import is_warehouse, warehouse_names
from app.wholesale.services.master_data import (
    canonical_stock_code,
    equivalent_stock_codes,
    product_for_stock_code,
    stock_code_identity_map,
    stored_inventory_group,
    stored_inventory_groups,
)
from app.wholesale.services.colors import (
    color_qty_pairs,
    color_qty_pairs_by_color,
    color_qty_problem,
    colors_as_json,
)


def _orders_query(db: Session, branch_id: str | None):
    query = db.query(CustomerOrder).options(selectinload(CustomerOrder.lines))
    return query.filter(CustomerOrder.branch_id == branch_id) if branch_id is not None else query


def _receivings(db: Session, branch_id: str | None) -> list[Receiving]:
    query = db.query(Receiving).options(
        selectinload(Receiving.packages).selectinload(ReceivingPackage.items)
    )
    if branch_id is not None:
        query = query.filter(Receiving.branch_id == branch_id)
    return query.all()


def incoming_movements(
    db: Session, branch_id: str | None, *, stock_codes: list[str] | None = None
) -> list[dict]:
    rows: list[dict] = []
    norm_codes = {c.strip().lower() for c in stock_codes if c.strip()} if stock_codes is not None else None
    if norm_codes is not None and not norm_codes:
        return []
    warehouses = warehouse_names(db)
    query = db.query(Receiving).options(
        selectinload(Receiving.packages).selectinload(ReceivingPackage.items)
    )
    if branch_id is not None:
        query = query.filter(Receiving.branch_id == branch_id)
    if norm_codes is not None:
        query = query.filter(
            Receiving.packages.any(
                ReceivingPackage.opened.is_(True)
                & ReceivingPackage.items.any(func.lower(func.trim(ReceivingItem.stock_code)).in_(norm_codes))
            )
        )
    for receiving in query.all():
        for package in receiving.packages:
            if not package.opened:
                continue
            for item in package.items:
                clean_code = item.stock_code.strip()
                if clean_code == "" or item.quantity_pairs <= 0:
                    continue
                if norm_codes is not None and clean_code.lower() not in norm_codes:
                    continue
                rows.append({
                    "movement_id": f"in-{package.id}-{item.id}", "movement_type": "in",
                    "stock_code": item.stock_code, "description": item.description,
                    "product_group": stored_inventory_group(item), "color_breakdown": item.color_breakdown,
                    "product_groups": stored_inventory_groups(item),
                    "quantity_pairs": item.quantity_pairs, "unit_conversions": item.unit_conversions,
                    "location": receiving.gate,
                    # Counted at a gate that is not a warehouse is not warehouse stock yet.
                    "at_warehouse": receiving.gate.strip().lower() in warehouses,
                    "moved_on": package.received_on or receiving.received_on,
                    "reference": receiving.receiving_no, "counterparty_name": receiving.supplier_name,
                    "note": package.note, "voucher_no": receiving.voucher_no,
                })
    for batch, item in opening_rows(db, branch_id):
        if norm_codes is not None and item['stock_code'].casefold() not in norm_codes:
            continue
        rows.append(dict(movement_id=f"opening-{batch.id}-{item['source_row']}", movement_type="in",
            stock_code=item['stock_code'], description=item['description'],
            product_group=legacy_group(item['product_group']),
            product_groups=[item['product_group']], color_breakdown=f"Unspecified{item['quantity_pairs']}p",
            quantity_pairs=item['quantity_pairs'], unit_conversions={'pair':1}, unit='pair',
            location=batch.location, at_warehouse=True, moved_on=batch.opening_on,
            reference=f"Opening Inventory {batch.id[:8]}", counterparty_name="", note="POS opening inventory", voucher_no=""))
    return rows


def transfer_movements(
    db: Session, branch_id: str | None, *, stock_codes: list[str] | None = None
) -> list[dict]:
    """Stock moved between places: one row leaving the gate, and one arriving in the warehouse once
    the warehouse has counted it."""
    norm_codes = {c.strip().lower() for c in stock_codes if c.strip()} if stock_codes is not None else None
    if norm_codes is not None and not norm_codes:
        return []
    query = db.query(StockTransfer).options(selectinload(StockTransfer.lines))
    if branch_id is not None:
        query = query.filter(StockTransfer.branch_id == branch_id)
    if norm_codes is not None:
        query = query.filter(
            StockTransfer.lines.any(func.lower(func.trim(StockTransferLine.stock_code)).in_(norm_codes))
        )
    rows: list[dict] = []
    for transfer in query.all():
        for line in transfer.lines:
            if norm_codes is not None and line.stock_code.strip().lower() not in norm_codes:
                continue
            base = {
                "stock_code": line.stock_code, "description": line.description,
                "product_group": stored_inventory_group(line), "color_breakdown": line.color_breakdown,
                "product_groups": stored_inventory_groups(line),
                "quantity_pairs": line.quantity_pairs, "unit_conversions": line.unit_conversions,
                "moved_on": transfer.moved_on, "reference": transfer.voucher_no,
                "counterparty_name": transfer.supplier_name, "note": transfer.note,
                "voucher_no": transfer.voucher_no, "voucher_id": transfer.voucher_id,
            }
            rows.append({**base, "movement_id": f"tout-{transfer.id}-{line.id}",
                         "movement_type": "transfer_out", "location": transfer.from_location})
            # The warehouse only has what it counted; until then the goods are on their way.
            if line.counted_quantity_pairs is None:
                continue
            rows.append({**base, "movement_id": f"tin-{transfer.id}-{line.id}",
                         "movement_type": "transfer_in", "location": transfer.to_location,
                         "color_breakdown": line.counted_color_breakdown or "",
                         "quantity_pairs": received_pairs(line)})
    return rows


def _transfer_delta(
    db: Session,
    branch_id: str | None,
    stock_code: str,
    location: str,
    *,
    include_voucher_out: bool = True,
) -> dict[str, int]:
    """Net colour pairs a place gained (+) or lost (-) through transfers."""
    query = (
        db.query(StockTransferLine, StockTransfer)
        .join(StockTransfer, StockTransferLine.transfer_id == StockTransfer.id)
        .filter(
            StockTransferLine.stock_code.in_(equivalent_stock_codes(db, stock_code)),
            (StockTransfer.to_location == location) | (StockTransfer.from_location == location),
        )
    )
    if branch_id is not None:
        query = query.filter(StockTransfer.branch_id == branch_id)
    delta: dict[str, int] = defaultdict(int)
    for line, transfer in query.all():
        if transfer.to_location == location:
            for color, pairs in received_colors(line).items():
                delta[color] += pairs
        is_gate_transfer = transfer.voucher_id is not None or getattr(transfer, "source_kind", "warehouse") == "gate"
        if transfer.from_location == location and (include_voucher_out or not is_gate_transfer):
            for color, pairs in color_qty_pairs_by_color(line.color_breakdown, line.unit, line.unit_conversions).items():
                delta[color] -= pairs
    for color, pairs in opening_colors(db, branch_id, equivalent_stock_codes(db, stock_code), location).items():
        delta[color] += pairs
    return dict(delta)


def _has_warehouse_stock_record(db: Session, branch_id: str | None, location: str) -> bool:
    """True when at least one confirmed stock transfer has placed goods at `location`."""
    clean = (location or "").strip().lower()
    if not clean:
        return False
    query = (
        db.query(StockTransfer.id)
        .join(StockTransferLine, StockTransferLine.transfer_id == StockTransfer.id)
        .filter(
            func.lower(StockTransfer.to_location) == clean,
            StockTransferLine.counted_quantity_pairs.is_not(None),
        )
    )
    if branch_id is not None:
        query = query.filter(StockTransfer.branch_id == branch_id)
    return query.first() is not None or any(b.location.casefold() == clean for b, _ in opening_rows(db, branch_id))


def outgoing_movements(
    db: Session,
    branch_id: str | None,
    *,
    stock_codes: list[str] | None = None,
    movement_ids: list[str] | None = None,
) -> list[dict]:
    norm_codes = {c.strip().lower() for c in stock_codes if c.strip()} if stock_codes is not None else None
    if norm_codes is not None and not norm_codes:
        return []
    if movement_ids is not None and not movement_ids:
        return []
    query = db.query(WholesaleStockMovement).options(
        selectinload(WholesaleStockMovement.order),
        selectinload(WholesaleStockMovement.voucher_line).selectinload(SupplierVoucherLine.voucher),
    )
    if branch_id is not None:
        query = query.filter(WholesaleStockMovement.branch_id == branch_id)
    if norm_codes is not None:
        query = query.filter(func.lower(func.trim(WholesaleStockMovement.stock_code)).in_(norm_codes))
    if movement_ids is not None:
        query = query.filter(WholesaleStockMovement.id.in_(movement_ids))
    rows = []
    for movement in query.order_by(WholesaleStockMovement.delivered_on.desc()).all():
        if movement.order is not None:
            reference = movement.order.order_no
            counterparty = movement.order.customer_name
            voucher_no = None
            voucher_id = None
        elif movement.voucher_line is not None and movement.voucher_line.voucher is not None:
            reference = movement.voucher_line.voucher.voucher_no
            counterparty = movement.customer_name or movement.voucher_line.customer_name or ""
            voucher_no = movement.voucher_line.voucher.voucher_no
            voucher_id = movement.voucher_line.voucher.id
        else:
            reference = ""
            counterparty = movement.customer_name or ""
            voucher_no = None
            voucher_id = None
        rows.append({
            "movement_id": movement.id, "movement_type": "out", "stock_code": movement.stock_code,
            "description": movement.description, "product_group": stored_inventory_group(movement),
            "product_groups": stored_inventory_groups(movement),
            "color_breakdown": movement.color_breakdown, "quantity_pairs": movement.quantity_pairs,
            "unit_conversions": movement.unit_conversions,
            "location": movement.location, "moved_on": movement.delivered_on,
            "reference": reference, "counterparty_name": counterparty,
            "note": movement.note, "order_id": movement.order_id,
            "voucher_no": voucher_no, "voucher_id": voucher_id,
            "delivery_address": movement.delivery_address,
        })
    return rows


def allocated_movements(
    db: Session, branch_id: str | None, *, stock_codes: list[str] | None = None
) -> list[dict]:
    norm_codes = {c.strip().lower() for c in stock_codes if c.strip()} if stock_codes is not None else None
    if norm_codes is not None and not norm_codes:
        return []
    query = _orders_query(db, branch_id).filter(CustomerOrder.cancelled.is_(False))
    if norm_codes is not None:
        query = query.filter(
            CustomerOrder.lines.any(func.lower(func.trim(CustomerOrderLine.stock_code)).in_(norm_codes))
        )
    orders = query.all()
    if not orders:
        return []
    rows: list[dict] = []
    # One query for every order's deliveries, not one per order line.
    code_map = stock_code_identity_map(db)
    code_for = lambda raw: code_map.get(raw.strip().casefold(), raw.strip().upper())
    delivered_by_order = delivered_color_pairs_by_orders(
        db, [order.id for order in orders], branch_id, code_map=code_map
    )
    for order in orders:
        for line in order.lines:
            if norm_codes is not None and line.stock_code.strip().lower() not in norm_codes:
                continue
            c_code = code_for(line.stock_code)
            effective_colors = effective_allocated_color_pairs(
                line,
                delivered_by_order.get(order.id, {}).get(c_code, {}),
            )
            allocated_pairs = sum(effective_colors.values())
            if allocated_pairs <= 0:
                continue
            color_text = ",".join(
                f"{color}{pairs // 6}s" if pairs % 6 == 0 else f"{color}{pairs}p"
                for color, pairs in sorted(effective_colors.items())
                if pairs > 0
            )
            rows.append({
                "movement_id": f"alloc-{order.id}-{line.id}",
                "movement_type": "allocated",
                "stock_code": line.stock_code,
                "description": line.description,
                "product_group": stored_inventory_group(line),
                "product_groups": stored_inventory_groups(line),
                "color_breakdown": color_text or (line.allocated_color_breakdown or ""),
                "quantity_pairs": allocated_pairs,
                "unit_conversions": line.unit_conversions,
                "location": "Allocated",
                "moved_on": order.order_date,
                "reference": order.order_no,
                "counterparty_name": order.customer_name,
                "note": f"Allocated to order {order.order_no}",
                "order_id": order.id,
            })
    return rows


def movements(
    db: Session, branch_id: str | None, *, stock_codes: list[str] | None = None
) -> list[dict]:
    return [
        *incoming_movements(db, branch_id, stock_codes=stock_codes),
        *transfer_movements(db, branch_id, stock_codes=stock_codes),
        *outgoing_movements(db, branch_id, stock_codes=stock_codes),
        *allocated_movements(db, branch_id, stock_codes=stock_codes),
    ]


def delivered_pairs_by_order(
    db: Session,
    order_ids: list[str],
    branch_id: str | None,
    *,
    code_map: dict[str, str] | None = None,
) -> dict[str, dict[str, int]]:
    if not order_ids:
        return {}
    query = db.query(WholesaleStockMovement).filter(WholesaleStockMovement.order_id.in_(order_ids))
    if branch_id is not None:
        query = query.filter(WholesaleStockMovement.branch_id == branch_id)
    movements_rows = query.all()
    if not movements_rows:
        return {}
    if code_map is None:
        code_map = stock_code_identity_map(db)
    result: dict[str, dict[str, int]] = defaultdict(lambda: defaultdict(int))
    for movement in movements_rows:
        raw = movement.stock_code.strip()
        code = code_map.get(raw.casefold(), raw.upper())
        result[movement.order_id][code] += movement.quantity_pairs
    return {order_id: dict(by_stock) for order_id, by_stock in result.items()}


def delivered_color_pairs_by_orders(
    db: Session,
    order_ids: list[str],
    branch_id: str | None,
    *,
    code_map: dict[str, str] | None = None,
) -> dict[str, dict[str, dict[str, int]]]:
    """Batched form of delivered_color_pairs_by_order for a whole list of orders.

    One query for every order in `order_ids` instead of one query per (order, stock
    code) pair. list_customer_orders and the monitoring snapshot both need this once
    per order line, so at list-endpoint scale the per-call version was O(order lines)
    queries; this is the same shape as delivered_pairs_by_order, just keyed one level
    deeper by colour.
    """
    if not order_ids:
        return {}
    query = db.query(WholesaleStockMovement).filter(WholesaleStockMovement.order_id.in_(order_ids))
    if branch_id is not None:
        query = query.filter(WholesaleStockMovement.branch_id == branch_id)
    movements_rows = query.all()
    if not movements_rows:
        return {}
    if code_map is None:
        code_map = stock_code_identity_map(db)
    result: dict[str, dict[str, dict[str, int]]] = defaultdict(lambda: defaultdict(lambda: defaultdict(int)))
    for movement in movements_rows:
        raw = movement.stock_code.strip()
        code = code_map.get(raw.casefold(), raw.upper())
        for color, pairs in color_qty_pairs_by_color(
            movement.color_breakdown, WholesaleUnit.SET, movement.unit_conversions
        ).items():
            result[movement.order_id][code][color] += pairs
    return {
        order_id: {stock_code: dict(colors) for stock_code, colors in by_stock.items()}
        for order_id, by_stock in result.items()
    }


def delivered_color_pairs_by_order(
    db: Session,
    order_id: str,
    stock_code: str,
    branch_id: str | None,
    excluding_id: str | None = None,
) -> dict[str, int]:
    codes = equivalent_stock_codes(db, stock_code)
    query = db.query(WholesaleStockMovement).filter(
        WholesaleStockMovement.order_id == order_id,
        WholesaleStockMovement.stock_code.in_(codes),
    )
    if branch_id is not None:
        query = query.filter(WholesaleStockMovement.branch_id == branch_id)
    if excluding_id is not None:
        query = query.filter(WholesaleStockMovement.id != excluding_id)

    result: dict[str, int] = defaultdict(int)
    for movement in query.all():
        for color, pairs in color_qty_pairs_by_color(movement.color_breakdown, WholesaleUnit.SET, movement.unit_conversions).items():
            result[color] += pairs
    return dict(result)


def effective_allocated_color_pairs(
    line: CustomerOrderLine,
    delivered_colors: dict[str, int] | None = None,
) -> dict[str, int]:
    """Return the allocation that still reserves stock for an order line.

    Allocation columns are intentionally kept as the audit-friendly last value staff
    entered.  Delivery is a separate source of truth, so a read must not continue to
    reserve pairs that have already reached the customer.  Clamping by colour also
    prevents a delivery of one colour from incorrectly consuming another colour's
    reservation.
    """
    delivered_colors = delivered_colors or {}
    ordered_colors = color_qty_pairs_by_color(line.color_breakdown, line.unit, line.unit_conversions)
    stored_colors = color_qty_pairs_by_color(line.allocated_color_breakdown, line.unit, line.unit_conversions)
    return {
        color: max(
            0,
            min(
                pairs - delivered_colors.get(color, 0),
                ordered_colors.get(color, 0) - delivered_colors.get(color, 0),
            ),
        )
        for color, pairs in stored_colors.items()
        if max(
            0,
            min(
                pairs - delivered_colors.get(color, 0),
                ordered_colors.get(color, 0) - delivered_colors.get(color, 0),
            ),
        ) > 0
    }


def color_pairs_breakdown(color_pairs: dict[str, int]) -> str:
    """Serialize effective pair counts without inventing a set-sized remainder."""
    return ",".join(
        f"{color}{pairs}p"
        for color, pairs in color_pairs.items()
        if pairs > 0
    )


def _available_pairs(db: Session, branch_id: str | None, stock_code: str, location: str, excluding_id: str | None = None) -> int:
    codes = equivalent_stock_codes(db, stock_code)
    in_legacy_wh = (location or "").strip().lower() in warehouse_names(db)
    incoming = 0
    if in_legacy_wh:
        incoming_query = (
            db.query(func.coalesce(func.sum(ReceivingItem.quantity_pairs), 0))
            .join(ReceivingPackage, ReceivingItem.package_id == ReceivingPackage.id)
            .join(Receiving, ReceivingPackage.receiving_id == Receiving.id)
            .filter(
                ReceivingPackage.opened.is_(True),
                ReceivingItem.stock_code.in_(codes),
                ReceivingItem.quantity_pairs > 0,
                Receiving.gate == location,
            )
        )
        if branch_id is not None:
            incoming_query = incoming_query.filter(Receiving.branch_id == branch_id)
        incoming = incoming_query.scalar() or 0
    query = db.query(WholesaleStockMovement).filter(
        WholesaleStockMovement.stock_code.in_(codes),
        WholesaleStockMovement.location == location,
    )
    if branch_id is not None:
        query = query.filter(WholesaleStockMovement.branch_id == branch_id)
    if excluding_id is not None:
        query = query.filter(WholesaleStockMovement.id != excluding_id)
    moved = sum(
        _transfer_delta(
            db, branch_id, stock_code, location, include_voucher_out=in_legacy_wh
        ).values()
    )
    return incoming + moved - sum(entry.quantity_pairs for entry in query.all())


def _available_color_pairs(
    db: Session,
    branch_id: str | None,
    stock_code: str,
    location: str,
    excluding_id: str | None = None,
    *,
    receivings: list[Receiving] | None = None,
    warehouses: set[str] | None = None,
) -> dict[str, int]:
    codes = set(equivalent_stock_codes(db, stock_code))
    if warehouses is None:
        warehouses = warehouse_names(db)
    in_legacy_wh = (location or "").strip().lower() in warehouses
    available: dict[str, int] = defaultdict(int)
    if in_legacy_wh:
        for receiving in (receivings if receivings is not None else _receivings(db, branch_id)):
            if receiving.gate != location:
                continue
            for package in receiving.packages:
                if not package.opened:
                    continue
                for item in package.items:
                    if item.stock_code not in codes:
                        continue
                    for color, pairs in color_qty_pairs_by_color(item.color_breakdown, item.unit, item.unit_conversions).items():
                        available[color] += pairs

    for color, pairs in _transfer_delta(
        db, branch_id, stock_code, location, include_voucher_out=in_legacy_wh
    ).items():
        available[color] += pairs

    query = db.query(WholesaleStockMovement).filter(
        WholesaleStockMovement.stock_code.in_(codes),
        WholesaleStockMovement.location == location,
    )
    if branch_id is not None:
        query = query.filter(WholesaleStockMovement.branch_id == branch_id)
    if excluding_id is not None:
        query = query.filter(WholesaleStockMovement.id != excluding_id)
    for movement in query.all():
        for color, pairs in color_qty_pairs_by_color(movement.color_breakdown, WholesaleUnit.SET, movement.unit_conversions).items():
            available[color] -= pairs
    return dict(available)


def available_color_pairs_at_location(
    db: Session, branch_id: str | None, stock_code: str, location: str
) -> dict[str, int]:
    """Colour pairs of one product on the warehouse shelf at one place right now."""
    return _available_color_pairs(db, branch_id, stock_code, location)


def gate_color_pairs_at_location(
    db: Session, branch_id: str | None, stock_code: str, location: str
) -> dict[str, int]:
    """Colour pairs of one product counted at a receiving gate and not yet placed in a warehouse."""
    if (location or "").strip().lower() in warehouse_names(db):
        return _available_color_pairs(db, branch_id, stock_code, location)
    codes = set(equivalent_stock_codes(db, stock_code))
    gate_pairs: dict[str, int] = defaultdict(int)
    for receiving in _receivings(db, branch_id):
        if receiving.gate != location:
            continue
        for package in receiving.packages:
            if not package.opened:
                continue
            for item in package.items:
                if item.stock_code not in codes:
                    continue
                for color, pairs in color_qty_pairs_by_color(
                    item.color_breakdown, item.unit, item.unit_conversions
                ).items():
                    gate_pairs[color] += pairs
    query = (
        db.query(StockTransferLine, StockTransfer)
        .join(StockTransfer, StockTransferLine.transfer_id == StockTransfer.id)
        .filter(
            StockTransferLine.stock_code.in_(codes),
            StockTransfer.from_location == location,
            (StockTransfer.voucher_id.is_not(None)) | (StockTransfer.source_kind == "gate"),
        )
    )
    if branch_id is not None:
        query = query.filter(StockTransfer.branch_id == branch_id)
    for line, _transfer in query.all():
        for color, pairs in color_qty_pairs_by_color(
            line.color_breakdown, line.unit, line.unit_conversions
        ).items():
            gate_pairs[color] -= pairs
    return dict(gate_pairs)


def available_color_pairs_for_stock_code(
    db: Session,
    branch_id: str | None,
    stock_code: str,
) -> dict[str, int]:
    """Available colour quantities across every controlled location.

    Allocations reserve a product before a delivery location is chosen, so the
    allocation endpoint needs the same stock calculation without a location filter.
    """
    codes = equivalent_stock_codes(db, stock_code)
    locations: set[str] = {b.location for b, row in opening_rows(db, branch_id) if row["stock_code"].casefold() in {c.casefold() for c in codes}}
    warehouses = warehouse_names(db)
    receivings = _receivings(db, branch_id)
    for receiving in receivings:
        if receiving.gate.strip().lower() in warehouses:
            locations.add(receiving.gate)
    movement_query = db.query(WholesaleStockMovement.location).filter(
        WholesaleStockMovement.stock_code.in_(codes),
    )
    if branch_id is not None:
        movement_query = movement_query.filter(WholesaleStockMovement.branch_id == branch_id)
    locations.update(location for (location,) in movement_query.distinct().all())
    transfer_query = (
        db.query(StockTransfer.to_location)
        .join(StockTransferLine, StockTransferLine.transfer_id == StockTransfer.id)
        .filter(StockTransferLine.stock_code.in_(codes))
    )
    if branch_id is not None:
        transfer_query = transfer_query.filter(StockTransfer.branch_id == branch_id)
    locations.update(location for (location,) in transfer_query.distinct().all())
    available: dict[str, int] = defaultdict(int)
    for location in locations:
        for color, pairs in _available_color_pairs(
            db, branch_id, stock_code, location, receivings=receivings, warehouses=warehouses
        ).items():
            available[color] += pairs
    return dict(available)


def allocated_color_pairs_for_stock_code(
    db: Session,
    branch_id: str | None,
    stock_code: str,
    excluding_line_id: str | None = None,
    excluding_order_id: str | None = None,
) -> dict[str, int]:
    """Colour quantities reserved by customer-order-line allocations for this stock
    code, across every open (non-cancelled) order.

    Allocation only means something if the stock it reserves is actually off-limits to
    everyone else: `allocate_order_line` (app/wholesale/services/orders.py) uses this
    (excluding the line being changed) to stop one order from reserving stock another
    order already holds, and `_validate_delivery` below uses it (excluding the order
    being delivered to, since an order is always free to draw on its own reservation)
    to stop a delivery from handing out stock reserved for someone else.
    """
    codes = equivalent_stock_codes(db, stock_code)
    query = (
        db.query(CustomerOrderLine)
        .join(CustomerOrder)
        .filter(CustomerOrderLine.stock_code.in_(codes), CustomerOrder.cancelled.is_(False))
    )
    if branch_id is not None:
        query = query.filter(CustomerOrder.branch_id == branch_id)
    delivered_by_order: dict[str, dict[str, int]] = defaultdict(lambda: defaultdict(int))
    movement_query = db.query(WholesaleStockMovement).filter(
        WholesaleStockMovement.stock_code.in_(codes),
    )
    if branch_id is not None:
        movement_query = movement_query.filter(WholesaleStockMovement.branch_id == branch_id)
    for movement in movement_query.all():
        if movement.order_id is None:
            continue
        for color, pairs in color_qty_pairs_by_color(movement.color_breakdown, WholesaleUnit.SET, movement.unit_conversions).items():
            delivered_by_order[movement.order_id][color] += pairs
    reserved: dict[str, int] = defaultdict(int)
    for line in query.all():
        if excluding_line_id is not None and line.id == excluding_line_id:
            continue
        if excluding_order_id is not None and line.order_id == excluding_order_id:
            continue
        for color, pairs in effective_allocated_color_pairs(
            line,
            delivered_by_order.get(line.order_id),
        ).items():
            reserved[color] += pairs
    return dict(reserved)


def _load_delivery(db: Session, movement_id: str, branch_id: str | None) -> WholesaleStockMovement:
    movement = db.query(WholesaleStockMovement).options(selectinload(WholesaleStockMovement.order).selectinload(CustomerOrder.lines)).filter(WholesaleStockMovement.id == movement_id).first()
    if movement is None or (branch_id is not None and movement.branch_id != branch_id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Customer delivery not found")
    return movement


def _load_order(db: Session, order_id: str, branch_id: str | None) -> CustomerOrder:
    order = _orders_query(db, branch_id).filter(CustomerOrder.id == order_id).first()
    if order is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Customer order not found")
    if order.cancelled:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "A cancelled order cannot receive a delivery")
    return order


def _validate_delivery(
    db: Session,
    order: CustomerOrder,
    payload,
    branch_id: str | None,
    stock_code: str,
    excluding_id: str | None = None,
) -> tuple[int, object]:
    problem = color_qty_problem(payload.color_breakdown.strip())
    if problem:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, problem)
    code = stock_code.strip()
    ordered_lines = [
        line for line in order.lines
        if canonical_stock_code(db, line.stock_code) == canonical_stock_code(db, code)
    ]
    ordered = sum(line.quantity_pairs for line in ordered_lines)
    if ordered == 0:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "This product is not on the customer order")
    source = next(line for line in ordered_lines)
    pairs = color_qty_pairs(payload.color_breakdown.strip(), payload.unit, source.unit_conversions)
    ordered_colors: dict[str, int] = defaultdict(int)
    for line in ordered_lines:
        for color, color_pairs in color_qty_pairs_by_color(line.color_breakdown, line.unit, line.unit_conversions).items():
            ordered_colors[color] += color_pairs
    delivered_colors = delivered_color_pairs_by_order(
        db, order.id, code, branch_id, excluding_id=excluding_id,
    )
    still_owed_colors = {
        color: max(0, color_pairs - delivered_colors.get(color, 0))
        for color, color_pairs in ordered_colors.items()
    }
    requested_colors = color_qty_pairs_by_color(payload.color_breakdown.strip(), payload.unit, source.unit_conversions)
    for color, requested in requested_colors.items():
        if ordered_colors.get(color, 0) <= 0:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT,
                f'Color "{color}" is not on the customer order',
            )
        if requested > still_owed_colors.get(color, 0):
            owed = still_owed_colors.get(color, 0)
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT,
                f'Color "{color}" exceeds what the customer is still owed ({owed} pairs remaining). '
                f"Resolution: Reduce delivery quantity to {owed} pairs or adjust customer order lines first.",
            )

    # Goods may only leave against this order's own allocation. Allocation is the step
    # that decides whose stock this is, so handing over anything that was not set aside
    # would let one customer walk off with what another is waiting for. What is still
    # reserved is what was allocated less what has already gone out, which is exactly
    # what effective_allocated_color_pairs returns.
    allocated_here: dict[str, int] = defaultdict(int)
    for line in ordered_lines:
        line_delivered = delivered_color_pairs_by_order(
            db, order.id, line.stock_code, branch_id, excluding_id=excluding_id,
        )
        for color, color_pairs in effective_allocated_color_pairs(line, line_delivered).items():
            allocated_here[color] += color_pairs
    for color, requested in requested_colors.items():
        if requested > allocated_here.get(color, 0):
            allocated_cnt = allocated_here.get(color, 0)
            if allocated_cnt <= 0:
                raise HTTPException(
                    status.HTTP_422_UNPROCESSABLE_CONTENT,
                    f'Color "{color}" has not been allocated to this order yet.',
                )
            else:
                raise HTTPException(
                    status.HTTP_422_UNPROCESSABLE_CONTENT,
                    f'Only {allocated_cnt} pairs of "{color}" are allocated to this order. '
                    f'Reduce delivery to {allocated_cnt} pairs or allocate more first.',
                )

    # Stock allocated to another open order is off-limits here — this order can still
    # draw on its own allocation (excluding_order_id), but a reservation made for
    # someone else has to hold.
    reserved_colors = allocated_color_pairs_for_stock_code(
        db, branch_id, code, excluding_order_id=order.id,
    )
    if not is_warehouse(db, payload.location) and not _has_warehouse_stock_record(db, branch_id, payload.location):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            f"No goods have been placed in a warehouse at {payload.location.strip()}. "
            "Put goods in a warehouse before delivering.",
        )
    available_colors = _available_color_pairs(
        db, branch_id, code, payload.location.strip(), excluding_id=excluding_id,
    )
    for color, requested in requested_colors.items():
        available_for_color = max(0, available_colors.get(color, 0) - reserved_colors.get(color, 0))
        if requested > available_for_color:
            if reserved_colors.get(color, 0) > 0:
                raise HTTPException(
                    status.HTTP_422_UNPROCESSABLE_CONTENT,
                    f'Color "{color}" is reserved for another customer order. '
                    f"Resolution: Free up allocations from other orders or wait for incoming stock to arrive at warehouse.",
                )
            else:
                raise HTTPException(
                    status.HTTP_422_UNPROCESSABLE_CONTENT,
                    f'Color "{color}" is not available in warehouse {payload.location.strip()}. '
                    f'Move stock of "{color}" into {payload.location.strip()} before delivering.',
                )

    delivered = sum(
        movement.quantity_pairs
        for movement in db.query(WholesaleStockMovement).filter(
            WholesaleStockMovement.order_id == order.id,
            WholesaleStockMovement.stock_code.in_(equivalent_stock_codes(db, code)),
        ).all()
        if branch_id is None or movement.branch_id == branch_id
    )
    if excluding_id is not None:
        current = _load_delivery(db, excluding_id, branch_id)
        delivered -= current.quantity_pairs
    lost = sum(line.lost_quantity_pairs for line in ordered_lines)
    still_owed = max(0, ordered - delivered - lost)
    available = _available_pairs(db, branch_id, code, payload.location.strip(), excluding_id)
    available = max(0, available - sum(reserved_colors.values()))
    if pairs > still_owed:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            f"Delivery cannot exceed what the customer is still owed ({still_owed} pairs remaining). "
            f"Resolution: Reduce delivery quantity to {still_owed} pairs or fewer.",
        )
    if pairs > available:
        detail_msg = (
            f"Delivery cannot exceed what is in stock at this place, once stock reserved for other orders is allocated ({available} pairs available at {payload.location.strip()}). "
            f"Resolution: Transfer stock into {payload.location.strip()} or reduce delivery quantity."
            if reserved_colors
            else f"Delivery cannot exceed what is in stock at this place ({available} pairs available at {payload.location.strip()}). "
            f"Resolution: Transfer stock into {payload.location.strip()} or reduce delivery quantity."
        )
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail_msg,
        )
    return pairs, source


def create_delivery(db: Session, branch_id: str | None, user_id: str, payload) -> WholesaleStockMovement:
    order = _load_order(db, payload.order_id, branch_id)
    stock_code = payload.stock_code.strip().upper()
    pairs, source = _validate_delivery(db, order, payload, branch_id, stock_code)
    movement = WholesaleStockMovement(
        branch_id=order.branch_id, order_id=order.id, stock_code=canonical_stock_code(db, source.stock_code),
        description=source.description, product_group=source.product_group,
        inventory_group=stored_inventory_group(source),
        inventory_groups=stored_inventory_groups(source),
        color_breakdown=payload.color_breakdown.strip(), colors=colors_as_json(payload.color_breakdown.strip()),
        unit_conversions=source.unit_conversions,
        quantity_pairs=pairs, location=payload.location.strip(), delivered_on=payload.delivered_on,
        note=payload.note.strip(), recorded_by_user_id=user_id,
    )
    order.updated_at = func.now()
    db.add(movement)
    db.commit()
    return _load_delivery(db, movement.id, branch_id)


def create_delivery_batch(
    db: Session,
    branch_id: str | None,
    user_id: str,
    payload,
    *, commit: bool = True,
) -> list[WholesaleStockMovement]:
    """Record every product handed over to one customer in one transaction.

    A product can appear more than once only when it leaves from different locations
    (each row owns one colour quantity and one source location). Rows are checked one
    after another against the order, the allocation and the shelf, each seeing the rows
    before it, so the same stock is never counted twice within the batch.
    """
    _lock_stock_codes(db, branch_id, [line.stock_code for line in payload.lines])
    order = _load_order(db, payload.order_id, branch_id)
    seen: set[tuple[str, str]] = set()
    movements: list[WholesaleStockMovement] = []
    try:
        for line in payload.lines:
            stock_code = line.stock_code.strip().upper()
            key = (stock_code.lower(), line.location.strip().lower())
            if key in seen:
                raise HTTPException(
                    status.HTTP_422_UNPROCESSABLE_CONTENT,
                    "Each product can only appear once per location in a customer delivery",
                )
            seen.add(key)
            # Each row is flushed before the next is checked, so a later row for the same
            # product (from another location) sees what the earlier one already takes.
            pairs, source = _validate_delivery(db, order, line, branch_id, stock_code)
            movement = WholesaleStockMovement(
                branch_id=order.branch_id,
                order_id=order.id,
                stock_code=canonical_stock_code(db, source.stock_code),
                description=source.description,
                product_group=source.product_group,
                inventory_group=stored_inventory_group(source),
                inventory_groups=stored_inventory_groups(source),
                color_breakdown=line.color_breakdown.strip(),
                colors=colors_as_json(line.color_breakdown.strip()),
                unit_conversions=source.unit_conversions,
                quantity_pairs=pairs,
                location=line.location.strip(),
                delivery_address=payload.delivery_address.strip(),
                delivered_on=payload.delivered_on,
                note=payload.note.strip(),
                recorded_by_user_id=user_id,
            )
            db.add(movement)
            db.flush()
            movements.append(movement)
    except Exception:
        db.rollback()
        raise
    # Bump the parent order's version_id and record audit log in the same transaction.
    order.updated_at = func.now()
    record_audit_log(
        db,
        branch_id=order.branch_id,
        entity_type="customer_order",
        entity_id=order.id,
        action="deliver",
        operator_id=user_id,
        payload={
            "stock_codes": [line.stock_code.strip() for line in payload.lines],
            "delivery_address": payload.delivery_address.strip(),
        },
    )
    try:
        if commit:
            db.commit()
        else:
            db.flush()
    except Exception:
        db.rollback()
        raise
    if not movements:
        return []
    movement_ids = [movement.id for movement in movements]
    loaded_by_id = {
        row.id: row
        for row in db.query(WholesaleStockMovement)
        .options(selectinload(WholesaleStockMovement.order).selectinload(CustomerOrder.lines))
        .filter(WholesaleStockMovement.id.in_(movement_ids))
        .all()
    }
    return [loaded_by_id[mid] for mid in movement_ids if mid in loaded_by_id]


def delete_delivery(db: Session, movement_id: str, branch_id: str | None, user_id: str = "") -> None:
    movement = _load_delivery(db, movement_id, branch_id)
    order = movement.order
    if order is None:
        _delete_delivery_movement(db, movement, user_id=user_id)
        return
    _lock_stock_codes(db, movement.branch_id, [movement.stock_code])
    order_id = order.id
    order_branch_id = order.branch_id
    stock_code = movement.stock_code
    db.delete(movement)
    order.updated_at = func.now()
    record_audit_log(
        db,
        branch_id=order_branch_id,
        entity_type="customer_order",
        entity_id=order_id,
        action="delete_delivery",
        operator_id=user_id,
        payload={"movement_id": movement_id, "stock_code": stock_code},
    )
    db.commit()


def auto_allocate_arrivals(db: Session, branch_id: str | None, stock_codes: set[str]) -> int:
    """Share newly-counted stock out to the customers already waiting for it.

    The decision this makes has effectively been made once already: a supplier voucher is
    raised from the open customer-order lines it is meant to cover, so by the time the
    boxes are opened the app knows who the goods are for. Asking somebody to reopen the
    Fulfill screen and retype the same colours is doing that work a second time, so it is
    done here instead, the moment a package is counted in.

    Oldest order first, colour by colour, and never more than a line is still owed. What
    cannot be covered is simply left unallocated — the day a shipment arrives short, the
    Allocate screen is where a person decides who goes without, and that judgement is not
    one to take away from them.

    Returns the number of lines whose reservation grew, so the caller can say whether
    anything happened.
    """
    touched = 0
    codes_to_process = sorted(code for code in stock_codes if code and code.strip())
    code_map = stock_code_identity_map(db) if codes_to_process else {}
    for stock_code in codes_to_process:
        code = stock_code.strip()
        free = dict(available_color_pairs_for_stock_code(db, branch_id, code))
        for color, taken in allocated_color_pairs_for_stock_code(db, branch_id, code).items():
            free[color] = max(0, free.get(color, 0) - taken)
        if not any(pairs > 0 for pairs in free.values()):
            continue

        query = (
            db.query(CustomerOrderLine)
            .join(CustomerOrder)
            .options(selectinload(CustomerOrderLine.order))
            .filter(CustomerOrderLine.stock_code.in_(equivalent_stock_codes(db, code)), CustomerOrder.cancelled.is_(False))
        )
        if branch_id is not None:
            query = query.filter(CustomerOrder.branch_id == branch_id)
        lines = sorted(
            query.all(),
            key=lambda line: (line.order.order_date, line.order.order_no),
        )
        delivered_by_order = delivered_color_pairs_by_orders(
            db,
            list({line.order_id for line in lines}),
            branch_id,
            code_map=code_map,
        )

        for line in lines:
            raw_line_code = line.stock_code.strip()
            canonical_line_code = code_map.get(raw_line_code.casefold(), raw_line_code.upper())
            delivered_colors = delivered_by_order.get(line.order_id, {}).get(canonical_line_code, {})
            ordered = color_qty_pairs_by_color(line.color_breakdown, line.unit, line.unit_conversions)
            reserved = effective_allocated_color_pairs(line, delivered_colors)
            stored = color_qty_pairs_by_color(
                line.allocated_color_breakdown, line.unit, line.unit_conversions,
            )
            grew = False
            for color, wanted in ordered.items():
                # Still owed of this colour, less whatever is already set aside for it.
                room = max(0, wanted - delivered_colors.get(color, 0) - reserved.get(color, 0))
                take = min(room, free.get(color, 0))
                if take <= 0:
                    continue
                stored[color] = stored.get(color, 0) + take
                free[color] = free.get(color, 0) - take
                grew = True
            if not grew:
                continue

            line.allocated_color_breakdown = color_pairs_breakdown(stored)
            line.allocated_quantity_pairs = sum(stored.values())
            line.order.updated_at = func.now()
            touched += 1
    if touched:
        db.commit()
    return touched


def _lock_stock_codes(db: Session, branch_id: str | None, stock_codes: Iterable[str]) -> None:
    """Serialize concurrent stock mutations per (branch, canonical stock code) on Postgres."""
    bind = db.get_bind()
    if bind is None or bind.dialect.name != "postgresql":
        return
    codes = sorted({canonical_stock_code(db, c) for c in stock_codes if (c or "").strip()})
    for code in codes:
        key = f"wholesale_stock:{branch_id or ''}:{code}"
        db.execute(text("SELECT pg_advisory_xact_lock(hashtext(:k))"), {"k": key})


def _company_stock_consumed_map(
    db: Session,
    line_ids: list[str],
    excluding_movement_id: str | None = None,
) -> tuple[dict[str, int], dict[str, dict[str, int]]]:
    """Pairs & colors already drawn from Company Stock voucher lines without mutating those lines."""
    if not line_ids:
        return {}, {}
    id_set = set(line_ids)
    q = db.query(WholesaleStockMovement).filter(
        or_(
            WholesaleStockMovement.voucher_line_id.in_(line_ids),
            WholesaleStockMovement.source_voucher_line_id.in_(line_ids),
        )
    )
    if excluding_movement_id is not None:
        q = q.filter(WholesaleStockMovement.id != excluding_movement_id)

    consumed_pairs: dict[str, int] = defaultdict(int)
    consumed_colors: dict[str, dict[str, int]] = defaultdict(lambda: defaultdict(int))
    for m in q.all():
        target_id = (
            m.source_voucher_line_id
            if m.source_voucher_line_id in id_set
            else m.voucher_line_id
        )
        if target_id not in id_set:
            continue
        consumed_pairs[target_id] += m.quantity_pairs
        for color, pairs in color_qty_pairs_by_color(
            m.color_breakdown, WholesaleUnit.SET, m.unit_conversions
        ).items():
            consumed_colors[target_id][color] += pairs
    return dict(consumed_pairs), {k: dict(v) for k, v in consumed_colors.items()}


def _carve_unassigned_slices(
    db: Session,
    branch_id: str | None,
    stock_code: str,
    requested_colors: dict[str, int],
    unit_conversions: dict | None = None,
) -> list[tuple[SupplierVoucherLine, str, int]]:
    """Split an Unassigned Stock request across chronological Company Stock lines by exact color.

    Never mutates or deletes the source Company Stock SupplierVoucherLine.
    """
    eq_codes = set(equivalent_stock_codes(db, stock_code))
    line_id_q = (
        db.query(SupplierVoucherLine.id)
        .join(SupplierVoucher, SupplierVoucherLine.voucher_id == SupplierVoucher.id)
        .filter(
            SupplierVoucherLine.stock_code.in_(eq_codes),
            func.trim(SupplierVoucherLine.customer_name) == "",
        )
    )
    if branch_id is not None:
        line_id_q = line_id_q.filter(SupplierVoucher.branch_id == branch_id)
    raw_ids = [row_id for (row_id,) in line_id_q.all()]
    if not raw_ids:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            f"{stock_code}: Only 0 unassigned pairs exist in Company stock.",
        )

    locked_lines = (
        db.query(SupplierVoucherLine)
        .filter(SupplierVoucherLine.id.in_(raw_ids))
        .with_for_update()
        .all()
    )
    voucher_map = {
        v.id: v
        for v in db.query(SupplierVoucher)
        .filter(SupplierVoucher.id.in_({ln.voucher_id for ln in locked_lines}))
        .all()
    }
    consumed_pairs, consumed_colors = _company_stock_consumed_map(db, raw_ids)

    candidates: list[tuple[SupplierVoucherLine, dict[str, int], int]] = []
    total_avail_by_color: dict[str, int] = defaultdict(int)
    for ln in sorted(
        locked_lines,
        key=lambda item: (
            str(voucher_map[item.voucher_id].voucher_date),
            voucher_map[item.voucher_id].voucher_no,
            item.id,
        ),
    ):
        rem_total = max(0, ln.quantity_pairs - (ln.lost_quantity_pairs or 0) - consumed_pairs.get(ln.id, 0))
        if rem_total <= 0:
            continue
        ordered_colors = color_qty_pairs_by_color(
            ln.color_breakdown, ln.unit, ln.unit_conversions
        )
        used = consumed_colors.get(ln.id, {})
        avail_colors: dict[str, int] = {}
        for color, qty in ordered_colors.items():
            rem_c = max(0, qty - used.get(color, 0))
            if rem_c > 0:
                avail_colors[color] = rem_c
        # Clamp per-color sum so a prior legacy override cannot inflate remaining total capacity
        if sum(avail_colors.values()) > rem_total:
            excess = sum(avail_colors.values()) - rem_total
            for color in list(avail_colors.keys()):
                if excess <= 0:
                    break
                drop = min(avail_colors[color], excess)
                avail_colors[color] -= drop
                excess -= drop
                if avail_colors[color] <= 0:
                    del avail_colors[color]
        if not avail_colors:
            continue
        for color, qty in avail_colors.items():
            total_avail_by_color[color] += qty
        candidates.append((ln, avail_colors, rem_total))

    for color, req in requested_colors.items():
        if req > total_avail_by_color.get(color, 0):
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT,
                f'{stock_code} ({color}): Only {total_avail_by_color.get(color, 0)} unassigned pairs exist in Company stock (need {req} pairs).',
            )

    rem_need = {c: q for c, q in requested_colors.items() if q > 0}
    slices: list[tuple[SupplierVoucherLine, str, int]] = []
    for ln, avail_colors, _rem_total in candidates:
        if sum(rem_need.values()) <= 0:
            break
        taken: dict[str, int] = {}
        for color, need_qty in list(rem_need.items()):
            if need_qty <= 0:
                continue
            avail_c = avail_colors.get(color, 0)
            take = min(need_qty, avail_c)
            if take > 0:
                taken[color] = take
                rem_need[color] -= take
        if taken:
            set_size = ((ln.unit_conversions or unit_conversions or {}).get("set")) or 6
            slice_text = _serialize_color_pairs_compact(taken, int(set_size))
            slices.append((ln, slice_text, sum(taken.values())))

    return slices


def _voucher_delivery_dict(
    movement: WholesaleStockMovement,
    voucher: SupplierVoucher | None = None,
    line: SupplierVoucherLine | None = None,
) -> dict:
    resolved_line = line or movement.voucher_line
    resolved_voucher = voucher or (resolved_line.voucher if resolved_line is not None else None)
    src_line = movement.source_voucher_line
    src_voucher = src_line.voucher if src_line is not None else None
    unit_val = movement.unit.value if hasattr(movement.unit, "value") else str(movement.unit or "set")
    return {
        "movement_id": movement.id,
        "delivery_batch_id": movement.delivery_batch_id,
        "packages_count": movement.packages_count or 0,
        "batch_discount": float(getattr(movement, "batch_discount", 0) or 0),
        "batch_paid": float(getattr(movement, "batch_paid", 0) or 0),
        "batch_payment_photos": [
            sign_media_url(str(u))
            for u in (getattr(movement, "batch_payment_photos", None) or [])
            if u
        ],
        "voucher_line_id": movement.voucher_line_id,
        "voucher_id": resolved_voucher.id if resolved_voucher is not None else None,
        "voucher_no": resolved_voucher.voucher_no if resolved_voucher is not None else None,
        "voucher_date": resolved_voucher.voucher_date if resolved_voucher is not None else None,
        "supplier_name": (
            resolved_voucher.supplier_name
            if resolved_voucher is not None
            else (src_voucher.supplier_name if src_voucher is not None else "")
        ),
        "customer_name": movement.customer_name,
        "stock_code": movement.stock_code,
        "display_stock_code": (
            (resolved_line.display_stock_code if resolved_line is not None else "")
            or (src_line.display_stock_code if src_line is not None else "")
            or movement.stock_code
        ),
        "description": movement.description,
        "ordered_color_breakdown": resolved_line.color_breakdown if resolved_line is not None else "",
        "ordered_unit": (
            resolved_line.unit.value if resolved_line is not None else unit_val
        ),
        "color_breakdown": movement.color_breakdown,
        "color_override": bool(getattr(movement, "color_override", False)),
        "stock_source_type": getattr(movement, "stock_source_type", "customer_linked") or "customer_linked",
        "source_voucher_line_id": movement.source_voucher_line_id,
        "source_voucher_id": src_voucher.id if src_voucher is not None else None,
        "source_voucher_no": src_voucher.voucher_no if src_voucher is not None else None,
        "source_supplier_name": src_voucher.supplier_name if src_voucher is not None else "",
        "unit": unit_val,
        "selling_price": float(movement.selling_price or 0),
        "selling_currency_code": movement.selling_currency_code,
        "original_selling_price": float(movement.original_selling_price) if movement.original_selling_price is not None else None,
        "selling_exchange_rate": float(movement.selling_exchange_rate) if movement.selling_exchange_rate is not None else None,
        "quantity_pairs": movement.quantity_pairs,
        "unit_conversions": movement.unit_conversions,
        "location": movement.location,
        "delivered_on": movement.delivered_on,
        "delivery_address": movement.delivery_address,
        "note": movement.note,
    }


def list_voucher_deliveries(
    db: Session, voucher_id: str, branch_id: str | None
) -> list[dict]:
    voucher = db.get(SupplierVoucher, voucher_id)
    if voucher is None or (branch_id is not None and voucher.branch_id != branch_id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Supplier voucher not found")
    line_ids = [line.id for line in voucher.lines]
    if not line_ids:
        return []
    line_by_id = {line.id: line for line in voucher.lines}
    rows = (
        db.query(WholesaleStockMovement)
        .options(
            selectinload(WholesaleStockMovement.source_voucher_line).selectinload(
                SupplierVoucherLine.voucher
            )
        )
        .filter(WholesaleStockMovement.voucher_line_id.in_(line_ids))
        .order_by(WholesaleStockMovement.delivered_on.desc(), WholesaleStockMovement.created_at.desc())
        .all()
    )
    return [
        _voucher_delivery_dict(row, voucher=voucher, line=line_by_id.get(row.voucher_line_id or ""))
        for row in rows
    ]


def list_customer_deliveries(
    db: Session, customer_name: str | None, branch_id: str | None
) -> list[dict]:
    clean = (customer_name or "").strip().casefold()
    query = (
        db.query(WholesaleStockMovement)
        .options(
            selectinload(WholesaleStockMovement.voucher_line).selectinload(SupplierVoucherLine.voucher),
            selectinload(WholesaleStockMovement.source_voucher_line).selectinload(SupplierVoucherLine.voucher),
        )
        .filter(
            or_(
                WholesaleStockMovement.voucher_line_id.is_not(None),
                WholesaleStockMovement.source_voucher_line_id.is_not(None),
            )
        )
    )
    if clean:
        query = query.filter(func.lower(func.trim(WholesaleStockMovement.customer_name)) == clean)
    if branch_id is not None:
        query = query.filter(WholesaleStockMovement.branch_id == branch_id)
    rows = query.order_by(
        WholesaleStockMovement.delivered_on.desc(),
        WholesaleStockMovement.created_at.desc(),
    ).all()
    return [_voucher_delivery_dict(row) for row in rows]


def _apply_voucher_delivery_line(
    db: Session,
    voucher: SupplierVoucher,
    *,
    line_id: str,
    location: str,
    color_breakdown: str,
    unit: WholesaleUnit,
    delivered_on: date,
    delivery_address: str,
    note: str,
    color_override: bool | None,
    user_id: str,
    expected_customer_name: str | None = None,
    delivery_batch_id: str | None = None,
    packages_count: int = 0,
    batch_discount: float = 0.0,
    batch_paid: float = 0.0,
    batch_payment_photos: list[str] | None = None,
    use_unassigned_stock: bool = False,
    selling_price: float | None = None,
    selling_currency_code: str | None = None,
    original_selling_price: float | None = None,
    selling_exchange_rate: float | None = None,
) -> list[WholesaleStockMovement]:
    line = (
        db.query(SupplierVoucherLine)
        .filter(SupplierVoucherLine.id == line_id, SupplierVoucherLine.voucher_id == voucher.id)
        .populate_existing()
        .with_for_update()
        .first()
    )
    if line is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Voucher line not found")
    customer_name = (line.customer_name or "").strip()
    if not customer_name:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "This product is marked as company stock; assign a customer before recording a delivery.",
        )
    if expected_customer_name is not None and customer_name.casefold() != expected_customer_name.strip().casefold():
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            f"Product '{line.stock_code}' is assigned to '{customer_name}', not '{expected_customer_name.strip()}'.",
        )

    text = color_breakdown.strip()
    problem = color_qty_problem(text)
    if problem or not text:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, problem or "Enter color quantities.")

    pairs = color_qty_pairs(text, unit, line.unit_conversions)
    if pairs <= 0:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Delivery quantity must be greater than zero.")

    existing_movements = (
        db.query(WholesaleStockMovement)
        .filter(WholesaleStockMovement.voucher_line_id == line.id)
        .all()
    )
    already_delivered_pairs = sum(m.quantity_pairs for m in existing_movements)
    remaining = max(0, line.quantity_pairs - (line.lost_quantity_pairs or 0) - already_delivered_pairs)
    if pairs > remaining:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            f"{line.stock_code}: Delivery ({pairs} pairs) exceeds remaining ordered quantity ({remaining} pairs).",
        )

    override = line.color_override if color_override is None else bool(color_override)
    if color_override is not None:
        line.color_override = override

    requested_colors = color_qty_pairs_by_color(text, unit, line.unit_conversions)
    if not override:
        ordered_colors = color_qty_pairs_by_color(line.color_breakdown, line.unit, line.unit_conversions)
        delivered_colors: dict[str, int] = defaultdict(int)
        for m in existing_movements:
            for c, p in color_qty_pairs_by_color(m.color_breakdown, WholesaleUnit.SET, m.unit_conversions).items():
                delivered_colors[c] += p
        for color, req in requested_colors.items():
            owed_color = max(0, ordered_colors.get(color, 0) - delivered_colors.get(color, 0))
            if req > owed_color:
                raise HTTPException(
                    status.HTTP_422_UNPROCESSABLE_CONTENT,
                    f'{line.stock_code} ({color}): {req} pairs exceeds remaining ordered quantity ({owed_color} pairs). Turn on Change color to substitute colors.',
                )

    shelf_colors = _free_delivery_colors(db, voucher.branch_id, line.stock_code, location)
    for color, req in requested_colors.items():
        if req > shelf_colors.get(color, 0):
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT,
                f'{line.stock_code}: Only {max(0, shelf_colors.get(color, 0))} pairs of "{color}" are available in {location}.',
            )

    if use_unassigned_stock:
        slices = _carve_unassigned_slices(
            db, voucher.branch_id, line.stock_code, requested_colors, line.unit_conversions
        )
    else:
        set_size = (line.unit_conversions or {}).get("set", 6)
        normalized_text = _serialize_color_pairs_compact(requested_colors, int(set_size)) or text
        slices = [(None, normalized_text, pairs)]

    if selling_price is not None or selling_currency_code == "THB":
        mov_currency, mov_price, mov_original, mov_rate = resolve_money(
            selling_currency_code,
            selling_price,
            original_selling_price,
            selling_exchange_rate,
        )
    else:
        mov_price = float(getattr(line, "selling_price", 0) or 0)
        mov_currency = getattr(line, "selling_currency_code", None)
        mov_original = (
            float(line.original_selling_price)
            if getattr(line, "original_selling_price", None) is not None
            else None
        )
        mov_rate = (
            float(line.selling_exchange_rate)
            if getattr(line, "selling_exchange_rate", None) is not None
            else None
        )

    created: list[WholesaleStockMovement] = []
    for src_line, slice_text, slice_pairs in slices:
        movement = WholesaleStockMovement(
            branch_id=voucher.branch_id,
            order_id=None,
            voucher_line_id=line.id,
            source_voucher_line_id=src_line.id if src_line is not None else None,
            stock_source_type="unassigned_fulfillment" if src_line is not None else "customer_linked",
            delivery_batch_id=delivery_batch_id,
            packages_count=max(0, int(packages_count or 0)),
            batch_discount=max(0.0, float(batch_discount or 0)),
            batch_paid=max(0.0, float(batch_paid or 0)),
            batch_payment_photos=[str(u) for u in (batch_payment_photos or []) if u],
            customer_name=customer_name,
            stock_code=canonical_stock_code(db, line.stock_code),
            description=line.description,
            product_group=line.product_group,
            inventory_group=stored_inventory_group(line),
            inventory_groups=stored_inventory_groups(line),
            color_breakdown=slice_text,
            colors=colors_as_json(slice_text),
            unit=unit,
            unit_conversions=(src_line or line).unit_conversions,
            quantity_pairs=slice_pairs,
            selling_price=mov_price,
            selling_currency_code=mov_currency,
            original_selling_price=mov_original,
            selling_exchange_rate=mov_rate,
            color_override=override,
            location=location,
            delivery_address=delivery_address.strip(),
            delivered_on=delivered_on,
            note=note.strip(),
            recorded_by_user_id=user_id,
        )
        db.add(movement)
        created.append(movement)
    line.delivered_quantity_pairs = already_delivered_pairs + pairs
    db.flush()
    return created


def record_voucher_delivery(
    db: Session,
    voucher_id: str,
    branch_id: str | None,
    user_id: str,
    payload,
) -> dict:
    voucher = db.get(SupplierVoucher, voucher_id)
    if voucher is None or (branch_id is not None and voucher.branch_id != branch_id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Supplier voucher not found")

    location = payload.location.strip()
    if not is_warehouse(db, location) and not _has_warehouse_stock_record(db, branch_id, location):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            f"No goods have been placed in a warehouse at {location}. Put goods in a warehouse before delivering.",
        )

    target_line = next((entry for entry in voucher.lines if entry.id == payload.voucher_line_id), None)
    if target_line is not None:
        _lock_stock_codes(db, voucher.branch_id, [target_line.stock_code])

    movements = _apply_voucher_delivery_line(
        db,
        voucher,
        line_id=payload.voucher_line_id,
        location=location,
        color_breakdown=payload.color_breakdown,
        unit=payload.unit,
        delivered_on=payload.delivered_on,
        delivery_address=payload.delivery_address,
        note=payload.note,
        color_override=payload.color_override,
        user_id=user_id,
        delivery_batch_id=str(uuid.uuid4()),
        packages_count=getattr(payload, "packages_count", 0) or 0,
    )
    movement = movements[0]
    voucher.updated_at = func.now()
    db.flush()
    record_audit_log(
        db,
        branch_id=voucher.branch_id,
        entity_type="voucher",
        entity_id=voucher.id,
        action="deliver_line",
        operator_id=user_id,
        summary=f"Delivered {movement.quantity_pairs} pairs of {movement.stock_code} to {movement.customer_name} from {location}",
        payload={"voucher_line_id": movement.voucher_line_id, "location": location, "pairs": movement.quantity_pairs},
    )
    db.commit()
    db.refresh(movement)
    return _voucher_delivery_dict(movement, voucher=voucher)


def record_voucher_deliveries_batch(
    db: Session,
    voucher_id: str,
    branch_id: str | None,
    user_id: str,
    payload,
) -> list[dict]:
    voucher = db.get(SupplierVoucher, voucher_id)
    if voucher is None or (branch_id is not None and voucher.branch_id != branch_id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Supplier voucher not found")

    location = payload.location.strip()
    if not is_warehouse(db, location) and not _has_warehouse_stock_record(db, branch_id, location):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            f"No goods have been placed in a warehouse at {location}. Put goods in a warehouse before delivering.",
        )

    line_by_id = {ln.id: ln for ln in voucher.lines}
    _lock_stock_codes(
        db,
        voucher.branch_id,
        [line_by_id[item.voucher_line_id].stock_code for item in payload.items if item.voucher_line_id in line_by_id],
    )

    batch_id = str(uuid.uuid4())
    packages_count = max(0, int(getattr(payload, "packages_count", 0) or 0))
    movements: list[WholesaleStockMovement] = []
    try:
        for item in payload.items:
            created = _apply_voucher_delivery_line(
                db,
                voucher,
                line_id=item.voucher_line_id,
                location=location,
                color_breakdown=item.color_breakdown,
                unit=item.unit,
                delivered_on=payload.delivered_on,
                delivery_address=payload.delivery_address,
                note=payload.note,
                color_override=item.color_override,
                user_id=user_id,
                expected_customer_name=payload.customer_name,
                delivery_batch_id=batch_id,
                packages_count=packages_count,
                use_unassigned_stock=bool(getattr(item, "use_unassigned_stock", False)),
            )
            movements.extend(created)

        voucher.updated_at = func.now()
        db.flush()
        total_pairs = sum(m.quantity_pairs for m in movements)
        record_audit_log(
            db,
            branch_id=voucher.branch_id,
            entity_type="voucher",
            entity_id=voucher.id,
            action="deliver_customer_batch",
            operator_id=user_id,
            summary=f"Delivered {total_pairs} pairs across {len(movements)} items to {payload.customer_name.strip()} from {location}",
            payload={"movement_ids": [m.id for m in movements], "customer_name": payload.customer_name.strip()},
        )
        db.commit()
    except Exception:
        db.rollback()
        raise
    return [_voucher_delivery_dict(m, voucher=voucher) for m in movements]


def record_customer_deliveries_batch(
    db: Session,
    branch_id: str | None,
    user_id: str,
    payload,
) -> list[dict]:
    """Record one customer dispatch across one or more supplier vouchers and warehouses."""
    customer_name = payload.customer_name.strip()
    if not customer_name:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Customer name is required.")

    default_location = (payload.location or "").strip()
    line_ids = [item.voucher_line_id for item in payload.items]
    lines_by_id = {
        line.id: line
        for line in db.query(SupplierVoucherLine)
        .options(selectinload(SupplierVoucherLine.voucher))
        .filter(SupplierVoucherLine.id.in_(line_ids))
        .all()
    }
    _lock_stock_codes(
        db,
        branch_id,
        [lines_by_id[lid].stock_code for lid in line_ids if lid in lines_by_id],
    )

    batch_id = str(uuid.uuid4())
    packages_count = max(0, int(getattr(payload, "packages_count", 0) or 0))
    verified_warehouses: set[str] = set()
    movements_with_ctx: list[tuple[WholesaleStockMovement, SupplierVoucher, SupplierVoucherLine]] = []
    touched_vouchers: dict[str, SupplierVoucher] = {}

    try:
        for item in payload.items:
            line = lines_by_id.get(item.voucher_line_id)
            voucher = line.voucher if line is not None else None
            if line is None or voucher is None or (branch_id is not None and voucher.branch_id != branch_id):
                raise HTTPException(status.HTTP_404_NOT_FOUND, "Voucher line not found")

            item_location = (item.location or default_location).strip()
            if not item_location:
                raise HTTPException(
                    status.HTTP_422_UNPROCESSABLE_CONTENT,
                    f"Select a warehouse for '{line.stock_code}'.",
                )
            if item_location not in verified_warehouses:
                if not is_warehouse(db, item_location) and not _has_warehouse_stock_record(db, branch_id, item_location):
                    raise HTTPException(
                        status.HTTP_422_UNPROCESSABLE_CONTENT,
                        f"No goods have been placed in a warehouse at {item_location}. Put goods in a warehouse before delivering.",
                    )
                verified_warehouses.add(item_location)

            created = _apply_voucher_delivery_line(
                db,
                voucher,
                line_id=line.id,
                location=item_location,
                color_breakdown=item.color_breakdown,
                unit=item.unit,
                delivered_on=payload.delivered_on,
                delivery_address=payload.delivery_address,
                note=payload.note,
                color_override=item.color_override,
                user_id=user_id,
                expected_customer_name=customer_name,
                delivery_batch_id=batch_id,
                packages_count=packages_count,
                use_unassigned_stock=bool(getattr(item, "use_unassigned_stock", False)),
            )
            for movement in created:
                movements_with_ctx.append((movement, voucher, line))
            touched_vouchers[voucher.id] = voucher

        for voucher in touched_vouchers.values():
            voucher.updated_at = func.now()
        db.flush()

        for voucher_id, voucher in touched_vouchers.items():
            v_movements = [m for m, v, _ in movements_with_ctx if v.id == voucher_id]
            total_pairs = sum(m.quantity_pairs for m in v_movements)
            locations = sorted({m.location for m in v_movements})
            record_audit_log(
                db,
                branch_id=voucher.branch_id,
                entity_type="voucher",
                entity_id=voucher.id,
                action="deliver_customer_batch",
                operator_id=user_id,
                summary=f"Delivered {total_pairs} pairs across {len(v_movements)} items to {customer_name} from {', '.join(locations)}",
                payload={
                    "delivery_batch_id": batch_id,
                    "packages_count": packages_count,
                    "movement_ids": [m.id for m in v_movements],
                    "customer_name": customer_name,
                },
            )
        db.commit()
    except Exception:
        db.rollback()
        raise

    return [
        _voucher_delivery_dict(movement, voucher=voucher, line=line)
        for movement, voucher, line in movements_with_ctx
    ]


def _serialize_color_pairs_compact(pairs_map: dict[str, int], set_size: int = 6) -> str:
    parts: list[str] = []
    for color, pairs in pairs_map.items():
        if pairs <= 0:
            continue
        if set_size > 1 and pairs % set_size == 0:
            parts.append(f"{color}{pairs // set_size}s")
        else:
            parts.append(f"{color}{pairs}p")
    return ",".join(parts)


def _free_delivery_colors(db: Session, branch_id: str | None, stock_code: str, location: str) -> dict[str, int]:
    reserved = allocated_color_pairs_for_stock_code(db, branch_id, stock_code)
    return {
        color: max(0, pairs - reserved.get(color, 0))
        for color, pairs in _available_color_pairs(db, branch_id, stock_code, location).items()
    }


def _dispatch_result(receipt: WholesaleDispatchRequest, payload_hash: str) -> list[dict]:
    if receipt.payload_hash != payload_hash:
        raise HTTPException(status.HTTP_409_CONFLICT, "This delivery request already has different details.")
    return receipt.result


def record_customer_dispatch(db: Session, branch_id: str, user_id: str, payload) -> list[dict]:
    request_id = str(payload.request_id)
    payload_hash = sha256(payload.model_dump_json(exclude={"request_id"}).encode()).hexdigest()
    key = (branch_id, request_id)
    existing = db.get(WholesaleDispatchRequest, key)
    if existing is not None:
        return _dispatch_result(existing, payload_hash)

    receipt = WholesaleDispatchRequest(
        branch_id=branch_id, request_id=request_id, payload_hash=payload_hash, result=[],
    )
    db.add(receipt)
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        existing = db.get(WholesaleDispatchRequest, key)
        if existing is None:
            raise
        return _dispatch_result(existing, payload_hash)

    try:
        result = record_direct_stock_deliveries(db, branch_id, user_id, payload, commit=False)
        receipt.result = jsonable_encoder(result)
        db.commit()
        return receipt.result
    except Exception:
        db.rollback()
        raise


def record_direct_stock_deliveries(
    db: Session,
    branch_id: str | None,
    user_id: str,
    payload,
    *,
    commit: bool = True,
) -> list[dict]:
    """Deliver from shared warehouse stock to one or more customers in one atomic step.

    Supports pre-assigned customer voucher lines (`voucher_line_id` given, optionally
    fulfilled from Unassigned Stock) and extra spot sales (`voucher_line_id` omitted ->
    draws from unassigned Company Stock lines via `source_voucher_line_id` WITHOUT
    modifying or deleting any SupplierVoucherLine).
    """
    from app.wholesale.services.supplier_vouchers_service import update_line_selling_price

    default_location = (payload.location or "").strip()
    packages_count = max(0, int(getattr(payload, "packages_count", 0) or 0))
    batch_discount = max(0.0, float(getattr(payload, "discount", 0) or 0))
    batch_paid = max(0.0, float(getattr(payload, "paid", 0) or 0))
    batch_photos = [strip_media_signature(str(u)) for u in (getattr(payload, "payment_photos", None) or []) if u]

    line_ids = [item.voucher_line_id for item in payload.items if item.voucher_line_id]
    lines_by_id = (
        {
            line.id: line
            for line in db.query(SupplierVoucherLine)
            .options(selectinload(SupplierVoucherLine.voucher).selectinload(SupplierVoucher.lines))
            .filter(SupplierVoucherLine.id.in_(line_ids))
            .all()
        }
        if line_ids
        else {}
    )
    _lock_stock_codes(
        db,
        branch_id,
        [
            *(item.stock_code for item in payload.items),
            *(lines_by_id[lid].stock_code for lid in line_ids if lid in lines_by_id),
        ],
    )

    # Group delivery batches per customer so each customer gets one delivery_batch_id
    batch_ids_by_customer: dict[str, str] = {}
    packages_customer = payload.items[0].customer_name.strip().casefold()
    verified_warehouses: set[str] = set()
    movements_with_ctx: list[tuple[WholesaleStockMovement, SupplierVoucher | None, SupplierVoucherLine | None]] = []
    touched_vouchers: dict[str, SupplierVoucher] = {}

    try:
        for item in payload.items:
            cust_name = item.customer_name.strip()
            if not cust_name:
                raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Customer name is required.")
            cust_key = cust_name.casefold()
            batch_id = batch_ids_by_customer.setdefault(cust_key, str(uuid.uuid4()))
            batch_packages = packages_count if (commit or cust_key == packages_customer) else 0
            row_discount = batch_discount if (commit or cust_key == packages_customer) else 0.0
            row_paid = batch_paid if (commit or cust_key == packages_customer) else 0.0
            row_photos = batch_photos if (commit or cust_key == packages_customer) else []

            item_location = (item.location or default_location).strip()
            if not item_location:
                raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, f"Select a warehouse for '{item.stock_code}'.")
            if item_location not in verified_warehouses:
                if not is_warehouse(db, item_location) and not _has_warehouse_stock_record(db, branch_id, item_location):
                    raise HTTPException(
                        status.HTTP_422_UNPROCESSABLE_CONTENT,
                        f"No goods have been placed in a warehouse at {item_location}. Put goods in a warehouse before delivering.",
                    )
                verified_warehouses.add(item_location)

            if item.voucher_line_id:
                line = lines_by_id.get(item.voucher_line_id)
                voucher = line.voucher if line is not None else None
                if line is None or voucher is None or (branch_id is not None and voucher.branch_id != branch_id):
                    raise HTTPException(status.HTTP_404_NOT_FOUND, "Voucher line not found")
                if not commit and (
                    item.selling_price is not None or item.selling_currency_code == "THB"
                ):
                    if (line.customer_name or "").strip().casefold() != cust_key:
                        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Voucher line belongs to a different customer.")
                    update_line_selling_price(db, line.id, branch_id, item, user_id, commit=False)
                    db.flush()
                created = _apply_voucher_delivery_line(
                    db,
                    voucher,
                    line_id=line.id,
                    location=item_location,
                    color_breakdown=item.color_breakdown,
                    unit=item.unit,
                    delivered_on=payload.delivered_on,
                    delivery_address=payload.delivery_address,
                    note=payload.note,
                    color_override=item.color_override,
                    user_id=user_id,
                    expected_customer_name=cust_name,
                    delivery_batch_id=batch_id,
                    packages_count=batch_packages,
                    batch_discount=row_discount,
                    batch_paid=row_paid,
                    batch_payment_photos=row_photos,
                    use_unassigned_stock=bool(getattr(item, "use_unassigned_stock", False)),
                    selling_price=item.selling_price,
                    selling_currency_code=getattr(item, "selling_currency_code", None),
                    original_selling_price=getattr(item, "original_selling_price", None),
                    selling_exchange_rate=getattr(item, "selling_exchange_rate", None),
                )
                for movement in created:
                    movements_with_ctx.append((movement, voucher, line))
                touched_vouchers[voucher.id] = voucher
                continue

            # Extra spot sale from unassigned Company Stock (non-destructive)
            text = item.color_breakdown.strip()
            problem = color_qty_problem(text)
            if problem or not text:
                raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, problem or "Enter color quantities.")
            product = product_for_stock_code(db, item.stock_code)
            conversions = product.default_unit_conversions if product is not None else None
            req_colors = color_qty_pairs_by_color(text, item.unit, conversions)
            if sum(req_colors.values()) <= 0:
                raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Delivery quantity must be greater than zero.")
            currency, price, original, rate = resolve_money(
                getattr(item, "selling_currency_code", None),
                item.selling_price,
                getattr(item, "original_selling_price", None),
                getattr(item, "selling_exchange_rate", None),
            )

            shelf_colors = _free_delivery_colors(db, branch_id, item.stock_code, item_location)
            for color, req in req_colors.items():
                if req > shelf_colors.get(color, 0):
                    raise HTTPException(
                        status.HTTP_422_UNPROCESSABLE_CONTENT,
                        f'{item.stock_code}: Only {max(0, shelf_colors.get(color, 0))} pairs of "{color}" are available in {item_location}.',
                    )

            slices = _carve_unassigned_slices(db, branch_id, item.stock_code, req_colors)

            for src_line, slice_text, slice_pairs in slices:
                movement = WholesaleStockMovement(
                    branch_id=branch_id,
                    order_id=None,
                    voucher_line_id=None,
                    source_voucher_line_id=src_line.id,
                    stock_source_type="unassigned_spot",
                    delivery_batch_id=batch_id,
                    packages_count=batch_packages,
                    batch_discount=row_discount,
                    batch_paid=row_paid,
                    batch_payment_photos=row_photos,
                    customer_name=cust_name,
                    stock_code=canonical_stock_code(db, src_line.stock_code),
                    description=src_line.description,
                    product_group=src_line.product_group,
                    inventory_group=stored_inventory_group(src_line),
                    inventory_groups=stored_inventory_groups(src_line),
                    color_breakdown=slice_text,
                    colors=colors_as_json(slice_text),
                    unit=item.unit,
                    unit_conversions=conversions or src_line.unit_conversions,
                    quantity_pairs=slice_pairs,
                    selling_price=price,
                    selling_currency_code=currency,
                    original_selling_price=original,
                    selling_exchange_rate=rate,
                    color_override=bool(item.color_override),
                    location=item_location,
                    delivery_address=payload.delivery_address.strip(),
                    delivered_on=payload.delivered_on,
                    note=payload.note.strip(),
                    recorded_by_user_id=user_id,
                )
                db.add(movement)
                db.flush()
                movements_with_ctx.append((movement, None, None))
                src_voucher = db.get(SupplierVoucher, src_line.voucher_id)
                if src_voucher is not None:
                    touched_vouchers[src_voucher.id] = src_voucher

        for voucher in touched_vouchers.values():
            voucher.updated_at = func.now()
        db.flush()

        for voucher_id, voucher in touched_vouchers.items():
            v_movements = [
                m
                for m, v, _ in movements_with_ctx
                if (v is not None and v.id == voucher_id)
                or (
                    m.source_voucher_line is not None
                    and m.source_voucher_line.voucher_id == voucher_id
                )
            ]
            if not v_movements:
                continue
            total_pairs = sum(m.quantity_pairs for m in v_movements)
            record_audit_log(
                db,
                branch_id=voucher.branch_id,
                entity_type="voucher",
                entity_id=voucher.id,
                action="deliver_customer_batch",
                operator_id=user_id,
                summary=f"Delivered {total_pairs} pairs across {len(v_movements)} items directly from stock",
                payload={
                    "packages_count": packages_count,
                    "movement_ids": [m.id for m in v_movements],
                },
            )
        if commit:
            db.commit()
    except Exception:
        db.rollback()
        raise

    return [
        _voucher_delivery_dict(movement, voucher=voucher, line=line)
        for movement, voucher, line in movements_with_ctx
    ]


def _delete_delivery_movement(
    db: Session,
    movement: WholesaleStockMovement,
    user_id: str = "",
) -> None:
    """Atomically remove one delivery movement and restore shelf stock, Company Stock capacity, and needs."""
    _lock_stock_codes(db, movement.branch_id, [movement.stock_code])

    line: SupplierVoucherLine | None = None
    voucher: SupplierVoucher | None = None
    if movement.voucher_line_id is not None:
        line = (
            db.query(SupplierVoucherLine)
            .filter(SupplierVoucherLine.id == movement.voucher_line_id)
            .with_for_update()
            .first()
        )
        if line is not None:
            voucher = db.get(SupplierVoucher, line.voucher_id)

    qty_pairs = movement.quantity_pairs
    stock_code = movement.stock_code
    movement_id = movement.id
    source_line_id = movement.source_voucher_line_id
    source_type = movement.stock_source_type

    db.delete(movement)
    db.flush()

    if line is not None:
        remaining_pairs = sum(
            row.quantity_pairs
            for row in db.query(WholesaleStockMovement)
            .filter(WholesaleStockMovement.voucher_line_id == line.id)
            .all()
        )
        line.delivered_quantity_pairs = remaining_pairs
        if voucher is not None:
            voucher.updated_at = func.now()

    audit_entity_id = (
        voucher.id
        if voucher is not None
        else (
            source_line_id or movement_id
        )
    )
    record_audit_log(
        db,
        branch_id=movement.branch_id,
        entity_type="voucher" if voucher is not None else "customer",
        entity_id=audit_entity_id,
        action="delete_deliver_line",
        operator_id=user_id,
        summary=f"Removed delivery of {qty_pairs} pairs of {stock_code} ({source_type})",
        payload={
            "movement_id": movement_id,
            "voucher_line_id": line.id if line is not None else None,
            "source_voucher_line_id": source_line_id,
            "stock_source_type": source_type,
        },
    )
    db.commit()


def delete_voucher_delivery(
    db: Session,
    voucher_id: str,
    movement_id: str,
    branch_id: str | None,
    user_id: str = "",
) -> None:
    voucher = db.get(SupplierVoucher, voucher_id)
    if voucher is None or (branch_id is not None and voucher.branch_id != branch_id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Supplier voucher not found")
    movement = db.get(WholesaleStockMovement, movement_id)
    if movement is None or movement.voucher_line_id is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Delivery not found")
    line = next((entry for entry in voucher.lines if entry.id == movement.voucher_line_id), None)
    if line is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Delivery does not belong to this voucher")
    _delete_delivery_movement(db, movement, user_id=user_id)


def delete_customer_delivery(
    db: Session,
    movement_id: str,
    branch_id: str | None,
    user_id: str = "",
) -> None:
    movement = db.get(WholesaleStockMovement, movement_id)
    if movement is None or (branch_id is not None and movement.branch_id != branch_id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Delivery not found")
    if movement.voucher_line_id is None and movement.source_voucher_line_id is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Delivery not found")
    _delete_delivery_movement(db, movement, user_id=user_id)


def update_customer_delivery_batch(
    db: Session,
    batch_id: str,
    branch_id: str | None,
    user_id: str,
    payload,
) -> list[dict]:
    """Update batch-level dispatch metadata (date, address, packages, note) for a delivery batch."""
    query = (
        db.query(WholesaleStockMovement)
        .options(
            selectinload(WholesaleStockMovement.voucher_line).selectinload(SupplierVoucherLine.voucher),
            selectinload(WholesaleStockMovement.source_voucher_line).selectinload(SupplierVoucherLine.voucher),
        )
        .filter(
            WholesaleStockMovement.delivery_batch_id == batch_id,
            or_(
                WholesaleStockMovement.voucher_line_id.is_not(None),
                WholesaleStockMovement.source_voucher_line_id.is_not(None),
            ),
        )
    )
    if branch_id is not None:
        query = query.filter(WholesaleStockMovement.branch_id == branch_id)
    rows = query.all()
    if not rows:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Delivery batch not found")

    clean_address = (payload.delivery_address or "").strip()
    clean_note = (payload.note or "").strip()
    packages = max(0, int(getattr(payload, "packages_count", 0) or 0))
    discount_val = getattr(payload, "discount", None)
    paid_val = getattr(payload, "paid", None)
    photos_val = getattr(payload, "payment_photos", None)
    for row in rows:
        row.delivered_on = payload.delivered_on
        row.delivery_address = clean_address
        row.packages_count = packages
        if discount_val is not None:
            row.batch_discount = max(0.0, float(discount_val))
        if paid_val is not None:
            row.batch_paid = max(0.0, float(paid_val))
        if photos_val is not None:
            row.batch_payment_photos = [strip_media_signature(str(u)) for u in photos_val if u]
        row.note = clean_note

    record_audit_log(
        db,
        branch_id=rows[0].branch_id,
        entity_type="customer",
        entity_id=rows[0].customer_name or batch_id,
        action="update_deliver_batch",
        operator_id=user_id,
        summary=f"Updated delivery batch {batch_id} ({len(rows)} items) for {rows[0].customer_name}",
        payload={
            "delivery_batch_id": batch_id,
            "delivered_on": str(payload.delivered_on),
            "packages_count": packages,
        },
    )
    db.commit()
    return [_voucher_delivery_dict(row) for row in rows]


def delete_customer_delivery_batch(
    db: Session,
    batch_id: str,
    branch_id: str | None,
    user_id: str = "",
) -> None:
    """Atomically remove all delivery movements in a batch and restore warehouse stock & needs."""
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

    _lock_stock_codes(db, rows[0].branch_id, [r.stock_code for r in rows])
    affected_line_ids = {r.voucher_line_id for r in rows if r.voucher_line_id is not None}
    customer_name = rows[0].customer_name
    movement_ids = [r.id for r in rows]
    total_pairs = sum(r.quantity_pairs for r in rows)
    batch_branch_id = rows[0].branch_id

    for row in rows:
        db.delete(row)
    db.flush()

    if affected_line_ids:
        lines = (
            db.query(SupplierVoucherLine)
            .filter(SupplierVoucherLine.id.in_(affected_line_ids))
            .with_for_update()
            .all()
        )
        touched_voucher_ids: set[str] = set()
        for line in lines:
            remaining_pairs = sum(
                m.quantity_pairs
                for m in db.query(WholesaleStockMovement)
                .filter(WholesaleStockMovement.voucher_line_id == line.id)
                .all()
            )
            line.delivered_quantity_pairs = remaining_pairs
            touched_voucher_ids.add(line.voucher_id)
        if touched_voucher_ids:
            for v in (
                db.query(SupplierVoucher)
                .filter(SupplierVoucher.id.in_(touched_voucher_ids))
                .all()
            ):
                v.updated_at = func.now()

    record_audit_log(
        db,
        branch_id=batch_branch_id,
        entity_type="customer",
        entity_id=customer_name or batch_id,
        action="delete_deliver_batch",
        operator_id=user_id,
        summary=f"Removed delivery batch {batch_id} ({total_pairs} pairs across {len(movement_ids)} items) for {customer_name}",
        payload={"delivery_batch_id": batch_id, "movement_ids": movement_ids},
    )
    db.commit()
