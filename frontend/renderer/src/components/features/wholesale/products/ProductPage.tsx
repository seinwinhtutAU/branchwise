import { WarehouseSelling } from "./WarehouseSelling";
import { DataMigration } from "./DataMigration";
import { useExplainScreen } from "@renderer/components/features/explain/explainContext";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type Session } from "@renderer/lib/auth";
import { fetchJson } from "@renderer/lib/queryClient";
import { useToast } from "@renderer/lib/useToast";
import { hasTextSelection } from "@renderer/lib/selection";
import { cn } from "@renderer/lib/utils";
import { Button } from "@renderer/components/ui/Button";
import { Select } from "@renderer/components/ui/Select";
import {
  ChevronLeftIcon,
  InventoryIcon,
  PencilIcon,
  PlusIcon,
  PurchaseIcon,
  TrashIcon,
} from "@renderer/components/ui/icons";
import { ActionsMenu } from "../shared/ui";
import { DangerConfirmDialog } from "@renderer/components/ui/DangerConfirmDialog";
import {
  createWholesaleProduct,
  deleteWholesaleProduct,
  fetchAllPages,
  getWholesaleProductDeleteImpact,
  setCanonicalWholesaleProduct,
  unlinkWholesaleProduct,
  updateWholesaleProduct,
  uploadWholesaleProductImage,
  deleteWholesaleProductImage,
  setWholesaleProductCoverImage,
  WHOLESALE_INVENTORY_URL,
  WHOLESALE_PRODUCT_ACTIVITY_URL,
  WHOLESALE_PRODUCTS_URL,
  WHOLESALE_STOCK_URL,
  inventoryMovementsFromWire,
  shipmentsFromWire,
  stockRecordsFromWire,
  vouchersFromWire,
  type CustomerOrderWire,
  type InventoryMovementWire,
  type ShipmentWire,
  type StockRecordWire,
  type SupplierVoucherWire,
  type WholesaleProductDeleteImpact,
  type WholesaleProductWire,
} from "@renderer/components/features/wholesale/shared/api";
import {
  WHOLESALE_QUERY_KEYS,
  invalidateWholesale,
  invalidateWholesaleCatalogImpact,
  invalidateWholesaleProducts,
} from "@renderer/components/features/wholesale/shared/queryKeys";
import { type StockRecord } from "@renderer/components/features/wholesale/inventory/stock";
import { formatSets, type Unit, type UnitConversions } from "@renderer/components/features/wholesale/shared/units";
import {
  ALL_TRANSFERS_URL,
  type StockTransfer,
} from "@renderer/components/features/wholesale/vouchers/stockTransfersApi";
import {
  colorPairsForText,
  serializeColorPairs,
  type ColorPairs,
} from "@renderer/components/features/wholesale/inventory/stock";
import {
  GROUP_LABELS,
  type ProductGroup,
  uniqueStockCodes,
} from "@renderer/components/features/wholesale/shared/products";
import { DirectoryHeader } from "@renderer/components/features/wholesale/shared/directory/DirectoryHeader";
import { HistoryTabs } from "@renderer/components/features/wholesale/shared/directory/HistoryTabs";
import { Pagination } from "@renderer/components/features/wholesale/shared/directory/Pagination";
import {
  PanelResizeHandle,
  useDirectoryPanel,
} from "@renderer/components/features/wholesale/shared/directory/PanelResizeHandle";
import {
  DEFAULT_TAB_DATE_FILTER,
  TabDateFilter,
  matchesDateRange,
  type TabDateFilterValue,
} from "@renderer/components/features/wholesale/shared/directory/TabDateFilter";
import { ProductComingInTab } from "./ProductComingInTab";
import { ProductFormModal } from "./ProductFormModal";
import { ProductMergeModal } from "./ProductMergeModal";
import { ProductMovementsTab } from "./ProductMovementsTab";
import { ProductOrdersTab } from "./ProductOrdersTab";
import { ProductStockSummary } from "./ProductStockSummary";
import { ProductGroupSummary } from "../shared/ProductGroupPicker";
import { type ProductDashboardFilter } from "@renderer/components/features/wholesale/shared/dashboardDrilldown";
import { useDelayedDelete } from "@renderer/components/features/wholesale/shared/useDelayedDelete";
import {
  type ProductFilterState,
  DEFAULT_PRODUCT_FILTER,
  dashboardToProductFilter,
  type ProductStockStatus,
  type ProductWarehouseState,
} from "@renderer/components/features/wholesale/shared/directory/filterTypes";
import {
  matchesProductFilter,
  hasProductFilter,
} from "@renderer/components/features/wholesale/shared/directory/filterPredicates";
import { FilterBar } from "@renderer/components/features/wholesale/shared/directory/FilterBar";
import { ProductThumbnail } from "@renderer/components/features/wholesale/shared/ProductThumbnail";
import {
  useHydrateMasterData,
  useWarehousePlaces,
  useNameList,
} from "@renderer/components/features/wholesale/masterData/masterData";

export interface ProductPageItem extends StockRecord {
  product_id?: string;
  product_groups?: string[];
  stock_aliases?: string[];
  recognized_stock_codes?: string[];
  linked_products?: WholesaleProductWire["linked_products"];
  image_url?: string | null;
  image_urls?: string[];
  active?: boolean;
  version_id?: number;
}

function productGroupsOf(product: {
  product_group: ProductGroup;
  product_groups?: string[];
}): string[] {
  return product.product_groups?.filter(Boolean).length
    ? product.product_groups.filter(Boolean)
    : [product.product_group];
}

function productGroupLabel(group: string): string {
  return GROUP_LABELS[group as ProductGroup] ?? group;
}

function primaryProductGroup(groups: string[]): ProductGroup {
  const selected = new Set(groups.map((group) => group.trim().toLowerCase()));
  return (
    (["man", "lady", "child", "other"] as const).find((group) =>
      selected.has(group),
    ) ?? "other"
  );
}

export function ProductPage({
  session,
  canCascadeDelete = false,
  initialStockCode,
  focusToken,
  dashboardFilter,
  onClearDashboardFilter,
  onOpenCustomer,
  onOpenOrder,
  onOpenVoucher,
  onNewPurchase,
}: {
  session: Session;
  canCascadeDelete?: boolean;
  initialStockCode?: string | null;
  /** Changes each time another page asks for a specific product. */
  focusToken?: number;
  dashboardFilter?: {
    filter: ProductDashboardFilter;
    token: number;
  };
  onClearDashboardFilter?: () => void;
  onOpenCustomer?: (customerName: string) => void;
  onOpenOrder?: (orderId: string) => void;
  onOpenVoucher?: (voucherId: string) => void;
  onNewPurchase?: (prefill: { stockCode: string; quantity?: number }) => void;
}): React.JSX.Element {
  // Product groups can be created directly in this page's edit modal.  Unlike an
  // order/voucher record, this page does not go through RecordHost, so it must set
  // the shared master-data session itself before ProductGroupsInput can write.
  useHydrateMasterData(session);
  const warehousePlaces = useWarehousePlaces();
  const queryClient = useQueryClient();
  // Takes part in explain mode; stock figures come from the assistant's wholesale inventory tool.
  useExplainScreen({ tab: null, branchId: null, dateFrom: null, dateTo: null });
  const showToast = useToast();
  const delayedDelete = useDelayedDelete<WholesaleProductWire>();

  const knownProductGroups = useNameList("productGroups");
  const {
    width: productPanelWidth,
    setWidth: setProductPanelWidth,
    collapsed: productPanelCollapsed,
    toggleCollapsed: toggleProductPanelCollapsed,
  } = useDirectoryPanel("products");
  const [searchQuery, setSearchQuery] = useState("");
  const [showInactive, setShowInactive] = useState(false);
  // "" means every warehouse; otherwise one place the product is held.
  const [warehouse, setWarehouse] = useState("");
  const [selectedGroup, setSelectedGroup] = useState("");
  const [detailTab, setDetailTab] = useState<"orders" | "coming" | "movements">(
    "orders",
  );
  const [tabDateFilter, setTabDateFilter] = useState<TabDateFilterValue>(
    DEFAULT_TAB_DATE_FILTER,
  );
  const [ordersPage, setOrdersPage] = useState(1);
  const [comingPage, setComingPage] = useState(1);
  const [movementsPage, setMovementsPage] = useState(1);
  const [selectedStockCode, setSelectedStockCode] = useState<string>(
    initialStockCode ?? "",
  );

  useEffect(() => {
    setOrdersPage(1);
    setComingPage(1);
    setMovementsPage(1);
  }, [selectedStockCode, detailTab, tabDateFilter]);
  const [productFilter, setProductFilter] = useState<ProductFilterState>(
    DEFAULT_PRODUCT_FILTER,
  );
  const [directoryPage, setDirectoryPage] = useState(1);
  const DIRECTORY_PAGE_SIZE = 80;
  const handledDashboardFilterToken = useRef(0);

  // This page now stays open in the background, so a request from elsewhere to look at a
  // specific product arrives as a changed prop rather than as a fresh mount.
  useEffect(() => {
    if (!focusToken || !initialStockCode) return;
    setSelectedStockCode(initialStockCode);
  }, [focusToken, initialStockCode]);

  useEffect(() => {
    if (
      !dashboardFilter ||
      dashboardFilter.token === handledDashboardFilterToken.current
    )
      return;
    handledDashboardFilterToken.current = dashboardFilter.token;
    setProductFilter(dashboardToProductFilter(dashboardFilter.filter));
  }, [dashboardFilter]);

  // Modals state
  const [isAddProductModalOpen, setIsAddProductModalOpen] = useState(false);
  const [isEditProductModalOpen, setIsEditProductModalOpen] = useState(false);
  const [isMergeModalOpen, setIsMergeModalOpen] = useState(false);
  const [pendingDeleteProduct, setPendingDeleteProduct] = useState<ProductPageItem | null>(null);
  const [deleteImpact, setDeleteImpact] = useState<WholesaleProductDeleteImpact | null>(null);
  const [deleteImpactError, setDeleteImpactError] = useState<string | null>(null);
  const [isLoadingDeleteImpact, setIsLoadingDeleteImpact] = useState(false);
  const [isDeletingProduct, setIsDeletingProduct] = useState(false);
  const [mobileShowDetail, setMobileShowDetail] = useState(false);

  // Product form
  const [formStockCode, setFormStockCode] = useState("");
  const [formDescription, setFormDescription] = useState("");
  const [formGroups, setFormGroups] = useState<string[]>([]);
  const [formStockAliases, setFormStockAliases] = useState<string[]>([]);
  const [formDefaultUnit, setFormDefaultUnit] = useState<Unit>("set");
  const [formUnitConversions, setFormUnitConversions] = useState<UnitConversions>({
    pair: 1,
    set: 6,
    dozen: 12,
  });
  const [formSellingPrice, setFormSellingPrice] = useState(0);
  const [formBuyingPrice, setFormBuyingPrice] = useState(0);
  const [formImageFiles, setFormImageFiles] = useState<File[]>([]);
  const [existingImageUrls, setExistingImageUrls] = useState<string[]>([]);
  const [removedImageUrls, setRemovedImageUrls] = useState<string[]>([]);
  const [isSavingProduct, setIsSavingProduct] = useState(false);

  function handleRemoveExistingImage(url: string): void {
    setExistingImageUrls((prev) => prev.filter((item) => item !== url));
    setRemovedImageUrls((prev) => [...prev, url]);
  }

  function handleSetCoverImage(url: string): void {
    setExistingImageUrls((prev) => [url, ...prev.filter((item) => item !== url)]);
  }

  // Queries
  const productsQuery = useQuery({
    // A stock record can outlive its master-data entry. Include inactive
    // products so that record retains the product's real active state.
    queryKey: [...WHOLESALE_QUERY_KEYS.products, "including-inactive"],
    queryFn: () =>
      fetchAllPages<WholesaleProductWire>(
        `${WHOLESALE_PRODUCTS_URL}?active_only=false`,
        session,
      ),
  });

  const allTransfersQuery = useQuery({
    queryKey: [...WHOLESALE_QUERY_KEYS.stock, "transfers", "all"],
    queryFn: () => fetchJson<StockTransfer[]>(ALL_TRANSFERS_URL, session),
  });
  const allTransfers = allTransfersQuery.data ?? [];
  const stockQuery = useQuery({
    queryKey: [
      ...WHOLESALE_QUERY_KEYS.stock,
      showInactive ? "including-inactive" : "active-only",
    ],
    queryFn: () =>
      fetchAllPages<StockRecordWire>(
        `${WHOLESALE_STOCK_URL}${showInactive ? "?include_inactive=true" : ""}`,
        session,
      ),
    select: stockRecordsFromWire,
  });

  const allProducts = useMemo(
    () => productsQuery.data ?? [],
    [productsQuery.data],
  );
  const allStock = useMemo(
    () => stockQuery.data ?? [],
    [stockQuery.data],
  );

  const productMetaMap = useMemo(() => {
    const map = new Map<string, WholesaleProductWire>();
    for (const p of allProducts) {
      if (p?.stock_code) {
        map.set(p.stock_code.toLowerCase(), p);
        for (const code of p.recognized_stock_codes ?? []) {
          map.set(code.toLowerCase(), p);
        }
      }
    }
    return map;
  }, [allProducts]);

  // Merge stock records with product master data
  const productList = useMemo(() => {
    const seenCodes = new Set<string>();
    const list: ProductPageItem[] = [];

    for (const s of allStock) {
      if (!s?.stock_code) continue;
      const codeKey = s.stock_code.toLowerCase();
      seenCodes.add(codeKey);
      const meta = productMetaMap.get(codeKey);
      list.push({
        ...s,
        description: meta?.description || s.description,
        product_id: meta?.product_id,
        product_groups: meta?.product_groups,
        stock_aliases: meta?.stock_aliases,
        recognized_stock_codes: meta?.recognized_stock_codes,
        linked_products: meta?.linked_products,
        image_url: meta?.image_url,
        image_urls: meta?.image_urls,
        version_id: meta?.version_id,
        active: meta ? meta.active : s.active ?? true,
      });
    }

    for (const p of allProducts) {
      if (!p?.stock_code) continue;
      const codeKey = p.stock_code.toLowerCase();
      if (seenCodes.has(codeKey)) continue;
      seenCodes.add(codeKey);
      list.push({
        stock_code: p.stock_code,
        description: p.description ?? "",
        product_group: p.product_group ?? "man",
        product_groups: p.product_groups,
        stock_aliases: p.stock_aliases,
        recognized_stock_codes: p.recognized_stock_codes,
        linked_products: p.linked_products,
        on_hand_pairs: 0,
        allocated_pairs: 0,
        available_pairs: 0,
        at_supplier_pairs: 0,
        in_transit_pairs: 0,
        incoming_pairs: 0,
        customer_ordered_pairs: 0,
        owed_to_customers_pairs: 0,
        delivered_pairs: 0,
        lost_pairs: 0,
        colors: "",
        color_quantities_pairs: {},
        locations: [],
        sources: [],
        voucher_nos: [],
        shipment_nos: [],
        order_nos: [],
        receiving_nos: [],
        status: "active",
        last_activity_on: null,
        has_receiving_history: false,
        product_id: p.product_id,
        image_url: p.image_url,
        image_urls: p.image_urls,
        version_id: p.version_id,
        active: p.active ?? true,
      });
    }

    return list;
  }, [allStock, allProducts, productMetaMap]);

  // The warehouses to pick from: every place any product is held. Picking one makes the
  // list, the numbers and the movements show that warehouse only.
  const allWarehouses = useMemo(
    () =>
      [
        ...new Set([
          ...warehousePlaces,
          ...productList.flatMap((item) =>
            item.locations
              .filter((entry) => entry.is_warehouse !== false)
              .map((entry) => entry.location),
          ),
        ]),
      ].sort((a, b) => a.localeCompare(b)),
    [productList, warehousePlaces],
  );
  function onHandAt(item: ProductPageItem): number {
    if (!warehouse) return item.warehouse_pairs ?? item.on_hand_pairs;
    const loc = item.locations.find((entry) => entry.location === warehouse);
    return loc ? (loc.warehouse_pairs ?? loc.on_hand_pairs) : 0;
  }

  // Filtered product directory
  const filteredStock = useMemo(() => {
    let list = productList;
    if (!showInactive) {
      list = list.filter(
        (s) => s.active !== false && !delayedDelete.isPending(s.stock_code),
      );
    }
    if (warehouse) {
      list = list.filter(
        (s) =>
          (s.locations.find((entry) => entry.location === warehouse)
            ?.on_hand_pairs ?? 0) > 0,
      );
    }
    if (selectedGroup) {
      const targetGroup = selectedGroup.trim().toLowerCase();
      list = list.filter((s) =>
        productGroupsOf(s).some((g) => g.trim().toLowerCase() === targetGroup),
      );
    }
    if (hasProductFilter(productFilter)) {
      list = list.filter((p) => matchesProductFilter(p, productFilter));
    }
    const q = searchQuery.trim().toLowerCase();
    if (q) {
      list = list.filter(
        (s) =>
          (s.stock_code ?? "").toLowerCase().includes(q) ||
          (s.description ?? "").toLowerCase().includes(q) ||
          (s.colors ?? "").toLowerCase().includes(q) ||
          (s.stock_aliases ?? []).some((alias) => alias.toLowerCase().includes(q)) ||
          (s.recognized_stock_codes ?? []).some((code) => code.toLowerCase().includes(q)),
      );
    }
    return list;
  }, [
    productList,
    showInactive,
    delayedDelete,
    searchQuery,
    warehouse,
    selectedGroup,
    productFilter,
  ]);

  const directoryPageCount = Math.max(
    1,
    Math.ceil(filteredStock.length / DIRECTORY_PAGE_SIZE),
  );
  const currentDirectoryPage = Math.min(directoryPage, directoryPageCount);
  const visibleStock = useMemo(
    () =>
      filteredStock.slice(
        (currentDirectoryPage - 1) * DIRECTORY_PAGE_SIZE,
        currentDirectoryPage * DIRECTORY_PAGE_SIZE,
      ),
    [filteredStock, currentDirectoryPage],
  );

  useEffect(() => {
    setDirectoryPage(1);
  }, [searchQuery, warehouse, selectedGroup, showInactive, productFilter]);

  const handledFocusPageToken = useRef(0);
  useEffect(() => {
    if (!focusToken || !initialStockCode) return;
    if (handledFocusPageToken.current === focusToken) return;
    if (filteredStock.length === 0) return;
    const wanted = initialStockCode.trim().toLowerCase();
    const index = filteredStock.findIndex(
      (s) =>
        (s.stock_code ?? "").toLowerCase() === wanted ||
        s.recognized_stock_codes?.some((code) => code.toLowerCase() === wanted),
    );
    handledFocusPageToken.current = focusToken;
    if (index >= 0) {
      setDirectoryPage(Math.floor(index / DIRECTORY_PAGE_SIZE) + 1);
    }
  }, [focusToken, initialStockCode, filteredStock]);

  const activeRecord: ProductPageItem | undefined = useMemo(() => {
    if (selectedStockCode) {
      const match = productList.find(
        (s) =>
          (s.stock_code ?? "").toLowerCase() ===
            selectedStockCode.toLowerCase() ||
          s.recognized_stock_codes?.some(
            (code) => code.toLowerCase() === selectedStockCode.toLowerCase(),
          ),
      );
      if (match) return match;
    }
    return filteredStock[0] || productList[0];
  }, [productList, filteredStock, selectedStockCode]);

  const activeStockCode = activeRecord?.stock_code ?? "";
  // Movements & scoped product activity for active product
  const movementsQuery = useQuery({
    // "v2": rows now carry the order / voucher they open; older cached rows do not.
    queryKey: ["wholesale", "inventory", "movements", "v2", activeStockCode],
    queryFn: () =>
      fetchJson<InventoryMovementWire[]>(
        `${WHOLESALE_INVENTORY_URL}/movements/${encodeURIComponent(activeStockCode)}`,
        session,
      ),
    select: inventoryMovementsFromWire,
    enabled: Boolean(activeStockCode),
  });

  const activityQuery = useQuery({
    queryKey: [...WHOLESALE_QUERY_KEYS.stock, "product-activity", activeStockCode],
    queryFn: () =>
      fetchJson<{
        orders: CustomerOrderWire[];
        vouchers: SupplierVoucherWire[];
        shipments: ShipmentWire[];
      }>(
        `${WHOLESALE_PRODUCT_ACTIVITY_URL}/${encodeURIComponent(activeStockCode)}`,
        session,
      ),
    select: (raw) => ({
      vouchers: vouchersFromWire(raw.vouchers),
      shipments: shipmentsFromWire(raw.shipments),
    }),
    enabled: Boolean(activeStockCode),
  });
  const allVouchers = useMemo(
    () => activityQuery.data?.vouchers ?? [],
    [activityQuery.data],
  );
  const allShipments = useMemo(
    () => activityQuery.data?.shipments ?? [],
    [activityQuery.data],
  );

  // The warehouses this product is held in. Picking one shows what that warehouse has.
  const warehouses = activeRecord?.locations ?? [];
  const place = warehouses.find((entry) => entry.location === warehouse);
  // Warehouse stock is only what is held at a warehouse; goods still at a gate are shown apart.
  const onHandPairs = place
    ? (place.warehouse_pairs ?? place.on_hand_pairs)
    : (activeRecord?.warehouse_pairs ?? activeRecord?.on_hand_pairs ?? 0);
  const atGatePairs = place
    ? (place.at_gate_pairs ?? 0)
    : (activeRecord?.at_gate_pairs ?? 0);
  // Goods moved to a warehouse and not counted there yet: on their way, not in its stock.
  const movingHere = (activeRecord?.moving ?? []).filter(
    (entry) => !place || entry.location === place.location,
  );
  const warehouseColors = (activeRecord?.locations ?? [])
    .filter((entry) => entry.is_warehouse)
    .reduce<ColorPairs>((total, entry) => {
      for (const [color, pairs] of Object.entries(
        colorPairsForText(entry.colors, "set"),
      ))
        total[color] = (total[color] ?? 0) + pairs;
      return total;
    }, {});
  const colorsInStock = place
    ? place.colors
    : activeRecord?.locations.some((entry) => entry.is_warehouse !== undefined)
      ? serializeColorPairs(warehouseColors, 6)
      : serializeColorPairs(activeRecord?.color_quantities_pairs ?? {}, 6);

  // The Movements tab is about the warehouse: stock coming in, going out to customers and
  // set aside for orders. For all warehouses together a move from the gate is the same
  // stock as its Stock In, so it is not listed twice; for one warehouse a move into it is
  // that warehouse's Stock In and a move out is not shown.
  const warehouseMovements = (movementsQuery.data ?? []).filter((m) => {
    // Goods only counted at a gate are not warehouse stock yet, so they are not listed.
    if (m.movement_type === "in" && m.at_warehouse === false) return false;
    if (!place) return m.movement_type !== "transfer_out";
    if (m.movement_type === "transfer_out" || m.movement_type === "allocated")
      return false;
    return m.location === place.location;
  });

  // Customer voucher lines waiting for active product
  const waitingOrders = useMemo(() => {
    if (!activeRecord?.stock_code) return [];
    const activeCodes = new Set(
      (activeRecord.recognized_stock_codes ?? [activeRecord.stock_code]).map(
        (code) => code.toLowerCase(),
      ),
    );
    return allVouchers
      .flatMap((v) => {
        const matchingLines = (v.lines ?? []).filter(
          (l) =>
            (l.customer_name ?? "").trim() !== "" &&
            activeCodes.has((l.stock_code ?? "").toLowerCase()) &&
            l.quantity_pairs > (l.delivered_quantity_pairs ?? 0),
        );
        return matchingLines.map((l) => {
          const allDelivered =
            (l.delivered_quantity_pairs ?? 0) >= l.quantity_pairs;
          const ready =
            (l.received_quantity_pairs ?? 0) >
            (l.delivered_quantity_pairs ?? 0);
          const partial = (l.delivered_quantity_pairs ?? 0) > 0;
          return {
            order_id: v.voucher_id,
            order_no: v.voucher_no,
            customer_id: l.customer_id ?? null,
            customer_name: l.customer_name ?? "",
            customer_phone: "",
            customer_address: "",
            order_date: v.voucher_date,
            order_status: (allDelivered
              ? "fulfilled"
              : ready
                ? "ready_to_deliver"
                : partial
                  ? "partly_delivered"
                  : "waiting_for_stock") as CustomerOrderWire["order_status"],
            total_quantity_pairs: l.quantity_pairs,
            delivered_quantity_pairs: l.delivered_quantity_pairs ?? 0,
            lines: [
              {
                order_line_id: l.voucher_line_id,
                stock_code: l.stock_code,
                display_stock_code: l.display_stock_code,
                description: l.description,
                product_group: l.product_group,
                inventory_groups: l.inventory_groups,
                supplier_name: v.supplier_name,
                color_breakdown: l.color_breakdown,
                unit: l.unit,
                unit_conversions: l.unit_conversions,
                quantity_pairs: l.quantity_pairs,
                allocated_quantity_pairs: l.received_quantity_pairs ?? 0,
                delivered_quantity_pairs: l.delivered_quantity_pairs ?? 0,
                selling_price: l.selling_price ?? 0,
              },
            ],
            payment: { account_id: v.voucher_id, payments: [] },
          };
        });
      });
  }, [allVouchers, activeRecord]);

  // Inbound vouchers for active product
  const inboundVouchers = useMemo(() => {
    if (!activeRecord?.stock_code) return [];
    const activeCodes = new Set(
      (activeRecord.recognized_stock_codes ?? [activeRecord.stock_code]).map(
        (code) => code.toLowerCase(),
      ),
    );
    return allVouchers.filter((v) => {
      return (v.lines ?? []).some(
        (l) =>
          activeCodes.has((l.stock_code ?? "").toLowerCase()) &&
          l.quantity_pairs > (l.received_quantity_pairs ?? 0),
      );
    });
  }, [allVouchers, activeRecord]);

  const detailPageSize = 10;
  const filteredWaitingOrders = useMemo(
    () =>
      waitingOrders.filter((o) =>
        matchesDateRange(o.order_date, tabDateFilter),
      ),
    [waitingOrders, tabDateFilter],
  );
  const filteredInboundVouchers = useMemo(
    () =>
      inboundVouchers.filter((v) =>
        matchesDateRange(v.voucher_date, tabDateFilter),
      ),
    [inboundVouchers, tabDateFilter],
  );
  const filteredWarehouseMovements = useMemo(
    () =>
      warehouseMovements.filter((m) =>
        matchesDateRange(m.moved_on, tabDateFilter),
      ),
    [warehouseMovements, tabDateFilter],
  );

  const ordersPageCount = Math.max(
    1,
    Math.ceil(filteredWaitingOrders.length / detailPageSize),
  );
  const comingPageCount = Math.max(
    1,
    Math.ceil(filteredInboundVouchers.length / detailPageSize),
  );
  const movementsPageCount = Math.max(
    1,
    Math.ceil(filteredWarehouseMovements.length / detailPageSize),
  );
  const currentOrdersPage = Math.min(ordersPage, ordersPageCount);
  const currentComingPage = Math.min(comingPage, comingPageCount);
  const currentMovementsPage = Math.min(movementsPage, movementsPageCount);

  const currentWaitingOrders = filteredWaitingOrders.slice(
    (currentOrdersPage - 1) * detailPageSize,
    currentOrdersPage * detailPageSize,
  );
  const currentInboundVouchers = filteredInboundVouchers.slice(
    (currentComingPage - 1) * detailPageSize,
    currentComingPage * detailPageSize,
  );
  const currentWarehouseMovements = filteredWarehouseMovements.slice(
    (currentMovementsPage - 1) * detailPageSize,
    currentMovementsPage * detailPageSize,
  );

  async function handleCreateProduct(resolvedAliases?: string[]): Promise<void> {
    if (isSavingProduct || !formStockCode.trim()) return;
    if (formGroups.length === 0) {
      showToast("error", "Please select at least one product group.");
      return;
    }
    setIsSavingProduct(true);
    try {
      const created = await createWholesaleProduct(session, {
        stock_code: formStockCode.trim().toUpperCase(),
        description: formDescription.trim(),
        product_group: primaryProductGroup(formGroups),
        product_groups: formGroups,
        stock_aliases: resolvedAliases ?? formStockAliases,
        default_unit: formDefaultUnit,
        default_unit_conversions: formUnitConversions,
        default_selling_price: formSellingPrice,
        default_buying_price: formBuyingPrice,
      });
      if (created?.product_id && formImageFiles.length > 0) {
        for (const file of formImageFiles) {
          try {
            await uploadWholesaleProductImage(
              session,
              created.product_id,
              file,
            );
          } catch {
            showToast("info", "Product created, but some photo uploads failed.");
          }
        }
      }
      await invalidateWholesaleProducts(queryClient);
      showToast("success", `Product ${formStockCode.toUpperCase()} added.`);
      setSelectedStockCode(formStockCode.trim().toUpperCase());
      setIsAddProductModalOpen(false);
      setFormImageFiles([]);
      setExistingImageUrls([]);
      setRemovedImageUrls([]);
      setFormStockAliases([]);
    } catch (err) {
      showToast(
        "error",
        err instanceof Error ? err.message : "Could not add product.",
      );
    } finally {
      setIsSavingProduct(false);
    }
  }

  async function handleUpdateProduct(resolvedAliases?: string[]): Promise<void> {
    if (isSavingProduct || !activeRecord?.product_id) return;
    if (formGroups.length === 0) {
      showToast("error", "Please select at least one product group.");
      return;
    }
    setIsSavingProduct(true);
    try {
      const updated = await updateWholesaleProduct(
        session,
        activeRecord.product_id,
        {
          stock_code: formStockCode.trim().toUpperCase(),
          description: formDescription.trim(),
          product_group: primaryProductGroup(formGroups),
          product_groups: formGroups,
          stock_aliases: resolvedAliases ?? formStockAliases,
          default_unit: formDefaultUnit,
          default_unit_conversions: formUnitConversions,
          default_selling_price: formSellingPrice,
          default_buying_price: formBuyingPrice,
          expected_version: activeRecord.version_id,
        },
      );
      let photoWarning: string | null = null;
      try {
        for (const url of removedImageUrls) {
          await deleteWholesaleProductImage(session, updated.product_id, url);
        }
        for (const file of formImageFiles) {
          await uploadWholesaleProductImage(
            session,
            updated.product_id,
            file,
          );
        }
        if (existingImageUrls[0] && existingImageUrls[0] !== updated.image_url) {
          await setWholesaleProductCoverImage(
            session,
            updated.product_id,
            existingImageUrls[0],
          );
        }
      } catch (photoErr) {
        photoWarning =
          photoErr instanceof Error
            ? `Product ${updated.stock_code} updated, but photo changes failed: ${photoErr.message}`
            : `Product ${updated.stock_code} updated, but some photo changes failed.`;
      }
      await invalidateWholesaleProducts(queryClient);
      setSelectedStockCode(updated.stock_code);
      if (photoWarning) {
        showToast("info", photoWarning);
      } else {
        showToast("success", `Product ${updated.stock_code} updated.`);
      }
      setIsEditProductModalOpen(false);
      setFormImageFiles([]);
      setExistingImageUrls([]);
      setRemovedImageUrls([]);
    } catch (err) {
      showToast(
        "error",
        err instanceof Error ? err.message : "Could not update product.",
      );
    } finally {
      setIsSavingProduct(false);
    }
  }

  function makeStockCodePrimary(alias: string): void {
    const nextPrimary = alias.trim().toUpperCase();
    const previousPrimary = formStockCode.trim().toUpperCase();
    if (!nextPrimary || nextPrimary === previousPrimary) return;
    setFormStockCode(nextPrimary);
    setFormStockAliases([
      ...formStockAliases.filter(
        (entry) => entry.toUpperCase() !== nextPrimary,
      ),
      ...(previousPrimary ? [previousPrimary] : []),
    ]);
  }

  async function handleUnlinkMember(memberProductId: string, memberCode: string): Promise<void> {
    if (!activeRecord?.product_id) return;
    try {
      const updated = await unlinkWholesaleProduct(
        session,
        activeRecord.product_id,
        memberProductId,
      );
      await invalidateWholesaleCatalogImpact(queryClient);
      setSelectedStockCode(updated.stock_code);
      showToast("success", `Unlinked ${memberCode} from ${updated.stock_code}.`);
    } catch (err) {
      showToast(
        "error",
        err instanceof Error ? err.message : "Could not unlink product.",
      );
    }
  }

  async function handleSetCanonicalMember(memberProductId: string, memberCode: string): Promise<void> {
    if (!activeRecord?.product_id) return;
    try {
      const updated = await setCanonicalWholesaleProduct(
        session,
        activeRecord.product_id,
        memberProductId,
      );
      await invalidateWholesaleCatalogImpact(queryClient);
      setSelectedStockCode(updated.stock_code);
      showToast("success", `${memberCode} is now the main catalog card.`);
    } catch (err) {
      showToast(
        "error",
        err instanceof Error ? err.message : "Could not update main linked product.",
      );
    }
  }

  async function openDeleteModal(record: ProductPageItem): Promise<void> {
    if (!record.product_id) return;
    setPendingDeleteProduct(record);
    setDeleteImpact(null);
    setDeleteImpactError(null);
    setIsLoadingDeleteImpact(true);
    try {
      const impact = await getWholesaleProductDeleteImpact(session, record.product_id);
      setDeleteImpact(impact);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not inspect delete impact.";
      setDeleteImpactError(msg);
      showToast("error", msg);
    } finally {
      setIsLoadingDeleteImpact(false);
    }
  }

  function handleToggleActiveProduct(record: ProductPageItem): void {
    const isCurrentlyActive = record.active !== false;
    const prodMeta = productMetaMap.get(record.stock_code.toLowerCase());

    if (isCurrentlyActive && prodMeta) {
      delayedDelete.scheduleDelete({
        id: record.stock_code,
        item: prodMeta,
        label: `Product ${record.stock_code}`,
        onDelete: async (item) => {
          await updateWholesaleProduct(session, item.product_id, {
            active: false,
          });
          await invalidateWholesaleProducts(queryClient);
        },
      });
    } else if (record.product_id) {
      void (async () => {
        try {
          await updateWholesaleProduct(session, record.product_id!, {
            active: true,
          });
          await invalidateWholesaleProducts(queryClient);
          showToast("success", `Reactivated ${record.stock_code}`);
        } catch (err) {
          showToast(
            "error",
            err instanceof Error
              ? err.message
              : "Could not reactivate product.",
          );
        }
      })();
    }
  }

  async function handlePurgeProduct(): Promise<void> {
    if (isDeletingProduct || !pendingDeleteProduct?.product_id || deleteImpactError) return;
    const cascade = Boolean(canCascadeDelete && deleteImpact && !deleteImpact.can_delete);
    setIsDeletingProduct(true);
    try {
      await deleteWholesaleProduct(session, pendingDeleteProduct.product_id, cascade);
      await (cascade
        ? invalidateWholesale(queryClient)
        : invalidateWholesaleProducts(queryClient));
      showToast(
        "success",
        cascade
          ? `Product ${pendingDeleteProduct.stock_code} and all related records were deleted.`
          : `Product ${pendingDeleteProduct.stock_code} was completely deleted.`,
      );
      setSelectedStockCode("");
      setMobileShowDetail(false);
      setPendingDeleteProduct(null);
      setDeleteImpact(null);
      setDeleteImpactError(null);
    } catch (err) {
      showToast(
        "error",
        err instanceof Error ? err.message : "Could not delete product.",
      );
    } finally {
      setIsDeletingProduct(false);
    }
  }

  return (
    <div className="-mx-3.5 -mt-3 flex h-[calc(100vh-4.25rem)] overflow-hidden rounded-br-2xl border-y border-r border-border bg-bg-base text-text-primary shadow-sm sm:-mx-4.5 sm:-mt-3.5 sm:h-[calc(100vh-4.125rem)]">
      {/* Left Sidebar: Products */}
      <div
        className={cn(
          "flex shrink-0 flex-col overflow-hidden border-r-2 border-border bg-bg-subtle w-full md:w-[var(--panel-w)]",
          mobileShowDetail ? "hidden md:flex" : "flex",
          productPanelCollapsed && "md:hidden",
        )}
        style={{ "--panel-w": `${productPanelWidth}px` } as React.CSSProperties}
      >
        <DirectoryHeader
          icon={<InventoryIcon className="h-5 w-5 text-brand" />}
          title="Products"
          searchPlaceholder="Search code or product…"
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          showInactive={showInactive}
          onShowInactiveChange={setShowInactive}
          inactiveLabel="Inactive"
          onNew={() => {
            setFormStockCode("");
            setFormDescription("");
            setFormGroups([]);
            setFormStockAliases([]);
            setFormDefaultUnit("set");
            setFormUnitConversions({ pair: 1, set: 6, dozen: 12 });
            setFormSellingPrice(0);
            setFormBuyingPrice(0);
            setFormImageFiles([]);
            setExistingImageUrls([]);
            setRemovedImageUrls([]);
            setIsAddProductModalOpen(true);
          }}
        >
          <div className="mb-2 flex gap-2"><DataMigration session={session} /><WarehouseSelling session={session} /></div>
          <div className="space-y-2">
            <div className="grid grid-cols-2 gap-1.5">
              <Select
                size="sm"
                aria-label="Place"
                value={warehouse}
                onChange={(event) => setWarehouse(event.target.value)}
              >
                <option value="">All places</option>
                {allWarehouses.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </Select>
              <Select
                size="sm"
                aria-label="Product group"
                value={selectedGroup}
                onChange={(event) => setSelectedGroup(event.target.value)}
              >
                <option value="">All groups</option>
                {knownProductGroups.map((name) => (
                  <option key={name} value={name}>
                    {productGroupLabel(name)}
                  </option>
                ))}
              </Select>
            </div>

            <FilterBar
              category1={{
                label: "Stock status",
                options: [
                  { id: "at_supplier", label: "At supplier" },
                  { id: "on_the_way", label: "On the way" },
                  { id: "at_receiving_gate", label: "At receiving gate" },
                  { id: "in_warehouse", label: "In warehouse" },
                ],
                selected: productFilter.stockStatus,
                onChange: (selected) =>
                  setProductFilter((prev) => ({
                    ...prev,
                    stockStatus: selected as ProductStockStatus[],
                  })),
              }}
              category2={{
                label: "Warehouse state",
                options: [
                  { id: "allocated", label: "Customer needs" },
                  { id: "available", label: "Free stock" },
                ],
                selected: productFilter.warehouseState,
                onChange: (selected) =>
                  setProductFilter((prev) => ({
                    ...prev,
                    warehouseState: selected as ProductWarehouseState[],
                  })),
              }}
              onClearAll={() => {
                setSearchQuery("");
                setWarehouse("");
                setSelectedGroup("");
                setProductFilter(DEFAULT_PRODUCT_FILTER);
                onClearDashboardFilter?.();
              }}
              resultCountText={`${filteredStock.length} ${filteredStock.length === 1 ? "product" : "products"}`}
            />
          </div>
        </DirectoryHeader>

        {/* Directory List */}
        <div className="flex-1 overflow-y-auto divide-y divide-border/60">
          {productsQuery.isLoading || stockQuery.isLoading ? (
            <div className="p-8 text-center text-xs text-text-muted">
              Loading products...
            </div>
          ) : productsQuery.isError || stockQuery.isError ? (
            <div className="p-8 text-center text-xs text-error space-y-2">
              <p>Could not load product catalog.</p>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  void productsQuery.refetch();
                  void stockQuery.refetch();
                }}
                className="h-7 text-xs"
              >
                Retry
              </Button>
            </div>
          ) : filteredStock.length === 0 ? (
            <div className="p-8 text-center text-xs text-text-muted space-y-2">
              <p>
                {searchQuery || warehouse || selectedGroup || hasProductFilter(productFilter)
                  ? "No matching products"
                  : "No products"}
              </p>
              {(hasProductFilter(productFilter) || searchQuery || warehouse || selectedGroup) && (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setSearchQuery("");
                    setWarehouse("");
                    setSelectedGroup("");
                    setProductFilter(DEFAULT_PRODUCT_FILTER);
                    onClearDashboardFilter?.();
                  }}
                  className="h-7 text-xs"
                >
                  Clear filters
                </Button>
              )}
            </div>
          ) : (
            visibleStock.map((item) => {
              const isSelected =
                (activeRecord?.stock_code ?? "").toLowerCase() ===
                (item.stock_code ?? "").toLowerCase();
              const isPendingDelete = delayedDelete.isPending(item.stock_code);
              const isInactive = item.active === false || isPendingDelete;

              return (
                <div
                  key={item.stock_code}
                  role="button"
                  tabIndex={0}
                  onClick={() => {
                    if (hasTextSelection()) return;
                    setSelectedStockCode(item.stock_code);
                    setMobileShowDetail(true);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setSelectedStockCode(item.stock_code);
                      setMobileShowDetail(true);
                    }
                  }}
                  className={cn(
                    "group relative cursor-pointer space-y-1 px-3.5 py-4 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand",
                    isSelected ? "bg-brand-subtle" : "hover:bg-brand-subtle",
                    isInactive && "opacity-60",
                  )}
                >
                  <span
                    className={cn(
                      "absolute inset-y-3 left-0 w-1 bg-brand transition-opacity",
                      isSelected
                        ? "opacity-100"
                        : "opacity-0 group-hover:opacity-100",
                    )}
                  />
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <ProductThumbnail
                        stockCode={item.stock_code}
                        imageUrl={item.image_url}
                        imageUrls={item.image_urls}
                        size="md"
                        clickable={Boolean(item.product_id)}
                      />
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span
                            className={cn(
                              "select-text font-bold font-mono text-sm",
                              isSelected ? "text-brand" : "text-text-primary",
                              isInactive && "line-through text-text-muted",
                            )}
                          >
                            {item.stock_code}
                          </span>
                          {(item.stock_aliases?.length ?? 0) > 0 && (
                            <span
                              className="rounded bg-bg-subtle px-1.5 py-0.5 text-[10px] font-semibold text-text-muted"
                              title={`Aliases: ${item.stock_aliases?.join(" · ")}`}
                            >
                              +{item.stock_aliases?.length} codes
                            </span>
                          )}
                          {isInactive && (
                            <span className="rounded bg-bg-raised px-1 py-0.2 text-[10px] text-text-muted">
                              Inactive
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                    <span
                      className={cn(
                        "font-bold tabular-nums text-[11px] px-1.5 py-0.5 rounded shrink-0",
                        onHandAt(item) > 0
                          ? "bg-success-subtle text-success"
                          : "bg-bg-subtle text-text-muted",
                      )}
                    >
                      {formatSets(onHandAt(item))}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-text-muted text-[11px] pl-[42px]">
                    <span className="truncate max-w-[150px]">
                      {item.description}
                    </span>
                    <span className="truncate">
                      {productGroupsOf(item).map(productGroupLabel).join(" · ")}
                    </span>
                  </div>
                </div>
              );
            })
          )}
        </div>
        {directoryPageCount > 1 && (
          <div className="shrink-0 border-t border-border/60 bg-bg-base/70 px-3.5 pb-2.5">
            <Pagination
              page={currentDirectoryPage}
              pageCount={directoryPageCount}
              onPageChange={setDirectoryPage}
            />
          </div>
        )}
      </div>

      <div className="hidden md:contents">
        <PanelResizeHandle
          label="Resize product panel"
          width={productPanelWidth}
          onWidthChange={setProductPanelWidth}
          collapsed={productPanelCollapsed}
          onToggleCollapse={toggleProductPanelCollapsed}
        />
      </div>

      {/* Right Main Pane: Product Stock & Operations */}
      {activeRecord ? (
        <div
          className={cn(
            "min-w-0 flex-1 flex-col overflow-hidden bg-bg-base",
            mobileShowDetail ? "flex" : "hidden md:flex",
          )}
        >
          {/* Header */}
          <header
            data-explain=""
            className="flex flex-wrap items-start justify-between gap-4 border-b border-border/60 bg-bg-raised/30 px-4 py-4 md:px-6 md:py-5"
          >
            <div className="flex min-w-0 flex-1 items-center gap-3 md:gap-4">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => setMobileShowDetail(false)}
                className="md:hidden shrink-0 px-2"
                aria-label="Back to products"
              >
                <ChevronLeftIcon className="h-4 w-4" />
              </Button>
              <ProductThumbnail
                stockCode={activeRecord.stock_code}
                imageUrl={activeRecord.image_url}
                imageUrls={activeRecord.image_urls}
                alt={activeRecord.stock_code}
                size="lg"
                clickable={Boolean(activeRecord.product_id)}
              />
              <div>
                <div className="flex min-w-0 items-center gap-3">
                  <div className="flex min-w-0 items-center gap-2">
                    <h1 className="shrink-0 text-xl font-bold font-mono text-text-primary">
                      {activeRecord.stock_code}
                    </h1>
                    <ProductGroupSummary groups={productGroupsOf(activeRecord).map(productGroupLabel)} />
                  </div>
                  {activeRecord.active === false && (
                    <span className="rounded-full bg-bg-raised px-2.5 py-0.5 text-xs font-semibold uppercase text-text-muted">
                      Inactive
                    </span>
                  )}
                </div>
                <p className="text-sm text-text-secondary mt-0.5">
                  {activeRecord.description}
                </p>
                {(activeRecord.stock_aliases?.length ?? 0) > 0 && (
                  <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-text-muted">
                    <span>Alias codes</span>
                    {activeRecord.stock_aliases?.map((alias) => (
                      <span
                        key={alias}
                        className="rounded-full bg-bg-subtle px-2 py-0.5 font-mono font-semibold text-text-secondary"
                      >
                        {alias}
                      </span>
                    ))}
                  </div>
                )}
                {(activeRecord.linked_products?.length ?? 0) > 0 && (
                  <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-text-muted">
                    <span>Linked products</span>
                    {activeRecord.linked_products?.map((product) => (
                      <span
                        key={product.product_id}
                        className="inline-flex items-center gap-1 rounded-full border border-brand/25 bg-brand-subtle px-2 py-0.5 font-mono font-semibold text-brand"
                        title={product.stock_aliases?.join(" · ")}
                      >
                        <span>{product.stock_code}</span>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() =>
                            void handleSetCanonicalMember(
                              product.product_id,
                              product.stock_code,
                            )
                          }
                          className="h-4 px-1 text-[10px] font-sans"
                          title={`Make ${product.stock_code} the main product card`}
                        >
                          Make main
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() =>
                            void handleUnlinkMember(
                              product.product_id,
                              product.stock_code,
                            )
                          }
                          className="h-4 px-1 text-[10px] font-sans text-error"
                          title={`Unlink ${product.stock_code} into its own catalog entry`}
                        >
                          Unlink
                        </Button>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Quick Actions */}
            <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
              {activeRecord.product_id && (
                <ActionsMenu
                  ariaLabel={`Actions for ${activeRecord.stock_code}`}
                  items={[
                    {
                      key: "edit",
                      label: "Edit product",
                      icon: <PencilIcon className="w-4 h-4" />,
                      onSelect: () => {
                        const meta = productMetaMap.get(
                          activeRecord.stock_code.toLowerCase(),
                        );
                        setFormStockCode(activeRecord.stock_code);
                        setFormDescription(activeRecord.description);
                        setFormGroups(productGroupsOf(activeRecord));
                        setFormStockAliases(meta?.stock_aliases ?? []);
                        setFormDefaultUnit(meta?.default_unit ?? "set");
                        setFormUnitConversions(
                          meta?.default_unit_conversions ?? {
                            pair: 1,
                            set: 6,
                            dozen: 12,
                          },
                        );
                        setFormSellingPrice(meta?.default_selling_price ?? 0);
                        setFormBuyingPrice(meta?.default_buying_price ?? 0);
                        const existing = meta?.image_urls && meta.image_urls.length > 0
                          ? meta.image_urls
                          : activeRecord.image_urls && activeRecord.image_urls.length > 0
                            ? activeRecord.image_urls
                            : activeRecord.image_url
                              ? [activeRecord.image_url]
                              : [];
                        setExistingImageUrls(existing);
                        setFormImageFiles([]);
                        setRemovedImageUrls([]);
                        setIsEditProductModalOpen(true);
                      },
                    },
                    {
                      key: "merge",
                      label: "Same product",
                      icon: <PlusIcon className="w-4 h-4" />,
                      onSelect: () => setIsMergeModalOpen(true),
                    },
                    {
                      key: "toggle-active",
                      label:
                        activeRecord.active !== false
                          ? "Deactivate"
                          : "Reactivate",
                      onSelect: () => handleToggleActiveProduct(activeRecord),
                    },
                    {
                      key: "delete",
                      label: "Delete",
                      icon: <TrashIcon className="w-4 h-4" />,
                      danger: true,
                      onSelect: () => void openDeleteModal(activeRecord),
                    },
                  ]}
                />
              )}

              <Button
                size="sm"
                variant="primary"
                onClick={() =>
                  onNewPurchase?.({ stockCode: activeRecord.stock_code })
                }
                disabled={activeRecord.active === false}
                title={
                  activeRecord.active === false
                    ? "Cannot create voucher for deactivated product"
                    : undefined
                }
                className="bg-brand text-white hover:bg-brand/90 font-bold text-xs gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <PurchaseIcon className="w-4 h-4" />
                New voucher
              </Button>
            </div>
          </header>

          <ProductStockSummary
            record={activeRecord}
            onHandPairs={onHandPairs}
            atGatePairs={atGatePairs}
            colorsInStock={colorsInStock}
            movingHere={movingHere}
            inOnePlace={Boolean(place)}
          />
          <div className="mx-6 border-b border-border/60" />

          <div className="flex-1 overflow-y-auto px-6 pb-6 pt-2">
            <HistoryTabs
              ariaLabel="Product activity"
              idPrefix="product-activity-tab"
              panelId="product-activity-panel"
              tabs={[
                {
                  id: "orders",
                  label: "Waiting customers",
                  count: filteredWaitingOrders.length,
                },
                {
                  id: "coming",
                  label: "Coming in",
                  count: filteredInboundVouchers.length,
                },
                {
                  id: "movements",
                  label: "Movements",
                  count: filteredWarehouseMovements.length,
                },
              ]}
              active={detailTab}
              onChange={setDetailTab}
              right={
                <TabDateFilter
                  value={tabDateFilter}
                  onChange={setTabDateFilter}
                />
              }
            />
            <div id="product-activity-panel" role="tabpanel" className="pt-4">
              {detailTab === "orders" && (
                <>
                  <ProductOrdersTab
                    stockCode={activeRecord.stock_code}
                    orders={currentWaitingOrders}
                    onOpenCustomer={onOpenCustomer}
                    onOpenOrder={(id) => onOpenVoucher?.(id)}
                  />
                  <Pagination
                    page={currentOrdersPage}
                    pageCount={ordersPageCount}
                    onPageChange={setOrdersPage}
                  />
                </>
              )}

              {detailTab === "coming" && (
                <>
                  <ProductComingInTab
                    stockCode={activeRecord.stock_code}
                    vouchers={currentInboundVouchers}
                    shipments={allShipments}
                    transfers={allTransfers}
                    onOpenVoucher={onOpenVoucher}
                  />
                  <Pagination
                    page={currentComingPage}
                    pageCount={comingPageCount}
                    onPageChange={setComingPage}
                  />
                </>
              )}

              {detailTab === "movements" && (
                <>
                  <ProductMovementsTab
                    loading={movementsQuery.isLoading}
                    movements={currentWarehouseMovements}
                    vouchers={allVouchers}
                    onOpenOrder={onOpenOrder}
                    onOpenVoucher={onOpenVoucher}
                  />
                  <Pagination
                    page={currentMovementsPage}
                    pageCount={movementsPageCount}
                    onPageChange={setMovementsPage}
                  />
                </>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div className="flex min-w-0 flex-1 items-center justify-center bg-bg-base p-8 text-center text-xs text-text-muted">
          Select a product to view stock, customer orders, and movements.
        </div>
      )}

      {/* Add / Edit Product Modal — one dialog, same shell and footer either way;
          only the stock code field, title, and submit label change with the mode. */}
      {(isAddProductModalOpen || (isEditProductModalOpen && activeRecord)) && (
        <ProductFormModal
          isEdit={isEditProductModalOpen}
          stockCode={formStockCode}
          setStockCode={setFormStockCode}
          description={formDescription}
          setDescription={setFormDescription}
          groups={formGroups}
          setGroups={setFormGroups}
          stockAliases={formStockAliases}
          setStockAliases={setFormStockAliases}
          onMakeStockCodePrimary={
            isEditProductModalOpen ? makeStockCodePrimary : undefined
          }
          currentProductId={
            isEditProductModalOpen ? activeRecord?.product_id : undefined
          }
          knownStockCodes={allProducts.flatMap((product) =>
            uniqueStockCodes([
              product.stock_code,
              ...(product.recognized_stock_codes ?? []),
              ...(product.stock_aliases ?? []),
            ]).map((code) => ({
              code,
              productId: product.product_id,
              productLabel: product.stock_code,
            })),
          )}
          defaultUnit={formDefaultUnit}
          setDefaultUnit={setFormDefaultUnit}
          unitConversions={formUnitConversions}
          setUnitConversions={setFormUnitConversions}
          sellingPrice={formSellingPrice}
          setSellingPrice={setFormSellingPrice}
          buyingPrice={formBuyingPrice}
          setBuyingPrice={setFormBuyingPrice}
          existingImageUrls={existingImageUrls}
          onRemoveExistingImage={handleRemoveExistingImage}
          onSetCoverImage={handleSetCoverImage}
          newImageFiles={formImageFiles}
          setNewImageFiles={setFormImageFiles}
          saving={isSavingProduct}
          onSave={
            isEditProductModalOpen ? handleUpdateProduct : handleCreateProduct
          }
          onClose={() => {
            setIsAddProductModalOpen(false);
            setIsEditProductModalOpen(false);
            setFormImageFiles([]);
            setExistingImageUrls([]);
            setRemovedImageUrls([]);
            setFormStockAliases([]);
          }}
        />
      )}

      {isMergeModalOpen && activeRecord?.product_id && (() => {
        const sourceMeta = productMetaMap.get(activeRecord.stock_code.toLowerCase());
        if (!sourceMeta) return null;
        return (
          <ProductMergeModal
            sourceProduct={sourceMeta}
            candidates={allProducts}
            session={session}
            onCompleted={async (result) => {
              await invalidateWholesaleCatalogImpact(queryClient);
              setSelectedStockCode(result.stock_code);
            }}
            onClose={() => setIsMergeModalOpen(false)}
          />
        );
      })()}

      {pendingDeleteProduct && (() => {
        const willCascadeProduct = Boolean(
          canCascadeDelete && deleteImpact && !deleteImpact.can_delete,
        );
        return (
          <DangerConfirmDialog
            isOpen={Boolean(pendingDeleteProduct)}
            title={`Permanently delete product ${pendingDeleteProduct.stock_code}`}
            description={
              isLoadingDeleteImpact
                ? "Checking whether any transactions reference this product..."
                : willCascadeProduct
                  ? `This will permanently delete "${pendingDeleteProduct.stock_code}" along with all referencing transaction lines, stock movements, receivings, transfers, write-offs, photos, and aliases listed below. Single-product orders/vouchers will also be removed; multi-product documents will keep their other items.`
                  : deleteImpact && !deleteImpact.can_delete
                    ? `Cannot permanently delete "${pendingDeleteProduct.stock_code}" because ${deleteImpact.reason}. You can deactivate it instead so historical records stay intact.`
                    : `Are you sure you want to completely delete "${pendingDeleteProduct.stock_code}"? This product has never been used in any business transactions.`
            }
            impactTitle="Affected Records & Master Data"
            impactItems={[
              {
                label: "Product Record",
                count: pendingDeleteProduct.stock_code,
                detail: pendingDeleteProduct.description || "Primary product entry",
                severity: "danger",
              },
              ...(deleteImpact
                ? Object.entries(deleteImpact.counts)
                    .filter(([, count]) => count > 0)
                    .map(([key, count]) => ({
                      label: key.replace(/_/g, " "),
                      count,
                      detail: willCascadeProduct
                        ? "Referencing rows will be permanently deleted"
                        : "Existing references block permanent deletion",
                      severity: (willCascadeProduct ? "danger" : "warning") as "danger" | "warning",
                    }))
                : []),
              ...((pendingDeleteProduct.stock_aliases?.length ?? 0) > 0
                ? [
                    {
                      label: "Product Aliases",
                      count: pendingDeleteProduct.stock_aliases?.length ?? 0,
                      detail: (pendingDeleteProduct.stock_aliases ?? []).join(", "),
                      severity: "danger" as const,
                    },
                  ]
                : []),
              ...((pendingDeleteProduct.image_urls?.length ?? 0) > 0
                ? [
                    {
                      label: "Product Photos (Disk/Cloud Storage)",
                      count: pendingDeleteProduct.image_urls?.length ?? 1,
                      detail: "Image files will be permanently purged from disk",
                      severity: "danger" as const,
                    },
                  ]
                : []),
            ]}
            blockingMessage={
              deleteImpactError
                ? `Could not verify product references: ${deleteImpactError}`
                : !canCascadeDelete && deleteImpact && !deleteImpact.can_delete
                  ? `Cannot delete permanently: ${deleteImpact.reason}. Use Deactivate instead.`
                  : null
            }
            expectedMatch={pendingDeleteProduct.stock_code}
            typeInstruction={`To confirm permanent deletion, please type "${pendingDeleteProduct.stock_code}" in the box below:`}
            confirmLabel={
              willCascadeProduct
                ? "Delete Product & All Records"
                : "Permanently Delete"
            }
            loading={isDeletingProduct || isLoadingDeleteImpact}
            onConfirm={handlePurgeProduct}
            onCancel={() => {
              setPendingDeleteProduct(null);
              setDeleteImpact(null);
              setDeleteImpactError(null);
            }}
          />
        );
      })()}
    </div>
  );
}
export default ProductPage;
