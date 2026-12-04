import React, { useMemo } from "react";
import { PackageIcon } from "@renderer/components/ui/icons";
import {
  TableContainer,
  Tbody,
  Td,
  Th,
  Thead,
  Tr,
} from "@renderer/components/ui/Table";
import { ProductCell } from "../shared/ProductCell";
import { GROUP_LABELS } from "../shared/products";
import { ChipsWithTotal } from "../shared/ChipsWithTotal";
import { Pagination } from "../shared/directory/Pagination";
import {
  formatDate,
  groupByDateDescending,
  parseColorQty,
} from "../shared/shared";
import { PAIRS_PER, toPairs, type UnitConversions } from "../shared/units";
import { serializeColorPairs } from "../inventory/stock";
import { type ReceivingProductListRow } from "./receivingsApi";

interface DatedProductRow {
  key: string;
  received_on: string;
  stock_code: string;
  groups: string[];
  description: string;
  color_breakdown: string;
  unit: ReceivingProductListRow["unit"];
  unit_conversions: UnitConversions;
}

export function ReceivingProductListTable({
  rows,
  loading,
  page,
  onPageChange,
}: {
  rows: ReceivingProductListRow[];
  loading: boolean;
  page: number;
  onPageChange: (nextPage: number) => void;
}): React.JSX.Element {
  const datedRows = useMemo(() => {
    const out: DatedProductRow[] = [];
    for (const row of rows) {
      const conversions = row.unit_conversions ?? PAIRS_PER;
      const byDate = new Map<string, Record<string, number>>();
      for (const src of row.sources) {
        const date = src.received_on || "";
        const colors = byDate.get(date) ?? {};
        for (const parsed of parseColorQty(src.color_breakdown)) {
          const color = parsed.color.trim().toLowerCase();
          if (color)
            colors[color] =
              (colors[color] ?? 0) +
              toPairs(
                parsed.qty,
                parsed.unit ?? src.unit,
                src.unit_conversions ?? conversions,
              );
        }
        byDate.set(date, colors);
      }
      const groups = (
        row.inventory_groups?.length
          ? row.inventory_groups
          : row.product_group
            ? [row.product_group]
            : []
      ).map((g) => GROUP_LABELS[g as keyof typeof GROUP_LABELS] ?? g);
      for (const [date, colors] of byDate)
        out.push({
          key: `${date}|${row.stock_code}`,
          received_on: date,
          stock_code: row.stock_code,
          groups,
          description: row.description,
          color_breakdown:
            serializeColorPairs(colors, conversions.set ?? 6) ||
            row.color_breakdown,
          unit: row.unit,
          unit_conversions: conversions,
        });
    }
    return out.sort(
      (a, b) =>
        b.received_on.localeCompare(a.received_on) ||
        a.stock_code.localeCompare(b.stock_code),
    );
  }, [rows]);
  const pageCount = Math.max(1, Math.ceil(datedRows.length / 15));
  const currentPage = Math.min(page, pageCount);
  const groups = groupByDateDescending(
    datedRows.slice((currentPage - 1) * 15, currentPage * 15),
    (row) => row.received_on,
  );
  if (loading)
    return (
      <div className="py-16 text-center text-sm text-text-muted">
        Loading product summary...
      </div>
    );
  if (!datedRows.length)
    return (
      <div className="m-6 flex min-h-56 flex-col items-center justify-center rounded-xl border border-dashed border-border bg-bg-subtle/30 p-6 text-center">
        <PackageIcon className="mb-2 h-6 w-6 text-text-muted" />
        <p className="text-sm font-semibold text-text-primary">
          No received products found
        </p>
        <p className="mt-1 text-xs text-text-muted">
          Record opened packages to see products grouped by receiving date here.
        </p>
      </div>
    );
  return (
    <div className="min-h-0 flex-1 overflow-auto px-4 py-4 sm:px-6">
      <div className="space-y-5">
        {groups.map((group) => (
          <section key={group.dateKey} className="space-y-2">
            <h3 className="text-xs font-semibold text-text-secondary">
              {group.dateKey ? formatDate(group.dateKey) : "Undated"} (
              {group.items.length})
            </h3>
            <TableContainer className="border border-border shadow-none">
              <Thead>
                <Tr>
                  <Th className="min-w-[13rem]">Product</Th>
                  <Th className="min-w-[12rem]">Received</Th>
                </Tr>
              </Thead>
              <Tbody>
                {group.items.map((row) => (
                  <Tr key={row.key} className="hover:bg-bg-subtle/40">
                    <Td>
                      <ProductCell
                        stockCode={row.stock_code}
                        groups={row.groups}
                        description={row.description}
                      />
                    </Td>
                    <Td>
                      {row.color_breakdown ? (
                        <ChipsWithTotal
                          breakdown={row.color_breakdown}
                          unit={row.unit}
                          conversions={row.unit_conversions}
                        />
                      ) : (
                        <span className="text-xs text-text-muted">—</span>
                      )}
                    </Td>
                  </Tr>
                ))}
              </Tbody>
            </TableContainer>
          </section>
        ))}
        <Pagination
          page={currentPage}
          pageCount={pageCount}
          onPageChange={onPageChange}
        />
      </div>
    </div>
  );
}
