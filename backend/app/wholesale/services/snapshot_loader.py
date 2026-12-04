"""Request-scoped snapshot loader to avoid repeated wholesale table scans."""

from functools import cached_property

from sqlalchemy.orm import Session, selectinload

from app.wholesale.models.entities import CustomerOrder, SupplierVoucher
from app.wholesale.services.inventory import delivered_pairs_by_order
from app.wholesale.services.master_data import stock_code_identity_map
from app.wholesale.services.money import transportation_by_voucher
from app.wholesale.services.stock_records import stock_records
from app.wholesale.services.supplier_vouchers_service import list_vouchers


class WholesaleSnapshot:
    """Lazy-cached per-request data bundle shared across dashboard and health builders."""

    def __init__(self, db: Session, branch_id: str | None) -> None:
        self.db = db
        self.branch_id = branch_id

    @cached_property
    def code_map(self) -> dict[str, str]:
        return stock_code_identity_map(self.db)

    @cached_property
    def all_vouchers(self) -> list[SupplierVoucher]:
        return list_vouchers(self.db, self.branch_id)

    @cached_property
    def all_orders(self) -> list[CustomerOrder]:
        query = self.db.query(CustomerOrder).options(
            selectinload(CustomerOrder.lines),
            selectinload(CustomerOrder.payments),
        )
        if self.branch_id is not None:
            query = query.filter(CustomerOrder.branch_id == self.branch_id)
        return query.all()

    @cached_property
    def active_orders(self) -> list[CustomerOrder]:
        return [order for order in self.all_orders if not order.cancelled]

    @cached_property
    def records(self) -> list[dict]:
        return stock_records(self.db, self.branch_id)

    @cached_property
    def transportation(self) -> dict[tuple[str, str], float]:
        return transportation_by_voucher(self.db, self.branch_id)

    @cached_property
    def delivered_by_order(self) -> dict[str, dict[str, int]]:
        order_ids = [order.id for order in self.active_orders]
        if not order_ids:
            return {}
        return delivered_pairs_by_order(
            self.db, order_ids, self.branch_id, code_map=self.code_map
        )
