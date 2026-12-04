import React, { useState, useMemo, useEffect, useRef } from "react";
import type { Session } from "@renderer/lib/auth";
import { useToast } from "@renderer/lib/useToast";
import { useUnsavedChangesWarning } from "../GroceryOrderConflict";
import { MobileButton } from "./MobileButton";
import { useMobileBackEntry } from "./useMobileNavigation";
import { MobileCategorySelect } from "./MobileCategorySelect";
import { MobileCreatableSelect } from "./MobileCreatableSelect";
import { MobilePhotoGalleryUploader } from "./MobilePhotoGalleryUploader";
import { resolveGroceryImageUrl } from "../resolveGroceryImageUrl";
import { getNextDailyOrderNo, getNextStockCode } from "../groceryNumbering";
import {
  extractGroceryErrorMessage,
  getGroceryApiBaseUrl,
  getGroceryAuthHeaders,
  getSubmissionIdempotencyKey,
  invalidateGroceryOfflineCaches,
} from "../groceryApi";
import {
  computePurchaseLineGoods,
  resolveUnitMode,
  type GroceryUnitMode,
} from "../groceryDomainMath";
import { getLocalTodayString, loadValidDraft } from "./dateUtils";
import {
  PackageIcon,
  TagIcon,
  SearchIcon,
  PlusIcon,
  CheckIcon,
  XIcon,
  TrashIcon,
  CalendarIcon,
  PencilIcon,
  ChevronLeftIcon,
  HistoryIcon,
  DollarIcon,
  TruckIcon,
} from "./mobileIcons";

export interface StockInOrderItem {
  id: string;
  productId: number | null;
  name: string;
  category: string;
  skuCode: string;
  imageUrl: string | null;
  unitsPerBox: number;
  boxes: number;
  pieces: number;
  pricePerBox: number;
  pricePerPiece: number;
  shippingCost?: number;
  sellingPriceBox?: number;
  sellingPricePiece?: number;
  sellingBoxDirty?: boolean;
  sellingPieceDirty?: boolean;
  mfgDate: string;
  expDate: string;
  lineTotal: number;
}

interface GroceryMobileStockInProps {
  session: Session | null;
  branchId: string;
  branchName?: string;
  products: any[];
  inventory?: any[];
  categories?: any[];
  suppliers: any[];
  purchasesHistory: any[];
  lang: "en" | "my";
  editingOrder?: any | null;
  onClearEditing?: () => void;
  onCancelEdit?: () => void;
  onStockInCompleted?: (scope?: "all" | "meta" | "sales" | "purchases" | "inventory" | "money") => void | Promise<void>;
  onRefreshData?: (scope?: "all" | "meta" | "sales" | "purchases" | "inventory" | "money") => void | Promise<void>;
  onNavigateToRecord?: (subTab: "sales" | "stockIn" | "changes" | "closings") => void;
  onFullScreenChange?: (isFullScreen: boolean) => void;
}

export function GroceryMobileStockIn({
  session,
  branchId,
  branchName: _branchName,
  products = [],
  inventory = [],
  categories = [],
  suppliers = [],
  purchasesHistory = [],
  lang,
  editingOrder = null,
  onClearEditing,
  onCancelEdit,
  onStockInCompleted,
  onRefreshData,
  onNavigateToRecord,
  onFullScreenChange,
}: GroceryMobileStockInProps): React.JSX.Element {
  const showToast = useToast();
  const apiBaseUrl = getGroceryApiBaseUrl();
  const submitKeyRef = useRef<{ signature: string; key: string } | null>(null);
  const isMy = lang === "my";

  const inventoryMap = useMemo(() => {
    const map = new Map<number, any>();
    inventory.forEach((inv: any) => {
      map.set(Number(inv.product_id), inv);
    });
    return map;
  }, [inventory]);

  const generateUniqueSku = (): string => {
    return getNextStockCode(products);
  };

  // Persistent Draft Cache Key scoped by branch + user (1-Hour TTL)
  const userScope = session?.user?.id || session?.user?.email || "anon";
  const DRAFT_STORAGE_KEY = `grocery_mobile_stock_in_draft_${branchId || "default"}_${userScope}`;
  const initialDraft = useMemo(
    () => (editingOrder ? null : loadValidDraft<any>(DRAFT_STORAGE_KEY)),
    [DRAFT_STORAGE_KEY, editingOrder]
  );

  // Screen Navigation: "order" (Page 1) or "product" (Page 2)
  const [activeScreen, setActiveScreen] = useState<"order" | "product">("order");
  const [editingItemId, setEditingItemId] = useState<string | null>(null);

  useEffect(() => {
    onFullScreenChange?.(activeScreen === "product");
    return () => {
      onFullScreenChange?.(false);
    };
  }, [activeScreen, onFullScreenChange]);

  // Multi-Product Inward Batch (Page 1) with 1-hour localStorage draft restoration
  const [orderItems, setOrderItems] = useState<StockInOrderItem[]>(() => {
    return Array.isArray(initialDraft?.orderItems) ? initialDraft.orderItems : [];
  });

  const [supplierName, setSupplierName] = useState<string>(() => {
    return typeof initialDraft?.supplierName === "string" ? initialDraft.supplierName : "";
  });
  const [selectedSupplier, setSelectedSupplier] = useState<{ id: number; name: string } | null>(null);

  const [purchaseDate, setPurchaseDate] = useState<string>(() => {
    return typeof initialDraft?.purchaseDate === "string" && initialDraft.purchaseDate
      ? initialDraft.purchaseDate
      : getLocalTodayString();
  });

  const purchaseNo = useMemo(() => {
    const existingOrderNos = (purchasesHistory || [])
      .map((p: any) => p.purchase_order_no || p.purchaseNo)
      .filter(Boolean);
    return getNextDailyOrderNo("P", purchaseDate, existingOrderNos);
  }, [purchasesHistory, purchaseDate]);

  const [deliveryFeeStr, setDeliveryFeeStr] = useState<string>(() => {
    return typeof initialDraft?.deliveryFeeStr === "string" ? initialDraft.deliveryFeeStr : "0";
  });

  // Batch Order Photos (Restored if draft is less than 1 hour old)
  const [orderPhotos, setOrderPhotos] = useState<string[]>(() => {
    return Array.isArray(initialDraft?.orderPhotos) ? initialDraft.orderPhotos : [];
  });

  // Automatically persist changes to localStorage (only when not editing an existing order)
  useEffect(() => {
    if (editingOrder) return;
    try {
      if (orderItems.length > 0 || supplierName.trim() || orderPhotos.length > 0 || (deliveryFeeStr && deliveryFeeStr !== "0")) {
        localStorage.setItem(
          DRAFT_STORAGE_KEY,
          JSON.stringify({
            orderItems,
            supplierName,
            purchaseDate,
            deliveryFeeStr,
            orderPhotos,
            updatedAt: Date.now(),
          })
        );
      } else {
        localStorage.removeItem(DRAFT_STORAGE_KEY);
      }
    } catch (e) {
      console.error("Failed to persist stock in draft", e);
    }
  }, [editingOrder, orderItems, supplierName, purchaseDate, deliveryFeeStr, orderPhotos, DRAFT_STORAGE_KEY]);

  const hydratedEditKeyRef = useRef<string | null>(null);
  const productsRef = useRef(products);
  productsRef.current = products;

  // Populate form once per editingOrder so catalog refreshes don't wipe in-progress edits
  useEffect(() => {
    if (!editingOrder) {
      hydratedEditKeyRef.current = null;
      setSelectedSupplier(null);
      return;
    }
    const editKey =
      editingOrder.purchaseNo ||
      (editingOrder.items || []).map((it: any) => it.id).join(",") ||
      "edit";
    if (hydratedEditKeyRef.current === editKey) return;
    hydratedEditKeyRef.current = editKey;

    setActiveScreen("order");
    const initSupName =
      editingOrder.supplier && editingOrder.supplier !== "Direct Supplier" ? editingOrder.supplier : "";
    setSupplierName(initSupName);
    const firstItemSupId = editingOrder.items?.[0]?.supplier_id;
    setSelectedSupplier(
      initSupName && typeof firstItemSupId === "number"
        ? { id: firstItemSupId, name: initSupName }
        : null
    );
    setPurchaseDate(editingOrder.date || getLocalTodayString());
    setDeliveryFeeStr(String(editingOrder.freightTotal || 0));
    setOrderPhotos(Array.isArray(editingOrder.images) ? editingOrder.images : []);

    const currentProducts = productsRef.current;
    const mappedItems: StockInOrderItem[] = (editingOrder.items || []).map((it: any, idx: number) => {
      const prod = currentProducts.find((p) => p.id === it.product_id);
      const boxes = Number(it.boxes_qty || 0);
      const pieces = Number(it.pieces_qty || 0);
      const pBox = Number(it.price_per_box || 0);
      const pPc = Number(it.price_per_piece || 0);
      const lineTotal = boxes * pBox + pieces * pPc;
      return {
        id: `edit-${it.id || idx}-${Date.now()}`,
        productId: it.product_id || null,
        name: it.product_name || prod?.name || "Product",
        category: it.category_name || prod?.category_name || "Beverages",
        skuCode: it.stock_code || prod?.sku_code || "",
        imageUrl: it.image_url || prod?.image_url || null,
        unitsPerBox: it.pieces_per_box || prod?.units_per_box || 24,
        boxes,
        pieces,
        pricePerBox: pBox,
        pricePerPiece: pPc,
        shippingCost: Number(it.freight_total || 0),
        sellingPriceBox: Number(prod?.selling_price_box ?? 0),
        sellingPricePiece: Number(prod?.selling_price_piece ?? 0),
        sellingBoxDirty: false,
        sellingPieceDirty: false,
        mfgDate: it.manufacture_date ? String(it.manufacture_date).slice(0, 10) : "",
        expDate: it.expire_date ? String(it.expire_date).slice(0, 10) : "",
        lineTotal,
      };
    });
    setOrderItems(mappedItems);
  }, [editingOrder]);

  // Page 2 Working Product Form State
  const [selectedProdId, setSelectedProdId] = useState<number | null>(null);
  const [productName, setProductName] = useState<string>("");
  const [productCategory, setProductCategory] = useState<string>("Beverages");
  const [productCode, setProductCode] = useState<string>("");
  const [productImage, setProductImage] = useState<string | null>(null);
  const [unitsPerBox, setUnitsPerBox] = useState<number>(1);
  const [selectedUnitMode, setSelectedUnitMode] = useState<GroceryUnitMode>("PIECE");
  const [prodSearch, setProdSearch] = useState<string>("");
  const [showSearchDropdown, setShowSearchDropdown] = useState<boolean>(false);

  const [mfgDate, setMfgDate] = useState<string>("");
  const [expDate, setExpDate] = useState<string>("");
  const [boxes, setBoxes] = useState<number>(0);
  const [pieces, setPieces] = useState<number>(0);
  const [boxCostStr, setBoxCostStr] = useState<string>("");
  const [pieceCostStr, setPieceCostStr] = useState<string>("");
  const [sellBoxStr, setSellBoxStr] = useState<string>("");
  const [sellPieceStr, setSellPieceStr] = useState<string>("");
  const [sellingBoxDirty, setSellingBoxDirty] = useState<boolean>(false);
  const [sellingPieceDirty, setSellingPieceDirty] = useState<boolean>(false);
  const [itemShippingStr, setItemShippingStr] = useState<string>("");

  // Slide-up Modal Panel: Create / Edit Catalog Product
  const [isPanelOpen, setIsPanelOpen] = useState<boolean>(false);

  useMobileBackEntry(
    activeScreen === "product",
    () => setActiveScreen("order"),
    "stockin-product-screen",
  );
  useMobileBackEntry(
    isPanelOpen,
    () => setIsPanelOpen(false),
    "stockin-product-panel",
  );
  const [isPanelEdit, setIsPanelEdit] = useState<boolean>(false);
  const [panelName, setPanelName] = useState<string>("");
  const [panelCategory, setPanelCategory] = useState<string>("");
  const [panelCode, setPanelCode] = useState<string>("");
  const [panelUnitMode, setPanelUnitMode] = useState<GroceryUnitMode>("PIECE");
  const [panelUnits, setPanelUnits] = useState<number>(1);
  const [panelSellBoxStr, setPanelSellBoxStr] = useState<string>("");
  const [panelSellPieceStr, setPanelSellPieceStr] = useState<string>("");
  const [panelImages, setPanelImages] = useState<string[]>([]);
  const [panelCoverIndex, setPanelCoverIndex] = useState<number>(0);
  const [isSavingPanel, setIsSavingPanel] = useState<boolean>(false);
  const [panelArchivedProduct, setPanelArchivedProduct] = useState<any | null>(null);
  const [isRestoringPanelArchived, setIsRestoringPanelArchived] = useState<boolean>(false);
  const panelCodeTouchedRef = useRef<boolean>(false);
  const isPanelCreateOpenRef = useRef<boolean>(false);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  useUnsavedChangesWarning(Boolean(editingOrder?.items?.[0]?.order_id));

  // Search suggestions
  const productSuggestions = useMemo(() => {
    const q = prodSearch.trim().toLowerCase();
    if (!q) return [];
    return products
      .filter((p) => p.name.toLowerCase().includes(q) || (p.sku_code && p.sku_code.toLowerCase().includes(q)))
      .slice(0, 6);
  }, [products, prodSearch]);

  // Select an existing product from dropdown
  const handleSelectProduct = (p: any) => {
    setSelectedProdId(p.id);
    setProductName(p.name);
    setProductCategory(p.category_name || p.category || "");
    setProductCode(p.sku_code || "");
    setProductImage(p.image_url || null);
    const u = Math.max(1, parseInt(p.units_per_box, 10) || 1);
    const mode = resolveUnitMode(p.unit_mode, u);
    setUnitsPerBox(u);
    setSelectedUnitMode(mode);
    setProdSearch(p.name);
    setShowSearchDropdown(false);

    // Reset all quantities, buying prices, selling prices, shipping, and dates to 0/blank
    setBoxes(0);
    setPieces(0);
    setMfgDate("");
    setExpDate("");
    setBoxCostStr("");
    setPieceCostStr("");
    setSellBoxStr("");
    setSellPieceStr("");
    setSellingBoxDirty(false);
    setSellingPieceDirty(false);
    setItemShippingStr("");
  };

  // Calculations for Page 2
  const currentBoxCost = parseFloat(boxCostStr.replace(/,/g, "")) || 0;
  const currentPieceCost = parseFloat(pieceCostStr.replace(/,/g, "")) || 0;
  const currentItemShipping = Math.max(0, parseFloat(itemShippingStr.replace(/,/g, "")) || 0);

  const currentBoxTotal = boxes * currentBoxCost;
  const currentPcsTotal = pieces * currentPieceCost;
  const currentPage2LineTotal = computePurchaseLineGoods({
    boxes,
    pieces,
    unitsPerBox,
    pricePerBox: currentBoxCost,
    pricePerPiece: currentPieceCost,
  });

  // Box/Piece buying prices are independent (pieces are often priced higher than box/units)
  const handleBoxCostChange = (val: string) => {
    setBoxCostStr(val);
  };

  const handlePieceCostChange = (val: string) => {
    setPieceCostStr(val);
  };

  // Stepper handlers
  const handleStepQty = (type: "box" | "piece", delta: number) => {
    if (type === "box") {
      setBoxes((prev) => Math.max(0, prev + delta));
    } else {
      setPieces((prev) => Math.max(0, prev + delta));
    }
  };

  // Open New Product Panel
  const handleOpenPanel = (isEdit: boolean = false) => {
    setIsPanelEdit(Boolean(isEdit));
    setShowSearchDropdown(false);
    setPanelArchivedProduct(null);
    if (isEdit && productName) {
      isPanelCreateOpenRef.current = false;
      panelCodeTouchedRef.current = true;
      setPanelName(productName);
      setPanelCategory(productCategory);
      setPanelCode(productCode);
      const found = products.find((p) => p.id === selectedProdId || p.name === productName);
      const mode = resolveUnitMode(found?.unit_mode, found?.units_per_box ?? unitsPerBox);
      setPanelUnitMode(mode);
      setPanelUnits(mode === "BOTH" ? Math.max(2, unitsPerBox) : 1);
      const existingSellBox = Number(found?.selling_price_box ?? found?.box_selling_price ?? (parseFloat(sellBoxStr.replace(/,/g, "")) || 0));
      const existingSellPiece = Number(found?.selling_price_piece ?? found?.selling_price_per_piece ?? (parseFloat(sellPieceStr.replace(/,/g, "")) || 0));
      setPanelSellBoxStr(existingSellBox > 0 ? String(existingSellBox) : "");
      setPanelSellPieceStr(existingSellPiece > 0 ? String(existingSellPiece) : "");
      const existingImages = Array.isArray(found?.image_urls) && found.image_urls.length > 0
        ? found.image_urls
        : found?.image_url
        ? [found.image_url]
        : productImage
        ? [productImage]
        : [];
      setPanelImages(existingImages);
      setPanelCoverIndex(0);
    } else {
      isPanelCreateOpenRef.current = true;
      panelCodeTouchedRef.current = false;
      setPanelName(prodSearch.trim() || "");
      setPanelCategory(categories[0]?.name || "");
      setPanelCode(generateUniqueSku());
      setPanelUnitMode("PIECE");
      setPanelUnits(1);
      setPanelSellBoxStr("");
      setPanelSellPieceStr("");
      setPanelImages([]);
      setPanelCoverIndex(0);

      fetch(`${apiBaseUrl}/api/grocery/next-stock-code`, {
        headers: getGroceryAuthHeaders(session),
      })
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (data?.next_stock_code && !panelCodeTouchedRef.current && isPanelCreateOpenRef.current) {
            setPanelCode(data.next_stock_code);
          }
        })
        .catch(() => {});
    }
    setIsPanelOpen(true);
  };

  const handleRestorePanelArchived = async () => {
    if (!panelArchivedProduct || isRestoringPanelArchived) return;
    setIsRestoringPanelArchived(true);
    try {
      const headers = getGroceryAuthHeaders(session);
      const restRes = await fetch(`${apiBaseUrl}/api/grocery/products/${panelArchivedProduct.id}/restore`, {
        method: "POST",
        headers,
      });
      if (!restRes.ok) {
        const err = await restRes.json().catch(() => ({}));
        throw new Error(extractGroceryErrorMessage(err, "Failed to restore product"));
      }
      const restored = await restRes.json();
      invalidateGroceryOfflineCaches();
      setSelectedProdId(restored.id);
      setProductName(restored.name);
      setProductCategory(restored.category_name || "");
      setProductCode(restored.sku_code || "");
      setProductImage(restored.image_url || null);
      setUnitsPerBox(restored.units_per_box || 1);
      setProdSearch(restored.name);
      setPanelArchivedProduct(null);
      isPanelCreateOpenRef.current = false;
      setIsPanelOpen(false);
      await onRefreshData?.("inventory");
      showToast("success", isMy ? `"${restored.name}" ပြန်လည်ထည့်သွင်းပြီးပါပြီ ✓` : `"${restored.name}" restored ✓`);
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : "Failed to restore product");
    } finally {
      setIsRestoringPanelArchived(false);
    }
  };

  // Save from New Product Panel
  const handleSavePanelProduct = async () => {
    if (isSavingPanel) return;
    const cleanName = panelName.trim();
    if (!cleanName) {
      showToast("error", isMy ? "ကုန်ပစ္စည်းအမည် ထည့်ပါ" : "Please enter product name");
      return;
    }

    const cleanCat = panelCategory.trim();
    const cleanCode = panelCode.trim() || null;
    const cleanUnits = panelUnitMode === "BOTH" ? Math.max(2, parseInt(String(panelUnits || 2), 10) || 2) : 1;
    const cleanSellBox = panelUnitMode === "PIECE" ? 0 : Math.max(0, parseFloat(panelSellBoxStr.replace(/,/g, "")) || 0);
    const cleanSellPiece = panelUnitMode === "BOX" ? 0 : Math.max(0, parseFloat(panelSellPieceStr.replace(/,/g, "")) || 0);
    const primaryCover = panelImages[panelCoverIndex] || panelImages[0] || null;

    setIsSavingPanel(true);
    let createdCatInSession = false;
    try {
      const headers = getGroceryAuthHeaders(session, true);

      let finalCategoryId: number | null = null;
      if (cleanCat) {
        const catFound = categories.find(
          (c) => (c.name || "").toLowerCase() === cleanCat.toLowerCase()
        );
        if (catFound) {
          finalCategoryId = catFound.id;
        } else {
          const catRes = await fetch(`${apiBaseUrl}/api/grocery/categories`, {
            method: "POST",
            headers,
            body: JSON.stringify({ name: cleanCat }),
          });
          if (!catRes.ok) {
            const catErr = await catRes.json().catch(() => ({}));
            throw new Error(extractGroceryErrorMessage(catErr, "Failed to create category"));
          }
          const newCat = await catRes.json();
          finalCategoryId = newCat.id ?? null;
          createdCatInSession = true;
        }
      }

      const endpoint =
        isPanelEdit && selectedProdId
          ? `${apiBaseUrl}/api/grocery/products/${selectedProdId}`
          : `${apiBaseUrl}/api/grocery/products`;
      const res = await fetch(endpoint, {
        method: isPanelEdit && selectedProdId ? "PUT" : "POST",
        headers,
        body: JSON.stringify({
          name: cleanName,
          category_id: finalCategoryId,
          sku_code: cleanCode,
          unit_mode: panelUnitMode,
          units_per_box: cleanUnits,
          selling_price_box: cleanSellBox,
          selling_price_piece: cleanSellPiece,
          image_url: primaryCover,
          image_urls: panelImages,
        }),
      });

      if (res.ok) {
        const created = await res.json();
        invalidateGroceryOfflineCaches();
        setSelectedProdId(created.id);
        setProductName(created.name);
        setProductCategory(created.category_name || cleanCat);
        setProductCode(created.sku_code || "");
        setProductImage(created.image_url ?? primaryCover);
        setUnitsPerBox(created.units_per_box || cleanUnits);
        setSelectedUnitMode(resolveUnitMode(created.unit_mode, created.units_per_box || cleanUnits));
        setSellBoxStr("");
        setSellPieceStr("");
        setSellingBoxDirty(false);
        setSellingPieceDirty(false);
        setProdSearch(created.name);
        isPanelCreateOpenRef.current = false;
        setIsPanelOpen(false);
        await onRefreshData?.("meta");
        showToast("success", isMy ? "ကုန်ပစ္စည်း အောင်မြင်စွာ သိမ်းဆည်းပြီးပါပြီ" : "Product saved and selected");
        return;
      }

      const err = await res.json().catch(() => ({}));
      if (createdCatInSession) {
        invalidateGroceryOfflineCaches();
        void onRefreshData?.("meta");
      }
      if (res.status === 409 && err.detail?.code === "ARCHIVED_PRODUCT_EXISTS") {
        setPanelArchivedProduct(err.detail.archived_product);
        return;
      }

      if (err.detail?.code === "DUPLICATE_PRODUCT_NAME") {
        showToast(
          "error",
          isMy
            ? `"${cleanName}" အမည်ဖြင့် ကုန်ပစ္စည်း ရှိပြီးသားဖြစ်ပါသည်`
            : `Product "${cleanName}" already exists`
        );
        return;
      }

      showToast("error", extractGroceryErrorMessage(err, "Failed to save product"));
    } catch (err: unknown) {
      showToast(
        "error",
        err instanceof Error ? err.message : (isMy ? "ကုန်ပစ္စည်း သိမ်းဆည်း၍ မရပါ" : "Failed to save product")
      );
    } finally {
      setIsSavingPanel(false);
    }
  };

  // Reset Page 2 inputs
  const handleResetPage2Form = () => {
    setEditingItemId(null);
    setSelectedProdId(null);
    setProductName("");
    setProductCategory("Beverages");
    setProductCode("");
    setProductImage(null);
    setProdSearch("");
    setUnitsPerBox(24);
    setBoxes(0);
    setPieces(0);
    setBoxCostStr("");
    setPieceCostStr("");
    setSellBoxStr("");
    setSellPieceStr("");
    setSellingBoxDirty(false);
    setSellingPieceDirty(false);
    setItemShippingStr("");
    setMfgDate("");
    setExpDate("");
    setShowSearchDropdown(false);
  };

  // Open Page 2 for New Item
  const handleOpenPage2ForNew = () => {
    handleResetPage2Form();
    setActiveScreen("product");
  };

  // Open Page 2 to Edit Existing Item
  const handleOpenPage2ForEdit = (item: StockInOrderItem) => {
    const matchedProd = products.find((p) => Number(p.id) === Number(item.productId));

    setEditingItemId(item.id);
    setSelectedProdId(item.productId);
    setProductName(item.name);
    setProductCategory(item.category);
    setProductCode(item.skuCode);
    setProductImage(item.imageUrl);
    setUnitsPerBox(item.unitsPerBox);
    setSelectedUnitMode(resolveUnitMode(matchedProd?.unit_mode, item.unitsPerBox));
    setProdSearch(item.name);
    setBoxes(item.boxes);
    setPieces(item.pieces);
    setBoxCostStr(item.pricePerBox > 0 ? String(item.pricePerBox) : "");
    setPieceCostStr(item.pricePerPiece > 0 ? String(item.pricePerPiece) : "");
    setSellBoxStr(item.sellingBoxDirty || Number(item.sellingPriceBox) > 0 ? String(item.sellingPriceBox ?? 0) : "");
    setSellPieceStr(item.sellingPieceDirty || Number(item.sellingPricePiece) > 0 ? String(item.sellingPricePiece ?? 0) : "");
    setSellingBoxDirty(Boolean(item.sellingBoxDirty));
    setSellingPieceDirty(Boolean(item.sellingPieceDirty));
    setItemShippingStr(item.shippingCost && item.shippingCost > 0 ? String(item.shippingCost) : "");
    setMfgDate(item.mfgDate || "");
    setExpDate(item.expDate || "");
    setShowSearchDropdown(false);
    setActiveScreen("product");
  };

  const adjustOrderDeliveryFeeDelta = (delta: number) => {
    if (delta === 0) return;
    setDeliveryFeeStr((prev) => {
      const current = Math.max(0, parseFloat(prev.replace(/,/g, "")) || 0);
      const next = Math.max(0, Math.round((current + delta) * 100) / 100);
      return String(next);
    });
  };

  // Save from Page 2 back into Page 1 order list
  const handleSaveProductToOrder = () => {
    const cleanName = productName.trim() || prodSearch.trim();
    if (!cleanName) {
      showToast("error", isMy ? "ကျေးဇူးပြု၍ ကုန်ပစ္စည်း ရွေးချယ်ပါ" : "Please select or enter product name");
      return;
    }

    if (boxes <= 0 && pieces <= 0) {
      showToast("error", isMy ? "အရေအတွက် အနည်းဆုံး ၁ ခု ထည့်ပါ" : "Please enter at least 1 box or piece");
      return;
    }

    if (selectedUnitMode !== "PIECE" && boxes > 0 && currentBoxCost <= 0) {
      showToast("error", isMy ? "တစ်ဖာဝယ်စျေး ထည့်သွင်းပါ" : "Please enter Buying Price / Box");
      return;
    }

    if (selectedUnitMode !== "BOX" && pieces > 0 && currentPieceCost <= 0) {
      showToast("error", isMy ? "တစ်ခုဝယ်စျေး ထည့်သွင်းပါ" : "Please enter Buying Price / Pc");
      return;
    }

    if (mfgDate && expDate && expDate < mfgDate) {
      showToast(
        "error",
        isMy
          ? "သက်တမ်းကုန်ဆုံးရက်သည် ထုတ်လုပ်ရက်ထက် နောက်ကျရပါမည်"
          : "Expire date must be on or after manufacture date"
      );
      return;
    }

    const lineTotal = currentPage2LineTotal;
    const boxSellDirty = sellingBoxDirty && sellBoxStr.trim() !== "";
    const pieceSellDirty = sellingPieceDirty && sellPieceStr.trim() !== "";
    const sellBox = selectedUnitMode === "PIECE" ? 0 : Math.max(0, parseFloat(sellBoxStr.replace(/,/g, "")) || 0);
    const sellPiece = selectedUnitMode === "BOX" ? 0 : Math.max(0, parseFloat(sellPieceStr.replace(/,/g, "")) || 0);

    if (editingItemId) {
      const existing = orderItems.find((it) => it.id === editingItemId);
      const prevShipping = Number(existing?.shippingCost || 0);
      // Update existing item
      setOrderItems((prev) =>
        prev.map((it) =>
          it.id === editingItemId
            ? {
                ...it,
                productId: selectedProdId,
                name: cleanName,
                category: productCategory || "General",
                skuCode: productCode || generateUniqueSku(),
                imageUrl: productImage,
                unitsPerBox,
                boxes,
                pieces,
                pricePerBox: currentBoxCost,
                pricePerPiece: currentPieceCost,
                shippingCost: currentItemShipping,
                sellingPriceBox: sellBox,
                sellingPricePiece: sellPiece,
                sellingBoxDirty: boxSellDirty,
                sellingPieceDirty: pieceSellDirty,
                mfgDate,
                expDate,
                lineTotal,
              }
            : it
        )
      );
      adjustOrderDeliveryFeeDelta(currentItemShipping - prevShipping);
    } else {
      // Append new item
      const newItem: StockInOrderItem = {
        id: `item_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
        productId: selectedProdId,
        name: cleanName,
        category: productCategory || "General",
        skuCode: productCode || generateUniqueSku(),
        imageUrl: productImage,
        unitsPerBox,
        boxes,
        pieces,
        pricePerBox: currentBoxCost,
        pricePerPiece: currentPieceCost,
        shippingCost: currentItemShipping,
        sellingPriceBox: sellBox,
        sellingPricePiece: sellPiece,
        sellingBoxDirty: boxSellDirty,
        sellingPieceDirty: pieceSellDirty,
        mfgDate,
        expDate,
        lineTotal,
      };
      setOrderItems((prev) => [...prev, newItem]);
      adjustOrderDeliveryFeeDelta(currentItemShipping);
    }

    handleResetPage2Form();
    setActiveScreen("order");
  };

  // Remove an item from Page 1
  const handleRemoveOrderItem = (id: string, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    const target = orderItems.find((it) => it.id === id);
    if (target?.shippingCost) {
      adjustOrderDeliveryFeeDelta(-Number(target.shippingCost));
    }
    setOrderItems((prev) => prev.filter((it) => it.id !== id));
  };

  // Clear entire order on Page 1
  const handleClearEntireOrder = () => {
    setOrderItems([]);
    setSupplierName("");
    setSelectedSupplier(null);
    setDeliveryFeeStr("0");
    setOrderPhotos([]);
    handleResetPage2Form();
    try {
      localStorage.removeItem(DRAFT_STORAGE_KEY);
    } catch {}
    showToast("info", isMy ? "စာရင်းကို ရှင်းလင်းပြီးပါပြီ" : "Stock In cleared");
  };

  const handleCancelEdit = () => {
    setOrderItems([]);
    setSupplierName("");
    setSelectedSupplier(null);
    setDeliveryFeeStr("0");
    setOrderPhotos([]);
    handleResetPage2Form();
    onClearEditing?.();
    onCancelEdit?.();
  };

  // Order totals for Page 1
  const orderGoodsCost = useMemo(() => {
    return orderItems.reduce((acc, item) => acc + item.lineTotal, 0);
  }, [orderItems]);

  const deliveryFee = Math.max(0, parseFloat(deliveryFeeStr.replace(/,/g, "")) || 0);
  const orderGrandTotal = orderGoodsCost + deliveryFee;

  // Submit Entire Stock In Order to Backend
  const handleSubmitStockInOrder = async () => {
    if (isSubmitting) return;
    if (orderItems.length === 0) {
      showToast("error", isMy ? "အဝယ်သွင်းရန် ကုန်ပစ္စည်း အနည်းဆုံး ၁ မျိုး ထည့်ပါ" : "Please add at least 1 product to the stock in order");
      return;
    }

    const cleanSup = supplierName.trim();
    if (!cleanSup) {
      showToast(
        "error",
        isMy ? "ပေးသွင်းသူ (Supplier) ရွေးချယ်ပါ" : "Please select or enter a supplier"
      );
      return;
    }

    setIsSubmitting(true);
    try {
      const headers = getGroceryAuthHeaders(session, true);

      // 1. Supplier Check / Create (prefer id returned by inline MobileCreatableSelect or existing prop)
      let finalSupplierId: number | null =
        selectedSupplier && selectedSupplier.name.trim().toLowerCase() === cleanSup.toLowerCase()
          ? selectedSupplier.id
          : suppliers.find((s) => s.name.toLowerCase() === cleanSup.toLowerCase())?.id ?? null;
      if (!finalSupplierId) {
        const supRes = await fetch(`${apiBaseUrl}/api/grocery/suppliers`, {
          method: "POST",
          headers,
          body: JSON.stringify({ name: cleanSup }),
        });
        if (!supRes.ok) {
          const supErr = await supRes.json().catch(() => ({}));
          throw new Error(extractGroceryErrorMessage(supErr, "Failed to create supplier"));
        }
        const newSup = await supRes.json();
        finalSupplierId = newSup.id;
        setSelectedSupplier({ id: Number(newSup.id), name: newSup.name || cleanSup });
      }
      if (!finalSupplierId) {
        throw new Error(
          isMy ? "ပေးသွင်းသူ (Supplier) ရွေးချယ်ပါ" : "Supplier is required"
        );
      }

      // 2. Resolve or create any products that lack a productId
      const resolvedItems: Array<{
        productId: number;
        boxes: number;
        pieces: number;
        pricePerBox: number;
        pricePerPiece: number;
        shippingCost?: number;
        sellingPriceBox?: number;
        sellingPricePiece?: number;
        sellingBoxDirty?: boolean;
        sellingPieceDirty?: boolean;
        mfgDate?: string;
        expDate?: string;
      }> = [];

      const categoryCache = new Map<string, number>();
      categories.forEach((c: any) => {
        if (c?.name && c?.id) categoryCache.set(String(c.name).trim().toLowerCase(), Number(c.id));
      });

      for (let i = 0; i < orderItems.length; i++) {
        const item = orderItems[i];
        let pId = item.productId;

        if (!pId) {
          const prodFound = products.find((p) => p.name.toLowerCase() === item.name.toLowerCase());
          if (prodFound) {
            pId = prodFound.id;
          } else {
            const catKey = (item.category || "General").trim().toLowerCase();
            let resolvedCatId = categoryCache.get(catKey) ?? null;
            if (!resolvedCatId && item.category?.trim()) {
              const catRes = await fetch(`${apiBaseUrl}/api/grocery/categories`, {
                method: "POST",
                headers,
                body: JSON.stringify({ name: item.category.trim() }),
              });
              if (catRes.ok) {
                const newCat = await catRes.json();
                if (newCat?.id) {
                  resolvedCatId = Number(newCat.id);
                  categoryCache.set(catKey, resolvedCatId);
                }
              }
            }
            const prodRes = await fetch(`${apiBaseUrl}/api/grocery/products`, {
              method: "POST",
              headers,
              body: JSON.stringify({
                name: item.name,
                category_id: resolvedCatId,
                sku_code: item.skuCode || null,
                units_per_box: item.unitsPerBox,
                selling_price_box: Number(item.sellingPriceBox ?? 0),
                selling_price_piece: Number(item.sellingPricePiece ?? 0),
                image_url: item.imageUrl || null,
              }),
            });
            if (prodRes.ok) {
              const newProd = await prodRes.json();
              pId = newProd.id;
            } else {
              const prodErr = await prodRes.json().catch(() => ({}));
              throw new Error(extractGroceryErrorMessage(prodErr, `Failed to create product: ${item.name}`));
            }
          }
        }

        if (!pId) {
          throw new Error(`Failed to resolve product: ${item.name}`);
        }

        resolvedItems.push({
          productId: pId,
          boxes: item.boxes,
          pieces: item.pieces,
          pricePerBox: item.pricePerBox,
          pricePerPiece: item.pricePerPiece,
          shippingCost: item.shippingCost,
          sellingPriceBox: item.sellingPriceBox,
          sellingPricePiece: item.sellingPricePiece,
          sellingBoxDirty: item.sellingBoxDirty,
          sellingPieceDirty: item.sellingPieceDirty,
          mfgDate: item.mfgDate,
          expDate: item.expDate,
        });
      }

      // 3. Submit entire stock-in order atomically via batch endpoint (PUT on edit, POST on create)
      const editingHasRealOrderNo =
        Boolean(editingOrder?.purchaseNo) &&
        editingOrder?.hasRealOrderNo !== false &&
        (editingOrder?.hasRealOrderNo === true ||
          (Array.isArray(editingOrder?.items) &&
            editingOrder.items.some((it: any) => Boolean(it?.purchase_order_no))));

      const batchPayload = {
        branch_id: branchId,
        expected_version: editingOrder?.items?.[0]?.order_version,
        supplier_id: finalSupplierId,
        purchase_date: purchaseDate,
        operator_name: session?.user?.name || "Mobile Staff",
        freight_total: deliveryFee,
        purchase_order_no: editingHasRealOrderNo ? editingOrder.purchaseNo : undefined,
        image_urls: orderPhotos,
        items: resolvedItems.map((item) => ({
          product_id: item.productId,
          boxes_qty: item.boxes,
          pieces_qty: item.pieces,
          price_per_box: item.pricePerBox,
          price_per_piece: item.pricePerPiece,
          ...(Number(item.shippingCost) > 0 ? { freight_portion: Number(item.shippingCost) } : {}),
          ...(item.sellingBoxDirty ? { selling_price_box: Number(item.sellingPriceBox ?? 0) } : {}),
          ...(item.sellingPieceDirty ? { selling_price_piece: Number(item.sellingPricePiece ?? 0) } : {}),
          manufacture_date: item.mfgDate || null,
          expire_date: item.expDate || null,
        })),
      };

      const submitKey = getSubmissionIdempotencyKey(submitKeyRef, {
        mode: editingHasRealOrderNo && editingOrder?.purchaseNo ? `PUT:${editingOrder.purchaseNo}` : "POST",
        batchPayload,
      });
      const idempotentHeaders = { ...headers, "Idempotency-Key": submitKey };

      let res: Response;
      if (editingHasRealOrderNo && editingOrder?.purchaseNo) {
        res = await fetch(
          editingOrder.items?.[0]?.order_id
            ? `${apiBaseUrl}/api/grocery/purchase-order/${editingOrder.items[0].order_id}`
            : `${apiBaseUrl}/api/grocery/purchases/batch/${encodeURIComponent(editingOrder.purchaseNo)}`,
          {
            method: "PUT",
            headers: idempotentHeaders,
            body: JSON.stringify(batchPayload),
          }
        );
      } else {
        // Create replacement batch first so failed requests never destroy original rows
        res = await fetch(`${apiBaseUrl}/api/grocery/purchases/batch`, {
          method: "POST",
          headers: idempotentHeaders,
          body: JSON.stringify(batchPayload),
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(extractGroceryErrorMessage(err, "Failed to record batch stock in"));
        }
        if (editingOrder && Array.isArray(editingOrder.items) && editingOrder.items.length > 0) {
          const oldIds = editingOrder.items.map((it: any) => it.id).filter(Boolean);
          if (oldIds.length > 0) {
            const delRes = await fetch(`${apiBaseUrl}/api/grocery/purchases/batch-delete`, {
              method: "POST",
              headers,
              body: JSON.stringify({ branch_id: branchId, ids: oldIds }),
            });
            if (!delRes.ok) {
              const delErr = await delRes.json().catch(() => ({}));
              throw new Error(extractGroceryErrorMessage(delErr, "New order saved, but failed to remove legacy rows"));
            }
          }
        }
      }

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(extractGroceryErrorMessage(err, "Failed to record batch stock in"));
      }
      submitKeyRef.current = null;

      const isEditing = Boolean(editingOrder);
      showToast(
        "success",
        isEditing
          ? (isMy ? "အဝယ်စာရင်း ပြင်ဆင်ပြီးပါပြီ ✓" : "Stock-in updated successfully ✓")
          : isMy
          ? `ကုန်ပစ္စည်း (${orderItems.length}) မျိုး အဝယ်စာရင်း အောင်မြင်စွာ သိမ်းဆည်းပြီးပါပြီ ✓`
          : `Stock-in for ${orderItems.length} products recorded successfully ✓`
      );

      // Reset whole order and clear persistent draft (only when creating a new order)
      setOrderItems([]);
      setSupplierName("");
      setSelectedSupplier(null);
      setDeliveryFeeStr("0");
      setOrderPhotos([]);
      handleResetPage2Form();
      if (!isEditing) {
        try {
          localStorage.removeItem(DRAFT_STORAGE_KEY);
        } catch {}
      }
      invalidateGroceryOfflineCaches();
      onClearEditing?.();
      await onStockInCompleted?.("purchases");
      if (isEditing) {
        onNavigateToRecord?.("stockIn");
      }
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : "Error saving stock in");
    } finally {
      setIsSubmitting(false);
    }
  };

  // Derived visual states for mobile UX feedback
  const selectedInventory = selectedProdId ? inventoryMap.get(Number(selectedProdId)) : null;
  const isDateRangeInvalid = Boolean(mfgDate && expDate && expDate < mfgDate);
  const hasDraftChanges =
    !editingOrder &&
    (orderItems.length > 0 ||
      Boolean(supplierName.trim()) ||
      orderPhotos.length > 0 ||
      Boolean(deliveryFeeStr && deliveryFeeStr !== "0"));
  const totalOrderUnitsSummary = useMemo(() => {
    let totalBoxes = 0;
    let totalPieces = 0;
    orderItems.forEach((it) => {
      totalBoxes += it.boxes || 0;
      totalPieces += it.pieces || 0;
    });
    return { totalBoxes, totalPieces };
  }, [orderItems]);

  // =========================================================================
  // VIEW RENDER: PAGE 2 (DEDICATED PRODUCT ENTRY PAGE)
  // =========================================================================
  if (activeScreen === "product") {
    return (
      <div className="flex flex-col h-full max-w-lg mx-auto bg-bg-subtle animate-fade-in">
        {/* Sticky Sub-Header for Clear 2-Step Wayfinding */}
        <div className="px-3 py-2 bg-bg-base border-b border-border flex items-center justify-between gap-2 shrink-0 z-20">
          <div className="flex items-center gap-1.5 min-w-0">
            <button
              type="button"
              onClick={() => setActiveScreen("order")}
              aria-label={isMy ? "နောက်သို့" : "Back to order"}
              className="min-w-[44px] min-h-[44px] -ml-1.5 rounded-xl flex items-center justify-center text-text-secondary hover:text-text-primary hover:bg-bg-subtle active:scale-95 transition-transform touch-manipulation cursor-pointer"
            >
              <ChevronLeftIcon className="w-5 h-5 stroke-[2.2]" />
            </button>
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-text-primary truncate leading-normal py-0.5">
                {editingItemId
                  ? (isMy ? "ကုန်ပစ္စည်း ပြင်ဆင်ရန်" : "Edit Stock Item")
                  : (isMy ? "ကုန်ပစ္စည်း ထည့်သွင်းရန်" : "Add Stock Item")}
              </h2>
              <p className="text-[11px] text-text-muted truncate leading-normal mt-0.5">
                {editingOrder?.purchaseNo || purchaseNo}
              </p>
            </div>
          </div>

          <MobileButton
            variant="secondary"
            size="sm"
            onClick={() => handleOpenPanel(false)}
            icon={<PlusIcon className="w-3.5 h-3.5 text-brand" />}
            className="min-h-[38px] text-brand border-brand/25 bg-brand/5 hover:bg-brand/10"
          >
            {isMy ? "ပစ္စည်းအသစ်" : "New Product"}
          </MobileButton>
        </div>

        {/* Scrollable Full-Bleed Form Body */}
        <div className="flex-1 overflow-y-auto overscroll-y-contain space-y-2.5 pb-6">

          {/* SECTION A: PRODUCT SEARCH, OVERVIEW & BATCH DATES */}
          <section className="bg-bg-base border-y border-border/70 px-4 py-4 space-y-4">
            <div className="flex items-center gap-2">
              <div className="w-7 h-7 rounded-lg bg-brand/10 text-brand flex items-center justify-center shrink-0">
                <PackageIcon className="w-4 h-4" />
              </div>
              <span className="text-xs font-bold text-text-primary uppercase tracking-wider">
                {isMy ? "ကုန်ပစ္စည်း အချက်အလက်" : "Product Information"}
              </span>
            </div>

            {/* Product Search Box */}
            <div className="relative">
              <div className="relative flex items-center">
                <input
                  autoComplete="off"
                  type="text"
                  value={prodSearch}
                  onChange={(e) => {
                    setProdSearch(e.target.value);
                    setShowSearchDropdown(true);
                  }}
                  onFocus={() => setShowSearchDropdown(true)}
                  placeholder={isMy ? "ပစ္စည်းအမည် သို့မဟုတ် ကုဒ်ဖြင့် ရှာပါ..." : "Search product name or code..."}
                  className="w-full min-h-[44px] bg-bg-subtle border border-border rounded-xl pl-10 pr-11 py-2.5 text-sm font-semibold text-text-primary placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-brand/20 focus:border-brand focus:bg-bg-base transition-colors duration-200"
                />
                <SearchIcon className="w-4 h-4 text-text-muted absolute left-3.5 pointer-events-none" />
                {prodSearch && (
                  <button
                    type="button"
                    aria-label={isMy ? "ရှာဖွေမှု ရှင်းမည်" : "Clear search"}
                    onClick={() => {
                      setProdSearch("");
                      setSelectedProdId(null);
                      setProductName("");
                      setProductImage(null);
                      setShowSearchDropdown(false);
                    }}
                    className="absolute right-0.5 min-w-[44px] min-h-[44px] flex items-center justify-center text-text-muted hover:text-text-primary active:scale-90 transition-transform touch-manipulation cursor-pointer"
                  >
                    <XIcon className="w-4 h-4" />
                  </button>
                )}
              </div>

              {/* Suggestions Dropdown with Thumbnails & >=48px Touch Rows */}
              {showSearchDropdown && prodSearch.trim() && (
                <div className="absolute top-full left-0 right-0 mt-1.5 bg-bg-base border border-border rounded-2xl shadow-xl z-30 overflow-hidden divide-y divide-border/70 max-h-64 overflow-y-auto">
                  {productSuggestions.length > 0 ? (
                    productSuggestions.map((p) => (
                      <button
                        type="button"
                        key={p.id}
                        onClick={() => handleSelectProduct(p)}
                        className="w-full text-left px-3.5 py-2.5 min-h-[52px] hover:bg-bg-subtle active:bg-bg-subtle cursor-pointer flex items-center justify-between text-xs transition-colors duration-150 gap-2.5 touch-manipulation"
                      >
                        <div className="flex items-center gap-3 min-w-0 flex-1">
                          <div className="w-9 h-9 rounded-xl bg-bg-subtle border border-border flex items-center justify-center shrink-0 overflow-hidden">
                            {p.image_url ? (
                              <img
                                src={resolveGroceryImageUrl(p.image_url)}
                                alt={p.name}
                                className="w-full h-full object-cover"
                                onError={(e) => {
                                  (e.currentTarget as HTMLElement).style.display = "none";
                                }}
                              />
                            ) : (
                              <TagIcon className="w-4 h-4 text-text-muted" />
                            )}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="font-bold text-sm text-text-primary truncate leading-[1.7] py-0.5">{p.name}</div>
                            {(p.category_name || p.category) && (
                              <div className="text-[11px] text-text-muted truncate">{p.category_name || p.category}</div>
                            )}
                          </div>
                        </div>
                        <span className="font-mono text-[11px] text-brand bg-brand/10 px-2 py-1 rounded-lg border border-brand/20 font-bold shrink-0">
                          {p.sku_code || `BW-${p.id}`}
                        </span>
                      </button>
                    ))
                  ) : (
                    <div className="p-4 text-center text-xs text-text-muted space-y-2">
                      <div>{isMy ? "ရှာမတွေ့ပါ" : "No matching product found."}</div>
                      <button
                        type="button"
                        onClick={() => handleOpenPanel(false)}
                        className="inline-flex items-center gap-1.5 min-h-[40px] px-3.5 rounded-xl bg-brand/10 text-brand font-bold hover:bg-brand/15 transition-colors cursor-pointer touch-manipulation"
                      >
                        <PlusIcon className="w-3.5 h-3.5" />
                        <span>{isMy ? "ပစ္စည်းအသစ် ထည့်မည်" : "Create New Product"}</span>
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Selected Product Overview Card */}
            {productName && (
              <div
                role="button"
                tabIndex={0}
                onClick={() => handleOpenPanel(true)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    handleOpenPanel(true);
                  }
                }}
                className="group relative flex items-center justify-between p-3 rounded-2xl bg-bg-subtle/60 border border-border hover:border-brand/40 active:scale-[0.99] transition-colors duration-200 cursor-pointer gap-3 animate-fade-in"
                title={isMy ? "ကုန်ပစ္စည်းပြင်ဆင်ရန် နှိပ်ပါ" : "Tap to edit product details"}
              >
                <div className="flex items-center gap-3 min-w-0 flex-1">
                  <div className="relative w-14 h-14 rounded-xl bg-bg-base border border-border flex items-center justify-center shrink-0 overflow-hidden shadow-2xs">
                    {productImage ? (
                      <img
                        src={resolveGroceryImageUrl(productImage)}
                        alt={productName}
                        className="w-full h-full object-cover"
                        onError={(e) => {
                          (e.currentTarget as HTMLElement).style.display = "none";
                        }}
                      />
                    ) : (
                      <TagIcon className="w-6 h-6 text-text-muted" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="text-sm font-bold text-text-primary line-clamp-2 leading-[1.7] py-0.5 group-hover:text-brand transition-colors">
                      {productName}
                    </div>
                    <div className="flex items-center flex-wrap gap-1.5 text-xs text-text-muted">
                      <span className="font-mono font-bold text-brand bg-brand/10 px-1.5 py-0.5 rounded-md border border-brand/20 text-[11px] shrink-0">
                        {productCode || "No Code"}
                      </span>
                      {productCategory && (
                        <span className="truncate font-medium bg-bg-base border border-border px-1.5 py-0.5 rounded-md text-[11px]">
                          {productCategory}
                        </span>
                      )}
                      {selectedUnitMode === "BOTH" && (
                        <span className="font-mono font-semibold tabular-nums bg-bg-base border border-border px-1.5 py-0.5 rounded-md text-[11px] shrink-0">
                          {unitsPerBox} {isMy ? "ခု/ဖာ" : "pcs in 1 box"}
                        </span>
                      )}
                      {selectedInventory && (
                        <span className="font-mono font-semibold tabular-nums text-emerald-700 dark:text-emerald-300 bg-emerald-500/10 border border-emerald-500/20 px-1.5 py-0.5 rounded-md text-[11px] shrink-0">
                          {isMy ? "လက်ကျန်" : "Stock"}: {Number(selectedInventory.total_pieces ?? selectedInventory.pieces_qty ?? 0).toLocaleString()}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="w-10 h-10 rounded-xl bg-bg-base border border-border flex items-center justify-center text-text-muted group-hover:text-brand group-hover:border-brand/40 group-hover:bg-brand/5 shrink-0 transition-colors">
                  <PencilIcon className="w-4 h-4" />
                </div>
              </div>
            )}

            {/* MFG & EXP Dates */}
            <div className="pt-1 border-t border-border/70 space-y-2">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2">
                <div>
                  <label className="block text-xs font-semibold text-text-secondary mb-1.5">
                    {isMy ? "ထုတ်လုပ်သည့်ရက်" : "MFG Date"}
                  </label>
                  <input
                    type="date"
                    value={mfgDate}
                    onChange={(e) => setMfgDate(e.target.value)}
                    className="w-full min-w-0 min-h-[44px] bg-bg-subtle border border-border rounded-xl px-3 py-2 text-sm font-semibold text-text-primary font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-brand/20 focus:border-brand focus:bg-bg-base transition-colors duration-200"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-text-secondary mb-1.5">
                    {isMy ? "သက်တမ်းကုန်ရက်" : "EXP Date"}
                  </label>
                  <input
                    type="date"
                    value={expDate}
                    onChange={(e) => setExpDate(e.target.value)}
                    className={`w-full min-w-0 min-h-[44px] bg-bg-subtle border rounded-xl px-3 py-2 text-sm font-semibold text-text-primary font-mono tabular-nums focus:outline-none focus:ring-2 focus:bg-bg-base transition-colors duration-200 ${
                      isDateRangeInvalid
                        ? "border-rose-500 focus:border-rose-500 focus:ring-rose-500/20"
                        : "border-border focus:border-brand focus:ring-brand/20"
                    }`}
                  />
                </div>
              </div>
              {isDateRangeInvalid && (
                <p className="text-xs font-semibold text-rose-600 dark:text-rose-400">
                  {isMy
                    ? "သက်တမ်းကုန်ဆုံးရက်သည် ထုတ်လုပ်ရက်ထက် နောက်ကျရပါမည်"
                    : "Expire date must be on or after manufacture date."}
                </p>
              )}
            </div>
          </section>

          {/* SECTION B: QUANTITY & BUYING PRICES */}
          <section className="bg-bg-base border-y border-border/70 px-4 py-4 space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <div className="w-7 h-7 rounded-lg bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                  <DollarIcon className="w-4 h-4" />
                </div>
                <span className="text-xs font-bold text-text-primary uppercase tracking-wider">
                  {isMy ? "အဝယ်အရေအတွက်နှင့် စျေးနှုန်း" : "Quantity & Buying Prices"}
                </span>
              </div>
              {selectedUnitMode === "BOTH" && (
                <span className="text-[11px] font-mono font-semibold text-text-muted tabular-nums">
                  1 {isMy ? "ဖာ" : "Box"} = {unitsPerBox} {isMy ? "ခု" : "Pcs"}
                </span>
              )}
            </div>

            {/* Box Inflow Sub-Card */}
            {selectedUnitMode !== "PIECE" && (
              <div className="rounded-xl bg-bg-subtle/50 border border-border/80 p-3 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-bold text-text-primary">
                    {isMy ? "ဖာ (Box)" : "Box"}
                  </span>
                  <span className="text-xs font-bold text-brand bg-brand/10 px-2 py-0.5 rounded-md font-mono tabular-nums">
                    {boxes} {isMy ? "ဖာ" : boxes === 1 ? "Box" : "Boxes"} = {currentBoxTotal.toLocaleString()} MMK
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-text-secondary mb-1.5">
                      {isMy ? "ဖာ အရေအတွက်" : "Quantity (Boxes)"}
                    </label>
                    <div className="flex items-center bg-bg-base border border-border rounded-xl p-0.5 h-12">
                      <button
                        type="button"
                        aria-label={isMy ? "ဖာ ၁ ဖာလျှော့မည်" : "Decrease boxes"}
                        onClick={() => handleStepQty("box", -1)}
                        className="w-11 h-full rounded-lg text-text-primary hover:bg-bg-subtle active:scale-95 font-bold text-lg flex items-center justify-center shrink-0 transition-transform touch-manipulation cursor-pointer"
                      >
                        −
                      </button>
                      <input
                        autoComplete="off"
                        type="number"
                        inputMode="numeric"
                        min="0"
                        value={boxes}
                        onChange={(e) => setBoxes(Math.max(0, parseInt(e.target.value, 10) || 0))}
                        className="w-full min-w-0 h-full text-center text-sm font-bold text-text-primary font-mono tabular-nums bg-transparent focus:outline-none"
                      />
                      <button
                        type="button"
                        aria-label={isMy ? "ဖာ ၁ ဖာတိုးမည်" : "Increase boxes"}
                        onClick={() => handleStepQty("box", 1)}
                        className="w-11 h-full rounded-lg bg-brand/10 text-brand hover:bg-brand/15 active:scale-95 font-bold text-lg flex items-center justify-center shrink-0 transition-transform touch-manipulation cursor-pointer"
                      >
                        +
                      </button>
                    </div>
                  </div>

                  {(() => {
                    const missingBoxCost = boxes > 0 && currentBoxCost <= 0;
                    return (
                      <div>
                        <label className="block text-xs font-semibold text-text-secondary mb-1.5">
                          {isMy ? "တစ်ဖာဝယ်စျေး" : "Buying Price / Box"} <span className="text-rose-500">*</span>
                        </label>
                        <div className="relative flex items-center">
                          <input
                            autoComplete="off"
                            type="number"
                            inputMode="decimal"
                            min="0"
                            value={boxCostStr}
                            onChange={(e) => handleBoxCostChange(e.target.value)}
                            placeholder="0"
                            className={`w-full h-12 bg-bg-base border rounded-xl px-3 py-2 pr-12 text-sm font-bold text-text-primary font-mono tabular-nums focus:outline-none focus:ring-2 transition-colors duration-200 ${
                              missingBoxCost
                                ? "border-amber-500/70 focus:ring-amber-500/20 focus:border-amber-500"
                                : "border-border focus:ring-brand/20 focus:border-brand"
                            }`}
                          />
                          <span className="absolute right-3 text-xs font-bold text-text-muted font-mono pointer-events-none">MMK</span>
                        </div>
                        {missingBoxCost && (
                          <p className="mt-1.5 text-[11px] font-medium text-amber-600 dark:text-amber-400 leading-tight">
                            {isMy ? "ဝယ်စျေး ထည့်ပါ" : "Please enter buying price"}
                          </p>
                        )}
                      </div>
                    );
                  })()}
                </div>
              </div>
            )}

            {/* Piece Inflow Sub-Card */}
            {selectedUnitMode !== "BOX" && (
              <div className="rounded-xl bg-bg-subtle/50 border border-border/80 p-3 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-bold text-text-primary">
                    {isMy ? "ခု (Piece)" : "Piece"}
                  </span>
                  <span className="text-xs font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-500/10 px-2 py-0.5 rounded-md font-mono tabular-nums">
                    {pieces} {isMy ? "ခု" : pieces === 1 ? "Pc" : "Pcs"} = {currentPcsTotal.toLocaleString()} MMK
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-text-secondary mb-1.5">
                      {isMy ? "ခု အရေအတွက်" : "Quantity (Pcs)"}
                    </label>
                    <div className="flex items-center bg-bg-base border border-border rounded-xl p-0.5 h-12">
                      <button
                        type="button"
                        aria-label={isMy ? "ခု ၁ ခုလျှော့မည်" : "Decrease pieces"}
                        onClick={() => handleStepQty("piece", -1)}
                        className="w-11 h-full rounded-lg text-text-primary hover:bg-bg-subtle active:scale-95 font-bold text-lg flex items-center justify-center shrink-0 transition-transform touch-manipulation cursor-pointer"
                      >
                        −
                      </button>
                      <input
                        autoComplete="off"
                        type="number"
                        inputMode="numeric"
                        min="0"
                        value={pieces}
                        onChange={(e) => setPieces(Math.max(0, parseInt(e.target.value, 10) || 0))}
                        className="w-full min-w-0 h-full text-center text-sm font-bold text-text-primary font-mono tabular-nums bg-transparent focus:outline-none"
                      />
                      <button
                        type="button"
                        aria-label={isMy ? "ခု ၁ ခုတိုးမည်" : "Increase pieces"}
                        onClick={() => handleStepQty("piece", 1)}
                        className="w-11 h-full rounded-lg bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/15 active:scale-95 font-bold text-lg flex items-center justify-center shrink-0 transition-transform touch-manipulation cursor-pointer"
                      >
                        +
                      </button>
                    </div>
                  </div>

                  {(() => {
                    const missingPieceCost = pieces > 0 && currentPieceCost <= 0;
                    return (
                      <div>
                        <label className="block text-xs font-semibold text-text-secondary mb-1.5">
                          {isMy ? "တစ်ခုဝယ်စျေး" : "Buying Price / Pc"} <span className="text-rose-500">*</span>
                        </label>
                        <div className="relative flex items-center">
                          <input
                            autoComplete="off"
                            type="number"
                            inputMode="decimal"
                            min="0"
                            value={pieceCostStr}
                            onChange={(e) => handlePieceCostChange(e.target.value)}
                            placeholder="0"
                            className={`w-full h-12 bg-bg-base border rounded-xl px-3 py-2 pr-12 text-sm font-bold text-text-primary font-mono tabular-nums focus:outline-none focus:ring-2 transition-colors duration-200 ${
                              missingPieceCost
                                ? "border-amber-500/70 focus:ring-amber-500/20 focus:border-amber-500"
                                : "border-border focus:ring-brand/20 focus:border-brand"
                            }`}
                          />
                          <span className="absolute right-3 text-xs font-bold text-text-muted font-mono pointer-events-none">MMK</span>
                        </div>
                        {missingPieceCost && (
                          <p className="mt-1.5 text-[11px] font-medium text-amber-600 dark:text-amber-400 leading-tight">
                            {isMy ? "ဝယ်စျေး ထည့်ပါ" : "Please enter buying price"}
                          </p>
                        )}
                      </div>
                    );
                  })()}
                </div>
              </div>
            )}
          </section>

          {/* SECTION C: SELLING PRICES (SEPARATE OPTIONAL SECTION) */}
          <section className="bg-bg-base border-y border-border/70 px-4 py-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <div className="w-7 h-7 rounded-lg bg-brand/10 text-brand flex items-center justify-center shrink-0">
                  <TagIcon className="w-4 h-4" />
                </div>
                <span className="text-xs font-bold text-text-primary uppercase tracking-wider">
                  {isMy ? "ရောင်းဈေး သတ်မှတ်ချက်" : "Selling Prices"}
                </span>
              </div>
              <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-bg-subtle border border-border text-text-muted">
                {isMy ? "မဖြစ်မနေ မဟုတ်ပါ" : "Optional"}
              </span>
            </div>

            <div className={`grid ${selectedUnitMode === "BOTH" ? "grid-cols-2" : "grid-cols-1"} gap-3`}>
              {selectedUnitMode !== "PIECE" && (
                <div>
                  <label className="block text-xs font-semibold text-text-secondary mb-1.5">
                    {isMy ? "တစ်ဖာရောင်းစျေး" : "Selling Price / Box"}
                  </label>
                  <div className="relative flex items-center">
                    <input
                      autoComplete="off"
                      type="number"
                      inputMode="decimal"
                      min="0"
                      value={sellBoxStr}
                      onChange={(e) => {
                        setSellBoxStr(e.target.value);
                        setSellingBoxDirty(true);
                      }}
                      placeholder="0"
                      className="w-full h-12 bg-bg-subtle border border-border rounded-xl px-3 py-2 pr-12 text-sm font-bold text-text-primary font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-brand/20 focus:border-brand focus:bg-bg-base transition-colors duration-200"
                    />
                    <span className="absolute right-3 text-xs font-bold text-text-muted font-mono pointer-events-none">MMK</span>
                  </div>
                </div>
              )}

              {selectedUnitMode !== "BOX" && (
                <div>
                  <label className="block text-xs font-semibold text-text-secondary mb-1.5">
                    {isMy ? "တစ်ခုရောင်းစျေး" : "Selling Price / Pc"}
                  </label>
                  <div className="relative flex items-center">
                    <input
                      autoComplete="off"
                      type="number"
                      inputMode="decimal"
                      min="0"
                      value={sellPieceStr}
                      onChange={(e) => {
                        setSellPieceStr(e.target.value);
                        setSellingPieceDirty(true);
                      }}
                      placeholder="0"
                      className="w-full h-12 bg-bg-subtle border border-border rounded-xl px-3 py-2 pr-12 text-sm font-bold text-text-primary font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-brand/20 focus:border-brand focus:bg-bg-base transition-colors duration-200"
                    />
                    <span className="absolute right-3 text-xs font-bold text-text-muted font-mono pointer-events-none">MMK</span>
                  </div>
                </div>
              )}
            </div>
          </section>

          {/* SECTION D: SHIPPING COST (SEPARATE OPTIONAL SECTION) */}
          <section className="bg-bg-base border-y border-border/70 px-4 py-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <div className="w-7 h-7 rounded-lg bg-amber-500/10 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
                  <TruckIcon className="w-4 h-4" />
                </div>
                <label className="text-xs font-bold text-text-primary uppercase tracking-wider">
                  {isMy ? "သယ်ယူစရိတ် (ဤကုန်ပစ္စည်း)" : "Shipping Cost (This Product)"}
                </label>
              </div>
              <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-bg-subtle border border-border text-text-muted">
                {isMy ? "မဖြစ်မနေ မဟုတ်ပါ" : "Optional"}
              </span>
            </div>
            <div className="relative flex items-center">
              <input
                autoComplete="off"
                type="number"
                inputMode="decimal"
                min="0"
                value={itemShippingStr}
                onChange={(e) => setItemShippingStr(e.target.value)}
                placeholder="0"
                className="w-full h-12 bg-bg-subtle border border-border rounded-xl px-3 py-2 pr-12 text-sm font-bold text-text-primary font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-brand/20 focus:border-brand focus:bg-bg-base transition-colors duration-200"
              />
              <span className="absolute right-3 text-xs font-bold text-text-muted font-mono pointer-events-none">MMK</span>
            </div>
          </section>

        </div>

        {/* Thumb-Zone Sticky Subtotal + Action Dock */}
        <div
          className="px-3.5 pt-2.5 bg-bg-base border-t border-border shrink-0 z-20 shadow-lg space-y-2.5"
          style={{
            paddingBottom: onFullScreenChange
              ? "max(14px, env(safe-area-inset-bottom))"
              : "calc(64px + max(14px, env(safe-area-inset-bottom)))",
          }}
        >
          <div className="flex items-center justify-between text-xs px-0.5">
            <div>
              <span className="font-semibold text-text-secondary">
                {isMy ? "ပစ္စည်းအဝယ်တန်ဖိုး စုစုပေါင်း" : "Product Subtotal"}
              </span>
              {currentItemShipping > 0 && (
                <div className="text-[11px] font-mono tabular-nums text-text-muted">
                  {isMy ? "ကုန်" : "Goods"} {currentPage2LineTotal.toLocaleString()} + {isMy ? "ပို့ခ" : "Ship"} {currentItemShipping.toLocaleString()}
                </div>
              )}
            </div>
            <span className="text-base font-black font-mono tabular-nums text-brand">
              {(currentPage2LineTotal + currentItemShipping).toLocaleString()}{" "}
              <span className="text-xs font-bold text-text-muted">MMK</span>
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <MobileButton
              variant="secondary"
              size="lg"
              fullWidth
              className="min-h-[48px]"
              onClick={() => setActiveScreen("order")}
            >
              {isMy ? "ပယ်ဖျက်မည်" : "Cancel"}
            </MobileButton>
            <MobileButton
              variant="primary"
              size="lg"
              fullWidth
              className="min-h-[48px]"
              onClick={handleSaveProductToOrder}
              disabled={(!productName && !prodSearch.trim()) || isDateRangeInvalid}
            >
              {editingItemId
                ? (isMy ? "သိမ်းဆည်းမည်" : "Save Item")
                : (isMy ? "အဝယ်စာရင်းတွင် ထည့်မည်" : "Add to Stock In")}
            </MobileButton>
          </div>
        </div>

        {/* Slide-Up Panel for New Product */}
        {renderNewProductPanel()}

      </div>
    );
  }

  // =========================================================================
  // VIEW RENDER: PAGE 1 (MAIN MULTI-PRODUCT STOCK IN ORDER)
  // =========================================================================
  return (
    <div className="flex flex-col h-full max-w-lg mx-auto bg-bg-subtle">


      {/* Top Utility Bar with Order No, Status Pill & Actions */}
      <div className="px-3.5 py-2 border-b border-border bg-bg-base flex items-center justify-between gap-2 shrink-0 z-10">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-xs font-mono font-bold text-brand bg-brand/10 px-2.5 py-1 rounded-lg border border-brand/20 shrink-0 tabular-nums">
            {editingOrder?.purchaseNo || purchaseNo}
          </span>
          {editingOrder ? (
            <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-amber-700 dark:text-amber-300 bg-amber-500/10 border border-amber-500/25 px-2 py-0.5 rounded-full truncate">
              <span className="w-1.5 h-1.5 rounded-full bg-amber-500 shrink-0" />
              {isMy ? "ပြင်ဆင်နေသည်" : "Editing"}
            </span>
          ) : hasDraftChanges ? (
            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300 bg-emerald-500/10 border border-emerald-500/20 px-2 py-0.5 rounded-full truncate">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" />
              {isMy ? "မူကြမ်းသိမ်းပြီး" : "Draft saved"}
            </span>
          ) : null}
        </div>

        <div className="flex items-center gap-2 shrink-0">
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

          {editingOrder ? (
            <MobileButton
              variant="destructive-ghost"
              size="sm"
              className="min-h-[36px]"
              onClick={handleCancelEdit}
            >
              {isMy ? "ပယ်ဖျက်မည်" : "Cancel"}
            </MobileButton>
          ) : (orderItems.length > 0 || supplierName.trim() || (deliveryFeeStr && deliveryFeeStr !== "0")) && (
            <MobileButton
              variant="destructive-ghost"
              size="sm"
              className="min-h-[36px]"
              onClick={handleClearEntireOrder}
            >
              {isMy ? "ရှင်းမည်" : "Clear"}
            </MobileButton>
          )}
        </div>
      </div>

      {/* Scrollable Full-Bleed Canvas */}
      <div className="flex-1 overflow-y-auto overscroll-y-contain space-y-2.5 pb-6">

        {/* SECTION 1: SUPPLIER & PURCHASE INFO */}
        <section className="bg-bg-base border-y border-border/70 px-4 py-4 space-y-3.5">
          <div className="flex items-center gap-2">
            <div className="w-7 h-7 rounded-lg bg-brand/10 text-brand flex items-center justify-center shrink-0">
              <CalendarIcon className="w-4 h-4" />
            </div>
            <span className="text-xs font-bold text-text-primary uppercase tracking-wider">
              {isMy ? "ပေးသွင်းသူနှင့် ရက်စွဲ" : "Supplier & Order Info"}
            </span>
          </div>

          <MobileCreatableSelect
            session={session}
            options={suppliers}
            value={supplierName}
            onChange={(name, id) => {
              setSupplierName(name);
              setSelectedSupplier(typeof id === "number" ? { id, name } : null);
            }}
            onCreated={(created) => {
              if (created?.id) {
                setSelectedSupplier({ id: Number(created.id), name: created.name });
              }
              void onRefreshData?.("meta");
            }}
            endpoint="/api/grocery/suppliers"
            label={isMy ? "ပေးသွင်းသူ *" : "Supplier *"}
            newModalTitle={isMy ? "ပေးသွင်းသူအသစ် ထည့်ရန်" : "New Supplier"}
            newInputLabel={isMy ? "ပေးသွင်းသူအမည်" : "Supplier Name"}
            newInputPlaceholder={isMy ? "ဥပမာ - Golden Lion Trading..." : "e.g. Golden Lion Trading..."}
            allowEmptyOption
            emptyOptionLabel={isMy ? "ပေးသွင်းသူ ရွေးချယ်ပါ..." : "Select supplier..."}
            lang={lang}
            selectClassName="px-3.5 py-2.5 min-h-[44px] text-sm"
          />

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-text-secondary mb-1.5">
                {isMy ? "အဝယ်ရက်စွဲ" : "Purchase Date"}
              </label>
              <input
                type="date"
                value={purchaseDate}
                onChange={(e) => setPurchaseDate(e.target.value)}
                className="w-full min-w-0 min-h-[44px] bg-bg-subtle border border-border rounded-xl px-3 py-2.5 text-sm font-semibold text-text-primary font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-brand/20 focus:border-brand focus:bg-bg-base transition-colors duration-200"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-text-secondary mb-1.5">
                {isMy ? "သယ်ယူစရိတ်" : "Shipping Cost"}
              </label>
              <div className="relative flex items-center">
                <input
                  autoComplete="off"
                  type="number"
                  inputMode="decimal"
                  min="0"
                  value={deliveryFeeStr}
                  onChange={(e) => setDeliveryFeeStr(e.target.value)}
                  placeholder="0"
                  className="w-full min-h-[44px] bg-bg-subtle border border-border rounded-xl px-3 py-2.5 pr-12 text-sm font-bold text-text-primary font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-brand/20 focus:border-brand focus:bg-bg-base transition-colors duration-200"
                />
                <span className="absolute right-3 text-xs font-bold text-text-muted font-mono pointer-events-none">MMK</span>
              </div>
            </div>
          </div>
        </section>

        {/* SECTION 2: PRODUCTS IN THIS STOCK IN */}
        <section className="bg-bg-base border-y border-border/70 px-4 py-4 space-y-3">
          {/* Header */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <div className="w-7 h-7 rounded-lg bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                <PackageIcon className="w-4 h-4" />
              </div>
              <span className="text-xs font-bold text-text-primary uppercase tracking-wider truncate">
                {isMy ? "ကုန်ပစ္စည်းများ" : "Products"}
              </span>
              <span className="text-xs font-mono font-bold tabular-nums px-2 py-0.5 rounded-full bg-bg-subtle border border-border text-text-secondary shrink-0">
                {orderItems.length}
              </span>
            </div>

            <MobileButton
              variant="primary"
              size="sm"
              className="min-h-[38px] px-3.5 rounded-xl"
              onClick={handleOpenPage2ForNew}
              icon={<PlusIcon className="w-3.5 h-3.5" />}
            >
              {isMy ? "ပစ္စည်းထည့်မည်" : "Add Product"}
            </MobileButton>
          </div>

          {/* Product Items List */}
          {orderItems.length === 0 ? (
            <div
              role="button"
              tabIndex={0}
              onClick={handleOpenPage2ForNew}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  handleOpenPage2ForNew();
                }
              }}
              className="py-8 px-4 rounded-xl border border-dashed border-border-strong/70 bg-bg-subtle/40 hover:bg-bg-subtle/80 hover:border-brand/40 transition-colors duration-200 text-center cursor-pointer space-y-2 touch-manipulation"
            >
              <div className="w-11 h-11 rounded-2xl bg-bg-base border border-border mx-auto flex items-center justify-center text-text-muted shadow-2xs">
                <PackageIcon className="w-5 h-5" />
              </div>
              <p className="text-sm font-bold text-text-primary">
                {isMy ? "ဤအဝယ်စာရင်းတွင် ကုန်ပစ္စည်း မရှိသေးပါ" : "No products added yet"}
              </p>
              <p className="text-xs text-text-muted">
                {isMy ? "ပထမဆုံး ကုန်ပစ္စည်းထည့်ရန် ဤနေရာကို နှိပ်ပါ" : "Tap here to add your first item."}
              </p>
            </div>
          ) : (
            <div className="divide-y divide-border/70">
              {orderItems.map((item) => (
                <div
                  key={item.id}
                  onClick={() => handleOpenPage2ForEdit(item)}
                  className="py-3 first:pt-1 last:pb-1 hover:bg-bg-subtle/40 transition-colors duration-150 flex items-start gap-3 cursor-pointer group animate-fade-in touch-manipulation"
                >
                  {/* Left: Product Thumbnail */}
                  <div className="w-14 h-14 rounded-xl bg-bg-subtle border border-border flex items-center justify-center shrink-0 overflow-hidden text-text-muted shadow-2xs">
                    {item.imageUrl ? (
                      <img
                        src={resolveGroceryImageUrl(item.imageUrl)}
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

                  {/* Right Content Area */}
                  <div className="min-w-0 flex-1 space-y-1.5">
                    {/* Line 1: Product Name + Accessible Delete Button */}
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <h4 className="text-sm font-bold text-text-primary line-clamp-2 leading-[1.7] py-0.5 group-hover:text-brand transition-colors">
                          {item.name}
                        </h4>
                        {/* Quantity Pill */}
                        <div className="mt-1 flex items-center flex-wrap gap-1.5">
                          <span className="inline-flex items-center gap-1 text-xs font-mono font-bold tabular-nums text-brand bg-brand/10 border border-brand/20 px-2 py-0.5 rounded-md">
                            {item.boxes > 0 && (
                              <span>{item.boxes} {item.boxes === 1 ? (isMy ? "ဖာ" : "Box") : (isMy ? "ဖာ" : "Boxes")}</span>
                            )}
                            {item.boxes > 0 && item.pieces > 0 && <span className="opacity-50">·</span>}
                            {item.pieces > 0 && (
                              <span>{item.pieces} {item.pieces === 1 ? (isMy ? "ခု" : "Pc") : (isMy ? "ခု" : "Pcs")}</span>
                            )}
                          </span>
                          {item.expDate && (
                            <span className="inline-flex items-center text-[11px] font-mono tabular-nums text-text-secondary bg-bg-base border border-border px-1.5 py-0.5 rounded-md">
                              {isMy ? "ကုန်" : "EXP"} {item.expDate}
                            </span>
                          )}
                        </div>
                      </div>

                      <button
                        type="button"
                        aria-label={isMy ? `${item.name} ဖျက်မည်` : `Remove ${item.name}`}
                        title={isMy ? "ဖျက်မည်" : "Delete product"}
                        onClick={(e) => handleRemoveOrderItem(item.id, e)}
                        className="min-w-[40px] min-h-[40px] -mt-1 -mr-1 rounded-xl flex items-center justify-center text-text-muted hover:text-rose-600 hover:bg-rose-500/10 active:scale-90 transition-colors shrink-0 touch-manipulation cursor-pointer"
                      >
                        <TrashIcon className="w-4 h-4" />
                      </button>
                    </div>

                    {/* Line 2: Unit Prices + Right-Aligned Subtotal */}
                    <div className="flex items-end justify-between gap-2 pt-1 border-t border-border/50">
                      <div className="flex items-center flex-wrap gap-x-2 gap-y-0.5 text-[11px] font-mono tabular-nums text-text-muted">
                        {(item.boxes > 0 || item.pricePerBox > 0) && (
                          <span>
                            {isMy ? "ဖာ" : "Box"}: <strong className="text-text-secondary font-semibold">{item.pricePerBox.toLocaleString()}</strong>
                          </span>
                        )}
                        {(item.pieces > 0 || item.pricePerPiece > 0) && (
                          <span>
                            {isMy ? "ခု" : "Pc"}: <strong className="text-text-secondary font-semibold">{item.pricePerPiece.toLocaleString()}</strong>
                          </span>
                        )}
                        {Number(item.shippingCost || 0) > 0 && (
                          <span>
                            {isMy ? "သယ်ယူခ" : "Ship"}: <strong className="text-text-secondary font-semibold">{Number(item.shippingCost).toLocaleString()}</strong>
                          </span>
                        )}
                      </div>

                      <div className="text-right shrink-0">
                        <span className="text-sm font-black font-mono tabular-nums text-brand tracking-tight">
                          {item.lineTotal.toLocaleString()}
                        </span>{" "}
                        <span className="text-[11px] font-bold text-text-muted font-mono">MMK</span>
                      </div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* SECTION 3: INVOICE / RECEIPT PHOTOS */}
        <section className="bg-bg-base border-y border-border/70 px-4 py-4">
          <MobilePhotoGalleryUploader
            photos={orderPhotos}
            onChange={setOrderPhotos}
            uploadFolder="purchases"
            session={session}
            title={isMy ? "ဘောင်ချာ / ပြေစာ ဓာတ်ပုံ" : "Invoice / Receipt Photos"}
            subtitle={isMy ? "မဖြစ်မနေ မဟုတ်ပါ" : "Optional receipt photos"}
            lang={lang}
          />
        </section>

        {/* SECTION 4: COST SUMMARY */}
        <section className="bg-bg-base border-y border-border/70 px-4 py-4 space-y-2.5 text-sm">
          <div className="flex items-center justify-between text-text-secondary">
            <span className="font-medium">
              {isMy ? `ကုန်ပစ္စည်းတန်ဖိုး (${orderItems.length} မျိုး)` : `Goods Total (${orderItems.length} products)`}
            </span>
            <span className="text-text-primary font-semibold font-mono tabular-nums">{orderGoodsCost.toLocaleString()} MMK</span>
          </div>

          <div className="flex items-center justify-between text-text-secondary">
            <span className="font-medium">{isMy ? "သယ်ယူစရိတ်" : "Shipping Cost"}</span>
            <span className="text-text-primary font-semibold font-mono tabular-nums">+{deliveryFee.toLocaleString()} MMK</span>
          </div>

          <div className="pt-2.5 border-t border-border flex items-center justify-between text-text-primary">
            <span className="text-sm font-bold">{isMy ? "စုစုပေါင်းစရိတ်" : "Grand Total"}</span>
            <span className="text-base font-black font-mono tabular-nums text-brand">
              {orderGrandTotal.toLocaleString()} <span className="text-xs font-bold text-text-muted">MMK</span>
            </span>
          </div>
        </section>

      </div>

      {/* Thumb-Zone Sticky Summary + Confirmation Dock */}
      <div
        className="px-3.5 pt-2.5 bg-bg-base border-t border-border shrink-0 z-20 shadow-lg space-y-2.5"
        style={{
          paddingBottom: "calc(64px + max(14px, env(safe-area-inset-bottom)))",
        }}
      >
        {/* Live Grand Total Strip above Primary CTA */}
        <div className="flex items-center justify-between gap-2 px-0.5">
          <div className="flex items-center gap-1.5 text-xs text-text-secondary min-w-0">
            <span className="font-semibold shrink-0">{isMy ? "စုစုပေါင်း" : "Total"}</span>
            {orderItems.length > 0 && (
              <span className="text-[11px] font-mono tabular-nums text-text-muted truncate">
                · {orderItems.length} {isMy ? "မျိုး" : orderItems.length === 1 ? "item" : "items"}
                {totalOrderUnitsSummary.totalBoxes > 0 ? ` (${totalOrderUnitsSummary.totalBoxes} ${isMy ? "ဖာ" : "box"}` : ""}
                {totalOrderUnitsSummary.totalBoxes > 0 && totalOrderUnitsSummary.totalPieces > 0 ? ` ${totalOrderUnitsSummary.totalPieces} ${isMy ? "ခု" : "pc"})` : totalOrderUnitsSummary.totalBoxes > 0 ? ")" : totalOrderUnitsSummary.totalPieces > 0 ? ` (${totalOrderUnitsSummary.totalPieces} ${isMy ? "ခု" : "pc"})` : ""}
              </span>
            )}
          </div>
          <div className="text-base font-black font-mono tabular-nums text-text-primary shrink-0">
            {orderGrandTotal.toLocaleString()}{" "}
            <span className="text-xs font-bold text-text-muted">MMK</span>
          </div>
        </div>

        <div className={editingOrder ? "grid grid-cols-2 gap-2.5" : ""}>
          {editingOrder && (
            <MobileButton
              variant="secondary"
              size="lg"
              fullWidth
              className="min-h-[48px]"
              onClick={handleCancelEdit}
            >
              {isMy ? "ပယ်ဖျက်မည်" : "Cancel"}
            </MobileButton>
          )}
          <MobileButton
            variant="primary"
            size="lg"
            fullWidth
            className="min-h-[48px]"
            onClick={handleSubmitStockInOrder}
            disabled={isSubmitting || orderItems.length === 0}
            icon={<CheckIcon className="w-4 h-4" />}
            iconPosition="right"
          >
            {isSubmitting
              ? editingOrder
                ? (isMy ? "သိမ်းဆည်းနေသည်..." : "Saving...")
                : (isMy ? "သိမ်းဆည်းနေသည်..." : "Recording Stock In...")
              : editingOrder
              ? (isMy ? "ပြင်ဆင်မှု သိမ်းဆည်းမည်" : "Save Changes")
              : (isMy ? "အဝယ်အတည်ပြုမည်" : "Confirm Stock In")}
          </MobileButton>
        </div>
      </div>

      {/* Slide-Up Panel for New Product */}
      {renderNewProductPanel()}

    </div>
  );

  // =========================================================================
  // HELPER: RENDER SLIDE-UP PRODUCT MODAL PANEL
  // =========================================================================
  function renderNewProductPanel() {
    if (!isPanelOpen) return null;

    return (
      <div
        className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex flex-col justify-end z-50 animate-fade-in"
        onClick={() => !isSavingPanel && setIsPanelOpen(false)}
      >
        <div
          className="bg-bg-base rounded-t-3xl shadow-2xl border-t border-border flex flex-col max-h-[88vh] max-w-lg mx-auto w-full animate-slide-up"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Mobile Bottom-Sheet Drag Handle */}
          <div className="pt-2.5 pb-1 flex justify-center shrink-0">
            <div className="w-10 h-1 rounded-full bg-border-strong/70" />
          </div>

          <div className="px-4 pb-3 pt-1 flex items-center justify-between border-b border-border shrink-0">
            <div>
              <h3 className="text-base font-black text-text-primary flex items-center gap-2">
                <PackageIcon className="w-4 h-4 text-brand" />
                <span>
                  {isPanelEdit
                    ? (isMy ? "ကုန်ပစ္စည်း ပြင်ဆင်ခြင်း" : "Edit Product")
                    : (isMy ? "ပစ္စည်းအသစ် ထည့်သွင်းခြင်း" : "New Product")}
                </span>
              </h3>
              <p className="text-xs text-text-muted mt-0.5">
                {isPanelEdit
                  ? (isMy ? "ကုန်ပစ္စည်း အချက်အလက် ပြင်ဆင်မည်" : "Update product information")
                  : (isMy ? "ပစ္စည်းစာရင်းတွင် အသစ်ထည့်မည်" : "Add a product to the catalog")}
              </p>
            </div>
            <button
              type="button"
              aria-label="Close"
              onClick={() => {
                isPanelCreateOpenRef.current = false;
                setPanelArchivedProduct(null);
                setIsPanelOpen(false);
              }}
              className="min-w-[44px] min-h-[44px] -mr-1.5 rounded-full flex items-center justify-center text-text-muted hover:text-text-primary hover:bg-bg-subtle active:scale-90 transition-transform touch-manipulation cursor-pointer"
            >
              <XIcon className="w-5 h-5" />
            </button>
          </div>

          <div className="p-4 overflow-y-auto overscroll-y-contain space-y-3.5 flex-1">
            {panelArchivedProduct ? (
              <div className="space-y-4 py-2">
                <div className="p-3.5 rounded-2xl bg-amber-500/10 border border-amber-500/30 text-amber-800 dark:text-amber-200 text-xs leading-relaxed">
                  <div className="font-bold text-sm mb-1">
                    {isMy ? "ဖျက်ထားသော စာရင်းထဲတွင် ရှိနေပါသည်" : "Found in Deleted List"}
                  </div>
                  {isMy
                    ? `"${panelArchivedProduct.name}" (${panelArchivedProduct.sku_code || ""}) သည် ဖျက်ထားသောစာရင်းထဲတွင် ရှိနေပါသည်။ ယင်းကို ပြန်လည်ထည့်သွင်း (Restore) လိုပါသလား?`
                    : `"${panelArchivedProduct.name}" (${panelArchivedProduct.sku_code || ""}) is currently in the deleted list. Would you like to restore and select it?`}
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  <MobileButton
                    type="button"
                    variant="secondary"
                    size="lg"
                    fullWidth
                    className="min-h-[48px]"
                    disabled={isRestoringPanelArchived}
                    onClick={() => setPanelArchivedProduct(null)}
                  >
                    {isMy ? "နောက်သို့" : "Back"}
                  </MobileButton>
                  <MobileButton
                    type="button"
                    variant="primary"
                    size="lg"
                    fullWidth
                    className="min-h-[48px]"
                    disabled={isRestoringPanelArchived}
                    onClick={handleRestorePanelArchived}
                  >
                    {isRestoringPanelArchived
                      ? (isMy ? "ပြန်ထည့်နေသည်..." : "Restoring...")
                      : (isMy ? "ပြန်လည်ထည့်သွင်းမည်" : "Restore")}
                  </MobileButton>
                </div>
              </div>
            ) : (
              <>
                <div>
                  <label className="block text-xs font-bold text-text-primary mb-1.5">
                    {isMy ? "ကုန်ပစ္စည်းအမည် *" : "Product Name *"}
                  </label>
                  <input
                    autoComplete="off"
                    type="text"
                    value={panelName}
                    onChange={(e) => setPanelName(e.target.value)}
                    placeholder={isMy ? "ဥပမာ - Royal Myanmar Tea 30ထုပ်" : "e.g. Lotte Choco Pie 12pcs"}
                    className="w-full min-h-[44px] bg-bg-subtle border border-border rounded-xl px-3.5 py-2.5 text-sm font-semibold text-text-primary focus:outline-none focus:ring-2 focus:ring-brand/20 focus:border-brand focus:bg-bg-base transition-colors duration-200"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <MobileCategorySelect
                    session={session}
                    categories={categories}
                    value={panelCategory}
                    onChange={(name) => setPanelCategory(name)}
                    lang={lang}
                    onCategoryCreated={() => onRefreshData?.("meta")}
                  />

                  <div>
                    <label className="block text-xs font-semibold text-text-secondary mb-1.5">
                      {isMy ? "ကုန်ပစ္စည်းကုဒ်" : "Stock Code / SKU"}
                    </label>
                    <input
                      autoComplete="off"
                      type="text"
                      value={panelCode}
                      onChange={(e) => {
                        panelCodeTouchedRef.current = true;
                        setPanelCode(e.target.value);
                      }}
                      placeholder="BW-1"
                      className="w-full min-h-[44px] bg-bg-subtle border border-border rounded-xl px-3 py-2 text-sm font-semibold text-text-primary font-mono focus:outline-none focus:ring-2 focus:ring-brand/20 focus:border-brand focus:bg-bg-base transition-colors duration-200"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-bold text-text-primary mb-1.5">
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
                          setPanelUnitMode(opt.id);
                          if (opt.id === "BOTH") {
                            setPanelUnits((prev) => (prev < 2 ? 2 : prev));
                          } else {
                            setPanelUnits(1);
                          }
                        }}
                        className={`min-h-[44px] py-2 px-2 rounded-xl text-xs font-bold border transition-colors duration-150 touch-manipulation cursor-pointer ${
                          panelUnitMode === opt.id
                            ? "bg-brand text-white border-brand shadow-xs"
                            : "bg-bg-subtle text-text-secondary border-border hover:text-text-primary"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                {panelUnitMode === "BOTH" && (
                  <div>
                    <label className="block text-xs font-bold text-text-primary mb-1.5">
                      {isMy ? "တစ်ဖာပါဝင်မှု" : "Pcs in 1 Box"}
                    </label>
                    <div className="relative flex items-center">
                      <input
                        autoComplete="off"
                        type="number"
                        inputMode="numeric"
                        min="2"
                        value={panelUnits}
                        onChange={(e) => setPanelUnits(Math.max(2, parseInt(e.target.value, 10) || 2))}
                        className="w-full min-h-[44px] bg-bg-subtle border border-border rounded-xl px-3.5 py-2.5 pr-24 text-sm font-bold text-text-primary font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-brand/20 focus:border-brand focus:bg-bg-base transition-colors duration-200"
                      />
                      <span className="absolute right-3 text-xs font-bold text-text-muted font-mono pointer-events-none">{isMy ? "ခု / ဖာ" : "pcs in 1 box"}</span>
                    </div>
                  </div>
                )}

                {/* Selling Prices inside New / Edit Product Slide-Up Panel */}
                <div className={`grid ${panelUnitMode === "BOTH" ? "grid-cols-2" : "grid-cols-1"} gap-3`}>
                  {panelUnitMode !== "PIECE" && (
                    <div>
                      <label className="block text-xs font-bold text-text-primary mb-1.5">
                        {isMy ? "တစ်ဖာရောင်းဈေး" : "Selling Price / Box"}
                      </label>
                      <div className="relative flex items-center">
                        <input
                          autoComplete="off"
                          type="number"
                          inputMode="decimal"
                          min="0"
                          value={panelSellBoxStr}
                          onChange={(e) => setPanelSellBoxStr(e.target.value)}
                          placeholder="0"
                          className="w-full min-h-[44px] bg-bg-subtle border border-border rounded-xl px-3 py-2 pr-12 text-sm font-bold text-text-primary font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-brand/20 focus:border-brand focus:bg-bg-base transition-colors duration-200"
                        />
                        <span className="absolute right-3 text-xs font-bold text-text-muted font-mono pointer-events-none">MMK</span>
                      </div>
                    </div>
                  )}

                  {panelUnitMode !== "BOX" && (
                    <div>
                      <label className="block text-xs font-bold text-text-primary mb-1.5">
                        {isMy ? "တစ်ခုရောင်းဈေး" : "Selling Price / Pc"}
                      </label>
                      <div className="relative flex items-center">
                        <input
                          autoComplete="off"
                          type="number"
                          inputMode="decimal"
                          min="0"
                          value={panelSellPieceStr}
                          onChange={(e) => setPanelSellPieceStr(e.target.value)}
                          placeholder="0"
                          className="w-full min-h-[44px] bg-bg-subtle border border-border rounded-xl px-3 py-2 pr-12 text-sm font-bold text-text-primary font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-brand/20 focus:border-brand focus:bg-bg-base transition-colors duration-200"
                        />
                        <span className="absolute right-3 text-xs font-bold text-text-muted font-mono pointer-events-none">MMK</span>
                      </div>
                    </div>
                  )}
                </div>

                {/* Product Photo Upload (Multiple photos with Cover Photo selection) */}
                <MobilePhotoGalleryUploader
                  photos={panelImages}
                  onChange={setPanelImages}
                  uploadFolder="products"
                  session={session}
                  title={isMy ? "ကုန်ပစ္စည်း ဓာတ်ပုံများ" : "Product Photos"}
                  lang={lang}
                  supportsCover
                  coverIndex={panelCoverIndex}
                  onSetCoverIndex={setPanelCoverIndex}
                  className="pt-3 border-t border-border"
                />
              </>
            )}
          </div>

          {/* Docked Bottom Actions Bar with Safe Area */}
          {!panelArchivedProduct && (
            <div
              className="px-3.5 pt-3 bg-bg-base border-t border-border shrink-0 grid grid-cols-2 gap-2.5 shadow-md"
              style={{ paddingBottom: "max(16px, env(safe-area-inset-bottom))" }}
            >
              <MobileButton
                variant="secondary"
                size="lg"
                fullWidth
                className="min-h-[48px]"
                disabled={isSavingPanel}
                onClick={() => {
                  isPanelCreateOpenRef.current = false;
                  setIsPanelOpen(false);
                }}
              >
                {isMy ? "ပယ်ဖျက်မည်" : "Cancel"}
              </MobileButton>
              <MobileButton
                variant="primary"
                size="lg"
                fullWidth
                className="min-h-[48px]"
                disabled={isSavingPanel}
                onClick={handleSavePanelProduct}
              >
                {isSavingPanel
                  ? (isMy ? "သိမ်းဆည်းနေသည်..." : "Saving...")
                  : (isMy ? "သိမ်းဆည်းမည်" : "Save Product")}
              </MobileButton>
            </div>
          )}

        </div>
      </div>
    );
  }
}
