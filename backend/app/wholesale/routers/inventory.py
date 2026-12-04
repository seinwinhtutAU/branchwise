from typing import Annotated

from fastapi import APIRouter, Depends, Query, Response, status
from sqlalchemy.orm import Session

from app.core.security import get_current_app_user
from app.db.session import get_db
from app.models.user import User
from app.wholesale.schemas.inventory import DeliveryBatchIn, DeliveryIn
from app.wholesale.schemas.stock_records import StockRecord
from app.wholesale.models.entities import (
    CustomerOrder,
    CustomerOrderLine,
    Receiving,
    Shipment,
    SupplierVoucher,
    SupplierVoucherLine,
)
from app.wholesale.services.inventory import (
    allocated_movements,
    create_delivery_batch,
    create_delivery,
    delete_delivery,
    delivered_color_pairs_by_orders,
    delivered_pairs_by_order,
    incoming_movements,
    movements,
    outgoing_movements,
    transfer_movements,
)
from app.wholesale.services.master_data import equivalent_stock_codes, stock_code_identity_map
from app.wholesale.services.orders import _LOAD_OPTIONS as _ORDER_LOAD_OPTIONS
from app.wholesale.services.receivings_service import counts_by_stop
from app.wholesale.services.stock_records import stock_records
from app.wholesale.services.stock_transfers import voucher_receiving_summary
from app.wholesale.services.supplier_vouchers_service import (
    _LOAD_OPTIONS as _VOUCHER_LOAD_OPTIONS,
    received_pairs_by_voucher_no,
    received_pairs_by_voucher_stock,
)
from app.wholesale.routers.common import paginate, require_wholesale

router = APIRouter(prefix="/api/wholesale/inventory", tags=["wholesale"])


@router.get("")
def list_inventory(
    search: Annotated[str, Query(max_length=100)] = "",
    location: Annotated[str | None, Query(max_length=255)] = None,
    movement_type: Annotated[str | None, Query()] = None,
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=2000)] = 100,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
    response: Response = None,
) -> list[dict]:
    require_wholesale(user)
    if movement_type == "in":
        rows = incoming_movements(db, user.branch_id)
    elif movement_type in ("transfer_in", "transfer_out"):
        rows = [
            row
            for row in transfer_movements(db, user.branch_id)
            if row["movement_type"] == movement_type
        ]
    elif movement_type == "out":
        rows = outgoing_movements(db, user.branch_id)
    elif movement_type == "allocated":
        rows = allocated_movements(db, user.branch_id)
    else:
        rows = movements(db, user.branch_id)
    query = search.strip().lower()
    if query:
        rows = [
            row for row in rows
            if query in row["stock_code"].lower() or query in row["description"].lower()
            or query in row["location"].lower() or query in row["color_breakdown"].lower()
        ]
    if location:
        rows = [row for row in rows if row["location"] == location]
    if movement_type and movement_type not in ("in", "transfer_in", "transfer_out", "out", "allocated"):
        rows = [row for row in rows if row["movement_type"] == movement_type]
    return paginate(rows, page, page_size, response)


@router.get("/stock", response_model=list[StockRecord])
def list_stock_records(
    search: Annotated[str, Query(max_length=100)] = "",
    location: Annotated[str | None, Query(max_length=255)] = None,
    status: Annotated[str | None, Query()] = None,
    source: Annotated[str | None, Query()] = None,
    include_inactive: bool = False,
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=2000)] = 100,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
    response: Response = None,
) -> list[dict]:
    require_wholesale(user)
    rows = stock_records(db, user.branch_id)
    if not include_inactive:
        rows = [
            row for row in rows
            if not (row.get("active") is False and row.get("status") == "Finished")
        ]
    query = search.strip().casefold()
    if query:
        rows = [
            row for row in rows
            if query in row["stock_code"].casefold()
            or query in row["description"].casefold()
            or query in row["colors"].casefold()
            or any(query in code.casefold() for code in row.get("recognized_stock_codes", []))
            or any(query in entry["location"].casefold() for entry in row["locations"])
            or any(query in reference.casefold() for key in ("voucher_nos", "shipment_nos", "order_nos", "receiving_nos") for reference in row[key])
        ]
    if location:
        rows = [row for row in rows if any(entry["location"] == location for entry in row["locations"])]
    if status:
        rows = [row for row in rows if row["status"] == status]
    if source:
        rows = [row for row in rows if source in row["sources"]]
    rows.sort(key=lambda row: row["stock_code"].casefold())
    return paginate(rows, page, page_size, response)


@router.get("/movements/{stock_code}")
def list_product_movements(
    stock_code: str,
    location: Annotated[str | None, Query(max_length=255)] = None,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> list[dict]:
    require_wholesale(user)
    codes = equivalent_stock_codes(db, stock_code)
    return [
        movement for movement in movements(db, user.branch_id, stock_codes=codes)
        if location is None or movement["location"] == location
    ]


@router.get("/product-activity/{stock_code}")
def product_activity(
    stock_code: str,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    """Scoped orders, supplier vouchers, and shipments touching a single product family."""
    from sqlalchemy.orm import selectinload
    from app.wholesale.routers.orders import _out as order_out
    from app.wholesale.routers.shipments import _shipment_out as shipment_out
    from app.wholesale.routers.supplier_vouchers import _out as voucher_out

    require_wholesale(user)
    codes = equivalent_stock_codes(db, stock_code)
    code_map = stock_code_identity_map(db)

    order_q = (
        db.query(CustomerOrder)
        .options(*_ORDER_LOAD_OPTIONS)
        .filter(
            CustomerOrder.cancelled.is_(False),
            CustomerOrder.lines.any(CustomerOrderLine.stock_code.in_(codes)),
        )
    )
    if user.branch_id is not None:
        order_q = order_q.filter(CustomerOrder.branch_id == user.branch_id)
    orders = order_q.order_by(CustomerOrder.order_date.desc(), CustomerOrder.order_no.desc()).all()
    order_ids = [o.id for o in orders]
    delivered_colors = delivered_color_pairs_by_orders(db, order_ids, user.branch_id, code_map=code_map)
    delivered = {
        oid: {sc: sum(colors.values()) for sc, colors in by_sc.items()}
        for oid, by_sc in delivered_colors.items()
    }
    order_rows = [
        order_out(o, delivered.get(o.id), delivered_colors.get(o.id, {}), code_map=code_map)
        for o in orders
    ]

    voucher_q = (
        db.query(SupplierVoucher)
        .options(*_VOUCHER_LOAD_OPTIONS)
        .filter(SupplierVoucher.lines.any(SupplierVoucherLine.stock_code.in_(codes)))
    )
    if user.branch_id is not None:
        voucher_q = voucher_q.filter(SupplierVoucher.branch_id == user.branch_id)
    vouchers = voucher_q.order_by(SupplierVoucher.voucher_date.desc(), SupplierVoucher.voucher_no.desc()).all()
    v_nos = [v.voucher_no for v in vouchers]
    received, received_by_stock, receiving_v_nos, pending = voucher_receiving_summary(
        db, vouchers, user.branch_id, code_map=code_map
    )

    shipments = []
    shipment_v_nos: set[str] = set()
    if v_nos:
        sq = db.query(Shipment).options(selectinload(Shipment.stops)).filter(Shipment.voucher_no.in_(v_nos))
        if user.branch_id is not None:
            sq = sq.filter(Shipment.branch_id == user.branch_id)
        shipments = sq.order_by(Shipment.sent_on.desc(), Shipment.shipment_no.desc()).all()
        shipment_v_nos = {s.voucher_no for s in shipments}

    voucher_rows = [
        voucher_out(
            v,
            received.get(v.voucher_no, 0),
            {
                sc: pairs
                for (vno, sc), pairs in received_by_stock.items()
                if vno == v.voucher_no
            },
            has_shipments=v.voucher_no in shipment_v_nos,
            has_receivings=v.voucher_no in receiving_v_nos or (received.get(v.voucher_no, 0) > 0),
            to_move_pairs=pending[v.id]["to_move"],
            to_count_pairs=pending[v.id]["to_count"],
            code_map=code_map,
        )
        for v in vouchers
    ]

    counts, with_receiving = counts_by_stop(db, [s.id for s in shipments])
    shipment_rows = [
        shipment_out(s, counts, has_receiving=s.id in with_receiving)
        for s in shipments
    ]
    return {
        "orders": order_rows,
        "vouchers": voucher_rows,
        "shipments": shipment_rows,
    }


@router.post("/deliveries", status_code=status.HTTP_201_CREATED)
def create_customer_delivery(payload: DeliveryIn, user: User = Depends(get_current_app_user), db: Session = Depends(get_db)) -> dict:
    require_wholesale(user)
    created = create_delivery(db, user.branch_id, user.id, payload)
    return outgoing_movements(db, user.branch_id, movement_ids=[created.id])[0]


@router.post("/deliveries/batch", status_code=status.HTTP_201_CREATED)
def create_customer_delivery_batch(
    payload: DeliveryBatchIn,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> list[dict]:
    require_wholesale(user)
    created = create_delivery_batch(db, user.branch_id, user.id, payload)
    by_id = {
        movement["movement_id"]: movement
        for movement in outgoing_movements(db, user.branch_id, movement_ids=[m.id for m in created])
    }
    return [by_id[movement.id] for movement in created]


@router.delete("/deliveries/{movement_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove_customer_delivery(movement_id: str, user: User = Depends(get_current_app_user), db: Session = Depends(get_db)) -> None:
    require_wholesale(user)
    delete_delivery(db, movement_id, user.branch_id, user_id=user.id)
