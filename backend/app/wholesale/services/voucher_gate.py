"""Safely correct a voucher's receiving gate and its directly related records."""
from fastapi import HTTPException, status
from sqlalchemy import func, or_
from sqlalchemy.orm import Session, selectinload

from app.wholesale.models.entities import (
    Receiving, ReceivingItem, ReceivingPackage, ReceivingVoucherAllocation,
    Shipment, StockTransfer, SupplierVoucher, WholesaleStockMovement,
)
from app.wholesale.services.audit import record_audit_log
from app.wholesale.services.inventory import _lock_stock_codes
from app.wholesale.services.master_data import stock_code_identity_map
from app.wholesale.services.places import ensure_place
from app.wholesale.services.receiving_allocations import reconcile_receiving_allocations
from app.wholesale.services.shared import assert_expected_version


def change_voucher_gate(db: Session, branch_id: str | None, voucher_id: str, new_gate: str, version_id: int | None, operator_id: str) -> dict:
    voucher = (db.query(SupplierVoucher).options(selectinload(SupplierVoucher.lines))
               .filter(SupplierVoucher.id == voucher_id).with_for_update().first())
    if voucher is None or (branch_id is not None and voucher.branch_id != branch_id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Voucher not found")
    assert_expected_version(voucher, version_id)
    new_gate = new_gate.strip()
    if not new_gate:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Choose a receiving gate.")
    old_gate = (voucher.receiving_gate or "").strip()
    if old_gate.casefold() == new_gate.casefold():
        return {"gate": old_gate}

    shipments = (db.query(Shipment).options(selectinload(Shipment.stops))
                 .filter(Shipment.branch_id == voucher.branch_id, Shipment.voucher_no == voucher.voucher_no).all())
    shipment_ids = {s.id for s in shipments}
    # A standalone receiving can be associated through allocations, not voucher_no.
    assigned_receiving_ids = (db.query(Receiving.id).join(ReceivingPackage, ReceivingPackage.receiving_id == Receiving.id)
        .join(ReceivingItem, ReceivingItem.package_id == ReceivingPackage.id)
        .join(ReceivingVoucherAllocation, ReceivingVoucherAllocation.receiving_item_id == ReceivingItem.id)
        .filter(ReceivingVoucherAllocation.voucher_id == voucher.id))
    receiving_filters = [Receiving.voucher_no == voucher.voucher_no, Receiving.id.in_(assigned_receiving_ids)]
    if shipment_ids:
        receiving_filters.append(Receiving.shipment_id.in_(shipment_ids))
    receipts = (db.query(Receiving).options(selectinload(Receiving.packages).selectinload(ReceivingPackage.items).selectinload(ReceivingItem.voucher_allocations))
        .filter(Receiving.branch_id == voucher.branch_id, or_(*receiving_filters)).all())
    observed_gates = {r.gate.strip().casefold() for r in receipts if r.gate.strip()}
    if not old_gate and len(observed_gates) == 1:
        old_gate = next(r.gate.strip() for r in receipts if r.gate.strip())
    if not old_gate and observed_gates:
        raise HTTPException(status.HTTP_409_CONFLICT, "This voucher has receipts at multiple gates. Correct each receiving separately.")
    if not old_gate:
        route_names = {stop.stop_name.strip() for shipment in shipments for stop in shipment.stops if stop.is_gate and stop.stop_name.strip()}
        if len({name.casefold() for name in route_names}) == 1:
            old_gate = next(iter(route_names))
        elif route_names:
            raise HTTPException(status.HTTP_409_CONFLICT, "This voucher has multiple route gates. Correct each route separately.")
    if old_gate and any(gate != old_gate.casefold() for gate in observed_gates):
        raise HTTPException(status.HTTP_409_CONFLICT, "This voucher has receipts at different gates. Correct each receiving separately.")
    affected = [r for r in receipts if r.gate.strip().casefold() == old_gate.casefold()] if old_gate else []
    # Only move receivings that belong solely to this voucher. For shared standalone receivings
    # (which also hold goods for other vouchers or unassigned stock), leave the receiving at
    # old_gate and detach only this voucher's allocations so reconciliation can re-match at new_gate.
    movable_receivings: list[Receiving] = []
    shared_receivings: list[Receiving] = []
    for receiving in affected:
        explicitly_linked = (receiving.voucher_no or "").strip() == voucher.voucher_no or receiving.shipment_id in shipment_ids
        is_shared = False
        for package in receiving.packages:
            for item in package.items:
                allocations = item.voucher_allocations
                if any(a.voucher_id != voucher.id for a in allocations):
                    is_shared = True
                    break
                if not explicitly_linked and sum(a.quantity_pairs for a in allocations if a.voucher_id == voucher.id) != item.quantity_pairs:
                    is_shared = True
                    break
            if is_shared:
                break
        if is_shared:
            shared_receivings.append(receiving)
        else:
            movable_receivings.append(receiving)
    receipt_ids = {r.id for r in movable_receivings}
    shared_ids = {r.id for r in shared_receivings}
    stops = [stop for shipment in shipments for stop in shipment.stops if stop.is_gate and old_gate and stop.stop_name.strip().casefold() == old_gate.casefold()]
    stop_ids = {stop.id for stop in stops}
    if stop_ids:
        other = db.query(Receiving.id).filter(Receiving.stop_id.in_(stop_ids), ~Receiving.id.in_(receipt_ids | shared_ids)).first()
        if other:
            raise HTTPException(status.HTTP_409_CONFLICT, "This route gate is shared with another receiving. Correct that route separately.")
    for shipment in shipments:
        if any(stop.id in stop_ids for stop in shipment.stops) and any(stop.id not in stop_ids and stop.stop_name.strip().casefold() == new_gate.casefold() for stop in shipment.stops):
            raise HTTPException(status.HTTP_409_CONFLICT, "The new gate already exists on this route. Update the route separately.")

    movable_codes = {item.stock_code for r in movable_receivings for package in r.packages for item in package.items}
    detached_allocations: list[ReceivingVoucherAllocation] = [
        alloc
        for r in shared_receivings
        for package in r.packages
        for item in package.items
        for alloc in item.voucher_allocations
        if alloc.voucher_id == voucher.id
    ]
    detached_codes = {
        item.stock_code
        for r in shared_receivings
        for package in r.packages
        for item in package.items
        if any(a.voucher_id == voucher.id for a in item.voucher_allocations)
    }
    lock_codes = movable_codes | detached_codes
    _lock_stock_codes(db, voucher.branch_id, lock_codes)
    code_map = stock_code_identity_map(db)
    normalized_movable_codes = {code_map.get(c.strip().casefold(), c.strip().upper()) for c in movable_codes}
    if normalized_movable_codes:
        transfers = (db.query(StockTransfer).options(selectinload(StockTransfer.lines)).filter(StockTransfer.branch_id == voucher.branch_id, or_(func.lower(func.trim(StockTransfer.from_location)) == old_gate.casefold(), func.lower(func.trim(StockTransfer.to_location)) == old_gate.casefold())).all())
        if any(code_map.get(line.stock_code.strip().casefold(), line.stock_code.strip().upper()) in normalized_movable_codes for transfer in transfers for line in transfer.lines):
            raise HTTPException(status.HTTP_409_CONFLICT, "Goods at this gate have already been transferred. Undo the related transfer before changing the gate.")
        movements = db.query(WholesaleStockMovement.stock_code).filter(WholesaleStockMovement.branch_id == voucher.branch_id, func.lower(func.trim(WholesaleStockMovement.location)) == old_gate.casefold()).all()
        if any(code_map.get(code.strip().casefold(), code.strip().upper()) in normalized_movable_codes for (code,) in movements):
            raise HTTPException(status.HTTP_409_CONFLICT, "Goods from this gate have already been delivered. Correct those movements before changing the gate.")
    ensure_place(db, new_gate)
    voucher.receiving_gate = new_gate
    for stop in stops:
        stop.stop_name = new_gate
    for receiving in movable_receivings:
        receiving.gate = new_gate
    for receiving in shared_receivings:
        if receiving.stop_id in stop_ids:
            receiving.stop_id = None
    detached_ids = [alloc.id for alloc in detached_allocations]
    for alloc in detached_allocations:
        db.delete(alloc)
    db.flush()
    reconcile_receiving_allocations(db, voucher.branch_id, lock_codes or {line.stock_code for line in voucher.lines})
    record_audit_log(db, branch_id=voucher.branch_id, entity_type="supplier_voucher", entity_id=voucher.id, action="change_receiving_gate", operator_id=operator_id, summary=f"Changed receiving gate from {old_gate or 'unspecified'} to {new_gate}", payload={"old_gate": old_gate, "new_gate": new_gate, "receiving_ids": sorted(receipt_ids), "detached_allocation_ids": sorted(detached_ids), "stop_ids": sorted(stop_ids)})
    db.commit()
    return {"gate": new_gate}
