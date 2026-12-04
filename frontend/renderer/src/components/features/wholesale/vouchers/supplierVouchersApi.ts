// The Supplier Vouchers screen's writes: creating a voucher, editing it, a line write-off,
// payments, and deletion.

import { apiBaseUrl, type Session } from "@renderer/lib/auth";
import { fetchJson } from "@renderer/lib/queryClient";
import { request } from "../shared/apiClient";
import {
  type WriteOffInput,
  type WriteOffWire,
} from "../delivery/shipmentsApi";
import { type DiscountKind, type SupplierVoucher } from "./supplierVouchers";
import { type ReceivingCost } from "../receiving/receivings";
import { PAIRS_PER, type UnitConversions } from "../shared/units";

export interface SupplierVoucherWire extends SupplierVoucher {}
export const SUPPLIER_VOUCHERS_URL = `${apiBaseUrl}/api/wholesale/supplier-vouchers`;

export function vouchersFromWire(
  wires: SupplierVoucherWire[],
): SupplierVoucher[] {
  return wires;
}

export interface NewSupplierVoucherInput {
  version_id?: number;
  supplier_id?: string | null;
  supplier_name: string;
  voucher_date: string;
  /** Cargo and package count come with the supplier's slip, later; left out they stay as they are. */
  carrier_name?: string;
  total_packages?: number;
  /** Where the goods are expected to arrive. */
  receiving_gate?: string;
  /** A free-form note for the whole voucher. */
  note?: string;
  /** The supplier's discount on the whole voucher; left out, an update keeps what is there. */
  discount_kind?: DiscountKind;
  discount_value?: number;
  /** With a discount in Baht: the rate it is converted at. */
  discount_exchange_rate?: number | null;
  lines: (SupplierVoucher["lines"][number] & {
    for_order_lines?: { order_line_id: string; quantity_pairs: number }[];
  })[];
}

function voucherBody(input: NewSupplierVoucherInput): {
  version_id?: number;
  supplier_id?: string | null;
  supplier_name: string;
  voucher_date: string;
  carrier_name?: string;
  total_packages?: number;
  receiving_gate?: string;
  note?: string;
  discount_kind?: DiscountKind;
  discount_value?: number;
  discount_exchange_rate?: number | null;
  lines: {
    stock_code: string;
    display_stock_code?: string;
    description: string;
    product_group: string;
    inventory_groups: string[];
    color_breakdown: string;
    unit: SupplierVoucher["lines"][number]["unit"];
    unit_conversions: UnitConversions;
    currency_code: string;
    buying_price: number;
    original_buying_price: number | null;
    exchange_rate: number | null;
    customer_id?: string | null;
    customer_name?: string;
    selling_currency_code?: string;
    selling_price?: number;
    original_selling_price?: number | null;
    selling_exchange_rate?: number | null;
    delivered_quantity_pairs?: number;
    color_override?: boolean;
    for_order_lines?: { order_line_id: string; quantity_pairs: number }[];
  }[];
} {
  return {
    ...(input.version_id !== undefined && { version_id: input.version_id }),
    ...(input.supplier_id !== undefined && { supplier_id: input.supplier_id }),
    supplier_name: input.supplier_name,
    voucher_date: input.voucher_date,
    ...(input.carrier_name !== undefined && {
      carrier_name: input.carrier_name,
    }),
    ...(input.total_packages !== undefined && {
      total_packages: input.total_packages,
    }),
    ...(input.receiving_gate !== undefined && {
      receiving_gate: input.receiving_gate,
    }),
    ...(input.note !== undefined && { note: input.note }),
    ...(input.discount_kind !== undefined && {
      discount_kind: input.discount_kind,
      discount_value: input.discount_value ?? 0,
      discount_exchange_rate:
        input.discount_kind === "baht"
          ? (input.discount_exchange_rate ?? null)
          : null,
    }),
    lines: input.lines.map((line) => ({
      stock_code: line.stock_code,
      display_stock_code: line.display_stock_code || undefined,
      description: line.description,
      product_group: line.product_group,
      inventory_groups: line.inventory_groups ?? [line.product_group],
      color_breakdown: line.color_breakdown,
      unit: line.unit,
      unit_conversions: line.unit_conversions ?? PAIRS_PER,
      currency_code: line.currency_code ?? "MMK",
      buying_price: line.buying_price,
      original_buying_price: line.original_buying_price ?? null,
      exchange_rate: line.exchange_rate ?? null,
      ...(line.customer_id !== undefined && { customer_id: line.customer_id }),
      customer_name: line.customer_name ?? "",
      selling_currency_code: line.selling_currency_code ?? "MMK",
      selling_price: line.selling_price ?? 0,
      original_selling_price: line.original_selling_price ?? null,
      selling_exchange_rate: line.selling_exchange_rate ?? null,
      delivered_quantity_pairs: line.delivered_quantity_pairs ?? 0,
      color_override: line.color_override ?? false,
      for_order_lines: line.for_order_lines,
    })),
  };
}

export async function createSupplierVoucher(
  session: Session,
  input: NewSupplierVoucherInput,
): Promise<SupplierVoucher> {
  return request<SupplierVoucher>(session, "/api/wholesale/supplier-vouchers", {
    method: "POST",
    body: voucherBody(input),
  });
}

export async function updateSupplierVoucher(
  session: Session,
  voucherId: string,
  input: NewSupplierVoucherInput,
): Promise<SupplierVoucher> {
  return request<SupplierVoucher>(
    session,
    `/api/wholesale/supplier-vouchers/${voucherId}`,
    { method: "PUT", body: voucherBody(input) },
  );
}

export interface VoucherDeleteImpact {
  voucher_no: string;
  supplier_name: string;
  can_delete: boolean;
  blocking_reasons: string[];
  lines_count: number;
  total_ordered_pairs: number;
  receivings: Array<{
    receiving_no: string;
    received_date: string;
    packages_count: number;
    total_quantity_pairs: number;
  }>;
  shipments: Array<{
    shipment_no: string;
    sent_date: string;
    carrier_name: string;
    total_packages: number;
  }>;
  payments: Array<{
    id: string;
    amount: number;
    currency_code: string;
    direction?: "supplier" | "customer";
    paid_on: string;
    note: string;
  }>;
  delivered_movements_count?: number;
  delivered_pairs?: number;
  write_offs?: Array<{ id: string; reference: string; description: string; record_type: string }>;
  unlinked_order_lines_count: number;
  stock_rollbacks: Array<{
    stock_code: string;
    pairs_to_remove: number;
    current_on_hand: number;
    remaining_on_hand: number;
  }>;
}

export async function getVoucherDeleteImpact(
  session: Session,
  voucherId: string,
): Promise<VoucherDeleteImpact> {
  return fetchJson<VoucherDeleteImpact>(
    `${SUPPLIER_VOUCHERS_URL}/${voucherId}/delete-impact`,
    session,
  );
}

export async function deleteSupplierVoucher(
  session: Session,
  voucherId: string,
  cascade?: boolean,
): Promise<void> {
  const query = cascade ? "?cascade=true" : "";
  await request<void>(
    session,
    `/api/wholesale/supplier-vouchers/${voucherId}${query}`,
    { method: "DELETE" },
  );
}

export async function writeOffSupplierVoucherLine(
  session: Session,
  lineId: string,
  input: WriteOffInput,
): Promise<WriteOffWire> {
  return request<WriteOffWire>(
    session,
    `/api/wholesale/supplier-vouchers/lines/${lineId}/write-off`,
    { method: "POST", body: input },
  );
}

export async function addSupplierVoucherPayment(
  session: Session,
  voucherId: string,
  payment: Omit<
    SupplierVoucher["payment"]["payments"][number],
    "payment_id"
  > & {
    payment_id?: string;
  },
): Promise<void> {
  await request(
    session,
    `/api/wholesale/supplier-vouchers/${voucherId}/payments`,
    {
      method: "POST",
      body: {
        direction: payment.direction ?? "supplier",
        ...(payment.customer_id !== undefined && {
          customer_id: payment.customer_id,
        }),
        customer_name: payment.customer_name ?? "",
        paid_on: payment.paid_on,
        amount: payment.amount,
        currency_code: payment.currency_code,
        original_amount: payment.original_amount,
        exchange_rate: payment.exchange_rate,
        image_url: payment.image_url,
        image_urls:
          payment.image_urls ?? (payment.image_url ? [payment.image_url] : []),
        note: payment.note,
      },
    },
  );
}

export async function updateSupplierVoucherPayment(
  session: Session,
  voucherId: string,
  paymentId: string,
  payment: {
    direction?: "supplier" | "customer";
    customer_id?: string | null;
    customer_name?: string;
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
  await request(
    session,
    `/api/wholesale/supplier-vouchers/${voucherId}/payments/${paymentId}`,
    { method: "PATCH", body: payment },
  );
}

export async function removeSupplierVoucherPayment(
  session: Session,
  voucherId: string,
  paymentId: string,
): Promise<void> {
  await request<void>(
    session,
    `/api/wholesale/supplier-vouchers/${voucherId}/payments/${paymentId}`,
    { method: "DELETE" },
  );
}

/** Replace which customer-order lines a voucher line was bought for. */
export async function setVoucherLineOrderLinks(
  session: Session,
  voucherLineId: string,
  links: { order_line_id: string; quantity_pairs: number }[],
): Promise<void> {
  await request(
    session,
    `/api/wholesale/supplier-vouchers/lines/${voucherLineId}/orders`,
    { method: "PUT", body: { links } },
  );
}

export async function replaceVoucherCosts(
  session: Session,
  voucherId: string,
  costs: ReceivingCost[],
): Promise<SupplierVoucherWire> {
  return request<SupplierVoucherWire>(
    session,
    `/api/wholesale/supplier-vouchers/${voucherId}/costs`,
    {
      method: "PUT",
      body: costs,
    },
  );
}

export async function uploadPaymentImage(
  session: Session,
  paymentId: string,
  file: File,
): Promise<{ image_url: string; image_urls: string[] }> {
  const formData = new FormData();
  formData.append("file", file);
  return request<{ image_url: string; image_urls: string[] }>(
    session,
    `/api/wholesale/payments/${paymentId}/image`,
    { method: "POST", body: formData },
  );
}

export async function deletePaymentImage(
  session: Session,
  paymentId: string,
  imageUrl?: string,
): Promise<{ image_url: string; image_urls: string[] }> {
  const query = imageUrl ? `?image_url=${encodeURIComponent(imageUrl)}` : "";
  return request<{ image_url: string; image_urls: string[] }>(
    session,
    `/api/wholesale/payments/${paymentId}/image${query}`,
    { method: "DELETE" },
  );
}

export async function setPaymentCoverImage(
  session: Session,
  paymentId: string,
  imageUrl: string,
): Promise<{ image_url: string; image_urls: string[] }> {
  return request<{ image_url: string; image_urls: string[] }>(
    session,
    `/api/wholesale/payments/${paymentId}/cover-image`,
    { method: "PUT", body: { image_url: imageUrl } },
  );
}

export async function uploadCostImage(
  session: Session,
  costId: string,
  file: File,
): Promise<{ image_url: string; image_urls: string[] }> {
  const formData = new FormData();
  formData.append("file", file);
  return request<{ image_url: string; image_urls: string[] }>(
    session,
    `/api/wholesale/receiving-costs/${costId}/image`,
    { method: "POST", body: formData },
  );
}

export async function deleteCostImage(
  session: Session,
  costId: string,
  imageUrl?: string,
): Promise<{ image_url: string; image_urls: string[] }> {
  const query = imageUrl ? `?image_url=${encodeURIComponent(imageUrl)}` : "";
  return request<{ image_url: string; image_urls: string[] }>(
    session,
    `/api/wholesale/receiving-costs/${costId}/image${query}`,
    { method: "DELETE" },
  );
}

export async function setCostCoverImage(
  session: Session,
  costId: string,
  imageUrl: string,
): Promise<{ image_url: string; image_urls: string[] }> {
  return request<{ image_url: string; image_urls: string[] }>(
    session,
    `/api/wholesale/receiving-costs/${costId}/cover-image`,
    { method: "PUT", body: { image_url: imageUrl } },
  );
}

export interface VoucherDelivery {
  movement_id: string;
  delivery_batch_id?: string | null;
  packages_count?: number;
  batch_discount?: number;
  batch_paid?: number;
  batch_payment_photos?: string[];
  voucher_line_id: string | null;
  voucher_id?: string | null;
  voucher_no?: string | null;
  voucher_date?: string | null;
  supplier_name?: string;
  stock_code: string;
  display_stock_code?: string;
  description?: string;
  location: string;
  delivered_on: string;
  delivery_address?: string;
  ordered_color_breakdown?: string;
  ordered_unit?: "pair" | "set" | "dozen";
  color_breakdown: string;
  color_override?: boolean;
  stock_source_type?:
    | "customer_linked"
    | "unassigned_fulfillment"
    | "unassigned_spot";
  source_voucher_line_id?: string | null;
  source_voucher_id?: string | null;
  source_voucher_no?: string | null;
  source_supplier_name?: string;
  unit?: "pair" | "set" | "dozen";
  selling_price?: number;
  selling_currency_code?: "MMK" | "THB" | null;
  original_selling_price?: number | null;
  selling_exchange_rate?: number | null;
  quantity_pairs: number;
  unit_conversions?: { pair: number; set: number; dozen: number };
  customer_name: string;
  note: string;
}

export interface CustomerMultiVoucherDeliveryBatchInput {
  customer_name: string;
  location: string;
  delivered_on: string;
  delivery_address?: string;
  packages_count?: number;
  note?: string;
  items: Array<{
    voucher_line_id: string;
    location?: string;
    color_breakdown: string;
    unit?: "pair" | "set" | "dozen";
    color_override?: boolean;
    use_unassigned_stock?: boolean;
  }>;
}

export interface DirectStockDeliveryLineInput {
  customer_name: string;
  voucher_line_id?: string | null;
  stock_code: string;
  location?: string;
  color_breakdown: string;
  unit?: "pair" | "set" | "dozen";
  selling_price?: number;
  selling_currency_code?: "MMK" | "THB" | null;
  original_selling_price?: number | null;
  selling_exchange_rate?: number | null;
  color_override?: boolean;
  use_unassigned_stock?: boolean;
}

export interface DirectStockDeliveryBatchInput {
  delivered_on: string;
  location?: string;
  delivery_address?: string;
  packages_count?: number;
  discount?: number;
  paid?: number;
  payment_photos?: string[];
  note?: string;
  items: DirectStockDeliveryLineInput[];
}

export interface CustomerPaymentBatchInput {
  customer_id?: string | null;
  customer_name: string;
  paid_on: string;
  currency_code?: string;
  amount?: number | null;
  original_amount?: number | null;
  exchange_rate?: number | null;
  image_url?: string | null;
  image_urls?: string[];
  note?: string;
}

export interface CustomerPaymentWire {
  payment_id: string;
  voucher_id?: string | null;
  direction?: "supplier" | "customer";
  customer_id?: string | null;
  customer_name?: string;
  paid_on: string;
  amount: number;
  currency_code?: string;
  original_amount?: number | null;
  exchange_rate?: number | null;
  image_url?: string | null;
  image_urls?: string[];
  note: string;
}

export async function listCustomerDeliveries(
  session: Session,
  customerName?: string,
): Promise<VoucherDelivery[]> {
  const qs =
    customerName && customerName.trim()
      ? `?customer_name=${encodeURIComponent(customerName.trim())}`
      : "";
  return fetchJson<VoucherDelivery[]>(
    `/api/wholesale/customers/deliveries${qs}`,
    session,
  );
}

export async function recordCustomerDeliveriesBatch(
  session: Session,
  input: CustomerMultiVoucherDeliveryBatchInput,
): Promise<VoucherDelivery[]> {
  return request<VoucherDelivery[]>(
    session,
    "/api/wholesale/customers/deliveries/batch",
    { method: "POST", body: input },
  );
}

export async function recordDirectStockDeliveries(
  session: Session,
  input: DirectStockDeliveryBatchInput,
): Promise<VoucherDelivery[]> {
  return request<VoucherDelivery[]>(
    session,
    "/api/wholesale/customers/deliveries/from-stock",
    { method: "POST", body: input },
  );
}

export async function recordCustomerDispatch(
  session: Session,
  input: DirectStockDeliveryBatchInput & { request_id: string },
): Promise<VoucherDelivery[]> {
  return request<VoucherDelivery[]>(
    session,
    "/api/wholesale/customers/deliveries/dispatch",
    { method: "POST", body: input },
  );
}

export async function deleteCustomerDelivery(
  session: Session,
  movementId: string,
): Promise<void> {
  await request<void>(
    session,
    `/api/wholesale/customers/deliveries/${encodeURIComponent(movementId)}`,
    { method: "DELETE" },
  );
}

export async function updateCustomerDeliveryBatch(
  session: Session,
  batchId: string,
  input: {
    delivered_on: string;
    delivery_address: string;
    packages_count: number;
    discount?: number;
    paid?: number;
    payment_photos?: string[];
    note: string;
  },
): Promise<VoucherDelivery[]> {
  return request<VoucherDelivery[]>(
    session,
    `/api/wholesale/customers/deliveries/batch/${encodeURIComponent(batchId)}`,
    { method: "PATCH", body: input },
  );
}

export async function uploadDeliveryBatchPhoto(
  session: Session,
  batchId: string,
  file: File,
): Promise<{ url: string; payment_photos: string[] }> {
  const formData = new FormData();
  formData.append("file", file);
  return request<{ url: string; payment_photos: string[] }>(
    session,
    `/api/wholesale/customers/deliveries/batch/${encodeURIComponent(batchId)}/photo`,
    { method: "POST", body: formData },
  );
}

export async function deleteCustomerDeliveryBatch(
  session: Session,
  batchId: string,
): Promise<void> {
  await request<void>(
    session,
    `/api/wholesale/customers/deliveries/batch/${encodeURIComponent(batchId)}`,
    { method: "DELETE" },
  );
}

export async function updateVoucherLineSellingPrice(
  session: Session,
  lineId: string,
  input: {
    selling_currency_code?: "MMK" | "THB";
    selling_price?: number | null;
    original_selling_price?: number | null;
    selling_exchange_rate?: number | null;
  },
): Promise<unknown> {
  return request<unknown>(
    session,
    `/api/wholesale/supplier-vouchers/lines/${encodeURIComponent(lineId)}/selling-price`,
    { method: "PATCH", body: input },
  );
}

export async function updateVoucherLineProductMeta(
  session: Session,
  lineId: string,
  input: {
    display_stock_code?: string;
    product_group?: string;
    inventory_groups?: string[];
  },
): Promise<unknown> {
  return request<unknown>(
    session,
    `/api/wholesale/supplier-vouchers/lines/${encodeURIComponent(lineId)}/product-meta`,
    { method: "PATCH", body: input },
  );
}

export async function listCustomerPayments(
  session: Session,
  customerName?: string,
): Promise<CustomerPaymentWire[]> {
  const qs =
    customerName && customerName.trim()
      ? `?customer_name=${encodeURIComponent(customerName.trim())}`
      : "";
  return fetchJson<CustomerPaymentWire[]>(
    `/api/wholesale/customers/payments${qs}`,
    session,
  );
}

export async function recordCustomerPayment(
  session: Session,
  input: CustomerPaymentBatchInput,
): Promise<CustomerPaymentWire> {
  return request<CustomerPaymentWire>(session, "/api/wholesale/customers/payments", {
    method: "POST",
    body: input,
  });
}

export async function deleteCustomerPayment(
  session: Session,
  paymentId: string,
): Promise<void> {
  await request<void>(session, `/api/wholesale/customers/payments/${paymentId}`, {
    method: "DELETE",
  });
}

export async function updateCustomerPayment(
  session: Session,
  paymentId: string,
  input: {
    paid_on: string;
    currency_code: string;
    amount?: number;
    original_amount?: number;
    exchange_rate?: number;
    image_url?: string | null;
    image_urls?: string[];
    note: string;
  },
): Promise<CustomerPaymentWire> {
  return request<CustomerPaymentWire>(
    session,
    `/api/wholesale/customers/payments/${encodeURIComponent(paymentId)}`,
    { method: "PATCH", body: input },
  );
}

export interface VoucherDeliveryInput {
  voucher_line_id: string;
  location: string;
  delivered_on: string;
  color_breakdown: string;
  color_override?: boolean;
  note?: string;
}

export async function listVoucherDeliveries(
  session: Session,
  voucherId: string,
): Promise<VoucherDelivery[]> {
  return fetchJson<VoucherDelivery[]>(
    `/api/wholesale/supplier-vouchers/${voucherId}/deliveries`,
    session,
  );
}

export async function recordVoucherDelivery(
  session: Session,
  voucherId: string,
  input: VoucherDeliveryInput,
): Promise<VoucherDelivery> {
  return request<VoucherDelivery>(
    session,
    `/api/wholesale/supplier-vouchers/${voucherId}/deliveries`,
    { method: "POST", body: input },
  );
}

export interface VoucherDeliveryBatchInput {
  customer_name: string;
  location: string;
  delivered_on: string;
  note?: string;
  items: Array<{
    voucher_line_id: string;
    color_breakdown: string;
    unit?: "pair" | "set" | "dozen";
    color_override?: boolean;
  }>;
}

export async function recordVoucherDeliveriesBatch(
  session: Session,
  voucherId: string,
  input: VoucherDeliveryBatchInput,
): Promise<VoucherDelivery[]> {
  return request<VoucherDelivery[]>(
    session,
    `/api/wholesale/supplier-vouchers/${voucherId}/deliveries/batch`,
    { method: "POST", body: input },
  );
}

export async function deleteVoucherDelivery(
  session: Session,
  voucherId: string,
  movementId: string,
): Promise<void> {
  await request<void>(
    session,
    `/api/wholesale/supplier-vouchers/${voucherId}/deliveries/${movementId}`,
    { method: "DELETE" },
  );
}

export interface VoucherReceivingSource {
  allocation_id: string;
  receiving_id: string;
  receiving_no: string;
  package_id: string;
  package_no: number;
  item_id: string;
  gate: string;
  received_on: string;
  supplier_name: string;
  quantity_pairs: number;
  item_total_pairs: number;
  color_breakdown: string;
  unit: "pair" | "set" | "dozen";
  unit_conversions: UnitConversions;
  is_manual: boolean;
}

export interface VoucherReceivingLineSummary {
  voucher_line_id: string;
  stock_code: string;
  display_stock_code: string;
  description: string;
  product_group: string;
  unit: "pair" | "set" | "dozen";
  unit_conversions: UnitConversions;
  ordered_pairs: number;
  ordered_color_breakdown: string;
  received_pairs: number;
  received_color_breakdown: string;
  lost_pairs: number;
  remaining_pairs: number;
  extra_pairs: number;
  gates: Array<{ gate: string; received_pairs: number; waiting_pairs: number }>;
  warehouses: Array<{ location: string; quantity_pairs: number }>;
  sources: VoucherReceivingSource[];
}

export interface VoucherReceivingGateSummary {
  gate: string;
  received_pairs: number;
  in_warehouse_pairs: number;
  waiting_pairs: number;
  warehouses: Array<{
    location: string;
    quantity_pairs: number;
    moved_on: string | null;
  }>;
}

export interface VoucherReceivingSummary {
  voucher_id: string;
  voucher_no: string;
  total_ordered_pairs: number;
  total_received_pairs: number;
  total_lost_pairs: number;
  total_remaining_pairs: number;
  total_in_warehouse_pairs: number;
  lines: VoucherReceivingLineSummary[];
  extra_items: Array<{
    stock_code: string;
    description: string;
    product_group: string;
    unit: "pair" | "set" | "dozen";
    unit_conversions: UnitConversions;
    received_pairs: number;
    received_color_breakdown: string;
    gates: Array<{ gate: string; received_pairs: number; waiting_pairs: number }>;
    warehouses: Array<{ location: string; quantity_pairs: number }>;
    sources: VoucherReceivingSource[];
  }>;
  by_gate: VoucherReceivingGateSummary[];
}

export async function fetchVoucherReceivingSummary(
  session: Session,
  voucherId: string,
): Promise<VoucherReceivingSummary> {
  return fetchJson<VoucherReceivingSummary>(
    `${SUPPLIER_VOUCHERS_URL}/${encodeURIComponent(voucherId)}/receiving-summary`,
    session,
  );
}

export async function updateVoucherReceivingGate(
  session: Session,
  voucherId: string,
  gate: string,
  versionId?: number,
): Promise<void> {
  await request(session, `/api/wholesale/supplier-vouchers/${encodeURIComponent(voucherId)}/receiving-gate`, {
    method: "PUT",
    body: { gate, version_id: versionId },
  });
}

export async function uploadVoucherPhoto(
  session: Session,
  voucherId: string,
  file: File,
): Promise<SupplierVoucherWire> {
  const formData = new FormData();
  formData.append("file", file);
  return request<SupplierVoucherWire>(
    session,
    `/api/wholesale/supplier-vouchers/${encodeURIComponent(voucherId)}/photos`,
    {
      method: "POST",
      body: formData,
    },
  );
}

export async function deleteVoucherPhoto(
  session: Session,
  voucherId: string,
  imageUrl: string,
): Promise<SupplierVoucherWire> {
  const query = `?image_url=${encodeURIComponent(imageUrl)}`;
  return request<SupplierVoucherWire>(
    session,
    `/api/wholesale/supplier-vouchers/${encodeURIComponent(voucherId)}/photos${query}`,
    {
      method: "DELETE",
    },
  );
}

export async function setVoucherCoverPhoto(
  session: Session,
  voucherId: string,
  imageUrl: string,
): Promise<SupplierVoucherWire> {
  return request<SupplierVoucherWire>(
    session,
    `/api/wholesale/supplier-vouchers/${encodeURIComponent(voucherId)}/cover-photo`,
    {
      method: "PUT",
      body: { image_url: imageUrl },
    },
  );
}
