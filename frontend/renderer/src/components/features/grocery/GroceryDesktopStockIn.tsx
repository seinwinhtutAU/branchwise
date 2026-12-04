import React, { useState, useMemo, useEffect, useRef } from "react";
import type { Session } from "@renderer/lib/auth";
import { useToast } from "@renderer/lib/useToast";
import { useUnsavedChangesWarning } from "./GroceryOrderConflict";
import { Button } from "@renderer/components/ui/Button";
import { Input } from "@renderer/components/ui/Input";
import {
  TableContainer,
  Tbody,
  Td,
  Th,
  Thead,
  Tr,
} from "@renderer/components/ui/Table";
import { getLocalTodayString } from "./mobile/dateUtils";
import { resolveGroceryImageUrl } from "./resolveGroceryImageUrl";
import { getNextDailyOrderNo, getNextStockCode } from "./groceryNumbering";
import {
  extractGroceryErrorMessage,
  getGroceryApiBaseUrl,
  getGroceryAuthHeaders,
  getSubmissionIdempotencyKey,
  invalidateGroceryOfflineCaches,
} from "./groceryApi";
import {
  computePurchaseLineGoods,
  resolveUnitMode,
  type GroceryUnitMode,
} from "./groceryDomainMath";
import {
  ArrowLeftIcon,
  CalendarIcon,
  CameraIcon,
  CheckIcon,
  EditIcon,
  PackageIcon,
  PlusIcon,
  ReceiptIcon,
  SearchIcon,
  TrashIcon,
  TruckIcon,
  XIcon,
} from "./mobile/mobileIcons";

export interface DesktopStockInOrderItem {
  id: string;
  productId: number;
  name: string;
  skuCode: string;
  imageUrl?: string | null;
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
}

export interface DesktopEditingStockInOrder {
  purchaseNo: string;
  orderId?: number | null;
  orderVersion?: number;
  purchaseDate: string;
  supplierId: number | null;
  supplierName: string;
  ids: number[];
  freightTotal: number;
  imageUrl?: string | null;
  imageUrls?: string[];
  items: DesktopStockInOrderItem[];
}

interface GroceryDesktopStockInProps {
  session: Session | null;
  branchId: string;
  products: any[];
  inventory?: any[];
  categories: any[];
  suppliers: any[];
  purchasesHistory: any[];
  editingOrder?: DesktopEditingStockInOrder | null;
  lang?: "en" | "my";
  onCancel: () => void;
  onCompleted: (scope?: "all" | "meta" | "sales" | "purchases" | "inventory" | "money") => void | Promise<void>;
  onRefreshData: (scope?: "all" | "meta" | "sales" | "purchases" | "inventory" | "money") => void | Promise<void>;
}

export function GroceryDesktopStockIn({
  session,
  branchId,
  products = [],
  inventory = [],
  categories = [],
  suppliers = [],
  purchasesHistory = [],
  editingOrder = null,
  lang = "en",
  onCancel,
  onCompleted,
  onRefreshData,
}: GroceryDesktopStockInProps): React.JSX.Element {
  const showToast = useToast();
  const apiBaseUrl = getGroceryApiBaseUrl();
  const isMy = lang === "my";

  const headers = useMemo(() => getGroceryAuthHeaders(session, true), [session]);
  const submitKeyRef = useRef<{ signature: string; key: string } | null>(null);

  const [purchaseDate, setPurchaseDate] = useState<string>(
    editingOrder?.purchaseDate || getLocalTodayString()
  );

  const nextPurchaseNo = useMemo(() => {
    if (editingOrder?.purchaseNo) return editingOrder.purchaseNo;
    const existingOrderNos = (purchasesHistory || [])
      .map((p: any) => p.purchase_order_no || p.purchaseNo)
      .filter(Boolean);
    return getNextDailyOrderNo("P", purchaseDate, existingOrderNos);
  }, [editingOrder, purchasesHistory, purchaseDate]);

  const [supplierId, setSupplierId] = useState<number | null>(
    editingOrder?.supplierId ?? null
  );
  const [freightStr, setFreightStr] = useState<string>(
    editingOrder ? String(editingOrder.freightTotal || 0) : "0"
  );
  const [orderItems, setOrderItems] = useState<DesktopStockInOrderItem[]>(
    editingOrder?.items || []
  );
  const [receiptImageUrls, setReceiptImageUrls] = useState<string[]>(() => {
    if (editingOrder?.imageUrls && editingOrder.imageUrls.length > 0) {
      return editingOrder.imageUrls;
    }
    return editingOrder?.imageUrl ? [editingOrder.imageUrl] : [];
  });
  const [uploadingReceipt, setUploadingReceipt] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  useUnsavedChangesWarning(Boolean(editingOrder?.orderId));
  const [lightboxImageUrl, setLightboxImageUrl] = useState<string | null>(null);

  // Quick supplier creation
  const [showNewSupplier, setShowNewSupplier] = useState(false);
  const [newSupplierName, setNewSupplierName] = useState("");
  const [savingSupplier, setSavingSupplier] = useState(false);

  // Add / Edit item modal state
  const [showItemModal, setShowItemModal] = useState(false);
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [productSearch, setProductSearch] = useState("");
  const [selectedProductId, setSelectedProductId] = useState<number | null>(null);
  const [addBoxesStr, setAddBoxesStr] = useState("0");
  const [addPiecesStr, setAddPiecesStr] = useState("0");
  const [addBoxPriceStr, setAddBoxPriceStr] = useState("");
  const [addPiecePriceStr, setAddPiecePriceStr] = useState("");
  const [addSellBoxStr, setAddSellBoxStr] = useState("");
  const [addSellPieceStr, setAddSellPieceStr] = useState("");
  const [addSellingBoxDirty, setAddSellingBoxDirty] = useState(false);
  const [addSellingPieceDirty, setAddSellingPieceDirty] = useState(false);
  const [addShippingCostStr, setAddShippingCostStr] = useState("");
  const [addMfgDate, setAddMfgDate] = useState("");
  const [addExpDate, setAddExpDate] = useState("");

  // Inline New Product Modal state
  const [showNewProductModal, setShowNewProductModal] = useState(false);
  const [newProdName, setNewProdName] = useState("");
  const [newProdCatId, setNewProdCatId] = useState<number | null>(null);
  const [newProdCatName, setNewProdCatName] = useState("");
  const [newProdSku, setNewProdSku] = useState("");
  const [newProdUnitMode, setNewProdUnitMode] = useState<GroceryUnitMode>("PIECE");
  const [newProdUnitsPerBoxStr, setNewProdUnitsPerBoxStr] = useState("1");
  const [newProdSellBoxStr, setNewProdSellBoxStr] = useState("0");
  const [newProdSellPieceStr, setNewProdSellPieceStr] = useState("0");
  const [savingNewProd, setSavingNewProd] = useState(false);
  const [archivedPromptProduct, setArchivedPromptProduct] = useState<any | null>(null);
  const newProdSkuTouchedRef = useRef(false);

  useEffect(() => {
    if (editingOrder) {
      setPurchaseDate(editingOrder.purchaseDate || getLocalTodayString());
      setSupplierId(editingOrder.supplierId ?? null);
      setFreightStr(String(editingOrder.freightTotal || 0));
      setOrderItems(editingOrder.items || []);
      setReceiptImageUrls(
        editingOrder.imageUrls && editingOrder.imageUrls.length > 0
          ? editingOrder.imageUrls
          : editingOrder.imageUrl
          ? [editingOrder.imageUrl]
          : []
      );
    } else {
      setPurchaseDate(getLocalTodayString());
      setSupplierId(null);
      setFreightStr("0");
      setOrderItems([]);
      setReceiptImageUrls([]);
    }
  }, [editingOrder]);

  const filteredProducts = useMemo(() => {
    const q = productSearch.trim().toLowerCase();
    const list = (products || []).filter((p) => p && !p.is_deleted);
    if (!q) return list.slice(0, 50);
    return list
      .filter(
        (p) =>
          (p.name || "").toLowerCase().includes(q) ||
          (p.sku_code || "").toLowerCase().includes(q)
      )
      .slice(0, 50);
  }, [products, productSearch]);

  const invByProductId = useMemo(() => {
    const map = new Map<number, any>();
    (inventory || []).forEach((item: any) => {
      if (item?.product_id != null) map.set(Number(item.product_id), item);
    });
    return map;
  }, [inventory]);

  const [newProdSellPieceAuto, setNewProdSellPieceAuto] = useState(true);

  const selectedProduct = useMemo(
    () => (products || []).find((p) => p.id === selectedProductId) || null,
    [products, selectedProductId]
  );

  const editingItem = useMemo(
    () => (editingItemId ? orderItems.find((it) => it.id === editingItemId) || null : null),
    [orderItems, editingItemId]
  );

  const selectedUnitMode = useMemo<GroceryUnitMode>(
    () => (selectedProduct ? resolveUnitMode(selectedProduct.unit_mode, selectedProduct.units_per_box) : "PIECE"),
    [selectedProduct]
  );

  const productUnitModeMap = useMemo(() => {
    const map = new Map<number, GroceryUnitMode>();
    (products || []).forEach((p: any) => {
      if (p?.id != null) {
        map.set(Number(p.id), resolveUnitMode(p.unit_mode, p.units_per_box));
      }
    });
    return map;
  }, [products]);

  const productImageMap = useMemo(() => {
    const map = new Map<number, string | null>();
    (products || []).forEach((p: any) => {
      if (p?.id != null) {
        map.set(Number(p.id), p.image_url || null);
      }
    });
    return map;
  }, [products]);

  const modalUnitMode = useMemo<GroceryUnitMode>(() => {
    if (editingItem) {
      return (
        productUnitModeMap.get(Number(editingItem.productId)) ??
        resolveUnitMode(undefined, editingItem.unitsPerBox)
      );
    }
    return selectedUnitMode;
  }, [editingItem, productUnitModeMap, selectedUnitMode]);

  const modalUnitsPerBox = useMemo(() => {
    if (editingItem) return Math.max(1, Number(editingItem.unitsPerBox) || 1);
    if (selectedProduct) return Math.max(1, Number(selectedProduct.units_per_box) || 1);
    return 1;
  }, [editingItem, selectedProduct]);

  const resetModalForm = () => {
    setSelectedProductId(null);
    setProductSearch("");
    setAddBoxesStr("0");
    setAddPiecesStr("0");
    setAddBoxPriceStr("");
    setAddPiecePriceStr("");
    setAddSellBoxStr("");
    setAddSellPieceStr("");
    setAddSellingBoxDirty(false);
    setAddSellingPieceDirty(false);
    setAddShippingCostStr("");
    setAddMfgDate("");
    setAddExpDate("");
  };

  const handleOpenAddItemModal = () => {
    setEditingItemId(null);
    resetModalForm();
    setShowItemModal(true);
  };

  const handleOpenEditItemModal = (it: DesktopStockInOrderItem) => {
    setEditingItemId(it.id);
    setSelectedProductId(it.productId);
    setProductSearch(it.name);
    setAddBoxesStr(String(it.boxes));
    setAddPiecesStr(String(it.pieces));
    setAddBoxPriceStr(it.pricePerBox > 0 ? String(it.pricePerBox) : "");
    setAddPiecePriceStr(it.pricePerPiece > 0 ? String(it.pricePerPiece) : "");
    setAddSellBoxStr(it.sellingBoxDirty || Number(it.sellingPriceBox) > 0 ? String(it.sellingPriceBox ?? 0) : "");
    setAddSellPieceStr(it.sellingPieceDirty || Number(it.sellingPricePiece) > 0 ? String(it.sellingPricePiece ?? 0) : "");
    setAddSellingBoxDirty(Boolean(it.sellingBoxDirty));
    setAddSellingPieceDirty(Boolean(it.sellingPieceDirty));
    setAddShippingCostStr(it.shippingCost && it.shippingCost > 0 ? String(it.shippingCost) : "");
    setAddMfgDate(it.mfgDate || "");
    setAddExpDate(it.expDate || "");
    setShowItemModal(true);
  };

  const handleSelectProduct = (prod: any) => {
    setSelectedProductId(prod.id);
    setProductSearch(prod.name || "");
    setAddBoxPriceStr("");
    setAddPiecePriceStr("");
    setAddSellBoxStr("");
    setAddSellPieceStr("");
    setAddSellingBoxDirty(false);
    setAddSellingPieceDirty(false);
    setAddShippingCostStr("");
    setAddBoxesStr("0");
    setAddPiecesStr("0");
    setAddMfgDate("");
    setAddExpDate("");
  };

  const adjustOrderFreightDelta = (delta: number) => {
    if (delta === 0) return;
    setFreightStr((prev) => {
      const current = Math.max(0, parseFloat(prev.replace(/,/g, "")) || 0);
      const next = Math.max(0, Math.round((current + delta) * 100) / 100);
      return String(next);
    });
  };

  const handleSaveModalItem = (closeAfter = true) => {
    if (!editingItem && !selectedProduct) {
      showToast("error", isMy ? "ကုန်ပစ္စည်းရွေးချယ်ပါ" : "Please select a product");
      return;
    }
    const mode = modalUnitMode;
    const boxes = mode === "PIECE" ? 0 : Math.max(0, parseInt(addBoxesStr.replace(/,/g, ""), 10) || 0);
    const pieces = mode === "BOX" ? 0 : Math.max(0, parseInt(addPiecesStr.replace(/,/g, ""), 10) || 0);
    if (boxes === 0 && pieces === 0) {
      showToast("error", isMy ? "အရေအတွက် ထည့်သွင်းပါ" : "Please enter Boxes or Pcs");
      return;
    }
    const u = modalUnitsPerBox;
    const boxPrice = Math.max(0, parseFloat(addBoxPriceStr.replace(/,/g, "")) || 0);
    const piecePrice = Math.max(0, parseFloat(addPiecePriceStr.replace(/,/g, "")) || 0);
    if (mode !== "PIECE" && boxes > 0 && boxPrice <= 0) {
      showToast("error", isMy ? "တစ်ဖာဝယ်စျေး ထည့်သွင်းပါ" : "Please enter Buying Price / Box");
      return;
    }
    if (mode !== "BOX" && pieces > 0 && piecePrice <= 0) {
      showToast("error", isMy ? "တစ်ခုဝယ်စျေး ထည့်သွင်းပါ" : "Please enter Buying Price / Pc");
      return;
    }
    if (addMfgDate && addExpDate && addExpDate < addMfgDate) {
      showToast(
        "error",
        isMy
          ? "သက်တမ်းကုန်ဆုံးရက်သည် ထုတ်လုပ်ရက်ထက် နောက်ကျရပါမည်"
          : "EXP date must be on or after MFG date"
      );
      return;
    }
    const shippingCost = Math.max(0, parseFloat(addShippingCostStr.replace(/,/g, "")) || 0);
    const boxSellDirty = addSellingBoxDirty && addSellBoxStr.trim() !== "";
    const pieceSellDirty = addSellingPieceDirty && addSellPieceStr.trim() !== "";
    const sellingPriceBox = mode === "PIECE" ? 0 : Math.max(0, parseFloat(addSellBoxStr.replace(/,/g, "")) || 0);
    const sellingPricePiece = mode === "BOX" ? 0 : Math.max(0, parseFloat(addSellPieceStr.replace(/,/g, "")) || 0);

    if (editingItem) {
      const prevShipping = Number(editingItem.shippingCost || 0);
      handleUpdateOrderItem(editingItem.id, {
        boxes,
        pieces,
        pricePerBox: boxPrice,
        pricePerPiece: piecePrice,
        shippingCost,
        sellingPriceBox,
        sellingPricePiece,
        sellingBoxDirty: boxSellDirty,
        sellingPieceDirty: pieceSellDirty,
        mfgDate: addMfgDate,
        expDate: addExpDate,
      });
      adjustOrderFreightDelta(shippingCost - prevShipping);
      setShowItemModal(false);
      setEditingItemId(null);
      resetModalForm();
      return;
    }

    if (!selectedProduct) return;
    const newItem: DesktopStockInOrderItem = {
      id: `${selectedProduct.id}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      productId: selectedProduct.id,
      name: selectedProduct.name,
      skuCode: selectedProduct.sku_code || "",
      imageUrl: selectedProduct.image_url || null,
      unitsPerBox: u,
      boxes,
      pieces,
      pricePerBox: boxPrice,
      pricePerPiece: piecePrice,
      shippingCost,
      sellingPriceBox,
      sellingPricePiece,
      sellingBoxDirty: boxSellDirty,
      sellingPieceDirty: pieceSellDirty,
      mfgDate: addMfgDate,
      expDate: addExpDate,
    };

    setOrderItems((prev) => [...prev, newItem]);
    adjustOrderFreightDelta(shippingCost);
    resetModalForm();
    if (closeAfter) {
      setShowItemModal(false);
    }
  };

  const handleUpdateOrderItem = (
    itemId: string,
    patch: Partial<DesktopStockInOrderItem>
  ) => {
    setOrderItems((prev) =>
      prev.map((it) => (it.id === itemId ? { ...it, ...patch } : it))
    );
  };

  const handleRemoveOrderItem = (itemId: string) => {
    const target = orderItems.find((it) => it.id === itemId);
    if (target?.shippingCost) {
      adjustOrderFreightDelta(-Number(target.shippingCost));
    }
    setOrderItems((prev) => prev.filter((it) => it.id !== itemId));
  };

  const goodsSubtotal = useMemo(
    () =>
      orderItems.reduce(
        (sum, it) =>
          sum +
          computePurchaseLineGoods({
            boxes: it.boxes,
            pieces: it.pieces,
            unitsPerBox: it.unitsPerBox,
            pricePerBox: it.pricePerBox,
            pricePerPiece: it.pricePerPiece,
          }),
        0
      ),
    [orderItems]
  );

  const freightAmount = Math.max(0, parseFloat(freightStr.replace(/,/g, "")) || 0);
  const grandTotal = goodsSubtotal + freightAmount;

  const totalOrderUnits = useMemo(() => {
    let boxes = 0;
    let pieces = 0;
    orderItems.forEach((it) => {
      boxes += Number(it.boxes) || 0;
      pieces += Number(it.pieces) || 0;
    });
    return { boxes, pieces };
  }, [orderItems]);

  const selectedLinePreview = useMemo(() => {
    if (!editingItem && !selectedProduct) return 0;
    const u = modalUnitsPerBox;
    const boxes =
      modalUnitMode === "PIECE"
        ? 0
        : Math.max(0, parseInt(addBoxesStr.replace(/,/g, ""), 10) || 0);
    const pieces =
      modalUnitMode === "BOX"
        ? 0
        : Math.max(0, parseInt(addPiecesStr.replace(/,/g, ""), 10) || 0);
    const boxPrice = Math.max(0, parseFloat(addBoxPriceStr.replace(/,/g, "")) || 0);
    const piecePrice = Math.max(0, parseFloat(addPiecePriceStr.replace(/,/g, "")) || 0);
    return computePurchaseLineGoods({
      boxes,
      pieces,
      unitsPerBox: u,
      pricePerBox: boxPrice,
      pricePerPiece: piecePrice,
    });
  }, [editingItem, selectedProduct, modalUnitsPerBox, modalUnitMode, addBoxesStr, addPiecesStr, addBoxPriceStr, addPiecePriceStr]);

  const handleCreateSupplier = async () => {
    const trimmed = newSupplierName.trim();
    if (!trimmed) return;
    setSavingSupplier(true);
    try {
      const res = await fetch(`${apiBaseUrl}/api/grocery/suppliers`, {
        method: "POST",
        headers,
        body: JSON.stringify({ name: trimmed }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(extractGroceryErrorMessage(err, "Failed to add supplier"));
      }
      const created = await res.json();
      invalidateGroceryOfflineCaches();
      setSupplierId(created.id);
      setNewSupplierName("");
      setShowNewSupplier(false);
      await onRefreshData("meta");
      showToast("success", `Supplier "${created.name}" added`);
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : "Error adding supplier");
    } finally {
      setSavingSupplier(false);
    }
  };

  const handleOpenNewProductModal = () => {
    setNewProdName(productSearch.trim());
    setNewProdCatId(null);
    setNewProdCatName("");
    newProdSkuTouchedRef.current = false;
    setNewProdSku(getNextStockCode(products));
    setNewProdUnitsPerBoxStr("1");
    setNewProdSellBoxStr("0");
    setNewProdSellPieceStr("0");
    setNewProdSellPieceAuto(true);
    setArchivedPromptProduct(null);
    setShowNewProductModal(true);

    fetch(`${apiBaseUrl}/api/grocery/next-stock-code`, {
      headers: session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {},
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.next_stock_code && !newProdSkuTouchedRef.current) {
          setNewProdSku(data.next_stock_code);
        }
      })
      .catch(() => {});
  };

  const handleCreateNewProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingNewProd) return;
    const trimmedName = newProdName.trim();
    if (!trimmedName) {
      showToast("error", "Product name is required");
      return;
    }
    const parsedUnits = newProdUnitMode === "BOTH"
      ? parseInt(newProdUnitsPerBoxStr.replace(/,/g, ""), 10)
      : 1;
    if (newProdUnitMode === "BOTH" && (isNaN(parsedUnits) || parsedUnits < 2)) {
      showToast("error", "Box & Pcs mode requires Pcs in 1 Box >= 2");
      return;
    }
    if (isNaN(parsedUnits) || parsedUnits < 1) {
      showToast("error", "Pcs in 1 Box must be at least 1");
      return;
    }
    const rawSellBox = parseFloat(newProdSellBoxStr.replace(/,/g, "") || "0");
    const rawSellPiece = parseFloat(newProdSellPieceStr.replace(/,/g, "") || "0");
    const parsedSellBox = newProdUnitMode === "PIECE" ? 0 : rawSellBox;
    const parsedSellPiece = newProdUnitMode === "BOX" ? 0 : rawSellPiece;
    if (isNaN(parsedSellBox) || parsedSellBox < 0 || isNaN(parsedSellPiece) || parsedSellPiece < 0) {
      showToast("error", "Selling prices cannot be negative");
      return;
    }

    setSavingNewProd(true);
    let createdCategoryInSession = false;
    try {
      let finalCatId = newProdCatId;
      if (!finalCatId && newProdCatName.trim()) {
        const match = (categories || []).find(
          (c) => (c.name || "").toLowerCase() === newProdCatName.trim().toLowerCase()
        );
        if (match) {
          finalCatId = match.id;
        } else {
          const catRes = await fetch(`${apiBaseUrl}/api/grocery/categories`, {
            method: "POST",
            headers,
            body: JSON.stringify({ name: newProdCatName.trim() }),
          });
          if (!catRes.ok) {
            const catErr = await catRes.json().catch(() => ({}));
            throw new Error(extractGroceryErrorMessage(catErr, "Failed to create category"));
          }
          const newCat = await catRes.json();
          finalCatId = newCat.id;
          createdCategoryInSession = true;
        }
      }

      const payload = {
        name: trimmedName,
        category_id: finalCatId,
        sku_code: newProdSku.trim() || null,
        unit_mode: newProdUnitMode,
        units_per_box: parsedUnits,
        selling_price_box: parsedSellBox,
        selling_price_piece: parsedSellPiece,
      };

      const res = await fetch(`${apiBaseUrl}/api/grocery/products`, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        if (createdCategoryInSession) {
          invalidateGroceryOfflineCaches();
          void onRefreshData("meta");
        }
        if (res.status === 409 && err.detail?.code === "ARCHIVED_PRODUCT_EXISTS") {
          setArchivedPromptProduct(err.detail.archived_product);
          return;
        }
        if (err.detail?.code === "DUPLICATE_PRODUCT_NAME") {
          throw new Error(`Product "${payload.name}" already exists.`);
        }
        throw new Error(extractGroceryErrorMessage(err, "Failed to create product"));
      }

      const created = await res.json();
      invalidateGroceryOfflineCaches();
      setShowNewProductModal(false);
      await onRefreshData("meta");
      setEditingItemId(null);
      handleSelectProduct(created);
      setShowItemModal(true);
      showToast("success", `Product "${created.name}" created`);
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : "Error creating product");
    } finally {
      setSavingNewProd(false);
    }
  };

  const handleRestoreArchivedProduct = async () => {
    if (!archivedPromptProduct || savingNewProd) return;
    setSavingNewProd(true);
    try {
      const res = await fetch(
        `${apiBaseUrl}/api/grocery/products/${archivedPromptProduct.id}/restore`,
        { method: "POST", headers }
      );
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(extractGroceryErrorMessage(err, "Failed to restore product"));
      }
      const restored = await res.json();
      invalidateGroceryOfflineCaches();
      setArchivedPromptProduct(null);
      setShowNewProductModal(false);
      await onRefreshData("inventory");
      setEditingItemId(null);
      handleSelectProduct(restored?.product || restored || archivedPromptProduct);
      setShowItemModal(true);
      showToast("success", `Restored "${archivedPromptProduct.name}"`);
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : "Error restoring product");
    } finally {
      setSavingNewProd(false);
    }
  };

  const handleUploadReceiptPhotos = async (files: FileList | File[]) => {
    if (!files || files.length === 0) return;
    setUploadingReceipt(true);
    try {
      const authHeaders: Record<string, string> = {};
      if (session?.access_token) {
        authHeaders["Authorization"] = `Bearer ${session.access_token}`;
      }
      const uploaded: string[] = [];
      let failedCount = 0;
      for (const file of Array.from(files)) {
        const formData = new FormData();
        formData.append("file", file);
        const res = await fetch(
          `${apiBaseUrl}/api/grocery/upload-image?folder=purchases`,
          { method: "POST", headers: authHeaders, body: formData }
        );
        if (res.ok) {
          const data = await res.json();
          if (data.url) uploaded.push(data.url);
        } else {
          failedCount += 1;
        }
      }
      if (uploaded.length > 0) {
        setReceiptImageUrls((prev) => [...prev, ...uploaded]);
        showToast(
          "success",
          isMy ? `${uploaded.length} ပုံ တင်ပြီးပါပြီ` : `${uploaded.length} photo(s) uploaded`
        );
      }
      if (failedCount > 0) {
        showToast("error", `${failedCount} receipt photo(s) failed to upload.`);
      }
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : "Error uploading photos");
    } finally {
      setUploadingReceipt(false);
    }
  };

  const handleSubmitOrder = async () => {
    if (submitting) return;
    if (orderItems.length === 0) {
      showToast(
        "error",
        isMy ? "အနည်းဆုံး ကုန်ပစ္စည်း ၁ ခု ထည့်ပါ" : "Add at least 1 product to Stock In"
      );
      return;
    }

    if (!supplierId) {
      showToast(
        "error",
        isMy ? "ကျေးဇူးပြု၍ ပေးသွင်းသူ ရွေးချယ်ပါ" : "Please select a supplier"
      );
      return;
    }

    const emptyQtyItem = orderItems.find((it) => it.boxes <= 0 && it.pieces <= 0);
    if (emptyQtyItem) {
      showToast(
        "error",
        isMy
          ? `"${emptyQtyItem.name}" အတွက် Boxes သို့မဟုတ် Pieces အရေအတွက် ထည့်ပါ`
          : `Enter at least 1 Box or Piece for "${emptyQtyItem.name}"`
      );
      return;
    }

    const badDateItem = orderItems.find(
      (it) => it.mfgDate && it.expDate && it.expDate < it.mfgDate
    );
    if (badDateItem) {
      showToast(
        "error",
        isMy
          ? `"${badDateItem.name}" ၏ EXP ရက်စွဲသည် MFG ထက် နောက်ကျရပါမည်`
          : `EXP date must be on or after MFG date for "${badDateItem.name}"`
      );
      return;
    }

    setSubmitting(true);
    try {
      const batchPayload = {
        branch_id: branchId,
        expected_version: editingOrder?.orderVersion,
        supplier_id: supplierId,
        purchase_date: purchaseDate || getLocalTodayString(),
        freight_total: freightAmount,
        purchase_order_no: editingOrder?.purchaseNo || undefined,
        image_url: receiptImageUrls[0] || null,
        image_urls: receiptImageUrls,
        items: orderItems.map((it) => ({
          product_id: it.productId,
          boxes_qty: it.boxes,
          pieces_qty: it.pieces,
          price_per_box: it.pricePerBox,
          price_per_piece: it.pricePerPiece,
          ...(Number(it.shippingCost) > 0 ? { freight_portion: Number(it.shippingCost) } : {}),
          ...(it.sellingBoxDirty ? { selling_price_box: Number(it.sellingPriceBox ?? 0) } : {}),
          ...(it.sellingPieceDirty ? { selling_price_piece: Number(it.sellingPricePiece ?? 0) } : {}),
          manufacture_date: it.mfgDate || null,
          expire_date: it.expDate || null,
        })),
      };

      const submitKey = getSubmissionIdempotencyKey(submitKeyRef, {
        mode: editingOrder?.purchaseNo ? `PUT:${editingOrder.purchaseNo}` : "POST",
        batchPayload,
      });
      const idempotentHeaders = { ...headers, "Idempotency-Key": submitKey };

      let res: Response;
      if (editingOrder?.purchaseNo) {
        res = await fetch(
          editingOrder.orderId
            ? `${apiBaseUrl}/api/grocery/purchase-order/${editingOrder.orderId}`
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
          throw new Error(extractGroceryErrorMessage(err, "Failed to save Stock In order"));
        }
        if (editingOrder && editingOrder.ids.length > 0) {
          const delRes = await fetch(`${apiBaseUrl}/api/grocery/purchases/batch-delete`, {
            method: "POST",
            headers,
            body: JSON.stringify({ ids: editingOrder.ids, force: true }),
          });
          if (!delRes.ok) {
            const err = await delRes.json().catch(() => ({}));
            throw new Error(extractGroceryErrorMessage(err, "Replacement created, but failed to remove old rows"));
          }
        }
      }

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(extractGroceryErrorMessage(err, "Failed to save Stock In order"));
      }
      submitKeyRef.current = null;

      invalidateGroceryOfflineCaches();
      showToast(
        "success",
        editingOrder
          ? isMy
            ? `အဝယ်စာရင်း ${editingOrder.purchaseNo} ကို ပြင်ဆင်ပြီးပါပြီ`
            : `Stock In order ${editingOrder.purchaseNo} updated`
          : isMy
          ? `ကုန်ပစ္စည်း ${orderItems.length} မျိုး စာရင်းသွင်းပြီးပါပြီ`
          : `Stock In saved (${orderItems.length} product${orderItems.length > 1 ? "s" : ""})`
      );
      await onCompleted("purchases");
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : "Error saving Stock In order");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="w-full">
      {/* Sticky Top Header (matching New/Edit Product) */}
      <div className="sticky top-0 z-20 border-b border-border bg-bg-base/95 backdrop-blur-sm px-6 py-3 flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onCancel}
            className="h-9 px-2.5 rounded-lg text-text-muted hover:text-text-primary hover:bg-bg-subtle transition-colors flex items-center gap-1.5 text-xs font-medium cursor-pointer shrink-0"
          >
            <ArrowLeftIcon className="w-4 h-4" />
            <span>{isMy ? "နောက်သို့" : "Back"}</span>
          </button>
          <div className="min-w-0 flex items-center gap-2.5 flex-wrap">
            <h1 className="text-base font-bold text-text-primary">
              {editingOrder
                ? isMy
                  ? "အဝယ်စာရင်း ပြင်ဆင်ရန်"
                  : "Edit Stock In"
                : isMy
                ? "အဝယ်စာရင်း အသစ်"
                : "New Stock In"}
            </h1>
            <span className="font-mono tabular-nums text-xs font-semibold px-2.5 py-0.5 rounded-full bg-brand/10 text-brand border border-brand/20">
              {nextPurchaseNo}
            </span>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={onCancel}
            className="h-9 px-3.5 text-xs cursor-pointer"
          >
            {isMy ? "မလုပ်တော့ပါ" : "Cancel"}
          </Button>
          <Button
            type="button"
            variant="primary"
            size="sm"
            disabled={submitting || orderItems.length === 0}
            onClick={handleSubmitOrder}
            className="h-9 px-4 text-xs font-semibold cursor-pointer gap-1.5"
          >
            {!submitting && <CheckIcon className="w-3.5 h-3.5" />}
            <span>
              {submitting
                ? "Saving..."
                : editingOrder
                ? isMy
                  ? "ပြင်ဆင်မှု သိမ်းဆည်းရန်"
                  : "Save Stock In Changes"
                : isMy
                ? "အဝယ်စာရင်း အတည်ပြုရန်"
                : "Confirm Stock In"}
            </span>
          </Button>
        </div>
      </div>

      <div className="max-w-7xl mx-auto px-6 pt-6 space-y-5">
        {/* Order Date & Supplier Bar */}
        <div className="rounded-2xl border border-border bg-bg-base px-5 py-3.5 flex flex-wrap items-center justify-between gap-4">
          <p className="text-xs text-text-muted">
            {isMy
              ? "ကုန်ပစ္စည်းတစ်မျိုး သို့မဟုတ် အများအပြားကို တစ်ကြိမ်တည်း စာရင်းသွင်းနိုင်သည်"
              : "Add one or more products into this Stock In order"}
          </p>
          <div className="flex flex-wrap items-end gap-3 text-xs">
            <div>
              <label className="flex items-center gap-1 text-[11px] font-semibold text-text-secondary mb-1">
                <CalendarIcon className="w-3.5 h-3.5 text-text-muted" />
                <span>{isMy ? "ရက်စွဲ" : "Date"}</span>
              </label>
              <Input
                type="date"
                value={purchaseDate}
                onChange={(e) => setPurchaseDate(e.target.value)}
                className="h-9 text-xs font-mono tabular-nums w-38"
              />
            </div>
            <div>
              <label className="flex items-center gap-1 text-[11px] font-semibold text-text-secondary mb-1">
                <TruckIcon className="w-3.5 h-3.5 text-text-muted" />
                <span>{isMy ? "ပေးသွင်းသူ" : "Supplier"}</span>
              </label>
              <div className="flex items-center gap-1.5">
                <select
                  value={supplierId ?? ""}
                  onChange={(e) =>
                    setSupplierId(e.target.value ? Number(e.target.value) : null)
                  }
                  className="h-9 px-3 rounded-lg border border-border bg-bg-base text-xs text-text-primary focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand min-w-[190px] cursor-pointer transition-colors"
                >
                  <option value="">
                    {isMy ? "-- ပေးသွင်းသူ ရွေးချယ်ပါ --" : "-- Select Supplier --"}
                  </option>
                  {(suppliers || []).map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => setShowNewSupplier((v) => !v)}
                  className="h-9 w-9 p-0 cursor-pointer shrink-0 font-bold"
                  title={isMy ? "ပေးသွင်းသူအသစ် ထည့်ရန်" : "Add new supplier"}
                >
                  +
                </Button>
              </div>
            </div>
          </div>
        </div>

      {/* Inline Quick Supplier Creation Bar */}
      {showNewSupplier && (
        <div className="rounded-xl border border-brand/30 bg-brand/5 px-4 py-3 flex flex-wrap items-center gap-2.5 animate-in fade-in duration-150">
          <div className="flex items-center gap-2 text-xs font-semibold text-brand shrink-0">
            <TruckIcon className="w-4 h-4" />
            <span>{isMy ? "ပေးသွင်းသူအသစ်" : "New Supplier"}</span>
          </div>
          <Input
            type="text"
            placeholder="New supplier name..."
            value={newSupplierName}
            onChange={(e) => setNewSupplierName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && newSupplierName.trim() && !savingSupplier) {
                e.preventDefault();
                void handleCreateSupplier();
              }
            }}
            className="max-w-xs text-xs h-9 bg-bg-base"
            autoFocus
          />
          <Button
            type="button"
            variant="primary"
            size="sm"
            disabled={savingSupplier || !newSupplierName.trim()}
            onClick={handleCreateSupplier}
            className="h-9 cursor-pointer"
          >
            {savingSupplier ? "Saving..." : "Add Supplier"}
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => setShowNewSupplier(false)}
            className="h-9 cursor-pointer"
          >
            Cancel
          </Button>
        </div>
      )}

      {/* Main 2-Column Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Column: Order Items Table */}
        <div className="lg:col-span-8 min-w-0">
          <section className="rounded-2xl border border-border bg-bg-base overflow-hidden">
            <div className="px-5 py-3.5 border-b border-border flex flex-wrap items-center justify-between gap-3 bg-bg-subtle/30">
              <div className="flex items-center gap-2.5 flex-wrap">
                <div className="w-7 h-7 rounded-lg bg-brand/10 text-brand flex items-center justify-center shrink-0">
                  <PackageIcon className="w-4 h-4" />
                </div>
                <h3 className="text-xs font-bold uppercase tracking-wider text-text-primary">
                  {isMy ? "စာရင်းသွင်းမည့် ကုန်ပစ္စည်းများ" : "Order Items"}
                </h3>
                <span className="px-2 py-0.5 rounded-full bg-brand/10 text-brand font-mono tabular-nums text-[11px] font-bold">
                  {orderItems.length}
                </span>
                {orderItems.length > 0 && (
                  <span className="text-xs font-mono tabular-nums text-text-muted">
                    ·{" "}
                    {totalOrderUnits.boxes > 0 && (
                      <span>
                        {totalOrderUnits.boxes} {isMy ? "ဖာ" : "box"}
                      </span>
                    )}
                    {totalOrderUnits.boxes > 0 && totalOrderUnits.pieces > 0 && " · "}
                    {totalOrderUnits.pieces > 0 && (
                      <span>
                        {totalOrderUnits.pieces} {isMy ? "ခု" : "pc"}
                      </span>
                    )}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={handleOpenNewProductModal}
                  className="h-9 px-3 text-xs font-semibold gap-1.5 cursor-pointer"
                >
                  <PlusIcon className="w-3.5 h-3.5" />
                  <span>{isMy ? "ကုန်ပစ္စည်းအသစ် ဖန်တီးရန်" : "Create New Product"}</span>
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  onClick={handleOpenAddItemModal}
                  className="h-9 px-3.5 text-xs font-semibold gap-1.5 cursor-pointer"
                >
                  <PlusIcon className="w-3.5 h-3.5" />
                  <span>{isMy ? "ကုန်ပစ္စည်း ထည့်ရန်" : "Add Product"}</span>
                </Button>
              </div>
            </div>

            {orderItems.length === 0 ? (
              <div className="p-12 text-center space-y-3">
                <div className="w-12 h-12 rounded-2xl bg-bg-subtle border border-border text-text-muted flex items-center justify-center mx-auto">
                  <PackageIcon className="w-6 h-6" />
                </div>
                <div className="space-y-1">
                  <p className="text-sm font-semibold text-text-primary">
                    {isMy ? "ကုန်ပစ္စည်း မထည့်ရသေးပါ" : "No products added yet"}
                  </p>
                  <p className="text-xs text-text-muted max-w-sm mx-auto">
                    {isMy
                      ? "ကုန်ပစ္စည်းထည့်သွင်းရန် အထက်ပါ ခလုတ်ကို နှိပ်ပါ။"
                      : "Click Add Product to select items, quantities, and buying prices."}
                  </p>
                </div>
                <div>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={handleOpenAddItemModal}
                    className="h-9 px-4 text-xs font-semibold gap-1.5 cursor-pointer"
                  >
                    <PlusIcon className="w-3.5 h-3.5" />
                    <span>{isMy ? "ကုန်ပစ္စည်း ထည့်ရန်" : "Add Product"}</span>
                  </Button>
                </div>
              </div>
            ) : (
              <TableContainer className="border-0 rounded-none shadow-none max-h-[calc(100vh-280px)]">
                <Thead className="top-0 z-10 bg-brand-subtle">
                  <Tr>
                    <Th className="w-11 min-w-[44px] text-center">#</Th>
                    <Th className="min-w-[200px]">{isMy ? "ကုန်ပစ္စည်း" : "Product"}</Th>
                    <Th className="min-w-[110px] text-right">{isMy ? "အရေအတွက်" : "Qty"}</Th>
                    <Th className="min-w-[140px] text-right">{isMy ? "ဝယ်ဈေး" : "Buy Cost"}</Th>
                    <Th className="min-w-[130px]">MFG / EXP</Th>
                    <Th className="min-w-[120px] text-right">{isMy ? "စုစုပေါင်း" : "Subtotal"}</Th>
                    <Th className="w-24 min-w-[92px] text-center border-r-0">
                      {isMy ? "လုပ်ဆောင်ချက်" : "Actions"}
                    </Th>
                  </Tr>
                </Thead>
                <Tbody>
                  {orderItems.map((it, idx) => {
                    const itemMode =
                      productUnitModeMap.get(Number(it.productId)) ??
                      resolveUnitMode(undefined, it.unitsPerBox);
                    const lineTotal = computePurchaseLineGoods({
                      boxes: it.boxes,
                      pieces: it.pieces,
                      unitsPerBox: it.unitsPerBox,
                      pricePerBox: it.pricePerBox,
                      pricePerPiece: it.pricePerPiece,
                    });
                    return (
                      <Tr key={it.id} className="hover:bg-bg-subtle/40">
                        <Td className="text-center font-mono tabular-nums text-xs text-text-muted font-semibold">
                          {idx + 1}
                        </Td>
                        <Td>
                          <div className="flex items-center gap-2.5 min-w-0">
                            {(() => {
                              const rawImg = it.imageUrl ?? productImageMap.get(Number(it.productId)) ?? null;
                              const resolvedImg = resolveGroceryImageUrl(rawImg);
                              return resolvedImg ? (
                                <button
                                  type="button"
                                  onClick={() => setLightboxImageUrl(rawImg)}
                                  className="w-9 h-9 rounded-lg overflow-hidden border border-border bg-bg-subtle shrink-0 cursor-pointer hover:opacity-85 transition-opacity"
                                  title="Click to view photo"
                                >
                                  <img
                                    src={resolvedImg}
                                    alt={it.name}
                                    className="w-full h-full object-cover"
                                  />
                                </button>
                              ) : (
                                <div className="w-9 h-9 rounded-lg border border-border bg-bg-subtle text-text-muted flex items-center justify-center shrink-0">
                                  <PackageIcon className="w-4 h-4" />
                                </div>
                              );
                            })()}
                            <div className="min-w-0 flex-1">
                              <div className="font-semibold text-text-primary text-xs leading-snug truncate">
                                {it.name}
                              </div>
                              <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                                {it.skuCode && (
                                  <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-bg-subtle text-text-muted border border-border">
                                    {it.skuCode}
                                  </span>
                                )}
                                <span className="text-[10px] text-text-muted font-mono">
                                  {itemMode === "BOX"
                                    ? "Box Only"
                                    : itemMode === "PIECE"
                                    ? "Pcs Only"
                                    : `${it.unitsPerBox} pcs in 1 box`}
                                </span>
                              </div>
                            </div>
                          </div>
                        </Td>
                        <Td className="text-right font-mono tabular-nums text-xs font-semibold">
                          {itemMode === "BOX" ? (
                            <span>
                              {it.boxes} {isMy ? "ဖာ" : "box"}
                            </span>
                          ) : itemMode === "PIECE" ? (
                            <span>
                              {it.pieces} {isMy ? "ခု" : "pc"}
                            </span>
                          ) : (
                            <div className="space-y-0.5">
                              {it.boxes > 0 && (
                                <div>
                                  {it.boxes} {isMy ? "ဖာ" : "box"}
                                </div>
                              )}
                              {(it.pieces > 0 || it.boxes === 0) && (
                                <div className="text-text-secondary">
                                  {it.pieces} {isMy ? "ခု" : "pc"}
                                </div>
                              )}
                            </div>
                          )}
                        </Td>
                        <Td className="text-right font-mono tabular-nums text-xs">
                          {itemMode === "BOX" ? (
                            <span>{it.pricePerBox.toLocaleString()} / box</span>
                          ) : itemMode === "PIECE" ? (
                            <span>{it.pricePerPiece.toLocaleString()} / pc</span>
                          ) : (
                            <div className="space-y-0.5">
                              <div>{it.pricePerBox.toLocaleString()} / box</div>
                              <div className="text-[11px] text-text-muted">
                                {it.pricePerPiece.toLocaleString()} / pc
                              </div>
                            </div>
                          )}
                          {(it.sellingBoxDirty || it.sellingPieceDirty) && (
                            <div className="text-[10px] text-emerald-700 dark:text-emerald-300 mt-0.5">
                              Sell:{" "}
                              {[
                                itemMode !== "PIECE" && it.sellingBoxDirty
                                  ? `${Number(it.sellingPriceBox || 0).toLocaleString()}/box`
                                  : null,
                                itemMode !== "BOX" && it.sellingPieceDirty
                                  ? `${Number(it.sellingPricePiece || 0).toLocaleString()}/pc`
                                  : null,
                              ]
                                .filter(Boolean)
                                .join(" · ")}
                            </div>
                          )}
                        </Td>
                        <Td className="font-mono tabular-nums text-[11px] text-text-secondary">
                          {it.mfgDate || it.expDate ? (
                            <div className="space-y-0.5 whitespace-nowrap">
                              {it.mfgDate && <div>MFG: {it.mfgDate}</div>}
                              {it.expDate && (
                                <div className="text-text-muted">EXP: {it.expDate}</div>
                              )}
                            </div>
                          ) : (
                            <span className="text-text-muted">—</span>
                          )}
                        </Td>
                        <Td className="text-right font-mono tabular-nums text-xs font-bold text-brand whitespace-nowrap">
                          <div>{lineTotal.toLocaleString()} MMK</div>
                          {Number(it.shippingCost || 0) > 0 && (
                            <div className="text-[10px] font-medium text-text-muted mt-0.5">
                              + {Number(it.shippingCost).toLocaleString()} ship
                            </div>
                          )}
                        </Td>
                        <Td className="text-center border-r-0">
                          <div className="inline-flex items-center justify-center gap-1">
                            <button
                              type="button"
                              onClick={() => handleOpenEditItemModal(it)}
                              aria-label={`Edit ${it.name}`}
                              title={isMy ? "ပြင်ဆင်ရန်" : "Edit item"}
                              className="w-8 h-8 rounded-lg text-text-muted hover:text-brand hover:bg-brand/10 transition-colors flex items-center justify-center cursor-pointer"
                            >
                              <EditIcon className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleRemoveOrderItem(it.id)}
                              aria-label={`Remove ${it.name}`}
                              title={isMy ? "ဖျက်ရန်" : "Remove item"}
                              className="w-8 h-8 rounded-lg text-text-muted hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-500/10 transition-colors flex items-center justify-center cursor-pointer"
                            >
                              <TrashIcon className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </Td>
                      </Tr>
                    );
                  })}
                </Tbody>
              </TableContainer>
            )}
          </section>
        </div>

        {/* Right Column: Sticky Order Summary Card */}
        <aside className="lg:col-span-4 lg:sticky lg:top-4">
          <div className="rounded-2xl border border-border bg-bg-base p-5 space-y-4">
            <div className="flex items-center gap-2 pb-3 border-b border-border">
              <div className="w-7 h-7 rounded-lg bg-brand/10 text-brand flex items-center justify-center shrink-0">
                <ReceiptIcon className="w-4 h-4" />
              </div>
              <h3 className="text-xs font-bold uppercase tracking-wider text-text-primary">
                {isMy ? "အဝယ်စာရင်း အကျဉ်းချုပ်" : "Order Summary"}
              </h3>
            </div>

            <div className="space-y-2.5 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-text-muted">{isMy ? "အော်ဒါနံပါတ်" : "Order No."}</span>
                <span className="font-mono tabular-nums font-semibold text-text-primary">
                  {nextPurchaseNo}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-text-muted shrink-0">{isMy ? "ပေးသွင်းသူ" : "Supplier"}</span>
                {supplierId ? (
                  <span className="font-semibold text-text-primary truncate">
                    {(suppliers || []).find((s) => s.id === supplierId)?.name || `#${supplierId}`}
                  </span>
                ) : (
                  <span className="text-[11px] font-medium text-amber-600 dark:text-amber-400">
                    {isMy ? "မရွေးချယ်ရသေးပါ" : "Not selected"}
                  </span>
                )}
              </div>
              <div className="flex items-center justify-between">
                <span className="text-text-muted">{isMy ? "ကုန်ပစ္စည်း" : "Products"}</span>
                <span className="font-mono tabular-nums font-semibold text-text-primary">
                  {orderItems.length} {isMy ? "မျိုး" : orderItems.length === 1 ? "item" : "items"}
                </span>
              </div>
              {(totalOrderUnits.boxes > 0 || totalOrderUnits.pieces > 0) && (
                <div className="flex items-center justify-between">
                  <span className="text-text-muted">{isMy ? "စုစုပေါင်းအရေအတွက်" : "Total Qty"}</span>
                  <span className="font-mono tabular-nums font-semibold text-text-secondary">
                    {totalOrderUnits.boxes > 0
                      ? `${totalOrderUnits.boxes} ${isMy ? "ဖာ" : "box"}`
                      : ""}
                    {totalOrderUnits.boxes > 0 && totalOrderUnits.pieces > 0 ? " · " : ""}
                    {totalOrderUnits.pieces > 0
                      ? `${totalOrderUnits.pieces} ${isMy ? "ခု" : "pc"}`
                      : ""}
                  </span>
                </div>
              )}

              <div className="pt-2.5 border-t border-border/70 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-text-muted">Goods Subtotal</span>
                  <span className="font-mono tabular-nums font-semibold text-text-primary">
                    {goodsSubtotal.toLocaleString()} MMK
                  </span>
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-text-secondary mb-1">
                    Shipping Cost (MMK)
                  </label>
                  <Input
                    type="text"
                    inputMode="decimal"
                    value={freightStr}
                    onChange={(e) => setFreightStr(e.target.value)}
                    className="font-mono tabular-nums text-xs h-9 text-right"
                  />
                </div>
              </div>

              {/* Receipt / Cargo Slips */}
              <div className="pt-3 border-t border-border/70 space-y-2.5">
                <div className="flex items-center justify-between">
                  <label className="flex items-center gap-1.5 text-[11px] font-semibold text-text-secondary">
                    <CameraIcon className="w-3.5 h-3.5 text-text-muted" />
                    <span>Receipt / Cargo Slips ({receiptImageUrls.length})</span>
                  </label>
                  <label className="text-[11px] text-brand hover:underline cursor-pointer font-semibold">
                    {uploadingReceipt ? "Uploading..." : "+ Add Photos"}
                    <input
                      type="file"
                      multiple
                      accept="image/*"
                      disabled={uploadingReceipt}
                      className="hidden"
                      onChange={(e) => {
                        if (e.target.files) handleUploadReceiptPhotos(e.target.files);
                        e.target.value = "";
                      }}
                    />
                  </label>
                </div>

                {receiptImageUrls.length > 0 ? (
                  <div className="grid grid-cols-4 gap-2">
                    {receiptImageUrls.map((url, idx) => (
                      <div
                        key={`${url}-${idx}`}
                        className="relative group rounded-xl overflow-hidden border border-border aspect-square bg-bg-subtle"
                      >
                        <img
                          src={resolveGroceryImageUrl(url) || ""}
                          alt={`Receipt ${idx + 1}`}
                          className="w-full h-full object-cover cursor-pointer hover:opacity-85 transition-opacity"
                          onClick={() => setLightboxImageUrl(url)}
                          title="Click to view full photo"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            setReceiptImageUrls((prev) => prev.filter((_, i) => i !== idx))
                          }
                          aria-label={`Remove receipt ${idx + 1}`}
                          className="absolute top-1 right-1 w-5 h-5 rounded-full bg-black/75 text-white flex items-center justify-center hover:bg-rose-600 transition-colors cursor-pointer"
                          title="Remove photo"
                        >
                          <XIcon className="w-3 h-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <label className="flex flex-col items-center justify-center gap-1 h-20 rounded-xl border border-dashed border-border hover:border-brand hover:bg-bg-subtle/40 cursor-pointer text-text-muted hover:text-text-primary transition-colors text-center px-3">
                    <CameraIcon className="w-4 h-4 opacity-70" />
                    <span className="text-[11px] font-medium">
                      Upload receipts / bills (Multiple photos)
                    </span>
                    <span className="text-[10px] text-text-muted">
                      Click to select images
                    </span>
                    <input
                      type="file"
                      multiple
                      accept="image/*"
                      disabled={uploadingReceipt}
                      className="hidden"
                      onChange={(e) => {
                        if (e.target.files) handleUploadReceiptPhotos(e.target.files);
                        e.target.value = "";
                      }}
                    />
                  </label>
                )}
              </div>

              {/* Grand Total Box */}
              <div className="rounded-xl bg-brand/5 border border-brand/20 px-3.5 py-3 flex items-baseline justify-between gap-2">
                <span className="text-xs font-bold uppercase tracking-wider text-text-secondary">
                  {isMy ? "စုစုပေါင်း" : "Total Cost"}
                </span>
                <span className="text-lg font-black font-mono tabular-nums text-brand">
                  {grandTotal.toLocaleString()}{" "}
                  <span className="text-xs font-bold">MMK</span>
                </span>
              </div>
            </div>

          </div>
        </aside>
      </div>

      {/* Add / Edit Order Item Modal */}
      {showItemModal && (
        <div
          className="fixed inset-0 z-40 flex items-center justify-center bg-black/60 backdrop-blur-2xs p-4 animate-in fade-in duration-150"
          onClick={() => {
            setShowItemModal(false);
            setEditingItemId(null);
            resetModalForm();
          }}
        >
          <div
            className="p-5 max-w-lg w-full max-h-[90vh] overflow-y-auto bg-bg-base space-y-4 shadow-2xl border border-border rounded-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-border pb-3 gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <div className="w-7 h-7 rounded-lg bg-brand/10 text-brand flex items-center justify-center shrink-0">
                  {editingItem ? <EditIcon className="w-4 h-4" /> : <PlusIcon className="w-4 h-4" />}
                </div>
                <h3 className="text-sm font-bold text-text-primary truncate">
                  {editingItem
                    ? isMy
                      ? "ကုန်ပစ္စည်း ပြင်ဆင်ရန်"
                      : "Edit Order Item"
                    : isMy
                    ? "ကုန်ပစ္စည်း ထည့်သွင်းရန်"
                    : "Add Product to Order"}
                </h3>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {!editingItem && (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={handleOpenNewProductModal}
                    className="h-8 text-xs gap-1 cursor-pointer"
                  >
                    <PlusIcon className="w-3.5 h-3.5" />
                    <span>{isMy ? "အသစ်ဖန်တီး" : "Create New Product"}</span>
                  </Button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setShowItemModal(false);
                    setEditingItemId(null);
                    resetModalForm();
                  }}
                  aria-label="Close item modal"
                  className="w-8 h-8 rounded-lg text-text-muted hover:text-text-primary hover:bg-bg-subtle flex items-center justify-center transition-colors cursor-pointer"
                >
                  <XIcon className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Product Search (Add mode only) */}
            {!editingItem && (
              <div className="relative">
                <SearchIcon className="w-4 h-4 text-text-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <Input
                  type="text"
                  placeholder={
                    isMy
                      ? "ကုန်ပစ္စည်းအမည် သို့မဟုတ် ကုဒ် ရှာဖွေပါ..."
                      : "Search product by name or code..."
                  }
                  value={productSearch}
                  onChange={(e) => {
                    setProductSearch(e.target.value);
                    if (selectedProductId) setSelectedProductId(null);
                  }}
                  className="h-10 pl-9 pr-9 text-xs"
                  autoFocus
                />
                {productSearch && (
                  <button
                    type="button"
                    onClick={() => {
                      setProductSearch("");
                      setSelectedProductId(null);
                    }}
                    aria-label="Clear search"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 w-6 h-6 rounded-md text-text-muted hover:text-text-primary hover:bg-bg-subtle flex items-center justify-center cursor-pointer transition-colors"
                  >
                    <XIcon className="w-3.5 h-3.5" />
                  </button>
                )}

                {productSearch.trim() && !selectedProductId && (
                  <div className="absolute z-30 left-0 right-0 mt-1.5 max-h-60 overflow-y-auto bg-bg-base border border-border rounded-xl shadow-xl divide-y divide-border/60">
                    {filteredProducts.length > 0 ? (
                      filteredProducts.map((p) => {
                        const pMode = resolveUnitMode(p.unit_mode, p.units_per_box);
                        const inv = invByProductId.get(Number(p.id));
                        const stockBoxes = Number(inv?.boxes_in_stock || 0);
                        const stockPcs = Number(inv?.pieces_in_stock || 0);
                        const pImg = resolveGroceryImageUrl(p.image_url);
                        return (
                          <button
                            key={p.id}
                            type="button"
                            onClick={() => handleSelectProduct(p)}
                            className="w-full text-left px-3.5 py-2.5 text-xs hover:bg-bg-subtle transition-colors flex items-center justify-between gap-3 cursor-pointer"
                          >
                            <div className="flex items-center gap-2.5 min-w-0 flex-1">
                              {pImg ? (
                                <img
                                  src={pImg}
                                  alt={p.name}
                                  className="w-8 h-8 rounded-lg object-cover border border-border bg-bg-subtle shrink-0"
                                />
                              ) : (
                                <div className="w-8 h-8 rounded-lg border border-border bg-bg-subtle text-text-muted flex items-center justify-center shrink-0">
                                  <PackageIcon className="w-4 h-4" />
                                </div>
                              )}
                              <div className="min-w-0 flex-1">
                                <div className="font-semibold text-text-primary truncate leading-snug">
                                  {p.name}
                                </div>
                                <div className="text-[11px] text-text-muted font-mono tabular-nums mt-0.5 flex items-center gap-2 flex-wrap">
                                  <span>{p.sku_code || "No Code"}</span>
                                  <span>·</span>
                                  <span>
                                    {pMode === "BOX"
                                      ? "Box Only"
                                      : pMode === "PIECE"
                                      ? "Pcs Only"
                                      : `${p.units_per_box || 1} pcs in 1 box`}
                                  </span>
                                </div>
                              </div>
                            </div>
                            {inv && (
                              <span className="text-[11px] font-mono tabular-nums px-2 py-0.5 rounded-md bg-bg-subtle border border-border text-text-secondary shrink-0">
                                {pMode === "BOX"
                                  ? `${stockBoxes} ${isMy ? "ဖာ" : "box"}`
                                  : pMode === "PIECE"
                                  ? `${stockPcs} ${isMy ? "ခု" : "pc"}`
                                  : `${stockBoxes} ${isMy ? "ဖာ" : "box"} · ${stockPcs} ${isMy ? "ခု" : "pc"}`}
                              </span>
                            )}
                          </button>
                        );
                      })
                    ) : (
                      <div className="px-4 py-4 text-center text-xs text-text-muted space-y-2">
                        <p>
                          {isMy
                            ? `"${productSearch.trim()}" နှင့် ကိုက်ညီသော ကုန်ပစ္စည်း မတွေ့ပါ`
                            : `No product found for "${productSearch.trim()}"`}
                        </p>
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          onClick={handleOpenNewProductModal}
                          className="h-8 text-xs cursor-pointer"
                        >
                          + {isMy ? "ကုန်ပစ္စည်းအသစ် ဖန်တီးရန်" : "Create New Product"}
                        </Button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Selected or Editing Product Fields */}
            {(editingItem || selectedProduct) ? (
              <div className="space-y-4 text-xs">
                <div className="rounded-xl border border-border bg-bg-subtle/40 px-3.5 py-2.5 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    {(() => {
                      const rawModalImg =
                        editingItem?.imageUrl ??
                        (editingItem
                          ? productImageMap.get(Number(editingItem.productId))
                          : selectedProduct?.image_url) ??
                        null;
                      const resolvedModalImg = resolveGroceryImageUrl(rawModalImg);
                      return resolvedModalImg ? (
                        <img
                          src={resolvedModalImg}
                          alt={editingItem ? editingItem.name : selectedProduct?.name || "Product"}
                          className="w-11 h-11 rounded-xl object-cover border border-border bg-bg-base shrink-0"
                        />
                      ) : (
                        <div className="w-11 h-11 rounded-xl border border-border bg-bg-base text-text-muted flex items-center justify-center shrink-0">
                          <PackageIcon className="w-5 h-5" />
                        </div>
                      );
                    })()}
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-bold text-sm text-text-primary leading-snug">
                          {editingItem ? editingItem.name : selectedProduct?.name}
                        </span>
                        <span className="font-mono text-[11px] px-2 py-0.5 rounded-full bg-bg-base border border-border text-text-secondary">
                          (
                          {modalUnitMode === "BOX"
                            ? "Box Only"
                            : modalUnitMode === "PIECE"
                            ? "Pcs Only"
                            : `${modalUnitsPerBox} pcs in 1 box`}
                          )
                        </span>
                      </div>
                      {(editingItem?.skuCode || selectedProduct?.sku_code) && (
                        <p className="text-[11px] font-mono text-text-muted mt-0.5">
                          SKU: {editingItem ? editingItem.skuCode : selectedProduct?.sku_code}
                        </p>
                      )}
                    </div>
                  </div>
                  {!editingItem && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedProductId(null);
                        setProductSearch("");
                      }}
                      className="text-xs font-medium text-text-muted hover:text-text-primary px-2 py-1 rounded-md hover:bg-bg-base transition-colors cursor-pointer shrink-0"
                    >
                      Clear
                    </button>
                  )}
                </div>

                {/* Card 1: Quantity & Buying Prices (Required) */}
                <div className="rounded-xl border border-border bg-bg-subtle/35 p-3.5 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-text-primary">
                      {isMy ? "အရေအတွက်နှင့် ဝယ်စျေး *" : "Quantity & Buying Prices *"}
                    </span>
                    <span className="text-[10px] font-medium text-text-muted">
                      {isMy ? "ဝယ်စျေး ထည့်သွင်းရန်လိုအပ်သည်" : "Buying price required"}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    {modalUnitMode !== "PIECE" && (
                      <div>
                        <label className="block text-[11px] font-semibold text-text-secondary mb-1">
                          {isMy ? "ဖာ" : "Boxes"}
                        </label>
                        <Input
                          type="text"
                          inputMode="numeric"
                          value={addBoxesStr}
                          onChange={(e) => setAddBoxesStr(e.target.value)}
                          className="font-mono tabular-nums text-xs h-9 bg-bg-base"
                        />
                      </div>
                    )}
                    {modalUnitMode !== "BOX" && (
                      <div>
                        <label className="block text-[11px] font-semibold text-text-secondary mb-1">
                          {isMy ? "ခု" : "Pcs"}
                        </label>
                        <Input
                          type="text"
                          inputMode="numeric"
                          value={addPiecesStr}
                          onChange={(e) => setAddPiecesStr(e.target.value)}
                          className="font-mono tabular-nums text-xs h-9 bg-bg-base"
                        />
                      </div>
                    )}
                    {modalUnitMode !== "PIECE" && (() => {
                      const enteredBoxes =
                        parseInt(addBoxesStr.replace(/,/g, ""), 10) || 0;
                      const enteredBoxCost =
                        parseFloat(addBoxPriceStr.replace(/,/g, "")) || 0;
                      const missingBoxCost = enteredBoxes > 0 && enteredBoxCost <= 0;
                      return (
                        <div>
                          <label className="block text-[11px] font-semibold text-text-secondary mb-1">
                            Box Cost (MMK) <span className="text-rose-500">*</span>
                          </label>
                          <Input
                            type="text"
                            inputMode="decimal"
                            value={addBoxPriceStr}
                            onChange={(e) => setAddBoxPriceStr(e.target.value)}
                            placeholder="0"
                            className={`font-mono tabular-nums text-xs h-9 bg-bg-base ${
                              missingBoxCost ? "border-amber-500/70 focus:border-amber-500" : ""
                            }`}
                          />
                          {missingBoxCost && (
                            <p className="mt-1 text-[10px] font-medium text-amber-600 dark:text-amber-400 leading-tight">
                              {isMy ? "ဝယ်စျေး ထည့်ပါ" : "Please enter buying price"}
                            </p>
                          )}
                        </div>
                      );
                    })()}
                    {modalUnitMode !== "BOX" && (() => {
                      const enteredPieces =
                        parseInt(addPiecesStr.replace(/,/g, ""), 10) || 0;
                      const enteredPieceCost =
                        parseFloat(addPiecePriceStr.replace(/,/g, "")) || 0;
                      const missingPieceCost = enteredPieces > 0 && enteredPieceCost <= 0;
                      return (
                        <div>
                          <label className="block text-[11px] font-semibold text-text-secondary mb-1">
                            Pc Cost (MMK) <span className="text-rose-500">*</span>
                          </label>
                          <Input
                            type="text"
                            inputMode="decimal"
                            value={addPiecePriceStr}
                            onChange={(e) => setAddPiecePriceStr(e.target.value)}
                            placeholder="0"
                            className={`font-mono tabular-nums text-xs h-9 bg-bg-base ${
                              missingPieceCost ? "border-amber-500/70 focus:border-amber-500" : ""
                            }`}
                          />
                          {missingPieceCost && (
                            <p className="mt-1 text-[10px] font-medium text-amber-600 dark:text-amber-400 leading-tight">
                              {isMy ? "ဝယ်စျေး ထည့်ပါ" : "Please enter buying price"}
                            </p>
                          )}
                        </div>
                      );
                    })()}
                  </div>
                </div>

                {/* Card 2: Selling Prices (Optional, independent section) */}
                <div className="rounded-xl border border-border bg-bg-subtle/35 p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-text-primary">
                      {isMy ? "ရောင်းဈေး" : "Selling Prices"}
                    </span>
                    <span className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-bg-base border border-border text-text-muted">
                      {isMy ? "မဖြစ်မနေ မဟုတ်ပါ" : "Optional"}
                    </span>
                  </div>
                  <div className={`grid ${modalUnitMode === "BOTH" ? "grid-cols-2" : "grid-cols-1"} gap-3`}>
                    {modalUnitMode !== "PIECE" && (
                      <div>
                        <label className="block text-[11px] font-semibold text-text-secondary mb-1">
                          {isMy ? "တစ်ဖာရောင်းဈေး (MMK)" : "Selling Price / Box (MMK)"}
                        </label>
                        <Input
                          type="text"
                          inputMode="decimal"
                          value={addSellBoxStr}
                          onChange={(e) => {
                            setAddSellBoxStr(e.target.value);
                            setAddSellingBoxDirty(true);
                          }}
                          placeholder="0"
                          className="font-mono tabular-nums text-xs h-9 bg-bg-base"
                        />
                      </div>
                    )}
                    {modalUnitMode !== "BOX" && (
                      <div>
                        <label className="block text-[11px] font-semibold text-text-secondary mb-1">
                          {isMy ? "တစ်ခုရောင်းဈေး (MMK)" : "Selling Price / Pc (MMK)"}
                        </label>
                        <Input
                          type="text"
                          inputMode="decimal"
                          value={addSellPieceStr}
                          onChange={(e) => {
                            setAddSellPieceStr(e.target.value);
                            setAddSellingPieceDirty(true);
                          }}
                          placeholder="0"
                          className="font-mono tabular-nums text-xs h-9 bg-bg-base"
                        />
                      </div>
                    )}
                  </div>
                </div>

                {/* Card 3: Shipping Cost & Dates (Optional) */}
                <div className="rounded-xl border border-border bg-bg-subtle/35 p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-text-primary">
                      {isMy ? "သယ်ယူစရိတ်နှင့် ရက်စွဲများ" : "Shipping Cost & Dates"}
                    </span>
                    <span className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-bg-base border border-border text-text-muted">
                      {isMy ? "မဖြစ်မနေ မဟုတ်ပါ" : "Optional"}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block text-[11px] font-semibold text-text-secondary mb-1">
                        {isMy ? "သယ်ယူစရိတ် (MMK)" : "Shipping Cost (MMK)"}
                      </label>
                      <Input
                        type="text"
                        inputMode="decimal"
                        value={addShippingCostStr}
                        onChange={(e) => setAddShippingCostStr(e.target.value)}
                        placeholder="0"
                        className="font-mono tabular-nums text-xs h-9 bg-bg-base"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-text-secondary mb-1">
                        Mfg Date
                      </label>
                      <Input
                        type="date"
                        value={addMfgDate}
                        onChange={(e) => setAddMfgDate(e.target.value)}
                        className="text-xs font-mono tabular-nums h-9 bg-bg-base"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-text-secondary mb-1">
                        Exp Date
                      </label>
                      <Input
                        type="date"
                        value={addExpDate}
                        onChange={(e) => setAddExpDate(e.target.value)}
                        className="text-xs font-mono tabular-nums h-9 bg-bg-base"
                      />
                    </div>
                  </div>
                </div>

                {(() => {
                  const modalShipping = Math.max(0, parseFloat(addShippingCostStr.replace(/,/g, "")) || 0);
                  const modalGrandTotal = selectedLinePreview + modalShipping;
                  return (
                    <div className="rounded-xl bg-brand/5 border border-brand/20 px-3.5 py-2.5 flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-text-secondary">
                        {isMy ? "ခန့်မှန်းတန်ဖိုး" : "Line Total"}
                      </span>
                      <div className="text-right">
                        <span className="text-sm font-black font-mono tabular-nums text-brand">
                          {modalGrandTotal.toLocaleString()} MMK
                        </span>
                        {modalShipping > 0 && (
                          <div className="text-[10px] font-mono tabular-nums text-text-muted">
                            Goods {selectedLinePreview.toLocaleString()} + Ship {modalShipping.toLocaleString()}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })()}

                <div className="flex items-center justify-end gap-2 pt-2 border-t border-border">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setShowItemModal(false);
                      setEditingItemId(null);
                      resetModalForm();
                    }}
                    className="h-9 cursor-pointer"
                  >
                    {isMy ? "မလုပ်တော့ပါ" : "Cancel"}
                  </Button>
                  {!editingItem && (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => handleSaveModalItem(false)}
                      className="h-9 cursor-pointer"
                    >
                      {isMy ? "+ ထပ်ထည့်ရန်" : "Add & Next"}
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    onClick={() => handleSaveModalItem(true)}
                    className="h-9 font-semibold cursor-pointer"
                  >
                    {editingItem
                      ? isMy
                        ? "သိမ်းဆည်းရန်"
                        : "Save Item"
                      : isMy
                      ? "+ ထည့်သွင်းရန်"
                      : "+ Add Item"}
                  </Button>
                </div>
              </div>
            ) : (
              <div className="py-8 text-center text-xs text-text-muted">
                {isMy
                  ? "အထက်တွင် ကုန်ပစ္စည်းအမည် သို့မဟုတ် SKU ကုဒ်ဖြင့် ရှာဖွေရွေးချယ်ပါ။"
                  : "Search and select a product above to enter quantity and buying cost."}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Inline New Product Modal */}
      {showNewProductModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-2xs p-4 animate-in fade-in duration-150">
          <div className="p-5 max-w-md w-full bg-bg-base space-y-4 shadow-2xl border border-border rounded-2xl">
            <div className="flex items-center justify-between border-b border-border pb-3">
              <div className="flex items-center gap-2">
                <div className="w-7 h-7 rounded-lg bg-brand/10 text-brand flex items-center justify-center">
                  <PackageIcon className="w-4 h-4" />
                </div>
                <h3 className="text-sm font-bold text-text-primary">
                  {isMy ? "ကုန်ပစ္စည်းအသစ် ဖန်တီးရန်" : "Create New Product"}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowNewProductModal(false)}
                aria-label="Close modal"
                className="w-8 h-8 rounded-lg text-text-muted hover:text-text-primary hover:bg-bg-subtle flex items-center justify-center transition-colors cursor-pointer"
              >
                <XIcon className="w-4 h-4" />
              </button>
            </div>

            {archivedPromptProduct ? (
              <div className="space-y-3.5 text-xs">
                <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-800 dark:text-amber-200 leading-relaxed">
                  Archived product{" "}
                  <span className="font-semibold">"{archivedPromptProduct.name}"</span>{" "}
                  already exists. Restore and use it?
                </div>
                <div className="flex justify-end gap-2">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => setArchivedPromptProduct(null)}
                    className="h-9 cursor-pointer"
                  >
                    Back
                  </Button>
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    disabled={savingNewProd}
                    onClick={handleRestoreArchivedProduct}
                    className="h-9 cursor-pointer"
                  >
                    {savingNewProd ? "Restoring..." : "Restore Product"}
                  </Button>
                </div>
              </div>
            ) : (
              <form onSubmit={handleCreateNewProduct} className="space-y-3.5 text-xs">
                <div>
                  <label className="block text-text-secondary font-semibold mb-1">
                    Product Name *
                  </label>
                  <Input
                    type="text"
                    value={newProdName}
                    onChange={(e) => setNewProdName(e.target.value)}
                    required
                    autoFocus
                    className="h-9 text-xs"
                  />
                </div>

                <div>
                  <label className="block text-text-secondary font-semibold mb-1">
                    {isMy ? "အမျိုးအစား" : "Category"}
                  </label>
                  <select
                    value={newProdCatId ? String(newProdCatId) : ""}
                    onChange={(e) => {
                      const id = e.target.value ? Number(e.target.value) : null;
                      setNewProdCatId(id);
                      const cat = (categories || []).find((c) => c.id === id);
                      setNewProdCatName(cat ? cat.name : "");
                    }}
                    className="w-full h-9 px-3 rounded-lg border border-border bg-bg-base text-xs text-text-primary focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand cursor-pointer"
                  >
                    <option value="">
                      {isMy ? "-- အမျိုးအစား ရွေးချယ်ပါ --" : "-- Select Category --"}
                    </option>
                    {(categories || []).map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-text-secondary font-semibold mb-1">
                      Code
                    </label>
                    <Input
                      type="text"
                      value={newProdSku}
                      onChange={(e) => {
                        newProdSkuTouchedRef.current = true;
                        setNewProdSku(e.target.value);
                      }}
                      className="font-mono h-9 text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-text-secondary font-semibold mb-1">
                      Unit Type
                    </label>
                    <div className="grid grid-cols-3 gap-1">
                      {(
                        [
                          { id: "PIECE" as const, label: "Pcs Only" },
                          { id: "BOX" as const, label: "Box Only" },
                          { id: "BOTH" as const, label: "Box & Pcs" },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => {
                            setNewProdUnitMode(opt.id);
                            if (opt.id === "BOX") {
                              setNewProdUnitsPerBoxStr("1");
                              if (
                                (parseFloat(newProdSellBoxStr) || 0) <= 0 &&
                                (parseFloat(newProdSellPieceStr) || 0) > 0
                              ) {
                                setNewProdSellBoxStr(newProdSellPieceStr);
                              }
                              setNewProdSellPieceStr("0");
                            } else if (opt.id === "PIECE") {
                              setNewProdUnitsPerBoxStr("1");
                              if (
                                (parseFloat(newProdSellPieceStr) || 0) <= 0 &&
                                (parseFloat(newProdSellBoxStr) || 0) > 0
                              ) {
                                setNewProdSellPieceStr(newProdSellBoxStr);
                              }
                              setNewProdSellBoxStr("0");
                            } else if (
                              (parseInt(newProdUnitsPerBoxStr.replace(/,/g, ""), 10) || 1) < 2
                            ) {
                              setNewProdUnitsPerBoxStr("2");
                            }
                          }}
                          className={`h-9 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer ${
                            newProdUnitMode === opt.id
                              ? "bg-brand text-white border-brand"
                              : "bg-bg-subtle text-text-secondary border-border hover:border-brand/40"
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {newProdUnitMode === "BOTH" && (
                  <div>
                    <label className="block text-text-secondary font-semibold mb-1">
                      Pcs in 1 Box
                    </label>
                    <Input
                      type="text"
                      inputMode="numeric"
                      value={newProdUnitsPerBoxStr}
                      onChange={(e) => setNewProdUnitsPerBoxStr(e.target.value)}
                      className="font-mono tabular-nums h-9 text-xs"
                    />
                  </div>
                )}

                <div
                  className={`grid ${
                    newProdUnitMode === "BOTH" ? "grid-cols-2" : "grid-cols-1"
                  } gap-3`}
                >
                  {newProdUnitMode !== "PIECE" && (
                    <div>
                      <label className="block text-text-secondary font-semibold mb-1">
                        Selling Price (Box)
                      </label>
                      <Input
                        type="text"
                        inputMode="decimal"
                        value={newProdSellBoxStr}
                        onChange={(e) => {
                          const val = e.target.value;
                          setNewProdSellBoxStr(val);
                          if (newProdUnitMode === "BOTH") {
                            const num = parseFloat(val.replace(/,/g, "")) || 0;
                            const u = parseInt(newProdUnitsPerBoxStr.replace(/,/g, ""), 10) || 1;
                            if (
                              newProdSellPieceAuto ||
                              !newProdSellPieceStr ||
                              newProdSellPieceStr === "0"
                            ) {
                              setNewProdSellPieceStr(
                                num > 0 && u > 0 ? Math.round(num / u).toString() : "0"
                              );
                              setNewProdSellPieceAuto(true);
                            }
                          }
                        }}
                        className="font-mono tabular-nums h-9 text-xs"
                      />
                    </div>
                  )}
                  {newProdUnitMode !== "BOX" && (
                    <div>
                      <label className="block text-text-secondary font-semibold mb-1">
                        Selling Price (Pc)
                      </label>
                      <Input
                        type="text"
                        inputMode="decimal"
                        value={newProdSellPieceStr}
                        onChange={(e) => {
                          setNewProdSellPieceStr(e.target.value);
                          setNewProdSellPieceAuto(
                            e.target.value.trim() === "" || e.target.value.trim() === "0"
                          );
                        }}
                        className="font-mono tabular-nums h-9 text-xs"
                      />
                    </div>
                  )}
                </div>

                <div className="flex justify-end gap-2 pt-3 border-t border-border">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => setShowNewProductModal(false)}
                    className="h-9 cursor-pointer"
                  >
                    Cancel
                  </Button>
                  <Button
                    type="submit"
                    variant="primary"
                    size="sm"
                    disabled={savingNewProd}
                    className="h-9 cursor-pointer"
                  >
                    {savingNewProd ? "Creating..." : "Create & Select"}
                  </Button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      </div>

      {/* Lightbox Modal for Full-Size Image Preview */}
      {lightboxImageUrl && (
        <div
          className="fixed inset-0 z-50 overflow-y-auto overscroll-contain bg-black/85 backdrop-blur-xs p-4 sm:p-8 animate-in fade-in duration-150"
          onClick={() => setLightboxImageUrl(null)}
        >
          <button
            type="button"
            onClick={() => setLightboxImageUrl(null)}
            aria-label="Close image preview"
            className="fixed top-4 right-4 z-10 w-10 h-10 rounded-full bg-white/20 hover:bg-white/35 text-white flex items-center justify-center transition-colors cursor-pointer shadow-lg"
          >
            <XIcon className="w-5 h-5" />
          </button>
          <div className="min-h-full flex items-center justify-center py-6">
            <img
              src={resolveGroceryImageUrl(lightboxImageUrl) || ""}
              alt="Expanded preview"
              className="w-auto max-w-full sm:max-w-3xl h-auto rounded-xl shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            />
          </div>
        </div>
      )}
    </div>
  );
}
