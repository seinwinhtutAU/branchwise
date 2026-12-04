"""The Receiving screen's backend: what is due to arrive at a gate, and what actually
turned up once the packages are opened. See app/wholesale/services/receivings_service.py for the
transactions and app/wholesale/services/receivings.py for the derived figures."""

from datetime import date
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Response, status
from sqlalchemy.orm import Session

from app.core.media_hmac import sign_media_url_list
from app.core.security import get_current_app_user
from app.db.session import get_db
from app.models.user import User
from app.wholesale.models.entities import Receiving, ReceivingCost, ReceivingItem, ReceivingPackage
from app.wholesale.schemas.receivings import (
    DailyReceivingIn,
    PackageBatchUpdate,
    PackageUpdate,
    ReceivingCostIn,
    ReceivingCreate,
    ReceivingItemAllocationIn,
    ReceivingAllocationCorrectionIn,
    ReceivingUpdate,
)
from app.services.branches import resolve_wholesale_branch_id
from app.wholesale.services.lifecycle import get_allowed_receiving_actions
from app.wholesale.services.receiving_allocations import (
    list_gates_summary,
    list_pending_voucher_needs,
    list_receiving_product_summary,
    set_manual_allocation,
    correct_receiving_allocation,
    eligible_allocation_voucher_ids,
)
from app.wholesale.services.receivings import (
    ItemLike,
    PackageLike,
    checked_pct,
    cost_by_stage,
    counted_pairs,
    opened_count,
    receiving_status,
)
from app.wholesale.services.receivings_service import (
    create_receiving,
    delete_package,
    delete_receiving,
    ensure_daily_receiving,
    get_receiving,
    list_receivings_page,
    replace_costs,
    update_package,
    update_receiving,
)
from app.wholesale.routers.common import paginate, require_wholesale
from app.wholesale.services.master_data import stored_inventory_group, stored_inventory_groups

router = APIRouter(prefix="/api/wholesale/receivings", tags=["wholesale"])


def _item_out(item: ReceivingItem) -> dict:
    allocations_raw = getattr(item, "voucher_allocations", None) or []
    allocations = [
        {
            "allocation_id": alloc.id,
            "voucher_id": alloc.voucher_id,
            "voucher_no": alloc.voucher.voucher_no if getattr(alloc, "voucher", None) is not None else "",
            "voucher_line_id": alloc.voucher_line_id,
            "supplier_name": alloc.voucher.supplier_name if getattr(alloc, "voucher", None) is not None else "",
            "quantity_pairs": alloc.quantity_pairs,
            "is_manual": bool(alloc.is_manual),
        }
        for alloc in allocations_raw
    ]
    return {
        "item_id": item.id,
        "stock_code": item.stock_code,
        "description": item.description,
        "product_group": stored_inventory_group(item),
        "inventory_groups": stored_inventory_groups(item),
        "color_breakdown": item.color_breakdown,
        "colors": item.colors,
        "quantity": item.quantity_pairs / item.unit_conversions[item.unit.value],
        "unit": item.unit.value,
        "unit_conversions": item.unit_conversions,
        "quantity_pairs": item.quantity_pairs,
        "allocations": allocations,
    }


def _package_out(package: ReceivingPackage) -> dict:
    items_like = [ItemLike(quantity_pairs=item.quantity_pairs) for item in package.items]
    return {
        "package_id": package.id,
        "package_no": package.package_no,
        "opened": package.opened,
        "received_on": package.received_on,
        "note": package.note,
        "items": [_item_out(item) for item in package.items],
        "quantity_pairs": sum(item.quantity_pairs for item in items_like),
    }


def _cost_out(cost: ReceivingCost) -> dict:
    image_url, image_urls = sign_media_url_list(cost.image_url, getattr(cost, "image_urls", None))
    return {
        "cost_id": cost.id,
        "cost_date": cost.cost_date,
        "stage": cost.stage,
        "carrier": cost.carrier,
        "kind": cost.kind,
        "amount": float(cost.amount),
        "currency_code": cost.currency_code,
        "original_amount": float(cost.original_amount) if cost.original_amount is not None else None,
        "exchange_rate": float(cost.exchange_rate) if cost.exchange_rate is not None else None,
        "image_url": image_url,
        "image_urls": image_urls,
        "note": cost.note,
    }


def _receiving_out(receiving: Receiving) -> dict:
    packages = sorted(receiving.packages, key=lambda entry: entry.package_no)
    packages_like = [
        PackageLike(opened=package.opened, items=[ItemLike(quantity_pairs=item.quantity_pairs) for item in package.items])
        for package in packages
    ]
    expected = receiving.total_quantity_pairs
    counted = counted_pairs(packages_like)
    costs = [(cost.stage, float(cost.amount)) for cost in receiving.costs]
    opened = opened_count(packages_like)
    status_str = receiving_status(packages_like, expected)
    allowed_actions = get_allowed_receiving_actions(status_str, opened_packages_count=opened)

    return {
        "receiving_id": receiving.id,
        "branch_id": receiving.branch_id,
        "receiving_no": receiving.receiving_no,
        "shipment_id": receiving.shipment_id,
        "stop_id": receiving.stop_id,
        "shipment_no": receiving.shipment_no,
        "voucher_no": receiving.voucher_no,
        "supplier_id": getattr(receiving, "supplier_id", None),
        "supplier_name": receiving.supplier_name,
        "gate": receiving.gate,
        "received_on": receiving.received_on,
        "total_packages": receiving.total_packages,
        "total_quantity_pairs": receiving.total_quantity_pairs,
        "total_unit": receiving.total_unit.value,
        "packages": [_package_out(package) for package in packages],
        "costs": [_cost_out(cost) for cost in receiving.costs],
        "counted_quantity_pairs": counted,
        "expected_quantity_pairs": expected,
        "quantity_difference_pairs": counted - expected,
        "opened_package_count": opened,
        "checked_pct": checked_pct(packages_like),
        "receiving_status": status_str,
        "allowed_actions": allowed_actions,
        "version_id": getattr(receiving, "version_id", 1),
        "total_cost": sum(float(cost.amount) for cost in receiving.costs),
        "cost_by_stage": cost_by_stage(costs, stages=[]),
        "created_at": receiving.created_at,
        "updated_at": receiving.updated_at,
    }


@router.get("")
def list_receivings_endpoint(
    search: Annotated[str, Query(max_length=100)] = "",
    voucher_no: Annotated[str | None, Query(max_length=50)] = None,
    gate: Annotated[str | None, Query(max_length=255)] = None,
    date_from: date | None = None,
    date_to: date | None = None,
    receiving_status_filter: Annotated[str | None, Query(alias="receiving_status")] = None,
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=2000)] = 100,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
    response: Response = None,
) -> list[dict]:
    require_wholesale(user)
    receivings, sql_total = list_receivings_page(
        db,
        user.branch_id,
        search=search,
        voucher_no=voucher_no,
        gate=gate,
        date_from=date_from,
        date_to=date_to,
        receiving_status_filter=receiving_status_filter,
        page=page,
        page_size=page_size,
    )
    rows = [_receiving_out(receiving) for receiving in receivings]
    if sql_total is not None:
        if response is not None:
            response.headers["X-Total-Count"] = str(sql_total)
        return rows
    if receiving_status_filter:
        rows = [row for row in rows if row["receiving_status"] == receiving_status_filter]
    return paginate(rows, page, page_size, response)


@router.get("/gates-summary")
def gates_summary_endpoint(
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    require_wholesale(user)
    return list_gates_summary(db, user.branch_id)


@router.get("/product-list")
def receiving_product_list_endpoint(
    gate: Annotated[str | None, Query(max_length=255)] = None,
    date_from: date | None = None,
    date_to: date | None = None,
    search: Annotated[str, Query(max_length=100)] = "",
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> list[dict]:
    require_wholesale(user)
    effective_gate = None if gate == "__ALL__" else gate
    return list_receiving_product_summary(
        db,
        user.branch_id,
        gate=effective_gate,
        date_from=date_from,
        date_to=date_to,
        search=search,
    )


@router.get("/pending-needs")
def receiving_pending_needs_endpoint(
    gate: Annotated[str | None, Query(max_length=255)] = None,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    require_wholesale(user)
    effective_gate = None if gate == "__ALL__" else gate
    return list_pending_voucher_needs(db, user.branch_id, gate=effective_gate)


@router.put("/items/{item_id}/allocation")
def reassign_receiving_item_endpoint(
    item_id: str,
    payload: ReceivingItemAllocationIn,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    require_wholesale(user)
    return set_manual_allocation(
        db,
        user.branch_id,
        item_id,
        payload.voucher_id,
        quantity_pairs=payload.quantity_pairs,
        operator_id=user.id,
    )


@router.get("/items/{item_id}/eligible-vouchers")
def eligible_receiving_vouchers_endpoint(
    item_id: str,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    require_wholesale(user)
    return eligible_allocation_voucher_ids(db, user.branch_id, item_id)


@router.post("/items/{item_id}/allocation-corrections")
def correct_receiving_allocation_endpoint(
    item_id: str,
    payload: ReceivingAllocationCorrectionIn,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    require_wholesale(user)
    return correct_receiving_allocation(
        db, user.branch_id, item_id, payload.source_allocation_id,
        payload.target_voucher_id, payload.colors, payload.reason, user.id,
    )


@router.post("/daily")
def ensure_daily_receiving_endpoint(
    payload: DailyReceivingIn,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    require_wholesale(user)
    branch_id = resolve_wholesale_branch_id(user, payload.branch_id, db)
    return _receiving_out(ensure_daily_receiving(db, branch_id, payload, operator_id=user.id))


@router.get("/{receiving_id}")
def get_receiving_endpoint(
    receiving_id: str,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    require_wholesale(user)
    return _receiving_out(get_receiving(db, receiving_id, user.branch_id))


@router.post("", status_code=status.HTTP_201_CREATED)
def create_receiving_endpoint(
    payload: ReceivingCreate,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    require_wholesale(user)
    branch_id = resolve_wholesale_branch_id(user, payload.branch_id, db)
    return _receiving_out(create_receiving(db, branch_id, payload, operator_id=user.id))


@router.patch("/{receiving_id}")
def update_receiving_endpoint(
    receiving_id: str,
    payload: ReceivingUpdate,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    require_wholesale(user)
    return _receiving_out(update_receiving(db, receiving_id, user.branch_id, payload, operator_id=user.id))


@router.delete("/{receiving_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_receiving_endpoint(
    receiving_id: str,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> None:
    require_wholesale(user)
    delete_receiving(db, receiving_id, user.branch_id, operator_id=user.id)


@router.patch("/{receiving_id}/packages/{package_id}")
def update_package_endpoint(
    receiving_id: str,
    package_id: str,
    payload: PackageUpdate,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    require_wholesale(user)
    return _receiving_out(update_package(db, receiving_id, package_id, user.branch_id, payload, operator_id=user.id))


@router.delete("/{receiving_id}/packages/{package_id}")
def delete_package_endpoint(
    receiving_id: str,
    package_id: str,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    require_wholesale(user)
    return _receiving_out(delete_package(db, receiving_id, package_id, user.branch_id, operator_id=user.id))


@router.put("/{receiving_id}/packages/batch")
def update_packages_batch_endpoint(
    receiving_id: str,
    payload: PackageBatchUpdate,
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    require_wholesale(user)
    from app.wholesale.services.receivings_service import update_packages_batch
    return _receiving_out(update_packages_batch(db, receiving_id, user.branch_id, payload, operator_id=user.id))


@router.put("/{receiving_id}/costs")
def replace_costs_endpoint(
    receiving_id: str,
    payload: list[ReceivingCostIn],
    user: User = Depends(get_current_app_user),
    db: Session = Depends(get_db),
) -> dict:
    require_wholesale(user)
    return _receiving_out(replace_costs(db, receiving_id, user.branch_id, payload, operator_id=user.id))
