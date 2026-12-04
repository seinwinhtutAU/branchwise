import React, { useState, useMemo, useEffect, useRef } from "react";
import type { Session } from "@renderer/lib/auth";
import { useToast } from "@renderer/lib/useToast";
import { useUnsavedChangesWarning } from "../GroceryOrderConflict";
import { MobileButton } from "./MobileButton";
import { useMobileBackEntry } from "./useMobileNavigation";
import { MobilePhotoGalleryUploader } from "./MobilePhotoGalleryUploader";
import { ReceiptShareModal } from "./ReceiptShareModal";
import type { ReceiptShareData } from "./receiptImageHelper";
import { ThermalReceiptSlip } from "./ThermalReceiptSlip";
import { getLocalTodayString, loadValidDraft } from "./dateUtils";
import {
  allocateNetItemPaidAmounts,
  resolveUnitMode,
  validateReceivedAmount,
} from "../groceryDomainMath";
import { resolveGroceryImageUrl } from "../resolveGroceryImageUrl";
import { formatGrocerySaleNo } from "../groceryNumbering";
import {
  extractGroceryErrorMessage,
  getGroceryApiBaseUrl,
  getGroceryAuthHeaders,
  getSubmissionIdempotencyKey,
  invalidateGroceryOfflineCaches,
} from "../groceryApi";
import {
  TagIcon,
  TrashIcon,
  SearchIcon,
  CheckIcon,
  ChevronRightIcon,
  ChevronLeftIcon,
  HistoryIcon,
  DollarIcon,
  PackageIcon,
  XIcon,
} from "./mobileIcons";

export interface MobileCartLine {
  productId: number;
  productName: string;
  skuCode?: string | null;
  boxes: number;
  pieces: number;
  pricePerBox: number;
  pricePerPiece: number;
  unitsPerBox: number;
  imageUrl?: string | null;
}

export interface GroceryMobileCheckoutProps {
  session: Session | null;
  branchId: string;
  branchName?: string;
  products: any[];
  inventory: any[];
  paymentMethods: any[];
  lang: "en" | "my";
  editingOrder?: any | null;
  onClearEditing?: () => void;
  onCancelEdit?: () => void;
  onSaleCompleted?: (scope?: "all" | "meta" | "sales" | "purchases" | "inventory" | "money") => void | Promise<void>;
  onNavigateToRecord?: (subTab: "sales" | "stockIn" | "changes" | "closings") => void;
  onFullScreenChange?: (isFullScreen: boolean) => void;
}

export function GroceryMobileCheckout({
  session,
  branchId,
  branchName,
  products,
  inventory,
  paymentMethods = [],
  lang,
  editingOrder = null,
  onClearEditing,
  onCancelEdit,
  onSaleCompleted,
  onNavigateToRecord,
  onFullScreenChange,
}: GroceryMobileCheckoutProps): React.JSX.Element {
  const showToast = useToast();
  const apiBaseUrl = getGroceryApiBaseUrl();
  const submitKeyRef = useRef<{ signature: string; key: string } | null>(null);
  const isMy = lang === "my";

  // Derive active payment methods dynamically from DB / props
  const activePaymentMethods = useMemo(() => {
    if (Array.isArray(paymentMethods) && paymentMethods.length > 0) {
      const active = paymentMethods
        .filter((pm) => (typeof pm === "object" && pm !== null ? pm.is_active !== false : true))
        .map((pm) => (typeof pm === "object" && pm !== null ? pm.name || pm.code : String(pm)))
        .filter(Boolean);
      if (active.length > 0) return active;
    }
    return ["Cash"];
  }, [paymentMethods]);

  const currentBranchName =
    branchName ||
    (session?.user as any)?.branch_name ||
    (session?.user as any)?.branch_title ||
    "Demo Grocery";

  // Persistent Cart Draft Cache Key scoped by user + branch (1-Hour TTL)
  const userScope = session?.user?.id || session?.user?.email || "anon";
  const CART_STORAGE_KEY = `grocery_mobile_cart_draft_${userScope}_${branchId || "default"}`;
  const initialDraft = useMemo(() => loadValidDraft<any>(CART_STORAGE_KEY), [CART_STORAGE_KEY]);

  // Page Screen State: "catalog" | "checkout" | "receipt" (Full-page navigation)
  const [currentScreen, setCurrentScreen] = useState<"catalog" | "checkout" | "receipt">("catalog");

  useEffect(() => {
    onFullScreenChange?.(currentScreen === "checkout" || currentScreen === "receipt");
    return () => {
      onFullScreenChange?.(false);
    };
  }, [currentScreen, onFullScreenChange]);

  // Catalog & Filter State
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedCategory, setSelectedCategory] = useState("ALL");

  // Cart State restored from persistent localStorage draft (max 1 hour old)
  const [cart, setCart] = useState<MobileCartLine[]>(() => {
    return Array.isArray(initialDraft?.cart) ? initialDraft.cart : [];
  });

  const [customerName, setCustomerName] = useState<string>(() => {
    return typeof initialDraft?.customerName === "string" && initialDraft.customerName
      ? initialDraft.customerName
      : "Walk-in";
  });

  const [discountVal, setDiscountVal] = useState<number>(() => {
    return typeof initialDraft?.discountVal === "number" ? initialDraft.discountVal : 0;
  });

  const [discountMode, setDiscountMode] = useState<"amount" | "percent">(() => {
    return initialDraft?.discountMode === "amount" || initialDraft?.discountMode === "percent"
      ? initialDraft.discountMode
      : "percent";
  });

  // Payment Method State ("Cash" | "KPay" | "WavePay")
  const [paymentMethod, setPaymentMethod] = useState<string>(() => {
    return typeof initialDraft?.paymentMethod === "string" && initialDraft.paymentMethod
      ? initialDraft.paymentMethod
      : "Cash";
  });
  const [cashReceivedStr, setCashReceivedStr] = useState<string>("");
  const [receivedError, setReceivedError] = useState<
    "missing" | "invalid" | "negative" | "less_than_total" | "exceeds_total" | null
  >(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  useUnsavedChangesWarning(Boolean(editingOrder?.items?.[0]?.order_id));
  const hydratedEditKeyRef = useRef<string | null>(null);
  const productsRef = useRef(products);
  productsRef.current = products;

  // Populate cart once per editingOrder so catalog refreshes don't wipe in-progress edits
  useEffect(() => {
    if (!editingOrder) {
      hydratedEditKeyRef.current = null;
      return;
    }
    const editKey =
      editingOrder.saleNo ||
      (editingOrder.items || []).map((it: any) => it.id).join(",") ||
      "edit";
    if (hydratedEditKeyRef.current === editKey) return;
    hydratedEditKeyRef.current = editKey;

    const currentProducts = productsRef.current;
    const mappedCart: MobileCartLine[] = (editingOrder.items || []).map((it: any) => {
      const prod = currentProducts.find((p) => p.id === it.product_id);
      return {
        productId: it.product_id,
        productName: it.product_name || prod?.name || "Item",
        skuCode: it.stock_code || prod?.sku_code || null,
        boxes: Number(it.boxes_sold || 0),
        pieces: Number(it.pieces_sold || 0),
        pricePerBox: Number(it.price_per_box ?? prod?.selling_price_box ?? 0),
        pricePerPiece: Number(it.price_per_piece ?? prod?.selling_price_piece ?? 0),
        unitsPerBox: Number(it.units_per_box_snapshot ?? prod?.units_per_box ?? 1),
        imageUrl: it.image_url || prod?.image_url || null,
      };
    });
    setCart(mappedCart);
    if (editingOrder.customer) {
      setCustomerName(editingOrder.customer);
    }
    if (editingOrder.paymentMethod) {
      setPaymentMethod(editingOrder.paymentMethod);
    }
    if (editingOrder.totalPaid != null) {
      setCashReceivedStr(String(editingOrder.totalPaid));
    }
    if (editingOrder.totalDiscount > 0) {
      setDiscountMode("amount");
      setDiscountVal(Number(editingOrder.totalDiscount));
    } else {
      setDiscountVal(0);
    }
    setSlipPhotos(Array.isArray(editingOrder.images) ? editingOrder.images : []);
    setCurrentScreen("checkout");
  }, [editingOrder]);

  // Optional Payment Slip Photos (Restored if draft is less than 1 hour old)
  const [slipPhotos, setSlipPhotos] = useState<string[]>(() => {
    return Array.isArray(initialDraft?.slipPhotos) ? initialDraft.slipPhotos : [];
  });

  // Auto-sync Cart Draft to localStorage with 1-Hour timestamp (skip while editing existing order!)
  useEffect(() => {
    if (editingOrder) return;
    try {
      if (cart.length > 0 || slipPhotos.length > 0) {
        localStorage.setItem(
          CART_STORAGE_KEY,
          JSON.stringify({
            cart,
            customerName,
            discountVal,
            discountMode,
            paymentMethod,
            slipPhotos,
            updatedAt: Date.now(),
          })
        );
      } else {
        localStorage.removeItem(CART_STORAGE_KEY);
      }
    } catch (e) {
      console.error("Failed to save cart draft", e);
    }
  }, [editingOrder, cart, customerName, discountVal, discountMode, paymentMethod, slipPhotos, CART_STORAGE_KEY]);

  // Item Spec Modal (Bottom Sheet over Catalog)
  const [selectedProductForSheet, setSelectedProductForSheet] = useState<any | null>(null);
  const [sheetBoxQty, setSheetBoxQty] = useState<number>(1);
  const [sheetPieceQty, setSheetPieceQty] = useState<number>(0);

  useMobileBackEntry(
    currentScreen === "checkout",
    () => setCurrentScreen("catalog"),
    "checkout-screen",
  );
  useMobileBackEntry(
    currentScreen === "receipt",
    () => setCurrentScreen("catalog"),
    "checkout-receipt",
  );
  useMobileBackEntry(
    Boolean(selectedProductForSheet),
    () => setSelectedProductForSheet(null),
    "checkout-item-sheet",
  );
  const [isExtrasOpen, setIsExtrasOpen] = useState<boolean>(false);

  // Completed Order for Receipt Page
  const [completedOrder, setCompletedOrder] = useState<any | null>(null);
  const [isShareModalOpen, setIsShareModalOpen] = useState(false);

  const shareReceiptData: ReceiptShareData | null = useMemo(() => {
    if (!completedOrder) return null;
    return {
      branchName: currentBranchName,
      saleNo: completedOrder.saleNo,
      orderDate: completedOrder.orderDate,
      orderTime: completedOrder.orderTime,
      customer: completedOrder.customer || "Walk-in",
      paymentMethod: completedOrder.method,
      items: completedOrder.items.map((line: MobileCartLine) => ({
        name: line.productName,
        boxes: line.boxes,
        pieces: line.pieces,
        total: line.boxes * line.pricePerBox + line.pieces * line.pricePerPiece,
      })),
      subtotal: completedOrder.subtotal,
      discount: completedOrder.discount,
      total: completedOrder.total,
      cashReceived: completedOrder.cashReceived,
      debt: completedOrder.debt,
    };
  }, [completedOrder, currentBranchName]);

  // Inventory Map for live stock badges
  const inventoryMap = useMemo(() => {
    const map = new Map<number, any>();
    inventory.forEach((inv) => {
      map.set(inv.product_id, inv);
    });
    return map;
  }, [inventory]);

  const getProductStock = (pId: number, unitsPerBox = 1) => {
    const inv = inventoryMap.get(pId);
    if (!inv) return { boxes: 0, pieces: 0, total: 0, isOut: true };
    const uBox = unitsPerBox || inv.pieces_per_box || 1;
    const total = inv.total_units ?? (Number(inv.boxes_in_stock || 0) * uBox + Number(inv.pieces_in_stock || 0));
    const boxes = inv.boxes_in_stock ?? Math.floor(total / uBox);
    const pieces = inv.pieces_in_stock ?? (total % uBox);
    return { boxes, pieces, total, isOut: total <= 0 };
  };

  const getProductPricing = (p: any) => {
    const boxPrice = Number(p.selling_price_box || 0);
    let piecePrice = Number(p.selling_price_piece || 0);
    const uPerBox = p.units_per_box || 1;
    if (piecePrice <= 0 && boxPrice > 0 && uPerBox > 0) {
      piecePrice = Math.round(boxPrice / uPerBox);
    }
    return { boxPrice, piecePrice, uPerBox };
  };

  // Categories extraction
  const categoriesList = useMemo(() => {
    const set = new Set<string>();
    products.forEach((p) => {
      if (p.category_name) set.add(p.category_name);
    });
    return Array.from(set);
  }, [products]);

  // Filtered Catalog Items
  const catalogProducts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return products.filter((p) => {
      const matchesSearch =
        !q ||
        p.name.toLowerCase().includes(q) ||
        (p.sku_code && p.sku_code.toLowerCase().includes(q)) ||
        (p.category_name && p.category_name.toLowerCase().includes(q));

      const matchesCat =
        selectedCategory === "ALL" || p.category_name === selectedCategory;

      return matchesSearch && matchesCat;
    });
  }, [products, searchQuery, selectedCategory]);

  // Calculations
  const subtotal = useMemo(() => {
    return cart.reduce((sum, item) => sum + item.boxes * item.pricePerBox + item.pieces * item.pricePerPiece, 0);
  }, [cart]);

  const discountAmount = useMemo(() => {
    if (discountVal <= 0) return 0;
    if (discountMode === "percent") {
      return Math.round((subtotal * Math.min(100, Math.max(0, discountVal))) / 100);
    }
    return Math.min(subtotal, Math.max(0, discountVal));
  }, [subtotal, discountVal, discountMode]);

  const totalAmount = useMemo(() => {
    return Math.max(0, subtotal - discountAmount);
  }, [subtotal, discountAmount]);

  const cartByProductId = useMemo(() => {
    const map = new Map<number, MobileCartLine>();
    cart.forEach((item) => map.set(item.productId, item));
    return map;
  }, [cart]);

  const totalCartCount = useMemo(() => {
    return cart.reduce((sum, item) => sum + (item.boxes > 0 || item.pieces > 0 ? 1 : 0), 0);
  }, [cart]);

  const receivedValidation = useMemo(
    () => validateReceivedAmount(cashReceivedStr, totalAmount),
    [cashReceivedStr, totalAmount],
  );
  const liveReceivedError =
    receivedValidation.status === "invalid" ||
    receivedValidation.status === "negative" ||
    receivedValidation.status === "less_than_total" ||
    receivedValidation.status === "exceeds_total"
      ? receivedValidation.status
      : null;
  const effectivePaidTotal = useMemo(() => {
    if (receivedValidation.status === "empty") {
      return totalAmount;
    }
    if (receivedValidation.status === "valid") {
      return receivedValidation.amount;
    }
    return Math.min(totalAmount, Math.max(0, receivedValidation.amount));
  }, [receivedValidation, totalAmount]);
  const debtAmount =
    receivedValidation.status === "valid" || receivedValidation.status === "empty"
      ? Math.max(0, totalAmount - effectivePaidTotal)
      : 0;

  // Open Item Spec Sheet Modal
  const handleOpenItemSheet = (product: any) => {
    setSelectedProductForSheet(product);
    const mode = resolveUnitMode(product.unit_mode, product.units_per_box);
    const existing = cart.find((item) => item.productId === product.id);
    if (existing) {
      setSheetBoxQty(mode === "PIECE" ? 0 : existing.boxes);
      setSheetPieceQty(mode === "BOX" ? 0 : existing.pieces);
    } else {
      setSheetBoxQty(mode === "PIECE" ? 0 : 1);
      setSheetPieceQty(mode === "PIECE" ? 1 : 0);
    }
  };

  const handleCloseItemSheet = () => {
    setSelectedProductForSheet(null);
  };

  const handleSaveSheetToCart = () => {
    if (!selectedProductForSheet) return;
    const { boxPrice, piecePrice, uPerBox } = getProductPricing(selectedProductForSheet);

    setCart((prev) => {
      const idx = prev.findIndex((item) => item.productId === selectedProductForSheet.id);
      if (sheetBoxQty === 0 && sheetPieceQty === 0) {
        return prev.filter((item) => item.productId !== selectedProductForSheet.id);
      }

      const newLine: MobileCartLine = {
        productId: selectedProductForSheet.id,
        productName: selectedProductForSheet.name,
        skuCode: selectedProductForSheet.sku_code,
        boxes: sheetBoxQty,
        pieces: sheetPieceQty,
        pricePerBox: boxPrice,
        pricePerPiece: piecePrice,
        unitsPerBox: uPerBox,
        imageUrl: selectedProductForSheet.image_url,
      };

      if (idx >= 0) {
        const next = [...prev];
        next[idx] = newLine;
        return next;
      }
      return [...prev, newLine];
    });

    handleCloseItemSheet();
  };

  // Cart Adjustments inside Checkout Page
  const handleUpdateBox = (productId: number, delta: number) => {
    setCart((prev) =>
      prev
        .map((item) => {
          if (item.productId === productId) {
            const newBoxes = Math.max(0, item.boxes + delta);
            return { ...item, boxes: newBoxes };
          }
          return item;
        })
        .filter((item) => item.boxes > 0 || item.pieces > 0)
    );
  };

  const handleUpdatePiece = (productId: number, delta: number) => {
    setCart((prev) =>
      prev
        .map((item) => {
          if (item.productId === productId) {
            const newPieces = Math.max(0, item.pieces + delta);
            return { ...item, pieces: newPieces };
          }
          return item;
        })
        .filter((item) => item.boxes > 0 || item.pieces > 0)
    );
  };

  const handleRemoveLine = (productId: number) => {
    setCart((prev) => prev.filter((item) => item.productId !== productId));
  };

  const handleClearCart = () => {
    setCart([]);
    setSlipPhotos([]);
    setDiscountVal(0);
    setCashReceivedStr("");
    try {
      localStorage.removeItem(CART_STORAGE_KEY);
    } catch {}
  };

  const handleCancelEdit = () => {
    setCart([]);
    setSlipPhotos([]);
    setDiscountVal(0);
    setCashReceivedStr("");
    try {
      localStorage.removeItem(CART_STORAGE_KEY);
    } catch {}
    onClearEditing?.();
    onCancelEdit?.();
  };

  // Checkout Execution
  const handleConfirmPay = async () => {
    if (isSubmitting || cart.length === 0) return;

    if (paymentMethod === "Cash" && receivedValidation.status === "empty") {
      setReceivedError("missing");
      showToast(
        "error",
        isMy
          ? "ကျေးဇူးပြု၍ လက်ခံရရှိငွေ ထည့်သွင်းပါ"
          : "Please enter received amount"
      );
      return;
    }

    if (liveReceivedError) {
      setReceivedError(liveReceivedError);
      const errMsg =
        liveReceivedError === "exceeds_total"
          ? isMy
            ? "လက်ခံရရှိငွေသည် စုစုပေါင်းကျသင့်ငွေထက် မကျော်ရပါ"
            : "Received amount cannot exceed total"
          : liveReceivedError === "less_than_total"
          ? isMy
            ? "လက်ခံရရှိငွေသည် စုစုပေါင်းကျသင့်ငွေထက် နည်းနေပါသည်"
            : "Received amount is less than total"
          : liveReceivedError === "negative"
          ? isMy
            ? "လက်ခံရရှိငွေသည် အနုတ်မဖြစ်ရပါ"
            : "Received amount cannot be negative"
          : isMy
          ? "လက်ခံရရှိငွေကို ဂဏန်းမှန်ကန်စွာ ထည့်ပါ"
          : "Enter a valid number for received amount";
      showToast("error", errMsg);
      return;
    }

    const cleanCustomer = customerName.trim() || "Walk-in";

    setReceivedError(null);
    setIsSubmitting(true);
    try {
      const headers = getGroceryAuthHeaders(session, true);
      const today = editingOrder?.date || getLocalTodayString();
      const operator = session?.user?.name || "Cashier";
      const editingHasRealOrderNo =
        Boolean(editingOrder?.saleNo) &&
        editingOrder?.hasRealOrderNo !== false &&
        (editingOrder?.hasRealOrderNo === true ||
          (Array.isArray(editingOrder?.items) &&
            editingOrder.items.some((it: any) => Boolean(it?.sale_order_no))));
      const tempSaleOrderNo = editingHasRealOrderNo ? editingOrder.saleNo : undefined;

      const itemPaidAmounts = allocateNetItemPaidAmounts(
        effectivePaidTotal,
        cart.map((item) => item.boxes * item.pricePerBox + item.pieces * item.pricePerPiece),
        discountAmount
      );
      const batchPayload = {
        branch_id: branchId,
        expected_version: editingOrder?.items?.[0]?.order_version,
        sale_date: today,
        operator_name: operator,
        customer_name: cleanCustomer || null,
        payment_method: paymentMethod,
        sale_order_no: tempSaleOrderNo,
        discount_amount: discountAmount,
        image_urls: slipPhotos,
        items: cart.map((item, idx) => ({
          product_id: item.productId,
          boxes_sold: item.boxes,
          pieces_sold: item.pieces,
          price_per_box: item.pricePerBox,
          price_per_piece: item.pricePerPiece,
          paid_amount: itemPaidAmounts[idx] ?? 0,
        })),
      };

      const submitKey = getSubmissionIdempotencyKey(submitKeyRef, {
        mode: editingHasRealOrderNo && editingOrder?.saleNo ? `PUT:${editingOrder.saleNo}` : "POST",
        batchPayload,
      });
      const idempotentHeaders = { ...headers, "Idempotency-Key": submitKey };

      let res: Response;
      if (editingHasRealOrderNo && editingOrder?.saleNo) {
        res = await fetch(
          editingOrder.items?.[0]?.order_id
            ? `${apiBaseUrl}/api/grocery/sale-order/${editingOrder.items[0].order_id}`
            : `${apiBaseUrl}/api/grocery/sales/batch/${encodeURIComponent(editingOrder.saleNo)}`,
          {
            method: "PUT",
            headers: idempotentHeaders,
            body: JSON.stringify(batchPayload),
          }
        );
      } else {
        // Create replacement batch first so failures never destroy legacy rows
        res = await fetch(`${apiBaseUrl}/api/grocery/sales/batch`, {
          method: "POST",
          headers: idempotentHeaders,
          body: JSON.stringify(batchPayload),
        });
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          throw new Error(extractGroceryErrorMessage(errData, "Sale error during batch checkout"));
        }
        if (editingOrder && Array.isArray(editingOrder.items) && editingOrder.items.length > 0) {
          const oldIds = editingOrder.items.map((it: any) => it.id).filter(Boolean);
          if (oldIds.length > 0) {
            const delRes = await fetch(`${apiBaseUrl}/api/grocery/sales/batch-delete`, {
              method: "POST",
              headers,
              body: JSON.stringify({ branch_id: branchId, ids: oldIds }),
            });
            if (!delRes.ok) {
              const delErr = await delRes.json().catch(() => ({}));
              throw new Error(extractGroceryErrorMessage(delErr, "New sale saved, but failed to remove legacy rows"));
            }
          }
        }
      }

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(extractGroceryErrorMessage(errData, "Sale error during batch checkout"));
      }
      submitKeyRef.current = null;

      const resData = await res.json().catch(() => ({}));
      invalidateGroceryOfflineCaches();
      const firstSaleId = resData.sale_ids?.[0] || null;
      const saleNo = resData.sale_order_no || formatGrocerySaleNo(firstSaleId || 1, today);

      const receiptData = {
        saleNo,
        orderTime: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
        orderDate: today,
        customer: cleanCustomer,
        method: paymentMethod,
        items: [...cart],
        subtotal,
        discount: discountAmount,
        total: totalAmount,
        cashReceived: effectivePaidTotal,
        debt: debtAmount,
      };

      const isEditing = Boolean(editingOrder);
      setCart([]);
      setSlipPhotos([]);
      setCashReceivedStr("");
      setCustomerName("Walk-in");
      setDiscountVal(0);
      try {
        if (!isEditing) {
          localStorage.removeItem(CART_STORAGE_KEY);
        }
      } catch {}

      if (isEditing) {
        onClearEditing?.();
        showToast("success", isMy ? "အရောင်းစာရင်း ပြင်ဆင်ပြီးပါပြီ ✓" : "Sale updated successfully ✓");
        await onSaleCompleted?.("sales");
        onNavigateToRecord?.("sales");
      } else {
        setCompletedOrder(receiptData);
        setCurrentScreen("receipt");
        showToast("success", isMy ? "အရောင်းသိမ်းဆည်းပြီးပါပြီ ✓" : "Sale recorded successfully ✓");
        if (onSaleCompleted) {
          await onSaleCompleted("sales");
        }
      }
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : "Failed to record sale");
    } finally {
      setIsSubmitting(false);
    }
  };

  const hasDraftChanges = !editingOrder && (cart.length > 0 || slipPhotos.length > 0);

  // ==============================================================
  // VIEW 1: CATALOG / MENU PAGE
  // ==============================================================
  if (currentScreen === "catalog") {
    return (
      <div className="flex flex-col h-full max-w-lg mx-auto bg-bg-subtle relative">

        {/* Top Search & Category Bar */}
        <div className="p-3 shrink-0 z-30 bg-bg-base border-b border-border space-y-2.5 shadow-2xs">
          {/* Search Bar */}
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <SearchIcon className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-text-muted pointer-events-none" />
              <input
                autoComplete="off"
                type="text"
                placeholder={isMy ? "ပစ္စည်းအမည် / ဘားကုဒ် ရှာရန်..." : "Search products or barcode..."}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full h-11 min-h-[44px] pl-10 pr-11 rounded-xl border border-border bg-bg-subtle text-sm font-semibold text-text-primary placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-brand/20 focus:border-brand focus:bg-bg-base transition-colors duration-200"
              />
              {searchQuery && (
                <button
                  type="button"
                  aria-label={isMy ? "ရှာဖွေမှု ရှင်းမည်" : "Clear search"}
                  onClick={() => setSearchQuery("")}
                  className="absolute right-0.5 top-1/2 -translate-y-1/2 min-w-[44px] min-h-[44px] flex items-center justify-center text-text-muted hover:text-text-primary active:scale-90 transition-transform touch-manipulation cursor-pointer"
                >
                  <XIcon className="w-4 h-4" />
                </button>
              )}
            </div>

            {/* Quick link to Sales History */}
            <MobileButton
              variant="ghost"
              size="sm"
              className="min-h-[38px] text-brand hover:bg-brand/10 font-bold"
              icon={<HistoryIcon className="w-3.5 h-3.5" />}
              onClick={() => onNavigateToRecord?.("sales")}
              title="Sales History"
            >
              {isMy ? "မှတ်တမ်း" : "History"}
            </MobileButton>
          </div>

          {/* Category Pills (No Scrollbar) */}
          <div
            className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-0.5 text-xs select-none"
            style={{ scrollbarWidth: "none" }}
          >
            <MobileButton
              variant="pill"
              size="sm"
              active={selectedCategory === "ALL"}
              onClick={() => setSelectedCategory("ALL")}
              className="min-h-[36px] rounded-full px-3.5 tabular-nums"
            >
              {isMy ? "အားလုံး" : "All"} ({products.length})
            </MobileButton>
            {categoriesList.map((cat) => (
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
        </div>

        {/* Product Catalog List (Full-Bleed Divided List for Mobile Space) */}
        <div className="flex-1 overflow-y-auto overscroll-y-contain pb-32">
          {catalogProducts.length === 0 ? (
            <div className="m-3.5 py-12 px-4 rounded-2xl border border-dashed border-border-strong/70 bg-bg-base/70 text-center space-y-2">
              <div className="w-11 h-11 rounded-2xl bg-bg-subtle border border-border mx-auto flex items-center justify-center text-text-muted shadow-2xs">
                <SearchIcon className="w-5 h-5" />
              </div>
              <p className="text-sm font-bold text-text-primary">
                {isMy ? "ကိုက်ညီသော ကုန်ပစ္စည်း မရှိပါ" : "No products found"}
              </p>
              <p className="text-xs text-text-muted">
                {isMy ? "အခြားအမည် သို့မဟုတ် အမျိုးအစားဖြင့် ထပ်မံရှာဖွေပါ" : "Try another keyword or switch category."}
              </p>
            </div>
          ) : (
            <div className="bg-bg-base border-y border-border/70 divide-y divide-border/70">
              {catalogProducts.map((p) => {
                const { boxPrice, piecePrice, uPerBox } = getProductPricing(p);
                const stock = getProductStock(p.id, uPerBox);
                const inCart = cartByProductId.get(p.id);
                const inCartParts: string[] = [];
                if (inCart && inCart.boxes > 0) inCartParts.push(`${inCart.boxes} ${isMy ? "ဖာ" : "Box"}`);
                if (inCart && inCart.pieces > 0) inCartParts.push(`${inCart.pieces} ${isMy ? "ခု" : "Pc"}`);
                const inCartLabel = inCartParts.join(", ");

                return (
                  <div
                    key={p.id}
                    onClick={() => handleOpenItemSheet(p)}
                    className={`px-3.5 py-3 flex items-start gap-3 cursor-pointer active:bg-bg-subtle/70 transition-colors duration-150 touch-manipulation ${
                      inCart ? "bg-brand/5" : "hover:bg-bg-subtle/40"
                    }`}
                  >
                    {/* Product Thumbnail (64x64) */}
                    <div className="w-16 h-16 rounded-xl bg-bg-subtle border border-border flex items-center justify-center shrink-0 overflow-hidden text-text-muted shadow-2xs relative">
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
                        <TagIcon className="w-6 h-6 text-text-muted" />
                      )}
                    </div>

                    {/* Right Content: Top Name Row + Bottom Price/Stock & Compact + CTA */}
                    <div className="flex-1 min-w-0 space-y-1.5">
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="text-sm font-bold text-text-primary line-clamp-2 leading-[1.7] py-0.5">
                          {p.name}
                        </h3>
                        {inCartLabel && (
                          <span className="px-2 py-0.5 rounded-full bg-brand text-white text-[11px] font-bold font-mono tabular-nums shrink-0 mt-0.5">
                            {inCartLabel}
                          </span>
                        )}
                      </div>

                      <div className="flex items-end justify-between gap-2">
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs font-mono tabular-nums text-text-muted">
                            <span>
                              {isMy ? "ဖာ" : "Box"}:{" "}
                              <strong className="text-text-primary font-semibold">
                                {boxPrice > 0 ? boxPrice.toLocaleString() : "-"}
                              </strong>
                            </span>
                            <span className="text-border">·</span>
                            <span>
                              {isMy ? "ခု" : "Pc"}:{" "}
                              <strong className="text-brand font-semibold">
                                {piecePrice.toLocaleString()}
                              </strong>{" "}
                              MMK
                            </span>
                          </div>

                          <div>
                            {stock.isOut ? (
                              <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] leading-normal font-mono font-semibold bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/20">
                                {isMy ? "လက်ကျန်: ကုန်နေပါသည်" : "Stock: Out of stock"}
                              </span>
                            ) : (
                              <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] leading-normal font-mono font-semibold tabular-nums bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/20">
                                {isMy ? "လက်ကျန်" : "Stock"}: {stock.boxes} {isMy ? "ဖာ" : "Box"}, {stock.pieces} {isMy ? "ခု" : "Pc"}
                              </span>
                            )}
                          </div>
                        </div>

                        <MobileButton
                          variant="icon-primary"
                          size="icon-md"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleOpenItemSheet(p);
                          }}
                          aria-label={isMy ? `${p.name} ရွေးချယ်မည်` : `Add ${p.name}`}
                          title={isMy ? "ရွေးချယ်မည်" : "Select Quantity"}
                          className="min-w-[38px] min-h-[38px] rounded-xl text-base font-bold shrink-0 touch-manipulation"
                        >
                          +
                        </MobileButton>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Floating Order Total Bar (Thumb-Zone CTA) */}
        {cart.length > 0 && (
          <div
            className="fixed left-3 right-3 z-30 max-w-md mx-auto transition-all duration-300 animate-slide-up"
            style={{
              bottom: "calc(64px + max(14px, env(safe-area-inset-bottom)))",
            }}
          >
            <button
              type="button"
              onClick={() => {
                setReceivedError(null);
                setCurrentScreen("checkout");
              }}
              className="w-full min-h-[56px] bg-brand hover:opacity-95 text-white p-3.5 rounded-2xl shadow-xl flex items-center justify-between transition active:scale-[0.99] cursor-pointer touch-manipulation"
            >
              <div className="text-left pl-1">
                <div className="text-xs text-white/85 font-medium tabular-nums">
                  Order Total · {totalCartCount} {totalCartCount === 1 ? "Item" : "Items"}
                </div>
                <div className="text-base font-black text-white font-mono tabular-nums tracking-tight mt-0.5">
                  {totalAmount.toLocaleString()} <span className="text-xs font-normal text-white/85">MMK</span>
                </div>
              </div>

              <div className="flex items-center gap-1.5 text-xs font-bold bg-white/15 px-3.5 py-2.5 rounded-xl">
                <span>{isMy ? "ငွေရှင်းမည်" : "Checkout"}</span>
                <ChevronRightIcon className="w-4 h-4" />
              </div>
            </button>
          </div>
        )}

        {/* Item Quantity Specification Sheet (Bottom Modal) */}
        {selectedProductForSheet && (() => {
          const p = selectedProductForSheet;
          const { boxPrice, piecePrice, uPerBox } = getProductPricing(p);
          const mode = resolveUnitMode(p.unit_mode, uPerBox);
          const stock = getProductStock(p.id, uPerBox);
          const effBoxQty = mode === "PIECE" ? 0 : sheetBoxQty;
          const effPieceQty = mode === "BOX" ? 0 : sheetPieceQty;
          const itemSubtotal = (effBoxQty * boxPrice) + (effPieceQty * piecePrice);

          return (
            <div
              className="fixed inset-0 bg-black/60 z-50 flex flex-col justify-end backdrop-blur-xs animate-fade-in"
              onClick={handleCloseItemSheet}
            >
              <div
                className="bg-bg-base rounded-t-3xl shadow-2xl flex flex-col max-h-[88vh] max-w-lg mx-auto w-full animate-slide-up border-t border-border"
                onClick={(e) => e.stopPropagation()}
              >
                {/* Mobile Bottom-Sheet Drag Handle */}
                <div className="pt-2.5 pb-1 flex justify-center shrink-0">
                  <div className="w-10 h-1 rounded-full bg-border-strong/70" />
                </div>

                <div className="px-4 pb-3 pt-1 flex items-center justify-between border-b border-border shrink-0">
                  <span className="text-xs font-bold text-text-muted uppercase tracking-wider">
                    {isMy ? "အရေအတွက် ရွေးချယ်ပါ" : "Select Quantities"}
                  </span>
                  <button
                    type="button"
                    aria-label="Close"
                    onClick={handleCloseItemSheet}
                    className="min-w-[44px] min-h-[44px] -mr-1.5 rounded-full flex items-center justify-center text-text-muted hover:text-text-primary hover:bg-bg-subtle active:scale-90 transition-transform touch-manipulation cursor-pointer"
                  >
                    <XIcon className="w-5 h-5" />
                  </button>
                </div>

                <div className="p-4 overflow-y-auto overscroll-y-contain space-y-4 flex-1">
                  {/* Product Header + Live Stock Badge */}
                  <div className="flex gap-3.5 items-center">
                    <div className="w-16 h-16 rounded-xl bg-bg-subtle border border-border overflow-hidden flex items-center justify-center shrink-0">
                      {p.image_url ? (
                        <img
                          src={resolveGroceryImageUrl(p.image_url)}
                          alt={p.name}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <TagIcon className="w-8 h-8 text-text-muted" />
                      )}
                    </div>
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <h2 className="text-base font-bold text-text-primary line-clamp-2 leading-[1.7] py-0.5">{p.name}</h2>
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-xs font-medium text-text-muted bg-bg-subtle border border-border px-2 py-0.5 rounded-md">
                          {mode === "BOX"
                            ? (isMy ? "ဖာသာ" : "Box Only")
                            : mode === "PIECE"
                            ? (isMy ? "ခုသာ" : "Pcs Only")
                            : `${uPerBox} ${isMy ? "ခု / ဖာ" : "pcs in 1 box"}`}
                        </span>
                        <span className={`px-2 py-0.5 rounded-md text-xs font-semibold font-mono tabular-nums border ${
                          stock.isOut
                            ? "bg-rose-500/10 text-rose-600 dark:text-rose-400 border-rose-500/20"
                            : "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/20"
                        }`}>
                          {stock.isOut
                            ? (isMy ? "ကုန်နေပါသည်" : "Out of stock")
                            : mode === "BOX"
                            ? `${isMy ? "လက်ကျန်" : "Stock"}: ${stock.boxes} ${isMy ? "ဖာ" : "Box"}`
                            : mode === "PIECE"
                            ? `${isMy ? "လက်ကျန်" : "Stock"}: ${stock.pieces} ${isMy ? "ခု" : "Pc"}`
                            : `${isMy ? "လက်ကျန်" : "Stock"}: ${stock.boxes} ${isMy ? "ဖာ" : "Box"}, ${stock.pieces} ${isMy ? "ခု" : "Pc"}`}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Box & Piece Quantity Steppers (48px h-12) with Quick Pills */}
                  <div className="space-y-3">
                    {/* Box Stepper */}
                    {mode !== "PIECE" && (
                      <div className="rounded-xl bg-bg-subtle/50 border border-border/80 p-3 space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <div>
                            <div className="text-sm font-bold text-text-primary">{isMy ? "ဖာ (Box)" : "Box"}</div>
                            <div className="text-xs text-text-muted font-mono tabular-nums">{boxPrice.toLocaleString()} MMK / {isMy ? "ဖာ" : "Box"}</div>
                          </div>
                          <div className="flex items-center bg-bg-base border border-border rounded-xl p-0.5 h-12 w-40">
                            <button
                              type="button"
                              aria-label={isMy ? "ဖာ ၁ ဖာလျှော့မည်" : "Decrease boxes"}
                              onClick={() => setSheetBoxQty((prev) => Math.max(0, prev - 1))}
                              className="w-11 h-full rounded-lg text-text-primary hover:bg-bg-subtle active:scale-95 font-bold text-lg flex items-center justify-center shrink-0 transition-transform touch-manipulation cursor-pointer"
                            >
                              −
                            </button>
                            <input
                              autoComplete="off"
                              type="number"
                              inputMode="numeric"
                              value={sheetBoxQty}
                              min="0"
                              onChange={(e) => setSheetBoxQty(Math.max(0, parseInt(e.target.value, 10) || 0))}
                              className="w-full min-w-0 h-full text-center text-base font-bold text-text-primary bg-transparent focus:outline-none font-mono tabular-nums"
                            />
                            <button
                              type="button"
                              aria-label={isMy ? "ဖာ ၁ ဖာတိုးမည်" : "Increase boxes"}
                              onClick={() => setSheetBoxQty((prev) => prev + 1)}
                              className="w-11 h-full rounded-lg bg-brand text-white font-bold text-lg flex items-center justify-center shrink-0 active:opacity-90 shadow-xs transition-transform touch-manipulation cursor-pointer"
                            >
                              +
                            </button>
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <button type="button" onClick={() => setSheetBoxQty(0)} className="min-h-[38px] min-w-[44px] px-3 py-1 rounded-lg border border-border bg-bg-base text-xs font-bold text-text-secondary hover:text-text-primary cursor-pointer touch-manipulation">0</button>
                          <button type="button" onClick={() => setSheetBoxQty((prev) => prev + 5)} className="min-h-[38px] min-w-[44px] px-3 py-1 rounded-lg border border-border bg-bg-base text-xs font-bold text-text-secondary hover:text-text-primary cursor-pointer touch-manipulation">+5</button>
                          <button type="button" onClick={() => setSheetBoxQty((prev) => prev + 10)} className="min-h-[38px] min-w-[44px] px-3 py-1 rounded-lg border border-border bg-bg-base text-xs font-bold text-text-secondary hover:text-text-primary cursor-pointer touch-manipulation">+10</button>
                        </div>
                      </div>
                    )}

                    {/* Piece Stepper */}
                    {mode !== "BOX" && (
                      <div className="rounded-xl bg-bg-subtle/50 border border-border/80 p-3 space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <div>
                            <div className="text-sm font-bold text-text-primary">{isMy ? "ခု (Piece)" : "Pc"}</div>
                            <div className="text-xs text-text-muted font-mono tabular-nums">{piecePrice.toLocaleString()} MMK / {isMy ? "ခု" : "Pc"}</div>
                          </div>
                          <div className="flex items-center bg-bg-base border border-border rounded-xl p-0.5 h-12 w-40">
                            <button
                              type="button"
                              aria-label={isMy ? "ခု ၁ ခုလျှော့မည်" : "Decrease pieces"}
                              onClick={() => setSheetPieceQty((prev) => Math.max(0, prev - 1))}
                              className="w-11 h-full rounded-lg text-text-primary hover:bg-bg-subtle active:scale-95 font-bold text-lg flex items-center justify-center shrink-0 transition-transform touch-manipulation cursor-pointer"
                            >
                              −
                            </button>
                            <input
                              autoComplete="off"
                              type="number"
                              inputMode="numeric"
                              value={sheetPieceQty}
                              min="0"
                              onChange={(e) => setSheetPieceQty(Math.max(0, parseInt(e.target.value, 10) || 0))}
                              className="w-full min-w-0 h-full text-center text-base font-bold text-text-primary bg-transparent focus:outline-none font-mono tabular-nums"
                            />
                            <button
                              type="button"
                              aria-label={isMy ? "ခု ၁ ခုတိုးမည်" : "Increase pieces"}
                              onClick={() => setSheetPieceQty((prev) => prev + 1)}
                              className="w-11 h-full rounded-lg bg-brand text-white font-bold text-lg flex items-center justify-center shrink-0 active:opacity-90 shadow-xs transition-transform touch-manipulation cursor-pointer"
                            >
                              +
                            </button>
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <button type="button" onClick={() => setSheetPieceQty(0)} className="min-h-[38px] min-w-[44px] px-3 py-1 rounded-lg border border-border bg-bg-base text-xs font-bold text-text-secondary hover:text-text-primary cursor-pointer touch-manipulation">0</button>
                          <button type="button" onClick={() => setSheetPieceQty((prev) => prev + 5)} className="min-h-[38px] min-w-[44px] px-3 py-1 rounded-lg border border-border bg-bg-base text-xs font-bold text-text-secondary hover:text-text-primary cursor-pointer touch-manipulation">+5</button>
                          <button type="button" onClick={() => setSheetPieceQty((prev) => prev + 10)} className="min-h-[38px] min-w-[44px] px-3 py-1 rounded-lg border border-border bg-bg-base text-xs font-bold text-text-secondary hover:text-text-primary cursor-pointer touch-manipulation">+10</button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                {/* Subtotal & Add Button (Safe-Area Thumb Dock) */}
                <div
                  className="px-4 pt-3 bg-bg-base border-t border-border shrink-0 flex items-center justify-between gap-3 shadow-md"
                  style={{ paddingBottom: "max(16px, env(safe-area-inset-bottom))" }}
                >
                  <div className="min-w-0">
                    <span className="text-xs text-text-muted font-semibold block">{isMy ? "စုစုပေါင်း" : "Item Subtotal"}</span>
                    <div className="text-base font-black text-text-primary tracking-tight font-mono tabular-nums">
                      {itemSubtotal.toLocaleString()} <span className="text-xs font-bold text-text-muted">MMK</span>
                    </div>
                  </div>
                  <MobileButton
                    variant="primary"
                    size="lg"
                    onClick={handleSaveSheetToCart}
                    className="min-h-[48px] px-6"
                  >
                    {isMy ? "အော်ဒါထဲ ထည့်မည်" : "Add to Order"}
                  </MobileButton>
                </div>

              </div>
            </div>
          );
        })()}

      </div>
    );
  }

  // ==============================================================
  // VIEW 2: FULL REVIEW & CHECKOUT PAGE
  // ==============================================================
  if (currentScreen === "checkout") {
    return (
      <div className="flex flex-col h-full max-w-lg mx-auto bg-bg-subtle">


        {/* Sticky Sub-Header with Back Wayfinding & Status Pill */}
        <div className="px-3.5 py-2 border-b border-border bg-bg-base flex items-center justify-between gap-2 sticky top-0 z-30 shadow-2xs shrink-0">
          <div className="flex items-center gap-1.5 min-w-0">
            <button
              type="button"
              aria-label={
                editingOrder
                  ? (isMy ? "မှတ်တမ်းသို့" : "Back to history")
                  : (isMy ? "ကုန်ပစ္စည်းစာရင်းသို့" : "Back to catalog")
              }
              onClick={() => {
                if (editingOrder) {
                  handleCancelEdit();
                } else {
                  setCurrentScreen("catalog");
                }
              }}
              className="min-w-[44px] min-h-[44px] -ml-1.5 rounded-xl flex items-center justify-center text-text-secondary hover:text-text-primary hover:bg-bg-subtle active:scale-95 transition-transform touch-manipulation cursor-pointer shrink-0"
            >
              <ChevronLeftIcon className="w-5 h-5 stroke-[2.2]" />
            </button>
            <div className="flex items-center gap-2 min-w-0">
              <span className="font-bold text-sm text-text-primary truncate">
                {editingOrder
                  ? (isMy ? "အရောင်းပြင်ဆင်ရန်" : "Edit Sale")
                  : (isMy ? "အော်ဒါစစ်ဆေးခြင်းနှင့် ငွေရှင်းခြင်း" : "Review & Checkout")}
              </span>
              {editingOrder?.saleNo && (
                <span className="text-xs font-mono font-bold text-brand bg-brand/10 px-2 py-0.5 rounded-md border border-brand/20 shrink-0 tabular-nums">
                  {editingOrder.saleNo}
                </span>
              )}
              {editingOrder ? (
                <span className="inline-flex items-center gap-1 text-[11px] font-bold text-amber-700 dark:text-amber-300 bg-amber-500/10 border border-amber-500/25 px-2 py-0.5 rounded-full shrink-0">
                  <span className="w-1.5 h-1.5 rounded-full bg-amber-500 shrink-0" />
                  {isMy ? "ပြင်ဆင်နေသည်" : "Editing"}
                </span>
              ) : hasDraftChanges ? (
                <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300 bg-emerald-500/10 border border-emerald-500/20 px-2 py-0.5 rounded-full shrink-0">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" />
                  {isMy ? "မူကြမ်းသိမ်းပြီး" : "Draft saved"}
                </span>
              ) : null}
            </div>
          </div>
          {editingOrder ? (
            <MobileButton
              variant="destructive-ghost"
              size="sm"
              className="min-h-[36px] shrink-0"
              onClick={handleCancelEdit}
            >
              {isMy ? "ပယ်ဖျက်မည်" : "Cancel"}
            </MobileButton>
          ) : (
            <MobileButton
              variant="destructive-ghost"
              size="sm"
              className="min-h-[36px] shrink-0"
              onClick={handleClearCart}
            >
              {isMy ? "ရှင်းမည်" : "Clear"}
            </MobileButton>
          )}
        </div>

        {/* Checkout Content (Full-Bleed Sections for Wider Inputs) */}
        <div className="flex-1 overflow-y-auto overscroll-y-contain space-y-2.5 pb-6">

          {/* Section 1: Order Items List */}
          <section className="bg-bg-base border-y border-border/70 px-4 py-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <div className="w-7 h-7 rounded-lg bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                  <PackageIcon className="w-4 h-4" />
                </div>
                <span className="text-xs font-bold text-text-primary uppercase tracking-wider truncate">
                  {isMy ? "ဝယ်ယူသော ပစ္စည်းများ" : "Order Items"}
                </span>
                <span className="text-xs font-mono font-bold tabular-nums px-2 py-0.5 rounded-full bg-bg-subtle border border-border text-text-secondary shrink-0">
                  {cart.length}
                </span>
              </div>
              <MobileButton
                variant="ghost"
                size="sm"
                className="min-h-[38px] text-brand hover:bg-brand/10 font-bold"
                onClick={() => setCurrentScreen("catalog")}
              >
                {isMy ? "+ ပစ္စည်းထပ်ထည့်မည်" : "+ Add Item"}
              </MobileButton>
            </div>

            {cart.length === 0 ? (
              <div className="py-8 px-4 rounded-xl border border-dashed border-border-strong/70 bg-bg-subtle/40 text-center space-y-2">
                <p className="text-sm font-bold text-text-primary">
                  {isMy ? "အော်ဒါထဲတွင် ပစ္စည်းမရှိပါ" : "No products in order"}
                </p>
                <button
                  type="button"
                  onClick={() => setCurrentScreen("catalog")}
                  className="inline-flex items-center min-h-[38px] px-3.5 rounded-xl bg-brand/10 text-brand text-xs font-bold hover:bg-brand/15 transition-colors cursor-pointer touch-manipulation"
                >
                  {isMy ? "ပစ္စည်းများ ကြည့်ရှုမည်" : "Browse Menu"}
                </button>
              </div>
            ) : (
              <div className="divide-y divide-border/70">
                {cart.map((item) => {
                  const lineTotal = item.boxes * item.pricePerBox + item.pieces * item.pricePerPiece;
                  const matchedProd = products.find((p) => Number(p.id) === Number(item.productId));
                  const itemUnitMode = resolveUnitMode(matchedProd?.unit_mode, item.unitsPerBox);
                  const showBoxStepper = itemUnitMode !== "PIECE" || item.boxes > 0;
                  const showPieceStepper = itemUnitMode !== "BOX" || item.pieces > 0;

                  return (
                    <div
                      key={item.productId}
                      className="py-3 first:pt-1 last:pb-1 space-y-2.5 animate-fade-in"
                    >
                      {/* Top Row: Thumbnail + Name/Price + Delete */}
                      <div className="flex items-start gap-3">
                        <div className="w-12 h-12 rounded-xl bg-bg-subtle border border-border flex items-center justify-center shrink-0 overflow-hidden text-text-muted shadow-2xs">
                          {item.imageUrl ? (
                            <img
                              src={resolveGroceryImageUrl(item.imageUrl)}
                              alt={item.productName}
                              className="w-full h-full object-cover"
                              onError={(e) => {
                                (e.currentTarget as HTMLElement).style.display = "none";
                              }}
                            />
                          ) : (
                            <TagIcon className="w-6 h-6 text-text-muted" />
                          )}
                        </div>

                        <div className="min-w-0 flex-1">
                          <h4 className="text-sm font-bold text-text-primary line-clamp-2 leading-[1.7] py-0.5">
                            {item.productName}
                          </h4>
                          <div className="flex items-center flex-wrap gap-x-2 gap-y-0.5 text-[11px] font-mono tabular-nums text-text-muted mt-0.5">
                            {item.pricePerBox > 0 && (
                              <span>
                                {isMy ? "ဖာ" : "Box"}:{" "}
                                <strong className="text-text-secondary font-semibold">
                                  {item.pricePerBox.toLocaleString()}
                                </strong>
                              </span>
                            )}
                            {item.pricePerBox > 0 && item.pricePerPiece > 0 && (
                              <span className="text-border">·</span>
                            )}
                            {item.pricePerPiece > 0 && (
                              <span>
                                {isMy ? "ခု" : "Pc"}:{" "}
                                <strong className="text-text-secondary font-semibold">
                                  {item.pricePerPiece.toLocaleString()}
                                </strong>{" "}
                                MMK
                              </span>
                            )}
                          </div>
                        </div>

                        <button
                          type="button"
                          aria-label={isMy ? `${item.productName} ဖျက်မည်` : `Remove ${item.productName}`}
                          title="Delete item"
                          onClick={() => handleRemoveLine(item.productId)}
                          className="min-w-[38px] min-h-[38px] -mt-1 -mr-1 rounded-xl flex items-center justify-center text-text-muted hover:text-rose-600 hover:bg-rose-500/10 active:scale-90 transition-colors shrink-0 touch-manipulation cursor-pointer"
                        >
                          <TrashIcon className="w-4 h-4" />
                        </button>
                      </div>

                      {/* Bottom Row: Full-Width Steppers & Right-Aligned Subtotal */}
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 flex-wrap text-xs">
                          {showBoxStepper && (
                            <div className="flex items-center bg-bg-subtle rounded-xl p-0.5 border border-border h-9">
                              <span className="text-[11px] text-text-muted font-semibold px-1.5">
                                {isMy ? "ဖာ" : "Box"}
                              </span>
                              <button
                                type="button"
                                aria-label={isMy ? "ဖာလျှော့မည်" : "Decrease boxes"}
                                onClick={() => handleUpdateBox(item.productId, -1)}
                                className="w-8 h-full rounded-lg text-text-primary hover:bg-bg-base font-bold text-base flex items-center justify-center active:scale-95 cursor-pointer touch-manipulation"
                              >
                                −
                              </button>
                              <span className="min-w-[22px] text-center font-bold font-mono tabular-nums text-xs text-text-primary">
                                {item.boxes}
                              </span>
                              <button
                                type="button"
                                aria-label={isMy ? "ဖာတိုးမည်" : "Increase boxes"}
                                onClick={() => handleUpdateBox(item.productId, 1)}
                                className="w-8 h-full rounded-lg bg-brand/10 text-brand hover:bg-brand/15 font-bold text-base flex items-center justify-center active:scale-95 cursor-pointer touch-manipulation"
                              >
                                +
                              </button>
                            </div>
                          )}

                          {showPieceStepper && (
                            <div className="flex items-center bg-bg-subtle rounded-xl p-0.5 border border-border h-9">
                              <span className="text-[11px] text-text-muted font-semibold px-1.5">
                                {isMy ? "ခု" : "Pc"}
                              </span>
                              <button
                                type="button"
                                aria-label={isMy ? "ခုလျှော့မည်" : "Decrease pieces"}
                                onClick={() => handleUpdatePiece(item.productId, -1)}
                                className="w-8 h-full rounded-lg text-text-primary hover:bg-bg-base font-bold text-base flex items-center justify-center active:scale-95 cursor-pointer touch-manipulation"
                              >
                                −
                              </button>
                              <span className="min-w-[22px] text-center font-bold font-mono tabular-nums text-xs text-text-primary">
                                {item.pieces}
                              </span>
                              <button
                                type="button"
                                aria-label={isMy ? "ခုတိုးမည်" : "Increase pieces"}
                                onClick={() => handleUpdatePiece(item.productId, 1)}
                                className="w-8 h-full rounded-lg bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/15 font-bold text-base flex items-center justify-center active:scale-95 cursor-pointer touch-manipulation"
                              >
                                +
                              </button>
                            </div>
                          )}
                        </div>

                        <div className="ml-auto text-right shrink-0">
                          <span className="text-sm font-black font-mono tabular-nums text-brand tracking-tight">
                            {lineTotal.toLocaleString()}
                          </span>{" "}
                          <span className="text-[11px] font-bold text-text-muted font-mono">MMK</span>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Section 2: Payment & Settlement */}
          <section className="bg-bg-base border-y border-border/70 px-4 py-4 space-y-4">
            <div className="flex items-center gap-2">
              <div className="w-7 h-7 rounded-lg bg-brand/10 text-brand flex items-center justify-center shrink-0">
                <DollarIcon className="w-4 h-4" />
              </div>
              <span className="text-xs font-bold text-text-primary uppercase tracking-wider">
                {isMy ? "ငွေပေးချေမှု နည်းလမ်း" : "Payment Method"}
              </span>
            </div>

            <div className={`grid ${activePaymentMethods.length <= 3 ? "grid-cols-3" : "grid-cols-2 sm:grid-cols-3"} gap-2`}>
              {activePaymentMethods.map((method) => {
                const isSelected = paymentMethod === method;
                return (
                  <button
                    key={method}
                    type="button"
                    onClick={() => {
                      setPaymentMethod(method);
                      if (receivedError) setReceivedError(null);
                    }}
                    className={`min-h-[44px] py-2.5 px-3 rounded-xl border text-xs font-bold transition-colors duration-150 flex items-center justify-center cursor-pointer touch-manipulation ${
                      isSelected
                        ? "border-2 border-brand bg-brand text-white shadow-xs"
                        : "border-border text-text-secondary hover:border-text-muted bg-bg-subtle"
                    }`}
                  >
                    <span>{method}</span>
                  </button>
                );
              })}
            </div>

            {/* Received Amount */}
            <div className="pt-3 border-t border-border/60">
              <div className="flex items-center justify-between mb-2">
                <div className="text-xs font-semibold text-text-secondary uppercase tracking-wider">
                  {isMy ? "လက်ခံရရှိငွေ" : "Received"}
                </div>
                <MobileButton
                  variant="secondary"
                  size="sm"
                  className="min-h-[38px]"
                  onClick={() => {
                    setCashReceivedStr(totalAmount.toString());
                    setReceivedError(null);
                  }}
                >
                  {isMy ? "အတိအကျ" : "Exact Amount"}
                </MobileButton>
              </div>
              <div className="relative flex items-center">
                <input
                  autoComplete="off"
                  type="text"
                  inputMode="decimal"
                  placeholder={
                    paymentMethod === "Cash"
                      ? isMy
                        ? "လက်ခံရရှိငွေ ထည့်ပါ"
                        : "Enter received amount"
                      : isMy
                      ? `အပြည့် (${totalAmount.toLocaleString()})`
                      : `Full (${totalAmount.toLocaleString()})`
                  }
                  value={cashReceivedStr}
                  onChange={(e) => {
                    setCashReceivedStr(e.target.value);
                    if (receivedError) setReceivedError(null);
                  }}
                  className={`w-full h-12 bg-bg-subtle border ${
                    liveReceivedError ||
                    receivedError === "missing" ||
                    receivedError === "invalid" ||
                    receivedError === "negative" ||
                    receivedError === "less_than_total" ||
                    receivedError === "exceeds_total"
                      ? "border-rose-500 ring-2 ring-rose-500/20"
                      : "border-border focus:border-brand focus:ring-2 focus:ring-brand/20"
                  } rounded-xl px-3.5 pr-14 text-sm font-bold text-text-primary focus:outline-none focus:bg-bg-base font-mono tabular-nums transition-colors duration-200`}
                />
                <span className="absolute right-3.5 text-xs font-bold text-text-muted font-mono pointer-events-none">MMK</span>
              </div>
              {(liveReceivedError ||
                receivedError === "missing" ||
                receivedError === "invalid" ||
                receivedError === "negative" ||
                receivedError === "less_than_total" ||
                receivedError === "exceeds_total") && (
                <div className="text-rose-500 text-xs font-medium mt-1.5 flex items-center gap-1">
                  <span>
                    {(liveReceivedError || receivedError) === "exceeds_total"
                      ? isMy
                        ? `လက်ခံရရှိငွေသည် စုစုပေါင်းကျသင့်ငွေထက် မကျော်ရပါ (+${Math.max(0, receivedValidation.amount - totalAmount).toLocaleString()} MMK)`
                        : `Received amount cannot exceed total (+${Math.max(0, receivedValidation.amount - totalAmount).toLocaleString()} MMK)`
                      : (liveReceivedError || receivedError) === "less_than_total"
                      ? isMy
                        ? `လက်ခံရရှိငွေသည် စုစုပေါင်းကျသင့်ငွေထက် နည်းနေပါသည် (-${Math.max(0, totalAmount - receivedValidation.amount).toLocaleString()} MMK)`
                        : `Received amount is less than total (-${Math.max(0, totalAmount - receivedValidation.amount).toLocaleString()} MMK)`
                      : (liveReceivedError || receivedError) === "negative"
                      ? isMy
                        ? "လက်ခံရရှိငွေသည် အနုတ်မဖြစ်ရပါ"
                        : "Received amount cannot be negative"
                      : (liveReceivedError || receivedError) === "invalid"
                      ? isMy
                        ? "လက်ခံရရှိငွေကို ဂဏန်းမှန်ကန်စွာ ထည့်ပါ"
                        : "Enter a valid number for received amount"
                      : isMy
                      ? "ကျေးဇူးပြု၍ လက်ခံရရှိငွေ ထည့်သွင်းပါ"
                      : "Please enter received amount"}
                  </span>
                </div>
              )}
            </div>

            {/* Customer Name (Optional sale note, independent of payment) */}
            <div className="pt-3 border-t border-border/60 space-y-1.5">
              <label className="block text-xs font-semibold text-text-secondary">
                {isMy ? "ဝယ်သူအမည် (ရွေးချယ်ရန်)" : "Customer Name (Optional)"}
              </label>
              <input
                type="text"
                value={customerName}
                onChange={(e) => setCustomerName(e.target.value)}
                placeholder="Walk-in"
                className="w-full h-12 bg-bg-subtle border border-border rounded-xl px-3.5 text-sm font-semibold text-text-primary focus:outline-none focus:ring-2 focus:ring-brand/20 focus:border-brand focus:bg-bg-base transition-colors duration-200"
              />
            </div>
          </section>

          {/* Section 3: Collapsible Discount & Payment Slip */}
          <section className="bg-bg-base border-y border-border/70 px-4 py-3 space-y-3">
            <button
              type="button"
              onClick={() => setIsExtrasOpen((prev) => !prev)}
              className="w-full min-h-[44px] flex items-center justify-between text-xs font-bold text-text-primary cursor-pointer touch-manipulation"
            >
              <span className="uppercase tracking-wider text-text-secondary">
                {isMy ? "လျှော့စျေးနှင့် ငွေလွှဲပြေစာ (ရွေးချယ်ရန်)" : "Discount & Payment Slip"}
              </span>
              <span className="flex items-center gap-2 font-mono tabular-nums">
                {discountAmount > 0 && (
                  <span className="text-amber-600 font-bold">-{discountAmount.toLocaleString()}</span>
                )}
                {slipPhotos.length > 0 && (
                  <span className="text-brand font-bold">{slipPhotos.length} slip(s)</span>
                )}
                <ChevronRightIcon
                  className={`w-4 h-4 text-text-muted transition-transform duration-200 ${
                    isExtrasOpen || discountVal > 0 || slipPhotos.length > 0 ? "-rotate-90" : "rotate-90"
                  }`}
                />
              </span>
            </button>

            {(isExtrasOpen || discountVal > 0 || slipPhotos.length > 0) && (
              <div className="pt-3 border-t border-border/60 space-y-4">
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-xs font-semibold text-text-secondary">
                      {isMy ? "လျှော့စျေး" : "Discount"}
                    </span>
                    <div className="flex bg-bg-subtle p-0.5 rounded-lg text-xs font-semibold border border-border">
                      <button
                        type="button"
                        onClick={() => setDiscountMode("percent")}
                        className={`min-h-[38px] px-3 py-1 rounded-md transition-colors cursor-pointer touch-manipulation ${
                          discountMode === "percent" ? "bg-bg-base text-text-primary shadow-xs" : "text-text-muted"
                        }`}
                      >
                        Percent (%)
                      </button>
                      <button
                        type="button"
                        onClick={() => setDiscountMode("amount")}
                        className={`min-h-[38px] px-3 py-1 rounded-md transition-colors cursor-pointer touch-manipulation ${
                          discountMode === "amount" ? "bg-bg-base text-text-primary shadow-xs" : "text-text-muted"
                        }`}
                      >
                        MMK
                      </button>
                    </div>
                  </div>
                  <div className="relative flex items-center">
                    <input
                      autoComplete="off"
                      type="number"
                      inputMode="decimal"
                      min="0"
                      placeholder="0"
                      value={discountVal === 0 ? "" : discountVal}
                      onChange={(e) => setDiscountVal(Math.max(0, parseFloat(e.target.value) || 0))}
                      className="w-full h-12 bg-bg-subtle border border-border rounded-xl px-3.5 pr-14 text-sm font-bold text-text-primary focus:outline-none focus:ring-2 focus:ring-brand/20 focus:border-brand focus:bg-bg-base font-mono tabular-nums transition-colors duration-200"
                    />
                    <span className="absolute right-3.5 text-xs font-bold text-text-muted font-mono pointer-events-none">
                      {discountMode === "percent" ? "%" : "MMK"}
                    </span>
                  </div>
                </div>

                <MobilePhotoGalleryUploader
                  photos={slipPhotos}
                  onChange={setSlipPhotos}
                  uploadFolder="sales"
                  session={session}
                  title={isMy ? "ငွေလွှဲပြေစာ ဓာတ်ပုံ (ရွေးချယ်ရန်)" : "Payment Slip (Optional)"}
                  lang={lang}
                  className="pt-3 border-t border-border/60"
                />
              </div>
            )}
          </section>

          {/* Section 4: Order Summary Calculation */}
          <section className="bg-bg-base border-y border-border/70 px-4 py-4 space-y-2.5 text-sm">
            <div className="flex justify-between items-center text-text-secondary">
              <span className="font-medium">{isMy ? "စုစုပေါင်း" : "Subtotal"}</span>
              <span className="text-text-primary font-semibold font-mono tabular-nums">{subtotal.toLocaleString()} MMK</span>
            </div>

            {discountAmount > 0 && (
              <div className="flex justify-between items-center text-amber-600 font-medium">
                <span>
                  {isMy ? "လျှော့စျေး" : "Discount"} ({discountMode === "percent" ? `${discountVal}%` : "MMK"})
                </span>
                <span className="font-semibold font-mono tabular-nums">-{discountAmount.toLocaleString()} MMK</span>
              </div>
            )}

            <div className="flex justify-between items-baseline text-text-primary pt-2.5 border-t border-border">
              <span className="text-sm font-bold">{isMy ? "ပေးချေရန် စုစုပေါင်း" : "Total Payable"}</span>
              <span className="text-base font-black font-mono tabular-nums text-brand">
                {totalAmount.toLocaleString()} <span className="text-xs font-bold text-text-muted">MMK</span>
              </span>
            </div>
          </section>

        </div>

        {/* Thumb-Zone Sticky Total + Action Dock */}
        <div
          className="px-3.5 pt-2.5 border-t border-border bg-bg-base shrink-0 z-20 shadow-lg space-y-2.5"
          style={{
            paddingBottom: onFullScreenChange
              ? "max(14px, env(safe-area-inset-bottom))"
              : "calc(64px + max(14px, env(safe-area-inset-bottom)))",
          }}
        >
          <div className="flex items-center justify-between gap-2 px-0.5">
            <div className="flex items-center gap-1.5 text-xs text-text-secondary min-w-0">
              <span className="font-semibold shrink-0">{isMy ? "ပေးချေရန်" : "Total Payable"}</span>
              {cart.length > 0 && (
                <span className="text-[11px] font-mono tabular-nums text-text-muted truncate">
                  · {cart.length} {isMy ? "မျိုး" : cart.length === 1 ? "item" : "items"}
                </span>
              )}
            </div>
            <div className="text-base font-black font-mono tabular-nums text-text-primary shrink-0">
              {totalAmount.toLocaleString()} <span className="text-xs font-bold text-text-muted">MMK</span>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <MobileButton
              variant="secondary"
              size="lg"
              fullWidth
              className="min-h-[48px]"
              onClick={() => {
                if (editingOrder) {
                  handleCancelEdit();
                } else {
                  setCurrentScreen("catalog");
                }
              }}
            >
              {isMy ? "ပယ်ဖျက်မည်" : "Cancel"}
            </MobileButton>
            <MobileButton
              variant="primary"
              size="lg"
              fullWidth
              className="min-h-[48px]"
              disabled={isSubmitting || cart.length === 0}
              onClick={handleConfirmPay}
              icon={<CheckIcon className="w-4 h-4" />}
              iconPosition="right"
            >
              {isSubmitting
                ? editingOrder
                  ? (isMy ? "သိမ်းဆည်းနေသည်..." : "Saving...")
                  : (isMy ? "အရောင်းသိမ်းဆည်းနေသည်..." : "Recording Sale...")
                : editingOrder
                ? (isMy ? "ပြင်ဆင်မှု သိမ်းဆည်းမည်" : "Save Changes")
                : (isMy ? "အရောင်းအတည်ပြုမည်" : "Confirm Order")}
            </MobileButton>
          </div>
        </div>

      </div>
    );
  }

  // ==============================================================
  // VIEW 3: FULL DIGITAL THERMAL RECEIPT PAGE
  // ==============================================================
  return (
    <div className="flex flex-col h-full min-h-0 max-w-lg mx-auto bg-bg-subtle overflow-hidden">
      <div className="flex-1 min-h-0 overflow-y-auto overscroll-y-contain px-4 pt-4 pb-3">
        {shareReceiptData && (
          <ThermalReceiptSlip data={shareReceiptData} lang={lang} />
        )}
      </div>

      {/* Receipt Action Buttons */}
      <div
        className="shrink-0 px-4 pt-3 border-t border-border bg-bg-base space-y-2.5 shadow-lg"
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
          onClick={() => setIsShareModalOpen(true)}
        >
          {isMy ? "ပြေစာ ပေးပို့မည်" : "Send Receipt"}
        </MobileButton>
        <MobileButton
          variant="primary"
          size="lg"
          fullWidth
          className="min-h-[48px]"
          onClick={() => {
            setCurrentScreen("catalog");
            setCompletedOrder(null);
          }}
        >
          {isMy ? "ပြီးပါပြီ" : "Done"}
        </MobileButton>
      </div>

      <ReceiptShareModal
        isOpen={isShareModalOpen}
        onClose={() => setIsShareModalOpen(false)}
        receiptData={shareReceiptData}
        lang={lang}
      />
    </div>
  );
}
