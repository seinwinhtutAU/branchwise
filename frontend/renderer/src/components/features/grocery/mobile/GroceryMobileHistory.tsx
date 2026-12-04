import React, { useState, useMemo, useEffect, useCallback, useRef } from "react";
import { GroceryVoidedOrders } from "../GroceryVoidedOrders";
import type { Session } from "@renderer/lib/auth";
import { useToast } from "@renderer/lib/useToast";
import { formatGrocerySaleNo, formatGroceryPurchaseNo } from "../groceryNumbering";
import {
  createGroceryIdempotencyKey,
  extractGroceryErrorMessage,
  fetchCompletePurchaseOrder,
  fetchCompleteSaleOrder,
  getGroceryApiBaseUrl,
  getGroceryAuthHeaders,
  invalidateGroceryOfflineCaches,
} from "../groceryApi";
import { DEFAULT_GROCERY_BRANCH_ID } from "../groceryConstants";
import { resolveGroceryImageUrl } from "../resolveGroceryImageUrl";
import { MobileButton } from "./MobileButton";
import { useMobileBackEntry, useMobileNav } from "./useMobileNavigation";
import { ReceiptShareModal } from "./ReceiptShareModal";
import type { ReceiptShareData } from "./receiptImageHelper";
import { getLocalTodayString, getLocalYesterdayString } from "./dateUtils";
import {
  buildMoneyCheckSummary,
  computePurchaseLineGoods,
  extractRecordDate,
  formatMoneyDiffStatus,
  getMoneyDiffTone,
  getToneTextClass,
  resolveUnitMode,
} from "../groceryDomainMath";
import { MoneyCheckDetails } from "../MoneyCheckDetails";
import {
  SearchIcon,
  CalendarIcon,
  ChevronDownIcon,
  EditIcon,
  TrashIcon,
  XIcon,
} from "./mobileIcons";

const apiBaseUrl = getGroceryApiBaseUrl();

interface GroceryMobileHistoryProps {
  session?: Session | null;
  branchId?: string;
  branchName?: string;
  sales: any[];
  purchases: any[];
  movements?: any[];
  closings?: any[];
  initialSubTab?: "sales" | "stockIn" | "changes" | "closings";
  lang: "en" | "my";
  onNavigateToClosing?: (date: string) => void;
  onEditSale?: (saleGroup: any) => void;
  onEditPurchase?: (purchaseGroup: any) => void;
  onDataChanged?: (scope?: "all" | "meta" | "sales" | "purchases" | "inventory" | "money") => void | Promise<void>;
}

type HistoryTab = "sales" | "stockIn" | "changes" | "money";
type DateFilterMode = "all" | "today" | "single" | "range";

function formatStockQty(
  totalPcs: number,
  unitsPerBox: number = 1,
  isMy: boolean = false,
  unitMode?: string | null,
): string {
  const isNeg = totalPcs < 0;
  const absPcs = Math.abs(totalPcs);
  const boxUnit = isMy ? "ဖာ" : "boxes";
  const singleBoxUnit = isMy ? "ဖာ" : "box";
  const pcUnit = isMy ? "ခု" : "pcs";
  const mode = resolveUnitMode(unitMode, unitsPerBox);

  if (mode === "BOX") {
    return `${isNeg ? "-" : ""}${absPcs} ${absPcs === 1 ? singleBoxUnit : boxUnit}`;
  }
  if (mode === "PIECE") {
    return `${isNeg ? "-" : ""}${absPcs} ${pcUnit}`;
  }
  const boxes = Math.floor(absPcs / unitsPerBox);
  const pcs = absPcs % unitsPerBox;
  const parts: string[] = [];
  if (boxes > 0) parts.push(`${boxes} ${boxes > 1 ? boxUnit : singleBoxUnit}`);
  if (pcs > 0 || boxes === 0) parts.push(`${pcs} ${pcUnit}`);
  return `${isNeg ? "-" : ""}${parts.join(" ")}`;
}

function formatDateGroupTitle(dateStr: string, isMy: boolean): string {
  const todayStr = getLocalTodayString();
  const yesterdayStr = getLocalYesterdayString();

  if (dateStr === todayStr) {
    return isMy ? `ယနေ့ (${dateStr})` : `Today · ${dateStr}`;
  }
  if (dateStr === yesterdayStr) {
    return isMy ? `မနေ့က (${dateStr})` : `Yesterday · ${dateStr}`;
  }
  return dateStr;
}

function collectOrderImages(rows: any[], primaryKey: string, listKey: string): string[] {
  const set = new Set<string>();
  rows.forEach((r) => {
    if (r[primaryKey] && typeof r[primaryKey] === "string") {
      set.add(r[primaryKey]);
    }
    if (Array.isArray(r[listKey])) {
      r[listKey].forEach((u: any) => {
        if (u && typeof u === "string") set.add(u);
      });
    }
  });
  return Array.from(set);
}

export function GroceryMobileHistory({
  session,
  branchId = DEFAULT_GROCERY_BRANCH_ID,
  branchName,
  sales,
  purchases,
  movements = [],
  closings = [],
  initialSubTab = "sales",
  lang,
  onNavigateToClosing,
  onEditSale,
  onEditPurchase,
  onDataChanged,
}: GroceryMobileHistoryProps): React.JSX.Element {
  const showToast = useToast();
  const isMy = lang === "my";
  const [deletingOrder, setDeletingOrder] = useState(false);
  const [loadingPurchaseEdit, setLoadingPurchaseEdit] = useState(false);
  const [loadingSaleEdit, setLoadingSaleEdit] = useState(false);

  const handleDeleteSaleOrder = async (saleGroup: any) => {
    if (!saleGroup?.hasRealOrderNo || deletingOrder) {
      showToast("error", "This sale record cannot be identified safely. Refresh history or ask an administrator.");
      return;
    }
    setDeletingOrder(true);
    let ids: number[];
    let expectedVersions: Record<string, number> = {};
    try {
      const items = await fetchCompleteSaleOrder<{ id: number; order_id?: number; order_version?: number }>(session, branchId, saleGroup.saleNo, saleGroup.items?.[0]?.order_id);
      ids = items.map((item) => item.id);
      expectedVersions = Object.fromEntries(items.filter((item) => item.order_id && item.order_version).map((item) => [String(item.order_id), item.order_version!]));
    } catch (err) {
      showToast("error", err instanceof Error ? err.message : "Could not load sale order.");
      setDeletingOrder(false);
      return;
    }
    const reason = window.prompt("Reason for deleting this sale:");
    if (!reason?.trim()) { setDeletingOrder(false); return; }
    if (
      !window.confirm(
        isMy
          ? `အရောင်းဘောင်ချာ ${saleGroup.saleNo} ကို ဖျက်ပြီး ကုန်ပစ္စည်းလက်ကျန် ပြန်ထည့်မည်လား?`
          : `Delete sale ${saleGroup.saleNo} and restore stock?`
      )
    ) {
      setDeletingOrder(false);
      return;
    }
    try {
      const res = await fetch(`${apiBaseUrl}/api/grocery/sales/batch-delete`, {
        method: "POST",
        headers: getGroceryAuthHeaders(session, true, createGroceryIdempotencyKey()),
        body: JSON.stringify({ ids, reason: reason.trim(), expected_versions: expectedVersions }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(extractGroceryErrorMessage(err, "Failed to delete sale order"));
      }
      invalidateGroceryOfflineCaches();
      showToast("success", isMy ? "အရောင်းစာရင်း ဖျက်ပြီးပါပြီ ✓" : "Sale deleted and stock restored ✓");
      setSelectedSale(null);
      await onDataChanged?.("sales");
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : "Failed to delete sale");
    } finally {
      setDeletingOrder(false);
    }
  };

  const handleDeletePurchaseOrder = async (purchaseGroup: any) => {
    if (!purchaseGroup?.hasRealOrderNo || deletingOrder) {
      showToast("error", "This Stock In record cannot be identified safely. Refresh history or ask an administrator.");
      return;
    }
    setDeletingOrder(true);
    let ids: number[];
    let expectedVersions: Record<string, number> = {};
    try {
      const items = await fetchCompletePurchaseOrder<{ id: number; order_id?: number; order_version?: number }>(session, branchId, purchaseGroup.purchaseNo, purchaseGroup.items?.[0]?.order_id);
      ids = items.map((item) => item.id);
      expectedVersions = Object.fromEntries(items.filter((item) => item.order_id && item.order_version).map((item) => [String(item.order_id), item.order_version!]));
    } catch (err) {
      showToast("error", err instanceof Error ? err.message : "Could not load Stock In order.");
      setDeletingOrder(false);
      return;
    }
    const reason = window.prompt("Reason for deleting this Stock In:");
    if (!reason?.trim()) { setDeletingOrder(false); return; }
    if (
      !window.confirm(
        isMy
          ? `အဝယ်စာရင်း ${purchaseGroup.purchaseNo} ကို ဖျက်ပြီး ကုန်ပစ္စည်းလက်ကျန် ပြန်နုတ်မည်လား?`
          : `Delete stock-in ${purchaseGroup.purchaseNo} and reverse stock?`
      )
    ) {
      setDeletingOrder(false);
      return;
    }
    try {
      const res = await fetch(`${apiBaseUrl}/api/grocery/purchases/batch-delete`, {
        method: "POST",
        headers: getGroceryAuthHeaders(session, true, createGroceryIdempotencyKey()),
        body: JSON.stringify({ ids, reason: reason.trim(), expected_versions: expectedVersions }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(extractGroceryErrorMessage(err, "Failed to delete stock-in order"));
      }
      invalidateGroceryOfflineCaches();
      showToast("success", isMy ? "အဝယ်စာရင်း ဖျက်ပြီးပါပြီ ✓" : "Stock-in deleted and inventory reversed ✓");
      setSelectedPurchase(null);
      await onDataChanged?.("purchases");
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : "Failed to delete stock-in");
    } finally {
      setDeletingOrder(false);
    }
  };

  // Tab State (closings mapped to "money")
  const resolvedInitialTab: HistoryTab =
    initialSubTab === "closings" ? "money" : initialSubTab || "sales";
  const [activeTab, setActiveTab] = useState<HistoryTab>(resolvedInitialTab);

  useEffect(() => {
    if (initialSubTab) {
      setActiveTab(initialSubTab === "closings" ? "money" : initialSubTab);
    }
  }, [initialSubTab]);

  // Date Filter State
  const [dateFilterMode, setDateFilterMode] = useState<DateFilterMode>("all");
  const [singleDate, setSingleDate] = useState(() => getLocalTodayString());
  const [rangeStart, setRangeStart] = useState(() => getLocalTodayString());
  const [rangeEnd, setRangeEnd] = useState(() => getLocalTodayString());
  const [isRangeOpen, setIsRangeOpen] = useState(false);

  // Search State
  const [search, setSearch] = useState("");
  const [salesPaymentFilter, setSalesPaymentFilter] = useState("ALL");
  const [movementsLimit, setMovementsLimit] = useState(30);

  const formatMovementRefType = (refType: string): string => {
    const t = (refType || "").toUpperCase();
    if (t === "PURCHASE") return isMy ? "+ အဝယ်သွင်း" : "+ Stock In";
    if (t === "SALE") return isMy ? "- အရောင်းထုတ်" : "- Sale Out";
    if (t === "SALE_VOID") return isMy ? "+ အရောင်းပယ်ဖျက်" : "+ Sale Void";
    if (t === "PURCHASE_CANCEL") return isMy ? "- အဝယ်ပယ်ဖျက်" : "- Purchase Cancel";
    if (t === "ADJUSTMENT" || t === "STOCK_ADJUSTMENT") return isMy ? "± လက်ကျန်ချိန်ညှိ" : "± Stock Adjustment";
    return refType;
  };

  // Dynamic sticky header height measurement for responsive subheaders
  const stickyHeaderRef = useRef<HTMLDivElement>(null);
  const [stickyHeaderHeight, setStickyHeaderHeight] = useState(172);

  useEffect(() => {
    const el = stickyHeaderRef.current;
    if (!el) return;
    const updateHeight = () => {
      setStickyHeaderHeight(el.getBoundingClientRect().height);
    };
    updateHeight();
    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(updateHeight);
      observer.observe(el);
      return () => observer.disconnect();
    }
    return undefined;
  }, []);

  // Detail Sheet Selection States
  const [selectedSale, setSelectedSale] = useState<any | null>(null);
  const [selectedPurchase, setSelectedPurchase] = useState<any | null>(null);
  const mobileNav = useMobileNav();
  const [selectedMovement, setSelectedMovement] = useState<any | null>(null);
  const [selectedDaily, setSelectedDaily] = useState<any | null>(null);
  const [previewPhotoUrl, setPreviewPhotoUrl] = useState<string | null>(null);
  const [shareReceiptData, setShareReceiptData] = useState<ReceiptShareData | null>(null);

  useMobileBackEntry(Boolean(selectedSale), () => setSelectedSale(null), "hist-sale");
  useMobileBackEntry(Boolean(selectedPurchase), () => setSelectedPurchase(null), "hist-purchase");
  useMobileBackEntry(Boolean(selectedMovement), () => setSelectedMovement(null), "hist-movement");
  useMobileBackEntry(Boolean(selectedDaily), () => setSelectedDaily(null), "hist-daily");
  useMobileBackEntry(Boolean(previewPhotoUrl), () => setPreviewPhotoUrl(null), "hist-lightbox");
  useMobileBackEntry(Boolean(shareReceiptData), () => setShareReceiptData(null), "hist-receipt-share");

  // Dynamic fetch for closings & expenses (lazy-loaded only when visiting Money tab)
  const [closingsData, setClosingsData] = useState<any[]>(closings || []);
  const [expensesData, setExpensesData] = useState<any[]>([]);
  const [loadingRecords, setLoadingRecords] = useState(false);

  const fetchRecords = useCallback(
    async (signal?: AbortSignal) => {
      if (!branchId) return;
      setLoadingRecords(true);
      try {
        const headers = getGroceryAuthHeaders(session);
        const [closingsRes, expensesRes] = await Promise.all([
          fetch(`${apiBaseUrl}/api/grocery/daily-closings?branch_id=${encodeURIComponent(branchId)}`, { headers, signal }),
          fetch(`${apiBaseUrl}/api/grocery/general-costs?branch_id=${encodeURIComponent(branchId)}`, { headers, signal }),
        ]);
        if (signal?.aborted) return;
        if (closingsRes.ok) {
          const cData = await closingsRes.json();
          setClosingsData(Array.isArray(cData) ? cData : []);
        }
        if (expensesRes.ok) {
          const eData = await expensesRes.json();
          setExpensesData(Array.isArray(eData) ? eData : []);
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        console.error("Failed to fetch mobile records", err);
      } finally {
        if (!signal?.aborted) setLoadingRecords(false);
      }
    },
    [branchId, session]
  );

  useEffect(() => {
    setClosingsData([]);
    setExpensesData([]);
    setSelectedDaily(null);
  }, [branchId]);

  useEffect(() => {
    if (activeTab !== "money") return;
    const controller = new AbortController();
    fetchRecords(controller.signal);
    return () => controller.abort();
  }, [activeTab, fetchRecords]);

  // Date Filter Evaluator
  const matchesDateFilter = useCallback(
    (dateStr: string) => {
      if (!dateStr) return true;
      const d = dateStr.slice(0, 10);
      if (dateFilterMode === "all") return true;
      const todayStr = getLocalTodayString();
      if (dateFilterMode === "today") return d === todayStr;
      if (dateFilterMode === "single") return d === singleDate;
      if (dateFilterMode === "range") return d >= rangeStart && d <= rangeEnd;
      return true;
    },
    [dateFilterMode, singleDate, rangeStart, rangeEnd]
  );

  // ================= TAB 1: SALES (Grouped by sale_order_no into Multi-Product Orders) =================
  const salesByDate = useMemo(() => {
    const q = search.trim().toLowerCase();

    // Step 1: Group raw sale rows by order
    const orderMap = new Map<string, any>();
    sales.forEach((s) => {
      const orderKey = s.order_id != null ? `id:${s.order_id}` : `legacy:${s.sale_order_no || `single-${s.id}`}`;
      const day = s.sale_date || (s.created_at ? s.created_at.slice(0, 10) : "") || "Unknown";
      const saleNo = s.sale_order_no || formatGrocerySaleNo(s.id, s.sale_date || s.created_at);

      if (!orderMap.has(orderKey)) {
        orderMap.set(orderKey, {
          orderKey,
          saleNo,
          hasRealOrderNo: Boolean(s.sale_order_no),
          date: day,
          time: s.created_at ? s.created_at.slice(11, 16) : "",
          customer: s.customer_name || (isMy ? "ပုံမှန်ဝယ်သူ" : "Walk-in"),
          paymentMethod: s.payment_method || "Cash",
          items: [],
          totalPaid: 0,
          totalDebt: 0,
          totalAmount: 0,
          totalDiscount: 0,
        });
      }

      const ord = orderMap.get(orderKey)!;
      ord.items.push(s);
      const linePaid = Number(s.paid_amount || 0);
      const lineDebt = Number(s.debt_amount || 0);
      const lineTotal = Number(s.total_amount || s.line_total || s.total_price || linePaid + lineDebt || 0);
      ord.totalPaid += linePaid;
      ord.totalDebt += lineDebt;
      ord.totalAmount += lineTotal;
      // Discount is prorated across order rows in backend; sum across items for full order discount
      const disc = Number(s.discount_amount || 0);
      ord.totalDiscount += disc;
    });

    // Step 2: Filter & Group Orders by Date
    const dateGroups: Record<string, { total: number; count: number; items: any[] }> = {};

    Array.from(orderMap.values()).forEach((ord) => {
      if (!matchesDateFilter(ord.date)) return;
      if (salesPaymentFilter !== "ALL" && (ord.paymentMethod || "Cash") !== salesPaymentFilter) return;

      ord.images = collectOrderImages(ord.items, "sale_image_url", "sale_image_urls");

      const matchesSearch =
        !q ||
        ord.saleNo.toLowerCase().includes(q) ||
        ord.customer.toLowerCase().includes(q) ||
        ord.paymentMethod.toLowerCase().includes(q) ||
        ord.items.some((it: any) => it.product_name && it.product_name.toLowerCase().includes(q));

      if (!matchesSearch) return;

      if (!dateGroups[ord.date]) {
        dateGroups[ord.date] = { total: 0, count: 0, items: [] };
      }
      dateGroups[ord.date].total += ord.totalAmount;
      dateGroups[ord.date].count += 1;
      dateGroups[ord.date].items.push(ord);
    });

    return Object.keys(dateGroups)
      .sort((a, b) => b.localeCompare(a))
      .map((day) => ({
        day,
        ...dateGroups[day],
      }));
  }, [sales, search, salesPaymentFilter, matchesDateFilter, isMy]);

  // ================= TAB 2: STOCK IN (Grouped by purchase_order_no into Multi-Product Orders) =================
  const purchasesByDate = useMemo(() => {
    const q = search.trim().toLowerCase();

    // Step 1: Group raw purchase rows by batch order
    const orderMap = new Map<string, any>();
    purchases.forEach((p) => {
      const day = p.purchase_date || (p.created_at ? p.created_at.slice(0, 10) : "") || "Unknown";
      // Fallback for legacy batch rows created at the exact same timestamp for the same supplier
      const legacyBatchKey = `${day}-${p.supplier_id || "none"}-${p.created_at ? p.created_at.slice(0, 19) : p.id}`;
      const orderKey = p.order_id != null ? `id:${p.order_id}` : `legacy:${p.purchase_order_no || legacyBatchKey}`;
      const purchaseNo = p.purchase_order_no || formatGroceryPurchaseNo(p.id, p.purchase_date || p.created_at);

      if (!orderMap.has(orderKey)) {
        orderMap.set(orderKey, {
          orderKey,
          purchaseNo,
          hasRealOrderNo: Boolean(p.purchase_order_no),
          date: day,
          time: p.created_at ? p.created_at.slice(11, 16) : "",
          supplier: p.supplier_name || (isMy ? "ပေးသွင်းသူ" : "Direct Supplier"),
          items: [],
          goodsTotal: 0,
          freightTotal: 0,
          grandTotal: 0,
        });
      }

      const ord = orderMap.get(orderKey)!;
      const itemGoods = computePurchaseLineGoods({
        boxes: Number(p.boxes_qty || 0),
        pieces: Number(p.pieces_qty || 0),
        unitsPerBox: Number(p.pieces_per_box || p.units_per_box_snapshot || 1),
        pricePerBox: Number(p.price_per_box || 0),
        pricePerPiece: p.price_per_piece != null ? Number(p.price_per_piece) : null,
      });
      const itemFreight = Number(p.freight_total || 0);
      const itemTotal = Number(p.total_landed_cost || p.total_cost || itemGoods + itemFreight);

      ord.items.push({
        ...p,
        itemGoods,
        itemFreight,
        itemTotal,
      });
      ord.goodsTotal += itemGoods;
      ord.freightTotal += itemFreight;
      ord.grandTotal += itemTotal;
    });

    // Step 2: Filter & Group Orders by Date
    const dateGroups: Record<string, { total: number; count: number; items: any[] }> = {};

    Array.from(orderMap.values()).forEach((ord) => {
      if (!matchesDateFilter(ord.date)) return;

      // Collect only purchase receipt/slip images (never product catalog images)
      const purchaseImgs = collectOrderImages(ord.items, "purchase_image_url", "purchase_image_urls");
      ord.images = purchaseImgs;

      const matchesSearch =
        !q ||
        ord.purchaseNo.toLowerCase().includes(q) ||
        ord.supplier.toLowerCase().includes(q) ||
        ord.items.some((it: any) => it.product_name && it.product_name.toLowerCase().includes(q));

      if (!matchesSearch) return;

      if (!dateGroups[ord.date]) {
        dateGroups[ord.date] = { total: 0, count: 0, items: [] };
      }
      dateGroups[ord.date].total += ord.grandTotal;
      dateGroups[ord.date].count += 1;
      dateGroups[ord.date].items.push(ord);
    });

    return Object.keys(dateGroups)
      .sort((a, b) => b.localeCompare(a))
      .map((day) => ({
        day,
        ...dateGroups[day],
      }));
  }, [purchases, search, matchesDateFilter, isMy]);

  // ================= TAB 3: CHANGES =================
  const movementsByDate = useMemo(() => {
    const q = search.trim().toLowerCase();
    const groups: Record<string, { count: number; items: any[] }> = {};

    const filteredMovements = movements.filter((m) => {
      const day = m.created_at ? m.created_at.slice(0, 10) : "Unknown";
      if (!matchesDateFilter(day)) return false;

      const matchesSearch =
        !q ||
        (m.product_name && m.product_name.toLowerCase().includes(q)) ||
        (m.ref_type && m.ref_type.toLowerCase().includes(q)) ||
        String(m.ref_id).includes(q);

      return matchesSearch;
    });

    filteredMovements.slice(0, movementsLimit).forEach((m) => {
      const day = m.created_at ? m.created_at.slice(0, 10) : "Unknown";

      const unitsPerBox = m.units_per_box || 1;
      const isPlus = m.qty_change > 0;
      const changeDisplay = `${isPlus ? "+" : "-"}${formatStockQty(Math.abs(m.qty_change), unitsPerBox, isMy, m.unit_mode)}`;
      const stockAfter = formatStockQty(m.balance_after, unitsPerBox, isMy, m.unit_mode);
      const stockBefore = formatStockQty(m.balance_after - m.qty_change, unitsPerBox, isMy, m.unit_mode);

      if (!groups[day]) {
        groups[day] = { count: 0, items: [] };
      }
      groups[day].count += 1;
      groups[day].items.push({
        ...m,
        isPlus,
        changeDisplay,
        stockBefore,
        stockAfter,
      });
    });

    return Object.keys(groups)
      .sort((a, b) => b.localeCompare(a))
      .map((day) => ({
        day,
        ...groups[day],
      }));
  }, [movements, movementsLimit, search, matchesDateFilter, isMy]);

  // ================= TAB 4: MONEY =================
  const salesPaymentMethods = useMemo(
    () => [
      "ALL",
      ...Array.from(new Set(sales.map((s) => s.payment_method || "Cash").filter(Boolean))),
    ],
    [sales]
  );

  const moneyByDate = useMemo(() => {
    const map = new Map<string, { closing?: any; expenses: any[] }>();
    const paidByDate = new Map<string, { cash: number; online: number }>();

    sales.forEach((s) => {
      const d = extractRecordDate(s.sale_date, s.created_at);
      if (!d) return;
      const cur = paidByDate.get(d) || { cash: 0, online: 0 };
      const amt = Number(s.paid_amount ?? 0);
      if ((s.payment_method || "Cash").toLowerCase().trim() === "cash") {
        cur.cash += amt;
      } else {
        cur.online += amt;
      }
      paidByDate.set(d, cur);
    });

    closingsData.forEach((c) => {
      const d = c.closing_date;
      if (!map.has(d)) map.set(d, { expenses: [] });
      map.get(d)!.closing = c;
    });

    expensesData.forEach((e) => {
      const d = e.cost_date;
      if (!map.has(d)) map.set(d, { expenses: [] });
      map.get(d)!.expenses.push(e);
    });

    const q = search.trim().toLowerCase();
    const dates = Array.from(map.keys()).sort((a, b) => b.localeCompare(a));

    return dates
      .filter((date) => matchesDateFilter(date))
      .map((date) => {
        const data = map.get(date)!;
        const closing = data.closing;
        const dayExpenses = data.expenses;

        let totalExpenses = 0;
        let cashExpSum = 0;
        let onlineExpSum = 0;
        dayExpenses.forEach((exp) => {
          const amt = Number(exp.amount) || 0;
          totalExpenses += amt;
          if ((exp.payment_method || "Cash").toLowerCase().trim() === "cash") {
            cashExpSum += amt;
          } else {
            onlineExpSum += amt;
          }
        });

        const daySalesPaid = paidByDate.get(date) || { cash: 0, online: 0 };
        const totalCounted = closing
          ? Number(closing.total_counted || (Number(closing.cash_total || 0) + Number(closing.online_total || 0)))
          : 0;
        const expectedCash = closing
          ? Number(closing.expected_cash || 0)
          : daySalesPaid.cash - cashExpSum;
        const expectedOnline = closing
          ? Number(closing.system_online_sales || 0) - Number(closing.online_expenses || 0)
          : daySalesPaid.online - onlineExpSum;
        const totalExpected = closing
          ? Number(closing.starting_cash || 0) +
            Number(closing.system_total_sales || 0) -
            Number(closing.total_expenses || 0)
          : expectedCash + expectedOnline;
        const diff = closing
          ? Number(closing.total_difference ?? closing.cash_difference ?? 0)
          : totalCounted - totalExpected;

        return {
          date,
          closing,
          expenses: dayExpenses,
          totalCounted,
          totalExpenses,
          totalExpected,
          expectedCash,
          expectedOnline,
          diff,
          hasClosing: Boolean(closing),
        };
      })
      .filter((rec) => {
        if (!q) return true;
        const dateMatch = rec.date.includes(q);
        const notesMatch = (rec.closing?.notes || "").toLowerCase().includes(q);
        return dateMatch || notesMatch;
      });
  }, [closingsData, expensesData, sales, search, matchesDateFilter]);

  return (
    <div className="min-h-full bg-bg-subtle text-text-primary antialiased max-w-lg mx-auto">
      {/* 1. Sticky Header Bar */}
      <div
        ref={stickyHeaderRef}
        className="sticky top-0 z-30 bg-bg-base border-b border-border px-3.5 pt-2.5 pb-3 space-y-2.5 shadow-2xs"
      >
        {/* 4 Clean Segmented Tabs (Sales, Stock In, Changes, Money) */}
        <div className="grid grid-cols-4 border-b border-border text-[13px] sm:text-sm font-bold select-none gap-1">
          <button
            type="button"
            onClick={() => setActiveTab("sales")}
            className={`min-h-[44px] pb-2 px-1 flex items-center justify-center text-center transition-colors border-b-2 truncate cursor-pointer touch-manipulation ${
              activeTab === "sales"
                ? "border-brand text-brand"
                : "border-transparent text-text-muted hover:text-text-primary"
            }`}
          >
            {isMy ? "အရောင်း" : "Sales"}
          </button>

          <button
            type="button"
            onClick={() => setActiveTab("stockIn")}
            className={`min-h-[44px] pb-2 px-1 flex items-center justify-center text-center transition-colors border-b-2 truncate cursor-pointer touch-manipulation ${
              activeTab === "stockIn"
                ? "border-brand text-brand"
                : "border-transparent text-text-muted hover:text-text-primary"
            }`}
          >
            {isMy ? "အဝယ်" : "Stock In"}
          </button>

          <button
            type="button"
            onClick={() => setActiveTab("changes")}
            className={`min-h-[44px] pb-2 px-1 flex items-center justify-center text-center transition-colors border-b-2 truncate cursor-pointer touch-manipulation ${
              activeTab === "changes"
                ? "border-brand text-brand"
                : "border-transparent text-text-muted hover:text-text-primary"
            }`}
          >
            {isMy ? "အပြောင်းအလဲ" : "Changes"}
          </button>

          <button
            type="button"
            onClick={() => setActiveTab("money")}
            className={`min-h-[44px] pb-2 px-1 flex items-center justify-center text-center transition-colors border-b-2 truncate cursor-pointer touch-manipulation ${
              activeTab === "money"
                ? "border-brand text-brand"
                : "border-transparent text-text-muted hover:text-text-primary"
            }`}
          >
            {isMy ? "ငွေစာရင်း" : "Money"}
          </button>
        </div>

        <GroceryVoidedOrders branchId={branchId} session={session} />

        {/* 2. Date Filter Buttons (All, Today, Single Date, Date Range) */}
        <div className="flex items-center gap-2 overflow-x-auto py-0.5 no-scrollbar text-xs">
          {/* All */}
          <button
            type="button"
            onClick={() => {
              setDateFilterMode("all");
              setIsRangeOpen(false);
            }}
            className={`h-10 px-3.5 rounded-xl text-xs font-semibold inline-flex items-center justify-center shrink-0 transition-colors select-none border cursor-pointer touch-manipulation ${
              dateFilterMode === "all"
                ? "bg-brand text-white border-brand shadow-2xs font-bold"
                : "bg-bg-subtle text-text-secondary border-border hover:text-text-primary"
            }`}
          >
            {isMy ? "အားလုံး" : "All"}
          </button>

          {/* Today */}
          <button
            type="button"
            onClick={() => {
              setDateFilterMode("today");
              setIsRangeOpen(false);
            }}
            className={`h-10 px-3.5 rounded-xl text-xs font-semibold inline-flex items-center justify-center shrink-0 transition-colors select-none border cursor-pointer touch-manipulation ${
              dateFilterMode === "today"
                ? "bg-brand text-white border-brand shadow-2xs font-bold"
                : "bg-bg-subtle text-text-secondary border-border hover:text-text-primary"
            }`}
          >
            {isMy ? "ယနေ့" : "Today"}
          </button>

          {/* Single Date */}
          <label
            className={`relative inline-flex items-center justify-center gap-1.5 h-10 px-3.5 rounded-xl text-xs font-semibold shrink-0 cursor-pointer transition-colors select-none border touch-manipulation ${
              dateFilterMode === "single"
                ? "bg-brand text-white border-brand shadow-2xs font-bold"
                : "bg-bg-subtle text-text-secondary border-border hover:text-text-primary"
            }`}
          >
            <CalendarIcon className="w-4 h-4 shrink-0 opacity-80" />
            <span className="font-mono tabular-nums whitespace-nowrap">
              {dateFilterMode === "single" ? singleDate : isMy ? "ရက်စွဲရွေးရန်" : "Single Date"}
            </span>
            <input
              type="date"
              value={singleDate}
              onChange={(e) => {
                if (e.target.value) {
                  setSingleDate(e.target.value);
                  setDateFilterMode("single");
                  setIsRangeOpen(false);
                }
              }}
              style={{
                position: "absolute",
                inset: 0,
                width: "100%",
                height: "100%",
                opacity: 0,
                cursor: "pointer",
                margin: 0,
                padding: 0,
                border: "none",
              }}
              aria-label={isMy ? "ရက်စွဲရွေးရန်" : "Select Single Date"}
            />
          </label>

          {/* Date Range Toggle */}
          <button
            type="button"
            onClick={() => setIsRangeOpen((prev) => !prev)}
            className={`inline-flex items-center justify-center gap-1.5 h-10 px-3.5 rounded-xl text-xs font-semibold shrink-0 transition-colors select-none border cursor-pointer touch-manipulation ${
              dateFilterMode === "range"
                ? "bg-brand text-white border-brand shadow-2xs font-bold"
                : "bg-bg-subtle text-text-secondary border-border hover:text-text-primary"
            }`}
          >
            <span className="font-mono tabular-nums whitespace-nowrap">
              {dateFilterMode === "range"
                ? `${rangeStart.slice(5)} ~ ${rangeEnd.slice(5)}`
                : isMy
                ? "ရက်စွဲအပိုင်းအခြား"
                : "Date Range"}
            </span>
            <ChevronDownIcon className={`w-3.5 h-3.5 transition-transform duration-200 ${isRangeOpen ? "rotate-180" : ""}`} />
          </button>
        </div>

        {activeTab === "sales" && (
          <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pt-0.5">
            {salesPaymentMethods.map((pm) => (
              <button
                key={pm}
                type="button"
                onClick={() => setSalesPaymentFilter(pm)}
                className={`min-h-[36px] px-3 rounded-full text-xs font-semibold whitespace-nowrap transition-colors border cursor-pointer touch-manipulation ${
                  salesPaymentFilter === pm
                    ? "bg-brand text-white border-brand shadow-2xs font-bold"
                    : "bg-bg-subtle text-text-muted border-border hover:text-text-primary"
                }`}
              >
                {pm === "ALL" ? (isMy ? "ငွေပေးချေမှု အားလုံး" : "All Methods") : pm}
              </button>
            ))}
          </div>
        )}

        {/* Date Range Modal Dropdown */}
        {isRangeOpen && (
          <div className="p-3.5 rounded-2xl bg-bg-base border border-border shadow-md space-y-3 text-sm animate-scale-in">
            <div className="flex items-center justify-between font-bold text-text-secondary">
              <span className="text-xs uppercase tracking-wider">{isMy ? "ရက်စွဲအပိုင်းအခြား သတ်မှတ်ရန်" : "Custom Date Range"}</span>
              <button
                type="button"
                aria-label="Close date range"
                onClick={() => setIsRangeOpen(false)}
                className="min-w-[40px] min-h-[40px] -mr-1.5 rounded-full text-text-muted hover:text-text-primary hover:bg-bg-subtle flex items-center justify-center transition-colors cursor-pointer touch-manipulation"
              >
                <XIcon className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 font-mono">
              <div>
                <span className="text-xs text-text-muted block mb-1.5 font-sans font-semibold">
                  {isMy ? "စတင်သည့်ရက်:" : "From:"}
                </span>
                <input
                  type="date"
                  value={rangeStart}
                  onChange={(e) => setRangeStart(e.target.value)}
                  className="w-full h-11 bg-bg-subtle border border-border rounded-xl px-3 text-sm text-text-primary font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-brand/20 focus:border-brand"
                />
              </div>
              <div>
                <span className="text-xs text-text-muted block mb-1.5 font-sans font-semibold">
                  {isMy ? "ပြီးဆုံးသည့်ရက်:" : "To:"}
                </span>
                <input
                  type="date"
                  value={rangeEnd}
                  onChange={(e) => setRangeEnd(e.target.value)}
                  className="w-full h-11 bg-bg-subtle border border-border rounded-xl px-3 text-sm text-text-primary font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-brand/20 focus:border-brand"
                />
              </div>
            </div>
            <MobileButton
              variant="primary"
              size="lg"
              fullWidth
              className="min-h-[44px]"
              onClick={() => {
                if (rangeStart && rangeEnd && rangeStart > rangeEnd) {
                  showToast("error", isMy ? "စတင်ရက်သည် ပြီးဆုံးရက်ထက် မကျော်ရပါ" : "Start date cannot be after end date");
                  return;
                }
                setDateFilterMode("range");
                setIsRangeOpen(false);
              }}
            >
              {isMy ? "အပိုင်းအခြား အတည်ပြုမည်" : "Apply Range"}
            </MobileButton>
          </div>
        )}

        {/* 3. Search Bar (44px) */}
        <div className="relative flex items-center">
          <SearchIcon className="w-4 h-4 absolute left-3.5 text-text-muted pointer-events-none" />
          <input
            autoComplete="off"
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={
              activeTab === "sales"
                ? isMy
                  ? "ဘောင်ချာအမှတ် / ဝယ်သူဖြင့် ရှာရန်..."
                  : "Search sale # or customer..."
                : activeTab === "stockIn"
                ? isMy
                  ? "အဝယ်အမှတ် / ပေးသွင်းသူဖြင့် ရှာရန်..."
                  : "Search purchase # or supplier..."
                : activeTab === "changes"
                ? isMy
                  ? "ပစ္စည်းအမည်ဖြင့် ရှာရန်..."
                  : "Search product name..."
                : isMy
                ? "ရက်စွဲဖြင့် ရှာရန်..."
                : "Search closing date..."
            }
            className="w-full h-11 min-h-[44px] bg-bg-subtle border border-border rounded-xl pl-10 pr-11 text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-brand/20 focus:border-brand focus:bg-bg-base text-text-primary placeholder:text-text-muted transition-colors duration-200"
          />
          {search && (
            <button
              type="button"
              aria-label={isMy ? "ရှာဖွေမှု ရှင်းမည်" : "Clear search"}
              onClick={() => setSearch("")}
              className="absolute right-0.5 min-w-[44px] min-h-[44px] flex items-center justify-center text-text-muted hover:text-text-primary active:scale-90 transition-transform touch-manipulation cursor-pointer"
            >
              <XIcon className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* ================= GROUPED LIST CONTAINER ================= */}
      <div className="pb-36 overscroll-y-contain divide-y divide-border/60">
        {/* TAB 1: SALES */}
        {activeTab === "sales" && (
          <div>
            {salesByDate.length === 0 ? (
              <div className="p-14 text-center text-sm text-text-muted font-medium">
                {isMy ? "အရောင်းမှတ်တမ်း မရှိပါ" : "No sales history found"}
              </div>
            ) : (
              salesByDate.map((group) => (
                <div key={group.day} className="divide-y divide-border/60 bg-bg-base">
                  {/* Sticky Date Subheader */}
                  <div
                    style={{ top: stickyHeaderHeight }}
                    className="sticky z-10 bg-bg-subtle/95 backdrop-blur-md border-y border-border/80 px-4 py-2.5 flex items-center justify-between flex-wrap gap-2 text-xs font-bold shadow-2xs"
                  >
                    <span className="font-sans text-text-primary font-bold">
                      {formatDateGroupTitle(group.day, isMy)}
                    </span>
                    <span className="font-mono tabular-nums text-brand bg-brand/10 border border-brand/20 px-2 py-0.5 rounded-full text-xs font-bold">
                      {group.total.toLocaleString()} MMK ({group.count})
                    </span>
                  </div>

                  {/* Grouped Sales Order Rows */}
                  {group.items.map((ord) => {
                    const hasDebt = ord.totalDebt > 0;
                    const itemCountLabel =
                      ord.items.length > 1
                        ? isMy
                          ? `${ord.items.length} မျိုး`
                          : `${ord.items.length} products`
                        : ord.items[0]?.product_name || "";

                    return (
                      <div
                        key={ord.orderKey}
                        onClick={() => setSelectedSale(ord)}
                        className="px-4 py-3.5 flex items-center justify-between gap-3 hover:bg-bg-subtle/60 active:bg-bg-subtle cursor-pointer transition-colors touch-manipulation"
                      >
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex items-center flex-wrap gap-2">
                            <span className="font-mono tabular-nums font-bold text-sm text-text-primary">
                              {ord.saleNo}
                            </span>
                            {ord.time && (
                              <span className="text-xs text-text-muted font-mono tabular-nums">{ord.time}</span>
                            )}
                          </div>
                          <div className="text-xs text-text-secondary line-clamp-2 leading-relaxed">
                            <span>{ord.customer}</span>
                            {itemCountLabel && (
                              <>
                                <span className="mx-1.5 text-text-muted">·</span>
                                <span>{itemCountLabel}</span>
                              </>
                            )}
                          </div>
                        </div>

                        <div className="text-right shrink-0 font-mono tabular-nums space-y-1">
                          <span className="font-bold text-sm text-text-primary block">
                            {ord.totalPaid.toLocaleString()} MMK
                          </span>
                          {hasDebt ? (
                            <span className="inline-flex px-2 py-0.5 rounded-md text-[11px] bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/20 font-bold">
                              {isMy ? `ကျန်: ${ord.totalDebt.toLocaleString()}` : `Owes ${ord.totalDebt.toLocaleString()}`}
                            </span>
                          ) : (
                            <span className="inline-flex px-2 py-0.5 rounded-md text-[11px] bg-brand/10 text-brand border border-brand/20 font-bold font-sans">
                              {ord.paymentMethod}
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ))
            )}
          </div>
        )}

        {/* TAB 2: STOCK IN */}
        {activeTab === "stockIn" && (
          <div>
            {purchasesByDate.length === 0 ? (
              <div className="p-14 text-center text-sm text-text-muted font-medium">
                {isMy ? "အဝယ်မှတ်တမ်း မရှိပါ" : "No stock in history found"}
              </div>
            ) : (
              purchasesByDate.map((group) => (
                <div key={group.day} className="divide-y divide-border/60 bg-bg-base">
                  {/* Sticky Date Subheader */}
                  <div
                    style={{ top: stickyHeaderHeight }}
                    className="sticky z-10 bg-bg-subtle/95 backdrop-blur-md border-y border-border/80 px-4 py-2.5 flex items-center justify-between flex-wrap gap-2 text-xs font-bold shadow-2xs"
                  >
                    <span className="font-sans text-text-primary font-bold">
                      {formatDateGroupTitle(group.day, isMy)}
                    </span>
                    <span className="font-mono tabular-nums text-brand bg-brand/10 border border-brand/20 px-2 py-0.5 rounded-full text-xs font-bold">
                      {group.total.toLocaleString()} MMK ({group.count})
                    </span>
                  </div>

                  {/* Grouped Stock In Order Rows */}
                  {group.items.map((ord) => {
                    const summaryLabel =
                      ord.items.length > 1
                        ? isMy
                          ? `ကုန်ပစ္စည်း ${ord.items.length} မျိုး`
                          : `${ord.items.length} products`
                        : (() => {
                            const p = ord.items[0];
                            const parts: string[] = [];
                            if (p?.boxes_qty > 0) parts.push(`${p.boxes_qty} ${isMy ? "ဖာ" : "boxes"}`);
                            if (p?.pieces_qty > 0) parts.push(`${p.pieces_qty} ${isMy ? "ခု" : "pcs"}`);
                            return parts.join(" ") || p?.product_name || "";
                          })();

                    return (
                      <div
                        key={ord.orderKey}
                        onClick={() => setSelectedPurchase(ord)}
                        className="px-4 py-3.5 flex items-center justify-between gap-3 hover:bg-bg-subtle/60 active:bg-bg-subtle cursor-pointer transition-colors touch-manipulation"
                      >
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex items-center flex-wrap gap-2">
                            <span className="font-mono tabular-nums font-bold text-sm text-text-primary">
                              {ord.purchaseNo}
                            </span>
                            {ord.time && (
                              <span className="text-xs text-text-muted font-mono tabular-nums">{ord.time}</span>
                            )}
                          </div>
                          <div className="text-xs text-text-secondary line-clamp-2 leading-relaxed">
                            <span>{ord.supplier}</span>
                          </div>
                        </div>

                        <div className="text-right shrink-0 font-mono tabular-nums space-y-1">
                          <span className="font-bold text-sm text-text-primary block">
                            {ord.grandTotal.toLocaleString()} MMK
                          </span>
                          <span className="text-xs text-text-muted block font-sans">
                            {summaryLabel}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ))
            )}
          </div>
        )}

        {/* TAB 3: CHANGES (MOVEMENTS) */}
        {activeTab === "changes" && (
          <div>
            {movementsByDate.length === 0 ? (
              <div className="p-14 text-center text-sm text-text-muted font-medium">
                {isMy ? "အပြောင်းအလဲမှတ်တမ်း မရှိပါ" : "No stock change history found"}
              </div>
            ) : (
              movementsByDate.map((group) => (
                <div key={group.day} className="divide-y divide-border/60 bg-bg-base">
                  {/* Sticky Date Subheader */}
                  <div
                    style={{ top: stickyHeaderHeight }}
                    className="sticky z-10 bg-bg-subtle/95 backdrop-blur-md border-y border-border/80 px-4 py-2.5 flex items-center justify-between flex-wrap gap-2 text-xs font-bold shadow-2xs"
                  >
                    <span className="font-sans text-text-primary font-bold">
                      {formatDateGroupTitle(group.day, isMy)}
                    </span>
                    <span className="font-mono tabular-nums text-brand bg-brand/10 border border-brand/20 px-2 py-0.5 rounded-full text-xs font-bold">
                      {group.count} {isMy ? "ခု" : "changes"}
                    </span>
                  </div>

                  {/* Movement Rows */}
                  {group.items.map((m) => {
                    const time = m.created_at ? m.created_at.slice(11, 16) : "";

                    return (
                      <div
                        key={m.id}
                        onClick={() => setSelectedMovement(m)}
                        className="px-4 py-3.5 flex items-center justify-between gap-3 hover:bg-bg-subtle/60 active:bg-bg-subtle cursor-pointer transition-colors touch-manipulation"
                      >
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex items-center gap-2">
                            <span className="font-bold text-sm text-text-primary line-clamp-2 leading-snug">
                              {m.product_name}
                            </span>
                          </div>
                          <div className="text-xs text-text-muted font-mono tabular-nums">
                            {time && <span>{time} · </span>}
                            <span>{formatMovementRefType(m.ref_type)}</span>
                          </div>
                        </div>

                        <div className="text-right shrink-0 font-mono tabular-nums space-y-1">
                          <span
                            className={`inline-flex px-2 py-0.5 rounded-md font-bold text-xs border ${
                              m.isPlus
                                ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/20"
                                : "bg-rose-500/10 text-rose-600 dark:text-rose-400 border-rose-500/20"
                            }`}
                          >
                            {m.changeDisplay}
                          </span>
                          <span className="text-xs text-text-muted block font-sans">
                            {isMy ? "လက်ကျန်: " : "Stock: "}{m.stockAfter}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ))
            )}
            {movements.length > movementsLimit && (
              <div className="p-4 flex justify-center">
                <MobileButton
                  variant="secondary"
                  size="md"
                  className="min-h-[44px]"
                  onClick={() => setMovementsLimit((prev) => prev + 30)}
                >
                  {isMy ? "နောက်ထပ် ၃၀ ကြည့်မည်" : `Show More (${movements.length - movementsLimit} left)`}
                </MobileButton>
              </div>
            )}
          </div>
        )}

        {/* TAB 4: MONEY (CLOSINGS & SETTLEMENT) */}
        {activeTab === "money" && (
          <div className="divide-y divide-border/60 bg-bg-base">
            {loadingRecords && moneyByDate.length === 0 ? (
              <div className="p-14 text-center text-sm text-text-muted font-medium">
                {isMy ? "မှတ်တမ်းများ ရယူနေပါသည်..." : "Loading history..."}
              </div>
            ) : moneyByDate.length === 0 ? (
              <div className="p-14 text-center text-sm text-text-muted font-medium">
                {isMy ? "ငွေစာရင်းမှတ်တမ်း မရှိပါ" : "No money history found"}
              </div>
            ) : (
              moneyByDate.map((rec) => {
                const diff = rec.diff;
                const isPending = !rec.hasClosing;
                const time = rec.closing?.created_at ? rec.closing.created_at.slice(11, 16) : "";
                const statusTone = getMoneyDiffTone(diff, isPending);
                const statusColor = getToneTextClass(statusTone);
                const statusLabel = formatMoneyDiffStatus(diff, isPending, isMy);

                return (
                  <div
                    key={rec.date}
                    onClick={() => setSelectedDaily(rec)}
                    className="px-4 py-4 space-y-2 hover:bg-bg-subtle/60 active:bg-bg-subtle cursor-pointer transition-colors touch-manipulation"
                  >
                    {/* Row 1: Date on Left, Settlement Verdict on Right */}
                    <div className="flex items-center justify-between flex-wrap gap-2">
                      <span className="font-mono tabular-nums font-bold text-sm text-text-primary">
                        {rec.date}
                      </span>
                      <span className={`font-mono tabular-nums font-bold text-xs px-2.5 py-0.5 rounded-full bg-bg-subtle border border-border ${statusColor}`}>
                        {statusLabel}
                      </span>
                    </div>

                    {/* Row 2: Counted on Left, Expected on Right */}
                    <div className="flex items-center justify-between flex-wrap gap-x-3 gap-y-1 text-xs font-mono tabular-nums">
                      <span className="text-text-primary">
                        <span className="text-text-muted text-xs font-sans mr-1">
                          {isMy ? "ရေတွက်: " : "Counted: "}
                        </span>
                        <strong className="font-bold">
                          {rec.totalCounted.toLocaleString()} MMK
                        </strong>
                      </span>

                      <span className="text-text-secondary">
                        <span className="text-text-muted text-xs font-sans mr-1">
                          {isMy ? "မျှော်မှန်း: " : "Expected: "}
                        </span>
                        <span>
                          {rec.totalExpected.toLocaleString()} MMK
                        </span>
                      </span>
                    </div>

                    {/* Row 3: Daily Store Expenses on Left, Time/Status on Right */}
                    <div className="flex items-center justify-between flex-wrap gap-x-3 gap-y-1 text-xs font-mono tabular-nums text-text-muted pt-0.5">
                      <span>
                        <span className="font-sans mr-1">
                          {isMy ? "ဆိုင်အသုံးစရိတ်: " : "Expenses: "}
                        </span>
                        <span className="text-text-secondary font-semibold">
                          {rec.totalExpenses > 0
                            ? `${rec.totalExpenses.toLocaleString()} MMK`
                            : "0 MMK"}
                        </span>
                      </span>

                      <span>
                        {time
                          ? time
                          : rec.hasClosing
                          ? ""
                          : isMy
                          ? "မရေတွက်ရသေးပါ"
                          : "Pending"}
                      </span>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>

      {/* ================= DETAIL BOTTOM SHEETS ================= */}

      {/* 1. Sale Detail Bottom Sheet */}
      {selectedSale && (
        <div
          className="fixed inset-0 bg-black/60 backdrop-blur-xs z-50 flex items-end justify-center animate-fade-in"
          onClick={() => setSelectedSale(null)}
        >
          <div
            className="w-full max-w-lg bg-bg-base rounded-t-3xl shadow-2xl animate-slide-up border-t border-border max-h-[88vh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Drag Handle */}
            <div className="pt-2.5 pb-1 flex justify-center shrink-0">
              <div className="w-10 h-1 bg-border-strong/70 rounded-full" />
            </div>

            {/* Header */}
            <div className="px-4 pb-3 pt-1 flex items-center justify-between border-b border-border shrink-0">
              <div className="space-y-0.5">
                <h3 className="text-sm font-bold text-text-primary">
                  {isMy ? "အရောင်းအသေးစိတ်" : "Sale Details"}
                </h3>
                <div className="font-mono tabular-nums text-xs text-text-muted">
                  <span>{isMy ? "ဘောင်ချာအမှတ်: " : "Sale No: "}</span>
                  <strong className="text-text-primary">{selectedSale.saleNo}</strong>
                </div>
              </div>

              <button
                type="button"
                aria-label="Close"
                onClick={() => setSelectedSale(null)}
                className="min-w-[44px] min-h-[44px] -mr-1.5 rounded-full text-text-muted hover:text-text-primary hover:bg-bg-subtle flex items-center justify-center transition-colors cursor-pointer touch-manipulation"
              >
                <XIcon className="w-5 h-5" />
              </button>
            </div>

            {/* Scrollable Body */}
            <div className="p-4 overflow-y-auto overscroll-y-contain space-y-3.5 flex-1">
              {/* Meta Rows */}
              <div className="divide-y divide-border/60 text-xs">
                <div className="flex justify-between py-1.5">
                  <span className="text-text-muted">{isMy ? "ရက်စွဲနှင့် အချိန်" : "Date & Time"}</span>
                  <span className="font-mono tabular-nums text-text-primary font-bold">
                    {selectedSale.date} {selectedSale.time}
                  </span>
                </div>
                <div className="flex justify-between py-1.5">
                  <span className="text-text-muted">{isMy ? "ဝယ်သူအမည်" : "Customer"}</span>
                  <span className="text-text-primary font-bold">{selectedSale.customer}</span>
                </div>
                <div className="flex justify-between py-1.5">
                  <span className="text-text-muted">{isMy ? "ငွေပေးချေမှု နည်းလမ်း" : "Payment Method"}</span>
                  <span className="font-mono text-text-primary font-bold">
                    {selectedSale.paymentMethod}
                  </span>
                </div>
              </div>

              {/* Multi-Product Items Breakdown */}
              <div className="pt-1.5 border-t border-border">
                <span className="text-[11px] font-bold text-text-muted uppercase tracking-wider block pb-1 border-b border-border/60">
                  {isMy
                    ? `ဝယ်ယူသော ပစ္စည်းများ (${selectedSale.items.length})`
                    : `Order Items (${selectedSale.items.length})`}
                </span>
                <div className="divide-y divide-border/60 text-xs">
                  {selectedSale.items.map((it: any, idx: number) => {
                    const lineTotal = Number(
                      it.total_amount || it.line_total || it.total_price || it.paid_amount || 0
                    );
                    return (
                      <div key={it.id || idx} className="flex items-center justify-between py-2 gap-2">
                        <div className="min-w-0">
                          <span className="font-semibold text-text-primary block truncate">
                            {it.product_name}
                          </span>
                          <span className="text-[11px] text-text-muted font-mono tabular-nums">
                            {it.boxes_sold > 0 && `${it.boxes_sold} ${isMy ? "ဖာ" : "Box"} `}
                            {it.pieces_sold > 0 && `${it.pieces_sold} ${isMy ? "ခု" : "Pcs"}`}
                          </span>
                        </div>
                        <span className="font-mono tabular-nums font-bold text-xs text-text-primary shrink-0">
                          {lineTotal.toLocaleString()} MMK
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Attached Images */}
              {selectedSale.images && selectedSale.images.length > 0 && (
                <div className="pt-2 border-t border-border space-y-1.5">
                  <span className="text-[11px] font-bold text-text-muted uppercase tracking-wider block">
                    {isMy ? "ငွေလွှဲပြေစာ ဓာတ်ပုံ" : "Payment Slip"}
                  </span>
                  <div className="flex items-center gap-2 overflow-x-auto py-1">
                    {selectedSale.images.map((imgUrl: string, idx: number) => (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => setPreviewPhotoUrl(imgUrl)}
                        className="w-16 h-16 rounded-xl border border-border overflow-hidden bg-bg-subtle shrink-0 cursor-pointer"
                      >
                        <img
                          src={resolveGroceryImageUrl(imgUrl)}
                          alt="Slip"
                          className="w-full h-full object-cover"
                        />
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Financial Rows */}
              <div className="pt-2 border-t border-border divide-y divide-border/60 font-mono tabular-nums text-xs">
                {selectedSale.totalDiscount > 0 && (
                  <div className="flex justify-between py-1.5 text-text-secondary">
                    <span>{isMy ? "လျှော့စျေး:" : "Discount:"}</span>
                    <span className="text-text-primary font-semibold text-xs">
                      -{selectedSale.totalDiscount.toLocaleString()} MMK
                    </span>
                  </div>
                )}
                <div className="flex justify-between py-1.5 text-text-secondary">
                  <span>{isMy ? "ကျသင့်ငွေ စုစုပေါင်း:" : "Total Amount:"}</span>
                  <strong className="text-text-primary text-xs">
                    {selectedSale.totalAmount.toLocaleString()} MMK
                  </strong>
                </div>
                <div className="flex justify-between py-1.5 text-text-secondary">
                  <span>{isMy ? "လက်ခံရရှိငွေ:" : "Paid Amount:"}</span>
                  <strong className="text-brand text-xs font-bold">
                    {selectedSale.totalPaid.toLocaleString()} MMK
                  </strong>
                </div>
                {selectedSale.totalDebt > 0 && (
                  <div className="flex justify-between py-1.5 text-rose-600 dark:text-rose-400 font-bold">
                    <span>{isMy ? "ကျန်ရှိငွေ (ကြွေးကျန်):" : "Customer Debt:"}</span>
                    <span className="text-xs">
                      {selectedSale.totalDebt.toLocaleString()} MMK
                    </span>
                  </div>
                )}
              </div>
            </div>

            {/* Sticky Action Footer */}
            <div
              className="px-4 pt-3 bg-bg-base border-t border-border shrink-0 space-y-2"
              style={{ paddingBottom: "max(16px, env(safe-area-inset-bottom))" }}
            >
              <MobileButton
                variant="secondary"
                size="lg"
                fullWidth
                className="min-h-[48px]"
                onClick={() => {
                  const receiptData: ReceiptShareData = {
                    branchName: branchName || "Demo Grocery",
                    saleNo: selectedSale.saleNo,
                    orderDate: selectedSale.date || "",
                    orderTime: selectedSale.time || "",
                    customer: selectedSale.customer || "Walk-in",
                    paymentMethod: selectedSale.paymentMethod || "Cash",
                    items: (selectedSale.items || []).map((it: any) => ({
                      name: it.product_name || "Item",
                      boxes: Number(it.boxes_sold || 0),
                      pieces: Number(it.pieces_sold || 0),
                      total: Number(it.total_amount || 0) + Number(it.discount_amount || 0),
                    })),
                    subtotal: Number(selectedSale.totalAmount || 0) + Number(selectedSale.totalDiscount || 0),
                    discount: Number(selectedSale.totalDiscount || 0),
                    total: Number(selectedSale.totalAmount || 0),
                    cashReceived: Number(selectedSale.totalPaid || 0),
                    debt: Number(selectedSale.totalDebt || 0),
                  };
                  setShareReceiptData(receiptData);
                }}
              >
                {isMy ? "ပြေစာ ပေးပို့မည်" : "Send Receipt"}
              </MobileButton>
              {onEditSale && (
                <MobileButton
                  variant="primary"
                  size="lg"
                  fullWidth
                  className="min-h-[48px]"
                  icon={<EditIcon className="w-4 h-4" />}
                  disabled={loadingSaleEdit}
                  onClick={async () => {
                    if (!selectedSale.hasRealOrderNo) {
                      showToast("error", "This older sale record has no order number and cannot be edited safely.");
                      return;
                    }
                    setLoadingSaleEdit(true);
                    try {
                      const items = await fetchCompleteSaleOrder<any>(session, branchId, selectedSale.saleNo, selectedSale.items?.[0]?.order_id);
                      mobileNav?.releaseEntryForNavigation("hist-sale");
                      onEditSale({
                        ...selectedSale,
                        items,
                        totalAmount: items.reduce((sum: number, item: any) => sum + Number(item.total_amount || 0), 0),
                        totalPaid: items.reduce((sum: number, item: any) => sum + Number(item.paid_amount || 0), 0),
                        totalDebt: items.reduce((sum: number, item: any) => sum + Number(item.debt_amount || 0), 0),
                        totalDiscount: items.reduce((sum: number, item: any) => sum + Number(item.discount_amount || 0), 0),
                        images: collectOrderImages(items, "sale_image_url", "sale_image_urls"),
                      });
                      setSelectedSale(null);
                    } catch (error) {
                      showToast("error", error instanceof Error ? error.message : "Could not load sale order.");
                    } finally {
                      setLoadingSaleEdit(false);
                    }
                  }}
                >
                  {loadingSaleEdit ? "Loading order..." : isMy ? "အရောင်းစာရင်း ပြင်ဆင်မည်" : "Edit Sale Order"}
                </MobileButton>
              )}
              <MobileButton
                variant="destructive"
                size="lg"
                fullWidth
                className="min-h-[48px]"
                icon={<TrashIcon className="w-4 h-4" />}
                disabled={deletingOrder}
                onClick={() => handleDeleteSaleOrder(selectedSale)}
              >
                {deletingOrder
                  ? (isMy ? "ဖျက်နေသည်..." : "Deleting...")
                  : (isMy ? "အရောင်းစာရင်း ဖျက်မည်" : "Delete Sale Order")}
              </MobileButton>
            </div>
          </div>
        </div>
      )}

      {/* 2. Stock In Detail Bottom Sheet */}
      {selectedPurchase && (
        <div
          className="fixed inset-0 bg-black/60 backdrop-blur-xs z-50 flex items-end justify-center animate-fade-in"
          onClick={() => setSelectedPurchase(null)}
        >
          <div
            className="w-full max-w-lg bg-bg-base rounded-t-3xl shadow-2xl animate-slide-up border-t border-border max-h-[88vh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Drag Handle */}
            <div className="pt-2.5 pb-1 flex justify-center shrink-0">
              <div className="w-10 h-1 bg-border-strong/70 rounded-full" />
            </div>

            {/* Header */}
            <div className="px-4 pb-3 pt-1 flex items-center justify-between border-b border-border shrink-0">
              <div className="space-y-0.5">
                <h3 className="text-sm font-bold text-text-primary">
                  {isMy ? "အဝယ်အသေးစိတ်" : "Stock In Details"}
                </h3>
                <div className="font-mono tabular-nums text-xs text-text-muted">
                  <span>{isMy ? "အဝယ်ဘောင်ချာအမှတ်: " : "Purchase No: "}</span>
                  <strong className="text-text-primary">{selectedPurchase.purchaseNo}</strong>
                </div>
              </div>

              <button
                type="button"
                aria-label="Close"
                onClick={() => setSelectedPurchase(null)}
                className="min-w-[44px] min-h-[44px] -mr-1.5 rounded-full text-text-muted hover:text-text-primary hover:bg-bg-subtle flex items-center justify-center transition-colors cursor-pointer touch-manipulation"
              >
                <XIcon className="w-5 h-5" />
              </button>
            </div>

            {/* Scrollable Body */}
            <div className="p-4 overflow-y-auto overscroll-y-contain space-y-3.5 flex-1">
              {/* Meta Rows */}
              <div className="divide-y divide-border/60 text-xs">
                <div className="flex justify-between py-1.5">
                  <span className="text-text-muted">{isMy ? "အဝယ်ရက်စွဲ" : "Purchase Date"}</span>
                  <span className="font-mono tabular-nums text-text-primary font-bold">
                    {selectedPurchase.date} {selectedPurchase.time}
                  </span>
                </div>
                <div className="flex justify-between py-1.5">
                  <span className="text-text-muted">{isMy ? "ပေးသွင်းသူ" : "Supplier"}</span>
                  <span className="text-text-primary font-bold">{selectedPurchase.supplier}</span>
                </div>
              </div>

              {/* Multi-Product Items Breakdown */}
              <div className="pt-1.5 border-t border-border">
                <span className="text-[11px] font-bold text-text-muted uppercase tracking-wider block pb-1 border-b border-border/60">
                  {isMy
                    ? `ဝယ်ယူထားသော ကုန်ပစ္စည်းများ (${selectedPurchase.items.length})`
                    : `Stocked Products (${selectedPurchase.items.length})`}
                </span>
                <div className="divide-y divide-border/60 text-xs">
                  {selectedPurchase.items.map((it: any, idx: number) => (
                    <div key={it.id || idx} className="py-2 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-text-primary truncate">
                          {it.product_name}
                        </span>
                        <span className="font-mono tabular-nums font-bold text-xs text-text-primary shrink-0">
                          {Number(it.itemGoods || 0).toLocaleString()} MMK
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-text-muted">
                        <span>
                          {it.boxes_qty > 0 && `${it.boxes_qty} ${isMy ? "ဖာ" : "boxes"} `}
                          {it.pieces_qty > 0 && `${it.pieces_qty} ${isMy ? "ခု" : "pcs"}`}
                        </span>
                        {it.expire_date && (
                          <span>
                            {isMy ? "သက်တမ်းကုန်" : "EXP"}: {it.expire_date}
                          </span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Attached Invoice / Receipt Photos */}
              {selectedPurchase.images && selectedPurchase.images.length > 0 && (
                <div className="pt-2 border-t border-border space-y-1.5">
                  <span className="text-[11px] font-bold text-text-muted uppercase tracking-wider block">
                    {isMy ? "ဘောင်ချာ / ပြေစာ ဓာတ်ပုံ" : "Invoice / Receipt Photos"}
                  </span>
                  <div className="flex items-center gap-2 overflow-x-auto py-1">
                    {selectedPurchase.images.map((imgUrl: string, idx: number) => (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => setPreviewPhotoUrl(imgUrl)}
                        className="w-16 h-16 rounded-xl border border-border overflow-hidden bg-bg-subtle shrink-0 cursor-pointer"
                      >
                        <img
                          src={resolveGroceryImageUrl(imgUrl)}
                          alt="Invoice"
                          className="w-full h-full object-cover"
                        />
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Financial Rows */}
              <div className="pt-2 border-t border-border divide-y divide-border/60 font-mono tabular-nums text-xs">
                <div className="flex justify-between py-1.5 text-text-secondary">
                  <span>{isMy ? "ကုန်ပစ္စည်းတန်ဖိုး:" : "Goods Total:"}</span>
                  <span className="text-text-primary text-xs">
                    {Number(selectedPurchase.goodsTotal || 0).toLocaleString()} MMK
                  </span>
                </div>
                <div className="flex justify-between py-1.5 text-text-secondary">
                  <span>{isMy ? "သယ်ယူစရိတ်:" : "Shipping Cost:"}</span>
                  <span className="text-text-primary text-xs">
                    {Number(selectedPurchase.freightTotal || 0).toLocaleString()} MMK
                  </span>
                </div>
                <div className="flex justify-between py-1.5 text-text-primary font-bold">
                  <span>{isMy ? "စုစုပေါင်းစရိတ်:" : "Grand Total:"}</span>
                  <span className="text-brand font-bold text-xs">
                    {Number(selectedPurchase.grandTotal || 0).toLocaleString()} MMK
                  </span>
                </div>
              </div>
            </div>

            {/* Sticky Action Footer */}
            <div
              className="px-4 pt-3 bg-bg-base border-t border-border shrink-0 space-y-2"
              style={{ paddingBottom: "max(16px, env(safe-area-inset-bottom))" }}
            >
              {onEditPurchase && (
                <MobileButton
                  variant="primary"
                  size="lg"
                  fullWidth
                  className="min-h-[48px]"
                  icon={<EditIcon className="w-4 h-4" />}
                  disabled={loadingPurchaseEdit}
                  onClick={async () => {
                    if (!selectedPurchase.hasRealOrderNo) {
                      showToast("error", "This older Stock In record has no order number and cannot be edited safely.");
                      return;
                    }
                    setLoadingPurchaseEdit(true);
                    try {
                      const items = await fetchCompletePurchaseOrder<any>(session, branchId, selectedPurchase.purchaseNo, selectedPurchase.items?.[0]?.order_id);
                      mobileNav?.releaseEntryForNavigation("hist-purchase");
                      onEditPurchase({
                        ...selectedPurchase,
                        items,
                        freightTotal: items.reduce((sum: number, item: any) => sum + Number(item.freight_total || 0), 0),
                        images: collectOrderImages(items, "purchase_image_url", "purchase_image_urls"),
                      });
                      setSelectedPurchase(null);
                    } catch (error) {
                      showToast("error", error instanceof Error ? error.message : "Could not load Stock In order.");
                    } finally {
                      setLoadingPurchaseEdit(false);
                    }
                  }}
                >
                  {loadingPurchaseEdit ? "Loading order..." : isMy ? "အဝယ်စာရင်း ပြင်ဆင်မည်" : "Edit Stock In Order"}
                </MobileButton>
              )}
              <MobileButton
                variant="destructive"
                size="lg"
                fullWidth
                className="min-h-[48px]"
                icon={<TrashIcon className="w-4 h-4" />}
                disabled={deletingOrder}
                onClick={() => handleDeletePurchaseOrder(selectedPurchase)}
              >
                {deletingOrder
                  ? (isMy ? "ဖျက်နေသည်..." : "Deleting...")
                  : (isMy ? "အဝယ်စာရင်း ဖျက်မည်" : "Delete Stock In Order")}
              </MobileButton>
            </div>
          </div>
        </div>
      )}

      {/* 3. Movement Detail Bottom Sheet */}
      {selectedMovement && (
        <div
          className="fixed inset-0 bg-black/60 backdrop-blur-xs z-50 flex items-end justify-center animate-fade-in"
          onClick={() => setSelectedMovement(null)}
        >
          <div
            className="w-full max-w-lg bg-bg-base rounded-t-3xl shadow-2xl animate-slide-up border-t border-border max-h-[88vh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Drag Handle */}
            <div className="pt-2.5 pb-1 flex justify-center shrink-0">
              <div className="w-10 h-1 bg-border-strong/70 rounded-full" />
            </div>

            {/* Header */}
            <div className="px-4 pb-3 pt-1 flex items-center justify-between border-b border-border shrink-0">
              <h3 className="text-sm font-bold text-text-primary">
                {isMy ? "ပစ္စည်းအပြောင်းအလဲ အသေးစိတ်" : "Stock Movement Details"}
              </h3>

              <button
                type="button"
                aria-label="Close"
                onClick={() => setSelectedMovement(null)}
                className="min-w-[44px] min-h-[44px] -mr-1.5 rounded-full text-text-muted hover:text-text-primary hover:bg-bg-subtle flex items-center justify-center transition-colors cursor-pointer touch-manipulation"
              >
                <XIcon className="w-5 h-5" />
              </button>
            </div>

            {/* Scrollable Body */}
            <div className="p-4 overflow-y-auto overscroll-y-contain space-y-3.5 flex-1">
              {/* Meta Rows */}
              <div className="divide-y divide-border/60 text-xs">
                <div className="flex justify-between py-1.5">
                  <span className="text-text-muted">{isMy ? "ကုန်ပစ္စည်းအမည်" : "Product Name"}</span>
                  <span className="text-text-primary font-bold">{selectedMovement.product_name}</span>
                </div>
                <div className="flex justify-between py-1.5">
                  <span className="text-text-muted">{isMy ? "ရက်စွဲနှင့် အချိန်" : "Date & Time"}</span>
                  <span className="font-mono tabular-nums text-text-primary font-bold">
                    {selectedMovement.created_at
                      ? selectedMovement.created_at.slice(0, 16).replace("T", " ")
                      : ""}
                  </span>
                </div>
                <div className="flex justify-between py-1.5">
                  <span className="text-text-muted">{isMy ? "အမျိုးအစား" : "Movement Type"}</span>
                  <span className="font-mono font-bold text-text-primary">
                    {selectedMovement.ref_type}
                  </span>
                </div>
              </div>

              {/* Sectioned Stock Balance Impact */}
              <div className="pt-1.5 border-t border-border">
                <span className="text-[11px] font-bold text-text-muted uppercase tracking-wider block pb-1 border-b border-border/60">
                  {isMy ? "လက်ကျန်ပစ္စည်း ပြောင်းလဲမှု" : "Stock Balance"}
                </span>
                <div className="divide-y divide-border/60 text-xs font-mono tabular-nums">
                  <div className="flex justify-between py-1.5">
                    <span className="text-text-muted font-sans">
                      {isMy ? "မပြောင်းလဲမီ လက်ကျန်" : "Stock Before"}
                    </span>
                    <span className="text-text-primary font-bold">
                      {selectedMovement.stockBefore}
                    </span>
                  </div>
                  <div className="flex justify-between py-1.5">
                    <span className="text-text-muted font-sans">
                      {isMy ? "အပြောင်းအလဲ" : "Stock Change"}
                    </span>
                    <span className="font-bold text-brand">
                      {selectedMovement.changeDisplay}
                    </span>
                  </div>
                  <div className="flex justify-between py-1.5">
                    <span className="text-text-muted font-sans">
                      {isMy ? "ပြောင်းလဲပြီး လက်ကျန်" : "Stock After"}
                    </span>
                    <span className="text-text-primary font-bold">
                      {selectedMovement.stockAfter}
                    </span>
                  </div>
                </div>
              </div>
            </div>

            <div
              className="px-4 pt-3 bg-bg-base border-t border-border shrink-0"
              style={{ paddingBottom: "max(16px, env(safe-area-inset-bottom))" }}
            >
              <MobileButton
                variant="secondary"
                size="lg"
                fullWidth
                className="min-h-[48px]"
                onClick={() => setSelectedMovement(null)}
              >
                {isMy ? "ပိတ်မည်" : "Close"}
              </MobileButton>
            </div>
          </div>
        </div>
      )}

      {/* 4. Money Closing Detail Bottom Sheet */}
      {selectedDaily && (
        <div
          className="fixed inset-0 bg-black/60 backdrop-blur-xs z-50 flex items-end justify-center animate-fade-in"
          onClick={() => setSelectedDaily(null)}
        >
          <div
            className="w-full max-w-lg bg-bg-base rounded-t-3xl shadow-2xl animate-slide-up border-t border-border max-h-[88vh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Drag Handle */}
            <div className="pt-2.5 pb-1 flex justify-center shrink-0">
              <div className="w-10 h-1 bg-border-strong/70 rounded-full" />
            </div>

            {/* Header */}
            <div className="px-4 pb-3 pt-1 flex items-center justify-between border-b border-border shrink-0">
              <div className="space-y-0.5">
                <h3 className="text-sm font-bold text-text-primary">
                  {isMy ? "ငွေစစ်ဆေးချက် အသေးစိတ်" : "Money Check Details"}
                </h3>
                <div className="font-mono tabular-nums text-xs text-text-muted">
                  <span>{isMy ? "ရက်စွဲ: " : "Date: "}</span>
                  <strong className="text-text-primary">{selectedDaily.date}</strong>
                </div>
              </div>

              <button
                type="button"
                aria-label="Close"
                onClick={() => setSelectedDaily(null)}
                className="min-w-[44px] min-h-[44px] -mr-1.5 rounded-full text-text-muted hover:text-text-primary hover:bg-bg-subtle flex items-center justify-center transition-colors cursor-pointer touch-manipulation"
              >
                <XIcon className="w-5 h-5" />
              </button>
            </div>

            {/* Scrollable Body */}
            <div className="p-4 overflow-y-auto overscroll-y-contain space-y-3.5 flex-1">
              {(() => {
                const closing = selectedDaily.closing;
                const cashExpenses = closing
                  ? Number(closing.cash_expenses || 0)
                  : (selectedDaily.expenses || [])
                      .filter((e: any) => (e.payment_method || "Cash").toLowerCase().trim() === "cash")
                      .reduce((s: number, e: any) => s + (Number(e.amount) || 0), 0);
                const onlineExpenses = closing
                  ? Number(closing.online_expenses || 0)
                  : (selectedDaily.expenses || [])
                      .filter((e: any) => (e.payment_method || "Cash").toLowerCase().trim() !== "cash")
                      .reduce((s: number, e: any) => s + (Number(e.amount) || 0), 0);
                const onlineExpensesByMethod: Record<string, number> = {};
                (selectedDaily.expenses || [])
                  .filter((e: any) => (e.payment_method || "Cash").toLowerCase().trim() !== "cash")
                  .forEach((e: any) => {
                    const m = e.payment_method || "Other";
                    onlineExpensesByMethod[m] = (onlineExpensesByMethod[m] || 0) + (Number(e.amount) || 0);
                  });

                const recSummary = buildMoneyCheckSummary({
                  hasSavedClosing: Boolean(closing),
                  startingCash: Number(closing?.starting_cash || 0),
                  systemCashSales: Number(closing?.system_cash_sales || 0),
                  systemOnlineSales: Number(closing?.system_online_sales || 0),
                  systemOnlineByMethod: {},
                  cashExpenses,
                  onlineExpenses,
                  onlineExpensesByMethod,
                  actualCash: Number(closing?.cash_total || 0),
                  actualOnline: Number(closing?.online_total || 0),
                  actualOnlineByMethod: closing?.online_breakdown || {},
                  availableMethods: [],
                });

                return (
                  <>
                    <MoneyCheckDetails
                      summary={recSummary}
                      cashVouchers={[]}
                      isMy={isMy}
                      layout="stacked"
                      defaultSectionsOpen={true}
                    />

                    {/* Itemized Expenses Sub-List */}
                    {selectedDaily.expenses && selectedDaily.expenses.length > 0 && (
                      <div className="pt-1.5 border-t border-border">
                        <span className="text-[11px] font-bold text-text-muted uppercase tracking-wider block pb-1 border-b border-border/60">
                          {isMy
                            ? `အသုံးစရိတ် စာရင်း (${selectedDaily.expenses.length})`
                            : `Expenses (${selectedDaily.expenses.length})`}
                        </span>
                        <div className="divide-y divide-border/60 text-xs">
                          {selectedDaily.expenses.map((exp: any, idx: number) => (
                            <div key={exp.id || idx} className="flex items-center justify-between py-2 gap-2">
                              <div className="flex items-center gap-2 min-w-0">
                                {exp.image_url && (
                                  <button
                                    type="button"
                                    onClick={() => setPreviewPhotoUrl(exp.image_url)}
                                    className="w-8 h-8 rounded-lg border border-border overflow-hidden bg-bg-subtle shrink-0 cursor-pointer"
                                  >
                                    <img
                                      src={resolveGroceryImageUrl(exp.image_url)}
                                      alt="Receipt"
                                      className="w-full h-full object-cover"
                                    />
                                  </button>
                                )}
                                <div className="min-w-0">
                                  <span className="font-semibold text-text-primary block truncate">
                                    {exp.description || exp.category}
                                  </span>
                                  <span className="text-[11px] text-text-muted font-mono">
                                    {exp.payment_method}
                                  </span>
                                </div>
                              </div>
                              <span className="font-mono tabular-nums font-bold text-text-primary shrink-0">
                                {Number(exp.amount || 0).toLocaleString()} MMK
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </>
                );
              })()}

              {/* Note if any */}
              {selectedDaily.closing?.notes && (
                <div className="p-3 rounded-xl bg-bg-subtle text-xs text-text-muted italic">
                  <span className="not-italic font-semibold text-text-secondary font-sans mr-1">
                    Note:
                  </span>
                  {selectedDaily.closing.notes}
                </div>
              )}
            </div>

            {/* Sticky Action Footer */}
            <div
              className="px-4 pt-3 bg-bg-base border-t border-border shrink-0 space-y-2"
              style={{ paddingBottom: "max(16px, env(safe-area-inset-bottom))" }}
            >
              {onNavigateToClosing && (
                <MobileButton
                  variant="primary"
                  size="lg"
                  fullWidth
                  className="min-h-[48px]"
                  onClick={() => {
                    onNavigateToClosing(selectedDaily.date);
                    setSelectedDaily(null);
                  }}
                >
                  {isMy ? "ငွေစာရင်းတွင် ကြည့်ရှု / ပြင်ဆင်ရန်" : "Open in Money Flow"}
                </MobileButton>
              )}

              <MobileButton
                variant="secondary"
                size="lg"
                fullWidth
                className="min-h-[48px]"
                onClick={() => setSelectedDaily(null)}
              >
                {isMy ? "ပိတ်မည်" : "Close"}
              </MobileButton>
            </div>
          </div>
        </div>
      )}

      {/* 5. Receipt Photo Modal */}
      {previewPhotoUrl && (
        <div
          className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4 backdrop-blur-xs animate-fade-in"
          onClick={() => setPreviewPhotoUrl(null)}
        >
          <div
            className="bg-bg-base rounded-2xl p-4 max-w-sm w-full space-y-3 shadow-2xl animate-scale-in"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-border pb-2">
              <span className="text-xs font-bold text-text-primary">
                {isMy ? "ဘောက်ချာဓာတ်ပုံ" : "Receipt Photo"}
              </span>
              <button
                type="button"
                aria-label="Close"
                onClick={() => setPreviewPhotoUrl(null)}
                className="min-w-[44px] min-h-[44px] -mr-2 rounded-full text-text-muted hover:text-text-primary hover:bg-bg-subtle flex items-center justify-center transition-colors cursor-pointer touch-manipulation"
              >
                <XIcon className="w-5 h-5" />
              </button>
            </div>
            <div className="rounded-xl overflow-hidden border border-border max-h-[70vh] bg-black/5 flex items-center justify-center">
              <img
                src={resolveGroceryImageUrl(previewPhotoUrl)}
                alt="Receipt Full Preview"
                className="max-h-[65vh] w-auto object-contain"
              />
            </div>
            <MobileButton
              variant="secondary"
              size="lg"
              fullWidth
              className="min-h-[44px]"
              onClick={() => setPreviewPhotoUrl(null)}
            >
              {isMy ? "ပိတ်မည်" : "Close"}
            </MobileButton>
          </div>
        </div>
      )}

      {/* Social Media Receipt Image Share Modal */}
      <ReceiptShareModal
        isOpen={Boolean(shareReceiptData)}
        onClose={() => setShareReceiptData(null)}
        receiptData={shareReceiptData}
        lang={lang}
      />
    </div>
  );
}
