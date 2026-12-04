from datetime import date
from decimal import Decimal
from typing import Literal
from uuid import UUID
from pydantic import BaseModel, Field
from app.wholesale.models.entities import WholesaleUnit

class SellingLine(BaseModel):
    stock_code: str = Field(min_length=1, max_length=100)
    color: str = Field(min_length=1, max_length=100)
    quantity: int = Field(gt=0, le=1000000)
    unit: WholesaleUnit = WholesaleUnit.PAIR
    price_per_pair: Decimal = Field(ge=0, max_digits=14, decimal_places=2)

class SellingIn(BaseModel):
    request_id: UUID
    selling_type: Literal['pre_sale','real_sale']
    branch_id: str | None = None
    customer_id: str = Field(min_length=1)
    sold_on: date
    lines: list[SellingLine] = Field(min_length=1,max_length=50)
