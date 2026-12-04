import React, { useState, useEffect, useMemo, useCallback } from "react";
import type { Session } from "@renderer/lib/auth";
import { Card } from "@renderer/components/ui/Card";
import { Button } from "@renderer/components/ui/Button";
import { ChevronDownIcon } from "@renderer/components/ui/icons";
import {
  getLocalTodayString,
  isValidDateString,
  shiftDateString,
} from "./mobile/dateUtils";
import { extractGroceryErrorMessage, getGroceryApiBaseUrl } from "./groceryApi";
import { LOW_STOCK_BOX_THRESHOLD } from "./groceryConstants";
import {
  buildMoneyCheckSummary,
  computeDashboardProfitSummary,
  computeSaleLineProfit,
  extractRecordDate,
  formatMMK,
  formatMoneyDiffStatus,
  getMoneyDiffTone,
  getToneBadgeClass,
} from "./groceryDomainMath";
import {
  MoneyCheckDetails,
  type CashVoucherEntry,
} from "./MoneyCheckDetails";
import { ChevronLeftIcon, ChevronRightIcon } from "./mobile/mobileIcons";

interface GroceryDesktopDashboardProps {
  sales: any[];
  purchases: any[];
  inventory: any[];
  session: Session | null;
  branchId: string;
  lang?: "en" | "my";
  onNavigateSection: (
    section:
      | "groceryPos"
      | "groceryPurchases"
      | "groceryInventory"
      | "groceryGeneralCost"
      | "grocerySales"
      | "groceryMovements",
    targetDate?: string,
  ) => void;
  onNewStockIn?: () => void;
}

export function GroceryDesktopDashboard({
  sales = [],
  purchases = [],
  inventory = [],
  session,
  branchId,
  lang = "en",
  onNavigateSection,
  onNewStockIn,
}: GroceryDesktopDashboardProps): React.JSX.Element {
  const isMy = lang === "my";
  const today = getLocalTodayString();
  const apiBaseUrl = getGroceryApiBaseUrl();

  const [selectedDate, setSelectedDate] = useState<string>(() => today);
  const [dateInput, setDateInput] = useState<string>(() => today);
  const isDateValid = isValidDateString(dateInput);
  const isTodaySelected = isDateValid && selectedDate === today;

  const [summaryData, setSummaryData] = useState<any | null>(null);
  const [loadingSummary, setLoadingSummary] = useState<boolean>(true);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const [moneyCheckOpen, setMoneyCheckOpen] = useState(true);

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
      prev?.branch_id === branchId && prev?.target_date === selectedDate ? prev : null,
    );
    const controller = new AbortController();
    fetchFinancialData(selectedDate, controller.signal);
    return () => controller.abort();
  }, [branchId, selectedDate, isDateValid, fetchFinancialData]);

  const activeSummary =
    isDateValid && summaryData?.branch_id === branchId && summaryData?.target_date === selectedDate
      ? summaryData
      : null;

  // Fallback client filtering only when backend summary is unavailable and not loading
  const fallbackSalesForDate = useMemo(() => {
    if (!isDateValid || activeSummary || loadingSummary) return [];
    return (sales || []).filter(
      (s) => extractRecordDate(s.sale_date, s.created_at) === selectedDate,
    );
  }, [sales, selectedDate, isDateValid, activeSummary, loadingSummary]);

  const totalSalesRevenue = useMemo(() => {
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
    fallbackSalesForDate.forEach((s) =>
      set.add(s.sale_order_no || `single-${s.id}`),
    );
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
        netRevenue:
          s.total_amount ??
          Math.max(0, Number(s.line_total || 0) - Number(s.discount_amount || 0)),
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

  const totalPurchasesAmount = useMemo(() => {
    if (!isDateValid || loadingSummary) return 0;
    if (activeSummary) return Number(activeSummary.total_purchases || 0);
    return (purchases || [])
      .filter(
        (p) =>
          extractRecordDate(p.purchase_date, p.created_at) === selectedDate,
      )
      .reduce(
        (acc, p) => acc + Number(p.total_landed_cost ?? p.total_cost ?? 0),
        0,
      );
  }, [isDateValid, loadingSummary, activeSummary, purchases, selectedDate]);

  const totalExpensesAmount = useMemo(() => {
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
      expenses: totalExpensesAmount,
    });
  }, [activeSummary, grossProfit, totalExpensesAmount]);

  // Stock Alerts (Current Inventory Snapshot)
  const stockAlerts = useMemo(() => {
    return (inventory || [])
      .map((item) => {
        const u = Math.max(1, Number(item.pieces_per_box) || 1);
        const totalPcs = Number(
          item.total_pieces ?? item.boxes_in_stock * u + item.pieces_in_stock,
        );
        const lowLimit = u * LOW_STOCK_BOX_THRESHOLD;
        if (totalPcs <= 0) return { ...item, alertType: "OUT" as const, totalPcs };
        if (totalPcs <= lowLimit)
          return { ...item, alertType: "LOW" as const, totalPcs };
        return null;
      })
      .filter(Boolean)
      .slice(0, 10) as Array<any>;
  }, [inventory]);

  // Top 5 Selling Products for selectedDate
  const top5Selling = useMemo(() => {
    if (!isDateValid || loadingSummary) return [];
    if (activeSummary && Array.isArray(activeSummary.top_selling)) {
      return activeSummary.top_selling.map((row: any) => ({
        name: row.product_name,
        boxes: Number(row.boxes_sold || 0),
        pieces: Number(row.pieces_sold || 0),
        revenue: Number(row.revenue || 0),
      }));
    }
    const map = new Map<
      string,
      { name: string; boxes: number; pieces: number; revenue: number }
    >();
    fallbackSalesForDate.forEach((s) => {
      const key = s.product_name || `Product #${s.product_id}`;
      const cur = map.get(key) || { name: key, boxes: 0, pieces: 0, revenue: 0 };
      cur.boxes += Number(s.boxes_sold || 0);
      cur.pieces += Number(s.pieces_sold || 0);
      cur.revenue += Number(s.total_amount ?? s.line_total ?? s.paid_amount ?? 0);
      map.set(key, cur);
    });
    return Array.from(map.values())
      .sort((a, b) => b.revenue - a.revenue)
      .slice(0, 5);
  }, [isDateValid, loadingSummary, activeSummary, fallbackSalesForDate]);

  // Cash vouchers for Money Check "View" list (order-grouped)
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
  const outAlertCount = stockAlerts.filter((a) => a.alertType === "OUT").length;
  const lowAlertCount = stockAlerts.filter((a) => a.alertType === "LOW").length;
  const topSellingMaxRevenue = top5Selling[0]?.revenue || 0;

  return (
    <div className="flex-1 overflow-y-auto p-5 space-y-5 bg-slate-50/70 dark:bg-bg-base">
      {/* Header + Date Selector + Quick Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
        <div>
          <h1 className="text-lg font-bold text-text-primary tracking-tight">
            {isTodaySelected
              ? isMy
                ? "ယနေ့ ဆိုင်အခြေအနေ"
                : "Today's Dashboard"
              : isMy
              ? "ဆိုင်အခြေအနေ"
              : "Store Dashboard"}
          </h1>
          <p className="text-xs text-text-muted font-mono tabular-nums mt-0.5">
            {isDateValid
              ? isTodaySelected
                ? isMy
                  ? `ယနေ့ · ${selectedDate}`
                  : `Today · ${selectedDate}`
                : selectedDate
              : isMy
              ? "ရက်စွဲ မှားယွင်းနေပါသည်"
              : "Invalid date"}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Date Selector */}
          <div className="inline-flex items-center gap-1 bg-white dark:bg-bg-raised border border-border rounded-xl px-1.5 h-9 shadow-2xs">
            <button
              type="button"
              onClick={() => handleShiftDate(-1)}
              className="w-7 h-7 rounded-lg hover:bg-bg-subtle text-text-secondary hover:text-text-primary transition-colors flex items-center justify-center cursor-pointer"
              title={isMy ? "ယခင်နေ့" : "Previous Day"}
              aria-label="Previous Day"
            >
              <ChevronLeftIcon className="w-3.5 h-3.5" />
            </button>
            <input
              type="date"
              value={dateInput}
              onChange={(e) => handleSelectDate(e.target.value)}
              aria-label={isMy ? "ရက်စွဲရွေးရန်" : "Dashboard Date"}
              className="h-7 px-1.5 rounded bg-transparent font-mono tabular-nums text-xs text-text-primary focus:outline-none cursor-pointer"
            />
            <button
              type="button"
              onClick={() => handleShiftDate(1)}
              className="w-7 h-7 rounded-lg hover:bg-bg-subtle text-text-secondary hover:text-text-primary transition-colors flex items-center justify-center cursor-pointer"
              title={isMy ? "နောက်နေ့" : "Next Day"}
              aria-label="Next Day"
            >
              <ChevronRightIcon className="w-3.5 h-3.5" />
            </button>
            {!isTodaySelected && (
              <button
                type="button"
                onClick={() => handleSelectDate(today)}
                className="px-2 py-1 text-[11px] font-semibold text-brand hover:underline cursor-pointer"
              >
                {isMy ? "ယနေ့" : "Today"}
              </button>
            )}
          </div>

          <Button
            size="sm"
            variant="primary"
            onClick={() => onNavigateSection("groceryPos")}
            className="h-9 px-3.5 cursor-pointer"
          >
            + {isMy ? "အရောင်း" : "Sell"}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => (onNewStockIn ? onNewStockIn() : onNavigateSection("groceryPurchases"))}
            className="h-9 px-3.5 cursor-pointer"
          >
            + {isMy ? "ကုန်ဝင်" : "Stock In"}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => onNavigateSection("groceryGeneralCost", isDateValid ? selectedDate : undefined)}
            className="h-9 px-3.5 cursor-pointer"
          >
            {isMy ? "ငွေစာရင်း" : "Money"}
          </Button>
        </div>
      </div>

      {/* Invalid Date / Error / Loading Feedback */}
      {!isDateValid && (
        <div className="p-3 rounded-xl border border-rose-300 bg-rose-50 dark:bg-rose-950/30 dark:border-rose-900 text-xs text-rose-700 dark:text-rose-300 font-medium">
          {isMy
            ? "ရွေးချယ်ထားသော ရက်စွဲ မမှန်ကန်ပါ။ ကျေးဇူးပြု၍ မှန်ကန်သော ရက်စွဲ (YYYY-MM-DD) ရွေးချယ်ပါ။"
            : "Selected date is invalid. Please pick a valid date (YYYY-MM-DD) or click Today."}
        </div>
      )}

      {isDateValid && summaryError && (
        <div className="p-3 rounded-xl border border-amber-300 bg-amber-50 dark:bg-amber-950/30 dark:border-amber-900 text-xs text-amber-800 dark:text-amber-300 flex items-center justify-between gap-2">
          <span>{summaryError}</span>
          <button
            type="button"
            onClick={() => fetchFinancialData(selectedDate)}
            className="font-semibold underline shrink-0 cursor-pointer"
          >
            {isMy ? "ပြန်ကြိုးစားမည်" : "Retry"}
          </button>
        </div>
      )}

      {/* 4 Primary Financial KPI Cards */}
      <div className={`grid grid-cols-2 lg:grid-cols-4 gap-3.5 ${loadingSummary ? "opacity-60 transition-opacity" : ""}`}>
        <Card className="p-4 rounded-2xl border border-border bg-white dark:bg-bg-raised space-y-1.5">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-text-muted">
            {isMy ? "စုစုပေါင်း အရောင်း" : "Total Sales"}
          </div>
          <div className="text-xl font-bold font-mono tabular-nums text-brand">
            {loadingSummary ? "..." : formatMMK(totalSalesRevenue)}
          </div>
          <div className="text-[11px] font-mono tabular-nums text-text-muted">
            {loadingSummary
              ? "..."
              : `${uniqueBillsCount} ${isMy ? "ဘောင်ချာ" : "Bills"} · ${totalBoxesSold} ${isMy ? "ဖာ" : "Box"} + ${totalPiecesSold} ${isMy ? "ခု" : "Pc"}`}
          </div>
        </Card>

        <Card className="p-4 rounded-2xl border border-border bg-white dark:bg-bg-raised space-y-1.5">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-text-muted">
            {isTodaySelected
              ? isMy
                ? "ယနေ့ အသားတင် အမြတ်"
                : "Net Profit"
              : isMy
              ? `${selectedDate} အသားတင် အမြတ်`
              : `Net Profit (${selectedDate})`}
          </div>
          <div
            className={`text-xl font-bold font-mono tabular-nums ${
              profitSummary.netProfit >= 0
                ? "text-emerald-600 dark:text-emerald-400"
                : "text-rose-600 dark:text-rose-400"
            }`}
          >
            {loadingSummary ? "..." : formatMMK(profitSummary.netProfit)}
          </div>
          <div className="text-[11px] font-mono tabular-nums text-text-muted">
            {loadingSummary
              ? "..."
              : `${isMy ? "အကြမ်း" : "Gross"} ${formatMMK(profitSummary.grossProfit, false)} − ${isMy ? "စရိတ်" : "Exp"} ${formatMMK(profitSummary.expenses, false)}`}
          </div>
        </Card>

        <Card
          interactive
          onClick={() => onNavigateSection("groceryPurchases")}
          className="p-4 rounded-2xl border border-border bg-white dark:bg-bg-raised space-y-1.5"
        >
          <div className="text-[11px] font-semibold uppercase tracking-wider text-text-muted">
            {isMy ? "ကုန်ဝင်တန်ဖိုး" : "Stock In"}
          </div>
          <div className="text-xl font-bold font-mono tabular-nums text-text-primary">
            {loadingSummary ? "..." : formatMMK(totalPurchasesAmount)}
          </div>
          <div className="text-[11px] text-text-muted">
            {isMy ? "နေ့စဉ် ကုန်ဝင်စုစုပေါင်း" : "Daily purchase cost"}
          </div>
        </Card>

        <Card
          interactive
          onClick={() => onNavigateSection("groceryGeneralCost", isDateValid ? selectedDate : undefined)}
          className="p-4 rounded-2xl border border-border bg-white dark:bg-bg-raised space-y-1.5"
        >
          <div className="text-[11px] font-semibold uppercase tracking-wider text-text-muted">
            {isMy ? "ဆိုင်အသုံးစရိတ်" : "Expenses"}
          </div>
          <div className="text-xl font-bold font-mono tabular-nums text-rose-600 dark:text-rose-400">
            {loadingSummary ? "..." : formatMMK(profitSummary.expenses)}
          </div>
          <div className="text-[11px] text-text-muted">
            {isMy ? "ဆိုင်လုပ်ငန်း အသုံးစရိတ်" : "Store operational expenses"}
          </div>
        </Card>
      </div>

      {/* Collapsible Money Check Card */}
      <section
        className={`rounded-2xl border border-border bg-white dark:bg-bg-raised overflow-hidden ${
          loadingSummary ? "opacity-60 transition-opacity" : ""
        }`}
      >
        <button
          type="button"
          onClick={() => setMoneyCheckOpen((v) => !v)}
          className="w-full px-5 py-3.5 flex items-center justify-between text-left hover:bg-bg-subtle/40 transition-colors cursor-pointer"
        >
          <div className="flex items-center gap-2.5">
            <span className="text-xs font-bold uppercase tracking-wider text-text-primary">
              {isMy ? "ငွေစစ်ဆေးချက်" : "Money Check"}
            </span>
            <span
              className={`text-[11px] font-mono tabular-nums font-bold px-2.5 py-0.5 rounded-md border ${getToneBadgeClass(netTone)}`}
            >
              {loadingSummary
                ? "..."
                : formatMoneyDiffStatus(
                    moneyCheckSummary.netDiff,
                    moneyCheckSummary.isOverallPending,
                    isMy,
                  )}
            </span>
          </div>
          <ChevronDownIcon
            className={`w-4 h-4 text-text-muted transition-transform duration-150 ${
              moneyCheckOpen ? "rotate-180" : ""
            }`}
          />
        </button>

        {moneyCheckOpen && (
          <div className="border-t border-border/70 p-4">
            <MoneyCheckDetails
              summary={moneyCheckSummary}
              cashVouchers={cashVouchers}
              isMy={isMy}
              layout="grid"
              defaultSectionsOpen={true}
              onOpenMoney={() =>
                onNavigateSection("groceryGeneralCost", isDateValid ? selectedDate : undefined)
              }
            />
          </div>
        )}
      </section>

      {/* Bottom 2 Columns: Stock Alerts (current stock) & Top 5 Selling (selectedDate) */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <section className="rounded-2xl border border-border bg-white dark:bg-bg-raised overflow-hidden flex flex-col">
          <div className="px-5 py-3.5 border-b border-border flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-xs font-bold uppercase tracking-wider text-text-primary">
                {isMy ? "လက်ကျန်နည်း/ပြတ် ကုန်ပစ္စည်းများ" : "Stock Alerts"}
              </h3>
              <span className="px-2 py-0.5 rounded-md text-[11px] font-mono tabular-nums font-semibold bg-bg-subtle border border-border text-text-secondary">
                {stockAlerts.length}
              </span>
              {outAlertCount > 0 && (
                <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-rose-500/10 text-rose-700 dark:text-rose-300 border border-rose-500/20">
                  {outAlertCount} Out
                </span>
              )}
              {lowAlertCount > 0 && (
                <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-amber-500/10 text-amber-800 dark:text-amber-300 border border-amber-500/20">
                  {lowAlertCount} Low
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => onNavigateSection("groceryInventory")}
              className="text-xs font-semibold text-brand hover:underline cursor-pointer shrink-0"
            >
              {isMy ? "အားလုံးကြည့်ရန် →" : "View Inventory →"}
            </button>
          </div>
          <div className="w-full overflow-x-auto flex-1">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-bg-subtle/60 border-b border-border text-[11px] uppercase tracking-wider text-text-muted">
                  <th className="w-10 text-center py-2.5 px-3 font-semibold">#</th>
                  <th className="py-2.5 px-3 font-semibold">Product</th>
                  <th className="text-right py-2.5 px-3 font-semibold">In Stock</th>
                  <th className="text-center py-2.5 px-3 font-semibold w-20">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {stockAlerts.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="text-center py-8 text-text-muted">
                      All products are well-stocked.
                    </td>
                  </tr>
                ) : (
                  stockAlerts.map((item, idx) => (
                    <tr key={item.product_id} className="hover:bg-bg-subtle/40 transition-colors">
                      <td className="text-center font-mono tabular-nums text-text-muted py-2.5 px-3">
                        {idx + 1}
                      </td>
                      <td className="font-medium text-text-primary leading-snug py-2.5 px-3">
                        {item.product_name}
                      </td>
                      <td className="text-right font-mono tabular-nums text-text-secondary py-2.5 px-3 whitespace-nowrap">
                        {item.boxes_in_stock} {isMy ? "ဖာ" : "Box"} + {item.pieces_in_stock} {isMy ? "ခု" : "Pc"}
                      </td>
                      <td className="text-center py-2.5 px-3">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-bold border ${
                            item.alertType === "OUT"
                              ? "bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/20"
                              : "bg-amber-500/10 text-amber-800 dark:text-amber-300 border-amber-500/20"
                          }`}
                        >
                          {item.alertType === "OUT" ? "Out" : "Low"}
                        </span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>

        <section className="rounded-2xl border border-border bg-white dark:bg-bg-raised overflow-hidden flex flex-col">
          <div className="px-5 py-3.5 border-b border-border flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-text-primary">
                {isTodaySelected
                  ? isMy
                    ? "ယနေ့ အရောင်းရဆုံး ၅ မျိုး"
                    : "Top 5 Selling"
                  : isMy
                  ? `${selectedDate} အရောင်းရဆုံး ၅ မျိုး`
                  : `Top 5 Selling (${selectedDate})`}
              </h3>
            </div>
            <button
              type="button"
              onClick={() => onNavigateSection("grocerySales")}
              className="text-xs font-semibold text-brand hover:underline cursor-pointer shrink-0"
            >
              {isMy ? "အရောင်းမှတ်တမ်း →" : "Sales History →"}
            </button>
          </div>
          <div className="w-full overflow-x-auto flex-1">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-bg-subtle/60 border-b border-border text-[11px] uppercase tracking-wider text-text-muted">
                  <th className="w-10 text-center py-2.5 px-3 font-semibold">#</th>
                  <th className="py-2.5 px-3 font-semibold">Product</th>
                  <th className="text-right py-2.5 px-3 font-semibold">Qty Sold</th>
                  <th className="text-right py-2.5 px-3 font-semibold">Revenue</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {loadingSummary ? (
                  <tr>
                    <td colSpan={4} className="text-center py-8 text-text-muted">
                      {isMy ? "ဒေတာ ရယူနေပါသည်..." : "Loading..."}
                    </td>
                  </tr>
                ) : top5Selling.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="text-center py-8 text-text-muted">
                      {isTodaySelected
                        ? isMy
                          ? "ယနေ့ အရောင်းမှတ်တမ်း မရှိသေးပါ"
                          : "No sales recorded today yet."
                        : isMy
                        ? `${selectedDate} အတွက် အရောင်းမှတ်တမ်း မရှိပါ`
                        : `No sales recorded for ${selectedDate}.`}
                    </td>
                  </tr>
                ) : (
                  top5Selling.map((row, idx) => {
                    const sharePct =
                      topSellingMaxRevenue > 0
                        ? Math.max(6, Math.round((row.revenue / topSellingMaxRevenue) * 100))
                        : 0;
                    return (
                      <tr key={row.name} className="hover:bg-bg-subtle/40 transition-colors">
                        <td className="text-center py-2.5 px-3">
                          <span
                            className={`inline-flex items-center justify-center w-5 h-5 rounded-md text-[11px] font-mono tabular-nums font-bold ${
                              idx === 0
                                ? "bg-brand/15 text-brand"
                                : "bg-bg-subtle text-text-muted"
                            }`}
                          >
                            {idx + 1}
                          </span>
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="font-medium text-text-primary leading-snug">
                            {row.name}
                          </div>
                          {sharePct > 0 && (
                            <div className="mt-1 h-1 w-full max-w-[160px] rounded-full bg-bg-subtle overflow-hidden">
                              <div
                                className="h-full rounded-full bg-brand/70"
                                style={{ width: `${sharePct}%` }}
                              />
                            </div>
                          )}
                        </td>
                        <td className="text-right font-mono tabular-nums text-text-secondary py-2.5 px-3 whitespace-nowrap">
                          {row.boxes} {isMy ? "ဖာ" : "Box"} + {row.pieces} {isMy ? "ခု" : "Pc"}
                        </td>
                        <td className="text-right font-mono tabular-nums font-semibold text-brand py-2.5 px-3 whitespace-nowrap">
                          {formatMMK(row.revenue)}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  );
}
