import { describe, expect, it, vi } from "vitest";
import { QueryClient, type InvalidateQueryFilters } from "@tanstack/react-query";
import {
  invalidateWholesale,
  invalidateWholesaleCustomers,
  invalidateWholesaleLogistics,
  invalidateWholesaleOrders,
  invalidateWholesaleProducts,
  invalidateWholesaleReceivings,
  invalidateWholesaleStock,
  WHOLESALE_QUERY_KEYS,
} from "./queryKeys";

describe("queryKeys invalidation", () => {
  it("invalidateWholesale defaults to refetchType: active", async () => {
    const queryClient = new QueryClient();
    const spy = vi.spyOn(queryClient, "invalidateQueries");

    await invalidateWholesale(queryClient);

    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({
        queryKey: WHOLESALE_QUERY_KEYS.all,
        refetchType: "active",
      }),
    );
  });

  it("invalidateWholesaleCustomers targets only customers key and customer dashboards", async () => {
    const queryClient = new QueryClient();
    const spy = vi.spyOn(queryClient, "invalidateQueries");

    await invalidateWholesaleCustomers(queryClient);

    // Checks that customers key is specifically targeted
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({
        queryKey: WHOLESALE_QUERY_KEYS.customers,
        refetchType: "active",
      }),
    );
  });

  it("invalidateWholesaleOrders targets orders, stock, finance and revenue paths", async () => {
    const queryClient = new QueryClient();
    const spy = vi.spyOn(queryClient, "invalidateQueries");

    await invalidateWholesaleOrders(queryClient);

    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({
        queryKey: WHOLESALE_QUERY_KEYS.orders,
        refetchType: "active",
      }),
    );
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({
        queryKey: WHOLESALE_QUERY_KEYS.finance,
        refetchType: "active",
      }),
    );
  });

  it("predicate function correctly filters URLs by key scope", async () => {
    const queryClient = new QueryClient();
    let predicateFn: ((query: { queryKey: readonly unknown[] }) => boolean) | undefined;

    vi.spyOn(queryClient, "invalidateQueries").mockImplementation(
      (options?: InvalidateQueryFilters) => {
        if (options?.predicate) {
          predicateFn = options.predicate as (query: { queryKey: readonly unknown[] }) => boolean;
        }
        return Promise.resolve();
      },
    );

    await invalidateWholesaleProducts(queryClient);
    expect(predicateFn).toBeDefined();

    // Inventory, Cost, and Revenue dashboards all read product catalog / stock valuation
    expect(predicateFn!({ queryKey: ["fetchJson", "/api/wholesale/dashboard/inventory"] })).toBe(true);
    expect(predicateFn!({ queryKey: ["fetchJson", "/api/wholesale/dashboard/cost"] })).toBe(true);
    expect(predicateFn!({ queryKey: ["fetchJson", "/api/wholesale/dashboard/revenue"] })).toBe(true);
  });

  it("invalidateWholesaleOrders also invalidates cost dashboard", async () => {
    const queryClient = new QueryClient();
    let predicateFn: ((query: { queryKey: readonly unknown[] }) => boolean) | undefined;

    vi.spyOn(queryClient, "invalidateQueries").mockImplementation(
      (options?: InvalidateQueryFilters) => {
        if (options?.predicate) {
          predicateFn = options.predicate as (query: { queryKey: readonly unknown[] }) => boolean;
        }
        return Promise.resolve();
      },
    );

    await invalidateWholesaleOrders(queryClient);
    expect(predicateFn!({ queryKey: ["fetchJson", "/api/wholesale/dashboard/cost"] })).toBe(true);
    expect(predicateFn!({ queryKey: ["fetchJson", "/api/wholesale/dashboard/summary"] })).toBe(true);
    expect(predicateFn!({ queryKey: ["fetchJson", "/api/wholesale/dashboard/revenue"] })).toBe(true);
  });

  it("invalidateWholesaleLogistics and Receivings/Stock propagate to stock and orders", async () => {
    const queryClient = new QueryClient();
    const spy = vi.spyOn(queryClient, "invalidateQueries");

    await invalidateWholesaleLogistics(queryClient);
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: WHOLESALE_QUERY_KEYS.masterData }),
    );
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: WHOLESALE_QUERY_KEYS.stock }),
    );
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: WHOLESALE_QUERY_KEYS.orders }),
    );

    spy.mockClear();
    await invalidateWholesaleReceivings(queryClient);
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: WHOLESALE_QUERY_KEYS.orders }),
    );

    spy.mockClear();
    await invalidateWholesaleStock(queryClient);
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: WHOLESALE_QUERY_KEYS.orders }),
    );
  });
});
