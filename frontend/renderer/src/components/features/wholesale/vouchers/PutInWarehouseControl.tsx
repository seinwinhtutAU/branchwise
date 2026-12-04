import React, { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type Session } from "@renderer/lib/auth";
import { fetchJson } from "@renderer/lib/queryClient";
import { useToast } from "@renderer/lib/useToast";
import { cn } from "@renderer/lib/utils";
import { Button } from "@renderer/components/ui/Button";
import { ConfirmDialog } from "@renderer/components/ui/ConfirmDialog";
import { Input } from "@renderer/components/ui/Input";
import {
  CheckIcon,
  TrashIcon,
  WarehouseIcon,
} from "@renderer/components/ui/icons";
import { FloatingLayer } from "@renderer/components/features/wholesale/shared/ui";
import { PlaceInput } from "../shared/PlaceInput";
import { useRecentPlaceRoles } from "../masterData/masterData";
import { serializeColorPairs } from "../inventory/stock";
import { formatDate, todayIso } from "../shared/shared";
import { formatSets, formatTotalSets, PAIRS_PER } from "../shared/units";
import {
  WHOLESALE_QUERY_KEYS,
  invalidateWholesaleReceivings,
} from "../shared/queryKeys";
import { type SupplierVoucher } from "./supplierVouchers";
import {
  countStockTransfer,
  createStockTransfer,
  deleteStockTransfer,
  stockPoolUrl,
  syncStockTransfer,
  voucherTransfersUrl,
  type GatePool,
  type StockTransfer,
} from "./stockTransfersApi";

/**
 * Compact 1-step action inside Receiving to place counted products directly into a warehouse
 * (selecting only Warehouse + Date, with 1-click undo if needed).
 */
export function PutInWarehouseControl({
  session,
  voucher,
  gate,
  receivedOn,
  countedQtyPairs,
  packagesDirty,
  receivingDetailsDirty,
  onSavePackagesFirst,
}: {
  session: Session;
  voucher: SupplierVoucher;
  gate: string;
  receivedOn: string;
  countedQtyPairs: number;
  packagesDirty: boolean;
  receivingDetailsDirty: boolean;
  onSavePackagesFirst: () => Promise<boolean>;
}): React.JSX.Element | null {
  const showToast = useToast();
  const queryClient = useQueryClient();
  const recentPlaces = useRecentPlaceRoles(session);

  const [open, setOpen] = useState(false);
  const [warehousePick, setWarehousePick] = useState<string | null>(null);
  const [moveDate, setMoveDate] = useState(() => receivedOn || todayIso());
  const [dateEdited, setDateEdited] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [undoingId, setUndoingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pendingUndoTransfer, setPendingUndoTransfer] = useState<StockTransfer | null>(null);

  const triggerRef = useRef<HTMLDivElement>(null);

  const poolQuery = useQuery({
    queryKey: [...WHOLESALE_QUERY_KEYS.pool, voucher.voucher_id],
    queryFn: () =>
      fetchJson<GatePool>(stockPoolUrl(voucher.voucher_id), session),
    staleTime: 0,
    refetchOnMount: "always",
  });

  const transfersQuery = useQuery({
    queryKey: [...WHOLESALE_QUERY_KEYS.transfers, "voucher", voucher.voucher_id],
    queryFn: () =>
      fetchJson<StockTransfer[]>(
        voucherTransfersUrl(voucher.voucher_id),
        session,
      ),
  });

  const normalizedGate = gate.trim().toLowerCase();
  const isWarehouseGate = Boolean(
    normalizedGate &&
      (poolQuery.data?.warehouse_gates ?? []).some(
        (name) => name.trim().toLowerCase() === normalizedGate,
      ),
  );

  const gatePoolEntry = useMemo(() => {
    const gates = poolQuery.data?.gates ?? [];
    return (
      gates.find((entry) => entry.location.trim().toLowerCase() === normalizedGate) ??
      (gates.length === 1 && !normalizedGate ? gates[0] : undefined)
    );
  }, [poolQuery.data?.gates, normalizedGate]);

  const waitingProducts = useMemo(
    () =>
      (gatePoolEntry?.products ?? []).filter((product) =>
        Object.values(product.left_pairs).some((pairs) => pairs > 0),
      ),
    [gatePoolEntry],
  );

  const waitingPairs = useMemo(
    () =>
      waitingProducts.reduce(
        (sum, product) =>
          sum +
          Object.values(product.left_pairs).reduce((acc, pairs) => acc + pairs, 0),
        0,
      ),
    [waitingProducts],
  );

  const gateTransfers = useMemo(
    () =>
      (transfersQuery.data ?? []).filter(
        (transfer) =>
          !normalizedGate ||
          transfer.from_location.trim().toLowerCase() === normalizedGate,
      ),
    [transfersQuery.data, normalizedGate],
  );

  const unconfirmedTransfers = useMemo(
    () =>
      gateTransfers.filter((transfer) =>
        transfer.lines.some((line) => line.counted_quantity_pairs === null),
      ),
    [gateTransfers],
  );

  const placedTransfers = useMemo(
    () =>
      gateTransfers.filter((transfer) =>
        transfer.lines.every((line) => line.counted_quantity_pairs !== null),
      ),
    [gateTransfers],
  );

  const placedWarehouses = useMemo(
    () => [...new Set(placedTransfers.map((t) => t.to_location))],
    [placedTransfers],
  );

  const defaultWarehouse =
    placedTransfers[0]?.to_location ?? recentPlaces.warehouses[0] ?? "";
  const warehouse = warehousePick ?? defaultWarehouse;

  // Keep default date synced to receivedOn/today until user edits it in the popover.
  useEffect(() => {
    if (!dateEdited) {
      setMoveDate(receivedOn || todayIso());
    }
  }, [receivedOn, dateEdited]);

  // Close on outside click (ignoring floating suggestion layers & modals) or Escape.
  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent): void {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (triggerRef.current?.contains(target)) return;
      if (
        target instanceof Element &&
        (target.closest("[data-floating-layer]") ||
          target.closest("[role='dialog']"))
      ) {
        return;
      }
      setOpen(false);
    }
    function onKeyDown(event: KeyboardEvent): void {
      if (event.key === "Escape") setOpen(false);
    }
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  // Reset local pick when switching voucher or gate so the default stays fresh.
  useEffect(() => {
    setWarehousePick(null);
    setDateEdited(false);
    setError(null);
  }, [voucher.voucher_id, normalizedGate]);

  const isPoolOutOfSync = Boolean(gatePoolEntry?.out_of_sync);
  const placedTotalPairs = useMemo(
    () =>
      gateTransfers.reduce(
        (sum, t) =>
          sum +
          t.lines.reduce(
            (lineSum, line) =>
              lineSum + (line.counted_quantity_pairs ?? line.quantity_pairs),
            0,
          ),
        0,
      ),
    [gateTransfers],
  );
  const hasDraftMismatch =
    gateTransfers.length > 0 && countedQtyPairs !== placedTotalPairs;
  const hasUnsavedToPlace =
    !isWarehouseGate &&
    (packagesDirty || receivingDetailsDirty) &&
    (countedQtyPairs > 0 || gateTransfers.length > 0);
  const hasWaiting =
    waitingPairs > 0 ||
    isPoolOutOfSync ||
    hasDraftMismatch ||
    hasUnsavedToPlace;
  const isUpdatingExisting = placedTransfers.length > 0;

  async function handlePutInWarehouse(): Promise<void> {
    const targetWarehouse = warehouse.trim();
    if (!targetWarehouse) {
      setError("Choose a warehouse.");
      return;
    }
    if (!moveDate) {
      setError("Choose a date.");
      return;
    }
    setError(null);
    setSaving(true);
    try {
      if (packagesDirty || receivingDetailsDirty) {
        const saved = await onSavePackagesFirst();
        if (!saved) return;
      }
      const refreshed = await poolQuery.refetch();
      const pool = refreshed.data;
      const targetGateName = gate.trim();
      const targetNorm = targetGateName.toLowerCase();

      if (
        (pool?.warehouse_gates ?? []).some(
          (name) => name.trim().toLowerCase() === targetNorm,
        )
      ) {
        await invalidateWholesaleReceivings(queryClient);
        showToast("success", `Already in stock at ${targetGateName}.`);
        setOpen(false);
        return;
      }

      const activePool =
        pool?.gates.find(
          (entry) => entry.location.trim().toLowerCase() === targetNorm,
        ) ?? pool?.gates[0];
      const shouldSyncExisting =
        gateTransfers.length > 0 &&
        (placedWarehouses.length <= 1 || Boolean(activePool?.out_of_sync));

      if (shouldSyncExisting) {
        const synced = await syncStockTransfer(session, {
          voucher_id: voucher.voucher_id,
          from_location: activePool?.location || targetGateName || undefined,
          to_location: targetWarehouse,
          moved_on: moveDate,
          note: "",
        });
        await invalidateWholesaleReceivings(queryClient);
        if (synced) {
          const syncedPairs = synced.lines.reduce(
            (sum, line) =>
              sum + (line.counted_quantity_pairs ?? line.quantity_pairs),
            0,
          );
          showToast(
            "success",
            `Updated ${targetWarehouse}: ${formatSets(syncedPairs)}.`,
          );
        } else {
          showToast("success", "Warehouse placement cleared.");
        }
        setDateEdited(false);
        setOpen(false);
        return;
      }

      const products = (activePool?.products ?? []).filter((product) =>
        Object.values(product.left_pairs).some((pairs) => pairs > 0),
      );
      const lines = products
        .map((product) => ({
          stock_code: product.stock_code,
          color_breakdown: serializeColorPairs(
            product.left_pairs,
            product.unit_conversions?.set ?? PAIRS_PER.set,
          ),
          unit: "set" as const,
        }))
        .filter((line) => line.color_breakdown !== "");

      if (!activePool || lines.length === 0) {
        showToast("info", "Nothing is waiting at the gate to place in a warehouse.");
        setOpen(false);
        return;
      }

      const totalPairs = products.reduce(
        (sum, product) =>
          sum +
          Object.values(product.left_pairs).reduce((acc, pairs) => acc + pairs, 0),
        0,
      );

      await createStockTransfer(session, {
        voucher_id: voucher.voucher_id,
        from_location: activePool.location,
        to_location: targetWarehouse,
        moved_on: moveDate,
        note: "",
        auto_confirm: true,
        lines,
      });
      await invalidateWholesaleReceivings(queryClient);
      showToast(
        "success",
        `${formatSets(totalPairs)} placed in ${targetWarehouse}.`,
      );
      setDateEdited(false);
      setOpen(false);
    } catch (err) {
      showToast(
        "error",
        err instanceof Error ? err.message : "Could not place products in warehouse.",
      );
    } finally {
      setSaving(false);
    }
  }

  async function handleConfirmLegacy(transfer: StockTransfer): Promise<void> {
    setConfirmingId(transfer.transfer_id);
    try {
      await countStockTransfer(session, transfer.transfer_id, {
        counted_on: moveDate || todayIso(),
        lines: transfer.lines.map((line) => ({
          stock_code: line.stock_code,
          color_breakdown: line.color_breakdown,
          unit: "set" as const,
        })),
      });
      await invalidateWholesaleReceivings(queryClient);
      showToast(
        "success",
        `Moved stock to ${transfer.to_location}.`,
      );
    } catch (err) {
      showToast(
        "error",
        err instanceof Error ? err.message : "Could not move stock to warehouse.",
      );
    } finally {
      setConfirmingId(null);
    }
  }

  async function handleUndoTransfer(transfer: StockTransfer): Promise<void> {
    setUndoingId(transfer.transfer_id);
    try {
      await deleteStockTransfer(session, transfer.transfer_id);
      await invalidateWholesaleReceivings(queryClient);
      showToast(
        "success",
        `Moved back from ${transfer.to_location} to ${transfer.from_location}.`,
      );
    } catch (err) {
      showToast(
        "error",
        err instanceof Error ? err.message : "Could not undo move to warehouse.",
      );
    } finally {
      setUndoingId(null);
    }
  }

  if (isWarehouseGate) {
    return (
      <span className="inline-flex h-8 items-center gap-1.5 rounded-md bg-success-subtle px-2.5 text-xs font-medium text-success">
        <CheckIcon className="h-3.5 w-3.5" />
        In warehouse {gate}
      </span>
    );
  }

  if (!hasWaiting && unconfirmedTransfers.length === 0 && placedTransfers.length === 0) {
    return null;
  }

  const actionNoun = isUpdatingExisting ? "Update warehouse stock" : "Move to warehouse";
  const buttonLabel = hasWaiting
    ? isUpdatingExisting
      ? `Update warehouse (${formatSets(countedQtyPairs)})`
      : waitingPairs > 0 && !packagesDirty
        ? `Move to warehouse (${formatSets(waitingPairs)})`
        : "Move to warehouse"
    : unconfirmedTransfers.length > 0
      ? `Confirm move (${unconfirmedTransfers.length})`
      : `In ${placedWarehouses.join(", ")}`;

  return (
    <>
      <div ref={triggerRef} className="relative inline-flex">
        <Button
          type="button"
          size="sm"
          variant={hasWaiting || unconfirmedTransfers.length > 0 ? "primary" : "secondary"}
          onClick={() => {
            setError(null);
            setOpen((current) => !current);
          }}
          aria-expanded={open}
          className="h-8 gap-1.5 text-xs font-semibold"
        >
          {hasWaiting || unconfirmedTransfers.length > 0 ? (
            <WarehouseIcon className="h-3.5 w-3.5" />
          ) : (
            <CheckIcon className="h-3.5 w-3.5 text-success" />
          )}
          <span>{buttonLabel}</span>
        </Button>

        {open && (
          <FloatingLayer
            anchorRef={triggerRef}
            align="right"
            className="w-80 max-w-[calc(100vw-1rem)] rounded-xl border border-border bg-bg-base p-4 shadow-xl animate-fade-in"
          >
            <div className="space-y-3">
              {hasWaiting && (
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-text-primary">
                      {actionNoun}
                    </span>
                    <span className="font-mono text-xs text-text-muted">
                      {formatTotalSets(
                        isUpdatingExisting
                          ? countedQtyPairs
                          : waitingPairs > 0 && !packagesDirty
                            ? waitingPairs
                            : countedQtyPairs,
                      )}
                    </span>
                  </div>
                  <PlaceInput
                    role="warehouse"
                    label="Warehouse"
                    size="sm"
                    placeholder="Choose or type a warehouse"
                    prioritize={recentPlaces.warehouses}
                    value={warehouse}
                    onChange={(next) => {
                      setWarehousePick(next);
                      setError(null);
                    }}
                    addLabel="Add new warehouse"
                    error={error ?? undefined}
                  />
                  <Input
                    label="Date"
                    size="sm"
                    type="date"
                    value={moveDate}
                    onChange={(event) => {
                      setDateEdited(true);
                      setMoveDate(event.target.value);
                      setError(null);
                    }}
                  />
                  <Button
                    type="button"
                    size="sm"
                    loading={saving}
                    disabled={saving}
                    onClick={() => void handlePutInWarehouse()}
                    className="w-full justify-center gap-1.5 font-semibold"
                  >
                    <WarehouseIcon className="h-3.5 w-3.5" />
                    {actionNoun}
                  </Button>
                </div>
              )}

              {unconfirmedTransfers.length > 0 && (
                <div
                  className={cn(
                    "space-y-2",
                    hasWaiting && "border-t border-border pt-3",
                  )}
                >
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-text-muted">
                    Pending confirmation
                  </p>
                  <div className="space-y-1.5">
                    {unconfirmedTransfers.map((transfer) => {
                      const pairs = transfer.lines.reduce(
                        (sum, line) => sum + line.quantity_pairs,
                        0,
                      );
                      return (
                        <div
                          key={transfer.transfer_id}
                          className="flex items-center justify-between gap-2 text-xs"
                        >
                          <div className="min-w-0">
                            <p className="truncate font-medium text-text-primary">
                              {transfer.to_location}
                            </p>
                            <p className="font-mono text-[11px] text-text-muted">
                              {formatDate(transfer.moved_on)} · {formatSets(pairs)}
                            </p>
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            <Button
                              size="sm"
                              loading={confirmingId === transfer.transfer_id}
                              onClick={() => void handleConfirmLegacy(transfer)}
                              className="h-7 px-2.5 text-xs"
                            >
                              Confirm
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              disabled={undoingId === transfer.transfer_id}
                              onClick={() => setPendingUndoTransfer(transfer)}
                              title="Undo warehouse placement"
                              aria-label="Undo warehouse placement"
                              className="h-7 px-1.5 text-text-muted hover:text-error"
                            >
                              <TrashIcon className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {placedTransfers.length > 0 && (
                <div
                  className={cn(
                    "space-y-2",
                    (hasWaiting || unconfirmedTransfers.length > 0) &&
                      "border-t border-border pt-3",
                  )}
                >
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-text-muted">
                    Stocked in warehouse
                  </p>
                  <div className="space-y-1.5">
                    {placedTransfers.map((transfer) => {
                      const pairs = transfer.lines.reduce(
                        (sum, line) =>
                          sum + (line.counted_quantity_pairs ?? line.quantity_pairs),
                        0,
                      );
                      return (
                        <div
                          key={transfer.transfer_id}
                          className="flex items-center justify-between gap-2 text-xs"
                        >
                          <div className="min-w-0">
                            <p className="truncate font-medium text-text-primary">
                              {transfer.to_location}
                            </p>
                            <p className="font-mono text-[11px] text-text-muted">
                              {formatDate(transfer.counted_on || transfer.moved_on)} ·{" "}
                              {formatSets(pairs)}
                            </p>
                          </div>
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={undoingId === transfer.transfer_id}
                            onClick={() => setPendingUndoTransfer(transfer)}
                            title="Undo warehouse placement"
                            aria-label="Undo warehouse placement"
                            className="h-7 px-1.5 text-text-muted hover:text-error"
                          >
                            <TrashIcon className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </FloatingLayer>
        )}
      </div>
      <ConfirmDialog
        isOpen={Boolean(pendingUndoTransfer)}
        title="Undo warehouse placement"
        message={
          pendingUndoTransfer
            ? `Remove this stock from ${pendingUndoTransfer.to_location} and return it to ${pendingUndoTransfer.from_location}?`
            : ""
        }
        confirmLabel="Undo placement"
        confirmVariant="destructive"
        loading={Boolean(pendingUndoTransfer && undoingId === pendingUndoTransfer.transfer_id)}
        onCancel={() => {
          if (!undoingId) setPendingUndoTransfer(null);
        }}
        onConfirm={async () => {
          if (!pendingUndoTransfer) return;
          const target = pendingUndoTransfer;
          await handleUndoTransfer(target);
          setPendingUndoTransfer(null);
        }}
      />
    </>
  );
}
