from datetime import date

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.core.security import get_current_app_user
from app.db.session import get_db
from app.models.branch import Branch
from app.retail.models.product import Product
from app.models.user import User
from app.services.dashboard import compute_stock_health
from app.retail.services.branch_health import aged_stock_for_branch
from app.retail.services.stock import latest_stock_query
from app.services import response_cache
from app.services.branches import list_retail_branches
from app.retail.routers.common import require_retail_operations

router = APIRouter(prefix="/api/inventory", tags=["inventory"], dependencies=[Depends(require_retail_operations)])


def _cached_stock_health(db: Session, branch_id: str | None) -> tuple[list[dict], list[dict]]:
    cache_key = (
        "inventory_stock_health",
        branch_id,
        date.today(),
        response_cache.import_data_version(db, branch_id),
    )
    return response_cache.cached(cache_key, lambda: compute_stock_health(db, branch_id))


def _cached_aged_stock(db: Session, branch_id: str) -> tuple[list[dict], int]:
    cache_key = (
        "inventory_aged_stock",
        branch_id,
        date.today(),
        response_cache.import_data_version(db, branch_id),
    )
    return response_cache.cached(cache_key, lambda: aged_stock_for_branch(db, branch_id))

# Matches the other list endpoints' page size. Low/dead stock are bounded by product x
# branch count rather than transaction volume, so this is for a consistent page size —
# not because either table grows unbounded the way sales/purchases do.
PAGE_SIZE = 20


def _filter_and_page(
    rows: list[dict],
    *,
    search: str | None,
    branch: str | None,
    page: int,
    page_size: int,
    export: bool,
) -> dict:
    """Filters/paginates an already-built list of response rows (PascalCase keys, same
    shape returned to the client) — these come from compute_stock_health's Python list,
    not a SQL query, so this is where search/branch/paging apply instead of `.filter()`."""
    if search:
        needle = search.lower()
        rows = [
            row
            for row in rows
            if needle in row["StockCode"].lower() or needle in (row["Description"] or "").lower()
        ]
    if branch:
        rows = [row for row in rows if row["Branch"] == branch]

    total = len(rows)
    page_rows = rows if export else rows[(page - 1) * page_size : (page - 1) * page_size + page_size]
    return {"rows": page_rows, "total": total}


def _cached_latest_inventory(db: Session, branch_id: str | None) -> list[dict]:
    cache_key = (
        "inventory_latest",
        branch_id,
        response_cache.import_data_version(db, branch_id),
    )

    def _compute() -> list[dict]:
        query = latest_stock_query(db, branch_id).order_by(Product.stock_code)
        return [
            {
                "Branch": branch.name if branch else None,
                "Snapshot_At": stock_level.snapshot_at.isoformat(),
                "StockCode": product.stock_code,
                "Description": product.description,
                "Group": product.group_name,
                "On_Hand_Qty": stock_level.on_hand_qty,
                "Buying_Price": stock_level.buying_price,
                "Selling_Price": stock_level.selling_price,
                "Location": stock_level.location_raw,
            }
            for stock_level, product, branch in query.all()
        ]

    return response_cache.cached(cache_key, _compute)


@router.get("/date-bounds")
def inventory_date_bounds(
    branch: str | None = Query(None, description="Branch name"),
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    rows = _cached_latest_inventory(db, user.branch_id)
    dates = [
        row["Snapshot_At"][:10]
        for row in rows
        if row.get("Snapshot_At") and (not branch or row["Branch"] == branch)
    ]
    return {
        "earliest_date": min(dates) if dates else None,
        "latest_date": max(dates) if dates else None,
    }


@router.get("")
def list_inventory(
    search: str | None = Query(None, description="Matches stock code or description"),
    branch: str | None = Query(None, description="Branch name"),
    group: str | None = Query(None, description="Product group"),
    date_from: date | None = Query(None, description="Snapshot date from (inclusive)"),
    date_to: date | None = Query(None, description="Snapshot date to (inclusive)"),
    page: int | None = Query(None, ge=1),
    page_size: int = Query(PAGE_SIZE, ge=1, le=500),
    export: bool = Query(
        False, description="Ignore paging and return every matching row, for CSV/Excel download"
    ),
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> list[dict] | dict:
    """Current stock: the latest snapshot per product+branch, cached by import version.

    Preserves the historical list[dict] contract when called without `page`/`export`
    and returns `{rows, total, facets}` when server-paged.
    """
    rows = _cached_latest_inventory(db, user.branch_id)
    if page is None and not export:
        if branch:
            return [row for row in rows if row["Branch"] == branch]
        return rows

    group_options = sorted({row["Group"] for row in rows if row.get("Group")})
    filtered = rows
    if group:
        filtered = [row for row in filtered if row.get("Group") == group]
    if date_from or date_to:
        from_iso = date_from.isoformat() if date_from else None
        to_iso = date_to.isoformat() if date_to else None
        filtered = [
            row
            for row in filtered
            if (not from_iso or row["Snapshot_At"][:10] >= from_iso)
            and (not to_iso or row["Snapshot_At"][:10] <= to_iso)
        ]

    paged = _filter_and_page(
        filtered,
        search=search,
        branch=branch,
        page=page or 1,
        page_size=page_size,
        export=export,
    )
    paged["facets"] = {"Group": group_options}
    return paged


@router.get("/low-stock")
def list_low_stock(
    search: str | None = Query(None, description="Matches stock code or description"),
    branch: str | None = Query(None, description="Branch name"),
    page: int = Query(1, ge=1),
    page_size: int = Query(PAGE_SIZE, ge=1, le=500),
    export: bool = Query(
        False, description="Ignore paging and return every matching row, for CSV/Excel download"
    ),
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    """Every product estimated to run out soon (Critical/Low/Watch), uncapped — the
    Inventory dashboard tab shows the same figures but only its top
    LOW_STOCK_ITEMS_LIMIT; this is the "view all" page it links to. See
    compute_stock_health for the shared status/days-left computation."""
    low_stock_items, _ = _cached_stock_health(db, user.branch_id)
    rows = [
        {
            "Branch": item["branch"],
            "StockCode": item["stock_code"],
            "Description": item["description"],
            "Status": item["status"],
            "On_Hand_Qty": item["on_hand_qty"],
            "Days_Left": item["days_left"],
        }
        for item in low_stock_items
    ]
    return _filter_and_page(rows, search=search, branch=branch, page=page, page_size=page_size, export=export)


@router.get("/dead-stock")
def list_dead_stock(
    search: str | None = Query(None, description="Matches stock code or description"),
    branch: str | None = Query(None, description="Branch name"),
    branch_contains: str | None = Query(None, description="Matches branch name"),
    stock_code: str | None = Query(None, description="Matches stock code"),
    description: str | None = Query(None, description="Matches product description"),
    category: str | None = Query(None, description="Matches product category"),
    on_hand_min: float | None = Query(None, ge=0),
    on_hand_max: float | None = Query(None, ge=0),
    min_days_unsold: int | None = Query(None, ge=0),
    max_days_unsold: int | None = Query(None, ge=0),
    page: int = Query(1, ge=1),
    page_size: int = Query(PAGE_SIZE, ge=1, le=500),
    export: bool = Query(
        False, description="Ignore paging and return every matching row, for CSV/Excel download"
    ),
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    """Every product still on the shelf with no sale in DEAD_STOCK_WINDOW_DAYS,
    uncapped — the Inventory dashboard tab shows the same figures but only its top
    DEAD_STOCK_ITEMS_LIMIT; this is the "view all" page it links to."""
    _, dead_stock_items = _cached_stock_health(db, user.branch_id)
    rows = [
        {
            "Branch": item["branch"],
            "StockCode": item["stock_code"],
            "Description": item["description"],
            "Category": item["category"],
            "On_Hand_Qty": item["on_hand_qty"],
            "Last_Sold_At": item["last_sold_at"],
            "Days_Since_Last_Sale": item["days_since_last_sale"],
        }
        for item in dead_stock_items
    ]

    def contains(value: str | None, needle: str | None) -> bool:
        return not needle or needle.lower() in (value or "").lower()

    rows = [
        row
        for row in rows
        if contains(row["Branch"], branch_contains)
        and contains(row["StockCode"], stock_code)
        and contains(row["Description"], description)
        and contains(row["Category"], category)
        and (on_hand_min is None or row["On_Hand_Qty"] >= on_hand_min)
        and (on_hand_max is None or row["On_Hand_Qty"] <= on_hand_max)
        and (
            min_days_unsold is None
            or row["Days_Since_Last_Sale"] is None
            or row["Days_Since_Last_Sale"] >= min_days_unsold
        )
        and (
            max_days_unsold is None
            or (
                row["Days_Since_Last_Sale"] is not None
                and row["Days_Since_Last_Sale"] <= max_days_unsold
            )
        )
    ]
    return _filter_and_page(rows, search=search, branch=branch, page=page, page_size=page_size, export=export)


@router.get("/aged-stock")
def list_aged_stock(
    search: str | None = Query(None, description="Matches stock code or description"),
    branch: str | None = Query(None, description="Branch name"),
    page: int = Query(1, ge=1),
    page_size: int = Query(PAGE_SIZE, ge=1, le=500),
    export: bool = Query(
        False, description="Ignore paging and return every matching row, for CSV/Excel download"
    ),
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    """Every product on the shelf whose last purchase was more than AGED_STOCK_DAYS ago,
    oldest first — the complete list behind the Business Alerts "old stock" alert, which
    shows only its top five. Same function the alert and the Inventory score use, so the
    three can never disagree on which products are aged."""
    branches = list_retail_branches(db).all()
    if user.branch_id is not None:
        branches = [b for b in branches if b.id == user.branch_id]
    rows = []
    for b in branches:
        items, _ = _cached_aged_stock(db, b.id)
        rows.extend(
            {
                "Branch": b.name,
                "StockCode": item["stock_code"],
                "Description": item["description"],
                "On_Hand_Qty": item["on_hand_qty"],
                "Last_Purchased_At": item["purchase_date"],
                "Days_In_Stock": item["age_days"],
            }
            for item in items
        )
    rows.sort(key=lambda row: -row["Days_In_Stock"])
    return _filter_and_page(rows, search=search, branch=branch, page=page, page_size=page_size, export=export)
