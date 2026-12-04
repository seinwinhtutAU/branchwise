from datetime import date
from pydantic import BaseModel, Field
from app.wholesale.models.entities import WholesaleUnit

class OrderLineIn(BaseModel):
    order_line_id: str | None = None
    stock_code: str = Field(min_length=1, max_length=100)
    display_stock_code: str | None = Field(default=None, min_length=1, max_length=100)
    description: str = Field(default="", max_length=500)
    product_group: str = Field(min_length=1, max_length=60)
    inventory_groups: list[str] = Field(default_factory=list, max_length=12)
    supplier_name: str = Field(default="", max_length=255)
    color_breakdown: str = Field(min_length=1, max_length=1000)
    unit: WholesaleUnit = WholesaleUnit.SET
    unit_conversions: dict[str, int] = Field(default_factory=lambda: {"pair": 1, "set": 6, "dozen": 12})
    # MMK (the default): selling_price is the Kyat unit price, typed directly.
    # Any other currency_code: original_selling_price/exchange_rate are required
    # instead, and selling_price (if sent at all) is ignored — the server computes the
    # Kyat unit price from them. See app/wholesale/services/currency.py::resolve_money.
    currency_code: str = Field(default="MMK", min_length=3, max_length=3)
    selling_price: float | None = Field(default=None, ge=0)
    original_selling_price: float | None = Field(default=None, ge=0)
    exchange_rate: float | None = Field(default=None, gt=0)

class OrderIn(BaseModel):
    branch_id: str | None = None
    version_id: int | None = None
    customer_id: str | None = None
    customer_name: str = Field(min_length=1, max_length=255)
    customer_phone: str = Field(default="", max_length=100)
    customer_address: str = Field(default="", max_length=1000)
    order_date: date
    lines: list[OrderLineIn] = Field(min_length=1)


class OrderPaymentIn(BaseModel):
    paid_on: date
    # MMK (the default): amount is the Kyat payment, typed directly. Another currency:
    # original_amount and exchange_rate are required and the server works out the Kyat
    # amount (app/wholesale/services/currency.py::resolve_money).
    currency_code: str = Field(default="MMK", min_length=3, max_length=3)
    amount: float | None = Field(default=None, ge=0)
    original_amount: float | None = Field(default=None, ge=0)
    exchange_rate: float | None = Field(default=None, gt=0)
    paid_quantity_pairs: int | None = Field(default=None, ge=0)
    image_url: str | None = None
    image_urls: list[str] = Field(default_factory=list)
    note: str = Field(default="", max_length=1000)


class OrderLinesSupplierIn(BaseModel):
    """Which supplier a set of customer-order lines is bought from."""

    order_line_ids: list[str] = Field(min_length=1, max_length=500)
    supplier_name: str = Field(min_length=1, max_length=255)


class OrderLineAllocationIn(BaseModel):
    """The colour quantities reserved for one open customer-order line.

    An empty value deliberately clears an existing allocation. Quantities are parsed
    and converted to pairs on the server from the order line's unit.
    """

    color_breakdown: str = Field(default="", max_length=1000)
