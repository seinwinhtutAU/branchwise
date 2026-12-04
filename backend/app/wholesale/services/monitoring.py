from collections import defaultdict

from sqlalchemy.orm import Session

from app.wholesale.services.inventory import (
    delivered_pairs_by_order,
)
from app.wholesale.services.master_data import stock_code_identity_map
from app.wholesale.services.money import voucher_totals
from app.wholesale.services.orders import list_orders
from app.wholesale.services.snapshot_loader import WholesaleSnapshot
from app.wholesale.services.supplier_vouchers_service import list_vouchers


def unpaid_vouchers(
    db: Session, branch_id: str | None, *, vouchers=None
) -> dict:
    rows = []
    for voucher in (vouchers if vouchers is not None else list_vouchers(db, branch_id)):
        totals = voucher_totals(voucher)
        if totals["balance_due"] <= 0:
            continue
        rows.append({
            "voucher_id": voucher.id,
            "voucher_no": voucher.voucher_no,
            "supplier_name": voucher.supplier_name,
            "balance_due": totals["balance_due"],
            "voucher_date": voucher.voucher_date,
        })
    return {"count": len(rows), "rows": rows}


def wholesale_summary_snapshot(
    db: Session,
    branch_id: str | None,
    window=None,
) -> dict:
    from app.wholesale.services.dashboard import _stock_values, revenue_dashboard

    snapshot = WholesaleSnapshot(db, branch_id)
    code_map = snapshot.code_map
    records = snapshot.records

    total_on_hand_pairs = 0
    total_supplier_pairs = 0
    total_transit_pairs = 0
    total_allocated_pairs = 0
    total_owed_pairs = 0
    total_available_pairs = 0

    loc_totals: dict[str, int] = defaultdict(int)

    for rec in records:
        for loc in rec.get("locations", []):
            loc_name = loc.get("location", "").strip()
            loc_pairs = max(0, int(loc.get("on_hand_pairs", 0)))
            if loc_name:
                loc_totals[loc_name] += loc_pairs

        total_on_hand_pairs += max(0, int(rec.get("on_hand_pairs", 0)))

        total_supplier_pairs += max(0, int(rec.get("at_supplier_pairs", 0)))
        total_transit_pairs += max(0, int(rec.get("in_transit_pairs", 0)))
        total_allocated_pairs += max(0, int(rec.get("allocated_pairs", 0)))
        total_available_pairs += max(0, int(rec.get("available_pairs", 0)))
        total_owed_pairs += max(0, int(rec.get("owed_to_customers_pairs", 0)))

    on_hand_sets = round(total_on_hand_pairs / 6)
    supplier_sets = round(total_supplier_pairs / 6)
    transit_sets = round(total_transit_pairs / 6)
    incoming_sets = supplier_sets + transit_sets
    allocated_sets = round(total_allocated_pairs / 6)
    # Same rule as the Products screen and Stock Records: only goods in a warehouse can be
    # promised, so goods counted at a gate that is not a warehouse are not available yet.
    available_sets = round(total_available_pairs / 6)
    # What is counted but neither set aside nor free in a warehouse: stock at a receiving gate that
    # is not a warehouse and has not been moved on. Worked out from the same rounded figures as its
    # neighbours, so the stages always add up to the whole.
    at_gate_sets = max(0, on_hand_sets - allocated_sets - available_sets)
    backlog_sets = max(0, round((total_owed_pairs - total_allocated_pairs) / 6))

    committed_sets = allocated_sets

    # Locations
    location_rows = []
    color_map = {
        "market street gate.": "#5252E8",
        "market street gate": "#5252E8",
        "market street gate": "#5252E8",
        "downtown gate": "#0D9488",
        "mandalay": "#E88B1A",
    }
    if loc_totals:
        for loc_name, pairs in sorted(loc_totals.items(), key=lambda x: x[1], reverse=True):
            sets = round(pairs / 6)
            c = color_map.get(loc_name.lower(), "#5252E8")
            location_rows.append({"name": loc_name, "sets": sets, "color": c})

    # Fulfillment (historical CustomerOrders + SupplierVoucher customer lines)
    all_orders = snapshot.all_orders
    all_vouchers = snapshot.all_vouchers
    active_orders = snapshot.active_orders
    voucher_customer_lines = [
        line
        for voucher in all_vouchers
        for line in voucher.lines
        if (line.customer_name or "").strip()
    ]
    total_demand = sum(
        sum(line.quantity_pairs for line in order.lines)
        for order in active_orders
    ) + sum(max(0, line.quantity_pairs) for line in voucher_customer_lines)
    if total_demand > 0:
        delivered_pairs_dict = snapshot.delivered_by_order
        delivered_sum = sum(
            sum(pairs_map.values()) for pairs_map in delivered_pairs_dict.values()
        ) + sum(
            min(max(0, line.quantity_pairs), max(0, line.delivered_quantity_pairs or 0))
            for line in voucher_customer_lines
        )
        del_pct = min(100, max(0, round(delivered_sum / total_demand * 100)))
        alloc_pct = min(100 - del_pct, max(0, round(total_allocated_pairs / total_demand * 100)))
        wait_pct = max(0, 100 - del_pct - alloc_pct)
        fulfillment = {
            "delivered_pct": del_pct,
            "allocated_pct": alloc_pct,
            "waiting_pct": wait_pct,
            "open_pct": alloc_pct + wait_pct,
        }
    else:
        # No orders yet: nothing has been delivered, allocated or is waiting.
        fulfillment = {"delivered_pct": 0, "allocated_pct": 0, "waiting_pct": 0, "open_pct": 0}

    if window is None:
        from app.wholesale.routers.common import resolve_window
        window = resolve_window("30d", None, None)
    revenue = revenue_dashboard(
        db,
        branch_id,
        window,
        records=records,
        code_map=code_map,
        all_orders=all_orders,
        all_vouchers=all_vouchers,
    )
    palette = ["#5252E8", "#7575EA", "#A2A2F1", "#C7C7F7"]
    factories = [
        {"name": row["factory_name"], "revenue": row["delivered_revenue"], "color": palette[min(index, len(palette) - 1)]}
        for index, row in enumerate((revenue["factories"] if revenue else [])[:4])
    ]
    revenue_this_period = revenue["delivered_revenue"]["value"] if revenue else 0.0

    vouchers = unpaid_vouchers(db, branch_id, vouchers=all_vouchers)
    to_pay_suppliers = sum(float(r["balance_due"]) for r in vouchers["rows"])
    money_received = float(revenue["collected"]["value"]) if revenue else 0.0
    unpaid_by_customers = float(revenue["receivables"]) if revenue else 0.0
    if revenue:
        potential_sales = float(revenue.get("potential_stock_sales_value", 0) or 0)
        stock_cost = float(revenue.get("inventory_cost_value", 0) or 0)
    else:
        potential_sales, stock_cost = _stock_values(db, branch_id, records=records, code_map=code_map)
    inventory_value = stock_cost if stock_cost > 0 else potential_sales

    return {
        "physical_stock_sets": on_hand_sets,
        "available_sets": available_sets,
        "committed_sets": committed_sets,
        "incoming_stock_sets": incoming_sets,
        "supplier_sets": supplier_sets,
        "transit_sets": transit_sets,
        "backlog_sets": backlog_sets,
        "money_received": money_received,
        "unpaid_by_customers": unpaid_by_customers,
        "to_pay_suppliers": to_pay_suppliers,
        "inventory_value": inventory_value,
        "pipeline": {
            "supplier_sets": supplier_sets,
            "transit_sets": transit_sets,
            "on_hand_sets": on_hand_sets,
            "allocated_sets": committed_sets,
            "available_sets": available_sets,
            "at_gate_sets": at_gate_sets,
            # Every set of stock, in one place on its way to a customer: not sent yet, on the way,
            # at a gate, set aside in a warehouse, or free in a warehouse. The five parts add up to it.
            "total_sets": supplier_sets + transit_sets + at_gate_sets + committed_sets + available_sets,
        },
        "locations": location_rows,
        "fulfillment": fulfillment,
        "revenue_this_period": revenue_this_period,
        "factories": factories,
    }

