import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  extractGroceryErrorMessage,
  fetchCompletePurchaseOrder,
  getGroceryAuthHeaders,
  getSubmissionIdempotencyKey,
  groceryFetchJson,
} from "./groceryApi";
import * as offlineCache from "@renderer/lib/offlineReadCache";

describe("fetchCompletePurchaseOrder", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("requests the order for the selected branch and order", async () => {
    const rows = [{ id: 1 }];
    const mock = vi.fn().mockResolvedValue({ ok: true, json: async () => rows });
    vi.stubGlobal("fetch", mock);
    await expect(fetchCompletePurchaseOrder(null, "branch A", "P/1")).resolves.toEqual(rows);
    const url = new URL(mock.mock.calls[0][0]);
    expect(url.searchParams.get("branch_id")).toBe("branch A");
    expect(url.pathname).toBe("/api/grocery/purchase-order");
    expect(url.searchParams.get("order_no")).toBe("P/1");
    expect(url.searchParams.has("limit")).toBe(false);
  });

  it("refuses missing and multi-product orders until identity is verified", async () => {
    const mock = vi.fn().mockResolvedValueOnce({ ok: true, json: async () => [] })
      .mockResolvedValueOnce({ ok: true, json: async () => Array.from({ length: 2001 }, () => ({})) });
    vi.stubGlobal("fetch", mock);
    await expect(fetchCompletePurchaseOrder(null, "branch", "missing")).rejects.toThrow("no longer exists");
    await expect(fetchCompletePurchaseOrder(null, "branch", "large")).rejects.toThrow("temporarily read-only");
  });

  it("loads all lines by stable identity for a verified multi-product order", async () => {
    const rows = [{ id: 1, order_id: 42, order_version: 1 }, { id: 2, order_id: 42, order_version: 1 }];
    const mock = vi.fn().mockResolvedValue({ ok: true, json: async () => rows });
    vi.stubGlobal("fetch", mock);
    await expect(fetchCompletePurchaseOrder(null, "branch", "P-1", 42)).resolves.toEqual(rows);
    const url = new URL(mock.mock.calls[0][0]);
    expect(url.pathname).toBe("/api/grocery/purchase-order/42");
    expect(url.searchParams.get("branch_id")).toBe("branch");
  });
});

describe("extractGroceryErrorMessage", () => {
  it("extracts string detail", () => {
    expect(extractGroceryErrorMessage({ detail: "Product already exists" }, "Fallback")).toBe(
      "Product already exists",
    );
  });

  it("extracts structured detail.message (400/409)", () => {
    expect(
      extractGroceryErrorMessage(
        {
          detail: {
            code: "DUPLICATE_PRODUCT_NAME",
            message: "Product 'Noodle' already exists.",
          },
        },
        "Fallback",
      ),
    ).toBe("Product 'Noodle' already exists.");
  });

  it("extracts FastAPI 422 validation error list", () => {
    expect(
      extractGroceryErrorMessage(
        {
          detail: [{ loc: ["body", "units_per_box"], msg: "Input should be greater than 0" }],
        },
        "Fallback",
      ),
    ).toBe("Input should be greater than 0");
  });

  it("returns fallback when payload is empty or malformed", () => {
    expect(extractGroceryErrorMessage(null, "Default error")).toBe("Default error");
    expect(extractGroceryErrorMessage({}, "Default error")).toBe("Default error");
    expect(extractGroceryErrorMessage({ detail: "   " }, "Default error")).toBe("Default error");
  });
});

describe("groceryFetchJson", () => {
  let invalidateSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    invalidateSpy = vi.spyOn(offlineCache, "invalidateOfflineReadPrefix");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("invalidates offline cache on mutations and preserves it on GET or skipCacheInvalidation", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ id: 1, name: "Item" }),
    }));
    vi.stubGlobal("fetch", fetchMock);

    await groceryFetchJson("/api/grocery/meta", null, { method: "GET" });
    expect(invalidateSpy).not.toHaveBeenCalled();

    await groceryFetchJson("/api/grocery/products", null, {
      method: "POST",
      body: JSON.stringify({ name: "Item" }),
      skipCacheInvalidation: true,
    });
    expect(invalidateSpy).not.toHaveBeenCalled();

    await groceryFetchJson("/api/grocery/products", null, {
      method: "POST",
      body: JSON.stringify({ name: "Item" }),
    });
    expect(invalidateSpy).toHaveBeenCalledWith("/api/grocery/");
  });

  it("handles 204 No Content and empty/whitespace response bodies cleanly without throwing", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 204,
        text: async () => "",
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => "   \n",
      });
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      groceryFetchJson("/api/grocery/payment-methods/2", null, { method: "DELETE" }),
    ).resolves.toBeUndefined();
    await expect(
      groceryFetchJson("/api/grocery/products/1/restore", null, { method: "POST" }),
    ).resolves.toBeUndefined();
  });

  it("surfaces structured backend error messages instead of generic status text", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({
        detail: {
          code: "PRODUCT_IN_USE",
          message: "Cannot permanently delete product 'Rice' because sales records exist.",
        },
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      groceryFetchJson("/api/grocery/products/1?force=true", null, { method: "DELETE" }),
    ).rejects.toThrow("Cannot permanently delete product 'Rice' because sales records exist.");
  });
});

describe("grocery idempotency key helpers", () => {
  it("reuses the same key for identical payloads, rotates on payload change or reset, and attaches header", () => {
    const ref: { current: { signature: string; key: string } | null } = { current: null };
    const payloadA = { branch_id: "b1", items: [{ product_id: 1, pieces_sold: 2 }] };
    const payloadB = { branch_id: "b1", items: [{ product_id: 1, pieces_sold: 3 }] };

    const k1 = getSubmissionIdempotencyKey(ref, payloadA);
    const k2 = getSubmissionIdempotencyKey(ref, payloadA);
    expect(k2).toBe(k1);

    const k3 = getSubmissionIdempotencyKey(ref, payloadB);
    expect(k3).not.toBe(k1);

    ref.current = null;
    const k4 = getSubmissionIdempotencyKey(ref, payloadB);
    expect(k4).not.toBe(k3);

    const headers = getGroceryAuthHeaders({ access_token: "tok" } as any, true, k1);
    expect(headers["Idempotency-Key"]).toBe(k1);
    expect(headers["Content-Type"]).toBe("application/json");
    expect(headers["Authorization"]).toBe("Bearer tok");
  });
});
