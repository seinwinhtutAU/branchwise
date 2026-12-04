from datetime import date, datetime
from decimal import Decimal
from typing import List, Literal, Optional
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

UnitMode = Literal["BOTH", "BOX", "PIECE"]


def _validate_mfg_exp_order(manufacture_date: Optional[date], expire_date: Optional[date]) -> None:
    if manufacture_date and expire_date and expire_date < manufacture_date:
        raise ValueError("expire_date cannot be earlier than manufacture_date")


class CategoryCreate(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    description: Optional[str] = Field(default=None, max_length=255)


class CategoryOut(BaseModel):
    id: int
    name: str
    description: Optional[str] = None

    model_config = ConfigDict(from_attributes=True)


class BatchDeleteRequest(BaseModel):
    ids: List[int] = Field(min_length=1)
    force: bool = False
    reason: Optional[str] = Field(default=None, max_length=255)
    expected_versions: dict[str, int] = Field(default_factory=dict)


class InventoryAdjustRequest(BaseModel):
    branch_id: str
    product_id: int
    adjusted_units: int
    reason: str = Field(min_length=1, max_length=255)
    operator_name: Optional[str] = None
    cost_per_piece: Optional[Decimal] = Field(default=None, ge=0)
    expected_version: Optional[int] = None
    count_started_at: Optional[datetime] = None


class BatchDatesUpdate(BaseModel):
    manufacture_date: Optional[date] = None
    expire_date: Optional[date] = None

    @model_validator(mode="after")
    def _check_dates(self):
        _validate_mfg_exp_order(self.manufacture_date, self.expire_date)
        return self


class InventoryDatesUpdate(BaseModel):
    branch_id: str
    product_id: int
    manufacture_date: Optional[date] = None
    expire_date: Optional[date] = None

    @model_validator(mode="after")
    def _check_dates(self):
        _validate_mfg_exp_order(self.manufacture_date, self.expire_date)
        return self


class SupplierCreate(BaseModel):
    name: str = Field(min_length=1, max_length=100)


class SupplierOut(BaseModel):
    id: int
    name: str

    model_config = ConfigDict(from_attributes=True)


class ProductCreate(BaseModel):
    name: str = Field(min_length=1, max_length=150)
    category_id: Optional[int] = None
    sku_code: Optional[str] = Field(default=None, max_length=50)
    units_per_box: int = Field(default=1, gt=0)
    unit_mode: Optional[UnitMode] = None
    selling_price_box: Decimal = Field(default=Decimal("0.00"), ge=0)
    selling_price_piece: Decimal = Field(default=Decimal("0.00"), ge=0)
    image_url: Optional[str] = Field(default=None, max_length=500)
    image_urls: List[str] = Field(default_factory=list)


class ProductUpdate(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=150)
    category_id: Optional[int] = None
    sku_code: Optional[str] = Field(default=None, max_length=50)
    units_per_box: Optional[int] = Field(default=None, gt=0)
    unit_mode: Optional[UnitMode] = None
    selling_price_box: Optional[Decimal] = Field(default=None, ge=0)
    selling_price_piece: Optional[Decimal] = Field(default=None, ge=0)
    image_url: Optional[str] = Field(default=None, max_length=500)
    image_urls: Optional[List[str]] = None
    expected_version: Optional[int] = Field(default=None, ge=1)


class ProductOut(BaseModel):
    id: int
    category_id: Optional[int] = None
    category_name: Optional[str] = None
    sku_code: Optional[str] = None
    name: str
    units_per_box: int
    unit_mode: UnitMode = "BOTH"
    selling_price_box: Decimal = Decimal("0.00")
    selling_price_piece: Decimal = Decimal("0.00")
    image_url: Optional[str] = None
    image_urls: List[str] = Field(default_factory=list)
    version: int = 1

    model_config = ConfigDict(from_attributes=True)


class PaymentMethodCreate(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    code: Optional[str] = Field(default=None, max_length=50)


class PaymentMethodOut(BaseModel):
    id: int
    name: str
    code: str
    is_active: bool
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)


class InventoryItemOut(BaseModel):
    product_id: int
    stock_code: Optional[str] = None
    product_name: str
    category_name: Optional[str] = None
    pieces_per_box: int
    unit_mode: UnitMode = "BOTH"
    boxes_in_stock: int
    pieces_in_stock: int
    buying_price_box: Decimal
    buying_price_piece: Decimal
    selling_price_box: Decimal
    selling_price_piece: Decimal
    manufacture_date: Optional[date] = None
    expire_date: Optional[date] = None
    supplier_name: Optional[str] = None
    last_inbound_date: Optional[date] = None
    last_inbound_time: Optional[datetime] = None
    total_stock_value: Decimal
    image_url: Optional[str] = None
    image_urls: List[str] = Field(default_factory=list)
    inventory_image_url: Optional[str] = None
    inventory_image_urls: List[str] = Field(default_factory=list)
    inventory_version: int = 0


class PurchaseCreate(BaseModel):
    branch_id: str
    product_id: int
    supplier_id: int
    purchase_date: date
    operator_name: Optional[str] = Field(default=None, max_length=50)
    manufacture_date: Optional[date] = None
    expire_date: Optional[date] = None
    boxes_qty: int = Field(default=0, ge=0)
    pieces_qty: int = Field(default=0, ge=0)
    price_per_box: Decimal = Field(default=Decimal("0.00"), ge=0)
    price_per_piece: Optional[Decimal] = Field(default=None, ge=0)
    freight_total: Decimal = Field(default=Decimal("0.00"), ge=0)
    purchase_order_no: Optional[str] = Field(default=None, max_length=50)
    image_url: Optional[str] = None
    image_urls: List[str] = Field(default_factory=list)

    @model_validator(mode="after")
    def _check_dates(self):
        _validate_mfg_exp_order(self.manufacture_date, self.expire_date)
        return self


class PurchaseUpdate(BaseModel):
    supplier_id: Optional[int] = None
    purchase_date: Optional[date] = None
    operator_name: Optional[str] = Field(default=None, max_length=50)
    manufacture_date: Optional[date] = None
    expire_date: Optional[date] = None
    boxes_qty: Optional[int] = Field(default=None, ge=0)
    pieces_qty: Optional[int] = Field(default=None, ge=0)
    price_per_box: Optional[Decimal] = Field(default=None, ge=0)
    price_per_piece: Optional[Decimal] = Field(default=None, ge=0)
    freight_total: Optional[Decimal] = Field(default=None, ge=0)

    @model_validator(mode="after")
    def _check_dates(self):
        _validate_mfg_exp_order(self.manufacture_date, self.expire_date)
        return self


class PurchaseOut(BaseModel):
    id: int
    branch_id: str
    product_id: int
    stock_code: Optional[str] = None
    product_name: str
    category_name: Optional[str] = None
    supplier_id: int
    supplier_name: str
    purchase_date: date
    boxes_qty: int
    pieces_qty: int
    total_units_in: int
    price_per_box: Decimal
    price_per_piece: Optional[Decimal] = None
    goods_amount: Optional[Decimal] = None
    freight_total: Decimal
    total_landed_cost: Decimal
    cost_per_piece: Decimal
    expire_date: Optional[date] = None
    purchase_order_no: Optional[str] = None
    image_url: Optional[str] = None
    image_urls: List[str] = Field(default_factory=list)
    purchase_image_url: Optional[str] = None
    purchase_image_urls: List[str] = Field(default_factory=list)
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)


class SaleCreate(BaseModel):
    branch_id: str
    product_id: int
    sale_date: date
    operator_name: Optional[str] = Field(default=None, max_length=50)
    customer_name: Optional[str] = Field(default=None, max_length=100)
    payment_method: Optional[str] = Field(default="Cash", max_length=50)
    sale_order_no: Optional[str] = Field(default=None, max_length=50)
    discount_amount: Decimal = Field(default=Decimal("0.00"), ge=0)
    boxes_sold: int = Field(default=0, ge=0)
    pieces_sold: int = Field(default=0, ge=0)
    price_per_box: Decimal = Field(default=Decimal("0.00"), ge=0)
    price_per_piece: Decimal = Field(default=Decimal("0.00"), ge=0)
    paid_amount: Decimal = Field(default=Decimal("0.00"), ge=0)
    image_url: Optional[str] = None
    image_urls: List[str] = Field(default_factory=list)


class SaleBatchItem(BaseModel):
    product_id: int
    boxes_sold: int = Field(default=0, ge=0)
    pieces_sold: int = Field(default=0, ge=0)
    price_per_box: Decimal = Field(default=Decimal("0.00"), ge=0)
    price_per_piece: Decimal = Field(default=Decimal("0.00"), ge=0)
    paid_amount: Optional[Decimal] = Field(default=None, ge=0)


class SaleBatchCreate(BaseModel):
    branch_id: str
    expected_version: Optional[int] = Field(default=None, ge=1)
    sale_date: date
    operator_name: Optional[str] = Field(default=None, max_length=50)
    customer_name: Optional[str] = Field(default=None, max_length=100)
    payment_method: Optional[str] = Field(default="Cash", max_length=50)
    sale_order_no: Optional[str] = Field(default=None, max_length=50)
    discount_amount: Decimal = Field(default=Decimal("0.00"), ge=0)
    image_url: Optional[str] = None
    image_urls: List[str] = Field(default_factory=list)
    items: List[SaleBatchItem] = Field(min_length=1)


class PurchaseBatchItem(BaseModel):
    product_id: int
    boxes_qty: int = Field(default=0, ge=0)
    pieces_qty: int = Field(default=0, ge=0)
    price_per_box: Decimal = Field(default=Decimal("0.00"), ge=0)
    price_per_piece: Optional[Decimal] = Field(default=None, ge=0)
    freight_portion: Optional[Decimal] = Field(default=None, ge=0)
    selling_price_box: Optional[Decimal] = Field(default=None, ge=0)
    selling_price_piece: Optional[Decimal] = Field(default=None, ge=0)
    manufacture_date: Optional[date] = None
    expire_date: Optional[date] = None

    @model_validator(mode="after")
    def _check_dates(self):
        _validate_mfg_exp_order(self.manufacture_date, self.expire_date)
        return self


class PurchaseBatchCreate(BaseModel):
    branch_id: str
    expected_version: Optional[int] = Field(default=None, ge=1)
    supplier_id: int
    purchase_date: date
    operator_name: Optional[str] = Field(default=None, max_length=50)
    freight_total: Decimal = Field(default=Decimal("0.00"), ge=0)
    purchase_order_no: Optional[str] = Field(default=None, max_length=50)
    image_url: Optional[str] = None
    image_urls: List[str] = Field(default_factory=list)
    items: List[PurchaseBatchItem] = Field(min_length=1)


class SaleUpdate(BaseModel):
    customer_name: Optional[str] = Field(default=None, max_length=100)
    payment_method: Optional[str] = Field(default=None, max_length=50)
    operator_name: Optional[str] = Field(default=None, max_length=50)
    paid_amount: Optional[Decimal] = Field(default=None, ge=0)


class SaleOrderPaymentLine(BaseModel):
    id: int
    paid_amount: Decimal = Field(ge=0)


class SaleOrderMetadataUpdate(BaseModel):
    branch_id: str
    expected_version: Optional[int] = Field(default=None, ge=1)
    customer_name: Optional[str] = None
    payment_method: str = Field(min_length=1, max_length=50)
    operator_name: Optional[str] = Field(default=None, max_length=50)
    payments: List[SaleOrderPaymentLine] = Field(min_length=1)


class SaleOut(BaseModel):
    id: int
    branch_id: str
    product_id: int
    stock_code: Optional[str] = None
    product_name: str
    category_name: Optional[str] = None
    sale_date: date
    customer_name: Optional[str] = None
    payment_method: Optional[str] = "Cash"
    sale_order_no: Optional[str] = None
    discount_amount: Decimal = Field(default=Decimal("0.00"))
    boxes_sold: int
    pieces_sold: int
    deducted_units: int
    price_per_box: Decimal
    price_per_piece: Decimal
    total_amount: Decimal
    paid_amount: Decimal
    debt_amount: Decimal
    profit: Decimal
    image_url: Optional[str] = None
    image_urls: List[str] = Field(default_factory=list)
    created_by: Optional[str] = None
    reason: Optional[str] = None
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)


class MovementOut(BaseModel):
    id: int
    branch_id: str
    product_id: int
    stock_code: Optional[str] = None
    product_name: str
    category_name: Optional[str] = None
    units_per_box: Optional[int] = 1
    unit_mode: UnitMode = "BOTH"
    ref_type: str
    ref_id: int
    qty_change: int
    balance_after: int
    image_url: Optional[str] = None
    image_urls: List[str] = Field(default_factory=list)
    created_by: Optional[str] = None
    reason: Optional[str] = None
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)


class OverviewStatsOut(BaseModel):
    total_products: int
    total_stock_value: Decimal
    total_boxes: int
    total_pieces: int
    total_debt: Decimal
    gross_profit_today: Decimal = Decimal("0.00")
    total_expenses_today: Decimal = Decimal("0.00")
    total_profit_today: Decimal


class GeneralCostCreate(BaseModel):
    branch_id: str
    cost_date: date
    category: str = Field(min_length=1, max_length=100)
    amount: Decimal = Field(gt=0)
    payment_method: str = Field(default="Cash", max_length=50)
    description: Optional[str] = Field(default=None, max_length=255)
    operator_name: Optional[str] = Field(default=None, max_length=50)
    image_url: Optional[str] = None
    image_urls: Optional[List[str]] = Field(default_factory=list)

    @field_validator("category")
    @classmethod
    def _validate_category_non_blank(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("category cannot be empty")
        return cleaned


class GeneralCostUpdate(BaseModel):
    cost_date: Optional[date] = None
    category: Optional[str] = Field(default=None, min_length=1, max_length=100)
    amount: Optional[Decimal] = Field(default=None, gt=0)
    payment_method: Optional[str] = Field(default=None, max_length=50)
    description: Optional[str] = Field(default=None, max_length=255)
    operator_name: Optional[str] = Field(default=None, max_length=50)
    image_url: Optional[str] = None
    image_urls: Optional[List[str]] = None
    expected_version: Optional[int] = Field(default=None, ge=1)

    @field_validator("category")
    @classmethod
    def _validate_category_non_blank(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("category cannot be empty")
        return cleaned


class GeneralCostOut(BaseModel):
    id: int
    branch_id: str
    cost_date: date
    category: str
    amount: Decimal
    payment_method: str
    description: Optional[str] = None
    operator_name: Optional[str] = None
    image_url: Optional[str] = None
    image_urls: Optional[List[str]] = []
    version: int = 1
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)


class DailyClosingPreviewOut(BaseModel):
    closing_date: date
    branch_id: str
    system_cash_sales: Decimal
    system_online_sales: Decimal
    system_online_by_method: dict
    system_total_sales: Decimal
    cash_expenses: Decimal
    online_expenses: Decimal
    online_expenses_by_method: dict = Field(default_factory=dict)
    total_expenses: Decimal
    expected_cash_drawer: Decimal


class DailyClosingCreate(BaseModel):
    branch_id: str
    closing_date: date
    operator_name: Optional[str] = Field(default=None, max_length=50)
    starting_cash: Decimal = Field(default=Decimal("0.00"), ge=0)
    cash_breakdown: dict = Field(default_factory=dict)
    cash_total: Decimal = Field(default=Decimal("0.00"), ge=0)
    online_breakdown: dict = Field(default_factory=dict)
    online_total: Decimal = Field(default=Decimal("0.00"), ge=0)
    notes: Optional[str] = Field(default=None, max_length=500)
    expected_version: Optional[int] = Field(default=None, ge=1)


class DailyClosingUpdate(BaseModel):
    closing_date: Optional[date] = None
    operator_name: Optional[str] = Field(default=None, max_length=50)
    starting_cash: Optional[Decimal] = Field(default=None, ge=0)
    cash_breakdown: Optional[dict] = None
    cash_total: Optional[Decimal] = Field(default=None, ge=0)
    online_breakdown: Optional[dict] = None
    online_total: Optional[Decimal] = Field(default=None, ge=0)
    notes: Optional[str] = Field(default=None, max_length=500)
    expected_version: Optional[int] = Field(default=None, ge=1)


class DailyClosingOut(BaseModel):
    id: int
    branch_id: str
    closing_date: date
    operator_name: Optional[str] = None
    starting_cash: Decimal = Decimal("0.00")
    cash_breakdown: dict
    cash_total: Decimal
    online_breakdown: dict
    online_total: Decimal
    total_counted: Decimal
    system_cash_sales: Decimal
    system_online_sales: Decimal
    system_total_sales: Decimal
    cash_expenses: Decimal
    online_expenses: Decimal
    total_expenses: Decimal
    expected_cash: Decimal
    cash_difference: Decimal
    online_difference: Decimal
    total_difference: Decimal
    notes: Optional[str] = None
    version: int = 1
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)


class DashboardTopProductOut(BaseModel):
    product_id: int
    product_name: str
    boxes_sold: int
    pieces_sold: int
    revenue: Decimal
    profit: Decimal


class DashboardCashVoucherOut(BaseModel):
    sale_no: str
    paid_amount: Decimal
    total_amount: Decimal


class DashboardSummaryOut(BaseModel):
    branch_id: str
    target_date: date
    total_sales_revenue: Decimal
    total_paid_sales: Decimal
    total_cogs: Decimal
    gross_profit: Decimal
    total_expenses: Decimal
    net_profit: Decimal
    total_purchases: Decimal
    bills_count: int
    total_boxes_sold: int
    total_pieces_sold: int
    top_selling: List[DashboardTopProductOut] = Field(default_factory=list)
    cash_sales_vouchers: List[DashboardCashVoucherOut] = Field(default_factory=list)
    closing_preview: DailyClosingPreviewOut
    daily_closing: Optional[DailyClosingOut] = None
    payment_methods: List[str] = Field(default_factory=list)

