import { canonicalStockCode } from "../masterData/masterData";
import { colorPairsForText, serializeColorPairs } from "../inventory/stock";
import { type VoucherReceivingLineSummary } from "./supplierVouchersApi";

/** Match the voucher's product rows while preserving the individual receiving sources. */
export function groupReceivingProducts(
  lines: VoucherReceivingLineSummary[],
): VoucherReceivingLineSummary[] {
  const rows: VoucherReceivingLineSummary[] = [];
  const byCode = new Map<string, VoucherReceivingLineSummary>();
  for (const line of lines) {
    const code = canonicalStockCode(line.stock_code).trim().toLowerCase();
    const row = code ? byCode.get(code) : undefined;
    if (!row) {
      const copy = {
        ...line,
        sources: [...line.sources],
        gates: line.gates.map((g) => ({ ...g })),
        warehouses: line.warehouses.map((w) => ({ ...w })),
      };
      rows.push(copy);
      if (code) byCode.set(code, copy);
      continue;
    }
    const merge = (left: string, right: string): string => {
      const totals = colorPairsForText(left, row.unit, row.unit_conversions);
      for (const [color, pairs] of Object.entries(
        colorPairsForText(right, line.unit, line.unit_conversions),
      ))
        totals[color] = (totals[color] ?? 0) + pairs;
      return serializeColorPairs(totals, row.unit_conversions?.set);
    };
    row.ordered_color_breakdown = merge(
      row.ordered_color_breakdown,
      line.ordered_color_breakdown,
    );
    row.received_color_breakdown = merge(
      row.received_color_breakdown,
      line.received_color_breakdown,
    );
    row.ordered_pairs += line.ordered_pairs;
    row.received_pairs += line.received_pairs;
    row.lost_pairs += line.lost_pairs;
    row.remaining_pairs = Math.max(
      0,
      row.ordered_pairs - row.received_pairs - row.lost_pairs,
    );
    row.extra_pairs = Math.max(
      0,
      row.received_pairs + row.lost_pairs - row.ordered_pairs,
    );
    const sourceIds = new Set(row.sources.map((s) => s.allocation_id));
    row.sources.push(
      ...line.sources.filter((s) => !sourceIds.has(s.allocation_id)),
    );
    // Location figures in the API are already aggregated by product and gate.
    for (const gate of line.gates) {
      const existing = row.gates.find(
        (g) => g.gate.trim().toLowerCase() === gate.gate.trim().toLowerCase(),
      );
      if (existing) {
        existing.received_pairs = Math.max(
          existing.received_pairs,
          gate.received_pairs,
        );
        existing.waiting_pairs = Math.max(
          existing.waiting_pairs,
          gate.waiting_pairs,
        );
      } else row.gates.push({ ...gate });
    }
    for (const warehouse of line.warehouses) {
      const existing = row.warehouses.find(
        (w) =>
          w.location.trim().toLowerCase() ===
          warehouse.location.trim().toLowerCase(),
      );
      if (existing)
        existing.quantity_pairs = Math.max(
          existing.quantity_pairs,
          warehouse.quantity_pairs,
        );
      else row.warehouses.push({ ...warehouse });
    }
  }
  return rows;
}
