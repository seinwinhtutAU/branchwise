import React, { useState } from "react";
import { type Session } from "@renderer/lib/auth";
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
import { ChipsWithTotal } from "../shared/ChipsWithTotal";
import { ProductCell } from "../shared/ProductCell";
import { formatDate } from "../shared/shared";
import { formatSets } from "../shared/units";
import { type StandaloneReceivingTarget } from "../receiving/receivings";
import {
  AllocationCorrectionModal,
  colorPairs,
  type CorrectionTarget,
} from "../receiving/AllocationCorrectionModal";
import { groupReceivingProducts } from "./groupReceivingProducts";
import {
  type VoucherReceivingSummary,
  type VoucherReceivingSource,
} from "./supplierVouchersApi";
import { serializeColorPairs } from "../inventory/stock";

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

/**
 * Product-level Receiving comparison inside a Supplier Voucher (Product List style):
 * Shows Product, Ordered and Received, with expandable sources and allocation details.
 */
export function VoucherReceivingTable({
  session,
  summary,
  loading,
  onOpenStandaloneReceiving,
}: {
  session: Session;
  summary: VoucherReceivingSummary | undefined;
  loading: boolean;
  onOpenStandaloneReceiving?: (
    target?: string | StandaloneReceivingTarget,
  ) => void;
}): React.JSX.Element {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [correction, setCorrection] = useState<CorrectionTarget | null>(null);

  if (loading) {
    return (
      <div className="flex items-center justify-center gap-2 py-12 text-sm text-text-muted">
        <Spinner className="h-4 w-4" />
        Loading product receiving summary...
      </div>
    );
  }

  const lines = groupReceivingProducts(summary?.lines ?? []);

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
            </Tr>
          </Thead>
          <Tbody>
            {lines.map((line) => {
              const done = line.remaining_pairs === 0 && line.ordered_pairs > 0;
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
                              if (next.has(line.voucher_line_id))
                                next.delete(line.voucher_line_id);
                              else next.add(line.voucher_line_id);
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
                        {line.ordered_color_breakdown ? (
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
                        </div>
                      ) : (
                        <span className="text-xs text-text-muted">
                          Not received
                        </span>
                      )}
                    </Td>
                  </Tr>
                  {expanded.has(line.voucher_line_id) && (
                    <Tr className="hover:bg-transparent">
                      <Td colSpan={3} className="bg-bg-subtle p-3 sm:py-3">
                        <div className="space-y-3">
                          <div className="flex items-center justify-between gap-3">
                            <span className="text-xs font-semibold text-text-secondary">
                              Detail
                            </span>
                            {done ? (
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
                                  <Th aria-label="Actions" className="border-r-0" />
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
                                    ))
                                      totals[color] =
                                        (totals[color] ?? 0) + pairs;
                                  }
                                  const totalPairs = sources.reduce(
                                    (sum, source) =>
                                      sum + source.quantity_pairs,
                                    0,
                                  );
                                  const combined = serializeColorPairs(
                                    totals,
                                    src.unit_conversions?.set,
                                  );
                                  const targets: CorrectionTarget[] =
                                    sources.map((source) => ({
                                      itemId: source.item_id,
                                      unitConversions: source.unit_conversions,
                                      allocationId: source.allocation_id,
                                      currentVoucherId: summary?.voucher_id,
                                      stockCode: line.stock_code,
                                      label: `${formatDate(source.received_on)} · ${source.gate} · Pkg #${source.package_no}`,
                                      colors: colorPairs(
                                        source.color_breakdown,
                                        source.unit,
                                        source.unit_conversions,
                                      ),
                                    }));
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
                                          <button
                                            type="button"
                                            className="text-brand hover:underline"
                                            aria-label={`Open package ${src.package_no} at ${src.gate} on ${formatDate(src.received_on)}`}
                                            onClick={() =>
                                              onOpenStandaloneReceiving({
                                                gate: src.gate,
                                                date: src.received_on,
                                                packageNo: src.package_no,
                                              })
                                            }
                                          >
                                            #{src.package_no}
                                          </button>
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
                                      <Td className="border-r-0 text-right">
                                        <Button
                                          size="sm"
                                          variant="secondary"
                                          aria-label={`Correct allocation · Pkg #${src.package_no}`}
                                          onClick={() =>
                                            setCorrection({
                                              ...targets[0],
                                              alternatives: targets,
                                            })
                                          }
                                        >
                                          Adjust
                                        </Button>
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
