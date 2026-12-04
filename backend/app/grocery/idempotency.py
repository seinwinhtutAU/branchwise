from datetime import datetime, timedelta, timezone
import hashlib
import json
import logging
from typing import Annotated, Any, Callable, Optional, TypeVar

from fastapi import Header, HTTPException
from fastapi.encoders import jsonable_encoder
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.config import get_settings
from .models import GroceryIdempotencyKey

T = TypeVar("T")
IDEMPOTENCY_TTL = timedelta(hours=24)
IdempotencyKeyHeader = Annotated[Optional[str], Header(alias="Idempotency-Key", max_length=100)]
logger = logging.getLogger(__name__)


def _hash_payload(payload: Any) -> str:
    encoded = jsonable_encoder(payload)
    canonical = json.dumps(encoded, sort_keys=True, separators=(",", ":"), default=str)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _as_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def run_idempotent(
    db: Session,
    *,
    branch_id: str,
    user_id: str,
    endpoint: str,
    idempotency_key: Optional[str],
    payload: Any,
    fn: Callable[[], T],
    commit: bool = True,
) -> T | Any:
    """Execute `fn()` at most once per (branch_id, user_id, endpoint, idempotency_key).

    When `idempotency_key` is omitted/blank, executes `fn()` normally for backward compatibility.
    When `idempotency_key` is provided:
    - Replays the cached JSON response if the same payload already completed.
    - Raises 409 IDEMPOTENCY_CONFLICT if the same key is reused with a different payload.
    - Raises 409 REQUEST_IN_PROGRESS if an identical request is still running.
    - Commits business writes and the completed idempotency record atomically when `commit=True`.
    """
    key = (idempotency_key or "").strip()
    if not key:
        if get_settings().grocery_require_idempotency_key:
            raise HTTPException(
                status_code=428,
                detail={
                    "code": "IDEMPOTENCY_KEY_REQUIRED",
                    "message": "Please update or refresh the app before submitting.",
                },
            )
        logger.warning("Legacy grocery write without Idempotency-Key on %s", endpoint)
        res = fn()
        if commit:
            db.commit()
        return res

    req_hash = _hash_payload(payload)
    now = datetime.now(timezone.utc)
    record: Optional[GroceryIdempotencyKey] = None

    try:
        with db.begin_nested():
            record = GroceryIdempotencyKey(
                branch_id=branch_id,
                user_id=user_id,
                endpoint=endpoint,
                idempotency_key=key,
                request_hash=req_hash,
                status="in_progress",
                expires_at=now + IDEMPOTENCY_TTL,
            )
            db.add(record)
            db.flush()
    except IntegrityError:
        record = None

    if record is None:
        query = db.query(GroceryIdempotencyKey).filter(
            GroceryIdempotencyKey.branch_id == branch_id,
            GroceryIdempotencyKey.user_id == user_id,
            GroceryIdempotencyKey.endpoint == endpoint,
            GroceryIdempotencyKey.idempotency_key == key,
        )
        if db.bind is not None and db.bind.dialect.name == "postgresql":
            query = query.with_for_update()
        existing = query.first()
        if existing is not None:
            if _as_utc(existing.expires_at) <= now:
                existing.request_hash = req_hash
                existing.status = "in_progress"
                existing.response_status = None
                existing.response_body = None
                existing.expires_at = now + IDEMPOTENCY_TTL
                db.flush()
                record = existing
            elif existing.request_hash != req_hash:
                raise HTTPException(
                    status_code=409,
                    detail={
                        "code": "IDEMPOTENCY_CONFLICT",
                        "message": "Idempotency-Key was already used with a different request payload.",
                    },
                )
            elif existing.status == "completed":
                return existing.response_body
            else:
                raise HTTPException(
                    status_code=409,
                    detail={
                        "code": "REQUEST_IN_PROGRESS",
                        "message": "A matching request is already in progress. Please wait.",
                    },
                )
        else:
            record = GroceryIdempotencyKey(
                branch_id=branch_id,
                user_id=user_id,
                endpoint=endpoint,
                idempotency_key=key,
                request_hash=req_hash,
                status="in_progress",
                expires_at=now + IDEMPOTENCY_TTL,
            )
            db.add(record)
            db.flush()

    try:
        res = fn()
        record.status = "completed"
        record.response_status = 200
        record.response_body = jsonable_encoder(res)
        db.flush()
        if commit:
            db.commit()
        return res
    except Exception:
        if commit:
            db.rollback()
        raise
