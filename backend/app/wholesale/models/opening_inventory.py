"""Immutable, independently auditable POS opening inventory; never a purchase."""
import uuid
from datetime import date, datetime
from sqlalchemy import String, Date, DateTime, JSON, UniqueConstraint, func
from sqlalchemy.orm import Mapped, mapped_column
from app.db.base import Base

class OpeningInventoryBatch(Base):
    __tablename__ = "wholesale_opening_inventory_batches"
    __table_args__ = (UniqueConstraint("location", name="uq_opening_inventory_location"), UniqueConstraint("fingerprint", name="uq_opening_inventory_fingerprint"))
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    branch_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    location: Mapped[str] = mapped_column(String(255), nullable=False)
    filename: Mapped[str] = mapped_column(String(255), nullable=False)
    fingerprint: Mapped[str] = mapped_column(String(64), nullable=False)
    file_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    opening_on: Mapped[date] = mapped_column(Date, nullable=False)
    recorded_by: Mapped[str] = mapped_column(String(36), nullable=False)
    rows: Mapped[list] = mapped_column(JSON, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())
