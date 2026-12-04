import { canonicalStockCode } from "@renderer/components/features/wholesale/masterData/masterData";
import {
  colorPairsForText,
  serializeColorPairs,
} from "@renderer/components/features/wholesale/inventory/stock";
import {
  DEFAULT_CURRENCY,
  type CurrencyCode,
} from "@renderer/components/features/wholesale/shared/currency";
import {
  PAIRS_PER,
  type Unit,
  type UnitConversions,
} from "@renderer/components/features/wholesale/shared/units";
import { colorQtyPairs } from "@renderer/components/features/wholesale/shared/shared";
import { type SupplierVoucherLine } from "./supplierVouchers";

export interface CustomerAllocation {
  voucher_line_id?: string;
  customer_id?: string | null;
  customer_name: string;
  color_breakdown: string;
  selling_currency_code: CurrencyCode;
  selling_price: number;
  original_selling_price: number | null;
  selling_exchange_rate: number | null;
  delivered_quantity_pairs: number;
  color_override: boolean;
}

export interface GroupedProductRow {
  rowKey: string;
  baseLine: SupplierVoucherLine;
  allocations: CustomerAllocation[];
  stockLineId?: string;
}

function pairsPerUnit(unit: Unit, conversions?: UnitConversions): number {
  if (unit === "pair") return 1;
  return conversions?.[unit] ?? PAIRS_PER[unit] ?? 6;
}

export function mergeColorBreakdowns(
  breakdowns: Array<{ text: string; unit: Unit; conversions?: UnitConversions }>,
  targetUnit: Unit,
  targetConversions?: UnitConversions,
): string {
  const totals: Record<string, number> = {};
  for (const b of breakdowns) {
    for (const [color, pairs] of Object.entries(
      colorPairsForText(b.text, b.unit, b.conversions),
    )) {
      if (pairs > 0) totals[color] = (totals[color] ?? 0) + pairs;
    }
  }
  return serializeColorPairs(totals, pairsPerUnit(targetUnit, targetConversions));
}

export function remainingStockColorsForRow(
  orderedBreakdown: string,
  unit: Unit,
  conversions: UnitConversions | undefined,
  allocations: CustomerAllocation[],
): { pairsMap: Record<string, number>; totalPairs: number; overColors: string[] } {
  const ordered = colorPairsForText(orderedBreakdown, unit, conversions);
  const assigned: Record<string, number> = {};
  for (const alloc of allocations) {
    if (!alloc.customer_name.trim()) continue;
    for (const [color, pairs] of Object.entries(
      colorPairsForText(alloc.color_breakdown, unit, conversions),
    )) {
      assigned[color] = (assigned[color] ?? 0) + pairs;
    }
  }

  const allColors = new Set([...Object.keys(ordered), ...Object.keys(assigned)]);
  const pairsMap: Record<string, number> = {};
  const overColors: string[] = [];
  let totalPairs = 0;

  for (const color of allColors) {
    const diff = (ordered[color] ?? 0) - (assigned[color] ?? 0);
    if (diff < 0) {
      overColors.push(color);
    } else if (diff > 0) {
      pairsMap[color] = diff;
      totalPairs += diff;
    }
  }

  return { pairsMap, totalPairs, overColors };
}

export function groupVoucherLinesByProduct(
  lines: SupplierVoucherLine[],
): GroupedProductRow[] {
  const groups: GroupedProductRow[] = [];
  const byCode = new Map<string, GroupedProductRow>();

  for (const line of lines) {
    const code = canonicalStockCode(line.stock_code).trim().toLowerCase();
    const existing = code ? byCode.get(code) : undefined;

    const alloc: CustomerAllocation | null = (line.customer_name ?? "").trim()
      ? {
          voucher_line_id: line.voucher_line_id,
          customer_id: line.customer_id,
          customer_name: (line.customer_name ?? "").trim(),
          color_breakdown: line.color_breakdown,
          selling_currency_code: (line.selling_currency_code ?? DEFAULT_CURRENCY) as CurrencyCode,
          selling_price: line.selling_price ?? 0,
          original_selling_price: line.original_selling_price ?? null,
          selling_exchange_rate: line.selling_exchange_rate ?? null,
          delivered_quantity_pairs: line.delivered_quantity_pairs ?? 0,
          color_override: Boolean(line.color_override),
        }
      : null;

    if (!existing) {
      const row: GroupedProductRow = {
        rowKey: code ? `prod:${code}` : line.voucher_line_id,
        baseLine: { ...line },
        allocations: alloc ? [alloc] : [],
        stockLineId: alloc ? undefined : line.voucher_line_id,
      };
      groups.push(row);
      if (code) byCode.set(code, row);
    } else {
      existing.baseLine = {
        ...existing.baseLine,
        quantity_pairs: existing.baseLine.quantity_pairs + line.quantity_pairs,
        received_quantity_pairs:
          (existing.baseLine.received_quantity_pairs ?? 0) +
          (line.received_quantity_pairs ?? 0),
        lost_quantity_pairs:
          (existing.baseLine.lost_quantity_pairs ?? 0) +
          (line.lost_quantity_pairs ?? 0),
        color_breakdown: mergeColorBreakdowns(
          [
            {
              text: existing.baseLine.color_breakdown,
              unit: existing.baseLine.unit,
              conversions: existing.baseLine.unit_conversions,
            },
            {
              text: line.color_breakdown,
              unit: line.unit,
              conversions: line.unit_conversions,
            },
          ],
          existing.baseLine.unit,
          existing.baseLine.unit_conversions,
        ),
      };
      if (alloc) {
        existing.allocations.push(alloc);
      } else if (!existing.stockLineId) {
        existing.stockLineId = line.voucher_line_id;
      }
    }
  }

  return groups;
}

export function expandGroupedProductRows(
  rows: GroupedProductRow[],
): SupplierVoucherLine[] {
  const result: SupplierVoucherLine[] = [];

  for (const row of rows) {
    const base = row.baseLine;
    const validAllocs = row.allocations.filter(
      (a) => a.customer_name.trim() !== "" && a.color_breakdown.trim() !== "",
    );

    if (validAllocs.length === 0) {
      const pendingSingle =
        row.allocations.length === 1 &&
        row.allocations[0].customer_name.trim() !== ""
          ? row.allocations[0]
          : null;
      result.push({
        ...base,
        voucher_line_id:
          pendingSingle?.voucher_line_id ??
          row.stockLineId ??
          base.voucher_line_id,
        customer_id: pendingSingle?.customer_id ?? null,
        customer_name: pendingSingle?.customer_name.trim() ?? "",
        selling_price: pendingSingle?.selling_price ?? base.selling_price ?? 0,
        selling_currency_code:
          pendingSingle?.selling_currency_code ??
          base.selling_currency_code ??
          DEFAULT_CURRENCY,
        original_selling_price:
          pendingSingle?.original_selling_price ??
          base.original_selling_price ??
          null,
        selling_exchange_rate:
          pendingSingle?.selling_exchange_rate ??
          base.selling_exchange_rate ??
          null,
        delivered_quantity_pairs:
          pendingSingle?.delivered_quantity_pairs ?? 0,
      });
      continue;
    }

    for (let i = 0; i < validAllocs.length; i++) {
      const alloc = validAllocs[i];
      const pairs = colorQtyPairs(
        alloc.color_breakdown,
        base.unit,
        base.unit_conversions,
      );
      if (pairs <= 0) continue;
      result.push({
        ...base,
        voucher_line_id:
          alloc.voucher_line_id ?? `${base.voucher_line_id}::cust-${i}`,
        customer_id: alloc.customer_id ?? null,
        customer_name: alloc.customer_name.trim(),
        color_breakdown: alloc.color_breakdown.trim(),
        quantity_pairs: pairs,
        selling_currency_code: alloc.selling_currency_code,
        selling_price: alloc.selling_price,
        original_selling_price: alloc.original_selling_price,
        selling_exchange_rate: alloc.selling_exchange_rate,
        delivered_quantity_pairs: alloc.delivered_quantity_pairs,
        color_override: alloc.color_override,
      });
    }

    const { pairsMap, totalPairs } = remainingStockColorsForRow(
      base.color_breakdown,
      base.unit,
      base.unit_conversions,
      validAllocs,
    );
    if (totalPairs > 0) {
      result.push({
        ...base,
        voucher_line_id: row.stockLineId ?? `${base.voucher_line_id}::stock`,
        customer_id: null,
        customer_name: "",
        color_breakdown: serializeColorPairs(
          pairsMap,
          pairsPerUnit(base.unit, base.unit_conversions),
        ),
        quantity_pairs: totalPairs,
        selling_currency_code: DEFAULT_CURRENCY,
        selling_price: 0,
        original_selling_price: null,
        selling_exchange_rate: null,
        delivered_quantity_pairs: 0,
      });
    }
  }

  return result;
}
