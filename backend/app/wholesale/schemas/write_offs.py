from pydantic import BaseModel, Field

from app.wholesale.models.entities import WholesaleWriteOffReason


class WriteOffIn(BaseModel):
    """`color_breakdown` ("black2s,white1s"), when given, is what the quantity is made of and
    the server works the quantity out from it; otherwise `quantity` is the total in pairs
    (packages, for a shipment)."""

    quantity: int | None = Field(default=None, gt=0)
    color_breakdown: str = Field(default="", max_length=1000)
    reason: WholesaleWriteOffReason = WholesaleWriteOffReason.OTHER
    note: str = Field(default="", max_length=1000)


class WriteOffUpdate(BaseModel):
    """What can be changed on an existing record; anything left out stays as it was."""

    quantity: int | None = Field(default=None, gt=0)
    color_breakdown: str | None = Field(default=None, max_length=1000)
    reason: WholesaleWriteOffReason | None = None
    note: str | None = Field(default=None, max_length=1000)
