import React, { useMemo, useState } from "react";
import { type Session } from "@renderer/lib/auth";
import { hasTextSelection } from "@renderer/lib/selection";
import { Button } from "@renderer/components/ui/Button";
import { Pill } from "@renderer/components/ui/Pill";
import { Spinner } from "@renderer/components/ui/Spinner";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  PackageIcon,
  TruckIcon,
  WarehouseIcon,
} from "@renderer/components/ui/icons";
import {
  TableContainer,
  Tbody,
  Td,
  Th,
  Thead,
  Tr,
} from "@renderer/components/ui/Table";
import { canonicalStockCode } from "../masterData/masterData";
import { ChipsWithTotal } from "../shared/ChipsWithTotal";
import { ProductCell } from "../shared/ProductCell";
import { formatDate } from "../shared/shared";
import { formatSets, formatTotalSets, PAIRS_PER } from "../shared/units";
import { serializeColorPairs } from "../inventory/stock";
import { type StandaloneReceivingTarget } from "../receiving/receivings";
import {
  AllocationCorrectionModal,
  colorPairs,
  type CorrectionTarget,
} from "../receiving/AllocationCorrectionModal";
import { groupReceivingProducts } from "./groupReceivingProducts";
import { type SupplierVoucherLine } from "./supplierVouchers";
import {
  type VoucherReceivingLineSummary,
  type VoucherReceivingSource,
  type VoucherReceivingSummary,
} from "./supplierVouchersApi";

function groupSources(
  sources: VoucherReceivingSource[],
): VoucherReceivingSource[][] {
  const groups = new Map<string, VoucherReceivingSource[]>();
  for (const source of sources) {
    const key = source.package_id || `allocation:${source.allocation_id}`;
    const group = groups.get(key) ?? [];
    group.push(source);
    groups.set(key, group);
  }
  return [...groups.values()];
}

function buildCorrectionTargets(
  line: VoucherReceivingLineSummary,
  currentVoucherId: string | undefined,
): CorrectionTarget[] {
  return line.sources.map((source) => ({
    itemId: source.item_id,
    unitConversions: source.unit_conversions,
    allocationId: source.allocation_id,
    currentVoucherId,
    stockCode: line.stock_code,
    label: `${formatDate(source.received_on)} · ${source.gate} · Pkg #${source.package_no}`,
    colors: colorPairs(
      source.color_breakdown,
      source.unit,
      source.unit_conversions,
    ),
  }));
}

function formatColumnTotal(
  lines: VoucherReceivingLineSummary[],
  field: "ordered_pairs" | "received_pairs" | "remaining_pairs",
): string {
  const totalsByRate = new Map<number, number>();
  for (const line of lines) {
    const rawSet = line.unit_conversions?.set;
    const rate =
      typeof rawSet === "number" && Number.isFinite(rawSet) && rawSet > 0
        ? rawSet
        : PAIRS_PER.set;
    totalsByRate.set(rate, (totalsByRate.get(rate) ?? 0) + line[field]);
  }
  if (totalsByRate.size === 0) {
    return formatTotalSets(0, PAIRS_PER);
  }
  const hasMixedRates = totalsByRate.size > 1;
  return [...totalsByRate.entries()]
    .map(([rate, pairs]) => {
      const formatted = formatTotalSets(pairs, { ...PAIRS_PER, set: rate });
      return hasMixedRates ? `${formatted} [${rate} pairs/set]` : formatted;
    })
    .join(" + ");
}

/**
 * Product-level Receiving comparison inside a Supplier Voucher:
 * Shows Product, Ordered, Received, Remaining to receive, and Customer name,
 * with expandable package-by-package details and one merged Adjust action per product.
 */
export function VoucherReceivingTable({
  session,
  summary,
  loading,
  voucherLines = [],
  onOpenStandaloneReceiving,
}: {
  session: Session;
  summary: VoucherReceivingSummary | undefined;
  loading: boolean;
  voucherLines?: SupplierVoucherLine[];
  onOpenStandaloneReceiving?: (
    target?: string | StandaloneReceivingTarget,
  ) => void;
}): React.JSX.Element {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [correction, setCorrection] = useState<CorrectionTarget | null>(null);

  const lines = useMemo(() => {
    const orderedLines = summary?.lines ?? [];
    const orderedCodes = new Set(
      orderedLines.map((line) =>
        canonicalStockCode(line.stock_code).trim().toLowerCase(),
      ),
    );
    const unlinkedExtras: VoucherReceivingLineSummary[] = (
      summary?.extra_items ?? []
    )
      .filter(
        (item) =>
          !orderedCodes.has(
            canonicalStockCode(item.stock_code).trim().toLowerCase(),
          ),
      )
      .map((item) => ({
        voucher_line_id: `extra:${item.stock_code}`,
        stock_code: item.stock_code,
        display_stock_code: item.stock_code,
        description: item.description,
        product_group: item.product_group,
        unit: item.unit,
        unit_conversions: item.unit_conversions,
        ordered_pairs: 0,
        ordered_color_breakdown: "",
        received_pairs: item.received_pairs,
        received_color_breakdown: item.received_color_breakdown,
        lost_pairs: 0,
        remaining_pairs: 0,
        extra_pairs: item.received_pairs,
        gates: item.gates,
        warehouses: item.warehouses,
        sources: item.sources,
      }));
    return groupReceivingProducts([...orderedLines, ...unlinkedExtras]);
  }, [summary?.lines, summary?.extra_items]);

  const customersByStockCode = useMemo(() => {
    const grouped = new Map<
      string,
      { customers: Map<string, number>; stockPairs: number }
    >();
    for (const entry of voucherLines) {
      const codeKey = canonicalStockCode(entry.stock_code).trim().toLowerCase();
      if (!codeKey) continue;
      let bucket = grouped.get(codeKey);
      if (!bucket) {
        bucket = { customers: new Map<string, number>(), stockPairs: 0 };
        grouped.set(codeKey, bucket);
      }
      const customerName = entry.customer_name?.trim() ?? "";
      if (customerName) {
        bucket.customers.set(
          customerName,
          (bucket.customers.get(customerName) ?? 0) + entry.quantity_pairs,
        );
      } else {
        bucket.stockPairs += entry.quantity_pairs;
      }
    }
    return grouped;
  }, [voucherLines]);

  if (loading) {
    return (
      <div className="flex items-center justify-center gap-2 py-12 text-sm text-text-muted">
        <Spinner className="h-4 w-4" />
        Loading product receiving summary...
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      {lines.length === 0 ? (
        <div className="flex min-h-40 flex-col items-center justify-center rounded-xl border border-dashed border-border bg-bg-subtle/30 p-6 text-center">
          <PackageIcon className="mb-2 h-6 w-6 text-text-muted" />
          <p className="text-sm font-semibold text-text-primary">
            No products ordered on this voucher yet
          </p>
        </div>
      ) : (
        <TableContainer className="border border-border shadow-none">
          <Thead>
            <Tr>
              <Th className="min-w-[12rem]">Product</Th>
              <Th className="min-w-[9rem]">Ordered</Th>
              <Th className="min-w-[9rem]">Received</Th>
              <Th className="min-w-[9rem]">Remaining to receive</Th>
              <Th className="min-w-[10rem]">Customer</Th>
            </Tr>
          </Thead>
          <Tbody>
            {lines.map((line) => {
              const codeKey = canonicalStockCode(line.stock_code)
                .trim()
                .toLowerCase();
              const customerSummary = customersByStockCode.get(codeKey);
              const isUnorderedExtra = line.ordered_pairs === 0 && line.received_pairs > 0;
              const done =
                !isUnorderedExtra &&
                line.remaining_pairs === 0 &&
                line.ordered_pairs > 0;
              const lineTargets = buildCorrectionTargets(
                line,
                summary?.voucher_id,
              );

              return (
                <React.Fragment key={line.voucher_line_id}>
                  <Tr className="hover:bg-bg-subtle/40">
                    <Td>
                      <div className="flex items-center gap-2.5">
                        <button
                          type="button"
                          aria-label={`Expand ${line.stock_code}`}
                          aria-expanded={expanded.has(line.voucher_line_id)}
                          onClick={() =>
                            setExpanded((previous) => {
                              const next = new Set(previous);
                              if (next.has(line.voucher_line_id)) {
                                next.delete(line.voucher_line_id);
                              } else {
                                next.add(line.voucher_line_id);
                              }
                              return next;
                            })
                          }
                          className="rounded p-1 text-text-muted hover:text-text-primary"
                        >
                          {expanded.has(line.voucher_line_id) ? (
                            <ChevronDownIcon className="h-4 w-4" />
                          ) : (
                            <ChevronRightIcon className="h-4 w-4" />
                          )}
                        </button>
                        <ProductCell
                          stockCode={line.stock_code}
                          displayCode={line.display_stock_code}
                          description={line.description}
                        />
                      </div>
                    </Td>
                    <Td>
                      <div className="space-y-1">
                        {isUnorderedExtra ? (
                          <span className="text-xs text-text-muted">
                            Not on order
                          </span>
                        ) : line.ordered_color_breakdown ? (
                          <ChipsWithTotal
                            breakdown={line.ordered_color_breakdown}
                            unit={line.unit}
                            conversions={line.unit_conversions}
                          />
                        ) : (
                          formatSets(line.ordered_pairs, line.unit_conversions)
                        )}
                      </div>
                    </Td>
                    <Td>
                      {line.received_pairs > 0 ? (
                        <div className="space-y-1">
                          {line.received_color_breakdown ? (
                            <ChipsWithTotal
                              breakdown={line.received_color_breakdown}
                              unit={line.unit}
                              conversions={line.unit_conversions}
                            />
                          ) : (
                            formatSets(
                              line.received_pairs,
                              line.unit_conversions,
                            )
                          )}
                          {line.received_pairs > line.ordered_pairs && (
                            <p className="mt-1 text-xs font-semibold text-warning">
                              Extra:{" "}
                              {formatSets(
                                line.received_pairs - line.ordered_pairs,
                                line.unit_conversions,
                              )}
                            </p>
                          )}
                        </div>
                      ) : (
                        <span className="text-xs text-text-muted">
                          Not received
                        </span>
                      )}
                    </Td>
                    <Td>
                      <span
                        className={
                          line.remaining_pairs > 0
                            ? "font-semibold text-warning"
                            : "text-text-muted"
                        }
                      >
                        {formatSets(
                          line.remaining_pairs,
                          line.unit_conversions,
                        )}
                      </span>
                      {line.lost_pairs > 0 && (
                        <p className="text-xs text-text-muted">
                          Recorded loss:{" "}
                          {formatSets(line.lost_pairs, line.unit_conversions)}
                        </p>
                      )}
                    </Td>
                    <Td>
                      {!customerSummary ||
                      (customerSummary.customers.size === 0 &&
                        customerSummary.stockPairs === 0) ? (
                        <span className="text-text-muted">—</span>
                      ) : (
                        <div className="space-y-0.5 text-xs">
                          {[...customerSummary.customers.entries()]
                            .sort(([a], [b]) => a.localeCompare(b))
                            .map(([name, pairs]) => (
                              <div
                                key={name}
                                className="flex items-center gap-1.5"
                              >
                                <span className="select-text truncate font-medium text-brand">
                                  {name}
                                </span>
                                <span className="select-text text-text-muted">-</span>
                                <span className="select-text whitespace-nowrap font-mono text-text-secondary">
                                  {formatSets(pairs, line.unit_conversions)}
                                </span>
                              </div>
                            ))}
                          {customerSummary.stockPairs > 0 && (
                            <div className="flex items-center gap-1.5">
                              <span className="select-text truncate font-medium text-text-muted">
                                ATS
                              </span>
                              <span className="select-text text-text-muted">-</span>
                              <span className="select-text whitespace-nowrap font-mono text-text-secondary">
                                {formatSets(
                                  customerSummary.stockPairs,
                                  line.unit_conversions,
                                )}
                              </span>
                            </div>
                          )}
                        </div>
                      )}
                    </Td>
                  </Tr>
                  {expanded.has(line.voucher_line_id) && (
                    <Tr className="hover:bg-transparent">
                      <Td colSpan={5} className="bg-bg-subtle p-3 sm:py-3">
                        <div className="space-y-3">
                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <span className="text-xs font-semibold text-text-secondary">
                              Detail
                            </span>
                            <div className="flex items-center gap-2">
                              {isUnorderedExtra ? (
                                <Pill tone="warning">
                                  Extra (not on order)
                                </Pill>
                              ) : done ? (
                                <Pill tone="success">
                                  {line.extra_pairs > 0
                                    ? `All received (+${formatSets(line.extra_pairs, line.unit_conversions)})`
                                    : "All received"}
                                </Pill>
                              ) : (
                                <Pill tone="warning">
                                  Short{" "}
                                  {formatSets(
                                    line.remaining_pairs,
                                    line.unit_conversions,
                                  )}
                                </Pill>
                              )}
                              {lineTargets.length > 0 && (
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  aria-label={`Adjust allocation · ${line.stock_code}`}
                                  onClick={() =>
                                    setCorrection({
                                      ...lineTargets[0],
                                      alternatives: lineTargets,
                                    })
                                  }
                                >
                                  Adjust
                                </Button>
                              )}
                            </div>
                          </div>
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-text-secondary">
                            <span className="font-semibold">Location:</span>
                            {line.warehouses.length === 0 &&
                              !line.gates.some((g) => g.waiting_pairs > 0) && (
                                <span>—</span>
                              )}
                            {line.warehouses.map((wh) => (
                              <span
                                key={`warehouse-${wh.location}`}
                                className="inline-flex items-center gap-1 rounded-md border border-success/30 bg-success-subtle/40 px-2 py-1"
                              >
                                <WarehouseIcon className="h-3 w-3 shrink-0 text-success" />
                                <strong className="font-semibold text-text-primary">
                                  {wh.location}
                                </strong>
                                <span>
                                  ·{" "}
                                  {formatSets(
                                    wh.quantity_pairs,
                                    line.unit_conversions,
                                  )}
                                </span>
                              </span>
                            ))}
                            {line.gates
                              .filter((g) => g.waiting_pairs > 0)
                              .map((g) => (
                                <span
                                  key={`gate-${g.gate}`}
                                  className="inline-flex items-center gap-1 rounded-md border border-warning/30 bg-warning-subtle/40 px-2 py-1"
                                >
                                  <TruckIcon className="h-3 w-3 shrink-0 text-warning" />
                                  <strong className="font-semibold text-text-primary">
                                    {g.gate}
                                  </strong>
                                  <span>
                                    ·{" "}
                                    {formatSets(
                                      g.waiting_pairs,
                                      line.unit_conversions,
                                    )}
                                  </span>
                                </span>
                              ))}
                          </div>
                          {line.sources.length === 0 ? (
                            <p className="text-xs text-text-muted">
                              No receiving sources yet.
                            </p>
                          ) : (
                            <TableContainer className="rounded-lg border border-border bg-bg-base shadow-none">
                              <Thead className="static bg-bg-subtle/70">
                                <Tr className="hover:bg-transparent">
                                  <Th className="border-r-0">Received date</Th>
                                  <Th className="border-r-0">Gate</Th>
                                  <Th className="border-r-0">Package</Th>
                                  <Th className="border-r-0">
                                    Allocated to this voucher
                                  </Th>
                                </Tr>
                              </Thead>
                              <Tbody>
                                {groupSources(line.sources).map((sources) => {
                                  const src = sources[0];
                                  const totals: Record<string, number> = {};
                                  for (const source of sources) {
                                    for (const [color, pairs] of Object.entries(
                                      colorPairs(
                                        source.color_breakdown,
                                        source.unit,
                                        source.unit_conversions,
                                      ),
                                    )) {
                                      totals[color] =
                                        (totals[color] ?? 0) + pairs;
                                    }
                                  }
                                  const totalPairs = sources.reduce(
                                    (sum, source) => sum + source.quantity_pairs,
                                    0,
                                  );
                                  const combined = serializeColorPairs(
                                    totals,
                                    src.unit_conversions?.set,
                                  );
                                  return (
                                    <Tr
                                      key={src.package_id || src.allocation_id}
                                    >
                                      <Td className="border-r-0">
                                        {formatDate(src.received_on)}
                                      </Td>
                                      <Td className="border-r-0">{src.gate}</Td>
                                      <Td className="border-r-0">
                                        {onOpenStandaloneReceiving ? (
                                          <span
                                            role="link"
                                            tabIndex={0}
                                            className="select-text cursor-pointer text-brand hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand rounded"
                                            aria-label={`Open package ${src.package_no} at ${src.gate} on ${formatDate(src.received_on)}`}
                                            onClick={() => {
                                              if (hasTextSelection()) return;
                                              onOpenStandaloneReceiving({
                                                gate: src.gate,
                                                date: src.received_on,
                                                packageNo: src.package_no,
                                              });
                                            }}
                                            onKeyDown={(e) => {
                                              if (
                                                e.key === "Enter" ||
                                                e.key === " "
                                              ) {
                                                e.preventDefault();
                                                onOpenStandaloneReceiving({
                                                  gate: src.gate,
                                                  date: src.received_on,
                                                  packageNo: src.package_no,
                                                });
                                              }
                                            }}
                                          >
                                            #{src.package_no}
                                          </span>
                                        ) : (
                                          `#${src.package_no}`
                                        )}
                                      </Td>
                                      <Td className="border-r-0">
                                        {combined &&
                                        Object.values(totals).reduce(
                                          (a, b) => a + b,
                                          0,
                                        ) === totalPairs ? (
                                          <ChipsWithTotal
                                            breakdown={combined}
                                            unit="set"
                                            conversions={src.unit_conversions}
                                          />
                                        ) : (
                                          formatSets(
                                            totalPairs,
                                            src.unit_conversions,
                                          )
                                        )}
                                      </Td>
                                    </Tr>
                                  );
                                })}
                              </Tbody>
                            </TableContainer>
                          )}
                        </div>
                      </Td>
                    </Tr>
                  )}
                </React.Fragment>
              );
            })}
          </Tbody>
          <tfoot className="sticky bottom-0 bg-bg-subtle font-semibold">
            <Tr aria-label="Receiving totals">
              <Td>Total</Td>
              <Td>{formatColumnTotal(lines, "ordered_pairs")}</Td>
              <Td>{formatColumnTotal(lines, "received_pairs")}</Td>
              <Td>{formatColumnTotal(lines, "remaining_pairs")}</Td>
              <Td />
            </Tr>
          </tfoot>
        </TableContainer>
      )}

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
