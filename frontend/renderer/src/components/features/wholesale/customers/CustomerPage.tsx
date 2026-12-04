import { useExplainScreen } from "@renderer/components/features/explain/explainContext";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { type Session } from "@renderer/lib/auth";
import { fetchJson } from "@renderer/lib/queryClient";
import { useWholesaleQuery } from "@renderer/components/features/wholesale/shared/useWholesaleQuery";
import { useToast } from "@renderer/lib/useToast";
import { hasTextSelection } from "@renderer/lib/selection";
import { cn } from "@renderer/lib/utils";
import { Button } from "@renderer/components/ui/Button";
import { Modal } from "@renderer/components/ui/Modal";
import { Pill } from "@renderer/components/ui/Pill";
import { Select } from "@renderer/components/ui/Select";
import {
  TableContainer,
  Tbody,
  Td,
  Th,
  Thead,
  Tr,
} from "@renderer/components/ui/Table";
import {
  ChevronLeftIcon,
  PencilIcon,
  PlusIcon,
  SearchIcon,
  TrashIcon,
  TruckIcon,
  UsersIcon,
} from "@renderer/components/ui/icons";
import { ActionsMenu } from "../shared/ui";
import { DangerConfirmDialog } from "@renderer/components/ui/DangerConfirmDialog";
import {
  CUSTOMERS_URL,
  SUPPLIER_VOUCHERS_URL,
  createWholesaleCustomer,
  deleteWholesaleCustomer,
  getWholesaleCustomerDeleteImpact,
  updateWholesaleCustomer,
  vouchersFromWire,
  type SupplierVoucherWire,
  type WholesaleCustomerDeleteImpact,
  type WholesaleCustomerWire,
} from "@renderer/components/features/wholesale/shared/api";
import { type SupplierVoucher } from "@renderer/components/features/wholesale/vouchers/supplierVouchers";
import {
  WHOLESALE_QUERY_KEYS,
  invalidateWholesale,
  invalidateWholesaleCustomers,
} from "@renderer/components/features/wholesale/shared/queryKeys";
import {
  buildCustomerDateOrders,
  buildDeliveredColorsByVoucherLine,
  buildWarehouseStockByCode,
  buildWarehouseStockColorPool,
  computeCustomerLeftToCollect,
  computeCustomerOverview,
  customerDeliverableLines,
  matchReadyPairsByColor,
  remainingLineColorPairs,
  type CustomerDateOrder,
} from "./customerDateOrders";
import {
  serializeColorPairs,
  type StockRecord,
} from "@renderer/components/features/wholesale/inventory/stock";
import { canonicalStockCode, hydrateCustomers, useHydrateMasterData } from "@renderer/components/features/wholesale/masterData/masterData";
import {
  listCustomerDeliveries,
  listCustomerPayments,
  type CustomerPaymentWire,
  type VoucherDelivery,
} from "@renderer/components/features/wholesale/vouchers/supplierVouchersApi";
import { CustomerDeliveriesList } from "./CustomerDeliveriesList";
import { ChipsWithTotal } from "@renderer/components/features/wholesale/shared/ChipsWithTotal";
import { ProductCell } from "@renderer/components/features/wholesale/shared/ProductCell";
import {
  GROUP_LABELS,
  type ProductGroup,
} from "@renderer/components/features/wholesale/shared/products";
import {
  formatKyat,
  groupByDateDescending,
} from "@renderer/components/features/wholesale/shared/shared";
import { formatSets } from "@renderer/components/features/wholesale/shared/units";
import { ContactFormModal } from "@renderer/components/features/wholesale/shared/directory/ContactFormModal";
import { DirectoryHeader } from "@renderer/components/features/wholesale/shared/directory/DirectoryHeader";
import { DirectoryRow } from "@renderer/components/features/wholesale/shared/directory/DirectoryRow";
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
import { useDelayedDelete } from "@renderer/components/features/wholesale/shared/useDelayedDelete";
import { type CustomerDashboardFilter } from "@renderer/components/features/wholesale/shared/dashboardDrilldown";
import {
  type CustomerFilterState,
  DEFAULT_CUSTOMER_FILTER,
  dashboardToCustomerFilter,
  type CustomerOrderStatus,
  type CustomerPaymentStatus,
} from "@renderer/components/features/wholesale/shared/directory/filterTypes";
import {
  hasCustomerFilter,
  matchesCustomerFilter,
  matchesCustomerSearch,
  matchingStockCodesForCustomer,
} from "@renderer/components/features/wholesale/shared/directory/filterPredicates";
import { FilterBar } from "@renderer/components/features/wholesale/shared/directory/FilterBar";

export const ALL_CUSTOMERS_KEY = "__ALL_CUSTOMERS__";

export interface CustomerListItem {
  id?: string;
  name: string;
  phone: string;
  address: string;
  active: boolean;
  totalOrders: number;
  totalSpent: number;
  balanceDue: number;
  hasPaymentDue: boolean;
  /** Any open order with money still outstanding; mirrors Dashboard's Left to collect. */
  hasOpenBalance: boolean;
}


export function CustomerPage({
  session,
  canCascadeDelete = false,
  initialCustomerName,
  focusToken,
  dashboardFilter,
  onClearDashboardFilter,
  onOpenCustomerDeliver,
  onOpenOrder,
}: {
  session: Session;
  canCascadeDelete?: boolean;
  initialCustomerName?: string | null;
  /** Changes each time another page asks for a specific customer. */
  focusToken?: number;
  /** A Dashboard summary can open this directory with an operational filter already applied. */
  dashboardFilter?: {
    filter: CustomerDashboardFilter;
    customerName?: string;
    token: number;
  };
  onClearDashboardFilter?: () => void;
  onOpenCustomerDeliver?: (
    customerName: string,
    orderDate?: string | null,
    tab?: "items" | "deliveries",
    deliveryBatchKey?: string | null,
  ) => void;
  onOpenOrder?: (orderId: string, tab?: "payments") => void;
}): React.JSX.Element {
  const queryClient = useQueryClient();
  useHydrateMasterData(session);
  // Takes part in explain mode; what a customer owes comes from the assistant's customers-owing tool.
  useExplainScreen({ tab: null, branchId: null, dateFrom: null, dateTo: null });
  const showToast = useToast();
  const delayedDelete = useDelayedDelete<CustomerListItem>();

  const {
    width: customerPanelWidth,
    setWidth: setCustomerPanelWidth,
    collapsed: customerPanelCollapsed,
    toggleCollapsed: toggleCustomerPanelCollapsed,
  } = useDirectoryPanel("customers");
  const [searchQuery, setSearchQuery] = useState("");
  const [showInactive, setShowInactive] = useState(false);
  const [selectedCustomerName, setSelectedCustomerName] = useState<string>(
    initialCustomerName ?? ALL_CUSTOMERS_KEY,
  );
  const [customerFilter, setCustomerFilter] = useState<CustomerFilterState>(
    DEFAULT_CUSTOMER_FILTER,
  );
  const handledDashboardFilterToken = useRef(0);
  const [activeHistoryTab, setActiveHistoryTab] = useState<
    "not_fulfilled" | "deliveries"
  >("not_fulfilled");
  const [tabDateFilter, setTabDateFilter] = useState<TabDateFilterValue>(
    DEFAULT_TAB_DATE_FILTER,
  );
  const [toSellStatusFilter, setToSellStatusFilter] = useState<
    "all" | "ready" | "partly_ready" | "waiting"
  >("all");
  const [detailSearchQuery, setDetailSearchQuery] = useState("");
  const [toDeliverPage, setToDeliverPage] = useState(1);
  const [deliveriesPage, setDeliveriesPage] = useState(1);

  useEffect(() => {
    setDetailSearchQuery("");
  }, [selectedCustomerName]);

  useEffect(() => {
    setToDeliverPage(1);
    setDeliveriesPage(1);
  }, [
    selectedCustomerName,
    activeHistoryTab,
    tabDateFilter,
    toSellStatusFilter,
    detailSearchQuery,
  ]);

  // This page now stays open in the background, so a request from elsewhere to look at a
  // specific customer arrives as a changed prop rather than as a fresh mount.
  useEffect(() => {
    if (!focusToken || !initialCustomerName) return;
    setSelectedCustomerName(initialCustomerName);
  }, [focusToken, initialCustomerName]);
  useEffect(() => {
    if (
      !dashboardFilter ||
      dashboardFilter.token === handledDashboardFilterToken.current
    )
      return;
    handledDashboardFilterToken.current = dashboardFilter.token;
    setCustomerFilter(dashboardToCustomerFilter(dashboardFilter.filter));
    setSearchQuery("");
    if (dashboardFilter.customerName) {
      setSelectedCustomerName(dashboardFilter.customerName);
    }
    setActiveHistoryTab("not_fulfilled");
  }, [dashboardFilter]);

  // Modals state
  const [sellPickerOpen, setSellPickerOpen] = useState(false);
  const [sellPickerQuery, setSellPickerQuery] = useState("");
  const [isEditCustomerModalOpen, setIsEditCustomerModalOpen] = useState(false);
  const [isAddCustomerModalOpen, setIsAddCustomerModalOpen] = useState(false);
  const [contactModalFocus, setContactModalFocus] = useState<
    "name" | "phone" | "address"
  >("name");
  const [pendingDeleteCustomer, setPendingDeleteCustomer] = useState<CustomerListItem | null>(null);
  const [customerDeleteImpact, setCustomerDeleteImpact] = useState<WholesaleCustomerDeleteImpact | null>(null);
  const [customerDeleteImpactError, setCustomerDeleteImpactError] = useState<string | null>(null);
  const [isLoadingCustomerDeleteImpact, setIsLoadingCustomerDeleteImpact] = useState(false);
  const [isDeletingCustomer, setIsDeletingCustomer] = useState(false);
  const [mobileShowDetail, setMobileShowDetail] = useState(false);

  // Edit / Add form state
  const [formName, setFormName] = useState("");
  const [formPhone, setFormPhone] = useState("");
  const [formAddress, setFormAddress] = useState("");
  const [isSavingCustomer, setIsSavingCustomer] = useState(false);

  // Queries
  const customersQuery = useWholesaleQuery({
    // Fetch inactive master records too.  The order history below deliberately adds
    // legacy customer names that are absent from master data; querying only active
    // records would therefore make a deactivated customer look like such a legacy
    // name and add it back as active.
    queryKey: [...WHOLESALE_QUERY_KEYS.customers, "including-inactive"],
    queryFn: ({ signal }) =>
      fetchJson<WholesaleCustomerWire[]>(
        `${CUSTOMERS_URL}?active_only=false&page_size=2000`,
        session,
        signal,
      ),
  });
  useEffect(() => {
    if (customersQuery.data) hydrateCustomers(customersQuery.data);
  }, [customersQuery.data]);

  const vouchersQuery = useWholesaleQuery({
    queryKey: WHOLESALE_QUERY_KEYS.vouchers,
    queryFn: ({ signal }) =>
      fetchJson<SupplierVoucherWire[]>(
        `${SUPPLIER_VOUCHERS_URL}?page_size=2000`,
        session,
        signal,
      ),
    select: vouchersFromWire,
  });

  const stockQuery = useWholesaleQuery({
    queryKey: WHOLESALE_QUERY_KEYS.stock,
    queryFn: ({ signal }) =>
      fetchJson<StockRecord[]>(
        "/api/wholesale/inventory/stock?page_size=2000",
        session,
        signal,
      ),
  });

  const customerPaymentsQuery = useWholesaleQuery({
    queryKey: [...WHOLESALE_QUERY_KEYS.customerPayments, "all"],
    queryFn: () => listCustomerPayments(session),
  });

  const allDeliveriesQuery = useWholesaleQuery({
    queryKey: [...WHOLESALE_QUERY_KEYS.customerDeliveries, "all"],
    queryFn: () => listCustomerDeliveries(session),
  });

  const allCustomers = useMemo(
    () => customersQuery.data ?? [],
    [customersQuery.data],
  );
  const allVouchers: SupplierVoucher[] = useMemo(
    () => vouchersQuery.data ?? [],
    [vouchersQuery.data],
  );
  const allDeliveries: VoucherDelivery[] = useMemo(
    () => allDeliveriesQuery.data ?? [],
    [allDeliveriesQuery.data],
  );
  const warehouseStockByCode = useMemo(
    () => buildWarehouseStockByCode(stockQuery.data ?? []),
    [stockQuery.data],
  );
  const warehouseStockColorPool = useMemo(
    () => buildWarehouseStockColorPool(stockQuery.data ?? []),
    [stockQuery.data],
  );
  const deliveredColorsByLineId = useMemo(
    () => buildDeliveredColorsByVoucherLine(allDeliveries),
    [allDeliveries],
  );

  const paymentsByCustomerNorm = useMemo(() => {
    const map = new Map<string, CustomerPaymentWire[]>();
    for (const p of customerPaymentsQuery.data ?? []) {
      const norm = (p.customer_name || "").trim().toLowerCase();
      if (!norm) continue;
      const list = map.get(norm) ?? [];
      list.push(p);
      map.set(norm, list);
    }
    return map;
  }, [customerPaymentsQuery.data]);

  const paymentsByCustomerId = useMemo(() => {
    const map = new Map<string, CustomerPaymentWire[]>();
    for (const p of customerPaymentsQuery.data ?? []) {
      const cid = (p.customer_id || "").trim();
      if (!cid) continue;
      const list = map.get(cid) ?? [];
      list.push(p);
      map.set(cid, list);
    }
    return map;
  }, [customerPaymentsQuery.data]);

  const paymentsForCustomer = React.useCallback(
    (customerId: string | undefined, customerName: string) => {
      const norm = customerName.trim().toLowerCase();
      const byName = paymentsByCustomerNorm.get(norm) ?? [];
      const byId = customerId ? (paymentsByCustomerId.get(customerId) ?? []) : [];
      if (byId.length === 0) return byName;
      if (byName.length === 0) return byId;
      const seen = new Set(byName.map((p) => p.payment_id));
      return [...byName, ...byId.filter((p) => !seen.has(p.payment_id))];
    },
    [paymentsByCustomerNorm, paymentsByCustomerId],
  );

  const deliveriesByCustomerNorm = useMemo(() => {
    const map = new Map<string, VoucherDelivery[]>();
    for (const d of allDeliveries) {
      const norm = (d.customer_name || "").trim().toLowerCase();
      if (!norm) continue;
      const list = map.get(norm) ?? [];
      list.push(d);
      map.set(norm, list);
    }
    return map;
  }, [allDeliveries]);

  const customerIdByNormName = useMemo(() => {
    const counts = new Map<string, number>();
    const ids = new Map<string, string>();
    for (const c of allCustomers) {
      const norm = (c.name || "").trim().toLowerCase();
      if (!norm) continue;
      counts.set(norm, (counts.get(norm) ?? 0) + 1);
      if (counts.get(norm) === 1) ids.set(norm, c.customer_id);
      else ids.delete(norm);
    }
    return ids;
  }, [allCustomers]);

  // Group voucher lines by (customer, order_date) using per-color shared warehouse stock
  const ordersByCustomer = useMemo(
    () =>
      buildCustomerDateOrders(
        allVouchers,
        customerIdByNormName,
        warehouseStockByCode,
        warehouseStockColorPool,
        deliveredColorsByLineId,
      ),
    [
      allVouchers,
      customerIdByNormName,
      warehouseStockByCode,
      warehouseStockColorPool,
      deliveredColorsByLineId,
    ],
  );

  // Combined customer list (from master data + voucher/spot activity)
  const customerList = useMemo(() => {
    const seenKeys = new Set<string>();
    const list: CustomerListItem[] = [];

    // From master data
    for (const c of allCustomers) {
      const norm = (c.name || "").trim().toLowerCase();
      if (!norm) continue;
      const groupKey = `id:${c.customer_id}`;
      if (seenKeys.has(groupKey)) continue;
      seenKeys.add(groupKey);
      const orders = ordersByCustomer.get(groupKey) ?? [];
      const custDeliveries = deliveriesByCustomerNorm.get(norm) ?? [];
      const overview = computeCustomerOverview(
        orders,
        warehouseStockByCode,
        warehouseStockColorPool,
        paymentsForCustomer(c.customer_id, c.name),
        custDeliveries,
        deliveredColorsByLineId,
      );
      const balanceDue = computeCustomerLeftToCollect(custDeliveries);
      const allDone =
        orders.length > 0 &&
        orders.every((order) => order.order_status === "fulfilled");
      list.push({
        id: c.customer_id,
        name: c.name,
        phone: c.phone || "",
        address: c.address || "",
        active: c.active !== false,
        totalOrders: orders.length,
        totalSpent: overview.totalAmount,
        balanceDue,
        hasPaymentDue: allDone && balanceDue > 0,
        hasOpenBalance: balanceDue > 0,
      });
    }

    // Include names found in orders but not matched to master data
    for (const [groupKey, orders] of ordersByCustomer.entries()) {
      if (seenKeys.has(groupKey)) continue;
      seenKeys.add(groupKey);
      const first = orders[0];
      const name = first?.customer_name || groupKey.replace(/^name:/, "");
      if (!name.trim()) continue;
      const norm = name.trim().toLowerCase();
      const custDeliveries = deliveriesByCustomerNorm.get(norm) ?? [];
      const overview = computeCustomerOverview(
        orders,
        warehouseStockByCode,
        warehouseStockColorPool,
        paymentsForCustomer(undefined, name),
        custDeliveries,
        deliveredColorsByLineId,
      );
      const balanceDue = computeCustomerLeftToCollect(custDeliveries);
      const allDone =
        orders.length > 0 &&
        orders.every((order) => order.order_status === "fulfilled");
      list.push({
        name,
        phone: first?.customer_phone || "",
        address: first?.customer_address || "",
        active: true,
        totalOrders: orders.length,
        totalSpent: overview.totalAmount,
        balanceDue,
        hasPaymentDue: allDone && balanceDue > 0,
        hasOpenBalance: balanceDue > 0,
      });
    }

    const existingNames = new Set(list.map((customer) => customer.name.trim().toLowerCase()));
    for (const [norm, deliveries] of deliveriesByCustomerNorm) {
      if (existingNames.has(norm) || !deliveries.some((row) => row.stock_source_type === "unassigned_spot")) continue;
      const name = deliveries[0].customer_name;
      const overview = computeCustomerOverview(
        [], warehouseStockByCode, warehouseStockColorPool, paymentsForCustomer(undefined, name), deliveries,
      );
      const balanceDue = computeCustomerLeftToCollect(deliveries);
      list.push({
        name, phone: "", address: "", active: true, totalOrders: 0,
        totalSpent: overview.totalAmount, balanceDue,
        hasPaymentDue: Math.round(balanceDue) > 0,
        hasOpenBalance: Math.round(balanceDue) > 0,
      });
    }

    // Prioritize customers with items ready to deliver, then customers with a payment due.
    return list.sort((a, b) => {
      const keyA = a.id
        ? `id:${a.id}`
        : `name:${(a.name || "").trim().toLowerCase()}`;
      const keyB = b.id
        ? `id:${b.id}`
        : `name:${(b.name || "").trim().toLowerCase()}`;
      const readyCountA = (ordersByCustomer.get(keyA) ?? []).filter(
        (order) =>
          order.order_status !== "fulfilled" &&
          order.ready_to_deliver_pairs > 0,
      ).length;
      const readyCountB = (ordersByCustomer.get(keyB) ?? []).filter(
        (order) =>
          order.order_status !== "fulfilled" &&
          order.ready_to_deliver_pairs > 0,
      ).length;
      const priorityA = readyCountA > 0 ? 0 : a.hasPaymentDue ? 1 : 2;
      const priorityB = readyCountB > 0 ? 0 : b.hasPaymentDue ? 1 : 2;
      if (priorityA !== priorityB) return priorityA - priorityB;
      if (readyCountA !== readyCountB) return readyCountB - readyCountA;
      if (b.balanceDue !== a.balanceDue) return b.balanceDue - a.balanceDue;
      return a.name.localeCompare(b.name);
    });
  }, [
    allCustomers,
    ordersByCustomer,
    warehouseStockByCode,
    warehouseStockColorPool,
    paymentsForCustomer,
    deliveriesByCustomerNorm,
    deliveredColorsByLineId,
  ]);

  // Filtered customers
  const filteredCustomers = useMemo(() => {
    let list = customerList;
    if (!showInactive) {
      list = list.filter((c) => c.active && !delayedDelete.isPending(c.name));
    }
    if (searchQuery.trim()) {
      list = list.filter((c) => {
        const groupKey = c.id
          ? `id:${c.id}`
          : `name:${(c.name || "").trim().toLowerCase()}`;
        return matchesCustomerSearch(
          c,
          ordersByCustomer.get(groupKey) ?? [],
          searchQuery,
        );
      });
    }
    list = list.filter((customer) => {
      const groupKey = customer.id
        ? `id:${customer.id}`
        : `name:${(customer.name || "").trim().toLowerCase()}`;
      return matchesCustomerFilter(
        customer,
        ordersByCustomer.get(groupKey) ?? [],
        customerFilter,
      );
    });
    return list;
  }, [
    customerList,
    showInactive,
    delayedDelete,
    searchQuery,
    customerFilter,
    ordersByCustomer,
  ]);

  const isAllCustomersView = selectedCustomerName === ALL_CUSTOMERS_KEY;

  // Ensure an active customer is selected when not in All customers view
  const activeCustomer = useMemo(() => {
    if (isAllCustomersView) return undefined;
    if (selectedCustomerName) {
      const match = filteredCustomers.find(
        (customer) => customer.name === selectedCustomerName,
      );
      if (match) return match;
    }
    return filteredCustomers[0];
  }, [filteredCustomers, selectedCustomerName, isAllCustomersView]);

  const activeCustomerOrders = useMemo(() => {
    if (isAllCustomersView) {
      const out: CustomerDateOrder[] = [];
      for (const list of ordersByCustomer.values()) {
        out.push(...list);
      }
      return out;
    }
    if (!activeCustomer) return [];
    const groupKey = activeCustomer.id
      ? `id:${activeCustomer.id}`
      : `name:${(activeCustomer.name || "").trim().toLowerCase()}`;
    return ordersByCustomer.get(groupKey) ?? [];
  }, [isAllCustomersView, activeCustomer, ordersByCustomer]);

  const activeCustomerDeliveries = useMemo(() => {
    if (isAllCustomersView) return allDeliveries;
    if (!activeCustomer) return [];
    return (
      deliveriesByCustomerNorm.get(activeCustomer.name.trim().toLowerCase()) ??
      []
    );
  }, [isAllCustomersView, allDeliveries, activeCustomer, deliveriesByCustomerNorm]);

  const pendingProductRows = useMemo(() => {
    const rawLines = isAllCustomersView
      ? (() => {
          const items: ReturnType<typeof customerDeliverableLines> = [];
          for (const v of allVouchers) {
            if (v.status === "cancelled") continue;
            for (const line of v.lines ?? []) {
              if (!(line.customer_name ?? "").trim()) continue;
              if (
                (line.delivered_quantity_pairs ?? 0) +
                  (line.lost_quantity_pairs ?? 0) >=
                line.quantity_pairs
              ) {
                continue;
              }
              items.push({
                voucher_id: v.voucher_id,
                voucher_no: v.voucher_no,
                voucher_date: v.voucher_date,
                supplier_name: v.supplier_name,
                line,
              });
            }
          }
          return items.sort(
            (a, b) =>
              b.voucher_date.localeCompare(a.voucher_date) ||
              a.voucher_no.localeCompare(b.voucher_no),
          );
        })()
      : activeCustomer
        ? customerDeliverableLines(allVouchers, activeCustomer.name, null)
        : [];
    return rawLines.map((entry) => {
      const line = entry.line;
      const lineId = line.voucher_line_id;
      const remainingPairs = Math.max(
        0,
        line.quantity_pairs - (line.delivered_quantity_pairs ?? 0) - (line.lost_quantity_pairs ?? 0),
      );
      const remColors = remainingLineColorPairs(
        line,
        deliveredColorsByLineId.get(lineId),
      );
      const setSize = line.unit_conversions?.set ?? 6;
      const remText =
        serializeColorPairs(remColors, setSize) || line.color_breakdown;
      const codeKey = canonicalStockCode(line.stock_code).toLowerCase();
      const poolColors = warehouseStockColorPool.get(codeKey) ?? {};
      const poolTotal = warehouseStockByCode.get(codeKey) ?? 0;
      const readyPairs = matchReadyPairsByColor(
        remainingPairs,
        remColors,
        poolTotal,
        poolColors,
      );
      return {
        ...entry,
        remainingPairs,
        remText,
        readyPairs,
      };
    });
  }, [
    isAllCustomersView,
    activeCustomer,
    allVouchers,
    deliveredColorsByLineId,
    warehouseStockByCode,
    warehouseStockColorPool,
  ]);

  const pageSize = 10;
  const filteredPendingRows = useMemo(
    () =>
      pendingProductRows.filter((entry) => {
        if (!matchesDateRange(entry.voucher_date, tabDateFilter)) return false;
        if (detailSearchQuery.trim()) {
          const q = detailSearchQuery.trim().toLowerCase();
          const hay = [
            entry.line.customer_name,
            entry.line.stock_code,
            entry.line.display_stock_code,
            entry.line.description,
            entry.voucher_no,
            entry.supplier_name,
          ]
            .filter(Boolean)
            .join(" ")
            .toLowerCase();
          if (!hay.includes(q)) return false;
        }
        if (toSellStatusFilter === "all") return true;
        const isReady =
          entry.readyPairs >= entry.remainingPairs && entry.remainingPairs > 0;
        const isPartlyReady = !isReady && entry.readyPairs > 0;
        const rowStatus = isReady
          ? "ready"
          : isPartlyReady
            ? "partly_ready"
            : "waiting";
        return rowStatus === toSellStatusFilter;
      }),
    [
      pendingProductRows,
      tabDateFilter,
      detailSearchQuery,
      toSellStatusFilter,
    ],
  );
  const toDeliverPageCount = Math.max(
    1,
    Math.ceil(filteredPendingRows.length / pageSize),
  );
  const currentToDeliverPage = Math.min(toDeliverPage, toDeliverPageCount);
  const currentPendingRows = filteredPendingRows.slice(
    (currentToDeliverPage - 1) * pageSize,
    currentToDeliverPage * pageSize,
  );

  const pendingProductGroups = useMemo(
    () =>
      groupByDateDescending(
        currentPendingRows,
        (entry) => entry.voucher_date,
      ),
    [currentPendingRows],
  );

  const pendingDaySummaryByLabel = useMemo(() => {
    const map = new Map<
      string,
      {
        vouchers: number;
        suppliers: number;
        customers: number;
        products: number;
        totalPairs: number;
      }
    >();
    for (const group of groupByDateDescending(
      filteredPendingRows,
      (entry) => entry.voucher_date,
    )) {
      map.set(group.label, {
        vouchers: new Set(
          group.items
            .map((e) => (e.voucher_no ?? "").trim().toLowerCase())
            .filter(Boolean),
        ).size,
        suppliers: new Set(
          group.items
            .map((e) => (e.supplier_name ?? "").trim().toLowerCase())
            .filter(Boolean),
        ).size,
        customers: new Set(
          group.items
            .map((e) => (e.line.customer_name ?? "").trim().toLowerCase())
            .filter(Boolean),
        ).size,
        products: new Set(
          group.items
            .map((e) => (e.line.stock_code ?? "").trim().toLowerCase())
            .filter(Boolean),
        ).size,
        totalPairs: group.items.reduce((sum, e) => sum + e.remainingPairs, 0),
      });
    }
    return map;
  }, [filteredPendingRows]);

  const activeOverview = useMemo(() => {
    if (!isAllCustomersView && !activeCustomer) {
      return {
        totalNeedsPairs: 0,
        totalNeedsProductCount: 0,
        warehouseStockPairs: 0,
        warehouseStockProductCount: 0,
        readyToDeliverPairs: 0,
        readyToDeliverProductCount: 0,
        totalAmount: 0,
        totalCollected: 0,
        balanceDue: 0,
        payments: [],
      };
    }
    return computeCustomerOverview(
      activeCustomerOrders,
      warehouseStockByCode,
      warehouseStockColorPool,
      isAllCustomersView || !activeCustomer
        ? []
        : paymentsForCustomer(activeCustomer.id, activeCustomer.name),
      activeCustomerDeliveries,
      deliveredColorsByLineId,
    );
  }, [
    isAllCustomersView,
    activeCustomer,
    activeCustomerOrders,
    warehouseStockByCode,
    warehouseStockColorPool,
    paymentsForCustomer,
    activeCustomerDeliveries,
    deliveredColorsByLineId,
  ]);

  const activeLeftToCollect = useMemo(
    () =>
      isAllCustomersView || activeCustomer
        ? computeCustomerLeftToCollect(activeCustomerDeliveries)
        : 0,
    [isAllCustomersView, activeCustomer, activeCustomerDeliveries],
  );
  const hasCustomerSales = activeCustomerDeliveries.length > 0;

  const filteredDeliveries = useMemo(
    () =>
      activeCustomerDeliveries.filter((delivery) => {
        if (!matchesDateRange(delivery.delivered_on, tabDateFilter))
          return false;
        if (detailSearchQuery.trim()) {
          const q = detailSearchQuery.trim().toLowerCase();
          const saleNo = delivery.delivery_batch_id
            ? `S-${delivery.delivery_batch_id.slice(-6)}`
            : `S-${(delivery.delivered_on || "").replace(/-/g, "")}`;
          const hay = [
            saleNo,
            delivery.customer_name,
            delivery.stock_code,
            delivery.display_stock_code,
            delivery.description,
            delivery.location,
            delivery.delivery_address,
            delivery.note,
          ]
            .filter(Boolean)
            .join(" ")
            .toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      }),
    [activeCustomerDeliveries, tabDateFilter, detailSearchQuery],
  );
  const groupedDeliveries = useMemo(() => {
    const map = new Map<string, typeof filteredDeliveries>();
    for (const d of filteredDeliveries) {
      const key =
        d.delivery_batch_id ||
        `${d.delivered_on}|${d.location}|${d.delivery_address || ""}|${d.note || ""}`;
      const list = map.get(key) ?? [];
      list.push(d);
      map.set(key, list);
    }
    return Array.from(map.values()).sort((a, b) =>
      (b[0]?.delivered_on || "").localeCompare(a[0]?.delivered_on || ""),
    );
  }, [filteredDeliveries]);
  const deliveriesPageCount = Math.max(
    1,
    Math.ceil(groupedDeliveries.length / pageSize),
  );
  const currentDeliveriesPage = Math.min(deliveriesPage, deliveriesPageCount);
  const currentDeliveries = useMemo(
    () =>
      groupedDeliveries
        .slice(
          (currentDeliveriesPage - 1) * pageSize,
          currentDeliveriesPage * pageSize,
        )
        .flat(),
    [groupedDeliveries, currentDeliveriesPage, pageSize],
  );

  // Handlers for Add / Edit customer

  async function handleSaveCustomer(): Promise<void> {
    if (!formName.trim()) return;
    setIsSavingCustomer(true);
    try {
      if (isEditCustomerModalOpen && activeCustomer?.id) {
        await updateWholesaleCustomer(session, activeCustomer.id, {
          name: formName.trim(),
          phone: formPhone.trim(),
          address: formAddress.trim(),
        });
        showToast("success", "Customer saved.");
      } else {
        await createWholesaleCustomer(session, {
          name: formName.trim(),
          phone: formPhone.trim(),
          address: formAddress.trim(),
        });
        showToast("success", `Customer ${formName} added.`);
      }
      await invalidateWholesaleCustomers(queryClient);
      setSelectedCustomerName(formName.trim());
      setIsEditCustomerModalOpen(false);
      setIsAddCustomerModalOpen(false);
    } catch (err) {
      showToast(
        "error",
        err instanceof Error ? err.message : "Could not save customer.",
      );
    } finally {
      setIsSavingCustomer(false);
    }
  }

  function handleToggleActiveCustomer(cust: CustomerListItem): void {
    if (!cust.id) return;
    if (cust.active) {
      delayedDelete.scheduleDelete({
        id: cust.name,
        item: cust,
        label: `Customer ${cust.name}`,
        verb: "deactivated",
        onDelete: async (item) => {
          if (item.id) {
            await updateWholesaleCustomer(session, item.id, { active: false });
            await invalidateWholesaleCustomers(queryClient);
          }
        },
      });
    } else {
      void (async () => {
        try {
          await updateWholesaleCustomer(session, cust.id!, { active: true });
          await invalidateWholesaleCustomers(queryClient);
          showToast("success", `Reactivated ${cust.name}`);
        } catch (err) {
          showToast(
            "error",
            err instanceof Error
              ? err.message
              : "Could not reactivate customer.",
          );
        }
      })();
    }
  }

  async function openDeleteCustomerModal(cust: CustomerListItem): Promise<void> {
    if (!cust.id) return;
    setPendingDeleteCustomer(cust);
    setCustomerDeleteImpact(null);
    setCustomerDeleteImpactError(null);
    setIsLoadingCustomerDeleteImpact(true);
    try {
      const impact = await getWholesaleCustomerDeleteImpact(session, cust.id);
      setCustomerDeleteImpact(impact);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not inspect delete impact.";
      setCustomerDeleteImpactError(msg);
      showToast("error", msg);
    } finally {
      setIsLoadingCustomerDeleteImpact(false);
    }
  }

  async function handlePurgeCustomer(): Promise<void> {
    if (!pendingDeleteCustomer?.id || customerDeleteImpactError) return;
    const cascade = Boolean(canCascadeDelete && customerDeleteImpact?.has_records);
    setIsDeletingCustomer(true);
    try {
      await deleteWholesaleCustomer(session, pendingDeleteCustomer.id, cascade);
      await (cascade
        ? invalidateWholesale(queryClient)
        : invalidateWholesaleCustomers(queryClient));
      showToast(
        "success",
        cascade
          ? `Customer "${pendingDeleteCustomer.name}" and all related records were deleted.`
          : `Customer "${pendingDeleteCustomer.name}" was completely deleted.`,
      );
      setSelectedCustomerName("");
      setMobileShowDetail(false);
      setPendingDeleteCustomer(null);
      setCustomerDeleteImpact(null);
      setCustomerDeleteImpactError(null);
    } catch (err) {
      showToast(
        "error",
        err instanceof Error ? err.message : "Could not delete customer.",
      );
    } finally {
      setIsDeletingCustomer(false);
    }
  }

  return (
    <div className="-mx-3.5 -mt-3 flex h-[calc(100vh-4.25rem)] overflow-hidden rounded-br-2xl border-y border-r border-border bg-bg-base text-text-primary shadow-sm sm:-mx-4.5 sm:-mt-3.5 sm:h-[calc(100vh-4.125rem)]">
      {/* Left Sidebar: Customer Directory (hidden in All customers global view) */}
      {!isAllCustomersView && (
      <div
        className={cn(
          "flex shrink-0 flex-col overflow-hidden border-r-2 border-border bg-bg-subtle w-full md:w-[var(--panel-w)]",
          mobileShowDetail ? "hidden md:flex" : "flex",
          customerPanelCollapsed && "md:hidden",
        )}
        style={{ "--panel-w": `${customerPanelWidth}px` } as React.CSSProperties}
      >
        <DirectoryHeader
          icon={<UsersIcon className="h-5 w-5 text-brand" />}
          title="Customers"
          searchPlaceholder="Filter customers, stock code…"
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          showInactive={showInactive}
          onShowInactiveChange={setShowInactive}
          onNew={() => {
            setFormName("");
            setFormPhone("");
            setFormAddress("");
            setContactModalFocus("name");
            setIsAddCustomerModalOpen(true);
          }}
        >
          <FilterBar
            category1={{
              label: "Delivery status",
              options: [
                { id: "waiting_for_stock", label: "Waiting for stock" },
                { id: "partly_ready", label: "Partly ready" },
                { id: "ready_to_deliver", label: "Ready to sell" },
                { id: "partly_delivered", label: "Partly delivered" },
                { id: "delivered", label: "Delivered" },
              ],
              selected: customerFilter.orderStatus,
              onChange: (selected) =>
                setCustomerFilter((prev) => ({
                  ...prev,
                  orderStatus: selected as CustomerOrderStatus[],
                })),
            }}
            category2={{
              label: "Payment status",
              options: [
                { id: "not_paid", label: "Unpaid" },
                { id: "partly_paid", label: "Partly paid" },
                { id: "paid", label: "Paid" },
              ],
              selected: customerFilter.paymentStatus,
              onChange: (selected) =>
                setCustomerFilter((prev) => ({
                  ...prev,
                  paymentStatus: selected as CustomerPaymentStatus[],
                })),
            }}
            onClearAll={() => {
              setCustomerFilter(DEFAULT_CUSTOMER_FILTER);
              onClearDashboardFilter?.();
            }}
            resultCountText={`${filteredCustomers.length} ${filteredCustomers.length === 1 ? "customer" : "customers"}`}
          />
        </DirectoryHeader>

        {/* Customer List */}
        <div className="flex-1 overflow-y-auto divide-y divide-border/60">
          {customersQuery.isLoading ? (
            <div className="p-8 text-center text-xs text-text-muted">
              Loading customers...
            </div>
          ) : filteredCustomers.length === 0 ? (
            <div className="p-8 text-center space-y-2 text-xs text-text-muted">
              <p>No customers matching current filters</p>
              {(hasCustomerFilter(customerFilter) || searchQuery) && (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setSearchQuery("");
                    setCustomerFilter(DEFAULT_CUSTOMER_FILTER);
                    onClearDashboardFilter?.();
                  }}
                  className="h-7 text-xs"
                >
                  Clear filters
                </Button>
              )}
            </div>
          ) : (
            filteredCustomers.map((customer) => {
              const isSelected = activeCustomer?.name === customer.name;
              const isPendingDelete = delayedDelete.isPending(customer.name);
              const isInactive = !customer.active || isPendingDelete;
              const customerKey = customer.id
                ? `id:${customer.id}`
                : `name:${(customer.name || "").trim().toLowerCase()}`;
              const customerOrders = ordersByCustomer.get(customerKey) ?? [];
              const pendingOrders = customerOrders.filter(
                (order) => order.order_status !== "fulfilled",
              );
              let statusText: string | null = null;
              let statusTone: "brand" | "warning" | "muted" = "brand";
              if (pendingOrders.length > 0) {
                const isOrderReady = (
                  order: (typeof pendingOrders)[number],
                ): boolean =>
                  order.order_status === "ready_to_deliver" ||
                  (order.order_status === "partly_delivered" &&
                    order.ready_to_deliver_pairs >=
                      Math.max(
                        0,
                        order.total_quantity_pairs -
                          order.delivered_quantity_pairs,
                      ) &&
                    order.total_quantity_pairs -
                      order.delivered_quantity_pairs >
                      0);
                const isOrderPartlyReady = (
                  order: (typeof pendingOrders)[number],
                ): boolean =>
                  order.order_status === "partly_ready" ||
                  (order.order_status === "partly_delivered" &&
                    order.ready_to_deliver_pairs > 0);
                if (pendingOrders.every(isOrderReady)) {
                  statusText = "Ready to sell";
                  statusTone = "brand";
                } else if (
                  pendingOrders.some(
                    (order) => isOrderReady(order) || isOrderPartlyReady(order),
                  )
                ) {
                  statusText = "Partly ready";
                  statusTone = "warning";
                } else {
                  statusText = "Waiting for stock";
                  statusTone = "muted";
                }
              } else if (customer.balanceDue > 0) {
                statusText = "To collect";
                statusTone = "warning";
              }
              const matchingStockCodes = matchingStockCodesForCustomer(
                customerOrders,
                searchQuery,
              );
              const stockMatchSuffix =
                matchingStockCodes.length > 0
                  ? `Stock: ${matchingStockCodes.slice(0, 2).join(", ")}${matchingStockCodes.length > 2 ? "…" : ""}`
                  : null;
              const highlightText =
                statusText && stockMatchSuffix
                  ? `${statusText} · ${stockMatchSuffix}`
                  : (statusText ?? stockMatchSuffix);

              return (
                <DirectoryRow
                  key={customer.name}
                  name={customer.name}
                  selected={isSelected}
                  inactive={isInactive}
                  onSelect={() => {
                    setSelectedCustomerName(customer.name);
                    setDeliveriesPage(1);
                    setToDeliverPage(1);
                    setMobileShowDetail(true);
                  }}
                  trailing={
                    customer.balanceDue > 0 ? (
                      <span className="rounded bg-error-subtle/70 px-1.5 py-0.5 text-[11px] font-semibold text-error tabular-nums">
                        Due {formatKyat(customer.balanceDue)}
                      </span>
                    ) : (
                      <span className="text-text-muted text-[11px] tabular-nums">
                        {formatKyat(customer.balanceDue)}
                      </span>
                    )
                  }
                  address={customer.address || "No address"}
                  countLabel={
                    customerOrders.length === 0
                      ? "No orders"
                      : pendingOrders.length === 0
                        ? "All delivered"
                        : `${pendingOrders.length} to deliver`
                  }
                  highlight={highlightText}
                  highlightTone={statusTone}
                />
              );
            })
          )}
        </div>
      </div>
      )}

      {!isAllCustomersView && (
        <div className="hidden md:contents">
          <PanelResizeHandle
            label="Resize customer panel"
            width={customerPanelWidth}
            onWidthChange={setCustomerPanelWidth}
            collapsed={customerPanelCollapsed}
            onToggleCollapse={toggleCustomerPanelCollapsed}
          />
        </div>
      )}

      {/* Right Main Pane: Selected Customer Details & History */}
      {isAllCustomersView || activeCustomer ? (
        <div
          className={cn(
            "min-w-0 flex-1 flex-col overflow-hidden bg-bg-base",
            mobileShowDetail ? "flex" : "hidden md:flex",
          )}
        >
          {/* Customer Profile Banner */}
          <header
            data-explain=""
            className="flex flex-wrap items-start justify-between gap-4 border-b border-border/60 bg-bg-raised/30 px-4 py-4 sm:px-6 sm:py-5"
          >
            <div className="flex min-w-0 flex-1 items-center gap-3 sm:gap-4">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setMobileShowDetail(false)}
                className="md:hidden h-8 w-8 p-0 shrink-0"
                aria-label="Back to customers"
                title="Back to customers"
              >
                <ChevronLeftIcon className="h-4 w-4" />
              </Button>
              <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-brand text-white shadow-sm text-xl font-bold">
                {isAllCustomersView ? (
                  <UsersIcon className="h-6 w-6" />
                ) : (
                  activeCustomer!.name.charAt(0).toUpperCase()
                )}
              </div>
              <div>
                <div className="flex items-center gap-3">
                  <h1 className="text-lg font-bold text-text-primary sm:text-xl">
                    {isAllCustomersView ? "All customers" : activeCustomer!.name}
                  </h1>
                  {!isAllCustomersView && !activeCustomer!.active && (
                    <span className="rounded-full bg-bg-raised px-2.5 py-0.5 text-xs font-semibold uppercase text-text-muted">
                      Inactive
                    </span>
                  )}
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-text-muted">
                  {isAllCustomersView ? (
                    <span>
                      {filteredCustomers.length}{" "}
                      {filteredCustomers.length === 1 ? "customer" : "customers"}
                    </span>
                  ) : (
                    <>
                      {activeCustomer!.phone ? (
                        <span>Phone: {activeCustomer!.phone}</span>
                      ) : (
                        activeCustomer!.id && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => {
                              setFormName(activeCustomer!.name);
                              setFormPhone("");
                              setFormAddress(activeCustomer!.address);
                              setContactModalFocus("phone");
                              setIsEditCustomerModalOpen(true);
                            }}
                            className="h-auto px-1 py-0 text-xs font-medium text-brand hover:underline"
                          >
                            + Add phone
                          </Button>
                        )
                      )}
                      {activeCustomer!.address ? (
                        <span>Customer address: {activeCustomer!.address}</span>
                      ) : (
                        activeCustomer!.id && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => {
                              setFormName(activeCustomer!.name);
                              setFormPhone(activeCustomer!.phone);
                              setFormAddress("");
                              setContactModalFocus("address");
                              setIsEditCustomerModalOpen(true);
                            }}
                            className="h-auto px-1 py-0 text-xs font-medium text-brand hover:underline"
                          >
                            + Add address
                          </Button>
                        )
                      )}
                      <span>
                        {activeCustomer!.totalOrders}{" "}
                        {activeCustomer!.totalOrders === 1
                          ? "order date"
                          : "order dates"}
                      </span>
                    </>
                  )}
                </div>
              </div>
            </div>

            {/* Top Action Buttons + View Mode Switcher */}
            <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
              <div className="inline-flex rounded-lg border border-border bg-bg-base p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery("");
                    setSelectedCustomerName(ALL_CUSTOMERS_KEY);
                  }}
                  className={cn(
                    "cursor-pointer rounded-md px-2.5 py-1 font-medium transition-colors",
                    isAllCustomersView
                      ? "bg-brand text-white"
                      : "text-text-secondary hover:text-text-primary",
                  )}
                >
                  All
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery("");
                    setSelectedCustomerName(filteredCustomers[0]?.name ?? "");
                    setMobileShowDetail(false);
                  }}
                  className={cn(
                    "cursor-pointer rounded-md px-2.5 py-1 font-medium transition-colors",
                    !isAllCustomersView
                      ? "bg-brand text-white"
                      : "text-text-secondary hover:text-text-primary",
                  )}
                >
                  By customer
                </button>
              </div>

              {isAllCustomersView && (
                <>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      setFormName("");
                      setFormPhone("");
                      setFormAddress("");
                      setContactModalFocus("name");
                      setIsAddCustomerModalOpen(true);
                    }}
                    className="h-8 gap-1 rounded-xl text-xs"
                  >
                    <PlusIcon className="h-3.5 w-3.5" />
                    Customer
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant={
                      activeOverview.readyToDeliverPairs > 0
                        ? "primary"
                        : "secondary"
                    }
                    onClick={() => {
                      setSellPickerQuery("");
                      setSellPickerOpen(true);
                    }}
                    className="h-8 gap-1.5 rounded-xl text-xs"
                  >
                    <TruckIcon className="w-3.5 h-3.5" />
                    Sell
                  </Button>
                </>
              )}

              {!isAllCustomersView && activeCustomer && (
                <>
              {activeCustomer.id && (
                <ActionsMenu
                  ariaLabel={`Actions for ${activeCustomer.name}`}
                  items={[
                    {
                      key: "edit",
                      label: "Edit customer",
                      icon: <PencilIcon className="w-4 h-4" />,
                      onSelect: () => {
                        setFormName(activeCustomer.name);
                        setFormPhone(activeCustomer.phone);
                        setFormAddress(activeCustomer.address);
                        setContactModalFocus("name");
                        setIsEditCustomerModalOpen(true);
                      },
                    },
                    {
                      key: "toggle-active",
                      label: activeCustomer.active ? "Deactivate" : "Reactivate",
                      onSelect: () => handleToggleActiveCustomer(activeCustomer),
                    },
                    ...(canCascadeDelete ||
                    (activeCustomerOrders.length === 0 &&
                      activeOverview.payments.length === 0 &&
                      (activeCustomer.totalOrders ?? 0) === 0)
                      ? [
                          {
                            key: "delete",
                            label: "Delete",
                            icon: <TrashIcon className="w-4 h-4" />,
                            danger: true,
                            onSelect: () =>
                              void openDeleteCustomerModal(activeCustomer),
                          },
                        ]
                      : []),
                  ]}
                />
              )}

              {activeCustomer && (
                <>
                  {activeCustomer.active && (
                    <Button
                      size="sm"
                      variant={
                        activeOverview.readyToDeliverPairs > 0
                          ? "primary"
                          : "secondary"
                      }
                      onClick={() =>
                        onOpenCustomerDeliver?.(
                          activeCustomer.name,
                          null,
                          "items",
                        )
                      }
                      className="rounded-xl text-xs gap-1.5"
                    >
                      <TruckIcon className="w-3.5 h-3.5" />
                      Sell
                    </Button>
                  )}
                </>
              )}
                </>
              )}
            </div>
          </header>

          {/* Actionable 3-KPI Summary */}
          <div className="grid grid-cols-3 divide-x divide-border/50 border-b border-border/60 bg-bg-base px-4 py-3.5 text-xs">
            <Button
              type="button"
              variant="ghost"
              disabled={!isAllCustomersView && !activeCustomer?.active}
              onClick={() => {
                if (isAllCustomersView) {
                  setActiveHistoryTab("not_fulfilled");
                } else if (activeCustomer) {
                  onOpenCustomerDeliver?.(activeCustomer.name, null, "items");
                }
              }}
              className="flex h-auto flex-col items-start justify-start rounded-lg px-3 py-1.5 text-left hover:bg-bg-subtle"
            >
              <span className="text-[11px] font-semibold uppercase tracking-wider text-text-muted block">
                Ready to sell
              </span>
              <span
                className={cn(
                  "mt-0.5 block text-lg font-bold tabular-nums",
                  activeOverview.readyToDeliverPairs > 0
                    ? "text-brand"
                    : "text-text-muted",
                )}
              >
                {formatSets(activeOverview.readyToDeliverPairs)}
              </span>
              <span className="mt-0.5 block text-[11px] font-normal text-text-muted">
                of {formatSets(activeOverview.totalNeedsPairs)} needed ·{" "}
                {activeOverview.readyToDeliverProductCount}{" "}
                {activeOverview.readyToDeliverProductCount === 1
                  ? "product"
                  : "products"}
              </span>
            </Button>
            <div className="px-3 py-1.5">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-text-muted block">
                Waiting for stock
              </span>
              <span className="mt-0.5 block text-lg font-bold text-text-primary tabular-nums">
                {formatSets(
                  Math.max(
                    0,
                    activeOverview.totalNeedsPairs -
                      activeOverview.readyToDeliverPairs,
                  ),
                )}
              </span>
              <span className="mt-0.5 block text-[11px] text-text-muted">
                {Math.max(
                  0,
                  activeOverview.totalNeedsProductCount -
                    activeOverview.readyToDeliverProductCount,
                )}{" "}
                {Math.max(
                  0,
                  activeOverview.totalNeedsProductCount -
                    activeOverview.readyToDeliverProductCount,
                ) === 1
                  ? "product"
                  : "products"}
              </span>
            </div>
            <Button
              type="button"
              variant="ghost"
              disabled={!isAllCustomersView && !activeCustomer?.active}
              onClick={() => setActiveHistoryTab("deliveries")}
              className="flex h-auto flex-col items-start justify-start rounded-lg px-3 py-1.5 text-left hover:bg-bg-subtle"
            >
              <span className="text-[11px] font-semibold uppercase tracking-wider text-text-muted block">
                Left to collect
              </span>
              <span
                className={cn(
                  "mt-0.5 block text-lg font-bold tabular-nums",
                  activeLeftToCollect > 0
                    ? "text-error"
                    : !hasCustomerSales
                      ? "text-text-muted"
                      : "text-success",
                )}
              >
                {!hasCustomerSales
                  ? "—"
                  : activeLeftToCollect === 0
                    ? "Settled"
                    : formatKyat(activeLeftToCollect)}
              </span>
            </Button>
          </div>

          {/* Customer activity */}
          <div className="flex-1 overflow-y-auto bg-bg-subtle px-6 pb-6 pt-2">
            <HistoryTabs
              ariaLabel="Customer activity"
              idPrefix="customer-history-tab"
              panelId="customer-history-panel"
              tabs={[
                {
                  id: "not_fulfilled",
                  label: "To sell",
                  count: filteredPendingRows.length,
                },
                {
                  id: "deliveries",
                  label: "Sales",
                  count: filteredDeliveries.length,
                },
              ]}
              active={activeHistoryTab}
              onChange={setActiveHistoryTab}
              right={
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative flex items-center">
                    <SearchIcon className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-text-muted" />
                    <input
                      type="search"
                      value={detailSearchQuery}
                      onChange={(e) => setDetailSearchQuery(e.target.value)}
                      placeholder={
                        isAllCustomersView
                          ? "Search customer, product, sale no..."
                          : "Search product, sale no..."
                      }
                      className="h-7 w-52 rounded-md border border-border bg-bg-base pl-7 pr-2.5 text-xs text-text-primary placeholder:text-text-muted focus:border-brand focus:outline-none"
                    />
                  </div>
                  <TabDateFilter
                    value={tabDateFilter}
                    onChange={setTabDateFilter}
                  />
                  {activeHistoryTab === "not_fulfilled" && (
                    <Select
                      size="sm"
                      aria-label="Filter by status"
                      value={toSellStatusFilter}
                      onChange={(e) =>
                        setToSellStatusFilter(
                          e.target.value as
                            | "all"
                            | "ready"
                            | "partly_ready"
                            | "waiting",
                        )
                      }
                      className="h-7 w-36 text-xs"
                    >
                      <option value="all">All statuses</option>
                      <option value="ready">Ready to sell</option>
                      <option value="partly_ready">Partly ready</option>
                      <option value="waiting">Waiting for stock</option>
                    </Select>
                  )}
                </div>
              }
            />

            <div
              key={activeHistoryTab}
              id="customer-history-panel"
              role="tabpanel"
              aria-labelledby={`customer-history-tab-${activeHistoryTab}`}
              className="animate-fade-in pt-4"
            >
              {activeHistoryTab === "deliveries" ? (
                <>
                  <CustomerDeliveriesList
                    session={session}
                    deliveries={currentDeliveries}
                    emptyMessage="No sales recorded yet."
                    showCustomer={isAllCustomersView}
                    variant="detail"
                    onOpenDeliveryBatch={(batchKey, custName) =>
                      onOpenCustomerDeliver?.(
                        custName || activeCustomer?.name || "",
                        null,
                        "deliveries",
                        batchKey,
                      )
                    }
                    onOpenVoucher={(voucherId) => onOpenOrder?.(voucherId)}
                  />
                  <Pagination
                    page={currentDeliveriesPage}
                    pageCount={deliveriesPageCount}
                    onPageChange={setDeliveriesPage}
                  />
                </>
              ) : filteredPendingRows.length === 0 ? (
                <div className="rounded-xl border border-dashed border-border bg-bg-base p-8 text-center text-xs text-text-muted space-y-1">
                  <p className="font-medium text-text-secondary">
                    Nothing left to sell.
                  </p>
                  <p>
                    Customer items appear here automatically once assigned on a
                    supplier voucher.
                  </p>
                </div>
              ) : (
                <div className="space-y-6">
                  {pendingProductGroups.map((group) => {
                    const summary = pendingDaySummaryByLabel.get(group.label);
                    const dayVouchers = summary?.vouchers ?? 0;
                    const daySuppliers = summary?.suppliers ?? 0;
                    const dayCustomers = summary?.customers ?? 0;
                    const dayProducts = summary?.products ?? 0;
                    const dayTotalPairs = summary?.totalPairs ?? 0;
                    return (
                    <section key={group.label} className="space-y-2.5">
                      <div className="space-y-1.5 px-1 pt-1">
                        <div className="flex flex-wrap items-center justify-between gap-2.5">
                          <h3 className="text-sm font-semibold text-text-primary">
                            {group.label}
                          </h3>
                          <span className="inline-flex items-center rounded-lg border border-border/70 bg-bg-base px-3 py-1 font-mono text-xs font-semibold text-brand shadow-2xs tabular-nums">
                            {formatSets(dayTotalPairs)}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-text-muted tabular-nums">
                          <span>
                            <strong className="font-semibold text-text-primary">
                              {dayVouchers}
                            </strong>{" "}
                            {dayVouchers === 1 ? "voucher" : "vouchers"}
                          </span>
                          <span>·</span>
                          <span>
                            <strong className="font-semibold text-text-primary">
                              {daySuppliers}
                            </strong>{" "}
                            {daySuppliers === 1 ? "supplier" : "suppliers"}
                          </span>
                          <span>·</span>
                          <span>
                            <strong className="font-semibold text-text-primary">
                              {dayCustomers}
                            </strong>{" "}
                            {dayCustomers === 1 ? "customer" : "customers"}
                          </span>
                          <span>·</span>
                          <span>
                            <strong className="font-semibold text-text-primary">
                              {dayProducts}
                            </strong>{" "}
                            {dayProducts === 1 ? "product" : "products"}
                          </span>
                        </div>
                      </div>
                      <TableContainer className="rounded-xl border border-border bg-bg-base shadow-xs">
                        <Thead>
                          <Tr>
                            <Th className="w-10 !py-1.5 text-center">#</Th>
                            <Th className="min-w-[13rem] !py-1.5">Product</Th>
                            {isAllCustomersView && (
                              <Th className="min-w-[9rem] !py-1.5">Customer</Th>
                            )}
                            <Th className="min-w-[13rem] !py-1.5">To sell</Th>
                            <Th className="min-w-[10rem] !py-1.5">Supplier</Th>
                            <Th className="w-40 !py-1.5 text-right">Status</Th>
                          </Tr>
                        </Thead>
                        <Tbody>
                          {group.items.map((entry, idx) => {
                            const line = entry.line;
                            const isReady =
                              entry.readyPairs >= entry.remainingPairs &&
                              entry.remainingPairs > 0;
                            const isPartlyReady =
                              !isReady && entry.readyPairs > 0;
                            return (
                              <Tr
                                key={line.voucher_line_id}
                                onClick={() =>
                                  onOpenCustomerDeliver?.(
                                    line.customer_name ||
                                      activeCustomer?.name ||
                                      "",
                                    entry.voucher_date || null,
                                    "items",
                                  )
                                }
                                className="cursor-pointer hover:bg-bg-subtle/40"
                              >
                                <Td className="!py-2 text-center font-mono text-xs text-text-muted">
                                  {idx + 1}
                                </Td>
                                <Td className="!py-2 text-xs">
                                  <ProductCell
                                    stockCode={line.stock_code}
                                    displayCode={line.display_stock_code}
                                    groups={
                                      line.inventory_groups?.length
                                        ? line.inventory_groups.map(
                                            (g) =>
                                              GROUP_LABELS[g as ProductGroup] ??
                                              g,
                                          )
                                        : line.product_group &&
                                            line.product_group !== "other"
                                          ? [
                                              GROUP_LABELS[
                                                line.product_group as ProductGroup
                                              ] ?? line.product_group,
                                            ]
                                          : undefined
                                    }
                                    description={line.description}
                                  />
                                </Td>
                                {isAllCustomersView && (
                                  <Td className="!py-2 text-xs font-medium text-text-primary whitespace-nowrap">
                                    {line.customer_name || "—"}
                                  </Td>
                                )}
                                <Td className="!py-2">
                                  <ChipsWithTotal
                                    breakdown={entry.remText}
                                    unit={line.unit}
                                    totalPairs={entry.remainingPairs}
                                    conversions={line.unit_conversions}
                                  />
                                </Td>
                                <Td className="!py-2 text-xs text-text-primary">
                                  <div
                                    onClick={(e) => e.stopPropagation()}
                                    className="flex flex-col items-start leading-tight"
                                  >
                                    <span className="truncate font-medium">
                                      {entry.supplier_name || "—"}
                                    </span>
                                    {onOpenOrder ? (
                                      <span
                                        role="link"
                                        tabIndex={0}
                                        onClick={() => {
                                          if (hasTextSelection()) return;
                                          onOpenOrder(entry.voucher_id);
                                        }}
                                        onKeyDown={(e) => {
                                          if (e.key === "Enter" || e.key === " ") {
                                            e.preventDefault();
                                            onOpenOrder(entry.voucher_id);
                                          }
                                        }}
                                        className="select-text mt-0.5 cursor-pointer font-mono text-[11px] font-normal text-brand hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand rounded"
                                      >
                                        {entry.voucher_no}
                                      </span>
                                    ) : (
                                      <span className="mt-0.5 font-mono text-[11px] text-text-muted">
                                        {entry.voucher_no}
                                      </span>
                                    )}
                                  </div>
                                </Td>
                                <Td className="!py-2 text-right whitespace-nowrap">
                                  {isReady ? (
                                    <Pill
                                      tone="brand"
                                      size="sm"
                                      label="Ready to sell"
                                    />
                                  ) : isPartlyReady ? (
                                    <Pill
                                      tone="warning"
                                      size="sm"
                                      label="Partly ready"
                                    />
                                  ) : (
                                    <Pill
                                      tone="neutral"
                                      size="sm"
                                      label="Waiting for stock"
                                    />
                                  )}
                                </Td>
                              </Tr>
                            );
                          })}
                        </Tbody>
                      </TableContainer>
                    </section>
                    );
                  })}
                  <Pagination
                    page={currentToDeliverPage}
                    pageCount={toDeliverPageCount}
                    onPageChange={setToDeliverPage}
                  />
                </div>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div className="flex min-w-0 flex-1 items-center justify-center bg-bg-base p-8 text-center text-xs text-text-muted">
          Select a customer to view needs, stock, and balance.
        </div>
      )}

      {/* Select Customer to Sell Modal (from All view) */}
      <Modal
        open={sellPickerOpen}
        onClose={() => setSellPickerOpen(false)}
        title="Select customer to sell"
        size="sm"
      >
        <div className="space-y-3">
          <div className="relative flex items-center">
            <SearchIcon className="pointer-events-none absolute left-3 h-4 w-4 text-text-muted" />
            <input
              type="search"
              autoFocus
              value={sellPickerQuery}
              onChange={(e) => setSellPickerQuery(e.target.value)}
              placeholder="Search customer..."
              className="h-9 w-full rounded-lg border border-border bg-bg-base pl-9 pr-3 text-xs text-text-primary placeholder:text-text-muted focus:border-brand focus:outline-none"
            />
          </div>
          <div className="max-h-72 overflow-y-auto divide-y divide-border/60 rounded-lg border border-border bg-bg-base">
            {customerList
              .filter(
                (c) =>
                  c.active &&
                  (!sellPickerQuery.trim() ||
                    c.name
                      .toLowerCase()
                      .includes(sellPickerQuery.trim().toLowerCase())),
              )
              .map((c) => (
                <button
                  key={c.name}
                  type="button"
                  onClick={() => {
                    setSellPickerOpen(false);
                    onOpenCustomerDeliver?.(c.name, null, "items");
                  }}
                  className="flex w-full cursor-pointer items-center justify-between gap-3 px-3.5 py-2.5 text-left text-xs transition-colors hover:bg-bg-subtle"
                >
                  <div className="min-w-0">
                    <div className="truncate font-semibold text-text-primary">
                      {c.name}
                    </div>
                    {c.address && (
                      <div className="truncate text-[11px] text-text-muted">
                        {c.address}
                      </div>
                    )}
                  </div>
                  {c.balanceDue > 0 && (
                    <span className="shrink-0 font-mono text-[11px] font-medium text-text-secondary tabular-nums">
                      Due {formatKyat(c.balanceDue)}
                    </span>
                  )}
                </button>
              ))}
          </div>
        </div>
      </Modal>

      {/* Add / Edit Customer Modal */}
      {(isAddCustomerModalOpen || isEditCustomerModalOpen) && (
        <ContactFormModal
          copy={{
            noun: "customer",
            nameLabel: "Customer name",
            phoneLabel: "Phone number",
            addressLabel: "Customer address",
            namePlaceholder: "e.g. Ko Aung (North City)",
            phonePlaceholder: "e.g. 0912345678",
            addressPlaceholder: "e.g. 84th St, North City",
          }}
          isEdit={isEditCustomerModalOpen}
          name={formName}
          setName={setFormName}
          phone={formPhone}
          setPhone={setFormPhone}
          address={formAddress}
          setAddress={setFormAddress}
          saving={isSavingCustomer}
          initialFocus={contactModalFocus}
          existingNames={customerList.map((c) => c.name)}
          onSave={handleSaveCustomer}
          onClose={() => {
            setIsAddCustomerModalOpen(false);
            setIsEditCustomerModalOpen(false);
          }}
        />
      )}

      {pendingDeleteCustomer && (
        <DangerConfirmDialog
          isOpen={Boolean(pendingDeleteCustomer)}
          title={`Permanently delete customer "${pendingDeleteCustomer.name}"`}
          description={
            isLoadingCustomerDeleteImpact
              ? "Checking all orders, payments, deliveries, and allocations for this customer..."
              : customerDeleteImpact?.has_records
                ? `This will permanently delete "${pendingDeleteCustomer.name}" along with all ${customerDeleteImpact.total_records} related record(s) listed below. Any supplier voucher lines referencing this customer will keep the voucher and clear the customer tag.`
                : `Are you sure you want to completely delete customer "${pendingDeleteCustomer.name}"? This customer has never had any orders or payments.`
          }
          impactTitle="Affected Records & Master Data"
          impactItems={[
            {
              label: "Customer Profile",
              count: pendingDeleteCustomer.name,
              detail: pendingDeleteCustomer.address
                ? `Address: ${pendingDeleteCustomer.address}`
                : "Master customer entry",
              severity: "danger",
            },
            ...(pendingDeleteCustomer.phone
              ? [
                  {
                    label: "Phone & Contact Info",
                    detail: pendingDeleteCustomer.phone,
                    severity: "danger" as const,
                  },
                ]
              : []),
            ...(customerDeleteImpact
              ? (
                  [
                    ["orders", "Customer Orders", "danger", "Orders, order lines, and linked payments will be deleted"],
                    ["payments", "Payments", "danger", "Order and voucher customer payment records will be deleted"],
                    ["stock_movements", "Sales / Stock Movements", "danger", "Customer sales will be deleted"],
                    ["write_offs", "Write-offs / Issues", "danger", "Related issue logs will be deleted"],
                    ["allocation_events", "Allocation Records", "danger", "Allocation history rows will be deleted"],
                    ["cleared_voucher_lines", "Supplier Voucher Lines (tag cleared)", "warning", "Supplier vouchers remain intact; customer tag will be cleared"],
                  ] as const
                )
                  .filter(([key]) => (customerDeleteImpact.counts[key] ?? 0) > 0)
                  .map(([key, label, severity, detail]) => ({
                    label,
                    count: customerDeleteImpact.counts[key],
                    detail,
                    severity,
                  }))
              : []),
          ]}
          blockingMessage={
            customerDeleteImpactError
              ? `Could not verify customer records: ${customerDeleteImpactError}`
              : !canCascadeDelete && customerDeleteImpact?.has_records
                ? "Only administrators can cascade-delete a customer with existing records. Use Deactivate instead."
                : null
          }
          expectedMatch={pendingDeleteCustomer.name}
          typeInstruction={`To confirm permanent deletion, please type "${pendingDeleteCustomer.name}" in the box below:`}
          confirmLabel={
            customerDeleteImpact?.has_records
              ? "Delete Customer & All Records"
              : "Permanently Delete"
          }
          loading={isDeletingCustomer || isLoadingCustomerDeleteImpact}
          onConfirm={handlePurgeCustomer}
          onCancel={() => {
            setPendingDeleteCustomer(null);
            setCustomerDeleteImpact(null);
            setCustomerDeleteImpactError(null);
          }}
        />
      )}

    </div>
  );
}
export default CustomerPage;
