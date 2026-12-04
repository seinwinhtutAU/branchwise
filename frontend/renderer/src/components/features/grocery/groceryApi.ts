import { apiBaseUrl, type Session } from "@renderer/lib/auth";
import { invalidateOfflineReadPrefix } from "@renderer/lib/offlineReadCache";

export function invalidateGroceryOfflineCaches(): void {
  void invalidateOfflineReadPrefix("/api/grocery/");
}

export function getGroceryApiBaseUrl(): string {
  return apiBaseUrl.replace(/\/+$/, "");
}

export function createGroceryIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `gk-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function getSubmissionIdempotencyKey(
  cacheRef: { current: { signature: string; key: string } | null },
  payload: unknown,
): string {
  const signature = JSON.stringify(payload);
  if (cacheRef.current && cacheRef.current.signature === signature) {
    return cacheRef.current.key;
  }
  const key = createGroceryIdempotencyKey();
  cacheRef.current = { signature, key };
  return key;
}

export function getGroceryAuthHeaders(
  session: Session | null | undefined,
  includeJsonContentType = false,
  idempotencyKey?: string | null,
): Record<string, string> {
  const headers: Record<string, string> = {};
  if (includeJsonContentType) {
    headers["Content-Type"] = "application/json";
  }
  if (session?.access_token) {
    headers["Authorization"] = `Bearer ${session.access_token}`;
  }
  if (idempotencyKey && idempotencyKey.trim()) {
    headers["Idempotency-Key"] = idempotencyKey.trim();
  }
  return headers;
}

/** Fetch a whole order before editing; history lists can contain only some of its rows. */
export async function fetchCompletePurchaseOrder<T>(
  session: Session | null | undefined,
  branchId: string,
  orderNo: string,
  orderId?: number | null,
): Promise<T[]> {
  const params = new URLSearchParams({ branch_id: branchId });
  if (!orderId) params.set("order_no", orderNo);
  const suffix = orderId ? `/${orderId}` : "";
  const response = await fetch(`${getGroceryApiBaseUrl()}/api/grocery/purchase-order${suffix}?${params}`, {
    headers: getGroceryAuthHeaders(session),
  });
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(extractGroceryErrorMessage(error, "Could not load the complete Stock In order."));
  }
  const rows: unknown = await response.json();
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error("This Stock In order no longer exists. Refresh history to see the latest records.");
  }
  const orderIds = new Set(rows.map((row) => (row as { order_id?: number | null }).order_id));
  if (orderId && rows.some((row) => (row as { order_id?: number; order_version?: number }).order_id !== orderId || !Number.isInteger((row as { order_version?: number }).order_version) || (row as { order_version: number }).order_version < 1)) {
    throw new Error("The order version could not be verified. Refresh and try again.");
  }
  if (rows.length > 1 && (orderIds.size !== 1 || orderIds.has(null) || orderIds.has(undefined))) {
    throw new Error("This multi-product order is temporarily read-only until its order identity is verified.");
  }
  return rows as T[];
}

export async function fetchCompleteSaleOrder<T>(
  session: Session | null | undefined,
  branchId: string,
  orderNo: string,
  orderId?: number | null,
): Promise<T[]> {
  const params = new URLSearchParams({ branch_id: branchId });
  if (!orderId) params.set("order_no", orderNo);
  const suffix = orderId ? `/${orderId}` : "";
  const response = await fetch(`${getGroceryApiBaseUrl()}/api/grocery/sale-order${suffix}?${params}`, {
    headers: getGroceryAuthHeaders(session),
  });
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(extractGroceryErrorMessage(error, "Could not load the complete sale order."));
  }
  const rows: unknown = await response.json();
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error("This sale order no longer exists. Refresh history to see the latest records.");
  }
  const orderIds = new Set(rows.map((row) => (row as { order_id?: number | null }).order_id));
  if (orderId && rows.some((row) => (row as { order_id?: number; order_version?: number }).order_id !== orderId || !Number.isInteger((row as { order_version?: number }).order_version) || (row as { order_version: number }).order_version < 1)) {
    throw new Error("The order version could not be verified. Refresh and try again.");
  }
  if (rows.length > 1 && (orderIds.size !== 1 || orderIds.has(null) || orderIds.has(undefined))) {
    throw new Error("This multi-product order is temporarily read-only until its order identity is verified.");
  }
  return rows as T[];
}

export function extractGroceryErrorMessage(
  errBody: unknown,
  fallback = "Request failed",
): string {
  if (!errBody || typeof errBody !== "object") return fallback;
  const body = errBody as { detail?: unknown; message?: unknown };
  if (typeof body.detail === "string" && body.detail.trim()) {
    return body.detail;
  }
  if (Array.isArray(body.detail) && body.detail.length > 0) {
    const first = body.detail[0] as { msg?: unknown; loc?: unknown };
    if (typeof first?.msg === "string" && first.msg.trim()) {
      return first.msg;
    }
  }
  if (body.detail && typeof body.detail === "object") {
    const detailObj = body.detail as { message?: unknown };
    if (typeof detailObj.message === "string" && detailObj.message.trim()) {
      return detailObj.message;
    }
  }
  if (typeof body.message === "string" && body.message.trim()) {
    return body.message;
  }
  return fallback;
}

export interface GroceryFetchOptions extends RequestInit {
  skipCacheInvalidation?: boolean;
}

export async function groceryFetchJson<T>(
  path: string,
  session: Session | null | undefined,
  init: GroceryFetchOptions = {},
): Promise<T> {
  const { skipCacheInvalidation = false, ...fetchInit } = init;
  const url = path.startsWith("http")
    ? path
    : `${getGroceryApiBaseUrl()}${path.startsWith("/") ? path : `/${path}`}`;
  const isFormData = typeof FormData !== "undefined" && fetchInit.body instanceof FormData;
  const mergedHeaders: Record<string, string> = {
    ...getGroceryAuthHeaders(session, !isFormData && Boolean(fetchInit.body)),
    ...(fetchInit.headers as Record<string, string> | undefined),
  };

  const res = await fetch(url, {
    ...fetchInit,
    headers: mergedHeaders,
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(extractGroceryErrorMessage(errBody, `Request failed (${res.status})`));
  }

  const method = (fetchInit.method || "GET").toUpperCase();
  if (!skipCacheInvalidation && method !== "GET" && method !== "HEAD") {
    invalidateGroceryOfflineCaches();
  }

  if (res.status === 204) {
    return undefined as T;
  }
  const rawBody = await res.text();
  return (rawBody.trim() ? JSON.parse(rawBody) : undefined) as T;
}
