"""Which customer-order lines a supplier-voucher line was bought for.

A link records intent only ("these 24 pairs of D4001 are for order ORD-…"); stock still
reaches customers through allocation when packages are opened. See SupplyLink.
"""

from fastapi import HTTPException, status
from sqlalchemy.orm import Session

from app.wholesale.models.entities import CustomerOrder, CustomerOrderLine, SupplierVoucherLine, SupplyLink
from app.wholesale.services.master_data import canonical_stock_code, stock_code_identity_map


def set_voucher_line_links(
    db: Session,
    line: SupplierVoucherLine,
    links,
    branch_id: str | None,
) -> None:
    """Replace what one voucher line is for. `links` is [{order_line_id, quantity_pairs}]."""
    total = 0
    seen: set[str] = set()
    wanted: dict[str, int] = {}
    voucher_canonical = canonical_stock_code(db, line.stock_code)
    for entry in links:
        if entry.order_line_id in seen:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "An order line can only be linked once")
        seen.add(entry.order_line_id)
        order_line = db.get(CustomerOrderLine, entry.order_line_id)
        order = db.get(CustomerOrder, order_line.order_id) if order_line else None
        if order_line is None or order is None or (branch_id is not None and order.branch_id != branch_id):
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Order line not found")
        if canonical_stock_code(db, order_line.stock_code).casefold() != voucher_canonical.casefold():
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT,
                f"{order_line.stock_code} on the order is not the same product as {line.stock_code} on the voucher",
            )
        if entry.quantity_pairs <= 0:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Linked quantity must be more than zero")
        total += entry.quantity_pairs
        wanted[order_line.id] = entry.quantity_pairs
    if total > line.quantity_pairs:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "Linked quantity cannot be more than the voucher line's quantity",
        )
    # Change the existing rows in place rather than replacing the whole list: replacing
    # inserts the new rows before deleting the old ones, which trips the unique
    # (voucher line, order line) constraint the moment an existing link is kept.
    for link in list(line.order_links):
        if link.order_line_id in wanted:
            link.quantity_pairs = wanted.pop(link.order_line_id)
        else:
            line.order_links.remove(link)
    for order_line_id, quantity in wanted.items():
        line.order_links.append(
            SupplyLink(
                branch_id=line.voucher.branch_id if line.voucher else branch_id,
                order_line_id=order_line_id,
                quantity_pairs=quantity,
            )
        )


def _snapshot_key(stock_code: str, code_map: dict[str, str] | None) -> str:
    clean = (stock_code or "").strip().upper()
    if code_map is None:
        return clean
    return code_map.get(clean.casefold(), clean)


def voucher_links_snapshot(voucher, db: Session | None = None) -> dict[str, list[tuple[str, int]]]:
    """Taken before an edit replaces every line, so the links can be put back."""
    code_map = stock_code_identity_map(db) if db is not None else None
    snapshot: dict[str, list[tuple[str, int]]] = {}
    for line in voucher.lines:
        key = _snapshot_key(line.stock_code, code_map)
        snapshot.setdefault(key, []).extend(
            (link.order_line_id, link.quantity_pairs) for link in line.order_links
        )
    return snapshot


def restore_voucher_links(
    new_lines,
    snapshot: dict[str, list[tuple[str, int]]],
    branch_id: str | None,
    db: Session | None = None,
) -> None:
    code_map = stock_code_identity_map(db) if db is not None else None
    remaining_snapshot: dict[str, dict[str, int]] = {}
    for key, entries in snapshot.items():
        per_order: dict[str, int] = {}
        for order_line_id, quantity in entries:
            per_order[order_line_id] = per_order.get(order_line_id, 0) + quantity
        remaining_snapshot[key] = per_order

    # Deduct links already retained on lines preserved in place so they are never duplicated.
    for line in new_lines:
        if not line.order_links:
            continue
        key = _snapshot_key(line.stock_code, code_map)
        per_order = remaining_snapshot.get(key, {})
        for existing in list(line.order_links):
            per_order[existing.order_line_id] = max(
                0, per_order.get(existing.order_line_id, 0) - existing.quantity_pairs
            )

    for line in new_lines:
        if line.order_links:
            continue
        key = _snapshot_key(line.stock_code, code_map)
        remaining = line.quantity_pairs
        per_order = remaining_snapshot.get(key, {})
        for order_line_id, quantity in list(per_order.items()):
            kept = min(quantity, remaining)
            if kept <= 0:
                continue
            remaining -= kept
            per_order[order_line_id] = quantity - kept
            line.order_links.append(SupplyLink(branch_id=branch_id, order_line_id=order_line_id, quantity_pairs=kept))


def order_links_snapshot(order, db: Session | None = None) -> dict[str, list[tuple[str, int]]]:
    code_map = stock_code_identity_map(db) if db is not None else None
    snapshot: dict[str, list[tuple[str, int]]] = {}
    for line in order.lines:
        key = _snapshot_key(line.stock_code, code_map)
        snapshot.setdefault(key, []).extend(
            (link.voucher_line_id, link.quantity_pairs) for link in line.voucher_links
        )
    return snapshot


def restore_order_links(
    new_lines,
    snapshot: dict[str, list[tuple[str, int]]],
    branch_id: str | None,
    db: Session | None = None,
) -> None:
    code_map = stock_code_identity_map(db) if db is not None else None
    for line in new_lines:
        key = _snapshot_key(line.stock_code, code_map)
        for voucher_line_id, quantity in snapshot.get(key, []):
            line.voucher_links.append(
                SupplyLink(branch_id=branch_id, voucher_line_id=voucher_line_id, quantity_pairs=quantity)
            )
