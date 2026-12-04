import { useMemo } from "react";
import { type Shipment } from "@renderer/components/features/wholesale/delivery/shipments";
import { type Session } from "@renderer/lib/auth";
import { fetchJson } from "@renderer/lib/queryClient";
import { useWholesaleQuery } from "@renderer/components/features/wholesale/shared/useWholesaleQuery";
import {
  RECEIVINGS_URL,
  SHIPMENTS_URL,
  SUPPLIER_VOUCHERS_URL,
  receivingsFromWire,
  shipmentsFromWire,
  vouchersFromWire,
  type ReceivingWire,
  type ShipmentWire,
  type SupplierVoucherWire,
} from "@renderer/components/features/wholesale/shared/api";
import { WHOLESALE_QUERY_KEYS } from "@renderer/components/features/wholesale/shared/queryKeys";
import { stopsToReceive } from "@renderer/components/features/wholesale/receiving/toReceive";
import {
  voucherBalance,
  type SupplierVoucher,
} from "@renderer/components/features/wholesale/vouchers/supplierVouchers";
import {
  ALL_TRANSFERS_URL,
  type StockTransfer,
} from "@renderer/components/features/wholesale/vouchers/stockTransfersApi";
import { type StockRecord } from "@renderer/components/features/wholesale/inventory/stock";
import { listCustomerDeliveries, listCustomerPayments } from "@renderer/components/features/wholesale/vouchers/supplierVouchersApi";
import {
  buildCustomerDateOrders,
  buildDeliveredColorsByVoucherLine,
  buildWarehouseStockByCode,
  buildWarehouseStockColorPool,
  computeCustomerOverview,
} from "@renderer/components/features/wholesale/customers/customerDateOrders";

/** Everything the Today page lists, read from the shared caches and worked out into the three
 *  cards: deliveries ready, places to receive/count, and money to collect or pay. */
export interface TodayData {
  vouchers: SupplierVoucher[];
  shipments: Shipment[];
  toReceive: ReturnType<typeof stopsToReceive>;
  toCount: StockTransfer[];
  payVouchers: SupplierVoucher[];
  collectCustomers: {
    customerName: string;
    balanceDue: number;
    totalCollected: number;
  }[];
  readyCustomers: {
    customerName: string;
    pendingPairs: number;
    itemCount: number;
    orderDateCount: number;
  }[];
  toPayTotal: number;
  toCollectTotal: number;
  isLoading: boolean;
  isFetching: boolean;
}

export function useTodayData(session: Session): TodayData {
  const receivingsQuery = useWholesaleQuery({
    queryKey: WHOLESALE_QUERY_KEYS.receivings,
    queryFn: ({ signal }) =>
      fetchJson<ReceivingWire[]>(`${RECEIVINGS_URL}?page_size=2000`, session, signal),
    select: receivingsFromWire,
  });
  const receivings = useMemo(
    () => receivingsQuery.data ?? [],
    [receivingsQuery.data],
  );

  const vouchersQuery = useWholesaleQuery({
    queryKey: WHOLESALE_QUERY_KEYS.vouchers,
    queryFn: ({ signal }) =>
      fetchJson<SupplierVoucherWire[]>(
        `${SUPPLIER_VOUCHERS_URL}?page_size=2000`,
        session,
        signal,
      ),
    select: vouchersFromWire,
  });
  const vouchers = useMemo(() => (vouchersQuery.data ?? []).filter((v) => v.status !== "cancelled"), [vouchersQuery.data]);

  const shipmentsQuery = useWholesaleQuery({
    queryKey: WHOLESALE_QUERY_KEYS.shipments,
    queryFn: ({ signal }) =>
      fetchJson<ShipmentWire[]>(`${SHIPMENTS_URL}?page_size=2000`, session, signal),
    select: shipmentsFromWire,
  });
  const shipments = useMemo(
    () => shipmentsQuery.data ?? [],
    [shipmentsQuery.data],
  );

  const stockQuery = useWholesaleQuery({
    queryKey: WHOLESALE_QUERY_KEYS.stock,
    queryFn: ({ signal }) =>
      fetchJson<StockRecord[]>(
        "/api/wholesale/inventory/stock?page_size=2000",
        session,
        signal,
      ),
  });
  const warehouseStockByCode = useMemo(
    () => buildWarehouseStockByCode(stockQuery.data ?? []),
    [stockQuery.data],
  );

  const customerPaymentsQuery = useWholesaleQuery({
    queryKey: [...WHOLESALE_QUERY_KEYS.customerPayments, "all"],
    queryFn: () => listCustomerPayments(session),
  });

  const deliveriesQuery = useWholesaleQuery({
    queryKey: [...WHOLESALE_QUERY_KEYS.customerDeliveries, "all"],
    queryFn: () => listCustomerDeliveries(session),
  });

  const toReceive = useMemo(() => {
    const rows = stopsToReceive(shipments, receivings);
    const rank = (row: (typeof rows)[number]): number =>
      row.receiving ? 0 : row.stop.packages_received > 0 ? 1 : 2;
    return rows.sort(
      (a, b) =>
        rank(a) - rank(b) ||
        a.shipment.sent_on.localeCompare(b.shipment.sent_on),
    );
  }, [shipments, receivings]);

  const transfersQuery = useWholesaleQuery({
    queryKey: [...WHOLESALE_QUERY_KEYS.transfers, "all"],
    queryFn: ({ signal }) => fetchJson<StockTransfer[]>(ALL_TRANSFERS_URL, session, signal),
  });
  const toCount = useMemo(
    () =>
      (transfersQuery.data ?? []).filter((transfer) =>
        transfer.lines.some((line) => line.counted_quantity_pairs === null),
      ),
    [transfersQuery.data],
  );

  const payVouchers = useMemo(
    () =>
      vouchers
        .filter((v) => voucherBalance(v) > 0)
        .sort((a, b) => voucherBalance(b) - voucherBalance(a)),
    [vouchers],
  );

  const customerOverviews = useMemo(() => {
    const deliveries = deliveriesQuery.data ?? [];
    const payments = customerPaymentsQuery.data ?? [];
    const colorPool = buildWarehouseStockColorPool(stockQuery.data ?? []);
    const deliveredColors = buildDeliveredColorsByVoucherLine(deliveries);
    const remainingStock = new Map(warehouseStockByCode);
    const ordersByCustomer = buildCustomerDateOrders(
      vouchers, new Map(), warehouseStockByCode, colorPool, deliveredColors,
    );
    const deliveryGroups = new Map<string, typeof deliveries>();
    for (const delivery of deliveries) {
      const name = delivery.customer_name.trim().toLowerCase();
      if (!name) continue;
      const group = deliveryGroups.get(name) ?? [];
      group.push(delivery);
      deliveryGroups.set(name, group);
    }
    const namesWithOrders = new Set(
      [...ordersByCustomer.values()].map((orders) => orders[0]?.customer_name.trim().toLowerCase()),
    );
    for (const name of deliveryGroups.keys()) {
      if (!namesWithOrders.has(name)) ordersByCustomer.set(`name:${name}`, []);
    }
    const customers = Array.from(ordersByCustomer, ([key, orders]) => ({
      key,
      orders,
      firstPending: orders.reduce((oldest, order) =>
        order.lines.some((line) => line.quantity_pairs > line.delivered_quantity_pairs + (line.lost_quantity_pairs ?? 0)) &&
        order.order_date < oldest ? order.order_date : oldest, "9999-12-31"),
    }));
    customers.sort((a, b) => a.firstPending.localeCompare(b.firstPending) || a.key.localeCompare(b.key));

    return customers.map(({ key, orders }) => {
      const nameOnly = key.replace(/^name:/, "");
      const customerName = orders[0]?.customer_name ?? deliveryGroups.get(nameOnly)?.[0]?.customer_name ?? nameOnly;
      const norm = customerName.trim().toLowerCase();
      const id = key.startsWith("id:") ? key.slice(3) : null;
      return {
        customerName,
        orderDateCount: orders.filter((order) => order.lines.some((line) =>
          line.quantity_pairs > line.delivered_quantity_pairs + (line.lost_quantity_pairs ?? 0),
        )).length,
        overview: computeCustomerOverview(
          orders, remainingStock, colorPool,
          payments.filter((row) =>
            row.customer_id && id ? row.customer_id === id : row.customer_name?.trim().toLowerCase() === norm,
          ),
          deliveryGroups.get(norm) ?? [],
          deliveredColors,
          true,
        ),
      };
    });
  }, [vouchers, warehouseStockByCode, stockQuery.data, customerPaymentsQuery.data, deliveriesQuery.data]);

  const collectCustomers = customerOverviews
    .filter(({ overview }) => Math.round(overview.balanceDue) > 0)
    .map(({ customerName, overview }) => ({ customerName, balanceDue: overview.balanceDue, totalCollected: overview.totalCollected }))
    .sort((a, b) => b.balanceDue - a.balanceDue);
  const readyCustomers = customerOverviews
    .filter(({ overview }) => overview.readyToDeliverPairs > 0)
    .map(({ customerName, orderDateCount, overview }) => ({
      customerName, orderDateCount,
      pendingPairs: overview.readyToDeliverPairs,
      itemCount: overview.readyToDeliverProductCount,
    }))
    .sort((a, b) => b.pendingPairs - a.pendingPairs);

  const toPayTotal = payVouchers.reduce((sum, v) => sum + voucherBalance(v), 0);
  const toCollectTotal = collectCustomers.reduce(
    (sum, c) => sum + c.balanceDue,
    0,
  );

  const isLoading =
    receivingsQuery.isLoading ||
    vouchersQuery.isLoading ||
    shipmentsQuery.isLoading || stockQuery.isLoading ||
    customerPaymentsQuery.isLoading || deliveriesQuery.isLoading || transfersQuery.isLoading;

  const isFetching =
    receivingsQuery.isFetching ||
    vouchersQuery.isFetching ||
    shipmentsQuery.isFetching ||
    transfersQuery.isFetching || stockQuery.isFetching ||
    customerPaymentsQuery.isFetching || deliveriesQuery.isFetching;

  return {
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
  };
}
