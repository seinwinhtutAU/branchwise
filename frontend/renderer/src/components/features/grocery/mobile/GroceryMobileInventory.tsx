import React, { useState, useMemo, useRef, useEffect } from "react";
import type { Session } from "@renderer/lib/auth";
import { useToast } from "@renderer/lib/useToast";
import { MobileButton } from "./MobileButton";
import { useMobileBackEntry } from "./useMobileNavigation";
import { MobileCategorySelect } from "./MobileCategorySelect";
import { MobilePhotoGalleryUploader } from "./MobilePhotoGalleryUploader";
import { resolveGroceryImageUrl } from "../resolveGroceryImageUrl";
import { GroceryStockConflictBanner, parseStockConflict, type StockConflictState } from "../GroceryStockConflictBanner";
import { formatGroceryPurchaseNo, getNextStockCode } from "../groceryNumbering";
import {
  extractGroceryErrorMessage,
  getGroceryApiBaseUrl,
  getGroceryAuthHeaders,
  getSubmissionIdempotencyKey,
  invalidateGroceryOfflineCaches,
} from "../groceryApi";
import { EXPIRING_SOON_DAYS, LOW_STOCK_BOX_THRESHOLD } from "../groceryConstants";
import {
  getExpiryStatus,
  isLowStockItem,
  resolveUnitMode,
  type GroceryUnitMode,
} from "../groceryDomainMath";
import {
  ChevronLeftIcon,
  DollarIcon,
  EditIcon,
  HistoryIcon,
  PackageIcon,
  PlusIcon,
  SearchIcon,
  TagIcon,
  TrashIcon,
  XIcon,
} from "./mobileIcons";

interface GroceryMobileInventoryProps {
  session: Session | null;
  userRole?: string;
  branchId: string;
  products: any[];
  inventory: any[];
  categories: any[];
  purchasesHistory?: any[];
  lang: "en" | "my";
  onInventoryUpdated?: (scope?: "all" | "meta" | "sales" | "purchases" | "inventory" | "money") => void | Promise<void>;
  onNavigateToRecord?: (subTab: "sales" | "stockIn" | "changes" | "closings") => void;
  onNavigateToStockIn?: (productId?: number) => void;
  onFullScreenChange?: (isFullScreen: boolean) => void;
}

export function GroceryMobileInventory({
  session,
  userRole,
  branchId,
  products = [],
  inventory = [],
  categories = [],
  purchasesHistory = [],
  lang,
  onInventoryUpdated,
  onNavigateToRecord,
  onNavigateToStockIn: _onNavigateToStockIn,
  onFullScreenChange,
}: GroceryMobileInventoryProps): React.JSX.Element {
  const showToast = useToast();
  const apiBaseUrl = getGroceryApiBaseUrl();
  const isMy = lang === "my";

  // Filter States
  const [search, setSearch] = useState("");
  const [selectedCategory, setSelectedCategory] = useState("ALL");
  const [statusFilter, setStatusFilter] = useState<"ALL" | "LOW" | "OUT" | "EXPIRING" | "EXPIRED">("ALL");

  // Detail Sheet State
  const [selectedItem, setSelectedItem] = useState<any | null>(null);
  const [isBatchesOpen, setIsBatchesOpen] = useState(false);
  const [isStockRuleOpen, setIsStockRuleOpen] = useState(false);
  const [isExpiryRuleOpen, setIsExpiryRuleOpen] = useState(false);

  // Edit / Create Product Modal State
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [editingProduct, setEditingProduct] = useState<any | null>(null);
  const [formName, setFormName] = useState("");
  const [formCategoryId, setFormCategoryId] = useState<number | "">("");
  const [formCategoryName, setFormCategoryName] = useState("");
  const [formBarcode, setFormBarcode] = useState("");
  const [formUnitMode, setFormUnitMode] = useState<GroceryUnitMode>("PIECE");
  const [formUnitsPerBox, setFormUnitsPerBox] = useState("1");
  const [formBuyBox, setFormBuyBox] = useState("");
  const [formBuyPiece, setFormBuyPiece] = useState("");
  const [formBuyInitialPiece, setFormBuyInitialPiece] = useState<number>(0);
  const [stockVersion, setStockVersion] = useState<number>(0);
  const [stockStartUnits, setStockStartUnits] = useState<number>(0);
  const [countStartedAt, setCountStartedAt] = useState<string | null>(null);
  const [stockConflict, setStockConflict] = useState<StockConflictState | null>(null);
  const isAdminUser = userRole === "admin" || userRole === "development";
  const adjustKeyRef = useRef<{ signature: string; key: string } | null>(null);
  const [formSellBox, setFormSellBox] = useState("");
  const [formSellPiece, setFormSellPiece] = useState("");
  const [formBoxesOnHand, setFormBoxesOnHand] = useState("0");
  const [formPiecesOnHand, setFormPiecesOnHand] = useState("0");
  const [formMfgDate, setFormMfgDate] = useState("");
  const [formExpDate, setFormExpDate] = useState("");
  const [formImages, setFormImages] = useState<string[]>([]);
  const [coverIndex, setCoverIndex] = useState<number>(0);
  const [isSaving, setIsSaving] = useState(false);
  const barcodeTouchedRef = useRef(false);
  const isCreateModalOpenRef = useRef(false);

  // Non-destructive Delete Confirmation & Restore State
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);

  useMobileBackEntry(
    Boolean(selectedItem),
    () => setSelectedItem(null),
    "inv-detail",
  );
  useMobileBackEntry(
    isEditModalOpen,
    () => setIsEditModalOpen(false),
    "inv-edit-modal",
  );
  useMobileBackEntry(
    isDeleteModalOpen,
    () => setIsDeleteModalOpen(false),
    "inv-delete-modal",
  );
  const [deleteConfirmText, setDeleteConfirmText] = useState("");
  const [restoringId, setRestoringId] = useState<number | null>(null);
  const [archivedPromptProduct, setArchivedPromptProduct] = useState<any | null>(null);

  useEffect(() => {
    onFullScreenChange?.(isEditModalOpen);
    return () => {
      onFullScreenChange?.(false);
    };
  }, [isEditModalOpen, onFullScreenChange]);

  // Helper: calculate expiration relative to today (UTC day-boundary safe via shared domain math)
  const getExpStatus = (dateStr: string | null | undefined) => {
    const res = getExpiryStatus(dateStr, EXPIRING_SOON_DAYS);
    if (res.status === "none") {
      return { status: "none", dateFormatted: isMy ? "မရှိပါ" : "No EXP", label: "No EXP", days: 999 };
    }
    const clean = String(dateStr).slice(0, 10);
    const parts = clean.split("-");
    const dateFormatted = parts.length === 3 ? `${parts[2]}/${parts[1]}/${parts[0]}` : clean;
    const diffDays = res.daysLeft ?? 999;

    if (res.status === "expired") {
      return { status: "expired", dateFormatted, label: isMy ? "သက်တမ်းလွန်" : "Expired", days: diffDays };
    } else if (res.status === "soon") {
      return { status: "expiring", dateFormatted, label: `${diffDays}d left`, days: diffDays };
    }
    return { status: "good", dateFormatted, label: dateFormatted, days: diffDays };
  };

  // Unified Products with Inventory & Expiry
  const unifiedItems = useMemo(() => {
    const invMap = new Map<number, any>();
    inventory.forEach((inv) => {
      invMap.set(Number(inv.product_id), inv);
    });

    return products.map((p) => {
      const inv = invMap.get(Number(p.id));
      const unitsPerBox = Math.max(1, parseInt(p.units_per_box || inv?.pieces_per_box, 10) || 1);
      const unitMode = resolveUnitMode(p.unit_mode ?? inv?.unit_mode, unitsPerBox);
      const totalUnits = inv
        ? Number(inv.total_units ?? (Number(inv.boxes_in_stock || 0) * unitsPerBox + Number(inv.pieces_in_stock || 0)))
        : 0;
      const boxesInStock =
        inv?.boxes_in_stock !== undefined && inv?.boxes_in_stock !== null
          ? Number(inv.boxes_in_stock)
          : unitMode === "BOX"
          ? totalUnits
          : unitMode === "PIECE"
          ? 0
          : Math.trunc(totalUnits / unitsPerBox);
      const piecesInStock =
        inv?.pieces_in_stock !== undefined && inv?.pieces_in_stock !== null
          ? Number(inv.pieces_in_stock)
          : unitMode === "BOX"
          ? 0
          : unitMode === "PIECE"
          ? totalUnits
          : totalUnits % unitsPerBox;
      const earliestExp = inv?.expire_date || inv?.earliest_expire_date || p.expire_date || null;
      const mfgDate = inv?.manufacture_date || p.manufacture_date || null;
      const exp = getExpStatus(earliestExp);
      const isOutOfStock = totalUnits <= 0;
      const isLowStock = !isOutOfStock && isLowStockItem(totalUnits, unitsPerBox, LOW_STOCK_BOX_THRESHOLD);

      return {
        ...p,
        id: Number(p.id),
        category_name: p.category_name || inv?.category_name || "",
        raw_sku_code: p.sku_code ?? inv?.stock_code ?? "",
        stock_code: p.sku_code || inv?.stock_code || `BW-${p.id}`,
        units_per_box: unitsPerBox,
        unit_mode: unitMode,
        boxes_in_stock: boxesInStock,
        pieces_in_stock: piecesInStock,
        total_units: totalUnits,
        inventory_version: Number(inv?.inventory_version ?? 0),
        ...(p.version !== undefined ? { version: Number(p.version) } : {}),
        buying_price_piece: Number(inv?.buying_price_piece ?? inv?.avg_cost_per_piece ?? 0),
        buying_price_box: Number(inv?.buying_price_box ?? 0),
        selling_price_piece: Number(p.selling_price_piece || 0),
        selling_price_box: Number(p.selling_price_box || 0),
        manufacture_date: mfgDate,
        expire_date: earliestExp,
        image_url: p.image_url || null,
        _exp: exp,
        _isOutOfStock: isOutOfStock,
        _isLowStock: isLowStock,
      };
    });
  }, [products, inventory, isMy]);

  // Dynamic Category List for Category Filter Strip
  const categoryNames = useMemo(() => {
    const set = new Set<string>();
    categories.forEach((c) => {
      if (c.name) set.add(c.name);
    });
    unifiedItems.forEach((item) => {
      if (item.category_name) set.add(item.category_name);
    });
    return Array.from(set);
  }, [categories, unifiedItems]);

  // Filtered Products
  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();

    return unifiedItems.filter((item) => {
      // 1. Text Search
      const matchesSearch =
        !q ||
        item.name?.toLowerCase().includes(q) ||
        item.stock_code?.toLowerCase().includes(q) ||
        item.sku_code?.toLowerCase().includes(q);
      if (!matchesSearch) return false;

      // 2. Category Filter
      const matchesCategory =
        selectedCategory === "ALL" ||
        item.category_name === selectedCategory ||
        String(item.category_id) === selectedCategory;
      if (!matchesCategory) return false;

      // 3. Status Filter (ALL, LOW, OUT, EXPIRING, EXPIRED)
      if (statusFilter === "LOW") return item._isLowStock;
      if (statusFilter === "OUT") return item._isOutOfStock;
      if (statusFilter === "EXPIRING") return item._exp.status === "expiring";
      if (statusFilter === "EXPIRED") return item._exp.status === "expired";

      return true;
    });
  }, [unifiedItems, search, selectedCategory, statusFilter]);

  // Product Batches for Selected Item in Detail Sheet
  const productBatches = useMemo(() => {
    if (!selectedItem || !purchasesHistory) return [];
    return purchasesHistory
      .filter((p: any) => Number(p.product_id) === Number(selectedItem.id))
      .sort((a: any, b: any) => new Date(b.purchase_date || 0).getTime() - new Date(a.purchase_date || 0).getTime());
  }, [selectedItem, purchasesHistory]);

  // Open Detail Sheet
  const handleOpenDetail = (item: any) => {
    setSelectedItem(item);
    setIsBatchesOpen(false);
    setIsStockRuleOpen(false);
    setIsExpiryRuleOpen(false);
  };

  const handleCloseDetail = () => {
    setSelectedItem(null);
  };

  // Open Edit Product Modal (Prefills with existing item or new item)
  const handleOpenEdit = (item?: any) => {
    if (item) {
      isCreateModalOpenRef.current = false;
      barcodeTouchedRef.current = true;
      setEditingProduct(item);
      setFormName(item.name || "");
      setFormCategoryId(item.category_id ?? "");
      setFormCategoryName(item.category_name || "");
      setFormBarcode(item.raw_sku_code ?? item.sku_code ?? "");
      const mode = resolveUnitMode(item.unit_mode, item.units_per_box);
      setFormUnitMode(mode);
      setFormUnitsPerBox(mode === "BOTH" ? String(item.units_per_box || 1) : "1");
      const initBuyBox = Number(item.buying_price_box || 0);
      const initBuyPiece = Number(item.buying_price_piece || 0);
      setFormBuyBox(initBuyBox > 0 ? String(initBuyBox) : "");
      setFormBuyPiece(initBuyPiece > 0 ? String(initBuyPiece) : "");
      setFormBuyInitialPiece(initBuyPiece);
      setFormSellPiece(item.selling_price_piece > 0 ? String(item.selling_price_piece) : "");
      setFormSellBox(item.selling_price_box > 0 ? String(item.selling_price_box) : "");
      setFormBoxesOnHand(String(item.boxes_in_stock ?? 0));
      setFormPiecesOnHand(String(item.pieces_in_stock ?? 0));
      const invU = Math.max(1, item.units_per_box || 1);
      setStockVersion(item.inventory_version ?? 0);
      setStockStartUnits(
        mode === "BOX"
          ? (item.boxes_in_stock ?? 0)
          : mode === "PIECE"
          ? (item.pieces_in_stock ?? 0)
          : ((item.boxes_in_stock ?? 0) * invU) + (item.pieces_in_stock ?? 0)
      );
      setCountStartedAt(new Date().toISOString());
      setStockConflict(null);
      setFormMfgDate(item.manufacture_date ? String(item.manufacture_date).slice(0, 10) : "");
      setFormExpDate(item.expire_date ? String(item.expire_date).slice(0, 10) : "");
      const existingImages = Array.isArray(item.image_urls) && item.image_urls.length > 0
        ? item.image_urls
        : item.image_url
        ? [item.image_url]
        : [];
      setFormImages(existingImages);
      setCoverIndex(0);
    } else {
      isCreateModalOpenRef.current = true;
      barcodeTouchedRef.current = false;
      setEditingProduct(null);
      setFormName(search.trim());
      setFormCategoryId(categories[0]?.id ?? "");
      setFormCategoryName(categories[0]?.name || "");
      setFormBarcode(getNextStockCode(products));
      setFormUnitMode("PIECE");
      setFormUnitsPerBox("1");
      setFormBuyBox("");
      setFormBuyPiece("");
      setFormBuyInitialPiece(0);
      setFormSellPiece("");
      setFormSellBox("");
      setFormBoxesOnHand("0");
      setFormPiecesOnHand("0");
      setStockVersion(0);
      setStockStartUnits(0);
      setCountStartedAt(null);
      setStockConflict(null);
      setFormMfgDate("");
      setFormExpDate("");
      setFormImages([]);
      setCoverIndex(0);

      // Auto-generate suggested stock code without clobbering user input
      fetch(`${apiBaseUrl}/api/grocery/next-stock-code`, {
        headers: getGroceryAuthHeaders(session),
      })
        .then((res) => (res.ok ? res.json() : {}))
        .then((d: any) => {
          if (d?.next_stock_code && !barcodeTouchedRef.current && isCreateModalOpenRef.current) {
            setFormBarcode(d.next_stock_code);
          }
        })
        .catch(() => {});
    }
    setIsEditModalOpen(true);
  };

  const handleCloseEdit = () => {
    isCreateModalOpenRef.current = false;
    setIsEditModalOpen(false);
    setEditingProduct(null);
  };

  const handleStepOnHand = (type: "box" | "piece", delta: number) => {
    if (type === "box") {
      setFormBoxesOnHand((prev) => String(Math.max(0, (parseInt(prev, 10) || 0) + delta)));
    } else {
      setFormPiecesOnHand((prev) => String(Math.max(0, (parseInt(prev, 10) || 0) + delta)));
    }
  };

  // Submit Product Updates & Physical Count Adjustment
  const handleSaveProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSaving) return;
    const cleanName = formName.trim();
    if (!cleanName) {
      showToast("error", isMy ? "ကုန်ပစ္စည်းအမည် ထည့်ပါ" : "Product name is required.");
      return;
    }

    const parsedUnits = formUnitMode === "BOTH" ? parseInt(formUnitsPerBox, 10) : 1;
    if (formUnitMode === "BOTH" && (isNaN(parsedUnits) || parsedUnits < 2)) {
      showToast("error", isMy ? "Box & Pcs အတွက် တစ်ဖာလျှင် အနည်းဆုံး ၂ ခုဖြစ်ရမည်" : "Box & Pcs mode requires Pcs / Box >= 2.");
      return;
    }
    if (isNaN(parsedUnits) || parsedUnits < 1) {
      showToast("error", isMy ? "တစ်ဖာလျှင် ပါဝင်မှု အနည်းဆုံး ၁ ခုဖြစ်ရမည်" : "Pcs / Box must be at least 1.");
      return;
    }

    const rawBuyPiece = formBuyPiece.trim() === "" ? 0 : parseFloat(formBuyPiece);
    const rawBuyBox = formBuyBox.trim() === "" ? 0 : parseFloat(formBuyBox);
    const parsedBuyPiece = formUnitMode === "BOX" ? rawBuyBox : rawBuyPiece;
    const parsedBuyBox = formUnitMode === "PIECE" ? rawBuyPiece : rawBuyBox;
    if (isNaN(parsedBuyPiece) || parsedBuyPiece < 0 || isNaN(parsedBuyBox) || parsedBuyBox < 0) {
      showToast("error", isMy ? "ဝယ်ဈေးသည် ၀ ထက် မနည်းရပါ" : "Buying prices cannot be negative.");
      return;
    }

    const rawSellPiece = formSellPiece.trim() === "" ? 0 : parseFloat(formSellPiece);
    const rawSellBox = formSellBox.trim() === "" ? 0 : parseFloat(formSellBox);
    const parsedSellPiece = formUnitMode === "BOX" ? 0 : rawSellPiece;
    const parsedSellBox = formUnitMode === "PIECE" ? 0 : rawSellBox;
    if (isNaN(parsedSellPiece) || parsedSellPiece < 0 || isNaN(parsedSellBox) || parsedSellBox < 0) {
      showToast("error", isMy ? "ရောင်းဈေးသည် ၀ ထက် မနည်းရပါ" : "Selling prices cannot be negative.");
      return;
    }

    const rawBoxes = parseInt(formBoxesOnHand || "0", 10);
    const rawPieces = parseInt(formPiecesOnHand || "0", 10);
    const newBoxes = formUnitMode === "PIECE" ? 0 : rawBoxes;
    const newPieces = formUnitMode === "BOX" ? 0 : rawPieces;
    if (isNaN(newBoxes) || isNaN(newPieces)) {
      showToast("error", isMy ? "လက်ကျန်အရေအတွက် မှန်ကန်စွာ ထည့်ပါ" : "Invalid on-hand quantity.");
      return;
    }
    const stockChangedPrecheck = editingProduct
      ? newBoxes !== (editingProduct?.boxes_in_stock ?? 0) || newPieces !== (editingProduct?.pieces_in_stock ?? 0)
      : true;
    if ((newBoxes < 0 || newPieces < 0) && stockChangedPrecheck) {
      showToast("error", isMy ? "လက်ကျန်အရေအတွက်သည် ၀ ထက် မနည်းရပါ" : "On-hand quantities cannot be negative.");
      return;
    }

    if (formMfgDate && formExpDate && formExpDate < formMfgDate) {
      showToast(
        "error",
        isMy
          ? "သက်တမ်းကုန်ဆုံးရက်သည် ထုတ်လုပ်ရက်ထက် နောက်ကျရပါမည်"
          : "Expire date must be on or after manufacture date"
      );
      return;
    }

    const wasEditing = Boolean(editingProduct?.id);
    setIsSaving(true);
    let createdCatInSession = false;
    let savedCatalogInDb = false;
    try {
      const headers = getGroceryAuthHeaders(session, true);

      let finalCategoryId = formCategoryId ? Number(formCategoryId) : null;
      const cleanCatName = formCategoryName.trim();
      if (cleanCatName) {
        const found = categories.find((c) => c.name.toLowerCase() === cleanCatName.toLowerCase());
        if (found) {
          finalCategoryId = found.id;
        } else {
          const catRes = await fetch(`${apiBaseUrl}/api/grocery/categories`, {
            method: "POST",
            headers,
            body: JSON.stringify({ name: cleanCatName }),
          });
          if (!catRes.ok) {
            const catErr = await catRes.json().catch(() => ({}));
            throw new Error(extractGroceryErrorMessage(catErr, "Failed to create category"));
          }
          const newCat = await catRes.json();
          finalCategoryId = newCat.id;
          createdCatInSession = true;
        }
      } else {
        finalCategoryId = null;
      }

      const primaryCover = formImages[coverIndex] || formImages[0] || null;

      const payload = {
        name: cleanName,
        category_id: finalCategoryId,
        sku_code: formBarcode.trim() || null,
        unit_mode: formUnitMode,
        units_per_box: parsedUnits,
        selling_price_piece: parsedSellPiece,
        selling_price_box: parsedSellBox,
        image_url: primaryCover,
        image_urls: formImages,
        ...(editingProduct?.version !== undefined ? { expected_version: editingProduct.version } : {}),
      };

      let pId = editingProduct?.id;

      if (editingProduct) {
        const res = await fetch(`${apiBaseUrl}/api/grocery/products/${editingProduct.id}`, {
          method: "PUT",
          headers,
          body: JSON.stringify(payload),
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          if (createdCatInSession) {
            invalidateGroceryOfflineCaches();
            void onInventoryUpdated?.("meta");
          }
          if (res.status === 409 && err.detail?.code === "ARCHIVED_PRODUCT_EXISTS") {
            setArchivedPromptProduct(err.detail.archived_product);
            return;
          }
          if (err.detail?.code === "DUPLICATE_PRODUCT_NAME") {
            throw new Error(
              isMy
                ? `"${cleanName}" အမည်ဖြင့် ကုန်ပစ္စည်း ရှိပြီးသားဖြစ်ပါသည်`
                : `Product "${cleanName}" already exists`
            );
          }
          throw new Error(extractGroceryErrorMessage(err, "Failed to update product"));
        }
        savedCatalogInDb = true;
      } else {
        const res = await fetch(`${apiBaseUrl}/api/grocery/products`, {
          method: "POST",
          headers,
          body: JSON.stringify(payload),
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          if (createdCatInSession) {
            invalidateGroceryOfflineCaches();
            void onInventoryUpdated?.("meta");
          }
          if (res.status === 409 && err.detail?.code === "ARCHIVED_PRODUCT_EXISTS") {
            setArchivedPromptProduct(err.detail.archived_product);
            return;
          }
          if (err.detail?.code === "DUPLICATE_PRODUCT_NAME") {
            throw new Error(
              isMy
                ? `"${cleanName}" အမည်ဖြင့် ကုန်ပစ္စည်း ရှိပြီးသားဖြစ်ပါသည်`
                : `Product "${cleanName}" already exists`
            );
          }
          throw new Error(extractGroceryErrorMessage(err, "Failed to create product"));
        }
        const created = await res.json().catch(() => ({}));
        pId = created.id;
        savedCatalogInDb = true;
        if (created?.id) {
          setEditingProduct({
            ...created,
            boxes_in_stock: 0,
            pieces_in_stock: 0,
          });
          isCreateModalOpenRef.current = false;
        }
      }

      // Check if on-hand boxes/pieces or buying cost were adjusted (or initial stock/cost set on creation)
      const targetUnits = newBoxes * payload.units_per_box + newPieces;
      const computedCostPerPiece =
        parsedBuyPiece > 0
          ? parsedBuyPiece
          : parsedBuyBox > 0
          ? Math.round((parsedBuyBox / payload.units_per_box) * 10000) / 10000
          : 0;
      const stockChanged = wasEditing
        ? newBoxes !== (editingProduct?.boxes_in_stock ?? 0) ||
          newPieces !== (editingProduct?.pieces_in_stock ?? 0)
        : targetUnits > 0;
      const buyingPriceChanged = wasEditing
        ? Math.abs(computedCostPerPiece - formBuyInitialPiece) > 0.0001
        : computedCostPerPiece > 0;

      if (isAdminUser && pId && (stockChanged || buyingPriceChanged)) {
        const adjPayload: Record<string, unknown> = {
          branch_id: branchId,
          product_id: pId,
          adjusted_units: targetUnits,
          reason: wasEditing ? "Stock Count Audit" : "Initial Stock",
          operator_name: session?.user?.name || "Mobile Staff",
          expected_version: stockVersion,
          count_started_at: countStartedAt,
        };
        if (buyingPriceChanged) {
          adjPayload.cost_per_piece = computedCostPerPiece;
        }
        const adjustKey = getSubmissionIdempotencyKey(adjustKeyRef, adjPayload);
        const adjRes = await fetch(`${apiBaseUrl}/api/grocery/inventory/adjust`, {
          method: "POST",
          headers: { ...headers, "Idempotency-Key": adjustKey },
          body: JSON.stringify(adjPayload),
        });
        if (!adjRes.ok) {
          const err = await adjRes.json().catch(() => ({}));
          if (adjRes.status === 409) {
            const parsed = parseStockConflict(err, stockStartUnits);
            if (parsed) setStockConflict(parsed);
          }
          throw new Error(extractGroceryErrorMessage(err, "Failed to adjust inventory stock"));
        }
        adjustKeyRef.current = null;
        setStockConflict(null);
      }

      // Save or clear manual MFG & EXP dates without affecting Stock In batches
      const prevMfg = editingProduct?.manufacture_date ? String(editingProduct.manufacture_date).slice(0, 10) : "";
      const prevExp = editingProduct?.expire_date ? String(editingProduct.expire_date).slice(0, 10) : "";
      if (pId && (formMfgDate !== prevMfg || formExpDate !== prevExp)) {
        const dateRes = await fetch(`${apiBaseUrl}/api/grocery/inventory/dates`, {
          method: "PUT",
          headers,
          body: JSON.stringify({
            branch_id: branchId,
            product_id: pId,
            manufacture_date: formMfgDate || null,
            expire_date: formExpDate || null,
          }),
        });
        if (!dateRes.ok) {
          const err = await dateRes.json().catch(() => ({}));
          throw new Error(extractGroceryErrorMessage(err, "Failed to update manufacture/expire dates"));
        }
      }

      invalidateGroceryOfflineCaches();
      showToast(
        "success",
        wasEditing
          ? (isMy ? "ကုန်ပစ္စည်း အချက်အလက် သိမ်းဆည်းပြီးပါပြီ ✓" : "Product & stock updated successfully ✓")
          : (isMy ? "ကုန်ပစ္စည်းအသစ် ထည့်သွင်းပြီးပါပြီ ✓" : "Product created successfully ✓")
      );
      handleCloseEdit();
      handleCloseDetail();
      await onInventoryUpdated?.("inventory");
    } catch (err: unknown) {
      if (savedCatalogInDb) {
        invalidateGroceryOfflineCaches();
        void onInventoryUpdated?.("inventory");
      }
      showToast("error", err instanceof Error ? err.message : "Error saving changes");
    } finally {
      setIsSaving(false);
    }
  };

  const handleDeleteProduct = async () => {
    if (!editingProduct?.id || isSaving) return;
    if (deleteConfirmText.trim().toLowerCase() !== "delete") return;

    setIsSaving(true);
    try {
      const headers = getGroceryAuthHeaders(session);
      const res = await fetch(`${apiBaseUrl}/api/grocery/products/${editingProduct.id}`, {
        method: "DELETE",
        headers,
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(extractGroceryErrorMessage(err, "Failed to delete product"));
      }
      invalidateGroceryOfflineCaches();
      showToast("success", isMy ? "ကုန်ပစ္စည်း ဖျက်ပြီးပါပြီ ✓" : "Product deleted ✓");
      setIsDeleteModalOpen(false);
      setDeleteConfirmText("");
      handleCloseEdit();
      handleCloseDetail();
      await onInventoryUpdated?.("inventory");
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : "Error deleting product");
    } finally {
      setIsSaving(false);
    }
  };

  const handleRestoreProduct = async (prodId: number, prodName: string) => {
    setRestoringId(prodId);
    try {
      const headers = getGroceryAuthHeaders(session);
      const res = await fetch(`${apiBaseUrl}/api/grocery/products/${prodId}/restore`, {
        method: "POST",
        headers,
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(extractGroceryErrorMessage(err, "Failed to restore product"));
      }
      invalidateGroceryOfflineCaches();
      showToast("success", isMy ? `"${prodName}" ပြန်လည်ထည့်သွင်းပြီးပါပြီ ✓` : `"${prodName}" restored ✓`);
      setArchivedPromptProduct(null);
      handleCloseEdit();
      handleCloseDetail();
      await onInventoryUpdated?.("inventory");
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : "Error restoring product");
    } finally {
      setRestoringId(null);
    }
  };

  const statusCounts = useMemo(() => {
    let low = 0;
    let out = 0;
    let expiring = 0;
    let expired = 0;
    unifiedItems.forEach((item) => {
      if (item._isLowStock) low += 1;
      if (item._isOutOfStock) out += 1;
      if (item._exp.status === "expiring") expiring += 1;
      if (item._exp.status === "expired") expired += 1;
    });
    return { low, out, expiring, expired };
  }, [unifiedItems]);

  const isEditDateInvalid = Boolean(formMfgDate && formExpDate && formExpDate < formMfgDate);

  // Dedicated Full-Screen Edit / Create Product Page (Single Header, Card-Grouped)
  if (isEditModalOpen) {
    return (
      <div className="flex flex-col h-full max-w-lg mx-auto bg-bg-subtle animate-fade-in">
        {/* Single Sticky Stack Header */}
        <div className="px-3 py-2 bg-bg-base border-b border-border flex items-center justify-between gap-2 shrink-0 z-20">
          <div className="flex items-center gap-1.5 min-w-0">
            <button
              type="button"
              aria-label={isMy ? "နောက်သို့" : "Back to inventory"}
              onClick={handleCloseEdit}
              className="min-w-[44px] min-h-[44px] -ml-1.5 rounded-xl flex items-center justify-center text-text-secondary hover:text-text-primary hover:bg-bg-subtle active:scale-95 transition-transform touch-manipulation cursor-pointer shrink-0"
            >
              <ChevronLeftIcon className="w-5 h-5 stroke-[2.2]" />
            </button>
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-text-primary truncate leading-normal py-0.5">
                {editingProduct
                  ? (isMy ? "ကုန်ပစ္စည်း ပြင်ဆင်ရန်" : "Edit Product")
                  : (isMy ? "ပစ္စည်းအသစ် ထည့်သွင်းရန်" : "New Product")}
              </h2>
              {editingProduct?.stock_code && (
                <p className="text-[11px] font-mono text-text-muted truncate leading-normal mt-0.5">
                  {editingProduct.stock_code}
                </p>
              )}
            </div>
          </div>
        </div>

        {/* Scrollable Full-Bleed Form Body */}
        <form autoComplete="off" onSubmit={handleSaveProduct} className="flex-1 flex flex-col min-h-0">
          <div className="flex-1 overflow-y-auto overscroll-y-contain space-y-2.5 pb-6">
            {/* SECTION 1: PRODUCT INFORMATION */}
            <section className="bg-bg-base border-y border-border/70 px-4 py-4 space-y-3.5">
              <div className="flex items-center gap-2">
                <div className="w-7 h-7 rounded-lg bg-brand/10 text-brand flex items-center justify-center shrink-0">
                  <PackageIcon className="w-4 h-4" />
                </div>
                <span className="text-xs font-bold text-text-primary uppercase tracking-wider">
                  {isMy ? "ကုန်ပစ္စည်း အချက်အလက်" : "Product Information"}
                </span>
              </div>

              <div>
                <label className="block text-xs font-semibold text-text-secondary mb-1.5">
                  {isMy ? "ကုန်ပစ္စည်းအမည်" : "Product Name"} *
                </label>
                <input
                  autoComplete="off"
                  type="text"
                  required
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  placeholder={isMy ? "ကုန်ပစ္စည်းအမည် ထည့်ပါ..." : "Enter product name..."}
                  className="w-full h-12 bg-bg-subtle border border-border rounded-xl px-3.5 text-sm font-semibold text-text-primary focus:outline-none focus:ring-2 focus:ring-brand/20 focus:border-brand focus:bg-bg-base transition-colors duration-200"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <MobileCategorySelect
                  session={session}
                  categories={categories}
                  value={formCategoryName}
                  onChange={(name, id) => {
                    setFormCategoryName(name);
                    setFormCategoryId(id ?? "");
                  }}
                  lang={lang}
                  onCategoryCreated={() => onInventoryUpdated?.("meta")}
                />

                <div>
                  <label className="block text-xs font-semibold text-text-secondary mb-1.5">
                    {isMy ? "ကုဒ် / ဘားကုဒ်" : "Stock Code / SKU"}
                  </label>
                  <input
                    autoComplete="off"
                    type="text"
                    value={formBarcode}
                    onChange={(e) => {
                      barcodeTouchedRef.current = true;
                      setFormBarcode(e.target.value);
                    }}
                    placeholder="BW-1"
                    className="w-full min-h-[44px] bg-bg-subtle border border-border rounded-xl px-3 py-2 text-sm font-semibold font-mono text-text-primary focus:outline-none focus:ring-2 focus:ring-brand/20 focus:border-brand focus:bg-bg-base transition-colors duration-200"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-text-secondary mb-1.5">
                  {isMy ? "ယူနစ်အမျိုးအစား" : "Unit Type"}
                </label>
                <div className="grid grid-cols-3 gap-2">
                  {(
                    [
                      { id: "PIECE" as const, label: isMy ? "အခုသာ" : "Pcs Only" },
                      { id: "BOX" as const, label: isMy ? "ဖာသာ" : "Box Only" },
                      { id: "BOTH" as const, label: isMy ? "ဖာ + အခု" : "Box & Pcs" },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        setFormUnitMode(opt.id);
                        if (opt.id === "BOX") {
                          setFormUnitsPerBox("1");
                          if ((parseFloat(formSellBox) || 0) <= 0 && (parseFloat(formSellPiece) || 0) > 0) {
                            setFormSellBox(formSellPiece);
                          }
                          setFormSellPiece("");
                          if ((parseFloat(formBuyBox) || 0) <= 0 && (parseFloat(formBuyPiece) || 0) > 0) {
                            setFormBuyBox(formBuyPiece);
                          }
                          setFormBuyPiece("");
                          if ((parseInt(formBoxesOnHand || "0", 10) || 0) === 0 && (parseInt(formPiecesOnHand || "0", 10) || 0) !== 0) {
                            setFormBoxesOnHand(formPiecesOnHand);
                          }
                          setFormPiecesOnHand("0");
                        } else if (opt.id === "PIECE") {
                          setFormUnitsPerBox("1");
                          if ((parseFloat(formSellPiece) || 0) <= 0 && (parseFloat(formSellBox) || 0) > 0) {
                            setFormSellPiece(formSellBox);
                          }
                          setFormSellBox("");
                          if ((parseFloat(formBuyPiece) || 0) <= 0 && (parseFloat(formBuyBox) || 0) > 0) {
                            setFormBuyPiece(formBuyBox);
                          }
                          setFormBuyBox("");
                          if ((parseInt(formPiecesOnHand || "0", 10) || 0) === 0 && (parseInt(formBoxesOnHand || "0", 10) || 0) !== 0) {
                            setFormPiecesOnHand(formBoxesOnHand);
                          }
                          setFormBoxesOnHand("0");
                        } else if ((parseInt(formUnitsPerBox, 10) || 1) < 2) {
                          setFormUnitsPerBox("2");
                        }
                      }}
                      className={`min-h-[44px] py-2 px-2 rounded-xl text-xs font-bold border transition-colors duration-150 touch-manipulation cursor-pointer ${
                        formUnitMode === opt.id
                          ? "bg-brand text-white border-brand shadow-xs"
                          : "bg-bg-subtle text-text-secondary border-border hover:text-text-primary"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {formUnitMode === "BOTH" && (
                <div>
                  <label className="block text-xs font-semibold text-text-secondary mb-1.5">
                    {isMy ? "တစ်ဖာလျှင် ပါဝင်သော အရေအတွက်" : "Pcs in 1 Box"}
                  </label>
                  <input
                    autoComplete="off"
                    type="number"
                    inputMode="numeric"
                    min="2"
                    required
                    value={formUnitsPerBox}
                    onChange={(e) => setFormUnitsPerBox(e.target.value)}
                    className="w-full h-12 bg-bg-subtle border border-border rounded-xl px-3.5 text-sm font-bold font-mono tabular-nums text-text-primary focus:outline-none focus:ring-2 focus:ring-brand/20 focus:border-brand focus:bg-bg-base transition-colors duration-200"
                  />
                </div>
              )}

              {/* Product Photo Upload (Multiple photos with Cover Photo selection) */}
              <MobilePhotoGalleryUploader
                photos={formImages}
                onChange={setFormImages}
                uploadFolder="products"
                session={session}
                title={isMy ? "ကုန်ပစ္စည်း ဓာတ်ပုံများ" : "Product Photos"}
                lang={lang}
                supportsCover
                coverIndex={coverIndex}
                onSetCoverIndex={setCoverIndex}
                className="pt-3 border-t border-border"
              />
            </section>

            {/* SECTION 2: BUYING & SELLING PRICES */}
            <section className="bg-bg-base border-y border-border/70 px-4 py-4 space-y-4">
              <div className="space-y-3">
                <div className="flex items-center gap-2">
                  <div className="w-7 h-7 rounded-lg bg-sky-500/10 text-sky-600 dark:text-sky-400 flex items-center justify-center shrink-0">
                    <DollarIcon className="w-4 h-4" />
                  </div>
                  <span className="text-xs font-bold text-text-primary uppercase tracking-wider">
                    {isMy ? "ဝယ်ဈေး (မထည့်လည်းရ)" : "Buying Prices (Optional)"}
                  </span>
                </div>

                <div className={`grid ${formUnitMode === "BOTH" ? "grid-cols-2" : "grid-cols-1"} gap-3`}>
                  {formUnitMode !== "BOX" && (
                    <div>
                      <label className="block text-xs font-semibold text-text-secondary mb-1.5">
                        {isMy ? "တစ်ခုဝယ်ဈေး (MMK)" : "Buy / Pc (MMK)"}
                      </label>
                      <input
                        autoComplete="off"
                        type="number"
                        inputMode="decimal"
                        min="0"
                        value={formBuyPiece}
                        onChange={(e) => setFormBuyPiece(e.target.value)}
                        placeholder="0"
                        className="w-full h-12 bg-bg-subtle border border-border rounded-xl px-3.5 text-sm font-bold font-mono tabular-nums text-text-primary focus:outline-none focus:ring-2 focus:ring-brand/20 focus:border-brand focus:bg-bg-base transition-colors duration-200"
                      />
                    </div>
                  )}

                  {formUnitMode !== "PIECE" && (
                    <div>
                      <label className="block text-xs font-semibold text-text-secondary mb-1.5">
                        {isMy ? "တစ်ဖာဝယ်ဈေး (MMK)" : "Buy / Box (MMK)"}
                      </label>
                      <input
                        autoComplete="off"
                        type="number"
                        inputMode="decimal"
                        min="0"
                        value={formBuyBox}
                        onChange={(e) => setFormBuyBox(e.target.value)}
                        placeholder="0"
                        className="w-full h-12 bg-bg-subtle border border-border rounded-xl px-3.5 text-sm font-bold font-mono tabular-nums text-text-primary focus:outline-none focus:ring-2 focus:ring-brand/20 focus:border-brand focus:bg-bg-base transition-colors duration-200"
                      />
                    </div>
                  )}
                </div>
              </div>

              <div className="pt-3 border-t border-border/60 space-y-3">
                <div className="flex items-center gap-2">
                  <div className="w-7 h-7 rounded-lg bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                    <TagIcon className="w-4 h-4" />
                  </div>
                  <span className="text-xs font-bold text-text-primary uppercase tracking-wider">
                    {isMy ? "ရောင်းဈေး သတ်မှတ်ချက်" : "Selling Prices"}
                  </span>
                </div>

                <div className={`grid ${formUnitMode === "BOTH" ? "grid-cols-2" : "grid-cols-1"} gap-3`}>
                  {formUnitMode !== "BOX" && (
                    <div>
                      <label className="block text-xs font-semibold text-text-secondary mb-1.5">
                        {isMy ? "တစ်ခုရောင်းဈေး (MMK)" : "Price / Pc (MMK)"}
                      </label>
                      <input
                        autoComplete="off"
                        type="number"
                        inputMode="decimal"
                        min="0"
                        value={formSellPiece}
                        onChange={(e) => setFormSellPiece(e.target.value)}
                        placeholder="0"
                        className="w-full h-12 bg-bg-subtle border border-border rounded-xl px-3.5 text-sm font-bold font-mono tabular-nums text-text-primary focus:outline-none focus:ring-2 focus:ring-brand/20 focus:border-brand focus:bg-bg-base transition-colors duration-200"
                      />
                    </div>
                  )}

                  {formUnitMode !== "PIECE" && (
                    <div>
                      <label className="block text-xs font-semibold text-text-secondary mb-1.5">
                        {isMy ? "တစ်ဖာရောင်းဈေး (MMK)" : "Price / Box (MMK)"}
                      </label>
                      <input
                        autoComplete="off"
                        type="number"
                        inputMode="decimal"
                        min="0"
                        value={formSellBox}
                        onChange={(e) => setFormSellBox(e.target.value)}
                        placeholder="0"
                        className="w-full h-12 bg-bg-subtle border border-border rounded-xl px-3.5 text-sm font-bold font-mono tabular-nums text-text-primary focus:outline-none focus:ring-2 focus:ring-brand/20 focus:border-brand focus:bg-bg-base transition-colors duration-200"
                      />
                    </div>
                  )}
                </div>
              </div>
            </section>

            {/* SECTION 3: ON HAND QUANTITY (48px h-12 Steppers) */}
            <section className="bg-bg-base border-y border-border/70 px-4 py-4 space-y-3.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <div className="w-7 h-7 rounded-lg bg-amber-500/10 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
                    <PackageIcon className="w-4 h-4" />
                  </div>
                  <span className="text-xs font-bold text-text-primary uppercase tracking-wider">
                    {isMy ? "လက်ကျန်အရေအတွက်" : "On Hand Quantity"}
                  </span>
                </div>
                {!isAdminUser && (
                  <span className="text-[11px] text-text-muted">
                    {isMy ? "Admin သာ ပြင်နိုင်သည် — Stock In သုံးပါ" : "Admin only — use Stock In"}
                  </span>
                )}
              </div>

              {stockConflict && (
                <GroceryStockConflictBanner
                  conflict={stockConflict}
                  lang={lang}
                  onAcceptVersion={(nextVer, nextStart) => {
                    setStockVersion(nextVer);
                    setStockStartUnits(nextStart);
                    setCountStartedAt(new Date().toISOString());
                    setStockConflict(null);
                  }}
                />
              )}
              <div className={`grid ${formUnitMode === "BOTH" ? "grid-cols-2" : "grid-cols-1"} gap-3 ${!isAdminUser ? "opacity-60" : ""}`}>
                {/* Box on Hand Stepper */}
                {formUnitMode !== "PIECE" && (
                  <div>
                    <label className="block text-xs font-semibold text-text-secondary mb-1.5">
                      {isMy ? "ဖာ အရေအတွက်" : "Boxes on Hand"}
                    </label>
                    <div className="flex items-center bg-bg-subtle border border-border rounded-xl p-0.5 h-12">
                      <button
                        type="button"
                        disabled={!isAdminUser}
                        aria-label={isMy ? "ဖာ ၁ ဖာလျှော့မည်" : "Decrease boxes"}
                        onClick={() => handleStepOnHand("box", -1)}
                        className="w-11 h-full rounded-lg text-text-primary hover:bg-bg-base font-bold text-lg flex items-center justify-center shrink-0 active:scale-95 transition-transform touch-manipulation cursor-pointer disabled:cursor-not-allowed"
                      >
                        −
                      </button>
                      <input
                        autoComplete="off"
                        type="number"
                        inputMode="numeric"
                        disabled={!isAdminUser}
                        min={Number(editingProduct?.boxes_in_stock ?? 0) < 0 ? undefined : 0}
                        value={formBoxesOnHand}
                        onChange={(e) => setFormBoxesOnHand(e.target.value)}
                        className="w-full min-w-0 h-full text-center bg-transparent border-none text-sm font-bold font-mono tabular-nums text-text-primary focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={!isAdminUser}
                        aria-label={isMy ? "ဖာ ၁ ဖာတိုးမည်" : "Increase boxes"}
                        onClick={() => handleStepOnHand("box", 1)}
                        className="w-11 h-full rounded-lg bg-brand/10 text-brand hover:bg-brand/15 font-bold text-lg flex items-center justify-center shrink-0 active:scale-95 transition-transform touch-manipulation cursor-pointer disabled:cursor-not-allowed"
                      >
                        +
                      </button>
                    </div>
                  </div>
                )}

                {/* Piece on Hand Stepper */}
                {formUnitMode !== "BOX" && (
                  <div>
                    <label className="block text-xs font-semibold text-text-secondary mb-1.5">
                      {isMy ? "ခု အရေအတွက်" : "Pcs on Hand"}
                    </label>
                    <div className="flex items-center bg-bg-subtle border border-border rounded-xl p-0.5 h-12">
                      <button
                        type="button"
                        disabled={!isAdminUser}
                        aria-label={isMy ? "ခု ၁ ခုလျှော့မည်" : "Decrease pieces"}
                        onClick={() => handleStepOnHand("piece", -1)}
                        className="w-11 h-full rounded-lg text-text-primary hover:bg-bg-base font-bold text-lg flex items-center justify-center shrink-0 active:scale-95 transition-transform touch-manipulation cursor-pointer disabled:cursor-not-allowed"
                      >
                        −
                      </button>
                      <input
                        autoComplete="off"
                        type="number"
                        inputMode="numeric"
                        disabled={!isAdminUser}
                        min={Number(editingProduct?.pieces_in_stock ?? 0) < 0 ? undefined : 0}
                        value={formPiecesOnHand}
                        onChange={(e) => setFormPiecesOnHand(e.target.value)}
                        className="w-full min-w-0 h-full text-center bg-transparent border-none text-sm font-bold font-mono tabular-nums text-text-primary focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={!isAdminUser}
                        aria-label={isMy ? "ခု ၁ ခုတိုးမည်" : "Increase pieces"}
                        onClick={() => handleStepOnHand("piece", 1)}
                        className="w-11 h-full rounded-lg bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/15 font-bold text-lg flex items-center justify-center shrink-0 active:scale-95 transition-transform touch-manipulation cursor-pointer disabled:cursor-not-allowed"
                      >
                        +
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </section>

            {/* SECTION 4: MFG & EXP DATES (OPTIONAL) */}
            <section className="bg-bg-base border-y border-border/70 px-4 py-4 space-y-3">
              <div className="text-xs font-bold text-text-primary uppercase tracking-wider">
                {isMy ? "ထုတ်လုပ်ရက်နှင့် သက်တမ်းကုန်ရက် (ရွေးချယ်နိုင်သည်)" : "MFG & EXP Dates (Optional)"}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="block text-xs font-semibold text-text-secondary">
                      {isMy ? "ထုတ်လုပ်သည့်ရက်" : "MFG Date"}
                    </label>
                    {formMfgDate && (
                      <button
                        type="button"
                        aria-label="Clear MFG date"
                        onClick={() => setFormMfgDate("")}
                        className="min-w-[28px] min-h-[28px] -mr-1 rounded-lg flex items-center justify-center text-text-muted hover:text-rose-500 hover:bg-rose-500/10 cursor-pointer touch-manipulation"
                      >
                        <XIcon className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                  <input
                    type="date"
                    value={formMfgDate}
                    onChange={(e) => setFormMfgDate(e.target.value)}
                    className="w-full min-w-0 h-12 bg-bg-subtle border border-border rounded-xl px-3 text-xs font-mono font-bold tabular-nums text-text-primary focus:outline-none focus:ring-2 focus:ring-brand/20 focus:border-brand focus:bg-bg-base transition-colors duration-200"
                  />
                </div>
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="block text-xs font-semibold text-text-secondary">
                      {isMy ? "သက်တမ်းကုန်ရက်" : "EXP Date"}
                    </label>
                    {formExpDate && (
                      <button
                        type="button"
                        aria-label="Clear EXP date"
                        onClick={() => setFormExpDate("")}
                        className="min-w-[28px] min-h-[28px] -mr-1 rounded-lg flex items-center justify-center text-text-muted hover:text-rose-500 hover:bg-rose-500/10 cursor-pointer touch-manipulation"
                      >
                        <XIcon className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                  <input
                    type="date"
                    value={formExpDate}
                    onChange={(e) => setFormExpDate(e.target.value)}
                    className={`w-full min-w-0 h-12 bg-bg-subtle border rounded-xl px-3 text-xs font-mono font-bold tabular-nums text-text-primary focus:outline-none focus:ring-2 focus:bg-bg-base transition-colors duration-200 ${
                      isEditDateInvalid
                        ? "border-rose-500 focus:border-rose-500 focus:ring-rose-500/20"
                        : "border-border focus:border-brand focus:ring-brand/20"
                    }`}
                  />
                </div>
              </div>
              {isEditDateInvalid && (
                <p className="text-xs font-semibold text-rose-600 dark:text-rose-400">
                  {isMy
                    ? "သက်တမ်းကုန်ဆုံးရက်သည် ထုတ်လုပ်ရက်ထက် နောက်ကျရပါမည်"
                    : "Expire date must be on or after manufacture date."}
                </p>
              )}
            </section>

            {editingProduct?.id && (
              <div className="px-4 pt-1 pb-2">
                <button
                  type="button"
                  onClick={() => {
                    setDeleteConfirmText("");
                    setIsDeleteModalOpen(true);
                  }}
                  disabled={isSaving}
                  className="w-full min-h-[48px] py-3 rounded-2xl border border-rose-500/25 bg-rose-500/10 text-rose-600 dark:text-rose-400 text-sm font-bold flex items-center justify-center gap-2 hover:bg-rose-500/15 active:scale-[0.99] transition-colors disabled:opacity-50 cursor-pointer touch-manipulation"
                >
                  <TrashIcon className="w-4 h-4" />
                  <span>{isMy ? "ကုန်ပစ္စည်း ဖျက်မည်" : "Delete Product"}</span>
                </button>
              </div>
            )}
          </div>

          {/* Thumb-Zone Sticky Actions Bar (Safe-Area Aligned when Full-Screen) */}
          <div
            className="px-3.5 pt-3 bg-bg-base border-t border-border shrink-0 grid grid-cols-2 gap-2.5 shadow-lg z-20"
            style={{
              paddingBottom: onFullScreenChange
                ? "max(14px, env(safe-area-inset-bottom))"
                : "calc(64px + max(14px, env(safe-area-inset-bottom)))",
            }}
          >
            <MobileButton
              variant="secondary"
              size="lg"
              fullWidth
              className="min-h-[48px]"
              onClick={handleCloseEdit}
            >
              {isMy ? "ပယ်ဖျက်မည်" : "Cancel"}
            </MobileButton>
            <MobileButton
              variant="primary"
              size="lg"
              type="submit"
              fullWidth
              className="min-h-[48px]"
              disabled={isSaving || isEditDateInvalid}
            >
              {isSaving
                ? (isMy ? "သိမ်းဆည်းနေသည်..." : "Saving...")
                : (isMy ? "သိမ်းဆည်းမည်" : "Save Product")}
            </MobileButton>
          </div>
        </form>

        {/* Delete Confirmation Modal (Requires typing "delete") */}
        {isDeleteModalOpen && (
          <div
            className="fixed inset-0 z-50 bg-black/60 backdrop-blur-2xs flex items-center justify-center p-4 animate-fade-in"
            onClick={() => setIsDeleteModalOpen(false)}
          >
            <div
              className="w-full max-w-sm bg-bg-base border border-border rounded-2xl p-5 space-y-4 shadow-2xl animate-scale-in"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-xl bg-rose-500/10 text-rose-600 flex items-center justify-center shrink-0">
                    <TrashIcon className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-text-primary">
                      {isMy ? "ကုန်ပစ္စည်း ဖျက်ရန် အတည်ပြုပါ" : "Confirm Delete Product"}
                    </h3>
                    <p className="text-xs text-text-muted mt-0.5 truncate max-w-[200px]">
                      {formName.trim() || editingProduct?.name}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  aria-label="Close"
                  onClick={() => setIsDeleteModalOpen(false)}
                  className="min-w-[40px] min-h-[40px] -mt-1 -mr-1 rounded-xl flex items-center justify-center text-text-muted hover:text-text-primary hover:bg-bg-subtle cursor-pointer touch-manipulation"
                >
                  <XIcon className="w-4 h-4" />
                </button>
              </div>

              <p className="text-xs text-text-secondary leading-relaxed">
                {isMy
                  ? "အရောင်းနှင့် အဝယ်မှတ်တမ်းဟောင်းများ ပျက်စီးမည်မဟုတ်ဘဲ နောက်ပိုင်းတွင် ပြန်လည်ထည့်သွင်းနိုင်ပါသည်။ ဖျက်ရန် အောက်တွင် \"delete\" ဟု ရိုက်ထည့်ပါ -"
                  : "Historical sales and purchase records will be preserved, and you can restore this product anytime. Type \"delete\" below to confirm:"}
              </p>

              <input
                autoComplete="off"
                type="text"
                value={deleteConfirmText}
                onChange={(e) => setDeleteConfirmText(e.target.value)}
                placeholder="delete"
                autoFocus
                className="w-full h-12 bg-bg-subtle border border-border rounded-xl px-3.5 text-sm font-mono font-bold text-text-primary focus:outline-none focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500"
              />

              <div className="grid grid-cols-2 gap-2.5">
                <MobileButton
                  type="button"
                  variant="secondary"
                  size="lg"
                  fullWidth
                  className="min-h-[48px]"
                  onClick={() => setIsDeleteModalOpen(false)}
                >
                  {isMy ? "ပယ်ဖျက်မည်" : "Cancel"}
                </MobileButton>
                <button
                  type="button"
                  disabled={deleteConfirmText.trim().toLowerCase() !== "delete" || isSaving}
                  onClick={handleDeleteProduct}
                  className="min-h-[48px] py-2.5 px-4 rounded-xl bg-rose-600 text-white text-sm font-bold disabled:opacity-40 disabled:cursor-not-allowed hover:bg-rose-700 active:scale-95 transition cursor-pointer touch-manipulation"
                >
                  {isSaving ? (isMy ? "ဖျက်နေသည်..." : "Deleting...") : (isMy ? "ဖျက်မည်" : "Delete")}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Archived Duplicate Name Prompt Modal */}
        {archivedPromptProduct && (
          <div
            className="fixed inset-0 z-50 bg-black/60 backdrop-blur-2xs flex items-center justify-center p-4 animate-fade-in"
            onClick={() => setArchivedPromptProduct(null)}
          >
            <div
              className="w-full max-w-sm bg-bg-base border border-border rounded-2xl p-5 space-y-4 shadow-2xl animate-scale-in"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="space-y-1.5">
                <h3 className="text-sm font-bold text-text-primary">
                  {isMy ? "ဖျက်ထားသော စာရင်းထဲတွင် ရှိနေပါသည်" : "Found in Deleted List"}
                </h3>
                <p className="text-xs text-text-secondary leading-relaxed">
                  {isMy
                    ? `"${archivedPromptProduct.name}" (${archivedPromptProduct.sku_code || ""}) သည် ဖျက်ထားသောစာရင်းထဲတွင် ရှိနေပါသည်။ ယင်းကို ပြန်လည်ထည့်သွင်း (Restore) လိုပါသလား?`
                    : `"${archivedPromptProduct.name}" (${archivedPromptProduct.sku_code || ""}) is currently in the deleted list. Would you like to restore it?`}
                </p>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <MobileButton
                  type="button"
                  variant="secondary"
                  size="lg"
                  fullWidth
                  className="min-h-[48px]"
                  onClick={() => setArchivedPromptProduct(null)}
                >
                  {isMy ? "ပယ်ဖျက်မည်" : "Cancel"}
                </MobileButton>
                <MobileButton
                  type="button"
                  variant="primary"
                  size="lg"
                  fullWidth
                  className="min-h-[48px]"
                  disabled={restoringId === archivedPromptProduct.id}
                  onClick={() => handleRestoreProduct(archivedPromptProduct.id, archivedPromptProduct.name)}
                >
                  {restoringId === archivedPromptProduct.id
                    ? (isMy ? "ပြန်ထည့်နေသည်..." : "Restoring...")
                    : (isMy ? "ပြန်လည်ထည့်သွင်းမည်" : "Restore")}
                </MobileButton>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full max-w-lg mx-auto bg-bg-subtle">

      {/* 1. Top Utility Actions Bar */}
      <div className="px-3.5 py-2 border-b border-border bg-bg-base flex items-center justify-between gap-2 shrink-0 z-10">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-text-muted">
          <span className="font-mono font-bold tabular-nums px-2 py-0.5 rounded-full bg-bg-subtle border border-border text-text-primary">
            {filteredItems.length}
          </span>
          <span>{isMy ? "မျိုး" : "products"}</span>
        </div>

        <div className="flex items-center gap-2">
          {onNavigateToRecord && (
            <MobileButton
              variant="ghost"
              size="sm"
              className="min-h-[38px] text-brand hover:bg-brand/10 font-bold"
              icon={<HistoryIcon className="w-3.5 h-3.5" />}
              onClick={() => onNavigateToRecord("changes")}
            >
              {isMy ? "မှတ်တမ်း" : "History"}
            </MobileButton>
          )}

          <MobileButton
            variant="primary"
            size="sm"
            className="min-h-[38px] px-3.5 rounded-xl"
            onClick={() => handleOpenEdit()}
            icon={<PlusIcon className="w-3.5 h-3.5" />}
          >
            {isMy ? "ပစ္စည်းထည့်မည်" : "Add Product"}
          </MobileButton>
        </div>
      </div>

      {/* 2. Top Search & Dual Filter Strips */}
      <div className="p-3 bg-bg-base border-b border-border space-y-2.5 shrink-0 z-10 shadow-2xs">
        {/* Search Input Bar (44px) */}
        <div className="relative flex items-center">
          <input
            autoComplete="off"
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={isMy ? "ကုန်ပစ္စည်း အမည် သို့မဟုတ် ကုဒ်ဖြင့် ရှာပါ..." : "Search product name or code..."}
            className="w-full h-11 min-h-[44px] bg-bg-subtle border border-border rounded-xl pl-10 pr-11 text-sm font-semibold text-text-primary placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-brand/20 focus:border-brand focus:bg-bg-base transition-colors duration-200"
          />
          <SearchIcon className="w-4 h-4 text-text-muted absolute left-3.5 pointer-events-none" />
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

        {/* Category Filter Pills */}
        <div
          className="flex gap-2 overflow-x-auto no-scrollbar -mx-3 px-3 pb-0.5"
          style={{ scrollbarWidth: "none" }}
        >
          <MobileButton
            variant="pill"
            size="sm"
            active={selectedCategory === "ALL"}
            onClick={() => setSelectedCategory("ALL")}
            className="min-h-[36px] rounded-full px-3.5"
          >
            {isMy ? "အားလုံး" : "All"}
          </MobileButton>

          {categoryNames.map((cat) => (
            <MobileButton
              key={cat}
              variant="pill"
              size="sm"
              active={selectedCategory === cat}
              onClick={() => setSelectedCategory(cat)}
              className="min-h-[36px] rounded-full px-3.5"
            >
              {cat}
            </MobileButton>
          ))}
        </div>

        {/* Status Filter Pills with Live Counts */}
        <div
          className="flex items-center gap-2 text-xs font-semibold select-none overflow-x-auto no-scrollbar -mx-3 px-3 pb-0.5"
          style={{ scrollbarWidth: "none" }}
        >
          <MobileButton
            variant="pill"
            size="sm"
            active={statusFilter === "ALL"}
            onClick={() => setStatusFilter("ALL")}
            className="min-h-[36px] rounded-full px-3"
          >
            {isMy ? "အားလုံး" : "All Stock"}
          </MobileButton>

          <MobileButton
            variant="pill"
            size="sm"
            active={statusFilter === "LOW"}
            onClick={() => setStatusFilter("LOW")}
            className="min-h-[36px] rounded-full px-3 tabular-nums"
          >
            {isMy ? "လက်ကျန်နည်း" : "Low Stock"}{statusCounts.low > 0 ? ` (${statusCounts.low})` : ""}
          </MobileButton>

          <MobileButton
            variant="pill"
            size="sm"
            active={statusFilter === "OUT"}
            onClick={() => setStatusFilter("OUT")}
            className="min-h-[36px] rounded-full px-3 tabular-nums"
          >
            {isMy ? "ကုန်နေပါသည်" : "Out of Stock"}{statusCounts.out > 0 ? ` (${statusCounts.out})` : ""}
          </MobileButton>

          <MobileButton
            variant="pill"
            size="sm"
            active={statusFilter === "EXPIRING"}
            onClick={() => setStatusFilter("EXPIRING")}
            className="min-h-[36px] rounded-full px-3 tabular-nums"
          >
            {isMy ? "သက်တမ်းနီး" : "Expiring Soon"}{statusCounts.expiring > 0 ? ` (${statusCounts.expiring})` : ""}
          </MobileButton>

          <MobileButton
            variant="pill"
            size="sm"
            active={statusFilter === "EXPIRED"}
            onClick={() => setStatusFilter("EXPIRED")}
            className="min-h-[36px] rounded-full px-3 tabular-nums"
          >
            {isMy ? "သက်တမ်းလွန်" : "Expired"}{statusCounts.expired > 0 ? ` (${statusCounts.expired})` : ""}
          </MobileButton>
        </div>
      </div>

      {/* 3. Product Stock List (Full-Bleed Divided List) */}
      <div className="flex-1 overflow-y-auto overscroll-y-contain pb-28">
        {filteredItems.length === 0 ? (
          <div className="m-3.5 py-12 px-4 rounded-2xl border border-dashed border-border-strong/70 bg-bg-base/70 text-center space-y-2">
            <div className="w-11 h-11 rounded-2xl bg-bg-subtle border border-border mx-auto flex items-center justify-center text-text-muted shadow-2xs">
              <PackageIcon className="w-5 h-5" />
            </div>
            <p className="text-sm font-bold text-text-primary">
              {isMy ? "ကိုက်ညီသော ကုန်ပစ္စည်း မရှိပါ" : "No products found"}
            </p>
            <p className="text-xs text-text-muted">
              {isMy ? "ရှာဖွေမှုစကားလုံး သို့မဟုတ် စစ်ထုတ်မှုများကို ပြောင်းလဲကြည့်ပါ" : "Try changing category or search query."}
            </p>
          </div>
        ) : (
          <div className="bg-bg-base border-y border-border/70 divide-y divide-border/70">
          {filteredItems.map((item) => {
            const isOutOfStock = item._isOutOfStock;
            const isLow = item._isLowStock;
            const exp = item._exp;

            return (
              <div
                key={item.id}
                onClick={() => handleOpenDetail(item)}
                className="px-3.5 py-3 hover:bg-bg-subtle/40 active:bg-bg-subtle/70 flex items-start justify-between gap-3 cursor-pointer transition-colors duration-150 group animate-fade-in touch-manipulation"
              >
                {/* Visual Product Thumbnail */}
                <div className="w-14 h-14 rounded-xl bg-bg-subtle border border-border flex items-center justify-center shrink-0 overflow-hidden text-text-muted shadow-2xs">
                  {item.image_url ? (
                    <img
                      src={resolveGroceryImageUrl(item.image_url)}
                      alt={item.name}
                      className="w-full h-full object-cover"
                      onError={(e) => {
                        (e.currentTarget as HTMLElement).style.display = "none";
                      }}
                    />
                  ) : (
                    <TagIcon className="w-6 h-6 text-text-muted" />
                  )}
                </div>

                {/* Product Metadata */}
                <div className="min-w-0 flex-1 space-y-1.5">
                  {/* 1. Name */}
                  <h3 className="text-sm font-bold text-text-primary line-clamp-2 leading-[1.7] py-0.5 group-hover:text-brand transition-colors">
                    {item.name}
                  </h3>

                  {/* 2. Stock on Hand + Status Pill */}
                  <div className="flex items-center flex-wrap gap-2">
                    {item.unit_mode !== "PIECE" && (
                      <span className="text-sm font-bold font-mono tabular-nums text-text-primary tracking-tight">
                        {item.boxes_in_stock} <span className="text-xs font-semibold text-text-muted">{isMy ? "ဖာ" : "Boxes"}</span>
                      </span>
                    )}
                    {item.unit_mode !== "BOX" && (
                      <span className="text-sm font-bold font-mono tabular-nums text-text-primary tracking-tight">
                        {item.pieces_in_stock} <span className="text-xs font-semibold text-text-muted">{isMy ? "ခု" : "Pcs"}</span>
                      </span>
                    )}
                    {isOutOfStock ? (
                      <span className="px-2 py-0.5 rounded-md bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/20 text-[11px] font-bold font-sans">
                        {isMy ? "ကုန်နေပါသည်" : "Out of Stock"}
                      </span>
                    ) : isLow ? (
                      <span className="px-2 py-0.5 rounded-md bg-amber-500/10 text-amber-700 dark:text-amber-300 border border-amber-500/20 text-[11px] font-bold font-sans">
                        {isMy ? "လက်ကျန်နည်း" : "Low Stock"}
                      </span>
                    ) : null}
                  </div>

                  {/* 3. Earliest EXP */}
                  <div className="text-xs font-mono tabular-nums text-text-muted flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="whitespace-nowrap">
                      {isMy ? "အစောဆုံး သက်တမ်းကုန်" : "Earliest EXP"}:{" "}
                      <strong className="text-text-secondary font-semibold">
                        {exp.days < 999 ? exp.dateFormatted : (isMy ? "မရှိပါ" : "No EXP")}
                      </strong>
                    </span>
                    {(exp.status === "expired" || exp.status === "expiring") && (
                      <span
                        className={`whitespace-nowrap font-semibold font-sans px-1.5 py-0.5 rounded-md border text-[11px] ${
                          exp.status === "expired"
                            ? "bg-rose-500/10 text-rose-600 dark:text-rose-400 border-rose-500/20"
                            : "bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/20"
                        }`}
                      >
                        {exp.status === "expired"
                          ? isMy ? "သက်တမ်းလွန်" : "Expired"
                          : isMy ? "သက်တမ်းနီး" : "Expiring Soon"}
                      </span>
                    )}
                  </div>
                </div>

                {/* Right Column: 44x44 Edit Icon Button */}
                <div className="shrink-0 self-center">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleOpenEdit(item);
                    }}
                    title={isMy ? "ပြင်ဆင်မည်" : "Edit"}
                    aria-label={isMy ? `${item.name} ပြင်ဆင်မည်` : `Edit ${item.name}`}
                    className="min-w-[44px] min-h-[44px] -mr-1.5 rounded-xl flex items-center justify-center text-text-muted hover:text-brand hover:bg-brand/10 active:scale-90 transition-colors cursor-pointer touch-manipulation"
                  >
                    <EditIcon className="w-4 h-4" />
                  </button>
                </div>
              </div>
            );
          })}
          </div>
        )}
      </div>

      {/* 4. Slide-Up Detail Sheet */}
      {selectedItem && (
        <div
          className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs z-50 flex flex-col justify-end animate-fade-in"
          onClick={handleCloseDetail}
        >
          <div
            className="bg-bg-base rounded-t-3xl shadow-2xl border-t border-border max-h-[88vh] flex flex-col max-w-lg mx-auto w-full animate-slide-up"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Mobile Bottom-Sheet Drag Handle */}
            <div className="pt-2.5 pb-1 flex justify-center shrink-0">
              <div className="w-10 h-1 rounded-full bg-border-strong/70" />
            </div>

            {/* Header with Product Image / Icon & 44px Close Button */}
            <div className="px-4 pb-3.5 pt-1 flex items-start gap-3.5 border-b border-border shrink-0">
              <div className="w-14 h-14 rounded-2xl bg-bg-subtle border border-border flex items-center justify-center shrink-0 overflow-hidden shadow-2xs">
                {selectedItem.image_url ? (
                  <img
                    src={resolveGroceryImageUrl(selectedItem.image_url)}
                    alt={selectedItem.name}
                    className="w-full h-full object-cover"
                    onError={(e) => {
                      (e.currentTarget as HTMLElement).style.display = "none";
                    }}
                  />
                ) : (
                  <TagIcon className="w-7 h-7 text-text-muted" />
                )}
              </div>

              <div className="flex-1 min-w-0">
                <h2 className="text-base font-bold text-text-primary leading-snug">
                  {selectedItem.name}
                </h2>
                <div className="flex items-center flex-wrap gap-1.5 text-xs mt-1 text-text-muted">
                  <span className="font-mono font-bold text-brand bg-brand/10 border border-brand/20 px-1.5 py-0.5 rounded-md text-[11px]">
                    {selectedItem.stock_code}
                  </span>
                  <span className="font-medium text-text-secondary bg-bg-subtle border border-border px-1.5 py-0.5 rounded-md text-[11px]">
                    {selectedItem.category_name || (isMy ? "အမျိုးအစား မရှိ" : "Uncategorized")}
                  </span>
                </div>
              </div>

              <button
                type="button"
                aria-label="Close"
                onClick={handleCloseDetail}
                className="min-w-[44px] min-h-[44px] -mt-1 -mr-1.5 rounded-full flex items-center justify-center text-text-muted hover:text-text-primary hover:bg-bg-subtle active:scale-90 transition-transform cursor-pointer touch-manipulation shrink-0"
              >
                <XIcon className="w-5 h-5" />
              </button>
            </div>

            {/* Scrollable Detail Rows */}
            <div className="p-4 overflow-y-auto overscroll-y-contain space-y-3 text-xs flex-1">

              {/* Row 1: Current Stock */}
              <div className="flex items-center justify-between">
                <span className="text-text-secondary font-medium">
                  {isMy ? "လက်ကျန်" : "Current Stock"}
                </span>
                <span className="font-bold text-text-primary text-sm font-mono tabular-nums">
                  {selectedItem.boxes_in_stock} {isMy ? "ဖာ" : "Boxes"} · {selectedItem.pieces_in_stock} {isMy ? "ခု" : "Pcs"}
                </span>
              </div>

              <div className="border-t border-border"></div>

              {/* Row 2: Packaging Unit Specification */}
              <div className="flex items-center justify-between">
                <span className="text-text-secondary font-medium">
                  {isMy ? "ထုပ်ပိုးမှု" : "Pcs in 1 Box"}
                </span>
                <span className="font-bold text-text-primary font-mono tabular-nums">
                  {selectedItem.units_per_box} {isMy ? "ခု / ဖာ" : "pcs in 1 box"}
                </span>
              </div>

              <div className="border-t border-border"></div>

              {/* Row 3: Stock Level with ! Inline Expand Trigger */}
              <div>
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5">
                    <span className="text-text-secondary font-medium">
                      {isMy ? "လက်ကျန်အဆင့်" : "Stock Level"}
                    </span>
                    <button
                      type="button"
                      onClick={() => setIsStockRuleOpen((prev) => !prev)}
                      className="w-6 h-6 rounded-full bg-bg-subtle border border-border hover:border-brand/40 text-text-muted hover:text-text-primary flex items-center justify-center text-xs font-bold font-mono transition active:scale-90 cursor-pointer touch-manipulation"
                      title="Toggle rule explanation"
                    >
                      !
                    </button>
                  </div>

                  <div>
                    {selectedItem.total_units <= 0 ? (
                      <span className="px-2 py-0.5 rounded-md font-bold text-xs bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/20">
                        {isMy ? "ကုန်နေပါသည်" : "Out of Stock"}
                      </span>
                    ) : isLowStockItem(selectedItem.total_units, selectedItem.units_per_box, LOW_STOCK_BOX_THRESHOLD) ? (
                      <span className="px-2 py-0.5 rounded-md font-bold text-xs bg-amber-500/10 text-amber-700 dark:text-amber-300 border border-amber-500/20">
                        {isMy ? "လက်ကျန်နည်း" : "Low Stock"}
                      </span>
                    ) : (
                      <span className="px-2 py-0.5 rounded-md font-bold text-xs bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/20">
                        {isMy ? "လုံလောက်" : "Healthy"}
                      </span>
                    )}
                  </div>
                </div>

                {isStockRuleOpen && (
                  <div className="mt-2 p-3 rounded-xl bg-bg-subtle border border-border text-xs text-text-secondary space-y-1.5">
                    <div className="flex items-start gap-1.5">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 mt-1.5 shrink-0"></span>
                      <div>
                        <span className="font-bold text-text-primary">{isMy ? "လုံလောက်:" : "Sufficient:"}</span>{" "}
                        {isMy ? "၂ ဖာအထက် ကျန်ရှိသည်။ ပုံမှန်အခြေအနေ။" : "More than 2 boxes in stock. Inventory is healthy."}
                      </div>
                    </div>
                    <div className="flex items-start gap-1.5">
                      <span className="w-1.5 h-1.5 rounded-full bg-amber-500 mt-1.5 shrink-0"></span>
                      <div>
                        <span className="font-bold text-amber-700 dark:text-amber-300">{isMy ? "လက်ကျန်နည်း:" : "Low Stock:"}</span>{" "}
                        {isMy ? "၂ ဖာ သို့မဟုတ် ထို့ထက်နည်းပါက အဝယ်စာရင်း ထည့်သင့်သည်။" : "2 boxes or fewer remaining. Stock-in recommended soon."}
                      </div>
                    </div>
                    <div className="flex items-start gap-1.5">
                      <span className="w-1.5 h-1.5 rounded-full bg-rose-500 mt-1.5 shrink-0"></span>
                      <div>
                        <span className="font-bold text-rose-600 dark:text-rose-400">{isMy ? "ကုန်နေပါသည်:" : "Out of Stock:"}</span>{" "}
                        {isMy ? "လက်ကျန် ၀ ဖြစ်နေသဖြင့် ချက်ချင်း အဝယ်လိုပါသည်။" : "0 boxes and 0 pieces remaining. Urgent reorder required."}
                      </div>
                    </div>
                  </div>
                )}
              </div>

              <div className="border-t border-border"></div>

              {/* Row 4: Earliest Expiry with ! Inline Expand Trigger & Batches Toggle */}
              <div>
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5">
                    <span className="text-text-secondary font-medium">
                      {isMy ? "သက်တမ်းကုန်ရက်" : "Earliest Expiry (EXP)"}
                    </span>
                    <button
                      type="button"
                      onClick={() => setIsExpiryRuleOpen((prev) => !prev)}
                      className="w-6 h-6 rounded-full bg-bg-subtle border border-border hover:border-brand/40 text-text-muted hover:text-text-primary flex items-center justify-center text-xs font-bold font-mono transition active:scale-90 cursor-pointer touch-manipulation"
                      title="Toggle rule explanation"
                    >
                      !
                    </button>
                  </div>

                  <div className="text-right">
                    <span className="font-mono font-bold tabular-nums text-text-primary block">
                      {selectedItem.expire_date || (isMy ? "မရှိပါ" : "N/A")}
                    </span>
                    {selectedItem.expire_date && (
                      <span
                        className={`text-xs font-semibold tabular-nums ${
                          getExpStatus(selectedItem.expire_date).status === "expired"
                            ? "text-rose-600 dark:text-rose-400"
                            : getExpStatus(selectedItem.expire_date).status === "expiring"
                            ? "text-amber-700 dark:text-amber-300"
                            : "text-text-muted"
                        }`}
                      >
                        {getExpStatus(selectedItem.expire_date).status === "expired"
                          ? (isMy ? "သက်တမ်းလွန်ပြီးပါပြီ" : "Expired")
                          : `${getExpStatus(selectedItem.expire_date).days} ${isMy ? "ရက်ကျန်" : "Days Left"}`}
                      </span>
                    )}
                  </div>
                </div>

                {isExpiryRuleOpen && (
                  <div className="mt-2 p-3 rounded-xl bg-bg-subtle border border-border text-xs text-text-secondary space-y-1.5">
                    <div className="flex items-start gap-1.5">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-600 mt-1.5 shrink-0"></span>
                      <div>
                        <span className="font-bold text-text-primary">{isMy ? "ကောင်း:" : "Good:"}</span>{" "}
                        {isMy ? "ရက်ပေါင်း ၃၀ အထက် သက်တမ်းကျန်ရှိသည်။" : "More than 30 days remaining."}
                      </div>
                    </div>
                    <div className="flex items-start gap-1.5">
                      <span className="w-1.5 h-1.5 rounded-full bg-amber-500 mt-1.5 shrink-0"></span>
                      <div>
                        <span className="font-bold text-amber-700 dark:text-amber-300">{isMy ? "သက်တမ်းနီး:" : "Expiring Soon:"}</span>{" "}
                        {isMy ? "ရက်ပေါင်း ၃၀ အတွင်း သက်တမ်းကုန်မည်။ ဦးစားပေးရောင်းချပါ။" : "Within 30 days of expiration. Prioritize selling or discount."}
                      </div>
                    </div>
                    <div className="flex items-start gap-1.5">
                      <span className="w-1.5 h-1.5 rounded-full bg-rose-500 mt-1.5 shrink-0"></span>
                      <div>
                        <span className="font-bold text-rose-600 dark:text-rose-400">{isMy ? "သက်တမ်းလွန်:" : "Expired:"}</span>{" "}
                        {isMy ? "သက်တမ်းလွန်သွားသဖြင့် ရောင်းချခြင်းမပြုဘဲ စင်မှဖယ်ရှားပါ။" : "Past expiration date. Do not sell; remove from shelves."}
                      </div>
                    </div>
                    <div className="pt-1 border-t border-border/50 text-[11px] text-text-muted">
                      * {isMy ? "အဝယ်စာရင်းမှတ်တမ်းများအရ ခန့်မှန်းရက်ဖြစ်ပြီး ဆိုင်စင်ပေါ်ရှိ ပစ္စည်းအစစ်ကို အခြေခံစစ်ဆေးပါ။" : "Estimated from recorded stock-in batches. Shelf batches may vary by customer pickup order; for reference only."}
                    </div>
                  </div>
                )}

                {/* Recent Purchase Batches Toggle */}
                <div className="mt-2.5 flex items-center justify-between">
                  <button
                    type="button"
                    onClick={() => setIsBatchesOpen((prev) => !prev)}
                    className="min-h-[36px] text-xs font-bold text-brand hover:underline flex items-center gap-1 active:scale-95 transition cursor-pointer touch-manipulation"
                  >
                    <span>
                      {isMy
                        ? `မကြာသေးမီ အဝယ်အသုတ်များ (${productBatches.length})`
                        : `Recent Purchase Batches (${productBatches.length})`}
                    </span>
                    <svg
                      className={`w-3.5 h-3.5 transition-transform duration-200 ${isBatchesOpen ? "rotate-180" : ""}`}
                      fill="none"
                      stroke="currentColor"
                      viewBox="0 0 24 24"
                    >
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                    </svg>
                  </button>

                  {onNavigateToRecord && (
                    <MobileButton
                      variant="ghost"
                      size="sm"
                      className="min-h-[36px] text-brand hover:bg-brand/10 font-bold"
                      icon={<HistoryIcon className="w-3.5 h-3.5" />}
                      onClick={() => onNavigateToRecord("stockIn")}
                    >
                      {isMy ? "မှတ်တမ်း" : "History"}
                    </MobileButton>
                  )}
                </div>

                {isBatchesOpen && (
                  <div className="mt-2 pt-2 border-t border-dashed border-border space-y-1.5">
                    {productBatches.length === 0 ? (
                      <div className="text-xs text-text-muted italic py-1">
                        {isMy ? "ဤပစ္စည်းအတွက် အဝယ်မှတ်တမ်း မရှိသေးပါ" : "No purchase history for this product."}
                      </div>
                    ) : (
                      <>
                        {productBatches.slice(0, 3).map((b: any, idx: number) => {
                          const bExp = getExpStatus(b.expire_date);
                          return (
                            <div
                              key={idx}
                              className="flex items-center justify-between text-xs py-1.5 border-b border-border last:border-b-0"
                            >
                              <div>
                                <span className="font-mono text-text-primary font-semibold tabular-nums">
                                  {b.id ? formatGroceryPurchaseNo(b.id, b.purchase_date) : b.purchase_date || "N/A"}
                                </span>
                                <span className="text-text-muted text-xs ml-1.5 font-mono tabular-nums">
                                  ({b.boxes_qty || 0} Box · {b.pieces_qty || 0} Pc)
                                </span>
                              </div>
                              <div>
                                {bExp.status === "expired" ? (
                                  <span className="text-xs font-bold text-rose-600 dark:text-rose-400 bg-rose-500/10 px-1.5 py-0.5 rounded border border-rose-500/20">
                                    {isMy ? "သက်တမ်းလွန်" : "Expired"}
                                  </span>
                                ) : bExp.status === "expiring" ? (
                                  <span className="text-xs font-bold text-amber-700 dark:text-amber-300 bg-amber-500/10 px-1.5 py-0.5 rounded border border-amber-500/20 tabular-nums">
                                    {bExp.days}d left
                                  </span>
                                ) : (
                                  <span className="text-xs font-mono tabular-nums text-text-muted font-semibold">
                                    {b.expire_date || "No EXP"}
                                  </span>
                                )}
                              </div>
                            </div>
                          );
                        })}

                        {productBatches.length > 3 && (
                          <div className="text-xs text-text-muted pt-1 text-center font-medium">
                            +{productBatches.length - 3} {isMy ? "ဟောင်းသော အသုတ်များကို မှတ်တမ်းတွင် ကြည့်ပါ" : "older batches in History"}
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>

              <div className="border-t border-border"></div>

              {/* Row 5: Buying Prices */}
              <div className="flex items-center justify-between">
                <span className="text-text-secondary font-medium">
                  {isMy ? "ဝယ်ဈေး" : "Buying Price"}
                </span>
                <div className="text-right font-mono font-bold tabular-nums text-text-primary">
                  <span>{Math.round(selectedItem.buying_price_piece || 0).toLocaleString()} MMK / {isMy ? "ခု" : "pc"}</span>
                  <span className="text-border mx-1">·</span>
                  <span>{Math.round(selectedItem.buying_price_box || 0).toLocaleString()} MMK / {isMy ? "ဖာ" : "box"}</span>
                </div>
              </div>

              <div className="border-t border-border"></div>

              {/* Row 6: Selling Prices */}
              <div className="flex items-center justify-between">
                <span className="text-text-secondary font-medium">
                  {isMy ? "ရောင်းဈေး" : "Selling Price"}
                </span>
                <div className="text-right font-mono font-bold tabular-nums text-text-primary">
                  <span>{selectedItem.selling_price_piece.toLocaleString()} MMK / {isMy ? "ခု" : "pc"}</span>
                  <span className="text-border mx-1">·</span>
                  <span>{selectedItem.selling_price_box.toLocaleString()} MMK / {isMy ? "ဖာ" : "box"}</span>
                </div>
              </div>

            </div>

            {/* Thumb-Zone Bottom CTA for Detail Sheet */}
            <div
              className="px-4 pt-3 bg-bg-base border-t border-border shrink-0"
              style={{ paddingBottom: "max(16px, env(safe-area-inset-bottom))" }}
            >
              <MobileButton
                variant="primary"
                size="lg"
                fullWidth
                className="min-h-[48px]"
                icon={<EditIcon className="w-4 h-4" />}
                onClick={() => {
                  const target = selectedItem;
                  handleCloseDetail();
                  handleOpenEdit(target);
                }}
              >
                {isMy ? "ကုန်ပစ္စည်း ပြင်ဆင်မည်" : "Edit Product"}
              </MobileButton>
            </div>

          </div>
        </div>
      )}

    </div>
  );
}
