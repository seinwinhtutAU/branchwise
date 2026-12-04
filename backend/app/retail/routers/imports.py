import csv
import datetime
import gzip
import io
import logging
import math
import threading
from pathlib import Path
from typing import Annotated

logger = logging.getLogger(__name__)

import pandas as pd
from fastapi import (
    APIRouter,
    BackgroundTasks,
    Body,
    Depends,
    File,
    Form,
    Header,
    HTTPException,
    Query,
    Response,
    UploadFile,
    status,
)
from sqlalchemy import func
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, defer, joinedload, sessionmaker
from starlette.concurrency import run_in_threadpool

from app.core.security import get_current_app_user
from app.core.timestamps import utc_now, utc_timestamp
from app.db.session import SessionLocal, get_db
from app.models.branch import Branch
from app.retail.models.import_batch import ImportBatch, ImportBatchStatus, ImportType
from app.retail.models.purchase import Purchase, PurchaseLine
from app.retail.models.sale import Sale, SaleLine
from app.retail.models.stock_level import StockLevel
from app.retail.models.salary import SalaryRecord
from app.retail.models.daily_cost import DailyCostRecord
from app.retail.models.zero_selling import ZeroSellingRecord
from app.models.user import User, UserRole
from app.services.branches import list_retail_branches
from app.retail.services.import_common import (
    SUPPORTED_EXTENSIONS,
    detect_report_type,
    pluralize,
    read_raw_grid,
    validate_rows,
)
from app.retail.services.inventory_import import (
    OUTPUT_COLUMNS as INVENTORY_OUTPUT_COLUMNS,
)
from app.retail.services.inventory_import import (
    VALIDATION_RULES as INVENTORY_VALIDATION_RULES,
)
from app.retail.services.inventory_import import (
    parse_inventory_upload,
    parse_inventory_export_from_grid,
)
from app.retail.services.inventory_persist import persist_inventory
from app.retail.services.import_integrity import (
    imported_data_date_ranges_by_branch,
    purchase_number_integrity_by_branch,
)
from app.retail.services.pos_import import OUTPUT_COLUMNS as SALES_OUTPUT_COLUMNS
from app.retail.services.pos_import import VALIDATION_RULES as SALES_VALIDATION_RULES
from app.retail.services.pos_import import (
    parse_pos_sale_upload,
    parse_pos_sale_export_from_grid,
)
from app.retail.services.purchase_import import (
    OUTPUT_COLUMNS as PURCHASE_OUTPUT_COLUMNS,
)
from app.retail.services.purchase_import import (
    VALIDATION_RULES as PURCHASE_VALIDATION_RULES,
)
from app.retail.services.purchase_import import (
    parse_purchase_upload,
    parse_purchase_export_from_grid,
    extract_purchase_metadata,
)
from app.retail.services.purchase_persist import persist_purchases
from app.retail.services.clean_rows import (
    CLEAN_ROW_SPECS,
    clean_row_count,
    clean_rows_page,
    clean_warning_scan,
)
from app.retail.services import original_file_cache, staged_uploads
from app.retail.services.general_clean_rows import general_clean_table
from app.services import response_cache
from app.retail.services.sales_persist import persist_sales
from app.retail.services.general_import import persist_general, recognise_general_file
from app.retail.routers.common import require_retail_operations, safe_content_disposition
from app.services.storage import get_storage_service

router = APIRouter(
    prefix="/api/imports",
    tags=["imports"],
    dependencies=[Depends(require_retail_operations)],
)

MAX_UPLOAD_BYTES = 50 * 1024 * 1024  # 50 MB

# Bulk imports can create the same product or slip at once. Serialize writes to avoid
# duplicate-key errors. One process means a normal lock is enough.
_persist_lock = threading.Lock()


def _persist_one_at_a_time(persist, *args, **kwargs):
    with _persist_lock:
        result = persist(*args, **kwargs)
    response_cache.clear_prefix("import_version")
    return result
IdempotencyKey = Annotated[str | None, Header(alias="Idempotency-Key", max_length=64)]


def _upload_to_storage(contents: bytes, filename: str | None, batch_id: str) -> str | None:
    """Store the raw upload in R2 under the batch's own id
    (imports/{batch_id}/original/{filename})."""
    if not filename:
        return None
    storage = get_storage_service()
    if not storage.is_configured:
        return None
    key = f"imports/{batch_id}/original/{filename}"
    ext = Path(filename).suffix.lower()
    content_type = (
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        if ext == ".xlsx"
        else "application/vnd.ms-excel"
        if ext == ".xls"
        else "text/csv"
        if ext == ".csv"
        else "application/octet-stream"
    )
    uploaded_key = storage.upload_file_bytes(contents, key, content_type)
    return uploaded_key


def _finalize_original_file_storage(
    batch_id: str, contents: bytes, filename: str | None, bind=None
) -> None:
    """Upload the original file once the batch id it's filed under actually exists,
    then record the key — a confirm can't know that id up front, since it's generated
    inside the persist step (see new_import_batch)."""
    original_file_cache.save(batch_id, contents)
    storage_key = _upload_to_storage(contents, filename, batch_id)
    if storage_key is None:
        return
    session_factory = (
        sessionmaker(autocommit=False, autoflush=False, bind=bind)
        if bind is not None
        else SessionLocal
    )
    with session_factory() as db:
        db.query(ImportBatch).filter(ImportBatch.id == batch_id).update(
            {"storage_key": storage_key}
        )
        db.commit()


GZIP_MAGIC = b"\x1f\x8b"


async def _read_upload(file: UploadFile, max_bytes: int = MAX_UPLOAD_BYTES) -> bytes:
    """Read an uploaded file's bytes, transparently decompressing it first when the
    renderer sent it gzip-compressed (see frontend's `lib/uploadCompression.ts`) —
    the raw POS exports are printed-report CSV/XLS text and compress to a fraction
    of their size, which is what actually makes a large upload slow on a weak
    connection, not anything server-side. The size cap still applies to the
    decompressed bytes, so it means the same thing it always did."""
    contents = await file.read(max_bytes * 4 + 1)
    if contents[:2] == GZIP_MAGIC:
        try:
            contents = gzip.decompress(contents)
        except OSError as exc:
            raise HTTPException(
                status.HTTP_400_BAD_REQUEST,
                "Uploaded file could not be decompressed",
            ) from exc
    if len(contents) > max_bytes:
        raise HTTPException(
            status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            f"File too large — maximum upload size is {max_bytes // (1024 * 1024)} MB",
        )
    return contents


def _stage_upload(contents: bytes, filename: str | None) -> str:
    """Hold a freshly-parsed upload's bytes so the confirm that (usually) follows a
    preview/inspect can reference them by id instead of sending the whole file over
    the wire a second time — see the frontend's ImportConfirmModal/ImportReviewPage/
    useImportFilePicker, which hold onto this id and pass it back as
    `staged_upload_id` on confirm instead of re-attaching `file`."""
    return staged_uploads.save(contents, filename)


async def _resolve_upload(
    file: UploadFile | None,
    staged_upload_id: str | None,
    max_bytes: int = MAX_UPLOAD_BYTES,
) -> tuple[bytes, str | None]:
    """Read an upload's bytes either from a freshly-posted `file`, or — the "upload
    once" path — from a file a preceding preview/inspect call staged via
    `_stage_upload`. A missing/expired id (server restarted since, or the 24h sweep
    already cleared it) surfaces as a 404 the frontend falls back to by resending
    the file directly rather than failing the confirm outright."""
    if staged_upload_id:
        staged = staged_uploads.load(staged_upload_id)
        if staged is None:
            raise HTTPException(
                status.HTTP_404_NOT_FOUND,
                "That upload is no longer available on the server — please choose the file again.",
            )
        return staged
    if file is None:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Choose a file to upload")
    contents = await _read_upload(file, max_bytes)
    return contents, file.filename


def _consume_staged_upload(staged_upload_id: str | None) -> None:
    """Delete a staged upload once its confirm has succeeded — it only needs to
    outlive the gap between preview/inspect and confirm, not the imported data."""
    staged_uploads.delete(staged_upload_id)


@router.post("/general/confirm")
async def confirm_general_file(
    background_tasks: BackgroundTasks,
    file: UploadFile | None = File(None),
    staged_upload_id: str | None = Form(None),
    branch_id: str | None = Form(None),
    idempotency_key: IdempotencyKey = None,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    """Save what a General file holds (salary, zero selling, daily usage), after the check step.

    Same shape as the Sale, Inventory and Purchase confirms. A file in which nothing is
    recognised is refused, and nothing is stored."""
    previous = _confirmed_import_for_key(db, user, idempotency_key)
    if previous is not None:
        return previous
    contents, filename = await _resolve_upload(file, staged_upload_id)
    _check_extension(filename)
    resolved_branch_id = _resolve_branch_id(user, branch_id, db)
    branch = db.get(Branch, resolved_branch_id) if resolved_branch_id else None

    recognition = await run_in_threadpool(
        recognise_general_file, contents, filename, branch.name if branch else None
    )
    if not recognition.recognised:
        raise HTTPException(422, recognition.problem)

    try:
        summary = await run_in_threadpool(
            persist_general,
            db,
            recognition,
            branch_id=resolved_branch_id,
            source_file=filename,
            file_size=len(contents),
            uploaded_by=user.id,
            request_key=idempotency_key,
        )
    except IntegrityError:
        summary = _replay_after_request_key_conflict(db, user, idempotency_key)
        if summary is None:
            raise
    response_cache.clear_prefix("import_version")
    _consume_staged_upload(staged_upload_id)
    # Store the original file only after the database commit, and do not delay the response.
    background_tasks.add_task(
        _finalize_original_file_storage,
        summary["batch_id"],
        contents,
        filename,
        db.get_bind(),
    )
    return summary


def _check_extension(filename: str | None) -> None:
    ext = Path(filename or "").suffix.lower()
    if ext not in SUPPORTED_EXTENSIONS:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            f"Unsupported file type '{ext or 'unknown'}' — expected .csv, .xls, or .xlsx",
        )


_REPORT_TYPE_LABELS = {"sale": "Sale", "inventory": "Inventory", "purchase": "Purchase"}


def _check_report_type(origin_rows: list[list[str]], expected: str) -> None:
    """Catch an obviously wrong file (e.g. a purchase export uploaded to the
    sale importer) by its column-header row, before it silently produces an
    empty or nonsensical preview. Only blocks on a confident mismatch — a
    grid that doesn't match any known header is let through unchanged."""
    detected = detect_report_type(origin_rows)
    if detected is not None and detected != expected:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            f"This looks like a {_REPORT_TYPE_LABELS[detected]} file, not a "
            f"{_REPORT_TYPE_LABELS[expected]} file — check you picked the right one.",
        )


def _parse_or_400(
    parser, contents: bytes, filename: str | None, expected_type: str, *parser_args
) -> tuple[list[list[str]], pd.DataFrame]:
    """The shared front half of every preview/confirm endpoint: run one import
    type's parser, translating any parse failure into a 400, then reject an
    obviously wrong file (see _check_report_type)."""
    try:
        origin_rows, clean_df = parser(contents, filename or "", *parser_args)
    except Exception as exc:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST, f"Could not parse file: {exc}"
        ) from exc
    _check_report_type(origin_rows, expected_type)
    return origin_rows, clean_df


def _parse_and_count_issues(
    parser, contents: bytes, filename: str | None, expected_type: str,
    rules: list[tuple[str, float | None]], *parser_args,
) -> tuple[list[list[str]], pd.DataFrame, int]:
    """Confirm's own front half: parse (see _parse_or_400) and count invalid rows in
    the same threadpool hop, without building the full origin+clean preview snapshot
    _build_preview produces — confirm only ever needed a count from that, and the rest
    was thrown away after being persisted to `import_batches.preview_data`/R2, neither
    of which exist anymore (see clean_rows.py's module docstring)."""
    origin_rows, clean_df = _parse_or_400(parser, contents, filename, expected_type, *parser_args)
    issue_count = sum(1 for issues in validate_rows(clean_df, rules) if issues)
    return origin_rows, clean_df, issue_count


def _resolve_branch_id(user: User, branch_id: str | None, db: Session) -> str | None:
    if user.branch_id is not None:
        return user.branch_id

    if not branch_id:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            "This account has no branch assigned — pass branch_id to say which branch this import is for",
        )
    if db.get(Branch, branch_id) is None:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST, f"Unknown branch_id: {branch_id}"
        )
    return branch_id


def _resolve_branch_for_preview(
    user: User, branch_id: str | None, db: Session
) -> Branch | None:
    """Like _resolve_branch_id, but tolerates the branch being unknown rather than
    erroring — a development account's first preview call happens before it has picked a
    branch on the review screen (the picker only appears there, and its value is only
    sent once chosen; see ImportReviewPage.tsx). A retail account's own branch is
    always known already. Returns None only when neither the account nor the request
    supplies one, meaning "use the universal MDY default for this one preview" — the
    frontend re-previews with a real branch_id as soon as one is picked, so this only
    ever affects the very first render of a development account's review screen.
    """
    resolved_id = user.branch_id or branch_id
    if resolved_id is None:
        return None
    branch = db.get(Branch, resolved_id)
    if branch is None:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST, f"Unknown branch_id: {branch_id}"
        )
    return branch


def _location_raw(df: pd.DataFrame) -> str | None:
    if "Location" not in df.columns or df.empty:
        return None
    values = df["Location"].dropna()
    return str(values.iloc[0]) if not values.empty else None


def _origin_row_issues(
    origin_rows: list[list[str]], clean_df: pd.DataFrame, row_issues: list[list[dict]]
) -> list[list[dict]]:
    """Map each clean row's issues back to its raw line, so the Original data
    table can highlight the same rows — with the same plain-English reasons —
    as the Cleaned data table."""
    mapped: list[list[dict]] = [[] for _ in origin_rows]
    origin_indices = clean_df.attrs.get("origin_indices", [])
    for clean_idx, issues in enumerate(row_issues):
        if issues and clean_idx < len(origin_indices):
            mapped[origin_indices[clean_idx]] = issues
    return mapped


def _build_preview(
    filename: str | None,
    origin_rows: list[list[str]],
    clean_df: pd.DataFrame,
    columns: list[str],
    rules: list[tuple[str, float | None]],
) -> dict:
    row_issues = validate_rows(clean_df, rules)
    total_clean_rows = len(clean_df)
    total_origin_rows = len(origin_rows)

    return {
        "filename": filename,
        "origin": {
            "rows": origin_rows,
            "row_issues": _origin_row_issues(origin_rows, clean_df, row_issues),
            "is_sampled": False,
            "total_rows": total_origin_rows,
        },
        "clean": {
            "columns": columns,
            "rows": clean_df.to_dict(orient="records"),
            "row_issues": row_issues,
            "is_sampled": False,
            "total_rows": total_clean_rows,
        },
        "is_sampled": False,
        "total_origin_rows": total_origin_rows,
        "total_clean_rows": total_clean_rows,
        "slip_subtotal_mismatches": clean_df.attrs.get("subtotal_mismatches", []),
    }


def _can_access_batch(user: User, batch: ImportBatch) -> bool:
    """An account with no branch can see/revert any batch;
    everyone else only their own branch's — same rule as import confirmation."""
    return user.branch_id is None or batch.branch_id == user.branch_id


def _confirmed_import_for_key(
    db: Session, user: User, request_key: str | None
) -> dict | None:
    """Return the original result for a repeated confirm request.

    A dropped mobile connection can lose the response after the database committed.
    The client deliberately reuses its Idempotency-Key in that case, so returning the
    already stored batch summary is both faster and, crucially, avoids duplicate
    purchase or inventory records.
    """
    if not request_key:
        return None
    batch = (
        db.query(ImportBatch)
        .filter(
            ImportBatch.request_key == request_key,
            ImportBatch.uploaded_by == user.id,
        )
        .one_or_none()
    )
    return dict(batch.summary) if batch is not None else None


def _replay_after_request_key_conflict(
    db: Session, user: User, request_key: str | None
) -> dict | None:
    """Recover the first commit when two retries overlap on a weak connection."""
    db.rollback()
    return _confirmed_import_for_key(db, user, request_key)


@router.get("/confirm-status")
def get_confirm_status(
    request_key: Annotated[str, Query(min_length=1, max_length=64)],
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    """Tell a reconnecting client whether its idempotent confirm already committed."""
    batch = (
        db.query(ImportBatch)
        .filter(
            ImportBatch.request_key == request_key,
            ImportBatch.uploaded_by == user.id,
        )
        .one_or_none()
    )
    return {
        "confirmed": batch is not None,
        "batch_id": batch.id if batch is not None else None,
    }


@router.post("/sales")
async def import_sales_file(
    file: UploadFile | None = File(None),
    staged_upload_id: str | None = Form(None),
    branch_id: str | None = Form(None),
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    contents, filename = await _resolve_upload(file, staged_upload_id)
    _check_extension(filename)
    branch = _resolve_branch_for_preview(user, branch_id, db)

    # Parsing with pandas is CPU work, so keep it off the event loop.
    origin_rows, clean_df = await run_in_threadpool(
        _parse_or_400,
        parse_pos_sale_upload,
        contents,
        filename,
        "sale",
        branch.sale_date_format if branch else "MDY",
    )

    preview = await run_in_threadpool(
        _build_preview,
        filename,
        origin_rows,
        clean_df,
        SALES_OUTPUT_COLUMNS,
        SALES_VALIDATION_RULES,
    )
    preview["staged_upload_id"] = staged_upload_id or _stage_upload(contents, filename)
    return preview


@router.post("/sales/confirm")
async def confirm_sales_file(
    background_tasks: BackgroundTasks,
    file: UploadFile | None = File(None),
    staged_upload_id: str | None = Form(None),
    branch_id: str | None = Form(None),
    idempotency_key: IdempotencyKey = None,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    previous = _confirmed_import_for_key(db, user, idempotency_key)
    if previous is not None:
        return previous
    contents, filename = await _resolve_upload(file, staged_upload_id)
    _check_extension(filename)
    resolved_branch_id = _resolve_branch_id(user, branch_id, db)
    branch = db.get(Branch, resolved_branch_id)

    _origin_rows, clean_df, issue_count = await run_in_threadpool(
        _parse_and_count_issues,
        parse_pos_sale_upload,
        contents,
        filename,
        "sale",
        SALES_VALIDATION_RULES,
        branch.sale_date_format if branch else "MDY",
    )
    slip_subtotal_mismatches = clean_df.attrs.get("subtotal_mismatches", [])

    try:
        summary = await run_in_threadpool(
            _persist_one_at_a_time,
            persist_sales,
            db,
            clean_df,
            branch_id=resolved_branch_id,
            location_raw=_location_raw(clean_df),
            source_file=filename,
            uploaded_by=user.id,
            issue_count=issue_count,
            slip_subtotal_mismatches=slip_subtotal_mismatches,
            request_key=idempotency_key,
        )
    except IntegrityError:
        summary = _replay_after_request_key_conflict(db, user, idempotency_key)
        if summary is None:
            raise
    response_cache.clear_prefix("import_version")
    _consume_staged_upload(staged_upload_id)
    # The database is already saved; copy the original file to R2 in the background.
    background_tasks.add_task(
        _finalize_original_file_storage,
        summary["batch_id"],
        contents,
        filename,
        db.get_bind(),
    )
    return summary


@router.post("/inventory")
async def import_inventory_file(
    file: UploadFile | None = File(None),
    staged_upload_id: str | None = Form(None),
    branch_id: str | None = Form(None),
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    contents, filename = await _resolve_upload(file, staged_upload_id)
    _check_extension(filename)
    branch = _resolve_branch_for_preview(user, branch_id, db)

    # Parsing with pandas is CPU work, so keep it off the event loop.
    origin_rows, clean_df = await run_in_threadpool(
        _parse_or_400,
        parse_inventory_upload,
        contents,
        filename,
        "inventory",
        branch.inventory_date_format if branch else "MDY",
    )

    preview = await run_in_threadpool(
        _build_preview,
        filename,
        origin_rows,
        clean_df,
        INVENTORY_OUTPUT_COLUMNS,
        INVENTORY_VALIDATION_RULES,
    )
    preview["staged_upload_id"] = staged_upload_id or _stage_upload(contents, filename)
    return preview


@router.post("/inventory/confirm")
async def confirm_inventory_file(
    background_tasks: BackgroundTasks,
    file: UploadFile | None = File(None),
    staged_upload_id: str | None = Form(None),
    branch_id: str | None = Form(None),
    idempotency_key: IdempotencyKey = None,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    previous = _confirmed_import_for_key(db, user, idempotency_key)
    if previous is not None:
        return previous
    contents, filename = await _resolve_upload(file, staged_upload_id)
    _check_extension(filename)
    resolved_branch_id = _resolve_branch_id(user, branch_id, db)
    branch = db.get(Branch, resolved_branch_id)

    _origin_rows, clean_df, issue_count = await run_in_threadpool(
        _parse_and_count_issues,
        parse_inventory_upload,
        contents,
        filename,
        "inventory",
        INVENTORY_VALIDATION_RULES,
        branch.inventory_date_format if branch else "MDY",
    )

    try:
        summary = await run_in_threadpool(
            _persist_one_at_a_time,
            persist_inventory,
            db,
            clean_df,
            branch_id=resolved_branch_id,
            location_raw=_location_raw(clean_df),
            source_file=filename,
            uploaded_by=user.id,
            issue_count=issue_count,
            request_key=idempotency_key,
        )
    except IntegrityError:
        summary = _replay_after_request_key_conflict(db, user, idempotency_key)
        if summary is None:
            raise
    response_cache.clear_prefix("import_version")
    _consume_staged_upload(staged_upload_id)
    # The database is already saved; copy the original file to R2 in the background.
    background_tasks.add_task(
        _finalize_original_file_storage,
        summary["batch_id"],
        contents,
        filename,
        db.get_bind(),
    )
    return summary


@router.post("/purchase")
async def import_purchase_file(
    file: UploadFile | None = File(None),
    staged_upload_id: str | None = Form(None),
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    contents, filename = await _resolve_upload(file, staged_upload_id)
    _check_extension(filename)

    # Parsing with pandas is CPU work, so keep it off the event loop.
    origin_rows, clean_df = await run_in_threadpool(
        _parse_or_400, parse_purchase_upload, contents, filename, "purchase"
    )

    preview = await run_in_threadpool(
        _build_preview,
        filename,
        origin_rows,
        clean_df,
        PURCHASE_OUTPUT_COLUMNS,
        PURCHASE_VALIDATION_RULES,
    )
    purchase_number, purchase_date = extract_purchase_metadata(filename or "")
    preview["purchase_number"] = purchase_number
    preview["purchase_date"] = purchase_date.isoformat() if purchase_date else None
    preview["staged_upload_id"] = staged_upload_id or _stage_upload(contents, filename)
    return preview


@router.post("/purchase/confirm")
async def confirm_purchase_file(
    background_tasks: BackgroundTasks,
    file: UploadFile | None = File(None),
    staged_upload_id: str | None = Form(None),
    branch_id: str | None = Form(None),
    purchase_date: str | None = Form(None),
    purchase_number: str | None = Form(None),
    idempotency_key: IdempotencyKey = None,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    previous = _confirmed_import_for_key(db, user, idempotency_key)
    if previous is not None:
        return previous
    contents, filename = await _resolve_upload(file, staged_upload_id)
    _check_extension(filename)
    resolved_branch_id = _resolve_branch_id(user, branch_id, db)

    extracted_number, extracted_date = extract_purchase_metadata(filename or "")
    resolved_purchase_number = purchase_number or extracted_number

    resolved_purchase_date = None
    purchase_date_source = "import_date"
    if purchase_date:
        try:
            resolved_purchase_date = datetime.date.fromisoformat(purchase_date)
        except ValueError as exc:
            raise HTTPException(
                status.HTTP_400_BAD_REQUEST, "purchase_date must be YYYY-MM-DD"
            ) from exc
        purchase_date_source = "provided"
    elif extracted_date:
        resolved_purchase_date = extracted_date
        purchase_date_source = "filename"

    _origin_rows, clean_df, issue_count = await run_in_threadpool(
        _parse_and_count_issues,
        parse_purchase_upload,
        contents,
        filename,
        "purchase",
        PURCHASE_VALIDATION_RULES,
    )

    try:
        summary = await run_in_threadpool(
            _persist_one_at_a_time,
            persist_purchases,
            db,
            clean_df,
            branch_id=resolved_branch_id,
            location_raw=_location_raw(clean_df),
            source_file=filename,
            uploaded_by=user.id,
            issue_count=issue_count,
            purchase_date=resolved_purchase_date,
            purchase_number=resolved_purchase_number,
            purchase_date_source=purchase_date_source,
            request_key=idempotency_key,
        )
    except IntegrityError:
        summary = _replay_after_request_key_conflict(db, user, idempotency_key)
        if summary is None:
            raise
    response_cache.clear_prefix("import_version")
    _consume_staged_upload(staged_upload_id)
    # The database is already saved; copy the original file to R2 in the background.
    background_tasks.add_task(
        _finalize_original_file_storage,
        summary["batch_id"],
        contents,
        filename,
        db.get_bind(),
    )
    return summary


@router.post("/inspect")
async def inspect_import_file(
    file: UploadFile = File(...),
    expected_type: str = Form(...),
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    """Fast inspection of an import file before confirmation.

    Verifies the file format matches expected_type, extracts date(s) and
    purchase number (if applicable), and flags wrong/unrecognized files.
    """
    ext = Path(file.filename or "").suffix.lower()
    if ext not in SUPPORTED_EXTENSIONS:
        return {
            "filename": file.filename,
            "status": "invalid",
            "detected_type": "unknown",
            "expected_type": expected_type,
            "dates": [],
            "purchase_number": None,
            "row_count": 0,
            "error_message": f"Unsupported file type ({ext or 'unknown'})",
        }

    try:
        contents = await _read_upload(file)
    except HTTPException as exc:
        msg = str(exc.detail)
        if exc.status_code == 413 or "too large" in msg.lower():
            err_msg = f"Too large: exceeds {MAX_UPLOAD_BYTES // (1024 * 1024)} MB limit"
        else:
            err_msg = msg
        return {
            "filename": file.filename,
            "status": "invalid",
            "detected_type": "unknown",
            "expected_type": expected_type,
            "dates": [],
            "purchase_number": None,
            "row_count": 0,
            "error_message": err_msg,
        }

    # File inspection parses a full grid, so run it outside the event loop.
    if expected_type == "general":
        return await run_in_threadpool(_inspect_general_file, contents, file.filename)
    return await run_in_threadpool(_inspect_parsed_file, contents, file.filename, expected_type)


def _inspect_general_file(contents: bytes, filename: str | None) -> dict:
    """The check step for a General file: say what it holds, write nothing. Nothing recognised
    is `unrecognized` and cannot be confirmed, like any other type."""
    recognition = recognise_general_file(contents, filename, None)
    result = {
        "filename": filename,
        "status": "valid" if recognition.recognised else "unrecognized",
        "detected_type": "general" if recognition.recognised else "unknown",
        "expected_type": "general",
        "dates": [],
        "purchase_number": None,
        "row_count": recognition.total_rows,
        "found": [item.as_dict() for item in recognition.found],
        "needs_branch": recognition.needs_branch,
        "error_message": recognition.problem,
    }
    if recognition.recognised:
        result["staged_upload_id"] = _stage_upload(contents, filename)
    return result


def _inspect_parsed_file(
    contents: bytes, filename: str | None, expected_type: str
) -> dict:
    try:
        rows = read_raw_grid(contents, filename or "")
    except Exception as exc:
        msg = str(exc)
        if "too large" in msg.lower() or "413" in msg:
            err_msg = f"Too large: exceeds {MAX_UPLOAD_BYTES // (1024 * 1024)} MB limit"
        else:
            err_msg = f"Could not read file: {exc}"
        return {
            "filename": filename,
            "status": "invalid",
            "detected_type": "unknown",
            "expected_type": expected_type,
            "dates": [],
            "purchase_number": None,
            "row_count": 0,
            "error_message": err_msg,
        }

    detected = detect_report_type(rows)
    dates: list[str] = []
    purchase_number: str | None = None
    row_count = 0
    zero_count = None
    nonzero_count = None

    if detected is not None and detected != expected_type:
        return {
            "filename": filename,
            "status": "wrong_type",
            "detected_type": detected,
            "expected_type": expected_type,
            "dates": [],
            "purchase_number": None,
            "row_count": 0,
            "error_message": f"Not a {expected_type} file",
        }

    if expected_type == "purchase":
        # Purchase date and number come from the file name, so this needs no row parsing.
        purchase_number, p_date = extract_purchase_metadata(filename or "")
        if p_date:
            dates = [p_date.isoformat()]

    if detected == expected_type:
        # A clear header match is enough for this check. Confirmation still parses all rows.
        return {
            "filename": filename,
            "status": "valid",
            "detected_type": detected,
            "expected_type": expected_type,
            "dates": dates,
            "purchase_number": purchase_number,
            "row_count": 0,
            "zero_count": None,
            "nonzero_count": None,
            "staged_upload_id": _stage_upload(contents, filename),
            "error_message": None,
        }

    # An uncertain header needs a full parse to tell an empty file from the wrong type.
    try:
        if expected_type == "purchase":
            clean_df = parse_purchase_export_from_grid(rows)
            row_count = len(clean_df)
            if row_count == 0:
                return {
                    "filename": filename,
                    "status": "unrecognized",
                    "detected_type": "unknown",
                    "expected_type": expected_type,
                    "dates": dates,
                    "purchase_number": purchase_number,
                    "row_count": 0,
                    "error_message": "Not a purchase file",
                }
        elif expected_type == "sale":
            clean_df = parse_pos_sale_export_from_grid(rows)
            row_count = len(clean_df)
            if row_count == 0:
                return {
                    "filename": filename,
                    "status": "unrecognized",
                    "detected_type": "unknown",
                    "expected_type": expected_type,
                    "dates": [],
                    "purchase_number": None,
                    "row_count": 0,
                    "error_message": "Not a sale file",
                }
            if not clean_df.empty and "Date" in clean_df.columns:
                unique_dates = sorted(
                    clean_df["Date"].dropna().astype(str).unique().tolist()
                )
                dates = unique_dates
        elif expected_type == "inventory":
            clean_df = parse_inventory_export_from_grid(rows)
            row_count = len(clean_df)
            if row_count == 0:
                return {
                    "filename": filename,
                    "status": "unrecognized",
                    "detected_type": "unknown",
                    "expected_type": expected_type,
                    "dates": [],
                    "purchase_number": None,
                    "row_count": 0,
                    "error_message": "Not an inventory file",
                }
            printed_at = clean_df.attrs.get("printed_at")
            if printed_at:
                dates = [printed_at.date().isoformat()]
            else:
                _, f_date = extract_purchase_metadata(filename or "")
                if f_date:
                    dates = [f_date.isoformat()]
            zero_count = int(clean_df.attrs.get("zero_rows", 0))
            nonzero_count = int(
                clean_df.attrs.get("positive_rows", 0)
                + clean_df.attrs.get("negative_rows", 0)
            )
    except Exception as exc:
        return {
            "filename": filename,
            "status": "invalid",
            "detected_type": detected or "unknown",
            "expected_type": expected_type,
            "dates": dates,
            "purchase_number": purchase_number,
            "row_count": 0,
            "zero_count": None,
            "nonzero_count": None,
            "error_message": f"Could not parse file: {exc}",
        }

    return {
        "filename": filename,
        "status": "valid",
        "detected_type": detected or expected_type,
        "expected_type": expected_type,
        "dates": dates,
        "purchase_number": purchase_number,
        "row_count": row_count,
        "zero_count": zero_count,
        "nonzero_count": nonzero_count,
        "staged_upload_id": _stage_upload(contents, filename),
        "error_message": None,
    }


@router.get("/freshness")
def get_import_freshness(
    user: User = Depends(get_current_app_user), db: Session = Depends(get_db)
) -> list[dict]:
    """Per-branch upload recency and the completeness of its imported data."""
    cache_key = (
        "import_freshness",
        user.branch_id,
        response_cache.import_data_version(db, user.branch_id),
    )

    def _compute() -> list[dict]:
        branches_query = list_retail_branches(db)
        if user.branch_id is not None:
            branches_query = branches_query.filter(Branch.id == user.branch_id)
        branches = branches_query.all()
        branch_ids = [b.id for b in branches]

        latest_rows = (
            db.query(
                ImportBatch.branch_id,
                ImportBatch.import_type,
                func.max(ImportBatch.created_at).label("last_imported_at"),
            )
            .filter(
                ImportBatch.status == ImportBatchStatus.COMPLETED,
                ImportBatch.branch_id.in_(branch_ids),
            )
            .group_by(ImportBatch.branch_id, ImportBatch.import_type)
            .all()
            if branch_ids
            else []
        )
        last_by_branch_and_type = {
            (branch_id, import_type.value): utc_timestamp(last_imported_at)
            for branch_id, import_type, last_imported_at in latest_rows
            if branch_id is not None
        }

        ranges_by_branch = imported_data_date_ranges_by_branch(db, branch_ids)
        integrity_by_branch = purchase_number_integrity_by_branch(
            db, branch_ids, include_ignored=True
        )

        response: list[dict] = []
        for branch in branches:
            data_ranges = ranges_by_branch[branch.id]
            sales_data_date = data_ranges["sales"][1]
            inventory_data_date = data_ranges["inventory"][1]
            purchase_integrity = integrity_by_branch[branch.id]
            response.append(
                {
                    "branch_id": branch.id,
                    "branch_name": branch.name,
                    "sales_last_imported_at": last_by_branch_and_type.get(
                        (branch.id, ImportType.SALES.value)
                    ),
                    "inventory_last_imported_at": last_by_branch_and_type.get(
                        (branch.id, ImportType.INVENTORY.value)
                    ),
                    "purchase_last_imported_at": last_by_branch_and_type.get(
                        (branch.id, ImportType.PURCHASE.value)
                    ),
                    "sales_data_date": sales_data_date.isoformat()
                    if sales_data_date
                    else None,
                    "inventory_data_date": inventory_data_date.isoformat()
                    if inventory_data_date
                    else None,
                    **{
                        f"{import_type}_earliest_data_date": earliest.isoformat()
                        if earliest
                        else None
                        for import_type, (earliest, _) in data_ranges.items()
                    },
                    **{
                        f"{import_type}_latest_data_date": latest.isoformat()
                        if latest
                        else None
                        for import_type, (_, latest) in data_ranges.items()
                    },
                    "purchase_number_integrity": purchase_integrity,
                }
            )
        return response

    return response_cache.cached(cache_key, _compute)


@router.get("/data-version")
def get_import_data_version(
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    """A cheap token that changes whenever this account's imported data changes.

    The frontend caches the dashboard and Warning pages until something makes them
    stale, and it can see its *own* imports and reverts — but not one done by another
    account on another machine, which is the normal case for a business with several
    branches. Polling this is how it finds out: three aggregates over one indexed table,
    cheap enough to call every minute, versus re-running a two-second dashboard query to
    discover nothing changed.

    `reverted_at` is in the token as well as `created_at` because reverting deletes rows
    without creating a batch — the newest-created timestamp alone would not move.
    """
    query = db.query(
        func.max(ImportBatch.created_at),
        func.max(ImportBatch.reverted_at),
        func.count(ImportBatch.id),
    )
    # Same visibility rule as the history list: a branch account sees its own branch.
    if user.branch_id is not None:
        query = query.filter(ImportBatch.branch_id == user.branch_id)
    created_at, reverted_at, batch_count = query.one()
    return {"version": f"{created_at or ''}|{reverted_at or ''}|{batch_count}"}


_HISTORY_STATUS_LABELS = {
    "completed": "completed",
    "reverted": "removed",
    "reimported": "reimported",
}


def _history_type_label(import_type: str) -> str:
    return "general file" if import_type == "general" else import_type


def _cached_import_history(db: Session, branch_id: str | None) -> list[dict]:
    cache_key = (
        "imports_history",
        branch_id,
        response_cache.import_data_version(db, branch_id),
    )

    def _compute() -> list[dict]:
        query = (
            db.query(ImportBatch)
            .options(
                joinedload(ImportBatch.branch),
                joinedload(ImportBatch.uploaded_by_user),
                defer(ImportBatch.original_file),
            )
            .order_by(ImportBatch.created_at.desc())
        )
        if branch_id is not None:
            query = query.filter(ImportBatch.branch_id == branch_id)
        return [
            {
                "id": b.id,
                "import_type": b.import_type.value,
                "filename": b.filename,
                "branch_name": b.branch.name if b.branch else None,
                "uploaded_by_name": b.uploaded_by_user.name if b.uploaded_by_user else None,
                "status": b.status.value,
                "summary": b.summary,
                "created_at": utc_timestamp(b.created_at),
                "reverted_at": utc_timestamp(b.reverted_at) if b.reverted_at else None,
                "storage_key": b.storage_key,
                "has_file": bool(b.storage_key or b.original_file_size),
            }
            for b in query.all()
        ]

    return response_cache.cached(cache_key, _compute)


@router.get("/history")
def list_import_history(
    limit: int | None = None,
    offset: int = 0,
    paged: bool = Query(False),
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=200),
    search: str | None = Query(None),
    import_type: str | None = Query(None),
    status_filter: str | None = Query(None, alias="status"),
    branch: str | None = Query(None),
    date_from: datetime.date | None = Query(None),
    date_to: datetime.date | None = Query(None),
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> list[dict] | dict:
    all_rows = _cached_import_history(db, user.branch_id)
    if not paged:
        if limit is None:
            return all_rows
        return all_rows[offset : offset + limit]

    types = sorted({row["import_type"] for row in all_rows if row.get("import_type")})
    statuses = sorted({row["status"] for row in all_rows if row.get("status")})
    filtered = all_rows
    if import_type:
        filtered = [r for r in filtered if r["import_type"] == import_type]
    if status_filter:
        filtered = [r for r in filtered if r["status"] == status_filter]
    if branch:
        filtered = [r for r in filtered if r["branch_name"] == branch]
    if date_from or date_to:
        from_iso = date_from.isoformat() if date_from else None
        to_iso = date_to.isoformat() if date_to else None
        filtered = [
            r
            for r in filtered
            if (not from_iso or r["created_at"][:10] >= from_iso)
            and (not to_iso or r["created_at"][:10] <= to_iso)
        ]
    if search and search.strip():
        tokens = [tok.lower() for tok in search.strip().split() if tok]
        matched = []
        for row in filtered:
            haystack = " ".join(
                part
                for part in (
                    row.get("filename") or "",
                    _history_type_label(row["import_type"]),
                    row.get("branch_name") or "",
                    row.get("uploaded_by_name") or "",
                    _HISTORY_STATUS_LABELS.get(row["status"], row["status"]),
                    row["created_at"][:10],
                )
                if part
            ).lower()
            if all(tok in haystack for tok in tokens):
                matched.append(row)
        filtered = matched

    total = len(filtered)
    start = (page - 1) * page_size
    return {
        "rows": filtered[start : start + page_size],
        "total": total,
        "has_any": len(all_rows) > 0,
        "types": types,
        "statuses": statuses,
    }


HISTORY_PAGE_SIZE = 50


def _empty_clean_placeholder(import_type: ImportType) -> dict:
    spec = CLEAN_ROW_SPECS.get(import_type)
    return {
        "columns": spec.columns if spec else [],
        "rows": [],
        "row_issues": [],
        "page": 1,
        "page_size": HISTORY_PAGE_SIZE,
        "total_rows": 0,
        "source_total_rows": 0,
        "total_pages": 1,
        "is_sampled": False,
        "warning_count": 0,
    }


def _empty_origin_placeholder() -> dict:
    return {
        "rows": [],
        "row_issues": [],
        "page": 1,
        "page_size": HISTORY_PAGE_SIZE,
        "total_rows": 0,
        "source_total_rows": 0,
        "total_pages": 1,
        "is_sampled": False,
        "warning_count": 0,
    }


def _cached_clean_warning_scan(db: Session, batch: ImportBatch) -> tuple[int, list[int]]:
    """The whole-batch scan reads every row of the batch, so without this it re-ran on
    every page turn. A batch's rows only change through a revert, which changes the
    batch's own status — so those fields are the cache key, and cost no extra query."""
    key = ("import_clean_warnings", batch.id, batch.status, batch.reverted_at)
    return response_cache.cached(
        key, lambda: clean_warning_scan(db, batch.import_type, batch.id)
    )


def _clean_warning_count(db: Session, batch: ImportBatch) -> int:
    """Rows with a bad value, for the tab's banner. Confirm already counted these
    (`issue_count`), so a batch that had none — nearly every import — needs no scan of
    its rows at all, and that scan was the slowest part of opening a batch."""
    if batch.status != ImportBatchStatus.COMPLETED:
        return 0
    if (batch.summary or {}).get("issue_count") == 0:
        return 0
    return _cached_clean_warning_scan(db, batch)[0]


_ROWS_CREATED_KEY = {
    ImportType.SALES: "sale_lines_created",
    ImportType.INVENTORY: "stock_levels_created",
    ImportType.PURCHASE: "purchase_lines_created",
}


def _clean_total_rows(db: Session, batch: ImportBatch) -> int:
    """Row count straight from the confirm summary — each database round trip costs
    hundreds of milliseconds here, and a count over the joined tables is one of them.
    A reverted batch has no rows left; a batch old enough to lack the summary key
    falls back to counting."""
    if batch.status != ImportBatchStatus.COMPLETED:
        return 0
    created = (batch.summary or {}).get(_ROWS_CREATED_KEY[batch.import_type])
    if isinstance(created, int):
        return created
    return clean_row_count(db, batch.import_type, batch.id)


def _clean_tab_result(db: Session, batch: ImportBatch, page: int) -> dict:
    if batch.import_type == ImportType.GENERAL:
        columns, page_rows, total_rows = general_clean_table(
            db, batch.id, (page - 1) * HISTORY_PAGE_SIZE, HISTORY_PAGE_SIZE
        )
        return {
            "columns": columns,
            "rows": page_rows,
            "row_issues": [[] for _ in page_rows],
            "page": page,
            "page_size": HISTORY_PAGE_SIZE,
            "total_rows": total_rows,
            "source_total_rows": total_rows,
            "total_pages": max(1, math.ceil(total_rows / HISTORY_PAGE_SIZE)),
            "is_sampled": False,
            "warning_count": 0,
        }
    spec = CLEAN_ROW_SPECS[batch.import_type]
    total_rows = _clean_total_rows(db, batch)
    offset = (page - 1) * HISTORY_PAGE_SIZE
    page_rows = clean_rows_page(db, batch.import_type, batch.id, offset, HISTORY_PAGE_SIZE)
    page_issues = (
        validate_rows(pd.DataFrame.from_records(page_rows, columns=spec.columns), spec.rules)
        if page_rows
        else []
    )
    warning_count = _clean_warning_count(db, batch)
    return {
        "columns": spec.columns,
        "rows": page_rows,
        "row_issues": page_issues,
        "page": page,
        "page_size": HISTORY_PAGE_SIZE,
        "total_rows": total_rows,
        "source_total_rows": total_rows,
        "total_pages": max(1, math.ceil(total_rows / HISTORY_PAGE_SIZE)),
        "is_sampled": False,
        "warning_count": warning_count,
    }


def _fetch_original_bytes(batch: ImportBatch) -> bytes | None:
    """Original file bytes for the Original tab: the local copy kept at confirm time
    (original_file_cache), else R2 — sales/inventory/
    purchase batches never wrote to `original_file` (that column only ever held bytes
    for old GENERAL uploads, which is why it is checked before R2)."""
    cached = original_file_cache.load(batch.id)
    if cached is not None:
        return cached
    if batch.original_file is not None:
        return bytes(batch.original_file)
    storage = get_storage_service()
    if batch.storage_key and storage.is_configured:
        res = storage.download_file_bytes(batch.storage_key)
        if res is not None:
            original_file_cache.save(batch.id, res[0])
            return res[0]
    return None


def _reparse_origin(batch: ImportBatch, contents: bytes) -> tuple[list[list[str]], list[list[dict]]]:
    """Re-derive the Original tab's raw rows + mapped validation issues from the
    original file on demand — the same parse the live preview endpoints already run,
    just triggered by a rare "view an old import" read instead of on every confirm."""
    branch = batch.branch
    if batch.import_type == ImportType.SALES:
        origin_rows, clean_df = parse_pos_sale_upload(
            contents, batch.filename or "", branch.sale_date_format if branch else "MDY"
        )
        rules = SALES_VALIDATION_RULES
    elif batch.import_type == ImportType.INVENTORY:
        origin_rows, clean_df = parse_inventory_upload(
            contents, batch.filename or "", branch.inventory_date_format if branch else "MDY"
        )
        rules = INVENTORY_VALIDATION_RULES
    elif batch.import_type == ImportType.PURCHASE:
        origin_rows, clean_df = parse_purchase_upload(contents, batch.filename or "")
        rules = PURCHASE_VALIDATION_RULES
    elif batch.import_type == ImportType.GENERAL:
        # Nothing to validate — a general file is shown exactly as it was uploaded.
        rows = read_raw_grid(contents, batch.filename or "")
        return rows, [[] for _ in rows]
    else:
        return [], []
    row_issues = validate_rows(clean_df, rules)
    return origin_rows, _origin_row_issues(origin_rows, clean_df, row_issues)


def _original_tab_result(batch: ImportBatch, page: int) -> dict:
    contents = _fetch_original_bytes(batch)
    if contents is None:
        return _empty_origin_placeholder()
    try:
        origin_rows, mapped_issues = _reparse_origin(batch, contents)
    except Exception:
        logger.warning("Could not re-parse original file for import batch %s", batch.id)
        return _empty_origin_placeholder()
    total_rows = len(origin_rows)
    start = (page - 1) * HISTORY_PAGE_SIZE
    end = start + HISTORY_PAGE_SIZE
    return {
        "rows": origin_rows[start:end],
        "row_issues": mapped_issues[start:end],
        "page": page,
        "page_size": HISTORY_PAGE_SIZE,
        "total_rows": total_rows,
        "source_total_rows": total_rows,
        "total_pages": max(1, math.ceil(total_rows / HISTORY_PAGE_SIZE)) if total_rows else 1,
        "is_sampled": False,
        "warning_count": sum(1 for issues in mapped_issues if issues),
    }


def _format_history_summary_messages(batch: ImportBatch, total_rows: int = 0) -> list[str]:
    summary = batch.summary or {}
    messages = []

    if batch.import_type == ImportType.GENERAL:
        if total_rows:
            messages.append(f"{total_rows:,} rows in file")
        recognised = [
            (summary.get("salary_records_created", 0), "salary record"),
            (summary.get("zero_selling_records_created", 0), "zero-selling record"),
            (summary.get("daily_cost_records_created", 0), "daily cost record"),
        ]
        recorded = [pluralize(count, noun) for count, noun in recognised if count]
        if recorded:
            messages.append(f"{', '.join(recorded)} recorded")
        else:
            messages.append("Stored as uploaded — no records were created from it")
        return messages

    if batch.import_type == ImportType.INVENTORY:
        created = summary.get("stock_levels_created", 0)
        zero_skipped = summary.get("zero_stock_skipped", 0)
        total = summary.get("total_rows") or total_rows or (created + zero_skipped) or (summary.get("products_created", 0) + summary.get("products_updated", 0))

        messages.append(f"{total:,} total products in file")
        messages.append(f"{created:,} product stocks recorded")
        if zero_skipped > 0:
            messages.append(f"{zero_skipped:,} products with 0 stock")

        issue_count = max(summary.get("negative_stock_count", 0), summary.get("issue_count", 0))
        if issue_count > 0:
            messages.append(f"⚠️ Alert: {pluralize(issue_count, 'product')} recorded with invalid values")

    elif batch.import_type == ImportType.SALES:
        sales_created = summary.get("sales_created", 0)
        lines_created = summary.get("sale_lines_created", 0)
        total = summary.get("total_rows") or total_rows or lines_created

        messages.append(f"{total:,} total sale lines in file")
        messages.append(f"{sales_created:,} sales recorded ({lines_created:,} items)")
        skipped = summary.get("sales_skipped_duplicate", 0)
        if skipped > 0:
            messages.append(f"{pluralize(skipped, 'sale')} skipped — already imported earlier")
        duplicate_lines_skipped = summary.get("sale_lines_skipped_duplicate", 0)
        if duplicate_lines_skipped > 0:
            messages.append(
                f"{pluralize(duplicate_lines_skipped, 'duplicate sale item')} skipped within this file"
            )
        issue_count = summary.get("issue_count", 0)
        if issue_count > 0:
            messages.append(f"⚠️ Alert: {pluralize(issue_count, 'sale item')} recorded with invalid values")

    elif batch.import_type == ImportType.PURCHASE:
        lines_created = summary.get("purchase_lines_created", 0)
        total = summary.get("total_rows") or total_rows or lines_created

        messages.append(f"{total:,} total purchase items in file")
        messages.append(f"{lines_created:,} purchase items recorded")
        issue_count = summary.get("issue_count", 0)
        if issue_count > 0:
            messages.append(f"⚠️ Alert: {pluralize(issue_count, 'item')} recorded with invalid values")

    return messages if messages else summary.get("messages", [])


@router.get("/history/{batch_id}")
def get_import_history_detail(
    batch_id: str,
    page: int = Query(1, ge=1),
    tab: str = Query("clean", pattern="^(clean|original)$"),
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    batch = db.get(
        ImportBatch,
        batch_id,
        options=[
            defer(ImportBatch.original_file),
            joinedload(ImportBatch.branch),
            joinedload(ImportBatch.uploaded_by_user),
        ],
    )
    if batch is None or not _can_access_batch(user, batch):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Import batch not found")

    # Calculate only the open tab. The client reads only that tab on each request.
    if tab == "clean":
        clean_result = _clean_tab_result(db, batch, page)
        origin_result = _empty_origin_placeholder()
    else:
        origin_result = _original_tab_result(batch, page)
        clean_result = _empty_clean_placeholder(batch.import_type)

    has_origin_rows = bool(origin_result["total_rows"] > 0)
    total_file_rows = origin_result.get("total_rows") or clean_result.get("total_rows") or 0

    detail_summary = dict(batch.summary or {})
    detail_summary["messages"] = _format_history_summary_messages(batch, total_file_rows)
    purchase_date = None
    if batch.import_type == ImportType.PURCHASE:
        purchase_date = (
            db.query(Purchase.purchase_date)
            .filter(Purchase.import_batch_id == batch.id)
            .scalar()
        )

    return {
        "id": batch.id,
        "import_type": batch.import_type.value,
        "filename": batch.filename,
        "branch_name": batch.branch.name if batch.branch else None,
        "uploaded_by_name": batch.uploaded_by_user.name
        if batch.uploaded_by_user
        else None,
        "status": batch.status.value,
        "summary": detail_summary,
        "created_at": utc_timestamp(batch.created_at),
        "reverted_at": utc_timestamp(batch.reverted_at) if batch.reverted_at else None,
        "storage_key": batch.storage_key,
        "has_file": bool(
            batch.storage_key or batch.original_file_size or has_origin_rows
        ),
        "purchase_date": purchase_date.isoformat() if purchase_date else None,
        "origin": origin_result,
        "clean": clean_result,
    }


@router.patch("/history/{batch_id}/purchase-date")
def update_purchase_date(
    batch_id: str,
    purchase_date: datetime.date = Body(embed=True),
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    """Correct the date of the purchase created by one import batch."""
    batch = db.get(ImportBatch, batch_id)
    if batch is None or not _can_access_batch(user, batch):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Import batch not found")
    if batch.import_type != ImportType.PURCHASE:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Only purchase imports have a purchase date")
    if batch.status != ImportBatchStatus.COMPLETED:
        raise HTTPException(status.HTTP_409_CONFLICT, "Only active purchase imports can be edited")

    purchase = db.query(Purchase).filter(Purchase.import_batch_id == batch.id).one_or_none()
    if purchase is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Purchase record not found for this import")

    purchase.purchase_date = purchase_date
    summary = dict(batch.summary or {})
    summary["purchase_date"] = purchase_date.isoformat()
    summary["purchase_date_source"] = "corrected"
    batch.summary = summary
    db.commit()
    response_cache.clear_prefix("import_version")
    return {"purchase_date": purchase.purchase_date.isoformat()}


@router.get("/history/{batch_id}/warnings")
def get_import_history_warnings(
    batch_id: str,
    tab: str = Query("clean", pattern="^(clean|original)$"),
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    batch = db.get(
        ImportBatch,
        batch_id,
        options=[defer(ImportBatch.original_file), joinedload(ImportBatch.branch)],
    )
    if batch is None or not _can_access_batch(user, batch):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Import batch not found")

    if tab == "clean":
        spec = CLEAN_ROW_SPECS.get(batch.import_type)
        indices = _cached_clean_warning_scan(db, batch)[1] if spec else []
    else:
        contents = _fetch_original_bytes(batch)
        if contents is None:
            indices = []
        else:
            try:
                _, mapped_issues = _reparse_origin(batch, contents)
            except Exception:
                logger.warning(
                    "Could not re-parse original file for import batch %s", batch.id
                )
                mapped_issues = []
            indices = [i for i, issues in enumerate(mapped_issues) if issues]
    return {"indices": indices}


@router.get("/history/{batch_id}/download-clean")
def download_clean_import_file(
    batch_id: str,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
):
    """Download cleaned CSV data for any confirmed import batch."""
    batch = db.get(ImportBatch, batch_id)
    if batch is None or not _can_access_batch(user, batch):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Import batch not found")

    output = io.StringIO()
    writer = csv.writer(output)

    if batch.import_type == ImportType.INVENTORY:
        writer.writerow(
            [
                "StockCode",
                "Description",
                "Location",
                "Group",
                "On_Hand_Qty",
                "Buying_Price",
                "Selling_Price",
            ]
        )
        levels = CLEAN_ROW_SPECS[ImportType.INVENTORY].build_query(db, batch.id).all()
        for level, product in levels:
            writer.writerow(
                [
                    product.stock_code,
                    product.description or "",
                    level.location_raw or "",
                    product.group_name or "",
                    float(level.on_hand_qty) if level.on_hand_qty is not None else "",
                    float(level.buying_price) if level.buying_price is not None else "",
                    float(level.selling_price)
                    if level.selling_price is not None
                    else "",
                ]
            )
    elif batch.import_type == ImportType.SALES:
        writer.writerow(
            [
                "Date",
                "Time",
                "Slip_ID",
                "StockCode",
                "Description",
                "Qty",
                "Selling_Price",
                "Discount_Amount",
                "Net_Amount",
            ]
        )
        lines = CLEAN_ROW_SPECS[ImportType.SALES].build_query(db, batch.id).all()
        for line, sale, product in lines:
            writer.writerow(
                [
                    sale.sale_date.isoformat() if sale.sale_date else "",
                    sale.sale_time or "",
                    sale.slip_id,
                    product.stock_code,
                    product.description or "",
                    float(line.qty) if line.qty is not None else "",
                    float(line.selling_price) if line.selling_price is not None else "",
                    float(line.discount_amount)
                    if line.discount_amount is not None
                    else "",
                    float(line.net_amount) if line.net_amount is not None else "",
                ]
            )
    elif batch.import_type == ImportType.PURCHASE:
        # Purchase lines do not store a line total, so the export leaves that column out.
        writer.writerow(["StockCode", "Description", "Quantity", "UOM", "Buying_Price"])
        lines = CLEAN_ROW_SPECS[ImportType.PURCHASE].build_query(db, batch.id).all()
        for line, purchase, product in lines:
            writer.writerow(
                [
                    product.stock_code,
                    product.description or "",
                    float(line.quantity) if line.quantity is not None else "",
                    line.uom or "",
                    float(line.buying_price) if line.buying_price is not None else "",
                ]
            )
    elif batch.import_type == ImportType.GENERAL:
        columns, rows, _ = general_clean_table(db, batch.id, 0, None)
        if not rows:
            raise HTTPException(
                status.HTTP_404_NOT_FOUND,
                "No records were created from this file, so there is no cleaned data",
            )
        writer.writerow(columns)
        for row in rows:
            writer.writerow(["" if row.get(c) is None else row[c] for c in columns])
    else:
        return download_import_batch_file(batch_id, user, db)

    csv_data = output.getvalue().encode("utf-8-sig")
    stem = Path(batch.filename or "import").stem
    clean_filename = f"{stem}_clean.csv"
    return Response(
        content=csv_data,
        media_type="text/csv",
        headers={"Content-Disposition": safe_content_disposition(clean_filename, "import_clean.csv")},
    )


@router.get("/history/{batch_id}/download")
def download_import_batch_file(
    batch_id: str,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
):
    """Download an original file, including database-backed general uploads."""
    batch = db.get(ImportBatch, batch_id)
    if batch is None or not _can_access_batch(user, batch):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Import batch not found")

    if (
        user.role not in (UserRole.ADMIN, UserRole.DEVELOPMENT)
        and batch.import_type != ImportType.GENERAL
    ):
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            "Only administrators can download original import files",
        )

    storage = get_storage_service()
    if batch.storage_key and storage.is_configured:
        res = storage.download_file_bytes(batch.storage_key)
        if res is not None:
            data, content_type = res
            filename = batch.filename or f"import_{batch.id}.xlsx"
            return Response(
                content=data,
                media_type=content_type,
                headers={"Content-Disposition": safe_content_disposition(filename, f"import_{batch.id}.xlsx")},
            )

    if batch.original_file is not None:
        filename = batch.filename or f"import_{batch.id}"
        return Response(
            content=batch.original_file,
            media_type=batch.original_file_content_type or "application/octet-stream",
            headers={"Content-Disposition": safe_content_disposition(filename, f"import_{batch.id}")},
        )

    raise HTTPException(
        status.HTTP_404_NOT_FOUND,
        "Original file is not available for this import batch",
    )


@router.post("/history/{batch_id}/revert")
def revert_import_batch(
    batch_id: str,
    # A reimport is marked differently from a standalone removal.
    replaced: bool = False,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    batch = db.get(ImportBatch, batch_id)
    if batch is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Import batch not found")
    if not _can_access_batch(user, batch):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Import batch not found")
    if batch.status != ImportBatchStatus.COMPLETED:
        raise HTTPException(
            status.HTTP_409_CONFLICT, "This import was already removed or reimported"
        )
    if (
        user.role == UserRole.RETAIL
        and utc_now() - batch.created_at > datetime.timedelta(days=1)
    ):
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            "Retail accounts can only revert an import within 1 day of importing it.",
        )

    if batch.import_type.value == "sales":
        sale_ids = [
            s.id for s in db.query(Sale.id).filter(Sale.import_batch_id == batch_id)
        ]
        db.query(SaleLine).filter(SaleLine.sale_id.in_(sale_ids)).delete(
            synchronize_session=False
        )
        db.query(Sale).filter(Sale.import_batch_id == batch_id).delete(
            synchronize_session=False
        )
    elif batch.import_type == ImportType.GENERAL:
        for record_model in (SalaryRecord, ZeroSellingRecord, DailyCostRecord):
            db.query(record_model).filter(record_model.import_batch_id == batch_id).delete(
                synchronize_session=False
            )
    elif batch.import_type.value == "purchase":
        purchase_ids = [
            p.id
            for p in db.query(Purchase.id).filter(Purchase.import_batch_id == batch_id)
        ]
        db.query(PurchaseLine).filter(
            PurchaseLine.purchase_id.in_(purchase_ids)
        ).delete(synchronize_session=False)
        db.query(Purchase).filter(Purchase.import_batch_id == batch_id).delete(
            synchronize_session=False
        )
    else:
        db.query(StockLevel).filter(StockLevel.import_batch_id == batch_id).delete(
            synchronize_session=False
        )

    batch.status = (
        ImportBatchStatus.REIMPORTED if replaced else ImportBatchStatus.REVERTED
    )
    batch.reverted_at = utc_now()
    batch.reverted_by = user.id
    db.commit()
    response_cache.clear_prefix("import_version")

    return {
        "id": batch.id,
        "status": batch.status.value,
        "reverted_at": utc_timestamp(batch.reverted_at),
    }
