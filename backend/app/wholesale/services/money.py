"""Derived money totals shared by wholesale routers and monitoring views."""

from sqlalchemy import func, or_
from sqlalchemy.orm import Session

from app.models.branch import Branch

from app.services.branches import list_wholesale_branches
from app.wholesale.models.entities import Receiving, ReceivingCost, SupplierVoucher, WholesalePayment
from app.wholesale.services.currency import kyat_amount
from app.wholesale.services.units import priced_amount


def is_supplier_payment(payment) -> bool:
    return getattr(payment, "order_id", None) is None and getattr(payment, "direction", "supplier") != "customer"


def customer_payment_branch_filter(db: Session, branch_id: str):
    # Old admin receipts had no branch. They are attributable only in a one-branch installation.
    branches = list_wholesale_branches(db).with_entities(Branch.id).order_by(None).limit(2).subquery()
    count = db.query(func.count()).select_from(branches).scalar_subquery()
    matches = db.query(branches.c.id).filter(branches.c.id == branch_id).exists()
    return or_(
        WholesalePayment.branch_id == branch_id,
        WholesalePayment.branch_id.is_(None) & (count == 1) & matches,
    )


def transportation_by_voucher(db: Session, branch_id: str | None) -> dict[tuple[str | None, str], float]:
    voucher_no = func.coalesce(SupplierVoucher.voucher_no, Receiving.voucher_no)
    branch = func.coalesce(SupplierVoucher.branch_id, Receiving.branch_id)
    query = (
        db.query(branch, voucher_no, func.sum(ReceivingCost.amount))
        .outerjoin(SupplierVoucher, ReceivingCost.voucher_id == SupplierVoucher.id)
        .outerjoin(Receiving, ReceivingCost.receiving_id == Receiving.id)
        .filter(voucher_no.is_not(None))
    )
    if branch_id is not None:
        query = query.filter(branch == branch_id)
    return {(scope, number): float(amount) for scope, number, amount in query.group_by(branch, voucher_no)}


def order_totals(order) -> dict[str, float]:
    total = sum(
        priced_amount(line.quantity_pairs, line.unit, float(line.selling_price), getattr(line, "unit_conversions", None))
        for line in order.lines
    )
    paid = sum(float(payment.amount) for payment in order.payments)
    balance_due = 0.0 if round(paid) >= round(total) else total - paid
    return {"total": total, "paid": paid, "balance_due": balance_due}


def voucher_subtotal(voucher) -> float:
    """What the lines add up to, before the supplier's discount."""
    return sum(
        priced_amount(line.quantity_pairs, line.unit, float(line.buying_price), getattr(line, "unit_conversions", None))
        for line in voucher.lines
    )


def voucher_discount(voucher, subtotal: float | None = None) -> float:
    """The supplier's discount in Kyat: a fixed amount, a Baht amount at its own rate, or a
    percentage of the lines' total, never more than the total itself."""
    subtotal = voucher_subtotal(voucher) if subtotal is None else subtotal
    kind = getattr(voucher, "discount_kind", "none")
    value = float(getattr(voucher, "discount_value", 0) or 0)
    if kind == "percent":
        amount = subtotal * value / 100
    elif kind == "amount":
        amount = value
    elif kind == "baht":
        # The Baht amount at the rate it was entered with, rounded like every foreign amount.
        rate = getattr(voucher, "discount_exchange_rate", None)
        amount = float(kyat_amount(value, rate)) if rate else 0.0
    else:
        amount = 0.0
    return round(max(0.0, min(subtotal, amount)), 2)


def voucher_price_factor(voucher) -> float:
    """What a line's buying price becomes once the discount is shared out in proportion to each
    line's amount: 0.9 for a 10% discount. 1 when there is no discount."""
    subtotal = voucher_subtotal(voucher)
    return 1.0 if subtotal <= 0 else 1 - voucher_discount(voucher, subtotal) / subtotal


def voucher_totals(voucher) -> dict[str, float]:
    """`total` is what is owed to the supplier: the lines less the discount. Payment caps, the
    balance and every cost figure read this one."""
    subtotal = voucher_subtotal(voucher)
    discount = voucher_discount(voucher, subtotal)
    total = subtotal - discount
    paid = sum(
        float(payment.amount)
        for payment in voucher.payments
        if is_supplier_payment(payment)
    )
    balance_due = 0.0 if round(paid) >= round(total) else total - paid
    return {"subtotal": subtotal, "discount": discount, "total": total, "paid": paid, "balance_due": balance_due}


def voucher_customer_totals(voucher) -> dict[str, float]:
    """Total owed by customers across voucher lines with a selling price, and customer payments collected."""
    total = sum(
        priced_amount(
            line.quantity_pairs,
            line.unit,
            float(getattr(line, "selling_price", 0) or 0),
            getattr(line, "unit_conversions", None),
        )
        for line in voucher.lines
    )
    paid = sum(
        float(payment.amount)
        for payment in voucher.payments
        if getattr(payment, "direction", "supplier") == "customer"
    )
    balance_due = 0.0 if round(paid) >= round(total) else max(0.0, total - paid)
    return {"total": total, "paid": paid, "balance_due": balance_due}
