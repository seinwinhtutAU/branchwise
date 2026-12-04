from datetime import date
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field, model_validator

from app.wholesale.models.entities import WholesaleUnit


class VoucherGateUpdate(BaseModel):
    gate: str = Field(min_length=1, max_length=255)
    version_id: int | None = Field(default=None, ge=1)


class SupplyLinkIn(BaseModel):
    """Part of a voucher line that was bought for one customer-order line."""

    order_line_id: str = Field(min_length=1, max_length=36)
    quantity_pairs: int = Field(gt=0)


class VoucherLineLinksIn(BaseModel):
    links: list[SupplyLinkIn] = []


class VoucherLineSellingPriceIn(BaseModel):
    selling_currency_code: str = Field(default="MMK", min_length=3, max_length=3)
    selling_price: float | None = Field(default=None, ge=0)
    original_selling_price: float | None = Field(default=None, ge=0)
    selling_exchange_rate: float | None = Field(default=None, gt=0)


class VoucherLineProductMetaIn(BaseModel):
    display_stock_code: str | None = Field(default=None, min_length=1, max_length=100)
    product_group: str | None = Field(default=None, min_length=1, max_length=60)
    inventory_groups: list[str] | None = Field(default=None, max_length=12)


class VoucherLineIn(BaseModel):
    stock_code: str = Field(min_length=1, max_length=100)
    display_stock_code: str | None = Field(default=None, min_length=1, max_length=100)
    description: str = Field(default="", max_length=500)
    product_group: str = Field(min_length=1, max_length=60)
    inventory_groups: list[str] = Field(default_factory=list, max_length=12)
    color_breakdown: str = Field(min_length=1, max_length=1000)
    unit: WholesaleUnit = WholesaleUnit.SET
    unit_conversions: dict[str, int] = Field(default_factory=lambda: {"pair": 1, "set": 6, "dozen": 12})
    # MMK (the default): buying_price is the Kyat unit price, typed directly.
    # Any other currency_code: original_buying_price/exchange_rate are required
    # instead, and buying_price (if sent at all) is ignored — the server computes the
    # Kyat unit price from them. See app/wholesale/services/currency.py::resolve_money.
    currency_code: str = Field(default="MMK", min_length=3, max_length=3)
    buying_price: float | None = Field(default=None, ge=0)
    original_buying_price: float | None = Field(default=None, ge=0)
    exchange_rate: float | None = Field(default=None, gt=0)
    customer_id: str | None = None
    customer_name: str = Field(default="", max_length=255)
    selling_currency_code: str = Field(default="MMK", min_length=3, max_length=3)
    selling_price: float | None = Field(default=None, ge=0)
    original_selling_price: float | None = Field(default=None, ge=0)
    selling_exchange_rate: float | None = Field(default=None, gt=0)
    delivered_quantity_pairs: int | None = Field(default=None, ge=0)
    color_override: bool = False
    # Optional: the customer-order lines this line is being bought for.
    for_order_lines: list[SupplyLinkIn] = []


class SupplierVoucherIn(BaseModel):
    branch_id: str | None = None
    version_id: int | None = None
    supplier_id: str | None = None
    supplier_name: str = Field(min_length=1, max_length=255)
    voucher_date: date
    # Cargo and packages come with the supplier's slip, later. Left out, an update keeps what is
    # there and a new voucher starts empty.
    carrier_name: str | None = Field(default=None, max_length=255)
    total_packages: int | None = Field(default=None, ge=0)
    # Where the goods are expected to arrive; known when the order is placed.
    receiving_gate: str | None = Field(default=None, max_length=255)
    # A free-form note for the whole voucher. Left out on update, it stays unchanged.
    note: str | None = Field(default=None, max_length=1000)
    # The supplier's discount on the whole voucher: a Kyat amount, a Baht amount or a percentage. Left out, an
    # update keeps what is there and a new voucher has none.
    discount_kind: Literal["none", "amount", "percent", "baht"] | None = None
    discount_value: float | None = Field(default=None, ge=0)
    # With kind "baht": the rate the Baht amount is converted at (required then, ignored otherwise).
    discount_exchange_rate: float | None = Field(default=None, gt=0)
    lines: list[VoucherLineIn] = Field(min_length=1)

    @model_validator(mode="after")
    def _discount_makes_sense(self) -> "SupplierVoucherIn":
        if self.discount_kind == "percent" and (self.discount_value or 0) > 100:
            raise ValueError("A percentage discount cannot be more than 100")
        if self.discount_kind == "baht" and (self.discount_value or 0) > 0 and not self.discount_exchange_rate:
            raise ValueError("A discount in THB needs an exchange rate.")
        return self


class VoucherPaymentIn(BaseModel):
    paid_on: date
    direction: Literal["supplier", "customer"] = "supplier"
    customer_id: str | None = None
    customer_name: str = Field(default="", max_length=255)
    # MMK (the default): amount is the Kyat payment, typed directly. Another currency:
    # original_amount and exchange_rate are required and the server works out the Kyat
    # amount (app/wholesale/services/currency.py::resolve_money).
    currency_code: str = Field(default="MMK", min_length=3, max_length=3)
    amount: float | None = Field(default=None, ge=0)
    original_amount: float | None = Field(default=None, ge=0)
    exchange_rate: float | None = Field(default=None, gt=0)
    image_url: str | None = None
    image_urls: list[str] = Field(default_factory=list)
    note: str = Field(default="", max_length=1000)


class VoucherDeliveryIn(BaseModel):
    voucher_line_id: str = Field(min_length=1, max_length=36)
    location: str = Field(min_length=1, max_length=255)
    color_breakdown: str = Field(min_length=1, max_length=1000)
    unit: WholesaleUnit = WholesaleUnit.SET
    delivered_on: date
    delivery_address: str = Field(default="", max_length=1000)
    note: str = Field(default="", max_length=1000)
    packages_count: int = Field(default=0, ge=0)
    color_override: bool | None = None


class VoucherDeliveryBatchItemIn(BaseModel):
    voucher_line_id: str = Field(min_length=1, max_length=36)
    color_breakdown: str = Field(min_length=1, max_length=1000)
    unit: WholesaleUnit = WholesaleUnit.SET
    color_override: bool | None = None
    use_unassigned_stock: bool = False


class VoucherDeliveryBatchIn(BaseModel):
    customer_name: str = Field(min_length=1, max_length=255)
    location: str = Field(min_length=1, max_length=255)
    delivered_on: date
    delivery_address: str = Field(default="", max_length=1000)
    note: str = Field(default="", max_length=1000)
    packages_count: int = Field(default=0, ge=0)
    items: list[VoucherDeliveryBatchItemIn] = Field(min_length=1)


class CustomerDeliveryBatchItemIn(BaseModel):
    voucher_line_id: str = Field(min_length=1, max_length=36)
    location: str | None = Field(default=None, max_length=255)
    color_breakdown: str = Field(min_length=1, max_length=1000)
    unit: WholesaleUnit = WholesaleUnit.SET
    color_override: bool | None = None
    use_unassigned_stock: bool = False


class CustomerDeliveryBatchIn(BaseModel):
    customer_name: str = Field(min_length=1, max_length=255)
    location: str = Field(default="", max_length=255)
    delivered_on: date
    delivery_address: str = Field(default="", max_length=1000)
    note: str = Field(default="", max_length=1000)
    packages_count: int = Field(default=0, ge=0)
    items: list[CustomerDeliveryBatchItemIn] = Field(min_length=1)


class DirectStockDeliveryLineIn(BaseModel):
    customer_name: str = Field(min_length=1, max_length=255)
    voucher_line_id: str | None = Field(default=None, max_length=36)
    stock_code: str = Field(min_length=1, max_length=100)
    location: str | None = Field(default=None, max_length=255)
    color_breakdown: str = Field(min_length=1, max_length=1000)
    unit: WholesaleUnit = WholesaleUnit.SET
    selling_price: float | None = Field(default=None, ge=0)
    selling_currency_code: Literal["MMK", "THB"] = "MMK"
    original_selling_price: float | None = Field(default=None, ge=0, allow_inf_nan=False)
    selling_exchange_rate: float | None = Field(default=None, gt=0, allow_inf_nan=False)
    color_override: bool | None = None
    use_unassigned_stock: bool = False


class DirectStockDeliveryBatchIn(BaseModel):
    delivered_on: date
    location: str = Field(default="", max_length=255)
    delivery_address: str = Field(default="", max_length=1000)
    packages_count: int = Field(default=0, ge=0)
    discount: float = Field(default=0, ge=0)
    paid: float = Field(default=0, ge=0)
    payment_photos: list[str] = Field(default_factory=list)
    note: str = Field(default="", max_length=1000)
    items: list[DirectStockDeliveryLineIn] = Field(min_length=1)


class CustomerDispatchIn(DirectStockDeliveryBatchIn):
    request_id: UUID


class CustomerPaymentBatchIn(BaseModel):
    paid_on: date
    customer_id: str | None = None
    customer_name: str = Field(min_length=1, max_length=255)
    currency_code: str = Field(default="MMK", min_length=3, max_length=3)
    amount: float | None = Field(default=None, ge=0)
    original_amount: float | None = Field(default=None, ge=0)
    exchange_rate: float | None = Field(default=None, gt=0)
    image_url: str | None = None
    image_urls: list[str] = Field(default_factory=list)
    note: str = Field(default="", max_length=1000)


class CustomerDeliveryBatchUpdateIn(BaseModel):
    delivered_on: date
    delivery_address: str = Field(default="", max_length=1000)
    packages_count: int = Field(default=0, ge=0)
    discount: float | None = Field(default=None, ge=0)
    paid: float | None = Field(default=None, ge=0)
    payment_photos: list[str] | None = None
    note: str = Field(default="", max_length=1000)


class CustomerPaymentUpdateIn(BaseModel):
    paid_on: date
    currency_code: str = Field(default="MMK", min_length=3, max_length=3)
    amount: float | None = Field(default=None, ge=0)
    original_amount: float | None = Field(default=None, ge=0)
    exchange_rate: float | None = Field(default=None, gt=0)
    image_url: str | None = None
    image_urls: list[str] = Field(default_factory=list)
    note: str = Field(default="", max_length=1000)
