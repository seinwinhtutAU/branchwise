import React, { useState, useEffect, useMemo, useCallback, useRef } from "react";
import type { Session } from "@renderer/lib/auth";
import { useToast } from "@renderer/lib/useToast";
import { Button } from "@renderer/components/ui/Button";
import { Card } from "@renderer/components/ui/Card";
import { Pagination } from "@renderer/components/ui/Pagination";
import { Spinner } from "@renderer/components/ui/Spinner";
import {
  PlusIcon,
  TrashIcon,
  RefreshIcon,
  SearchIcon,
  CheckIcon,
  PencilIcon,
  UploadIcon,
  HistoryIcon,
  ChevronDownIcon,
} from "@renderer/components/ui/icons";
import { resolveGroceryImageUrl } from "./resolveGroceryImageUrl";
import { XIcon } from "./mobile/mobileIcons";
import {
  extractGroceryErrorMessage,
  getGroceryApiBaseUrl,
  getSubmissionIdempotencyKey,
  invalidateGroceryOfflineCaches,
} from "./groceryApi";
import { formatGrocerySaleNo } from "./groceryNumbering";
import {
  BILL_LIST,
  DEFAULT_GROCERY_BRANCH_ID,
} from "./groceryConstants";
import {
  buildMoneyCheckSummary,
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
import { getLocalTodayString, isValidDateString } from "./mobile/dateUtils";

export { BILL_LIST };

function CameraIcon({ className = "w-4 h-4" }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M3 9a2 2 0 012-2h.93a2 2 0 001.664-.89l.812-1.22A2 2 0 0110.07 4h3.86a2 2 0 011.664.89l.812 1.22A2 2 0 0018.07 7H19a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2V9z" />
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M15 13a3 3 0 11-6 0 3 3 0 016 0z" />
    </svg>
  );
}

export function formatMoneyKs(amount: number | string | null | undefined): string {
  if (amount == null || amount === "") return "0 MMK";
  const num = typeof amount === "string" ? parseFloat(amount.replace(/,/g, "")) : amount;
  if (isNaN(num)) return "0 MMK";
  return `${Math.round(num).toLocaleString()} MMK`;
}

export interface DailyClosingItem {
  id: number;
  branch_id: string;
  closing_date: string;
  operator_name: string | null;
  starting_cash?: number;
  cash_breakdown: Record<string, number>;
  cash_total: number;
  online_breakdown: Record<string, number>;
  online_total: number;
  total_counted: number;
  system_cash_sales: number;
  system_online_sales: number;
  system_total_sales: number;
  cash_expenses: number;
  online_expenses: number;
  total_expenses: number;
  expected_cash: number;
  cash_difference: number;
  online_difference: number;
  total_difference: number;
  notes: string | null;
  created_at: string;
}

export interface ClosingPreviewData {
  closing_date: string;
  branch_id: string;
  system_cash_sales: number;
  system_online_sales: number;
  system_online_by_method: Record<string, number>;
  system_total_sales: number;
  cash_expenses: number;
  online_expenses: number;
  online_expenses_by_method?: Record<string, number>;
  total_expenses: number;
  expected_cash_drawer: number;
}

export interface GeneralCostItem {
  id: number;
  branch_id: string;
  cost_date: string;
  category: string;
  amount: number;
  payment_method: string;
  description: string | null;
  operator_name: string | null;
  image_url: string | null;
  image_urls: string[];
  created_at: string;
}

const CLOSINGS_PAGE_SIZE = 6;

interface GroceryGeneralCostPageProps {
  session: Session | null;
  branchId?: string;
  paymentMethods?: any[];
  onPaymentMethodCreated?: (method: any) => void;
  onPaymentMethodDeleted?: (methodName: string) => void;
  initialDate?: string;
  sales?: any[];
}

export function GroceryGeneralCostPage({
  session,
  branchId = DEFAULT_GROCERY_BRANCH_ID,
  paymentMethods: propPaymentMethods = [],
  onPaymentMethodCreated,
  onPaymentMethodDeleted,
  initialDate,
  sales = [],
}: GroceryGeneralCostPageProps): React.JSX.Element {
  const showToast = useToast();
  const closingSubmitKeyRef = useRef<{ signature: string; key: string } | null>(null);
  const expenseSubmitKeyRef = useRef<{ signature: string; key: string } | null>(null);
  const apiBaseUrl = getGroceryApiBaseUrl();

  // ==========================================
  // PAYMENT METHODS STATE (no hardcoded brands)
  // ==========================================
  const [availableMethods, setAvailableMethods] = useState<string[]>(["Cash"]);

  useEffect(() => {
    if (propPaymentMethods.length > 0) {
      const names = propPaymentMethods
        .map((pm: any) => (typeof pm === "string" ? pm : pm?.name))
        .filter(Boolean);
      setAvailableMethods(Array.from(new Set(["Cash", ...names])));
      return;
    }

    const controller = new AbortController();
    (async () => {
      try {
        const res = await fetch(`${apiBaseUrl}/api/grocery/payment-methods`, {
          headers: session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {},
          signal: controller.signal,
        });
        if (res.ok) {
          const data = await res.json();
          const names = data.map((pm: any) => (typeof pm === "string" ? pm : pm.name)).filter(Boolean);
          setAvailableMethods(Array.from(new Set(["Cash", ...names])));
        }
      } catch (err: unknown) {
        if ((err as { name?: string })?.name === "AbortError") return;
      }
    })();
    return () => controller.abort();
  }, [apiBaseUrl, session?.access_token, propPaymentMethods]);

  // Non-cash payment methods (amount input only)
  const nonCashMethods = useMemo(() => {
    return availableMethods.filter((m) => m.toLowerCase().trim() !== "cash");
  }, [availableMethods]);

  // Add Custom Payment Method State & Handler
  const [isAddPaymentModalOpen, setIsAddPaymentModalOpen] = useState(false);
  const [newPaymentName, setNewPaymentName] = useState("");
  const [isAddingPayment, setIsAddingPayment] = useState(false);

  const handleAddPaymentMethod = async (e: React.FormEvent) => {
    e.preventDefault();
    const nameClean = newPaymentName.trim();
    if (!nameClean || isAddingPayment) return;

    setIsAddingPayment(true);
    try {
      const res = await fetch(`${apiBaseUrl}/api/grocery/payment-methods`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}),
        },
        body: JSON.stringify({ name: nameClean }),
      });
      if (res.ok) {
        const created = await res.json();
        invalidateGroceryOfflineCaches();
        const createdName = typeof created === "string" ? created : created.name || nameClean;
        setAvailableMethods((prev) => {
          if (prev.some((p) => p.toLowerCase() === createdName.toLowerCase())) {
            return prev;
          }
          return [...prev, createdName];
        });
        setOtherPaymentAmounts((prev) => ({
          ...prev,
          [createdName]: 0,
        }));
        if (onPaymentMethodCreated) {
          onPaymentMethodCreated(created);
        }
        showToast("success", `Payment method "${createdName}" added successfully.`);
        setNewPaymentName("");
        setIsAddPaymentModalOpen(false);
      } else {
        const errData = await res.json().catch(() => ({}));
        showToast("error", extractGroceryErrorMessage(errData, "Failed to add payment method"));
      }
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : "Error adding payment method");
    } finally {
      setIsAddingPayment(false);
    }
  };

  const [deletingPaymentName, setDeletingPaymentName] = useState<string | null>(null);
  const [clearingAll, setClearingAll] = useState(false);
  const [deletingExpenseId, setDeletingExpenseId] = useState<number | null>(null);

  const handleDeletePaymentMethod = async (methodName: string, e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (deletingPaymentName) return;
    const cleanName = methodName.trim();
    if (cleanName.toLowerCase() === "cash") {
      showToast("error", "Default payment method 'Cash' cannot be deleted.");
      return;
    }
    if (!window.confirm(`Delete payment method "${cleanName}"? This will remove it from active options.`)) {
      return;
    }
    setDeletingPaymentName(cleanName);
    try {
      const res = await fetch(`${apiBaseUrl}/api/grocery/payment-methods/${encodeURIComponent(cleanName)}`, {
        method: "DELETE",
        headers: session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {},
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(extractGroceryErrorMessage(errData, "Failed to delete payment method"));
      }
      invalidateGroceryOfflineCaches();
      setAvailableMethods((prev) => prev.filter((m) => m.toLowerCase().trim() !== cleanName.toLowerCase()));
      setOtherPaymentAmounts((prev) => {
        const next = { ...prev };
        delete next[cleanName];
        return next;
      });
      onPaymentMethodDeleted?.(cleanName);
      showToast("success", `Payment method "${cleanName}" deleted.`);
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : "Error deleting payment method");
    } finally {
      setDeletingPaymentName(null);
    }
  };

  // ==========================================
  // PAYMENT COUNT STATE
  // ==========================================
  const [closings, setClosings] = useState<DailyClosingItem[]>([]);
  const [closingsLoading, setClosingsLoading] = useState(false);
  const [savingClosing, setSavingClosing] = useState(false);

  // Counter Form (Live on left panel - No staff input!)
  const [countDate, setCountDate] = useState(() =>
    initialDate && isValidDateString(initialDate) ? initialDate : getLocalTodayString()
  );
  useEffect(() => {
    if (initialDate && isValidDateString(initialDate)) {
      setCountDate(initialDate);
    }
  }, [initialDate]);
  const [countNotes, setCountNotes] = useState("");
  const [startingDrawerCashStr, setStartingDrawerCashStr] = useState<string>("0");
  
  // [1] Cash Bills
  const [billQty, setBillQty] = useState<Record<string, number>>(() => {
    const init: Record<string, number> = {};
    BILL_LIST.forEach((b) => {
      init[String(b)] = 0;
    });
    return init;
  });

  // [2] Other Payment Methods Amounts
  const [otherPaymentAmounts, setOtherPaymentAmounts] = useState<Record<string, number>>({});

  const [previewData, setPreviewData] = useState<ClosingPreviewData | null>(null);

  // Unified Records History Visibility & Filters & Pagination
  const [showClosingHistory, setShowClosingHistory] = useState(false);
  const [closingSearch, setClosingSearch] = useState("");
  const [closingDateMode, setClosingDateMode] = useState<"ALL" | "TODAY" | "SINGLE" | "RANGE">("ALL");
  const [closingSingleDate, setClosingSingleDate] = useState(() => getLocalTodayString());
  const [closingStartDate, setClosingStartDate] = useState(() => getLocalTodayString());
  const [closingEndDate, setClosingEndDate] = useState(() => getLocalTodayString());
  const [closingPage, setClosingPage] = useState(1);

  // Card expansion state (by record date)
  const [expandedRecordDates, setExpandedRecordDates] = useState<string[]>([]);

  const toggleRecordDate = (date: string) => {
    setExpandedRecordDates((prev) =>
      prev.includes(date) ? prev.filter((d) => d !== date) : [...prev, date]
    );
  };

  // Reset pagination when filters change
  useEffect(() => {
    setClosingPage(1);
  }, [closingSearch, closingDateMode, closingSingleDate, closingStartDate, closingEndDate]);

  // ==========================================
  // EXPENSES STATE (No staff input!)
  // ==========================================
  const [expenses, setExpenses] = useState<GeneralCostItem[]>([]);
  const [expensesLoading, setExpensesLoading] = useState(false);
  const [addingExpense, setAddingExpense] = useState(false);

  // Edit expense state
  const [editingExpenseId, setEditingExpenseId] = useState<number | null>(null);
  const [isExpenseModalOpen, setIsExpenseModalOpen] = useState(false);

  // Quick Add / Edit Expense Form
  const [expDate, setExpDate] = useState(() => getLocalTodayString());
  const [expItem, setExpItem] = useState("");
  const [expAmount, setExpAmount] = useState("");
  const [expMethod, setExpMethod] = useState("Cash");

  // Keep expense date synchronized with selected countDate
  useEffect(() => {
    setExpDate(countDate);
  }, [countDate]);

  // Expense Photo Modal State (Matching GroceryPosSystem standard photo modal)
  const [activePhotoExpense, setActivePhotoExpense] = useState<GeneralCostItem | null>(null);
  const [photoPreviewIndex, setPhotoPreviewIndex] = useState(0);
  const [photoUploading, setPhotoUploading] = useState(false);
  const [photoActionLoading, setPhotoActionLoading] = useState(false);
  const [photoErrorMessage, setPhotoErrorMessage] = useState<string | null>(null);
  const photoFileInputRef = useRef<HTMLInputElement>(null);

  // ==========================================
  // API FETCHERS (with AbortController & sequence guards)
  // ==========================================
  const closingsSeqRef = useRef(0);
  const expensesSeqRef = useRef(0);
  const previewSeqRef = useRef(0);

  const fetchClosings = useCallback(async (signal?: AbortSignal) => {
    const seq = ++closingsSeqRef.current;
    setClosingsLoading(true);
    try {
      const res = await fetch(
        `${apiBaseUrl}/api/grocery/daily-closings?branch_id=${branchId}`,
        {
          headers: session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {},
          signal,
        }
      );
      if (res.ok && seq === closingsSeqRef.current) {
        const data = await res.json();
        setClosings(data);
      }
    } catch (err: unknown) {
      if ((err as { name?: string })?.name === "AbortError") return;
      console.error("Failed to fetch closings", err);
    } finally {
      if (seq === closingsSeqRef.current) {
        setClosingsLoading(false);
      }
    }
  }, [apiBaseUrl, branchId, session?.access_token]);

  const fetchExpenses = useCallback(async (signal?: AbortSignal) => {
    const seq = ++expensesSeqRef.current;
    setExpensesLoading(true);
    try {
      const res = await fetch(
        `${apiBaseUrl}/api/grocery/general-costs?branch_id=${branchId}`,
        {
          headers: session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {},
          signal,
        }
      );
      if (res.ok && seq === expensesSeqRef.current) {
        const data = await res.json();
        setExpenses(data);
      }
    } catch (err: unknown) {
      if ((err as { name?: string })?.name === "AbortError") return;
      console.error("Failed to fetch expenses", err);
    } finally {
      if (seq === expensesSeqRef.current) {
        setExpensesLoading(false);
      }
    }
  }, [apiBaseUrl, branchId, session?.access_token]);

  const fetchClosingPreview = useCallback(async (dateStr: string, signal?: AbortSignal) => {
    const seq = ++previewSeqRef.current;
    try {
      const res = await fetch(
        `${apiBaseUrl}/api/grocery/closings/preview?branch_id=${branchId}&closing_date=${dateStr}`,
        {
          headers: session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {},
          signal,
        }
      );
      if (res.ok && seq === previewSeqRef.current) {
        const data: ClosingPreviewData = await res.json();
        setPreviewData(data);
      }
    } catch (err: unknown) {
      if ((err as { name?: string })?.name === "AbortError") return;
      console.error("Failed to fetch closing preview", err);
    }
  }, [apiBaseUrl, branchId, session?.access_token]);

  useEffect(() => {
    const controller = new AbortController();
    fetchClosings(controller.signal);
    fetchExpenses(controller.signal);
    return () => controller.abort();
  }, [fetchClosings, fetchExpenses]);

  useEffect(() => {
    if (!countDate || !isValidDateString(countDate)) {
      setPreviewData(null);
      return;
    }
    setPreviewData((prev) => (prev?.closing_date === countDate ? prev : null));
    const controller = new AbortController();
    fetchClosingPreview(countDate, controller.signal);
    return () => controller.abort();
  }, [countDate, fetchClosingPreview]);

  useEffect(() => {
    const onGlobalRefresh = () => {
      lastSyncKeyRef.current = "";
      fetchClosings();
      fetchExpenses();
      if (countDate && isValidDateString(countDate)) {
        fetchClosingPreview(countDate);
      }
    };
    window.addEventListener("grocery:refresh", onGlobalRefresh);
    return () => window.removeEventListener("grocery:refresh", onGlobalRefresh);
  }, [countDate, fetchClosings, fetchExpenses, fetchClosingPreview]);

  // ==========================================
  // PAYMENT COUNT CALCULATIONS
  // ==========================================
  const handleUpdateBillQty = (bill: number, qty: number) => {
    const validQty = Math.max(0, isNaN(qty) ? 0 : qty);
    setBillQty((prev) => ({
      ...prev,
      [String(bill)]: validQty,
    }));
  };

  const handleUpdateOtherAmount = (method: string, amount: number) => {
    const validAmt = Math.max(0, isNaN(amount) ? 0 : amount);
    setOtherPaymentAmounts((prev) => ({
      ...prev,
      [method]: validAmt,
    }));
  };

  const calculatedCashTotal = useMemo(() => {
    return BILL_LIST.reduce((acc, bill) => {
      const q = billQty[String(bill)] || 0;
      return acc + bill * q;
    }, 0);
  }, [billQty]);

  const calculatedOtherTotal = useMemo(() => {
    return Object.values(otherPaymentAmounts).reduce((acc, curr) => acc + (Number(curr) || 0), 0);
  }, [otherPaymentAmounts]);

  const startingCash = useMemo(() => {
    return Math.max(0, parseFloat(startingDrawerCashStr.replace(/,/g, "")) || 0);
  }, [startingDrawerCashStr]);

  // Derived active existing closing for selected countDate (Single Source of Truth)
  const activeExistingClosing = useMemo(() => {
    return closings.find((c) => c.closing_date === countDate) || null;
  }, [closings, countDate]);

  const cashVouchers: CashVoucherEntry[] = useMemo(() => {
    const map = new Map<string, { paid: number; total: number }>();
    (sales || [])
      .filter(
        (s) =>
          extractRecordDate(s.sale_date, s.created_at) === countDate &&
          (s.payment_method || "Cash").toLowerCase().trim() === "cash"
      )
      .forEach((s) => {
        const paid = Number(s.paid_amount ?? 0);
        const total = Number(s.total_amount ?? paid);
        if (paid <= 0) return;
        const voucher =
          s.sale_order_no ||
          s.sale_no ||
          formatGrocerySaleNo(s.id, s.sale_date || s.created_at);
        const prev = map.get(voucher) || { paid: 0, total: 0 };
        map.set(voucher, { paid: prev.paid + paid, total: prev.total + total });
      });
    return Array.from(map.entries()).map(([sale_no, vals]) => ({
      sale_no,
      paid_amount: vals.paid,
      total_amount: vals.total,
    }));
  }, [sales, countDate]);

  const activePreview =
    previewData && previewData.closing_date === countDate ? previewData : null;

  const digitalExpensesByMethod = useMemo(() => {
    const map: Record<string, number> = {};
    if (activePreview?.online_expenses_by_method) {
      Object.entries(activePreview.online_expenses_by_method).forEach(([k, v]) => {
        map[k] = Number(v || 0);
      });
    } else {
      expenses
        .filter((e) => e.cost_date === countDate && (e.payment_method || "").toLowerCase().trim() !== "cash")
        .forEach((e) => {
          const m = e.payment_method || "Other";
          map[m] = (map[m] || 0) + (Number(e.amount) || 0);
        });
    }
    return map;
  }, [activePreview, expenses, countDate]);

  const moneyCheckSummary = useMemo(() => {
    return buildMoneyCheckSummary({
      hasSavedClosing: Boolean(activeExistingClosing),
      startingCash,
      systemCashSales: activePreview?.system_cash_sales || 0,
      systemOnlineSales: activePreview?.system_online_sales || 0,
      systemOnlineByMethod: activePreview?.system_online_by_method || {},
      cashExpenses: activePreview?.cash_expenses || 0,
      onlineExpenses: activePreview?.online_expenses || 0,
      onlineExpensesByMethod: digitalExpensesByMethod,
      actualCash: calculatedCashTotal,
      actualOnline: calculatedOtherTotal,
      actualOnlineByMethod: otherPaymentAmounts,
      availableMethods,
    });
  }, [
    activeExistingClosing,
    startingCash,
    activePreview,
    calculatedCashTotal,
    calculatedOtherTotal,
    digitalExpensesByMethod,
    otherPaymentAmounts,
    availableMethods,
  ]);

  const isPendingCount = moneyCheckSummary.isOverallPending;
  const overallTone = getMoneyDiffTone(moneyCheckSummary.netDiff, moneyCheckSummary.isOverallPending);

  const lastSyncKeyRef = useRef<string>("");

  const handleClearCount = useCallback(() => {
    const resetBills: Record<string, number> = {};
    BILL_LIST.forEach((b) => {
      resetBills[String(b)] = 0;
    });
    setBillQty(resetBills);
    const resetOther: Record<string, number> = {};
    nonCashMethods.forEach((m) => {
      resetOther[m] = 0;
    });
    setOtherPaymentAmounts(resetOther);
    setStartingDrawerCashStr("0");
    setCountNotes("");
  }, [nonCashMethods]);

  const lastClearedBackupRef = useRef<{
    date: string;
    bills: Record<string, number>;
    other: Record<string, number>;
    startingCash: string;
    notes: string;
    expenses: GeneralCostItem[];
  } | null>(null);
  const [hasBackup, setHasBackup] = useState(false);
  const [restoring, setRestoring] = useState(false);

  const canRestore = Boolean(
    (hasBackup && lastClearedBackupRef.current?.date === countDate) ||
    activeExistingClosing
  );

  const handleClearAll = async () => {
    if (clearingAll) return;
    const expensesForDate = expenses.filter((e) => e.cost_date === countDate);

    if (expensesForDate.length > 0) {
      const confirmDelete = window.confirm(
        `Are you sure you want to clear all count inputs and delete ${expensesForDate.length} expense(s) for ${countDate}? This cannot be undone.`
      );
      if (!confirmDelete) return;
    }

    setClearingAll(true);
    try {
      // Save backup before mutating UI or deleting expenses
      lastClearedBackupRef.current = {
        date: countDate,
        bills: { ...billQty },
        other: { ...otherPaymentAmounts },
        startingCash: startingDrawerCashStr,
        notes: countNotes,
        expenses: [...expensesForDate],
      };
      setHasBackup(true);

      if (expensesForDate.length > 0) {
        try {
          const results = await Promise.all(
            expensesForDate.map((exp) =>
              fetch(`${apiBaseUrl}/api/grocery/general-costs/${exp.id}`, {
                method: "DELETE",
                headers: session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {},
              })
            )
          );
          const failed = results.find((r) => !r.ok);
          if (failed) {
            throw new Error("Some expenses could not be deleted");
          }
          invalidateGroceryOfflineCaches();
          setExpenses((prev) => prev.filter((e) => e.cost_date !== countDate));
          showToast("info", `Deleted ${expensesForDate.length} expense(s) and cleared inputs for ${countDate}`);
        } catch (err: unknown) {
          showToast("error", err instanceof Error ? err.message : "Failed to delete expenses during clear all");
          return;
        }
      } else {
        showToast("info", `Cleared all inputs for ${countDate}`);
      }

      handleClearCount();
      if (countDate && isValidDateString(countDate)) {
        fetchClosingPreview(countDate);
      }
    } finally {
      setClearingAll(false);
    }
  };

  const handleRestore = async () => {
    if (restoring) return;
    setRestoring(true);
    try {
      const backup = lastClearedBackupRef.current;
      if (backup && backup.date === countDate) {
        setBillQty(backup.bills);
        setOtherPaymentAmounts(backup.other);
        setStartingDrawerCashStr(backup.startingCash);
        setCountNotes(backup.notes);

        if (backup.expenses && backup.expenses.length > 0) {
          for (const exp of backup.expenses) {
            const restoreRes = await fetch(`${apiBaseUrl}/api/grocery/general-costs`, {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}),
              },
              body: JSON.stringify({
                branch_id: branchId,
                cost_date: exp.cost_date,
                category: exp.category || "Expense",
                amount: exp.amount,
                payment_method: exp.payment_method || "Cash",
                description: exp.description || exp.category || "",
                operator_name: exp.operator_name || session?.user?.email || null,
                image_url: exp.image_url || null,
                image_urls: exp.image_urls || [],
              }),
            });
            if (!restoreRes.ok) {
              const errBody = await restoreRes.json().catch(() => ({}));
              throw new Error(extractGroceryErrorMessage(errBody, "Failed to restore expense"));
            }
          }
          invalidateGroceryOfflineCaches();
          await fetchExpenses();
        }
        lastClearedBackupRef.current = null;
        setHasBackup(false);
        showToast("success", `Restored inputs and ${backup.expenses.length} expense(s)`);
      } else if (activeExistingClosing) {
        setStartingDrawerCashStr(
          activeExistingClosing.starting_cash ? activeExistingClosing.starting_cash.toString() : "0"
        );
        setCountNotes(activeExistingClosing.notes || "");
        const newBills: Record<string, number> = {};
        BILL_LIST.forEach((b) => {
          newBills[String(b)] = activeExistingClosing.cash_breakdown?.[String(b)] || 0;
        });
        setBillQty(newBills);

        const newOther: Record<string, number> = {};
        nonCashMethods.forEach((m) => {
          newOther[m] = 0;
        });
        if (activeExistingClosing.online_breakdown) {
          Object.entries(activeExistingClosing.online_breakdown).forEach(([k, v]) => {
            const matchedMethod = nonCashMethods.find(
              (m) => m.toLowerCase().trim() === k.toLowerCase().trim()
            );
            newOther[matchedMethod || k] = Number(v) || 0;
          });
        }
        setOtherPaymentAmounts(newOther);
        await fetchExpenses();
        showToast("info", `Restored saved closing data for ${countDate}`);
      }
      if (countDate && isValidDateString(countDate)) {
        fetchClosingPreview(countDate);
      }
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : "Failed to restore data");
    } finally {
      setRestoring(false);
    }
  };

  // Date-Driven Reactive Synchronization: Auto-load existing closing or clear for new count
  useEffect(() => {
    const existing = closings.find((c) => c.closing_date === countDate) || null;
    const syncKey = `${countDate}_${existing ? `${existing.id}_${existing.cash_total}_${existing.online_total}_${existing.starting_cash}` : "none"}`;
    if (lastSyncKeyRef.current === syncKey) return;
    lastSyncKeyRef.current = syncKey;

    if (existing) {
      setStartingDrawerCashStr(existing.starting_cash ? existing.starting_cash.toString() : "0");
      setCountNotes(existing.notes || "");
      const newBills: Record<string, number> = {};
      BILL_LIST.forEach((b) => {
        newBills[String(b)] = existing.cash_breakdown?.[String(b)] || 0;
      });
      setBillQty(newBills);

      const newOther: Record<string, number> = {};
      nonCashMethods.forEach((m) => {
        newOther[m] = 0;
      });
      if (existing.online_breakdown) {
        Object.entries(existing.online_breakdown).forEach(([k, v]) => {
          const matchedMethod = nonCashMethods.find(
            (m) => m.toLowerCase().trim() === k.toLowerCase().trim()
          );
          newOther[matchedMethod || k] = Number(v) || 0;
        });
      }
      setOtherPaymentAmounts(newOther);
    } else {
      handleClearCount();
    }
  }, [countDate, closings, nonCashMethods, handleClearCount]);

  // Start Editing a Closing Record from History (Simply sets countDate and navigates)
  const handleStartEditClosing = (c: DailyClosingItem, e?: React.MouseEvent) => {
    e?.stopPropagation();
    setCountDate(c.closing_date);
    setShowClosingHistory(false);
    showToast("info", `Loaded closing record for ${c.closing_date}`);
  };

  const handleSaveCount = async () => {
    if (savingClosing) return;
    if (!countDate || !isValidDateString(countDate)) {
      showToast("error", "Please select a valid closing date.");
      return;
    }
    setSavingClosing(true);
    try {
      const targetExisting = closings.find((c) => c.closing_date === countDate);
      const payload = {
        branch_id: branchId,
        closing_date: countDate,
        operator_name: session?.user.email || null,
        starting_cash: startingCash,
        cash_breakdown: billQty,
        cash_total: calculatedCashTotal,
        online_breakdown: otherPaymentAmounts,
        online_total: calculatedOtherTotal,
        notes: countNotes.trim() || null,
        ...((targetExisting as any)?.version !== undefined ? { expected_version: (targetExisting as any).version } : {}),
      };
      const url = targetExisting
        ? `${apiBaseUrl}/api/grocery/daily-closings/${targetExisting.id}`
        : `${apiBaseUrl}/api/grocery/daily-closings`;
      const method = targetExisting ? "PUT" : "POST";

      const closingSubmitKey = targetExisting
        ? null
        : getSubmissionIdempotencyKey(closingSubmitKeyRef, payload);

      const res = await fetch(url, {
        method,
        headers: {
          "Content-Type": "application/json",
          ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}),
          ...(closingSubmitKey ? { "Idempotency-Key": closingSubmitKey } : {}),
        },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(extractGroceryErrorMessage(errData, "Failed to save daily closing record"));
      }
      closingSubmitKeyRef.current = null;

      const saved: DailyClosingItem = await res.json();
      invalidateGroceryOfflineCaches();
      setClosings((prev) => [saved, ...prev.filter((c) => c.id !== saved.id)]);
      showToast(
        "success",
        targetExisting
          ? `Closing count updated for ${countDate}.`
          : `Closing count saved for ${countDate}.`
      );
      setExpandedRecordDates((prev) => Array.from(new Set([saved.closing_date, ...prev])));
      fetchClosingPreview(countDate);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Error saving count";
      showToast("error", msg);
    } finally {
      setSavingClosing(false);
    }
  };

  // ==========================================
  // UNIFIED DAILY RECORDS (CLOSING + EXPENSES)
  // ==========================================
  const unifiedRecords = useMemo(() => {
    const map = new Map<string, { closing?: DailyClosingItem; expenses: GeneralCostItem[] }>();

    closings.forEach((c) => {
      const d = c.closing_date;
      if (!map.has(d)) map.set(d, { expenses: [] });
      map.get(d)!.closing = c;
    });

    expenses.forEach((e) => {
      const d = e.cost_date;
      if (!map.has(d)) map.set(d, { expenses: [] });
      map.get(d)!.expenses.push(e);
    });

    const dates = Array.from(map.keys()).sort((a, b) => b.localeCompare(a));

    return dates.map((date) => {
      const data = map.get(date)!;
      const closing = data.closing;
      const dayExpenses = data.expenses;

      let totalExpenses = 0;
      let cashExpenses = 0;
      let onlineExpenses = 0;
      dayExpenses.forEach((exp) => {
        const amt = Number(exp.amount) || 0;
        totalExpenses += amt;
        const pm = (exp.payment_method || "Cash").toLowerCase().trim();
        if (pm === "cash") {
          cashExpenses += amt;
        } else {
          onlineExpenses += amt;
        }
      });

      const totalCounted = closing ? Number(closing.total_counted || 0) : 0;
      const cashTotal = closing ? Number(closing.cash_total || 0) : 0;
      const onlineTotal = closing ? Number(closing.online_total || 0) : 0;
      const diff = closing ? Number(closing.total_difference ?? closing.cash_difference ?? 0) : null;
      const totalExpected = closing
        ? Number(closing.starting_cash || 0) +
          Number(closing.system_total_sales || 0) -
          Number(closing.total_expenses || 0)
        : 0;
      const expectedCash = closing ? Number(closing.expected_cash || 0) : 0;
      const expectedOnline = closing
        ? Number(closing.system_online_sales || 0) - Number(closing.online_expenses || 0)
        : 0;

      return {
        date,
        closing,
        expenses: dayExpenses,
        totalCounted,
        cashTotal,
        onlineTotal,
        totalExpenses,
        cashExpenses,
        onlineExpenses,
        totalExpected,
        expectedCash,
        expectedOnline,
        diff,
        hasClosing: Boolean(closing),
      };
    });
  }, [closings, expenses]);

  // Filter Unified Records
  const todayStr = useMemo(() => getLocalTodayString(), []);
  const filteredUnifiedRecords = useMemo(() => {
    return unifiedRecords.filter((rec) => {
      if (closingDateMode === "TODAY" && rec.date !== todayStr) return false;
      if (closingDateMode === "SINGLE" && rec.date !== closingSingleDate) return false;
      if (closingDateMode === "RANGE") {
        if (closingStartDate && rec.date < closingStartDate) return false;
        if (closingEndDate && rec.date > closingEndDate) return false;
      }
      if (closingSearch.trim()) {
        const q = closingSearch.toLowerCase().trim();
        const dateMatch = rec.date.includes(q);
        const notesMatch = (rec.closing?.notes || "").toLowerCase().includes(q);
        const opMatch = (rec.closing?.operator_name || "").toLowerCase().includes(q);
        const expMatch = rec.expenses.some(
          (e) =>
            (e.description || "").toLowerCase().includes(q) ||
            (e.category || "").toLowerCase().includes(q) ||
            (e.payment_method || "").toLowerCase().includes(q) ||
            String(e.amount).includes(q)
        );
        if (!dateMatch && !notesMatch && !opMatch && !expMatch) return false;
      }
      return true;
    });
  }, [unifiedRecords, closingDateMode, todayStr, closingSingleDate, closingStartDate, closingEndDate, closingSearch]);

  const pagedUnifiedRecords = useMemo(() => {
    const start = (closingPage - 1) * CLOSINGS_PAGE_SIZE;
    return filteredUnifiedRecords.slice(start, start + CLOSINGS_PAGE_SIZE);
  }, [filteredUnifiedRecords, closingPage]);

  // ==========================================
  // EXPENSES CRUD & PHOTO HANDLERS
  // ==========================================
  const handleStartEditExpense = (item: GeneralCostItem) => {
    setEditingExpenseId(item.id);
    setExpDate(item.cost_date);
    setExpItem(item.description || item.category || "");
    setExpAmount(String(item.amount));
    setExpMethod(item.payment_method || "Cash");
    setIsExpenseModalOpen(true);
  };

  const handleOpenAddExpenseModal = () => {
    setEditingExpenseId(null);
    setExpDate(countDate);
    setExpItem("");
    setExpAmount("");
    setExpMethod("Cash");
    setIsExpenseModalOpen(true);
  };

  const handleCancelEditExpense = () => {
    setEditingExpenseId(null);
    setExpItem("");
    setExpAmount("");
    setExpDate(countDate);
    setIsExpenseModalOpen(false);
  };

  const handleSaveExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    if (addingExpense) return;
    const finalAmount = parseFloat(expAmount);
    if (isNaN(finalAmount) || finalAmount <= 0) {
      showToast("error", "Please enter a valid expense amount");
      return;
    }
    if (!expItem.trim()) {
      showToast("error", "Please enter an expense item / note");
      return;
    }

    setAddingExpense(true);
    try {
      const editingExpense = editingExpenseId ? expenses.find((e) => e.id === editingExpenseId) : null;
      const payload = {
        branch_id: branchId,
        cost_date: expDate,
        category: expItem.trim(),
        amount: finalAmount,
        payment_method: expMethod.trim() || "Cash",
        description: expItem.trim(),
        operator_name: session?.user.email || null,
        ...((editingExpense as any)?.version !== undefined ? { expected_version: (editingExpense as any).version } : {}),
      };

      const url = editingExpenseId
        ? `${apiBaseUrl}/api/grocery/general-costs/${editingExpenseId}`
        : `${apiBaseUrl}/api/grocery/general-costs`;
      const method = editingExpenseId ? "PUT" : "POST";

      const expenseSubmitKey = editingExpenseId
        ? null
        : getSubmissionIdempotencyKey(expenseSubmitKeyRef, payload);

      const res = await fetch(url, {
        method,
        headers: {
          "Content-Type": "application/json",
          ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}),
          ...(expenseSubmitKey ? { "Idempotency-Key": expenseSubmitKey } : {}),
        },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(extractGroceryErrorMessage(errData, "Failed to record expense"));
      }
      expenseSubmitKeyRef.current = null;

      const saved: GeneralCostItem = await res.json();
      invalidateGroceryOfflineCaches();
      if (editingExpenseId) {
        setExpenses((prev) => prev.map((c) => (c.id === saved.id ? saved : c)));
        showToast("success", `Expense of ${formatMoneyKs(finalAmount)} updated.`);
        setEditingExpenseId(null);
      } else {
        setExpenses((prev) => [saved, ...prev]);
        showToast("success", `Expense of ${formatMoneyKs(finalAmount)} added.`);
      }
      setExpItem("");
      setExpAmount("");
      setIsExpenseModalOpen(false);
      fetchClosingPreview(countDate);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Error saving expense";
      showToast("error", msg);
    } finally {
      setAddingExpense(false);
    }
  };

  const handleDeleteExpense = async (costId: number, e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (deletingExpenseId === costId) return;
    if (!window.confirm("Delete this expense record? This cannot be undone.")) return;
    setDeletingExpenseId(costId);
    try {
      const res = await fetch(`${apiBaseUrl}/api/grocery/general-costs/${costId}`, {
        method: "DELETE",
        headers: session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {},
      });
      if (!res.ok) throw new Error("Failed to delete expense record");
      invalidateGroceryOfflineCaches();
      setExpenses((prev) => prev.filter((c) => c.id !== costId));
      if (editingExpenseId === costId) {
        handleCancelEditExpense();
      }
      showToast("success", "Expense deleted.");
      if (countDate && isValidDateString(countDate)) {
        fetchClosingPreview(countDate);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Error deleting expense";
      showToast("error", msg);
    } finally {
      setDeletingExpenseId(null);
    }
  };

  // Open Standard Photo Modal (matching GroceryPosSystem)
  const openPhotoModal = (item: GeneralCostItem, e?: React.MouseEvent) => {
    e?.stopPropagation();
    const urls = item.image_urls && item.image_urls.length > 0
      ? item.image_urls
      : item.image_url
      ? [item.image_url]
      : [];
    setActivePhotoExpense({
      ...item,
      image_urls: urls,
      image_url: item.image_url || (urls[0] ?? null),
    });
    setPhotoPreviewIndex(0);
    setPhotoErrorMessage(null);
  };

  // Upload Photo Files (Supports multiple files, identical to GroceryPosSystem)
  const handleUploadPhotoFiles = async (files: FileList | File[]) => {
    if (!activePhotoExpense || !files || files.length === 0) return;
    setPhotoUploading(true);
    setPhotoErrorMessage(null);
    try {
      let lastCover: string | null = activePhotoExpense.image_url;
      let lastUrls: string[] = [...(activePhotoExpense.image_urls || [])];

      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        if (!file.type.startsWith("image/")) continue;
        const formData = new FormData();
        formData.append("file", file);
        const res = await fetch(
          `${apiBaseUrl}/api/grocery/general-costs/${activePhotoExpense.id}/images`,
          {
            method: "POST",
            headers: session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {},
            body: formData,
          }
        );
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          throw new Error(extractGroceryErrorMessage(errData, "Failed to upload image"));
        }
        const data = await res.json();
        lastCover = data.image_url;
        lastUrls = data.image_urls || [data.image_url];
      }

      invalidateGroceryOfflineCaches();
      const updatedItem: GeneralCostItem = {
        ...activePhotoExpense,
        image_url: lastCover,
        image_urls: lastUrls,
      };
      setActivePhotoExpense(updatedItem);
      setPhotoPreviewIndex(Math.max(0, lastUrls.length - 1));
      setExpenses((prev) => prev.map((item) => (item.id === updatedItem.id ? updatedItem : item)));
      showToast("success", "Receipt photo(s) uploaded successfully.");
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Upload failed";
      setPhotoErrorMessage(msg);
      showToast("error", msg);
    } finally {
      setPhotoUploading(false);
      if (photoFileInputRef.current) photoFileInputRef.current.value = "";
    }
  };

  // Set Cover Photo (Identical to GroceryPosSystem)
  const handleSetCoverPhoto = async (url: string) => {
    if (!activePhotoExpense) return;
    setPhotoActionLoading(true);
    try {
      const res = await fetch(
        `${apiBaseUrl}/api/grocery/general-costs/${activePhotoExpense.id}/cover-image?image_url=${encodeURIComponent(url)}`,
        {
          method: "PUT",
          headers: session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {},
        }
      );
      if (!res.ok) throw new Error("Failed to set cover photo");
      const data = await res.json();
      invalidateGroceryOfflineCaches();
      const updatedItem: GeneralCostItem = {
        ...activePhotoExpense,
        image_url: data.image_url,
        image_urls: data.image_urls || activePhotoExpense.image_urls,
      };
      setActivePhotoExpense(updatedItem);
      setExpenses((prev) => prev.map((item) => (item.id === updatedItem.id ? updatedItem : item)));
      showToast("success", "Cover photo updated.");
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Error setting cover";
      showToast("error", msg);
    } finally {
      setPhotoActionLoading(false);
    }
  };

  // Delete Photo (Identical to GroceryPosSystem)
  const handleDeletePhoto = async (url: string) => {
    if (!activePhotoExpense) return;
    if (!window.confirm("Delete this photo? This cannot be undone.")) return;
    setPhotoActionLoading(true);
    try {
      const res = await fetch(
        `${apiBaseUrl}/api/grocery/general-costs/${activePhotoExpense.id}/images?image_url=${encodeURIComponent(url)}`,
        {
          method: "DELETE",
          headers: session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {},
        }
      );
      if (!res.ok) throw new Error("Failed to delete photo");
      const data = await res.json();
      invalidateGroceryOfflineCaches();
      const newUrls: string[] = (activePhotoExpense.image_urls || []).filter((u) => u !== url);
      const newCover = data.image_url || (newUrls[0] ?? null);
      const updatedItem: GeneralCostItem = {
        ...activePhotoExpense,
        image_url: newCover,
        image_urls: newUrls,
      };
      setActivePhotoExpense(updatedItem);
      setPhotoPreviewIndex((prev) => Math.max(0, Math.min(prev, newUrls.length - 1)));
      setExpenses((prev) => prev.map((item) => (item.id === updatedItem.id ? updatedItem : item)));
      showToast("success", "Photo deleted.");
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Error deleting photo";
      showToast("error", msg);
    } finally {
      setPhotoActionLoading(false);
    }
  };

  // Operational expenses recorded specifically for the selected countDate
  const expensesForCountDate = useMemo(() => {
    return expenses.filter((e) => e.cost_date === countDate);
  }, [expenses, countDate]);

  return (
    <div className="flex-1 flex flex-col overflow-hidden w-full h-full bg-slate-50/70 dark:bg-bg-base">
      <div className="flex-1 overflow-y-auto p-4 space-y-4 w-full">
        {/* Top Header Bar */}
        <div className="flex items-center justify-between gap-3 border-b border-border pb-3 flex-wrap">
          <div>
            <h2 className="text-lg font-bold text-text-primary tracking-tight">
              Money
            </h2>
            <p className="text-xs text-text-muted mt-0.5">
              Daily cash reconciliation, payment balance check & store operational expenses
            </p>
          </div>

          {/* Right Controls: Date Picker + History Button */}
          <div className="flex items-center gap-2.5 flex-wrap">
            <div className="flex items-center gap-1.5">
              <label className="text-text-muted text-[11px] font-semibold">Date:</label>
              <input
                type="date"
                value={countDate}
                onChange={(e) => setCountDate(e.target.value)}
                className="h-9 px-2.5 rounded-lg border border-border bg-bg-base font-mono tabular-nums text-xs text-text-primary focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand font-medium cursor-pointer"
              />
            </div>

            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => {
                lastSyncKeyRef.current = "";
                fetchClosings();
                fetchExpenses();
                if (countDate && isValidDateString(countDate)) {
                  fetchClosingPreview(countDate);
                }
              }}
              disabled={closingsLoading || expensesLoading}
              className="h-9 px-3 gap-1.5 text-xs font-semibold bg-bg-base hover:bg-bg-subtle text-text-primary border-border cursor-pointer"
              title="Refresh closings and expenses"
            >
              <RefreshIcon className="w-3.5 h-3.5 text-text-secondary" />
              <span>Refresh</span>
            </Button>

            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => setShowClosingHistory((prev) => !prev)}
              className="h-9 px-3 gap-1.5 text-xs font-semibold bg-bg-base hover:bg-bg-subtle text-text-primary border-border cursor-pointer font-mono tabular-nums"
            >
              <HistoryIcon className="w-3.5 h-3.5 text-text-secondary" />
              <span className="font-sans">{showClosingHistory ? "Back" : `History (${unifiedRecords.length})`}</span>
            </Button>
          </div>
        </div>

        {/* ======================================================== */}
        {/* VIEW 1: 2-COLUMN EC2-STYLE DAY CLOSING WORKFLOW          */}
        {/* ======================================================== */}
        {!showClosingHistory && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Left Column: Scrollable workflow (lg:col-span-7 xl:col-span-8) */}
            <div className="lg:col-span-7 xl:col-span-8 space-y-5">
              {/* SECTION 1: Cash Drawer */}
              <Card className="p-5 bg-bg-base border border-border rounded-2xl space-y-3.5">
                <div className="flex items-center justify-between border-b border-border/60 pb-2.5">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold text-text-primary">Cash Drawer</span>
                    <span className="text-[11px] text-text-muted font-medium">Physical Cash</span>
                  </div>
                  <span className="font-mono tabular-nums font-bold text-xs bg-bg-subtle text-text-primary px-2.5 py-1 rounded-lg border border-border">
                    Cash Total: {formatMoneyKs(calculatedCashTotal)}
                  </span>
                </div>

                {/* Starting Cash Input */}
                <div className="flex items-center justify-between p-3 rounded-xl border border-border bg-bg-subtle/50 text-xs">
                  <div>
                    <span className="font-bold text-text-primary block text-xs">Starting Cash</span>
                    <span className="text-[11px] text-text-muted">Starting change/cash in drawer</span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <input
                      type="number"
                      min="0"
                      step="any"
                      placeholder="0"
                      value={startingDrawerCashStr === "0" ? "" : startingDrawerCashStr}
                      onFocus={(e) => e.target.select()}
                      onChange={(e) => setStartingDrawerCashStr(e.target.value)}
                      className="w-32 h-9 px-2.5 text-right rounded-lg border border-border bg-bg-base font-mono tabular-nums text-xs font-bold text-text-primary focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                    />
                    <span className="text-xs text-text-muted font-mono font-medium">MMK</span>
                  </div>
                </div>

                {/* Cash Bills Table */}
                <div className="border border-border rounded-xl bg-bg-base overflow-hidden">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="bg-bg-subtle text-[11px] text-text-muted font-semibold border-b border-border">
                        <th className="w-32 text-left py-2.5 px-3">Bill</th>
                        <th className="w-28 text-center py-2.5 px-3">Pcs</th>
                        <th className="text-right py-2.5 px-3">Amount</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/40">
                      {[...BILL_LIST].reverse().map((bill) => {
                        const qty = billQty[String(bill)] || 0;
                        const subtotal = bill * qty;
                        return (
                          <tr key={bill} className="hover:bg-bg-subtle/30 transition-colors">
                            <td className="py-2 px-3 font-mono tabular-nums font-semibold text-xs text-text-primary">
                              {bill.toLocaleString()} MMK
                            </td>
                            <td className="py-2 px-3 text-center">
                              <input
                                type="number"
                                min="0"
                                placeholder="0"
                                value={qty === 0 ? "" : qty}
                                onFocus={(e) => e.target.select()}
                                onChange={(e) => handleUpdateBillQty(bill, parseInt(e.target.value) || 0)}
                                className="w-24 h-8 text-center rounded-lg border border-border bg-bg-base font-mono tabular-nums text-xs font-bold text-text-primary focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                              />
                            </td>
                            <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold text-xs text-text-secondary">
                              {formatMoneyKs(subtotal)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </Card>

              {/* SECTION 2: Digital Payments */}
              <Card className="p-5 bg-bg-base border border-border rounded-2xl space-y-3.5">
                <div className="flex items-center justify-between border-b border-border/60 pb-2.5">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold text-text-primary">Digital Payments</span>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => setIsAddPaymentModalOpen(true)}
                      className="h-7 px-2 text-[11px] font-semibold text-text-secondary hover:text-text-primary hover:bg-bg-subtle gap-1 rounded-lg cursor-pointer"
                    >
                      <PlusIcon className="w-3 h-3" />
                      <span>Manage</span>
                    </Button>
                  </div>
                  <span className="font-mono tabular-nums font-bold text-xs bg-bg-subtle text-text-primary px-2.5 py-1 rounded-lg border border-border">
                    Digital Total: {formatMoneyKs(calculatedOtherTotal)}
                  </span>
                </div>

                {/* Digital Methods Grid */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {nonCashMethods.length === 0 ? (
                    <div className="col-span-full text-xs text-text-muted italic py-2">
                      No digital payment methods configured. Click Manage to add one.
                    </div>
                  ) : (
                    nonCashMethods.map((method) => {
                      const currentAmt = otherPaymentAmounts[method] || 0;
                      const systemSalesForMethod = previewData?.system_online_by_method?.[method] || 0;

                      return (
                        <div
                          key={method}
                          className="p-3 rounded-xl border border-border bg-bg-subtle/40 space-y-2 relative group transition-colors"
                        >
                          <div className="flex items-center justify-between">
                            <span className="text-xs font-bold text-text-primary truncate">
                              {method}
                            </span>
                            <div className="flex items-center gap-1.5">
                              <span className="text-[11px] text-text-muted font-mono tabular-nums">
                                Sales: {formatMoneyKs(systemSalesForMethod)}
                              </span>
                              <button
                                type="button"
                                onClick={(e) => handleDeletePaymentMethod(method, e)}
                                title={`Delete ${method}`}
                                className="text-text-muted hover:text-rose-600 dark:hover:text-rose-400 transition-colors p-1 rounded-md hover:bg-rose-500/10 ml-0.5 cursor-pointer"
                              >
                                <TrashIcon className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <input
                              type="number"
                              min="0"
                              step="any"
                              placeholder="0"
                              value={currentAmt === 0 ? "" : currentAmt}
                              onFocus={(e) => e.target.select()}
                              onChange={(e) => handleUpdateOtherAmount(method, parseFloat(e.target.value) || 0)}
                              className="w-full h-9 px-2.5 text-right rounded-lg border border-border bg-bg-base font-mono tabular-nums text-xs font-bold text-text-primary focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                            />
                            <span className="text-[11px] text-text-muted font-mono font-medium">MMK</span>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </Card>

              {/* SECTION 3: Expenses (For Selected countDate) */}
              <Card className="p-5 bg-bg-base border border-border rounded-2xl space-y-3.5">
                <div className="flex items-center justify-between border-b border-border/60 pb-2.5">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold text-text-primary">Expenses</span>
                    <span className="text-[11px] text-text-muted font-mono tabular-nums">
                      ({expensesForCountDate.length} recorded for {countDate})
                    </span>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={handleOpenAddExpenseModal}
                    className="h-8 text-xs font-semibold px-3 gap-1.5 border-border text-text-primary hover:bg-bg-subtle cursor-pointer"
                  >
                    <PlusIcon className="w-3.5 h-3.5" />
                    <span>Add Expense</span>
                  </Button>
                </div>

                {/* Expenses Table for countDate */}
                <div className="border border-border rounded-xl bg-bg-base overflow-hidden">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="bg-bg-subtle text-[11px] text-text-muted font-semibold border-b border-border">
                        <th className="w-12 text-center py-2.5 px-2">Photo</th>
                        <th className="text-left py-2.5 px-3">Item / Note</th>
                        <th className="w-28 text-left py-2.5 px-3">Method</th>
                        <th className="w-32 text-right py-2.5 px-3">Amount</th>
                        <th className="w-20 text-center py-2.5 px-2">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {expensesForCountDate.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="py-8 text-center text-xs text-text-muted">
                            No store expenses recorded for {countDate}.
                          </td>
                        </tr>
                      ) : (
                        expensesForCountDate.map((exp) => (
                          <tr
                            key={exp.id}
                            className={`hover:bg-bg-subtle/40 transition-colors border-b border-border/40 last:border-b-0 ${
                              editingExpenseId === exp.id ? "bg-brand-subtle/20" : ""
                            }`}
                          >
                            <td className="py-2 px-2 text-center">
                              <button
                                type="button"
                                onClick={(e) => openPhotoModal(exp, e)}
                                title={exp.image_url ? "View receipt photo" : "Attach receipt photo"}
                                className="w-8 h-8 rounded-lg border border-border bg-bg-subtle hover:border-brand transition-colors overflow-hidden inline-flex items-center justify-center cursor-pointer group mx-auto"
                              >
                                {exp.image_url ? (
                                  <img
                                    src={resolveGroceryImageUrl(exp.image_url)}
                                    alt="Receipt"
                                    className="w-full h-full object-cover"
                                    onError={(e) => {
                                      (e.currentTarget as HTMLElement).style.display = "none";
                                    }}
                                  />
                                ) : (
                                  <CameraIcon className="w-3.5 h-3.5 text-text-muted group-hover:text-brand" />
                                )}
                              </button>
                            </td>
                            <td className="py-2 px-3 text-xs text-text-primary font-medium">
                              {exp.description || exp.category}
                            </td>
                            <td className="py-2 px-3 text-xs text-text-muted">
                              <span className="px-2 py-0.5 rounded-md bg-bg-subtle border border-border text-[11px] font-mono">
                                {exp.payment_method}
                              </span>
                            </td>
                            <td className="py-2 px-3 text-right font-mono tabular-nums text-xs font-semibold text-text-primary">
                              {formatMoneyKs(exp.amount)}
                            </td>
                            <td className="py-2 px-2 text-center">
                              <div className="flex items-center justify-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => handleStartEditExpense(exp)}
                                  className="w-8 h-8 rounded-lg text-text-muted hover:text-brand hover:bg-brand/10 transition-colors flex items-center justify-center cursor-pointer"
                                  title="Edit expense"
                                >
                                  <PencilIcon className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={(e) => handleDeleteExpense(exp.id, e)}
                                  className="w-8 h-8 rounded-lg text-text-muted hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-500/10 transition-colors flex items-center justify-center cursor-pointer"
                                  title="Delete expense"
                                >
                                  <TrashIcon className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </Card>
            </div>

            {/* Right Column: Unified Money Check & Balance Summary Card */}
            <div className="lg:col-span-5 xl:col-span-4 lg:sticky lg:top-4 space-y-4">
              <Card className="p-5 bg-bg-base border border-border rounded-2xl space-y-3.5">
                {/* Balance Summary Header */}
                <div className="flex items-center justify-between border-b border-border/60 pb-2.5 gap-2">
                  <div>
                    <span className="text-xs font-bold text-text-primary block">
                      Money Check Details
                    </span>
                    <span className="text-[11px] text-text-muted">Daily reconciliation &amp; closing</span>
                  </div>
                  <span
                    className={`px-2.5 py-1 rounded-full text-[11px] font-bold font-mono tabular-nums border shrink-0 ${getToneBadgeClass(
                      overallTone
                    )}`}
                  >
                    {formatMoneyDiffStatus(moneyCheckSummary.netDiff, isPendingCount, false)}
                  </span>
                </div>

                {/* Actual vs Expected Headline Figures */}
                <div className="grid grid-cols-2 gap-3 bg-bg-subtle/60 border border-border/60 rounded-xl p-3">
                  <div>
                    <span className="text-[11px] text-text-muted block">Actual Counted</span>
                    <span className="text-sm font-black font-mono tabular-nums text-text-primary">
                      {formatMMK(moneyCheckSummary.totalCounted)}
                    </span>
                  </div>
                  <div className="text-right">
                    <span className="text-[11px] text-text-muted block">Expected Total</span>
                    <span className="text-sm font-bold font-mono tabular-nums text-text-secondary">
                      {formatMMK(moneyCheckSummary.totalExpected)}
                    </span>
                  </div>
                </div>

                {/* Shared Detailed Formula & Method Breakdown (Exact Parity with Dashboard & Mobile) */}
                <MoneyCheckDetails
                  summary={moneyCheckSummary}
                  cashVouchers={cashVouchers}
                  isMy={false}
                  layout="stacked"
                  defaultSectionsOpen={false}
                />

                {/* Notes Input */}
                <div>
                  <label className="block text-[11px] font-semibold text-text-muted mb-1">
                    Notes (optional)
                  </label>
                  <input
                    type="text"
                    placeholder="Shift handover or note (optional)..."
                    value={countNotes}
                    onChange={(e) => setCountNotes(e.target.value)}
                    className="w-full h-9 px-3 rounded-lg border border-border bg-bg-base text-xs text-text-primary focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand placeholder:text-text-muted font-medium"
                  />
                </div>

                {/* Save Button */}
                <Button
                  variant="primary"
                  size="md"
                  onClick={handleSaveCount}
                  disabled={savingClosing}
                  className="w-full h-10 text-xs font-bold gap-1.5 cursor-pointer"
                >
                  <CheckIcon className="w-4 h-4" />
                  {savingClosing
                    ? "Saving..."
                    : activeExistingClosing
                    ? `Update Closing (${countDate})`
                    : `Save Daily Closing (${countDate})`}
                </Button>

                {/* Clear All & Restore actions */}
                <div className="flex items-center justify-center gap-3 pt-0.5">
                  <button
                    type="button"
                    onClick={handleClearAll}
                    disabled={restoring || savingClosing}
                    className="text-xs text-text-muted hover:text-rose-500 font-medium underline transition-colors cursor-pointer"
                  >
                    Clear All
                  </button>
                  <span className="text-border">|</span>
                  <button
                    type="button"
                    onClick={handleRestore}
                    disabled={!canRestore || restoring || savingClosing}
                    className="text-xs text-text-muted hover:text-brand font-medium underline transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                    title="Restore saved closing or undo clear"
                  >
                    {restoring ? "Restoring..." : "Restore"}
                  </button>
                </div>
              </Card>
            </div>
          </div>
        )}

        {/* ======================================================== */}
        {/* VIEW 2: UNIFIED HISTORY (DAILY CLOSINGS + STORE EXPENSES)*/}
        {/* ======================================================== */}
        {showClosingHistory && (
          <div className="space-y-4">
            {/* UNIFIED DAILY RECORDS LIST */}
            <div className="space-y-3">
                {/* Standard Filter Bar (2-Tier: Wide Search Bar on top, Date Filters below) */}
                <div className="space-y-2">
                  <div className="flex items-center gap-2 text-xs">
                    <div className="relative min-w-0 flex-1">
                      <SearchIcon className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-text-muted pointer-events-none" />
                      <input
                        type="text"
                        value={closingSearch}
                        onChange={(e) => setClosingSearch(e.target.value)}
                        placeholder="Search count records by date, notes..."
                        className="w-full rounded-xl border border-border bg-bg-base h-9 pl-9 pr-9 text-xs text-text-primary placeholder:text-text-muted focus:border-brand/50 focus:outline-none focus:ring-2 focus:ring-brand/20 transition-colors"
                      />
                      {closingSearch && (
                        <button
                          type="button"
                          onClick={() => setClosingSearch("")}
                          aria-label="Clear history search"
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 w-6 h-6 rounded-md text-text-muted hover:text-text-primary hover:bg-bg-subtle flex items-center justify-center cursor-pointer transition-colors"
                        >
                          <XIcon className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 flex-wrap text-xs">
                    <div className="flex items-center gap-1.5 overflow-x-auto">
                      {(["ALL", "TODAY", "SINGLE", "RANGE"] as const).map((mode) => (
                        <button
                          key={mode}
                          type="button"
                          onClick={() => setClosingDateMode(mode)}
                          className={`h-8 px-3 rounded-lg text-xs font-medium whitespace-nowrap cursor-pointer transition-colors ${
                            closingDateMode === mode
                              ? "bg-brand text-white shadow-xs font-semibold"
                              : "bg-bg-base text-text-secondary border border-border/60 hover:bg-bg-raised hover:text-text-primary"
                          }`}
                        >
                          {mode === "ALL" ? "All" : mode === "TODAY" ? "Today" : mode === "SINGLE" ? "Single Date" : "Range"}
                        </button>
                      ))}
                    </div>

                    {closingDateMode === "SINGLE" && (
                      <input
                        type="date"
                        value={closingSingleDate}
                        onChange={(e) => setClosingSingleDate(e.target.value)}
                        className="rounded-xl border border-border bg-bg-base h-8 px-2.5 text-xs text-text-primary font-mono tabular-nums focus:border-brand/40 focus:outline-none"
                      />
                    )}

                    {closingDateMode === "RANGE" && (
                      <div className="flex items-center gap-1.5 text-xs text-text-muted">
                        <input
                          type="date"
                          value={closingStartDate}
                          onChange={(e) => setClosingStartDate(e.target.value)}
                          className="rounded-xl border border-border bg-bg-base h-8 px-2 text-xs text-text-primary font-mono tabular-nums focus:border-brand/40 focus:outline-none"
                        />
                        <span>to</span>
                        <input
                          type="date"
                          value={closingEndDate}
                          onChange={(e) => setClosingEndDate(e.target.value)}
                          className="rounded-xl border border-border bg-bg-base h-8 px-2 text-xs text-text-primary font-mono tabular-nums focus:border-brand/40 focus:outline-none"
                        />
                      </div>
                    )}

                    {(closingSearch || closingDateMode !== "ALL") && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          setClosingSearch("");
                          setClosingDateMode("ALL");
                        }}
                        className="h-8 text-xs text-text-muted hover:text-text-primary px-2.5 cursor-pointer"
                      >
                        Reset
                      </Button>
                    )}
                  </div>
                </div>

              {/* UNIFIED DAILY RECORDS LIST */}
              <div className="space-y-2.5">
                {closingsLoading && unifiedRecords.length === 0 ? (
                  <Card className="p-8 text-center text-xs text-text-muted">
                    Loading records...
                  </Card>
                ) : pagedUnifiedRecords.length === 0 ? (
                  <Card className="p-8 text-center text-xs text-text-muted">
                    No daily records found.
                  </Card>
                ) : (
                  pagedUnifiedRecords.map((rec) => {
                    const isExpanded = expandedRecordDates.includes(rec.date);
                    const isSelectedDate = countDate === rec.date;
                    const diff = rec.diff ?? 0;
                    const isBalanced = rec.hasClosing && Math.abs(diff) < 0.01;
                    const isOver = rec.hasClosing && diff > 0;
                    const nonZeroBills = rec.closing
                      ? BILL_LIST.filter((b) => (rec.closing?.cash_breakdown?.[String(b)] || 0) > 0)
                      : [];
                    const recOnlineExpByMethod: Record<string, number> = {};
                    rec.expenses
                      .filter((e) => (e.payment_method || "").toLowerCase().trim() !== "cash")
                      .forEach((e) => {
                        const m = e.payment_method || "Other";
                        recOnlineExpByMethod[m] = (recOnlineExpByMethod[m] || 0) + (Number(e.amount) || 0);
                      });
                    const recSummary = buildMoneyCheckSummary({
                      hasSavedClosing: Boolean(rec.closing),
                      startingCash: Number(rec.closing?.starting_cash || 0),
                      systemCashSales: Number(rec.closing?.system_cash_sales || 0),
                      systemOnlineSales: Number(rec.closing?.system_online_sales || 0),
                      systemOnlineByMethod: {},
                      cashExpenses: rec.closing ? Number(rec.closing.cash_expenses || 0) : rec.cashExpenses,
                      onlineExpenses: rec.closing ? Number(rec.closing.online_expenses || 0) : rec.onlineExpenses,
                      onlineExpensesByMethod: recOnlineExpByMethod,
                      actualCash: rec.cashTotal,
                      actualOnline: rec.onlineTotal,
                      actualOnlineByMethod: rec.closing?.online_breakdown || {},
                      availableMethods,
                    });

                    return (
                      <Card
                        key={rec.date}
                        className={`p-4 border transition-colors duration-150 rounded-xl cursor-pointer ${
                          isSelectedDate
                            ? "bg-white dark:bg-bg-raised border-brand/60 ring-1 ring-brand/20"
                            : isExpanded
                            ? "bg-white dark:bg-bg-raised border-border shadow-xs"
                            : "bg-white dark:bg-bg-raised border-border hover:border-border-strong hover:bg-slate-50/70 dark:hover:bg-bg-subtle/40"
                        }`}
                        onClick={() => toggleRecordDate(rec.date)}
                      >
                        {/* Header Row: Date + Status | Counted + Expenses + Expected + Actions */}
                        <div className="flex items-center justify-between gap-3 flex-wrap">
                          <div className="flex items-center gap-2.5">
                            <span className="font-mono tabular-nums font-bold text-sm text-text-primary">
                              {rec.date}
                            </span>
                            {rec.hasClosing ? (
                              isBalanced ? (
                                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md text-xs font-semibold bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/20">
                                  <CheckIcon className="w-3 h-3" /> Balanced
                                </span>
                              ) : isOver ? (
                                <span className="inline-flex items-center px-2.5 py-0.5 rounded-md text-xs font-mono tabular-nums font-semibold bg-amber-500/10 text-amber-800 dark:text-amber-300 border border-amber-500/20">
                                  {formatMoneyKs(diff)} Over
                                </span>
                              ) : (
                                <span className="inline-flex items-center px-2.5 py-0.5 rounded-md text-xs font-mono tabular-nums font-semibold bg-rose-500/10 text-rose-700 dark:text-rose-300 border border-rose-500/20">
                                  {formatMoneyKs(Math.abs(diff))} Short
                                </span>
                              )
                            ) : (
                              <span className="inline-flex items-center px-2.5 py-0.5 rounded-md text-xs font-medium bg-bg-subtle text-text-muted border border-border">
                                Pending Count
                              </span>
                            )}
                          </div>

                          <div className="flex items-center gap-3 shrink-0 flex-wrap">
                            {/* Summary Metrics: Counted, Expenses, Expected */}
                            <div className="flex items-center gap-2 text-xs font-mono tabular-nums flex-wrap">
                              <span className="px-2.5 py-1 rounded-lg bg-bg-subtle border border-border text-text-primary font-bold">
                                <span className="font-sans font-medium text-text-muted mr-1">Counted:</span>
                                {formatMoneyKs(rec.totalCounted)}
                              </span>
                              <span className="px-2.5 py-1 rounded-lg bg-bg-subtle border border-border text-text-secondary font-semibold">
                                <span className="font-sans font-medium text-text-muted mr-1">Expenses:</span>
                                {formatMoneyKs(rec.totalExpenses)}
                              </span>
                              <span className="px-2.5 py-1 rounded-lg bg-brand/10 border border-brand/20 text-brand font-bold">
                                <span className="font-sans font-medium text-text-secondary mr-1">Expected:</span>
                                {formatMoneyKs(rec.totalExpected)}
                              </span>
                            </div>

                            {/* Actions: Edit Icon & Expand Chevron */}
                            <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                              {rec.closing ? (
                                <button
                                  type="button"
                                  onClick={(e) => handleStartEditClosing(rec.closing!, e)}
                                  className="w-8 h-8 rounded-lg text-text-secondary hover:text-text-primary hover:bg-bg-subtle transition-colors flex items-center justify-center cursor-pointer"
                                  title="Edit closing count in closing page"
                                >
                                  <PencilIcon className="w-3.5 h-3.5" />
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setCountDate(rec.date);
                                    setShowClosingHistory(false);
                                  }}
                                  className="w-8 h-8 rounded-lg text-text-secondary hover:text-brand hover:bg-bg-subtle transition-colors flex items-center justify-center cursor-pointer"
                                  title={`Count closing for ${rec.date}`}
                                >
                                  <PencilIcon className="w-3.5 h-3.5" />
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => toggleRecordDate(rec.date)}
                                className="w-8 h-8 rounded-lg text-text-muted hover:text-text-primary hover:bg-bg-subtle transition-colors flex items-center justify-center cursor-pointer"
                                title={isExpanded ? "Collapse" : "Expand"}
                              >
                                <ChevronDownIcon
                                  className={`w-4 h-4 transition-transform duration-200 ${
                                    isExpanded ? "rotate-180" : ""
                                  }`}
                                />
                              </button>
                            </div>
                          </div>
                        </div>

                        {/* EXPANDED VIEW: MoneyCheckDetails + Day Expenses */}
                        {isExpanded && (
                          <div
                            className="mt-4 pt-4 border-t border-border grid grid-cols-1 lg:grid-cols-12 gap-4 text-xs cursor-default"
                            onClick={(e) => e.stopPropagation()}
                          >
                            {/* Column 1: Standard MoneyCheckDetails UI (lg:col-span-7) */}
                            <div className="lg:col-span-7 space-y-3 bg-bg-subtle/20 p-4 rounded-xl border border-border">
                              <div className="flex items-center justify-between border-b border-border/60 pb-2">
                                <span className="font-bold text-text-primary text-xs">
                                  Money Check Details
                                </span>
                                <span className="text-[11px] font-mono tabular-nums text-text-muted">
                                  Actual {formatMoneyKs(rec.totalCounted)} vs Expected {formatMoneyKs(rec.totalExpected)}
                                </span>
                              </div>

                              <MoneyCheckDetails
                                summary={recSummary}
                                cashVouchers={[]}
                                isMy={false}
                                layout="stacked"
                                defaultSectionsOpen={true}
                              />

                              {nonZeroBills.length > 0 && (
                                <div className="pt-2 border-t border-border/60 space-y-1.5">
                                  <span className="text-[11px] font-semibold text-text-muted block">
                                    Cash Breakdown
                                  </span>
                                  <div className="flex items-center gap-1.5 flex-wrap font-mono tabular-nums text-[11px]">
                                    {nonZeroBills.map((bill) => (
                                      <span
                                        key={bill}
                                        className="px-2 py-0.5 rounded-md bg-bg-base border border-border text-text-secondary font-semibold"
                                      >
                                        {bill.toLocaleString()} × {rec.closing?.cash_breakdown?.[String(bill)]}
                                      </span>
                                    ))}
                                  </div>
                                </div>
                              )}

                              {rec.closing?.notes && (
                                <div className="pt-2 border-t border-border/60 text-[11px] text-text-secondary">
                                  <span className="font-semibold text-text-muted">Note: </span>
                                  {rec.closing.notes}
                                </div>
                              )}
                            </div>

                            {/* Column 2: Day Expenses (lg:col-span-5) */}
                            <div className="lg:col-span-5 space-y-2.5 bg-bg-subtle/20 p-4 rounded-xl border border-border">
                              <div className="flex items-center justify-between border-b border-border/60 pb-2">
                                <span className="font-bold text-text-primary text-xs">
                                  Expenses ({rec.expenses.length})
                                </span>
                                <span className="text-xs text-text-primary font-mono tabular-nums font-bold">
                                  {formatMoneyKs(rec.totalExpenses)}
                                </span>
                              </div>

                              {rec.expenses.length === 0 ? (
                                <div className="py-6 text-center">
                                  <p className="text-xs text-text-muted">
                                    No store expenses recorded for this date.
                                  </p>
                                </div>
                              ) : (
                                <div className="space-y-1.5 max-h-72 overflow-y-auto">
                                  {rec.expenses.map((exp) => (
                                    <div
                                      key={exp.id}
                                      className="flex items-center justify-between p-2.5 rounded-lg bg-bg-base border border-border text-xs gap-2"
                                    >
                                      {/* Receipt Photo */}
                                      <button
                                        type="button"
                                        onClick={(e) => openPhotoModal(exp, e)}
                                        title={exp.image_url ? "View receipt photo" : "No receipt attached"}
                                        className="w-8 h-8 rounded-lg border border-border bg-bg-subtle hover:border-brand transition-colors overflow-hidden flex items-center justify-center shrink-0 cursor-pointer"
                                      >
                                        {exp.image_url ? (
                                          <img
                                            src={resolveGroceryImageUrl(exp.image_url)}
                                            alt="Receipt"
                                            className="w-full h-full object-cover"
                                            onError={(e) => {
                                              (e.currentTarget as HTMLElement).style.display = "none";
                                            }}
                                          />
                                        ) : (
                                          <CameraIcon className="w-3.5 h-3.5 text-text-muted" />
                                        )}
                                      </button>

                                      {/* Item Description & Method */}
                                      <div className="min-w-0 flex-1">
                                        <span className="font-bold text-text-primary block truncate text-xs">
                                          {exp.description || exp.category}
                                        </span>
                                        <span className="text-[11px] text-text-secondary font-mono">
                                          {exp.payment_method}
                                        </span>
                                      </div>

                                      {/* Amount */}
                                      <div className="flex items-center gap-1.5 shrink-0">
                                        <span className="font-mono tabular-nums font-bold text-xs text-text-primary">
                                          {formatMoneyKs(exp.amount)}
                                        </span>
                                      </div>
                                    </div>
                                  ))}

                                  {/* Subtotal row */}
                                  <div className="pt-2 flex items-center justify-between text-[11px] font-mono tabular-nums text-text-secondary border-t border-border">
                                    <span>
                                      Cash: {formatMoneyKs(rec.cashExpenses)} · Other: {formatMoneyKs(rec.onlineExpenses)}
                                    </span>
                                  </div>
                                </div>
                              )}
                            </div>
                          </div>
                        )}
                      </Card>
                    );
                  })
                )}
              </div>

              {/* Pagination */}
              {filteredUnifiedRecords.length > 0 && (
                <div className="pt-2 border-t border-border">
                  <Pagination
                    page={closingPage}
                    pageSize={CLOSINGS_PAGE_SIZE}
                    totalItems={filteredUnifiedRecords.length}
                    totalPages={Math.max(1, Math.ceil(filteredUnifiedRecords.length / CLOSINGS_PAGE_SIZE))}
                    onPageChange={setClosingPage}
                  />
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* ======================================================== */}
      {/* STANDARD PHOTO MODAL (IDENTICAL TO SALE & INVENTORY)     */}
      {/* ======================================================== */}
      {activePhotoExpense && (
        <div
          className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4 backdrop-blur-xs"
          onClick={() => setActivePhotoExpense(null)}
        >
          <div
            className="p-5 max-w-xl w-full bg-bg-base border border-border shadow-2xl rounded-2xl flex flex-col max-h-[90vh] overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="flex items-start justify-between pb-3 border-b border-border shrink-0">
              <div>
                <h3 className="text-sm font-bold text-text-primary flex items-center gap-2">
                  <CameraIcon className="w-4 h-4 text-brand" />
                  Receipt & Invoice Photos
                </h3>
                <p className="text-[11px] text-text-muted mt-0.5">
                  {activePhotoExpense.description || activePhotoExpense.category} • {formatMoneyKs(activePhotoExpense.amount)} ({activePhotoExpense.payment_method})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setActivePhotoExpense(null)}
                aria-label="Close photo modal"
                className="w-7 h-7 rounded-lg hover:bg-bg-subtle flex items-center justify-center text-text-muted hover:text-text-primary cursor-pointer transition-colors"
              >
                <XIcon className="w-4 h-4" />
              </button>
            </div>

            {/* Error Message */}
            {photoErrorMessage && (
              <div className="mt-2 p-2 rounded bg-rose-50 text-rose-700 text-xs border border-rose-200">
                {photoErrorMessage}
              </div>
            )}

            {/* Main Image Preview Area */}
            <div className="flex-1 min-h-[260px] max-h-[420px] bg-bg-subtle/80 rounded-xl border border-border/80 my-3 flex flex-col items-center justify-center relative overflow-hidden group">
              {activePhotoExpense.image_urls && activePhotoExpense.image_urls.length > 0 ? (
                <>
                  <div className="w-full h-full max-h-[420px] overflow-y-auto overscroll-contain flex justify-center p-1">
                    <img
                      src={resolveGroceryImageUrl(activePhotoExpense.image_urls[photoPreviewIndex] || activePhotoExpense.image_url)}
                      alt="Preview"
                      className="w-full h-auto max-w-full my-auto rounded-lg object-contain"
                      onError={(e) => {
                        (e.currentTarget as HTMLElement).style.display = "none";
                      }}
                    />
                  </div>

                  {/* Previous / Next Navigation Arrows */}
                  {activePhotoExpense.image_urls.length > 1 && (
                    <>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setPhotoPreviewIndex((prev) =>
                            prev > 0 ? prev - 1 : activePhotoExpense.image_urls.length - 1,
                          );
                        }}
                        className="absolute left-2 top-1/2 -translate-y-1/2 w-8 h-8 rounded-full bg-black/60 hover:bg-black/80 text-white flex items-center justify-center text-xs shadow-md transition-all active:scale-95"
                      >
                        ◀
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setPhotoPreviewIndex((prev) =>
                            prev < activePhotoExpense.image_urls.length - 1 ? prev + 1 : 0,
                          );
                        }}
                        className="absolute right-2 top-1/2 -translate-y-1/2 w-8 h-8 rounded-full bg-black/60 hover:bg-black/80 text-white flex items-center justify-center text-xs shadow-md transition-all active:scale-95"
                      >
                        ▶
                      </button>
                    </>
                  )}

                  {/* Counter Badge */}
                  <span className="absolute top-2 left-2 px-2 py-0.5 rounded bg-black/60 text-white text-[11px] font-mono">
                    {photoPreviewIndex + 1} / {activePhotoExpense.image_urls.length}
                  </span>

                  {/* Action Bar (Set as Cover, Delete) */}
                  <div className="absolute top-2 right-2 flex items-center gap-1.5">
                    {activePhotoExpense.image_urls[photoPreviewIndex] === activePhotoExpense.image_url ? (
                      <span className="px-2 py-0.5 rounded bg-amber-500 text-white text-[11px] font-semibold flex items-center gap-1 shadow-sm">
                        ★ Cover Photo
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={photoActionLoading}
                        onClick={() =>
                          handleSetCoverPhoto(activePhotoExpense.image_urls[photoPreviewIndex])
                        }
                        className="px-2 py-0.5 rounded bg-black/60 hover:bg-brand text-white text-[11px] font-medium transition-colors shadow-sm"
                      >
                        Set as Cover
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={photoActionLoading}
                      onClick={() =>
                        handleDeletePhoto(activePhotoExpense.image_urls[photoPreviewIndex])
                      }
                      className="px-2 py-0.5 rounded bg-rose-600/80 hover:bg-rose-600 text-white text-[11px] font-medium transition-colors shadow-sm"
                      title="Delete this photo"
                    >
                      Delete
                    </button>
                  </div>
                </>
              ) : (
                <div
                  onClick={() => photoFileInputRef.current?.click()}
                  className="flex flex-col items-center justify-center p-6 text-center cursor-pointer hover:opacity-80 transition-opacity"
                >
                  <div className="w-12 h-12 rounded-full bg-brand/10 border border-brand/20 flex items-center justify-center text-brand mb-2">
                    <CameraIcon className="w-6 h-6 text-brand" />
                  </div>
                  <p className="text-xs font-semibold text-text-primary">No photos attached yet</p>
                  <p className="text-[11px] text-text-muted mt-0.5">
                    Click here or &ldquo;Add Photos&rdquo; below to upload
                  </p>
                </div>
              )}

              {photoUploading && (
                <div className="absolute inset-0 bg-black/60 flex flex-col items-center justify-center text-white gap-2">
                  <Spinner className="w-6 h-6" />
                  <span className="text-xs font-medium">Uploading photos...</span>
                </div>
              )}
            </div>

            {/* Thumbnail Strip & File Uploader */}
            <div className="pt-2 border-t border-border shrink-0 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 overflow-x-auto py-1 max-w-[70%]">
                {activePhotoExpense.image_urls &&
                  activePhotoExpense.image_urls.map((url, idx) => (
                    <button
                      key={url + idx}
                      type="button"
                      onClick={() => setPhotoPreviewIndex(idx)}
                      className={`relative w-11 h-11 rounded-lg border-2 overflow-hidden shrink-0 transition-all ${
                        photoPreviewIndex === idx
                          ? "border-brand shadow-sm scale-105"
                          : "border-border opacity-70 hover:opacity-100"
                      }`}
                    >
                      <img
                        src={resolveGroceryImageUrl(url)}
                        alt={`Thumb ${idx}`}
                        className="w-full h-full object-cover"
                      />
                      {url === activePhotoExpense.image_url && (
                        <span className="absolute top-0.5 right-0.5 text-amber-500 text-[10px] drop-shadow">
                          ★
                        </span>
                      )}
                    </button>
                  ))}
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <input
                  ref={photoFileInputRef}
                  type="file"
                  multiple
                  accept="image/jpeg,image/png,image/webp,image/gif"
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files) {
                      handleUploadPhotoFiles(e.target.files);
                    }
                  }}
                />

                <Button
                  size="sm"
                  variant="primary"
                  disabled={photoUploading}
                  onClick={() => photoFileInputRef.current?.click()}
                  className="gap-1.5 text-xs font-bold shadow-xs"
                >
                  <UploadIcon className="w-3.5 h-3.5" />
                  Add Photos
                </Button>

                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => setActivePhotoExpense(null)}
                  className="text-xs"
                >
                  Close
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Add / Manage Payment Methods Modal */}
      {isAddPaymentModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 animate-in fade-in duration-150">
          <Card className="p-5 max-w-sm w-full bg-bg-base space-y-4 shadow-2xl border border-border rounded-xl">
            <div className="flex items-center justify-between border-b border-border pb-2.5">
              <h3 className="text-sm font-bold text-text-primary">Payment Methods</h3>
              <button
                type="button"
                onClick={() => {
                  setIsAddPaymentModalOpen(false);
                  setNewPaymentName("");
                }}
                className="text-text-muted hover:text-text-primary p-1 text-sm font-semibold"
              >
                ✕
              </button>
            </div>

            {/* Add New Input */}
            <form onSubmit={handleAddPaymentMethod} className="space-y-2.5">
              <label className="block text-xs font-semibold text-text-primary">
                Add New Method
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  placeholder="e.g. WavePay, CB Pay, Card"
                  value={newPaymentName}
                  onChange={(e) => setNewPaymentName(e.target.value)}
                  className="flex-1 h-8 px-2.5 rounded-lg border border-border bg-bg-base text-xs text-text-primary focus:outline-none focus:ring-1 focus:ring-brand font-medium placeholder:text-text-muted"
                  autoFocus
                />
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  disabled={!newPaymentName.trim() || isAddingPayment}
                  className="h-8 text-xs font-semibold shrink-0"
                >
                  {isAddingPayment ? "Adding..." : "Add"}
                </Button>
              </div>
            </form>

            {/* Active Payment Methods List */}
            <div className="space-y-2 pt-2 border-t border-border">
              <div className="text-xs font-semibold text-text-primary">Active Methods</div>
              <div className="space-y-1.5 max-h-48 overflow-y-auto">
                {availableMethods.map((m) => {
                  const isCash = m.toLowerCase().trim() === "cash";
                  return (
                    <div
                      key={m}
                      className="flex items-center justify-between px-3 py-1.5 rounded-lg border border-border bg-bg-subtle/50 text-xs"
                    >
                      <span className="font-medium text-text-primary">{m}</span>
                      {isCash ? (
                        <span className="text-[10px] text-text-muted font-mono uppercase bg-bg-base px-1.5 py-0.5 rounded border border-border">
                          Default
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={(e) => handleDeletePaymentMethod(m, e)}
                          title={`Delete ${m}`}
                          className="text-text-muted hover:text-rose-600 p-1 rounded hover:bg-rose-500/10 transition-colors"
                        >
                          <TrashIcon className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="flex items-center justify-end pt-1">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => {
                  setIsAddPaymentModalOpen(false);
                  setNewPaymentName("");
                }}
                className="text-xs"
              >
                Close
              </Button>
            </div>
          </Card>
        </div>
      )}
      {/* ======================================================== */}
      {/* EXPENSE MODAL (ADD / EDIT)                               */}
      {/* ======================================================== */}
      {isExpenseModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4 backdrop-blur-xs"
          onClick={handleCancelEditExpense}
        >
          <Card
            className="p-5 max-w-md w-full bg-bg-base border border-border shadow-2xl rounded-2xl flex flex-col space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-border pb-3">
              <h3 className="text-sm font-bold text-text-primary">
                {editingExpenseId ? `Edit Expense #${editingExpenseId}` : "Add Store Expense"}
              </h3>
              <button
                type="button"
                onClick={handleCancelEditExpense}
                className="w-7 h-7 rounded-lg hover:bg-bg-subtle text-text-muted hover:text-text-primary text-xs font-bold flex items-center justify-center transition-colors"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleSaveExpense} className="space-y-3.5">
              <div>
                <label className="block text-[11px] font-semibold text-text-muted mb-1">Date</label>
                <input
                  type="date"
                  required
                  value={expDate}
                  onChange={(e) => setExpDate(e.target.value)}
                  className="w-full h-8 px-2.5 rounded-lg border border-border bg-bg-base text-xs font-mono text-text-primary focus:outline-none focus:ring-1 focus:ring-brand font-medium"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-text-muted mb-1">
                  Expense Item / Description
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Plastic bags, Ice, Staff lunch, Water..."
                  value={expItem}
                  onChange={(e) => setExpItem(e.target.value)}
                  className="w-full h-8 px-3 rounded-lg border border-border bg-bg-base text-xs text-text-primary focus:outline-none focus:ring-1 focus:ring-brand placeholder:text-text-muted font-medium"
                  autoFocus
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-text-muted mb-1">Amount (MMK)</label>
                <input
                  type="number"
                  min="1"
                  step="any"
                  required
                  placeholder="0"
                  value={expAmount}
                  onChange={(e) => setExpAmount(e.target.value)}
                  className="w-full h-8 px-2.5 rounded-lg border border-border bg-bg-base text-xs font-mono font-bold text-text-primary focus:outline-none focus:ring-1 focus:ring-brand text-right"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-text-muted mb-1">Payment Method</label>
                <select
                  value={expMethod}
                  onChange={(e) => setExpMethod(e.target.value)}
                  className="w-full h-8 px-2.5 rounded-lg border border-border bg-bg-base text-xs text-text-primary focus:outline-none focus:ring-1 focus:ring-brand font-medium"
                >
                  {availableMethods.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-border">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={handleCancelEditExpense}
                  className="h-8 text-xs text-text-secondary hover:text-text-primary px-3"
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  disabled={addingExpense}
                  className="h-8 text-xs font-bold px-4 gap-1.5 shadow-xs"
                >
                  {editingExpenseId ? (
                    <>
                      <CheckIcon className="w-3.5 h-3.5" />
                      <span>{addingExpense ? "Updating..." : "Update Expense"}</span>
                    </>
                  ) : (
                    <>
                      <PlusIcon className="w-3.5 h-3.5" />
                      <span>{addingExpense ? "Adding..." : "Add Expense"}</span>
                    </>
                  )}
                </Button>
              </div>
            </form>
          </Card>
        </div>
      )}
    </div>
  );
}

export default GroceryGeneralCostPage;
