// The Customer Orders screen's writes: creating an order, cancelling it, allocating stock
// to a line, a line write-off, edits, deletion, and payments.

import { apiBaseUrl, type Session } from "@renderer/lib/auth";
import { fetchJson } from "@renderer/lib/queryClient";
import { request } from "../shared/apiClient";
import { type CustomerOrder } from "./customerOrders";
import {
  type WriteOffInput,
  type WriteOffWire,
} from "../delivery/shipmentsApi";
import { PAIRS_PER } from "../shared/units";

export const CUSTOMER_ORDERS_URL = `${apiBaseUrl}/api/wholesale/orders`;
export const CUSTOMER_ORDER_NEXT_NO_URL = `${CUSTOMER_ORDERS_URL}/next-no`;
export const CUSTOMER_ORDER_PRICE_HINTS_URL = `${CUSTOMER_ORDERS_URL}/price-hints`;

export interface OrderPriceHintWire {
  voucher_no: string;
  voucher_date: string;
  buying_per_pair: number;
  transport_per_pair: number;
}

export interface OrderPriceHintsWire {
  by_stock: Record<string, OrderPriceHintWire>;
  by_order_line: Record<string, OrderPriceHintWire>;
}

export type CustomerOrderWire = CustomerOrder;
export interface NewCustomerOrderInput {
  version_id?: number;
  customer_id?: string | null;
  customer_name: string;
  customer_phone: string;
  customer_address: string;
  order_date: string;
  lines: CustomerOrder["lines"];
}
export function ordersFromWire(wires: CustomerOrder[]): CustomerOrder[] {
  return wires;
}
function orderBody(input: NewCustomerOrderInput): object {
  return {
    ...input,
    lines: input.lines.map((line) => ({
      order_line_id: line.order_line_id,
      stock_code: line.stock_code,
      display_stock_code: line.display_stock_code || undefined,
      description: line.description,
      product_group: line.product_group,
      inventory_groups: line.inventory_groups ?? [line.product_group],
      supplier_name: line.supplier_name,
      color_breakdown: line.color_breakdown,
      unit: line.unit,
      unit_conversions: line.unit_conversions ?? PAIRS_PER,
      currency_code: line.currency_code ?? "MMK",
      selling_price: line.selling_price,
      original_selling_price: line.original_selling_price ?? null,
      exchange_rate: line.exchange_rate ?? null,
    })),
  };
}
export async function createCustomerOrder(
  session: Session,
  input: NewCustomerOrderInput,
): Promise<CustomerOrder> {
  return request<CustomerOrder>(session, "/api/wholesale/orders", {
    method: "POST",
    body: orderBody(input),
  });
}
export async function cancelCustomerOrder(
  session: Session,
  orderId: string,
): Promise<CustomerOrder> {
  return request<CustomerOrder>(
    session,
    `/api/wholesale/orders/${orderId}/cancel`,
    { method: "POST" },
  );
}

export interface OrderDeleteImpact {
  order_no: string;
  customer_name: string;
  can_delete: boolean;
  blocking_reasons: string[];
  lines_count: number;
  total_ordered_pairs: number;
  delivered_movements_count: number;
  delivered_pairs: number;
  payments: Array<{
    id: string;
    amount: number;
    currency_code: string;
    paid_on: string;
    note: string;
  }>;
  allocated_pairs_to_release: number;
  unlinked_supply_links_count: number;
}

export async function getOrderDeleteImpact(
  session: Session,
  orderId: string,
): Promise<OrderDeleteImpact> {
  return fetchJson<OrderDeleteImpact>(
    `${CUSTOMER_ORDERS_URL}/${orderId}/delete-impact`,
    session,
  );
}

export async function deleteCustomerOrder(
  session: Session,
  orderId: string,
  cascade?: boolean,
): Promise<void> {
  const query = cascade ? "?cascade=true" : "";
  await request<void>(
    session,
    `/api/wholesale/orders/${orderId}${query}`,
    { method: "DELETE" },
  );
}

export async function updateCustomerOrderLineAllocation(
  session: Session,
  orderLineId: string,
  colorBreakdown: string,
): Promise<CustomerOrder> {
  return request<CustomerOrder>(
    session,
    `/api/wholesale/orders/lines/${orderLineId}/allocation`,
    {
      method: "PUT",
      body: { color_breakdown: colorBreakdown },
    },
  );
}

/** Says which supplier these order lines are bought from, so they appear in that supplier's
 *  "What to buy" list. Returns how many lines actually changed. */
export async function setOrderLinesSupplier(
  session: Session,
  orderLineIds: string[],
  supplierName: string,
): Promise<{ changed: number }> {
  return request<{ changed: number }>(
    session,
    "/api/wholesale/orders/lines/supplier",
    {
      method: "PUT",
      body: { order_line_ids: orderLineIds, supplier_name: supplierName },
    },
  );
}

export async function writeOffCustomerOrderLine(
  session: Session,
  lineId: string,
  input: WriteOffInput,
): Promise<WriteOffWire> {
  return request<WriteOffWire>(
    session,
    `/api/wholesale/orders/lines/${lineId}/write-off`,
    { method: "POST", body: input },
  );
}

export async function updateCustomerOrder(
  session: Session,
  orderId: string,
  input: NewCustomerOrderInput,
): Promise<CustomerOrder> {
  return request<CustomerOrder>(session, `/api/wholesale/orders/${orderId}`, {
    method: "PUT",
    body: orderBody(input),
  });
}

export async function addCustomerOrderPayment(
  session: Session,
  orderId: string,
  payment: Omit<CustomerOrder["payment"]["payments"][number], "payment_id"> & {
    payment_id?: string;
  },
): Promise<void> {
  const body: {
    paid_on: string;
    amount: number;
    currency_code?: string;
    original_amount?: number | null;
    exchange_rate?: number | null;
    image_url?: string | null;
    image_urls?: string[];
    note: string;
    paid_quantity_pairs?: number;
  } = {
    paid_on: payment.paid_on,
    amount: payment.amount,
    currency_code: payment.currency_code,
    original_amount: payment.original_amount,
    exchange_rate: payment.exchange_rate,
    image_url: payment.image_url,
    image_urls:
      payment.image_urls ?? (payment.image_url ? [payment.image_url] : []),
    note: payment.note,
  };
  if (
    payment.paid_quantity_pairs !== undefined &&
    payment.paid_quantity_pairs !== null
  ) {
    body.paid_quantity_pairs = payment.paid_quantity_pairs;
  }
  await request<void>(session, `/api/wholesale/orders/${orderId}/payments`, {
    method: "POST",
    body,
  });
}

export async function updateCustomerOrderPayment(
  session: Session,
  orderId: string,
  paymentId: string,
  payment: {
    paid_on: string;
    amount: number;
    currency_code?: string;
    original_amount?: number | null;
    exchange_rate?: number | null;
    image_url?: string | null;
    image_urls?: string[];
    note: string;
  },
): Promise<void> {
  await request<void>(
    session,
    `/api/wholesale/orders/${orderId}/payments/${paymentId}`,
    { method: "PATCH", body: payment },
  );
}

export async function removeCustomerOrderPayment(
  session: Session,
  orderId: string,
  paymentId: string,
): Promise<void> {
  await request<void>(
    session,
    `/api/wholesale/orders/${orderId}/payments/${paymentId}`,
    {
      method: "DELETE",
    },
  );
}
