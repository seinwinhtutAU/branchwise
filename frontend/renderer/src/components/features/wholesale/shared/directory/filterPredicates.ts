import {
  orderBalance,
  orderDisplayStatus,
  paymentStatus as customerPaymentStatus,
  type CustomerOrder,
} from "../../orders/customerOrders";
import { orderReadyToDeliverPairs } from "../../orders/orderColorUtils";
import {
  paymentStatus as voucherPaymentStatus,
  voucherBalance,
  voucherStage,
  type SupplierVoucher,
} from "../../vouchers/supplierVouchers";
import { type StockTransfer } from "../../vouchers/stockTransfersApi";
import type { StockRecord } from "../../inventory/stock";
import type { CustomerListItem } from "../../customers/CustomerPage";
import type { SupplierListItem } from "../../suppliers/SupplierPage";
import type {
  CustomerFilterState,
  CustomerOrderStatus,
  CustomerPaymentStatus,
  ProductFilterState,
  ProductStockStatus,
  ProductWarehouseState,
  SupplierFilterState,
  SupplierPaymentStatus,
  SupplierVoucherStatus,
} from "./filterTypes";

/* ------------------------------------------------------------------
 * Customers Predicates
 * ------------------------------------------------------------------ */

export function hasCustomerFilter(filter: CustomerFilterState): boolean {
  return filter.orderStatus.length > 0 || filter.paymentStatus.length > 0;
}

export function matchesCustomerOrderFilter(
  order: CustomerOrder,
  filter: CustomerFilterState,
): boolean {
  // Cancelled orders never match any operational filter
  if (order.order_status === "cancelled") return false;

  // Order status filter (OR across selected statuses)
  if (filter.orderStatus.length > 0) {
    const currentStatus =
      order.order_status === "partly_ready"
        ? "partly_ready"
        : orderDisplayStatus(order);
    const matchesAnyOrderStatus = filter.orderStatus.some(
      (status: CustomerOrderStatus) => {
        if (status === "delivered") {
          return currentStatus === "fulfilled";
        }
        if (
          status === "ready_to_deliver" &&
          currentStatus === "partly_delivered"
        ) {
          return orderReadyToDeliverPairs(order) > 0;
        }
        return currentStatus === status;
      },
    );
    if (!matchesAnyOrderStatus) return false;
  }

  // Payment status filter (OR across selected statuses)
  if (filter.paymentStatus.length > 0) {
    const balance = orderBalance(order);
    const status = customerPaymentStatus(order);
    const matchesAnyPaymentStatus = filter.paymentStatus.some(
      (ps: CustomerPaymentStatus) => {
        switch (ps) {
          case "outstanding":
            return balance > 0;
          case "not_paid":
            return status === "unpaid";
          case "partly_paid":
            return (
              status === "partial" ||
              (balance > 0 && (order.payment?.payments?.length ?? 0) > 0)
            );
          case "paid":
            return status === "paid";
        }
      },
    );
    if (!matchesAnyPaymentStatus) return false;
  }

  return true;
}

function matchesCustomerPaymentStatus(
  customer: CustomerListItem,
  paymentFilter: CustomerPaymentStatus[],
): boolean {
  if (paymentFilter.length === 0) return true;
  const owed = customer.balanceDue;
  const total = customer.totalSpent;
  const collected = Math.max(0, total - owed);
  return paymentFilter.some((ps) => {
    switch (ps) {
      case "outstanding":
        return owed > 0;
      case "not_paid":
        return owed > 0 && collected <= 0;
      case "partly_paid":
        return owed > 0 && collected > 0;
      case "paid":
        return owed <= 0 && total > 0;
    }
  });
}

export function matchesCustomerFilter(
  customer: CustomerListItem,
  orders: CustomerOrder[],
  filter: CustomerFilterState,
): boolean {
  if (!hasCustomerFilter(filter)) return true;
  const custOrders = orders.filter((o) => {
    if (o.order_status === "cancelled") return false;
    if (customer.id && o.customer_id) return o.customer_id === customer.id;
    return (
      o.customer_name.trim().toLowerCase() ===
      customer.name.trim().toLowerCase()
    );
  });
  const matchesStatus =
    filter.orderStatus.length === 0 ||
    custOrders.some((o) =>
      matchesCustomerOrderFilter(o, {
        orderStatus: filter.orderStatus,
        paymentStatus: [],
      }),
    );
  if (!matchesStatus) return false;

  // Prefer customer running-ledger balance; if order has its own per-order payments without running-ledger aggregation, check balance fields cleanly.
  return matchesCustomerPaymentStatus(customer, filter.paymentStatus);
}

/** Matches customer name, phone, address, or any of their order lines' stock codes/descriptions. */
export function matchesCustomerSearch(
  customer: CustomerListItem,
  orders: CustomerOrder[],
  searchQuery: string,
): boolean {
  const q = searchQuery.trim().toLowerCase();
  if (!q) return true;
  if (
    (customer.name ?? "").toLowerCase().includes(q) ||
    (customer.phone ?? "").includes(q) ||
    (customer.address ?? "").toLowerCase().includes(q)
  ) {
    return true;
  }
  return orders.some((order) =>
    (order.lines ?? []).some(
      (line) =>
        (line.stock_code ?? "").toLowerCase().includes(q) ||
        (line.display_stock_code ?? "").toLowerCase().includes(q) ||
        (line.description ?? "").toLowerCase().includes(q),
    ),
  );
}

/** Returns deduplicated matching stock codes from a customer's orders for a search query. */
export function matchingStockCodesForCustomer(
  orders: CustomerOrder[],
  searchQuery: string,
): string[] {
  const q = searchQuery.trim().toLowerCase();
  if (!q) return [];
  const codes = new Set<string>();
  for (const order of orders) {
    for (const line of order.lines ?? []) {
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
  }
  return Array.from(codes);
}

/* ------------------------------------------------------------------
 * Suppliers Predicates
 * ------------------------------------------------------------------ */

export function hasSupplierFilter(filter: SupplierFilterState): boolean {
  return filter.voucherStatus.length > 0 || filter.paymentStatus.length > 0;
}

export function matchesSupplierVoucherFilter(
  voucher: SupplierVoucher,
  filter: SupplierFilterState,
  shipments: { voucher_no?: string; final_received_packages: number }[] = [],
  transfers: StockTransfer[] = [],
): boolean {
  if (voucher.status === "cancelled") return false;

  // Voucher status (OR across selected statuses)
  if (filter.voucherStatus.length > 0) {
    const voucherShipments = shipments.filter(
      (s) => !s.voucher_no || s.voucher_no === voucher.voucher_no,
    );
    const vStage = voucherStage(voucher, voucherShipments, transfers);
    const matchesAnyStatus = filter.voucherStatus.some(
      (status: SupplierVoucherStatus) => {
        switch (status) {
          case "on_the_way":
            return vStage === "On the way";
          case "at_receiving_gate":
            return vStage === "At receiving gate";
          case "counted":
            return vStage === "Counted at receiving";
          case "partly_moved":
            return vStage === "Partly stocked in warehouse";
          case "moved":
            return vStage === "Stocked in warehouse";
        }
      },
    );
    if (!matchesAnyStatus) return false;
  }

  // Payment status (OR across selected statuses)
  if (filter.paymentStatus.length > 0) {
    const balance = voucherBalance(voucher);
    const status = voucherPaymentStatus(voucher);
    const matchesAnyPayment = filter.paymentStatus.some(
      (ps: SupplierPaymentStatus) => {
        switch (ps) {
          case "outstanding":
            return balance > 0;
          case "not_paid":
            return status === "unpaid";
          case "partly_paid":
            return status === "partial";
          case "paid":
            return status === "paid";
        }
      },
    );
    if (!matchesAnyPayment) return false;
  }

  return true;
}

export function matchesSupplierFilter(
  supplier: SupplierListItem,
  vouchers: SupplierVoucher[],
  filter: SupplierFilterState,
  shipments: { voucher_no?: string; final_received_packages: number }[] = [],
  transfers: StockTransfer[] = [],
): boolean {
  if (!hasSupplierFilter(filter)) return true;
  return vouchers.some((v) => {
    const sameSupplier =
      supplier.id && v.supplier_id
        ? v.supplier_id === supplier.id
        : v.supplier_name.trim().toLowerCase() ===
          supplier.name.trim().toLowerCase();
    return (
      sameSupplier &&
      matchesSupplierVoucherFilter(v, filter, shipments, transfers)
    );
  });
}

/** Matches supplier name, phone, address, or any of their voucher lines' stock codes/descriptions. */
export function matchesSupplierSearch(
  supplier: SupplierListItem,
  vouchers: SupplierVoucher[],
  searchQuery: string,
): boolean {
  const q = searchQuery.trim().toLowerCase();
  if (!q) return true;
  if (
    (supplier.name ?? "").toLowerCase().includes(q) ||
    (supplier.phone ?? "").includes(q) ||
    (supplier.address ?? "").toLowerCase().includes(q)
  ) {
    return true;
  }
  return vouchers.some((voucher) =>
    (voucher.lines ?? []).some(
      (line) =>
        (line.stock_code ?? "").toLowerCase().includes(q) ||
        (line.display_stock_code ?? "").toLowerCase().includes(q) ||
        (line.description ?? "").toLowerCase().includes(q),
    ),
  );
}

/** Returns deduplicated matching stock codes from a supplier's vouchers for a search query. */
export function matchingStockCodesForSupplier(
  vouchers: SupplierVoucher[],
  searchQuery: string,
): string[] {
  const q = searchQuery.trim().toLowerCase();
  if (!q) return [];
  const codes = new Set<string>();
  for (const voucher of vouchers) {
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
  }
  return Array.from(codes);
}

/* ------------------------------------------------------------------
 * Products Predicates
 * ------------------------------------------------------------------ */

export function hasProductFilter(filter: ProductFilterState): boolean {
  return filter.stockStatus.length > 0 || filter.warehouseState.length > 0;
}

export function matchesProductFilter(
  product: StockRecord,
  filter: ProductFilterState,
): boolean {
  if (!hasProductFilter(filter)) return true;

  // Category 1: Stock location/status (OR across selected statuses)
  if (filter.stockStatus.length > 0) {
    const matchesAnyStock = filter.stockStatus.some(
      (status: ProductStockStatus) => {
        switch (status) {
          case "at_supplier":
            return (product.at_supplier_pairs ?? 0) > 0;
          case "on_the_way":
            return (product.in_transit_pairs ?? 0) > 0;
          case "at_receiving_gate":
            return (product.at_gate_pairs ?? 0) > 0;
          case "in_warehouse":
            return (
              (product.warehouse_pairs ?? product.on_hand_pairs ?? 0) > 0
            );
        }
      },
    );
    if (!matchesAnyStock) return false;
  }

  // Category 2: Warehouse state (OR across selected states)
  if (filter.warehouseState.length > 0) {
    const matchesAnyState = filter.warehouseState.some(
      (state: ProductWarehouseState) => {
        switch (state) {
          case "allocated":
            return (product.allocated_pairs ?? 0) > 0;
          case "available":
            return (product.available_pairs ?? 0) > 0;
        }
      },
    );
    if (!matchesAnyState) return false;
  }

  return true;
}
