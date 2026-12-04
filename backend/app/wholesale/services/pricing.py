"""Pricing helpers for wholesale products.

The cost is read from one supplier voucher, the latest that has the product: its buying price after the
voucher's discount, and the voucher's transportation cost (every charge on its receivings) shared over the
voucher's pairs."""

import math

from sqlalchemy import func
from sqlalchemy.orm import Session, selectinload

from app.wholesale.models.entities import SupplierVoucher, SupplierVoucherLine
from app.wholesale.services.master_data import equivalent_stock_codes
from app.wholesale.services.money import transportation_by_voucher, voucher_price_factor


def _voucher_with(db: Session, branch_id: str | None, stock_code: str) -> tuple[SupplierVoucher, str] | None:
    codes = {c.strip().lower() for c in equivalent_stock_codes(db, stock_code)}
    if not codes:
        return None
    query = (
        db.query(SupplierVoucher)
        .options(selectinload(SupplierVoucher.lines))
        .filter(
            SupplierVoucher.lines.any(
                func.lower(func.trim(SupplierVoucherLine.stock_code)).in_(codes)
                & (SupplierVoucherLine.buying_price > 0)
            )
        )
    )
    if branch_id is not None:
        query = query.filter(SupplierVoucher.branch_id == branch_id)
    voucher = query.order_by(SupplierVoucher.voucher_date.desc(), SupplierVoucher.voucher_no.desc()).first()
    if voucher is None:
        return None
    for line in voucher.lines:
        if line.stock_code.strip().lower() in codes and float(line.buying_price) > 0:
            return voucher, line.stock_code.strip().lower()
    return None


def _transport_per_pair(db: Session, voucher: SupplierVoucher) -> float:
    cost = transportation_by_voucher(db, voucher.branch_id).get((voucher.branch_id, voucher.voucher_no), 0.0)
    pairs = sum(max(0, line.quantity_pairs) for line in voucher.lines)
    return cost / pairs if pairs > 0 else 0.0


def latest_cost(db: Session, branch_id: str | None, stock_code: str) -> dict | None:
    """What a product costs per pair, read from the latest voucher that has it: the supplier, the voucher, the buying
    price after the voucher's discount, and that voucher's transport cost per pair. None when no voucher has it."""
    match = _voucher_with(db, branch_id, stock_code)
    if match is None:
        return None
    voucher, matched_code = match
    line = next(line for line in voucher.lines if line.stock_code.strip().lower() == matched_code)
    buying = float(line.buying_price) * voucher_price_factor(voucher)
    return {
        "stock_code": line.stock_code,
        "description": line.description,
        "voucher_no": voucher.voucher_no,
        "supplier": voucher.supplier_name,
        "buying_per_pair": buying,
        "transport_per_pair": _transport_per_pair(db, voucher),
    }


OPTION_MARGINS = (10, 15, 20, 25, 30)


def price_options(db: Session, branch_id: str | None, stock_code: str) -> dict | None:
    """Prices to choose between for one product: what it costs, the price that earns each of a few profit shares, and
    how the prices already in use (the product's default and the last one quoted to a customer) compare.
    None when no voucher has the product."""
    from app.wholesale.models.master_data import WholesaleProduct
    from app.wholesale.services.dashboard import _latest_selling_prices

    found = latest_cost(db, branch_id, stock_code)
    if found is None:
        return None
    cost = found["buying_per_pair"] + found["transport_per_pair"]

    def margin(price: float) -> float | None:
        return (price - cost) / price * 100 if price > 0 else None

    code = stock_code.strip().lower()
    product = db.query(WholesaleProduct).filter(WholesaleProduct.stock_code.ilike(code)).first()
    default = float(product.default_selling_price or 0) if product is not None else 0.0
    from app.wholesale.services.master_data import canonical_stock_code

    quoted = _latest_selling_prices(db, branch_id).get(canonical_stock_code(db, code).casefold())
    quoted_per_pair = quoted[1] if quoted else 0.0
    return {
        **found,
        "cost_per_pair": cost,
        "options": [
            {"margin_pct": m, "price_per_pair": math.ceil(cost / (1 - m / 100) / 10) * 10} for m in OPTION_MARGINS
        ],
        "default_price": default or None,
        "default_margin_pct": margin(default) if default else None,
        "last_quoted": quoted_per_pair or None,
        "last_quoted_margin_pct": margin(quoted_per_pair) if quoted_per_pair else None,
    }
