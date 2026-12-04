"""Moving counted goods from a receiving gate to a warehouse.

Counting and moving are two steps. A receiving records what arrived at a gate; a transfer
says how much of it, by product and colour, went on to which warehouse. Goods can be packed
again on the way, so nothing here knows about the boxes: only quantities per product and
colour. What is still waiting at the gate for a voucher is what was counted for it there,
less what has already been transferred out.
"""

from collections import defaultdict

from fastapi import HTTPException, status
from sqlalchemy import func
from sqlalchemy.orm import Session, selectinload

from app.wholesale.models.entities import (
    Receiving,
    ReceivingItem,
    ReceivingPackage,
    ReceivingVoucherAllocation,
    StockTransfer,
    StockTransferLine,
    SupplierVoucher,
    SupplierVoucherLine,
)
from app.wholesale.services.audit import record_audit_log
from app.wholesale.services.colors import color_qty_pairs_by_color, color_qty_problem
from app.wholesale.services.places import ensure_place, warehouse_names
from app.wholesale.services.master_data import (
    legacy_product_group,
    product_for_stock_code,
    stock_code_identity_map,
    stored_inventory_group,
    stored_inventory_groups,
)

ColorPairs = dict[str, int]


def _allocate_arrivals(db: Session, transfer: StockTransfer) -> None:
    """Goods that just reached a warehouse are real stock now, so the customers waiting for them can
    have them set aside (the same thing opening a package at a warehouse gate does)."""
    from app.wholesale.services.inventory import auto_allocate_arrivals

    auto_allocate_arrivals(db, transfer.branch_id, {line.stock_code for line in transfer.lines})


def _load_voucher(db: Session, voucher_id: str, branch_id: str | None) -> SupplierVoucher:
    voucher = db.get(SupplierVoucher, voucher_id)
    if voucher is None or (branch_id is not None and voucher.branch_id != branch_id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Supplier voucher not found")
    return voucher


def _transfers(db: Session, voucher_id: str) -> list[StockTransfer]:
    return (
        db.query(StockTransfer)
        .options(selectinload(StockTransfer.lines))
        .filter(StockTransfer.voucher_id == voucher_id)
        .order_by(StockTransfer.moved_on.desc(), StockTransfer.created_at.desc())
        .all()
    )


def _counted_at_gates(
    db: Session,
    voucher: SupplierVoucher,
    code_map: dict[str, str] | None = None,
) -> dict[str, dict[str, dict]]:
    """What was counted for this voucher: {gate: {canonical_stock_code: {"colors": {...}, ...}}}.

    Reads from ReceivingVoucherAllocation (both standalone FIFO matches and reconciled legacy
    receivings), plus falls back to any opened legacy ReceivingItem with voucher_no matching this
    voucher that has zero ReceivingVoucherAllocation rows (e.g. direct ORM fixture seeding).
    """
    resolved_map = code_map if code_map is not None else stock_code_identity_map(db)
    counted: dict[str, dict[str, dict]] = defaultdict(dict)
    alloc_item_ids: set[str] = set()

    alloc_rows = (
        db.query(ReceivingVoucherAllocation, ReceivingItem, ReceivingPackage, Receiving)
        .join(ReceivingItem, ReceivingItem.id == ReceivingVoucherAllocation.receiving_item_id)
        .join(ReceivingPackage, ReceivingPackage.id == ReceivingItem.package_id)
        .join(Receiving, Receiving.id == ReceivingPackage.receiving_id)
        .filter(
            ReceivingVoucherAllocation.voucher_id == voucher.id,
            ReceivingPackage.opened.is_(True),
        )
        .all()
    )
    for alloc, item, package, receiving in alloc_rows:
        alloc_item_ids.add(item.id)
        if not item.stock_code.strip() or (alloc.quantity_pairs or 0) <= 0:
            continue
        canonical_code = resolved_map.get(item.stock_code.strip().casefold(), item.stock_code.strip().upper())
        entry = counted[receiving.gate].setdefault(
            canonical_code,
            {
                "description": item.description,
                "product_group": stored_inventory_group(item),
                "inventory_groups": stored_inventory_groups(item),
                "unit": item.unit.value,
                "unit_conversions": item.unit_conversions,
                "colors": defaultdict(int),
                "counted_on": None,
            },
        )
        counted_on = package.received_on or receiving.received_on
        if counted_on and (entry["counted_on"] is None or counted_on > entry["counted_on"]):
            entry["counted_on"] = counted_on
        cb_text = (alloc.color_breakdown or "").strip() or item.color_breakdown
        for color, pairs in color_qty_pairs_by_color(cb_text, item.unit, item.unit_conversions).items():
            entry["colors"][color] += pairs

    # Unallocated legacy fallback
    receivings = (
        db.query(Receiving)
        .options(
            selectinload(Receiving.packages)
            .selectinload(ReceivingPackage.items)
            .selectinload(ReceivingItem.voucher_allocations)
        )
        .filter(Receiving.voucher_no == voucher.voucher_no)
        .all()
    )
    for receiving in receivings:
        if voucher.branch_id is not None and receiving.branch_id != voucher.branch_id:
            continue
        for package in receiving.packages:
            if not package.opened:
                continue
            for item in package.items:
                if item.id in alloc_item_ids or getattr(item, "voucher_allocations", None):
                    continue
                if not item.stock_code.strip() or item.quantity_pairs <= 0:
                    continue
                canonical_code = resolved_map.get(item.stock_code.strip().casefold(), item.stock_code.strip().upper())
                entry = counted[receiving.gate].setdefault(
                    canonical_code,
                    {
                        "description": item.description,
                        "product_group": stored_inventory_group(item),
                        "inventory_groups": stored_inventory_groups(item),
                        "unit": item.unit.value,
                        "unit_conversions": item.unit_conversions,
                        "colors": defaultdict(int),
                        "counted_on": None,
                    },
                )
                counted_on = package.received_on or receiving.received_on
                if counted_on and (entry["counted_on"] is None or counted_on > entry["counted_on"]):
                    entry["counted_on"] = counted_on
                for color, pairs in color_qty_pairs_by_color(
                    item.color_breakdown, item.unit, item.unit_conversions
                ).items():
                    entry["colors"][color] += pairs
    return counted


def _line_colors(line: StockTransferLine) -> ColorPairs:
    return color_qty_pairs_by_color(line.color_breakdown, line.unit, line.unit_conversions)


def received_colors(line: StockTransferLine) -> ColorPairs:
    """What the destination holds for this line: only what it has counted. Goods that were moved
    but not counted yet are not in the warehouse's stock; they are on their way to it."""
    if line.counted_quantity_pairs is None:
        return {}
    return color_qty_pairs_by_color(line.counted_color_breakdown or "", line.unit, line.unit_conversions)


def received_pairs(line: StockTransferLine) -> int:
    return 0 if line.counted_quantity_pairs is None else line.counted_quantity_pairs


def _moved_out(
    transfers: list[StockTransfer],
    code_map: dict[str, str] | None = None,
) -> dict[str, dict[str, ColorPairs]]:
    """{from_location: {canonical_stock_code: {color: pairs}}} already transferred out."""
    moved: dict[str, dict[str, ColorPairs]] = defaultdict(lambda: defaultdict(lambda: defaultdict(int)))
    for transfer in transfers:
        for line in transfer.lines:
            canonical_code = (
                code_map.get(line.stock_code.strip().casefold(), line.stock_code.strip().upper())
                if code_map is not None
                else line.stock_code.strip().upper()
            )
            for color, pairs in _line_colors(line).items():
                moved[transfer.from_location][canonical_code][color] += pairs
    return moved


def voucher_pool(db: Session, voucher_id: str, branch_id: str | None) -> dict:
    """What has been counted at each gate for a voucher, what has moved on, and what is left."""
    voucher = _load_voucher(db, voucher_id, branch_id)
    code_map = stock_code_identity_map(db)
    counted = _counted_at_gates(db, voucher, code_map)
    transfers = _transfers(db, voucher.id)
    moved = _moved_out(transfers, code_map)

    warehouses = warehouse_names(db)
    gates = []
    warehouse_gates = []
    warehouse_counted = []
    for gate in sorted(set(counted) | set(moved)):
        products = counted.get(gate, {})
        moved_for_gate = moved.get(gate, {})
        if gate.strip().lower() in warehouses:
            warehouse_gates.append(gate)
            warehouse_counted.append({
                "location": gate,
                "products": [
                    {
                        "stock_code": stock_code,
                        "description": entry["description"],
                        "product_group": entry["product_group"],
                        "unit_conversions": entry["unit_conversions"],
                        "counted_pairs": dict(entry["colors"]),
                        "counted_on": entry["counted_on"].isoformat() if entry["counted_on"] else None,
                    }
                    for stock_code, entry in sorted(products.items())
                ],
            })
            continue
        rows = []
        out_of_sync = False
        total_counted_pairs = 0
        total_moved_pairs = 0
        for stock_code, entry in sorted(products.items()):
            gone = moved_for_gate.get(stock_code, {})
            total_counted_pairs += sum(entry["colors"].values())
            for color, pairs in gone.items():
                if pairs > entry["colors"].get(color, 0):
                    out_of_sync = True
            left = {
                color: pairs - gone.get(color, 0)
                for color, pairs in entry["colors"].items()
                if pairs - gone.get(color, 0) > 0
            }
            rows.append({
                "stock_code": stock_code,
                "description": entry["description"],
                "product_group": entry["product_group"],
                "unit_conversions": entry["unit_conversions"],
                "counted_pairs": dict(entry["colors"]),
                "moved_pairs": {c: p for c, p in gone.items() if p > 0},
                "left_pairs": left,
            })
        for moved_code, gone_colors in moved_for_gate.items():
            total_moved_pairs += sum(p for p in gone_colors.values() if p > 0)
            if moved_code not in products and any(p > 0 for p in gone_colors.values()):
                out_of_sync = True
        gates.append({
            "location": gate,
            "products": rows,
            "out_of_sync": out_of_sync,
            "counted_pairs": total_counted_pairs,
            "moved_pairs": total_moved_pairs,
        })
    return {
        "voucher_id": voucher.id,
        "voucher_no": voucher.voucher_no,
        "gates": gates,
        "warehouse_gates": warehouse_gates,
        "warehouse_counted": warehouse_counted,
    }


def transfer_to_dict(transfer: StockTransfer) -> dict:
    return {
        "transfer_id": transfer.id,
        "voucher_id": transfer.voucher_id,
        "voucher_no": transfer.voucher_no,
        "source_kind": getattr(transfer, "source_kind", "warehouse"),
        "supplier_name": transfer.supplier_name,
        "from_location": transfer.from_location,
        "to_location": transfer.to_location,
        "moved_on": transfer.moved_on,
        "counted_on": transfer.counted_on,
        "note": transfer.note,
        "created_at": transfer.created_at,
        "lines": [
            {
                "stock_code": line.stock_code,
                "description": line.description,
                "product_group": line.product_group.value,
                "color_breakdown": line.color_breakdown,
                "unit": line.unit.value,
                "unit_conversions": line.unit_conversions,
                "quantity_pairs": line.quantity_pairs,
                "counted_color_breakdown": line.counted_color_breakdown,
                "counted_quantity_pairs": line.counted_quantity_pairs,
            }
            for line in transfer.lines
        ],
    }


def list_transfers(db: Session, branch_id: str | None, voucher_id: str | None = None) -> list[StockTransfer]:
    query = db.query(StockTransfer).options(selectinload(StockTransfer.lines))
    if branch_id is not None:
        query = query.filter(StockTransfer.branch_id == branch_id)
    if voucher_id is not None:
        query = query.filter(StockTransfer.voucher_id == voucher_id)
    return query.order_by(StockTransfer.moved_on.desc(), StockTransfer.created_at.desc()).all()


def create_transfer(db: Session, branch_id: str | None, user_id: str, payload) -> StockTransfer:
    from app.wholesale.services.inventory import _lock_stock_codes, gate_color_pairs_at_location

    voucher = _load_voucher(db, payload.voucher_id, branch_id)
    _lock_stock_codes(db, voucher.branch_id, [entry.stock_code for entry in payload.lines])
    code_map = stock_code_identity_map(db)
    counted = _counted_at_gates(db, voucher, code_map)
    if not counted:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "Nothing has been counted at the receiving gate for this voucher yet. "
            "Resolution: Open this voucher's Shipping & receiving tab and count packages before moving them to a warehouse.",
        )

    from_location = (payload.from_location or "").strip()
    if not from_location:
        if len(counted) > 1:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT,
                "This voucher was counted at more than one gate. Say which gate the goods move from.",
            )
        from_location = next(iter(counted))
    if from_location not in counted:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            f'Nothing has been counted at "{from_location}" for this voucher.',
        )
    to_location = payload.to_location.strip()
    # Moving a gate's goods to that same named place is how staff make that gate a warehouse
    # from the Move screen. Keep it as a real, immediately counted transfer: merely changing the
    # place flag would lose the audit trail and make the move invisible on the voucher.
    is_self_transfer = to_location.lower() == from_location.lower()
    auto_confirm = is_self_transfer or bool(getattr(payload, "auto_confirm", False))
    if from_location.strip().lower() in warehouse_names(db) and not is_self_transfer:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            f"{from_location} is a warehouse, so the goods counted there are already in stock. "
            f"Resolution: To move stock between warehouses, use warehouse stock transfers rather than gate receiving moves.",
        )

    moved = _moved_out(_transfers(db, voucher.id), code_map).get(from_location, {})
    lines: list[StockTransferLine] = []
    seen: set[str] = set()
    for entry in payload.lines:
        raw_code = entry.stock_code.strip()
        code = code_map.get(raw_code.casefold(), raw_code.upper())
        if code.casefold() in seen:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT, f"{raw_code} appears twice — put all of its colors on one line."
            )
        seen.add(code.casefold())
        gate_entry = counted[from_location].get(code)
        if gate_entry is None:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT, f"{raw_code} was not counted at {from_location} for this voucher."
            )
        text = entry.color_breakdown.strip()
        problem = color_qty_problem(text)
        if problem or not text:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, f"{code}: {problem or 'Say which colors are moving.'}")
        requested = color_qty_pairs_by_color(text, entry.unit, gate_entry["unit_conversions"])
        shelf = gate_color_pairs_at_location(db, voucher.branch_id, code, from_location)
        for color, pairs in requested.items():
            in_pool = gate_entry["colors"].get(color, 0) - moved.get(code, {}).get(color, 0)
            if pairs > in_pool:
                raise HTTPException(
                    status.HTTP_422_UNPROCESSABLE_CONTENT,
                    f"{code} {color}: only {max(0, in_pool)} pairs from this voucher are still at the gate.",
                )
            if pairs > shelf.get(color, 0):
                raise HTTPException(
                    status.HTTP_422_UNPROCESSABLE_CONTENT,
                    f"{code} {color}: only {max(0, shelf.get(color, 0))} pairs are on the shelf at {from_location} right now.",
                )
        lines.append(
            StockTransferLine(
                stock_code=code,
                description=gate_entry["description"],
                product_group=legacy_product_group(gate_entry["product_group"]),
                inventory_group=gate_entry["product_group"],
                inventory_groups=gate_entry["inventory_groups"],
                color_breakdown=text,
                unit=entry.unit,
                unit_conversions=gate_entry["unit_conversions"],
                quantity_pairs=sum(requested.values()),
                counted_color_breakdown=text if auto_confirm else None,
                counted_quantity_pairs=sum(requested.values()) if auto_confirm else None,
            )
        )
    if not lines:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "Choose at least one product to move. Resolution: Enter quantities and colors for at least one item before submitting.",
        )

    transfer = StockTransfer(
        branch_id=voucher.branch_id,
        voucher_id=voucher.id,
        voucher_no=voucher.voucher_no,
        supplier_name=voucher.supplier_name,
        from_location=from_location,
        to_location=to_location,
        source_kind="gate",
        moved_on=payload.moved_on,
        counted_on=payload.moved_on if auto_confirm else None,
        note=payload.note.strip(),
        recorded_by_user_id=user_id,
        lines=lines,
    )
    db.add(transfer)
    db.flush()
    record_audit_log(
        db,
        branch_id=voucher.branch_id,
        entity_type="voucher",
        entity_id=voucher.id,
        action="transfer_stock",
        operator_id=user_id,
        summary=f"Moved stock from {voucher.voucher_no} to {to_location}",
        payload={
            "voucher_no": voucher.voucher_no,
            "from": from_location,
            "to": to_location,
            "pairs": sum(line.quantity_pairs for line in lines),
        },
    )
    ensure_place(db, from_location)
    ensure_place(db, to_location)
    db.commit()
    db.refresh(transfer)
    _allocate_arrivals(db, transfer)
    return transfer


def _serialize_color_pairs(colors: dict[str, int], set_size: int = 6) -> str:
    parts: list[str] = []
    divisor = set_size if set_size > 0 else 6
    for color, pairs in colors.items():
        if pairs <= 0:
            continue
        sets = pairs // divisor
        rem = pairs % divisor
        if sets > 0:
            parts.append(f"{color}{sets}s")
        if rem > 0:
            parts.append(f"{color}{rem}p")
    return ",".join(parts)


def sync_gate_transfer(
    db: Session,
    branch_id: str | None,
    user_id: str,
    payload,
) -> StockTransfer | None:
    """Atomically replace a voucher gate's placed transfer(s) so warehouse stock matches current Receiving."""
    from app.wholesale.models.entities import WholesaleUnit
    from app.wholesale.services.inventory import _lock_stock_codes, available_color_pairs_at_location

    voucher = _load_voucher(db, payload.voucher_id, branch_id)
    code_map = stock_code_identity_map(db)
    counted = _counted_at_gates(db, voucher, code_map)
    _lock_stock_codes(db, voucher.branch_id, [code for entries in counted.values() for code in entries])
    counted = _counted_at_gates(db, voucher, code_map)
    all_transfers = _transfers(db, voucher.id)

    requested_from = (payload.from_location or "").strip()
    if not requested_from:
        candidates = sorted(set(counted) | {t.from_location for t in all_transfers})
        if len(candidates) != 1:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT,
                "Say which gate is being updated in the warehouse.",
            )
        from_location = candidates[0]
    else:
        from_location = next(
            (name for name in counted if name.strip().lower() == requested_from.lower()),
            requested_from,
        )

    to_location = payload.to_location.strip()
    if not to_location:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Choose a warehouse.")

    counted_entry = counted.get(from_location, {})
    existing = [
        t for t in all_transfers if t.from_location.strip().lower() == from_location.lower()
    ]

    new_pairs: dict[str, dict[str, int]] = {}
    for code, entry in counted_entry.items():
        positive = {c: p for c, p in entry["colors"].items() if p > 0}
        if positive:
            new_pairs[code] = positive

    if not new_pairs and not existing:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "Nothing has been counted at the receiving gate for this voucher yet.",
        )

    # Check whether reducing or changing existing transfers would violate already-delivered warehouse stock.
    old_by_dest_code: dict[tuple[str, str], dict[str, int]] = defaultdict(lambda: defaultdict(int))
    for old in existing:
        for line in old.lines:
            canon = code_map.get(line.stock_code.strip().casefold(), line.stock_code.strip().upper())
            for color, pairs in received_colors(line).items():
                old_by_dest_code[(old.to_location, canon)][color] += pairs

    for (dest_loc, code), old_colors in old_by_dest_code.items():
        shelf = available_color_pairs_at_location(db, voucher.branch_id, code, dest_loc)
        same_dest = dest_loc.strip().lower() == to_location.lower()
        for color, old_pairs in old_colors.items():
            kept = new_pairs.get(code, {}).get(color, 0) if same_dest else 0
            drop = old_pairs - kept
            if drop > 0 and shelf.get(color, 0) < drop:
                raise HTTPException(
                    status.HTTP_409_CONFLICT,
                    f"Part of {code} {color} has already left {dest_loc}, so warehouse stock cannot be reduced that far.",
                )

    for old in existing:
        db.delete(old)
    db.flush()

    lines: list[StockTransferLine] = []
    for code, entry in sorted(counted_entry.items()):
        colors_pos = {c: p for c, p in entry["colors"].items() if p > 0}
        total = sum(colors_pos.values())
        if total <= 0:
            continue
        set_size = int((entry["unit_conversions"] or {}).get("set", 6) or 6)
        text = _serialize_color_pairs(colors_pos, set_size)
        lines.append(
            StockTransferLine(
                stock_code=code,
                description=entry["description"],
                product_group=legacy_product_group(entry["product_group"]),
                inventory_group=entry["product_group"],
                inventory_groups=entry["inventory_groups"],
                color_breakdown=text,
                unit=WholesaleUnit.SET,
                unit_conversions=entry["unit_conversions"],
                quantity_pairs=total,
                counted_color_breakdown=text,
                counted_quantity_pairs=total,
            )
        )

    transfer: StockTransfer | None = None
    if lines:
        transfer = StockTransfer(
            branch_id=voucher.branch_id,
            voucher_id=voucher.id,
            voucher_no=voucher.voucher_no,
            supplier_name=voucher.supplier_name,
            from_location=from_location,
            to_location=to_location,
            source_kind="gate",
            moved_on=payload.moved_on,
            counted_on=payload.moved_on,
            note=payload.note.strip(),
            recorded_by_user_id=user_id,
            lines=lines,
        )
        db.add(transfer)
        db.flush()

    ensure_place(db, from_location)
    ensure_place(db, to_location)
    record_audit_log(
        db,
        branch_id=voucher.branch_id,
        entity_type="voucher",
        entity_id=voucher.id,
        action="sync_transfer_stock",
        operator_id=user_id,
        summary=f"Synced warehouse placement for {voucher.voucher_no} at {to_location}",
        payload={
            "voucher_no": voucher.voucher_no,
            "from": from_location,
            "to": to_location,
            "pairs": sum(line.quantity_pairs for line in lines),
        },
    )
    db.commit()
    if transfer is not None:
        db.refresh(transfer)
        _allocate_arrivals(db, transfer)
    return transfer


def entry_group(gate_entry: dict):
    from app.wholesale.models.entities import ProductGroup

    return ProductGroup(gate_entry["product_group"])


def delete_transfer(db: Session, transfer_id: str, branch_id: str | None, user_id: str) -> None:
    from app.wholesale.services.inventory import available_color_pairs_at_location

    transfer = (
        db.query(StockTransfer)
        .options(selectinload(StockTransfer.lines))
        .filter(StockTransfer.id == transfer_id)
        .first()
    )
    if transfer is None or (branch_id is not None and transfer.branch_id != branch_id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Stock transfer not found")
    # Taking the transfer back removes the goods from the warehouse again, so they must
    # still be there (not delivered to a customer meanwhile).
    for line in transfer.lines:
        shelf = available_color_pairs_at_location(db, transfer.branch_id, line.stock_code, transfer.to_location)
        for color, pairs in received_colors(line).items():
            if shelf.get(color, 0) < pairs:
                raise HTTPException(
                    status.HTTP_409_CONFLICT,
                    f"Part of {line.stock_code} {color} has already left {transfer.to_location}, so this move cannot be undone.",
                )
    record_audit_log(
        db,
        branch_id=transfer.branch_id,
        entity_type="voucher" if transfer.voucher_id else "stock_transfer",
        entity_id=transfer.voucher_id or transfer.id,
        action="undo_transfer",
        operator_id=user_id,
        summary=f"Undid a stock transfer from {transfer.voucher_no} to {transfer.to_location}",
        payload={"voucher_no": transfer.voucher_no, "to": transfer.to_location},
    )
    db.delete(transfer)
    db.commit()


def create_place_transfer(db: Session, branch_id: str | None, user_id: str, payload) -> StockTransfer:
    """Goods moved from a receiving gate to a warehouse (standalone Receiving) or between
    warehouses (warehouse to warehouse)."""
    from app.wholesale.services.inventory import (
        _lock_stock_codes,
        available_color_pairs_at_location,
        gate_color_pairs_at_location,
    )

    from_location = (payload.from_location or "").strip()
    to_location = payload.to_location.strip()
    source_kind = getattr(payload, "source_kind", "warehouse") or "warehouse"
    auto_confirm = bool(getattr(payload, "auto_confirm", False)) or (
        to_location.lower() == from_location.lower()
    )
    if not from_location:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Say which place the goods leave.")
    if source_kind != "gate" and to_location.lower() == from_location.lower():
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, "The goods must go to a different place than they leave."
        )
    _lock_stock_codes(db, branch_id, [entry.stock_code for entry in payload.lines])
    code_map = stock_code_identity_map(db)
    lines: list[StockTransferLine] = []
    seen: set[str] = set()
    for entry in payload.lines:
        raw_code = entry.stock_code.strip()
        product = product_for_stock_code(db, raw_code)
        if product is None:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, f"{raw_code} is not a known product.")
        code = code_map.get(raw_code.casefold(), product.stock_code)
        if code.casefold() in seen:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT, f"{raw_code} appears twice — put all of its colors on one line."
            )
        seen.add(code.casefold())
        text = entry.color_breakdown.strip()
        problem = color_qty_problem(text)
        if problem or not text:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, f"{code}: {problem or 'Say which colors are moving.'}")
        conversions = product.default_unit_conversions
        requested = color_qty_pairs_by_color(text, entry.unit, conversions)
        shelf = (
            gate_color_pairs_at_location(db, branch_id, code, from_location)
            if source_kind == "gate"
            else available_color_pairs_at_location(db, branch_id, code, from_location)
        )
        for color, pairs in requested.items():
            if pairs > shelf.get(color, 0):
                raise HTTPException(
                    status.HTTP_422_UNPROCESSABLE_CONTENT,
                    f"{code} {color}: only {max(0, shelf.get(color, 0))} pairs are at {from_location} right now.",
                )
        total_req = sum(requested.values())
        lines.append(
            StockTransferLine(
                stock_code=code,
                description=product.description,
                product_group=product.product_group,
                inventory_group=(product.product_groups or [product.product_group.value])[0],
                inventory_groups=product.product_groups or [product.product_group.value],
                color_breakdown=text,
                unit=entry.unit,
                unit_conversions=conversions,
                quantity_pairs=total_req,
                counted_color_breakdown=text if auto_confirm else None,
                counted_quantity_pairs=total_req if auto_confirm else None,
            )
        )
    if not lines:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "Choose at least one product to move. Resolution: Enter quantities and colors for at least one item before submitting.",
        )
    transfer = StockTransfer(
        branch_id=branch_id,
        voucher_id=None,
        voucher_no="",
        supplier_name="",
        from_location=from_location,
        to_location=to_location,
        source_kind=source_kind,
        moved_on=payload.moved_on,
        counted_on=payload.moved_on if auto_confirm else None,
        note=payload.note.strip(),
        recorded_by_user_id=user_id,
        lines=lines,
    )
    db.add(transfer)
    db.flush()
    record_audit_log(
        db,
        branch_id=branch_id,
        entity_type="stock_transfer",
        entity_id=transfer.id,
        action="transfer_stock",
        operator_id=user_id,
        summary=f"Moved stock from {from_location} to {to_location}",
        payload={"from": from_location, "to": to_location, "pairs": sum(line.quantity_pairs for line in lines)},
    )
    ensure_place(db, from_location)
    ensure_place(db, to_location)
    db.commit()
    db.refresh(transfer)
    _allocate_arrivals(db, transfer)
    return transfer


def count_transfer(db: Session, transfer_id: str, branch_id: str | None, user_id: str, payload) -> StockTransfer:
    """The destination counts what arrived. Its stock then follows the count, so a difference
    from what was sent shows up there. A count can be corrected later."""
    from app.wholesale.services.inventory import available_color_pairs_at_location

    transfer = (
        db.query(StockTransfer)
        .options(selectinload(StockTransfer.lines))
        .filter(StockTransfer.id == transfer_id)
        .first()
    )
    if transfer is None or (branch_id is not None and transfer.branch_id != branch_id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Stock transfer not found")
    by_code = {line.stock_code.lower(): line for line in transfer.lines}
    changes: list[tuple[StockTransferLine, str, ColorPairs]] = []
    for entry in payload.lines:
        line = by_code.get(entry.stock_code.strip().lower())
        if line is None:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, f"{entry.stock_code} was not in this move.")
        text = entry.color_breakdown.strip()
        if text:
            problem = color_qty_problem(text)
            if problem:
                raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, f"{line.stock_code}: {problem}")
        counted = color_qty_pairs_by_color(text, entry.unit, line.unit_conversions) if text else {}
        changes.append((line, text, counted))

    # A lower count takes goods off the destination's shelf, so they must still be there.
    for line, _text, counted in changes:
        before = received_colors(line)
        shelf = available_color_pairs_at_location(db, transfer.branch_id, line.stock_code, transfer.to_location)
        for color in set(before) | set(counted):
            drop = before.get(color, 0) - counted.get(color, 0)
            if drop > 0 and shelf.get(color, 0) < drop:
                raise HTTPException(
                    status.HTTP_409_CONFLICT,
                    f"Part of {line.stock_code} {color} has already left {transfer.to_location}, so the count cannot be lowered that far.",
                )
    for line, text, counted in changes:
        line.counted_color_breakdown = text
        line.counted_quantity_pairs = sum(counted.values())
    transfer.counted_on = payload.counted_on
    transfer.updated_at = func.now()
    record_audit_log(
        db,
        branch_id=transfer.branch_id,
        entity_type="voucher" if transfer.voucher_id else "stock_transfer",
        entity_id=transfer.voucher_id or transfer.id,
        action="count_transfer",
        operator_id=user_id,
        summary=f"Counted a move into {transfer.to_location}",
        payload={"to": transfer.to_location, "lines": len(changes)},
    )
    db.commit()
    db.refresh(transfer)
    _allocate_arrivals(db, transfer)
    return transfer


def gate_pool(db: Session, gate: str, branch_id: str | None) -> dict:
    """All counted stock across opened receivings at `gate`, minus all outbound gate transfers."""
    clean_gate = (gate or "").strip()
    if not clean_gate:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Gate name is required.")
    gate_cf = clean_gate.casefold()
    code_map = stock_code_identity_map(db)

    rec_q = db.query(Receiving).options(
        selectinload(Receiving.packages).selectinload(ReceivingPackage.items)
    )
    if branch_id is not None:
        rec_q = rec_q.filter(Receiving.branch_id == branch_id)
    receivings = rec_q.all()

    canonical_gate = clean_gate
    counted: dict[str, dict] = {}
    gate_item_meta: dict[str, tuple[str, str, dict | None]] = {}
    for rec in receivings:
        if (rec.gate or "").strip().casefold() != gate_cf:
            continue
        canonical_gate = rec.gate.strip()
        for pkg in rec.packages:
            if not pkg.opened:
                continue
            for item in pkg.items:
                raw_code = item.stock_code.strip()
                if not raw_code or (item.quantity_pairs or 0) <= 0:
                    continue
                canon = code_map.get(raw_code.casefold(), raw_code.upper())
                gate_item_meta[item.id] = (canon, item.unit.value, item.unit_conversions)
                entry = counted.setdefault(
                    canon,
                    {
                        "description": item.description,
                        "product_group": stored_inventory_group(item),
                        "inventory_groups": stored_inventory_groups(item),
                        "unit": item.unit.value,
                        "unit_conversions": item.unit_conversions,
                        "colors": defaultdict(int),
                    },
                )
                for color, pairs in color_qty_pairs_by_color(
                    item.color_breakdown, item.unit, item.unit_conversions
                ).items():
                    entry["colors"][color] += pairs

    tr_q = db.query(StockTransfer).options(selectinload(StockTransfer.lines))
    if branch_id is not None:
        tr_q = tr_q.filter(StockTransfer.branch_id == branch_id)
    transfers_from_gate = [
        tr
        for tr in tr_q.order_by(StockTransfer.moved_on.desc(), StockTransfer.created_at.desc()).all()
        if (tr.from_location or "").strip().casefold() == gate_cf
        and (tr.voucher_id is not None or getattr(tr, "source_kind", "warehouse") == "gate")
    ]
    moved_by_code: dict[str, dict[str, int]] = defaultdict(lambda: defaultdict(int))
    for tr in transfers_from_gate:
        for line in tr.lines:
            canon = code_map.get(line.stock_code.strip().casefold(), line.stock_code.strip().upper())
            for color, pairs in _line_colors(line).items():
                moved_by_code[canon][color] += pairs

    # Aggregate customer-reserved colors per product from active allocations at this gate.
    customer_demand_by_code: dict[str, dict[str, dict[str, int]]] = defaultdict(
        lambda: defaultdict(lambda: defaultdict(int))
    )
    if gate_item_meta:
        alloc_rows = (
            db.query(ReceivingVoucherAllocation, SupplierVoucherLine)
            .outerjoin(
                SupplierVoucherLine,
                SupplierVoucherLine.id == ReceivingVoucherAllocation.voucher_line_id,
            )
            .filter(ReceivingVoucherAllocation.receiving_item_id.in_(list(gate_item_meta.keys())))
            .all()
        )
        for alloc, vline in alloc_rows:
            cust = ((vline.customer_name if vline else "") or "").strip()
            if not cust:
                continue
            canon, item_unit, item_convs = gate_item_meta[alloc.receiving_item_id]
            alloc_colors = color_qty_pairs_by_color(
                alloc.color_breakdown or "", item_unit, item_convs
            )
            if not alloc_colors and (alloc.quantity_pairs or 0) > 0:
                # Fallback if color_breakdown is empty
                customer_demand_by_code[canon][cust]["_untyped"] += alloc.quantity_pairs
            else:
                for col, pairs in alloc_colors.items():
                    if pairs > 0:
                        customer_demand_by_code[canon][cust][col] += pairs

    products = []
    total_counted = 0
    total_moved = 0
    total_waiting = 0
    for canon, entry in sorted(counted.items()):
        gone = moved_by_code.get(canon, {})
        c_sum = sum(entry["colors"].values())
        m_sum = sum(p for p in gone.values() if p > 0)
        total_counted += c_sum
        total_moved += m_sum
        left = {
            c: p - gone.get(c, 0)
            for c, p in entry["colors"].items()
            if p - gone.get(c, 0) > 0
        }
        total_waiting += sum(left.values())

        # Apportion remaining gate stock (`left`) to customer reservations first, rest to company.
        rem_colors = dict(left)
        cust_map = customer_demand_by_code.get(canon, {})
        customer_breakdown: list[dict] = []
        for cust_name in sorted(cust_map.keys(), key=str.casefold):
            c_colors: dict[str, int] = {}
            for col, want in cust_map[cust_name].items():
                if col == "_untyped":
                    continue
                avail = rem_colors.get(col, 0)
                take = min(avail, want)
                if take > 0:
                    c_colors[col] = take
                    rem_colors[col] = avail - take
            untyped_want = cust_map[cust_name].get("_untyped", 0)
            if untyped_want > 0:
                for col in sorted(rem_colors.keys()):
                    if untyped_want <= 0:
                        break
                    avail = rem_colors.get(col, 0)
                    take = min(avail, untyped_want)
                    if take > 0:
                        c_colors[col] = c_colors.get(col, 0) + take
                        rem_colors[col] = avail - take
                        untyped_want -= take
            if c_colors:
                customer_breakdown.append({
                    "customer_name": cust_name,
                    "pairs": sum(c_colors.values()),
                    "colors": c_colors,
                })
        company_colors = {c: p for c, p in rem_colors.items() if p > 0}
        products.append({
            "stock_code": canon,
            "description": entry["description"],
            "product_group": entry["product_group"],
            "unit_conversions": entry["unit_conversions"],
            "counted_pairs": dict(entry["colors"]),
            "moved_pairs": {c: p for c, p in gone.items() if p > 0},
            "left_pairs": left,
            "customer_breakdown": customer_breakdown,
            "company_pairs": sum(company_colors.values()),
            "company_colors": company_colors,
        })

    return {
        "gate": canonical_gate,
        "products": products,
        "counted_pairs": total_counted,
        "moved_pairs": total_moved,
        "waiting_pairs": total_waiting,
        "transfers": [transfer_to_dict(t) for t in transfers_from_gate],
    }


def pending_move_pairs_by_voucher(
    db: Session,
    vouchers: list[SupplierVoucher],
    *,
    receivings: list[Receiving] | None = None,
    warehouses: set[str] | None = None,
) -> dict[str, dict[str, int]]:
    """For each voucher, what is not settled in a warehouse yet (`to_move` and `to_count`)."""
    if not vouchers:
        return {}
    by_id = {voucher.id: voucher for voucher in vouchers}
    by_no = {voucher.voucher_no: voucher for voucher in vouchers}
    if warehouses is None:
        warehouses = warehouse_names(db)

    alloc_rows = (
        db.query(ReceivingVoucherAllocation, ReceivingItem, ReceivingPackage, Receiving)
        .join(ReceivingItem, ReceivingItem.id == ReceivingVoucherAllocation.receiving_item_id)
        .join(ReceivingPackage, ReceivingPackage.id == ReceivingItem.package_id)
        .join(Receiving, Receiving.id == ReceivingPackage.receiving_id)
        .filter(
            ReceivingVoucherAllocation.voucher_id.in_(list(by_id)),
            ReceivingPackage.opened.is_(True),
        )
        .all()
    )
    counted: dict[tuple[str, str], int] = defaultdict(int)  # (voucher_id, gate_lower) -> pairs
    alloc_item_ids: set[str] = set()
    for alloc, item, _pkg, rec in alloc_rows:
        alloc_item_ids.add(item.id)
        if rec.gate.strip().lower() in warehouses:
            continue
        if (alloc.quantity_pairs or 0) > 0:
            counted[(alloc.voucher_id, rec.gate.strip().casefold())] += int(alloc.quantity_pairs)

    if receivings is None:
        receivings = (
            db.query(Receiving)
            .options(
                selectinload(Receiving.packages)
                .selectinload(ReceivingPackage.items)
                .selectinload(ReceivingItem.voucher_allocations)
            )
            .filter(Receiving.voucher_no.in_(list(by_no)))
            .all()
        )
    for receiving in receivings:
        if not receiving.voucher_no or receiving.voucher_no not in by_no:
            continue
        voucher = by_no[receiving.voucher_no]
        if voucher.branch_id is not None and receiving.branch_id != voucher.branch_id:
            continue
        if receiving.gate.strip().lower() in warehouses:
            continue
        for package in receiving.packages:
            if not package.opened:
                continue
            for item in package.items:
                if item.id in alloc_item_ids or getattr(item, "voucher_allocations", None):
                    continue
                if item.stock_code.strip() and item.quantity_pairs > 0:
                    counted[(voucher.id, receiving.gate.strip().casefold())] += item.quantity_pairs

    moved: dict[tuple[str, str], int] = defaultdict(int)
    uncounted: dict[str, int] = defaultdict(int)
    transfers = (
        db.query(StockTransfer)
        .options(selectinload(StockTransfer.lines))
        .filter(StockTransfer.voucher_id.in_(list(by_id)))
        .all()
    )
    for transfer in transfers:
        for line in transfer.lines:
            moved[(transfer.voucher_id, transfer.from_location.strip().casefold())] += line.quantity_pairs
            if line.counted_quantity_pairs is None:
                uncounted[transfer.voucher_id] += line.quantity_pairs

    # Also credit gate-level transfers attributed FIFO to these vouchers so Standalone Put in Warehouse clears to_move.
    from app.wholesale.services.receiving_allocations import attribute_voucher_gate_warehouses
    for voucher in vouchers:
        if voucher.id in {k[0] for k in counted}:
            _, gate_wh = attribute_voucher_gate_warehouses(db, voucher)
            for g_key, wh_list in gate_wh.items():
                wh_sum = sum(w["quantity_pairs"] for w in wh_list)
                moved[(voucher.id, g_key)] = max(moved.get((voucher.id, g_key), 0), wh_sum)

    result: dict[str, dict[str, int]] = {
        voucher.id: {"to_move": 0, "to_count": uncounted.get(voucher.id, 0)} for voucher in vouchers
    }
    for (voucher_id, g_key), pairs in counted.items():
        result[voucher_id]["to_move"] += max(0, pairs - moved.get((voucher_id, g_key), 0))
    return result


def voucher_receiving_summary(
    db: Session,
    vouchers: list[SupplierVoucher],
    branch_id: str | None,
    *,
    code_map: dict[str, str] | None = None,
) -> tuple[dict[str, int], dict[tuple[str, str], int], set[str], dict[str, dict[str, int]]]:
    """Load receivings & allocations once for a batch of vouchers and derive received totals,
    receiving presence, and pending transfer counts in memory."""
    if not vouchers:
        return {}, {}, set(), {}
    v_by_id = {v.id: v for v in vouchers}
    v_nos = [voucher.voucher_no for voucher in vouchers]
    if code_map is None:
        code_map = stock_code_identity_map(db)
    code_for = lambda raw: code_map.get(raw.strip().casefold(), raw.strip().upper())

    received_by_no: dict[str, int] = {}
    received_by_stock: dict[tuple[str, str], int] = defaultdict(int)
    receiving_v_nos: set[str] = set()
    alloc_item_ids: set[str] = set()

    alloc_rows = (
        db.query(ReceivingVoucherAllocation, ReceivingItem, ReceivingPackage)
        .join(ReceivingItem, ReceivingItem.id == ReceivingVoucherAllocation.receiving_item_id)
        .join(ReceivingPackage, ReceivingPackage.id == ReceivingItem.package_id)
        .filter(
            ReceivingVoucherAllocation.voucher_id.in_(list(v_by_id)),
            ReceivingPackage.opened.is_(True),
        )
    )
    if branch_id is not None:
        alloc_rows = alloc_rows.filter(ReceivingVoucherAllocation.branch_id == branch_id)
    for alloc, item, _pkg in alloc_rows.all():
        alloc_item_ids.add(item.id)
        v = v_by_id.get(alloc.voucher_id)
        if v is None:
            continue
        pairs = int(alloc.quantity_pairs or 0)
        if pairs <= 0:
            continue
        sc = code_for(alloc.stock_code)
        receiving_v_nos.add(v.voucher_no)
        received_by_stock[(v.voucher_no, sc)] += pairs
        received_by_no[v.voucher_no] = received_by_no.get(v.voucher_no, 0) + pairs

    query = (
        db.query(Receiving)
        .options(
            selectinload(Receiving.packages)
            .selectinload(ReceivingPackage.items)
            .selectinload(ReceivingItem.voucher_allocations)
        )
        .filter(Receiving.voucher_no.in_(v_nos))
    )
    if branch_id is not None:
        query = query.filter(Receiving.branch_id == branch_id)
    receivings = query.all()

    for receiving in receivings:
        if not receiving.voucher_no:
            continue
        receiving_v_nos.add(receiving.voucher_no)
        for package in receiving.packages:
            if not package.opened:
                continue
            for item in package.items:
                if item.id in alloc_item_ids or getattr(item, "voucher_allocations", None):
                    continue
                pairs = int(item.quantity_pairs or 0)
                if pairs == 0:
                    continue
                sc = code_for(item.stock_code)
                received_by_stock[(receiving.voucher_no, sc)] += pairs
                received_by_no[receiving.voucher_no] = (
                    received_by_no.get(receiving.voucher_no, 0) + pairs
                )

    pending = pending_move_pairs_by_voucher(
        db, vouchers, receivings=receivings
    )
    return received_by_no, dict(received_by_stock), receiving_v_nos, pending
