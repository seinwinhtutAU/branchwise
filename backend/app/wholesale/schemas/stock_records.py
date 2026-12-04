from datetime import date

from pydantic import BaseModel

from app.wholesale.models.entities import ProductGroup


class StockRecordLocation(BaseModel):
    location: str
    on_hand_pairs: int
    warehouse_pairs: int = 0
    at_gate_pairs: int = 0
    is_warehouse: bool = False
    colors: str
    warehouse_colors: str = ""
    last_moved_on: date | None = None


class StockRecordMoving(BaseModel):
    """Goods moved to a warehouse that has not counted them yet."""

    location: str
    pairs: int


class StockRecord(BaseModel):
    stock_code: str
    active: bool = True
    description: str
    product_group: ProductGroup
    product_groups: list[str] = []
    on_hand_pairs: int
    warehouse_pairs: int = 0
    at_gate_pairs: int = 0
    allocated_pairs: int
    available_pairs: int
    at_supplier_pairs: int
    in_transit_pairs: int
    moving_pairs: int = 0
    moving: list[StockRecordMoving] = []
    incoming_pairs: int
    customer_ordered_pairs: int
    owed_to_customers_pairs: int
    delivered_pairs: int
    lost_pairs: int
    received_today_pairs: int = 0
    delivered_today_pairs: int = 0
    colors: str
    color_quantities_pairs: dict[str, int]
    locations: list[StockRecordLocation]
    sources: list[str]
    voucher_nos: list[str]
    shipment_nos: list[str]
    order_nos: list[str]
    receiving_nos: list[str]
    status: str
    last_activity_on: date | None = None
    has_receiving_history: bool
    recognized_stock_codes: list[str] = []
