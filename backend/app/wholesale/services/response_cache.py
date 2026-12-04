"""Wholesale's own "data version" for the shared response cache in app.services.

app.services.response_cache.cached(key, compute) is domain-agnostic — it just needs an
opaque key and a callable. import_data_version (also in app.services.response_cache) is
retail-specific (it reads ImportBatch), so wholesale gets its own version function here
instead of teaching the shared cache module about wholesale's tables, keeping the
retail/wholesale package boundary intact (see CLAUDE.md's "Backend: a shared core plus
retail/ and wholesale/ packages").

Same idea as import_data_version: a cheap aggregate over whichever tables the caller
actually reads, so a write naturally changes the version and the next request misses
the cache instead of serving stale figures. Monitoring and Reports both read shipments,
receivings, supplier vouchers, customer orders and customer deliveries, so all five are
included. WholesaleStockMovement (the delivery log) has no updated_at column and
create_delivery (the single-item delivery endpoint, as opposed to create_delivery_batch)
does not bump its parent order's updated_at either — so the movement table's own
max(created_at)+count is tracked directly rather than only via CustomerOrder.updated_at.
"""

from sqlalchemy import Integer, Numeric, String, cast, event, func, literal, select, union_all
from sqlalchemy.orm import Session

from app.services import response_cache as _shared_cache
from app.wholesale.models.entities import (
    CustomerOrder,
    Receiving,
    Shipment,
    StockTransfer,
    SupplierVoucher,
    WholesalePayment,
    WholesaleStockMovement,
    WholesaleWriteOff,
)
from app.wholesale.models.master_data import (
    WholesaleCustomer,
    WholesalePlace,
    WholesaleProduct,
    WholesaleProductIdentity,
    WholesaleSupplier,
)


_WHOLESALE_VERSION_MICRO_TTL = 3.0


@event.listens_for(Session, "after_commit")
def _clear_wholesale_ver_after_commit(_session: Session) -> None:
    _shared_cache.clear_prefix("wholesale_ver")


def _cached_version(db: Session, kind: str, branch_id: str | None, compute) -> str:
    bind = db.get_bind()
    if getattr(bind.dialect, "name", "") != "postgresql":
        return compute()
    return _shared_cache.cached(
        ("wholesale_ver", kind, branch_id, id(bind)),
        compute,
        ttl_seconds=_WHOLESALE_VERSION_MICRO_TTL,
    )


def _version_stmt(key: str, model, branch_id: str | None, time_col: str = "updated_at"):
    col = getattr(model, time_col)
    if model is WholesaleStockMovement:
        time_expr = func.coalesce(cast(func.max(col), String), "") + "|" + func.coalesce(cast(func.max(WholesaleStockMovement.delivered_on), String), "")
        sum_expr = cast(func.coalesce(func.sum(WholesaleStockMovement.quantity_pairs), 0), Numeric(24, 2))
    elif model is WholesaleWriteOff:
        time_expr = func.coalesce(cast(func.max(col), String), "")
        sum_expr = cast(func.coalesce(func.sum(WholesaleWriteOff.quantity), 0), Numeric(24, 2))
    elif model is StockTransfer:
        time_expr = func.coalesce(cast(func.max(col), String), "") + "|" + func.coalesce(cast(func.max(StockTransfer.counted_on), String), "")
        sum_expr = cast(func.count(StockTransfer.counted_on), Numeric(24, 2))
    else:
        time_expr = func.coalesce(cast(func.max(col), String), "")
        version_sum = (
            func.coalesce(func.sum(model.version_id), 0)
            if hasattr(model, "version_id")
            else literal(0)
        )
        sum_expr = cast(version_sum, Numeric(24, 2))
    stmt = select(
        literal(key).label("k"),
        time_expr.label("t"),
        func.count(model.id).label("c"),
        sum_expr.label("s"),
    )
    if branch_id is not None and hasattr(model, "branch_id"):
        stmt = stmt.where(model.branch_id == branch_id)
    return key, stmt


def _place_version_stmt(key: str = "places"):
    stmt = select(
        literal(key).label("k"),
        func.coalesce(cast(func.max(WholesalePlace.updated_at), String), "").label("t"),
        func.count(WholesalePlace.id).label("c"),
        cast(
            func.coalesce(
                func.sum(
                    cast(WholesalePlace.is_warehouse, Integer)
                    + (cast(WholesalePlace.is_receiving_gate, Integer) * 10)
                    + (cast(WholesalePlace.is_route_place, Integer) * 100)
                ),
                0,
            ),
            Numeric(24, 2),
        ).label("s"),
    )
    return key, stmt


def _payment_version_stmt(key: str, branch_id: str | None, is_customer: bool | None = None):
    stmt = select(
        literal(key).label("k"),
        (
            func.coalesce(cast(func.max(WholesalePayment.created_at), String), "")
            + "|"
            + func.coalesce(cast(func.max(WholesalePayment.paid_on), String), "")
        ).label("t"),
        func.count(WholesalePayment.id).label("c"),
        cast(
            func.coalesce(func.sum(WholesalePayment.amount), 0),
            Numeric(24, 2),
        ).label("s"),
    )
    if branch_id is not None:
        stmt = stmt.where(WholesalePayment.branch_id == branch_id)
    if is_customer is True:
        stmt = stmt.where(
            (WholesalePayment.order_id.is_not(None))
            | (WholesalePayment.direction == "customer")
        )
    elif is_customer is False:
        stmt = stmt.where(
            WholesalePayment.voucher_id.is_not(None),
            WholesalePayment.direction != "customer",
        )
    return key, stmt


def _eval_version_specs(db: Session, specs: list[tuple[str, object]]) -> str:
    combined = specs[0][1] if len(specs) == 1 else union_all(*(stmt for _, stmt in specs))
    rows = db.execute(combined).all()
    by_key = {
        key: f"{time_val or ''}:{count_val}:{sum_val}"
        for key, time_val, count_val, sum_val in rows
    }
    return "|".join(by_key[key] for key, _ in specs)


def _revenue_specs(branch_id: str | None) -> list[tuple[str, object]]:
    return [
        _version_stmt("orders", CustomerOrder, branch_id),
        _version_stmt("movements", WholesaleStockMovement, branch_id, "created_at"),
        _version_stmt("write_offs", WholesaleWriteOff, branch_id, "created_at"),
        _version_stmt("customers", WholesaleCustomer, None),
        _payment_version_stmt("customer_payments", branch_id, is_customer=True),
    ]


def _cost_specs(branch_id: str | None) -> list[tuple[str, object]]:
    return [
        _version_stmt("vouchers", SupplierVoucher, branch_id),
        _version_stmt("receivings", Receiving, branch_id),
        _version_stmt("transfers", StockTransfer, branch_id),
        _version_stmt("suppliers", WholesaleSupplier, None),
        _payment_version_stmt("supplier_payments", branch_id, is_customer=False),
    ]


def wholesale_revenue_version(db: Session, branch_id: str | None) -> str:
    """Version key for customer orders, payments, receivables, deliveries, and write-offs."""
    return _cached_version(db, "revenue", branch_id, lambda: _eval_version_specs(db, _revenue_specs(branch_id)))


def wholesale_revenue_dashboard_version(db: Session, branch_id: str | None) -> str:
    """Version key for Revenue dashboard tabs, which also read voucher-customer sales and stock valuation."""
    return _cached_version(
        db,
        "revenue_dashboard",
        branch_id,
        lambda: _eval_version_specs(
            db,
            [
                *_revenue_specs(branch_id),
                _version_stmt("vouchers", SupplierVoucher, branch_id),
                _version_stmt("receivings", Receiving, branch_id),
                _version_stmt("transfers", StockTransfer, branch_id),
                _version_stmt("products", WholesaleProduct, None),
                _version_stmt("identities", WholesaleProductIdentity, None),
            ],
        ),
    )


def wholesale_cost_version(db: Session, branch_id: str | None) -> str:
    """Version key for supplier vouchers, voucher payments, and receiving costs."""
    return _cached_version(db, "cost", branch_id, lambda: _eval_version_specs(db, _cost_specs(branch_id)))


def wholesale_cost_dashboard_version(db: Session, branch_id: str | None) -> str:
    """Version key for the Cost dashboard, which also computes delivered gross/net profit."""
    return _cached_version(
        db,
        "cost_dashboard",
        branch_id,
        lambda: _eval_version_specs(
            db,
            [
                *_cost_specs(branch_id),
                _version_stmt("orders", CustomerOrder, branch_id),
                _version_stmt("movements", WholesaleStockMovement, branch_id, "created_at"),
                _version_stmt("products", WholesaleProduct, None),
                _version_stmt("identities", WholesaleProductIdentity, None),
            ],
        ),
    )


def wholesale_inventory_version(db: Session, branch_id: str | None) -> str:
    """Version key for on-hand stock, transfers, write-offs, reservations, places, and product catalog."""
    return _cached_version(
        db,
        "inventory",
        branch_id,
        lambda: _eval_version_specs(
            db,
            [
                _version_stmt("orders", CustomerOrder, branch_id),
                _version_stmt("vouchers", SupplierVoucher, branch_id),
                _version_stmt("receivings", Receiving, branch_id),
                _version_stmt("movements", WholesaleStockMovement, branch_id, "created_at"),
                _version_stmt("transfers", StockTransfer, branch_id),
                _version_stmt("write_offs", WholesaleWriteOff, branch_id, "created_at"),
                _place_version_stmt(),
                _version_stmt("products", WholesaleProduct, None),
                _version_stmt("identities", WholesaleProductIdentity, None),
            ],
        ),
    )


def wholesale_data_version(db: Session, branch_id: str | None) -> str:
    """Global data version covering all wholesale activities, payments, and master data."""
    return _cached_version(
        db,
        "data",
        branch_id,
        lambda: _eval_version_specs(
            db,
            [
                _version_stmt("shipments", Shipment, branch_id),
                _version_stmt("receivings", Receiving, branch_id),
                _version_stmt("vouchers", SupplierVoucher, branch_id),
                _version_stmt("orders", CustomerOrder, branch_id),
                _version_stmt("movements", WholesaleStockMovement, branch_id, "created_at"),
                _version_stmt("transfers", StockTransfer, branch_id),
                _version_stmt("write_offs", WholesaleWriteOff, branch_id, "created_at"),
                _place_version_stmt(),
                _version_stmt("customers", WholesaleCustomer, None),
                _version_stmt("suppliers", WholesaleSupplier, None),
                _version_stmt("products", WholesaleProduct, None),
                _version_stmt("identities", WholesaleProductIdentity, None),
                _payment_version_stmt("all_payments", branch_id),
            ],
        ),
    )
