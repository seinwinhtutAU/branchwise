"""Owns the transactions for the Receiving screen: a delivery landing at a gate, the
packages it is due to arrive in, and what is actually found once each is opened. See
app/wholesale/services/receivings.py for the derived figures and
app/wholesale/services/colors.py for the colour grammar every item's color_breakdown is
checked against.
"""

from datetime import date

from fastapi import HTTPException, status
from sqlalchemy import func
from sqlalchemy.orm import Session, selectinload

from app.wholesale.models.entities import (
    Receiving,
    ReceivingCost,
    ReceivingItem,
    ReceivingPackage,
    ReceivingVoucherAllocation,
    Shipment,
    ShipmentStop,
    SupplierVoucher,
    WholesaleUnit,
)
from app.wholesale.models.master_data import WholesaleSupplier
from app.wholesale.services.audit import record_audit_log
from app.wholesale.services.colors import color_qty_problem, colors_as_json, conversion_rates
from app.wholesale.services.currency import resolve_money
from app.wholesale.services.lifecycle import (
    ReceivingAction,
    assert_can_perform_receiving_action,
)
from app.wholesale.services.master_data import get_or_create_product, legacy_product_group, transaction_product_groups
from app.wholesale.services.inventory import _available_color_pairs, _lock_stock_codes, auto_allocate_arrivals
from app.wholesale.services.places import ensure_place
from app.wholesale.services.receivings import (
    ItemLike,
    PackageLike,
    opened_count,
    receiving_status,
)
from app.wholesale.services.references import allocate_reference, retry_on_reference_collision
from app.wholesale.services.shipments_service import get_shipment

_LOAD_OPTIONS = (
    selectinload(Receiving.packages)
    .selectinload(ReceivingPackage.items)
    .selectinload(ReceivingItem.voucher_allocations)
    .selectinload(ReceivingVoucherAllocation.voucher),
    selectinload(Receiving.costs),
)


def _current_receiving_status_and_opened(receiving: Receiving) -> tuple[str, int]:
    packages_like = [
        PackageLike(
            opened=p.opened,
            items=[ItemLike(quantity_pairs=item.quantity_pairs) for item in p.items],
        )
        for p in receiving.packages
    ]
    status_str = receiving_status(packages_like, receiving.total_quantity_pairs)
    opened = opened_count(packages_like)
    return status_str, opened


def _load(db: Session, receiving_id: str, branch_id: str | None) -> Receiving:
    receiving = (
        db.query(Receiving).options(*_LOAD_OPTIONS).filter(Receiving.id == receiving_id).first()
    )
    if receiving is None or (branch_id is not None and receiving.branch_id != branch_id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Receiving not found")
    return receiving


def list_receivings(db: Session, branch_id: str | None) -> list[Receiving]:
    query = db.query(Receiving).options(*_LOAD_OPTIONS)
    if branch_id is not None:
        query = query.filter(Receiving.branch_id == branch_id)
    return query.order_by(Receiving.received_on.desc(), Receiving.receiving_no.desc()).all()


def list_receivings_page(
    db: Session,
    branch_id: str | None,
    *,
    search: str = "",
    voucher_no: str | None = None,
    gate: str | None = None,
    date_from: date | None = None,
    date_to: date | None = None,
    receiving_status_filter: str | None = None,
    page: int = 1,
    page_size: int = 100,
) -> tuple[list[Receiving], int | None]:
    query = db.query(Receiving).options(*_LOAD_OPTIONS)
    if branch_id is not None:
        query = query.filter(Receiving.branch_id == branch_id)
    if voucher_no is not None and voucher_no.strip():
        query = query.filter(Receiving.voucher_no == voucher_no.strip())
    if gate is not None and gate.strip() and gate.strip() != "__ALL__":
        query = query.filter(func.lower(func.trim(Receiving.gate)) == gate.strip().casefold())
    if date_from is not None:
        query = query.filter(Receiving.received_on >= date_from)
    if date_to is not None:
        query = query.filter(Receiving.received_on <= date_to)
    needle = search.strip()
    if needle:
        pattern = f"%{needle}%"
        query = query.filter(
            Receiving.receiving_no.ilike(pattern)
            | Receiving.shipment_no.ilike(pattern)
            | Receiving.voucher_no.ilike(pattern)
            | Receiving.supplier_name.ilike(pattern)
            | Receiving.gate.ilike(pattern)
        )
    query = query.order_by(Receiving.received_on.desc(), Receiving.receiving_no.desc())
    if receiving_status_filter is None:
        total = query.count()
        start = (page - 1) * page_size
        return query.offset(start).limit(page_size).all(), total
    return query.all(), None


def get_receiving(db: Session, receiving_id: str, branch_id: str | None) -> Receiving:
    return _load(db, receiving_id, branch_id)


def _empty_packages(count: int) -> list[ReceivingPackage]:
    return [ReceivingPackage(package_no=index + 1) for index in range(max(0, count))]


def _counting_place(shipment, stop_id: str | None):
    """The place on the route a receiving counts: the one named, else the shipment's only gate."""
    if stop_id is not None:
        stop = next((candidate for candidate in shipment.stops if candidate.id == stop_id), None)
        if stop is None:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "That place is not on this shipment's route")
        return stop
    gate_stops = [candidate for candidate in shipment.stops if candidate.is_gate]
    if len(gate_stops) != 1:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "Say which place on the route is being counted",
        )
    return gate_stops[0]


def _sync_stop_package_count(db: Session, receiving: Receiving) -> None:
    """Keep the linked route stop's packages_received in sync with Receiving's actual packages."""
    if not receiving.stop_id:
        return
    stop = db.get(ShipmentStop, receiving.stop_id)
    if stop is None:
        return
    total_for_stop = (
        db.query(func.count(ReceivingPackage.id))
        .join(Receiving, ReceivingPackage.receiving_id == Receiving.id)
        .filter(Receiving.stop_id == receiving.stop_id)
        .scalar()
        or 0
    )
    stop.packages_received = int(total_for_stop)


def _resolve_supplier(
    db: Session, supplier_id: str | None, supplier_name: str | None
) -> tuple[str | None, str]:
    clean_name = (supplier_name or "").strip()
    if supplier_id:
        sup = db.get(WholesaleSupplier, supplier_id)
        if sup is not None:
            return sup.id, clean_name or sup.name
    if clean_name:
        sup = (
            db.query(WholesaleSupplier)
            .filter(func.lower(func.trim(WholesaleSupplier.name)) == clean_name.casefold())
            .first()
        )
        if sup is not None:
            return sup.id, sup.name
    return None, clean_name


def create_receiving(
    db: Session,
    branch_id: str | None,
    payload,
    operator_id: str | None = None,
) -> Receiving:
    shipment = get_shipment(db, payload.shipment_id, branch_id) if getattr(payload, "shipment_id", None) else None
    stop = _counting_place(shipment, payload.stop_id) if shipment is not None else None

    if shipment is not None:
        resolved_sup_id = getattr(shipment, "supplier_id", None)
        resolved_sup_name = shipment.supplier_name
    else:
        resolved_sup_id, resolved_sup_name = _resolve_supplier(
            db, getattr(payload, "supplier_id", None), getattr(payload, "supplier_name", "")
        )

    def attempt() -> Receiving:
        receiving_no = allocate_reference(db, Receiving.receiving_no, branch_id, "RCV", date.today())
        receiving = Receiving(
            branch_id=branch_id,
            receiving_no=receiving_no,
            shipment_id=shipment.id if shipment is not None else None,
            stop_id=stop.id if stop is not None else None,
            shipment_no=shipment.shipment_no if shipment is not None else None,
            voucher_no=shipment.voucher_no if shipment is not None else None,
            supplier_id=resolved_sup_id,
            supplier_name=resolved_sup_name,
            gate=payload.gate.strip(),
            received_on=payload.received_on,
            total_packages=payload.total_packages,
            total_quantity_pairs=payload.total_quantity_pairs,
            total_unit=payload.total_unit,
            packages=_empty_packages(payload.total_packages),
        )
        db.add(receiving)
        ensure_place(db, receiving.gate)
        db.flush()
        voucher = (
            db.query(SupplierVoucher)
            .filter(
                SupplierVoucher.voucher_no == receiving.voucher_no,
                SupplierVoucher.branch_id == receiving.branch_id,
            )
            .first()
            if receiving.voucher_no
            else None
        )
        if voucher is not None:
            has_other_receiving = (
                db.query(Receiving.id)
                .filter(
                    Receiving.voucher_no == receiving.voucher_no,
                    Receiving.branch_id == receiving.branch_id,
                    Receiving.id != receiving.id,
                )
                .first()
                is not None
            )
            if not has_other_receiving:
                for cost in (
                    db.query(ReceivingCost)
                    .filter(
                        ReceivingCost.voucher_id == voucher.id,
                        ReceivingCost.receiving_id.is_(None),
                    )
                    .all()
                ):
                    receiving.costs.append(cost)
        _sync_stop_package_count(db, receiving)
        record_audit_log(
            db,
            branch_id=branch_id,
            entity_type="receiving",
            entity_id=receiving.id,
            action="create",
            operator_id=operator_id,
            summary=f"Created receiving {receiving.receiving_no} at gate {receiving.gate}",
            payload={
                "receiving_no": receiving.receiving_no,
                "shipment_no": receiving.shipment_no,
                "total_packages": receiving.total_packages,
                "total_quantity_pairs": receiving.total_quantity_pairs,
            },
        )
        db.commit()
        db.refresh(receiving)
        return receiving

    return retry_on_reference_collision(db, attempt)


def ensure_daily_receiving(
    db: Session,
    branch_id: str | None,
    payload,
    operator_id: str | None = None,
) -> Receiving:
    """Return the single daily Receiving record for (branch_id, gate, received_on),
    creating one if absent and expanding package count when requested."""
    clean_gate = (payload.gate or "").strip()
    if not clean_gate:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Receiving gate is required.")

    q = (
        db.query(Receiving)
        .options(*_LOAD_OPTIONS)
        .filter(
            func.lower(func.trim(Receiving.gate)) == clean_gate.casefold(),
            Receiving.received_on == payload.received_on,
        )
    )
    if branch_id is not None:
        q = q.filter(Receiving.branch_id == branch_id)

    matches = q.order_by(Receiving.created_at.asc(), Receiving.id.asc()).all()
    existing = (
        next((r for r in matches if r.shipment_id is None), None)
        or next((r for r in matches if any(pkg.opened for pkg in r.packages)), None)
        or next((r for r in matches if len(r.packages) > 0), None)
        or (matches[0] if matches else None)
    )

    target_count = max(1, int(getattr(payload, "total_packages", 1) or 1))
    if existing is None:
        class _CreatePayload:
            shipment_id = None
            stop_id = None
            supplier_id = None
            supplier_name = ""
            gate = clean_gate
            received_on = payload.received_on
            total_packages = target_count
            total_quantity_pairs = 0
            total_unit = WholesaleUnit.SET

        return create_receiving(db, branch_id, _CreatePayload(), operator_id=operator_id)

    current_count = len(existing.packages)
    if target_count > current_count:
        next_no = max((pkg.package_no for pkg in existing.packages), default=0) + 1
        for offset in range(target_count - current_count):
            existing.packages.append(ReceivingPackage(package_no=next_no + offset))
        existing.total_packages = target_count
        existing.updated_at = func.now()
        db.commit()
        db.refresh(existing)
    return _load(db, existing.id, branch_id)


def _resize_packages(db: Session, receiving: Receiving, count: int) -> None:
    """Keeps the package rows in step with total_packages: extra boxes gain empty rows,
    a lowered count drops rows from the end — but never one that has already been
    opened, since that would silently discard a real count."""
    current = sorted(receiving.packages, key=lambda entry: entry.package_no)
    if count == len(current):
        return
    if count > len(current):
        receiving.packages.extend(
            ReceivingPackage(package_no=len(current) + offset + 1) for offset in range(count - len(current))
        )
        return

    to_remove = current[count:]
    already_opened = [entry for entry in to_remove if entry.opened]
    if already_opened:
        numbers = ", ".join(str(entry.package_no) for entry in already_opened)
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            f"Package {numbers} has already been opened — remove its products first, or keep the package count as is.",
        )
    for entry in to_remove:
        receiving.packages.remove(entry)
        db.delete(entry)


def update_receiving(
    db: Session,
    receiving_id: str,
    branch_id: str | None,
    payload,
    operator_id: str | None = None,
) -> Receiving:
    receiving = _load(db, receiving_id, branch_id)
    from app.wholesale.services.shared import assert_expected_version
    assert_expected_version(receiving, getattr(payload, "version_id", None))
    status_str, opened = _current_receiving_status_and_opened(receiving)
    assert_can_perform_receiving_action(
        ReceivingAction.EDIT,
        status_str,
        opened_packages_count=opened,
    )
    old_gate = receiving.gate
    old_supplier = (receiving.supplier_id, (receiving.supplier_name or "").strip().casefold())
    old_date = receiving.received_on
    data = payload.model_dump(exclude_unset=True)
    total_packages = data.pop("total_packages", None)
    sup_id_in = data.pop("supplier_id", None) if "supplier_id" in data else "__UNSET__"
    sup_name_in = data.pop("supplier_name", None) if "supplier_name" in data else "__UNSET__"
    for field, value in data.items():
        setattr(receiving, field, value)
    if sup_id_in != "__UNSET__" or sup_name_in != "__UNSET__":
        res_id, res_name = _resolve_supplier(
            db,
            None if sup_id_in == "__UNSET__" else sup_id_in,
            receiving.supplier_name if sup_name_in == "__UNSET__" else sup_name_in,
        )
        receiving.supplier_id = res_id
        receiving.supplier_name = res_name
    if total_packages is not None:
        receiving.total_packages = total_packages
        _resize_packages(db, receiving, total_packages)
        db.flush()
        _sync_stop_package_count(db, receiving)

    new_gate = (receiving.gate or "").strip()
    if new_gate:
        receiving.gate = new_gate
        ensure_place(db, new_gate)
    if new_gate and new_gate != (old_gate or "").strip():
        # Keep linked ShipmentStop in sync with the receiving gate
        if receiving.stop_id:
            stop = db.get(ShipmentStop, receiving.stop_id)
            if stop:
                stop.stop_name = new_gate
        elif receiving.shipment_id:
            shipment = db.get(Shipment, receiving.shipment_id)
            if shipment:
                gate_stops = [s for s in shipment.stops if s.is_gate]
                if len(gate_stops) == 1:
                    gate_stops[0].stop_name = new_gate

        # Keep SupplierVoucher receiving_gate in sync if applicable
        if receiving.voucher_no:
            voucher = (
                db.query(SupplierVoucher)
                .filter(
                    SupplierVoucher.voucher_no == receiving.voucher_no,
                    SupplierVoucher.branch_id == receiving.branch_id,
                )
                .first()
            )
            if voucher and (not voucher.receiving_gate or voucher.receiving_gate.strip() == (old_gate or "").strip()):
                voucher.receiving_gate = new_gate

    new_supplier = (receiving.supplier_id, (receiving.supplier_name or "").strip().casefold())
    if new_gate != (old_gate or "").strip() or new_supplier != old_supplier or receiving.received_on != old_date:
        touched_codes = {
            item.stock_code
            for pkg in receiving.packages
            if pkg.opened
            for item in pkg.items
            if (item.stock_code or "").strip()
        }
        if touched_codes:
            from app.wholesale.services.receiving_allocations import reconcile_receiving_allocations
            db.flush()
            reconcile_receiving_allocations(db, receiving.branch_id, touched_codes)

    record_audit_log(
        db,
        branch_id=receiving.branch_id,
        entity_type="receiving",
        entity_id=receiving.id,
        action="edit",
        operator_id=operator_id,
        summary=f"Updated receiving {receiving.receiving_no}",
        payload={"gate": receiving.gate, "total_packages": receiving.total_packages},
    )
    db.commit()
    db.refresh(receiving)
    return receiving


def delete_package(
    db: Session,
    receiving_id: str,
    package_id: str,
    branch_id: str | None,
    operator_id: str | None = None,
) -> Receiving:
    """Remove an arbitrary package (opened or empty, down to 0 packages) and renumber the rest."""
    receiving = _load(db, receiving_id, branch_id)
    stock_codes, before = _prepare_package_edit(db, receiving, [])
    status_str, opened = _current_receiving_status_and_opened(receiving)
    assert_can_perform_receiving_action(
        ReceivingAction.INSPECT_PACKAGE,
        status_str,
        opened_packages_count=opened,
    )
    target = next((entry for entry in receiving.packages if entry.id == package_id), None)
    if target is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Package not found")

    removed_no = target.package_no
    had_items = bool(target.opened or target.items)
    receiving.packages.remove(target)
    db.delete(target)
    _assert_package_edit_stock(db, receiving, stock_codes, before)
    if stock_codes:
        from app.wholesale.services.receiving_allocations import reconcile_receiving_allocations
        db.flush()
        reconcile_receiving_allocations(db, receiving.branch_id, stock_codes)

    # Two-phase renumber avoids transient UniqueConstraint collisions on (receiving_id, package_no).
    remaining = sorted(receiving.packages, key=lambda entry: entry.package_no)
    for index, entry in enumerate(remaining, start=1):
        if entry.package_no != index:
            entry.package_no = -index
    db.flush()
    for index, entry in enumerate(remaining, start=1):
        entry.package_no = index

    receiving.total_packages = len(remaining)
    receiving.updated_at = func.now()
    db.flush()
    _sync_stop_package_count(db, receiving)
    record_audit_log(
        db,
        branch_id=receiving.branch_id,
        entity_type="receiving",
        entity_id=receiving.id,
        action="delete_package",
        operator_id=operator_id,
        summary=f"Deleted package #{removed_no} on receiving {receiving.receiving_no}",
        payload={"package_no": removed_no, "had_items": had_items, "total_packages": len(remaining)},
    )
    db.commit()
    db.refresh(receiving)
    return receiving


def delete_receiving(
    db: Session,
    receiving_id: str,
    branch_id: str | None,
    operator_id: str | None = None,
) -> None:
    receiving = _load(db, receiving_id, branch_id)
    status_str, opened = _current_receiving_status_and_opened(receiving)
    assert_can_perform_receiving_action(
        ReceivingAction.DELETE,
        status_str,
        opened_packages_count=opened,
    )
    record_audit_log(
        db,
        branch_id=receiving.branch_id,
        entity_type="receiving",
        entity_id=receiving.id,
        action="delete",
        operator_id=operator_id,
        summary=f"Deleted receiving {receiving.receiving_no}",
        payload={"receiving_no": receiving.receiving_no, "shipment_no": receiving.shipment_no},
    )
    db.delete(receiving)
    db.commit()


def _item_from_payload(db: Session, item_in) -> ReceivingItem:
    color_breakdown = item_in.color_breakdown.strip()
    problem = color_qty_problem(color_breakdown)
    if problem:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, problem)
    rates = conversion_rates(item_in.unit_conversions)
    product = get_or_create_product(
        db, item_in.stock_code, item_in.description, item_in.product_group, item_in.unit, rates,
        item_in.inventory_groups,
    )
    inventory_groups = transaction_product_groups(product, item_in.inventory_groups, item_in.product_group)
    inventory_group = inventory_groups[0]
    return ReceivingItem(
        stock_code=product.stock_code if product is not None else item_in.stock_code.strip().upper(),
        description=product.description if product is not None else item_in.description.strip(),
        product_group=legacy_product_group(inventory_group),
        inventory_group=inventory_group,
        inventory_groups=inventory_groups,
        color_breakdown=color_breakdown,
        colors=colors_as_json(color_breakdown),
        unit=item_in.unit,
        unit_conversions=rates,
        quantity_pairs=item_in.quantity * rates[item_in.unit.value],
    )


def _package_edit_stock(db: Session, receiving: Receiving, stock_codes: set[str]) -> dict:
    """The two stock balances that a package edit can reduce: its gate pool and its warehouse."""
    from app.wholesale.services.inventory import gate_color_pairs_at_location
    from app.wholesale.services.master_data import stock_code_identity_map
    from app.wholesale.services.places import warehouse_names
    from app.wholesale.services.stock_transfers import _counted_at_gates, _moved_out, _transfers

    code_map = stock_code_identity_map(db)
    codes = {code_map.get(code.strip().casefold(), code.strip().upper()) for code in stock_codes if code.strip()}
    voucher = db.query(SupplierVoucher).filter(
        SupplierVoucher.voucher_no == receiving.voucher_no,
        SupplierVoucher.branch_id == receiving.branch_id,
    ).first() if receiving.voucher_no else None
    balances = {}
    if voucher is not None:
        counted = _counted_at_gates(db, voucher, code_map).get(receiving.gate, {})
        moved = _moved_out(
            [transfer for transfer in _transfers(db, voucher.id) if transfer.from_location == receiving.gate],
            code_map,
        ).get(receiving.gate, {})
        for code in codes:
            counted_colors = counted.get(code, {}).get("colors", {})
            moved_colors = moved.get(code, {})
            for color, pairs in moved_colors.items():
                balances[("gate", code, color)] = counted_colors.get(color, 0) - pairs
    if receiving.gate.strip().lower() in warehouse_names(db):
        for code in codes:
            for color, pairs in _available_color_pairs(db, receiving.branch_id, code, receiving.gate).items():
                balances[("warehouse", code, color)] = pairs
    else:
        for code in codes:
            for color, pairs in gate_color_pairs_at_location(
                db, receiving.branch_id, code, receiving.gate
            ).items():
                balances[("gate_pool", code, color)] = pairs
    return balances


def _assert_package_edit_stock(db: Session, receiving: Receiving, codes: set[str], before: dict) -> None:
    db.flush()
    after = _package_edit_stock(db, receiving, codes)
    for key, pairs in after.items():
        if pairs < min(0, before.get(key, 0)):
            db.rollback()
            _, code, color = key
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                f"Cannot reduce {code} ({color}) because the counted stock has already been moved or delivered.",
            )


def _prepare_package_edit(db: Session, receiving: Receiving, updates) -> tuple[set[str], dict]:
    # Serialize edits to packages of this receiving and share the product locks used by delivery.
    db.query(Receiving.id).filter(Receiving.id == receiving.id).with_for_update().one()
    db.expire(receiving, ["packages", "version_id"])
    codes = {item.stock_code for package in receiving.packages for item in package.items}
    codes.update(item.stock_code for update in updates for item in (update.items or []))
    _lock_stock_codes(db, receiving.branch_id, codes)
    return codes, _package_edit_stock(db, receiving, codes)


def update_package(
    db: Session,
    receiving_id: str,
    package_id: str,
    branch_id: str | None,
    payload,
    operator_id: str | None = None,
) -> Receiving:
    receiving = _load(db, receiving_id, branch_id)
    stock_codes, before = _prepare_package_edit(db, receiving, [payload])
    status_str, opened = _current_receiving_status_and_opened(receiving)
    assert_can_perform_receiving_action(
        ReceivingAction.INSPECT_PACKAGE,
        status_str,
        opened_packages_count=opened,
    )
    package = next((entry for entry in receiving.packages if entry.id == package_id), None)
    if package is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Package not found")

    # Keep nested Pydantic objects intact: model_dump() turns them into dictionaries,
    # while _item_from_payload deliberately reads their validated attributes.
    data = payload.model_dump(exclude_unset=True, exclude={"items"})
    items_in = payload.items if "items" in payload.model_fields_set else None
    for field, value in data.items():
        setattr(package, field, value)
    if items_in is not None:
        package.items = [_item_from_payload(db, item) for item in items_in]

    _assert_package_edit_stock(db, receiving, stock_codes, before)
    receiving.updated_at = func.now()
    if stock_codes:
        from app.wholesale.services.receiving_allocations import reconcile_receiving_allocations
        db.flush()
        reconcile_receiving_allocations(db, receiving.branch_id, stock_codes)
    record_audit_log(
        db,
        branch_id=receiving.branch_id,
        entity_type="receiving",
        entity_id=receiving.id,
        action="inspect_package",
        operator_id=operator_id,
        summary=f"Updated package #{package.package_no} on receiving {receiving.receiving_no}",
        payload={"package_no": package.package_no, "opened": package.opened, "item_count": len(package.items)},
    )
    db.commit()

    # Opening a package is the moment its contents become real stock, so it is also the
    # moment the customers waiting for that stock can have it set aside. Doing it here
    # means nobody has to reopen the Fulfill screen and retype a decision the supplier
    # voucher already recorded.
    if package.opened:
        auto_allocate_arrivals(
            db,
            branch_id if branch_id is not None else receiving.branch_id,
            {item.stock_code for item in package.items},
        )

    db.refresh(receiving)
    return receiving


def update_packages_batch(
    db: Session,
    receiving_id: str,
    branch_id: str | None,
    payload,
    operator_id: str | None = None,
) -> Receiving:
    """Atomically updates multiple receiving packages in a single transaction."""
    receiving = _load(db, receiving_id, branch_id)
    stock_codes, before = _prepare_package_edit(db, receiving, payload.packages)
    from app.wholesale.services.shared import assert_expected_version
    assert_expected_version(receiving, getattr(payload, "version_id", None))
    status_str, opened = _current_receiving_status_and_opened(receiving)
    assert_can_perform_receiving_action(
        ReceivingAction.INSPECT_PACKAGE,
        status_str,
        opened_packages_count=opened,
    )
    by_id = {entry.id: entry for entry in receiving.packages}
    opened_codes: set[str] = set()
    for pkg_in in payload.packages:
        package = by_id.get(pkg_in.package_id)
        if package is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Package not found. Please refresh and try again.")
        data = pkg_in.model_dump(exclude_unset=True, exclude={"package_id", "items"})
        items_in = pkg_in.items if "items" in pkg_in.model_fields_set else None
        for field, value in data.items():
            setattr(package, field, value)
        if items_in is not None:
            for item in items_in:
                if not item.stock_code.strip():
                    raise HTTPException(
                        status.HTTP_422_UNPROCESSABLE_ENTITY,
                        f"Package #{package.package_no}: every item must have a stock code.",
                    )
            package.items = [_item_from_payload(db, item) for item in items_in]
        if package.opened:
            opened_codes.update(item.stock_code for item in package.items)

    _assert_package_edit_stock(db, receiving, stock_codes, before)
    receiving.updated_at = func.now()
    if stock_codes:
        from app.wholesale.services.receiving_allocations import reconcile_receiving_allocations
        db.flush()
        reconcile_receiving_allocations(db, receiving.branch_id, stock_codes)
    record_audit_log(
        db,
        branch_id=receiving.branch_id,
        entity_type="receiving",
        entity_id=receiving.id,
        action="inspect_packages_batch",
        operator_id=operator_id,
        summary=f"Updated {len(payload.packages)} packages on receiving {receiving.receiving_no}",
        payload={"package_count": len(payload.packages)},
    )
    db.commit()

    if opened_codes:
        auto_allocate_arrivals(
            db,
            branch_id if branch_id is not None else receiving.branch_id,
            opened_codes,
        )

    db.refresh(receiving)
    return receiving


def _cost(cost_in, voucher_id: str | None = None) -> ReceivingCost:
    currency_code, amount, original_amount, exchange_rate = resolve_money(
        cost_in.currency_code, cost_in.amount, cost_in.original_amount, cost_in.exchange_rate,
    )
    raw_urls = getattr(cost_in, "image_urls", None) or []
    raw_url = getattr(cost_in, "image_url", None)
    urls: list[str] = [u.strip() for u in raw_urls if isinstance(u, str) and u.strip()]
    if not urls and raw_url and raw_url.strip():
        urls = [raw_url.strip()]
    primary_url = urls[0] if urls else None

    return ReceivingCost(
        voucher_id=voucher_id,
        cost_date=cost_in.cost_date,
        stage=cost_in.stage.strip(),
        carrier=cost_in.carrier.strip(),
        kind=cost_in.kind.strip(),
        amount=amount,
        currency_code=currency_code,
        original_amount=original_amount,
        exchange_rate=exchange_rate,
        image_url=primary_url,
        image_urls=urls,
        note=cost_in.note.strip(),
    )


def replace_costs(
    db: Session,
    receiving_id: str,
    branch_id: str | None,
    costs_in,
    operator_id: str | None = None,
) -> Receiving:
    receiving = _load(db, receiving_id, branch_id)
    status_str, opened = _current_receiving_status_and_opened(receiving)
    assert_can_perform_receiving_action(
        ReceivingAction.UPDATE_COSTS,
        status_str,
        opened_packages_count=opened,
    )
    voucher = (
        db.query(SupplierVoucher)
        .filter(
            SupplierVoucher.voucher_no == receiving.voucher_no,
            SupplierVoucher.branch_id == receiving.branch_id,
        )
        .first()
        if receiving.voucher_no
        else None
    )
    voucher_id = voucher.id if voucher else None
    if voucher_id:
        (
            db.query(ReceivingCost)
            .filter(
                ReceivingCost.voucher_id == voucher_id,
                ReceivingCost.receiving_id.is_(None),
            )
            .delete(synchronize_session="fetch")
        )
    receiving.costs = [_cost(cost, voucher_id=voucher_id) for cost in costs_in]
    receiving.updated_at = func.now()
    record_audit_log(
        db,
        branch_id=receiving.branch_id,
        entity_type="receiving",
        entity_id=receiving.id,
        action="update_costs",
        operator_id=operator_id,
        summary=f"Updated transport costs for receiving {receiving.receiving_no}",
        payload={"cost_count": len(receiving.costs), "total_cost": sum(float(c.amount) for c in receiving.costs)},
    )
    db.commit()
    db.refresh(receiving)
    return receiving


def counts_by_stop(db: Session, shipment_ids: list[str]) -> tuple[dict[str, int], set[str]]:
    """What receivings have counted at each place of the given shipments: packages recorded per
    stop id (summed when a place has more than one receiving), whether or not each package has
    been opened yet, and the ids of the shipments that have any receiving at all. A place nobody
    has counted is absent from the first result; the caller uses the number typed on the stop."""
    if not shipment_ids:
        return {}, set()
    # Outer join, not inner: a receiving raised with no packages yet must still count as
    # "0 received", not fall back to the stop's typed figure as if no receiving existed at all.
    rows = (
        db.query(Receiving.shipment_id, Receiving.stop_id, func.count(ReceivingPackage.id))
        .outerjoin(ReceivingPackage, ReceivingPackage.receiving_id == Receiving.id)
        .filter(Receiving.shipment_id.in_(shipment_ids))
        .group_by(Receiving.id, Receiving.shipment_id, Receiving.stop_id)
        .all()
    )
    counts: dict[str, int] = {}
    with_receiving: set[str] = set()
    for shipment_id, stop_id, count in rows:
        with_receiving.add(shipment_id)
        if stop_id is not None:
            counts[stop_id] = counts.get(stop_id, 0) + count
    return counts, with_receiving
