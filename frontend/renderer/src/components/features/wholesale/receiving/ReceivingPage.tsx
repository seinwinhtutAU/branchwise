import React, { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { type Session } from "@renderer/lib/auth";
import { fetchJson } from "@renderer/lib/queryClient";
import { useWholesaleQuery } from "../shared/useWholesaleQuery";
import { useToast } from "@renderer/lib/useToast";
import { cn } from "@renderer/lib/utils";
import { Button } from "@renderer/components/ui/Button";
import { ConfirmDialog } from "@renderer/components/ui/ConfirmDialog";
import { IconButton } from "@renderer/components/ui/IconButton";
import { Input } from "@renderer/components/ui/Input";
import { Modal } from "@renderer/components/ui/Modal";
import { Pill } from "@renderer/components/ui/Pill";
import { SaveButton } from "@renderer/components/ui/SaveButton";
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
  ChevronRightIcon,
  PackageIcon,
  PlusIcon,
  SearchIcon,
} from "@renderer/components/ui/icons";
import { PlaceInput } from "../shared/PlaceInput";
import { DirectoryRow } from "../shared/directory/DirectoryRow";
import { HistoryTabs } from "../shared/directory/HistoryTabs";
import { Pagination } from "../shared/directory/Pagination";
import {
  PanelResizeHandle,
  useDirectoryPanel,
} from "../shared/directory/PanelResizeHandle";
import {
  DEFAULT_TAB_DATE_FILTER,
  TabDateFilter,
  matchesDateRange,
  resolveDateRange,
  type TabDateFilterValue,
} from "../shared/directory/TabDateFilter";
import {
  canonicalStockCode,
  useHydrateMasterData,
  useReceivingPlaces,
  useRecentPlaceRoles,
} from "../masterData/masterData";
import { WHOLESALE_QUERY_KEYS, invalidateWholesaleReceivings } from "../shared/queryKeys";
import { formatDate, parseColorQty, todayIso } from "../shared/shared";
import { PAIRS_PER, formatSets, toPairs } from "../shared/units";
import { packageDraftActions } from "../vouchers/packageDraft";
import {
  gateStockPoolUrl,
  type GateStockPool,
} from "../vouchers/stockTransfersApi";
import { GateStockInPage } from "./GatePutInWarehouseControl";
import { ReceivingAllocationPage } from "./ReceivingAllocationPage";
import { ReceivingPackagesTable } from "./ReceivingPackagesTable";
import { ReceivingProductListTable } from "./ReceivingProductListTable";
import { ReceivingWarehouseHistoryTable } from "./ReceivingWarehouseHistoryTable";
import {
  packageHasProducts,
  packagePairs,
  type ReceivingPackage,
  type StandaloneReceivingTarget,
} from "./receivings";
import {
  RECEIVINGS_URL,
  deleteReceivingPackage,
  ensureDailyReceiving,
  fetchReceivingGatesSummary,
  fetchReceivingPendingNeeds,
  fetchReceivingProductList,
  receivingsFromWire,
  updateReceivingPackagesBatch,
  type ReceivingWire,
} from "./receivingsApi";

type HomeTab = "daily" | "products" | "warehouse_history";

const DRAFT_PREFIX = "__draft_";

interface DailyRecordSummary {
  key: string;
  date: string;
  gate: string;
  packageCount: number;
  openedCount: number;
  countedPairs: number;
}

function shiftIsoDate(isoDate: string, deltaDays: number): string {
  const base = new Date(`${isoDate || todayIso()}T12:00:00`);
  base.setDate(base.getDate() + deltaDays);
  return base.toISOString().slice(0, 10);
}

function makeDraftPackage(packageNo: number, dateIso: string): ReceivingPackage {
  return {
    package_id: `${DRAFT_PREFIX}${packageNo}__`,
    package_no: packageNo,
    opened: false,
    received_on: dateIso,
    note: "",
    items: [],
  };
}

/**
 * Wholesale Receiving Workspace:
 * 1. Home Overview (Supplier-style Master-Detail):
 *    - Left panel: Gate directory (each Receiving Gate with received & waiting summaries)
 *    - Right pane: Gate KPI strip + Daily Records (1 row per Date, no RCV IDs) + Product List tab
 * 2. Daily Package + Products Editor:
 *    - Opened from Record Today or any Daily Record row
 *    - Gate dropdown -> Date switcher -> Packages/Products entry -> Put in warehouse
 */
export function ReceivingPage({
  session,
  onOpenVoucher,
  initialTarget,
}: {
  session: Session;
  onOpenVoucher?: (voucherId: string) => void;
  initialTarget?: (StandaloneReceivingTarget & { nonce: number }) | null;
}): React.JSX.Element {
  const queryClient = useQueryClient();
  const showToast = useToast();
  useHydrateMasterData(session);
  const recentPlaces = useRecentPlaceRoles(session);
  const receivingPlaces = useReceivingPlaces();

  // Home directory + tab state
  const [allocationGate, setAllocationGate] = useState<string | null>(null);
  const [stockInGate, setStockInGate] = useState<string | null>(null);
  const {
    width: panelWidth,
    setWidth: setPanelWidth,
    collapsed: panelCollapsed,
    toggleCollapsed: togglePanelCollapsed,
  } = useDirectoryPanel("receiving");
  const [gateSearch, setGateSearch] = useState("");
  const [selectedGate, setSelectedGate] = useState<string>("");
  const [mobileShowDetail, setMobileShowDetail] = useState(false);
  const [homeTab, setHomeTab] = useState<HomeTab>("daily");
  const [tabDateFilter, setTabDateFilter] = useState<TabDateFilterValue>(
    DEFAULT_TAB_DATE_FILTER,
  );
  const [dailyPage, setDailyPage] = useState(1);
  const [productListPage, setProductListPage] = useState(1);
  const [warehouseHistoryPage, setWarehouseHistoryPage] = useState(1);
  const [productSearch, setProductSearch] = useState("");
  const [customGates, setCustomGates] = useState<string[]>([]);
  const [addingGate, setAddingGate] = useState(false);
  const [newGateInput, setNewGateInput] = useState("");

  // Daily editor mode: null = Home Overview, string = active date (YYYY-MM-DD)
  const [editingDate, setEditingDate] = useState<string | null>(null);
  const [editorGate, setEditorGate] = useState<string>("");
  const [focusPackage, setFocusPackage] = useState<{
    packageNo: number;
    nonce: number;
  } | null>(null);

  useEffect(() => {
    if (!initialTarget) return;
    if (initialTarget.gate) {
      setSelectedGate(initialTarget.gate);
      setMobileShowDetail(true);
    }
    if (initialTarget.date) {
      setEditorGate(initialTarget.gate || "");
      setEditingDate(initialTarget.date);
      setPackageSearch("");
      setRecordModalOpen(false);
    }
    if (initialTarget.packageNo) {
      setFocusPackage({
        packageNo: initialTarget.packageNo,
        nonce: initialTarget.nonce,
      });
    }
  }, [initialTarget]);
  const [packagesDraft, setPackagesDraft] = useState<ReceivingPackage[]>([]);
  const [packagesDirty, setPackagesDirty] = useState(false);
  const [packageSearch, setPackageSearch] = useState("");
  const [savingPackages, setSavingPackages] = useState(false);
  const [changingPackages, setChangingPackages] = useState(false);
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);

  // Record Receiving modal
  const [recordModalOpen, setRecordModalOpen] = useState(false);
  const [recordModalDate, setRecordModalDate] = useState<string>(() => todayIso());
  const [recordModalGate, setRecordModalGate] = useState<string>("");

  const gatesSummaryQuery = useWholesaleQuery({
    queryKey: [...WHOLESALE_QUERY_KEYS.receivings, "gates-summary"],
    queryFn: () => fetchReceivingGatesSummary(session),
  });

  const gateOptions = useMemo(() => {
    const out: string[] = [];
    const seen = new Set<string>();
    const push = (name: string) => {
      const clean = name.trim();
      if (!clean) return;
      const key = clean.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      out.push(clean);
    };
    for (const g of gatesSummaryQuery.data?.gates ?? []) push(g.gate);
    for (const g of customGates) push(g);
    for (const g of recentPlaces.gates) push(g);
    for (const g of receivingPlaces) push(g);
    return out;
  }, [gatesSummaryQuery.data, customGates, recentPlaces.gates, receivingPlaces]);

  const activeGate = useMemo(() => {
    if (selectedGate) return selectedGate;
    return gatesSummaryQuery.data?.gates?.[0]?.gate ?? gateOptions[0] ?? "";
  }, [selectedGate, gatesSummaryQuery.data, gateOptions]);

  const activePendingGate = editingDate
    ? editorGate || null
    : activeGate || null;

  const pendingNeedsQuery = useWholesaleQuery({
    queryKey: [
      ...WHOLESALE_QUERY_KEYS.receivings,
      "pending-needs",
      activePendingGate ?? "",
    ],
    queryFn: () => fetchReceivingPendingNeeds(session, activePendingGate),
  });

  const waitingByGate = useMemo(() => {
    const map = new Map<string, number>();
    for (const g of gatesSummaryQuery.data?.gates ?? []) {
      map.set(g.gate.trim().toLowerCase(), g.waiting_pairs);
    }
    return map;
  }, [gatesSummaryQuery.data]);

  const allDirectoryGates = useMemo(() => {
    const byKey = new Map<
      string,
      NonNullable<typeof gatesSummaryQuery.data>["gates"][number]
    >();
    const out: NonNullable<typeof gatesSummaryQuery.data>["gates"] = [];
    const add = (
      entry: NonNullable<typeof gatesSummaryQuery.data>["gates"][number],
    ) => {
      const clean = entry.gate.trim();
      if (!clean) return;
      const key = clean.toLowerCase();
      if (byKey.has(key)) return;
      const normalized = { ...entry, gate: clean };
      byKey.set(key, normalized);
      out.push(normalized);
    };
    for (const g of gatesSummaryQuery.data?.gates ?? []) add(g);
    for (const name of [...customGates, ...receivingPlaces]) {
      add({
        gate: name,
        receiving_count: 0,
        package_count: 0,
        opened_package_count: 0,
        total_pairs: 0,
        waiting_pairs: 0,
        last_received_on: null,
      });
    }
    return out;
  }, [gatesSummaryQuery.data, customGates, receivingPlaces]);

  const filteredDirectoryGates = useMemo(() => {
    const q = gateSearch.trim().toLowerCase();
    if (!q) return allDirectoryGates;
    return allDirectoryGates.filter((g) => g.gate.toLowerCase().includes(q));
  }, [allDirectoryGates, gateSearch]);

  // Home Daily Records query (all receivings for selected gate)
  const homeReceivingsUrl = useMemo(() => {
    if (!activeGate) return "";
    const qs = new URLSearchParams();
    qs.set("gate", activeGate);
    qs.set("page_size", "500");
    return `${RECEIVINGS_URL}?${qs.toString()}`;
  }, [activeGate]);

  const homeReceivingsQuery = useWholesaleQuery({
    queryKey: [...WHOLESALE_QUERY_KEYS.receivings, "home-list", activeGate],
    queryFn: () => fetchJson<ReceivingWire[]>(homeReceivingsUrl, session),
    select: receivingsFromWire,
    enabled: editingDate === null && Boolean(activeGate),
  });

  const dailyRecords = useMemo<DailyRecordSummary[]>(() => {
    const byDayGate = new Map<string, DailyRecordSummary>();
    for (const rec of homeReceivingsQuery.data ?? []) {
      const dateStr = rec.received_on;
      const gateStr = rec.gate.trim();
      if (!dateStr || !gateStr) continue;
      const key = `${dateStr}|${gateStr.toLowerCase()}`;
      const slot = byDayGate.get(key) ?? {
        key,
        date: dateStr,
        gate: gateStr,
        packageCount: 0,
        openedCount: 0,
        countedPairs: 0,
      };
      slot.packageCount += rec.packages.length;
      for (const pkg of rec.packages) {
        if (pkg.opened) {
          slot.openedCount += 1;
          slot.countedPairs += packagePairs(pkg);
        }
      }
      byDayGate.set(key, slot);
    }
    return Array.from(byDayGate.values()).sort((a, b) => {
      if (a.date !== b.date) return b.date.localeCompare(a.date);
      return a.gate.localeCompare(b.gate);
    });
  }, [homeReceivingsQuery.data]);

  useEffect(() => {
    setDailyPage(1);
    setProductListPage(1);
    setWarehouseHistoryPage(1);
  }, [activeGate, homeTab, tabDateFilter, productSearch]);

  const homeGatePoolQuery = useWholesaleQuery({
    queryKey: [...WHOLESALE_QUERY_KEYS.pool, "gate", activeGate],
    queryFn: () =>
      fetchJson<GateStockPool>(gateStockPoolUrl(activeGate), session),
    enabled: editingDate === null && Boolean(activeGate.trim()),
  });

  const filteredWarehouseTransfers = useMemo(
    () =>
      (homeGatePoolQuery.data?.transfers ?? []).filter((tr) =>
        matchesDateRange(tr.moved_on, tabDateFilter),
      ),
    [homeGatePoolQuery.data?.transfers, tabDateFilter],
  );

  const homeDateRange = useMemo(
    () => resolveDateRange(tabDateFilter),
    [tabDateFilter],
  );

  // Home Product List query
  const homeProductListQuery = useWholesaleQuery({
    queryKey: [
      ...WHOLESALE_QUERY_KEYS.receivings,
      "product-list",
      activeGate,
      homeDateRange.from ?? "",
      homeDateRange.to ?? "",
      productSearch,
    ],
    queryFn: () =>
      fetchReceivingProductList(session, {
        gate: activeGate,
        date_from: homeDateRange.from,
        date_to: homeDateRange.to,
        search: productSearch,
      }),
    enabled: editingDate === null && homeTab === "products" && Boolean(activeGate),
  });

  const allocationOverviewQuery = useWholesaleQuery({
    queryKey: [...WHOLESALE_QUERY_KEYS.receivings, "allocation-overview", activeGate],
    queryFn: () => fetchReceivingProductList(session, { gate: activeGate }),
    enabled: editingDate === null && Boolean(activeGate),
  });
  const unallocatedProductCount = (allocationOverviewQuery.data ?? []).filter(row => row.unmatched_pairs > 0).length;

  // Daily Editor query (for active editorGate + editingDate)
  const concreteEditorGate = editorGate || gateOptions[0] || "";
  const editorReceivingsUrl = useMemo(() => {
    if (!editingDate || !concreteEditorGate) return "";
    const qs = new URLSearchParams();
    qs.set("gate", concreteEditorGate);
    qs.set("date_from", editingDate);
    qs.set("date_to", editingDate);
    qs.set("page_size", "50");
    return `${RECEIVINGS_URL}?${qs.toString()}`;
  }, [editingDate, concreteEditorGate]);

  const editorReceivingsQuery = useWholesaleQuery({
    queryKey: [
      ...WHOLESALE_QUERY_KEYS.receivings,
      "daily",
      concreteEditorGate,
      editingDate ?? "",
    ],
    queryFn: () => fetchJson<ReceivingWire[]>(editorReceivingsUrl, session),
    select: receivingsFromWire,
    enabled: Boolean(editingDate && concreteEditorGate),
  });

  const editorReceivingsList = editorReceivingsQuery.data ?? [];
  const activeReceiving = useMemo(
    () =>
      editorReceivingsList.find((r) => !r.shipment_id) ??
      editorReceivingsList.find((r) => r.packages.some((p) => p.opened)) ??
      editorReceivingsList.find((r) => r.packages.length > 0) ??
      editorReceivingsList[0],
    [editorReceivingsList],
  );

  // Sync local draft whenever Editor Gate, Date, or loaded Receiving updates
  const contextKey = `${concreteEditorGate.toLowerCase()}|${editingDate ?? ""}|${activeReceiving?.receiving_id ?? "none"}`;
  const lastSyncedKey = useRef<string>("");
  const justSavedRef = useRef<{
    gateDateKey: string;
    receivingId: string;
    packages: ReceivingPackage[];
  } | null>(null);

  useEffect(() => {
    if (!editingDate || !concreteEditorGate) {
      setPackagesDraft([]);
      setPackagesDirty(false);
      lastSyncedKey.current = "";
      justSavedRef.current = null;
      return;
    }
    if (editorReceivingsQuery.isLoading) return;

    const gateDateKey = `${concreteEditorGate.toLowerCase()}|${editingDate}`;
    const savedGuard = justSavedRef.current;
    if (savedGuard && savedGuard.gateDateKey === gateDateKey) {
      if (activeReceiving?.receiving_id === savedGuard.receivingId) {
        // Refetch caught up with the newly created/saved receiving; clear guard and use fresh server packages.
        justSavedRef.current = null;
      } else {
        // Refetch hasn't arrived yet after saving a brand-new day; keep our saved packages intact.
        return;
      }
    }

    const contextChanged = lastSyncedKey.current !== contextKey;
    if (contextChanged || !packagesDirty) {
      lastSyncedKey.current = contextKey;
      const serverPkgs = activeReceiving?.packages ?? [];
      setPackagesDraft(
        serverPkgs.length > 0 ? serverPkgs : [makeDraftPackage(1, editingDate)],
      );
      setPackagesDirty(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contextKey, activeReceiving, editorReceivingsQuery.isLoading, editingDate, concreteEditorGate]);

  const {
    setDraftColorQty,
    setDraftStockCode,
    addDraftItem,
    removeDraftItem,
  } = packageDraftActions({
    packagesDraft,
    setPackagesDraft,
    setPackagesDirty,
    receivedOn: editingDate ?? todayIso(),
  });

  const filteredPackagesWithIndex = useMemo(
    () =>
      packagesDraft
        .map((pkg, originalIndex) => ({ pkg, originalIndex }))
        .filter(({ pkg }) => {
          const q = packageSearch.trim().toLowerCase();
          if (!q) return true;
          return (
            String(pkg.package_no).toLowerCase().includes(q) ||
            pkg.items.some((it) => it.stock_code.toLowerCase().includes(q))
          );
        }),
    [packagesDraft, packageSearch],
  );

  const countedQtyPairs = useMemo(
    () =>
      packagesDraft.reduce(
        (sum, p) => (packageHasProducts(p) ? sum + packagePairs(p) : sum),
        0,
      ),
    [packagesDraft],
  );

  // Live-adjusted pending needs (scoped strictly to the selected Gate when a specific gate is chosen).
  const effectivePending = useMemo(() => {
    const rawProducts = pendingNeedsQuery.data?.products ?? [];
    if (rawProducts.length === 0) {
      return {
        productCount: 0,
        totalRemainingPairs: 0,
        products: [],
      };
    }

    const isGateScoped = activePendingGate !== null;

    const savedByCode = new Map<string, number>();
    const savedColorsByCode = new Map<string, Map<string, number>>();
    for (const pkg of activeReceiving?.packages ?? []) {
      if (!pkg.opened) continue;
      for (const item of pkg.items) {
        const key = canonicalStockCode(item.stock_code).trim().toLowerCase();
        if (!key) continue;
        const conv = item.unit_conversions ?? PAIRS_PER;
        const pairs = toPairs(item.quantity, item.unit, conv);
        savedByCode.set(key, (savedByCode.get(key) ?? 0) + pairs);
        const cMap = savedColorsByCode.get(key) ?? new Map<string, number>();
        for (const parsed of parseColorQty(item.color_breakdown)) {
          const cKey = parsed.color.trim().toLowerCase();
          if (!cKey) continue;
          const cp = toPairs(parsed.qty, parsed.unit ?? item.unit, conv);
          cMap.set(cKey, (cMap.get(cKey) ?? 0) + cp);
        }
        savedColorsByCode.set(key, cMap);
      }
    }

    const draftByCode = new Map<string, number>();
    const draftColorsByCode = new Map<string, Map<string, number>>();
    if (editingDate && packagesDirty) {
      for (const pkg of packagesDraft) {
        for (const item of pkg.items) {
          const key = canonicalStockCode(item.stock_code).trim().toLowerCase();
          if (!key) continue;
          const conv = item.unit_conversions ?? PAIRS_PER;
          const pairs = toPairs(item.quantity, item.unit, conv);
          draftByCode.set(key, (draftByCode.get(key) ?? 0) + pairs);
          const cMap = draftColorsByCode.get(key) ?? new Map<string, number>();
          for (const parsed of parseColorQty(item.color_breakdown)) {
            const cKey = parsed.color.trim().toLowerCase();
            if (!cKey) continue;
            const cp = toPairs(parsed.qty, parsed.unit ?? item.unit, conv);
            cMap.set(cKey, (cMap.get(cKey) ?? 0) + cp);
          }
          draftColorsByCode.set(key, cMap);
        }
      }
    }

    const adjusted = rawProducts
      .map((entry) => {
        const baseRemaining = isGateScoped
          ? entry.gate_remaining_pairs
          : entry.remaining_pairs;
        if (!editingDate || !packagesDirty) {
          return {
            ...entry,
            remaining_pairs: baseRemaining,
          };
        }
        const key = canonicalStockCode(entry.stock_code).trim().toLowerCase();
        const delta = (draftByCode.get(key) ?? 0) - (savedByCode.get(key) ?? 0);
        const savedC = savedColorsByCode.get(key);
        const draftC = draftColorsByCode.get(key);
        const nextColors = entry.remaining_colors
          ? Object.fromEntries(
              Object.entries(entry.remaining_colors).map(([c, cp]) => {
                const cKey = c.trim().toLowerCase();
                const cDelta = (draftC?.get(cKey) ?? 0) - (savedC?.get(cKey) ?? 0);
                return [c, cp - cDelta];
              }),
            )
          : undefined;
        return {
          ...entry,
          remaining_pairs: Math.max(0, baseRemaining - delta),
          ...(nextColors ? { remaining_colors: nextColors } : {}),
        };
      })
      .filter((entry) => entry.remaining_pairs > 0);

    return {
      productCount: adjusted.length,
      totalRemainingPairs: adjusted.reduce((sum, e) => sum + e.remaining_pairs, 0),
      products: adjusted,
    };
  }, [
    pendingNeedsQuery.data,
    activePendingGate,
    activeReceiving,
    packagesDraft,
    packagesDirty,
    editingDate,
  ]);

  async function handleSaveReceiving(): Promise<boolean> {
    if (!editingDate) return true;
    const cleanGate = concreteEditorGate.trim();
    if (!cleanGate) {
      showToast("error", "Choose a receiving gate first.");
      return false;
    }
    const anyProductsEntered = packagesDraft.some((p) => packageHasProducts(p));
    if (!activeReceiving && !anyProductsEntered) {
      setPackagesDirty(false);
      return true;
    }

    setSavingPackages(true);
    try {
      const targetCount = Math.max(1, packagesDraft.length);
      const ensured = await ensureDailyReceiving(session, {
        gate: cleanGate,
        received_on: editingDate,
        total_packages: targetCount,
      });

      const serverPackages = [...ensured.packages].sort(
        (a, b) => a.package_no - b.package_no,
      );
      const serverIds = new Set(serverPackages.map((p) => p.package_id));

      const normalizedPackages: ReceivingPackage[] = packagesDraft.map(
        (draftPkg, index) => {
          const matchedServer =
            !draftPkg.package_id.startsWith(DRAFT_PREFIX) &&
            serverIds.has(draftPkg.package_id)
              ? draftPkg.package_id
              : serverPackages[index]?.package_id ?? draftPkg.package_id;
          const opened = packageHasProducts(draftPkg);
          return {
            ...draftPkg,
            package_id: matchedServer,
            opened,
            received_on: opened ? draftPkg.received_on || editingDate : "",
          };
        },
      );

      const saved = await updateReceivingPackagesBatch(
        session,
        ensured.receiving_id,
        normalizedPackages,
        ensured.version_id,
      );
      const nextPackages =
        saved.packages.length > 0
          ? saved.packages
          : [makeDraftPackage(1, editingDate)];
      justSavedRef.current = {
        gateDateKey: `${cleanGate.toLowerCase()}|${editingDate}`,
        receivingId: saved.receiving_id,
        packages: nextPackages,
      };
      lastSyncedKey.current = `${cleanGate.toLowerCase()}|${editingDate}|${saved.receiving_id}`;
      setPackagesDraft(nextPackages);
      setPackagesDirty(false);
      await invalidateWholesaleReceivings(queryClient);
      showToast("success", "Receiving saved.");
      return true;
    } catch (err) {
      showToast(
        "error",
        err instanceof Error ? err.message : "Could not save receiving.",
      );
      return false;
    } finally {
      setSavingPackages(false);
    }
  }

  async function handleAddPackage(): Promise<string | undefined> {
    if (!editingDate) return undefined;
    const nextNo =
      packagesDraft.reduce((max, p) => Math.max(max, p.package_no), 0) + 1;
    const draftPkg = makeDraftPackage(nextNo, editingDate);
    setPackagesDraft((prev) => [...prev, draftPkg]);
    setPackagesDirty(true);
    return draftPkg.package_id;
  }

  async function handleDeletePackage(packageId: string): Promise<void> {
    if (!editingDate) return;
    if (packageId.startsWith(DRAFT_PREFIX) || !activeReceiving) {
      setPackagesDraft((prev) => {
        const remaining = prev.filter((p) => p.package_id !== packageId);
        return remaining.length > 0
          ? remaining.map((p, idx) =>
              p.package_id.startsWith(DRAFT_PREFIX)
                ? { ...p, package_no: idx + 1 }
                : p,
            )
          : [makeDraftPackage(1, editingDate)];
      });
      return;
    }

    setChangingPackages(true);
    try {
      await deleteReceivingPackage(
        session,
        activeReceiving.receiving_id,
        packageId,
      );
      // Keep unsaved edits in any remaining packages intact instead of wiping them.
      setPackagesDraft((prev) => {
        const remaining = prev.filter((p) => p.package_id !== packageId);
        return remaining.length > 0
          ? remaining
          : [makeDraftPackage(1, editingDate)];
      });
      await invalidateWholesaleReceivings(queryClient);
      showToast("success", "Package removed.");
    } catch (err) {
      showToast(
        "error",
        err instanceof Error ? err.message : "Could not remove package.",
      );
      throw err;
    } finally {
      setChangingPackages(false);
    }
  }

  function openRecordModal(): void {
    setRecordModalDate(todayIso());
    setRecordModalGate(activeGate || gateOptions[0] || "");
    setRecordModalOpen(true);
  }

  function openDailyEditor(dateIso: string, gate?: string): void {
    const resolvedGate =
      (gate && gate.trim() ? gate.trim() : null) ??
      (activeGate || null) ??
      gateOptions[0] ??
      "";
    setEditorGate(resolvedGate);
    setEditingDate(dateIso);
    setPackageSearch("");
    setRecordModalOpen(false);
  }

  function requestExitEditor(): void {
    if (packagesDirty) {
      setConfirmDiscardOpen(true);
      return;
    }
    setEditingDate(null);
  }

  function applyCustomGate(): void {
    const clean = newGateInput.trim();
    if (!clean) return;
    setCustomGates((prev) =>
      prev.some((g) => g.toLowerCase() === clean.toLowerCase())
        ? prev
        : [clean, ...prev],
    );
    if (editingDate) {
      setEditorGate(clean);
    } else {
      setSelectedGate(clean);
      setMobileShowDetail(true);
    }
    setNewGateInput("");
    setAddingGate(false);
  }

  const today = todayIso();
  const activeGateSummary = useMemo(
    () =>
      activeGate
        ? (gatesSummaryQuery.data?.gates ?? []).find(
            (g) => g.gate.toLowerCase() === activeGate.toLowerCase(),
          ) ?? null
        : null,
    [gatesSummaryQuery.data, activeGate],
  );

  const summaryWaitingPairs = activeGateSummary?.waiting_pairs ?? 0;

  const homePutAwayGate = activeGate || gateOptions[0] || "";

  const DAILY_PAGE_SIZE = 15;
  const filteredDailyRecords = useMemo(
    () =>
      dailyRecords.filter((row) => matchesDateRange(row.date, tabDateFilter)),
    [dailyRecords, tabDateFilter],
  );
  const dailyPageCount = Math.max(
    1,
    Math.ceil(filteredDailyRecords.length / DAILY_PAGE_SIZE),
  );
  const currentDailyPage = Math.min(dailyPage, dailyPageCount);
  const currentDailyRecords = filteredDailyRecords.slice(
    (currentDailyPage - 1) * DAILY_PAGE_SIZE,
    currentDailyPage * DAILY_PAGE_SIZE,
  );

  // ---------------------------------------------------------------------------
  // MODE 1: Daily Package + Products Editor
  // ---------------------------------------------------------------------------
  if (allocationGate) return <ReceivingAllocationPage session={session} gate={allocationGate} onBack={() => setAllocationGate(null)} onOpenVoucher={onOpenVoucher} />;
  if (stockInGate) return <GateStockInPage session={session} gate={stockInGate} onBack={() => setStockInGate(null)} />;

  if (editingDate !== null) {
    const isToday = editingDate === today;
    return (
      <div className="-mx-3.5 -mt-3 -mb-3 flex h-[calc(100vh-3.5rem)] flex-col overflow-hidden bg-bg-base text-text-primary sm:-mx-4.5 sm:-mt-3.5 sm:-mb-3.5 sm:h-[calc(100vh-3.5rem)]">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-bg-base px-4 py-3 sm:px-6">
          <div className="flex min-w-0 items-center gap-2.5">
            <Button
              size="sm"
              variant="ghost"
              onClick={requestExitEditor}
              className="h-8 gap-1 px-2 text-xs font-medium text-text-secondary hover:text-text-primary"
            >
              <ChevronLeftIcon className="h-4 w-4" />
              Gates
            </Button>
            <span className="h-4 w-px bg-border" aria-hidden="true" />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="truncate text-lg font-bold tracking-tight text-text-primary">
                  {concreteEditorGate || "Select Gate"}
                </h1>
                <span className="text-xs font-medium text-text-muted">
                  · {formatDate(editingDate)}
                </span>
                {isToday && <Pill tone="neutral">Today</Pill>}
              </div>
              <p className="text-xs text-text-muted">
                Daily receiving packages and products.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {concreteEditorGate && (
              <>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    if (packagesDirty) {
                      showToast("error", "Save your package changes first.");
                      return;
                    }
                    const gate = concreteEditorGate;
                    setEditingDate(null);
                    setAllocationGate(gate);
                  }}
                >
                  2. Review allocations
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    if (packagesDirty) {
                      showToast("error", "Save your package changes first.");
                      return;
                    }
                    const gate = concreteEditorGate;
                    setEditingDate(null);
                    setStockInGate(gate);
                  }}
                >
                  3. Stock in warehouse
                </Button>
                <SaveButton
                  dirty={packagesDirty}
                  saving={savingPackages}
                  onSave={() => void handleSaveReceiving()}
                />
              </>
            )}
          </div>
        </header>

        {/* Gate Dropdown -> Date -> Needs KPI Strip */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-bg-subtle/40 px-4 py-2.5 sm:px-6">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-bg-base p-0.5 shadow-2xs">
              <span className="pl-2 text-[11px] font-semibold uppercase tracking-wider text-text-muted">
                Gate
              </span>
              <span className="h-3.5 w-px bg-border" aria-hidden="true" />
              {addingGate || gateOptions.length === 0 ? (
                <div className="flex items-center gap-1.5 px-1">
                  <div className="w-44">
                    <PlaceInput
                      role="gate"
                      label="Receiving gate"
                      bare
                      size="sm"
                      prioritize={recentPlaces.gates}
                      value={newGateInput}
                      onChange={setNewGateInput}
                      placeholder="Enter gate name..."
                    />
                  </div>
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={applyCustomGate}
                    disabled={!newGateInput.trim()}
                    className="h-7 cursor-pointer px-2.5 text-xs"
                  >
                    Use
                  </Button>
                  {gateOptions.length > 0 && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setAddingGate(false);
                        setNewGateInput("");
                      }}
                      className="h-7 cursor-pointer px-2 text-xs"
                    >
                      Cancel
                    </Button>
                  )}
                </div>
              ) : (
                <>
                  <Select
                    size="sm"
                    aria-label="Receiving gate"
                    value={concreteEditorGate}
                    onChange={(e) => setEditorGate(e.target.value)}
                    className="h-7 min-w-40 border-0 bg-transparent pr-7 text-xs font-semibold shadow-none focus:ring-0"
                  >
                    {gateOptions.map((gate) => {
                      const waitingPairs = waitingByGate.get(gate.toLowerCase()) ?? 0;
                      return (
                        <option key={gate} value={gate}>
                          {gate}
                          {waitingPairs > 0 ? ` (${formatSets(waitingPairs)})` : ""}
                        </option>
                      );
                    })}
                  </Select>
                  <IconButton
                    label="Add receiving gate"
                    size="sm"
                    onClick={() => setAddingGate(true)}
                    className="h-7 w-7 cursor-pointer text-text-muted hover:text-text-primary"
                  >
                    <PlusIcon className="h-3.5 w-3.5" />
                  </IconButton>
                </>
              )}
            </div>

            <div className="inline-flex items-center rounded-lg border border-border bg-bg-base p-0.5 shadow-2xs">
              <IconButton
                label="Previous day"
                size="sm"
                onClick={() => setEditingDate((prev) => shiftIsoDate(prev ?? today, -1))}
                className="h-7 w-7 cursor-pointer"
              >
                <ChevronLeftIcon className="h-3.5 w-3.5" />
              </IconButton>
              <Input
                type="date"
                size="sm"
                aria-label="Receiving date"
                value={editingDate}
                onChange={(e) => {
                  if (e.target.value) setEditingDate(e.target.value);
                }}
                className="h-7 w-34 border-0 bg-transparent px-1.5 text-center text-xs font-semibold shadow-none focus:ring-0"
              />
              <IconButton
                label="Next day"
                size="sm"
                onClick={() => setEditingDate((prev) => shiftIsoDate(prev ?? today, 1))}
                className="h-7 w-7 cursor-pointer"
              >
                <ChevronRightIcon className="h-3.5 w-3.5" />
              </IconButton>
            </div>

            <Button
              size="sm"
              variant={isToday ? "secondary" : "ghost"}
              onClick={() => setEditingDate(todayIso())}
              className="h-7 cursor-pointer px-2.5 text-xs font-medium"
            >
              Today
            </Button>
          </div>

          {effectivePending.productCount > 0 && (
            <div className="inline-flex h-8 items-center gap-2 rounded-lg border border-border bg-bg-base px-3">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-text-muted">
                Need
              </span>
              <span className="h-3.5 w-px bg-border" aria-hidden="true" />
              <span className="font-mono text-xs font-bold tabular-nums text-text-primary">
                {effectivePending.productCount}{" "}
                {effectivePending.productCount === 1 ? "product" : "products"} |{" "}
                {formatSets(effectivePending.totalRemainingPairs)}
              </span>
            </div>
          )}
        </div>

        {!concreteEditorGate ? (
          <div className="m-6 flex flex-1 flex-col items-center justify-center rounded-xl border border-dashed border-border bg-bg-subtle/30 p-8 text-center">
            <PackageIcon className="mb-3 h-7 w-7 text-text-muted" />
            <h2 className="text-sm font-bold text-text-primary">
              Enter a receiving gate to start counting
            </h2>
            <p className="mt-1 max-w-sm text-xs text-text-muted">
              Type a gate name above (for example North City Gate) to start counting packages.
            </p>
          </div>
        ) : editorReceivingsQuery.isLoading && packagesDraft.length === 0 ? (
          <div className="flex flex-1 items-center justify-center text-sm text-text-muted">
            Loading {formatDate(editingDate)} packages...
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden px-6 pb-6 pt-3">
            <ReceivingPackagesTable
              standalone
              pendingNeeds={effectivePending.products}
              receiving={{
                receiving_id:
                  activeReceiving?.receiving_id ??
                  `daily-${concreteEditorGate}-${editingDate}`,
                receiving_no: "",
                shipment_id: null,
                stop_id: null,
                shipment_no: null,
                voucher_no: null,
                supplier_id: null,
                supplier_name: "",
                gate: concreteEditorGate,
                received_on: editingDate,
                total_packages: packagesDraft.length,
                total_quantity_pairs: 0,
                total_unit: "set",
                version_id: activeReceiving?.version_id ?? 1,
                packages: packagesDraft,
                costs: [],
              }}
              checkedReceiving={{
                receiving_id:
                  activeReceiving?.receiving_id ??
                  `daily-${concreteEditorGate}-${editingDate}`,
                receiving_no: "",
                shipment_id: null,
                stop_id: null,
                shipment_no: null,
                voucher_no: null,
                supplier_id: null,
                supplier_name: "",
                gate: concreteEditorGate,
                received_on: editingDate,
                total_packages: packagesDraft.length,
                total_quantity_pairs: 0,
                total_unit: "set",
                version_id: activeReceiving?.version_id ?? 1,
                packages: packagesDraft,
                costs: [],
              }}
              expected={{ stockCodes: new Set(), colorsByStockCode: new Map() }}
              expectedPairs={0}
              allProblems={[]}
              packageSearch={packageSearch}
              setPackageSearch={setPackageSearch}
              filteredPackagesWithIndex={filteredPackagesWithIndex}
              counted={countedQtyPairs}
              addItem={addDraftItem}
              removeItem={removeDraftItem}
              setStockCode={setDraftStockCode}
              setColorQty={setDraftColorQty}
              onAddPackage={handleAddPackage}
              onDeletePackage={handleDeletePackage}
              packageBusy={changingPackages}
              focusPackage={focusPackage}
            />
          </div>
        )}

        <ConfirmDialog
          isOpen={confirmDiscardOpen}
          title="Discard unsaved changes?"
          message="You have unsaved package edits for this day. Leave without saving?"
          confirmLabel="Discard"
          confirmVariant="destructive"
          onCancel={() => setConfirmDiscardOpen(false)}
          onConfirm={() => {
            setConfirmDiscardOpen(false);
            setPackagesDirty(false);
            setEditingDate(null);
          }}
        />
      </div>
    );
  }

  // ---------------------------------------------------------------------------
  // MODE 2: Receiving Home (Supplier-style Gate Directory + Summary + Daily Records)
  // ---------------------------------------------------------------------------
  return (
    <div className="-mx-3.5 -mt-3 -mb-3 flex h-[calc(100vh-3.5rem)] overflow-hidden bg-bg-base text-text-primary sm:-mx-4.5 sm:-mt-3.5 sm:-mb-3.5 sm:h-[calc(100vh-3.5rem)]">
      {/* Left Sidebar: Receiving Gate Directory */}
      <div
        className={cn(
          "flex shrink-0 flex-col overflow-hidden border-r border-border bg-bg-subtle w-full md:w-[var(--panel-w)]",
          mobileShowDetail ? "hidden md:flex" : "flex",
          panelCollapsed && "md:hidden",
        )}
        style={{ "--panel-w": `${panelWidth}px` } as React.CSSProperties}
      >
        <div className="space-y-3 border-b border-border/60 bg-bg-base p-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <PackageIcon className="h-5 w-5 text-brand" />
              <h1 className="text-base font-bold text-text-primary">Receiving</h1>
            </div>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setAddingGate((cur) => !cur)}
              className="h-7 gap-1 text-xs"
            >
              <PlusIcon className="h-3.5 w-3.5" />
              Gate
            </Button>
          </div>

          {addingGate && (
            <div className="flex items-center gap-1.5">
              <div className="min-w-0 flex-1">
                <PlaceInput
                  role="gate"
                  label="New gate"
                  bare
                  size="sm"
                  prioritize={recentPlaces.gates}
                  value={newGateInput}
                  onChange={setNewGateInput}
                  placeholder="Enter gate name..."
                />
              </div>
              <Button
                size="sm"
                variant="primary"
                disabled={!newGateInput.trim()}
                onClick={applyCustomGate}
                className="h-8 px-2.5 text-xs"
              >
                Add
              </Button>
            </div>
          )}

          <div className="relative">
            <SearchIcon className="pointer-events-none absolute left-3 top-2.5 z-10 h-4 w-4 text-text-muted" />
            <Input
              size="sm"
              value={gateSearch}
              onChange={(e) => setGateSearch(e.target.value)}
              placeholder="Filter receiving gates..."
              className="h-8 pl-9 text-[13px]"
            />
          </div>
        </div>

        <div className="flex-1 divide-y divide-border/60 overflow-y-auto">
          {gatesSummaryQuery.isLoading ? (
            <div className="p-8 text-center text-xs text-text-muted">
              Loading receiving gates...
            </div>
          ) : filteredDirectoryGates.length === 0 ? (
            <div className="p-8 text-center text-xs text-text-muted">
              No receiving gates yet. Click Record Receiving to start counting.
            </div>
          ) : (
            filteredDirectoryGates.map((g) => (
              <DirectoryRow
                key={g.gate}
                name={g.gate}
                selected={
                  Boolean(activeGate) &&
                  g.gate.toLowerCase() === activeGate.toLowerCase()
                }
                inactive={false}
                onSelect={() => {
                  setSelectedGate(g.gate);
                  setMobileShowDetail(true);
                }}
                trailing={
                  <span className="font-mono text-xs font-bold text-text-primary">
                    {formatSets(g.total_pairs)}
                  </span>
                }
                address={`${g.opened_package_count}/${g.package_count} pkgs`}
                countLabel={
                  g.last_received_on ? formatDate(g.last_received_on) : ""
                }
                highlight={
                  g.waiting_pairs > 0
                    ? `At Gate: ${formatSets(g.waiting_pairs)}`
                    : undefined
                }
                highlightTone="warning"
              />
            ))
          )}
        </div>
      </div>

      <div className="hidden md:contents">
        <PanelResizeHandle
          label="Resize gates panel"
          width={panelWidth}
          onWidthChange={setPanelWidth}
          collapsed={panelCollapsed}
          onToggleCollapse={togglePanelCollapsed}
        />
      </div>

      {/* Right Detail Pane: Selected Gate Summary + Daily Records / Product List */}
      <div
        className={cn(
          "flex min-w-0 flex-1 flex-col overflow-hidden bg-bg-base",
          mobileShowDetail ? "flex" : "hidden md:flex",
        )}
      >
        {/* Top Header Bar */}
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-bg-base px-4 py-3.5 sm:px-6">
          <div className="flex min-w-0 items-center gap-2.5">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setMobileShowDetail(false)}
              className="md:hidden h-8 w-8 p-0"
              aria-label="Back to gates"
            >
              <ChevronLeftIcon className="h-4 w-4" />
            </Button>
            <div className="min-w-0">
              <h2 className="truncate text-lg font-bold text-text-primary">
                {activeGate || "Receiving Gates"}
              </h2>
              <p className="text-xs text-text-muted">
                {activeGate
                  ? "Daily receiving history and warehouse put-away for this gate."
                  : "Select or create a receiving gate to view history."}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {homePutAwayGate && (
              <Button size="sm" variant="secondary" onClick={() => setStockInGate(homePutAwayGate)}>Stock in warehouse</Button>
            )}
            {homePutAwayGate && (
              <Button size="sm" variant="secondary" onClick={() => setAllocationGate(homePutAwayGate)}>
                Review allocations {unallocatedProductCount > 0 && <span className="rounded-full bg-warning-subtle px-1.5 text-xs font-semibold text-warning">{unallocatedProductCount}</span>}
              </Button>
            )}
            <Button
              size="sm"
              variant="primary"
              onClick={openRecordModal}
              className="gap-1.5"
            >
              <PlusIcon className="h-3.5 w-3.5" />
              Record Receiving
            </Button>
          </div>
        </header>

        {/* Summary KPI Strip: Left to receive (products + quantity) | At Gate */}
        <div className="grid grid-cols-2 divide-x divide-border/50 border-b border-border bg-bg-subtle/20 px-4 py-3 text-xs sm:px-6">
          <div className="px-2 sm:px-3">
            <span className="block text-[11px] font-semibold uppercase tracking-wider text-text-muted">
              Left to receive
            </span>
            <div className="mt-0.5 flex flex-wrap items-baseline gap-2">
              <span className="font-mono text-base font-bold tabular-nums text-text-primary">
                {effectivePending.productCount}{" "}
                {effectivePending.productCount === 1 ? "product" : "products"}
              </span>
              <span className="text-border">|</span>
              <span className="font-mono text-base font-bold tabular-nums text-text-primary">
                {formatSets(effectivePending.totalRemainingPairs)}
              </span>
            </div>
          </div>
          <div className="px-2 sm:px-3">
            <span className="block text-[11px] font-semibold uppercase tracking-wider text-text-muted">
              At Gate
            </span>
            <span
              className={cn(
                "mt-0.5 block font-mono text-base font-bold tabular-nums",
                summaryWaitingPairs > 0 ? "text-warning" : "text-success",
              )}
            >
              {formatSets(summaryWaitingPairs)}
            </span>
          </div>
        </div>

        {/* Underline Tabs: Daily Records | Product List + Right Date Filter */}
        <div className="px-4 sm:px-6">
          <HistoryTabs
            ariaLabel="Receiving summary tabs"
            idPrefix="receiving-home-tab"
            panelId="receiving-home-panel"
            tabs={[
              {
                id: "daily",
                label: "Daily Receiving",
                count: filteredDailyRecords.length,
              },
              {
                id: "products",
                label: "Receiving Products",
                count: (homeProductListQuery.data ?? []).length,
              },
              {
                id: "warehouse_history",
                label: "Warehouse History",
                count: filteredWarehouseTransfers.length,
              },
            ]}
            active={homeTab}
            onChange={setHomeTab}
            right={
              <>
                {homeTab === "products" && (
                  <div className="relative w-48 max-w-full">
                    <SearchIcon className="pointer-events-none absolute left-2.5 top-2 z-10 h-3.5 w-3.5 text-text-muted" />
                    <Input
                      size="sm"
                      value={productSearch}
                      onChange={(e) => setProductSearch(e.target.value)}
                      placeholder="Search stock code..."
                      className="h-7 pl-8 text-xs"
                    />
                  </div>
                )}
                <TabDateFilter
                  value={tabDateFilter}
                  onChange={setTabDateFilter}
                />
              </>
            }
          />
        </div>

        {/* Tab Body */}
        {homeTab === "products" ? (
          <ReceivingProductListTable
            rows={homeProductListQuery.data ?? []}
            loading={homeProductListQuery.isLoading}
            page={productListPage}
            onPageChange={setProductListPage}
          />
        ) : homeTab === "warehouse_history" ? (
          <ReceivingWarehouseHistoryTable
            session={session}
            gate={activeGate}
            transfers={filteredWarehouseTransfers}
            loading={homeGatePoolQuery.isLoading}
            page={warehouseHistoryPage}
            onPageChange={setWarehouseHistoryPage}
            onDeleted={() => void homeGatePoolQuery.refetch()}
          />
        ) : homeReceivingsQuery.isLoading ? (
          <div className="py-16 text-center text-sm text-text-muted">
            Loading daily receiving records...
          </div>
        ) : filteredDailyRecords.length === 0 ? (
          <div className="m-6 flex flex-1 flex-col items-center justify-center rounded-xl border border-dashed border-border bg-bg-subtle/30 p-8 text-center">
            <PackageIcon className="mb-3 h-7 w-7 text-text-muted" />
            <h3 className="text-sm font-bold text-text-primary">
              No daily receiving records yet
            </h3>
            <p className="mt-1 text-xs text-text-muted">
              Click Record Receiving to start unpacking packages for this gate.
            </p>
            <Button
              size="sm"
              variant="primary"
              onClick={openRecordModal}
              className="mt-4 gap-1.5"
            >
              <PlusIcon className="h-3.5 w-3.5" />
              Record Receiving
            </Button>
          </div>
        ) : (
          <div className="min-h-0 flex-1 overflow-auto px-4 py-4 sm:px-6">
            <TableContainer className="border border-border shadow-none">
              <Thead>
                <Tr>
                  <Th>Date</Th>
                  <Th className="text-right">Packages</Th>
                  <Th className="text-right">Total Received</Th>
                  <Th className="w-24 text-right" aria-label="Actions" />
                </Tr>
              </Thead>
              <Tbody>
                {currentDailyRecords.map((row) => (
                  <Tr
                    key={row.key}
                    onClick={() => openDailyEditor(row.date, row.gate)}
                    className="cursor-pointer hover:bg-bg-subtle/40"
                  >
                    <Td>
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-xs font-semibold text-text-primary">
                          {formatDate(row.date)}
                        </span>
                        {row.date === today && <Pill tone="neutral">Today</Pill>}
                      </div>
                    </Td>
                    <Td className="text-right font-mono text-xs text-text-secondary">
                      {row.packageCount}
                    </Td>
                    <Td className="text-right font-mono text-xs font-bold text-text-primary">
                      {formatSets(row.countedPairs)}
                    </Td>
                    <Td className="text-right">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={(e) => {
                          e.stopPropagation();
                          openDailyEditor(row.date, row.gate);
                        }}
                        className="h-7 px-2.5 text-xs font-semibold text-brand"
                      >
                        Open
                      </Button>
                    </Td>
                  </Tr>
                ))}
              </Tbody>
            </TableContainer>
            <Pagination
              page={currentDailyPage}
              pageCount={dailyPageCount}
              onPageChange={setDailyPage}
            />
          </div>
        )}
      </div>

      {/* Record Receiving Date & Gate Picker Modal */}
      {recordModalOpen && (
        <Modal
          title="Record Receiving"
          size="sm"
          onClose={() => setRecordModalOpen(false)}
          actions={
            <>
              <Button
                variant="secondary"
                onClick={() => setRecordModalOpen(false)}
              >
                Cancel
              </Button>
              <Button
                variant="primary"
                disabled={!recordModalGate.trim() || !recordModalDate}
                onClick={() =>
                  openDailyEditor(
                    recordModalDate,
                    recordModalGate.trim() || undefined,
                  )
                }
              >
                Start Receiving
              </Button>
            </>
          }
        >
          <div className="space-y-4">
            {gateOptions.length > 0 ? (
              <Select
                label="Receiving Gate"
                value={recordModalGate}
                onChange={(e) => setRecordModalGate(e.target.value)}
              >
                {gateOptions.map((g) => (
                  <option key={g} value={g}>
                    {g}
                  </option>
                ))}
              </Select>
            ) : (
              <PlaceInput
                role="gate"
                label="Receiving Gate"
                prioritize={recentPlaces.gates}
                value={recordModalGate}
                onChange={setRecordModalGate}
                placeholder="Enter gate name..."
              />
            )}

            <label className="block space-y-1.5">
              <span className="block text-xs font-medium text-text-secondary">
                Receiving Date
              </span>
              <Input
                type="date"
                value={recordModalDate}
                onChange={(e) => setRecordModalDate(e.target.value)}
              />
            </label>
          </div>
        </Modal>
      )}
    </div>
  );
}

export default ReceivingPage;
