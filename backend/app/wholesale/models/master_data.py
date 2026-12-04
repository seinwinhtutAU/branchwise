"""Global reference data used by the wholesale workspace."""

import uuid
from datetime import datetime

from sqlalchemy import JSON, Boolean, DateTime, Enum, ForeignKey, Integer, Numeric, String, UniqueConstraint, func
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.base import Base
from app.wholesale.models.entities import ProductGroup, WholesaleUnit


class _NamedMasterData(Base):
    __abstract__ = True

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    active: Mapped[bool] = mapped_column(nullable=False, default=True, server_default="1")
    created_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now(), onupdate=func.now())


class WholesaleProductStockCode(Base):
    """An alternate label or barcode that resolves to one canonical product."""

    __tablename__ = "wholesale_product_stock_codes"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    product_id: Mapped[str] = mapped_column(
        ForeignKey("wholesale_products.id", ondelete="CASCADE"), nullable=False, index=True
    )
    stock_code: Mapped[str] = mapped_column(String(100), nullable=False, unique=True)
    product: Mapped["WholesaleProduct"] = relationship(back_populates="stock_aliases")


class WholesaleProductIdentity(Base):
    """One physical product, possibly represented by several legacy catalog rows.

    Product rows deliberately remain intact when they are linked: their historical
    documents still point at their original stock codes.  The identity is only the
    common key used when stock is calculated.
    """

    __tablename__ = "wholesale_product_identities"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    canonical_product_id: Mapped[str | None] = mapped_column(
        ForeignKey("wholesale_products.id", ondelete="RESTRICT"), nullable=True, index=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now(), onupdate=func.now())
    members: Mapped[list["WholesaleProduct"]] = relationship(
        back_populates="identity", foreign_keys="WholesaleProduct.identity_id"
    )
    canonical_product: Mapped["WholesaleProduct | None"] = relationship(
        foreign_keys=[canonical_product_id], post_update=True
    )


class WholesaleProduct(Base):
    __tablename__ = "wholesale_products"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    # Nullable for the rolling migration and old direct imports.  Product services
    # create an identity immediately; a missing value behaves as a one-product identity.
    identity_id: Mapped[str | None] = mapped_column(
        ForeignKey("wholesale_product_identities.id", ondelete="RESTRICT"), nullable=True, index=True
    )
    stock_code: Mapped[str] = mapped_column(String(100), nullable=False, unique=True)
    description: Mapped[str] = mapped_column(String(500), nullable=False, default="", server_default="")
    image_url: Mapped[str | None] = mapped_column(String(1000), nullable=True)
    image_urls: Mapped[list] = mapped_column(JSON, nullable=False, default=list, server_default="[]")
    # Flexible product tags, e.g. "Man", "Sandal", "School".  The legacy
    # product_group below remains the single primary group copied to transaction lines.
    product_groups: Mapped[list] = mapped_column(JSON, nullable=False, default=list, server_default="[]")
    product_group: Mapped[ProductGroup] = mapped_column(
        Enum(ProductGroup, name="wholesale_product_group", values_callable=lambda enum_cls: [m.value for m in enum_cls]),
        nullable=False,
        default=ProductGroup.MAN,
    )
    default_unit: Mapped[WholesaleUnit] = mapped_column(
        Enum(WholesaleUnit, name="wholesale_unit", values_callable=lambda enum_cls: [m.value for m in enum_cls]),
        nullable=False,
        default=WholesaleUnit.SET,
        server_default=WholesaleUnit.SET.value,
    )
    default_unit_conversions: Mapped[dict] = mapped_column(
        JSON,
        nullable=False,
        default=lambda: {"pair": 1, "set": 6, "dozen": 12},
        server_default='{"pair": 1, "set": 6, "dozen": 12}',
    )
    # Suggested prices only, in Kyat — what a new customer-order or supplier-voucher line
    # for this product pre-fills with. Never read back once a line exists: each line keeps
    # its own price, since what a factory actually charges or a customer actually pays
    # varies deal to deal. Kept separate (buying vs selling) because the two are rarely
    # close — one is cost, the other carries the markup.
    default_selling_price: Mapped[float] = mapped_column(
        Numeric(14, 2), nullable=False, default=0, server_default="0",
    )
    default_buying_price: Mapped[float] = mapped_column(
        Numeric(14, 2), nullable=False, default=0, server_default="0",
    )
    active: Mapped[bool] = mapped_column(nullable=False, default=True, server_default="1")
    version_id: Mapped[int] = mapped_column(Integer, nullable=False, default=1, server_default="1")
    created_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now(), onupdate=func.now())

    __mapper_args__ = {"version_id_col": version_id}

    stock_aliases: Mapped[list[WholesaleProductStockCode]] = relationship(
        back_populates="product", cascade="all, delete-orphan", order_by="WholesaleProductStockCode.stock_code"
    )
    identity: Mapped[WholesaleProductIdentity | None] = relationship(
        back_populates="members", foreign_keys=[identity_id]
    )


class WholesaleSupplier(_NamedMasterData):
    __tablename__ = "wholesale_suppliers"
    __table_args__ = (UniqueConstraint("name", name="uq_wholesale_suppliers_name"),)

    phone: Mapped[str] = mapped_column(String(100), nullable=False, default="", server_default="")
    address: Mapped[str] = mapped_column(String(1000), nullable=False, default="", server_default="")


class WholesaleCustomer(_NamedMasterData):
    __tablename__ = "wholesale_customers"

    phone: Mapped[str] = mapped_column(String(100), nullable=False, default="", server_default="")
    address: Mapped[str] = mapped_column(String(1000), nullable=False, default="", server_default="")


class WholesaleCarrier(_NamedMasterData):
    """Everyone who carries goods: a cargo company, or a driver between two towns. One list,
    since the same name can be either."""

    __tablename__ = "wholesale_carriers"
    __table_args__ = (UniqueConstraint("name", name="uq_wholesale_carriers_name"),)


class WholesaleDestination(_NamedMasterData):
    __tablename__ = "wholesale_destinations"
    __table_args__ = (UniqueConstraint("name", name="uq_wholesale_destinations_name"),)


class WholesalePlace(_NamedMasterData):
    """Every place goods can be: a stop on a route, a receiving gate, a warehouse. One list, so a
    place is picked from it rather than typed afresh each time (and spelled two ways)."""

    __tablename__ = "wholesale_places"
    __table_args__ = (UniqueConstraint("name", name="uq_wholesale_places_name"),)

    # Explicit role flags so a place can be fixed as a route stop, receiving gate, warehouse, or
    # any combination of the three.
    is_route_place: Mapped[bool] = mapped_column(nullable=False, default=True, server_default="1")
    is_receiving_gate: Mapped[bool] = mapped_column(nullable=False, default=False, server_default="0")
    is_warehouse: Mapped[bool] = mapped_column(nullable=False, default=False, server_default="0")


class WholesaleFeeType(_NamedMasterData):
    """What a cost was for: a carrier fee, porters, a second trip. A new kind is added where it is
    typed, so a fee is never spelled two ways."""

    __tablename__ = "wholesale_fee_types"
    __table_args__ = (UniqueConstraint("name", name="uq_wholesale_fee_types_name"),)


class WholesaleProductGroup(_NamedMasterData):
    """Shared vocabulary from which every product chooses its inventory groups."""

    __tablename__ = "wholesale_product_groups"
    __table_args__ = (UniqueConstraint("name", name="uq_wholesale_product_groups_name"),)

    version_id: Mapped[int] = mapped_column(Integer, nullable=False, default=1, server_default="1")

    __mapper_args__ = {"version_id_col": version_id}


class WholesaleColor(_NamedMasterData):
    """Shared color vocabulary used across wholesale orders, vouchers, receivings, and stock."""

    __tablename__ = "wholesale_colors"
    __table_args__ = (UniqueConstraint("name", name="uq_wholesale_colors_name"),)

    canonical_name: Mapped[str] = mapped_column(String(100), nullable=False, default="", server_default="")
    is_preset: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="0")
    version_id: Mapped[int] = mapped_column(Integer, nullable=False, default=1, server_default="1")

    __mapper_args__ = {"version_id_col": version_id}


class WholesaleReceivingGate(_NamedMasterData):
    __tablename__ = "wholesale_receiving_gates"
    __table_args__ = (UniqueConstraint("name", name="uq_wholesale_receiving_gates_name"),)
