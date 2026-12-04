// The Master Data screen's writes: wholesale products, suppliers, customers, and the
// small "just a name" entities (cargo companies, carriers, destinations, receiving gates).

import { apiBaseUrl, type Session } from "@renderer/lib/auth";
import { fetchJson } from "@renderer/lib/queryClient";
import { request } from "../shared/apiClient";
import { type Product, uniqueStockCodes } from "../shared/products";
import { type Unit, type UnitConversions } from "../shared/units";

export interface WholesaleProductWire {
  product_id: string;
  stock_code: string;
  description: string;
  product_group: Product["product_group"];
  default_unit: Unit;
  default_unit_conversions: UnitConversions;
  default_selling_price: number;
  default_buying_price: number;
  product_groups?: string[];
  stock_aliases?: string[];
  identity_id?: string | null;
  is_identity_main?: boolean;
  canonical_stock_code?: string;
  linked_products?: { product_id: string; stock_code: string; stock_aliases?: string[] }[];
  recognized_stock_codes?: string[];
  image_url?: string | null;
  image_urls?: string[];
  active: boolean;
  version_id?: number;
}

export interface WholesaleCustomerWire {
  customer_id: string;
  name: string;
  phone: string;
  address: string;
  active: boolean;
}

export interface WholesaleSupplierWire {
  supplier_id: string;
  name: string;
  phone: string;
  address: string;
  active: boolean;
}

export interface WholesaleNamedEntityWire {
  name: string;
  active: boolean;
  is_route_place?: boolean;
  is_receiving_gate?: boolean;
  is_warehouse?: boolean;
  version_id?: number;
  created_at?: string;
  updated_at?: string;
  [key: string]: unknown;
}

export interface WholesaleColorWire {
  color_id: string;
  name: string;
  canonical_name: string;
  is_preset: boolean;
  active: boolean;
  version_id?: number;
  created_at?: string;
  updated_at?: string;
}

export interface WholesaleProductDeleteImpact {
  product_id: string;
  stock_code: string;
  can_delete: boolean;
  reason: string;
  counts: Record<string, number>;
}

export interface WholesaleSupplierDeleteImpact {
  supplier_id: string;
  name: string;
  has_records: boolean;
  total_records: number;
  counts: Record<string, number>;
}

export interface WholesaleCustomerDeleteImpact {
  customer_id: string;
  name: string;
  has_records: boolean;
  total_records: number;
  counts: Record<string, number>;
}

export interface WholesaleMergePreview {
  source_product_id: string;
  target_product_id: string;
  source_stock_code: string;
  target_stock_code: string;
  can_merge: boolean;
  can_link: boolean;
  recommended_action: "merge" | "link" | "blocked";
  source_history: Record<string, number>;
  target_history: Record<string, number>;
  resulting_aliases: string[];
  resulting_groups: string[];
  conflicts: { type: string; id: string; reference: string }[];
  blockers: string[];
}

export const WHOLESALE_PRODUCTS_URL = `${apiBaseUrl}/api/wholesale/products`;
export const SUPPLIERS_URL = `${apiBaseUrl}/api/wholesale/suppliers`;
export const CUSTOMERS_URL = `${apiBaseUrl}/api/wholesale/customers`;
export const CARRIERS_URL = `${apiBaseUrl}/api/wholesale/carriers`;
export const FEE_TYPES_URL = `${apiBaseUrl}/api/wholesale/fee-types`;
export const PRODUCT_GROUPS_URL = `${apiBaseUrl}/api/wholesale/product-groups`;
export const COLORS_URL = `${apiBaseUrl}/api/wholesale/colors`;

export const PLACES_URL = `${apiBaseUrl}/api/wholesale/places`;

/**
 * Returns a fully qualified image URL if the given URL is relative,
 * or returns it as-is if it's already an absolute URL (e.g. https://... or data:...)
 */
export function getProductImageUrl(url?: string | null): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  if (
    trimmed.startsWith("http://") ||
    trimmed.startsWith("https://") ||
    trimmed.startsWith("data:") ||
    trimmed.startsWith("blob:")
  ) {
    return trimmed;
  }
  return `${apiBaseUrl}${trimmed.startsWith("/") ? "" : "/"}${trimmed}`;
}

export function productsFromWire(wires: WholesaleProductWire[]): Product[] {
  return wires
    .filter((wire) => wire.active)
    .map(
      ({
        product_id,
        stock_code,
        canonical_stock_code,
        description,
        product_group,
        default_unit,
        default_unit_conversions,
        default_selling_price,
        default_buying_price,
        product_groups,
        stock_aliases,
        recognized_stock_codes,
        image_url,
        image_urls,
        version_id,
      }) => {
        const primaryCode = stock_code.trim().toUpperCase();
        const directAliases = uniqueStockCodes(stock_aliases ?? []).filter(
          (code) => code !== primaryCode,
        );
        return {
          product_id,
          stock_code,
          canonical_stock_code: canonical_stock_code ?? stock_code,
          description,
          product_group,
          default_unit,
          default_unit_conversions,
          default_selling_price,
          default_buying_price,
          product_groups: product_groups ?? [product_group],
          stock_aliases: directAliases,
          recognized_stock_codes: uniqueStockCodes([
            primaryCode,
            ...directAliases,
            ...(recognized_stock_codes ?? []),
          ]),
          image_url,
          image_urls: image_urls ?? (image_url ? [image_url] : []),
          version_id,
        };
      },
    );
}

export interface NewWholesaleProductInput {
  stock_code: string;
  description: string;
  product_group: Product["product_group"];
  default_unit?: Unit;
  default_unit_conversions?: UnitConversions;
  default_selling_price?: number;
  default_buying_price?: number;
  product_groups?: string[];
  stock_aliases?: string[];
  image_url?: string | null;
}

export interface WholesaleMergeOrLinkOverrides {
  merge_metadata?: boolean;
  description?: string;
  product_groups?: string[];
  default_selling_price?: number;
  default_buying_price?: number;
}

export async function createWholesaleProduct(
  session: Session,
  input: NewWholesaleProductInput,
): Promise<WholesaleProductWire> {
  return request<WholesaleProductWire>(session, "/api/wholesale/products", {
    method: "POST",
    body: input,
  });
}

export async function updateWholesaleProduct(
  session: Session,
  id: string,
  patch: Partial<NewWholesaleProductInput> & { active?: boolean; expected_version?: number },
): Promise<WholesaleProductWire> {
  return request<WholesaleProductWire>(
    session,
    `/api/wholesale/products/${encodeURIComponent(id)}`,
    { method: "PATCH", body: patch },
  );
}

export async function getWholesaleProductDeleteImpact(
  session: Session,
  id: string,
): Promise<WholesaleProductDeleteImpact> {
  return fetchJson<WholesaleProductDeleteImpact>(
    `${apiBaseUrl}/api/wholesale/products/${encodeURIComponent(id)}/delete-impact`,
    session,
  );
}

export async function deleteWholesaleProduct(
  session: Session,
  id: string,
  cascade = false,
): Promise<void> {
  return request<void>(
    session,
    `/api/wholesale/products/${encodeURIComponent(id)}${cascade ? "?cascade=true" : ""}`,
    { method: "DELETE" },
  );
}

export async function previewMergeWholesaleProduct(
  session: Session,
  sourceId: string,
  targetId: string,
): Promise<WholesaleMergePreview> {
  return request<WholesaleMergePreview>(
    session,
    `/api/wholesale/products/${encodeURIComponent(sourceId)}/merge-preview`,
    { method: "POST", body: { target_product_id: targetId }, skipInvalidate: true },
  );
}

export async function mergeWholesaleProduct(
  session: Session,
  sourceId: string,
  targetId: string,
  overrides?: Omit<WholesaleMergeOrLinkOverrides, "merge_metadata">,
): Promise<WholesaleProductWire> {
  return request<WholesaleProductWire>(
    session,
    `/api/wholesale/products/${encodeURIComponent(sourceId)}/merge`,
    { method: "POST", body: { target_product_id: targetId, ...overrides } },
  );
}

export async function linkWholesaleProduct(
  session: Session,
  sourceId: string,
  targetId: string,
  overrides?: WholesaleMergeOrLinkOverrides,
): Promise<WholesaleProductWire> {
  return request<WholesaleProductWire>(
    session,
    `/api/wholesale/products/${encodeURIComponent(sourceId)}/link`,
    { method: "POST", body: { target_product_id: targetId, ...overrides } },
  );
}

export async function unlinkWholesaleProduct(
  session: Session,
  canonicalId: string,
  memberProductId: string,
): Promise<WholesaleProductWire> {
  return request<WholesaleProductWire>(
    session,
    `/api/wholesale/products/${encodeURIComponent(canonicalId)}/unlink`,
    { method: "POST", body: { member_product_id: memberProductId } },
  );
}

export async function setCanonicalWholesaleProduct(
  session: Session,
  currentId: string,
  canonicalProductId: string,
): Promise<WholesaleProductWire> {
  return request<WholesaleProductWire>(
    session,
    `/api/wholesale/products/${encodeURIComponent(currentId)}/canonical`,
    { method: "PUT", body: { canonical_product_id: canonicalProductId } },
  );
}

export async function uploadWholesaleProductImage(
  session: Session,
  id: string,
  file: File,
): Promise<WholesaleProductWire> {
  const formData = new FormData();
  formData.append("file", file);
  return request<WholesaleProductWire>(
    session,
    `/api/wholesale/products/${encodeURIComponent(id)}/image`,
    {
      method: "POST",
      body: formData,
    },
  );
}

export async function deleteWholesaleProductImage(
  session: Session,
  id: string,
  imageUrl?: string,
): Promise<WholesaleProductWire> {
  const query = imageUrl ? `?image_url=${encodeURIComponent(imageUrl)}` : "";
  return request<WholesaleProductWire>(
    session,
    `/api/wholesale/products/${encodeURIComponent(id)}/image${query}`,
    {
      method: "DELETE",
    },
  );
}

export async function setWholesaleProductCoverImage(
  session: Session,
  id: string,
  imageUrl: string,
): Promise<WholesaleProductWire> {
  return request<WholesaleProductWire>(
    session,
    `/api/wholesale/products/${encodeURIComponent(id)}/cover-image`,
    {
      method: "PUT",
      body: { image_url: imageUrl },
    },
  );
}

export async function uploadReceiptImage(
  session: Session,
  file: File,
): Promise<{ image_url: string }> {
  const formData = new FormData();
  formData.append("file", file);
  return request<{ image_url: string }>(
    session,
    `/api/wholesale/images/receipts`,
    {
      method: "POST",
      body: formData,
    },
  );
}

export async function uploadPaymentImage(
  session: Session,
  paymentId: string,
  file: File,
): Promise<{ image_url: string | null; image_urls: string[] }> {
  const formData = new FormData();
  formData.append("file", file);
  return request<{ image_url: string | null; image_urls: string[] }>(
    session,
    `/api/wholesale/payments/${paymentId}/image`,
    {
      method: "POST",
      body: formData,
    },
  );
}

export async function deletePaymentImage(
  session: Session,
  paymentId: string,
  imageUrl?: string,
): Promise<{ image_url: string | null; image_urls: string[] }> {
  const query = imageUrl ? `?image_url=${encodeURIComponent(imageUrl)}` : "";
  return request<{ image_url: string | null; image_urls: string[] }>(
    session,
    `/api/wholesale/payments/${paymentId}/image${query}`,
    {
      method: "DELETE",
    },
  );
}

export async function uploadCostImage(
  session: Session,
  costId: string,
  file: File,
): Promise<{ image_url: string | null; image_urls: string[] }> {
  const formData = new FormData();
  formData.append("file", file);
  return request<{ image_url: string | null; image_urls: string[] }>(
    session,
    `/api/wholesale/receiving-costs/${costId}/image`,
    {
      method: "POST",
      body: formData,
    },
  );
}

export async function deleteCostImage(
  session: Session,
  costId: string,
  imageUrl?: string,
): Promise<{ image_url: string | null; image_urls: string[] }> {
  const query = imageUrl ? `?image_url=${encodeURIComponent(imageUrl)}` : "";
  return request<{ image_url: string | null; image_urls: string[] }>(
    session,
    `/api/wholesale/receiving-costs/${costId}/image${query}`,
    {
      method: "DELETE",
    },
  );
}

export async function setWholesalePaymentCoverImage(
  session: Session,
  paymentId: string,
  imageUrl: string,
): Promise<{ image_url: string | null; image_urls: string[] }> {
  return request<{ image_url: string | null; image_urls: string[] }>(
    session,
    `/api/wholesale/payments/${paymentId}/cover-image`,
    { method: "PUT", body: { image_url: imageUrl } },
  );
}

export async function setWholesaleCostCoverImage(
  session: Session,
  costId: string,
  imageUrl: string,
): Promise<{ image_url: string | null; image_urls: string[] }> {
  return request<{ image_url: string | null; image_urls: string[] }>(
    session,
    `/api/wholesale/receiving-costs/${costId}/cover-image`,
    { method: "PUT", body: { image_url: imageUrl } },
  );
}

interface NewWholesaleSupplierInput {
  name: string;
  phone: string;
  address: string;
}
interface NewWholesaleCustomerInput {
  name: string;
  phone: string;
  address: string;
}
interface NewWholesaleNamedEntityInput {
  name: string;
  /** Places only: explicit roles (can combine any subset). */
  is_route_place?: boolean;
  is_receiving_gate?: boolean;
  is_warehouse?: boolean;
}

export async function createWholesaleSupplier(
  session: Session,
  input: NewWholesaleSupplierInput,
): Promise<WholesaleSupplierWire> {
  return request<WholesaleSupplierWire>(session, "/api/wholesale/suppliers", {
    method: "POST",
    body: input,
  });
}
export async function updateWholesaleSupplier(
  session: Session,
  id: string,
  patch: Partial<NewWholesaleSupplierInput> & { active?: boolean },
): Promise<WholesaleSupplierWire> {
  return request<WholesaleSupplierWire>(
    session,
    `/api/wholesale/suppliers/${id}`,
    { method: "PATCH", body: patch },
  );
}
export async function getWholesaleSupplierDeleteImpact(
  session: Session,
  id: string,
): Promise<WholesaleSupplierDeleteImpact> {
  return fetchJson<WholesaleSupplierDeleteImpact>(
    `${SUPPLIERS_URL}/${encodeURIComponent(id)}/delete-impact`,
    session,
  );
}
export async function deleteWholesaleSupplier(
  session: Session,
  id: string,
  cascade = false,
): Promise<void> {
  return request<void>(
    session,
    `/api/wholesale/suppliers/${encodeURIComponent(id)}${cascade ? "?cascade=true" : ""}`,
    { method: "DELETE" },
  );
}
export async function createWholesaleCustomer(
  session: Session,
  input: NewWholesaleCustomerInput,
): Promise<WholesaleCustomerWire> {
  return request<WholesaleCustomerWire>(session, "/api/wholesale/customers", {
    method: "POST",
    body: input,
  });
}
export async function updateWholesaleCustomer(
  session: Session,
  id: string,
  patch: Partial<NewWholesaleCustomerInput> & { active?: boolean },
): Promise<WholesaleCustomerWire> {
  return request<WholesaleCustomerWire>(
    session,
    `/api/wholesale/customers/${id}`,
    { method: "PATCH", body: patch },
  );
}
export async function getWholesaleCustomerDeleteImpact(
  session: Session,
  id: string,
): Promise<WholesaleCustomerDeleteImpact> {
  return fetchJson<WholesaleCustomerDeleteImpact>(
    `${CUSTOMERS_URL}/${encodeURIComponent(id)}/delete-impact`,
    session,
  );
}
export async function deleteWholesaleCustomer(
  session: Session,
  id: string,
  cascade = false,
): Promise<void> {
  return request<void>(
    session,
    `/api/wholesale/customers/${encodeURIComponent(id)}${cascade ? "?cascade=true" : ""}`,
    { method: "DELETE" },
  );
}
export async function createWholesaleNamedEntity(
  session: Session,
  path: string,
  input: NewWholesaleNamedEntityInput,
): Promise<WholesaleNamedEntityWire> {
  return request<WholesaleNamedEntityWire>(session, `/api/wholesale/${path}`, {
    method: "POST",
    body: input,
  });
}
export async function updateWholesaleNamedEntity(
  session: Session,
  path: string,
  id: string,
  patch: Partial<NewWholesaleNamedEntityInput> & { active?: boolean; expected_version?: number },
): Promise<WholesaleNamedEntityWire> {
  return request<WholesaleNamedEntityWire>(
    session,
    `/api/wholesale/${path}/${encodeURIComponent(id)}`,
    { method: "PATCH", body: patch },
  );
}

export async function deleteWholesaleNamedEntity(
  session: Session,
  path: string,
  id: string,
): Promise<void> {
  return request<void>(
    session,
    `/api/wholesale/${path}/${encodeURIComponent(id)}`,
    { method: "DELETE" },
  );
}

export async function mergeWholesaleProductGroup(
  session: Session,
  sourceId: string,
  targetGroupId: string,
): Promise<WholesaleNamedEntityWire> {
  return request<WholesaleNamedEntityWire>(
    session,
    `/api/wholesale/product-groups/${encodeURIComponent(sourceId)}/merge`,
    { method: "POST", body: { target_group_id: targetGroupId } },
  );
}

export async function createWholesaleColor(
  session: Session,
  input: { name: string; canonical_name?: string; active?: boolean },
): Promise<WholesaleColorWire> {
  return request<WholesaleColorWire>(session, "/api/wholesale/colors", {
    method: "POST",
    body: input,
  });
}

export async function updateWholesaleColor(
  session: Session,
  id: string,
  patch: { name?: string; canonical_name?: string; active?: boolean; expected_version?: number },
): Promise<WholesaleColorWire> {
  return request<WholesaleColorWire>(
    session,
    `/api/wholesale/colors/${encodeURIComponent(id)}`,
    { method: "PATCH", body: patch },
  );
}

export async function deleteWholesaleColor(
  session: Session,
  id: string,
): Promise<void> {
  return request<void>(
    session,
    `/api/wholesale/colors/${encodeURIComponent(id)}`,
    { method: "DELETE" },
  );
}

export interface RecentPlaceRoles {
  gates: string[];
  warehouses: string[];
}

export async function fetchRecentPlaceRoles(
  session: Session,
): Promise<RecentPlaceRoles> {
  return fetchJson<RecentPlaceRoles>("/api/wholesale/places/recent", session);
}
