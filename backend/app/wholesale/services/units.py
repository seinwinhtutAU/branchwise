"""The one conversion every wholesale figure is stored under: a pair is the thing
itself, a set is 6 pairs, a dozen is 12. Ports
frontend/renderer/src/components/features/wholesale/units.ts exactly, because a mismatch
here would silently turn ten sets into ten pairs — a sixfold error — on whichever side is
wrong."""

from app.wholesale.models.entities import WholesaleUnit

PAIRS_PER: dict[WholesaleUnit, int] = {
    WholesaleUnit.PAIR: 1,
    WholesaleUnit.SET: 6,
    WholesaleUnit.DOZEN: 12,
}


def to_pairs(qty: int, unit: WholesaleUnit) -> int:
    """Turns a figure typed in some unit into pairs."""
    return qty * PAIRS_PER[unit]


def priced_amount(
    quantity_pairs: int | float,
    unit: WholesaleUnit,
    price: int | float,
    conversions: dict[str, int] | None = None,
) -> float:
    """Returns the amount for pairs stored at the business's always-per-pair price.

    The line unit is only how staff enter and read its quantity. It never changes the
    meaning of a buying or selling price, which is always for one pair.
    """
    return quantity_pairs * price
