import React from "react";
import { hasTextSelection } from "@renderer/lib/selection";
import { Button } from "@renderer/components/ui/Button";
import { UsersIcon } from "@renderer/components/ui/icons";
import { FloatingLayer } from "@renderer/components/features/wholesale/shared/ui";
import { formatSets } from "@renderer/components/features/wholesale/shared/units";
import { RowMenu, VoucherStageBadge } from "../vouchers/VoucherBadges";
import { voucherProgress } from "../vouchers/voucherProgress";
import { openedCount, type Receiving } from "../receiving/receivings";
import { type Shipment } from "../delivery/shipments";
import { type StockTransfer } from "../vouchers/stockTransfersApi";
import {
  paymentStatus as voucherPaymentStatus,
  voucherAmount,
  voucherBalance,
  voucherMovePlaces,
  voucherStage,
  type SupplierVoucher,
} from "../vouchers/supplierVouchers";
import {
  formatDate,
  formatKyat,
} from "@renderer/components/features/wholesale/shared/shared";
import { type OpenRelated } from "@renderer/components/features/wholesale/shared/relatedLookup";
import { type CustomerOrder } from "../orders/customerOrders";

export type VoucherAction =
  "paid" | "costs" | "shipped" | "arrived" | "stockIn" | "stockCount";

/** One voucher in a supplier's list: where it is, what is owed, and the next thing to do. */
export function SupplierVoucherRow({
  voucher,
  showSupplier = false,
  searchQuery,
  shipments,
  receivings,
  transfers,
  voucherCosts,
  onOpenVoucher,
  onVoucherAction,
  onDelete,
}: {
  voucher: SupplierVoucher;
  showSupplier?: boolean;
  searchQuery?: string;
  /** The supplier's shipments; the ones for this voucher are picked out here. */
  shipments: Shipment[];
  receivings: Receiving[];
  transfers: StockTransfer[];
  /** Transportation cost recorded for this voucher so far, if any. */
  voucherCosts?: { amount: number; count: number };
  orders?: CustomerOrder[];
  onOpenRecord?: OpenRelated;
  onOpenVoucher?: (voucherId: string) => void;
  onVoucherAction?: (voucherId: string, action: VoucherAction) => void;
  onDelete: (voucher: SupplierVoucher) => void;
}): React.JSX.Element {
  const [showCustomers, setShowCustomers] = React.useState(false);
  const custAnchorRef = React.useRef<HTMLSpanElement>(null);
  React.useEffect(() => {
    if (!showCustomers) return;
    function onDocDown(e: MouseEvent): void {
      if (custAnchorRef.current && !custAnchorRef.current.contains(e.target as Node)) {
        setShowCustomers(false);
      }
    }
    document.addEventListener("mousedown", onDocDown);
    return () => document.removeEventListener("mousedown", onDocDown);
  }, [showCustomers]);
  const customerSummaries = React.useMemo(() => {
    const map = new Map<string, { name: string; pairs: number }>();
    for (const line of voucher.lines ?? []) {
      const name = (line.customer_name ?? "").trim();
      if (!name) continue;
      const key = name.toLowerCase();
      const existing = map.get(key);
      if (existing) {
        existing.pairs += line.quantity_pairs ?? 0;
      } else {
        map.set(key, { name, pairs: line.quantity_pairs ?? 0 });
      }
    }
    return Array.from(map.values());
  }, [voucher.lines]);
  const matchingCodes = React.useMemo(() => {
    const q = searchQuery?.trim().toLowerCase();
    if (!q) return [];
    const codes = new Set<string>();
    for (const line of voucher.lines ?? []) {
      const sc = line.stock_code ?? "";
      const dsc = line.display_stock_code ?? "";
      const desc = line.description ?? "";
      if (
        sc.toLowerCase().includes(q) ||
        dsc.toLowerCase().includes(q) ||
        desc.toLowerCase().includes(q)
      ) {
        codes.add(dsc || sc);
      }
    }
    return Array.from(codes);
  }, [voucher.lines, searchQuery]);
  const tot = voucherAmount(voucher);
  const bal = voucherBalance(voucher);
  const payStatus = voucherPaymentStatus(voucher);
  const voucherShipments = shipments.filter(
    (shipment) => shipment.voucher_no === voucher.voucher_no,
  );
  // The package count comes with the supplier's slip: the shipments' own
  // counts once there are any.
  const totalPackages =
    voucherShipments.reduce(
      (sum, shipment) => sum + shipment.total_packages,
      0,
    ) || voucher.total_packages;
  const arrivedPackages = Math.min(
    totalPackages,
    voucherShipments.reduce(
      (sum, shipment) => sum + shipment.final_received_packages,
      0,
    ),
  );
  // Packages a shipment reports as lost in transit — a package that
  // is never coming still has to be accounted for somewhere, or the
  // count never reaches the total and "Counted at receiving" looks wrong.
  const lostPackages = Math.min(
    totalPackages - arrivedPackages,
    voucherShipments.reduce(
      (sum, shipment) => sum + (shipment.lost_packages ?? 0),
      0,
    ),
  );
  const receivingStage = voucherStage(voucher, voucherShipments, transfers);
  // The packages and counts the bar and its line are about.
  const voucherReceivings = receivings.filter(
    (receiving) => receiving.voucher_no === voucher.voucher_no,
  );
  const progress = voucherProgress({
    stage: receivingStage,
    voucher,
    arrivedPackages,
    totalPackages,
    lostPackages,
    countFinal:
      voucherReceivings.length > 0 &&
      arrivedPackages + lostPackages >= totalPackages &&
      voucherReceivings.every(
        (receiving) => openedCount(receiving) === receiving.packages.length,
      ),
  });

  return (
    <div
      data-explain=""
      key={voucher.voucher_id}
      role="button"
      tabIndex={0}
      onClick={() => {
        if (hasTextSelection()) return;
        onOpenVoucher?.(voucher.voucher_id);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpenVoucher?.(voucher.voucher_id);
        }
      }}
      className="group relative grid cursor-pointer grid-cols-[minmax(0,1fr)_auto] gap-x-2 gap-y-1.5 px-3 py-2.5 pl-4 text-xs transition-colors hover:bg-brand-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand sm:grid-cols-[minmax(0,0.9fr)_minmax(0,1.5fr)_minmax(0,1.3fr)_auto] sm:items-center"
    >
      <span className="absolute inset-y-2 left-0 w-1 rounded-full bg-brand opacity-0 transition-opacity group-hover:opacity-100" />
      <div className="min-w-0 space-y-1">
        <div className="flex items-center gap-1.5">
          <span className="select-text font-mono text-xs font-bold text-brand">
            {voucher.voucher_no}
          </span>
          {customerSummaries.length > 0 && (
            <span ref={custAnchorRef} className="relative inline-flex">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={(e) => {
                  e.stopPropagation();
                  setShowCustomers((v) => !v);
                }}
                onMouseEnter={() => setShowCustomers(true)}
                onMouseLeave={() => setShowCustomers(false)}
                className="inline-flex h-auto cursor-pointer items-center gap-1 rounded bg-brand/10 px-1.5 py-0.5 text-[10px] font-medium text-brand hover:bg-brand/20"
                aria-label={`${customerSummaries.length} customers`}
                aria-expanded={showCustomers}
              >
                <UsersIcon className="h-3 w-3 shrink-0" />
                <span className="tabular-nums">{customerSummaries.length}</span>
              </Button>
              {showCustomers && (
                <FloatingLayer
                  anchorRef={custAnchorRef}
                  className="z-50 w-56 rounded-lg border border-border bg-bg-raised p-2.5 text-xs shadow-lg"
                >
                  <div className="mb-1.5 text-[11px] font-semibold text-text-muted">
                    Customers ({customerSummaries.length})
                  </div>
                  <div className="space-y-1">
                    {customerSummaries.map((c) => (
                      <div
                        key={c.name}
                        className="flex items-center justify-between gap-2"
                      >
                        <span className="truncate font-medium text-brand">
                          {c.name}
                        </span>
                        <span className="font-mono whitespace-nowrap text-text-secondary">
                          {formatSets(c.pairs)}
                        </span>
                      </div>
                    ))}
                  </div>
                </FloatingLayer>
              )}
            </span>
          )}
        </div>
        {showSupplier && voucher.supplier_name && (
          <div className="truncate text-xs font-semibold text-text-primary">
            {voucher.supplier_name}
          </div>
        )}
        <div className="text-[11px] text-text-secondary tabular-nums">
          {formatDate(voucher.voucher_date)}
        </div>
        {matchingCodes.length > 0 && (
          <div
            className="text-[11px] font-semibold text-brand truncate"
            title={`Stock: ${matchingCodes.join(", ")}`}
          >
            Stock: {matchingCodes.slice(0, 2).join(", ")}
            {matchingCodes.length > 2 ? "…" : ""}
          </div>
        )}
      </div>

      <div className="flex min-w-0 flex-col items-start justify-center gap-2">
        <VoucherStageBadge
          size="sm"
          stage={receivingStage}
          places={voucherMovePlaces(voucher.voucher_id, transfers)}
        />
        <span className="text-[11px] text-text-muted tabular-nums">
          {voucherShipments.length > 1 &&
            receivingStage === "On the way" &&
            `${voucherShipments.length} shipments · `}
          {progress.text}
          {progress.problem && (
            <span className="ml-1 font-semibold text-error">
              · {progress.problem}
            </span>
          )}
        </span>
      </div>

      <div className="space-y-1.5 text-left">
        <div className="text-sm font-bold text-text-primary tabular-nums">
          {formatKyat(tot)}
        </div>
        <div className="text-[11px] tabular-nums">
          {bal > 0 ? (
            <span className="font-semibold text-error">
              Left to pay {formatKyat(bal)}
            </span>
          ) : payStatus === "paid" ? (
            <span className="font-medium text-success">Paid</span>
          ) : (
            <span className="text-text-muted">—</span>
          )}
        </div>
        {voucherCosts && voucherCosts.count > 0 && (
          <div className="text-[10px] text-text-muted tabular-nums">
            + {formatKyat(voucherCosts.amount)} transport cost
          </div>
        )}
      </div>

      {onVoucherAction && (
        <div className="flex items-center justify-end">
          <RowMenu
            onOpen={() => onOpenVoucher?.(voucher.voucher_id)}
            onDelete={() => onDelete(voucher)}
            canDelete={
              voucher.allowed_actions
                ? voucher.allowed_actions.includes("delete")
                : true
            }
          />
        </div>
      )}
    </div>
  );
}
