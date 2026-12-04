import React, { useState, useEffect, useMemo, useCallback, useRef } from "react";
import type { Session } from "@renderer/lib/auth";
import { useToast } from "@renderer/lib/useToast";
import { MobileButton } from "./MobileButton";
import { useMobileBackEntry } from "./useMobileNavigation";
import { MobilePhotoGalleryUploader } from "./MobilePhotoGalleryUploader";
import { formatGrocerySaleNo } from "../groceryNumbering";
import {
  extractGroceryErrorMessage,
  getGroceryApiBaseUrl,
  getGroceryAuthHeaders,
  getSubmissionIdempotencyKey,
  invalidateGroceryOfflineCaches,
} from "../groceryApi";
import { BILL_LIST } from "../groceryConstants";
import { getLocalTodayString, isValidDateString, loadValidDraft } from "./dateUtils";
import {
  buildMoneyCheckSummary,
  extractRecordDate,
  formatMMK,
  formatMoneyDiffStatus,
  getMoneyDiffTone,
  getToneBadgeClass,
  getToneTextClass,
  initializeBillQtyMap,
} from "../groceryDomainMath";
import {
  MoneyCheckDetails,
  type CashVoucherEntry,
} from "../MoneyCheckDetails";
import {
  BanknotesIcon,
  ReceiptIcon,
  SmartphoneIcon,
  SettingsIcon,
  HistoryIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  PencilIcon,
  TrashIcon,
  CheckIcon,
  XIcon,
} from "./mobileIcons";

export { BILL_LIST };

interface GroceryMobileMoneyFlowProps {
  session: Session | null;
  branchId: string;
  lang: "en" | "my";
  sales?: any[];
  paymentMethods?: any[];
  initialDate?: string;
  onRefreshData?: (scope?: "all" | "meta" | "sales" | "purchases" | "inventory" | "money") => void | Promise<void>;
  onNavigateToRecord?: (subTab: "sales" | "stockIn" | "changes" | "closings") => void;
}

export function GroceryMobileMoneyFlow({
  session,
  branchId,
  lang,
  sales = [],
  paymentMethods: propPaymentMethods = [],
  initialDate,
  onRefreshData,
  onNavigateToRecord,
}: GroceryMobileMoneyFlowProps): React.JSX.Element {
  const showToast = useToast();
  const expenseSubmitKeyRef = useRef<{ signature: string; key: string } | null>(null);
  const closingSubmitKeyRef = useRef<{ signature: string; key: string } | null>(null);
  const apiBaseUrl = getGroceryApiBaseUrl();
  const isMy = lang === "my";
  const userScope = session?.user?.id || session?.user?.email || "anon";

  // Date State
  const [countDate, setCountDate] = useState(() =>
    initialDate && isValidDateString(initialDate) ? initialDate : getLocalTodayString()
  );
  const dateInputRef = useRef<HTMLInputElement>(null);
  const lastCountDateRef = useRef<string>(countDate);
  const lastAppliedInitialDateRef = useRef<string | undefined>(initialDate);
  const previewSeqRef = useRef<number>(0);
  const expensesSeqRef = useRef<number>(0);

  // Helper for persistent draft key scoped by user, branch, and date (1-Hour TTL)
  const getDraftKey = useCallback(
    (dateStr: string) =>
      `grocery_mobile_money_draft_${userScope}_${branchId || "default"}_${dateStr}`,
    [userScope, branchId]
  );

  const initialDraft = useMemo(() => {
    const dStr =
      initialDate && isValidDateString(initialDate) ? initialDate : getLocalTodayString();
    return loadValidDraft<any>(
      `grocery_mobile_money_draft_${userScope}_${branchId || "default"}_${dStr}`
    );
  }, [userScope, branchId, initialDate]);

  const [startingCashStr, setStartingCashStr] = useState<string>(() => initialDraft?.startingCashStr || "");
  const [countNotes, setCountNotes] = useState<string>(() => initialDraft?.countNotes || "");
  const [loading, setLoading] = useState(false);
  const [previewData, setPreviewData] = useState<any>(null);
  const [existingClosing, setExistingClosing] = useState<any | null>(null);

  // Accordion Folding State (Default: Cash open, Digital and Expenses collapsed)
  const [isCashOpen, setIsCashOpen] = useState(true);
  const [isDigitalOpen, setIsDigitalOpen] = useState(false);
  const [isExpensesOpen, setIsExpensesOpen] = useState(false);

  // Bottom Sheet Panels State
  const [isDetailsOpen, setIsDetailsOpen] = useState(false);
  const [isRecordExpenseOpen, setIsRecordExpenseOpen] = useState(false);
  const [isManageMethodsOpen, setIsManageMethodsOpen] = useState(false);

  useMobileBackEntry(isDetailsOpen, () => setIsDetailsOpen(false), "money-details");
  useMobileBackEntry(isRecordExpenseOpen, () => setIsRecordExpenseOpen(false), "money-expense-modal");
  useMobileBackEntry(isManageMethodsOpen, () => setIsManageMethodsOpen(false), "money-methods-modal");

  // Cash Bills Quantities
  const [billQty, setBillQty] = useState<Record<string, number>>(() => {
    if (initialDraft?.billQty && typeof initialDraft.billQty === "object") {
      return initialDraft.billQty;
    }
    return initializeBillQtyMap(BILL_LIST);
  });

  // Digital Payment Amounts entered by user
  const [digitalAmounts, setDigitalAmounts] = useState<Record<string, string>>(() => {
    if (initialDraft?.digitalAmounts && typeof initialDraft.digitalAmounts === "object") {
      return initialDraft.digitalAmounts;
    }
    return {};
  });

  // Dynamic Payment Methods (prefer parent meta prop; fall back to fetch only if empty)
  const [availableMethods, setAvailableMethods] = useState<string[]>(() => {
    const names = (propPaymentMethods || [])
      .map((pm: any) => (typeof pm === "string" ? pm : pm?.name))
      .filter(Boolean);
    return Array.from(new Set(["Cash", ...names]));
  });
  const [newPaymentName, setNewPaymentName] = useState("");
  const [isAddingPayment, setIsAddingPayment] = useState(false);
  const [editingMethodName, setEditingMethodName] = useState<string | null>(null);
  const [editMethodInputValue, setEditMethodInputValue] = useState("");
  const [isUpdatingPayment, setIsUpdatingPayment] = useState(false);

  // Expenses State
  const [expenses, setExpenses] = useState<any[]>([]);
  const [editingExpenseId, setEditingExpenseId] = useState<number | null>(null);
  const [deletingExpenseId, setDeletingExpenseId] = useState<number | null>(null);
  const [deletingMethodName, setDeletingMethodName] = useState<string | null>(null);
  const [expAmount, setExpAmount] = useState("");
  const [expDescription, setExpDescription] = useState("");
  const [expMethod, setExpMethod] = useState("Cash");
  const [submittingExpense, setSubmittingExpense] = useState(false);

  // Date Change Handler: preserve per-date unconfirmed drafts cleanly without wiping other dates
  const handleDateChange = useCallback(
    (newDate: string) => {
      if (!isValidDateString(newDate) || newDate === countDate) return;
      const draft = loadValidDraft<any>(getDraftKey(newDate));
      setStartingCashStr(draft?.startingCashStr || "");
      setCountNotes(draft?.countNotes || "");
      setBillQty(
        draft?.billQty && typeof draft.billQty === "object"
          ? draft.billQty
          : initializeBillQtyMap(BILL_LIST)
      );
      setDigitalAmounts(
        draft?.digitalAmounts && typeof draft.digitalAmounts === "object"
          ? draft.digitalAmounts
          : {}
      );
      setExistingClosing(null);
      lastCountDateRef.current = newDate;
      setCountDate(newDate);
    },
    [countDate, getDraftKey]
  );

  // Auto-sync unsubmitted Money count draft to localStorage with 1-Hour TTL (scoped by branch & date)
  // NEVER creates a draft for an already confirmed closing in the database!
  useEffect(() => {
    if (lastCountDateRef.current !== countDate) return;
    if (existingClosing) return;

    try {
      const key = getDraftKey(countDate);
      const hasAnyInput =
        startingCashStr.trim() !== "" ||
        countNotes.trim() !== "" ||
        Object.values(billQty).some((q) => q > 0) ||
        Object.values(digitalAmounts).some((val) => val && val.trim() !== "");

      if (hasAnyInput) {
        localStorage.setItem(
          key,
          JSON.stringify({
            countDate,
            startingCashStr,
            countNotes,
            billQty,
            digitalAmounts,
            updatedAt: Date.now(),
          })
        );
      } else {
        localStorage.removeItem(key);
      }
    } catch (e) {
      console.warn("Failed to save money draft", e);
    }
  }, [getDraftKey, countDate, startingCashStr, countNotes, billQty, digitalAmounts, existingClosing]);

  // Apply prop changes to initialDate only once per external navigation (never snap back on manual prev/next!)
  useEffect(() => {
    if (
      initialDate &&
      isValidDateString(initialDate) &&
      initialDate !== lastAppliedInitialDateRef.current
    ) {
      lastAppliedInitialDateRef.current = initialDate;
      if (initialDate !== countDate) {
        handleDateChange(initialDate);
      }
    }
  }, [initialDate, countDate, handleDateChange]);

  // Sync payment methods from parent prop or fetch only when absent
  useEffect(() => {
    if (propPaymentMethods && propPaymentMethods.length > 0) {
      const names = propPaymentMethods
        .map((pm: any) => (typeof pm === "string" ? pm : pm?.name))
        .filter(Boolean);
      setAvailableMethods(Array.from(new Set(["Cash", ...names])));
      return;
    }
    const controller = new AbortController();
    fetch(`${apiBaseUrl}/api/grocery/payment-methods`, {
      headers: getGroceryAuthHeaders(session),
      signal: controller.signal,
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (Array.isArray(data)) {
          const names = data.map((pm: any) => (typeof pm === "string" ? pm : pm.name)).filter(Boolean);
          setAvailableMethods(Array.from(new Set(["Cash", ...names])));
        }
      })
      .catch((err) => {
        if (err instanceof DOMException && err.name === "AbortError") return;
      });
    return () => controller.abort();
  }, [apiBaseUrl, session, propPaymentMethods]);

  const nonCashMethods = useMemo(() => {
    return availableMethods.filter((m) => m.toLowerCase().trim() !== "cash");
  }, [availableMethods]);

  // Fetch Closing Preview & Existing Closing (date-scoped with sequence + abort guard)
  const fetchClosingPreview = useCallback(
    async (dateStr: string, signal?: AbortSignal) => {
      const seq = ++previewSeqRef.current;
      try {
        const headers = getGroceryAuthHeaders(session);
        const [res, closingsRes] = await Promise.all([
          fetch(
            `${apiBaseUrl}/api/grocery/closings/preview?branch_id=${encodeURIComponent(branchId)}&closing_date=${encodeURIComponent(dateStr)}`,
            { headers, signal }
          ),
          fetch(
            `${apiBaseUrl}/api/grocery/daily-closings?branch_id=${encodeURIComponent(branchId)}&date_from=${encodeURIComponent(dateStr)}&date_to=${encodeURIComponent(dateStr)}`,
            { headers, signal }
          ),
        ]);
        if (signal?.aborted || previewSeqRef.current !== seq) return;

        if (res.ok) {
          const data = await res.json();
          if (previewSeqRef.current !== seq) return;
          setPreviewData(data);

          if (data.system_online_by_method) {
            setDigitalAmounts((prev) => {
              const updated = { ...prev };
              Object.keys(data.system_online_by_method).forEach((m) => {
                if (!(m in updated)) {
                  updated[m] = "";
                }
              });
              return updated;
            });
          }
        }

        if (closingsRes.ok) {
          const list: any[] = await closingsRes.json();
          if (previewSeqRef.current !== seq) return;
          const match = Array.isArray(list) ? list.find((c) => c.closing_date === dateStr) : null;
          const draft = loadValidDraft<any>(getDraftKey(dateStr));

          if (match) {
            setExistingClosing(match);
            try {
              localStorage.removeItem(getDraftKey(dateStr));
            } catch {}
            setStartingCashStr(match.starting_cash ? String(match.starting_cash) : "");
            setCountNotes(match.notes || "");
            if (match.cash_breakdown) {
              const bQty = initializeBillQtyMap(BILL_LIST);
              BILL_LIST.forEach((b) => {
                bQty[String(b)] = Number(match.cash_breakdown[String(b)] || 0);
              });
              setBillQty(bQty);
            } else {
              setBillQty(initializeBillQtyMap(BILL_LIST));
            }
            if (match.online_breakdown) {
              const dAmts: Record<string, string> = {};
              Object.entries(match.online_breakdown).forEach(([k, v]) => {
                dAmts[k] = String(v);
              });
              setDigitalAmounts(dAmts);
            } else {
              setDigitalAmounts({});
            }
          } else {
            setExistingClosing(null);
            if (draft) {
              setStartingCashStr(draft.startingCashStr || "");
              setCountNotes(draft.countNotes || "");
              setBillQty(
                draft.billQty && typeof draft.billQty === "object"
                  ? draft.billQty
                  : initializeBillQtyMap(BILL_LIST)
              );
              setDigitalAmounts(draft.digitalAmounts || {});
            } else {
              setStartingCashStr("");
              setCountNotes("");
              setBillQty(initializeBillQtyMap(BILL_LIST));
              setDigitalAmounts({});
            }
          }
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        console.error("Failed to fetch closing preview", err);
      }
    },
    [apiBaseUrl, branchId, session, getDraftKey]
  );

  // Fetch Expenses scoped by countDate
  const fetchExpenses = useCallback(
    async (dateStr: string, signal?: AbortSignal) => {
      const seq = ++expensesSeqRef.current;
      try {
        const res = await fetch(
          `${apiBaseUrl}/api/grocery/general-costs?branch_id=${encodeURIComponent(branchId)}&date_from=${encodeURIComponent(dateStr)}&date_to=${encodeURIComponent(dateStr)}`,
          { headers: getGroceryAuthHeaders(session), signal }
        );
        if (signal?.aborted || expensesSeqRef.current !== seq) return;
        if (res.ok) {
          const data = await res.json();
          if (expensesSeqRef.current === seq) {
            setExpenses(Array.isArray(data) ? data : []);
          }
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        console.error("Failed to fetch expenses", err);
      }
    },
    [apiBaseUrl, branchId, session]
  );

  useEffect(() => {
    const controller = new AbortController();
    fetchClosingPreview(countDate, controller.signal);
    fetchExpenses(countDate, controller.signal);
    return () => controller.abort();
  }, [countDate, fetchClosingPreview, fetchExpenses]);

  // Today Sales & Expenses
  const todaySales = useMemo(() => {
    return (sales || []).filter((s) => extractRecordDate(s.sale_date, s.created_at) === countDate);
  }, [sales, countDate]);

  const todayCashSales = useMemo(() => {
    return todaySales.filter(
      (s) => (s.payment_method || "Cash").toLowerCase().trim() === "cash"
    );
  }, [todaySales]);

  const cashVouchers: CashVoucherEntry[] = useMemo(() => {
    const map = new Map<string, { paid: number; total: number }>();
    todayCashSales.forEach((s) => {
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
  }, [todayCashSales]);

  const todayExpenses = useMemo(() => {
    return expenses.filter((e) => e.cost_date === countDate);
  }, [expenses, countDate]);

  const todayCashExpenses = useMemo(() => {
    return todayExpenses.filter(
      (e) => (e.payment_method || "Cash").toLowerCase().trim() === "cash"
    );
  }, [todayExpenses]);

  const todayCashExpensesTotal = useMemo(() => {
    return todayCashExpenses.reduce((sum, e) => sum + (Number(e.amount) || 0), 0);
  }, [todayCashExpenses]);

  const todayOnlineExpensesTotal = useMemo(() => {
    return todayExpenses
      .filter((e) => (e.payment_method || "").toLowerCase().trim() !== "cash")
      .reduce((sum, e) => sum + (Number(e.amount) || 0), 0);
  }, [todayExpenses]);

  const todayExpensesTotal = todayCashExpensesTotal + todayOnlineExpensesTotal;

  // Accounting Calculation Engine
  const startingCash = useMemo(() => {
    return Math.max(0, parseFloat(startingCashStr.replace(/,/g, "")) || 0);
  }, [startingCashStr]);

  // Physical Cash Counted
  const calculatedCashTotal = useMemo(() => {
    return BILL_LIST.reduce((acc, bill) => {
      const q = billQty[String(bill)] || 0;
      return acc + bill * q;
    }, 0);
  }, [billQty]);

  // System Cash Sales
  const systemCashSales = useMemo(() => {
    return previewData ? Number(previewData.system_cash_sales || 0) : 0;
  }, [previewData]);

  // Drawer Cash Expenses
  const cashExpenses = useMemo(() => {
    if (previewData && previewData.cash_expenses !== undefined) {
      return Number(previewData.cash_expenses || 0);
    }
    return todayCashExpensesTotal;
  }, [previewData, todayCashExpensesTotal]);

  // Digital Calculations
  const systemOnlineSales = useMemo(() => {
    return previewData ? Number(previewData.system_online_sales || 0) : 0;
  }, [previewData]);

  const onlineExpenses = useMemo(() => {
    if (previewData && previewData.online_expenses !== undefined) {
      return Number(previewData.online_expenses || 0);
    }
    return todayOnlineExpensesTotal;
  }, [previewData, todayOnlineExpensesTotal]);

  const totalDigitalEntered = useMemo(() => {
    return Object.values(digitalAmounts).reduce((sum, str) => {
      const val = parseFloat(str.replace(/,/g, "")) || 0;
      return sum + val;
    }, 0);
  }, [digitalAmounts]);

  const digitalExpensesByMethod = useMemo(() => {
    const map: Record<string, number> = {};
    if (previewData?.online_expenses_by_method) {
      Object.entries(previewData.online_expenses_by_method).forEach(([k, v]) => {
        map[k] = Number(v || 0);
      });
    } else {
      todayExpenses
        .filter((e) => (e.payment_method || "").toLowerCase().trim() !== "cash")
        .forEach((e) => {
          const m = e.payment_method || "Other";
          map[m] = (map[m] || 0) + (Number(e.amount) || 0);
        });
    }
    return map;
  }, [previewData, todayExpenses]);

  const moneyCheckSummary = useMemo(() => {
    return buildMoneyCheckSummary({
      hasSavedClosing: Boolean(existingClosing),
      startingCash,
      systemCashSales,
      systemOnlineSales,
      systemOnlineByMethod: previewData?.system_online_by_method || {},
      cashExpenses,
      onlineExpenses,
      onlineExpensesByMethod: digitalExpensesByMethod,
      actualCash: calculatedCashTotal,
      actualOnline: totalDigitalEntered,
      actualOnlineByMethod: digitalAmounts,
      availableMethods,
    });
  }, [
    availableMethods,
    calculatedCashTotal,
    cashExpenses,
    digitalAmounts,
    digitalExpensesByMethod,
    existingClosing,
    onlineExpenses,
    previewData,
    startingCash,
    systemCashSales,
    systemOnlineSales,
    totalDigitalEntered,
  ]);

  const totalCounted = moneyCheckSummary.totalCounted;
  const totalExpected = moneyCheckSummary.totalExpected;
  const isPendingCount = moneyCheckSummary.isOverallPending;
  const overallTone = getMoneyDiffTone(moneyCheckSummary.netDiff, moneyCheckSummary.isOverallPending);

  // Handlers
  const handlePrevDay = () => {
    const [y, m, day] = countDate.split("-").map(Number);
    const d = new Date(y, m - 1, day - 1);
    handleDateChange(getLocalTodayString(d));
  };

  const handleNextDay = () => {
    const [y, m, day] = countDate.split("-").map(Number);
    const d = new Date(y, m - 1, day + 1);
    handleDateChange(getLocalTodayString(d));
  };

  const handleUpdateBillQty = (bill: number, qty: number) => {
    setBillQty((prev) => ({
      ...prev,
      [String(bill)]: Math.max(0, qty),
    }));
  };

  const handleUpdateDigitalAmount = (method: string, val: string) => {
    setDigitalAmounts((prev) => ({
      ...prev,
      [method]: val,
    }));
  };

  const handleResetAll = () => {
    if (!window.confirm(isMy ? "ယနေ့ စာရင်းအားလုံးကို ရှင်းလင်းမည်လား?" : "Clear all count inputs for today?")) return;
    const bQty: Record<string, number> = {};
    BILL_LIST.forEach((b) => {
      bQty[String(b)] = 0;
    });
    setBillQty(bQty);
    setStartingCashStr("");
    setCountNotes("");
    setDigitalAmounts({});
    try {
      localStorage.removeItem(getDraftKey(countDate));
    } catch {}
    showToast("info", isMy ? "စာရင်းများ ရှင်းလင်းပြီးပါပြီ" : "Inputs cleared");
  };

  // Edit Expense Trigger
  const [expPhotos, setExpPhotos] = useState<string[]>([]);
  const [editingExpenseCategory, setEditingExpenseCategory] = useState<string>("Other");

  const handleEditExpense = (expense: any, e?: React.MouseEvent) => {
    e?.stopPropagation();
    setEditingExpenseId(expense.id);
    setEditingExpenseCategory(expense.category || "Other");
    setExpAmount(String(expense.amount || ""));
    setExpDescription(expense.description || expense.category || "");
    setExpMethod(expense.payment_method || "Cash");
    const imgs = Array.isArray(expense.image_urls) && expense.image_urls.length > 0
      ? expense.image_urls
      : expense.image_url
      ? [expense.image_url]
      : [];
    setExpPhotos(imgs);
    setIsRecordExpenseOpen(true);
  };

  // Save Expense (Create or Update)
  const handleSaveExpense = async () => {
    if (submittingExpense) return;
    const amt = parseFloat(expAmount.replace(/,/g, ""));
    const descClean = expDescription.trim();
    if (!amt || amt <= 0) {
      showToast("error", isMy ? "ကျေးဇူးပြု၍ ငွေပမာဏ ထည့်သွင်းပါ" : "Please enter a valid amount");
      return;
    }
    if (!descClean) {
      showToast("error", isMy ? "အသုံးစရိတ် ဖော်ပြချက် ထည့်သွင်းပါ" : "Please enter expense description");
      return;
    }

    setSubmittingExpense(true);
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (session?.access_token) {
        headers["Authorization"] = `Bearer ${session.access_token}`;
      }

      if (editingExpenseId) {
        const editingExpense = expenses.find((e) => e.id === editingExpenseId);
        // Update existing expense (preserve original category)
        const updatePayload = {
          cost_date: countDate,
          category: editingExpenseCategory || "Other",
          amount: amt,
          payment_method: expMethod,
          description: descClean,
          image_url: expPhotos[0] || null,
          image_urls: expPhotos,
          ...((editingExpense as any)?.version !== undefined ? { expected_version: (editingExpense as any).version } : {}),
        };

        const res = await fetch(`${apiBaseUrl}/api/grocery/general-costs/${editingExpenseId}`, {
          method: "PUT",
          headers,
          body: JSON.stringify(updatePayload),
        });

        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(extractGroceryErrorMessage(err, "Failed to update expense"));
        }

        showToast("success", isMy ? "အသုံးစရိတ် ပြင်ဆင်ပြီးပါပြီ" : "Expense updated");
      } else {
        // Create new expense
        const createPayload = {
          branch_id: branchId,
          cost_date: countDate,
          category: "Other",
          amount: amt,
          payment_method: expMethod,
          description: descClean,
          operator_name: session?.user?.name || "Staff",
          image_url: expPhotos[0] || null,
          image_urls: expPhotos,
        };

        const expenseKey = getSubmissionIdempotencyKey(expenseSubmitKeyRef, createPayload);
        const res = await fetch(`${apiBaseUrl}/api/grocery/general-costs`, {
          method: "POST",
          headers: { ...headers, "Idempotency-Key": expenseKey },
          body: JSON.stringify(createPayload),
        });

        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(extractGroceryErrorMessage(err, "Failed to add expense"));
        }
        expenseSubmitKeyRef.current = null;

        showToast("success", isMy ? "အသုံးစရိတ် ထည့်သွင်းပြီးပါပြီ" : "Expense saved");
      }

      invalidateGroceryOfflineCaches();
      setIsRecordExpenseOpen(false);
      setEditingExpenseId(null);
      setEditingExpenseCategory("Other");
      setExpAmount("");
      setExpDescription("");
      setExpPhotos([]);
      await Promise.all([fetchExpenses(countDate), fetchClosingPreview(countDate)]);
      void onRefreshData?.("money");
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : "Error saving expense");
    } finally {
      setSubmittingExpense(false);
    }
  };

  // Delete Expense
  const handleDeleteExpense = async (costId: number, e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (deletingExpenseId !== null) return;
    if (!window.confirm(isMy ? "ဤအသုံးစာရင်းကို ဖျက်ရန် သေချာပါသလား?" : "Delete this expense record?")) return;
    setDeletingExpenseId(costId);
    try {
      const res = await fetch(`${apiBaseUrl}/api/grocery/general-costs/${costId}`, {
        method: "DELETE",
        headers: getGroceryAuthHeaders(session),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(extractGroceryErrorMessage(err, "Failed to delete expense"));
      }
      invalidateGroceryOfflineCaches();
      setExpenses((prev) => prev.filter((c) => c.id !== costId));
      showToast("success", isMy ? "အသုံးစရိတ် ဖျက်ပြီးပါပြီ" : "Expense deleted");
      await fetchClosingPreview(countDate);
      void onRefreshData?.("money");
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : "Error deleting expense");
    } finally {
      setDeletingExpenseId(null);
    }
  };

  // Add Payment Method
  const handleAddPaymentMethod = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isAddingPayment) return;
    const cleanName = newPaymentName.trim();
    if (!cleanName) return;
    if (availableMethods.some((m) => m.toLowerCase().trim() === cleanName.toLowerCase())) {
      showToast("error", isMy ? "ဤငွေပေးချေမှု နည်းလမ်း ရှိပြီးသားဖြစ်ပါသည်" : "Payment method already exists");
      return;
    }
    setIsAddingPayment(true);
    try {
      const res = await fetch(`${apiBaseUrl}/api/grocery/payment-methods`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}),
        },
        body: JSON.stringify({ name: cleanName }),
      });
      if (res.ok) {
        invalidateGroceryOfflineCaches();
        const created = await res.json();
        const createdName = typeof created === "string" ? created : created.name || cleanName;
        setAvailableMethods((prev) => Array.from(new Set([...prev, createdName])));
        setDigitalAmounts((prev) => ({ ...prev, [createdName]: "" }));
        showToast("success", `Payment method "${createdName}" added.`);
        setNewPaymentName("");
        onRefreshData?.("meta");
      } else {
        const err = await res.json().catch(() => ({}));
        showToast("error", extractGroceryErrorMessage(err, "Failed to add payment method"));
      }
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : "Error adding payment method");
    } finally {
      setIsAddingPayment(false);
    }
  };

  // Delete Payment Method
  const handleDeletePaymentMethod = async (methodName: string, e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (deletingMethodName !== null) return;
    const cleanName = methodName.trim();
    if (cleanName.toLowerCase() === "cash") {
      showToast("error", isMy ? "မူလ 'Cash' နည်းလမ်းကို ဖျက်၍မရပါ" : "Default payment method 'Cash' cannot be deleted.");
      return;
    }
    if (!window.confirm(isMy ? `"${cleanName}" ကို ဖျက်ရန် သေချာပါသလား?` : `Delete payment method "${cleanName}"?`)) return;
    setDeletingMethodName(cleanName);
    try {
      const res = await fetch(`${apiBaseUrl}/api/grocery/payment-methods/${encodeURIComponent(cleanName)}`, {
        method: "DELETE",
        headers: session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {},
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(extractGroceryErrorMessage(err, "Failed to delete payment method"));
      }
      invalidateGroceryOfflineCaches();
      setAvailableMethods((prev) => prev.filter((m) => m.toLowerCase().trim() !== cleanName.toLowerCase()));
      setDigitalAmounts((prev) => {
        const next = { ...prev };
        delete next[cleanName];
        return next;
      });
      showToast("success", `Payment method "${cleanName}" deleted.`);
      onRefreshData?.("meta");
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : "Error deleting payment method");
    } finally {
      setDeletingMethodName(null);
    }
  };

  // Rename Payment Method
  const handleStartRenameMethod = (methodName: string, e?: React.MouseEvent) => {
    e?.stopPropagation();
    setEditingMethodName(methodName);
    setEditMethodInputValue(methodName);
  };

  const handleSaveRenameMethod = async (oldName: string) => {
    if (isUpdatingPayment) return;
    const cleanNewName = editMethodInputValue.trim();
    if (!cleanNewName || cleanNewName.toLowerCase() === oldName.toLowerCase()) {
      setEditingMethodName(null);
      return;
    }
    if (availableMethods.some((m) => m.toLowerCase().trim() === cleanNewName.toLowerCase())) {
      showToast("error", isMy ? "ဤငွေပေးချေမှု နည်းလမ်း ရှိပြီးသားဖြစ်ပါသည်" : "Payment method already exists");
      return;
    }

    setIsUpdatingPayment(true);
    try {
      const res = await fetch(`${apiBaseUrl}/api/grocery/payment-methods/${encodeURIComponent(oldName)}`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}),
        },
        body: JSON.stringify({ name: cleanNewName }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(extractGroceryErrorMessage(err, "Failed to rename payment method"));
      }
      invalidateGroceryOfflineCaches();
      setAvailableMethods((prev) => prev.map((m) => (m === oldName ? cleanNewName : m)));
      setDigitalAmounts((prev) => {
        const next = { ...prev };
        if (oldName in next) {
          next[cleanNewName] = next[oldName];
          delete next[oldName];
        }
        return next;
      });
      showToast("success", `Payment method updated to "${cleanNewName}"`);
      setEditingMethodName(null);
      onRefreshData?.("meta");
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : "Error updating payment method");
    } finally {
      setIsUpdatingPayment(false);
    }
  };

  // Save Closing
  const handleSaveClosing = async () => {
    if (loading) return;
    setLoading(true);
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (session?.access_token) {
        headers["Authorization"] = `Bearer ${session.access_token}`;
      }

      const digitalSerialized: Record<string, number> = {};
      Object.entries(digitalAmounts).forEach(([m, val]) => {
        const num = parseFloat(val.replace(/,/g, "")) || 0;
        if (num > 0) digitalSerialized[m] = num;
      });

      const payload = {
        branch_id: branchId,
        closing_date: countDate,
        operator_name: session?.user?.name || "Cashier",
        starting_cash: startingCash,
        cash_breakdown: billQty,
        cash_total: calculatedCashTotal,
        online_breakdown: digitalSerialized,
        online_total: totalDigitalEntered,
        notes: countNotes || null,
      };

      const closingKey = getSubmissionIdempotencyKey(closingSubmitKeyRef, payload);
      const res = await fetch(`${apiBaseUrl}/api/grocery/daily-closings`, {
        method: "POST",
        headers: { ...headers, "Idempotency-Key": closingKey },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(extractGroceryErrorMessage(err, "Failed to save settlement"));
      }
      closingSubmitKeyRef.current = null;

      invalidateGroceryOfflineCaches();
      showToast("success", isMy ? "နေ့စဉ် ရှင်းတမ်း သိမ်းဆည်းပြီးပါပြီ" : "Daily settlement saved successfully");
      try {
        localStorage.removeItem(getDraftKey(countDate));
      } catch {}
      await fetchClosingPreview(countDate);
      void onRefreshData?.("money");
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : "Error saving settlement");
    } finally {
      setLoading(false);
    }
  };

  const handleOpenDatePicker = () => {
    if (dateInputRef.current) {
      if (typeof dateInputRef.current.showPicker === "function") {
        try {
          dateInputRef.current.showPicker();
          return;
        } catch {
          // Fall back to focus/click
        }
      }
      dateInputRef.current.click();
    }
  };

  return (
    <div className="min-h-full bg-bg-subtle space-y-2.5 max-w-lg mx-auto pb-40 text-text-primary antialiased">
      {/* 1. Sub-Header Toolbar (Full-Bleed Date Stepper, Clear, History) */}
      <div className="bg-bg-base border-b border-border px-3 py-2 flex items-center justify-between gap-2">
        {/* Date Stepper + Native Calendar Picker */}
        <div className="inline-flex items-center gap-0.5 bg-bg-subtle border border-border/60 rounded-xl p-0.5 shrink-0">
          <button
            type="button"
            onClick={handlePrevDay}
            title={isMy ? "ယခင်နေ့" : "Previous Day"}
            aria-label={isMy ? "ယခင်နေ့" : "Previous Day"}
            className="min-w-[40px] min-h-[40px] rounded-lg text-text-secondary hover:text-text-primary hover:bg-bg-base active:scale-95 transition-transform flex items-center justify-center touch-manipulation cursor-pointer"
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
                {countDate}
              </span>
            </button>
            <input
              ref={dateInputRef}
              type="date"
              value={countDate}
              onChange={(e) => {
                if (e.target.value) handleDateChange(e.target.value);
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
              aria-label={isMy ? "ရက်စွဲရွေးရန်" : "Select Date"}
            />
          </div>
          <button
            type="button"
            onClick={handleNextDay}
            title={isMy ? "နောက်နေ့" : "Next Day"}
            aria-label={isMy ? "နောက်နေ့" : "Next Day"}
            className="min-w-[40px] min-h-[40px] rounded-lg text-text-secondary hover:text-text-primary hover:bg-bg-base active:scale-95 transition-transform flex items-center justify-center touch-manipulation cursor-pointer"
          >
            <ChevronRightIcon className="w-4 h-4" />
          </button>
        </div>

        {/* Action Shortcuts */}
        <div className="flex items-center gap-1.5 shrink-0">
          <MobileButton
            variant="destructive-ghost"
            size="sm"
            className="min-h-[38px] px-2.5"
            onClick={handleResetAll}
          >
            {isMy ? "ရှင်းမည်" : "Clear"}
          </MobileButton>
          {onNavigateToRecord && (
            <MobileButton
              variant="ghost"
              size="sm"
              className="min-h-[38px] text-brand hover:bg-brand/10 font-bold px-2.5"
              icon={<HistoryIcon className="w-3.5 h-3.5" />}
              onClick={() => onNavigateToRecord("closings")}
            >
              {isMy ? "မှတ်တမ်း" : "History"}
            </MobileButton>
          )}
        </div>
      </div>

      {/* 2. Top Settlement Status Card (Focal Summary Card) */}
      <div className="px-3.5 pt-1">
        <section className="bg-bg-base border border-border/80 rounded-2xl p-4 shadow-2xs space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-xs text-text-muted font-bold uppercase tracking-wider truncate">
              {isMy ? "စာရင်းချိန်ကိုက်မှု" : "Settlement Status"}
            </span>
            {existingClosing && (
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300 bg-emerald-500/10 border border-emerald-500/20 px-2 py-0.5 rounded-full shrink-0">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" />
                {isMy ? "သိမ်းပြီး" : "Saved"}
              </span>
            )}
          </div>

          {/* Status Badge */}
          <span
            className={`px-3 py-1 rounded-full text-xs font-mono font-black tabular-nums border transition-all inline-flex items-center gap-1 shrink-0 ${getToneBadgeClass(
              overallTone
            )}`}
          >
            {overallTone === "balanced" && <CheckIcon className="w-3.5 h-3.5" />}
            <span>{formatMoneyDiffStatus(moneyCheckSummary.netDiff, isPendingCount, isMy)}</span>
          </span>
        </div>

        {/* 2 Core Figures */}
        <div className="flex items-baseline justify-between gap-3 pt-0.5">
          <div>
            <div className="text-xs text-text-muted font-medium">
              {isMy ? "ရေတွက်ရရှိငွေ" : "Actual Total"}
            </div>
            <div className="text-2xl font-black font-mono tabular-nums text-text-primary tracking-tight">
              {formatMMK(totalCounted)}
            </div>
          </div>
          <div className="text-right">
            <div className="text-xs text-text-muted font-medium">
              {isMy ? "စနစ်အလိုအရရှိရမည့်ငွေ" : "Expected Total"}
            </div>
            <div className="text-lg font-black font-mono tabular-nums text-text-muted">
              {formatMMK(totalExpected)}
            </div>
          </div>
        </div>

        {/* View Details Trigger */}
        <button
          type="button"
          onClick={() => setIsDetailsOpen(true)}
          className="w-full min-h-[42px] rounded-xl bg-bg-subtle/70 hover:bg-bg-subtle border border-border/70 flex items-center justify-center gap-1.5 text-xs text-emerald-700 dark:text-emerald-300 font-bold active:scale-[0.99] transition-colors cursor-pointer touch-manipulation"
        >
          <span>{isMy ? "အသေးစိတ် ကြည့်မည်" : "View Details"}</span>
          <ChevronDownIcon className="w-3.5 h-3.5" />
        </button>
        </section>
      </div>

      {/* 3. Collapsible Section 1: Cash & Float (Full-Bleed) */}
      <section className="bg-bg-base border-y border-border/70 overflow-hidden transition-all">
        {/* Header */}
        <div
          onClick={() => setIsCashOpen((prev) => !prev)}
          className="min-h-[52px] px-4 py-3 flex items-center justify-between cursor-pointer select-none bg-bg-base hover:bg-bg-subtle/50 transition-colors touch-manipulation"
        >
          <div className="flex items-center gap-2.5">
            <span className="w-7 h-7 rounded-lg bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
              <BanknotesIcon className="w-4 h-4" />
            </span>
            <span className="text-xs font-black text-text-primary uppercase tracking-wider">
              {isMy ? "ငွေသား ရေတွက်ခြင်း" : "Cash Counting"}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs font-mono font-bold tabular-nums text-emerald-700 dark:text-emerald-300">
              {calculatedCashTotal.toLocaleString()} MMK
            </span>
            <ChevronDownIcon
              className={`w-4 h-4 text-text-muted transition-transform duration-200 ${
                isCashOpen ? "rotate-180" : ""
              }`}
            />
          </div>
        </div>

        {/* Content */}
        {isCashOpen && (
          <div className="p-4 pt-2 border-t border-border/60 space-y-3 bg-bg-subtle/40">
            {/* Starting Float */}
            <div className="flex items-center justify-between py-2 border-b border-border/60 text-xs gap-3">
              <div className="min-w-0">
                <span className="text-text-primary font-bold text-xs block">
                  {isMy ? "မနက်ဖွင့် အစငွေ" : "Starting Cash"}
                </span>
                <span className="text-xs text-text-muted">
                  {isMy ? "အံဆွဲထဲရှိ အစငွေ" : "Starting change in drawer"}
                </span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <input
                  autoComplete="off"
                  type="number"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  min="0"
                  value={startingCashStr === "0" ? "" : startingCashStr}
                  onFocus={(e) => e.target.select()}
                  onChange={(e) => setStartingCashStr(e.target.value)}
                  placeholder="0"
                  className="w-28 h-11 px-3 text-right rounded-xl bg-bg-base border border-border text-sm font-mono font-bold tabular-nums text-text-primary shadow-2xs focus:outline-none focus:ring-2 focus:ring-brand/20 focus:border-brand transition-colors"
                />
                <span className="text-xs text-text-muted font-mono font-bold">MMK</span>
              </div>
            </div>

            {/* Denomination Steppers (44px touch targets) */}
            <div className="space-y-2 pt-0.5">
              {BILL_LIST.slice().reverse().map((bill) => {
                const qty = billQty[String(bill)] || 0;
                const subtotal = bill * qty;

                return (
                  <div key={bill} className="flex items-center justify-between py-0.5 text-xs gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="font-mono font-bold tabular-nums text-xs text-text-primary">
                        {bill.toLocaleString()} MMK
                      </span>
                      <span className={`font-mono tabular-nums text-xs truncate ${qty > 0 ? "text-brand font-bold" : "text-text-muted"}`}>
                        ({subtotal.toLocaleString()})
                      </span>
                    </div>

                    <div className="flex items-center rounded-xl bg-bg-base border border-border p-0.5 h-11 shadow-2xs shrink-0">
                      <button
                        type="button"
                        aria-label={`Decrease ${bill} MMK count`}
                        onClick={() => handleUpdateBillQty(bill, Math.max(0, qty - 1))}
                        className="w-10 h-full rounded-lg bg-bg-subtle text-text-primary font-bold text-base active:scale-90 flex items-center justify-center touch-manipulation cursor-pointer"
                      >
                        −
                      </button>
                      <input
                        autoComplete="off"
                        type="number"
                        inputMode="numeric"
                        pattern="[0-9]*"
                        min="0"
                        value={qty === 0 ? "" : qty}
                        placeholder="0"
                        onFocus={(e) => e.target.select()}
                        onChange={(e) => {
                          const cleanStr = e.target.value.replace(/\D/g, "");
                          const parsed = parseInt(cleanStr, 10);
                          handleUpdateBillQty(bill, isNaN(parsed) ? 0 : parsed);
                        }}
                        className="w-12 h-full text-center font-mono font-bold tabular-nums text-sm bg-transparent focus:outline-none"
                      />
                      <button
                        type="button"
                        aria-label={`Increase ${bill} MMK count`}
                        onClick={() => handleUpdateBillQty(bill, qty + 1)}
                        className="w-10 h-full rounded-lg bg-brand text-white font-bold text-base shadow-2xs active:scale-90 flex items-center justify-center touch-manipulation cursor-pointer"
                      >
                        +
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </section>

      {/* 4. Collapsible Section 2: Digital Payments (Full-Bleed) */}
      <section className="bg-bg-base border-y border-border/70 overflow-hidden transition-all">
        {/* Header */}
        <div
          onClick={() => setIsDigitalOpen((prev) => !prev)}
          className="min-h-[52px] px-4 py-3 flex items-center justify-between cursor-pointer select-none bg-bg-base hover:bg-bg-subtle/50 transition-colors touch-manipulation"
        >
          <div className="flex items-center gap-2.5">
            <span className="w-7 h-7 rounded-lg bg-blue-500/10 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
              <SmartphoneIcon className="w-4 h-4" />
            </span>
            <span className="text-xs font-black text-text-primary uppercase tracking-wider">
              {isMy ? "အွန်လိုင်းငွေစာရင်း" : "Digital Payments"}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs font-mono font-bold tabular-nums text-blue-600 dark:text-blue-400">
              {totalDigitalEntered.toLocaleString()} MMK
            </span>
            <ChevronDownIcon
              className={`w-4 h-4 text-text-muted transition-transform duration-200 ${
                isDigitalOpen ? "rotate-180" : ""
              }`}
            />
          </div>
        </div>

        {/* Content */}
        {isDigitalOpen && (
          <div className="p-4 pt-2 border-t border-border/60 space-y-3 bg-bg-subtle/40">
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setIsManageMethodsOpen(true)}
                className="min-h-[38px] px-3 rounded-xl bg-blue-500/10 text-blue-600 dark:text-blue-400 inline-flex items-center gap-1.5 text-xs font-bold hover:bg-blue-500/15 transition-colors cursor-pointer touch-manipulation"
              >
                <SettingsIcon className="w-3.5 h-3.5" />
                <span>{isMy ? "နည်းလမ်းများ စီမံမည်" : "Manage Payment Methods"}</span>
              </button>
            </div>

            <div className="space-y-2.5">
              {nonCashMethods.map((method) => {
                const val = digitalAmounts[method] || "";

                return (
                  <div key={method} className="flex items-center justify-between text-xs gap-3">
                    <span className="font-bold text-sm text-text-primary truncate">{method}</span>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <input
                        autoComplete="off"
                        type="number"
                        inputMode="numeric"
                        pattern="[0-9]*"
                        min="0"
                        value={val === "0" ? "" : val}
                        placeholder="0"
                        onFocus={(e) => e.target.select()}
                        onChange={(e) => handleUpdateDigitalAmount(method, e.target.value)}
                        className="w-36 h-11 px-3 text-right rounded-xl bg-bg-base border border-border text-sm font-mono font-bold tabular-nums text-text-primary shadow-2xs focus:outline-none focus:ring-2 focus:ring-brand/20 focus:border-brand transition-colors"
                      />
                      <span className="text-xs text-text-muted font-mono font-bold">MMK</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </section>

      {/* 5. Collapsible Section 3: Expenses (Full-Bleed) */}
      <section className="bg-bg-base border-y border-border/70 overflow-hidden transition-all">
        {/* Header */}
        <div
          onClick={() => setIsExpensesOpen((prev) => !prev)}
          className="min-h-[52px] px-4 py-3 flex items-center justify-between cursor-pointer select-none bg-bg-base hover:bg-bg-subtle/50 transition-colors touch-manipulation"
        >
          <div className="flex items-center gap-2.5">
            <span className="w-7 h-7 rounded-lg bg-amber-500/10 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
              <ReceiptIcon className="w-4 h-4" />
            </span>
            <span className="text-xs font-black text-text-primary uppercase tracking-wider">
              {isMy ? "ဆိုင်အသုံးစရိတ်" : "Expenses"}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs font-mono font-bold tabular-nums text-text-secondary">
              {todayExpenses.length} {isMy ? "ခု" : "items"} · {todayExpensesTotal.toLocaleString()} MMK
            </span>
            <ChevronDownIcon
              className={`w-4 h-4 text-text-muted transition-transform duration-200 ${
                isExpensesOpen ? "rotate-180" : ""
              }`}
            />
          </div>
        </div>

        {/* Content */}
        {isExpensesOpen && (
          <div className="p-4 pt-2 border-t border-border/60 space-y-3 bg-bg-subtle/40">
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => {
                  setEditingExpenseId(null);
                  setEditingExpenseCategory("Other");
                  setExpAmount("");
                  setExpDescription("");
                  setExpMethod("Cash");
                  setExpPhotos([]);
                  setIsRecordExpenseOpen(true);
                }}
                className="min-h-[40px] px-3.5 rounded-xl bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 text-xs font-bold hover:bg-emerald-500/15 transition-colors cursor-pointer touch-manipulation"
              >
                + {isMy ? "အသုံးစရိတ်သစ်ထည့်" : "Record New Expense"}
              </button>
            </div>

            <div className="space-y-2 text-xs">
              {todayExpenses.length === 0 ? (
                <div className="text-xs text-text-muted italic py-2 text-center">
                  {isMy ? "အသုံးစရိတ် မရှိသေးပါ" : "No expenses recorded"}
                </div>
              ) : (
                todayExpenses.map((e) => (
                  <div
                    key={e.id}
                    className="flex items-center justify-between p-2.5 rounded-xl bg-bg-base border border-border/70 gap-2 hover:border-brand/35 transition-colors"
                  >
                    <div
                      onClick={() => handleEditExpense(e)}
                      className="flex items-center gap-1.5 min-w-0 flex-1 cursor-pointer"
                    >
                      <span className="font-semibold text-sm text-text-primary truncate">
                        {e.description || e.category}
                      </span>
                      <span
                        className={`text-xs shrink-0 font-bold ${
                          (e.payment_method || "Cash").toLowerCase().trim() === "cash"
                            ? "text-amber-600 dark:text-amber-400"
                            : "text-blue-600 dark:text-blue-400"
                        }`}
                      >
                        ({e.payment_method || "Cash"})
                      </span>
                    </div>
                    <div className="flex items-center gap-1 font-mono tabular-nums shrink-0">
                      <span className="font-bold text-sm mr-1">{Number(e.amount).toLocaleString()}</span>
                      <button
                        type="button"
                        onClick={(evt) => handleEditExpense(e, evt)}
                        className="min-w-[40px] min-h-[40px] rounded-xl hover:bg-bg-subtle text-text-muted hover:text-brand flex items-center justify-center transition-colors cursor-pointer touch-manipulation"
                        title={isMy ? "ပြင်ဆင်မည်" : "Edit"}
                      >
                        <PencilIcon className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        disabled={deletingExpenseId === e.id}
                        onClick={(evt) => handleDeleteExpense(e.id, evt)}
                        className="min-w-[40px] min-h-[40px] rounded-xl hover:bg-rose-500/10 text-rose-500 hover:text-rose-700 disabled:opacity-40 flex items-center justify-center transition-colors cursor-pointer touch-manipulation"
                        title={isMy ? "ဖျက်မည်" : "Delete"}
                      >
                        <TrashIcon className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </section>

      {/* 6. Note Input (Full-Bleed) */}
      <section className="bg-bg-base border-y border-border/70 px-4 py-3.5 space-y-1.5">
        <label className="block text-xs font-semibold text-text-secondary">
          {isMy ? "မှတ်ချက် (ရွေးချယ်နိုင်သည်)" : "Note (optional)"}
        </label>
        <input
          autoComplete="off"
          type="text"
          value={countNotes}
          onChange={(e) => setCountNotes(e.target.value)}
          placeholder={isMy ? "မှတ်ချက်..." : "Note..."}
          className="w-full h-11 px-3.5 text-sm rounded-xl bg-bg-subtle border border-border text-text-primary focus:outline-none focus:ring-2 focus:ring-brand/20 focus:border-brand focus:bg-bg-base transition-colors"
        />
      </section>

      {/* 7. Sticky Floating Settlement Confirmation Bar */}
      <div
        className="fixed left-0 right-0 px-3.5 py-2.5 bg-bg-base/95 backdrop-blur-md border-t border-border flex items-center justify-between gap-3 shadow-lg z-30 max-w-lg mx-auto"
        style={{ bottom: "calc(64px + max(6px, env(safe-area-inset-bottom)))" }}
      >
        <div
          className={`text-xs font-black font-mono tabular-nums flex items-center gap-1.5 min-w-0 ${getToneTextClass(
            overallTone
          )}`}
        >
          {overallTone === "balanced" && <CheckIcon className="w-4 h-4 shrink-0" />}
          <span className="truncate">{formatMoneyDiffStatus(moneyCheckSummary.netDiff, isPendingCount, isMy)}</span>
        </div>

        <MobileButton
          variant="primary"
          size="lg"
          className="min-h-[48px] px-5 shrink-0"
          onClick={handleSaveClosing}
          disabled={loading}
          icon={!loading ? <CheckIcon className="w-4 h-4" /> : undefined}
        >
          {loading
            ? (isMy ? "သိမ်းနေသည်..." : "Saving...")
            : (existingClosing
              ? (isMy ? "စာရင်းပြင်မည်" : "Update Money")
              : (isMy ? "စာရင်းအတည်ပြုမည်" : "Confirm Money"))}
        </MobileButton>
      </div>

      {/* ================= PANEL 1: DETAILS (VIEW DETAILS DRAWER) ================= */}
      {isDetailsOpen && (
        <div
          className="fixed inset-0 bg-black/60 backdrop-blur-xs z-50 flex items-end justify-center animate-fade-in"
          onClick={() => setIsDetailsOpen(false)}
        >
          <div
            className="w-full max-w-lg bg-bg-base rounded-t-3xl border-t border-border shadow-2xl max-h-[88vh] flex flex-col animate-slide-up"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="pt-2.5 pb-1 flex justify-center shrink-0">
              <div className="w-10 h-1 bg-border-strong/70 rounded-full" />
            </div>

            {/* Header */}
            <div className="px-4 pb-3 pt-1 flex items-center justify-between border-b border-border shrink-0">
              <div>
                <h3 className="text-base font-black text-text-primary tracking-tight">
                  {isMy ? "ငွေစစ်ဆေးချက် အသေးစိတ်" : "Money Check Details"}
                </h3>
                <p className="text-xs text-text-muted font-medium mt-0.5">
                  {isMy ? "ဖော်မြူလာ ကြည့်ရန် နှိပ်ပါ" : "Tap sections to view formula"}
                </p>
              </div>
              <button
                type="button"
                aria-label="Close"
                onClick={() => setIsDetailsOpen(false)}
                className="min-w-[44px] min-h-[44px] -mr-1.5 rounded-full text-text-muted hover:text-text-primary hover:bg-bg-subtle flex items-center justify-center transition-colors cursor-pointer touch-manipulation"
              >
                <XIcon className="w-5 h-5" />
              </button>
            </div>

            {/* Content Body: Unified Money Check Breakdown */}
            <div className="p-4 overflow-y-auto overscroll-y-contain flex-1">
              <MoneyCheckDetails
                summary={moneyCheckSummary}
                cashVouchers={cashVouchers}
                isMy={isMy}
                layout="stacked"
                defaultSectionsOpen={false}
              />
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
                onClick={() => setIsDetailsOpen(false)}
              >
                {isMy ? "ပိတ်မည်" : "Close"}
              </MobileButton>
            </div>
          </div>
        </div>
      )}

      {/* ================= PANEL 2: RECORD / EDIT EXPENSE ================= */}
      {isRecordExpenseOpen && (
        <div
          className="fixed inset-0 bg-black/60 backdrop-blur-xs z-50 flex items-end justify-center animate-fade-in"
          onClick={() => {
            if (submittingExpense) return;
            setIsRecordExpenseOpen(false);
            setEditingExpenseId(null);
            setEditingExpenseCategory("Other");
            setExpPhotos([]);
          }}
        >
          <div
            className="w-full max-w-lg bg-bg-base rounded-t-3xl border-t border-border shadow-2xl max-h-[88vh] flex flex-col animate-slide-up"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="pt-2.5 pb-1 flex justify-center shrink-0">
              <div className="w-10 h-1 bg-border-strong/70 rounded-full" />
            </div>

            <div className="px-4 pb-3 pt-1 flex items-center justify-between border-b border-border shrink-0">
              <h3 className="text-sm font-black text-text-primary flex items-center gap-2">
                <span className="w-7 h-7 rounded-lg bg-amber-500/10 text-amber-600 dark:text-amber-400 flex items-center justify-center">
                  <ReceiptIcon className="w-4 h-4" />
                </span>
                <span>
                  {editingExpenseId
                    ? isMy ? "အသုံးစရိတ် ပြင်ဆင်ရန်" : "Edit Expense"
                    : isMy ? "အသုံးစရိတ်သစ် ထည့်သွင်းရန်" : "Record Expense"}
                </span>
              </h3>
              <button
                type="button"
                onClick={() => {
                  setIsRecordExpenseOpen(false);
                  setEditingExpenseId(null);
                  setEditingExpenseCategory("Other");
                  setExpPhotos([]);
                }}
                title="Close"
                aria-label="Close"
                className="min-w-[44px] min-h-[44px] -mr-1.5 rounded-full text-text-muted hover:text-text-primary hover:bg-bg-subtle flex items-center justify-center transition-colors cursor-pointer touch-manipulation"
              >
                <XIcon className="w-5 h-5" />
              </button>
            </div>

            <div className="p-4 overflow-y-auto overscroll-y-contain space-y-4 text-xs flex-1">
              {/* Amount */}
              <div>
                <label className="block text-text-secondary font-bold mb-1.5 text-xs uppercase tracking-wider">
                  {isMy ? "ငွေပမာဏ (MMK) *" : "Expense Amount (MMK) *"}
                </label>
                <div className="relative flex items-center">
                  <input
                    autoComplete="off"
                    type="number"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    min="1"
                    placeholder="0"
                    value={expAmount}
                    onChange={(e) => setExpAmount(e.target.value)}
                    className="w-full h-12 px-3.5 pl-14 text-right rounded-xl bg-bg-subtle border border-border text-base font-black font-mono tabular-nums text-text-primary focus:outline-none focus:ring-2 focus:ring-brand/20 focus:border-brand focus:bg-bg-base transition-colors"
                    autoFocus
                  />
                  <span className="absolute left-3.5 text-xs font-bold text-text-muted font-mono pointer-events-none">MMK</span>
                </div>
              </div>

              {/* Description */}
              <div>
                <label className="block text-text-secondary font-bold mb-1.5 text-xs uppercase tracking-wider">
                  {isMy ? "ဖော်ပြချက် *" : "Description *"}
                </label>
                <input
                  autoComplete="off"
                  type="text"
                  placeholder={isMy ? "ဥပမာ - ဝန်ထမ်းနေ့လယ်စာ၊ သန့်ရှင်းရေးပစ္စည်း..." : "e.g. Lunch for staff, cleaning supplies..."}
                  value={expDescription}
                  onChange={(e) => setExpDescription(e.target.value)}
                  className="w-full h-12 px-3.5 rounded-xl bg-bg-subtle border border-border text-sm font-semibold text-text-primary focus:outline-none focus:ring-2 focus:ring-brand/20 focus:border-brand focus:bg-bg-base transition-colors"
                />
              </div>

              {/* Payment Method Pills */}
              <div>
                <label className="block text-text-secondary font-bold mb-1.5 text-xs uppercase tracking-wider">
                  {isMy ? "ပေးချေသည့် နည်းလမ်း *" : "Payment Method *"}
                </label>
                <div className="flex flex-wrap gap-2">
                  {availableMethods.map((m) => {
                    const isSelected = expMethod.toLowerCase() === m.toLowerCase();

                    return (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setExpMethod(m)}
                        className={`min-h-[40px] px-3.5 py-1.5 rounded-xl text-xs font-bold border transition-colors cursor-pointer touch-manipulation ${
                          isSelected
                            ? "bg-brand text-white border-brand shadow-2xs"
                            : "bg-bg-subtle text-text-primary border-border hover:border-brand/40"
                        }`}
                      >
                        {m}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <MobilePhotoGalleryUploader
                  photos={expPhotos}
                  onChange={setExpPhotos}
                  title={isMy ? "ပြေစာ ဓာတ်ပုံ" : "Expense Receipt Photos"}
                  lang={lang}
                  uploadFolder="costs"
                  session={session}
                />
              </div>
            </div>

            <div
              className="px-4 pt-3 bg-bg-base border-t border-border shrink-0"
              style={{ paddingBottom: "max(16px, env(safe-area-inset-bottom))" }}
            >
              <MobileButton
                variant="primary"
                size="lg"
                fullWidth
                className="min-h-[48px]"
                disabled={submittingExpense}
                onClick={handleSaveExpense}
                icon={!submittingExpense ? <CheckIcon className="w-4 h-4" /> : undefined}
              >
                {submittingExpense
                  ? (isMy ? "သိမ်းနေသည်..." : "Saving...")
                  : (editingExpenseId
                    ? (isMy ? "အသုံးစရိတ် ပြင်ဆင်မည်" : "Update Expense")
                    : (isMy ? "အသုံးစရိတ် သိမ်းမည်" : "Save Expense"))}
              </MobileButton>
            </div>
          </div>
        </div>
      )}

      {/* ================= PANEL 3: MANAGE PAYMENT METHODS ================= */}
      {isManageMethodsOpen && (
        <div
          className="fixed inset-0 bg-black/60 backdrop-blur-xs z-50 flex items-end justify-center animate-fade-in"
          onClick={() => {
            setIsManageMethodsOpen(false);
            setEditingMethodName(null);
          }}
        >
          <div
            className="w-full max-w-lg bg-bg-base rounded-t-3xl border-t border-border shadow-2xl max-h-[85vh] flex flex-col animate-slide-up"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="pt-2.5 pb-1 flex justify-center shrink-0">
              <div className="w-10 h-1 bg-border-strong/70 rounded-full" />
            </div>

            <div className="px-4 pb-3 pt-1 flex items-center justify-between border-b border-border shrink-0">
              <h3 className="text-sm font-black text-text-primary flex items-center gap-2">
                <span className="w-7 h-7 rounded-lg bg-bg-subtle text-text-secondary flex items-center justify-center">
                  <SettingsIcon className="w-4 h-4" />
                </span>
                <span>{isMy ? "ငွေပေးချေမှု နည်းလမ်းများ စီမံရန်" : "Manage Payment Methods"}</span>
              </h3>
              <button
                type="button"
                onClick={() => {
                  setIsManageMethodsOpen(false);
                  setEditingMethodName(null);
                }}
                title="Close"
                aria-label="Close"
                className="min-w-[44px] min-h-[44px] -mr-1.5 rounded-full text-text-muted hover:text-text-primary hover:bg-bg-subtle flex items-center justify-center transition-colors cursor-pointer touch-manipulation"
              >
                <XIcon className="w-5 h-5" />
              </button>
            </div>

            <div className="p-4 overflow-y-auto overscroll-y-contain space-y-4 flex-1">
              {/* Add New Method Single Line */}
              <form autoComplete="off" onSubmit={handleAddPaymentMethod} className="space-y-1.5">
                <label className="block text-text-secondary font-bold text-xs uppercase tracking-wider">
                  {isMy ? "နည်းလမ်းအသစ် ထည့်သွင်းရန်" : "Add New Method"}
                </label>
                <div className="flex items-center gap-2">
                  <input
                    autoComplete="off"
                    type="text"
                    placeholder={isMy ? "ဥပမာ - KBZPay, WavePay..." : "e.g. AYA Pay, CB Pay..."}
                    value={newPaymentName}
                    onChange={(e) => setNewPaymentName(e.target.value)}
                    className="flex-1 h-11 px-3.5 rounded-xl bg-bg-subtle border border-border text-sm font-semibold text-text-primary focus:outline-none focus:ring-2 focus:ring-brand/20 focus:border-brand focus:bg-bg-base transition-colors"
                  />
                  <MobileButton
                    variant="primary"
                    size="md"
                    type="submit"
                    className="h-11 px-4"
                    disabled={!newPaymentName.trim() || isAddingPayment}
                  >
                    {isAddingPayment ? "..." : "+ Add"}
                  </MobileButton>
                </div>
              </form>

              {/* Methods List */}
              <div className="space-y-2 pt-3 border-t border-border">
                <label className="block text-text-secondary font-bold text-xs uppercase tracking-wider">
                  {isMy ? "လက်ရှိ နည်းလမ်းများ" : "Active Methods"}
                </label>
                <div className="space-y-2">
                  {availableMethods.map((m) => {
                    const isCash = m.toLowerCase().trim() === "cash";
                    const isRenaming = editingMethodName === m;

                    if (isRenaming) {
                      return (
                        <div
                          key={m}
                          className="flex items-center gap-2 p-2 rounded-xl bg-bg-subtle border border-brand/50 text-xs"
                        >
                          <input
                            autoComplete="off"
                            type="text"
                            value={editMethodInputValue}
                            onChange={(e) => setEditMethodInputValue(e.target.value)}
                            className="flex-1 h-10 px-2.5 rounded-lg bg-bg-base border border-border text-sm text-text-primary font-bold focus:outline-none focus:border-brand"
                            autoFocus
                          />
                          <button
                            type="button"
                            disabled={isUpdatingPayment}
                            onClick={() => handleSaveRenameMethod(m)}
                            className="px-3 h-10 rounded-lg bg-brand text-white font-bold text-xs shrink-0 cursor-pointer touch-manipulation"
                          >
                            {isUpdatingPayment ? "..." : isMy ? "သိမ်း" : "Save"}
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingMethodName(null)}
                            className="px-2.5 h-10 rounded-lg bg-bg-base text-text-muted hover:text-text-primary font-bold text-xs shrink-0 cursor-pointer touch-manipulation"
                          >
                            {isMy ? "ပယ်ဖျက်မည်" : "Cancel"}
                          </button>
                        </div>
                      );
                    }

                    return (
                      <div
                        key={m}
                        className="flex items-center justify-between p-2.5 pl-3 rounded-xl bg-bg-subtle border border-border text-xs"
                      >
                        <div className="flex items-center gap-2">
                          <span className="font-bold text-sm text-text-primary">{m}</span>
                          {isCash && (
                            <span className="text-[11px] px-2 py-0.5 rounded-md bg-bg-base border border-border text-text-muted font-semibold">
                              {isMy ? "မူလ" : "Default"}
                            </span>
                          )}
                        </div>
                        {!isCash && (
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={(e) => handleStartRenameMethod(m, e)}
                              className="min-w-[40px] min-h-[40px] rounded-xl text-text-muted hover:text-brand hover:bg-bg-base flex items-center justify-center transition-colors cursor-pointer touch-manipulation"
                              title={isMy ? "ပြင်ဆင်" : "Rename"}
                            >
                              <PencilIcon className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              disabled={deletingMethodName === m}
                              onClick={(e) => handleDeletePaymentMethod(m, e)}
                              className="min-w-[40px] min-h-[40px] rounded-xl text-rose-500 hover:text-rose-700 hover:bg-rose-500/10 disabled:opacity-40 flex items-center justify-center transition-colors cursor-pointer touch-manipulation"
                              title={isMy ? "ဖျက်မည်" : "Delete"}
                            >
                              <TrashIcon className="w-4 h-4" />
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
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
                onClick={() => {
                  setIsManageMethodsOpen(false);
                  setEditingMethodName(null);
                }}
              >
                {isMy ? "ပြီးပါပြီ" : "Done"}
              </MobileButton>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
