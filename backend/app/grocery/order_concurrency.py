"""Phase 3 locking primitives; callers must lock the header before lines and stock.

Keep the transaction open until all order, inventory and movement changes commit.
Wired into every order mutation route.
"""

import logging
from typing import Literal

from fastapi import HTTPException
from sqlalchemy.orm import Session

from app.config import get_settings
from app.grocery.models import GroceryPurchaseOrder, GrocerySaleOrder

OrderKind = Literal["purchase", "sale"]
logger = logging.getLogger(__name__)


def lock_order_for_write(
    db: Session, *, kind: OrderKind, branch_id: str, order_id: int,
    expected_version: int | None,
) -> GroceryPurchaseOrder | GrocerySaleOrder:
    """Lock a branch-scoped header and reject an inactive or stale snapshot.

    ``expected_version=None`` is reserved for the agreed legacy compatibility
    period. Callers must record legacy usage and eventually require a version.
    """
    if kind == "purchase":
        model = GroceryPurchaseOrder
    elif kind == "sale":
        model = GrocerySaleOrder
    else:
        raise ValueError("Unsupported Grocery order kind")
    query = db.query(model).filter_by(id=order_id, branch_id=branch_id).populate_existing()
    if db.bind and db.bind.dialect.name == "postgresql":
        query = query.with_for_update()
    header = query.first()
    if header is None:
        raise HTTPException(status_code=404, detail={
            "code": "ORDER_NOT_FOUND",
            "message": f"This {'Stock In' if kind == 'purchase' else 'Sale'} was not found. It may have been deleted.",
        })
    label = "Stock In" if kind == "purchase" else "Sale"
    editor = _display_name(db, header.updated_by)
    changed_at = header.updated_at.isoformat() if header.updated_at else None
    if header.status != "active":
        raise HTTPException(status_code=409, detail={
            "code": "ORDER_VOIDED", "message": f"This {label} was deleted.",
            "current_version": header.version, "updated_by": editor, "updated_at": changed_at,
        })
    if expected_version is None:
        if get_settings().grocery_require_client_version:
            raise HTTPException(status_code=428, detail={
                "code": "VERSION_REQUIRED",
                "message": "Please update or refresh the app before editing or deleting this order.",
                "current_version": header.version,
            })
        logger.warning("Legacy grocery %s order write without expected_version (order_id=%s)", kind, order_id)
    elif header.version != expected_version:
        raise HTTPException(status_code=409, detail={
            "code": "ORDER_CHANGED",
            "message": f"This {label} was just changed by {editor or 'someone else'}.",
            "current_version": header.version, "updated_by": editor, "updated_at": changed_at,
        })
    return header


def _display_name(db: Session, user_id: str | None) -> str | None:
    if not user_id:
        return None
    from app.models import User
    user = db.query(User).filter_by(id=user_id).first()
    return (user.name) if user else None
