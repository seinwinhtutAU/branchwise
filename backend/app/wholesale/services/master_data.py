"""CRUD for global wholesale reference data."""

from pathlib import Path
from dataclasses import dataclass
from typing import TypeVar

from fastapi import HTTPException, status
from sqlalchemy import and_, func, or_
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, object_session, selectinload

from app.services import response_cache
from app.services.storage import get_storage_service
from app.wholesale.models.master_data import (
    WholesaleCarrier,
    WholesaleColor,
    WholesaleCustomer,
    WholesaleDestination,
    WholesalePlace,
    WholesaleProduct,
    WholesaleProductGroup,
    WholesaleProductIdentity,
    WholesaleProductStockCode,
    WholesaleReceivingGate,
    WholesaleSupplier,
)
from app.wholesale.models.entities import (
    AllocationEvent,
    CustomerOrder,
    CustomerOrderLine,
    ProductGroup,
    Receiving,
    ReceivingItem,
    ReceivingPackage,
    Shipment,
    ShipmentStop,
    StockTransfer,
    StockTransferLine,
    SupplierVoucher,
    SupplierVoucherLine,
    SupplyLink,
    WholesaleStockMovement,
    WholesalePayment,
    WholesaleWriteOff,
)
from app.wholesale.services.audit import record_audit_log
from app.wholesale.services.colors import (
    BUILTIN_COLOR_SYNONYMS,
    canonical_color_key,
    conversion_rates,
    parse_color_qty,
    validate_color_name,
)
from app.wholesale.services.shared import assert_expected_version

NamedModel = TypeVar(
    "NamedModel",
    WholesaleSupplier,
    WholesaleCustomer,
    WholesaleCarrier,
    WholesaleDestination,
    WholesalePlace,
    WholesaleReceivingGate,
    WholesaleProductGroup,
    WholesaleColor,
)

MAX_PRODUCT_GROUPS = 12
MAX_PRODUCT_GROUP_LENGTH = 60
MAX_STOCK_ALIASES = 20


@dataclass(frozen=True)
class StockCodeResolution:
    """The catalog row a code belongs to and its physical-product identity."""

    entered_code: str
    matched_product: WholesaleProduct | None
    canonical_product: WholesaleProduct | None
    identity_id: str | None


def normalize_product_groups(raw_groups, fallback: ProductGroup | str) -> list[str]:
    """Return distinct, compact product tags while retaining a useful legacy fallback."""
    groups: list[str] = []
    seen: set[str] = set()
    for raw in raw_groups or []:
        if not isinstance(raw, str):
            continue
        name = " ".join(raw.split())[:MAX_PRODUCT_GROUP_LENGTH]
        key = name.casefold()
        if name and key not in seen:
            groups.append(name)
            seen.add(key)
        if len(groups) >= MAX_PRODUCT_GROUPS:
            break
    fallback_name = group_name(fallback) or ProductGroup.OTHER.value
    return groups or [fallback_name]


def ensure_global_product_groups(db: Session, groups: list[str]) -> None:
    """Register every product group once so all products reuse one vocabulary."""
    for group in groups:
        # A single order can introduce several new products before the surrounding
        # transaction flushes.  SQLAlchemy queries do not necessarily include those
        # pending instances, so check them explicitly before issuing another INSERT.
        if any(
            isinstance(candidate, WholesaleProductGroup)
            and candidate.name.casefold() == group.casefold()
            for candidate in db.new
        ):
            continue
        existing = (
            db.query(WholesaleProductGroup)
            .filter(func.lower(WholesaleProductGroup.name) == group.casefold())
            .first()
        )
        if existing is None:
            db.add(WholesaleProductGroup(name=group, active=True))


def primary_product_group(groups: list[str], fallback: ProductGroup) -> ProductGroup:
    """Keep the transaction-line enum compatible with the product's selected tags."""
    known = {group.value: group for group in ProductGroup}
    selected = {group.casefold() for group in groups}
    if fallback.value in selected:
        return fallback
    return next((group for value, group in known.items() if value in selected), ProductGroup.OTHER)


def legacy_product_group(value: ProductGroup | str) -> ProductGroup:
    """Map a flexible inventory-group name to the legacy reporting enum."""
    raw = value.value if isinstance(value, ProductGroup) else str(value).strip().casefold()
    return next((group for group in ProductGroup if group.value == raw), ProductGroup.OTHER)


def group_name(value: ProductGroup | str | None) -> str:
    """Read both old enum fields and new flexible names safely."""
    if isinstance(value, ProductGroup):
        return value.value
    return str(value or "").strip()


def stored_inventory_group(row) -> str:
    """The actual inventory group for a historical or new operational row."""
    name = group_name(getattr(row, "inventory_group", "")) or group_name(row.product_group)
    # Keep the established API spelling for the four legacy groups.  Custom shared
    # names retain their library spelling.
    legacy = legacy_product_group(name)
    return legacy.value if legacy is not ProductGroup.OTHER or name.casefold() == "other" else name


def normalize_inventory_groups(raw_groups, fallback: ProductGroup | str) -> list[str]:
    """Clean a document's multi-select group list without duplicating buckets."""
    values = raw_groups if isinstance(raw_groups, list) else []
    values = values or [group_name(fallback)]
    groups: list[str] = []
    seen: set[str] = set()
    for value in values:
        name = group_name(value)
        key = name.casefold()
        if name and key not in seen:
            groups.append(name)
            seen.add(key)
    return groups or [group_name(fallback)]


def stored_inventory_groups(row) -> list[str]:
    """Selected group set, with a one-item fallback for every historical row."""
    return normalize_inventory_groups(
        getattr(row, "inventory_groups", None),
        stored_inventory_group(row),
    )


def transaction_product_group(
    product: WholesaleProduct | None, requested: ProductGroup | str
) -> str:
    """Use a requested group only when it belongs to this product's shared groups.

    Returning the product's stored spelling means ``lady`` and ``Lady`` cannot create
    separate inventory buckets.  Unknown products retain the typed group so a new
    catalog entry can be created from the document.
    """
    requested_name = group_name(requested)
    if product is None:
        return requested_name
    groups = product.product_groups or [product.product_group.value]
    return next(
        (group for group in groups if group.casefold() == requested_name.casefold()),
        groups[0],
    )


def transaction_product_groups(
    product: WholesaleProduct | None,
    requested_groups,
    fallback: ProductGroup | str,
) -> list[str]:
    """Preserve catalog spelling for supported groups, and allow requested groups."""
    requested = normalize_inventory_groups(requested_groups, fallback)
    if product is None:
        return requested
    supported = product.product_groups or [product.product_group.value]
    result: list[str] = []
    seen: set[str] = set()
    for group in requested:
        matched = next((known for known in supported if known.casefold() == group.casefold()), group)
        key = matched.casefold()
        if key not in seen:
            result.append(matched)
            seen.add(key)
    missing_from_product = [g for g in result if g.casefold() not in {s.casefold() for s in supported}]
    if missing_from_product:
        product.product_groups = list(supported) + missing_from_product
        session = object_session(product)
        if session is not None:
            ensure_global_product_groups(session, missing_from_product)
    return normalize_inventory_groups(result, supported[0])


def normalize_stock_aliases(
    raw_aliases, primary_code: str, *, max_aliases: int | None = MAX_STOCK_ALIASES
) -> list[str]:
    """Normalize the alternate labels which all resolve to one product."""
    aliases: list[str] = []
    seen = {primary_code.strip().casefold()}
    for raw in raw_aliases or []:
        if not isinstance(raw, str):
            continue
        code = raw.strip().upper()
        key = code.casefold()
        if code and len(code) <= 100 and key not in seen:
            aliases.append(code)
            seen.add(key)
        if max_aliases is not None and len(aliases) >= max_aliases:
            break
    return aliases


def normalize_display_stock_code(
    raw_code: str | None, primary_code: str, aliases: list[str]
) -> str:
    """Choose the label shown to people without changing the canonical stock key."""
    display_code = (raw_code or primary_code).strip().upper()
    valid_map = {primary_code.strip().upper(): primary_code.strip().upper()}
    for a in aliases:
        valid_map[a.strip().upper()] = a.strip().upper()
    if display_code not in valid_map:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "Display stock code must be the main stock code or one of its aliases",
        )
    return valid_map[display_code]


def display_stock_code_for(
    product: WholesaleProduct | None,
    requested: str | None,
    fallback: str,
    db: Session | None = None,
) -> str:
    """Resolve a transaction's display label, validating it against the catalog."""
    if product is None:
        return (requested or fallback).strip().upper()
    if db is not None:
        aliases = equivalent_stock_codes(db, product.stock_code)
    else:
        aliases = [product.stock_code] + [alias.stock_code for alias in product.stock_aliases]
        if getattr(product, "identity", None) is not None and getattr(product.identity, "members", None):
            for member in product.identity.members:
                aliases.append(member.stock_code)
                for alias in member.stock_aliases:
                    aliases.append(alias.stock_code)
    return normalize_display_stock_code(
        requested or fallback,
        product.stock_code,
        aliases,
    )


def product_for_stock_code(db: Session, stock_code: str) -> WholesaleProduct | None:
    """Find a catalog product from either its canonical code or an alias."""
    code = stock_code.strip()
    if not code:
        return None
    product = (
        db.query(WholesaleProduct)
        .filter(func.lower(WholesaleProduct.stock_code) == code.lower())
        .first()
    )
    if product is not None:
        return product
    return (
        db.query(WholesaleProduct)
        .join(WholesaleProductStockCode)
        .filter(func.lower(WholesaleProductStockCode.stock_code) == code.lower())
        .first()
    )


def ensure_product_identity(db: Session, product: WholesaleProduct) -> WholesaleProductIdentity:
    """Give a product its own identity before it is linked to anything else."""
    if product.identity is not None:
        return product.identity
    identity = WholesaleProductIdentity()
    db.add(identity)
    db.flush()
    product.identity = identity
    db.flush()
    identity.canonical_product_id = product.id
    db.flush()
    return identity


def resolve_stock_code(db: Session, stock_code: str) -> StockCodeResolution:
    """Resolve a typed code without changing the code stored on historical rows."""
    entered_code = stock_code.strip().upper()
    product = product_for_stock_code(db, entered_code)
    if product is None:
        return StockCodeResolution(entered_code, None, None, None)
    identity = product.identity
    if identity is None:
        return StockCodeResolution(entered_code, product, product, None)
    canonical = identity.canonical_product or product
    return StockCodeResolution(entered_code, product, canonical, identity.id)


def canonical_stock_code(db: Session, stock_code: str) -> str:
    """Stable logical key used for comparisons and aggregated inventory."""
    resolution = resolve_stock_code(db, stock_code)
    return resolution.canonical_product.stock_code if resolution.canonical_product is not None else resolution.entered_code


def stored_stock_code(db: Session, stock_code: str) -> str:
    """The owning catalog product's code, retained on new operational records."""
    resolution = resolve_stock_code(db, stock_code)
    return resolution.matched_product.stock_code if resolution.matched_product is not None else resolution.entered_code


def equivalent_stock_codes(db: Session, stock_code: str) -> list[str]:
    """Every stored code that represents the same physical product.

    We retain historical codes exactly as entered, so stock reads query this set rather
    than rewriting rows when two catalog products are linked.
    """
    resolution = resolve_stock_code(db, stock_code)
    if resolution.matched_product is None:
        return [resolution.entered_code]
    if resolution.identity_id is None:
        products = [resolution.matched_product]
    else:
        products = (
            db.query(WholesaleProduct)
            .options(selectinload(WholesaleProduct.stock_aliases))
            .filter(WholesaleProduct.identity_id == resolution.identity_id)
            .all()
        )
    return list({
        code
        for product in products
        for code in [product.stock_code, *(alias.stock_code for alias in product.stock_aliases)]
    })


def stock_code_identity_map(db: Session) -> dict[str, str]:
    """Map every registered code to the code shown for its product identity.

    Batch readers call this once instead of resolving one catalog product per
    transaction row.
    """
    products = (
        db.query(WholesaleProduct)
        .options(
            selectinload(WholesaleProduct.stock_aliases),
            selectinload(WholesaleProduct.identity).selectinload(
                WholesaleProductIdentity.canonical_product
            ),
        )
        .all()
    )
    result: dict[str, str] = {}
    for product in products:
        identity = product.identity
        canonical = (
            identity.canonical_product.stock_code
            if identity is not None and identity.canonical_product is not None
            else product.stock_code
        )
        for code in [product.stock_code, *(alias.stock_code for alias in product.stock_aliases)]:
            result[code.casefold()] = canonical
    return result


def is_product_active_for_code(db: Session, stock_code: str) -> bool:
    """Resolve `stock_code` through aliases/linked identities and check active status."""
    resolution = resolve_stock_code(db, stock_code)
    if resolution.canonical_product is not None and not resolution.canonical_product.active:
        return False
    if resolution.matched_product is not None and not resolution.matched_product.active:
        return False
    return True


def matching_catalog_stock_codes(db: Session, needle: str) -> list[str]:
    """Expand a search query to all equivalent stock codes (primary, aliases, linked members)."""
    cleaned = needle.strip()
    if not cleaned:
        return []
    pattern = f"%{cleaned}%"
    hits = (
        db.query(WholesaleProduct)
        .options(selectinload(WholesaleProduct.stock_aliases))
        .filter(
            WholesaleProduct.stock_code.ilike(pattern)
            | WholesaleProduct.description.ilike(pattern)
            | WholesaleProduct.stock_aliases.any(
                WholesaleProductStockCode.stock_code.ilike(pattern)
            )
        )
        .all()
    )
    if not hits:
        return []
    identity_ids = {p.identity_id for p in hits if p.identity_id is not None}
    extra_members = (
        db.query(WholesaleProduct)
        .options(selectinload(WholesaleProduct.stock_aliases))
        .filter(WholesaleProduct.identity_id.in_(identity_ids))
        .all()
        if identity_ids
        else []
    )
    codes: list[str] = []
    seen: set[str] = set()
    for prod in (*hits, *extra_members):
        for code in (prod.stock_code, *(alias.stock_code for alias in prod.stock_aliases)):
            norm = (code or "").strip().casefold()
            if norm and norm not in seen:
                seen.add(norm)
                codes.append(norm)
    return codes


def _assert_stock_codes_available(
    db: Session, product: WholesaleProduct | None, primary_code: str, aliases: list[str]
) -> None:
    """Keep primary and alternate codes globally unambiguous."""
    owner_id = product.id if product else None
    for code in [primary_code, *aliases]:
        collision = product_for_stock_code(db, code)
        if collision is not None and collision.id != owner_id:
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                f"Stock code {code} already belongs to product {collision.stock_code}",
            )


def _replace_stock_aliases(product: WholesaleProduct, aliases: list[str]) -> None:
    existing = {alias.stock_code.casefold(): alias for alias in product.stock_aliases}
    product.stock_aliases[:] = [
        existing.get(code.casefold(), WholesaleProductStockCode(stock_code=code))
        for code in aliases
    ]


def _stock_code_has_history(db: Session, stock_code: str) -> bool:
    """A code written on a business document must remain resolvable forever.

    We preserve historical rows rather than rewriting them when a product is renamed.
    Removing an alias used as either the stored or display code would otherwise make an
    old order/voucher look like an unknown product on its next edit or stock lookup.
    """
    code = stock_code.strip().casefold()
    if not code:
        return False
    stored_models = (
        CustomerOrderLine,
        SupplierVoucherLine,
        ReceivingItem,
        StockTransferLine,
        WholesaleStockMovement,
        WholesaleWriteOff,
        AllocationEvent,
    )
    if any(
        db.query(model.id)
        .filter(func.lower(model.stock_code) == code)
        .first() is not None
        for model in stored_models
    ):
        return True
    return any(
        db.query(model.id)
        .filter(func.lower(model.display_stock_code) == code)
        .first() is not None
        for model in (CustomerOrderLine, SupplierVoucherLine)
    )


def _assert_removable_aliases_have_no_history(
    db: Session, product: WholesaleProduct, aliases: list[str]
) -> None:
    requested = {code.casefold() for code in aliases}
    removed = [
        alias.stock_code
        for alias in product.stock_aliases
        if alias.stock_code.casefold() not in requested
    ]
    protected = [code for code in removed if _stock_code_has_history(db, code)]
    if protected:
        joined = ", ".join(protected)
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            f"Cannot remove stock code {joined}: it is used by an existing document. Keep it as an additional stock code.",
        )


def _active_document_groups(db: Session, product: WholesaleProduct) -> set[str]:
    """Groups still needed by an unfulfilled order or not-yet-received voucher."""
    lower_codes = [
        c.strip().casefold()
        for c in [product.stock_code, *(alias.stock_code for alias in product.stock_aliases)]
        if c and c.strip()
    ]
    if not lower_codes:
        return set()
    needed: set[str] = set()

    order_lines = (
        db.query(CustomerOrderLine)
        .join(CustomerOrder)
        .filter(
            CustomerOrder.cancelled.is_(False),
            func.lower(CustomerOrderLine.stock_code).in_(lower_codes),
        )
        .all()
    )
    for line in order_lines:
        delivered = (
            db.query(func.coalesce(func.sum(WholesaleStockMovement.quantity_pairs), 0))
            .filter(
                WholesaleStockMovement.order_id == line.order_id,
                func.lower(WholesaleStockMovement.stock_code).in_(lower_codes),
            )
            .scalar()
            or 0
        )
        if delivered + line.lost_quantity_pairs < line.quantity_pairs:
            needed.update(stored_inventory_groups(line))

    voucher_lines = (
        db.query(SupplierVoucherLine)
        .join(SupplierVoucher)
        .filter(func.lower(SupplierVoucherLine.stock_code).in_(lower_codes))
        .all()
    )
    for line in voucher_lines:
        received = (
            db.query(func.coalesce(func.sum(ReceivingItem.quantity_pairs), 0))
            .join(ReceivingPackage, ReceivingPackage.id == ReceivingItem.package_id)
            .join(Receiving, Receiving.id == ReceivingPackage.receiving_id)
            .filter(
                Receiving.voucher_no == line.voucher.voucher_no,
                ReceivingPackage.opened.is_(True),
                func.lower(ReceivingItem.stock_code).in_(lower_codes),
            )
            .scalar()
            or 0
        )
        if received + line.lost_quantity_pairs < line.quantity_pairs:
            needed.update(stored_inventory_groups(line))
    return needed


def _assert_active_document_groups_are_kept(
    db: Session, product: WholesaleProduct, groups: list[str]
) -> None:
    selected = {group.casefold() for group in groups}
    missing = [group for group in _active_document_groups(db, product) if group.casefold() not in selected]
    if missing:
        product_groups = product.product_groups or [product.product_group.value]
        names = ", ".join(
            next((known for known in product_groups if known.casefold() == group.casefold()), group)
            for group in missing
        )
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            f"Cannot remove product group {names}: it is used by an active order or supplier voucher.",
        )


_PRODUCT_HISTORY_SOURCES: tuple[tuple[str, type, str, bool], ...] = (
    ("customer_orders", CustomerOrderLine, "customer orders exist", True),
    ("supplier_vouchers", SupplierVoucherLine, "supplier vouchers exist", True),
    ("receivings", ReceivingItem, "receiving packages exist", False),
    ("stock_transfers", StockTransferLine, "stock transfers exist", False),
    ("stock_movements", WholesaleStockMovement, "inventory movements exist", False),
    ("write_offs", WholesaleWriteOff, "write-off records exist", False),
    ("allocation_events", AllocationEvent, "allocation records exist", False),
)


def _product_all_codes(product: WholesaleProduct) -> list[str]:
    return [product.stock_code, *(alias.stock_code for alias in product.stock_aliases)]


def _product_history_counts(db: Session, product: WholesaleProduct) -> dict[str, int]:
    """Count referencing rows across wholesale tables for a product and its aliases."""
    lower_codes = [code.strip().casefold() for code in _product_all_codes(product) if code.strip()]
    if not lower_codes:
        return {key: 0 for key, _, _, _ in _PRODUCT_HISTORY_SOURCES}
    counts: dict[str, int] = {}
    for key, model, _, check_display in _PRODUCT_HISTORY_SOURCES:
        predicate = func.lower(model.stock_code).in_(lower_codes)
        if check_display:
            predicate = predicate | func.lower(model.display_stock_code).in_(lower_codes)
        counts[key] = int(db.query(func.count(model.id)).filter(predicate).scalar() or 0)
    return counts


def _has_product_history(db: Session, product: WholesaleProduct) -> bool:
    """A catalog-only duplicate can be combined; a product with business history cannot."""
    return any(count > 0 for count in _product_history_counts(db, product).values())


def get_product_delete_impact(db: Session, entity_id: str) -> dict:
    """Summarize whether a product can be hard-deleted and which tables reference it."""
    product = get_product(db, entity_id)
    counts = _product_history_counts(db, product)
    reason = next(
        (label for key, _, label, _ in _PRODUCT_HISTORY_SOURCES if counts.get(key, 0) > 0),
        "",
    )
    return {
        "product_id": product.id,
        "stock_code": product.stock_code,
        "can_delete": reason == "",
        "reason": reason,
        "counts": counts,
    }


def _detach_product_identity(db: Session, product: WholesaleProduct) -> None:
    """Remove `product` from its identity, reassigning canonical or pruning an empty shell."""
    if not product.identity_id:
        return
    identity = db.get(WholesaleProductIdentity, product.identity_id)
    if identity is None:
        product.identity_id = None
        return
    other_members = (
        db.query(WholesaleProduct)
        .filter(
            WholesaleProduct.identity_id == identity.id,
            WholesaleProduct.id != product.id,
        )
        .order_by(WholesaleProduct.stock_code)
        .all()
    )
    if identity.canonical_product_id == product.id:
        identity.canonical_product_id = other_members[0].id if other_members else None
    product.identity_id = None
    db.flush()
    if not other_members:
        db.delete(identity)
        db.flush()


def _run_db_write(db: Session, fn, duplicate_message: str) -> None:
    try:
        fn()
    except IntegrityError as error:
        db.rollback()
        if "unique" in str(error.orig).lower() or "duplicate" in str(error.orig).lower():
            raise HTTPException(status.HTTP_409_CONFLICT, duplicate_message) from error
        raise


def _flush(db: Session, duplicate_message: str) -> None:
    _run_db_write(db, db.flush, duplicate_message)


def _commit(db: Session, duplicate_message: str) -> None:
    _run_db_write(db, db.commit, duplicate_message)
    response_cache.clear_prefix("wholesale_")


def list_products(db: Session, search: str, include_inactive: bool, page: int, page_size: int):
    # A linked product family has one visible catalog card: its canonical member.
    # Keep the non-canonical rows in the database for document/history lookup.
    query = (
        db.query(WholesaleProduct)
        .outerjoin(
            WholesaleProductIdentity,
            WholesaleProduct.identity_id == WholesaleProductIdentity.id,
        )
        .filter(
            (WholesaleProduct.identity_id.is_(None))
            | (WholesaleProductIdentity.canonical_product_id.is_(None))
            | (WholesaleProductIdentity.canonical_product_id == WholesaleProduct.id)
        )
        .options(
            selectinload(WholesaleProduct.stock_aliases),
            selectinload(WholesaleProduct.identity).selectinload(
                WholesaleProductIdentity.canonical_product
            ),
            selectinload(WholesaleProduct.identity)
            .selectinload(WholesaleProductIdentity.members)
            .selectinload(WholesaleProduct.stock_aliases),
        )
    )
    if not include_inactive:
        query = query.filter(WholesaleProduct.active.is_(True))
    needle = search.strip().lower()
    if needle:
        query = query.filter(
            (WholesaleProduct.stock_code.ilike(f"%{needle}%"))
            | (WholesaleProduct.description.ilike(f"%{needle}%"))
            | WholesaleProduct.stock_aliases.any(
                WholesaleProductStockCode.stock_code.ilike(f"%{needle}%")
            )
        )
    total = query.count()
    start = (page - 1) * page_size
    rows = query.order_by(WholesaleProduct.stock_code).offset(start).limit(page_size).all()
    return rows, total


def get_product(db: Session, entity_id: str) -> WholesaleProduct:
    product = db.get(WholesaleProduct, entity_id)
    if product is None and entity_id.strip():
        product = product_for_stock_code(db, entity_id)
    if product is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Product not found")
    return product


def _pending_product_for_code(db: Session, code: str) -> WholesaleProduct | None:
    target = code.strip().casefold()
    if not target:
        return None
    for pending in db.new:
        if isinstance(pending, WholesaleProduct) and (pending.stock_code or "").strip().casefold() == target:
            return pending
        if isinstance(pending, WholesaleProductStockCode) and (pending.stock_code or "").strip().casefold() == target:
            if pending.product is not None:
                return pending.product
    return None


def get_or_create_product(
    db: Session,
    stock_code: str,
    description: str,
    product_group,
    unit,
    unit_conversions: dict,
    product_groups: list[str] | None = None,
) -> WholesaleProduct | None:
    """Ensure Master Data has a catalog row for `stock_code`, creating one from these
    fields if it doesn't already have one — called from the customer-order, supplier-
    voucher, and receiving-item line builders so a stock code typed anywhere in the
    wholesale workflow ends up in the shared product catalog instead of only ever
    existing as free text on that one line.

    Master Data is the source of truth once a product exists: an existing row is left
    untouched here even if this line's description/group disagree with it, so one typo
    on an order can't quietly rewrite the catalog — only a stock code nobody has ever
    recorded before gets a new row. Not committed here; the caller's own commit covers
    it, the same as every other object added during line construction.
    """
    code = stock_code.strip()
    if not code:
        return None
    exists = _pending_product_for_code(db, code) or product_for_stock_code(db, code)
    if exists is not None:
        return exists
    initial_groups = normalize_product_groups(product_groups, product_group)
    ensure_global_product_groups(db, initial_groups)
    product = WholesaleProduct(
        stock_code=code.upper(),
        description=description.strip(),
        product_group=primary_product_group(initial_groups, legacy_product_group(product_group)),
        product_groups=initial_groups,
        default_unit=unit,
        default_unit_conversions=conversion_rates(unit_conversions or {}),
    )
    db.add(product)
    db.flush()
    ensure_product_identity(db, product)
    return product


def create_product(db: Session, payload, *, operator_id: str | None = None) -> WholesaleProduct:
    primary_code = payload.stock_code.strip().upper()
    aliases = normalize_stock_aliases(getattr(payload, "stock_aliases", None), primary_code)
    _assert_stock_codes_available(db, None, primary_code, aliases)
    raw_urls = getattr(payload, "image_urls", None) or []
    raw_url = getattr(payload, "image_url", None)
    urls: list[str] = [u.strip() for u in raw_urls if isinstance(u, str) and u.strip()]
    if not urls and raw_url and raw_url.strip():
        urls = [raw_url.strip()]
    primary_url = urls[0] if urls else None
    groups = normalize_product_groups(
        getattr(payload, "product_groups", None), payload.product_group,
    )
    ensure_global_product_groups(db, groups)

    product = WholesaleProduct(
        stock_code=primary_code,
        description=payload.description.strip(),
        product_group=primary_product_group(groups, payload.product_group),
        product_groups=groups,
        default_unit=payload.default_unit,
        default_unit_conversions=conversion_rates(payload.default_unit_conversions),
        default_selling_price=payload.default_selling_price,
        default_buying_price=payload.default_buying_price,
        image_url=primary_url,
        image_urls=urls,
        active=payload.active,
    )
    _replace_stock_aliases(product, aliases)
    db.add(product)
    db.flush()
    ensure_product_identity(db, product)
    record_audit_log(
        db,
        branch_id=None,
        entity_type="wholesale_product",
        entity_id=product.id,
        action="create",
        operator_id=operator_id,
        summary=f"Created product {product.stock_code}",
        payload={"stock_code": product.stock_code, "stock_aliases": aliases, "product_groups": groups},
    )
    _commit(db, "A product with this stock code already exists")
    db.refresh(product)
    return product


def _reconcile_branches_for_codes(db: Session, codes: set[str]) -> None:
    clean_codes = {c.strip() for c in codes if c and c.strip()}
    if not clean_codes:
        return
    from app.wholesale.services.receiving_allocations import reconcile_receiving_allocations

    db.flush()
    branch_ids = {
        row[0] for row in db.query(SupplierVoucher.branch_id).distinct().all()
    } | {
        row[0] for row in db.query(Receiving.branch_id).distinct().all()
    }
    for branch_id in branch_ids:
        reconcile_receiving_allocations(db, branch_id, clean_codes, exact_branch=True)


def update_product(db: Session, entity_id: str, payload, *, operator_id: str | None = None) -> WholesaleProduct:
    product = get_product(db, entity_id)
    before_codes = {c.strip().casefold() for c in _product_all_codes(product) if c and c.strip()}
    before_raw_codes = set(_product_all_codes(product))
    assert_expected_version(product, getattr(payload, "expected_version", None))
    updates = payload.model_dump(exclude_unset=True)
    updates.pop("expected_version", None)
    primary_code = str(updates.get("stock_code", product.stock_code)).strip().upper()
    if not primary_code:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Stock code is required")
    aliases = normalize_stock_aliases(
        updates.pop("stock_aliases", [alias.stock_code for alias in product.stock_aliases]),
        primary_code,
    )
    old_primary_code = product.stock_code
    if primary_code != old_primary_code:
        extended = normalize_stock_aliases([*aliases, old_primary_code], primary_code, max_aliases=None)
        if len(extended) > MAX_STOCK_ALIASES:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT,
                f"Maximum {MAX_STOCK_ALIASES} aliases reached; remove an unused alias before changing the main stock code",
            )
        aliases = extended
    _assert_stock_codes_available(db, product, primary_code, aliases)
    _assert_removable_aliases_have_no_history(db, product, aliases)
    if primary_code != old_primary_code:
        # The catalog's main label can change, but a historical order or voucher must
        # keep the code it was recorded with. Inventory resolves all linked/alias codes.
        updates["stock_code"] = primary_code
    if "image_urls" in updates:
        raw = updates.pop("image_urls")
        urls = [u.strip() for u in (raw or []) if isinstance(u, str) and u.strip()]
        product.image_urls = urls
        product.image_url = urls[0] if urls else None
        updates.pop("image_url", None)
    elif "image_url" in updates:
        val = updates.pop("image_url")
        val_clean = val.strip() if isinstance(val, str) and val.strip() else None
        product.image_url = val_clean
        product.image_urls = [val_clean] if val_clean else []

    if "product_groups" in updates:
        raw_groups = updates.pop("product_groups")
        fallback = updates.get("product_group") or product.product_group
        groups = normalize_product_groups(raw_groups, fallback)
        _assert_active_document_groups_are_kept(db, product, groups)
        ensure_global_product_groups(db, groups)
        product.product_groups = groups
        updates["product_group"] = primary_product_group(groups, fallback)

    for field, value in updates.items():
        if field == "default_unit_conversions":
            value = conversion_rates(value)
        setattr(
            product,
            field,
            value.strip()
            if isinstance(value, str) and field not in {"product_group", "default_unit"}
            else value,
        )
    if "active" in updates and product.identity_id:
        for member in (
            db.query(WholesaleProduct)
            .filter(WholesaleProduct.identity_id == product.identity_id)
            .all()
        ):
            member.active = product.active
    _replace_stock_aliases(product, aliases)
    product.updated_at = func.now()
    after_codes = {c.strip().casefold() for c in _product_all_codes(product) if c and c.strip()}
    if after_codes != before_codes:
        _reconcile_branches_for_codes(db, before_raw_codes | set(_product_all_codes(product)))
    record_audit_log(
        db,
        branch_id=None,
        entity_type="wholesale_product",
        entity_id=product.id,
        action="update",
        operator_id=operator_id,
        summary=f"Updated product {product.stock_code}",
        payload={"stock_code": product.stock_code, "stock_aliases": aliases},
    )
    _commit(db, "A product with this stock code already exists")
    db.refresh(product)
    return product


def _find_document_conflicts(
    db: Session,
    source_codes: list[str],
    target_codes: list[str],
) -> list[dict[str, str]]:
    """Find non-cancelled customer orders or supplier vouchers referencing both code sets."""
    source_lower = {code.strip().casefold() for code in source_codes if code.strip()}
    target_lower = {code.strip().casefold() for code in target_codes if code.strip()}
    if not source_lower or not target_lower:
        return []
    conflicts: list[dict[str, str]] = []

    order_rows = (
        db.query(CustomerOrder.id, CustomerOrder.order_no, CustomerOrderLine.stock_code)
        .join(CustomerOrder, CustomerOrder.id == CustomerOrderLine.order_id)
        .filter(
            CustomerOrder.cancelled.is_(False),
            func.lower(CustomerOrderLine.stock_code).in_(source_lower | target_lower),
        )
        .all()
    )
    orders_seen: dict[str, tuple[str, bool, bool]] = {}
    for order_id, order_no, stock_code in order_rows:
        no, has_src, has_tgt = orders_seen.get(order_id, (order_no, False, False))
        cf = (stock_code or "").strip().casefold()
        orders_seen[order_id] = (no, has_src or (cf in source_lower), has_tgt or (cf in target_lower))
    for order_id, (order_no, has_src, has_tgt) in orders_seen.items():
        if has_src and has_tgt:
            conflicts.append({"type": "customer order", "id": order_id, "reference": order_no})

    voucher_rows = (
        db.query(SupplierVoucher.id, SupplierVoucher.voucher_no, SupplierVoucherLine.stock_code)
        .join(SupplierVoucher, SupplierVoucher.id == SupplierVoucherLine.voucher_id)
        .filter(func.lower(SupplierVoucherLine.stock_code).in_(source_lower | target_lower))
        .all()
    )
    vouchers_seen: dict[str, tuple[str, bool, bool]] = {}
    for voucher_id, voucher_no, stock_code in voucher_rows:
        no, has_src, has_tgt = vouchers_seen.get(voucher_id, (voucher_no, False, False))
        cf = (stock_code or "").strip().casefold()
        vouchers_seen[voucher_id] = (no, has_src or (cf in source_lower), has_tgt or (cf in target_lower))
    for voucher_id, (voucher_no, has_src, has_tgt) in vouchers_seen.items():
        if has_src and has_tgt:
            conflicts.append({"type": "supplier voucher", "id": voucher_id, "reference": voucher_no})

    return conflicts


def _apply_merged_catalog_fields(
    db: Session,
    target: WholesaleProduct,
    source: WholesaleProduct,
    payload=None,
) -> None:
    """Apply user-selected overrides or fill target blanks from source without overwriting set fields."""
    raw_groups = getattr(payload, "product_groups", None) if payload is not None else None
    if raw_groups:
        combined_groups = normalize_product_groups(raw_groups, target.product_group)
        _assert_active_document_groups_are_kept(db, target, combined_groups)
    else:
        combined_groups = normalize_product_groups(
            [*(target.product_groups or [target.product_group.value]), *(source.product_groups or [source.product_group.value])],
            target.product_group,
        )
    ensure_global_product_groups(db, combined_groups)
    target.product_groups = combined_groups
    target.product_group = primary_product_group(combined_groups, target.product_group)

    merged_images = list(dict.fromkeys([*(target.image_urls or []), *(source.image_urls or [])]))
    target.image_urls = merged_images
    target.image_url = merged_images[0] if merged_images else None

    if payload is not None and getattr(payload, "description", None) is not None:
        target.description = payload.description.strip()
    elif not (target.description or "").strip() and (source.description or "").strip():
        target.description = source.description.strip()

    if payload is not None and getattr(payload, "default_unit", None) is not None:
        target.default_unit = payload.default_unit

    if payload is not None and getattr(payload, "default_unit_conversions", None) is not None:
        target.default_unit_conversions = conversion_rates(payload.default_unit_conversions)
    else:
        merged_conv = conversion_rates(source.default_unit_conversions or {})
        merged_conv.update(conversion_rates(target.default_unit_conversions or {}))
        target.default_unit_conversions = merged_conv

    if payload is not None and getattr(payload, "default_selling_price", None) is not None:
        target.default_selling_price = payload.default_selling_price
    elif target.default_selling_price is None and source.default_selling_price is not None:
        target.default_selling_price = source.default_selling_price

    if payload is not None and getattr(payload, "default_buying_price", None) is not None:
        target.default_buying_price = payload.default_buying_price
    elif target.default_buying_price is None and source.default_buying_price is not None:
        target.default_buying_price = source.default_buying_price

    target.updated_at = func.now()


def preview_merge_or_link(db: Session, source_id: str, target_id: str) -> dict:
    """Inspect whether two products should combine cleanly or link via identity."""
    source = get_product(db, source_id)
    target = get_product(db, target_id)
    if source.id == target.id:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Choose a different product")

    source_counts = _product_history_counts(db, source)
    target_counts = _product_history_counts(db, target)
    source_has_history = any(v > 0 for v in source_counts.values())
    target_has_history = any(v > 0 for v in target_counts.values())

    source_codes = equivalent_stock_codes(db, source.stock_code)
    target_codes = equivalent_stock_codes(db, target.stock_code)
    conflicts = _find_document_conflicts(db, source_codes, target_codes)

    source_direct_codes = _product_all_codes(source)
    target_direct_codes = _product_all_codes(target)
    merged_aliases_unbounded = normalize_stock_aliases(
        [*target_direct_codes[1:], *source_direct_codes], target.stock_code, max_aliases=None
    )

    can_merge = (
        not source_has_history
        and not target_has_history
        and not conflicts
        and len(merged_aliases_unbounded) <= MAX_STOCK_ALIASES
    )
    can_link = not conflicts
    recommended_action = "merge" if can_merge else ("link" if can_link else "blocked")
    blockers: list[str] = []
    if conflicts:
        refs = ", ".join(f"{c['type']} {c['reference']}" for c in conflicts)
        blockers.append(f"Same document contains both products ({refs}); combine those lines first.")
    elif not can_merge and len(merged_aliases_unbounded) > MAX_STOCK_ALIASES:
        blockers.append(f"Combining exceeds {MAX_STOCK_ALIASES} stock aliases; use Link same product instead.")

    return {
        "source_product_id": source.id,
        "target_product_id": target.id,
        "source_stock_code": source.stock_code,
        "target_stock_code": target.stock_code,
        "can_merge": can_merge,
        "can_link": can_link,
        "recommended_action": recommended_action,
        "source_history": source_counts,
        "target_history": target_counts,
        "resulting_aliases": merged_aliases_unbounded[:MAX_STOCK_ALIASES],
        "resulting_groups": normalize_product_groups(
            [*(target.product_groups or [target.product_group.value]), *(source.product_groups or [source.product_group.value])],
            target.product_group,
        ),
        "conflicts": conflicts,
        "blockers": blockers,
    }


def merge_product(
    db: Session,
    source_id: str,
    target_id: str,
    payload=None,
    *,
    operator_id: str | None = None,
) -> WholesaleProduct:
    """Combine two empty catalog duplicates into one product and delete the duplicate row.

    Refuses products with order, voucher, receiving, transfer, write-off, allocation, or
    delivery history. Those need the non-destructive linking workflow instead.
    """
    source = get_product(db, source_id)
    target = get_product(db, target_id)
    if source.id == target.id:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Choose a different product to merge into")
    if _has_product_history(db, source) or _has_product_history(db, target):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "These products have business history, so they cannot be combined. Use Link same product instead.",
        )

    source_codes = _product_all_codes(source)
    target_codes = _product_all_codes(target)
    conflicts = _find_document_conflicts(db, source_codes, target_codes)
    if conflicts:
        first_conflict = conflicts[0]
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            f"Cannot merge while the same {first_conflict['type']} has both products; combine those lines first.",
        )

    aliases = normalize_stock_aliases(
        [*target_codes[1:], *source_codes], target.stock_code, max_aliases=None
    )
    if len(aliases) > MAX_STOCK_ALIASES:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            f"Combining these products exceeds {MAX_STOCK_ALIASES} stock aliases; use Link same product instead.",
        )

    _apply_merged_catalog_fields(db, target, source, payload)
    # Alias rows have a global unique constraint. Delete the duplicate's rows before
    # reattaching those same labels to the canonical product.
    merged_source_code = source.stock_code
    source.stock_aliases[:] = []
    db.flush()
    _replace_stock_aliases(target, aliases)
    _detach_product_identity(db, source)
    db.delete(source)
    _reconcile_branches_for_codes(
        db, set(source_codes) | set(target_codes) | set(aliases) | {target.stock_code}
    )
    record_audit_log(
        db,
        branch_id=None,
        entity_type="wholesale_product",
        entity_id=target.id,
        action="merge",
        operator_id=operator_id,
        summary=f"Merged {merged_source_code} into {target.stock_code}",
        payload={
            "source_product_id": source_id,
            "source_stock_code": merged_source_code,
            "target_product_id": target.id,
            "target_stock_code": target.stock_code,
            "resulting_aliases": aliases,
        },
    )
    _commit(db, "Could not merge products")
    db.refresh(target)
    return target


def link_products(
    db: Session,
    source_id: str,
    target_id: str,
    payload=None,
    *,
    operator_id: str | None = None,
) -> WholesaleProduct:
    """Make two catalog products one physical product without rewriting any document."""
    source = get_product(db, source_id)
    target = get_product(db, target_id)
    if source.id == target.id:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Choose a different product to link")
    source_identity = ensure_product_identity(db, source)
    target_identity = ensure_product_identity(db, target)
    if source_identity.id == target_identity.id:
        return target_identity.canonical_product or target

    source_codes = equivalent_stock_codes(db, source.stock_code)
    target_codes = equivalent_stock_codes(db, target.stock_code)
    conflicts = _find_document_conflicts(db, source_codes, target_codes)
    if conflicts:
        first_conflict = conflicts[0]
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            f"Cannot link while the same {first_conflict['type']} has both products; combine those lines first.",
        )

    canonical = target_identity.canonical_product or target
    if payload is None or getattr(payload, "merge_metadata", True):
        _apply_merged_catalog_fields(db, canonical, source, payload)

    # Target owns the visible product details. Move only catalog membership; no order,
    # voucher, receiving, transfer, or delivery row is changed.
    for member in db.query(WholesaleProduct).filter(
        WholesaleProduct.identity_id == source_identity.id
    ).all():
        member.identity = target_identity
    db.flush()
    db.delete(source_identity)
    _reconcile_branches_for_codes(db, set(source_codes) | set(target_codes))
    record_audit_log(
        db,
        branch_id=None,
        entity_type="wholesale_product",
        entity_id=canonical.id,
        action="link",
        operator_id=operator_id,
        summary=f"Linked {source.stock_code} to {canonical.stock_code}",
        payload={
            "source_product_id": source.id,
            "source_stock_code": source.stock_code,
            "target_product_id": canonical.id,
            "target_stock_code": canonical.stock_code,
        },
    )
    _commit(db, "Could not link products")
    db.refresh(canonical)
    # The target identity's relationship may have been loaded before the bulk member
    # update; force the API response to read the newly linked members.
    db.expire(target_identity, ["members"])
    return canonical


def unlink_product(
    db: Session,
    canonical_id: str,
    member_id: str,
    *,
    operator_id: str | None = None,
) -> WholesaleProduct:
    """Split a previously linked member back into its own independent catalog identity."""
    canonical = get_product(db, canonical_id)
    member = get_product(db, member_id)
    if not canonical.identity_id or member.identity_id != canonical.identity_id:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Products are not linked together")
    identity = db.get(WholesaleProductIdentity, canonical.identity_id)
    if identity is None or len(identity.members) <= 1:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Product has no linked members to separate")
    if identity.canonical_product_id == member.id:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "Switch the main stock code before unlinking the current primary product.",
        )

    new_identity = WholesaleProductIdentity()
    db.add(new_identity)
    db.flush()
    member.identity = new_identity
    member.updated_at = func.now()
    db.flush()
    new_identity.canonical_product_id = member.id
    canonical.updated_at = func.now()
    _reconcile_branches_for_codes(
        db,
        set(equivalent_stock_codes(db, canonical.stock_code))
        | set(equivalent_stock_codes(db, member.stock_code)),
    )
    record_audit_log(
        db,
        branch_id=None,
        entity_type="wholesale_product",
        entity_id=canonical.id,
        action="unlink",
        operator_id=operator_id,
        summary=f"Unlinked {member.stock_code} from {canonical.stock_code}",
        payload={
            "canonical_product_id": canonical.id,
            "unlinked_product_id": member.id,
            "unlinked_stock_code": member.stock_code,
        },
    )
    _commit(db, "Could not unlink product")
    db.refresh(canonical)
    db.expire(identity, ["members"])
    return canonical


def set_canonical_product(
    db: Session,
    current_id: str,
    new_canonical_id: str,
    *,
    operator_id: str | None = None,
) -> WholesaleProduct:
    """Switch which linked member represents the product family in the catalog."""
    current = get_product(db, current_id)
    new_canonical = get_product(db, new_canonical_id)
    if not current.identity_id or new_canonical.identity_id != current.identity_id:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Selected product is not part of this linked family")
    identity = db.get(WholesaleProductIdentity, current.identity_id)
    if identity is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Linked identity not found")
    identity.canonical_product_id = new_canonical.id
    new_canonical.updated_at = func.now()
    _reconcile_branches_for_codes(
        db, set(equivalent_stock_codes(db, new_canonical.stock_code))
    )
    record_audit_log(
        db,
        branch_id=None,
        entity_type="wholesale_product",
        entity_id=new_canonical.id,
        action="set_canonical",
        operator_id=operator_id,
        summary=f"Set canonical linked product to {new_canonical.stock_code}",
        payload={
            "identity_id": identity.id,
            "previous_canonical_id": current.id,
            "canonical_product_id": new_canonical.id,
        },
    )
    _commit(db, "Could not update canonical product")
    db.refresh(new_canonical)
    db.expire(identity, ["members"])
    return new_canonical


def check_product_in_use(db: Session, product: WholesaleProduct) -> tuple[bool, str]:
    counts = _product_history_counts(db, product)
    for key, _, reason, _ in _PRODUCT_HISTORY_SOURCES:
        if counts.get(key, 0) > 0:
            return True, reason
    return False, ""


def delete_product(
    db: Session,
    entity_id: str,
    *,
    operator_id: str | None = None,
    cascade: bool = False,
) -> None:
    product = get_product(db, entity_id)
    counts = _product_history_counts(db, product)
    if not cascade:
        in_use, reason = check_product_in_use(db, product)
        if in_use:
            raise HTTPException(
                status.HTTP_400_BAD_REQUEST,
                f"Cannot completely delete product '{product.stock_code}' because {reason}. You can deactivate it instead.",
            )
    else:
        lower_codes = [code.strip().casefold() for code in _product_all_codes(product) if code.strip()]
        if lower_codes:
            order_lines = (
                db.query(CustomerOrderLine.id, CustomerOrderLine.order_id)
                .filter(
                    func.lower(CustomerOrderLine.stock_code).in_(lower_codes)
                    | func.lower(CustomerOrderLine.display_stock_code).in_(lower_codes)
                )
                .all()
            )
            order_line_ids = [row[0] for row in order_lines]
            affected_order_ids = list({row[1] for row in order_lines})

            voucher_lines = (
                db.query(SupplierVoucherLine.id, SupplierVoucherLine.voucher_id)
                .filter(
                    func.lower(SupplierVoucherLine.stock_code).in_(lower_codes)
                    | func.lower(SupplierVoucherLine.display_stock_code).in_(lower_codes)
                )
                .all()
            )
            voucher_line_ids = [row[0] for row in voucher_lines]
            affected_voucher_ids = list({row[1] for row in voucher_lines})

            # 1. Supply links referencing matched order or voucher lines
            link_clauses = []
            if order_line_ids:
                link_clauses.append(SupplyLink.order_line_id.in_(order_line_ids))
            if voucher_line_ids:
                link_clauses.append(SupplyLink.voucher_line_id.in_(voucher_line_ids))
            if link_clauses:
                db.query(SupplyLink).filter(or_(*link_clauses)).delete(synchronize_session=False)

            # 2. Allocation events
            alloc_clauses = [func.lower(AllocationEvent.stock_code).in_(lower_codes)]
            if order_line_ids:
                alloc_clauses.append(AllocationEvent.order_line_id.in_(order_line_ids))
            db.query(AllocationEvent).filter(or_(*alloc_clauses)).delete(synchronize_session=False)

            # 3. Write-offs
            write_off_clauses = [func.lower(WholesaleWriteOff.stock_code).in_(lower_codes)]
            if order_line_ids:
                write_off_clauses.append(
                    and_(WholesaleWriteOff.subject_type == "order_line", WholesaleWriteOff.subject_id.in_(order_line_ids))
                )
            if voucher_line_ids:
                write_off_clauses.append(
                    and_(WholesaleWriteOff.subject_type == "voucher_line", WholesaleWriteOff.subject_id.in_(voucher_line_ids))
                )
            db.query(WholesaleWriteOff).filter(or_(*write_off_clauses)).delete(synchronize_session=False)

            # 4. Stock movements (must precede voucher_line / order deletion due to RESTRICT + CheckConstraint)
            movement_clauses = [func.lower(WholesaleStockMovement.stock_code).in_(lower_codes)]
            if voucher_line_ids:
                movement_clauses.append(WholesaleStockMovement.voucher_line_id.in_(voucher_line_ids))
                movement_clauses.append(WholesaleStockMovement.source_voucher_line_id.in_(voucher_line_ids))
            db.query(WholesaleStockMovement).filter(or_(*movement_clauses)).delete(synchronize_session=False)

            # 5. Stock transfer lines + any parent transfers left empty
            affected_transfer_ids = [
                row[0]
                for row in db.query(StockTransferLine.transfer_id)
                .filter(func.lower(StockTransferLine.stock_code).in_(lower_codes))
                .distinct()
                .all()
            ]
            db.query(StockTransferLine).filter(func.lower(StockTransferLine.stock_code).in_(lower_codes)).delete(
                synchronize_session=False
            )
            db.flush()
            for transfer_id in affected_transfer_ids:
                if db.query(StockTransferLine.id).filter(StockTransferLine.transfer_id == transfer_id).first() is None:
                    transfer = db.get(StockTransfer, transfer_id)
                    if transfer is not None:
                        db.delete(transfer)

            # 6. Receiving items
            db.query(ReceivingItem).filter(func.lower(ReceivingItem.stock_code).in_(lower_codes)).delete(
                synchronize_session=False
            )

            # 7. Customer order lines + any parent orders left empty
            if order_line_ids:
                db.query(CustomerOrderLine).filter(CustomerOrderLine.id.in_(order_line_ids)).delete(
                    synchronize_session=False
                )
                db.flush()
                for order_id in affected_order_ids:
                    if db.query(CustomerOrderLine.id).filter(CustomerOrderLine.order_id == order_id).first() is None:
                        order = db.get(CustomerOrder, order_id)
                        if order is not None:
                            db.query(WholesaleStockMovement).filter(
                                WholesaleStockMovement.order_id == order.id
                            ).delete(synchronize_session=False)
                            db.query(AllocationEvent).filter(AllocationEvent.order_id == order.id).delete(
                                synchronize_session=False
                            )
                            db.query(WholesaleWriteOff).filter(
                                WholesaleWriteOff.reference_type == "order",
                                WholesaleWriteOff.reference_id == order.id,
                            ).delete(synchronize_session=False)
                            db.flush()
                            db.delete(order)

            # 8. Supplier voucher lines + any parent vouchers left empty
            if voucher_line_ids:
                db.query(SupplierVoucherLine).filter(SupplierVoucherLine.id.in_(voucher_line_ids)).delete(
                    synchronize_session=False
                )
                db.flush()
                for voucher_id in affected_voucher_ids:
                    if (
                        db.query(SupplierVoucherLine.id)
                        .filter(SupplierVoucherLine.voucher_id == voucher_id)
                        .first()
                        is None
                    ):
                        voucher = db.get(SupplierVoucher, voucher_id)
                        if voucher is not None:
                            voucher_transfers = (
                                db.query(StockTransfer).filter(StockTransfer.voucher_id == voucher.id).all()
                            )
                            for transfer in voucher_transfers:
                                db.delete(transfer)
                            db.flush()
                            voucher_receivings = (
                                db.query(Receiving)
                                .filter(
                                    Receiving.voucher_no == voucher.voucher_no,
                                    Receiving.branch_id == voucher.branch_id,
                                )
                                .all()
                            )
                            for receiving in voucher_receivings:
                                db.delete(receiving)
                            db.flush()
                            voucher_shipments = (
                                db.query(Shipment)
                                .filter(
                                    Shipment.voucher_no == voucher.voucher_no,
                                    Shipment.branch_id == voucher.branch_id,
                                )
                                .all()
                            )
                            for shipment in voucher_shipments:
                                db.delete(shipment)
                            db.query(WholesaleWriteOff).filter(
                                WholesaleWriteOff.reference_type == "voucher",
                                WholesaleWriteOff.reference_id == voucher.id,
                            ).delete(synchronize_session=False)
                            db.flush()
                            db.delete(voucher)
            db.flush()

    # 1. Clean up uploaded images on storage
    try:
        storage = get_storage_service()
        raw_urls = getattr(product, "image_urls", None) or []
        all_urls = [u for u in raw_urls if isinstance(u, str) and u.strip()]
        if product.image_url and product.image_url.strip() not in all_urls:
            all_urls.append(product.image_url.strip())
        for u in all_urls:
            filename = Path(u).name
            storage.delete_file(f"wholesale/products/{filename}")
    except Exception:
        pass

    deleted_code = product.stock_code
    deleted_aliases = [alias.stock_code for alias in product.stock_aliases]

    # 2. Clean up WholesaleProductIdentity if solitary or promote another member
    _detach_product_identity(db, product)

    # 3. Clean up aliases
    for alias in list(product.stock_aliases):
        db.delete(alias)

    # 4. Physically delete product and record audit trail
    db.delete(product)
    record_audit_log(
        db,
        branch_id=None,
        entity_type="wholesale_product",
        entity_id=entity_id,
        action="cascade_delete" if cascade else "delete",
        operator_id=operator_id,
        summary=(
            f"Cascade deleted product {deleted_code}"
            if cascade
            else f"Deleted product {deleted_code}"
        ),
        payload={
            "stock_code": deleted_code,
            "stock_aliases": deleted_aliases,
            "cascade": cascade,
            "counts": counts,
        },
    )
    _commit(db, "Could not delete this product")


PRESET_WHOLESALE_COLORS: tuple[str, ...] = (
    "Mix",
    "Black",
    "White",
    "Gray",
    "Brown",
    "Red",
    "Pink",
    "Orange",
    "Yellow",
    "Green",
    "Blue",
    "Purple",
)


def list_named_entities(db: Session, model: type[NamedModel], search: str, include_inactive: bool, page: int, page_size: int):
    query = db.query(model)
    if not include_inactive:
        query = query.filter(model.active.is_(True))
    needle = search.strip().lower()
    if needle:
        query = query.filter(model.name.ilike(f"%{needle}%"))
    total = query.count()
    return query.order_by(model.name, model.id).offset((page - 1) * page_size).limit(page_size).all(), total


def get_named_entity(db: Session, model: type[NamedModel], entity_id: str) -> NamedModel:
    entity = db.get(model, entity_id)
    if entity is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Reference data not found")
    return entity


def assert_named_entity_name_available(
    db: Session, model: type[NamedModel], name: str, current_id: str | None = None
) -> None:
    existing = (
        db.query(model)
        .filter(func.lower(model.name) == name.strip().casefold())
        .first()
    )
    if existing is not None and existing.id != current_id:
        raise HTTPException(status.HTTP_409_CONFLICT, "An entry with this name already exists")


def _replace_group_in_list(groups: list[str], old_cf: str, new_name: str) -> tuple[list[str], bool]:
    changed = False
    out: list[str] = []
    seen: set[str] = set()
    for group in groups:
        candidate = new_name if group.casefold() == old_cf else group
        if candidate != group:
            changed = True
        key = candidate.casefold()
        if candidate and key not in seen:
            out.append(candidate)
            seen.add(key)
    return out, changed


def _sync_product_group_rename(db: Session, old_name: str, new_name: str) -> dict[str, int]:
    """Propagate a group rename/merge to product master data and unsettled documents only."""
    old_cf = old_name.strip().casefold()
    updated_products = 0
    updated_order_lines = 0
    updated_voucher_lines = 0
    updated_transfer_lines = 0

    for product in db.query(WholesaleProduct).all():
        current = normalize_product_groups(product.product_groups, product.product_group)
        next_groups, changed = _replace_group_in_list(current, old_cf, new_name)
        if not changed and product.product_group.value.casefold() != old_cf:
            continue
        product.product_groups = next_groups
        product.product_group = primary_product_group(next_groups, product.product_group)
        product.updated_at = func.now()
        updated_products += 1

    active_order_lines = (
        db.query(CustomerOrderLine)
        .join(CustomerOrder, CustomerOrder.id == CustomerOrderLine.order_id)
        .filter(CustomerOrder.cancelled.is_(False))
        .all()
    )
    for line in active_order_lines:
        eq_codes = equivalent_stock_codes(db, line.stock_code)
        delivered = (
            db.query(func.coalesce(func.sum(WholesaleStockMovement.quantity_pairs), 0))
            .filter(
                WholesaleStockMovement.order_id == line.order_id,
                WholesaleStockMovement.stock_code.in_(eq_codes),
            )
            .scalar()
            or 0
        )
        if delivered + line.lost_quantity_pairs >= line.quantity_pairs:
            continue
        next_groups, changed = _replace_group_in_list(stored_inventory_groups(line), old_cf, new_name)
        if not changed and (line.inventory_group or "").casefold() != old_cf:
            continue
        line.inventory_groups = next_groups
        if (line.inventory_group or line.product_group.value).casefold() == old_cf:
            line.inventory_group = new_name
        line.product_group = primary_product_group(next_groups, line.product_group)
        updated_order_lines += 1

    voucher_lines = (
        db.query(SupplierVoucherLine)
        .join(SupplierVoucher, SupplierVoucher.id == SupplierVoucherLine.voucher_id)
        .all()
    )
    for line in voucher_lines:
        eq_codes = equivalent_stock_codes(db, line.stock_code)
        received = (
            db.query(func.coalesce(func.sum(ReceivingItem.quantity_pairs), 0))
            .join(ReceivingPackage, ReceivingPackage.id == ReceivingItem.package_id)
            .join(Receiving, Receiving.id == ReceivingPackage.receiving_id)
            .filter(
                Receiving.voucher_no == line.voucher.voucher_no,
                ReceivingPackage.opened.is_(True),
                ReceivingItem.stock_code.in_(eq_codes),
            )
            .scalar()
            or 0
        )
        if received + line.lost_quantity_pairs >= line.quantity_pairs:
            continue
        next_groups, changed = _replace_group_in_list(stored_inventory_groups(line), old_cf, new_name)
        if not changed and (line.inventory_group or "").casefold() != old_cf:
            continue
        line.inventory_groups = next_groups
        if (line.inventory_group or line.product_group.value).casefold() == old_cf:
            line.inventory_group = new_name
        line.product_group = primary_product_group(next_groups, line.product_group)
        updated_voucher_lines += 1

    uncounted_transfer_lines = (
        db.query(StockTransferLine)
        .join(StockTransfer, StockTransfer.id == StockTransferLine.transfer_id)
        .filter(StockTransfer.counted_on.is_(None))
        .all()
    )
    for line in uncounted_transfer_lines:
        next_groups, changed = _replace_group_in_list(stored_inventory_groups(line), old_cf, new_name)
        if not changed and (line.inventory_group or "").casefold() != old_cf:
            continue
        line.inventory_groups = next_groups
        if (line.inventory_group or line.product_group.value).casefold() == old_cf:
            line.inventory_group = new_name
        line.product_group = primary_product_group(next_groups, line.product_group)
        updated_transfer_lines += 1

    return {
        "products": updated_products,
        "order_lines": updated_order_lines,
        "voucher_lines": updated_voucher_lines,
        "transfer_lines": updated_transfer_lines,
    }


def create_named_entity(
    db: Session,
    model: type[NamedModel],
    name: str,
    active: bool = True,
    *,
    operator_id: str | None = None,
) -> NamedModel:
    clean_name = name.strip()
    if model is WholesaleProductGroup:
        if len(clean_name) > MAX_PRODUCT_GROUP_LENGTH:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT,
                f"Product group name cannot exceed {MAX_PRODUCT_GROUP_LENGTH} characters",
            )
        assert_named_entity_name_available(db, model, clean_name)
    entity = model(name=clean_name, active=active)
    db.add(entity)
    _flush(db, "An entry with this name already exists")
    record_audit_log(
        db,
        branch_id=None,
        entity_type=model.__tablename__,
        entity_id=entity.id,
        action="create",
        operator_id=operator_id,
        summary=f"Created {clean_name}",
        payload={"name": clean_name, "active": active},
    )
    _commit(db, "An entry with this name already exists")
    db.refresh(entity)
    return entity


def update_named_entity(
    db: Session,
    model: type[NamedModel],
    entity_id: str,
    payload,
    *,
    operator_id: str | None = None,
) -> NamedModel:
    entity = get_named_entity(db, model, entity_id)
    updates = payload.model_dump(exclude_unset=True)
    expected_version = updates.pop("expected_version", None)
    if model is WholesaleProductGroup or hasattr(entity, "version_id"):
        assert_expected_version(entity, expected_version)
    old_name = entity.name
    requested_name = updates.get("name")
    if model is WholesaleProductGroup and isinstance(requested_name, str):
        clean_requested = requested_name.strip()
        if not clean_requested:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Product group name is required")
        if len(clean_requested) > MAX_PRODUCT_GROUP_LENGTH:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT,
                f"Product group name cannot exceed {MAX_PRODUCT_GROUP_LENGTH} characters",
            )
        assert_named_entity_name_available(db, model, clean_requested, entity.id)
    for field, value in updates.items():
        setattr(entity, field, value.strip() if field == "name" and isinstance(value, str) else value)
    sync_counts: dict[str, int] | None = None
    if model is WholesaleProductGroup and entity.name != old_name:
        sync_counts = _sync_product_group_rename(db, old_name, entity.name)
    record_audit_log(
        db,
        branch_id=None,
        entity_type=model.__tablename__,
        entity_id=entity.id,
        action="update",
        operator_id=operator_id,
        summary=f"Updated {old_name}" + (f" -> {entity.name}" if entity.name != old_name else ""),
        payload={"old_name": old_name, "name": entity.name, "sync_counts": sync_counts},
    )
    _commit(db, "An entry with this name already exists")
    db.refresh(entity)
    return entity


def merge_product_group(
    db: Session,
    source_id: str,
    target_id: str,
    *,
    operator_id: str | None = None,
) -> WholesaleProductGroup:
    """Merge a duplicate product group into target (updating products + active docs, keeping history snapshots)."""
    source = get_named_entity(db, WholesaleProductGroup, source_id)
    target = get_named_entity(db, WholesaleProductGroup, target_id)
    if source.id == target.id:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Choose a different product group to merge into")
    sync_counts = _sync_product_group_rename(db, source.name, target.name)
    source_name = source.name
    db.delete(source)
    record_audit_log(
        db,
        branch_id=None,
        entity_type=WholesaleProductGroup.__tablename__,
        entity_id=target.id,
        action="merge",
        operator_id=operator_id,
        summary=f"Merged product group '{source_name}' into '{target.name}'",
        payload={"source_id": source_id, "source_name": source_name, "target_id": target.id, "target_name": target.name, "sync_counts": sync_counts},
    )
    _commit(db, "Could not merge product groups")
    db.refresh(target)
    return target


def check_named_entity_in_use(db: Session, model: type[NamedModel], entity: NamedModel) -> tuple[bool, str]:
    name = entity.name.strip().casefold()
    if model is WholesaleCustomer:
        for row, label in (
            (CustomerOrder, "customer orders exist"),
            (SupplierVoucherLine, "supplier voucher sales exist"),
            (WholesalePayment, "customer payments exist"),
            (WholesaleStockMovement, "customer deliveries exist"),
        ):
            match = func.lower(func.trim(row.customer_name)) == name
            if hasattr(row, "customer_id"):
                match = match | (row.customer_id == entity.id)
            if db.query(row.id).filter(match).first():
                return True, label
    elif model is WholesaleSupplier:
        for row, label in (
            (SupplierVoucher, "supplier vouchers exist"),
            (CustomerOrderLine, "customer order lines waiting for this supplier exist"),
            (Receiving, "receivings exist"),
            (Shipment, "shipments exist"),
        ):
            match = func.lower(func.trim(row.supplier_name)) == name
            if hasattr(row, "supplier_id"):
                match = match | (row.supplier_id == entity.id)
            if db.query(row.id).filter(match).first():
                return True, label
    elif model is WholesaleCarrier:
        for row in (SupplierVoucher, Shipment, ShipmentStop):
            if db.query(row.id).filter(func.lower(func.trim(row.carrier_name)) == name).first():
                return True, "vouchers or shipments with this carrier exist"
    elif model is WholesalePlace:
        for row, column in (
            (Receiving, Receiving.gate),
            (StockTransfer, StockTransfer.from_location),
            (StockTransfer, StockTransfer.to_location),
            (WholesaleStockMovement, WholesaleStockMovement.location),
        ):
            if db.query(row.id).filter(func.lower(func.trim(column)) == name).first():
                return True, "receiving, stock transfer or delivery records use this place"
    elif model is WholesaleReceivingGate:
        if db.query(SupplierVoucher.id).filter(func.lower(SupplierVoucher.receiving_gate) == name).first():
            return True, "supplier vouchers with this gate exist"
    elif model is WholesaleProductGroup:
        if any(
            any(g.casefold() == name for g in (p.product_groups or [p.product_group.value]))
            for p in db.query(WholesaleProduct).all()
        ):
            return True, "products in this group exist"
        for line_model, label in (
            (CustomerOrderLine, "customer orders exist"),
            (SupplierVoucherLine, "supplier vouchers exist"),
            (ReceivingItem, "receiving packages exist"),
            (StockTransferLine, "stock transfers exist"),
            (WholesaleStockMovement, "inventory movements exist"),
        ):
            if any(name in [g.casefold() for g in stored_inventory_groups(row)] for row in db.query(line_model).all()):
                return True, label
    elif model is WholesaleColor:
        if getattr(entity, "is_preset", False):
            return True, "it is a built-in preset color"
        target_key = canonical_color_key(entity.canonical_name or entity.name)
        for line_model, label in (
            (CustomerOrderLine, "customer orders exist"),
            (SupplierVoucherLine, "supplier vouchers exist"),
            (ReceivingItem, "receiving packages exist"),
            (StockTransferLine, "stock transfers exist"),
            (WholesaleStockMovement, "inventory movements exist"),
        ):
            for (breakdown,) in db.query(line_model.color_breakdown).all():
                if not breakdown:
                    continue
                for entry in parse_color_qty(breakdown):
                    if canonical_color_key(entry.color) == target_key:
                        return True, label
    return False, ""


def delete_named_entity(
    db: Session,
    model: type[NamedModel],
    entity_id: str,
    *,
    operator_id: str | None = None,
) -> None:
    entity = get_named_entity(db, model, entity_id)
    in_use, reason = check_named_entity_in_use(db, model, entity)
    if in_use:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            f"Cannot completely delete '{entity.name}' because {reason}. You can deactivate it instead.",
        )
    deleted_name = entity.name
    db.delete(entity)
    record_audit_log(
        db,
        branch_id=None,
        entity_type=model.__tablename__,
        entity_id=entity_id,
        action="delete",
        operator_id=operator_id,
        summary=f"Deleted {deleted_name}",
        payload={"name": deleted_name},
    )
    _commit(db, "Could not delete this entry")


def _collect_supplier_refs(db: Session, supplier: WholesaleSupplier) -> dict:
    name = supplier.name.strip().casefold()
    vouchers = (
        db.query(SupplierVoucher)
        .filter(
            (SupplierVoucher.supplier_id == supplier.id)
            | (func.lower(func.trim(SupplierVoucher.supplier_name)) == name)
        )
        .all()
    )
    voucher_ids = [v.id for v in vouchers]
    voucher_nos = [v.voucher_no for v in vouchers if v.voucher_no]
    line_ids = (
        [
            row[0]
            for row in db.query(SupplierVoucherLine.id)
            .filter(SupplierVoucherLine.voucher_id.in_(voucher_ids))
            .all()
        ]
        if voucher_ids
        else []
    )

    shipment_clauses = [
        Shipment.supplier_id == supplier.id,
        func.lower(func.trim(Shipment.supplier_name)) == name,
    ]
    if voucher_nos:
        shipment_clauses.append(Shipment.voucher_no.in_(voucher_nos))
    shipments = db.query(Shipment).filter(or_(*shipment_clauses)).all()
    shipment_ids = [s.id for s in shipments]

    receiving_clauses = [
        Receiving.supplier_id == supplier.id,
        func.lower(func.trim(Receiving.supplier_name)) == name,
    ]
    if voucher_nos:
        receiving_clauses.append(Receiving.voucher_no.in_(voucher_nos))
    if shipment_ids:
        receiving_clauses.append(Receiving.shipment_id.in_(shipment_ids))
    receivings = db.query(Receiving).filter(or_(*receiving_clauses)).all()
    receiving_ids = [r.id for r in receivings]

    transfer_clauses = [func.lower(func.trim(StockTransfer.supplier_name)) == name]
    if voucher_ids:
        transfer_clauses.append(StockTransfer.voucher_id.in_(voucher_ids))
    transfers = db.query(StockTransfer).filter(or_(*transfer_clauses)).all()

    movement_clauses = []
    if line_ids:
        movement_clauses.append(WholesaleStockMovement.voucher_line_id.in_(line_ids))
        movement_clauses.append(WholesaleStockMovement.source_voucher_line_id.in_(line_ids))

    write_off_clauses = []
    if voucher_ids:
        write_off_clauses.append(
            and_(WholesaleWriteOff.reference_type == "voucher", WholesaleWriteOff.reference_id.in_(voucher_ids))
        )
    if line_ids:
        write_off_clauses.append(
            and_(WholesaleWriteOff.subject_type == "voucher_line", WholesaleWriteOff.subject_id.in_(line_ids))
        )
    if shipment_ids:
        write_off_clauses.append(
            and_(WholesaleWriteOff.reference_type == "shipment", WholesaleWriteOff.reference_id.in_(shipment_ids))
        )
        write_off_clauses.append(
            and_(WholesaleWriteOff.subject_type == "shipment", WholesaleWriteOff.subject_id.in_(shipment_ids))
        )
    if receiving_ids:
        write_off_clauses.append(
            and_(WholesaleWriteOff.reference_type == "receiving", WholesaleWriteOff.reference_id.in_(receiving_ids))
        )

    return {
        "name": name,
        "vouchers": vouchers,
        "voucher_ids": voucher_ids,
        "line_ids": line_ids,
        "shipments": shipments,
        "receivings": receivings,
        "transfers": transfers,
        "movement_clauses": movement_clauses,
        "write_off_clauses": write_off_clauses,
    }


def get_supplier_delete_impact(db: Session, entity_id: str) -> dict:
    supplier = get_named_entity(db, WholesaleSupplier, entity_id)
    refs = _collect_supplier_refs(db, supplier)
    counts = {
        "vouchers": len(refs["vouchers"]),
        "shipments": len(refs["shipments"]),
        "receivings": len(refs["receivings"]),
        "payments": (
            int(
                db.query(func.count(WholesalePayment.id))
                .filter(WholesalePayment.voucher_id.in_(refs["voucher_ids"]))
                .scalar()
                or 0
            )
            if refs["voucher_ids"]
            else 0
        ),
        "stock_transfers": len(refs["transfers"]),
        "stock_movements": (
            int(
                db.query(func.count(WholesaleStockMovement.id))
                .filter(or_(*refs["movement_clauses"]))
                .scalar()
                or 0
            )
            if refs["movement_clauses"]
            else 0
        ),
        "write_offs": (
            int(
                db.query(func.count(WholesaleWriteOff.id))
                .filter(or_(*refs["write_off_clauses"]))
                .scalar()
                or 0
            )
            if refs["write_off_clauses"]
            else 0
        ),
        "cleared_order_lines": int(
            db.query(func.count(CustomerOrderLine.id))
            .filter(func.lower(func.trim(CustomerOrderLine.supplier_name)) == refs["name"])
            .scalar()
            or 0
        ),
    }
    total_records = sum(counts.values())
    return {
        "supplier_id": supplier.id,
        "name": supplier.name,
        "has_records": total_records > 0,
        "total_records": total_records,
        "counts": counts,
    }


def delete_supplier(
    db: Session,
    entity_id: str,
    *,
    operator_id: str | None = None,
    cascade: bool = False,
) -> None:
    if not cascade:
        delete_named_entity(db, WholesaleSupplier, entity_id, operator_id=operator_id)
        return

    supplier = get_named_entity(db, WholesaleSupplier, entity_id)
    impact = get_supplier_delete_impact(db, entity_id)
    refs = _collect_supplier_refs(db, supplier)
    deleted_name = supplier.name

    # 1. Supply links
    if refs["line_ids"]:
        db.query(SupplyLink).filter(SupplyLink.voucher_line_id.in_(refs["line_ids"])).delete(
            synchronize_session=False
        )

    # 2. Stock movements (must precede voucher_line deletion due to RESTRICT + CheckConstraint)
    if refs["movement_clauses"]:
        db.query(WholesaleStockMovement).filter(or_(*refs["movement_clauses"])).delete(
            synchronize_session=False
        )

    # 3. Write-offs
    if refs["write_off_clauses"]:
        db.query(WholesaleWriteOff).filter(or_(*refs["write_off_clauses"])).delete(
            synchronize_session=False
        )

    # 4. Stock transfers (RESTRICT on voucher_id)
    for transfer in refs["transfers"]:
        db.delete(transfer)
    db.flush()

    # 5. Receivings (RESTRICT on shipment_id; must precede Shipment deletion)
    for receiving in refs["receivings"]:
        db.delete(receiving)
    db.flush()

    # 6. Shipments
    for shipment in refs["shipments"]:
        db.delete(shipment)
    db.flush()

    # 7. Supplier vouchers (cascades lines, payments, costs)
    for voucher in refs["vouchers"]:
        db.delete(voucher)
    db.flush()

    # 8. Preserve customer orders while clearing references to this deleted supplier
    db.query(CustomerOrderLine).filter(
        func.lower(func.trim(CustomerOrderLine.supplier_name)) == refs["name"]
    ).update({CustomerOrderLine.supplier_name: ""}, synchronize_session=False)

    # 9. Supplier record + audit log
    db.delete(supplier)
    record_audit_log(
        db,
        branch_id=None,
        entity_type=WholesaleSupplier.__tablename__,
        entity_id=entity_id,
        action="cascade_delete",
        operator_id=operator_id,
        summary=f"Cascade deleted supplier {deleted_name}",
        payload={"name": deleted_name, "cascade": True, "counts": impact["counts"]},
    )
    _commit(db, "Could not delete this supplier")


def _collect_customer_refs(db: Session, customer: WholesaleCustomer) -> dict:
    name = customer.name.strip().casefold()
    orders = (
        db.query(CustomerOrder)
        .filter(
            (CustomerOrder.customer_id == customer.id)
            | (func.lower(func.trim(CustomerOrder.customer_name)) == name)
        )
        .all()
    )
    order_ids = [o.id for o in orders]
    order_line_ids = (
        [
            row[0]
            for row in db.query(CustomerOrderLine.id)
            .filter(CustomerOrderLine.order_id.in_(order_ids))
            .all()
        ]
        if order_ids
        else []
    )

    payment_clauses = [
        WholesalePayment.customer_id == customer.id,
        func.lower(func.trim(WholesalePayment.customer_name)) == name,
    ]
    if order_ids:
        payment_clauses.append(WholesalePayment.order_id.in_(order_ids))

    movement_clauses = [func.lower(func.trim(WholesaleStockMovement.customer_name)) == name]
    if order_ids:
        movement_clauses.append(WholesaleStockMovement.order_id.in_(order_ids))

    allocation_clauses = [func.lower(func.trim(AllocationEvent.customer_name)) == name]
    if order_ids:
        allocation_clauses.append(AllocationEvent.order_id.in_(order_ids))

    write_off_clauses = []
    if order_ids:
        write_off_clauses.append(
            and_(WholesaleWriteOff.reference_type == "order", WholesaleWriteOff.reference_id.in_(order_ids))
        )
    if order_line_ids:
        write_off_clauses.append(
            and_(WholesaleWriteOff.subject_type == "order_line", WholesaleWriteOff.subject_id.in_(order_line_ids))
        )

    cleared_voucher_line_filter = (
        (SupplierVoucherLine.customer_id == customer.id)
        | (func.lower(func.trim(SupplierVoucherLine.customer_name)) == name)
    )

    return {
        "name": name,
        "orders": orders,
        "order_ids": order_ids,
        "order_line_ids": order_line_ids,
        "payment_predicate": or_(*payment_clauses),
        "movement_predicate": or_(*movement_clauses),
        "allocation_predicate": or_(*allocation_clauses),
        "write_off_clauses": write_off_clauses,
        "cleared_voucher_line_filter": cleared_voucher_line_filter,
    }


def get_customer_delete_impact(db: Session, entity_id: str) -> dict:
    customer = get_named_entity(db, WholesaleCustomer, entity_id)
    refs = _collect_customer_refs(db, customer)
    counts = {
        "orders": len(refs["orders"]),
        "payments": int(
            db.query(func.count(WholesalePayment.id)).filter(refs["payment_predicate"]).scalar() or 0
        ),
        "stock_movements": int(
            db.query(func.count(WholesaleStockMovement.id)).filter(refs["movement_predicate"]).scalar() or 0
        ),
        "write_offs": (
            int(
                db.query(func.count(WholesaleWriteOff.id))
                .filter(or_(*refs["write_off_clauses"]))
                .scalar()
                or 0
            )
            if refs["write_off_clauses"]
            else 0
        ),
        "allocation_events": int(
            db.query(func.count(AllocationEvent.id)).filter(refs["allocation_predicate"]).scalar() or 0
        ),
        "cleared_voucher_lines": int(
            db.query(func.count(SupplierVoucherLine.id))
            .filter(refs["cleared_voucher_line_filter"])
            .scalar()
            or 0
        ),
    }
    total_records = sum(counts.values())
    return {
        "customer_id": customer.id,
        "name": customer.name,
        "has_records": total_records > 0,
        "total_records": total_records,
        "counts": counts,
    }


def delete_customer(
    db: Session,
    entity_id: str,
    *,
    operator_id: str | None = None,
    cascade: bool = False,
) -> None:
    if not cascade:
        delete_named_entity(db, WholesaleCustomer, entity_id, operator_id=operator_id)
        return

    customer = get_named_entity(db, WholesaleCustomer, entity_id)
    impact = get_customer_delete_impact(db, entity_id)
    refs = _collect_customer_refs(db, customer)
    deleted_name = customer.name

    # 1. Supply links
    if refs["order_line_ids"]:
        db.query(SupplyLink).filter(SupplyLink.order_line_id.in_(refs["order_line_ids"])).delete(
            synchronize_session=False
        )

    # 2. Allocation events
    db.query(AllocationEvent).filter(refs["allocation_predicate"]).delete(synchronize_session=False)

    # 3. Write-offs
    if refs["write_off_clauses"]:
        db.query(WholesaleWriteOff).filter(or_(*refs["write_off_clauses"])).delete(
            synchronize_session=False
        )

    # 4. Stock movements (must precede CustomerOrder deletion due to RESTRICT on order_id)
    db.query(WholesaleStockMovement).filter(refs["movement_predicate"]).delete(
        synchronize_session=False
    )
    db.flush()

    # 5. Customer orders (cascades lines & order-linked payments)
    for order in refs["orders"]:
        db.delete(order)
    db.flush()

    # 6. Any standalone customer payments (e.g., voucher customer receipts)
    db.query(WholesalePayment).filter(refs["payment_predicate"]).delete(synchronize_session=False)

    # 7. Preserve supplier vouchers while clearing references to this deleted customer
    db.query(SupplierVoucherLine).filter(refs["cleared_voucher_line_filter"]).update(
        {SupplierVoucherLine.customer_id: None, SupplierVoucherLine.customer_name: ""},
        synchronize_session=False,
    )

    # 8. Customer record + audit log
    db.delete(customer)
    record_audit_log(
        db,
        branch_id=None,
        entity_type=WholesaleCustomer.__tablename__,
        entity_id=entity_id,
        action="cascade_delete",
        operator_id=operator_id,
        summary=f"Cascade deleted customer {deleted_name}",
        payload={"name": deleted_name, "cascade": True, "counts": impact["counts"]},
    )
    _commit(db, "Could not delete this customer")


def ensure_preset_colors(db: Session) -> None:
    """Ensure the default preset colors exist on fresh databases without duplicating existing rows."""
    existing_names = {
        row.name.strip().casefold()
        for row in db.query(WholesaleColor).all()
    }
    pending_names = {
        pending.name.strip().casefold()
        for pending in db.new
        if isinstance(pending, WholesaleColor)
    }
    added = False
    for name in PRESET_WHOLESALE_COLORS:
        key = name.casefold()
        if key in existing_names or key in pending_names:
            continue
        db.add(
            WholesaleColor(
                name=name,
                canonical_name=canonical_color_key(name),
                is_preset=True,
                active=True,
            )
        )
        added = True
    if added:
        db.flush()


def color_synonyms_map(db: Session) -> dict[str, str]:
    """Return lowercase color-name -> canonical-key map from built-in rules plus `wholesale_colors`."""
    mapping = dict(BUILTIN_COLOR_SYNONYMS)
    for row in db.query(WholesaleColor).all():
        name_key = (row.name or "").strip().casefold()
        canon_key = (row.canonical_name or "").strip().casefold() or canonical_color_key(name_key)
        if name_key and canon_key:
            mapping[name_key] = canon_key
    return mapping


def list_colors(db: Session, search: str = "", include_inactive: bool = False, page: int = 1, page_size: int = 200):
    if db.query(WholesaleColor.id).first() is None:
        ensure_preset_colors(db)
    return list_named_entities(db, WholesaleColor, search, include_inactive, page, page_size)


def create_color(
    db: Session,
    name: str,
    *,
    canonical_name: str = "",
    active: bool = True,
    operator_id: str | None = None,
) -> WholesaleColor:
    ensure_preset_colors(db)
    clean_name = validate_color_name(name)
    assert_named_entity_name_available(db, WholesaleColor, clean_name)
    canon = (canonical_name or "").strip().lower() or canonical_color_key(clean_name)
    if canon != clean_name.casefold():
        existing_canon = (
            db.query(WholesaleColor)
            .filter(func.lower(WholesaleColor.canonical_name) == canon)
            .first()
        )
        if existing_canon is not None:
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                f"Color '{clean_name}' is already an alias for '{existing_canon.name}'",
            )
    entity = WholesaleColor(name=clean_name, canonical_name=canon, is_preset=False, active=active)
    db.add(entity)
    db.flush()
    record_audit_log(
        db,
        branch_id=None,
        entity_type=WholesaleColor.__tablename__,
        entity_id=entity.id,
        action="create",
        operator_id=operator_id,
        summary=f"Created color {clean_name}",
        payload={"name": clean_name, "canonical_name": canon, "active": active},
    )
    _commit(db, "An entry with this name already exists")
    db.refresh(entity)
    return entity


def update_color(
    db: Session,
    entity_id: str,
    payload,
    *,
    operator_id: str | None = None,
) -> WholesaleColor:
    ensure_preset_colors(db)
    entity = get_named_entity(db, WholesaleColor, entity_id)
    updates = payload.model_dump(exclude_unset=True)
    expected_version = updates.pop("expected_version", None)
    assert_expected_version(entity, expected_version)
    if "name" in updates and updates["name"] is not None:
        clean_name = validate_color_name(updates["name"])
        assert_named_entity_name_available(db, WholesaleColor, clean_name, entity.id)
        updates["name"] = clean_name
        if "canonical_name" not in updates:
            updates["canonical_name"] = canonical_color_key(clean_name)
    if "canonical_name" in updates and updates["canonical_name"] is not None:
        updates["canonical_name"] = updates["canonical_name"].strip().lower() or canonical_color_key(
            updates.get("name", entity.name)
        )
    for field, value in updates.items():
        setattr(entity, field, value)
    record_audit_log(
        db,
        branch_id=None,
        entity_type=WholesaleColor.__tablename__,
        entity_id=entity.id,
        action="update",
        operator_id=operator_id,
        summary=f"Updated color {entity.name}",
        payload={"name": entity.name, "canonical_name": entity.canonical_name, "active": entity.active},
    )
    _commit(db, "An entry with this name already exists")
    db.refresh(entity)
    return entity


def delete_color(db: Session, entity_id: str, *, operator_id: str | None = None) -> None:
    ensure_preset_colors(db)
    delete_named_entity(db, WholesaleColor, entity_id, operator_id=operator_id)
