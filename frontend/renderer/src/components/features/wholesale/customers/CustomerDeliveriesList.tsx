import React, { useMemo, useState } from "react";
import { type Session } from "@renderer/lib/auth";
import { ChevronRightIcon } from "@renderer/components/ui/icons";
import {
  TableContainer,
  Tbody,
  Td,
  Th,
  Thead,
  Tr,
} from "@renderer/components/ui/Table";
import { ProductPhotoViewerModal } from "@renderer/components/features/wholesale/shared/ProductPhotoViewerModal";
import { getProductImageUrl } from "@renderer/components/features/wholesale/masterData/masterDataApi";
import {
  formatDate,
  formatKyat,
} from "@renderer/components/features/wholesale/shared/shared";
import {
  formatSets,
  pricedAmount,
} from "@renderer/components/features/wholesale/shared/units";
import { type VoucherDelivery } from "@renderer/components/features/wholesale/vouchers/supplierVouchersApi";
import { type MyanmarReceiptData } from "./MyanmarVoucherReceiptModal";

export interface DeliveryGroup {
  key: string;
  batchId: string | null;
  deliveredOn: string;
  deliveryAddress: string;
  note: string;
  warehouses: string[];
  totalPairs: number;
  totalAmount: number;
  subtotalThb: number;
  discount: number;
  netTotal: number;
  paid: number;
  balance: number;
  paymentPhotos: string[];
  customerName: string;
  items: VoucherDelivery[];
}

export function itemAmount(d: VoucherDelivery): number {
  return pricedAmount(
    d.quantity_pairs,
    d.unit ?? "set",
    d.selling_price ?? 0,
    d.unit_conversions,
  );
}

export function saleNoForGroup(group: {
  batchId: string | null;
  deliveredOn: string;
}): string {
  return group.batchId
    ? `S-${group.batchId.slice(-6).toUpperCase()}`
    : `S-${group.deliveredOn.replace(/-/g, "")}`;
}

export function buildGroupReceipt(group: DeliveryGroup): MyanmarReceiptData {
  const voucherNo = saleNoForGroup(group);
  return {
    voucherNo,
    customerName: group.customerName || "Customer",
    address: group.deliveryAddress || "—",
    soldOn: group.deliveredOn,
    paymentMethod: "Cash",
    items: group.items.map((item) => ({
      stockCode: item.display_stock_code || item.stock_code,
      description: item.description || "",
      colorText: item.color_breakdown,
      quantity: item.quantity_pairs,
      unitLabel: "Pairs",
      pricePerPair: item.selling_price ?? 0,
      amount: itemAmount(item),
    })),
    subtotal: group.totalAmount,
    discount: group.discount,
    netTotal: group.netTotal,
    paid: group.paid,
    balance: group.balance,
  };
}

export function buildDeliveryGroups(
  deliveries: VoucherDelivery[],
): DeliveryGroup[] {
  const map = new Map<string, DeliveryGroup>();
  for (const d of deliveries) {
    const key =
      d.delivery_batch_id ||
      `${d.delivered_on}|${d.location}|${d.delivery_address || ""}|${d.note || ""}`;
    let group = map.get(key);
    if (!group) {
      group = {
        key,
        batchId: d.delivery_batch_id || null,
        deliveredOn: d.delivered_on,
        deliveryAddress: d.delivery_address || "",
        note: d.note || "",
        warehouses: [],
        totalPairs: 0,
        totalAmount: 0,
        subtotalThb: 0,
        discount: Number(d.batch_discount || 0),
        netTotal: 0,
        paid: Number(d.batch_paid || 0),
        balance: 0,
        paymentPhotos: [],
        customerName: d.customer_name || "",
        items: [],
      };
      map.set(key, group);
    }
    group.items.push(d);
    group.totalPairs += d.quantity_pairs;
    group.totalAmount += itemAmount(d);
    if (
      d.selling_currency_code === "THB" &&
      (d.original_selling_price ?? 0) > 0
    ) {
      group.subtotalThb += pricedAmount(
        d.quantity_pairs,
        d.unit ?? "set",
        d.original_selling_price ?? 0,
        d.unit_conversions,
      );
    }
    group.discount = Math.max(group.discount, Number(d.batch_discount || 0));
    group.paid = Math.max(group.paid, Number(d.batch_paid || 0));
    for (const url of d.batch_payment_photos ?? []) {
      if (url && !group.paymentPhotos.includes(url)) {
        group.paymentPhotos.push(url);
      }
    }
    if (d.location && !group.warehouses.includes(d.location)) {
      group.warehouses.push(d.location);
    }
  }
  for (const group of map.values()) {
    group.netTotal = Math.max(0, group.totalAmount - group.discount);
    group.balance = Math.max(0, group.netTotal - group.paid);
  }
  return Array.from(map.values()).sort((a, b) =>
    (b.deliveredOn || "").localeCompare(a.deliveredOn || ""),
  );
}

export function CustomerDeliveriesList({
  deliveries,
  emptyMessage = "No sales recorded yet.",
  showCustomer = false,
  onOpenDeliveryBatch,
}: {
  session?: Session;
  deliveries: VoucherDelivery[];
  emptyMessage?: string;
  showCustomer?: boolean;
  variant?: "summary" | "detail";
  initialExpandedKey?: string | null;
  onOpenDeliveryBatch?: (batchKey: string, customerName?: string) => void;
  onOpenVoucher?: (voucherId: string) => void;
}): React.JSX.Element {
  const [viewerGroup, setViewerGroup] = useState<DeliveryGroup | null>(null);

  const groups = useMemo(() => buildDeliveryGroups(deliveries), [deliveries]);

  if (groups.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-border bg-bg-base p-8 text-center text-xs text-text-muted">
        {emptyMessage}
      </div>
    );
  }

  return (
    <>
      <TableContainer className="bg-bg-base">
        <Thead>
          <Tr className="hover:bg-transparent">
            <Th className="px-4 py-2.5">Sale No.</Th>
            <Th className="px-4 py-2.5 min-w-[115px]">Sale date</Th>
            {showCustomer && (
              <Th className="px-4 py-2.5 min-w-[140px]">Customer</Th>
            )}
            <Th className="px-4 py-2.5 min-w-[135px]">Warehouse</Th>
            <Th className="px-4 py-2.5 min-w-[180px]">Delivery address</Th>
            <Th className="px-4 py-2.5 min-w-[105px] text-right">Total Qty</Th>
            <Th className="px-4 py-2.5 min-w-[125px] text-right">Subtotal</Th>
            <Th className="px-4 py-2.5 min-w-[110px] text-right">Discount</Th>
            <Th className="px-4 py-2.5 min-w-[125px] text-right">Net Total</Th>
            <Th className="px-4 py-2.5 min-w-[125px] text-right">Balance</Th>
            <Th className="px-4 py-2.5 min-w-[180px]">Note</Th>
            <Th className="px-4 py-2.5 min-w-[85px] text-center">Photo</Th>
            <Th className="w-10 border-r-0 px-3 py-2.5" />
          </Tr>
        </Thead>
        <Tbody>
          {groups.map((group) => {
            const warehouseLabel =
              group.warehouses.length > 0 ? group.warehouses.join(", ") : "—";
            const hasMoney = group.netTotal > 0 || group.paid > 0;
            const hasThb = group.subtotalThb > 0;
            const thbRate = hasThb
              ? Number(
                  group.items.find((d) => (d.selling_exchange_rate ?? 0) > 0)
                    ?.selling_exchange_rate ||
                    group.totalAmount / group.subtotalThb ||
                    0,
                )
              : 0;
            const discountThb =
              hasThb && thbRate > 0 ? Math.round(group.discount / thbRate) : 0;
            const netTotalThb = hasThb
              ? Math.max(0, group.subtotalThb - discountThb)
              : 0;
            const paidThb =
              hasThb && thbRate > 0 ? Math.round(group.paid / thbRate) : 0;
            const balanceThb = hasThb
              ? Math.max(0, netTotalThb - paidThb)
              : 0;

            return (
              <Tr
                key={group.key}
                onClick={() => onOpenDeliveryBatch?.(group.key, group.customerName)}
                className="cursor-pointer"
              >
                <Td className="px-4 py-3 whitespace-nowrap font-mono text-xs font-medium text-text-primary">
                  {saleNoForGroup(group)}
                </Td>
                <Td className="px-4 py-3 whitespace-nowrap text-xs text-text-secondary tabular-nums">
                  {formatDate(group.deliveredOn)}
                </Td>
                {showCustomer && (
                  <Td className="px-4 py-3 whitespace-nowrap text-xs font-medium text-text-primary">
                    {group.customerName || "—"}
                  </Td>
                )}
                <Td className="px-4 py-3 whitespace-nowrap text-xs font-medium text-text-primary">
                  {warehouseLabel}
                </Td>
                <Td className="px-4 py-3 max-w-[240px] truncate text-xs text-text-secondary">
                  {group.deliveryAddress || "—"}
                </Td>
                <Td className="px-4 py-3 text-right whitespace-nowrap font-mono text-xs font-medium text-text-primary tabular-nums">
                  {formatSets(group.totalPairs)}
                </Td>
                <Td className="px-4 py-3 text-right whitespace-nowrap font-mono text-xs tabular-nums">
                  {group.totalAmount > 0 ? (
                    hasThb ? (
                      <>
                        <div className="text-text-primary">
                          {group.subtotalThb.toLocaleString()} THB
                        </div>
                        <div className="text-[11px] text-text-muted">
                          {formatKyat(group.totalAmount)}
                        </div>
                      </>
                    ) : (
                      <div className="text-text-primary">
                        {formatKyat(group.totalAmount)}
                      </div>
                    )
                  ) : (
                    "—"
                  )}
                </Td>
                <Td className="px-4 py-3 text-right whitespace-nowrap font-mono text-xs text-text-secondary tabular-nums">
                  {group.discount > 0 ? (
                    hasThb && discountThb > 0 ? (
                      <>
                        <div>− {discountThb.toLocaleString()} THB</div>
                        <div className="text-[11px] text-text-muted">
                          − {formatKyat(group.discount)}
                        </div>
                      </>
                    ) : (
                      `− ${formatKyat(group.discount)}`
                    )
                  ) : (
                    "—"
                  )}
                </Td>
                <Td className="px-4 py-3 text-right whitespace-nowrap font-mono text-xs tabular-nums">
                  {group.netTotal > 0 ? (
                    hasThb ? (
                      <>
                        <div className="font-semibold text-text-primary">
                          {netTotalThb.toLocaleString()} THB
                        </div>
                        <div className="text-[11px] text-text-muted">
                          {formatKyat(group.netTotal)}
                        </div>
                      </>
                    ) : (
                      <div className="font-semibold text-text-primary">
                        {formatKyat(group.netTotal)}
                      </div>
                    )
                  ) : (
                    "—"
                  )}
                </Td>
                <Td className="px-4 py-3 text-right whitespace-nowrap font-mono text-xs tabular-nums">
                  {hasMoney ? (
                    hasThb ? (
                      <>
                        <div
                          className={
                            group.balance > 0
                              ? "font-semibold text-text-primary"
                              : "text-text-muted"
                          }
                        >
                          {balanceThb.toLocaleString()} THB
                        </div>
                        <div className="text-[11px] text-text-muted">
                          {formatKyat(group.balance)}
                        </div>
                      </>
                    ) : (
                      <div
                        className={
                          group.balance > 0
                            ? "font-semibold text-text-primary"
                            : "text-text-muted"
                        }
                      >
                        {formatKyat(group.balance)}
                      </div>
                    )
                  ) : (
                    "—"
                  )}
                  {group.paid > 0 ? (
                    <div className="text-[11px] text-text-muted">
                      Paid{" "}
                      {hasThb && paidThb > 0
                        ? `${paidThb.toLocaleString()} THB`
                        : formatKyat(group.paid)}
                    </div>
                  ) : null}
                </Td>
                <Td className="px-4 py-3 max-w-[240px] truncate text-xs text-text-secondary">
                  {group.note || "—"}
                </Td>
                <Td
                  className="px-4 py-3 text-center whitespace-nowrap text-xs"
                  onClick={(e) => e.stopPropagation()}
                >
                  {group.paymentPhotos.length > 0 ? (
                    <button
                      type="button"
                      onClick={() => setViewerGroup(group)}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-border bg-bg-subtle px-1.5 py-1 transition hover:border-brand"
                      title="View payment photos"
                    >
                      <img
                        src={getProductImageUrl(group.paymentPhotos[0]) ?? group.paymentPhotos[0]}
                        alt="Payment slip"
                        className="h-6 w-6 rounded object-cover"
                      />
                      {group.paymentPhotos.length > 1 ? (
                        <span className="font-mono text-[11px] font-semibold text-text-secondary">
                          +{group.paymentPhotos.length - 1}
                        </span>
                      ) : null}
                    </button>
                  ) : (
                    <span className="text-text-muted">—</span>
                  )}
                </Td>
                <Td className="w-8 border-r-0 text-right">
                  <ChevronRightIcon className="inline h-4 w-4 text-text-muted transition-transform group-hover:translate-x-0.5 group-hover:text-brand" />
                </Td>
              </Tr>
            );
          })}
        </Tbody>
      </TableContainer>

      <ProductPhotoViewerModal
        isOpen={Boolean(viewerGroup)}
        onClose={() => setViewerGroup(null)}
        stockCode={viewerGroup ? saleNoForGroup(viewerGroup) : ""}
        description={
          viewerGroup
            ? `Payment photos · ${formatDate(viewerGroup.deliveredOn)}`
            : "Payment photos"
        }
        initialIndex={0}
        photos={(viewerGroup?.paymentPhotos ?? []).map((url, idx) => ({
          id: `photo-${idx}`,
          url: getProductImageUrl(url) ?? url,
        }))}
      />
    </>
  );
}
