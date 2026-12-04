"""The one list of places goods can be: stops, receiving gates, warehouses."""

from sqlalchemy import func
from sqlalchemy.orm import Session

from app.wholesale.models.entities import (
    Receiving,
    ShipmentStop,
    StockTransfer,
    WholesaleStockMovement,
)
from app.wholesale.models.master_data import (
    WholesaleDestination,
    WholesalePlace,
    WholesaleReceivingGate,
)


def place_names_in_use(db: Session) -> list[str]:
    """Every place name already written down anywhere: the old gate and destination lists, and
    the places used by receivings, shipments, stops, moves and deliveries. Trimmed, de-duplicated
    ignoring case (the first spelling met wins), in a stable order with the gates first."""
    columns = [
        WholesaleReceivingGate.name,
        WholesaleDestination.name,
        Receiving.gate,
        ShipmentStop.stop_name,
        StockTransfer.from_location,
        StockTransfer.to_location,
        WholesaleStockMovement.location,
    ]
    seen: dict[str, str] = {}
    for column in columns:
        for (value,) in db.query(column).distinct().order_by(column).all():
            name = (value or "").strip()
            if name and name.lower() not in seen:
                seen[name.lower()] = name
    return list(seen.values())


def seed_places(db: Session) -> int:
    """Adds every place in use that is not in the list yet. Returns how many were added."""
    existing = {name.lower() for (name,) in db.query(WholesalePlace.name).all()}
    added = 0
    for name in place_names_in_use(db):
        if name.lower() in existing:
            continue
        db.add(WholesalePlace(name=name, active=True))
        existing.add(name.lower())
        added += 1
    db.commit()
    return added


def warehouse_names(db: Session) -> set[str]:
    """Deprecated permanent warehouse role set: places no longer hold a global warehouse role.

    Kept as a hook returning an empty set in production so test fixtures (all_places_are_warehouses)
    can still monkeypatch every location as directly sellable when testing unrelated flows.
    """
    return set()


def is_warehouse(db: Session, name: str) -> bool:
    return (name or "").strip().lower() in warehouse_names(db)


def ensure_place(db: Session, name: str) -> None:
    """Ensures a named place exists in WholesalePlace without stamping a permanent warehouse role."""
    clean = (name or "").strip()
    if not clean:
        return
    place = db.query(WholesalePlace).filter(func.lower(WholesalePlace.name) == clean.lower()).first()
    if place is None:
        db.add(WholesalePlace(name=clean, active=True, is_warehouse=False))
        db.flush()


def ensure_warehouse(db: Session, name: str) -> None:
    """Backwards-compatible alias that registers the place without marking is_warehouse=True."""
    ensure_place(db, name)


def recent_place_roles(db: Session, branch_id: str | None = None) -> dict[str, list[str]]:
    """Return recently used place names by contextual usage ('gates' vs 'warehouses') for smart UI sorting."""
    canonical_by_lower = {
        name.strip().lower(): name.strip()
        for (name,) in db.query(WholesalePlace.name).filter(WholesalePlace.active.is_(True)).all()
        if (name or "").strip()
    }

    def _dedupe(values: list[str]) -> list[str]:
        seen: set[str] = set()
        out: list[str] = []
        for raw in values:
            clean = (raw or "").strip()
            if not clean:
                continue
            low = clean.lower()
            if low in seen:
                continue
            seen.add(low)
            out.append(canonical_by_lower.get(low, clean))
        return out

    gate_query = db.query(Receiving.gate).filter(Receiving.gate != "")
    if branch_id is not None:
        gate_query = gate_query.filter(Receiving.branch_id == branch_id)
    gate_rows = (
        gate_query.group_by(Receiving.gate)
        .order_by(func.max(Receiving.received_on).desc(), func.max(Receiving.created_at).desc())
        .all()
    )

    wh_query = db.query(StockTransfer.to_location).filter(StockTransfer.to_location != "")
    if branch_id is not None:
        wh_query = wh_query.filter(StockTransfer.branch_id == branch_id)
    wh_rows = (
        wh_query.group_by(StockTransfer.to_location)
        .order_by(func.max(StockTransfer.moved_on).desc(), func.max(StockTransfer.created_at).desc())
        .all()
    )

    return {
        "gates": _dedupe([row[0] for row in gate_rows]),
        "warehouses": _dedupe([row[0] for row in wh_rows]),
    }
