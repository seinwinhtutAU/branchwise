import {
  colorPairsForText,
  type StockRecord,
} from "../inventory/stock";
import { canonicalStockCode } from "../masterData/masterData";
import {
  type CustomerOrder,
  type CustomerOrderLine,
  type OrderStatus,
  type Payment,
} from "../orders/customerOrders";
import { pricedAmount } from "../shared/units";
import {
  type SupplierVoucher,
  type SupplierVoucherLine,
} from "../vouchers/supplierVouchers";
import { type VoucherDelivery } from "../vouchers/supplierVouchersApi";

export interface CustomerDateOrderSource {
  voucher_id: string;
  voucher_no: string;
  supplier_name: string;
}

export interface CustomerDateOrderLine extends CustomerOrderLine {
  lost_quantity_pairs?: number;
  voucher_line_id: string;
  voucher_id: string;
  voucher_no: string;
  received_quantity_pairs: number;
  color_override?: boolean;
}

export interface CustomerDateOrder extends CustomerOrder {
  lines: CustomerDateOrderLine[];
  source_vouchers: CustomerDateOrderSource[];
  ready_to_deliver_pairs: number;
}

export interface CustomerDeliverableLine {
  voucher_id: string;
  voucher_no: string;
  voucher_date: string;
  supplier_name: string;
  line: SupplierVoucherLine;
}

export interface CustomerOverviewMetrics {
  totalNeedsPairs: number;
  totalNeedsProductCount: number;
  warehouseStockPairs: number;
  warehouseStockProductCount: number;
  readyToDeliverPairs: number;
  readyToDeliverProductCount: number;
  totalAmount: number;
  totalCollected: number;
  balanceDue: number;
  payments: Payment[];
}

export interface CompanyStockPoolEntry {
  totalPairs: number;
  colorPairs: Record<string, number>;
}

/** Sum live warehouse-only pairs per canonical stock_code across StockRecords. */
export function buildWarehouseStockByCode(
  records: StockRecord[],
): Map<string, number> {
  const map = new Map<string, number>();
  for (const rec of records) {
    const code = canonicalStockCode(rec.stock_code).toLowerCase();
    const whPairs = (rec.locations ?? [])
      .filter((l) => l.is_warehouse !== false)
      .reduce((sum, l) => sum + (l.warehouse_pairs ?? l.on_hand_pairs ?? 0), 0);
    if (whPairs > 0) {
      map.set(code, (map.get(code) ?? 0) + whPairs);
    }
  }
  return map;
}

/** Sum live warehouse-only color pairs per canonical stock_code across StockRecords. */
export function buildWarehouseStockColorPool(
  records: StockRecord[],
): Map<string, Record<string, number>> {
  const map = new Map<string, Record<string, number>>();
  for (const rec of records) {
    const code = canonicalStockCode(rec.stock_code).toLowerCase();
    const whLocs = (rec.locations ?? []).filter((l) => l.is_warehouse !== false);
    if (whLocs.length === 0) continue;
    let bucket = map.get(code);
    for (const loc of whLocs) {
      const whPairs = loc.warehouse_pairs ?? loc.on_hand_pairs ?? 0;
      if (whPairs <= 0) continue;
      const whColorText =
        loc.warehouse_colors !== undefined ? loc.warehouse_colors : loc.colors;
      const locColors = whColorText
        ? colorPairsForText(whColorText, "set")
        : {};
      if (Object.keys(locColors).length > 0) {
        if (!bucket) {
          bucket = {};
          map.set(code, bucket);
        }
        for (const [color, pairs] of Object.entries(locColors)) {
          if (pairs > 0) {
            bucket[color] = (bucket[color] ?? 0) + pairs;
          }
        }
      } else if (
        whPairs === (rec.on_hand_pairs ?? 0) &&
        Object.keys(rec.color_quantities_pairs ?? {}).length > 0
      ) {
        if (!bucket) {
          bucket = {};
          map.set(code, bucket);
        }
        for (const [color, pairs] of Object.entries(
          rec.color_quantities_pairs ?? {},
        )) {
          const normColor = color.trim().toLowerCase();
          if (pairs > 0) {
            bucket[normColor] = (bucket[normColor] ?? 0) + pairs;
          }
        }
      }
    }
  }
  return map;
}

/** Aggregate already-delivered color pairs keyed by voucher_line_id from delivery movements. */
export function buildDeliveredColorsByVoucherLine(
  deliveries: VoucherDelivery[],
): Map<string, Record<string, number>> {
  const map = new Map<string, Record<string, number>>();
  for (const d of deliveries) {
    if (!d.voucher_line_id) continue;
    let bucket = map.get(d.voucher_line_id);
    if (!bucket) {
      bucket = {};
      map.set(d.voucher_line_id, bucket);
    }
    const parsed = colorPairsForText(
      d.color_breakdown,
      d.unit ?? "set",
      d.unit_conversions,
    );
    for (const [color, pairs] of Object.entries(parsed)) {
      if (pairs > 0) {
        bucket[color] = (bucket[color] ?? 0) + pairs;
      }
    }
  }
  return map;
}

/** Aggregate remaining uncommitted Company Stock (customer_name == "") per canonical stock_code. */
export function buildCompanyStockPool(
  vouchers: SupplierVoucher[],
): Map<string, CompanyStockPoolEntry> {
  const pool = new Map<string, CompanyStockPoolEntry>();
  for (const v of vouchers) {
    if (v.status === "cancelled") continue;
    for (const line of v.lines ?? []) {
      if ((line.customer_name || "").trim() !== "") continue;
      const consumedPairs =
        (line.delivered_quantity_pairs ?? 0) +
        (line.unassigned_consumed_pairs ?? 0);
      const remTotal = Math.max(0, line.quantity_pairs - consumedPairs);
      if (remTotal <= 0) continue;

      const orderedColors = colorPairsForText(
        line.color_breakdown,
        line.unit,
        line.unit_conversions,
      );
      const usedColors = line.unassigned_consumed_colors ?? {};
      const remColors: Record<string, number> = {};
      let colorSum = 0;
      for (const [c, q] of Object.entries(orderedColors)) {
        const avail = Math.max(0, q - (usedColors[c] ?? 0));
        if (avail > 0) {
          remColors[c] = avail;
          colorSum += avail;
        }
      }
      if (colorSum > remTotal) {
        let excess = colorSum - remTotal;
        for (const c of Object.keys(remColors)) {
          if (excess <= 0) break;
          const drop = Math.min(remColors[c], excess);
          remColors[c] -= drop;
          excess -= drop;
          if (remColors[c] <= 0) delete remColors[c];
        }
      }
      const code = canonicalStockCode(line.stock_code).toLowerCase();
      const entry = pool.get(code) ?? { totalPairs: 0, colorPairs: {} };
      entry.totalPairs += remTotal;
      for (const [c, q] of Object.entries(remColors)) {
        if (q > 0) {
          entry.colorPairs[c] = (entry.colorPairs[c] ?? 0) + q;
        }
      }
      pool.set(code, entry);
    }
  }
  return pool;
}

/** Compute remaining per-color needs for a line, capped by overall remaining pairs. */
export function remainingLineColorPairs(
  line: {
    color_breakdown: string;
    unit: CustomerOrderLine["unit"];
    unit_conversions?: CustomerOrderLine["unit_conversions"];
    quantity_pairs: number;
    delivered_quantity_pairs?: number;
    lost_quantity_pairs?: number;
  },
  deliveredColorsForLine?: Record<string, number>,
): Record<string, number> {
  const remTotal = Math.max(
    0,
    line.quantity_pairs - (line.delivered_quantity_pairs ?? 0) - (line.lost_quantity_pairs ?? 0),
  );
  if (remTotal <= 0) return {};

  const orderedColors = colorPairsForText(
    line.color_breakdown,
    line.unit,
    line.unit_conversions,
  );
  const remColors: Record<string, number> = {};
  if (deliveredColorsForLine) {
    let colorSum = 0;
    for (const [color, qty] of Object.entries(orderedColors)) {
      const rem = Math.max(0, qty - (deliveredColorsForLine[color] ?? 0));
      if (rem > 0) {
        remColors[color] = rem;
        colorSum += rem;
      }
    }
    if (colorSum > remTotal) {
      let excess = colorSum - remTotal;
      for (const c of Object.keys(remColors)) {
        if (excess <= 0) break;
        const drop = Math.min(remColors[c], excess);
        remColors[c] -= drop;
        excess -= drop;
        if (remColors[c] <= 0) delete remColors[c];
      }
    }
    return remColors;
  }

  // Fallback when no per-movement breakdown is loaded: deduct delivered_quantity_pairs proportionally/in order
  let leftToSubtract = line.delivered_quantity_pairs ?? 0;
  for (const [color, qty] of Object.entries(orderedColors)) {
    const deduct = Math.min(qty, leftToSubtract);
    leftToSubtract -= deduct;
    const rem = qty - deduct;
    if (rem > 0) {
      remColors[color] = rem;
    }
  }
  return remColors;
}

/** Compute per-color ready-to-deliver pairs given remaining color needs and warehouse color stock. */
export function matchReadyPairsByColor(
  remTotalPairs: number,
  remColors: Record<string, number>,
  warehouseTotalPairs: number,
  warehouseColors?: Record<string, number>,
): number {
  if (remTotalPairs <= 0 || warehouseTotalPairs <= 0) return 0;
  if (!warehouseColors || Object.keys(warehouseColors).length === 0) {
    return warehouseColors ? 0 : Math.min(remTotalPairs, warehouseTotalPairs);
  }
  let matched = 0;
  for (const [color, needQty] of Object.entries(remColors)) {
    if (needQty <= 0) continue;
    matched += Math.min(needQty, warehouseColors[color] ?? 0);
  }
  return Math.min(remTotalPairs, matched);
}

function customerGroupKey(
  customerId: string | null | undefined,
  normName: string,
  customerIdByNormName: Map<string, string>,
): { groupKey: string; matchedId: string | null } {
  const matchedId = customerId ?? customerIdByNormName.get(normName) ?? null;
  return {
    groupKey: matchedId ? `id:${matchedId}` : `name:${normName}`,
    matchedId,
  };
}

/** Build customer date groups aggregated by (customer, order_date) across supplier vouchers.
 *
 * Uses per-color matching against live warehouse stock and implements the 5-tier Date Card status priority:
 * `fulfilled` -> `partly_delivered` -> `ready_to_deliver` -> `partly_ready` -> `waiting_for_stock`.
 */
export function buildCustomerDateOrders(
  vouchers: SupplierVoucher[],
  customerIdByNormName: Map<string, string> = new Map(),
  warehouseStockByCode?: Map<string, number>,
  warehouseColorsByCode?: Map<string, Record<string, number>>,
  deliveriesByVoucherLineId?: Map<string, Record<string, number>>,
): Map<string, CustomerDateOrder[]> {
  type DateBucket = {
    customerId: string | null;
    customerName: string;
    normName: string;
    orderDate: string;
    lines: CustomerDateOrderLine[];
    sourcesByVoucherId: Map<string, CustomerDateOrderSource>;
    payments: CustomerOrder["payment"]["payments"];
    seenPaymentKeys: Set<string>;
  };

  const bucketsByCustomer = new Map<string, Map<string, DateBucket>>();

  for (const voucher of vouchers) {
    if (voucher.status === "cancelled") continue;

    const linesByCustomer = new Map<
      string,
      {
        groupKey: string;
        matchedId: string | null;
        customerName: string;
        normName: string;
        lines: SupplierVoucherLine[];
      }
    >();

    for (const line of voucher.lines ?? []) {
      const rawName = (line.customer_name || "").trim();
      if (!rawName) continue;
      const normName = rawName.toLowerCase();
      const { groupKey, matchedId } = customerGroupKey(
        line.customer_id,
        normName,
        customerIdByNormName,
      );
      const existing = linesByCustomer.get(groupKey) ?? {
        groupKey,
        matchedId,
        customerName: rawName,
        normName,
        lines: [],
      };
      existing.lines.push(line);
      linesByCustomer.set(groupKey, existing);
    }

    for (const entry of linesByCustomer.values()) {
      let customerDates = bucketsByCustomer.get(entry.groupKey);
      if (!customerDates) {
        customerDates = new Map<string, DateBucket>();
        bucketsByCustomer.set(entry.groupKey, customerDates);
      }

      const orderDate = voucher.voucher_date || "";
      let bucket = customerDates.get(orderDate);
      if (!bucket) {
        bucket = {
          customerId: entry.matchedId,
          customerName: entry.customerName,
          normName: entry.normName,
          orderDate,
          lines: [],
          sourcesByVoucherId: new Map(),
          payments: [],
          seenPaymentKeys: new Set(),
        };
        customerDates.set(orderDate, bucket);
      }

      bucket.sourcesByVoucherId.set(voucher.voucher_id, {
        voucher_id: voucher.voucher_id,
        voucher_no: voucher.voucher_no,
        supplier_name: voucher.supplier_name,
      });

      for (const l of entry.lines) {
        const deliveredPairs = l.delivered_quantity_pairs ?? 0;
        const remaining = Math.max(0, l.quantity_pairs - deliveredPairs - (l.lost_quantity_pairs ?? 0));
        const codeKey = canonicalStockCode(l.stock_code).toLowerCase();
        const sharedStock = warehouseStockByCode?.get(codeKey) ?? 0;
        const sharedColors = warehouseColorsByCode?.get(codeKey);
        const remColors = remainingLineColorPairs(
          {
            color_breakdown: l.color_breakdown,
            unit: l.unit,
            unit_conversions: l.unit_conversions,
            quantity_pairs: l.quantity_pairs,
            delivered_quantity_pairs: deliveredPairs,
            lost_quantity_pairs: l.lost_quantity_pairs,
          },
          deliveriesByVoucherLineId?.get(l.voucher_line_id),
        );
        const lineReady = matchReadyPairsByColor(
          remaining,
          remColors,
          sharedStock,
          sharedColors,
        );

        bucket.lines.push({
          order_line_id: l.voucher_line_id,
          voucher_line_id: l.voucher_line_id,
          voucher_id: voucher.voucher_id,
          voucher_no: voucher.voucher_no,
          stock_code: l.stock_code,
          display_stock_code: l.display_stock_code,
          description: l.description,
          product_group: l.product_group,
          inventory_groups: l.inventory_groups,
          supplier_name: voucher.supplier_name,
          color_breakdown: l.color_breakdown,
          unit: l.unit,
          unit_conversions: l.unit_conversions,
          quantity_pairs: l.quantity_pairs,
          received_quantity_pairs: l.received_quantity_pairs ?? 0,
          allocated_quantity_pairs: deliveredPairs + lineReady,
          delivered_quantity_pairs: deliveredPairs,
          lost_quantity_pairs: l.lost_quantity_pairs,
          selling_price: l.selling_price ?? 0,
          currency_code: l.selling_currency_code ?? "MMK",
          original_selling_price: l.original_selling_price ?? null,
          exchange_rate: l.selling_exchange_rate ?? null,
          color_override: l.color_override,
          supplied_by: [
            {
              voucher_line_id: l.voucher_line_id,
              voucher_id: voucher.voucher_id,
              voucher_no: voucher.voucher_no,
              supplier_name: voucher.supplier_name,
              quantity_pairs: l.quantity_pairs,
            },
          ],
        });
      }

      for (const p of voucher.payment?.payments ?? []) {
        if (p.direction !== "customer") continue;
        const pNorm = (p.customer_name || "").trim().toLowerCase();
        if (pNorm && pNorm !== entry.normName) continue;
        const payKey =
          p.payment_id || `${voucher.voucher_id}:${p.paid_on}:${p.amount}:${p.note}`;
        if (bucket.seenPaymentKeys.has(payKey)) continue;
        bucket.seenPaymentKeys.add(payKey);
        bucket.payments.push(p);
      }
    }
  }

  const result = new Map<string, CustomerDateOrder[]>();
  for (const [groupKey, datesMap] of bucketsByCustomer.entries()) {
    const orders: CustomerDateOrder[] = [];
    for (const bucket of datesMap.values()) {
      const totalPairs = bucket.lines.reduce((s, l) => s + l.quantity_pairs, 0);
      const deliveredPairs = bucket.lines.reduce(
        (s, l) => s + l.delivered_quantity_pairs,
        0,
      );
      const remainingPairs = Math.max(0, totalPairs - deliveredPairs);

      // Deduplicate by canonical stock_code & color within this date bucket
      const dateNeedsByCode = new Map<
        string,
        { totalPairs: number; colorPairs: Record<string, number> }
      >();
      for (const l of bucket.lines) {
        const rem = Math.max(0, l.quantity_pairs - l.delivered_quantity_pairs - (l.lost_quantity_pairs ?? 0));
        if (rem <= 0) continue;
        const codeKey = canonicalStockCode(l.stock_code).toLowerCase();
        const entry = dateNeedsByCode.get(codeKey) ?? {
          totalPairs: 0,
          colorPairs: {},
        };
        entry.totalPairs += rem;
        const remColors = remainingLineColorPairs(
          l,
          deliveriesByVoucherLineId?.get(l.voucher_line_id),
        );
        for (const [c, q] of Object.entries(remColors)) {
          entry.colorPairs[c] = (entry.colorPairs[c] ?? 0) + q;
        }
        dateNeedsByCode.set(codeKey, entry);
      }

      let dateReadyPairs = 0;
      for (const [codeKey, need] of dateNeedsByCode.entries()) {
        const whTotal = warehouseStockByCode?.get(codeKey) ?? 0;
        const whColors = warehouseColorsByCode?.get(codeKey);
        dateReadyPairs += matchReadyPairsByColor(
          need.totalPairs,
          need.colorPairs,
          whTotal,
          whColors,
        );
      }

      let orderStatus: OrderStatus;
      if (remainingPairs <= 0) {
        orderStatus = "fulfilled";
      } else if (deliveredPairs > 0) {
        orderStatus = "partly_delivered";
      } else if (dateReadyPairs >= remainingPairs) {
        orderStatus = "ready_to_deliver";
      } else if (dateReadyPairs > 0) {
        orderStatus = "partly_ready";
      } else {
        orderStatus = "waiting_for_stock";
      }

      const orderId = `${groupKey}::${bucket.orderDate}`;
      orders.push({
        order_id: orderId,
        order_no: "",
        customer_id: bucket.customerId,
        customer_name: bucket.customerName,
        customer_phone: "",
        customer_address: "",
        order_date: bucket.orderDate,
        order_status: orderStatus,
        total_quantity_pairs: totalPairs,
        delivered_quantity_pairs: deliveredPairs,
        ready_to_deliver_pairs: dateReadyPairs,
        lines: bucket.lines,
        source_vouchers: Array.from(bucket.sourcesByVoucherId.values()),
        payment: {
          account_id: orderId,
          payments: [...bucket.payments].sort((a, b) =>
            (b.paid_on || "").localeCompare(a.paid_on || ""),
          ),
        },
      });
    }
    orders.sort((a, b) => (b.order_date || "").localeCompare(a.order_date || ""));
    result.set(groupKey, orders);
  }
  return result;
}

/** Collect all undelivered voucher lines for one customer across all vouchers, ordered by date. */
export function customerDeliverableLines(
  vouchers: SupplierVoucher[],
  customerName: string,
  orderDate?: string | null,
): CustomerDeliverableLine[] {
  const norm = customerName.trim().toLowerCase();
  if (!norm) return [];
  const items: CustomerDeliverableLine[] = [];
  for (const v of vouchers) {
    if (v.status === "cancelled") continue;
    if (orderDate && v.voucher_date !== orderDate) continue;
    for (const line of v.lines ?? []) {
      if ((line.customer_name ?? "").trim().toLowerCase() !== norm) continue;
      if ((line.delivered_quantity_pairs ?? 0) + (line.lost_quantity_pairs ?? 0) >= line.quantity_pairs) continue;
      items.push({
        voucher_id: v.voucher_id,
        voucher_no: v.voucher_no,
        voucher_date: v.voucher_date,
        supplier_name: v.supplier_name,
        line,
      });
    }
  }
  return items.sort(
    (a, b) =>
      b.voucher_date.localeCompare(a.voucher_date) ||
      a.voucher_no.localeCompare(b.voucher_no),
  );
}

/** Compute customer-level holistic metrics across all dates, stock records, spot sales & payments.
 *
 * - Deduplicates shared warehouse stock across dates & computes `readyToDeliverPairs` per color.
 * - Counts `unassigned_spot` deliveries ONCE alongside voucher lines so `Customer owed` never double-counts.
 */
export function computeCustomerOverview(
  orders: CustomerDateOrder[],
  warehouseStockByCode: Map<string, number>,
  warehouseColorsByCode: Map<string, Record<string, number>> | undefined,
  standalonePayments: Payment[],
  deliveries: VoucherDelivery[] = [],
  deliveriesByVoucherLineId?: Map<string, Record<string, number>>,
  consumeReadyStock = false,
): CustomerOverviewMetrics {
  const resolvedDeliveredColors =
    deliveriesByVoucherLineId ?? buildDeliveredColorsByVoucherLine(deliveries);

  const needsByCode = new Map<
    string,
    { totalPairs: number; colorPairs: Record<string, number> }
  >();
  for (const o of orders) {
    for (const l of o.lines) {
      const rem = Math.max(0, l.quantity_pairs - l.delivered_quantity_pairs - (l.lost_quantity_pairs ?? 0));
      if (rem <= 0) continue;
      const codeKey = canonicalStockCode(l.stock_code).toLowerCase();
      const bucket = needsByCode.get(codeKey) ?? {
        totalPairs: 0,
        colorPairs: {},
      };
      bucket.totalPairs += rem;
      const remColors = remainingLineColorPairs(
        l,
        resolvedDeliveredColors.get(l.voucher_line_id),
      );
      for (const [color, qty] of Object.entries(remColors)) {
        bucket.colorPairs[color] = (bucket.colorPairs[color] ?? 0) + qty;
      }
      needsByCode.set(codeKey, bucket);
    }
  }

  let totalNeedsPairs = 0;
  let totalNeedsProductCount = 0;
  let warehouseStockPairs = 0;
  let warehouseStockProductCount = 0;
  let readyToDeliverPairs = 0;
  let readyToDeliverProductCount = 0;
  for (const [codeKey, need] of needsByCode.entries()) {
    totalNeedsPairs += need.totalPairs;
    if (need.totalPairs > 0) totalNeedsProductCount += 1;
    const whPairs = warehouseStockByCode.get(codeKey) ?? 0;
    warehouseStockPairs += whPairs;
    if (whPairs > 0) warehouseStockProductCount += 1;
    const ready = matchReadyPairsByColor(
      need.totalPairs,
      need.colorPairs,
      whPairs,
      warehouseColorsByCode?.get(codeKey),
    );
    readyToDeliverPairs += ready;
    if (ready > 0) readyToDeliverProductCount += 1;
    if (consumeReadyStock && ready > 0) {
      warehouseStockByCode.set(codeKey, Math.max(0, whPairs - ready));
      const colors = warehouseColorsByCode?.get(codeKey);
      if (colors) {
        let left = ready;
        for (const [color, pairs] of Object.entries(need.colorPairs)) {
          const consume = Math.min(left, pairs, colors[color] ?? 0);
          if (consume > 0) {
            colors[color] -= consume;
            left -= consume;
          }
        }
      }
    }
  }

  const voucherAmount = orders.reduce(
    (sum, o) =>
      sum +
      o.lines.reduce(
        (s, l) =>
          s +
          pricedAmount(
            l.quantity_pairs,
            l.unit,
            l.selling_price,
            l.unit_conversions,
          ),
        0,
      ),
    0,
  );
  const spotSalesAmount = deliveries
    .filter(
      (d) => d.stock_source_type === "unassigned_spot" && !d.voucher_line_id,
    )
    .reduce(
      (sum, d) =>
        sum +
        pricedAmount(
          d.quantity_pairs,
          d.unit ?? "set",
          d.selling_price ?? 0,
          d.unit_conversions,
        ),
      0,
    );
  const totalAmount = voucherAmount + spotSalesAmount;

  const byId = new Map<string, Payment>();
  for (const o of orders) {
    for (const p of o.payment.payments) {
      if (p.payment_id) byId.set(p.payment_id, p);
    }
  }
  for (const p of standalonePayments) {
    if (p.payment_id) byId.set(p.payment_id, p);
  }
  const payments = Array.from(byId.values()).sort((a, b) =>
    (b.paid_on || "").localeCompare(a.paid_on || ""),
  );
  const totalCollected = payments.reduce((sum, p) => sum + p.amount, 0);

  return {
    totalNeedsPairs,
    totalNeedsProductCount,
    warehouseStockPairs,
    warehouseStockProductCount,
    readyToDeliverPairs,
    readyToDeliverProductCount,
    totalAmount,
    totalCollected,
    balanceDue: totalAmount - totalCollected,
    payments,
  };
}

/**
 * Total amount left to collect across created `Sales` batches
 * (`Net Total − Paid` per batch).
 */
export function computeCustomerLeftToCollect(
  deliveries: VoucherDelivery[] = [],
): number {
  const batchMap = new Map<
    string,
    { amount: number; discount: number; paid: number }
  >();
  for (const d of deliveries) {
    const key =
      d.delivery_batch_id ||
      `${d.delivered_on}|${d.location}|${d.delivery_address || ""}|${d.note || ""}`;
    const entry = batchMap.get(key) ?? { amount: 0, discount: 0, paid: 0 };
    entry.amount += pricedAmount(
      d.quantity_pairs,
      d.unit ?? "set",
      d.selling_price ?? 0,
      d.unit_conversions,
    );
    entry.discount = Math.max(entry.discount, Number(d.batch_discount || 0));
    entry.paid = Math.max(entry.paid, Number(d.batch_paid || 0));
    batchMap.set(key, entry);
  }

  let salesBalance = 0;
  for (const b of batchMap.values()) {
    const netTotal = Math.max(0, b.amount - b.discount);
    salesBalance += Math.max(0, netTotal - b.paid);
  }

  return salesBalance;
}

/** Backwards-compatible wrapper for callers that only need ledger totals. */
export function computeCustomerLedger(
  orders: CustomerDateOrder[],
  standalonePayments: Payment[],
  deliveries: VoucherDelivery[] = [],
): {
  totalOrdered: number;
  totalCollected: number;
  balanceDue: number;
  payments: Payment[];
} {
  const overview = computeCustomerOverview(
    orders,
    new Map(),
    undefined,
    standalonePayments,
    deliveries,
  );
  return {
    totalOrdered: overview.totalAmount,
    totalCollected: overview.totalCollected,
    balanceDue: overview.balanceDue,
    payments: overview.payments,
  };
}
