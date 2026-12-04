import React, { useState, useEffect, useCallback, useMemo } from "react";
import type { Session } from "@renderer/lib/auth";
import {
  extractGroceryErrorMessage,
  getGroceryApiBaseUrl,
  getGroceryAuthHeaders,
  groceryFetchJson,
  invalidateGroceryOfflineCaches,
} from "./groceryApi";
import { useToast } from "@renderer/lib/useToast";
import { Button } from "@renderer/components/ui/Button";
import { Input } from "@renderer/components/ui/Input";
import { TableContainer, Thead, Tbody, Tr, Th, Td } from "@renderer/components/ui/Table";
import { resolveUnitMode } from "./groceryDomainMath";
import { PackageIcon, PlusIcon } from "./mobile/mobileIcons";

interface GroceryDesktopManageOtherProps {
  session: Session | null;
  branchId: string;
  categories: any[];
  suppliers: any[];
  paymentMethods: any[];
  products: any[];
  onRefreshData: (scope?: "all" | "meta" | "sales" | "purchases" | "inventory" | "money") => void | Promise<void>;
}

type ManageOtherTab = "paymentMethods" | "categories" | "suppliers" | "archived";

export function GroceryDesktopManageOther({
  session,
  branchId,
  categories = [],
  suppliers = [],
  paymentMethods = [],
  products = [],
  onRefreshData,
}: GroceryDesktopManageOtherProps): React.JSX.Element {
  const showToast = useToast();
  const apiBaseUrl = getGroceryApiBaseUrl();
  const [activeTab, setActiveTab] = useState<ManageOtherTab>("paymentMethods");

  const [newPaymentName, setNewPaymentName] = useState("");
  const [editingPaymentId, setEditingPaymentId] = useState<string | number | null>(null);
  const [editPaymentName, setEditPaymentName] = useState("");

  const [newCategoryName, setNewCategoryName] = useState("");
  const [editingCategoryId, setEditingCategoryId] = useState<number | null>(null);
  const [editCategoryName, setEditCategoryName] = useState("");

  const [newSupplierName, setNewSupplierName] = useState("");
  const [editingSupplierId, setEditingSupplierId] = useState<number | null>(null);
  const [editSupplierName, setEditSupplierName] = useState("");

  const [archivedProducts, setArchivedProducts] = useState<any[]>([]);
  const [loadingArchived, setLoadingArchived] = useState(false);
  const [restoringId, setRestoringId] = useState<number | null>(null);

  const [submitting, setSubmitting] = useState(false);

  const getHeaders = useCallback((): Record<string, string> => getGroceryAuthHeaders(session, true), [session]);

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

  const fetchArchivedProducts = useCallback(async (signal?: AbortSignal) => {
    setLoadingArchived(true);
    try {
      const data = await groceryFetchJson<any[]>(
        `/api/grocery/products/archived?branch_id=${encodeURIComponent(branchId)}`,
        session,
        { signal, skipCacheInvalidation: true },
      );
      setArchivedProducts(Array.isArray(data) ? data : []);
    } catch (err: unknown) {
      if ((err as { name?: string })?.name === "AbortError") return;
      showToast("error", err instanceof Error ? err.message : "Failed to load archived products");
    } finally {
      if (!signal?.aborted) {
        setLoadingArchived(false);
      }
    }
  }, [branchId, session, showToast]);

  useEffect(() => {
    if (activeTab !== "archived") return;
    const controller = new AbortController();
    fetchArchivedProducts(controller.signal);
    return () => controller.abort();
  }, [activeTab, fetchArchivedProducts]);

  const handleAddPaymentMethod = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newPaymentName.trim();
    if (!clean || submitting) return;
    setSubmitting(true);
    try {
      await groceryFetchJson("/api/grocery/payment-methods", session, {
        method: "POST",
        body: JSON.stringify({ name: clean }),
      });
      setNewPaymentName("");
      showToast("success", "Payment method added.");
      await onRefreshData("meta");
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : "Error adding payment method");
    } finally {
      setSubmitting(false);
    }
  };

  const handleUpdatePaymentMethod = async (targetId: string | number) => {
    const clean = editPaymentName.trim();
    if (!clean || submitting) return;
    setSubmitting(true);
    try {
      await groceryFetchJson(`/api/grocery/payment-methods/${encodeURIComponent(String(targetId))}`, session, {
        method: "PUT",
        body: JSON.stringify({ name: clean }),
      });
      setEditingPaymentId(null);
      showToast("success", "Payment method updated.");
      await onRefreshData("meta");
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : "Error updating payment method");
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeletePaymentMethod = async (targetId: string | number, name: string) => {
    if (submitting) return;
    if (!window.confirm(`Delete payment method "${name}"?`)) return;
    setSubmitting(true);
    try {
      const res = await fetch(`${apiBaseUrl}/api/grocery/payment-methods/${encodeURIComponent(String(targetId))}`, {
        method: "DELETE",
        headers: getHeaders(),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        if (err.detail?.code === "PAYMENT_METHOD_IN_USE") {
          throw new Error(`Cannot delete "${name}": referenced by ${err.detail.bound_count} record(s).`);
        }
        throw new Error(extractGroceryErrorMessage(err, "Failed to delete payment method"));
      }
      invalidateGroceryOfflineCaches();
      showToast("success", "Payment method deleted.");
      await onRefreshData("meta");
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : "Error deleting payment method");
    } finally {
      setSubmitting(false);
    }
  };

  const handleAddCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newCategoryName.trim();
    if (!clean || submitting) return;
    setSubmitting(true);
    try {
      await groceryFetchJson("/api/grocery/categories", session, {
        method: "POST",
        body: JSON.stringify({ name: clean }),
      });
      setNewCategoryName("");
      showToast("success", "Category added.");
      await onRefreshData("meta");
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : "Error adding category");
    } finally {
      setSubmitting(false);
    }
  };

  const handleUpdateCategory = async (id: number) => {
    const clean = editCategoryName.trim();
    if (!clean || submitting) return;
    setSubmitting(true);
    try {
      await groceryFetchJson(`/api/grocery/categories/${id}`, session, {
        method: "PUT",
        body: JSON.stringify({ name: clean }),
      });
      setEditingCategoryId(null);
      showToast("success", "Category updated.");
      await onRefreshData("meta");
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : "Error updating category");
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteCategory = async (id: number, name: string) => {
    if (submitting) return;
    if (!window.confirm(`Delete category "${name}"?`)) return;
    setSubmitting(true);
    try {
      const res = await fetch(`${apiBaseUrl}/api/grocery/categories/${id}`, {
        method: "DELETE",
        headers: getHeaders(),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        if (err.detail?.code === "CATEGORY_IN_USE") {
          throw new Error(`Cannot delete "${name}": ${err.detail.bound_count} product(s) are assigned to it.`);
        }
        throw new Error(extractGroceryErrorMessage(err, "Failed to delete category"));
      }
      invalidateGroceryOfflineCaches();
      showToast("success", "Category deleted.");
      await onRefreshData("meta");
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : "Error deleting category");
    } finally {
      setSubmitting(false);
    }
  };

  const handleAddSupplier = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newSupplierName.trim();
    if (!clean || submitting) return;
    setSubmitting(true);
    try {
      await groceryFetchJson("/api/grocery/suppliers", session, {
        method: "POST",
        body: JSON.stringify({ name: clean }),
      });
      setNewSupplierName("");
      showToast("success", "Supplier added.");
      await onRefreshData("meta");
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : "Error adding supplier");
    } finally {
      setSubmitting(false);
    }
  };

  const handleUpdateSupplier = async (id: number) => {
    const clean = editSupplierName.trim();
    if (!clean || submitting) return;
    setSubmitting(true);
    try {
      await groceryFetchJson(`/api/grocery/suppliers/${id}`, session, {
        method: "PUT",
        body: JSON.stringify({ name: clean }),
      });
      setEditingSupplierId(null);
      showToast("success", "Supplier updated.");
      await onRefreshData("meta");
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : "Error updating supplier");
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteSupplier = async (id: number, name: string) => {
    if (submitting) return;
    if (!window.confirm(`Delete supplier "${name}"?`)) return;
    setSubmitting(true);
    try {
      const res = await fetch(`${apiBaseUrl}/api/grocery/suppliers/${id}`, {
        method: "DELETE",
        headers: getHeaders(),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        if (err.detail?.code === "SUPPLIER_IN_USE") {
          throw new Error(`Cannot delete "${name}": ${err.detail.bound_count} purchase record(s) reference it.`);
        }
        throw new Error(extractGroceryErrorMessage(err, "Failed to delete supplier"));
      }
      invalidateGroceryOfflineCaches();
      showToast("success", "Supplier deleted.");
      await onRefreshData("meta");
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : "Error deleting supplier");
    } finally {
      setSubmitting(false);
    }
  };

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
      showToast("success", `Product "${prodName}" restored.`);
      setArchivedProducts((prev) => prev.filter((p) => p.id !== prodId));
      await onRefreshData("inventory");
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : "Error restoring product");
    } finally {
      setRestoringId(null);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto p-6 space-y-5 max-w-5xl mx-auto w-full">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-lg font-bold text-text-primary">Manage Other</h1>
          <p className="text-xs text-text-muted mt-0.5">
            Manage Payment Methods, Categories, Suppliers, and Archived Products.
          </p>
        </div>

        <div className="inline-flex rounded-xl border border-border bg-bg-base p-1 gap-1 flex-wrap">
          {(
            [
              { id: "paymentMethods", label: "Payment Methods", count: paymentMethods.length },
              { id: "categories", label: "Categories", count: categories.length },
              { id: "suppliers", label: "Suppliers", count: suppliers.length },
              { id: "archived", label: "Archived Products", count: archivedProducts.length },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setActiveTab(t.id)}
              className={`h-8 px-3.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer inline-flex items-center gap-1.5 ${
                activeTab === t.id
                  ? "bg-brand text-white shadow-2xs"
                  : "text-text-muted hover:text-text-primary hover:bg-bg-subtle"
              }`}
            >
              <span>{t.label}</span>
              {(t.id !== "archived" || t.count > 0) && (
                <span className="font-mono tabular-nums text-[11px] opacity-80">
                  ({t.count})
                </span>
              )}
            </button>
          ))}
        </div>
      </div>

      {activeTab === "paymentMethods" && (
        <div className="space-y-4">
          <form onSubmit={handleAddPaymentMethod} className="rounded-xl border border-border bg-bg-base p-4 flex flex-wrap items-center gap-3">
            <Input
              type="text"
              placeholder="New payment method (e.g. KBZPay, WavePay...)"
              value={newPaymentName}
              onChange={(e) => setNewPaymentName(e.target.value)}
              className="flex-1 min-w-[260px] h-9 text-xs"
            />
            <Button
              type="submit"
              variant="primary"
              size="sm"
              disabled={submitting || !newPaymentName.trim()}
              className="h-9 px-4 text-xs font-semibold gap-1.5 cursor-pointer"
            >
              <PlusIcon className="w-3.5 h-3.5" />
              Add Payment Method
            </Button>
          </form>

          <TableContainer className="bg-bg-base">
              <Thead>
                <Tr>
                  <Th>Method Name</Th>
                  <Th>Type</Th>
                  <Th className="text-right">Actions</Th>
                </Tr>
              </Thead>
              <Tbody>
                {paymentMethods.map((pm: any, idx: number) => {
                  const name = typeof pm === "string" ? pm : pm.name || pm.code;
                  const id = typeof pm === "object" && pm !== null ? pm.id || pm.name : name;
                  const isCash = name.toLowerCase().trim() === "cash";
                  const isEditing = editingPaymentId === id;

                  return (
                    <Tr key={id || idx}>
                      <Td className="font-semibold text-text-primary">
                        {isEditing ? (
                          <div className="flex items-center gap-2 max-w-xs">
                            <Input
                              type="text"
                              value={editPaymentName}
                              onChange={(e) => setEditPaymentName(e.target.value)}
                              className="h-8 text-xs"
                              autoFocus
                            />
                            <Button size="sm" variant="primary" disabled={submitting} onClick={() => handleUpdatePaymentMethod(id)} className="h-8 cursor-pointer">
                              Save
                            </Button>
                            <Button size="sm" variant="secondary" disabled={submitting} onClick={() => setEditingPaymentId(null)} className="h-8 cursor-pointer">
                              Cancel
                            </Button>
                          </div>
                        ) : (
                          name
                        )}
                      </Td>
                      <Td>
                        {isCash ? (
                          <span className="px-2 py-0.5 rounded-md bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/20 font-bold text-[11px]">
                            Default
                          </span>
                        ) : (
                          <span className="text-text-muted text-xs">Custom</span>
                        )}
                      </Td>
                      <Td className="text-right space-x-2">
                        {!isCash && !isEditing && (
                          <>
                            <Button
                              size="sm"
                              variant="secondary"
                              onClick={() => {
                                setEditingPaymentId(id);
                                setEditPaymentName(name);
                              }}
                              className="h-8 cursor-pointer"
                            >
                              Edit
                            </Button>
                            <Button
                              size="sm"
                              variant="secondary"
                              disabled={submitting}
                              className="h-8 text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 cursor-pointer"
                              onClick={() => handleDeletePaymentMethod(id, name)}
                            >
                              Delete
                            </Button>
                          </>
                        )}
                      </Td>
                    </Tr>
                  );
                })}
              </Tbody>
          </TableContainer>
        </div>
      )}

      {activeTab === "categories" && (
        <div className="space-y-4">
          <form onSubmit={handleAddCategory} className="rounded-xl border border-border bg-bg-base p-4 flex flex-wrap items-center gap-3">
            <Input
              type="text"
              placeholder="New category (e.g. Beverages, Snacks...)"
              value={newCategoryName}
              onChange={(e) => setNewCategoryName(e.target.value)}
              className="flex-1 min-w-[260px] h-9 text-xs"
            />
            <Button
              type="submit"
              variant="primary"
              size="sm"
              disabled={submitting || !newCategoryName.trim()}
              className="h-9 px-4 text-xs font-semibold gap-1.5 cursor-pointer"
            >
              <PlusIcon className="w-3.5 h-3.5" />
              Add Category
            </Button>
          </form>

          <TableContainer className="bg-bg-base">
              <Thead>
                <Tr>
                  <Th>Category Name</Th>
                  <Th>Bound Products</Th>
                  <Th className="text-right">Actions</Th>
                </Tr>
              </Thead>
              <Tbody>
                {categories.length === 0 ? (
                  <Tr>
                    <Td colSpan={3} className="text-center text-text-muted py-10">
                      No categories found.
                    </Td>
                  </Tr>
                ) : (
                  categories.map((cat: any) => {
                    const isEditing = editingCategoryId === cat.id;
                    const count =
                      productCountByCategory.countsById.get(Number(cat.id)) ??
                      productCountByCategory.countsByName.get(String(cat.name || "").trim().toLowerCase()) ??
                      0;

                    return (
                      <Tr key={cat.id}>
                        <Td className="font-semibold text-text-primary">
                          {isEditing ? (
                            <div className="flex items-center gap-2 max-w-xs">
                              <Input
                                type="text"
                                value={editCategoryName}
                                onChange={(e) => setEditCategoryName(e.target.value)}
                                className="h-8 text-xs"
                                autoFocus
                              />
                              <Button size="sm" variant="primary" disabled={submitting} onClick={() => handleUpdateCategory(cat.id)} className="h-8 cursor-pointer">
                                Save
                              </Button>
                              <Button size="sm" variant="secondary" disabled={submitting} onClick={() => setEditingCategoryId(null)} className="h-8 cursor-pointer">
                                Cancel
                              </Button>
                            </div>
                          ) : (
                            cat.name
                          )}
                        </Td>
                        <Td className="font-mono tabular-nums text-text-muted">{count} products</Td>
                        <Td className="text-right space-x-2">
                          {!isEditing && (
                            <>
                              <Button
                                size="sm"
                                variant="secondary"
                                onClick={() => {
                                  setEditingCategoryId(cat.id);
                                  setEditCategoryName(cat.name);
                                }}
                                className="h-8 cursor-pointer"
                              >
                                Edit
                              </Button>
                              <Button
                                size="sm"
                                variant="secondary"
                                disabled={submitting}
                                className="h-8 text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 cursor-pointer"
                                onClick={() => handleDeleteCategory(cat.id, cat.name)}
                              >
                                Delete
                              </Button>
                            </>
                          )}
                        </Td>
                      </Tr>
                    );
                  })
                )}
              </Tbody>
          </TableContainer>
        </div>
      )}

      {activeTab === "suppliers" && (
        <div className="space-y-4">
          <form onSubmit={handleAddSupplier} className="rounded-xl border border-border bg-bg-base p-4 flex flex-wrap items-center gap-3">
            <Input
              type="text"
              placeholder="New supplier name..."
              value={newSupplierName}
              onChange={(e) => setNewSupplierName(e.target.value)}
              className="flex-1 min-w-[260px] h-9 text-xs"
            />
            <Button
              type="submit"
              variant="primary"
              size="sm"
              disabled={submitting || !newSupplierName.trim()}
              className="h-9 px-4 text-xs font-semibold gap-1.5 cursor-pointer"
            >
              <PlusIcon className="w-3.5 h-3.5" />
              Add Supplier
            </Button>
          </form>

          <TableContainer className="bg-bg-base">
              <Thead>
                <Tr>
                  <Th>Supplier Name</Th>
                  <Th className="text-right">Actions</Th>
                </Tr>
              </Thead>
              <Tbody>
                {suppliers.length === 0 ? (
                  <Tr>
                    <Td colSpan={2} className="text-center text-text-muted py-10">
                      No suppliers found.
                    </Td>
                  </Tr>
                ) : (
                  suppliers.map((supp: any) => {
                    const isEditing = editingSupplierId === supp.id;

                    return (
                      <Tr key={supp.id}>
                        <Td className="font-semibold text-text-primary">
                          {isEditing ? (
                            <div className="flex items-center gap-2 max-w-xs">
                              <Input
                                type="text"
                                value={editSupplierName}
                                onChange={(e) => setEditSupplierName(e.target.value)}
                                className="h-8 text-xs"
                                autoFocus
                              />
                              <Button size="sm" variant="primary" disabled={submitting} onClick={() => handleUpdateSupplier(supp.id)} className="h-8 cursor-pointer">
                                Save
                              </Button>
                              <Button size="sm" variant="secondary" disabled={submitting} onClick={() => setEditingSupplierId(null)} className="h-8 cursor-pointer">
                                Cancel
                              </Button>
                            </div>
                          ) : (
                            supp.name
                          )}
                        </Td>
                        <Td className="text-right space-x-2">
                          {!isEditing && (
                            <>
                              <Button
                                size="sm"
                                variant="secondary"
                                onClick={() => {
                                  setEditingSupplierId(supp.id);
                                  setEditSupplierName(supp.name);
                                }}
                                className="h-8 cursor-pointer"
                              >
                                Edit
                              </Button>
                              <Button
                                size="sm"
                                variant="secondary"
                                disabled={submitting}
                                className="h-8 text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 cursor-pointer"
                                onClick={() => handleDeleteSupplier(supp.id, supp.name)}
                              >
                                Delete
                              </Button>
                            </>
                          )}
                        </Td>
                      </Tr>
                    );
                  })
                )}
              </Tbody>
          </TableContainer>
        </div>
      )}

      {activeTab === "archived" && (
        <TableContainer className="bg-bg-base">
            <Thead>
              <Tr>
                <Th>SKU</Th>
                <Th>Product Name</Th>
                <Th>Pcs in 1 Box</Th>
                <Th>Stock on Hand</Th>
                <Th className="text-right">Action</Th>
              </Tr>
            </Thead>
            <Tbody>
              {loadingArchived ? (
                <Tr>
                  <Td colSpan={5} className="text-center text-text-muted py-10">
                    Loading archived products...
                  </Td>
                </Tr>
              ) : archivedProducts.length === 0 ? (
                <Tr>
                  <Td colSpan={5} className="text-center text-text-muted py-10">
                    <div className="flex flex-col items-center gap-1.5">
                      <PackageIcon className="w-5 h-5 opacity-60" />
                      <span>No archived products.</span>
                    </div>
                  </Td>
                </Tr>
              ) : (
                archivedProducts.map((item) => {
                  const itemMode = resolveUnitMode(item.unit_mode, item.units_per_box);
                  return (
                    <Tr key={item.id}>
                      <Td className="font-mono text-text-muted">{item.sku_code || "—"}</Td>
                      <Td className="font-semibold text-text-primary">{item.name}</Td>
                      <Td className="font-mono tabular-nums">
                        {itemMode === "BOX"
                          ? "Box Only"
                          : itemMode === "PIECE"
                          ? "Pcs Only"
                          : `${item.units_per_box} pcs in 1 box`}
                      </Td>
                      <Td className="font-mono tabular-nums">
                        {item.boxes_in_stock} box · {item.pieces_in_stock} pc
                      </Td>
                      <Td className="text-right">
                        <Button
                          size="sm"
                          variant="primary"
                          disabled={restoringId === item.id}
                          onClick={() => handleRestoreProduct(item.id, item.name)}
                          className="h-8 cursor-pointer"
                        >
                          {restoringId === item.id ? "Restoring..." : "Restore"}
                        </Button>
                      </Td>
                    </Tr>
                  );
                })
              )}
            </Tbody>
        </TableContainer>
      )}
    </div>
  );
}
