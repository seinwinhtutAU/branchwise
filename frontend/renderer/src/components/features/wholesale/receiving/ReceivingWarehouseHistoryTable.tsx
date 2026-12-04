import React, { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { type Session } from "@renderer/lib/auth";
import { useToast } from "@renderer/lib/useToast";
import { Button } from "@renderer/components/ui/Button";
import { ConfirmDialog } from "@renderer/components/ui/ConfirmDialog";
import { Pagination } from "../shared/directory/Pagination";
import { Pill } from "@renderer/components/ui/Pill";
import {
  TableContainer,
  Tbody,
  Td,
  Th,
  Thead,
  Tr,
} from "@renderer/components/ui/Table";
import { ChevronDownIcon, ChevronRightIcon, TrashIcon, WarehouseIcon } from "@renderer/components/ui/icons";
import { formatDate, groupByDateDescending, todayIso } from "../shared/shared";
import { formatSets } from "../shared/units";
import { ProductCell } from "../shared/ProductCell";
import { ChipsWithTotal } from "../shared/ChipsWithTotal";
import { GROUP_LABELS, type ProductGroup } from "../shared/products";
import { invalidateWholesaleReceivings } from "../shared/queryKeys";
import {
  deleteStockTransfer,
  type StockTransfer,
} from "../vouchers/stockTransfersApi";

const WAREHOUSE_HISTORY_PAGE_SIZE = 15;

/**
 * Warehouse History table for the Standalone Receiving page:
 * shows all gate -> warehouse transfers for the selected gate with
 * Stock in date, Warehouse, Products breakdown, Total quantity, and Undo/Remove.
 */
export function ReceivingWarehouseHistoryTable({
  session,
  gate,
  transfers,
  loading,
  page,
  onPageChange,
  onDeleted,
  embedded = false,
}: {
  session: Session;
  gate: string;
  transfers: StockTransfer[];
  loading: boolean;
  page: number;
  onPageChange: (page: number) => void;
  onDeleted?: () => void;
  embedded?: boolean;
}): React.JSX.Element {
  const showToast = useToast();
  const queryClient = useQueryClient();
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const [undoingId, setUndoingId] = useState<string | null>(null);
  const [pendingUndoTransfer, setPendingUndoTransfer] =
    useState<StockTransfer | null>(null);

  const sortedTransfers = useMemo(
    () =>
      [...transfers].sort((a, b) => {
        if (a.moved_on !== b.moved_on) {
          return b.moved_on.localeCompare(a.moved_on);
        }
        return b.transfer_id.localeCompare(a.transfer_id);
      }),
    [transfers],
  );

  const pageCount = Math.max(
    1,
    Math.ceil(sortedTransfers.length / WAREHOUSE_HISTORY_PAGE_SIZE),
  );
  const currentPage = Math.min(page, pageCount);
  const pageItems = sortedTransfers.slice(
    (currentPage - 1) * WAREHOUSE_HISTORY_PAGE_SIZE,
    currentPage * WAREHOUSE_HISTORY_PAGE_SIZE,
  );
  const dateGroups = useMemo(
    () => groupByDateDescending(pageItems, (entry) => entry.moved_on),
    [pageItems],
  );
  const today = todayIso();

  async function handleUndo(transfer: StockTransfer): Promise<void> {
    setUndoingId(transfer.transfer_id);
    try {
      await deleteStockTransfer(session, transfer.transfer_id);
      await invalidateWholesaleReceivings(queryClient);
      onDeleted?.();
      showToast(
        "success",
        `Returned goods from ${transfer.to_location} to ${gate}.`,
      );
    } catch (err) {
      showToast(
        "error",
        err instanceof Error ? err.message : "Could not remove from warehouse.",
      );
    } finally {
      setUndoingId(null);
      setPendingUndoTransfer(null);
    }
  }

  if (loading) {
    return (
      <div className="py-16 text-center text-sm text-text-muted">
        Loading warehouse history...
      </div>
    );
  }

  if (sortedTransfers.length === 0) {
    return (
      <div className="m-6 flex min-h-56 flex-col items-center justify-center rounded-xl border border-dashed border-border bg-bg-subtle/30 p-6 text-center">
        <WarehouseIcon className="mb-2 h-6 w-6 text-text-muted" />
        <p className="text-sm font-semibold text-text-primary">
          No warehouse stock-in history yet
        </p>
        <p className="mt-1 text-xs text-text-muted">
          Use Stock in warehouse to move waiting goods from {gate || "this gate"}{" "}
          into a warehouse.
        </p>
      </div>
    );
  }

  return (
    <div className={embedded ? "min-h-0 flex-1" : "min-h-0 flex-1 overflow-auto px-4 py-4 sm:px-6"}>
      <div className="space-y-5">
        {dateGroups.map((group) => (
          <section key={group.dateKey} className="space-y-2">
            <div className="flex items-center gap-2">
              <h3 className="text-xs font-semibold text-text-secondary">
                {group.dateKey ? formatDate(group.dateKey) : "Undated"} (
                {group.items.length})
              </h3>
              {group.dateKey === today && <Pill tone="neutral">Today</Pill>}
            </div>
            <TableContainer className="border border-border shadow-none">
              <Thead>
                <Tr>
                  <Th className="min-w-[10rem]">Warehouse</Th>
                  <Th className="min-w-[16rem]">Products</Th>
                  <Th className="w-32 text-right">Total</Th>
                  <Th className="w-20 text-right" aria-label="Actions" />
                </Tr>
              </Thead>
              <Tbody>
                {group.items.map((tr) => {
                  const totalPairs = tr.lines.reduce(
                    (sum, line) => sum + line.quantity_pairs,
                    0,
                  );
                  const expanded = expandedIds.has(tr.transfer_id);
                  return (
                    <React.Fragment key={tr.transfer_id}>
                      <Tr className="hover:bg-bg-subtle/40">
                        <Td className="text-xs font-semibold text-text-primary">
                          {tr.to_location}
                        </Td>
                        <Td>
                          <button
                            type="button"
                            className="inline-flex items-center gap-1.5 text-xs font-semibold text-text-secondary hover:text-text-primary"
                            aria-expanded={expanded}
                            onClick={() => setExpandedIds((previous) => {
                              const next = new Set(previous);
                              if (next.has(tr.transfer_id)) next.delete(tr.transfer_id);
                              else next.add(tr.transfer_id);
                              return next;
                            })}
                          >
                            {expanded ? <ChevronDownIcon className="h-4 w-4" /> : <ChevronRightIcon className="h-4 w-4" />}
                            {tr.lines.length} {tr.lines.length === 1 ? "product" : "products"}
                          </button>
                        </Td>
                        <Td className="text-right font-mono text-xs font-bold text-text-primary">
                          {formatSets(totalPairs)}
                        </Td>
                        <Td className="text-right">
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={`Remove transfer to ${tr.to_location}`}
                            loading={undoingId === tr.transfer_id}
                            onClick={() => setPendingUndoTransfer(tr)}
                            className="h-7 px-2 text-xs text-text-muted hover:text-error"
                          >
                            <TrashIcon className="h-3.5 w-3.5" />
                          </Button>
                        </Td>
                      </Tr>
                      {expanded && (
                        <Tr className="hover:bg-transparent">
                          <Td
                            colSpan={4}
                            className="bg-bg-subtle px-3 py-2.5 sm:py-2.5"
                          >
                            <TableContainer className="rounded-lg border border-border bg-bg-base shadow-none">
                              <Thead className="static bg-bg-subtle/70">
                                <Tr className="hover:bg-transparent">
                                  <Th className="border-r-0">Product</Th>
                                  <Th className="border-r-0">Colors</Th>
                                </Tr>
                              </Thead>
                              <Tbody>
                                {tr.lines.map((line, idx) => (
                                  <Tr key={`${line.stock_code}-${idx}`}>
                                    <Td className="border-r-0">
                                      <ProductCell
                                        stockCode={line.stock_code}
                                        description={line.description}
                                        groups={line.product_group ? [GROUP_LABELS[line.product_group as ProductGroup] ?? line.product_group] : undefined}
                                      />
                                    </Td>
                                    <Td className="border-r-0">
                                      {line.color_breakdown ? (
                                        <ChipsWithTotal breakdown={line.color_breakdown} unit={line.unit} conversions={line.unit_conversions} />
                                      ) : <span className="text-xs text-text-muted">—</span>}
                                    </Td>
                                  </Tr>
                                ))}
                              </Tbody>
                            </TableContainer>
                          </Td>
                        </Tr>
                      )}
                    </React.Fragment>
                  );
                })}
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

      <ConfirmDialog
        isOpen={pendingUndoTransfer !== null}
        title="Remove from warehouse?"
        message={
          pendingUndoTransfer
            ? `Remove the transfer to ${pendingUndoTransfer.to_location} on ${formatDate(pendingUndoTransfer.moved_on)} and return those goods to ${gate}?`
            : ""
        }
        confirmLabel="Remove"
        confirmVariant="destructive"
        loading={undoingId !== null}
        onCancel={() => {
          if (!undoingId) setPendingUndoTransfer(null);
        }}
        onConfirm={() => {
          if (pendingUndoTransfer) void handleUndo(pendingUndoTransfer);
        }}
      />
    </div>
  );
}
