"""Small shared reporting primitives used by retail and wholesale reports."""

from datetime import date, datetime, timedelta
from functools import lru_cache


@lru_cache(maxsize=4096)
def parse_sale_hour(raw: str | None) -> int | None:
    """Best-effort hour (0-23) extracted from a POS `sale_time` string, or None."""
    if not raw:
        return None
    raw = raw.strip()
    if " " in raw and ":" in raw:
        time_part = raw.split(" ")[-1]
        if ":" in time_part:
            raw = time_part
    elif "T" in raw and ":" in raw:
        time_part = raw.split("T")[-1]
        if ":" in time_part:
            raw = time_part
    if "." in raw:
        raw = raw.split(".")[0]
    for fmt in ("%H:%M:%S", "%H:%M", "%I:%M:%S %p", "%I:%M %p", "%I:%M%p", "%H"):
        try:
            return datetime.strptime(raw, fmt).hour
        except ValueError:
            continue
    if ":" in raw:
        parts = raw.split(":")
        if parts[0].isdigit():
            hr = int(parts[0])
            if 0 <= hr <= 23:
                return hr
    return None


def kpi_value(value: float, previous_value: float) -> dict:
    """Return a value and its immediately preceding-period comparison."""
    return {
        "value": value,
        "previous_value": previous_value,
        "delta_pct": ((value - previous_value) / previous_value * 100)
        if previous_value
        else None,
    }


def each_day(start: date, end: date):
    """Yield every day in an inclusive range, including days with no activity."""
    current = start
    while current <= end:
        yield current
        current += timedelta(days=1)
