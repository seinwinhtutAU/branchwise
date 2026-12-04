from collections import defaultdict
from datetime import date

from fastapi import HTTPException, status
from sqlalchemy import and_, func, or_
from sqlalchemy.orm import Session, selectinload
from sqlalchemy.orm.exc import StaleDataError

from app.wholesale.models.entities import (
    CustomerOrderLine,
    Receiving,
    ReceivingItem,
    ReceivingPackage,
    ReceivingVoucherAllocation,
    Shipment,
    StockTransfer,
    SupplierVoucher,
    SupplierVoucherLine,
    SupplyLink,
    WholesalePayment,
    WholesaleStockMovement,
    WholesaleWriteOff,
)
from app.wholesale.models.master_data import WholesaleCustomer, WholesaleSupplier
from app.wholesale.services.audit import record_audit_log
from app.wholesale.services.supply_links import (
    restore_voucher_links,
    set_voucher_line_links,
    voucher_links_snapshot,
)
from app.wholesale.services.colors import color_qty_pairs, color_qty_problem, colors_as_json
from app.wholesale.services.currency import resolve_money
from app.wholesale.services.lifecycle import (
    VoucherAction,
    assert_can_perform_voucher_action,
    voucher_status,
)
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
    transaction_product_groups,
)
from app.wholesale.services.money import customer_payment_branch_filter, priced_amount, voucher_customer_totals, voucher_totals
from app.wholesale.services.references import allocate_reference, retry_on_reference_collision
from app.wholesale.services.shared import assert_expected_version

_LOAD_OPTIONS = (
    selectinload(SupplierVoucher.lines)
    .selectinload(SupplierVoucherLine.order_links)
    .selectinload(SupplyLink.order_line)
    .selectinload(CustomerOrderLine.order),
    selectinload(SupplierVoucher.payments),
    selectinload(SupplierVoucher.costs),
)


def _load(db: Session, voucher_id: str, branch_id: str | None) -> SupplierVoucher:
    voucher = db.query(SupplierVoucher).options(*_LOAD_OPTIONS).filter(SupplierVoucher.id == voucher_id).first()
    if voucher is None or (branch_id is not None and voucher.branch_id != branch_id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Supplier voucher not found")
    return voucher


def list_vouchers(db: Session, branch_id: str | None) -> list[SupplierVoucher]:
    query = db.query(SupplierVoucher).options(*_LOAD_OPTIONS)
    if branch_id is not None:
        query = query.filter(SupplierVoucher.branch_id == branch_id)
    return query.order_by(SupplierVoucher.voucher_date.desc(), SupplierVoucher.voucher_no.desc()).all()


def list_vouchers_page(
    db: Session,
    branch_id: str | None,
    *,
    search: str = "",
    payment_status: str | None = None,
    page: int = 1,
    page_size: int = 100,
) -> tuple[list[SupplierVoucher], int | None]:
    query = db.query(SupplierVoucher).options(*_LOAD_OPTIONS)
    if branch_id is not None:
        query = query.filter(SupplierVoucher.branch_id == branch_id)
    needle = search.strip()
    if needle:
        pattern = f"%{needle}%"
        catalog_codes = matching_catalog_stock_codes(db, needle)
        line_match = (
            SupplierVoucherLine.stock_code.ilike(pattern)
            | SupplierVoucherLine.display_stock_code.ilike(pattern)
            | SupplierVoucherLine.description.ilike(pattern)
        )
        if catalog_codes:
            line_match = line_match | func.lower(SupplierVoucherLine.stock_code).in_(catalog_codes)
        query = query.filter(
            SupplierVoucher.voucher_no.ilike(pattern)
            | SupplierVoucher.supplier_name.ilike(pattern)
            | SupplierVoucher.carrier_name.ilike(pattern)
            | SupplierVoucher.lines.any(line_match)
        )
    query = query.order_by(SupplierVoucher.voucher_date.desc(), SupplierVoucher.voucher_no.desc())
    if payment_status is None:
        total = query.count()
        start = (page - 1) * page_size
        return query.offset(start).limit(page_size).all(), total
    return query.all(), None


def get_voucher(db: Session, voucher_id: str, branch_id: str | None) -> SupplierVoucher:
    return _load(db, voucher_id, branch_id)


def voucher_lifecycle_info(
    db: Session,
    voucher: SupplierVoucher,
    branch_id: str | None,
) -> tuple[str, bool, bool, bool]:
    total_quantity_pairs = sum(line.quantity_pairs for line in voucher.lines)
    lost_quantity_pairs = sum(line.lost_quantity_pairs for line in voucher.lines)
    received_quantity_pairs = received_pairs_by_voucher_no(
        db, [voucher.voucher_no], branch_id
    ).get(voucher.voucher_no, 0)
    balance_due = voucher_totals(voucher)["balance_due"]

    has_shipments_q = db.query(Shipment.id).filter(
        Shipment.voucher_no == voucher.voucher_no
    )
    if branch_id is not None:
        has_shipments_q = has_shipments_q.filter(Shipment.branch_id == branch_id)
    has_shipments = has_shipments_q.first() is not None

    has_receivings_q = db.query(Receiving.id).filter(
        Receiving.voucher_no == voucher.voucher_no
    )
    if branch_id is not None:
        has_receivings_q = has_receivings_q.filter(Receiving.branch_id == branch_id)
    has_alloc_q = db.query(ReceivingVoucherAllocation.id).filter(
        ReceivingVoucherAllocation.voucher_id == voucher.id
    )
    has_receivings = (
        received_quantity_pairs > 0
        or has_receivings_q.first() is not None
        or has_alloc_q.first() is not None
    )

    has_payments = len(voucher.payments) > 0

    status_str = voucher_status(
        total_quantity_pairs=total_quantity_pairs,
        received_quantity_pairs=received_quantity_pairs,
        lost_quantity_pairs=lost_quantity_pairs,
        balance_due=balance_due,
        has_shipments=has_shipments,
    )
    return status_str, has_shipments, has_receivings, has_payments


def _resolve_customer_id(db: Session, customer_id: str | None, customer_name: str) -> str | None:
    if customer_id:
        customer = db.get(WholesaleCustomer, customer_id)
        if customer is not None:
            return customer.id
    name = (customer_name or "").strip()
    if not name:
        return None
    row = (
        db.query(WholesaleCustomer.id)
        .filter(func.lower(func.trim(WholesaleCustomer.name)) == name.casefold())
        .first()
    )
    return row[0] if row is not None else None


def _line(db: Session, line_in) -> SupplierVoucherLine:
    color_breakdown = line_in.color_breakdown.strip()
    problem = color_qty_problem(color_breakdown)
    if problem:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, problem)
    currency_code, buying_price, original_buying_price, exchange_rate = resolve_money(
        line_in.currency_code, line_in.buying_price, line_in.original_buying_price, line_in.exchange_rate,
    )
    sell_code_in = getattr(line_in, "selling_currency_code", "MMK") or "MMK"
    sell_amt_in = getattr(line_in, "selling_price", None)
    sell_orig_in = getattr(line_in, "original_selling_price", None)
    sell_rate_in = getattr(line_in, "selling_exchange_rate", None)
    if sell_code_in.strip().upper() == "MMK" and sell_amt_in is None:
        sell_amt_in = 0
    selling_currency_code, selling_price, original_selling_price, selling_exchange_rate = resolve_money(
        sell_code_in, sell_amt_in, sell_orig_in, sell_rate_in,
    )
    customer_name = (getattr(line_in, "customer_name", "") or "").strip()
    customer_id = _resolve_customer_id(db, getattr(line_in, "customer_id", None), customer_name)
    delivered_pairs = getattr(line_in, "delivered_quantity_pairs", None)
    color_override = bool(getattr(line_in, "color_override", False))

    product = get_or_create_product(
        db, line_in.stock_code, line_in.description, line_in.product_group, line_in.unit, line_in.unit_conversions,
        line_in.inventory_groups,
    )
    inventory_groups = transaction_product_groups(product, line_in.inventory_groups, line_in.product_group)
    inventory_group = inventory_groups[0]
    return SupplierVoucherLine(
        stock_code=product.stock_code if product is not None else line_in.stock_code.strip().upper(),
        display_stock_code=display_stock_code_for(product, line_in.display_stock_code, line_in.stock_code, db=db),
        description=product.description if product is not None else line_in.description.strip(),
        product_group=legacy_product_group(inventory_group), inventory_group=inventory_group,
        inventory_groups=inventory_groups,
        color_breakdown=color_breakdown, colors=colors_as_json(color_breakdown),
        unit=line_in.unit, unit_conversions=line_in.unit_conversions,
        quantity_pairs=color_qty_pairs(color_breakdown, line_in.unit, line_in.unit_conversions),
        buying_price=buying_price, currency_code=currency_code,
        original_buying_price=original_buying_price, exchange_rate=exchange_rate,
        customer_id=customer_id, customer_name=customer_name,
        selling_price=selling_price, selling_currency_code=selling_currency_code,
        original_selling_price=original_selling_price, selling_exchange_rate=selling_exchange_rate,
        delivered_quantity_pairs=delivered_pairs if delivered_pairs is not None else 0,
        color_override=color_override,
    )


def _check_no_duplicate_stock_codes(db: Session, lines) -> None:
    # Allow the same stock code on a voucher when assigned to different customers;
    # within the same customer (or stock), keep one line per stock code.
    seen = {
        (canonical_stock_code(db, line.stock_code).lower(), (getattr(line, "customer_name", "") or "").strip().lower())
        for line in lines
    }
    if len(seen) != len(lines):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "Each stock code can only appear once per customer on a voucher",
        )


def _discount_rate(payload) -> float | None:
    """The rate a Baht discount was entered with; nothing for any other kind of discount."""
    if payload.discount_kind == "baht" and payload.discount_value:
        return payload.discount_exchange_rate
    return None


def _assert_supplier_active(db: Session, supplier_name: str) -> None:
    name = supplier_name.strip()
    if not name:
        return
    # Supplier names are displayed and submitted with their saved spelling.  Older
    # databases may still contain case-variant names (for example, "FootMark" and
    # "Footmark").  Looking those up only by a case-insensitive comparison made the
    # result depend on database row order, so an inactive legacy record could block
    # the active supplier the user actually selected.
    supplier = (
        db.query(WholesaleSupplier)
        .filter(WholesaleSupplier.name == name)
        .first()
    )
    if supplier is None:
        supplier = (
            db.query(WholesaleSupplier)
            .filter(func.lower(WholesaleSupplier.name) == name.casefold())
            .order_by(WholesaleSupplier.active.desc(), WholesaleSupplier.created_at)
            .first()
        )
    if supplier is not None and not supplier.active:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            f"Supplier '{name}' is deactivated and cannot be used on vouchers.",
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
                f"Product '{code}' is deactivated and cannot be added to a supplier voucher.",
            )


def _resolve_supplier_id(db: Session, supplier_id: str | None, supplier_name: str) -> str | None:
    if supplier_id:
        supplier = db.get(WholesaleSupplier, supplier_id)
        if supplier is not None:
            return supplier.id
    name = supplier_name.strip()
    if not name:
        return None
    row = (
        db.query(WholesaleSupplier.id)
        .filter(func.lower(func.trim(WholesaleSupplier.name)) == name.casefold())
        .first()
    )
    return row[0] if row is not None else None


def create_voucher(
    db: Session,
    branch_id: str | None,
    payload,
    operator_id: str | None = None,
) -> SupplierVoucher:
    _check_no_duplicate_stock_codes(db, payload.lines)
    _assert_supplier_active(db, payload.supplier_name)
    _assert_products_active(db, payload.lines)

    def attempt() -> SupplierVoucher:
        resolved_supplier_id = _resolve_supplier_id(
            db, getattr(payload, "supplier_id", None), payload.supplier_name
        )
        voucher = SupplierVoucher(
            branch_id=branch_id,
            voucher_no=allocate_reference(db, SupplierVoucher.voucher_no, branch_id, "VCH", date.today()),
            supplier_id=resolved_supplier_id,
            supplier_name=payload.supplier_name.strip(),
            voucher_date=payload.voucher_date,
            carrier_name=(payload.carrier_name or "").strip(),
            total_packages=payload.total_packages or 0,
            receiving_gate=(payload.receiving_gate or "").strip(),
            note=(payload.note or "").strip(),
            discount_kind=(payload.discount_kind or "none") if payload.discount_value else "none",
            discount_value=payload.discount_value or 0,
            discount_exchange_rate=_discount_rate(payload),
            lines=[_line(db, line) for line in payload.lines],
        )
        db.add(voucher)
        db.flush()
        for line, line_in in zip(voucher.lines, payload.lines):
            if line_in.for_order_lines:
                set_voucher_line_links(db, line, line_in.for_order_lines, branch_id)
        record_audit_log(
            db,
            branch_id=branch_id,
            entity_type="voucher",
            entity_id=voucher.id,
            action="create",
            operator_id=operator_id,
            summary=f"Created supplier voucher {voucher.voucher_no} for {voucher.supplier_name}",
            payload={
                "voucher_no": voucher.voucher_no,
                "supplier_name": voucher.supplier_name,
                "line_count": len(voucher.lines),
            },
        )
        from app.wholesale.services.receiving_allocations import reconcile_receiving_allocations
        reconcile_receiving_allocations(db, branch_id, {line.stock_code for line in voucher.lines})
        db.commit()
        return _load(db, voucher.id, branch_id)

    return retry_on_reference_collision(db, attempt)


def update_voucher(
    db: Session,
    voucher_id: str,
    branch_id: str | None,
    payload,
    operator_id: str | None = None,
) -> SupplierVoucher:
    _check_no_duplicate_stock_codes(db, payload.lines)
    voucher = _load(db, voucher_id, branch_id)
    assert_expected_version(voucher, getattr(payload, "version_id", None))
    if voucher.supplier_name.strip().casefold() != payload.supplier_name.strip().casefold():
        _assert_supplier_active(db, payload.supplier_name)
    def _line_key(line_obj) -> tuple[str, str]:
        return (
            canonical_stock_code(db, line_obj.stock_code),
            (getattr(line_obj, "customer_name", "") or "").strip().casefold(),
        )

    existing_stock_codes = {canonical_stock_code(db, line.stock_code) for line in voucher.lines}
    _assert_products_active(db, payload.lines, existing_stock_codes=existing_stock_codes)
    status_str, has_shipments, has_receivings, has_payments = voucher_lifecycle_info(db, voucher, branch_id)
    assert_can_perform_voucher_action(
        VoucherAction.EDIT,
        status_str,
        has_shipments=has_shipments,
        has_receivings=has_receivings,
        has_payments=has_payments,
    )

    received_by_stock = received_pairs_by_voucher_stock(db, [voucher.voucher_no], branch_id)
    replacement_lines = [_line(db, line) for line in payload.lines]
    new_quantities: dict[str, int] = defaultdict(int)
    new_line_quantities: dict[tuple[str, str], int] = {}
    for line in replacement_lines:
        c_code = canonical_stock_code(db, line.stock_code)
        new_quantities[c_code] += line.quantity_pairs
        new_line_quantities[_line_key(line)] = line.quantity_pairs

    for (v_no, stock_code), rec_pairs in received_by_stock.items():
        if v_no == voucher.voucher_no and rec_pairs > 0:
            canonical_stock = canonical_stock_code(db, stock_code)
            if new_quantities.get(canonical_stock, 0) < rec_pairs:
                raise HTTPException(
                    status.HTTP_422_UNPROCESSABLE_CONTENT,
                    f"Cannot reduce quantity of '{stock_code}' below already received quantity ({rec_pairs} pairs). "
                    f"Resolution: To lower this item to {new_quantities.get(canonical_stock, 0)} pairs, "
                    f"adjust or delete the corresponding gate receiving packages first.",
                )

    existing_lines = {_line_key(line): line for line in voucher.lines}
    existing_losses = {_line_key(line): line.lost_quantity_pairs for line in voucher.lines}
    line_ids = [line.id for line in voucher.lines if line.id]
    line_id_set = set(line_ids)
    delivered_movements_by_line: dict[str, int] = defaultdict(int)
    if line_ids:
        for mov in (
            db.query(WholesaleStockMovement)
            .filter(
                (WholesaleStockMovement.voucher_line_id.in_(line_ids))
                | (WholesaleStockMovement.source_voucher_line_id.in_(line_ids))
            )
            .all()
        ):
            if mov.voucher_line_id and mov.voucher_line_id in line_id_set:
                delivered_movements_by_line[mov.voucher_line_id] += max(0, mov.quantity_pairs)
            if (
                mov.source_voucher_line_id
                and mov.source_voucher_line_id in line_id_set
                and mov.source_voucher_line_id != mov.voucher_line_id
            ):
                delivered_movements_by_line[mov.source_voucher_line_id] += max(0, mov.quantity_pairs)

    for line_key, ex_line in existing_lines.items():
        delivered_pairs = max(ex_line.delivered_quantity_pairs or 0, delivered_movements_by_line.get(ex_line.id, 0))
        if delivered_pairs > 0 and new_line_quantities.get(line_key, 0) < delivered_pairs:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT,
                f"Cannot reduce or remove '{ex_line.stock_code}' for '{ex_line.customer_name or 'Stock'}' below already delivered quantity ({delivered_pairs} pairs). "
                "Resolution: Undo or delete the corresponding warehouse deliveries first.",
            )

    link_snapshot = voucher_links_snapshot(voucher, db)
    if getattr(payload, "supplier_id", None) is not None or voucher.supplier_id is None:
        voucher.supplier_id = _resolve_supplier_id(
            db, getattr(payload, "supplier_id", None), payload.supplier_name
        )
    voucher.supplier_name = payload.supplier_name.strip()
    voucher.voucher_date = payload.voucher_date
    if payload.carrier_name is not None:
        voucher.carrier_name = payload.carrier_name.strip()
    if payload.total_packages is not None:
        voucher.total_packages = payload.total_packages
    if payload.receiving_gate is not None:
        old_gate = (voucher.receiving_gate or "").strip()
        new_gate = payload.receiving_gate.strip()
        voucher.receiving_gate = new_gate
        if new_gate and new_gate != old_gate:
            received_stop_ids = {
                row[0]
                for row in (
                    db.query(Receiving.stop_id)
                    .filter(
                        Receiving.voucher_no == voucher.voucher_no,
                        Receiving.branch_id == voucher.branch_id,
                        Receiving.stop_id.isnot(None),
                    )
                    .all()
                )
            }
            has_existing_receiving = bool(received_stop_ids) or (
                db.query(Receiving.id)
                .filter(
                    Receiving.voucher_no == voucher.voucher_no,
                    Receiving.branch_id == voucher.branch_id,
                )
                .first()
                is not None
            )
            if not has_existing_receiving:
                shipments = (
                    db.query(Shipment)
                    .options(selectinload(Shipment.stops))
                    .filter(
                        Shipment.voucher_no == voucher.voucher_no,
                        Shipment.branch_id == voucher.branch_id,
                    )
                    .all()
                )
                for shp in shipments:
                    gate_stops = [s for s in shp.stops if s.is_gate and s.id not in received_stop_ids]
                    for gs in gate_stops:
                        if not gs.stop_name or gs.stop_name.strip() == old_gate or len(gate_stops) == 1:
                            gs.stop_name = new_gate
    if payload.note is not None:
        voucher.note = payload.note.strip()
    if payload.discount_kind is not None or payload.discount_value is not None:
        value = payload.discount_value or 0
        voucher.discount_kind = (payload.discount_kind or "none") if value else "none"
        voucher.discount_value = value
        voucher.discount_exchange_rate = _discount_rate(payload)
    final_lines: list[SupplierVoucherLine] = []
    for line in replacement_lines:
        l_key = _line_key(line)
        lost_qty = min(existing_losses.get(l_key, 0), line.quantity_pairs)
        ex_line = existing_lines.get(l_key)
        if ex_line is not None and delivered_movements_by_line.get(ex_line.id, 0) > 0:
            # Preserve the existing line primary key when WholesaleStockMovement rows reference it.
            ex_line.stock_code = line.stock_code
            ex_line.display_stock_code = line.display_stock_code
            ex_line.description = line.description
            ex_line.product_group = line.product_group
            ex_line.inventory_group = line.inventory_group
            ex_line.inventory_groups = line.inventory_groups
            ex_line.color_breakdown = line.color_breakdown
            ex_line.colors = line.colors
            ex_line.unit = line.unit
            ex_line.unit_conversions = line.unit_conversions
            ex_line.quantity_pairs = line.quantity_pairs
            ex_line.buying_price = line.buying_price
            ex_line.currency_code = line.currency_code
            ex_line.original_buying_price = line.original_buying_price
            ex_line.exchange_rate = line.exchange_rate
            ex_line.customer_id = line.customer_id
            ex_line.customer_name = line.customer_name
            ex_line.selling_price = line.selling_price
            ex_line.selling_currency_code = line.selling_currency_code
            ex_line.original_selling_price = line.original_selling_price
            ex_line.selling_exchange_rate = line.selling_exchange_rate
            ex_line.color_override = line.color_override
            ex_line.lost_quantity_pairs = lost_qty
            final_lines.append(ex_line)
        else:
            line.lost_quantity_pairs = lost_qty
            if ex_line is not None:
                line.delivered_quantity_pairs = min(
                    ex_line.delivered_quantity_pairs or 0,
                    line.quantity_pairs,
                )
            final_lines.append(line)
    voucher.lines = final_lines
    restore_voucher_links(final_lines, link_snapshot, voucher.branch_id, db)
    new_total = voucher_totals(voucher)["total"]
    paid = voucher_totals(voucher)["paid"]
    if round(paid, 2) > round(new_total, 2) and round(paid) > round(new_total):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            f"Voucher total cannot be less than already recorded payments. New total is {new_total:,.0f} MMK but {paid:,.0f} MMK was already paid. "
            "Resolution: Remove or adjust excess payments in the Payments & costs tab before lowering voucher lines or prices.",
        )
    voucher.updated_at = func.now()

    record_audit_log(
        db,
        branch_id=voucher.branch_id,
        entity_type="voucher",
        entity_id=voucher.id,
        action="edit",
        operator_id=operator_id,
        summary=f"Updated supplier voucher {voucher.voucher_no}",
        payload={
            "voucher_no": voucher.voucher_no,
            "supplier_name": voucher.supplier_name,
            "line_count": len(voucher.lines),
        },
    )
    touched_codes = existing_stock_codes | {canonical_stock_code(db, line.stock_code) for line in final_lines}
    from app.wholesale.services.receiving_allocations import reconcile_receiving_allocations
    db.flush()
    reconcile_receiving_allocations(db, voucher.branch_id, touched_codes)
    try:
        db.commit()
    except StaleDataError:
        db.rollback()
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "Voucher was modified by another request. Please refresh and try again.",
        )
    return _load(db, voucher_id, branch_id)


def set_line_order_links(db: Session, line_id: str, branch_id: str | None, links) -> SupplierVoucher:
    line = db.get(SupplierVoucherLine, line_id)
    voucher = db.get(SupplierVoucher, line.voucher_id) if line else None
    if line is None or voucher is None or (branch_id is not None and voucher.branch_id != branch_id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Voucher line not found")
    set_voucher_line_links(db, line, links, branch_id)
    db.commit()
    return _load(db, voucher.id, branch_id)


def update_line_selling_price(
    db: Session,
    line_id: str,
    branch_id: str | None,
    payload,
    operator_id: str = "",
    *,
    commit: bool = True,
) -> SupplierVoucher:
    line = (
        db.query(SupplierVoucherLine)
        .filter(SupplierVoucherLine.id == line_id)
        .with_for_update()
        .first()
    )
    voucher = db.get(SupplierVoucher, line.voucher_id) if line else None
    if line is None or voucher is None or (branch_id is not None and voucher.branch_id != branch_id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Voucher line not found")

    sell_code_in = (getattr(payload, "selling_currency_code", "MMK") or "MMK").strip()
    sell_amt_in = getattr(payload, "selling_price", None)
    sell_orig_in = getattr(payload, "original_selling_price", None)
    sell_rate_in = getattr(payload, "selling_exchange_rate", None)
    if sell_code_in.upper() == "MMK" and sell_amt_in is None:
        sell_amt_in = 0
    selling_currency_code, selling_price, original_selling_price, selling_exchange_rate = resolve_money(
        sell_code_in, sell_amt_in, sell_orig_in, sell_rate_in,
    )
    line.selling_currency_code = selling_currency_code
    line.selling_price = selling_price
    line.original_selling_price = original_selling_price
    line.selling_exchange_rate = selling_exchange_rate
    voucher.updated_at = func.now()
    record_audit_log(
        db,
        branch_id=voucher.branch_id,
        entity_type="voucher",
        entity_id=voucher.id,
        action="update_line_selling_price",
        operator_id=operator_id,
        summary=f"Updated selling price for {line.stock_code} ({line.customer_name or 'Company Stock'}) to {selling_price} MMK",
        payload={
            "voucher_line_id": line.id,
            "selling_currency_code": selling_currency_code,
            "selling_price": float(selling_price),
        },
    )
    if commit:
        db.commit()
        return _load(db, voucher.id, branch_id)
    return voucher


def update_line_product_meta(
    db: Session,
    line_id: str,
    branch_id: str | None,
    payload,
    operator_id: str = "",
) -> SupplierVoucher:
    line = (
        db.query(SupplierVoucherLine)
        .filter(SupplierVoucherLine.id == line_id)
        .with_for_update()
        .first()
    )
    voucher = db.get(SupplierVoucher, line.voucher_id) if line else None
    if line is None or voucher is None or (branch_id is not None and voucher.branch_id != branch_id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Voucher line not found")

    product = product_for_stock_code(db, line.stock_code)
    if getattr(payload, "display_stock_code", None) is not None:
        line.display_stock_code = display_stock_code_for(
            product, payload.display_stock_code, line.stock_code, db=db
        )
    if (
        getattr(payload, "inventory_groups", None) is not None
        or getattr(payload, "product_group", None) is not None
    ):
        fallback_group = getattr(payload, "product_group", None) or stored_inventory_group(line)
        next_groups = transaction_product_groups(
            product, getattr(payload, "inventory_groups", None), fallback_group
        )
        line.inventory_groups = next_groups
        line.inventory_group = next_groups[0]
        line.product_group = legacy_product_group(next_groups[0])

    voucher.updated_at = func.now()
    record_audit_log(
        db,
        branch_id=voucher.branch_id,
        entity_type="voucher",
        entity_id=voucher.id,
        action="update_line_product_meta",
        operator_id=operator_id,
        summary=f"Updated product metadata for {line.stock_code} ({line.customer_name or 'Company Stock'})",
        payload={
            "voucher_line_id": line.id,
            "display_stock_code": line.display_stock_code,
            "inventory_groups": line.inventory_groups,
        },
    )
    db.commit()
    return _load(db, voucher.id, branch_id)


def get_voucher_delete_impact(
    db: Session,
    voucher_id: str,
    branch_id: str | None,
) -> dict:
    voucher = _load(db, voucher_id, branch_id)
    from app.wholesale.services.stock_records import stock_records

    # 1. Receivings
    receivings = (
        db.query(Receiving)
        .filter(
            Receiving.voucher_no == voucher.voucher_no,
            Receiving.branch_id == voucher.branch_id,
        )
        .all()
    )

    received_pairs_by_code: dict[str, int] = defaultdict(int)
    for r in receivings:
        for p in r.packages:
            if p.opened:
                for item in p.items:
                    canonical = canonical_stock_code(db, item.stock_code)
                    received_pairs_by_code[canonical] += max(0, item.quantity_pairs)

    # 2. Shipments
    shipments = (
        db.query(Shipment)
        .filter(
            Shipment.voucher_no == voucher.voucher_no,
            Shipment.branch_id == voucher.branch_id,
        )
        .all()
    )

    # 3. Payments
    payments = [
        {
            "id": p.id,
            "amount": float(p.amount),
            "currency_code": p.currency_code,
            "direction": p.direction,
            "paid_on": str(p.paid_on),
            "note": p.note or "",
        }
        for p in voucher.payments
    ]

    # 4. Supply links
    line_ids = [line.id for line in voucher.lines]
    supply_links = (
        db.query(SupplyLink)
        .filter(SupplyLink.voucher_line_id.in_(line_ids))
        .all()
        if line_ids
        else []
    )

    from app.wholesale.models.entities import ShipmentStop
    from app.wholesale.services.write_offs import write_off_to_dict

    shipment_ids = [shipment.id for shipment in shipments]
    stop_ids = (
        [stop_id for stop_id, in db.query(ShipmentStop.id).filter(ShipmentStop.shipment_id.in_(shipment_ids))]
        if shipment_ids
        else []
    )
    history = db.query(WholesaleWriteOff).filter(
        WholesaleWriteOff.branch_id == voucher.branch_id,
        or_(
            and_(WholesaleWriteOff.reference_type == "voucher", WholesaleWriteOff.reference_id == voucher.id),
            and_(WholesaleWriteOff.subject_type == "voucher_line", WholesaleWriteOff.subject_id.in_(line_ids)),
            and_(WholesaleWriteOff.subject_type == "shipment", WholesaleWriteOff.subject_id.in_(shipment_ids)),
            and_(WholesaleWriteOff.subject_type == "shipment_leg", WholesaleWriteOff.subject_id.in_(stop_ids)),
            and_(WholesaleWriteOff.reference_type == "shipment", WholesaleWriteOff.reference_id.in_(shipment_ids)),
        ),
    ).all()
    current_stocks = {r["stock_code"]: r["on_hand_pairs"] for r in stock_records(db, voucher.branch_id)}
    blocking_reasons: list[str] = []
    stock_rollbacks = []
    if history:
        blocking_reasons.append("This voucher has recorded issues or quantity changes and cannot be permanently deleted.")

    deliveries = db.query(WholesaleStockMovement).filter(
        or_(
            WholesaleStockMovement.voucher_line_id.in_(line_ids),
            WholesaleStockMovement.source_voucher_line_id.in_(line_ids),
        ),
    ).all()
    voucher_delivery_pairs = sum(max(0, movement.quantity_pairs) for movement in deliveries)
    if deliveries:
        blocking_reasons.append(
            f"Cannot delete voucher: {voucher_delivery_pairs} pairs have already been delivered or sold from this voucher."
        )

    for code, pairs_to_remove in received_pairs_by_code.items():
        if pairs_to_remove <= 0:
            continue
        current_on_hand = current_stocks.get(code, 0)
        remaining = current_on_hand - pairs_to_remove
        stock_rollbacks.append({
            "stock_code": code,
            "pairs_to_remove": pairs_to_remove,
            "current_on_hand": current_on_hand,
            "remaining_on_hand": remaining,
        })
        if remaining < 0:
            blocking_reasons.append(
                f"Cannot delete voucher: {abs(remaining)} pairs of product '{code}' have already been shipped/delivered to customers. Rolling back {pairs_to_remove} received pairs would result in negative on-hand stock ({remaining} pairs)."
            )

    can_delete = len(blocking_reasons) == 0

    return {
        "voucher_no": voucher.voucher_no,
        "supplier_name": voucher.supplier_name,
        "can_delete": can_delete,
        "blocking_reasons": blocking_reasons,
        "lines_count": len(voucher.lines),
        "total_ordered_pairs": sum(line.quantity_pairs for line in voucher.lines),
        "receivings": [
            {
                "receiving_no": r.receiving_no,
                "received_date": str(r.received_on),
                "packages_count": len(r.packages),
                "total_quantity_pairs": r.total_quantity_pairs,
            }
            for r in receivings
        ],
        "shipments": [
            {
                "shipment_no": s.shipment_no,
                "sent_date": str(s.sent_on),
                "carrier_name": s.carrier_name,
                "total_packages": s.total_packages,
            }
            for s in shipments
        ],
        "payments": payments,
        "unlinked_order_lines_count": len(supply_links),
        "stock_rollbacks": stock_rollbacks,
        "delivered_movements_count": len(deliveries),
        "delivered_pairs": voucher_delivery_pairs,
        "write_offs": [write_off_to_dict(entry) for entry in history],
    }


def delete_voucher(
    db: Session,
    voucher_id: str,
    branch_id: str | None,
    operator_id: str | None = None,
    cascade: bool = False,
) -> None:
    from app.wholesale.services.inventory import _lock_stock_codes

    voucher = _load(db, voucher_id, branch_id)
    _lock_stock_codes(db, voucher.branch_id, [line.stock_code for line in voucher.lines])
    impact = get_voucher_delete_impact(db, voucher_id, branch_id)
    if not impact["can_delete"]:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            "; ".join(impact["blocking_reasons"]),
        )
    if not cascade:
        status_str, has_shipments, has_receivings, has_payments = voucher_lifecycle_info(db, voucher, branch_id)
        assert_can_perform_voucher_action(
            VoucherAction.DELETE,
            status_str,
            has_shipments=has_shipments,
            has_receivings=has_receivings,
            has_payments=has_payments,
        )
    else:
        line_ids = [line.id for line in voucher.lines]

        # 1. Unlink supply links
        if line_ids:
            db.query(SupplyLink).filter(SupplyLink.voucher_line_id.in_(line_ids)).delete(synchronize_session=False)

        # 2. Delete linked stock transfers (RESTRICT FK on voucher_id)
        transfers = db.query(StockTransfer).filter(StockTransfer.voucher_id == voucher.id).all()
        for t in transfers:
            db.delete(t)
        db.flush()

        # 3. Delete linked receivings (delete receivings before shipments due to RESTRICT FK)
        receivings = (
            db.query(Receiving)
            .filter(
                Receiving.voucher_no == voucher.voucher_no,
                Receiving.branch_id == voucher.branch_id,
            )
            .all()
        )
        for r in receivings:
            db.delete(r)
        db.flush()

        # 4. Delete linked shipments
        shipments = (
            db.query(Shipment)
            .filter(
                Shipment.voucher_no == voucher.voucher_no,
                Shipment.branch_id == voucher.branch_id,
            )
            .all()
        )
        for s in shipments:
            db.delete(s)
        db.flush()

    record_audit_log(
        db,
        branch_id=voucher.branch_id,
        entity_type="voucher",
        entity_id=voucher.id,
        action="delete",
        operator_id=operator_id,
        summary=f"Permanently deleted supplier voucher {voucher.voucher_no} (cascade={cascade})",
        payload={
            "voucher_no": voucher.voucher_no,
            "supplier_name": voucher.supplier_name,
            "cascade": cascade,
        },
    )
    freed_codes = {line.stock_code for line in voucher.lines if line.stock_code}
    db.delete(voucher)
    db.flush()
    if freed_codes:
        from app.wholesale.services.receiving_allocations import reconcile_receiving_allocations
        reconcile_receiving_allocations(db, voucher.branch_id, freed_codes)
    db.commit()


def add_payment(
    db: Session,
    voucher_id: str,
    branch_id: str | None,
    user_id: str,
    payload,
) -> WholesalePayment:
    voucher = _load(db, voucher_id, branch_id)
    status_str, has_shipments, has_receivings, has_payments = voucher_lifecycle_info(db, voucher, branch_id)
    assert_can_perform_voucher_action(
        VoucherAction.ADD_PAYMENT,
        status_str,
        has_shipments=has_shipments,
        has_receivings=has_receivings,
        has_payments=has_payments,
    )
    direction = getattr(payload, "direction", "supplier") or "supplier"
    customer_name = (getattr(payload, "customer_name", "") or "").strip() if direction == "customer" else ""
    customer_id = (
        _resolve_customer_id(db, getattr(payload, "customer_id", None), customer_name)
        if direction == "customer"
        else None
    )
    if direction == "customer":
        total = voucher_customer_totals(voucher)["total"]
        paid = sum(
            float(p.amount)
            for p in voucher.payments
            if getattr(p, "direction", "supplier") == "customer"
        )
    else:
        total = voucher_totals(voucher)["total"]
        paid = sum(
            float(p.amount)
            for p in voucher.payments
            if getattr(p, "direction", "supplier") != "customer"
        )
    code, kyat, original, rate = resolve_money(
        payload.currency_code, payload.amount, payload.original_amount, payload.exchange_rate
    )
    if kyat <= 0:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Payment must be greater than zero")
    if round(paid + float(kyat), 2) > round(total, 2) and round(paid + float(kyat)) > round(total):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "Customer payment cannot exceed the voucher customer total"
            if direction == "customer"
            else "Payment cannot exceed the voucher balance",
        )
    raw_urls = getattr(payload, "image_urls", None) or []
    raw_url = getattr(payload, "image_url", None)
    urls: list[str] = [u.strip() for u in raw_urls if isinstance(u, str) and u.strip()]
    if not urls and raw_url and raw_url.strip():
        urls = [raw_url.strip()]
    primary_url = urls[0] if urls else None

    payment = WholesalePayment(
        branch_id=voucher.branch_id,
        voucher_id=voucher.id,
        direction=direction,
        customer_id=customer_id,
        customer_name=customer_name,
        paid_on=payload.paid_on,
        amount=kyat,
        currency_code=code,
        original_amount=original,
        exchange_rate=rate,
        image_url=primary_url,
        image_urls=urls,
        note=payload.note.strip(),
        recorded_by_user_id=user_id,
    )
    voucher.updated_at = func.now()
    db.add(payment)
    record_audit_log(
        db,
        branch_id=voucher.branch_id,
        entity_type="voucher",
        entity_id=voucher.id,
        action="add_payment",
        operator_id=user_id,
        summary=f"Added payment {kyat} to voucher {voucher.voucher_no}",
        payload={
            "amount": float(kyat),
            "paid_on": str(payload.paid_on),
            "voucher_no": voucher.voucher_no,
        },
    )
    db.commit()
    db.refresh(payment)
    return payment


def update_payment(
    db: Session,
    voucher_id: str,
    payment_id: str,
    branch_id: str | None,
    operator_id: str | None,
    payload,
) -> WholesalePayment:
    voucher = _load(db, voucher_id, branch_id)
    status_str, has_shipments, has_receivings, has_payments = voucher_lifecycle_info(db, voucher, branch_id)
    assert_can_perform_voucher_action(
        VoucherAction.ADD_PAYMENT,
        status_str,
        has_shipments=has_shipments,
        has_receivings=has_receivings,
        has_payments=has_payments,
    )
    payment = next((entry for entry in voucher.payments if entry.id == payment_id), None)
    if payment is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Payment not found")
    direction = getattr(payload, "direction", getattr(payment, "direction", "supplier")) or "supplier"
    customer_name = (getattr(payload, "customer_name", "") or "").strip() if direction == "customer" else ""
    customer_id = (
        _resolve_customer_id(db, getattr(payload, "customer_id", None), customer_name)
        if direction == "customer"
        else None
    )
    if direction == "customer":
        total = voucher_customer_totals(voucher)["total"]
        paid_elsewhere = sum(
            float(entry.amount)
            for entry in voucher.payments
            if entry.id != payment_id and getattr(entry, "direction", "supplier") == "customer"
        )
    else:
        total = voucher_totals(voucher)["total"]
        paid_elsewhere = sum(
            float(entry.amount)
            for entry in voucher.payments
            if entry.id != payment_id and getattr(entry, "direction", "supplier") != "customer"
        )
    code, kyat, original, rate = resolve_money(
        payload.currency_code, payload.amount, payload.original_amount, payload.exchange_rate
    )
    if kyat <= 0:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Payment must be greater than zero")
    if round(paid_elsewhere + float(kyat), 2) > round(total, 2) and round(paid_elsewhere + float(kyat)) > round(total):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "Customer payment cannot exceed the voucher customer total"
            if direction == "customer"
            else "Payment cannot exceed the voucher balance",
        )
    before = {"amount": float(payment.amount), "paid_on": str(payment.paid_on), "note": payment.note}
    payment.direction = direction
    payment.customer_id = customer_id
    payment.customer_name = customer_name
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
    voucher.updated_at = func.now()
    record_audit_log(
        db,
        branch_id=voucher.branch_id,
        entity_type="voucher",
        entity_id=voucher.id,
        action="update_payment",
        operator_id=operator_id,
        summary=f"Changed payment on voucher {voucher.voucher_no}",
        payload={
            "payment_id": payment.id,
            "voucher_no": voucher.voucher_no,
            "before": before,
            "after": {"amount": float(kyat), "paid_on": str(payload.paid_on), "note": payment.note},
        },
    )
    db.commit()
    db.refresh(payment)
    return payment


def list_customer_payments(
    db: Session,
    branch_id: str | None,
    customer_name: str | None = None,
) -> list[WholesalePayment]:
    """Return all customer-direction payments (both standalone running-ledger and legacy voucher-linked)."""
    query = db.query(WholesalePayment).filter(
        WholesalePayment.direction == "customer", WholesalePayment.order_id.is_(None)
    )
    if branch_id is not None:
        query = query.filter(customer_payment_branch_filter(db, branch_id))
    clean = (customer_name or "").strip().casefold()
    if clean:
        query = query.filter(func.lower(func.trim(WholesalePayment.customer_name)) == clean)
    return query.order_by(WholesalePayment.paid_on.desc(), WholesalePayment.created_at.desc()).all()


def add_customer_payment(
    db: Session,
    branch_id: str | None,
    user_id: str,
    payload,
) -> WholesalePayment:
    """Record a standalone customer running-ledger payment (`voucher_id = None`).

    Customer payments do not have to match individual supplier vouchers or dates; lump sums,
    advance deposits, and partial payments credit directly to the customer's running account.
    """
    customer_name = (payload.customer_name or "").strip()
    if not customer_name:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Customer name is required.")
    customer_id = _resolve_customer_id(db, getattr(payload, "customer_id", None), customer_name)

    code, kyat, original, rate = resolve_money(
        payload.currency_code, payload.amount, payload.original_amount, payload.exchange_rate
    )
    if kyat <= 0:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Payment must be greater than zero")

    raw_urls = getattr(payload, "image_urls", None) or []
    raw_url = getattr(payload, "image_url", None)
    urls: list[str] = [u.strip() for u in raw_urls if isinstance(u, str) and u.strip()]
    if not urls and raw_url and raw_url.strip():
        urls = [raw_url.strip()]
    primary_url = urls[0] if urls else None

    payment = WholesalePayment(
        branch_id=branch_id,
        voucher_id=None,
        order_id=None,
        direction="customer",
        customer_id=customer_id,
        customer_name=customer_name,
        paid_on=payload.paid_on,
        amount=kyat,
        currency_code=code,
        original_amount=original,
        exchange_rate=rate,
        image_url=primary_url,
        image_urls=urls,
        note=payload.note.strip(),
        recorded_by_user_id=user_id,
    )
    db.add(payment)
    db.flush()
    record_audit_log(
        db,
        branch_id=branch_id,
        entity_type="customer",
        entity_id=customer_id or customer_name,
        action="add_customer_payment",
        operator_id=user_id,
        summary=f"Collected {kyat} from {customer_name}",
        payload={
            "payment_id": payment.id,
            "amount": float(kyat),
            "paid_on": str(payload.paid_on),
            "customer_name": customer_name,
        },
    )
    db.commit()
    db.refresh(payment)
    return payment


def delete_customer_payment(
    db: Session,
    payment_id: str,
    branch_id: str | None,
    operator_id: str | None = None,
) -> None:
    """Delete a customer payment (standalone or legacy voucher-linked)."""
    payment = db.get(WholesalePayment, payment_id)
    if (
        payment is None
        or getattr(payment, "direction", "supplier") != "customer"
        or (branch_id is not None and payment.branch_id not in (branch_id, None))
    ):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Customer payment not found")
    record_audit_log(
        db,
        branch_id=payment.branch_id,
        entity_type="customer",
        entity_id=payment.customer_id or payment.customer_name or payment.id,
        action="delete_customer_payment",
        operator_id=operator_id,
        summary=f"Deleted customer payment {payment.amount} for {payment.customer_name}",
        payload={"payment_id": payment.id, "amount": float(payment.amount)},
    )
    db.delete(payment)
    db.commit()


def update_customer_payment(
    db: Session,
    payment_id: str,
    branch_id: str | None,
    operator_id: str | None,
    payload,
) -> WholesalePayment:
    """Update an existing customer payment's date, currency/amount, note, or slips."""
    payment = db.get(WholesalePayment, payment_id)
    if (
        payment is None
        or getattr(payment, "direction", "supplier") != "customer"
        or (branch_id is not None and payment.branch_id not in (branch_id, None))
    ):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Customer payment not found")

    code, kyat, original, rate = resolve_money(
        payload.currency_code, payload.amount, payload.original_amount, payload.exchange_rate
    )
    if kyat <= 0:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Payment must be greater than zero")

    raw_urls = getattr(payload, "image_urls", None) or []
    raw_url = getattr(payload, "image_url", None)
    urls: list[str] = [u.strip() for u in raw_urls if isinstance(u, str) and u.strip()]
    if not urls and raw_url and raw_url.strip():
        urls = [raw_url.strip()]
    primary_url = urls[0] if urls else None

    payment.paid_on = payload.paid_on
    payment.amount = kyat
    payment.currency_code = code
    payment.original_amount = original
    payment.exchange_rate = rate
    payment.image_url = primary_url
    payment.image_urls = urls
    payment.note = (payload.note or "").strip()

    record_audit_log(
        db,
        branch_id=payment.branch_id,
        entity_type="customer",
        entity_id=payment.customer_id or payment.customer_name or payment.id,
        action="update_customer_payment",
        operator_id=operator_id,
        summary=f"Updated customer payment {kyat} MMK for {payment.customer_name}",
        payload={"payment_id": payment.id, "amount": float(kyat), "currency_code": code},
    )
    db.commit()
    db.refresh(payment)
    return payment


def delete_payment(
    db: Session,
    voucher_id: str,
    payment_id: str,
    branch_id: str | None,
    operator_id: str | None = None,
) -> None:
    voucher = _load(db, voucher_id, branch_id)
    status_str, has_shipments, has_receivings, has_payments = voucher_lifecycle_info(db, voucher, branch_id)
    assert_can_perform_voucher_action(
        VoucherAction.DELETE_PAYMENT,
        status_str,
        has_shipments=has_shipments,
        has_receivings=has_receivings,
        has_payments=has_payments,
    )
    payment = next((entry for entry in voucher.payments if entry.id == payment_id), None)
    if payment is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Payment not found")
    voucher.updated_at = func.now()
    record_audit_log(
        db,
        branch_id=voucher.branch_id,
        entity_type="voucher",
        entity_id=voucher.id,
        action="delete_payment",
        operator_id=operator_id,
        summary=f"Deleted payment {payment.amount} from voucher {voucher.voucher_no}",
        payload={
            "amount": float(payment.amount),
            "payment_id": payment.id,
            "voucher_no": voucher.voucher_no,
        },
    )
    db.delete(payment)
    db.commit()


def received_pairs_by_voucher_no(db: Session, voucher_nos: list[str], branch_id: str | None) -> dict[str, int]:
    if not voucher_nos:
        return {}
    result: dict[str, int] = {}
    alloc_q = (
        db.query(
            SupplierVoucher.voucher_no,
            func.coalesce(func.sum(ReceivingVoucherAllocation.quantity_pairs), 0),
        )
        .join(ReceivingVoucherAllocation, ReceivingVoucherAllocation.voucher_id == SupplierVoucher.id)
        .join(ReceivingItem, ReceivingItem.id == ReceivingVoucherAllocation.receiving_item_id)
        .join(ReceivingPackage, ReceivingPackage.id == ReceivingItem.package_id)
        .filter(
            SupplierVoucher.voucher_no.in_(voucher_nos),
            ReceivingPackage.opened.is_(True),
        )
    )
    if branch_id is not None:
        alloc_q = alloc_q.filter(SupplierVoucher.branch_id == branch_id)
    for v_no, pairs in alloc_q.group_by(SupplierVoucher.voucher_no).all():
        result[v_no] = int(pairs)

    # Fallback for unallocated legacy items (e.g. ORM-seeded test rows)
    has_alloc_subq = db.query(ReceivingVoucherAllocation.id).filter(
        ReceivingVoucherAllocation.receiving_item_id == ReceivingItem.id
    ).exists()
    legacy_q = (
        db.query(Receiving.voucher_no, func.coalesce(func.sum(ReceivingItem.quantity_pairs), 0))
        .join(ReceivingPackage, ReceivingPackage.receiving_id == Receiving.id)
        .join(ReceivingItem, ReceivingItem.package_id == ReceivingPackage.id)
        .filter(
            Receiving.voucher_no.in_(voucher_nos),
            ReceivingPackage.opened.is_(True),
            ~has_alloc_subq,
        )
    )
    if branch_id is not None:
        legacy_q = legacy_q.filter(Receiving.branch_id == branch_id)
    for v_no, pairs in legacy_q.group_by(Receiving.voucher_no).all():
        result[v_no] = result.get(v_no, 0) + int(pairs)
    return result


def received_pairs_by_voucher_stock(
    db: Session,
    voucher_nos: list[str],
    branch_id: str | None,
    *,
    code_map: dict[str, str] | None = None,
) -> dict[tuple[str, str], int]:
    """Return opened receiving quantities grouped by voucher and stock code (via allocations
    plus unallocated legacy Receiving fallback)."""
    if not voucher_nos:
        return {}
    alloc_q = (
        db.query(
            SupplierVoucher.voucher_no,
            ReceivingVoucherAllocation.stock_code,
            func.coalesce(func.sum(ReceivingVoucherAllocation.quantity_pairs), 0),
        )
        .join(ReceivingVoucherAllocation, ReceivingVoucherAllocation.voucher_id == SupplierVoucher.id)
        .join(ReceivingItem, ReceivingItem.id == ReceivingVoucherAllocation.receiving_item_id)
        .join(ReceivingPackage, ReceivingPackage.id == ReceivingItem.package_id)
        .filter(
            SupplierVoucher.voucher_no.in_(voucher_nos),
            ReceivingPackage.opened.is_(True),
        )
    )
    if branch_id is not None:
        alloc_q = alloc_q.filter(SupplierVoucher.branch_id == branch_id)
    alloc_rows = alloc_q.group_by(SupplierVoucher.voucher_no, ReceivingVoucherAllocation.stock_code).all()

    has_alloc_subq = db.query(ReceivingVoucherAllocation.id).filter(
        ReceivingVoucherAllocation.receiving_item_id == ReceivingItem.id
    ).exists()
    legacy_q = (
        db.query(
            Receiving.voucher_no,
            ReceivingItem.stock_code,
            func.coalesce(func.sum(ReceivingItem.quantity_pairs), 0),
        )
        .join(ReceivingPackage, ReceivingPackage.receiving_id == Receiving.id)
        .join(ReceivingItem, ReceivingItem.package_id == ReceivingPackage.id)
        .filter(
            Receiving.voucher_no.in_(voucher_nos),
            ReceivingPackage.opened.is_(True),
            ~has_alloc_subq,
        )
    )
    if branch_id is not None:
        legacy_q = legacy_q.filter(Receiving.branch_id == branch_id)
    legacy_rows = legacy_q.group_by(Receiving.voucher_no, ReceivingItem.stock_code).all()

    if (alloc_rows or legacy_rows) and code_map is None:
        code_map = stock_code_identity_map(db)
    code_map = code_map or {}
    code_for = lambda raw: code_map.get(raw.strip().casefold(), raw.strip().upper())
    result: dict[tuple[str, str], int] = defaultdict(int)
    for voucher_no, stock_code, pairs in [*alloc_rows, *legacy_rows]:
        result[(voucher_no, code_for(stock_code))] += int(pairs)
    return dict(result)


def replace_voucher_costs(
    db: Session,
    voucher_id: str,
    branch_id: str | None,
    costs_in,
    operator_id: str | None = None,
) -> SupplierVoucher:
    voucher = _load(db, voucher_id, branch_id)
    # Check if a receiving already exists for this voucher
    receiving = (
        db.query(Receiving)
        .filter(
            Receiving.voucher_no == voucher.voucher_no,
            Receiving.branch_id == voucher.branch_id,
        )
        .first()
    )
    receiving_id = receiving.id if receiving else None

    # Replace costs
    from app.wholesale.services.receivings_service import _cost
    voucher.costs = [_cost(cost, voucher_id=voucher.id) for cost in costs_in]
    if receiving is not None:
        for c in voucher.costs:
            c.receiving_id = receiving.id
        receiving.updated_at = func.now()

    voucher.updated_at = func.now()
    record_audit_log(
        db,
        branch_id=voucher.branch_id,
        entity_type="voucher",
        entity_id=voucher.id,
        action="update_costs",
        operator_id=operator_id,
        summary=f"Updated transportation costs for voucher {voucher.voucher_no}",
        payload={"costs_count": len(voucher.costs)},
    )
    db.commit()
    db.refresh(voucher)
    return voucher
