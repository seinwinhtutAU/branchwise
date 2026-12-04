import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@renderer/components/ui/Button";
import { Spinner } from "@renderer/components/ui/Spinner";
import {
  ClipboardIcon,
  PackageIcon,
  SearchIcon,
  TrashIcon,
} from "@renderer/components/ui/icons";
import { LOW_STOCK_BOX_THRESHOLD } from "./groceryConstants";
import {
  isLowStockItem,
  resolveUnitMode,
  validateReceivedAmount,
  type GroceryUnitMode,
} from "./groceryDomainMath";
import { formatGrocerySaleNo } from "./groceryNumbering";
import { PlusIcon, TagIcon, XIcon } from "./mobile/mobileIcons";
import { resolveGroceryImageUrl } from "./resolveGroceryImageUrl";

export interface PosProductMeta {
  id: number;
  name: string;
  category_id: number | null;
  category_name: string | null;
  sku_code: string | null;
  units_per_box: number;
  unit_mode?: GroceryUnitMode;
  selling_price_box: number;
  selling_price_piece: number;
  image_url?: string | null;
  image_urls?: string[];
}

export interface PosCategoryMeta {
  id: number;
  name: string;
}

export interface PosPaymentMethod {
  id: number;
  name: string;
  code: string;
  is_active: boolean;
}

export interface PosInventoryItem {
  product_id: number;
  boxes_in_stock: number;
  pieces_in_stock: number;
  expire_date: string | null;
}

export interface PosCartItem {
  product_id: number;
  product_name: string;
  category_name: string | null;
  pieces_per_box: number;
  unit_mode?: GroceryUnitMode;
  boxes_sold: number;
  pieces_sold: number;
  price_per_box: number;
  price_per_piece: number;
  in_stock_pieces: number;
  image_url?: string | null;
}

export interface PosCartTotals {
  subtotal: number;
  discountAmount: number;
  totalBill: number;
  totalPieces: number;
  paid: number;
  debt: number;
}

export interface GroceryDesktopPosProps {
  products: PosProductMeta[];
  categories: PosCategoryMeta[];
  paymentMethods: PosPaymentMethod[];
  invMap: Map<number, PosInventoryItem>;
  cart: PosCartItem[];
  cartTotals: PosCartTotals;
  nextSaleId: number;
  editingPosSaleOrderNo: string | null;
  customerName: string;
  onCustomerNameChange: (val: string) => void;
  selectedPaymentMethod: string;
  onSelectPaymentMethod: (name: string) => void;
  onOpenAddPaymentModal: () => void;
  paidAmountStr: string;
  onPaidAmountChange: (val: string) => void;
  onSetExactCash: () => void;
  posDiscountVal: number;
  onPosDiscountValChange: (val: number) => void;
  posDiscountMode: "amount" | "percent";
  onPosDiscountModeChange: (mode: "amount" | "percent") => void;
  posSlipPhotos: string[];
  uploadingPosSlip: boolean;
  onUploadPosSlipPhotos: (files: FileList | File[]) => void;
  onRemovePosSlipPhoto: (idx: number) => void;
  onOpenLightbox: (url: string) => void;
  onOpenProductPhotoModal: (product: PosProductMeta) => void;
  onAddToCart: (product: PosProductMeta, type: "box" | "piece") => void;
  onUpdateCartQty: (
    productId: number,
    field: "boxes_sold" | "pieces_sold",
    delta: number,
  ) => void;
  onSetCartQty: (
    productId: number,
    field: "boxes_sold" | "pieces_sold",
    rawVal: string,
  ) => void;
  onRemoveCartItem: (productId: number) => void;
  onClearCart: () => void;
  onCheckout: () => void;
  submitting: boolean;
  lang?: "en" | "my";
  selectedCategory?: string;
  onSelectedCategoryChange?: (cat: string) => void;
}

function formatMoney(amount: number | string | null | undefined): string {
  if (amount == null || amount === "") return "0";
  const num =
    typeof amount === "string" ? parseFloat(amount.replace(/,/g, "")) : amount;
  if (isNaN(num)) return "0";
  return num.toLocaleString();
}

function formatBoxPieceLabel(
  boxes: number,
  pieces: number,
  boxLabel: string,
  pieceLabel: string,
): string {
  const parts: string[] = [];
  if (boxes > 0) parts.push(`${boxes} ${boxLabel}`);
  if (pieces > 0) parts.push(`${pieces} ${pieceLabel}`);
  return parts.length > 0 ? parts.join(", ") : `0 ${pieceLabel}`;
}

function CameraIcon({ className = "w-3.5 h-3.5" }: { className?: string }) {
  return (
    <svg
      className={className}
      fill="none"
      viewBox="0 0 24 24"
      stroke="currentColor"
      strokeWidth={2}
    >
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M3 9a2 2 0 012-2h.93a2 2 0 001.664-.89l.812-1.22A2 2 0 0110.07 4h3.86a2 2 0 011.664.89l.812 1.22A2 2 0 0018.07 7H19a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2V9z"
      />
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M15 13a3 3 0 11-6 0 3 3 0 016 0z"
      />
    </svg>
  );
}

function CartIcon({ className = "w-10 h-10" }: { className?: string }) {
  return (
    <svg
      className={className}
      fill="none"
      viewBox="0 0 24 24"
      stroke="currentColor"
      strokeWidth={1.6}
    >
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M3 3h2l.4 2M7 13h10l4-8H5.4M7 13L5.4 5M7 13l-2.293 2.293c-.63.63-.184 1.707.707 1.707H17m0 0a2 2 0 100 4 2 2 0 000-4zm-8 2a2 2 0 11-4 0 2 2 0 014 0z"
      />
    </svg>
  );
}

export function GroceryDesktopPos({
  products,
  categories,
  paymentMethods,
  invMap,
  cart,
  cartTotals,
  nextSaleId,
  editingPosSaleOrderNo,
  customerName,
  onCustomerNameChange,
  selectedPaymentMethod,
  onSelectPaymentMethod,
  onOpenAddPaymentModal,
  paidAmountStr,
  onPaidAmountChange,
  onSetExactCash,
  posDiscountVal,
  onPosDiscountValChange,
  posDiscountMode,
  onPosDiscountModeChange,
  posSlipPhotos,
  uploadingPosSlip,
  onUploadPosSlipPhotos,
  onRemovePosSlipPhoto,
  onOpenLightbox,
  onOpenProductPhotoModal,
  onAddToCart,
  onUpdateCartQty,
  onSetCartQty,
  onRemoveCartItem,
  onClearCart,
  onCheckout,
  submitting,
  lang = "en",
  selectedCategory: controlledCategory,
  onSelectedCategoryChange,
}: GroceryDesktopPosProps): React.JSX.Element {
  const isMy = lang === "my";
  const searchInputRef = useRef<HTMLInputElement>(null);

  const [posSearch, setPosSearch] = useState("");
  const deferredPosSearch = useDeferredValue(posSearch);
  const [internalCategory, setInternalCategory] = useState("ALL");
  const selectedCategory = controlledCategory ?? internalCategory;
  const setSelectedCategory = (cat: string) => {
    if (onSelectedCategoryChange) onSelectedCategoryChange(cat);
    else setInternalCategory(cat);
  };

  const [catalogLimit, setCatalogLimit] = useState(60);
  const [discountOpen, setDiscountOpen] = useState(false);
  const [slipsOpen, setSlipsOpen] = useState(false);

  const labels = useMemo(
    () => ({
      searchPlaceholder: isMy
        ? "ဘားကုဒ် (Enter နှိပ်၍ ထည့်ရန်) သို့မဟုတ် ပစ္စည်းအမည် ရှာရန်..."
        : "Scan barcode / SKU (Enter to add) or search product...",
      all: isMy ? "အားလုံး" : "All",
      box: isMy ? "ဖာ" : "Box",
      piece: isMy ? "ခု" : "Pc",
      add1Box: isMy ? "+ ၁ ဖာ" : "+ 1 Box",
      add1Piece: isMy ? "+ ၁ ခု" : "+ 1 Piece",
      outOfStock: isMy ? "ကုန်နေပါသည်" : "0 in stock",
      lowStock: isMy ? "လက်ကျန်နည်း" : "Low stock",
      noProducts: isMy ? "ကုန်ပစ္စည်း မတွေ့ပါ" : "No products found",
      noProductsHint: isMy
        ? "အခြားစကားလုံး သို့မဟုတ် အမျိုးအစား ပြောင်း၍ ရှာကြည့်ပါ"
        : "Try another keyword or select a different category",
      showMore: isMy ? "ထပ်မံပြသမည်" : "Show More",
      sale: isMy ? "အရောင်း" : "Sale",
      editing: isMy ? "ပြင်ဆင်နေသည်" : "Editing",
      saleNo: isMy ? "အမှတ်စဉ်" : "Sale No.",
      clearAll: isMy ? "အားလုံးရှင်း" : "Clear All",
      cartEmpty: isMy ? "ခြင်းတောင်း ဗလာဖြစ်နေသည်" : "Cart is empty",
      cartEmptyHint: isMy
        ? "ဘယ်ဘက်မှ ပစ္စည်းရွေးပါ သို့မဟုတ် SKU ရိုက်ပြီး Enter နှိပ်ပါ"
        : "Click products on the left or scan SKU + Enter to add",
      subtotal: isMy ? "စုစုပေါင်း" : "Subtotal",
      discount: isMy ? "လျှော့စျေး" : "Discount",
      slips: isMy ? "ငွေလွှဲပြေစာ" : "Slips",
      addSlips: isMy ? "+ ပြေစာထည့်မည်" : "+ Add Slips",
      uploading: isMy ? "တင်နေသည်..." : "Uploading...",
      payment: isMy ? "ငွေပေးချေမှု" : "Payment",
      received: isMy ? "လက်ခံငွေ" : "Received",
      exact: isMy ? "အတိအကျ" : "Exact",
      customer: isMy ? "ဝယ်သူအမည်" : "Customer Name",
      customerPlaceholder: isMy ? "Walk-in (ရွေးချယ်ရန်)" : "Walk-in (optional)",
      receivedInvalid: isMy
        ? "လက်ခံရရှိငွေကို ဂဏန်းမှန်ကန်စွာ ထည့်ပါ"
        : "Enter a valid number for received amount",
      receivedNegative: isMy
        ? "လက်ခံရရှိငွေသည် အနုတ်မဖြစ်ရပါ"
        : "Received amount cannot be negative",
      receivedLessThanTotal: isMy
        ? "လက်ခံရရှိငွေသည် စုစုပေါင်းကျသင့်ငွေထက် နည်းနေပါသည်"
        : "Received amount is less than total",
      receivedExceedsTotal: isMy
        ? "လက်ခံရရှိငွေသည် စုစုပေါင်းကျသင့်ငွေထက် မကျော်ရပါ"
        : "Received amount cannot exceed total",
      total: isMy ? "ပေးချေရန် စုစုပေါင်း" : "Total",
      checkout: isMy ? "ငွေရှင်းမည်" : "Complete Checkout",
    }),
    [isMy],
  );

  // Keyboard shortcut: "/" or "F2" focuses the search bar
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "F2") {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
        return;
      }
      if (
        e.key === "/" &&
        document.activeElement?.tagName !== "INPUT" &&
        document.activeElement?.tagName !== "TEXTAREA"
      ) {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const filteredProducts = useMemo(() => {
    const q = deferredPosSearch.trim().toLowerCase();
    return products.filter((p) => {
      const matchesSearch =
        !q ||
        p.name.toLowerCase().includes(q) ||
        (p.sku_code && p.sku_code.toLowerCase().includes(q));
      const matchesCat =
        selectedCategory === "ALL" || p.category_name === selectedCategory;
      return matchesSearch && matchesCat;
    });
  }, [products, deferredPosSearch, selectedCategory]);

  const pagedProducts = useMemo(
    () => filteredProducts.slice(0, catalogLimit),
    [filteredProducts, catalogLimit],
  );

  const categoryCounts = useMemo(() => {
    const map = new Map<string, number>();
    products.forEach((p) => {
      if (p.category_name) {
        map.set(p.category_name, (map.get(p.category_name) ?? 0) + 1);
      }
    });
    return map;
  }, [products]);

  const cartByProductId = useMemo(() => {
    const map = new Map<number, PosCartItem>();
    cart.forEach((item) => map.set(item.product_id, item));
    return map;
  }, [cart]);

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "Enter") return;
    const q = posSearch.trim().toLowerCase();
    if (!q) return;

    const exactSku = products.find(
      (p) => (p.sku_code || "").trim().toLowerCase() === q,
    );
    const target =
      exactSku || (filteredProducts.length === 1 ? filteredProducts[0] : null);
    if (!target) return;

    e.preventDefault();
    const mode = resolveUnitMode(target.unit_mode, target.units_per_box);
    const hasPiecePrice = target.selling_price_piece > 0;
    const hasBoxOnly = mode === "BOX" || (mode === "BOTH" && target.selling_price_box > 0 && !hasPiecePrice);
    onAddToCart(target, hasBoxOnly ? "box" : "piece");
    setPosSearch("");
  };

  const renderStockBadge = (p: PosProductMeta, invItem?: PosInventoryItem) => {
    const boxes = invItem ? invItem.boxes_in_stock : 0;
    const pieces = invItem ? invItem.pieces_in_stock : 0;
    const stockText = formatBoxPieceLabel(boxes, pieces, labels.box, labels.piece);

    if (boxes <= 0 && pieces <= 0) {
      return (
        <span className="px-2 py-0.5 rounded-full text-xs font-semibold bg-rose-500/90 text-white shadow-2xs">
          {labels.outOfStock}
        </span>
      );
    }

    const totalUnits = boxes * Math.max(1, p.units_per_box || 1) + pieces;
    const isLow = invItem
      ? isLowStockItem(totalUnits, p.units_per_box, LOW_STOCK_BOX_THRESHOLD)
      : false;
    if (isLow) {
      return (
        <span className="px-2 py-0.5 rounded-full text-xs font-semibold bg-amber-500/90 text-white shadow-2xs">
          {labels.lowStock} · {stockText}
        </span>
      );
    }

    return (
      <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-bg-base/90 border border-border text-text-primary shadow-2xs">
        {stockText}
      </span>
    );
  };

  const hasDiscount = posDiscountVal > 0 || cartTotals.discountAmount > 0;
  const hasSlips = posSlipPhotos.length > 0;
  const isDiscountVisible = discountOpen || hasDiscount;
  const isSlipsVisible = slipsOpen || hasSlips;
  const receivedCheck = useMemo(
    () => validateReceivedAmount(paidAmountStr, cartTotals.totalBill),
    [paidAmountStr, cartTotals.totalBill],
  );
  const receivedErrorText =
    receivedCheck.status === "invalid"
      ? labels.receivedInvalid
      : receivedCheck.status === "negative"
      ? labels.receivedNegative
      : receivedCheck.status === "less_than_total"
      ? `${labels.receivedLessThanTotal} (-${formatMoney(
          Math.max(0, cartTotals.totalBill - receivedCheck.amount),
        )} MMK)`
      : receivedCheck.status === "exceeds_total"
      ? `${labels.receivedExceedsTotal} (+${formatMoney(
          Math.max(0, receivedCheck.amount - cartTotals.totalBill),
        )} MMK)`
      : null;

  return (
    <div className="flex-1 flex overflow-hidden w-full h-full bg-bg-subtle">
      {/* Left: Product Catalog */}
      <section className="flex-1 flex flex-col border-r border-border bg-bg-subtle overflow-hidden">
        {/* Search, View Switcher & Category Pills */}
        <div className="p-3 border-b border-border bg-bg-base flex flex-col gap-2.5 shrink-0">
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <SearchIcon className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-text-muted pointer-events-none" />
              <input
                ref={searchInputRef}
                type="text"
                aria-label={labels.searchPlaceholder}
                placeholder={labels.searchPlaceholder}
                value={posSearch}
                onChange={(e) => setPosSearch(e.target.value)}
                onKeyDown={handleSearchKeyDown}
                className="w-full h-10 pl-9 pr-12 rounded-xl border border-border bg-bg-subtle text-xs text-text-primary placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-brand/40 focus:border-brand font-medium transition-colors"
              />
              {posSearch ? (
                <button
                  type="button"
                  onClick={() => setPosSearch("")}
                  aria-label="Clear search"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 w-6 h-6 rounded-md text-text-muted hover:text-text-primary hover:bg-bg-base flex items-center justify-center cursor-pointer transition-colors"
                >
                  <XIcon className="w-3.5 h-3.5" />
                </button>
              ) : (
                <kbd className="hidden sm:inline-flex items-center px-1.5 py-0.5 rounded-md bg-bg-base border border-border text-[10px] font-mono font-semibold text-text-muted absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none">
                  F2
                </kbd>
              )}
            </div>
          </div>

          {/* Category Pills */}
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
            <button
              type="button"
              onClick={() => setSelectedCategory("ALL")}
              className={`h-8 px-3 rounded-lg text-xs font-medium whitespace-nowrap cursor-pointer transition-colors inline-flex items-center gap-1.5 ${
                selectedCategory === "ALL"
                  ? "bg-brand text-white shadow-xs font-semibold"
                  : "bg-bg-subtle text-text-secondary border border-border/70 hover:text-text-primary hover:bg-bg-raised"
              }`}
            >
              <span>{labels.all}</span>
              <span className="font-mono tabular-nums text-[11px] opacity-80">
                ({products.length})
              </span>
            </button>
            {categories.map((c) => {
              const count = categoryCounts.get(c.name) ?? 0;
              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setSelectedCategory(c.name)}
                  className={`h-8 px-3 rounded-lg text-xs font-medium whitespace-nowrap cursor-pointer transition-colors inline-flex items-center gap-1.5 ${
                    selectedCategory === c.name
                      ? "bg-brand text-white shadow-xs font-semibold"
                      : "bg-bg-subtle text-text-secondary border border-border/70 hover:text-text-primary hover:bg-bg-raised"
                  }`}
                >
                  <span>{c.name}</span>
                  <span className="font-mono tabular-nums text-[11px] opacity-75">
                    ({count})
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Product Grid Body */}
        <div className="flex-1 overflow-y-auto p-4">
          {filteredProducts.length === 0 ? (
            <div className="py-20 flex flex-col items-center justify-center text-center text-text-muted">
              <PackageIcon className="w-10 h-10 mb-2 opacity-40" />
              <p className="text-xs font-semibold text-text-secondary">
                {labels.noProducts}
              </p>
              <p className="text-xs text-text-muted mt-0.5 max-w-[260px]">
                {labels.noProductsHint}
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4 gap-3.5">
              {pagedProducts.map((p) => {
                const invItem = invMap.get(p.id);
                const isOutOfStock = !invItem || (invItem.boxes_in_stock <= 0 && invItem.pieces_in_stock <= 0);
                const inCart = cartByProductId.get(p.id);
                const mode = resolveUnitMode(p.unit_mode, p.units_per_box);
                const boxPrice = p.selling_price_box > 0 ? p.selling_price_box : 0;
                const piecePrice =
                  p.selling_price_piece > 0
                    ? p.selling_price_piece
                    : boxPrice > 0
                    ? Math.round(boxPrice / Math.max(1, p.units_per_box))
                    : 0;
                const hasBox = mode === "BOX" || (mode === "BOTH" && boxPrice > 0);
                const hasPiece = mode !== "BOX";

                return (
                  <div
                    key={p.id}
                    className={`group flex flex-col justify-between p-3.5 rounded-2xl border bg-bg-base transition-colors text-left ${
                      inCart
                        ? "border-brand ring-1 ring-brand/20"
                        : "border-border hover:border-brand/50"
                    }`}
                  >
                    <div className="space-y-3">
                      {/* Product Image */}
                      <div
                        className={`w-full aspect-[4/3] bg-bg-subtle rounded-xl border border-border/60 flex items-center justify-center relative overflow-hidden ${
                          isOutOfStock ? "opacity-70" : ""
                        }`}
                      >
                        {p.image_url ? (
                          <img
                            src={resolveGroceryImageUrl(p.image_url)}
                            alt={p.name}
                            onClick={() => p.image_url && onOpenLightbox(p.image_url)}
                            title="Click to view full photo"
                            className="w-full h-full object-cover cursor-pointer hover:opacity-90 transition-opacity"
                            onError={(e) => {
                              (e.currentTarget as HTMLElement).style.display =
                                "none";
                            }}
                          />
                        ) : (
                          <div className="w-11 h-11 rounded-xl bg-brand/10 border border-brand/20 flex items-center justify-center text-brand">
                            <PackageIcon className="w-5 h-5" />
                          </div>
                        )}

                        <div className="absolute top-2 right-2">
                          {renderStockBadge(p, invItem)}
                        </div>

                        {inCart && (
                          <div className="absolute bottom-2 left-2 px-2.5 py-0.5 rounded-full bg-brand text-white text-[11px] font-bold font-mono tabular-nums shadow-xs">
                            {formatBoxPieceLabel(
                              inCart.boxes_sold,
                              inCart.pieces_sold,
                              labels.box,
                              labels.piece,
                            )}
                          </div>
                        )}

                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenProductPhotoModal(p);
                          }}
                          title="Manage photo"
                          aria-label={`Manage photo for ${p.name}`}
                          className="absolute top-2 left-2 w-7 h-7 rounded-full bg-black/55 text-white flex items-center justify-center opacity-0 group-hover:opacity-100 hover:bg-black/80 transition-opacity cursor-pointer shadow-xs"
                        >
                          <CameraIcon className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      {/* Title, Meta & Prices */}
                      <div className="space-y-2">
                        <div className="space-y-0.5">
                          <h3
                            className="font-bold text-sm text-text-primary line-clamp-1 leading-snug"
                            title={p.name}
                          >
                            {p.name}
                          </h3>
                          {mode === "BOTH" && (
                            <div className="text-[11px] font-mono tabular-nums text-text-muted truncate">
                              {p.units_per_box || 1} pcs in 1 box
                            </div>
                          )}
                        </div>

                        <div className="space-y-1 text-xs font-mono tabular-nums">
                          {hasPiece && (
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-sans text-text-muted">
                                {isMy ? "ခု" : "Piece"}:
                              </span>
                              <span className="font-bold text-text-primary">
                                {formatMoney(piecePrice)} MMK
                              </span>
                            </div>
                          )}
                          {hasBox && (
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-sans text-text-muted">
                                {labels.box}:
                              </span>
                              <span className="font-bold text-text-primary">
                                {formatMoney(boxPrice)} MMK
                              </span>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Smart Add Buttons */}
                    <div
                      className={`grid ${hasBox && hasPiece ? "grid-cols-2" : "grid-cols-1"} gap-2 pt-3 mt-3 border-t border-border/60`}
                    >
                      {hasBox && (
                        <button
                          type="button"
                          onClick={() => onAddToCart(p, "box")}
                          className="h-9 px-2.5 rounded-xl border border-brand text-brand hover:bg-brand hover:text-white transition-colors text-xs font-semibold cursor-pointer flex items-center justify-center whitespace-nowrap"
                        >
                          {labels.add1Box}
                        </button>
                      )}
                      {hasPiece && (
                        <button
                          type="button"
                          onClick={() => onAddToCart(p, "piece")}
                          className="h-9 px-2.5 rounded-xl bg-brand text-white hover:bg-brand-hover transition-colors text-xs font-semibold cursor-pointer flex items-center justify-center shadow-2xs whitespace-nowrap"
                        >
                          {labels.add1Piece}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {filteredProducts.length > pagedProducts.length && (
            <div className="pt-4 pb-2 flex justify-center">
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => setCatalogLimit((prev) => prev + 60)}
                className="text-xs px-4"
              >
                {labels.showMore} ({pagedProducts.length} /{" "}
                {filteredProducts.length})
              </Button>
            </div>
          )}
        </div>
      </section>

      {/* Right: Cart & Settlement Panel */}
      <aside className="w-80 lg:w-96 xl:w-[420px] flex flex-col bg-bg-base shrink-0 shadow-sm">
        {/* Sale Header */}
        <div className="p-3.5 border-b border-border flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2">
            <span className="font-extrabold text-sm sm:text-base text-text-primary tracking-tight">
              {labels.sale}
            </span>
            <span className="px-2 py-0.5 rounded-full text-xs font-bold font-mono tabular-nums bg-brand/10 text-brand">
              {cart.length}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <div className="flex items-center gap-1.5 text-xs font-mono tabular-nums font-bold text-text-secondary bg-bg-subtle px-2.5 py-1 rounded-lg border border-border">
              <ClipboardIcon className="w-3.5 h-3.5 text-text-muted" />
              <span>
                {editingPosSaleOrderNo
                  ? `${labels.editing} ${editingPosSaleOrderNo}`
                  : `${labels.saleNo} ${formatGrocerySaleNo(nextSaleId)}`}
              </span>
            </div>
            {cart.length > 0 && (
              <button
                type="button"
                onClick={onClearCart}
                className="px-2 py-1 rounded-lg text-xs text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 font-semibold cursor-pointer transition-colors"
              >
                {labels.clearAll}
              </button>
            )}
          </div>
        </div>

        {/* Cart Items List */}
        <div className="flex-1 overflow-y-auto p-3 space-y-2.5 bg-bg-subtle/30">
          {cart.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center text-text-muted py-12">
              <CartIcon className="w-10 h-10 mb-2 text-text-muted opacity-40" />
              <p className="text-xs font-semibold text-text-secondary">
                {labels.cartEmpty}
              </p>
              <p className="text-xs text-text-muted mt-0.5 max-w-[220px]">
                {labels.cartEmptyHint}
              </p>
            </div>
          ) : (
            cart.map((item) => {
              const lineTotal =
                item.boxes_sold * item.price_per_box +
                item.pieces_sold * item.price_per_piece;
              const mode = resolveUnitMode(item.unit_mode, item.pieces_per_box);
              const hasBox = mode === "BOX" || (mode === "BOTH" && item.price_per_box > 0);
              const hasPiece = mode !== "BOX";

              return (
                <div
                  key={item.product_id}
                  className="p-3 rounded-xl border border-border bg-bg-base hover:border-brand/40 transition-colors flex items-start gap-2.5"
                >
                  {/* Thumbnail */}
                  <div className="w-11 h-11 rounded-lg overflow-hidden bg-bg-subtle border border-border/60 shrink-0 flex items-center justify-center">
                    {item.image_url ? (
                      <img
                        src={resolveGroceryImageUrl(item.image_url)}
                        alt={item.product_name}
                        className="w-full h-full object-cover"
                        onError={(e) => {
                          (e.currentTarget as HTMLElement).style.display = "none";
                        }}
                      />
                    ) : (
                      <PackageIcon className="w-5 h-5 text-brand" />
                    )}
                  </div>

                  {/* Details & Inline Steppers */}
                  <div className="flex-1 min-w-0 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-bold text-xs text-text-primary truncate leading-snug">
                          {item.product_name}
                        </div>
                        <div className="text-[11px] font-mono tabular-nums text-text-muted mt-0.5 flex items-center gap-1.5 flex-wrap">
                          {hasPiece && (
                            <span>
                              {formatMoney(item.price_per_piece)} / {labels.piece}
                            </span>
                          )}
                          {hasBox && hasPiece && <span>·</span>}
                          {hasBox && (
                            <span>
                              {formatMoney(item.price_per_box)} / {labels.box}
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <span className="font-bold text-xs text-brand font-mono tabular-nums whitespace-nowrap">
                          {formatMoney(lineTotal)} MMK
                        </span>
                        <button
                          type="button"
                          onClick={() => onRemoveCartItem(item.product_id)}
                          className="p-1.5 rounded-lg text-rose-500 hover:bg-rose-500/10 transition-colors cursor-pointer shrink-0"
                          title="Remove item"
                          aria-label={`Remove ${item.product_name}`}
                        >
                          <TrashIcon className="w-4 h-4" />
                        </button>
                      </div>
                    </div>

                    {/* Direct Inline Numeric Steppers (No window.prompt) */}
                    <div className="flex items-center gap-2.5 flex-wrap">
                      {hasBox && (
                        <div className="inline-flex items-center gap-1.5">
                          <span className="text-xs text-text-muted font-medium">
                            {labels.box}
                          </span>
                          <div className="inline-flex items-center bg-bg-subtle rounded-lg p-0.5 border border-border">
                            <button
                              type="button"
                              aria-label={`Decrease ${item.product_name} boxes`}
                              onClick={() =>
                                onUpdateCartQty(item.product_id, "boxes_sold", -1)
                              }
                              className="w-7 h-7 rounded-md hover:bg-brand hover:text-white text-text-secondary flex items-center justify-center text-sm font-bold transition-colors cursor-pointer"
                            >
                              −
                            </button>
                            <input
                              type="number"
                              min="0"
                              aria-label={`${item.product_name} ${labels.box} quantity`}
                              value={item.boxes_sold}
                              onChange={(e) =>
                                onSetCartQty(
                                  item.product_id,
                                  "boxes_sold",
                                  e.target.value,
                                )
                              }
                              className="w-10 text-center text-xs font-mono tabular-nums font-bold text-text-primary bg-transparent focus:outline-none [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                            />
                            <button
                              type="button"
                              aria-label={`Increase ${item.product_name} boxes`}
                              onClick={() =>
                                onUpdateCartQty(item.product_id, "boxes_sold", 1)
                              }
                              className="w-7 h-7 rounded-md hover:bg-brand hover:text-white text-text-secondary flex items-center justify-center text-sm font-bold transition-colors cursor-pointer"
                            >
                              +
                            </button>
                          </div>
                        </div>
                      )}

                      {hasPiece && (
                        <div className="inline-flex items-center gap-1.5">
                          <span className="text-xs text-text-muted font-medium">
                            {labels.piece}
                          </span>
                          <div className="inline-flex items-center bg-bg-subtle rounded-lg p-0.5 border border-border">
                            <button
                              type="button"
                              aria-label={`Decrease ${item.product_name} pieces`}
                              onClick={() =>
                                onUpdateCartQty(item.product_id, "pieces_sold", -1)
                              }
                              className="w-7 h-7 rounded-md hover:bg-brand hover:text-white text-text-secondary flex items-center justify-center text-sm font-bold transition-colors cursor-pointer"
                            >
                              −
                            </button>
                            <input
                              type="number"
                              min="0"
                              aria-label={`${item.product_name} ${labels.piece} quantity`}
                              value={item.pieces_sold}
                              onChange={(e) =>
                                onSetCartQty(
                                  item.product_id,
                                  "pieces_sold",
                                  e.target.value,
                                )
                              }
                              className="w-10 text-center text-xs font-mono tabular-nums font-bold text-text-primary bg-transparent focus:outline-none [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                            />
                            <button
                              type="button"
                              aria-label={`Increase ${item.product_name} pieces`}
                              onClick={() =>
                                onUpdateCartQty(item.product_id, "pieces_sold", 1)
                              }
                              className="w-7 h-7 rounded-md hover:bg-brand hover:text-white text-text-secondary flex items-center justify-center text-sm font-bold transition-colors cursor-pointer"
                            >
                              +
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Settlement Footer */}
        <div className="p-3.5 border-t border-border bg-bg-base space-y-2.5 shrink-0">
          {/* Collapsible Auxiliary Controls (Discount & Slips) */}
          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={() => setDiscountOpen((prev) => !prev)}
              className={`h-8 px-2.5 rounded-lg border text-xs font-medium cursor-pointer transition-colors inline-flex items-center gap-1.5 ${
                isDiscountVisible
                  ? "border-brand/50 bg-brand/5 text-text-primary"
                  : "border-border bg-bg-subtle text-text-secondary hover:text-text-primary"
              }`}
            >
              <TagIcon className="w-3.5 h-3.5" />
              <span>{labels.discount}</span>
              {cartTotals.discountAmount > 0 && (
                <span className="font-mono tabular-nums font-bold text-amber-600">
                  -{formatMoney(cartTotals.discountAmount)}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setSlipsOpen((prev) => !prev)}
              className={`h-8 px-2.5 rounded-lg border text-xs font-medium cursor-pointer transition-colors inline-flex items-center gap-1.5 ${
                isSlipsVisible
                  ? "border-brand/50 bg-brand/5 text-text-primary"
                  : "border-border bg-bg-subtle text-text-secondary hover:text-text-primary"
              }`}
            >
              <CameraIcon className="w-3.5 h-3.5" />
              <span>
                {labels.slips} ({posSlipPhotos.length})
              </span>
            </button>
          </div>

          {isDiscountVisible && (
            <div className="p-2.5 rounded-xl border border-border bg-bg-subtle/50 flex items-center justify-between gap-2">
              <div className="flex rounded-lg border border-border overflow-hidden text-xs">
                <button
                  type="button"
                  onClick={() => onPosDiscountModeChange("amount")}
                  className={`px-2.5 py-1.5 font-bold cursor-pointer transition-colors ${
                    posDiscountMode === "amount"
                      ? "bg-brand text-white"
                      : "bg-bg-base text-text-muted"
                  }`}
                >
                  MMK
                </button>
                <button
                  type="button"
                  onClick={() => onPosDiscountModeChange("percent")}
                  className={`px-2.5 py-1.5 font-bold cursor-pointer transition-colors ${
                    posDiscountMode === "percent"
                      ? "bg-brand text-white"
                      : "bg-bg-base text-text-muted"
                  }`}
                >
                  %
                </button>
              </div>
              <input
                type="number"
                min="0"
                aria-label={labels.discount}
                placeholder="0"
                value={posDiscountVal === 0 ? "" : posDiscountVal}
                onChange={(e) =>
                  onPosDiscountValChange(
                    Math.max(0, parseFloat(e.target.value) || 0),
                  )
                }
                className="w-28 h-9 px-2.5 text-right rounded-lg border border-border bg-bg-base text-xs font-mono tabular-nums font-bold text-text-primary focus:outline-none focus:ring-1 focus:ring-brand"
              />
            </div>
          )}

          {isSlipsVisible && (
            <div className="p-2.5 rounded-xl border border-border bg-bg-subtle/50 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs text-text-muted font-medium">
                  {labels.slips} ({posSlipPhotos.length})
                </span>
                <label className="text-xs text-brand hover:underline cursor-pointer font-bold">
                  {uploadingPosSlip ? labels.uploading : labels.addSlips}
                  <input
                    type="file"
                    multiple
                    accept="image/*"
                    disabled={uploadingPosSlip}
                    className="hidden"
                    onChange={(e) => {
                      if (e.target.files) onUploadPosSlipPhotos(e.target.files);
                      e.target.value = "";
                    }}
                  />
                </label>
              </div>
              {posSlipPhotos.length > 0 && (
                <div className="flex items-center gap-1.5 overflow-x-auto py-0.5">
                  {posSlipPhotos.map((url, idx) => (
                    <div
                      key={`${url}-${idx}`}
                      className="relative group shrink-0 w-11 h-11 rounded-lg border border-border overflow-hidden bg-bg-base"
                    >
                      <img
                        src={resolveGroceryImageUrl(url) || ""}
                        alt={`Slip ${idx + 1}`}
                        className="w-full h-full object-cover cursor-pointer hover:opacity-85 transition-opacity"
                        onClick={() => onOpenLightbox(url)}
                        title="Click to view full photo"
                      />
                      <button
                        type="button"
                        onClick={() => onRemovePosSlipPhoto(idx)}
                        aria-label={`Remove slip ${idx + 1}`}
                        className="absolute top-0.5 right-0.5 w-4 h-4 rounded-full bg-black/75 text-white flex items-center justify-center hover:bg-rose-600 transition-colors cursor-pointer"
                        title="Remove slip"
                      >
                        <XIcon className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Payment Method */}
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-text-muted font-medium">
              {labels.payment}
            </span>
            <div className="flex items-center gap-1 flex-wrap justify-end">
              {paymentMethods.map((pm) => (
                <button
                  key={pm.id}
                  type="button"
                  onClick={() => onSelectPaymentMethod(pm.name)}
                  className={`h-8 px-2.5 rounded-lg text-xs font-semibold whitespace-nowrap cursor-pointer transition-colors ${
                    selectedPaymentMethod === pm.name
                      ? "bg-brand text-white shadow-xs"
                      : "bg-bg-subtle border border-border text-text-secondary hover:bg-bg-raised"
                  }`}
                >
                  {pm.name}
                </button>
              ))}
              <button
                type="button"
                onClick={onOpenAddPaymentModal}
                aria-label="Add payment method"
                className="w-8 h-8 rounded-lg border border-border bg-bg-subtle text-brand hover:bg-brand/10 font-bold cursor-pointer flex items-center justify-center transition-colors"
              >
                <PlusIcon className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Received */}
          <div className="space-y-1 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span
                className={`font-medium ${
                  receivedErrorText ? "text-rose-600 font-bold" : "text-text-muted"
                }`}
              >
                {labels.received}
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={onSetExactCash}
                  className="h-9 px-2.5 rounded-lg text-xs bg-brand/10 text-brand hover:bg-brand hover:text-white font-semibold cursor-pointer transition-colors"
                >
                  {labels.exact}
                </button>
                <div className="relative flex items-center">
                  <input
                    type="text"
                    inputMode="decimal"
                    aria-label={labels.received}
                    placeholder={formatMoney(cartTotals.totalBill)}
                    value={paidAmountStr}
                    onChange={(e) => onPaidAmountChange(e.target.value)}
                    className={`w-32 h-9 px-2.5 pr-11 text-right rounded-lg border bg-bg-base text-xs font-mono tabular-nums font-bold text-text-primary focus:outline-none focus:ring-1 ${
                      receivedErrorText
                        ? "border-rose-500 ring-1 ring-rose-500 focus:ring-rose-500"
                        : "border-border focus:ring-brand"
                    }`}
                  />
                  <span className="absolute right-2.5 text-[11px] text-text-muted font-semibold pointer-events-none">
                    MMK
                  </span>
                </div>
              </div>
            </div>
            {receivedErrorText && (
              <p className="text-xs font-semibold text-rose-600 text-right">
                {receivedErrorText}
              </p>
            )}
          </div>

          {/* Inline Customer Name (Optional sale note, independent of payment) */}
          <div className="flex items-center justify-between gap-2 text-xs">
            <label
              htmlFor="desktop-pos-customer"
              className="font-medium text-text-muted"
            >
              {labels.customer}
            </label>
            <input
              id="desktop-pos-customer"
              type="text"
              value={customerName}
              onChange={(e) => onCustomerNameChange(e.target.value)}
              placeholder={labels.customerPlaceholder}
              className="w-48 h-9 px-2.5 rounded-lg border border-border bg-bg-base text-xs text-text-primary focus:outline-none focus:ring-1 focus:ring-brand"
            />
          </div>

          {/* Subtotal + Total Summary Box + Primary CTA */}
          <div className="pt-1 space-y-2">
            <div className="rounded-xl bg-brand/5 border border-brand/20 px-3.5 py-2.5 space-y-1">
              {cartTotals.discountAmount > 0 && (
                <>
                  <div className="flex items-center justify-between text-xs text-text-muted">
                    <span>{labels.subtotal}</span>
                    <span className="font-mono tabular-nums font-semibold text-text-primary">
                      {formatMoney(cartTotals.subtotal)} MMK
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-xs text-amber-600 dark:text-amber-400">
                    <span>{labels.discount}</span>
                    <span className="font-mono tabular-nums font-semibold">
                      -{formatMoney(cartTotals.discountAmount)} MMK
                    </span>
                  </div>
                </>
              )}
              <div className="flex items-baseline justify-between">
                <span className="text-sm font-bold text-text-primary">
                  {labels.total}
                </span>
                <span className="text-xl font-black text-brand tracking-tight font-mono tabular-nums">
                  {formatMoney(cartTotals.totalBill)} MMK
                </span>
              </div>
            </div>

            <Button
              type="button"
              variant="primary"
              size="md"
              disabled={cart.length === 0 || submitting}
              onClick={onCheckout}
              className="w-full h-11 rounded-xl font-bold text-xs uppercase tracking-wider shadow-sm cursor-pointer transition-colors"
            >
              {submitting ? (
                <Spinner className="w-4 h-4 text-white" />
              ) : (
                <span>
                  {labels.checkout} · {selectedPaymentMethod}
                </span>
              )}
            </Button>
          </div>
        </div>
      </aside>
    </div>
  );
}
