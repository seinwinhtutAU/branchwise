from pydantic import BaseModel, Field, field_validator

from app.wholesale.models.entities import ProductGroup, WholesaleUnit


def _strip_required(value: str, field_name: str = "Value") -> str:
    cleaned = value.strip()
    if not cleaned:
        raise ValueError(f"{field_name} cannot be blank")
    return cleaned


class WholesaleProductCreate(BaseModel):
    stock_code: str = Field(min_length=1, max_length=100)
    description: str = Field(default="", max_length=500)
    product_group: ProductGroup = ProductGroup.MAN
    product_groups: list[str] = Field(default_factory=list, max_length=12)
    stock_aliases: list[str] = Field(default_factory=list, max_length=20)
    default_unit: WholesaleUnit = WholesaleUnit.SET
    default_unit_conversions: dict[str, int] = Field(default_factory=lambda: {"pair": 1, "set": 6, "dozen": 12})
    default_selling_price: float = Field(default=0, ge=0)
    default_buying_price: float = Field(default=0, ge=0)
    image_url: str | None = Field(default=None, max_length=1000)
    image_urls: list[str] = Field(default_factory=list)
    active: bool = True

    @field_validator("stock_code")
    @classmethod
    def _validate_stock_code(cls, value: str) -> str:
        return _strip_required(value, "Stock code")


class WholesaleProductUpdate(BaseModel):
    stock_code: str | None = Field(default=None, min_length=1, max_length=100)
    description: str | None = Field(default=None, max_length=500)
    product_group: ProductGroup | None = None
    product_groups: list[str] | None = Field(default=None, max_length=12)
    stock_aliases: list[str] | None = Field(default=None, max_length=20)
    default_unit: WholesaleUnit | None = None
    default_unit_conversions: dict[str, int] | None = None
    default_selling_price: float | None = Field(default=None, ge=0)
    default_buying_price: float | None = Field(default=None, ge=0)
    image_url: str | None = Field(default=None, max_length=1000)
    image_urls: list[str] | None = None
    active: bool | None = None
    expected_version: int | None = None

    @field_validator("stock_code")
    @classmethod
    def _validate_stock_code(cls, value: str | None) -> str | None:
        return _strip_required(value, "Stock code") if value is not None else None


class WholesaleProductMerge(BaseModel):
    target_product_id: str = Field(min_length=1, max_length=36)
    description: str | None = Field(default=None, max_length=500)
    product_groups: list[str] | None = Field(default=None, max_length=12)
    default_selling_price: float | None = Field(default=None, ge=0)
    default_buying_price: float | None = Field(default=None, ge=0)


class WholesaleProductLink(BaseModel):
    target_product_id: str = Field(min_length=1, max_length=36)
    merge_metadata: bool = True
    description: str | None = Field(default=None, max_length=500)
    product_groups: list[str] | None = Field(default=None, max_length=12)
    default_selling_price: float | None = Field(default=None, ge=0)
    default_buying_price: float | None = Field(default=None, ge=0)


class ProductGroupMergeIn(BaseModel):
    target_group_id: str = Field(min_length=1, max_length=36)


class WholesaleProductUnlink(BaseModel):
    member_product_id: str = Field(min_length=1, max_length=36)


class WholesaleProductCanonical(BaseModel):
    canonical_product_id: str = Field(min_length=1, max_length=36)


class WholesaleColorCreate(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    canonical_name: str = Field(default="", max_length=100)
    active: bool = True

    @field_validator("name")
    @classmethod
    def _validate_name(cls, value: str) -> str:
        return _strip_required(value, "Color name")


class WholesaleColorUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=100)
    canonical_name: str | None = Field(default=None, max_length=100)
    active: bool | None = None
    expected_version: int | None = None

    @field_validator("name")
    @classmethod
    def _validate_name(cls, value: str | None) -> str | None:
        return _strip_required(value, "Color name") if value is not None else None


class CoverImageIn(BaseModel):
    image_url: str = Field(min_length=1, max_length=1000)


class WholesaleSupplierCreate(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    phone: str = Field(default="", max_length=100)
    address: str = Field(default="", max_length=1000)
    active: bool = True


class WholesaleSupplierUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=255)
    phone: str | None = Field(default=None, max_length=100)
    address: str | None = Field(default=None, max_length=1000)
    active: bool | None = None


class WholesaleCustomerCreate(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    phone: str = Field(default="", max_length=100)
    address: str = Field(default="", max_length=1000)
    active: bool = True


class WholesaleCustomerUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=255)
    phone: str | None = Field(default=None, max_length=100)
    address: str | None = Field(default=None, max_length=1000)
    active: bool | None = None


class NameEntityCreate(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    active: bool = True

    @field_validator("name")
    @classmethod
    def _validate_name(cls, value: str) -> str:
        return _strip_required(value, "Name")


class NameEntityUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=255)
    active: bool | None = None
    expected_version: int | None = None

    @field_validator("name")
    @classmethod
    def _validate_name(cls, value: str | None) -> str | None:
        return _strip_required(value, "Name") if value is not None else None


class PlaceCreate(NameEntityCreate):
    is_route_place: bool = True
    is_receiving_gate: bool = False
    is_warehouse: bool = False


class PlaceUpdate(NameEntityUpdate):
    is_route_place: bool | None = None
    is_receiving_gate: bool | None = None
    is_warehouse: bool | None = None
