import uuid
from datetime import datetime
from sqlalchemy import String, JSON, Numeric, DateTime, ForeignKey, func
from sqlalchemy.orm import Mapped, mapped_column
from app.db.base import Base

class WarehouseSale(Base):
    __tablename__ = "wholesale_warehouse_sales"
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    branch_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    recorded_by: Mapped[str] = mapped_column(String(36), nullable=False)
    payload_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    selling_type: Mapped[str] = mapped_column(String(20), nullable=False)
    order_id: Mapped[str | None] = mapped_column(ForeignKey("wholesale_customer_orders.id", ondelete="RESTRICT"), nullable=True)
    result: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())
