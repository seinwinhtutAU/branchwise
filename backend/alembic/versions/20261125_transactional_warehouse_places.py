"""Convert legacy warehouse-gate receivings into explicit confirmed stock transfers."""

from __future__ import annotations

from typing import Sequence, Union

from alembic import op
from sqlalchemy.orm import Session

revision: str = "20261125_transactional_wh"
down_revision: Union[str, Sequence[str], None] = "20261124_voucher_deliveries"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    session = Session(bind=bind)
    try:
        from app.wholesale.models.entities import (
            Receiving,
            StockTransfer,
            StockTransferLine,
            SupplierVoucher,
            WholesaleUnit,
        )
        from app.wholesale.models.master_data import WholesalePlace
        from app.wholesale.services.master_data import (
            legacy_product_group,
            stock_code_identity_map,
        )
        from app.wholesale.services.stock_transfers import (
            _counted_at_gates,
            _moved_out,
            _transfers,
        )

        legacy_warehouses = {
            name.strip().lower()
            for (name,) in session.query(WholesalePlace.name)
            .filter(WholesalePlace.is_warehouse.is_(True))
            .all()
            if (name or "").strip()
        }
        if not legacy_warehouses:
            return

        code_map = stock_code_identity_map(session)
        voucher_keys = {
            (r.voucher_no, r.branch_id)
            for r in session.query(Receiving.voucher_no, Receiving.branch_id).distinct().all()
            if r.voucher_no
        }

        for voucher_no, branch_id in voucher_keys:
            voucher_query = session.query(SupplierVoucher).filter(
                SupplierVoucher.voucher_no == voucher_no
            )
            if branch_id is not None:
                voucher_query = voucher_query.filter(SupplierVoucher.branch_id == branch_id)
            voucher = voucher_query.first()
            if voucher is None:
                continue

            counted = _counted_at_gates(session, voucher, code_map)
            moved = _moved_out(_transfers(session, voucher.id), code_map)
            for gate, products in counted.items():
                if gate.strip().lower() not in legacy_warehouses:
                    continue
                lines: list[StockTransferLine] = []
                moved_on = None
                for code, entry in sorted(products.items()):
                    gone = moved.get(gate, {}).get(code, {})
                    left = {
                        color: pairs - gone.get(color, 0)
                        for color, pairs in entry["colors"].items()
                        if pairs - gone.get(color, 0) > 0
                    }
                    total_left = sum(left.values())
                    if total_left <= 0:
                        continue
                    text = ",".join(f"{color}{pairs}p" for color, pairs in sorted(left.items()))
                    entry_date = entry.get("counted_on")
                    if entry_date and (moved_on is None or entry_date > moved_on):
                        moved_on = entry_date
                    lines.append(
                        StockTransferLine(
                            stock_code=code,
                            description=entry["description"],
                            product_group=legacy_product_group(entry["product_group"]),
                            inventory_group=entry["product_group"],
                            inventory_groups=entry["inventory_groups"],
                            color_breakdown=text,
                            unit=WholesaleUnit.PAIR,
                            unit_conversions=entry["unit_conversions"],
                            quantity_pairs=total_left,
                            counted_color_breakdown=text,
                            counted_quantity_pairs=total_left,
                        )
                    )
                if lines:
                    transfer_date = moved_on or voucher.voucher_date
                    session.add(
                        StockTransfer(
                            branch_id=voucher.branch_id,
                            voucher_id=voucher.id,
                            voucher_no=voucher.voucher_no,
                            supplier_name=voucher.supplier_name,
                            from_location=gate,
                            to_location=gate,
                            moved_on=transfer_date,
                            counted_on=transfer_date,
                            note="Migrated warehouse receiving",
                            recorded_by_user_id="system-migration",
                            lines=lines,
                        )
                    )

        session.query(WholesalePlace).filter(WholesalePlace.is_warehouse.is_(True)).update(
            {WholesalePlace.is_warehouse: False}, synchronize_session=False
        )
        session.flush()
    finally:
        session.close()


def downgrade() -> None:
    pass
