from datetime import date, datetime
from typing import Optional, List
from decimal import Decimal

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    Enum,
    FetchedValue,
    ForeignKey,
    ForeignKeyConstraint,
    Integer,
    Index,
    JSON,
    Numeric,
    String,
    UniqueConstraint,
    func,
)
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.base import Base


class GroceryCategory(Base):
    __tablename__ = "grocery_categories"
    __table_args__ = {"schema": "grocery"}

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(100), unique=True, nullable=False)
    description: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())

    products: Mapped[list["GroceryProduct"]] = relationship(back_populates="category")


class GrocerySupplier(Base):
    __tablename__ = "grocery_suppliers"
    __table_args__ = {"schema": "grocery"}

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(100), unique=True, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class GroceryProduct(Base):
    __tablename__ = "grocery_products"
    __table_args__ = {"schema": "grocery"}

    id: Mapped[int] = mapped_column(BigInteger().with_variant(Integer, "sqlite"), primary_key=True, autoincrement=True)
    category_id: Mapped[Optional[int]] = mapped_column(Integer, ForeignKey("grocery.grocery_categories.id"), nullable=True)
    sku_code: Mapped[Optional[str]] = mapped_column(String(50), unique=True, nullable=True)
    name: Mapped[str] = mapped_column(String(150), nullable=False)
    units_per_box: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    unit_mode: Mapped[str] = mapped_column(String(10), nullable=False, default="BOTH", server_default="BOTH")
    selling_price_box: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False, default=0.00)
    selling_price_piece: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False, default=0.00)
    image_url: Mapped[Optional[str]] = mapped_column(String(500), nullable=True)
    image_urls: Mapped[Optional[list[str]]] = mapped_column(ARRAY(String).with_variant(JSON, "sqlite"), nullable=True, default=list)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1, server_default="1")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())

    category: Mapped[Optional["GroceryCategory"]] = relationship(back_populates="products")


class GroceryPaymentMethod(Base):
    __tablename__ = "grocery_payment_methods"
    __table_args__ = {"schema": "grocery"}

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(100), unique=True, nullable=False)
    code: Mapped[str] = mapped_column(String(50), unique=True, nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class GroceryPurchaseOrder(Base):
    __tablename__ = "grocery_purchase_orders"
    __table_args__ = (
        UniqueConstraint("branch_id", "order_no", name="uq_grocery_purchase_orders_branch_no"),
        UniqueConstraint("id", "branch_id", name="uq_grocery_purchase_orders_id_branch"),
        CheckConstraint("length(trim(order_no)) > 0", name="ck_grocery_purchase_orders_order_no"),
        CheckConstraint("version > 0", name="ck_grocery_purchase_orders_version"),
        CheckConstraint("origin IN ('legacy', 'new')", name="ck_grocery_purchase_orders_origin"),
        {"schema": "grocery"},
    )

    id: Mapped[int] = mapped_column(BigInteger().with_variant(Integer, "sqlite"), primary_key=True, autoincrement=True)
    branch_id: Mapped[str] = mapped_column(String(36), ForeignKey("branches.id"), nullable=False)
    order_no: Mapped[str] = mapped_column(String(50), nullable=False)
    order_date: Mapped[date] = mapped_column(Date, nullable=False)
    supplier_id: Mapped[Optional[int]] = mapped_column(Integer, ForeignKey("grocery.grocery_suppliers.id"), nullable=True)
    status: Mapped[str] = mapped_column(String(20), nullable=False, server_default="active")
    version: Mapped[int] = mapped_column(Integer, nullable=False, server_default="1")
    origin: Mapped[str] = mapped_column(String(20), nullable=False)
    created_by: Mapped[Optional[str]] = mapped_column(String(36), nullable=True)
    updated_by: Mapped[Optional[str]] = mapped_column(String(36), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())


class GrocerySaleOrder(Base):
    __tablename__ = "grocery_sale_orders"
    __table_args__ = (
        UniqueConstraint("branch_id", "order_no", name="uq_grocery_sale_orders_branch_no"),
        UniqueConstraint("id", "branch_id", name="uq_grocery_sale_orders_id_branch"),
        CheckConstraint("length(trim(order_no)) > 0", name="ck_grocery_sale_orders_order_no"),
        CheckConstraint("version > 0", name="ck_grocery_sale_orders_version"),
        CheckConstraint("origin IN ('legacy', 'new')", name="ck_grocery_sale_orders_origin"),
        {"schema": "grocery"},
    )

    id: Mapped[int] = mapped_column(BigInteger().with_variant(Integer, "sqlite"), primary_key=True, autoincrement=True)
    branch_id: Mapped[str] = mapped_column(String(36), ForeignKey("branches.id"), nullable=False)
    order_no: Mapped[str] = mapped_column(String(50), nullable=False)
    order_date: Mapped[date] = mapped_column(Date, nullable=False)
    customer_name: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    payment_method: Mapped[Optional[str]] = mapped_column(String(50), nullable=True)
    status: Mapped[str] = mapped_column(String(20), nullable=False, server_default="active")
    version: Mapped[int] = mapped_column(Integer, nullable=False, server_default="1")
    origin: Mapped[str] = mapped_column(String(20), nullable=False)
    created_by: Mapped[Optional[str]] = mapped_column(String(36), nullable=True)
    updated_by: Mapped[Optional[str]] = mapped_column(String(36), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())


class GroceryVoidedOrder(Base):
    __tablename__ = "grocery_voided_orders"
    __table_args__ = (
        UniqueConstraint("kind", "order_id", name="uq_grocery_voided_orders_identity"),
        CheckConstraint("kind IN ('purchase', 'sale')", name="ck_grocery_voided_orders_kind"),
        Index("ix_grocery_voided_orders_branch_time", "branch_id", "voided_at"),
        {"schema": "grocery"},
    )

    id: Mapped[int] = mapped_column(BigInteger().with_variant(Integer, "sqlite"), primary_key=True, autoincrement=True)
    branch_id: Mapped[str] = mapped_column(String(36), ForeignKey("branches.id"), nullable=False)
    kind: Mapped[str] = mapped_column(String(10), nullable=False)
    order_id: Mapped[Optional[int]] = mapped_column(BigInteger, nullable=True)
    order_no: Mapped[Optional[str]] = mapped_column(String(50), nullable=True)
    reason: Mapped[str] = mapped_column(String(255), nullable=False)
    voided_by: Mapped[str] = mapped_column(String(36), nullable=False)
    voided_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
    lines: Mapped[list[dict]] = mapped_column(JSON, nullable=False)


class GroceryPurchase(Base):
    __tablename__ = "grocery_purchases"
    __table_args__ = (
        ForeignKeyConstraint(["order_id", "branch_id"], ["grocery.grocery_purchase_orders.id", "grocery.grocery_purchase_orders.branch_id"], name="fk_grocery_purchases_order_branch"),
        Index("ix_grocery_purchases_order_id", "order_id"),
        {"schema": "grocery"},
    )

    id: Mapped[int] = mapped_column(BigInteger().with_variant(Integer, "sqlite"), primary_key=True, autoincrement=True)
    branch_id: Mapped[str] = mapped_column(String(36), ForeignKey("branches.id"), nullable=False)
    order_id: Mapped[Optional[int]] = mapped_column(BigInteger, nullable=True)
    product_id: Mapped[int] = mapped_column(BigInteger, ForeignKey("grocery.grocery_products.id"), nullable=False)
    supplier_id: Mapped[int] = mapped_column(Integer, ForeignKey("grocery.grocery_suppliers.id"), nullable=False)
    purchase_date: Mapped[date] = mapped_column(Date, nullable=False)
    operator_name: Mapped[Optional[str]] = mapped_column(String(50), nullable=True)

    manufacture_date: Mapped[Optional[date]] = mapped_column(Date, nullable=True)
    expire_date: Mapped[Optional[date]] = mapped_column(Date, nullable=True)

    units_per_box_snapshot: Mapped[int] = mapped_column(Integer, nullable=False)
    boxes_qty: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    pieces_qty: Mapped[int] = mapped_column(Integer, nullable=False, default=0)

    # Generated stored columns in DB
    total_units_in: Mapped[int] = mapped_column(Integer, server_default=FetchedValue())
    price_per_box: Mapped[Decimal] = mapped_column(Numeric(12, 2), nullable=False, default=0.00)
    price_per_piece: Mapped[Optional[Decimal]] = mapped_column(Numeric(12, 2), nullable=True)
    freight_total: Mapped[Decimal] = mapped_column(Numeric(12, 2), nullable=False, default=0.00)

    goods_amount: Mapped[Decimal] = mapped_column(Numeric(12, 2), server_default=FetchedValue())
    total_landed_cost: Mapped[Decimal] = mapped_column(Numeric(12, 2), server_default=FetchedValue())
    cost_per_piece: Mapped[Decimal] = mapped_column(Numeric(12, 4), server_default=FetchedValue())

    image_url: Mapped[Optional[str]] = mapped_column(String(500), nullable=True)
    image_urls: Mapped[Optional[list[str]]] = mapped_column(ARRAY(String).with_variant(JSON, "sqlite"), nullable=True, default=list)
    purchase_order_no: Mapped[Optional[str]] = mapped_column(String(50), nullable=True, index=True)

    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class GroceryInventory(Base):
    __tablename__ = "grocery_inventory"
    __table_args__ = {"schema": "grocery"}

    branch_id: Mapped[str] = mapped_column(String(36), ForeignKey("branches.id"), primary_key=True)
    product_id: Mapped[int] = mapped_column(BigInteger, ForeignKey("grocery.grocery_products.id"), primary_key=True)
    total_units: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    avg_cost_per_piece: Mapped[Decimal] = mapped_column(Numeric(12, 4), nullable=False, default=0.0000)
    manufacture_date: Mapped[Optional[date]] = mapped_column(Date, nullable=True)
    earliest_expire_date: Mapped[Optional[date]] = mapped_column(Date, nullable=True)
    image_url: Mapped[Optional[str]] = mapped_column(String(500), nullable=True)
    image_urls: Mapped[Optional[list[str]]] = mapped_column(ARRAY(String).with_variant(JSON, "sqlite"), nullable=True, default=list)
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1, server_default="1")
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())


class GroceryStockMovement(Base):
    __tablename__ = "grocery_stock_movements"
    __table_args__ = {"schema": "grocery"}

    id: Mapped[int] = mapped_column(BigInteger().with_variant(Integer, "sqlite"), primary_key=True, autoincrement=True)
    branch_id: Mapped[str] = mapped_column(String(36), ForeignKey("branches.id"), nullable=False)
    product_id: Mapped[int] = mapped_column(BigInteger, ForeignKey("grocery.grocery_products.id"), nullable=False)
    ref_type: Mapped[str] = mapped_column(String(50), nullable=False)
    ref_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    qty_change: Mapped[int] = mapped_column(Integer, nullable=False)
    balance_after: Mapped[int] = mapped_column(Integer, nullable=False)
    created_by: Mapped[Optional[str]] = mapped_column(String(36), nullable=True)
    reason: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    ref_movement_id: Mapped[Optional[int]] = mapped_column(BigInteger, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class GrocerySale(Base):
    __tablename__ = "grocery_sales"
    __table_args__ = (
        ForeignKeyConstraint(["order_id", "branch_id"], ["grocery.grocery_sale_orders.id", "grocery.grocery_sale_orders.branch_id"], name="fk_grocery_sales_order_branch"),
        Index("ix_grocery_sales_order_id", "order_id"),
        {"schema": "grocery"},
    )

    id: Mapped[int] = mapped_column(BigInteger().with_variant(Integer, "sqlite"), primary_key=True, autoincrement=True)
    branch_id: Mapped[str] = mapped_column(String(36), ForeignKey("branches.id"), nullable=False)
    order_id: Mapped[Optional[int]] = mapped_column(BigInteger, nullable=True)
    product_id: Mapped[int] = mapped_column(BigInteger, ForeignKey("grocery.grocery_products.id"), nullable=False)
    sale_date: Mapped[date] = mapped_column(Date, nullable=False)
    operator_name: Mapped[Optional[str]] = mapped_column(String(50), nullable=True)
    customer_name: Mapped[Optional[str]] = mapped_column(String(100), nullable=True)
    payment_method: Mapped[str] = mapped_column(String(50), nullable=False, default="Cash")

    units_per_box_snapshot: Mapped[int] = mapped_column(Integer, nullable=False)
    boxes_sold: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    pieces_sold: Mapped[int] = mapped_column(Integer, nullable=False, default=0)

    price_per_box: Mapped[Decimal] = mapped_column(Numeric(12, 2), nullable=False, default=0.00)
    price_per_piece: Mapped[Decimal] = mapped_column(Numeric(12, 2), nullable=False, default=0.00)

    deducted_units: Mapped[int] = mapped_column(Integer, server_default=FetchedValue())
    total_amount: Mapped[Decimal] = mapped_column(Numeric(12, 2), server_default=FetchedValue())
    paid_amount: Mapped[Decimal] = mapped_column(Numeric(12, 2), nullable=False, default=0.00)
    debt_amount: Mapped[Decimal] = mapped_column(Numeric(12, 2), server_default=FetchedValue())

    cost_per_piece_snapshot: Mapped[Decimal] = mapped_column(Numeric(12, 4), nullable=False)
    cost_amount: Mapped[Decimal] = mapped_column(Numeric(12, 2), server_default=FetchedValue())
    profit: Mapped[Decimal] = mapped_column(Numeric(12, 2), server_default=FetchedValue())

    sale_order_no: Mapped[Optional[str]] = mapped_column(String(50), nullable=True, index=True)
    discount_amount: Mapped[Decimal] = mapped_column(Numeric(12, 2), nullable=False, default=0.00)
    image_url: Mapped[Optional[str]] = mapped_column(String(500), nullable=True)
    image_urls: Mapped[Optional[list[str]]] = mapped_column(ARRAY(String).with_variant(JSON, "sqlite"), nullable=True, default=list)

    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class GroceryDailyClosing(Base):
    __tablename__ = "grocery_daily_closings"
    __table_args__ = (
        UniqueConstraint("branch_id", "closing_date", name="uq_grocery_daily_closing_branch_date"),
        {"schema": "grocery"},
    )

    id: Mapped[int] = mapped_column(BigInteger().with_variant(Integer, "sqlite"), primary_key=True, autoincrement=True)
    branch_id: Mapped[str] = mapped_column(String(36), ForeignKey("branches.id"), nullable=False)
    closing_date: Mapped[date] = mapped_column(Date, nullable=False)
    operator_name: Mapped[Optional[str]] = mapped_column(String(50), nullable=True)

    cash_breakdown: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    cash_total: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False, default=0.00)
    starting_cash: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False, default=0.00)

    online_breakdown: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    online_total: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False, default=0.00)

    total_counted: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False, default=0.00)

    system_cash_sales: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False, default=0.00)
    system_online_sales: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False, default=0.00)
    system_total_sales: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False, default=0.00)

    cash_expenses: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False, default=0.00)
    online_expenses: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False, default=0.00)
    total_expenses: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False, default=0.00)

    expected_cash: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False, default=0.00)
    cash_difference: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False, default=0.00)
    online_difference: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False, default=0.00)
    total_difference: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False, default=0.00)

    notes: Mapped[Optional[str]] = mapped_column(String(500), nullable=True)
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1, server_default="1")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class GroceryGeneralCost(Base):
    __tablename__ = "grocery_general_costs"
    __table_args__ = {"schema": "grocery"}

    id: Mapped[int] = mapped_column(BigInteger().with_variant(Integer, "sqlite"), primary_key=True, autoincrement=True)
    branch_id: Mapped[str] = mapped_column(String(36), ForeignKey("branches.id"), nullable=False)
    cost_date: Mapped[date] = mapped_column(Date, nullable=False)
    category: Mapped[str] = mapped_column(String(100), nullable=False)
    amount: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False, default=0.00)
    payment_method: Mapped[str] = mapped_column(String(50), nullable=False, default="Cash")
    description: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    operator_name: Mapped[Optional[str]] = mapped_column(String(50), nullable=True)
    image_url: Mapped[Optional[str]] = mapped_column(String(500), nullable=True)
    image_urls: Mapped[Optional[List[str]]] = mapped_column(JSON, nullable=True, default=list)
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1, server_default="1")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class GroceryIdempotencyKey(Base):
    __tablename__ = "grocery_idempotency_keys"
    __table_args__ = (
        UniqueConstraint(
            "branch_id",
            "user_id",
            "endpoint",
            "idempotency_key",
            name="uq_grocery_idempotency_scope",
        ),
        Index("ix_grocery_idempotency_expires_at", "expires_at"),
        {"schema": "grocery"},
    )

    id: Mapped[int] = mapped_column(BigInteger().with_variant(Integer, "sqlite"), primary_key=True, autoincrement=True)
    branch_id: Mapped[str] = mapped_column(String(36), ForeignKey("branches.id"), nullable=False)
    user_id: Mapped[str] = mapped_column(String(36), nullable=False)
    endpoint: Mapped[str] = mapped_column(String(120), nullable=False)
    idempotency_key: Mapped[str] = mapped_column(String(100), nullable=False)
    request_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="in_progress", server_default="in_progress")
    response_status: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    response_body: Mapped[Optional[dict]] = mapped_column(JSON, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
