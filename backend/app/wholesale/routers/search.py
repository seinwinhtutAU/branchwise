"""Lightweight cross-entity search endpoint for WholesaleSearchModal."""

from typing import Annotated

from fastapi import APIRouter, Depends, Query
from sqlalchemy import func
from sqlalchemy.orm import Session, selectinload

from app.core.security import get_current_app_user
from app.db.session import get_db
from app.models.user import User
from app.wholesale.models.entities import (
    CustomerOrder,
    CustomerOrderLine,
    Shipment,
    SupplierVoucher,
    SupplierVoucherLine,
)
from app.wholesale.models.master_data import (
    WholesaleCustomer,
    WholesaleProduct,
    WholesaleProductIdentity,
    WholesaleProductStockCode,
    WholesaleSupplier,
)
from app.wholesale.routers.common import require_wholesale
from app.wholesale.services.inventory import delivered_pairs_by_order
from app.wholesale.services.master_data import matching_catalog_stock_codes
from app.wholesale.services.money import order_totals, voucher_totals
from app.wholesale.services.orders import order_status

router = APIRouter(prefix="/api/wholesale/search", tags=["wholesale"])


@router.get("")
def search_wholesale(
    q: Annotated[str, Query(max_length=100)] = "",
    limit: Annotated[int, Query(ge=1, le=30)] = 8,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    """Return compact search items across wholesale entities without loading full record lists."""
    require_wholesale(user)
    needle = q.strip()
    pattern = f"%{needle}%"
    catalog_codes = matching_catalog_stock_codes(db, needle) if needle else []
    items: list[dict] = []

    # 1. Customers
    cq = db.query(WholesaleCustomer).filter(WholesaleCustomer.active.is_(True))
    if needle:
        cq = cq.filter(
            WholesaleCustomer.name.ilike(pattern)
            | WholesaleCustomer.phone.ilike(pattern)
            | WholesaleCustomer.address.ilike(pattern)
        )
    for c in cq.order_by(WholesaleCustomer.name).limit(limit).all():
        subtitle = " · ".join(part for part in (c.phone, c.address) if part) or "Customer"
        items.append({
            "id": c.name,
            "kind": "customer",
            "title": c.name,
            "subtitle": subtitle,
            "badge": "Customer",
            "badgeVariant": "brand",
        })

    # 2. Suppliers
    sq = db.query(WholesaleSupplier).filter(WholesaleSupplier.active.is_(True))
    if needle:
        sq = sq.filter(
            WholesaleSupplier.name.ilike(pattern)
            | WholesaleSupplier.phone.ilike(pattern)
            | WholesaleSupplier.address.ilike(pattern)
        )
    for s in sq.order_by(WholesaleSupplier.name).limit(limit).all():
        detail = " · ".join(part for part in (s.phone, s.address) if part)
        items.append({
            "id": s.name,
            "kind": "supplier",
            "title": s.name,
            "subtitle": f"Supplier · {detail}" if detail else "Supplier",
            "badge": "Supplier",
            "badgeVariant": "warning",
        })

    # 3. Products
    pq = (
        db.query(WholesaleProduct)
        .outerjoin(
            WholesaleProductIdentity,
            WholesaleProduct.identity_id == WholesaleProductIdentity.id,
        )
        .filter(
            WholesaleProduct.active.is_(True),
            (WholesaleProduct.identity_id.is_(None))
            | (WholesaleProductIdentity.canonical_product_id.is_(None))
            | (WholesaleProductIdentity.canonical_product_id == WholesaleProduct.id),
        )
    )
    if needle:
        pq = pq.filter(
            WholesaleProduct.stock_code.ilike(pattern)
            | WholesaleProduct.description.ilike(pattern)
            | WholesaleProduct.stock_aliases.any(
                WholesaleProductStockCode.stock_code.ilike(pattern)
            )
        )
    for p in pq.order_by(WholesaleProduct.stock_code).limit(limit).all():
        groups = getattr(p, "product_groups", None) or [p.product_group.value]
        groups_label = " · ".join(groups)
        items.append({
            "id": p.stock_code,
            "kind": "product",
            "title": p.stock_code,
            "subtitle": f"{p.description} · {groups_label} · {p.default_unit.value}s",
            "badge": "Product",
            "badgeVariant": "default",
        })

    # 4. Orders
    oq = db.query(CustomerOrder).options(
        selectinload(CustomerOrder.lines), selectinload(CustomerOrder.payments)
    )
    if user.branch_id is not None:
        oq = oq.filter(CustomerOrder.branch_id == user.branch_id)
    if needle:
        order_line_match = (
            CustomerOrderLine.stock_code.ilike(pattern)
            | CustomerOrderLine.display_stock_code.ilike(pattern)
        )
        if catalog_codes:
            order_line_match = order_line_match | func.lower(CustomerOrderLine.stock_code).in_(catalog_codes)
        oq = oq.filter(
            CustomerOrder.order_no.ilike(pattern)
            | CustomerOrder.customer_name.ilike(pattern)
            | CustomerOrder.lines.any(order_line_match)
        )
    orders = oq.order_by(CustomerOrder.order_date.desc(), CustomerOrder.order_no.desc()).limit(limit).all()
    delivered_map = (
        delivered_pairs_by_order(db, [o.id for o in orders], user.branch_id)
        if orders
        else {}
    )
    for o in orders:
        totals = order_totals(o)
        bal = round(totals["balance_due"])
        rec = sum(delivered_map.get(o.id, {}).values())
        wanted = sum(line.quantity_pairs for line in o.lines)
        allocated = sum(line.allocated_quantity_pairs for line in o.lines)
        lost = sum(line.lost_quantity_pairs for line in o.lines)
        status_val = order_status(wanted, rec, allocated, o.cancelled, lost)
        codes_str = ", ".join(line.stock_code for line in o.lines)
        items.append({
            "id": o.id,
            "kind": "order",
            "title": f"{o.order_no} · {o.customer_name}",
            "subtitle": f"{codes_str} · Left to collect: {bal:,} MMK",
            "badge": status_val,
            "badgeVariant": "warning" if bal > 0 else "success",
        })

    # 5. Vouchers
    vq = db.query(SupplierVoucher).options(
        selectinload(SupplierVoucher.lines), selectinload(SupplierVoucher.payments)
    )
    if user.branch_id is not None:
        vq = vq.filter(SupplierVoucher.branch_id == user.branch_id)
    if needle:
        voucher_line_match = (
            SupplierVoucherLine.stock_code.ilike(pattern)
            | SupplierVoucherLine.display_stock_code.ilike(pattern)
            | SupplierVoucherLine.customer_name.ilike(pattern)
        )
        if catalog_codes:
            voucher_line_match = voucher_line_match | func.lower(SupplierVoucherLine.stock_code).in_(catalog_codes)
        vq = vq.filter(
            SupplierVoucher.voucher_no.ilike(pattern)
            | SupplierVoucher.supplier_name.ilike(pattern)
            | SupplierVoucher.lines.any(voucher_line_match)
        )
    vouchers = vq.order_by(SupplierVoucher.voucher_date.desc(), SupplierVoucher.voucher_no.desc()).limit(limit).all()
    for v in vouchers:
        totals = voucher_totals(v)
        bal = round(totals["balance_due"])
        codes_str = ", ".join(line.stock_code for line in v.lines)
        items.append({
            "id": v.id,
            "kind": "voucher",
            "title": f"{v.voucher_no} · {v.supplier_name}",
            "subtitle": f"{codes_str} · Left to pay: {bal:,} MMK",
            "badge": "Voucher",
            "badgeVariant": "warning",
        })

    # 6. Shipments
    shq = db.query(Shipment)
    if user.branch_id is not None:
        shq = shq.filter(Shipment.branch_id == user.branch_id)
    if needle:
        shq = shq.filter(
            Shipment.shipment_no.ilike(pattern)
            | Shipment.voucher_no.ilike(pattern)
            | Shipment.supplier_name.ilike(pattern)
            | Shipment.carrier_name.ilike(pattern)
        )
    for s in shq.order_by(Shipment.sent_on.desc(), Shipment.shipment_no.desc()).limit(limit).all():
        pkg_word = "package" if s.total_packages == 1 else "packages"
        items.append({
            "id": s.id,
            "kind": "shipment",
            "title": f"{s.shipment_no} ({s.carrier_name or 'Direct'})",
            "subtitle": f"From {s.supplier_name} · Voucher {s.voucher_no} · {s.total_packages} {pkg_word}",
            "badge": "Shipment",
            "badgeVariant": "brand",
        })

    q_lower = needle.lower()
    if q_lower:
        items.sort(
            key=lambda item: (
                0 if item["title"].lower() == q_lower or item["id"].lower() == q_lower else 1,
                0 if item["title"].lower().startswith(q_lower) else 1,
            )
        )

    return {"items": items[:30]}
