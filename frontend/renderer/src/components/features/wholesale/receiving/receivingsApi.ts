// The Receiving screen's writes: recording a receiving, updating it, checking a package,
// replacing its staged costs, and deleting it.

import { apiBaseUrl, type Session } from "@renderer/lib/auth";
import { fetchJson } from "@renderer/lib/queryClient";
import { request } from "../shared/apiClient";
import {
  type Receiving,
  type ReceivingCost,
  type ReceivingItemAllocation,
  type ReceivingPackage,
} from "./receivings";
import { fromPairs, PAIRS_PER, type UnitConversions } from "../shared/units";

interface ReceivingItemWire {
  item_id: string;
  stock_code: string;
  description: string;
  product_group: "man" | "lady" | "child" | "other";
  color_breakdown: string;
  quantity: number;
  unit: Receiving["total_unit"];
  unit_conversions: UnitConversions;
  quantity_pairs: number;
  allocations?: ReceivingItemAllocation[];
}

interface ReceivingPackageWire {
  package_id: string;
  package_no: number;
  opened: boolean;
  received_on: string | null;
  note: string;
  items: ReceivingItemWire[];
}

interface ReceivingCostWire {
  cost_id: string;
  cost_date: string;
  stage: string;
  carrier: string;
  kind: string;
  amount: number;
  currency_code: string;
  original_amount: number | null;
  exchange_rate: number | null;
  image_url?: string | null;
  image_urls?: string[];
  note: string;
}

export interface ReceivingWire {
  receiving_id: string;
  receiving_no: string;
  shipment_id: string | null;
  stop_id: string | null;
  shipment_no: string | null;
  voucher_no: string | null;
  supplier_id?: string | null;
  supplier_name: string;
  gate: string;
  received_on: string;
  total_packages: number;
  total_quantity_pairs: number;
  total_unit: Receiving["total_unit"];
  packages: ReceivingPackageWire[];
  costs: ReceivingCostWire[];
  version_id?: number;
}

export const RECEIVINGS_URL = `${apiBaseUrl}/api/wholesale/receivings`;

function packageFromWire(wire: ReceivingPackageWire): ReceivingPackage {
  return {
    package_id: wire.package_id,
    package_no: wire.package_no,
    opened: wire.opened,
    received_on: wire.received_on ?? "",
    note: wire.note,
    items: wire.items.map((item) => ({
      item_id: item.item_id,
      stock_code: item.stock_code,
      description: item.description,
      product_group: item.product_group,
      color_breakdown: item.color_breakdown,
      quantity: item.quantity,
      quantity_pairs: item.quantity_pairs,
      unit: item.unit,
      unit_conversions: item.unit_conversions ?? PAIRS_PER,
      allocations: item.allocations ?? [],
    })),
  };
}

function receivingFromWire(wire: ReceivingWire): Receiving {
  return {
    receiving_id: wire.receiving_id,
    receiving_no: wire.receiving_no,
    shipment_id: wire.shipment_id,
    stop_id: wire.stop_id,
    shipment_no: wire.shipment_no,
    voucher_no: wire.voucher_no,
    supplier_id: wire.supplier_id ?? null,
    supplier_name: wire.supplier_name,
    gate: wire.gate,
    received_on: wire.received_on,
    total_packages: wire.total_packages,
    total_quantity_pairs: fromPairs(wire.total_quantity_pairs, wire.total_unit),
    total_unit: wire.total_unit,
    packages: wire.packages.map(packageFromWire),
    costs: wire.costs,
    version_id: wire.version_id,
  };
}

export function receivingsFromWire(wires: ReceivingWire[]): Receiving[] {
  return wires.map(receivingFromWire);
}

export interface NewReceivingInput {
  shipment_id?: string | null;
  /** The place on the route being counted; left out, the shipment's only gate. */
  stop_id?: string;
  supplier_id?: string | null;
  supplier_name?: string;
  gate: string;
  received_on: string;
  total_packages: number;
  total_quantity_pairs: number;
  total_unit: Receiving["total_unit"];
  costs?: ReceivingCost[];
}

function packageToWire(entry: ReceivingPackage): {
  opened: boolean;
  received_on: string | null;
  note: string;
  items: {
    stock_code: string;
    description: string;
    product_group: "man" | "lady" | "child" | "other";
    color_breakdown: string;
    quantity: number;
    unit: Receiving["total_unit"];
    unit_conversions: UnitConversions;
  }[];
} {
  return {
    opened: entry.opened,
    received_on: entry.received_on || null,
    note: entry.note,
    items: entry.items.map((item) => ({
      stock_code: item.stock_code,
      description: item.description,
      product_group: item.product_group,
      color_breakdown: item.color_breakdown,
      quantity: item.quantity,
      unit: item.unit,
      unit_conversions: item.unit_conversions ?? PAIRS_PER,
    })),
  };
}

function costsToWire(costs: ReceivingCost[]): {
  cost_date: string;
  stage: string;
  carrier: string;
  kind: string;
  currency_code: string;
  amount: number;
  original_amount: number | null;
  exchange_rate: number | null;
  image_url: string | null;
  image_urls: string[];
  note: string;
}[] {
  return costs.map(
    ({
      cost_date,
      stage,
      carrier,
      kind,
      currency_code,
      amount,
      original_amount,
      exchange_rate,
      image_url,
      image_urls,
      note,
    }) => ({
      cost_date,
      stage,
      carrier,
      kind,
      currency_code: currency_code ?? "MMK",
      amount,
      original_amount: original_amount ?? null,
      exchange_rate: exchange_rate ?? null,
      image_url: image_url ?? null,
      image_urls: image_urls ?? (image_url ? [image_url] : []),
      note,
    }),
  );
}

export async function ensureDailyReceiving(
  session: Session,
  input: {
    gate: string;
    received_on: string;
    total_packages?: number;
  },
): Promise<Receiving> {
  const wire = await request<ReceivingWire>(
    session,
    "/api/wholesale/receivings/daily",
    {
      method: "POST",
      body: {
        gate: input.gate,
        received_on: input.received_on,
        total_packages: input.total_packages ?? 1,
      },
    },
  );
  return receivingFromWire(wire);
}

export async function createReceiving(
  session: Session,
  input: NewReceivingInput,
): Promise<Receiving> {
  const wire = await request<ReceivingWire>(
    session,
    "/api/wholesale/receivings",
    {
      method: "POST",
      body: {
        shipment_id: input.shipment_id ?? null,
        stop_id: input.stop_id,
        supplier_id: input.supplier_id ?? null,
        supplier_name: input.supplier_name ?? "",
        gate: input.gate,
        received_on: input.received_on,
        total_packages: input.total_packages,
        total_quantity_pairs:
          input.total_quantity_pairs * PAIRS_PER[input.total_unit],
        total_unit: input.total_unit,
      },
    },
  );
  if (input.costs && input.costs.length > 0)
    await replaceReceivingCosts(session, wire.receiving_id, input.costs);
  return receivingFromWire(wire);
}

export async function updateReceiving(
  session: Session,
  receivingId: string,
  patch: Pick<
    Receiving,
    | "gate"
    | "received_on"
    | "total_packages"
    | "total_quantity_pairs"
    | "total_unit"
  > & {
    version_id?: number;
    supplier_id?: string | null;
    supplier_name?: string;
  },
): Promise<Receiving> {
  const wire = await request<ReceivingWire>(
    session,
    `/api/wholesale/receivings/${receivingId}`,
    {
      method: "PATCH",
      body: {
        ...patch,
        total_quantity_pairs:
          patch.total_quantity_pairs * PAIRS_PER[patch.total_unit],
      },
    },
  );
  return receivingFromWire(wire);
}

export async function updateReceivingPackage(
  session: Session,
  receivingId: string,
  entry: ReceivingPackage,
): Promise<Receiving> {
  const wire = await request<ReceivingWire>(
    session,
    `/api/wholesale/receivings/${receivingId}/packages/${entry.package_id}`,
    { method: "PATCH", body: packageToWire(entry) },
  );
  return receivingFromWire(wire);
}

export async function deleteReceivingPackage(
  session: Session,
  receivingId: string,
  packageId: string,
): Promise<Receiving> {
  const wire = await request<ReceivingWire>(
    session,
    `/api/wholesale/receivings/${receivingId}/packages/${packageId}`,
    { method: "DELETE" },
  );
  return receivingFromWire(wire);
}

export async function updateReceivingPackagesBatch(
  session: Session,
  receivingId: string,
  entries: ReceivingPackage[],
  versionId?: number,
): Promise<Receiving> {
  const wire = await request<ReceivingWire>(
    session,
    `/api/wholesale/receivings/${receivingId}/packages/batch`,
    {
      method: "PUT",
      body: {
        version_id: versionId,
        packages: entries.map((entry) => ({
          package_id: entry.package_id,
          ...packageToWire(entry),
        })),
      },
    },
  );
  return receivingFromWire(wire);
}

export async function replaceReceivingCosts(
  session: Session,
  receivingId: string,
  costs: ReceivingCost[],
): Promise<Receiving> {
  const wire = await request<ReceivingWire>(
    session,
    `/api/wholesale/receivings/${receivingId}/costs`,
    { method: "PUT", body: costsToWire(costs) },
  );
  return receivingFromWire(wire);
}

export async function deleteReceiving(
  session: Session,
  receivingId: string,
): Promise<void> {
  await request<void>(session, `/api/wholesale/receivings/${receivingId}`, {
    method: "DELETE",
  });
}

export interface ReceivingGateSummary {
  gate: string;
  receiving_count: number;
  package_count: number;
  opened_package_count: number;
  total_pairs: number;
  waiting_pairs: number;
  last_received_on: string | null;
}

export interface ReceivingGatesSummaryResponse {
  all_gates: {
    gate_count: number;
    receiving_count: number;
    package_count: number;
    opened_package_count: number;
    total_pairs: number;
    waiting_pairs: number;
  };
  gates: ReceivingGateSummary[];
}

export interface ReceivingProductMatchedVoucher {
  voucher_id: string;
  voucher_no: string;
  supplier_name: string;
  quantity_pairs: number;
  is_manual: boolean;
}

export interface ReceivingProductSource {
  receiving_id: string;
  receiving_no: string;
  package_id: string;
  package_no: number;
  item_id: string;
  gate: string;
  received_on: string;
  supplier_name: string;
  voucher_no: string | null;
  quantity_pairs: number;
  color_breakdown: string;
  unit: Receiving["total_unit"];
  unit_conversions: UnitConversions;
  allocations: ReceivingItemAllocation[];
  unmatched_pairs: number;
}

export interface ReceivingProductListRow {
  stock_code: string;
  description: string;
  product_group: string;
  inventory_groups: string[];
  unit: Receiving["total_unit"];
  unit_conversions: UnitConversions;
  total_received_pairs: number;
  color_breakdown: string;
  matched_vouchers: ReceivingProductMatchedVoucher[];
  unmatched_pairs: number;
  in_warehouse_pairs: number;
  waiting_at_gate_pairs: number;
  warehouses: Array<{ location: string; quantity_pairs: number }>;
  gates: string[];
  sources: ReceivingProductSource[];
}

export interface PendingNeedProduct {
  stock_code: string;
  display_stock_code: string;
  description: string;
  product_group: string;
  unit: Receiving["total_unit"];
  unit_conversions: UnitConversions;
  ordered_pairs: number;
  received_pairs: number;
  remaining_pairs: number;
  gate_remaining_pairs: number;
  remaining_colors?: Record<string, number>;
}

export interface ReceivingPendingNeeds {
  product_count: number;
  total_remaining_pairs: number;
  gate_product_count: number;
  gate_total_remaining_pairs: number;
  products: PendingNeedProduct[];
}

export async function fetchReceivingPendingNeeds(
  session: Session,
  gate?: string | null,
): Promise<ReceivingPendingNeeds> {
  const qs = new URLSearchParams();
  if (gate) qs.set("gate", gate);
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return fetchJson<ReceivingPendingNeeds>(
    `${RECEIVINGS_URL}/pending-needs${suffix}`,
    session,
  );
}

export async function fetchReceivingGatesSummary(
  session: Session,
): Promise<ReceivingGatesSummaryResponse> {
  return fetchJson<ReceivingGatesSummaryResponse>(
    `${RECEIVINGS_URL}/gates-summary`,
    session,
  );
}

export async function fetchReceivingProductList(
  session: Session,
  params: {
    gate?: string | null;
    date_from?: string | null;
    date_to?: string | null;
    search?: string;
  },
): Promise<ReceivingProductListRow[]> {
  const qs = new URLSearchParams();
  if (params.gate) qs.set("gate", params.gate);
  if (params.date_from) qs.set("date_from", params.date_from);
  if (params.date_to) qs.set("date_to", params.date_to);
  if (params.search?.trim()) qs.set("search", params.search.trim());
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return fetchJson<ReceivingProductListRow[]>(
    `${RECEIVINGS_URL}/product-list${suffix}`,
    session,
  );
}

export async function reassignReceivingItemVoucher(
  session: Session,
  itemId: string,
  voucherId: string | null,
  quantityPairs?: number | null,
): Promise<{ ok: boolean; receiving_item_id: string; voucher_id: string | null }> {
  return request<{ ok: boolean; receiving_item_id: string; voucher_id: string | null }>(
    session,
    `/api/wholesale/receivings/items/${encodeURIComponent(itemId)}/allocation`,
    {
      method: "PUT",
      body: {
        voucher_id: voucherId,
        ...(quantityPairs !== undefined && quantityPairs !== null
          ? { quantity_pairs: quantityPairs }
          : {}),
      },
    },
  );
}

export async function correctReceivingAllocation(
  session: Session, itemId: string, sourceAllocationId: string | null,
  targetVoucherId: string, colors: Record<string, number>, reason: string,
): Promise<void> {
  await request(session, `/api/wholesale/receivings/items/${encodeURIComponent(itemId)}/allocation-corrections`, {
    method: "POST", body: { source_allocation_id: sourceAllocationId, target_voucher_id: targetVoucherId, colors, reason },
  });
}
