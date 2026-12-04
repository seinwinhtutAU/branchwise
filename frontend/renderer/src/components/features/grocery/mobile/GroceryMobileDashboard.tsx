import React, { useState, useEffect, useMemo, useCallback, useRef } from "react";
import type { Session } from "@renderer/lib/auth";
import {
  getLocalTodayString,
  isValidDateString,
  shiftDateString,
} from "./dateUtils";
import { extractGroceryErrorMessage, getGroceryApiBaseUrl } from "../groceryApi";
import {
  DEFAULT_GROCERY_BRANCH_ID,
  DEFAULT_GROCERY_BRANCH_NAME,
  LOW_STOCK_BOX_THRESHOLD,
} from "../groceryConstants";
import {
  buildMoneyCheckSummary,
  computeDashboardProfitSummary,
  computeSaleLineProfit,
  extractRecordDate,
  formatMMK,
  formatMoneyDiffStatus,
  getMoneyDiffTone,
  getToneBadgeClass,
} from "../groceryDomainMath";
import {
  MoneyCheckDetails,
  type CashVoucherEntry,
} from "../MoneyCheckDetails";
import {
  BanknotesIcon,
  ChartIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  PackageIcon,
  ReceiptIcon,
} from "./mobileIcons";

interface GroceryMobileDashboardProps {
  sales: any[];
  purchases: any[];
  inventory: any[];
  closings?: any[];
  session?: Session | null;
  branchId?: string;
  branchName?: string;
  lang: "en" | "my";
  onNavigate?: (
    tab: "home" | "checkout" | "stockIn" | "inventory" | "moneyFlow" | "history",
    targetDate?: string,
  ) => void;
}

export function GroceryMobileDashboard({
  sales,
  purchases,
  inventory,
  session,
  branchId = DEFAULT_GROCERY_BRANCH_ID,
  branchName: _unusedBranchName = DEFAULT_GROCERY_BRANCH_NAME,
  lang,
  onNavigate,
}: GroceryMobileDashboardProps): React.JSX.Element {
  const isMy = lang === "my";
  const today = getLocalTodayString();
  const apiBaseUrl = getGroceryApiBaseUrl();

  const [selectedDate, setSelectedDate] = useState<string>(() => today);
  const [dateInput, setDateInput] = useState<string>(() => today);
  const dateInputRef = useRef<HTMLInputElement>(null);
  const isDateValid = isValidDateString(dateInput);
  const isTodaySelected = isDateValid && selectedDate === today;

  // Raw safe inputs
  const safeSales = useMemo(() => (Array.isArray(sales) ? sales : []), [sales]);
  const safePurchases = useMemo(
    () => (Array.isArray(purchases) ? purchases : []),
    [purchases],
  );
  const safeInventory = useMemo(
    () => (Array.isArray(inventory) ? inventory : []),
    [inventory],
  );

  // Authoritative dashboard summary state
  const [summaryData, setSummaryData] = useState<any | null>(null);
  const [loadingSummary, setLoadingSummary] = useState<boolean>(true);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const [isMoneyCheckOpen, setIsMoneyCheckOpen] = useState<boolean>(false);

  const handleSelectDate = useCallback((nextDate: string) => {
    setDateInput(nextDate);
    if (isValidDateString(nextDate)) {
      setSelectedDate(nextDate.trim());
    }
  }, []);

  const handleShiftDate = useCallback(
    (deltaDays: number) => {
      const shifted = shiftDateString(selectedDate, deltaDays);
      if (shifted) {
        handleSelectDate(shifted);
      }
    },
    [selectedDate, handleSelectDate],
  );

  const handleOpenDatePicker = () => {
    if (dateInputRef.current) {
      if (typeof dateInputRef.current.showPicker === "function") {
        try {
          dateInputRef.current.showPicker();
          return;
        } catch {
          // Fall back to click
        }
      }
      dateInputRef.current.click();
    }
  };

  const fetchFinancialData = useCallback(
    async (targetDate: string, signal?: AbortSignal) => {
      if (!isValidDateString(targetDate)) return;
      setLoadingSummary(true);
      setSummaryError(null);
      try {
        const headers: Record<string, string> = {};
        if (session?.access_token) {
          headers["Authorization"] = `Bearer ${session.access_token}`;
        }
        const res = await fetch(
          `${apiBaseUrl}/api/grocery/dashboard-summary?branch_id=${encodeURIComponent(
            branchId,
          )}&target_date=${encodeURIComponent(targetDate)}`,
          { headers, signal },
        );
        if (!res.ok) {
          const errBody = await res.json().catch(() => ({}));
          throw new Error(
            extractGroceryErrorMessage(errBody, `Failed to load dashboard (${res.status})`),
          );
        }
        const data = await res.json();
        if (!signal?.aborted) {
          setSummaryData(data);
        }
      } catch (err: unknown) {
        if ((err as { name?: string })?.name === "AbortError") return;
        setSummaryError(
          err instanceof Error ? err.message : "Failed to load dashboard data",
        );
      } finally {
        if (!signal?.aborted) {
          setLoadingSummary(false);
        }
      }
    },
    [apiBaseUrl, branchId, session],
  );

  useEffect(() => {
    if (!isDateValid) {
      setSummaryData(null);
      setLoadingSummary(false);
      return;
    }
    setSummaryData((prev: any) =>
      prev?.target_date === selectedDate && prev?.branch_id === branchId ? prev : null,
    );
    const controller = new AbortController();
    fetchFinancialData(selectedDate, controller.signal);
    return () => controller.abort();
  }, [selectedDate, isDateValid, branchId, fetchFinancialData]);

  const activeSummary =
    isDateValid && summaryData?.target_date === selectedDate && summaryData?.branch_id === branchId
      ? summaryData
      : null;

  const fallbackSalesForDate = useMemo(() => {
    if (!isDateValid || activeSummary || loadingSummary) return [];
    return safeSales.filter(
      (s) => extractRecordDate(s.sale_date, s.created_at) === selectedDate,
    );
  }, [safeSales, selectedDate, isDateValid, activeSummary, loadingSummary]);

  const todaySalesRevenue = useMemo(() => {
    if (!isDateValid || loadingSummary) return 0;
    if (activeSummary) return Number(activeSummary.total_sales_revenue || 0);
    return fallbackSalesForDate.reduce(
      (acc, s) => acc + Number(s.total_amount ?? s.line_total ?? s.paid_amount ?? 0),
      0,
    );
  }, [isDateValid, loadingSummary, activeSummary, fallbackSalesForDate]);

  const uniqueBillsCount = useMemo(() => {
    if (!isDateValid || loadingSummary) return 0;
    if (activeSummary) return Number(activeSummary.bills_count || 0);
    const set = new Set<string>();
    fallbackSalesForDate.forEach((s) => {
      const k = s.sale_order_no || `single-${s.id}`;
      set.add(k);
    });
    return set.size;
  }, [isDateValid, loadingSummary, activeSummary, fallbackSalesForDate]);

  const { totalBoxesSold, totalPiecesSold, grossProfit } = useMemo(() => {
    if (!isDateValid || loadingSummary) {
      return { totalBoxesSold: 0, totalPiecesSold: 0, grossProfit: 0 };
    }
    if (activeSummary) {
      return {
        totalBoxesSold: Number(activeSummary.total_boxes_sold || 0),
        totalPiecesSold: Number(activeSummary.total_pieces_sold || 0),
        grossProfit: Number(activeSummary.gross_profit || 0),
      };
    }
    let boxes = 0;
    let pcs = 0;
    let gp = 0;
    fallbackSalesForDate.forEach((s) => {
      boxes += Number(s.boxes_sold || 0);
      pcs += Number(s.pieces_sold || 0);
      gp += computeSaleLineProfit({
        serverProfit: s.profit,
        netRevenue: s.total_amount ?? s.line_total,
        paidAmount: s.paid_amount,
        boxesSold: s.boxes_sold,
        piecesSold: s.pieces_sold,
        unitsPerBox: s.units_per_box_snapshot ?? s.units_per_box,
        costPerPieceSnapshot:
          s.cost_per_piece_snapshot ?? s.cost_price ?? s.buying_price,
      });
    });
    return { totalBoxesSold: boxes, totalPiecesSold: pcs, grossProfit: gp };
  }, [isDateValid, loadingSummary, activeSummary, fallbackSalesForDate]);

  const todayPurchasesTotal = useMemo(() => {
    if (!isDateValid || loadingSummary) return 0;
    if (activeSummary) return Number(activeSummary.total_purchases || 0);
    return safePurchases
      .filter(
        (p) =>
          extractRecordDate(p.purchase_date, p.created_at) === selectedDate,
      )
      .reduce(
        (acc, p) => acc + Number(p.total_landed_cost ?? p.total_cost ?? 0),
        0,
      );
  }, [isDateValid, loadingSummary, activeSummary, safePurchases, selectedDate]);

  const todayExpensesTotal = useMemo(() => {
    if (!isDateValid || loadingSummary) return 0;
    if (activeSummary) return Number(activeSummary.total_expenses || 0);
    return 0;
  }, [isDateValid, loadingSummary, activeSummary]);

  const profitSummary = useMemo(() => {
    if (activeSummary) {
      return {
        grossProfit: Number(activeSummary.gross_profit || 0),
        expenses: Number(activeSummary.total_expenses || 0),
        netProfit: Number(activeSummary.net_profit ?? 0),
      };
    }
    return computeDashboardProfitSummary({
      grossProfit,
      expenses: todayExpensesTotal,
    });
  }, [activeSummary, grossProfit, todayExpensesTotal]);

  const cashVouchers: CashVoucherEntry[] = useMemo(() => {
    if (!isDateValid || loadingSummary) return [];
    if (activeSummary && Array.isArray(activeSummary.cash_sales_vouchers)) {
      return activeSummary.cash_sales_vouchers.map((v: any) => ({
        sale_no: v.sale_no,
        paid_amount: Number(v.paid_amount ?? 0),
        total_amount: Number(v.total_amount ?? 0),
      }));
    }
    const map = new Map<string, CashVoucherEntry>();
    fallbackSalesForDate
      .filter((s) => (s.payment_method || "Cash").toLowerCase().trim() === "cash")
      .forEach((s) => {
        const key = s.sale_order_no || s.sale_no || `Order #${s.id}`;
        const cur = map.get(key) || { sale_no: key, paid_amount: 0, total_amount: 0 };
        cur.paid_amount += Number(s.paid_amount ?? 0);
        cur.total_amount = (cur.total_amount || 0) + Number(s.total_amount ?? 0);
        map.set(key, cur);
      });
    return Array.from(map.values());
  }, [isDateValid, loadingSummary, activeSummary, fallbackSalesForDate]);

  const previewData = activeSummary?.closing_preview ?? null;
  const existingClosing = activeSummary?.daily_closing ?? null;

  const moneyCheckSummary = useMemo(() => {
    const fallbackCashSales = fallbackSalesForDate
      .filter((s) => (s.payment_method || "Cash").toLowerCase().trim() === "cash")
      .reduce((sum, s) => sum + Number(s.paid_amount ?? 0), 0);

    return buildMoneyCheckSummary({
      startingCash: Number(existingClosing?.starting_cash ?? 0),
      systemCashSales: Number(
        previewData?.system_cash_sales ??
          existingClosing?.system_cash_sales ??
          fallbackCashSales,
      ),
      systemOnlineSales: Number(
        previewData?.system_online_sales ??
          existingClosing?.system_online_sales ??
          0,
      ),
      systemOnlineByMethod: previewData?.system_online_by_method ?? null,
      cashExpenses: Number(
        previewData?.cash_expenses ?? existingClosing?.cash_expenses ?? 0,
      ),
      onlineExpenses: Number(
        previewData?.online_expenses ?? existingClosing?.online_expenses ?? 0,
      ),
      onlineExpensesByMethod: previewData?.online_expenses_by_method ?? null,
      actualCash: existingClosing ? Number(existingClosing.cash_total ?? 0) : 0,
      actualOnline: existingClosing ? Number(existingClosing.online_total ?? 0) : 0,
      actualOnlineByMethod: existingClosing?.online_breakdown ?? null,
      hasSavedClosing: Boolean(existingClosing),
      availableMethods: activeSummary?.payment_methods ?? [],
    });
  }, [activeSummary, previewData, existingClosing, fallbackSalesForDate]);

  const netTone = getMoneyDiffTone(
    moneyCheckSummary.netDiff,
    moneyCheckSummary.isOverallPending,
  );

  // Stock Alerts (Current inventory snapshot)
  const { stockAlertItems, outOfStockCount, lowStockCount } = useMemo(() => {
    let outCount = 0;
    let lowCount = 0;
    const items = safeInventory
      .filter((item) => {
        const u = Math.max(1, Number(item.pieces_per_box) || 1);
        const totalPcs = Number(
          item.total_pieces ??
            Number(item.boxes_in_stock || 0) * u + Number(item.pieces_in_stock || 0),
        );
        const isOut = totalPcs <= 0;
        const isLow = totalPcs <= u * LOW_STOCK_BOX_THRESHOLD && !isOut;
        if (isOut) outCount++;
        else if (isLow) lowCount++;
        return isOut || isLow;
      })
      .sort((a, b) => {
        const aUnits =
          Number(a.boxes_in_stock || 0) * Math.max(1, Number(a.pieces_per_box) || 1) +
          Number(a.pieces_in_stock || 0);
        const bUnits =
          Number(b.boxes_in_stock || 0) * Math.max(1, Number(b.pieces_per_box) || 1) +
          Number(b.pieces_in_stock || 0);
        return aUnits - bUnits;
      });

    return { stockAlertItems: items, outOfStockCount: outCount, lowStockCount: lowCount };
  }, [safeInventory]);

  // Top selling products for selectedDate
  const topSelling = useMemo(() => {
    if (!isDateValid || loadingSummary) return [];
    if (activeSummary && Array.isArray(activeSummary.top_selling)) {
      return activeSummary.top_selling.map((row: any) => ({
        name: row.product_name,
        boxes: Number(row.boxes_sold || 0),
        pieces: Number(row.pieces_sold || 0),
        revenue: Number(row.revenue || 0),
      }));
    }
    const counts: Record<
      string,
      { name: string; boxes: number; pieces: number; revenue: number }
    > = {};
    fallbackSalesForDate.forEach((s) => {
      const name = s.product_name || "Unknown Product";
      if (!counts[name]) {
        counts[name] = { name, boxes: 0, pieces: 0, revenue: 0 };
      }
      counts[name].boxes += Number(s.boxes_sold || 0);
      counts[name].pieces += Number(s.pieces_sold || 0);
      counts[name].revenue += Number(
        s.total_amount ?? s.line_total ?? s.paid_amount ?? 0,
      );
    });

    return Object.values(counts)
      .sort((a, b) => b.revenue - a.revenue)
      .slice(0, 5);
  }, [isDateValid, loadingSummary, activeSummary, fallbackSalesForDate]);

  const formatSoldQty = useCallback(
    (boxes: number, pieces: number) => {
      const parts: string[] = [];
      if (boxes > 0) parts.push(`${boxes} ${isMy ? "ဖာ" : "box"}`);
      if (pieces > 0) parts.push(`${pieces} ${isMy ? "ခု" : "pcs"}`);
      return parts.length > 0 ? parts.join(isMy ? " " : " · ") : `0 ${isMy ? "ခု" : "pcs"}`;
    },
    [isMy],
  );

  const maxTopRevenue = useMemo(
    () => Math.max(1, ...topSelling.map((r) => Number(r.revenue || 0))),
    [topSelling],
  );

  return (
    <div className="min-h-full bg-bg-subtle space-y-3 max-w-lg mx-auto pb-28 text-text-primary antialiased">
      {/* 1. Full-Bleed Date Selector Bar */}
      <div className="bg-bg-base border-b border-border px-3 py-2 flex items-center justify-between gap-2">
        <div className="inline-flex items-center gap-0.5 bg-bg-subtle border border-border/60 rounded-xl p-0.5 shrink-0">
          <button
            type="button"
            onClick={() => handleShiftDate(-1)}
            className="min-w-[40px] min-h-[40px] rounded-lg flex items-center justify-center text-text-secondary hover:text-text-primary hover:bg-bg-base active:scale-95 transition-transform cursor-pointer touch-manipulation"
            title={isMy ? "ယခင်နေ့" : "Previous Day"}
            aria-label="Previous Day"
          >
            <ChevronLeftIcon className="w-4 h-4" />
          </button>
          <div className="relative inline-flex items-center justify-center shrink-0">
            <button
              type="button"
              onClick={handleOpenDatePicker}
              className="min-h-[40px] px-2.5 py-1 rounded-lg hover:bg-bg-base/80 active:scale-95 transition-transform flex items-center justify-center cursor-pointer select-none touch-manipulation"
              title={isMy ? "ရက်စွဲရွေးရန်" : "Select Date"}
            >
              <span className="text-xs font-mono font-bold tabular-nums text-text-primary whitespace-nowrap">
                {isDateValid
                  ? isTodaySelected
                    ? isMy
                      ? `ယနေ့ · ${selectedDate}`
                      : `Today · ${selectedDate}`
                    : selectedDate
                  : dateInput || (isMy ? "ရက်စွဲရွေးပါ" : "Select Date")}
              </span>
            </button>
            <input
              ref={dateInputRef}
              type="date"
              value={dateInput}
              onChange={(e) => handleSelectDate(e.target.value)}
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
              aria-label={isMy ? "ရက်စွဲရွေးရန်" : "Select Date"}
            />
          </div>
          <button
            type="button"
            onClick={() => handleShiftDate(1)}
            className="min-w-[40px] min-h-[40px] rounded-lg flex items-center justify-center text-text-secondary hover:text-text-primary hover:bg-bg-base active:scale-95 transition-transform cursor-pointer touch-manipulation"
            title={isMy ? "နောက်နေ့" : "Next Day"}
            aria-label="Next Day"
          >
            <ChevronRightIcon className="w-4 h-4" />
          </button>
        </div>

        {!isTodaySelected && (
          <button
            type="button"
            onClick={() => handleSelectDate(today)}
            className="min-h-[38px] text-xs font-bold text-brand px-3 rounded-xl bg-brand/10 hover:bg-brand/15 transition-colors shrink-0 cursor-pointer touch-manipulation"
          >
            {isMy ? "ယနေ့" : "Today"}
          </button>
        )}
      </div>

      {/* Invalid Date / Error Banner + KPI Cards */}
      <div className="px-3.5 space-y-3">
      {!isDateValid && (
        <div className="p-3.5 rounded-2xl border border-rose-500/30 bg-rose-500/10 text-xs text-rose-700 dark:text-rose-300 font-medium">
          {isMy
            ? "ရွေးချယ်ထားသော ရက်စွဲ မမှန်ကန်ပါ။ မှန်ကန်သော ရက်စွဲ (YYYY-MM-DD) ရွေးချယ်ပါ။"
            : "Invalid date selected. Please choose a valid date."}
        </div>
      )}

      {isDateValid && summaryError && (
        <div className="p-3.5 rounded-2xl border border-amber-500/30 bg-amber-500/10 text-xs text-amber-800 dark:text-amber-300 flex items-center justify-between gap-2">
          <span>{summaryError}</span>
          <button
            type="button"
            onClick={() => fetchFinancialData(selectedDate)}
            className="min-h-[36px] px-2.5 rounded-lg font-bold underline shrink-0 cursor-pointer touch-manipulation"
          >
            {isMy ? "ပြန်ကြိုးစားမည်" : "Retry"}
          </button>
        </div>
      )}

      {/* 2. BENTO KPI SECTION */}
      <div className="space-y-3">
        {/* Primary Sales & Net Profit Hero Card */}
        <section className="bg-bg-base border border-border/80 rounded-2xl p-4 shadow-2xs space-y-3.5">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="text-xs font-bold text-text-muted uppercase tracking-wider">
              {isMy ? "စုစုပေါင်း အရောင်း" : "Total Sales"}
            </span>
            <div className="flex items-center gap-1.5 font-mono tabular-nums text-[11px]">
              <span className="px-2 py-0.5 rounded-full bg-bg-subtle border border-border text-text-secondary font-semibold">
                {loadingSummary ? "—" : `${uniqueBillsCount} ${isMy ? "စောင်" : uniqueBillsCount === 1 ? "bill" : "bills"}`}
              </span>
              <span className="px-2 py-0.5 rounded-full bg-bg-subtle border border-border text-text-secondary font-semibold">
                {loadingSummary ? "—" : `${totalBoxesSold} ${isMy ? "ဖာ" : "box"} · ${totalPiecesSold} ${isMy ? "ခု" : "pc"}`}
              </span>
            </div>
          </div>

          {loadingSummary ? (
            <div className="h-9 w-44 rounded-xl bg-bg-subtle animate-pulse" />
          ) : (
            <div className="flex items-baseline gap-1.5">
              <h2 className="text-3xl font-black font-mono tabular-nums text-text-primary tracking-tight">
                {formatMMK(todaySalesRevenue, false)}
              </h2>
              <span className="text-xs font-bold text-text-muted font-mono">MMK</span>
            </div>
          )}

          {/* Embedded Net Profit Banner */}
          <div
            className={`rounded-xl p-3 border flex items-center justify-between gap-3 ${
              profitSummary.netProfit >= 0
                ? "bg-emerald-500/10 border-emerald-500/20"
                : "bg-rose-500/10 border-rose-500/20"
            }`}
          >
            <div className="min-w-0">
              <div className="text-[11px] font-bold uppercase tracking-wider text-text-secondary">
                {isTodaySelected
                  ? isMy
                    ? "ယနေ့ အသားတင် အမြတ်"
                    : "Today's Net Profit"
                  : isMy
                  ? "အသားတင် အမြတ်"
                  : "Net Profit"}
              </div>
              {loadingSummary ? (
                <div className="h-5 w-28 rounded-md bg-bg-base/70 animate-pulse mt-1" />
              ) : (
                <div
                  className={`text-base font-black font-mono tabular-nums mt-0.5 ${
                    profitSummary.netProfit >= 0
                      ? "text-emerald-700 dark:text-emerald-300"
                      : "text-rose-600 dark:text-rose-400"
                  }`}
                >
                  {`${profitSummary.netProfit > 0 ? "+" : profitSummary.netProfit < 0 ? "−" : ""}${formatMMK(
                    Math.abs(profitSummary.netProfit),
                    false,
                  )}`}{" "}
                  <span className="text-xs font-bold opacity-80">MMK</span>
                </div>
              )}
            </div>

            <div className="text-right shrink-0">
              <div className="text-[11px] font-semibold text-text-muted">
                {isMy ? "အကြမ်းအမြတ်" : "Gross Profit"}
              </div>
              {loadingSummary ? (
                <div className="h-4 w-20 rounded-md bg-bg-base/70 animate-pulse mt-1 ml-auto" />
              ) : (
                <div className="text-xs font-bold font-mono tabular-nums text-text-primary mt-0.5">
                  {formatMMK(profitSummary.grossProfit, false)} MMK
                </div>
              )}
            </div>
          </div>
        </section>

        {/* 2-Column Outflow Bento Row */}
        <div className="grid grid-cols-2 gap-3">
          {/* Stock In Card */}
          <button
            type="button"
            onClick={() => onNavigate?.("stockIn")}
            className="text-left bg-bg-base border border-border/80 hover:border-brand/40 rounded-2xl p-3.5 shadow-2xs space-y-2 transition-colors cursor-pointer touch-manipulation active:scale-[0.99]"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="w-7 h-7 rounded-lg bg-brand/10 text-brand flex items-center justify-center shrink-0">
                <PackageIcon className="w-4 h-4" />
              </span>
              <ChevronRightIcon className="w-4 h-4 text-text-muted" />
            </div>
            <div>
              <div className="text-[11px] font-bold text-text-muted uppercase tracking-wider">
                {isMy ? "ကုန်ဝင်တန်ဖိုး" : "Stock In"}
              </div>
              {loadingSummary ? (
                <div className="h-5 w-24 rounded-md bg-bg-subtle animate-pulse mt-1" />
              ) : (
                <div className="text-base font-black font-mono tabular-nums text-text-primary mt-0.5 truncate">
                  {todayPurchasesTotal > 0 ? formatMMK(todayPurchasesTotal, false) : "0"}{" "}
                  <span className="text-[11px] font-bold text-text-muted">MMK</span>
                </div>
              )}
            </div>
          </button>

          {/* Expenses Card */}
          <button
            type="button"
            onClick={() => onNavigate?.("moneyFlow", selectedDate)}
            className="text-left bg-bg-base border border-border/80 hover:border-brand/40 rounded-2xl p-3.5 shadow-2xs space-y-2 transition-colors cursor-pointer touch-manipulation active:scale-[0.99]"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="w-7 h-7 rounded-lg bg-amber-500/10 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
                <ReceiptIcon className="w-4 h-4" />
              </span>
              <ChevronRightIcon className="w-4 h-4 text-text-muted" />
            </div>
            <div>
              <div className="text-[11px] font-bold text-text-muted uppercase tracking-wider">
                {isMy ? "ဆိုင်အသုံးစရိတ်" : "Expenses"}
              </div>
              {loadingSummary ? (
                <div className="h-5 w-24 rounded-md bg-bg-subtle animate-pulse mt-1" />
              ) : (
                <div className="text-base font-black font-mono tabular-nums text-text-primary mt-0.5 truncate">
                  {profitSummary.expenses > 0 ? formatMMK(profitSummary.expenses, false) : "0"}{" "}
                  <span className="text-[11px] font-bold text-text-muted">MMK</span>
                </div>
              )}
            </div>
          </button>
        </div>
      </div>

      {/* 3. CONTROLLED COLLAPSIBLE MONEY CHECK */}
      <section className={`bg-bg-base border border-border/80 rounded-2xl shadow-2xs overflow-hidden ${loadingSummary ? "opacity-80 transition-opacity" : ""}`}>
        <button
          type="button"
          onClick={() => setIsMoneyCheckOpen((prev) => !prev)}
          className="w-full min-h-[52px] px-4 py-3 flex items-center justify-between gap-2 cursor-pointer select-none hover:bg-bg-subtle/50 transition-colors touch-manipulation"
        >
          <div className="flex items-center gap-2.5 text-xs font-black uppercase tracking-wider text-text-primary">
            <span className="w-7 h-7 rounded-lg bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
              <BanknotesIcon className="w-4 h-4" />
            </span>
            <span>{isMy ? "ငွေစစ်ဆေးချက်" : "Money Check"}</span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <span
              className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full border font-mono tabular-nums ${getToneBadgeClass(netTone)}`}
            >
              {loadingSummary
                ? "..."
                : formatMoneyDiffStatus(
                    moneyCheckSummary.netDiff,
                    moneyCheckSummary.isOverallPending,
                    isMy,
                  )}
            </span>
            <ChevronDownIcon
              className={`w-4 h-4 text-text-muted transition-transform duration-200 ${
                isMoneyCheckOpen ? "rotate-180" : ""
              }`}
            />
          </div>
        </button>

        {isMoneyCheckOpen && (
          <div className="px-4 pb-4 pt-2 border-t border-border/80">
            <MoneyCheckDetails
              summary={moneyCheckSummary}
              cashVouchers={cashVouchers}
              isMy={isMy}
              layout="stacked"
              defaultSectionsOpen={true}
              onOpenMoney={
                onNavigate && isDateValid
                  ? () => onNavigate("moneyFlow", selectedDate)
                  : undefined
              }
            />
          </div>
        )}
      </section>
      </div>

      {/* 4. TOP 5 SELLING PRODUCTS (Full-Bleed Section) */}
      <section className="bg-bg-base border-y border-border/70 px-4 py-4 space-y-3.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="w-7 h-7 rounded-lg bg-brand/10 text-brand flex items-center justify-center shrink-0">
              <ChartIcon className="w-4 h-4" />
            </span>
            <h3 className="text-xs font-black uppercase tracking-wider text-text-primary truncate">
              {isTodaySelected
                ? isMy
                  ? "ယနေ့ အရောင်းရဆုံး ၅ မျိုး"
                  : "Top 5 Selling"
                : isMy
                ? `${selectedDate} အရောင်းရဆုံး ၅ မျိုး`
                : `Top 5 Selling (${selectedDate})`}
            </h3>
          </div>
        </div>

        {loadingSummary ? (
          <div className="space-y-3">
            {[0, 1, 2].map((n) => (
              <div key={n} className="space-y-1.5">
                <div className="h-4 w-full rounded bg-bg-subtle animate-pulse" />
                <div className="h-1.5 w-full rounded-full bg-bg-subtle animate-pulse" />
              </div>
            ))}
          </div>
        ) : topSelling.length === 0 ? (
          <div className="py-6 text-center text-xs text-text-muted font-medium">
            {isTodaySelected
              ? isMy
                ? "ယနေ့ အရောင်းမှတ်တမ်း မရှိသေးပါ"
                : "No sales recorded today yet"
              : isMy
              ? `${selectedDate} အတွက် အရောင်းမှတ်တမ်း မရှိပါ`
              : `No sales recorded for ${selectedDate}`}
          </div>
        ) : (
          <div className="space-y-3">
            {topSelling.map((item, idx) => {
              const pct = Math.max(4, Math.round((Number(item.revenue || 0) / maxTopRevenue) * 100));
              return (
                <div key={idx} className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0 flex-1">
                      <span
                        className={`w-6 h-6 rounded-full font-bold text-[11px] font-mono tabular-nums flex items-center justify-center shrink-0 ${
                          idx === 0
                            ? "bg-brand text-white"
                            : "bg-bg-subtle border border-border text-text-secondary"
                        }`}
                      >
                        {idx + 1}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-bold text-text-primary truncate leading-[1.7] py-0.5">
                          {item.name}
                        </div>
                        <div className="text-[11px] text-text-muted font-mono tabular-nums">
                          {formatSoldQty(item.boxes, item.pieces)}
                        </div>
                      </div>
                    </div>
                    <div className="text-right shrink-0 font-mono tabular-nums">
                      <span className="text-sm font-bold text-text-primary">
                        {formatMMK(item.revenue)}
                      </span>
                    </div>
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-bg-subtle overflow-hidden">
                    <div
                      className="h-full rounded-full bg-brand transition-all duration-300"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* 5. EMERGENCY ACTION ZONE (Full-Bleed Stock Alerts) */}
      <section className="bg-bg-base border-y border-border/70">
        <div className="flex items-center justify-between px-4 py-3 border-b border-border/70 gap-2">
          <div className="flex items-center gap-2 min-w-0 flex-wrap">
            <h3 className="text-xs font-black uppercase tracking-wider text-text-primary flex items-center gap-1.5">
              <svg
                className="w-4 h-4 text-rose-500 shrink-0"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2.5}
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"
                />
              </svg>
              <span>{isMy ? "လက်ကျန် အချက်ပေးချက်" : "Stock Alerts"}</span>
            </h3>
            <div className="flex items-center gap-1 font-mono tabular-nums text-[11px]">
              <span className="px-2 py-0.5 rounded-full font-bold bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/20">
                {outOfStockCount} {isMy ? "ကုန်" : "Out"}
              </span>
              <span className="px-2 py-0.5 rounded-full font-bold bg-amber-500/10 text-amber-700 dark:text-amber-300 border border-amber-500/20">
                {lowStockCount} {isMy ? "နည်း" : "Low"}
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onNavigate?.("inventory")}
            className="min-h-[36px] px-3 rounded-xl text-xs font-bold text-brand bg-brand/10 hover:bg-brand/15 transition-colors cursor-pointer touch-manipulation shrink-0"
          >
            {isMy ? "အားလုံးကြည့်မည်" : "View All"}
          </button>
        </div>

        <div className="divide-y divide-border/70">
          {stockAlertItems.length === 0 ? (
            <div className="p-4 text-center text-xs text-text-muted font-medium">
              {isMy ? "လက်ကျန်အားလုံး လုံလောက်ပါသည် ✓" : "All products well stocked ✓"}
            </div>
          ) : (
            stockAlertItems.slice(0, 3).map((item, idx) => {
              const b = Number(item.boxes_in_stock || 0);
              const p = Number(item.pieces_in_stock || 0);
              const isOut = b <= 0 && p <= 0;
              return (
                <button
                  type="button"
                  key={item.id || item.product_id || idx}
                  onClick={() => onNavigate?.("inventory")}
                  className="w-full text-left p-3.5 flex items-center justify-between gap-3 hover:bg-bg-subtle/60 transition-colors cursor-pointer touch-manipulation"
                >
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-bold text-text-primary truncate leading-[1.7] py-0.5">
                      {item.product_name || item.name}
                    </p>
                    <p className="text-xs text-text-muted mt-0.5 font-mono tabular-nums">
                      {isMy ? "လက်ကျန်: " : "On hand: "}
                      <span
                        className={
                          isOut
                            ? "text-rose-600 dark:text-rose-400 font-bold"
                            : "text-amber-700 dark:text-amber-300 font-bold"
                        }
                      >
                        {b !== 0 ? `${b} ${isMy ? "ဖာ" : "boxes"}` : ""}
                        {b !== 0 && p !== 0 ? " · " : ""}
                        {p !== 0 || b === 0 ? `${p} ${isMy ? "ခု" : "pcs"}` : ""}
                      </span>
                    </p>
                  </div>
                  <span
                    className={`text-[11px] font-bold px-2 py-0.5 rounded-md shrink-0 uppercase tracking-wide border ${
                      isOut
                        ? "bg-rose-500/10 text-rose-600 dark:text-rose-400 border-rose-500/20"
                        : "bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/20"
                    }`}
                  >
                    {isOut ? "OUT" : "LOW"}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </section>
    </div>
  );
}
