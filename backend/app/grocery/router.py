from datetime import date, datetime, timezone
from decimal import Decimal
import logging
from typing import Iterable, List, Optional
import json
import re
import uuid

from fastapi import APIRouter, Depends, File, HTTPException, Query, Response, UploadFile, status
from sqlalchemy import func, inspect, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, joinedload

from app.config import get_settings
from app.core.media_hmac import strip_media_signature, verify_media_signature
from app.db.session import get_db
from app.models.user import User, UserRole
from app.retail.routers.common import require_grocery, require_grocery_branch
from app.grocery import models, schemas
from app.grocery.idempotency import IdempotencyKeyHeader, run_idempotent
from app.grocery.order_identity import OrderNumberConflict, reserve_order_identity
from app.grocery.order_concurrency import lock_order_for_write
from app.grocery.models import (
    GroceryCategory,
    GroceryDailyClosing,
    GroceryGeneralCost,
    GroceryInventory,
    GroceryPaymentMethod,
    GroceryProduct,
    GroceryPurchase,
    GroceryPurchaseOrder,
    GrocerySale,
    GrocerySaleOrder,
    GroceryStockMovement,
    GrocerySupplier,
    GroceryVoidedOrder,
)
from app.services.storage import get_storage_service

router = APIRouter(dependencies=[Depends(require_grocery)])
media_router = APIRouter()
_SAFE_FILENAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*$")
logger = logging.getLogger(__name__)

DEFAULT_GROCERY_BRANCH_ID = "a1b2c3d4-e5f6-7890-abcd-demogrocery1"
ALLOWED_IMAGE_TYPES = {
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "image/gif": ".gif",
}
MAX_IMAGE_BYTES = 10 * 1024 * 1024


def _normalize_image_urls(val) -> list[str]:
    if not val:
        return []
    if isinstance(val, (list, tuple)):
        if len(val) == 1 and isinstance(val[0], str) and val[0].startswith("["):
            try:
                parsed = json.loads(val[0])
                if isinstance(parsed, list):
                    return [strip_media_signature(str(x)) for x in parsed]
            except Exception:
                pass
        return [strip_media_signature(str(x)) for x in val]
    if isinstance(val, str):
        try:
            parsed = json.loads(val)
            if isinstance(parsed, list):
                return [strip_media_signature(str(x)) for x in parsed]
        except Exception:
            return [strip_media_signature(val)]
    return []


_PG_ARRAY_COL_CACHE: dict[tuple[str, str], bool] = {}


def _is_pg_array_column(db: Session, table_name: str, column_name: str) -> bool:
    """Return True if a PostgreSQL column has ARRAY type instead of JSONB."""
    if not (db.bind and db.bind.dialect.name == "postgresql"):
        return False
    cache_key = (table_name, column_name)
    if cache_key in _PG_ARRAY_COL_CACHE:
        return _PG_ARRAY_COL_CACHE[cache_key]
    try:
        with db.begin_nested():
            row = db.execute(
                text(
                    "SELECT data_type FROM information_schema.columns "
                    "WHERE table_schema = 'grocery' AND table_name = :t AND column_name = :c"
                ),
                {"t": table_name, "c": column_name},
            ).fetchone()
        is_arr = bool(row and str(row[0]).upper() == "ARRAY")
    except Exception:
        # Savepoint rolled back so outer transaction stays healthy; do not cache transient errors.
        return False
    _PG_ARRAY_COL_CACHE[cache_key] = is_arr
    return is_arr


def _is_postgresql(db: Session) -> bool:
    return bool(db.bind and db.bind.dialect.name == "postgresql")


def _lock_grocery_inventory_rows(db: Session, branch_id: str, product_ids: Iterable[int]) -> None:
    """Acquire deterministic advisory + FOR UPDATE row locks on PostgreSQL in sorted product_id order."""
    if not _is_postgresql(db):
        return
    ordered_pids = sorted({int(pid) for pid in product_ids})
    if not ordered_pids:
        return
    lock_keys = [f"grocery_inv:{branch_id}:{pid}" for pid in ordered_pids]
    db.execute(
        text("SELECT pg_advisory_xact_lock(hashtext(k)) FROM unnest(:lock_keys) AS k;"),
        {"lock_keys": lock_keys},
    )
    db.execute(
        text(
            """
            SELECT total_units
            FROM grocery.grocery_inventory
            WHERE branch_id = :branch_id AND product_id = ANY(:product_ids)
            ORDER BY product_id
            FOR UPDATE;
            """
        ),
        {"branch_id": branch_id, "product_ids": ordered_pids},
    ).fetchall()


def _safe_image_url(url: Optional[str]) -> Optional[str]:
    """Guard VARCHAR(500) image_url column from oversized data URIs and strip transient HMAC signatures."""
    if not url:
        return None
    cleaned = strip_media_signature(url)
    return cleaned if len(cleaned) <= 500 else None


def _clean_image_urls(urls: Optional[list[str]]) -> list[str]:
    cleaned: list[str] = []
    for u in urls or []:
        if not isinstance(u, str):
            continue
        norm = strip_media_signature(u)
        if norm and len(norm) <= 500:
            cleaned.append(norm)
    return cleaned


def _set_record_cover_image(record: object, image_url: str) -> None:
    clean_url = strip_media_signature(image_url)
    current_urls = [strip_media_signature(u) for u in (getattr(record, "image_urls", None) or [])]
    if clean_url not in current_urls:
        raise HTTPException(status_code=400, detail="Cover image must belong to this record's uploaded images.")
    current_urls.remove(clean_url)
    current_urls.insert(0, clean_url)
    setattr(record, "image_urls", current_urls)
    setattr(record, "image_url", _safe_image_url(clean_url))


def _delete_record_image(record: object, image_url: str, folder: str) -> None:
    clean_url = strip_media_signature(image_url)
    current_urls = [strip_media_signature(u) for u in (getattr(record, "image_urls", None) or [])]
    if clean_url in current_urls:
        current_urls.remove(clean_url)
        setattr(record, "image_urls", current_urls)
        if strip_media_signature(getattr(record, "image_url", None) or "") == clean_url:
            setattr(record, "image_url", current_urls[0] if current_urls else None)
        filename = clean_url.split("/")[-1]
        if filename and _SAFE_FILENAME_RE.fullmatch(filename):
            try:
                get_storage_service().delete_file(f"grocery/{folder}/{filename}")
            except Exception as exc:
                logger.warning("Failed to delete grocery/%s/%s from R2: %s", folder, filename, exc)


@router.get("/meta")
def get_grocery_meta(db: Session = Depends(get_db)):
    """Fetch categories, suppliers, payment methods, and products."""
    categories = db.query(GroceryCategory).order_by(GroceryCategory.id).all()
    suppliers = db.query(GrocerySupplier).order_by(GrocerySupplier.id).all()
    
    # Active payment methods
    payment_methods = db.query(GroceryPaymentMethod).filter(GroceryPaymentMethod.is_active == True).order_by(GroceryPaymentMethod.id).all()
    
    # Products with category name and selling prices & photos
    sql = text("""
        SELECT p.id, p.name, p.category_id, c.name as category_name, p.sku_code, p.units_per_box,
               COALESCE(p.unit_mode, CASE WHEN p.units_per_box > 1 THEN 'BOTH' ELSE 'PIECE' END) as unit_mode,
               COALESCE(p.selling_price_box, 0) as selling_price_box,
               COALESCE(p.selling_price_piece, 0) as selling_price_piece,
               p.image_url, p.image_urls
        FROM grocery.grocery_products p
        LEFT JOIN grocery.grocery_categories c ON p.category_id = c.id
        WHERE COALESCE(p.is_active, TRUE) = TRUE
        ORDER BY p.id;
    """)
    products = [
        {
            "id": r.id,
            "name": r.name,
            "category_id": r.category_id,
            "category_name": r.category_name,
            "sku_code": r.sku_code,
            "units_per_box": r.units_per_box,
            "unit_mode": _resolve_unit_mode(r.unit_mode, r.units_per_box),
            "selling_price_box": float(r.selling_price_box),
            "selling_price_piece": float(r.selling_price_piece),
            "image_url": r.image_url,
            "image_urls": _normalize_image_urls(r.image_urls),
        }
        for r in db.execute(sql).fetchall()
    ]

    return {
        "categories": categories,
        "suppliers": suppliers,
        "payment_methods": payment_methods,
        "products": products,
        "default_branch_id": DEFAULT_GROCERY_BRANCH_ID,
    }


@router.get("/categories", response_model=List[schemas.CategoryOut])
def get_grocery_categories(db: Session = Depends(get_db)):
    """Fetch all product categories."""
    return db.query(GroceryCategory).order_by(GroceryCategory.id).all()


@router.post("/categories", response_model=schemas.CategoryOut)
def create_grocery_category(payload: schemas.CategoryCreate, db: Session = Depends(get_db)):
    """Add a new product category."""
    name_clean = payload.name.strip()
    if not name_clean:
        raise HTTPException(status_code=400, detail="Category name cannot be empty")
    existing = db.query(GroceryCategory).filter(func.lower(GroceryCategory.name) == name_clean.lower()).first()
    if existing:
        raise HTTPException(status_code=400, detail=f"Category '{existing.name}' already exists")
    cat = GroceryCategory(name=name_clean, description=payload.description.strip() if payload.description else None)
    db.add(cat)
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(status_code=400, detail=f"Category '{name_clean}' already exists") from exc
    db.refresh(cat)
    return cat


@router.put("/categories/{category_id}", response_model=schemas.CategoryOut)
def update_grocery_category(category_id: int, payload: schemas.CategoryCreate, db: Session = Depends(get_db)):
    """Update / rename a category."""
    name_clean = payload.name.strip()
    if not name_clean:
        raise HTTPException(status_code=400, detail="Category name cannot be empty")
    cat = db.query(GroceryCategory).filter(GroceryCategory.id == category_id).first()
    if not cat:
        raise HTTPException(status_code=404, detail="Category not found")
    duplicate = db.query(GroceryCategory).filter(func.lower(GroceryCategory.name) == name_clean.lower(), GroceryCategory.id != category_id).first()
    if duplicate:
        raise HTTPException(status_code=400, detail=f"Category '{duplicate.name}' already exists")
    cat.name = name_clean
    if payload.description is not None:
        cat.description = payload.description.strip() if payload.description else None
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(status_code=400, detail=f"Category '{name_clean}' already exists") from exc
    db.refresh(cat)
    return cat


@router.delete("/categories/{category_id}")
def delete_grocery_category(category_id: int, db: Session = Depends(get_db)):
    """Delete a category only if no products reference it."""
    cat = db.query(GroceryCategory).filter(GroceryCategory.id == category_id).first()
    if not cat:
        raise HTTPException(status_code=404, detail="Category not found")
    cat_name = cat.name
    bound_count = db.query(GroceryProduct).filter(GroceryProduct.category_id == category_id).count()
    if bound_count > 0:
        raise HTTPException(
            status_code=400,
            detail={
                "code": "CATEGORY_IN_USE",
                "bound_count": bound_count,
                "message": f"Cannot delete category '{cat_name}': {bound_count} product(s) are assigned to it.",
            },
        )
    db.delete(cat)
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=400,
            detail={"code": "CATEGORY_IN_USE", "message": f"Cannot delete category '{cat_name}': referenced by existing records."},
        ) from exc
    return {"status": "ok", "message": f"Category '{cat_name}' deleted"}


@router.get("/suppliers", response_model=List[schemas.SupplierOut])
def get_grocery_suppliers(db: Session = Depends(get_db)):
    """Fetch all suppliers."""
    return db.query(GrocerySupplier).order_by(GrocerySupplier.id).all()


@router.post("/suppliers", response_model=schemas.SupplierOut)
def create_grocery_supplier(payload: schemas.SupplierCreate, db: Session = Depends(get_db)):
    """Add a new supplier."""
    name_clean = payload.name.strip()
    if not name_clean:
        raise HTTPException(status_code=400, detail="Supplier name cannot be empty")
    existing = db.query(GrocerySupplier).filter(func.lower(GrocerySupplier.name) == name_clean.lower()).first()
    if existing:
        raise HTTPException(status_code=400, detail=f"Supplier '{existing.name}' already exists")
    supp = GrocerySupplier(name=name_clean)
    db.add(supp)
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(status_code=400, detail=f"Supplier '{name_clean}' already exists") from exc
    db.refresh(supp)
    return supp


@router.put("/suppliers/{supplier_id}", response_model=schemas.SupplierOut)
def update_grocery_supplier(supplier_id: int, payload: schemas.SupplierCreate, db: Session = Depends(get_db)):
    """Update / rename a supplier."""
    name_clean = payload.name.strip()
    if not name_clean:
        raise HTTPException(status_code=400, detail="Supplier name cannot be empty")
    supp = db.query(GrocerySupplier).filter(GrocerySupplier.id == supplier_id).first()
    if not supp:
        raise HTTPException(status_code=404, detail="Supplier not found")
    duplicate = db.query(GrocerySupplier).filter(func.lower(GrocerySupplier.name) == name_clean.lower(), GrocerySupplier.id != supplier_id).first()
    if duplicate:
        raise HTTPException(status_code=400, detail=f"Supplier '{duplicate.name}' already exists")
    supp.name = name_clean
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(status_code=400, detail=f"Supplier '{name_clean}' already exists") from exc
    db.refresh(supp)
    return supp


@router.delete("/suppliers/{supplier_id}")
def delete_grocery_supplier(supplier_id: int, db: Session = Depends(get_db)):
    """Delete a supplier only if no purchase records reference it."""
    supp = db.query(GrocerySupplier).filter(GrocerySupplier.id == supplier_id).first()
    if not supp:
        raise HTTPException(status_code=404, detail="Supplier not found")
    supp_name = supp.name
    bound_count = db.query(GroceryPurchase).filter(GroceryPurchase.supplier_id == supplier_id).count()
    if bound_count > 0:
        raise HTTPException(
            status_code=400,
            detail={
                "code": "SUPPLIER_IN_USE",
                "bound_count": bound_count,
                "message": f"Cannot delete supplier '{supp_name}': {bound_count} purchase record(s) reference it.",
            },
        )
    db.delete(supp)
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=400,
            detail={"code": "SUPPLIER_IN_USE", "message": f"Cannot delete supplier '{supp_name}': referenced by existing records."},
        ) from exc
    return {"status": "ok", "message": f"Supplier '{supp_name}' deleted"}


@router.get("/payment-methods", response_model=List[schemas.PaymentMethodOut])
def get_payment_methods(db: Session = Depends(get_db)):
    """Get active payment methods list."""
    return db.query(GroceryPaymentMethod).filter(GroceryPaymentMethod.is_active == True).order_by(GroceryPaymentMethod.id).all()


@router.post("/payment-methods", response_model=schemas.PaymentMethodOut)
def add_payment_method(payload: schemas.PaymentMethodCreate, db: Session = Depends(get_db)):
    """Add a new custom payment method."""
    name_clean = payload.name.strip()
    if not name_clean:
        raise HTTPException(status_code=400, detail="Payment method name cannot be empty")
    
    code = payload.code.strip().lower() if payload.code else name_clean.lower().replace(" ", "_")
    existing = db.query(GroceryPaymentMethod).filter(
        (func.lower(GroceryPaymentMethod.name) == name_clean.lower())
        | (func.lower(GroceryPaymentMethod.code) == code.lower())
    ).first()
    if existing:
        if not existing.is_active:
            existing.is_active = True
            db.commit()
            db.refresh(existing)
            return existing
        return existing

    new_method = GroceryPaymentMethod(name=name_clean, code=code, is_active=True)
    db.add(new_method)
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(status_code=400, detail=f"Payment method '{name_clean}' already exists") from exc
    db.refresh(new_method)
    return new_method


def _get_payment_method_by_identifier(db: Session, target: str) -> GroceryPaymentMethod:
    method = None
    if target.isdigit():
        method = db.query(GroceryPaymentMethod).filter(GroceryPaymentMethod.id == int(target)).first()
    if not method:
        method = db.query(GroceryPaymentMethod).filter(
            (func.lower(GroceryPaymentMethod.name) == target.lower())
            | (func.lower(GroceryPaymentMethod.code) == target.lower())
        ).first()
    if not method:
        raise HTTPException(status_code=404, detail=f"Payment method '{target}' not found")
    return method


@router.put("/payment-methods/{name_or_id}", response_model=schemas.PaymentMethodOut)
def update_payment_method(name_or_id: str, payload: schemas.PaymentMethodCreate, db: Session = Depends(get_db)):
    """Update / rename a payment method. Cash cannot be modified."""
    target = name_or_id.strip()
    if target.lower() == "cash":
        raise HTTPException(status_code=400, detail="Default payment method 'Cash' cannot be modified")

    new_name = payload.name.strip()
    if not new_name:
        raise HTTPException(status_code=400, detail="Payment method name cannot be empty")

    method = _get_payment_method_by_identifier(db, target)
    if method.name.strip().lower() == "cash":
        raise HTTPException(status_code=400, detail="Default payment method 'Cash' cannot be modified")

    old_name = method.name
    new_code = payload.code.strip().lower() if payload.code else new_name.lower().replace(" ", "_")
    duplicate = db.query(GroceryPaymentMethod).filter(
        (
            (func.lower(GroceryPaymentMethod.name) == new_name.lower())
            | (func.lower(GroceryPaymentMethod.code) == new_code.lower())
        ),
        GroceryPaymentMethod.id != method.id,
    ).first()
    if duplicate:
        raise HTTPException(status_code=400, detail=f"Payment method '{new_name}' or code '{new_code}' already exists")

    method.name = new_name
    method.code = new_code

    db.query(GrocerySale).filter(func.lower(GrocerySale.payment_method) == old_name.lower()).update(
        {GrocerySale.payment_method: new_name}, synchronize_session=False
    )
    db.query(GroceryGeneralCost).filter(func.lower(GroceryGeneralCost.payment_method) == old_name.lower()).update(
        {GroceryGeneralCost.payment_method: new_name}, synchronize_session=False
    )

    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(status_code=400, detail=f"Payment method '{new_name}' already exists") from exc
    db.refresh(method)
    return method


@router.delete("/payment-methods/{name_or_id}")
def delete_payment_method(name_or_id: str, db: Session = Depends(get_db)):
    """Delete (deactivate) a payment method. Cash cannot be deleted."""
    target = name_or_id.strip()
    if target.lower() == "cash":
        raise HTTPException(status_code=400, detail="Default payment method 'Cash' cannot be deleted")

    method = _get_payment_method_by_identifier(db, target)
    if method.name.strip().lower() == "cash":
        raise HTTPException(status_code=400, detail="Default payment method 'Cash' cannot be deleted")

    method_lower = method.name.lower()
    sales_count = db.query(func.count(GrocerySale.id)).filter(func.lower(GrocerySale.payment_method) == method_lower).scalar() or 0
    costs_count = db.query(func.count(GroceryGeneralCost.id)).filter(func.lower(GroceryGeneralCost.payment_method) == method_lower).scalar() or 0
    closings_rows = db.query(GroceryDailyClosing.online_breakdown).filter(
        GroceryDailyClosing.online_breakdown.isnot(None),
    ).all()
    closings_count = sum(
        1 for (ob,) in closings_rows
        if isinstance(ob, dict) and any(str(k).lower() == method_lower for k in ob.keys())
    )
    bound_count = sales_count + costs_count + closings_count
    if bound_count > 0:
        raise HTTPException(
            status_code=400,
            detail={
                "code": "PAYMENT_METHOD_IN_USE",
                "bound_count": bound_count,
                "sales_count": sales_count,
                "costs_count": costs_count,
                "closings_count": closings_count,
                "message": f"Cannot delete payment method '{method.name}': referenced by {bound_count} record(s).",
            },
        )

    method.is_active = False
    db.commit()
    return {"message": f"Payment method '{method.name}' deleted successfully", "name": method.name}


@router.get("/next-stock-code")
def get_next_stock_code(db: Session = Depends(get_db)):
    """Suggest the next sequential stock code in the format BW-1, BW-2..."""
    products = db.query(GroceryProduct.sku_code).all()
    max_num = 0
    pattern = re.compile(r"^BW-(\d+)$", re.IGNORECASE)
    for (code,) in products:
        if code:
            m = pattern.match(code.strip())
            if m:
                try:
                    num = int(m.group(1))
                    if num > max_num:
                        max_num = num
                except ValueError:
                    pass
    return {"next_stock_code": f"BW-{max_num + 1}"}


@router.post("/products/backfill-stock-codes")
def backfill_missing_stock_codes(db: Session = Depends(get_db)):
    """Assign sequential BW-1, BW-2... stock codes to any products missing sku_code."""
    products = db.query(GroceryProduct).order_by(GroceryProduct.id.asc()).all()
    pattern = re.compile(r"^BW-(\d+)$", re.IGNORECASE)
    max_num = 0
    for p in products:
        if p.sku_code:
            m = pattern.match(p.sku_code.strip())
            if m:
                try:
                    num = int(m.group(1))
                    if num > max_num:
                        max_num = num
                except ValueError:
                    pass

    updated_count = 0
    for p in products:
        if not p.sku_code or not p.sku_code.strip():
            max_num += 1
            p.sku_code = f"BW-{max_num}"
            updated_count += 1

    if updated_count > 0:
        db.commit()
    return {"status": "ok", "updated_count": updated_count}



def _resolve_unit_mode(unit_mode: Optional[str], units_per_box: int) -> str:
    mode = (unit_mode or "").strip().upper()
    u = max(1, int(units_per_box or 1))
    if mode in ("BOTH", "BOX", "PIECE"):
        if mode == "BOTH" and u <= 1:
            return "PIECE"
        return mode
    return "BOTH" if u > 1 else "PIECE"


def _normalize_product_unit_config(
    requested_mode: Optional[str],
    units_per_box: int,
    price_box: Decimal,
    price_piece: Decimal,
    fallback_mode: Optional[str] = None,
) -> tuple[str, int, Decimal, Decimal]:
    """Validate and normalize unit_mode, units_per_box, and single-unit selling prices."""
    u = max(1, int(units_per_box or 1))
    raw_mode = (requested_mode or "").strip().upper()
    if raw_mode:
        if raw_mode not in ("BOTH", "BOX", "PIECE"):
            raise HTTPException(status_code=400, detail="unit_mode must be BOTH, BOX, or PIECE")
        if raw_mode == "BOTH" and u < 2:
            raise HTTPException(status_code=400, detail="Box & Pcs mode requires units_per_box >= 2")
        mode = raw_mode
    elif fallback_mode in ("BOTH", "BOX", "PIECE"):
        if fallback_mode == "BOTH" and u < 2:
            mode = "PIECE"
        elif fallback_mode in ("BOX", "PIECE") and u > 1:
            mode = "BOTH"
        else:
            mode = fallback_mode
    else:
        mode = "BOTH" if u > 1 else "PIECE"

    if mode == "BOX":
        eff_box = price_box if price_box > 0 else price_piece
        return "BOX", 1, eff_box, Decimal("0.00")
    if mode == "PIECE":
        eff_piece = price_piece if price_piece > 0 else price_box
        return "PIECE", 1, Decimal("0.00"), eff_piece
    return "BOTH", u, price_box, price_piece


def _validate_unit_mode_quantities(prod: GroceryProduct, boxes: int, pieces: int, action: str = "transact") -> None:
    """Reject piece input on BOX-only products and box input on PIECE-only products."""
    mode = _resolve_unit_mode(getattr(prod, "unit_mode", None), prod.units_per_box)
    if mode == "BOX" and int(pieces or 0) > 0:
        raise HTTPException(
            status_code=400,
            detail=f"Product '{prod.name}' is Box-only; cannot {action} in pieces",
        )
    if mode == "PIECE" and int(boxes or 0) > 0:
        raise HTTPException(
            status_code=400,
            detail=f"Product '{prod.name}' is Piece-only; cannot {action} in boxes",
        )


def _serialize_product(prod: GroceryProduct) -> dict:
    """Serialize GroceryProduct ORM instance into ProductOut dict."""
    return {
        "id": prod.id,
        "name": prod.name,
        "category_id": prod.category_id,
        "category_name": prod.category.name if prod.category else None,
        "sku_code": prod.sku_code,
        "units_per_box": prod.units_per_box,
        "unit_mode": _resolve_unit_mode(getattr(prod, "unit_mode", None), prod.units_per_box),
        "selling_price_box": prod.selling_price_box,
        "selling_price_piece": prod.selling_price_piece,
        "image_url": prod.image_url,
        "image_urls": _normalize_image_urls(prod.image_urls),
        "version": int(getattr(prod, "version", 1) or 1),
    }


def _lock_versioned_row(
    db: Session,
    model,
    record_id: int,
    expected_version: Optional[int],
    *,
    code: str,
    not_found_detail: str,
    conflict_message: str,
):
    """Lock a versioned row on PostgreSQL and reject stale expected_version with 409."""
    q = db.query(model).filter(model.id == record_id)
    if _is_postgresql(db):
        q = q.with_for_update()
    row = q.first()
    if not row:
        raise HTTPException(status_code=404, detail=not_found_detail)
    current_version = int(getattr(row, "version", 1) or 1)
    if expected_version is None:
        if get_settings().grocery_require_client_version:
            raise HTTPException(
                status_code=428,
                detail={
                    "code": "VERSION_REQUIRED",
                    "message": "Please update or refresh the app before saving changes.",
                    "current_version": current_version,
                },
            )
        logger.warning("Legacy grocery write without expected_version on %s(id=%s)", model.__name__, record_id)
    elif current_version != expected_version:
        raise HTTPException(
            status_code=409,
            detail={
                "code": code,
                "message": conflict_message,
                "current_version": current_version,
            },
        )
    return row


def _commit_grocery_product(db: Session, duplicate_message: str = "Product name or stock code already exists.") -> None:
    """Commit grocery product changes and convert unique/FK integrity errors into clean HTTP errors."""
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        msg = str(getattr(exc, "orig", exc)).lower()
        if "unique" in msg or "duplicate" in msg:
            raise HTTPException(status_code=409, detail=duplicate_message) from exc
        raise HTTPException(status_code=400, detail="Invalid product reference or constraint violation.") from exc


def _validate_category_id(db: Session, category_id: Optional[int]) -> None:
    if category_id is None:
        return
    exists = db.query(GroceryCategory.id).filter(GroceryCategory.id == category_id).first()
    if not exists:
        raise HTTPException(status_code=400, detail="Selected category does not exist.")


def _check_sku_code_conflict(db: Session, sku_code: str, exclude_id: Optional[int] = None) -> None:
    """Ensure stock/barcode is globally unique (case-insensitive, trimmed)."""
    query = db.query(GroceryProduct).filter(
        GroceryProduct.sku_code.isnot(None),
        func.lower(func.trim(GroceryProduct.sku_code)) == sku_code.lower(),
    )
    if exclude_id is not None:
        query = query.filter(GroceryProduct.id != exclude_id)
    dup = query.first()
    if not dup:
        return
    if dup.is_active is False:
        raise HTTPException(
            status_code=400,
            detail=f"Stock code '{sku_code}' is already used by deleted product '{dup.name}'. Restore it or use another code.",
        )
    raise HTTPException(
        status_code=400,
        detail=f"Stock code '{sku_code}' is already used by '{dup.name}'.",
    )


def _product_has_history(db: Session, product_id: int) -> tuple[bool, str]:
    """Return (has_history, reason) so permanent delete never destroys business transactions or stock."""
    if db.query(GroceryPurchase.id).filter(GroceryPurchase.product_id == product_id).first() is not None:
        return True, "purchase records exist"
    if db.query(GrocerySale.id).filter(GrocerySale.product_id == product_id).first() is not None:
        return True, "sales records exist"
    if db.query(GroceryStockMovement.id).filter(GroceryStockMovement.product_id == product_id).first() is not None:
        return True, "stock movements exist"
    if (
        db.query(GroceryInventory.product_id)
        .filter(GroceryInventory.product_id == product_id, GroceryInventory.total_units != 0)
        .first()
        is not None
    ):
        return True, "non-zero inventory exists"
    return False, ""


def _check_product_name_conflict(db: Session, name_clean: str, exclude_id: Optional[int] = None) -> None:
    """Ensure product name is globally unique; return 409 with archived details if found in deleted list."""
    query = db.query(GroceryProduct).filter(func.lower(func.trim(GroceryProduct.name)) == name_clean.lower())
    if exclude_id is not None:
        query = query.filter(GroceryProduct.id != exclude_id)
    existing = query.first()
    if not existing:
        return
    if existing.is_active is False:
        raise HTTPException(
            status_code=409,
            detail={
                "code": "ARCHIVED_PRODUCT_EXISTS",
                "message": f"Product '{existing.name}' is in the deleted list.",
                "archived_product": {
                    "id": existing.id,
                    "name": existing.name,
                    "sku_code": existing.sku_code,
                    "units_per_box": existing.units_per_box,
                    "selling_price_box": float(existing.selling_price_box or 0),
                    "selling_price_piece": float(existing.selling_price_piece or 0),
                },
            },
        )
    raise HTTPException(
        status_code=400,
        detail={
            "code": "DUPLICATE_PRODUCT_NAME",
            "message": f"Product '{existing.name}' already exists.",
        },
    )


def _split_box_piece(total_units: int, units_per_box: int, unit_mode: Optional[str] = None) -> tuple[int, int]:
    u = max(1, int(units_per_box or 1))
    mode = _resolve_unit_mode(unit_mode, u)
    if mode == "BOX":
        return int(total_units), 0
    if mode == "PIECE":
        return 0, int(total_units)
    if total_units >= 0:
        return total_units // u, total_units % u
    return -(abs(total_units) // u), -(abs(total_units) % u)


@router.get("/products/archived")
def get_archived_grocery_products(
    branch_id: str = Query(DEFAULT_GROCERY_BRANCH_ID),
    limit: int = Query(500, ge=1, le=2000),
    db: Session = Depends(get_db),
    current_user: User = Depends(require_grocery),
):
    """Fetch soft-deleted (archived) products with their current inventory snapshot."""
    require_grocery_branch(branch_id, current_user)
    archived = (
        db.query(GroceryProduct)
        .options(joinedload(GroceryProduct.category))
        .filter(GroceryProduct.is_active == False)
        .order_by(GroceryProduct.id.desc())
        .limit(limit)
        .all()
    )
    archived_ids = [prod.id for prod in archived]
    inv_map = (
        {
            inv.product_id: inv
            for inv in db.query(GroceryInventory)
            .filter(GroceryInventory.branch_id == branch_id, GroceryInventory.product_id.in_(archived_ids))
            .all()
        }
        if archived_ids
        else {}
    )
    result = []
    for prod in archived:
        inv = inv_map.get(prod.id)
        total_units = int(inv.total_units) if inv else 0
        boxes, pcs = _split_box_piece(total_units, prod.units_per_box, getattr(prod, "unit_mode", None))
        result.append({
            **_serialize_product(prod),
            "selling_price_box": float(prod.selling_price_box or 0),
            "selling_price_piece": float(prod.selling_price_piece or 0),
            "total_units": total_units,
            "boxes_in_stock": boxes,
            "pieces_in_stock": pcs,
            "avg_cost_per_piece": float(inv.avg_cost_per_piece) if inv else 0.0,
        })
    return result


@router.post("/products/{product_id}/restore", response_model=schemas.ProductOut)
def restore_grocery_product(product_id: int, db: Session = Depends(get_db)):
    """Restore a soft-deleted product back to active catalog."""
    prod = db.query(GroceryProduct).filter(GroceryProduct.id == product_id).first()
    if not prod:
        raise HTTPException(status_code=404, detail="Product not found")
    _check_product_name_conflict(db, prod.name.strip(), exclude_id=prod.id)
    if prod.sku_code and prod.sku_code.strip():
        _check_sku_code_conflict(db, prod.sku_code.strip(), exclude_id=prod.id)
    prod.is_active = True
    _commit_grocery_product(db, "Could not restore product due to name or stock code conflict.")
    db.refresh(prod)
    return _serialize_product(prod)


@router.post("/products", response_model=schemas.ProductOut)
def create_grocery_product(payload: schemas.ProductCreate, db: Session = Depends(get_db)):
    """Create a new grocery product with auto STK code if not provided."""
    name_clean = payload.name.strip()
    if not name_clean:
        raise HTTPException(status_code=400, detail="Product name cannot be empty")

    _check_product_name_conflict(db, name_clean)
    _validate_category_id(db, payload.category_id)

    sku_code = payload.sku_code.strip() if payload.sku_code and payload.sku_code.strip() else None
    if not sku_code:
        code_resp = get_next_stock_code(db)
        sku_code = code_resp["next_stock_code"]
    else:
        _check_sku_code_conflict(db, sku_code)

    clean_urls = _clean_image_urls(payload.image_urls)
    primary_img = _safe_image_url(payload.image_url) or (clean_urls[0] if clean_urls else None)
    unit_mode, units_per_box, price_box, price_piece = _normalize_product_unit_config(
        payload.unit_mode,
        payload.units_per_box,
        payload.selling_price_box,
        payload.selling_price_piece,
    )

    prod = GroceryProduct(
        name=name_clean,
        category_id=payload.category_id,
        sku_code=sku_code,
        units_per_box=units_per_box,
        unit_mode=unit_mode,
        selling_price_box=price_box,
        selling_price_piece=price_piece,
        image_url=primary_img,
        image_urls=clean_urls,
    )
    db.add(prod)
    _commit_grocery_product(db, "A product with this name or stock code already exists.")
    db.refresh(prod)
    return _serialize_product(prod)


@router.put("/products/{product_id}", response_model=schemas.ProductOut)
def update_grocery_product(product_id: int, payload: schemas.ProductUpdate, db: Session = Depends(get_db)):
    """Update an existing grocery product."""
    prod = _lock_versioned_row(
        db,
        GroceryProduct,
        product_id,
        payload.expected_version,
        code="PRODUCT_CHANGED",
        not_found_detail="Product not found",
        conflict_message="This product was updated by someone else. Refresh and try again.",
    )
    if prod.is_active is False:
        raise HTTPException(status_code=400, detail="Cannot edit a deleted product. Please restore it first.")

    if "name" in payload.model_fields_set and payload.name is not None:
        name_clean = payload.name.strip()
        if not name_clean:
            raise HTTPException(status_code=400, detail="Product name cannot be empty")
        _check_product_name_conflict(db, name_clean, exclude_id=product_id)
        prod.name = name_clean

    if "category_id" in payload.model_fields_set:
        _validate_category_id(db, payload.category_id)
        prod.category_id = payload.category_id

    if "sku_code" in payload.model_fields_set:
        new_code = payload.sku_code.strip() if isinstance(payload.sku_code, str) and payload.sku_code.strip() else None
        if new_code and new_code.lower() != (prod.sku_code or "").strip().lower():
            _check_sku_code_conflict(db, new_code, exclude_id=product_id)
        prod.sku_code = new_code

    next_units_per_box = payload.units_per_box if payload.units_per_box is not None else prod.units_per_box
    next_price_box = payload.selling_price_box if payload.selling_price_box is not None else Decimal(str(prod.selling_price_box or 0))
    next_price_piece = payload.selling_price_piece if payload.selling_price_piece is not None else Decimal(str(prod.selling_price_piece or 0))
    unit_mode, units_per_box, price_box, price_piece = _normalize_product_unit_config(
        payload.unit_mode,
        next_units_per_box,
        next_price_box,
        next_price_piece,
        fallback_mode=getattr(prod, "unit_mode", None),
    )
    prod.unit_mode = unit_mode
    prod.units_per_box = units_per_box
    prod.selling_price_box = price_box
    prod.selling_price_piece = price_piece

    if "image_urls" in payload.model_fields_set and payload.image_urls is not None:
        clean_urls = _clean_image_urls(payload.image_urls)
        prod.image_urls = clean_urls
        explicit_cover = (
            _safe_image_url(payload.image_url)
            if "image_url" in payload.model_fields_set
            else _safe_image_url(prod.image_url)
        )
        prod.image_url = explicit_cover if explicit_cover and explicit_cover in clean_urls else (clean_urls[0] if clean_urls else None)
    elif "image_url" in payload.model_fields_set:
        safe_url = _safe_image_url(payload.image_url)
        prod.image_url = safe_url
        if safe_url is None:
            prod.image_urls = []

    prod.version = int(getattr(prod, "version", 1) or 1) + 1
    _commit_grocery_product(db, "A product with this name or stock code already exists.")
    db.refresh(prod)
    return _serialize_product(prod)


@router.delete("/products/{product_id}")
def delete_grocery_product(product_id: int, force: bool = False, db: Session = Depends(get_db)):
    """Soft-delete (archive) a grocery product without harming historical sales, purchases, or movements."""
    prod = db.query(GroceryProduct).filter(GroceryProduct.id == product_id).first()
    if not prod:
        raise HTTPException(status_code=404, detail="Product not found")

    prod_name = prod.name
    if force:
        in_use, reason = _product_has_history(db, product_id)
        if in_use:
            raise HTTPException(
                status_code=400,
                detail={
                    "code": "PRODUCT_IN_USE",
                    "message": f"Cannot permanently delete product '{prod_name}' because {reason}. Use soft delete (archive) instead.",
                },
            )
        db.query(GroceryInventory).filter(GroceryInventory.product_id == product_id).delete(synchronize_session=False)
        db.delete(prod)
    else:
        prod.is_active = False

    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=400,
            detail={
                "code": "PRODUCT_IN_USE",
                "message": f"Cannot permanently delete product '{prod_name}' because it is referenced by existing records.",
            },
        ) from exc
    return {"success": True, "soft_deleted": not force, "message": f"Product '{prod_name}' deleted successfully"}


@router.post("/products/batch-delete")
def batch_delete_grocery_products(payload: schemas.BatchDeleteRequest, db: Session = Depends(get_db)):
    """Batch soft-delete grocery products without harming historical data (permanent delete only if unused)."""
    prods = db.query(GroceryProduct).filter(GroceryProduct.id.in_(payload.ids)).all()
    if not prods:
        return {"deleted_count": 0, "deleted_ids": [], "blocked": []}

    found_ids = [p.id for p in prods]
    blocked: list[dict] = []
    if payload.force:
        deletable_ids: list[int] = []
        for p in prods:
            in_use, reason = _product_has_history(db, p.id)
            if in_use:
                blocked.append({"id": p.id, "name": p.name, "reason": reason})
            else:
                deletable_ids.append(p.id)
        if not deletable_ids and blocked:
            raise HTTPException(
                status_code=400,
                detail={
                    "code": "PRODUCT_IN_USE",
                    "blocked": blocked,
                    "message": f"Cannot permanently delete selected products because {blocked[0]['reason']}.",
                },
            )
        if deletable_ids:
            db.query(GroceryInventory).filter(GroceryInventory.product_id.in_(deletable_ids)).delete(synchronize_session=False)
            db.query(GroceryProduct).filter(GroceryProduct.id.in_(deletable_ids)).delete(synchronize_session=False)
        deleted_ids = deletable_ids
    else:
        active_ids = [p.id for p in prods if p.is_active is not False]
        if active_ids:
            db.query(GroceryProduct).filter(GroceryProduct.id.in_(active_ids)).update(
                {GroceryProduct.is_active: False}, synchronize_session=False
            )
        deleted_ids = active_ids

    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=400,
            detail={
                "code": "PRODUCT_IN_USE",
                "message": "Cannot permanently delete product(s) because historical references exist.",
            },
        ) from exc
    return {
        "deleted_count": len(deleted_ids),
        "deleted_ids": deleted_ids,
        "blocked": blocked,
    }


@router.get("/inventory", response_model=List[schemas.InventoryItemOut])
def get_grocery_inventory(
    branch_id: str = Query(DEFAULT_GROCERY_BRANCH_ID),
    db: Session = Depends(get_db),
    current_user: User = Depends(require_grocery),
):
    """Get comprehensive master inventory ledger with all buying, selling, MFG/EXP dates & supplier info."""
    require_grocery_branch(branch_id, current_user)
    is_pg = bool(db.bind and db.bind.dialect.name == "postgresql")
    if not is_pg:
        products = (
            db.query(GroceryProduct)
            .filter(GroceryProduct.is_active == True)  # noqa: E712
            .order_by(GroceryProduct.id)
            .all()
        )
        inv_map = {
            inv.product_id: inv
            for inv in db.query(GroceryInventory).filter(GroceryInventory.branch_id == branch_id).all()
        }
        cat_map = {c.id: c.name for c in db.query(GroceryCategory).all()}
        sup_map = {s.id: s.name for s in db.query(GrocerySupplier).all()}
        latest_pur_map: dict[int, GroceryPurchase] = {}
        for pur in (
            db.query(GroceryPurchase)
            .filter(GroceryPurchase.branch_id == branch_id)
            .order_by(GroceryPurchase.purchase_date.desc(), GroceryPurchase.id.desc())
            .all()
        ):
            latest_pur_map.setdefault(pur.product_id, pur)

        out: list[schemas.InventoryItemOut] = []
        for p in products:
            inv = inv_map.get(p.id)
            lp = latest_pur_map.get(p.id)
            u = max(1, p.units_per_box or 1)
            mode = _resolve_unit_mode(getattr(p, "unit_mode", None), u)
            total_u = inv.total_units if inv else 0
            boxes, pieces = _split_box_piece(total_u, u, mode)
            avg_cost = inv.avg_cost_per_piece if inv else Decimal("0.0000")
            buying_box = (
                lp.price_per_box
                if lp and lp.price_per_box is not None
                else avg_cost * Decimal(str(u))
            )
            buying_piece = avg_cost if inv else (lp.price_per_piece if lp and lp.price_per_piece is not None else Decimal("0"))
            out.append(
                schemas.InventoryItemOut(
                    product_id=p.id,
                    stock_code=p.sku_code,
                    product_name=p.name,
                    category_name=cat_map.get(p.category_id) if p.category_id else None,
                    pieces_per_box=u,
                    unit_mode=mode,
                    boxes_in_stock=boxes,
                    pieces_in_stock=pieces,
                    buying_price_box=Decimal(str(buying_box or 0)),
                    buying_price_piece=Decimal(str(buying_piece or 0)),
                    selling_price_box=Decimal(str(p.selling_price_box or 0)),
                    selling_price_piece=Decimal(str(p.selling_price_piece or 0)),
                    manufacture_date=(inv.manufacture_date if inv and inv.manufacture_date else (lp.manufacture_date if lp else None)),
                    expire_date=(inv.earliest_expire_date if inv and inv.earliest_expire_date else (lp.expire_date if lp else None)),
                    supplier_name=sup_map.get(lp.supplier_id) if lp else None,
                    last_inbound_date=lp.purchase_date if lp else None,
                    last_inbound_time=(lp.created_at if lp else (inv.updated_at if inv else datetime.now(timezone.utc))),
                    total_stock_value=(Decimal(str(total_u)) * avg_cost).quantize(Decimal("0.01")),
                    image_url=p.image_url,
                    image_urls=_normalize_image_urls(p.image_urls),
                    inventory_image_url=inv.image_url if inv else None,
                    inventory_image_urls=_normalize_image_urls(inv.image_urls) if inv else [],
                    inventory_version=int(inv.version) if inv and inv.version is not None else 0,
                )
            )
        return out

    sql = text("""
        WITH latest_purchase AS (
            SELECT DISTINCT ON (product_id, branch_id)
                branch_id,
                product_id,
                purchase_date,
                supplier_id,
                price_per_box,
                price_per_piece,
                manufacture_date,
                expire_date,
                created_at
            FROM grocery.grocery_purchases
            WHERE branch_id = :branch_id
            ORDER BY product_id, branch_id, purchase_date DESC, id DESC
        )
        SELECT 
            p.id AS product_id,
            p.sku_code AS stock_code,
            p.name AS product_name,
            c.name AS category_name,
            p.units_per_box AS pieces_per_box,
            COALESCE(p.unit_mode, CASE WHEN p.units_per_box > 1 THEN 'BOTH' ELSE 'PIECE' END) AS unit_mode,
            CASE
                WHEN p.unit_mode = 'BOX' THEN COALESCE(inv.total_units, 0)
                WHEN p.unit_mode = 'PIECE' OR p.units_per_box <= 1 THEN 0
                WHEN COALESCE(inv.total_units, 0) >= 0 THEN (COALESCE(inv.total_units, 0) / p.units_per_box)
                ELSE -((ABS(COALESCE(inv.total_units, 0))) / p.units_per_box)
            END::int AS boxes_in_stock,
            CASE
                WHEN p.unit_mode = 'BOX' THEN 0
                WHEN p.unit_mode = 'PIECE' OR p.units_per_box <= 1 THEN COALESCE(inv.total_units, 0)
                WHEN COALESCE(inv.total_units, 0) >= 0 THEN (COALESCE(inv.total_units, 0) % p.units_per_box)
                ELSE -((ABS(COALESCE(inv.total_units, 0))) % p.units_per_box)
            END::int AS pieces_in_stock,
            COALESCE(lp.price_per_box, inv.avg_cost_per_piece * p.units_per_box, 0) AS buying_price_box,
            COALESCE(inv.avg_cost_per_piece, lp.price_per_piece, 0)                  AS buying_price_piece,
            COALESCE(p.selling_price_box, 0) AS selling_price_box,
            COALESCE(p.selling_price_piece, 0) AS selling_price_piece,
            COALESCE(inv.manufacture_date, lp.manufacture_date) AS manufacture_date,
            COALESCE(inv.earliest_expire_date, lp.expire_date) AS expire_date,
            s.name AS supplier_name,
            lp.purchase_date AS last_inbound_date,
            COALESCE(lp.created_at, inv.updated_at, NOW()) AS last_inbound_time,
            COALESCE(ROUND(inv.total_units * inv.avg_cost_per_piece, 2), 0.00) AS total_stock_value,
            p.image_url AS image_url,
            p.image_urls AS image_urls,
            inv.image_url AS inventory_image_url,
            inv.image_urls AS inventory_image_urls,
            COALESCE(inv.version, 0)::int AS inventory_version
        FROM grocery.grocery_products p
        LEFT JOIN grocery.grocery_categories c ON p.category_id = c.id
        LEFT JOIN grocery.grocery_inventory inv ON inv.product_id = p.id AND inv.branch_id = :branch_id
        LEFT JOIN latest_purchase lp ON p.id = lp.product_id AND lp.branch_id = :branch_id
        LEFT JOIN grocery.grocery_suppliers s ON lp.supplier_id = s.id
        WHERE COALESCE(p.is_active, TRUE) = TRUE
        ORDER BY p.id;
    """)
    rows = db.execute(sql, {"branch_id": branch_id}).fetchall()
    return [
        schemas.InventoryItemOut(
            product_id=r.product_id,
            stock_code=r.stock_code,
            product_name=r.product_name,
            category_name=r.category_name,
            pieces_per_box=r.pieces_per_box,
            unit_mode=_resolve_unit_mode(r.unit_mode, r.pieces_per_box),
            boxes_in_stock=r.boxes_in_stock,
            pieces_in_stock=r.pieces_in_stock,
            buying_price_box=Decimal(str(r.buying_price_box)),
            buying_price_piece=Decimal(str(r.buying_price_piece)),
            selling_price_box=Decimal(str(r.selling_price_box)),
            selling_price_piece=Decimal(str(r.selling_price_piece)),
            manufacture_date=r.manufacture_date,
            expire_date=r.expire_date,
            supplier_name=r.supplier_name,
            last_inbound_date=r.last_inbound_date,
            last_inbound_time=r.last_inbound_time,
            total_stock_value=Decimal(str(r.total_stock_value)),
            image_url=r.image_url,
            image_urls=_normalize_image_urls(r.image_urls),
            inventory_image_url=r.inventory_image_url,
            inventory_image_urls=_normalize_image_urls(r.inventory_image_urls),
            inventory_version=int(r.inventory_version or 0),
        )
        for r in rows
    ]


def _compute_earliest_expiry(db: Session, branch_id: str, product_id: int) -> Optional[date]:
    return (
        db.query(func.min(models.GroceryPurchase.expire_date))
        .filter(
            models.GroceryPurchase.branch_id == branch_id,
            models.GroceryPurchase.product_id == product_id,
            models.GroceryPurchase.expire_date.isnot(None),
        )
        .scalar()
    )


def _get_or_init_inventory(
    db: Session,
    branch_id: str,
    product_id: int,
    for_update: bool = True,
) -> models.GroceryInventory:
    is_pg = bool(db.bind and db.bind.dialect.name == "postgresql")
    if is_pg and for_update:
        _lock_grocery_inventory_rows(db, branch_id, [product_id])
    q = db.query(models.GroceryInventory).filter(
        models.GroceryInventory.branch_id == branch_id,
        models.GroceryInventory.product_id == product_id,
    )
    if is_pg and for_update:
        q = q.with_for_update()
    inv = q.first()
    if inv:
        return inv
    if is_pg:
        db.execute(
            text("""
                INSERT INTO grocery.grocery_inventory (branch_id, product_id, total_units, avg_cost_per_piece, version)
                VALUES (:branch_id, :product_id, 0, 0.0000, 0)
                ON CONFLICT (branch_id, product_id) DO NOTHING;
            """),
            {"branch_id": branch_id, "product_id": product_id},
        )
        q2 = db.query(models.GroceryInventory).filter(
            models.GroceryInventory.branch_id == branch_id,
            models.GroceryInventory.product_id == product_id,
        )
        if for_update:
            q2 = q2.with_for_update()
        return q2.one()
    inv = models.GroceryInventory(
        branch_id=branch_id,
        product_id=product_id,
        total_units=0,
        avg_cost_per_piece=Decimal("0.0000"),
        version=0,
    )
    db.add(inv)
    db.flush()
    return inv


@router.put("/inventory/dates")
def update_grocery_inventory_dates(
    req: schemas.InventoryDatesUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_grocery),
):
    """Set or clear manual MFG and earliest EXP dates on inventory without creating a stock adjustment."""
    require_grocery_branch(req.branch_id, current_user)
    if db.query(GroceryProduct.id).filter(GroceryProduct.id == req.product_id).first() is None:
        raise HTTPException(status_code=404, detail="Product not found")
    inv = _get_or_init_inventory(db, req.branch_id, req.product_id)

    inv.manufacture_date = req.manufacture_date
    inv.earliest_expire_date = req.expire_date
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(status_code=400, detail="Invalid branch or product reference for inventory dates.") from exc
    return {
        "success": True,
        "product_id": req.product_id,
        "manufacture_date": inv.manufacture_date,
        "expire_date": inv.earliest_expire_date,
    }


@router.post("/inventory/adjust")
def adjust_grocery_inventory(
    req: schemas.InventoryAdjustRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_grocery),
    idempotency_key: IdempotencyKeyHeader = None,
):
    """Adjust physical stock level and record an immutable ADJUSTMENT movement."""
    require_grocery_branch(req.branch_id, current_user)
    if current_user.role not in (UserRole.ADMIN, UserRole.DEVELOPMENT):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only Admin accounts can edit stock directly. Please use Stock In to add stock.",
        )

    def _exec():
        if db.query(GroceryProduct.id).filter(GroceryProduct.id == req.product_id).first() is None:
            raise HTTPException(status_code=404, detail="Product not found")
        inv = _get_or_init_inventory(db, req.branch_id, req.product_id)

        current_version = int(inv.version or 0)
        if req.expected_version is None:
            if get_settings().grocery_require_client_version:
                raise HTTPException(
                    status_code=428,
                    detail={
                        "code": "VERSION_REQUIRED",
                        "message": "Please update or refresh the app before adjusting stock.",
                        "current_version": current_version,
                    },
                )
            logger.warning("Legacy grocery inventory/adjust without expected_version (product_id=%s)", req.product_id)
        elif current_version != req.expected_version:
            mov_q = db.query(models.GroceryStockMovement).filter(
                models.GroceryStockMovement.branch_id == req.branch_id,
                models.GroceryStockMovement.product_id == req.product_id,
            )
            if req.count_started_at is not None:
                started_naive = (
                    req.count_started_at.astimezone(timezone.utc)
                    if req.count_started_at.tzinfo
                    else req.count_started_at.replace(tzinfo=timezone.utc)
                )
                mov_q = mov_q.filter(models.GroceryStockMovement.created_at >= started_naive)
            recent_rows = (
                mov_q.order_by(models.GroceryStockMovement.id.desc()).limit(10).all()
            )
            recent_movements = [
                {
                    "id": m.id,
                    "ref_type": m.ref_type,
                    "ref_id": m.ref_id,
                    "qty_change": m.qty_change,
                    "balance_after": m.balance_after,
                    "reason": m.reason,
                    "created_at": _iso(m.created_at),
                }
                for m in recent_rows
            ]
            raise HTTPException(
                status_code=409,
                detail={
                    "code": "STOCK_CHANGED",
                    "message": "Stock changed during your count. Review the recent changes and recount before saving.",
                    "current_version": current_version,
                    "current_units": inv.total_units,
                    "recent_movements": recent_movements,
                },
            )

        old_units = inv.total_units
        target_units = req.adjusted_units
        qty_change = target_units - old_units

        inv.total_units = target_units
        if req.cost_per_piece is not None:
            inv.avg_cost_per_piece = req.cost_per_piece.quantize(Decimal("0.0001"))

        # Record immutable stock movement and bump version when physical stock quantity actually changed
        if qty_change != 0:
            inv.version = current_version + 1
            movement = models.GroceryStockMovement(
                branch_id=req.branch_id,
                product_id=req.product_id,
                ref_type="ADJUSTMENT",
                ref_id=0,
                qty_change=qty_change,
                balance_after=target_units,
                created_by=current_user.id,
                reason=req.reason,
            )
            db.add(movement)
        db.flush()
        return {
            "status": "success",
            "product_id": req.product_id,
            "old_units": old_units,
            "new_units": target_units,
            "qty_change": qty_change,
            "new_version": int(inv.version or 0),
            "reason": req.reason,
        }

    try:
        return run_idempotent(
            db,
            branch_id=req.branch_id,
            user_id=str(current_user.id),
            endpoint="POST /api/grocery/inventory/adjust",
            idempotency_key=idempotency_key,
            payload=req,
            fn=_exec,
        )
    except HTTPException:
        db.rollback()
        raise
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(status_code=400, detail="Invalid branch or product reference adjusting inventory.") from exc


@router.get("/products/{product_id}/batches")
def get_product_batches(
    product_id: int,
    branch_id: str = Query(DEFAULT_GROCERY_BRANCH_ID),
    limit: int = Query(200, ge=1, le=1000),
    db: Session = Depends(get_db),
    current_user: User = Depends(require_grocery),
):
    """Get purchase batches for a product with manufacturing and expiration details."""
    require_grocery_branch(branch_id, current_user)
    rows = (
        db.query(models.GroceryPurchase, models.GrocerySupplier.name)
        .outerjoin(
            models.GrocerySupplier,
            models.GrocerySupplier.id == models.GroceryPurchase.supplier_id,
        )
        .filter(
            models.GroceryPurchase.product_id == product_id,
            models.GroceryPurchase.branch_id == branch_id,
        )
        .order_by(models.GroceryPurchase.purchase_date.desc(), models.GroceryPurchase.id.desc())
        .limit(limit)
        .all()
    )
    return [
        {
            "id": p.id,
            "purchase_date": p.purchase_date,
            "supplier_name": supp_name or "Unknown",
            "boxes_qty": p.boxes_qty,
            "pieces_qty": p.pieces_qty,
            "units_per_box": p.units_per_box_snapshot,
            "total_units": (p.boxes_qty * p.units_per_box_snapshot) + p.pieces_qty,
            "manufacture_date": p.manufacture_date,
            "expire_date": p.expire_date,
            "image_url": p.image_url,
            "created_at": p.created_at,
        }
        for p, supp_name in rows
    ]


@router.patch("/purchases/{purchase_id}/batch-dates")
def update_purchase_batch_dates(
    purchase_id: int,
    req: schemas.BatchDatesUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_grocery),
):
    """Update or backfill manufacture and expiration dates on a purchase batch."""
    _lock_headers_for_line_ids(db, "purchase", [purchase_id], current_user)
    purchase = db.query(models.GroceryPurchase).filter(models.GroceryPurchase.id == purchase_id).populate_existing().first()
    if not purchase:
        raise HTTPException(status_code=404, detail="Purchase batch not found")
    require_grocery_branch(purchase.branch_id, current_user)
    _require_unambiguous_legacy_order(db, purchase)

    purchase.manufacture_date = req.manufacture_date
    purchase.expire_date = req.expire_date
    db.flush()

    earliest = _compute_earliest_expiry(db, purchase.branch_id, purchase.product_id)
    inv = (
        db.query(models.GroceryInventory)
        .filter(
            models.GroceryInventory.branch_id == purchase.branch_id,
            models.GroceryInventory.product_id == purchase.product_id,
        )
        .first()
    )
    if inv:
        inv.earliest_expire_date = earliest

    _touch_order_header(db, purchase, current_user)
    db.commit()
    return {
        "status": "ok",
        "purchase_id": purchase.id,
        "manufacture_date": purchase.manufacture_date,
        "expire_date": purchase.expire_date,
        "earliest_expire_date": earliest,
    }


@router.get("/overview", response_model=schemas.OverviewStatsOut)
def get_grocery_overview(
    branch_id: str = Query(DEFAULT_GROCERY_BRANCH_ID),
    target_date: Optional[date] = Query(None),
    db: Session = Depends(get_db),
    current_user: User = Depends(require_grocery),
):
    """Summary metrics for the grocery branch."""
    require_grocery_branch(branch_id, current_user)
    effective_date = target_date or date.today()
    is_pg = bool(db.bind and db.bind.dialect.name == "postgresql")
    if not is_pg:
        products = db.query(GroceryProduct).filter(GroceryProduct.is_active == True).all()  # noqa: E712
        inv_map = {
            inv.product_id: inv
            for inv in db.query(GroceryInventory).filter(GroceryInventory.branch_id == branch_id).all()
        }
        total_stock_value = Decimal("0.00")
        total_boxes = 0
        total_pieces = 0
        for p in products:
            inv = inv_map.get(p.id)
            if not inv:
                continue
            u = max(1, p.units_per_box or 1)
            total_u = inv.total_units or 0
            pos_u = max(0, total_u)
            if pos_u > 0:
                total_stock_value += (Decimal(str(pos_u)) * (inv.avg_cost_per_piece or Decimal("0.0000"))).quantize(Decimal("0.01"))
                b_cnt, p_cnt = _split_box_piece(pos_u, u, getattr(p, "unit_mode", None))
                total_boxes += b_cnt
                total_pieces += p_cnt
        total_debt = sum(
            (Decimal(str(s.debt_amount or 0)) for s in db.query(GrocerySale).filter(GrocerySale.branch_id == branch_id, GrocerySale.debt_amount > 0).all()),
            Decimal("0.00"),
        )
        gross_profit_today = Decimal("0.00")
        for s in db.query(GrocerySale).filter(GrocerySale.branch_id == branch_id, GrocerySale.sale_date == effective_date).all():
            line_rev = max(Decimal("0.00"), Decimal(str(s.total_amount or 0)))
            units_sold = s.deducted_units if s.deducted_units is not None else (
                (s.boxes_sold * max(1, s.units_per_box_snapshot or 1)) + s.pieces_sold
            )
            raw_cogs = (
                Decimal(str(s.cost_amount))
                if s.cost_amount is not None
                else (Decimal(str(units_sold)) * Decimal(str(s.cost_per_piece_snapshot or 0))).quantize(Decimal("0.01"))
            )
            line_cogs = max(Decimal("0.00"), raw_cogs)
            gross_profit_today += (line_rev - line_cogs).quantize(Decimal("0.01"))
        total_expenses_today = sum(
            (Decimal(str(c.amount or 0)) for c in db.query(GroceryGeneralCost).filter(GroceryGeneralCost.branch_id == branch_id, GroceryGeneralCost.cost_date == effective_date).all()),
            Decimal("0.00"),
        )
        return schemas.OverviewStatsOut(
            total_products=len(products),
            total_stock_value=total_stock_value,
            total_boxes=total_boxes,
            total_pieces=total_pieces,
            total_debt=total_debt,
            gross_profit_today=gross_profit_today,
            total_expenses_today=total_expenses_today,
            total_profit_today=gross_profit_today - total_expenses_today,
        )

    sql = text("""
        SELECT 
            COUNT(DISTINCT p.id) as total_products,
            COALESCE(SUM(ROUND(GREATEST(0, inv.total_units) * inv.avg_cost_per_piece, 2)), 0) as total_stock_value,
            COALESCE(SUM(
                CASE
                    WHEN p.unit_mode = 'BOX' THEN GREATEST(0, inv.total_units)
                    WHEN p.unit_mode = 'PIECE' OR p.units_per_box <= 1 THEN 0
                    ELSE (GREATEST(0, inv.total_units) / p.units_per_box)
                END
            ), 0)::int as total_boxes,
            COALESCE(SUM(
                CASE
                    WHEN p.unit_mode = 'BOX' THEN 0
                    WHEN p.unit_mode = 'PIECE' OR p.units_per_box <= 1 THEN GREATEST(0, inv.total_units)
                    ELSE (GREATEST(0, inv.total_units) % p.units_per_box)
                END
            ), 0)::int as total_pieces
        FROM grocery.grocery_products p
        LEFT JOIN grocery.grocery_inventory inv ON inv.product_id = p.id AND inv.branch_id = :branch_id
        WHERE COALESCE(p.is_active, TRUE) = TRUE;
    """)
    stock_stat = db.execute(sql, {"branch_id": branch_id}).fetchone()

    debt_sql = text("""
        SELECT COALESCE(SUM(debt_amount), 0) as total_debt
        FROM grocery.grocery_sales
        WHERE branch_id = :branch_id AND debt_amount > 0;
    """)
    debt_stat = db.execute(debt_sql, {"branch_id": branch_id}).fetchone()

    profit_today_sql = text("""
        SELECT COALESCE(SUM(
            GREATEST(0, total_amount) -
            GREATEST(0, COALESCE(cost_amount, ((boxes_sold * units_per_box_snapshot) + pieces_sold) * COALESCE(cost_per_piece_snapshot, 0)))
        ), 0) as gross_profit_today
        FROM grocery.grocery_sales
        WHERE branch_id = :branch_id AND sale_date = :target_date;
    """)
    profit_stat = db.execute(profit_today_sql, {"branch_id": branch_id, "target_date": effective_date}).fetchone()

    exp_today_sql = text("""
        SELECT COALESCE(SUM(amount), 0) as total_expenses_today
        FROM grocery.grocery_general_costs
        WHERE branch_id = :branch_id AND cost_date = :target_date;
    """)
    exp_stat = db.execute(exp_today_sql, {"branch_id": branch_id, "target_date": effective_date}).fetchone()

    gross_profit_val = Decimal(str(profit_stat.gross_profit_today))
    total_exp_val = Decimal(str(exp_stat.total_expenses_today))

    return schemas.OverviewStatsOut(
        total_products=stock_stat.total_products,
        total_stock_value=Decimal(str(stock_stat.total_stock_value)),
        total_boxes=stock_stat.total_boxes,
        total_pieces=stock_stat.total_pieces,
        total_debt=Decimal(str(debt_stat.total_debt)),
        gross_profit_today=gross_profit_val,
        total_expenses_today=total_exp_val,
        total_profit_today=gross_profit_val - total_exp_val,
    )


@router.get("/dashboard-summary", response_model=schemas.DashboardSummaryOut)
def get_grocery_dashboard_summary(
    branch_id: str = Query(DEFAULT_GROCERY_BRANCH_ID),
    target_date: Optional[date] = Query(None),
    db: Session = Depends(get_db),
    current_user: User = Depends(require_grocery),
):
    """Authoritative date-filtered dashboard KPIs, Top 5 selling, and Money Check data."""
    require_grocery_branch(branch_id, current_user)
    effective_date = target_date or date.today()

    sales = (
        db.query(GrocerySale)
        .filter(GrocerySale.branch_id == branch_id, GrocerySale.sale_date == effective_date)
        .order_by(GrocerySale.id.asc())
        .all()
    )
    purchases = (
        db.query(GroceryPurchase)
        .filter(GroceryPurchase.branch_id == branch_id, GroceryPurchase.purchase_date == effective_date)
        .all()
    )
    sold_product_ids = list({s.product_id for s in sales})
    product_names = (
        dict(
            db.query(GroceryProduct.id, GroceryProduct.name)
            .filter(GroceryProduct.id.in_(sold_product_ids))
            .all()
        )
        if sold_product_ids
        else {}
    )

    total_sales_revenue = Decimal("0.00")
    total_paid_sales = Decimal("0.00")
    total_cogs = Decimal("0.00")
    gross_profit = Decimal("0.00")
    total_boxes_sold = 0
    total_pieces_sold = 0
    order_keys: set[str] = set()
    top_map: dict[int, dict] = {}
    cash_voucher_map: dict[str, dict] = {}

    for s in sales:
        line_rev = max(Decimal("0.00"), Decimal(str(s.total_amount or 0)))
        line_paid = max(Decimal("0.00"), Decimal(str(s.paid_amount or 0)))
        units_sold = s.deducted_units if s.deducted_units is not None else (
            (s.boxes_sold * max(1, s.units_per_box_snapshot or 1)) + s.pieces_sold
        )
        raw_cogs = (
            Decimal(str(s.cost_amount))
            if s.cost_amount is not None
            else (Decimal(str(units_sold)) * Decimal(str(s.cost_per_piece_snapshot or 0))).quantize(Decimal("0.01"))
        )
        line_cogs = max(Decimal("0.00"), raw_cogs)
        line_profit = (line_rev - line_cogs).quantize(Decimal("0.01"))

        total_sales_revenue += line_rev
        total_paid_sales += line_paid
        total_cogs += line_cogs
        gross_profit += line_profit
        total_boxes_sold += int(s.boxes_sold or 0)
        total_pieces_sold += int(s.pieces_sold or 0)

        order_key = s.sale_order_no or f"single-{s.id}"
        order_keys.add(order_key)

        prod_entry = top_map.setdefault(
            s.product_id,
            {
                "product_id": s.product_id,
                "product_name": product_names.get(s.product_id, f"Product #{s.product_id}"),
                "boxes_sold": 0,
                "pieces_sold": 0,
                "revenue": Decimal("0.00"),
                "profit": Decimal("0.00"),
            },
        )
        prod_entry["boxes_sold"] += int(s.boxes_sold or 0)
        prod_entry["pieces_sold"] += int(s.pieces_sold or 0)
        prod_entry["revenue"] += line_rev
        prod_entry["profit"] += line_profit

        pm = (s.payment_method or "Cash").strip()
        if pm.lower() == "cash":
            sale_no = s.sale_order_no or f"S{effective_date.strftime('%y%m%d')}-{s.id:04d}"
            voucher = cash_voucher_map.setdefault(
                sale_no,
                {
                    "sale_no": sale_no,
                    "paid_amount": Decimal("0.00"),
                    "total_amount": Decimal("0.00"),
                },
            )
            voucher["paid_amount"] += line_paid
            voucher["total_amount"] += line_rev

    total_purchases = Decimal("0.00")
    for p in purchases:
        if p.total_landed_cost is not None:
            total_purchases += Decimal(str(p.total_landed_cost))
        else:
            u_box = max(1, int(p.units_per_box_snapshot or 1))
            p_box = Decimal(str(p.price_per_box or 0))
            p_piece = Decimal(str(p.price_per_piece)) if p.price_per_piece is not None else (p_box / Decimal(str(u_box)))
            goods = (Decimal(str(p.boxes_qty or 0)) * p_box) + (Decimal(str(p.pieces_qty or 0)) * p_piece)
            total_purchases += (goods + Decimal(str(p.freight_total or 0))).quantize(Decimal("0.01"))

    preview_dict = _compute_daily_cash_and_expenses(db, branch_id, effective_date, prefetched_sales=sales)
    total_expenses = preview_dict["total_expenses"]
    net_profit = gross_profit - total_expenses

    daily_closing = (
        db.query(GroceryDailyClosing)
        .filter(
            GroceryDailyClosing.branch_id == branch_id,
            GroceryDailyClosing.closing_date == effective_date,
        )
        .first()
    )
    active_methods = [
        pm.name
        for pm in db.query(GroceryPaymentMethod)
        .filter(GroceryPaymentMethod.is_active == True)  # noqa: E712
        .order_by(GroceryPaymentMethod.id.asc())
        .all()
    ]

    top_selling = sorted(
        top_map.values(),
        key=lambda row: (row["revenue"], row["profit"]),
        reverse=True,
    )[:5]

    return schemas.DashboardSummaryOut(
        branch_id=branch_id,
        target_date=effective_date,
        total_sales_revenue=total_sales_revenue.quantize(Decimal("0.01")),
        total_paid_sales=total_paid_sales.quantize(Decimal("0.01")),
        total_cogs=total_cogs.quantize(Decimal("0.01")),
        gross_profit=gross_profit.quantize(Decimal("0.01")),
        total_expenses=total_expenses.quantize(Decimal("0.01")),
        net_profit=net_profit.quantize(Decimal("0.01")),
        total_purchases=total_purchases.quantize(Decimal("0.01")),
        bills_count=len(order_keys),
        total_boxes_sold=total_boxes_sold,
        total_pieces_sold=total_pieces_sold,
        top_selling=[schemas.DashboardTopProductOut(**row) for row in top_selling],
        cash_sales_vouchers=[schemas.DashboardCashVoucherOut(**v) for v in cash_voucher_map.values()],
        closing_preview=schemas.DailyClosingPreviewOut(**preview_dict),
        daily_closing=daily_closing,
        payment_methods=active_methods,
    )


@router.post("/purchases")
def create_grocery_purchase(
    payload: schemas.PurchaseCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_grocery),
):
    """Record inbound purchase with dual unit support and update inventory atomically."""
    require_grocery_branch(payload.branch_id, current_user)
    if payload.boxes_qty <= 0 and payload.pieces_qty <= 0:
        raise HTTPException(status_code=400, detail="Must specify at least 1 box or 1 piece to purchase")

    # Fetch product and validate supplier
    product = db.query(GroceryProduct).filter(GroceryProduct.id == payload.product_id).first()
    if not product:
        raise HTTPException(status_code=404, detail="Product not found")
    if product.is_active is False:
        raise HTTPException(status_code=400, detail=f"Product '{product.name}' is archived and cannot be purchased")
    _validate_unit_mode_quantities(product, payload.boxes_qty, payload.pieces_qty, "purchase")
    supplier = db.query(GrocerySupplier.id).filter(GrocerySupplier.id == payload.supplier_id).first()
    if not supplier:
        raise HTTPException(status_code=404, detail="Supplier not found")

    units_per_box = product.units_per_box
    # Execute inside transaction
    try:
        try:
            identity = reserve_order_identity(db, kind="purchase", branch_id=payload.branch_id,
                                              order_date=payload.purchase_date, created_by=current_user.id,
                                              proposed_order_no=payload.purchase_order_no, supplier_id=payload.supplier_id)
        except OrderNumberConflict as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        clean_order_no = identity.order_no
        is_pg = bool(db.bind and db.bind.dialect.name == "postgresql")
        clean_urls = _clean_image_urls(payload.image_urls)
        primary_img = _safe_image_url(payload.image_url) or (clean_urls[0] if clean_urls else None)
        if is_pg:
            is_arr_col = _is_pg_array_column(db, "grocery_purchases", "image_urls")
            image_urls_expr = ":image_urls" if is_arr_col else "CAST(:image_urls AS jsonb)"
            bound_image_urls = clean_urls if is_arr_col else json.dumps(clean_urls)
            # 1. Insert purchase record
            insert_sql = text(f"""
                INSERT INTO grocery.grocery_purchases (
                    branch_id, product_id, supplier_id, purchase_date, operator_name,
                    manufacture_date, expire_date,
                    units_per_box_snapshot,
                    boxes_qty, pieces_qty,
                    price_per_box, price_per_piece, freight_total,
                    purchase_order_no, order_id, image_url, image_urls
                ) VALUES (
                    :branch_id, :product_id, :supplier_id, :purchase_date, :operator_name,
                    :manufacture_date, :expire_date,
                    :units_per_box_snapshot,
                    :boxes_qty, :pieces_qty,
                    :price_per_box, :price_per_piece, :freight_total,
                    :purchase_order_no, :order_id, :image_url, {image_urls_expr}
                )
                RETURNING id, total_units_in, cost_per_piece, expire_date;
            """)
            res = db.execute(
                insert_sql,
                {
                    "branch_id": payload.branch_id,
                    "product_id": payload.product_id,
                    "supplier_id": payload.supplier_id,
                    "purchase_date": payload.purchase_date,
                    "operator_name": payload.operator_name or "Manager",
                    "manufacture_date": payload.manufacture_date,
                    "expire_date": payload.expire_date,
                    "units_per_box_snapshot": units_per_box,
                    "boxes_qty": payload.boxes_qty,
                    "pieces_qty": payload.pieces_qty,
                    "price_per_box": payload.price_per_box,
                    "price_per_piece": payload.price_per_piece,
                    "freight_total": payload.freight_total,
                    "purchase_order_no": clean_order_no,
                    "order_id": identity.id,
                    "image_url": primary_img,
                    "image_urls": bound_image_urls,
                },
            ).fetchone()

            new_purchase_id = res.id
            total_units_in = res.total_units_in
            cost_per_piece = res.cost_per_piece
            expire_date = res.expire_date

            # 2. Upsert inventory with moving-weighted average cost
            _lock_grocery_inventory_rows(db, payload.branch_id, [payload.product_id])
            upsert_inv_sql = text("""
                INSERT INTO grocery.grocery_inventory (branch_id, product_id, total_units, avg_cost_per_piece, earliest_expire_date, version, updated_at)
                VALUES (:branch_id, :product_id, :total_units, :avg_cost, :exp_date, 1, NOW())
                ON CONFLICT (branch_id, product_id) DO UPDATE SET
                    avg_cost_per_piece = CASE
                        WHEN grocery.grocery_inventory.total_units <= 0 THEN EXCLUDED.avg_cost_per_piece
                        WHEN (grocery.grocery_inventory.total_units + EXCLUDED.total_units) <= 0 THEN EXCLUDED.avg_cost_per_piece
                        ELSE ((grocery.grocery_inventory.total_units * grocery.grocery_inventory.avg_cost_per_piece) +
                              (EXCLUDED.total_units * EXCLUDED.avg_cost_per_piece)) /
                             (grocery.grocery_inventory.total_units + EXCLUDED.total_units)
                    END,
                    total_units = grocery.grocery_inventory.total_units + EXCLUDED.total_units,
                    version = grocery.grocery_inventory.version + 1,
                    earliest_expire_date = CASE 
                        WHEN EXCLUDED.earliest_expire_date IS NULL THEN grocery.grocery_inventory.earliest_expire_date
                        WHEN grocery.grocery_inventory.earliest_expire_date IS NULL THEN EXCLUDED.earliest_expire_date
                        ELSE LEAST(grocery.grocery_inventory.earliest_expire_date, EXCLUDED.earliest_expire_date)
                    END,
                    updated_at = NOW()
                RETURNING total_units;
            """)
            inv_res = db.execute(
                upsert_inv_sql,
                {
                    "branch_id": payload.branch_id,
                    "product_id": payload.product_id,
                    "total_units": total_units_in,
                    "avg_cost": cost_per_piece,
                    "exp_date": expire_date,
                },
            ).fetchone()

            balance_after = inv_res.total_units

            # 3. Insert stock movement
            move_sql = text("""
                INSERT INTO grocery.grocery_stock_movements (branch_id, product_id, ref_type, ref_id, qty_change, balance_after, created_by)
                VALUES (:branch_id, :product_id, 'PURCHASE', :ref_id, :qty_change, :balance_after, :created_by);
            """)
            db.execute(
                move_sql,
                {
                    "branch_id": payload.branch_id,
                    "product_id": payload.product_id,
                    "ref_id": new_purchase_id,
                    "qty_change": total_units_in,
                    "balance_after": balance_after,
                    "created_by": current_user.id,
                },
            )
        else:
            total_units_in = (payload.boxes_qty * units_per_box) + payload.pieces_qty
            effective_piece_price = (
                Decimal(str(payload.price_per_piece))
                if payload.price_per_piece is not None
                else (Decimal(str(payload.price_per_box)) / Decimal(str(max(1, units_per_box))))
            )
            line_goods = (
                (Decimal(str(payload.boxes_qty)) * Decimal(str(payload.price_per_box)))
                + (Decimal(str(payload.pieces_qty)) * effective_piece_price)
            ).quantize(Decimal("0.01"))
            line_landed = (line_goods + Decimal(str(payload.freight_total))).quantize(Decimal("0.01"))
            cost_per_piece = (
                (line_landed / Decimal(str(total_units_in))).quantize(Decimal("0.0001"))
                if total_units_in > 0
                else Decimal("0.0000")
            )

            purchase_kwargs: dict = dict(
                branch_id=payload.branch_id,
                product_id=payload.product_id,
                supplier_id=payload.supplier_id,
                purchase_date=payload.purchase_date,
                operator_name=payload.operator_name or "Manager",
                manufacture_date=payload.manufacture_date,
                expire_date=payload.expire_date,
                units_per_box_snapshot=units_per_box,
                boxes_qty=payload.boxes_qty,
                pieces_qty=payload.pieces_qty,
                price_per_box=payload.price_per_box,
                price_per_piece=payload.price_per_piece,
                freight_total=payload.freight_total,
                purchase_order_no=clean_order_no,
                order_id=identity.id,
                image_url=primary_img,
                image_urls=clean_urls,
            )
            if not _is_postgresql(db):
                purchase_kwargs.update(
                    total_units_in=total_units_in,
                    goods_amount=line_goods,
                    total_landed_cost=line_landed,
                    cost_per_piece=cost_per_piece,
                )
            purchase = GroceryPurchase(**purchase_kwargs)
            db.add(purchase)
            db.flush()
            new_purchase_id = purchase.id

            inv = db.query(GroceryInventory).filter(
                GroceryInventory.branch_id == payload.branch_id,
                GroceryInventory.product_id == payload.product_id,
            ).first()
            if not inv:
                inv = GroceryInventory(
                    branch_id=payload.branch_id,
                    product_id=payload.product_id,
                    total_units=total_units_in,
                    avg_cost_per_piece=cost_per_piece,
                    earliest_expire_date=payload.expire_date,
                    version=1,
                )
                db.add(inv)
            else:
                old_tot = inv.total_units
                new_tot = old_tot + total_units_in
                if old_tot <= 0 or new_tot <= 0:
                    inv.avg_cost_per_piece = cost_per_piece
                else:
                    inv.avg_cost_per_piece = ((Decimal(str(old_tot)) * inv.avg_cost_per_piece) + (Decimal(str(total_units_in)) * cost_per_piece)) / Decimal(str(new_tot))
                inv.total_units = new_tot
                inv.version = int(inv.version or 0) + 1
                if payload.expire_date:
                    if not inv.earliest_expire_date or payload.expire_date < inv.earliest_expire_date:
                        inv.earliest_expire_date = payload.expire_date
            db.flush()
            balance_after = inv.total_units

            move = GroceryStockMovement(
                branch_id=payload.branch_id,
                product_id=payload.product_id,
                ref_type="PURCHASE",
                ref_id=new_purchase_id,
                qty_change=total_units_in,
                balance_after=balance_after,
                created_by=current_user.id,
            )
            db.add(move)

        db.commit()
        return {
            "success": True,
            "purchase_id": new_purchase_id,
            "purchase_order_no": clean_order_no,
            "order_id": identity.id,
            "total_units_in": total_units_in,
            "cost_per_piece": float(cost_per_piece),
            "new_balance": balance_after,
        }
    except HTTPException:
        db.rollback()
        raise
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(status_code=400, detail="Invalid branch, product, or supplier reference.") from exc
    except Exception as exc:
        db.rollback()
        logger.exception("Database error during purchase: %s", exc)
        raise HTTPException(status_code=500, detail="Database error during purchase.") from exc


def _run_purchase_batch(
    db: Session,
    payload: schemas.PurchaseBatchCreate,
    purchase_order_no_override: str | None = None,
    order_id_override: int | None = None,
    created_by: str | None = None,
) -> dict:
    """Record multiple inbound purchases in the current DB transaction without committing."""
    if not payload.items:
        raise HTTPException(status_code=400, detail="Must provide at least one item to purchase")

    supplier = db.query(GrocerySupplier.id).filter(GrocerySupplier.id == payload.supplier_id).first()
    if not supplier:
        raise HTTPException(status_code=404, detail="Supplier not found")

    for item in payload.items:
        if item.boxes_qty <= 0 and item.pieces_qty <= 0:
            raise HTTPException(status_code=400, detail=f"Item for product {item.product_id} must have at least 1 box or piece")

    req_product_ids = sorted({item.product_id for item in payload.items})
    product_map = {
        p.id: p
        for p in db.query(GroceryProduct).filter(GroceryProduct.id.in_(req_product_ids)).all()
    }
    for pid in req_product_ids:
        if pid not in product_map:
            raise HTTPException(status_code=404, detail=f"Product {pid} not found")
        if product_map[pid].is_active is False and not purchase_order_no_override:
            raise HTTPException(status_code=400, detail=f"Product '{product_map[pid].name}' is archived and cannot be purchased")

    # Calculate item line amounts
    item_goods_amounts = []
    for item in payload.items:
        prod = product_map[item.product_id]
        _validate_unit_mode_quantities(prod, item.boxes_qty, item.pieces_qty, "purchase")
        u_box = max(1, int(prod.units_per_box or 1))
        eff_piece_price = (
            Decimal(str(item.price_per_piece))
            if item.price_per_piece is not None
            else (Decimal(str(item.price_per_box)) / Decimal(str(u_box)))
        )
        goods = (
            (Decimal(str(item.boxes_qty)) * Decimal(str(item.price_per_box)))
            + (Decimal(str(item.pieces_qty)) * eff_piece_price)
        ).quantize(Decimal("0.01"))
        item_goods_amounts.append(goods)

    # Prorate remaining freight only across items without an explicit freight_portion
    total_freight = Decimal(str(payload.freight_total or 0))
    explicit_sum = sum(
        (Decimal(str(it.freight_portion)) for it in payload.items if it.freight_portion is not None),
        Decimal("0.00"),
    )
    remaining_freight = max(Decimal("0.00"), total_freight - explicit_sum)
    unassigned_indices = [i for i, it in enumerate(payload.items) if it.freight_portion is None]
    freight_allocated = [Decimal("0.00")] * len(payload.items)
    for i, it in enumerate(payload.items):
        if it.freight_portion is not None:
            freight_allocated[i] = Decimal(str(it.freight_portion)).quantize(Decimal("0.01"))
    if unassigned_indices and remaining_freight > 0:
        unassigned_goods = sum((item_goods_amounts[i] for i in unassigned_indices), Decimal("0.00"))
        cum_freight = Decimal("0.00")
        if unassigned_goods > 0:
            for pos, idx in enumerate(unassigned_indices):
                if pos == len(unassigned_indices) - 1:
                    freight_allocated[idx] = remaining_freight - cum_freight
                else:
                    portion = (item_goods_amounts[idx] / unassigned_goods * remaining_freight).quantize(Decimal("0.01"))
                    cum_freight += portion
                    freight_allocated[idx] = portion
        else:
            n_unassigned = len(unassigned_indices)
            base_portion = (remaining_freight / Decimal(str(n_unassigned))).quantize(Decimal("0.01"))
            for pos, idx in enumerate(unassigned_indices):
                if pos == n_unassigned - 1:
                    freight_allocated[idx] = remaining_freight - cum_freight
                else:
                    cum_freight += base_portion
                    freight_allocated[idx] = base_portion

    is_pg = bool(db.bind and db.bind.dialect.name == "postgresql")
    is_arr_col = _is_pg_array_column(db, "grocery_purchases", "image_urls")
    image_urls_expr = "CAST(:image_urls AS jsonb)" if (is_pg and not is_arr_col) else ":image_urls"
    if purchase_order_no_override:
        purchase_order_no = purchase_order_no_override
        order_id = order_id_override
    else:
        try:
            identity = reserve_order_identity(db, kind="purchase", branch_id=payload.branch_id,
                                              order_date=payload.purchase_date, created_by=created_by,
                                              proposed_order_no=payload.purchase_order_no, supplier_id=payload.supplier_id)
        except OrderNumberConflict as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        purchase_order_no, order_id = identity.order_no, identity.id
    insert_sql = text(f"""
        INSERT INTO grocery.grocery_purchases (
            branch_id, product_id, supplier_id, purchase_date, operator_name,
            manufacture_date, expire_date,
            units_per_box_snapshot,
            boxes_qty, pieces_qty,
            price_per_box, price_per_piece, freight_total,
            purchase_order_no, order_id, image_url, image_urls
        ) VALUES (
            :branch_id, :product_id, :supplier_id, :purchase_date, :operator_name,
            :manufacture_date, :expire_date,
            :units_per_box_snapshot,
            :boxes_qty, :pieces_qty,
            :price_per_box, :price_per_piece, :freight_total,
            :purchase_order_no, :order_id, :image_url, {image_urls_expr}
        )
        RETURNING id, total_units_in, cost_per_piece, expire_date;
    """)

    upsert_inv_sql = text("""
        INSERT INTO grocery.grocery_inventory (branch_id, product_id, total_units, avg_cost_per_piece, earliest_expire_date, version, updated_at)
        VALUES (:branch_id, :product_id, :total_units, :avg_cost, :exp_date, 1, NOW())
        ON CONFLICT (branch_id, product_id) DO UPDATE SET
            avg_cost_per_piece = CASE
                WHEN grocery.grocery_inventory.total_units <= 0 THEN EXCLUDED.avg_cost_per_piece
                WHEN (grocery.grocery_inventory.total_units + EXCLUDED.total_units) <= 0 THEN EXCLUDED.avg_cost_per_piece
                ELSE ((grocery.grocery_inventory.total_units * grocery.grocery_inventory.avg_cost_per_piece) +
                      (EXCLUDED.total_units * EXCLUDED.avg_cost_per_piece)) /
                     (grocery.grocery_inventory.total_units + EXCLUDED.total_units)
            END,
            total_units = grocery.grocery_inventory.total_units + EXCLUDED.total_units,
            version = CASE
                WHEN EXCLUDED.total_units != 0 THEN grocery.grocery_inventory.version + 1
                ELSE grocery.grocery_inventory.version
            END,
            earliest_expire_date = CASE 
                WHEN EXCLUDED.earliest_expire_date IS NULL THEN grocery.grocery_inventory.earliest_expire_date
                WHEN grocery.grocery_inventory.earliest_expire_date IS NULL THEN EXCLUDED.earliest_expire_date
                ELSE LEAST(grocery.grocery_inventory.earliest_expire_date, EXCLUDED.earliest_expire_date)
            END,
            updated_at = NOW()
        RETURNING total_units;
    """)

    move_sql = text("""
        INSERT INTO grocery.grocery_stock_movements (branch_id, product_id, ref_type, ref_id, qty_change, balance_after, created_by)
        VALUES (:branch_id, :product_id, 'PURCHASE', :ref_id, :qty_change, :balance_after, :created_by);
    """)

    created_ids = []
    clean_urls = _clean_image_urls(payload.image_urls)
    primary_image_url = _safe_image_url(payload.image_url) or (clean_urls[0] if clean_urls else None)
    encoded_images = clean_urls if is_arr_col else json.dumps(clean_urls)
    inv_cache = (
        {}
        if is_pg
        else {
            inv.product_id: inv
            for inv in db.query(GroceryInventory)
            .filter(
                GroceryInventory.branch_id == payload.branch_id,
                GroceryInventory.product_id.in_(req_product_ids),
            )
            .all()
        }
    )

    try:
        _lock_grocery_inventory_rows(db, payload.branch_id, req_product_ids)

        for idx, item in enumerate(payload.items):
            prod = product_map[item.product_id]
            units_per_box = prod.units_per_box
            item_freight = item.freight_portion if item.freight_portion is not None else freight_allocated[idx]
            if item.selling_price_box is not None and prod.unit_mode != "PIECE":
                prod.selling_price_box = item.selling_price_box
            if item.selling_price_piece is not None and prod.unit_mode != "BOX":
                prod.selling_price_piece = item.selling_price_piece

            if is_pg:
                res = db.execute(
                    insert_sql,
                    {
                        "branch_id": payload.branch_id,
                        "product_id": item.product_id,
                        "supplier_id": payload.supplier_id,
                        "purchase_date": payload.purchase_date,
                        "operator_name": payload.operator_name or "Manager",
                        "manufacture_date": item.manufacture_date,
                        "expire_date": item.expire_date,
                        "units_per_box_snapshot": units_per_box,
                        "boxes_qty": item.boxes_qty,
                        "pieces_qty": item.pieces_qty,
                        "price_per_box": item.price_per_box,
                        "price_per_piece": item.price_per_piece,
                        "freight_total": item_freight,
                        "purchase_order_no": purchase_order_no,
                        "order_id": order_id,
                        "image_url": primary_image_url,
                        "image_urls": encoded_images,
                    },
                ).fetchone()

                new_purchase_id = res.id
                total_units_in = res.total_units_in
                cost_per_piece = res.cost_per_piece
                expire_date = res.expire_date
                created_ids.append(new_purchase_id)

                inv_res = db.execute(
                    upsert_inv_sql,
                    {
                        "branch_id": payload.branch_id,
                        "product_id": item.product_id,
                        "total_units": total_units_in,
                        "avg_cost": cost_per_piece,
                        "exp_date": expire_date,
                    },
                ).fetchone()

                balance_after = inv_res.total_units

                db.execute(
                    move_sql,
                    {
                        "branch_id": payload.branch_id,
                        "product_id": item.product_id,
                        "ref_id": new_purchase_id,
                        "qty_change": total_units_in,
                        "balance_after": balance_after,
                        "created_by": created_by,
                    },
                )
            else:
                total_units_in = (item.boxes_qty * units_per_box) + item.pieces_qty
                line_goods = item_goods_amounts[idx]
                line_landed = (line_goods + Decimal(str(item_freight))).quantize(Decimal("0.01"))
                cost_per_piece = (
                    (line_landed / Decimal(str(total_units_in))).quantize(Decimal("0.0001"))
                    if total_units_in > 0
                    else Decimal("0.0000")
                )

                purchase_kwargs: dict = dict(
                    branch_id=payload.branch_id,
                    product_id=item.product_id,
                    supplier_id=payload.supplier_id,
                    purchase_date=payload.purchase_date,
                    operator_name=payload.operator_name or "Manager",
                    manufacture_date=item.manufacture_date,
                    expire_date=item.expire_date,
                    units_per_box_snapshot=units_per_box,
                    boxes_qty=item.boxes_qty,
                    pieces_qty=item.pieces_qty,
                    price_per_box=item.price_per_box,
                    price_per_piece=item.price_per_piece,
                    freight_total=item_freight,
                    purchase_order_no=purchase_order_no,
                    order_id=order_id,
                    image_url=primary_image_url,
                    image_urls=clean_urls,
                )
                if not _is_postgresql(db):
                    purchase_kwargs.update(
                        total_units_in=total_units_in,
                        goods_amount=line_goods,
                        total_landed_cost=line_landed,
                        cost_per_piece=cost_per_piece,
                    )
                purchase = GroceryPurchase(**purchase_kwargs)
                db.add(purchase)
                db.flush()
                new_purchase_id = purchase.id
                created_ids.append(new_purchase_id)

                inv = inv_cache.get(item.product_id)
                if not inv:
                    inv = GroceryInventory(
                        branch_id=payload.branch_id,
                        product_id=item.product_id,
                        total_units=total_units_in,
                        avg_cost_per_piece=cost_per_piece,
                        earliest_expire_date=item.expire_date,
                        version=1,
                    )
                    db.add(inv)
                    inv_cache[item.product_id] = inv
                else:
                    old_tot = inv.total_units
                    new_tot = old_tot + total_units_in
                    if old_tot <= 0 or new_tot <= 0:
                        inv.avg_cost_per_piece = cost_per_piece
                    else:
                        inv.avg_cost_per_piece = (
                            ((Decimal(str(old_tot)) * inv.avg_cost_per_piece) + (Decimal(str(total_units_in)) * cost_per_piece))
                            / Decimal(str(new_tot))
                        ).quantize(Decimal("0.0001"))
                    inv.total_units = new_tot
                    inv.version = int(inv.version or 0) + 1
                    if item.expire_date:
                        if not inv.earliest_expire_date or item.expire_date < inv.earliest_expire_date:
                            inv.earliest_expire_date = item.expire_date
                db.flush()
                balance_after = inv.total_units

                move = GroceryStockMovement(
                    branch_id=payload.branch_id,
                    product_id=item.product_id,
                    ref_type="PURCHASE",
                    ref_id=new_purchase_id,
                    qty_change=total_units_in,
                    balance_after=balance_after,
                    created_by=created_by,
                )
                db.add(move)

        return {
            "success": True,
            "count": len(created_ids),
            "purchase_ids": created_ids,
            "purchase_order_no": purchase_order_no,
            "order_id": order_id,
        }
    except HTTPException:
        raise
    except IntegrityError as exc:
        raise HTTPException(status_code=400, detail="Invalid reference or duplicate purchase order.") from exc
    except Exception as exc:
        logger.exception("Database error during batch purchase: %s", exc)
        raise HTTPException(status_code=500, detail="Database error during batch purchase.") from exc


def _lock_headers_for_line_ids(db: Session, kind: str, ids: list[int], user: User, expected_versions: dict[str, int] | None = None) -> None:
    """Take branch-scoped header locks before locking any order or inventory rows."""
    model = GroceryPurchase if kind == "purchase" else GrocerySale
    refs = set(db.query(model.branch_id, model.order_id).filter(model.id.in_(ids)).distinct().all())
    if expected_versions:
        try:
            expected_ids = {int(key) for key in expected_versions}
        except ValueError as exc:
            raise HTTPException(status_code=400, detail="Invalid order version reference.") from exc
        header_model = GroceryPurchaseOrder if kind == "purchase" else GrocerySaleOrder
        expected_headers = db.query(header_model.branch_id, header_model.id).filter(header_model.id.in_(expected_ids)).all()
        if len(expected_headers) != len(expected_ids):
            raise HTTPException(status_code=409, detail="This record was not found. It may have been deleted.")
        if any(order_id is not None and order_id not in expected_ids for _, order_id in refs):
            raise HTTPException(status_code=409, detail="This record was changed. Please reopen it.")
        refs.update(expected_headers)
    for branch_id, _ in refs:
        require_grocery_branch(branch_id, user)
    for branch_id, order_id in sorted((branch_id, order_id) for branch_id, order_id in refs if order_id is not None):
        lock_order_for_write(db, kind=kind, branch_id=branch_id, order_id=order_id,
                             expected_version=(expected_versions or {}).get(str(order_id)))


def _lock_header_for_number(db: Session, kind: str, branch_id: str, number: str, expected_version: int | None) -> None:
    model = GroceryPurchaseOrder if kind == "purchase" else GrocerySaleOrder
    order_id = db.query(model.id).filter_by(branch_id=branch_id, order_no=number).scalar()
    if order_id is not None:
        lock_order_for_write(db, kind=kind, branch_id=branch_id, order_id=order_id, expected_version=expected_version)
    elif expected_version is not None:
        raise HTTPException(status_code=409, detail="This record was not found. It may have been deleted.")


def _require_unambiguous_legacy_order(db: Session, row: GroceryPurchase | GrocerySale) -> None:
    """Keep unidentifiable old records read-only until they have stable order IDs."""
    is_purchase = isinstance(row, GroceryPurchase)
    model = GroceryPurchase if is_purchase else GrocerySale
    if row.order_id is not None:
        header_model = GroceryPurchaseOrder if is_purchase else GrocerySaleOrder
        header = db.query(header_model).filter_by(id=row.order_id, branch_id=row.branch_id, status="active").first()
        if not header:
            raise HTTPException(status_code=409, detail="This record was not found. It may have been deleted.")
    column = model.purchase_order_no if is_purchase else model.sale_order_no
    number = row.purchase_order_no if is_purchase else row.sale_order_no
    if not number or not number.strip():
        raise HTTPException(status_code=409, detail="This older record has no order number and is read-only until its order identity is verified.")
    count = db.query(model.id).filter(model.branch_id == row.branch_id, column == number).count()
    if count != 1:
        raise HTTPException(status_code=409, detail="This multi-product order is temporarily read-only until its order identity is verified.")


def _require_complete_order_rows(db: Session, rows: list[GroceryPurchase] | list[GrocerySale]) -> None:
    """Reject partial or unlinked multi-line order mutations from any client."""
    grouped: dict[tuple[type, str, int], set[int]] = {}
    for row in rows:
        if row.order_id is None:
            _require_unambiguous_legacy_order(db, row)
            continue
        grouped.setdefault((type(row), row.branch_id, row.order_id), set()).add(row.id)
    for (model, branch_id, order_id), selected_ids in grouped.items():
        header_model = GroceryPurchaseOrder if model is GroceryPurchase else GrocerySaleOrder
        header = db.query(header_model).filter_by(id=order_id, branch_id=branch_id).first()
        if not header or header.status != "active":
            raise HTTPException(status_code=409, detail="This record was not found. It may have been deleted.")
        all_ids = {item[0] for item in db.query(model.id).filter_by(branch_id=branch_id, order_id=order_id).all()}
        if selected_ids != all_ids:
            raise HTTPException(status_code=409, detail="Please reopen this record to see all its items.")


def _touch_order_header(db: Session, row: GroceryPurchase | GrocerySale, user: User, new_date: date | None = None) -> None:
    if row.order_id is None:
        return
    header_model = GroceryPurchaseOrder if isinstance(row, GroceryPurchase) else GrocerySaleOrder
    header = db.query(header_model).filter_by(id=row.order_id, branch_id=row.branch_id).first()
    if header:
        header.version += 1
        header.updated_by = user.id
        header.updated_at = datetime.now(timezone.utc)
        if new_date is not None:
            header.order_date = new_date
        if isinstance(row, GroceryPurchase):
            header.supplier_id = row.supplier_id
        else:
            header.customer_name = row.customer_name
            header.payment_method = row.payment_method


def _mark_removed_order_headers(db: Session, rows: list[GroceryPurchase] | list[GrocerySale], user: User) -> None:
    """Retain an identity after its last line is removed by the legacy delete route."""
    keys = {(type(row), row.branch_id, row.order_id) for row in rows if row.order_id is not None}
    db.flush()
    for model, branch_id, order_id in keys:
        if db.query(model.id).filter_by(branch_id=branch_id, order_id=order_id).first():
            continue
        header_model = GroceryPurchaseOrder if model is GroceryPurchase else GrocerySaleOrder
        header = db.query(header_model).filter_by(id=order_id, branch_id=branch_id).first()
        if header:
            header.status = "voided"
            header.version += 1
            header.updated_by = user.id
            header.updated_at = datetime.now(timezone.utc)


def _archive_voided_orders(db: Session, rows: list[GroceryPurchase] | list[GrocerySale], user: User, reason: str | None) -> None:
    """Save complete immutable line snapshots in the same transaction as reversal."""
    groups: dict[tuple[str, int | None, int | None], list] = {}
    product_names = dict(db.query(GroceryProduct.id, GroceryProduct.name).filter(GroceryProduct.id.in_({row.product_id for row in rows})).all()) if rows else {}
    for row in rows:
        groups.setdefault((row.branch_id, row.order_id, row.id if row.order_id is None else None), []).append(row)
    for (branch_id, order_id, _), lines in groups.items():
        first = lines[0]
        kind = "purchase" if isinstance(first, GroceryPurchase) else "sale"
        snapshots = []
        for row in lines:
            snapshot = {}
            for column in inspect(type(row)).columns:
                value = getattr(row, column.key)
                if isinstance(value, (date, datetime)):
                    value = value.isoformat()
                elif isinstance(value, Decimal):
                    value = str(value)
                snapshot[column.key] = value
            snapshot["product_name_at_void"] = product_names.get(row.product_id)
            snapshots.append(snapshot)
        db.add(GroceryVoidedOrder(
            branch_id=branch_id, kind=kind, order_id=order_id,
            order_no=first.purchase_order_no if kind == "purchase" else first.sale_order_no,
            reason=(reason or "Legacy client did not provide a reason").strip() or "Legacy client did not provide a reason",
            voided_by=user.id, lines=snapshots,
        ))


def _reverse_purchase_rows(
    db: Session, purchases: list[GroceryPurchase], current_user: User | None = None
) -> tuple[list[int], int]:
    deleted: list[int] = []
    total_units_reversed = 0
    if not purchases:
        return deleted, total_units_reversed
    for purchase in purchases:
        if current_user is not None:
            require_grocery_branch(purchase.branch_id, current_user)
    _require_complete_order_rows(db, purchases)

    is_pg = bool(db.bind and db.bind.dialect.name == "postgresql")
    keys = sorted({(p.branch_id, p.product_id) for p in purchases})
    if is_pg:
        for b_id in sorted({k[0] for k in keys}):
            _lock_grocery_inventory_rows(db, b_id, [pid for br, pid in keys if br == b_id])
    inv_map: dict[tuple[str, int], GroceryInventory] = {}
    if len(keys) == 1:
        b_id, p_id = keys[0]
        q = db.query(GroceryInventory).filter(
            GroceryInventory.branch_id == b_id,
            GroceryInventory.product_id == p_id,
        )
        if is_pg:
            q = q.with_for_update()
        inv_obj = q.first()
        if inv_obj:
            inv_map[(b_id, p_id)] = inv_obj
    else:
        branch_ids = sorted({k[0] for k in keys})
        product_ids = sorted({k[1] for k in keys})
        q = db.query(GroceryInventory).filter(
            GroceryInventory.branch_id.in_(branch_ids),
            GroceryInventory.product_id.in_(product_ids),
        ).order_by(GroceryInventory.branch_id, GroceryInventory.product_id)
        if is_pg:
            q = q.with_for_update()
        for inv_obj in q.all():
            inv_map[(inv_obj.branch_id, inv_obj.product_id)] = inv_obj

    touched_expiry_keys: set[tuple[str, int]] = set()
    for purchase in purchases:
        u_per_box = purchase.units_per_box_snapshot or 1
        units_to_reverse = (purchase.boxes_qty * u_per_box) + purchase.pieces_qty
        total_units_reversed += units_to_reverse

        inv = inv_map.get((purchase.branch_id, purchase.product_id))
        balance_after = 0
        if inv:
            old_units = inv.total_units or 0
            old_avg = Decimal(str(inv.avg_cost_per_piece or 0))
            new_units = old_units - units_to_reverse
            # Preserve the last known avg_cost_per_piece when stock drops to <= 0 so
            # subsequent negative-stock sales don't record 0.0000 cost and 100% profit.
            if new_units > 0 and old_units > 0 and purchase.cost_per_piece is not None:
                remaining_val = (Decimal(str(old_units)) * old_avg) - (
                    Decimal(str(units_to_reverse)) * Decimal(str(purchase.cost_per_piece))
                )
                inv.avg_cost_per_piece = (
                    (max(Decimal("0.0000"), remaining_val) / Decimal(str(new_units))).quantize(Decimal("0.0001"))
                )
            inv.total_units = new_units
            if units_to_reverse != 0:
                inv.version = int(inv.version or 0) + 1
            balance_after = inv.total_units
            if purchase.expire_date is not None:
                touched_expiry_keys.add((purchase.branch_id, purchase.product_id))

        move = GroceryStockMovement(
            branch_id=purchase.branch_id,
            product_id=purchase.product_id,
            ref_type="PURCHASE_CANCEL",
            ref_id=purchase.id,
            qty_change=-units_to_reverse,
            balance_after=balance_after,
            created_by=current_user.id if current_user is not None else None,
            reason="Purchase voided",
        )
        db.add(move)
        db.delete(purchase)
        deleted.append(purchase.id)

    if touched_expiry_keys:
        db.flush()
        for b_id, p_id in touched_expiry_keys:
            inv = inv_map.get((b_id, p_id))
            if inv:
                inv.earliest_expire_date = _compute_earliest_expiry(db, b_id, p_id)

    return deleted, total_units_reversed


@router.post("/purchases/batch")
def create_grocery_purchase_batch(
    payload: schemas.PurchaseBatchCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_grocery),
    idempotency_key: IdempotencyKeyHeader = None,
):
    """Record multiple inbound purchases atomically in a single transaction with freight proration."""
    require_grocery_branch(payload.branch_id, current_user)
    try:
        return run_idempotent(
            db,
            branch_id=payload.branch_id,
            user_id=str(current_user.id),
            endpoint="POST /api/grocery/purchases/batch",
            idempotency_key=idempotency_key,
            payload=payload,
            fn=lambda: _run_purchase_batch(db, payload, created_by=current_user.id),
        )
    except HTTPException:
        db.rollback()
        raise
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(status_code=400, detail="Invalid reference or duplicate purchase order.") from exc
    except Exception as exc:
        db.rollback()
        logger.exception("Database error during batch purchase: %s", exc)
        raise HTTPException(status_code=500, detail="Database error during batch purchase.") from exc


@router.put("/purchases/batch/{purchase_order_no}")
def replace_grocery_purchase_batch(
    purchase_order_no: str,
    payload: schemas.PurchaseBatchCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_grocery),
    idempotency_key: IdempotencyKeyHeader = None,
):
    """Atomically replace all rows of an existing Stock In order in a single transaction."""
    require_grocery_branch(payload.branch_id, current_user)

    def _exec():
        _lock_header_for_number(db, "purchase", payload.branch_id, purchase_order_no, payload.expected_version)
        is_pg = bool(db.bind and db.bind.dialect.name == "postgresql")
        ex_q = db.query(GroceryPurchase).filter(
            GroceryPurchase.branch_id == payload.branch_id,
            GroceryPurchase.purchase_order_no == purchase_order_no,
        ).order_by(GroceryPurchase.id)
        if is_pg:
            ex_q = ex_q.with_for_update()
        existing = ex_q.all()
        if not existing:
            raise HTTPException(status_code=404, detail="Purchase order not found")
        if len({row.order_id for row in existing}) != 1:
            raise HTTPException(status_code=409, detail="This old Stock In record cannot be edited yet. Please check it first.")
        union_pids = sorted({p.product_id for p in existing} | {it.product_id for it in payload.items})
        _lock_grocery_inventory_rows(db, payload.branch_id, union_pids)
        _reverse_purchase_rows(db, existing, current_user)
        db.flush()
        res = _run_purchase_batch(
            db,
            payload,
            purchase_order_no_override=purchase_order_no,
            order_id_override=existing[0].order_id,
            created_by=current_user.id,
        )
        _touch_order_header(db, existing[0], current_user, payload.purchase_date)
        if existing[0].order_id is not None:
            header = db.query(GroceryPurchaseOrder).filter_by(id=existing[0].order_id, branch_id=payload.branch_id).one()
            header.supplier_id = payload.supplier_id
        return res

    try:
        return run_idempotent(
            db,
            branch_id=payload.branch_id,
            user_id=str(current_user.id),
            endpoint=f"PUT /api/grocery/purchases/batch/{purchase_order_no}",
            idempotency_key=idempotency_key,
            payload=payload,
            fn=_exec,
        )
    except HTTPException:
        db.rollback()
        raise
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(status_code=400, detail="Invalid reference updating batch purchase.") from exc
    except Exception as exc:
        db.rollback()
        logger.exception("Database error updating batch purchase: %s", exc)
        raise HTTPException(status_code=500, detail="Database error updating batch purchase.") from exc


@router.put("/purchases/{purchase_id}")
def update_grocery_purchase(
    purchase_id: int,
    payload: schemas.PurchaseUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_grocery),
):
    """Update a purchase record and adjust inventory total units and average cost accordingly."""
    _lock_headers_for_line_ids(db, "purchase", [purchase_id], current_user)
    is_pg = bool(db.bind and db.bind.dialect.name == "postgresql")
    pur_q = db.query(GroceryPurchase).filter(GroceryPurchase.id == purchase_id)
    if is_pg:
        pur_q = pur_q.with_for_update()
    purchase = pur_q.first()
    if not purchase:
        raise HTTPException(status_code=404, detail="Purchase record not found")
    require_grocery_branch(purchase.branch_id, current_user)
    _require_unambiguous_legacy_order(db, purchase)

    if payload.supplier_id is not None:
        supp = db.query(GrocerySupplier.id).filter(GrocerySupplier.id == payload.supplier_id).first()
        if not supp:
            raise HTTPException(status_code=404, detail="Supplier not found")

    old_boxes = purchase.boxes_qty
    old_pieces = purchase.pieces_qty
    u_per_box = max(1, purchase.units_per_box_snapshot or 1)
    old_total_units_in = (old_boxes * u_per_box) + old_pieces
    old_cost_per_piece = Decimal(str(purchase.cost_per_piece or 0))

    new_boxes = payload.boxes_qty if payload.boxes_qty is not None else old_boxes
    new_pieces = payload.pieces_qty if payload.pieces_qty is not None else old_pieces
    if new_boxes <= 0 and new_pieces <= 0:
        raise HTTPException(status_code=400, detail="Purchase must have at least 1 box or 1 piece")
    new_total_units_in = (new_boxes * u_per_box) + new_pieces
    unit_delta = new_total_units_in - old_total_units_in

    merged_mfg = payload.manufacture_date if payload.manufacture_date is not None else purchase.manufacture_date
    merged_exp = payload.expire_date if payload.expire_date is not None else purchase.expire_date
    if merged_mfg and merged_exp and merged_exp < merged_mfg:
        raise HTTPException(status_code=400, detail="expire_date cannot be earlier than manufacture_date")

    if payload.supplier_id is not None:
        purchase.supplier_id = payload.supplier_id
    if payload.purchase_date is not None:
        purchase.purchase_date = payload.purchase_date
    if payload.operator_name is not None:
        purchase.operator_name = payload.operator_name
    if payload.manufacture_date is not None:
        purchase.manufacture_date = payload.manufacture_date
    if payload.expire_date is not None:
        purchase.expire_date = payload.expire_date
    if payload.boxes_qty is not None:
        purchase.boxes_qty = payload.boxes_qty
    if payload.pieces_qty is not None:
        purchase.pieces_qty = payload.pieces_qty
    if payload.price_per_box is not None:
        purchase.price_per_box = payload.price_per_box
    if payload.price_per_piece is not None:
        purchase.price_per_piece = payload.price_per_piece
    if payload.freight_total is not None:
        purchase.freight_total = payload.freight_total

    p_box = Decimal(str(purchase.price_per_box or 0))
    p_piece = (
        Decimal(str(purchase.price_per_piece))
        if purchase.price_per_piece is not None
        else (p_box / Decimal(str(u_per_box)))
    )
    new_goods = ((Decimal(str(new_boxes)) * p_box) + (Decimal(str(new_pieces)) * p_piece)).quantize(Decimal("0.01"))
    new_landed = (new_goods + Decimal(str(purchase.freight_total or 0))).quantize(Decimal("0.01"))
    new_cost_per_piece = (
        (new_landed / Decimal(str(new_total_units_in))).quantize(Decimal("0.0001"))
        if new_total_units_in > 0
        else Decimal("0.0000")
    )

    if not is_pg:
        purchase.total_units_in = new_total_units_in
        purchase.goods_amount = new_goods
        purchase.total_landed_cost = new_landed
        purchase.cost_per_piece = new_cost_per_piece

    _lock_grocery_inventory_rows(db, purchase.branch_id, [purchase.product_id])
    inv_q = db.query(GroceryInventory).filter(
        GroceryInventory.branch_id == purchase.branch_id,
        GroceryInventory.product_id == purchase.product_id,
    )
    if is_pg:
        inv_q = inv_q.with_for_update()
    inv = inv_q.first()
    if inv:
        old_inv_units = inv.total_units or 0
        old_avg = Decimal(str(inv.avg_cost_per_piece or 0))
        new_inv_units = old_inv_units + unit_delta
        if new_inv_units > 0:
            if old_inv_units <= old_total_units_in:
                inv.avg_cost_per_piece = new_cost_per_piece
            else:
                adjusted_val = (
                    (Decimal(str(old_inv_units)) * old_avg)
                    - (Decimal(str(old_total_units_in)) * old_cost_per_piece)
                    + (Decimal(str(new_total_units_in)) * new_cost_per_piece)
                )
                inv.avg_cost_per_piece = (
                    max(Decimal("0.0000"), adjusted_val) / Decimal(str(new_inv_units))
                ).quantize(Decimal("0.0001"))
        inv.total_units = new_inv_units
        if unit_delta != 0:
            inv.version = int(inv.version or 0) + 1
        if payload.expire_date is not None:
            db.flush()
            inv.earliest_expire_date = _compute_earliest_expiry(db, purchase.branch_id, purchase.product_id)
        balance_after = inv.total_units
    elif unit_delta != 0:
        inv = GroceryInventory(
            branch_id=purchase.branch_id,
            product_id=purchase.product_id,
            total_units=unit_delta,
            avg_cost_per_piece=new_cost_per_piece,
            version=1,
        )
        db.add(inv)
        balance_after = unit_delta
    else:
        balance_after = 0

    if unit_delta != 0:
        move = GroceryStockMovement(
            branch_id=purchase.branch_id,
            product_id=purchase.product_id,
            ref_type="PURCHASE_EDIT",
            ref_id=purchase.id,
            qty_change=unit_delta,
            balance_after=balance_after,
            created_by=current_user.id,
        )
        db.add(move)

    _touch_order_header(db, purchase, current_user, purchase.purchase_date)
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(status_code=400, detail="Invalid reference updating purchase.") from exc
    db.refresh(purchase)
    return {"success": True, "message": "Purchase updated successfully"}


@router.delete("/purchases/{purchase_id}")
def delete_grocery_purchase(
    purchase_id: int,
    reason: str | None = Query(default=None, max_length=255),
    db: Session = Depends(get_db),
    current_user: User = Depends(require_grocery),
):
    """Delete a purchase record and reverse its inventory stock."""
    _lock_headers_for_line_ids(db, "purchase", [purchase_id], current_user)
    is_pg = bool(db.bind and db.bind.dialect.name == "postgresql")
    q = db.query(GroceryPurchase).filter(GroceryPurchase.id == purchase_id)
    if is_pg:
        q = q.with_for_update()
    purchase = q.first()
    if not purchase:
        raise HTTPException(status_code=404, detail="Purchase record not found")

    _require_complete_order_rows(db, [purchase])
    _archive_voided_orders(db, [purchase], current_user, reason)
    _reverse_purchase_rows(db, [purchase], current_user)
    _mark_removed_order_headers(db, [purchase], current_user)
    db.commit()
    return {"success": True, "message": "Purchase deleted and inventory reversed successfully"}


@router.post("/purchases/batch-delete")
def batch_delete_grocery_purchases(
    payload: schemas.BatchDeleteRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_grocery),
    idempotency_key: IdempotencyKeyHeader = None,
):
    """Batch delete purchases and safely reverse stock for each in a single transaction."""
    scope_branch = str(current_user.branch_id or DEFAULT_GROCERY_BRANCH_ID)

    def _exec():
        _lock_headers_for_line_ids(db, "purchase", payload.ids, current_user, payload.expected_versions)
        is_pg = bool(db.bind and db.bind.dialect.name == "postgresql")
        q = db.query(GroceryPurchase).filter(GroceryPurchase.id.in_(payload.ids)).order_by(GroceryPurchase.id)
        if is_pg:
            q = q.with_for_update()
        purchases = q.all()
        _require_complete_order_rows(db, purchases)
        _archive_voided_orders(db, purchases, current_user, payload.reason)
        deleted, total_units_reversed = _reverse_purchase_rows(db, purchases, current_user)
        _mark_removed_order_headers(db, purchases, current_user)
        return {
            "deleted_count": len(deleted),
            "deleted_ids": deleted,
            "total_units_reversed": total_units_reversed,
        }

    return run_idempotent(
        db,
        branch_id=scope_branch,
        user_id=str(current_user.id),
        endpoint="POST /api/grocery/purchases/batch-delete",
        idempotency_key=idempotency_key,
        payload=payload,
        fn=_exec,
    )


@router.post("/sales")
def create_grocery_sale(
    payload: schemas.SaleCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_grocery),
):
    """Execute single-line sale out with atomic inventory deduction and cost snapshot."""
    require_grocery_branch(payload.branch_id, current_user)
    if payload.boxes_sold <= 0 and payload.pieces_sold <= 0:
        raise HTTPException(status_code=400, detail="Must sell at least 1 box or 1 piece")

    product = db.query(GroceryProduct).filter(GroceryProduct.id == payload.product_id).first()
    if not product:
        raise HTTPException(status_code=404, detail="Product not found")
    _validate_unit_mode_quantities(product, payload.boxes_sold, payload.pieces_sold, "sell")

    units_per_box = product.units_per_box
    needed_units = (payload.boxes_sold * units_per_box) + payload.pieces_sold
    gross_total = (
        (Decimal(str(payload.boxes_sold)) * Decimal(str(payload.price_per_box)))
        + (Decimal(str(payload.pieces_sold)) * Decimal(str(payload.price_per_piece)))
    ).quantize(Decimal("0.01"))
    eff_disc = min(Decimal(str(payload.discount_amount or 0)), gross_total).quantize(Decimal("0.01"))
    net_total = max(Decimal("0.00"), gross_total - eff_disc).quantize(Decimal("0.01"))
    eff_paid = min(Decimal(str(payload.paid_amount or 0)), net_total).quantize(Decimal("0.01"))
    pm_clean = (payload.payment_method or "Cash").strip() or "Cash"
    try:
        try:
            identity = reserve_order_identity(db, kind="sale", branch_id=payload.branch_id,
                                              order_date=payload.sale_date, created_by=current_user.id,
                                              proposed_order_no=payload.sale_order_no,
                                              customer_name=(payload.customer_name or "").strip() or None,
                                              payment_method=pm_clean)
        except OrderNumberConflict as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        clean_order_no = identity.order_no
        is_pg = bool(db.bind and db.bind.dialect.name == "postgresql")
        clean_urls = _clean_image_urls(payload.image_urls)
        primary_img = _safe_image_url(payload.image_url) or (clean_urls[0] if clean_urls else None)

        if is_pg:
            _lock_grocery_inventory_rows(db, payload.branch_id, [payload.product_id])
            lock_sql = text("""
                SELECT total_units, avg_cost_per_piece 
                FROM grocery.grocery_inventory 
                WHERE branch_id = :branch_id AND product_id = :product_id 
                FOR UPDATE;
            """)
            stock_row = db.execute(
                lock_sql,
                {"branch_id": payload.branch_id, "product_id": payload.product_id},
            ).fetchone()

            if stock_row:
                cost_snapshot = stock_row.avg_cost_per_piece or Decimal("0.0000")
                deduct_sql = text("""
                    UPDATE grocery.grocery_inventory 
                    SET total_units = total_units - :needed_units,
                        version = version + 1,
                        updated_at = NOW()
                    WHERE branch_id = :branch_id AND product_id = :product_id
                    RETURNING total_units;
                """)
                updated_inv = db.execute(
                    deduct_sql,
                    {
                        "branch_id": payload.branch_id,
                        "product_id": payload.product_id,
                        "needed_units": needed_units,
                    },
                ).fetchone()
                balance_after = updated_inv.total_units
            else:
                cost_snapshot = Decimal("0.0000")
                init_inv_sql = text("""
                    INSERT INTO grocery.grocery_inventory (branch_id, product_id, total_units, avg_cost_per_piece, version, updated_at)
                    VALUES (:branch_id, :product_id, -:needed_units, 0.0000, 1, NOW())
                    ON CONFLICT (branch_id, product_id) DO UPDATE SET
                        total_units = grocery.grocery_inventory.total_units - :needed_units,
                        version = grocery.grocery_inventory.version + 1,
                        updated_at = NOW()
                    RETURNING total_units;
                """)
                init_inv = db.execute(
                    init_inv_sql,
                    {
                        "branch_id": payload.branch_id,
                        "product_id": payload.product_id,
                        "needed_units": needed_units,
                    },
                ).fetchone()
                balance_after = init_inv.total_units

            is_arr_col = _is_pg_array_column(db, "grocery_sales", "image_urls")
            image_urls_expr = ":image_urls" if is_arr_col else "CAST(:image_urls AS jsonb)"
            bound_image_urls = clean_urls if is_arr_col else json.dumps(clean_urls)
            sale_sql = text(f"""
                INSERT INTO grocery.grocery_sales (
                    branch_id, product_id, sale_date, operator_name,
                    customer_name, payment_method, units_per_box_snapshot,
                    boxes_sold, pieces_sold,
                    price_per_box, price_per_piece,
                    paid_amount,
                    cost_per_piece_snapshot,
                    sale_order_no, order_id, discount_amount,
                    image_url, image_urls
                ) VALUES (
                    :branch_id, :product_id, :sale_date, :operator_name,
                    :customer_name, :payment_method, :units_per_box_snapshot,
                    :boxes_sold, :pieces_sold,
                    :price_per_box, :price_per_piece,
                    :paid_amount,
                    :cost_per_piece_snapshot,
                    :sale_order_no, :order_id, :discount_amount,
                    :image_url, {image_urls_expr}
                )
                RETURNING id, total_amount, debt_amount, profit;
            """)
            sale_res = db.execute(
                sale_sql,
                {
                    "branch_id": payload.branch_id,
                    "product_id": payload.product_id,
                    "sale_date": payload.sale_date,
                    "operator_name": payload.operator_name or "Cashier",
                    "customer_name": payload.customer_name.strip() or None if payload.customer_name else None,
                    "payment_method": pm_clean,
                    "units_per_box_snapshot": units_per_box,
                    "boxes_sold": payload.boxes_sold,
                    "pieces_sold": payload.pieces_sold,
                    "price_per_box": payload.price_per_box,
                    "price_per_piece": payload.price_per_piece,
                    "paid_amount": eff_paid,
                    "cost_per_piece_snapshot": cost_snapshot,
                    "sale_order_no": clean_order_no,
                    "order_id": identity.id,
                    "discount_amount": eff_disc,
                    "image_url": primary_img,
                    "image_urls": bound_image_urls,
                },
            ).fetchone()

            new_sale_id = sale_res.id
            out_total = float(sale_res.total_amount)
            out_debt = float(sale_res.debt_amount)
            out_profit = float(sale_res.profit)

            db.execute(
                text("""
                    INSERT INTO grocery.grocery_stock_movements (branch_id, product_id, ref_type, ref_id, qty_change, balance_after, created_by)
                    VALUES (:branch_id, :product_id, 'SALE', :ref_id, :qty_change, :balance_after, :created_by);
                """),
                {
                    "branch_id": payload.branch_id,
                    "product_id": payload.product_id,
                    "ref_id": new_sale_id,
                    "qty_change": -needed_units,
                    "balance_after": balance_after,
                    "created_by": current_user.id,
                },
            )
        else:
            inv = db.query(GroceryInventory).filter(
                GroceryInventory.branch_id == payload.branch_id,
                GroceryInventory.product_id == payload.product_id,
            ).first()
            if inv:
                cost_snapshot = inv.avg_cost_per_piece or Decimal("0.0000")
                inv.total_units -= needed_units
                inv.version = int(inv.version or 0) + 1
                balance_after = inv.total_units
            else:
                cost_snapshot = Decimal("0.0000")
                inv = GroceryInventory(
                    branch_id=payload.branch_id,
                    product_id=payload.product_id,
                    total_units=-needed_units,
                    avg_cost_per_piece=Decimal("0.0000"),
                    version=1,
                )
                db.add(inv)
                balance_after = -needed_units
            db.flush()

            cost_amount = (Decimal(str(needed_units)) * cost_snapshot).quantize(Decimal("0.01"))
            debt_amt = max(Decimal("0.00"), net_total - eff_paid)
            profit_amt = (net_total - cost_amount).quantize(Decimal("0.01"))
            sale_kwargs: dict = dict(
                branch_id=payload.branch_id,
                product_id=payload.product_id,
                sale_date=payload.sale_date,
                operator_name=payload.operator_name or "Cashier",
                customer_name=payload.customer_name.strip() or None if payload.customer_name else None,
                payment_method=pm_clean,
                units_per_box_snapshot=units_per_box,
                boxes_sold=payload.boxes_sold,
                pieces_sold=payload.pieces_sold,
                price_per_box=payload.price_per_box,
                price_per_piece=payload.price_per_piece,
                paid_amount=eff_paid,
                cost_per_piece_snapshot=cost_snapshot,
                sale_order_no=clean_order_no,
                order_id=identity.id,
                discount_amount=eff_disc,
                image_url=primary_img,
                image_urls=clean_urls,
            )
            if not _is_postgresql(db):
                sale_kwargs.update(
                    deducted_units=needed_units,
                    total_amount=net_total,
                    debt_amount=debt_amt,
                    cost_amount=cost_amount,
                    profit=profit_amt,
                )
            sale = GrocerySale(**sale_kwargs)
            db.add(sale)
            db.flush()
            new_sale_id = sale.id
            out_total = float(net_total)
            out_debt = float(debt_amt)
            out_profit = float(profit_amt)
            db.add(
                GroceryStockMovement(
                    branch_id=payload.branch_id,
                    product_id=payload.product_id,
                    ref_type="SALE",
                    ref_id=new_sale_id,
                    qty_change=-needed_units,
                    balance_after=balance_after,
                    created_by=current_user.id,
                )
            )

        db.commit()
        return {
            "success": True,
            "sale_id": new_sale_id,
            "sale_order_no": clean_order_no,
            "order_id": identity.id,
            "deducted_units": needed_units,
            "total_amount": out_total,
            "debt_amount": out_debt,
            "profit": out_profit,
            "new_balance": balance_after,
        }
    except HTTPException:
        db.rollback()
        raise
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(status_code=400, detail="Invalid reference during sale.") from exc
    except Exception as exc:
        db.rollback()
        logger.exception("Database error during sale: %s", exc)
        raise HTTPException(status_code=500, detail="Database error during sale.") from exc


def _run_sale_batch(
    db: Session,
    payload: schemas.SaleBatchCreate,
    sale_order_no_override: str | None = None,
    cost_override_by_product: dict[int, Decimal] | None = None,
    order_id_override: int | None = None,
    created_by: str | None = None,
) -> dict:
    """Execute multiple line items sale checkout in the current DB transaction without committing."""
    if not payload.items:
        raise HTTPException(status_code=400, detail="Must provide at least one item to sell")

    req_product_ids = sorted({item.product_id for item in payload.items})
    product_map = {
        p.id: p
        for p in db.query(GroceryProduct).filter(GroceryProduct.id.in_(req_product_ids)).all()
    }
    for pid in req_product_ids:
        if pid not in product_map:
            raise HTTPException(status_code=404, detail=f"Product {pid} not found")
    pm_clean = (payload.payment_method or "Cash").strip() or "Cash"
    cust_clean = payload.customer_name.strip() or None if payload.customer_name else None

    is_pg = bool(db.bind and db.bind.dialect.name == "postgresql")
    if sale_order_no_override:
        sale_order_no = sale_order_no_override
        order_id = order_id_override
    else:
        try:
            identity = reserve_order_identity(db, kind="sale", branch_id=payload.branch_id,
                                              order_date=payload.sale_date, created_by=created_by,
                                              proposed_order_no=payload.sale_order_no,
                                              customer_name=cust_clean, payment_method=pm_clean)
        except OrderNumberConflict as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        sale_order_no, order_id = identity.order_no, identity.id
    total_discount = Decimal(str(payload.discount_amount or 0))

    # Calculate line totals
    item_totals = []
    gross_total = Decimal("0.00")
    for item in payload.items:
        if item.boxes_sold <= 0 and item.pieces_sold <= 0:
            raise HTTPException(status_code=400, detail=f"Item for product {item.product_id} must sell at least 1 box or piece")
        _validate_unit_mode_quantities(product_map[item.product_id], item.boxes_sold, item.pieces_sold, "sell")
        lt = (Decimal(str(item.boxes_sold)) * Decimal(str(item.price_per_box))) + (
            Decimal(str(item.pieces_sold)) * Decimal(str(item.price_per_piece))
        )
        item_totals.append(lt)
        gross_total += lt

    # Prorate effective discount across items (never exceeding gross_total)
    effective_discount = min(total_discount, gross_total) if gross_total > 0 else Decimal("0.00")
    discount_allocated = []
    if effective_discount > 0 and gross_total > 0:
        cum_disc = Decimal("0.00")
        for i, it_tot in enumerate(item_totals):
            if i == len(item_totals) - 1:
                discount_allocated.append(effective_discount - cum_disc)
            else:
                portion = (it_tot / gross_total * effective_discount).quantize(Decimal("0.01"))
                cum_disc += portion
                discount_allocated.append(portion)
    else:
        discount_allocated = [Decimal("0.00")] * len(payload.items)

    is_pg = bool(db.bind and db.bind.dialect.name == "postgresql")
    is_arr_col = _is_pg_array_column(db, "grocery_sales", "image_urls")
    image_urls_expr = "CAST(:image_urls AS jsonb)" if (is_pg and not is_arr_col) else ":image_urls"
    sale_sql = text(f"""
        INSERT INTO grocery.grocery_sales (
            branch_id, product_id, sale_date, operator_name,
            customer_name, payment_method, units_per_box_snapshot,
            boxes_sold, pieces_sold,
            price_per_box, price_per_piece,
            paid_amount,
            cost_per_piece_snapshot,
            sale_order_no, order_id, discount_amount,
            image_url, image_urls
        ) VALUES (
            :branch_id, :product_id, :sale_date, :operator_name,
            :customer_name, :payment_method, :units_per_box_snapshot,
            :boxes_sold, :pieces_sold,
            :price_per_box, :price_per_piece,
            :paid_amount,
            :cost_per_piece_snapshot,
            :sale_order_no, :order_id, :discount_amount,
            :image_url, {image_urls_expr}
        )
        RETURNING id, total_amount, debt_amount, profit;
    """)

    move_sql = text("""
        INSERT INTO grocery.grocery_stock_movements (branch_id, product_id, ref_type, ref_id, qty_change, balance_after, created_by)
        VALUES (:branch_id, :product_id, 'SALE', :ref_id, :qty_change, :balance_after, :created_by);
    """)

    lock_sql = text("""
        SELECT total_units, avg_cost_per_piece 
        FROM grocery.grocery_inventory 
        WHERE branch_id = :branch_id AND product_id = :product_id 
        FOR UPDATE;
    """)

    deduct_sql = text("""
        UPDATE grocery.grocery_inventory 
        SET total_units = total_units - :needed_units,
            version = version + 1,
            updated_at = NOW()
        WHERE branch_id = :branch_id AND product_id = :product_id
        RETURNING total_units;
    """)

    init_inv_sql = text("""
        INSERT INTO grocery.grocery_inventory (branch_id, product_id, total_units, avg_cost_per_piece, version, updated_at)
        VALUES (:branch_id, :product_id, -:needed_units, 0.0000, 1, NOW())
        ON CONFLICT (branch_id, product_id) DO UPDATE SET
            total_units = grocery.grocery_inventory.total_units - :needed_units,
            version = grocery.grocery_inventory.version + 1,
            updated_at = NOW()
        RETURNING total_units;
    """)

    clean_urls = _clean_image_urls(payload.image_urls)
    primary_image_url = _safe_image_url(payload.image_url) or (clean_urls[0] if clean_urls else None)
    encoded_images = clean_urls if is_arr_col else json.dumps(clean_urls)
    inv_cache = (
        {}
        if is_pg
        else {
            inv.product_id: inv
            for inv in db.query(GroceryInventory)
            .filter(
                GroceryInventory.branch_id == payload.branch_id,
                GroceryInventory.product_id.in_(req_product_ids),
            )
            .all()
        }
    )
    created_sales = []
    pg_movement_rows: list[dict] = []

    try:
        # Pre-lock all inventory rows for this sale batch in deterministic product_id order
        # to prevent cross-transaction deadlocks on PostgreSQL.
        _lock_grocery_inventory_rows(db, payload.branch_id, req_product_ids)
        pg_stock_map: dict[int, tuple[int, Decimal]] = {}
        if is_pg and req_product_ids:
            stock_rows = db.execute(
                text(
                    """
                    SELECT product_id, total_units, avg_cost_per_piece
                    FROM grocery.grocery_inventory
                    WHERE branch_id = :branch_id AND product_id = ANY(:product_ids)
                    ORDER BY product_id;
                    """
                ),
                {"branch_id": payload.branch_id, "product_ids": sorted(set(req_product_ids))},
            ).fetchall()
            pg_stock_map = {
                int(r.product_id): (int(r.total_units or 0), r.avg_cost_per_piece or Decimal("0.0000"))
                for r in stock_rows
            }

        for idx, item in enumerate(payload.items):
            prod = product_map[item.product_id]
            units_per_box = prod.units_per_box
            needed_units = (item.boxes_sold * units_per_box) + item.pieces_sold
            item_disc = discount_allocated[idx]
            net_line_total = max(Decimal("0.00"), item_totals[idx] - item_disc).quantize(Decimal("0.01"))
            raw_item_paid = Decimal(str(item.paid_amount)).quantize(Decimal("0.01")) if item.paid_amount is not None else net_line_total
            item_paid = min(raw_item_paid, net_line_total)
            override_cost = cost_override_by_product.get(item.product_id) if cost_override_by_product else None

            if is_pg:
                stock_info = pg_stock_map.get(item.product_id)
                if stock_info is not None:
                    cost_snapshot = override_cost if override_cost is not None else stock_info[1]
                    updated_inv = db.execute(
                        deduct_sql,
                        {
                            "branch_id": payload.branch_id,
                            "product_id": item.product_id,
                            "needed_units": needed_units,
                        },
                    ).fetchone()
                    balance_after = updated_inv.total_units
                    pg_stock_map[item.product_id] = (int(balance_after), cost_snapshot)
                else:
                    cost_snapshot = override_cost if override_cost is not None else Decimal("0.0000")
                    init_inv = db.execute(
                        init_inv_sql,
                        {
                            "branch_id": payload.branch_id,
                            "product_id": item.product_id,
                            "needed_units": needed_units,
                        },
                    ).fetchone()
                    balance_after = init_inv.total_units
                    pg_stock_map[item.product_id] = (int(balance_after), cost_snapshot)

                sale_res = db.execute(
                    sale_sql,
                    {
                        "branch_id": payload.branch_id,
                        "product_id": item.product_id,
                        "sale_date": payload.sale_date,
                        "operator_name": payload.operator_name or "Cashier",
                        "customer_name": cust_clean,
                        "payment_method": pm_clean,
                        "units_per_box_snapshot": units_per_box,
                        "boxes_sold": item.boxes_sold,
                        "pieces_sold": item.pieces_sold,
                        "price_per_box": item.price_per_box,
                        "price_per_piece": item.price_per_piece,
                        "paid_amount": item_paid,
                        "cost_per_piece_snapshot": cost_snapshot,
                        "sale_order_no": sale_order_no,
                        "order_id": order_id,
                        "discount_amount": item_disc,
                        "image_url": primary_image_url,
                        "image_urls": encoded_images,
                    },
                ).fetchone()

                new_sale_id = sale_res.id
                created_sales.append(new_sale_id)

                pg_movement_rows.append(
                    {
                        "branch_id": payload.branch_id,
                        "product_id": item.product_id,
                        "ref_id": new_sale_id,
                        "qty_change": -needed_units,
                        "balance_after": balance_after,
                        "created_by": created_by,
                    }
                )
            else:
                inv = inv_cache.get(item.product_id)
                if inv:
                    cost_snapshot = override_cost if override_cost is not None else (inv.avg_cost_per_piece or Decimal("0.0000"))
                    inv.total_units -= needed_units
                    inv.version = int(inv.version or 0) + 1
                    balance_after = inv.total_units
                else:
                    cost_snapshot = override_cost if override_cost is not None else Decimal("0.0000")
                    inv = GroceryInventory(
                        branch_id=payload.branch_id,
                        product_id=item.product_id,
                        total_units=-needed_units,
                        avg_cost_per_piece=Decimal("0.0000"),
                        version=1,
                    )
                    db.add(inv)
                    inv_cache[item.product_id] = inv
                    balance_after = -needed_units
                db.flush()

                cost_amount = (Decimal(str(needed_units)) * cost_snapshot).quantize(Decimal("0.01"))

                sale_kwargs: dict = dict(
                    branch_id=payload.branch_id,
                    product_id=item.product_id,
                    sale_date=payload.sale_date,
                    operator_name=payload.operator_name or "Cashier",
                    customer_name=cust_clean,
                    payment_method=pm_clean,
                    units_per_box_snapshot=units_per_box,
                    boxes_sold=item.boxes_sold,
                    pieces_sold=item.pieces_sold,
                    price_per_box=item.price_per_box,
                    price_per_piece=item.price_per_piece,
                    paid_amount=item_paid,
                    cost_per_piece_snapshot=cost_snapshot,
                    sale_order_no=sale_order_no,
                    order_id=order_id,
                    discount_amount=item_disc,
                    image_url=primary_image_url,
                    image_urls=clean_urls,
                )
                if not _is_postgresql(db):
                    sale_kwargs.update(
                        deducted_units=needed_units,
                        total_amount=net_line_total,
                        debt_amount=max(Decimal("0.00"), net_line_total - item_paid),
                        cost_amount=cost_amount,
                        profit=(net_line_total - cost_amount).quantize(Decimal("0.01")),
                    )
                sale = GrocerySale(**sale_kwargs)
                db.add(sale)
                db.flush()
                new_sale_id = sale.id
                created_sales.append(new_sale_id)

                move = GroceryStockMovement(
                    branch_id=payload.branch_id,
                    product_id=item.product_id,
                    ref_type="SALE",
                    ref_id=new_sale_id,
                    qty_change=-needed_units,
                    balance_after=balance_after,
                    created_by=created_by,
                )
                db.add(move)

        if pg_movement_rows:
            db.execute(move_sql, pg_movement_rows)

        return {
            "success": True,
            "sale_order_no": sale_order_no,
            "order_id": order_id,
            "count": len(created_sales),
            "sale_ids": created_sales,
        }
    except HTTPException:
        raise
    except IntegrityError as exc:
        raise HTTPException(status_code=400, detail="Invalid reference during batch sale.") from exc
    except Exception as exc:
        logger.exception("Database error during batch sale: %s", exc)
        raise HTTPException(status_code=500, detail="Database error during batch sale.") from exc


def _restore_sale_rows(
    db: Session, sales: list[GrocerySale], current_user: User | None = None
) -> tuple[list[int], int]:
    deleted: list[int] = []
    total_units_restored = 0
    if not sales:
        return deleted, total_units_restored
    for sale in sales:
        if current_user is not None:
            require_grocery_branch(sale.branch_id, current_user)
    _require_complete_order_rows(db, sales)

    is_pg = bool(db.bind and db.bind.dialect.name == "postgresql")
    keys = sorted({(s.branch_id, s.product_id) for s in sales})
    if is_pg:
        for b_id in sorted({k[0] for k in keys}):
            _lock_grocery_inventory_rows(db, b_id, [pid for br, pid in keys if br == b_id])
    inv_map: dict[tuple[str, int], GroceryInventory] = {}
    branch_ids = sorted({k[0] for k in keys})
    product_ids = sorted({k[1] for k in keys})
    q = db.query(GroceryInventory).filter(
        GroceryInventory.branch_id.in_(branch_ids),
        GroceryInventory.product_id.in_(product_ids),
    ).order_by(GroceryInventory.branch_id, GroceryInventory.product_id)
    if is_pg:
        q = q.with_for_update()
    for inv_obj in q.all():
        inv_map[(inv_obj.branch_id, inv_obj.product_id)] = inv_obj

    for sale in sales:
        u_per_box = sale.units_per_box_snapshot or 1
        units_to_restore = sale.deducted_units or ((sale.boxes_sold * u_per_box) + sale.pieces_sold)
        total_units_restored += units_to_restore

        inv = inv_map.get((sale.branch_id, sale.product_id))
        if inv:
            inv.total_units += units_to_restore
            if units_to_restore != 0:
                inv.version = int(inv.version or 0) + 1
            balance_after = inv.total_units
        else:
            inv = _get_or_init_inventory(db, sale.branch_id, sale.product_id)
            inv.total_units += units_to_restore
            if units_to_restore != 0:
                inv.version = int(inv.version or 0) + 1
            inv_map[(sale.branch_id, sale.product_id)] = inv
            balance_after = inv.total_units

        move = GroceryStockMovement(
            branch_id=sale.branch_id,
            product_id=sale.product_id,
            ref_type="SALE_VOID",
            ref_id=sale.id,
            qty_change=units_to_restore,
            balance_after=balance_after,
            created_by=current_user.id if current_user is not None else None,
            reason="Sale voided",
        )
        db.add(move)
        db.delete(sale)
        deleted.append(sale.id)
    return deleted, total_units_restored


@router.post("/sales/batch")
def create_grocery_sale_batch(
    payload: schemas.SaleBatchCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_grocery),
    idempotency_key: IdempotencyKeyHeader = None,
):
    """Execute multiple line items sale checkout atomically in a single transaction."""
    require_grocery_branch(payload.branch_id, current_user)
    try:
        return run_idempotent(
            db,
            branch_id=payload.branch_id,
            user_id=str(current_user.id),
            endpoint="POST /api/grocery/sales/batch",
            idempotency_key=idempotency_key,
            payload=payload,
            fn=lambda: _run_sale_batch(db, payload, created_by=current_user.id),
        )
    except HTTPException:
        db.rollback()
        raise
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(status_code=400, detail="Invalid reference during batch sale.") from exc
    except Exception as exc:
        db.rollback()
        logger.exception("Database error during batch sale: %s", exc)
        raise HTTPException(status_code=500, detail="Database error during batch sale.") from exc


@router.put("/sales/batch/{sale_order_no}")
def replace_grocery_sale_batch(
    sale_order_no: str,
    payload: schemas.SaleBatchCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_grocery),
    idempotency_key: IdempotencyKeyHeader = None,
):
    """Atomically replace all rows of an existing sale order in a single transaction, preserving historical item cost snapshots."""
    require_grocery_branch(payload.branch_id, current_user)

    def _exec():
        _lock_header_for_number(db, "sale", payload.branch_id, sale_order_no, payload.expected_version)
        is_pg = bool(db.bind and db.bind.dialect.name == "postgresql")
        ex_q = db.query(GrocerySale).filter(
            GrocerySale.branch_id == payload.branch_id,
            GrocerySale.sale_order_no == sale_order_no,
        ).order_by(GrocerySale.id)
        if is_pg:
            ex_q = ex_q.with_for_update()
        existing = ex_q.all()
        if not existing:
            raise HTTPException(status_code=404, detail="Sale order not found")
        if len({row.order_id for row in existing}) != 1:
            raise HTTPException(status_code=409, detail="This old sale record cannot be edited yet. Please check it first.")
        prior_cost_by_product = {
            s.product_id: Decimal(str(s.cost_per_piece_snapshot))
            for s in existing
            if s.cost_per_piece_snapshot is not None
        }
        union_pids = sorted({s.product_id for s in existing} | {it.product_id for it in payload.items})
        _lock_grocery_inventory_rows(db, payload.branch_id, union_pids)
        _restore_sale_rows(db, existing, current_user)
        db.flush()
        res = _run_sale_batch(
            db,
            payload,
            sale_order_no_override=sale_order_no,
            cost_override_by_product=prior_cost_by_product,
            order_id_override=existing[0].order_id,
            created_by=current_user.id,
        )
        _touch_order_header(db, existing[0], current_user, payload.sale_date)
        if existing[0].order_id is not None:
            header = db.query(GrocerySaleOrder).filter_by(id=existing[0].order_id, branch_id=payload.branch_id).one()
            header.customer_name = (payload.customer_name or "").strip() or None
            header.payment_method = (payload.payment_method or "Cash").strip() or "Cash"
        return res

    try:
        return run_idempotent(
            db,
            branch_id=payload.branch_id,
            user_id=str(current_user.id),
            endpoint=f"PUT /api/grocery/sales/batch/{sale_order_no}",
            idempotency_key=idempotency_key,
            payload=payload,
            fn=_exec,
        )
    except HTTPException:
        db.rollback()
        raise
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(status_code=400, detail="Invalid reference updating batch sale.") from exc
    except Exception as exc:
        db.rollback()
        logger.exception("Database error updating batch sale: %s", exc)
        raise HTTPException(status_code=500, detail="Database error updating batch sale.") from exc


@router.put("/sale-order/{order_id}/metadata")
def update_grocery_sale_order_metadata(
    order_id: int,
    payload: schemas.SaleOrderMetadataUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_grocery),
):
    """Update the metadata of a whole identified sale in one transaction."""
    require_grocery_branch(payload.branch_id, current_user)
    lock_order_for_write(db, kind="sale", branch_id=payload.branch_id, order_id=order_id, expected_version=payload.expected_version)
    query = db.query(GrocerySale).filter_by(branch_id=payload.branch_id, order_id=order_id).order_by(GrocerySale.id)
    if _is_postgresql(db):
        query = query.with_for_update()
    rows = query.all()
    if not rows:
        raise HTTPException(status_code=404, detail="Sale order not found.")
    _require_complete_order_rows(db, rows)
    payments = {payment.id: payment.paid_amount for payment in payload.payments}
    if len(payments) != len(payload.payments) or set(payments) != {row.id for row in rows}:
        raise HTTPException(status_code=409, detail="This sale was just changed. Please reopen it.")
    for row in rows:
        amount = payments[row.id].quantize(Decimal("0.01"))
        if amount > Decimal(str(row.total_amount or 0)):
            raise HTTPException(status_code=400, detail="A payment cannot exceed its product line total.")
    for row in rows:
        amount = payments[row.id].quantize(Decimal("0.01"))
        row.customer_name = payload.customer_name.strip() or None if payload.customer_name else None
        row.payment_method = payload.payment_method.strip() or "Cash"
        row.operator_name = (payload.operator_name or "Cashier").strip() or "Cashier"
        row.paid_amount = amount
        if not _is_postgresql(db):
            row.debt_amount = max(Decimal("0.00"), Decimal(str(row.total_amount or 0)) - amount)
    _touch_order_header(db, rows[0], current_user)
    db.commit()
    return {"success": True}


@router.put("/sales/{sale_id}")
def update_grocery_sale(
    sale_id: int,
    payload: schemas.SaleUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_grocery),
):
    """Update sale record metadata (customer name, payment method, operator, paid amount)."""
    _lock_headers_for_line_ids(db, "sale", [sale_id], current_user)
    is_pg = bool(db.bind and db.bind.dialect.name == "postgresql")
    q = db.query(GrocerySale).filter(GrocerySale.id == sale_id)
    if is_pg:
        q = q.with_for_update()
    sale = q.first()
    if not sale:
        raise HTTPException(status_code=404, detail="Sale record not found")
    require_grocery_branch(sale.branch_id, current_user)
    _require_unambiguous_legacy_order(db, sale)

    if "customer_name" in payload.model_fields_set:
        sale.customer_name = payload.customer_name.strip() or None if payload.customer_name else None
    if payload.payment_method is not None:
        sale.payment_method = payload.payment_method.strip() or "Cash"
    if payload.operator_name is not None:
        sale.operator_name = payload.operator_name.strip() or "Cashier"
    if payload.paid_amount is not None:
        total_amt = sale.total_amount or Decimal("0.00")
        capped_paid = min(Decimal(str(payload.paid_amount)).quantize(Decimal("0.01")), total_amt)
        sale.paid_amount = capped_paid
        if not is_pg:
            sale.debt_amount = max(Decimal("0.00"), total_amt - capped_paid)

    _touch_order_header(db, sale, current_user)
    db.commit()
    db.refresh(sale)
    return {"success": True, "message": "Sale record updated successfully"}


@router.delete("/sales/{sale_id}")
def delete_grocery_sale(
    sale_id: int,
    reason: str | None = Query(default=None, max_length=255),
    db: Session = Depends(get_db),
    current_user: User = Depends(require_grocery),
):
    """Void / delete a sale record and return sold units back to inventory."""
    _lock_headers_for_line_ids(db, "sale", [sale_id], current_user)
    is_pg = bool(db.bind and db.bind.dialect.name == "postgresql")
    q = db.query(GrocerySale).filter(GrocerySale.id == sale_id)
    if is_pg:
        q = q.with_for_update()
    sale = q.first()
    if not sale:
        raise HTTPException(status_code=404, detail="Sale record not found")

    _require_complete_order_rows(db, [sale])
    _archive_voided_orders(db, [sale], current_user, reason)
    _restore_sale_rows(db, [sale], current_user)
    _mark_removed_order_headers(db, [sale], current_user)
    db.commit()
    return {"success": True, "message": "Sale voided and inventory restored successfully"}


@router.post("/sales/batch-delete")
def batch_delete_grocery_sales(
    payload: schemas.BatchDeleteRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_grocery),
    idempotency_key: IdempotencyKeyHeader = None,
):
    """Batch delete/void sales and safely restore inventory for each in a single transaction."""
    scope_branch = str(current_user.branch_id or DEFAULT_GROCERY_BRANCH_ID)

    def _exec():
        _lock_headers_for_line_ids(db, "sale", payload.ids, current_user, payload.expected_versions)
        is_pg = bool(db.bind and db.bind.dialect.name == "postgresql")
        q = db.query(GrocerySale).filter(GrocerySale.id.in_(payload.ids)).order_by(GrocerySale.id)
        if is_pg:
            q = q.with_for_update()
        sales = q.all()
        _require_complete_order_rows(db, sales)
        _archive_voided_orders(db, sales, current_user, payload.reason)
        deleted, total_units_restored = _restore_sale_rows(db, sales, current_user)
        _mark_removed_order_headers(db, sales, current_user)
        return {
            "deleted_count": len(deleted),
            "deleted_ids": deleted,
            "total_units_restored": total_units_restored,
        }

    return run_idempotent(
        db,
        branch_id=scope_branch,
        user_id=str(current_user.id),
        endpoint="POST /api/grocery/sales/batch-delete",
        idempotency_key=idempotency_key,
        payload=payload,
        fn=_exec,
    )


@router.get("/voided-orders")
def list_grocery_voided_orders(
    branch_id: str = Query(DEFAULT_GROCERY_BRANCH_ID),
    limit: int = Query(100, ge=1, le=500),
    db: Session = Depends(get_db),
    current_user: User = Depends(require_grocery),
):
    require_grocery_branch(branch_id, current_user)
    records = (db.query(GroceryVoidedOrder).filter_by(branch_id=branch_id)
               .order_by(GroceryVoidedOrder.voided_at.desc(), GroceryVoidedOrder.id.desc()).limit(limit).all())
    return [{"id": row.id, "kind": row.kind, "order_id": row.order_id, "order_no": row.order_no,
             "reason": row.reason, "voided_by": row.voided_by, "voided_at": row.voided_at,
             "lines": row.lines} for row in records]


def _iso(val: object) -> Optional[str]:
    if val is None:
        return None
    if hasattr(val, "isoformat"):
        return val.isoformat()  # type: ignore[no-any-return]
    return str(val)


def _validate_date_range(date_from: Optional[date], date_to: Optional[date]) -> None:
    if date_from is not None and date_to is not None and date_from > date_to:
        raise HTTPException(status_code=400, detail="date_from cannot be after date_to")


@router.get("/purchases")
def list_grocery_purchases(
    branch_id: str = Query(DEFAULT_GROCERY_BRANCH_ID),
    limit: Optional[int] = Query(50, ge=1, le=2000),
    purchase_order_no: Optional[str] = Query(None, min_length=1, max_length=50),
    order_id: Optional[int] = Query(None, ge=1),
    date_from: Optional[date] = Query(None),
    date_to: Optional[date] = Query(None),
    db: Session = Depends(get_db),
    current_user: User = Depends(require_grocery),
):
    """List purchase history."""
    require_grocery_branch(branch_id, current_user)
    _validate_date_range(date_from, date_to)
    where_clauses = ["p.branch_id = :branch_id"]
    params: dict = {"branch_id": branch_id, "limit": limit}
    if purchase_order_no is not None:
        where_clauses.append("p.purchase_order_no = :purchase_order_no")
        params["purchase_order_no"] = purchase_order_no
    if order_id is not None:
        where_clauses.append("p.order_id = :order_id")
        params["order_id"] = order_id
    if date_from is not None:
        where_clauses.append("p.purchase_date >= :date_from")
        params["date_from"] = date_from
    if date_to is not None:
        where_clauses.append("p.purchase_date <= :date_to")
        params["date_to"] = date_to
    where_sql = " AND ".join(where_clauses)

    sql = text(f"""
        SELECT 
            p.id, p.branch_id, p.order_id, p.product_id, prod.name as product_name,
            prod.sku_code as stock_code, c.name as category_name,
            COALESCE(p.units_per_box_snapshot, prod.units_per_box) as pieces_per_box,
            p.supplier_id, COALESCE(s.name, 'Unknown') as supplier_name,
            p.purchase_date, p.boxes_qty, p.pieces_qty, p.total_units_in,
            p.price_per_box, p.price_per_piece, p.freight_total, p.total_landed_cost, p.cost_per_piece,
            p.manufacture_date, p.expire_date, p.operator_name, p.purchase_order_no, p.created_at,
            prod.image_url as image_url, prod.image_urls as image_urls,
            p.image_url as purchase_image_url, p.image_urls as purchase_image_urls
        FROM grocery.grocery_purchases p
        JOIN grocery.grocery_products prod ON p.product_id = prod.id
        LEFT JOIN grocery.grocery_categories c ON prod.category_id = c.id
        LEFT JOIN grocery.grocery_suppliers s ON p.supplier_id = s.id
        WHERE {where_sql}
        ORDER BY p.id DESC
        {"LIMIT :limit" if limit is not None else ""};
    """)
    rows = db.execute(sql, params).fetchall()
    return [
        {
            "id": r.id,
            "branch_id": r.branch_id,
            "order_id": r.order_id,
            "product_id": r.product_id,
            "stock_code": r.stock_code,
            "product_name": r.product_name,
            "category_name": r.category_name,
            "pieces_per_box": r.pieces_per_box,
            "supplier_id": r.supplier_id,
            "supplier_name": r.supplier_name,
            "purchase_date": _iso(r.purchase_date),
            "boxes_qty": r.boxes_qty,
            "pieces_qty": r.pieces_qty,
            "total_units_in": r.total_units_in,
            "price_per_box": float(r.price_per_box),
            "price_per_piece": float(r.price_per_piece) if r.price_per_piece is not None else 0.0,
            "freight_total": float(r.freight_total),
            "total_landed_cost": float(r.total_landed_cost),
            "cost_per_piece": float(r.cost_per_piece),
            "manufacture_date": _iso(r.manufacture_date),
            "expire_date": _iso(r.expire_date),
            "operator_name": r.operator_name or "Manager",
            "purchase_order_no": r.purchase_order_no,
            "image_url": r.image_url,
            "image_urls": _normalize_image_urls(r.image_urls),
            "purchase_image_url": r.purchase_image_url,
            "purchase_image_urls": _normalize_image_urls(r.purchase_image_urls),
            "created_at": _iso(r.created_at),
        }
        for r in rows
    ]


@router.get("/sales")
def list_grocery_sales(
    branch_id: str = Query(DEFAULT_GROCERY_BRANCH_ID),
    limit: Optional[int] = Query(50, ge=1, le=2000),
    sale_order_no: Optional[str] = Query(None, min_length=1, max_length=50),
    order_id: Optional[int] = Query(None, ge=1),
    date_from: Optional[date] = Query(None),
    date_to: Optional[date] = Query(None),
    db: Session = Depends(get_db),
    current_user: User = Depends(require_grocery),
):
    """List sales history."""
    require_grocery_branch(branch_id, current_user)
    _validate_date_range(date_from, date_to)
    where_clauses = ["s.branch_id = :branch_id"]
    params: dict = {"branch_id": branch_id, "limit": limit}
    if sale_order_no is not None:
        where_clauses.append("s.sale_order_no = :sale_order_no")
        params["sale_order_no"] = sale_order_no
    if order_id is not None:
        where_clauses.append("s.order_id = :order_id")
        params["order_id"] = order_id
    if date_from is not None:
        where_clauses.append("s.sale_date >= :date_from")
        params["date_from"] = date_from
    if date_to is not None:
        where_clauses.append("s.sale_date <= :date_to")
        params["date_to"] = date_to
    where_sql = " AND ".join(where_clauses)

    sql = text(f"""
        SELECT 
            s.id, s.branch_id, s.order_id, s.product_id, prod.name as product_name,
            prod.sku_code as stock_code, c.name as category_name,
            s.sale_date, s.customer_name, COALESCE(s.payment_method, 'Cash') as payment_method,
            s.operator_name, s.units_per_box_snapshot,
            s.boxes_sold, s.pieces_sold, s.deducted_units,
            s.price_per_box, s.price_per_piece, s.total_amount, s.paid_amount, s.debt_amount,
            s.cost_per_piece_snapshot, s.cost_amount, s.profit, s.created_at,
            s.sale_order_no, COALESCE(s.discount_amount, 0) as discount_amount,
            s.image_url as sale_image_url, s.image_urls as sale_image_urls,
            prod.image_url as image_url, prod.image_urls as image_urls
        FROM grocery.grocery_sales s
        JOIN grocery.grocery_products prod ON s.product_id = prod.id
        LEFT JOIN grocery.grocery_categories c ON prod.category_id = c.id
        WHERE {where_sql}
        ORDER BY s.id DESC
        {"LIMIT :limit" if limit is not None else ""};
    """)
    rows = db.execute(sql, params).fetchall()
    return [
        {
            "id": r.id,
            "branch_id": r.branch_id,
            "order_id": r.order_id,
            "product_id": r.product_id,
            "stock_code": r.stock_code,
            "product_name": r.product_name,
            "category_name": r.category_name,
            "sale_date": _iso(r.sale_date),
            "customer_name": r.customer_name,
            "payment_method": r.payment_method,
            "operator_name": r.operator_name or "Cashier",
            "units_per_box_snapshot": r.units_per_box_snapshot,
            "boxes_sold": r.boxes_sold,
            "pieces_sold": r.pieces_sold,
            "deducted_units": r.deducted_units,
            "price_per_box": float(r.price_per_box),
            "price_per_piece": float(r.price_per_piece),
            "total_amount": float(r.total_amount),
            "paid_amount": float(r.paid_amount),
            "debt_amount": float(r.debt_amount),
            "cost_per_piece_snapshot": float(r.cost_per_piece_snapshot or 0),
            "cost_amount": float(r.cost_amount or 0),
            "profit": float(r.profit),
            "sale_order_no": r.sale_order_no,
            "discount_amount": float(r.discount_amount),
            "sale_image_url": r.sale_image_url,
            "sale_image_urls": _normalize_image_urls(r.sale_image_urls),
            "image_url": r.image_url,
            "image_urls": _normalize_image_urls(r.image_urls),
            "created_at": _iso(r.created_at),
        }
        for r in rows
    ]


@router.get("/purchase-order")
def get_grocery_purchase_order(
    order_no: str = Query(min_length=1, max_length=50),
    branch_id: str = Query(DEFAULT_GROCERY_BRANCH_ID),
    db: Session = Depends(get_db),
    current_user: User = Depends(require_grocery),
):
    """Fetch the complete, conservatively identifiable purchase before an order action."""
    require_grocery_branch(branch_id, current_user)
    rows = list_grocery_purchases(branch_id=branch_id, limit=None, purchase_order_no=order_no,
                                   order_id=None, date_from=None, date_to=None, db=db, current_user=current_user)
    if not rows:
        raise HTTPException(status_code=404, detail="Stock In order not found.")
    raw_count = db.query(GroceryPurchase.id).filter(
        GroceryPurchase.branch_id == branch_id, GroceryPurchase.purchase_order_no == order_no,
    ).count()
    linked_ids = {row["order_id"] for row in rows}
    identified = len(linked_ids) == 1 and None not in linked_ids
    if (
        raw_count != len(rows)
        or len({row["supplier_id"] for row in rows}) != 1
        or len({row["purchase_date"] for row in rows}) != 1
        or (not identified and len({row["product_id"] for row in rows}) != len(rows))
        or (any(value is not None for value in linked_ids) and not identified)
    ):
        raise HTTPException(status_code=409, detail="This old Stock In record cannot be edited yet. Please check it first.")
    return rows


@router.get("/sale-order")
def get_grocery_sale_order(
    order_no: str = Query(min_length=1, max_length=50),
    branch_id: str = Query(DEFAULT_GROCERY_BRANCH_ID),
    db: Session = Depends(get_db),
    current_user: User = Depends(require_grocery),
):
    """Fetch the complete, conservatively identifiable sale before an order action."""
    require_grocery_branch(branch_id, current_user)
    rows = list_grocery_sales(branch_id=branch_id, limit=None, sale_order_no=order_no,
                              order_id=None, date_from=None, date_to=None, db=db, current_user=current_user)
    if not rows:
        raise HTTPException(status_code=404, detail="Sale order not found.")
    raw_count = db.query(GrocerySale.id).filter(
        GrocerySale.branch_id == branch_id, GrocerySale.sale_order_no == order_no,
    ).count()
    linked_ids = {row["order_id"] for row in rows}
    identified = len(linked_ids) == 1 and None not in linked_ids
    if (
        raw_count != len(rows)
        or len({row["sale_date"] for row in rows}) != 1
        or len({row["customer_name"] or "" for row in rows}) != 1
        or len({row["payment_method"] for row in rows}) != 1
        or (not identified and len({row["product_id"] for row in rows}) != len(rows))
        or (any(value is not None for value in linked_ids) and not identified)
    ):
        raise HTTPException(status_code=409, detail="This old sale record cannot be edited yet. Please check it first.")
    return rows


@router.get("/purchase-order/{order_id}")
def get_grocery_purchase_order_by_id(
    order_id: int,
    branch_id: str = Query(DEFAULT_GROCERY_BRANCH_ID),
    db: Session = Depends(get_db),
    current_user: User = Depends(require_grocery),
):
    require_grocery_branch(branch_id, current_user)
    header = db.query(GroceryPurchaseOrder).filter_by(id=order_id, branch_id=branch_id).first()
    if not header:
        raise HTTPException(status_code=404, detail="Stock In order not found.")
    if header.status != "active":
        raise HTTPException(status_code=409, detail="This Stock In was not found. It may have been deleted.")
    rows = list_grocery_purchases(branch_id=branch_id, limit=None, purchase_order_no=None,
                                   order_id=order_id, date_from=None, date_to=None, db=db, current_user=current_user)
    count = db.query(GroceryPurchase.id).filter_by(branch_id=branch_id, order_id=order_id).count()
    if not rows or len(rows) != count or any(row["purchase_order_no"] != header.order_no for row in rows):
        raise HTTPException(status_code=409, detail="This old Stock In record cannot be edited yet. Please check it first.")
    for row in rows:
        row["order_version"] = header.version
        row["order_status"] = header.status
    return rows


@router.get("/sale-order/{order_id}")
def get_grocery_sale_order_by_id(
    order_id: int,
    branch_id: str = Query(DEFAULT_GROCERY_BRANCH_ID),
    db: Session = Depends(get_db),
    current_user: User = Depends(require_grocery),
):
    require_grocery_branch(branch_id, current_user)
    header = db.query(GrocerySaleOrder).filter_by(id=order_id, branch_id=branch_id).first()
    if not header:
        raise HTTPException(status_code=404, detail="Sale order not found.")
    if header.status != "active":
        raise HTTPException(status_code=409, detail="This sale was not found. It may have been deleted.")
    rows = list_grocery_sales(branch_id=branch_id, limit=None, sale_order_no=None,
                              order_id=order_id, date_from=None, date_to=None, db=db, current_user=current_user)
    count = db.query(GrocerySale.id).filter_by(branch_id=branch_id, order_id=order_id).count()
    if not rows or len(rows) != count or any(row["sale_order_no"] != header.order_no for row in rows):
        raise HTTPException(status_code=409, detail="This old sale record cannot be edited yet. Please check it first.")
    for row in rows:
        row["order_version"] = header.version
        row["order_status"] = header.status
    return rows


@router.put("/purchase-order/{order_id}")
def replace_grocery_purchase_order_by_id(
    order_id: int,
    payload: schemas.PurchaseBatchCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_grocery),
):
    rows = get_grocery_purchase_order_by_id(order_id, payload.branch_id, db, current_user)
    return replace_grocery_purchase_batch(rows[0]["purchase_order_no"], payload, db, current_user)


@router.put("/sale-order/{order_id}")
def replace_grocery_sale_order_by_id(
    order_id: int,
    payload: schemas.SaleBatchCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_grocery),
):
    rows = get_grocery_sale_order_by_id(order_id, payload.branch_id, db, current_user)
    return replace_grocery_sale_batch(rows[0]["sale_order_no"], payload, db, current_user)


@router.get("/movements", response_model=List[schemas.MovementOut])
def list_grocery_movements(
    branch_id: str = Query(DEFAULT_GROCERY_BRANCH_ID),
    limit: int = Query(100, ge=1, le=2000),
    db: Session = Depends(get_db),
    current_user: User = Depends(require_grocery),
):
    """List stock movement ledger for audit."""
    require_grocery_branch(branch_id, current_user)
    sql = text("""
        SELECT 
            m.id, m.branch_id, m.product_id, prod.name as product_name,
            prod.sku_code as stock_code, c.name as category_name,
            prod.units_per_box,
            COALESCE(prod.unit_mode, CASE WHEN prod.units_per_box > 1 THEN 'BOTH' ELSE 'PIECE' END) as unit_mode,
            m.ref_type, m.ref_id, m.qty_change, m.balance_after, m.created_by, m.reason, m.created_at,
            prod.image_url as image_url, prod.image_urls as image_urls
        FROM grocery.grocery_stock_movements m
        JOIN grocery.grocery_products prod ON m.product_id = prod.id
        LEFT JOIN grocery.grocery_categories c ON prod.category_id = c.id
        WHERE m.branch_id = :branch_id
        ORDER BY m.id DESC
        LIMIT :limit;
    """)
    rows = db.execute(sql, {"branch_id": branch_id, "limit": limit}).fetchall()
    return [
        {
            "id": r.id,
            "branch_id": r.branch_id,
            "product_id": r.product_id,
            "stock_code": r.stock_code,
            "product_name": r.product_name,
            "category_name": r.category_name,
            "units_per_box": r.units_per_box,
            "unit_mode": _resolve_unit_mode(r.unit_mode, r.units_per_box),
            "ref_type": r.ref_type,
            "ref_id": r.ref_id,
            "qty_change": r.qty_change,
            "balance_after": r.balance_after,
            "created_by": r.created_by,
            "reason": r.reason,
            "image_url": r.image_url,
            "image_urls": _normalize_image_urls(r.image_urls),
            "created_at": _iso(r.created_at),
        }
        for r in rows
    ]


# --- CLOUDFLARE R2 IMAGE STORAGE & SERVING ENDPOINTS ---

ALLOWED_IMAGE_FOLDERS = {"sales", "purchases", "products", "costs", "inventory", "general"}


def _has_valid_image_magic_bytes(data: bytes, content_type: str) -> bool:
    if content_type == "image/jpeg":
        return data.startswith(b"\xff\xd8\xff")
    if content_type == "image/png":
        return data.startswith(b"\x89PNG\r\n\x1a\n")
    if content_type == "image/gif":
        return data.startswith(b"GIF87a") or data.startswith(b"GIF89a")
    if content_type == "image/webp":
        return len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP"
    return False


async def _read_validated_image_upload(file: UploadFile) -> tuple[bytes, str, str]:
    content_type = (file.content_type or "").split(";")[0].strip().lower()
    if content_type not in ALLOWED_IMAGE_TYPES:
        raise HTTPException(status_code=400, detail="Invalid format. Allowed: JPG, PNG, WEBP, GIF.")

    chunks: list[bytes] = []
    total_read = 0
    chunk_size = 512 * 1024
    while True:
        chunk = await file.read(chunk_size)
        if not chunk:
            break
        total_read += len(chunk)
        if total_read > MAX_IMAGE_BYTES:
            raise HTTPException(status_code=400, detail="Image size exceeds 10 MB limit.")
        chunks.append(chunk)
    contents = b"".join(chunks)
    if not contents or not _has_valid_image_magic_bytes(contents, content_type):
        raise HTTPException(status_code=400, detail="Uploaded file content does not match a valid image format.")
    return contents, content_type, ALLOWED_IMAGE_TYPES[content_type]


def _upload_image_bytes_to_r2(contents: bytes, r2_key: str, content_type: str) -> None:
    storage = get_storage_service()
    if not storage.is_configured:
        raise HTTPException(status_code=500, detail="Cloudflare R2 is not configured.")
    if not storage.upload_file_bytes(contents, r2_key, content_type=content_type):
        raise HTTPException(status_code=500, detail="Failed to upload image to R2.")


def _sanitize_product_slug(sku_code: Optional[str], product_id: int) -> str:
    raw = (sku_code or "").strip().lower()
    cleaned = re.sub(r"[^a-z0-9._-]+", "_", raw).strip("._-")
    if not cleaned or not cleaned[0].isalnum():
        return f"prod_{product_id}"
    return cleaned[:64]


@router.post("/upload-image")
async def upload_grocery_image(
    file: UploadFile = File(...),
    folder: str = Query("general"),
):
    """Upload a compressed photo directly to Cloudflare R2 and return its serving URL."""
    safe_folder = folder.strip().lower()
    if safe_folder not in ALLOWED_IMAGE_FOLDERS:
        raise HTTPException(status_code=400, detail="Invalid image folder.")

    contents, content_type, ext = await _read_validated_image_upload(file)
    filename = f"{uuid.uuid4().hex[:12]}{ext}"
    r2_key = f"grocery/{safe_folder}/{filename}"
    _upload_image_bytes_to_r2(contents, r2_key, content_type)

    return {
        "url": f"/api/grocery/images/{safe_folder}/{filename}",
        "key": r2_key,
    }


@media_router.get("/images/{folder}/{filename}")
def get_grocery_image(
    folder: str,
    filename: str,
    exp: int | None = Query(None),
    sig: str | None = Query(None),
):
    """Stream an image stored in Cloudflare R2 under grocery/{folder}/{filename}."""
    safe_folder = folder.strip().lower()
    if safe_folder not in ALLOWED_IMAGE_FOLDERS or ".." in filename or not _SAFE_FILENAME_RE.fullmatch(filename):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid image path")
    if not verify_media_signature(f"/api/grocery/images/{safe_folder}/{filename}", exp, sig):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Invalid or expired image signature",
        )
    storage = get_storage_service()
    r2_key = f"grocery/{safe_folder}/{filename}"
    res = storage.download_file_bytes(r2_key)
    if res is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Image not found",
        )
    data, content_type = res
    return Response(
        content=data,
        media_type=content_type,
        headers={"Cache-Control": "private, max-age=3600"},
    )


# 1. Product Photos (Multiple photos with cover photo selection)
@router.post("/products/{product_id}/images")
async def upload_product_image(
    product_id: int,
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
):
    """Upload a product photo to Cloudflare R2 and attach to product."""
    product = db.query(GroceryProduct).filter(GroceryProduct.id == product_id).first()
    if not product:
        raise HTTPException(status_code=404, detail="Product not found")

    contents, content_type, ext = await _read_validated_image_upload(file)
    file_id = uuid.uuid4().hex[:12]
    code_slug = _sanitize_product_slug(product.sku_code, product.id)
    filename = f"{code_slug}_{file_id}{ext}"
    r2_key = f"grocery/products/{filename}"
    _upload_image_bytes_to_r2(contents, r2_key, content_type)

    new_url = f"/api/grocery/images/products/{filename}"
    current_urls = list(product.image_urls or [])
    if new_url not in current_urls:
        current_urls.append(new_url)
    product.image_urls = current_urls
    if not product.image_url or product.image_url not in current_urls:
        product.image_url = current_urls[0]
    db.commit()
    db.refresh(product)
    return {"image_url": product.image_url, "image_urls": product.image_urls}


@router.put("/products/{product_id}/cover-image")
def set_product_cover_image(
    product_id: int,
    image_url: str = Query(...),
    db: Session = Depends(get_db),
):
    """Set the primary display/cover photo for a product."""
    product = db.query(GroceryProduct).filter(GroceryProduct.id == product_id).first()
    if not product:
        raise HTTPException(status_code=404, detail="Product not found")
    _set_record_cover_image(product, image_url)
    db.commit()
    db.refresh(product)
    return {"image_url": product.image_url, "image_urls": product.image_urls}


@router.delete("/products/{product_id}/images")
def delete_product_image(
    product_id: int,
    image_url: str = Query(...),
    db: Session = Depends(get_db),
):
    """Remove a photo from a product and delete from Cloudflare R2."""
    product = db.query(GroceryProduct).filter(GroceryProduct.id == product_id).first()
    if not product:
        raise HTTPException(status_code=404, detail="Product not found")
    _delete_record_image(product, image_url, "products")
    db.commit()
    db.refresh(product)
    return {"image_url": product.image_url, "image_urls": product.image_urls}


# 2. Purchase Photos (Invoices, delivery cargo slips, receipts)
@router.post("/purchases/{purchase_id}/images")
async def upload_purchase_image(
    purchase_id: int,
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    current_user: User = Depends(require_grocery),
):
    """Upload a purchase receipt / cargo slip photo to Cloudflare R2."""
    _lock_headers_for_line_ids(db, "purchase", [purchase_id], current_user)
    purchase = db.query(GroceryPurchase).filter(GroceryPurchase.id == purchase_id).populate_existing().first()
    if not purchase:
        raise HTTPException(status_code=404, detail="Purchase record not found")
    require_grocery_branch(purchase.branch_id, current_user)
    _require_unambiguous_legacy_order(db, purchase)

    contents, content_type, ext = await _read_validated_image_upload(file)
    file_id = uuid.uuid4().hex[:12]
    filename = f"purchase_{purchase_id}_{file_id}{ext}"
    r2_key = f"grocery/purchases/{filename}"
    _upload_image_bytes_to_r2(contents, r2_key, content_type)

    new_url = f"/api/grocery/images/purchases/{filename}"
    current_urls = list(purchase.image_urls or [])
    if new_url not in current_urls:
        current_urls.append(new_url)
    purchase.image_urls = current_urls
    if not purchase.image_url or purchase.image_url not in current_urls:
        purchase.image_url = current_urls[0]
    _touch_order_header(db, purchase, current_user)
    db.commit()
    db.refresh(purchase)
    return {
        "image_url": purchase.image_url,
        "image_urls": purchase.image_urls,
        "purchase_image_url": purchase.image_url,
        "purchase_image_urls": purchase.image_urls,
    }


@router.put("/purchases/{purchase_id}/cover-image")
def set_purchase_cover_image(
    purchase_id: int,
    image_url: str = Query(...),
    db: Session = Depends(get_db),
    current_user: User = Depends(require_grocery),
):
    """Set the primary receipt photo for a purchase."""
    _lock_headers_for_line_ids(db, "purchase", [purchase_id], current_user)
    purchase = db.query(GroceryPurchase).filter(GroceryPurchase.id == purchase_id).populate_existing().first()
    if not purchase:
        raise HTTPException(status_code=404, detail="Purchase record not found")
    require_grocery_branch(purchase.branch_id, current_user)
    _require_unambiguous_legacy_order(db, purchase)
    _set_record_cover_image(purchase, image_url)
    _touch_order_header(db, purchase, current_user)
    db.commit()
    db.refresh(purchase)
    return {
        "image_url": purchase.image_url,
        "image_urls": purchase.image_urls,
        "purchase_image_url": purchase.image_url,
        "purchase_image_urls": purchase.image_urls,
    }


@router.delete("/purchases/{purchase_id}/images")
def delete_purchase_image(
    purchase_id: int,
    image_url: str = Query(...),
    db: Session = Depends(get_db),
    current_user: User = Depends(require_grocery),
):
    """Remove a photo from a purchase record."""
    _lock_headers_for_line_ids(db, "purchase", [purchase_id], current_user)
    purchase = db.query(GroceryPurchase).filter(GroceryPurchase.id == purchase_id).populate_existing().first()
    if not purchase:
        raise HTTPException(status_code=404, detail="Purchase record not found")
    require_grocery_branch(purchase.branch_id, current_user)
    _require_unambiguous_legacy_order(db, purchase)
    _delete_record_image(purchase, image_url, "purchases")
    _touch_order_header(db, purchase, current_user)
    db.commit()
    db.refresh(purchase)
    return {
        "image_url": purchase.image_url,
        "image_urls": purchase.image_urls,
        "purchase_image_url": purchase.image_url,
        "purchase_image_urls": purchase.image_urls,
    }


# 3. Inventory Photos (Stock audit, shelf arrangement, batch verification)
@router.post("/inventory/{product_id}/images")
async def upload_inventory_image(
    product_id: int,
    branch_id: str = Query(DEFAULT_GROCERY_BRANCH_ID),
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    current_user: User = Depends(require_grocery),
):
    """Upload an inventory condition/audit photo to Cloudflare R2."""
    require_grocery_branch(branch_id, current_user)
    if db.query(GroceryProduct.id).filter(GroceryProduct.id == product_id).first() is None:
        raise HTTPException(status_code=404, detail="Product not found")
    contents, content_type, ext = await _read_validated_image_upload(file)
    inv = _get_or_init_inventory(db, branch_id, product_id)

    file_id = uuid.uuid4().hex[:12]
    filename = f"inv_{product_id}_{file_id}{ext}"
    r2_key = f"grocery/inventory/{filename}"
    _upload_image_bytes_to_r2(contents, r2_key, content_type)

    new_url = f"/api/grocery/images/inventory/{filename}"
    current_urls = list(inv.image_urls or [])
    if new_url not in current_urls:
        current_urls.append(new_url)
    inv.image_urls = current_urls
    if not inv.image_url or inv.image_url not in current_urls:
        inv.image_url = current_urls[0]
    db.commit()
    db.refresh(inv)
    return {
        "image_url": inv.image_url,
        "image_urls": inv.image_urls,
        "inventory_image_url": inv.image_url,
        "inventory_image_urls": inv.image_urls,
    }


@router.put("/inventory/{product_id}/cover-image")
def set_inventory_cover_image(
    product_id: int,
    branch_id: str = Query(DEFAULT_GROCERY_BRANCH_ID),
    image_url: str = Query(...),
    db: Session = Depends(get_db),
    current_user: User = Depends(require_grocery),
):
    """Set the primary audit photo for an inventory item."""
    require_grocery_branch(branch_id, current_user)
    inv = db.query(GroceryInventory).filter(
        GroceryInventory.branch_id == branch_id,
        GroceryInventory.product_id == product_id
    ).first()
    if not inv:
        raise HTTPException(status_code=404, detail="Inventory record not found")
    _set_record_cover_image(inv, image_url)
    db.commit()
    db.refresh(inv)
    return {
        "image_url": inv.image_url,
        "image_urls": inv.image_urls,
        "inventory_image_url": inv.image_url,
        "inventory_image_urls": inv.image_urls,
    }


@router.delete("/inventory/{product_id}/images")
def delete_inventory_image(
    product_id: int,
    branch_id: str = Query(DEFAULT_GROCERY_BRANCH_ID),
    image_url: str = Query(...),
    db: Session = Depends(get_db),
    current_user: User = Depends(require_grocery),
):
    """Remove a photo from an inventory record."""
    require_grocery_branch(branch_id, current_user)
    inv = db.query(GroceryInventory).filter(
        GroceryInventory.branch_id == branch_id,
        GroceryInventory.product_id == product_id
    ).first()
    if not inv:
        raise HTTPException(status_code=404, detail="Inventory record not found")
    _delete_record_image(inv, image_url, "inventory")
    db.commit()
    db.refresh(inv)
    return {
        "image_url": inv.image_url,
        "image_urls": inv.image_urls,
        "inventory_image_url": inv.image_url,
        "inventory_image_urls": inv.image_urls,
    }


# ==========================================
# General Cost & Expense Management
# ==========================================

@router.get("/general-costs", response_model=List[schemas.GeneralCostOut])
def list_grocery_general_costs(
    branch_id: str = Query(DEFAULT_GROCERY_BRANCH_ID),
    date_from: Optional[date] = Query(None),
    date_to: Optional[date] = Query(None),
    category: Optional[str] = Query(None),
    payment_method: Optional[str] = Query(None),
    limit: int = Query(500, ge=1, le=2000),
    db: Session = Depends(get_db),
    current_user: User = Depends(require_grocery),
):
    """List general costs and operational expenses for a branch."""
    require_grocery_branch(branch_id, current_user)
    _validate_date_range(date_from, date_to)
    query = db.query(GroceryGeneralCost).filter(GroceryGeneralCost.branch_id == branch_id)
    if date_from:
        query = query.filter(GroceryGeneralCost.cost_date >= date_from)
    if date_to:
        query = query.filter(GroceryGeneralCost.cost_date <= date_to)
    if category:
        query = query.filter(GroceryGeneralCost.category == category)
    if payment_method:
        query = query.filter(func.lower(GroceryGeneralCost.payment_method) == payment_method.strip().lower())

    return (
        query.order_by(GroceryGeneralCost.cost_date.desc(), GroceryGeneralCost.id.desc())
        .limit(limit)
        .all()
    )


@router.post("/general-costs", response_model=schemas.GeneralCostOut, status_code=status.HTTP_201_CREATED)
def create_grocery_general_cost(
    payload: schemas.GeneralCostCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_grocery),
    idempotency_key: IdempotencyKeyHeader = None,
):
    """Record a general cost/expense entry."""
    require_grocery_branch(payload.branch_id, current_user)

    def _exec():
        clean_urls = _clean_image_urls(payload.image_urls)
        primary_img = _safe_image_url(payload.image_url) or (clean_urls[0] if clean_urls else None)
        cost = GroceryGeneralCost(
            branch_id=payload.branch_id,
            cost_date=payload.cost_date,
            category=payload.category.strip(),
            amount=payload.amount,
            payment_method=payload.payment_method.strip() or "Cash",
            description=payload.description.strip() if payload.description else None,
            operator_name=payload.operator_name.strip() if payload.operator_name else None,
            image_url=primary_img,
            image_urls=clean_urls,
        )
        db.add(cost)
        db.flush()
        db.refresh(cost)
        return schemas.GeneralCostOut.model_validate(cost)

    try:
        return run_idempotent(
            db,
            branch_id=payload.branch_id,
            user_id=str(current_user.id),
            endpoint="POST /api/grocery/general-costs",
            idempotency_key=idempotency_key,
            payload=payload,
            fn=_exec,
        )
    except HTTPException:
        db.rollback()
        raise
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(status_code=400, detail="Invalid branch or reference for general cost.") from exc


@router.put("/general-costs/{cost_id}", response_model=schemas.GeneralCostOut)
def update_grocery_general_cost(
    cost_id: int,
    payload: schemas.GeneralCostUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_grocery),
):
    """Update a general cost entry."""
    cost = _lock_versioned_row(
        db,
        GroceryGeneralCost,
        cost_id,
        payload.expected_version,
        code="EXPENSE_CHANGED",
        not_found_detail="General cost record not found",
        conflict_message="This expense was updated by someone else. Refresh and try again.",
    )
    require_grocery_branch(cost.branch_id, current_user)

    if payload.cost_date is not None:
        cost.cost_date = payload.cost_date
    if payload.category is not None:
        cost.category = payload.category.strip()
    if payload.amount is not None:
        cost.amount = payload.amount
    if payload.payment_method is not None:
        cost.payment_method = payload.payment_method.strip() or "Cash"
    if payload.description is not None:
        cost.description = payload.description.strip() if payload.description else None
    if payload.operator_name is not None:
        cost.operator_name = payload.operator_name.strip() if payload.operator_name else None
    if payload.image_urls is not None:
        clean_urls = _clean_image_urls(payload.image_urls)
        cost.image_urls = clean_urls
        cost.image_url = _safe_image_url(payload.image_url) or (clean_urls[0] if clean_urls else None)
    elif "image_url" in payload.model_fields_set:
        cost.image_url = _safe_image_url(payload.image_url)
        if payload.image_url is None:
            cost.image_urls = []

    cost.version = int(getattr(cost, "version", 1) or 1) + 1
    db.commit()
    db.refresh(cost)
    return cost


@router.post("/general-costs/{cost_id}/images")
async def upload_general_cost_image(
    cost_id: int,
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    current_user: User = Depends(require_grocery),
):
    """Upload a receipt/expense invoice photo to Cloudflare R2."""
    cost = db.query(GroceryGeneralCost).filter(GroceryGeneralCost.id == cost_id).first()
    if not cost:
        raise HTTPException(status_code=404, detail="General cost record not found")
    require_grocery_branch(cost.branch_id, current_user)

    contents, content_type, ext = await _read_validated_image_upload(file)
    file_id = uuid.uuid4().hex[:12]
    filename = f"cost_{cost_id}_{file_id}{ext}"
    r2_key = f"grocery/costs/{filename}"
    _upload_image_bytes_to_r2(contents, r2_key, content_type)

    new_url = f"/api/grocery/images/costs/{filename}"
    current_urls = list(cost.image_urls or [])
    if new_url not in current_urls:
        current_urls.append(new_url)
    cost.image_urls = current_urls
    if not cost.image_url or cost.image_url not in current_urls:
        cost.image_url = current_urls[0]
    db.commit()
    db.refresh(cost)
    return {
        "image_url": cost.image_url,
        "image_urls": cost.image_urls,
    }


@router.put("/general-costs/{cost_id}/cover-image")
def set_general_cost_cover_image(
    cost_id: int,
    image_url: str = Query(...),
    db: Session = Depends(get_db),
    current_user: User = Depends(require_grocery),
):
    """Set the primary receipt photo for a general cost entry."""
    cost = db.query(GroceryGeneralCost).filter(GroceryGeneralCost.id == cost_id).first()
    if not cost:
        raise HTTPException(status_code=404, detail="General cost record not found")
    require_grocery_branch(cost.branch_id, current_user)
    _set_record_cover_image(cost, image_url)
    db.commit()
    db.refresh(cost)
    return {
        "image_url": cost.image_url,
        "image_urls": cost.image_urls,
    }


@router.delete("/general-costs/{cost_id}/images")
def delete_general_cost_image(
    cost_id: int,
    image_url: str = Query(...),
    db: Session = Depends(get_db),
    current_user: User = Depends(require_grocery),
):
    """Remove a photo from a general cost record."""
    cost = db.query(GroceryGeneralCost).filter(GroceryGeneralCost.id == cost_id).first()
    if not cost:
        raise HTTPException(status_code=404, detail="General cost record not found")
    require_grocery_branch(cost.branch_id, current_user)
    _delete_record_image(cost, image_url, "costs")
    db.commit()
    db.refresh(cost)
    return {
        "image_url": cost.image_url,
        "image_urls": cost.image_urls,
    }


@router.delete("/general-costs/{cost_id}")
def delete_grocery_general_cost(
    cost_id: int,
    expected_version: Optional[int] = Query(default=None, ge=1),
    db: Session = Depends(get_db),
    current_user: User = Depends(require_grocery),
):
    """Delete a general cost entry."""
    cost = _lock_versioned_row(
        db,
        GroceryGeneralCost,
        cost_id,
        expected_version,
        code="EXPENSE_CHANGED",
        not_found_detail="General cost record not found",
        conflict_message="This expense was updated by someone else. Refresh before deleting.",
    )
    require_grocery_branch(cost.branch_id, current_user)
    db.delete(cost)
    db.commit()
    return {"status": "ok", "deleted_id": cost_id}


# ==========================================
# Payment Reconciliation & Daily Closing
# ==========================================

def _compute_daily_cash_and_expenses(
    db: Session,
    branch_id: str,
    target_date: date,
    prefetched_sales: list[GrocerySale] | None = None,
) -> dict:
    """Single source of truth for daily system sales by payment method and expenses."""
    sales = (
        prefetched_sales
        if prefetched_sales is not None
        else db.query(GrocerySale)
        .filter(GrocerySale.branch_id == branch_id, GrocerySale.sale_date == target_date)
        .all()
    )
    system_cash_sales = Decimal("0.00")
    system_online_sales = Decimal("0.00")
    system_online_by_method: dict[str, Decimal] = {}
    canonical_labels: dict[str, str] = {}

    for s in sales:
        pm = (s.payment_method or "Cash").strip() or "Cash"
        pm_key = pm.lower()
        amt = max(Decimal("0.00"), Decimal(str(s.paid_amount or 0)))
        if pm_key == "cash":
            system_cash_sales += amt
        else:
            system_online_sales += amt
            label = canonical_labels.setdefault(pm_key, pm)
            system_online_by_method[label] = system_online_by_method.get(label, Decimal("0.00")) + amt

    system_total_sales = system_cash_sales + system_online_sales

    costs = (
        db.query(GroceryGeneralCost)
        .filter(GroceryGeneralCost.branch_id == branch_id, GroceryGeneralCost.cost_date == target_date)
        .all()
    )
    cash_expenses = Decimal("0.00")
    online_expenses = Decimal("0.00")
    online_expenses_by_method: dict[str, Decimal] = {}
    for c in costs:
        cpm = (c.payment_method or "Cash").strip() or "Cash"
        cpm_key = cpm.lower()
        camt = Decimal(str(c.amount or 0))
        if cpm_key == "cash":
            cash_expenses += camt
        else:
            online_expenses += camt
            label = canonical_labels.setdefault(cpm_key, cpm)
            online_expenses_by_method[label] = online_expenses_by_method.get(label, Decimal("0.00")) + camt

    total_expenses = cash_expenses + online_expenses
    expected_cash_drawer = system_cash_sales - cash_expenses

    return {
        "closing_date": target_date,
        "branch_id": branch_id,
        "system_cash_sales": system_cash_sales,
        "system_online_sales": system_online_sales,
        "system_online_by_method": {k: float(v) for k, v in system_online_by_method.items()},
        "system_total_sales": system_total_sales,
        "cash_expenses": cash_expenses,
        "online_expenses": online_expenses,
        "online_expenses_by_method": {k: float(v) for k, v in online_expenses_by_method.items()},
        "total_expenses": total_expenses,
        "expected_cash_drawer": expected_cash_drawer,
    }


@router.get("/closings/preview", response_model=schemas.DailyClosingPreviewOut)
def get_daily_closing_preview(
    closing_date: Optional[date] = Query(None),
    branch_id: str = Query(DEFAULT_GROCERY_BRANCH_ID),
    db: Session = Depends(get_db),
    current_user: User = Depends(require_grocery),
):
    """Calculate system sales by payment method and general expenses for a given date."""
    require_grocery_branch(branch_id, current_user)
    target_date = closing_date or date.today()
    return schemas.DailyClosingPreviewOut(**_compute_daily_cash_and_expenses(db, branch_id, target_date))


def _apply_closing_fields(
    closing: GroceryDailyClosing,
    summary: dict,
    starting_cash: Decimal,
    cash_total: Decimal,
    online_total: Decimal,
    operator_name: Optional[str] = None,
    cash_breakdown: Optional[dict] = None,
    online_breakdown: Optional[dict] = None,
    notes: Optional[str] = None,
    update_operator: bool = True,
    update_breakdowns: bool = True,
    update_notes: bool = True,
) -> None:
    sys_cash = summary["system_cash_sales"]
    sys_online = summary["system_online_sales"]
    sys_total = summary["system_total_sales"]
    cash_exp = summary["cash_expenses"]
    online_exp = summary["online_expenses"]
    tot_exp = summary["total_expenses"]

    expected_cash = starting_cash + sys_cash - cash_exp
    expected_online = sys_online - online_exp
    cash_diff = cash_total - expected_cash
    online_diff = online_total - expected_online
    total_diff = cash_diff + online_diff
    total_counted = cash_total + online_total

    closing.starting_cash = starting_cash
    if update_operator:
        closing.operator_name = operator_name
    if update_breakdowns and cash_breakdown is not None:
        closing.cash_breakdown = cash_breakdown
    closing.cash_total = cash_total
    if update_breakdowns and online_breakdown is not None:
        closing.online_breakdown = online_breakdown
    closing.online_total = online_total
    closing.total_counted = total_counted
    closing.system_cash_sales = sys_cash
    closing.system_online_sales = sys_online
    closing.system_total_sales = sys_total
    closing.cash_expenses = cash_exp
    closing.online_expenses = online_exp
    closing.total_expenses = tot_exp
    closing.expected_cash = expected_cash
    closing.cash_difference = cash_diff
    closing.online_difference = online_diff
    closing.total_difference = total_diff
    if update_notes:
        closing.notes = notes


@router.post("/daily-closings", response_model=schemas.DailyClosingOut, status_code=status.HTTP_201_CREATED)
def create_daily_closing(
    payload: schemas.DailyClosingCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_grocery),
    idempotency_key: IdempotencyKeyHeader = None,
):
    """Save daily payment reconciliation / cash count record."""
    require_grocery_branch(payload.branch_id, current_user)

    def _exec():
        summary = _compute_daily_cash_and_expenses(db, payload.branch_id, payload.closing_date)
        starting_cash = Decimal(str(payload.starting_cash or 0))
        cash_total = Decimal(str(payload.cash_total))
        online_total = Decimal(str(payload.online_total))

        # Enforce strictly 1 closing record per day per branch (Upsert)
        is_pg = bool(db.bind and db.bind.dialect.name == "postgresql")
        ex_q = db.query(GroceryDailyClosing).filter(
            GroceryDailyClosing.branch_id == payload.branch_id,
            GroceryDailyClosing.closing_date == payload.closing_date,
        )
        if is_pg:
            ex_q = ex_q.with_for_update()
        existing = ex_q.first()
        if existing:
            current_ver = int(getattr(existing, "version", 1) or 1)
            if payload.expected_version is None:
                if get_settings().grocery_require_client_version:
                    raise HTTPException(
                        status_code=428,
                        detail={
                            "code": "VERSION_REQUIRED",
                            "message": "Please update or refresh the app before overwriting a daily closing.",
                            "current_version": current_ver,
                        },
                    )
                logger.warning("Legacy grocery daily-closing upsert without expected_version (date=%s)", payload.closing_date)
            elif current_ver != payload.expected_version:
                raise HTTPException(
                    status_code=409,
                    detail={
                        "code": "CLOSING_CHANGED",
                        "message": "Daily closing was updated by someone else. Refresh and try again.",
                        "current_version": current_ver,
                    },
                )
            _apply_closing_fields(
                existing,
                summary,
                starting_cash,
                cash_total,
                online_total,
                operator_name=payload.operator_name,
                cash_breakdown=payload.cash_breakdown,
                online_breakdown=payload.online_breakdown,
                notes=payload.notes,
            )
            existing.version = current_ver + 1
            db.flush()
            db.refresh(existing)
            return schemas.DailyClosingOut.model_validate(existing)

        closing = GroceryDailyClosing(
            branch_id=payload.branch_id,
            closing_date=payload.closing_date,
        )
        _apply_closing_fields(
            closing,
            summary,
            starting_cash,
            cash_total,
            online_total,
            operator_name=payload.operator_name,
            cash_breakdown=payload.cash_breakdown,
            online_breakdown=payload.online_breakdown,
            notes=payload.notes,
        )
        try:
            with db.begin_nested():
                db.add(closing)
                db.flush()
            db.refresh(closing)
            return schemas.DailyClosingOut.model_validate(closing)
        except IntegrityError as exc:
            existing_q = db.query(GroceryDailyClosing).filter(
                GroceryDailyClosing.branch_id == payload.branch_id,
                GroceryDailyClosing.closing_date == payload.closing_date,
            )
            if is_pg:
                existing_q = existing_q.with_for_update()
            existing = existing_q.first()
            if not existing:
                raise HTTPException(status_code=400, detail="Invalid branch or daily closing payload.") from exc
            _apply_closing_fields(
                existing,
                summary,
                starting_cash,
                cash_total,
                online_total,
                operator_name=payload.operator_name,
                cash_breakdown=payload.cash_breakdown,
                online_breakdown=payload.online_breakdown,
                notes=payload.notes,
            )
            db.flush()
            db.refresh(existing)
            return schemas.DailyClosingOut.model_validate(existing)

    return run_idempotent(
        db,
        branch_id=payload.branch_id,
        user_id=str(current_user.id),
        endpoint="POST /api/grocery/daily-closings",
        idempotency_key=idempotency_key,
        payload=payload,
        fn=_exec,
    )


@router.get("/daily-closings", response_model=List[schemas.DailyClosingOut])
def list_daily_closings(
    branch_id: str = Query(DEFAULT_GROCERY_BRANCH_ID),
    date_from: Optional[date] = Query(None),
    date_to: Optional[date] = Query(None),
    limit: int = Query(500, ge=1, le=2000),
    db: Session = Depends(get_db),
    current_user: User = Depends(require_grocery),
):
    """List historical daily closing and cash count records."""
    require_grocery_branch(branch_id, current_user)
    _validate_date_range(date_from, date_to)
    query = db.query(GroceryDailyClosing).filter(GroceryDailyClosing.branch_id == branch_id)
    if date_from:
        query = query.filter(GroceryDailyClosing.closing_date >= date_from)
    if date_to:
        query = query.filter(GroceryDailyClosing.closing_date <= date_to)
    return (
        query.order_by(GroceryDailyClosing.closing_date.desc(), GroceryDailyClosing.id.desc())
        .limit(limit)
        .all()
    )


@router.get("/daily-closings/{closing_id}", response_model=schemas.DailyClosingOut)
def get_daily_closing_by_id(
    closing_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_grocery),
):
    """Get detail of a specific daily closing record."""
    closing = db.query(GroceryDailyClosing).filter(GroceryDailyClosing.id == closing_id).first()
    if not closing:
        raise HTTPException(status_code=404, detail="Daily closing record not found")
    require_grocery_branch(closing.branch_id, current_user)
    return closing


@router.put("/daily-closings/{closing_id}", response_model=schemas.DailyClosingOut)
def update_daily_closing(
    closing_id: int,
    payload: schemas.DailyClosingUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_grocery),
):
    """Update an existing daily closing record."""
    closing = _lock_versioned_row(
        db,
        GroceryDailyClosing,
        closing_id,
        payload.expected_version,
        code="CLOSING_CHANGED",
        not_found_detail="Daily closing record not found",
        conflict_message="Daily closing was updated by someone else. Refresh and try again.",
    )
    require_grocery_branch(closing.branch_id, current_user)

    target_date = payload.closing_date or closing.closing_date
    branch_id = closing.branch_id
    if payload.closing_date is not None and payload.closing_date != closing.closing_date:
        conflict = (
            db.query(GroceryDailyClosing.id)
            .filter(
                GroceryDailyClosing.branch_id == branch_id,
                GroceryDailyClosing.closing_date == target_date,
                GroceryDailyClosing.id != closing_id,
            )
            .first()
        )
        if conflict:
            raise HTTPException(status_code=409, detail=f"Daily closing already exists for {target_date}")

    summary = _compute_daily_cash_and_expenses(db, branch_id, target_date)
    cash_total = Decimal(str(payload.cash_total)) if payload.cash_total is not None else closing.cash_total
    online_total = Decimal(str(payload.online_total)) if payload.online_total is not None else closing.online_total
    starting_cash = Decimal(str(payload.starting_cash)) if payload.starting_cash is not None else getattr(closing, "starting_cash", Decimal("0.00"))

    closing.closing_date = target_date
    _apply_closing_fields(
        closing,
        summary,
        starting_cash,
        cash_total,
        online_total,
        operator_name=payload.operator_name,
        cash_breakdown=payload.cash_breakdown,
        online_breakdown=payload.online_breakdown,
        notes=payload.notes,
        update_operator=payload.operator_name is not None,
        update_breakdowns=True,
        update_notes=payload.notes is not None,
    )

    closing.version = int(getattr(closing, "version", 1) or 1) + 1
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=409,
            detail=f"Daily closing conflict or invalid reference for {target_date}.",
        ) from exc
    db.refresh(closing)
    return closing


@router.delete("/daily-closings/{closing_id}")
def delete_daily_closing(
    closing_id: int,
    expected_version: Optional[int] = Query(default=None, ge=1),
    db: Session = Depends(get_db),
    current_user: User = Depends(require_grocery),
):
    """Delete a daily closing record."""
    closing = _lock_versioned_row(
        db,
        GroceryDailyClosing,
        closing_id,
        expected_version,
        code="CLOSING_CHANGED",
        not_found_detail="Daily closing record not found",
        conflict_message="Daily closing was updated by someone else. Refresh before deleting.",
    )
    require_grocery_branch(closing.branch_id, current_user)
    db.delete(closing)
    db.commit()
    return {"status": "ok", "deleted_id": closing_id}

