import React, { useEffect, useRef, useState } from "react";
import { useExplainScreen } from "@renderer/components/features/explain/explainContext";
import { type Session } from "@renderer/lib/auth";
import { Button } from "@renderer/components/ui/Button";
import { Input } from "@renderer/components/ui/Input";
import { cleanDecimal, numberOfText } from "@renderer/lib/decimalText";
import { useToast } from "@renderer/lib/useToast";
import { Spinner } from "@renderer/components/ui/Spinner";
import {
  PlusIcon,
  TruckIcon,
  WarehouseIcon,
  DollarIcon,
} from "@renderer/components/ui/icons";
import { useHydrateMasterData } from "@renderer/components/features/wholesale/masterData/masterData";
import { gateStops } from "@renderer/components/features/wholesale/delivery/shipments";
import { formatKyat } from "@renderer/components/features/wholesale/shared/shared";
import { formatSets } from "@renderer/components/features/wholesale/shared/units";
import {
  paidAmount,
  voucherBalance,
} from "@renderer/components/features/wholesale/vouchers/supplierVouchers";
import { TodayCard, TodayRow } from "./TodayCard";
import { useTodayData } from "./useTodayData";
import { TabBar } from "@renderer/components/ui/Tabs";
import { openedCount } from "@renderer/components/features/wholesale/receiving/receivings";
import { formatRate } from "@renderer/components/features/wholesale/shared/currency";
import { FloatingLayer } from "@renderer/components/features/wholesale/shared/ui";

export interface WholesaleTodayDashboardProps {
  session: Session;
  todayRate: number;
  onUpdateTodayRate: (rate: number) => Promise<unknown>;
  onOpenRecord?: (target: {
    shipmentId?: string | null;
    stopId?: string | null;
    kind:
      | "newSale"
      | "newPurchase"
      | "whatToBuy"
      | "order"
      | "deliver"
      | "voucher"
      | "shipment"
      | "receiving"
      | "customer"
      | "supplier"
      | "product";
    id?: string | null;
    referenceNo?: string | null;
    focus?: string;
    prefill?: {
      customer?: string;
      supplier?: string;
      stockCode?: string;
      quantity?: number;
      lines?: unknown[];
    };
  }) => void;
}

export function WholesaleTodayDashboard({
  session,
  todayRate,
  onUpdateTodayRate,
  onOpenRecord,
}: WholesaleTodayDashboardProps): React.JSX.Element {
  // Master data hydration
  useHydrateMasterData(session);

  // Takes part in explain mode; the assistant reads the same list as the Today cards.
  useExplainScreen({ tab: null, branchId: null, dateFrom: null, dateTo: null });

  // Money card state
  const [moneyTab, setMoneyTab] = useState<"collect" | "pay">("collect");
  const showToast = useToast();
  const [rateDraft, setRateDraft] = useState("");
  const [savingRate, setSavingRate] = useState(false);
  const [rateEditorOpen, setRateEditorOpen] = useState(false);
  const rateAnchorRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    setRateDraft(todayRate > 0 ? String(todayRate) : "");
  }, [todayRate]);
  const parsedRate = numberOfText(rateDraft);
  async function saveTodayRate(): Promise<void> {
    if (parsedRate <= 0) return;
    setSavingRate(true);
    try {
      await onUpdateTodayRate(parsedRate);
      showToast("success", "Today’s THB rate updated.");
      setRateEditorOpen(false);
    } catch {
      showToast("error", "Could not update today’s THB rate.");
    } finally {
      setSavingRate(false);
    }
  }
  const {
    vouchers,
    shipments,
    toReceive,
    toCount,
    payVouchers,
    collectCustomers,
    readyCustomers,
    toPayTotal,
    toCollectTotal,
    isLoading,
    isFetching,
  } = useTodayData(session);

  if (isLoading && vouchers.length === 0) {
    return (
      <div className="flex h-64 items-center justify-center">
        <Spinner className="h-6 w-6 text-brand" />
      </div>
    );
  }

  return (
    <div className="w-full space-y-4 pb-10 text-text-primary">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-base font-bold">Today</h2>
            {isFetching && !isLoading && (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-brand-subtle px-2 py-0.5 text-[11px] font-medium text-brand">
                <Spinner className="h-2.5 w-2.5 text-brand" />
                Syncing...
              </span>
            )}
          </div>
          <div className="mt-1 flex items-center gap-1.5 text-xs text-text-muted">
            <span>THB rate:</span>
            <span className="font-semibold tabular-nums text-text-secondary">
              {todayRate > 0
                ? `1 THB = ${formatRate(todayRate)} MMK`
                : "Not set"}
            </span>
            <button
              ref={rateAnchorRef}
              type="button"
              className="rounded px-1 py-0.5 font-semibold text-brand hover:bg-brand-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
              aria-expanded={rateEditorOpen}
              onClick={() => setRateEditorOpen((open) => !open)}
            >
              Edit
            </button>
          </div>
          {rateEditorOpen && (
            <FloatingLayer
              anchorRef={rateAnchorRef}
              className="w-72 rounded-xl border border-border bg-bg-base p-3 text-left shadow-xl animate-fade-in"
            >
              <div className="text-[13px] font-semibold text-text-primary">
                Today’s THB rate
              </div>
              <p className="mt-0.5 text-xs text-text-muted">
                New THB prices and payments use this rate. Saved records keep
                their own rate.
              </p>
              <div className="mt-3 flex items-center gap-1.5 text-xs text-text-muted">
                <span className="whitespace-nowrap">1 THB =</span>
                <Input
                  aria-label="Today's THB exchange rate"
                  value={rateDraft}
                  onChange={(event) =>
                    setRateDraft(cleanDecimal(event.target.value))
                  }
                  inputMode="decimal"
                  placeholder="Rate"
                  autoFocus
                  size="sm"
                  className="h-8 text-right font-mono"
                  onKeyDown={(event) => {
                    if (event.key === "Escape") setRateEditorOpen(false);
                    if (
                      event.key === "Enter" &&
                      parsedRate > 0 &&
                      !savingRate &&
                      parsedRate !== todayRate
                    ) {
                      void saveTodayRate();
                    }
                  }}
                />
                <span className="whitespace-nowrap">MMK</span>
              </div>
              <div className="mt-3 flex justify-end gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => setRateEditorOpen(false)}
                >
                  Cancel
                </Button>
                <Button
                  size="sm"
                  loading={savingRate}
                  disabled={
                    savingRate || parsedRate <= 0 || parsedRate === todayRate
                  }
                  onClick={() => void saveTodayRate()}
                >
                  Save rate
                </Button>
              </div>
            </FloatingLayer>
          )}
        </div>
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="primary"
            onClick={() => onOpenRecord?.({ kind: "newPurchase" })}
          >
            <PlusIcon className="mr-1 h-3.5 w-3.5" />
            New voucher
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:h-[calc(100vh-10.5rem)] lg:min-h-[480px] lg:grid-cols-3">
        <TodayCard
          tone="brand"
          icon={<TruckIcon className="h-4 w-4" />}
          title="Sell"
          total={readyCustomers.length}
          headline={`${readyCustomers.length} customer${readyCustomers.length === 1 ? "" : "s"}`}
          empty="No customer items are waiting to be sold."
        >
          {readyCustomers.map(({ customerName, pendingPairs, itemCount, orderDateCount }) => (
            <TodayRow
              key={customerName}
              tone="brand"
              title={customerName}
              note={`${itemCount} ${itemCount === 1 ? "item" : "items"} · ${orderDateCount} ${orderDateCount === 1 ? "date" : "dates"}`}
              figure={formatSets(pendingPairs)}
              actionLabel="Sell"
              onClick={() =>
                onOpenRecord?.({
                  kind: "deliver",
                  referenceNo: customerName,
                })
              }
              onAction={() =>
                onOpenRecord?.({
                  kind: "deliver",
                  referenceNo: customerName,
                })
              }
            />
          ))}
        </TodayCard>

        <TodayCard
          tone="info"
          icon={<WarehouseIcon className="h-4 w-4" />}
          title="Receive"
          total={toReceive.length + toCount.length}
          headline={`${toReceive.length + toCount.length} to count`}
          empty="Nothing is waiting to be received or counted."
        >
          {toCount.map((transfer) => {
            const sent = transfer.lines.reduce(
              (sum, line) => sum + line.quantity_pairs,
              0,
            );
            // Goods are only moved to a warehouse from their supplier voucher, so that is
            // where they are counted too.
            const open = (): void => {
              if (transfer.voucher_id)
                onOpenRecord?.({
                  kind: "voucher",
                  id: transfer.voucher_id,
                  focus: "stockCount",
                });
            };
            return (
              <TodayRow
                key={transfer.transfer_id}
                tone="info"
                title={`Count at ${transfer.to_location}`}
                note={`${transfer.voucher_no || "Moved"} · from ${transfer.from_location}`}
                figure={formatSets(sent)}
                figureNote="sent"
                actionLabel="Count"
                onClick={open}
                onAction={open}
              />
            );
          })}
          {toReceive.map(({ shipment, stop, receiving }) => {
            const voucher = vouchers.find(
              (v) => v.voucher_no === shipment.voucher_no,
            );
            const siblings = shipments
              .filter((s) => s.voucher_no === shipment.voucher_no)
              .sort(
                (a, b) =>
                  a.sent_on.localeCompare(b.sent_on) ||
                  a.shipment_no.localeCompare(b.shipment_no),
              );
            const shipmentNumber =
              siblings.length > 1
                ? siblings.findIndex(
                    (s) => s.shipment_id === shipment.shipment_id,
                  ) + 1
                : 0;
            const open = (): void =>
              voucher
                ? onOpenRecord?.({
                    kind: "voucher",
                    id: voucher.voucher_id,
                    focus: "arrived",
                    shipmentId: shipment.shipment_id,
                    stopId: stop.stop_id,
                  })
                : onOpenRecord?.({
                    kind: "shipment",
                    id: shipment.shipment_id,
                  });
            return (
              <TodayRow
                key={stop.stop_id}
                tone="info"
                title={`Count at ${stop.stop_name}`}
                note={`${shipment.supplier_name} · ${shipment.voucher_no}${shipmentNumber ? ` · Shipment ${shipmentNumber}` : ""}`}
                figure={
                  receiving
                    ? `${openedCount(receiving)} of ${receiving.packages.length}`
                    : gateStops(shipment).length > 1
                      ? `${stop.packages_received}`
                      : `${stop.packages_received} of ${shipment.total_packages}`
                }
                figureNote={receiving ? "packages counted" : "packages arrived"}
                actionLabel="Count"
                onClick={open}
                onAction={open}
              />
            );
          })}
        </TodayCard>

        <TodayCard
          tone="success"
          icon={<DollarIcon className="h-4 w-4" />}
          title="Money"
          total={
            moneyTab === "collect"
              ? collectCustomers.length
              : payVouchers.length
          }
          headline={formatKyat(
            moneyTab === "collect" ? toCollectTotal : toPayTotal,
          )}
          headlineNote={
            moneyTab === "collect" ? "left to collect" : "left to pay"
          }
          empty={
            moneyTab === "collect"
              ? "Nothing is left to collect."
              : "Nothing is left to pay."
          }
          tabs={
            <TabBar
              tabs={[
                {
                  id: "collect",
                  label: "Collect",
                  count: collectCustomers.length,
                },
                { id: "pay", label: "Pay", count: payVouchers.length },
              ]}
              activeTab={moneyTab}
              onSelect={setMoneyTab}
              className="w-auto shrink-0 rounded-lg border-0 bg-bg-base/60 px-1 py-0.5 shadow-xs backdrop-blur-sm"
            />
          }
        >
          {moneyTab === "collect"
            ? collectCustomers.map((c) => {
                const partly = c.totalCollected > 0;
                const open = (): void =>
                  onOpenRecord?.({
                    kind: "customer",
                    referenceNo: c.customerName,
                  });
                return (
                  <TodayRow
                    key={c.customerName}
                    tone="success"
                    title={c.customerName}
                    note="Customer account"
                    figure={formatKyat(c.balanceDue)}
                    chip={partly ? "Partly paid" : "Unpaid"}
                    chipWarn
                    actionLabel="Collect"
                    onClick={open}
                    onAction={open}
                  />
                );
              })
            : payVouchers.map((voucher) => {
                const open = (): void =>
                  onOpenRecord?.({
                    kind: "voucher",
                    id: voucher.voucher_id,
                    focus: "paid",
                  });
                const partly = paidAmount(voucher) > 0;
                return (
                  <TodayRow
                    key={voucher.voucher_id}
                    tone="success"
                    title={voucher.supplier_name}
                    note={voucher.voucher_no}
                    figure={formatKyat(voucherBalance(voucher))}
                    chip={partly ? "Partly paid" : "Unpaid"}
                    chipWarn
                    actionLabel="Pay"
                    onClick={open}
                    onAction={open}
                  />
                );
              })}
        </TodayCard>
      </div>
    </div>
  );
}

export default WholesaleTodayDashboard;
