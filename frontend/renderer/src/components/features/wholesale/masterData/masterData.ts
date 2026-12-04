import { useEffect, useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  queryClient,
  useLoadErrorToast,
} from "@renderer/lib/queryClient";
import { type Session } from "@renderer/lib/auth";
import { fetchAllPages } from "../shared/apiClient";
import {
  invalidateWholesaleCustomers,
  invalidateWholesaleLogistics,
  invalidateWholesaleProducts,
} from "../shared/queryKeys";
import {
  CARRIERS_URL,
  COLORS_URL,
  FEE_TYPES_URL,
  PRODUCT_GROUPS_URL,
  CUSTOMERS_URL,
  PLACES_URL,
  productsFromWire,
  SUPPLIERS_URL,
  WHOLESALE_PRODUCTS_URL,
  type WholesaleColorWire,
  type WholesaleCustomerWire,
  type WholesaleNamedEntityWire,
  type WholesaleProductWire,
} from "../shared/api";
import {
  createWholesaleColor,
  createWholesaleCustomer,
  createWholesaleNamedEntity,
  createWholesaleProduct,
  deleteWholesaleNamedEntity,
  updateWholesaleProduct,
  updateWholesaleNamedEntity,
  uploadWholesaleProductImage,
  deleteWholesaleProductImage,
  setWholesaleProductCoverImage,
  fetchRecentPlaceRoles,
  type RecentPlaceRoles,
  type NewWholesaleProductInput,
} from "./masterDataApi";
import {
  GROUP_LABELS,
  type Product,
  type ProductGroup,
  uniqueStockCodes,
} from "../shared/products";

interface MasterDataCustomer {
  name: string;
  phone: string;
  address: string;
}

const SEED_PRODUCTS: Product[] = [];
let PRODUCTS_BY_CODE = new Map<string, Product>();

function rebuildProductIndex(products: Product[]): void {
  const next = new Map<string, Product>();
  for (const product of products) {
    const codes = uniqueStockCodes([
      product.stock_code,
      ...(product.recognized_stock_codes ?? []),
      ...(product.stock_aliases ?? []),
    ]);
    for (const code of codes) {
      if (!next.has(code)) {
        next.set(code, product);
      }
    }
  }
  PRODUCTS_BY_CODE = next;
}
export const STOCK_CODES: string[] = [];
export const SUPPLIER_NAMES: string[] = [];
export const KNOWN_CUSTOMERS: MasterDataCustomer[] = [];
/** Everyone who carries goods: a cargo company, or a driver between two towns. One list. */
const CARRIER_NAMES: string[] = [];
/** What a cost was for. One list, picked from; a new kind is added where it is typed. */
const FEE_TYPE_NAMES: string[] = [];
/** Shared inventory groups, selected by products rather than retyped per product. */
const PRODUCT_GROUP_NAMES: string[] = [];
const PRODUCT_GROUP_IDS = new Map<string, string>();
/** Managed wholesale color vocabulary. */
const COLOR_NAMES: string[] = [];
/** Every place goods can be: stops, receiving gates, warehouses. One list, picked from. */
export const PLACE_NAMES: string[] = [];

interface MasterDataState {
  products: Product[];
  suppliers: string[];
  customers: MasterDataCustomer[];
  carriers: string[];
  places: string[];
  routePlaces: string[];
  receivingPlaces: string[];
  warehousePlaces: string[];
  feeTypes: string[];
  productGroups: string[];
  colors: string[];
  colorRecords: WholesaleColorWire[];
  colorSynonyms: Record<string, string>;
}

let state: MasterDataState = {
  products: SEED_PRODUCTS,
  suppliers: SUPPLIER_NAMES,
  customers: KNOWN_CUSTOMERS,
  carriers: CARRIER_NAMES,
  places: PLACE_NAMES,
  routePlaces: [],
  receivingPlaces: [],
  warehousePlaces: [],
  feeTypes: FEE_TYPE_NAMES,
  productGroups: PRODUCT_GROUP_NAMES,
  colors: COLOR_NAMES,
  colorRecords: [],
  colorSynonyms: { grey: "gray" },
};
const listeners = new Set<() => void>();

function replace<T>(target: T[], rows: T[]): void {
  target.splice(0, target.length, ...rows);
}

function publish(patch: Partial<MasterDataState>): void {
  state = { ...state, ...patch };
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// The session of the page that loaded the lists, so a place can be added where it is typed.
let activeSession: Session | null = null;

/** Clears all module-level wholesale master data on sign-out or workspace/branch switch. */
export function resetMasterDataCache(): void {
  activeSession = null;
  SEED_PRODUCTS.splice(0, SEED_PRODUCTS.length);
  PRODUCTS_BY_CODE.clear();
  STOCK_CODES.splice(0, STOCK_CODES.length);
  SUPPLIER_NAMES.splice(0, SUPPLIER_NAMES.length);
  KNOWN_CUSTOMERS.splice(0, KNOWN_CUSTOMERS.length);
  CARRIER_NAMES.splice(0, CARRIER_NAMES.length);
  FEE_TYPE_NAMES.splice(0, FEE_TYPE_NAMES.length);
  PRODUCT_GROUP_NAMES.splice(0, PRODUCT_GROUP_NAMES.length);
  COLOR_NAMES.splice(0, COLOR_NAMES.length);
  PLACE_NAMES.splice(0, PLACE_NAMES.length);
  publish({
    products: [],
    suppliers: [],
    customers: [],
    carriers: [],
    places: [],
    routePlaces: [],
    receivingPlaces: [],
    warehousePlaces: [],
    feeTypes: [],
    productGroups: [],
    colors: [],
    colorRecords: [],
    colorSynonyms: { grey: "gray" },
  });
}

export type NameList = "places" | "suppliers" | "carriers" | "feeTypes" | "productGroups";

const LIST_PATHS: Record<NameList, string> = {
  places: "places",
  suppliers: "suppliers",
  carriers: "carriers",
  feeTypes: "fee-types",
  productGroups: "product-groups",
};

const LIST_ARRAYS: Record<NameList, string[]> = {
  places: PLACE_NAMES,
  suppliers: SUPPLIER_NAMES,
  carriers: CARRIER_NAMES,
  feeTypes: FEE_TYPE_NAMES,
  productGroups: PRODUCT_GROUP_NAMES,
};

/** One of the lists a name is picked from, kept up to date: a name added anywhere shows in
 *  every box that uses the list. */
export function useNameList(list: NameList): string[] {
  return useSyncExternalStore(
    subscribe,
    () => state[list],
    () => state[list],
  );
}

/** Places marked as route stops. */
export function useRoutePlaces(): string[] {
  return useSyncExternalStore(
    subscribe,
    () => state.routePlaces,
    () => state.routePlaces,
  );
}

/** Places marked as receiving gates. */
export function useReceivingPlaces(): string[] {
  return useSyncExternalStore(
    subscribe,
    () => state.receivingPlaces,
    () => state.receivingPlaces,
  );
}

/** Places currently marked as warehouses. */
export function useWarehousePlaces(): string[] {
  return useSyncExternalStore(
    subscribe,
    () => state.warehousePlaces,
    () => state.warehousePlaces,
  );
}

const EMPTY_RECENT_PLACE_ROLES: RecentPlaceRoles = { gates: [], warehouses: [] };

/** Recently used places grouped by contextual role (gates vs warehouse destinations) for smart top-sorting. */
export function useRecentPlaceRoles(
  session?: Session | null,
): RecentPlaceRoles {
  const effectiveSession = session ?? activeSession;
  const query = useQuery({
    queryKey: ["wholesale", "master-data", "places", "recent"],
    queryFn: () => fetchRecentPlaceRoles(effectiveSession as Session),
    enabled: Boolean(effectiveSession),
    staleTime: 30_000,
  });
  return query.data ?? EMPTY_RECENT_PLACE_ROLES;
}

/** Adds a name to a list. If it is already there (ignoring case) the existing name is used. */
export async function addToList(
  list: NameList,
  name: string,
  extra?: {
    is_route_place?: boolean;
    is_receiving_gate?: boolean;
    is_warehouse?: boolean;
  },
): Promise<string> {
  const wanted = name.trim();
  const target = LIST_ARRAYS[list];
  const existing = target.find(
    (entry) => entry.toLowerCase() === wanted.toLowerCase(),
  );
  if (existing) {
    if (list === "places") {
      const patch: Partial<MasterDataState> = {};
      if (
        extra?.is_route_place &&
        !state.routePlaces.some((e) => e.toLowerCase() === existing.toLowerCase())
      ) {
        patch.routePlaces = [...state.routePlaces, existing].sort((a, b) =>
          a.localeCompare(b),
        );
      }
      if (
        extra?.is_receiving_gate &&
        !state.receivingPlaces.some(
          (e) => e.toLowerCase() === existing.toLowerCase(),
        )
      ) {
        patch.receivingPlaces = [...state.receivingPlaces, existing].sort(
          (a, b) => a.localeCompare(b),
        );
      }
      if (
        extra?.is_warehouse &&
        !state.warehousePlaces.some(
          (e) => e.toLowerCase() === existing.toLowerCase(),
        )
      ) {
        patch.warehousePlaces = [...state.warehousePlaces, existing].sort(
          (a, b) => a.localeCompare(b),
        );
      }
      if (Object.keys(patch).length > 0) publish(patch);
    }
    return existing;
  }
  if (!activeSession) throw new Error("Not signed in.");
  try {
    const created = await createWholesaleNamedEntity(activeSession, LIST_PATHS[list], {
      name: wanted,
      is_route_place: extra?.is_route_place,
      is_receiving_gate: extra?.is_receiving_gate,
      is_warehouse: extra?.is_warehouse,
    });
    if (
      list === "productGroups" &&
      typeof created.product_group_id === "string" &&
      created.product_group_id
    ) {
      PRODUCT_GROUP_IDS.set(wanted.toLowerCase(), created.product_group_id);
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!msg.toLowerCase().includes("already exists") && !msg.includes("409")) {
      throw err;
    }
  }
  replace(
    target,
    [...target, wanted].sort((a, b) => a.localeCompare(b)),
  );
  const patch: Partial<MasterDataState> = { [list]: [...target] };
  if (list === "places") {
    if (extra?.is_route_place ?? true) {
      patch.routePlaces = [...state.routePlaces, wanted].sort((a, b) =>
        a.localeCompare(b),
      );
    }
    if (extra?.is_receiving_gate) {
      patch.receivingPlaces = [...state.receivingPlaces, wanted].sort((a, b) =>
        a.localeCompare(b),
      );
    }
    if (extra?.is_warehouse) {
      patch.warehousePlaces = [...state.warehousePlaces, wanted].sort((a, b) =>
        a.localeCompare(b),
      );
    }
  }
  publish(patch);
  void invalidateWholesaleLogistics(queryClient);
  return wanted;
}

/** Deletes a custom product group from the shared product-groups list. */
export async function removeProductGroupFromList(name: string): Promise<void> {
  const wanted = name.trim();
  const key = wanted.toLowerCase();
  if (!key) return;
  let id = PRODUCT_GROUP_IDS.get(key);
  if (!id && activeSession) {
    const wires = await fetchAllPages<WholesaleNamedEntityWire>(
      PRODUCT_GROUPS_URL,
      activeSession,
    );
    hydrateProductGroups(wires);
    id = PRODUCT_GROUP_IDS.get(key);
  }
  if (id) {
    if (!activeSession) throw new Error("Not signed in.");
    await deleteWholesaleNamedEntity(activeSession, "product-groups", id);
  }
  PRODUCT_GROUP_IDS.delete(key);
  replace(
    PRODUCT_GROUP_NAMES,
    PRODUCT_GROUP_NAMES.filter((entry) => entry.trim().toLowerCase() !== key),
  );
  publish({ productGroups: [...PRODUCT_GROUP_NAMES] });
  void invalidateWholesaleLogistics(queryClient);
}

/** Updates a place's warehouse status in the database and updates local master data state. */
export async function setPlaceWarehouse(
  name: string,
  isWarehouse: boolean,
): Promise<void> {
  if (!activeSession) throw new Error("Not signed in.");
  const wires = await fetchAllPages<WholesaleNamedEntityWire>(
    PLACES_URL,
    activeSession,
  );
  const target = wires.find(
    (wire) => wire.name.trim().toLowerCase() === name.trim().toLowerCase(),
  );
  if (!target) return;
  const id = String(target.place_id ?? target.id ?? "");
  if (!id) return;
  await updateWholesaleNamedEntity(activeSession, "places", id, {
    is_warehouse: isWarehouse,
  });
  const current = state.warehousePlaces;
  const next = isWarehouse
    ? [
        ...current.filter(
          (entry) => entry.toLowerCase() !== target.name.toLowerCase(),
        ),
        target.name,
      ].sort((a, b) => a.localeCompare(b))
    : current.filter(
        (entry) => entry.toLowerCase() !== target.name.toLowerCase(),
      );
  replace(state.warehousePlaces, next);
  publish({ warehousePlaces: next });
  void invalidateWholesaleLogistics(queryClient);
}

/** The stock codes, kept up to date: a product added anywhere shows in every product box. */
export function useStockCodes(): string[] {
  useSyncExternalStore(
    subscribe,
    () => state.products,
    () => state.products,
  );
  return STOCK_CODES;
}

/** The customers' names, kept up to date. */
export function useCustomerNames(): string[] {
  const customers = useSyncExternalStore(
    subscribe,
    () => state.customers,
    () => state.customers,
  );
  return customers.map((customer) => customer.name);
}

function productEndpointId(stockCode: string): string {
  const prod = productOf(stockCode);
  return prod?.product_id || stockCode.trim().toUpperCase();
}

/** Adds a product to the catalog and to every product box. */
export async function addProduct(
  input: NewWholesaleProductInput,
): Promise<Product> {
  if (!activeSession) throw new Error("Not signed in.");
  const wire = await createWholesaleProduct(activeSession, input);
  const [product] = productsFromWire([wire]);
  replace(SEED_PRODUCTS, [...SEED_PRODUCTS, product]);
  rebuildProductIndex(SEED_PRODUCTS);
  replace(
    STOCK_CODES,
    uniqueStockCodes([
      ...STOCK_CODES,
      product.stock_code,
      ...(product.recognized_stock_codes ?? []),
      ...(product.stock_aliases ?? []),
    ]),
  );
  publish({ products: [...SEED_PRODUCTS] });
  await invalidateWholesaleProducts(queryClient);
  return product;
}

/** Save edits made from any product editor, including the compact editor in a transaction. */
export async function updateProductForCode(
  stockCode: string,
  patch: Partial<NewWholesaleProductInput> & { expected_version?: number },
): Promise<Product> {
  if (!activeSession) throw new Error("Not signed in.");
  const product = productOf(stockCode);
  if (!product) throw new Error("Product not found.");
  const wire = await updateWholesaleProduct(
    activeSession,
    product.product_id || product.stock_code,
    {
      ...patch,
      expected_version: patch.expected_version ?? product.version_id,
    },
  );
  const [updated] = productsFromWire([wire]);
  if (!updated) throw new Error("Updated product could not be loaded.");
  replace(
    SEED_PRODUCTS,
    SEED_PRODUCTS.map((entry) =>
      (product.product_id ? entry.product_id === product.product_id : entry.stock_code === product.stock_code)
        ? updated
        : entry,
    ),
  );
  rebuildProductIndex(SEED_PRODUCTS);
  const oldCodes = new Set(
    uniqueStockCodes([
      product.stock_code,
      ...(product.recognized_stock_codes ?? []),
      ...(product.stock_aliases ?? []),
    ]),
  );
  replace(
    STOCK_CODES,
    uniqueStockCodes([
      ...STOCK_CODES.filter((code) => !oldCodes.has(code.toUpperCase())),
      updated.stock_code,
      ...(updated.recognized_stock_codes ?? []),
      ...(updated.stock_aliases ?? []),
    ]),
  );
  publish({ products: [...SEED_PRODUCTS] });
  await invalidateWholesaleProducts(queryClient);
  return updated;
}

export async function saveProductEditsForCode(
  stockCode: string,
  patch: Partial<NewWholesaleProductInput>,
  imageFile: File | null,
  removeImage: boolean,
): Promise<Product> {
  if (!activeSession) throw new Error("Not signed in.");
  const product = productOf(stockCode);
  if (!product) throw new Error("Product not found.");
  // Save validated catalog fields first so a 409/422 validation failure never orphans an image change.
  const saved = await updateProductForCode(product.stock_code, patch);
  const targetId = saved.product_id || product.product_id || saved.stock_code;
  if (imageFile) {
    await uploadWholesaleProductImage(activeSession, targetId, imageFile);
    await invalidateWholesaleProducts(queryClient);
  } else if (removeImage) {
    await deleteWholesaleProductImage(
      activeSession,
      targetId,
      saved.image_url ?? product.image_url ?? undefined,
    );
    await invalidateWholesaleProducts(queryClient);
  }
  return productOf(saved.stock_code) ?? saved;
}

/** Adds a customer (name, and phone and address if they are known) to the list. */
export async function addCustomer(input: {
  name: string;
  phone: string;
  address: string;
}): Promise<MasterDataCustomer> {
  if (!activeSession) throw new Error("Not signed in.");
  const wire = await createWholesaleCustomer(activeSession, input);
  const customer = {
    name: wire.name,
    phone: wire.phone,
    address: wire.address,
  };
  replace(KNOWN_CUSTOMERS, [...KNOWN_CUSTOMERS, customer]);
  publish({ customers: [...KNOWN_CUSTOMERS] });
  return customer;
}

export function useProducts(): Product[] {
  return useSyncExternalStore(
    subscribe,
    () => state.products,
    () => state.products,
  );
}

export function useProduct(stockCode?: string): Product | undefined {
  useProducts();
  if (!stockCode) return undefined;
  return PRODUCTS_BY_CODE.get(stockCode.trim().toUpperCase());
}

export function productOf(stockCode: string): Product | undefined {
  const code = stockCode.trim().toUpperCase();
  if (!code) return undefined;
  return PRODUCTS_BY_CODE.get(code);
}

export function canonicalStockCode(stockCode: string): string {
  const prod = productOf(stockCode);
  return prod?.canonical_stock_code ?? prod?.stock_code ?? stockCode.trim().toUpperCase();
}

/** Full catalog tags for a transaction's product, with its saved primary group as fallback. */
export function productGroupText(
  stockCode: string,
  fallback: string,
): string {
  const groups = productOf(stockCode)?.product_groups;
  return (groups?.length ? groups : [fallback])
    .map((group) => GROUP_LABELS[group as ProductGroup] ?? group)
    .join(" · ");
}

export function getActiveSession(): Session | null {
  return activeSession;
}

export async function uploadProductImageForCode(
  stockCode: string,
  file: File,
): Promise<string> {
  if (!activeSession) throw new Error("Not signed in.");
  const res = await uploadWholesaleProductImage(
    activeSession,
    productEndpointId(stockCode),
    file,
  );
  const prod = productOf(stockCode);
  if (prod) {
    prod.image_url = res.image_url;
    prod.image_urls = res.image_urls ?? (res.image_url ? [res.image_url] : []);
    publish({ products: [...SEED_PRODUCTS] });
  }
  await invalidateWholesaleProducts(queryClient);
  return res.image_url ?? "";
}

export async function deleteProductImageForCode(
  stockCode: string,
  imageUrl?: string,
): Promise<void> {
  if (!activeSession) throw new Error("Not signed in.");
  const res = await deleteWholesaleProductImage(
    activeSession,
    productEndpointId(stockCode),
    imageUrl,
  );
  const prod = productOf(stockCode);
  if (prod) {
    prod.image_url = res.image_url;
    prod.image_urls = res.image_urls ?? (res.image_url ? [res.image_url] : []);
    publish({ products: [...SEED_PRODUCTS] });
  }
  await invalidateWholesaleProducts(queryClient);
}

export async function setProductCoverImageForCode(
  stockCode: string,
  imageUrl: string,
): Promise<void> {
  if (!activeSession) throw new Error("Not signed in.");
  const res = await setWholesaleProductCoverImage(
    activeSession,
    productEndpointId(stockCode),
    imageUrl,
  );
  const prod = productOf(stockCode);
  if (prod) {
    prod.image_url = res.image_url;
    prod.image_urls = res.image_urls ?? (res.image_url ? [res.image_url] : []);
    publish({ products: [...SEED_PRODUCTS] });
  }
  await invalidateWholesaleProducts(queryClient);
}

function hydrateProducts(wires: WholesaleProductWire[]): void {
  const products = productsFromWire(wires);
  replace(SEED_PRODUCTS, products);
  rebuildProductIndex(SEED_PRODUCTS);
  replace(
    STOCK_CODES,
    uniqueStockCodes(
      products.flatMap((product) => [
        product.stock_code,
        ...(product.recognized_stock_codes ?? []),
        ...(product.stock_aliases ?? []),
      ]),
    ),
  );
  publish({ products: [...SEED_PRODUCTS] });
}

function hydrateNames(
  target: string[],
  wires: WholesaleNamedEntityWire[],
  key: keyof MasterDataState,
): void {
  const names = wires.map((wire) => wire.name);
  replace(target, names);
  publish({ [key]: [...target] } as Partial<MasterDataState>);
}

function hydrateSuppliers(wires: WholesaleNamedEntityWire[]): void {
  hydrateNames(SUPPLIER_NAMES, wires, "suppliers");
}
function hydrateCarriers(wires: WholesaleNamedEntityWire[]): void {
  hydrateNames(CARRIER_NAMES, wires, "carriers");
}
function hydrateFeeTypes(wires: WholesaleNamedEntityWire[]): void {
  hydrateNames(FEE_TYPE_NAMES, wires, "feeTypes");
}
function hydrateProductGroups(wires: WholesaleNamedEntityWire[]): void {
  const nextKeys = new Set<string>();
  for (const wire of wires) {
    if (typeof wire.product_group_id === "string" && wire.product_group_id) {
      const key = wire.name.trim().toLowerCase();
      nextKeys.add(key);
      PRODUCT_GROUP_IDS.set(key, wire.product_group_id);
    }
  }
  for (const existingKey of [...PRODUCT_GROUP_IDS.keys()]) {
    if (!nextKeys.has(existingKey)) PRODUCT_GROUP_IDS.delete(existingKey);
  }
  hydrateNames(PRODUCT_GROUP_NAMES, wires, "productGroups");
}

function hydrateColors(wires: WholesaleColorWire[]): void {
  const names = wires.filter((wire) => wire.active).map((wire) => wire.name);
  replace(COLOR_NAMES, names);
  const synonyms: Record<string, string> = { grey: "gray" };
  for (const wire of wires) {
    const key = wire.name.trim().toLowerCase();
    const canon = (wire.canonical_name || "").trim().toLowerCase();
    if (key && canon) synonyms[key] = canon;
  }
  publish({
    colors: [...COLOR_NAMES],
    colorRecords: wires,
    colorSynonyms: synonyms,
  });
}

export function useColors(): string[] {
  return useSyncExternalStore(
    subscribe,
    () => state.colors,
    () => state.colors,
  );
}

export function useColorRecords(): WholesaleColorWire[] {
  return useSyncExternalStore(
    subscribe,
    () => state.colorRecords,
    () => state.colorRecords,
  );
}

export function useColorSynonyms(): Record<string, string> {
  return useSyncExternalStore(
    subscribe,
    () => state.colorSynonyms,
    () => state.colorSynonyms,
  );
}

export function canonicalColorName(name: string): string {
  const trimmed = name.trim().toLowerCase();
  if (!trimmed) return "";
  return state.colorSynonyms[trimmed] ?? (trimmed === "grey" ? "gray" : trimmed);
}

export async function addColor(name: string): Promise<WholesaleColorWire> {
  if (!activeSession) throw new Error("Not signed in.");
  const created = await createWholesaleColor(activeSession, { name: name.trim(), active: true });
  await queryClient.invalidateQueries({ queryKey: ["wholesale", "master-data", "colors"] });
  return created;
}
export function hydratePlaces(wires: WholesaleNamedEntityWire[]): void {
  const names = wires.map((wire) => wire.name);
  replace(PLACE_NAMES, names);
  publish({
    places: [...PLACE_NAMES],
    routePlaces: wires
      .filter((wire) => wire.is_route_place !== false)
      .map((wire) => wire.name),
    receivingPlaces: wires
      .filter((wire) => wire.is_receiving_gate === true)
      .map((wire) => wire.name),
    warehousePlaces: wires
      .filter((wire) => wire.is_warehouse === true)
      .map((wire) => wire.name),
  });
}

export function hydrateCustomers(wires: WholesaleCustomerWire[]): void {
  const customers = wires
    .filter((wire) => wire.active !== false)
    .map(({ name, phone, address }) => ({
      name,
      phone,
      address,
    }));
  replace(KNOWN_CUSTOMERS, customers);
  publish({ customers: [...KNOWN_CUSTOMERS] });
}

/** Creates a customer and updates the shared customer dropdown cache immediately. */
export async function addCustomerName(name: string): Promise<string> {
  const clean = name.trim();
  if (!clean) return "";
  const existing = KNOWN_CUSTOMERS.find(
    (c) => c.name.toLowerCase() === clean.toLowerCase(),
  );
  if (existing) return existing.name;
  if (!activeSession) throw new Error("Not signed in.");
  try {
    await createWholesaleCustomer(activeSession, {
      name: clean,
      phone: "",
      address: "",
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!msg.toLowerCase().includes("already exists") && !msg.includes("409")) {
      throw err;
    }
  }
  const next = [...KNOWN_CUSTOMERS, { name: clean, phone: "", address: "" }].sort(
    (a, b) => a.name.localeCompare(b.name),
  );
  replace(KNOWN_CUSTOMERS, next);
  publish({ customers: [...KNOWN_CUSTOMERS] });
  await invalidateWholesaleCustomers(queryClient);
  return clean;
}

/** Fetches all reference data once for whichever wholesale page is open. */
export function useHydrateMasterData(session: Session): void {
  const products = useQuery({
    queryKey: ["wholesale", "master-data", "products"],
    queryFn: () =>
      fetchAllPages<WholesaleProductWire>(WHOLESALE_PRODUCTS_URL, session),
  });
  const suppliers = useQuery({
    queryKey: ["wholesale", "master-data", "suppliers"],
    queryFn: () =>
      fetchAllPages<WholesaleNamedEntityWire>(SUPPLIERS_URL, session),
  });
  const customers = useQuery({
    queryKey: ["wholesale", "master-data", "customers"],
    queryFn: () =>
      fetchAllPages<WholesaleCustomerWire>(CUSTOMERS_URL, session),
  });
  const carriers = useQuery({
    queryKey: ["wholesale", "master-data", "carriers"],
    queryFn: () =>
      fetchAllPages<WholesaleNamedEntityWire>(CARRIERS_URL, session),
  });
  const places = useQuery({
    queryKey: ["wholesale", "master-data", "places"],
    queryFn: () => fetchAllPages<WholesaleNamedEntityWire>(PLACES_URL, session),
  });
  const feeTypes = useQuery({
    queryKey: ["wholesale", "master-data", "fee-types"],
    queryFn: () =>
      fetchAllPages<WholesaleNamedEntityWire>(FEE_TYPES_URL, session),
  });
  const productGroups = useQuery({
    queryKey: ["wholesale", "master-data", "product-groups"],
    queryFn: () =>
      fetchAllPages<WholesaleNamedEntityWire>(PRODUCT_GROUPS_URL, session),
  });
  const colors = useQuery({
    queryKey: ["wholesale", "master-data", "colors"],
    queryFn: () =>
      fetchAllPages<WholesaleColorWire>(COLORS_URL, session),
  });
  activeSession = session;

  useLoadErrorToast(
    products.isError ||
      suppliers.isError ||
      customers.isError ||
      carriers.isError ||
      feeTypes.isError ||
      productGroups.isError ||
      colors.isError ||
      places.isError,
    "wholesale master data",
  );
  useEffect(() => {
    if (products.data) hydrateProducts(products.data);
  }, [products.data]);
  useEffect(() => {
    if (suppliers.data) hydrateSuppliers(suppliers.data);
  }, [suppliers.data]);
  useEffect(() => {
    if (customers.data) hydrateCustomers(customers.data);
  }, [customers.data]);
  useEffect(() => {
    if (carriers.data) hydrateCarriers(carriers.data);
  }, [carriers.data]);
  useEffect(() => {
    if (places.data) hydratePlaces(places.data);
  }, [places.data]);
  useEffect(() => {
    if (feeTypes.data) hydrateFeeTypes(feeTypes.data);
  }, [feeTypes.data]);
  useEffect(() => {
    if (productGroups.data) hydrateProductGroups(productGroups.data);
  }, [productGroups.data]);
  useEffect(() => {
    if (colors.data) hydrateColors(colors.data);
  }, [colors.data]);
}
