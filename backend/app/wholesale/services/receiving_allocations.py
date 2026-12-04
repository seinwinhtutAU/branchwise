"""Reconciles standalone and legacy Gate Receiving counts with Supplier Vouchers via FIFO.

Standalone Receiving records physical cartons landing at a receiving gate without requiring a
voucher up front. This service matches opened ReceivingItem quantities to open
SupplierVoucherLines deterministically using priority:
  1. The receiving gate must match the voucher gate or a shipment gate stop
  2. Explicit voucher_no on the receiving (if present)
  3. Matching Supplier (supplier_id / supplier_name)
  4. Oldest open voucher first (voucher_date, created_at, voucher_no)

Manual overrides (`is_manual=True`) are preserved across reconciliations unless the user
explicitly clears them.
"""

from collections import defaultdict
from datetime import date, datetime

from fastapi import HTTPException, status
from sqlalchemy import func
from sqlalchemy.orm import Session, selectinload

from app.wholesale.models.entities import (
    Receiving,
    ReceivingItem,
    ReceivingPackage,
    ReceivingVoucherAllocation,
    Shipment,
    StockTransfer,
    SupplierVoucher,
    SupplierVoucherLine,
)
from app.wholesale.models.master_data import WholesaleProduct
from app.wholesale.services.audit import record_audit_log
from app.wholesale.services.colors import color_qty_pairs_by_color
from app.wholesale.services.master_data import (
    stock_code_identity_map,
    stored_inventory_group,
    stored_inventory_groups,
)


def _norm_code(raw: str, code_map: dict[str, str]) -> str:
    clean = (raw or "").strip()
    if not clean:
        return ""
    return code_map.get(clean.casefold(), clean.upper())


def serialize_color_pairs(colors: dict[str, int], unit_conversions: dict[str, int] | None = None) -> str:
    set_size = int((unit_conversions or {}).get("set", 6) or 6)
    divisor = set_size if set_size > 0 else 6
    parts: list[str] = []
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


def _subtract_colors(base: dict[str, int], used_pairs: int, used_colors: dict[str, int]) -> tuple[int, dict[str, int]]:
    rem_colors = dict(base)
    for c, p in used_colors.items():
        if p <= 0:
            continue
        if c in rem_colors:
            take = min(rem_colors[c], p)
            rem_colors[c] -= take
            if rem_colors[c] <= 0:
                rem_colors.pop(c, None)
    # If used_colors didn't cover used_pairs (e.g. legacy empty color_breakdown), drain proportionally.
    drained = sum(base.get(c, 0) - rem_colors.get(c, 0) for c in base)
    deficit = max(0, used_pairs - drained)
    if deficit > 0:
        for c in list(rem_colors.keys()):
            if deficit <= 0:
                break
            take = min(rem_colors[c], deficit)
            rem_colors[c] -= take
            deficit -= take
            if rem_colors[c] <= 0:
                rem_colors.pop(c, None)
    return max(0, sum(base.values()) - used_pairs), rem_colors


def _take_colors_for_allocation(
    avail_colors: dict[str, int],
    take_pairs: int,
    preferred_colors: dict[str, int] | None = None,
    unit_conversions: dict[str, int] | None = None,
) -> tuple[dict[str, int], str]:
    if take_pairs <= 0:
        return {}, ""
    if not avail_colors:
        return {}, ""
    taken: dict[str, int] = defaultdict(int)
    rem = take_pairs

    # 1. Prefer colors present in the target voucher line.
    if preferred_colors:
        for c in preferred_colors:
            if rem <= 0:
                break
            avail = avail_colors.get(c, 0)
            if avail <= 0:
                continue
            portion = min(avail, rem, preferred_colors.get(c, 0))
            if portion > 0:
                taken[c] += portion
                avail_colors[c] -= portion
                if avail_colors[c] <= 0:
                    avail_colors.pop(c, None)
                rem -= portion

    # 2. Drain any remaining needed pairs from available colors in deterministic order.
    for c in sorted(list(avail_colors.keys())):
        if rem <= 0:
            break
        avail = avail_colors.get(c, 0)
        if avail <= 0:
            continue
        portion = min(avail, rem)
        taken[c] += portion
        avail_colors[c] -= portion
        if avail_colors[c] <= 0:
            avail_colors.pop(c, None)
        rem -= portion

    clean_taken = {c: p for c, p in taken.items() if p > 0}
    return clean_taken, serialize_color_pairs(clean_taken, unit_conversions)


def _gate_set_for_vouchers(db: Session, branch_id: str | None, vouchers: list[SupplierVoucher]) -> dict[str, set[str]]:
    by_no = {v.voucher_no: v for v in vouchers if v.voucher_no}
    gates: dict[str, set[str]] = {}
    for v in vouchers:
        gset: set[str] = set()
        if (v.receiving_gate or "").strip():
            gset.add(v.receiving_gate.strip().casefold())
        gates[v.id] = gset
    if not by_no:
        return gates
    shp_q = db.query(Shipment).options(selectinload(Shipment.stops)).filter(Shipment.voucher_no.in_(list(by_no)))
    if branch_id is not None:
        shp_q = shp_q.filter(Shipment.branch_id == branch_id)
    for shp in shp_q.all():
        v = by_no.get(shp.voucher_no)
        if v is None:
            continue
        for stop in shp.stops:
            if stop.is_gate and (stop.stop_name or "").strip():
                gates[v.id].add(stop.stop_name.strip().casefold())
    return gates


def reconcile_receiving_allocations(
    db: Session,
    branch_id: str | None,
    stock_codes: set[str] | None = None,
    *,
    exact_branch: bool = False,
) -> None:
    """Recompute non-manual FIFO allocations for affected stock_codes within a branch."""
    code_map = stock_code_identity_map(db)
    target_canon_codes: set[str] | None = None
    if stock_codes is not None:
        target_canon_codes = {_norm_code(c, code_map) for c in stock_codes if (c or "").strip()}
        target_canon_codes.discard("")
        if not target_canon_codes:
            return

    # Load all opened ReceivingItems for this branch (+ optional target stock codes).
    rec_q = (
        db.query(Receiving)
        .options(selectinload(Receiving.packages).selectinload(ReceivingPackage.items))
    )
    if branch_id is not None or exact_branch:
        rec_q = rec_q.filter(Receiving.branch_id == branch_id)
    receivings = rec_q.all()

    opened_items: list[tuple[ReceivingItem, ReceivingPackage, Receiving, str]] = []
    opened_item_by_id: dict[str, tuple[ReceivingItem, str]] = {}
    for rec in receivings:
        for pkg in rec.packages:
            if not pkg.opened:
                continue
            for item in pkg.items:
                canon = _norm_code(item.stock_code, code_map)
                if not canon or (item.quantity_pairs or 0) <= 0:
                    continue
                if target_canon_codes is not None and canon not in target_canon_codes:
                    continue
                opened_items.append((item, pkg, rec, canon))
                opened_item_by_id[item.id] = (item, canon)

    # Load existing allocations for the branch & affected stock codes / items.
    alloc_q = db.query(ReceivingVoucherAllocation)
    if branch_id is not None or exact_branch:
        alloc_q = alloc_q.filter(ReceivingVoucherAllocation.branch_id == branch_id)
    all_branch_allocs = alloc_q.all()

    # Load branch vouchers and lines so manual allocations pointing to deleted vouchers can be pruned.
    v_q = db.query(SupplierVoucher).options(selectinload(SupplierVoucher.lines))
    if branch_id is not None or exact_branch:
        v_q = v_q.filter(SupplierVoucher.branch_id == branch_id)
    vouchers = v_q.all()
    voucher_by_id = {v.id: v for v in vouchers}
    voucher_by_no = {v.voucher_no: v for v in vouchers if v.voucher_no}

    manual_by_item: dict[str, list[ReceivingVoucherAllocation]] = defaultdict(list)
    manual_on_line: dict[str, int] = defaultdict(int)
    manual_line_colors: dict[str, dict[str, int]] = defaultdict(lambda: defaultdict(int))
    manual_on_voucher_code: dict[tuple[str, str], int] = defaultdict(int)
    manual_unlinked_colors: dict[tuple[str, str], dict[str, int]] = defaultdict(lambda: defaultdict(int))

    for alloc in all_branch_allocs:
        alloc_canon = _norm_code(alloc.stock_code, code_map)
        if target_canon_codes is not None and alloc_canon not in target_canon_codes and alloc.receiving_item_id not in opened_item_by_id:
            continue
        if not alloc.is_manual:
            db.delete(alloc)
            continue
        # Preserve manual allocation only if item is still opened & positive and voucher still exists.
        item_entry = opened_item_by_id.get(alloc.receiving_item_id)
        if item_entry is None or alloc.voucher_id not in voucher_by_id:
            db.delete(alloc)
            continue
        item_obj, item_canon = item_entry
        alloc.stock_code = item_canon
        if alloc.quantity_pairs > item_obj.quantity_pairs:
            alloc.quantity_pairs = item_obj.quantity_pairs
            if alloc.quantity_pairs <= 0:
                db.delete(alloc)
                continue
        manual_by_item[alloc.receiving_item_id].append(alloc)
        alloc_colors = color_qty_pairs_by_color(alloc.color_breakdown, item_obj.unit, item_obj.unit_conversions)
        if alloc.voucher_line_id:
            manual_on_line[alloc.voucher_line_id] += alloc.quantity_pairs
            for color, pairs in alloc_colors.items():
                manual_line_colors[alloc.voucher_line_id][color] += pairs
        else:
            key = (alloc.voucher_id, item_canon)
            manual_on_voucher_code[key] += alloc.quantity_pairs
            for color, pairs in alloc_colors.items():
                manual_unlinked_colors[key][color] += pairs

    db.flush()

    if not opened_items or not vouchers:
        return

    # Sort opened receiving items chronologically (FIFO arrival order).
    opened_items.sort(
        key=lambda row: (
            row[1].received_on or row[2].received_on or date.min,
            row[2].created_at or datetime.min,
            row[2].receiving_no or "",
            row[1].package_no,
            row[0].created_at or datetime.min,
            row[0].id,
        )
    )

    # Index open voucher lines by canonical stock code.
    lines_by_code: dict[str, list[tuple[SupplierVoucher, SupplierVoucherLine]]] = defaultdict(list)
    line_remaining: dict[str, int] = {}
    line_ordered_colors: dict[str, dict[str, int]] = {}
    voucher_gates = _gate_set_for_vouchers(db, branch_id, vouchers)

    sorted_vouchers = sorted(
        vouchers,
        key=lambda v: (v.voucher_date or date.min, v.created_at or datetime.min, v.voucher_no or ""),
    )
    for v in sorted_vouchers:
        for line in v.lines:
            canon = _norm_code(line.stock_code, code_map)
            if not canon:
                continue
            if target_canon_codes is not None and canon not in target_canon_codes:
                continue
            max_need = max(0, (line.quantity_pairs or 0) - (line.lost_quantity_pairs or 0))
            unallocated_voucher_manual = manual_on_voucher_code.get((v.id, canon), 0)
            unlinked_used = min(unallocated_voucher_manual, max(0, max_need - manual_on_line.get(line.id, 0)))
            used_on_line = manual_on_line.get(line.id, 0) + unlinked_used
            if unallocated_voucher_manual > 0:
                manual_on_voucher_code[(v.id, canon)] = unallocated_voucher_manual - unlinked_used
            rem = max(0, max_need - used_on_line)
            line_remaining[line.id] = rem
            ordered_colors = color_qty_pairs_by_color(line.color_breakdown, line.unit, line.unit_conversions)
            used_colors = dict(manual_line_colors[line.id])
            # Legacy manual allocations without a line are consumed across matching lines.
            unlinked_colors = manual_unlinked_colors[(v.id, canon)]
            unlinked_take = max(0, used_on_line - manual_on_line[line.id])
            for color in sorted(unlinked_colors):
                amount = min(unlinked_take, unlinked_colors[color])
                if amount:
                    used_colors[color] = used_colors.get(color, 0) + amount
                    unlinked_colors[color] -= amount
                    unlinked_take -= amount
                if not unlinked_take:
                    break
            line_ordered_colors[line.id] = {
                color: max(0, pairs - used_colors.get(color, 0))
                for color, pairs in ordered_colors.items()
            }
            lines_by_code[canon].append((v, line))

    for item, pkg, rec, canon in opened_items:
        base_colors = color_qty_pairs_by_color(item.color_breakdown, item.unit, item.unit_conversions)
        manual_allocs = manual_by_item.get(item.id, [])
        manual_pairs = sum(a.quantity_pairs for a in manual_allocs)
        manual_colors: dict[str, int] = defaultdict(int)
        for a in manual_allocs:
            for c, p in color_qty_pairs_by_color(a.color_breakdown, item.unit, item.unit_conversions).items():
                manual_colors[c] += p
        rem_pairs, avail_colors = _subtract_colors(base_colors, manual_pairs, manual_colors)
        rem_pairs = min(rem_pairs, max(0, int(item.quantity_pairs or 0) - manual_pairs))
        if rem_pairs <= 0:
            continue

        # Automatic matching requires an explicitly known, identical gate.
        # Prefer a linked voucher, then try other eligible vouchers at this gate.
        explicit_vno = (rec.voucher_no or "").strip()
        target_id = voucher_by_no[explicit_vno].id if explicit_vno in voucher_by_no else None
        rec_gate = (rec.gate or "").strip().casefold()
        if not rec_gate:
            continue
        candidates = [
            (voucher, line) for voucher, line in lines_by_code.get(canon, [])
            if rec_gate in voucher_gates.get(voucher.id, set())
        ]
        if not candidates:
            continue

        rec_supplier_id = getattr(rec, "supplier_id", None)
        rec_supplier_name = (rec.supplier_name or "").strip().casefold()

        def _priority_key(pair: tuple[SupplierVoucher, SupplierVoucherLine]):
            v, l = pair
            sup_match = False
            if rec_supplier_id and v.supplier_id == rec_supplier_id:
                sup_match = True
            elif rec_supplier_name and (v.supplier_name or "").strip().casefold() == rec_supplier_name:
                sup_match = True
            return (
                0 if target_id and v.id == target_id else 1,
                0 if sup_match else 1,
                v.voucher_date or date.min,
                v.created_at or datetime.min,
                v.voucher_no or "",
                l.created_at or datetime.min,
                l.id,
            )

        for v, line in sorted(candidates, key=_priority_key):
            if rem_pairs <= 0:
                break
            cap = min(line_remaining.get(line.id, 0), rem_pairs)
            if cap <= 0:
                continue
            # Only the same still-owed colors can satisfy this voucher line.
            taken_colors: dict[str, int] = {}
            remaining_colors = line_ordered_colors[line.id]
            for color in sorted(avail_colors):
                take_color = min(avail_colors[color], remaining_colors.get(color, 0), cap)
                if take_color > 0:
                    taken_colors[color] = take_color
                    avail_colors[color] -= take_color
                    remaining_colors[color] -= take_color
                    cap -= take_color
                if cap == 0:
                    break
            take = sum(taken_colors.values())
            if not take:
                continue
            line_remaining[line.id] -= take
            cb = serialize_color_pairs(taken_colors, item.unit_conversions)
            db.add(
                ReceivingVoucherAllocation(
                    branch_id=rec.branch_id,
                    receiving_item_id=item.id,
                    voucher_id=v.id,
                    voucher_line_id=line.id,
                    stock_code=canon,
                    quantity_pairs=take,
                    color_breakdown=cb or item.color_breakdown,
                    is_manual=False,
                )
            )
            rem_pairs -= take


def eligible_allocation_voucher_ids(db: Session, branch_id: str | None, item_id: str) -> dict:
    """Return same-gate vouchers containing the received product for this item."""
    row = (db.query(ReceivingItem, ReceivingPackage, Receiving)
           .join(ReceivingPackage, ReceivingPackage.id == ReceivingItem.package_id)
           .join(Receiving, Receiving.id == ReceivingPackage.receiving_id)
           .filter(ReceivingItem.id == item_id).first())
    if row is None or (branch_id is not None and row[2].branch_id != branch_id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Receiving item not found")
    item, _, receiving = row
    gate = (receiving.gate or "").strip().casefold()
    if not gate:
        return {"voucher_ids": []}
    vouchers = (db.query(SupplierVoucher).options(selectinload(SupplierVoucher.lines))
                .filter(SupplierVoucher.branch_id == receiving.branch_id).all())
    gates = _gate_set_for_vouchers(db, receiving.branch_id, vouchers)
    code_map = stock_code_identity_map(db)
    canon = _norm_code(item.stock_code, code_map)
    return {"voucher_ids": [v.id for v in vouchers if gate in gates.get(v.id, set())
            and any(_norm_code(line.stock_code, code_map) == canon for line in v.lines)]}


def _require_same_receiving_gate(db: Session, receiving: Receiving, voucher: SupplierVoucher) -> None:
    gate = (receiving.gate or "").strip().casefold()
    gates = _gate_set_for_vouchers(db, receiving.branch_id, [voucher]).get(voucher.id, set())
    if not gate or gate not in gates:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "The target voucher must have the same receiving gate.")


def correct_receiving_allocation(
    db: Session, branch_id: str | None, item_id: str, source_allocation_id: str | None,
    target_voucher_id: str, colors: dict[str, int], reason: str, operator_id: str | None,
) -> dict:
    """Move selected colors from one allocation or the unallocated remainder, preserving other allocations."""
    row = (db.query(ReceivingItem, ReceivingPackage, Receiving)
           .join(ReceivingPackage, ReceivingPackage.id == ReceivingItem.package_id)
           .join(Receiving, Receiving.id == ReceivingPackage.receiving_id)
           .filter(ReceivingItem.id == item_id).with_for_update().first())
    if row is None or (branch_id is not None and row[2].branch_id != branch_id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Receiving item not found")
    item, pkg, receiving = row
    if not pkg.opened:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Package must be opened")
    reason = reason.strip()
    selected = {c.strip().lower(): p for c, p in colors.items() if c.strip() and p > 0}
    if not reason or not selected or len(selected) != len(colors):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Enter a reason and positive quantities for distinct colors")
    code_map = stock_code_identity_map(db)
    canon = _norm_code(item.stock_code, code_map)
    voucher = (db.query(SupplierVoucher).options(selectinload(SupplierVoucher.lines))
               .filter(SupplierVoucher.id == target_voucher_id).first())
    if voucher is None or voucher.branch_id != receiving.branch_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Target voucher not found")
    _require_same_receiving_gate(db, receiving, voucher)
    line = next((line for line in voucher.lines if _norm_code(line.stock_code, code_map) == canon), None)
    if line is None:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Target voucher does not contain this product")
    allocs = db.query(ReceivingVoucherAllocation).filter_by(receiving_item_id=item.id).all()
    source = next((a for a in allocs if a.id == source_allocation_id), None) if source_allocation_id else None
    if source_allocation_id and source is None:
        raise HTTPException(status.HTTP_409_CONFLICT, "Allocation changed; refresh and try again")
    if source and source.voucher_id == voucher.id:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Choose a different voucher")
    item_colors = color_qty_pairs_by_color(item.color_breakdown, item.unit, item.unit_conversions)
    if source:
        available = color_qty_pairs_by_color(source.color_breakdown, item.unit, item.unit_conversions)
        if sum(available.values()) != source.quantity_pairs:
            raise HTTPException(status.HTTP_409_CONFLICT, "Source colors are incomplete; correct the receiving first")
    else:
        available = dict(item_colors)
        for allocation in allocs:
            ac = color_qty_pairs_by_color(allocation.color_breakdown, item.unit, item.unit_conversions)
            if sum(ac.values()) != allocation.quantity_pairs:
                raise HTTPException(status.HTTP_409_CONFLICT, "Allocation colors are incomplete; correct the receiving first")
            for color, qty in ac.items():
                available[color] = available.get(color, 0) - qty
    if any(qty > available.get(color, 0) for color, qty in selected.items()):
        raise HTTPException(status.HTTP_409_CONFLICT, "Selected quantities exceed the available colors")
    # Freeze the item's existing allocations so the automatic reconciler cannot move unrelated portions.
    for allocation in allocs:
        allocation.is_manual = True
    source_voucher_id = source.voucher_id if source else None
    if source:
        remainder = {color: qty - selected.get(color, 0) for color, qty in available.items()}
        source.quantity_pairs -= sum(selected.values())
        source.color_breakdown = serialize_color_pairs(remainder, item.unit_conversions)
        if source.quantity_pairs == 0:
            db.delete(source)
    db.add(ReceivingVoucherAllocation(
        branch_id=receiving.branch_id, receiving_item_id=item.id, voucher_id=voucher.id,
        voucher_line_id=line.id, stock_code=canon, quantity_pairs=sum(selected.values()),
        color_breakdown=serialize_color_pairs(selected, item.unit_conversions), is_manual=True,
    ))
    db.flush()
    reconcile_receiving_allocations(db, receiving.branch_id, {canon})
    record_audit_log(db, branch_id=receiving.branch_id, entity_type="receiving", entity_id=receiving.id,
        action="correct_allocation", operator_id=operator_id, summary=f"Corrected allocation of {item.stock_code} to {voucher.voucher_no}",
        payload={"receiving_item_id": item.id, "source_voucher_id": source_voucher_id,
                 "target_voucher_id": voucher.id, "colors_pairs": selected, "reason": reason})
    db.commit()
    return {"ok": True}


def set_manual_allocation(
    db: Session,
    branch_id: str | None,
    receiving_item_id: str,
    target_voucher_id: str | None,
    quantity_pairs: int | None = None,
    operator_id: str | None = None,
) -> dict:
    """Assign a ReceivingItem manually to a specific SupplierVoucher, or clear to reset Auto-FIFO."""
    row = (
        db.query(ReceivingItem, ReceivingPackage, Receiving)
        .join(ReceivingPackage, ReceivingPackage.id == ReceivingItem.package_id)
        .join(Receiving, Receiving.id == ReceivingPackage.receiving_id)
        .filter(ReceivingItem.id == receiving_item_id)
        .first()
    )
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Receiving item not found")
    item, pkg, receiving = row
    if branch_id is not None and receiving.branch_id != branch_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Receiving item not found")
    if not pkg.opened or (item.quantity_pairs or 0) <= 0:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "Only items inside an opened package with positive quantity can be reassigned.",
        )

    code_map = stock_code_identity_map(db)
    canon = _norm_code(item.stock_code, code_map)

    voucher = None
    if target_voucher_id is not None:
        voucher = (db.query(SupplierVoucher).options(selectinload(SupplierVoucher.lines))
                   .filter(SupplierVoucher.id == target_voucher_id).first())
        if voucher is None or voucher.branch_id != receiving.branch_id:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Target supplier voucher not found")
        _require_same_receiving_gate(db, receiving, voucher)

    # Clear existing allocations only after the target has been validated.
    (db.query(ReceivingVoucherAllocation)
       .filter(ReceivingVoucherAllocation.receiving_item_id == item.id)
       .delete(synchronize_session=False))
    db.flush()

    assigned_voucher_no: str | None = None
    if voucher is not None:
        matched_line = next(
            (l for l in voucher.lines if _norm_code(l.stock_code, code_map) == canon),
            None,
        )
        qty = (
            item.quantity_pairs
            if quantity_pairs is None
            else min(max(1, quantity_pairs), item.quantity_pairs)
        )
        base_colors = color_qty_pairs_by_color(item.color_breakdown, item.unit, item.unit_conversions)
        pref_colors = (
            color_qty_pairs_by_color(matched_line.color_breakdown, matched_line.unit, matched_line.unit_conversions)
            if matched_line is not None
            else None
        )
        if qty == item.quantity_pairs:
            cb = item.color_breakdown
        else:
            _, cb = _take_colors_for_allocation(dict(base_colors), qty, pref_colors, item.unit_conversions)

        db.add(
            ReceivingVoucherAllocation(
                branch_id=receiving.branch_id,
                receiving_item_id=item.id,
                voucher_id=voucher.id,
                voucher_line_id=matched_line.id if matched_line is not None else None,
                stock_code=canon,
                quantity_pairs=qty,
                color_breakdown=cb or item.color_breakdown,
                is_manual=True,
            )
        )
        assigned_voucher_no = voucher.voucher_no

    db.flush()
    reconcile_receiving_allocations(db, receiving.branch_id, {canon})
    record_audit_log(
        db,
        branch_id=receiving.branch_id,
        entity_type="receiving",
        entity_id=receiving.id,
        action="reassign_voucher",
        operator_id=operator_id,
        summary=(
            f"Assigned {item.stock_code} on {receiving.receiving_no} to {assigned_voucher_no}"
            if assigned_voucher_no
            else f"Reset {item.stock_code} on {receiving.receiving_no} to Auto-FIFO"
        ),
        payload={
            "receiving_item_id": item.id,
            "stock_code": item.stock_code,
            "target_voucher_id": target_voucher_id,
            "quantity_pairs": quantity_pairs,
        },
    )
    db.commit()
    return {"ok": True, "receiving_item_id": item.id, "voucher_id": target_voucher_id}


def list_gates_summary(db: Session, branch_id: str | None) -> dict:
    """Return Gate directory summary rows plus aggregated All Gates totals."""
    rec_q = db.query(Receiving).options(
        selectinload(Receiving.packages).selectinload(ReceivingPackage.items)
    )
    if branch_id is not None:
        rec_q = rec_q.filter(Receiving.branch_id == branch_id)
    receivings = rec_q.all()

    tr_q = db.query(StockTransfer).options(selectinload(StockTransfer.lines))
    if branch_id is not None:
        tr_q = tr_q.filter(StockTransfer.branch_id == branch_id)
    transfers = tr_q.all()

    gate_display: dict[str, str] = {}
    receiving_count_by_gate: dict[str, int] = defaultdict(int)
    package_count_by_gate: dict[str, int] = defaultdict(int)
    opened_pkg_by_gate: dict[str, int] = defaultdict(int)
    total_pairs_by_gate: dict[str, int] = defaultdict(int)
    last_date_by_gate: dict[str, date] = {}
    moved_out_by_gate: dict[str, int] = defaultdict(int)

    for rec in receivings:
        g_raw = (rec.gate or "").strip()
        if not g_raw:
            continue
        g_key = g_raw.casefold()
        gate_display.setdefault(g_key, g_raw)
        receiving_count_by_gate[g_key] += 1
        last_date_by_gate[g_key] = max(last_date_by_gate.get(g_key, date.min), rec.received_on)
        for pkg in rec.packages:
            package_count_by_gate[g_key] += 1
            if pkg.received_on:
                last_date_by_gate[g_key] = max(last_date_by_gate[g_key], pkg.received_on)
            if pkg.opened:
                opened_pkg_by_gate[g_key] += 1
                total_pairs_by_gate[g_key] += sum(max(0, it.quantity_pairs or 0) for it in pkg.items)

    for tr in transfers:
        if tr.voucher_id is None and getattr(tr, "source_kind", "warehouse") != "gate":
            continue
        g_key = (tr.from_location or "").strip().casefold()
        if g_key in gate_display:
            moved_out_by_gate[g_key] += sum(max(0, l.quantity_pairs or 0) for l in tr.lines)

    gates_out = []
    for g_key, display in gate_display.items():
        counted = total_pairs_by_gate[g_key]
        waiting = max(0, counted - moved_out_by_gate.get(g_key, 0))
        last_dt = last_date_by_gate.get(g_key)
        gates_out.append({
            "gate": display,
            "receiving_count": receiving_count_by_gate[g_key],
            "package_count": package_count_by_gate[g_key],
            "opened_package_count": opened_pkg_by_gate[g_key],
            "total_pairs": counted,
            "waiting_pairs": waiting,
            "last_received_on": last_dt.isoformat() if last_dt and last_dt != date.min else None,
        })

    gates_out.sort(
        key=lambda entry: (
            entry["last_received_on"] or "",
            entry["total_pairs"],
            entry["gate"].casefold(),
        ),
        reverse=True,
    )

    return {
        "all_gates": {
            "gate_count": len(gates_out),
            "receiving_count": sum(g["receiving_count"] for g in gates_out),
            "package_count": sum(g["package_count"] for g in gates_out),
            "opened_package_count": sum(g["opened_package_count"] for g in gates_out),
            "total_pairs": sum(g["total_pairs"] for g in gates_out),
            "waiting_pairs": sum(g["waiting_pairs"] for g in gates_out),
        },
        "gates": gates_out,
    }


def _gate_warehouse_distribution(
    db: Session,
    branch_id: str | None,
) -> dict[tuple[str, str], list[dict]]:
    """Aggregate transferred quantities by (from_gate_lower, canonical_stock_code) -> [{location, quantity_pairs, moved_on}]."""
    code_map = stock_code_identity_map(db)
    tr_q = db.query(StockTransfer).options(selectinload(StockTransfer.lines))
    if branch_id is not None:
        tr_q = tr_q.filter(StockTransfer.branch_id == branch_id)
    by_gate_code_dest: dict[tuple[str, str, str], dict] = {}
    for tr in tr_q.all():
        if tr.voucher_id is None and getattr(tr, "source_kind", "warehouse") != "gate":
            continue
        g_key = (tr.from_location or "").strip().casefold()
        dest = (tr.to_location or "").strip()
        if not g_key or not dest:
            continue
        for line in tr.lines:
            canon = _norm_code(line.stock_code, code_map)
            pairs = line.counted_quantity_pairs if line.counted_quantity_pairs is not None else line.quantity_pairs
            if (pairs or 0) <= 0:
                continue
            slot = by_gate_code_dest.setdefault(
                (g_key, canon, dest.casefold()),
                {"location": dest, "quantity_pairs": 0, "moved_on": tr.moved_on},
            )
            slot["quantity_pairs"] += int(pairs)
            if tr.moved_on and (slot["moved_on"] is None or tr.moved_on > slot["moved_on"]):
                slot["moved_on"] = tr.moved_on
    grouped: dict[tuple[str, str], list[dict]] = defaultdict(list)
    for (g_key, canon, _), slot in by_gate_code_dest.items():
        grouped[(g_key, canon)].append({
            "location": slot["location"],
            "quantity_pairs": slot["quantity_pairs"],
            "moved_on": slot["moved_on"].isoformat() if slot["moved_on"] else None,
        })
    return grouped


def list_receiving_product_summary(
    db: Session,
    branch_id: str | None,
    *,
    gate: str | None = None,
    date_from: date | None = None,
    date_to: date | None = None,
    search: str = "",
) -> list[dict]:
    """Read-only Product List view aggregating opened ReceivingItems by stock code."""
    code_map = stock_code_identity_map(db)
    gate_filter = (gate or "").strip().casefold() or None
    needle = (search or "").strip().casefold()

    rec_q = db.query(Receiving).options(
        selectinload(Receiving.packages).selectinload(ReceivingPackage.items)
    )
    if branch_id is not None:
        rec_q = rec_q.filter(Receiving.branch_id == branch_id)
    receivings = rec_q.all()

    filtered_items: list[tuple[ReceivingItem, ReceivingPackage, Receiving, str, date]] = []
    for rec in receivings:
        if gate_filter and (rec.gate or "").strip().casefold() != gate_filter:
            continue
        for pkg in rec.packages:
            if not pkg.opened:
                continue
            eff_date = pkg.received_on or rec.received_on
            if date_from and eff_date < date_from:
                continue
            if date_to and eff_date > date_to:
                continue
            for item in pkg.items:
                canon = _norm_code(item.stock_code, code_map)
                if not canon or (item.quantity_pairs or 0) <= 0:
                    continue
                filtered_items.append((item, pkg, rec, canon, eff_date))

    if not filtered_items:
        return []

    item_ids = [row[0].id for row in filtered_items]
    allocs = (
        db.query(ReceivingVoucherAllocation, SupplierVoucher, SupplierVoucherLine)
        .join(SupplierVoucher, SupplierVoucher.id == ReceivingVoucherAllocation.voucher_id)
        .outerjoin(SupplierVoucherLine, SupplierVoucherLine.id == ReceivingVoucherAllocation.voucher_line_id)
        .filter(ReceivingVoucherAllocation.receiving_item_id.in_(item_ids))
        .all()
    )
    allocs_by_item: dict[str, list[dict]] = defaultdict(list)
    for alloc, voucher, vline in allocs:
        allocs_by_item[alloc.receiving_item_id].append({
            "allocation_id": alloc.id,
            "voucher_id": voucher.id,
            "voucher_no": voucher.voucher_no,
            "voucher_line_id": alloc.voucher_line_id,
            "supplier_name": voucher.supplier_name,
            "customer_name": (vline.customer_name or "").strip() if vline else "",
            "quantity_pairs": alloc.quantity_pairs,
            "color_breakdown": alloc.color_breakdown,
            "is_manual": bool(alloc.is_manual),
        })

    wh_dist = _gate_warehouse_distribution(db, branch_id)

    # Also compute total gate-level counted pairs (across all dates for selected gates) to apportion waiting vs warehouse cleanly.
    total_at_gate_code: dict[tuple[str, str], int] = defaultdict(int)
    for rec in receivings:
        g_key = (rec.gate or "").strip().casefold()
        for pkg in rec.packages:
            if not pkg.opened:
                continue
            for item in pkg.items:
                canon = _norm_code(item.stock_code, code_map)
                if canon and (item.quantity_pairs or 0) > 0:
                    total_at_gate_code[(g_key, canon)] += item.quantity_pairs

    by_code: dict[str, dict] = {}
    for item, pkg, rec, canon, eff_date in filtered_items:
        bucket = by_code.setdefault(
            canon,
            {
                "stock_code": canon,
                "description": item.description,
                "product_group": stored_inventory_group(item),
                "inventory_groups": stored_inventory_groups(item),
                "unit": item.unit.value,
                "unit_conversions": item.unit_conversions,
                "total_received_pairs": 0,
                "colors": defaultdict(int),
                "matched_vouchers_map": {},
                "matched_pairs": 0,
                "gates": set(),
                "sources": [],
            },
        )
        if item.description and not bucket["description"]:
            bucket["description"] = item.description
        bucket["total_received_pairs"] += item.quantity_pairs
        bucket["gates"].add((rec.gate or "").strip())
        for c, p in color_qty_pairs_by_color(item.color_breakdown, item.unit, item.unit_conversions).items():
            bucket["colors"][c] += p

        item_allocs = allocs_by_item.get(item.id, [])
        item_matched = sum(a["quantity_pairs"] for a in item_allocs)
        bucket["matched_pairs"] += min(item.quantity_pairs, item_matched)
        for a in item_allocs:
            v_slot = bucket["matched_vouchers_map"].setdefault(
                a["voucher_id"],
                {
                    "voucher_id": a["voucher_id"],
                    "voucher_no": a["voucher_no"],
                    "supplier_name": a["supplier_name"],
                    "quantity_pairs": 0,
                    "is_manual": False,
                },
            )
            v_slot["quantity_pairs"] += a["quantity_pairs"]
            if a["is_manual"]:
                v_slot["is_manual"] = True

        bucket["sources"].append({
            "receiving_id": rec.id,
            "receiving_no": rec.receiving_no,
            "package_id": pkg.id,
            "package_no": pkg.package_no,
            "item_id": item.id,
            "gate": rec.gate,
            "received_on": eff_date.isoformat(),
            "supplier_name": rec.supplier_name or "",
            "voucher_no": rec.voucher_no,
            "quantity_pairs": item.quantity_pairs,
            "color_breakdown": item.color_breakdown,
            "unit": item.unit.value,
            "unit_conversions": item.unit_conversions,
            "allocations": item_allocs,
            "unmatched_pairs": max(0, item.quantity_pairs - item_matched),
        })

    rows = []
    for canon, bucket in sorted(by_code.items()):
        warehouses_map: dict[str, dict] = {}
        in_wh_pairs = 0
        for gate_name in bucket["gates"]:
            g_key = gate_name.casefold()
            for wh in wh_dist.get((g_key, canon), []):
                in_wh_pairs += wh["quantity_pairs"]
                w_slot = warehouses_map.setdefault(
                    wh["location"].casefold(),
                    {"location": wh["location"], "quantity_pairs": 0},
                )
                w_slot["quantity_pairs"] += wh["quantity_pairs"]

        # Cap warehouse pairs shown on filtered slice to total_received_pairs when date filtering narrows scope,
        # while still reporting overall waiting when full date range is viewed.
        gate_total_unfiltered = sum(total_at_gate_code[(g.casefold(), canon)] for g in bucket["gates"])
        in_warehouse_capped = min(bucket["total_received_pairs"], in_wh_pairs)
        waiting_at_gate = max(
            0,
            bucket["total_received_pairs"] - in_warehouse_capped
            if (date_from or date_to)
            else gate_total_unfiltered - in_wh_pairs,
        )

        matched_vouchers = sorted(
            bucket["matched_vouchers_map"].values(),
            key=lambda entry: entry["voucher_no"],
        )
        color_breakdown = serialize_color_pairs(bucket["colors"], bucket["unit_conversions"])

        if needle:
            haystack = " ".join([
                canon,
                bucket["description"] or "",
                " ".join(v["voucher_no"] + " " + v["supplier_name"] for v in matched_vouchers),
                " ".join(s["receiving_no"] + " " + s["gate"] + " " + s["supplier_name"] for s in bucket["sources"]),
            ]).casefold()
            if needle not in haystack:
                continue

        rows.append({
            "stock_code": canon,
            "description": bucket["description"],
            "product_group": bucket["product_group"],
            "inventory_groups": bucket["inventory_groups"],
            "unit": bucket["unit"],
            "unit_conversions": bucket["unit_conversions"],
            "total_received_pairs": bucket["total_received_pairs"],
            "color_breakdown": color_breakdown,
            "matched_vouchers": matched_vouchers,
            "unmatched_pairs": max(0, bucket["total_received_pairs"] - bucket["matched_pairs"]),
            "in_warehouse_pairs": in_warehouse_capped,
            "waiting_at_gate_pairs": waiting_at_gate,
            "warehouses": sorted(warehouses_map.values(), key=lambda w: w["location"].casefold()),
            "gates": sorted(bucket["gates"]),
            "sources": sorted(
                bucket["sources"],
                key=lambda s: (s["received_on"], s["receiving_no"], s["package_no"]),
                reverse=True,
            ),
        })

    return rows


def attribute_voucher_gate_warehouses(
    db: Session,
    voucher: SupplierVoucher,
    code_map: dict[str, str] | None = None,
) -> tuple[dict[tuple[str, str], list[dict]], dict[str, list[dict]]]:
    """Return how much of `voucher`'s received stock at each (gate_lower, stock_code) has moved
    to each warehouse, handling both voucher-tagged StockTransfers and Gate-level (voucher_id=NULL)
    StockTransfers deterministically via FIFO.
    """
    resolved_map = code_map if code_map is not None else stock_code_identity_map(db)
    branch_id = voucher.branch_id

    # 1. Counted pairs per (voucher_id, gate_lower, canon_code) across the branch (for FIFO split of gate transfers).
    alloc_rows = (
        db.query(ReceivingVoucherAllocation, ReceivingItem, ReceivingPackage, Receiving, SupplierVoucher)
        .join(ReceivingItem, ReceivingItem.id == ReceivingVoucherAllocation.receiving_item_id)
        .join(ReceivingPackage, ReceivingPackage.id == ReceivingItem.package_id)
        .join(Receiving, Receiving.id == ReceivingPackage.receiving_id)
        .join(SupplierVoucher, SupplierVoucher.id == ReceivingVoucherAllocation.voucher_id)
        .filter(ReceivingPackage.opened.is_(True))
    )
    if branch_id is not None:
        alloc_rows = alloc_rows.filter(ReceivingVoucherAllocation.branch_id == branch_id)

    voucher_code_gate_pairs: dict[tuple[str, str, str], int] = defaultdict(int)
    first_seen_order: dict[tuple[str, str, str], tuple] = {}
    gate_display: dict[str, str] = {}

    for alloc, item, pkg, rec, v in alloc_rows.all():
        g_raw = (rec.gate or "").strip()
        if not g_raw or (alloc.quantity_pairs or 0) <= 0:
            continue
        g_key = g_raw.casefold()
        gate_display.setdefault(g_key, g_raw)
        canon = _norm_code(alloc.stock_code, resolved_map)
        k = (v.id, g_key, canon)
        voucher_code_gate_pairs[k] += int(alloc.quantity_pairs)
        rec_sup_id = getattr(rec, "supplier_id", None)
        rec_sup_name = (rec.supplier_name or "").strip().casefold()
        sup_match = bool(
            (rec_sup_id and v.supplier_id == rec_sup_id)
            or (rec_sup_name and (v.supplier_name or "").strip().casefold() == rec_sup_name)
        )
        gate_match = bool((v.receiving_gate or "").strip().casefold() == g_key)
        seen_tuple = (
            pkg.received_on or rec.received_on or date.min,
            0 if sup_match else 1,
            0 if gate_match else 1,
            v.voucher_date or date.min,
            v.voucher_no or "",
        )
        if k not in first_seen_order or seen_tuple < first_seen_order[k]:
            first_seen_order[k] = seen_tuple

    # 2. Load transfers in the branch.
    tr_q = db.query(StockTransfer).options(selectinload(StockTransfer.lines))
    if branch_id is not None:
        tr_q = tr_q.filter(StockTransfer.branch_id == branch_id)
    transfers = tr_q.order_by(StockTransfer.moved_on.asc(), StockTransfer.created_at.asc(), StockTransfer.id.asc()).all()

    # Remaining stock waiting at (voucher_id, gate_key, canon) that can still be consumed by transfers.
    remaining_v_pool = dict(voucher_code_gate_pairs)
    by_gate_code_wh: dict[tuple[str, str, str], dict] = {}
    by_gate_wh: dict[tuple[str, str], dict] = {}

    def _record_move(g_key: str, canon: str, dest: str, moved_on: date | None, pairs: int) -> None:
        if pairs <= 0:
            return
        slot = by_gate_code_wh.setdefault(
            (g_key, canon, dest.casefold()),
            {"location": dest, "quantity_pairs": 0, "moved_on": moved_on},
        )
        slot["quantity_pairs"] += pairs
        if moved_on and (slot["moved_on"] is None or moved_on > slot["moved_on"]):
            slot["moved_on"] = moved_on

        g_slot = by_gate_wh.setdefault(
            (g_key, dest.casefold()),
            {"location": dest, "quantity_pairs": 0, "moved_on": moved_on},
        )
        g_slot["quantity_pairs"] += pairs
        if moved_on and (g_slot["moved_on"] is None or moved_on > g_slot["moved_on"]):
            g_slot["moved_on"] = moved_on

    # Pass A: explicit voucher-tagged transfers reserve pool from their voucher first.
    for tr in transfers:
        if tr.voucher_id is None:
            continue
        g_key = (tr.from_location or "").strip().casefold()
        dest = (tr.to_location or "").strip()
        if not g_key or not dest:
            continue
        for line in tr.lines:
            canon = _norm_code(line.stock_code, resolved_map)
            pairs = int(line.counted_quantity_pairs if line.counted_quantity_pairs is not None else line.quantity_pairs or 0)
            if pairs <= 0:
                continue
            pool_key = (tr.voucher_id, g_key, canon)
            remaining_v_pool[pool_key] = max(0, remaining_v_pool.get(pool_key, 0) - pairs)
            if tr.voucher_id == voucher.id:
                _record_move(g_key, canon, dest, tr.moved_on, pairs)

    # Pass B: gate-level transfers (voucher_id IS NULL, source_kind=='gate') consume remaining counted stock at (gate, code) FIFO across vouchers.
    vouchers_by_gate_code: dict[tuple[str, str], list[str]] = defaultdict(list)
    for (v_id, g_key, canon) in voucher_code_gate_pairs:
        vouchers_by_gate_code[(g_key, canon)].append(v_id)
    for key, v_ids in vouchers_by_gate_code.items():
        v_ids.sort(key=lambda vid: first_seen_order[(vid, key[0], key[1])])

    for tr in transfers:
        if tr.voucher_id is not None or getattr(tr, "source_kind", "warehouse") != "gate":
            continue
        g_key = (tr.from_location or "").strip().casefold()
        dest = (tr.to_location or "").strip()
        if not g_key or not dest:
            continue
        for line in tr.lines:
            canon = _norm_code(line.stock_code, resolved_map)
            rem = int(line.counted_quantity_pairs if line.counted_quantity_pairs is not None else line.quantity_pairs or 0)
            for v_id in vouchers_by_gate_code.get((g_key, canon), []):
                if rem <= 0:
                    break
                avail = remaining_v_pool.get((v_id, g_key, canon), 0)
                if avail <= 0:
                    continue
                take = min(avail, rem)
                remaining_v_pool[(v_id, g_key, canon)] = avail - take
                rem -= take
                if v_id == voucher.id:
                    _record_move(g_key, canon, dest, tr.moved_on, take)

    gate_code_result: dict[tuple[str, str], list[dict]] = defaultdict(list)
    for (g_key, canon, _), slot in by_gate_code_wh.items():
        gate_code_result[(g_key, canon)].append({
            "location": slot["location"],
            "quantity_pairs": slot["quantity_pairs"],
            "moved_on": slot["moved_on"].isoformat() if slot["moved_on"] else None,
        })

    gate_result: dict[str, list[dict]] = defaultdict(list)
    for (g_key, _), slot in by_gate_wh.items():
        gate_result[g_key].append({
            "location": slot["location"],
            "quantity_pairs": slot["quantity_pairs"],
            "moved_on": slot["moved_on"].isoformat() if slot["moved_on"] else None,
        })

    return gate_code_result, gate_result


def voucher_receiving_summary_detail(db: Session, voucher_id: str, branch_id: str | None) -> dict:
    """Product-level (package-free) Receiving comparison & Gate/Warehouse breakdown for one Voucher."""
    voucher = (
        db.query(SupplierVoucher)
        .options(selectinload(SupplierVoucher.lines))
        .filter(SupplierVoucher.id == voucher_id)
        .first()
    )
    if voucher is None or (branch_id is not None and voucher.branch_id != branch_id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Supplier voucher not found")

    code_map = stock_code_identity_map(db)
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

    gate_code_wh, gate_wh = attribute_voucher_gate_warehouses(db, voucher, code_map=code_map)

    # Group allocations by voucher_line_id first, fallback by canonical stock_code if line_id is None.
    allocs_by_line: dict[str, list[tuple[ReceivingVoucherAllocation, ReceivingItem, ReceivingPackage, Receiving]]] = defaultdict(list)
    allocs_by_unlinked_code: dict[str, list[tuple[ReceivingVoucherAllocation, ReceivingItem, ReceivingPackage, Receiving]]] = defaultdict(list)
    line_ids = {l.id for l in voucher.lines}
    line_by_code = {_norm_code(l.stock_code, code_map): l for l in voucher.lines}

    gate_totals: dict[str, dict] = {}
    for row in alloc_rows:
        alloc, item, pkg, rec = row
        g_raw = (rec.gate or "").strip()
        g_key = g_raw.casefold()
        if g_raw:
            gt = gate_totals.setdefault(g_key, {"gate": g_raw, "received_pairs": 0})
            gt["received_pairs"] += int(alloc.quantity_pairs or 0)

        if alloc.voucher_line_id and alloc.voucher_line_id in line_ids:
            allocs_by_line[alloc.voucher_line_id].append(row)
        else:
            canon = _norm_code(alloc.stock_code, code_map)
            matched_line = line_by_code.get(canon)
            if matched_line is not None:
                allocs_by_line[matched_line.id].append(row)
            else:
                allocs_by_unlinked_code[canon].append(row)

    def _build_sources_and_locs(rows_list, canon: str, unit_conversions: dict[str, int]):
        received_pairs = 0
        colors: dict[str, int] = defaultdict(int)
        gates_map: dict[str, dict] = {}
        wh_map: dict[str, dict] = {}
        sources = []
        for alloc, item, pkg, rec in rows_list:
            pairs = int(alloc.quantity_pairs or 0)
            received_pairs += pairs
            eff_date = pkg.received_on or rec.received_on
            cb_text = alloc.color_breakdown or item.color_breakdown
            for c, p in color_qty_pairs_by_color(cb_text, item.unit, item.unit_conversions).items():
                colors[c] += p
            g_raw = (rec.gate or "").strip()
            if g_raw:
                gs = gates_map.setdefault(g_raw.casefold(), {"gate": g_raw, "received_pairs": 0})
                gs["received_pairs"] += pairs
            sources.append({
                "allocation_id": alloc.id,
                "receiving_id": rec.id,
                "receiving_no": rec.receiving_no,
                "package_id": pkg.id,
                "package_no": pkg.package_no,
                "item_id": item.id,
                "gate": rec.gate,
                "received_on": eff_date.isoformat(),
                "supplier_name": rec.supplier_name or "",
                "quantity_pairs": pairs,
                "item_total_pairs": item.quantity_pairs,
                "color_breakdown": cb_text,
                "unit": item.unit.value,
                "unit_conversions": item.unit_conversions,
                "is_manual": bool(alloc.is_manual),
            })

        gates_list = []
        for g_key, gs in sorted(gates_map.items(), key=lambda x: x[1]["gate"].casefold()):
            moved_for_code = 0
            for wh in gate_code_wh.get((g_key, canon), []):
                moved_for_code += wh["quantity_pairs"]
                w_slot = wh_map.setdefault(
                    wh["location"].casefold(),
                    {"location": wh["location"], "quantity_pairs": 0},
                )
                w_slot["quantity_pairs"] += wh["quantity_pairs"]
            gates_list.append({
                "gate": gs["gate"],
                "received_pairs": gs["received_pairs"],
                "waiting_pairs": max(0, gs["received_pairs"] - moved_for_code),
            })

        return {
            "received_pairs": received_pairs,
            "received_color_breakdown": serialize_color_pairs(colors, unit_conversions),
            "gates": gates_list,
            "warehouses": sorted(wh_map.values(), key=lambda w: w["location"].casefold()),
            "sources": sorted(
                sources,
                key=lambda s: (s["received_on"], s["receiving_no"], s["package_no"]),
                reverse=True,
            ),
        }

    lines_out = []
    total_ordered = 0
    total_received = 0
    total_lost = 0
    total_in_warehouse = 0

    for line in voucher.lines:
        canon = _norm_code(line.stock_code, code_map)
        built = _build_sources_and_locs(allocs_by_line.get(line.id, []), canon, line.unit_conversions)
        ordered = int(line.quantity_pairs or 0)
        lost = int(line.lost_quantity_pairs or 0)
        rec_p = built["received_pairs"]
        total_ordered += ordered
        total_received += rec_p
        total_lost += lost
        lines_out.append({
            "voucher_line_id": line.id,
            "stock_code": line.stock_code,
            "display_stock_code": line.display_stock_code or line.stock_code,
            "description": line.description,
            "product_group": stored_inventory_group(line),
            "unit": line.unit.value,
            "unit_conversions": line.unit_conversions,
            "ordered_pairs": ordered,
            "ordered_color_breakdown": line.color_breakdown,
            "lost_pairs": lost,
            "remaining_pairs": max(0, ordered - rec_p - lost),
            "extra_pairs": max(0, rec_p + lost - ordered),
            **built,
        })

    extra_items = []
    for canon, rows_list in sorted(allocs_by_unlinked_code.items()):
        first_item = rows_list[0][1]
        built = _build_sources_and_locs(rows_list, canon, first_item.unit_conversions)
        total_received += built["received_pairs"]
        extra_items.append({
            "stock_code": canon,
            "description": first_item.description,
            "product_group": stored_inventory_group(first_item),
            "unit": first_item.unit.value,
            "unit_conversions": first_item.unit_conversions,
            **built,
        })

    by_gate = []
    for g_key, gt in sorted(gate_totals.items(), key=lambda x: x[1]["gate"].casefold()):
        whs = sorted(gate_wh.get(g_key, []), key=lambda w: w["location"].casefold())
        in_wh = sum(w["quantity_pairs"] for w in whs)
        total_in_warehouse += in_wh
        by_gate.append({
            "gate": gt["gate"],
            "received_pairs": gt["received_pairs"],
            "in_warehouse_pairs": in_wh,
            "waiting_pairs": max(0, gt["received_pairs"] - in_wh),
            "warehouses": whs,
        })

    return {
        "voucher_id": voucher.id,
        "voucher_no": voucher.voucher_no,
        "total_ordered_pairs": total_ordered,
        "total_received_pairs": total_received,
        "total_lost_pairs": total_lost,
        "total_remaining_pairs": max(0, total_ordered - total_received - total_lost),
        "total_in_warehouse_pairs": total_in_warehouse,
        "lines": lines_out,
        "extra_items": extra_items,
        "by_gate": by_gate,
    }


def list_pending_voucher_needs(
    db: Session,
    branch_id: str | None,
    gate: str | None = None,
) -> dict:
    """Return un-received quantities across open SupplierVouchers, both total and per product,
    so Standalone Receiving can show overall pending counts and remaining qty per product dropdown."""
    code_map = stock_code_identity_map(db)
    gate_filter = (gate or "").strip().casefold() or None

    v_q = db.query(SupplierVoucher).options(selectinload(SupplierVoucher.lines))
    if branch_id is not None:
        v_q = v_q.filter(SupplierVoucher.branch_id == branch_id)
    vouchers = v_q.all()
    if not vouchers:
        return {
            "product_count": 0,
            "total_remaining_pairs": 0,
            "gate_product_count": 0,
            "gate_total_remaining_pairs": 0,
            "products": [],
        }

    alloc_q = db.query(ReceivingVoucherAllocation)
    if branch_id is not None:
        alloc_q = alloc_q.filter(ReceivingVoucherAllocation.branch_id == branch_id)
    allocs = alloc_q.all()

    allocated_by_line: dict[str, int] = defaultdict(int)
    alloc_colors_by_line: dict[str, dict[str, int]] = defaultdict(lambda: defaultdict(int))
    unlinked_alloc_by_voucher_code: dict[tuple[str, str], int] = defaultdict(int)
    unlinked_alloc_colors_by_voucher_code: dict[tuple[str, str], dict[str, int]] = defaultdict(lambda: defaultdict(int))
    line_rates = {line.id: line.unit_conversions for v in vouchers for line in v.lines}

    for alloc in allocs:
        qty = int(alloc.quantity_pairs or 0)
        if qty <= 0:
            continue
        rates = line_rates.get(alloc.voucher_line_id or "", {"pair": 1, "set": 6, "dozen": 12})
        c_map = color_qty_pairs_by_color(alloc.color_breakdown or "", rates) if (alloc.color_breakdown or "").strip() else {}
        if alloc.voucher_line_id:
            allocated_by_line[alloc.voucher_line_id] += qty
            for c, p in c_map.items():
                alloc_colors_by_line[alloc.voucher_line_id][c] += p
        else:
            canon = _norm_code(alloc.stock_code, code_map)
            if canon:
                unlinked_alloc_by_voucher_code[(alloc.voucher_id, canon)] += qty
                for c, p in c_map.items():
                    unlinked_alloc_colors_by_voucher_code[(alloc.voucher_id, canon)][c] += p

    voucher_gates = _gate_set_for_vouchers(db, branch_id, vouchers)
    catalog_by_code = {
        p.stock_code.strip().upper(): p
        for p in db.query(WholesaleProduct).all()
        if (p.stock_code or "").strip()
    }

    by_code: dict[str, dict] = {}
    sorted_vouchers = sorted(
        vouchers,
        key=lambda v: (v.voucher_date or date.min, v.created_at or datetime.min, v.voucher_no or ""),
    )

    for v in sorted_vouchers:
        matches_gate = bool(gate_filter and gate_filter in voucher_gates.get(v.id, set()))
        for line in v.lines:
            canon = _norm_code(line.stock_code, code_map)
            if not canon:
                continue
            ordered = int(line.quantity_pairs or 0)
            lost = int(line.lost_quantity_pairs or 0)
            already_alloc = allocated_by_line.get(line.id, 0)
            alloc_colors_used = dict(alloc_colors_by_line.get(line.id, {}))

            unlinked_key = (v.id, canon)
            unlinked_pool = unlinked_alloc_by_voucher_code.get(unlinked_key, 0)
            if unlinked_pool > 0:
                extra_take = min(unlinked_pool, max(0, ordered - lost - already_alloc))
                already_alloc += extra_take
                unlinked_alloc_by_voucher_code[unlinked_key] -= extra_take
                for c, p in list(unlinked_alloc_colors_by_voucher_code.get(unlinked_key, {}).items()):
                    take_c = min(p, extra_take)
                    if take_c > 0:
                        alloc_colors_used[c] = alloc_colors_used.get(c, 0) + take_c
                        unlinked_alloc_colors_by_voucher_code[unlinked_key][c] -= take_c

            remaining = max(0, ordered - lost - already_alloc)
            ord_colors = color_qty_pairs_by_color(line.color_breakdown or "", line.unit, line.unit_conversions)
            line_rem_colors: dict[str, int] = {}
            for c, cp in ord_colors.items():
                rem_c = max(0, cp - alloc_colors_used.get(c, 0))
                if rem_c > 0:
                    line_rem_colors[c] = rem_c
            # Ensure sum of remaining colors doesn't exceed remaining pairs if un-colored allocs exist.
            color_sum = sum(line_rem_colors.values())
            if color_sum > remaining:
                excess = color_sum - remaining
                for c in sorted(list(line_rem_colors.keys())):
                    if excess <= 0:
                        break
                    drop = min(line_rem_colors[c], excess)
                    line_rem_colors[c] -= drop
                    excess -= drop
                    if line_rem_colors[c] <= 0:
                        line_rem_colors.pop(c, None)

            prod = catalog_by_code.get(canon)
            slot = by_code.setdefault(
                canon,
                {
                    "stock_code": canon,
                    "display_stock_code": (line.display_stock_code or canon),
                    "description": (prod.description if prod and prod.description else line.description) or "",
                    "product_group": stored_inventory_group(line),
                    "unit": line.unit.value,
                    "unit_conversions": line.unit_conversions,
                    "ordered_pairs": 0,
                    "received_pairs": 0,
                    "remaining_pairs": 0,
                    "gate_remaining_pairs": 0,
                    "remaining_colors": defaultdict(int),
                },
            )
            slot["ordered_pairs"] += ordered
            slot["received_pairs"] += min(ordered, already_alloc)
            slot["remaining_pairs"] += remaining
            for c, cp in line_rem_colors.items():
                slot["remaining_colors"][c] += cp
            if matches_gate:
                slot["gate_remaining_pairs"] += remaining

    pending_products = []
    for entry in by_code.values():
        if entry["remaining_pairs"] <= 0:
            continue
        entry["remaining_colors"] = {
            c: p for c, p in entry["remaining_colors"].items() if p > 0
        }
        pending_products.append(entry)
    pending_products.sort(
        key=lambda e: (
            0 if e["gate_remaining_pairs"] > 0 else 1,
            -e["gate_remaining_pairs"],
            -e["remaining_pairs"],
            e["stock_code"],
        )
    )

    return {
        "product_count": len(pending_products),
        "total_remaining_pairs": sum(e["remaining_pairs"] for e in pending_products),
        "gate_product_count": sum(1 for e in pending_products if e["gate_remaining_pairs"] > 0),
        "gate_total_remaining_pairs": sum(e["gate_remaining_pairs"] for e in pending_products),
        "products": pending_products,
    }
