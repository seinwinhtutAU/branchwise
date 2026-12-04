import { useExplainScreen } from "@renderer/components/features/explain/explainContext";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { type Session } from "@renderer/lib/auth";
import { fetchJson } from "@renderer/lib/queryClient";
import { useWholesaleQuery } from "@renderer/components/features/wholesale/shared/useWholesaleQuery";
import { useToast } from "@renderer/lib/useToast";
import { cn } from "@renderer/lib/utils";
import { Button } from "@renderer/components/ui/Button";
import {
  ChevronLeftIcon,
  DollarIcon,
  FactoryIcon,
  PencilIcon,
  PlusIcon,
  PurchaseIcon,
  SearchIcon,
  TrashIcon,
} from "@renderer/components/ui/icons";
import { DangerConfirmDialog } from "@renderer/components/ui/DangerConfirmDialog";
import { Modal } from "@renderer/components/ui/Modal";
import { ActionsMenu } from "../shared/ui";
import {
  RECEIVINGS_URL,
  SHIPMENTS_URL,
  SUPPLIER_VOUCHERS_URL,
  SUPPLIERS_URL,
  createWholesaleSupplier,
  deleteSupplierVoucher,
  deleteWholesaleSupplier,
  getWholesaleSupplierDeleteImpact,
  receivingsFromWire,
  shipmentsFromWire,
  updateWholesaleSupplier,
  vouchersFromWire,
  type ReceivingWire,
  type ShipmentWire,
  type SupplierVoucherWire,
  type WholesaleSupplierDeleteImpact,
  type WholesaleSupplierWire,
} from "@renderer/components/features/wholesale/shared/api";
import {
  WHOLESALE_QUERY_KEYS,
  invalidateWholesale,
  invalidateWholesaleSuppliers,
  invalidateWholesaleVouchers,
} from "@renderer/components/features/wholesale/shared/queryKeys";
import {
  ALL_TRANSFERS_URL,
  type StockTransfer,
} from "@renderer/components/features/wholesale/vouchers/stockTransfersApi";
import {
  paymentStatus as voucherPaymentStatus,
  receivingStatus,
  voucherAmount,
  voucherBalance,
  voucherStage,
  type SupplierVoucher,
} from "@renderer/components/features/wholesale/vouchers/supplierVouchers";
import {
  formatDate,
  formatKyat,
  groupByDateDescending,
} from "@renderer/components/features/wholesale/shared/shared";
import { ContactFormModal } from "@renderer/components/features/wholesale/shared/directory/ContactFormModal";
import { DirectoryHeader } from "@renderer/components/features/wholesale/shared/directory/DirectoryHeader";
import { DirectoryRow } from "@renderer/components/features/wholesale/shared/directory/DirectoryRow";
import { HistoryTabs } from "@renderer/components/features/wholesale/shared/directory/HistoryTabs";
import { KpiStrip } from "@renderer/components/features/wholesale/shared/directory/KpiStrip";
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
import { SupplierHistoryList } from "./SupplierHistoryList";
import { SupplierVoucherRow } from "./SupplierVoucherRow";
import { type OpenRelated } from "@renderer/components/features/wholesale/shared/relatedLookup";
import { useDelayedDelete } from "@renderer/components/features/wholesale/shared/useDelayedDelete";
import { type SupplierDashboardFilter } from "@renderer/components/features/wholesale/shared/dashboardDrilldown";
import {
  type SupplierFilterState,
  DEFAULT_SUPPLIER_FILTER,
  dashboardToSupplierFilter,
  type SupplierVoucherStatus,
  type SupplierPaymentStatus,
} from "@renderer/components/features/wholesale/shared/directory/filterTypes";
import {
  matchesSupplierVoucherFilter,
  matchesSupplierFilter,
  matchesSupplierSearch,
  matchingStockCodesForSupplier,
  hasSupplierFilter,
} from "@renderer/components/features/wholesale/shared/directory/filterPredicates";
import { FilterBar } from "@renderer/components/features/wholesale/shared/directory/FilterBar";
import { formatSets } from "../shared/units";

const ALL_SUPPLIERS_KEY = "__ALL_SUPPLIERS__";

export interface SupplierListItem {
  id?: string;
  name: string;
  phone: string;
  address: string;
  active: boolean;
  totalVouchers: number;
  totalPurchased: number;
  balanceOwed: number;
  hasPaymentDue: boolean;
  /** Any voucher with money still outstanding; mirrors Dashboard's Left to pay. */
  hasOpenBalance: boolean;
}

export function SupplierPage({
  session,
  canCascadeDelete = false,
  initialSupplierName,
  focusToken,
  dashboardFilter,
  onClearDashboardFilter,
  onOpenVoucher,
  onVoucherAction,
  onNewPurchase,
  onOpenRecord,
}: {
  session: Session;
  canCascadeDelete?: boolean;
  initialSupplierName?: string | null;
  /** Changes each time another page asks for a specific supplier. */
  focusToken?: number;
  /** A Dashboard summary can open this directory with an operational filter already applied. */
  dashboardFilter?: {
    filter: SupplierDashboardFilter;
    supplierName?: string;
    token: number;
  };
  onClearDashboardFilter?: () => void;
  onOpenVoucher?: (voucherId: string) => void;
  onVoucherAction?: (
    voucherId: string,
    action: "paid" | "costs" | "shipped" | "arrived" | "stockIn" | "stockCount",
  ) => void;
  onNewPurchase?: (supplier: string) => void;
  /** Opens the "What to buy" page for this supplier. */
  onWhatToBuy?: (supplier: string) => void;
  onOpenRecord?: OpenRelated;
}): React.JSX.Element {
  const queryClient = useQueryClient();
  // Takes part in explain mode; what is owed to a supplier comes from the assistant's suppliers-owed tool.
  useExplainScreen({ tab: null, branchId: null, dateFrom: null, dateTo: null });
  const showToast = useToast();
  const delayedDelete = useDelayedDelete<SupplierListItem>();
  const voucherDelete = useDelayedDelete<string>();

  const {
    width: supplierPanelWidth,
    setWidth: setSupplierPanelWidth,
    collapsed: supplierPanelCollapsed,
    toggleCollapsed: toggleSupplierPanelCollapsed,
  } = useDirectoryPanel("suppliers");
  const [searchQuery, setSearchQuery] = useState("");
  const [detailSearchQuery, setDetailSearchQuery] = useState("");
  const [newVoucherPickerOpen, setNewVoucherPickerOpen] = useState(false);
  const [newVoucherPickerQuery, setNewVoucherPickerQuery] = useState("");
  const [showInactive, setShowInactive] = useState(false);
  const [activeVoucherTab, setActiveVoucherTab] = useState<
    "not_received" | "received" | "history"
  >("not_received");
  const [tabDateFilter, setTabDateFilter] = useState<TabDateFilterValue>(
    DEFAULT_TAB_DATE_FILTER,
  );
  const [openVouchersPage, setOpenVouchersPage] = useState(1);
  const [historyPage, setHistoryPage] = useState(1);
  const [fullyReceivedPage, setFullyReceivedPage] = useState(1);
  const [selectedSupplierName, setSelectedSupplierName] = useState<string>(
    initialSupplierName ?? ALL_SUPPLIERS_KEY,
  );

  useEffect(() => {
    setDetailSearchQuery("");
  }, [selectedSupplierName]);

  useEffect(() => {
    setOpenVouchersPage(1);
    setHistoryPage(1);
    setFullyReceivedPage(1);
  }, [selectedSupplierName, activeVoucherTab, tabDateFilter, detailSearchQuery]);
  const [supplierFilter, setSupplierFilter] = useState<SupplierFilterState>(
    DEFAULT_SUPPLIER_FILTER,
  );
  const handledDashboardFilterToken = useRef(0);

  // This page now stays open in the background, so a request from elsewhere to look at a
  // specific supplier arrives as a changed prop rather than as a fresh mount.
  useEffect(() => {
    if (!focusToken || !initialSupplierName) return;
    setSelectedSupplierName(initialSupplierName);
  }, [focusToken, initialSupplierName]);
  useEffect(() => {
    if (
      !dashboardFilter ||
      dashboardFilter.token === handledDashboardFilterToken.current
    )
      return;
    handledDashboardFilterToken.current = dashboardFilter.token;
    setSupplierFilter(dashboardToSupplierFilter(dashboardFilter.filter));
    setSearchQuery("");
    if (dashboardFilter.supplierName) {
      setSelectedSupplierName(dashboardFilter.supplierName);
    }
    setActiveVoucherTab("not_received");
  }, [dashboardFilter]);

  // Modals state
  const [isEditSupplierModalOpen, setIsEditSupplierModalOpen] = useState(false);
  const [isAddSupplierModalOpen, setIsAddSupplierModalOpen] = useState(false);
  const [contactModalFocus, setContactModalFocus] = useState<
    "name" | "phone" | "address"
  >("name");
  const [payPickerOpen, setPayPickerOpen] = useState(false);
  const [pendingDeleteSupplier, setPendingDeleteSupplier] = useState<SupplierListItem | null>(null);
  const [supplierDeleteImpact, setSupplierDeleteImpact] = useState<WholesaleSupplierDeleteImpact | null>(null);
  const [supplierDeleteImpactError, setSupplierDeleteImpactError] = useState<string | null>(null);
  const [isLoadingSupplierDeleteImpact, setIsLoadingSupplierDeleteImpact] = useState(false);
  const [isDeletingSupplier, setIsDeletingSupplier] = useState(false);
  const [mobileShowDetail, setMobileShowDetail] = useState(false);

  // Form state
  const [formName, setFormName] = useState("");
  const [formPhone, setFormPhone] = useState("");
  const [formAddress, setFormAddress] = useState("");
  const [isSavingSupplier, setIsSavingSupplier] = useState(false);

  // Queries
  const suppliersQuery = useWholesaleQuery({
    // Keep the inactive master records so a supplier with vouchers is not
    // reintroduced below as a legacy, active-only supplier.
    queryKey: [...WHOLESALE_QUERY_KEYS.suppliers, "including-inactive"],
    queryFn: ({ signal }) =>
      fetchJson<WholesaleSupplierWire[]>(
        `${SUPPLIERS_URL}?active_only=false&page_size=2000`,
        session,
        signal,
      ),
  });

  const allTransfersQuery = useWholesaleQuery({
    queryKey: [...WHOLESALE_QUERY_KEYS.transfers, "all"],
    queryFn: ({ signal }) => fetchJson<StockTransfer[]>(ALL_TRANSFERS_URL, session, signal),
  });
  const allTransfers = useMemo(
    () => allTransfersQuery.data ?? [],
    [allTransfersQuery.data],
  );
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

  const shipmentsQuery = useWholesaleQuery({
    queryKey: WHOLESALE_QUERY_KEYS.shipments,
    queryFn: ({ signal }) =>
      fetchJson<ShipmentWire[]>(`${SHIPMENTS_URL}?page_size=2000`, session, signal),
    select: shipmentsFromWire,
  });

  const receivingsQuery = useWholesaleQuery({
    queryKey: WHOLESALE_QUERY_KEYS.receivings,
    queryFn: ({ signal }) =>
      fetchJson<ReceivingWire[]>(`${RECEIVINGS_URL}?page_size=2000`, session, signal),
    select: receivingsFromWire,
  });

  const allSuppliers = useMemo(
    () => suppliersQuery.data ?? [],
    [suppliersQuery.data],
  );
  const allVouchers = useMemo(
    () => (vouchersQuery.data ?? []).filter((voucher) => voucher.status !== "cancelled"),
    [vouchersQuery.data],
  );
  const allShipments = useMemo(
    () => shipmentsQuery.data ?? [],
    [shipmentsQuery.data],
  );
  const allReceivings = useMemo(
    () => receivingsQuery.data ?? [],
    [receivingsQuery.data],
  );

  const supplierIdByNormName = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of allSuppliers) {
      const norm = (s.name || "").trim().toLowerCase();
      if (norm) map.set(norm, s.supplier_id);
    }
    return map;
  }, [allSuppliers]);

  // Group vouchers by supplier_id when known, falling back to normalized name
  const vouchersBySupplier = useMemo(() => {
    const map = new Map<string, SupplierVoucher[]>();
    for (const voucher of allVouchers) {
      const norm = (voucher.supplier_name || "").trim().toLowerCase();
      const matchedId = voucher.supplier_id ?? supplierIdByNormName.get(norm);
      const groupKey = matchedId ? `id:${matchedId}` : `name:${norm}`;
      const list = map.get(groupKey) ?? [];
      list.push(voucher);
      map.set(groupKey, list);
    }
    for (const list of map.values()) {
      list.sort((a, b) =>
        (b.voucher_date || "").localeCompare(a.voucher_date || ""),
      );
    }
    return map;
  }, [allVouchers, supplierIdByNormName]);

  // Group shipments by supplier_id when known, falling back to normalized name
  const shipmentsBySupplier = useMemo(() => {
    const map = new Map<string, typeof allShipments>();
    for (const s of allShipments) {
      const norm = (s.supplier_name || "").trim().toLowerCase();
      const matchedId = s.supplier_id ?? supplierIdByNormName.get(norm);
      const groupKey = matchedId ? `id:${matchedId}` : `name:${norm}`;
      const list = map.get(groupKey) ?? [];
      list.push(s);
      map.set(groupKey, list);
    }
    return map;
  }, [allShipments, supplierIdByNormName]);

  // Which stage a voucher is at decides which list and group it sits in.
  const stageOf = useCallback(
    (voucher: SupplierVoucher) => {
      const norm = (voucher.supplier_name || "").trim().toLowerCase();
      const matchedId = voucher.supplier_id ?? supplierIdByNormName.get(norm);
      const groupKey = matchedId ? `id:${matchedId}` : `name:${norm}`;
      return voucherStage(
        voucher,
        (shipmentsBySupplier.get(groupKey) ?? []).filter(
          (shipment) => shipment.voucher_no === voucher.voucher_no,
        ),
        allTransfers,
      );
    },
    [shipmentsBySupplier, supplierIdByNormName, allTransfers],
  );

  const suppliersCountingProducts = useMemo(() => {
    const keys = new Set<string>();
    for (const [groupKey, vouchers] of vouchersBySupplier) {
      const shipments = shipmentsBySupplier.get(groupKey) ?? [];
      if (
        vouchers.some((voucher) => {
          const status = receivingStatus(voucher);
          return (
            status !== "fully_received" &&
            (status === "partly_received" ||
              shipments.some(
                (shipment) =>
                  shipment.voucher_no === voucher.voucher_no &&
                  shipment.final_received_packages > 0,
              ))
          );
        })
      ) {
        keys.add(groupKey);
      }
    }
    return keys;
  }, [vouchersBySupplier, shipmentsBySupplier]);

  // Combined supplier directory list
  const supplierList = useMemo(() => {
    const seen = new Set<string>();
    const list: SupplierListItem[] = [];

    // From master data
    for (const s of allSuppliers) {
      const norm = (s.name || "").trim().toLowerCase();
      if (!norm) continue;
      const groupKey = `id:${s.supplier_id}`;
      if (seen.has(groupKey)) continue;
      seen.add(groupKey);
      const vouchers = vouchersBySupplier.get(groupKey) ?? [];
      const totalPurchased = vouchers.reduce(
        (sum, v) => sum + voucherAmount(v),
        0,
      );
      const balanceOwed = vouchers.reduce(
        (sum, v) => sum + voucherBalance(v),
        0,
      );
      const hasPaymentDue = vouchers.some(
        (voucher) =>
          stageOf(voucher) === "Stocked in warehouse" &&
          voucherBalance(voucher) > 0,
      );
      const hasOpenBalance = vouchers.some(
        (voucher) => voucherBalance(voucher) > 0,
      );
      list.push({
        id: s.supplier_id,
        name: s.name,
        phone: s.phone || "",
        address: s.address || "",
        active: s.active !== false,
        totalVouchers: vouchers.length,
        totalPurchased,
        balanceOwed,
        hasPaymentDue,
        hasOpenBalance,
      });
    }

    // From vouchers not matched to master data
    for (const [groupKey, vouchers] of vouchersBySupplier.entries()) {
      if (seen.has(groupKey)) continue;
      seen.add(groupKey);
      const name =
        vouchers[0]?.supplier_name || groupKey.replace(/^name:/, "");
      if (!name.trim()) continue;
      const totalPurchased = vouchers.reduce(
        (sum, v) => sum + voucherAmount(v),
        0,
      );
      const balanceOwed = vouchers.reduce(
        (sum, v) => sum + voucherBalance(v),
        0,
      );
      const hasPaymentDue = vouchers.some(
        (voucher) =>
          stageOf(voucher) === "Stocked in warehouse" &&
          voucherBalance(voucher) > 0,
      );
      const hasOpenBalance = vouchers.some(
        (voucher) => voucherBalance(voucher) > 0,
      );
      list.push({
        name,
        phone: "",
        address: "",
        active: true,
        totalVouchers: vouchers.length,
        totalPurchased,
        balanceOwed,
        hasPaymentDue,
        hasOpenBalance,
      });
    }

    return list.sort((a, b) => {
      const keyA = a.id
        ? `id:${a.id}`
        : `name:${(a.name || "").trim().toLowerCase()}`;
      const keyB = b.id
        ? `id:${b.id}`
        : `name:${(b.name || "").trim().toLowerCase()}`;
      const aCounting = suppliersCountingProducts.has(keyA);
      const bCounting = suppliersCountingProducts.has(keyB);
      const priorityA = aCounting ? 0 : a.hasPaymentDue ? 1 : 2;
      const priorityB = bCounting ? 0 : b.hasPaymentDue ? 1 : 2;
      if (priorityA !== priorityB) return priorityA - priorityB;
      if (b.balanceOwed !== a.balanceOwed) return b.balanceOwed - a.balanceOwed;
      return a.name.localeCompare(b.name);
    });
  }, [allSuppliers, vouchersBySupplier, suppliersCountingProducts, stageOf]);

  const filteredSuppliers = useMemo(() => {
    let list = supplierList;
    if (!showInactive) {
      list = list.filter((s) => s.active && !delayedDelete.isPending(s.name));
    }
    if (searchQuery.trim()) {
      list = list.filter((s) => {
        const groupKey = s.id
          ? `id:${s.id}`
          : `name:${(s.name || "").trim().toLowerCase()}`;
        return matchesSupplierSearch(
          s,
          vouchersBySupplier.get(groupKey) ?? [],
          searchQuery,
        );
      });
    }
    list = list.filter((supplier) => {
      const groupKey = supplier.id
        ? `id:${supplier.id}`
        : `name:${(supplier.name || "").trim().toLowerCase()}`;
      return matchesSupplierFilter(
        supplier,
        vouchersBySupplier.get(groupKey) ?? [],
        supplierFilter,
        shipmentsBySupplier.get(groupKey) ?? [],
        allTransfers,
      );
    });
    return list;
  }, [
    supplierList,
    showInactive,
    delayedDelete,
    searchQuery,
    supplierFilter,
    vouchersBySupplier,
    shipmentsBySupplier,
    allTransfers,
  ]);

  const isAllSuppliersView = selectedSupplierName === ALL_SUPPLIERS_KEY;

  const activeSupplier = useMemo(() => {
    if (isAllSuppliersView) return undefined;
    if (selectedSupplierName) {
      const match = filteredSuppliers.find(
        (supplier) => supplier.name === selectedSupplierName,
      );
      if (match) return match;
    }
    return filteredSuppliers[0];
  }, [filteredSuppliers, isAllSuppliersView, selectedSupplierName]);

  useEffect(() => {
    setHistoryPage(1);
    setFullyReceivedPage(1);
  }, [activeSupplier?.name]);

  const activeSupplierKey = activeSupplier
    ? activeSupplier.id
      ? `id:${activeSupplier.id}`
      : `name:${(activeSupplier.name || "").trim().toLowerCase()}`
    : "";

  const activeSupplierVouchers = useMemo(() => {
    if (isAllSuppliersView) {
      return allVouchers.filter(
        (voucher) => !voucherDelete.isPending(voucher.voucher_id),
      );
    }
    if (!activeSupplierKey) return [];
    return (vouchersBySupplier.get(activeSupplierKey) ?? []).filter(
      (voucher) => !voucherDelete.isPending(voucher.voucher_id),
    );
  }, [isAllSuppliersView, allVouchers, activeSupplierKey, vouchersBySupplier, voucherDelete]);

  const supplierHistory = useMemo(() => {
    const payments = activeSupplierVouchers.flatMap((voucher) =>
      voucher.payment.payments
        .filter((payment) => (payment.direction ?? "supplier") !== "customer")
        .map((payment) => ({
          id: `payment-${payment.payment_id}`,
          date: payment.paid_on,
          voucherNo: voucher.voucher_no,
          voucherId: voucher.voucher_id,
          type: "Payment" as const,
          details: isAllSuppliersView && voucher.supplier_name
            ? `${voucher.supplier_name} · ${payment.note || "Payment"}`
            : payment.note || "—",
          amount: payment.amount,
          imageUrl: payment.image_url,
          imageUrls: payment.image_urls,
        })),
    );
    const vouchersWithCosts = new Set<string>();
    const voucherCosts = activeSupplierVouchers.flatMap((voucher) => {
      const list = voucher.costs ?? [];
      if (list.length > 0) vouchersWithCosts.add(voucher.voucher_no);
      return list.map((cost) => ({
        id: `cost-${cost.cost_id}`,
        date: cost.cost_date,
        voucherNo: voucher.voucher_no,
        voucherId: voucher.voucher_id,
        type: "Transport cost" as const,
        details:
          [
            isAllSuppliersView ? voucher.supplier_name : "",
            cost.stage,
            cost.carrier,
            cost.kind,
            cost.note,
          ]
            .filter(Boolean)
            .join(" · ") || "—",
        amount: cost.amount,
        imageUrl: cost.image_url,
        imageUrls: cost.image_urls,
      }));
    });
    const fallbackCosts =
      isAllSuppliersView || activeSupplier
        ? allReceivings
            .filter(
              (receiving) =>
                Boolean(receiving.voucher_no) &&
                (isAllSuppliersView ||
                  receiving.supplier_name === activeSupplier?.name) &&
                !vouchersWithCosts.has(receiving.voucher_no!),
            )
            .flatMap((receiving) =>
              receiving.costs.map((cost) => ({
                id: `cost-${cost.cost_id}`,
                date: cost.cost_date,
                voucherNo: receiving.voucher_no ?? "—",
                voucherId: activeSupplierVouchers.find(
                  (voucher) => voucher.voucher_no === receiving.voucher_no,
                )?.voucher_id,
                type: "Transport cost" as const,
                details:
                  [
                    isAllSuppliersView ? receiving.supplier_name : "",
                    cost.stage,
                    cost.carrier,
                    cost.kind,
                    cost.note,
                  ]
                    .filter(Boolean)
                    .join(" · ") || "—",
                amount: cost.amount,
                imageUrl: cost.image_url,
                imageUrls: cost.image_urls,
              })),
            )
        : [];

    return [...payments, ...voucherCosts, ...fallbackCosts].sort((a, b) =>
      b.date.localeCompare(a.date),
    );
  }, [isAllSuppliersView, activeSupplier, activeSupplierVouchers, allReceivings]);

  // Open until it has been moved to a warehouse and paid.
  const notFullyReceivedAndPaidVouchers = useMemo(() => {
    const list = activeSupplierVouchers.filter(
      (voucher) =>
        stageOf(voucher) !== "Stocked in warehouse" ||
        voucherPaymentStatus(voucher) !== "paid",
    );
    if (hasSupplierFilter(supplierFilter)) {
      const shipments =
        shipmentsBySupplier.get(activeSupplierKey) ?? [];
      return list.filter((voucher) =>
        matchesSupplierVoucherFilter(
          voucher,
          supplierFilter,
          shipments,
          allTransfers,
        ),
      );
    }
    return list;
  }, [
    activeSupplierVouchers,
    stageOf,
    supplierFilter,
    shipmentsBySupplier,
    activeSupplierKey,
    allTransfers,
  ]);

  const fullyReceivedAndPaidVouchers = useMemo(() => {
    const list = activeSupplierVouchers.filter(
      (voucher) =>
        stageOf(voucher) === "Stocked in warehouse" &&
        voucherPaymentStatus(voucher) === "paid",
    );
    if (hasSupplierFilter(supplierFilter)) {
      const shipments =
        shipmentsBySupplier.get(activeSupplierKey) ?? [];
      return list.filter((voucher) =>
        matchesSupplierVoucherFilter(
          voucher,
          supplierFilter,
          shipments,
          allTransfers,
        ),
      );
    }
    return list;
  }, [
    activeSupplierVouchers,
    stageOf,
    supplierFilter,
    shipmentsBySupplier,
    activeSupplierKey,
    allTransfers,
  ]);

  const matchesDetailVoucherSearch = useCallback(
    (v: (typeof allVouchers)[number]): boolean => {
      if (!detailSearchQuery.trim()) return true;
      const q = detailSearchQuery.trim().toLowerCase();
      const hay = [
        v.voucher_no,
        v.supplier_name,
        v.note,
        ...(v.lines ?? []).flatMap((l) => [
          l.stock_code,
          l.display_stock_code,
          l.description,
          l.customer_name,
        ]),
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    },
    [detailSearchQuery],
  );

  const historyPageSize = 10;
  const filteredOpenVouchers = useMemo(
    () =>
      notFullyReceivedAndPaidVouchers.filter(
        (v) =>
          matchesDateRange(v.voucher_date, tabDateFilter) &&
          matchesDetailVoucherSearch(v),
      ),
    [notFullyReceivedAndPaidVouchers, tabDateFilter, matchesDetailVoucherSearch],
  );
  // KPIs always reflect the supplier's open position (decoupled from TabDateFilter).
  const warehouseKnown = notFullyReceivedAndPaidVouchers.every(
    (voucher) =>
      voucher.received_quantity_pairs === 0 ||
      (voucher.to_move_pairs !== undefined &&
        voucher.to_count_pairs !== undefined),
  );
  const warehousePairs = notFullyReceivedAndPaidVouchers.reduce(
    (sum, voucher) =>
      sum +
      Math.max(
        0,
        voucher.received_quantity_pairs -
          (voucher.to_move_pairs ?? 0) -
          (voucher.to_count_pairs ?? 0),
      ),
    0,
  );
  const onTheWayPairs = notFullyReceivedAndPaidVouchers.reduce(
    (sum, voucher) =>
      sum +
      Math.max(0, voucher.total_quantity_pairs - voucher.received_quantity_pairs),
    0,
  );
  const inGatePairs = notFullyReceivedAndPaidVouchers.reduce(
    (sum, voucher) =>
      sum + (voucher.to_move_pairs ?? 0) + (voucher.to_count_pairs ?? 0),
    0,
  );
  const supplierLeftToPay = notFullyReceivedAndPaidVouchers.reduce(
    (sum, voucher) => sum + voucherBalance(voucher),
    0,
  );

  const filteredClosedVouchers = useMemo(
    () =>
      fullyReceivedAndPaidVouchers.filter(
        (v) =>
          matchesDateRange(v.voucher_date, tabDateFilter) &&
          matchesDetailVoucherSearch(v),
      ),
    [fullyReceivedAndPaidVouchers, tabDateFilter, matchesDetailVoucherSearch],
  );
  const filteredSupplierHistory = useMemo(
    () =>
      supplierHistory.filter((entry) => {
        if (!matchesDateRange(entry.date, tabDateFilter)) return false;
        if (!detailSearchQuery.trim()) return true;
        const q = detailSearchQuery.trim().toLowerCase();
        return [entry.voucherNo, entry.type, entry.details]
          .filter(Boolean)
          .join(" ")
          .toLowerCase()
          .includes(q);
      }),
    [supplierHistory, tabDateFilter, detailSearchQuery],
  );

  const openVouchersPageCount = Math.max(
    1,
    Math.ceil(filteredOpenVouchers.length / historyPageSize),
  );
  const historyPageCount = Math.max(
    1,
    Math.ceil(filteredSupplierHistory.length / historyPageSize),
  );
  const fullyReceivedPageCount = Math.max(
    1,
    Math.ceil(filteredClosedVouchers.length / historyPageSize),
  );
  const currentOpenVouchersPage = Math.min(
    openVouchersPage,
    openVouchersPageCount,
  );
  const currentHistoryPage = Math.min(historyPage, historyPageCount);
  const currentFullyReceivedPage = Math.min(
    fullyReceivedPage,
    fullyReceivedPageCount,
  );
  const currentOpenVouchers = filteredOpenVouchers.slice(
    (currentOpenVouchersPage - 1) * historyPageSize,
    currentOpenVouchersPage * historyPageSize,
  );
  const currentSupplierHistory = filteredSupplierHistory.slice(
    (currentHistoryPage - 1) * historyPageSize,
    currentHistoryPage * historyPageSize,
  );
  const currentFullyReceivedVouchers = filteredClosedVouchers.slice(
    (currentFullyReceivedPage - 1) * historyPageSize,
    currentFullyReceivedPage * historyPageSize,
  );

  const activeSupplierShipments = useMemo(() => {
    if (isAllSuppliersView) return allShipments;
    if (!activeSupplierKey) return [];
    return shipmentsBySupplier.get(activeSupplierKey) ?? [];
  }, [isAllSuppliersView, allShipments, activeSupplierKey, shipmentsBySupplier]);

  const voucherGroups = useMemo(() => {
    if (activeVoucherTab === "history") return [];
    const source =
      activeVoucherTab === "received"
        ? currentFullyReceivedVouchers
        : currentOpenVouchers;
    return groupByDateDescending(source, (voucher) => voucher.voucher_date).map(
      (group) => ({
        label: group.label,
        vouchers: group.items,
      }),
    );
  }, [
    activeVoucherTab,
    currentFullyReceivedVouchers,
    currentOpenVouchers,
  ]);

  const voucherDaySummaryByLabel = useMemo(() => {
    const map = new Map<
      string,
      {
        vouchers: number;
        suppliers: number;
        customers: number;
        products: number;
        totalPairs: number;
        customerPairs: number;
        stockPairs: number;
      }
    >();
    if (activeVoucherTab === "history") return map;
    const fullSource =
      activeVoucherTab === "received"
        ? filteredClosedVouchers
        : filteredOpenVouchers;
    for (const group of groupByDateDescending(
      fullSource,
      (voucher) => voucher.voucher_date,
    )) {
      let totalPairs = 0;
      let customerPairs = 0;
      for (const v of group.items) {
        const lineTotal = (v.lines ?? []).reduce(
          (s, l) => s + (l.quantity_pairs ?? 0),
          0,
        );
        const vTotal = v.total_quantity_pairs || lineTotal;
        const vCust = (v.lines ?? []).reduce(
          (s, l) =>
            (l.customer_name ?? "").trim()
              ? s + (l.quantity_pairs ?? 0)
              : s,
          0,
        );
        totalPairs += vTotal;
        customerPairs += Math.min(vTotal, vCust);
      }
      const stockPairs = Math.max(0, totalPairs - customerPairs);
      map.set(group.label, {
        vouchers: group.items.length,
        suppliers: new Set(
          group.items
            .map((v) => (v.supplier_name ?? "").trim().toLowerCase())
            .filter(Boolean),
        ).size,
        customers: new Set(
          group.items.flatMap((v) =>
            (v.lines ?? [])
              .map((l) => (l.customer_name ?? "").trim().toLowerCase())
              .filter(Boolean),
          ),
        ).size,
        products: new Set(
          group.items.flatMap((v) =>
            (v.lines ?? [])
              .map((l) => (l.stock_code ?? "").trim().toLowerCase())
              .filter(Boolean),
          ),
        ).size,
        totalPairs,
        customerPairs,
        stockPairs,
      });
    }
    return map;
  }, [activeVoucherTab, filteredClosedVouchers, filteredOpenVouchers]);

  const visibleSupplierVouchers = voucherGroups.flatMap(
    (group) => group.vouchers,
  );

  const costByVoucherNo = useMemo(() => {
    const totals = new Map<string, { amount: number; count: number }>();
    for (const voucher of allVouchers) {
      for (const cost of voucher.costs ?? []) {
        const current = totals.get(voucher.voucher_no) ?? {
          amount: 0,
          count: 0,
        };
        totals.set(voucher.voucher_no, {
          amount: current.amount + (cost.amount || 0),
          count: current.count + 1,
        });
      }
    }
    for (const receiving of allReceivings) {
      if (!receiving.voucher_no || totals.has(receiving.voucher_no)) continue;
      for (const cost of receiving.costs ?? []) {
        const current = totals.get(receiving.voucher_no) ?? {
          amount: 0,
          count: 0,
        };
        totals.set(receiving.voucher_no, {
          amount: current.amount + (cost.amount || 0),
          count: current.count + 1,
        });
      }
    }
    return totals;
  }, [allVouchers, allReceivings]);

  async function handleSaveSupplier(): Promise<void> {
    if (!formName.trim()) return;
    setIsSavingSupplier(true);
    try {
      if (isEditSupplierModalOpen && activeSupplier?.id) {
        await updateWholesaleSupplier(session, activeSupplier.id, {
          name: formName.trim(),
          phone: formPhone.trim(),
          address: formAddress.trim(),
        });
        showToast("success", "Supplier updated.");
      } else {
        await createWholesaleSupplier(session, {
          name: formName.trim(),
          phone: formPhone.trim(),
          address: formAddress.trim(),
        });
        showToast("success", `Supplier ${formName} created.`);
      }
      await invalidateWholesaleSuppliers(queryClient);
      setSelectedSupplierName(formName.trim());
      setIsEditSupplierModalOpen(false);
      setIsAddSupplierModalOpen(false);
    } catch (err) {
      showToast(
        "error",
        err instanceof Error ? err.message : "Could not save supplier.",
      );
    } finally {
      setIsSavingSupplier(false);
    }
  }

  function handleDeleteVoucher(voucher: SupplierVoucher): void {
    voucherDelete.scheduleDelete({
      id: voucher.voucher_id,
      item: voucher.voucher_id,
      label: `Voucher ${voucher.voucher_no}`,
      onDelete: async (id) => {
        await deleteSupplierVoucher(session, id);
        await invalidateWholesaleVouchers(queryClient);
      },
    });
  }

  function handleToggleActiveSupplier(supp: SupplierListItem): void {
    if (!supp.id) return;
    if (supp.active) {
      delayedDelete.scheduleDelete({
        id: supp.name,
        item: supp,
        label: `Supplier ${supp.name}`,
        verb: "deactivated",
        onDelete: async (item) => {
          if (item.id) {
            await updateWholesaleSupplier(session, item.id, { active: false });
          }
          await invalidateWholesaleSuppliers(queryClient);
        },
      });
    } else {
      void (async () => {
        try {
          await updateWholesaleSupplier(session, supp.id!, { active: true });
          await invalidateWholesaleSuppliers(queryClient);
          showToast("success", `Reactivated ${supp.name}`);
        } catch (err) {
          showToast(
            "error",
            err instanceof Error
              ? err.message
              : "Could not reactivate supplier.",
          );
        }
      })();
    }
  }

  async function openDeleteSupplierModal(supp: SupplierListItem): Promise<void> {
    if (!supp.id) return;
    setPendingDeleteSupplier(supp);
    setSupplierDeleteImpact(null);
    setSupplierDeleteImpactError(null);
    setIsLoadingSupplierDeleteImpact(true);
    try {
      const impact = await getWholesaleSupplierDeleteImpact(session, supp.id);
      setSupplierDeleteImpact(impact);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not inspect delete impact.";
      setSupplierDeleteImpactError(msg);
      showToast("error", msg);
    } finally {
      setIsLoadingSupplierDeleteImpact(false);
    }
  }

  async function handlePurgeSupplier(): Promise<void> {
    if (!pendingDeleteSupplier?.id || supplierDeleteImpactError) return;
    const cascade = Boolean(canCascadeDelete && supplierDeleteImpact?.has_records);
    setIsDeletingSupplier(true);
    try {
      await deleteWholesaleSupplier(session, pendingDeleteSupplier.id, cascade);
      await (cascade
        ? invalidateWholesale(queryClient)
        : invalidateWholesaleSuppliers(queryClient));
      showToast(
        "success",
        cascade
          ? `Supplier "${pendingDeleteSupplier.name}" and all related records were deleted.`
          : `Supplier "${pendingDeleteSupplier.name}" was completely deleted.`,
      );
      setSelectedSupplierName("");
      setMobileShowDetail(false);
      setPendingDeleteSupplier(null);
      setSupplierDeleteImpact(null);
      setSupplierDeleteImpactError(null);
    } catch (err) {
      showToast(
        "error",
        err instanceof Error ? err.message : "Could not delete supplier.",
      );
    } finally {
      setIsDeletingSupplier(false);
    }
  }

  return (
    <div className="-mx-3.5 -mt-3 flex h-[calc(100vh-4.25rem)] overflow-hidden rounded-br-2xl border-y border-r border-border bg-bg-base text-text-primary shadow-sm sm:-mx-4.5 sm:-mt-3.5 sm:h-[calc(100vh-4.125rem)]">
      {/* Left Sidebar: Supplier Directory (hidden in All suppliers global view) */}
      {!isAllSuppliersView && (
      <div
        className={cn(
          "flex shrink-0 flex-col overflow-hidden border-r-2 border-border bg-bg-subtle w-full md:w-[var(--panel-w)]",
          mobileShowDetail ? "hidden md:flex" : "flex",
          supplierPanelCollapsed && "md:hidden",
        )}
        style={{ "--panel-w": `${supplierPanelWidth}px` } as React.CSSProperties}
      >
        <DirectoryHeader
          icon={<FactoryIcon className="h-5 w-5 text-brand" />}
          title="Suppliers"
          searchPlaceholder="Filter suppliers, stock code…"
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          showInactive={showInactive}
          onShowInactiveChange={setShowInactive}
          onNew={() => {
            setFormName("");
            setFormPhone("");
            setFormAddress("");
            setContactModalFocus("name");
            setIsAddSupplierModalOpen(true);
          }}
        >
          <FilterBar
            category1={{
              label: "Voucher status",
              options: [
                { id: "on_the_way", label: "On the way" },
                { id: "at_receiving_gate", label: "At receiving gate" },
                { id: "counted", label: "Counted at receiving" },
                { id: "partly_moved", label: "Partly stocked in warehouse" },
                { id: "moved", label: "Stocked in warehouse" },
              ],
              selected: supplierFilter.voucherStatus,
              onChange: (selected) =>
                setSupplierFilter((prev) => ({
                  ...prev,
                  voucherStatus: selected as SupplierVoucherStatus[],
                })),
            }}
            category2={{
              label: "Payment status",
              options: [
                { id: "not_paid", label: "Unpaid" },
                { id: "partly_paid", label: "Partly paid" },
                { id: "paid", label: "Paid" },
              ],
              selected: supplierFilter.paymentStatus,
              onChange: (selected) =>
                setSupplierFilter((prev) => ({
                  ...prev,
                  paymentStatus: selected as SupplierPaymentStatus[],
                })),
            }}
            onClearAll={() => {
              setSupplierFilter(DEFAULT_SUPPLIER_FILTER);
              onClearDashboardFilter?.();
            }}
            resultCountText={`${filteredSuppliers.length} ${filteredSuppliers.length === 1 ? "supplier" : "suppliers"}`}
          />
        </DirectoryHeader>

        {/* Directory List */}
        <div className="flex-1 overflow-y-auto divide-y divide-border/60">
          {suppliersQuery.isLoading ? (
            <div className="p-8 text-center text-xs text-text-muted">
              Loading suppliers...
            </div>
          ) : filteredSuppliers.length === 0 ? (
            <div className="p-8 text-center space-y-2 text-xs text-text-muted">
              <p>No suppliers matching current filters</p>
              {(hasSupplierFilter(supplierFilter) || searchQuery) && (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setSearchQuery("");
                    setSupplierFilter(DEFAULT_SUPPLIER_FILTER);
                    onClearDashboardFilter?.();
                  }}
                  className="h-7 text-xs"
                >
                  Clear filters
                </Button>
              )}
            </div>
          ) : (
            filteredSuppliers.map((supplier) => {
              const supplierKey = supplier.id
                ? `id:${supplier.id}`
                : `name:${(supplier.name || "").trim().toLowerCase()}`;
              const isSelected = activeSupplier?.name === supplier.name;
              const isPendingDelete = delayedDelete.isPending(supplier.name);
              const isInactive = !supplier.active || isPendingDelete;
              const supplierVouchers =
                vouchersBySupplier.get(supplierKey) ?? [];
              const openVouchers = supplierVouchers.filter(
                (voucher) =>
                  stageOf(voucher) !== "Stocked in warehouse" ||
                  voucherPaymentStatus(voucher) !== "paid",
              );
              const openStages = openVouchers.map((voucher) =>
                stageOf(voucher),
              );
              let statusText: string | null = null;
              let statusTone: "brand" | "warning" | "muted" = "brand";
              if (openStages.includes("At receiving gate")) {
                statusText = "At receiving gate";
                statusTone = "brand";
              } else if (openStages.includes("Counted at receiving")) {
                statusText = "Counted at receiving";
                statusTone = "brand";
              } else if (openStages.includes("Partly stocked in warehouse")) {
                statusText = "Partly stocked in warehouse";
                statusTone = "brand";
              } else if (openStages.includes("On the way")) {
                statusText = "On the way";
                statusTone = "muted";
              } else if (openVouchers.length > 0 && supplier.balanceOwed > 0) {
                statusText = "To pay";
                statusTone = "warning";
              }
              const matchingStockCodes = matchingStockCodesForSupplier(
                supplierVouchers,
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
                  key={supplier.name}
                  name={supplier.name}
                  selected={isSelected}
                  inactive={isInactive}
                  onSelect={() => {
                    setSelectedSupplierName(supplier.name);
                    setMobileShowDetail(true);
                  }}
                  trailing={
                    supplier.balanceOwed > 0 ? (
                      <span className="font-bold text-error tabular-nums text-[11px]">
                        Owed {formatKyat(supplier.balanceOwed)}
                      </span>
                    ) : (
                      <span className="text-text-muted text-[11px] tabular-nums">
                        {formatKyat(supplier.balanceOwed)}
                      </span>
                    )
                  }
                  address={supplier.address || "Supplier"}
                  countLabel={
                    supplierVouchers.length === 0
                      ? "No vouchers"
                      : openVouchers.length === 0
                        ? "All closed"
                        : `${openVouchers.length} open`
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

      {!isAllSuppliersView && (
        <div className="hidden md:contents">
          <PanelResizeHandle
            label="Resize supplier panel"
            width={supplierPanelWidth}
            onWidthChange={setSupplierPanelWidth}
            collapsed={supplierPanelCollapsed}
            onToggleCollapse={toggleSupplierPanelCollapsed}
          />
        </div>
      )}

      {/* Right Main Pane: Supplier Details & Vouchers */}
      {isAllSuppliersView || activeSupplier ? (
        <div
          className={cn(
            "min-w-0 flex-1 flex-col overflow-hidden bg-bg-base",
            mobileShowDetail ? "flex" : "hidden md:flex",
          )}
        >
          {/* Header */}
          <header
            data-explain=""
            className="flex flex-wrap items-start justify-between gap-4 border-b border-border/60 bg-bg-raised/30 px-4 py-4 sm:px-6 sm:py-5"
          >
            <div className="flex min-w-0 flex-1 items-center gap-3 sm:gap-4">
              {!isAllSuppliersView && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setMobileShowDetail(false)}
                  className="md:hidden h-8 w-8 p-0 shrink-0"
                  aria-label="Back to suppliers"
                  title="Back to suppliers"
                >
                  <ChevronLeftIcon className="h-4 w-4" />
                </Button>
              )}
              <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-brand text-white shadow-sm text-xl font-bold">
                <FactoryIcon className="w-7 h-7" />
              </div>
              <div>
                <div className="flex items-center gap-3">
                  <h1 className="text-xl font-bold text-text-primary">
                    {isAllSuppliersView ? "All suppliers" : activeSupplier!.name}
                  </h1>
                  {!isAllSuppliersView && !activeSupplier!.active && (
                    <span className="rounded-full bg-bg-raised px-2.5 py-0.5 text-xs font-semibold uppercase text-text-muted">
                      Inactive
                    </span>
                  )}
                </div>
                {isAllSuppliersView ? (
                  <div className="flex flex-wrap items-center gap-4 text-xs text-text-muted mt-1">
                    <span>
                      {supplierList.filter((s) => s.active).length} active suppliers
                    </span>
                    <span>{activeSupplierVouchers.length} total vouchers</span>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center gap-4 text-xs text-text-muted mt-1">
                    {activeSupplier!.phone ? (
                      <span>Phone: {activeSupplier!.phone}</span>
                    ) : (
                      activeSupplier!.id && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setFormName(activeSupplier!.name);
                            setFormPhone("");
                            setFormAddress(activeSupplier!.address);
                            setContactModalFocus("phone");
                            setIsEditSupplierModalOpen(true);
                          }}
                          className="h-auto px-1 py-0 text-xs font-medium text-brand hover:underline"
                        >
                          + Add phone
                        </Button>
                      )
                    )}
                    {activeSupplier!.address ? (
                      <span>Supplier address: {activeSupplier!.address}</span>
                    ) : (
                      activeSupplier!.id && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setFormName(activeSupplier!.name);
                            setFormPhone(activeSupplier!.phone);
                            setFormAddress("");
                            setContactModalFocus("address");
                            setIsEditSupplierModalOpen(true);
                          }}
                          className="h-auto px-1 py-0 text-xs font-medium text-brand hover:underline"
                        >
                          + Add address
                        </Button>
                      )
                    )}
                    <span>{activeSupplier!.totalVouchers} total vouchers</span>
                  </div>
                )}
              </div>
            </div>

            {/* Action Buttons */}
            <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
              <div
                className="inline-flex items-center rounded-lg border border-border bg-bg-base p-0.5 text-xs font-semibold"
                role="group"
                aria-label="Supplier view mode"
              >
                <button
                  type="button"
                  onClick={() => setSelectedSupplierName(ALL_SUPPLIERS_KEY)}
                  className={cn(
                    "rounded-md px-2.5 py-1 transition-colors",
                    isAllSuppliersView
                      ? "bg-brand text-white"
                      : "text-text-secondary hover:text-text-primary",
                  )}
                >
                  All
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (isAllSuppliersView) {
                      setSelectedSupplierName(filteredSuppliers[0]?.name ?? "");
                    }
                  }}
                  className={cn(
                    "rounded-md px-2.5 py-1 transition-colors",
                    !isAllSuppliersView
                      ? "bg-brand text-white"
                      : "text-text-secondary hover:text-text-primary",
                  )}
                >
                  By supplier
                </button>
              </div>

              {isAllSuppliersView ? (
                <>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      setFormName("");
                      setFormPhone("");
                      setFormAddress("");
                      setIsAddSupplierModalOpen(true);
                    }}
                    className="text-xs gap-1.5"
                  >
                    <PlusIcon className="w-3.5 h-3.5" />
                    Supplier
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={() => {
                      setNewVoucherPickerQuery("");
                      setNewVoucherPickerOpen(true);
                    }}
                    className="bg-brand text-white hover:bg-brand/90 font-bold text-xs gap-1.5"
                  >
                    <PurchaseIcon className="w-4 h-4" />
                    New voucher
                  </Button>
                </>
              ) : (
                <>
                  {activeSupplier!.id && (
                    <ActionsMenu
                      ariaLabel={`Actions for ${activeSupplier!.name}`}
                      items={[
                        {
                          key: "edit",
                          label: "Edit supplier",
                          icon: <PencilIcon className="w-4 h-4" />,
                          onSelect: () => {
                            setFormName(activeSupplier!.name);
                            setFormPhone(activeSupplier!.phone);
                            setFormAddress(activeSupplier!.address);
                            setContactModalFocus("name");
                            setIsEditSupplierModalOpen(true);
                          },
                        },
                        {
                          key: "toggle-active",
                          label: activeSupplier!.active
                            ? "Deactivate"
                            : "Reactivate",
                          onSelect: () =>
                            handleToggleActiveSupplier(activeSupplier!),
                        },
                        ...(canCascadeDelete ||
                        (activeSupplierVouchers.length === 0 &&
                          activeSupplierShipments.length === 0 &&
                          (activeSupplier!.totalVouchers ?? 0) === 0)
                          ? [
                              {
                                key: "delete",
                                label: "Delete",
                                icon: <TrashIcon className="w-4 h-4" />,
                                danger: true,
                                onSelect: () =>
                                  void openDeleteSupplierModal(activeSupplier!),
                              },
                            ]
                          : []),
                      ]}
                    />
                  )}

                  {supplierLeftToPay > 0 && (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        const unpaid = activeSupplierVouchers.filter(
                          (v) => voucherBalance(v) > 0,
                        );
                        if (unpaid.length === 1) {
                          if (onVoucherAction) {
                            onVoucherAction(unpaid[0].voucher_id, "paid");
                          } else {
                            onOpenVoucher?.(unpaid[0].voucher_id);
                          }
                        } else if (unpaid.length > 1) {
                          setPayPickerOpen(true);
                        }
                      }}
                      className="text-xs gap-1.5"
                    >
                      <DollarIcon className="w-3.5 h-3.5 text-success" />
                      Pay supplier
                    </Button>
                  )}

                  <Button
                    size="sm"
                    variant="primary"
                    onClick={() => onNewPurchase?.(activeSupplier!.name)}
                    disabled={!activeSupplier!.active}
                    title={
                      !activeSupplier!.active
                        ? "Cannot create voucher for deactivated supplier"
                        : undefined
                    }
                    className="bg-brand text-white hover:bg-brand/90 font-bold text-xs gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    <PurchaseIcon className="w-4 h-4" />
                    New voucher
                  </Button>
                </>
              )}
            </div>
          </header>

          <p className="bg-bg-base px-5 pt-3 text-xs text-text-muted">
            Open vouchers summary (all dates)
          </p>
          <KpiStrip
            items={[
              {
                label: "On the way",
                description: "Not yet arrived at gate",
                value: onTheWayPairs,
                displayValue: formatSets(onTheWayPairs),
                tone: "neutral",
              },
              {
                label: "In gate",
                description: "At receiving gate",
                value: inGatePairs,
                displayValue: warehouseKnown ? formatSets(inGatePairs) : "—",
                tone: "neutral",
              },
              {
                label: "In warehouse",
                description: "Stocked from open vouchers",
                value: warehousePairs,
                displayValue: warehouseKnown ? formatSets(warehousePairs) : "—",
                tone: "neutral",
              },
              {
                label: "Left to pay",
                value: supplierLeftToPay,
                tone: "balance",
              },
            ]}
          />

          {/* Supplier logistics and voucher list */}
          <div className="flex-1 overflow-y-auto bg-bg-subtle px-6 pb-6 pt-2">
            <HistoryTabs
              ariaLabel="Supplier vouchers"
              idPrefix="supplier-vouchers-tab"
              panelId="supplier-vouchers-panel"
              tabs={[
                {
                  id: "not_received",
                  label: "Open vouchers",
                  count: filteredOpenVouchers.length,
                },
                {
                  id: "received",
                  label: "Closed vouchers",
                  count: filteredClosedVouchers.length,
                },
                {
                  id: "history",
                  label: "Payments & transport costs",
                  count: filteredSupplierHistory.length,
                },
              ]}
              active={activeVoucherTab}
              onChange={setActiveVoucherTab}
              right={
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative flex items-center">
                    <SearchIcon className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-text-muted" />
                    <input
                      type="search"
                      value={detailSearchQuery}
                      onChange={(e) => setDetailSearchQuery(e.target.value)}
                      placeholder={
                        isAllSuppliersView
                          ? "Search supplier, voucher, product..."
                          : "Search voucher, product..."
                      }
                      className="h-7 w-52 rounded-md border border-border bg-bg-base pl-7 pr-2.5 text-xs text-text-primary placeholder:text-text-muted focus:border-brand focus:outline-none"
                    />
                  </div>
                  <TabDateFilter
                    value={tabDateFilter}
                    onChange={setTabDateFilter}
                  />
                </div>
              }
            />

            <div
              key={activeVoucherTab}
              id="supplier-vouchers-panel"
              role="tabpanel"
              aria-labelledby={`supplier-vouchers-tab-${activeVoucherTab}`}
              className="animate-fade-in pt-4"
            >
              {activeVoucherTab === "history" ? (
                <div className="space-y-2">
                  {filteredSupplierHistory.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-border p-6 text-center text-xs text-text-muted">
                      No payments or transport costs yet.
                    </div>
                  ) : (
                    <SupplierHistoryList
                      entries={currentSupplierHistory}
                      onOpenVoucher={(voucherId, entryType) => {
                        const focus =
                          entryType === "Transport cost"
                            ? "costs"
                            : "paid";
                        if (onVoucherAction) {
                          onVoucherAction(voucherId, focus);
                        } else {
                          onOpenVoucher?.(voucherId);
                        }
                      }}
                    />
                  )}
                  <Pagination
                    page={currentHistoryPage}
                    pageCount={historyPageCount}
                    onPageChange={setHistoryPage}
                  />
                </div>
              ) : visibleSupplierVouchers.length === 0 ? (
                <div className="rounded-xl border border-dashed border-border p-8 text-center text-xs text-text-muted">
                  {activeVoucherTab === "not_received"
                    ? "No open vouchers."
                    : "No closed vouchers yet."}
                </div>
              ) : (
                <div className="space-y-6">
                  {voucherGroups.map((group) => {
                    const summary = voucherDaySummaryByLabel.get(group.label);
                    const dayVouchers = summary?.vouchers ?? 0;
                    const daySuppliers = summary?.suppliers ?? 0;
                    const dayCustomers = summary?.customers ?? 0;
                    const dayProducts = summary?.products ?? 0;
                    const dayTotalPairs = summary?.totalPairs ?? 0;
                    const dayCustomerPairs = summary?.customerPairs ?? 0;
                    const dayStockPairs = summary?.stockPairs ?? 0;
                    return (
                    <section
                      key={group.label ?? "fully-received"}
                      className="space-y-2.5"
                    >
                      {group.label && (
                        <div className="space-y-1.5 px-1 pt-1">
                          <div className="flex flex-wrap items-center justify-between gap-2.5">
                            <h3 className="text-sm font-semibold text-text-primary">
                              {group.label}
                            </h3>
                            <span className="inline-flex items-center gap-1.5 rounded-lg border border-border/70 bg-bg-base px-3 py-1 font-mono text-xs font-semibold text-brand shadow-2xs tabular-nums">
                              <span>{formatSets(dayTotalPairs)}</span>
                              {dayTotalPairs > 0 && (
                                <span className="font-normal text-text-muted">
                                  ({formatSets(dayCustomerPairs)} cust ·{" "}
                                  {formatSets(dayStockPairs)} stock)
                                </span>
                              )}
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
                      )}
                      <div className="overflow-hidden rounded-xl border border-border bg-bg-base shadow-xs">
                        <div className="divide-y divide-border/60">
                          {group.vouchers.map((voucher) => (
                            <SupplierVoucherRow
                              key={voucher.voucher_id}
                              voucher={voucher}
                              showSupplier={isAllSuppliersView}
                              searchQuery={
                                isAllSuppliersView
                                  ? detailSearchQuery
                                  : searchQuery
                              }
                              shipments={activeSupplierShipments}
                              receivings={allReceivings}
                              transfers={allTransfers}
                              voucherCosts={costByVoucherNo.get(
                                voucher.voucher_no,
                              )}
                              onOpenRecord={onOpenRecord}
                              onOpenVoucher={onOpenVoucher}
                              onVoucherAction={onVoucherAction}
                              onDelete={handleDeleteVoucher}
                            />
                          ))}
                        </div>
                      </div>
                    </section>
                    );
                  })}
                  {activeVoucherTab === "not_received" ? (
                    <Pagination
                      page={currentOpenVouchersPage}
                      pageCount={openVouchersPageCount}
                      onPageChange={setOpenVouchersPage}
                    />
                  ) : (
                    <Pagination
                      page={currentFullyReceivedPage}
                      pageCount={fullyReceivedPageCount}
                      onPageChange={setFullyReceivedPage}
                    />
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div className="flex min-w-0 flex-1 items-center justify-center bg-bg-base p-8 text-center text-xs text-text-muted">
          Select a supplier from the directory to view its vouchers and what is
          left to pay.
        </div>
      )}

      {/* Edit / Add Supplier Modal */}
      {(isAddSupplierModalOpen || isEditSupplierModalOpen) && (
        <ContactFormModal
          copy={{
            noun: "supplier",
            nameLabel: "Supplier name",
            phoneLabel: "Phone number",
            addressLabel: "Supplier address",
            namePlaceholder: "e.g. Goody Supplier",
            phonePlaceholder: "e.g. +86 138 0000 0000",
            addressPlaceholder: "e.g. No. 12, Apex Logistics Hub",
          }}
          isEdit={isEditSupplierModalOpen}
          name={formName}
          setName={setFormName}
          phone={formPhone}
          setPhone={setFormPhone}
          address={formAddress}
          setAddress={setFormAddress}
          saving={isSavingSupplier}
          initialFocus={contactModalFocus}
          existingNames={supplierList.map((s) => s.name)}
          onSave={handleSaveSupplier}
          onClose={() => {
            setIsAddSupplierModalOpen(false);
            setIsEditSupplierModalOpen(false);
          }}
        />
      )}

      {pendingDeleteSupplier && (
        <DangerConfirmDialog
          isOpen={Boolean(pendingDeleteSupplier)}
          title={`Permanently delete supplier "${pendingDeleteSupplier.name}"`}
          description={
            isLoadingSupplierDeleteImpact
              ? "Checking all vouchers, shipments, receivings, and payments for this supplier..."
              : supplierDeleteImpact?.has_records
                ? `This will permanently delete "${pendingDeleteSupplier.name}" along with all ${supplierDeleteImpact.total_records} related record(s) listed below. Any customer order lines referencing this supplier will keep the order and clear the supplier tag.`
                : `Are you sure you want to completely delete supplier "${pendingDeleteSupplier.name}"? This supplier has never had any vouchers, shipments, or payments.`
          }
          impactTitle="Affected Records & Master Data"
          impactItems={[
            {
              label: "Supplier Profile",
              count: pendingDeleteSupplier.name,
              detail: pendingDeleteSupplier.address
                ? `Address: ${pendingDeleteSupplier.address}`
                : "Master supplier entry",
              severity: "danger",
            },
            ...(pendingDeleteSupplier.phone
              ? [
                  {
                    label: "Phone & Contact Info",
                    detail: pendingDeleteSupplier.phone,
                    severity: "danger" as const,
                  },
                ]
              : []),
            ...(supplierDeleteImpact
              ? (
                  [
                    ["vouchers", "Supplier Vouchers", "danger", "Vouchers, lines, and receiving costs will be deleted"],
                    ["shipments", "Shipments", "danger", "Freight slips and route stops will be deleted"],
                    ["receivings", "Receivings", "danger", "Receiving records and packages will be deleted"],
                    ["payments", "Supplier Payments", "danger", "Voucher payment records will be deleted"],
                    ["stock_transfers", "Stock Transfers", "danger", "Linked warehouse transfers will be deleted"],
                    ["stock_movements", "Deliveries / Stock Movements", "danger", "Deliveries sourced from this supplier will be deleted"],
                    ["write_offs", "Write-offs / Issues", "danger", "Related issue logs will be deleted"],
                    ["cleared_order_lines", "Customer Order Lines (tag cleared)", "warning", "Customer orders remain intact; supplier tag will be cleared"],
                  ] as const
                )
                  .filter(([key]) => (supplierDeleteImpact.counts[key] ?? 0) > 0)
                  .map(([key, label, severity, detail]) => ({
                    label,
                    count: supplierDeleteImpact.counts[key],
                    detail,
                    severity,
                  }))
              : []),
          ]}
          blockingMessage={
            supplierDeleteImpactError
              ? `Could not verify supplier records: ${supplierDeleteImpactError}`
              : !canCascadeDelete && supplierDeleteImpact?.has_records
                ? "Only administrators can cascade-delete a supplier with existing records. Use Deactivate instead."
                : null
          }
          expectedMatch={pendingDeleteSupplier.name}
          typeInstruction={`To confirm permanent deletion, please type "${pendingDeleteSupplier.name}" in the box below:`}
          confirmLabel={
            supplierDeleteImpact?.has_records
              ? "Delete Supplier & All Records"
              : "Permanently Delete"
          }
          loading={isDeletingSupplier || isLoadingSupplierDeleteImpact}
          onConfirm={handlePurgeSupplier}
          onCancel={() => {
            setPendingDeleteSupplier(null);
            setSupplierDeleteImpact(null);
            setSupplierDeleteImpactError(null);
          }}
        />
      )}
      {activeSupplier && payPickerOpen && (
        <Modal
          open
          onClose={() => setPayPickerOpen(false)}
          title={`Pay ${activeSupplier.name}`}
          size="sm"
        >
          <div className="space-y-2 text-xs">
            <p className="text-text-muted">
              Choose an unpaid voucher to record a payment:
            </p>
            <div className="divide-y divide-border rounded-xl border border-border bg-bg-base overflow-hidden">
              {activeSupplierVouchers
                .filter((v) => voucherBalance(v) > 0)
                .map((v) => (
                  <Button
                    key={v.voucher_id}
                    type="button"
                    variant="ghost"
                    onClick={() => {
                      setPayPickerOpen(false);
                      if (onVoucherAction) {
                        onVoucherAction(v.voucher_id, "paid");
                      } else {
                        onOpenVoucher?.(v.voucher_id);
                      }
                    }}
                    className="flex h-auto w-full items-center justify-between rounded-none px-3.5 py-2.5 text-left hover:bg-brand-subtle"
                  >
                    <div>
                      <div className="font-mono font-semibold text-brand">
                        {v.voucher_no}
                      </div>
                      <div className="text-[11px] text-text-muted">
                        {formatDate(v.voucher_date)}
                      </div>
                    </div>
                    <span className="font-mono font-bold text-error tabular-nums">
                      {formatKyat(voucherBalance(v))}
                    </span>
                  </Button>
                ))}
            </div>
          </div>
        </Modal>
      )}
      <Modal
        open={newVoucherPickerOpen}
        onClose={() => setNewVoucherPickerOpen(false)}
        title="Select supplier for new voucher"
        size="sm"
      >
        <div className="space-y-3">
          <div className="relative flex items-center">
            <SearchIcon className="pointer-events-none absolute left-3 h-4 w-4 text-text-muted" />
            <input
              type="search"
              autoFocus
              value={newVoucherPickerQuery}
              onChange={(e) => setNewVoucherPickerQuery(e.target.value)}
              placeholder="Search supplier..."
              className="h-9 w-full rounded-lg border border-border bg-bg-base pl-9 pr-3 text-xs text-text-primary placeholder:text-text-muted focus:border-brand focus:outline-none"
            />
          </div>
          <div className="max-h-72 overflow-y-auto divide-y divide-border/60 rounded-lg border border-border bg-bg-base">
            {supplierList
              .filter(
                (s) =>
                  s.active &&
                  (!newVoucherPickerQuery.trim() ||
                    s.name
                      .toLowerCase()
                      .includes(newVoucherPickerQuery.trim().toLowerCase())),
              )
              .map((s) => (
                <button
                  key={s.name}
                  type="button"
                  onClick={() => {
                    setNewVoucherPickerOpen(false);
                    onNewPurchase?.(s.name);
                  }}
                  className="flex w-full cursor-pointer items-center justify-between gap-3 px-3.5 py-2.5 text-left text-xs transition-colors hover:bg-bg-subtle"
                >
                  <div className="min-w-0">
                    <div className="truncate font-semibold text-text-primary">
                      {s.name}
                    </div>
                    {s.address && (
                      <div className="truncate text-[11px] text-text-muted">
                        {s.address}
                      </div>
                    )}
                  </div>
                  {s.balanceOwed > 0 && (
                    <span className="shrink-0 font-mono text-[11px] font-medium text-text-secondary tabular-nums">
                      Owed {formatKyat(s.balanceOwed)}
                    </span>
                  )}
                </button>
              ))}
          </div>
        </div>
      </Modal>
    </div>
  );
}
export default SupplierPage;
