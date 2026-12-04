import type { QueryClient } from "@tanstack/react-query";

export const WHOLESALE_QUERY_KEYS = {
  all: ["wholesale"] as const,
  orders: ["wholesale", "orders"] as const,
  vouchers: ["wholesale", "supplier-vouchers"] as const,
  receivings: ["wholesale", "receivings"] as const,
  shipments: ["wholesale", "shipments"] as const,
  transfers: ["wholesale", "transfers"] as const,
  pool: ["wholesale", "pool"] as const,
  stock: ["wholesale", "stock"] as const,
  inventory: ["wholesale", "inventory"] as const,
  monitoring: ["wholesale", "monitoring"] as const,
  summary: ["wholesale", "summary"] as const,
  writeOffs: ["wholesale", "write-offs"] as const,
  finance: ["wholesale", "finance"] as const,
  masterData: ["wholesale", "master-data"] as const,
  // Each list under master-data has its own key: sharing one key between lists makes whichever
  // page fetched last overwrite the others' cache (the search box then read products as customers).
  customers: ["wholesale", "master-data", "customers"] as const,
  customerPayments: ["wholesale", "customer-payments"] as const,
  customerDeliveries: ["wholesale", "customer-deliveries"] as const,
  suppliers: ["wholesale", "master-data", "suppliers"] as const,
  products: ["wholesale", "master-data", "products"] as const,
} as const;

export type WholesaleKeyName = keyof typeof WHOLESALE_QUERY_KEYS;

function matchesDashboardPath(url: string, keys?: WholesaleKeyName[]): boolean {
  if (!keys || keys.length === 0) return true;
  for (const k of keys) {
    if (
      (k === "orders" ||
        k === "finance" ||
        k === "customers" ||
        k === "customerPayments" ||
        k === "customerDeliveries") &&
      (url.includes("/revenue") ||
        url.includes("/customer") ||
        url.includes("/summary") ||
        url.includes("/health"))
    ) {
      return true;
    }
    if ((k === "orders" || k === "finance") && url.includes("/cost")) {
      return true;
    }
    if (
      (k === "vouchers" ||
        k === "finance" ||
        k === "suppliers" ||
        k === "shipments" ||
        k === "receivings") &&
      (url.includes("/cost") || url.includes("/summary") || url.includes("/health"))
    ) {
      return true;
    }
    if (k === "shipments" && url.includes("/customer")) {
      return true;
    }
    if (
      (k === "stock" ||
        k === "inventory" ||
        k === "writeOffs" ||
        k === "products" ||
        k === "transfers") &&
      (url.includes("/inventory") ||
        url.includes("/revenue") ||
        url.includes("/cost") ||
        url.includes("/summary") ||
        url.includes("/health"))
    ) {
      return true;
    }
    if (
      (k === "monitoring" || k === "summary") &&
      (url.includes("/summary") ||
        url.includes("/monitoring") ||
        url.includes("/health"))
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Shared invalidation function for wholesale queries.
 * When called without specific keys, it invalidates all queries under the "wholesale" root key.
 * Inactive queries are marked stale without forcing an immediate background network storm (refetchType: "active").
 */
export async function invalidateWholesale(
  queryClient: QueryClient,
  keys?: WholesaleKeyName[],
  refetchType: "active" | "all" = "active",
): Promise<void> {
  const tasks: Promise<unknown>[] = [];
  if (keys && keys.length > 0) {
    tasks.push(
      ...keys.map((k) =>
        queryClient.invalidateQueries({
          queryKey: WHOLESALE_QUERY_KEYS[k],
          refetchType,
        }),
      ),
    );
  } else {
    tasks.push(
      queryClient.invalidateQueries({
        queryKey: WHOLESALE_QUERY_KEYS.all,
        refetchType,
      }),
    );
  }
  tasks.push(
    queryClient.invalidateQueries({
      predicate: (query) => {
        const key = query.queryKey;
        if (
          Array.isArray(key) &&
          key[0] === "fetchJson" &&
          typeof key[1] === "string" &&
          key[1].includes("/wholesale/")
        ) {
          return matchesDashboardPath(key[1], keys);
        }
        return false;
      },
      refetchType,
    }),
  );
  await Promise.all(tasks);
}

/** Fine-grained invalidation helpers */
export async function invalidateWholesaleCustomers(queryClient: QueryClient): Promise<void> {
  await invalidateWholesale(queryClient, ["customers"]);
}

export async function invalidateWholesaleSuppliers(queryClient: QueryClient): Promise<void> {
  await invalidateWholesale(queryClient, ["suppliers"]);
}

export async function invalidateWholesaleProducts(queryClient: QueryClient): Promise<void> {
  await invalidateWholesale(queryClient, [
    "products",
    "stock",
    "inventory",
    "receivings",
    "summary",
    "masterData",
  ]);
}

export async function invalidateWholesaleCatalogImpact(queryClient: QueryClient): Promise<void> {
  await invalidateWholesale(queryClient, [
    "products",
    "stock",
    "inventory",
    "orders",
    "vouchers",
    "receivings",
    "summary",
    "masterData",
  ]);
}

export async function invalidateWholesaleLogistics(queryClient: QueryClient): Promise<void> {
  await invalidateWholesale(queryClient, [
    "masterData",
    "stock",
    "inventory",
    "orders",
    "summary",
  ]);
}

export async function invalidateWholesaleOrders(queryClient: QueryClient): Promise<void> {
  await invalidateWholesale(queryClient, [
    "orders",
    "stock",
    "inventory",
    "finance",
    "summary",
    "customerPayments",
    "customerDeliveries",
  ]);
}

export async function invalidateWholesaleVouchers(queryClient: QueryClient): Promise<void> {
  await invalidateWholesale(queryClient, [
    "vouchers",
    "receivings",
    "stock",
    "inventory",
    "finance",
    "summary",
    "masterData",
    "customerPayments",
    "customerDeliveries",
    "transfers",
    "pool",
  ]);
}

export async function invalidateWholesaleShipments(queryClient: QueryClient): Promise<void> {
  await invalidateWholesale(queryClient, ["shipments", "receivings", "stock", "summary"]);
}

export async function invalidateWholesaleReceivings(queryClient: QueryClient): Promise<void> {
  await invalidateWholesale(queryClient, [
    "receivings",
    "shipments",
    "transfers",
    "pool",
    "vouchers",
    "orders",
    "stock",
    "inventory",
    "summary",
    "masterData",
  ]);
}

export async function invalidateWholesaleStock(queryClient: QueryClient): Promise<void> {
  await invalidateWholesale(queryClient, [
    "stock",
    "inventory",
    "orders",
    "summary",
    "customerDeliveries",
    "transfers",
    "pool",
  ]);
}

export async function invalidateWholesaleWriteOffs(queryClient: QueryClient): Promise<void> {
  await invalidateWholesale(queryClient, [
    "writeOffs",
    "stock",
    "inventory",
    "summary",
    "transfers",
    "pool",
  ]);
}

export async function invalidateWholesaleCustomerPayments(queryClient: QueryClient): Promise<void> {
  await invalidateWholesale(queryClient, [
    "customerPayments",
    "customers",
    "orders",
    "vouchers",
    "summary",
  ]);
}

export async function invalidateWholesaleCustomerDeliveries(queryClient: QueryClient): Promise<void> {
  await invalidateWholesale(queryClient, [
    "customerDeliveries",
    "customers",
    "orders",
    "vouchers",
    "stock",
    "inventory",
    "summary",
  ]);
}

export async function invalidateWholesaleTransfers(queryClient: QueryClient): Promise<void> {
  await invalidateWholesale(queryClient, [
    "transfers",
    "pool",
    "vouchers",
    "stock",
    "inventory",
    "summary",
  ]);
}
