"""A small in-process cache for the few read endpoints expensive enough to be worth
not recomputing on every request (Branch Health's Overview, Warnings).

This process is the only one serving requests — see backend/Dockerfile's CMD, which
starts a single `uvicorn` process with no `--workers` — so a plain dict is enough.
There is no second process with its own memory to keep in sync, which is the actual
problem a shared cache like Redis solves and this deployment doesn't have. If that ever
changes (multiple workers or instances), this module stops being correct and needs
replacing with something external; until then it would be solving a problem the app
doesn't have.

Correctness does not rely on a timer. Each cache key includes a cheap "data version"
(`import_data_version` below) computed fresh on every call — the same aggregate already
used by GET /api/imports/data-version to tell the frontend when to refetch, just scoped
to whichever branch (or "all branches", for an admin) the caller is actually asking
about. A confirmed import or a revert changes that number, so the next request for that
branch naturally misses instead of serving stale figures — nothing has to remember to
explicitly clear this cache from every place that writes sale/inventory/purchase data.

Two things that number does *not* cover, so callers still have to account for them in
their own cache key: the wall-clock date (a "today" or "last 30 days" window silently
means something different once the calendar rolls over, even with no new import — see
build_snapshot's own note that the Inventory dimension always reflects today's shelf
regardless of the period requested) and admin-tunable settings like the Branch Health
weights, which don't carry their own version — `clear()` is called directly from the
settings-write endpoint instead, since settings changes are rare and admin-only, a full
clear costs nothing.

Two requests racing to compute the same missing key wait on one lock per key, so only the
first computes and the rest reuse its answer. This matters because a cold Branch Health
read takes many seconds against a remote database: without it, a client that times out
and retries (or several screens asking at once) each start the same slow computation,
which slows the first one further.
"""

from collections import OrderedDict
import threading
import time
from typing import Callable, TypeVar

from sqlalchemy import func
from sqlalchemy.orm import Session

from app.retail.models.import_batch import ImportBatch

T = TypeVar("T")

# A backstop against a change this cache's version key turns out not to cover, not the
# mechanism it depends on for everyday correctness.
_TTL_SECONDS = 10 * 60
_MICRO_TTL_SECONDS = 5.0
# Bounds worst-case memory if many distinct (branch, period, day) combinations get
# requested without ever being read again to let the TTL check evict them. Uses LRU
# eviction on _store without wiping active _locks so concurrent waiters keep sharing
# a single lock per key.
_MAX_ENTRIES = 500

_store: OrderedDict[tuple, tuple[float, object]] = OrderedDict()
_store_guard = threading.Lock()
_locks: dict[tuple, threading.Lock] = {}
_locks_guard = threading.Lock()


def import_data_version(db: Session, branch_id: str | None) -> str:
    """Same aggregate as GET /api/imports/data-version, scoped to whichever branch is
    being looked at rather than the caller's own — cached briefly (5s) on PostgreSQL
    and explicitly invalidated on local imports/reverts to avoid repeated WAN RTTs."""
    def _compute() -> str:
        query = db.query(
            func.max(ImportBatch.created_at),
            func.max(ImportBatch.reverted_at),
            func.count(ImportBatch.id),
        )
        if branch_id is not None:
            query = query.filter(ImportBatch.branch_id == branch_id)
        created_at, reverted_at, batch_count = query.one()
        return f"{created_at or ''}|{reverted_at or ''}|{batch_count}"

    bind = db.get_bind()
    if getattr(bind.dialect, "name", "") != "postgresql":
        return _compute()
    return cached(
        ("import_version", branch_id, id(bind)),
        _compute,
        ttl_seconds=_MICRO_TTL_SECONDS,
    )


def import_data_versions_by_branch(
    db: Session, branch_ids: list[str] | tuple[str, ...]
) -> dict[str, str]:
    """Fetch per-branch import data versions in one GROUP BY query, cached 5s on Postgres."""
    if not branch_ids:
        return {}
    sorted_ids = tuple(sorted(set(branch_ids)))

    def _compute() -> dict[str, str]:
        rows = (
            db.query(
                ImportBatch.branch_id,
                func.max(ImportBatch.created_at),
                func.max(ImportBatch.reverted_at),
                func.count(ImportBatch.id),
            )
            .filter(ImportBatch.branch_id.in_(sorted_ids))
            .group_by(ImportBatch.branch_id)
            .all()
        )
        versions = {
            bid: f"{created_at or ''}|{reverted_at or ''}|{batch_count}"
            for bid, created_at, reverted_at, batch_count in rows
            if bid is not None
        }
        return {bid: versions.get(bid, "||0") for bid in sorted_ids}

    bind = db.get_bind()
    if getattr(bind.dialect, "name", "") != "postgresql":
        computed = _compute()
    else:
        computed = cached(
            ("import_version", "by_branch", sorted_ids, id(bind)),
            _compute,
            ttl_seconds=_MICRO_TTL_SECONDS,
        )
    return {bid: computed.get(bid, "||0") for bid in branch_ids}


def cached(
    key: tuple,
    compute: Callable[[], T],
    *,
    ttl_seconds: float = _TTL_SECONDS,
) -> T:
    """Returns the cached value for `key` if present and still within `ttl_seconds`,
    otherwise computes it, stores it, and returns it."""
    now = time.monotonic()
    with _store_guard:
        hit = _store.get(key)
        if hit is not None:
            if now - hit[0] < ttl_seconds:
                _store.move_to_end(key)
                return hit[1]  # type: ignore[return-value]
            _store.pop(key, None)

    with _locks_guard:
        lock = _locks.setdefault(key, threading.Lock())
    with lock:
        now = time.monotonic()
        with _store_guard:
            # Someone else may have finished computing this key while we waited for the lock.
            hit = _store.get(key)
            if hit is not None and now - hit[0] < ttl_seconds:
                _store.move_to_end(key)
                return hit[1]  # type: ignore[return-value]

        value = compute()
        with _store_guard:
            _store[key] = (time.monotonic(), value)
            _store.move_to_end(key)
            while len(_store) > _MAX_ENTRIES:
                evicted_key, _ = _store.popitem(last=False)
                with _locks_guard:
                    evicted_lock = _locks.get(evicted_key)
                    if evicted_lock is not None and not evicted_lock.locked():
                        _locks.pop(evicted_key, None)
        return value


def clear_prefix(*prefixes: str) -> None:
    """Invalidate only cache entries whose key starts with any given namespace prefix."""
    if not prefixes:
        return
    with _store_guard:
        for key in list(_store.keys()):
            if key and isinstance(key[0], str) and any(key[0].startswith(p) for p in prefixes):
                _store.pop(key, None)


def clear() -> None:
    """Called after a business-wide setting changes (nothing in the cache key tracks
    that), and by tests — production correctness never otherwise depends on this."""
    with _store_guard:
        _store.clear()
