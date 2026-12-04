"""One download with the wholesale records laid out like the screens, for use outside the app.

Reads through the same list endpoints the screens use (called directly, without paging),
so the statuses, totals and balances in the file always match what the screens show.
"""

from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Query, Response
from sqlalchemy.orm import Session

from app.core.security import get_current_app_user
from app.db.session import get_db
from app.models.user import User
from app.wholesale.models.master_data import WholesaleCustomer, WholesaleSupplier
from app.wholesale.routers.common import require_wholesale
from app.wholesale.routers.inventory import list_inventory, list_stock_records
from app.wholesale.routers.orders import list_customer_orders
from app.wholesale.routers.receivings import list_receivings_endpoint
from app.wholesale.routers.shipments import list_shipments_endpoint
from app.wholesale.routers.supplier_vouchers import list_supplier_vouchers
from app.wholesale.services.export import build_csv_zip, build_tables, build_xlsx
from app.wholesale.services.supplier_vouchers_service import list_customer_payments
from app.wholesale.services.stock_transfers import list_transfers, transfer_to_dict

router = APIRouter(prefix="/api/wholesale/export", tags=["wholesale"])

EVERYTHING = 10**9  # the list endpoints page; an export wants all of it

XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def _rows(db: Session, model, **fields) -> list[dict]:
    return [
        {key: getattr(row, source) for key, source in fields.items()}
        for row in db.query(model).order_by(model.name).all()
    ]


@router.get("")
def export_wholesale_data(
    format: Annotated[Literal["xlsx", "csv"], Query()] = "xlsx",
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> Response:
    require_wholesale(user)
    paging = {"page": 1, "page_size": EVERYTHING, "user": user, "db": db}

    def fetch(endpoint, **extra):
        return endpoint(response=Response(), **paging, **extra)

    data = {
        "vouchers": fetch(list_supplier_vouchers),
        "shipments": fetch(list_shipments_endpoint),
        "receivings": fetch(list_receivings_endpoint),
        "orders": fetch(list_customer_orders),
        "movements": fetch(list_inventory),
        "stock": fetch(list_stock_records),
        "transfers": [transfer_to_dict(t) for t in list_transfers(db, user.branch_id)],
        "suppliers": _rows(db, WholesaleSupplier, id="id", name="name", phone="phone", address="address"),
        "customers": _rows(db, WholesaleCustomer, id="id", name="name", phone="phone", address="address"),
    }

    voucher_numbers = {voucher["voucher_id"]: voucher["voucher_no"] for voucher in data["vouchers"]}
    data["customer_payments"] = [
        {
            "reference": voucher_numbers.get(payment.voucher_id),
            "customer_name": payment.customer_name,
            "paid_on": payment.paid_on,
            "amount": float(payment.amount),
            "note": payment.note,
        }
        for payment in list_customer_payments(db, user.branch_id)
    ]

    now = datetime.now()
    scope = "every wholesale record" if user.branch_id is None else "this branch's wholesale records"
    tables = build_tables(data)
    if format == "csv":
        content, media_type, extension = build_csv_zip(tables, now, scope), "application/zip", "zip"
    else:
        content, media_type, extension = build_xlsx(tables, now, scope), XLSX_TYPE, "xlsx"
    return Response(
        content=content,
        media_type=media_type,
        headers={"Content-Disposition": f'attachment; filename="wholesale-data-{now:%Y-%m-%d}.{extension}"'},
    )
