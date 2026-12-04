import React, { useState, useEffect, useCallback, useMemo } from "react";
import type { Session } from "@renderer/lib/auth";
import {
  extractGroceryErrorMessage,
  getGroceryApiBaseUrl,
  getGroceryAuthHeaders,
  invalidateGroceryOfflineCaches,
} from "../groceryApi";
import { useToast } from "@renderer/lib/useToast";
import { MobileButton } from "./MobileButton";
import {
  CreditCardIcon,
  TagIcon,
  TruckIcon,
  PencilIcon,
  TrashIcon,
  CheckIcon,
  XIcon,
} from "./mobileIcons";

interface GroceryMobileManageOtherProps {
  session: Session | null;
  branchId: string;
  categories: any[];
  suppliers: any[];
  paymentMethods: any[];
  products?: any[];
  lang: "en" | "my";
  onRefreshData?: (scope?: "all" | "meta" | "sales" | "purchases" | "inventory" | "money") => void | Promise<void>;
  onBack: () => void;
}

type ManageSubTab = "paymentMethods" | "categories" | "suppliers" | "archived";

export function GroceryMobileManageOther({
  session,
  branchId,
  categories = [],
  suppliers = [],
  paymentMethods = [],
  products = [],
  lang,
  onRefreshData,
}: GroceryMobileManageOtherProps): React.JSX.Element {
  const showToast = useToast();
  const apiBaseUrl = getGroceryApiBaseUrl();
  const isMy = lang === "my";

  const [activeSubTab, setActiveSubTab] = useState<ManageSubTab>("paymentMethods");

  // Payment Methods State
  const [newPaymentName, setNewPaymentName] = useState("");
  const [isSubmittingPayment, setIsSubmittingPayment] = useState(false);
  const [editingPaymentId, setEditingPaymentId] = useState<string | number | null>(null);
  const [editPaymentName, setEditPaymentName] = useState("");

  // Categories State
  const [newCategoryName, setNewCategoryName] = useState("");
  const [isSubmittingCategory, setIsSubmittingCategory] = useState(false);
  const [editingCategoryId, setEditingCategoryId] = useState<number | null>(null);
  const [editCategoryName, setEditCategoryName] = useState("");

  // Suppliers State
  const [newSupplierName, setNewSupplierName] = useState("");
  const [isSubmittingSupplier, setIsSubmittingSupplier] = useState(false);
  const [editingSupplierId, setEditingSupplierId] = useState<number | null>(null);
  const [editSupplierName, setEditSupplierName] = useState("");

  // Archived Products State
  const [archivedProducts, setArchivedProducts] = useState<any[]>([]);
  const [loadingArchived, setLoadingArchived] = useState(false);
  const [restoringId, setRestoringId] = useState<number | null>(null);

  const getHeaders = useCallback(() => getGroceryAuthHeaders(session, true), [session]);

  const productCountByCategory = useMemo(() => {
    const countsById = new Map<number, number>();
    const countsByName = new Map<string, number>();
    for (const p of products) {
      if (p.category_id !== undefined && p.category_id !== null) {
        const cid = Number(p.category_id);
        countsById.set(cid, (countsById.get(cid) ?? 0) + 1);
      } else if (p.category_name) {
        const key = String(p.category_name).trim().toLowerCase();
        countsByName.set(key, (countsByName.get(key) ?? 0) + 1);
      }
    }
    return { countsById, countsByName };
  }, [products]);

  // ==============================================================
  // 1. PAYMENT METHODS HANDLERS
  // ==============================================================
  const [isMutating, setIsMutating] = useState(false);

  const handleAddPaymentMethod = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newPaymentName.trim();
    if (!clean || isSubmittingPayment || isMutating) return;

    setIsSubmittingPayment(true);
    try {
      const res = await fetch(`${apiBaseUrl}/api/grocery/payment-methods`, {
        method: "POST",
        headers: getHeaders(),
        body: JSON.stringify({ name: clean }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(extractGroceryErrorMessage(err, "Failed to add payment method"));
      }
      invalidateGroceryOfflineCaches();
      setNewPaymentName("");
      showToast("success", isMy ? "ငွေပေးချေမှု နည်းလမ်းအသစ် ထည့်သွင်းပြီးပါပြီ" : "Payment method added ✓");
      await onRefreshData?.("meta");
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : "Error adding payment method");
    } finally {
      setIsSubmittingPayment(false);
    }
  };

  const handleUpdatePaymentMethod = async (targetId: string | number) => {
    const clean = editPaymentName.trim();
    if (!clean || isMutating) return;

    setIsMutating(true);
    try {
      const res = await fetch(`${apiBaseUrl}/api/grocery/payment-methods/${encodeURIComponent(String(targetId))}`, {
        method: "PUT",
        headers: getHeaders(),
        body: JSON.stringify({ name: clean }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(extractGroceryErrorMessage(err, "Failed to update payment method"));
      }
      invalidateGroceryOfflineCaches();
      setEditingPaymentId(null);
      showToast("success", isMy ? "ပြင်ဆင်မှု သိမ်းဆည်းပြီးပါပြီ" : "Payment method updated ✓");
      await onRefreshData?.("meta");
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : "Error updating payment method");
    } finally {
      setIsMutating(false);
    }
  };

  const handleDeletePaymentMethod = async (targetId: string | number, name: string) => {
    if (isMutating) return;
    if (!window.confirm(isMy ? `"${name}" ကို ဖျက်ရန် သေချာပါသလား?` : `Delete "${name}" payment method?`)) return;

    setIsMutating(true);
    try {
      const res = await fetch(`${apiBaseUrl}/api/grocery/payment-methods/${encodeURIComponent(String(targetId))}`, {
        method: "DELETE",
        headers: getHeaders(),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        if (err.detail?.code === "PAYMENT_METHOD_IN_USE") {
          throw new Error(
            isMy
              ? `"${name}" ကို မှတ်တမ်း (${err.detail.bound_count}) ခုတွင် အသုံးပြုထားသောကြောင့် ဖျက်၍မရပါ`
              : `Cannot delete "${name}": used in ${err.detail.bound_count} record(s)`
          );
        }
        throw new Error(extractGroceryErrorMessage(err, "Failed to delete payment method"));
      }
      invalidateGroceryOfflineCaches();
      showToast("success", isMy ? "ဖျက်ပြီးပါပြီ" : "Payment method deleted ✓");
      await onRefreshData?.("meta");
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : "Error deleting payment method");
    } finally {
      setIsMutating(false);
    }
  };

  // ==============================================================
  // 2. CATEGORIES HANDLERS
  // ==============================================================
  const handleAddCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newCategoryName.trim();
    if (!clean || isSubmittingCategory || isMutating) return;

    setIsSubmittingCategory(true);
    try {
      const res = await fetch(`${apiBaseUrl}/api/grocery/categories`, {
        method: "POST",
        headers: getHeaders(),
        body: JSON.stringify({ name: clean }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(extractGroceryErrorMessage(err, "Failed to add category"));
      }
      invalidateGroceryOfflineCaches();
      setNewCategoryName("");
      showToast("success", isMy ? "အမျိုးအစားအသစ် ထည့်သွင်းပြီးပါပြီ" : "Category added ✓");
      await onRefreshData?.("meta");
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : "Error adding category");
    } finally {
      setIsSubmittingCategory(false);
    }
  };

  const handleUpdateCategory = async (id: number) => {
    const clean = editCategoryName.trim();
    if (!clean || isMutating) return;

    setIsMutating(true);
    try {
      const res = await fetch(`${apiBaseUrl}/api/grocery/categories/${id}`, {
        method: "PUT",
        headers: getHeaders(),
        body: JSON.stringify({ name: clean }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(extractGroceryErrorMessage(err, "Failed to update category"));
      }
      invalidateGroceryOfflineCaches();
      setEditingCategoryId(null);
      showToast("success", isMy ? "ပြင်ဆင်မှု သိမ်းဆည်းပြီးပါပြီ" : "Category updated ✓");
      await onRefreshData?.("meta");
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : "Error updating category");
    } finally {
      setIsMutating(false);
    }
  };

  const handleDeleteCategory = async (id: number, name: string) => {
    if (isMutating) return;
    if (!window.confirm(isMy ? `"${name}" အမျိုးအစားကို ဖျက်ရန် သေချာပါသလား?` : `Delete "${name}" category?`)) return;

    setIsMutating(true);
    try {
      const res = await fetch(`${apiBaseUrl}/api/grocery/categories/${id}`, {
        method: "DELETE",
        headers: getHeaders(),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        if (err.detail?.code === "CATEGORY_IN_USE") {
          throw new Error(
            isMy
              ? `"${name}" အမျိုးအစားတွင် ကုန်ပစ္စည်း (${err.detail.bound_count}) မျိုး ချိတ်ဆက်ထားသောကြောင့် ဖျက်၍မရပါ`
              : `Cannot delete "${name}": ${err.detail.bound_count} product(s) are assigned to it`
          );
        }
        throw new Error(extractGroceryErrorMessage(err, "Failed to delete category"));
      }
      invalidateGroceryOfflineCaches();
      showToast("success", isMy ? "ဖျက်ပြီးပါပြီ" : "Category deleted ✓");
      await onRefreshData?.("meta");
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : "Error deleting category");
    } finally {
      setIsMutating(false);
    }
  };

  // ==============================================================
  // 3. SUPPLIERS HANDLERS
  // ==============================================================
  const handleAddSupplier = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newSupplierName.trim();
    if (!clean || isSubmittingSupplier || isMutating) return;

    setIsSubmittingSupplier(true);
    try {
      const res = await fetch(`${apiBaseUrl}/api/grocery/suppliers`, {
        method: "POST",
        headers: getHeaders(),
        body: JSON.stringify({ name: clean }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(extractGroceryErrorMessage(err, "Failed to add supplier"));
      }
      invalidateGroceryOfflineCaches();
      setNewSupplierName("");
      showToast("success", isMy ? "ပေးသွင်းသူအသစ် ထည့်သွင်းပြီးပါပြီ" : "Supplier added ✓");
      await onRefreshData?.("meta");
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : "Error adding supplier");
    } finally {
      setIsSubmittingSupplier(false);
    }
  };

  const handleUpdateSupplier = async (id: number) => {
    const clean = editSupplierName.trim();
    if (!clean || isMutating) return;

    setIsMutating(true);
    try {
      const res = await fetch(`${apiBaseUrl}/api/grocery/suppliers/${id}`, {
        method: "PUT",
        headers: getHeaders(),
        body: JSON.stringify({ name: clean }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(extractGroceryErrorMessage(err, "Failed to update supplier"));
      }
      invalidateGroceryOfflineCaches();
      setEditingSupplierId(null);
      showToast("success", isMy ? "ပြင်ဆင်မှု သိမ်းဆည်းပြီးပါပြီ" : "Supplier updated ✓");
      await onRefreshData?.("meta");
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : "Error updating supplier");
    } finally {
      setIsMutating(false);
    }
  };

  const handleDeleteSupplier = async (id: number, name: string) => {
    if (isMutating) return;
    if (!window.confirm(isMy ? `"${name}" ကို ဖျက်ရန် သေချာပါသလား?` : `Delete "${name}" supplier?`)) return;

    setIsMutating(true);
    try {
      const res = await fetch(`${apiBaseUrl}/api/grocery/suppliers/${id}`, {
        method: "DELETE",
        headers: getHeaders(),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        if (err.detail?.code === "SUPPLIER_IN_USE") {
          throw new Error(
            isMy
              ? `"${name}" တွင် အဝယ်မှတ်တမ်း (${err.detail.bound_count}) ခု ရှိနေသောကြောင့် ဖျက်၍မရပါ`
              : `Cannot delete "${name}": ${err.detail.bound_count} purchase record(s) reference it`
          );
        }
        throw new Error(extractGroceryErrorMessage(err, "Failed to delete supplier"));
      }
      invalidateGroceryOfflineCaches();
      showToast("success", isMy ? "ဖျက်ပြီးပါပြီ" : "Supplier deleted ✓");
      await onRefreshData?.("meta");
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : "Error deleting supplier");
    } finally {
      setIsMutating(false);
    }
  };

  // ==============================================================
  // 4. ARCHIVED PRODUCTS HANDLERS
  // ==============================================================
  const fetchArchivedProducts = useCallback(async (signal?: AbortSignal) => {
    setLoadingArchived(true);
    try {
      const res = await fetch(`${apiBaseUrl}/api/grocery/products/archived?branch_id=${encodeURIComponent(branchId)}`, {
        headers: session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {},
        signal,
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(extractGroceryErrorMessage(err, "Failed to load archived products"));
      }
      const data = await res.json();
      setArchivedProducts(Array.isArray(data) ? data : []);
    } catch (err: unknown) {
      if ((err as { name?: string })?.name === "AbortError") return;
      showToast("error", isMy ? "ဖျက်ထားသောစာရင်း ရယူ၍မရပါ" : "Failed to load archived products");
    } finally {
      if (!signal?.aborted) {
        setLoadingArchived(false);
      }
    }
  }, [apiBaseUrl, branchId, isMy, session?.access_token, showToast]);

  useEffect(() => {
    if (activeSubTab !== "archived") return;
    const controller = new AbortController();
    fetchArchivedProducts(controller.signal);
    return () => controller.abort();
  }, [activeSubTab, fetchArchivedProducts]);

  const handleRestoreProduct = async (prodId: number, prodName: string) => {
    if (restoringId !== null) return;
    setRestoringId(prodId);
    try {
      const res = await fetch(`${apiBaseUrl}/api/grocery/products/${prodId}/restore`, {
        method: "POST",
        headers: session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {},
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(extractGroceryErrorMessage(err, "Failed to restore product"));
      }
      invalidateGroceryOfflineCaches();
      showToast("success", isMy ? `"${prodName}" ပြန်လည်ထည့်သွင်းပြီးပါပြီ ✓` : `"${prodName}" restored ✓`);
      setArchivedProducts((prev) => prev.filter((p) => p.id !== prodId));
      await onRefreshData?.("inventory");
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : "Error restoring product");
    } finally {
      setRestoringId(null);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto overscroll-y-contain space-y-2.5 max-w-lg mx-auto pb-28">
      {/* Full-Bleed Underline Sub-Tab Bar */}
      <div className="sticky top-0 z-20 bg-bg-base border-b border-border grid grid-cols-4 px-1 shadow-2xs">
        <button
          type="button"
          onClick={() => setActiveSubTab("paymentMethods")}
          className={`min-h-[44px] flex items-center justify-center gap-1 py-2 px-1 text-xs font-bold transition-colors border-b-2 min-w-0 cursor-pointer touch-manipulation ${
            activeSubTab === "paymentMethods"
              ? "border-brand text-brand"
              : "border-transparent text-text-muted hover:text-text-primary"
          }`}
        >
          <CreditCardIcon className="w-3.5 h-3.5 shrink-0" />
          <span className="truncate leading-normal py-0.5">{isMy ? "ငွေပေးချေမှု" : "Payment"}</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveSubTab("categories")}
          className={`min-h-[44px] flex items-center justify-center gap-1 py-2 px-1 text-xs font-bold transition-colors border-b-2 min-w-0 cursor-pointer touch-manipulation ${
            activeSubTab === "categories"
              ? "border-brand text-brand"
              : "border-transparent text-text-muted hover:text-text-primary"
          }`}
        >
          <TagIcon className="w-3.5 h-3.5 shrink-0" />
          <span className="truncate leading-normal py-0.5">{isMy ? "အမျိုးအစား" : "Category"}</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveSubTab("suppliers")}
          className={`min-h-[44px] flex items-center justify-center gap-1 py-2 px-1 text-xs font-bold transition-colors border-b-2 min-w-0 cursor-pointer touch-manipulation ${
            activeSubTab === "suppliers"
              ? "border-brand text-brand"
              : "border-transparent text-text-muted hover:text-text-primary"
          }`}
        >
          <TruckIcon className="w-3.5 h-3.5 shrink-0" />
          <span className="truncate leading-normal py-0.5">{isMy ? "ပေးသွင်းသူ" : "Supplier"}</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveSubTab("archived")}
          className={`min-h-[44px] flex items-center justify-center gap-1 py-2 px-1 text-xs font-bold transition-colors border-b-2 min-w-0 cursor-pointer touch-manipulation ${
            activeSubTab === "archived"
              ? "border-brand text-brand"
              : "border-transparent text-text-muted hover:text-text-primary"
          }`}
        >
          <TrashIcon className="w-3.5 h-3.5 shrink-0" />
          <span className="truncate leading-normal py-0.5">{isMy ? "ဖျက်ထားသော" : "Archived"}</span>
        </button>
      </div>

      {/* ============================================================== */}
      {/* 1. PAYMENT METHODS TAB */}
      {/* ============================================================== */}
      {activeSubTab === "paymentMethods" && (
        <div className="space-y-2.5 animate-fade-in">
          {/* Add Payment Method Input Section */}
          <form
            autoComplete="off"
            onSubmit={handleAddPaymentMethod}
            className="bg-bg-base border-y border-border/70 px-4 py-4 space-y-3"
          >
            <div className="text-sm font-bold text-text-primary">
              {isMy ? "ငွေပေးချေမှု နည်းလမ်းအသစ် ထည့်ရန်" : "Add Payment Method"}
            </div>
            <div className="flex flex-wrap sm:flex-nowrap gap-2.5">
              <input
                autoComplete="off"
                type="text"
                placeholder={isMy ? "ဥပမာ - KBZPay, WavePay..." : "e.g. KBZPay, AYA Pay..."}
                value={newPaymentName}
                onChange={(e) => setNewPaymentName(e.target.value)}
                className="flex-1 min-w-[180px] h-12 bg-bg-subtle border border-border rounded-xl px-3.5 text-sm font-semibold text-text-primary focus:outline-none focus:ring-2 focus:ring-brand/20 focus:border-brand focus:bg-bg-base transition-colors"
              />
              <MobileButton
                type="submit"
                variant="primary"
                size="lg"
                className="h-12 px-5 shrink-0"
                disabled={isSubmittingPayment || !newPaymentName.trim()}
              >
                {isMy ? "ထည့်မည်" : "Add"}
              </MobileButton>
            </div>
          </form>

          {/* List */}
          <div className="bg-bg-base border-y border-border/70 divide-y divide-border/70 overflow-hidden">
            {paymentMethods.map((pm: any, idx: number) => {
              const name = typeof pm === "string" ? pm : pm.name || pm.code;
              const id = typeof pm === "object" && pm !== null ? pm.id || pm.name : name;
              const isCash = name.toLowerCase().trim() === "cash";
              const isEditing = editingPaymentId === id;

              return (
                <div key={id || idx} className="p-3.5 px-4 flex items-center justify-between gap-3">
                  {isEditing ? (
                    <div className="flex items-center gap-2 flex-1 min-w-0">
                      <input
                        autoComplete="off"
                        type="text"
                        value={editPaymentName}
                        onChange={(e) => setEditPaymentName(e.target.value)}
                        className="flex-1 min-w-0 h-11 bg-bg-subtle border border-border rounded-xl px-3 text-sm font-semibold text-text-primary focus:outline-none focus:ring-2 focus:ring-brand/20 focus:border-brand"
                        autoFocus
                      />
                      <button
                        type="button"
                        aria-label="Save"
                        onClick={() => handleUpdatePaymentMethod(id)}
                        className="min-w-[44px] min-h-[44px] rounded-xl bg-emerald-500 text-white hover:bg-emerald-600 active:scale-95 transition-transform shrink-0 flex items-center justify-center cursor-pointer touch-manipulation"
                      >
                        <CheckIcon className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        aria-label="Cancel"
                        onClick={() => setEditingPaymentId(null)}
                        className="min-w-[44px] min-h-[44px] rounded-xl bg-bg-subtle text-text-muted hover:text-text-primary active:scale-95 transition-transform shrink-0 flex items-center justify-center cursor-pointer touch-manipulation"
                      >
                        <XIcon className="w-4 h-4" />
                      </button>
                    </div>
                  ) : (
                    <>
                      <div className="flex items-center gap-3 min-w-0 flex-1">
                        <div className="w-10 h-10 rounded-xl bg-brand/10 text-brand flex items-center justify-center shrink-0">
                          <CreditCardIcon className="w-5 h-5" />
                        </div>
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="text-sm font-bold text-text-primary break-words">{name}</div>
                          <div className="text-xs text-text-muted">
                            {isCash ? (isMy ? "မူလစနစ်သတ်မှတ်ချက်" : "System Default") : (isMy ? "စိတ်ကြိုက်" : "Custom Method")}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        {isCash ? (
                          <span className="text-xs font-bold px-2.5 py-1 rounded-lg bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/20">
                            {isMy ? "မူလ" : "Default"}
                          </span>
                        ) : (
                          <>
                            <button
                              type="button"
                              aria-label={`Edit ${name}`}
                              onClick={() => {
                                setEditingPaymentId(id);
                                setEditPaymentName(name);
                              }}
                              className="min-w-[44px] min-h-[44px] rounded-xl text-text-muted hover:text-brand hover:bg-bg-subtle active:scale-95 transition-colors flex items-center justify-center cursor-pointer touch-manipulation"
                              title="Edit"
                            >
                              <PencilIcon className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              aria-label={`Delete ${name}`}
                              onClick={() => handleDeletePaymentMethod(id, name)}
                              className="min-w-[44px] min-h-[44px] rounded-xl text-text-muted hover:text-rose-600 hover:bg-rose-500/10 active:scale-95 transition-colors flex items-center justify-center cursor-pointer touch-manipulation"
                              title="Delete"
                            >
                              <TrashIcon className="w-4 h-4" />
                            </button>
                          </>
                        )}
                      </div>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ============================================================== */}
      {/* 2. CATEGORIES TAB */}
      {/* ============================================================== */}
      {activeSubTab === "categories" && (
        <div className="space-y-2.5 animate-fade-in">
          {/* Add Category Section */}
          <form
            autoComplete="off"
            onSubmit={handleAddCategory}
            className="bg-bg-base border-y border-border/70 px-4 py-4 space-y-3"
          >
            <div className="text-sm font-bold text-text-primary">
              {isMy ? "အမျိုးအစားအသစ် ထည့်ရန်" : "Add Product Category"}
            </div>
            <div className="flex flex-wrap sm:flex-nowrap gap-2.5">
              <input
                autoComplete="off"
                type="text"
                placeholder={isMy ? "ဥပမာ - အအေးနှင့်အဖျော်ယမကာ..." : "e.g. Beverages, Snacks..."}
                value={newCategoryName}
                onChange={(e) => setNewCategoryName(e.target.value)}
                className="flex-1 min-w-[180px] h-12 bg-bg-subtle border border-border rounded-xl px-3.5 text-sm font-semibold text-text-primary focus:outline-none focus:ring-2 focus:ring-brand/20 focus:border-brand focus:bg-bg-base transition-colors"
              />
              <MobileButton
                type="submit"
                variant="primary"
                size="lg"
                className="h-12 px-5 shrink-0"
                disabled={isSubmittingCategory || !newCategoryName.trim()}
              >
                {isMy ? "ထည့်မည်" : "Add"}
              </MobileButton>
            </div>
          </form>

          {/* Categories List */}
          <div className="bg-bg-base border-y border-border/70 divide-y divide-border/70 overflow-hidden">
            {categories.length === 0 ? (
              <div className="p-8 text-center text-sm text-text-muted">
                {isMy ? "အမျိုးအစား မရှိသေးပါ" : "No categories found"}
              </div>
            ) : (
              categories.map((cat: any) => {
                const isEditing = editingCategoryId === cat.id;
                const prodCount =
                  productCountByCategory.countsById.get(Number(cat.id)) ??
                  productCountByCategory.countsByName.get(String(cat.name || "").trim().toLowerCase()) ??
                  0;

                return (
                  <div key={cat.id} className="p-3.5 px-4 flex items-center justify-between gap-3">
                    {isEditing ? (
                      <div className="flex items-center gap-2 flex-1 min-w-0">
                        <input
                          autoComplete="off"
                          type="text"
                          value={editCategoryName}
                          onChange={(e) => setEditCategoryName(e.target.value)}
                          className="flex-1 min-w-0 h-11 bg-bg-subtle border border-border rounded-xl px-3 text-sm font-semibold text-text-primary focus:outline-none focus:ring-2 focus:ring-brand/20 focus:border-brand"
                          autoFocus
                        />
                        <button
                          type="button"
                          aria-label="Save"
                          onClick={() => handleUpdateCategory(cat.id)}
                          className="min-w-[44px] min-h-[44px] rounded-xl bg-emerald-500 text-white hover:bg-emerald-600 active:scale-95 transition-transform shrink-0 flex items-center justify-center cursor-pointer touch-manipulation"
                        >
                          <CheckIcon className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          aria-label="Cancel"
                          onClick={() => setEditingCategoryId(null)}
                          className="min-w-[44px] min-h-[44px] rounded-xl bg-bg-subtle text-text-muted hover:text-text-primary active:scale-95 transition-transform shrink-0 flex items-center justify-center cursor-pointer touch-manipulation"
                        >
                          <XIcon className="w-4 h-4" />
                        </button>
                      </div>
                    ) : (
                      <>
                        <div className="flex items-center gap-3 min-w-0 flex-1">
                          <div className="w-10 h-10 rounded-xl bg-sky-500/10 text-sky-600 dark:text-sky-400 flex items-center justify-center shrink-0">
                            <TagIcon className="w-5 h-5" />
                          </div>
                          <div className="min-w-0 flex-1 space-y-0.5">
                            <div className="text-sm font-bold text-text-primary break-words">{cat.name}</div>
                            <div className="text-xs text-text-muted font-mono tabular-nums">
                              {prodCount} {isMy ? "မျိုး" : "products"}
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            aria-label={`Edit ${cat.name}`}
                            onClick={() => {
                              setEditingCategoryId(cat.id);
                              setEditCategoryName(cat.name);
                            }}
                            className="min-w-[44px] min-h-[44px] rounded-xl text-text-muted hover:text-brand hover:bg-bg-subtle active:scale-95 transition-colors flex items-center justify-center cursor-pointer touch-manipulation"
                            title="Edit"
                          >
                            <PencilIcon className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            aria-label={`Delete ${cat.name}`}
                            onClick={() => handleDeleteCategory(cat.id, cat.name)}
                            className="min-w-[44px] min-h-[44px] rounded-xl text-text-muted hover:text-rose-600 hover:bg-rose-500/10 active:scale-95 transition-colors flex items-center justify-center cursor-pointer touch-manipulation"
                            title="Delete"
                          >
                            <TrashIcon className="w-4 h-4" />
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* ============================================================== */}
      {/* 3. SUPPLIERS TAB */}
      {/* ============================================================== */}
      {activeSubTab === "suppliers" && (
        <div className="space-y-2.5 animate-fade-in">
          {/* Add Supplier Section */}
          <form
            autoComplete="off"
            onSubmit={handleAddSupplier}
            className="bg-bg-base border-y border-border/70 px-4 py-4 space-y-3"
          >
            <div className="text-sm font-bold text-text-primary">
              {isMy ? "ပေးသွင်းသူအသစ် ထည့်ရန်" : "Add Supplier"}
            </div>
            <div className="flex flex-wrap sm:flex-nowrap gap-2.5">
              <input
                autoComplete="off"
                type="text"
                placeholder={isMy ? "ဥပမာ - မန္တလေးရွှေပန်းကုန်သည်..." : "e.g. Win Win Trading, Direct Supplier..."}
                value={newSupplierName}
                onChange={(e) => setNewSupplierName(e.target.value)}
                className="flex-1 min-w-[180px] h-12 bg-bg-subtle border border-border rounded-xl px-3.5 text-sm font-semibold text-text-primary focus:outline-none focus:ring-2 focus:ring-brand/20 focus:border-brand focus:bg-bg-base transition-colors"
              />
              <MobileButton
                type="submit"
                variant="primary"
                size="lg"
                className="h-12 px-5 shrink-0"
                disabled={isSubmittingSupplier || !newSupplierName.trim()}
              >
                {isMy ? "ထည့်မည်" : "Add"}
              </MobileButton>
            </div>
          </form>

          {/* Suppliers List */}
          <div className="bg-bg-base border-y border-border/70 divide-y divide-border/70 overflow-hidden">
            {suppliers.length === 0 ? (
              <div className="p-8 text-center text-sm text-text-muted">
                {isMy ? "ပေးသွင်းသူ မရှိသေးပါ" : "No suppliers found"}
              </div>
            ) : (
              suppliers.map((supp: any) => {
                const isEditing = editingSupplierId === supp.id;

                return (
                  <div key={supp.id} className="p-3.5 px-4 flex items-center justify-between gap-3">
                    {isEditing ? (
                      <div className="flex items-center gap-2 flex-1 min-w-0">
                        <input
                          autoComplete="off"
                          type="text"
                          value={editSupplierName}
                          onChange={(e) => setEditSupplierName(e.target.value)}
                          className="flex-1 min-w-0 h-11 bg-bg-subtle border border-border rounded-xl px-3 text-sm font-semibold text-text-primary focus:outline-none focus:ring-2 focus:ring-brand/20 focus:border-brand"
                          autoFocus
                        />
                        <button
                          type="button"
                          aria-label="Save"
                          onClick={() => handleUpdateSupplier(supp.id)}
                          className="min-w-[44px] min-h-[44px] rounded-xl bg-emerald-500 text-white hover:bg-emerald-600 active:scale-95 transition-transform shrink-0 flex items-center justify-center cursor-pointer touch-manipulation"
                        >
                          <CheckIcon className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          aria-label="Cancel"
                          onClick={() => setEditingSupplierId(null)}
                          className="min-w-[44px] min-h-[44px] rounded-xl bg-bg-subtle text-text-muted hover:text-text-primary active:scale-95 transition-transform shrink-0 flex items-center justify-center cursor-pointer touch-manipulation"
                        >
                          <XIcon className="w-4 h-4" />
                        </button>
                      </div>
                    ) : (
                      <>
                        <div className="flex items-center gap-3 min-w-0 flex-1">
                          <div className="w-10 h-10 rounded-xl bg-amber-500/10 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
                            <TruckIcon className="w-5 h-5" />
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="text-sm font-bold text-text-primary break-words">{supp.name}</div>
                          </div>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            aria-label={`Edit ${supp.name}`}
                            onClick={() => {
                              setEditingSupplierId(supp.id);
                              setEditSupplierName(supp.name);
                            }}
                            className="min-w-[44px] min-h-[44px] rounded-xl text-text-muted hover:text-brand hover:bg-bg-subtle active:scale-95 transition-colors flex items-center justify-center cursor-pointer touch-manipulation"
                            title="Edit"
                          >
                            <PencilIcon className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            aria-label={`Delete ${supp.name}`}
                            onClick={() => handleDeleteSupplier(supp.id, supp.name)}
                            className="min-w-[44px] min-h-[44px] rounded-xl text-text-muted hover:text-rose-600 hover:bg-rose-500/10 active:scale-95 transition-colors flex items-center justify-center cursor-pointer touch-manipulation"
                            title="Delete"
                          >
                            <TrashIcon className="w-4 h-4" />
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* ============================================================== */}
      {/* 4. ARCHIVED PRODUCTS TAB */}
      {/* ============================================================== */}
      {activeSubTab === "archived" && (
        <div className="space-y-2.5 animate-fade-in">
          <div className="bg-bg-base border-y border-border/70 px-4 py-3.5 space-y-1">
            <div className="text-sm font-bold text-text-primary">
              {isMy ? "ဖျက်ထားသော ကုန်ပစ္စည်းများ" : "Archived / Deleted Products"}
            </div>
            <p className="text-xs text-text-muted">
              {isMy
                ? "မတော်တဆ ဖျက်မိပါက ဤနေရာမှ ပြန်လည်ထည့်သွင်းနိုင်ပါသည်"
                : "Restore any deleted product back to your active inventory"}
            </p>
          </div>

          <div className="bg-bg-base border-y border-border/70 divide-y divide-border/70 overflow-hidden">
            {loadingArchived ? (
              <div className="p-8 text-center text-sm text-text-muted">
                {isMy ? "ရယူနေပါသည်..." : "Loading archived products..."}
              </div>
            ) : archivedProducts.length === 0 ? (
              <div className="p-8 text-center text-sm text-text-muted">
                {isMy ? "ဖျက်ထားသော ကုန်ပစ္စည်း မရှိပါ" : "No archived products"}
              </div>
            ) : (
              archivedProducts.map((item) => (
                <div key={item.id} className="p-3.5 px-4 flex items-center justify-between gap-3">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="text-sm font-bold text-text-primary break-words">
                      {item.name}
                    </div>
                    <div className="text-xs text-text-muted font-mono tabular-nums">
                      {item.sku_code || "No SKU"} · {item.boxes_in_stock} {isMy ? "ဖာ" : "Boxes"} · {item.pieces_in_stock} {isMy ? "ခု" : "Pcs"}
                    </div>
                  </div>
                  <MobileButton
                    variant="primary"
                    size="sm"
                    className="min-h-[40px] px-3.5 shrink-0"
                    disabled={restoringId === item.id}
                    onClick={() => handleRestoreProduct(item.id, item.name)}
                  >
                    {restoringId === item.id
                      ? (isMy ? "ပြန်ထည့်နေ..." : "Restoring...")
                      : (isMy ? "ပြန်ထည့်မည်" : "Restore")}
                  </MobileButton>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
