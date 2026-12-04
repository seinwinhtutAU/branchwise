"""Primitives for Phase 2 order identities.

Callers must run these inside the same transaction as the order lines and stock
movements. Deploy the Phase 2 migration together with the creation paths that
call this module.
"""

from dataclasses import dataclass
from datetime import date
from typing import Literal

from sqlalchemy import text
from sqlalchemy.orm import Session


OrderKind = Literal["purchase", "sale"]


@dataclass(frozen=True)
class ReservedOrderIdentity:
    id: int
    order_no: str


class OrderNumberConflict(ValueError):
    """A legacy client proposed a number already belonging to another order."""


def reserve_order_identity(
    db: Session,
    *,
    kind: OrderKind,
    branch_id: str,
    order_date: date,
    created_by: str | None,
    proposed_order_no: str | None = None,
    supplier_id: int | None = None,
    customer_name: str | None = None,
    payment_method: str | None = None,
) -> ReservedOrderIdentity:
    """Allocate a branch/date number and header in the caller's transaction.

    PostgreSQL uses one transaction-scoped lock for a branch, type and date.
    The unique constraint is the last line of defense. Unlinked legacy numbers
    remain reserved too, even though their identity cannot be inferred safely.
    """
    if kind == "purchase":
        header, lines, number_column, letter = "grocery_purchase_orders", "grocery_purchases", "purchase_order_no", "P"
    elif kind == "sale":
        header, lines, number_column, letter = "grocery_sale_orders", "grocery_sales", "sale_order_no", "S"
    else:
        raise ValueError("Unsupported Grocery order kind")

    prefix = f"{letter}{order_date:%y%m%d}-"
    if db.bind and db.bind.dialect.name == "postgresql":
        db.execute(
            text("SELECT pg_advisory_xact_lock(hashtext(:key))"),
            {"key": f"grocery_order_identity:{kind}:{branch_id}"},
        )
    # Identifiers come from the fixed mapping above, never from request input.
    candidate = (proposed_order_no or "").strip()
    if candidate:
        used = db.execute(text(f"""
            SELECT EXISTS(SELECT 1 FROM grocery.{header} WHERE branch_id = :branch_id AND order_no = :number)
                OR EXISTS(SELECT 1 FROM grocery.{lines} WHERE branch_id = :branch_id AND {number_column} = :number)
        """), {"branch_id": branch_id, "number": candidate}).scalar_one()
        if used:
            raise OrderNumberConflict("This order number is already in use. Refresh and try again.")
    existing = db.execute(text(f"""
        SELECT order_no FROM grocery.{header}
        WHERE branch_id = :branch_id AND order_no LIKE :pattern
        UNION ALL
        SELECT {number_column} FROM grocery.{lines}
        WHERE branch_id = :branch_id AND {number_column} LIKE :pattern
    """), {"branch_id": branch_id, "pattern": f"{prefix}%"}).scalars()
    maximum = 0
    for number in existing:
        suffix = number[len(prefix):] if number and number.startswith(prefix) else ""
        if suffix.isascii() and suffix.isdigit():
            maximum = max(maximum, int(suffix))
    next_number = candidate or f"{prefix}{maximum + 1:04d}"
    extra_columns = "supplier_id" if kind == "purchase" else "customer_name, payment_method"
    extra_values = ":supplier_id" if kind == "purchase" else ":customer_name, :payment_method"
    order_id = db.execute(text(f"""
        INSERT INTO grocery.{header} (branch_id, order_no, order_date, origin, created_by, {extra_columns})
        VALUES (:branch_id, :order_no, :order_date, 'new', :created_by, {extra_values})
        RETURNING id
    """), {"branch_id": branch_id, "order_no": next_number, "order_date": order_date,
             "created_by": created_by, "supplier_id": supplier_id,
             "customer_name": customer_name, "payment_method": payment_method}).scalar_one()
    return ReservedOrderIdentity(id=order_id, order_no=next_number)
