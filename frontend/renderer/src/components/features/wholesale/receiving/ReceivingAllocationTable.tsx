import React, { useMemo, useState } from "react";
import { type Session } from "@renderer/lib/auth";
import { hasTextSelection } from "@renderer/lib/selection";
import { Button } from "@renderer/components/ui/Button";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  PackageIcon,
} from "@renderer/components/ui/icons";
import {
  TableContainer,
  Tbody,
  Td,
  Th,
  Thead,
  Tr,
} from "@renderer/components/ui/Table";
import { ProductCell } from "../shared/ProductCell";
import { ChipsWithTotal } from "../shared/ChipsWithTotal";
import { Pagination } from "../shared/directory/Pagination";
import {
  matchesDateRange,
  type TabDateFilterValue,
} from "../shared/directory/TabDateFilter";
import { formatDate, groupByDateDescending } from "../shared/shared";
import { formatSets, PAIRS_PER, type UnitConversions } from "../shared/units";
import { serializeColorPairs } from "../inventory/stock";
import {
  AllocationCorrectionModal,
  colorPairs,
  type CorrectionTarget,
} from "./AllocationCorrectionModal";
import { type ReceivingProductListRow } from "./receivingsApi";

interface VoucherAllocation {
  id: string;
  number: string;
  supplier: string;
  customers: string[];
  pairs: number;
  colors: Record<string, number>;
  targets: CorrectionTarget[];
}
interface AllocationRow {
  key: string;
  date: string;
  code: string;
  description: string;
  conversions: UnitConversions;
  received: number;
  unallocated: number;
  unallocatedColors: Record<string, number>;
  colorsComplete: boolean;
  unmatchedTargets: CorrectionTarget[];
  allocations: VoucherAllocation[];
  suppliers: string[];
  customerPairs: Record<string, number>;
  companyPairs: number;
  unlinkedPairs: number;
}

/** Summarizes the physical gate package(s) backing an allocation row. */
function PackageSources({
  targets,
}: {
  targets: CorrectionTarget[];
}): React.JSX.Element {
  const packages = new Map<
    string,
    {
      pairs: number;
      colors: Record<string, number>;
      conversions?: CorrectionTarget["unitConversions"];
    }
  >();
  for (const target of targets) {
    const existing = packages.get(target.label) ?? {
      pairs: 0,
      colors: {},
      conversions: target.unitConversions,
    };
    for (const [color, pairs] of Object.entries(target.colors)) {
      existing.pairs += pairs;
      existing.colors[color] = (existing.colors[color] ?? 0) + pairs;
    }
    packages.set(target.label, existing);
  }
  if (packages.size === 0) {
    return (
      <span className="text-xs text-text-muted">
        Package details unavailable
      </span>
    );
  }
  return (
    <div className="space-y-1.5 text-xs text-text-secondary">
      {[...packages.entries()].map(([label, source]) => (
        <div key={label}>
          <p className="font-medium text-text-primary">{label}</p>
          <p className="text-text-muted">
            {Object.entries(source.colors)
              .map(
                ([color, pairs]) =>
                  `${color}: ${formatSets(pairs, source.conversions)}`,
              )
              .join(", ")}
          </p>
        </div>
      ))}
    </div>
  );
}

export function ReceivingAllocationTable({
  session,
  rows,
  loading,
  dateFilter,
  unallocatedOnly,
  page,
  onPageChange,
  onOpenVoucher,
}: {
  session: Session;
  rows: ReceivingProductListRow[];
  loading: boolean;
  dateFilter: TabDateFilterValue;
  unallocatedOnly: boolean;
  page: number;
  onPageChange: (page: number) => void;
  onOpenVoucher?: (voucherId: string) => void;
}): React.JSX.Element {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [correction, setCorrection] = useState<CorrectionTarget | null>(null);
  const datedRows = useMemo(() => {
    const grouped = new Map<string, AllocationRow>();
    for (const product of rows)
      for (const src of product.sources) {
        if (!matchesDateRange(src.received_on, dateFilter)) continue;
        const key = JSON.stringify([src.received_on || "", product.stock_code]);
        const row = grouped.get(key) ?? {
          key,
          date: src.received_on || "",
          code: product.stock_code,
          description: product.description,
          conversions: product.unit_conversions ?? PAIRS_PER,
          received: 0,
          unallocated: 0,
          unallocatedColors: {},
          colorsComplete: true,
          unmatchedTargets: [],
          allocations: [],
          suppliers: [],
          customerPairs: {},
          companyPairs: 0,
          unlinkedPairs: 0,
        };
        row.received += src.quantity_pairs;
        row.unallocated += src.unmatched_pairs ?? 0;
        const available = colorPairs(
          src.color_breakdown,
          src.unit,
          src.unit_conversions,
        );
        for (const allocation of src.allocations ?? []) {
          const colorMap = colorPairs(
            allocation.color_breakdown ?? "",
            src.unit,
            src.unit_conversions,
          );
          for (const [color, pairs] of Object.entries(colorMap))
            available[color] = (available[color] ?? 0) - pairs;
          const supplierName = (allocation.supplier_name || "").trim();
          const namedCustomer = (allocation.customer_name || "").trim();
          const customerLabel =
            namedCustomer ||
            (allocation.voucher_line_id === null
              ? "Customer assignment pending"
              : "Stock");
          if (supplierName && !row.suppliers.includes(supplierName)) {
            row.suppliers.push(supplierName);
          }
          if (namedCustomer) {
            row.customerPairs[namedCustomer] =
              (row.customerPairs[namedCustomer] ?? 0) +
              (allocation.quantity_pairs ?? 0);
          } else if (allocation.voucher_line_id === null) {
            row.unlinkedPairs += allocation.quantity_pairs ?? 0;
          } else {
            row.companyPairs += allocation.quantity_pairs ?? 0;
          }
          let entry = row.allocations.find(
            (a) => a.id === allocation.voucher_id,
          );
          if (!entry) {
            entry = {
              id: allocation.voucher_id,
              number: allocation.voucher_no,
              supplier: supplierName,
              customers: [],
              pairs: 0,
              colors: {},
              targets: [],
            };
            row.allocations.push(entry);
          }
          if (supplierName && !entry.supplier) entry.supplier = supplierName;
          if (!entry.customers.includes(customerLabel)) {
            entry.customers.push(customerLabel);
          }
          entry.pairs += allocation.quantity_pairs;
          for (const [color, pairs] of Object.entries(colorMap))
            entry.colors[color] = (entry.colors[color] ?? 0) + pairs;
          entry.targets.push({
            itemId: src.item_id,
            allocationId: allocation.allocation_id,
            currentVoucherId: allocation.voucher_id,
            stockCode: product.stock_code,
            label: `${formatDate(src.received_on)} · ${src.gate} · Pkg #${src.package_no}`,
            colors: colorMap,
            unitConversions: src.unit_conversions,
          });
        }
        if ((src.unmatched_pairs ?? 0) > 0) {
          const valid =
            Object.values(available).every((v) => v >= 0) &&
            Object.values(available).reduce((a, b) => a + b, 0) ===
              src.unmatched_pairs;
          if (!valid) row.colorsComplete = false;
          else {
            const positive = Object.fromEntries(
              Object.entries(available).filter(([, pairs]) => pairs > 0),
            );
            for (const [color, pairs] of Object.entries(positive))
              row.unallocatedColors[color] =
                (row.unallocatedColors[color] ?? 0) + pairs;
            row.unmatchedTargets.push({
              itemId: src.item_id,
              allocationId: null,
              stockCode: product.stock_code,
              label: `${formatDate(src.received_on)} · ${src.gate} · Pkg #${src.package_no}`,
              colors: positive,
              unitConversions: src.unit_conversions,
            });
          }
        }
        grouped.set(key, row);
      }
    const sortCustomers = (list: string[]): string[] =>
      [...list].sort((a, b) => {
        if (a === "Stock" && b !== "Stock") return 1;
        if (b === "Stock" && a !== "Stock") return -1;
        return a.localeCompare(b);
      });

    return [...grouped.values()]
      .map((row) => ({
        ...row,
        allocations: row.allocations.map((a) => ({
          ...a,
          customers: sortCustomers(a.customers),
        })),
      }))
      .filter((row) => !unallocatedOnly || row.unallocated > 0)
      .sort(
        (a, b) => b.date.localeCompare(a.date) || a.code.localeCompare(b.code),
      );
  }, [rows, dateFilter, unallocatedOnly]);
  const pageCount = Math.max(1, Math.ceil(datedRows.length / 15));
  const currentPage = Math.min(page, pageCount);
  const groups = groupByDateDescending(
    datedRows.slice((currentPage - 1) * 15, currentPage * 15),
    (row) => row.date,
  );
  function colorsOrTotal(
    colors: Record<string, number>,
    pairs: number,
    conversions: UnitConversions,
  ): React.JSX.Element {
    return pairs > 0 &&
      Object.values(colors).reduce((a, b) => a + b, 0) === pairs ? (
      <ChipsWithTotal
        breakdown={serializeColorPairs(colors, conversions.set)}
        unit="set"
        conversions={conversions}
      />
    ) : (
      <span className="text-xs text-text-secondary">
        {formatSets(pairs, conversions)}
      </span>
    );
  }
  if (loading)
    return (
      <div className="py-16 text-center text-sm text-text-muted">
        Loading receiving allocations...
      </div>
    );
  if (!datedRows.length)
    return (
      <div className="m-6 flex min-h-56 flex-col items-center justify-center rounded-xl border border-dashed border-border bg-bg-subtle/30 p-6 text-center">
        <PackageIcon className="mb-2 h-6 w-6 text-text-muted" />
        <p className="text-sm font-semibold text-text-primary">
          {unallocatedOnly
            ? "No unallocated products found"
            : "No receiving allocations found"}
        </p>
        <p className="mt-1 text-xs text-text-muted">
          Try a different date or search.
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
                  <Th>Product</Th>
                  <Th>Customer</Th>
                  <Th>Supplier</Th>
                  <Th className="w-24 text-center">Voucher</Th>
                  <Th>Received</Th>
                  <Th>Allocated</Th>
                  <Th>Unallocated</Th>
                </Tr>
              </Thead>
              <Tbody>
                {group.items.map((row) => (
                  <React.Fragment key={row.key}>
                    <Tr className="hover:bg-bg-subtle/40">
                      <Td>
                        <div className="flex items-center gap-2.5">
                          <button
                            type="button"
                            aria-expanded={expanded.has(row.key)}
                            aria-label={`View allocation details for ${row.code} on ${row.date}`}
                            onClick={() =>
                              setExpanded((previous) => {
                                const next = new Set(previous);
                                if (next.has(row.key)) next.delete(row.key);
                                else next.add(row.key);
                                return next;
                              })
                            }
                            className="rounded p-1 text-text-muted hover:text-text-primary"
                          >
                            {expanded.has(row.key) ? (
                              <ChevronDownIcon className="h-4 w-4" />
                            ) : (
                              <ChevronRightIcon className="h-4 w-4" />
                            )}
                          </button>
                          <ProductCell
                            stockCode={row.code}
                            description={row.description}
                          />
                        </div>
                      </Td>
                      <Td>
                        {row.allocations.length === 0 ? (
                          <span className="text-xs text-text-muted">—</span>
                        ) : (
                          <div className="space-y-0.5 text-xs">
                            {Object.entries(row.customerPairs)
                              .sort(([a], [b]) => a.localeCompare(b))
                              .map(([cust, pairs]) => (
                                <div
                                  key={cust}
                                  className="flex items-center gap-1.5"
                                >
                                  <span className="select-text truncate font-medium text-brand">
                                    {cust}
                                  </span>
                                  <span className="select-text text-text-muted">-</span>
                                  <span className="select-text whitespace-nowrap font-mono text-text-secondary">
                                    {formatSets(pairs, row.conversions)}
                                  </span>
                                </div>
                              ))}
                            {row.unlinkedPairs > 0 && (
                              <div className="select-text text-[11px] font-medium text-warning">
                                Customer assignment pending ·{" "}
                                {formatSets(row.unlinkedPairs, row.conversions)}
                              </div>
                            )}
                            {row.companyPairs > 0 && (
                              <div className="flex items-center gap-1.5">
                                <span className="select-text truncate font-medium text-text-muted">
                                  ATS
                                </span>
                                <span className="select-text text-text-muted">-</span>
                                <span className="select-text whitespace-nowrap font-mono text-text-secondary">
                                  {formatSets(row.companyPairs, row.conversions)}
                                </span>
                              </div>
                            )}
                          </div>
                        )}
                      </Td>
                      <Td>
                        {row.suppliers.length > 0 ? (
                          <span className="text-xs font-medium text-text-primary">
                            {row.suppliers.join(", ")}
                          </span>
                        ) : (
                          <span className="text-xs text-text-muted">—</span>
                        )}
                      </Td>
                      <Td className="text-center">
                        {row.allocations.length > 0 ? (
                          <button
                            type="button"
                            aria-expanded={expanded.has(row.key)}
                            aria-label={`Toggle vouchers for ${row.code}`}
                            onClick={() =>
                              setExpanded((previous) => {
                                const next = new Set(previous);
                                if (next.has(row.key)) next.delete(row.key);
                                else next.add(row.key);
                                return next;
                              })
                            }
                            className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-border bg-bg-subtle px-2 py-0.5 text-xs font-medium text-text-secondary transition-colors hover:border-brand/50 hover:text-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                          >
                            <svg
                              className="h-3.5 w-3.5"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth={1.75}
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              aria-hidden="true"
                            >
                              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                              <polyline points="14 2 14 8 20 8" />
                              <line x1="8" y1="13" x2="16" y2="13" />
                              <line x1="8" y1="17" x2="13" y2="17" />
                            </svg>
                            <span className="font-mono font-semibold">
                              {row.allocations.length}
                            </span>
                          </button>
                        ) : (
                          <span className="text-xs text-text-muted">—</span>
                        )}
                      </Td>
                      <Td>{formatSets(row.received, row.conversions)}</Td>
                      <Td>
                        {formatSets(
                          row.allocations.reduce((sum, a) => sum + a.pairs, 0),
                          row.conversions,
                        )}
                      </Td>
                      <Td
                        className={
                          row.unallocated > 0
                            ? "font-semibold text-warning"
                            : "text-text-muted"
                        }
                      >
                        {formatSets(row.unallocated, row.conversions)}
                      </Td>
                    </Tr>
                    {expanded.has(row.key) && (
                      <Tr className="hover:bg-transparent">
                        <Td
                          colSpan={7}
                          className="bg-bg-subtle py-2.5 pl-10 pr-3 sm:py-2.5"
                        >
                          <TableContainer className="rounded-lg border border-border bg-bg-base shadow-none">
                            <Thead className="static bg-bg-subtle/70">
                              <Tr className="hover:bg-transparent">
                                <Th className="border-r-0">Voucher</Th>
                                <Th className="border-r-0">
                                  Colors &amp; quantities
                                </Th>
                                <Th className="border-r-0">
                                  Receiving gate packages
                                </Th>
                                <Th aria-label="Actions" className="border-r-0" />
                              </Tr>
                            </Thead>
                            <Tbody>
                              {row.allocations.map((allocation) => (
                                <Tr key={allocation.id}>
                                  <Td className="border-r-0 font-mono font-semibold">
                                    {onOpenVoucher ? (
                                      <span
                                        role="link"
                                        tabIndex={0}
                                        onClick={() => {
                                          if (hasTextSelection()) return;
                                          onOpenVoucher(allocation.id);
                                        }}
                                        onKeyDown={(e) => {
                                          if (
                                            e.key === "Enter" ||
                                            e.key === " "
                                          ) {
                                            e.preventDefault();
                                            onOpenVoucher(allocation.id);
                                          }
                                        }}
                                        className="select-text cursor-pointer font-mono font-semibold text-brand hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand rounded"
                                      >
                                        {allocation.number}
                                      </span>
                                    ) : (
                                      allocation.number
                                    )}
                                  </Td>
                                  <Td className="border-r-0">
                                    {colorsOrTotal(
                                      allocation.colors,
                                      allocation.pairs,
                                      row.conversions,
                                    )}
                                  </Td>
                                  <Td className="border-r-0">
                                    <PackageSources
                                      targets={allocation.targets}
                                    />
                                  </Td>
                                  <Td className="border-r-0 text-right">
                                    <Button
                                      size="sm"
                                      variant="secondary"
                                      onClick={() =>
                                        setCorrection({
                                          ...allocation.targets[0],
                                          alternatives: allocation.targets,
                                        })
                                      }
                                    >
                                      Adjust
                                    </Button>
                                  </Td>
                                </Tr>
                              ))}
                              {row.unallocated > 0 && (
                                <Tr>
                                  <Td className="border-r-0 font-semibold text-warning">
                                    Unallocated
                                  </Td>
                                  <Td className="border-r-0">
                                    {row.colorsComplete ? (
                                      colorsOrTotal(
                                        row.unallocatedColors,
                                        row.unallocated,
                                        row.conversions,
                                      )
                                    ) : (
                                      <span className="text-xs text-text-muted">
                                        {formatSets(
                                          row.unallocated,
                                          row.conversions,
                                        )}{" "}
                                        · Color details unavailable
                                      </span>
                                    )}
                                  </Td>
                                  <Td className="border-r-0">
                                    <PackageSources
                                      targets={row.unmatchedTargets}
                                    />
                                  </Td>
                                  <Td className="border-r-0 text-right">
                                    {row.unmatchedTargets.length > 0 && (
                                      <Button
                                        size="sm"
                                        variant="secondary"
                                        onClick={() =>
                                          setCorrection({
                                            ...row.unmatchedTargets[0],
                                            alternatives: row.unmatchedTargets,
                                          })
                                        }
                                      >
                                        Assign
                                      </Button>
                                    )}
                                  </Td>
                                </Tr>
                              )}
                              {!row.allocations.length && !row.unallocated && (
                                <Tr>
                                  <Td
                                    colSpan={5}
                                    className="border-r-0 text-text-muted"
                                  >
                                    No allocation details.
                                  </Td>
                                </Tr>
                              )}
                            </Tbody>
                          </TableContainer>
                        </Td>
                      </Tr>
                    )}
                  </React.Fragment>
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
      {correction && (
        <AllocationCorrectionModal
          session={session}
          target={correction}
          onClose={() => setCorrection(null)}
        />
      )}
    </div>
  );
}
